/* 水面：CDLOD 网格 + 顶点位移（FFT / 近岸涌浪 / 薄水膜 / 尾迹）+ 片元着色
 * （法线、海面细节、泡沫阈值化、Fresnel、反射 + SSR、折射追踪、吸收散射、SSS、水下视角、调试视图）
 */
import { CFG } from './config.js';
import { G0_DECL, G1_DECL, G2_DECL, COMMON_WGSL, SHADOW_WGSL } from './wgsl.js';
import { TERRAIN_WGSL } from './terrain.js';
import { SHORE_WGSL } from './shore-wgsl.js';
import { OCEAN_SAMPLE_WGSL } from './ocean.js';
import { SKY_WGSL } from './atmosphere.js';

const G = CFG.gridSize;
const LEAF = CFG.leafSize;
const LEVELS = CFG.levels + 1; // 根节点再抬一级，覆盖到 ±32 km
const MAX_NODES = 4096;
const f = (v) => Number(v).toFixed(6);

export const WATER_WGSL = G0_DECL + G1_DECL + G2_DECL + COMMON_WGSL + TERRAIN_WGSL + OCEAN_SAMPLE_WGSL + SHORE_WGSL + SHADOW_WGSL + SKY_WGSL + /* wgsl */`
const WAKE_EXTENT: f32 = ${f(CFG.wakeN * CFG.wakeCell)};
const WATER_ABSORB: vec3f = vec3f(${CFG.absorption.map(f).join(', ')});
const WATER_SCATTER: vec3f = vec3f(${CFG.scattering.map(f).join(', ')});
const RANGE_FACTOR: f32 = ${f(CFG.rangeFactor)};
const MORPH_START: f32 = ${f(CFG.morphStart)};

struct VIn { @location(0) grid: vec2f };
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) wp: vec3f,
  @location(1) lag: vec2f,
  @location(2) info: vec4f,   // 高度，水深，顶点泡沫，水平位移量
  @location(3) shoreN: vec3f,
  @location(4) shore: vec4f,  // 近岸白水，清澈浪面，白浪滚筒，破碎进度 b
  @location(5) extra: vec4f,  // 薄水膜占比，尾迹泡沫，尾迹高度，暴露度
  @location(6) cur: vec4f,
  @location(7) prev: vec4f,
};

@vertex fn vs(in: VIn, @builtin(instance_index) inst: u32) -> VOut {
  var o: VOut;
  let node = nodes[inst];
  let h = node.z / ${G}.0;
  let gp = node.xy + in.grid * node.z;
  let snapped = floor(gp / h + 1e-3) * h;
  let dist = length(F.camPos.xyz - vec3f(snapped.x, 0.0, snapped.y));
  let range = ${LEAF}.0 * exp2(node.w) * RANGE_FACTOR;
  let ms = MORPH_START * range;
  let morphK = clamp((dist - ms) / (range - ms), 0.0, 1.0);
  let odd = fract(floor(gp / h) * 0.5) * 2.0;
  let lag = snapped - odd * h * morphK;
  let spacing = h * (morphK + 1.0);
  let seaLevel = F.extra2.x;
  let ground0 = terrainHeight(lag);
  let depth0 = seaLevel - ground0;

  // 1) FFT 级联位移与顶点泡沫（采样层级跟着网格间距走，避免走样）
  var disp = vec3f(0.0);
  var vfoam = 0.0;
  for (var c = 0; c < 4; c = c + 1) {
    let att = oceanAtt(c, depth0);
    let uv = lag / OCEAN_SIZES[c];
    disp += textureSampleLevel(dispTex, linSamp, uv, c, oceanLevel(c, spacing)).xyz * att;
    vfoam += textureSampleLevel(dispTex, linSamp, uv, c, 1.5).w * FOAM_W[c] * att;
  }

  // 2) 近岸涌浪 + 薄水膜
  var shoreN = vec3f(0.0, 1.0, 0.0);
  var sFoam = 0.0; var clearFace = 0.0; var roller = 0.0; var sb = -9.0;
  var sOff = 0.0; var sY = 0.0; var sDir = vec2f(0.0, 1.0);
  var hmx = 0.0; var exposure = 1.0;
  if (depth0 < 26.0) {
    let sw = shoreWave(lag, depth0);
    sOff = sw.off; sY = sw.y; sFoam = sw.foam; clearFace = sw.clearFace; roller = sw.roller; sb = sw.b; sDir = sw.dir; exposure = sw.exposure;
    if (sw.k > 0.001) {
      let e = 0.12;
      let pa = lag + sw.dir * e;
      let a = shoreWave(pa, seaLevel - terrainHeight(pa));
      let ta = vec3f(sw.dir.x * (e + a.off - sw.off), a.y - sw.y, sw.dir.y * (e + a.off - sw.off));
      let perp = vec3f(-sw.dir.y, 0.0, sw.dir.x);
      shoreN = normalize(cross(perp, ta));
    }
    // 薄水膜（swash）不作为独立水面几何画出来：水膜厚只有几厘米，和 2 m 网格的沙面三角面片逐片打架，
    // 会出现大片"白板 + 放射条纹"。冲流带的水膜改由岸线模拟贴图的 wet / film 通道驱动湿沙与泡沫表现。
    let film = swashAt(depth0, sw.sShore, sw.H);
    hmx = 0.0;
  }

  // 3) 尾迹
  let wuv = (lag - F.horizon.xy) / WAKE_EXTENT + 0.5;
  var wake = vec4f(0.0);
  if (all(wuv > vec2f(0.01)) && all(wuv < vec2f(0.99))) {
    wake = textureSampleLevel(wakeTex, linSamp, wuv, 0.0);
  }

  // 4) 合成
  let xz = lag + disp.xz + sDir * sOff;
  var y = seaLevel + disp.y + sY + wake.x;
  let ground = terrainHeight(xz);
  let depth = seaLevel - ground;
  let below = select(ground - 0.06, min(ground - 2.0, seaLevel - 1.0), depth < -3.0);
  // 浅水波谷不能沉到海底以下（否则顶点被压到沙面下，网格上剩下的只是一块块"板"）：
// 水里（depth>0）把波面抬到沙面之上一点；岸上（depth<=0）压到沙面下让位给沙滩。
  if (y < ground) { y = select(min(y, below), ground + 0.015, depth > 0.0); }
  let wp = vec3f(xz.x, y, xz.y);

  o.pos = F.viewProj * vec4f(wp, 1.0);
  o.cur = o.pos;
  o.prev = F.prevViewProj * vec4f(wp, 1.0);
  o.wp = wp;
  o.lag = lag;
  o.info = vec4f(y, depth, vfoam, length(disp.xz));
  o.shoreN = shoreN;
  o.shore = vec4f(sFoam, clearFace, roller, sb);
  o.extra = vec4f(hmx, wake.y, wake.x, exposure);
  return o;
}

struct WOut {
  @location(0) color: vec4f,
  @location(1) vel: vec2f,
  @location(2) mask: vec4f,
};

/* 屏幕空间反射：沿反射光线在视图空间步进，用半分辨率线性深度判命中 */
fn ssrTrace(wp: vec3f, R: vec3f, clip0: vec4f, rayZ: f32) -> vec4f {
  let clipDir = F.viewProj * vec4f(R, 0.0);
  let scale = max(viewZOf(wp) / 60.0, 1.0);
  var t = 0.15 * scale;
  var dt = 0.25 * scale;
  var hit = false;
  var hUV = vec2f(0.0);
  for (var i = 0; i < 11; i = i + 1) {
    t += dt; dt *= 1.7;
    let c = clip0 + clipDir * t;
    if (t >= 260.0 || c.w <= 0.01) { break; }
    let uv = vec2f(c.x / c.w * 0.5 + 0.5, 0.5 - c.y / c.w * 0.5);
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { break; }
    let sceneZ = textureSampleLevel(opaqueDepth, linSamp, uv, 0.0).r;
    let z = rayZ - (F.view * vec4f(R, 0.0)).z * t;
    if (z > sceneZ && (z - sceneZ) < max(dt * 1.3, max(t * 0.08, 0.3))) { hit = true; hUV = uv; break; }
  }
  if (!hit) { return vec4f(0.0); }
  let edge = smoothstep(0.0, 0.06, hUV.x) * smoothstep(1.0, 0.94, hUV.x) * smoothstep(0.0, 0.08, hUV.y) * smoothstep(1.0, 0.92, hUV.y);
  let facing = smoothstep(0.75, 0.25, (F.view * vec4f(R, 0.0)).z);
  let contact = smoothstep(0.3, 2.0, t);
  let fade = 1.0 - smoothstep(160.0, 260.0, t);
  let above = smoothstep(-0.15, 0.1, R.y);
  return vec4f(textureSampleLevel(opaqueCopy, linSamp, hUV, 0.0).rgb, edge * facing * contact * fade * above);
}

@fragment fn fs(in: VOut, @builtin(front_facing) front: bool) -> WOut {
  var o: WOut;
  let wp = in.wp;
  let lag = in.lag;
  let seaLevel = F.extra2.x;
  let toCam = F.camPos.xyz - wp;
  let viewDist = length(toCam);
  let V = toCam / viewDist;
  let L = normalize(F.sunDir.xyz);
  let sunLight = F.sunColor.rgb * cloudsShadow(wp) * sunShadow(wp) * breakersSprayShadow(wp, 0.0);
  // 水深逐像素用解析地形算：顶点插值的水深在 CDLOD 网格间距（2–4 m）上会出阶梯色带
  let ground0 = terrainHeight(wp.xz);
  let depth = seaLevel - ground0;
  let height = in.info.x - seaLevel;
  let dx = dpdx(lag);
  let dy = dpdy(lag);
  let footprint = max(length(dx), length(dy));
  let fpGeo = sqrt(length(dx) * length(dy));
  let windDir = F.wind.xy;
  let windSpeed = F.skyIrr.w;
  let t = F.camPos.w;
  let surfUV = in.pos.xy * F.screen.zw;

  // ---- FFT 导数（硬件各向异性取样）与近场毛细波重采样 ----
  var d = vec4f(0.0);
  for (var c = 0; c < 4; c = c + 1) {
    d += textureSample(derivTex, anisoSamp, lag / OCEAN_SIZES[c], c).xyzw * oceanAtt(c, depth);
  }
  let nearK = smoothstep(0.06, 0.012, fpGeo);
  let nearAmp = textureSampleLevel(derivTex, anisoSamp, lag / OCEAN_SIZES[3], 3, 0.0).xy * oceanAtt(3, depth);
  var sx = d.x / max(d.z + 1.0, 0.2);
  var sz = d.y / max(d.w + 1.0, 0.2);
  let ndFar = normalize(vec3f(-sx, 1.0, -sz));
  let ndNear = normalize(vec3f(-nearAmp.x, 1.0, -nearAmp.y));
  let nd = normalize(mix(ndFar, ndNear, nearK));
  let jac = (1.0 + d.z) * (1.0 + d.w);

  // ---- 近岸法线（顶点阶段有限差分）与 reoriented normal mapping ----
  // 碎浪滚筒前脸在内浪带接近竖直，顶点差分法线会退化到水平 → F0→1 镜面糊成一片；向"上"钳一下
  let Ns = normalize(in.shoreN + vec3f(0.0, 0.9, 0.0));
  let tq = Ns + vec3f(0.0, 1.0, 0.0);
  let uq = vec3f(sx, 1.0, sz) * nd.y;
  let normal = normalize(tq * (dot(tq, uq) / max(tq.y, 1e-3)) - uq);

  // ---- 海面细节：阵风 / 油膜 / 风纹 ----
  let p = lag - F.detail.xy;
  let g1 = textureSampleLevel(detailTex, linSamp, p / 620.0, 0.0).x;
  let g2 = textureSampleLevel(detailTex, linSamp, p / 230.0 + vec2f(t * 0.0009, 0.37), 0.0).y;
  let gust = clamp((g1 * 0.62 + g2 * 0.38 - 0.5) * 2.4 * F.extra.x + 0.5, 0.0, 1.0);
  let along = dot(lag, windDir);
  let across = dot(lag, vec2f(-windDir.y, windDir.x)) + (g2 - 0.5) * 26.0;
  let sl = textureSampleLevel(detailTex, linSamp, vec2f(along / 1100.0, across / 70.0), 0.0).z;
  let calmWind = smoothstep(13.0, 4.0, windSpeed);
  let slick = smoothstep(0.64, 0.76, sl) * (1.0 - gust * 0.8) * calmWind * F.extra.y;
  let st = textureSampleLevel(detailTex, linSamp, vec2f(along / 380.0, across / 11.0) + vec2f(0.13, 0.71), 0.0).w;
  let breakup = textureSampleLevel(detailTex, linSamp, vec2f(along / 140.0, across / 40.0) + vec2f(0.51, 0.29), 0.0).x;
  let freshWind = smoothstep(6.0, 12.0, windSpeed);
  let streak = smoothstep(0.68, 0.82, st) * smoothstep(0.4, 0.62, breakup) * freshWind * F.extra.z;
  let rough = mix(0.5, 1.5, gust) * (1.0 - slick * 0.8) * (1.0 - streak / max(F.extra.z, 1e-3) * 0.45);

  // ---- 泡沫 ----
  // 岸线模拟贴图是按纹素解析计算 shoreWave 的（0.6 m 分辨率），比顶点插值的白水细腻得多：
  // 近岸白水/蕾丝泡沫都以它为主，顶点泡沫只在网格足够细（近处）时补一点，否则粗网格上会出方块。
  let suv = shoreUV(lag);
  let simEdge = min(min(suv.x, 1.0 - suv.x), min(suv.y, 1.0 - suv.y));
  let simState = textureSampleLevel(shoreStateTexF, linSamp, suv, 0.0) * smoothstep(0.0, 0.02, simEdge);
  let simFoam = simState.r;
  let nearGridK = 1.0 - smoothstep(0.08, 0.45, footprint);
  let shoreFoam = max(simFoam, in.shore.x * nearGridK);
  let fresh = clamp((0.58 - 0.15 - jac) * 2.0, 0.0, 1.0);
  var whitecaps = in.info.z * nearGridK + fresh;
  whitecaps = whitecaps * mix(0.5, 1.5, gust) + streak * 0.5;
  let coverage = clamp((shoreFoam + whitecaps) * F.wind.w, 0.0, 1.0);
  let fuv = lag * 0.09;
  let p1 = textureSample(foamTex, anisoSamp, fuv);
  let r2 = vec2f(fuv.x * 0.8 - fuv.y * 0.6, fuv.x * 0.6 + fuv.y * 0.8);
  let p2 = textureSample(foamTex, anisoSamp, r2 * 2.37 + vec2f(0.31, 0.77));
  let pattern = p1.x * 0.62 + p2.x * 0.38;
  let thresh = 1.05 - coverage * 1.1;
  let soft = 0.06 + footprint * 0.1;
  let detailFoam = ss(thresh - soft, thresh + soft, pattern) * (p1.y * 0.25 + 0.8);
  let farK = smoothstep(0.15, 1.2, footprint);
  var foam = mix(detailFoam, coverage * 0.85, farK);
  // 近岸：蕾丝质感
  let laceCov = clamp(shoreFoam, 0.0, 1.0);
  let luv = lag / 3.5;
  let l1 = textureSample(laceTex, anisoSamp, luv);
  let l2 = textureSample(laceTex, anisoSamp, luv * 1.9 + vec2f(0.37, 0.11));
  let laceR = l1.x * 0.65 + l2.x * 0.35;
  let lth = laceCov * 0.98 - 0.18;
  var lace = ss(lth, lth - 0.18, laceR);
  lace = max(lace, l1.y * laceCov * 0.6) * mix(0.75, 1.0, l1.z);
  let nearShoreK = smoothstep(8.0, 2.0, depth);
  foam = max(foam, lace * nearShoreK);
  let aeration = clamp(shoreFoam * 0.85, 0.0, 1.0);

  // ---- 粗糙度 ----
  let mss = 0.003 + windSpeed * 0.00512;
  let kpx = PI / max(footprint, 1e-4);
  let unresolved = clamp(log2(110.0 / kpx) / 9.0, 0.0, 1.0);
  let roughVar = rough * rough;
  var alpha2 = F.mat.x * F.mat.x + mss * 2.0 * unresolved * roughVar + foam * 0.2 + aeration * 0.03;
  alpha2 *= 1.0 - slick * 0.6;
  let sigmaUnres = sqrt(mss * unresolved * roughVar);

  // ---- 视点在水上还是水下 ----
  let camH = F.camPos.y - F.extra2.z;
  let nearSurf = abs(camH) < 1.5;
  let folded = jac < 0.1 || Ns.y < 0.3;
  var fromBelow = false;
  if (camH < 0.0) { fromBelow = select(true, !folded && !front, nearSurf); }
  else { fromBelow = select(false, !folded && !front, nearSurf); }

  let Nup = normalize(mix(normal, vec3f(0.0, 1.0, 0.0), slick * 0.75));
  let Nside = select(Nup, -Nup, fromBelow);
  let Nview = normalize(Nside + V * max(-dot(Nside, V) + 0.03, 0.0));
  let NdV = max(dot(Nview, V), 0.0);
  let skyIrr = skyIrradiance(vec3f(0.0, 1.0, 0.0));

  // 水体光学介质（清水 + 近岸搅起的泥沙 + 气泡）
  let kT = smoothstep(4.5, 1.2, depth) * smoothstep(-0.2, 0.15, depth) * in.extra.w * F.shore2.w;
  let sandK = clamp(simFoam * 2.5, 0.0, 1.0) * 1.8 + 0.45;
  let sigA = WATER_ABSORB + vec3f(0.1, 0.2, 0.62) * kT * sandK;
  let sigS = WATER_SCATTER + vec3f(0.9, 1.0, 0.85) * kT * sandK + aeration * 1.6;
  let sigT = sigA + sigS;
  let bb = sigS * mix(F.mat2.x, 0.06, clamp(aeration * 2.0, 0.0, 1.0));
  let albedoMS = bb * (0.33 * 4.0) / (sigA + bb);

  var color = vec3f(0.0);
  var Lter = 0.0;
  var sceneCol = vec3f(0.0);
  var refSrc = 0.0;
  var ssrW = 0.0;

  if (!fromBelow) {
    // ================= 水上视角 =================
    let F0 = fresnelDielectric(NdV, IOR);
    let Rraw = reflect(-V, Nview);
    // 折射追踪：沿折射光线找到海底
    let Tr = refract(-V, Nview, 1.0 / IOR);
    let Tv = normalize(vec3f(Tr.x, min(Tr.y, -0.08), Tr.z));
    let tDown = max(-Tv.y, 0.04);
    let thickness = wp.y - ground0;
    let L0 = max(thickness, 0.0) / tDown;
    var Lt = 400.0;
    if (L0 < 100.0) {
      let L1 = max(wp.y - terrainHeight(wp.xz + Tv.xz * min(L0, 200.0)), 0.0) / tDown;
      Lt = max(wp.y - terrainHeight(wp.xz + Tv.xz * min(L1 * 0.5 + L0 * 0.5, 200.0)), 0.0) / tDown;
    }
    Lter = clamp(Lt, 0.0, 400.0);
    let crestT = shoreCrestPath(wp.xz, depth, Tv);
    let thruCrest = crestT < Lter;
    if (thruCrest) { Lter = crestT; }
    let pEnd = wp + Tv * min(Lter, 80.0);
    let cp = F.viewProj * vec4f(pEnd, 1.0);
    let sUV = vec2f(cp.x / cp.w * 0.5 + 0.5, 0.5 - cp.y / cp.w * 0.5);
    let rUV = vec2f((sUV.x + 0.15) / 1.3, (sUV.y + 0.6) / 1.6);
    var rc = vec4f(0.0);
    var rd = 0.0;
    if (all(rUV > vec2f(0.0)) && all(rUV < vec2f(1.0)) && cp.w > 0.0) {
      rc = textureSampleLevel(refrColor, linSamp, rUV, 0.0);
      rd = textureSampleLevel(refrDepth, linSamp, rUV, 0.0).r;
    }
    let surfaceZ = viewZOf(wp);
    let endZ = viewZOf(pEnd);
    let valid = rc.a > 0.5 && rd > 0.0 && endZ > surfaceZ + 0.05;
    // 折射保护边附近淡回不透明色，避免半分辨率折射图的矩形边界露出来
    let redge = min(min(rUV.x, 1.0 - rUV.x) * 1.3, min(rUV.y, 1.0 - rUV.y) * 1.6);
    let validK = select(0.0, 1.0, valid) * smoothstep(0.0, 24.0, redge * F.screen.y);
    let opaque = textureSampleLevel(opaqueCopy, linSamp, surfUV, 0.0).rgb;
    sceneCol = mix(opaque, rc.rgb, validK);
    refSrc = validK;
    // 薄水膜里折射与不折射差别很小，淡回原始像素
    sceneCol = mix(opaque, sceneCol, smoothstep(0.04, 0.30, thickness));
    if (thruCrest) { sceneCol = skyRadiance(normalize(vec3f(Tv.x, abs(Tv.y) + 0.05, Tv.z))); }

    // 吸收与散射
    let pathLen = Lter;
    let Ls = -refract(-L, vec3f(0.0, 1.0, 0.0), 1.0 / IOR);
    let muS = max(Ls.y, 0.1);
    let muV = max(-Tv.y, 0.15);
    let Tview = exp(-sigT * pathLen);
    let sunIn = sunLight * (1.0 - fresnelDielectric(max(L.y, 0.02), IOR));
    let kSun = sigT * (1.0 + muV / muS);
    let kAmb = sigT * (1.0 + muV / 0.75);
    let phase = phaseHG(dot(Tv, Ls), 0.86) * 0.7 + 0.3 / (4.0 * PI);
    let inSun = sunIn * (sigS * phase + albedoMS * sigT / PI) * (1.0 - exp(-kSun * pathLen)) / kSun;
    let inAmb = skyIrr * (sigS * 0.25 + albedoMS * sigT) * (1.0 - exp(-kAmb * pathLen)) / kAmb;

    // 次表面散射（逆光浪尖）
    let vH = normalize(vec2f(V.x, V.z) + vec2f(1e-5, 0.0));
    let lH = normalize(vec2f(L.x, L.z) + vec2f(1e-5, 0.0));
    let back = pow(clamp(dot(vH, -lH) * 0.6 + 0.4, 0.0, 1.0), 2.5);
    let crest = clamp(height * 0.9 + 0.1, 0.0, 1.0) * (clamp((1.0 - normal.y) * 4.0, 0.0, 1.0) + 0.25);
    let sss = sunLight * vec3f(0.12, 0.55, 0.45) * 0.06 * back * crest * F.mat.y * smoothstep(0.0, 0.25, L.y);

    // 反射
    let horizonOcc = max(smoothstep(-0.12, 0.08, Rraw.y), smoothstep(0.25, 0.06, thickness));
    let Rup = max(Rraw.y, 0.004) + sigmaUnres * 1.3 * (1.0 - max(Rraw.y, 0.0));
    let R = normalize(vec3f(Rraw.x, Rup, Rraw.z));
    let horizonColor = skyViewAt(normalize(vec3f(Rraw.x, 0.03, Rraw.z)));
    var reflCol = mix(horizonColor * 0.35, skyRadiance(R) * F.mat.z, horizonOcc);
    if (F.mat.w > 0.5 && Rraw.y < 0.45 && F0 > 0.05) {
      let h = ssrTrace(wp, Rraw, in.cur, surfaceZ);
      ssrW = h.a;
      reflCol = mix(reflCol, h.rgb, h.a);
    }

    // 太阳高光（GGX）
    let Hh = normalize(L + V);
    let NdL = max(dot(Nview, L), 0.0);
    let NdH = max(dot(Nview, Hh), 0.0);
    let VdH = max(dot(V, Hh), 0.0);
    let a2 = max(alpha2, 1e-5);
    let dd = NdH * NdH * (a2 - 1.0) + 1.0;
    let D = a2 / (PI * dd * dd);
    let Vis = 0.5 / max(NdL * sqrt(NdV * NdV * (1.0 - a2) + a2) + NdV * sqrt(NdL * NdL * (1.0 - a2) + a2), 1e-4);
    let sunSpec = sunLight * min(D * Vis * fresnelDielectric(VdH, IOR) * NdL, 400.0);
    let skyRefl = envRadiance(R, sqrt(a2)) * F.mat.z;
    let rim = pow(1.0 - NdV, 3.0);

    let transmitted = sceneCol * Tview * (1.0 - 0.3 * in.shore.z) + inSun + inAmb + sss;
    // 薄水膜是铺在湿沙上的几厘米水层，表面对天空的镜面反射被沙面打散，按膜厚压低 F0 与高光
    let filmM = in.extra.x;
    let F0s = F0 * (1.0 - 0.55 * filmM);
    let water = mix(transmitted, reflCol, F0s) + sunSpec * (1.0 - 0.5 * filmM) + skyRefl * (0.22 * rim * (1.0 - filmM));
    let foamLit = (sunLight * (max(dot(Nup, L), 0.0) * 0.75 + 0.25) / PI + skyIrr * 0.95) * 0.85;
    color = mix(water, foamLit * F.mat2.y + sunSpec * 0.05, clamp(foam, 0.0, 1.0));
    // 薄水膜：湿沙上的水层
    color = mix(color, reflCol * F0s + sceneCol * (1.0 - F0s) * 0.85, filmM * 0.30);
    // 空气透视
    let fogK = 1.0 - exp(-viewDist * 0.00012);
    color = mix(color, horizonColor, fogK);
  } else {
    // ================= 水下视角 =================
    let Fb = fresnelDielectric(NdV, 1.0 / IOR);
    var Tt = refract(-V, Nview, IOR);
    if (dot(Tt, Tt) < 0.5) { Tt = vec3f(0.0, 1.0, 0.0); }
    let Td = normalize(vec3f(Tt.x, max(Tt.y, 0.02), Tt.z));
    let skyT = min(skyRadiance(Td), vec3f(60.0));
    let Rr = reflect(-V, Nview);
    let kS = sigT * (1.0 - min(Rr.y, 0.0) / 0.75);
    let kA = sigT * (1.0 - min(Rr.y, 0.0) / 0.8);
    let eSunU = F.sunColor.rgb * max(F.sunDir.y, 0.0) * (1.0 - fresnelDielectric(max(F.sunDir.y, 0.0), IOR)) * cloudsShadow(wp);
    let deepCol = eSunU * (sigS / (4.0 * PI) + albedoMS * sigT / PI) / kS + skyIrr * PI * (sigS / (4.0 * PI) + albedoMS * sigT / PI) / kA;
    var transmittedU = skyT;
    let surfaceZ = viewZOf(wp);
    let sceneZb = textureSampleLevel(opaqueDepth, linSamp, surfUV, 0.0).r;
    if (sceneZb < surfaceZ) { transmittedU = textureSampleLevel(opaqueCopy, linSamp, surfUV, 0.0).rgb; }
    let foamUnder = skyIrr * 0.8 + eSunU * 0.2;
    color = mix(transmittedU * (1.0 - Fb) + deepCol * Fb, foamUnder, clamp(foam, 0.0, 1.0) * 0.7);
  }

  // ---- 调试视图 ----
  let dbg = i32(F.misc.x + 0.5);
  if (dbg == 1) { if (!front) { color = vec3f(1.0, 0.0, 0.0); } }
  else if (dbg == 2) { color = Nup * 0.5 + 0.5; }
  else if (dbg == 3) { color = vec3f(foam); }
  else if (dbg == 4) { if (any(color != color)) { color = vec3f(1.0, 0.0, 1.0); } else { color = vec3f(0.0, 0.1, 0.0); } }
  else if (dbg == 5) { color = vec3f(fract(wp.x * 0.1), fract(wp.z * 0.1), step(0.5, fract(height * 2.0))); }
  else if (dbg == 6) { color = vec3f(Lter / 40.0, Lter / 400.0, 1.0 - Lter / 400.0); }
  else if (dbg == 7) { color = sceneCol; }
  else if (dbg == 8) { color = vec3f(depth / 45.0, depth / 8.0, depth / 2.0); }
  else if (dbg == 9) { let z = textureSampleLevel(opaqueDepth, linSamp, surfUV, 0.0).r; color = vec3f(z / 200.0, z / 20.0, z / 2.0); }
  else if (dbg == 10) { color = vec3f(ssrW, ssrW * 0.5, 0.0); }
  else if (dbg == 11) { color = vec3f(whitecaps, shoreFoam, simFoam); }
  else if (dbg == 12) { color = textureSampleLevel(refrColor, linSamp, surfUV, 0.0).rgb; }
  else if (dbg == 13) { color = vec3f(textureSampleLevel(refrColor, linSamp, surfUV, 0.0).a); }

  o.color = vec4f(color, 1.0);
  o.vel = vec2f(in.cur.x / in.cur.w - in.prev.x / in.prev.w, in.prev.y / in.prev.w - in.cur.y / in.cur.w) * 0.5;
  o.mask = vec4f(select(0.0, 1.0, fromBelow), 1.0, 0.0, 1.0);
  return o;
}
`;

