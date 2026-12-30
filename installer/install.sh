#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# CPA Kit 一键安装脚本（CPAMP v2 Native + cpa-retry-proxy + Caddy）
# 支持方案 B 双域名 / 单域名 / 纯 IP 三种模式，仅运行 3 个 systemd 服务：
#   1) cpamp.service            (CPAMP v2 托管框架，含受管 CPA v8 与在线升级回滚)
#   2) cpa-retry-proxy.service  (400 加密思考块自动剥离重试代理 :8327 -> :8317)
#   3) caddy.service            (自动 HTTPS 与路径分流)
#
# 示例：
#   1) 方案 B 双域名（推荐）
#      curl -fsSL https://github.com/zhuhang2000/cpa-kit/releases/latest/download/install.sh | sudo bash -s -- \
#        --api-domain tom.example.com --panel-domain panel-tom.example.com
#   2) 单域名路径分流
#      curl -fsSL https://github.com/zhuhang2000/cpa-kit/releases/latest/download/install.sh | sudo bash -s -- --domain cpa.customer.com
#   3) 纯 IP（无域名，仅 :80）
#      curl -fsSL https://github.com/zhuhang2000/cpa-kit/releases/latest/download/install.sh | sudo bash
# ==============================================================================

CPAMP_HOME="/opt/cpamp"
CPAMP_ENV_FILE="${CPAMP_HOME}/cpamp.env"
STACK_DIR="/opt/cpa-stack"
RETRY_BIN="${STACK_DIR}/retry-proxy/cpa-retry-proxy"
CADDY_ENV_FILE="/etc/caddy/cpa-domains.env"
CADDYFILE="/etc/caddy/Caddyfile"

RELEASE_BASE="${CPA_RELEASE_BASE:-https://github.com/zhuhang2000/cpa-kit/releases/latest/download}"
GH_PROXY="${GH_PROXY:-}"
CPAMP_REPO="cpamp-hq/cpamp"
CPAMP_VERSION=""

API_DOMAIN=""
PANEL_DOMAIN=""
PANEL_ORIGIN=""
MODE="ip"
SKIP_DNS_CHECK="0"
SKIP_SWAP="0"
UPSTREAM_DIRECT="0"
FORCE="0"

HANDOFF_PATH=""
ALREADY_INITIALIZED="0"
ACCESS_INFO=""
ARCH=""
CPAMP_INSTALLED_VER=""
RETRY_INSTALLED_VER=""

TMP_WORK="$(mktemp -d -t cpa-install-XXXXXX)"
cleanup() {
  rm -rf "$TMP_WORK"
}
trap cleanup EXIT

SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

