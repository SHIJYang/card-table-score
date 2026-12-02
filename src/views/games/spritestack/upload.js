/**
 * 自定义正交视图上传：
 * 读取本地图片 → 去背景 / 裁边 / 方向归一化 / 轻度量化 →
 * 按 SIDE 高度统一重采样成 TOP(L×W) / SIDE(H×L) / FRONT(H×W) / BACK(H×W) 四张雕刻输入。
 *
 * 处理要点：
 *  - 背景可能是纯色、带噪点的近纯色、顶部浅色渐变加底部阴影线；
 *    逐行采样左右边缘作为该行背景基准，从四边泛洪，能同时吃掉渐变与阴影。
 *  - AI 生成图常带几千万种抗锯齿色，做轻度量化后体素色块更干净、自发光判断更稳定。
 *  - SIDE / TOP 的车头方向不固定：侧视用头灯(白)/尾灯(红)判断，
 *    俯视用座舱玻璃沿长轴的位置与侧视对齐，统一到
 *    TOP 前向朝下、SIDE 前向朝左的雕刻约定；界面仍可手动旋转 / 翻转兜底。
 */

const MAX_SOURCE = 420
const BG_TOLERANCE = 26
const ALPHA_THRESHOLD = 128
const QUANT_BITS = 5 // 每通道 32 级

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)

export function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    if (!file || (file.type && !file.type.startsWith('image/'))) {
      reject(new Error('not-an-image'))
      return
    }
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('decode-failed'))
    }
    img.src = url
  })
}

/**
 * 把图片转成「像素颜色数组 + 裁切后的尺寸」。
 * @param {HTMLImageElement} img
 * @param {{rotation?:number,flipX?:boolean}} adjust 手动方向修正
 */
export function extractViewSource(img, adjust = {}) {
  const iw = img.naturalWidth || img.width
  const ih = img.naturalHeight || img.height
  if (!iw || !ih) throw new Error('empty-image')

  const scale = Math.min(1, MAX_SOURCE / Math.max(iw, ih))
  const w = Math.max(1, Math.round(iw * scale))
  const h = Math.max(1, Math.round(ih * scale))

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.imageSmoothingEnabled = true
  ctx.drawImage(img, 0, 0, w, h)
  const data = ctx.getImageData(0, 0, w, h).data

  let source = extractSourceFromPixels(data, w, h)
  source = applyAdjustment(source, adjust)
  return source
}

/**
 * 纯函数版本：便于单测，不依赖 canvas。
 * @param {Uint8ClampedArray|Uint8Array|number[]} data RGBA
 * @param {{quantize?:boolean}} options
 */
export function extractSourceFromPixels(data, w, h, options = {}) {
  if (!w || !h || !data || data.length < w * h * 4) throw new Error('empty-image')

  let transparent = 0
  for (let p = 3; p < data.length; p += 4) {
    if (data[p] < 250) transparent++
  }

  const mask = new Uint8Array(w * h) // 1 = 背景

  if (transparent > w * h * 0.01) {
    for (let i = 0; i < mask.length; i++) {
      mask[i] = data[i * 4 + 3] >= ALPHA_THRESHOLD ? 0 : 1
    }
  } else {
    removeOpaqueBackground(data, w, h, mask)
  }

  // 去掉孤立噪点：小于 3 像素且四周几乎没有同色的前景块丢弃
  removeSpeckles(data, w, h, mask)

  // 裁掉四周空白
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]) continue
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (maxX < minX || maxY < minY) throw new Error('no-foreground')

  const bw = maxX - minX + 1
  const bh = maxY - minY + 1
  const colors = new Int32Array(bw * bh)
  const quantize = options.quantize !== false
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const src = (minY + y) * w + (minX + x)
      if (mask[src]) continue
      const p = src * 4
      const r = data[p]
      const g = data[p + 1]
      const b = data[p + 2]
      // 量化仍保持 24bit 颜色格式（每通道保留高 5 位），后续 carve/render 无需改格式。
      colors[y * bw + x] = quantize
        ? (((r >> (8 - QUANT_BITS)) << (8 - QUANT_BITS)) << 16) |
          (((g >> (8 - QUANT_BITS)) << (8 - QUANT_BITS)) << 8) |
          ((b >> (8 - QUANT_BITS)) << (8 - QUANT_BITS))
        : (r << 16) | (g << 8) | b
    }
  }

  return { w: bw, h: bh, colors }
}

