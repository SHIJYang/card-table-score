/**
 * 第一人称座舱（第一排中间视角）：安全压杆 + 卡扣 + 两只握着压杆的手。
 *
 * 坐标是「座椅坐标系」：x = 右（B），y = 上（U），z = 前（T），眼点在原点：
 * 压杆在画面下缘，正好是真实过山车压杆入镜的位置（数据取自原 scene3d.js 的 buildCockpit）。
 * 顶点格式与 vehicle.js 相同（pos3 nrm3 col3 kind=1），直接挂进海边场景的 extras 管线。
 */
const C = {
  bar: [0.085, 0.115, 0.145],
  grip: [0.055, 0.065, 0.078],
  skin: [0.64, 0.455, 0.315],
  skinDk: [0.52, 0.36, 0.25],
  buckle: [0.70, 0.14, 0.11],
};

function buildLocal() {
  const v = [];
  const tri = (a, b, c, na, nb, nc, col) => {
    v.push(a[0], a[1], a[2], na[0], na[1], na[2], col[0], col[1], col[2], 1);
    v.push(b[0], b[1], b[2], nb[0], nb[1], nb[2], col[0], col[1], col[2], 1);
    v.push(c[0], c[1], c[2], nc[0], nc[1], nc[2], col[0], col[1], col[2], 1);
  };
  const quad = (a, b, c, d, n, col) => { tri(a, b, c, n, n, n, col); tri(a, c, d, n, n, n, col); };
  const box = (cx, cy, cz, hx, hy, hz, col) => {
    const P = (sx, sy, sz) => [cx + sx * hx, cy + sy * hy, cz + sz * hz];
    quad(P(1, -1, 1), P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), [1, 0, 0], col);
    quad(P(-1, -1, -1), P(-1, -1, 1), P(-1, 1, 1), P(-1, 1, -1), [-1, 0, 0], col);
    quad(P(-1, 1, 1), P(1, 1, 1), P(1, 1, -1), P(-1, 1, -1), [0, 1, 0], col);
    quad(P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1), [0, -1, 0], col);
    quad(P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1), [0, 0, 1], col);
    quad(P(1, -1, -1), P(-1, -1, -1), P(-1, 1, -1), P(1, 1, -1), [0, 0, -1], col);
  };
  // 沿 x 轴的圆柱（横杆）
  const cylX = (cx, cy, cz, r, half, col, seg = 12) => {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const n0 = [0, Math.cos(a0), Math.sin(a0)], n1 = [0, Math.cos(a1), Math.sin(a1)];
      const p = (n, sx) => [cx + sx * half, cy + n[1] * r, cz + n[2] * r];
      quad(p(n0, -1), p(n1, -1), p(n1, 1), p(n0, 1), n0, col);
      tri([cx - half, cy, cz], p(n1, -1), p(n0, -1), [-1, 0, 0], [-1, 0, 0], [-1, 0, 0], col);
      tri([cx + half, cy, cz], p(n0, 1), p(n1, 1), [1, 0, 0], [1, 0, 0], [1, 0, 0], col);
    }
  };
  // 沿 z 轴的圆柱（两侧支臂、手指）
  const cylZ = (cx, cy, cz, r, half, col, seg = 10) => {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const n0 = [Math.cos(a0), Math.sin(a0), 0], n1 = [Math.cos(a1), Math.sin(a1), 0];
      const p = (n, sz) => [cx + n[0] * r, cy + n[1] * r, cz + sz * half];
      quad(p(n0, -1), p(n1, -1), p(n1, 1), p(n0, 1), n0, col);
      tri([cx, cy, cz - half], p(n1, -1), p(n0, -1), [0, 0, -1], [0, 0, -1], [0, 0, -1], col);
      tri([cx, cy, cz + half], p(n0, 1), p(n1, 1), [0, 0, 1], [0, 0, 1], [0, 0, 1], col);
    }
  };
  // 椭球（手掌/手指关节）
  const ell = (cx, cy, cz, rx, ry, rz, col, seg = 12, ring = 7) => {
    const P = (u, w) => [cx + rx * Math.cos(w) * Math.cos(u), cy + ry * Math.sin(w), cz + rz * Math.cos(w) * Math.sin(u)];
    const N = (u, w) => {
      const x = Math.cos(w) * Math.cos(u) / rx, y = Math.sin(w) / ry, z = Math.cos(w) * Math.sin(u) / rz;
      const l = Math.hypot(x, y, z) || 1;
      return [x / l, y / l, z / l];
    };
    for (let j = 0; j < ring; j++) {
      const w0 = -Math.PI / 2 + (j / ring) * Math.PI, w1 = -Math.PI / 2 + ((j + 1) / ring) * Math.PI;
      for (let i = 0; i < seg; i++) {
        const u0 = (i / seg) * Math.PI * 2, u1 = ((i + 1) / seg) * Math.PI * 2;
        tri(P(u0, w0), P(u1, w1), P(u1, w0), N(u0, w0), N(u1, w1), N(u1, w0), col);
        tri(P(u0, w0), P(u0, w1), P(u1, w1), N(u0, w0), N(u0, w1), N(u1, w1), col);
      }
    }
  };

  // —— 安全压杆：横杆 + 两侧支臂 + 红色卡扣 ——
  cylX(0, -0.47, 0.75, 0.032, 0.56, C.bar, 14);
  cylX(0, -0.455, 0.72, 0.040, 0.42, C.grip, 12);       // 握把软套
  cylZ(-0.55, -0.41, 0.50, 0.028, 0.31, C.bar, 10);
  cylZ(0.55, -0.41, 0.50, 0.028, 0.31, C.bar, 10);
  box(0, -0.50, 0.78, 0.04, 0.026, 0.03, C.buckle);

  // —— 双手：手掌压在横杆上，四指从杆前绕过 ——
  for (const sx of [-0.42, 0.42]) {
    ell(sx, -0.445, 0.775, 0.074, 0.050, 0.092, C.skin, 12, 7);
    for (let k = 0; k < 4; k++) {
      const fx = sx + (k - 1.5) * 0.034;
      cylZ(fx, -0.462, 0.80, 0.018, 0.045, C.skin, 8);
      ell(fx, -0.492, 0.762, 0.018, 0.020, 0.022, C.skinDk, 8, 5);   // 指尖扣在杆下
    }
    // 拇指
    ell(sx - Math.sign(sx) * 0.058, -0.432, 0.80, 0.022, 0.020, 0.040, C.skin, 8, 5);
  }
  return new Float32Array(v);
}

