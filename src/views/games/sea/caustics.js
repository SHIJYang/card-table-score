/* 焦散：把太阳光当作光子，在最细的 FFT 级联上取波面斜率，按斯涅尔折射落到焦平面上溅射成图 */
import { CFG } from './config.js';
import { FS_VS, fsPipeline } from './gpu.js';
import { G0_DECL, COMMON_WGSL } from './wgsl.js';
import { OCEAN_SAMPLE_WGSL } from './ocean.js';

const f = (v) => Number(v).toFixed(6);
/* 焦散贴图覆盖范围 = FFT 补丁边长 ×（1 + 2×margin）：溅射落点 q/ext，采样必须用同一个 ext */
const EXT = CFG.causticLayers.map((l) => CFG.sizes[l.cascade] * (1 + 2 * CFG.causticMargin));
const D = CFG.causticLayers.flatMap((l) => l.depths);

export const CAUSTIC_SAMPLE_WGSL = /* wgsl */`
const CAUSTIC_EXT: vec2f = vec2f(${EXT.map(f).join(', ')});
const CAUSTIC_D: vec4f = vec4f(${D.map(f).join(', ')});
/* 焦散贴图按 FFT 补丁尺寸平铺（溅射时落点对补丁取模，所以贴图本身无缝） */
fn causticAt(xz: vec2f, depth: f32, footprint: f32, foam: f32) -> f32 {
  let a = textureSampleLevel(caustic0, linSamp, fract(xz / CAUSTIC_EXT.x), log2(max(footprint * ${CFG.causticLayers[0].res}.0 / CAUSTIC_EXT.x, 1.0)));
  let b = textureSampleLevel(caustic1, linSamp, fract(xz / CAUSTIC_EXT.y), log2(max(footprint * ${CFG.causticLayers[1].res}.0 / CAUSTIC_EXT.y, 1.0)));
  let k0 = clamp((depth - CAUSTIC_D.x) / (CAUSTIC_D.y - CAUSTIC_D.x), 0.0, 1.0);
  let k1 = clamp((depth - CAUSTIC_D.z) / (CAUSTIC_D.w - CAUSTIC_D.z), 0.0, 1.0);
  var c = mix(mix(a.r, a.g, k0), mix(b.b, b.a, k1), smoothstep(0.15, 0.6, footprint));
  c = mix(c, 1.0, smoothstep(CAUSTIC_D.w, CAUSTIC_D.w * 1.6, depth));
  // 焦散亮线只有 0.2–0.5 m 宽，纹素足迹超过它就分辨不出来，退回平均值 1（否则粗 mip 会放大成方块）
  c = mix(c, 1.0, smoothstep(0.3, 1.1, footprint));
  return mix(1.0, c, F.extra.w * (1.0 - foam));
}
`;

const SPLAT_WGSL = G0_DECL + COMMON_WGSL + OCEAN_SAMPLE_WGSL + /* wgsl */`
struct P {
  res: f32, grid: f32, plane: f32, cascade: f32,
  depth: f32, margin: f32, level: f32, scale: f32,
};
@group(0) @binding(10) var<uniform> P0: P;
@group(0) @binding(11) var derivTex: texture_2d_array<f32>;
struct VOut { @builtin(position) pos: vec4f, @location(0) w: f32 };
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  var o: VOut;
  let g = u32(P0.grid);
  let cell = vec2f(f32(ii % g), f32(ii / g)) + 0.5;
  let S = OCEAN_SIZES[i32(P0.cascade)];
  let ext = S * (1.0 + 2.0 * P0.margin);
  let p = cell / P0.grid * S;
  let d = textureSampleLevel(derivTex, linSamp, p / S, i32(P0.cascade), P0.level).xyzw;
  let N = normalize(vec3f(-d.x / max(d.z + 1.0, 0.2), 1.0, -d.y / max(d.w + 1.0, 0.2)));
  let T = refract(-F.sunDir.xyz, N, 1.0 / IOR);
  let q = p + T.xz / max(-T.y, 0.1) * P0.depth;
  let tx = q / ext * P0.res;
  let base = floor(tx - 0.5);
  let fr = tx - 0.5 - base;
  let ox = f32(vi & 1u);
  let oy = f32((vi >> 1u) & 1u);
  // 每个光子落成 4 个点（四个纹素中心），权重是双线性系数；用点图元避免四边形只盖住纹素中心而丢能量。
  // 落点对贴图尺寸取模，焦散贴图就能无缝平铺（不再留空白边距）。
  o.w = mix(1.0 - fr.x, fr.x, ox) * mix(1.0 - fr.y, fr.y, oy) * P0.scale;
  let tc = base + vec2f(ox, oy) + 0.5;
  let tw = tc - P0.res * floor(tc / P0.res);
  o.pos = vec4f(tw.x / P0.res * 2.0 - 1.0, 1.0 - tw.y / P0.res * 2.0, 0.0, 1.0);
  return o;
}
@fragment fn fs(in: VOut) -> @location(0) vec4f { return vec4f(in.w); }
`;

