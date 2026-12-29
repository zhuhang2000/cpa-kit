import { apiFetch, setNotice } from './api.js';

export function initAuth({ onLoggedIn, onLoggedOut }) {
  document.getElementById('toggle-login-pw').addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const input = document.getElementById('login-password');
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    btn.setAttribute('aria-pressed', showing ? 'false' : 'true');
    btn.textContent = showing ? '显示' : '隐藏';
  });

  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('login-submit');
    const status = document.getElementById('login-status');
    const pwInput = document.getElementById('login-password');
    btn.disabled = true;
    setNotice(status, '');
    try {
      const { ok, data } = await apiFetch('/ops/api/login', {
        method: 'POST',
        body: { password: pwInput.value },
      });
      if (!ok) {
        setNotice(status, data.error || '登录失败', 'err');
        return;
      }
      pwInput.value = '';
      onLoggedIn();
    } catch {
      setNotice(status, '网络异常，请稍后重试', 'err');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('logout-btn').addEventListener('click', async () => {
    await apiFetch('/ops/api/logout', { method: 'POST' }).catch(() => {});
    onLoggedOut();
  });

  document.getElementById('password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const status = document.getElementById('pw-status');
    const btn = document.getElementById('pw-submit-btn');
    const newPw = document.getElementById('new-password');
    if (!newPw.checkValidity()) {
      newPw.setAttribute('aria-invalid', 'true');
      newPw.focus();
      setNotice(status, '请检查新密码格式要求。', 'err');
      return;
    }
    btn.disabled = true;
    setNotice(status, '正在同步更新 CPAMP 面板与运维页密码...', 'warn');
    try {
      const { ok, data } = await apiFetch('/ops/api/password', {
        method: 'POST',
        body: {
          old_password: document.getElementById('old-password').value,
          new_password: newPw.value,
        },
      });
      if (!ok) {
        setNotice(status, data.error || '改密失败', 'err');
        return;
      }
      form.reset();
      setNotice(status, data.message || '密码已更新，即将跳转登录页...', 'ok');
      setTimeout(() => onLoggedOut(), 2000);
    } catch (err) {
      setNotice(status, err.message || '改密请求失败', 'err');
    } finally {
      btn.disabled = false;
    }
  });
}
