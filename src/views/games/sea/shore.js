/* 近岸三件套：岸线模拟（泡沫 / 湿沙 / 薄水膜 / 残留）、破浪唇飘带、GPU 浪花粒子 */
import { CFG } from './config.js';
import { FS_VS } from './gpu.js';
import { G0_DECL, G1_DECL, FRAME_STRUCT, COMMON_WGSL, SHADOW_WGSL } from './wgsl.js';
import { TERRAIN_WGSL } from './terrain.js';
import { SHORE_WGSL } from './shore-wgsl.js';
import { SKY_WGSL } from './atmosphere.js';

export const PARTICLES = 32768;
const LIPV = CFG.lipVerts;
const STATION_X0 = -150;
const STATION_X1 = 150;
const STATIONS = Math.round((STATION_X1 - STATION_X0) / CFG.stationSpacing) + 1;
const SHORE_N = CFG.shoreN;
const DEPOSIT_UNIT = 1000;               // 固定点：1 单位 = 0.001 泡沫；每滴 0.02 → 20
const DEPOSIT_PER_DROP = 20;
const f = (v) => Number(v).toFixed(6);
const LIP_SIGT = CFG.absorption.map((v, i) => (v + CFG.scattering[i]).toFixed(6)).join(', ');

/* ---------- 岸线模拟 ---------- */
const SIM_WGSL = FRAME_STRUCT + COMMON_WGSL + TERRAIN_WGSL + SHORE_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var linSamp: sampler;
@group(0) @binding(2) var dirMapTex: texture_2d<f32>;
@group(0) @binding(3) var prevTex: texture_2d<f32>;
@group(0) @binding(4) var<storage, read> deposits: array<u32>;
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let xz = F.region.xy + (in.uv - 0.5) * F.region.w;
  let seaLevel = F.extra2.x;
  let ground = terrainHeight(xz);
  let depth = seaLevel - ground;
  let sw = shoreWave(xz, depth);
  let film = swashAt(depth, sw.sShore, sw.H);
  let prev = textureLoad(prevTex, vec2i(in.pos.xy), 0);
  let dt = F.sunDir.w;
  // 浪花粒子落地留泡沫（每滴 0.02，落在像素对应的岸线网格上）
  let cell = u32(in.pos.y) * ${SHORE_N}u + u32(in.pos.x);
  let dep = f32(deposits[cell]) / ${DEPOSIT_UNIT}.0;
  // 湿沙/水膜覆盖用平滑过渡（原先 thick>0 二值判定 → 干湿沙分界是一条硬直线）
  let filmCov = smoothstep(0.0, 0.02, film.thick);
  let waveOver = smoothstep(-0.03, 0.06, seaLevel + sw.y - ground);
  let covered = max(filmCov, waveOver);
  let coveredB = covered > 0.5;
  let foamIn = max(sw.foam, covered * 0.35 * smoothstep(0.3, 0.0, depth)) + dep;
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
    const N = SHORE_N;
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
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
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

  setInputs(frameUBO, linSampler, dirView, deposits) {
    this.groups = this.tex.map((t) => this.device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: frameUBO } },
        { binding: 1, resource: linSampler },
        { binding: 2, resource: dirView },
        { binding: 3, resource: t.view },
        { binding: 4, resource: { buffer: deposits } },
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

