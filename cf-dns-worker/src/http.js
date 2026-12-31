import { timingSafeEqual } from "./validation.js";

export const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};

export function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...SECURITY_HEADERS,
    },
  });
}

export function htmlResponse(html, status = 200) {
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

export function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildInstallCommand(installScriptUrl, apiDomain, panelDomain) {
  return `curl -fsSL ${installScriptUrl} | sudo bash -s -- --api-domain ${apiDomain} --panel-domain ${panelDomain}`;
}

export function getRootDomain(env) {
  return String(env.ROOT_DOMAIN || "").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
}

export function getInstallScriptUrl(env) {
  return String(env.INSTALL_SCRIPT_URL || "").trim() || `https://dl.${getRootDomain(env)}/install.sh`;
}

export function isAuthorizedAdmin(request, env) {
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

export async function readJsonBody(request) {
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
