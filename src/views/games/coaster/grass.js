/**
 * 涂鸦过山车 —— 草丛与野花
 *
 * 思路来自 howlkeep（MIT License, Copyright (c) 2026 4Nz）的 world.js wildflowers()：
 * 沿轨道成带撒点、草叶用「底部两点 + 尖端一点」的三角面片、顶点上挂一个 0→1 的高度权重，
 * 顶点着色器按这个权重做摆动（根部不动，越靠梢头摆得越大）。
 *
 * 和原版的三点不同：
 *   1. 不按 20m 方格动态建/拆，而是沿轨道一次性生成一条带，视锥剔除交给 GPU；
 *   2. 摆动用 onBeforeCompile 注入 MeshStandardMaterial，而不是自写着色器 ——
 *      这样雾、ACES、阴影、顶点色全都还是 three 那一套，不会跟 PBR 打架；
 *   3. 高度权重存在 uv.y 里（原版塞在 normal.x 里，这里不占用法线）。
 */
import * as THREE from 'three'
import { createRng, createNoise } from './terrain'

const TAU = Math.PI * 2
const smooth01 = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const _c = new THREE.Color()
const lin = (h) => {
  _c.set(h)
  return [_c.r, _c.g, _c.b]
}

const GREENS = ['#7cb35a', '#88c062', '#6fa650', '#95cb6c', '#5f9445']
const FLOWERS = ['#f6d76b', '#f3a4b5', '#fdfdfa', '#b9a0e8', '#f2a03d']

/**
 * 沿轨道生成一条草带。
 *
 * @param {object} o
 * @param {Array}  o.path     轨道采样点 [x, y, z]
 * @param {number} o.step     相邻采样点的间距（米）
 * @param {(x:number,z:number)=>number} o.gh  地面高度
 * @param {number} o.inner    内侧留空半径（避开轨道和石板路）
 * @param {number} o.outer    外侧半径
 * @param {number} o.density  密度系数（按画质档位给）
 * @param {number} o.seed
 */
