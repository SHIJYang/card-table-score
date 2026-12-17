/**
 * 海湾过山车世界 —— 把轨道 / 树木 / 车厢 / 骑行 / 水花 组合进海域引擎。
 *
 * 引擎每帧调用：
 *   world.update(dt, time, cam)  → 推进骑行、写车厢顶点、触发水花、更新气浪强度
 *   world.camera()               → 非 orbit 机位（跟随 / 第一视角）时返回 {eye, target}，否则 null
 *   world.drawSplash(pass)       → 主通道里（天空之前）画水花粒子
 * 帧常量：F.detail.zw = 车头 xz（树的气浪方向），F.horizon.z = 气浪强度。
 */
import { THEMES, LEVELS, GROVES } from './layout.js';
import { buildRails, buildTrackMesh } from './track.js';
import { buildTreesMesh, buildRocksMesh } from './trees.js';
import { Vehicle } from './vehicle.js';
import { Ride } from './ride.js';
import { Splash } from './splash.js';
import { terrainHeight } from '../sea/terrain.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/* 站台：沿站台弧长铺一段木台 + 立柱 + 顶棚（全部静态顶点，kind=1） */
function buildStationMesh(rails, theme) {
  const v = [];
  const add = (p, n, col) => v.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2], 1);
  const quad = (a, b, c, d, n, col) => { add(a, n, col); add(b, n, col); add(c, n, col); add(a, n, col); add(c, n, col); add(d, n, col); };
  const box = (c, ax, ay, az, col) => {
    const P = (sx, sy, sz) => [c[0] + ax[0] * sx + ay[0] * sy + az[0] * sz, c[1] + ax[1] * sx + ay[1] * sy + az[1] * sz, c[2] + ax[2] * sx + ay[2] * sy + az[2] * sz];
    const nx = norm(ax), ny = norm(ay), nz = norm(az), ng = (n) => [-n[0], -n[1], -n[2]];
    quad(P(1, -1, 1), P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), nx, col);
    quad(P(-1, -1, -1), P(-1, -1, 1), P(-1, 1, 1), P(-1, 1, -1), ng(nx), col);
    quad(P(-1, 1, 1), P(1, 1, 1), P(1, 1, -1), P(-1, 1, -1), ny, col);
    quad(P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1), ng(ny), col);
    quad(P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1), nz, col);
    quad(P(1, -1, -1), P(-1, -1, -1), P(-1, 1, -1), P(1, 1, -1), ng(nz), col);
  };
  const N = rails.count, ds = rails.ds;
  const smp = (s) => {
    const u = ((s / ds) % N + N) % N, i0 = Math.floor(u) % N, i1 = (i0 + 1) % N, f = u - Math.floor(u);
    const L = (arr, k) => arr[i0 * 3 + k] + (arr[i1 * 3 + k] - arr[i0 * 3 + k]) * f;
    return { p: [L(rails.pts, 0), L(rails.pts, 1), L(rails.pts, 2)], t: norm([L(rails.T, 0), L(rails.T, 1), L(rails.T, 2)]), b: norm([L(rails.B, 0), L(rails.B, 1), L(rails.B, 2)]), n: norm([L(rails.N, 0), L(rails.N, 1), L(rails.N, 2)]) };
  };
  // 站台弧长范围：发车点前后各 9 m（发车点 = ctrl 站台东端，站台中心在其后 9 m）
  const s0 = rails.sRel ?? 0;
  const sA = s0 - 19, sB = s0 - 1;
  const wood = [0.58, 0.44, 0.30], dark = [0.30, 0.24, 0.18], roof = theme.spine;
  const mid = smp((sA + sB) / 2);
  const len = (sB - sA);
  // 台面（在轨道内侧、略低于轨面）
  const cDeck = [mid.p[0] - mid.b[0] * 2.3 + mid.n[0] * -0.25, mid.p[1] - 0.25 + mid.n[1] * -0.25, mid.p[2] - mid.b[2] * 2.3 + mid.n[2] * -0.25];
  box(cDeck, [mid.b[0] * 1.35, mid.b[1] * 1.35, mid.b[2] * 1.35], [mid.n[0] * 0.12, mid.n[1] * 0.12, mid.n[2] * 0.12], [mid.t[0] * len / 2, mid.t[1] * len / 2, mid.t[2] * len / 2], wood);
  // 立柱（每 4.5 m 一对）+ 顶棚
  for (let k = 0; k <= 4; k++) {
    const s = sA + (len * k) / 4;
    const f = smp(s);
    for (const lat of [-3.4, -1.2]) {
      const base = [f.p[0] + f.b[0] * lat, f.p[1] - 0.3, f.p[2] + f.b[2] * lat];
      const h = 3.4;
      box([base[0] + f.n[0] * h / 2, base[1] + h / 2, base[2] + f.n[2] * h / 2], [f.b[0] * 0.09, f.b[1] * 0.09, f.b[2] * 0.09], [f.n[0] * h / 2, f.n[1] * h / 2, f.n[2] * h / 2], [f.t[0] * 0.09, f.t[1] * 0.09, f.t[2] * 0.09], dark);
    }
  }
  const cRoof = [mid.p[0] - mid.b[0] * 2.3 + mid.n[0] * 3.25, mid.p[1] + 3.25 + mid.n[1] * 0.0, mid.p[2] - mid.b[2] * 2.3 + mid.n[2] * 3.25];
  box(cRoof, [mid.b[0] * 1.20, mid.b[1] * 1.20, mid.b[2] * 1.20], [mid.n[0] * 0.10, mid.n[1] * 0.10, mid.n[2] * 0.10], [mid.t[0] * len / 2, mid.t[1] * len / 2, mid.t[2] * len / 2], roof);
  // 站牌
  const sign = [mid.p[0] - mid.b[0] * 3.62 + mid.n[0] * 2.9, mid.p[1] + 2.9, mid.p[2] - mid.b[2] * 3.62 + mid.n[2] * 2.9];
  box(sign, [mid.b[0] * 0.06, mid.b[1] * 0.06, mid.b[2] * 0.06], [mid.n[0] * 0.45, mid.n[1] * 0.45, mid.n[2] * 0.45], [mid.t[0] * 1.3, mid.t[1] * 1.3, mid.t[2] * 1.3], theme.carTrim);
  return new Float32Array(v);
}

