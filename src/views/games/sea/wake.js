/* 尾迹：四张深度层各自解浅水波动方程（半拉格朗日回溯 + 吸收带 + 船体源），再按实际水深合成
 * 输出 rgba16float：r = 高度，g = 泡沫 */
import { CFG } from './config.js';
import { FS_VS } from './gpu.js';
import { FRAME_STRUCT, COMMON_WGSL } from './wgsl.js';
import { TERRAIN_WGSL } from './terrain.js';

const N = CFG.wakeN;
const EXT = N * CFG.wakeCell;
const f = (v) => Number(v).toFixed(6);
// 每层：相速度 c、群速度 cg、源振幅、特征波长
const LAYERS = [
  { c: 3.95, cg: 1.97, amp: 0.05, lam: 10.0 },
  { c: Math.sqrt(CFG.g * 6), cg: Math.sqrt(CFG.g * 6), amp: 0.085, lam: 14.0 },
  { c: Math.sqrt(CFG.g * 1.8), cg: Math.sqrt(CFG.g * 1.8), amp: 0.06, lam: 7.0 },
  { c: Math.sqrt(CFG.g * 0.6), cg: Math.sqrt(CFG.g * 0.6), amp: 0.04, lam: 4.0 },
];

/* 尾迹通道不读 frame 常量，但公共函数与地形函数里引用了 F：给一个全零的常量实例占位 */
const DUMMY_F = FRAME_STRUCT + /* wgsl */`
const F = Frame(${Array(6).fill('mat4x4f()').join(', ')}, ${Array(18).fill('vec4f()').join(', ')}, array<mat4x4f, 4>(mat4x4f(), mat4x4f(), mat4x4f(), mat4x4f()), vec4f());
`;

const UPDATE_WGSL = DUMMY_F + COMMON_WGSL + /* wgsl */`
struct WU {
  center: vec2f, prevCenter: vec2f,
  boat: vec2f, fwd: vec2f,
  speed: f32, c: f32, cg: f32, amp: f32,
  lam: f32, dt: f32, pad0: f32, pad1: f32,
};
@group(0) @binding(0) var<uniform> W0: WU;
@group(0) @binding(1) var linSamp: sampler;
@group(0) @binding(2) var prevTex: texture_2d<f32>;
const EXT: f32 = ${f(EXT)};
const N: f32 = ${N}.0;
const CELL: f32 = ${f(CFG.wakeCell)};
const SPONGE: f32 = ${CFG.wakeSponge}.0;
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let uv = in.uv;
  let p = W0.center + (uv - 0.5) * EXT;
  let side = vec2f(-W0.fwd.y, W0.fwd.x);
  let rel = p - W0.boat;
  let xb = dot(rel, W0.fwd);
  let yb = dot(rel, side);
  // 离轨方向：波从航迹向两侧、略向后传播
  let dirOut = normalize(side * select(-1.0, 1.0, yb >= 0.0) * 0.9 - W0.fwd * 0.45 + vec2f(1e-5, 0.0));
  let pPrev = p - dirOut * W0.cg * W0.dt;
  let s = textureSampleLevel(prevTex, linSamp, (pPrev - W0.prevCenter) / EXT + 0.5, 0.0);
  // 波动方程
  let e = 1.0 / N;
  let hl = textureSampleLevel(prevTex, linSamp, uv - vec2f(e, 0.0), 0.0).x;
  let hr = textureSampleLevel(prevTex, linSamp, uv + vec2f(e, 0.0), 0.0).x;
  let hd = textureSampleLevel(prevTex, linSamp, uv - vec2f(0.0, e), 0.0).x;
  let hu = textureSampleLevel(prevTex, linSamp, uv + vec2f(0.0, e), 0.0).x;
  let lap = (hl + hr + hd + hu - 4.0 * s.x) / (CELL * CELL);
  var h = s.x;
  var v = s.y + W0.c * W0.c * lap * W0.dt;
  v *= exp(-W0.dt * 0.35);
  h += v * W0.dt;
  // 船体源：船头推波 + 船尾泡沫
  let sp = W0.speed / 5.0;
  let bow = exp(-((xb - 3.6) * (xb - 3.6) + yb * yb) / 2.2);
  let k = TAU / W0.lam;
  let osc = cos(k * xb - TAU * W0.speed / W0.lam * 0.0);
  h += W0.amp * sp * sp * bow * osc * W0.dt * 6.0;
  v += W0.amp * sp * sp * bow * W0.dt * 2.0;
  let stern = exp(-((xb + 3.2) * (xb + 3.2) / 9.0 + yb * yb / 2.4));
  var foam = max(s.z * exp(-W0.dt * 0.45), stern * clamp(sp, 0.0, 1.5));
  // 吸收带
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)) * N;
  let sponge = smoothstep(0.0, SPONGE, edge);
  h *= sponge; v *= sponge; foam *= sponge;
  return vec4f(clamp(h, -2.0, 2.0), clamp(v, -6.0, 6.0), foam, 1.0);
}
`;

