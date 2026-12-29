const CSRF_HEADERS = { 'X-Requested-With': 'cpa-ops' };
let onUnauthorized = () => {};

export function setUnauthorizedHandler(fn) {
  onUnauthorized = typeof fn === 'function' ? fn : () => {};
}

export function setNotice(container, msg, kind = 'ok') {
  container.textContent = '';
  if (!msg) return;
  const div = document.createElement('div');
  div.className = 'notice notice-' + kind;
  div.textContent = msg;
  container.appendChild(div);
}

export async function apiFetch(url, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  const headers = { ...(opts.headers || {}) };
  if (method !== 'GET' && method !== 'HEAD') {
    Object.assign(headers, CSRF_HEADERS);
  }
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const resp = await fetch(url, {
    ...opts,
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    credentials: 'same-origin',
  });
  const data = await resp.json().catch(() => ({}));
  if (resp.status === 401 && url !== '/ops/api/login' && url !== '/ops/api/password') {
    onUnauthorized();
    throw new Error(data.error || '登录已过期');
  }
  return { ok: resp.ok, status: resp.status, data };
}
