import { apiFetch, setNotice } from './api.js';

export function initUpdates({ onRefresh, onGlobalNotice }) {
  let activeES = null;

  function closeStream() {
    if (activeES) {
      activeES.close();
      activeES = null;
    }
  }

  function isStreamActive() {
    return activeES !== null;
  }

  function attachUpgradeStream(jobId, label) {
    closeStream();
    const wrap = document.getElementById('upgrade-log-wrap');
    const term = document.getElementById('upgrade-terminal');
    const title = document.getElementById('upgrade-log-title');
    const badge = document.getElementById('upgrade-badge');
    wrap.hidden = false;
    term.textContent = '';
    title.textContent = '升级实时日志：' + label;
    badge.className = 'badge badge-warn';
    badge.textContent = '执行中';

    const es = new EventSource('/ops/api/upgrade/stream?job_id=' + encodeURIComponent(jobId));
    activeES = es;
    const append = (ev) => {
      term.textContent += '[' + ev.timestamp + '] ' + ev.message + '\n';
      term.scrollTop = term.scrollHeight;
    };
    es.addEventListener('log', (e) => {
      append(JSON.parse(e.data));
    });
    es.addEventListener('done', (e) => {
      const ev = JSON.parse(e.data);
      append(ev);
      es.close();
      activeES = null;
      if (ev.restarting) {
        badge.className = 'badge badge-warn';
        badge.textContent = '正在重启生效...';
        append({ timestamp: ev.timestamp, message: '等待新版本启动完成，页面将自动刷新...' });
        waitForReload();
        return;
      }
      if (ev.success) {
        badge.className = 'badge badge-ok';
        badge.textContent = '升级成功';
      } else if (ev.rollback) {
        badge.className = 'badge badge-err';
        badge.textContent = '已自动回滚';
      } else {
        badge.className = 'badge badge-err';
        badge.textContent = '升级失败';
      }
      onRefresh();
    });
    es.onerror = () => {
      if (activeES === es) {
        es.close();
        activeES = null;
      }
    };
  }

  function waitForReload() {
    let attempts = 0;
    const poll = async () => {
      attempts += 1;
      try {
        const resp = await fetch('/ops/health', { cache: 'no-store' });
        if (resp.ok) {
          window.location.reload();
          return;
        }
      } catch {
        // 服务正在切换重启中，继续重试
      }
      if (attempts < 15) {
        setTimeout(poll, 1000);
      } else {
        onGlobalNotice('服务重启等待超时，请手动刷新页面确认状态。', 'warn');
      }
    };
    setTimeout(poll, 1500);
  }

  async function startUpgrade(componentId, name) {
    onGlobalNotice('');
    try {
      const { ok, data } = await apiFetch('/ops/api/upgrade', {
        method: 'POST',
        body: { component: componentId },
      });
      if (!ok) {
        onGlobalNotice(data.error || '启动升级失败', 'err');
        return;
      }
      attachUpgradeStream(data.job_id, name);
    } catch (err) {
      onGlobalNotice(err.message || '升级请求失败', 'err');
    }
  }

  function renderComponents(comps) {
    const grid = document.getElementById('components-grid');
    grid.textContent = '';
    for (const c of comps) {
      const box = document.createElement('div');
      box.className = 'comp-box';

      const head = document.createElement('div');
      head.className = 'section-head comp-head';
      const title = document.createElement('strong');
      title.textContent = c.name;
      const badge = document.createElement('span');
      if (c.breaking_major) {
        badge.className = 'badge badge-err';
        badge.textContent = '跨大版本（需手动迁移）';
      } else if (c.update_available) {
        badge.className = 'badge badge-warn';
        badge.textContent = '有新版本';
      } else {
        badge.className = 'badge badge-ok';
        badge.textContent = '已是最新';
      }
      head.append(title, badge);

      const cur = document.createElement('div');
      cur.className = 'muted mono';
      cur.textContent = '当前：' + (c.current_version || 'unknown');

      const latest = document.createElement('div');
      latest.className = 'muted mono';
      latest.textContent = '最新：' + (c.latest_version || '待检查');

      box.append(head, cur, latest);

      if (c.error) {
        const err = document.createElement('div');
        err.className = 'notice notice-warn';
        err.textContent = c.error;
        box.appendChild(err);
      }

      if (c.breaking_major) {
        const warn = document.createElement('div');
        warn.className = 'notice notice-err';
        warn.textContent = '检测到 CPAMP 1.x -> 2.x 架构变更，已阻止自动覆盖以免损坏 SQLite 数据。';
        box.appendChild(warn);
      }

      const actions = document.createElement('div');
      actions.className = 'btn-row comp-actions';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = c.update_available ? 'btn-primary' : 'btn-secondary';
      btn.textContent = '更新 ' + c.name;
      btn.disabled = c.breaking_major || !c.latest_version;
      btn.addEventListener('click', () => startUpgrade(c.id, c.name));
      actions.appendChild(btn);

      box.appendChild(actions);
      grid.appendChild(box);
    }
  }

  document.getElementById('check-updates-btn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    onGlobalNotice('');
    try {
      const { ok, data } = await apiFetch('/ops/api/check-updates', { method: 'POST' });
      if (!ok) {
        onGlobalNotice(data.error || '检查更新失败', 'err');
        return;
      }
      if (data.warning) onGlobalNotice(data.warning, 'warn');
      else onGlobalNotice('已完成最新版本号检查。', 'ok');
      renderComponents(data.components || []);
      document.getElementById('checked-at').textContent = '上次检查：' + new Date(data.checked_at).toLocaleString();
    } catch (err) {
      onGlobalNotice(err.message || '检查更新失败', 'err');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('proxy-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const status = document.getElementById('proxy-status');
    const val = document.getElementById('gh-proxy-input').value.trim();
    try {
      const { ok, data } = await apiFetch('/ops/api/settings/gh-proxy', {
        method: 'POST',
        body: { gh_proxy: val },
      });
      if (!ok) {
        setNotice(status, data.error || '保存失败', 'err');
        return;
      }
      setNotice(status, data.gh_proxy ? ('已启用加速前缀：' + data.gh_proxy) : '已恢复 GitHub 直连。', 'ok');
    } catch (err) {
      setNotice(status, err.message || '保存失败', 'err');
    }
  });

  return { renderComponents, attachUpgradeStream, closeStream, isStreamActive };
}
