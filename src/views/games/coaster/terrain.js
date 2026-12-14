/**
 * 涂鸦过山车 —— 地形与远山生成
 *
 * 思路移植自 howlkeep（MIT License, Copyright (c) 2026 4Nz）的 src/land.js 与 src/world.js：
 * 值噪声高度场 + 环形山脉。这里只取「几何生成」的部分，重写成与本项目 Builder / 材质
 * 兼容的纯数据，不引入它那套 NPR 水彩着色器（本项目走 PBR + ACES）。
 *
 * 相比原来那版 3 层正弦，这里补上了三件事：
 *   1. 噪声高度场 —— 丘陵有大中小三种尺度，不再是规则的正弦波纹；
 *   2. 确定性随机 —— 同一条轨道永远长出同一片森林，刷新页面不会换一个世界；
 *   3. 环形远山 —— 山脊高度沿圆周起伏并带雪线，替代原来那圈竖直「围墙」。
 */
import * as THREE from 'three'

const TAU = Math.PI * 2
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v)
const smooth = (a, b, x) => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/* 顶点色要线性空间的值，直接塞 #rrggbb 会偏白（与 scene3d 里的 hex() 同一套约定） */
const _col = new THREE.Color()
const lin = (h) => {
  _col.set(h)
  return [_col.r, _col.g, _col.b]
}
const mixCol = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

/**
 * 线性同余随机数：同一个种子给同一串数。
 * 用它替换 Math.random()，地形/树木/石头才不会被每次刷新打乱。
 */
