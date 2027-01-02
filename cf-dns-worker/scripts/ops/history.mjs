import { execFile } from "node:child_process";
import { validateCode } from "../../src/validation.js";

// Keep just a process-local snapshot. Cloudflare KV remains the source of history.
const records = new Map();
let syncing;

function readKV(args, keys) {
  return new Promise((resolve, reject) => {
    const child = execFile("npx", [
      "--yes", "--prefer-offline", "wrangler", "kv", ...args, "--binding", "SUBDOMAIN_KV", "--remote",
    ], {
      cwd: new URL("../../", import.meta.url), timeout: 45000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", WRANGLER_WRITE_LOGS: "false" },
    }, (error, stdout) => {
      if (error) return reject(error);
      try { resolve(JSON.parse(stdout)); }
      catch (error) { reject(error); }
    });
    child.stdin.on("error", reject);
    child.stdin.end(keys && JSON.stringify(keys));
  });
}

function remember(card) {
  const old = records.get(card.code);
  // A read from another KV location can lag behind a just-completed write.
  if (old && old.updated_at > card.updated_at) return;
  records.set(card.code, card);
}

export function rememberResult(action, result) {
  if (action === "create") {
    for (const code of result.codes) {
      remember({ code, status: "unused", note: result.note, created_at: result.created_at, updated_at: result.created_at });
    }
  } else if (action === "lookup") {
    remember(result);
  } else if (records.has(result.code)) {
    remember({ ...records.get(result.code), ...result, updated_at: result.revoked_at || result.updated_at });
  }
}

async function syncKV() {
  const list = await readKV(["key", "list", "--prefix", "code:"]);
  const keys = list.map(item => item.name).filter(key => key.startsWith("code:") && validateCode(key.slice(5)).ok);
  for (let i = 0; i < keys.length; i += 100) {
    const group = keys.slice(i, i + 100);
    const values = await readKV(["bulk", "get", "/dev/stdin"], group);
    for (const key of group) {
      const raw = values[key];
      if (raw != null) remember({ ...JSON.parse(raw), code: key.slice(5) });
    }
  }
}

export async function history(refresh) {
  let warning;
  if (refresh) {
    try {
      syncing ??= syncKV().finally(() => { syncing = undefined; });
      await syncing;
    } catch {
      warning = "同步失败，记录可能不完整。请检查网络和本机 Wrangler 登录状态后重试。";
    }
  }
  return { cards: [...records.values()], warning };
}
