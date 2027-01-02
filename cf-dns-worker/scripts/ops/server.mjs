import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { parseEnv } from "node:util";
import { kitMark } from "../../src/postcard.js";
import { escapeHtml, SECURITY_HEADERS } from "../../src/http.js";
import { validateCode, validatePublicIPv4 } from "../../src/validation.js";
import { runOperation } from "./operations.mjs";
import { repository } from "./release.mjs";
import { history, rememberResult } from "./history.mjs";

const origin = "http://127.0.0.1:8789";
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const config = read("../../wrangler.toml");
const host = config.match(/pattern\s*=\s*"([\w.-]+)"/)[1];
const root = config.match(/^ROOT_DOMAIN\s*=\s*"([\w.-]+)"/m)[1];
const installUrl = config.match(/^INSTALL_SCRIPT_URL\s*=\s*"(https:\/\/[\w./-]+)"/m)[1];
const assets = new Map([
  ["/", ["text/html", read("index.html").replace("<!--kitMark-->", kitMark)
    .replaceAll("{{host}}", escapeHtml(host)).replaceAll("{{root}}", escapeHtml(root))]],
  ["/app.js", ["text/javascript", read("app.js")]],
  ["/mark.svg", ["image/svg+xml", kitMark.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ')]],
  ["/style.css", ["text/css", read("style.css")]],
  ["/validation.js", ["text/javascript", read("../../src/validation.js")]],
]);

function readSecrets() {
  try {
    const { ADMIN_SECRET, CF_API_TOKEN, CF_ZONE_ID } = parseEnv(read("../../.dev.vars"));
    return { ADMIN_SECRET, CF_API_TOKEN, CF_ZONE_ID };
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error("无法读取 cf-dns-worker/.dev.vars，请检查文件权限。");
  }
}

function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(data));
}

async function worker(res, action, data) {
  let method = "GET";
  let path = "/health";
  let body;
  const headers = {};
  if (action !== "health") {
    const secret = readSecrets().ADMIN_SECRET;
    if (!secret) throw new Error("请在 cf-dns-worker/.dev.vars 中配置 ADMIN_SECRET。");
    headers.Authorization = "Bearer " + secret;
    path = "/api/admin/codes";
    if (action === "create") {
      if (!Number.isInteger(data.count) || data.count < 1 || data.count > 100) {
        throw new Error("每次可生成 1–100 张卡密。");
      }
      method = "POST";
      body = JSON.stringify({ count: data.count, note: String(data.note ?? "").trim().slice(0, 200) });
    } else {
      const code = validateCode(data.code);
      if (!code.ok) throw new Error(code.error);
      path += "/" + code.value;
      if (action === "update") {
        const ip = validatePublicIPv4(data.ip);
        if (!ip.ok) throw new Error(ip.error);
        method = "PATCH";
        body = JSON.stringify({ ip: ip.value });
      } else if (action === "revoke") {
        method = "DELETE";
      }
    }
    if (body) headers["Content-Type"] = "application/json";
  }
  try {
    const response = await fetch("https://" + host + path, {
      method, headers, body, redirect: "error", signal: AbortSignal.timeout(action === "create" ? 90000 : 12000),
    });
    const result = await response.json();
    if (response.status === 401) return json(res, 401, { error: "管理密钥无效，请核对 .dev.vars 与线上 ADMIN_SECRET。" });
    if (response.ok && action !== "health") rememberResult(action, result);
    json(res, response.status, result);
  } catch {
    const hint = method === "GET" ? "请检查网络和 Worker 状态。" : "操作结果未知，请先核实线上状态，避免重复操作。";
    json(res, 502, { error: "未收到 Worker 的有效响应。" + hint });
  }
}

// Stream output only to the initiating tab. Closing a log/dev stream stops that process.
const running = new Map();
async function execute(res, data) {
  const { action } = data;
  const stream = action === "tail" || action === "dev";
  const lock = stream ? action : "operation";
  if (running.has(lock)) throw new Error("已有操作正在执行，请等它结束后再试。");
  const secrets = readSecrets();
  const controller = new AbortController();
  if (stream) res.on("close", () => controller.abort());
  const send = event => {
    if (!res.destroyed) res.write(JSON.stringify(event) + "\n");
  };
  function redact(message) {
    let text = String(message).replace(/(https?:\/\/)[^/\s]+@/g, "$1***@");
    for (const value of Object.values(secrets)) {
      if (value) text = text.replaceAll(value, "***");
    }
    return text.replace(/(authorization["']?\s*:\s*["']?(?:bearer\s+)?)[^"',\s]+/ig, "$1***");
  }
  running.set(lock, controller);
  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
  res.flushHeaders();
  try {
    await runOperation(data, {
      secrets, installUrl, signal: controller.signal, log: line => send({ line: redact(line) }),
    });
    send({ done: true });
  } catch (error) {
    send({ error: redact(error.message) });
  } finally {
    running.delete(lock);
    res.end();
  }
}

const server = createServer(async (req, res) => {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(key, value);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) {
    return res.writeHead(403).end();
  }
  if (req.method === "GET" && assets.has(req.url)) {
    const [type, content] = assets.get(req.url);
    return res.writeHead(200, { "Content-Type": type + "; charset=utf-8" }).end(content);
  }
  if (req.method !== "POST" || req.headers.origin !== origin || req.headers["content-type"] !== "application/json") {
    return res.writeHead(403).end();
  }
  try {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 65536) return json(res, 413, { error: "请求过大。" });
    }
    const data = JSON.parse(body);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("请求格式不正确。");
    if (req.url === "/api/repo") return json(res, 200, await repository());
    if (req.url === "/api/history") return json(res, 200, await history(data.refresh === true));
    if (req.url === "/api/run") return await execute(res, data);
    if (["/api/health", "/api/create", "/api/lookup", "/api/update", "/api/revoke"].includes(req.url)) {
      return await worker(res, req.url.slice(5), data);
    }
    json(res, 404, { error: "未知操作。" });
  } catch (error) {
    json(res, 400, { error: error instanceof SyntaxError ? "无效的 JSON 请求。" : error.message });
  }
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    server.close();
    running.get("tail")?.abort();
    running.get("dev")?.abort();
  });
}
server.listen(8789, "127.0.0.1", () => console.log("CPA Kit 本地运维台  " + origin));
