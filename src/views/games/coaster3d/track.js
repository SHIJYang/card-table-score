/**
 * 过山车轨道 —— 数学与网格
 *
 * 控制点（layout.js）→ 闭合 Catmull-Rom → 等弧长重采样 → 切线 / 法线 / 侧向 / 倾斜（banking）。
 * 同时提供轨道网格生成（双轨 + 脊梁 + 枕木 + 落地支柱），顶点格式与 sea/scene.js 的 SIn 一致。
 *
 * 坐标：x 东、y 上、z 南（海在 -z 一侧），单位米。
 */
import { terrainHeight } from '../sea/terrain.js';

export const DS = 0.5;            // 轨道弧长采样间隔（m）
const SUB = 48;                 // 每段 Catmull-Rom 的细采样数
const SMOOTH_PASSES = 3;          // 重采样后的低通遍数                   // 每段 Catmull-Rom 的细采样数
const GAUGE = 1.18;               // 两轨间距（m）
const BANK_GAIN = 9;             // 倾斜增益 ≈ v²/g（设计速度 12 m/s 量级）
const BANK_MAX = 0.45;             // 最大倾斜角（rad）

/* 闭合 Catmull-Rom（均匀参数）→ 稠密折线 */
function catmullDense(ctrl) {
  const m = ctrl.length;
  const out = [];
  for (let i = 0; i < m; i++) {
    const p0 = ctrl[(i - 1 + m) % m], p1 = ctrl[i], p2 = ctrl[(i + 1) % m], p3 = ctrl[(i + 2) % m];
    for (let k = 0; k < SUB; k++) {
      const t = k / SUB, t2 = t * t, t3 = t2 * t;
      const c = (a, b, cc, d) => 0.5 * (2 * b + (-a + cc) * t + (2 * a - 5 * b + 4 * cc - d) * t2 + (-a + 3 * b - 3 * cc + d) * t3);
      out.push([c(p0[0], p1[0], p2[0], p3[0]), c(p0[1], p1[1], p2[1], p3[1]), c(p0[2], p1[2], p2[2], p3[2])]);
    }
  }
  out.push(out[0].slice());
  return out;
}