const DOWN_WGSL = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@fragment fn fs(in: FSOut) -> @location(0) vec4f { return textureSampleLevel(src, samp, in.uv, 0.0); }
`;

/* 逐级降采样生成 mip 链（WebGPU 没有 generateMipmap）；layers > 1 时逐层生成 2D 数组贴图的 mip */
export function downsampleChain(device, encoder, tex, levels, sampler, layers = 1) {
  if (!downsampleChain.cache) downsampleChain.cache = new Map();
  const fmt = tex.format;
  let p = downsampleChain.cache.get(fmt);
  if (!p) {
    p = fsPipeline(device, { code: DOWN_WGSL, format: fmt });
    downsampleChain.cache.set(fmt, p);
  }
  const vopt = (l, layer) => layers > 1
    ? { dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: l, mipLevelCount: 1 }
    : { baseMipLevel: l, mipLevelCount: 1 };
  for (let l = 1; l < levels; l++) {
    for (let layer = 0; layer < layers; layer++) {
      const src = tex.createView(vopt(l - 1, layer));
      const dst = tex.createView(vopt(l, layer));
      const bg = device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: src }, { binding: 1, resource: sampler }] });
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: dst, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
      pass.setPipeline(p);
      pass.setBindGroup(0, bg);
      pass.draw(3);
      pass.end();
    }
  }
}

export class Caustics {
  constructor(device) {
    this.device = device;
    const module = device.createShaderModule({ label: 'caustic-splat', code: SPLAT_WGSL });
    this.layout = device.createBindGroupLayout({
      label: 'caustic-splat',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, sampler: { type: 'filtering' } },
        { binding: 10, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 11, visibility: GPUShaderStage.VERTEX, texture: { sampleType: 'float', viewDimension: '2d-array' } },
      ],
    });
    const masks = [0x1, 0x2, 0x4, 0x8];
    this.pipelines = masks.map((m) => device.createRenderPipeline({
      label: 'caustic-splat',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float', writeMask: m, blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } } }] },
      primitive: { topology: 'point-list' },
    }));
    this.ubos = [0, 1, 2, 3].map(() => device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    const u = new Float32Array(8);
    let k = 0;
    for (let i = 0; i < CFG.causticLayers.length; i++) {
      const L = CFG.causticLayers[i];
      for (let pl = 0; pl < 2; pl++) {
        u[0] = L.res; u[1] = L.grid; u[2] = k; u[3] = L.cascade;
        u[4] = L.depths[pl]; u[5] = CFG.causticMargin; u[6] = L.slopeLevel; u[7] = (L.res / L.grid) ** 2 / (1 + 2 * CFG.causticMargin) ** 2;
        device.queue.writeBuffer(this.ubos[k], 0, u);
        k++;
      }
    }
    this.layers = CFG.causticLayers.map((l, i) => {
      const levels = Math.floor(Math.log2(l.res)) + 1;
      const tex = device.createTexture({
        label: `caustic${i}`, size: [l.res, l.res], format: 'rgba16float', mipLevelCount: levels,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      return { ...l, tex, view: tex.createView(), levels };
    });
    this.bindGroups = null;
  }

  setInputs(frameUBO, linSampler, derivView) {
    this.bindGroups = this.ubos.map((ubo) => this.device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: frameUBO } },
        { binding: 1, resource: linSampler },
        { binding: 10, resource: { buffer: ubo } },
        { binding: 11, resource: derivView },
      ],
    }));
  }

  render(encoder, sampler) {
    let k = 0;
    for (let i = 0; i < this.layers.length; i++) {
      const L = this.layers[i];
      const view = L.tex.createView({ baseMipLevel: 0, mipLevelCount: 1 });
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
      for (let pl = 0; pl < 2; pl++) {
        pass.setPipeline(this.pipelines[k]);
        pass.setBindGroup(0, this.bindGroups[k]);
        pass.draw(4, L.grid * L.grid);
        k++;
      }
      pass.end();
      downsampleChain(this.device, encoder, L.tex, L.levels, sampler);
    }
  }
}
