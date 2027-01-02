# cpa-kit

方案 B（云端二级域名自助分配 + 客户机 CPAMP v2 Native 单机部署 + 400 加密思考块自动重试代理）完整工程框架，与 `api-portal` 彻底解耦。

> 自 **CPAMP v2** 起，官方原生包已内置受管 `cli-proxy-api` v8、随机控制前缀、首次 Handoff 浏览器设密码、签名槽位在线自升级与回滚、受管 CPA 在线升级、日志与运行态页面；因此本项目已**彻底退役自研 `cpa-ops`**，每台客户 VPS 仅需维护 **3 个 systemd 服务**。

## 整体架构

```text
【云端：Cloudflare Workers + KV（免费版）】
  https://dns.openclaw-deploy.top
    ├─ 客户输入：卡密 + 平台前缀或自带域名 + VPS IP
    ├─ 平台域名：自动创建 1 条 A 记录，tom.<域名> 指向客户 VPS IP
    └─ 自带域名：客户自行添加 1 条 A 记录，激活页可检查解析

【客户 VPS：初始化完成后常驻 3 个 systemd 服务】
  Caddy (:80 / :443，自动签发并续期 Let's Encrypt HTTPS)
    └─ tom.<域名>
         ├─ /v1/* ──> 127.0.0.1:8327 (cpa-retry-proxy) ──> 127.0.0.1:8317 (CPAMP v2 托管 CPA)
         └─ 其他路径 ──> 127.0.0.1:18317 (CPAMP v2 Ingress，原样透传不剥前缀)
                         └─ 内置：Handoff 初始化 / 随机控制路径面板 / 在线升级与回滚 / 托管 CPA 日志
```

> `install.sh` 支持 2 种模式：**单域名（默认）**（`--domain`）与**纯 IP**（无参数，`:80` 路径分流）。

## 目录结构

```text
cpa-kit/
├─ .github/workflows/
│  └─ release.yml           # 推送 v* tag 自动跑测试、交叉编译 cpa-retry-proxy 并发布 Release
├─ cf-dns-worker/           # Cloudflare Worker + KV（自助领单域名 + 卡密管理）
│  ├─ package.json
│  ├─ wrangler.toml
│  ├─ src/
│  │  ├─ index.js           # Worker 入口路由与向后兼容重导出
│  │  ├─ claim.js           # 客户自助激活与单 A 记录创建（含失败回滚）
│  │  ├─ admin.js           # 管理员生成/查询/改 IP/吊销接口
│  │  ├─ cloudflare.js      # Cloudflare DNS API 封装
│  │  ├─ validation.js      # 卡密/前缀/公网 IPv4 校验与安全比较
│  │  ├─ http.js            # 响应头、鉴权、JSON 解析与 URL 辅助函数
│  │  ├─ page.js            # 激活绑定单页 HTML 渲染
│  │  └─ postcard.js        # 内联 SVG 品牌标与插画
│  └─ test/worker.test.mjs  # Node 内置 test runner 单元测试
├─ cpa-retry-proxy/         # 复用 api-portal/deploy/cpa-retry-proxy（400 加密思考块重试代理）
└─ installer/
   ├─ install.sh            # 独立一键安装脚本（内置全部模板，支持 curl | sudo bash）
   ├─ build-release.sh      # 交叉编译 linux amd64/arm64 并生成 checksums/manifest
   └─ templates/            # 双/单/IP Caddyfile、caddy.override.conf、cpa-retry-proxy.service
```

> `docs/` 目录默认被 `.gitignore` 忽略（本地保存交付说明模板与运维速查手册）。

## 落地顺序（4 步）

