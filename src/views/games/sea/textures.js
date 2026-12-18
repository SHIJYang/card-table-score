/* 纹理：程序化纹理现场生成 + 外部 CC0 PBR 贴图（public/textures/）
 * - 海面细节噪声 256² rgba16float（阵风/油膜/风纹用，四通道不同种子）
 * - 浪花蕾丝 512² rgba8（CPU 生成完整 mip 链后一次性上传）
 * - 泡沫图案 1024² rgba16float（GPU 一次生成 + mip）
 * - 方向贴图 512² rgba16float（CPU 多方向搜索）
 * - 表面 PBR 贴图 7 层 2D 数组（diff sRGB / 法线 / ARM，1024² + mip，失败回退中性贴图）
 */
import { CFG } from './config.js';
import { FS_VS, hashI, noise2, sampler, clamp } from './gpu.js';
import { buildDirectionMap } from './terrain.js';
import { downsampleChain } from './caustics.js';

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
export function toHalf(v) {
  f32[0] = v;
  const x = u32[0];
  const s = (x >> 16) & 0x8000;
  let e = ((x >> 23) & 0xff) - 112;
  let m = x & 0x7fffff;
  if (e <= 0) {
    if (e < -10) return s;
    m = (m | 0x800000) >> (1 - e);
    return s | ((m + 0x1000) >> 13);
  }
  if (e >= 31) return s | 0x7bff;
  const r = s | (e << 10) | (m >> 13);
  return r;
}

function upload(device, data, size, format, mips = 1, label) {
  const [w, h] = Array.isArray(size) ? size : [size, size];
  const tex = device.createTexture({
    label, size: [w, h, 1], format, mipLevelCount: mips,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  let off = 0;
  for (let l = 0; l < mips; l++) {
    const lw = Math.max(1, w >> l), lh = Math.max(1, h >> l);
    const bpp = data.BYTES_PER_ELEMENT * 4;
    device.queue.writeTexture({ texture: tex, mipLevel: l }, data, { offset: off, bytesPerRow: lw * bpp, rowsPerImage: lh }, [lw, lh, 1]);
    off += lw * lh * bpp;
  }
  return tex;
}

/* 周期梯度噪声：四通道四个种子 / 基频 / 八度数，逐通道归一化到 0..1 */
function periodicGradientNoise(N, seed, base, octaves) {
  const out = new Float32Array(N * N);
  let lo = Infinity, hi = -Infinity;
  const grad = (ix, iy, per, ch) => {
    const a = hashI(((ix % per) + per) % per + ch * 131, ((iy % per) + per) % per + seed * 17) * Math.PI * 2;
    return [Math.cos(a), Math.sin(a)];
  };
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let v = 0, amp = 1;
      for (let o = 0; o < octaves; o++) {
        const per = base << o;
        const px = (x / N) * per, py = (y / N) * per;
        const ix = Math.floor(px), iy = Math.floor(py);
        const fx = px - ix, fy = py - iy;
        const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10), uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
        const g00 = grad(ix, iy, per, o), g10 = grad(ix + 1, iy, per, o), g01 = grad(ix, iy + 1, per, o), g11 = grad(ix + 1, iy + 1, per, o);
        const n00 = g00[0] * fx + g00[1] * fy, n10 = g10[0] * (fx - 1) + g10[1] * fy;
        const n01 = g01[0] * fx + g01[1] * (fy - 1), n11 = g11[0] * (fx - 1) + g11[1] * (fy - 1);
        v += amp * (n00 + (n10 - n00) * ux + (n01 + (n11 - n01) * ux - (n00 + (n10 - n00) * ux)) * uy);
        amp *= 0.5;
      }
      out[y * N + x] = v;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - lo) / (hi - lo);
  return out;
}

export function makeSeaDetail(device) {
  const N = 256;
  const ch = [
    periodicGradientNoise(N, 11, 4, 4),
    periodicGradientNoise(N, 23, 5, 4),
    periodicGradientNoise(N, 37, 4, 3),
    periodicGradientNoise(N, 53, 6, 3),
  ];
  const data = new Uint16Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    for (let c = 0; c < 4; c++) data[i * 4 + c] = toHalf(ch[c][i]);
  }
  return upload(device, data, N, 'rgba16float', 1, 'sea-detail');
}

