/* 水下光照烘焙：从海底往上看，找到水面，算出到水面的距离、折射后的太阳余弦、焦散倍率。
 * 两张图：近处 128 m（0.25 m/纹素）、远处 1024 m（2 m/纹素），都以相机为中心。 */
import { CFG } from './config.js';
import { FS_VS } from './gpu.js';
import { G0_DECL, COMMON_WGSL } from './wgsl.js';
import { TERRAIN_WGSL } from './terrain.js';
import { SHORE_WGSL } from './shore-wgsl.js';
import { OCEAN_SAMPLE_WGSL } from './ocean.js';
import { CAUSTIC_SAMPLE_WGSL } from './caustics.js';

const f = (v) => Number(v).toFixed(6);

export const UW_SAMPLE_WGSL = /* wgsl */`
const WATER_SIGT: vec3f = vec3f(${CFG.absorption.map((v, i) => f(v + CFG.scattering[i])).join(', ')});
const UW_EXT: vec2f = vec2f(${CFG.uwExtents.map(f).join(', ')});
struct UW { dist: f32, mu: f32, caustic: f32, surfY: f32 };
/* 近图（128 m，0.25 m/纹素）在内圈生效，外圈退回远图（1024 m，2 m/纹素），再往外用解析估计。
 * 两张图都以相机为中心，所以近图边界上做一小段过渡，避免焦散强度出现接缝。 */
fn sampleUW(xz: vec2f) -> UW {
  var o: UW;
  let uvN = (xz - F.camPos.xz) / UW_EXT.x + 0.5;
  let uvF = (xz - F.camPos.xz) / UW_EXT.y + 0.5;
  let eN = min(min(uvN.x, 1.0 - uvN.x), min(uvN.y, 1.0 - uvN.y));
  let eF = min(min(uvF.x, 1.0 - uvF.x), min(uvF.y, 1.0 - uvF.y));
  var dn = max(F.extra2.x - terrainHeight(xz), 0.0);
  var mu = 0.75;
  var ca = 1.0;
  var sy = 0.0;
  if (eF > 0.01) {
    let b = textureSampleLevel(uwB2, linSamp, uvF, 0.0);
    let a = textureSampleLevel(uwA2, linSamp, uvF, 0.0);
    dn = b.x; mu = b.y; ca = b.z; sy = a.x;
  }
  if (eN > 0.02) {
    let b = textureSampleLevel(uwB, linSamp, uvN, 0.0);
    let a = textureSampleLevel(uwA, linSamp, uvN, 0.0);
    let k = smoothstep(0.02, 0.07, eN);
    dn = mix(dn, b.x, k); mu = mix(mu, b.y, k); ca = mix(ca, b.z, k); sy = mix(sy, a.x, k);
  }
  o.dist = dn; o.mu = mu; o.caustic = ca; o.surfY = sy;
  return o;
}
`;

const BAKE_WGSL = G0_DECL + COMMON_WGSL + TERRAIN_WGSL + OCEAN_SAMPLE_WGSL + SHORE_WGSL + CAUSTIC_SAMPLE_WGSL + /* wgsl */`
struct BU { extent: f32, pad: vec3f };
@group(0) @binding(10) var<uniform> B0: BU;
@group(0) @binding(11) var derivTexB: texture_2d_array<f32>;
@group(1) @binding(0) var caustic0: texture_2d<f32>;
@group(1) @binding(1) var caustic1: texture_2d<f32>;
struct BOut { @location(0) a: vec4f, @location(1) b: vec4f };
@fragment fn fs(in: FSOut) -> BOut {
  var o: BOut;
  let xz = F.camPos.xz + (in.uv - 0.5) * B0.extent;
  let seaLevel = F.extra2.x;
  let ground = terrainHeight(xz);
  let depth = seaLevel - ground;
  var dy = 0.0;
  var d = vec4f(0.0);
  for (var c = 0; c < 4; c = c + 1) {
    let att = oceanAtt(c, depth);
    let uv = xz / OCEAN_SIZES[c];
    dy += textureSampleLevel(dispTex, linSamp, uv, c, 2.0).y * att;
    d += textureSampleLevel(derivTexB, linSamp, uv, c, 2.0).xyzw * att;
  }
  var foam = 0.0;
  if (depth < 26.0 && depth > -2.0) {
    let sw = shoreWave(xz, depth);
    dy += sw.y;
    foam = sw.foam;
  }
  let surfY = seaLevel + dy;
  let dist = max(surfY - ground, 0.0);
  let N = normalize(vec3f(-d.x / max(d.z + 1.0, 0.2), 1.0, -d.y / max(d.w + 1.0, 0.2)));
  let Ls = refract(-normalize(F.sunDir.xyz), N, 1.0 / IOR);
  let mu = max(-Ls.y, 0.15);
  let footprint = B0.extent / ${CFG.uwN}.0 * 2.0;
  let caust = causticAt(xz, dist, footprint, foam);
  o.a = vec4f(dy, d.x, d.y, foam);
  o.b = vec4f(dist, mu, caust, seaLevel);
  return o;
}
`;

export class Underwater {
  constructor(device) {
    this.device = device;
    const N = CFG.uwN;
    this.maps = CFG.uwExtents.map((extent, i) => {
      const mk = (label) => {
        const tex = device.createTexture({ label, size: [N, N], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
        return { tex, view: tex.createView() };
      };
      const ubo = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(ubo, 0, new Float32Array([extent, 0, 0, 0]));
      return { extent, a: mk(`uwA${i}`), b: mk(`uwB${i}`), ubo };
    });
    // 近处的 A/B 就是 G3 绑定的那两张；远处的两张另外绑到 binding 4/5
    this.viewA = this.maps[0].a.view;
    this.viewB = this.maps[0].b.view;
    this.viewA2 = this.maps[1].a.view;
    this.viewB2 = this.maps[1].b.view;
    this.l0 = device.createBindGroupLayout({
      label: 'uw-bake-0',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 10, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 11, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
      ],
    });
    this.l1 = device.createBindGroupLayout({
      label: 'uw-bake-1',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    const module = device.createShaderModule({ label: 'uw-bake', code: FS_VS + BAKE_WGSL });
    this.pipeline = device.createRenderPipeline({
      label: 'uw-bake',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.l0, this.l1] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float' }, { format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });
    this.bg0 = null;
    this.bg1 = null;
  }

  setInputs(frameUBO, linSampler, dispView, derivView, dirView, causticViews) {
    this.bg0 = this.maps.map((m) => this.device.createBindGroup({
      layout: this.l0,
      entries: [
        { binding: 0, resource: { buffer: frameUBO } },
        { binding: 1, resource: linSampler },
        { binding: 4, resource: dispView },
        { binding: 5, resource: dirView },
        { binding: 10, resource: { buffer: m.ubo } },
        { binding: 11, resource: derivView },
      ],
    }));
    this.bg1 = this.device.createBindGroup({
      layout: this.l1,
      entries: [{ binding: 0, resource: causticViews[0] }, { binding: 1, resource: causticViews[1] }],
    });
  }

  bake(encoder, which = [0, 1]) {
    for (const i of which) {
      const m = this.maps[i];
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: m.a.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
          { view: m.b.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
        ],
      });
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, this.bg0[i]);
      pass.setBindGroup(1, this.bg1);
      pass.draw(3);
      pass.end();
    }
  }
}
