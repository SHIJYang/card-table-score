/* 不透明场景：地形（月牙堤海湾）、船、栈桥；主通道、折射通道、阴影通道、拷贝通道 */
import { CFG } from './config.js';
import { FS_VS } from './gpu.js';
import { G0_DECL, G1_DECL, G3_DECL, COMMON_WGSL, SHADOW_WGSL } from './wgsl.js';
import { TERRAIN_WGSL, terrainHeight } from './terrain.js';
import { SKY_WGSL } from './atmosphere.js';
import { CAUSTIC_SAMPLE_WGSL } from './caustics.js';
import { UW_SAMPLE_WGSL } from './underwater.js';
import { SURF_SIZE } from './textures.js';

export const NEAR_RECT = { x0: -400, x1: 400, z0: -460, z1: 340 };
const f = (v) => Number(v).toFixed(6);

/* 场景通道矩阵（主通道 / 折射通道 / 阴影通道各一份）；阴影通道把它放在 group 1 */
export const SCENE_U_WGSL = /* wgsl */`
struct SceneU { vp: mat4x4f, flags: vec4f };
@group(2) @binding(6) var<uniform> S: SceneU;
`;

/* 表面着色（共享）：地形沙面细节/湿沙/水下焦散/空气透视。
 * 既用于本文件的场景管线，也被 coaster3d 的轨道、车辆、树木等扩展模块复用。 */
