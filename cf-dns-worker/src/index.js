/**
 * CPA Kit — 二级域名自助分配与卡密管理 Cloudflare Worker
 *
 * KV 结构：
 *   code:<CODE>     -> JSON { status, prefix, ip, api_record_id, panel_record_id,
 *                             created_at, bound_at, updated_at, revoked_at,
 *                             update_history: number[], note }
 *   prefix:<prefix> -> "<CODE>"
 */

const PREFIX_RE = /^[a-z0-9][a-z0-9-]{1,18}[a-z0-9]$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const CODE_RE = /^CPA-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 去掉易混淆的 0/O/1/I
const HOUR_MS = 3600 * 1000;
const DNS_TTL = 60;

export const RESERVED_PREFIXES = new Set([
  "www",
  "api",
  "admin",
  "panel",
  "dns",
  "ops",
  "cpa",
  "mail",
  "smtp",
  "ftp",
  "ns1",
  "ns2",
  "cdn",
  "dl",
  "static",
  "root",
  "login",
  "auth",
  "support",
  "status",
  "test",
]);

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};

export function normalizeCode(raw) {
  if (typeof raw !== "string") return "";
  return raw.trim().toUpperCase();
}

export function validateCode(raw) {
  const code = normalizeCode(raw);
  if (!CODE_RE.test(code)) {
    return { ok: false, value: code, error: "卡密格式不正确，应为 CPA-XXXX-XXXX-XXXX。" };
  }
  return { ok: true, value: code };
}

export function validatePrefix(raw) {
  if (typeof raw !== "string") {
    return { ok: false, value: "", error: "请输入子域名前缀。" };
  }
  const value = raw.trim().toLowerCase();
  if (!PREFIX_RE.test(value)) {
    return {
      ok: false,
      value,
      error: "前缀须为 3–20 位小写字母、数字或连字符，且首尾不能为连字符。",
    };
  }
  if (value.includes("--")) {
    return { ok: false, value, error: "前缀不能包含连续的 --。" };
  }
  if (value.startsWith("panel-")) {
    return {
      ok: false,
      value,
      error: "前缀不能以 panel- 开头（系统会自动分配 panel-<前缀>）。",
    };
  }
  if (RESERVED_PREFIXES.has(value)) {
    return { ok: false, value, error: `前缀「${value}」为系统保留词，请更换其他名称。` };
  }
  return { ok: true, value };
}

export function validatePublicIPv4(raw) {
  if (typeof raw !== "string") {
    return { ok: false, value: "", error: "请输入公网 IPv4 地址。" };
  }
  const value = raw.trim();
  const match = IPV4_RE.exec(value);
  if (!match) {
    return { ok: false, value, error: "IP 地址格式不正确，仅支持标准公网 IPv4（例如 203.0.113.10）。" };
  }
  const octets = [];
  for (let i = 1; i <= 4; i++) {
    const part = match[i];
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255 || String(num) !== part) {
      return { ok: false, value, error: "IPv4 地址段须为 0–255 且不能包含前导零。" };
    }
    octets.push(num);
  }
  const [a, b, c] = octets;
  const blocked =
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10.0.0.0/8
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 (CGNAT)
    a === 127 || // 127.0.0.0/8 (Loopback)
    (a === 169 && b === 254) || // 169.254.0.0/16 (Link-local)
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24
    (a === 192 && b === 0 && c === 2) || // 192.0.2.0/24 (TEST-NET-1)
    (a === 192 && b === 168) || // 192.168.0.0/16
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15
    (a === 198 && b === 51 && c === 100) || // 198.51.100.0/24 (TEST-NET-2)
    (a === 203 && b === 0 && c === 113) || // 203.0.113.0/24 (TEST-NET-3)
    a >= 224; // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved, 255.255.255.255 broadcast

  if (blocked) {
    return { ok: false, value, error: "仅允许公网 IPv4 地址，不支持内网、回环或保留地址段。" };
  }
  return { ok: true, value };
}

export function generateCode() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let raw = "";
  for (let i = 0; i < bytes.length; i++) {
    raw += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `CPA-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

export function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...SECURITY_HEADERS,
    },
  });
}

function htmlResponse(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      ...SECURITY_HEADERS,
    },
  });
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildInstallCommand(installScriptUrl, apiDomain, panelDomain) {
  return `curl -fsSL ${installScriptUrl} | sudo bash -s -- --api-domain ${apiDomain} --panel-domain ${panelDomain}`;
}

function getRootDomain(env) {
  return String(env.ROOT_DOMAIN || "").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
}

function getInstallScriptUrl(env) {
  return String(env.INSTALL_SCRIPT_URL || "").trim() || `https://dl.${getRootDomain(env)}/install.sh`;
}

function getMaxUpdatesPerHour(env) {
  const n = Number.parseInt(String(env.MAX_UPDATES_PER_HOUR ?? "3"), 10);
  return Number.isInteger(n) && n > 0 ? n : 3;
}

