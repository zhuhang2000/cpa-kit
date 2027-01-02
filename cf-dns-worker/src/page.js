import { kitMark, postcard } from "./postcard.js";
import { escapeHtml, getRootDomain } from "./http.js";

export function renderIndexHtml(env) {
  const rootDomain = escapeHtml(getRootDomain(env) || "yourbrand.xyz");

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>激活专属网址 · CPA Kit</title>
  <style>
    * { box-sizing: border-box; }
    [hidden] { display: none!important; }
    html {
      font: 16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
      color: #152425;
      background: #f6f7f5;
    }
    body {
      margin: auto;
      width: min(100%,1240px);
      padding: 36px 40px 84px;
      min-height: 100svh;
      display: flex;
      flex-direction: column;
      justify-content: center;
    }
    button,input { font: inherit; color: inherit; }
    button { background: none; border: 0; padding: 0; cursor: pointer; }
    svg { display: block; flex: none; }
    h1,h2,p,dl,dd { margin: 0; }
    .icon {
      width: 20px;
      height: 20px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.7;
      stroke-linejoin: round;
      stroke-linecap: round;
    }
    header,.brand,.help,.primary,.notice,.label-line { display: flex; align-items: center; }
    header,.label-line { justify-content: space-between; }
    header { margin: 0 2px 26px 0; }
    .brand { font: 750 27px/1 -apple-system,BlinkMacSystemFont,Arial,sans-serif; letter-spacing: -1.15px; gap: 8px; }
    .help { gap: 7px; font-size: 14px; font-weight: 500; color: #435150; padding: 8px 0; }
    .help:hover { color: #e34e18; }
    .help svg { width: 18px; }
    main {
      display: grid;
      isolation: isolate;
      grid-template-columns: 49% 51%;
      background: white;
      border-radius: 23px;
      overflow: hidden;
      box-shadow: 0 30px 75px -38px #263d3733,0 5px 14px -5px #243e3810,0 0 0 1px #1b353112;
    }
    form { min-width: 0; padding: 54px clamp(32px,4.1vw,60px) 45px; }
    h1 { font-size: 32px; line-height: 1.35; font-weight: 680; letter-spacing: -.04em; }
    .intro { text-wrap: balance; font-size: 15px; margin: 10px 0 32px; color: #65706e; }
    .intro span { white-space: nowrap; }
    .label-line { font-size: 15px; gap: 8px; flex-wrap: wrap; margin-bottom: 9px; }
    label { font-weight: 580; }
    #ip-hint { color: #0b7566; font-weight: 500; }
    #ip-hint:hover { text-decoration: underline; }
    #ip-guide { margin: 8px 0; font-size: 13px; color: #45665e; }
    .hint { font-size: 13px; color: #65716f; }
    .field+.field { margin-top: 23px; }
    .input { position: relative; }
    .input .icon { position: absolute; left: 16px; top: 50%; transform: translateY(-50%); color: #81918e; }
    input {
      border: 1px solid #d5ddda;
      border-radius: 10px;
      width: 100%;
      padding: 0 12px 0 47px;
      height: 52px;
      outline: none;
      background-color: white;
      box-shadow: inset 0 1px 2px #2f424204;
      transition: .2s border-color,.2s box-shadow;
      font-size: 15.5px;
    }
    input:focus { border-color: #f26029; box-shadow: 0 0 0 3px #ff662414; }
    input::placeholder { color: #798885; }
    #claim-code { letter-spacing: .03em; }
    #code-hint { margin-right: auto; }
    #lookup-btn { color: #0b7566; font-weight: 600; padding: 3px 9px; border-radius: 7px; background: #ecf8f4; }
    #lookup-btn:hover { box-shadow: inset 0 0 0 1px currentColor; }
    .actions { margin-top: 32px; }
    .primary {
      width: 100%;
      background: #d94510;
      color: white;
      justify-content: center;
      gap: 10px;
      font-size: 16px;
      font-weight: 600;
      border-radius: 10px;
      height: 52px;
      box-shadow: inset 0 1px 0 #ffffff21,0 2px 5px #ea511520;
    }
    .primary:hover { background: #c4380a; }
    .notice { justify-content: center; gap: 6px; color: #66736f; margin-top: 16px; font-size: 13px; }
    .notice .icon { width: 16px; height: 16px; }
    aside {
      min-width: 0;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      padding: 44px clamp(32px,4vw,52px) 39px;
      box-shadow: inset 1px 0 #142e2407;
      background: radial-gradient(ellipse at 14% 44%,#fff3e2 0,transparent 44%),radial-gradient(ellipse at 85% 45%,#d8f3e9 0,transparent 54%),linear-gradient(158deg,#f7faf7,#eef6f3);
    }
    .scene { display: flex; flex-direction: column; flex: 1; }
    .scene h2 {
      font-size: clamp(23px,2.35vw,29px);
      line-height: 43.2px;
      letter-spacing: -.035em;
      font-weight: 670;
      color: #173c37;
    }
    .scene h2 em { color: #0b786a; font-style: normal; }
    .scene p { color: #576e66; margin: 8px 0 0; font-size: 15px; }
    .pairing { margin: 0 -16px; flex: 1; display: flex; flex-direction: column; justify-content: center; padding: 24px 0 16px; }
    .pairing>svg { width: 100%; height: auto; overflow: visible; }
    .ends {
      display: grid;
      grid-template-columns: 42% 54%;
      justify-content: space-between;
      margin-top: 13px;
      align-items: center;
    }
    .ends span {
      display: flex;
      align-items: center;
      gap: 7px;
      justify-content: center;
      font-size: 14px;
      font-weight: 580;
      color: #394e4a;
    }
    .ends svg { color: #0f816e; width: 20px; height: 20px; stroke-width: 1.9; }
    .ends span:first-child svg { color: #df591f; }
    .preview { margin: 0; }
    @media (min-width:801px) {
      form { padding-block: 44px 40px; display: flex; flex-direction: column; }
      .fields { flex: 1; display: flex; flex-direction: column; }
      .field,.field+.field { margin-top: auto; }
      .field+.field { padding-top: 23px; }
      .intro { margin-top: 8px; }
      .actions { margin-top: 33px; }
    }
    @media (min-width:1121px) {
      input,.primary { height: 55px; }
      .label-line { margin-bottom: 10px; }
    }
    @media (max-width:1120px) and (min-width:801px) {
      aside { padding-inline: 32px; }
      .scene p { font-size: 14px; }
      .ends span { font-size: 13px; }
    }
    @media (max-width:950px) and (min-width:801px) {
      aside { padding-inline: 23px; }
      .scene p { font-size: 13px; }
      .ends span { font-size: 12px; gap: 5px; }
      .ends svg { width: 17px; height: 17px; }
      .pairing { margin: 0 -10px; }
    }
    h2 { font-size: 18px; letter-spacing: -.4px; font-weight: 620; line-height: 1.5; }
    .preview-heading { margin: 0 0 10px; }
    dl { margin: 0; }
    .preview dl {
      background: #ffffffd6;
      padding: 0 22px;
      border: 1px solid #dce8e3;
      border-radius: 15px;
      box-shadow: 0 3px 7px #2d544704;
    }
    .address { position: relative; padding: 15px 0 15px 54px; --tone: #c84614; --tile: #fff0e7; }
    .address+.address { border-top: 1px solid #e3ece9; --tone: #0f7364; --tile: #e2f5ee; }
    .address .icon {
      position: absolute;
      top: 50%;
      left: 0;
      transform: translateY(-50%);
      width: 41px;
      height: 41px;
      border-radius: 12px;
      padding: 9px;
      background: var(--tile);
      color: var(--tone);
      stroke-width: 2;
    }
    .address dt { font-size: 13px; font-weight: 500; color: #5f726d; }
    .address dd {
      margin-top: 2px;
      font-size: 17px;
      font-weight: 590;
      line-height: 1.35;
      letter-spacing: -.28px;
      overflow-wrap: anywhere;
    }
    #preview-api, #preview-panel { font-weight: 480; }
    .panel-path { white-space: nowrap; color: #107562; }
    .panel-note { display: block; margin-top: 5px; font-size: 12px; color: #5f726d; font-weight: 400; letter-spacing: normal; }
    .name { color: var(--tone); font-weight: 680; }
    dialog {
      width: min(460px,92vw);
      color: inherit;
      border: 0;
      border-radius: 18px;
      box-shadow: 0 26px 80px #21383542;
      padding: 30px;
    }
    dialog::backdrop { background: #10242155; }
    dialog dt { margin-top: 18px; font-weight: 600; }
    dialog dd { margin-top: 4px; font-size: 14px; color: #65706e; }
    dialog button { position: absolute; top: 28px; right: 24px; padding: 5px; }
    @media (max-height:825px) {
      body { padding-block: 20px 35px; }
      header { margin-bottom: 16px; }
    }
    @media (max-width:1000px) {
      body { padding-inline: 24px; }
      .intro { font-size: 14px; }
      form { padding-inline: 32px; }
      .address dd { font-size: 15px; }
      .address { padding-left: 46px; }
      .address .icon { width: 35px; height: 35px; padding: 7px; }
      .preview dl { padding: 0 15px; }
    }
    @media (max-width:800px) {
      body { max-width: 500px; padding: 14px 14px 24px; }
      header { margin-bottom: 14px; }
      .brand { font-size: 23px; gap: 5px; }
      .brand svg { width: 37px; height: 37px; }
      main { display: flex; flex-direction: column; border-radius: 18px; }
      form,aside { display: contents; }
      .scene { order: -1; }
      .fields { padding: 22px 22px 0; }
      h1 { font-size: 25px; }
      .intro { font-size: 13px; margin: 6px 0 17px; }
      .field+.field { margin-top: 14px; }
      .label-line { font-size: 14px; margin-bottom: 6px; }
      .hint { font-size: 12px; }
      input { height: 46px; font-size: 15px; }
      .preview { margin: 18px 22px 0; }
      .preview-heading { margin-bottom: 8px; }
      h2 { font-size: 14px; }
      .preview dl { background: #f7fbf9; padding: 0 12px; border-radius: 12px; }
      .address { padding: 10px 0 10px 36px; }
      .address .icon { width: 28px; height: 28px; border-radius: 8px; padding: 6px; }
      .address dt { font-size: 12px; }
      .address dd { font-size: 14px; margin-top: 1px; }
      .actions { order: 1; margin: 18px 22px 21px; }
      .primary { height: 46px; }
      .notice { margin-top: 10px; font-size: 12px; }
    }
    @media (max-width:375px) {
      .fields { padding-inline: 14px; }
      .preview,.actions { margin-inline: 14px; }
      .address dd { font-size: 13px; }
      .hint { font-size: 11px; }
      .address { padding-left: 28px; }
      .address .icon { padding: 0; width: 20px; height: 20px; background: none; }
      .notice { font-size: 11px; }
    }
    @media (max-width:800px) and (max-height:900px) {
      body { padding-block: 8px 12px; }
      header { margin-bottom: 9px; }
      .fields { padding-top: 17px; }
      .field+.field { margin-top: 12px; }
      .intro { margin-bottom: 13px; }
      .preview { margin-top: 15px; }
      .actions { margin-block: 14px; }
    }
    @media (max-width:350px) {
      .address dd { letter-spacing: -.4px; }
      .address { padding-left: 0; }
      .address .icon { display: none; }
    }
    @media (max-width:800px) {
      .scene {
        padding: 20px 20px 17px;
        background: radial-gradient(ellipse at 20% 55%,#fff3e3 0,transparent 45%),linear-gradient(130deg,#f5f9f5,#e0f4ec);
      }
      .scene h2 { font-size: 21px; line-height: 1.28; }
      .scene p { font-size: 12.5px; letter-spacing: -.025em; margin-top: 5px; }
      .pairing { margin: 0 -8px; padding: 17px 0 0; }
      .ends { margin-top: 11px; }
      .ends span { font-size: 12px; gap: 5px; }
      .ends svg { width: 16px; height: 16px; }
    }
    @media (max-width:375px) {
      .scene { padding: 16px 14px 14px; }
      .scene h2 { font-size: 20px; }
      .scene p { font-size: 11.5px; }
      .ends span { font-size: 11.5px; gap: 4px; }
    }
    @media (max-width:359px) {
      .scene p { font-size: 11px; }
      .ends span { font-size: 11px; }
      .intro { font-size: 12px; letter-spacing: -.02em; }
    }
    button:focus-visible, summary:focus-visible { outline: 3px solid #b94923; outline-offset: 4px; }
    input[aria-invalid="true"] { border-color: #b3261c; }
    .error { margin-top: 7px; font-size: 13px; color: #b3261c; }
    .error:empty, .primary:disabled .icon { display: none; }
    .primary:disabled { cursor: wait; opacity: .75; }
    #result-box { min-width: 0; padding: 44px clamp(32px,4.1vw,60px) 36px; display: flex; flex-direction: column; }
    .success { display: flex; align-items: center; gap: 12px; outline: none; }
    .success .icon { width: 38px; height: 38px; padding: 7px; background: #10836b; border-radius: 50%; color: white; stroke-width: 2.6; }
    .activated .scene h2, .activated .scene p { display: none; }
    .activated .pairing { padding: 0 0 22px; }
    .activated .address dt { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .activated .address dd { font-size: 15px; }
    .activated .address { padding-block: 12px; }
    .copy { margin-left: auto; padding: 3px 10px; background: var(--tile); color: var(--tone); font-weight: 550; border-radius: 7px; }
    .copy:hover { box-shadow: inset 0 0 0 1px currentColor; }
    .steps { list-style: none; padding: 0; margin: 0 0 30px; counter-reset: step; }
    .steps li { position: relative; padding-left: 44px; counter-increment: step; }
    .steps li::before {
      content: counter(step);
      position: absolute;
      left: 0;
      top: -1px;
      display: grid;
      place-items: center;
      width: 29px;
      height: 29px;
      border-radius: 50%;
      background: #e3f5ee;
      color: #0b7566;
      font-weight: 650;
      font-size: 14px;
    }
    .steps li:not(:last-child) { padding-bottom: 24px; }
    .steps li:not(:last-child)::after {
      content: "";
      position: absolute;
      left: 14px;
      top: 34px;
      bottom: 7px;
      border-left: 1px solid #cfe4dc;
    }
    .steps h2 { font-size: 17px; }
    .steps p { margin-top: 4px; font-size: 14px; line-height: 1.7; color: #586864; }
    details, .link { font-size: 14px; color: #59706b; }
    details { margin-top: 14px; }
    summary { cursor: pointer; width: fit-content; margin-inline: auto; }
    .link:hover, summary:hover { color: #b63815; }
    pre {
      margin-top: 12px;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      padding: 16px;
      border-radius: 10px;
      background: #f2f7f5;
      font: 13px/1.6 ui-monospace, monospace;
      color: #152425;
      user-select: all;
    }
    .link { display: block; margin: auto auto 0; padding-top: 24px; font-size: 13px; }
    @media (max-width: 800px) {
      #result-box { display: contents; }
      .activated .scene { display: none; }
      .success { padding: 22px 22px 0; }
      #result-box .intro { text-wrap: wrap; margin: 6px 22px 0; }
      .activated .address dd { font-size: 14px; }
      .activated .preview { margin-bottom: 20px; }
      .instructions { order: 1; padding: 0 22px 22px; }
      .steps { margin-bottom: 20px; }
      .steps li { padding-left: 38px; }
      .steps li:not(:last-child) { padding-bottom: 16px; }
      .steps h2 { font-size: 15px; }
      .steps p { font-size: 13px; }
      .success .icon { width: 31px; height: 31px; padding: 5px; }
      .activated .address { padding-block: 9px; }
      .link { order: 2; padding: 0 0 21px; }
    }
    .domain-choice { padding: 0; border: 0; min-width: 0; margin: 18px 0 0; }
    .domain-choice legend { padding: 0; font-size: 15px; font-weight: 580; margin-bottom: 8px; }
    .domain-options { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; }
    .domain-options label {
      display: flex; justify-content: center; align-items: center; gap: 7px; cursor: pointer;
      border-radius: 10px; border: 1px solid #d5ddda; padding: 11px 2px; font-size: 14px;
    }
    .domain-options label:has(:checked) { background: #ecf8f4; border-color: #16816e; color: #0a6a5a; }
    .domain-options input { width: 15px; height: 15px; margin: 0; padding: 0; accent-color: #107562; }
    #claim-form .field + .field { padding-top: 0; margin-top: 18px; }
    #claim-form .intro { margin-bottom: 22px; }
    #claim-form .actions { margin-top: 25px; }
    #domain-field { margin-top: 18px; }
    #domain-field .hint { font-size: 12px; }
    #dns-step { overflow-wrap: anywhere; }
    #dns-step strong { color: #173d35; }
    #check-domain { color: #0b7566; font-weight: 600; font-size: 14px; margin-top: 8px; }
    #dns-status { font-size: 13px; color: #446960; }
    @media(max-width:800px) {
      #claim-form .intro { margin-bottom: 14px; }
      #claim-form .field + .field, #domain-field, .domain-choice { margin-top: 13px; }
      #claim-form .actions { margin-top: 14px; }
      .domain-options label { font-size: 12px; gap: 4px; }
      .domain-choice legend { font-size: 14px; }
    }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      ${kitMark}
      CPA Kit
    </div>
    <button type="button" class="help" id="show-help" aria-haspopup="dialog" aria-controls="help">
      <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="9.25"/><path d="M9.3 9.3a2.7 2.7 0 1 1 4.2 2.2c-1.2.7-1.5 1.1-1.5 2.1m0 3h.01"/>
      </svg>
      填写帮助
    </button>
  </header>

  <main>
    <form id="claim-form" method="POST" action="/api/claim" novalidate autocomplete="off">
      <div class="fields">
        <h1>激活专属服务</h1>
        <p class="intro">绑定服务器后，获取<span>专属接入地址、</span><span>管理后台和安装指引。</span></p>

        <div class="field">
          <div class="label-line">
            <label for="claim-code">激活码</label>
            <span class="hint" id="code-hint">不区分大小写</span>
            <button type="button" class="hint" id="lookup-btn">查询绑定信息</button>
          </div>
          <div class="input">
            <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 5h16a1 1 0 0 1 1 1v3a3 3 0 0 0 0 6v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-3a3 3 0 0 0 0-6V6a1 1 0 0 1 1-1Z"/>
              <path d="M14 5v2m0 4v2m0 4v2"/>
            </svg>
            <input id="claim-code" name="code" required type="text"
              pattern="[Cc][Pp][Aa]-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}"
              autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="next"
              aria-describedby="code-hint code-error" placeholder="CPA-XXXX-XXXX-XXXX">
          </div>
          <p id="code-error" class="error" aria-live="polite"></p>
        </div>

        <fieldset class="domain-choice">
          <legend>域名方式</legend>
          <div class="domain-options">
            <label><input type="radio" name="mode" value="managed" checked>使用免费域名</label>
            <label><input type="radio" name="mode" value="custom">使用自己的域名</label>
          </div>
        </fieldset>
        <div class="field" id="prefix-field">
          <div class="label-line">
            <label for="claim-prefix">专属网址名称</label>
            <span class="hint" id="prefix-hint">3–20 位英文字母、数字或短横线</span>
          </div>
          <div class="input">
            <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4" ry="9.5"/><path d="M2.5 12h19"/>
            </svg>
            <input id="claim-prefix" name="prefix" required type="text" minlength="3" maxlength="20"
              pattern="(?!.*--)[a-zA-Z0-9][a-zA-Z0-9\\-]{1,18}[a-zA-Z0-9]"
              autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="next"
              aria-describedby="prefix-hint prefix-error" placeholder="例如 summer">
          </div>
          <p id="prefix-error" class="error" aria-live="polite"></p>
        </div>

        <div class="field" id="domain-field" hidden>
          <div class="label-line">
            <label for="claim-domain">你的域名</label>
            <span class="hint">不含 https:// 和路径</span>
          </div>
          <div class="input">
            <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4" ry="9.5"/><path d="M2.5 12h19"/>
            </svg>
            <input id="claim-domain" name="domain" type="text" required disabled maxlength="253"
              autocapitalize="none" spellcheck="false" placeholder="例如 cpa.example.com"
              aria-describedby="domain-guide domain-error">
          </div>
          <p class="error" id="domain-error" aria-live="polite"></p>
          <p id="domain-guide" class="hint">请使用空闲域名。接入和管理共用它，激活后需自行添加一条解析记录。</p>
        </div>
        <div class="field">
          <div class="label-line">
            <label for="claim-ip">服务器公网 IP</label>
            <button type="button" class="hint" id="ip-hint" aria-controls="ip-guide" aria-expanded="false">如何获取？</button>
          </div>
          <p id="ip-guide" hidden>登录购买服务器的网站，打开服务器详情页，复制「公网 IP」或「公网 IPv4」旁的四组数字。</p>
          <div class="input">
            <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
              <rect x="3" y="3.5" width="18" height="7" rx="2"/><rect x="3" y="13.5" width="18" height="7" rx="2"/>
              <path d="M7 7h.5M7 17h.5"/>
            </svg>
            <input id="claim-ip" name="ip" required type="text" inputmode="decimal"
              pattern="(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(?:\\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}"
              autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="done"
              aria-describedby="ip-error" placeholder="例如 203.0.113.10">
          </div>
          <p id="ip-error" class="error" aria-live="polite"></p>
        </div>
      </div>

      <div class="actions">
        <button class="primary" id="claim-submit" type="submit">
          <span id="submit-label">立即激活</span>
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>
        </button>
        <p class="error" id="status-box" role="alert"></p>
        <p class="notice">
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m12 2 8 3v6q0 7-8 11Q4 18 4 11V5Z"/><path d="m8.8 11.8 2.2 2.2 4.6-5"/>
          </svg>
          激活码仅可使用一次，请核对服务器地址
        </p>
      </div>
    </form>

    <section id="result-box" hidden>
      <h1 class="success" tabindex="-1">
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m5 12 4.5 4.5L19 7"/>
        </svg>
        <span id="result-title">激活成功</span>
      </h1>
      <p class="intro">服务器已绑定。请保存接入地址，<span>约 1 分钟后再开始安装。</span></p>
      <div class="instructions">
        <ol class="steps">
          <li id="dns-step" hidden>
            <h2>添加域名解析</h2>
            <p>在域名服务商的解析设置里，添加一条 A 记录。若提供代理选项，请选择「仅 DNS」。</p>
            <p>完整域名　<strong id="dns-name"></strong><br>记录值　<strong id="dns-ip"></strong></p>
            <p>如果平台自动补全域名，只填前面的部分。例如 cpa.example.com 填 cpa，根域名填 @。</p>
            <button type="button" id="check-domain">检查解析状态</button>
            <div id="dns-status" role="status"></div>
          </li>
          <li>
            <h2>登录服务器</h2>
            <p>用管理员账号登录服务器，打开命令窗口。</p>
          </li>
          <li>
            <h2>运行安装命令</h2>
            <p>复制下方的安装命令，粘贴到命令窗口，按回车键开始安装。</p>
          </li>
          <li>
            <h2>设置管理密码</h2>
            <p>安装完成后，打开窗口里的一次性链接，按提示设置密码并保存登录网址。</p>
          </li>
        </ol>
        <button class="primary" type="button" data-copy="res-cmd">
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h1"/>
          </svg>
          <span>复制安装命令</span>
        </button>
        <details>
          <summary>查看安装命令</summary>
          <pre id="res-cmd"></pre>
        </details>
      </div>
      <button type="button" class="link" id="reset-btn">使用其他激活码</button>
    </section>

    <aside class="postcard" aria-labelledby="preview-title">
      <div class="scene">
        <h2>一个入口，<em>共享多个订阅</em></h2>
        <p>连接常用编程助手，集中管理订阅账号和使用额度。</p>
        <figure class="pairing">
          ${postcard}
          <div class="ends">
            <span><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="12.5" rx="2"/><path d="M4 16.5 1.8 19Q1 20.3 3 20.3H21Q23 20.3 22.2 19L20 16.5"/></svg>电脑上的编程助手</span>
            <span><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 18.7a4.6 4.6 0 0 1-.8-9.1 6.4 6.4 0 0 1 12.5-1.5A5.3 5.3 0 0 1 18 18.7Z"/></svg>云端的订阅账号</span>
          </div>
        </figure>
      </div>
      <div class="preview">
        <div class="preview-heading"><h2 id="preview-title">专属网址预览</h2></div>
        <dl aria-live="polite">
          <div class="address">
            <dt>
              <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m3 6 6 6-6 6m10 0h8"/>
              </svg>
              编程助手接入地址
              <button type="button" class="copy" data-copy="res-api" aria-label="复制助手连接地址" hidden>复制</button>
            </dt>
            <dd><span id="preview-api">https://<span class="name">summer</span>.${rootDomain}/v1</span><span id="res-api" hidden></span></dd>
          </div>
          <div class="address">
            <dt>
              <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="9" cy="7.5" r="3.75"/>
                <path d="M2 20q0-6 7-6t7 6M16 4a3.8 3.8 0 0 1 0 7.2m2 3.6q4 1.2 4 5.2"/>
              </svg>
              订阅管理后台
            </dt>
            <dd><span id="preview-panel">https://<span class="name">summer</span>.${rootDomain}</span><span id="res-panel" hidden></span><span class="panel-path">/&lt;随机前缀&gt;</span>
              <small class="panel-note">首次设置密码后，请保存带随机前缀的完整后台网址。</small>
            </dd>
          </div>
          <div class="address" id="bound-server" hidden>
            <dt>
              <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="3.5" width="18" height="7" rx="2"/><rect x="3" y="13.5" width="18" height="7" rx="2"/>
                <path d="M7 7h.5M7 17h.5"/>
              </svg>
              已绑定的服务器
            </dt>
            <dd id="res-ip"></dd>
          </div>
        </dl>
      </div>
    </aside>
  </main>

  <dialog id="help" aria-labelledby="help-heading">
    <h2 id="help-heading">填写帮助</h2>
    <button type="button" id="close-help" aria-label="关闭">
      <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19"/></svg>
    </button>
    <dl>
      <dt>激活码在哪里？</dt>
      <dd>请在购买后收到的信息里找以 CPA- 开头的激活码。复制时请保留所有短横线。</dd>
      <dt>专属网址名称怎么填？</dt>
      <dd>取一个好记的英文名，例如 summer。接入和管理共用一个域名，输入时可预览。</dd>
      <dt>服务器地址在哪里？</dt>
      <dd>登录购买服务器的网站，打开这台服务器的详情页。找到标有「公网」的地址，复制用点隔开的四组数字。找不到时，可以请服务商帮你确认。</dd>
      <dt>激活后能换服务器吗？</dt>
      <dd>可以。请准备好原来的激活码和新的服务器地址，联系客服更换。</dd>
    </dl>
  </dialog>
  <script>
    (() => {
      const byId = (id) => document.getElementById(id);
      const form = byId('claim-form');
      const inputs = [...form.querySelectorAll('input[type=text]')];
      const submit = byId('claim-submit');
      const lookupButton = byId('lookup-btn');
      const status = byId('status-box');
      const ipHint = byId('ip-hint');
      const ipGuide = byId('ip-guide');
      ipHint.addEventListener('click', () => {
        ipGuide.hidden = !ipGuide.hidden;
        ipHint.setAttribute('aria-expanded', String(!ipGuide.hidden));
        ipHint.textContent = ipGuide.hidden ? '如何获取？' : '收起说明';
      });
      const help = byId('help');
      byId('show-help').addEventListener('click', () => help.showModal());
      byId('close-help').addEventListener('click', () => help.close());

      const modes = form.querySelector('.domain-choice');
      const isCustom = () => form.elements.mode.value === 'custom';
      const originalPreview = ['api', 'panel'].map(key => byId('preview-' + key).cloneNode(true));
      function switchMode() {
        const custom = isCustom();
        for (const key of ['prefix', 'domain']) {
          const input = form.elements[key];
          input.disabled = (key === 'prefix') === custom;
          byId(key + '-field').hidden = input.disabled;
          fieldError(input, '');
        }
        originalPreview.forEach(node => byId(node.id).replaceWith(node.cloneNode(true)));
        status.textContent = '';
        preview();
      }
      modes.addEventListener('change', switchMode);
      switchMode();

      function preview() {
        if (isCustom()) {
          const domain = form.elements.domain.value.trim().toLowerCase() || 'cpa.example.com';
          byId('preview-api').textContent = 'https://' + domain + '/v1';
          byId('preview-panel').textContent = 'https://' + domain;
          return;
        }
        const value = form.elements.prefix.value.trim().toLowerCase();
        byId('preview-title').textContent = '专属网址预览';
        document.querySelectorAll('.name').forEach((el) => {
          el.textContent = value || 'summer';
        });
      }

      function fieldError(input, message) {
        input.setAttribute('aria-invalid', String(Boolean(message)));
        byId(input.name + '-error').textContent = message;
      }

      function validate(input) {
        input.value = input.value.trim();
        let message = '';
        if (!input.value) {
          message = '请填写' + input.labels[0].textContent + '。';
        } else if (input.name === 'domain' && !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?[.])+(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/i.test(input.value)) {
          message = '请填写完整域名，例如 cpa.example.com，不含 https:// 或路径。';
        } else if (!input.validity.valid) {
          if (input.name === 'code') {
            message = '请完整复制激活码，包括 CPA- 和所有短横线。';
          } else if (input.name === 'ip') {
            message = '请从服务器详情页复制完整的四组数字，保留中间的点。';
          } else if (/(^-|-$|--)/.test(input.value)) {
            message = '短横线只能放在中间，也不能连续使用。';
          } else {
            message = '请用 3–20 位英文字母、数字或短横线，例如 summer。';
          }
        }
        fieldError(input, message);
        return !message;
      }

      inputs.forEach((input) => {
        input.addEventListener('input', () => {
          fieldError(input, '');
          status.textContent = '';
          if (input.name !== 'code' && input.name !== 'ip') preview();
        });
        input.addEventListener('blur', () => {
          if (input.value && input.getAttribute('aria-invalid') !== 'true') validate(input);
        });
      });

      const check = byId('check-domain');
      const dnsStatus = byId('dns-status');
      const resultIntro = document.querySelector('#result-box .intro');
      const defaultIntro = resultIntro.textContent;
      let lookup;
      check.addEventListener('click', async () => {
        lookup = new AbortController();
        check.disabled = true;
        dnsStatus.textContent = '正在检查…';
        try {
          const response = await fetch('/api/check-domain', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: form.elements.code.value }), signal: lookup.signal,
          });
          const result = await response.json();
          dnsStatus.textContent = result.error || (result.matched
            ? '解析已生效，可以开始安装。'
            : '尚未指向这台服务器。请核对记录，稍后再试。');
        } catch (err) {
          if (err.name !== 'AbortError') dnsStatus.textContent = '检查失败，请稍后重试。';
        } finally {
          check.disabled = false;
        }
      });

      function displayResult(data, querying = false) {
        lookup?.abort();
        dnsStatus.textContent = '';
        const custom = data?.mode === 'custom';
        byId('dns-step').hidden = !custom;
        byId('dns-name').textContent = data?.api_domain || '';
        byId('dns-ip').textContent = data?.ip || '';
        byId('result-title').textContent = querying ? '当前绑定信息' : '激活成功';
        document.querySelector('.steps').hidden = querying;
        document.querySelector('details').open = querying;
        if (querying) {
          resultIntro.textContent = (custom ? '已绑定自有域名。' : '已绑定免费域名。') +
            '如需部署，请在绑定的服务器上运行以下命令。';
        } else {
          resultIntro.textContent = custom ? '请先将你的域名指向服务器，确认解析生效后再安装。' : defaultIntro;
        }
        const activated = Boolean(data);
        document.querySelector('main').classList.toggle('activated', activated);
        form.hidden = activated;
        byId('result-box').hidden = !activated;
        byId('res-api').textContent = activated ? 'https://' + data.api_domain + '/v1' : '';
        byId('res-panel').textContent = activated ? 'https://' + data.panel_domain : '';
        byId('res-ip').textContent = data?.ip || '';
        byId('res-cmd').textContent = data?.install_command || '';
        byId('bound-server').hidden = !activated;
        for (const key of ['api', 'panel']) {
          byId('preview-' + key).hidden = activated;
          byId('res-' + key).hidden = !activated;
        }
        document.querySelectorAll('.copy').forEach((button) => { button.hidden = !activated; });
        if (activated) {
          byId('preview-title').textContent = '你的专属网址';
          document.querySelector('.success').focus();
        } else {
          switchMode();
          form.elements.code.focus();
        }
      }

      document.querySelectorAll('[data-copy]').forEach((button) => {
        const caption = button.querySelector('span') || button;
        const label = caption.textContent;
        let timer;
        button.addEventListener('click', async () => {
          const target = byId(button.dataset.copy);
          clearTimeout(timer);
          try {
            await navigator.clipboard.writeText(target.textContent);
            caption.textContent = '已复制';
          } catch {
            if (target.closest('details')) target.closest('details').open = true;
            const range = document.createRange();
            range.selectNodeContents(target);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            caption.textContent = '请手动复制';
          }
          timer = setTimeout(() => { caption.textContent = label; }, 1800);
        });
      });

      byId('reset-btn').addEventListener('click', () => {
        form.reset();
        inputs.forEach((input) => fieldError(input, ''));
        displayResult(null);
      });

      lookupButton.addEventListener('click', () => submitForm(true));
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        submitForm(false);
      });

      async function submitForm(querying) {
        if (submit.disabled) return;
        status.textContent = '';
        const fields = querying ? [form.elements.code] : inputs;
        const invalid = fields.filter((input) => !input.disabled && !validate(input));
        if (invalid.length) {
          invalid[0].focus();
          return;
        }
        const payload = querying ? { code: form.elements.code.value } : Object.fromEntries(new FormData(form));
        submit.disabled = true;
        lookupButton.disabled = true;
        modes.disabled = true;
        inputs.forEach((input) => { input.readOnly = true; });
        const label = querying ? lookupButton : byId('submit-label');
        const originalLabel = label.textContent;
        label.textContent = querying ? '正在查询…' : '正在激活…';
        try {
          const response = await fetch(querying ? '/api/lookup' : form.action, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const data = await response.json().catch(() => null);
          if (response.ok && data?.ok) {
            displayResult(data, querying);
          } else {
            const input = inputs.find((el) => el.name === data?.field);
            if (input && data.error) {
              fieldError(input, data.error);
              input.focus();
            } else {
              status.textContent = querying ? '暂时无法查询，请稍后重试。' : '暂时无法激活，请稍后重试。如果仍未成功，请联系客服。';
            }
          }
        } catch {
          status.textContent = '网络连接中断，请检查网络后重试。';
        } finally {
          inputs.forEach((input) => { input.readOnly = false; });
          submit.disabled = false;
          lookupButton.disabled = false;
          modes.disabled = false;
          label.textContent = originalLabel;
        }
      }
    })();
  </script>
</body>
</html>`;
}