export class BayCoaster {
  constructor(device, layouts, formats, scene, levelKey = 'crescent', themeKey = 'coral') {
    this.device = device;
    this.scene = scene;
    this.levelKey = levelKey;
    this.level = LEVELS[levelKey] ?? LEVELS.crescent;
    this.themeKey = THEMES[themeKey] ? themeKey : 'coral';
    this.theme = THEMES[this.themeKey];
    this.rails = buildRails(this.level.ctrl);
    this.rails.sRel = 0;                         // 占位，下面由 ride 回填
    this.ride = new Ride(this.rails, this.level);
    this.rails.sRel = this.ride.sRel;
    this.camMode = 'orbit';                      // orbit | chase | pov
    this.blast = 0;
    this.lead = null;
    this.cars = null;

    // 静态网格：轨道、站台、树木（风摇 + 气浪）、礁石
    this.trackData = buildTrackMesh(this.rails, this.theme);
    this.trackEx = scene.addExtra(device, 'coaster-track', this.trackData);
    this.stationData = buildStationMesh(this.rails, this.theme);
    this.stationEx = scene.addExtra(device, 'coaster-station', this.stationData);
    this.treeData = buildTreesMesh(this.rails, this.theme, GROVES);
    this.treeEx = scene.addExtra(device, 'coaster-trees', this.treeData.verts);
    this.rockData = buildRocksMesh(this.theme);
    this.rockEx = scene.addExtra(device, 'coaster-rocks', this.rockData.verts);

    // 车厢（动态顶点）：直接把 Vehicle 自己的缓冲挂进场景扩展列表，每帧 update 写入即生效
    this.vehicle = new Vehicle(device, this.theme, 3);
    this.vehicleEx = { buf: this.vehicle.buf, count: this.vehicle.count, capacity: this.vehicle.world.length };
    scene.extras.push(this.vehicleEx);
    this.splash = new Splash(device, layouts, formats);
    this.stats = { trees: this.treeData.trees.length, trackVerts: this.trackData.length / 10, treeVerts: this.treeData.verts.length / 10 };
  }

