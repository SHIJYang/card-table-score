/* 后期：TAA 累积、Bloom（5 级）、水下雾与水线合成、曝光 / ACES / 调色 / 输出 */
import { CFG } from './config.js';
import { FS_VS, fsPipeline } from './gpu.js';
import { G0_DECL, G1_DECL, COMMON_WGSL } from './wgsl.js';
import { SKY_WGSL } from './atmosphere.js';

const TAA_WGSL = /* wgsl */`
@group(0) @binding(0) var cur: texture_2d<f32>;
@group(0) @binding(1) var hist: texture_2d<f32>;
@group(0) @binding(2) var vel: texture_2d<f32>;
@group(0) @binding(3) var linSamp: sampler;
@group(0) @binding(4) var nearSamp: sampler;
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let ts = 1.0 / vec2f(textureDimensions(cur));
  let c = textureSampleLevel(cur, linSamp, in.uv, 0.0).rgb;
  let n1 = textureSampleLevel(cur, linSamp, in.uv + vec2f(ts.x, 0.0), 0.0).rgb;
  let n2 = textureSampleLevel(cur, linSamp, in.uv - vec2f(ts.x, 0.0), 0.0).rgb;
  let n3 = textureSampleLevel(cur, linSamp, in.uv + vec2f(0.0, ts.y), 0.0).rgb;
  let n4 = textureSampleLevel(cur, linSamp, in.uv - vec2f(0.0, ts.y), 0.0).rgb;
  let mn = min(c, min(min(n1, n2), min(n3, n4)));
  let mx = max(c, max(max(n1, n2), max(n3, n4)));
  let v = textureSampleLevel(vel, nearSamp, in.uv, 0.0).xy;
  let huv = in.uv - v;
  var h = textureSampleLevel(hist, linSamp, huv, 0.0).rgb;
  h = clamp(h, mn, mx);
  let inside = all(huv > vec2f(0.0)) && all(huv < vec2f(1.0));
  return vec4f(select(c, mix(h, c, 0.1), inside), 1.0);
}
`;

const PREFILTER_WGSL = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var linSamp: sampler;
fn pre(c: vec3f) -> vec3f {
  let l = max(c.r, max(c.g, c.b));
  let k = max(l - ${CFG.bloomThreshold.toFixed(3)}, 0.0);
  return c * (k / max(l, 1e-4));
}
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let ts = 1.0 / vec2f(textureDimensions(src));
  var s = pre(textureSampleLevel(src, linSamp, in.uv, 0.0).rgb) * 4.0;
  s += pre(textureSampleLevel(src, linSamp, in.uv + ts * vec2f(1.0, 1.0), 0.0).rgb);
  s += pre(textureSampleLevel(src, linSamp, in.uv + ts * vec2f(-1.0, 1.0), 0.0).rgb);
  s += pre(textureSampleLevel(src, linSamp, in.uv + ts * vec2f(1.0, -1.0), 0.0).rgb);
  s += pre(textureSampleLevel(src, linSamp, in.uv + ts * vec2f(-1.0, -1.0), 0.0).rgb);
  return vec4f(min(s / 8.0, vec3f(60.0)), 1.0);
}
`;

const DOWN_WGSL = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var linSamp: sampler;
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let ts = 1.0 / vec2f(textureDimensions(src));
  var s = textureSampleLevel(src, linSamp, in.uv, 0.0).rgb * 4.0;
  s += textureSampleLevel(src, linSamp, in.uv + ts * vec2f(1.0, 1.0), 0.0).rgb;
  s += textureSampleLevel(src, linSamp, in.uv + ts * vec2f(-1.0, 1.0), 0.0).rgb;
  s += textureSampleLevel(src, linSamp, in.uv + ts * vec2f(1.0, -1.0), 0.0).rgb;
  s += textureSampleLevel(src, linSamp, in.uv + ts * vec2f(-1.0, -1.0), 0.0).rgb;
  return vec4f(s / 8.0, 1.0);
}
`;

