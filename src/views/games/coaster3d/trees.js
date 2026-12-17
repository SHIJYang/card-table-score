/**
 * 树木 —— 成组分布（坡顶 / 山坡 / 谷底 / 岸边），随地形落地。
 *
 * 顶点格式与 sea/scene.js 的 SIn 相同（10 float）：pos3 nrm3 col3 kind。
 * kind = 3 + 摆动权重（0 树干根部 → 1 树梢），scene 的顶点着色器据此做风摇与过山车气浪摆动。
 */
import { terrainHeight } from '../sea/terrain.js';
import { makeTrackField } from './track.js';

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const mul3 = (a, k) => [a[0] * k, a[1] * k, a[2] * k];

class VOut {
  constructor() { this.v = []; }
  tri(a, b, c, n, col, kind) {
    for (const p of [a, b, c]) this.v.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2], kind);
  }
  flatTri(a, b, c, col, kind) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    this.tri(a, b, c, [n[0] / l, n[1] / l, n[2] / l], col, kind);
  }
  quad(a, b, c, d, col, kind) { this.flatTri(a, b, c, col, kind); this.flatTri(a, c, d, col, kind); }
  build() { return new Float32Array(this.v); }
}

/* 布点：按树丛拒绝采样，避开水面、轨道走廊、站台环线，并保持最小间距 */
export function placeTrees(rails, groves, seed = 20261217) {
  const rng = mulberry32(seed);
  const field = makeTrackField(rails, 2);
  const out = [];
  for (const g of groves) {
    let placed = 0, guard = 0;
    while (placed < g.n && guard < g.n * 40) {
      guard++;
      const a = rng() * Math.PI * 2;
      const rr = g.r * Math.sqrt(rng()) * (0.55 + 0.45 * rng());
      const x = g.cx + Math.cos(a) * rr, z = g.cz + Math.sin(a) * rr;
      if (x < -390 || x > 390 || z < -150 || z > 325) continue;
      const h = terrainHeight(x, z);
      if (h < 0.85) continue;                                   // 不在湿沙 / 水里
      if (field(x, z).dist < 4.8) continue;                     // 避开轨道走廊（含车厢外扩）
      if (Math.hypot(x + 150, z - 72) < 23.5) continue;         // 站台环线
      let ok = true;
      for (const t of out) { if ((t.x - x) ** 2 + (t.z - z) ** 2 < 6.8) { ok = false; break; } }
      if (!ok) continue;
      const kind = g.kind === 'mixed' ? (rng() < 0.58 ? 'pine' : 'broad') : g.kind;
      out.push({ x, y: h, z, kind, s: 0.82 + rng() * 0.6, rot: rng() * 6.283, tone: rng() });
      placed++;
    }
  }
  return out;
}

const swayWeight = (yFrac) => { const t = Math.min(1, Math.max(0, (yFrac - 0.12) / 0.88)); return 3 + 0.999 * Math.pow(t, 1.5); };

function addPine(o, t, th) {
  const H = (6.4 + t.tone * 3.0) * t.s, R = H * 0.27;
  const cs = Math.cos(t.rot), sn = Math.sin(t.rot);
  const P = (lx, ly, lz) => [t.x + lx * cs - lz * sn, t.y - 0.15 + ly, t.z + lx * sn + lz * cs];
  const trunkK = swayWeight(0.12);
  // 树干（四棱柱）
  const w = 0.05 * H + 0.07, th0 = H * 0.3;
  const tc = mul3(th.trunk, 0.8 + t.tone * 0.3);
  for (let k = 0; k < 4; k++) {
    const a0 = k * Math.PI / 2 + 0.5, a1 = a0 + Math.PI / 2;
    const b0 = P(Math.cos(a0) * w, 0, Math.sin(a0) * w), b1 = P(Math.cos(a1) * w, 0, Math.sin(a1) * w);
    const u0 = P(Math.cos(a0) * w * 0.75, th0, Math.sin(a0) * w * 0.75), u1 = P(Math.cos(a1) * w * 0.75, th0, Math.sin(a1) * w * 0.75);
    o.quad(b0, b1, u1, u0, mul3(tc, 0.8 + 0.08 * k), trunkK);
  }
  // 三层锥形树冠
  for (let tier = 0; tier < 3; tier++) {
    const y0 = H * (0.22 + tier * 0.24), hT = H * (0.46 - tier * 0.05), r = R * (1 - tier * 0.26);
    const baseCol = tier === 0 ? th.leafC : (tier === 1 ? th.leafA : th.leafB);
    const col = mul3(baseCol, 0.82 + t.tone * 0.34 + tier * 0.05);
    const apex = P(0, y0 + hT, 0);
    const kApex = swayWeight((y0 + hT) / H), kBase = swayWeight(y0 / H);
    const dA = Math.PI / 6 + tier * 0.42;
    for (let i = 0; i < 6; i++) {
      const a0 = dA + i * Math.PI / 3, a1 = a0 + Math.PI / 3;
      const p0 = P(Math.cos(a0) * r, y0, Math.sin(a0) * r), p1 = P(Math.cos(a1) * r, y0, Math.sin(a1) * r);
      o.flatTri(p0, p1, apex, mul3(col, 0.86 + 0.14 * (i % 2)), kBase);
      // 逐顶点摆动权重：底边两点随树冠底部，锥尖随树梢
      const v = o.v; const L = v.length;
      v[L - 30 + 9] = kBase; v[L - 20 + 9] = kBase; v[L - 10 + 9] = kApex;
    }
  }
}

