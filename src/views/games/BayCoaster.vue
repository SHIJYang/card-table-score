<template>
  <div class="bay-coaster" :class="{ 'panel-open': panelOpen }">
    <div id="stage">
      <canvas id="gpu"></canvas>
      <header class="masthead">
        <div class="eyebrow">{{ BRAND.kicker }}</div>
        <h1>月牙湾过山车<span class="dot">。</span></h1>
        <p class="sub">{{ BRAND.slogan }}</p>
      </header>
      <div class="pill"><i></i><span>{{ statusText }}</span></div>

      <!-- 骑行仪表 -->
      <div class="hud">
        <div class="hud-main">
          <b>{{ hud.kmh.toFixed(0) }}</b><span>km/h</span>
        </div>
        <div class="hud-cells">
          <div><b>{{ hud.height.toFixed(1) }}</b><span>高度 m</span></div>
          <div><b>{{ hud.g.toFixed(1) }}</b><span>过载 g</span></div>
          <div><b>{{ phaseLabel }}</b><span>{{ stateLabel }}<template v-if="hud.lift"> · 提升中</template></span></div>
        </div>
      </div>

      <aside class="panel" :class="{ open: panelOpen }">
        <div class="panel-top">
          <span class="panel-kicker">过山车控制台</span>
          <button aria-label="展开或收起控制面板" class="panel-toggle" @click="panelOpen = !panelOpen">▾</button>
        </div>
        <div class="panel-body">
          <div class="touch-tip touch-only">单指拖动环绕 · 双指捏合缩放</div>
          <div class="section-title">体验</div>
          <div class="btn-grid two">
            <button class="btn small primary" @click="launch">发车</button>
            <button class="btn small" @click="resetRide">重来</button>
          </div>
          <div class="section">
            <div class="section-title">机位</div>
            <div class="btn-grid three">
              <button v-for="m in camModes" :key="m.key" class="btn small" :class="{ primary: camMode === m.key }" @click="setCam(m.key)">{{ m.name }}</button>
            </div>
            <div class="btn-grid five" style="margin-top:6px">
              <button v-for="v in orbitViews" :key="v.key" class="btn small" :class="{ primary: view === v.key }" @click="setView(v.key)">{{ v.name }}</button>
            </div>
          </div>

          <div class="section">
            <div class="section-title">皮肤配色</div>
            <div class="btn-grid three">
              <button v-for="(t, k) in THEMES" :key="k" class="btn small" :class="{ primary: themeKey === k }" @click="setTheme(k)">
                <i class="swatch" :style="{ background: t.accent }"></i>{{ t.name }}
              </button>
            </div>
          </div>

          <div class="section sliders">
            <div class="section-title">海况与光照</div>
            <label v-for="s in seaSliders" :key="s.key">
              {{ s.label }} <output>{{ fmt(s) }}</output>
              <input v-model.number="tune[s.key]" :max="s.max" :min="s.min" :step="s.step" type="range">
            </label>
          </div>

          <div class="section">
            <div class="section-title">天气</div>
            <div class="btn-grid four">
              <button v-for="(w, k) in weathers" :key="k" class="btn small" :class="{ primary: tune.weather === k }" @click="tune.weather = k">{{ w.name }}</button>
            </div>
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
            <div><b>{{ stats.trees }}</b><span>树木</span></div>
            <div><b>{{ stats.size[0] }}×{{ stats.size[1] }}</b><span>内部分辨率</span></div>
          </div>
          <div v-if="errors.length" class="errors">
            <div v-for="(e, i) in errors" :key="i">{{ e }}</div>
          </div>
        </div>
      </aside>
      <footer class="hint">
        <span class="desktop-only"><b>拖动</b> 环绕</span><i class="desktop-only">·</i><span class="desktop-only"><b>滚轮</b> 缩放</span><i class="desktop-only">·</i><span class="touch-only"><b>单指</b> 环绕</span><i class="touch-only">·</i><span class="touch-only"><b>双指</b> 缩放</span><i class="desktop-only">·</i><span><b>发车</b> 从高台俯冲入海，水下穿行后冲回天空</span>
      </footer>

      <!-- 手机端快捷操作（不展开控制台也能发车 / 切机位 / 重来） -->
      <div class="quick" aria-label="快捷操作">
        <button class="qbtn primary" @click="launch"><span class="q-ico">▶</span>发车</button>
        <button class="qbtn" @click="cycleCam"><span class="q-ico">◉</span>{{ currentCamName }}</button>
        <button class="qbtn" @click="resetRide"><span class="q-ico">↺</span>重来</button>
      </div>
    </div>
    <div class="loader" :class="{ gone: ready }">
      <div class="loader-inner">
        <p>正在铺设轨道与树林…</p>
        <div class="loader-bar"><i></i></div>
      </div>
    </div>
    <div class="fallback" :class="{ show: !!error }">
      <div class="fallback-card">
        <div class="eyebrow">月牙湾 · 降级</div>
        <h2>这条过山车需要 WebGPU</h2>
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
/* 月牙湾过山车：海湾渲染引擎 + 过山车世界（轨道 / 车厢 / 树木 / 入海水花），挂载即启动 */
import { onMounted, onUnmounted, reactive, ref, computed } from 'vue'
import { CFG, TUNE } from './sea/config.js'
import { SeaEngine } from './sea/engine.js'
import { THEMES, BRAND, LEVELS } from './coaster3d/layout.js'

