<template>
  <div class="lr" :class="[`tool-${tool}`, { 'is-playing': mode === 'playing' }]">
    <canvas ref="cvRef" class="lr-canvas" @contextmenu.prevent />

    <!-- 顶部栏 -->
    <header class="topbar">
      <button class="brand" title="回到工作台" @click="goHome">
        Line <span>Rider</span>
      </button>

      <div class="name-wrap">
        <input
          v-model="trackName"
          class="track-name"
          spellcheck="false"
          maxlength="32"
          @focus="$event.target.select()"
        />
        <svg class="name-pen" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 20h4L19 9l-3-3L5 17z" />
          <path d="M14 6l3 3" />
        </svg>
      </div>

      <div class="spacer" />

      <div class="group">
        <button class="ibtn" :disabled="!canUndo" title="撤销  Ctrl+Z" @click="undo">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 7L4 12l5 5" />
            <path d="M4 12h9a5 5 0 015 5v2" />
          </svg>
        </button>
        <button class="ibtn" :disabled="!canRedo" title="重做  Ctrl+Y" @click="redo">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M15 7l5 5-5 5" />
            <path d="M20 12h-9a5 5 0 00-5 5v2" />
          </svg>
        </button>
      </div>

      <div class="group">
        <button class="ibtn" title="保存赛道" @click="openSave">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 4h11l3 3v13H5z" />
            <path d="M8 4v6h7V4M8 20v-6h8v6" />
          </svg>
        </button>
        <button class="ibtn" title="我的赛道" @click="openLibrary">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 7h6l2 2h8v10H4z" />
          </svg>
        </button>
        <button class="ibtn danger m-hide" title="清空画布" @click="askClear">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
          </svg>
        </button>
      </div>

      <div class="group">
        <button class="ibtn m-hide" :title="soundOn ? '关闭音效' : '打开音效'" @click="toggleSound">
          <svg v-if="soundOn" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 9h3l4-3v12l-4-3H5z" />
            <path d="M16 9.5a4 4 0 010 5M18.5 7a7.5 7.5 0 010 10" />
          </svg>
          <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 9h3l4-3v12l-4-3H5z" />
            <path d="M16 10l5 4M21 10l-5 4" />
          </svg>
        </button>
        <button class="ibtn m-hide" title="帮助 / 快捷键" @click="modal = 'help'">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M9.5 9.2a2.6 2.6 0 015 1c0 1.8-2.5 2-2.5 3.6M12 17.2h.01" />
          </svg>
        </button>
        <button class="ibtn close" title="退出" @click="goHome">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
    </header>

    <!-- 左侧工具栏 -->
    <nav class="rail">
      <button
        v-for="t in TOOLS"
        :key="t.key"
        class="toolbtn"
        :class="{ on: tool === t.key }"
        :title="`${t.name}  ${t.kbd}`"
        @click="setTool(t.key)"
      >
        <svg viewBox="0 0 24 24" :fill="t.fill ? 'currentColor' : 'none'" stroke="currentColor" :stroke-width="t.fill ? 0 : 1.7" stroke-linecap="round" stroke-linejoin="round">
          <path v-for="(d, i) in t.paths" :key="i" :d="d" />
        </svg>
      </button>
    </nav>

    <!-- 底部：线型 / 粗细 / 缩放 -->
    <div class="bottombar">
      <div class="panel types">
        <button
          v-for="t in TYPES"
          :key="t.key"
          class="type"
          :class="{ on: lineType === t.key }"
          :title="`${t.label} · ${t.en}`"
          @click="setType(t.key)"
        >
          <i :style="{ background: t.color }" />
          <span>{{ t.label }}</span>
        </button>
      </div>

      <div class="panel width">
        <span class="cap">粗细</span>
        <input v-model.number="lineWidth" type="range" min="2" max="6" step="0.2" />
        <b>{{ Number(lineWidth).toFixed(1) }}</b>
      </div>

      <div class="panel zoom">
        <button class="zb" title="缩小" @click="zoomBy(1 / 1.3)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 12h12" /></svg>
        </button>
        <button class="zp" title="恢复 100%" @click="resetZoom">{{ Math.round(zoom * 100) }}%</button>
        <button class="zb" title="放大" @click="zoomBy(1.3)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 12h12M12 6v12" /></svg>
        </button>
        <button class="zb focus" :class="{ on: follow }" title="跟随骑手" @click="focusRider">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M12 3v3M12 18v3M3 12h3M18 12h3" />
          </svg>
        </button>
      </div>
    </div>

    <!-- 播放控制 -->
    <div class="playbar">
      <div class="stats">
        <div class="stat"><span>KM/H</span><b>{{ speedLabel }}</b></div>
        <div class="stat"><span>最高</span><b>{{ maxLabel }}</b></div>
        <div class="stat"><span>时间</span><b>{{ timeLabel }}</b></div>
      </div>
      <div class="play-row">
        <button class="round ghost" title="慢动作（0.5×）" :class="{ on: slowMo }" @click="toggleSlow">
          0.5×
        </button>
        <button class="round ghost" title="重新开始  R" @click="restart">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 12a8 8 0 1015.5-2.8M4 5v5h5" />
          </svg>
        </button>
        <button class="round play" :class="{ on: mode === 'playing' }" :title="mode === 'playing' ? '暂停  空格' : '播放  空格'" @click="togglePlay">
          <svg v-if="mode !== 'playing'" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5l11 6.5-11 6.5z" /></svg>
          <svg v-else viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="5" width="3.6" height="14" rx="1" /><rect x="13.4" y="5" width="3.6" height="14" rx="1" /></svg>
        </button>
      </div>
    </div>

    <!-- 提示 -->
    <transition-group name="toast" tag="div" class="toasts">
      <div v-for="t in toasts" :key="t.id" class="toast">{{ t.text }}</div>
    </transition-group>

    <!-- 开场 -->
    <transition name="fade">
      <div v-if="showSplash" class="splash">
        <div class="splash-inner">
          <p class="kicker">a sandbox classic</p>
          <h1 class="logo">Line <em>Rider</em></h1>
          <p class="tag">画一条线，把雪橇送下去。简单到一句话，上瘾到一整天。</p>
          <div class="splash-actions">
            <button class="primary" @click="startBlank">开始绘制</button>
            <button class="secondary" @click="startDemo">载入示例赛道</button>
            <button v-if="autoSaved" class="secondary" @click="resumeAutosave">继续上次</button>
          </div>
          <p class="tip">
            线条是<b>单面</b>的：左 → 右画是地板，右 → 左画是天花板，按住 <kbd>Shift</kbd> 反向。
          </p>
        </div>
        <p class="splash-foot">仿 linerider.com · Vue 3 + Canvas 手写物理</p>
        <button class="splash-exit" @click="goHome">← 返回工作台</button>
      </div>
    </transition>

    <!-- 保存 / 赛道库 -->
    <transition name="fade">
      <div v-if="modal === 'save'" class="modal" @click.self="modal = null">
        <div class="card">
          <h3>保存赛道</h3>
          <input v-model="saveName" class="field" maxlength="24" placeholder="给这条赛道起个名字" />
          <p class="hint">{{ strokeCount }} 条线 · 保存在这台设备上</p>
          <div class="card-actions">
            <button class="ghost" @click="modal = null">取消</button>
            <button class="primary" @click="saveTrack">保存</button>
          </div>
        </div>
      </div>
    </transition>

    <transition name="fade">
      <div v-if="modal === 'library'" class="modal" @click.self="modal = null">
        <div class="card wide">
          <div class="card-head">
            <h3>我的赛道</h3>
            <div class="head-actions">
              <button class="mini" @click="exportTrack">导出</button>
              <button class="mini" @click="importInput.click()">导入</button>
            </div>
          </div>
          <div v-if="!savedTracks.length" class="empty">还没有保存过赛道。画一条，然后点保存。</div>
          <ul v-else class="track-list">
            <li v-for="t in savedTracks" :key="t.id">
              <div class="meta">
                <b>{{ t.name }}</b>
                <span>{{ t.date }} · {{ t.strokes.length }} 条线</span>
              </div>
              <div class="row">
                <button class="mini" @click="loadSaved(t)">载入</button>
                <button class="mini danger" @click="deleteSaved(t)">删除</button>
              </div>
            </li>
          </ul>
          <div class="card-actions">
            <button class="ghost" @click="modal = null">关闭</button>
          </div>
        </div>
      </div>
    </transition>

    <!-- 帮助 -->
    <transition name="fade">
      <div v-if="modal === 'help'" class="modal" @click.self="modal = null">
        <div class="card wide">
          <h3>怎么玩</h3>
          <p class="para">
            用铅笔在画布上画线，按空格让雪橇出发。线条有方向：<b>从左往右</b>画的是地板，
            <b>从右往左</b>画的是天花板；雪橇只会撞到线的一侧，另一侧可以直接穿过去。
          </p>
          <p class="para">
            用<b>选择工具</b>可以拖动红色虚线圈，换一个起跑点；用<b>平移 / 缩放</b>四处看看，
            画错了就 <kbd>Ctrl</kbd> + <kbd>Z</kbd>。
          </p>
          <div class="keys">
            <div v-for="k in KEYS" :key="k[0]"><kbd>{{ k[0] }}</kbd><span>{{ k[1] }}</span></div>
          </div>
          <p class="para small">
            试试：先画一条下坡，速度起来后在坡尾画一段上翘的跳台，中间留个缺口，
            再在另一边接一段下坡——落地会有点疼，但很好玩。
          </p>
          <div class="card-actions">
            <button class="ghost" @click="loadDemoFromHelp">再玩一次示例</button>
            <button class="primary" @click="modal = null">知道了</button>
          </div>
        </div>
      </div>
    </transition>

    <input ref="importInput" type="file" accept="application/json" hidden @change="importTrack" />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { LineRiderGame, LINE_TYPES, WORLD, simplify } from './linerider/engine.js'
