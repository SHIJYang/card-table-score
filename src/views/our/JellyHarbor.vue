<template>
  <div class="jelly-harbor">
  <div id="stage">
    <canvas id="gpu"></canvas>
    <header class="masthead">
      <div class="eyebrow">材质研究</div>
      <h1>果冻港湾<span class="dot">。</span></h1>
      <p class="sub">一块会晃动的港口，正在呼吸。</p>
    </header>
    <div class="pill"><i></i><span id="pillText">实时渲染 · 运行中</span></div>
    <aside class="panel" id="panel">
      <div class="panel-top">
        <span class="panel-kicker">港口控制台</span>
        <button aria-label="展开或收起控制面板" class="panel-toggle" id="panelToggle">▾</button>
      </div>
      <div class="panel-body">
        <div class="action-row">
          <button class="btn primary" id="btnDepart">提前离港</button>
          <button class="btn ghost" id="btnHorn">鸣笛<kbd>空格</kbd></button>
        </div>
        <button class="btn wide" id="btnFeed">投喂鱼群</button>
        <div class="stats">
          <div><b id="statMoved">0</b><span>已搬运箱</span></div>
          <div><b id="statTrips">0</b><span>已完成航次</span></div>
          <div><b id="statFeeds">0</b><span>投喂次数</span></div>
        </div>
        <div class="status-line"><span id="statusText">岸桥就位</span><span id="statusPct"></span></div>
        <div class="status-bar"><i id="statusBar"></i></div>
        <div class="activity" id="activity"></div>
        <div class="section">
          <div class="section-title">口味</div>
          <div class="swatches" id="swatches"></div>
        </div>
        <div class="section sliders">
          <label>硬度 <output id="valStiff">0.62</output><input id="sldStiff" max="1" min="0.2" step="0.01" type="range" value="0.62"></label>
          <label>波浪阻尼 <output id="valDamp">0.992</output><input id="sldDamp" max="0.999" min="0.96" step="0.001" type="range" value="0.992"></label>
          <label>潮位 <output id="valTide">0 cm</output><input id="sldTide" max="10" min="-10" step="1" type="range" value="0"></label>
        </div>
        <div class="btn-grid">
          <button class="btn small" id="btnReset">重置</button>
          <button class="btn small" id="btnPause">暂停</button>
          <button class="btn small" id="btnSound">开启声音</button>
          <button class="btn small" id="btnView">重置视角</button>
        </div>
      </div>
    </aside>
    <footer class="hint">
      <span><b>拖动水面</b> 造浪</span><i>·</i><span><b>拖动方块侧面</b> 倾斜</span><i>·</i><span><b>拖拽救生圈</b> 抛入港池</span><br>
      <span><b>空白处 / 右键拖动</b> 环绕</span><i>·</i><span><b>滚轮 / 双指</b> 缩放</span><i>·</i><span><b>空格</b> 鸣笛</span>
    </footer>
  </div>
  <div class="loader" id="loader">
    <div class="loader-inner">
      <p>正在凝固果冻…</p>
      <div class="loader-bar"><i></i></div>
    </div>
  </div>
  <div class="fallback" id="fallback">
    <div class="fallback-card">
      <div class="eyebrow">材质研究 · 降级</div>
      <h2>这块果冻需要 WebGPU</h2>
      <p>当前浏览器没有提供可用的 WebGPU 适配器，所以 3D 港湾暂时无法凝固。页面其余部分仍可正常阅读。</p>
      <ul>
        <li>建议使用 Chrome / Edge 113 或更新版本</li>
        <li>在设置中开启“使用图形加速”后重启浏览器</li>
        <li>若在虚拟机或远程桌面中，请尝试本机浏览器</li>
        <li>控制台会保留一条中文诊断信息：<code>WebGPU 不可用</code></li>
      </ul>
    </div>
  </div>
  </div>
</template>

<script setup>
/* 果冻港湾 · 材质研究：WebGPU 实时模拟，挂载即启动，离开页面自动停帧 */
import { onMounted, onUnmounted } from 'vue'
import { mountJellyHarbor } from './jelly/engine.js'

let unmount = null