const tune = reactive(TUNE)
const weathers = CFG.weather
const view = ref('bay')
const camMode = ref('orbit')
const themeKey = ref('coral')
const panelOpen = ref(false)
const ready = ref(false)
const error = ref('')
const statusText = ref('实时渲染 · 启动中')
const stats = reactive({ fps: 0, trees: 0, size: [0, 0] })
const errors = ref([])
const hud = reactive({ kmh: 0, height: 0, g: 1, lift: false, state: 'hold', phase: 'station', progress: 0 })

const camModes = [
  { key: 'orbit', name: '全景' },
  { key: 'chase', name: '跟随' },
  { key: 'pov', name: '第一视角' },
]
const orbitViews = [
  { key: 'bay', name: '海湾' },
  { key: 'beach', name: '海滩' },
  { key: 'station', name: '站台' },
  { key: 'trench', name: '水下段' },
  { key: 'aerial', name: '高空' },
]
const seaSliders = [
  { key: 'windSpeed', label: '风速 m/s', min: 2, max: 20, step: 0.5, digits: 1 },
  { key: 'amplitude', label: '涌浪振幅 m', min: 0.1, max: 0.6, step: 0.01, digits: 2 },
  { key: 'choppiness', label: 'choppiness', min: 0, max: 2, step: 0.05, digits: 2 },
  { key: 'foamCoverage', label: '泡沫覆盖', min: 0, max: 2, step: 0.05, digits: 2 },
  { key: 'sunElevation', label: '太阳高度 °', min: 2, max: 80, step: 1, digits: 0 },
]
const fmt = (s) => Number(tune[s.key]).toFixed(s.digits)

const PHASE = { station: '站台', descent: '长下坡', valley: '谷底驼峰', shore: '海岸入水', underwater: '水下穿行', climb: '出水爬升', return: '高架返程' }
const phaseLabel = computed(() => PHASE[hud.phase] || hud.phase)
const stateLabel = computed(() => (hud.state === 'hold' ? '待发' : '滑行中'))
const currentCamName = computed(() => camModes.find((m) => m.key === camMode.value)?.name ?? '全景')
function cycleCam() {
  const i = camModes.findIndex((m) => m.key === camMode.value)
  setCam(camModes[(i + 1) % camModes.length].key)
}

let engine = null
let timer = null
let hudTimer = null

function setView(k) {
  view.value = k
  camMode.value = 'orbit'
  if (engine?.coaster) engine.coaster.camMode = 'orbit'
  engine?.setView(k)
}
function setCam(mode) {
  camMode.value = mode
  if (engine?.coaster) engine.coaster.camMode = mode
}
function setTheme(k) {
  themeKey.value = k
  engine?.coaster?.setTheme(k)
}
function launch() { engine?.coaster?.launch() }
function resetRide() { engine?.coaster?.reset() }