function isAuthorizedAdmin(request, env) {
  const secret = String(env.ADMIN_SECRET || "");
  if (!secret) return false;
  const authHeader = request.headers.get("Authorization") || "";
  if (authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (timingSafeEqual(token, secret)) return true;
  }
  const altHeader = (request.headers.get("X-Admin-Secret") || "").trim();
  if (altHeader && timingSafeEqual(altHeader, secret)) return true;
  return false;
}

async function readJsonBody(request) {
  try {
    const text = await request.text();
    if (!text) return {};
    if (text.length > 16384) return null;
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    return data;
  } catch {
    return null;
  }
}

class CloudflareApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function cfRequest(doFetch, env, method, path, body) {
  const url = `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(env.CF_ZONE_ID)}${path}`;
  const init = {
    method,
    headers: {
      Authorization: `Bearer ${env.CF_API_TOKEN}`,
      "Content-Type": "application/json",
    },
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  const resp = await doFetch(url, init);
  let data = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }
  if (!resp.ok || !data || data.success === false) {
    const firstErr = data?.errors?.[0]?.message || `Cloudflare API HTTP ${resp.status}`;
    throw new CloudflareApiError(firstErr, resp.status);
  }
  return data.result;
}

async function createARecord(doFetch, env, name, ip) {
  // 记录类型锁死为 A，灰云直连，TTL=60 便于快速切换 IP
  return cfRequest(doFetch, env, "POST", "/dns_records", {
    type: "A",
    name,
    content: ip,
    ttl: DNS_TTL,
    proxied: false,
  });
}

async function patchARecord(doFetch, env, recordId, name, ip) {
  return cfRequest(doFetch, env, "PATCH", `/dns_records/${encodeURIComponent(recordId)}`, {
    type: "A",
    name,
    content: ip,
    ttl: DNS_TTL,
    proxied: false,
  });
}

async function deleteRecordBestEffort(doFetch, env, recordId) {
  if (!recordId) return;
  try {
    await cfRequest(doFetch, env, "DELETE", `/dns_records/${encodeURIComponent(recordId)}`);
  } catch (err) {
    if (err instanceof CloudflareApiError && err.status === 404) {
      return;
    }
    throw err;
  }
}

async function handleClaim(request, env, doFetch) {
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ error: "请求体必须是有效的 JSON 对象。" }, 400);

  const codeCheck = validateCode(body.code);
  if (!codeCheck.ok) return jsonResponse({ error: codeCheck.error }, 400);

  const prefixCheck = validatePrefix(body.prefix);
  if (!prefixCheck.ok) return jsonResponse({ error: prefixCheck.error }, 400);

  const ipCheck = validatePublicIPv4(body.ip);
  if (!ipCheck.ok) return jsonResponse({ error: ipCheck.error }, 400);

  const rootDomain = getRootDomain(env);
  if (!rootDomain) return jsonResponse({ error: "服务端未配置 ROOT_DOMAIN。" }, 500);

  const codeKey = `code:${codeCheck.value}`;
  const prefixKey = `prefix:${prefixCheck.value}`;

  const rawRecord = await env.SUBDOMAIN_KV.get(codeKey);
  if (!rawRecord) {
    return jsonResponse({ error: "卡密不存在，请核对后重试。" }, 404);
  }
  const record = JSON.parse(rawRecord);
  if (record.status === "revoked") {
    return jsonResponse({ error: "该卡密已被吊销。" }, 403);
  }
  if (record.status === "bound") {
    return jsonResponse(
      { error: "该卡密已领取过域名，如需更换 VPS IP 请切换到「修改绑定 IP」标签页。" },
      409,
    );
  }

  const existingOwner = await env.SUBDOMAIN_KV.get(prefixKey);
  if (existingOwner) {
    return jsonResponse({ error: `前缀「${prefixCheck.value}」已被占用，请更换其他名称。` }, 409);
  }

  const apiDomain = `${prefixCheck.value}.${rootDomain}`;
  const panelDomain = `panel-${prefixCheck.value}.${rootDomain}`;

  let apiRec;
  try {
    apiRec = await createARecord(doFetch, env, apiDomain, ipCheck.value);
  } catch (err) {
    return jsonResponse({ error: `创建 API 域名记录失败：${err.message}` }, 502);
  }

  let panelRec;
  try {
    panelRec = await createARecord(doFetch, env, panelDomain, ipCheck.value);
  } catch (err) {
    // 第 2 条创建失败，立即回滚删掉第 1 条
    try {
      await deleteRecordBestEffort(doFetch, env, apiRec?.id);
    } catch {
      // 回滚失败不覆盖主错误
    }
    return jsonResponse({ error: `创建面板域名记录失败（已回滚 API 记录）：${err.message}` }, 502);
  }

  const nowIso = new Date().toISOString();
  const updated = {
    ...record,
    status: "bound",
    prefix: prefixCheck.value,
    ip: ipCheck.value,
    api_record_id: apiRec.id,
    panel_record_id: panelRec.id,
    bound_at: nowIso,
    updated_at: nowIso,
    update_history: [],
  };

  try {
    await env.SUBDOMAIN_KV.put(prefixKey, codeCheck.value);
    await env.SUBDOMAIN_KV.put(codeKey, JSON.stringify(updated));
  } catch (err) {
    // KV 写入失败时尽力回滚已创建的 DNS 记录和索引
    try {
      await env.SUBDOMAIN_KV.delete(prefixKey);
    } catch {
      // ignore
    }
    try {
      await deleteRecordBestEffort(doFetch, env, apiRec?.id);
    } catch {
      // ignore
    }
    try {
      await deleteRecordBestEffort(doFetch, env, panelRec?.id);
    } catch {
      // ignore
    }
    return jsonResponse({ error: `保存绑定状态失败（已尝试回滚 DNS 记录）：${err.message}` }, 500);
  }

  const installCommand = buildInstallCommand(getInstallScriptUrl(env), apiDomain, panelDomain);
  return jsonResponse({
    ok: true,
    prefix: prefixCheck.value,
    ip: ipCheck.value,
    api_domain: apiDomain,
    panel_domain: panelDomain,
    ops_url: `https://${panelDomain}/ops/`,
    install_command: installCommand,
    updated_at: nowIso,
  });
}

