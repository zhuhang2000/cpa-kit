import { validateCode, validatePrefix, validatePublicIPv4 } from "./validation.js";
import { buildInstallCommand, getInstallScriptUrl, getRootDomain, jsonResponse, readJsonBody } from "./http.js";
import { createARecord, deleteRecordBestEffort } from "./cloudflare.js";

export async function handleClaim(request, env, doFetch) {
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ error: "请求体必须是有效的 JSON 对象。" }, 400);

  const codeCheck = validateCode(body.code);
  if (!codeCheck.ok) {
    return jsonResponse({ field: "code", error: "请完整复制激活码，包括 CPA- 和所有短横线。" }, 400);
  }

  const prefixCheck = validatePrefix(body.prefix);
  if (!prefixCheck.ok) {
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
      { field: "code", error: "这个激活码已用过。如需更换服务器地址，请联系客服。" },
      409,
    );
  }

  const existingOwner = await env.SUBDOMAIN_KV.get(prefixKey);
  if (existingOwner) {
    return jsonResponse({ field: "prefix", error: "这个名称已经有人用了，请换一个试试。" }, 409);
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
    install_command: installCommand,
    updated_at: nowIso,
  });
}
