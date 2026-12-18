/* 天空、大气、云与环境光照（文档「天空、大气、云与环境光照」）
 * Hillaire 预计算大气：透射率 LUT、多次散射 LUT、天空可见度 LUT；
 * 云 = 全景图 + 阴影函数；环境立方体 128²×6 级 mip + SH9。
 */
import { CFG } from './config.js';
import { FS_VS, sampler, mat4 } from './gpu.js';
import { FRAME_STRUCT, G0_DECL, G1_DECL, bgl, bg } from './wgsl.js';

const A = CFG.atmosphere;

export const ATMO_WGSL = /* wgsl */`
/* 大气内部一律用 km：半径、标高、散射系数（每公里）都是同一套量纲 */
const ATM_RG: f32 = ${(A.planetR / 1000).toFixed(3)};
const ATM_RT: f32 = ${(A.atmoR / 1000).toFixed(3)};
const ATM_ALT: f32 = 0.002;   // 观察点高度 2 m
const ATM_RAYLEIGH: vec3f = vec3f(${A.rayleigh.map((v) => v.toExponential(4)).join(', ')});
const ATM_MIE: f32 = ${A.mie.toExponential(4)};
const ATM_MIE_EXT: f32 = ${A.mieExt.toExponential(4)};
const ATM_MIE_G: f32 = ${A.mieG};
const ATM_OZONE: vec3f = vec3f(${A.ozone.map((v) => v.toExponential(4)).join(', ')});
const ATM_SUN: f32 = ${A.sunIrradiance.toFixed(2)};
const ATM_SUN_RADIUS: f32 = ${A.sunAngularRadius.toFixed(6)};
const ATM_ALBEDO: vec3f = vec3f(${A.albedo.join(', ')});
const CLOUD_H: f32 = 1500.0;

fn atmDensity(h: f32, haze: f32) -> vec3f {
  // 高度单位是 km（大气常数都是每公里量纲）：Rayleigh 标高 8 km、Mie 标高 1.2 km、臭氧层 25 km ± 15 km
  // 穿过地心的光线会让 h 变成很大的负数，密度会溢出成 Inf；夹到地表以上
  let hh = clamp(h, 0.0, 200.0);
  let dR = exp(-hh / 8.0);
  let dM = exp(-hh / 1.2) * haze;
  let dO = max(0.0, 1.0 - abs(hh - 25.0) / 15.0);
  return vec3f(dR, dM, dO);
}
fn atmExtinction(d: vec3f) -> vec3f {
  return ATM_RAYLEIGH * d.x + vec3f(ATM_MIE_EXT) * d.y + ATM_OZONE * d.z;
}
fn atmScattering(d: vec3f) -> vec3f {
  return ATM_RAYLEIGH * d.x + vec3f(ATM_MIE) * d.y;
}
fn atmPhaseR(c: f32) -> f32 { return 3.0 / (16.0 * 3.14159265) * (1.0 + c * c); }
fn atmPhaseM(c: f32) -> f32 {
  let g = ATM_MIE_G;
  let num = 3.0 * (1.0 - g * g) * (1.0 + c * c);
  let den = (8.0 * 3.14159265) * (2.0 + g * g) * pow(max(1.0 + g * g - 2.0 * g * c, 1e-4), 1.5);
  return num / den;
}
fn atmTopDist(r: f32, mu: f32) -> f32 {
  let disc = r * r * (mu * mu - 1.0) + ATM_RT * ATM_RT;
  return max(-r * mu + sqrt(max(disc, 0.0)), 0.0);
}
fn atmGroundDist(r: f32, mu: f32) -> f32 {
  let disc = r * r * mu * mu - (r * r - ATM_RG * ATM_RG);
  if (disc < 0.0 || mu > 0.0) { return -1.0; }
  return max(-r * mu - sqrt(disc), 0.0);
}
fn atmHitsGround(r: f32, mu: f32) -> bool {
  return mu < 0.0 && (r * r * (1.0 - mu * mu)) < ATM_RG * ATM_RG;
}
fn transmittanceUV(r: f32, mu: f32) -> vec2f {
  let H = sqrt(ATM_RT * ATM_RT - ATM_RG * ATM_RG);
  let rho = sqrt(max(r * r - ATM_RG * ATM_RG, 0.0));
  let d = atmTopDist(r, mu);
  let dMin = ATM_RT - r;
  let dMax = rho + H;
  return vec2f((d - dMin) / (dMax - dMin), rho / H);
}
/* 太阳辐照度（含大气透过率）：CPU 侧同样按这组常数积分 */
fn sunTransmittanceCPU(mu: f32, haze: f32) -> vec3f {
  let r = ATM_RG + ATM_ALT;
  let tMax = atmTopDist(r, mu);
  var od = vec3f(0.0);
  let steps = 40.0;
  for (var i = 0.0; i < steps; i = i + 1.0) {
    let t = tMax * (i + 0.5) / steps;
    let rr = sqrt(r * r + t * t + 2.0 * r * mu * t);
    od += atmExtinction(atmDensity(rr - ATM_RG, haze)) * (tMax / steps);
  }
  return exp(-od);
}
`;