import { Renderer } from './linerider/renderer.js'
import { buildDemoTrack, buildBlankTrack, DEMO_SPAWN } from './linerider/tracks.js'
import { sfx } from './linerider/audio.js'

const router = useRouter()

/* ------------------------------------------------------------------ 常量 */

const TOOLS = [
  { key: 'select', name: '选择 / 移动起点', kbd: 'V', fill: true, paths: ['M5 3l14 8.5-6.4 1.4L16 20l-2.6 1.3-3.4-7L5 18z'] },
  { key: 'pencil', name: '铅笔', kbd: 'P', paths: ['M4 20h4L19 9l-3-3L5 17z', 'M14 6l3 3'] },
  { key: 'line', name: '直线', kbd: 'L', paths: ['M6 18L18 6', 'M6 18h.01', 'M18 6h.01'] },
  { key: 'eraser', name: '橡皮擦', kbd: 'E', paths: ['M7 16l6-6 4 4-4 4H9z', 'M4 21h16'] },
  { key: 'pan', name: '平移画布', kbd: 'H', paths: ['M8 13V6.6a1.6 1.6 0 013.2 0V11m0-1.6a1.6 1.6 0 013.2 0V12m0-1.2a1.6 1.6 0 013.2 0V16a5 5 0 01-5 5h-1.6a5 5 0 01-4.1-2.2l-2.5-3.6a1.7 1.7 0 012.5-2.2L8 14z'] },
  { key: 'zoom', name: '缩放镜头', kbd: 'Z', paths: ['M11 4a7 7 0 100 14 7 7 0 000-14z', 'M20 20l-4.4-4.4', 'M8.4 11h5.2M11 8.4v5.2'] },
]

const TYPES = Object.values(LINE_TYPES).map((t) => ({
  key: t.key,
  label: t.label,
  en: t.en,
  color: t.color,
}))