/* ---------- 破浪唇站位预计算（每帧一次 GPU compute，间距 0.6 m） ---------- */
const STATION_WGSL = FRAME_STRUCT + COMMON_WGSL + TERRAIN_WGSL + SHORE_WGSL + /* wgsl */`
struct Station { a: vec4f, b: vec4f, c: vec4f };
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var linSamp: sampler;
@group(0) @binding(2) var dirMapTex: texture_2d<f32>;
@group(0) @binding(3) var<storage, read_write> stations: array<Station>;
@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= ${STATIONS}u) { return; }
  let sx = ${f(STATION_X0)} + f32(i) * ${f(CFG.stationSpacing)};
  let hit = crestSearch(sx, 0);
  var st: Station;
  st.a = vec4f(0.0, 0.0, 0.0, 0.0);
  st.b = vec4f(0.0);
  st.c = vec4f(0.0);
  if (hit.ok > 0.5) {
    let seaLevel = F.extra2.x;
    let sw = shoreWave(hit.xz, seaLevel - terrainHeight(hit.xz));
    // 只有 b∈[0.3,1.1] 且 wBore<0.6 的站位生成唇幕；两端与临界处淡出避免硬边
    let valid = sw.k > 0.5 && sw.b > 0.3 && sw.b < 1.1 && sw.wBore < 0.6;
    let fade = smoothstep(0.3, 0.46, sw.b) * (1.0 - smoothstep(0.94, 1.1, sw.b)) * (1.0 - smoothstep(0.46, 0.6, sw.wBore));
    st.a = vec4f(hit.xz.x, hit.xz.y, select(0.0, 1.0, valid), sw.b);
    st.b = vec4f(sw.wBore, sw.H, sw.Xi, sw.k);
    st.c = vec4f(sw.dir.x, sw.dir.y, seaLevel + sw.y, fade);
  }
  stations[i] = st;
}
`;

/* ---------- 破浪唇飘带 ---------- */
const LIP_WGSL = G0_DECL + G1_DECL + COMMON_WGSL + SHADOW_WGSL + SKY_WGSL + /* wgsl */`
const LIP_SIGT: vec3f = vec3f(${LIP_SIGT});
struct LOut {
  @builtin(position) pos: vec4f,
  @location(0) wp: vec3f,
  @location(1) uv: vec2f,
  @location(2) t: f32,
  @location(3) alpha: f32,
  @location(4) thick: f32,
};
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) seg: u32) -> LOut {
  var o: LOut;
  let side = vi & 1u;              // 0 = 左站，1 = 右站：三角带交替
  let j = vi >> 1u;                // 0..LIPV-1
  let sL = stations[seg];
  let sR = stations[seg + 1u];
  let stA = select(sL.a, sR.a, side == 1u);
  let stB = select(sL.b, sR.b, side == 1u);
  let stC = select(sL.c, sR.c, side == 1u);
  // 相邻站位分支跳变（浪峰线不连续）时整段退化丢弃，避免拉出横跨数十米的白片
  let dx = sR.a.x - sL.a.x;
  let dz = sR.a.y - sL.a.y;
  let gap = sqrt(dx * dx + dz * dz);
  let ok = sL.a.z * sR.a.z * select(0.0, 1.0, gap < 3.5);
  let root = stA.xy;
  let H = max(stB.y, 0.03);
  let dir = stC.xy;
  let rootY = stC.z;
  let seaLevel = F.extra2.x;
  var t = 0.0;
  var wp = vec3f(root.x, rootY, root.y);
  var rootFade = 0.0;
  if (j == 0u) {
    // 2 个峰后衔接点：贴在浪峰背面，alpha 为 0，和浪面无缝相接
    wp = vec3f(root.x - dir.x * 0.45, rootY - 0.06, root.y - dir.y * 0.45);
  } else if (j >= 2u) {
    // 18 个唇幕点：t 从根部 0 到尖端 1
    t = f32(j - 2u) / ${LIPV - 3}.0;
    // 从浪峰以水平初速 v0 抛出，做弹道下落：p(t) = root + v0*τ*dirHoriz + (0, -0.5*g*τ², 0)
    let v0 = 1.6 * sqrt(H);
    let fall = H * 0.9;
    let tf = sqrt(max(2.0 * fall / GRAV, 0.0001));
    let tau = t * tf;
    wp = vec3f(root.x + dir.x * v0 * tau, rootY - 0.5 * GRAV * tau * tau, root.y + dir.y * v0 * tau);
    rootFade = smoothstep(0.0, 0.16, t);
  }
  let sx = ${f(STATION_X0)} + (f32(seg) + f32(side)) * ${f(CFG.stationSpacing)};
  o.wp = wp;
  o.uv = vec2f(sx * 0.18, t * 1.65 + F.camPos.w * 0.18);
  o.t = t;
  o.alpha = ok * stC.w * rootFade;
  o.thick = mix(0.6, 0.015, clamp(t * 1.08, 0.0, 1.0));
  o.pos = select(vec4f(2.0, 2.0, 2.0, 1.0), F.viewProj * vec4f(wp, 1.0), ok > 0.5 && o.alpha > 0.002);
  return o;
}
@fragment fn fs(in: LOut) -> @location(0) vec4f {
  let L = normalize(F.sunDir.xyz);
  let V = normalize(F.camPos.xyz - in.wp);
  // 几何法线（薄片双面：法线朝向视线一侧）
  var N = cross(dpdx(in.wp), dpdy(in.wp));
  let nl = length(N);
  N = select(vec3f(0.0, 1.0, 0.0), N / max(nl, 1e-5), nl > 1e-5);
  if (dot(N, V) < 0.0) { N = -N; }
  let NoV = clamp(dot(N, V), 0.0, 1.0);
  let fres = fresnelDielectric(NoV, IOR);
  let sun = F.sunColor.rgb * cloudsShadow(in.wp) * sunShadow(in.wp) * breakersSprayShadow(in.wp, 0.35);
  let R = reflect(-V, N);
  let skyRefl = skyReflectionRadiance(R);
  let transT = exp(-LIP_SIGT * in.thick);
  let sssCol = vec3f(0.42, 0.92, 0.78);
  let amb = skyIrradiance(vec3f(0.0, 1.0, 0.0));
  let refl = skyRefl * fres;
  // 透射：太阳从背后穿过薄片 → exp(-sigT*厚度) * sssCol
  let back = 0.25 + 0.4 * max(dot(-V, L), 0.0);
  let transBody = transT * sssCol * (sun * back + amb * 0.9) * (1.0 - fres);
  // 曝气条纹：沿唇幕从根到尖 0 → 1，让尖端变成白色蕾丝
  let lc = textureSampleLevel(laceTex, linSamp, in.uv, 0.0);
  let fp = textureSampleLevel(foamTex, linSamp, in.uv * 0.7, 0.0);
  let aer = clamp(in.t * (0.9 + 0.35 * lc.z) + (lc.x - 0.5) * 0.25 * in.t, 0.0, 1.0);
  let foamCol = vec3f(0.93, 0.96, 0.98) * (sun * 0.5 / PI + amb * 0.95);
  let col = mix(refl + transBody, foamCol, aer * 0.8);
  // 蕾丝孔洞：尖端曝气区镂空成泡沫筋络
  let laceMask = mix(1.0, smoothstep(0.18, 0.72, lc.x * 0.55 + fp.x * 0.5 + aer * 0.35), aer);
  let alpha = in.alpha * clamp((0.28 + 0.62 * aer) * (0.25 + 0.75 * laceMask), 0.0, 1.0);
  if (alpha < 0.008) { discard; }
  return vec4f(col * alpha, alpha);
}
`;