const UP_WGSL = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var linSamp: sampler;
@group(0) @binding(2) var cur: texture_2d<f32>;
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let ts = 1.0 / vec2f(textureDimensions(src));
  var s = textureSampleLevel(src, linSamp, in.uv, 0.0).rgb * 4.0;
  s += (textureSampleLevel(src, linSamp, in.uv + ts * vec2f(1.0, 0.0), 0.0).rgb + textureSampleLevel(src, linSamp, in.uv - ts * vec2f(1.0, 0.0), 0.0).rgb
      + textureSampleLevel(src, linSamp, in.uv + ts * vec2f(0.0, 1.0), 0.0).rgb + textureSampleLevel(src, linSamp, in.uv - ts * vec2f(0.0, 1.0), 0.0).rgb) * 2.0;
  s += textureSampleLevel(src, linSamp, in.uv + ts, 0.0).rgb + textureSampleLevel(src, linSamp, in.uv - ts, 0.0).rgb
     + textureSampleLevel(src, linSamp, in.uv + ts * vec2f(1.0, -1.0), 0.0).rgb + textureSampleLevel(src, linSamp, in.uv + ts * vec2f(-1.0, 1.0), 0.0).rgb;
  return vec4f(s / 16.0 + textureSampleLevel(cur, linSamp, in.uv, 0.0).rgb, 1.0);
}
`;

const COPY_WGSL = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var linSamp: sampler;
@fragment fn fs(in: FSOut) -> @location(0) vec4f { return textureSampleLevel(src, linSamp, in.uv, 0.0); }
`;

const FINAL_WGSL = G0_DECL + G1_DECL + COMMON_WGSL + SKY_WGSL + /* wgsl */`
const WATER_SIGT: vec3f = vec3f(${CFG.absorption.map((v, i) => (v + CFG.scattering[i]).toFixed(4)).join(', ')});
@group(2) @binding(0) var taaTex: texture_2d<f32>;
@group(2) @binding(1) var bloomTex: texture_2d<f32>;
@group(2) @binding(2) var depthTex: texture_depth_2d;
@group(2) @binding(3) var finSamp: sampler;
/* ACES：RRT + ODT 拟合（Stephen Hill），输入输出矩阵都是列主序写法 */
fn acesFit(v: vec3f) -> vec3f {
  return (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
}
fn aces(x: vec3f) -> vec3f {
  let inM = mat3x3f(vec3f(0.59719, 0.07600, 0.02840), vec3f(0.35458, 0.90834, 0.13383), vec3f(0.04823, 0.01566, 0.83777));
  let outM = mat3x3f(vec3f(1.60475, -0.10208, -0.00327), vec3f(-0.53108, 1.10813, -0.07276), vec3f(-0.07367, -0.00605, 1.07602));
  return clamp(outM * acesFit(inM * x), vec3f(0.0), vec3f(1.0));
}
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  var color = textureSampleLevel(taaTex, finSamp, in.uv, 0.0).rgb + textureSampleLevel(bloomTex, finSamp, in.uv, 0.0).rgb * 0.045;
  // 水下雾与水线：相机在水下时，沿视线到水面或到场景的距离做吸收与散射
  let ndc = vec2f(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  let wp = F.invViewProj * vec4f(ndc, 0.5, 1.0);
  let dir = normalize(wp.xyz / wp.w - F.camPos.xyz);
  let fwd = -vec3f(F.view[0][2], F.view[1][2], F.view[2][2]);
  let lin = viewDepth(textureLoad(depthTex, vec2i(in.uv * F.screen.xy), 0));
  // 水面上下 24 cm 做渐变（配合引擎注入的 uwBias 实现入水/出水柔和过渡），不再是硬开关
  let uwK = 1.0 - smoothstep(F.extra2.z - 0.12, F.extra2.z + 0.12, F.camPos.y);
  var fogLen = 0.0;
  if (uwK > 0.0) {
    fogLen = uwK * lin / max(dot(dir, fwd), 0.2);
    if (dir.y > 1e-3) { fogLen = min(fogLen, uwK * (F.extra2.z - F.camPos.y) / dir.y); }
  }
  if (fogLen > 0.0) {
    let sigT = WATER_SIGT;
    let trans = exp(-sigT * fogLen);
    let scat = vec3f(${CFG.scattering.map((v) => v.toFixed(4)).join(', ')}) / sigT;
    let light = F.sunColor.rgb * max(F.sunDir.y, 0.0) * 0.22 + skyIrradiance(vec3f(0.0, 1.0, 0.0)) * 1.4;
    color = color * trans + (1.0 - trans) * scat * light;
  }
  // 固定曝光（文档要求不用自动曝光）
  color *= F.sunColor.w;
  color = aces(color);
  // 调色：对比、饱和度、暗角、颗粒
  let l = dot(color, vec3f(0.2126, 0.7152, 0.0722));
  color = mix(vec3f(l), color, 1.08);
  color = (color - 0.5) * 1.06 + 0.5;
  let vig = 1.0 - 0.2 * smoothstep(0.45, 1.0, length(in.uv - 0.5) * 1.35);
  color *= vig;
  // 最后一步精确编码到 sRGB（分段函数，避免 2.2 近似让暗部整体偏亮/发灰）
  let cc = clamp(color, vec3f(0.0), vec3f(1.0));
  color = select(cc * 12.92, 1.055 * pow(cc, vec3f(1.0 / 2.4)) - 0.055, cc > vec3f(0.0031308));
  color += (hash21(in.pos.xy) - 0.5) / 255.0;
  return vec4f(color, 1.0);
}
`;

