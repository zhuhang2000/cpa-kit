/**
 * CPA Kit — 专属二级域名激活与卡密管理 Cloudflare Worker
 *
 * KV 结构：
 *   code:<CODE>     -> JSON { status, prefix, ip, api_record_id,
 *                             created_at, bound_at, updated_at, revoked_at, note }
 *   prefix:<prefix> -> "<CODE>"
 */

import { htmlResponse, jsonResponse } from "./http.js";
import { renderIndexHtml } from "./page.js";
import { handleClaim, handleLookup, checkDomain } from "./claim.js";
import {
  handleAdminCreateCodes,
  handleAdminGetCode,
  handleAdminUpdateIp,
  handleAdminRevokeCode,
} from "./admin.js";

export {
  RESERVED_PREFIXES,
  normalizeCode,
  validateCode,
  validatePrefix,
  validatePublicIPv4,
  generateCode,
  timingSafeEqual,
} from "./validation.js";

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

    if (method === "POST" && pathname === "/api/check-domain") {
      return checkDomain(request, env, doFetch);
    }

    if (method === "POST" && pathname === "/api/claim") {
      return handleClaim(request, env, doFetch);
    }

    if (method === "POST" && pathname === "/api/lookup") {
      return handleLookup(request, env);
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
      if (method === "PATCH") {
        return handleAdminUpdateIp(request, env, doFetch, codeParam);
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