/* ---------- LUT 生成 ---------- */
const TRANS_GEN = ATMO_WGSL + /* wgsl */`
struct P { sunZen: f32, haze: f32, pad0: f32, pad1: f32 };
@group(0) @binding(0) var<uniform> P0: P;
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let H = sqrt(ATM_RT * ATM_RT - ATM_RG * ATM_RG);
  let rho = H * in.uv.y;
  let r = sqrt(rho * rho + ATM_RG * ATM_RG);
  let dMin = ATM_RT - r;
  let dMax = rho + H;
  let d = dMin + in.uv.x * (dMax - dMin);
  var mu = 1.0;
  if (d > 0.0) { mu = (H * H - rho * rho - d * d) / (2.0 * r * d); }
  mu = clamp(mu, -1.0, 1.0);
  let tMax = atmTopDist(r, mu);
  var od = vec3f(0.0);
  let steps = 40.0;
  for (var i = 0.0; i < steps; i = i + 1.0) {
    let t = tMax * (i + 0.5) / steps;
    let rr = sqrt(r * r + t * t + 2.0 * r * mu * t);
    od += atmExtinction(atmDensity(rr - ATM_RG, P0.haze)) * (tMax / steps);
  }
  return vec4f(exp(-od), 1.0);
}`;

const MS_GEN = ATMO_WGSL + /* wgsl */`
struct P { sunZen: f32, haze: f32, pad0: f32, pad1: f32 };
@group(0) @binding(0) var<uniform> P0: P;
@group(0) @binding(1) var trans: texture_2d<f32>;
@group(0) @binding(2) var lutSamp: sampler;
fn transAt(r: f32, mu: f32) -> vec3f {
  return textureSampleLevel(trans, lutSamp, transmittanceUV(r, mu), 0.0).rgb;
}
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let muS = in.uv.x * 2.0 - 1.0;
  let r = ATM_RG + in.uv.y * (ATM_RT - ATM_RG) + ATM_ALT;
  let sunDir = vec3f(sqrt(max(1.0 - muS * muS, 0.0)), muS, 0.0);
  var L = vec3f(0.0);
  var fms = vec3f(0.0);
  var count = 0.0;
  for (var j = 0.0; j < 8.0; j = j + 1.0) {
    for (var i = 0.0; i < 8.0; i = i + 1.0) {
      let u = (i + 0.5) / 8.0;
      let v = (j + 0.5) / 8.0;
      let theta = 2.0 * 3.14159265 * u;
      let phi = acos(1.0 - 2.0 * v);
      let dir = vec3f(sin(phi) * cos(theta), cos(phi), sin(phi) * sin(theta));
      var tMax = atmTopDist(r, dir.y);
      let tg = atmGroundDist(r, dir.y);
      if (tg > 0.0) { tMax = min(tMax, tg); }
      let steps = 20.0;
      let dt = tMax / steps;
      var thr = vec3f(1.0);
      var Ldir = vec3f(0.0);
      var fdir = vec3f(0.0);
      for (var s = 0.0; s < steps; s = s + 1.0) {
        let t = (s + 0.5) * dt;
        let p = vec3f(0.0, r, 0.0) + dir * t;
        let rr = length(p);
        let muSP = dot(p, sunDir) / rr;
        let d = atmDensity(rr - ATM_RG, P0.haze);
        let scat = atmScattering(d);
        let ext = atmExtinction(d);
        let trS = transAt(rr, muSP) * select(1.0, 0.0, atmHitsGround(rr, muSP));
        let sT = exp(-ext * dt);
        let scatInt = (scat - scat * sT) / max(ext, vec3f(1e-9));
        Ldir += thr * scatInt * trS * (ATM_SUN / (4.0 * 3.14159265));
        fdir += thr * scatInt;
        thr *= sT;
      }
      L += Ldir; fms += fdir; count += 1.0;
    }
  }
  L /= count; fms /= count;
  return vec4f(L / max(vec3f(1.0) - fms, vec3f(1e-4)), 1.0);
}`;

