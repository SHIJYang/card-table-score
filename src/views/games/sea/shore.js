/* 近岸三件套：岸线模拟（泡沫 / 湿沙 / 薄水膜 / 残留）、破浪唇飘带、GPU 浪花粒子 */
import { CFG } from './config.js';
import { FS_VS } from './gpu.js';
import { G0_DECL, G1_DECL, FRAME_STRUCT, COMMON_WGSL, SHADOW_WGSL } from './wgsl.js';
import { TERRAIN_WGSL } from './terrain.js';
import { SHORE_WGSL } from './shore-wgsl.js';
import { SKY_WGSL } from './atmosphere.js';

export const PARTICLES = 32768;
const STATIONS = 256;
const LIPV = CFG.lipVerts;

/* ---------- 岸线模拟 ---------- */
const SIM_WGSL = FRAME_STRUCT + COMMON_WGSL + TERRAIN_WGSL + SHORE_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var linSamp: sampler;
@group(0) @binding(2) var dirMapTex: texture_2d<f32>;
@group(0) @binding(3) var prevTex: texture_2d<f32>;
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let xz = F.region.xy + (in.uv - 0.5) * F.region.w;
  let seaLevel = F.extra2.x;
  let ground = terrainHeight(xz);
  let depth = seaLevel - ground;
  let sw = shoreWave(xz, depth);
  let film = swashAt(depth, sw.sShore, sw.H);
  let prev = textureLoad(prevTex, vec2i(in.pos.xy), 0);
  let dt = F.sunDir.w;
  // 湿沙/水膜覆盖用平滑过渡（原先 thick>0 二值判定 → 干湿沙分界是一条硬直线）
  let filmCov = smoothstep(0.0, 0.02, film.thick);
  let waveOver = smoothstep(-0.03, 0.06, seaLevel + sw.y - ground);
  let covered = max(filmCov, waveOver);
  let coveredB = covered > 0.5;
  let foamIn = max(sw.foam, covered * 0.35 * smoothstep(0.3, 0.0, depth));
  let foam = max(prev.r * exp(-dt * 0.8), foamIn);
  let wet = max(prev.g * exp(-dt * 0.015), covered);
  let filmS = select(prev.b * exp(-dt * 1.2), 1.0, coveredB);
  let res = max(prev.a * exp(-dt * 0.22), foam * 0.7);
  return vec4f(clamp(foam, 0.0, 1.5), wet, filmS, clamp(res, 0.0, 1.0));
}
`;

export class ShoreSim {
  constructor(device) {
    this.device = device;
    const N = CFG.shoreN;
    this.tex = [0, 1].map((i) => {
      const tex = device.createTexture({ label: `shore-state${i}`, size: [N, N], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      return { tex, view: tex.createView() };
    });
    this.cur = 0;
    this.layout = device.createBindGroupLayout({
      label: 'shore-sim',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    const module = device.createShaderModule({ label: 'shore-sim', code: FS_VS + SIM_WGSL });
    this.pipeline = device.createRenderPipeline({
      label: 'shore-sim',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });
    this.groups = null;
  }

  setInputs(frameUBO, linSampler, dirView) {
    this.groups = this.tex.map((t) => this.device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: frameUBO } },
        { binding: 1, resource: linSampler },
        { binding: 2, resource: dirView },
        { binding: 3, resource: t.view },
      ],
    }));
  }

  get view() { return this.tex[this.cur].view; }

  /* 读当前、写另一张，然后切换；返回切换后的视图 */
  step(encoder) {
    const dst = this.tex[1 - this.cur];
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: dst.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.groups[this.cur]);
    pass.draw(3);
    pass.end();
    this.cur = 1 - this.cur;
    return dst.view;
  }
}

/* ---------- 破浪唇飘带 ---------- */
const LIP_WGSL = G0_DECL + G1_DECL + COMMON_WGSL + TERRAIN_WGSL + SHORE_WGSL + SHADOW_WGSL + SKY_WGSL + /* wgsl */`
struct LOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) alpha: f32,
  @location(2) wp: vec3f,
};
@vertex fn vs(@builtin(vertex_index) vi: u32) -> LOut {
  var o: LOut;
  let station = f32(vi / ${LIPV}u);
  let j = f32(vi % ${LIPV}u);
  let th = j / ${LIPV - 1}.0;
  let sx = (station / ${STATIONS - 1}.0 - 0.5) * 300.0;
  let hit = crestSearch(sx, 0);
  let seaLevel = F.extra2.x;
  let sw = shoreWave(hit.xz, seaLevel - terrainHeight(hit.xz));
  let crestY = seaLevel + sw.y;
  // 从浪峰向前抛出的弧线，落到浪脚
  let fall = sw.H * 0.9;
  let y = crestY + sw.H * 0.16 * sin(th * PI) * (1.0 - th) - fall * pow(th, 2.2);
  var wp = vec3f(hit.xz.x + sw.dir.x * sw.Xi * th, y, hit.xz.y + sw.dir.y * sw.Xi * th);
  if (hit.ok < 0.5) { wp = vec3f(sx, -100.0, 0.0); }   // 没找到浪峰：停到海底下面，避免拉出长条
  o.wp = wp;
  o.pos = F.viewProj * vec4f(wp, 1.0);
  o.uv = vec2f(sx * 0.11, th * 1.7 + F.camPos.w * 0.6);
  o.alpha = hit.ok * smoothstep(0.3, 0.55, sw.b) * (1.0 - smoothstep(1.05, 1.3, sw.b)) * (1.0 - th * th * th) * sw.k;
  return o;
}
@fragment fn fs(in: LOut) -> @location(0) vec4f {
  let a = textureSampleLevel(laceTex, linSamp, in.uv, 0.0);
  let b = textureSampleLevel(foamTex, linSamp, in.uv * 0.7, 0.0);
  var alpha = in.alpha * smoothstep(0.25, 0.75, a.x * 0.5 + b.x * 0.5 + in.alpha * 0.35);
  if (alpha < 0.01) { discard; }
  let L = normalize(F.sunDir.xyz);
  let lit = (F.sunColor.rgb * cloudsShadow(in.wp) * sunShadow(in.wp) * 0.55 / PI + skyIrradiance(vec3f(0.0, 1.0, 0.0)) * 0.9) * 0.9;
  return vec4f(lit * alpha, alpha);
}
`;

/* ---------- 粒子 ---------- */
const PART_COMPUTE_WGSL = FRAME_STRUCT + COMMON_WGSL + TERRAIN_WGSL + SHORE_WGSL + /* wgsl */`
struct Particle { pos: vec3f, life: f32, vel: vec3f, seed: f32 };
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var linSamp: sampler;
@group(0) @binding(2) var dirMapTex: texture_2d<f32>;
@group(0) @binding(3) var<storage, read_write> parts: array<Particle>;
@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= ${PARTICLES}u) { return; }
  var p = parts[i];
  let dt = F.sunDir.w;
  p.life -= dt;
  let seaLevel = F.extra2.x;
  if (p.life <= 0.0) {
    let h = pcg(i * 1973u + u32(F.jitter.z) * 9277u + 17u);
    let h2 = pcg(h);
    let h3 = pcg(h2);
    let sx = (pcgToUnit(h) - 0.5) * 300.0;
    let hit = crestSearch(sx, 0);
    if (hit.ok > 0.5) {
      let sw = shoreWave(hit.xz, seaLevel - terrainHeight(hit.xz));
      if (sw.b > 0.45 && sw.b < 1.2) {
        let r1 = pcgToUnit(h2);
        let r2 = pcgToUnit(h3);
        let r3 = pcgToUnit(pcg(h3));
        let side = vec2f(-sw.dir.y, sw.dir.x);
        let base = hit.xz + sw.dir * sw.Xi * (0.25 + 0.5 * r1) + side * (r2 - 0.5) * 1.6;
        p.pos = vec3f(base.x, seaLevel + sw.y + 0.1, base.y);
        p.vel = vec3f(sw.dir.x, 0.0, sw.dir.y) * (2.0 + 4.0 * r3) + vec3f(side.x, 0.0, side.y) * (r2 - 0.5) * 3.0 + vec3f(0.0, 2.0 + 3.5 * r1, 0.0);
        p.life = 0.7 + 1.1 * r3;
        p.seed = r2;
      } else {
        p.life = 0.0;
      }
    } else {
      p.life = 0.0;
    }
  } else {
    p.vel.y -= GRAV * dt;
    p.pos += p.vel * dt;
    if (p.pos.y < seaLevel - 0.4) { p.life = 0.0; }
  }
  parts[i] = p;
}
`;

const PART_RENDER_WGSL = G0_DECL + G1_DECL + COMMON_WGSL + SKY_WGSL + /* wgsl */`
struct POut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) alpha: f32,
};
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> POut {
  var o: POut;
  let p = particles[ii];
  let cx = f32(vi & 1u) * 2.0 - 1.0;
  let cy = f32((vi >> 1u) & 1u) * 2.0 - 1.0;
  let size = 0.02 + 0.035 * p.seed;
  let right = vec3f(F.view[0][0], F.view[1][0], F.view[2][0]);
  let up = vec3f(F.view[0][1], F.view[1][1], F.view[2][1]);
  let wp = p.pos + (right * cx + up * cy) * size;
  o.pos = F.viewProj * vec4f(wp, 1.0);
  o.uv = vec2f(cx, cy);
  // 3 万多个粒子沿破碎线挤在一起，alpha 稍大就会片叠加成白墙：压到很低的单粒子权重
  o.alpha = select(0.0, smoothstep(0.0, 0.25, p.life) * 0.045, p.life > 0.0);
  if (p.life <= 0.0) { o.pos = vec4f(2.0, 2.0, 2.0, 1.0); }
  return o;
}
@fragment fn fs(in: POut) -> @location(0) vec4f {
  let r = dot(in.uv, in.uv);
  if (r > 1.0) { discard; }
  let a = in.alpha * (1.0 - r) * (1.0 - r);
  let lit = F.sunColor.rgb * 0.5 / PI + skyIrradiance(vec3f(0.0, 1.0, 0.0)) * 0.9;
  return vec4f(lit * a, a);
}
`;

export class Surf {
  constructor(device, layouts, formats) {
    this.device = device;
    // 飘带网格：STATIONS × LIPV 个顶点
    const idx = new Uint32Array((STATIONS - 1) * (LIPV - 1) * 6);
    let k = 0;
    for (let s = 0; s < STATIONS - 1; s++) for (let j = 0; j < LIPV - 1; j++) {
      const a = s * LIPV + j, b = a + 1, c = a + LIPV, d = c + 1;
      idx[k++] = a; idx[k++] = b; idx[k++] = c; idx[k++] = b; idx[k++] = d; idx[k++] = c;
    }
    this.lipIndex = device.createBuffer({ label: 'lip-idx', size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.lipIndex, 0, idx);
    this.lipCount = idx.length;

    const blend = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } };
    const targets = [{ format: formats.color, blend }, { format: formats.velocity, writeMask: 0 }, { format: formats.mask, writeMask: 0 }];
    const lipMod = device.createShaderModule({ label: 'lip', code: LIP_WGSL });
    this.pLip = device.createRenderPipeline({
      label: 'lip',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.g0, layouts.g1] }),
      vertex: { module: lipMod, entryPoint: 'vs' },
      fragment: { module: lipMod, entryPoint: 'fs', targets },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: formats.depth, depthWriteEnabled: false, depthCompare: 'greater', depthBias: 2, depthBiasSlopeScale: 1.5 },
    });
    const pMod = device.createShaderModule({ label: 'particles', code: PART_RENDER_WGSL });
    this.pPart = device.createRenderPipeline({
      label: 'particles',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.g0, layouts.g1] }),
      vertex: { module: pMod, entryPoint: 'vs' },
      fragment: { module: pMod, entryPoint: 'fs', targets },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
      depthStencil: { format: formats.depth, depthWriteEnabled: false, depthCompare: 'greater' },
    });
    // 粒子缓冲
    this.particles = device.createBuffer({ label: 'particles', size: PARTICLES * 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const cMod = device.createShaderModule({ label: 'particles-sim', code: PART_COMPUTE_WGSL });
    this.cLayout = device.createBindGroupLayout({
      label: 'particles-sim',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    this.pSim = device.createComputePipeline({
      label: 'particles-sim',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.cLayout] }),
      compute: { module: cMod, entryPoint: 'main' },
    });
    this.cGroup = null;
  }

  setInputs(frameUBO, linSampler, dirView) {
    this.cGroup = this.device.createBindGroup({
      layout: this.cLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUBO } },
        { binding: 1, resource: linSampler },
        { binding: 2, resource: dirView },
        { binding: 3, resource: { buffer: this.particles } },
      ],
    });
  }

  simulate(encoder) {
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pSim);
    pass.setBindGroup(0, this.cGroup);
    pass.dispatchWorkgroups(Math.ceil(PARTICLES / 64));
    pass.end();
  }

  draw(pass) {
    // 破浪唇飘带：逐站点 crestSearch 命中的是"最靠海的那道正在破碎的浪"，
    // 相邻站点在浪线分支切换处会跳到另一道浪，飘带被拉成横跨数十米的白片；
    // 粒子已经承担浪花表现，这里只画粒子（pLip 管线与着色器保留备用）。
    // pass.setPipeline(this.pLip);
    // pass.setIndexBuffer(this.lipIndex, 'uint32');
    // pass.drawIndexed(this.lipCount);
    pass.setPipeline(this.pPart);
    pass.draw(4, PARTICLES);
  }
}