async function handleUpdateIp(request, env, doFetch) {
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ error: "请求体必须是有效的 JSON 对象。" }, 400);

  const codeCheck = validateCode(body.code);
  if (!codeCheck.ok) return jsonResponse({ error: codeCheck.error }, 400);

  const ipCheck = validatePublicIPv4(body.ip);
  if (!ipCheck.ok) return jsonResponse({ error: ipCheck.error }, 400);

  const rootDomain = getRootDomain(env);
  if (!rootDomain) return jsonResponse({ error: "服务端未配置 ROOT_DOMAIN。" }, 500);

  const codeKey = `code:${codeCheck.value}`;
  const rawRecord = await env.SUBDOMAIN_KV.get(codeKey);
  if (!rawRecord) {
    return jsonResponse({ error: "卡密不存在，请核对后重试。" }, 404);
  }
  const record = JSON.parse(rawRecord);
  if (record.status === "revoked") {
    return jsonResponse({ error: "该卡密已被吊销。" }, 403);
  }
  if (record.status !== "bound" || !record.prefix || !record.api_record_id || !record.panel_record_id) {
    return jsonResponse({ error: "该卡密尚未绑定域名，请先在「首次领取绑定」中完成领取。" }, 409);
  }

  const apiDomain = `${record.prefix}.${rootDomain}`;
  const panelDomain = `panel-${record.prefix}.${rootDomain}`;
  const installCommand = buildInstallCommand(getInstallScriptUrl(env), apiDomain, panelDomain);

  // 目标 IP 与当前一致时直接返回，不消耗频控配额
  if (record.ip === ipCheck.value) {
    return jsonResponse({
      ok: true,
      unchanged: true,
      prefix: record.prefix,
      ip: record.ip,
      api_domain: apiDomain,
      panel_domain: panelDomain,
      ops_url: `https://${panelDomain}/ops/`,
      install_command: installCommand,
      updated_at: record.updated_at,
    });
  }

  const nowMs = Date.now();
  const maxPerHour = getMaxUpdatesPerHour(env);
  const recent = Array.isArray(record.update_history)
    ? record.update_history.filter((ts) => typeof ts === "number" && nowMs - ts < HOUR_MS)
    : [];

  if (recent.length >= maxPerHour) {
    return jsonResponse(
      { error: `修改过于频繁：每小时最多修改 ${maxPerHour} 次 IP，请稍后再试。` },
      429,
    );
  }

  const oldIp = record.ip;
  try {
    await patchARecord(doFetch, env, record.api_record_id, apiDomain, ipCheck.value);
  } catch (err) {
    return jsonResponse({ error: `更新 API 域名记录失败：${err.message}` }, 502);
  }

  try {
    await patchARecord(doFetch, env, record.panel_record_id, panelDomain, ipCheck.value);
  } catch (err) {
    // 第 2 条 PATCH 失败，尽力把第 1 条恢复为旧 IP
    try {
      await patchARecord(doFetch, env, record.api_record_id, apiDomain, oldIp);
    } catch {
      // ignore
    }
    return jsonResponse({ error: `更新面板域名记录失败（已尝试回滚 API 记录）：${err.message}` }, 502);
  }

  const nowIso = new Date(nowMs).toISOString();
  const updated = {
    ...record,
    ip: ipCheck.value,
    updated_at: nowIso,
    update_history: [...recent, nowMs],
  };
  await env.SUBDOMAIN_KV.put(codeKey, JSON.stringify(updated));

  return jsonResponse({
    ok: true,
    prefix: record.prefix,
    ip: ipCheck.value,
    api_domain: apiDomain,
    panel_domain: panelDomain,
    ops_url: `https://${panelDomain}/ops/`,
    install_command: installCommand,
    updated_at: nowIso,
  });
}