export const SHADE_WGSL = /* wgsl */`
struct SurfTex { d: vec3f, n: vec2f, rough: f32, metal: f32 };
fn surfSample(layer: i32, uv: vec2f, lod: f32) -> SurfTex {
  var s: SurfTex;
  let d = textureSampleLevel(surfDiffTex, anisoSamp, uv, layer, lod);
  let nm = textureSampleLevel(surfNormTex, anisoSamp, uv, layer, lod);
  let arm = textureSampleLevel(surfArmTex, anisoSamp, uv, layer, lod);
  s.d = d.rgb;
  s.n = nm.xy * 2.0 - 1.0;
  s.rough = arm.g;
  s.metal = arm.b;
  return s;
}
/* 把贴图差值归一化到平均色附近：保留调色板/主题色，只叠加真实材质细节 */
fn surfTC(s: SurfTex, avg: vec3f, on: f32) -> vec3f {
  return mix(vec3f(1.0), clamp(s.d / max(avg, vec3f(0.02)), vec3f(0.2), vec3f(4.0)), on);
}
fn triUV(p: vec3f, n: vec3f, s: f32) -> vec2f {
  let a = abs(n);
  if (a.y >= a.x && a.y >= a.z) { return p.xz * s; }
  if (a.x >= a.z) { return p.zy * s; }
  return p.xy * s;
}
const SAND_AVG: vec3f = vec3f(0.257, 0.170, 0.104);
const GRASS_AVG: vec3f = vec3f(0.348, 0.232, 0.097);
const ROCK_AVG: vec3f = vec3f(0.086, 0.055, 0.022);
const WOOD_AVG: vec3f = vec3f(0.525, 0.255, 0.123);
const BARK_AVG: vec3f = vec3f(0.140, 0.093, 0.048);
const METAL_AVG: vec3f = vec3f(0.109, 0.063, 0.044);
const STONE_AVG: vec3f = vec3f(0.300, 0.280, 0.250);

fn shadeSurface(wp: vec3f, nrmIn: vec3f, colIn: vec3f, kind: f32, lp: vec3f) -> vec3f {
  let seaLevel = F.extra2.x;
  // 屏幕上一个像素盖住多大一片海底：焦散亮线分辨不出来时退回平均值 1
  let fp = max(length(dpdx(wp.xz)), length(dpdy(wp.xz)));
  var n = normalize(nrmIn);
  var albedo = colIn;
  var rough = 0.78;
  var metal = 0.0;
  let tone = F.mat2.z;
  let surfOn = F.shadowCascades.w;
  if (kind < 0.5) {
    n = terrainNormal(wp.xz);
    // 沙面细节：细风成波纹（约 0.55 m，沿岸走向 + 蜿蜒，两个八度避免整齐"瓦楞"）+ 砂粒级颗粒明暗；随像素足迹淡出防闪烁
    let detailK = 1.0 - smoothstep(0.03, 0.16, fp);
    let grainK = 1.0 - smoothstep(0.015, 0.08, fp);
    let wob = noise2(wp.xz * 0.45 + vec2f(2.3, 7.1)) * 4.0 + noise2(wp.xz * 1.1 + vec2f(6.4, 1.9)) * 2.2;
    let rph = wp.x * 11.0 + wp.z * 3.0 + wob;
    let rph2 = wp.x * 19.0 - wp.z * 7.0 + wob * 1.7;
    let ramp = 0.3 + 0.7 * noise2(wp.xz * 0.33 + vec2f(9.1, 3.3));
    let slope = 0.085 * detailK * ramp * (1.0 - smoothstep(1.05, 1.9, wp.y));   // 风成沙纹只留在沙滩，草地/岩石不铺波纹
    let rc = cos(rph) * 0.72 + cos(rph2) * 0.28;
    n = normalize(vec3f(n.x - rc * 0.96 * slope, n.y, n.z - rc * 0.26 * slope));
    let grain = noise2(wp.xz * 3.1 + vec2f(4.2, 8.8)) * 0.55 + noise2(wp.xz * 7.3 + vec2f(1.7, 6.1)) * 0.45;
    let nz = (noise2(wp.xz * 0.9) * 0.5 + noise2(wp.xz * 0.21 + vec2f(3.7, 1.1)) * 0.5) * (1.0 - 0.3 * grainK) + grain * 0.3 * grainK;
    let sand = vec3f(0.80, 0.64, 0.39) * (0.9 + 0.2 * nz);
    let bed = select(mix(sand, vec3f(0.02), clamp(tone, 0.0, 1.0)), vec3f(0.93), tone > 1.5);
    let suv = shoreUV(wp.xz);
    let simEdge = min(min(suv.x, 1.0 - suv.x), min(suv.y, 1.0 - suv.y));
    let state = textureSampleLevel(shoreStateTexF, linSamp, suv, 0.0) * smoothstep(0.0, 0.02, simEdge);
    let wet = smoothstep(0.0, 0.55, clamp(state.g + smoothstep(0.35, 0.0, wp.y - seaLevel) * 0.8, 0.0, 1.0));
    var c = mix(vec3f(0.80, 0.64, 0.40) * (0.9 + 0.2 * nz), bed, smoothstep(0.05, -0.25, wp.y - seaLevel));
    // 地表分层：沙 → 草甸 → 山坡灌丛/林地 → 陡坡与山顶裸岩；噪声打散边界，避免整齐的等高线
    let macroN = noise2(wp.xz * 0.045 + vec2f(1.3, 7.7)) * 0.6 + noise2(wp.xz * 0.13 + vec2f(5.2, 2.4)) * 0.4;
    let hgt = wp.y + (macroN - 0.5) * 1.6;
    let grass = smoothstep(1.15, 2.5, hgt);
    c = mix(c, vec3f(0.30, 0.42, 0.17) * (0.72 + 0.56 * nz), grass);
    let high = smoothstep(5.0, 19.0, hgt + (macroN - 0.5) * 8.0);
    let heath = mix(vec3f(0.17, 0.27, 0.12), vec3f(0.34, 0.36, 0.20), macroN) * (0.72 + 0.56 * nz);
    c = mix(c, heath, high * 0.85);
    let rockK = clamp(smoothstep(0.16, 0.42, 1.0 - n.y) + smoothstep(21.0, 31.0, hgt) * 0.55, 0.0, 1.0) * grass;
    let rockC = mix(vec3f(0.40, 0.37, 0.32), vec3f(0.55, 0.51, 0.45), macroN) * (0.8 + 0.4 * nz);
    c = mix(c, rockC, rockK);
    // PBR 贴图：沙 / 草 / 岩按分层权重混合（归一化差值 × 程序化色，二者都在同一线性空间）
    let wRock = clamp(max(rockK, high * 0.72), 0.0, 1.0);
    let wGrass = clamp(grass * (1.0 - wRock), 0.0, 1.0);
    let wSand = clamp(1.0 - grass, 0.0, 1.0);
    let lodS = log2(max(fp * ${SURF_SIZE}.0 * 0.22, 1.0));
    let lodG = log2(max(fp * ${SURF_SIZE}.0 * 0.16, 1.0));
    let lodR = log2(max(fp * ${SURF_SIZE}.0 * 0.11, 1.0));
    let ts = surfSample(0, wp.xz * 0.22, lodS);
    let tg = surfSample(1, wp.xz * 0.16, lodG);
    let tr = surfSample(2, wp.xz * 0.11, lodR);
    let tcM = wSand * surfTC(ts, SAND_AVG, surfOn) + wGrass * surfTC(tg, GRASS_AVG, surfOn) + wRock * surfTC(tr, ROCK_AVG, surfOn);
    c *= tcM;
    let tnMix = (ts.n * wSand + tg.n * wGrass + tr.n * wRock) * surfOn;
    let tnK = 0.16 + 0.5 * wRock;
    n = normalize(n + vec3f(tnMix.x * tnK, 0.0, -tnMix.y * tnK));
    let roughMix = wSand * ts.rough + wGrass * tg.rough + wRock * tr.rough;
    rough = select(0.82, clamp(roughMix / max(wSand + wGrass + wRock, 1e-3), 0.08, 1.0), surfOn > 0.5);
    // 湿沙：更深、更饱和（偏暖的暗色），而不是简单乘灰色；同时变光滑产生湿润反光
    c *= mix(vec3f(1.0), vec3f(0.56, 0.47, 0.38), wet);
    rough = mix(rough, 0.24, wet * 0.85);
    albedo = c;
  } else if (kind > 2.5) {
    // 树：kind = 3 + 摆动权重；绿色为叶、棕色为树干树皮
    let isLeaf = colIn.g > colIn.r * 0.95;
    if (isLeaf) {
      let lod = log2(max(fp * ${SURF_SIZE}.0 * 0.32, 1.0));
      let s = surfSample(1, triUV(wp, n, 0.32) + vec2f(wp.y * 0.07, 0.0), lod);
      albedo *= mix(vec3f(1.0), surfTC(s, GRASS_AVG, surfOn * 0.45), 1.0);
      rough = mix(0.72, s.rough, surfOn * 0.5);
      n = normalize(n + vec3f(s.n.x, 0.0, -s.n.y) * 0.22 * surfOn);
    } else {
      let lod = log2(max(fp * ${SURF_SIZE}.0 * 0.65, 1.0));
      let s = surfSample(4, triUV(wp, n, 0.65), lod);
      albedo *= surfTC(s, BARK_AVG, surfOn);
      rough = mix(0.88, s.rough, surfOn);
      n = normalize(n + vec3f(s.n.x, 0.0, -s.n.y) * 0.35 * surfOn);
    }
    metal = 0.0;
  } else if (kind > 1.5) {
    // 船（kind = 2）：局部坐标采样，避免贴图随船在世界里滑动
    let paintedMetal = (colIn.g > 0.82 && colIn.b > 0.8) || (colIn.b > colIn.r + 0.04);
    let layer = select(3, 5, paintedMetal);
    let sc = select(0.55, 0.85, paintedMetal);
    let lod = log2(max(fp * ${SURF_SIZE}.0 * sc, 1.0));
    let s = surfSample(layer, triUV(lp, n, sc), lod);
    let tc = surfTC(s, select(WOOD_AVG, METAL_AVG, paintedMetal), surfOn);
    albedo *= mix(vec3f(1.0), tc, select(1.0, 0.42, paintedMetal));
    rough = mix(select(0.72, 0.38, paintedMetal), s.rough, surfOn);
    metal = select(0.0, 0.35, paintedMetal) * surfOn;
    n = normalize(n + vec3f(s.n.x, 0.0, -s.n.y) * 0.25 * surfOn);
  } else {
    // 静态道具：栈桥木板 / 岸边礁石 / 轨道与站台等按位置与颜色分类
    let nearPier = wp.x > -35.0 && wp.x < -25.0 && wp.z > -48.0 && wp.z < 12.0 && wp.y > -1.0 && wp.y < 8.0;
    let cr = colIn.r; let cg = colIn.g; let cb = colIn.b;
    let spread = max(cr, max(cg, cb)) - min(cr, min(cg, cb));
    let isRock = !nearPier && wp.y < 2.8 && wp.y > -4.0 && spread < 0.1 && cr > 0.35 && cr < 0.66;
    let isMetalProp = !nearPier && !isRock && spread < 0.1 && cr > 0.78;
    let layer = select(select(5, 2, isRock), 3, nearPier);
    let sc = select(select(0.4, 0.35, isRock), 0.5, nearPier);
    let lod = log2(max(fp * ${SURF_SIZE}.0 * sc, 1.0));
    let uv = select(triUV(wp, n, sc), vec2f(wp.x * 0.45, wp.z * 0.55), nearPier);
    let s = surfSample(layer, uv, lod);
    var avg = METAL_AVG;
    if (nearPier) { avg = WOOD_AVG; } else if (isRock) { avg = ROCK_AVG; } else if (isMetalProp) { avg = METAL_AVG; }
    let tcMix = select(select(0.2, 1.0, isRock), 1.0, nearPier);
    let tc = surfTC(s, avg, surfOn);
    albedo *= mix(vec3f(1.0), tc, tcMix);
    rough = mix(select(0.65, 0.78, isRock), s.rough, surfOn * 0.75);
    metal = select(0.0, 0.08, isMetalProp) * surfOn;
    if (isMetalProp) { rough = mix(0.42, s.rough, surfOn * 0.4); }
    n = normalize(n + vec3f(s.n.x, 0.0, -s.n.y) * select(0.3, 0.45, nearPier || isRock) * surfOn);
  }
  let L = normalize(F.sunDir.xyz);
  let sunLight = F.sunColor.rgb * cloudsShadow(wp) * sunShadow(wp) * breakersSprayShadow(wp, 0.0);
  var color: vec3f;
  if (wp.y < seaLevel) {
    // 水下光照：按烘焙图里的水深与焦散衰减
    let uw = sampleUW(wp.xz);
    let sigT = WATER_SIGT;
    let sunU = sunLight * exp(-sigT * uw.dist / uw.mu) * mix(uw.caustic, 1.0, smoothstep(0.3, 1.1, fp)) * (1.0 - fresnelDielectric(max(L.y, 0.02), IOR));
    let ambU = skyIrradiance(vec3f(0.0, 1.0, 0.0)) * exp(-sigT * uw.dist * 0.6);
    color = albedo * (sunU * max(dot(n, L), 0.0) / PI + ambU);
  } else {
    let NoL = max(dot(n, L), 0.0);
    let diffC = albedo * (1.0 - metal);
    color = diffC * (sunLight * NoL / PI + skyIrradiance(n));
    // GGX 高光：太阳方向主光（湿沙、金属、船体漆面获得真实粗糙度反光）
    let V = normalize(F.camPos.xyz - wp);
    let Hh = normalize(V + L);
    let NoV = max(dot(n, V), 1e-3);
    let NoH = max(dot(n, Hh), 0.0);
    let VoH = max(dot(V, Hh), 0.0);
    let a = clamp(rough, 0.045, 1.0);
    let a2 = a * a;
    let a4 = a2 * a2;
    let dGGX = a4 / (PI * pow(NoH * NoH * (a4 - 1.0) + 1.0, 2.0));
    let kG = (a + 1.0) * (a + 1.0) / 8.0;
    let gV = NoV / (NoV * (1.0 - kG) + kG);
    let gL = NoL / (NoL * (1.0 - kG) + kG);
    let F0 = mix(vec3f(0.04), albedo, metal);
    let Fs = F0 + (vec3f(1.0) - F0) * pow(1.0 - VoH, 5.0);
    let spec = Fs * (dGGX * gV * gL / (4.0 * NoV * max(NoL, 1e-3) + 1e-4)) * NoL * sunLight;
    color += spec;
  }
  // 空气透视
  let viewDist = length(F.camPos.xyz - wp);
  let fogK = 1.0 - exp(-viewDist * 0.00012);
  return mix(color, skyViewAt(normalize(vec3f(wp.x - F.camPos.x, 0.02 * viewDist, wp.z - F.camPos.z))), fogK);
}
`;

