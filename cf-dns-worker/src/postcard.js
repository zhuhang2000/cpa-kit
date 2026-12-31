// Inline artwork keeps the activation page self-contained.
export const kitMark = `<path d="m2 21 18 9.4L38 21v6q0 2-2 3l-14 7.5q-2 1-4 0L4 30q-2-1-2-3Z" fill="#205655"/>
  <path d="M2 21 20 30.4V38q-1 0-2-.5L4 30q-2-1-2-3Z" fill="#347d79"/>
  <path d="M2 11h36v5q0 1.6-2 2.7l-14 7.5q-2 1.1-4 0L4 18.7Q2 17.6 2 16Z" fill="#cc421a"/>
  <path d="M2 11 20 20v6.75q-1 0-2-.55L4 18.7Q2 17.6 2 16Z" fill="#f15a22"/>
  <path d="M3.2 9.1 18 1.5q2-1 4 0l14.8 7.6q2.5 1.4 0 2.8L22 19.5q-2 1-4 0L3.2 11.9q-2.5-1.4 0-2.8Z" fill="#ff8439"/>
  <path d="m12.5 10.5 7.5-3.9 7.5 3.9-7.5 3.9Z" fill="#fff9e7"/>`;

export const circuit = `<svg class="circuit" viewBox="0 0 460 460" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
  <path d="M0 75h50l36-36h161l38-39M0 95h57l37-37h53M0 115h66l37-37h20M162 0l-20 20H80L45 55H0"/>
  <path d="M0 298l49-49v-88l31-31h33M0 326l69-69v-88l20-20h6M0 240l29-29v-58l-29-29"/>
  <path d="M202 59h122l26-26h67l33-33M88 323v-56l26-26v-39l34-34M0 406l52-52h76l96-96"/>
  <g fill="currentColor" stroke="none">
    <circle cx="147" cy="58" r="4"/><circle cx="123" cy="78" r="4"/>
    <circle cx="95" cy="149" r="4"/><circle cx="88" cy="323" r="4"/>
  </g>
  <circle cx="119" cy="130" r="6"/><circle cx="196" cy="59" r="6"/>
</svg>`;

