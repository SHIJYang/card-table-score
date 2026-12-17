/* 波浪：多级联 FFT（文档「波浪：多级联 FFT」）
 * 256×256 复数谱 × 4 级联，行/列逆变换一次打包四个实场，
 * Jacobian 压缩生成泡沫并做时间累积，Mip 链用两个计算通道做盒式滤波。
 */
import { CFG } from './config.js';
import { computePipeline } from './gpu.js';

const N = CFG.fftSize;
const C = CFG.cascades;
const NN = N * N;
const U_FLOATS = 44;

const SPEC_WGSL = /* wgsl */`
struct Sys {
  scale: f32, windSpeed: f32, dir: vec2f, fetch: f32, spreadBlend: f32,
  swell: f32, gamma: f32, shortWavesFade: f32, pad0: f32, pad1: f32, pad2: f32,
};
struct SpecU {
  sys: array<Sys, 2>,
  sizes: vec4f,
  time: f32, dt: f32, chop: f32, pad: f32,
  foam: vec4f,   // foamBias, foamGain, foamDecay, foamAdd
};
const N: u32 = ${N}u;
const NN: u32 = ${NN}u;
const DEPTH: f32 = ${CFG.depth.toFixed(1)};
const G: f32 = 9.81;
`;

const PCG_WGSL = /* wgsl */`
fn pcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
fn pcgToUnit(h: u32) -> f32 { return f32(h >> 8u) / 16777216.0 + 0.5 / 16777216.0; }
`;

const INIT_WGSL = SPEC_WGSL + PCG_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> U: SpecU;
@group(0) @binding(1) var<storage, read_write> h0: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> wave: array<vec4f>;

fn spectrum(s: Sys, kLen: f32, kx: f32, kz: f32) -> f32 {
  let kd = min(kLen * DEPTH, 20.0);
  let th = tanh(kd);
  let omega = sqrt(G * kLen * th);
  let domega = G * (DEPTH * kLen / (cosh(kd) * cosh(kd)) + th) / (2.0 * omega);
  // TMA 浅水修正
  let omegaH = omega * sqrt(DEPTH / G);
  var tma = 1.0;
  if (omegaH <= 1.0) { tma = omegaH * omegaH * 0.5; }
  else if (omegaH < 2.0) { tma = 1.0 - (2.0 - omegaH) * (2.0 - omegaH) * 0.5; }
  // JONSWAP
  let alpha = 0.076 * pow(G * s.fetch / (s.windSpeed * s.windSpeed), -0.22);
  let omegaPeak = 22.0 * pow(s.windSpeed * s.fetch / (G * G), -0.33);
  let sigma = select(0.09, 0.07, omega <= omegaPeak);
  let r = exp(-(omega - omegaPeak) * (omega - omegaPeak) / (2.0 * sigma * sigma * omegaPeak * omegaPeak));
  let S = s.scale * tma * alpha * G * G / pow(omega, 5.0) * exp(-1.25 * pow(omegaPeak / omega, 4.0)) * pow(s.gamma, r);
  // 方向展布：cos² 与 cos^(2s) 按 spreadBlend 混合
  let ratio = omega / omegaPeak;
  var spreadPower = 6.97 * pow(abs(ratio), 5.0);
  if (omega > omegaPeak) { spreadPower = 9.77 * pow(abs(ratio), -2.5); }
  let sp = spreadPower + 16.0 * s.swell * s.swell * tanh(min(ratio, 20.0));
  var norm = 0.393 + 0.0590 * sp - 9.53e-4 * sp * sp + 1.07e-5 * sp * sp * sp - 4.80e-8 * sp * sp * sp * sp;
  if (sp < 5.0) { norm = 0.163 + 0.192 * sp - 0.044 * sp * sp + 0.00776 * sp * sp * sp - 0.000564 * sp * sp * sp * sp; }
  let dTheta = atan2(kz, kx) - atan2(s.dir.y, s.dir.x);
  let cos2s = norm * pow(max(abs(cos(dTheta * 0.5)), 1e-6), 2.0 * sp);
  let base = pow(max(cos(dTheta), 0.0), 2.0) * 2.0 / 3.14159265;
  let D = mix(base, cos2s, s.spreadBlend);
  let fade = exp(-s.shortWavesFade * s.shortWavesFade * kLen * kLen);
  return S * D * fade * domega;
}