export const SCENE_WGSL = G0_DECL + G1_DECL + G3_DECL + SCENE_U_WGSL + COMMON_WGSL + TERRAIN_WGSL + SHADOW_WGSL + SKY_WGSL + CAUSTIC_SAMPLE_WGSL + UW_SAMPLE_WGSL + SHADE_WGSL + /* wgsl */`
struct SIn {
  @location(0) pos: vec3f,
  @location(1) nrm: vec3f,
  @location(2) col: vec3f,
  @location(3) kind: f32,     // 0 地形，1 静态道具，2 船（局部坐标），3+ 树（3+摆动权重）
};
struct SOut {
  @builtin(position) pos: vec4f,
  @location(0) wp: vec3f,
  @location(1) nrm: vec3f,
  @location(2) col: vec3f,
  @location(3) kind: f32,
  @location(4) cur: vec4f,
  @location(5) prev: vec4f,
  @location(6) lp: vec3f,     // 局部坐标（船体贴图采样用）
};

fn place(in: SIn) -> mat2x3f {
  // 返回 (世界坐标, 世界法线)
  var p = in.pos; var n = in.nrm;
  if (in.kind > 1.5 && in.kind < 2.5) {
    // 船：kind = 2，按航行走廊平移 + 轻微起伏
    let c = cos(F.boat.z); let s = sin(F.boat.z);
    let bob = sin(F.camPos.w * 0.9) * 0.1 + sin(F.camPos.w * 1.7) * 0.04;
    p = vec3f(F.boat.x + p.x * c + p.z * s, p.y + bob, F.boat.y - p.x * s + p.z * c);
    n = vec3f(n.x * c + n.z * s, n.y, -n.x * s + n.z * c);
  } else if (in.kind > 2.5) {
    // 树：kind = 3 + 摆动权重（0 根部 → 1 树梢）。基础风摇 + 过山车气浪（F.detail.zw = 车头 xz，F.horizon.z = 气浪强度）
    let w = clamp(in.kind - 3.0, 0.0, 1.0);
    let ph = hash21(floor(p.xz * 0.13)) * TAU;
    let t = F.camPos.w;
    let wd = F.wind.xy;
    let gn = (0.55 + 0.45 * sin(t * 0.61 + ph * 1.7)) * (0.6 + 0.1 * F.skyIrr.w);
    let sway = sin(t * 2.15 + ph) * 0.72 + sin(t * 3.9 + ph * 2.3) * 0.28;
    var disp = vec2f(wd.x * sway, wd.y * sway) * (0.34 * gn * w * w);
    let dl = p.xz - F.detail.zw;
    let d2 = dot(dl, dl);
    let blast = exp(-d2 / 30.0) * F.horizon.z;
    disp += normalize(dl + vec2f(1e-3, 1e-4)) * (blast * 1.15 * w * (0.35 + 0.65 * w));
    p.x += disp.x; p.z += disp.y;
    p.y -= (disp.x * disp.x + disp.y * disp.y) * 0.9 * w;
  }
  return mat2x3f(p, n);
}

@vertex fn vs(in: SIn) -> SOut {
  var o: SOut;
  let pn = place(in);
  o.wp = pn[0]; o.nrm = pn[1];
  o.col = in.col; o.kind = in.kind; o.lp = in.pos;
  o.pos = S.vp * vec4f(pn[0], 1.0);
  o.cur = F.viewProj * vec4f(pn[0], 1.0);
  o.prev = F.prevViewProj * vec4f(pn[0], 1.0);
  return o;
}

fn shade(in: SOut) -> vec3f {
  return shadeSurface(in.wp, in.nrm, in.col, in.kind, in.lp);
}

struct OOut {
  @location(0) color: vec4f,
  @location(1) vel: vec2f,
  @location(2) mask: vec4f,
};
@fragment fn fs(in: SOut) -> OOut {
  var o: OOut;
  o.color = vec4f(shade(in), 1.0);
  o.vel = vec2f(in.cur.x / in.cur.w - in.prev.x / in.prev.w, in.prev.y / in.prev.w - in.cur.y / in.cur.w) * 0.5;
  o.mask = vec4f(0.0);
  return o;
}

struct ROut {
  @location(0) color: vec4f,
  @location(1) depth: f32,
};
@fragment fn fsRefr(in: SOut) -> ROut {
  var o: ROut;
  if (in.wp.y > F.extra2.x + 0.4) { discard; }
  o.color = vec4f(shade(in), 1.0);
  o.depth = viewZOf(in.wp);
  return o;
}
`;