/** 逐行估计边缘背景色，从四条边泛洪；能吃掉渐变与底部阴影线。 */
function removeOpaqueBackground(data, w, h, mask) {
  const rowBg = new Float32Array(h * 3)
  for (let y = 0; y < h; y++) {
    let r = 0
    let g = 0
    let b = 0
    let n = 0
    const sample = [0, 1, 2, w - 3, w - 2, w - 1]
    for (const x of sample) {
      if (x < 0 || x >= w) continue
      const p = (y * w + x) * 4
      r += data[p]
      g += data[p + 1]
      b += data[p + 2]
      n++
    }
    rowBg[y * 3] = r / n
    rowBg[y * 3 + 1] = g / n
    rowBg[y * 3 + 2] = b / n
  }

  const queue = new Int32Array(w * h)
  let head = 0
  let tail = 0
  const isBgNear = (x, y, tol) => {
    const p = (y * w + x) * 4
    const b = y * 3
    return (
      Math.abs(data[p] - rowBg[b]) <= tol &&
      Math.abs(data[p + 1] - rowBg[b + 1]) <= tol &&
      Math.abs(data[p + 2] - rowBg[b + 2]) <= tol
    )
  }
  const push = (x, y, tol) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return
    const i = y * w + x
    if (mask[i]) return
    if (!isBgNear(x, y, tol)) return
    mask[i] = 1
    queue[tail++] = i
  }

  for (let x = 0; x < w; x++) {
    push(x, 0, BG_TOLERANCE)
    push(x, h - 1, BG_TOLERANCE)
  }
  for (let y = 0; y < h; y++) {
    push(0, y, BG_TOLERANCE)
    push(w - 1, y, BG_TOLERANCE)
  }
  while (head < tail) {
    const i = queue[head++]
    const x = i % w
    const y = (i / w) | 0
    push(x - 1, y, BG_TOLERANCE - 4)
    push(x + 1, y, BG_TOLERANCE - 4)
    push(x, y - 1, BG_TOLERANCE - 4)
    push(x, y + 1, BG_TOLERANCE - 4)
  }

  // 兜底：若几乎整张图仍被判为前景，说明背景不是边缘色（例如全幅渐变），
  // 改用全局出现频率最高的颜色作为背景再泛洪一次。
  let fg = 0
  for (let i = 0; i < mask.length; i++) if (!mask[i]) fg++
  if (fg / mask.length > 0.9) {
    const buckets = new Map()
    for (let i = 0; i < mask.length; i++) {
      const p = i * 4
      const key = ((data[p] >> 3) << 10) | ((data[p + 1] >> 3) << 5) | (data[p + 2] >> 3)
      buckets.set(key, (buckets.get(key) || 0) + 1)
    }
    let bgKey = 0
    let best = -1
    for (const [k, c] of buckets) {
      if (c > best) {
        best = c
        bgKey = k
      }
    }
    const br = ((bgKey >> 10) & 31) << 3
    const bg = ((bgKey >> 5) & 31) << 3
    const bb = (bgKey & 31) << 3
    head = 0
    tail = 0
    mask.fill(0)
    const push2 = (x, y) => {
      if (x < 0 || x >= w || y < 0 || y >= h) return
      const i = y * w + x
      if (mask[i]) return
      const p = i * 4
      if (
        Math.abs(data[p] - br) > BG_TOLERANCE ||
        Math.abs(data[p + 1] - bg) > BG_TOLERANCE ||
        Math.abs(data[p + 2] - bb) > BG_TOLERANCE
      ) return
      mask[i] = 1
      queue[tail++] = i
    }
    for (let x = 0; x < w; x++) {
      push2(x, 0)
      push2(x, h - 1)
    }
    for (let y = 0; y < h; y++) {
      push2(0, y)
      push2(w - 1, y)
    }
    while (head < tail) {
      const i = queue[head++]
      const x = i % w
      const y = (i / w) | 0
      push2(x - 1, y)
      push2(x + 1, y)
      push2(x, y - 1)
      push2(x, y + 1)
    }
  }
}