async function handleAdminCreateCodes(request, env) {
  if (!isAuthorizedAdmin(request, env)) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ error: "请求体必须是有效的 JSON 对象。" }, 400);

  const countRaw = body.count === undefined ? 1 : Number(body.count);
  if (!Number.isInteger(countRaw) || countRaw < 1 || countRaw > 100) {
    return jsonResponse({ error: "count 必须为 1–100 之间的整数。" }, 400);
  }
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 200) : "";
  const nowIso = new Date().toISOString();
  const codes = [];

  for (let i = 0; i < countRaw; i++) {
    let code = "";
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = generateCode();
      const exists = await env.SUBDOMAIN_KV.get(`code:${candidate}`);
      if (!exists) {
        code = candidate;
        break;
      }
    }
    if (!code) {
      return jsonResponse({ error: "生成唯一卡密失败，请重试。" }, 500);
    }
    const record = {
      status: "unused",
      prefix: null,
      ip: null,
      api_record_id: null,
      panel_record_id: null,
      created_at: nowIso,
      bound_at: null,
      updated_at: nowIso,
      revoked_at: null,
      update_history: [],
      note,
    };
    await env.SUBDOMAIN_KV.put(`code:${code}`, JSON.stringify(record));
    codes.push(code);
  }

  return jsonResponse({ ok: true, count: codes.length, codes, note, created_at: nowIso }, 201);
}

async function handleAdminGetCode(request, env, rawCode) {
  if (!isAuthorizedAdmin(request, env)) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  const codeCheck = validateCode(decodeURIComponent(rawCode));
  if (!codeCheck.ok) return jsonResponse({ error: codeCheck.error }, 400);

  const raw = await env.SUBDOMAIN_KV.get(`code:${codeCheck.value}`);
  if (!raw) return jsonResponse({ error: "卡密不存在。" }, 404);
  return jsonResponse({ code: codeCheck.value, ...JSON.parse(raw) });
}

async function handleAdminRevokeCode(request, env, doFetch, rawCode) {
  if (!isAuthorizedAdmin(request, env)) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  const codeCheck = validateCode(decodeURIComponent(rawCode));
  if (!codeCheck.ok) return jsonResponse({ error: codeCheck.error }, 400);

  const codeKey = `code:${codeCheck.value}`;
  const raw = await env.SUBDOMAIN_KV.get(codeKey);
  if (!raw) return jsonResponse({ error: "卡密不存在。" }, 404);

  const record = JSON.parse(raw);
  const errors = [];

  if (record.api_record_id) {
    try {
      await deleteRecordBestEffort(doFetch, env, record.api_record_id);
    } catch (err) {
      errors.push(`api_record: ${err.message}`);
    }
  }
  if (record.panel_record_id) {
    try {
      await deleteRecordBestEffort(doFetch, env, record.panel_record_id);
    } catch (err) {
      errors.push(`panel_record: ${err.message}`);
    }
  }
  if (errors.length > 0) {
    return jsonResponse({ error: `删除 DNS 记录失败：${errors.join("; ")}` }, 502);
  }

  if (record.prefix) {
    const prefixKey = `prefix:${record.prefix}`;
    const owner = await env.SUBDOMAIN_KV.get(prefixKey);
    if (owner === codeCheck.value) {
      await env.SUBDOMAIN_KV.delete(prefixKey);
    }
  }

  const nowIso = new Date().toISOString();
  const revoked = {
    ...record,
    status: "revoked",
    api_record_id: null,
    panel_record_id: null,
    revoked_at: nowIso,
    updated_at: nowIso,
  };
  await env.SUBDOMAIN_KV.put(codeKey, JSON.stringify(revoked));

  return jsonResponse({ ok: true, code: codeCheck.value, status: "revoked", revoked_at: nowIso });
}

