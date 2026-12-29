import { apiFetch, setNotice, setUnauthorizedHandler } from './api.js';
import { initAuth } from './auth.js';
import { initUpdates } from './updates.js';
import { initServices } from './services.js';

const loginView = document.getElementById('login-view');
const appView = document.getElementById('app-view');
const globalStatus = document.getElementById('global-status');

function onGlobalNotice(msg, kind = 'ok') {
  setNotice(globalStatus, msg, kind);
}

let updates;
let services;

async function refreshStatus() {
  try {
    const { ok, data } = await apiFetch('/ops/api/status');
    if (!ok) {
      onGlobalNotice(data.error || '加载状态失败', 'err');
      return;
    }
    const domainText = data.panel_domain || data.api_domain || '纯 IP 模式';
    document.getElementById('meta-line').textContent = '站点：' + domainText + ' · cpa-ops ' + data.ops_version;
    document.getElementById('checked-at').textContent = data.checked_at
      ? ('上次检查：' + new Date(data.checked_at).toLocaleString())
      : '尚未检查';
    document.getElementById('gh-proxy-input').value = data.gh_proxy || '';
    services.renderStats(data.system);
    updates.renderComponents(data.components || []);
    services.renderServices(data.services || []);
    if (data.current_job && data.current_job.running && !updates.isStreamActive()) {
      updates.attachUpgradeStream(data.current_job.id, data.current_job.component);
    }
  } catch {
    // 401 handler already switches back to login view
  }
}

function showLogin() {
  if (updates) updates.closeStream();
  appView.hidden = true;
  loginView.hidden = false;
  document.getElementById('login-password').focus();
}

function showApp() {
  loginView.hidden = true;
  appView.hidden = false;
  refreshStatus();
}

setUnauthorizedHandler(showLogin);
updates = initUpdates({ onRefresh: refreshStatus, onGlobalNotice });
services = initServices({ onRefresh: refreshStatus, onGlobalNotice });
initAuth({ onLoggedIn: showApp, onLoggedOut: showLogin });

document.getElementById('refresh-all-btn').addEventListener('click', () => refreshStatus());

apiFetch('/ops/api/me')
  .then(({ data }) => {
    if (data && data.authenticated) showApp();
    else showLogin();
  })
  .catch(() => showLogin());
