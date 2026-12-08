/**
 * 内置示例赛道
 *
 * 赛道用「坡度剖面 + 缓变过渡」积分生成：每一段的坡度都通过 110px 的
 * smoothstep 过渡，所以曲线是 C1 连续的，不会出现折角把雪橇卡住。
 * 小坡（bump）的振幅按 g/ω² 控制，保证高速下不会把雪橇直接弹飞。
 *
 * 所有线条都按「左 → 右」绘制（黑面朝上 = 地板）。
 */
import { LINE_TYPES } from './engine.js'

const pt = (x, y) => ({ x, y })
const smoothstep = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))
const rad = (d) => (d * Math.PI) / 180

/** 坡度剖面：segs = [{ x, deg }]，从该 x 起坡度生效 */
function buildPath(startX, startY, segs, x1, step = 10, bumps = []) {
  const TRANSITION = 110
  const slopeAt = (x) => {
    let idx = 0
    for (let i = 0; i < segs.length; i++) if (x >= segs[i].x) idx = i
    const cur = segs[idx].deg
    const prev = idx > 0 ? segs[idx - 1].deg : cur
    const t = smoothstep((x - segs[idx].x) / TRANSITION)
    return prev + (cur - prev) * t
  }

  const pts = []
  let y = startY
  for (let x = startX; x <= x1; x += step) {
    let by = y
    for (const b of bumps) {
      if (x >= b.x0 && x <= b.x1) {
        const env = Math.sin((Math.PI * (x - b.x0)) / (b.x1 - b.x0)) ** 2
        by += Math.sin(((x - b.x0) / b.wave) * Math.PI * 2) * b.amp * env
      }
    }
    pts.push({ x, y: by })
    y += Math.tan(rad(slopeAt(x + step * 0.5))) * step
  }
  return pts
}

/** Catmull-Rom 平滑折线 */
function smooth(ctrl, step = 12) {
  const cr = (a, b, c, d, t) =>
    0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t)
  const p = [ctrl[0], ...ctrl, ctrl[ctrl.length - 1]]
  const out = []
  for (let i = 0; i < p.length - 3; i++) {
    const [p0, p1, p2, p3] = [p[i], p[i + 1], p[i + 2], p[i + 3]]
    const n = Math.max(2, Math.ceil(Math.hypot(p2.x - p1.x, p2.y - p1.y) / step))
    for (let k = 0; k < n; k++) {
      const t = k / n
      out.push({ x: cr(p0.x, p1.x, p2.x, p3.x, t), y: cr(p0.y, p1.y, p2.y, p3.y, t) })
    }
  }
  out.push(ctrl[ctrl.length - 1])
  return out
}

/** 一段正弦波，用来画云 */
function wave(x0, x1, y, amp, lambda, step = 8, phase = 0) {
  const out = []
  for (let x = x0; x <= x1; x += step) {
    out.push({ x, y: y + Math.sin(((x - x0) / lambda) * Math.PI * 2 + phase) * amp })
  }
  return out
}

function clip(pts, x0, x1) {
  const out = pts.filter((p) => p.x >= x0 && p.x <= x1)
  const res = []
  for (const p of out) {
    const last = res[res.length - 1]
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1.2) res.push(p)
  }
  return res
}

function push(track, pts, type = 'standard', width) {
  if (!pts || pts.length < 2) return
  track.push({ id: track.length + 1, type, width: width || LINE_TYPES[type].width, pts })
}

const PROFILE = [
  { x: 150, deg: 7 },
  { x: 620, deg: 15 },
  { x: 1150, deg: 8 },
  { x: 1700, deg: -13 },
  { x: 2100, deg: 15 },
  { x: 2650, deg: 9 },
  { x: 3300, deg: -11 },
  { x: 3660, deg: 13 },
  { x: 4300, deg: 5 },
  { x: 5050, deg: 2 },
]

const BUMPS = [
  { x0: 700, x1: 1650, amp: 30, wave: 780 },
  { x0: 2700, x1: 3250, amp: 26, wave: 700 },
  { x0: 4350, x1: 5000, amp: 20, wave: 820 },
]

const GAPS = [
  [2100, 2410],
  [3660, 3940],
]

export function buildDemoTrack() {
  const track = []
  const path = buildPath(150, 650, PROFILE, 5300, 10, BUMPS)

  let run = []
  const flush = () => {
    if (run.length > 1) push(track, run)
    run = []
  }
  for (const p of path) {
    if (GAPS.some(([a, b]) => p.x >= a && p.x <= b)) flush()
    else run.push(p)
  }
  flush()

  // 加速带（红）：沿主线贴两段
  push(track, clip(path, 2750, 3000), 'accelerate')
  push(track, clip(path, 4700, 4900), 'accelerate')

  // 风景（绿，不碰撞）：远山、云、风
  for (const m of [
    [
      [200, 560], [380, 452], [560, 588], [770, 414], [980, 596], [1180, 486], [1390, 604],
    ],
    [
      [2760, 742], [2980, 596], [3210, 748], [3450, 604], [3680, 760], [3920, 664], [4150, 782],
    ],
  ]) {
    push(track, smooth(m.map(([x, y]) => pt(x, y)), 14), 'scenery', 2.6)
  }

  // 云：三笔弧线
  const cloud = (cx, cy, w, h) => {
    push(track, wave(cx - w / 2, cx + w / 2, cy, h, w * 0.62, 8, 0), 'scenery', 2.3)
    push(track, wave(cx - w / 2 + 24, cx + w / 2 - 30, cy + h * 1.5, h * 0.7, w * 0.5, 8, 1.2), 'scenery', 2.1)
    push(track, wave(cx - w / 2 + 50, cx + w / 2 - 66, cy + h * 2.6, h * 0.45, w * 0.42, 8, 2.4), 'scenery', 2.0)
  }
  cloud(980, 452, 220, 16)
  cloud(1560, 402, 170, 12)
  cloud(3180, 520, 200, 14)
  cloud(4660, 566, 180, 12)

  // 明信片（蓝，不碰撞）：一阵风
  push(track, [pt(1690, 392), pt(1760, 368), pt(1830, 396), pt(1900, 366), pt(1960, 390)], 'postcard', 2.2)

  return track
}

export const DEMO_SPAWN = { x: 330, y: 642 }

/** 空白赛道：一小段下坡 + 缓冲平台，按下播放就能滑一小段 */
export function buildBlankTrack() {
  return [
    {
      id: 1,
      type: 'standard',
      width: 3.4,
      pts: smooth(
        [pt(180, 630), pt(420, 656), pt(700, 748), pt(980, 830), pt(1220, 858), pt(1420, 866)],
        10
      ),
    },
  ]
}