const KEYS = [
  ['空格', '播放 / 暂停'],
  ['V / P / L / E / H / Z', '选择 / 铅笔 / 直线 / 橡皮 / 平移 / 缩放'],
  ['Shift + 拖动', '反向画线（天花板）'],
  ['Ctrl + Z / Ctrl + Y', '撤销 / 重做'],
  ['R', '回到起点重来'],
  ['G', '显示 / 隐藏网格'],
  ['滚轮', '以光标为中心缩放'],
  ['中键 / 右键拖动', '平移画布'],
]

const STORE_KEY = 'linerider:tracks:v1'
const AUTO_KEY = 'linerider:autosave:v1'

/* ------------------------------------------------------------------ 状态 */

const cvRef = ref(null)
const importInput = ref(null)

let game = null
let renderer = null
let raf = 0
let resizeObs = null
let lastT = 0
let statT = 0
let autoTimer = 0

const tool = ref('pencil')
const lineType = ref('standard')
const lineWidth = ref(3.4)
const mode = ref('edit')
const zoom = ref(1)
const follow = ref(true)
const trackName = ref('示例赛道')
const strokeCount = ref(0)
const canUndo = ref(false)
const canRedo = ref(false)
const showSplash = ref(true)
const modal = ref(null)
const saveName = ref('')
const savedTracks = ref([])
const toasts = ref([])
const soundOn = ref(true)
const slowMo = ref(false)
const autoSaved = ref(false)

const live = reactive({ speed: 0, max: 0, time: 0 })
const KMH = 0.072
const speedLabel = computed(() => (live.speed * KMH).toFixed(0))
const maxLabel = computed(() => (live.max * KMH).toFixed(0))
const timeLabel = computed(() => `${live.time.toFixed(1)}s`)

/* ------------------------------------------------------------------ 交互临时态 */

let pointers = new Map()
let action = null // pencil | line | eraser | pan | spawn
let preview = null // { pts, type, width }
let drawStart = null
let pinch = null
let pointerPos = null
let reversed = false
let erasedThisDrag = false

/* ------------------------------------------------------------------ 初始化 */

onMounted(() => {
  game = new LineRiderGame({
    onEvent: (name) => {
      if (name === 'stuck') showToast('卡住了 · 按 R 重来，或者再补一段下坡')
      else if (name === 'lost') showToast('掉出赛道了 · 按 R 重来')
      else if (name === 'play') sfx.play()
      else if (name === 'pause') sfx.stop()
    },
  })
  game.loadStrokes(buildDemoTrack())
  game.spawn = { ...DEMO_SPAWN }
  game.setViewport(window.innerWidth, window.innerHeight)
  game.reset()
  game.camera.zoom = 0.95
  game.camera.x = game.spawn.x + camOffsetX()
  game.camera.y = game.spawn.y + camOffsetY()
  game.camera.tx = game.camera.x
  game.camera.ty = game.camera.y

  const q = new URLSearchParams(location.search)
  if (q.get('splash') === '0') showSplash.value = false
  if (q.get('zoom')) game.camera.zoom = Number(q.get('zoom')) || 1
  if (q.get('play') === '1') {
    showSplash.value = false
    game.play()
    mode.value = 'playing'
  }

  renderer = new Renderer(cvRef.value)
  resize()
  bindEvents()
  syncFlags()
  savedTracks.value = readTracks()
  autoSaved.value = !!localStorage.getItem(AUTO_KEY)

  lastT = performance.now()
  raf = requestAnimationFrame(loop)
  window.addEventListener('resize', resize)
  if (typeof ResizeObserver !== 'undefined') {
    resizeObs = new ResizeObserver(resize)
    resizeObs.observe(cvRef.value)
  }
})

onBeforeUnmount(() => {
  try {
    localStorage.setItem(AUTO_KEY, JSON.stringify(serialize()))
  } catch {
    /* ignore */
  }
  cancelAnimationFrame(raf)
  window.removeEventListener('resize', resize)
  resizeObs?.disconnect()
  unbindEvents()
  document.body.style.overflow = ''
})

/* ------------------------------------------------------------------ 循环 */

function loop(now) {
  raf = requestAnimationFrame(loop)
  const dt = Math.min(0.05, (now - lastT) / 1000 || 0.016)
  lastT = now

  game.update(dt)
  const extra = { preview }
  if (tool.value === 'eraser' && pointerPos && action !== 'pan' && mode.value !== 'playing') {
    extra.eraser = { sx: pointerPos.x, sy: pointerPos.y, r: 15 }
  }
  renderer.draw(game, extra)

  if (now - statT > 110) {
    statT = now
    const s = game.getStats()
    live.speed = s.speed
    live.max = s.maxSpeed
    live.time = s.time
    if (mode.value !== s.mode) mode.value = s.mode
    zoom.value = game.camera.zoom
    follow.value = game.follow
  }
}

/** 让起点落在画面中偏左的位置 */
function camOffsetX() {
  const w = game?.view?.w || 1200
  const z = game?.camera?.zoom || 1
  return Math.min(300, (w * 0.15) / z)
}

/** 起点稍微偏上一点，给下方线路留空间 */
function camOffsetY() {
  const h = game?.view?.h || 800
  const z = game?.camera?.zoom || 1
  return (h * 0.07) / z
}

function resize() {
  if (!renderer) return
  const w = window.innerWidth
  const h = window.innerHeight
  game.setViewport(w, h)
  renderer.resize(w, h)
  game.clampCamera()
}

/* ------------------------------------------------------------------ 画布事件 */

function localPoint(e) {
  const rect = cvRef.value.getBoundingClientRect()
  return { x: e.clientX - rect.left, y: e.clientY - rect.top }
}