/** 丢弃面积 <=2 且不与大块相连的孤立前景像素。 */
function removeSpeckles(data, w, h, mask) {
  const seen = new Uint8Array(w * h)
  const stack = new Int32Array(w * h)
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] || seen[i]) continue
    let head = 0
    let tail = 0
    stack[tail++] = i
    seen[i] = 1
    const group = []
    while (head < tail) {
      const cur = stack[head++]
      group.push(cur)
      const x = cur % w
      const y = (cur / w) | 0
      for (const [nx, ny] of [
        [x - 1, y],
        [x + 1, y],
        [x, y - 1],
        [x, y + 1],
      ]) {
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue
        const ni = ny * w + nx
        if (mask[ni] || seen[ni]) continue
        seen[ni] = 1
        stack[tail++] = ni
      }
    }
    if (group.length <= 2) for (const gi of group) mask[gi] = 1
  }
}

/** 应用手动旋转/翻转；rotation 为顺时针 90° 的倍数。 */
export function applyAdjustment(source, { rotation = 0, flipX = false } = {}) {
  let s = source
  let turns = ((Math.round(rotation / 90) % 4) + 4) % 4
  while (turns-- > 0) s = rotateCW(s)
  if (flipX) s = flipHorizontal(s)
  return s
}

function rotateCW(s) {
  const { w, h, colors } = s
  const out = new Int32Array(w * h)
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < h; x++) {
      out[y * h + x] = colors[(h - 1 - x) * w + y]
    }
  }
  return { w: h, h: w, colors: out }
}

function flipHorizontal(s) {
  const { w, h, colors } = s
  const out = new Int32Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) out[y * w + x] = colors[y * w + (w - 1 - x)]
  }
  return { w, h, colors: out }
}

/** 依据四视图内容线索推断方向，返回每张图的手动修正参数。 */
export function detectOrientations(sources) {
  const result = {
    top: { rotation: 0, flipX: false },
    side: { rotation: 0, flipX: false },
    front: { rotation: 0, flipX: false },
    back: { rotation: 0, flipX: false },
  }

  // ---------- SIDE：用头部白色大灯 vs 尾部红色尾灯判断车头方向 ----------
  let sideHeadRight = null
  const side = sources.side
  let sideWork = side
  let sidePreRot = 0
  if (side) {
    // 侧视必须是横向图；竖图先转正再判方向，否则长宽比会把模型压成薄片。
    if (side.h > side.w * 1.05) {
      sidePreRot = 90
      sideWork = applyAdjustment(side, { rotation: 90 })
    }
    let wx = 0
    let wn = 0
    let rx = 0
    let rn = 0
    for (let y = Math.floor(sideWork.h * 0.3); y < Math.floor(sideWork.h * 0.85); y++) {
      for (let x = 0; x < sideWork.w; x++) {
        const c = sideWork.colors[y * sideWork.w + x]
        if (!c) continue
        const r = (c >> 16) & 255
        const g = (c >> 8) & 255
        const b = c & 255
        if (r > 175 && g > 175 && b > 175) {
          wx += x
          wn++
        } else if (r > 145 && r > g * 1.6 && r > b * 1.6) {
          rx += x
          rn++
        }
      }
    }
    if (wn > 6 && rn > 4) sideHeadRight = wx / wn > rx / rn
    else if (wn > 12) sideHeadRight = wx / wn > sideWork.w * 0.58
    // 侧视约定「前向朝左」：车头在右才需要翻转
    result.side.rotation = sidePreRot
    result.side.flipX = sideHeadRight === true
  }

  // ---------- TOP：不依赖侧视方向（AI 四视图朝向常不一致），用座舱位置对齐 ----------
  const top = sources.top
  if (!top) return result
  const horizontal = top.w >= top.h

  // 俯视图中玻璃/座舱沿车长方向的质心（0..1，从长轴起点量起）
  const topGlass = cabinCentroid(top, horizontal ? 'x' : 'y')
  // 侧视图中玻璃/座舱质心，换算成「从车头量起」的比例
  let sideGlassFromHead = null
  if (sideWork) {
    const frac = cabinCentroid(sideWork, 'x') // 从图像左侧量起
    if (frac !== null) sideGlassFromHead = sideHeadRight === true ? 1 - frac : frac
  }

  const startGlass = topGlass
  const endGlass = topGlass === null ? null : 1 - topGlass
  let headAtStart
  if (sideGlassFromHead !== null && startGlass !== null) {
    headAtStart = Math.abs(startGlass - sideGlassFromHead) <= Math.abs(endGlass - sideGlassFromHead)
  } else {
    // 回退：车头端通常更窄（车尾常带宽体 / 尾翼）
    headAtStart = measureEndWidth(top, horizontal, true) < measureEndWidth(top, horizontal, false)
  }

  if (horizontal) {
    // 横放俯视图：车头在左 → 逆时针 90°(270) 让车头转到下方；在右 → 顺时针 90°
    result.top.rotation = headAtStart ? 270 : 90
  } else {
    // 已竖直：车头在上方 → 旋转 180° 使车头朝下
    result.top.rotation = headAtStart ? 180 : 0
  }
  return result
}