onMounted(async () => {
  const canvas = document.getElementById('gpu')
  const res = await SeaEngine.create(canvas, { coaster: true, levelKey: LEVELS.crescent ? 'crescent' : undefined, themeKey: 'coral' })
  if (res.error) {
    console.error('[baycoaster] init', res.error, res.stack || '')
    error.value = res.error
    statusText.value = 'WebGPU 不可用'
    return
  }
  engine = res
  window.__sea = engine
  window.__coaster = engine.coaster
  engine.setView('bay')
  engine.start()
  ready.value = true
  statusText.value = '实时渲染 · 运行中'
  stats.trees = engine.coaster?.stats.trees ?? 0
  timer = setInterval(() => {
    stats.fps = engine.stats.fps
    stats.size = [...engine.stats.size]
    errors.value = engine.errors.slice(-4)
  }, 500)
  hudTimer = setInterval(() => {
    const tm = engine.coaster?.telemetry()
    if (!tm) return
    hud.kmh = tm.kmh; hud.height = tm.y; hud.g = tm.g; hud.lift = tm.lift; hud.state = tm.state; hud.phase = tm.phase
  }, 100)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
  if (hudTimer) clearInterval(hudTimer)
  engine?.dispose()
  engine = null
})
</script>

<style>
.bay-coaster{ --paper:#f2e8d9; --ink:#2d2721; --muted:#8d7e6b; --line:rgba(76,58,40,.14); --line-strong:rgba(76,58,40,.24); --accent:#b0522d; --green:#6f8f5f; --serif:"Iowan Old Style","Palatino Linotype","Songti SC","Noto Serif SC",Georgia,serif; --sans:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif; }
.bay-coaster *{ box-sizing:border-box }
.bay-coaster{ height:calc(100vh - 55px);height:calc(100dvh - 55px);width:100%;margin:0;overflow:hidden;background:var(--paper);font-family:var(--sans);color:var(--ink);position:relative;-webkit-font-smoothing:antialiased;background:radial-gradient(120% 92% at 48% 4%, #fdf8ee 0%, #f5ecdd 44%, #e8dac5 100%);user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent;overscroll-behavior:none }
.bay-coaster #stage{ position:absolute;inset:0;z-index:0 }
.bay-coaster #gpu{ position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:grab }
.bay-coaster .masthead{ position:absolute;left:calc(46px + env(safe-area-inset-left));top:calc(34px + env(safe-area-inset-top));z-index:6;pointer-events:none;max-width:560px }
.bay-coaster .eyebrow{ display:flex;align-items:center;gap:12px;font-size:10px;letter-spacing:.44em;color:var(--muted);text-transform:uppercase;font-weight:600 }
.bay-coaster .eyebrow::before{ content:"";width:34px;height:1px;background:var(--line-strong) }
.bay-coaster h1{ font-family:var(--serif);font-style:italic;font-weight:500;font-size:clamp(36px,4.8vw,64px);line-height:1.02;letter-spacing:-.035em;margin:12px 0 0 -2px;color:#2b251f;text-shadow:0 1px 0 rgba(255,255,255,.55) }
.bay-coaster h1 .dot{ color:var(--accent) }
.bay-coaster .sub{ margin:10px 0 0;font-size:11.5px;letter-spacing:.14em;color:#8f7f6b;font-family:var(--serif);font-style:italic;text-shadow:0 1px 0 rgba(255,255,255,.4) }
.bay-coaster .pill{ position:absolute;right:calc(34px + env(safe-area-inset-right));top:calc(34px + env(safe-area-inset-top));z-index:7;display:flex;align-items:center;gap:8px;padding:9px 15px 9px 12px;border-radius:999px;background:rgba(255,252,246,.55);border:1px solid rgba(255,255,255,.75);box-shadow:0 8px 26px rgba(92,70,44,.10), inset 0 1px 0 rgba(255,255,255,.7);backdrop-filter:blur(16px) saturate(1.2);-webkit-backdrop-filter:blur(16px) saturate(1.2);font-size:11px;letter-spacing:.1em;color:#5d5245;max-width:72vw }
.bay-coaster .pill span{ white-space:nowrap;overflow:hidden;text-overflow:ellipsis }
.bay-coaster .pill i{ width:6px;height:6px;border-radius:50%;background:var(--green);box-shadow:0 0 0 3px rgba(111,143,95,.14);animation:pulse 2.6s ease-in-out infinite }
@keyframes pulse{ 0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.82)} }
/* 骑行仪表 */
.bay-coaster .hud{ position:absolute;left:calc(46px + env(safe-area-inset-left));bottom:calc(70px + env(safe-area-inset-bottom));z-index:6;display:flex;align-items:flex-end;gap:16px;padding:14px 18px 13px;border-radius:18px;background:linear-gradient(180deg,rgba(255,252,246,.66),rgba(252,246,237,.5));border:1px solid rgba(255,255,255,.8);box-shadow:0 20px 50px rgba(86,62,36,.14);backdrop-filter:blur(20px) saturate(1.2);-webkit-backdrop-filter:blur(20px) saturate(1.2);pointer-events:none }
.bay-coaster .hud-main{ display:flex;align-items:baseline;gap:6px;padding-right:16px;border-right:1px solid var(--line) }
.bay-coaster .hud-main b{ font-family:var(--serif);font-weight:500;font-size:46px;line-height:.9;letter-spacing:-.03em;color:#2f2922;min-width:2.1ch;text-align:right }
.bay-coaster .hud-main span{ font-size:10px;letter-spacing:.16em;color:var(--muted) }
.bay-coaster .hud-cells{ display:flex;gap:18px }
.bay-coaster .hud-cells b{ display:block;font-family:var(--serif);font-weight:500;font-size:19px;line-height:1;color:#332c25;white-space:nowrap }
.bay-coaster .hud-cells span{ display:block;margin-top:6px;font-size:9px;letter-spacing:.12em;color:var(--muted);white-space:nowrap }
.bay-coaster .panel{ position:absolute;z-index:8;right:calc(30px + env(safe-area-inset-right));top:calc(92px + env(safe-area-inset-top));width:314px;background:linear-gradient(180deg,rgba(255,252,246,.72),rgba(252,246,237,.58));border:1px solid rgba(255,255,255,.8);border-radius:20px;box-shadow:0 28px 70px rgba(86,62,36,.14),0 2px 6px rgba(86,62,36,.05), inset 0 1px 0 rgba(255,255,255,.8);backdrop-filter:blur(24px) saturate(1.25);-webkit-backdrop-filter:blur(24px) saturate(1.25);overflow:hidden;max-height:calc(100% - 150px);display:flex;flex-direction:column }
.bay-coaster .panel-top{ display:flex;align-items:center;justify-content:space-between;padding:14px 18px 11px;border-bottom:1px solid var(--line);flex:0 0 auto }
.bay-coaster .panel-kicker{ font-size:9.5px;letter-spacing:.32em;color:var(--muted);font-weight:600 }
.bay-coaster .panel-toggle{ display:none;appearance:none;border:0;background:transparent;color:var(--muted);font-size:18px;line-height:1;padding:2px 6px;cursor:pointer }
.bay-coaster .panel-body{ padding:14px 18px 16px;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;scrollbar-width:thin;flex:1 1 auto;min-height:0 }
.bay-coaster .desktop-only{ display:inline }
.bay-coaster .touch-only{ display:none }
.bay-coaster .touch-tip{ display:none;margin:0 0 12px;padding:8px 10px;border-radius:10px;background:rgba(76,58,40,.06);font-size:10px;letter-spacing:.04em;color:#7b6c58;text-align:center }
@media (hover: none) and (pointer: coarse){
  .bay-coaster .desktop-only{ display:none }
  .bay-coaster .touch-only{ display:inline }
  .bay-coaster .touch-tip.touch-only{ display:block }
}
.bay-coaster .btn{ appearance:none;border:1px solid var(--line-strong);border-radius:11px;background:rgba(255,255,255,.5);color:var(--ink);font-family:var(--sans);font-size:12px;letter-spacing:.04em;padding:10px 12px;cursor:pointer;transition:background .18s,border-color .18s,transform .12s;white-space:nowrap }
.bay-coaster .btn:hover{ background:rgba(255,255,255,.85);border-color:rgba(76,58,40,.34) }
.bay-coaster .btn:active{ transform:translateY(1px) }
.bay-coaster .btn.primary{ background:#302a23;border-color:#302a23;color:#f9f2e6;box-shadow:0 6px 16px rgba(48,42,35,.18) }
.bay-coaster .swatch{ display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;vertical-align:1px;box-shadow:0 0 0 1px rgba(0,0,0,.12) inset }
.bay-coaster .stats{ display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:16px 0 4px;padding:12px 0 13px;border-top:1px solid var(--line);border-bottom:1px solid var(--line) }
.bay-coaster .stats div{ text-align:center;border-right:1px solid var(--line) }
.bay-coaster .stats div:last-child{ border-right:0 }
.bay-coaster .stats b{ display:block;font-family:var(--serif);font-weight:500;font-size:19px;line-height:1;letter-spacing:-.02em;color:#332c25 }
.bay-coaster .stats span{ display:block;margin-top:6px;font-size:9px;letter-spacing:.12em;color:var(--muted) }
.bay-coaster .section{ padding-top:12px;margin-top:12px;border-top:1px solid var(--line) }
.bay-coaster .section-title{ font-size:9px;letter-spacing:.3em;color:var(--muted);font-weight:600;margin-bottom:9px }
.bay-coaster .sliders label{ display:grid;grid-template-columns:1fr auto;align-items:center;font-size:10px;color:#6d5f4f;letter-spacing:.08em;margin-bottom:3px }
.bay-coaster .sliders output{ font-family:var(--serif);font-style:italic;font-size:10.5px;color:#8b7b66 }
.bay-coaster .sliders input[type=range]{ grid-column:1/-1;width:100%;height:18px;margin:0 0 7px;background:transparent;-webkit-appearance:none;appearance:none;cursor:pointer }
.bay-coaster .sliders input[type=range]::-webkit-slider-runnable-track{ height:2px;background:rgba(76,58,40,.16);border-radius:2px }
.bay-coaster .sliders input[type=range]::-webkit-slider-thumb{ -webkit-appearance:none;width:11px;height:11px;border-radius:50%;background:#3a322a;margin-top:-4.5px;box-shadow:0 1px 3px rgba(0,0,0,.25), 0 0 0 3px rgba(255,255,255,.55) }
.bay-coaster .btn-grid{ display:grid;gap:6px }
.bay-coaster .btn-grid.two{ grid-template-columns:repeat(2,1fr) }
.bay-coaster .btn-grid.three{ grid-template-columns:repeat(3,1fr) }
.bay-coaster .btn-grid.four{ grid-template-columns:repeat(4,1fr) }
.bay-coaster .btn-grid.five{ grid-template-columns:repeat(5,1fr) }
.bay-coaster .btn.small{ font-size:10px;padding:7px 4px;border-radius:8px;letter-spacing:.02em }
.bay-coaster .btn-grid.two .btn.small{ padding:10px 6px;font-size:11.5px }
.bay-coaster .errors{ margin-top:10px;font-size:10px;line-height:1.6;color:#a23b22;word-break:break-all }
.bay-coaster .hint{ position:absolute;left:calc(46px + env(safe-area-inset-left));bottom:calc(26px + env(safe-area-inset-bottom));z-index:6;max-width:620px;font-size:10px;letter-spacing:.06em;color:#f4ecdf;line-height:1.9;pointer-events:none;text-shadow:0 1px 2px rgba(0,0,0,.45) }
.bay-coaster .hint span{ white-space:nowrap }
.bay-coaster .hint b{ font-weight:600;color:#fff }
.bay-coaster .hint i{ font-style:normal;color:#d8cdbd;padding:0 7px }
.bay-coaster .loader{ position:absolute;inset:0;z-index:30;display:flex;align-items:center;justify-content:center;background:radial-gradient(90% 80% at 50% 45%,#fbf5e9 0%,#eee0cc 100%);transition:opacity .7s ease, visibility .7s }
.bay-coaster .loader.gone{ opacity:0;visibility:hidden }
.bay-coaster .loader-inner{ text-align:center }
.bay-coaster .loader-inner p{ font-family:var(--serif);font-style:italic;font-size:16px;letter-spacing:.08em;color:#6f604e;margin:0 0 16px }
.bay-coaster .loader-bar{ width:132px;height:2px;background:rgba(76,58,40,.12);margin:0 auto;overflow:hidden;border-radius:2px }
.bay-coaster .loader-bar i{ display:block;width:40%;height:100%;background:#8f7a5f;animation:slide 1.3s ease-in-out infinite }
@keyframes slide{ 0%{transform:translateX(-100%)}100%{transform:translateX(350%)} }
.bay-coaster .fallback{ position:absolute;inset:0;z-index:40;display:none;align-items:center;justify-content:center;padding:24px;background:radial-gradient(90% 80% at 50% 40%,#fbf5e9,#e9dbc6) }
.bay-coaster .fallback.show{ display:flex }
.bay-coaster .fallback-card{ max-width:430px;background:rgba(255,252,246,.7);border:1px solid rgba(255,255,255,.8);border-radius:22px;padding:32px 34px;box-shadow:0 30px 80px rgba(86,62,36,.16);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px) }
.bay-coaster .fallback-card .eyebrow{ margin-bottom:14px }
.bay-coaster .fallback-card h2{ font-family:var(--serif);font-style:italic;font-weight:500;font-size:30px;margin:0 0 12px;letter-spacing:-.02em }
.bay-coaster .fallback-card p{ font-size:12.5px;line-height:1.85;color:#6a5b49;margin:0 0 14px }
.bay-coaster .fallback-card ul{ margin:0;padding:0 0 0 16px;font-size:11.5px;line-height:1.9;color:#7c6c58 }
/* 手机端快捷操作条（默认隐藏，小屏 / 触屏设备显示） */
.bay-coaster .quick{ display:none;position:absolute;left:calc(12px + env(safe-area-inset-left));right:calc(12px + env(safe-area-inset-right));bottom:calc(72px + env(safe-area-inset-bottom));z-index:7;gap:8px;transition:opacity .2s,transform .2s }
.bay-coaster .qbtn{ flex:1;min-height:46px;display:inline-flex;align-items:center;justify-content:center;gap:6px;appearance:none;border:1px solid rgba(255,255,255,.8);border-radius:14px;background:linear-gradient(180deg,rgba(255,252,246,.78),rgba(252,246,237,.64));color:var(--ink);font-family:var(--sans);font-size:12px;font-weight:600;letter-spacing:.04em;box-shadow:0 10px 26px rgba(86,62,36,.14);backdrop-filter:blur(18px) saturate(1.2);-webkit-backdrop-filter:blur(18px) saturate(1.2);cursor:pointer;padding:0 8px;white-space:nowrap }
.bay-coaster .qbtn:active{ transform:scale(.97) }
.bay-coaster .qbtn.primary{ background:#302a23;border-color:#302a23;color:#f9f2e6 }
.bay-coaster .q-ico{ font-size:11px;line-height:1 }
.bay-coaster.panel-open .quick{ opacity:0;pointer-events:none;transform:translateY(8px) }

@media (max-width: 980px), (hover: none) and (pointer: coarse){
  .bay-coaster .quick{ display:flex }
  .bay-coaster .masthead{ left:calc(16px + env(safe-area-inset-left));top:calc(12px + env(safe-area-inset-top));max-width:62vw }
  .bay-coaster .eyebrow{ font-size:8.5px;letter-spacing:.3em;gap:8px }
  .bay-coaster .eyebrow::before{ width:20px }
  .bay-coaster h1{ font-size:clamp(24px,5.6vw,34px);margin-top:7px }
  .bay-coaster .sub{ display:none }
  .bay-coaster .pill{ right:calc(12px + env(safe-area-inset-right));top:calc(14px + env(safe-area-inset-top));font-size:9.5px;padding:7px 11px 7px 9px }
  .bay-coaster .hud{ left:calc(12px + env(safe-area-inset-left));right:auto;top:calc(74px + env(safe-area-inset-top));bottom:auto;padding:8px 12px;gap:10px;border-radius:14px;max-width:calc(100% - 24px - env(safe-area-inset-left) - env(safe-area-inset-right)) }
  .bay-coaster .hud-main{ gap:4px;padding-right:10px }
  .bay-coaster .hud-main b{ font-size:27px;min-width:1.9ch }
  .bay-coaster .hud-main span{ font-size:8px;letter-spacing:.1em }
  .bay-coaster .hud-cells{ gap:11px }
  .bay-coaster .hud-cells b{ font-size:14px }
  .bay-coaster .hud-cells span{ margin-top:4px;font-size:8px;letter-spacing:.06em }
  .bay-coaster .panel{ left:calc(8px + env(safe-area-inset-left));right:calc(8px + env(safe-area-inset-right));top:auto;bottom:calc(8px + env(safe-area-inset-bottom));width:auto;max-height:74dvh;border-radius:20px;transform:translateY(calc(100% - 54px));transition:transform .38s cubic-bezier(.2,.8,.2,1) }
  .bay-coaster .panel.open{ transform:translateY(0) }
  .bay-coaster .panel-top{ min-height:54px;padding:8px 12px 8px 18px }
  .bay-coaster .panel-toggle{ display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;font-size:20px;padding:0 }
  .bay-coaster .panel-body{ padding:12px 16px calc(16px + env(safe-area-inset-bottom)) }
  .bay-coaster .btn{ min-height:44px;padding:10px 8px;font-size:12.5px }
  .bay-coaster .btn.small{ font-size:11.5px;padding:8px 4px;min-height:44px }
  .bay-coaster .btn-grid.two .btn.small{ padding:10px 6px;font-size:13px }
  .bay-coaster .sliders label{ font-size:11px;margin-bottom:1px }
  .bay-coaster .sliders output{ font-size:11.5px }
  .bay-coaster .sliders input[type=range]{ height:34px;margin-bottom:5px }
  .bay-coaster .sliders input[type=range]::-webkit-slider-thumb{ width:20px;height:20px;margin-top:-9px }
  .bay-coaster .sliders input[type=range]::-moz-range-thumb{ width:18px;height:18px;border:0;border-radius:50%;background:#3a322a }
  .bay-coaster .hint{ display:none }
}
@media (max-height: 520px) and (max-width: 980px), (max-height: 520px) and (hover: none) and (pointer: coarse){
  .bay-coaster .masthead{ top:calc(6px + env(safe-area-inset-top)) }
  .bay-coaster .eyebrow{ display:none }
  .bay-coaster h1{ font-size:20px;margin-top:0 }
  .bay-coaster .pill{ top:calc(8px + env(safe-area-inset-top));padding:5px 10px 5px 8px }
  .bay-coaster .hud{ top:calc(40px + env(safe-area-inset-top));padding:6px 10px;gap:8px }
  .bay-coaster .hud-main b{ font-size:22px }
  .bay-coaster .hud-cells div:nth-child(3){ display:none }
  .bay-coaster .quick{ bottom:calc(64px + env(safe-area-inset-bottom)) }
  .bay-coaster .qbtn{ min-height:42px;font-size:11.5px }
  .bay-coaster .panel{ max-height:84dvh;transform:translateY(calc(100% - 48px)) }
  .bay-coaster .panel-top{ min-height:48px }
  .bay-coaster .panel-toggle{ height:40px }
}
@media (prefers-reduced-motion: reduce){
  .bay-coaster .loader-bar i, .bay-coaster .pill i{ animation:none }
  .bay-coaster .panel{ transition:none }
}
</style>