function onPointerDown(e) {
  if (!game) return
  cvRef.value.setPointerCapture?.(e.pointerId)
  const p = localPoint(e)
  pointers.set(e.pointerId, p)
  pointerPos = p

  if (pointers.size === 2) {
    startPinch()
    cancelAction()
    return
  }
  if (pointers.size > 2) return

  const w = game.screenToWorld(p.x, p.y)
  const wantPan = tool.value === 'pan' || e.button === 1 || e.button === 2

  if (wantPan) {
    action = 'pan'
    drawStart = { ...p }
    cvRef.value.style.cursor = 'grabbing'
    return
  }

  if (tool.value === 'zoom') {
    const factor = e.altKey || e.shiftKey ? 1 / 1.45 : 1.45
    game.zoomAt(p.x, p.y, factor)
    sfx.click()
    return
  }

  if (tool.value === 'select') {
    const sp = game.worldToScreen(game.spawn.x, game.spawn.y)
    if (Math.hypot(sp.x - p.x, sp.y - p.y) < 42) {
      action = 'spawn'
      game.snapshot()
      return
    }
    action = 'pan'
    drawStart = { ...p }
    cvRef.value.style.cursor = 'grabbing'
    return
  }

  if (mode.value === 'playing') game.pause()

  if (tool.value === 'pencil' || tool.value === 'line') {
    reversed = e.shiftKey
    game.snapshot()
    action = tool.value
    drawStart = w
    preview = { pts: [{ ...w }], type: lineType.value, width: lineWidth.value }
    if (tool.value === 'line') preview.pts.push({ ...w })
    sfx.draw()
    return
  }

  if (tool.value === 'eraser') {
    game.snapshot()
    action = 'eraser'
    erasedThisDrag = false
    eraseAt(p)
  }
}

function onPointerMove(e) {
  if (!game) return
  const p = localPoint(e)
  pointerPos = p
  const tracked = pointers.get(e.pointerId)
  if (tracked) {
    tracked.x = p.x
    tracked.y = p.y
  }

  if (pinch && pointers.size >= 2) {
    updatePinch()
    return
  }

  if (action === 'pan') {
    const dx = p.x - drawStart.x
    const dy = p.y - drawStart.y
    game.panBy(dx, dy)
    drawStart = { ...p }
    return
  }

  if (action === 'spawn') {
    const w = game.screenToWorld(p.x, p.y)
    game.spawn = {
      x: Math.max(WORLD.x + 20, Math.min(WORLD.x + WORLD.w - 20, w.x)),
      y: Math.max(WORLD.y + 20, Math.min(WORLD.y + WORLD.h - 20, w.y)),
    }
    return
  }

  if (action === 'pencil' && preview) {
    const w = game.screenToWorld(p.x, p.y)
    const last = preview.pts[preview.pts.length - 1]
    if (Math.hypot(w.x - last.x, w.y - last.y) > 2.2 / game.camera.zoom) {
      preview.pts.push(w)
    }
    return
  }

  if (action === 'line' && preview) {
    const w = game.screenToWorld(p.x, p.y)
    preview.pts[1] = w
    return
  }

  if (action === 'eraser') {
    eraseAt(p)
  }
}

function onPointerUp(e) {
  const p = localPoint(e)
  pointers.delete(e.pointerId)
  if (pointers.size < 2) pinch = null

  if (action === 'pencil' && preview) {
    const pts = reversed ? [...preview.pts].reverse() : preview.pts
    if (pathLength(pts) > 9) {
      game.addStroke(simplify(pts, 0.9), lineType.value, lineWidth.value)
      sfx.draw()
    } else {
      game.undoStack.pop()
    }
    preview = null
  } else if (action === 'line' && preview) {
    const pts = reversed ? [preview.pts[1], preview.pts[0]] : [...preview.pts]
    if (pathLength(pts) > 12) game.addStroke(pts, lineType.value, lineWidth.value)
    else game.undoStack.pop()
    preview = null
  } else if (action === 'eraser') {
    if (!erasedThisDrag) game.undoStack.pop()
  } else if (action === 'spawn') {
    game.reset()
    game.camera.tx = game.spawn.x
    game.camera.ty = game.spawn.y
    game.clampCamera()
  }

  action = null
  drawStart = null
  updateCursor(p)
  syncFlags()
  autosave()
}

function cancelAction() {
  if (action === 'pencil' || action === 'line' || action === 'eraser') {
    preview = null
    if (action === 'eraser' && !erasedThisDrag) game.undoStack.pop()
  }
  action = null
}

function eraseAt(screenPt) {
  const w = game.screenToWorld(screenPt.x, screenPt.y)
  const r = 15 / game.camera.zoom
  if (game.eraseAt(w.x, w.y, r)) {
    erasedThisDrag = true
    sfx.draw()
  }
}

function pathLength(pts) {
  let d = 0
  for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  return d
}

/* ---------------------------------------------------------------- 双指缩放 */

function startPinch() {
  const arr = [...pointers.values()]
  if (arr.length < 2) return
  pinch = {
    dist: Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y),
    mid: { x: (arr[0].x + arr[1].x) / 2, y: (arr[0].y + arr[1].y) / 2 },
  }
}

function updatePinch() {
  const arr = [...pointers.values()]
  if (arr.length < 2 || !pinch) return
  const dist = Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y)
  const mid = { x: (arr[0].x + arr[1].x) / 2, y: (arr[0].y + arr[1].y) / 2 }
  if (pinch.dist > 4) game.zoomAt(mid.x, mid.y, dist / pinch.dist)
  game.panBy(mid.x - pinch.mid.x, mid.y - pinch.mid.y)
  pinch = { dist, mid }
}

/* ---------------------------------------------------------------- 滚轮 */

function onWheel(e) {
  e.preventDefault()
  const p = localPoint(e)
  const factor = Math.exp(-e.deltaY * 0.0016)
  game.zoomAt(p.x, p.y, factor)
}

/* ---------------------------------------------------------------- 键盘 */

function onKeyDown(e) {
  const tag = (e.target && e.target.tagName) || ''
  if (tag === 'INPUT' || tag === 'TEXTAREA') return
  const k = e.key.toLowerCase()

  if (k === 'escape') {
    if (modal.value) modal.value = null
    else if (showSplash.value) showSplash.value = false
    return
  }
  if (modal.value || showSplash.value) return

  if (e.code === 'Space') {
    e.preventDefault()
    togglePlay()
    return
  }
  if (e.ctrlKey || e.metaKey) {
    if (k === 'z') {
      e.preventDefault()
      undo()
    } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
      e.preventDefault()
      redo()
    }
    return
  }
  if (k === 'v') setTool('select')
  else if (k === 'p') setTool('pencil')
  else if (k === 'l') setTool('line')
  else if (k === 'e') setTool('eraser')
  else if (k === 'h') setTool('pan')
  else if (k === 'z') setTool('zoom')
  else if (k === 'g') {
    game.showGrid = !game.showGrid
    sfx.click()
  } else if (k === 'r') restart()
}

