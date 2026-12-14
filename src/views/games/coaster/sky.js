/**
 * 涂鸦过山车 —— 程序化天空
 *
 * 移植自 howlkeep（MIT License, Copyright (c) 2026 4Nz）的 src/art.js：
 * 用一张程序化生成的「水彩纸」贴图（wash）算云层密度，配一个跟随相机的天空球。
 * 相比原来那张 4×256 的渐变贴图，云会缓慢流动，日出日落也有明确的受光方向。
 *
 * 云层用「投影到一层平面」的方式取坐标（d.xz / d.y），而不是按方位角，
 * 这样地平线附近的云会被自然压扁，也不会有经度接缝。
 */
import * as THREE from 'three'
import { createRng } from './terrain'

/**
 * 水彩纸贴图：4 个通道分别存粗颗粒、中频云、细纸纹、覆盖率。
 * 逐像素按 6 个尺度做可平铺的双线性采样再叠起来，所以天然无缝。
 */
export function washTexture(size = 256, seed = 135) {
  const rnd = createRng(seed)
  const grid = new Float32Array(size * size)
  for (let i = 0; i < grid.length; i++) grid[i] = rnd()

  // 在 step 的整数倍网格上双线性插值，smoothstep 过渡；取模保证平铺无缝
  const sample = (x, y, step) => {
    const a = x % step
    const b = y % step
    const i = x - a
    const j = y - b
    const u = (i + step) % size
    const t = (j + step) % size
    const f = a / step
    const g = b / step
    const A = f * f * (3 - 2 * f)
    const B = g * g * (3 - 2 * g)
    return (
      ((1 - A) * grid[i + j * size] + A * grid[u + j * size]) * (1 - B) +
      ((1 - A) * grid[i + t * size] + A * grid[u + t * size]) * B
    )
  }

  const data = new Uint8Array(size * size * 4)
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const k = (j * size + i) * 4
      const a = sample(i, j, size / 4)
      const b = sample(i, j, size / 8)
      const c = sample(i, j, size / 16)
      const d = sample(i, j, size / 32)
      const e = sample(i, j, size / 64)
      const f = sample(i, j, size / 128)
      data[k] = 255 * (a * 0.4 + b * 0.24 + c * 0.17 + d * 0.1 + e * 0.06 + f * 0.03)
      data[k + 1] = 255 * (c * 0.46 + d * 0.26 + e * 0.17 + f * 0.11)
      data[k + 2] = 255 * grid[j * size + i]
      data[k + 3] = 255 * (a * 0.56 + b * 0.25 + c * 0.115 + d * 0.057 + e * 0.018)
    }
  }

  const tex = new THREE.DataTexture(data, size, size)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  tex.needsUpdate = true
  return tex
}

const VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const FRAG = /* glsl */ `
  uniform sampler2D washTex;
  uniform float time, dusk;
  uniform vec3 sunDir, fogColor;
  varying vec3 vDir;

  /* 云层密度：覆盖率为主，叠一层中频打碎，再掺一点细纹 */
  float dens(vec2 q) {
    vec4 w = texture2D(washTex, q);
    return 0.62 * w.a + 0.26 * texture2D(washTex, q * 2.4 + 0.13).r + 0.12 * w.g;
  }

  void main() {
    vec3 d = normalize(vDir);
    float h = d.y;

    // 三段天色：地平线 → 中天 → 天顶
    // 走 ACES 之后颜色会被提亮压灰，所以这里的线性值要比「最终想要的颜色」更暗更饱和
    vec3 horizon = mix(vec3(0.62, 0.80, 0.95), vec3(0.95, 0.52, 0.28), dusk);
    vec3 mid = mix(vec3(0.14, 0.38, 0.82), vec3(0.52, 0.28, 0.44), dusk);
    vec3 zenith = mix(vec3(0.05, 0.14, 0.50), vec3(0.07, 0.08, 0.24), dusk);
    vec3 sky = mix(horizon, mid, smoothstep(-0.02, 0.30, h));
    sky = mix(sky, zenith, smoothstep(0.22, 0.85, h));

    // 太阳：紧的光斑 + 一圈很淡的光晕
    float sd = max(dot(d, normalize(sunDir)), 0.0);
    vec3 sunCol = mix(vec3(1.0, 0.96, 0.86), vec3(1.0, 0.70, 0.40), dusk);
    sky += sunCol * pow(sd, 260.0) * 1.3;
    sky += sunCol * pow(sd, 9.0) * (0.09 + 0.2 * dusk);

    // 云：投影到云层平面，地平线处被压扁，没有经度接缝
    vec2 p = d.xz / max(h + 0.14, 0.14);
    vec2 q = p * 0.2 + vec2(time * 0.0035, time * 0.0012);
    float n = dens(q);
    // 再叠一层高频把云边打碎，不然阈值切出来是一团糊的棉花
    n += 0.15 * (texture2D(washTex, q * 5.3 + 0.27).g - 0.5);
    float cov = smoothstep(0.5, 0.56, n);
    // 云的亮部给到 1.7（HDR），色调映射后才压得住深蓝的天
    vec3 cloud = mix(vec3(1.7, 1.68, 1.62), vec3(0.52, 0.60, 0.75), smoothstep(0.5, 0.62, n));
    cloud += sunCol * pow(sd, 4.0) * 0.05;
    cloud = mix(cloud, cloud * vec3(1.0, 0.7, 0.52), dusk * 0.85);
    sky = mix(sky, cloud, cov * smoothstep(0.0, 0.16, h));

    // 地平线附近融进雾色，和地面的 FogExp2 接得上，不会出现一条硬边
    sky = mix(sky, fogColor, (1.0 - smoothstep(-0.03, 0.13, h)) * 0.82);

    gl_FragColor = vec4(sky, 1.0);
    // 低配没有 OutputPass，天空是直接画到屏幕上的：这两行负责色调映射和 sRGB 转换。
    // 走高配的 composer 时它们是空操作（渲染目标是线性的），两种画质的天色因此一致。
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

/**
 * 天空球。跟着相机走，所以半径只要小于相机 far 就行，不用无限大。
 * 低配也用它：只有天空像素会跑这段着色，而且比一张 2K HDR 省显存。
 */
export function createSky({ radius = 1600, seed = 135, sunDir = [-0.45, 0.78, 0.42], fog = 0xdde9f1 } = {}) {
  const uniforms = {
    washTex: { value: washTexture(256, seed) },
    time: { value: 0 },
    dusk: { value: 0 },
    sunDir: { value: new THREE.Vector3(...sunDir).normalize() },
    fogColor: { value: new THREE.Color(fog) },
  }
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
  })
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 40, 24), material)
  mesh.frustumCulled = false
  // 最后画：被地面挡住的部分会被 early-z 剔掉，只有天空像素跑着色
  mesh.renderOrder = 100
  return { mesh, uniforms, material }
}