@compute @workgroup_size(16, 16, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let x = gid.x; let y = gid.y; let c = gid.z;
  if (x >= N || y >= N) { return; }
  let idx = c * NN + y * N + x;
  let L = U.sizes[c];
  let dk = 6.28318530718 / L;
  let kx = (f32(x) - 128.0) * dk;
  let kz = (f32(y) - 128.0) * dk;
  let kLen = sqrt(kx * kx + kz * kz);
  let lowCut = select(6.0 * 6.28318530718 / L, 1e-4, c == 0u);
  let cn = min(c + 1u, 3u);
  let highCut = select(6.0 * 6.28318530718 / U.sizes[cn], 9999.0, c == 3u);
  var amp = 0.0;
  if (kLen >= lowCut && kLen < highCut && kLen > 1e-6) {
    let s0 = spectrum(U.sys[0], kLen, kx, kz);
    let s1 = spectrum(U.sys[1], kLen, kx, kz);
    amp = 0.5 * sqrt(max(s0 + s1, 0.0) / kLen * dk * dk);
  }
  let seed = idx * 4u + 1337u * 7919u;
  let u1 = pcgToUnit(pcg(seed));
  let u2 = pcgToUnit(pcg(seed + 1u));
  let r = sqrt(-2.0 * log(max(u1, 1e-9)));
  h0[idx] = vec4f(r * cos(6.28318530718 * u2) * amp, r * sin(6.28318530718 * u2) * amp, 0.0, 0.0);
  let kd = min(kLen * DEPTH, 20.0);
  let omega = sqrt(G * kLen * tanh(kd));
  wave[idx] = vec4f(kx, kz, select(0.0, 1.0 / kLen, kLen > 1e-6), omega);
}
`;

/* 共轭缓冲：tmp[idx] = (h0.x, h0.y, h0(-k).x, -h0(-k).y)，随后拷回 h0 并清泡沫 */
const CONJ_WGSL = SPEC_WGSL + /* wgsl */`
@group(0) @binding(0) var<storage, read> h0: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> h0c: array<vec4f>;
@compute @workgroup_size(16, 16, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let x = gid.x; let y = gid.y; let c = gid.z;
  if (x >= N || y >= N) { return; }
  let idx = c * NN + y * N + x;
  let idxm = c * NN + ((N - y) % N) * N + ((N - x) % N);
  let a = h0[idx]; let b = h0[idxm];
  h0c[idx] = vec4f(a.x, a.y, b.x, -b.y);
}
`;

const COPY_WGSL = SPEC_WGSL + /* wgsl */`
@group(0) @binding(0) var<storage, read> h0c: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> h0: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> foamAcc: array<f32>;
@compute @workgroup_size(16, 16, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= N || gid.y >= N) { return; }
  let idx = gid.z * NN + gid.y * N + gid.x;
  h0[idx] = h0c[idx];
  foamAcc[idx] = 0.0;
}
`;

/* 行/列变换共用：8 级 radix-2 蝶形，位反转装载，共享内存 256 元素 × 2 个 vec4 */
const FFT_WGSL = /* wgsl */`
var<workgroup> s: array<vec4f, 512>;
fn cmul2(v: vec4f, w: vec4f) -> vec4f {
  return vec4f(v.x * w.x - v.y * w.y, v.x * w.y + v.y * w.x,
               v.z * w.x - v.w * w.y, v.z * w.y + v.w * w.x);
}
fn fft(lid: vec3u, a0: vec4f, a1: vec4f, b0: vec4f, b1: vec4f) {
  let base = lid.x * 2u;
  let j0 = reverseBits(base) >> 24u;
  let j1 = reverseBits(base + 1u) >> 24u;
  s[2u * j0] = a0; s[2u * j0 + 1u] = a1;
  s[2u * j1] = b0; s[2u * j1 + 1u] = b1;
  workgroupBarrier();
  for (var stage = 0u; stage < 8u; stage = stage + 1u) {
    let half = 1u << stage;
    let span = half << 1u;
    let grp = lid.x / half;
    let pos = lid.x % half;
    let i0 = grp * span + pos;
    let i1 = i0 + half;
    let ang = 3.14159265359 * f32(pos) / f32(half);
    let w = vec4f(cos(ang), sin(ang), cos(ang), sin(ang));
    let t0 = cmul2(w, s[2u * i1]);
    let t1 = cmul2(w, s[2u * i1 + 1u]);
    let u0 = s[2u * i0];
    let u1 = s[2u * i0 + 1u];
    workgroupBarrier();
    s[2u * i0] = u0 + t0; s[2u * i0 + 1u] = u1 + t1;
    s[2u * i1] = u0 - t0; s[2u * i1 + 1u] = u1 - t1;
    workgroupBarrier();
  }
}
`;

const ROW_WGSL = SPEC_WGSL + FFT_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> U: SpecU;
@group(0) @binding(1) var<storage, read> h0: array<vec4f>;
@group(0) @binding(2) var<storage, read> wave: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> tmp: array<vec4f>;

@compute @workgroup_size(128, 1, 1)
fn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_id) lid: vec3u) {
  let row = wg.x; let c = wg.y;
  var a0 = vec4f(0.0); var a1 = vec4f(0.0); var b0 = vec4f(0.0); var b1 = vec4f(0.0);
  for (var e = 0u; e < 2u; e = e + 1u) {
    let x = lid.x + e * 128u;
    let idx = c * NN + row * N + x;
    let hv = h0[idx]; let w = wave[idx];
    let ph = w.w * U.time;
    let cs = cos(ph); let sn = sin(ph);
    // h = h0 e^{i·ph} + conj(h0(-k)) e^{-i·ph}
    let hr = hv.x * cs - hv.y * sn + hv.z * cs + hv.w * sn;
    let hi = hv.x * sn + hv.y * cs - hv.z * sn + hv.w * cs;
    let kx = w.x; let kz = w.y; let ik = w.z;
    let fx = kx * ik; let fz = kz * ik;
    let q = -kx * kz * ik;
    let aa = -kx * kx * ik; let bb = -kz * kz * ik;
    // c0 = Dx + i·Dz；c1 = Dy + i·dDx/dz；c2 = dDy/dx + i·dDy/dz；c3 = dDx/dx + i·dDz/dz
    let p0 = vec4f(-(fx * hi + fz * hr), fx * hr - fz * hi, hr - q * hi, hi + q * hr);
    let p1 = vec4f(-(kx * hi + kz * hr), kx * hr - kz * hi, aa * hr - bb * hi, aa * hi + bb * hr);
    if (e == 0u) { a0 = p0; a1 = p1; } else { b0 = p0; b1 = p1; }
  }
  fft(lid, a0, a1, b0, b1);
  for (var e = 0u; e < 2u; e = e + 1u) {
    let x = lid.x + e * 128u;
    let i = lid.x * 2u + e;
    let idx = c * NN + row * N + x;
    tmp[2u * idx] = s[2u * i];
    tmp[2u * idx + 1u] = s[2u * i + 1u];
  }
}
`;