const SKYVIEW_GEN = ATMO_WGSL + /* wgsl */`
struct P { sunZen: f32, haze: f32, pad0: f32, pad1: f32 };
@group(0) @binding(0) var<uniform> P0: P;
@group(0) @binding(1) var trans: texture_2d<f32>;
@group(0) @binding(2) var ms: texture_2d<f32>;
@group(0) @binding(3) var lutSamp: sampler;
fn transAt(r: f32, mu: f32) -> vec3f {
  return textureSampleLevel(trans, lutSamp, transmittanceUV(r, mu), 0.0).rgb;
}
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let az = in.uv.x * 3.14159265;
  let vv = in.uv.y * 2.0 - 1.0;
  let lat = sign(vv) * vv * vv * 1.5707963;
  let dir = vec3f(cos(lat) * cos(az), sin(lat), cos(lat) * sin(az));
  let sunDir = vec3f(sin(P0.sunZen), cos(P0.sunZen), 0.0);
  let r0 = ATM_RG + ATM_ALT;
  var tMax = atmTopDist(r0, dir.y);
  let tg = atmGroundDist(r0, dir.y);
  if (tg > 0.0) { tMax = min(tMax, tg); }
  let steps = 30.0;
  var thr = vec3f(1.0);
  var L = vec3f(0.0);
  var tPrev = 0.0;
  for (var s = 0.0; s < steps; s = s + 1.0) {
    let f = (s + 1.0) / steps;
    let tNext = tMax * f * f;
    let dt = tNext - tPrev;
    let t = tPrev + dt * 0.5;
    tPrev = tNext;
    let p = vec3f(0.0, r0, 0.0) + dir * t;
    let rr = length(p);
    let muSP = dot(p, sunDir) / rr;
    let d = atmDensity(rr - ATM_RG, P0.haze);
    let scat = atmScattering(d);
    let ext = atmExtinction(d);
    let trS = transAt(rr, muSP) * select(1.0, 0.0, atmHitsGround(rr, muSP));
    let cosT = dot(dir, sunDir);
    let single = ATM_SUN * (ATM_RAYLEIGH * d.x * atmPhaseR(cosT) + vec3f(ATM_MIE) * d.y * atmPhaseM(cosT)) * trS;
    let msL = textureSampleLevel(ms, lutSamp, vec2f(muSP * 0.5 + 0.5, (rr - ATM_RG) / (ATM_RT - ATM_RG)), 0.0).rgb * scat * ATM_SUN;
    let sT = exp(-ext * dt);
    let scatInt = (1.0 - sT) / max(ext, vec3f(1e-9));
    L += thr * (single + msL) * scatInt;
    thr *= sT;
  }
  return vec4f(L, 1.0);
}`;

