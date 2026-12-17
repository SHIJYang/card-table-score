/**
 * 车厢 —— 3 节编组，每帧按轨道骨架（P, B, N, T）做刚体变换后写入动态顶点缓冲。
 * 顶点格式与 sea/scene.js 相同（pos3 nrm3 col3 kind=1），直接复用场景的主/折射/阴影管线。
 */
import { sampleRails } from './track.js';

const CAR_SPACING = 3.15;   // 相邻车厢弧长间距（m）

function carLocal(theme) {
  const v = [];
  const quad = (a, b, c, d, n, col) => { for (const p of [a, b, c, a, c, d]) v.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2], 1); };
  const box = (cx, cy, cz, hx, hy, hz, col) => {
    const P = (sx, sy, sz) => [cx + sx * hx, cy + sy * hy, cz + sz * hz];
    quad(P(1, -1, 1), P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), [1, 0, 0], col);
    quad(P(-1, -1, -1), P(-1, -1, 1), P(-1, 1, 1), P(-1, 1, -1), [-1, 0, 0], col);
    quad(P(-1, 1, 1), P(1, 1, 1), P(1, 1, -1), P(-1, 1, -1), [0, 1, 0], col);
    quad(P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1), [0, -1, 0], col);
    quad(P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1), [0, 0, 1], col);
    quad(P(1, -1, -1), P(-1, -1, -1), P(-1, 1, -1), P(1, 1, -1), [0, 0, -1], col);
  };
  const body = theme.carBody, trim = theme.carTrim, dark = theme.carDark;
  const dk = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
  // 底架 / 车壳 / 车头鼻锥 / 腰线
  box(0, 0.34, 0.0, 0.56, 0.09, 1.30, dark);
  box(0, 0.64, -0.06, 0.54, 0.24, 1.16, body);
  box(0, 0.56, 1.24, 0.42, 0.15, 0.30, dk(body, 0.88));
  box(0, 0.88, -0.06, 0.555, 0.045, 1.13, trim);
  box(0, 0.40, 1.30, 0.50, 0.05, 0.24, trim);
  // 座椅（前后各一座）+ 靠背 + 头枕
  for (const sx of [-0.26, 0.26]) {
    box(sx, 0.90, 0.30, 0.20, 0.06, 0.24, dk(dark, 1.25));
    box(sx, 1.08, 0.04, 0.20, 0.26, 0.07, dark);
    box(sx, 1.38, 0.02, 0.12, 0.09, 0.06, dark);
  }
  // 两侧护栏
  for (const sx of [-0.52, 0.52]) box(sx, 1.00, -0.05, 0.035, 0.05, 1.06, trim);
  // 走行轮（4 个，落在钢轨顶面）与连接钩
  for (const sx of [-0.59, 0.59]) for (const sz of [-0.86, 0.86]) box(sx, 0.29, sz, 0.085, 0.10, 0.22, dark);
  box(0, 0.46, -1.42, 0.07, 0.07, 0.16, dk(dark, 1.4));
  return new Float32Array(v);
}

export class Vehicle {
  constructor(device, theme, cars = 3) {
    this.device = device;
    this.cars = cars;
    this.local = carLocal(theme);
    this.perCar = this.local.length / 10;
    this.world = new Float32Array(this.local.length * cars);
    this.buf = device.createBuffer({ label: 'vehicle', size: this.world.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.count = this.perCar * cars;
  }

  setTheme(theme) { this.local = carLocal(theme); }

  /* sLead：车头弧长位置；返回每节车厢的骨架（给相机与统计用） */
  update(rails, sLead, queue, opts = {}) {
    const out = [];
    for (let c = 0; c < this.cars; c++) {
      const s = sLead - c * CAR_SPACING;
      const f = sampleRails(rails, s);
      out.push({ ...f, s });
      const { p, t, n, b } = f;
      const base = c * this.perCar * 10;
      // 第一人称：隐藏镜头所在的车头，避免引擎盖/座椅挡住画面
      if (opts.hideAll || (opts.hideLead && c === 0) || (opts.soloLead && c > 0)) { this.world.fill(0, base, base + this.perCar * 10); continue; }
      for (let i = 0; i < this.perCar; i++) {
        const o = i * 10, d = base + o;
        const lx = this.local[o], ly = this.local[o + 1], lz = this.local[o + 2];
        const nx = this.local[o + 3], ny = this.local[o + 4], nz = this.local[o + 5];
        this.world[d] = p[0] + b[0] * lx + n[0] * ly + t[0] * lz;
        this.world[d + 1] = p[1] + b[1] * lx + n[1] * ly + t[1] * lz;
        this.world[d + 2] = p[2] + b[2] * lx + n[2] * ly + t[2] * lz;
        this.world[d + 3] = b[0] * nx + n[0] * ny + t[0] * nz;
        this.world[d + 4] = b[1] * nx + n[1] * ny + t[1] * nz;
        this.world[d + 5] = b[2] * nx + n[2] * ny + t[2] * nz;
        this.world[d + 6] = this.local[o + 6]; this.world[d + 7] = this.local[o + 7]; this.world[d + 8] = this.local[o + 8];
        this.world[d + 9] = 1;
      }
    }
    queue.writeBuffer(this.buf, 0, this.world);
    return out;
  }
}

export { CAR_SPACING };