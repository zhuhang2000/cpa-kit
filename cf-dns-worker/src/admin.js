import { generateCode, validateCode, validatePublicIPv4 } from "./validation.js";
import {
  buildInstallCommand,
  getInstallScriptUrl,
  getRootDomain,
  isAuthorizedAdmin,
  jsonResponse,
  readJsonBody,
} from "./http.js";
import { deleteRecordBestEffort, patchARecord } from "./cloudflare.js";

export async function handleAdminCreateCodes(request, env) {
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
      note,
    };
    await env.SUBDOMAIN_KV.put(`code:${code}`, JSON.stringify(record));
    codes.push(code);
  }

  return jsonResponse({ ok: true, count: codes.length, codes, note, created_at: nowIso }, 201);
}

export async function handleAdminGetCode(request, env, rawCode) {
  if (!isAuthorizedAdmin(request, env)) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  const codeCheck = validateCode(decodeURIComponent(rawCode));
  if (!codeCheck.ok) return jsonResponse({ error: codeCheck.error }, 400);

  const raw = await env.SUBDOMAIN_KV.get(`code:${codeCheck.value}`);
  if (!raw) return jsonResponse({ error: "卡密不存在。" }, 404);
  return jsonResponse({ code: codeCheck.value, ...JSON.parse(raw) });
}

export async function handleAdminUpdateIp(request, env, doFetch, rawCode) {
  if (!isAuthorizedAdmin(request, env)) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  const codeCheck = validateCode(decodeURIComponent(rawCode));
  if (!codeCheck.ok) return jsonResponse({ error: codeCheck.error }, 400);

  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ error: "请求体必须是有效的 JSON 对象。" }, 400);

  const ipCheck = validatePublicIPv4(body.ip);
  if (!ipCheck.ok) return jsonResponse({ error: ipCheck.error }, 400);

  const rootDomain = getRootDomain(env);
  if (!rootDomain) return jsonResponse({ error: "服务端未配置 ROOT_DOMAIN。" }, 500);

  const codeKey = `code:${codeCheck.value}`;
  const rawRecord = await env.SUBDOMAIN_KV.get(codeKey);
  if (!rawRecord) {
    return jsonResponse({ error: "卡密不存在。" }, 404);
  }
  const record = JSON.parse(rawRecord);
  if (record.status === "revoked") {
    return jsonResponse({ error: "该卡密已被吊销。" }, 403);
  }
  if (record.status !== "bound" || !record.prefix || !record.api_record_id || !record.panel_record_id) {
    return jsonResponse({ error: "该卡密尚未绑定域名，无法更新 IP。" }, 409);
  }

  const apiDomain = `${record.prefix}.${rootDomain}`;
  const panelDomain = `panel-${record.prefix}.${rootDomain}`;
  const installCommand = buildInstallCommand(getInstallScriptUrl(env), apiDomain, panelDomain);

  if (record.ip === ipCheck.value) {
    return jsonResponse({
      ok: true,
      unchanged: true,
      code: codeCheck.value,
      prefix: record.prefix,
      ip: record.ip,
      api_domain: apiDomain,
      panel_domain: panelDomain,
      install_command: installCommand,
      updated_at: record.updated_at,
    });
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

  const nowIso = new Date().toISOString();
  const updated = {
    ...record,
    ip: ipCheck.value,
    updated_at: nowIso,
  };
  await env.SUBDOMAIN_KV.put(codeKey, JSON.stringify(updated));

  return jsonResponse({
    ok: true,
    code: codeCheck.value,
    prefix: record.prefix,
    ip: ipCheck.value,
    api_domain: apiDomain,
    panel_domain: panelDomain,
    install_command: installCommand,
    updated_at: nowIso,
  });
}

export async function handleAdminRevokeCode(request, env, doFetch, rawCode) {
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
