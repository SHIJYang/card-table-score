/**
 * 水花粒子 —— 入水/出水的大水花、贴水面水雾、水下气泡。
 * CPU 侧模拟（最多 MAX 个粒子），每帧生成公告板四边形写入动态顶点缓冲；
 * 在主场景通道里以预乘 alpha 混合绘制（深度测试复用场景深度，不写深度）。
 */
import { G0_DECL } from '../sea/wgsl.js';

const MAX = 900;

const SPLASH_WGSL = G0_DECL + /* wgsl */`
struct VIn { @location(0) pos: vec3f, @location(1) uv: vec2f, @location(2) a: f32 };
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) a: f32, @location(2) wp: vec3f };
@vertex fn vs(in: VIn) -> VOut {
  var o: VOut;
  o.pos = F.viewProj * vec4f(in.pos, 1.0);
  o.uv = in.uv; o.a = in.a; o.wp = in.pos;
  return o;
}
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let r = length(in.uv - vec2f(0.5)) * 2.0;
  if (r > 1.0 || in.a < 0.01) { discard; }
  let edge = smoothstep(1.0, 0.45, r);
  let core = 0.72 + 0.28 * smoothstep(0.5, 0.1, r);
  let a = in.a * edge * core;
  let under = clamp((F.extra2.x - in.wp.y) * 0.7, 0.0, 1.0);
  let col = mix(vec3f(1.0, 0.985, 0.95), vec3f(0.72, 0.92, 0.98), under * 0.65);
  // 水下气泡比白沫暗一些
  return vec4f(col * (a * (1.0 - 0.25 * under)), a);
}
`;

