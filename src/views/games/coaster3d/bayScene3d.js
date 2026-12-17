/**
 * 涂鸦过山车 × 月牙湾 —— 场景适配器（WebGPU）
 *
 * 对涂鸦过山车引擎（coaster/index.js）来说，它长得和原来的 scene3d.js 一模一样：
 *   init() / resize() / build(track, groundY) / setShow() / setInk() / setTimeOfDay() /
 *   setLook() / resetLook() / render(eng) / disposeScene() / dispose()
 * 玩法（画线 → 出发 → 第一人称 → 分享 / 小地图 / 音效）一行不动；
 * 3D 画面换成月牙湾（coaster3d/scene.js，海域渲染引擎 + 海湾地形 + 树木 + 海水）。
 *
 * 模块分工：
 *   bayTrack.js  手绘 2D 轨道 → 海湾 3D 轨道点列（走廊 z / 贴地 / 入海深度 / 限坡平滑）
 *   track.js     buildOpenRails 轨道骨架（T/N/B）+ 钢轨/支柱网格
 *   vehicle.js   编组骨架（本模式不画车体，只借它算车头位置驱动水花与树木气浪）
 *   cockpit.js   第一人称座舱：安全压杆 + 双手（第一排中间视角）
 *   splash.js    入水 / 出水水花与水下气泡
 *
 * 镜头：坐在车头第一排座椅正中（眼点 = 轨道面上方 1.14 m、前 0.34 m、横向 0），
 * 视线 = 0.78·切线 + 0.22·前方 2 m 轨道面上方，转头/侧倾沿用原 scene3d.js 的阻尼与限幅。
 */
import { THEMES, GROVES } from './layout.js';
import { createBayScene } from './scene.js';
import { TUNE } from '../sea/config.js';
import { buildOpenRails, buildTrackMesh, sampleRails } from './track.js';
import { buildTreesMesh, buildRocksMesh } from './trees.js';
import { buildBayTrack } from './bayTrack.js';
import { Vehicle } from './vehicle.js';
import { Cockpit } from './cockpit.js';
import { Splash } from './splash.js';

/* 第一排中间座椅：相对轨道面的眼点偏移（上 / 前 / 横向） */
const SEAT_UP = 1.14, SEAT_FWD = 0.34;

const vnorm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const vcross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/* 罗德里格斯：向量 v 绕单位轴 k 转 angle（右手） */
function rotAxis(v, k, ang) {
  const c = Math.cos(ang), s = Math.sin(ang), kv = vcross(k, v), kd = vdot(k, v) * (1 - c);
  return [v[0] * c + kv[0] * s + k[0] * kd, v[1] * c + kv[1] * s + k[1] * kd, v[2] * c + kv[2] * s + k[2] * kd];
}
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));