/* 周期 Worley：返回 F1、F2 与最近元胞的随机值 */
function worleyCPU(x, y, per, seed) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let f1 = 9, f2 = 9, id = 0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = ix + i, cy = iy + j;
      const wx = ((cx % per) + per) % per, wy = ((cy % per) + per) % per;
      const px = cx + hashI(wx + seed * 7, wy + 3), py = cy + hashI(wx + 5, wy + seed * 13);
      const d = Math.hypot(px - x, py - y);
      if (d < f1) { f2 = f1; f1 = d; id = hashI(wx + 101, wy + seed * 29); } else if (d < f2) f2 = d;
    }
  }
  return [f1, f2, id];
}
function pfbm(x, y, per, oct, seed) {
  let v = 0, amp = 0.5, tot = 0;
  for (let o = 0; o < oct; o++) {
    const p = per << o;
    const fx = Math.floor(x * p), fy = Math.floor(y * p);
    const tx = x * p - fx, ty = y * p - fy;
    const ux = tx * tx * (3 - 2 * tx), uy = ty * ty * (3 - 2 * ty);
    const h = (a, b) => hashI(((a % p) + p) % p + seed * 31 + o, ((b % p) + p) % p + 17);
    const a = h(fx, fy), b = h(fx + 1, fy), c = h(fx, fy + 1), d = h(fx + 1, fy + 1);
    v += amp * (a + (b - a) * ux + (c + (d - c) * ux - (a + (b - a) * ux)) * uy);
    tot += amp; amp *= 0.5;
  }
  return v / tot;
}

/* 浪花蕾丝：R 到最近筋络的距离，G 沿筋络聚集的小气泡，B 柔和斑驳，A 每个元胞的随机值 */
export function makeLace(device) {
  const N = 512;
  const base = new Uint8Array(N * N * 4);
  const ss = (e0, e1, x) => { let t = (x - e0) / (e1 - e0); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N;
      const wx = (pfbm(u, v, 4, 4, 1) - 0.5) * 0.16, wy = (pfbm(u + 0.37, v + 0.11, 4, 4, 2) - 0.5) * 0.16;
      const uu = u + wx, vv = v + wy;
      const big = worleyCPU(uu * 9, vv * 9, 9, 3);
      const mid = worleyCPU(uu * 23, vv * 23, 23, 5);
      // 元胞边缘（筋络）与噪声等值线
      const edgeBig = big[1] - big[0];
      const edgeMid = mid[1] - mid[0];
      const iso = Math.abs(pfbm(uu, vv, 6, 4, 7) - 0.5) * 2.2;
      const d = Math.min(edgeBig * 1.1, edgeMid * 1.5 + 0.05, iso);
      const R = ss(0.0, 0.2, d);
      const bub = worleyCPU(u * 64, v * 64, 64, 9)[0];
      const G = ss(0.32, 0.1, bub) * (1 - ss(0.0, 0.3, d)) ;
      const B = pfbm(u, v, 3, 4, 11);
      const A = big[2];
      const o = (y * N + x) * 4;
      base[o] = Math.round(R * 255);
      base[o + 1] = Math.round(Math.min(1, G) * 255);
      base[o + 2] = Math.round(B * 255);
      base[o + 3] = Math.round(A * 255);
    }
  }
  // CPU 侧完整 mip 链（逐级 2×2 均值），避免渲染通道生成 mip 引入 sRGB 误差
  const levels = [];
  let cur = base, n = N;
  levels.push(cur);
  while (n > 1) {
    const hn = n >> 1;
    const nxt = new Uint8Array(hn * hn * 4);
    for (let y = 0; y < hn; y++) {
      for (let x = 0; x < hn; x++) {
        for (let c = 0; c < 4; c++) {
          const a = cur[((y * 2) * n + x * 2) * 4 + c], b = cur[((y * 2) * n + x * 2 + 1) * 4 + c];
          const d = cur[((y * 2 + 1) * n + x * 2) * 4 + c], e = cur[((y * 2 + 1) * n + x * 2 + 1) * 4 + c];
          nxt[(y * hn + x) * 4 + c] = (a + b + d + e + 2) >> 2;
        }
      }
    }
    levels.push(nxt); cur = nxt; n = hn;
  }
  const total = levels.reduce((s, l) => s + l.length, 0);
  const data = new Uint8Array(total);
  let off = 0;
  for (const l of levels) { data.set(l, off); off += l.length; }
  return upload(device, data, N, 'rgba8unorm', levels.length, 'lace');
}