export function createRng(seed = 1) {
  let s = (seed >>> 0) || 1
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** 256×256 的值噪声查表 + smoothstep 双线性插值，无周期性接缝（& 255 自动环绕） */
export function createNoise(seed = 721) {
  const rnd = createRng(seed)
  const N = 256
  const table = new Float32Array(N * N)
  for (let i = 0; i < table.length; i++) table[i] = rnd() * 2 - 1
  const fade = (t) => t * t * (3 - 2 * t)
  return (x, z) => {
    const xi = Math.floor(x)
    const zi = Math.floor(z)
    const fx = fade(x - xi)
    const fz = fade(z - zi)
    const i0 = xi & 255
    const i1 = (xi + 1) & 255
    const j0 = (zi & 255) * N
    const j1 = ((zi + 1) & 255) * N
    const ab = table[j0 + i0] + (table[j0 + i1] - table[j0 + i0]) * fx
    const cd = table[j1 + i0] + (table[j1 + i1] - table[j1 + i0]) * fx
    return ab + (cd - ab) * fz
  }
}

/**
 * 高度场。轨道走廊（离轨道中心线 12m 内）压平到 0，往外 34m 平滑过渡到完整起伏，
 * 否则站台和低谷段会穿进地里、支柱也没地方落脚。
 *
 * @param {object} o
 * @param {number} o.cx, o.cz  世界中心
 * @param {number} o.R         世界半径（决定丘陵尺度）
 * @param {Array}  o.path      轨道采样点 [x, y, z]
 * @param {number} o.seed
 * @returns {(x:number, z:number) => number} 地面高度
 */
export function createHeightField({ cx, cz, R, path, seed = 72 }) {
  const noise = createNoise(seed)
  const rnd = createRng(seed + 11)

  // 3~4 座高斯丘：给丘陵一个明确的「山包」，纯噪声容易糊成一片起伏
  const hills = []
  for (let k = 0; k < 4; k++) {
    const a = rnd() * TAU
    const d = (0.22 + rnd() * 0.52) * R
    hills.push({
      x: cx + Math.cos(a) * d,
      z: cz + Math.sin(a) * d,
      w: R * (0.15 + rnd() * 0.17),
      h: 4.5 + rnd() * 7.5,
    })
  }

  // 求「到轨道最近距离」时不必逐点扫，隔几个点取一个足够
  const stride = Math.max(1, Math.floor(path.length / 220))

  return (x, z) => {
    // 三个尺度叠加：低频定丘陵走向，中频出坡谷，高频给一点粗糙感
    let h =
      6.6 * noise(x * 0.0038, z * 0.0038) +
      3.2 * noise(x * 0.0105, z * 0.0105) +
      1.3 * noise(x * 0.029, z * 0.029)
    // 一点大尺度倾斜，让整片地有方向感，而不是各向同性的噪声
    h += 2.6 * Math.sin(x * 0.0021 + z * 0.0016 + 0.8)
    for (const hl of hills) {
      const dx = (x - hl.x) / hl.w
      const dz = (z - hl.z) / hl.w
      h += hl.h * Math.exp(-(dx * dx + dz * dz))
    }

    let d2 = Infinity
    for (let i = 0; i < path.length; i += stride) {
      const dx = path[i][0] - x
      const dz = path[i][2] - z
      const q = dx * dx + dz * dz
      if (q < d2) d2 = q
    }
    // 12m 内完全压平，之后 34m 平滑抬升
    const k = smooth(12, 46, Math.sqrt(d2))
    return h * k
  }
}

/**
 * 环形山脉：一圈山脊沿半径展开成「内坡 → 脊线 → 外坡」的三角剖面，
 * 脊线高度沿圆周由噪声起伏，顶部按高度上雪线。
 * 用法上等价于原来那两圈 addRidge，但不再是等高的竖直墙面。
 *
 * 噪声采样用 (cos a, sin a) 当坐标 —— 圆周首尾天然重合，不会出现接缝。
 *
 * @param {object} builder 需要提供 tri(a,b,c,col,nrm,uvs)
 * @param {object} o
 * @param {number} o.cx, o.cz, o.radius  山脊所在半径
 * @param {number} o.height  山脊基准高度
 * @param {number} o.base    山脚 y（压到地平线以下，挡住地面边缘）
 * @param {number} o.seg     圆周分段
 * @param {number} o.rows    径向分层（偶数，脊线落在中间那层）
 * @param {string} o.low     山脚颜色
 * @param {string} o.high    山脊颜色
 * @param {string} [o.snow]  雪线颜色，不给就不积雪
 * @param {number} [o.spread] 向外扩张比例
 * @param {number} [o.seed]
 */
export function buildMountainRing(builder, o) {
  const {
    cx, cz, radius, height, base = -40, seg = 160, rows = 6,
    low = '#8fa8b8', high = '#dbe8f2', snow = null, spread = 0.5, seed = 1,
  } = o
  const noise = createNoise(seed)
  const cLow = lin(low)
  const cHigh = lin(high)
  const cSnow = snow ? lin(snow) : null

  // 山脊高度：三个频率的圆周噪声，再乘一点随机避免两条山脉完全同步
  const crest = new Float32Array(seg)
  for (let k = 0; k < seg; k++) {
    const a = (k / seg) * TAU
    const nx = Math.cos(a)
    const nz = Math.sin(a)
    const n =
      0.55 * noise(nx * 3.1 + 11, nz * 3.1 + 7) +
      0.3 * noise(nx * 7.7 + 3.3, nz * 7.7 + 5.1) +
      0.15 * noise(nx * 17.3 + 1.7, nz * 17.3 + 9.2)
    crest[k] = height * (0.55 + 0.6 * (n * 0.5 + 0.5))
  }

  // 每一层：半径一路往外扩，高度先升到山脊再落回山脚 ——
  // 山脊压在中间那一层，从内侧看是「上坡到脊线」，脊线之后向下倒，
  // 这样才有山的样子；如果山脊放在内缘，从中心看会变成一圈碗壁。
  const pts = [] // pts[r][k] = [x, y, z, t]
  for (let r = 0; r <= rows; r++) {
    const f = r / rows
    const rr = radius * (1 + spread * f)
    const ridge = Math.pow(1 - Math.abs(f * 2 - 1), 0.9)
    const row = []
    for (let k = 0; k < seg; k++) {
      const a = (k / seg) * TAU
      const y = base + (crest[k] - base) * ridge
      row.push([cx + Math.cos(a) * rr, y, cz + Math.sin(a) * rr, ridge])
    }
    pts.push(row)
  }

  const colorAt = (t) => {
    let c = mixCol(cLow, cHigh, Math.pow(t, 0.85))
    // 雪线只落在脊线附近，整片山体不积雪
    if (cSnow) c = mixCol(c, cSnow, smooth(0.8, 1, t) * 0.82)
    return c
  }

  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < seg; k++) {
      const k2 = (k + 1) % seg
      const a = pts[r][k]
      const b = pts[r][k2]
      const c = pts[r + 1][k2]
      const d = pts[r + 1][k]
      const uvs = [[0, 0], [1, 0], [1, 1]]
      // 逐顶点色：高度渐变 + 雪线，靠 tri() 的 per-vertex 颜色支持
      builder.tri(a, b, c, [colorAt(a[3]), colorAt(b[3]), colorAt(c[3])], null, uvs)
      builder.tri(a, c, d, [colorAt(a[3]), colorAt(c[3]), colorAt(d[3])], null, [
        [0, 0], [1, 1], [0, 1],
      ])
    }
  }
}
