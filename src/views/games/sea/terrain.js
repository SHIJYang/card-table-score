/* 地形：月牙堤海湾。JS 与 WGSL 两份实现逐式对应（噪声用整数哈希，保证两边一致） */
import { hashI, noise2, smoothstep, clamp } from './gpu.js';

export function shoreZ(x) { return -0.0009 * x * x; }

export function barK(along) {
  const w = Math.sin(along * 0.021 + 1.9) * 1.4 + Math.sin(along * 0.009 + 0.3) * 0.9;
  const r = Math.sin(along * 0.059 + w);
  const width = 0.8 + Math.sin(along * 0.017 + 4.1) * 0.08;
  const rip = smoothstep(width, 0.985, r);
  const bar = 0.9 + (Math.sin(along * 0.031 + 7.3) * 0.6 + Math.sin(along * 0.083 + 1.1) * 0.4) * 0.14;
  return bar * (1 - rip * 0.58);
}

/* 返回地面高度（m）。海在 -z 一侧，岸在 +z 一侧；off > 0 为离岸距离 */
export function terrainHeight(x, z) {
  const off = shoreZ(x) - z;
  let h;
  if (off >= 0) {
    h = -0.066 * Math.min(off, 38) - 0.11 * Math.max(off - 38, 0);
    h = Math.max(h, -45);
    const t = (off - 52) / 13;
    h += 1.7 * Math.exp(-t * t) * barK(x);
    h += (noise2(x * 0.035 + 11.3, z * 0.035 + 4.7) - 0.5) * 0.3 * smoothstep(6, 30, off);
  } else {
    const inland = -off;
    h = Math.min(inland * 0.066, 3.4);
    const d = smoothstep(8, 40, inland);
    h += d * (0.35 + 0.25 * Math.sin(x * 0.045 + 1.3) + 0.15 * Math.sin(x * 0.11 + z * 0.07));
    const dike = (inland - 74) / 16;
    h += 2.4 * Math.exp(-dike * dike);
  }
  return h;
}

export function waterDepth(x, z, seaLevel = 0) { return seaLevel - terrainHeight(x, z); }

export const TERRAIN_WGSL = /* wgsl */`
fn hashI(p: vec2i) -> f32 {
  var h: u32 = u32(p.x) * 374761393u + u32(p.y) * 668265263u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h) / 4294967295.0;
}
fn noise2(p: vec2f) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  let ii = vec2i(i);
  let a = hashI(ii);
  let b = hashI(ii + vec2i(1, 0));
  let c = hashI(ii + vec2i(0, 1));
  let d = hashI(ii + vec2i(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
fn shoreZ(x: f32) -> f32 { return -0.0009 * x * x; }
fn barK(along: f32) -> f32 {
  let w = sin(along * 0.021 + 1.9) * 1.4 + sin(along * 0.009 + 0.3) * 0.9;
  let r = sin(along * 0.059 + w);
  let width = 0.8 + sin(along * 0.017 + 4.1) * 0.08;
  let rip = smoothstep(width, 0.985, r);
  let bar = 0.9 + (sin(along * 0.031 + 7.3) * 0.6 + sin(along * 0.083 + 1.1) * 0.4) * 0.14;
  return bar * (1.0 - rip * 0.58);
}
fn terrainHeight(p: vec2f) -> f32 {
  let off = shoreZ(p.x) - p.y;
  var h: f32;
  if (off >= 0.0) {
    h = -0.066 * min(off, 38.0) - 0.11 * max(off - 38.0, 0.0);
    h = max(h, -45.0);
    let t = (off - 52.0) / 13.0;
    h += 1.7 * exp(-t * t) * barK(p.x);
    h += (noise2(p * 0.035 + vec2f(11.3, 4.7)) - 0.5) * 0.3 * smoothstep(6.0, 30.0, off);
  } else {
    let inland = -off;
    h = min(inland * 0.066, 3.4);
    let d = smoothstep(8.0, 40.0, inland);
    h += d * (0.35 + 0.25 * sin(p.x * 0.045 + 1.3) + 0.15 * sin(p.x * 0.11 + p.y * 0.07));
    let dike = (inland - 74.0) / 16.0;
    h += 2.4 * exp(-dike * dike);
  }
  return h;
}
fn terrainNormal(p: vec2f) -> vec3f {
  let e = 0.35;
  let hx = terrainHeight(p + vec2f(e, 0.0)) - terrainHeight(p - vec2f(e, 0.0));
  let hz = terrainHeight(p + vec2f(0.0, e)) - terrainHeight(p - vec2f(0.0, e));
  return normalize(vec3f(-hx, 2.0 * e, -hz));
}
fn waterDepth(p: vec2f) -> f32 { return F.extra2.x - terrainHeight(p); }
`;

/* 方向贴图：从外海向岸做十六个方向的射线，找最短到达岸线的路径，取其方向。
 * 结果写进 rgba16float：xy = 浪向（单位向量，指向岸），z = 暴露度，w = 到岸线的有符号距离（陆地为负）。 */
export function buildDirectionMap(N, extent, cx, cz, seaLevel = 0) {
  const data = new Float32Array(N * N * 4);
  const cell = extent / N;
  const dirs = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    dirs.push([Math.sin(a), Math.cos(a)]);
  }
  // 沿射线找岸线（off = 0），6 m 粗扫 + 二分细化
  const find = (x, z, d, toLand) => {
    let prev = 0;
    for (let s = 3.0; s < 440; s += 6.0) {
      if ((shoreZ(x + d[0] * s) - (z + d[1] * s) < 0) === toLand) {
        let lo = prev, hi = s;
        for (let k = 0; k < 12; k++) {
          const mid = (lo + hi) / 2;
          if ((shoreZ(x + d[0] * mid) - (z + d[1] * mid) < 0) === toLand) hi = mid; else lo = mid;
        }
        return (lo + hi) / 2;
      }
      prev = s;
    }
    return 1e9;
  };
  for (let j = 0; j < N; j++) {
    const z = cz + (j + 0.5) * cell - extent / 2;
    for (let i = 0; i < N; i++) {
      const x = cx + (i + 0.5) * cell - extent / 2;
      const land = shoreZ(x) - z < 0;
      let best = 1e9, bd = [0, 1];
      for (const d of dirs) {
        const s = find(x, z, d, !land);
        if (s < best) { best = s; bd = d; }
      }
      const dist = land ? -best : best;
      const o = (j * N + i) * 4;
      data[o] = bd[0]; data[o + 1] = bd[1];
      data[o + 2] = clamp(dist / 260, 0, 1); // 离岸越远暴露度越高
      data[o + 3] = dist;
    }
  }
  return data;
}

/* 区域坐标换算：世界 xz <-> 贴图 uv */
export const regionUV = (x, z, cx, cz, extent) => [(x - cx) / extent + 0.5, (z - cz) / extent + 0.5];