/* ---------- 粒子 ---------- */
const PART_COMPUTE_WGSL = FRAME_STRUCT + COMMON_WGSL + /* wgsl */`
struct Particle { pos: vec3f, life: f32, vel: vec3f, seed: f32 };
struct Station { a: vec4f, b: vec4f, c: vec4f };
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<storage, read> stations: array<Station>;
@group(0) @binding(2) var<storage, read_write> parts: array<Particle>;
@group(0) @binding(3) var<storage, read_write> deposits: array<atomic<u32>>;
@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= ${PARTICLES}u) { return; }
  var p = parts[i];
  let dt = F.sunDir.w;
  let seaLevel = F.extra2.x;
  if (p.life <= 0.0) {
    let h = pcg(i * 1973u + u32(F.jitter.z) * 9277u + 17u);
    let h2 = pcg(h);
    let h3 = pcg(h2);
    // 从预计算的破浪唇站位里随机取一个（只从有效站位发射）
    let si = min(u32(pcgToUnit(h) * ${STATIONS}.0), ${STATIONS - 1}u);
    let st = stations[si];
    if (st.a.z > 0.5 && st.c.w > 0.02) {
      let dir = st.c.xy;
      let H = max(st.b.y, 0.05);
      let Xi = st.b.z;
      let r1 = pcgToUnit(h2);
      let r2 = pcgToUnit(h3);
      let r3 = pcgToUnit(pcg(h3));
      let side = vec2f(-dir.y, dir.x);
      // 唇前缘/落水冲击点一带：越靠近 b≈0.85~1.05（落水）抛得越高
      let crash = smoothstep(0.55, 0.95, st.a.w);
      let base = st.a.xy + dir * Xi * (0.15 + 0.75 * r1) + side * (r2 - 0.5) * 1.6;
      let v0 = 1.6 * sqrt(H);
      p.pos = vec3f(base.x, seaLevel + H * (0.25 + 0.55 * crash) + 0.1 + H * 0.25 * r1, base.y);
      p.vel = vec3f(dir.x, 0.0, dir.y) * (v0 * (0.45 + 0.9 * r3) * (0.7 + 0.6 * crash))
            + vec3f(side.x, 0.0, side.y) * (r2 - 0.5) * 3.0
            + vec3f(0.0, (1.2 + 2.6 * sqrt(H)) * (0.5 + 0.9 * r1) * (0.65 + 0.55 * crash), 0.0);
      p.life = 0.6 + 1.15 * r3 + 0.4 * crash;
      p.seed = r2;
    } else {
      p.life = 0.0;
    }
  } else {
    p.vel.y -= GRAV * dt;
    p.pos += p.vel * dt;
    // 落回水面：在落点通过岸线模拟的 deposit 通道留泡沫（每滴 0.02）
    let seaLevel2 = F.extra2.x;
    if (p.pos.y <= seaLevel2 + 0.02 && p.vel.y < 0.0) {
      let suv = shoreUV(p.pos.xz);
      if (suv.x > 0.0 && suv.x < 1.0 && suv.y > 0.0 && suv.y < 1.0) {
        let ix = clamp(i32(floor(suv.x * ${SHORE_N}.0)), 0, ${SHORE_N - 1});
        let iy = clamp(i32(floor((1.0 - suv.y) * ${SHORE_N}.0)), 0, ${SHORE_N - 1});
        atomicAdd(&deposits[iy * ${SHORE_N} + ix], ${DEPOSIT_PER_DROP}u);
        p.life = 0.0;
      } else if (p.pos.y < seaLevel2 - 2.0) {
        p.life = 0.0;
      }
    }
  }
  parts[i] = p;
}
`;