/* ---------- 运行时取样：天空辐亮度、云、环境 ---------- */
export const SKY_WGSL = ATMO_WGSL + /* wgsl */`
fn skyViewUV(dir: vec3f) -> vec2f {
  let az = atan2(dir.z, dir.x) - F.extra2.y;
  let azn = atan2(sin(az), cos(az));
  let lat = asin(clamp(dir.y, -1.0, 1.0));
  return vec2f(abs(azn) / 3.14159265, 0.5 + 0.5 * sign(lat) * sqrt(abs(lat) / 1.5707963));
}
fn skyViewAt(dir: vec3f) -> vec3f {
  return textureSampleLevel(skyViewLut, lutSamp, skyViewUV(dir), 0.0).rgb;
}
fn panoUV(dir: vec3f) -> vec2f {
  let az = atan2(dir.z, dir.x) + F.jitter.z * 0.0007;
  let pol = acos(clamp(dir.y, -1.0, 1.0));
  return vec2f(az / 6.2831853 + 0.5, pol / 3.14159265);
}
/* 云全景图：rgb 预乘辐亮度，a 不透明度 */
fn cloudsAt(dir: vec3f) -> vec4f {
  if (dir.y < 0.015) { return vec4f(0.0); }
  return textureSampleLevel(cloudTex, lutSamp, panoUV(dir), 0.0);
}
/* 天空辐亮度 = 大气 LUT + 云全景图（不含太阳盘） */
fn skyRadiance(dir: vec3f) -> vec3f {
  let d = normalize(vec3f(dir.x, max(dir.y, 0.0), dir.z));
  let sky = skyViewAt(d);
  let c = cloudsAt(d);
  return sky * (1.0 - c.a) + c.rgb;
}
/* 反射用天空辐亮度（本场景不做 SSR，直接取天空全景） */
fn skyReflectionRadiance(dir: vec3f) -> vec3f {
  return skyRadiance(dir);
}
/* 云阴影：沿太阳方向投影到云层 */
fn cloudsShadow(wp: vec3f) -> f32 {
  let sd = F.sunDir.xyz;
  if (sd.y < 0.02) { return 1.0; }
  let p = wp + sd * ((CLOUD_H - wp.y) / sd.y);
  let dir = normalize(p);
  let c = cloudsAt(dir);
  return 1.0 - 0.82 * c.a;
}
/* 预过滤环境立方体（粗糙度链） */
fn envRadiance(r: vec3f, rough: f32) -> vec3f {
  return textureSampleLevel(envCube, cubeSamp, r, rough * 5.0).rgb;
}
/* 天空辐照度 / π（SH9） */
fn skyIrradiance(n: vec3f) -> vec3f {
  let sh = shBuf;
  var e = sh[0] * 0.282095;
  e += (2.0 / 3.0) * (sh[1] * (0.488603 * n.y) + sh[2] * (0.488603 * n.z) + sh[3] * (0.488603 * n.x));
  e += 0.25 * (sh[4] * (1.092548 * n.x * n.y) + sh[5] * (1.092548 * n.y * n.z) + sh[6] * (0.315392 * (3.0 * n.z * n.z - 1.0))
     + sh[7] * (1.092548 * n.x * n.z) + sh[8] * (0.546274 * (n.x * n.x - n.y * n.y)));
  return e; // (A0/π=1, A1/π=2/3, A2/π=1/4) × Σ L_lm Y_lm(n)
}
`;

/* ---------- 云全景图烘焙 ---------- */
const CLOUD_BAKE = ATMO_WGSL + /* wgsl */`
struct P { sunZen: f32, haze: f32, coverage: f32, sunAz: f32, sunColor: vec4f, zenith: vec4f, horizon: vec4f };
@group(0) @binding(0) var<uniform> P0: P;
@group(0) @binding(1) var trans: texture_2d<f32>;
@group(0) @binding(2) var lutSamp: sampler;
fn h21(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn vn(p: vec2f) -> f32 {
  let i = floor(p); let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2f(1.0, 0.0)), u.x), mix(h21(i + vec2f(0.0, 1.0)), h21(i + vec2f(1.0, 1.0)), u.x), u.y);
}
fn fbm(p: vec2f) -> f32 {
  var v = 0.0; var a = 0.5; var q = p;
  for (var o = 0; o < 6; o = o + 1) { v += a * vn(q); q = q * 2.03 + vec2f(17.3, 9.1); a *= 0.5; }
  return v;
}
fn density(p: vec2f) -> f32 {
  let n = fbm(p / 9000.0);
  let n2 = fbm(p / 2300.0 + 40.0);
  let d = n * 0.72 + n2 * 0.28;
  let th = 1.0 - P0.coverage;
  return smoothstep(th - 0.07, th + 0.16, d);
}
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let az = (in.uv.x - 0.5) * 6.2831853;
  let pol = in.uv.y * 3.14159265;
  let dir = vec3f(sin(pol) * cos(az), cos(pol), sin(pol) * sin(az));
  if (dir.y < 0.015) { return vec4f(0.0); }
  let p = dir * (CLOUD_H / dir.y);
  let d = density(p.xz);
  if (d <= 0.001) { return vec4f(0.0); }
  let sunDir = vec3f(sin(P0.sunZen) * cos(P0.sunAz), cos(P0.sunZen), sin(P0.sunZen) * sin(P0.sunAz));
  // 朝太阳方向的自遮挡（2D 采样几次）
  let sxz = normalize(sunDir.xz + vec2f(1e-4, 0.0));
  var occ = 0.0;
  for (var i = 1; i <= 5; i = i + 1) {
    occ += density(p.xz + sxz * (f32(i) * 220.0));
  }
  let trans = exp(-occ * 0.55);
  let cosT = dot(dir, sunDir);
  let silver = pow(max(cosT, 0.0), 12.0) * (1.0 - d) * 2.0;
  let lit = P0.sunColor.rgb * (trans * 0.32 + silver * 0.5) + P0.zenith.rgb * 0.9;
  let dist = CLOUD_H / dir.y;
  let fade = exp(-dist * 1.6e-5);
  let col = mix(P0.horizon.rgb, lit, fade);
  let a = d * mix(0.55, 1.0, fade);
  return vec4f(col * a, a);
}`;

