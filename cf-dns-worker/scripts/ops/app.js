import { validateCode, validateDomain, validatePublicIPv4 } from "./validation.js";

const $ = selector => document.querySelector(selector);
const all = selector => document.querySelectorAll(selector);
const { root, host } = document.body.dataset;
const detail = $("#detail");
const confirmBox = $("#confirm");
let toastTimer;

function notify(text) {
  const toast = $("#toast");
  (detail.open ? detail : document.body).append(toast);
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 2600);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    notify("已复制到剪贴板");
  } catch {
    notify("无法访问剪贴板，请手动复制。");
  }
}

function ask(title, text, accept, destructive = false) {
  $("#confirm-title").textContent = title;
  $("#confirm-text").textContent = text;
  $("#accept").textContent = accept;
  $("#accept").className = destructive ? "destructive" : "primary";
  confirmBox.returnValue = "";
  confirmBox.showModal();
  return new Promise(resolve => {
    confirmBox.onclose = () => resolve(confirmBox.returnValue === "accept");
  });
}

function post(path, data, signal) {
  return fetch("/api/" + path, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data), signal,
  });
}

async function request(path, data = {}) {
  const response = await post(path, data).catch(() => null);
  const result = await response?.json().catch(() => null);
  if (!result) throw new Error("本地服务未响应，请检查运维台是否仍在运行。");
  if (!response.ok) throw new Error(result.error || "操作失败，请稍后再试。");
  return result;
}

async function health() {
  const button = $("#health");
  button.disabled = true;
  button.className = "plain";
  $("#health-error").hidden = true;
  $("#health-text").textContent = "检测中";
  try {
    const start = performance.now();
    const result = await request("health");
    if (result.ok !== true) throw new Error("健康检查返回异常。");
    button.classList.add("online");
    button.title = host + " · " + Math.round(performance.now() - start) + " ms · 点击重新检查";
    $("#health-text").textContent = "Worker 正常";
  } catch (error) {
    button.classList.add("offline");
    $("#health-error").hidden = false;
    $("#health-error").textContent = host + " · " + error.message;
    $("#health-text").textContent = "检查失败";
  } finally {
    button.disabled = false;
  }
}
$("#health").onclick = health;

const states = { unused: "未使用", bound: "已绑定", revoked: "已吊销" };
const domainOf = card => card.domain || (card.prefix && card.prefix + "." + root);
const cards = new Map();
let current;
let batch = [];
const count = $("#count");

function syncCount() {
  for (const button of all("[data-count]")) {
    button.setAttribute("aria-pressed", Number(button.dataset.count) === count.valueAsNumber);
  }
  for (const button of all("[data-step]")) {
    button.disabled = button.dataset.step === "1" ? count.valueAsNumber >= 100 : count.valueAsNumber <= 1;
  }
}
count.oninput = syncCount;
for (const button of all("[data-step],[data-count]")) {
  button.onclick = () => {
    if (button.dataset.count) count.value = button.dataset.count;
    else count.stepUp(Number(button.dataset.step));
    syncCount();
  };
}
syncCount();

function drawRecords(rows, history = false) {
  for (const card of rows.toReversed()) {
    if (history && cards.get(card.code)?.updated_at > card.updated_at) continue;
    cards.delete(card.code);
    cards.set(card.code, card);
  }
  batch = batch.filter(code => cards.get(code)?.status === "unused");
  $("#total").textContent = cards.size;
  $("#empty").hidden = cards.size > 0;
  $("#table-area").hidden = cards.size === 0;
  $("#copy-batch").hidden = batch.length === 0;
  const body = $("#records");
  body.replaceChildren();
  const sorted = [...cards.values()].reverse();
  if (history) sorted.sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
  for (const card of sorted) {
    const row = body.insertRow();
    const code = row.insertCell();
    code.innerHTML = '<div class="code-cell mono"><span></span><button class="icon" aria-label="复制卡密"><svg><use href="#i-copy"/></svg></button></div>';
    code.querySelector("span").textContent = card.code;
    code.querySelector("button").onclick = () => copy(card.code);
    const state = document.createElement("span");
    state.className = "badge " + card.status;
    state.textContent = states[card.status];
    row.insertCell().append(state);
    for (const value of [domainOf(card), card.ip, card.note]) {
      const cell = row.insertCell();
      cell.textContent = value || "—";
      if (value) cell.title = value;
    }
    const button = document.createElement("button");
    button.className = "plain";
    button.textContent = "查看详情";
    button.onclick = () => lookup(button, card.code);
    row.insertCell().append(button);
  }
  $("#table-area").scrollTop = 0;
}