function renderIndexHtml(env) {
  const rootDomain = escapeHtml(getRootDomain(env) || "yourbrand.xyz");
  const maxUpdates = escapeHtml(getMaxUpdatesPerHour(env));

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>CPA 二级域名自助分配</title>
  <style>
    :root {
      --bg-light: #f4f6f9;
      --bg-dark: #0f1318;
      --card-light: #ffffff;
      --card-dark: #171d25;
      --text-light: #161b22;
      --text-dark: #e6edf3;
      --muted-light: #57606a;
      --muted-dark: #9aa5b1;
      --border-light: #767676;
      --border-dark: #6b7684;
      --subtle-border-light: #d0d7de;
      --subtle-border-dark: #30363d;
      --brand-light: #0b57d0;
      --brand-dark: #6ea8fe;
      --brand-text-light: #ffffff;
      --brand-text-dark: #071b36;
      --danger-light: #c5221f;
      --danger-dark: #ff8a80;
      --danger-bg-light: #fce8e6;
      --danger-bg-dark: #3a1a1a;
      --ok-light: #137333;
      --ok-dark: #81c995;
      --ok-bg-light: #e6f4ea;
      --ok-bg-dark: #16301f;
      --code-bg-light: #11161d;
      --code-bg-dark: #0a0d12;

      --bg: var(--bg-light);
      --card: var(--card-light);
      --text: var(--text-light);
      --muted: var(--muted-light);
      --border: var(--border-light);
      --subtle-border: var(--subtle-border-light);
      --brand: var(--brand-light);
      --brand-text: var(--brand-text-light);
      --danger: var(--danger-light);
      --danger-bg: var(--danger-bg-light);
      --ok: var(--ok-light);
      --ok-bg: var(--ok-bg-light);
      --code-bg: var(--code-bg-light);

      color-scheme: light dark;
      accent-color: var(--brand);
    }

    @media (prefers-color-scheme: dark) {
      :root {
        --bg: var(--bg-dark);
        --card: var(--card-dark);
        --text: var(--text-dark);
        --muted: var(--muted-dark);
        --border: var(--border-dark);
        --subtle-border: var(--subtle-border-dark);
        --brand: var(--brand-dark);
        --brand-text: var(--brand-text-dark);
        --danger: var(--danger-dark);
        --danger-bg: var(--danger-bg-dark);
        --ok: var(--ok-dark);
        --ok-bg: var(--ok-bg-dark);
        --code-bg: var(--code-bg-dark);
      }
    }

    @supports (color: light-dark(white, black)) {
      :root {
        --bg: light-dark(var(--bg-light), var(--bg-dark));
        --card: light-dark(var(--card-light), var(--card-dark));
        --text: light-dark(var(--text-light), var(--text-dark));
        --muted: light-dark(var(--muted-light), var(--muted-dark));
        --border: light-dark(var(--border-light), var(--border-dark));
        --subtle-border: light-dark(var(--subtle-border-light), var(--subtle-border-dark));
        --brand: light-dark(var(--brand-light), var(--brand-dark));
        --brand-text: light-dark(var(--brand-text-light), var(--brand-text-dark));
        --danger: light-dark(var(--danger-light), var(--danger-dark));
        --danger-bg: light-dark(var(--danger-bg-light), var(--danger-bg-dark));
        --ok: light-dark(var(--ok-light), var(--ok-dark));
        --ok-bg: light-dark(var(--ok-bg-light), var(--ok-bg-dark));
        --code-bg: light-dark(var(--code-bg-light), var(--code-bg-dark));
      }
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      min-height: 100svh;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans SC", sans-serif;
      line-height: 1.55;
      background: var(--bg);
      color: var(--text);
      padding: 2rem 1rem 3rem;
    }

    main {
      max-width: 40rem;
      margin-inline: auto;
    }

    .card {
      background: var(--card);
      border: 1px solid var(--subtle-border);
      border-radius: 0.75rem;
      padding: 1.5rem;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.05);
    }

    h1 {
      margin: 0 0 0.35rem;
      font-size: 1.45rem;
      line-height: 1.3;
    }

    .subtitle {
      margin: 0 0 1.25rem;
      color: var(--muted);
      font-size: 0.95rem;
    }

    .tabs {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 0.5rem;
      margin-block-end: 1.25rem;
      padding: 0.25rem;
      border-radius: 0.5rem;
      border: 1px solid var(--subtle-border);
    }

    .tab-btn {
      font: inherit;
      font-weight: 600;
      min-height: 44px;
      border: 0;
      border-radius: 0.375rem;
      background: transparent;
      color: var(--muted);
      cursor: pointer;
    }

    .tab-btn[aria-selected="true"] {
      background: var(--brand);
      color: var(--brand-text);
    }

    .tab-btn:focus-visible,
    button:focus-visible,
    input:focus-visible {
      outline: 3px solid var(--brand);
      outline-offset: 2px;
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      margin-block-end: 1.25rem;
    }

    label {
      font-weight: 600;
      font-size: 0.95rem;
    }

    .hint {
      color: var(--muted);
      font-size: 0.85rem;
    }

    input {
      font: inherit;
      font-size: max(1rem, 1em);
      min-height: 48px;
      padding: 0.65rem 0.75rem;
      border: 1px solid var(--border);
      border-radius: 0.5rem;
      background: var(--card);
      color: var(--text);
    }

    input:is(:user-invalid, .user-invalid-fallback) {
      border-color: var(--danger);
      background: var(--danger-bg);
    }

    input:is(:user-valid, .user-valid-fallback) {
      border-color: var(--ok);
    }

    .error-msg {
      display: none;
      color: var(--danger);
      font-size: 0.875rem;
      margin-top: 0.15rem;
    }

    input:is(:user-invalid, .user-invalid-fallback) + .error-msg {
      display: block;
    }

    .preview {
      margin-block: -0.5rem 1.25rem;
      padding: 0.75rem;
      border-radius: 0.5rem;
      border: 1px dashed var(--subtle-border);
      font-size: 0.9rem;
      color: var(--muted);
    }

    .preview code {
      color: var(--text);
      font-weight: 600;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }

    .btn-primary {
      font: inherit;
      font-weight: 600;
      width: 100%;
      min-height: 48px;
      border: 0;
      border-radius: 0.5rem;
      background: var(--brand);
      color: var(--brand-text);
      cursor: pointer;
    }

    .btn-primary:disabled {
      opacity: 0.65;
      cursor: wait;
    }

    .btn-secondary {
      font: inherit;
      font-size: 0.9rem;
      font-weight: 600;
      min-height: 40px;
      padding: 0.35rem 0.85rem;
      border: 1px solid var(--border);
      border-radius: 0.375rem;
      background: transparent;
      color: var(--text);
      cursor: pointer;
    }

    .alert {
      margin-block-start: 1rem;
      padding: 0.85rem 1rem;
      border-radius: 0.5rem;
      font-size: 0.95rem;
    }

    .alert-error {
      background: var(--danger-bg);
      color: var(--danger);
      border: 1px solid var(--danger);
    }

    .result {
      margin-block-start: 1.5rem;
      padding: 1.15rem;
      border-radius: 0.75rem;
      border: 1px solid var(--ok);
      background: var(--ok-bg);
    }

    .result h2 {
      margin: 0 0 0.75rem;
      font-size: 1.1rem;
      color: var(--ok);
    }

    .kv-list {
      margin: 0 0 1rem;
      padding: 0;
      list-style: none;
      display: grid;
      gap: 0.45rem;
      font-size: 0.92rem;
    }

    .kv-list code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-weight: 600;
      word-break: break-all;
    }

    .cmd-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.5rem;
      margin-block-end: 0.4rem;
    }

    pre.cmd {
      margin: 0;
      padding: 0.85rem;
      border-radius: 0.5rem;
      background: var(--code-bg);
      color: #e6edf3;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.85rem;
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-all;
      color-scheme: dark;
    }

    .visually-hidden:where(:not(:focus-within, :active)) {
      position: absolute !important;
      clip-path: inset(50%) !important;
      overflow: hidden !important;
      width: 1px !important;
      height: 1px !important;
      margin: -1px !important;
      padding: 0 !important;
      border: 0 !important;
      white-space: nowrap !important;
    }

    footer {
      margin-block-start: 1.25rem;
      text-align: center;
      color: var(--muted);
      font-size: 0.82rem;
    }
  </style>