export class Cockpit {
  constructor(device) {
    this.local = buildLocal();
    this.per = this.local.length / 10;
    this.world = new Float32Array(this.local.length);
    this.buf = device.createBuffer({ label: 'cockpit', size: this.world.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.count = this.per;
  }

  /* eye：眼点世界坐标；T/U/B：座椅（车体第一排）正交基 */
  update(queue, eye, T, U, B) {
    const L = this.local, W = this.world;
    for (let i = 0; i < this.per; i++) {
      const o = i * 10;
      const lx = L[o], ly = L[o + 1], lz = L[o + 2];
      const nx = L[o + 3], ny = L[o + 4], nz = L[o + 5];
      W[o] = eye[0] + B[0] * lx + U[0] * ly + T[0] * lz;
      W[o + 1] = eye[1] + B[1] * lx + U[1] * ly + T[1] * lz;
      W[o + 2] = eye[2] + B[2] * lx + U[2] * ly + T[2] * lz;
      W[o + 3] = B[0] * nx + U[0] * ny + T[0] * nz;
      W[o + 4] = B[1] * nx + U[1] * ny + T[1] * nz;
      W[o + 5] = B[2] * nx + U[2] * ny + T[2] * nz;
      W[o + 6] = L[o + 6]; W[o + 7] = L[o + 7]; W[o + 8] = L[o + 8];
      W[o + 9] = 1;
    }
    queue.writeBuffer(this.buf, 0, this.world);
  }
}