/* 稠密折线 → 等弧长重采样（闭合，首尾相接） */
function resampleClosed(dense, ds) {
  const n = dense.length;
  const cum = [0];
  for (let i = 1; i < n; i++) {
    const a = dense[i - 1], b = dense[i];
    cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  const total = cum[n - 1];
  const N = Math.max(8, Math.round(total / ds));
  const step = total / N;
  const pts = new Float64Array(N * 3);
  let j = 0;
  for (let i = 0; i < N; i++) {
    const s = i * step;
    while (j < n - 2 && cum[j + 1] < s) j++;
    const a = dense[j], b = dense[j + 1];
    const seg = Math.max(1e-9, cum[j + 1] - cum[j]);
    const t = (s - cum[j]) / seg;
    pts[i * 3] = a[0] + (b[0] - a[0]) * t;
    pts[i * 3 + 1] = a[1] + (b[1] - a[1]) * t;
    pts[i * 3 + 2] = a[2] + (b[2] - a[2]) * t;
  }
  // 低通平滑（[1/4,1/2,1/4] × SMOOTH 遍）：抹平样条在控制点之间的曲率抖动，几乎不改变 20 m 级弯道半径
  for (let pass = 0; pass < SMOOTH_PASSES; pass++) {
    const src = pts.slice();
    for (let i = 0; i < N; i++) {
      const a = ((i - 1 + N) % N) * 3, b = i * 3, c = ((i + 1) % N) * 3;
      for (let k = 0; k < 3; k++) pts[b + k] = 0.25 * src[a + k] + 0.5 * src[b + k] + 0.25 * src[c + k];
    }
  }
  return { pts, N, total, step };
}

const v3 = {
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
};

/* 控制点 → 轨道骨架：位置、切线 T、上法线 N、侧向 B、水平曲率 kappa、s */
export function buildRails(ctrl, ds = DS) {
  const { pts, N: count, total, step } = resampleClosed(catmullDense(ctrl), ds);
  const N = count;
  const P = (i) => [pts[((i % N) + N) % N * 3], pts[((i % N) + N) % N * 3 + 1], pts[((i % N) + N) % N * 3 + 2]];
  const T = new Float64Array(N * 3), Nn = new Float64Array(N * 3), B = new Float64Array(N * 3);
  const kappa = new Float64Array(N), slope = new Float64Array(N);
  // 切线（中心差分）与平法线
  for (let i = 0; i < N; i++) {
    const a = P(i - 1), b = P(i + 1);
    const t = v3.norm(v3.sub(b, a));
    T.set(t, i * 3);
    slope[i] = t[1];
    const side = v3.norm(v3.cross(t, [0, 1, 0]));
    B.set(side, i * 3);
    Nn.set(v3.norm(v3.cross(side, t)), i * 3);
  }
  // 水平曲率（带符号）：dT/ds 在侧向上的分量；正值表示向 +side 转
  for (let i = 0; i < N; i++) {
    const ta = [T[((i - 1 + N) % N) * 3], T[((i - 1 + N) % N) * 3 + 1], T[((i - 1 + N) % N) * 3 + 2]];
    const tb = [T[((i + 1) % N) * 3], T[((i + 1) % N) * 3 + 1], T[((i + 1) % N) * 3 + 2]];
    const dT = [(tb[0] - ta[0]) / (2 * step), (tb[1] - ta[1]) / (2 * step), (tb[2] - ta[2]) / (2 * step)];
    const side = [B[i * 3], B[i * 3 + 1], B[i * 3 + 2]];
    kappa[i] = v3.dot(dT, side);
  }
  // 倾斜角：按曲率，再做 9 点箱式平滑（≈4.5 m），限制最大倾角
  let roll = new Float64Array(N);
  for (let i = 0; i < N; i++) roll[i] = Math.max(-BANK_MAX, Math.min(BANK_MAX, Math.atan(kappa[i] * BANK_GAIN)));
  for (let pass = 0; pass < 2; pass++) {
    const o = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      let s = 0;
      for (let k = -4; k <= 4; k++) s += roll[((i + k) % N + N) % N];
      o[i] = s / 9;
    }
    roll = o;
  }
  // 应用倾斜：N' = N cos + side sin（上法线朝转弯内侧倾），B' = side cos − N sin
  const N2 = new Float64Array(N * 3), B2 = new Float64Array(N * 3);
  for (let i = 0; i < N; i++) {
    const c = Math.cos(roll[i]), s = Math.sin(roll[i]);
    for (let k = 0; k < 3; k++) {
      const n = Nn[i * 3 + k], b = B[i * 3 + k];
      N2[i * 3 + k] = n * c + b * s;
      B2[i * 3 + k] = b * c - n * s;
    }
  }
  return { pts, count, N: N2, total, ds: step, T, B: B2, kappa, slope, roll, open: false, s0: 0 };
}

/* 开放轨道（手绘过山车）：世界坐标折线 + 参考上方向 u0（2D 轨道法线）→ 轨道骨架 {pts,N,T,B}。
 * 完全沿用已推送 scene3d.js 的 frames3D：
 *   T[i] = normalize(P[i+1] − P[i−1])
 *   U[i] = normalize(U0[i] − T[i]·dot(U0[i], T[i]))
 *   B[i] = cross(T[i], U[i])
 * U0 来自 2D 切线法线 (sigma·ty, sigma·tx, 0)：整圈 U 随切线连续旋转，
 * 竖直回环能完整翻过去，不在法线里丢方向。 */