</head>
<body>
  <main>
    <div class="card">
      <h1>CPA 二级域名自助分配</h1>
      <p class="subtitle">凭卡密领取专属双域名（<code>*.${rootDomain}</code>），系统自动创建灰云 A 记录（TTL 60 秒）。</p>

      <div class="tabs" role="tablist" aria-label="域名操作类型">
        <button id="tab-claim" class="tab-btn" type="button" role="tab" aria-selected="true" aria-controls="panel-claim">首次领取绑定</button>
        <button id="tab-update" class="tab-btn" type="button" role="tab" aria-selected="false" aria-controls="panel-update" tabindex="-1">修改绑定 IP</button>
      </div>

      <section id="panel-claim" role="tabpanel" aria-labelledby="tab-claim">
        <form id="claim-form" method="POST" action="/api/claim" novalidate>
          <div class="field">
            <label for="claim-code">卡密 <span aria-hidden="true">*</span></label>
            <span id="claim-code-hint" class="hint">格式：CPA-XXXX-XXXX-XXXX（不区分大小写）</span>
            <input type="text" id="claim-code" name="code" required
              pattern="[Cc][Pp][Aa]-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}"
              autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="next"
              aria-describedby="claim-code-hint" data-error="claim-code-error"
              placeholder="CPA-ABCD-EFGH-JKLM">
            <div id="claim-code-error" class="error-msg">请输入正确格式的卡密（CPA-XXXX-XXXX-XXXX）。</div>
          </div>

          <div class="field">
            <label for="claim-prefix">子域名前缀 <span aria-hidden="true">*</span></label>
            <span id="claim-prefix-hint" class="hint">3–20 位小写字母、数字或连字符，不可含 -- 或以 panel- 开头</span>
            <input type="text" id="claim-prefix" name="prefix" required minlength="3" maxlength="20"
              pattern="(?![Pp][Aa][Nn][Ee][Ll]-)(?!.*--)[a-zA-Z0-9][a-zA-Z0-9\\-]{1,18}[a-zA-Z0-9]"
              autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="next"
              aria-describedby="claim-prefix-hint" data-error="claim-prefix-error"
              placeholder="tom">
            <div id="claim-prefix-error" class="error-msg">请输入 3–20 位字母/数字/连字符前缀，不能以 panel- 开头或含 --。</div>
          </div>

          <div class="preview" aria-live="polite">
            将同时创建 2 条 A 记录：<br>
            API 域名：<code id="preview-api">&lt;前缀&gt;.${rootDomain}</code><br>
            面板域名：<code id="preview-panel">panel-&lt;前缀&gt;.${rootDomain}</code>
          </div>

          <div class="field">
            <label for="claim-ip">VPS 公网 IPv4 地址 <span aria-hidden="true">*</span></label>
            <span id="claim-ip-hint" class="hint">仅支持公网 IPv4，不支持内网/回环/保留段</span>
            <input type="text" id="claim-ip" name="ip" required inputmode="decimal"
              pattern="(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(?:\\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}"
              autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="done"
              aria-describedby="claim-ip-hint" data-error="claim-ip-error"
              placeholder="1.2.3.4">
            <div id="claim-ip-error" class="error-msg">请输入合法的公网 IPv4 地址。</div>
          </div>

          <button id="claim-submit" class="btn-primary" type="submit">领取并绑定双域名</button>
        </form>
      </section>

      <section id="panel-update" role="tabpanel" aria-labelledby="tab-update" hidden>
        <form id="update-form" method="POST" action="/api/update-ip" novalidate>
          <div class="field">
            <label for="update-code">已绑定卡密 <span aria-hidden="true">*</span></label>
            <span id="update-code-hint" class="hint">每小时最多修改 ${maxUpdates} 次解析 IP</span>
            <input type="text" id="update-code" name="code" required
              pattern="[Cc][Pp][Aa]-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}"
              autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="next"
              aria-describedby="update-code-hint" data-error="update-code-error"
              placeholder="CPA-ABCD-EFGH-JKLM">
            <div id="update-code-error" class="error-msg">请输入正确格式的卡密（CPA-XXXX-XXXX-XXXX）。</div>
          </div>

          <div class="field">
            <label for="update-ip">新的 VPS 公网 IPv4 地址 <span aria-hidden="true">*</span></label>
            <span id="update-ip-hint" class="hint">API 域名与面板域名将同步更新到新 IP</span>
            <input type="text" id="update-ip" name="ip" required inputmode="decimal"
              pattern="(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(?:\\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}"
              autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="done"
              aria-describedby="update-ip-hint" data-error="update-ip-error"
              placeholder="5.6.7.8">
            <div id="update-ip-error" class="error-msg">请输入合法的公网 IPv4 地址。</div>
          </div>

          <button id="update-submit" class="btn-primary" type="submit">同步更新解析 IP</button>
        </form>
      </section>

      <div id="status-box" role="status" aria-live="polite"></div>

      <div id="result-box" class="result" hidden>
        <h2 id="result-title">绑定成功</h2>
        <ul class="kv-list">
          <li>API 域名：<code id="res-api"></code></li>
          <li>管理面板域名：<code id="res-panel"></code></li>
          <li>运维与更新页：<code id="res-ops"></code></li>
          <li>指向 IP：<code id="res-ip"></code></li>
        </ul>
        <div class="cmd-header">
          <strong>一键安装命令（在 VPS 以 root 或 sudo 执行）</strong>
          <button id="copy-cmd-btn" class="btn-secondary" type="button">复制命令</button>
        </div>
        <pre class="cmd" id="res-cmd"></pre>
      </div>
    </div>
    <footer>DNS 生效通常需 10–60 秒；仅创建灰云 A 记录，不支持 TXT/CNAME/MX。</footer>
  </main>

  <script>
    (() => {
      const rootDomain = ${JSON.stringify(getRootDomain(env) || "yourbrand.xyz")};
      const tabs = [...document.querySelectorAll('[role="tab"]')];
      const panels = [...document.querySelectorAll('[role="tabpanel"]')];

      function activateTab(nextTab) {
        tabs.forEach((tab, idx) => {
          const active = tab === nextTab;
          tab.setAttribute('aria-selected', active ? 'true' : 'false');
          tab.tabIndex = active ? 0 : -1;
          panels[idx].hidden = !active;
        });
        document.getElementById('status-box').innerHTML = '';
      }

      tabs.forEach((tab, idx) => {
        tab.addEventListener('click', () => activateTab(tab));
        tab.addEventListener('keydown', (e) => {
          let nextIdx = -1;
          if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
          else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
          else if (e.key === 'Home') nextIdx = 0;
          else if (e.key === 'End') nextIdx = tabs.length - 1;
          if (nextIdx >= 0) {
            e.preventDefault();
            activateTab(tabs[nextIdx]);
            tabs[nextIdx].focus();
          }
        });
      });

      const prefixInput = document.getElementById('claim-prefix');
      const previewApi = document.getElementById('preview-api');
      const previewPanel = document.getElementById('preview-panel');
      prefixInput.addEventListener('input', () => {
        const val = prefixInput.value.trim().toLowerCase() || '<前缀>';
        previewApi.textContent = val + '.' + rootDomain;
        previewPanel.textContent = 'panel-' + val + '.' + rootDomain;
      });

      // ARIA + :user-invalid 同步
      const linkError = (el, shown) => {
        const errorId = el.dataset.error;
        if (!errorId) return;
        const ids = (el.getAttribute('aria-describedby') || '').split(/\\s+/).filter((id) => id && id !== errorId);
        if (shown) ids.push(errorId);
        if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
        else el.removeAttribute('aria-describedby');
      };

      const supportsUserInvalid = typeof CSS !== 'undefined' && CSS.supports('selector(:user-invalid)');
      const dirtyMap = new WeakMap();
      const announcer = document.createElement('div');
      announcer.setAttribute('aria-live', 'polite');
      announcer.className = 'visually-hidden';
      document.body.append(announcer);
      let announceTimer;

      const syncField = (el, announce = false) => {
        if (!el.matches || !el.matches('input')) return;
        const isInvalid = supportsUserInvalid
          ? el.matches(':user-invalid')
          : el.classList.contains('user-invalid-fallback');
        el.setAttribute('aria-invalid', isInvalid ? 'true' : 'false');
        linkError(el, isInvalid);
        if (isInvalid && announce && el.dataset.error) {
          const msg = document.getElementById(el.dataset.error);
          if (msg) {
            clearTimeout(announceTimer);
            announceTimer = setTimeout(() => { announcer.textContent = msg.textContent.trim(); }, 350);
          }
        }
      };

      const updateFallback = (el, forceShow) => {
        if (supportsUserInvalid || !el.matches || !el.matches('input')) return;
        const state = dirtyMap.get(el) || { interacted: false, blurred: false };
        if (forceShow) { state.interacted = true; state.blurred = true; }
        dirtyMap.set(el, state);
        if (state.interacted && state.blurred) {
          el.classList.toggle('user-invalid-fallback', !el.validity.valid);
          el.classList.toggle('user-valid-fallback', el.validity.valid);
        }
      };

      document.querySelectorAll('input').forEach((el) => el.setAttribute('aria-invalid', 'false'));
      document.addEventListener('blur', (e) => {
        if (!supportsUserInvalid && e.target.matches?.('input')) {
          const st = dirtyMap.get(e.target) || { interacted: false, blurred: false };
          st.blurred = true;
          dirtyMap.set(e.target, st);
          updateFallback(e.target, false);
        }
        syncField(e.target, true);
      }, true);
      document.addEventListener('input', (e) => {
        if (!supportsUserInvalid && e.target.matches?.('input')) {
          const st = dirtyMap.get(e.target) || { interacted: false, blurred: false };
          st.interacted = true;
          dirtyMap.set(e.target, st);
          updateFallback(e.target, false);
        }
        syncField(e.target, false);
      });

      const statusBox = document.getElementById('status-box');
      const resultBox = document.getElementById('result-box');

      function showError(msg) {
        statusBox.textContent = '';
        const div = document.createElement('div');
        div.className = 'alert alert-error';
        div.textContent = msg;
        statusBox.appendChild(div);
      }

      function showResult(title, data) {
        statusBox.textContent = '';
        document.getElementById('result-title').textContent = title;
        document.getElementById('res-api').textContent = data.api_domain;
        document.getElementById('res-panel').textContent = data.panel_domain;
        document.getElementById('res-ops').textContent = data.ops_url;
        document.getElementById('res-ip').textContent = data.ip;
        document.getElementById('res-cmd').textContent = data.install_command;
        resultBox.hidden = false;
      }

      document.getElementById('copy-cmd-btn').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const text = document.getElementById('res-cmd').textContent || '';
        try {
          await navigator.clipboard.writeText(text);
          btn.textContent = '已复制';
          setTimeout(() => { btn.textContent = '复制命令'; }, 1800);
        } catch {
          btn.textContent = '请手动复制';
          setTimeout(() => { btn.textContent = '复制命令'; }, 1800);
        }
      });

      async function submitForm(form, button, endpoint, payload, successTitle) {
        const inputs = [...form.querySelectorAll('input')];
        for (const el of inputs) {
          if (!el.checkValidity()) {
            updateFallback(el, true);
            syncField(el, false);
            el.focus();
            showError('请先修正标红的输入项后再提交。');
            return;
          }
        }
        button.disabled = true;
        statusBox.textContent = '';
        resultBox.hidden = true;
        try {
          const resp = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok) {
            showError(data.error || ('请求失败（HTTP ' + resp.status + '）'));
            return;
          }
          showResult(successTitle, data);
        } catch {
          showError('网络请求失败，请稍后重试。');
        } finally {
          button.disabled = false;
        }
      }

      document.getElementById('claim-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        submitForm(form, document.getElementById('claim-submit'), '/api/claim', {
          code: document.getElementById('claim-code').value.trim(),
          prefix: document.getElementById('claim-prefix').value.trim(),
          ip: document.getElementById('claim-ip').value.trim(),
        }, '双域名领取绑定成功');
      });

      document.getElementById('update-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        submitForm(form, document.getElementById('update-submit'), '/api/update-ip', {
          code: document.getElementById('update-code').value.trim(),
          ip: document.getElementById('update-ip').value.trim(),
        }, 'IP 更新成功（约 60 秒内生效）');
      });
    })();
  </script>