const FOAM_GEN_WGSL = FS_VS + /* wgsl */`
fn gmod(x: f32, y: f32) -> f32 { return x - y * floor(x / y); }
fn h2(p: vec2f, seed: f32) -> f32 {
  return fract(sin(dot(p, vec2f(127.1, 311.7)) + seed * 74.7) * 43758.5453);
}
fn ss(e0: f32, e1: f32, x: f32) -> f32 {
  let t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
// 周期值噪声（双线性插值）
fn vnoise(uv: vec2f, base: f32, seed: f32) -> f32 {
  let p = uv * base;
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  let i0 = vec2f(gmod(i.x, base), gmod(i.y, base));
  let i1 = vec2f(gmod(i.x + 1.0, base), gmod(i.y + 1.0, base));
  let a = h2(vec2f(i0.x, i0.y), seed);
  let b = h2(vec2f(i1.x, i0.y), seed);
  let c = h2(vec2f(i0.x, i1.y), seed);
  let d = h2(vec2f(i1.x, i1.y), seed);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
fn fbm(uv: vec2f, base: f32, oct: f32) -> f32 {
  var v = 0.0; var amp = 0.5; var tot = 0.0; var b = base;
  for (var o = 0.0; o < oct; o = o + 1.0) {
    v += vnoise(uv, b, o) * amp;
    tot += amp; amp *= 0.5; b *= 2.0;
  }
  return v / tot;
}
// 周期 Worley F1（3×3 邻域）
fn worley(uv: vec2f, freq: f32) -> f32 {
  let p = uv * freq;
  let i = floor(p);
  let f = p - i;
  var d = 9.0;
  for (var y = -1.0; y <= 1.0; y = y + 1.0) {
    for (var x = -1.0; x <= 1.0; x = x + 1.0) {
      let g = vec2f(x, y);
      let c = i + g;
      let cw = vec2f(gmod(c.x, freq), gmod(c.y, freq));
      let o = vec2f(h2(cw, 1.0), h2(cw, 2.0));
      let r = g + o - f;
      d = min(d, dot(r, r));
    }
  }
  return sqrt(d);
}
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let uv = in.uv;
  let w1 = (vec2f(fbm(uv, 3.0, 4.0), fbm(uv + 0.43, 3.0, 4.0)) - 0.5) * 0.14;
  let wuv = uv + w1;
  let dens = fbm(wuv, 4.0, 6.0);
  let holeA = ss(0.28, 0.12, worley(wuv, 7.0) + (fbm(uv, 16.0, 3.0) - 0.5) * 0.25);
  let holeB = ss(0.30, 0.16, worley(wuv + 0.17, 19.0) + (fbm(uv, 32.0, 2.0) - 0.5) * 0.3);
  let holeC = ss(0.32, 0.18, worley(wuv + 0.61, 47.0));
  let holes = clamp(holeA * 0.9 + holeB * 0.7 + holeC * 0.45, 0.0, 1.0);
  let bub = ss(0.24, 0.08, worley(uv + 0.33, 140.0)) * 0.8 + ss(0.2, 0.05, worley(uv + 0.71, 260.0)) * 0.5;
  let R = clamp(dens * 1.35 - holes * 0.55 + bub * 0.08, 0.0, 1.0);
  let B = fbm(uv, 2.0, 3.0);
  let A = fbm(uv + w1 * 2.0, 12.0, 4.0);
  return vec4f(R, clamp(bub, 0.0, 1.0), B, A);
}`;

export function makeFoamPattern(device) {
  const N = 1024;
  const levels = Math.floor(Math.log2(N)) + 1;
  const tex = device.createTexture({
    label: 'foam-pattern', size: [N, N, 1], format: 'rgba16float', mipLevelCount: levels,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const module = device.createShaderModule({ code: FOAM_GEN_WGSL });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
  });
  const enc = device.createCommandEncoder();
  const pass = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView({ baseMipLevel: 0, mipLevelCount: 1 }), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
  pass.setPipeline(pipeline);
  pass.draw(3);
  pass.end();
  // WebGPU 没有 generateMipmap：逐级降采样补齐 mip 链
  downsampleChain(device, enc, tex, levels, sampler(device, { label: 'foam-mip' }));
  device.queue.submit([enc.finish()]);
  return tex;
}

