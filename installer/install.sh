#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# CPA Kit 一键安装脚本（支持方案 B 双域名 / 单域名 / 纯 IP 三种模式）
#
# 示例：
#   1) 方案 B 双域名（推荐）
#      curl -fsSL https://dl.yourbrand.xyz/install.sh | sudo bash -s -- \
#        --api-domain tom.yourbrand.xyz --panel-domain panel-tom.yourbrand.xyz
#   2) 单域名路径分流
#      curl -fsSL https://dl.yourbrand.xyz/install.sh | sudo bash -s -- --domain cpa.customer.com
#   3) 纯 IP（无域名，仅 :80）
#      curl -fsSL https://dl.yourbrand.xyz/install.sh | sudo bash
# ==============================================================================

STACK_DIR="/opt/cpa-stack"
ENV_FILE="/etc/cpa-stack.env"
CADDY_ENV_FILE="/etc/caddy/cpa-domains.env"
CADDYFILE="/etc/caddy/Caddyfile"
RELEASE_BASE="${CPA_RELEASE_BASE:-https://github.com/zhuhang2000/cpa-kit/releases/latest/download}"
GH_PROXY="${GH_PROXY:-}"
API_DOMAIN=""
PANEL_DOMAIN=""
MODE="ip"
SKIP_DNS_CHECK="0"
UPSTREAM_DIRECT="0"
FORCE="0"

CPA_REPO="router-for-me/CLIProxyAPI"
CPAMP_REPO="cpamp-hq/cpamp"
CPAMP_PIN_MAJOR="1"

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
  --release-base <url>    二进制发布目录 URL（默认: $CPA_RELEASE_BASE）
  --gh-proxy <url>        GitHub 下载加速前缀（例如 https://ghfast.top）
  --upstream-direct       直接从 GitHub Releases 下载 CLIProxyAPI 与 CPAMP
  --skip-dns-check        跳过 DNS A 记录预检
  --force                 允许覆盖已存在的配置文件（仍保留既有密钥）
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
      --upstream-direct)
        UPSTREAM_DIRECT="1"
        shift
        ;;
      --skip-dns-check)
        SKIP_DNS_CHECK="1"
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
    x86_64|amd64)  ARCH="amd64"; CPA_ARCH="amd64" ;;
    aarch64|arm64) ARCH="arm64"; CPA_ARCH="aarch64" ;;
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

step_deps_and_firewall() {
  log "步骤 2/7：安装基础依赖、Caddy 与防火墙放行..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq curl tar ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https openssl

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
}

read_env_val() {
  local file="$1" key="$2"
  [ -f "$file" ] || return 1
  local line
  line="$(grep -E "^${key}=" "$file" | tail -n 1 || true)"
  [ -n "$line" ] || return 1
  local val="${line#*=}"
  val="${val%\"}"
  val="${val#\"}"
  val="${val%\'}"
  val="${val#\'}"
  printf '%s' "$val"
}

rand_hex() {
  openssl rand -hex "$1"
}

rand_alnum() {
  local len="$1"
  openssl rand -base64 64 | tr -dc 'A-Za-z0-9' | head -c "$len"
}

