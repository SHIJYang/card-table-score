/* 所有着色器共享的 frame 常量块与公共函数 */

export const FRAME_FLOATS = 236;
export const OFF = {
  viewProj: 0, invViewProj: 16, view: 32, prevViewProj: 48, reflVP: 64, reflInvVP: 80,
  camPos: 96, sunDir: 100, sunColor: 104, skyIrr: 108, wind: 112, screen: 116, misc: 120,
  mat: 124, mat2: 128, shore: 132, shore2: 136, boat: 140, jitter: 144, horizon: 148,
  region: 152, extra: 156, extra2: 160, detail: 164, shadow: 168, shadowCascades: 232,
};

export const FRAME_STRUCT = /* wgsl */`
struct Frame {
  viewProj: mat4x4f,
  invViewProj: mat4x4f,
  view: mat4x4f,
  prevViewProj: mat4x4f,
  reflVP: mat4x4f,
  reflInvVP: mat4x4f,
  camPos: vec4f,     // xyz 世界坐标，w = time
  sunDir: vec4f,     // xyz 指向太阳，w = dt
  sunColor: vec4f,   // rgb 太阳辐照度（含大气透过率），w = exposure
  skyIrr: vec4f,     // rgb 天空辐照度 / π（CPU 兜底值），w = windSpeed
  wind: vec4f,       // xy 风向（xz 平面单位向量），z = choppiness，w = foamCoverage
  screen: vec4f,     // 内部渲染分辨率 w,h,1/w,1/h
  misc: vec4f,       // 调试视图，内部缩放，near，far
  mat: vec4f,        // waterRoughness，sss，reflectionStrength，ssr
  mat2: vec4f,       // backscatter，foamIntensity，海底色调，卷曲度
  shore: vec4f,      // period，amplitude，variation，runup
  shore2: vec4f,     // gamma，breakSpan，swashOvershoot，turbidity
  boat: vec4f,       // x，z，航向角，速度
  jitter: vec4f,     // TAA 抖动 xy，帧号，TAA 混合
  horizon: vec4f,    // xy 尾迹窗口中心 xz，z 保留，w = 潮位
  region: vec4f,     // 区域中心 xz，方向贴图范围，岸线模拟范围
  extra: vec4f,      // gustAmount，slickAmount，streakAmount，焦散强度
  extra2: vec4f,     // seaLevel，太阳方位角，相机处水面高度，粒子数
  detail: vec4f,     // 海面细节偏移 xy，保留，保留
  shadow: array<mat4x4f, 4>,   // 4 级级联阴影光矩阵
  shadowCascades: vec4f,       // 级联距离阈值 x/y/z，w 保留
};
`;

