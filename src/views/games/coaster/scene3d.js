/**
 * 涂鸦过山车 —— 第一人称骑行视图（three.js）
 * 彻底拆材质组 + 真实 PBR 贴图 + HDR 环境反射 + 真实阴影
 */
import * as THREE from 'three'
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { sample, zAt } from './geometry'

/* ---------- 向量小工具 ---------- */
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const _col = new THREE.Color()
// 顶点色要的是线性空间的值，直接把 #rrggbb 塞进去会偏白（树叶变成薄荷绿）
const hex = (h) => {
  _col.set(h)
  return [_col.r, _col.g, _col.b]
}

const FOG = 0xdde9f1
const SUN = norm([-0.45, 0.78, 0.42])

/** 径向模糊：从画面中心向外拉丝，模拟高速时的周边视觉 */
const RADIAL_BLUR = {
  uniforms: {
    tDiffuse: { value: null },
    amount: { value: 0 },
    center: { value: new THREE.Vector2(0.5, 0.5) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float amount;
    uniform vec2 center;
    varying vec2 vUv;
    void main() {
      vec2 dir = (vUv - center) * amount;
      vec4 sum = texture2D(tDiffuse, vUv);
      for (int i = 1; i < 8; i++) {
        float t = float(i) / 7.0;
        sum += texture2D(tDiffuse, vUv - dir * t);
      }
      gl_FragColor = sum / 8.0;
    }
  `,
}

/** 地面贴图的染色：贴图本身偏土黄，乘一个浅绿把它往草地拉（越接近白越原色） */
const GROUND_TINT = 0x87b96f

/**
 * 地面贴图（可平铺的草地/泥土表面图）。每个槽位会按顺序试几个文件名，
 * 命中第一个就用；全都没有就退回顶点色草地，不会报错也不会黑屏。
 * 一张图铺 12 米（见 build() 里地面 UV 的除数）。
 */
const GROUND_TEX = {
  map: ['/textures/leafy_grass_diff_2k.jpg'],
  normal: ['/textures/leafy_grass_nor_gl_1k.jpg'],
  rough: ['/textures/leafy_grass_arm_1k.jpg'],
}

/**
 * 草丛图集里那一丛完整草的 UV 范围（图上像素坐标 340,1470 - 800,1760，2048² 图集）
 * —— 现在草地改用真正的地表贴图了，草丛面片已经去掉，这个常量留着备用。
 */
const GRASS_CELL = {
  u0: 340 / 2048,
  u1: 800 / 2048,
  v0: 1 - 1760 / 2048,
  v1: 1 - 1470 / 2048,
}

/* =====================================================================
 * Builder：位置 / 法线 / UV / 顶点色，逐三角形累积
 * ===================================================================== */
class Builder {
  constructor() {
    this.p = []
    this.n = []
    this.uv = []
    this.c = []
    this.hasColor = false
  }

  tri(a, b, c, col, nrm, uvs) {
    const N = nrm || norm(cross(sub(b, a), sub(c, a)))
    const U = uvs || [[0, 0], [0, 0], [0, 0]]
    const verts = [a, b, c]
    // col / nrm 都可以是「整块一个」或「三个顶点各自一个」（起伏地面用逐顶点法线）
    const per = Array.isArray(col) && Array.isArray(col[0]) ? col : null
    const perN = Array.isArray(nrm) && Array.isArray(nrm[0]) ? nrm : null
    for (let i = 0; i < 3; i++) {
      const v = verts[i]
      const nn = perN ? perN[i] : N
      this.p.push(v[0], v[1], v[2])
      this.n.push(nn[0], nn[1], nn[2])
      this.uv.push(U[i][0], U[i][1])
      const cc = per ? per[i] : col
      if (cc) {
        this.c.push(cc[0], cc[1], cc[2])
        this.hasColor = true
      }
    }
  }

  quad(a, b, c, d, col, uvs) {
    const U = uvs || [[0, 0], [1, 0], [1, 1], [0, 1]]
    this.tri(a, b, c, col, null, [U[0], U[1], U[2]])
    this.tri(a, c, d, col, null, [U[0], U[2], U[3]])
  }

  box(center, X, Y, Z, col, tile = 1) {
    const p = (i, j, k) => add(add(add(center, mul(X, i)), mul(Y, j)), mul(Z, k))
    const faces = [
      { idx: [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]], u: 2, v: 1 },
      { idx: [[-1, -1, 1], [-1, 1, 1], [-1, 1, -1], [-1, -1, -1]], u: 2, v: 1 },
      { idx: [[-1, 1, -1], [-1, 1, 1], [1, 1, 1], [1, 1, -1]], u: 0, v: 2 },
      { idx: [[-1, -1, 1], [-1, -1, -1], [1, -1, -1], [1, -1, 1]], u: 0, v: 2 },
      { idx: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]], u: 0, v: 1 },
      { idx: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]], u: 0, v: 1 },
    ]
    const flip = dot(cross(X, Y), Z) < 0
    for (const f of faces) {
      const v = f.idx.map((t) => p(t[0], t[1], t[2]))
      const corners = [[0, 0], [0, 1], [1, 1], [1, 0]]
      const uvs = corners.map(([cu, cv]) => [cu * tile, cv * tile])
      if (flip) this.quad(v[3], v[2], v[1], v[0], col, [uvs[3], uvs[2], uvs[1], uvs[0]])
      else this.quad(v[0], v[1], v[2], v[3], col, uvs)
    }
  }

  geometry() {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    if (this.hasColor) g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3))
    g.computeBoundingSphere()
    return g
  }
}

/* =====================================================================
 * 天空贴图兜底（如果 HDR 加载失败或还在加载中，用它防黑屏）
 * ===================================================================== */
function makeSkyTexture() {
  const c = document.createElement('canvas')
  c.width = 4
  c.height = 256
  const g = c.getContext('2d')
  const grd = g.createLinearGradient(0, 0, 0, 256)
  grd.addColorStop(0, '#5fb4ea')
  grd.addColorStop(0.55, '#a9dcf5')
  grd.addColorStop(0.85, '#d8eefb')
  grd.addColorStop(1, '#cfeaf8')
  g.fillStyle = grd
  g.fillRect(0, 0, 4, 256)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

/* =====================================================================
 * 轨道坐标系
 * ===================================================================== */
function frames3D(track, groundY) {
  const step = Math.max(0.5, track.len / 1400)
  const n = Math.floor(track.len / step) + 1
  const P = [], T = [], U = [], B = []
  for (let i = 0; i < n; i++) {
    const s = Math.min(track.len, i * step)
    const p = sample(track, s)
    P.push([p.x, groundY - p.y, zAt(track, s)])
    U.push([track.sigma * p.ty, track.sigma * p.tx, 0])
  }
  for (let i = 0; i < n; i++) {
    const t = norm(sub(P[Math.min(n - 1, i + 1)], P[Math.max(0, i - 1)]))
    let u = U[i]
    u = norm(sub(u, mul(t, dot(u, t))))
    T.push(t)
    U[i] = u
    B.push(norm(cross(t, u)))
  }
  return { n, step, P, T, U, B }
}

/* =====================================================================
 * Scene3D
 * ===================================================================== */
export class Scene3D {
  constructor(canvas) {
    this.canvas = canvas
    this.renderer = null
    this.scene = null
    this.camera = null
    this.frames = null
    this.car = null
    this.groups = {}
    this.track = null
    this.ready = false
    this.failed = false
    this.quality = 'high'
    this.reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false
  }

  /** 按设备能力分三档：low 关阴影/后处理/HDR，mid 降 DPR 和植被量 */
  detectQuality() {
    const nav = navigator || {}
    const mem = nav.deviceMemory || 8
    const cores = nav.hardwareConcurrency || 8
    const data = nav.connection?.saveData === true
    const small = Math.min(window.innerWidth || 1920, window.innerHeight || 1080) < 700
    if (data || mem <= 3 || cores <= 3) return 'low'
    if (mem <= 6 || cores <= 6 || small) return 'mid'
    return 'high'
  }

  init() {
    if (this.ready) return true
    if (this.failed) return false
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: false })
      this.renderer.setClearColor(FOG, 1)
    } catch (e) {
      console.warn('[coaster] WebGL 不可用', e)
      this.failed = true
      return false
    }
    this.quality = this.detectQuality()
    const cap = this.quality === 'low' ? 1 : this.quality === 'mid' ? 1.4 : 1.75
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, cap))

    // 低配关阴影：省一张 2K shadow map 和每帧的深度 pass
    this.renderer.shadowMap.enabled = this.quality !== 'low'
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.1
    this.renderer.outputColorSpace = THREE.SRGBColorSpace

    this.scene = new THREE.Scene()
    this.scene.background = makeSkyTexture()
    this.scene.fog = new THREE.FogExp2(FOG, 0.0015)
    this.camera = new THREE.PerspectiveCamera(68, 1, 0.1, 4000)
    // 第一人称座舱挂在相机上：安全压杆和手会永远跟着视线走，
    // 比把车模摆在轨道上再让镜头钻进去更稳，也不会被转弯甩出画面。
    this.cockpit = new THREE.Group()
    this.camera.add(this.cockpit)
    this.scene.add(this.camera)
    this.buildCockpit()

    // 后处理链：只在速度快时提高 amount，静止时等于原图；低配直接用原生渲染
    if (this.quality !== 'low') {
      this.composer = new EffectComposer(this.renderer)
      this.composer.addPass(new RenderPass(this.scene, this.camera))
      this.blurPass = new ShaderPass(RADIAL_BLUR)
      this.composer.addPass(this.blurPass)
      // 后处理最后一步才做色调映射 / sRGB 转换，否则 HDR 天空会直接过曝成白
      this.composer.addPass(new OutputPass())
    }
    this.roll = 0

    // 光照：半球光弱化，太阳光强化并投射阴影
    const hemi = new THREE.HemisphereLight(0xdff1ff, 0x6a9a55, 0.9)
    this.scene.add(hemi)
    this.hemi = hemi

    const sun = new THREE.DirectionalLight(0xfff3d6, 3.0)
    sun.position.set(SUN[0] * 120, SUN[1] * 120, SUN[2] * 120)
    sun.castShadow = this.quality !== 'low'
    sun.shadow.mapSize.set(this.quality === 'high' ? 2048 : 1024, this.quality === 'high' ? 2048 : 1024)
    sun.shadow.camera.left = -150
    sun.shadow.camera.right = 150
    sun.shadow.camera.top = 150
    sun.shadow.camera.bottom = -150
    sun.shadow.camera.near = 1
    sun.shadow.camera.far = 400
    sun.shadow.bias = -0.0005
    sun.shadow.normalBias = 0.03
    this.scene.add(sun)
    // 平行光的 target 默认不在场景里，不挂进去它的矩阵就不会更新，阴影会投在原点
    this.scene.add(sun.target)
    this.sun = sun
    this.timeOfDay = 'day'

    this.ready = true
    return true
  }

  /** 白天 / 黄昏：调整光照、天空、雾与曝光 */
  setTimeOfDay(mode) {
    if (!this.ready) return
    this.timeOfDay = mode
    const dusk = mode === 'dusk'
    this.sun.color.set(dusk ? 0xff9b5e : 0xfff3d6)
    this.sun.intensity = dusk ? 2.1 : 3.0
    this.hemi.color.set(dusk ? 0xffb98a : 0xdff1ff)
    this.hemi.groundColor.set(dusk ? 0x4a3a52 : 0x6a9a55)
    this.hemi.intensity = dusk ? 0.55 : 0.9
    this.scene.fog.color.set(dusk ? 0x9a7f92 : FOG)
    this.renderer.toneMappingExposure = dusk ? 0.92 : 1.1
    if (this.scene.background?.isTexture) this.scene.backgroundIntensity = dusk ? 0.42 : 1.0
    if (this.scene.environment) this.scene.environmentIntensity = dusk ? 0.45 : 0.9
  }

  /** 座舱：安全压杆 + 卡扣 + 两只握着压杆的手（相机局部坐标，单位米） */
  buildCockpit() {
    const g = this.cockpit
    const barMat = new THREE.MeshStandardMaterial({ color: 0x27343f, metalness: 0.78, roughness: 0.28 })
    const gripMat = new THREE.MeshStandardMaterial({ color: 0x24292f, roughness: 0.9 })
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xdcae83, roughness: 0.82 })
    const buckleMat = new THREE.MeshStandardMaterial({ color: 0xd6342c, metalness: 0.45, roughness: 0.32 })
    this.cockpitMats = [barMat, gripMat, skinMat, buckleMat]

    const tube = (r, len, mat, pos, rot) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 12), mat)
      m.position.set(pos[0], pos[1], pos[2])
      if (rot) m.rotation.set(rot[0], rot[1], rot[2])
      g.add(m)
      return m
    }
    // 横杆在画面下缘，正好是真实过山车压杆入镜的位置
    tube(0.032, 1.12, barMat, [0, -0.47, -0.75], [0, 0, Math.PI / 2])
    tube(0.028, 0.62, barMat, [-0.55, -0.41, -0.5], [Math.PI / 2, 0, 0])
    tube(0.028, 0.62, barMat, [0.55, -0.41, -0.5], [Math.PI / 2, 0, 0])
    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.05, 0.06), buckleMat)
    buckle.position.set(0, -0.5, -0.78)
    g.add(buckle)

    for (const sx of [-0.42, 0.42]) {
      const palm = new THREE.Mesh(new THREE.SphereGeometry(0.068, 14, 12), skinMat)
      palm.scale.set(1.05, 0.72, 1.3)
      palm.position.set(sx, -0.45, -0.79)
      g.add(palm)
      for (let k = 0; k < 3; k++) {
        const finger = new THREE.Mesh(new THREE.CapsuleGeometry(0.016, 0.052, 3, 6), skinMat)
        finger.position.set(sx + (k - 1) * 0.038, -0.5, -0.84)
        finger.rotation.x = Math.PI / 2.7
        g.add(finger)
      }
      // 袖口只露一点点，别让深色多边形盖住手
      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.058, 0.075, 12), gripMat)
      cuff.position.set(sx, -0.44, -0.67)
      cuff.rotation.x = Math.PI / 2.7
      g.add(cuff)
    }
  }

  resize(w, h) {
    if (!this.ready || !w || !h) return
    this.renderer.setSize(w, h, false)
    this.composer?.setSize(w, h)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
  }

  setShow({ rails = true, posts = true } = {}) {
    if (this.groups.rails) this.groups.rails.visible = rails
    if (this.groups.posts) this.groups.posts.visible = posts
  }

  /* ---------- 材质加载（核心） ---------- */
  buildMaterials() {
    if (this.mats) return // 避免重复加载

    const texLoader = new THREE.TextureLoader()
    
    // 辅助函数：统一设置颜色、平铺和抗锯齿
    const setupTex = (path, isColor = false, rx = 1, ry = 1) => {
      const tex = texLoader.load(path)
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping
      if (isColor) tex.colorSpace = THREE.SRGBColorSpace
      tex.repeat.set(rx, ry)
      tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy()
      return tex
    }

    // 1. 钢轨 (金属板贴图 + 材质染成红色，仓库里没有 rusty_painted_metal 那几个文件)
    const rDiff = setupTex('/textures/metal_plate_02_diff_2k.jpg', true, 1, 1)
    const rNor = setupTex('/textures/metal_plate_02_nor_gl_2k.jpg', false, 1, 1)
    const rArm = setupTex('/textures/metal_plate_02_arm_2k.jpg', false, 1, 1)

    // 3. 石头小径
    const sDiff = setupTex('/textures/stone_tiles_03_diff_2k.jpg', true, 1, 3)
    const sNor = setupTex('/textures/stone_tiles_03_nor_gl_2k.jpg', false, 1, 3)
    const sArm = setupTex('/textures/stone_tiles_03_arm_2k.jpg', false, 1, 3)

    // 4. 木头枕木
    const wDiff = setupTex('/textures/wooden_floor_02_diff_2k.jpg', true, 1, 1)
    const wNor = setupTex('/textures/wooden_floor_02_nor_gl_2k.jpg', false, 1, 1)
    const wArm = setupTex('/textures/wooden_floor_02_arm_2k.jpg', false, 1, 1)

    // 5. 树叶卡片（Poly Haven CC0）：照片级枝叶 + 单独 alpha，替代低模三角树冠
    const firDiff = setupTex('/models/fir_twig_diff.jpg', true)
    const firAlpha = setupTex('/models/fir_twig_alpha.jpg', false)
    const broadDiff = setupTex('/models/broadleaf_diff.jpg', true)
    const broadAlpha = setupTex('/models/broadleaf_alpha.jpg', false)

    this.mats = {
      // 草地：顶点色（见 build 里按世界坐标铺的绿色起伏）
      ground: new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 1.0, metalness: 0.0, envMapIntensity: 0.4,
      }),
      rail: new THREE.MeshStandardMaterial({
        map: rDiff, normalMap: rNor, roughnessMap: rArm, metalnessMap: rArm,
        color: 0xc9402f,
        roughness: 0.62, metalness: 0.9,
      }),
      // 轨头顶面用亮钢，和红色轨腰分开才有真实钢轨的层次
      railHead: new THREE.MeshStandardMaterial({
        color: 0xdde5ec, metalness: 0.95, roughness: 0.2, envMapIntensity: 1.1,
      }),
      spine: new THREE.MeshStandardMaterial({ color: 0x9e2620, roughness: 0.5, metalness: 0.6 }),
      tie: new THREE.MeshStandardMaterial({
        map: wDiff, normalMap: wNor, roughnessMap: wArm,
        roughness: 0.9, metalness: 0.0,
      }),
      steel: new THREE.MeshStandardMaterial({ color: 0xb3bdc7, roughness: 0.4, metalness: 0.92 }),
      concrete: new THREE.MeshStandardMaterial({ color: 0x8d8a84, roughness: 0.95, metalness: 0.0 }),
      treeTrunk: new THREE.MeshStandardMaterial({ color: 0x6b4a33, roughness: 0.95 }),
      foliage: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }),
      // alphaTest 而不是 transparent：排序稳定，也不会把后面的树洗白
      firFoliage: new THREE.MeshStandardMaterial({
        map: firDiff, alphaMap: firAlpha, alphaTest: 0.42,
        roughness: 0.9, metalness: 0, side: THREE.DoubleSide,
      }),
      broadFoliage: new THREE.MeshStandardMaterial({
        map: broadDiff, alphaMap: broadAlpha, alphaTest: 0.45,
        roughness: 0.85, metalness: 0, side: THREE.DoubleSide,
      }),
      decor: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, side: THREE.DoubleSide }),
      crowd: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 }),
      // 远山用不受光照影响的材质：要不然每片山体法线不同，会出现一条条竖着的折面
      mountain: new THREE.MeshBasicMaterial({ vertexColors: true, fog: true, side: THREE.DoubleSide }),
      path: new THREE.MeshStandardMaterial({
        map: sDiff, normalMap: sNor, roughnessMap: sArm,
        roughness: 1.0, metalness: 0.0, envMapIntensity: 0.5, side: THREE.DoubleSide
      }),
      platform: new THREE.MeshStandardMaterial({ color: 0xf2b632, roughness: 0.6, metalness: 0.1 }),
      platformPost: new THREE.MeshStandardMaterial({ color: 0x6d7784, roughness: 0.55, metalness: 0.45 }),
      platformFloor: new THREE.MeshStandardMaterial({ color: 0x9a958c, roughness: 0.9, metalness: 0.05 }),
      buffer: new THREE.MeshStandardMaterial({ color: 0xffcf3a, roughness: 0.5, metalness: 0.3 }),
      carBody: new THREE.MeshStandardMaterial({ color: 0xffcf3a, roughness: 0.35, metalness: 0.35 }),
      carGlass: new THREE.MeshStandardMaterial({ color: 0x243d52, roughness: 0.12, metalness: 0.35, envMapIntensity: 1.2 }),
      carDark: new THREE.MeshStandardMaterial({ color: 0x4a5560, roughness: 0.4, metalness: 0.7 }),
      carLight: new THREE.MeshStandardMaterial({ color: 0xfff6d0, roughness: 0.2, emissive: 0xfff0b0, emissiveIntensity: 0.6 }),
    }

    // === HDR：既做环境反射，也直接当天空背景；低配跳过 5.4MB 的 HDR，用渐变兜底 ===
    if (this.quality === 'low') {
      this.loadGroundMaps(texLoader)
      return
    }
    const hdrLoader = new HDRLoader()
    hdrLoader.load('/textures/sunflowers_puresky_2k.hdr', (texture) => {
      if (!this.scene) return
      texture.mapping = THREE.EquirectangularReflectionMapping
      this.scene.environment = texture
      this.scene.background = texture // 天空用这张 HDR（加载完前用渐变贴图兜底）
      this.scene.backgroundBlurriness = 0.0
      // 若用户已切到黄昏，别用默认值覆盖
      this.setTimeOfDay(this.timeOfDay)
    })

    // === 地面贴图（可选，放进去就自动生效）===
    this.loadGroundMaps(texLoader)
  }

  /**
   * 地面贴图：把「可平铺」的草地/泥土表面贴图按下面的文件名丢进 public/textures/，
   * 刷新就生效；缺图时地面继续用顶点色，不会报错也不会黑屏。
   * 注意：不要用 grass_medium_01 那种草丛图集（黑底 alpha 卡片），铺开会是一片黑。
   */
  loadGroundMaps(texLoader) {
    const mat = this.mats.ground
    const aniso = this.renderer.capabilities.getMaxAnisotropy()
    const prep = (t, srgb) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping
      t.repeat.set(1, 1)
      t.anisotropy = aniso
      if (srgb) t.colorSpace = THREE.SRGBColorSpace
    }
    const alive = () => this.mats && this.mats.ground === mat
    // 依次尝试几个候选文件名，第一个成功的生效
    const tryLoad = (paths, onOk) => {
      if (!paths.length) return
      texLoader.load(paths[0], onOk, undefined, () => tryLoad(paths.slice(1), onOk))
    }

    tryLoad(GROUND_TEX.map, (t) => {
      if (!alive()) return
      prep(t, true)
      mat.map = t
      mat.vertexColors = false // 有贴图就用贴图的颜色，顶点色会把它压暗
      mat.color.set(GROUND_TINT) // 贴图偏土黄，往绿色拉一点，不然整片像沙漠
      mat.needsUpdate = true
    })

    tryLoad(GROUND_TEX.normal, (t) => {
      if (!alive()) return
      prep(t, false)
      mat.normalMap = t
      mat.normalScale.set(0.9, 0.9)
      mat.needsUpdate = true
    })

    // 粗糙度：PolyHaven 有的包只给 _arm_2k（ARM 的 G 通道就是粗糙度，能直接用）
    tryLoad(GROUND_TEX.rough, (t) => {
      if (!alive()) return
      prep(t, false)
      mat.roughnessMap = t
      mat.needsUpdate = true
    })
  }

  /** 根据轨道生成所有静态几何 */
  build(track, groundY) {
    if (!this.init()) return
    this.disposeScene()
    this.buildMaterials()

    const F = frames3D(track, groundY)
    this.frames = F
    this.track = track
    const { n, P, T, U, B } = F
    const scene = this.scene

    // 世界包围盒
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const p of P) {
      x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0])
      z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2])
    }
    const cx = (x0 + x1) / 2
    const cz = (z0 + z1) / 2
    const R = Math.max(380, Math.max(x1 - x0, z1 - z0) / 2 + 260)

    /* ---------- 起伏地形 ----------
       轨道走廊（离轨道一定范围）压平到 y≈0，否则站台和低谷段会穿进地里；
       远离轨道的地方用两层低频正弦叠出丘陵，树和支柱按同一函数贴地。 */
    const gh = (x, z) => {
      const base = 3.4 * Math.sin(x * 0.0055 + Math.cos(z * 0.004) * 1.4)
        + 2.2 * Math.sin(z * 0.0081 - x * 0.0032)
        + 1.1 * Math.sin((x + z) * 0.013 + 0.7)
      // 到轨道中心线的最近距离：采样步长 6，够密又不会太慢
      let d2 = Infinity
      for (let i = 0; i < n; i += 6) {
        const dx = P[i][0] - x
        const dz = P[i][2] - z
        const q = dx * dx + dz * dz
        if (q < d2) d2 = q
      }
      const d = Math.sqrt(d2)
      // 12m 内完全压平，之后平滑抬升到完整起伏
      const t = clamp((d - 12) / 34, 0, 1)
      return base * t * t * (3 - 2 * t)
    }

    /* ---------- 地面（草地） ---------- */
    const ground = new Builder()
    const GN = 80
    // 地面铺到远山外一点点就够：铺太远的话最外圈会被雾洗成一条发白的「透明带」，
    // 而地面边缘又正好被远山挡住。
    const RG = R * 1.15
    const gs = (2 * RG) / GN
    const up = [0, 1, 0]
    const GRASS = hex('#74a65a')
    const H = []
    const gcol = []
    for (let j = 0; j <= GN; j++) {
      for (let i = 0; i <= GN; i++) {
        const x = cx - RG + i * gs
        const z = cz - RG + j * gs
        H.push(gh(x, z))
        // 坡地深浅：坡面朝光的一侧稍亮
        const v = 0.94 + 0.05 * Math.sin(x * 0.012 + Math.sin(z * 0.008) * 1.6) + 0.04 * Math.sin(z * 0.02 + x * 0.005)
        gcol.push([GRASS[0] * v, GRASS[1] * (v * 0.97 + 0.03), GRASS[2] * v])
      }
    }
    // 逐顶点法线用中心差分求，起伏地面才有正确的明暗
    const gnorm = (i, j) => {
      const x0 = Math.max(0, i - 1), x1 = Math.min(GN, i + 1)
      const z0 = Math.max(0, j - 1), z1 = Math.min(GN, j + 1)
      return norm([H[j * (GN + 1) + x0] - H[j * (GN + 1) + x1], 2 * gs, H[z0 * (GN + 1) + i] - H[z1 * (GN + 1) + i]])
    }
    for (let j = 0; j < GN; j++) {
      for (let i = 0; i < GN; i++) {
        const x = cx - RG + i * gs
        const z = cz - RG + j * gs
        const k = j * (GN + 1) + i
        const a = [x, H[k], z]
        const b = [x, H[k + GN + 1], z + gs]
        const c = [x + gs, H[k + GN + 2], z + gs]
        const d = [x + gs, H[k + 1], z]
        const uvs = [
          // 6 米一循环：2K 贴图的草叶细节在这个尺度下不会糊成一片
          [x / 6, z / 6], [x / 6, (z + gs) / 6],
          [(x + gs) / 6, (z + gs) / 6], [(x + gs) / 6, z / 6],
        ]
        const n0 = gnorm(i, j), n1 = gnorm(i, j + 1), n2 = gnorm(i + 1, j + 1), n3 = gnorm(i + 1, j)
        ground.tri(a, b, c, [gcol[k], gcol[k + GN + 1], gcol[k + GN + 2]], [n0, n1, n2], [uvs[0], uvs[1], uvs[2]])
        ground.tri(a, c, d, [gcol[k], gcol[k + GN + 2], gcol[k + 1]], [n0, n2, n3], [uvs[0], uvs[2], uvs[3]])
      }
    }
    const groundMesh = new THREE.Mesh(ground.geometry(), this.mats.ground)
    groundMesh.receiveShadow = true
    groundMesh.frustumCulled = false
    scene.add(groundMesh)
    this.groups.ground = groundMesh

    /* ---------- 碎石小径 ---------- */
    const pathB = new Builder()
    for (let i = 0; i < n - 2; i += 2) {
      const a = P[i]
      const b = P[i + 2]
      const dx = b[0] - a[0]
      const dz = b[2] - a[2]
      const l = Math.hypot(dx, dz)
      if (l < 0.05) continue
      // 铺得比轨道宽一点，从上面才看得见这条石板路
      const sx = (-dz / l) * 3.2
      const sz = (dx / l) * 3.2
      const y = 0.04 + (i % 4) * 0.002
      // 注意 quad 的签名是 (a, b, c, d, 颜色, uv)，别把法线当成 uv 传进去
      pathB.quad(
        [a[0] + sx, y, a[2] + sz],
        [b[0] + sx, y, b[2] + sz],
        [b[0] - sx, y, b[2] - sz],
        [a[0] - sx, y, a[2] - sz],
        null,
        [[0, 0], [1, 0], [1, 1], [0, 1]]
      )
    }
    const pathMesh = new THREE.Mesh(pathB.geometry(), this.mats.path)
    pathMesh.receiveShadow = true
    pathMesh.frustumCulled = false
    scene.add(pathMesh)
    this.groups.path = pathMesh

    /* ---------- 树 ---------- */
    const trunkB = new Builder()
    const decorB = new Builder()
    const treeSpots = []
    const near = (x, z, minR2) => {
      for (let i = 0; i < n; i += 4) {
        const p = P[i]
        if ((p[0] - x) ** 2 + (p[2] - z) ** 2 < minR2) return true
      }
      return false
    }
    const treeCount = this.quality === 'low' ? 140 : this.quality === 'mid' ? 220 : 320
    let placed = 0
    for (let tries = 0; placed < treeCount && tries < 5000; tries++) {
      const ang = Math.random() * Math.PI * 2
      const rr = Math.sqrt(Math.random()) * R * 0.92
      const x = cx + Math.cos(ang) * rr
      const z = cz + Math.sin(ang) * rr
      // 三档高度分布：少数参天树 + 多数中树 + 少量幼树，避免整片林子一样高
      const roll = Math.random()
      let h
      if (roll < 0.13) h = 16 + Math.random() * 7      // 参天树 16~23m
      else if (roll < 0.32) h = 3.5 + Math.random() * 4 // 幼树 3.5~7.5m
      else h = 8 + Math.random() * 7                    // 中树 8~15m
      // 树越高，离轨道越远，避免大树冠扫进第一人称视野
      const minD = 7 + h * 0.28
      if (near(x, z, minD * minD)) continue
      placed++
      const gy = gh(x, z)
      const r = h * (0.16 + Math.random() * 0.08)
      const trunkR = 0.13 + h * 0.013
      const trunkH = 1.1 + h * 0.16
      trunkB.box([x, gy + trunkH / 2, z], [trunkR, 0, 0], [0, trunkH / 2, 0], [0, 0, trunkR], null, 1)
      treeSpots.push({
        x, z, gy, h, r, trunkH,
        broad: Math.random() < 0.5,
        rot: Math.random() * Math.PI,
        cards: 3 + Math.floor(Math.random() * 3),      // 每层 3~5 片，绕一圈
        lean: (Math.random() - 0.5) * 0.14,            // 轻微倾斜，轮廓更自然
      })
    }

    // 轨道旁散落石块与野花：都是合并进同一批 mesh 的小面片，不增加 draw call
    const flowerCols = ['#f6d76b', '#f3a4b5', '#ffffff', '#b9a0e8']
    for (let i = 0; i < 900; i++) {
      const p = P[Math.floor(Math.random() * (n - 1))]
      const a = Math.random() * Math.PI * 2
      const d = 4 + Math.random() * 26
      const x = p[0] + Math.cos(a) * d
      const z = p[2] + Math.sin(a) * d
      if (Math.random() < 0.24) {
        const s = 0.07 + Math.random() * 0.16
        const gy = gh(x, z)
        const rock = hex(['#6d6459', '#7a6f61', '#5b554c'][Math.floor(Math.random() * 3)])
        decorB.box([x, gy + s * 0.35, z], [s, 0, 0], [0, s * 0.7, 0], [0, 0, s * 0.8], rock, 1)
      } else {
        const c = hex(flowerCols[Math.floor(Math.random() * flowerCols.length)])
        const s = 0.04 + Math.random() * 0.05
        const gy = gh(x, z) + 0.07
        decorB.quad(
          [x - s, gy, z], [x + s, gy, z],
          [x + s, gy, z + s], [x - s, gy, z + s],
          c, [[0, 0], [1, 0], [1, 1], [0, 1]]
        )
      }
    }

    const trunkMesh = new THREE.Mesh(trunkB.geometry(), this.mats.treeTrunk)
    trunkMesh.castShadow = true
    trunkMesh.frustumCulled = false
    scene.add(trunkMesh)
    this.groups.trunks = trunkMesh

    /* ---------- 树叶：照片 alpha 卡片分层叠成树冠，合计 2 个 draw call ----------
       针叶树按底宽顶窄叠 5 层（锥形），阔叶树叠 3 层（团状）；
       每层几片接近正方形的交叉卡片，避免把枝条贴图纵向拉成芦苇。 */
    const makeCards = (spots, mat, key, crop) => {
      if (!spots.length) return
      const geo = new THREE.PlaneGeometry(1, 1)
      const uv = geo.attributes.uv
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(
          i,
          crop[0] + uv.getX(i) * (crop[1] - crop[0]),
          crop[2] + uv.getY(i) * (crop[3] - crop[2])
        )
      }
      const layersOf = (t) => (t.broad ? 3 : 5)
      const total = spots.reduce((sum, t) => sum + t.cards * layersOf(t), 0)
      const mesh = new THREE.InstancedMesh(geo, mat, total)
      const dummy = new THREE.Object3D()
      let k = 0
      for (const t of spots) {
        const layers = layersOf(t)
        // 卡片高度接近宽度：整棵树的冠高由层数撑起，单张卡片不再被拉长
        const cardH = t.h * (t.broad ? 0.62 : 0.44)
        const baseW = t.r * (t.broad ? 2.2 : 2.4)
        for (let L = 0; L < layers; L++) {
          const f = (L + 0.5) / layers                    // 0~1，从树冠底到顶
          // 针叶树锥形收窄，阔叶树中部最宽
          const taper = t.broad
            ? 0.78 + 0.34 * Math.sin(f * Math.PI)
            : 1.12 - f * 0.82
          const y = t.gy + t.trunkH + f * t.h * (t.broad ? 1.15 : 1.0)
          for (let c = 0; c < t.cards; c++) {
            const a = t.rot + (c / t.cards) * Math.PI + L * 0.4
            const jitter = 0.85 + Math.random() * 0.3
            const w = baseW * taper * jitter
            dummy.position.set(
              t.x + Math.cos(a) * w * 0.16,
              y + (Math.random() - 0.5) * cardH * 0.25,
              t.z + Math.sin(a) * w * 0.16
            )
            dummy.rotation.set(t.lean, a, t.lean * 0.5)
            dummy.scale.set(w, cardH * taper * jitter, 1)
            dummy.updateMatrix()
            mesh.setMatrixAt(k++, dummy.matrix)
          }
        }
      }
      mesh.instanceMatrix.needsUpdate = true
      mesh.frustumCulled = false
      scene.add(mesh)
      this.groups[key] = mesh
    }
    // 针叶图集边缘有树干与杂色，裁掉；阔叶图集整张都是叶片，全用
    makeCards(treeSpots.filter((t) => !t.broad), this.mats.firFoliage, 'firFoliage', [0.18, 0.98, 0.22, 0.95])
    makeCards(treeSpots.filter((t) => t.broad), this.mats.broadFoliage, 'broadFoliage', [0, 1, 0, 1])

    const decorMesh = new THREE.Mesh(decorB.geometry(), this.mats.decor)
    decorMesh.frustumCulled = false
    scene.add(decorMesh)
    this.groups.decor = decorMesh

    /* ---------- 远山（两层：近处草丘 + 远处雾山） ---------- */
    const mountainB = new Builder()
    // 山脚统一扎到 -40，这样山体把地面边缘完全挡住，水平线上不会有缝
    const addRidge = (radius, hBase, hVar, seed, colHex) => {
      const MS = 72
      const hs = []
      for (let k = 0; k < MS; k++) hs.push(hBase + hVar * Math.abs(Math.sin(k * 0.37 + seed)) + hVar * 0.45 * Math.random())
      const col = hex(colHex)
      for (let k = 0; k < MS; k++) {
        const a1 = (k / MS) * Math.PI * 2
        const a2 = ((k + 1) / MS) * Math.PI * 2
        const b1 = [cx + Math.cos(a1) * radius, -40, cz + Math.sin(a1) * radius]
        const b2 = [cx + Math.cos(a2) * radius, -40, cz + Math.sin(a2) * radius]
        const t1 = [b1[0], hs[k], b1[2]]
        const t2 = [b2[0], hs[(k + 1) % MS], b2[2]]
        mountainB.quad(b1, b2, t2, t1, col, [[0, 0], [1, 0], [1, 1], [0, 1]])
      }
    }
    addRidge(R * 0.72, 8, 18, 0, '#9ec57f') // 近处草地上的小丘
    addRidge(R * 1.12, 22, 34, 2.3, '#8fabc0') // 远处的雾山（正好压在地面边缘上）
    const mountainMesh = new THREE.Mesh(mountainB.geometry(), this.mats.mountain)
    mountainMesh.frustumCulled = false
    scene.add(mountainMesh)
    this.groups.mountains = mountainMesh

    /* ---------- 轨道与组件 ---------- */
    const railB = new Builder()
    const railHeadB = new Builder()
    const spineB = new Builder()
    const tube = (builder, off, r, sides, uScale) => {
      let prevRing = null
      let prevV = 0
      let dist = 0
      for (let i = 0; i < n; i++) {
        if (i > 0) dist += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1], P[i][2] - P[i - 1][2])
        const c = add(add(P[i], mul(B[i], off[0])), mul(U[i], off[1]))
        const ring = []
        for (let k = 0; k < sides; k++) {
          const a = (k / sides) * Math.PI * 2
          ring.push(add(c, add(mul(B[i], Math.cos(a) * r), mul(U[i], Math.sin(a) * r))))
        }
        const v = dist / uScale
        if (prevRing) {
          for (let k = 0; k < sides; k++) {
            const k2 = (k + 1) % sides
            const u1 = k / sides
            const u2 = (k + 1) / sides
            builder.quad(prevRing[k], ring[k], ring[k2], prevRing[k2], null, [[u1, prevV], [u1, v], [u2, v], [u2, prevV]])
          }
        }
        prevRing = ring
        prevV = v
      }
    }
    tube(railB, [0.55, 0], 0.085, 6, 6)
    tube(railB, [-0.55, 0], 0.085, 6, 6)
    tube(railHeadB, [0.55, 0.06], 0.032, 6, 6)
    tube(railHeadB, [-0.55, 0.06], 0.032, 6, 6)
    tube(spineB, [0, -0.38], 0.15, 6, 3)

    /* 枕木 */
    const tieB = new Builder()
    for (let i = 0; i < n; i += 2) {
      tieB.box(sub(P[i], mul(U[i], 0.18)), mul(T[i], 0.07), mul(U[i], 0.085), mul(B[i], 0.56), null, 1)
    }

    /* 站台 + 终点挡板 */
    const platB = new Builder()
    const platPostB = new Builder()
    const platFloorB = new Builder()
    const bufferB = new Builder()
    {
      const p = P[0], t = T[0], u = U[0], b = B[0]
      // 顶棚抬高、收窄一点：不然发车时整个视野上方都是这块黄色
      platB.box(add(p, add(mul(u, 4.8), mul(t, -0.5))), mul(t, 3.4), mul(u, 0.11), mul(b, 1.9), null, 4)
      // 只留车尾那对柱子：前面那对正好戳在第一人称镜头前，变成两根灰斜杠
      for (const [dt, db] of [[-4, -2.2], [-4, 2.2]]) {
        const q = add(p, add(mul(t, dt), mul(b, db)))
        // 柱子要顶到顶棚（顶棚在轨道上方 4.8 米）
        const hy = (q[1] + 4.8) / 2
        platPostB.box([q[0], hy, q[2]], [0.09, 0, 0], [0, hy, 0], [0, 0, 0.09], null, 1)
      }
      // 站台地面挪远一点、压低一点，免得发车时一大块白板挡在画面右下角
      const fl = add(p, add(mul(b, 2.6), mul(u, -0.95)))
      platFloorB.box(fl, mul(t, 3.4), mul(u, 0.12), mul(b, 0.95), null, 4)
      const e = P[n - 1]
      const te = T[n - 1]
      bufferB.box(add(e, mul(te, 0.8)), mul(te, 0.12), mul(U[n - 1], 0.3), mul(B[n - 1], 0.68), null, 1)

      // 站台游客：几个彩色低模人形，全部合并进一个顶点色 mesh（1 个 draw call）
      const crowdB = new Builder()
      const shirts = ['#e8624a', '#3f8fd0', '#f2b134', '#6fb35a', '#9b6bd0', '#e87fa6']
      const skins = ['#e8b98c', '#c98d63', '#f0cda8', '#8d5a3c']
      const rnd = (a, b) => a + Math.random() * (b - a)
      for (let k = 0; k < 7; k++) {
        // 沿站台侧边散开，站在地板上（地板中心 fl、半宽 B 方向约 0.95m）
        const dt = rnd(-1.4, 1.4)
        const db = (k % 2 ? 1 : -1) * rnd(0.55, 0.85)
        const pos = add(fl, add(mul(t, dt), mul(b, db)))
        const groundY = gh(pos[0], pos[2])
        const foot = Math.max(groundY, fl[1] - 0.88)
        const shirt = hex(shirts[Math.floor(Math.random() * shirts.length)])
        const skin = hex(skins[Math.floor(Math.random() * skins.length)])
        const pants = hex('#39424e')
        const hat = Math.random() < 0.5 ? hex('#f3ead3') : null
        // 腿
        for (const s of [-0.11, 0.11]) {
          crowdB.box([pos[0] + b[0] * s, foot + 0.34, pos[2] + b[2] * s], [0.09, 0, 0], [0, 0.34, 0], [0, 0, 0.09], pants, 1)
        }
        // 身体
        crowdB.box([pos[0], foot + 0.82, pos[2]], [0.2, 0, 0], [0, 0.3, 0], [0, 0, 0.14], shirt, 1)
        // 头
        crowdB.box([pos[0], foot + 1.24, pos[2]], [0.13, 0, 0], [0, 0.13, 0], [0, 0, 0.13], skin, 1)
        // 帽子
        if (hat) crowdB.box([pos[0], foot + 1.39, pos[2]], [0.15, 0, 0], [0, 0.05, 0], [0, 0, 0.15], hat, 1)
      }
      this._crowdB = crowdB
    }

    const addMesh = (builder, mat, key, opts = {}) => {
      const m = new THREE.Mesh(builder.geometry(), mat)
      m.frustumCulled = false
      if (opts.cast) m.castShadow = true
      if (opts.recv) m.receiveShadow = true
      scene.add(m)
      this.groups[key] = m
    }

    addMesh(railB, this.mats.rail, 'rails', { cast: true, recv: true })
    addMesh(railHeadB, this.mats.railHead, 'railHeads', { cast: true })
    addMesh(spineB, this.mats.spine, 'spine', { cast: true })
    addMesh(tieB, this.mats.tie, 'ties', { cast: true, recv: true })
    addMesh(platB, this.mats.platform, 'platform', { cast: true, recv: true })
    addMesh(platPostB, this.mats.platformPost, 'platformPosts', { cast: true })
    addMesh(platFloorB, this.mats.platformFloor, 'platformFloor', { recv: true })
    addMesh(bufferB, this.mats.buffer, 'buffer', { cast: true })
    if (this._crowdB) {
      addMesh(this._crowdB, this.mats.crowd, 'crowd', { cast: true })
      this._crowdB = null
    }

    /* ---------- 支柱 ---------- */
    const postB = new Builder()
    const baseB = new Builder()
    for (let i = 4; i < n - 4; i += 14) {
      const p = sub(P[i], mul(U[i], 0.45))
      if (U[i][1] < 0.55 || p[1] < 1.3) continue
      const gy = gh(p[0], p[2])
      const hh = p[1] - gy
      if (hh < 0.4) continue
      postB.box([p[0], gy + hh / 2, p[2]], [0.17, 0, 0], [0, hh / 2, 0], [0, 0, 0.17], null, 1)
      baseB.box([p[0], gy + 0.15, p[2]], [0.5, 0, 0], [0, 0.15, 0], [0, 0, 0.5], null, 1)
    }
    addMesh(postB, this.mats.steel, 'posts', { cast: true })
    addMesh(baseB, this.mats.concrete, 'postBases', { recv: true })

    /* ---------- 列车：车头 + 两节车厢，程序化建模，零加载成本 ---------- */
    const makeCar = (nose) => {
      const body = new Builder()
      const dark = new Builder()
      const light = new Builder()
      const glass = new Builder()
      // 底盘与主体
      body.box([0, 0.26, 0], [0.62, 0, 0], [0.18, 0, 0], [0, 0, 0.46], null, 1)
      body.box([-0.58, 0.3, 0], [0.06, 0, 0], [0.14, 0, 0], [0, 0, 0.44], null, 1)
      // 车头用两段收窄的斜面做出流线型（车厢段则是个平顶盒）
      if (nose) {
        body.box([0.62, 0.28, 0], [0.14, 0, 0], [0.11, 0, 0], [0, 0, 0.42], null, 1)
        body.box([0.78, 0.24, 0], [0.1, 0, 0], [0.06, 0, 0], [0, 0, 0.34], null, 1)
      } else {
        body.box([0.58, 0.3, 0], [0.06, 0, 0], [0.14, 0, 0], [0, 0, 0.44], null, 1)
      }
      // 顶部两层装饰边条
      dark.box([-0.05, 0.44, 0.475], [0.6, 0, 0], [0.03, 0, 0], [0, 0, 0.02], null, 1)
      dark.box([-0.05, 0.44, -0.475], [0.6, 0, 0], [0.03, 0, 0], [0, 0, 0.02], null, 1)
      // 侧面一排车窗（深色玻璃，比整块车头更真实）
      const winColor = null
      for (const s of [-1, 1]) {
        for (const wx of [-0.34, -0.02, 0.3]) {
          if (nose && wx > 0.2) continue
          glass.box([wx, 0.34, s * 0.465], [0.11, 0, 0], [0.075, 0, 0], [0, 0, 0.012], winColor, 1)
        }
      }
      // 车头挡风玻璃与车灯
      if (nose) {
        glass.box([0.66, 0.36, 0], [0.02, 0, 0], [0.09, 0, 0], [0, 0, 0.3], null, 1)
        for (const s of [-1, 1]) {
          light.box([0.87, 0.24, s * 0.24], [0.03, 0, 0], [0.05, 0, 0], [0, 0, 0.07], null, 1)
        }
      }
      const g = new THREE.Group()
      for (const [bld, mat] of [[body, this.mats.carBody], [glass, this.mats.carGlass], [dark, this.mats.carDark], [light, this.mats.carLight]]) {
        const m = new THREE.Mesh(bld.geometry(), mat)
        m.frustumCulled = false
        m.castShadow = true
        m.receiveShadow = true
        g.add(m)
      }
      g.frustumCulled = false
      return g
    }

    const train = new THREE.Group()
    const nose = makeCar(true)
    const car2 = makeCar(false)
    const car3 = makeCar(false)
    train.add(nose, car2, car3)
    train.userData.cars = [nose, car2, car3]
    scene.add(train)
    this.car = train
    this.setShow({ rails: true, posts: true })

    // 阴影范围贴着轨道走（铺满整个世界的话 2K 阴影图会糊成一片）
    let yMax = 0
    for (const p of P) yMax = Math.max(yMax, p[1])
    const sd = Math.max(45, Math.max(x1 - x0, z1 - z0, yMax) / 2 + 25)
    this.sun.target.position.set(cx, 0, cz)
    this.sun.target.updateMatrixWorld()
    this.sun.position.set(cx + SUN[0] * 260, SUN[1] * 260, cz + SUN[2] * 260)
    const sc = this.sun.shadow.camera
    sc.left = -sd
    sc.right = sd
    sc.top = sd
    sc.bottom = -sd
    sc.near = 70
    sc.far = 520
    sc.updateProjectionMatrix()
  }

  camAt(s) {
    const F = this.frames
    if (!F) return null
    const f = clamp(s / F.step, 0, F.n - 1.001)
    const i = Math.floor(f)
    const u = f - i
    const j = Math.min(F.n - 1, i + 1)
    return {
      P: lerp3(F.P[i], F.P[j], u),
      T: norm(lerp3(F.T[i], F.T[j], u)),
      U: norm(lerp3(F.U[i], F.U[j], u)),
      B: norm(lerp3(F.B[i], F.B[j], u)),
    }
  }

  render(eng) {
    if (!this.ready || !this.frames || !this.track) return
    const len = this.track.len
    const s = eng.ride ? clamp(eng.ride.s, 0, Math.max(0, len - 1.2)) : 0
    const v = eng.ride ? eng.ride.v : 0
    const c = this.camAt(s)
    const ahead = this.camAt(Math.min(len, s + 2))
    const tt = performance.now() / 1000
    const shake = !this.reduceMotion && v > 14 ? Math.min(0.035, (v - 14) * 0.0016) : 0
    const q = eng.ride && eng.mode === 'ride' ? clamp((eng.ride.held - 0.2) / 1.7, 0, 1) : 1
    const k = 1 - q * q * (3 - 2 * q)
    const eye = add(
      add(add(c.P, mul(c.U, 1.35 + 1.15 * k + Math.sin(tt * 37) * shake)), mul(c.T, -0.45 - 3 * k)),
      mul(c.B, 0.8 * k + Math.sin(tt * 29) * shake)
    )
    let dir = norm(add(mul(c.T, 0.78), mul(norm(sub(add(ahead.P, mul(ahead.U, 1.4)), eye)), 0.22)))
    if (k > 0) {
      const target = norm(sub(add(c.P, add(mul(c.T, 10), mul(c.U, 0.3))), eye))
      dir = norm(add(mul(dir, 1 - k), mul(target, k)))
    }
    this.camera.position.set(eye[0], eye[1], eye[2])
    this.camera.up.set(c.U[0], c.U[1], c.U[2])
    this.camera.lookAt(eye[0] + dir[0], eye[1] + dir[1], eye[2] + dir[2])

    // 弯道侧倾：切向变化投影到侧向轴，让身体像真车一样往弯心倒
    const turn = dot(sub(ahead.T, c.T), c.B)
    const targetRoll = this.reduceMotion ? 0 : clamp(turn * 2.4, -0.16, 0.16)
    this.roll += (targetRoll - this.roll) * 0.09
    this.camera.rotateZ(this.roll)

    // 速度越快视野越广（真实第一人称的隧道感），渐变避免跳变
    const targetFov = 68 + (this.reduceMotion ? 0 : clamp(v * 0.32, 0, 17))
    if (Math.abs(this.camera.fov - targetFov) > 0.15) {
      this.camera.fov += (targetFov - this.camera.fov) * 0.08
      this.camera.updateProjectionMatrix()
    }
    if (this.cockpit) {
      this.cockpit.position.y = Math.sin(tt * 23) * shake * 0.6
      this.cockpit.rotation.z = Math.sin(tt * 17) * shake * 0.35
    }

    if (this.car) {
      const cars = this.car.userData.cars || [this.car]
      const gaps = [0, 2.9, 5.8]
      const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2])
      for (let ci = 0; ci < cars.length; ci++) {
        // 每节车厢落在轨道更靠后的位置，转弯时自然形成跟随弧线
        const cc = gaps[ci] ? this.camAt(Math.max(0, s - gaps[ci])) : c
        const m = new THREE.Matrix4().makeBasis(v3(cc.T), v3(cc.U), v3(cc.B))
        cars[ci].position.set(cc.P[0], cc.P[1], cc.P[2])
        cars[ci].quaternion.setFromRotationMatrix(m)
      }
    }

    // 径向模糊随速度上升；composer 不可用时退回直接渲染
    if (this.blurPass) this.blurPass.uniforms.amount.value = this.reduceMotion ? 0 : clamp((v - 10) / 30, 0, 1) * 0.075
    if (this.composer) this.composer.render()
    else this.renderer.render(this.scene, this.camera)
  }

  disposeScene() {
    if (!this.scene) return
    for (const key of Object.keys(this.groups)) {
      const obj = this.groups[key]
      if (!obj) continue
      this.scene.remove(obj)
      obj.traverse?.((o) => { o.geometry?.dispose() })
    }
    if (this.car) {
      this.scene.remove(this.car)
      this.car.traverse((o) => o.geometry?.dispose())
    }
    this.groups = {}
    this.car = null
    this.frames = null
    this.track = null
  }

  dispose() {
    this.disposeScene()
    if (this.mats) {
      for (const m of Object.values(this.mats)) {
        m.dispose?.()
        if (m.map) m.map.dispose()
        if (m.normalMap) m.normalMap.dispose()
        if (m.roughnessMap) m.roughnessMap.dispose()
        if (m.metalnessMap) m.metalnessMap.dispose()
      }
      this.mats = null
    }
    if (this.cockpit) {
      this.cockpit.traverse((o) => o.geometry?.dispose())
      this.cockpit.clear()
    }
    if (this.cockpitMats) {
      for (const m of this.cockpitMats) m.dispose()
      this.cockpitMats = null
    }
    if (this.scene?.background?.dispose) this.scene.background.dispose()
    this.scene?.environment?.dispose?.()
    this.composer?.dispose?.()
    this.composer = null
    this.blurPass = null
    this.renderer?.dispose()
    this.renderer = null
    this.ready = false
  }
}