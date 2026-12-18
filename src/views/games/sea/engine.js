/* 海域引擎总装：按文档的每帧执行顺序把十三个子系统串起来 */
import { CFG, TUNE } from './config.js';
import { mat4, initGPU, sampler, clamp } from './gpu.js';
import { FrameUBO, bgl, bg } from './wgsl.js';
import { terrainHeight } from './terrain.js';
import { makeSeaDetail, makeLace, makeFoamPattern, makeDirectionMap, makeSamplers, loadSurfaceTextures } from './textures.js';
import { OceanFFT } from './ocean.js';
import { Atmosphere } from './atmosphere.js';
import { WaterMesh, createWaterPipeline } from './water.js';
import { Scene } from './scene.js';
import { ShoreSim, Surf } from './shore.js';
import { Wake } from './wake.js';
import { Caustics } from './caustics.js';
import { Underwater } from './underwater.js';
import { Post } from './post.js';
import { BayCoaster } from '../coaster3d/world.js';

const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
const FR = GPUShaderStage.FRAGMENT;
const SHADOW_SIZE = 2048;
const SHADOW_SPLITS = [40, 95, 210, 460];   // 4 级级联：按到相机距离切换

function halton(i, b) {
  let f = 1, r = 0;
  while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); }
  return r;
}