step_generate_env() {
  log "步骤 3/7：生成一机一密配置 ($ENV_FILE)..."
  CPA_MANAGEMENT_KEY="$(read_env_val "$ENV_FILE" "CPA_MANAGEMENT_KEY" || true)"
  CPAMP_ADMIN_KEY="$(read_env_val "$ENV_FILE" "CPAMP_ADMIN_KEY" || true)"
  INITIAL_API_KEY="$(read_env_val "$ENV_FILE" "INITIAL_API_KEY" || true)"
  if [ -z "$GH_PROXY" ]; then
    GH_PROXY="$(read_env_val "$ENV_FILE" "GH_PROXY" || true)"
  fi

  # 幂等保护：已有密钥绝不覆盖，避免破坏现有 CPA 哈希或引发 401 封 IP
  [ -n "$CPA_MANAGEMENT_KEY" ] || CPA_MANAGEMENT_KEY="$(rand_hex 16)"
  [ -n "$CPAMP_ADMIN_KEY" ]    || CPAMP_ADMIN_KEY="$(rand_alnum 20)"
  [ -n "$INITIAL_API_KEY" ]    || INITIAL_API_KEY="sk-$(rand_hex 16)"

  umask 077
  cat > "${ENV_FILE}.tmp" <<EOF
# CPA Kit 集中敏感配置（chmod 600，切勿暴露给 caddy 或外部）
CPA_MANAGEMENT_KEY=${CPA_MANAGEMENT_KEY}
CPAMP_ADMIN_KEY=${CPAMP_ADMIN_KEY}
CPA_MANAGER_ADMIN_KEY=${CPAMP_ADMIN_KEY}
INITIAL_API_KEY=${INITIAL_API_KEY}
API_DOMAIN=${API_DOMAIN}
PANEL_DOMAIN=${PANEL_DOMAIN}
GH_PROXY=${GH_PROXY}
EOF
  chmod 600 "${ENV_FILE}.tmp"
  mv -f "${ENV_FILE}.tmp" "$ENV_FILE"

  # 给 Caddy 单独写非敏感域名文件，避免向 caddy 用户泄露密钥
  mkdir -p /etc/caddy
  umask 022
  cat > "${CADDY_ENV_FILE}.tmp" <<EOF
API_DOMAIN=${API_DOMAIN}
PANEL_DOMAIN=${PANEL_DOMAIN}
EOF
  chmod 644 "${CADDY_ENV_FILE}.tmp"
  mv -f "${CADDY_ENV_FILE}.tmp" "$CADDY_ENV_FILE"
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

extract_binary() {
  local archive="$1" bin_name="$2" dest="$3"
  local stage="$TMP_WORK/extract-${bin_name}-$$"
  rm -rf "$stage"
  mkdir -p "$stage"
  tar -xzf "$archive" -C "$stage"
  local found
  found="$(find "$stage" -type f -name "$bin_name" | head -n 1 || true)"
  [ -n "$found" ] || die "压缩包 $archive 中未找到二进制 $bin_name"
  mkdir -p "$(dirname "$dest")"
  install -m 0755 "$found" "$dest"
}

fetch_github_latest_asset() {
  local repo="$1" suffix="$2" exclude_substr="${3:-}" require_major="${4:-}"
  local api_url="https://api.github.com/repos/${repo}/releases/latest"
  if [ -n "$require_major" ]; then
    api_url="https://api.github.com/repos/${repo}/releases?per_page=15"
  fi
  local json_file="$TMP_WORK/gh-$(echo "$repo" | tr '/' '_').json"
  curl -fsSL --max-time 20 -H "Accept: application/vnd.github+json" -H "User-Agent: cpa-kit-installer" "$api_url" -o "$json_file" \
    || die "获取 $repo GitHub Release 元数据失败"

  python3 - "$json_file" "$suffix" "$exclude_substr" "$require_major" <<'PY'
import json, sys
path, suffix, exclude_sub, req_major = sys.argv[1:5]
data = json.load(open(path, "r", encoding="utf-8"))
releases = data if isinstance(data, list) else [data]
for rel in releases:
    if rel.get("draft") or rel.get("prerelease"):
        continue
    tag = str(rel.get("tag_name") or "")
    if req_major and not tag.lstrip("v").startswith(req_major + "."):
        continue
    asset_url = asset_name = sums_url = ""
    for a in rel.get("assets") or []:
        name = str(a.get("name") or "")
        url = str(a.get("browser_download_url") or "")
        if name.lower() == "checksums.txt":
            sums_url = url
        if exclude_sub and exclude_sub in name.lower():
            continue
        if name.lower().endswith(suffix.lower()):
            asset_name, asset_url = name, url
    if asset_url:
        print(f"{tag}\t{asset_name}\t{asset_url}\t{sums_url}")
        sys.exit(0)
sys.exit(1)
PY
}

download_component_from_mirror_or_github() {
  local id="$1" bin_name="$2" dest="$3" ver_file="$4" repo="$5" suffix="$6" exclude_sub="$7" req_major="$8" manifest="$9"
  local tag="" asset_name="" asset_url="" sums_url=""
  local archive="" sums_file=""

  if [ "$UPSTREAM_DIRECT" != "1" ] && [ -f "$manifest" ]; then
    local entry
    entry="$(python3 - "$manifest" "$id" "$ARCH" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], "r", encoding="utf-8"))
comp = (data.get("components") or {}).get(sys.argv[2]) or {}
item = (comp.get("assets") or {}).get(sys.argv[3]) or {}
if item.get("file"):
    print(f"{comp.get('version','')}\t{item['file']}")
PY
)" || true
    if [ -n "$entry" ]; then
      IFS=$'\t' read -r tag asset_name <<< "$entry"
      archive="$TMP_WORK/$asset_name"
      sums_file="$TMP_WORK/mirror-checksums.txt"
      log "从发布镜像下载 ${id} (${asset_name})..."
      curl -fsSL --max-time 300 "$(apply_gh_proxy "${RELEASE_BASE}/${asset_name}")" -o "$archive"
      verify_sha256_if_listed "$archive" "$sums_file" "$asset_name"
      extract_binary "$archive" "$bin_name" "$dest"
      [ -n "$tag" ] && printf '%s\n' "$tag" > "$ver_file"
      return 0
    fi
  fi

  if [ -n "$repo" ]; then
    log "从 GitHub Releases 获取 ${repo} 最新匹配版本..."
    local line
    line="$(fetch_github_latest_asset "$repo" "$suffix" "$exclude_sub" "$req_major")" \
      || die "未找到 $repo 匹配 $suffix 的发布包"
    IFS=$'\t' read -r tag asset_name asset_url sums_url <<< "$line"
    archive="$TMP_WORK/$asset_name"
    log "下载 ${asset_name} (${tag})..."
    curl -fsSL --max-time 300 "$(apply_gh_proxy "$asset_url")" -o "$archive"
    if [ -n "$sums_url" ]; then
      sums_file="$TMP_WORK/sums-${id}.txt"
      if curl -fsSL --max-time 30 "$(apply_gh_proxy "$sums_url")" -o "$sums_file"; then
        verify_sha256_if_listed "$archive" "$sums_file" "$asset_name"
      fi
    fi
    extract_binary "$archive" "$bin_name" "$dest"
    printf '%s\n' "$tag" > "$ver_file"
    return 0
  fi

  # 本仓自研二进制（cpa-retry-proxy / cpa-ops）：优先发布镜像，兜底本地 dist 目录
  asset_name="${id}_linux_${ARCH}.tar.gz"
  archive="$TMP_WORK/$asset_name"
  sums_file="$TMP_WORK/mirror-checksums.txt"
  log "下载 ${asset_name}..."
  if ! curl -fsSL --max-time 180 "$(apply_gh_proxy "${RELEASE_BASE}/${asset_name}")" -o "$archive"; then
    die "下载 ${RELEASE_BASE}/${asset_name} 失败，请先执行 build-release.sh 上传发布包或通过 --release-base 指定地址"
  fi
  verify_sha256_if_listed "$archive" "$sums_file" "$asset_name"
  extract_binary "$archive" "$bin_name" "$dest"
  [ -n "$tag" ] && printf '%s\n' "$tag" > "$ver_file"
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

{$PANEL_DOMAIN} {
    redir /ops /ops/ 308
    handle /ops/* {
        reverse_proxy 127.0.0.1:18320 {
            flush_interval -1
        }
    }
    handle {
        reverse_proxy 127.0.0.1:18317
    }
}
EOF
      ;;
    Caddyfile.single.tmpl)
      cat > "$dest" <<'EOF'
{$API_DOMAIN} {
    redir /ops /ops/ 308
    handle /v1/* {
        reverse_proxy 127.0.0.1:8327 {
            flush_interval -1
            transport http {
                dial_timeout 5s
                response_header_timeout 300s
            }
        }
    }
    handle /ops/* {
        reverse_proxy 127.0.0.1:18320 {
            flush_interval -1
        }
    }
    handle {
        reverse_proxy 127.0.0.1:18317
    }
}
EOF
      ;;
    Caddyfile.ip.tmpl)
      cat > "$dest" <<'EOF'
:80 {
    redir /ops /ops/ 308
    handle /v1/* {
        reverse_proxy 127.0.0.1:8327 {
            flush_interval -1
            transport http {
                dial_timeout 5s
                response_header_timeout 300s
            }
        }
    }
    handle /ops/* {
        reverse_proxy 127.0.0.1:18320 {
            flush_interval -1
        }
    }
    handle {
        reverse_proxy 127.0.0.1:18317
    }
}
EOF
      ;;
    config.yaml.tmpl)
      cat > "$dest" <<'EOF'
config-version: 8

server:
  host: "127.0.0.1"
  port: 8317
  response-compression:
    enabled: true
    min-bytes: 1024

management:
  allow-remote: false
  secret-key: "__CPA_MANAGEMENT_KEY__"
  disable-control-panel: true

access:
  api-keys:
    - "__INITIAL_API_KEY__"

routing:
  strategy: "round-robin"
  retry:
    request-retry: 3

oauth:
  auth-dir: "/opt/cpa-stack/cli-proxy/auths"

observability:
  logs:
    debug: false
    logging-to-file: false
    request-log: false
  usage:
    usage-statistics-enabled: true
    redis-usage-queue-retention-seconds: 3600
EOF
      ;;
    cpamp-config.json.tmpl)
      cat > "$dest" <<'EOF'
{
  "httpAddr": "127.0.0.1:18317",
  "dataDir": "/opt/cpa-stack/cpamp/data",
  "dataKeyPath": "/opt/cpa-stack/cpamp/data/data.key",
  "collectorMode": "auto",
  "queue": "usage",
  "popSide": "right",
  "batchSize": 100,
  "pollIntervalMs": 500,
  "queryLimit": 50000
}
EOF
      ;;
    cliproxy.service)
      cat > "$dest" <<'EOF'
[Unit]
Description=CLIProxyAPI Gateway
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/cpa-stack/cli-proxy
ExecStart=/opt/cpa-stack/cli-proxy/cli-proxy-api -config /opt/cpa-stack/cli-proxy/config.yaml
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF
      ;;
    cpa-retry-proxy.service)
      cat > "$dest" <<'EOF'
[Unit]
Description=CPA 400 Encrypted Reasoning Retry Proxy
After=network-online.target cliproxy.service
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
    cpa-manager-plus.service)
      cat > "$dest" <<'EOF'
[Unit]
Description=CPA Manager Plus
After=network-online.target cliproxy.service
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/cpa-stack/cpamp
EnvironmentFile=/etc/cpa-stack.env
Environment="CPA_MANAGER_CONFIG=/opt/cpa-stack/cpamp/config.json"
Environment="USAGE_DATA_DIR=/opt/cpa-stack/cpamp/data"
Environment="USAGE_DB_PATH=/opt/cpa-stack/cpamp/data/usage.sqlite"
Environment="CPA_MANAGER_DATA_KEY_PATH=/opt/cpa-stack/cpamp/data/data.key"
Environment="CPA_UPSTREAM_URL="
Environment="CPA_MANAGEMENT_KEY="
Environment="CPA_MANAGEMENT_KEY_FILE="
ExecStart=/opt/cpa-stack/cpamp/cpa-manager-plus
Restart=on-failure
RestartSec=5s
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF
      ;;
    cpa-ops.service)
      cat > "$dest" <<'EOF'
[Unit]
Description=CPA Web Ops and One-Click Updater
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/cpa-stack/ops
ExecStart=/opt/cpa-stack/ops/cpa-ops -listen 127.0.0.1:18320 -env-file /etc/cpa-stack.env -stack-dir /opt/cpa-stack
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
      ;;
    caddy.override.conf)
      cat > "$dest" <<'EOF'
[Service]
EnvironmentFile=-/etc/caddy/cpa-domains.env
EOF
      ;;
    *)
      die "未知模板: $name"
      ;;
  esac
}

step_install_binaries_and_configs() {
  log "步骤 4/7：下载并安装 4 个核心二进制与配置文件..."
  mkdir -p "$STACK_DIR/cli-proxy/auths" "$STACK_DIR/cpamp/data" "$STACK_DIR/retry-proxy" "$STACK_DIR/ops"

  local manifest="$TMP_WORK/manifest.json"
  local mirror_sums="$TMP_WORK/mirror-checksums.txt"
  if [ "$UPSTREAM_DIRECT" != "1" ]; then
    curl -fsSL --max-time 15 "$(apply_gh_proxy "${RELEASE_BASE}/manifest.json")" -o "$manifest" 2>/dev/null || rm -f "$manifest"
    curl -fsSL --max-time 15 "$(apply_gh_proxy "${RELEASE_BASE}/checksums.txt")" -o "$mirror_sums" 2>/dev/null || rm -f "$mirror_sums"
  fi

  download_component_from_mirror_or_github \
    "cliproxy" "cli-proxy-api" "$STACK_DIR/cli-proxy/cli-proxy-api" "$STACK_DIR/cli-proxy/.version" \
    "$CPA_REPO" "linux_${CPA_ARCH}.tar.gz" "no-plugin" "" "$manifest"

  download_component_from_mirror_or_github \
    "cpamp" "cpa-manager-plus" "$STACK_DIR/cpamp/cpa-manager-plus" "$STACK_DIR/cpamp/.version" \
    "$CPAMP_REPO" "linux_${ARCH}.tar.gz" "" "$CPAMP_PIN_MAJOR" "$manifest"

  download_component_from_mirror_or_github \
    "cpa-retry-proxy" "cpa-retry-proxy" "$STACK_DIR/retry-proxy/cpa-retry-proxy" "$STACK_DIR/retry-proxy/.version" \
    "" "" "" "" "$manifest"

  download_component_from_mirror_or_github \
    "cpa-ops" "cpa-ops" "$STACK_DIR/ops/cpa-ops" "$STACK_DIR/ops/.version" \
    "" "" "" "" "$manifest"

  # 仅在首次安装或 --force 时重写业务配置，避免覆盖客户已添加的 API Keys / 设置
  if [ ! -f "$STACK_DIR/cli-proxy/config.yaml" ] || [ "$FORCE" = "1" ]; then
    local cfg_tmp="$TMP_WORK/config.yaml"
    render_template "config.yaml.tmpl" "$cfg_tmp"
    sed -e "s|__CPA_MANAGEMENT_KEY__|${CPA_MANAGEMENT_KEY}|g" \
        -e "s|__INITIAL_API_KEY__|${INITIAL_API_KEY}|g" \
        "$cfg_tmp" > "$STACK_DIR/cli-proxy/config.yaml"
    chmod 600 "$STACK_DIR/cli-proxy/config.yaml"
  else
    log "保留已存在的 $STACK_DIR/cli-proxy/config.yaml"
  fi

  if [ ! -f "$STACK_DIR/cpamp/config.json" ] || [ "$FORCE" = "1" ]; then
    render_template "cpamp-config.json.tmpl" "$STACK_DIR/cpamp/config.json"
    chmod 644 "$STACK_DIR/cpamp/config.json"
  else
    log "保留已存在的 $STACK_DIR/cpamp/config.json"
  fi

  case "$MODE" in
    dual)   render_template "Caddyfile.dual.tmpl" "$CADDYFILE" ;;
    single) render_template "Caddyfile.single.tmpl" "$CADDYFILE" ;;
    ip)     render_template "Caddyfile.ip.tmpl" "$CADDYFILE" ;;
  esac

  # 用非敏感域名环境变量校验 Caddyfile
  (
    set -a
    # shellcheck disable=SC1090
    . "$CADDY_ENV_FILE"
    set +a
    caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null
  ) || die "Caddyfile 校验失败: $CADDYFILE"
}

wait_tcp_port() {
  local port="$1" tries="${2:-20}"
  local i
  for i in $(seq 1 "$tries"); do
    if (echo > "/dev/tcp/127.0.0.1/${port}") >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

step_systemd_and_bootstrap() {
  log "步骤 5/7：注册并启动 systemd 服务..."
  render_template "cliproxy.service" "/etc/systemd/system/cliproxy.service"
  render_template "cpa-retry-proxy.service" "/etc/systemd/system/cpa-retry-proxy.service"
  render_template "cpa-manager-plus.service" "/etc/systemd/system/cpa-manager-plus.service"
  render_template "cpa-ops.service" "/etc/systemd/system/cpa-ops.service"
  render_template "caddy.override.conf" "/etc/systemd/system/caddy.service.d/cpa-domains.conf"

  systemctl daemon-reload
  systemctl enable cliproxy cpa-retry-proxy cpa-manager-plus cpa-ops caddy >/dev/null

  systemctl restart cliproxy
  wait_tcp_port 8317 20 || die "cliproxy 未能在 10 秒内监听 127.0.0.1:8317"

  # 首次将 CPA 管理密钥导入 CPAMP 的加密 SQLite（完成后立即删除临时密钥文件）
  if [ ! -f "$STACK_DIR/cpamp/data/usage.sqlite" ] || [ "$FORCE" = "1" ]; then
    local mgmt_key_file="$TMP_WORK/cpa-mgmt-key"
    umask 077
    printf '%s\n' "$CPA_MANAGEMENT_KEY" > "$mgmt_key_file"
    chmod 600 "$mgmt_key_file"
    log "正在将 CPA 管理连接导入 CPAMP 加密存储..."
    env -u CPA_MANAGEMENT_KEY -u CPA_MANAGEMENT_KEY_FILE -u CPA_UPSTREAM_URL \
      CPA_MANAGER_CONFIG="$STACK_DIR/cpamp/config.json" \
      USAGE_DATA_DIR="$STACK_DIR/cpamp/data" \
      USAGE_DB_PATH="$STACK_DIR/cpamp/data/usage.sqlite" \
      CPA_MANAGER_DATA_KEY_PATH="$STACK_DIR/cpamp/data/data.key" \
      "$STACK_DIR/cpamp/cpa-manager-plus" store-cpa-connection \
      --cpa-base-url "http://127.0.0.1:8317" \
      --management-key-file "$mgmt_key_file" \
      --db-path "$STACK_DIR/cpamp/data/usage.sqlite" \
      --data-key-path "$STACK_DIR/cpamp/data/data.key" \
      || die "CPAMP store-cpa-connection 导入失败"
    rm -f "$mgmt_key_file"
  else
    log "保留既有 CPAMP SQLite 数据库，跳过重复导入 CPA 连接"
  fi

  systemctl restart cpa-retry-proxy cpa-manager-plus cpa-ops caddy
}

step_self_check() {
  log "步骤 6/7：执行自动验收自检..."
  sleep 2
  local svc
  for svc in cliproxy cpa-retry-proxy cpa-manager-plus cpa-ops caddy; do
    if ! systemctl is-active --quiet "$svc"; then
      journalctl -u "$svc" -n 20 --no-pager >&2 || true
      die "服务 $svc 未处于 active 状态"
    fi
  done
  log "5 个核心服务均为 active"

  local code_no_key
  code_no_key="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8317/v1/models || echo 000)"
  [ "$code_no_key" = "401" ] || die "安全校验失败：无 Key 访问 :8317/v1/models 返回 $code_no_key（期望 401）"

  local code_with_key
  code_with_key="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H "Authorization: Bearer ${INITIAL_API_KEY}" http://127.0.0.1:8327/v1/models || echo 000)"
  if [ "$code_with_key" = "401" ] || [ "$code_with_key" = "000" ] || [ "$code_with_key" -ge 500 ]; then
    warn "带初始 API Key 访问 :8327/v1/models 返回 $code_with_key（上游 OAuth 未登录时部分版本返回非 200 属正常）"
  else
    log "带初始 API Key 经重试代理访问通过 (HTTP $code_with_key)"
  fi

  local code_cpamp code_ops
  code_cpamp="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:18317/ || echo 000)"
  [ "$code_cpamp" != "000" ] && [ "$code_cpamp" -lt 500 ] || die "CPAMP :18317 异常 (HTTP $code_cpamp)"

  code_ops="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:18320/ops/health || echo 000)"
  [ "$code_ops" = "200" ] || die "cpa-ops :18320/ops/health 异常 (HTTP $code_ops)"

  log "本机鉴权与服务连通性自检全部通过"
}

step_print_card() {
  log "步骤 7/7：生成交付卡片..."
  local api_url panel_url ops_url
  case "$MODE" in
    dual)
      api_url="https://${API_DOMAIN}/v1"
      panel_url="https://${PANEL_DOMAIN}"
      ops_url="https://${PANEL_DOMAIN}/ops/"
      ;;
    single)
      api_url="https://${API_DOMAIN}/v1"
      panel_url="https://${API_DOMAIN}"
      ops_url="https://${API_DOMAIN}/ops/"
      ;;
    ip)
      local ip
      ip="$(detect_public_ip || echo '<VPS_IP>')"
      api_url="http://${ip}/v1"
      panel_url="http://${ip}"
      ops_url="http://${ip}/ops/"
      ;;
  esac

  cat <<EOF

================ CPA 环境部署完成 ================
API 接口地址   : ${api_url}
初始 API Key   : ${INITIAL_API_KEY}（可在面板增删）
CPA 管理面板   : ${panel_url}
运维与一键更新 : ${ops_url}
初始管理密码   : ${CPAMP_ADMIN_KEY}

【安全接管 2 步提醒】
1. 如由他人代装，请立刻在云厂商控制台重置服务器 SSH 密码；
2. 登录运维页 /ops/，点击「修改管理密码」替换为您的专属密码。
==================================================
EOF
}

main() {
  parse_args "$@"
  step_preflight
  step_deps_and_firewall
  step_generate_env
  step_install_binaries_and_configs
  step_systemd_and_bootstrap
  step_self_check
  step_print_card
}

main "$@"