/* group 0：frame 常量 + 采样器 + 顶点阶段用的海洋/近岸纹理 */
export const G0_DECL = FRAME_STRUCT + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var linSamp: sampler;
@group(0) @binding(2) var clampSamp: sampler;
@group(0) @binding(3) var anisoSamp: sampler;
@group(0) @binding(4) var dispTex: texture_2d_array<f32>;
@group(0) @binding(5) var dirMapTex: texture_2d<f32>;
@group(0) @binding(6) var shoreStateTex: texture_2d<f32>;
@group(0) @binding(7) var wakeTex: texture_2d<f32>;
@group(0) @binding(8) var<storage, read> nodes: array<vec4f>;   // 水面节点：origin.xz, size, level
struct Particle { pos: vec3f, life: f32, vel: vec3f, seed: f32 };
@group(0) @binding(9) var<storage, read> particles: array<Particle>;
`;

/* group 1：片元阶段的海洋细节、泡沫、近岸、天空与环境 */
export const G1_DECL = /* wgsl */`
@group(1) @binding(0) var derivTex: texture_2d_array<f32>;
@group(1) @binding(1) var detailTex: texture_2d<f32>;
@group(1) @binding(2) var foamTex: texture_2d<f32>;
@group(1) @binding(3) var laceTex: texture_2d<f32>;
@group(1) @binding(4) var dirMapTexF: texture_2d<f32>;
@group(1) @binding(5) var shoreStateTexF: texture_2d<f32>;
@group(1) @binding(6) var skyViewLut: texture_2d<f32>;
@group(1) @binding(7) var cloudTex: texture_2d<f32>;
@group(1) @binding(8) var envCube: texture_cube<f32>;
@group(1) @binding(9) var shadowTex: texture_depth_2d_array;
@group(1) @binding(10) var shadowSamp: sampler_comparison;
@group(1) @binding(11) var<storage, read> shBuf: array<vec3f, 9>;
@group(1) @binding(12) var lutSamp: sampler;
@group(1) @binding(13) var cubeSamp: sampler;
/* 破浪唇站位表（坐标等宽 0.6 m，每帧 compute 预计算；仅唇幕/粒子渲染读取） */
struct Station { a: vec4f, b: vec4f, c: vec4f };
@group(1) @binding(14) var<storage, read> stations: array<Station>;
`;

/* group 2：水面片元专用的不透明拷贝与折射图 */
export const G2_DECL = /* wgsl */`
@group(2) @binding(0) var opaqueCopy: texture_2d<f32>;
@group(2) @binding(1) var opaqueDepth: texture_2d<f32>;   // r16float 线性视深
@group(2) @binding(2) var refrColor: texture_2d<f32>;     // a = 是否有内容
@group(2) @binding(3) var refrDepth: texture_2d<f32>;     // r16float 线性视深
`;

/* group 2（场景通道）：海底与水下光照（焦散两张、水下烘焙近/远各两张）+ 场景矩阵（binding 6）
 * 水面片元用不到这一组，所以水面管线把自己的 G2 放在同一槽位上，两者互不同时出现 */
export const G3_DECL = /* wgsl */`
@group(2) @binding(0) var caustic0: texture_2d<f32>;
@group(2) @binding(1) var caustic1: texture_2d<f32>;
@group(2) @binding(2) var uwA: texture_2d<f32>;
@group(2) @binding(3) var uwB: texture_2d<f32>;
@group(2) @binding(4) var uwA2: texture_2d<f32>;
@group(2) @binding(5) var uwB2: texture_2d<f32>;
@group(2) @binding(7) var surfDiffTex: texture_2d_array<f32>;
@group(2) @binding(8) var surfNormTex: texture_2d_array<f32>;
@group(2) @binding(9) var surfArmTex: texture_2d_array<f32>;
`;

/* 4 级级联阴影图（depth32float 2D 数组，4 层）：按到相机距离选级联 */
export const SHADOW_WGSL = /* wgsl */`
fn sunShadow(wp: vec3f) -> f32 {
  let dist = distance(wp, F.camPos.xyz);
  var c = 3;
  if (dist <= F.shadowCascades.z) { c = 2; }
  if (dist <= F.shadowCascades.y) { c = 1; }
  if (dist <= F.shadowCascades.x) { c = 0; }
  let lp = F.shadow[c] * vec4f(wp, 1.0);
  let uv = vec2f(lp.x * 0.5 + 0.5, 0.5 - lp.y * 0.5);
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0 || lp.z <= 0.0 || lp.z >= 1.0) { return 1.0; }
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let s = textureSampleCompareLevel(shadowTex, shadowSamp, uv, c, lp.z - 0.0022);
  return mix(1.0, s, smoothstep(0.0, 0.035, edge));
}
/* 浪花水雾遮挡（解析近似）：沿太阳方向对破浪唇喷出的水雾云团做体积衰减，
 * 让地面与水面看到浪花的柔和影子。stations 由近岸预计算通道每帧写入。 */
fn breakersSprayShadow(p: vec3f, tag: f32) -> f32 {
  let n = i32(arrayLength(&stations));
  if (n <= 0) { return 1.0; }
  let sd = normalize(F.sunDir.xyz);
  let sx = clamp(i32(floor((p.x - (-150.0)) / 0.6 + 0.5)), 0, n - 1);
  let st = stations[u32(sx)];
  let valid = st.a.z * st.c.w;
  var occ = 0.0;
  if (valid > 0.01) {
    let root = vec3f(st.a.x, st.c.z, st.a.y);
    let H = max(st.b.y, 0.05);
    let dir = st.c.xy;
    for (var i = 0; i < 4; i++) {
      let t = (f32(i) + 0.5) / 4.0;
      // 水雾云团：从浪峰向落水点上方散开，随太阳风略微下风漂移
      let c = root + vec3f(dir.x, 0.0, dir.y) * (H * (0.25 + 1.5 * t))
            + vec3f(0.0, H * (0.35 + 0.55 * sin(t * 3.14159) + 0.35 * t), 0.0);
      let d = c - p;
      let along = dot(d, sd);
      if (along > -0.5) {
        let perp = d - sd * along;
        let r2 = 1.1 + H * (1.2 + t * 1.8);
        occ += valid * select(0.0, 1.0, along > 0.0) * exp(-dot(perp, perp) / r2) * (1.0 - 0.55 * t);
      }
    }
  }
  return clamp(exp(-occ * mix(0.55, 0.3, clamp(tag, 0.0, 1.0))), 0.42, 1.0);
}
`;

/* 显式 bind group layout 构造 */
export function bgl(device, group, specs, visibility) {
  const vis = visibility ?? (GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT);
  return device.createBindGroupLayout({
    label: `g${group}`,
    entries: specs.map(([kind, extra], i) => {
      const e = { binding: i, visibility: extra?.visibility ?? vis };
      if (kind === 'buf') e.buffer = { type: extra?.type ?? 'uniform' };
      else if (kind === 'tex') e.texture = { sampleType: extra?.sample ?? 'float', viewDimension: extra?.dim ?? '2d' };
      else if (kind === 'smp') e.sampler = { type: extra?.type ?? 'filtering' };
      else if (kind === 'stex') e.storageTexture = { access: 'write-only', format: extra.format, viewDimension: extra.dim ?? '2d' };
      return e;
    }),
  });
}
export function bg(device, layout, resources) {
  resources.forEach((r, i) => {
    const ok = r && (r instanceof GPUBuffer || r instanceof GPUTextureView || r instanceof GPUSampler || r.buffer instanceof GPUBuffer);
    if (!ok) throw new Error(`绑定 ${i} 的资源无效：${Object.prototype.toString.call(r)} ${String(r)}`);
  });
  return device.createBindGroup({ layout, entries: resources.map((r, i) => ({ binding: i, resource: r })) });
}

export const COMMON_WGSL = /* wgsl */`
const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;
const GRAV: f32 = 9.81;
const IOR: f32 = 1.333;