export class BayScene3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.engine = null;
    this.ready = false;
    this.failed = false;
    this.pending = null;
    this.track = null;
    this.rails = null;
    this.ride = null;
    this.lead = null;          // 车头骨架 { p, t, n, b, s }（引擎读 lead.p 做树木气浪）
    this.blast = 0;
    this.prevY = null;
    this.yaw = 0; this.pitch = 0; this.targetYaw = 0; this.targetPitch = 0; this.roll = 0;
    this.fov = 68;
    this.showRails = true; this.showPosts = true;
    this.dusk = 0; this._duskApplied = -1;
    this.theme = THEMES.coral;
    this._ex = {};
    this._counts = { rails: 0, posts: 0 };
    this._errN = 0;
    this._boot = this._bootAsync();
  }

  async _bootAsync() {
    try {
      const eng = await createBayScene(this.canvas);
      if (eng?.error) { this.failed = true; console.warn('[bay3d] 初始化失败：', eng.error); return; }
      this.engine = eng;
      this.device = eng.device;
      this.scene = eng.scene;
      this.splash = new Splash(eng.device, eng.layouts, eng.formats);
      // 车厢骨架（本模式不画车体：hideAll，只用骨架位置）
      this.vehicle = new Vehicle(eng.device, this.theme, 3);
      this.vehicleEx = { buf: this.vehicle.buf, count: 0, capacity: this.vehicle.world.length };
      eng.scene.extras.push(this.vehicleEx);
      // 第一人称座舱（压杆 + 双手）
      this.cockpit = new Cockpit(eng.device);
      this.cockpitEx = { buf: this.cockpit.buf, count: 0, capacity: this.cockpit.world.length };
      eng.scene.extras.push(this.cockpitEx);
      // 岸礁（静态）
      const rocks = buildRocksMesh(this.theme);
      this._ex.rocks = eng.scene.addExtra(eng.device, 'doodle-rocks', rocks.verts);
      // 引擎每帧回调本适配器：update / camera / buildSplash / drawSplash
      eng.coaster = this;
      eng.last = performance.now();
      this.ready = true;
      if (this.pending) { const p = this.pending; this.pending = null; this.track = p.track; this._groundY = p.groundY; this._buildNow(); }
    } catch (e) {
      this.failed = true;
      console.warn('[bay3d] 启动失败', e);
    }
  }

  /* ---------- 与原 Scene3D 相同的接口 ---------- */
  init() {
    if (this.failed) return false;
    if (typeof navigator === 'undefined' || !navigator.gpu) { this.failed = true; return false; }
    return true;
  }
  resize() { /* 尺寸由海域引擎每帧按 canvas.clientWidth 自处理 */ }

  setShow({ rails = true, posts = true } = {}) {
    this.showRails = rails; this.showPosts = posts; this._syncCounts();
  }
  setInk() { /* 月牙湾不做手绘描边 */ }
  setTimeOfDay(mode) { this.dusk = mode === 'dusk' ? 1 : 0; }
  setLook(yaw = 0, pitch = 0) { this.targetYaw = yaw; this.targetPitch = pitch; }
  resetLook() { this.targetYaw = 0; this.targetPitch = 0; }

  build(track, groundY) {
    this.track = track;
    this._groundY = groundY;
    if (!this.ready) { this.pending = { track, groundY }; return; }
    this._buildNow();
  }

  render(eng) {
    this.ride = eng.ride ? { s: eng.ride.s, v: eng.ride.v, mode: eng.mode, held: eng.ride.held } : null;
    if (!this.ready || !this.rails || !this.engine) return;
    try { this.engine.frame(performance.now()); }
    catch (e) { if (this._errN++ < 3) console.warn('[bay3d] frame', e); }
  }

  disposeScene() {
    this._drop('rails'); this._drop('posts'); this._drop('trees');
    this.rails = null; this.lead = null; this.prevY = null; this.ride = null;
    this._counts = { rails: 0, posts: 0 };
  }

  dispose() {
    this.disposeScene();
    this.ready = false;
    try { this.engine?.dispose(); } catch (e) { /* ignore */ }
    this.engine = null;
  }

  /* ---------- 手绘轨道 → 海湾世界 ---------- */
  _drop(name) {
    const ex = this._ex[name];
    if (!ex) return;
    const i = this.scene.extras.indexOf(ex);
    if (i >= 0) this.scene.extras.splice(i, 1);
    try { ex.buf.destroy(); } catch (e) { /* ignore */ }
    this._ex[name] = null;
  }
  _syncCounts() {
    if (this._ex.rails) this._ex.rails.count = this.showRails ? this._counts.rails : 0;
    if (this._ex.posts) this._ex.posts.count = this.showPosts ? this._counts.posts : 0;
  }

  _buildNow() {
    const tr = this.track, gy = this._groundY;
    if (!tr || !this.scene) return;
    const { pts, n, s0, u0, ds } = buildBayTrack(tr, gy);
    this.rails = buildOpenRails(pts, ds, s0, u0);

    // 轨道 / 支柱 / 树木（每次换轨道重建，树木自动避开新轨道走廊）
    const skipSupport = (s, base, ground) => ground < -0.4 || base[1] > 48;
    const railData = buildTrackMesh(this.rails, this.theme, { parts: 'rails' });
    const postData = buildTrackMesh(this.rails, this.theme, { parts: 'supports', skipSupport });
    this._drop('rails'); this._drop('posts'); this._drop('trees');
    this._ex.rails = this.scene.addExtra(this.device, 'doodle-rails', railData);
    this._ex.posts = this.scene.addExtra(this.device, 'doodle-posts', postData);
    this._counts = { rails: railData.length / 10, posts: postData.length / 10 };
    const treeData = buildTreesMesh(this.rails, this.theme, GROVES);
    this._ex.trees = this.scene.addExtra(this.device, 'doodle-trees', treeData.verts);
    this._syncCounts();
    this.prevY = null; this.roll = 0; this._uwDepth = undefined;
    if (this.engine && this.cockpitEx) this.cockpitEx.count = this.cockpit.count;
    if (this.engine && !this._warmed) {
      this._warmed = true;
      try {
        const prev = this.ride; this.ride = { s: 0, v: 0, mode: 'hold', held: 0 };
        this.engine.frame(performance.now()); this.engine.frame(performance.now());
        this.ride = prev;
      } catch (e) { /* 预热失败不影响正式渲染 */ }
    }
  }

  /* ---------- 海域引擎每帧回调 ---------- */
  update(dt) {
    this._dt = dt;
    const r = this.ride;
    if (!this.rails || !r) { this.lead = null; this.blast = 0; this.splash?.step(dt); this._applyMood(); return; }
    const s = r.s ?? 0, v = r.v ?? 0;
    const cars = this.vehicle.update(this.rails, s, this.device.queue, { hideAll: true });
    const lead = cars[0];
    this.lead = lead;
    const y = lead.p[1];
    if (this.prevY !== null) {
      if (this.prevY >= 0 && y < 0) {
        this.splash.crown(lead.p[0], lead.p[2], lead.t[0], lead.t[2], 0.6 + v * 0.05, 200);
      } else if (this.prevY < 0 && y >= 0) {
        this.splash.crown(lead.p[0], lead.p[2], lead.t[0], lead.t[2], 0.7 + v * 0.055, 160);
        this.splash.burst(lead.p[0], 0.25, lead.p[2], lead.t[0], lead.t[2], v, 100);
      }
    }
    this.prevY = y;
    if (dt > 0 && r.mode === 'ride') {
      if (y < -0.3) this.splash.bubbles(lead.p[0], y, lead.p[2], lead.t[0], lead.t[2], v);
      else if (y < 0.5) this.splash.spray(lead.p[0], y + 0.1, lead.p[2], lead.t[0], lead.t[2], v, 3);
    }
    const target = r.mode === 'ride' ? Math.min(1.3, v / 15) : 0;
    this.blast += (target - this.blast) * (dt > 0 ? Math.min(1, dt * 6) : 0);

    // 速度感 FOV（转向阻尼在 camera() 里逐帧做）
    const tf = 68 + Math.min(17, Math.max(0, v * 0.32));
    this.fov += (tf - this.fov) * 0.08;
    this._applyMood();
    this.splash.step(dt);
  }

  _applyMood() {
    if (this._duskApplied === this.dusk) return;
    this._duskApplied = this.dusk;
    if (this.dusk) { TUNE.sunElevation = 7; TUNE.sunAzimuth = 236; TUNE.weather = 'few'; }
    else { TUNE.sunElevation = 32; TUNE.sunAzimuth = 196; TUNE.weather = 'clear'; }
  }

  /* 第一排中间机位：
   *   eye  = P + U*1.14 + T*0.34            —— 车头第一排座椅正中（横向 0）
   *   dir  = normalize(0.78*T + 0.22*朝向(s+2 m 轨道面上方 1.4 m))
   *   转头 = 绕车体上方向 yaw、绕视线右轴 pitch（原版 camera.rotation YXZ，0.16 阻尼）
   *   倾斜 = up = 车体法线 U，叠加弯道侧倾 roll；座舱压杆/双手固定在座椅坐标系里 */
  camera() {
    if (!this.lead || !this.rails) return null;
    const dt = Math.max(0.001, Math.min(0.05, this._dt || 0.016));
    const len = this.track?.len ?? 0;
    const s = clampN(this.ride?.s ?? 0, 0, Math.max(0, len - 0.01));
    const c = sampleRails(this.rails, s);
    const ahead = sampleRails(this.rails, Math.min(len, s + 2));
    const T = c.t, U = c.n, B = c.b, P = c.p;
    const eye = [
      P[0] + U[0] * SEAT_UP + T[0] * SEAT_FWD,
      P[1] + U[1] * SEAT_UP + T[1] * SEAT_FWD,
      P[2] + U[2] * SEAT_UP + T[2] * SEAT_FWD,
    ];
    const an = vnorm([ahead.p[0] + ahead.n[0] * 1.4 - eye[0], ahead.p[1] + ahead.n[1] * 1.4 - eye[1], ahead.p[2] + ahead.n[2] * 1.4 - eye[2]]);
    let dir = vnorm([T[0] * 0.78 + an[0] * 0.22, T[1] * 0.78 + an[1] * 0.22, T[2] * 0.78 + an[2] * 0.22]);
    // 待发车阶段：视线回正到“沿轨道向前看”
    const held = this.ride?.held ?? 99;
    const q = this.ride?.mode === 'ride' ? clampN((held - 0.2) / 1.7, 0, 1) : 1;
    const k = 1 - q * q * (3 - 2 * q);
    if (k > 0) {
      const td = vnorm([P[0] + T[0] * 10 + U[0] * 0.3 - eye[0], P[1] + T[1] * 10 + U[1] * 0.3 - eye[1], P[2] + T[2] * 10 + U[2] * 0.3 - eye[2]]);
      dir = vnorm([dir[0] * (1 - k) + td[0] * k, dir[1] * (1 - k) + td[1] * k, dir[2] * (1 - k) + td[2] * k]);
    }
    // 转头（原版 0.16 阻尼）：先绕 U 转 yaw（+ = 向左），再绕右轴转 pitch（+ = 向上）
    this.yaw += (this.targetYaw - this.yaw) * 0.16;
    this.pitch += (this.targetPitch - this.pitch) * 0.16;
    let d = rotAxis(dir, U, this.yaw);
    const right0 = vnorm(vcross(d, U));
    d = rotAxis(d, right0, this.pitch);
    // 弯道侧倾：切向变化投影到侧向轴
    const turn = vdot([ahead.t[0] - T[0], ahead.t[1] - T[1], ahead.t[2] - T[2]], B);
    const targetRoll = clampN(turn * 2.4, -0.16, 0.16);
    this.roll += (targetRoll - this.roll) * 0.09;
    const up = rotAxis(U, d, this.roll);

    // 座舱（压杆 + 双手）挂在座椅坐标系，不随视线转头
    if (this.cockpit) this.cockpit.update(this.device.queue, eye, T, U, B);

    // 入水/出水雾渐变
    const depth = -eye[1];
    if (this._uwDepth === undefined) this._uwDepth = depth;
    const rate = depth > this._uwDepth ? 5.0 : 3.2;
    this._uwDepth += (depth - this._uwDepth) * (1 - Math.exp(-dt * rate));
    this.uwBias = clampN(this._uwDepth - depth, -2.5, 3.5);
    return {
      eye,
      target: [eye[0] + d[0] * 12, eye[1] + d[1] * 12, eye[2] + d[2] * 12],
      up,
      fov: this.fov,
    };
  }

  buildSplash(cam) {
    if (!this.splash) return;
    const d = [cam.target[0] - cam.eye[0], cam.target[1] - cam.eye[1], cam.target[2] - cam.eye[2]];
    const dl = Math.hypot(d[0], d[1], d[2]) || 1;
    const dir = [d[0] / dl, d[1] / dl, d[2] / dl];
    const right = [-dir[2], 0, dir[0]];
    const rl = Math.hypot(right[0], right[2]) || 1;
    right[0] /= rl; right[2] /= rl;
    const up = [right[1] * dir[2] - right[2] * dir[1], right[2] * dir[0] - right[0] * dir[2], right[0] * dir[1] - right[1] * dir[0]];
    this.splash.build(dir, up, this.device.queue);
  }

  drawSplash(pass) { this.splash?.draw(pass); }
}