/* ---------------------------------------------------------------- 绑定 */

function bindEvents() {
  const cv = cvRef.value
  cv.addEventListener('pointerdown', onPointerDown)
  cv.addEventListener('pointermove', onPointerMove)
  cv.addEventListener('pointerup', onPointerUp)
  cv.addEventListener('pointercancel', onPointerUp)
  cv.addEventListener('wheel', onWheel, { passive: false })
  window.addEventListener('keydown', onKeyDown)
  document.body.style.overflow = 'hidden'
  updateCursor({ x: 0, y: 0 })
}

function unbindEvents() {
  const cv = cvRef.value
  if (!cv) return
  cv.removeEventListener('pointerdown', onPointerDown)
  cv.removeEventListener('pointermove', onPointerMove)
  cv.removeEventListener('pointerup', onPointerUp)
  cv.removeEventListener('pointercancel', onPointerUp)
  cv.removeEventListener('wheel', onWheel)
  window.removeEventListener('keydown', onKeyDown)
}

function updateCursor(p) {
  if (!cvRef.value) return
  if (action === 'pan') {
    cvRef.value.style.cursor = 'grabbing'
    return
  }
  const map = {
    select: 'default',
    pencil: 'crosshair',
    line: 'crosshair',
    eraser: 'none',
    pan: 'grab',
    zoom: 'zoom-in',
  }
  cvRef.value.style.cursor = map[tool.value] || 'default'
}

/* ---------------------------------------------------------------- 工具方法 */

function setTool(t) {
  tool.value = t
  if (game) game.tool = t
  sfx.click()
  updateCursor()
}

function setType(t) {
  lineType.value = t
  const cfg = LINE_TYPES[t]
  if (cfg) lineWidth.value = cfg.width
  sfx.click()
}

function zoomBy(f) {
  game.zoomAt(game.view.w / 2, game.view.h / 2, f)
  zoom.value = game.camera.zoom
}

function resetZoom() {
  game.camera.zoom = 1
  zoom.value = 1
  game.clampCamera()
}

function focusRider() {
  game.follow = true
  follow.value = true
  game.camera.tx = game.rider.cx
  game.camera.ty = game.rider.cy - 40
  game.clampCamera()
  sfx.click()
}

function togglePlay() {
  if (!game.strokes.length) {
    showToast('先画一条线吧')
    return
  }
  game.togglePlay()
  mode.value = game.mode
  sfx.click()
}

function restart() {
  game.reset()
  game.follow = true
  game.camera.zoom = Math.max(0.9, game.camera.zoom)
  mode.value = 'edit'
  live.speed = 0
  live.max = 0
  live.time = 0
  sfx.click()
}

function toggleSlow() {
  slowMo.value = !slowMo.value
  game.timeScale = slowMo.value ? 0.5 : 1
  sfx.click()
}

function toggleSound() {
  soundOn.value = !soundOn.value
  sfx.enabled = soundOn.value
  if (soundOn.value) sfx.click()
}

function undo() {
  if (game.undo()) {
    syncFlags()
    sfx.click()
    autosave()
  }
}

function redo() {
  if (game.redo()) {
    syncFlags()
    sfx.click()
    autosave()
  }
}

function syncFlags() {
  canUndo.value = game.undoStack.length > 0
  canRedo.value = game.redoStack.length > 0
  strokeCount.value = game.strokes.length
}

let toastId = 0
function showToast(text) {
  const id = ++toastId
  toasts.value.push({ id, text })
  setTimeout(() => {
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }, 2600)
}

/* ---------------------------------------------------------------- 赛道管理 */

function readTracks() {
  try {
    const list = JSON.parse(localStorage.getItem(STORE_KEY) || '[]')
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

function serialize() {
  return {
    name: trackName.value,
    spawn: { ...game.spawn },
    strokes: game.strokes.map((s) => ({
      type: s.type,
      width: s.width,
      pts: s.pts.map((p) => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 })),
    })),
  }
}

function applyTrack(data) {
  game.loadStrokes(data.strokes || [])
  if (data.spawn) game.spawn = { ...data.spawn }
  game.reset()
  game.follow = true
  game.camera.zoom = 0.95
  game.camera.x = game.spawn.x + camOffsetX()
  game.camera.y = game.spawn.y + camOffsetY()
  game.camera.tx = game.camera.x
  game.camera.ty = game.camera.y
  game.clampCamera()
  trackName.value = data.name || '未命名赛道'
  syncFlags()
}

function startBlank() {
  showSplash.value = false
  applyTrack({ name: '未命名赛道', spawn: { x: 330, y: 628 }, strokes: buildBlankTrack() })
  sfx.click()
}

function startDemo() {
  showSplash.value = false
  loadDemo()
  sfx.click()
}

function loadDemo() {
  applyTrack({ name: '示例赛道', spawn: DEMO_SPAWN, strokes: buildDemoTrack() })
  modal.value = null
}

function loadDemoFromHelp() {
  loadDemo()
  restart()
  modal.value = null
}

function resumeAutosave() {
  try {
    const data = JSON.parse(localStorage.getItem(AUTO_KEY) || 'null')
    if (data && data.strokes) {
      showSplash.value = false
      applyTrack(data)
      showToast('已恢复上次编辑的赛道')
    }
  } catch {
    /* ignore */
  }
}

function autosave() {
  clearTimeout(autoTimer)
  autoTimer = setTimeout(() => {
    try {
      localStorage.setItem(AUTO_KEY, JSON.stringify(serialize()))
      autoSaved.value = true
    } catch {
      /* ignore */
    }
  }, 600)
}

function openSave() {
  saveName.value = trackName.value
  modal.value = 'save'
  sfx.click()
}

