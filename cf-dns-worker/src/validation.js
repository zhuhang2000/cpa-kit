const PREFIX_RE = /^[a-z0-9][a-z0-9-]{1,18}[a-z0-9]$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const CODE_RE = /^CPA-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 去掉易混淆的 0/O/1/I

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

export function validateDomain(raw, root) {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const labels = value.split(".");
  const valid = value.length <= 253 && labels.length >= 2 &&
    labels.every(label => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    /^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(labels.at(-1));
  if (!valid) return { ok: false, error: "请填写完整域名，例如 cpa.example.com，不含 https://、端口或路径。" };
  if (value === root || value.endsWith("." + root)) {
    return { ok: false, error: "该域名由平台提供，请切换到「使用免费域名」。" };
  }
  return { ok: true, value };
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
