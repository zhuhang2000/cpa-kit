import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";
import { validateDomain, validatePublicIPv4 } from "../../src/validation.js";
import { publish } from "./release.mjs";

const cwd = new URL("../../", import.meta.url);
const services = ["cpamp", "cpa-retry-proxy", "caddy"];

function command(program, args, { log, signal }, input = "") {
  return new Promise((resolve, reject) => {
    // Wrangler spawns child processes. Stop the whole group on stream disconnect.
    const child = spawn(program, args, {
      cwd, detached: true, stdio: "pipe",
      env: { ...process.env, NO_COLOR: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
    });
    const stop = () => {
      try { process.kill(-child.pid, "SIGTERM"); } catch { /* already exited */ }
    };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", line => log(stripVTControlCharacters(line)));
    }
    child.stdin.on("error", () => {}); // SSH can close stdin before reading on a connection failure.
    child.stdin.end(input);
    child.once("error", error => reject(new Error("无法启动 " + program + "，请检查本机环境。" + error.code)));
    child.once("close", code => {
      signal.removeEventListener("abort", stop);
      if (code === 0 || signal.aborted) resolve();
      else reject(new Error(program + " 执行失败，退出码 " + code + "。请查看上方输出。"));
    });
  });
}

function address(value) {
  const ip = validatePublicIPv4(value);
  if (ip.ok) return "http://" + ip.value;
  const domain = validateDomain(value, "");
  if (!domain.ok) throw new Error("请填写完整域名或公网 IPv4，不含协议、端口或路径。");
  return "https://" + domain.value;
}

function ssh(data, context, script) {
  const target = String(data.target ?? "").trim();
  if (!/^(?:[\w][\w.-]{0,63}@)?[\w][\w.-]{0,252}$/.test(target)) {
    throw new Error("请填写本机 SSH 别名或 user@host，端口和密钥请在 SSH 配置中指定。");
  }
  context.log("SSH → " + target);
  return command("ssh", [
    "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=12", "-o", "StrictHostKeyChecking=yes",
    "-o", "ForwardAgent=no", "-o", "ClearAllForwardings=yes", "--", target,
    'if [ "$(id -u)" = 0 ]; then exec bash -se; else exec sudo -n bash -se; fi',
  ], context, "set -o pipefail\n" + script + "\n");
}

async function verify(data, context) {
  const origin = address(data.address);
  const key = String(data.key || "").trim();
  if (key && !/^[\x21-\x7e]{1,2048}$/.test(key)) throw new Error("API Key 格式不正确。");
  const check = async credential => {
    const response = await fetch(origin + "/v1/models", {
      headers: credential ? { Authorization: "Bearer " + credential } : {},
      signal: AbortSignal.timeout(12000), redirect: "manual",
    });
    await response.body?.cancel();
    context.log((credential ? "携带 Key" : "不带 Key") + "  →  HTTP " + response.status);
    if (credential ? !response.ok : response.status !== 401) throw new Error("鉴权验收未通过，请核对服务和 Key。");
  };
  context.log(origin + "/v1/models");
  await check("");
  if (!key) return;
  if (origin.startsWith("https://")) return check(key);
  context.log("纯 IP 模式下通过 SSH 在 VPS 本机验收，避免明文传送 Key。");
  return ssh(data, context, `status=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 12 -H @- http://127.0.0.1/v1/models <<'HEADER'
Authorization: Bearer ${key}
HEADER
)
echo "携带 Key  →  HTTP $status"
[[ $status == 2?? ]]`);
}

function remoteScript(data, installUrl) {
  switch (data.action) {
    case "status":
      return `result=0
for unit in ${services.join(" ")}; do
  printf '%-20s ' "$unit"
  systemctl is-active "$unit" || result=1
done
exit "$result"`;
    case "logs":
      if (!services.includes(data.service)) throw new Error("请选择要查看的服务。");
      return "journalctl --no-pager -n 50 -u " + data.service;
    case "access":
      return "/opt/cpamp/cpampctl access show --home /opt/cpamp";
    case "install": {
      const proxy = data.proxy === true ? "https://ghfast.top" : "";
      let args = "";
      if (data.mode !== "ip") {
        const domain = validateDomain(data.address, "");
        if (!domain.ok || data.mode !== "domain") throw new Error("单域名安装需要填写有效域名。");
        args += " --domain " + domain.value;
      }
      if (proxy) args += " --gh-proxy " + proxy;
      const download = (proxy ? proxy + "/" : "") + installUrl;
      return "curl -fsSL " + download + " | bash -s --" + args;
    }
    case "handoff":
    case "reset": {
      const cpamp = "env USAGE_DATA_DIR=/opt/cpamp/data ";
      const origin = data.action === "handoff" ? address(data.address) : "";
      const operation = origin
        ? cpamp + "CPAMP_PUBLIC_ORIGIN=" + origin + " /opt/cpamp/bin/cpamp initialize | sed 's|^/\\.well-known/|" + origin + "/.well-known/|'"
        : cpamp + "/opt/cpamp/bin/cpamp reset-admin-key --db-path /opt/cpamp/data/usage.sqlite";
      return "systemctl stop cpamp\ntrap 'systemctl start cpamp' EXIT\n" + operation;
    }
    default:
      throw new Error("不支持此操作。");
  }
}

export async function runOperation(data, context) {
  const wrangler = (args, input) => command("npx", ["--yes", "wrangler", ...args], context, input);
  switch (data.action) {
    case "deploy":
      return wrangler(["deploy"]);
    case "dev":
      return wrangler(["dev", "--local", "--ip", "127.0.0.1", "--port", "8787", "--show-interactive-dev-session=false"]);
    case "tail":
      return wrangler(["tail", "--format", "pretty"]);
    case "secret": {
      if (!["CF_API_TOKEN", "CF_ZONE_ID", "ADMIN_SECRET"].includes(data.name)) throw new Error("未知密钥名称。");
      const value = context.secrets[data.name];
      if (!value || /[\r\n]/.test(value)) throw new Error("请先在 .dev.vars 中填写有效的 " + data.name + "。");
      context.log("从 .dev.vars 读取并上传 " + data.name);
      return wrangler(["secret", "put", data.name], value + "\n");
    }
    case "publish":
      return publish(data, context.log);
    case "verify":
      return verify(data, context);
    default:
      return ssh(data, context, remoteScript(data, context.installUrl));
  }
}