let historyStarted = false;
async function syncCards() {
  const button = $("#sync-cards");
  const status = $("#sync-state");
  button.disabled = true;
  status.textContent = "正在同步线上记录…";
  $("#empty h3").textContent = "正在加载历史卡密…";
  try {
    if (!historyStarted) {
      historyStarted = true;
      drawRecords((await request("history")).cards, true);
    }
    const result = await request("history", { refresh: true });
    drawRecords(result.cards, true);
    if (result.warning) throw new Error(result.warning);
    $("#empty h3").textContent = "暂无卡密记录";
    status.textContent = "已同步线上记录 · " + new Date().toLocaleTimeString("zh-CN", { hour12: false });
  } catch (error) {
    $("#empty h3").textContent = "暂时无法获取历史卡密";
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}
$("#sync-cards").onclick = syncCards;

function showCard(card) {
  current = card;
  $("#detail-error").textContent = "";
  $("#card-code").textContent = card.code;
  $("#card-state").textContent = states[card.status];
  $("#card-state").className = "badge " + card.status;
  const facts = $("#facts");
  facts.replaceChildren();
  const time = value => value && new Date(value).toLocaleString("zh-CN", { hour12: false });
  const fields = [
    ["备注", card.note], ["域名类型", card.mode === "custom" ? "自带域名" : card.prefix ? "平台域名" : ""],
    ["绑定域名", domainOf(card)], ["服务器 IP", card.ip], ["生成时间", time(card.created_at)],
    ["绑定时间", time(card.bound_at)], ["更新时间", time(card.updated_at)],
  ];
  if (card.revoked_at) fields.push(["吊销时间", time(card.revoked_at)]);
  for (const [label, value] of fields) {
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = label;
    dd.textContent = value || "—";
    facts.append(dt, dd);
  }
  $("#ip-form").hidden = card.status !== "bound";
  $("#ip").value = "";
  $("#ip-hint").textContent = card.mode === "custom" ? "自带域名需客户自行更新 DNS 解析。" : "修改后会同步更新平台域名的 A 记录。";
  $("#revoke").hidden = card.status === "revoked";
  if (!detail.open) detail.showModal();
}

async function cardAction(button, errorLabel, task) {
  $(errorLabel).textContent = "";
  button.disabled = true;
  try { await task(); }
  catch (error) { $(errorLabel).textContent = error.message; }
  finally { button.disabled = false; }
}

$("#create-form").onsubmit = async event => {
  event.preventDefault();
  const quantity = count.valueAsNumber;
  const note = $("#note").value.trim();
  if (quantity > 1 && !await ask("批量生成卡密", "将在 " + host + " 生成 " + quantity + " 张卡密。" + (note ? "\n备注  " + note : ""), "生成 " + quantity + " 张")) return;
  await cardAction($("#create-form .primary"), "#create-error", async () => {
    const result = await request("create", { count: quantity, note });
    batch = result.codes;
    drawRecords(batch.map(code => ({ code, status: "unused", note: result.note, created_at: result.created_at, updated_at: result.created_at })));
    notify("已生成 " + batch.length + " 张卡密");
  });
};
function lookup(button, value) {
  cardAction(button, "#query-error", async () => {
    const code = validateCode(value);
    if (!code.ok) throw new Error(code.error);
    const card = await request("lookup", { code: code.value });
    drawRecords([card]);
    showCard(card);
  });
}
$("#query-form").onsubmit = event => {
  event.preventDefault();
  lookup($("#query-form button"), $("#query").value);
};
$("#copy-batch").onclick = () => copy(batch.join("\n"));
$("#copy-one").onclick = () => copy(current.code);
for (const button of all(".close")) button.onclick = () => detail.close();
$("#ip-form").onsubmit = async event => {
  event.preventDefault();
  const card = current;
  const ip = validatePublicIPv4($("#ip").value);
  if (!ip.ok) return $("#detail-error").textContent = ip.error;
  if (ip.value === card.ip) return $("#detail-error").textContent = "新地址与当前 IP 相同。";
  if (!await ask("修改服务器 IP", [card.code, domainOf(card), card.ip + " → " + ip.value, $("#ip-hint").textContent].join("\n"), "确认修改")) return;
  await changeCard("update", card, ip.value);
};
$("#revoke").onclick = async () => {
  const card = current;
  const effect = card.mode === "custom" ? "此卡密将永久失效，自带域名的解析不受影响。" : "此卡密将永久失效。如已绑定平台域名，也会删除 DNS 记录并释放前缀。";
  if (await ask("吊销卡密", card.code + "\n" + effect + "此操作无法撤销。", "确认吊销", true)) {
    await changeCard("revoke", card);
  }
};
async function changeCard(action, card, ip) {
  const controls = [...detail.querySelectorAll("button")];
  controls.forEach(button => button.disabled = true);
  detail.oncancel = event => event.preventDefault();
  $("#detail-error").textContent = "";
  try {
    const result = await request(action, { code: card.code, ip });
    const next = { ...card, ...result, updated_at: result.revoked_at || result.updated_at };
    drawRecords([next]);
    showCard(next);
    notify(result.message || (ip ? "IP 已更新" : "卡密已吊销"));
  } catch (error) {
    $("#detail-error").textContent = error.message;
  } finally {
    controls.forEach(button => button.disabled = false);
    detail.oncancel = null;
  }
}

for (const page of all(".page:not(#codes)")) {
  page.append($("#terminal").content.cloneNode(true));
  const output = page.querySelector("pre");
  page.querySelector(".copy-output").onclick = () => copy(output.textContent);
  page.querySelector(".clear").onclick = () => {
    output.textContent = "";
    if (!page.busy) page.querySelector(".run-state").textContent = "";
  };
}

// Each response contains newline-delimited JSON to preserve partial lines across network chunks.
async function run(page, title, data) {
  if (page.busy) return;
  const controller = new AbortController();
  const stop = page.querySelector(".stop");
  const preview = page.querySelector(".preview");
  const state = page.querySelector(".run-state");
  const output = page.querySelector("pre");
  const controls = page.querySelectorAll("button:not(.terminal button), input, select");
  const append = text => {
    const follow = output.scrollHeight - output.scrollTop - output.clientHeight < 40;
    output.textContent = (output.textContent + text + "\n").slice(-120000);
    if (follow) output.scrollTop = output.scrollHeight;
  };
  page.busy = true;
  controls.forEach(control => control.disabled = true);
  stop.hidden = !["tail", "dev"].includes(data.action);
  stop.onclick = () => controller.abort();
  preview.hidden = data.action !== "dev";
  state.dataset.state = "busy";
  state.textContent = title + " · 执行中";
  output.textContent = "";
  try {
    const response = await post("run", data, controller.signal);
    if (!response.ok) throw new Error((await response.json()).error);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error("连接已中断，请核实操作结果。");
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.error) throw new Error(event.error);
        if (event.done) {
          state.dataset.state = "ok";
          state.textContent = title + " · 已完成";
          if (data.action === "deploy") health();
          return;
        }
        append(event.line);
      }
    }
  } catch (error) {
    state.textContent = title + (controller.signal.aborted ? " · 已停止" : " · 失败");
    state.dataset.state = controller.signal.aborted ? "" : "error";
    if (!controller.signal.aborted) append(error.message);
  } finally {
    stop.hidden = preview.hidden = true;
    controls.forEach(control => control.disabled = false);
    page.busy = false;
  }
}