/* 反向 Z：深度 1 在近平面，0 在远平面 */
fn viewDepth(d: f32) -> f32 {
  return F.misc.z * F.misc.w / (F.misc.z + d * (F.misc.w - F.misc.z));
}
fn linearDepthToDevice(z: f32) -> f32 {
  return (F.misc.z * (F.misc.w - z)) / (z * (F.misc.w - F.misc.z));
}
/* 世界坐标的线性视深（正，m） */
fn viewZOf(p: vec3f) -> f32 { return -(F.view * vec4f(p, 1.0)).z; }
fn rot2(v: vec2f, a: f32) -> vec2f {
  let c = cos(a); let s = sin(a);
  return vec2f(v.x * c - v.y * s, v.x * s + v.y * c);
}
/* 精确介电 Fresnel（不是 Schlick）：水上 eta = 1.333，水下 eta = 1/1.333 */
fn fresnelDielectric(cosI: f32, eta: f32) -> f32 {
  let c = clamp(cosI, 0.0, 1.0);
  let g2 = eta * eta - 1.0 + c * c;
  if (g2 < 0.0) { return 1.0; }
  let g = sqrt(g2);
  let a = (g - c) / (g + c);
  let b = (c * (g + c) - 1.0) / (c * (g - c) + 1.0);
  return 0.5 * a * a * (b * b + 1.0);
}
fn phaseHG(cosT: f32, g: f32) -> f32 {
  let d = 1.0 + g * g - 2.0 * g * cosT;
  return (1.0 - g * g) / (4.0 * PI * pow(max(d, 1e-4), 1.5));
}
fn smoothMax(a: f32, b: f32, k: f32) -> f32 {
  let h = clamp(0.5 + 0.5 * (a - b) / k, 0.0, 1.0);
  return mix(b, a, h) + k * h * (1.0 - h);
}
fn pcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
fn pcgToUnit(h: u32) -> f32 { return f32(h >> 8u) / 16777216.0 + 0.5 / 16777216.0; }
/* 允许 e0 > e1 的 smoothstep（文档里大量使用反向边界） */
fn ss(e0: f32, e1: f32, x: f32) -> f32 {
  let t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
fn hash21(p: vec2f) -> f32 {
  return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453);
}
fn dirUV(xz: vec2f) -> vec2f {
  return (xz - F.region.xy) / F.region.z + 0.5;
}
fn shoreUV(xz: vec2f) -> vec2f {
  return (xz - F.region.xy) / F.region.w + 0.5;
}
`;

/* 写 frame 常量块 */
export class FrameUBO {
  constructor() {
    this.data = new Float32Array(FRAME_FLOATS);
    this.buffer = null;
  }
  init(device) {
    this.device = device;
    this.buffer = device.createBuffer({
      size: FRAME_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    return this.buffer;
  }
  m4(name, m) { this.data.set(m, OFF[name]); }
  m4n(name, i, m) { this.data.set(m, OFF[name] + i * 16); }
  v4(name, x, y, z, w) {
    const o = OFF[name];
    this.data[o] = x; this.data[o + 1] = y; this.data[o + 2] = z; this.data[o + 3] = w;
  }
  upload() { this.device.queue.writeBuffer(this.buffer, 0, this.data); }
}
