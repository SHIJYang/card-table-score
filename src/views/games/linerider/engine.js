/**
 * Line Rider 复刻 —— 物理 / 轨道 / 相机引擎
 * 纯逻辑，不依赖 DOM，方便在 Node 中做物理回归测试。
 *
 * 关键还原点（对齐 linerider.com）：
 *  - 线条是「单面的」且有方向：左→右画出来的是地板（法线朝上），右→左是天花板。
 *    雪橇只碰撞黑面（法线所在的一侧），从彩色面穿过去不受影响。
 *  - 车体是一个由 4 个质点 + 5 根刚性约束组成的刚体，
 *    前后两个雪橇接触点分别碰撞，转弯 / 空翻是碰撞的自然结果。
 *  - 三种线型（与官网一致）：普通线（蓝，可碰撞）、加速线（红，可碰撞且沿切线加速）、
 *    风景线（绿，纯装饰不参与碰撞）。
 */

export const WORLD = { x: 0, y: 0, w: 5600, h: 3600 }

export const LINE_TYPES = {
  standard: {
    key: 'standard',
    label: '普通',
    en: 'NORMAL',
    color: '#3995fd', // 官网普通线 = Blue [57,149,253]
    width: 3.4,
    collide: true,
  },
  accelerate: {
    key: 'accelerate',
    label: '加速',
    en: 'ACCELERATION',
    color: '#fd4f38', // 官网加速线 = Red [253,79,56]
    width: 3.4,
    collide: true,
    accel: 2900,
  },
  scenery: {
    key: 'scenery',
    label: '风景',
    en: 'SCENERY',
    color: '#06a725', // 官网风景线 = Green [6,167,37]
    width: 2.6,
    collide: false,
  },
}

export const TOOLS = ['select', 'pencil', 'line', 'eraser', 'pan', 'zoom']

const GRAVITY = 2300
const SUBSTEPS = 8
const ITERATIONS = 5
const MAX_SPEED = 3800
const CELL = 96

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
const hypot = Math.hypot

let uid = 1

function makePoint(x, y, r, mass) {
  return { x, y, px: x, py: y, vx: 0, vy: 0, r, invMass: 1 / mass }
}

/** 造一个骑手：4 个质点（前雪橇、后雪橇、臀部、头），保持刚体 */
export function createRider(x, y) {
  const nose = makePoint(x + 14, y, 2.1, 1)
  const tail = makePoint(x - 14, y, 2.1, 1)
  const hip = makePoint(x + 1, y - 15, 5.2, 1.15)
  const head = makePoint(x, y - 29, 5.0, 0.55)
  const pts = [nose, tail, hip, head]

  const pairs = [
    [0, 1],
    [0, 2],
    [1, 2],
    [2, 3],
    [0, 3],
  ]
  const cons = pairs.map(([i, j]) => ({
    i,
    j,
    len: hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y),
  }))

  return { pts, cons, nose, tail, hip, head, angle: 0, contacts: 0, cx: x, cy: y, vx: 0, vy: 0 }
}

export class LineRiderGame {
  constructor(options = {}) {
    this.onEvent = options.onEvent || (() => {})

    this.strokes = []
    this._segIndex = null
    this._boundsDirty = true
    this.trackBBox = { x0: 0, y0: 0, x1: WORLD.w, y1: WORLD.h }

    this.spawn = { x: 450, y: 686 }
    this.tool = 'pencil'
    this.lineType = 'standard'
    this.lineWidth = 3.4
    this.showGrid = true
    this.mode = 'edit' // edit | playing | paused | finished
    this.timeScale = 1

    this.camera = { x: 470, y: 620, zoom: 1, tx: 470, ty: 620 }
    this.view = { w: 1280, h: 720 }

    this.rider = createRider(this.spawn.x, this.spawn.y)
    this.scarf = []

    this.undoStack = []
    this.redoStack = []

    this.stats = { speed: 0, maxSpeed: 0, time: 0, distance: 0, air: 0 }
    this.particles = []
    this.time = 0
    this._acc = 0
    this._stuck = 0
    this._stuckNotified = false
    this.follow = true
  }

  // ---------------------------------------------------------------- 轨道

