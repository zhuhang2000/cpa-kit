import { validateCode, validateDomain, validatePrefix, validatePublicIPv4 } from "./validation.js";
import { buildInstallCommand, getInstallScriptUrl, getRootDomain, jsonResponse, readJsonBody } from "./http.js";
import { createARecord, deleteRecordBestEffort } from "./cloudflare.js";

function bindingResponse(env, record) {
  const custom = record.mode === "custom";
  const domain = custom ? record.domain : `${record.prefix}.${getRootDomain(env)}`;
  return jsonResponse({
    ok: true,
    mode: custom ? "custom" : "managed",
    prefix: custom ? undefined : record.prefix,
    ip: record.ip,
    api_domain: domain,
    panel_domain: domain,
    install_command: buildInstallCommand(getInstallScriptUrl(env), domain),
    updated_at: record.updated_at,
  });
}

export async function handleLookup(request, env) {
  const body = await readJsonBody(request);
  const code = validateCode(body?.code);
  if (!code.ok) {
    return jsonResponse({ field: "code", error: "请完整复制激活码，包括 CPA- 和所有短横线。" }, 400);
  }
  const raw = await env.SUBDOMAIN_KV.get(`code:${code.value}`);
  if (!raw) return jsonResponse({ field: "code", error: "找不到这个激活码，请核对后重试。" }, 404);
  const record = JSON.parse(raw);
  if (record.status === "revoked") {
    return jsonResponse({ field: "code", error: "这个激活码已失效，请联系客服。" }, 403);
  }
  if (record.status !== "bound") {
    return jsonResponse({ field: "code", error: "这个激活码尚未使用，请填写下方信息完成激活。" }, 409);
  }
  if (!getRootDomain(env)) return jsonResponse({ error: "服务端未配置 ROOT_DOMAIN。" }, 500);
  return bindingResponse(env, record);
}

export async function handleClaim(request, env, doFetch) {
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ error: "请求体必须是有效的 JSON 对象。" }, 400);

  const codeCheck = validateCode(body.code);
  if (!codeCheck.ok) {
    return jsonResponse({ field: "code", error: "请完整复制激活码，包括 CPA- 和所有短横线。" }, 400);
  }

  const custom = body.mode === "custom";
  if (body.mode !== undefined && !custom && body.mode !== "managed") {
    return jsonResponse({ error: "请选择域名方式。" }, 400);
  }
  const domain = validateDomain(body.domain, getRootDomain(env));
  if (custom && !domain.ok) {
    return jsonResponse({ field: "domain", error: domain.error }, 400);
  }
  const prefixCheck = validatePrefix(body.prefix);
  if (!custom && !prefixCheck.ok) {
    return jsonResponse({ field: "prefix", error: "这个名称不能使用，请换一个试试。" }, 400);
  }

  const ipCheck = validatePublicIPv4(body.ip);
  if (!ipCheck.ok) {
    return jsonResponse({ field: "ip", error: "这个地址不能使用，请复制服务器详情页中标有「公网」的地址。" }, 400);
  }

  const rootDomain = getRootDomain(env);
  if (!rootDomain) return jsonResponse({ error: "服务端未配置 ROOT_DOMAIN。" }, 500);

  const codeKey = `code:${codeCheck.value}`;
  const prefixKey = `prefix:${prefixCheck.value}`;

  const rawRecord = await env.SUBDOMAIN_KV.get(codeKey);
  if (!rawRecord) {
    return jsonResponse({ field: "code", error: "找不到这个激活码，请核对后重试。" }, 404);
  }
  const record = JSON.parse(rawRecord);
  if (record.status === "revoked") {
    return jsonResponse({ field: "code", error: "这个激活码已失效，请联系客服。" }, 403);
  }
  if (record.status === "bound") {
    return jsonResponse(
      { field: "code", error: "这个激活码已用过，请点击「查询绑定信息」。如需更换服务器地址，请联系客服。" },
      409,
    );
  }

  if (custom) {
    // The customer controls DNS. Never reserve a platform prefix or touch a zone.
    const now = new Date().toISOString();
    const bound = {
      ...record, status: "bound", mode: "custom", domain: domain.value, ip: ipCheck.value,
      bound_at: now, updated_at: now,
    };
    await env.SUBDOMAIN_KV.put(codeKey, JSON.stringify(bound));
    return bindingResponse(env, bound);
  }

  const existingOwner = await env.SUBDOMAIN_KV.get(prefixKey);
  if (existingOwner) {
    return jsonResponse({ field: "prefix", error: "这个名称已经有人用了，请换一个试试。" }, 409);
  }

  const apiDomain = `${prefixCheck.value}.${rootDomain}`;

  let apiRec;
  try {
    apiRec = await createARecord(doFetch, env, apiDomain, ipCheck.value);
  } catch (err) {
    return jsonResponse({ error: `创建 API 域名记录失败：${err.message}` }, 502);
  }

  const nowIso = new Date().toISOString();
  const updated = {
    ...record,
    status: "bound",
    prefix: prefixCheck.value,
    ip: ipCheck.value,
    api_record_id: apiRec.id,
    bound_at: nowIso,
    updated_at: nowIso,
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
    return jsonResponse({ error: `保存绑定状态失败（已尝试回滚 DNS 记录）：${err.message}` }, 500);
  }

  return bindingResponse(env, updated);
}

export async function checkDomain(request, env, doFetch) {
  const body = await readJsonBody(request);
  const code = validateCode(body?.code);
  const raw = code.ok && await env.SUBDOMAIN_KV.get('code:' + code.value);
  const record = raw && JSON.parse(raw);
  if (record?.status !== "bound" || record.mode !== "custom") {
    return jsonResponse({ error: "请先激活自带域名。" }, 400);
  }
  try {
    const url = new URL("https://cloudflare-dns.com/dns-query");
    url.searchParams.set("name", record.domain);
    url.searchParams.set("type", "A");
    const response = await doFetch(url.href, {
      headers: { Accept: "application/dns-json" }, signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) throw new Error("DNS lookup failed");
    const data = await response.json();
    const ips = (data.Answer || []).filter(item => item.type === 1);
    const matched = data.Status === 0 && ips.length > 0 && ips.every(item => item.data === record.ip);
    return jsonResponse({ ok: true, matched });
  } catch {
    return jsonResponse({ error: "暂时无法检查，请稍后重试。" }, 502);
  }
}