export const postcard = `<svg viewBox="0 0 720 456" xmlns="http://www.w3.org/2000/svg" role="img"
  aria-label="连接示意图。Codex、Claude Code 和 DeepSeek Harness 通过服务器安全连接，CPA Management 展示账号的剩余额度、请求次数、成功率和各个 API Key 的用量与费用。图中数据为示例。">
  <defs>
    <linearGradient id="paper" x1="0" y1="0" x2=".1" y2="1">
      <stop stop-color="#e6f5ef"/><stop offset=".75" stop-color="#eff8f2"/><stop offset="1" stop-color="#fffaef"/>
    </linearGradient>
    <radialGradient id="peach" cx=".12" cy=".5" r=".68">
      <stop stop-color="#ffe5c9"/><stop offset="1" stop-color="#ffedda" stop-opacity="0"/>
    </radialGradient>
    <pattern id="dots" width="12" height="12" patternUnits="userSpaceOnUse">
      <circle cx="6" cy="6" r="1.15" fill="#558f87" opacity=".29"/>
    </pattern>
    <linearGradient id="fade" x2="0" y2="1">
      <stop stop-color="#fffaef" stop-opacity="0"/><stop offset="1" stop-color="#fffaef"/>
    </linearGradient>
    <linearGradient id="teal" x2="1" y2=".3">
      <stop stop-color="#255c59"/><stop offset="1" stop-color="#113f41"/>
    </linearGradient>
    <linearGradient id="blue" x1=".2" x2=".65" y2="1">
      <stop stop-color="#99e6ff"/><stop offset=".58" stop-color="#3e9cfc"/><stop offset="1" stop-color="#3460db"/>
    </linearGradient>
    <linearGradient id="case" x2="0" y2="1">
      <stop stop-color="#fffcef"/><stop offset="1" stop-color="#e4c89b"/>
    </linearGradient>
    <radialGradient id="online">
      <stop stop-color="#a4ffbe"/><stop offset=".44" stop-color="#52f595" stop-opacity=".44"/>
      <stop offset="1" stop-color="#61ffb9" stop-opacity="0"/>
    </radialGradient>
    <filter id="shadow" x="-.18" y="-.2" width="1.4" height="1.55" color-interpolation-filters="sRGB">
      <feDropShadow dx="2" dy="6" stdDeviation="5" flood-color="#123735" flood-opacity=".19"/>
    </filter>
    <g id="controls">
      <circle r="4" fill="#ff7464"/><circle cx="12" r="4" fill="#ffc151"/><circle cx="24" r="4" fill="#4dca80"/>
    </g>
    <g id="tick">
      <circle r="8" fill="#328d6b"/>
      <path d="m-3.6 0 2.5 2.6 4.7-5" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
    </g>
    <path id="to-server" d="M166 284v30q0 35 35 35h159" fill="none"/>
    <path id="from-server" d="M360 349h128q35 0 35-35v-30" fill="none"/>
    <g id="enabled">
      <rect width="22" height="12" rx="6" fill="#399573"/>
      <circle cx="16" cy="6" r="4.5" fill="#fffdf1"/>
    </g>
  </defs>

  <rect width="720" height="456" fill="url(#paper)"/>
  <rect width="720" height="456" fill="url(#peach)"/>
  <rect width="720" height="456" fill="url(#dots)"/>
  <rect y="380" width="720" height="76" fill="url(#fade)"/>

  <!-- Two paths meet at the lock and share a server. -->
  <g stroke-linecap="round">
    <g stroke-width="22" stroke="#0a4742" opacity=".1" transform="translate(1 3)">
      <use href="#to-server"/><use href="#from-server"/>
    </g>
    <g stroke-width="18">
      <use href="#to-server" stroke="#ae4b23"/><use href="#from-server" stroke="#155655"/>
    </g>
    <g stroke-width="14">
      <use href="#to-server" stroke="#f16a29"/><use href="#from-server" stroke="#27897f"/>
    </g>
    <g stroke-width="6">
      <use href="#to-server" stroke="#ff9e55"/><use href="#from-server" stroke="#5ccabe"/>
    </g>
    <g class="flow" stroke-width="4.5" stroke-dasharray="12 12 2 58" stroke="#fff9cd">
      <use href="#to-server"/><use href="#from-server"/>
    </g>
    <g fill="none" stroke-width="1.8" stroke-linejoin="round">
      <path d="M147 314q0 54 54 54h94m-6-5 6 5-6 5" stroke="#e0804e"/>
      <path d="M425 368h63q50 0 54-46m-6 6 6-6 4 7" stroke="#368f86"/>
    </g>
  </g>
  <!-- The tilted rear windows leave the names and main controls visible. -->
  <g transform="translate(63 26) rotate(2.9 129 77) scale(1.1)">
    <rect width="235" height="145" rx="13" fill="#f6f9ff" stroke="#547591" stroke-width="1.8" filter="url(#shadow)"/>
    <use href="#controls" transform="translate(12 17) scale(.84)"/>
    <path transform="translate(46 3.5) scale(1.12)" fill="#4D6BFE" d="M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z"/>
    <text x="78" y="23" textLength="145" lengthAdjust="spacingAndGlyphs" font-size="16.4" font-weight="680" fill="#1e3553">DeepSeek Harness</text>
    <path fill="#e3ebff" d="M1 33h78v111H13q-12 0-12-12Z"/>
    <path d="M1 33h233M79 33v106" stroke="#cbd7ef" stroke-width="1.2"/>
    <g fill="none" stroke-width="1.7" stroke="#4964a5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M18 41h-7v12h12v-6m-8 2 1-3 7-7 2 2-7 7Z"/>
      <path d="M90 40h5v5h-5Zm8 0h5v5h-5Zm-8 8h5v5h-5Zm8 0h5v5h-5Z"/>
      <path d="M151 41h6l2 2h7v9h-15Z"/>
    </g>
    <g font-size="13.5" fill="#284279" font-weight="550">
      <text x="31" y="51.5">新会话</text><text x="110" y="51.5">插件</text><text x="172" y="51.5">工作区</text>
    </g>
    <path d="M218 80v36" stroke="#d0dbef" stroke-width="4" stroke-linecap="round"/>
  </g>
  <g transform="translate(41 97) rotate(.6 134 75) scale(1.11)">
    <rect width="242" height="152" rx="13" fill="#fff9ed" stroke="#aa6a49" stroke-width="1.8" filter="url(#shadow)"/>
    <use href="#controls" transform="translate(12 17) scale(.88)"/>
    <path transform="translate(62 18)" stroke="#d56b45" stroke-width="3.2" stroke-linecap="round"
      d="M-11 2 11-2M-10-4 10 4M-7-9 7 9M-1-11 1 11M5-10-5 10M9-7-9 7"/>
    <text x="81" y="24.4" font-size="19" textLength="119" lengthAdjust="spacingAndGlyphs" font-family="Georgia, serif" font-weight="600" fill="#382e26">Claude Code</text>
    <path d="M215 13h16v11h-16zm6 0v11" fill="none" stroke="#796f64" stroke-width="1.6" stroke-linejoin="round"/>
    <rect x="11" y="36" width="220" height="25" rx="8" fill="#eee9de"/>
    <rect x="145" y="37.5" width="84.5" height="22" rx="6" fill="#fffcf6" stroke="#d3cabc"/>
    <g font-size="12.8" fill="#685f56" font-weight="500">
      <text x="34" y="53.5">对话</text><text x="97" y="53.5">协作</text><text x="185" y="53.5" fill="#362d26" font-weight="650">编程</text>
    </g>
    <g stroke-linecap="round" stroke-linejoin="round" fill="none" stroke="#786f62" stroke-width="1.5">
      <path d="M17 48a6 5.3 0 1 1 3 4.6l-3 1 .9-3Z"/>
      <path d="M80 43h9v9h-9Zm-3 3v9h9"/>
      <path d="m165 45-4 4 4 4m10-8 4 4-4 4m-4-9-3 10" stroke="#be5736" stroke-width="1.9"/>
    </g>
    <path d="M228 75v26" stroke="#dbd2bc" stroke-width="4" stroke-linecap="round"/>
  </g>
  <!-- Codex at rest, with an empty composer. -->
  <g transform="translate(19 175) rotate(-1.9 143 70)">
    <rect width="286" height="140" rx="14" fill="#1d2228" stroke="#152229" stroke-width="2" filter="url(#shadow)"/>
    <path fill="#2a3037" d="M1 14q0-13 13-13h30v138H14q-13 0-13-13Z"/>
    <path d="M44 1v138" stroke="#41464d"/>
    <use href="#controls" transform="translate(11 16) scale(.92)"/>
    <g fill="none" stroke="#c5ccd1" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
      <path d="M22 40h-8v15h15v-7m-10 2 1-4 8-8 3 3-8 8Z"/>
      <circle cx="20" cy="80" r="6"/><path d="m24 84 6 6"/>
      <path d="M13 109h7l3 3h8v11H13Z"/>
      <rect x="56" y="10" width="17" height="13" rx="2"/><path d="M62 10v13"/>
      <path d="m92 12-5 5 5 5m12-10 5 5-5 5" opacity=".58"/>
      <path d="m238 13 4 4-4 4m8 0h5"/>
      <rect x="259" y="10" width="16" height="13" rx="2"/><path d="M269 10v13"/>
    </g>
    <g transform="translate(102 40) scale(1.5)">
      <path d="M6 22a6 6 0 0 1-3-11C3 5 8 1 13 1c5 0 9 3 10 8 7 3 6 13-1 13Z" fill="url(#blue)"/>
      <path d="m7 9 4 4-4 4m7 0h6" fill="none" stroke="#f2fdff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    </g>
    <text x="152" y="67" font-size="25.5" font-weight="650" fill="#f9fafb">Codex</text>
    <rect x="58" y="89" width="214" height="39" rx="15" fill="#2e343b" stroke="#505861" stroke-width="1.4"/>
    <circle cx="253" cy="108.5" r="12" fill="#e6eaed"/>
    <g stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <path d="M71 109h13m-6.5-6.5v13m139-8v3q0 6 7 6t7-6v-3m-7 9v3" stroke="#c9ced4"/>
      <rect x="221" y="100" width="6" height="12" rx="3" stroke="#c9ced4"/>
      <path d="M253 114v-11m-5 5 5-5 5 5" stroke="#222731"/>
    </g>
  </g>
  <!-- Account and API Key figures are illustrative. -->
  <g transform="translate(344 26)" fill="#203937" style="font-variant-numeric: tabular-nums">
    <rect width="356" height="286" rx="14" fill="#fff9eb" stroke="#214a49" stroke-width="2.3" filter="url(#shadow)"/>
    <path fill="url(#teal)" d="M0 44V14Q0 0 14 0h328q14 0 14 14v30Z"/>
    <g stroke="#e7f9f3" stroke-width="2" stroke-linecap="round" fill="#245756">
      <path d="M16 14h23m-23 8h23m-23 8h23"/>
      <circle cx="31" cy="14" r="3.3"/><circle cx="23" cy="22" r="3.3"/><circle cx="32" cy="30" r="3.3"/>
    </g>
    <text x="50" y="30" font-size="22" font-weight="650" fill="white">CPA Management</text>
    <circle cx="330" cy="22" r="21" fill="url(#online)"/>
    <circle cx="330" cy="22" r="9" fill="none" stroke="#67db9f" stroke-width="1.4"/>
    <circle cx="330" cy="22" r="6.3" fill="#85ffbe"/>
    <g fill="#fffdf5" stroke="#c9c5b4" stroke-width="1.4">
      <rect x="12" y="56" width="332" height="76" rx="8"/>
      <rect x="12" y="144" width="122" height="130" rx="8"/>
      <rect x="144" y="144" width="200" height="130" rx="8"/>
    </g>
    <path d="M12.5 64q0-7.5 7.5-7.5h80v25H12.5Z" fill="#d9eeff" stroke="#b4d6f4" stroke-width="1.1"/>
    <path d="m21 64 5 5-5 5m9 0h6" stroke="#1c5ea8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
    <text x="42" y="74.5" font-size="16" font-weight="650" fill="#1c5ea8">Codex</text>
    <path d="M100 56.5h95v18q0 7-7 7h-88Z" stroke="#d3cdbb" fill="#f7f3e6"/>
    <text x="112" y="74.5" font-size="15" font-weight="600">Pro 100</text>
    <path d="m176 67.5 4 4 4-4" fill="none" stroke="#526963" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <rect x="277" y="63" width="58" height="22" rx="6" fill="#d8f1e2"/>
    <text x="306" y="79" text-anchor="middle" font-size="14.5" font-weight="620" fill="#217053">使用中</text>
    <text x="23" y="105" font-weight="600" font-size="15.5">本周剩余额度</text>
    <text x="333" y="105" text-anchor="end" fill="#227259" font-size="18" font-weight="700">70%</text>
    <rect x="23" y="113" width="310" height="9" rx="4.5" fill="#e1dfd2"/>
    <rect x="23" y="113" width="217" height="9" rx="4.5" fill="#3eac81"/>

    <g font-weight="650" font-size="16">
      <text x="23" y="164">账号请求情况</text>
      <text x="155" y="164">API Key 使用情况</text>
    </g>
    <path d="M12 172h122m10 0h200" stroke="#c9c5b4" stroke-width="1.3"/>
    <use href="#tick" x="31" y="193"/>
    <text x="45" y="200" font-size="22" font-weight="700" fill="#216e54">97.1%</text>
    <text x="23" y="221" font-size="14.5" font-weight="550">请求成功率</text>
    <path d="M25 232v10m8-10v10m8-10v10m8-10v10m8-10v10m8-10v10m8-10v10m8-10v10m8-10v10m8-10v10m8-10v10m8-10v10" stroke="#51ad83" stroke-width="5" stroke-linecap="round"/>
    <path d="M121 232v10" stroke="#dedccb" stroke-width="5" stroke-linecap="round"/>
    <path d="M12 254h122" stroke="#ded8c8"/>
    <text x="73" y="269" text-anchor="middle" font-weight="600" font-size="14.3">14,250 次请求</text>

    <path d="M144 194h200m-200 20h200m-200 20h200m-200 20h200" stroke="#ded8c8"/>
    <g class="key-usage" font-size="14" font-weight="550">
      <g transform="translate(153 0)">
        <text y="188" fill="#546359">密钥</text>
        <text y="209">sk-a8•••</text>
        <text y="229">sk-b9•••</text>
        <text y="249">sk-c3•••</text>
        <text y="269" font-weight="700" fill="#226756">合计</text>
      </g>
      <g class="key-counts" transform="translate(259 0)" text-anchor="end">
        <text y="188" fill="#546359">请求数</text>
        <text y="209">7,620</text>
        <text y="229">4,210</text>
        <text y="249">2,420</text>
        <text y="269" font-weight="700" fill="#226756">14,250</text>
      </g>
      <g class="key-costs" transform="translate(307 0)" text-anchor="end">
        <text y="188" fill="#546359">费用</text>
        <text y="209">$160</text>
        <text y="229">$95</text>
        <text y="249">$45</text>
        <text y="269" font-weight="700" fill="#226756">$300</text>
      </g>
      <g class="key-switches">
        <use href="#enabled" x="314" y="198"/><use href="#enabled" x="314" y="218"/><use href="#enabled" x="314" y="238"/>
      </g>
    </g>
  </g>
  <!-- Single rack unit and lock. -->
  <g transform="translate(60 46)">
    <ellipse cx="300" cy="385" rx="115" ry="8" fill="#24574e" opacity=".12"/>
    <g stroke="#264946" stroke-width="2" stroke-linejoin="round">
      <rect x="209" y="377" width="24" height="10" rx="3" fill="#546963"/>
      <rect x="367" y="377" width="24" height="10" rx="3" fill="#546963"/>
      <path d="m198 356 17-15q3-3 8-3h154q5 0 8 3l17 15Z" fill="#ffefd2"/>
      <rect x="195" y="353" width="210" height="30" rx="7" fill="url(#case)"/>
      <rect x="202" y="359" width="196" height="17" rx="4" fill="url(#teal)"/>
    </g>
    <path stroke="#b8a37e" stroke-width="2" d="m224 343-6 6m12-6-6 6m12-6-6 6m12-6-6 6m140-6 6 6m-12-6 6 6m-12-6 6 6m-12-6 6 6"/>
    <circle cx="216" cy="367.5" r="4" fill="#7de7ac"/>
    <circle cx="229" cy="367.5" r="4" fill="#ffb95d"/>
    <path d="M249 363v9m6-9v9m6-9v9m6-9v9m6-9v9m6-9v9m6-9v9m6-9v9m6-9v9m6-9v9m6-9v9m6-9v9m6-9v9m6-9v9m6-9v9m6-9v9m6-9v9m6-9v9" stroke="#86aaa2" stroke-width="2.6" stroke-linecap="round"/>
    <rect x="366" y="364" width="22" height="7" rx="3.5" fill="#0b3336"/>
    <path d="M371 367.5h12" stroke="#89edbb" stroke-width="3" stroke-linecap="round"/>
    <ellipse cx="300" cy="345" rx="19" ry="4" fill="#b7a789"/>
    <path d="M300 324v20" stroke="#135150" stroke-width="17"/>
    <path d="M300 324v20" stroke="#4eaea1" stroke-width="12"/>
    <path d="M297 326v18" stroke="#a6e5cf" stroke-width="3"/>
    <circle cx="300" cy="303" r="39" fill="#ffe4a2" opacity=".46"/>
    <circle cx="300" cy="303" r="33.5" fill="#fff4cf" stroke="#d48c42" stroke-width="1.6"/>
    <circle cx="300" cy="303" r="29" fill="#fffdf1" stroke="#f0bf6d" stroke-width="1.7"/>
    <path d="M300 280q8 6 19 7v13q0 16-19 25-19-9-19-25v-13q11-1 19-7Z" fill="#27796c" stroke="#174d4b" stroke-width="2" stroke-linejoin="round"/>
    <path d="M300 282v41q18-9 18-23v-12q-9-1-18-6Z" fill="#1c615a"/>
    <path d="M294 300v-4a6 6 0 0 1 12 0v4" stroke="#fff8da" stroke-width="3.2" fill="none"/>
    <rect x="290" y="298" width="20" height="14" rx="3.5" fill="#fff8da"/>
    <circle cx="300" cy="304" r="2.4" fill="#205c55"/>
    <path d="M300 305v4" stroke="#205c55" stroke-width="2.4"/>
  </g>
</svg>`;