/* ---------- CDLOD 节点选择（CPU） ---------- */
export class WaterMesh {
  constructor(device) {
    this.device = device;
    const n = G + 1;
    const verts = new Float32Array(n * n * 2);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { verts[(j * n + i) * 2] = i / G; verts[(j * n + i) * 2 + 1] = j / G; }
    const idx = new Uint16Array(G * G * 6);
    let k = 0;
    for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
    this.vbo = device.createBuffer({ label: 'water-grid', size: verts.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.vbo, 0, verts);
    this.ibo = device.createBuffer({ label: 'water-idx', size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.ibo, 0, idx);
    this.indexCount = idx.length;
    this.nodes = new Float32Array(MAX_NODES * 4);
    this.nodeBuf = device.createBuffer({ label: 'water-nodes', size: this.nodes.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.count = 0;
    this.planes = new Float32Array(24);
  }

  /* vp：列主序 viewProj；cam：世界坐标 */
  select(cam, vp) {
    const m = vp, p = this.planes;
    const row = (i) => [m[i], m[4 + i], m[8 + i], m[12 + i]];
    const r0 = row(0), r1 = row(1), r2 = row(2), r3 = row(3);
    const set = (k, a, s) => { for (let i = 0; i < 4; i++) p[k * 4 + i] = a[i] + s * r3[i]; };
    // 平面法线统一取"内侧为正"：min 平面是 a + w，max 平面是 w - a（反向 Z 下 z∈[0,w]）
    const neg = (a) => a.map((v) => -v);
    set(0, r0, 1); set(1, neg(r0), 1); set(2, r1, 1); set(3, neg(r1), 1);
    for (let i = 0; i < 4; i++) { p[16 + i] = r2[i]; p[20 + i] = r3[i] - r2[i]; }
    this.cam = cam;
    this.count = 0;
    const root = LEAF * 2 ** (LEVELS - 1);
    // 根节点以相机所在格为中心（用 round，负坐标下 floor 会把整格挪走）
    const ox = Math.round(cam[0] / root) * root - root / 2;
    const oz = Math.round(cam[2] / root) * root - root / 2;
    this._rec(ox, oz, root, LEVELS - 1);
    this.device.queue.writeBuffer(this.nodeBuf, 0, this.nodes, 0, this.count * 4);
    return this.count;
  }

  _rec(x, z, size, level) {
    // 视锥剔除（水面节点的高度范围取 ±4 m）
    const p = this.planes, c = this.cam;
    for (let k = 0; k < 6; k++) {
      const a = p[k * 4], b = p[k * 4 + 1], cc = p[k * 4 + 2], d = p[k * 4 + 3];
      const px = a > 0 ? x + size : x, pz = cc > 0 ? z + size : z, py = b > 0 ? 4 : -4;
      if (a * px + b * py + cc * pz + d < 0) return;
    }
    const range = LEAF * 2 ** level * CFG.rangeFactor;
    const ddx = Math.max(x - c[0], 0, c[0] - (x + size));
    const ddz = Math.max(z - c[2], 0, c[2] - (z + size));
    const ddy = Math.max(-4 - c[1], 0, c[1] - 4);
    const dist = Math.hypot(ddx, ddy, ddz);
    if (level > 0 && dist < range) {
      const h = size / 2;
      this._rec(x, z, h, level - 1);
      this._rec(x + h, z, h, level - 1);
      this._rec(x, z + h, h, level - 1);
      this._rec(x + h, z + h, h, level - 1);
      return;
    }
    if (this.count >= MAX_NODES) return;
    const o = this.count * 4;
    this.nodes[o] = x; this.nodes[o + 1] = z; this.nodes[o + 2] = size; this.nodes[o + 3] = level;
    this.count++;
  }
}

export function createWaterPipeline(device, layouts, formats) {
  const module = device.createShaderModule({ label: 'water', code: WATER_WGSL });
  return device.createRenderPipeline({
    label: 'water',
    layout: device.createPipelineLayout({ bindGroupLayouts: layouts }),
    vertex: {
      module, entryPoint: 'vs',
      buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] }],
    },
    fragment: {
      module, entryPoint: 'fs',
      targets: [{ format: formats.color }, { format: formats.velocity }, { format: formats.mask }],
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: formats.depth, depthWriteEnabled: true, depthCompare: 'greater' },
  });
}