export class SeaEngine {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.opts = opts;
    this.running = false;
    this.time = 0;
    this.frameIndex = 0;
    this.last = 0;
    this.errors = [];
    this.stats = { fps: 0, nodes: 0, ms: 0, size: [0, 0] };
    this.cam = { target: [...CFG.views.beach.target], yaw: CFG.views.beach.yaw, pitch: CFG.views.beach.pitch, dist: CFG.views.beach.dist };
    this.boatX = -120;
    this.boatDir = 1;
    this.detailOffset = [0, 0];
    this.prevVP = null;
    this._acc = 0;
    this._frames = 0;
  }

  static async create(canvas, opts = {}) {
    const gpu = await initGPU(canvas);
    if (gpu.error) return { error: gpu.error };
    const e = new SeaEngine(canvas, opts);
    try {
      // 外部 PBR 贴图（公共资产目录；离线/失败自动回退中性贴图）
      const surface = await loadSurfaceTextures(gpu.device);
      e._init(gpu, surface);
    } catch (err) {
      return { error: `初始化失败：${err.message || err}`, stack: err.stack || '' };
    }
    return e;
  }

  _init({ device, context, format }, surface) {
    this.device = device;
    this.context = context;
    this.canvasFormat = format;
    this.surface = surface;
    this.surfaceLoaded = !!surface?.loaded;
    device.addEventListener('uncapturederror', (ev) => {
      const msg = ev.error?.message || String(ev.error);
      if (this.errors.length < 20) this.errors.push(msg);
      console.error('[sea]', msg);
    });
    const F = (this.fubo = new FrameUBO());
    this.tune = TUNE;
    const fb = F.init(device);
    const s = (this.samplers = makeSamplers(device));
    const L = (this.layouts = {
      g0: bgl(device, 0, [
        ['buf'], ['smp'], ['smp'], ['smp'],
        ['tex', { dim: '2d-array' }], ['tex'], ['tex'], ['tex'],
        ['buf', { type: 'read-only-storage', visibility: GPUShaderStage.VERTEX }],
        ['buf', { type: 'read-only-storage', visibility: GPUShaderStage.VERTEX }],
      ], VF),
      g1: bgl(device, 1, [
        ['tex', { dim: '2d-array' }], ['tex'], ['tex'], ['tex'], ['tex'], ['tex'], ['tex'], ['tex'],
        ['tex', { dim: 'cube' }], ['tex', { sample: 'depth', dim: '2d-array' }], ['smp', { type: 'comparison' }],
        ['buf', { type: 'read-only-storage' }], ['smp'], ['smp'],
        ['buf', { type: 'read-only-storage' }],
      ], VF),
      g2: bgl(device, 2, [['tex'], ['tex'], ['tex'], ['tex']], FR),
      g3: bgl(device, 3, [
        ['tex'], ['tex'], ['tex'], ['tex'], ['tex'], ['tex'], ['buf'],
        ['tex', { dim: '2d-array' }], ['tex', { dim: '2d-array' }], ['tex', { dim: '2d-array' }],
      ], VF),
      copy: bgl(device, 1, [['tex'], ['tex', { sample: 'depth' }]], FR),
    });
    this.formats = { color: 'rgba16float', velocity: 'rg16float', mask: 'rgba8unorm', depth: 'depth32float' };

    // 程序化纹理（零外部资产）
    this.detailView = makeSeaDetail(device).createView();
    this.laceView = makeLace(device).createView();
    this.foamView = makeFoamPattern(device).createView();
    this.dirMap = makeDirectionMap(device).createView();

    this.ocean = new OceanFFT(device);
    this.atmo = new Atmosphere(device, F);
    this.skyViewV = this.atmo.skyView.createView();
    this.cloudV = this.atmo.cloud.createView();
    this.water = new WaterMesh(device);
    this.scene = new Scene(device, L, this.formats);
    this.waterPipeline = createWaterPipeline(device, [L.g0, L.g1, L.g2], this.formats);
    this.skyPipeline = this.atmo.createSkyPipeline(['rgba16float', 'rg16float', 'rgba8unorm'], 'depth32float', L.g0, L.g1);
    this.shoreSim = new ShoreSim(device);
    this.surf = new Surf(device, L, this.formats);
    this.wake = new Wake(device);
    this.caustics = new Caustics(device);
    this.uw = new Underwater(device);
    this.post = new Post(device, L, format);
    // 海湾过山车（可选子系统：轨道 / 树木 / 车厢 / 骑行 / 水花）
    this.coaster = this.opts.coaster ? new BayCoaster(device, L, this.formats, this.scene, this.opts.levelKey, this.opts.themeKey) : null;

    this.shadowTex = device.createTexture({
      label: 'shadow', size: [SHADOW_SIZE, SHADOW_SIZE, SHADOW_SPLITS.length], format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowView = this.shadowTex.createView({ dimension: '2d-array', baseArrayLayer: 0, arrayLayerCount: SHADOW_SPLITS.length });
    this.shadowLayerViews = SHADOW_SPLITS.map((_, c) => this.shadowTex.createView({ dimension: '2d', baseArrayLayer: c, arrayLayerCount: 1 }));

    this.shoreSim.setInputs(fb, s.lin, this.dirMap, this.surf.deposits);
    this.surf.setInputs(fb, s.lin, this.dirMap);
    this.wake.setInputs(s.lin);
    this.caustics.setInputs(fb, s.lin, this.ocean.derivView);
    this.uw.setInputs(fb, s.lin, this.ocean.dispView, this.ocean.derivView, this.dirMap, this.caustics.layers.map((l) => l.view));
    this.causticViews = this.caustics.layers.map((l) => l.view);

    this._bind();
    this._resize(true);
  }

  _bind() {
    if (this._bound) return;
    this._bound = true;
    this._ptrs = new Map();
    this._pinch = 0;
    try { this.canvas.style.touchAction = 'none'; } catch (e) { /* ignore */ }
    const pinchDist = () => {
      const p = [...this._ptrs.values()];
      return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
    };
    this._onPointerDown = (e) => {
      this._ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { this.canvas.setPointerCapture?.(e.pointerId); } catch (err) { /* ignore */ }
      if (this._ptrs.size === 1) {
        this._drag = [e.clientX, e.clientY];
      } else if (this._ptrs.size === 2) {
        this._drag = null;
        this._pinch = pinchDist();
      }
    };
    this._onPointerMove = (e) => {
      const p = this._ptrs.get(e.pointerId);
      if (!p) return;
      p.x = e.clientX; p.y = e.clientY;
      if (this._ptrs.size >= 2) {
        // 双指捏合缩放
        const d = pinchDist();
        if (this._pinch > 0 && d > 0) this.cam.dist = clamp(this.cam.dist * (this._pinch / d), 3, 1200);
        this._pinch = d;
        return;
      }
      if (!this._drag) return;
      const dx = e.clientX - this._drag[0], dy = e.clientY - this._drag[1];
      this._drag = [e.clientX, e.clientY];
      this.cam.yaw -= dx * 0.005;
      this.cam.pitch = clamp(this.cam.pitch + dy * 0.004, -1.2, 1.45);
    };
    this._onPointerUp = (e) => {
      if (!this._ptrs.has(e.pointerId)) return;
      this._ptrs.delete(e.pointerId);
      try { this.canvas.releasePointerCapture?.(e.pointerId); } catch (err) { /* ignore */ }
      if (this._ptrs.size === 1) {
        const p = [...this._ptrs.values()][0];
        this._drag = [p.x, p.y];
        this._pinch = 0;
      } else {
        this._drag = null;
        this._pinch = 0;
      }
    };
    this._onWheel = (e) => { e.preventDefault(); this.cam.dist = clamp(this.cam.dist * Math.exp(e.deltaY * 0.001), 3, 1200); };
    this._onContextMenu = (e) => e.preventDefault();
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.canvas.addEventListener('pointermove', this._onPointerMove);
    this.canvas.addEventListener('pointerup', this._onPointerUp);
    this.canvas.addEventListener('pointercancel', this._onPointerUp);
    this.canvas.addEventListener('wheel', this._onWheel, { passive: false });
    this.canvas.addEventListener('contextmenu', this._onContextMenu);
  }

  setView(name) {
    const v = CFG.views[name];
    if (!v) return;
    this.cam = { target: [...v.target], yaw: v.yaw, pitch: v.pitch, dist: v.dist };
  }

  dispose() {
    this.running = false;
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerup', this._onPointerUp);
    this.canvas.removeEventListener('pointercancel', this._onPointerUp);
    this.canvas.removeEventListener('wheel', this._onWheel);
    this.canvas.removeEventListener('contextmenu', this._onContextMenu);
    this._bound = false;
    this.device?.destroy();
  }

  _resize(force = false) {
    // 不做 DPR 上限裁切：高分屏/移动端按设备像素比全分辨率渲染（用户明确不降级）
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const cw = Math.max(2, Math.floor(this.canvas.clientWidth * dpr));
    const ch = Math.max(2, Math.floor(this.canvas.clientHeight * dpr));
    if (!force && cw === this.cw && ch === this.ch) return;
    this.cw = cw; this.ch = ch;
    this.canvas.width = cw; this.canvas.height = ch;
    const w = Math.max(2, Math.floor(cw * CFG.renderScale)), h = Math.max(2, Math.floor(ch * CFG.renderScale));
    this.w = w; this.h = h;
    const hw = Math.max(1, Math.ceil(w / 2)), hh = Math.max(1, Math.ceil(h / 2));
    const d = this.device, T = GPUTextureUsage;
    for (const t of this._owned ?? []) t.destroy();
    const mk = (label, size, format, usage = T.TEXTURE_BINDING | T.RENDER_ATTACHMENT) => {
      const tex = d.createTexture({ label, size, format, usage });
      return { tex, view: tex.createView() };
    };
    this.sceneColor = mk('scene-color', [w, h], 'rgba16float', T.TEXTURE_BINDING | T.RENDER_ATTACHMENT | T.COPY_SRC);
    this.sceneVel = mk('scene-vel', [w, h], 'rg16float');
    this.sceneMask = mk('scene-mask', [w, h], 'rgba8unorm');
    this.sceneDepth = mk('scene-depth', [w, h], 'depth32float');
    this.opaqueCopy = mk('opaque-copy', [w, h], 'rgba16float');
    this.opaqueDepth = mk('opaque-depth', [w, h], 'r16float');   // 与颜色拷贝同一个通道写出，必须同尺寸
    this.refrColor = mk('refr-color', [hw, hh], 'rgba16float');
    this.refrDepth = mk('refr-depth', [hw, hh], 'r16float');
    this.refrDepthBuf = mk('refr-depth-buf', [hw, hh], 'depth32float');
    this._owned = [this.sceneColor, this.sceneVel, this.sceneMask, this.sceneDepth, this.opaqueCopy, this.opaqueDepth, this.refrColor, this.refrDepth, this.refrDepthBuf].map((t) => t.tex);
    this.post.resize(w, h);
    this.stats.size = [w, h];
  }

  _camera() {
    // 过山车非环绕机位（跟随 / 第一视角）优先
    const rc = this.coaster?.camera();
    if (rc) return rc;
    const c = this.cam;
    const cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
    const eye = [c.target[0] + c.dist * Math.sin(c.yaw) * cp, c.target[1] + c.dist * sp, c.target[2] + c.dist * Math.cos(c.yaw) * cp];
    const ground = terrainHeight(eye[0], eye[2]);
    if (eye[1] < ground + 0.35) eye[1] = ground + 0.35;
    return { eye, target: c.target };
  }

  frame(now) {
    const t0 = performance.now();
    const d = this.device;
    const dt = clamp((now - this.last) / 1000, 0, 0.05);
    this.last = now;
    const sdt = TUNE.paused ? 0 : dt;
    this.time += sdt;
    this.frameIndex++;
    this._resize();

    // 过山车推进（骑行物理 / 车厢顶点 / 水花粒子）
    if (this.coaster) this.coaster.update(sdt, this.time);
    const w = this.w, h = this.h;
    const cam = this._camera();
    if (this.coaster) this.coaster.buildSplash(cam, sdt);
    const coLead = this.coaster?.lead?.p ?? null;
    const proj = mat4.perspectiveRevZ(mat4.create(), ((cam.fov ?? 55) * Math.PI) / 180, w / h, CFG.near, CFG.far);
    const view = mat4.lookAt(mat4.create(), cam.eye, cam.target, cam.up ?? [0, 1, 0]);
    const vp = mat4.mul(mat4.create(), proj, view);
    const invVP = mat4.invert(mat4.create(), vp);
    const jx = (halton((this.frameIndex % 8) + 1, 2) - 0.5) * 2 / w;
    const jy = (halton((this.frameIndex % 8) + 1, 3) - 0.5) * 2 / h;
    const vpJ = mat4.copy(mat4.create(), vp);
    vpJ[8] += jx * vpJ[11];
    vpJ[9] += jy * vpJ[11];

    // 太阳、天气、船
    const el = (TUNE.sunElevation * Math.PI) / 180, az = (TUNE.sunAzimuth * Math.PI) / 180;
    const sunDir = [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)];
    const weather = CFG.weather[TUNE.weather] ?? CFG.weather.clear;
    if (!TUNE.paused) {
      this.boatX += this.boatDir * TUNE.boatSpeed * dt;
      if (this.boatX > 170) this.boatDir = -1;
      if (this.boatX < -170) this.boatDir = 1;
    }
    const heading = this.boatDir > 0 ? 0 : Math.PI;
    const boat = [this.boatX, -150, heading, TUNE.boatSpeed];
    const bfwd = [Math.cos(heading), -Math.sin(heading)];
    const wakeCenter = [boat[0] - bfwd[0] * 70, boat[1] - bfwd[1] * 70];
    const wa = (TUNE.windDeg * Math.PI) / 180;
    const wind = [Math.cos(wa), Math.sin(wa)];
    this.detailOffset[0] += wind[0] * 0.7 * TUNE.windSpeed * sdt;
    this.detailOffset[1] += wind[1] * 0.7 * TUNE.windSpeed * sdt;

    // 4 级级联阴影：每级以相机前方为中心，正交半径逐级增大
    const fwdX = cam.target[0] - cam.eye[0], fwdZ = cam.target[2] - cam.eye[2];
    const fwdL = Math.hypot(fwdX, fwdZ) || 1;
    const fwd = [fwdX / fwdL, 0, fwdZ / fwdL];
    const CASCADE_R = [30, 70, 160, 380];
    const lightUp = Math.abs(sunDir[1]) > 0.98 ? [0, 0, 1] : [0, 1, 0];
    const shadowMats = CASCADE_R.map((r, c) => {
      const lead = SHADOW_SPLITS[c] * 0.5;
      const ctr = [cam.eye[0] + fwd[0] * lead, Math.max(-2, cam.eye[1] - 4), cam.eye[2] + fwd[2] * lead];
      const D = 600;
      const lv = mat4.lookAt(mat4.create(), [ctr[0] + sunDir[0] * D, ctr[1] + sunDir[1] * D, ctr[2] + sunDir[2] * D], ctr, lightUp);
      const lp = mat4.ortho(mat4.create(), -r, r, -r, r, 1, D * 2);
      return mat4.mul(mat4.create(), lp, lv);
    });
    const lightVP = shadowMats[0];
    // 折射相机：缩 0.5，四周留保护边（左 0.15、右 0.15、下 0.6、上 0）
    // 折射相机缩放矩阵（列主序：idx = 列*4 + 行）。y 的平移量要乘 ndc.w，所以放在 (行1, 列3) 即 idx 13
    const S = mat4.create();
    S[0] = 1 / 1.3; S[5] = 1 / 1.6; S[13] = -0.6 / 1.6;
    const refrVP = mat4.mul(mat4.create(), S, vpJ);

    const enc = d.createCommandEncoder();
    const atmo = this.atmo.update(enc, sunDir, weather, weather.coverage);

    // frame 常量
    const F = this.fubo;
    F.m4('viewProj', vpJ);
    F.m4('invViewProj', invVP);
    F.m4('view', view);
    F.m4('prevViewProj', this.prevVP ?? vpJ);
    F.m4('reflVP', lightVP);
    F.v4('camPos', cam.eye[0], cam.eye[1], cam.eye[2], this.time);
    F.v4('sunDir', sunDir[0], sunDir[1], sunDir[2], sdt);
    F.v4('sunColor', atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2], CFG.exposure);
    F.v4('skyIrr', 0.3, 0.4, 0.6, TUNE.windSpeed);
    F.v4('wind', wind[0], wind[1], TUNE.choppiness, TUNE.foamCoverage);
    F.v4('screen', w, h, 1 / w, 1 / h);
    F.v4('misc', TUNE.debugView, CFG.renderScale, CFG.near, CFG.far);
    F.v4('mat', CFG.waterRoughness, TUNE.sss, TUNE.reflection, TUNE.ssr);
    F.v4('mat2', CFG.backscatter, CFG.foamIntensity, TUNE.seabed, TUNE.curl);
    F.v4('shore', TUNE.period, TUNE.amplitude, CFG.variation, TUNE.runup);
    F.v4('shore2', CFG.gamma, CFG.breakSpan, CFG.swashOvershoot, CFG.turbidity);
    F.v4('boat', boat[0], boat[1], boat[2], boat[3]);
    F.v4('jitter', jx, jy, this.frameIndex, 0);
    F.v4('horizon', wakeCenter[0], wakeCenter[1], this.coaster?.blast ?? 0, 0);
    F.v4('region', CFG.regionCenter[0], CFG.regionCenter[1], CFG.dirMapExtent, CFG.shoreN * CFG.shoreCell);
    F.v4('extra', CFG.gustAmount, CFG.slickAmount, CFG.streakAmount, CFG.causticStrength);
    F.v4('extra2', CFG.seaLevel, atmo.sunAz, CFG.seaLevel + (this.coaster?.uwBias || 0), 0);   // 过山车可注入 uwBias 让入水/出水雾渐变过渡
    F.v4('detail', this.detailOffset[0], this.detailOffset[1], coLead ? coLead[0] : 0, coLead ? coLead[2] : 0);
    for (let c = 0; c < 4; c++) F.m4n('shadow', c, shadowMats[c]);
    // w = 外部 PBR 表面贴图是否可用（0 时退回纯程序化配色，不用中性白图乘暗）
    F.v4('shadowCascades', SHADOW_SPLITS[0], SHADOW_SPLITS[1], SHADOW_SPLITS[2], this.surfaceLoaded ? 1 : 0);
    F.upload();
    this.prevVP = vpJ;

    // 模拟
    this.ocean.updateParams(TUNE.windSpeed, TUNE.windDeg);
    this.ocean.step(enc, this.time, sdt, TUNE.choppiness);
    const shoreView = this.shoreSim.step(enc);
    this.wake.step(enc, boat, wakeCenter, sdt);
    this.caustics.render(enc, this.samplers.lin);
    this.uw.bake(enc, [0, 1]);
    this.surf.simulate(enc);

    const nodes = this.water.select(cam.eye, vp);
    this.stats.nodes = nodes;
    this.scene.setMatrices(vpJ, refrVP, shadowMats);

    const s = this.samplers, L = this.layouts, fb = F.buffer;
    const g0 = bg(d, L.g0, [fb, s.lin, s.clamp, s.aniso, this.ocean.dispView, this.dirMap, shoreView, this.wake.view, { buffer: this.water.nodeBuf }, { buffer: this.surf.particles }]);
    const g1 = bg(d, L.g1, [this.ocean.derivView, this.detailView, this.foamView, this.laceView, this.dirMap, shoreView, this.skyViewV, this.cloudV, this.atmo.envView, this.shadowView, s.shadow, { buffer: this.atmo.sh }, this.atmo.lutSamp, this.atmo.cubeSamp, { buffer: this.surf.stations }]);
    const g2 = bg(d, L.g2, [this.opaqueCopy.view, this.opaqueDepth.view, this.refrColor.view, this.refrDepth.view]);
    const g3Base = [...this.causticViews, this.uw.viewA, this.uw.viewB, this.uw.viewA2, this.uw.viewB2];
    const survViews = [this.surface.diffView, this.surface.normView, this.surface.armView];
    const g3Main = bg(d, L.g3, [...g3Base, { buffer: this.scene.uMain }, ...survViews]);
    const g3Refr = bg(d, L.g3, [...g3Base, { buffer: this.scene.uRefr }, ...survViews]);

    // 4 级级联阴影：逐层渲染（每级独立 SceneU 缓冲，避免同 buffer 写覆盖）
    for (let c = 0; c < 4; c++) {
      const g3Shadow = bg(d, L.g3, [...g3Base, { buffer: this.scene.uShadows[c] }, ...survViews]);
      const p = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: this.shadowLayerViews[c], depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } });
      p.setBindGroup(0, g0);
      p.setBindGroup(1, g3Shadow);
      this.scene.drawShadow(p);
      p.end();
    }
    // 不透明 + 天空
    {
      const p = enc.beginRenderPass({
        colorAttachments: [
          { view: this.sceneColor.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } },
          { view: this.sceneVel.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
          { view: this.sceneMask.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
        ],
        depthStencilAttachment: { view: this.sceneDepth.view, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      p.setBindGroup(0, g0);
      p.setBindGroup(1, g1);
      p.setBindGroup(2, g3Main);
      this.scene.drawMain(p);
      if (this.coaster) this.coaster.drawSplash(p);
      p.setPipeline(this.skyPipeline);
      p.draw(3);
      p.end();
    }
    // 拷贝不透明结果
    this.scene.copy(enc, this.sceneColor.view, this.sceneDepth.view, this.opaqueCopy.view, this.opaqueDepth.view, g0);
    // 折射通道（半分辨率 + 保护边）
    {
      const p = enc.beginRenderPass({
        colorAttachments: [
          { view: this.refrColor.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
          { view: this.refrDepth.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 1e4, g: 0, b: 0, a: 0 } },
        ],
        depthStencilAttachment: { view: this.refrDepthBuf.view, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      p.setBindGroup(0, g0);
      p.setBindGroup(1, g1);
      p.setBindGroup(2, g3Refr);
      this.scene.drawRefr(p);
      p.end();
    }
    // 水面 + 破浪唇 + 粒子
    {
      const p = enc.beginRenderPass({
        colorAttachments: [
          { view: this.sceneColor.view, loadOp: 'load', storeOp: 'store' },
          { view: this.sceneVel.view, loadOp: 'load', storeOp: 'store' },
          { view: this.sceneMask.view, loadOp: 'load', storeOp: 'store' },
        ],
        depthStencilAttachment: { view: this.sceneDepth.view, depthLoadOp: 'load', depthStoreOp: 'store' },
      });
      p.setBindGroup(0, g0);
      p.setBindGroup(1, g1);
      p.setBindGroup(2, g2);
      p.setPipeline(this.waterPipeline);
      p.setVertexBuffer(0, this.water.vbo);
      p.setIndexBuffer(this.water.ibo, 'uint16');
      p.drawIndexed(this.water.indexCount, nodes);
      this.surf.draw(p);
      p.end();
    }
    // 后期
    this.post.render(enc, { colorView: this.sceneColor.view, velView: this.sceneVel.view, depthView: this.sceneDepth.view }, this.context.getCurrentTexture().createView(), g0, g1, s.lin, s.nearest);
    d.queue.submit([enc.finish()]);

    this._acc += dt;
    this._frames++;
    if (this._acc >= 0.5) {
      this.stats.fps = Math.round(this._frames / this._acc);
      this.stats.ms = Math.round((performance.now() - t0) * 10) / 10;
      this._acc = 0;
      this._frames = 0;
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const loop = (now) => {
      if (!this.running) return;
      try {
        this.frame(now);
      } catch (err) {
        if (this.errors.length < 20) this.errors.push(err.message || String(err));
        console.error('[sea] frame', err);
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  stop() { this.running = false; }
}
