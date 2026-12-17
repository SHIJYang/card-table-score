/* WebGPU 小工具：矩阵（列主序 Float32Array）、纹理、管线、全屏三角形 */

export const mat4 = {
  create() { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; },
  identity(o) { o.fill(0); o[0] = o[5] = o[10] = o[15] = 1; return o; },
  copy(o, a) { o.set(a); return o; },
  /* o = a * b */
  mul(o, a, b) {
    const r = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let row = 0; row < 4; row++) {
        r[c * 4 + row] = a[row] * b[c * 4] + a[4 + row] * b[c * 4 + 1] + a[8 + row] * b[c * 4 + 2] + a[12 + row] * b[c * 4 + 3];
      }
    }
    o.set(r); return o;
  },
  /* 反向 Z 透视：近平面深度 1，远平面深度 0，深度比较用 greater */
  perspectiveRevZ(o, fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    o.fill(0);
    o[0] = f / aspect;
    o[5] = f;
    o[10] = near / (far - near);
    o[11] = -1;
    o[14] = (near * far) / (far - near);
    return o;
  },
  /* 标准 0..1 深度正交（阴影图用） */
  ortho(o, l, r, b, t, n, f) {
    o.fill(0);
    o[0] = 2 / (r - l);
    o[5] = 2 / (t - b);
    o[10] = 1 / (n - f);
    o[12] = -(r + l) / (r - l);
    o[13] = -(t + b) / (t - b);
    o[14] = n / (n - f);
    o[15] = 1;
    return o;
  },
  lookAt(o, eye, target, up) {
    let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
    let l = Math.hypot(zx, zy, zz) || 1; zx /= l; zy /= l; zz /= l;
    let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
    l = Math.hypot(xx, xy, xz) || 1; xx /= l; xy /= l; xz /= l;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    o[0] = xx; o[1] = yx; o[2] = zx; o[3] = 0;
    o[4] = xy; o[5] = yy; o[6] = zy; o[7] = 0;
    o[8] = xz; o[9] = yz; o[10] = zz; o[11] = 0;
    o[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
    o[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
    o[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
    o[15] = 1;
    return o;
  },
  invert(o, m) {
    const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3], a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
    const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11], a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
    const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    det = det ? 1 / det : 0;
    o[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
    o[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
    o[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
    o[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
    o[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
    o[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
    o[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
    o[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
    o[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
    o[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
    o[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
    o[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
    o[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
    o[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
    o[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
    o[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
    return o;
  },
};

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

/* 整数哈希：JS 与 WGSL 结果逐位一致（地形噪声必须两边一致） */
export function hashI(x, y) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967295;
}
export function noise2(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hashI(xi, yi), b = hashI(xi + 1, yi), c = hashI(xi, yi + 1), d = hashI(xi + 1, yi + 1);
  return lerp(lerp(a, b, u), lerp(c, d, u), v);
}

/* ---------------- 设备 ---------------- */

export async function initGPU(canvas) {
  if (!navigator.gpu) return { error: 'WebGPU 不可用：navigator.gpu 不存在' };
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return { error: 'WebGPU 不可用：没有可用的图形适配器' };
  const features = [];
  for (const f of ['float32-filterable', 'bgra8unorm-storage', 'rg11b10ufloat-renderable']) {
    if (adapter.features.has(f)) features.push(f);
  }
  // 着色器用到的绑定数超过 WebGPU 默认上限（片元 16 张采样纹理、计算 4 张存储纹理等），按适配器实际上限申请
  const requiredLimits = {};
  for (const k of ['maxSampledTexturesPerShaderStage', 'maxSamplersPerShaderStage', 'maxStorageBuffersPerShaderStage', 'maxStorageTexturesPerShaderStage', 'maxInterStageShaderVariables', 'maxColorAttachments', 'maxUniformBufferBindingSize', 'maxComputeWorkgroupStorageSize', 'maxComputeInvocationsPerWorkgroup']) {
    if (typeof adapter.limits[k] === 'number') requiredLimits[k] = adapter.limits[k];
  }
  const device = await adapter.requestDevice({ requiredFeatures: features, requiredLimits });
  const context = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  return { device, context, format, adapter };
}

export function tex(device, { size, format, usage, layers = 1, mips = 1, dimension = '2d', label }) {
  const [w, h] = Array.isArray(size) ? size : [size, size];
  const t = device.createTexture({
    label,
    size: [w, h, layers],
    dimension,
    format,
    mipLevelCount: mips,
    usage: usage ?? (GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT),
  });
  return t;
}

/* 全屏三角形顶点着色器（所有全屏通道共用） */
export const FS_VS = /* wgsl */`
struct FSOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> FSOut {
  var o: FSOut;
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}`;

export function fsPipeline(device, { code, entry = 'fs', format, blend, targets, layout = 'auto', constants }) {
  const module = device.createShaderModule({ code: FS_VS + '\n' + code });
  const tgs = targets ?? [{ format, blend }];
  return device.createRenderPipeline({
    layout,
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: entry, targets: tgs, constants },
    primitive: { topology: 'triangle-list' },
  });
}

export function computePipeline(device, { code, entry = 'main', layout = 'auto', constants }) {
  const module = device.createShaderModule({ code });
  return device.createComputePipeline({ layout, compute: { module, entryPoint: entry, constants } });
}

export function bindGroup(device, pipeline, entries, group = 0) {
  return device.createBindGroup({
    layout: pipeline.getBindGroupLayout(group),
    entries: entries.map((r, i) => ({ binding: i, resource: r })),
  });
}

/* 把全屏通道画进一张纹理视图 */
export function drawFS(encoder, pipeline, view, bindGroups = [], { load = 'clear', store = 'store', clear = [0, 0, 0, 0] } = {}) {
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view, loadOp: load, storeOp: store, clearValue: { r: clear[0], g: clear[1], b: clear[2], a: clear[3] } }],
  });
  pass.setPipeline(pipeline);
  bindGroups.forEach((bg, i) => pass.setBindGroup(i, bg));
  pass.draw(3);
  pass.end();
}

export function sampler(device, { repeat = true, linear = true, mip = true, compare = null, aniso = 1, label } = {}) {
  return device.createSampler({
    label,
    addressModeU: repeat ? 'repeat' : 'clamp-to-edge',
    addressModeV: repeat ? 'repeat' : 'clamp-to-edge',
    magFilter: linear ? 'linear' : 'nearest',
    minFilter: linear ? 'linear' : 'nearest',
    mipmapFilter: mip ? 'linear' : 'nearest',
    maxAnisotropy: aniso,
    compare: compare ?? undefined,
  });
}

export function buffer(device, { size, usage, label, data }) {
  const b = device.createBuffer({ label, size: Math.ceil(size / 4) * 4, usage, mappedAtCreation: !!data });
  if (data) {
    const dst = data instanceof Uint8Array ? new Uint8Array(b.getMappedRange()) : new Float32Array(b.getMappedRange());
    dst.set(data);
    b.unmap();
  }
  return b;
}
