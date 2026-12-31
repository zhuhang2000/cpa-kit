export const DNS_TTL = 60;

export class CloudflareApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function cfRequest(doFetch, env, method, path, body) {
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

export async function createARecord(doFetch, env, name, ip) {
  // 记录类型锁死为 A，灰云直连，TTL=60 便于快速生效与切换
  return cfRequest(doFetch, env, "POST", "/dns_records", {
    type: "A",
    name,
    content: ip,
    ttl: DNS_TTL,
    proxied: false,
  });
}

export async function patchARecord(doFetch, env, recordId, name, ip) {
  return cfRequest(doFetch, env, "PATCH", `/dns_records/${encodeURIComponent(recordId)}`, {
    type: "A",
    name,
    content: ip,
    ttl: DNS_TTL,
    proxied: false,
  });
}

export async function deleteRecordBestEffort(doFetch, env, recordId) {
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