export function buildOpenRails(pts, ds = DS, s0 = 0, u0 = null) {
  const N = pts.length / 3;
  const P = (i) => {
    const k = Math.max(0, Math.min(N - 1, i));
    return [pts[k * 3], pts[k * 3 + 1], pts[k * 3 + 2]];
  };
  const T = new Float64Array(N * 3), U = new Float64Array(N * 3), B = new Float64Array(N * 3);
  for (let i = 0; i < N; i++) {
    const t = v3.norm(v3.sub(P(i + 1), P(i - 1)));
    T.set(t, i * 3);
    let u;
    if (u0) u = [u0[i * 3], u0[i * 3 + 1], u0[i * 3 + 2]];
    else {
      const s = v3.cross(t, [0, 1, 0]);
      const l = Math.hypot(s[0], s[1], s[2]);
      u = l > 1e-3 ? [s[2], 0, -s[0]] : (i > 0 ? [U[(i - 1) * 3], U[(i - 1) * 3 + 1], U[(i - 1) * 3 + 2]] : [0, 1, 0]);
    }
    const d = u[0] * t[0] + u[1] * t[1] + u[2] * t[2];
    u = v3.norm([u[0] - t[0] * d, u[1] - t[1] * d, u[2] - t[2] * d]);
    U.set(u, i * 3);
    B.set(v3.norm(v3.cross(t, u)), i * 3);
  }
  return { pts, count: N, N: U, total: (N - 1) * ds, ds, T, B, open: true, s0 };
}

/* 在弧长 s 处采样（线性插值）：{ p, t, n, b }
 * 闭合轨（月牙湾固定线路）：s 按总长取模；开放轨（涂鸦手绘轨道，open=true）：s 从 s0 起，越界钳到两端 */
export function sampleRails(r, s) {
  const N = r.count;
  let u;
  if (r.open) {
    u = Math.max(0, Math.min(N - 1.0001, (s - (r.s0 || 0)) / r.ds));
  } else {
    u = ((s / r.ds) % N + N) % N;
  }
  const i0 = Math.floor(u), i1 = r.open ? Math.min(N - 1, i0 + 1) : (i0 + 1) % N, f = u - i0;
  const lerp3 = (arr) => [
    arr[i0 * 3] + (arr[i1 * 3] - arr[i0 * 3]) * f,
    arr[i0 * 3 + 1] + (arr[i1 * 3 + 1] - arr[i0 * 3 + 1]) * f,
    arr[i0 * 3 + 2] + (arr[i1 * 3 + 2] - arr[i0 * 3 + 2]) * f,
  ];
  const p = lerp3(r.pts);
  const t = v3.norm(lerp3(r.T));
  const b = v3.norm(lerp3(r.B));
  const n = v3.norm(lerp3(r.N));
  return { p, t, n, b };
}

/* ---------- 网格生成 ---------- */
class MeshOut {
  constructor() { this.v = []; }
  tri(a, b, c, n, col) {
    const N = typeof n[0] === 'number' && n[0].length === undefined ? n : null;
    for (const p of [a, b, c]) this.v.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2], 1);
    void N;
  }
  quad(a, b, c, d, n, col) { this.tri(a, b, c, n, col); this.tri(a, c, d, n, col); }
  /* 以正交三轴（半长向量）定义一个盒子 */
  box(c, ax, ay, az, col) {
    const P = (sx, sy, sz) => [
      c[0] + ax[0] * sx + ay[0] * sy + az[0] * sz,
      c[1] + ax[1] * sx + ay[1] * sy + az[1] * sz,
      c[2] + ax[2] * sx + ay[2] * sy + az[2] * sz,
    ];
    const nx = v3.norm(ax), ny = v3.norm(ay), nz = v3.norm(az);
    const ng = (n) => [-n[0], -n[1], -n[2]];
    this.quad(P(1, -1, 1), P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), nx, col);
    this.quad(P(-1, -1, -1), P(-1, -1, 1), P(-1, 1, 1), P(-1, 1, -1), ng(nx), col);
    this.quad(P(-1, 1, 1), P(1, 1, 1), P(1, 1, -1), P(-1, 1, -1), ny, col);
    this.quad(P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1), ng(ny), col);
    this.quad(P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1), nz, col);
    this.quad(P(1, -1, -1), P(-1, -1, -1), P(-1, 1, -1), P(1, 1, -1), ng(nz), col);
  }
  build() { return new Float32Array(this.v); }
}

