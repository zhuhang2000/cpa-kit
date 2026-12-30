#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# CPA Kit 交叉编译与发布打包脚本（CPAMP v2 Native 架构）
# 产物输出到 dist/，可直接上传到 GitHub Releases 或对象存储。
#
# 用法:
#   ./installer/build-release.sh --version v0.2.0
#   ./installer/build-release.sh --version v0.2.0 --include-upstream
# ==============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="${ROOT_DIR}/dist"
VERSION="v0.2.0"
INCLUDE_UPSTREAM="0"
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
    --cpamp-version)
      [ $# -ge 2 ] || { echo "--cpamp-version 缺少参数" >&2; exit 1; }
      CPAMP_VERSION="$2"
      shift 2
      ;;
    -h|--help)
      echo "用法: build-release.sh [--version v0.2.0] [--include-upstream] [--cpamp-version v2.0.1]"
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

build_go_component "cpa-retry-proxy" "${ROOT_DIR}/cpa-retry-proxy" "cpa-retry-proxy" "-s -w"

cp -p "${ROOT_DIR}/installer/install.sh" "${DIST_DIR}/install.sh"
chmod +x "${DIST_DIR}/install.sh"

# 可选：拉取 CPAMP v2 Native 稳定包一并镜像到 dist/
CPAMP_RESOLVED=""
CPAMP_AMD64_FILE=""
CPAMP_ARM64_FILE=""

download_cpamp_v2_pair() {
  local want_ver="$1"
  local api_url="https://api.github.com/repos/cpamp-hq/cpamp/releases?per_page=15"
  if [ -n "$want_ver" ]; then
    api_url="https://api.github.com/repos/cpamp-hq/cpamp/releases/tags/${want_ver}"
  fi
  local json_file="${DIST_DIR}/.gh-tmp.json"
  curl -fsSL -H "Accept: application/vnd.github+json" -H "User-Agent: cpa-kit-release" "$api_url" -o "$json_file"
  python3 - "$json_file" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], "r", encoding="utf-8"))
rels = data if isinstance(data, list) else [data]
for rel in rels:
    if rel.get("draft") or rel.get("prerelease"):
        continue
    tag = str(rel.get("tag_name") or "")
    if not tag.lstrip("v").startswith("2."):
        continue
    amd = arm = None
    for a in rel.get("assets") or []:
        n = str(a.get("name") or "")
        u = str(a.get("browser_download_url") or "")
        if n.startswith("cpamp-native-v2_") and n.lower().endswith("linux_amd64.tar.gz"):
            amd = (n, u)
        elif n.startswith("cpamp-native-v2_") and n.lower().endswith("linux_arm64.tar.gz"):
            arm = (n, u)
    if amd and arm:
        print(f"{tag}\t{amd[0]}\t{amd[1]}\t{arm[0]}\t{arm[1]}")
        sys.exit(0)
sys.exit(1)
PY
  rm -f "$json_file"
}

if [ "$INCLUDE_UPSTREAM" = "1" ]; then
  echo "[mirror] 下载 CPAMP v2 Native 稳定包..."
  IFS=$'\t' read -r CPAMP_RESOLVED CPAMP_AMD64_FILE cpamp_amd_url CPAMP_ARM64_FILE cpamp_arm_url < <(
    download_cpamp_v2_pair "$CPAMP_VERSION"
  )
  curl -fsSL "$cpamp_amd_url" -o "${DIST_DIR}/${CPAMP_AMD64_FILE}"
  curl -fsSL "$cpamp_arm_url" -o "${DIST_DIR}/${CPAMP_ARM64_FILE}"
fi

# 生成 manifest.json
python3 - "$DIST_DIR" "$VERSION" "$CPAMP_RESOLVED" "$CPAMP_AMD64_FILE" "$CPAMP_ARM64_FILE" <<'PY'
import json, os, sys
dist, ver, cpamp_v, cpamp_amd, cpamp_arm = sys.argv[1:6]
manifest = {
    "version": ver,
    "components": {
        "cpa-retry-proxy": {
            "version": ver,
            "assets": {
                "amd64": {"file": "cpa-retry-proxy_linux_amd64.tar.gz"},
                "arm64": {"file": "cpa-retry-proxy_linux_arm64.tar.gz"},
            },
        },
    },
}
if cpamp_v and cpamp_amd and cpamp_arm:
    manifest["components"]["cpamp-v2"] = {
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
