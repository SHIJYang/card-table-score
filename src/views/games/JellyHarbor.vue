<template>
  <div class="jelly-harbor">
    <div id="stage">
      <canvas id="gpu"></canvas>
      <header class="masthead">
        <div class="eyebrow">材质研究</div>
        <h1>果冻港湾<span class="dot">。</span></h1>
        <p class="sub">月牙堤 · 海域渲染：FFT 级联、CDLOD、近岸涌浪与水下光照。</p>
      </header>
      <div class="pill"><i></i><span>{{ statusText }}</span></div>
      <aside class="panel" :class="{ open: panelOpen }">
        <div class="panel-top">
          <span class="panel-kicker">海域控制台</span>
          <button aria-label="展开或收起控制面板" class="panel-toggle" @click="panelOpen = !panelOpen">▾</button>
        </div>
        <div class="panel-body">
          <div class="section-title">视角</div>
          <div class="btn-grid four">
            <button v-for="(v, k) in views" :key="k" class="btn small" :class="{ primary: view === k }" @click="setView(k)">{{ v.name }}</button>
          </div>

          <div class="section">
            <div class="section-title">天气</div>
            <div class="btn-grid four">
              <button v-for="(w, k) in weathers" :key="k" class="btn small" :class="{ primary: tune.weather === k }" @click="tune.weather = k">{{ w.name }}</button>
            </div>
          </div>

          <div class="section sliders">
            <div class="section-title">海况</div>
            <label v-for="s in seaSliders" :key="s.key">
              {{ s.label }} <output>{{ fmt(s) }}</output>
              <input v-model.number="tune[s.key]" :max="s.max" :min="s.min" :step="s.step" type="range">
            </label>
          </div>

          <div class="section sliders">
            <div class="section-title">太阳与船</div>
            <label v-for="s in sunSliders" :key="s.key">
              {{ s.label }} <output>{{ fmt(s) }}</output>
              <input v-model.number="tune[s.key]" :max="s.max" :min="s.min" :step="s.step" type="range">
            </label>
          </div>

          <div class="section">
            <div class="section-title">海底</div>
            <div class="btn-grid three">
              <button v-for="(n, i) in seabeds" :key="i" class="btn small" :class="{ primary: tune.seabed === i }" @click="tune.seabed = i">{{ n }}</button>
            </div>
          </div>

          <div class="section">
            <div class="section-title">调试视图</div>
            <select v-model.number="tune.debugView" class="select">
              <option v-for="(n, i) in debugViews" :key="i" :value="i">{{ n }}</option>
            </select>
          </div>

          <div class="section">
            <div class="section-title">开关</div>
            <div class="btn-grid four">
              <button class="btn small" :class="{ primary: !tune.paused }" @click="tune.paused = !tune.paused">{{ tune.paused ? '继续' : '暂停' }}</button>
              <button class="btn small" :class="{ primary: tune.ssr }" @click="tune.ssr = tune.ssr ? 0 : 1">SSR</button>
              <button class="btn small" :class="{ primary: tune.reflection }" @click="tune.reflection = tune.reflection ? 0 : 1">反射</button>
              <button class="btn small" :class="{ primary: tune.sss }" @click="tune.sss = tune.sss ? 0 : 1">SSS</button>
            </div>
          </div>

          <div class="stats">
            <div><b>{{ stats.fps }}</b><span>帧率</span></div>
            <div><b>{{ stats.nodes }}</b><span>水面节点</span></div>
            <div><b>{{ stats.size[0] }}×{{ stats.size[1] }}</b><span>内部分辨率</span></div>
          </div>
          <div v-if="errors.length" class="errors">
            <div v-for="(e, i) in errors" :key="i">{{ e }}</div>
          </div>
        </div>
      </aside>
      <footer class="hint">
        <span><b>拖动</b> 环绕</span><i>·</i><span><b>滚轮</b> 缩放</span><i>·</i><span><b>面板</b> 调风速、choppiness、天气与调试视图</span>
      </footer>
    </div>
    <div class="loader" :class="{ gone: ready }">
      <div class="loader-inner">
        <p>正在生成海域…</p>
        <div class="loader-bar"><i></i></div>
      </div>
    </div>
    <div class="fallback" :class="{ show: !!error }">
      <div class="fallback-card">
        <div class="eyebrow">材质研究 · 降级</div>
        <h2>这片海需要 WebGPU</h2>
        <p>{{ error }}</p>
        <ul>
          <li>建议使用 Chrome / Edge 113 或更新版本</li>
          <li>在设置中开启“使用图形加速”后重启浏览器</li>
          <li>若在虚拟机或远程桌面中，请尝试本机浏览器</li>
        </ul>
      </div>
    </div>
  </div>