onMounted(() => {
  unmount = mountJellyHarbor()
})

onUnmounted(() => {
  if (unmount) {
    unmount()
    unmount = null
  }
})
</script>

<style>
.jelly-harbor{ --paper:#f2e8d9; --paper-hi:#fcf6eb; --ink:#2d2721; --ink-soft:#574c3f; --muted:#8d7e6b; --line:rgba(76,58,40,.14); --line-strong:rgba(76,58,40,.24); --accent:#b0522d; --green:#6f8f5f; --serif:"Iowan Old Style","Palatino Linotype","Songti SC","Noto Serif SC",Georgia,serif; --sans:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif; }
  .jelly-harbor *{ box-sizing:border-box }
  .jelly-harbor{ height:calc(100vh - 55px);width:100%;margin:0;overflow:hidden;background:var(--paper); }
  .jelly-harbor{ font-family:var(--sans);color:var(--ink);position:relative; -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility; background: radial-gradient(120% 92% at 48% 4%, #fdf8ee 0%, #f5ecdd 44%, #e8dac5 100%); user-select:none; }
  .jelly-harbor::before{ content:"";position:absolute;inset:0;pointer-events:none;z-index:1;opacity:.05; background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.86' numOctaves='3' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/></filter><rect width='180' height='180' filter='url(%23n)'/></svg>"); background-size:180px 180px; mix-blend-mode:multiply; }
  .jelly-harbor::after{ content:"";position:absolute;inset:0;pointer-events:none;z-index:2; box-shadow:inset 0 0 160px rgba(120,92,58,.14), inset 0 0 40px rgba(255,255,255,.25); }
  #stage{ position:absolute;inset:0;z-index:0 }
  #gpu{ position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:grab }
  #gpu.over-water{ cursor:crosshair }
  #gpu.over-side{ cursor:ew-resize }
  #gpu.dragging{ cursor:grabbing }
  .jelly-harbor .masthead{ position:absolute;left:46px;top:38px;z-index:6;pointer-events:none;max-width:520px }
  .jelly-harbor .eyebrow{ display:flex;align-items:center;gap:12px; font-size:10px;letter-spacing:.44em;color:var(--muted);text-transform:uppercase; font-weight:600; }
  .jelly-harbor .eyebrow::before{ content:"";width:34px;height:1px;background:var(--line-strong) }
  .jelly-harbor h1{ font-family:var(--serif);font-style:italic;font-weight:500; font-size:clamp(42px,5.6vw,76px);line-height:1.02;letter-spacing:-.035em; margin:14px 0 0 -2px;color:#2b251f; text-shadow:0 1px 0 rgba(255,255,255,.5); }
  .jelly-harbor h1 .dot{ color:var(--accent) }
  .jelly-harbor .sub{ margin:12px 0 0;font-size:11.5px;letter-spacing:.16em;color:#94836e; font-family:var(--serif);font-style:italic; }
  .jelly-harbor .pill{ position:absolute;right:34px;top:34px;z-index:7; display:flex;align-items:center;gap:8px; padding:9px 15px 9px 12px;border-radius:999px; background:rgba(255,252,246,.55);border:1px solid rgba(255,255,255,.75); box-shadow:0 8px 26px rgba(92,70,44,.10), inset 0 1px 0 rgba(255,255,255,.7); backdrop-filter:blur(16px) saturate(1.2);-webkit-backdrop-filter:blur(16px) saturate(1.2); font-size:11px;letter-spacing:.1em;color:#5d5245; }
  .jelly-harbor .pill i{ width:6px;height:6px;border-radius:50%;background:var(--green);box-shadow:0 0 0 3px rgba(111,143,95,.14);animation:pulse 2.6s ease-in-out infinite }
  @keyframes pulse{ 0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.82)} }
  .jelly-harbor .panel{ position:absolute;z-index:8;right:30px;top:92px;width:314px; background:linear-gradient(180deg,rgba(255,252,246,.72),rgba(252,246,237,.58)); border:1px solid rgba(255,255,255,.8); border-radius:20px; box-shadow:0 28px 70px rgba(86,62,36,.14),0 2px 6px rgba(86,62,36,.05), inset 0 1px 0 rgba(255,255,255,.8); backdrop-filter:blur(24px) saturate(1.25);-webkit-backdrop-filter:blur(24px) saturate(1.25); overflow:hidden; max-height:calc(100% - 150px); display:flex;flex-direction:column; }
  .jelly-harbor .panel-top{ display:flex;align-items:center;justify-content:space-between; padding:14px 18px 11px;border-bottom:1px solid var(--line);flex:0 0 auto; }
  .jelly-harbor .panel-kicker{ font-size:9.5px;letter-spacing:.32em;color:var(--muted);font-weight:600 }
  .jelly-harbor .panel-toggle{ display:none;appearance:none;border:0;background:transparent;color:var(--muted); font-size:18px;line-height:1;padding:2px 6px;cursor:pointer; }
  .jelly-harbor .panel-body{ padding:14px 18px 16px;overflow-y:auto;scrollbar-width:none;flex:1 1 auto;min-height:0 }
  .jelly-harbor .panel-body::-webkit-scrollbar{ display:none }
  .jelly-harbor .action-row{ display:grid;grid-template-columns:1.45fr 1fr;gap:8px }
  .jelly-harbor .btn{ appearance:none;border:1px solid var(--line-strong);border-radius:11px; background:rgba(255,255,255,.5);color:var(--ink); font-family:var(--sans);font-size:12px;letter-spacing:.04em; padding:10px 12px;cursor:pointer;transition:background .18s,border-color .18s,transform .12s,opacity .18s; white-space:nowrap; }
  .jelly-harbor .btn:hover{ background:rgba(255,255,255,.85);border-color:rgba(76,58,40,.34) }
  .jelly-harbor .btn:active{ transform:translateY(1px) }
  .jelly-harbor .btn.primary{ background:#302a23;border-color:#302a23;color:#f9f2e6;box-shadow:0 6px 16px rgba(48,42,35,.18) }
  .jelly-harbor .btn.primary:hover{ background:#40372d }
  .jelly-harbor .btn.ghost{ background:rgba(255,255,255,.35) }
  .jelly-harbor .btn.wide{ display:block;width:100%;margin-top:8px;text-align:center }
  .jelly-harbor .btn:disabled{ opacity:.36;cursor:not-allowed;transform:none;box-shadow:none }
  .jelly-harbor .btn kbd{ font-family:var(--sans);font-size:9px;color:var(--muted);border:1px solid var(--line); border-radius:4px;padding:1px 4px;margin-left:5px;background:rgba(255,255,255,.5) }
  .jelly-harbor .stats{ display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:16px 0 12px;padding:12px 0 13px;border-top:1px solid var(--line);border-bottom:1px solid var(--line) }
  .jelly-harbor .stats div{ text-align:center;border-right:1px solid var(--line) }
  .jelly-harbor .stats div:last-child{ border-right:0 }
  .jelly-harbor .stats b{ display:block;font-family:var(--serif);font-weight:500;font-size:23px;line-height:1;letter-spacing:-.02em;color:#332c25 }
  .jelly-harbor .stats span{ display:block;margin-top:6px;font-size:9px;letter-spacing:.12em;color:var(--muted) }
  .jelly-harbor .status-line{ display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:12px;color:var(--ink-soft);letter-spacing:.03em }
  .jelly-harbor .status-line #statusText{ font-weight:600;color:#3a322a }
  .jelly-harbor .status-line #statusPct{ font-family:var(--serif);font-style:italic;font-size:12px;color:var(--accent) }
  .jelly-harbor .status-bar{ height:2px;background:rgba(76,58,40,.1);border-radius:2px;margin:9px 0 13px;overflow:hidden }
  .jelly-harbor .status-bar i{ display:block;height:100%;width:0%;background:linear-gradient(90deg,#b0522d,#d08a5e);border-radius:2px;transition:width .4s }
  .jelly-harbor .activity{ display:flex;flex-direction:column;gap:0;margin-bottom:14px }
  .jelly-harbor .act{ display:grid;grid-template-columns:10px 1fr auto;align-items:center;gap:7px;padding:4px 0;font-size:10.5px;color:#6b5d4d;border-bottom:1px dotted rgba(76,58,40,.1) }
  .jelly-harbor .act:last-child{ border-bottom:0 }
  .jelly-harbor .act i{ width:5px;height:5px;border-radius:50%;background:#b9a891 }
  .jelly-harbor .act i.on{ background:var(--green);box-shadow:0 0 0 2.5px rgba(111,143,95,.12);animation:pulse 2.2s infinite }
  .jelly-harbor .act i.warm{ background:var(--accent);box-shadow:0 0 0 2.5px rgba(176,82,45,.12) }
  .jelly-harbor .act b{ font-weight:500;color:#40372d;font-size:10.5px;letter-spacing:.02em }
  .jelly-harbor .act em{ font-style:normal;font-family:var(--serif);font-size:10.5px;color:#8b7b66;letter-spacing:.02em }
  .jelly-harbor .section{ padding-top:12px;margin-top:2px;border-top:1px solid var(--line) }
  .jelly-harbor .section-title{ font-size:9px;letter-spacing:.3em;color:var(--muted);font-weight:600;margin-bottom:9px }
  .jelly-harbor .swatches{ display:flex;gap:8px }
  .jelly-harbor .swatch{ flex:1;display:flex;align-items:center;gap:7px;padding:6px 7px;border-radius:9px; border:1px solid transparent;background:transparent;cursor:pointer; font-size:10px;color:#6d5f4f;font-family:var(--sans);letter-spacing:.02em; }
  .jelly-harbor .swatch i{ width:17px;height:17px;border-radius:50%;box-shadow:inset 0 0 0 1px rgba(0,0,0,.06),0 1px 3px rgba(0,0,0,.12);flex:0 0 auto }
  .jelly-harbor .swatch:hover{ background:rgba(255,255,255,.4) }
  .jelly-harbor .swatch.sel{ border-color:var(--line-strong);background:rgba(255,255,255,.55) }
  .jelly-harbor .sliders{ margin-top:12px }
  .jelly-harbor .sliders label{ display:grid;grid-template-columns:1fr auto;align-items:center;font-size:10px;color:#6d5f4f;letter-spacing:.08em;margin-bottom:3px }
  .jelly-harbor .sliders output{ font-family:var(--serif);font-style:italic;font-size:10.5px;color:#8b7b66 }
  .jelly-harbor .sliders input[type=range]{ grid-column:1/-1;width:100%;height:18px;margin:0 0 7px;background:transparent; -webkit-appearance:none;appearance:none;cursor:pointer; }
  .jelly-harbor .sliders input[type=range]::-webkit-slider-runnable-track{ height:2px;background:rgba(76,58,40,.16);border-radius:2px }
  .jelly-harbor .sliders input[type=range]::-webkit-slider-thumb{ -webkit-appearance:none;width:11px;height:11px;border-radius:50%;background:#3a322a; margin-top:-4.5px;box-shadow:0 1px 3px rgba(0,0,0,.25),0 0 0 3px rgba(255,255,255,.55); }
  .jelly-harbor .sliders input[type=range]::-moz-range-track{ height:2px;background:rgba(76,58,40,.16);border-radius:2px }
  .jelly-harbor .sliders input[type=range]::-moz-range-thumb{ width:11px;height:11px;border:0;border-radius:50%;background:#3a322a;box-shadow:0 0 0 3px rgba(255,255,255,.55) }
  .jelly-harbor .btn-grid{ display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:12px;padding-top:13px;border-top:1px solid var(--line) }
  .jelly-harbor .btn.small{ font-size:10px;padding:7px 4px;border-radius:8px;letter-spacing:.02em }
  .jelly-harbor .hint{ position:absolute;left:46px;bottom:26px;z-index:6;max-width:560px; font-size:10px;letter-spacing:.06em;color:#8b7b67;line-height:1.9;pointer-events:none; }
  .jelly-harbor .hint span{ white-space:nowrap }
  .jelly-harbor .hint b{ font-weight:600;color:#6c5c49 }
  .jelly-harbor .hint i{ font-style:normal;color:#b8a894;padding:0 7px }
  .jelly-harbor .loader{ position:absolute;inset:0;z-index:30;display:flex;align-items:center;justify-content:center; background:radial-gradient(90% 80% at 50% 45%,#fbf5e9 0%,#eee0cc 100%); transition:opacity .7s ease, visibility .7s; }
  .jelly-harbor .loader.gone{ opacity:0;visibility:hidden }
  .jelly-harbor .loader-inner{ text-align:center }
  .jelly-harbor .loader-inner p{ font-family:var(--serif);font-style:italic;font-size:16px;letter-spacing:.08em;color:#6f604e;margin:0 0 16px }
  .jelly-harbor .loader-bar{ width:132px;height:2px;background:rgba(76,58,40,.12);margin:0 auto;overflow:hidden;border-radius:2px }
  .jelly-harbor .loader-bar i{ display:block;width:40%;height:100%;background:#8f7a5f;animation:slide 1.3s ease-in-out infinite }
  @keyframes slide{ 0%{transform:translateX(-100%)}100%{transform:translateX(350%)} }
  .jelly-harbor .fallback{ position:absolute;inset:0;z-index:40;display:none;align-items:center;justify-content:center; padding:24px;background:radial-gradient(90% 80% at 50% 40%,#fbf5e9,#e9dbc6); }
  .jelly-harbor .fallback.show{ display:flex }
  .jelly-harbor .fallback-card{ max-width:430px;background:rgba(255,252,246,.7);border:1px solid rgba(255,255,255,.8); border-radius:22px;padding:32px 34px;box-shadow:0 30px 80px rgba(86,62,36,.16); backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px); }
  .jelly-harbor .fallback-card .eyebrow{ margin-bottom:14px }
  .jelly-harbor .fallback-card h2{ font-family:var(--serif);font-style:italic;font-weight:500;font-size:30px;margin:0 0 12px;letter-spacing:-.02em }
  .jelly-harbor .fallback-card p{ font-size:12.5px;line-height:1.85;color:#6a5b49;margin:0 0 14px }
  .jelly-harbor .fallback-card ul{ margin:0;padding:0 0 0 16px;font-size:11.5px;line-height:1.9;color:#7c6c58 }
  .jelly-harbor .fallback-card code{ font-size:10.5px;background:rgba(76,58,40,.07);padding:1px 5px;border-radius:4px }
  @media (max-width: 980px){
.jelly-harbor .masthead{ left:24px;top:22px;max-width:60vw }
  .jelly-harbor h1{ font-size:clamp(34px,7vw,52px) }
  .jelly-harbor .sub{ display:none }
  .jelly-harbor .pill{ right:16px;top:18px;font-size:10px;padding:7px 12px 7px 10px }
  .jelly-harbor .panel{ left:10px;right:10px;top:auto;bottom:calc(8px + env(safe-area-inset-bottom)); width:auto;max-height:66vh;border-radius:20px; transform:translateY(calc(100% - 52px)); transition:transform .38s cubic-bezier(.2,.8,.2,1); }
  .jelly-harbor .panel.open{ transform:translateY(0) }
  .jelly-harbor .panel-toggle{ display:block }
  .jelly-harbor .panel-body{ padding-bottom:22px }
  .jelly-harbor .hint{ display:none }
  .jelly-harbor .stats{ margin-top:12px }
  }
  @media (max-width: 520px){
.jelly-harbor .masthead{ left:18px;top:16px }
  .jelly-harbor h1{ font-size:38px }
  .jelly-harbor .eyebrow{ font-size:8.5px;letter-spacing:.36em }
  .jelly-harbor .pill span{ display:none }
  .jelly-harbor .pill{ padding:8px 9px;top:14px;right:12px }
  .jelly-harbor .pill::after{ content:"实时渲染";font-size:9.5px;letter-spacing:.08em;margin-left:1px }
  }
  @media (prefers-reduced-motion: reduce){
.jelly-harbor .act i.on, .jelly-harbor .loader-bar i, .jelly-harbor .pill i{ animation:none }
  .jelly-harbor .panel{ transition:none }
  }
</style>
