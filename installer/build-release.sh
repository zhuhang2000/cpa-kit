#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# CPA Kit 交叉编译与发布打包脚本
# 产物输出到 dist/，可直接上传到 Cloudflare R2 或 GitHub Releases。
#
# 用法:
#   ./installer/build-release.sh --version v0.1.0
#   ./installer/build-release.sh --version v0.1.0 --include-upstream
# ==============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="${ROOT_DIR}/dist"
VERSION="v0.1.0"
INCLUDE_UPSTREAM="0"
CPA_VERSION=""
CPAMP_VERSION=""

while [ $# -gt 0 ]; do
  case "$1" in
    --version)
      [ $# -ge 2 ] || { echo "--version 缺少参数" >&2; exit 1; }
      VERSION="$2"
      shift 2
      ;;
    --include-upstream)
      INCLUDE_UPSTREAM="1"
      shift
      ;;
    --cpa-version)
      [ $# -ge 2 ] || { echo "--cpa-version 缺少参数" >&2; exit 1; }
      CPA_VERSION="$2"
      shift 2
      ;;
    --cpamp-version)
      [ $# -ge 2 ] || { echo "--cpamp-version 缺少参数" >&2; exit 1; }
      CPAMP_VERSION="$2"
      shift 2
      ;;
    -h|--help)
      echo "用法: build-release.sh [--version v0.1.0] [--include-upstream] [--cpa-version vX.Y.Z] [--cpamp-version v1.X.Y]"
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      exit 1
      ;;
  esac
done

command -v go >/dev/null 2>&1 || { echo "错误：未检测到 go 命令，请先安装 Go 1.22+" >&2; exit 1; }

rm -rf "$DIST_DIR"
mkdir -p "$DIST_DIR"

build_go_component() {
  local name="$1" src_dir="$2" bin_name="$3" ldflags="$4"
  for arch in amd64 arm64; do
    local stage="${DIST_DIR}/.stage-${name}-${arch}"
    local out_tar="${DIST_DIR}/${name}_linux_${arch}.tar.gz"
    rm -rf "$stage"
    mkdir -p "$stage"
    echo "[build] ${name} -> linux/${arch}"
    (
      cd "$src_dir"
      CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -ldflags "$ldflags" -o "${stage}/${bin_name}" .
    )
    tar -C "$stage" -czf "$out_tar" "$bin_name"
    rm -rf "$stage"
  done
}

build_go_component "cpa-ops" "${ROOT_DIR}/cpa-ops" "cpa-ops" "-s -w -X main.Version=${VERSION}"
build_go_component "cpa-retry-proxy" "${ROOT_DIR}/cpa-retry-proxy" "cpa-retry-proxy" "-s -w"

cp -p "${ROOT_DIR}/installer/install.sh" "${DIST_DIR}/install.sh"
chmod +x "${DIST_DIR}/install.sh"

# 可选：拉取上游稳定基线包一并镜像到 dist/
CPA_RESOLVED=""
CPAMP_RESOLVED=""
CPA_AMD64_FILE=""
CPA_ARM64_FILE=""
CPAMP_AMD64_FILE=""
CPAMP_ARM64_FILE=""

download_upstream_pair() {
  local repo="$1" want_ver="$2" amd_suffix="$3" arm_suffix="$4" exclude_sub="$5" req_major="$6"
  local api_url="https://api.github.com/repos/${repo}/releases/latest"
  if [ -n "$want_ver" ]; then
    api_url="https://api.github.com/repos/${repo}/releases/tags/${want_ver}"
  elif [ -n "$req_major" ]; then
    api_url="https://api.github.com/repos/${repo}/releases?per_page=15"
  fi
  local json_file="${DIST_DIR}/.gh-tmp.json"
  curl -fsSL -H "Accept: application/vnd.github+json" -H "User-Agent: cpa-kit-release" "$api_url" -o "$json_file"
  python3 - "$json_file" "$amd_suffix" "$arm_suffix" "$exclude_sub" "$req_major" <<'PY'
import json, sys
path, amd_suf, arm_suf, excl, req_maj = sys.argv[1:6]
data = json.load(open(path, "r", encoding="utf-8"))
rels = data if isinstance(data, list) else [data]
for rel in rels:
    if rel.get("draft") or rel.get("prerelease"):
        continue
    tag = str(rel.get("tag_name") or "")
    if req_maj and not tag.lstrip("v").startswith(req_maj + "."):
        continue
    amd = arm = None
    for a in rel.get("assets") or []:
        n = str(a.get("name") or "")
        u = str(a.get("browser_download_url") or "")
        if excl and excl in n.lower():
            continue
        if n.lower().endswith(amd_suf.lower()):
            amd = (n, u)
        elif n.lower().endswith(arm_suf.lower()):
            arm = (n, u)
    if amd and arm:
        print(f"{tag}\t{amd[0]}\t{amd[1]}\t{arm[0]}\t{arm[1]}")
        sys.exit(0)
sys.exit(1)
PY
  rm -f "$json_file"
}