/* 环境立方体：面渲染 + 粗糙度预过滤 */
const ENV_FACE = FRAME_STRUCT + SKY_WGSL + /* wgsl */`
struct EP { face: f32, rough: f32, pad0: f32, pad1: f32 };
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> E: EP;
@group(0) @binding(2) var skyViewLut: texture_2d<f32>;
@group(0) @binding(3) var cloudTex: texture_2d<f32>;
@group(0) @binding(4) var lutSamp: sampler;
@group(0) @binding(5) var srcCube: texture_cube<f32>;
@group(0) @binding(6) var cubeSamp: sampler;
/* SKY_WGSL 里的 envRadiance / skyIrradiance 在这个通道里用不到，声明占位即可（不被静态引用，不进布局） */
@group(0) @binding(7) var envCube: texture_cube<f32>;
@group(0) @binding(8) var<storage, read> shBuf: array<vec3f, 9>;
fn faceDir(face: i32, uv: vec2f) -> vec3f {
  let s = uv.x * 2.0 - 1.0;
  let t = 1.0 - uv.y * 2.0;
  if (face == 0) { return vec3f(1.0, t, -s); }
  if (face == 1) { return vec3f(-1.0, t, s); }
  if (face == 2) { return vec3f(s, 1.0, -t); }
  if (face == 3) { return vec3f(s, -1.0, t); }
  if (face == 4) { return vec3f(s, t, 1.0); }
  return vec3f(-s, t, -1.0);
}
fn skyEnv(dir: vec3f) -> vec3f {
  let up = skyRadiance(dir);
  let hz = skyViewAt(normalize(vec3f(dir.x, 0.01, dir.z)));
  let sea = mix(hz * 0.55, hz * 0.18 + vec3f(0.004, 0.012, 0.018), smoothstep(0.0, -0.35, dir.y));
  return select(sea, up, dir.y > 0.0);
}
fn radicalInverse(bitsIn: u32) -> f32 {
  var bits = bitsIn;
  bits = (bits << 16u) | (bits >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
  return f32(bits) * 2.3283064365386963e-10;
}
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let dir = normalize(faceDir(i32(E.face), in.uv));
  return vec4f(skyEnv(dir), 1.0);
}
/* 粗糙度预过滤：只在这个入口里采样源立方体，粗糙度 0 的那一遍用不到它 */
@fragment fn fsRough(in: FSOut) -> @location(0) vec4f {
  let dir = normalize(faceDir(i32(E.face), in.uv));
  let a = E.rough * E.rough;
  var acc = vec3f(0.0); var wsum = 0.0;
  let n = 48u;
  for (var i = 0u; i < n; i = i + 1u) {
    let u = vec2f((f32(i) + 0.5) / f32(n), radicalInverse(i));
    let phi = 6.2831853 * u.x;
    let ct = sqrt((1.0 - u.y) / (1.0 + (a * a - 1.0) * u.y));
    let st = sqrt(max(1.0 - ct * ct, 0.0));
    let h = vec3f(st * cos(phi), st * sin(phi), ct);
    // 以 dir 为法线建立切线空间
    let upv = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(dir.y) < 0.99);
    let tx = normalize(cross(upv, dir));
    let ty = cross(dir, tx);
    let hv = normalize(tx * h.x + ty * h.y + dir * h.z);
    let l = reflect(-dir, hv);
    let w = max(dot(dir, l), 0.0);
    acc += textureSampleLevel(srcCube, cubeSamp, l, 0.0).rgb * w;
    wsum += w;
  }
  return vec4f(acc / max(wsum, 1e-4), 1.0);
}`;