export function makeDirectionMap(device) {
  const N = CFG.dirMapSize;
  const f = buildDirectionMap(N, CFG.dirMapExtent, CFG.regionCenter[0], CFG.regionCenter[1]);
  // 八方向搜索的结果做几遍盒式模糊，避免方向贴图出现 45° 的硬折线
  const tmp = new Float32Array(f.length);
  const R = 6;
  for (let pass = 0; pass < 3; pass++) {
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        let sx = 0, sy = 0, sz = 0, sw = 0, n = 0;
        for (let k = -R; k <= R; k += 2) {
          const ii = Math.min(N - 1, Math.max(0, i + k));
          const o = (j * N + ii) * 4;
          sx += f[o]; sy += f[o + 1]; sz += f[o + 2]; sw += f[o + 3]; n++;
        }
        const o = (j * N + i) * 4;
        tmp[o] = sx / n; tmp[o + 1] = sy / n; tmp[o + 2] = sz / n; tmp[o + 3] = sw / n;
      }
    }
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        let sx = 0, sy = 0, sz = 0, sw = 0, n = 0;
        for (let k = -R; k <= R; k += 2) {
          const jj = Math.min(N - 1, Math.max(0, j + k));
          const o = (jj * N + i) * 4;
          sx += tmp[o]; sy += tmp[o + 1]; sz += tmp[o + 2]; sw += tmp[o + 3]; n++;
        }
        const o = (j * N + i) * 4;
        f[o] = sx / n; f[o + 1] = sy / n; f[o + 2] = sz / n; f[o + 3] = sw / n;
      }
    }
  }
  const data = new Uint16Array(N * N * 4);
  const cell = CFG.dirMapExtent / N;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const o = (j * N + i) * 4;
      const i0 = Math.max(0, i - 1), i1 = Math.min(N - 1, i + 1);
      const j0 = Math.max(0, j - 1), j1 = Math.min(N - 1, j + 1);
      const gx = (f[(j * N + i1) * 4 + 3] - f[(j * N + i0) * 4 + 3]) / ((i1 - i0) * cell);
      const gz = (f[(j1 * N + i) * 4 + 3] - f[(j0 * N + i) * 4 + 3]) / ((j1 - j0) * cell);
      const gl = Math.hypot(gx, gz);
      let x = f[o], y = f[o + 1];
      const l0 = Math.hypot(x, y) || 1;
      x /= l0; y /= l0;
      // 距离场的梯度方向与等距线垂直，浪向取其反方向
      const w = clamp((gl - 0.2) / 0.4, 0, 1);
      if (w > 0) {
        x = x * (1 - w) + (-gx / gl) * w; y = y * (1 - w) + (-gz / gl) * w;
        const l = Math.hypot(x, y) || 1;
        x /= l; y /= l;
      }
      data[o] = toHalf(x); data[o + 1] = toHalf(y);
      data[o + 2] = toHalf(f[o + 2]); data[o + 3] = toHalf(f[o + 3]);
    }
  }
  return upload(device, data, N, 'rgba16float', 1, 'dir-map');
}

/* ---------- 外部 PBR 贴图（CC0，来自 public/textures/）：沙 / 草 / 岩 / 木 / 树皮 / 金属 / 石 ----------
 * 三张 2D 数组贴图（diff sRGB、OpenGL 法线、ARM= AO/粗糙度/金属度），每层 1024² + 完整 mip 链。
 * 加载失败（离线等）时退回 1×1 中性贴图，着色器里的程序化配色仍然生效。 */
export const SURF_SIZE = 1024;
export const SURF_LAYERS = [
  { key: 'sand', diff: 'coast_sand_01_diff_2k.jpg', nor: 'coast_sand_01_nor_gl_2k.jpg', arm: 'coast_sand_01_arm_2k.jpg' },
  { key: 'grass', diff: 'leafy_grass_diff_2k.jpg', nor: 'leafy_grass_nor_gl_1k.jpg', arm: 'leafy_grass_arm_1k.jpg' },
  { key: 'rock', diff: 'coast_sand_rocks_02_diff_2k.jpg', nor: 'coast_sand_rocks_02_nor_gl_2k.jpg', arm: 'coast_sand_rocks_02_arm_2k.jpg' },
  { key: 'wood', diff: 'wooden_floor_02_diff_2k.jpg', nor: 'wooden_floor_02_nor_gl_2k.jpg', arm: 'wooden_floor_02_arm_2k.jpg' },
  { key: 'bark', diff: 'bark_brown_02_diff_1k.jpg', nor: 'bark_brown_02_nor_gl_1k.jpg', arm: 'bark_brown_02_arm_1k.jpg' },
  { key: 'metal', diff: 'metal_plate_02_diff_2k.jpg', nor: 'metal_plate_02_nor_gl_2k.jpg', arm: 'metal_plate_02_arm_2k.jpg' },
  { key: 'stone', diff: 'stone_tiles_03_diff_2k.jpg', nor: 'stone_tiles_03_nor_gl_2k.jpg', arm: 'stone_tiles_03_arm_2k.jpg' },
];
export const SURF_N = SURF_LAYERS.length;