for (const button of all("#worker [data-action], [data-secret]")) {
  button.onclick = async () => {
    const name = button.dataset.secret;
    const action = name ? "secret" : button.dataset.action;
    const title = name ? "上传 " + name : button.textContent;
    if (action === "deploy" && !await ask("部署 Worker", "将当前本机工作区的 Worker 代码和配置发布到 " + host + "，包括尚未提交的改动。", "确认部署")) return;
    if (name && !await ask("更新 " + name, "从本机 .dev.vars 重新读取 " + name + " 并覆盖 " + host + " 的线上值，上传后立即生效。", "确认上传", true)) return;
    await run($("#worker"), title, { action, name });
  };
}

for (const tab of all("[data-panel]")) {
  tab.onclick = () => {
    for (const button of all("[data-panel]")) button.setAttribute("aria-pressed", button === tab);
    for (const panel of all(".panel")) panel.hidden = panel.id !== tab.dataset.panel;
  };
}

for (const button of all("#vps [data-action]")) {
  button.onclick = async () => {
    const action = button.dataset.action;
    const target = $("#target").value.trim();
    const address = $("#address").value.trim();
    const mode = $("#mode").value;
    const proxy = $("#proxy").checked;
    const key = action === "verify" ? $("#api-key").value.trim() : "";
    const needsTarget = action !== "verify" || (key && validatePublicIPv4(address).ok);
    if (needsTarget && !target) {
      $("#target").focus();
      return notify("请填写 SSH 目标。");
    }
    if (action === "install" && mode === "domain" && !validateDomain(address, "").ok) {
      $("#address").focus();
      return notify("请填写平台域名或自带域名。");
    }
    if (["handoff", "verify"].includes(action) && !validateDomain(address, "").ok && !validatePublicIPv4(address).ok) {
      $("#address").focus();
      return notify("请填写公网域名或 IPv4。");
    }
    const confirmations = {
      install: ["安装 CPA Kit", (mode === "domain" ? "单域名  " + address : "纯 IP 模式，仅 HTTP") +
        (proxy ? "\n通过 ghfast.top 下载" : "\n从 GitHub 下载") + "\n将以 root 权限安装或更新服务，并可能调整防火墙和交换空间。"],
      handoff: ["重签 Handoff 链接", address + "\n操作会短暂停止 CPAMP，仅适用于尚未初始化的服务器。"],
      reset: ["重置管理员密码", "将短暂停止 CPAMP 并重置管理员凭据。请妥善保管输出中的新凭据。"],
      verify: ["验收接口", "将向 " + address + "/v1/models 发送填入的 Client API Key。"],
    };
    if (action === "verify" && validatePublicIPv4(address).ok) {
      confirmations.verify[1] = "先从本机无 Key 验收公网 IP，再通过 SSH 在目标 VPS 内使用 Key 验收。";
    }
    if (confirmations[action] && (action !== "verify" || key)) {
      const [title, text] = confirmations[action];
      if (!await ask(title, (needsTarget ? "SSH 目标  " + target + "\n" : "") + text, "确认执行", action === "reset")) return;
    }
    if (action === "verify") $("#api-key").value = "";
    await run($("#vps"), button.textContent, { action, address, target, mode, proxy, key, service: $("#unit").value });
  };
}

