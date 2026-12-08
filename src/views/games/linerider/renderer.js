/**
 * Line Rider 复刻 —— Canvas 渲染层
 */
import { LINE_TYPES, WORLD } from './engine.js'

const ORDER = ['scenery', 'postcard', 'standard', 'accelerate']

/** 雪橇踏板上某 x 对应的 y */
function deckY(tail, nose, x) {
  const t = (x - tail.x) / Math.max(0.001, nose.x - tail.x)
  return tail.y + (nose.y - tail.y) * t
}

function bbox(stroke) {
  if (stroke._bb) return stroke._bb
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const p of stroke.pts) {
    if (p.x < x0) x0 = p.x
    if (p.x > x1) x1 = p.x
    if (p.y < y0) y0 = p.y
    if (p.y > y1) y1 = p.y
  }
  stroke._bb = { x0, y0, x1, y1 }
  return stroke._bb
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d', { alpha: false })
    this.dpr = Math.min(window.devicePixelRatio || 1, 2)
    this.gridPattern = null
    this.time = 0
  }

  resize(w, h) {
    this.w = w
    this.h = h
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    if (this.dpr !== dpr) {
      this.dpr = dpr
      this.gridPattern = null
    }
    this.canvas.width = Math.max(1, Math.round(w * this.dpr))
    this.canvas.height = Math.max(1, Math.round(h * this.dpr))
    this.canvas.style.width = `${w}px`
    this.canvas.style.height = `${h}px`
  }

  _makeGrid() {
    // tile 用整数「设备像素」：配合 draw() 里对齐到整数像素的偏移，
    // 避免 pattern 被亚像素重采样（那会让网格点在相机移动时闪烁）。
    const tile = Math.max(8, Math.round(28 * this.dpr))
    const c = document.createElement('canvas')
    c.width = tile
    c.height = tile
    const g = c.getContext('2d')
    g.fillStyle = 'rgba(23,26,32,0.15)'
    g.beginPath()
    g.arc(tile / 2, tile / 2, Math.max(1, 1.15 * this.dpr), 0, Math.PI * 2)
    g.fill()
    this.gridPattern = this.ctx.createPattern(c, 'repeat')
    this.gridTile = tile
  }

  draw(game, extra = {}) {
    const ctx = this.ctx
    const { w, h } = this
    const cam = game.camera
    const t = (this.time += 1 / 60)

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.fillStyle = '#f3f4f6'
    ctx.fillRect(0, 0, w, h)

    // ---- 点阵网格（屏幕空间，随相机平移）
    // 在设备像素坐标系里画，并把偏移取整：pattern 只落在整数像素上，
    // 相机平滑跟随时点阵跟着整数像素走，不会因亚像素采样而闪烁。
    if (game.showGrid) {
      if (!this.gridPattern) this._makeGrid()
      const dpr = this.dpr
      const tile = this.gridTile
      const W = this.canvas.width
      const H = this.canvas.height
      // 世界原点在屏幕上的设备像素位置
      const px = W / 2 - cam.x * cam.zoom * dpr
      const py = H / 2 - cam.y * cam.zoom * dpr
      // pattern 原点取整到整数设备像素，并回退一个 tile 保证覆盖左上角
      const mod = (v) => ((v % tile) + tile) % tile
      const tx = mod(Math.round(px - tile / 2)) - tile
      const ty = mod(Math.round(py - tile / 2)) - tile
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.translate(tx, ty)
      ctx.fillStyle = this.gridPattern
      ctx.fillRect(0, 0, W + tile * 2, H + tile * 2)
      ctx.restore()
    }

    // ---- 世界坐标
    ctx.save()
    ctx.translate(w / 2, h / 2)
    ctx.scale(cam.zoom, cam.zoom)
    ctx.translate(-cam.x, -cam.y)

    const view = {
      x0: cam.x - w / 2 / cam.zoom - 40,
      x1: cam.x + w / 2 / cam.zoom + 40,
      y0: cam.y - h / 2 / cam.zoom - 40,
      y1: cam.y + h / 2 / cam.zoom + 40,
    }

    this._drawWorldBounds(ctx)

    // ---- 线条
    for (const type of ORDER) {
      for (const stroke of game.strokes) {
        if (stroke.type !== type) continue
        const b = bbox(stroke)
        if (b.x1 < view.x0 || b.x0 > view.x1 || b.y1 < view.y0 || b.y0 > view.y1) continue
        this._drawStroke(ctx, stroke, type)
      }
    }

    // ---- 正在画的线
    if (extra.preview && extra.preview.pts.length > 1) {
      this._drawStroke(
        ctx,
        { pts: extra.preview.pts, width: extra.preview.width },
        extra.preview.type,
        0.9
      )
      const last = extra.preview.pts[extra.preview.pts.length - 1]
      ctx.fillStyle = LINE_TYPES[extra.preview.type].color
      ctx.beginPath()
      ctx.arc(last.x, last.y, 3.2 / cam.zoom + 1, 0, Math.PI * 2)
      ctx.fill()
    }

    // ---- 骑手
    if (game.mode !== 'edit' || game.rider) this._drawRider(ctx, game, t)

    // ---- 粒子
    for (const p of game.particles) {
      const a = Math.max(0, p.life / p.ttl)
      if (p.kind === 'boost') ctx.fillStyle = `rgba(253,79,56,${a * 0.9})`
      else ctx.fillStyle = `rgba(255,255,255,${a * 0.95})`
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.r * (p.kind === 'boost' ? 1 : 1 + (1 - a) * 0.8), 0, Math.PI * 2)
      ctx.fill()
    }

    ctx.restore()

    // ---- 起点标记（仅选择工具时出现，屏幕空间固定大小）
    if (game.tool === 'select' && game.mode !== 'playing') {
      const sp = game.worldToScreen(game.spawn.x, game.spawn.y)
      ctx.save()
      ctx.strokeStyle = 'rgba(253,79,56,0.85)'
      ctx.fillStyle = '#fd4f38'
      ctx.lineWidth = 1.5
      ctx.setLineDash([3, 4])
      ctx.beginPath()
      ctx.moveTo(sp.x, sp.y - 46)
      ctx.lineTo(sp.x, sp.y - 14)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.beginPath()
      ctx.moveTo(sp.x - 5.5, sp.y - 18)
      ctx.lineTo(sp.x + 5.5, sp.y - 18)
      ctx.lineTo(sp.x, sp.y - 8)
      ctx.closePath()
      ctx.fill()
      ctx.font = '600 10px Lato, sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText('起点', sp.x, sp.y - 52)
      ctx.restore()
    }

    // ---- 橡皮擦光圈（屏幕空间）
    if (extra.eraser) {
      ctx.beginPath()
      ctx.arc(extra.eraser.sx, extra.eraser.sy, extra.eraser.r * cam.zoom, 0, Math.PI * 2)
      ctx.strokeStyle = 'rgba(21,23,28,0.35)'
      ctx.lineWidth = 1.5
      ctx.stroke()
      ctx.fillStyle = 'rgba(21,23,28,0.05)'
      ctx.fill()
    }

    // ---- 取景边缘光晕
    const grad = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.5, w / 2, h / 2, Math.max(w, h) * 0.82)
    grad.addColorStop(0, 'rgba(243,244,246,0)')
    grad.addColorStop(1, 'rgba(198,203,212,0.22)')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, w, h)
  }

  _drawWorldBounds(ctx) {
    ctx.save()
    ctx.strokeStyle = 'rgba(21,23,28,0.10)'
    ctx.lineWidth = 2
    ctx.setLineDash([14, 16])
    ctx.strokeRect(WORLD.x, WORLD.y, WORLD.w, WORLD.h)
    ctx.restore()
  }

  _drawStroke(ctx, stroke, type, alpha = 1) {
    const t = LINE_TYPES[type] || LINE_TYPES.standard
    const pts = stroke.pts
    if (!pts || pts.length < 2) return
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    // 线条背面的浅色「厚度」，用来提示单面方向
    if (t.collide) {
      ctx.beginPath()
      ctx.moveTo(pts[0].x, pts[0].y + 1.6)
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y + 1.6)
      ctx.strokeStyle = 'rgba(21,23,28,0.10)'
      ctx.lineWidth = (stroke.width || t.width) + 1.2
      ctx.stroke()
    }

    ctx.beginPath()
    ctx.moveTo(pts[0].x, pts[0].y)
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y)
    ctx.strokeStyle = t.color
    ctx.lineWidth = stroke.width || t.width
    ctx.globalAlpha = alpha * (type === 'scenery' ? 0.75 : 1)
    ctx.stroke()
    ctx.restore()
  }

  _drawRider(ctx, game, t) {
    const r = game.rider
    if (!r) return
    const { nose, tail, hip, head } = r
    const black = '#15171c'

    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    // 雪橇：一根滑轨 + 前端上翘 + 踏板 + 立柱 + 车把
    ctx.strokeStyle = black
    ctx.lineWidth = 2.2
    ctx.beginPath()
    ctx.moveTo(tail.x, tail.y)
    ctx.lineTo(nose.x - 5, nose.y)
    ctx.quadraticCurveTo(nose.x + 3, nose.y - 0.5, nose.x + 2, nose.y - 5.4)
    ctx.stroke()

    // 踏板
    ctx.lineWidth = 1.8
    ctx.beginPath()
    ctx.moveTo(tail.x + 3, tail.y - 3.2)
    ctx.lineTo(nose.x - 3, nose.y - 3.2)
    ctx.stroke()

    // 立柱
    ctx.lineWidth = 1.5
    for (const sxp of [tail.x + 5, nose.x - 5]) {
      ctx.beginPath()
      ctx.moveTo(sxp, deckY(tail, nose, sxp) - 0.8)
      ctx.lineTo(sxp, deckY(tail, nose, sxp) - 3.2)
      ctx.stroke()
    }

    // 车把
    ctx.lineWidth = 1.9
    ctx.beginPath()
    ctx.moveTo(nose.x - 4, nose.y - 3.2)
    ctx.lineTo(nose.x - 5.5, nose.y - 8)
    ctx.stroke()

    // 腿：臀部 → 膝 → 脚（蹲在雪橇上）
    const footX = tail.x + 15
    const footY = tail.y - 3.4
    const kneeX = hip.x + 5.5
    const kneeY = (hip.y + footY) / 2 + 1.5
    ctx.lineWidth = 2.2
    ctx.beginPath()
    ctx.moveTo(hip.x, hip.y)
    ctx.lineTo(kneeX, kneeY)
    ctx.lineTo(footX, footY)
    ctx.stroke()
    ctx.lineWidth = 1.6
    ctx.beginPath()
    ctx.moveTo(hip.x - 1, hip.y + 0.6)
    ctx.lineTo(kneeX - 1.6, kneeY + 1.6)
    ctx.lineTo(footX - 2.4, footY + 0.6)
    ctx.stroke()

    // 躯干
    const shX = hip.x + (head.x - hip.x) * 0.58
    const shY = hip.y + (head.y - hip.y) * 0.58
    ctx.lineWidth = 2.5
    ctx.beginPath()
    ctx.moveTo(hip.x, hip.y)
    ctx.lineTo(shX, shY)
    ctx.stroke()

    // 手臂：肩 → 车把
    ctx.lineWidth = 1.9
    ctx.beginPath()
    ctx.moveTo(shX, shY)
    ctx.quadraticCurveTo(shX + 6, shY - 2.6, nose.x - 5, nose.y - 7.4)
    ctx.stroke()

    // 头：实心 + 护目镜
    const ang = Math.atan2(shY - head.y, shX - head.x)
    ctx.save()
    ctx.translate(head.x, head.y)
    ctx.rotate(ang + Math.PI / 2)
    ctx.fillStyle = black
    ctx.beginPath()
    ctx.arc(0, 0, 3.1, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#fff'
    ctx.beginPath()
    ctx.ellipse(0.4, 0.9, 1.9, 0.95, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#fd4f38'
    ctx.beginPath()
    ctx.ellipse(0.6, 0.9, 0.75, 0.75, 0, 0, Math.PI * 2)
    ctx.fill()
    // 帽檐
    ctx.strokeStyle = black
    ctx.lineWidth = 1.6
    ctx.beginPath()
    ctx.moveTo(-1.2, -2.4)
    ctx.lineTo(3, -3.4)
    ctx.stroke()
    ctx.restore()

    // 围巾：从后脑勺向后飘的彩色圆点
    const len = Math.hypot(nose.x - tail.x, nose.y - tail.y) || 1
    const dx = (nose.x - tail.x) / len
    const dy = (nose.y - tail.y) / len
    const colors = ['#3995fd', '#06a725', '#fd4f38', '#ffb020']
    const neckX = head.x * 0.45 + shX * 0.55
    const neckY = head.y * 0.45 + shY * 0.55
    for (let k = 0; k < 4; k++) {
      const back = 4.2 + k * 3.1
      const wave = Math.sin(t * 7 - k * 0.9) * (0.7 + k * 0.6)
      const px = neckX - dx * back - dy * wave
      const py = neckY - dy * back + dx * wave
      ctx.fillStyle = colors[k]
      ctx.beginPath()
      ctx.arc(px, py, 2.2 - k * 0.22, 0, Math.PI * 2)
      ctx.fill()
    }

    ctx.restore()
  }
}