/** 车窗/座舱（暗色低饱和区域）沿指定轴的加权质心，返回 0..1；无玻璃返回 null。 */
function cabinCentroid(source, axis) {
  const { w, h, colors } = source
  const norm = axis === 'x' ? w : h
  const other = axis === 'x' ? h : w
  // 只在上半部找玻璃，避开轮胎/地面阴影
  const from = Math.floor(other * 0.08)
  const to = Math.floor(other * 0.62)
  let sum = 0
  let n = 0
  for (let i = from; i < to; i++) {
    for (let j = 0; j < norm; j++) {
      const x = axis === 'x' ? j : i
      const y = axis === 'x' ? i : j
      const c = colors[y * w + x]
      if (!c) continue
      const r = (c >> 16) & 255
      const g = (c >> 8) & 255
      const b = c & 255
      const mx = Math.max(r, g, b)
      const mn = Math.min(r, g, b)
      if (mx < 130 && mx - mn < 55) {
        sum += j
        n++
      }
    }
  }
  return n > norm * 0.01 ? sum / n / norm : null
}

/** 统计长轴端部 6% 区域的平均横向宽度（前景像素数）。 */
function measureEndWidth(source, horizontal, atStart) {
  const { w, h, colors } = source
  const len = horizontal ? w : h
  const span = horizontal ? h : w
  const band = Math.max(2, Math.round(len * 0.06))
  const from = atStart ? 0 : len - band
  const to = atStart ? band : len
  let total = 0
  let count = 0
  for (let i = from; i < to; i++) {
    let n = 0
    for (let j = 0; j < span; j++) {
      const c = horizontal ? colors[j * w + i] : colors[i * w + j]
      if (c) n++
    }
    total += n
    count++
  }
  return count ? total / count : 0
}

/**
 * 面积平均降采样：AI 图带大量抖动噪点，最近邻会把噪点原样放大成脏色块，
 * 平均后再量化能得到干净的像素画色面；透明像素不参与平均，避免边缘被洗淡。
 */
function resampleSource(source, dw, dh) {
  const colors = new Int32Array(dw * dh)
  const fx = source.w / dw
  const fy = source.h / dh
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor(y * fy)
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy))
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor(x * fx)
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx))
      let r = 0
      let g = 0
      let b = 0
      let n = 0
      for (let sy = y0; sy < y1 && sy < source.h; sy++) {
        for (let sx = x0; sx < x1 && sx < source.w; sx++) {
          const c = source.colors[sy * source.w + sx]
          if (!c) continue
          r += (c >> 16) & 255
          g += (c >> 8) & 255
          b += c & 255
          n++
        }
      }
      colors[y * dw + x] = n ? (Math.round(r / n) << 16) | (Math.round(g / n) << 8) | Math.round(b / n) : 0
    }
  }
  return colors
}