log()  { printf '[cpa-kit] %s\n' "$*"; }
warn() { printf '[cpa-kit][WARN] %s\n' "$*" >&2; }
die()  { printf '[cpa-kit][ERROR] %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
用法:
  install.sh [选项]

域名模式（互斥）:
  --api-domain <domain> --panel-domain <domain>   方案 B 双域名（API 仅暴露 /v1/*）
  --domain <domain>                               单域名路径分流
  （不传域名参数）                                  纯 IP 模式（监听 :80）

可选参数:
  --release-base <url>    cpa-kit 发布目录 URL（默认: GitHub Releases latest）
  --gh-proxy <url>        GitHub 下载加速前缀（例如 https://ghfast.top）
  --cpamp-version <tag>   指定 CPAMP v2 版本（例如 v2.0.1；默认最新稳定 v2.*）
  --upstream-direct       跳过发布镜像 manifest，直接从 GitHub Releases 拉取 CPAMP v2
  --skip-dns-check        跳过 DNS A 记录预检
  --skip-swap             跳过低内存 VPS 自动创建 1G swapfile
  --force                 强制重新下载/覆盖运行时文件（仍保留 /opt/cpamp/data 与 cpamp.env）
  -h, --help              显示本帮助信息
EOF
}

parse_args() {
  local single_domain=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --api-domain)
        [ $# -ge 2 ] || die "--api-domain 缺少参数"
        API_DOMAIN="${2,,}"
        shift 2
        ;;
      --panel-domain)
        [ $# -ge 2 ] || die "--panel-domain 缺少参数"
        PANEL_DOMAIN="${2,,}"
        shift 2
        ;;
      --domain)
        [ $# -ge 2 ] || die "--domain 缺少参数"
        single_domain="${2,,}"
        shift 2
        ;;
      --release-base)
        [ $# -ge 2 ] || die "--release-base 缺少参数"
        RELEASE_BASE="${2%/}"
        shift 2
        ;;
      --gh-proxy)
        [ $# -ge 2 ] || die "--gh-proxy 缺少参数"
        GH_PROXY="${2%/}"
        shift 2
        ;;
      --cpamp-version)
        [ $# -ge 2 ] || die "--cpamp-version 缺少参数"
        CPAMP_VERSION="$2"
        shift 2
        ;;
      --upstream-direct)
        UPSTREAM_DIRECT="1"
        shift
        ;;
      --skip-dns-check)
        SKIP_DNS_CHECK="1"
        shift
        ;;
      --skip-swap)
        SKIP_SWAP="1"
        shift
        ;;
      --force)
        FORCE="1"
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        die "未知参数: $1（使用 --help 查看用法）"
        ;;
    esac
  done

  if [ -n "$CPAMP_VERSION" ] && ! [[ "$CPAMP_VERSION" =~ ^v2\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]]; then
    die "--cpamp-version 必须是 CPAMP v2 版本号（例如 v2.0.1），收到: $CPAMP_VERSION"
  fi

  if [ -n "$single_domain" ]; then
    if [ -n "$API_DOMAIN" ] || [ -n "$PANEL_DOMAIN" ]; then
      die "--domain 不能与 --api-domain / --panel-domain 同时使用"
    fi
    MODE="single"
    API_DOMAIN="$single_domain"
    PANEL_DOMAIN=""
  elif [ -n "$API_DOMAIN" ] || [ -n "$PANEL_DOMAIN" ]; then
    if [ -z "$API_DOMAIN" ] || [ -z "$PANEL_DOMAIN" ]; then
      die "双域名模式必须同时提供 --api-domain 和 --panel-domain"
    fi
    if [ "$API_DOMAIN" = "$PANEL_DOMAIN" ]; then
      die "--api-domain 与 --panel-domain 不能相同；若只需单域名请使用 --domain"
    fi
    MODE="dual"
  else
    MODE="ip"
  fi
}

validate_domain_syntax() {
  local d="$1"
  if ! [[ "$d" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]]; then
    die "域名格式不合法: $d"
  fi
}

apply_gh_proxy() {
  local url="$1"
  if [ -n "$GH_PROXY" ] && [[ "$url" == https://github.com/* || "$url" == https://raw.githubusercontent.com/* ]]; then
    printf '%s/%s\n' "${GH_PROXY%/}" "$url"
  else
    printf '%s\n' "$url"
  fi
}

detect_public_ip() {
  local ip=""
  for url in "https://api.ipify.org" "https://ipv4.icanhazip.com" "https://ifconfig.me/ip"; do
    ip="$(curl -4fsS --max-time 5 "$url" 2>/dev/null | tr -d '[:space:]' || true)"
    if [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      printf '%s\n' "$ip"
      return 0
    fi
  done
  return 1
}

resolve_domain_ipv4() {
  local domain="$1"
  if command -v getent >/dev/null 2>&1; then
    getent ahostsv4 "$domain" 2>/dev/null | awk '{print $1}' | sort -u
    return 0
  fi
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import socket,sys; print("\n".join(sorted({x[4][0] for x in socket.getaddrinfo(sys.argv[1],None,socket.AF_INET)})))' "$domain" 2>/dev/null || true
    return 0
  fi
  return 0
}

check_port_available() {
  local port="$1"
  if ! command -v ss >/dev/null 2>&1; then
    return 0
  fi
  local line
  line="$(ss -Hltpn "sport = :$port" 2>/dev/null || true)"
  if [ -z "$line" ]; then
    return 0
  fi
  if printf '%s\n' "$line" | grep -qi 'caddy'; then
    log "检测到端口 :$port 已被 caddy 占用（允许幂等重装）"
    return 0
  fi
  die "端口 :$port 已被其他进程占用：$line"
}

step_preflight() {
  log "步骤 1/7：环境预检..."
  [ "$(id -u)" -eq 0 ] || die "请使用 root 或 sudo 运行本脚本"
  command -v systemctl >/dev/null 2>&1 || die "需要 systemd 环境"

  if [ -f /etc/os-release ]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    case "${ID:-}:${VERSION_ID:-}" in
      ubuntu:22.*|ubuntu:24.*|debian:11*|debian:12*|debian:13*)
        log "检测到系统: ${PRETTY_NAME:-$ID $VERSION_ID}"
        ;;
      *)
        warn "未在官方测试清单内的系统 (${PRETTY_NAME:-unknown})，将继续尝试（推荐 Ubuntu 22/24 或 Debian 11/12）"
        ;;
    esac
  fi

  local machine
  machine="$(uname -m)"
  case "$machine" in
    x86_64|amd64)  ARCH="amd64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    *) die "不支持的 CPU 架构: $machine（仅支持 amd64/arm64）" ;;
  esac
  log "检测到架构: linux/${ARCH}"

  check_port_available 80
  if [ "$MODE" != "ip" ]; then
    check_port_available 443
    validate_domain_syntax "$API_DOMAIN"
    if [ "$MODE" = "dual" ]; then
      validate_domain_syntax "$PANEL_DOMAIN"
    fi
    if [ "$SKIP_DNS_CHECK" != "1" ]; then
      local pub_ip=""
      pub_ip="$(detect_public_ip || true)"
      if [ -n "$pub_ip" ]; then
        log "本机公网 IPv4: $pub_ip"
        local domains=("$API_DOMAIN")
        [ "$MODE" = "dual" ] && domains+=("$PANEL_DOMAIN")
        for d in "${domains[@]}"; do
          local resolved
          resolved="$(resolve_domain_ipv4 "$d" || true)"
          if [ -z "$resolved" ]; then
            die "域名 $d 尚未解析到 A 记录，请先在自助页面绑定并等待 10–60 秒后再运行（或加 --skip-dns-check 跳过）"
          fi
          if ! printf '%s\n' "$resolved" | grep -Fxq "$pub_ip"; then
            die "域名 $d 当前解析为 [$(printf '%s' "$resolved" | tr '\n' ' ')]，与本机公网 IP ($pub_ip) 不一致"
          fi
          log "DNS 校验通过: $d -> $pub_ip"
        done
      else
        warn "无法自动探测本机公网 IPv4，跳过 DNS IP 比对"
      fi
    fi
  fi
}

maybe_setup_swap() {
  if [ "$SKIP_SWAP" = "1" ]; then
    log "已跳过 swap 自动检查（--skip-swap）"
    return 0
  fi
  if swapon --show 2>/dev/null | grep -q .; then
    log "检测到已启用 swap，跳过自动创建"
    return 0
  fi
  local mem_kb mem_mb free_mb
  mem_kb="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
  mem_mb=$((mem_kb / 1024))
  if [ "$mem_mb" -le 0 ] || [ "$mem_mb" -gt 2048 ]; then
    return 0
  fi
  free_mb="$(df -Pm / | awk 'NR==2 {print $4}' 2>/dev/null || echo 0)"
  if [ "$free_mb" -lt 2500 ]; then
    warn "内存仅 ${mem_mb} MiB 且根分区可用空间仅 ${free_mb} MiB (< 2500 MiB)，跳过自动创建 1G swapfile"
    return 0
  fi
  log "检测到低内存环境 (${mem_mb} MiB) 且未启用 swap，正在创建 1G /swapfile 防止升级 OOM..."
  if [ ! -f /swapfile ]; then
    if ! fallocate -l 1G /swapfile 2>/dev/null; then
      dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none
    fi
  fi
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  if ! grep -qE '^/swapfile[[:space:]]' /etc/fstab 2>/dev/null; then
    printf '/swapfile none swap sw 0 0\n' >> /etc/fstab
  fi
  log "1G swapfile 已启用并写入 /etc/fstab"
}

step_deps_firewall_swap() {
  log "步骤 2/7：安装基础依赖、Caddy、防火墙放行与低内存 swap 检查..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq curl tar ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https python3

  if ! command -v caddy >/dev/null 2>&1; then
    log "从官方仓库安装 Caddy..."
    curl -1fsSL 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
      | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1fsSL 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
      | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
    chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -qq
    apt-get install -y -qq caddy
  else
    log "已安装 Caddy: $(caddy version 2>/dev/null || true)"
  fi

  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi "Status: active"; then
    log "检测到 ufw 已启用，自动识别 SSH 端口并放行 80/443..."
    local ssh_ports=""
    if command -v sshd >/dev/null 2>&1; then
      ssh_ports="$(sshd -T 2>/dev/null | awk '/^port / {print $2}' | sort -u || true)"
    fi
    if [ -z "$ssh_ports" ]; then
      ssh_ports="$(ss -Hltpn 2>/dev/null | awk '/sshd/ {print $4}' | sed 's/.*://' | grep -E '^[0-9]+$' | sort -u || true)"
    fi
    [ -n "$ssh_ports" ] || ssh_ports="22"
    for p in $ssh_ports; do
      ufw allow "${p}/tcp" >/dev/null 2>&1 || true
      log "ufw 已放行 SSH 端口: ${p}/tcp"
    done
    ufw allow 80/tcp >/dev/null 2>&1 || true
    ufw allow 443/tcp >/dev/null 2>&1 || true
  fi

  maybe_setup_swap
}

verify_sha256_if_listed() {
  local archive="$1" sums_file="$2" asset_name="$3"
  [ -f "$sums_file" ] || return 0
  local expected
  expected="$(awk -v name="$asset_name" '$2 == name || $2 == "*"name {print tolower($1); exit}' "$sums_file")"
  [ -n "$expected" ] || return 0
  local actual
  actual="$(sha256sum "$archive" | awk '{print tolower($1)}')"
  [ "$actual" = "$expected" ] || die "$asset_name SHA-256 校验失败（期望 $expected，实际 $actual）"
  log "SHA-256 校验通过: $asset_name"
}

fetch_cpamp_v2_asset() {
  local want_ver="$1" suffix="linux_${ARCH}.tar.gz"
  local api_url="https://api.github.com/repos/${CPAMP_REPO}/releases?per_page=15"
  if [ -n "$want_ver" ]; then
    api_url="https://api.github.com/repos/${CPAMP_REPO}/releases/tags/${want_ver}"
  fi
  local json_file="$TMP_WORK/gh-cpamp-v2.json"
  curl -fsSL --max-time 20 -H "Accept: application/vnd.github+json" -H "User-Agent: cpa-kit-installer" "$api_url" -o "$json_file" \
    || die "获取 ${CPAMP_REPO} GitHub Release 元数据失败"

  python3 - "$json_file" "$suffix" <<'PY'
import json, sys
path, suffix = sys.argv[1:3]
data = json.load(open(path, "r", encoding="utf-8"))
releases = data if isinstance(data, list) else [data]
for rel in releases:
    if rel.get("draft") or rel.get("prerelease"):
        continue
    tag = str(rel.get("tag_name") or "")
    if not tag.lstrip("v").startswith("2."):
        continue
    asset_url = asset_name = sums_url = ""
    for a in rel.get("assets") or []:
        name = str(a.get("name") or "")
        url = str(a.get("browser_download_url") or "")
        if name.lower() == "checksums.txt":
            sums_url = url
        if name.startswith("cpamp-native-v2_") and name.lower().endswith(suffix.lower()):
            asset_name, asset_url = name, url
    if asset_url:
        print(f"{tag}\t{asset_name}\t{asset_url}\t{sums_url}")
        sys.exit(0)
sys.exit(1)
PY
}

sync_cpamp_v2_into_home() {
  local stage="$1"
  local pkg_root=""
  pkg_root="$(find "$stage" -maxdepth 3 -type f -name "cpampctl" -exec dirname {} \; | head -n 1 || true)"
  [ -n "$pkg_root" ] && [ -d "${pkg_root}/bin" ] || die "CPAMP v2 压缩包结构异常，未找到 cpampctl 与 bin/"

  # 停止运行中的 cpamp 避免覆盖二进制时触发 Text file busy
  if systemctl is-active --quiet cpamp 2>/dev/null; then
    log "停止既有 cpamp 服务以更新运行时文件..."
    systemctl stop cpamp
  fi

  mkdir -p "${CPAMP_HOME}" "${CPAMP_HOME}/data" "${CPAMP_HOME}/run" "${CPAMP_HOME}/logs"

  # 仅同步运行时目录与控制文件，绝不清空既有 data/、run/、logs/ 与 cpamp.env
  rm -rf "${CPAMP_HOME}/bin.new" "${CPAMP_HOME}/share.new"
  cp -a "${pkg_root}/bin" "${CPAMP_HOME}/bin.new"
  if [ -d "${CPAMP_HOME}/bin" ]; then
    rm -rf "${CPAMP_HOME}/bin.old"
    mv "${CPAMP_HOME}/bin" "${CPAMP_HOME}/bin.old"
  fi
  mv "${CPAMP_HOME}/bin.new" "${CPAMP_HOME}/bin"
  rm -rf "${CPAMP_HOME}/bin.old"

  if [ -d "${pkg_root}/share" ]; then
    cp -a "${pkg_root}/share" "${CPAMP_HOME}/share.new"
    if [ -d "${CPAMP_HOME}/share" ]; then
      rm -rf "${CPAMP_HOME}/share.old"
      mv "${CPAMP_HOME}/share" "${CPAMP_HOME}/share.old"
    fi
    mv "${CPAMP_HOME}/share.new" "${CPAMP_HOME}/share"
    rm -rf "${CPAMP_HOME}/share.old"
  fi

  local f
  for f in cpampctl cpamp.service cpamp-native-launcher LICENSE; do
    if [ -e "${pkg_root}/${f}" ]; then
      cp -a "${pkg_root}/${f}" "${CPAMP_HOME}/${f}"
    fi
  done
  chmod +x "${CPAMP_HOME}/cpampctl"
  [ -f "${CPAMP_HOME}/cpamp-native-launcher" ] && chmod +x "${CPAMP_HOME}/cpamp-native-launcher"
}

step_download_and_extract() {
  log "步骤 3/7：下载并安装 CPAMP v2 Native 与 cpa-retry-proxy..."
  local manifest="$TMP_WORK/manifest.json"
  local mirror_sums="$TMP_WORK/mirror-checksums.txt"
  if [ "$UPSTREAM_DIRECT" != "1" ]; then
    curl -fsSL --max-time 15 "$(apply_gh_proxy "${RELEASE_BASE}/manifest.json")" -o "$manifest" 2>/dev/null || rm -f "$manifest"
    curl -fsSL --max-time 15 "$(apply_gh_proxy "${RELEASE_BASE}/checksums.txt")" -o "$mirror_sums" 2>/dev/null || rm -f "$mirror_sums"
  fi

  # 1) CPAMP v2 Native
  local tag="" asset_name="" asset_url="" sums_url="" archive="" sums_file=""
  local from_mirror="0"
  if [ "$UPSTREAM_DIRECT" != "1" ] && [ -z "$CPAMP_VERSION" ] && [ -f "$manifest" ]; then
    local entry
    entry="$(python3 - "$manifest" "$ARCH" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], "r", encoding="utf-8"))
comp = (data.get("components") or {}).get("cpamp-v2") or {}
item = (comp.get("assets") or {}).get(sys.argv[2]) or {}
if item.get("file"):
    print(f"{comp.get('version','')}\t{item['file']}")
PY
)" || true
    if [ -n "$entry" ]; then
      IFS=$'\t' read -r tag asset_name <<< "$entry"
      archive="$TMP_WORK/${asset_name}"
      log "从发布镜像下载 CPAMP v2 (${asset_name})..."
      curl -fsSL --max-time 300 "$(apply_gh_proxy "${RELEASE_BASE}/${asset_name}")" -o "$archive"
      verify_sha256_if_listed "$archive" "$mirror_sums" "$asset_name"
      from_mirror="1"
    fi
  fi

  if [ "$from_mirror" != "1" ]; then
    log "从 GitHub Releases 获取 ${CPAMP_REPO} 最新稳定 v2 版本..."
    local line
    line="$(fetch_cpamp_v2_asset "$CPAMP_VERSION")" || die "未找到 ${CPAMP_REPO} 匹配的 cpamp-native-v2 linux_${ARCH} 发布包"
    IFS=$'\t' read -r tag asset_name asset_url sums_url <<< "$line"
    archive="$TMP_WORK/${asset_name}"
    log "下载 ${asset_name} (${tag})..."
    curl -fsSL --max-time 300 "$(apply_gh_proxy "$asset_url")" -o "$archive"
    if [ -n "$sums_url" ]; then
      sums_file="$TMP_WORK/sums-cpamp-v2.txt"
      if curl -fsSL --max-time 30 "$(apply_gh_proxy "$sums_url")" -o "$sums_file"; then
        verify_sha256_if_listed "$archive" "$sums_file" "$asset_name"
      fi
    fi
  fi

  if [ "$FORCE" = "1" ] || [ ! -x "${CPAMP_HOME}/bin/cpamp" ] || [ ! -x "${CPAMP_HOME}/cpampctl" ] || [ "$(cat "${CPAMP_HOME}/.version" 2>/dev/null || true)" != "$tag" ]; then
    local cpamp_stage="$TMP_WORK/extract-cpamp-v2"
    mkdir -p "$cpamp_stage"
    tar -xzf "$archive" -C "$cpamp_stage"
    sync_cpamp_v2_into_home "$cpamp_stage"
    printf '%s\n' "$tag" > "${CPAMP_HOME}/.version"
    CPAMP_INSTALLED_VER="$tag"
    log "CPAMP v2 运行时已安装至 ${CPAMP_HOME} (${tag})"
  else
    CPAMP_INSTALLED_VER="$tag"
    log "保留已安装的 CPAMP v2 (${tag})"
  fi

  # 2) cpa-retry-proxy
  local rp_asset="cpa-retry-proxy_linux_${ARCH}.tar.gz"
  local rp_archive="$TMP_WORK/${rp_asset}"
  local rp_tag=""
  if [ -f "$manifest" ]; then
    rp_tag="$(python3 - "$manifest" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], "r", encoding="utf-8"))
comp = (data.get("components") or {}).get("cpa-retry-proxy") or {}
print(comp.get("version") or data.get("version") or "")
PY
)" || true
  fi
  log "下载 ${rp_asset}..."
  if ! curl -fsSL --max-time 180 "$(apply_gh_proxy "${RELEASE_BASE}/${rp_asset}")" -o "$rp_archive"; then
    die "下载 ${RELEASE_BASE}/${rp_asset} 失败，请确认 Release 已发布或通过 --release-base 指定地址"
  fi
  verify_sha256_if_listed "$rp_archive" "$mirror_sums" "$rp_asset"
  local rp_stage="$TMP_WORK/extract-retry-proxy"
  mkdir -p "$rp_stage"
  tar -xzf "$rp_archive" -C "$rp_stage"
  local found
  found="$(find "$rp_stage" -type f -name "cpa-retry-proxy" | head -n 1 || true)"
  [ -n "$found" ] || die "压缩包 ${rp_asset} 中未找到 cpa-retry-proxy 二进制"
  mkdir -p "$(dirname "$RETRY_BIN")"
  install -m 0755 "$found" "$RETRY_BIN"
  if [ -n "$rp_tag" ]; then
    printf '%s\n' "$rp_tag" > "${STACK_DIR}/retry-proxy/.version"
    RETRY_INSTALLED_VER="$rp_tag"
  fi
  log "cpa-retry-proxy 已安装至 ${RETRY_BIN}${RETRY_INSTALLED_VER:+ (${RETRY_INSTALLED_VER})}"
}

render_template() {
  local name="$1" dest="$2"
  local local_tmpl=""
  if [ -n "$SCRIPT_DIR" ] && [ -f "${SCRIPT_DIR}/templates/${name}" ]; then
    local_tmpl="${SCRIPT_DIR}/templates/${name}"
  fi
  mkdir -p "$(dirname "$dest")"
  if [ -n "$local_tmpl" ]; then
    cp "$local_tmpl" "$dest"
    return 0
  fi

  # 独立通过 curl | sudo bash 运行时的内置模板
  case "$name" in
    Caddyfile.dual.tmpl)
      cat > "$dest" <<'EOF'
# 1. CPA API 专用域名（仅暴露 /v1/* 经 cpa-retry-proxy 转发到 CPAMP v2 托管 CPA :8317，其余一律 404）
{$API_DOMAIN} {
    @v1 path /v1/*
    handle @v1 {
        reverse_proxy 127.0.0.1:8327 {
            flush_interval -1
            transport http {
                dial_timeout 5s
                response_header_timeout 300s
            }
        }
    }
    handle {
        respond "Not Found" 404
    }
}

# 2. CPAMP v2 控制面板域名（原样透传完整路径，绝不剥离随机控制前缀或 Handoff 路径）
{$PANEL_DOMAIN} {
    reverse_proxy 127.0.0.1:18317 {
        flush_interval -1
        transport http {
            dial_timeout 5s
            response_header_timeout 300s
        }
    }
}
EOF
      ;;
    Caddyfile.single.tmpl)
      cat > "$dest" <<'EOF'
# 客户自带单域名模式（/v1/* 走 cpa-retry-proxy，其余路径原样透传至 CPAMP v2 Ingress :18317）
{$API_DOMAIN} {
    @v1 path /v1/*
    handle @v1 {
        reverse_proxy 127.0.0.1:8327 {
            flush_interval -1
            transport http {
                dial_timeout 5s
                response_header_timeout 300s
            }
        }
    }
    handle {
        reverse_proxy 127.0.0.1:18317 {
            flush_interval -1
            transport http {
                dial_timeout 5s
                response_header_timeout 300s
            }
        }
    }
}
EOF
      ;;
    Caddyfile.ip.tmpl)
      cat > "$dest" <<'EOF'
# 纯 IP 无域名模式（仅监听 :80，/v1/* 走 cpa-retry-proxy，其余原样透传至 CPAMP v2 Ingress :18317）
:80 {
    @v1 path /v1/*
    handle @v1 {
        reverse_proxy 127.0.0.1:8327 {
            flush_interval -1
            transport http {
                dial_timeout 5s
                response_header_timeout 300s
            }
        }
    }
    handle {
        reverse_proxy 127.0.0.1:18317 {
            flush_interval -1
            transport http {
                dial_timeout 5s
                response_header_timeout 300s
            }
        }
    }
}
EOF
      ;;
    cpa-retry-proxy.service)
      cat > "$dest" <<'EOF'
[Unit]
Description=CPA 400 Encrypted Reasoning Retry Proxy
After=network-online.target cpamp.service
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/cpa-stack/retry-proxy
ExecStart=/opt/cpa-stack/retry-proxy/cpa-retry-proxy -listen 127.0.0.1:8327 -target http://127.0.0.1:8317
Restart=always
RestartSec=2
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF
      ;;
    caddy.override.conf)
      cat > "$dest" <<'EOF'
[Service]
# 仅加载非敏感域名配置，避免向 caddy 用户暴露 /etc/cpa-stack.env 中的密钥
EnvironmentFile=-/etc/caddy/cpa-domains.env
EOF
      ;;
    *)
      die "未知模板: $name"
      ;;
  esac
}

upsert_env_key() {
  local file="$1" key="$2" value="$3"
  local tmp="${file}.tmp.$$"
  if [ -L "$file" ]; then
    die "拒绝写入符号链接: $file"
  fi
  if [ -f "$file" ]; then
    awk -v k="$key" -v v="$value" '
      BEGIN { found = 0 }
      $0 ~ ("^" k "=") { print k "=" v; found = 1; next }
      { print }
      END { if (!found) print k "=" v }
    ' "$file" > "$tmp"
  else
    printf '%s=%s\n' "$key" "$value" > "$tmp"
  fi
  chown root:root "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$file"
}

step_configure_services() {
  log "步骤 4/7：配置 Caddy、CPAMP v2 与 cpa-retry-proxy..."

  # Caddy 非敏感域名配置
  mkdir -p /etc/caddy
  umask 022
  cat > "${CADDY_ENV_FILE}.tmp" <<EOF
API_DOMAIN=${API_DOMAIN}
PANEL_DOMAIN=${PANEL_DOMAIN}
EOF
  chmod 644 "${CADDY_ENV_FILE}.tmp"
  mv -f "${CADDY_ENV_FILE}.tmp" "$CADDY_ENV_FILE"

  case "$MODE" in
    dual)   render_template "Caddyfile.dual.tmpl" "$CADDYFILE" ;;
    single) render_template "Caddyfile.single.tmpl" "$CADDYFILE" ;;
    ip)     render_template "Caddyfile.ip.tmpl" "$CADDYFILE" ;;
  esac
  render_template "caddy.override.conf" "/etc/systemd/system/caddy.service.d/cpa-domains.conf"

  (
    set -a
    # shellcheck disable=SC1090
    . "$CADDY_ENV_FILE"
    set +a
    caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null
  ) || die "Caddyfile 校验失败: $CADDYFILE"

  case "$MODE" in
    dual)
      PANEL_ORIGIN="https://${PANEL_DOMAIN}"
      ;;
    single)
      PANEL_ORIGIN="https://${API_DOMAIN}"
      ;;
    ip)
      local pub_ip
      pub_ip="$(detect_public_ip || echo '127.0.0.1')"
      PANEL_ORIGIN="http://${pub_ip}"
      ;;
  esac

  # 调用官方 cpampctl 安装并加固 cpamp.service（暂不 --start，先写入 CPAMP_PUBLIC_ORIGIN 并执行 initialize）
  log "运行 cpampctl install --home ${CPAMP_HOME} --http-addr 127.0.0.1:18317..."
  "${CPAMP_HOME}/cpampctl" install --home "${CPAMP_HOME}" --http-addr 127.0.0.1:18317

  # 原子写入 CPAMP_PUBLIC_ORIGIN（保留 HTTP_ADDR 及既有配置）
  upsert_env_key "$CPAMP_ENV_FILE" "CPAMP_PUBLIC_ORIGIN" "$PANEL_ORIGIN"
  log "已更新 ${CPAMP_ENV_FILE}: CPAMP_PUBLIC_ORIGIN=${PANEL_ORIGIN}"

  render_template "cpa-retry-proxy.service" "/etc/systemd/system/cpa-retry-proxy.service"
  systemctl daemon-reload
}

step_initialize_and_start() {
  log "步骤 5/7：生成 CPAMP v2 初始化 Handoff 链接并启动 3 个核心服务..."
  if systemctl is-active --quiet cpamp 2>/dev/null; then
    systemctl stop cpamp
  fi

  local init_out="" init_rc=0
  set +e
  init_out="$(env \
    CPAMP_HOME="${CPAMP_HOME}" \
    USAGE_DATA_DIR="${CPAMP_HOME}/data" \
    USAGE_DB_PATH="${CPAMP_HOME}/data/usage.sqlite" \
    CPAMP_RUN_DIR="${CPAMP_HOME}/run" \
    CPAMP_LOG_DIR="${CPAMP_HOME}/logs" \
    CPAMP_RUNTIME_TOKEN_FILE="${CPAMP_HOME}/run/runtime-token" \
    CPAMP_PUBLIC_ORIGIN="${PANEL_ORIGIN}" \
    "${CPAMP_HOME}/bin/cpamp" initialize 2>&1)"
  init_rc=$?
  set -e

  HANDOFF_PATH="$(printf '%s\n' "$init_out" | grep -m1 '^/\.well-known/cpamp-bootstrap/ui#handoff=' || true)"
  if [ "$init_rc" -eq 0 ] && [ -n "$HANDOFF_PATH" ]; then
    ALREADY_INITIALIZED="0"
    log "已生成一次性 Handoff 初始化链接"
  elif printf '%s\n' "$init_out" | grep -qi 'already complete'; then
    ALREADY_INITIALIZED="1"
    log "检测到 CPAMP v2 已完成过初始化，保留现有配置与凭据"
  else
    die "cpamp initialize 失败 (exit=${init_rc}): ${init_out}"
  fi

  systemctl enable cpamp cpa-retry-proxy caddy >/dev/null
  systemctl restart cpamp cpa-retry-proxy caddy

  if [ "$ALREADY_INITIALIZED" = "1" ]; then
    ACCESS_INFO="$("${CPAMP_HOME}/cpampctl" access show --home "${CPAMP_HOME}" 2>/dev/null || true)"
  fi
}

wait_tcp_port() {
  local port="$1" tries="${2:-30}"
  local i
  for i in $(seq 1 "$tries"); do
    if (echo > "/dev/tcp/127.0.0.1/${port}") >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

step_self_check() {
  log "步骤 6/7：执行自动验收自检..."
  local svc
  for svc in cpamp cpa-retry-proxy caddy; do
    if ! systemctl is-active --quiet "$svc"; then
      journalctl -u "$svc" -n 20 --no-pager >&2 || true
      die "服务 $svc 未处于 active 状态"
    fi
  done
  log "3 个核心服务均为 active (cpamp / cpa-retry-proxy / caddy)"

  wait_tcp_port 18317 30 || die "CPAMP v2 Ingress 未能在 15 秒内监听 127.0.0.1:18317"
  wait_tcp_port 8327 30 || die "cpa-retry-proxy 未能在 15 秒内监听 127.0.0.1:8327"

  local code_cpamp
  code_cpamp="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:18317/health || echo 000)"
  if [ "$code_cpamp" = "000" ] || [ "$code_cpamp" -ge 500 ]; then
    code_cpamp="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:18317/ || echo 000)"
  fi
  [ "$code_cpamp" != "000" ] && [ "$code_cpamp" -lt 500 ] || die "CPAMP v2 :18317 异常 (HTTP $code_cpamp)"
  log "CPAMP v2 Ingress :18317 响应正常 (HTTP $code_cpamp)"

  if (echo > /dev/tcp/127.0.0.1/8317) >/dev/null 2>&1; then
    local code_no_key
    code_no_key="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8317/v1/models || echo 000)"
    [ "$code_no_key" = "401" ] || die "安全校验失败：无 Key 访问 :8317/v1/models 返回 $code_no_key（期望 401）"
    log "托管 CPA :8317 鉴权校验通过（无 Key 返回 401）"
  else
    log "提示：托管 CPA (:8317) 将在浏览器完成 Handoff 初始化（选择 New Managed）后自动启动"
  fi
}

step_print_card() {
  log "步骤 7/7：生成交付卡片..."
  local api_url
  case "$MODE" in
    dual)   api_url="https://${API_DOMAIN}/v1" ;;
    single) api_url="https://${API_DOMAIN}/v1" ;;
    ip)     api_url="${PANEL_ORIGIN}/v1" ;;
  esac

  cat <<EOF

================ CPA Kit (CPAMP v2 Native) 部署完成 ================
API 接口地址     : ${api_url}（经 cpa-retry-proxy 自动处理 400 重试）
CPAMP 控制面板域 : ${PANEL_ORIGIN}
组件版本         : CPAMP ${CPAMP_INSTALLED_VER:-v2} / cpa-retry-proxy ${RETRY_INSTALLED_VER:-latest}
EOF

  if [ "$ALREADY_INITIALIZED" != "1" ] && [ -n "$HANDOFF_PATH" ]; then
    cat <<EOF

【一次性首次初始化链接（Handoff，请私密发给客户本人打开）】
${PANEL_ORIGIN}${HANDOFF_PATH}

【客户 3 步完成初始化（零密码经手）】
1. 在浏览器打开上方 Handoff 链接；
2. 自行设定管理密码（Admin Key），保持默认控制前缀，连接模式选择「New Managed」；
3. 完成校验后保存系统一次性展示的首个 Client API Key，即可直接请求 ${api_url}。

【常用命令备忘】
- 若 Handoff 链接过期，重新签发：
  sudo systemctl stop cpamp && sudo env USAGE_DATA_DIR=/opt/cpamp/data CPAMP_PUBLIC_ORIGIN=${PANEL_ORIGIN} /opt/cpamp/bin/cpamp initialize && sudo systemctl start cpamp
- 忘记控制面板随机前缀时查看：
  sudo /opt/cpamp/cpampctl access show --home /opt/cpamp
- 如由他人代装，请务必在云厂商控制台重置服务器 SSH 密码。
====================================================================
EOF
  else
    cat <<EOF

【状态】检测到实例已完成初始化，本次重跑已保留既有数据、密钥与控制前缀。
EOF
    if [ -n "$ACCESS_INFO" ]; then
      printf '\n%s\n' "$ACCESS_INFO"
    fi
    cat <<EOF

【常用命令备忘】
- 查看当前控制前缀：sudo /opt/cpamp/cpampctl access show --home /opt/cpamp
- 查看服务状态：    systemctl status cpamp cpa-retry-proxy caddy
====================================================================
EOF
  fi
}

main() {
  parse_args "$@"
  step_preflight
  step_deps_firewall_swap
  step_download_and_extract
  step_configure_services
  step_initialize_and_start
  step_self_check
  step_print_card
}

main "$@"
