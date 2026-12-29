import { apiFetch } from './api.js';

export function initServices({ onRefresh, onGlobalNotice }) {
  const confirmDialog = document.getElementById('confirm-dialog');
  let pendingRestartService = null;

  function renderStats(sys) {
    const grid = document.getElementById('stats-grid');
    grid.textContent = '';
    document.getElementById('sys-arch').textContent = '架构：linux/' + sys.arch + ' · ' + sys.cpu_cores + ' 核';
    const items = [
      ['负载 (1/5/15m)', sys.load_1 + ' / ' + sys.load_5 + ' / ' + sys.load_15],
      ['内存使用', sys.mem_used_mb + ' / ' + sys.mem_total_mb + ' MB (' + sys.mem_pct.toFixed(0) + '%)'],
      ['磁盘使用 (/)', sys.disk_used_gb.toFixed(1) + ' / ' + sys.disk_total_gb.toFixed(1) + ' GB (' + sys.disk_pct.toFixed(0) + '%)'],
      ['运行时长', sys.uptime],
    ];
    for (const [label, value] of items) {
      const el = document.createElement('div');
      el.className = 'stat';
      const l = document.createElement('div');
      l.className = 'stat-label';
      l.textContent = label;
      const v = document.createElement('div');
      v.className = 'stat-value';
      v.textContent = value;
      el.append(l, v);
      grid.appendChild(el);
    }
  }

  function openRestartDialog(serviceName) {
    pendingRestartService = serviceName;
    document.getElementById('confirm-title').textContent = '确认重启 ' + serviceName + '？';
    document.getElementById('confirm-desc').textContent = '重启期间正在进行的请求可能会短暂中断，通常 1–3 秒内恢复。';
    confirmDialog.showModal();
  }

  async function loadLogs() {
    const svc = document.getElementById('log-service').value;
    const lines = document.getElementById('log-lines').value;
    const term = document.getElementById('logs-terminal');
    term.textContent = '正在加载 ' + svc + ' 日志...';
    try {
      const { ok, data } = await apiFetch(
        '/ops/api/logs?service=' + encodeURIComponent(svc) + '&lines=' + encodeURIComponent(lines),
      );
      term.textContent = ok ? (data.logs || '（暂无日志）') : (data.error || '加载失败');
    } catch (err) {
      term.textContent = err.message || '加载失败';
    }
  }

  function renderServices(services) {
    const list = document.getElementById('services-list');
    list.textContent = '';
    for (const s of services) {
      const row = document.createElement('div');
      row.className = 'svc-row';

      const left = document.createElement('div');
      left.className = 'btn-row';
      const name = document.createElement('strong');
      name.className = 'mono';
      name.textContent = s.name;
      const badge = document.createElement('span');
      badge.className = 'badge ' + (s.active ? 'badge-ok' : 'badge-err');
      badge.textContent = s.state;
      left.append(name, badge);

      const right = document.createElement('div');
      right.className = 'btn-row';
      const logBtn = document.createElement('button');
      logBtn.type = 'button';
      logBtn.className = 'btn-secondary';
      logBtn.textContent = '查看日志';
      logBtn.addEventListener('click', () => {
        document.getElementById('log-service').value = s.name;
        loadLogs();
      });
      right.appendChild(logBtn);

      if (s.restartable) {
        const rBtn = document.createElement('button');
        rBtn.type = 'button';
        rBtn.className = 'btn-secondary';
        rBtn.textContent = '重启';
        rBtn.addEventListener('click', () => openRestartDialog(s.name));
        right.appendChild(rBtn);
      }

      row.append(left, right);
      list.appendChild(row);
    }
  }

  confirmDialog.addEventListener('close', async () => {
    const choice = confirmDialog.returnValue;
    confirmDialog.returnValue = '';
    const svc = pendingRestartService;
    pendingRestartService = null;
    if (choice !== 'confirm' || !svc) return;
    onGlobalNotice('正在重启 ' + svc + '...', 'warn');
    try {
      const { ok, data } = await apiFetch('/ops/api/services/restart', {
        method: 'POST',
        body: { service: svc },
      });
      if (!ok) {
        onGlobalNotice(data.error || '重启失败', 'err');
        return;
      }
      onGlobalNotice(svc + ' 已重启，当前状态：' + data.state, 'ok');
      onRefresh();
    } catch (err) {
      onGlobalNotice(err.message || '重启请求失败', 'err');
    }
  });

  document.getElementById('self-check-btn').addEventListener('click', async () => {
    const list = document.getElementById('self-check-results');
    list.hidden = false;
    list.textContent = '';
    try {
      const { ok, data } = await apiFetch('/ops/api/self-check', { method: 'POST' });
      if (!ok) return;
      for (const item of data.results || []) {
        const li = document.createElement('li');
        li.className = 'check-item';
        const left = document.createElement('span');
        left.textContent = item.name + ' — ' + item.detail;
        const badge = document.createElement('span');
        badge.className = 'badge ' + (item.ok ? 'badge-ok' : 'badge-err');
        badge.textContent = item.status;
        li.append(left, badge);
        list.appendChild(li);
      }
    } catch (err) {
      onGlobalNotice(err.message || '自检失败', 'err');
    }
  });

  document.getElementById('load-logs-btn').addEventListener('click', loadLogs);

  return { renderStats, renderServices, loadLogs };
}