1. **部署 `cf-dns-worker`**：独立域名接入 Cloudflare，创建 KV 与最小权限 API Token，配置 Secrets（`CF_API_TOKEN`、`CF_ZONE_ID`、`ADMIN_SECRET`）并绑定 `dns.<域名>`。
2. **自动构建发布**：向仓库推送 `v*` tag（如 `v0.2.0`），GitHub Actions 自动交叉编译 `cpa-retry-proxy`（`linux/amd64`、`linux/arm64`）并与 `install.sh`、`manifest.json`、`checksums.txt` 一并发布到 GitHub Releases。
3. **测试机验证**：在全新 Ubuntu 24.04 / Debian 12 VPS 跑完「领单域名 → `install.sh` 一键安装（含低内存自动 1G swap）→ 打开 Handoff 链接设密码并选 `New Managed` → 调 `/v1/models` 验收」。
4. **交付客户**：将安装完成打印的 **一次性 Handoff 链接** 私密发给客户本人打开设置密码（实现零密码经手），配合 `docs/客户交付说明书模板.md` 交付。

## 本地开发与校验

### 本地运维台

在仓库根目录使用 Node.js 20.12+ 运行 `npm --prefix cf-dns-worker run ops`，打开 [http://127.0.0.1:8789](http://127.0.0.1:8789)。仅监听本机，连接 `wrangler.toml` 配置的线上 Worker。

- 卡密和密钥操作由本机服务读取 `cf-dns-worker/.dev.vars`。轮换时先修改文件，再在「Worker 管理」中逐项上传。部署和日志使用本机 Wrangler 登录状态。
- 打开「卡密管理」时通过本机 Wrangler 自动同步线上 KV 历史卡密和绑定状态，也可点击「刷新记录」重新同步。
- VPS 运维使用本机 SSH 配置和密钥。首次连接先在终端核对主机指纹，目标需支持 root 或免密 sudo。
- 发版按勾选文件提交当前工作区内容，推送 `main` 和版本标签。未勾选文件时只发布当前提交。

### 开发校验

```bash
# 1. Cloudflare Worker 单元测试（零依赖，Node 20+）
cd cf-dns-worker && npm test

# 2. Shell 脚本语法检查
bash -n installer/install.sh && bash -n installer/build-release.sh

# 3. Go 重试代理测试（需 Go 1.22+）
cd cpa-retry-proxy && go test ./...

# 4. 交叉编译发布包（需 Go 1.22+，可选 --include-upstream 镜像 CPAMP v2 原生包）
./installer/build-release.sh --version v0.2.0
```

## 关键实现约定

- **首次安装分两阶段**：初始化期间 Caddy 将全部请求交给 CPAMP Ingress。临时任务 `cpa-activate-routing.service` 等待管理和推理路由生效，并确认带前缀的推理入口和重试代理无 Key 时均返回 401，再热加载 `/v1/*` 分流并退出。终端断开或等待超时不影响切换。
- **原样透传不剥前缀**：单域名模式下，Caddy 将 `/v1/*` 以外的请求原样反代到 `127.0.0.1:18317`，绝不剥离 CPAMP v2 的随机控制路径或 `/.well-known/cpamp-bootstrap/ui` Handoff 路径。
- **保留干净 API 入口**：API 域名仅将 `/v1/*` 经 `cpa-retry-proxy`（`127.0.0.1:8327`）转发到受管 CPA（`127.0.0.1:8317`），既避免客户配带随机推理前缀，又保留 `400 thinking_signature_invalid` 自动剥离重试与完整用量采集。
- **低内存保护**：`install.sh` 检测到内存 ≤ 2 GiB 且无 swap 时，会自动创建 1 GiB `/swapfile`（可用 `--skip-swap` 跳过），避免在线升级解压或 SQLite 整理时 OOM。
- **幂等升级不丢数据**：重跑 `install.sh` 仅更新 `bin/`、`share/` 等运行时文件，保留既有 `/opt/cpamp/{data,run,logs,cpamp.env}`。
- **Caddy 环境变量隔离**：Caddy 仅加载非敏感的 `/etc/caddy/cpa-domains.env`（`chmod 644`），不接触 `/opt/cpamp/cpamp.env`（`chmod 600`）。