export function buildGrassGeometry({
  path,
  step = 0.5,
  gh,
  inner = 3.6,
  outer = 24,
  density = 1,
  seed = 71,
}) {
  const rnd = createRng(seed)
  const noise = createNoise(seed + 5)
  const pos = []
  const nrm = []
  const uvs = []
  const col = []

  // 每 2.2m 取一个横截面，截面之间不重叠也不留缝
  const stride = Math.max(1, Math.round(2.2 / Math.max(0.05, step)))
  const seg = stride * step
  // 每个截面撒多少候选丛：按「带面积 / 每丛占地」算，密度和画质挂钩。
  // 候选还要过一遍疏密场（见下面 patch / fade），大约只留三分之一，
  // 所以这里乘回去，总量和改之前基本一样。
  const perSection = Math.max(2, Math.round(((2 * outer * seg * density) / 1.5) * 2.45))

  const push = (x, y, z, u, v, c) => {
    pos.push(x, y, z)
    nrm.push(0, 1, 0) // 统一朝上：草叶被照得像地面一样均匀，不会出现一撮撮黑影
    uvs.push(u, v)
    col.push(c[0], c[1], c[2])
  }

  for (let i = 0; i < path.length; i += stride) {
    const p = path[i]
    const a = path[Math.max(0, i - stride)]
    const b = path[Math.min(path.length - 1, i + stride)]
    // 切线（XZ 平面）与它的左法线
    let tx = b[0] - a[0]
    let tz = b[2] - a[2]
    const tl = Math.hypot(tx, tz) || 1
    tx /= tl
    tz /= tl
    const bx = -tz
    const bz = tx

    for (let k = 0; k < perSection; k++) {
      const u = (rnd() * 2 - 1) * outer
      const au = Math.abs(u)
      if (au < inner) continue
      const v = (rnd() - 0.5) * seg
      const x = p[0] + bx * u + tx * v
      const z = p[2] + bz * u + tz * v
      // 疏密场：两层值噪声叠出成片的茂密区和稀疏区（原先是恒定密度的白噪声），
      // 再乘上向外渐隐的边缘权重 —— 草带的边界靠「变稀」收掉，而不是齐刷刷矮下去，
      // 否则 26m 处会留一条看得见的边。
      const n = noise(x * 0.03, z * 0.03) * 0.65 + noise(x * 0.09, z * 0.09) * 0.35
      const patch = smooth01(-0.3, 0.3, n)
      const fade = 1 - smooth01(outer * 0.5, outer, au)
      if (rnd() > (0.2 + 0.8 * patch) * fade) continue
      const y = gh(x, z) - 0.03
      // 靠外缘逐渐变矮：草带的边界就散开了，不会出现一圈整齐的「草墙」
      const edge = 1 - smooth01(outer * 0.72, outer, au)

      // ---- 一丛草：4~6 片叶子，每片一个三角面 ----
      const blades = 4 + Math.floor(rnd() * 3)
      const base = lin(GREENS[Math.floor(rnd() * GREENS.length)])
      const tall = (0.42 + rnd() * 0.5) * (0.35 + 0.65 * edge)
      for (let j = 0; j < blades; j++) {
        const ang = rnd() * TAU
        const h = tall * (0.7 + rnd() * 0.6)
        const w = 0.055 + rnd() * 0.05
        const lean = 0.15 + rnd() * 0.4
        const dx = Math.cos(ang)
        const dz = Math.sin(ang)
        // 叶宽方向与倾斜方向垂直
        const px = -dz * w
        const pz = dx * w
        const shade = 0.8 + rnd() * 0.4
        const dark = [base[0] * shade * 0.86, base[1] * shade * 0.88, base[2] * shade * 0.84]
        const light = [base[0] * shade * 1.3, base[1] * shade * 1.34, base[2] * shade * 1.2]
        push(x - px, y, z - pz, 0, 0, dark)
        push(x + px, y, z + pz, 1, 0, dark)
        push(x + dx * lean * h, y + h, z + dz * lean * h, 0.5, 1, light)
      }

      // ---- 一成左右的丛里开一朵花：一根细梗 + 五片花瓣 ----
      if (rnd() < 0.09) {
        const ang = rnd() * TAU
        const stalk = 0.34 + rnd() * 0.26
        const lean = 0.1 + rnd() * 0.2
        const cx = x + Math.cos(ang) * lean * stalk
        const cz = z + Math.sin(ang) * lean * stalk
        const cy = y + stalk
        const stem = lin('#5d8f42')
        const petal = lin(FLOWERS[Math.floor(rnd() * FLOWERS.length)])
        const head = lin('#ffae19')
        const r = 0.045 + rnd() * 0.035

        // 梗：一个细长的三角面，顶点权重 1，跟着梢头一起摆
        push(cx - 0.008, y, cz, 0, 0, stem)
        push(cx + 0.008, y, cz, 1, 0, stem)
        push(cx, cy, cz, 0.5, 1, stem)

        for (let t = 0; t < 5; t++) {
          const a0 = (t / 5) * TAU + ang
          const a1 = ((t + 1) / 5) * TAU + ang
          const am = (a0 + a1) * 0.5
          // 中心点 + 两个外缘点：花瓣做成小三角，五片围成一圈
          push(cx, cy, cz, 0.5, 1, head)
          push(cx + Math.cos(a0) * r, cy + 0.012, cz + Math.sin(a0) * r, 0, 1, petal)
          push(cx + Math.cos(am) * r * 1.35, cy + 0.018, cz + Math.sin(am) * r * 1.35, 1, 1, petal)
        }
      }
    }
  }

  if (!pos.length) return null
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.computeBoundingSphere()
  return g
}

/**
 * 草材质：标准 PBR + 顶点风动。
 * 用 onBeforeCompile 注入而不是自写着色器，雾/色调映射/顶点色都沿用 three 的实现。
 */
export function createGrassMaterial(windUniform) {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.95,
    metalness: 0,
    side: THREE.DoubleSide,
  })
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = windUniform
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      // 双面渲染时 three 会把背面法线翻成朝下，草会一半发黑；
      // 草叶法线本来就该「朝上」，取绝对值即可，同时保留一点几何起伏
      .replace(
        '#include <normal_fragment_begin>',
        '#include <normal_fragment_begin>\n\tnormal.y = abs( normal.y );'
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        // uv.y 是「0 根部 / 1 梢头」的权重，平方一下根部就更稳
        float w = uv.y * uv.y;
        float ph = position.x * 0.35 + position.z * 0.27;
        // 一层慢速阵风扫过整片草地，再叠两层快摆动
        float gust = 0.6 + 0.4 * sin(uTime * 0.5 + ph * 0.18);
        transformed.x += w * (0.11 * sin(uTime * 1.7 + ph) + 0.05) * gust;
        transformed.z += w * 0.07 * cos(uTime * 1.25 + ph * 1.4) * gust;
        `
      )
  }
  return mat
}