/**
 * 依据四张图的比例，统一到同一套像素网格。
 * SIDE 的高度决定切片数，SIDE 的长度决定 L，FRONT 的宽高比决定 W，
 * TOP 用于校验（取两者加权，避免 AI 图比例不一致造成过度拉伸）。
 * @param {object} sources
 * @param {{adjustments?:object, targetH?:number, paletteSize?:number}} options
 */
export function buildViewsFromSources(sources, options = {}) {
  const { top, side, front, back } = sources
  if (!top || !side || !front || !back) return null

  const adj = options.adjustments || detectOrientations(sources)
  const t = applyAdjustment(top, adj.top)
  let s = applyAdjustment(side, adj.side)
  const f = applyAdjustment(front, adj.front)
  const b = applyAdjustment(back, adj.back)

  // 侧视必须是横向：用户手动转成竖图时再转回来，否则模型会被压成薄片。
  if (s.h > s.w * 1.05) s = rotateCW(s)

  const requestedH = options.targetH
  const H = clamp(Math.round(requestedH || Math.min(s.h, 30)), 8, 48)
  const L = clamp(Math.round((H * s.w) / s.h), 6, 96)
  // 宽度以正视图为准（俯视图方向被手动转错时不会把车拉成扁平大板），
  // 两者比例接近时才做加权融合。
  const wFront = H * (f.w / f.h)
  const wTop = (L * t.w) / t.h
  const wRatio = wTop / Math.max(wFront, 1)
  const W = clamp(
    Math.round(wRatio > 0.72 && wRatio < 1.38 ? wFront * 0.55 + wTop * 0.45 : wFront),
    6,
    72
  )

  const views = {
    W,
    L,
    H,
    top: resampleSource(t, W, L),
    side: resampleSource(s, L, H),
    front: resampleSource(f, W, H),
    back: resampleSource(b, W, H),
    adjustments: adj,
  }

  // AI 生成图带大量抗锯齿中间色，统一压缩到少量主色后体素色块更干净。
  const paletteSize = options.paletteSize === undefined ? 40 : options.paletteSize
  if (paletteSize > 0) reduceViewPalette(views, paletteSize)

  return views
}

/** 四视图共用一个调色板，保证同一涂装在各个面上颜色一致。 */
function reduceViewPalette(views, maxColors) {
  const counts = new Map()
  for (const arr of [views.top, views.side, views.front, views.back]) {
    for (let i = 0; i < arr.length; i++) {
      const c = arr[i]
      if (c) counts.set(c, (counts.get(c) || 0) + 1)
    }
  }
  if (counts.size <= maxColors) return
  const keep = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxColors)
    .map((e) => e[0])
  const keepRgb = keep.map((c) => [(c >> 16) & 255, (c >> 8) & 255, c & 255])
  const cache = new Map()
  const nearest = (c) => {
    const hit = cache.get(c)
    if (hit) return hit
    const r = (c >> 16) & 255
    const g = (c >> 8) & 255
    const b = c & 255
    let best = 0
    let bestD = Infinity
    for (let i = 0; i < keepRgb.length; i++) {
      const [r2, g2, b2] = keepRgb[i]
      const d = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2
      if (d < bestD) {
        bestD = d
        best = i
      }
    }
    const out = keep[best]
    cache.set(c, out)
    return out
  }
  for (const arr of [views.top, views.side, views.front, views.back]) {
    for (let i = 0; i < arr.length; i++) {
      const c = arr[i]
      if (c) arr[i] = nearest(c)
    }
  }
}

/** 对已上传的四张源图重新定向/重采样，用于手动修正方向后即时预览。 */
export function rebuildViewsWithAdjustments(sources, adjustments, targetH) {
  return buildViewsFromSources(sources, { adjustments, targetH })
}