const CLEAR_DEPOSIT_WGSL = /* wgsl */`
@group(0) @binding(0) var<storage, read_write> dep: array<u32>;
@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i < ${SHORE_N * SHORE_N}u) { dep[i] = 0u; }
}
`;

const PART_RENDER_WGSL = G0_DECL + G1_DECL + COMMON_WGSL + SHADOW_WGSL + SKY_WGSL + /* wgsl */`
struct POut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) alpha: f32,
  @location(2) light: vec3f,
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
  let sun = F.sunColor.rgb * cloudsShadow(p.pos) * sunShadow(p.pos) * mix(1.0, breakersSprayShadow(p.pos, 1.0), 0.6);
  o.light = sun * 0.5 / PI + skyIrradiance(vec3f(0.0, 1.0, 0.0)) * 0.9;
  if (p.life <= 0.0) { o.pos = vec4f(2.0, 2.0, 2.0, 1.0); }
  return o;
}
@fragment fn fs(in: POut) -> @location(0) vec4f {
  let r = dot(in.uv, in.uv);
  if (r > 1.0) { discard; }
  let a = in.alpha * (1.0 - r) * (1.0 - r);
  return vec4f(in.light * a, a);
}
`;

export class Surf {
  constructor(device, layouts, formats) {
    this.device = device;
    // 站位 storage：STATIONS × Station(48 bytes)，首帧前清零
    this.stations = device.createBuffer({ label: 'lip-stations', size: STATIONS * 48, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.stations, 0, new Float32Array(STATIONS * 12));
    this.lipSegments = STATIONS - 1;

    const blend = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } };
    const targets = [{ format: formats.color, blend }, { format: formats.velocity, writeMask: 0 }, { format: formats.mask, writeMask: 0 }];
    const lipMod = device.createShaderModule({ label: 'lip', code: LIP_WGSL });
    this.pLip = device.createRenderPipeline({
      label: 'lip',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.g0, layouts.g1] }),
      vertex: { module: lipMod, entryPoint: 'vs' },
      fragment: { module: lipMod, entryPoint: 'fs', targets },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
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
    // 粒子缓冲 + 落水 deposit 缓冲（1MB 固定点计数，每帧岸线模拟读取后清零）
    this.particles = device.createBuffer({ label: 'particles', size: PARTICLES * 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.particles, 0, new Uint8Array(PARTICLES * 32));
    this.deposits = device.createBuffer({ label: 'shore-deposits', size: SHORE_N * SHORE_N * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.deposits, 0, new Uint8Array(SHORE_N * SHORE_N * 4));

    // 站位预计算 compute
    const stMod = device.createShaderModule({ label: 'lip-stations', code: STATION_WGSL });
    this.stLayout = device.createBindGroupLayout({
      label: 'lip-stations',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    this.pStation = device.createComputePipeline({
      label: 'lip-stations',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.stLayout] }),
      compute: { module: stMod, entryPoint: 'main' },
    });
    this.stationGroup = null;

    // 粒子 compute
    const cMod = device.createShaderModule({ label: 'particles-sim', code: PART_COMPUTE_WGSL });
    this.cLayout = device.createBindGroupLayout({
      label: 'particles-sim',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    this.pSim = device.createComputePipeline({
      label: 'particles-sim',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.cLayout] }),
      compute: { module: cMod, entryPoint: 'main' },
    });
    this.cGroup = null;
    // deposit 清零 compute
    const clrMod = device.createShaderModule({ label: 'clear-deposits', code: CLEAR_DEPOSIT_WGSL });
    this.pClear = device.createComputePipeline({
      label: 'clear-deposits',
      layout: 'auto',
      compute: { module: clrMod, entryPoint: 'main' },
    });
    this.clearGroup = device.createBindGroup({
      layout: this.pClear.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.deposits } }],
    });
  }

  setInputs(frameUBO, linSampler, dirView) {
    this.stationGroup = this.device.createBindGroup({
      layout: this.stLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUBO } },
        { binding: 1, resource: linSampler },
        { binding: 2, resource: dirView },
        { binding: 3, resource: { buffer: this.stations } },
      ],
    });
    this.cGroup = this.device.createBindGroup({
      layout: this.cLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUBO } },
        { binding: 1, resource: { buffer: this.stations } },
        { binding: 2, resource: { buffer: this.particles } },
        { binding: 3, resource: { buffer: this.deposits } },
      ],
    });
  }

  simulate(encoder) {
    // 1) 逐帧刷新 0.6 m 间距的破浪唇站位（crestSearch 只跑 501 次，而不是每顶点一次）
    {
      const pass = encoder.beginComputePass();
      pass.setPipeline(this.pStation);
      pass.setBindGroup(0, this.stationGroup);
      pass.dispatchWorkgroups(Math.ceil(STATIONS / 64));
      pass.end();
    }
    // 2) 岸线模拟已读取上一帧 deposit，这里清零供本帧粒子写入
    {
      const pass = encoder.beginComputePass();
      pass.setPipeline(this.pClear);
      pass.setBindGroup(0, this.clearGroup);
      pass.dispatchWorkgroups(Math.ceil((SHORE_N * SHORE_N) / 64));
      pass.end();
    }
    // 3) 粒子更新与发射（落水写 deposit）
    {
      const pass = encoder.beginComputePass();
      pass.setPipeline(this.pSim);
      pass.setBindGroup(0, this.cGroup);
      pass.dispatchWorkgroups(Math.ceil(PARTICLES / 64));
      pass.end();
    }
  }

  draw(pass) {
    // 破浪唇飘带：每段一个实例（相邻两站 × 20 顶点三角带），不连续段在顶点阶段退化丢弃
    pass.setPipeline(this.pLip);
    pass.draw(LIPV * 2, this.lipSegments);
    pass.setPipeline(this.pPart);
    pass.draw(4, PARTICLES);
  }
}