function addBlob(o, c, r, rot, col, tone, kind) {
  const cr = Math.cos(rot), sr = Math.sin(rot);
  // 八面体（6 顶点 8 面），略随机拉伸
  const V = [];
  const dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  for (let i = 0; i < 6; i++) {
    const d = dirs[i];
    const lx = d[0] * r[0], ly = d[1] * r[1], lz = d[2] * r[2];
    V.push([c[0] + lx * cr - lz * sr, c[1] + ly, c[2] + lx * sr + lz * cr]);
  }
  const faces = [[0, 2, 4], [4, 2, 1], [1, 2, 5], [5, 2, 0], [4, 3, 0], [1, 3, 4], [5, 3, 1], [0, 3, 5]];
  for (let i = 0; i < faces.length; i++) {
    const [a, b, d] = faces[i];
    o.flatTri(V[a], V[b], V[d], mul3(col, 0.78 + 0.3 * ((i * 37 + tone * 91) % 10) / 10), kind);
  }
}

function addBroad(o, t, th) {
  const H = (5.4 + t.tone * 2.6) * t.s, R = H * 0.42;
  const cs = Math.cos(t.rot), sn = Math.sin(t.rot);
  const P = (lx, ly, lz) => [t.x + lx * cs - lz * sn, t.y - 0.15 + ly, t.z + lx * sn + lz * cs];
  const w = 0.055 * H + 0.07, th0 = H * 0.5;
  const tc = mul3(th.trunk, 0.8 + t.tone * 0.3);
  for (let k = 0; k < 4; k++) {
    const a0 = k * Math.PI / 2 + 0.5, a1 = a0 + Math.PI / 2;
    o.quad(P(Math.cos(a0) * w, 0, Math.sin(a0) * w), P(Math.cos(a1) * w, 0, Math.sin(a1) * w),
      P(Math.cos(a1) * w * 0.7, th0, Math.sin(a1) * w * 0.7), P(Math.cos(a0) * w * 0.7, th0, Math.sin(a0) * w * 0.7), mul3(tc, 0.8 + 0.08 * k), swayWeight(0.15));
  }
  const kC = swayWeight(0.72);
  addBlob(o, P(0, H * 0.66, 0), [R, H * 0.34, R], t.rot, mul3(mix3(th.leafA, th.leafB, t.tone), 0.95), t.tone, kC);
  addBlob(o, P(R * 0.55, H * 0.54, R * 0.2), [R * 0.62, H * 0.24, R * 0.62], t.rot + 0.7, mul3(th.leafB, 0.92), t.tone + 0.3, swayWeight(0.56));
  addBlob(o, P(-R * 0.5, H * 0.56, -R * 0.25), [R * 0.58, H * 0.22, R * 0.58], t.rot + 1.9, mul3(th.leafC, 1.05), t.tone + 0.6, swayWeight(0.58));
}

export function buildTreesMesh(rails, theme, groves, seed = 20261217) {
  const trees = placeTrees(rails, groves, seed);
  const o = new VOut();
  for (const t of trees) { if (t.kind === 'pine') addPine(o, t, theme); else addBroad(o, t, theme); }
  return { verts: o.build(), count: o.v.length / 10, trees };
}

/* 岸边礁石：灰褐色多面体，一部分在浪线附近（露出水面一点），kind = 1 静态 */
export function buildRocksMesh(theme) {
  const o = new VOut();
  const rng = mulberry32(77123);
  const spots = [
    [-118, -12.5, 2.6], [-124, -15.5, 1.8], [-111, -8.5, 1.4], [-127, -11.5, 1.1],
    [98, -10.5, 2.4], [104, -13.5, 1.7], [93, -7.2, 1.2],
    [60, -6.5, 1.6], [66, -9.0, 1.1], [-72, -5.0, 1.5], [150, -15, 2.0], [-160, -15, 2.2],
  ];
  for (const [x, z, s] of spots) {
    const ground = terrainHeight(x, z);
    const y = Math.max(ground, -0.9) + s * 0.22;
    const col = mul3(theme.rock, 0.82 + rng() * 0.3);
    const rx = s * (0.8 + rng() * 0.5), ry = s * (0.55 + rng() * 0.3), rz = s * (0.75 + rng() * 0.45);
    addBlob(o, [x, y, z], [rx, ry, rz], rng() * 6.283, col, rng(), 1);
    if (s > 1.5) addBlob(o, [x + rx * 0.9, y - 0.2, z - rz * 0.4], [rx * 0.6, ry * 0.6, rz * 0.6], rng() * 6.283, mul3(col, 0.9), rng(), 1);
  }
  return { verts: o.build(), count: o.v.length / 10 };
}