export class Splash {
  constructor(device, layouts, formats) {
    this.device = device;
    this.max = MAX;
    // 粒子字段（结构数组）
    this.p = [];
    for (let i = 0; i < MAX; i++) this.p.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, size: 0.1, kind: 0 });
    this.n = 0;                       // 存活数量（紧凑排列：交换删除）
    this.vdata = new Float32Array(MAX * 6 * 6);
    this.buf = device.createBuffer({ label: 'splash', size: this.vdata.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.count = 0;
    const mod = device.createShaderModule({ label: 'splash', code: SPLASH_WGSL });
    this.pipeline = device.createRenderPipeline({
      label: 'splash',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.g0] }),
      vertex: {
        module: mod, entryPoint: 'vs',
        buffers: [{
          arrayStride: 24,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x2' },
            { shaderLocation: 2, offset: 20, format: 'float32' },
          ],
        }],
      },
      fragment: {
        module: mod, entryPoint: 'fs',
        targets: [
          { format: formats.color, blend: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } } },
          { format: formats.velocity, writeMask: 0 },
          { format: formats.mask, writeMask: 0 },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: formats.depth, depthWriteEnabled: false, depthCompare: 'greater' },
    });
  }

  _spawn(x, y, z, vx, vy, vz, life, size, kind) {
    if (this.n >= this.max) return;
    const q = this.p[this.n++];
    q.x = x; q.y = y; q.z = z; q.vx = vx; q.vy = vy; q.vz = vz; q.life = life; q.max = life; q.size = size; q.kind = kind;
  }

  /* 入水 / 出水的大水花：环状水冠 + 上冲水柱 */
  crown(x, z, dirX, dirZ, power, n = 190) {
    const pw = Math.min(2.2, Math.max(0.4, power));
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const ring = i % 3 !== 0;
      const r = ring ? 1.5 + Math.random() * 2.8 : Math.random() * 1.1;
      const spray = 0.55 + Math.random() * 0.75;
      this._spawn(
        x + Math.cos(a) * 0.35, 0.06 + Math.random() * 0.15, z + Math.sin(a) * 0.35,
        (Math.cos(a) * r * 0.42 + dirX * 0.55) * pw * spray,
        ((ring ? 3.8 : 6.2) + Math.random() * 3.6) * pw * 0.62,
        (Math.sin(a) * r * 0.42 + dirZ * 0.55) * pw * spray,
        0.9 + Math.random() * 1.5, 0.10 + Math.random() * 0.22, 0,
      );
    }
  }

  /* 沿运动方向的飞沫（出水时被车厢带起） */
  burst(x, y, z, tx, tz, v, n = 90) {
    for (let i = 0; i < n; i++) {
      this._spawn(
        x + (Math.random() - 0.5) * 0.8, y + Math.random() * 0.5, z + (Math.random() - 0.5) * 0.8,
        tx * v * (0.18 + Math.random() * 0.22) + (Math.random() - 0.5) * 2.2,
        1.5 + Math.random() * 3.8,
        tz * v * (0.18 + Math.random() * 0.22) + (Math.random() - 0.5) * 2.2,
        0.7 + Math.random() * 1.1, 0.07 + Math.random() * 0.16, 0,
      );
    }
  }

  /* 水下气泡（贴着车尾拖出一串） */
  bubbles(x, y, z, tx, tz, v) {
    for (let i = 0; i < 3; i++) {
      this._spawn(
        x + (Math.random() - 0.5) * 0.9, y + 0.2 + Math.random() * 1.2, z + (Math.random() - 0.5) * 0.9,
        tx * v * 0.12 + (Math.random() - 0.5) * 0.8,
        0.6 + Math.random() * 1.4,
        tz * v * 0.12 + (Math.random() - 0.5) * 0.8,
        0.6 + Math.random() * 0.9, 0.05 + Math.random() * 0.10, 1,
      );
    }
  }

  /* 水面高速滑行时的水雾 */
  spray(x, y, z, tx, tz, v, n = 4) {
    for (let i = 0; i < n; i++) {
      this._spawn(
        x + (Math.random() - 0.5) * 0.6, y + Math.random() * 0.2, z + (Math.random() - 0.5) * 0.6,
        -tx * v * 0.1 + (Math.random() - 0.5) * 1.4,
        0.9 + Math.random() * 1.9,
        -tz * v * 0.1 + (Math.random() - 0.5) * 1.4,
        0.45 + Math.random() * 0.55, 0.06 + Math.random() * 0.12, 0,
      );
    }
  }

  /* 物理推进（不生成顶点） */
  step(dt) {
    const p = this.p, G = 9.4;
    const damp = Math.exp(-0.75 * dt);
    for (let i = 0; i < this.n; i++) {
      const q = p[i];
      q.vy -= (q.kind === 1 ? 2.2 : G) * dt;          // 气泡浮力小、重力几乎抵消 → 上浮慢
      if (q.kind === 1) q.vy += 1.2 * dt;
      q.vx *= damp; q.vz *= damp;
      q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt;
      q.life -= dt;
      if (q.life <= 0 || (q.kind === 0 && q.y < -0.35)) {
        const last = p[this.n - 1];
        p[this.n - 1] = q; p[i] = last; this.n--; i--;
      }
    }
  }

  /* 生成公告板四边形并上传（camDir/camUp 来自当前相机） */
  build(camDir, camUp, queue) {
    if (this.n === 0) { this.count = 0; return; }
    const p = this.p;
    const right = [camDir[1] * camUp[2] - camDir[2] * camUp[1], camDir[2] * camUp[0] - camDir[0] * camUp[2], camDir[0] * camUp[1] - camDir[1] * camUp[0]];
    const v = this.vdata;
    let k = 0;
    const rx = right[0], ry = right[1], rz = right[2];
    const ux = camUp[0], uy = camUp[1], uz = camUp[2];
    for (let i = 0; i < this.n; i++) {
      const q = p[i];
      const lf = q.life / q.max;
      const a = Math.min(1, lf * 2.4) * (q.kind === 1 ? 0.55 : 0.82);
      const s = q.size * (0.55 + 0.75 * (1 - lf));
      const c0x = q.x - rx * s - ux * s, c0y = q.y - ry * s - uy * s, c0z = q.z - rz * s - uz * s;
      const c1x = q.x + rx * s - ux * s, c1y = q.y + ry * s - uy * s, c1z = q.z + rz * s - uz * s;
      const c2x = q.x + rx * s + ux * s, c2y = q.y + ry * s + uy * s, c2z = q.z + rz * s + uz * s;
      const c3x = q.x - rx * s + ux * s, c3y = q.y - ry * s + uy * s, c3z = q.z - rz * s + uz * s;
      v[k++] = c0x; v[k++] = c0y; v[k++] = c0z; v[k++] = 0; v[k++] = 0; v[k++] = a;
      v[k++] = c1x; v[k++] = c1y; v[k++] = c1z; v[k++] = 1; v[k++] = 0; v[k++] = a;
      v[k++] = c2x; v[k++] = c2y; v[k++] = c2z; v[k++] = 1; v[k++] = 1; v[k++] = a;
      v[k++] = c0x; v[k++] = c0y; v[k++] = c0z; v[k++] = 0; v[k++] = 0; v[k++] = a;
      v[k++] = c2x; v[k++] = c2y; v[k++] = c2z; v[k++] = 1; v[k++] = 1; v[k++] = a;
      v[k++] = c3x; v[k++] = c3y; v[k++] = c3z; v[k++] = 0; v[k++] = 1; v[k++] = a;
    }
    this.count = this.n * 6;
    if (this.count > 0) queue.writeBuffer(this.buf, 0, v, 0, k);
  }

  draw(pass) {
    if (this.count === 0) return;
    pass.setPipeline(this.pipeline);
    pass.setVertexBuffer(0, this.buf);
    pass.draw(this.count);
  }
}