  setTheme(key) {
    if (!THEMES[key] || key === this.themeKey) return;
    this.themeKey = key; this.theme = THEMES[key];
    this.trackData = buildTrackMesh(this.rails, this.theme);
    this.scene.writeExtra(this.trackEx, this.trackData);
    this.stationData = buildStationMesh(this.rails, this.theme);
    this.scene.writeExtra(this.stationEx, this.stationData);
    this.treeData = buildTreesMesh(this.rails, this.theme, GROVES);
    this.scene.writeExtra(this.treeEx, this.treeData.verts);
    this.rockData = buildRocksMesh(this.theme);
    this.scene.writeExtra(this.rockEx, this.rockData.verts);
    this.vehicle.setTheme(this.theme);
  }

  reset() { this.ride.reset(); this.prevLeadY = null; }
  launch() { this.ride.go(); }

  update(dt, time) {
    const queue = this.device.queue;
    this.ride.update(dt);
    this.cars = this.vehicle.update(this.rails, this.ride.s, queue);
    const lead = this.cars[0];
    this.lead = lead;

    // 水花事件
    for (const ev of this.ride.events) {
      if (ev.type === 'enter') this.splash.crown(lead.p[0], lead.p[2], lead.t[0], lead.t[2], 0.6 + ev.v * 0.05, 220);
      else if (ev.type === 'exit') {
        this.splash.crown(lead.p[0], lead.p[2], lead.t[0], lead.t[2], 0.7 + ev.v * 0.055, 170);
        this.splash.burst(lead.p[0], 0.25, lead.p[2], lead.t[0], lead.t[2], ev.v, 110);
      }
    }
    if (dt > 0 && this.ride.state === 'run') {
      const p = lead.p, v = this.ride.v;
      if (p[1] < -0.3) this.splash.bubbles(p[0], p[1], p[2], lead.t[0], lead.t[2], v);
      else if (p[1] < 0.45) this.splash.spray(p[0], p[1] + 0.12, p[2], lead.t[0], lead.t[2], v, 3);
    }
    // 气浪强度（给树木着色器）
    const target = this.ride.state === 'run' ? Math.min(1.3, this.ride.v / 15) : 0;
    const k = dt > 0 ? Math.min(1, dt * 6) : 0;
    this.blast += (target - this.blast) * k;
    this.splash.step(dt);
  }

  /* 相机确定后调用：生成水花公告板四边形 */
  buildSplash(cam, dt) {
    const dir = norm(sub(cam.target, cam.eye));
    const right = norm(cross(dir, [0, 1, 0]));
    const up = cross(right, dir);
    this.splash.build(dir, up, this.device.queue);
  }

  camera() {
    if (this.camMode === 'orbit' || !this.cars) return null;
    const lead = this.cars[0], p = lead.p, t = lead.t, n = lead.n;
    if (this.camMode === 'chase') {
      const eye = [p[0] - t[0] * 11.5 + n[0] * 4.4, p[1] - t[1] * 11.5 + n[1] * 4.4 + 1.0, p[2] - t[2] * 11.5 + n[2] * 4.4];
      const g = terrainHeight(eye[0], eye[2]) + 0.45;
      if (eye[1] < g) eye[1] = g;
      // 列车已出水时相机不留在水下，避免镜头在出入水瞬间被水下滤镜整屏染色
      if (p[1] > 0.15 && eye[1] < 0.55) eye[1] = 0.55;
      return { eye, target: [p[0] + t[0] * 5.5, p[1] + t[1] * 5.5 + 0.7, p[2] + t[2] * 5.5] };
    }
    // pov：eye 抬高并前移到座椅靠背之前，避免头枕挡住画面
    const eye = [p[0] + n[0] * 1.78 + t[0] * 0.5, p[1] + n[1] * 1.78 + t[1] * 0.5, p[2] + n[2] * 1.78 + t[2] * 0.5];
    return { eye, target: [p[0] + t[0] * 14 + n[0] * 0.9, p[1] + t[1] * 14 + n[1] * 0.9 + 0.2, p[2] + t[2] * 14 + n[2] * 0.9] };
  }

  drawSplash(pass) { this.splash.draw(pass); }

  /* 给 UI 的遥测（含列车尾部位置） */
  telemetry() {
    const tm = this.ride.telemetry(this.rails);
    tm.blast = this.blast;
    tm.cars = this.cars?.length ?? 0;
    return tm;
  }
}