const COL_WGSL = SPEC_WGSL + FFT_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> U: SpecU;
@group(0) @binding(1) var<storage, read> tmp: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> foamAcc: array<f32>;
@group(0) @binding(3) var<storage, read_write> dispBuf: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> derivBuf: array<vec4f>;
@group(0) @binding(5) var dispTex: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(6) var derivTex: texture_storage_2d_array<rgba16float, write>;

@compute @workgroup_size(128, 1, 1)
fn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_id) lid: vec3u) {
  let col = wg.x; let c = wg.y;
  var a0 = vec4f(0.0); var a1 = vec4f(0.0); var b0 = vec4f(0.0); var b1 = vec4f(0.0);
  for (var e = 0u; e < 2u; e = e + 1u) {
    let y = lid.x + e * 128u;
    let idx = c * NN + y * N + col;
    if (e == 0u) { a0 = tmp[2u * idx]; a1 = tmp[2u * idx + 1u]; }
    else { b0 = tmp[2u * idx]; b1 = tmp[2u * idx + 1u]; }
  }
  fft(lid, a0, a1, b0, b1);
  for (var e = 0u; e < 2u; e = e + 1u) {
    let y = lid.x + e * 128u;
    let i = lid.x * 2u + e;
    let sign = select(-1.0, 1.0, ((col + y) & 1u) == 0u);
    let p0 = s[2u * i] * sign;
    let p1 = s[2u * i + 1u] * sign;
    let Dx = p0.x; let Dz = p0.y;
    let Dy = p0.z; let dDxdz = p0.w;
    let dDydx = p1.x; let dDydz = p1.y;
    let dDxdx = p1.z; let dDzdz = p1.w;
    let lam = U.chop;
    // Jacobian 压缩 → 泡沫生成与衰减
    let jxx = lam * dDxdx + 1.0;
    let jzz = lam * dDzdz + 1.0;
    let jxz = lam * dDxdz;
    let J = jxx * jzz - jxz * jxz;
    let gen = clamp((U.foam.x - J) * U.foam.y, 0.0, 1.0);
    let idx = c * NN + y * N + col;
    let f = foamAcc[idx] * exp(-U.foam.z * U.dt) + gen * U.foam.w * U.dt;
    let fNew = clamp(max(f, gen * 0.5), 0.0, 1.5);
    foamAcc[idx] = fNew;
    let dv = vec4f(lam * Dx, Dy, lam * Dz, fNew);
    let dv2 = vec4f(dDydx, dDydz, lam * dDxdx, lam * dDzdz);
    dispBuf[idx] = dv;
    derivBuf[idx] = dv2;
    textureStore(dispTex, vec2i(i32(col), i32(y)), i32(c), dv);
    textureStore(derivTex, vec2i(i32(col), i32(y)), i32(c), dv2);
  }
}
`;

/* Mip 通道 A：16×16 线程负责 level 0 的 32×32 纹素，逐级降到 level 5 */
const MIPA_WGSL = SPEC_WGSL + /* wgsl */`
@group(0) @binding(0) var<storage, read> src: array<vec4f>;
@group(0) @binding(1) var t1: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(2) var t2: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(3) var t3: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(4) var t4: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(5) var t5: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(6) var<storage, read_write> mid: array<vec4f>;
var<workgroup> s: array<vec4f, 1024>;