function surfaceFallback(device) {
  const T = GPUTextureUsage;
  const mk = (label, format, px) => {
    const tex = device.createTexture({ label, size: [1, 1, SURF_N], format, usage: T.TEXTURE_BINDING | T.COPY_DST });
    const data = new Uint8Array(4 * SURF_N);
    for (let i = 0; i < SURF_N; i++) data.set(px, i * 4);
    device.queue.writeTexture({ texture: tex }, data, { bytesPerRow: 4, rowsPerImage: 1 }, [1, 1, SURF_N]);
    return tex.createView({ dimension: '2d-array' });
  };
  return {
    diffView: mk('surf-diff-fallback', 'rgba8unorm-srgb', [255, 255, 255, 255]),
    normView: mk('surf-norm-fallback', 'rgba8unorm', [128, 128, 255, 255]),
    armView: mk('surf-arm-fallback', 'rgba8unorm', [255, 210, 0, 255]),
    loaded: false,
  };
}

async function fetchBitmap(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  const opt = { colorSpaceConversion: 'none', premultiplyAlpha: 'none', resizeWidth: SURF_SIZE, resizeHeight: SURF_SIZE, resizeQuality: 'high' };
  return createImageBitmap(blob, opt);
}

function bitmapPixels(bitmap) {
  const c = document.createElement('canvas');
  c.width = SURF_SIZE; c.height = SURF_SIZE;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0, SURF_SIZE, SURF_SIZE);
  const d = ctx.getImageData(0, 0, SURF_SIZE, SURF_SIZE).data;
  bitmap.close?.();
  return d;
}

export async function loadSurfaceTextures(device) {
  try {
    const base = `${import.meta.env.BASE_URL ?? '/'}textures/`;
    const T = GPUTextureUsage;
    const levels = Math.floor(Math.log2(SURF_SIZE)) + 1;
    const mkTex = (label, format) => device.createTexture({
      label, size: [SURF_SIZE, SURF_SIZE, SURF_N], format, mipLevelCount: levels,
      usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT | T.COPY_DST,
    });
    const diffTex = mkTex('surf-diff', 'rgba8unorm-srgb');
    const normTex = mkTex('surf-norm', 'rgba8unorm');
    const armTex = mkTex('surf-arm', 'rgba8unorm');
    const texFor = { diff: diffTex, nor: normTex, arm: armTex };
    // 限并发，避免一次性把 21 张 2k 图全部解码进内存
    const jobs = [];
    for (let i = 0; i < SURF_LAYERS.length; i++) {
      for (const kind of ['diff', 'nor', 'arm']) jobs.push({ i, kind, url: base + SURF_LAYERS[i][kind] });
    }
    let cursor = 0;
    const worker = async () => {
      while (cursor < jobs.length) {
        const j = jobs[cursor++];
        const bmp = await fetchBitmap(j.url);
        const px = bitmapPixels(bmp);
        device.queue.writeTexture(
          { texture: texFor[j.kind], mipLevel: 0, origin: { x: 0, y: 0, z: j.i } },
          px, { bytesPerRow: SURF_SIZE * 4, rowsPerImage: SURF_SIZE }, [SURF_SIZE, SURF_SIZE, 1],
        );
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    const enc = device.createCommandEncoder();
    const lin = sampler(device, { label: 'surf-mip' });
    for (const t of [diffTex, normTex, armTex]) downsampleChain(device, enc, t, levels, lin, SURF_N);
    device.queue.submit([enc.finish()]);
    return {
      diffView: diffTex.createView({ dimension: '2d-array' }),
      normView: normTex.createView({ dimension: '2d-array' }),
      armView: armTex.createView({ dimension: '2d-array' }),
      loaded: true,
    };
  } catch (err) {
    console.warn('[sea] 外部贴图加载失败，使用中性贴图回退：', err?.message || err);
    return surfaceFallback(device);
  }
}

export function makeSamplers(device) {
  return {
    lin: sampler(device, { label: 'lin' }),
    clamp: sampler(device, { repeat: false, label: 'clamp' }),
    aniso: sampler(device, { aniso: 4, label: 'aniso' }),
    nearest: sampler(device, { linear: false, mip: false, label: 'nearest' }),
    shadow: sampler(device, { repeat: false, mip: false, compare: 'less-equal', label: 'shadow' }),
  };
}