/* SH9：从环境立方体投影 */
const SH_PROJECT = /* wgsl */`
@group(0) @binding(0) var envCube: texture_cube<f32>;
@group(0) @binding(1) var cubeSamp: sampler;
@group(0) @binding(2) var<storage, read_write> sh: array<vec3f, 9>;
@compute @workgroup_size(1)
fn main() {
  var acc: array<vec3f, 9>;
  for (var i = 0; i < 9; i = i + 1) { acc[i] = vec3f(0.0); }
  let n = 16.0;
  for (var f = 0; f < 6; f = f + 1) {
    for (var y = 0.0; y < n; y = y + 1.0) {
      for (var x = 0.0; x < n; x = x + 1.0) {
        let s = (x + 0.5) / n * 2.0 - 1.0;
        let t = 1.0 - (y + 0.5) / n * 2.0;
        var d = vec3f(0.0);
        var major = 1.0;
        if (f == 0) { d = vec3f(1.0, t, -s); major = abs(d.x); }
        else if (f == 1) { d = vec3f(-1.0, t, s); major = abs(d.x); }
        else if (f == 2) { d = vec3f(s, 1.0, -t); major = abs(d.y); }
        else if (f == 3) { d = vec3f(s, -1.0, t); major = abs(d.y); }
        else if (f == 4) { d = vec3f(s, t, 1.0); major = abs(d.z); }
        else { d = vec3f(-s, t, -1.0); major = abs(d.z); }
        let len = length(d);
        let dir = d / len;
        let dw = 4.0 / (n * n) / (len * len * len);
        let c = min(textureSampleLevel(envCube, cubeSamp, dir, 3.0).rgb, vec3f(40.0));
        acc[0] += c * (0.282095) * dw;
        acc[1] += c * (0.488603 * dir.y) * dw;
        acc[2] += c * (0.488603 * dir.z) * dw;
        acc[3] += c * (0.488603 * dir.x) * dw;
        acc[4] += c * (1.092548 * dir.x * dir.y) * dw;
        acc[5] += c * (1.092548 * dir.y * dir.z) * dw;
        acc[6] += c * (0.315392 * (3.0 * dir.z * dir.z - 1.0)) * dw;
        acc[7] += c * (1.092548 * dir.x * dir.z) * dw;
        acc[8] += c * (0.546274 * (dir.x * dir.x - dir.y * dir.y)) * dw;
      }
    }
  }
  for (var i = 0; i < 9; i = i + 1) { sh[i] = acc[i]; }
}`;

/* 天空背景（全屏，深度 = 远） */
const SKY_BG = SKY_WGSL + /* wgsl */`
@fragment fn fs(in: FSOut) -> FSOut2 {
  let ndc = vec4f(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0, 1.0, 1.0);
  let wp = F.invViewProj * ndc;
  let dir = normalize(wp.xyz / wp.w - F.camPos.xyz);
  var col = skyRadiance(dir);
  let cs = dot(dir, F.sunDir.xyz);
  let ang = acos(clamp(cs, -1.0, 1.0));
  let disk = smoothstep(ATM_SUN_RADIUS * 1.25, ATM_SUN_RADIUS * 0.8, ang);
  col += F.sunColor.rgb * disk * 2200.0 * (1.0 - cloudsAt(dir).a);
  var o: FSOut2;
  o.c0 = vec4f(col, 1.0);
  o.c1 = vec2f(0.0);
  return o;
}`;

export class Atmosphere {
  constructor(device, frameUBO) {
    this.device = device;
    this.frameUBO = frameUBO;
    const mk = (w, h, label) => device.createTexture({
      label, size: [w, h, 1], format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    this.trans = mk(CFG.transmittanceLut[0], CFG.transmittanceLut[1], 'transmittance');
    this.ms = mk(CFG.multiScatterLut[0], CFG.multiScatterLut[1], 'multi-scatter');
    this.skyView = mk(CFG.skyViewLut[0], CFG.skyViewLut[1], 'sky-view');
    this.cloud = mk(1024, 512, 'cloud-pano');
    this.skyCube = device.createTexture({
      label: 'sky-cube', size: [CFG.envSize, CFG.envSize, 6], format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    this.envCube = device.createTexture({
      label: 'env-cube', size: [CFG.envSize, CFG.envSize, 6], format: 'rgba16float', mipLevelCount: CFG.envMips,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST,
    });
    this.envView = this.envCube.createView({ dimension: 'cube' });
    this.sh = device.createBuffer({ label: 'sh9', size: 9 * 16, usage: GPUBufferUsage.STORAGE });
    this.lutSamp = sampler(device, { repeat: false, label: 'lut' });
    this.cubeSamp = sampler(device, { label: 'cube' });

    this.pLut = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.pCloud = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.pEnv = [0, 1, 2, 3, 4, 5].map((f) => {
      const b = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(b, 0, new Float32Array([f, 0, 0, 0]));
      return b;
    });
    this.pEnvRough = [];
    for (let f = 0; f < 6; f++) {
      for (let m = 1; m < CFG.envMips; m++) {
        const b = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(b, 0, new Float32Array([f, m / (CFG.envMips - 1), 0, 0]));
        this.pEnvRough.push(b);
      }
    }

    const rp = (code, entry, bgl) => {
      const module = device.createShaderModule({ code: FS_VS + '\n' + code });
      return device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: bgl ? [bgl] : [] }),
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: entry, targets: [{ format: 'rgba16float' }] },
      });
    };
    const FR = GPUShaderStage.FRAGMENT;
    this.lTrans = bgl(device, 0, [['buf']], FR);
    this.lMs = bgl(device, 0, [['buf'], ['tex'], ['smp']], FR);
    this.lSky = bgl(device, 0, [['buf'], ['tex'], ['tex'], ['smp']], FR);
    this.lCloud = bgl(device, 0, [['buf'], ['tex'], ['smp']], FR);
    // 粗糙度 0 的那一遍只写天空、不采样源立方体，单独一份布局，避免「同一遍里既写又读」
    this.lEnv0 = bgl(device, 0, [['buf'], ['buf'], ['tex'], ['tex'], ['smp']], FR);
    this.lEnv = bgl(device, 0, [['buf'], ['buf'], ['tex'], ['tex'], ['smp'], ['tex', { dim: 'cube' }], ['smp']], FR);