export const SHADOW_WGSL_SCENE = G0_DECL + COMMON_WGSL + /* wgsl */`
struct SceneU { vp: mat4x4f, flags: vec4f };
@group(1) @binding(6) var<uniform> S: SceneU;
struct SIn { @location(0) pos: vec3f, @location(1) nrm: vec3f, @location(2) col: vec3f, @location(3) kind: f32 };
@vertex fn vs(in: SIn) -> @builtin(position) vec4f {
  var p = in.pos;
  if (in.kind > 1.5 && in.kind < 2.5) {
    let c = cos(F.boat.z); let s = sin(F.boat.z);
    p = vec3f(F.boat.x + p.x * c + p.z * s, p.y, F.boat.y - p.x * s + p.z * c);
  }
  return S.vp * vec4f(p, 1.0);
}
`;

/* 不透明拷贝：颜色 + 线性视深（给折射与 SSR 用） */
export const COPY_WGSL = G0_DECL + COMMON_WGSL + /* wgsl */`
@group(1) @binding(0) var srcColor: texture_2d<f32>;
@group(1) @binding(1) var srcDepth: texture_depth_2d;
struct COut { @location(0) color: vec4f, @location(1) depth: f32 };
@fragment fn fs(in: FSOut) -> COut {
  var o: COut;
  let uv = in.uv;
  o.color = vec4f(textureLoad(srcColor, vec2i(in.pos.xy), 0).rgb, 1.0);
  o.depth = viewDepth(textureLoad(srcDepth, vec2i(in.pos.xy), 0));
  return o;
}
`;