</body>
</html>`;
}

export function createHandler(fetchImpl) {
  const doFetch = fetchImpl ?? ((url, init) => fetch(url, init));

  return async function handleRequest(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    if (method === "GET" && pathname === "/") {
      return htmlResponse(renderIndexHtml(env));
    }

    if (method === "GET" && pathname === "/health") {
      return jsonResponse({ ok: true });
    }

    if (method === "POST" && pathname === "/api/claim") {
      return handleClaim(request, env, doFetch);
    }

    if (method === "POST" && pathname === "/api/update-ip") {
      return handleUpdateIp(request, env, doFetch);
    }

    if (method === "POST" && pathname === "/api/admin/codes") {
      return handleAdminCreateCodes(request, env);
    }

    if (pathname.startsWith("/api/admin/codes/")) {
      const codeParam = pathname.slice("/api/admin/codes/".length);
      if (!codeParam || codeParam.includes("/")) {
        return jsonResponse({ error: "Not Found" }, 404);
      }
      if (method === "GET") {
        return handleAdminGetCode(request, env, codeParam);
      }
      if (method === "DELETE") {
        return handleAdminRevokeCode(request, env, doFetch, codeParam);
      }
    }

    return jsonResponse({ error: "Not Found" }, 404);
  };
}

export default {
  fetch: createHandler(),
};