const COMPOSITE_WGSL = DUMMY_F + COMMON_WGSL + TERRAIN_WGSL + /* wgsl */`
struct CU { center: vec2f, pad: vec2f };
@group(0) @binding(0) var<uniform> C0: CU;
@group(0) @binding(1) var linSamp: sampler;
@group(0) @binding(2) var l0: texture_2d<f32>;
@group(0) @binding(3) var l1: texture_2d<f32>;
@group(0) @binding(4) var l2: texture_2d<f32>;
@group(0) @binding(5) var l3: texture_2d<f32>;
const EXT: f32 = ${f(EXT)};
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let xz = C0.center + (in.uv - 0.5) * EXT;
  let depth = -terrainHeight(xz);
  let a = textureSampleLevel(l0, linSamp, in.uv, 0.0);
  let b = textureSampleLevel(l1, linSamp, in.uv, 0.0);
  let c = textureSampleLevel(l2, linSamp, in.uv, 0.0);
  let d = textureSampleLevel(l3, linSamp, in.uv, 0.0);
  let w0 = smoothstep(3.0, 9.0, depth);
  let w1 = smoothstep(2.5, 5.0, depth) * (1.0 - smoothstep(9.0, 16.0, depth) * 0.6);
  let w2 = smoothstep(0.8, 1.6, depth) * (1.0 - smoothstep(3.5, 6.5, depth));
  let w3 = smoothstep(0.2, 0.6, depth) * (1.0 - smoothstep(1.2, 2.2, depth));
  let h = w0 * a.x + w1 * b.x + w2 * c.x + w3 * d.x;
  let foam = max(max(a.z * w0, b.z * w1), max(c.z * w2, d.z * w3));
  return vec4f(h, foam, 0.0, 1.0);
}
`;

export class Wake {
  constructor(device) {
    this.device = device;
    const mk = (label) => {
      const tex = device.createTexture({ label, size: [N, N], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      return { tex, view: tex.createView() };
    };
    this.layers = LAYERS.map((_, i) => [mk(`wake${i}a`), mk(`wake${i}b`)]);
    this.cur = 0;
    this.out = mk('wake-out');
    this.uLayout = device.createBindGroupLayout({
      label: 'wake-update',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    const uMod = device.createShaderModule({ label: 'wake-update', code: FS_VS + UPDATE_WGSL });
    this.pUpdate = device.createRenderPipeline({
      label: 'wake-update',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.uLayout] }),
      vertex: { module: uMod, entryPoint: 'vs' },
      fragment: { module: uMod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });
    this.cLayout = device.createBindGroupLayout({
      label: 'wake-composite',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ...[2, 3, 4, 5].map((b) => ({ binding: b, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } })),
      ],
    });
    const cMod = device.createShaderModule({ label: 'wake-composite', code: FS_VS + COMPOSITE_WGSL });
    this.pComposite = device.createRenderPipeline({
      label: 'wake-composite',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.cLayout] }),
      vertex: { module: cMod, entryPoint: 'vs' },
      fragment: { module: cMod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });
    this.ubos = LAYERS.map(() => device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    this.cubo = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.groups = null;
    this.cgroup = null;
    this.prevCenter = [0, 0];
  }

  get view() { return this.out.view; }

  setInputs(linSampler) {
    this.groups = LAYERS.map((_, i) => [0, 1].map((j) => this.device.createBindGroup({
      layout: this.uLayout,
      entries: [
        { binding: 0, resource: { buffer: this.ubos[i] } },
        { binding: 1, resource: linSampler },
        { binding: 2, resource: this.layers[i][j].view },
      ],
    })));
    this.cgroups = [0, 1].map((j) => this.device.createBindGroup({
      layout: this.cLayout,
      entries: [
        { binding: 0, resource: { buffer: this.cubo } },
        { binding: 1, resource: linSampler },
        ...this.layers.map((l, i) => ({ binding: 2 + i, resource: l[j].view })),
      ],
    }));
  }

  /* boat: [x, z, heading, speed]，fwd = (cos, -sin) 与场景着色器里的船体旋转一致 */
  step(encoder, boat, center, dt) {
    const u = new Float32Array(16);
    const fwd = [Math.cos(boat[2]), -Math.sin(boat[2])];
    for (let i = 0; i < LAYERS.length; i++) {
      const L = LAYERS[i];
      u.set(center, 0); u.set(this.prevCenter, 2); u.set([boat[0], boat[1]], 4); u.set(fwd, 6);
      u[8] = boat[3]; u[9] = L.c; u[10] = L.cg; u[11] = L.amp; u[12] = L.lam; u[13] = dt;
      this.device.queue.writeBuffer(this.ubos[i], 0, u);
    }
    this.device.queue.writeBuffer(this.cubo, 0, new Float32Array([center[0], center[1], 0, 0]));
    for (let i = 0; i < LAYERS.length; i++) {
      const dst = this.layers[i][1 - this.cur];
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: dst.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
      pass.setPipeline(this.pUpdate);
      pass.setBindGroup(0, this.groups[i][this.cur]);
      pass.draw(3);
      pass.end();
    }
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: this.out.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
    pass.setPipeline(this.pComposite);
    pass.setBindGroup(0, this.cgroups[1 - this.cur]);
    pass.draw(3);
    pass.end();
    this.cur = 1 - this.cur;
    this.prevCenter = [center[0], center[1]];
  }
}

export const WAKE_EXTENT = EXT;