  _invalidate() {
    this._segIndex = null
    this._boundsDirty = true
  }

  _buildIndex() {
    const segs = []
    let x0 = Infinity
    let y0 = Infinity
    let x1 = -Infinity
    let y1 = -Infinity
    for (const stroke of this.strokes) {
      const t = LINE_TYPES[stroke.type] || LINE_TYPES.standard
      if (!t.collide) continue
      const pts = stroke.pts
      for (let i = 0; i < pts.length - 1; i++) {
        const ax = pts[i].x
        const ay = pts[i].y
        const bx = pts[i + 1].x
        const by = pts[i + 1].y
        const dx = bx - ax
        const dy = by - ay
        const len = hypot(dx, dy)
        if (len < 0.01) continue
        // 黑面法线：方向向量顺时针旋转 90°（屏幕坐标 y 向下）
        const nx = dy / len
        const ny = -dx / len
        segs.push({
          ax,
          ay,
          bx,
          by,
          ex: dx,
          ey: dy,
          len2: dx * dx + dy * dy,
          len,
          nx,
          ny,
          type: stroke.type,
          stroke,
          radius: (stroke.width || t.width) * 0.5,
          ax0: Math.min(ax, bx),
          ax1: Math.max(ax, bx),
          ay0: Math.min(ay, by),
          ay1: Math.max(ay, by),
        })
        if (ax < x0) x0 = ax
        if (bx < x0) x0 = bx
        if (ax > x1) x1 = ax
        if (bx > x1) x1 = bx
        if (ay < y0) y0 = ay
        if (by < y0) y0 = by
        if (ay > y1) y1 = ay
        if (by > y1) y1 = by
      }
      for (const p of pts) {
        if (p.x < x0) x0 = p.x
        if (p.x > x1) x1 = p.x
        if (p.y < y0) y0 = p.y
        if (p.y > y1) y1 = p.y
      }
    }

    const grid = new Map()
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]
      const cx0 = Math.floor(s.ax0 / CELL)
      const cx1 = Math.floor(s.ax1 / CELL)
      const cy0 = Math.floor(s.ay0 / CELL)
      const cy1 = Math.floor(s.ay1 / CELL)
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const key = cx * 10007 + cy
          let arr = grid.get(key)
          if (!arr) grid.set(key, (arr = []))
          arr.push(i)
        }
      }
    }

    this._segIndex = { segs, grid }
    this.trackBBox = {
      x0: x0 === Infinity ? 0 : x0,
      y0: y0 === Infinity ? 0 : y0,
      x1: x1 === -Infinity ? WORLD.w : x1,
      y1: y1 === -Infinity ? WORLD.h : y1,
    }
  }

  _querySegments(bx0, by0, bx1, by1, out) {
    out.length = 0
    if (!this._segIndex) this._buildIndex()
    const { segs, grid } = this._segIndex
    const cx0 = Math.floor(bx0 / CELL)
    const cx1 = Math.floor(bx1 / CELL)
    const cy0 = Math.floor(by0 / CELL)
    const cy1 = Math.floor(by1 / CELL)
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const arr = grid.get(cx * 10007 + cy)
        if (!arr) continue
        for (let k = 0; k < arr.length; k++) {
          const s = segs[arr[k]]
          if (s.ax1 < bx0 || s.ax0 > bx1 || s.ay1 < by0 || s.ay0 > by1) continue
          out.push(s)
        }
      }
    }
    return out
  }

  // ---------------------------------------------------------------- 编辑

  snapshot() {
    this.undoStack.push(JSON.stringify(this.strokes))
    if (this.undoStack.length > 40) this.undoStack.shift()
    this.redoStack.length = 0
  }

  undo() {
    if (!this.undoStack.length) return false
    this.redoStack.push(JSON.stringify(this.strokes))
    this.strokes = JSON.parse(this.undoStack.pop())
    this._invalidate()
    return true
  }

  redo() {
    if (!this.redoStack.length) return false
    this.undoStack.push(JSON.stringify(this.strokes))
    this.strokes = JSON.parse(this.redoStack.pop())
    this._invalidate()
    return true
  }

  clearTrack() {
    if (!this.strokes.length) return
    this.snapshot()
    this.strokes = []
    this._invalidate()
  }

  addStroke(points, type = this.lineType, width = this.lineWidth) {
    if (!points || points.length < 2) return null
    const pts = densify(points, 9)
    const stroke = { id: uid++, type, width, pts }
    this.strokes.push(stroke)
    this._invalidate()
    return stroke
  }

  loadStrokes(strokes) {
    // 兼容旧存档：明信片线（已移除）映射为风景线，标准线沿用为普通线
    const remap = { postcard: 'scenery', standard: 'standard' }
    this.strokes = (strokes || []).map((s) => {
      const type = remap[s.type] || s.type
      return {
        id: uid++,
        type: LINE_TYPES[type] ? type : 'standard',
        width: s.width || 3.4,
        pts: s.pts.map((p) => ({ x: p.x, y: p.y })),
      }
    })
    this._invalidate()
    this.undoStack.length = 0
    this.redoStack.length = 0
  }

  eraseAt(x, y, radius = 14) {
    let touched = false
    const next = []
    for (const stroke of this.strokes) {
      const pts = stroke.pts
      let run = []
      const flush = () => {
        if (run.length > 1) next.push({ ...stroke, id: uid++, pts: run })
        run = []
      }
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]
        const b = pts[i + 1]
        if (distToSeg(x, y, a, b) <= radius) {
          touched = true
          flush()
        } else {
          if (!run.length) run.push(a)
          run.push(b)
        }
      }
      flush()
    }
    if (touched) {
      this.strokes = next
      this._invalidate()
    }
    return touched
  }

  // ---------------------------------------------------------------- 坐标

  setViewport(w, h) {
    this.view.w = w
    this.view.h = h
  }

  screenToWorld(sx, sy) {
    const c = this.camera
    return {
      x: (sx - this.view.w / 2) / c.zoom + c.x,
      y: (sy - this.view.h / 2) / c.zoom + c.y,
    }
  }

  worldToScreen(wx, wy) {
    const c = this.camera
    return {
      x: (wx - c.x) * c.zoom + this.view.w / 2,
      y: (wy - c.y) * c.zoom + this.view.h / 2,
    }
  }

  panBy(dxScreen, dyScreen) {
    this.follow = false
    this.camera.tx -= dxScreen / this.camera.zoom
    this.camera.ty -= dyScreen / this.camera.zoom
    this.clampCamera()
  }

  zoomAt(sx, sy, factor) {
    const c = this.camera
    const before = this.screenToWorld(sx, sy)
    c.zoom = clamp(c.zoom * factor, 0.25, 3.2)
    const after = this.screenToWorld(sx, sy)
    const dx = before.x - after.x
    const dy = before.y - after.y
    c.tx += dx
    c.ty += dy
    c.x += dx
    c.y += dy
    this.clampCamera()
  }

  clampCamera() {
    const c = this.camera
    const halfW = this.view.w / 2 / c.zoom
    const halfH = this.view.h / 2 / c.zoom
    const pad = 220
    const x0 = WORLD.x - pad + halfW
    const x1 = WORLD.x + WORLD.w + pad - halfW
    const y0 = WORLD.y - pad + halfH
    const y1 = WORLD.y + WORLD.h + pad - halfH
    if (x0 < x1) c.tx = clamp(c.tx, x0, x1)
    if (y0 < y1) c.ty = clamp(c.ty, y0, y1)
  }

  // ---------------------------------------------------------------- 播放

  reset() {
    this.rider = createRider(this.spawn.x, this.spawn.y)
    this.scarf = []
    this.particles.length = 0
    this._placeOnGround()
    this.stats = { speed: 0, maxSpeed: 0, time: 0, distance: 0, air: 0 }
    this.time = 0
    this._acc = 0
    this._stuck = 0
    this.mode = 'edit'
    this.follow = true
    this._stuckNotified = false
    this.camera.zoom = this.camera.zoom || 1
    this.camera.tx = this.spawn.x
    this.camera.ty = this.spawn.y - 40
    this.clampCamera()
  }

  /** 把骑手摆到起点下方的地面上（按其坡度贴住），避免「悬空」 */
  _placeOnGround() {
    const r = this.rider
    const sx = this.spawn.x
    const sy = this.spawn.y
    if (!this._segIndex) this._buildIndex()
    const segs = this._segIndex.segs

    let best = null
    let bestGap = Infinity
    for (const s of segs) {
      const minX = Math.min(s.ax, s.bx)
      const maxX = Math.max(s.ax, s.bx)
      if (sx < minX - 1 || sx > maxX + 1) continue
      const t = (sx - s.ax) / (s.ex || 1e-6)
      if (t < 0 || t > 1) continue
      const gy = s.ay + (s.by - s.ay) * t
      const gap = gy - sy
      if (gap < -4) continue
      if (gap < bestGap) {
        bestGap = gap
        best = { s, gy }
      }
    }
    if (!best || bestGap > 150) return

    const a = Math.atan2(best.s.ey, best.s.ex)
    const nx = Math.sin(a)
    const ny = -Math.cos(a)
    const ca = Math.cos(a)
    const sa = Math.sin(a)
    const radius = r.pts[0].r + (best.s.radius || 2.4)
    const cx = sx + nx * radius
    const cy = best.gy + ny * radius
    const rest = [
      [14, 0],
      [-14, 0],
      [1, -15],
      [0, -29],
    ]
    r.pts.forEach((p, i) => {
      const [lx, ly] = rest[i]
      p.x = cx + (lx * ca - ly * sa)
      p.y = cy + (lx * sa + ly * ca)
      p.px = p.x
      p.py = p.y
      p.vx = 0
      p.vy = 0
    })
    r.cx = cx
    r.cy = cy
    r.vx = 0
    r.vy = 0
    r.angle = a
  }

  play() {
    if (this.mode === 'playing') return
    if (this.mode === 'finished') this.reset()
    this.mode = 'playing'
    this.follow = true
    this.onEvent('play')
  }

  pause() {
    if (this.mode !== 'playing') return
    this.mode = 'paused'
    this.onEvent('pause')
  }

  togglePlay() {
    if (this.mode === 'playing') this.pause()
    else this.play()
  }

  // ---------------------------------------------------------------- 主循环

  update(dt) {
    dt = Math.min(dt, 0.05)
    const scale = this.timeScale
    if (this.mode === 'playing') {
      this._acc += dt * scale
      const FIXED = 1 / 60
      let guard = 0
      while (this._acc >= FIXED && guard++ < 4) {
        this._step(FIXED)
        this._acc -= FIXED
      }
      this._updateCamera(dt)
    } else {
      this._acc = 0
    }
    this._updateParticles(dt)
    this.camera.x += (this.camera.tx - this.camera.x) * Math.min(1, dt * 10)
    this.camera.y += (this.camera.ty - this.camera.y) * Math.min(1, dt * 10)
  }

  _updateCamera(dt) {
    const r = this.rider
    if (this.mode === 'playing') {
      const look = r.vx * 0.16
      this.camera.tx = r.cx + clamp(look, -180, 260)
      this.camera.ty = r.cy - 30 + clamp(r.vy * 0.06, -40, 90)
      this.clampCamera()
    }
  }

  _step(h) {
    const r = this.rider
    const pts = r.pts

    // 1. 积分
    for (const p of pts) {
      p.px = p.x
      p.py = p.y
      p.vy += GRAVITY * h
      p.vx *= 0.9995
      p.vy *= 0.9995
      const sp = hypot(p.vx, p.vy)
      if (sp > MAX_SPEED) {
        p.vx *= MAX_SPEED / sp
        p.vy *= MAX_SPEED / sp
      }
      p.x += p.vx * h
      p.y += p.vy * h
    }

    // 2. 迭代：约束 + 碰撞
    let contacts = 0
    for (let it = 0; it < ITERATIONS; it++) {
      this._solveConstraints()
      contacts = this._collide(h, it === ITERATIONS - 1)
    }

    // 3. 由位置差反推速度（碰撞会自然抹掉法向速度）
    for (const p of pts) {
      p.vx = (p.x - p.px) / h
      p.vy = (p.y - p.py) / h
    }

    // 4. 摩擦 + 加速线
    this._applyContacts(h)

    // 5. 刚体统计
    const cx = (r.nose.x + r.tail.x) * 0.5
    const cy = (r.nose.y + r.tail.y) * 0.5
    r.vx = ((cx - r.cx) / h) * 0.5 + r.vx * 0.5
    r.vy = ((cy - r.cy) / h) * 0.5 + r.vy * 0.5
    r.cx = cx
    r.cy = cy
    r.angle = Math.atan2(r.nose.y - r.tail.y, r.nose.x - r.tail.x)
    r.contacts = contacts

    // 6. 统计
    const speed = hypot(r.vx, r.vy)
    this.stats.time += h
    this.stats.speed = speed
    if (speed > this.stats.maxSpeed) this.stats.maxSpeed = speed
    this.stats.distance += speed * h
    if (!contacts) this.stats.air += h
    this.time += h

    // 7. 状态判定
    if (cy > WORLD.y + WORLD.h + 600 || Math.abs(cx) > 20000) {
      this.mode = 'finished'
      this.follow = false
      this.camera.tx = this.spawn.x + 220
      this.camera.ty = this.spawn.y + 60
      this.clampCamera()
      if (!this._silent) this.onEvent('lost')
    } else if (speed < 26 && contacts > 0) {
      this._stuck += h
      if (this._stuck > 1.8 && !this._stuckNotified) {
        this._stuckNotified = true
        if (!this._silent) this.onEvent('stuck')
      }
    } else {
      this._stuck = 0
      if (speed > 90) this._stuckNotified = false
    }

    // 8. 围巾跟随
    this.scarf.push({ x: r.head.x, y: r.head.y })
    if (this.scarf.length > 26) this.scarf.shift()

    // 9. 雪雾
    if (contacts && speed > 520) {
      const p = Math.random() < 0.5 ? r.nose : r.tail
      if (this.particles.length < 160) {
        this.particles.push({
          x: p.x + (Math.random() - 0.5) * 8,
          y: p.y,
          vx: -r.vx * 0.06 + (Math.random() - 0.5) * 60,
          vy: -Math.random() * 70,
          life: 0.45,
          ttl: 0.45,
          r: Math.random() * 1.8 + 0.6,
          kind: 'snow',
        })
      }
    }
  }

  _solveConstraints() {
    const pts = this.rider.pts
    const cons = this.rider.cons
    for (let k = 0; k < cons.length; k++) {
      const c = cons[k]
      const a = pts[c.i]
      const b = pts[c.j]
      let dx = b.x - a.x
      let dy = b.y - a.y
      const d = hypot(dx, dy) || 1e-6
      const diff = (d - c.len) / d
      const w = a.invMass + b.invMass
      const corr = diff / w
      a.x += dx * corr * a.invMass
      a.y += dy * corr * a.invMass
      b.x -= dx * corr * b.invMass
      b.y -= dy * corr * b.invMass
    }
  }

  _collide(h, record) {
    const pts = this.rider.pts
    const hits = []
    const near = []
    let count = 0
    for (const p of pts) {
      const bx0 = Math.min(p.px, p.x) - p.r - 4
      const bx1 = Math.max(p.px, p.x) + p.r + 4
      const by0 = Math.min(p.py, p.y) - p.r - 4
      const by1 = Math.max(p.py, p.y) + p.r + 4
      this._querySegments(bx0, by0, bx1, by1, near)

      for (let i = 0; i < near.length; i++) {
        const s = near[i]
        const r = p.r + s.radius
        // 有符号距离（正数 = 黑面一侧）
        const sNow = (p.x - s.ax) * s.nx + (p.y - s.ay) * s.ny
        if (sNow > r + 0.6 || sNow < -r * 4) continue

        const sPrev = (p.px - s.ax) * s.nx + (p.py - s.ay) * s.ny
        // 只从黑面进入时才碰撞；从彩色面穿过不管
        if (sPrev < sNow - 0.0001) continue

        // 已经贴在线上：只算接触，不推
        if (sNow >= r) {
          if (record) {
            hits.push({ seg: s, nx: s.nx, ny: s.ny, tx: s.ex / s.len, ty: s.ey / s.len, t: 0, p })
          }
          count++
          continue
        }

        // 线段范围内的投影
        let t = ((p.x - s.ax) * s.ex + (p.y - s.ay) * s.ey) / s.len2
        if (t < -0.02 || t > 1.02) {
          // 端点附近用径向法线
          const ex = p.x - (t < 0 ? s.ax : s.bx)
          const ey = p.y - (t < 0 ? s.ay : s.by)
          const d = hypot(ex, ey)
          if (d > r || d < 1e-5) continue
          const nx = ex / d
          const ny = ey / d
          if (nx * s.nx + ny * s.ny <= 0) continue
          const push = r - d
          p.x += nx * push
          p.y += ny * push
          if (record) hits.push({ seg: s, nx, ny, tx: -ny, ty: nx, t, p })
          count++
          continue
        }

        const push = r - sNow
        p.x += s.nx * push
        p.y += s.ny * push
        if (record) {
          hits.push({ seg: s, nx: s.nx, ny: s.ny, tx: s.ex / s.len, ty: s.ey / s.len, t, p })
        }
        count++
      }
    }
    this._hits = hits
    if (record) this.rider.contacts = count
    return count
  }

  _applyContacts(h) {
    const r = this.rider
    const hits = this._hits || []
    const pts = r.pts
    for (const hit of hits) {
      const p = hit.p
      const idx = pts.indexOf(p)
      const isBody = idx === 2 || idx === 3
      const fr = isBody ? 0.02 : 0.00025 // 每子步损失的切向比例（身体比较涩）
      const vt = p.vx * hit.tx + p.vy * hit.ty
      p.vx -= vt * fr * hit.tx
      p.vy -= vt * fr * hit.ty

      if (hit.seg.type === 'accelerate' && !isBody) {
        const dir = vt >= 0 ? 1 : -1
        const a = LINE_TYPES.accelerate.accel * h
        p.vx += hit.tx * dir * a
        p.vy += hit.ty * dir * a
        if (this.particles.length < 160) {
          this.particles.push({
            x: p.x,
            y: p.y,
            vx: -hit.tx * dir * 120 + (Math.random() - 0.5) * 60,
            vy: -hit.ty * dir * 120 - Math.random() * 60,
            life: 0.4,
            ttl: 0.4,
            r: Math.random() * 1.6 + 0.8,
            kind: 'boost',
          })
        }
      }
    }
  }

  _updateParticles(dt) {
    const list = this.particles
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i]
      p.life -= dt
      if (p.life <= 0) {
        list.splice(i, 1)
        continue
      }
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.vy += 260 * dt
      p.vx *= 0.97
    }
  }

  // ---------------------------------------------------------------- 工具

  setTool(tool) {
    this.tool = tool
  }

  getStats() {
    return {
      speed: this.stats.speed,
      maxSpeed: this.stats.maxSpeed,
      time: this.stats.time,
      distance: this.stats.distance,
      air: this.stats.air,
      mode: this.mode,
    }
  }
}

