# cpa-kit

方案 B（云端二级域名自助分配 + 客户机单机原生部署 + 网页运维与一键更新助手）完整工程框架，与 `api-portal` 彻底解耦。

## 整体架构

```text
【云端：Cloudflare Workers + KV（免费版）】
  https://dns.yourbrand.xyz
    ├─ 客户输入：卡密 + 前缀(如 tom) + VPS IP
    ├─ 校验卡密、保留词、公网 IPv4
    └─ 调 Cloudflare DNS API 一次建 2 条灰云 A 记录（ttl=60, proxied=false）：
         1) tom.yourbrand.xyz       -> 客户 VPS IP  (CPA API 专用)
         2) panel-tom.yourbrand.xyz -> 客户 VPS IP  (管理面板 + 运维页)

【客户 VPS：单机原生 systemd + Caddy】
  Caddy (:80 / :443，自动签发并续期 Let's Encrypt HTTPS)
    ├─ tom.yourbrand.xyz
    │    ├─ /v1/*  ──> 127.0.0.1:8327 (cpa-retry-proxy) ──> 127.0.0.1:8317 (CLIProxyAPI)
    │    └─ /*     ──> 404（彻底隐藏后台）
    └─ panel-tom.yourbrand.xyz
         ├─ /ops/* ──> 127.0.0.1:18320 (cpa-ops 网页运维/一键更新/改密)
         └─ /*     ──> 127.0.0.1:18317 (CPA Manager Plus 管理面板)
```

> `install.sh` 同时支持 3 种模式：**方案 B 双域名**（`--api-domain` + `--panel-domain`）、**单域名**（`--domain`）、**纯 IP**（无参数，`:80` 路径分流）。

## 目录结构

```text
cpa-kit/
├─ cf-dns-worker/           # Cloudflare Worker + KV（自助领双域名 + 卡密管理）
│  ├─ package.json
│  ├─ wrangler.toml
│  ├─ src/index.js          # 前后端一体 + 安全校验 + 回滚 + 限流
│  └─ test/worker.test.mjs  # Node 内置 test runner 单元测试
├─ cpa-retry-proxy/         # 复用 api-portal/deploy/cpa-retry-proxy（400 加密思考块重试代理）
├─ cpa-ops/                 # Go 单二进制网页运维助手（零第三方依赖，go:embed 单页 UI）
│  ├─ go.mod
│  ├─ main.go / handlers.go / auth.go / envfile.go / versions.go / updater.go / system.go
│  ├─ main_test.go
│  └─ web/index.html
├─ installer/
│  ├─ install.sh            # 独立一键安装脚本（内置全部模板，支持 curl | sudo bash）
│  ├─ build-release.sh      # 交叉编译 linux amd64/arm64 并生成 checksums/manifest
│  └─ templates/            # Caddyfile、config.yaml、cpamp config.json、systemd units
└─ docs/
   └─ 客户交付说明书模板.md
```

## 落地顺序（4 步）

1. **部署 `cf-dns-worker`**：独立域名接入 Cloudflare，创建 KV 与最小权限 API Token，配置 Secrets（`CF_API_TOKEN`、`CF_ZONE_ID`、`ADMIN_SECRET`）并绑定 `dns.yourbrand.xyz`。
2. **构建发布包**：在装有 Go 1.22+ 的机器运行 `./installer/build-release.sh --version v0.1.0 --include-upstream`，将 `dist/` 上传到 Cloudflare R2 或 GitHub Release。
3. **测试机验证**：在全新 Ubuntu 24.04 / Debian 12 VPS 跑完「领双域名 → `install.sh` 一键安装 → `/ops/` 改密 → 一键更新与回滚」。
4. **交付客户**：复制安装结束打印的交付卡片，配合 `docs/客户交付说明书模板.md` 发送给客户，提醒客户第一时间重置 SSH 密码并修改 `/ops/` 管理密码。

## 本地开发与校验

```bash
# 1. Cloudflare Worker 单元测试（零依赖，Node 20+）
cd cf-dns-worker && npm test

# 2. Shell 脚本语法检查
bash -n installer/install.sh && bash -n installer/build-release.sh

# 3. Go 服务与重试代理测试（需 Go 1.22+）
cd cpa-retry-proxy && go test ./...
cd ../cpa-ops && go test ./...

# 4. 交叉编译发布包（需 Go 1.22+）
./installer/build-release.sh --version v0.1.0
```

## 关键实现约定

- **密钥隔离**：全部敏感密钥集中于 `/etc/cpa-stack.env`（`chmod 600`）；Caddy 仅加载非敏感的 `/etc/caddy/cpa-domains.env`（`chmod 644`），避免向 `caddy` 用户暴露后台密钥。
- **CPAMP v1.14.x 适配**：通过 `store-cpa-connection` 将 CPA 管理地址和密钥写入加密 SQLite；改密流程停止 `cpa-manager-plus` 后调用 `reset-admin-key --admin-key-file` 同步 SQLite 凭据并更新 `/etc/cpa-stack.env`，**绝不修改 `CPA_MANAGEMENT_KEY`**。
- **CPAMP 大版本保护**：`cpa-ops` 检测到 `1.x -> 2.x` 主版本跨度时阻止自动覆盖更新，防止破坏 1.x SQLite 数据库结构。
- **上游资产命名兼容**：`CLIProxyAPI` Linux ARM64 资产为 `linux_aarch64.tar.gz`（排除 `_no-plugin`），`cpamp` Linux ARM64 资产为 `linux_arm64.tar.gz`。