</template>

<script setup>
/* 果冻港湾 · 海域渲染：挂载即启动，离开页面自动停帧 */
import { onMounted, onUnmounted, reactive, ref } from 'vue'
import { CFG, TUNE, DEBUG_VIEWS } from './sea/config.js'
import { SeaEngine } from './sea/engine.js'

const tune = reactive(TUNE)
const views = CFG.views
const weathers = CFG.weather
const debugViews = DEBUG_VIEWS
const seabeds = ['黄沙', '黑', '白']
const view = ref('beach')
const panelOpen = ref(false)
const ready = ref(false)
const error = ref('')
const statusText = ref('实时渲染 · 启动中')
const stats = reactive({ fps: 0, nodes: 0, size: [0, 0] })
const errors = ref([])

const seaSliders = [
  { key: 'windSpeed', label: '风速 m/s', min: 2, max: 20, step: 0.5, digits: 1 },
  { key: 'choppiness', label: 'choppiness', min: 0, max: 2, step: 0.05, digits: 2 },
  { key: 'foamCoverage', label: '泡沫覆盖', min: 0, max: 2, step: 0.05, digits: 2 },
  { key: 'amplitude', label: '涌浪振幅 m', min: 0.1, max: 0.6, step: 0.01, digits: 2 },
  { key: 'period', label: '涌浪周期 s', min: 6, max: 12, step: 0.5, digits: 1 },
  { key: 'curl', label: '卷曲度', min: 0, max: 1, step: 0.05, digits: 2 },
  { key: 'runup', label: '跑高', min: 0, max: 2, step: 0.05, digits: 2 },
]
const sunSliders = [
  { key: 'sunElevation', label: '太阳高度 °', min: 2, max: 80, step: 1, digits: 0 },
  { key: 'sunAzimuth', label: '太阳方位 °', min: 0, max: 360, step: 1, digits: 0 },
  { key: 'boatSpeed', label: '船速 m/s', min: 0, max: 10, step: 0.5, digits: 1 },
]
const fmt = (s) => Number(tune[s.key]).toFixed(s.digits)

let engine = null
let timer = null

function setView(k) {
  view.value = k
  engine?.setView(k)
}

onMounted(async () => {
  const canvas = document.getElementById('gpu')
  const res = await SeaEngine.create(canvas)
  if (res.error) {
    console.error('[sea] init', res.error, res.stack || '')
    error.value = res.error
    statusText.value = 'WebGPU 不可用'
    return
  }
  engine = res
  window.__sea = engine
  engine.start()
  ready.value = true
  statusText.value = '实时渲染 · 运行中'
  timer = setInterval(() => {
    stats.fps = engine.stats.fps
    stats.nodes = engine.stats.nodes
    stats.size = [...engine.stats.size]
    errors.value = engine.errors.slice(-4)
  }, 500)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
  engine?.dispose()
  engine = null
})
</script>