/** 把折线按最大间距加密，方便擦除与碰撞 */
export function densify(points, maxLen = 9) {
  if (points.length < 2) return points.slice()
  const out = [points[0]]
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    const d = hypot(b.x - a.x, b.y - a.y)
    if (d <= maxLen || d < 0.001) {
      out.push(b)
      continue
    }
    const n = Math.min(64, Math.ceil(d / maxLen))
    for (let k = 1; k <= n; k++) {
      out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n })
    }
  }
  return out
}

/** Ramer–Douglas–Peucker 简化 */
export function simplify(points, eps = 0.7) {
  if (points.length < 3) return points
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const stack = [[0, points.length - 1]]
  while (stack.length) {
    const [s, e] = stack.pop()
    let maxD = 0
    let idx = -1
    const a = points[s]
    const b = points[e]
    for (let i = s + 1; i < e; i++) {
      const d = distToSeg(points[i].x, points[i].y, a, b)
      if (d > maxD) {
        maxD = d
        idx = i
      }
    }
    if (maxD > eps && idx > 0) {
      keep[idx] = 1
      stack.push([s, idx], [idx, e])
    }
  }
  const out = []
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i])
  return out
}

export function distToSeg(px, py, a, b) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  if (len2 < 1e-6) return hypot(px - a.x, py - a.y)
  let t = ((px - a.x) * dx + (py - a.y) * dy) / len2
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return hypot(px - (a.x + dx * t), py - (a.y + dy * t))
}