/* ---------- 几何 ---------- */
class Builder {
  constructor() { this.v = []; }
  quad(a, b, c, d, n, col, kind) {
    for (const p of [a, b, c, a, c, d]) this.v.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2], kind);
  }
  box(cx, cy, cz, sx, sy, sz, col, kind = 1) {
    const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], col, kind);
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], col, kind);
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], col, kind);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], col, kind);
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], col, kind);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], col, kind);
  }
  build(device, label) {
    const data = new Float32Array(this.v);
    const buf = device.createBuffer({ label, size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, data);
    return { buf, count: data.length / 10 };
  }
}

function buildTerrain(device) {
  const parts = [];
  const grid = (x0, x1, z0, z1, step, sink, label) => {
    const nx = Math.round((x1 - x0) / step), nz = Math.round((z1 - z0) / step);
    const v = new Float32Array((nx + 1) * (nz + 1) * 10);
    let k = 0;
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const x = x0 + i * step, z = z0 + j * step;
      let y = terrainHeight(x, z);
      if (sink && x > NEAR_RECT.x0 + step && x < NEAR_RECT.x1 - step && z > NEAR_RECT.z0 + step && z < NEAR_RECT.z1 - step) y -= 6;
      v[k++] = x; v[k++] = y; v[k++] = z; v[k++] = 0; v[k++] = 1; v[k++] = 0;
      v[k++] = 0; v[k++] = 0; v[k++] = 0; v[k++] = 0;
    }
    const idx = new Uint32Array(nx * nz * 6);
    k = 0;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
    const vb = device.createBuffer({ label, size: v.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vb, 0, v);
    const ib = device.createBuffer({ label: label + '-idx', size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(ib, 0, idx);
    parts.push({ vb, ib, count: idx.length });
  };
  grid(NEAR_RECT.x0, NEAR_RECT.x1, NEAR_RECT.z0, NEAR_RECT.z1, 2, false, 'terrain-near');
  grid(-6000, 6000, -6000, 6000, 40, true, 'terrain-far');
  return parts;
}

function buildProps(device) {
  const b = new Builder();
  // 栈桥：从岸上伸进水里
  const wood = [0.42, 0.31, 0.2], dark = [0.22, 0.17, 0.12];
  for (let i = 0; i < 12; i++) {
    const z = 6 - i * 4;
    b.box(-30, 1.45, z, 2.6, 0.12, 3.9, wood, 1);
    if (i % 2 === 0) {
      const g = terrainHeight(-30, z);
      const h = 1.45 - g + 0.6;
      b.box(-31.1, 1.45 - h / 2, z, 0.28, h, 0.28, dark, 1);
      b.box(-28.9, 1.45 - h / 2, z, 0.28, h, 0.28, dark, 1);
    }
  }
  // 船（局部坐标：+x 为船头）
  const hull = [0.82, 0.24, 0.16], deck = [0.78, 0.72, 0.6], cabin = [0.9, 0.9, 0.88];
  b.box(-0.6, 0.25, 0, 6.4, 1.1, 2.7, hull, 2);
  b.box(3.3, 0.3, 0, 1.4, 1.0, 1.9, hull, 2);
  b.box(4.25, 0.35, 0, 0.6, 0.9, 1.0, hull, 2);
  b.box(-0.6, 0.84, 0, 6.3, 0.08, 2.5, deck, 2);
  b.box(-1.6, 1.55, 0, 2.2, 1.35, 1.9, cabin, 2);
  b.box(-1.6, 2.3, 0, 2.5, 0.1, 2.1, [0.2, 0.3, 0.45], 2);
  b.box(-3.2, 2.9, 0, 0.08, 1.6, 0.08, [0.7, 0.7, 0.7], 2);
  return b.build(device, 'props');
}

export class Scene {
  constructor(device, layouts, formats) {
    this.device = device;
    this.terrain = buildTerrain(device);
    this.props = buildProps(device);
    const module = device.createShaderModule({ label: 'scene', code: SCENE_WGSL });
    const vbuf = [{
      arrayStride: 40,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x3' },
        { shaderLocation: 3, offset: 36, format: 'float32' },
      ],
    }];
    const layout = device.createPipelineLayout({ bindGroupLayouts: [layouts.g0, layouts.g1, layouts.g3] });
    this.pMain = device.createRenderPipeline({
      label: 'scene-main', layout, vertex: { module, entryPoint: 'vs', buffers: vbuf },
      fragment: { module, entryPoint: 'fs', targets: [{ format: formats.color }, { format: formats.velocity }, { format: formats.mask }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: formats.depth, depthWriteEnabled: true, depthCompare: 'greater' },
    });
    this.pRefr = device.createRenderPipeline({
      label: 'scene-refr', layout, vertex: { module, entryPoint: 'vs', buffers: vbuf },
      fragment: { module, entryPoint: 'fsRefr', targets: [{ format: formats.color }, { format: 'r16float' }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: formats.depth, depthWriteEnabled: true, depthCompare: 'greater' },
    });
    const smod = device.createShaderModule({ label: 'scene-shadow', code: SHADOW_WGSL_SCENE });
    this.pShadow = device.createRenderPipeline({
      label: 'scene-shadow',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.g0, layouts.g3] }),
      vertex: { module: smod, entryPoint: 'vs', buffers: vbuf },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
    // 三份场景矩阵（主通道 / 折射通道）+ 4 级级联阴影矩阵
    this.uData = new Float32Array(20);
    this.uMain = this._ubo();
    this.uRefr = this._ubo();
    this.uShadows = [0, 1, 2, 3].map(() => this._ubo());
    // 扩展静态/动态网格（过山车轨道、树木、车厢、礁石等）：由外部模块注册，随场景一起走主/折射/阴影通道
    this.extras = [];
    // 拷贝通道
    const cmod = device.createShaderModule({ label: 'copy', code: FS_VS + COPY_WGSL });
    this.pCopy = device.createRenderPipeline({
      label: 'copy',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.g0, layouts.copy] }),
      vertex: { module: cmod, entryPoint: 'vs' },
      fragment: { module: cmod, entryPoint: 'fs', targets: [{ format: formats.color }, { format: 'r16float' }] },
      primitive: { topology: 'triangle-list' },
    });
  }

  _ubo() {
    const b = this.device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    return b;
  }

  setMatrices(viewProj, refrVP, lightVPs) {
    const q = this.device.queue;
    this.uData.set(viewProj, 0); this.uData[16] = 0; q.writeBuffer(this.uMain, 0, this.uData);
    this.uData.set(refrVP, 0); this.uData[16] = 1; q.writeBuffer(this.uRefr, 0, this.uData);
    const mats = Array.isArray(lightVPs) ? lightVPs : [lightVPs, lightVPs, lightVPs, lightVPs];
    for (let c = 0; c < 4; c++) {
      this.uData.set(mats[c], 0); this.uData[16] = 2; q.writeBuffer(this.uShadows[c], 0, this.uData);
    }
  }

  _draw(pass, pipeline) {
    pass.setPipeline(pipeline);
    for (const t of this.terrain) {
      pass.setVertexBuffer(0, t.vb);
      pass.setIndexBuffer(t.ib, 'uint32');
      pass.drawIndexed(t.count);
    }
    pass.setVertexBuffer(0, this.props.buf);
    pass.draw(this.props.count);
    for (const ex of this.extras) {
      if (!ex.count) continue;
      pass.setVertexBuffer(0, ex.buf);
      pass.draw(ex.count);
    }
  }

  /* 注册一块扩展网格（顶点格式同 SIn，10 float）。返回句柄，可 writeBuffer 更新顶点。 */
  addExtra(device, label, data) {
    const buf = device.createBuffer({ label, size: Math.max(40, data.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, data);
    const ex = { buf, count: data.length / 10, capacity: Math.max(10, data.length) };
    this.extras.push(ex);
    return ex;
  }

  /* 用新顶点数据覆盖扩展网格（主题换色 / 动态车厢）；容量不足时只警告不扩容 */
  writeExtra(ex, data) {
    if (data.length > ex.capacity) { console.warn('[scene] extra 容量不足', ex.buf.label, data.length, ex.capacity); return; }
    this.device.queue.writeBuffer(ex.buf, 0, data, 0, data.length);
    ex.count = data.length / 10;
  }

  drawShadow(pass) { this._draw(pass, this.pShadow); }
  drawMain(pass) { this._draw(pass, this.pMain); }
  drawRefr(pass) { this._draw(pass, this.pRefr); }

  /* 拷贝不透明结果；需要 srcColor/srcDepth 的视图 */
  copy(encoder, srcColorView, srcDepthView, dstColorView, dstDepthView, g0) {
    const bg = this.device.createBindGroup({
      layout: this.pCopy.getBindGroupLayout(1),
      entries: [{ binding: 0, resource: srcColorView }, { binding: 1, resource: srcDepthView }],
    });
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: dstColorView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
        { view: dstDepthView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 1e4, g: 0, b: 0, a: 0 } },
      ],
    });
    pass.setPipeline(this.pCopy);
    pass.setBindGroup(0, g0);
    pass.setBindGroup(1, bg);
    pass.draw(3);
    pass.end();
  }
}

export { f as fmt };