    this.pipeTrans = rp(TRANS_GEN, 'fs', this.lTrans);
    this.pipeMs = rp(MS_GEN, 'fs', this.lMs);
    this.pipeSkyView = rp(SKYVIEW_GEN, 'fs', this.lSky);
    this.pipeCloud = rp(CLOUD_BAKE, 'fs', this.lCloud);
    this.pipeEnv0 = rp(ENV_FACE, 'fs', this.lEnv0);
    this.pipeEnv = rp(ENV_FACE, 'fsRough', this.lEnv);

    const tv = this.trans.createView(), sv = this.skyView.createView(), cv = this.cloud.createView();
    this.bgTrans = bg(device, this.lTrans, [this.pLut]);
    this.bgMs = bg(device, this.lMs, [this.pLut, tv, this.lutSamp]);
    this.bgSky = bg(device, this.lSky, [this.pLut, tv, this.ms.createView(), this.lutSamp]);
    this.bgCloud = bg(device, this.lCloud, [this.pCloud, tv, this.lutSamp]);
    const srcCube = this.skyCube.createView({ dimension: 'cube' });
    this.bgEnv0 = this.pEnv.map((b) => bg(device, this.lEnv0, [frameUBO.buffer, b, sv, cv, this.lutSamp]));
    this.bgEnvRough = this.pEnvRough.map((b) => bg(device, this.lEnv, [frameUBO.buffer, b, sv, cv, this.lutSamp, srcCube, this.cubeSamp]));

    const shModule = device.createShaderModule({ code: SH_PROJECT });
    this.pSh = device.createComputePipeline({
      layout: device.createPipelineLayout({
        bindGroupLayouts: [device.createBindGroupLayout({
          entries: [
            { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float', viewDimension: 'cube' } },
            { binding: 1, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
            { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          ],
        })],
      }),
      compute: { module: shModule, entryPoint: 'main' },
    });
    this.bgSh = device.createBindGroup({
      layout: this.pSh.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: this.envView }, { binding: 1, resource: this.cubeSamp }, { binding: 2, resource: { buffer: this.sh } }],
    });

    this.key = '';
    this.cloudKey = '';
    this.face = 0;
    this.frame = 0;
  }