function openLibrary() {
  savedTracks.value = readTracks()
  modal.value = 'library'
  sfx.click()
}

function saveTrack() {
  const name = (saveName.value || '').trim() || '未命名赛道'
  trackName.value = name
  const list = readTracks()
  list.unshift({
    id: Date.now(),
    name,
    date: new Date().toLocaleDateString('zh-CN'),
    spawn: game.spawn,
    strokes: serialize().strokes,
  })
  const trimmed = list.slice(0, 30)
  localStorage.setItem(STORE_KEY, JSON.stringify(trimmed))
  savedTracks.value = trimmed
  modal.value = null
  showToast('赛道已保存')
  sfx.click()
}

function loadSaved(t) {
  applyTrack(t)
  modal.value = null
  showToast(`已载入「${t.name}」`)
  sfx.click()
}

function deleteSaved(t) {
  const list = readTracks().filter((x) => x.id !== t.id)
  localStorage.setItem(STORE_KEY, JSON.stringify(list))
  savedTracks.value = list
  sfx.click()
}

function exportTrack() {
  const blob = new Blob([JSON.stringify(serialize(), null, 1)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${trackName.value || 'track'}.linerider.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

function importTrack(e) {
  const file = e.target.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    try {
      const data = JSON.parse(String(reader.result))
      if (!data.strokes) throw new Error('bad')
      applyTrack(data)
      modal.value = null
      showToast('导入成功')
    } catch {
      showToast('这个文件看起来不是赛道')
    }
  }
  reader.readAsText(file)
  e.target.value = ''
}

function askClear() {
  if (!game.strokes.length) return
  game.clearTrack()
  syncFlags()
  autosave()
  showToast('画布已清空 · Ctrl+Z 可以恢复')
  sfx.click()
}

function goHome() {
  router.push('/')
}
</script>

<style scoped>
/* ------------------------------------------------------------------ 基础 */
.lr {
  position: fixed;
  inset: 0;
  z-index: 1600;
  background: #f3f4f6;
  color: #15171c;
  font-family: Lato, 'Helvetica Neue', 'PingFang SC', 'Microsoft YaHei', Arial, sans-serif;
  overflow: hidden;
  user-select: none;
  -webkit-tap-highlight-color: transparent;
}

.lr-canvas {
  position: absolute;
  inset: 0;
  display: block;
  touch-action: none;
}

.lr.is-playing .rail,
.lr.is-playing .bottombar .types,
.lr.is-playing .bottombar .width {
  opacity: 0.35;
  transition: opacity 0.25s;
  pointer-events: none;
}

.brand {
  white-space: nowrap;
  font-family: 'Caveat', 'Segoe Script', 'Bradley Hand', 'Snell Roundhand', cursive;
  font-size: 30px;
  line-height: 1;
  font-weight: 700;
  color: #15171c;
  background: none;
  border: 0;
  padding: 2px 6px 6px;
  cursor: pointer;
  letter-spacing: 0.5px;
  transform: rotate(-2deg);
}
.brand span {
  color: #fd4f38;
}

/* ------------------------------------------------------------------ 顶部栏 */
.topbar {
  position: absolute;
  top: 14px;
  left: 14px;
  right: 14px;
  display: flex;
  align-items: center;
  gap: 10px;
  pointer-events: none;
  z-index: 5;
}
.topbar > * {
  pointer-events: auto;
}

.name-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 10px 0 12px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid rgba(21, 23, 28, 0.08);
  box-shadow: 0 6px 18px rgba(21, 23, 28, 0.06);
  backdrop-filter: blur(8px);
}
.name-pen {
  width: 14px;
  height: 14px;
  color: rgba(21, 23, 28, 0.35);
  flex: 0 0 auto;
}
.track-name {
  width: 190px;
  border: 0;
  outline: none;
  background: transparent;
  font: inherit;
  font-size: 13.5px;
  color: #15171c;
  padding: 0;
}

.spacer {
  flex: 1;
}

.group {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid rgba(21, 23, 28, 0.08);
  box-shadow: 0 6px 18px rgba(21, 23, 28, 0.06);
  backdrop-filter: blur(8px);
}

.ibtn {
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border: 0;
  background: transparent;
  border-radius: 9px;
  color: #2b2f36;
  cursor: pointer;
  transition: background 0.15s, color 0.15s, opacity 0.15s;
}
.ibtn svg {
  width: 18px;
  height: 18px;
}
.ibtn:hover {
  background: rgba(21, 23, 28, 0.07);
}
.ibtn:active {
  background: rgba(21, 23, 28, 0.12);
}
.ibtn:disabled {
  opacity: 0.28;
  cursor: default;
}
.ibtn:disabled:hover {
  background: transparent;
}
.ibtn.danger:hover {
  color: #fd4f38;
  background: rgba(253, 79, 56, 0.1);
}
.ibtn.close:hover {
  background: #15171c;
  color: #fff;
}

/* ------------------------------------------------------------------ 左侧工具栏 */
.rail {
  position: absolute;
  left: 14px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.94);
  border: 1px solid rgba(21, 23, 28, 0.08);
  box-shadow: 0 10px 30px rgba(21, 23, 28, 0.08);
  backdrop-filter: blur(10px);
  z-index: 5;
}

.toolbtn {
  position: relative;
  width: 38px;
  height: 38px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: #2b2f36;
  cursor: pointer;
  transition: background 0.15s, color 0.15s, transform 0.15s;
}
.toolbtn svg {
  width: 20px;
  height: 20px;
}
.toolbtn:hover {
  background: rgba(21, 23, 28, 0.06);
}
.toolbtn.on {
  background: #15171c;
  color: #fff;
}
.toolbtn.on::after {
  content: '';
  position: absolute;
  left: -5px;
  top: 50%;
  width: 3px;
  height: 16px;
  border-radius: 2px;
  background: #fd4f38;
  transform: translateY(-50%);
}

/* ------------------------------------------------------------------ 底部栏 */
.bottombar {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  z-index: 5;
  max-width: calc(100vw - 28px);
}