/**
 * 轨道网格：双轨 + 脊梁 + 枕木 + 支柱（落到地形）。
 * @param rails buildRails 的返回
 * @param theme { rail, spine, tie, support } 颜色（各 [r,g,b]）
 * @param opts  { tieEvery, supportEvery, skipSupport(s, p, ground) }
 */
export function buildTrackMesh(rails, theme, opts = {}) {
  const { pts, count: N, ds } = rails;
  const out = new MeshOut();
  const tieEvery = opts.tieEvery ?? 3;            // 3 × 0.5 m = 1.5 m 一根枕木
  const supEvery = opts.supportEvery ?? 16;       // 8 m 一根支柱
  const at = (i) => [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]];
  const ax = (i) => [rails.T[i * 3], rails.T[i * 3 + 1], rails.T[i * 3 + 2]];
  const an = (i) => [rails.N[i * 3], rails.N[i * 3 + 1], rails.N[i * 3 + 2]];
  const ab = (i) => [rails.B[i * 3], rails.B[i * 3 + 1], rails.B[i * 3 + 2]];
  const add = (p, v, k) => [p[0] + v[0] * k, p[1] + v[1] * k, p[2] + v[2] * k];
  const mul = (v, k) => [v[0] * k, v[1] * k, v[2] * k];

  // parts: 'all'（默认）| 'rails'（只要轨道/脊梁/枕木）| 'supports'（只要落地支柱）—— 手绘场景里支柱可单独隐藏
  const parts = opts.parts ?? 'all';
  const segCount = rails.open ? N - 1 : N;
  for (let seg = 0; seg < segCount; seg++) {
    const i = seg;
    const p = at(i), t = ax(i), n = an(i), b = ab(i);
    // 每段用两端的截面生成四个侧面（n 边形柱体的特例：矩形）
    const j = rails.open ? i + 1 : (i + 1) % N;
    const p2 = at(j), t2 = ax(j), n2 = an(j), b2 = ab(j);
    // 1) 两条钢轨（矩形截面 hw=0.07 hv=0.10，位于轨道面上方 +0.10）
    if (parts !== 'supports') for (const side of [-1, 1]) {
      const c0 = add(add(p, b, side * GAUGE / 2), n, 0.10);
      const c1 = add(add(p2, b2, side * GAUGE / 2), n2, 0.10);
      const hw = 0.07, hv = 0.10;
      const ring0 = [add(add(c0, b, hw), n, hv), add(add(c0, b, -hw), n, hv), add(add(c0, b, -hw), n, -hv), add(add(c0, b, hw), n, -hv)];
      const ring1 = [add(add(c1, b2, hw), n2, hv), add(add(c1, b2, -hw), n2, hv), add(add(c1, b2, -hw), n2, -hv), add(add(c1, b2, hw), n2, -hv)];
      const col = theme.rail;
      const fn = (k) => v3.norm([b[k] + n[k] * 0.4, b[k], b[k]]);
      void fn;
      out.quad(ring0[0], ring1[0], ring1[1], ring0[1], v3.norm(n), shadeCol(col, 1.0));
      out.quad(ring0[1], ring1[1], ring1[2], ring0[2], mul(b, -1), shadeCol(col, 0.86));
      out.quad(ring0[2], ring1[2], ring1[3], ring0[3], mul(n, -1), shadeCol(col, 0.7));
      out.quad(ring0[3], ring1[3], ring1[0], ring0[0], b, shadeCol(col, 0.86));
    }
    // 2) 脊梁（矩形截面 hw=0.30 hv=0.24，中心在轨道面下方 -0.46）
    if (parts !== 'supports') {
      const c0 = add(p, n, -0.46), c1 = add(p2, n2, -0.46);
      const hw = 0.30, hv = 0.24;
      const ring0 = [add(add(c0, b, hw), n, hv), add(add(c0, b, -hw), n, hv), add(add(c0, b, -hw), n, -hv), add(add(c0, b, hw), n, -hv)];
      const ring1 = [add(add(c1, b2, hw), n2, hv), add(add(c1, b2, -hw), n2, hv), add(add(c1, b2, -hw), n2, -hv), add(add(c1, b2, hw), n2, -hv)];
      const col = theme.spine;
      out.quad(ring0[0], ring1[0], ring1[1], ring0[1], n, shadeCol(col, 1.0));
      out.quad(ring0[1], ring1[1], ring1[2], ring0[2], mul(b, -1), shadeCol(col, 0.82));
      out.quad(ring0[2], ring1[2], ring1[3], ring0[3], mul(n, -1), shadeCol(col, 0.62));
      out.quad(ring0[3], ring1[3], ring1[0], ring0[0], b, shadeCol(col, 0.82));
    }
    // 3) 枕木：横跨两轨的扁盒
    if (parts !== 'supports' && i % tieEvery === 0) {
      const c = add(p, n, -0.02);
      out.box(c, mul(b, 0.80), mul(n, 0.055), mul(t, 0.11), theme.tie);
    }
    // 4) 支柱：从脊梁底部垂直到地面
    if (parts !== 'rails' && i % supEvery === 0) {
      const base = add(p, n, -0.68);
      const ground = terrainHeight(base[0], base[2]);
      const h = base[1] - ground;
      if (h > 1.0 && base[1] > 0.4 && !(opts.skipSupport && opts.skipSupport(i * ds, base, ground))) {
        const top = base;
        const bottom = [base[0], ground - 0.5, base[2]];
        const mid = [(top[0] + bottom[0]) / 2, (top[1] + bottom[1]) / 2, (top[2] + bottom[2]) / 2];
        const halfH = (top[1] - bottom[1]) / 2;
        out.box(mid, [0.26, 0, 0], [0, halfH, 0], [0, 0, 0.26], theme.support);
        // 高支柱加一圈横撑（更像真实过山车桁架）
        if (h > 5.5) {
          const q = 0.55;
          const b1 = [bottom[0], ground + h * q, bottom[2]];
          out.box([(top[0] + b1[0]) / 2, (top[1] + b1[1]) / 2, (top[2] + b1[2]) / 2], [0.07, 0, 0], mul(v3.norm([top[0] - b1[0], top[1] - b1[1], top[2] - b1[2]]), Math.hypot(top[0] - b1[0], top[1] - b1[1], top[2] - b1[2]) / 2), [0, 0, 0.07], theme.support);
        }
      }
    }
  }
  return out.build();
}

/* 颜色明暗微调（给侧面一点层次，避免纯色块） */
function shadeCol(c, k) { return [c[0] * k, c[1] * k, c[2] * k]; }

/* 轨道到某点 xz 的最近水平距离（给树避开轨道走廊、以及支撑判定用） */
export function makeTrackField(rails, step = 2) {
  const N = rails.count;
  const idx = [];
  for (let i = 0; i < N; i += step) idx.push(i);
  return (x, z) => {
    let best = 1e9, bestI = 0;
    for (const i of idx) {
      const dx = x - rails.pts[i * 3], dz = z - rails.pts[i * 3 + 2];
      const d = dx * dx + dz * dz;
      if (d < best) { best = d; bestI = i; }
    }
    return { dist: Math.sqrt(best), i: bestI, y: rails.pts[bestI * 3 + 1] };
  };
}

/* 轨道上离 (x,z) 最近的弧长 s */
export function findS(rails, x, z) {
  let best = 1e9, bi = 0;
  for (let i = 0; i < rails.count; i++) {
    const dx = rails.pts[i * 3] - x, dz = rails.pts[i * 3 + 2] - z;
    const d = dx * dx + dz * dz;
    if (d < best) { best = d; bi = i; }
  }
  return bi * rails.ds;
}