export class Post {
  constructor(device, layouts, canvasFormat) {
    this.device = device;
    this.pTaa = fsPipeline(device, { code: TAA_WGSL, format: 'rgba16float' });
    this.pPre = fsPipeline(device, { code: PREFILTER_WGSL, format: 'rgba16float' });
    this.pDown = fsPipeline(device, { code: DOWN_WGSL, format: 'rgba16float' });
    this.pCopy = fsPipeline(device, { code: COPY_WGSL, format: 'rgba16float' });
    this.pUp = fsPipeline(device, { code: UP_WGSL, format: 'rgba16float' });
    const mod = device.createShaderModule({ label: 'final', code: FS_VS + FINAL_WGSL });
    this.finalLayout = device.createBindGroupLayout({
      label: 'final',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.pFinal = device.createRenderPipeline({
      label: 'final',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.g0, layouts.g1, this.finalLayout] }),
      vertex: { module: mod, entryPoint: 'vs' },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: canvasFormat }] },
      primitive: { topology: 'triangle-list' },
    });
    this.hist = [];
    this.down = [];
    this.up = [];
    this.cur = 0;
    this.first = true;
  }

  resize(w, h) {
    for (const t of [...this.hist, ...this.down, ...this.up]) t.tex.destroy();
    const mk = (label, ww, hh) => {
      const tex = this.device.createTexture({ label, size: [Math.max(1, ww), Math.max(1, hh)], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      return { tex, view: tex.createView() };
    };
    this.hist = [mk('taa-a', w, h), mk('taa-b', w, h)];
    this.down = [];
    this.up = [];
    let ww = w, hh = h;
    for (let i = 0; i < CFG.bloomLevels; i++) {
      ww = Math.max(1, ww >> 1); hh = Math.max(1, hh >> 1);
      this.down.push(mk(`bloom-d${i}`, ww, hh));
      if (i < CFG.bloomLevels - 1) this.up.push(mk(`bloom-u${i}`, ww, hh));
    }
    this.first = true;
  }

  _pass(encoder, pipeline, view, bg) {
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg);
    pass.draw(3);
    pass.end();
  }

  /* scene: { colorView, velView, depthView }；g0/g1 为主通道的绑定组 */
  render(encoder, scene, canvasView, g0, g1, linSampler, nearSampler) {
    const d = this.device;
    const cur = this.hist[this.cur], hist = this.hist[1 - this.cur];
    const bgTaa = d.createBindGroup({
      layout: this.pTaa.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: scene.colorView }, { binding: 1, resource: hist.view }, { binding: 2, resource: scene.velView },
        { binding: 3, resource: linSampler }, { binding: 4, resource: nearSampler },
      ],
    });
    if (this.first) {
      // 第一帧没有历史：把当前帧直接拷进历史
      const bg = d.createBindGroup({ layout: this.pCopy.getBindGroupLayout(0), entries: [{ binding: 0, resource: scene.colorView }, { binding: 1, resource: linSampler }] });
      this._pass(encoder, this.pCopy, cur.view, bg);
      this.first = false;
    } else {
      this._pass(encoder, this.pTaa, cur.view, bgTaa);
    }
    const two = (p, a, b) => d.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: a }, { binding: 1, resource: linSampler }, ...(b ? [{ binding: 2, resource: b }] : [])] });
    this._pass(encoder, this.pPre, this.down[0].view, two(this.pPre, cur.view));
    for (let i = 1; i < this.down.length; i++) this._pass(encoder, this.pDown, this.down[i].view, two(this.pDown, this.down[i - 1].view));
    let low = this.down[this.down.length - 1].view;
    for (let i = this.up.length - 1; i >= 0; i--) {
      this._pass(encoder, this.pUp, this.up[i].view, two(this.pUp, low, this.down[i].view));
      low = this.up[i].view;
    }
    const bgFinal = d.createBindGroup({
      layout: this.finalLayout,
      entries: [
        { binding: 0, resource: cur.view }, { binding: 1, resource: low }, { binding: 2, resource: scene.depthView }, { binding: 3, resource: linSampler },
      ],
    });
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: canvasView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    pass.setPipeline(this.pFinal);
    pass.setBindGroup(0, g0);
    pass.setBindGroup(1, g1);
    pass.setBindGroup(2, bgFinal);
    pass.draw(3);
    pass.end();
    this.cur = 1 - this.cur;
  }
}