.panel {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 46px;
  padding: 5px;
  border-radius: 13px;
  background: rgba(255, 255, 255, 0.94);
  border: 1px solid rgba(21, 23, 28, 0.08);
  box-shadow: 0 10px 30px rgba(21, 23, 28, 0.08);
  backdrop-filter: blur(10px);
}

.type {
  flex: 0 0 auto;
  white-space: nowrap;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 9px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: #565c66;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.type i {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  flex: 0 0 auto;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.08);
}
.type:hover {
  background: rgba(21, 23, 28, 0.05);
}
.type.on {
  background: #15171c;
  color: #fff;
}

.width {
  flex: 0 0 auto;
  padding: 0 12px;
  gap: 8px;
}
.width .cap {
  white-space: nowrap;
  font-size: 11.5px;
  color: #6b727c;
  letter-spacing: 0.06em;
}
.width input[type='range'] {
  width: 84px;
  accent-color: #15171c;
  cursor: pointer;
}
.width b {
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: #2b2f36;
  width: 22px;
  text-align: right;
}

.zoom {
  padding: 5px 6px;
}
.zb {
  width: 32px;
  height: 34px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: #2b2f36;
  cursor: pointer;
}
.zb svg {
  width: 16px;
  height: 16px;
}
.zb:hover {
  background: rgba(21, 23, 28, 0.06);
}
.zb.focus.on {
  color: #fd4f38;
}
.zp {
  min-width: 52px;
  height: 34px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  font: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: #2b2f36;
  cursor: pointer;
}
.zp:hover {
  background: rgba(21, 23, 28, 0.06);
}

/* ------------------------------------------------------------------ 播放 */
.playbar {
  position: absolute;
  right: 16px;
  bottom: 16px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  z-index: 5;
}