<style>
.jelly-harbor{ --paper:#f2e8d9; --paper-hi:#fcf6eb; --ink:#2d2721; --ink-soft:#574c3f; --muted:#8d7e6b; --line:rgba(76,58,40,.14); --line-strong:rgba(76,58,40,.24); --accent:#b0522d; --green:#6f8f5f; --serif:"Iowan Old Style","Palatino Linotype","Songti SC","Noto Serif SC",Georgia,serif; --sans:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif; }
.jelly-harbor *{ box-sizing:border-box }
.jelly-harbor{ height:calc(100vh - 55px);width:100%;margin:0;overflow:hidden;background:var(--paper); font-family:var(--sans);color:var(--ink);position:relative; -webkit-font-smoothing:antialiased; background: radial-gradient(120% 92% at 48% 4%, #fdf8ee 0%, #f5ecdd 44%, #e8dac5 100%); user-select:none; }
#stage{ position:absolute;inset:0;z-index:0 }
#gpu{ position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:grab }
.jelly-harbor .masthead{ position:absolute;left:46px;top:38px;z-index:6;pointer-events:none;max-width:520px }
.jelly-harbor .eyebrow{ display:flex;align-items:center;gap:12px; font-size:10px;letter-spacing:.44em;color:var(--muted);text-transform:uppercase; font-weight:600; }
.jelly-harbor .eyebrow::before{ content:"";width:34px;height:1px;background:var(--line-strong) }
.jelly-harbor h1{ font-family:var(--serif);font-style:italic;font-weight:500; font-size:clamp(42px,5.6vw,76px);line-height:1.02;letter-spacing:-.035em; margin:14px 0 0 -2px;color:#2b251f; text-shadow:0 1px 0 rgba(255,255,255,.5); }
.jelly-harbor h1 .dot{ color:var(--accent) }
.jelly-harbor .sub{ margin:12px 0 0;font-size:11.5px;letter-spacing:.16em;color:#94836e; font-family:var(--serif);font-style:italic; text-shadow:0 1px 0 rgba(255,255,255,.4); }
.jelly-harbor .pill{ position:absolute;right:34px;top:34px;z-index:7; display:flex;align-items:center;gap:8px; padding:9px 15px 9px 12px;border-radius:999px; background:rgba(255,252,246,.55);border:1px solid rgba(255,255,255,.75); box-shadow:0 8px 26px rgba(92,70,44,.10), inset 0 1px 0 rgba(255,255,255,.7); backdrop-filter:blur(16px) saturate(1.2);-webkit-backdrop-filter:blur(16px) saturate(1.2); font-size:11px;letter-spacing:.1em;color:#5d5245; }
.jelly-harbor .pill i{ width:6px;height:6px;border-radius:50%;background:var(--green);box-shadow:0 0 0 3px rgba(111,143,95,.14);animation:pulse 2.6s ease-in-out infinite }
@keyframes pulse{ 0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.82)} }
.jelly-harbor .panel{ position:absolute;z-index:8;right:30px;top:92px;width:314px; background:linear-gradient(180deg,rgba(255,252,246,.72),rgba(252,246,237,.58)); border:1px solid rgba(255,255,255,.8); border-radius:20px; box-shadow:0 28px 70px rgba(86,62,36,.14),0 2px 6px rgba(86,62,36,.05), inset 0 1px 0 rgba(255,255,255,.8); backdrop-filter:blur(24px) saturate(1.25);-webkit-backdrop-filter:blur(24px) saturate(1.25); overflow:hidden; max-height:calc(100% - 150px); display:flex;flex-direction:column; }
.jelly-harbor .panel-top{ display:flex;align-items:center;justify-content:space-between; padding:14px 18px 11px;border-bottom:1px solid var(--line);flex:0 0 auto; }
.jelly-harbor .panel-kicker{ font-size:9.5px;letter-spacing:.32em;color:var(--muted);font-weight:600 }
.jelly-harbor .panel-toggle{ display:none;appearance:none;border:0;background:transparent;color:var(--muted); font-size:18px;line-height:1;padding:2px 6px;cursor:pointer; }
.jelly-harbor .panel-body{ padding:14px 18px 16px;overflow-y:auto;scrollbar-width:thin;flex:1 1 auto;min-height:0 }
.jelly-harbor .btn{ appearance:none;border:1px solid var(--line-strong);border-radius:11px; background:rgba(255,255,255,.5);color:var(--ink); font-family:var(--sans);font-size:12px;letter-spacing:.04em; padding:10px 12px;cursor:pointer;transition:background .18s,border-color .18s,transform .12s,opacity .18s; white-space:nowrap; }
.jelly-harbor .btn:hover{ background:rgba(255,255,255,.85);border-color:rgba(76,58,40,.34) }
.jelly-harbor .btn:active{ transform:translateY(1px) }
.jelly-harbor .btn.primary{ background:#302a23;border-color:#302a23;color:#f9f2e6;box-shadow:0 6px 16px rgba(48,42,35,.18) }
.jelly-harbor .stats{ display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:16px 0 4px;padding:12px 0 13px;border-top:1px solid var(--line);border-bottom:1px solid var(--line) }
.jelly-harbor .stats div{ text-align:center;border-right:1px solid var(--line) }
.jelly-harbor .stats div:last-child{ border-right:0 }
.jelly-harbor .stats b{ display:block;font-family:var(--serif);font-weight:500;font-size:19px;line-height:1;letter-spacing:-.02em;color:#332c25 }
.jelly-harbor .stats span{ display:block;margin-top:6px;font-size:9px;letter-spacing:.12em;color:var(--muted) }
.jelly-harbor .section{ padding-top:12px;margin-top:12px;border-top:1px solid var(--line) }
.jelly-harbor .section-title{ font-size:9px;letter-spacing:.3em;color:var(--muted);font-weight:600;margin-bottom:9px }
.jelly-harbor .sliders label{ display:grid;grid-template-columns:1fr auto;align-items:center;font-size:10px;color:#6d5f4f;letter-spacing:.08em;margin-bottom:3px }
.jelly-harbor .sliders output{ font-family:var(--serif);font-style:italic;font-size:10.5px;color:#8b7b66 }
.jelly-harbor .sliders input[type=range]{ grid-column:1/-1;width:100%;height:18px;margin:0 0 7px;background:transparent; -webkit-appearance:none;appearance:none;cursor:pointer; }
.jelly-harbor .sliders input[type=range]::-webkit-slider-runnable-track{ height:2px;background:rgba(76,58,40,.16);border-radius:2px }
.jelly-harbor .sliders input[type=range]::-webkit-slider-thumb{ -webkit-appearance:none;width:11px;height:11px;border-radius:50%;background:#3a322a; margin-top:-4.5px;box-shadow:0 1px 3px rgba(0,0,0,.25),0 0 0 3px rgba(255,255,255,.55); }
.jelly-harbor .sliders input[type=range]::-moz-range-track{ height:2px;background:rgba(76,58,40,.16);border-radius:2px }
.jelly-harbor .sliders input[type=range]::-moz-range-thumb{ width:11px;height:11px;border:0;border-radius:50%;background:#3a322a;box-shadow:0 0 0 3px rgba(255,255,255,.55) }
.jelly-harbor .btn-grid{ display:grid;gap:6px }
.jelly-harbor .btn-grid.four{ grid-template-columns:repeat(4,1fr) }
.jelly-harbor .btn-grid.three{ grid-template-columns:repeat(3,1fr) }
.jelly-harbor .btn.small{ font-size:10px;padding:7px 4px;border-radius:8px;letter-spacing:.02em }
.jelly-harbor .select{ width:100%;padding:7px 8px;border-radius:8px;border:1px solid var(--line-strong);background:rgba(255,255,255,.6);font-family:var(--sans);font-size:11px;color:var(--ink) }
.jelly-harbor .errors{ margin-top:10px;font-size:10px;line-height:1.6;color:#a23b22;word-break:break-all }
.jelly-harbor .hint{ position:absolute;left:46px;bottom:26px;z-index:6;max-width:560px; font-size:10px;letter-spacing:.06em;color:#f4ecdf;line-height:1.9;pointer-events:none; text-shadow:0 1px 2px rgba(0,0,0,.45); }
.jelly-harbor .hint span{ white-space:nowrap }
.jelly-harbor .hint b{ font-weight:600;color:#fff }
.jelly-harbor .hint i{ font-style:normal;color:#d8cdbd;padding:0 7px }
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
@media (max-width: 980px){
  .jelly-harbor .masthead{ left:24px;top:22px;max-width:60vw }
  .jelly-harbor h1{ font-size:clamp(34px,7vw,52px) }
  .jelly-harbor .sub{ display:none }
  .jelly-harbor .pill{ right:16px;top:18px;font-size:10px;padding:7px 12px 7px 10px }
  .jelly-harbor .panel{ left:10px;right:10px;top:auto;bottom:calc(8px + env(safe-area-inset-bottom)); width:auto;max-height:66vh;border-radius:20px; transform:translateY(calc(100% - 52px)); transition:transform .38s cubic-bezier(.2,.8,.2,1); }
  .jelly-harbor .panel.open{ transform:translateY(0) }
  .jelly-harbor .panel-toggle{ display:block }
  .jelly-harbor .hint{ display:none }
}
@media (prefers-reduced-motion: reduce){
  .jelly-harbor .loader-bar i, .jelly-harbor .pill i{ animation:none }
  .jelly-harbor .panel{ transition:none }
}
</style>