  /* 天空背景管线（场景颜色 + 速度 MRT） */
  createSkyPipeline(colorFormats, depthFormat, group0Layout, group1Layout) {
    const module = this.device.createShaderModule({ code: FS_VS + '\n' + 'struct FSOut2 { @location(0) c0: vec4f, @location(1) c1: vec2f };\n' + G0_DECL + G1_DECL + SKY_BG });
    return this.device.createRenderPipeline({
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [group0Layout, group1Layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: colorFormats.map((f, i) => ({ format: f, ...(i >= 2 ? { writeMask: 0 } : {}) })) },
      // 反向 Z 下远平面深度为 0：只在还没被不透明几何体写过的像素上补天空
      depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: 'equal' },
    });
  }

  sunTransmittance(mu, haze) {
    const rg = A.planetR / 1000, rt = A.atmoR / 1000;
    const r = rg + 0.002;
    const disc = r * r * (mu * mu - 1) + rt * rt;
    const tMax = Math.max(-r * mu + Math.sqrt(Math.max(disc, 0)), 0);
    const od = [0, 0, 0];
    const steps = 40;
    for (let i = 0; i < steps; i++) {
      const t = (tMax * (i + 0.5)) / steps;
      const rr = Math.sqrt(r * r + t * t + 2 * r * mu * t);
      const h = rr - rg;
      const dR = Math.exp(-h / 8), dM = Math.exp(-h / 1.2) * haze, dO = Math.max(0, 1 - Math.abs(h - 25) / 15);
      od[0] += (A.rayleigh[0] * dR + A.mieExt * dM + A.ozone[0] * dO) * (tMax / steps);
      od[1] += (A.rayleigh[1] * dR + A.mieExt * dM + A.ozone[1] * dO) * (tMax / steps);
      od[2] += (A.rayleigh[2] * dR + A.mieExt * dM + A.ozone[2] * dO) * (tMax / steps);
    }
    return od.map((v) => Math.exp(-v));
  }

  /* sunDir 指向太阳的单位向量；weather = { coverage, haze } */
  update(encoder, sunDir, weather, coverageLevel) {
    const dev = this.device;
    const sunZen = Math.acos(Math.max(-1, Math.min(1, sunDir[1])));
    const sunAz = Math.atan2(sunDir[2], sunDir[0]);
    const haze = weather.haze;
    const key = `${sunZen.toFixed(4)}|${haze.toFixed(3)}`;
    const sunT = this.sunTransmittance(sunDir[1], haze);
    const sunColor = sunT.map((v) => v * A.sunIrradiance);

    if (key !== this.key) {
      this.key = key;
      dev.queue.writeBuffer(this.pLut, 0, new Float32Array([sunZen, haze, 0, 0]));
      const pass = (p, b, view) => {
        const rp = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
        rp.setPipeline(p); rp.setBindGroup(0, b); rp.draw(3); rp.end();
      };
      pass(this.pipeTrans, this.bgTrans, this.trans.createView());
      pass(this.pipeMs, this.bgMs, this.ms.createView());
      pass(this.pipeSkyView, this.bgSky, this.skyView.createView());
    }

    const cloudKey = `${key}|${coverageLevel}|${sunAz.toFixed(3)}`;
    if (cloudKey !== this.cloudKey) {
      this.cloudKey = cloudKey;
      const cov = Math.round(coverageLevel * 9) / 9; // 云量九档离散跳变
      const pc = new Float32Array(16);
      pc[0] = sunZen; pc[1] = haze; pc[2] = cov; pc[3] = sunAz;
      pc.set([sunColor[0], sunColor[1], sunColor[2], 0], 4);
      // 天顶与地平线颜色：用一组固定的近似辐亮度，避免烘焙时再查 LUT
      const zen = sunColor.map((v) => v * 0.035 + 0.02);
      const hz = sunColor.map((v) => v * 0.09 + 0.05);
      pc.set([zen[0] * 0.55, zen[1] * 0.75, zen[2] * 1.25, 0], 8);
      pc.set([hz[0], hz[1], hz[2], 0], 12);
      dev.queue.writeBuffer(this.pCloud, 0, pc);
      const rp = encoder.beginRenderPass({ colorAttachments: [{ view: this.cloud.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
      rp.setPipeline(this.pipeCloud); rp.setBindGroup(0, this.bgCloud); rp.draw(3); rp.end();
    }

    // 环境立方体：每帧只渲一个面（含它的粗糙度链）
    const f = this.face;
    this.face = (this.face + 1) % 6;
    const faceView = (t, m) => t.createView({ dimension: '2d', baseArrayLayer: f, arrayLayerCount: 1, baseMipLevel: m, mipLevelCount: 1 });
    const rp0 = encoder.beginRenderPass({ colorAttachments: [{ view: faceView(this.skyCube, 0), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    rp0.setPipeline(this.pipeEnv0); rp0.setBindGroup(0, this.bgEnv0[f]); rp0.draw(3); rp0.end();
    encoder.copyTextureToTexture({ texture: this.skyCube, origin: [0, 0, f] }, { texture: this.envCube, origin: [0, 0, f] }, [CFG.envSize, CFG.envSize, 1]);
    for (let m = 1; m < CFG.envMips; m++) {
      const rp = encoder.beginRenderPass({ colorAttachments: [{ view: faceView(this.envCube, m), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
      rp.setPipeline(this.pipeEnv); rp.setBindGroup(0, this.bgEnvRough[f * (CFG.envMips - 1) + m - 1]); rp.draw(3); rp.end();
    }
    if (this.frame % 6 === 5) {
      const cp = encoder.beginComputePass();
      cp.setPipeline(this.pSh); cp.setBindGroup(0, this.bgSh); cp.dispatchWorkgroups(1);
      cp.end();
    }
    this.frame++;
    return { sunColor, sunAz };
  }
}

export { mat4 };
