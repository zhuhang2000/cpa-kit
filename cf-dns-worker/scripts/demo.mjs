// Local-only activation sandbox. Never load Cloudflare credentials or contact DNS.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createHandler } from "../src/index.js";

const origin = "http://127.0.0.1:8788";
const config = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
const kv = new Map();
const env = {
  ROOT_DOMAIN: config.match(/^ROOT_DOMAIN\s*=\s*"([^"]+)"/m)[1],
  INSTALL_SCRIPT_URL: config.match(/^INSTALL_SCRIPT_URL\s*=\s*"([^"]+)"/m)[1],
  SUBDOMAIN_KV: {
    get: key => kv.get(key) ?? null,
    put: (key, value) => kv.set(key, value),
    delete: key => kv.delete(key),
  },
};
const records = new Map();
const handle = createHandler(async (url, init) => {
  if (new URL(url).hostname === "cloudflare-dns.com") {
    const name = new URL(url).searchParams.get("name");
    const addresses = [...kv].filter(([key]) => key.startsWith("code:"))
      .map(([, raw]) => JSON.parse(raw))
      .filter(row => row.status === "bound" && row.domain === name)
      .map(row => ({ type: 1, data: row.ip }));
    return Response.json({ Status: 0, Answer: addresses.slice(-1) });
  }
  if (init.method === "DELETE") {
    records.delete(new URL(url).pathname.split("/").pop());
    return Response.json({ success: true });
  }
  const record = JSON.parse(init.body);
  const id = record.name;
  if (records.has(id)) return Response.json({ success: false }, { status: 409 });
  records.set(id, record.content);
  return Response.json({ success: true, result: { id, ...record } });
});

let serial = 0;
function demoPage(html) {
  const code = "CPA-TEST-DEMO-" + (++serial).toString(36).toUpperCase().padStart(4, "0");
  kv.set("code:" + code, JSON.stringify({ status: "unused" }));
  return html.replace('<body>', `<body>
    <div style="margin-bottom:16px;padding:10px 14px;border-radius:10px;background:#fff0e7;font-size:14px">
      本地测试 · 兑换码 <strong>${code}</strong>
      <button type="button" style="color:#b63815;text-decoration:underline" onclick="document.getElementById('claim-code').value='${code}';document.getElementById('claim-code').dispatchEvent(new Event('input'))">填入兑换码</button>
      <br>仅模拟域名绑定，安装命令仅供核对，请勿执行。刷新可领取新码。
    </div>`)
    .replace('例如 203.0.113.10', '例如 1.1.1.1')
    .replace("检查解析状态", "模拟检查解析状态")
    .replace("解析已生效，可以开始安装。", "本地模拟解析通过，命令仅供核对，请勿执行。")
    .replace("服务器已绑定。请保存接入地址，<span>约 1 分钟后再开始安装。</span>", "模拟绑定成功，以下命令仅供核对。")
    .replace("form.reset();", "location.reload();");
}

createServer(async (req, res) => {
  try {
    const page = req.method === "GET" && req.url === "/";
    const claim = req.method === "POST" && ["/api/claim", "/api/lookup", "/api/check-domain"].includes(req.url);
    if (!page && !claim) return res.writeHead(404).end();
    if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) {
      return res.writeHead(403).end();
    }
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 16384) return res.writeHead(413).end();
    }
    const response = await handle(new Request(origin + req.url, {
      method: req.method, headers: req.headers, body: claim ? body : undefined,
    }), env);
    const text = await response.text();
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(page ? demoPage(text) : text);
  } catch (err) {
    console.error(err.message);
    res.writeHead(500).end();
  }
}).listen(8788, "127.0.0.1", () => console.log(origin));