.stats {
  display: flex;
  gap: 12px;
  padding: 7px 12px;
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.86);
  border: 1px solid rgba(21, 23, 28, 0.07);
  backdrop-filter: blur(8px);
}
.stat {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  line-height: 1.1;
}
.stat span {
  font-size: 9.5px;
  letter-spacing: 0.1em;
  color: #8b929c;
}
.stat b {
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.play-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.round {
  display: grid;
  place-items: center;
  border-radius: 50%;
  cursor: pointer;
  border: 1px solid rgba(21, 23, 28, 0.1);
  background: rgba(255, 255, 255, 0.94);
  color: #15171c;
  box-shadow: 0 8px 22px rgba(21, 23, 28, 0.1);
  transition: transform 0.15s, background 0.15s, color 0.15s;
}
.round:hover {
  transform: translateY(-1px);
}
.round.ghost {
  width: 38px;
  height: 38px;
  font-size: 10.5px;
  font-weight: 700;
}
.round.ghost svg {
  width: 17px;
  height: 17px;
}
.round.ghost.on {
  background: #15171c;
  color: #fff;
}
.round.play {
  width: 58px;
  height: 58px;
  background: #15171c;
  color: #fff;
  border-color: #15171c;
}
.round.play svg {
  width: 24px;
  height: 24px;
  margin-left: 2px;
}
.round.play.on {
  background: #fff;
  color: #fd4f38;
  border-color: rgba(21, 23, 28, 0.12);
}
.round.play.on svg {
  margin-left: 0;
}

/* ------------------------------------------------------------------ 提示 */
.toasts {
  position: absolute;
  left: 50%;
  bottom: 92px;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  z-index: 20;
  pointer-events: none;
}
.toast {
  padding: 9px 15px;
  border-radius: 999px;
  background: rgba(21, 23, 28, 0.9);
  color: #fff;
  font-size: 12.5px;
  letter-spacing: 0.01em;
  box-shadow: 0 10px 24px rgba(21, 23, 28, 0.22);
  backdrop-filter: blur(6px);
}
.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.25s, transform 0.25s;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

/* ------------------------------------------------------------------ 开场 */
.splash {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background:
    radial-gradient(1200px 620px at 50% 36%, rgba(255, 255, 255, 0.95) 0%, rgba(243, 244, 246, 0.9) 56%, rgba(228, 231, 236, 0.94) 100%);
  backdrop-filter: blur(2px);
}
.splash::before {
  content: '';
  position: absolute;
  inset: 0;
  background-image: radial-gradient(rgba(21, 23, 28, 0.13) 1px, transparent 1px);
  background-size: 26px 26px;
  opacity: 0.55;
}
.splash-inner {
  position: relative;
  text-align: center;
  padding: 0 24px;
  max-width: 620px;
}
.kicker {
  margin: 0 0 6px;
  font-size: 11px;
  letter-spacing: 0.34em;
  text-transform: uppercase;
  color: #9aa1ab;
}
.logo {
  margin: 0;
  white-space: nowrap;
  font-family: 'Caveat', 'Segoe Script', 'Bradley Hand', 'Snell Roundhand', cursive;
  font-size: clamp(46px, 8.6vw, 88px);
  line-height: 1;
  font-weight: 700;
  letter-spacing: -0.5px;
  transform: rotate(-2.5deg);
}
.logo em {
  font-style: normal;
  color: #fd4f38;
}
.tag {
  margin: 22px auto 0;
  max-width: 430px;
  font-size: 14px;
  line-height: 1.75;
  color: #5c636e;
}
.splash-actions {
  margin-top: 30px;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  justify-content: center;
}
.splash-actions button,
.card-actions button,
.head-actions .mini {
  font: inherit;
}
.splash .primary,
.card .primary {
  padding: 13px 26px;
  border-radius: 12px;
  border: 1px solid #15171c;
  background: #15171c;
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.02em;
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.15s;
}
.splash .primary:hover,
.card .primary:hover {
  transform: translateY(-1px);
  box-shadow: 0 10px 22px rgba(21, 23, 28, 0.22);
}
.splash .secondary,
.card .ghost {
  padding: 13px 22px;
  border-radius: 12px;
  border: 1px solid rgba(21, 23, 28, 0.16);
  background: rgba(255, 255, 255, 0.7);
  color: #15171c;
  font-size: 14px;
  cursor: pointer;
  transition: background 0.15s;
}
.splash .secondary:hover,
.card .ghost:hover {
  background: #fff;
}
.tip {
  margin: 26px auto 0;
  max-width: 460px;
  font-size: 12px;
  line-height: 1.9;
  color: #868d97;
}
.tip b {
  color: #3d424a;
}
kbd {
  display: inline-block;
  padding: 1px 5px;
  margin: 0 2px;
  border-radius: 4px;
  border: 1px solid rgba(21, 23, 28, 0.16);
  background: rgba(255, 255, 255, 0.8);
  font-family: inherit;
  font-size: 11px;
  color: #3d424a;
}
.splash-foot {
  position: absolute;
  bottom: 22px;
  left: 0;
  right: 0;
  margin: 0;
  text-align: center;
  font-size: 11px;
  letter-spacing: 0.08em;
  color: #a3a9b3;
}
.splash-exit {
  position: absolute;
  top: 20px;
  left: 22px;
  border: 0;
  background: none;
  font: inherit;
  font-size: 12.5px;
  color: #7b828d;
  cursor: pointer;
}
.splash-exit:hover {
  color: #15171c;
}

/* ------------------------------------------------------------------ 弹窗 */
.modal {
  position: absolute;
  inset: 0;
  z-index: 40;
  display: grid;
  place-items: center;
  background: rgba(21, 23, 28, 0.34);
  backdrop-filter: blur(3px);
  padding: 20px;
}
.card {
  width: min(400px, 100%);
  background: #fff;
  border-radius: 18px;
  padding: 24px;
  box-shadow: 0 30px 80px rgba(21, 23, 28, 0.3);
  animation: pop 0.18s ease-out;
}
.card.wide {
  width: min(560px, 100%);
}
@keyframes pop {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.98);
  }
}
.card h3 {
  margin: 0 0 14px;
  font-size: 17px;
  letter-spacing: 0.01em;
}
.field {
  width: 100%;
  box-sizing: border-box;
  padding: 11px 13px;
  border-radius: 10px;
  border: 1px solid rgba(21, 23, 28, 0.14);
  font: inherit;
  font-size: 14px;
  outline: none;
}
.field:focus {
  border-color: #15171c;
}
.hint {
  margin: 10px 0 0;
  font-size: 11.5px;
  color: #8b929c;
}
.card-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;
}
.card .primary,
.card .ghost {
  padding: 10px 18px;
  font-size: 13px;
  border-radius: 10px;
}
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.card-head h3 {
  margin: 0;
}
.head-actions {
  display: flex;
  gap: 6px;
}
.mini {
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid rgba(21, 23, 28, 0.14);
  background: #fff;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.mini:hover {
  background: #f3f4f6;
}
.mini.danger {
  color: #fd4f38;
  border-color: rgba(253, 79, 56, 0.3);
}
.empty {
  padding: 30px 0;
  text-align: center;
  font-size: 12.5px;
  color: #8b929c;
}
.track-list {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  max-height: 320px;
  overflow: auto;
}
.track-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 2px;
  border-bottom: 1px solid rgba(21, 23, 28, 0.07);
}
.track-list .meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.track-list .meta b {
  font-size: 13.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.track-list .meta span {
  font-size: 11px;
  color: #8b929c;
}
.track-list .row {
  display: flex;
  gap: 6px;
  flex: 0 0 auto;
}
.para {
  margin: 0 0 14px;
  font-size: 13px;
  line-height: 1.85;
  color: #4a505a;
}
.para b {
  color: #15171c;
}
.para.small {
  font-size: 12px;
  color: #8b929c;
  margin-top: 14px;
}
.keys {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px 16px;
  padding: 14px;
  border-radius: 12px;
  background: #f5f6f8;
}
.keys > div {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: #4a505a;
}
.keys kbd {
  background: #fff;
  flex: 0 0 auto;
}

/* ------------------------------------------------------------------ 过渡 */
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.22s;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

/* ------------------------------------------------------------------ 响应式 */
@media (max-width: 900px) {
  .m-hide {
    display: none !important;
  }
  .topbar {
    top: 8px;
    left: 8px;
    right: 8px;
    gap: 6px;
  }
  .brand {
    font-size: 21px;
    padding: 2px 4px 4px;
    transform: none;
  }
  .name-wrap {
    display: none;
  }
  .group {
    padding: 2px;
    border-radius: 10px;
  }
  .ibtn {
    width: 30px;
    height: 30px;
  }
  .ibtn svg {
    width: 17px;
    height: 17px;
  }
  .rail {
    top: 48px;
    left: 8px;
    bottom: auto;
    transform: none;
    flex-direction: row;
    padding: 4px;
    gap: 1px;
  }
  .toolbtn {
    width: 34px;
    height: 34px;
  }
  .toolbtn svg {
    width: 18px;
    height: 18px;
  }
  .toolbtn.on::after {
    left: 50%;
    top: auto;
    bottom: -4px;
    width: 14px;
    height: 3px;
    transform: translateX(-50%);
  }

  .bottombar {
    left: 8px;
    right: 8px;
    bottom: 8px;
    transform: none;
    justify-content: space-between;
    gap: 6px;
    flex-wrap: nowrap;
  }
  .panel {
    height: 42px;
    padding: 4px;
    border-radius: 11px;
  }
  .width {
    display: none;
  }
  .type {
    padding: 0 8px;
  }
  .type span {
    display: none;
  }
  .type i {
    width: 13px;
    height: 13px;
  }
  .zp {
    min-width: 46px;
    height: 32px;
  }
  .zb {
    height: 32px;
    width: 30px;
  }

  .playbar {
    right: 8px;
    bottom: 58px;
    gap: 6px;
  }
  .stats {
    display: none;
  }
  .round.play {
    width: 48px;
    height: 48px;
  }
  .round.play svg {
    width: 20px;
    height: 20px;
  }
  .round.ghost {
    width: 34px;
    height: 34px;
  }

  .toasts {
    bottom: 116px;
  }
  .card {
    padding: 20px;
  }
  .keys {
    grid-template-columns: 1fr;
  }
}
</style>