let repo;
function selectedFiles() {
  return [...all("#files input:checked")].map(input => input.value);
}
function updateSelection() {
  const n = selectedFiles().length;
  $("#message").required = n > 0;
  $("#selection").textContent = n
    ? "提交已选 " + n + " 个文件的全部当前改动，未选文件保留在本机。"
    : "未选择文件，仅推送当前提交与版本标签。";
}
async function loadRepo() {
  if ($("#release").busy) return;
  $("#reload").disabled = $("#publish").disabled = true;
  $("#files").replaceChildren();
  $("#revision").textContent = "正在读取本地仓库…";
  try {
    repo = await request("repo");
    $("#revision").textContent = (repo.branch || "未在分支上") + " · " + repo.head.slice(0, 8) + "  " + repo.subject;
    $("#last-tag").textContent = repo.tag ? "本地最新标签 " + repo.tag : "";
    for (const file of repo.files) {
      const label = document.createElement("label");
      label.className = "check";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = file.path;
      box.onchange = updateSelection;
      const tag = document.createElement("span");
      tag.textContent = /[?A]/.test(file.status) ? "新增" : file.status.includes("D") ? "删除" : "修改";
      label.append(box, tag, file.path);
      $("#files").append(label);
    }
    if (!repo.files.length) $("#files").textContent = "工作区没有待提交的改动。";
    updateSelection();
    if (repo.branch === "main") $("#publish").disabled = false;
    else $("#selection").textContent = "请切换到 main 分支后刷新。";
  } catch (error) {
    $("#revision").textContent = error.message;
  } finally {
    $("#reload").disabled = false;
  }
}
$("#reload").onclick = loadRepo;
$("#release-form").onsubmit = async event => {
  event.preventDefault();
  const version = $("#version").value.trim();
  const message = $("#message").value.trim();
  const files = selectedFiles();
  const head = repo.head;
  const summary = files.length ? "提交说明  " + message + "\n" + files.join("\n") : "仅发布当前提交 " + head.slice(0, 8);
  if (!await ask("发布 " + version, "将推送本机 main 和版本标签到 origin，并触发 GitHub Actions。\n\n" + summary, "提交并发布")) return;
  await run($("#release"), "发布 " + version, { action: "publish", files, head, version, message });
  if ($("#release .run-state").dataset.state === "ok") event.target.reset();
  await loadRepo();
};

function navigate() {
  const active = [...all("nav a")].find(link => link.hash === location.hash) || $("nav a");
  for (const link of all("nav a")) {
    if (link === active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
    $(link.hash).hidden = link !== active;
  }
  document.title = active.textContent + " · CPA Kit 本地运维台";
  if (active.hash === "#codes" && !historyStarted) syncCards();
  if (active.hash === "#release" && !repo) loadRepo();
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", navigate);
window.addEventListener("beforeunload", event => {
  if ([...all(".page")].some(page => page.busy)) {
    event.preventDefault();
    event.returnValue = true;
  }
});
navigate();
health();