if [ "$INCLUDE_UPSTREAM" = "1" ]; then
  echo "[mirror] 下载 CLIProxyAPI 上游基线包..."
  IFS=$'\t' read -r CPA_RESOLVED CPA_AMD64_FILE cpa_amd_url CPA_ARM64_FILE cpa_arm_url < <(
    download_upstream_pair "router-for-me/CLIProxyAPI" "$CPA_VERSION" "linux_amd64.tar.gz" "linux_aarch64.tar.gz" "no-plugin" ""
  )
  curl -fsSL "$cpa_amd_url" -o "${DIST_DIR}/${CPA_AMD64_FILE}"
  curl -fsSL "$cpa_arm_url" -o "${DIST_DIR}/${CPA_ARM64_FILE}"

  echo "[mirror] 下载 CPA Manager Plus 1.x 上游基线包..."
  IFS=$'\t' read -r CPAMP_RESOLVED CPAMP_AMD64_FILE cpamp_amd_url CPAMP_ARM64_FILE cpamp_arm_url < <(
    download_upstream_pair "cpamp-hq/cpamp" "$CPAMP_VERSION" "linux_amd64.tar.gz" "linux_arm64.tar.gz" "" "1"
  )
  curl -fsSL "$cpamp_amd_url" -o "${DIST_DIR}/${CPAMP_AMD64_FILE}"
  curl -fsSL "$cpamp_arm_url" -o "${DIST_DIR}/${CPAMP_ARM64_FILE}"
fi

# 生成 manifest.json
python3 - "$DIST_DIR" "$VERSION" "$CPA_RESOLVED" "$CPA_AMD64_FILE" "$CPA_ARM64_FILE" "$CPAMP_RESOLVED" "$CPAMP_AMD64_FILE" "$CPAMP_ARM64_FILE" <<'PY'
import json, os, sys
dist, ver, cpa_v, cpa_amd, cpa_arm, cpamp_v, cpamp_amd, cpamp_arm = sys.argv[1:9]
manifest = {
    "version": ver,
    "components": {
        "cpa-ops": {
            "version": ver,
            "assets": {
                "amd64": {"file": "cpa-ops_linux_amd64.tar.gz"},
                "arm64": {"file": "cpa-ops_linux_arm64.tar.gz"},
            },
        },
        "cpa-retry-proxy": {
            "version": ver,
            "assets": {
                "amd64": {"file": "cpa-retry-proxy_linux_amd64.tar.gz"},
                "arm64": {"file": "cpa-retry-proxy_linux_arm64.tar.gz"},
            },
        },
    },
}
if cpa_v and cpa_amd and cpa_arm:
    manifest["components"]["cliproxy"] = {
        "version": cpa_v,
        "assets": {"amd64": {"file": cpa_amd}, "arm64": {"file": cpa_arm}},
    }
if cpamp_v and cpamp_amd and cpamp_arm:
    manifest["components"]["cpamp"] = {
        "version": cpamp_v,
        "assets": {"amd64": {"file": cpamp_amd}, "arm64": {"file": cpamp_arm}},
    }
with open(os.path.join(dist, "manifest.json"), "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=2, ensure_ascii=False)
    f.write("\n")
PY

# 生成 checksums.txt（兼容 Linux sha256sum 与 macOS shasum）
(
  cd "$DIST_DIR"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum *.tar.gz > checksums.txt
  else
    shasum -a 256 *.tar.gz | awk '{print $1 "  " $2}' > checksums.txt
  fi
)

echo "[done] 发布包已生成于: ${DIST_DIR}"
ls -lh "$DIST_DIR"