@compute @workgroup_size(16, 16, 1)
fn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_id) lid: vec3u) {
  let c = wg.z;
  let ox = wg.x * 32u; let oy = wg.y * 32u;
  let bx = lid.x * 2u; let by = lid.y * 2u;
  s[by * 32u + bx] = src[c * NN + (oy + by) * N + ox + bx];
  s[by * 32u + bx + 1u] = src[c * NN + (oy + by) * N + ox + bx + 1u];
  s[(by + 1u) * 32u + bx] = src[c * NN + (oy + by + 1u) * N + ox + bx];
  s[(by + 1u) * 32u + bx + 1u] = src[c * NN + (oy + by + 1u) * N + ox + bx + 1u];
  workgroupBarrier();
  var n = 16u; var stride = 2u;
  for (var l = 1u; l <= 5u; l = l + 1u) {
    var v = vec4f(0.0);
    if (lid.x < n && lid.y < n) {
      let i0 = (lid.y * stride) * 32u + lid.x * stride;
      v = 0.25 * (s[i0] + s[i0 + stride] + s[i0 + stride * 32u] + s[i0 + stride * 32u + stride]);
    }
    workgroupBarrier();
    if (lid.x < n && lid.y < n) {
      s[lid.y * 32u + lid.x] = v;
      let px = i32(wg.x * n + lid.x); let py = i32(wg.y * n + lid.y);
      if (l == 1u) { textureStore(t1, vec2i(px, py), i32(c), v); }
      else if (l == 2u) { textureStore(t2, vec2i(px, py), i32(c), v); }
      else if (l == 3u) { textureStore(t3, vec2i(px, py), i32(c), v); }
      else if (l == 4u) { textureStore(t4, vec2i(px, py), i32(c), v); }
      else {
        textureStore(t5, vec2i(px, py), i32(c), v);
        mid[c * 64u + (wg.y + lid.y) * 8u + wg.x + lid.x] = v;
      }
    }
    workgroupBarrier();
    n = n >> 1u;
    stride = stride << 1u;
  }
}
`;

/* Mip 通道 B：8×8 线程，从 level 5 的 8×8 降到 level 8 的 1×1 */
const MIPB_WGSL = SPEC_WGSL + /* wgsl */`
@group(0) @binding(0) var<storage, read> mid: array<vec4f>;
@group(0) @binding(1) var t6: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(2) var t7: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(3) var t8: texture_storage_2d_array<rgba16float, write>;
var<workgroup> s: array<vec4f, 64>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_id) lid: vec3u) {
  let c = wg.z;
  s[lid.y * 8u + lid.x] = mid[c * 64u + lid.y * 8u + lid.x];
  workgroupBarrier();
  var n = 4u; var stride = 2u;
  for (var l = 6u; l <= 8u; l = l + 1u) {
    var v = vec4f(0.0);
    if (lid.x < n && lid.y < n) {
      let i0 = (lid.y * stride) * 8u + lid.x * stride;
      v = 0.25 * (s[i0] + s[i0 + stride] + s[i0 + stride * 8u] + s[i0 + stride * 8u + stride]);
    }
    workgroupBarrier();
    if (lid.x < n && lid.y < n) {
      s[lid.y * 8u + lid.x] = v;
      let p = vec2i(i32(lid.x), i32(lid.y));
      if (l == 6u) { textureStore(t6, p, i32(c), v); }
      else if (l == 7u) { textureStore(t7, p, i32(c), v); }
      else { textureStore(t8, p, i32(c), v); }
    }
    workgroupBarrier();
    n = n >> 1u;
    stride = stride << 1u;
  }
}
`;

export class OceanFFT {
  constructor(device) {
    this.device = device;
    const sb = GPUBufferUsage.STORAGE;
    const n4 = C * NN * 16;
    this.h0 = device.createBuffer({ size: n4, usage: sb });
    this.h0c = device.createBuffer({ size: n4, usage: sb });
    this.wave = device.createBuffer({ size: n4, usage: sb });
    this.tmp = device.createBuffer({ size: n4 * 2, usage: sb });
    this.foamAcc = device.createBuffer({ size: C * NN * 4, usage: sb });
    this.dispBuf = device.createBuffer({ size: n4, usage: sb });
    this.derivBuf = device.createBuffer({ size: n4, usage: sb });
    this.mid = [device.createBuffer({ size: 256 * 16, usage: sb }), device.createBuffer({ size: 256 * 16, usage: sb })];
    this.ubo = device.createBuffer({ size: U_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.u = new Float32Array(U_FLOATS);

    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC;
    const mk = (label) => device.createTexture({ label, size: [N, N, C], format: 'rgba16float', mipLevelCount: 9, usage });
    this.dispTex = mk('ocean-disp');
    this.derivTex = mk('ocean-deriv');
    this.dispView = this.dispTex.createView({ dimension: '2d-array' });
    this.derivView = this.derivTex.createView({ dimension: '2d-array' });
    const mip = (t, l) => t.createView({ dimension: '2d-array', baseMipLevel: l, mipLevelCount: 1 });

    this.pInit = computePipeline(device, { code: INIT_WGSL });
    this.pConj = computePipeline(device, { code: CONJ_WGSL });
    this.pCopy = computePipeline(device, { code: COPY_WGSL });
    this.pRow = computePipeline(device, { code: ROW_WGSL });
    this.pCol = computePipeline(device, { code: COL_WGSL });
    this.pMipA = computePipeline(device, { code: MIPA_WGSL });
    this.pMipB = computePipeline(device, { code: MIPB_WGSL });

    const bg = (p, res) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: res.map((r, i) => ({ binding: i, resource: r })) });
    this.bgInit = bg(this.pInit, [this.ubo, this.h0, this.wave]);
    this.bgConj = bg(this.pConj, [this.h0, this.h0c]);
    this.bgCopy = bg(this.pCopy, [this.h0c, this.h0, this.foamAcc]);
    this.bgRow = bg(this.pRow, [this.ubo, this.h0, this.wave, this.tmp]);
    this.bgCol = bg(this.pCol, [this.ubo, this.tmp, this.foamAcc, this.dispBuf, this.derivBuf, mip(this.dispTex, 0), mip(this.derivTex, 0)]);
    this.bgMipA = [this.dispTex, this.derivTex].map((t, i) => bg(this.pMipA, [
      i === 0 ? this.dispBuf : this.derivBuf, mip(t, 1), mip(t, 2), mip(t, 3), mip(t, 4), mip(t, 5), this.mid[i],
    ]));
    this.bgMipB = [this.dispTex, this.derivTex].map((t, i) => bg(this.pMipB, [this.mid[i], mip(t, 6), mip(t, 7), mip(t, 8)]));
    this.specKey = '';
  }

  /* 风速、风向、级联尺寸变化时重跑谱初始化 */
  updateParams(windSpeed, windDeg) {
    const sys = CFG.systems.map((s) => {
      const deg = s.windSpeed === CFG.systems[0].windSpeed ? windDeg : s.windDeg + (windDeg - CFG.systems[0].windDeg);
      const a = (deg * Math.PI) / 180;
      return [s.scale, s.windSpeed, Math.cos(a), Math.sin(a), s.fetchKm * 1000, s.spreadBlend, s.swell, s.gamma, s.shortWavesFade, 0, 0, 0];
    });
    const key = JSON.stringify([windSpeed, windDeg, CFG.sizes]);
    const u = this.u;
    u.set(sys[0], 0); u.set(sys[1], 12);
    u.set(CFG.sizes, 24);
    u[36] = CFG.foamBias; u[37] = CFG.foamGain; u[38] = CFG.foamDecay; u[39] = CFG.foamAdd;
    this.windDeg = windDeg;
    if (key === this.specKey) return;
    this.specKey = key;
    this.device.queue.writeBuffer(this.ubo, 0, u);
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pInit); pass.setBindGroup(0, this.bgInit); pass.dispatchWorkgroups(16, 16, C);
    pass.setPipeline(this.pConj); pass.setBindGroup(0, this.bgConj); pass.dispatchWorkgroups(16, 16, C);
    pass.setPipeline(this.pCopy); pass.setBindGroup(0, this.bgCopy); pass.dispatchWorkgroups(16, 16, C);
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  /* 每帧：行、列、Mip 全部包在同一个 compute pass 里 */
  step(encoder, time, dt, choppiness) {
    const u = this.u;
    u[28] = time; u[29] = dt; u[30] = choppiness;
    this.device.queue.writeBuffer(this.ubo, 0, u);
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pRow); pass.setBindGroup(0, this.bgRow); pass.dispatchWorkgroups(N, C, 1);
    pass.setPipeline(this.pCol); pass.setBindGroup(0, this.bgCol); pass.dispatchWorkgroups(N, C, 1);
    pass.setPipeline(this.pMipA);
    for (const bg of this.bgMipA) { pass.setBindGroup(0, bg); pass.dispatchWorkgroups(8, 8, C); }
    pass.setPipeline(this.pMipB);
    for (const bg of this.bgMipB) { pass.setBindGroup(0, bg); pass.dispatchWorkgroups(1, 1, C); }
    pass.end();
  }
}

/* 顶点/片元共用的 FFT 取样（带限、浅水衰减） */
export const OCEAN_SAMPLE_WGSL = /* wgsl */`
const OCEAN_SIZES: vec4f = vec4f(${CFG.sizes.map((v) => v.toFixed(4)).join(', ')});
const OCEAN_TEXEL: vec4f = vec4f(${CFG.sizes.map((v) => (v / CFG.fftSize).toFixed(6)).join(', ')});
const OCEAN_D0: vec4f = vec4f(${CFG.sizes.map((v) => Math.min(40, v * 0.08).toFixed(4)).join(', ')});
const OCEAN_FLOOR: vec4f = vec4f(${CFG.floorAmt.map((v) => v.toFixed(3)).join(', ')});
const FOAM_W: vec4f = vec4f(${CFG.foamWeights.map((v) => v.toFixed(3)).join(', ')});
fn oceanAtt(c: i32, depth: f32) -> f32 {
  return mix(OCEAN_FLOOR[c] * smoothstep(0.0, 0.6, depth), 1.0, smoothstep(0.0, OCEAN_D0[c], depth));
}
fn oceanLevel(c: i32, spacing: f32) -> f32 {
  return max(log2(max(spacing, 1e-5) / OCEAN_TEXEL[c]) + 0.7, 0.0);
}
`;
