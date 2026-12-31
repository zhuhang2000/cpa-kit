import test from "node:test";
import assert from "node:assert/strict";
import {
  createHandler,
  validatePrefix,
  validatePublicIPv4,
  generateCode,
  timingSafeEqual,
} from "../src/index.js";

function createMemoryKV() {
  const store = new Map();
  return {
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
    async delete(key) {
      store.delete(key);
    },
    _dump() {
      return store;
    },
  };
}

function createMockCF({ failOn } = {}) {
  const records = new Map();
  let seq = 1;
  const calls = [];

  const fetchImpl = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });

    if (failOn && failOn({ method, url, body, calls })) {
      return new Response(
        JSON.stringify({ success: false, errors: [{ message: "simulated cf failure" }] }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }

    if (method === "POST" && url.endsWith("/dns_records")) {
      const id = `cf_rec_${seq++}`;
      records.set(id, { id, ...body });
      return new Response(JSON.stringify({ success: true, result: { id, ...body } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    const match = /\/dns_records\/([^/]+)$/.exec(url);
    if (match) {
      const id = decodeURIComponent(match[1]);
      if (method === "PATCH") {
        if (!records.has(id)) {
          return new Response(JSON.stringify({ success: false, errors: [{ message: "not found" }] }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          });
        }
        const next = { ...records.get(id), ...body };
        records.set(id, next);
        return new Response(JSON.stringify({ success: true, result: next }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "DELETE") {
        if (!records.has(id)) {
          return new Response(JSON.stringify({ success: false, errors: [{ message: "not found" }] }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          });
        }
        records.delete(id);
        return new Response(JSON.stringify({ success: true, result: { id } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
    }

    return new Response(JSON.stringify({ success: false, errors: [{ message: "unexpected request" }] }), {
      status: 400,
    });
  };

  return { fetchImpl, records, calls };
}

function makeEnv(kv) {
  return {
    SUBDOMAIN_KV: kv,
    CF_API_TOKEN: "test-token",
    CF_ZONE_ID: "zone-123",
    ROOT_DOMAIN: "yourbrand.xyz",
    INSTALL_SCRIPT_URL: "https://dl.yourbrand.xyz/install.sh",
    ADMIN_SECRET: "super-secret-admin",
  };
}

function jsonReq(path, { method = "POST", body, headers = {} } = {}) {
  return new Request(`https://dns.yourbrand.xyz${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("validatePrefix enforces length, charset, double-dash, panel-, and reserved words", () => {
  assert.equal(validatePrefix("tom").ok, true);
  assert.equal(validatePrefix("  My-Node-01  ").value, "my-node-01");
  assert.equal(validatePrefix("a".repeat(20)).ok, true);

  for (const bad of [
    "ab",
    "a".repeat(21),
    "-tom",
    "tom-",
    "tom--1",
    "panel-tom",
    "PANEL-abc",
    "www",
    "api",
    "admin",
    "panel",
    "dns",
    "ops",
    "test",
    "tom_1",
  ]) {
    assert.equal(validatePrefix(bad).ok, false, `expected invalid: ${bad}`);
  }
});

test("validatePublicIPv4 rejects private, reserved, leading-zero, and malformed IPs", () => {
  assert.equal(validatePublicIPv4("1.1.1.1").ok, true);
  assert.equal(validatePublicIPv4("38.75.223.157").ok, true);
  assert.equal(validatePublicIPv4("172.32.0.1").ok, true);
  assert.equal(validatePublicIPv4("100.128.0.1").ok, true);

  for (const bad of [
    "0.1.2.3",
    "10.0.0.1",
    "100.64.0.1",
    "100.127.255.254",
    "127.0.0.1",
    "169.254.1.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.1",
    "192.0.2.1",
    "192.168.1.10",
    "198.18.0.1",
    "198.51.100.5",
    "203.0.113.10",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "01.2.3.4",
    "999.1.1.1",
    "1.2.3",
    "2001:db8::1",
  ]) {
    assert.equal(validatePublicIPv4(bad).ok, false, `expected blocked IP: ${bad}`);
  }
});

test("generateCode and timingSafeEqual work properly", () => {
  const code = generateCode();
  assert.match(code, /^CPA-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(timingSafeEqual("abc", "abc"), true);
  assert.equal(timingSafeEqual("abc", "abd"), false);
  assert.equal(timingSafeEqual("abc", "abcd"), false);
});

test("GET / serves single-purpose activation UI without IP-update tab", async () => {
  const kv = createMemoryKV();
  const env = makeEnv(kv);
  const handler = createHandler(createMockCF().fetchImpl);

  const resp = await handler(new Request("https://dns.yourbrand.xyz/"), env);
  assert.equal(resp.status, 200);
  assert.equal(resp.headers.get("X-Frame-Options"), "DENY");
  assert.equal(resp.headers.get("X-Content-Type-Options"), "nosniff");
  const html = await resp.text();
  assert.match(html, /<meta name="color-scheme" content="light">/);
  assert.match(html, /激活专属网址/);
  assert.match(html, /yourbrand\.xyz/);
  assert.match(html, /联系客服/);
  assert.doesNotMatch(html, /role="tablist"/);
  assert.doesNotMatch(html, /修改绑定 IP/);
  assert.doesNotMatch(html, /update-form/);
  assert.doesNotMatch(html, /\/ops\//);
  assert.doesNotMatch(html, /res-ops/);
});

test("rendered HTML input patterns compile in RegExp v-mode and validate expected values", async () => {
  const kv = createMemoryKV();
  const env = makeEnv(kv);
  const handler = createHandler(createMockCF().fetchImpl);

  const resp = await handler(new Request("https://dns.yourbrand.xyz/"), env);
  const html = await resp.text();
  const patterns = new Map();
  for (const m of html.matchAll(/<input\b[^>]*\bid="([^"]+)"[^>]*\bpattern="([^"]+)"[^>]*>/g)) {
    patterns.set(m[1], new RegExp(`^(?:${m[2]})$`, "v"));
  }

  for (const id of ["claim-code", "claim-prefix", "claim-ip"]) {
    assert.ok(patterns.has(id), `missing pattern for #${id}`);
  }
  assert.equal(patterns.size, 3);

  const ipRe = patterns.get("claim-ip");
  assert.equal(ipRe.test("1.2.3.4"), true);
  assert.equal(ipRe.test("1.1.1.1"), true);
  assert.equal(ipRe.test("38.75.223.157"), true);
  assert.equal(ipRe.test("999.1.1.1"), false);

  const prefixRe = patterns.get("claim-prefix");
  assert.equal(prefixRe.test("tom"), true);
  assert.equal(prefixRe.test("my-node-1"), true);
  assert.equal(prefixRe.test("panel-tom"), false);
  assert.equal(prefixRe.test("PANEL-abc"), false);
  assert.equal(prefixRe.test("tom--1"), false);
  assert.equal(prefixRe.test("ab"), false);

  const codeRe = patterns.get("claim-code");
  assert.equal(codeRe.test("CPA-TEST-1234-5678"), true);
  assert.equal(codeRe.test("cpa-test-1234-5678"), true);
});

test("admin code generation, claim, duplicate rejection, public update-ip removed, admin IP patch, and revoke", async () => {
  const kv = createMemoryKV();
  const env = makeEnv(kv);
  const cf = createMockCF();
  const handler = createHandler(cf.fetchImpl);

  // 未授权拒绝
  const unauth = await handler(jsonReq("/api/admin/codes", { body: { count: 1 } }), env);
  assert.equal(unauth.status, 401);

  // 批量生成 2 张卡密
  const genResp = await handler(
    jsonReq("/api/admin/codes", {
      headers: { Authorization: "Bearer super-secret-admin" },
      body: { count: 2, note: "测试订单" },
    }),
    env,
  );
  assert.equal(genResp.status, 201);
  const genData = await genResp.json();
  assert.equal(genData.codes.length, 2);
  const [code1, code2] = genData.codes;

  // 领取双域名（小写卡密也应自动规范化）
  const claimResp = await handler(
    jsonReq("/api/claim", {
      body: { code: code1.toLowerCase(), prefix: "tom", ip: "38.75.223.157" },
    }),
    env,
  );
  assert.equal(claimResp.status, 200);
  const claimData = await claimResp.json();
  assert.equal(claimData.api_domain, "tom.yourbrand.xyz");
  assert.equal(claimData.panel_domain, "panel-tom.yourbrand.xyz");
  assert.equal("ops_url" in claimData, false);
  assert.match(claimData.install_command, /--api-domain tom\.yourbrand\.xyz --panel-domain panel-tom\.yourbrand\.xyz/);
  assert.equal(cf.records.size, 2);
  for (const rec of cf.records.values()) {
    assert.equal(rec.type, "A");
    assert.equal(rec.proxied, false);
    assert.equal(rec.ttl, 60);
  }

  // 不同卡密抢注同一前缀 -> 409
  const dupPrefix = await handler(
    jsonReq("/api/claim", {
      body: { code: code2, prefix: "tom", ip: "1.1.1.1" },
    }),
    env,
  );
  assert.equal(dupPrefix.status, 409);

  // 同一卡密重复领取 -> 409
  const dupCode = await handler(
    jsonReq("/api/claim", {
      body: { code: code1, prefix: "alice", ip: "1.1.1.1" },
    }),
    env,
  );
  assert.equal(dupCode.status, 409);
  assert.match((await dupCode.json()).error, /联系客服/);

  // 公开改 IP 接口已移除 -> 404
  const publicUpdate = await handler(
    jsonReq("/api/update-ip", {
      body: { code: code1, ip: "1.1.1.2" },
    }),
    env,
  );
  assert.equal(publicUpdate.status, 404);

  // 管理员改 IP：未授权 -> 401
  const unauthPatch = await handler(
    jsonReq(`/api/admin/codes/${encodeURIComponent(code1)}`, {
      method: "PATCH",
      body: { ip: "1.1.1.2" },
    }),
    env,
  );
  assert.equal(unauthPatch.status, 401);

  // 管理员改 IP：同 IP -> 200 unchanged
  const noopPatch = await handler(
    jsonReq(`/api/admin/codes/${encodeURIComponent(code1)}`, {
      method: "PATCH",
      headers: { Authorization: "Bearer super-secret-admin" },
      body: { ip: "38.75.223.157" },
    }),
    env,
  );
  assert.equal(noopPatch.status, 200);
  assert.equal((await noopPatch.json()).unchanged, true);

  // 管理员改 IP：更新成功并同步两条 A 记录
  const okPatch = await handler(
    jsonReq(`/api/admin/codes/${encodeURIComponent(code1)}`, {
      method: "PATCH",
      headers: { Authorization: "Bearer super-secret-admin" },
      body: { ip: "1.1.1.4" },
    }),
    env,
  );
  assert.equal(okPatch.status, 200);
  assert.equal((await okPatch.json()).ip, "1.1.1.4");
  for (const rec of cf.records.values()) {
    assert.equal(rec.content, "1.1.1.4");
  }

  // 管理员查询
  const infoResp = await handler(
    jsonReq(`/api/admin/codes/${encodeURIComponent(code1)}`, {
      method: "GET",
      headers: { "X-Admin-Secret": "super-secret-admin" },
    }),
    env,
  );
  assert.equal(infoResp.status, 200);
  assert.equal((await infoResp.json()).status, "bound");

  // 管理员吊销
  const revokeResp = await handler(
    jsonReq(`/api/admin/codes/${encodeURIComponent(code1)}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer super-secret-admin" },
    }),
    env,
  );
  assert.equal(revokeResp.status, 200);
  assert.equal(cf.records.size, 0);

  // 吊销后禁止领取与管理员改 IP
  const revokedClaim = await handler(
    jsonReq("/api/claim", { body: { code: code1, prefix: "tom2", ip: "1.1.1.8" } }),
    env,
  );
  assert.equal(revokedClaim.status, 403);
  const revokedPatch = await handler(
    jsonReq(`/api/admin/codes/${encodeURIComponent(code1)}`, {
      method: "PATCH",
      headers: { Authorization: "Bearer super-secret-admin" },
      body: { ip: "1.1.1.8" },
    }),
    env,
  );
  assert.equal(revokedPatch.status, 403);
});

test("claim rolls back first A record when second creation fails", async () => {
  const kv = createMemoryKV();
  const env = makeEnv(kv);
  const cf = createMockCF({
    failOn: ({ method, body }) => method === "POST" && body?.name === "panel-bob.yourbrand.xyz",
  });
  const handler = createHandler(cf.fetchImpl);

  const genResp = await handler(
    jsonReq("/api/admin/codes", {
      headers: { Authorization: "Bearer super-secret-admin" },
      body: { count: 1 },
    }),
    env,
  );
  const { codes: [code] } = await genResp.json();

  const claimResp = await handler(
    jsonReq("/api/claim", { body: { code, prefix: "bob", ip: "8.8.8.8" } }),
    env,
  );
  assert.equal(claimResp.status, 502);
  assert.equal(cf.records.size, 0, "first A record must be rolled back");
  assert.equal(await kv.get("prefix:bob"), null, "prefix index must not be written");
  const saved = JSON.parse(await kv.get(`code:${code}`));
  assert.equal(saved.status, "unused");
});

test("admin PATCH reverts first record when second PATCH fails", async () => {
  const kv = createMemoryKV();
  const env = makeEnv(kv);
  let failSecondPatch = false;
  const cf = createMockCF({
    failOn: ({ method, body }) =>
      failSecondPatch && method === "PATCH" && body?.name === "panel-carl.yourbrand.xyz",
  });
  const handler = createHandler(cf.fetchImpl);

  const genResp = await handler(
    jsonReq("/api/admin/codes", {
      headers: { Authorization: "Bearer super-secret-admin" },
      body: { count: 1 },
    }),
    env,
  );
  const { codes: [code] } = await genResp.json();

  const claimResp = await handler(
    jsonReq("/api/claim", { body: { code, prefix: "carl", ip: "8.8.4.4" } }),
    env,
  );
  assert.equal(claimResp.status, 200);

  failSecondPatch = true;
  const updResp = await handler(
    jsonReq(`/api/admin/codes/${encodeURIComponent(code)}`, {
      method: "PATCH",
      headers: { Authorization: "Bearer super-secret-admin" },
      body: { ip: "9.9.9.9" },
    }),
    env,
  );
  assert.equal(updResp.status, 502);
  for (const rec of cf.records.values()) {
    assert.equal(rec.content, "8.8.4.4", "first record must be reverted to old IP");
  }
  const saved = JSON.parse(await kv.get(`code:${code}`));
  assert.equal(saved.ip, "8.8.4.4");
});
