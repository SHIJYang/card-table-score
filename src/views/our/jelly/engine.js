/* 果冻港湾 · WebGPU 港湾场景引擎
 * 由资料库单页 demo 移植而来：对外只暴露 mountJellyHarbor()，
 * 返回的销毁函数负责停帧、解绑窗口监听、关闭音频上下文。
 */

export function mountJellyHarbor() {
  /* 卸载清道夫：动画帧、窗口监听、音频上下文都挂在这里 */
  const ac = new AbortController();
  const on = (target, type, fn, opts) =>
    target.addEventListener(type, fn, Object.assign({}, opts, { signal: ac.signal }));
  const cleanups = [];
  let rafId = 0;
  let disposed = false;

/* ---- 1. 核心模拟（无 DOM / 无 GPU） ---- */
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
  const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
  const wrapAngle = (a) => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };
  const angleLerp = (a, b, t) => a + wrapAngle(b - a) * t;

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash2(x, y) {
    let h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    return h - Math.floor(h);
  }
  function noise2(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
    return lerp(lerp(a, b, u), lerp(c, d, u), v);
  }

  /* ------------------------------------------------------------------ */
  /* 布局                                                                */
  /* ------------------------------------------------------------------ */
  const L = {
    half: 2.6,
    waterY: -0.55,
    seabedY: -1.78,
    bottomY: -2.35,
    quayY: 0,
    shipLen: 1.72,
    shipBeam: 0.44,
    deckY: 0.36,
    berth: { x: -1.12, z: 0.02 },
    craneRail: { z0: -0.98, z1: -0.66, x0: -2.24, x1: -0.28 },
    jetty: { x0: 1.70, x1: 2.04, z0: -0.74, z1: 0.88, y: 0.045 },
    market: { x: 1.35, z: -1.35, w: 0.74, d: 0.46 },
    lighthouse: { x: 2.37, z: 1.22 },
    breakwater: { x: 2.33, z0: -0.78, z1: 1.44, r: 0.27 },
    tugHome: { x: 1.10, z: -0.20 },
    ringHome: { x: 0.94, z: -0.90 },
    shipPath: [
      [-1.04, 0.26], [-0.35, 0.42], [0.15, 0.82], [0.45, 1.35], [0.10, 1.95],
      [-0.80, 2.05], [-1.60, 1.55], [-1.95, 0.90], [-1.75, 0.40], [-1.38, 0.26]
    ],
    sailboats: [{ x: 0.95, z: 0.82, h: -0.5, color: '#d8e4e6', stripe: '#3f6f86' }, { x: 1.12, z: 1.72, h: -1.2, color: '#e9e1cf', stripe: '#b0522d' }],
    buoys: [{ x: -2.45, z: 1.55, color: '#e0b24a' }, { x: 0.88, z: 2.24, color: '#e0b24a' }, { x: 1.78, z: 2.02, color: '#4f8a5c' }, { x: -0.35, z: 1.05, color: '#e0b24a' }, { x: 1.95, z: 0.15, color: '#4f8a5c' }],
    palettes: {
      seaglass: { name: '海玻璃', shallow: [0.07, 0.38, 0.40], deep: [0.01, 0.09, 0.15], foam: [0.93, 0.97, 0.94], strata: ['#d07a72', '#7fbfa8', '#e3c48f', '#cf8f63', '#a97f97'] },
      blueberry: { name: '蓝莓', shallow: [0.22, 0.31, 0.62], deep: [0.03, 0.07, 0.26], foam: [0.90, 0.93, 0.99], strata: ['#a58fc4', '#8fa8cf', '#e6d2b0', '#c79fb8', '#9aa8c9'] },
      lime: { name: '青柠', shallow: [0.40, 0.60, 0.25], deep: [0.08, 0.22, 0.12], foam: [0.95, 0.98, 0.88], strata: ['#b9cc7a', '#8fc7a0', '#e6d9a0', '#d9b07a', '#a8b98a'] }
    }
  };

  function edgeZ(x) { return lerp(-0.60, -0.72, smoothstep(0.18, 0.52, x)); }

  function terrainHeight(x, z) {
    const edge = edgeZ(x);
    let h;
    if (z <= edge) {
      h = 0;
      const hill = smoothstep(-1.86, -2.52, z);
      h += hill * 0.66;
      h += 0.075 * smoothstep(-2.02, -2.07, z);
      h += 0.075 * smoothstep(-2.20, -2.25, z);
      h += (noise2(x * 6 + 3, z * 6) - 0.5) * 0.018 * hill;
      // 渔港码头略低一点的鹅卵石岸线
      if (x > 0.34) h -= 0.015 * smoothstep(-1.9, -1.2, z);
    } else {
      const d = z - edge;
      const deep = -1.74 + (noise2(x * 4 + 7, z * 4) - 0.5) * 0.06;
      h = lerp(0, deep, smoothstep(0.015, 0.30, d));
      // 防波堤石堆
      const tx = clamp(1 - Math.abs(x - L.breakwater.x) / 0.31, 0, 1);
      const tz = smoothstep(-0.82, -0.52, z) * (1 - smoothstep(1.36, 1.62, z));
      const mound = -1.74 + 2.06 * Math.pow(tx, 1.55) * tz;
      if (mound > h) h = mound;
    }
    // 前左角的小岩岬，让正面的土壤剖面可见
    const hd = Math.hypot(x + 2.38, z - 2.28);
    if (hd < 0.56) {
      const mound = 0.36 * Math.pow(1 - hd / 0.56, 1.25) - 0.14;
      if (mound > h) h = mound;
    }
    return h;
  }

  function isWaterAt(x, z, level) {
    return Math.abs(x) <= L.half && Math.abs(z) <= L.half && terrainHeight(x, z) < (level === undefined ? L.waterY : level) - 0.03;
  }

  /* ------------------------------------------------------------------ */
  /* 浅水模拟：交错网格                                                   */
  /* ------------------------------------------------------------------ */
  class WaterSim {
    constructor(harbor) {
      this.harbor = harbor;
      this.N = 64;
      this.size = 5.2;
      this.dx = this.size / this.N;
      this.h = new Float32Array(this.N * this.N);
      this.u = new Float32Array(this.N * (this.N + 1));
      this.v = new Float32Array(this.N * (this.N + 1));
      this.mask = new Uint8Array(this.N * this.N);
      this.foam = new Float32Array(this.N * this.N);
      this.shore = new Float32Array(this.N * this.N);
      this.tex = new Float32Array(this.N * this.N * 4);
      this.impulseTimer = 0;
      this.build();
    }
    cellX(i) { return -L.half + (i + 0.5) * this.dx; }
    cellZ(j) { return -L.half + (j + 0.5) * this.dx; }
    build() {
      const n = this.N;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const a = j * n + i;
        this.mask[a] = terrainHeight(this.cellX(i), this.cellZ(j)) < L.waterY - 0.02 ? 1 : 0;
        this.h[a] = 0; this.foam[a] = 0;
      }
      // 到岸距离（简单 BFS）
      const dist = new Float32Array(n * n).fill(99);
      const q = [];
      for (let a = 0; a < n * n; a++) if (!this.mask[a]) { dist[a] = 0; q.push(a); }
      let qi = 0;
      while (qi < q.length) {
        const a = q[qi++]; const i = a % n, j = (a / n) | 0;
        const d = dist[a] + 1;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const ni = i + di, nj = j + dj;
          if (ni < 0 || nj < 0 || ni >= n || nj >= n) continue;
          const b = nj * n + ni;
          if (dist[b] > d) { dist[b] = d; q.push(b); }
        }
      }
      for (let a = 0; a < n * n; a++) {
        this.shore[a] = this.mask[a] ? clamp(1 - (dist[a] - 1) / 6, 0, 1) : 0;
      }
    }
    idx(i, j) { return j * this.N + i; }
    heightAt(x, z) {
      const n = this.N;
      const fx = (x + L.half) / this.dx - 0.5;
      const fz = (z + L.half) / this.dx - 0.5;
      if (fx < -1 || fz < -1 || fx > n || fz > n) return 0;
      const i0 = clamp(Math.floor(fx), 0, n - 1), j0 = clamp(Math.floor(fz), 0, n - 1);
      const i1 = Math.min(i0 + 1, n - 1), j1 = Math.min(j0 + 1, n - 1);
      const tx = clamp(fx - i0, 0, 1), tz = clamp(fz - j0, 0, 1);
      const h00 = this.h[this.idx(i0, j0)], h10 = this.h[this.idx(i1, j0)];
      const h01 = this.h[this.idx(i0, j1)], h11 = this.h[this.idx(i1, j1)];
      return lerp(lerp(h00, h10, tx), lerp(h01, h11, tx), tz);
    }
    velocityAt(x, z) {
      const i = clamp(Math.floor((x + L.half) / this.dx), 0, this.N - 1);
      const j = clamp(Math.floor((z + L.half) / this.dx), 0, this.N - 1);
      const a = this.idx(i, j);
      return [this.u[j * (this.N + 1) + i], this.v[j * (this.N + 1) + i], this.foam[a]];
    }
    addFoam(x, z, amount, radius) {
      const n = this.N, dx = this.dx;
      const ci = Math.round((x + L.half) / dx - 0.5), cj = Math.round((z + L.half) / dx - 0.5);
      const r = Math.max(1, Math.ceil(radius / dx));
      for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
        if (i < 0 || j < 0 || i >= n || j >= n) continue;
        const a = this.idx(i, j); if (!this.mask[a]) continue;
        const d = Math.hypot(this.cellX(i) - x, this.cellZ(j) - z);
        if (d > radius) continue;
        this.foam[a] = Math.min(1.2, this.foam[a] + amount * (1 - d / radius));
      }
    }
    splash(x, z, amp, radius, foam) {
      const n = this.N, dx = this.dx;
      const ci = Math.round((x + L.half) / dx - 0.5), cj = Math.round((z + L.half) / dx - 0.5);
      const r = Math.max(1, Math.ceil(radius / dx));
      for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
        if (i < 0 || j < 0 || i >= n || j >= n) continue;
        const a = this.idx(i, j); if (!this.mask[a]) continue;
        const ddx = this.cellX(i) - x, ddz = this.cellZ(j) - z;
        const d = Math.hypot(ddx, ddz);
        if (d > radius) continue;
        const fall = Math.cos((d / radius) * Math.PI * 0.5);
        this.h[a] = clamp(this.h[a] + amp * fall, -0.12, 0.12);
        const inv = 1 / Math.max(0.02, d);
        this.u[j * (n + 1) + i] += ddx * inv * amp * 2.2 * fall;
        this.v[j * (n + 1) + i] += ddz * inv * amp * 2.2 * fall;
      }
      if (foam) this.addFoam(x, z, foam, radius * 1.15);
    }
    step(dt) {
      const n = this.N, dx = this.dx, g = 9.8, H = 1.18;
      const hb = this.harbor;
      const sub = 2;
      const sdt = Math.min(dt / sub, 1 / 120);
      const damp = Math.pow(hb.settings.damping, sdt * 60);
      const stiff = lerp(0.75, 1.35, hb.settings.stiffness);
      const gx = -g * Math.sin(hb.tilt.z) * 1.15;
      const gz = g * Math.sin(hb.tilt.x) * 1.15;
      for (let s = 0; s < sub; s++) {
        for (let j = 0; j < n; j++) {
          const row = j * (n + 1);
          for (let i = 1; i < n; i++) {
            const a = j * n + i, b = a - 1;
            if (this.mask[a] && this.mask[b]) {
              this.u[row + i] = (this.u[row + i] + (-g * stiff * (this.h[a] - this.h[b]) / dx + gx) * sdt) * damp;
            } else this.u[row + i] = 0;
          }
        }
        for (let j = 1; j < n; j++) for (let i = 0; i < n; i++) {
          const a = j * n + i, b = a - n;
          if (this.mask[a] && this.mask[b]) {
            this.v[j * n + i] = (this.v[j * n + i] + (-g * stiff * (this.h[a] - this.h[b]) / dx + gz) * sdt) * damp;
          } else this.v[j * n + i] = 0;
        }
        const tension = 0.012 * hb.settings.stiffness;
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
          const a = j * n + i; if (!this.mask[a]) continue;
          const div = (this.u[j * (n + 1) + i + 1] - this.u[j * (n + 1) + i] + this.v[(j + 1) * n + i] - this.v[j * n + i]) / dx;
          let h = this.h[a] - sdt * H * div;
          const hl = i > 0 && this.mask[a - 1] ? this.h[a - 1] : h;
          const hr = i < n - 1 && this.mask[a + 1] ? this.h[a + 1] : h;
          const hd = j > 0 && this.mask[a - n] ? this.h[a - n] : h;
          const hu = j < n - 1 && this.mask[a + n] ? this.h[a + n] : h;
          h += tension * (hl + hr + hd + hu - 4 * h);
          this.h[a] = clamp(h, -0.12, 0.12);
        }
      }
      // 环境微澜
      this.impulseTimer -= dt;
      if (this.impulseTimer <= 0) {
        this.impulseTimer = 0.55 + Math.random() * 1.1;
        const x = -2.2 + Math.random() * 4.6, z = -0.3 + Math.random() * 2.7;
        if (isWaterAt(x, z)) this.splash(x, z, 0.006 + Math.random() * 0.005, 0.14, 0.02);
      }
      // 封闭外边界，避免体积从方块边缘漏出
      for (let j = 0; j < n; j++) { this.u[j * (n + 1)] = 0; this.u[j * (n + 1) + n] = 0; }
      for (let i = 0; i < n; i++) { this.v[i] = 0; }
      // 缓慢校正平均水位（潮位由外部单独处理）
      let sum = 0, cnt = 0;
      for (let a = 0; a < n * n; a++) if (this.mask[a]) { sum += this.h[a]; cnt++; }
      if (cnt) {
        const mean = sum / cnt;
        const corr = mean * Math.min(0.12, dt * 1.2);
        for (let a = 0; a < n * n; a++) if (this.mask[a]) this.h[a] -= corr;
      }
      // 泡沫衰减
      const decay = Math.pow(0.972, dt * 60);
      for (let a = 0; a < n * n; a++) this.foam[a] *= decay;
      this.updateTexture();
    }
    updateTexture() {
      const n = this.N, t = this.tex;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const a = j * n + i, o = a * 4;
        const sp = Math.hypot(this.u[j * (n + 1) + i], this.v[j * n + i]);
        let hs = this.h[a];
        if (this.mask[a]) {
          const hl = i > 0 && this.mask[a - 1] ? this.h[a - 1] : hs;
          const hr = i < n - 1 && this.mask[a + 1] ? this.h[a + 1] : hs;
          const hd = j > 0 && this.mask[a - n] ? this.h[a - n] : hs;
          const hu = j < n - 1 && this.mask[a + n] ? this.h[a + n] : hs;
          hs = hs * 0.36 + (hl + hr + hd + hu) * 0.16;
        }
        t[o] = this.mask[a] ? hs : 0;
        t[o + 1] = this.foam[a];
        t[o + 2] = this.shore[a];
        t[o + 3] = sp;
      }
    }
    maxHeight() {
      let m = 0; for (let a = 0; a < this.h.length; a++) m = Math.max(m, Math.abs(this.h[a])); return m;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 港口                                                                */
  /* ------------------------------------------------------------------ */
  class Harbor {
    constructor(opts = {}) {
      this.seed = opts.seed || 20261204;
      this.reducedMotion = !!opts.reducedMotion;
      this.reset();
    }

    reset() {
      this.rand = mulberry32(this.seed);
      this.time = 0;
      this.paused = false;
      this.stats = { moved: 0, trips: 0, feeds: 0 };
      this.settings = { stiffness: 0.62, damping: 0.992, tide: 0, tideTarget: 0, sound: false, reduced: this.reducedMotion };
      this.paletteName = 'seaglass';
      this.palette = L.palettes.seaglass;
      this.tilt = { x: 0, z: 0, vx: 0, vz: 0, tx: 0, tz: 0 };
      this.jelly = { sx: 0, sz: 0, vsx: 0, vsz: 0, sq: 0, vsq: 0 };
      this.phase = 'work'; this.phaseT = 0; this.cycle = 0;
      this.departRequested = false; this.returnRequested = false;
      this.hornAt = -99; this.lastHorn = -99;
      this.events = [];
      this.pointerWater = { x: 0, z: 0, active: false };
      this.water = new WaterSim(this);
      this.ship = {
        x: L.berth.x, z: L.berth.z, heading: 0, heave: 0, pitch: 0, roll: 0,
        pathT: 0, speed: 0, mode: 'berth', docked: true
      };
      this.tug = {
        x: L.tugHome.x, z: L.tugHome.z, heading: Math.PI, heave: 0, state: 'home',
        line: false, timer: 0, target: { x: L.tugHome.x, z: L.tugHome.z }
      };
      this.cranes = [
        { id: 'A', color: '#b9503c', x: -1.52, tx: -1.52, trolleyZ: -1.2, spreaderY: 0.56, boom: 0, targetBoom: 0, move: null, carrying: null, active: false, parked: true },
        { id: 'B', color: '#3f5f8a', x: -0.76, tx: -0.76, trolleyZ: -1.2, spreaderY: 0.56, boom: 0, targetBoom: 0, move: null, carrying: null, active: false, parked: true }
      ];
      this.boats = L.sailboats.map((b, i) => ({ ...b, heave: 0, roll: 0, phase: i * 1.7 }));
      this.fishing = [
        { x: 1.52, z: 0.06, heading: Math.PI * 0.52, heave: 0, roll: 0, phase: 0.4 },
        { x: 1.54, z: 0.56, heading: Math.PI * 0.48, heave: 0, roll: 0, phase: 2.2 }
      ];
      this.buoys = L.buoys.map((b, i) => ({ ...b, heave: 0, phase: i * 0.9 }));
      this.ring = {
        x: L.ringHome.x, z: L.ringHome.z, y: 0.07, vx: 0, vz: 0, held: false, spin: 0, angle: 0.4, inWater: false
      };
      this.fish = [];
      this.gulls = [];
      this.jellies = [];
      this.bubbles = [];
      this.particles = [];
      this.feed = [];
      this.containers = [];
      this.yardStacks = [];
      this.shipSlots = [];
      this.moves = [];
      this.moveIndex = 0;
      this.craneMoveCount = 0;
      this.buildContainers();
      this.buildLife();
      this.buildMoves();
    }

    /* ---------------- 集装箱 ---------------- */
    buildContainers() {
      const colors = ['#b34b3f', '#c98a3c', '#3f7d78', '#35506e', '#8fae8a', '#e2d3b4', '#a35a3d', '#c98b96', '#5b6670', '#9aae5e'];
      let id = 0;
      const mk = (kind, color) => ({ id: id++, kind, color, state: 'active', w: 0.225, h: 0.09, d: 0.086 });
      // 堆场：9 列 × 4 排，高度 2–4
      for (let row = 0; row < 5; row++) {
        for (let col = 0; col < 9; col++) {
          const x = -2.38 + col * 0.252;
          const z = -1.90 + row * 0.145;
          const height = 2 + ((col * 7 + row * 3) % 3);
          const stack = { x, z, list: [] };
          for (let lv = 0; lv < height; lv++) {
            const c = mk('yard', colors[(col + row * 3 + lv) % colors.length]);
            c.stack = stack; c.level = lv;
            stack.list.push(c); this.containers.push(c);
          }
          this.yardStacks.push(stack);
        }
      }
      // 船上：6 bay × 4 col × 2 tier
      for (let bay = 0; bay < 6; bay++) {
        const colArr = [];
        for (let col = 0; col < 4; col++) {
          const tierArr = [];
          for (let tier = 0; tier < 2; tier++) {
            const c = mk('ship', colors[(bay * 2 + col + tier * 3) % colors.length]);
            c.bay = bay; c.col = col; c.tier = tier;
            tierArr.push(c); this.containers.push(c);
          }
          colArr.push(tierArr);
        }
        this.shipSlots.push(colArr);
      }
    }

    shipSlotLocal(bay, col, tier) {
      return { x: (bay - 2.5) * 0.255, y: L.deckY + tier * 0.092 + 0.046, z: (col - 1.5) * 0.088 };
    }
    shipToWorld(lx, ly, lz) {
      const s = this.ship, c = Math.cos(s.heading), sn = Math.sin(s.heading);
      return { x: s.x + lx * c - lz * sn, y: this.waterLevel() + s.heave + ly, z: s.z + lx * sn + lz * c };
    }
    containerWorld(c) {
      if (c.kind === 'ship' && c.state === 'active') {
        const l = this.shipSlotLocal(c.bay, c.col, c.tier);
        const w = this.shipToWorld(l.x, l.y, l.z);
        return { ...w, heading: this.ship.heading };
      }
      if (c.kind === 'yard') {
        return { x: c.stack.x, y: 0.025 + c.level * 0.092 + 0.046, z: c.stack.z, heading: 0 };
      }
      return { x: c.stack ? c.stack.x : 0, y: 0, z: c.stack ? c.stack.z : 0, heading: 0 };
    }

    buildMoves() {
      // 4 次卸船 + 4 次装船，交替交给两台岸桥
      const plan = [
        { dir: 'unload', bay: 1, col: 1, tier: 1, stack: [4, 0] },
        { dir: 'unload', bay: 4, col: 2, tier: 1, stack: [7, 3] },
        { dir: 'unload', bay: 2, col: 2, tier: 1, stack: [5, 1] },
        { dir: 'unload', bay: 5, col: 1, tier: 1, stack: [8, 2] },
        { dir: 'load', bay: 1, col: 1, tier: 1, stack: [3, 1] },
        { dir: 'load', bay: 4, col: 2, tier: 1, stack: [6, 2] },
        { dir: 'load', bay: 2, col: 2, tier: 1, stack: [5, 0] },
        { dir: 'load', bay: 5, col: 1, tier: 1, stack: [8, 1] }
      ];
      const startA = [0, 5.6, 11.2, 16.8];
      const startB = [2.8, 8.4, 14.0, 19.6];
      this.moves = plan.map((p, i) => {
        const crane = i % 2 === 0 ? 0 : 1;
        return {
          ...p, index: i, crane,
          start: (crane === 0 ? startA[i >> 1] : startB[i >> 1]),
          dur: 5.6, progress: 0, done: false, started: false,
          container: null, pickY: 0, placeY: 0
        };
      });
      this.moveIndex = 0;
    }

    /* ---------------- 生命 ---------------- */
    buildLife() {
      const r = this.rand;
      // 鱼群
      const species = [
        { name: '鲭鱼', color: '#5f8f96', ratio: 0.55, size: 0.036 },
        { name: '鲱鱼', color: '#9db4b6', ratio: 0.3, size: 0.032 },
        { name: '隆头鱼', color: '#d4824f', ratio: 0.15, size: 0.03 }
      ];
      for (let i = 0; i < 56; i++) {
        let pick = r(), sp = species[0];
        for (const s of species) { if (pick < s.ratio) { sp = s; break; } pick -= s.ratio; }
        const x = -1.9 + r() * 3.6, z = -0.2 + r() * 2.2;
        this.fish.push({
          x, y: -1.3 + r() * 0.5, z, vx: 0, vz: 0, vy: 0,
          species: sp, size: sp.size * (0.8 + r() * 0.5), heading: r() * TAU,
          wander: r() * TAU, panic: 0, fed: 0
        });
      }
      // 海鸥
      for (let i = 0; i < 9; i++) {
        const perched = i < 3;
        this.gulls.push({
          x: -0.8 + r() * 2.4, y: 1.2 + r() * 0.6, z: -0.6 + r() * 2.0,
          vx: 0, vy: 0, vz: 0, state: perched ? 'perch' : 'fly', perch: perched ? i * 2 : null, timer: 6 + r() * 8,
          phase: r() * TAU, flap: 0.7 + r() * 0.4, heading: r() * TAU,
          dive: 0, diveTarget: null
        });
      }
      // 水母
      for (let i = 0; i < 5; i++) {
        this.jellies.push({
          x: -1.4 + r() * 2.8, y: -1.15 + r() * 0.32, z: 0.2 + r() * 1.8,
          phase: r() * TAU, drift: r() * TAU, size: 0.05 + r() * 0.025, pulse: 0
        });
      }
      // 气泡
      for (let i = 0; i < 26; i++) {
        this.bubbles.push({ x: -2.2 + r() * 4.4, y: -1.6 + r() * 0.9, z: -0.4 + r() * 2.8, r: 0.004 + r() * 0.006, speed: 0.03 + r() * 0.05, wob: r() * TAU });
      }
    }

    waterLevel() { return L.waterY + this.settings.tide; }

    /* ---------------- 主循环 ---------------- */
    update(dt) {
      dt = clamp(dt, 0, 0.05);
      if (this.paused) return;
      this.time += dt;
      this.phaseT += dt;
      this.settings.tide += (this.settings.tideTarget - this.settings.tide) * Math.min(1, dt * 1.8);
      this.updateTilt(dt);
      this.updateTimeline(dt);
      this.updateShip(dt);
      this.updateTug(dt);
      this.updateCranes(dt);
      this.updateBoats(dt);
      this.updateRing(dt);
      this.updateWater(dt);
      this.updateFish(dt);
      this.updateGulls(dt);
      this.updateJellies(dt);
      this.updateParticles(dt);
      this.updateBubbles(dt);
      this.updateCameraShake(dt);
    }

    updateTilt(dt) {
      const t = this.tilt;
      // 拖拽时目标角度；松手回弹
      const k = 26, c = 5.2;
      t.vx += (t.tx - t.x) * k * dt - t.vx * c * dt;
      t.vz += (t.tz - t.z) * k * dt - t.vz * c * dt;
      t.x = clamp(t.x + t.vx * dt, -0.16, 0.16);
      t.z = clamp(t.z + t.vz * dt, -0.16, 0.16);
      // 果冻剪切跟随倾斜，带一点延迟
      const j = this.jelly;
      const targetSx = t.z * 0.55, targetSz = -t.x * 0.55;
      j.vsx += (targetSx - j.sx) * 18 * dt - j.vsx * 3.4 * dt;
      j.vsz += (targetSz - j.sz) * 18 * dt - j.vsz * 3.4 * dt;
      j.sx += j.vsx * dt; j.sz += j.vsz * dt;
      j.vsq += (0 - j.sq) * 30 * dt - j.vsq * 4.0 * dt;
      j.sq += j.vsq * dt;
    }
    nudgeJelly(amount) {
      this.jelly.vsq += amount;
      this.jelly.vsx += amount * 0.3;
    }

    updateTimeline(dt) {
      const p = this.phase;
      if (p === 'work') {
        let allDone = true;
        for (const m of this.moves) if (!m.done) allDone = false;
        if ((allDone || this.departRequested) && this.cranes.every(c => !c.active)) {
          this.departRequested = false;
          this.setPhase('boomup');
        }
      } else if (p === 'boomup') {
        this.cranes.forEach(c => { c.targetBoom = 0.42; c.tx = c.id === 'A' ? -1.9 : -0.38; });
        if (this.phaseT > 5.0) this.setPhase('tugArrive');
      } else if (p === 'tugArrive') {
        this.tug.state = 'toBow';
        if (this.phaseT > 7.0) this.setPhase('tugPull');
      } else if (p === 'tugPull') {
        this.tug.state = 'pull';
        if (this.phaseT > 8.5) { this.tug.line = false; this.setPhase('depart'); }
      } else if (p === 'depart') {
        this.tug.state = 'return';
        if (this.phaseT > 5.0) this.setPhase('sail');
      } else if (p === 'sail') {
        const len = this.shipPathLength || 1;
        this.ship.pathT = Math.min(0.8, this.ship.pathT + (this.ship.speed * dt) / len);
        if (this.returnRequested) { this.returnRequested = false; this.setPhase('return'); }
        else if (this.ship.pathT >= 0.8) this.setPhase('return');
      } else if (p === 'return') {
        this.tug.state = 'standby';
        if (this.phaseT > 10.0) this.setPhase('berth');
      } else if (p === 'berth') {
        this.tug.state = 'return';
        if (this.phaseT > 5.0) {
          this.stats.trips++;
          this.cycle++;
          this.setPhase('work');
          this.rebuildCycle();
        }
      }
    }

    setPhase(p) {
      this.phase = p; this.phaseT = 0;
      if (p === 'work') {
        this.cranes.forEach(c => { c.targetBoom = 0; c.parked = false; });
      }
      if (p === 'depart') {
        this.ship.pathT = 0;
        this.ship.speed = 0.055;
        this.horn(true);
      }
    }

    rebuildCycle() {
      // 复位集装箱与吊装计划
      this.resetContainers();
      this.buildMoves();
      this.craneMoveCount = 0;
      this.ship.pathT = 0;
      this.ship.x = L.berth.x; this.ship.z = L.berth.z; this.ship.heading = 0;
      this.ship.docked = true;
      this.tug.x = L.tugHome.x; this.tug.z = L.tugHome.z; this.tug.heading = Math.PI; this.tug.state = 'home';
    }

    resetContainers() {
      this.containers = [];
      this.yardStacks = [];
      this.shipSlots = [];
      this.buildContainers();
    }

    /* ---------------- 船 ---------------- */
    updateShip(dt) {
      const s = this.ship;
      if (this.phase === 'sail') {
        s.docked = false;
        const pt = this.sampleShipPath(s.pathT);
        const prev = this.sampleShipPath(Math.max(0, s.pathT - 0.008));
        s.x = pt.x; s.z = pt.z;
        const target = Math.atan2(pt.z - prev.z, pt.x - prev.x);
        s.heading = angleLerp(s.heading, target, Math.min(1, dt * 2.6));
        s.speed = 0.19;
      } else if (this.phase === 'depart') {
        s.docked = false;
        const accel = smoothstep(0, 1, this.phaseT / 5.0);
        s.speed = lerp(0.055, 0.19, accel);
        s.pathT = Math.min(0.8, s.pathT + (s.speed * dt) / this.shipPathLength);
        const pt = this.sampleShipPath(s.pathT);
        const prev = this.sampleShipPath(Math.max(0, s.pathT - 0.006));
        s.x = pt.x; s.z = pt.z;
        const target = Math.atan2(pt.z - prev.z, pt.x - prev.x);
        s.heading = angleLerp(s.heading, target, Math.min(1, dt * 3.2));
      } else if (this.phase === 'return') {
        const k = smoothstep(0, 1, this.phaseT / 10.0);
        s.x = lerp(s.x, L.berth.x, Math.min(1, dt * 1.3 * (0.4 + k)));
        s.z = lerp(s.z, L.berth.z, Math.min(1, dt * 1.3 * (0.4 + k)));
        s.heading = angleLerp(s.heading, 0, Math.min(1, dt * 1.1));
        s.docked = k > 0.86;
      } else if (this.phase === 'tugPull') {
        const k = smoothstep(0, 1, this.phaseT / 8.5);
        s.heading = 0.26 * k;
        s.z = L.berth.z + 0.24 * k;
        s.x = L.berth.x + 0.08 * k;
      } else if (this.phase === 'work' || this.phase === 'boomup' || this.phase === 'berth') {
        s.x = L.berth.x; s.z = L.berth.z; s.heading = 0;
        s.speed = lerp(s.speed, 0, Math.min(1, dt * 2.5));
      }
      if (this.phase === 'return') s.speed = lerp(s.speed, 0.03, Math.min(1, dt * 0.8));
      // 浮态：多点采样
      const wl = this.waterLevel();
      const c = Math.cos(s.heading), sn = Math.sin(s.heading);
      const hb = this.water.heightAt(s.x + c * 0.68, s.z + sn * 0.68);
      const hs = this.water.heightAt(s.x - c * 0.68, s.z - sn * 0.68);
      const hp = this.water.heightAt(s.x - sn * 0.2, s.z + c * 0.2);
      const hst = this.water.heightAt(s.x + sn * 0.2, s.z - c * 0.2);
      const heave = (hb + hs + hp + hst) * 0.5 + wl;
      s.heave = lerp(s.heave, heave - wl, Math.min(1, dt * 4.0));
      const pitchT = Math.atan2(hb - hs, 1.36) * 0.7;
      const rollT = -Math.atan2(hp - hst, 0.44) * 0.55;
      s.pitch = lerp(s.pitch, pitchT, Math.min(1, dt * 3));
      s.roll = lerp(s.roll, rollT, Math.min(1, dt * 3));
      if (this.phase === 'sail' || this.phase === 'depart') {
        const sp = Math.hypot(s.x - (s.px || s.x), s.z - (s.pz || s.z)) / Math.max(dt, 1e-4);
        s.speed = lerp(s.speed, sp, 0.2);
      }
      s.px = s.x; s.pz = s.z;
    }

    sampleShipPath(t) {
      const pts = L.shipPath, n = pts.length;
      t = ((t % 1) + 1) % 1;
      const f = t * n, i = Math.floor(f), u = f - i;
      const p0 = pts[(i - 1 + n) % n], p1 = pts[i % n], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
      const u2 = u * u, u3 = u2 * u;
      const cr = (a, b, c, d) => 0.5 * ((2 * b) + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u2 + (-a + 3 * b - 3 * c + d) * u3);
      return { x: cr(p0[0], p1[0], p2[0], p3[0]), z: cr(p0[1], p1[1], p2[1], p3[1]) };
    }
    get shipPathLength() {
      if (this._pathLen) return this._pathLen;
      let len = 0, prev = this.sampleShipPath(0);
      for (let i = 1; i <= 160; i++) { const p = this.sampleShipPath(i / 160); len += Math.hypot(p.x - prev.x, p.z - prev.z); prev = p; }
      this._pathLen = len; return len;
    }
    sailProgress() {
      if (this.phase !== 'sail') return 0;
      return clamp(this.ship.pathT, 0, 1);
    }

    /* ---------------- 拖船 ---------------- */
    updateTug(dt) {
      const t = this.tug;
      let tx = t.x, tz = t.z, speed = 0.42;
      if (t.state === 'toBow') {
        tx = -0.12; tz = 0.62;
        if (Math.hypot(t.x - tx, t.z - tz) < 0.12) t.state = 'hold';
      } else if (t.state === 'pull') {
        const k = smoothstep(0, 1, this.phaseT / 8.5);
        tx = -0.12; tz = lerp(0.62, 0.82, k);
        speed = 0.26;
        t.line = true;
      } else if (t.state === 'return') {
        tx = L.tugHome.x; tz = L.tugHome.z;
        t.line = false;
      } else if (t.state === 'standby') {
        tx = -1.05; tz = 0.62;
        speed = 0.5;
      } else if (t.state === 'home' || t.state === 'hold') {
        tx = t.x; tz = t.z;
      }
      if (t.state !== 'hold' && t.state !== 'home') {
        const dx = tx - t.x, dz = tz - t.z, d = Math.hypot(dx, dz);
        if (d > 0.015) {
          const step = Math.min(d, speed * dt);
          t.x += dx / d * step; t.z += dz / d * step;
          t.heading = angleLerp(t.heading, Math.atan2(dz, dx), Math.min(1, dt * 3.2));
        }
        if (t.state === 'return' && d < 0.06) t.state = 'home';
        if (t.state === 'toBow' && d < 0.08) t.state = 'hold';
      }
      const wl = this.waterLevel();
      t.heave = lerp(t.heave, this.water.heightAt(t.x, t.z) * 0.8, Math.min(1, dt * 5));
      t.y = wl + t.heave;
      if (t.state === 'pull') {
        this.water.addFoam(t.x, t.z + 0.1, 0.22, 0.16);
        this.water.splash(t.x, t.z + 0.12, 0.004, 0.08, 0.06);
      }
    }

    /* ---------------- 岸桥 ---------------- */
    updateCranes(dt) {
      for (let ci = 0; ci < 2; ci++) {
        const c = this.cranes[ci];
        c.boom = lerp(c.boom, c.targetBoom, Math.min(1, dt * 2.4));
        const move = this.moves.find(m => m.crane === ci && m.started && !m.done);
        if (move) {
          c.active = true;
          c.move = move;
          this.animateMove(c, move, dt);
        } else {
          c.active = false; c.move = null;
          c.carrying = null;
          // 空闲时让位：两台岸桥保持安全间距
          const other = this.cranes[1 - ci];
          if (Math.abs(c.tx - other.tx) < 0.26 && Math.abs(c.x - other.x) < 0.26) {
            c.tx = c.x < other.x ? other.x - 0.4 : other.x + 0.4;
            c.tx = clamp(c.tx, L.craneRail.x0, L.craneRail.x1);
          }
          const dx = c.tx - c.x;
          c.x += clamp(dx, -0.42 * dt, 0.42 * dt);
          if (c.boom > 0.2) c.trolleyZ = lerp(c.trolleyZ, -1.15, Math.min(1, dt * 1.5));
          c.spreaderY = lerp(c.spreaderY, 0.56, Math.min(1, dt * 2));
        }
      }
      // 启动待执行的吊装
      for (const m of this.moves) {
        if (!m.started && this.phase === 'work' && !this.departRequested && this.phaseT >= m.start + 1.4) {
          this.startMove(m);
        }
      }
    }

    startMove(m) {
      const crane = this.cranes[m.crane];
      if (crane.active) return;
      let container = null;
      if (m.dir === 'unload') {
        container = this.shipSlots[m.bay][m.col][m.tier];
        if (!container) return;
        this.shipSlots[m.bay][m.col][m.tier] = null;
      } else {
        const [col, row] = m.stack;
        const stack = this.yardStacks[row * 9 + col];
        container = stack.list.pop();
        if (!container) return;
      }
      container.state = 'carried';
      const src = this.containerWorld(container);
      const dst = this.moveDest(m, container);
      m.container = container;
      m.started = true;
      m.progress = 0;
      m.srcPos = src; m.dstPos = dst;
      m.pickY = src.y + 0.05;
      m.placeY = dst.y + 0.05;
      m.craneStartX = crane.x;
      m.craneDestX = clamp(dst.x, L.craneRail.x0, L.craneRail.x1);
      crane.carrying = null;
      this.moveIndex = Math.max(this.moveIndex, m.index + 1);
    }

    moveDest(m, container) {
      if (m.dir === 'unload') {
        const [col, row] = m.stack;
        const stack = this.yardStacks[row * 9 + col];
        container.kind = 'yard'; container.stack = stack; container.level = stack.list.length;
        return { x: stack.x, y: 0.025 + container.level * 0.092 + 0.046, z: stack.z, heading: 0 };
      }
      const slot = this.shipSlotLocal(m.bay, m.col, m.tier);
      const w = this.shipToWorld(slot.x, slot.y, slot.z);
      container.kind = 'ship'; container.bay = m.bay; container.col = m.col; container.tier = m.tier;
      return { ...w, heading: this.ship.heading };
    }

    animateMove(c, m, dt) {
      m.progress = Math.min(1, m.progress + dt / m.dur);
      const p = m.progress;
      const src = m.srcPos, dst = m.dstPos;
      const crane = c;
      // 大车：先对位抓取，再在小车横移时走到落箱位
      const gantryT = smoothstep(0.44, 0.66, p);
      crane.x = lerp(m.craneStartX, m.craneDestX, gantryT);
      // 小车
      let tz;
      if (p < 0.20) tz = lerp(-1.15, src.z, smoothstep(0.04, 0.20, p));
      else if (p < 0.62) tz = src.z;
      else if (p < 0.78) tz = lerp(src.z, dst.z, smoothstep(0.62, 0.78, p));
      else tz = dst.z;
      crane.trolleyZ = tz;
      // 起升
      let y;
      if (p < 0.22) y = lerp(0.56, m.pickY, smoothstep(0.22, 0.36, p));
      else if (p < 0.42) y = lerp(m.pickY, 0.56, smoothstep(0.36, 0.48, p));
      else if (p < 0.70) y = 0.56;
      else if (p < 0.82) y = lerp(0.56, m.placeY, smoothstep(0.70, 0.84, p));
      else if (p < 0.90) y = m.placeY;
      else y = lerp(m.placeY, 0.56, smoothstep(0.88, 1.0, p));
      // 修正首段：从当前高度下放
      if (p < 0.22) y = lerp(0.56, m.pickY, smoothstep(0.06, 0.26, p));
      crane.spreaderY = y;
      // 抓取 / 放下
      if (p >= 0.30 && !crane.carrying) {
        crane.carrying = m.container;
        this.emit({ type: 'clunk' });
      }
      if (p >= 0.86 && crane.carrying) {
        this.placeContainer(m);
        crane.carrying = null;
      }
      if (p >= 1) {
        m.done = true;
        m.progress = 1;
        if (m.container && m.container.state === 'carried') this.placeContainer(m);
        c.active = false;
      }
    }

    placeContainer(m) {
      const c = m.container;
      if (!c || c.state !== 'carried') return;
      if (m.dir === 'unload') {
        const [col, row] = m.stack;
        const stack = this.yardStacks[row * 9 + col];
        c.kind = 'yard'; c.stack = stack; c.level = stack.list.length;
        stack.list.push(c);
      } else {
        c.kind = 'ship'; c.bay = m.bay; c.col = m.col; c.tier = m.tier;
        this.shipSlots[m.bay][m.col][m.tier] = c;
      }
      c.state = 'active';
      this.stats.moved++;
      this.craneMoveCount++;
      this.emit({ type: 'place' });
      this.nudgeJelly(0.012);
    }

    /* ---------------- 浮物 ---------------- */
    updateBoats(dt) {
      const wl = this.waterLevel();
      for (const b of this.boats) {
        b.heave = lerp(b.heave, this.water.heightAt(b.x, b.z) * 0.85, Math.min(1, dt * 4));
        const slope = this.water.heightAt(b.x + 0.2, b.z) - this.water.heightAt(b.x - 0.2, b.z);
        b.roll = lerp(b.roll, slope * 0.7 + Math.sin(this.time * 0.9 + b.phase) * 0.012, Math.min(1, dt * 3));
      }
      for (const b of this.buoys) {
        b.heave = lerp(b.heave, this.water.heightAt(b.x, b.z), Math.min(1, dt * 5));
      }
      for (const b of this.fishing) {
        b.heave = lerp(b.heave, this.water.heightAt(b.x, b.z) * 0.8, Math.min(1, dt * 4));
        b.roll = lerp(b.roll, Math.sin(this.time * 0.8 + b.phase) * 0.02, Math.min(1, dt * 3));
      }
      // 救生圈
      const r = this.ring;
      if (!r.held) {
        if (r.inWater) {
          const [u, v, foam] = this.water.velocityAt(r.x, r.z);
          r.vx += (u * 0.8 - r.vx) * Math.min(1, dt * 2.2);
          r.vz += (v * 0.8 - r.vz) * Math.min(1, dt * 2.2);
          const drag = Math.pow(0.86, dt * 60);
          r.vx *= drag; r.vz *= drag;
          r.x += r.vx * dt; r.z += r.vz * dt;
          this.collideRing();
          r.y = wl + this.water.heightAt(r.x, r.z) + 0.015;
          r.angle = Math.sin(this.time * 1.6) * 0.06;
        } else {
          r.y = 0.07;
        }
      }
      if (r.x < -2.5) { r.x = -2.5; r.vx = Math.abs(r.vx) * 0.4; }
      if (r.x > 2.5) { r.x = 2.5; r.vx = -Math.abs(r.vx) * 0.4; }
      if (r.z < -2.5) { r.z = -2.5; r.vz = Math.abs(r.vz) * 0.4; }
      if (r.z > 2.5) { r.z = 2.5; r.vz = -Math.abs(r.vz) * 0.4; }
    }

    updateRing(dt) {
      // 由 updateBoats 处理
    }

    collideRing() {
      const r = this.ring;
      // 陆地
      if (terrainHeight(r.x, r.z) > this.waterLevel() - 0.02) {
        r.x -= r.vx * 0.03; r.z -= r.vz * 0.03;
        r.vx *= -0.45; r.vz *= -0.45;
        r.inWater = false;
      }
      // 栈桥
      const j = L.jetty;
      if (r.x > j.x0 - 0.04 && r.x < j.x1 + 0.04 && r.z > j.z0 - 0.04 && r.z < j.z1 + 0.04) {
        const dl = Math.abs(r.x - j.x0), dr = Math.abs(j.x1 - r.x), dn = Math.abs(r.z - j.z0), df = Math.abs(j.z1 - r.z);
        const m = Math.min(dl, dr, dn, df);
        if (m === dl) { r.x = j.x0 - 0.04; r.vx = -Math.abs(r.vx) * 0.5; }
        else if (m === dr) { r.x = j.x1 + 0.04; r.vx = Math.abs(r.vx) * 0.5; }
        else if (m === dn) { r.z = j.z0 - 0.04; r.vz = -Math.abs(r.vz) * 0.5; }
        else { r.z = j.z1 + 0.04; r.vz = Math.abs(r.vz) * 0.5; }
        this.water.splash(r.x, r.z, 0.002, 0.05, 0.02);
      }
      // 船体 / 拖船推开
      const push = (ox, oz, rad) => {
        const dx = r.x - ox, dz = r.z - oz, d = Math.hypot(dx, dz);
        if (d < rad && d > 1e-5) {
          r.x = ox + dx / d * rad; r.z = oz + dz / d * rad;
          const vn = (r.vx * dx + r.vz * dz) / d;
          if (vn < 0) { r.vx -= 1.6 * vn * dx / d; r.vz -= 1.6 * vn * dz / d; }
        }
      };
      push(this.ship.x, this.ship.z, 0.34);
      push(this.tug.x, this.tug.z, 0.17);
      for (const b of this.boats) push(b.x, b.z, 0.16);
      for (const b of this.buoys) push(b.x, b.z, 0.05);
    }

    /* ---------------- 水 ---------------- */
    updateWater(dt) {
      const w = this.water, s = this.ship;
      w.step(dt);
      const speed = s.speed || 0;
      this.splashClock = (this.splashClock || 0) + dt;
      if (speed > 0.035 && this.splashClock > 0.075) {
        this.splashClock = 0;
        const c = Math.cos(s.heading), sn = Math.sin(s.heading);
        const bowX = s.x + c * 0.78, bowZ = s.z + sn * 0.78;
        const sternX = s.x - c * 0.78, sternZ = s.z - sn * 0.78;
        w.splash(bowX, bowZ, 0.009 * Math.min(1, speed * 3), 0.18, 0.16);
        w.addFoam(bowX, bowZ, 0.42, 0.16);
        w.addFoam(sternX, sternZ, 0.22, 0.14);
        w.splash(sternX, sternZ, 0.0035, 0.12, 0.08);
        // 船体排开的水反馈
        for (let i = -1; i <= 1; i++) {
          const px = s.x + c * i * 0.4 - sn * 0.26;
          const pz = s.z + sn * i * 0.4 + c * 0.26;
          w.addFoam(px, pz, 0.09, 0.14);
        }
      }
      if (this.tug.state === 'pull' || this.tug.state === 'toBow') {
        w.addFoam(this.tug.x, this.tug.z - 0.1, 0.18, 0.12);
      }
      if (this.pointerWater.active) {
        // 指针拖动由 app 直接调用 splash
      }
    }

    /* ---------------- 鱼 ---------------- */
    updateFish(dt) {
      const fish = this.fish, wl = this.waterLevel();
      const feed = this.feed;
      for (let i = 0; i < fish.length; i++) {
        const f = fish[i];
        let sx = 0, sz = 0, ax = 0, az = 0, cx = 0, cz = 0, n = 0;
        for (let k = 0; k < fish.length; k++) {
          if (k === i) continue;
          const g = fish[k];
          const dx = f.x - g.x, dz = f.z - g.z, d2 = dx * dx + dz * dz;
          if (d2 < 0.0036) { sx += dx; sz += dz; }
          if (d2 < 0.0289) { ax += g.vx; az += g.vz; cx += g.x; cz += g.z; n++; }
        }
        let tx = 0, tz = 0;
        if (n > 0) { tx += (ax / n - f.vx) * 0.5 + (cx / n - f.x) * 0.6; tz += (az / n - f.vz) * 0.5 + (cz / n - f.z) * 0.6; }
        f.wander += (this.rand() - 0.5) * dt * 3.2;
        tx += Math.cos(f.wander) * 0.14; tz += Math.sin(f.wander) * 0.14;
        // 躲避
        const flee = (ox, oz, rad, power) => {
          const dx = f.x - ox, dz = f.z - oz, d = Math.hypot(dx, dz);
          if (d < rad && d > 0.001) { tx += dx / d * power; tz += dz / d * power; f.panic = Math.max(f.panic, 0.6); }
        };
        flee(this.ship.x, this.ship.z, 0.55, 2.6);
        flee(this.tug.x, this.tug.z, 0.3, 2.2);
        if (this.pointerWater.active) flee(this.pointerWater.x, this.pointerWater.z, 0.42, 3.0);
        for (const b of this.boats) flee(b.x, b.z, 0.24, 1.4);
        // 食物
        let best = null, bd = 0.9;
        for (const p of feed) {
          if (p.eaten) continue;
          const d = Math.hypot(p.x - f.x, p.z - f.z);
          if (d < bd) { bd = d; best = p; }
        }
        if (best) {
          tx += (best.x - f.x) * 4.2; tz += (best.z - f.z) * 4.2;
          if (bd < 0.06) { best.eaten = true; f.fed = 2.0; }
        }
        // 边界
        if (f.x < -2.35) tx += 1.4; if (f.x > 2.35) tx -= 1.4;
        if (f.z < -0.35) tx += 1.2; if (f.z > 2.35) tz -= 1.4;
        if (terrainHeight(f.x, f.z) > wl - 0.18) { tx += (0 - f.x) * 0.15; tz += (0.8 - f.z) * 0.15; }
        const accel = 1.6;
        f.vx += (tx - f.vx * 0.8) * accel * dt;
        f.vz += (tz - f.vz * 0.8) * accel * dt;
        const maxV = f.panic > 0 ? 0.9 : 0.34;
        const sp = Math.hypot(f.vx, f.vz);
        if (sp > maxV) { f.vx = f.vx / sp * maxV; f.vz = f.vz / sp * maxV; }
        f.x += f.vx * dt; f.z += f.vz * dt;
        if (f.x < -2.42) { f.x = -2.42; f.vx = Math.abs(f.vx); }
        if (f.x > 2.42) { f.x = 2.42; f.vx = -Math.abs(f.vx); }
        if (f.z < -0.52) { f.z = -0.52; f.vz = Math.abs(f.vz); }
        if (f.z > 2.42) { f.z = 2.42; f.vz = -Math.abs(f.vz); }
        if (terrainHeight(f.x, f.z) > wl - 0.12) {
          f.x -= f.vx * dt; f.z -= f.vz * dt;
          f.vx *= -0.4; f.vz *= -0.4;
        }
        f.y += (Math.sin(this.time * 1.1 + i) * 0.02 - f.y * 0.02) * dt * 2;
        f.y = clamp(f.y, L.seabedY + 0.14, wl - 0.08);
        f.heading = Math.atan2(f.vz, f.vx);
        f.panic = Math.max(0, f.panic - dt * 0.8);
      }
      // 食物下沉
      for (const p of feed) {
        if (p.eaten) continue;
        p.y -= dt * 0.05;
        if (p.y < L.seabedY + 0.05) p.eaten = true;
        p.life -= dt;
        if (p.life <= 0) p.eaten = true;
      }
      this.feed = feed.filter(p => !p.eaten);
    }

    /* ---------------- 海鸥 ---------------- */
    gullPerches() {
      const s = this.ship, t = this.tug;
      return [
        { name: '路灯', x: 0.52, z: -0.84, y: 0.62, dynamic: null },
        { name: '路灯', x: 2.02, z: -0.86, y: 0.62, dynamic: null },
        { name: '市场屋脊', x: 1.35, z: -1.35, y: 0.38, dynamic: null },
        { name: '教堂尖塔', x: 0.52, z: -2.30, y: 1.34, dynamic: null },
        { name: '灯塔平台', x: L.lighthouse.x, z: L.lighthouse.z, y: 1.06, dynamic: null },
        { name: '岸桥 A', x: -1.52, z: -0.82, y: 0.9, dynamic: null },
        { name: '岸桥 B', x: -0.76, z: -0.82, y: 0.9, dynamic: null },
        { name: '集装箱船桅杆', x: 0, z: 0, y: 1.18, dynamic: () => this.shipToWorld(-0.18, 1.2, 0) },
        { name: '拖船', x: 0, z: 0, y: 0.3, dynamic: () => ({ x: t.x, y: (t.y || L.waterY) + 0.3, z: t.z }) },
        { name: '帆船桅顶', x: this.boats[0].x, z: this.boats[0].z, y: 0.52, dynamic: () => ({ x: this.boats[0].x, y: this.waterLevel() + this.boats[0].heave + 0.51, z: this.boats[0].z }) },
        { name: '帆船桅顶', x: this.boats[1].x, z: this.boats[1].z, y: 0.52, dynamic: () => ({ x: this.boats[1].x, y: this.waterLevel() + this.boats[1].heave + 0.51, z: this.boats[1].z }) }
      ];
    }
    perchPos(p) {
      if (p.dynamic) return p.dynamic();
      return { x: p.x, y: p.y, z: p.z };
    }

    updateGulls(dt) {
      const perches = this.gullPerches();
      const taken = new Set();
      for (const g of this.gulls) if (g.state === 'perch' && g.perch != null) taken.add(g.perch);
      for (let i = 0; i < this.gulls.length; i++) {
        const g = this.gulls[i];
        if (g.state === 'perch') {
          const pp = this.perchPos(perches[g.perch]);
          g.x = pp.x; g.y = pp.y; g.z = pp.z;
          g.heading = Math.atan2(this.ship.z - g.z, this.ship.x - g.x) + Math.sin(this.time * 0.4 + i) * 0.1;
          g.timer -= dt;
          if (g.timer <= 0) { g.state = 'fly'; g.timer = 3 + this.rand() * 5; taken.delete(g.perch); g.perch = null; g.vy = 0.3; }
          continue;
        }
        // 飞行
        let tx, ty, tz;
        if (g.state === 'dive' && g.diveTarget) {
          tx = g.diveTarget.x; ty = g.diveTarget.y; tz = g.diveTarget.z;
          g.dive -= dt;
          if (g.dive <= 0 || Math.hypot(g.x - tx, g.z - tz) < 0.08) { g.state = 'fly'; g.timer = 2; g.vy = 0.8; }
        } else {
          // 盘旋
          g.timer -= dt;
          const cx = 0.1, cz = 0.8, rad = 1.3 + (i % 3) * 0.22;
          const ang = this.time * 0.24 + i * 1.7;
          tx = cx + Math.cos(ang) * rad; tz = cz + Math.sin(ang) * rad;
          ty = 1.25 + Math.sin(this.time * 0.7 + i) * 0.16;
          if (g.timer <= 0 && g.perch == null) {
            // 找一个空栖点
            for (let p = 0; p < perches.length; p++) {
              if (!taken.has(p)) { g.perch = p; taken.add(p); break; }
            }
            if (g.perch != null) { g.state = 'toPerch'; }
            else g.timer = 2 + this.rand() * 3;
          }
        }
        if (g.state === 'toPerch' && g.perch != null) {
          const pp = this.perchPos(perches[g.perch]);
          tx = pp.x; ty = pp.y + 0.05; tz = pp.z;
          if (Math.hypot(g.x - tx, g.z - tz) < 0.05 && Math.abs(g.y - ty) < 0.06) {
            g.state = 'perch'; g.timer = 5 + this.rand() * 9; g.vx = g.vy = g.vz = 0;
            continue;
          }
        }
        const dx = tx - g.x, dy = ty - g.y, dz = tz - g.z;
        const d = Math.hypot(dx, dz) || 1;
        const acc = g.state === 'dive' ? 3.2 : 1.4;
        g.vx += (dx / d * (g.state === 'toPerch' ? 0.55 : 0.42) - g.vx) * acc * dt;
        g.vz += (dz / d * (g.state === 'toPerch' ? 0.55 : 0.42) - g.vz) * acc * dt;
        g.vy += (dy * 1.6 - g.vy) * acc * dt;
        g.x += g.vx * dt; g.z += g.vz * dt; g.y += g.vy * dt;
        g.y = clamp(g.y, 0.25, 2.2);
        g.heading = angleLerp(g.heading, Math.atan2(g.vz, g.vx), Math.min(1, dt * 4));
        g.phase += dt * (4.5 + (g.state === 'dive' ? 4 : 0)) * g.flap;
      }
    }

    scareGulls() {
      for (const g of this.gulls) {
        if (g.state === 'perch' || g.state === 'toPerch') { g.perch = null; }
        g.state = 'fly'; g.timer = 7 + this.rand() * 4; g.vy = 0.9;
      }
    }

    /* ---------------- 水母 / 气泡 / 粒子 ---------------- */
    updateJellies(dt) {
      const wl = this.waterLevel();
      for (const j of this.jellies) {
        const [u, v] = this.water.velocityAt(j.x, j.z);
        j.drift += (this.rand() - 0.5) * dt * 0.8;
        j.x += (u * 0.4 + Math.cos(j.drift) * 0.012) * dt * 2;
        j.z += (v * 0.4 + Math.sin(j.drift) * 0.012) * dt * 2;
        j.x = clamp(j.x, -2.4, 2.4); j.z = clamp(j.z, -0.3, 2.4);
        j.y = clamp(j.y + Math.sin(this.time * 0.5 + j.phase) * 0.004 * dt * 60 * 0.1, L.seabedY + 0.15, wl - 0.12);
        j.phase += dt * 1.6;
        j.pulse = 0.5 + 0.5 * Math.sin(j.phase);
      }
    }
    updateBubbles(dt) {
      for (const b of this.bubbles) {
        b.y += b.speed * dt;
        b.wob += dt * 2;
        b.x += Math.sin(b.wob) * 0.003 * dt * 60;
        if (b.y > this.waterLevel() - 0.05) {
          b.y = L.seabedY + 0.1 + this.rand() * 0.2;
          b.x = -2.2 + this.rand() * 4.4; b.z = -0.3 + this.rand() * 2.6;
        }
      }
    }
    updateParticles(dt) {
      for (const p of this.particles) {
        p.life -= dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        if (p.kind === 'steam') { p.vy += 0.12 * dt; p.vx *= 0.99; p.vz *= 0.99; p.size += dt * 0.05; }
        else if (p.kind === 'splash') { p.vy -= 1.8 * dt; }
      }
      this.particles = this.particles.filter(p => p.life > 0);
    }
    updateCameraShake() {}

    /* ---------------- 交互 ---------------- */
    splashAt(x, z, strength) {
      if (!isWaterAt(x, z, this.waterLevel())) return false;
      this.water.splash(x, z, 0.018 * strength, 0.12, 0.12);
      this.nudgeJelly(0.004 * strength);
      for (let i = 0; i < 4; i++) {
        this.particles.push({
          kind: 'splash', x, y: this.waterLevel() + 0.03, z,
          vx: (this.rand() - 0.5) * 0.5, vy: 0.25 + this.rand() * 0.25, vz: (this.rand() - 0.5) * 0.5,
          life: 0.5 + this.rand() * 0.4, maxLife: 0.9, size: 0.006 + this.rand() * 0.006
        });
      }
      return true;
    }
    horn(auto) {
      if (this.time - this.lastHorn < 0.6) return false;
      this.lastHorn = this.time; this.hornAt = this.time;
      const s = this.ship;
      const funnel = this.shipToWorld(-0.68, 1.02, 0);
      for (let i = 0; i < 14; i++) {
        this.particles.push({
          kind: 'steam', x: funnel.x + (this.rand() - 0.5) * 0.05, y: funnel.y + this.rand() * 0.05, z: funnel.z + (this.rand() - 0.5) * 0.05,
          vx: (this.rand() - 0.5) * 0.12, vy: 0.18 + this.rand() * 0.2, vz: (this.rand() - 0.5) * 0.12,
          life: 1.6 + this.rand() * 1.2, maxLife: 2.8, size: 0.02 + this.rand() * 0.02
        });
      }
      this.scareGulls();
      this.emit({ type: 'horn', auto: !!auto });
      return true;
    }
    feedFish() {
      const x = 1.86, z = 1.02;
      for (let i = 0; i < 14; i++) {
        this.feed.push({
          x: x + (this.rand() - 0.5) * 0.18, y: this.waterLevel() - 0.02, z: z + (this.rand() - 0.5) * 0.18,
          life: 14, eaten: false, phase: this.rand() * TAU
        });
      }
      this.stats.feeds++;
      for (const g of this.gulls) {
        if (this.rand() < 0.55) {
          g.state = 'dive'; g.dive = 3.2 + this.rand() * 2;
          g.diveTarget = { x: x + (this.rand() - 0.5) * 0.25, y: this.waterLevel() + 0.05, z: z + (this.rand() - 0.5) * 0.25 };
          g.perch = null;
        }
      }
      this.emit({ type: 'feed' });
      return true;
    }
    requestDepart() {
      if (this.phase === 'work') { this.departRequested = true; return 'depart'; }
      if (this.phase === 'sail') { this.returnRequested = true; return 'return'; }
      return null;
    }
    departLabel() { return this.phase === 'sail' ? '提前返港' : '提前离港'; }
    departEnabled() { return this.phase === 'work' || this.phase === 'sail'; }

    setPalette(name) {
      if (!L.palettes[name]) return;
      this.paletteName = name; this.palette = L.palettes[name];
    }
    setTide(cm) { this.settings.tideTarget = clamp(cm, -10, 10) / 100; }
    tiltBy(dx, dz) {
      this.tilt.tz = clamp(this.tilt.tz + dx * 0.0032, -0.11, 0.11);
      this.tilt.tx = clamp(this.tilt.tx + dz * 0.0032, -0.11, 0.11);
      this.nudgeJelly(0.004);
    }
    releaseTilt() { this.tilt.tx = 0; this.tilt.tz = 0; }
    grabRing() { this.ring.held = true; this.ring.inWater = false; }
    dropRing(vx, vz) {
      const r = this.ring;
      r.held = false;
      const inW = isWaterAt(r.x, r.z, this.waterLevel());
      if (inW) {
        r.inWater = true;
        r.vx = vx; r.vz = vz;
        this.water.splash(r.x, r.z, 0.008, 0.08, 0.05);
      } else {
        r.inWater = false;
        r.x = L.ringHome.x; r.z = L.ringHome.z;
      }
    }
    moveRing(x, z) { this.ring.x = clamp(x, -2.45, 2.45); this.ring.z = clamp(z, -2.45, 2.45); }

    emit(e) { this.events.push(e); }
    drainEvents() { const e = this.events; this.events = []; return e; }

    /* ---------------- 状态文本 ---------------- */
    status() {
      const p = this.phase;
      if (p === 'work') {
        const done = this.moves.filter(m => m.done).length;
        const cur = this.moves.find(m => m.started && !m.done);
        if (cur) return { text: (cur.dir === 'unload' ? '卸货中 ' : '装货中 ') + Math.min(8, done + 1) + ' / 8', pct: done / 8 };
        return { text: done >= 8 ? '吊装完成' : '岸桥就位', pct: done / 8 };
      }
      if (p === 'boomup') return { text: '吊臂升起', pct: this.phaseT / 5 };
      if (p === 'tugArrive') return { text: '拖船驶来', pct: this.phaseT / 7 };
      if (p === 'tugPull') return { text: '拖船协助离港', pct: this.phaseT / 8.5 };
      if (p === 'depart') return { text: '正在离港', pct: this.phaseT / 5 };
      if (p === 'sail') return { text: '航行中 ' + Math.round(this.sailProgress() * 100) + '%', pct: this.sailProgress() };
      if (p === 'return') return { text: this.phaseT > 5.5 ? '正在靠泊' : '正在返港', pct: this.phaseT / 10 };
      if (p === 'berth') return { text: '正在靠泊', pct: this.phaseT / 5 };
      return { text: '岸桥就位', pct: 0 };
    }

    activity() {
      const perched = this.gulls.filter(g => g.state === 'perch').length;
      const wave = this.water.maxHeight();
      const cA = this.cranes[0].active ? '吊运中' : '待命';
      const cB = this.cranes[1].active ? '吊运中' : '待命';
      const tug = this.tug.state === 'pull' || this.tug.state === 'toBow' ? '协助中' : this.tug.state === 'standby' ? '待命' : '系泊';
      return [
        { name: '水动力', value: '波高 ' + (wave * 100).toFixed(1) + ' cm', on: true },
        { name: '岸桥 A', value: cA, on: this.cranes[0].active },
        { name: '岸桥 B', value: cB, on: this.cranes[1].active },
        { name: '拖船', value: tug, on: tug === '协助中' },
        { name: '鱼群', value: '集群 ' + this.fish.length + ' 尾', on: true },
        { name: '海鸥', value: '栖息 ' + perched + ' / ' + this.gulls.length, on: perched > 0 }
      ];
    }

    /* ---------------- 测试辅助 ---------------- */
    shipHullPoints() {
      const s = this.ship, c = Math.cos(s.heading), sn = Math.sin(s.heading);
      const hl = 0.84, hb = 0.23;
      const local = [
        [-hl, -hb], [-hl, hb], [hl * 0.55, -hb], [hl * 0.55, hb], [hl, 0], [0, -hb], [0, hb]
      ];
      return local.map(([lx, lz]) => ({ x: s.x + lx * c - lz * sn, z: s.z + lx * sn + lz * c }));
    }
    debugCollisions() {
      const issues = [];
      const wl = this.waterLevel();
      const checkPoint = (x, z, name) => {
        if (Math.abs(x) > L.half - 0.02 || Math.abs(z) > L.half - 0.02) issues.push(name + ' 越出方块边界');
        if (terrainHeight(x, z) > wl - 0.04) issues.push(name + ' 搁浅');
      };
      for (const p of this.shipHullPoints()) checkPoint(p.x, p.z, '集装箱船');
      for (const [dx, dz] of [[0.12, 0], [-0.12, 0], [0, 0.1], [0, -0.1]]) checkPoint(this.tug.x + dx, this.tug.z + dz, '拖船');
      // 固定障碍
      const rect = (x, z, r, name) => {
        if (x > r.x0 - 0.02 && x < r.x1 + 0.02 && z > r.z0 - 0.02 && z < r.z1 + 0.02) issues.push(name + ' 碰撞');
      };
      for (const p of this.shipHullPoints()) {
        rect(p.x, p.z, L.jetty, '集装箱船与栈桥');
        if (Math.hypot(p.x - L.lighthouse.x, p.z - L.lighthouse.z) < 0.1) issues.push('集装箱船与灯塔碰撞');
        for (const b of this.boats) if (Math.hypot(p.x - b.x, p.z - b.z) < 0.1) issues.push('集装箱船与帆船碰撞');
        for (const b of this.buoys) if (Math.hypot(p.x - b.x, p.z - b.z) < 0.055) issues.push('集装箱船与浮标碰撞');
      }
      // 防波堤胶囊
      const capsule = (x, z, r) => {
        const cz = clamp(z, L.breakwater.z0, L.breakwater.z1);
        return Math.hypot(x - L.breakwater.x, z - cz) < L.breakwater.r + r;
      };
      for (const p of this.shipHullPoints()) if (capsule(p.x, p.z, 0.02)) issues.push('集装箱船与防波堤碰撞');
      if (capsule(this.tug.x, this.tug.z, 0.09)) issues.push('拖船与防波堤碰撞');
      if (this.tug.x > L.jetty.x0 - 0.09 && this.tug.x < L.jetty.x1 + 0.09 && this.tug.z > L.jetty.z0 - 0.09 && this.tug.z < L.jetty.z1 + 0.09) issues.push('拖船与栈桥碰撞');
      if (Math.hypot(this.ship.x - this.tug.x, this.ship.z - this.tug.z) < 0.34) issues.push('集装箱船与拖船过近');
      if (Math.abs(this.cranes[0].x - this.cranes[1].x) < 0.22) issues.push('岸桥间距过小');
      for (const f of this.fish) {
        if (Math.abs(f.x) > 2.5 || Math.abs(f.z) > 2.5) issues.push('鱼越界');
        if (terrainHeight(f.x, f.z) > wl - 0.06) issues.push('鱼进入陆地');
        if (f.y > wl - 0.02 || f.y < L.seabedY - 0.02) issues.push('鱼深度越界');
      }
      return [...new Set(issues)];
    }
  }

  globalThis.HarborCore = { Harbor, WaterSim, L, terrainHeight, edgeZ, isWaterAt, clamp, lerp, smoothstep, TAU };
})();


/* 果冻港湾 · 场景几何 */
(function () {
  'use strict';
  const C = globalThis.HarborCore;
  const { L, terrainHeight, edgeZ, clamp, lerp, smoothstep } = C;

  const col = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
  };
  const shade = (c, f) => [clamp(c[0] * f, 0, 1), clamp(c[1] * f, 0, 1), clamp(c[2] * f, 0, 1)];

  /* 静态顶点：pos3 normal3 color3 mat1 uv2 */
  class Builder {
    constructor() { this.v = []; }
    vert(p, n, c, m, u, w) {
      this.v.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], m, u, w);
    }
    tri(a, b, c, n, colr, mat, uvA, uvB, uvC) {
      this.vert(a, n, colr, mat, uvA[0], uvA[1]);
      this.vert(b, n, colr, mat, uvB[0], uvB[1]);
      this.vert(c, n, colr, mat, uvC[0], uvC[1]);
    }
    triC(a, b, c, n, ca, cb, cc, mat, uvA, uvB, uvC) {
      this.vert(a, n, ca, mat, uvA[0], uvA[1]);
      this.vert(b, n, cb, mat, uvB[0], uvB[1]);
      this.vert(c, n, cc, mat, uvC[0], uvC[1]);
    }
    quad(a, b, c, d, n, colr, mat, uv) {
      const u0 = uv ? uv[0] : [0, 0], u1 = uv ? uv[1] : [1, 0], u2 = uv ? uv[2] : [1, 1], u3 = uv ? uv[3] : [0, 1];
      this.tri(a, b, c, n, colr, mat, u0, u1, u2);
      this.tri(a, c, d, n, colr, mat, u0, u2, u3);
    }
    box(cx, cy, cz, sx, sy, sz, color, mat, rotY, uvScale) {
      const c = Math.cos(rotY || 0), s = Math.sin(rotY || 0);
      const hx = sx / 2, hy = sy / 2, hz = sz / 2;
      const P = (x, y, z) => [cx + x * c - z * s, cy + y, cz + x * s + z * c];
      const N = (x, z) => [x * c - z * s, 0, x * s + z * c];
      const colr = typeof color === 'string' ? col(color) : color;
      const us = uvScale || 1;
      // +Z
      this.quad(P(-hx, -hy, hz), P(hx, -hy, hz), P(hx, hy, hz), P(-hx, hy, hz), N(0, 1), colr, mat, [[0, 0], [us, 0], [us, us], [0, us]]);
      // -Z
      this.quad(P(hx, -hy, -hz), P(-hx, -hy, -hz), P(-hx, hy, -hz), P(hx, hy, -hz), N(0, -1), colr, mat, [[0, 0], [us, 0], [us, us], [0, us]]);
      // +X
      this.quad(P(hx, -hy, hz), P(hx, -hy, -hz), P(hx, hy, -hz), P(hx, hy, hz), N(1, 0), colr, mat, [[0, 0], [us, 0], [us, us], [0, us]]);
      // -X
      this.quad(P(-hx, -hy, -hz), P(-hx, -hy, hz), P(-hx, hy, hz), P(-hx, hy, -hz), N(-1, 0), colr, mat, [[0, 0], [us, 0], [us, us], [0, us]]);
      // +Y
      this.quad(P(-hx, hy, hz), P(hx, hy, hz), P(hx, hy, -hz), P(-hx, hy, -hz), [0, 1, 0], shade(colr, 1.04), mat, [[0, 0], [us, 0], [us, us], [0, us]]);
      // -Y
      this.quad(P(-hx, -hy, -hz), P(hx, -hy, -hz), P(hx, -hy, hz), P(-hx, -hy, hz), [0, -1, 0], shade(colr, 0.86), mat, [[0, 0], [us, 0], [us, us], [0, us]]);
    }
    cyl(cx, cy, cz, r, h, color, mat, seg, rotY) {
      const colr = typeof color === 'string' ? col(color) : color;
      seg = seg || 10;
      const y0 = cy - h / 2, y1 = cy + h / 2;
      for (let i = 0; i < seg; i++) {
        const a0 = (i / seg) * Math.PI * 2 + (rotY || 0), a1 = ((i + 1) / seg) * Math.PI * 2 + (rotY || 0);
        const x0 = cx + Math.cos(a0) * r, z0 = cz + Math.sin(a0) * r;
        const x1 = cx + Math.cos(a1) * r, z1 = cz + Math.sin(a1) * r;
        const nx0 = Math.cos(a0), nz0 = Math.sin(a0), nx1 = Math.cos(a1), nz1 = Math.sin(a1);
        this.quad([x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0], [nx0, 0, nz0], colr, mat, [[0, 0], [1, 0], [1, 1], [0, 1]]);
        this.tri([cx, y1, cz], [x0, y1, z0], [x1, y1, z1], [0, 1, 0], shade(colr, 1.06), mat, [0, 0], [0, 1], [1, 1]);
        this.tri([cx, y0, cz], [x1, y0, z1], [x0, y0, z0], [0, -1, 0], shade(colr, 0.8), mat, [0, 0], [0, 1], [1, 1]);
      }
    }
    sphere(cx, cy, cz, r, color, mat, sx, sy, sz) {
      const colr = typeof color === 'string' ? col(color) : color;
      const rings = 6, segs = 10;
      const pt = (i, j) => {
        const phi = (i / rings) * Math.PI, th = (j / segs) * Math.PI * 2;
        return [cx + Math.sin(phi) * Math.cos(th) * r * (sx || 1), cy + Math.cos(phi) * r * (sy || 1), cz + Math.sin(phi) * Math.sin(th) * r * (sz || 1)];
      };
      for (let i = 0; i < rings; i++) for (let j = 0; j < segs; j++) {
        const a = pt(i, j), b = pt(i + 1, j), c2 = pt(i + 1, j + 1), d = pt(i, j + 1);
        const n = [a[0] - cx, a[1] - cy, a[2] - cz];
        const nl = Math.hypot(n[0], n[1], n[2]) || 1;
        this.quad(a, b, c2, d, [n[0] / nl, n[1] / nl, n[2] / nl], shade(colr, 0.92 + 0.12 * Math.sin(i * 1.7 + j)), mat, [[0, 0], [1, 0], [1, 1], [0, 1]]);
      }
    }
    roof(cx, cy, cz, w, d, h, color, mat, alongX) {
      const colr = typeof color === 'string' ? col(color) : color;
      const hw = w / 2, hd = d / 2;
      if (alongX) {
        const ridge0 = [cx - hw, cy + h, cz], ridge1 = [cx + hw, cy + h, cz];
        const a = [cx - hw, cy, cz + hd], b = [cx + hw, cy, cz + hd], c2 = [cx + hw, cy, cz - hd], d = [cx - hw, cy, cz - hd];
        this.quad(a, b, ridge1, ridge0, [0, 0.7, 0.7], shade(colr, 1.02), mat, [[0, 0], [1, 0], [1, 1], [0, 1]]);
        this.quad(c2, d, ridge0, ridge1, [0, 0.7, -0.7], shade(colr, 0.9), mat, [[0, 0], [1, 0], [1, 1], [0, 1]]);
        this.tri([cx + hw, cy, cz + hd], [cx + hw, cy, cz - hd], ridge1, [1, 0, 0], shade(colr, 0.94), mat, [0, 0], [0, 1], [1, 0.5]);
        this.tri([cx - hw, cy, cz - hd], [cx - hw, cy, cz + hd], ridge0, [-1, 0, 0], shade(colr, 0.94), mat, [0, 0], [0, 1], [1, 0.5]);
      } else {
        const ridge0 = [cx, cy + h, cz - hd], ridge1 = [cx, cy + h, cz + hd];
        const a = [cx + hw, cy, cz - hd], b = [cx + hw, cy, cz + hd], c2 = [cx - hw, cy, cz + hd], d = [cx - hw, cy, cz - hd];
        this.quad(a, b, ridge1, ridge0, [0.7, 0.7, 0], shade(colr, 1.02), mat, [[0, 0], [1, 0], [1, 1], [0, 1]]);
        this.quad(c2, d, ridge0, ridge1, [-0.7, 0.7, 0], shade(colr, 0.9), mat, [[0, 0], [1, 0], [1, 1], [0, 1]]);
        this.tri([cx + hw, cy, cz + hd], [cx - hw, cy, cz + hd], ridge1, [0, 0, 1], shade(colr, 0.94), mat, [0, 0], [0, 1], [0.5, 1]);
        this.tri([cx - hw, cy, cz - hd], [cx + hw, cy, cz - hd], ridge0, [0, 0, -1], shade(colr, 0.94), mat, [0, 0], [0, 1], [0.5, 1]);
      }
    }
  }

  /* ------------------------------------------------------------------ */
  function regionColor(x, z, y) {
    const edge = edgeZ(x);
    if (y < L.waterY - 0.03) {
      const n = 0.96 + 0.06 * Math.sin(x * 37 + z * 41) * Math.sin(x * 19 - z * 23);
      return shade(col('#c9a874'), n);
    }
    if (Math.hypot(x + 2.38, z - 2.28) < 0.58) {
      return shade(col('#87995f'), 0.9 + 0.16 * Math.sin(x * 40 + z * 33));
    }
    if (z < -1.9) {
      const n = 0.9 + 0.18 * Math.sin(x * 9 + z * 13);
      return shade(col('#7d9355'), n);
    }
    if (x < 0.34) {
      if (z > edge - 0.12) return col('#bdb2a0');
      return shade(col('#5f5c55'), 0.94 + 0.1 * Math.sin(x * 21 + z * 17));
    }
    if (z > edge - 0.1) return col('#bdb2a0');
    return shade(col('#a89a83'), 0.9 + 0.14 * Math.sin(x * 31 + z * 27) * Math.sin(x * 13 - z * 9));
  }

  function buildTerrain(b) {
    const N = 128, half = L.half, step = (half * 2) / N;
    const H = [];
    for (let j = 0; j <= N; j++) { H[j] = []; for (let i = 0; i <= N; i++) H[j][i] = terrainHeight(-half + i * step, -half + j * step); }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x0 = -half + i * step, z0 = -half + j * step, x1 = x0 + step, z1 = z0 + step;
      const y00 = H[j][i], y10 = H[j][i + 1], y01 = H[j + 1][i], y11 = H[j + 1][i + 1];
      const nx = (y00 - y10 + y01 - y11) / (2 * step), nz = (y00 + y10 - y01 - y11) / (2 * step);
      const nl = Math.hypot(nx, 1, nz);
      const n = [nx / nl, 1 / nl, nz / nl];
      const cA = regionColor(x0, z0, y00), cB = regionColor(x1, z0, y10), cC = regionColor(x1, z1, y11), cD = regionColor(x0, z1, y01);
      const mat = (y00 < L.waterY - 0.03) ? 12 : (z0 < -1.9 ? 14 : (x0 < 0.34 ? 13 : 16));
      b.triC([x0, y00, z0], [x1, y10, z0], [x1, y11, z1], n, cA, cB, cC, mat, [x0 * 2, z0 * 2], [x1 * 2, z0 * 2], [x1 * 2, z1 * 2]);
      b.triC([x0, y00, z0], [x1, y11, z1], [x0, y01, z1], n, cA, cC, cD, mat, [x0 * 2, z0 * 2], [x1 * 2, z1 * 2], [x0 * 2, z1 * 2]);
      // 逐顶点色差通过三角形内插近似，补一层很淡的覆盖
    }
    // 侧面剖面
    const rows = 14;
    const side = (getP, getN, count) => {
      for (let i = 0; i < count; i++) {
        const p0 = getP(i / count), p1 = getP((i + 1) / count);
        const top0 = terrainHeight(p0[0], p0[1]), top1 = terrainHeight(p1[0], p1[1]);
        for (let r = 0; r < rows; r++) {
          const t0 = r / rows, t1 = (r + 1) / rows;
          const y00 = lerp(top0, L.bottomY, t0), y01 = lerp(top0, L.bottomY, t1);
          const y10 = lerp(top1, L.bottomY, t0), y11 = lerp(top1, L.bottomY, t1);
          const n = getN();
          const c0 = regionColor(p0[0], p0[1], top0), c1 = regionColor(p1[0], p1[1], top1);
          b.quad([p0[0], y00, p0[1]], [p1[0], y10, p1[1]], [p1[0], y11, p1[1]], [p0[0], y01, p0[1]], n, c0, 21, [[p0[0], t0], [p1[0], t0], [p1[0], t1], [p0[0], t1]]);
        }
      }
    };
    side((u) => [-half + u * half * 2, half], () => [0, 0, 1], N);
    side((u) => [-half + u * half * 2, -half], () => [0, 0, -1], N);
    side((u) => [-half, -half + u * half * 2], () => [-1, 0, 0], N);
    side((u) => [half, -half + u * half * 2], () => [1, 0, 0], N);
    // 顶部边缘细亮线
    for (let i = 0; i < N; i++) {
      const x0 = -half + i * step, x1 = x0 + step;
      for (const z of [half, -half]) {
        const y0 = terrainHeight(x0, z), y1 = terrainHeight(x1, z);
        b.box((x0 + x1) / 2, (y0 + y1) / 2 + 0.003, z, step, 0.012, 0.012, '#efe5d3', 0);
      }
      for (const x of [half, -half]) {
        const z0 = -half + i * step, z1 = z0 + step;
        const y0 = terrainHeight(x, z0), y1 = terrainHeight(x, z1);
        b.box(x, (y0 + y1) / 2 + 0.003, (z0 + z1) / 2, 0.012, 0.012, step, '#efe5d3', 0);
      }
    }
  }

  function buildQuay(b) {
    // 混凝土岸壁
    const wallRun = (x0, x1, z, h) => {
      const len = x1 - x0;
      b.box((x0 + x1) / 2, -h / 2 + 0.015, z - 0.035, len, h, 0.07, '#cbc2b2', 15, 0, 3);
      // 压顶
      b.box((x0 + x1) / 2, 0.035, z - 0.04, len, 0.05, 0.13, '#ddd3c2', 15);
      // 橡胶护舷
      for (let x = x0 + 0.12; x < x1; x += 0.24) {
        b.box(x, -0.28, z + 0.015, 0.075, 0.16, 0.035, '#33322f', 7);
        b.box(x, -0.47, z + 0.015, 0.06, 0.12, 0.03, '#2b2a27', 7);
      }
      // 系船柱
      for (let x = x0 + 0.3; x < x1 - 0.1; x += 0.46) {
        b.cyl(x, 0.075, z - 0.11, 0.022, 0.08, '#4b4b48', 2, 8);
        b.cyl(x, 0.12, z - 0.11, 0.028, 0.018, '#3f3f3c', 2, 8);
      }
    };
    wallRun(-2.6, 0.34, -0.60, 1.05);
    wallRun(0.34, 2.6, -0.72, 1.05);
    // 转角
    b.box(0.34, -0.5, -0.66, 0.08, 1.02, 0.2, '#c9c0b0', 15);
    // 水线藻带
    b.box(0, -0.57, -0.615, 5.2, 0.13, 0.012, '#55654c', 8);
    b.box(0, -0.51, -0.612, 5.2, 0.03, 0.012, '#6d7a58', 8);
    // 锈迹
    for (let i = 0; i < 16; i++) {
      const x = -2.4 + (i * 0.83) % 4.8;
      const zz = (x < 0.34 ? -0.60 : -0.72) - 0.055;
      b.box(x, -0.12 - (i % 4) * 0.08, zz, 0.018, 0.18 + (i % 3) * 0.1, 0.006, '#8a5a3c', 8);
    }
    // 挂网梯
    for (const lx of [-2.05, 1.55]) {
      const lz = edgeZ(lx) + 0.012;
      b.box(lx - 0.045, -0.34, lz, 0.012, 0.62, 0.012, '#5c5b55', 2);
      b.box(lx + 0.045, -0.34, lz, 0.012, 0.62, 0.012, '#5c5b55', 2);
      for (let i = 0; i < 7; i++) b.box(lx, -0.06 - i * 0.085, lz, 0.1, 0.008, 0.012, '#6a6862', 2);
    }
    // 水线以下的贻贝带
    for (let i = 0; i < 70; i++) {
      const x = -2.4 + (i * 0.617) % 4.9;
      const z = edgeZ(x) + 0.006;
      const y = -0.6 - ((i * 37) % 25) * 0.012;
      b.sphere(x, y, z, 0.008 + (i % 3) * 0.003, i % 3 ? '#3e4a3c' : '#5a4b3a', 8, 1, 0.7, 0.6);
    }
    // 海藻
    for (let i = 0; i < 26; i++) {
      const x = -2.3 + (i * 1.13) % 4.5;
      const z = edgeZ(x) + 0.01;
      const h = 0.1 + (i % 4) * 0.04;
      b.box(x, -0.72 - h / 2, z, 0.012, h, 0.008, i % 2 ? '#4e6b45' : '#6b7a42', 10);
    }
  }

  function buildYard(b) {
    // 起重机轨道 + 混凝土带
    for (const z of [L.craneRail.z0, L.craneRail.z1]) {
      b.box(-1.26, 0.012, z, 2.0, 0.024, 0.11, '#b8b0a1', 15);
      b.box(-1.26, 0.032, z, 2.0, 0.014, 0.034, '#6e7379', 2);
    }
    // 堆场标线
    for (let i = 0; i < 7; i++) {
      const z = -1.98 + i * 0.24;
      for (let k = 0; k < 8; k++) b.box(-2.3 + k * 0.28, 0.006, z, 0.15, 0.006, 0.012, '#ded4bd', 0);
    }
    b.box(-1.26, 0.006, -1.12, 2.0, 0.006, 0.014, '#d9cfb8', 0);
    // 照明塔
    for (const [x, z] of [[-2.42, -1.16], [-0.36, -1.16]]) {
      b.box(x, 0.28, z, 0.024, 0.56, 0.024, '#8c8a80', 2);
      b.box(x, 0.56, z, 0.16, 0.014, 0.02, '#7c7a72', 2);
      for (const dx of [-0.06, 0.06]) b.box(x + dx, 0.585, z, 0.05, 0.035, 0.05, '#f3e5bd', 9);
      b.box(x, 0.6, z, 0.2, 0.012, 0.08, '#5f5d56', 2);
    }
    // 码头办公室
    b.box(-2.38, 0.14, -1.02, 0.34, 0.24, 0.24, '#d9d0bf', 15);
    b.box(-2.38, 0.28, -1.02, 0.38, 0.035, 0.28, '#6e7379', 5);
    for (const dx of [-0.09, 0.06]) b.box(-2.38 + dx, 0.17, -0.898, 0.075, 0.07, 0.01, '#46525a', 23);
    b.box(-2.38, 0.09, -0.898, 0.055, 0.13, 0.01, '#7b6a52', 4);
    b.box(-2.38, 0.31, -1.02, 0.05, 0.06, 0.05, '#8a857b', 2);
    // 栏杆
    for (let x = -2.6; x < 0.3; x += 0.24) b.box(x, 0.12, -0.70, 0.012, 0.2, 0.012, '#7f7c73', 2);
    b.box(-1.15, 0.21, -0.70, 2.9, 0.012, 0.012, '#8c887e', 2);
  }

  function house(b, x, z, w, d, h, wall, roofCol, roofMat, rot, floors) {
    const y = terrainHeight(x, z);
    b.box(x, y + h / 2, z, w, h, d, wall, 19, rot);
    b.roof(x, y + h, z, w + 0.025, d + 0.025, 0.055 + w * 0.18, roofCol, roofMat, (floors || 0) % 2 === 0);
    // 窗
    const c = Math.cos(rot || 0), s = Math.sin(rot || 0);
    const fz = d / 2 + 0.003;
    for (let k = 0; k < 2; k++) {
      const lx = (k - 0.5) * w * 0.46;
      const wx = x + lx * c - fz * s, wz = z + lx * s + fz * c;
      b.box(wx, y + h * 0.62, wz, 0.032, 0.038, 0.008, '#f4eddd', 0, rot);
      b.box(wx, y + h * 0.62, wz + 0.005 * c, 0.021, 0.027, 0.006, '#3f4b50', 23, rot);
    }
    const dx = x + (w * 0.28) * c - fz * s, dz = z + (w * 0.28) * s + fz * c;
    b.box(dx, y + h * 0.24, dz, 0.028, 0.06, 0.008, '#6c5844', 4, rot);
    // 烟囱
    if ((floors || 0) % 2 === 1) b.box(x - w * 0.24, y + h + 0.1, z - d * 0.12, 0.026, 0.07, 0.026, '#b7ab98', 6, rot);
    // 屋顶窗
    if ((floors || 0) % 3 === 0) b.box(x + w * 0.12, y + h + 0.045, z + d * 0.18, 0.03, 0.026, 0.012, '#e8ddc9', 0, rot);
  }

  function buildTown(b) {
    const walls = ['#a8483a', '#c99a4a', '#f1ead9', '#a8c3cf', '#b8d4c2', '#d9a9a2', '#e3d6bd', '#8f5f4b'];
    const roofs = ['#5c6068', '#8a4a3c', '#6b6f75', '#4f5a62'];
    const rows = [
      { z: -2.02, n: 9, base: 0.02, h: 0.15, d: 0.13, scale: 0.92 },
      { z: -2.19, n: 8, base: 0.06, h: 0.17, d: 0.13, scale: 1.0 },
      { z: -2.36, n: 7, base: 0.1, h: 0.19, d: 0.13, scale: 1.08 }
    ];
    let hi = 0;
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      for (let i = 0; i < row.n; i++) {
        const x = -2.35 + (i + 0.5) * (4.7 / row.n) + (r % 2 ? 0.04 : -0.02);
        if (Math.abs(x - 0.52) < 0.3 && r === 2) continue; // 教堂
        if (Math.abs(x - 0.52) < 0.24 && r === 1) continue;
        const w = (0.22 + (i % 3) * 0.03) * row.scale;
        const d = row.d * (0.9 + (i % 2) * 0.15);
        const h = row.h * (0.85 + ((i * 7) % 5) * 0.06);
        house(b, x, row.z, w, d, h, walls[hi % walls.length], roofs[(hi * 3) % roofs.length], (hi % 2) ? 3 : 3, (i % 3 - 1) * 0.04, hi);
        hi++;
      }
    }
    // 台地石墙
    for (const row of [{ z: -2.08, y0: 0.02 }, { z: -2.25, y0: 0.16 }]) {
      for (let x = -2.45; x < 2.45; x += 0.22) {
        if (Math.abs(x - 0.52) < 0.3) continue;
        const yy = terrainHeight(x, row.z);
        b.box(x, yy + 0.035, row.z, 0.2, 0.09, 0.035, '#a99e8c', 6);
      }
    }
    // 台地小径
    for (const z of [-2.12, -2.29]) {
      b.box(0, terrainHeight(0, z) + 0.008, z, 4.7, 0.012, 0.08, '#d8cbb2', 15);
    }
    // 教堂
    const cx = 0.52, cz = -2.29, y = terrainHeight(cx, cz);
    b.box(cx, y + 0.16, cz, 0.3, 0.32, 0.26, '#f2ecdd', 19);
    b.roof(cx, y + 0.32, cz, 0.32, 0.28, 0.1, '#5c6068', 3, true);
    b.box(cx - 0.1, y + 0.34, cz + 0.04, 0.14, 0.68, 0.14, '#f4eee0', 19);
    b.box(cx - 0.1, y + 0.7, cz + 0.04, 0.16, 0.03, 0.16, '#d8d0bd', 15);
    // 铜绿尖塔
    const sp = 0.34;
    b.tri([cx - 0.1, y + 0.71, cz + 0.11], [cx - 0.1, y + 0.71, cz - 0.03], [cx - 0.1, y + 0.71 + sp, cz + 0.04], [0, 0.5, 0.5], col('#6f9a83'), 20, [0, 0], [1, 0], [0.5, 1]);
    b.tri([cx - 0.17, y + 0.71, cz - 0.03], [cx - 0.17, y + 0.71, cz + 0.11], [cx - 0.1, y + 0.71 + sp, cz + 0.04], [0, 0.5, -0.5], col('#7aa88f'), 20, [0, 0], [1, 0], [0.5, 1]);
    b.tri([cx - 0.17, y + 0.71, cz + 0.11], [cx - 0.03, y + 0.71, cz + 0.11], [cx - 0.1, y + 0.71 + sp, cz + 0.04], [0, 0.5, 0.5], col('#6f9a83'), 20, [0, 0], [1, 0], [0.5, 1]);
    b.tri([cx - 0.03, y + 0.71, cz - 0.03], [cx - 0.17, y + 0.71, cz - 0.03], [cx - 0.1, y + 0.71 + sp, cz + 0.04], [0, 0.5, -0.5], col('#7aa88f'), 20, [0, 0], [1, 0], [0.5, 1]);
    b.box(cx - 0.1, y + 0.71 + sp + 0.04, cz + 0.04, 0.008, 0.08, 0.008, '#c9a24a', 9);
    b.box(cx - 0.1, y + 0.71 + sp + 0.055, cz + 0.04, 0.045, 0.008, 0.008, '#c9a24a', 9);
    for (const dx of [-0.08, 0.08]) b.box(cx + dx, y + 0.17, cz + 0.132, 0.03, 0.07, 0.006, '#3f4b50', 23);
    b.box(cx - 0.1, y + 0.06, cz + 0.075, 0.04, 0.1, 0.008, '#6c5844', 4);
    // 树
    const trees = [[-2.1, -2.12], [-1.55, -2.28], [-0.9, -2.1], [1.25, -2.14], [1.85, -2.3], [2.25, -2.12], [-0.2, -2.42], [-2.3, -2.05], [0.95, -2.05], [2.0, -2.05], [-1.3, -2.42], [1.55, -2.42]];
    for (let i = 0; i < trees.length; i++) {
      const [tx, tz] = trees[i], ty = terrainHeight(tx, tz);
      b.cyl(tx, ty + 0.055, tz, 0.008, 0.11, '#6b563e', 4, 6);
      const rr = 0.045 + (i % 3) * 0.012;
      b.sphere(tx, ty + 0.13 + rr * 0.4, tz, rr, i % 2 ? '#6f8a55' : '#7d9a5f', 14, 1, 1.05, 1);
      b.sphere(tx - rr * 0.4, ty + 0.12 + rr * 0.2, tz + rr * 0.3, rr * 0.7, '#69854f', 14, 1, 1, 1);
    }
  }

  function buildBreakwater(b) {
    const x = L.breakwater.x;
    // 混凝土防浪墙
    for (let z = -0.55; z < 1.35; z += 0.1) {
      const y = terrainHeight(x, z);
      b.box(x, y + 0.07, z + 0.05, 0.12, 0.16, 0.1, '#c6bcaa', 15);
      b.box(x, y + 0.155, z + 0.05, 0.14, 0.02, 0.11, '#d9cfbd', 15);
    }
    // 石块
    let seed = 1;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 46; i++) {
      const t = i / 46;
      const z = -0.72 + t * 2.25;
      const side = (i % 2 ? 1 : -1) * (0.04 + rnd() * 0.15);
      const px = x + side;
      const py = terrainHeight(px, z);
      const r = 0.035 + rnd() * 0.055;
      const gy = Math.min(py, L.waterY - 0.05);
      const c = py < L.waterY ? (rnd() < 0.5 ? '#5f6b55' : '#6f6a5c') : (rnd() < 0.3 ? '#8f8b80' : '#a19b8e');
      b.sphere(px, Math.max(py, gy) + r * 0.35, z, r, c, 8, 1, 0.75 + rnd() * 0.3, 0.9);
    }
    // 灯塔基座
    const lx = L.lighthouse.x, lz = L.lighthouse.z;
    b.cyl(lx, 0.16, lz, 0.15, 0.42, '#9c978c', 6, 10);
    b.cyl(lx, 0.39, lz, 0.135, 0.05, '#cfc5b2', 15, 10);
    // 红白条纹塔身
    const bands = [['#c14b3d', 0.11], ['#f1ead9', 0.1], ['#c14b3d', 0.1], ['#f1ead9', 0.1], ['#c14b3d', 0.1]];
    let yy = 0.42;
    for (let i = 0; i < bands.length; i++) {
      const [c, h] = bands[i];
      b.cyl(lx, yy + h / 2, lz, 0.075 - i * 0.004, h, c, 0, 12);
      yy += h;
    }
    // 环形平台
    b.cyl(lx, yy + 0.01, lz, 0.105, 0.018, '#d9cfbc', 15, 12);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      b.box(lx + Math.cos(a) * 0.098, yy + 0.045, lz + Math.sin(a) * 0.098, 0.008, 0.07, 0.008, '#6f6c64', 2);
    }
    b.cyl(lx, yy + 0.085, lz, 0.1, 0.008, '#7c7870', 2, 12);
    // 玻璃灯室
    b.cyl(lx, yy + 0.13, lz, 0.062, 0.1, '#cfe0dd', 1, 10);
    b.cyl(lx, yy + 0.185, lz, 0.075, 0.02, '#8a4a3c', 3, 12);
    b.sphere(lx, yy + 0.135, lz, 0.03, '#ffe7ae', 9, 1, 1, 1);
    b.cyl(lx, yy + 0.2, lz, 0.02, 0.03, '#c14b3d', 0, 8);
  }

  function buildJetty(b) {
    const j = L.jetty;
    // 木板
    for (let z = j.z0 + 0.02; z < j.z1; z += 0.055) {
      b.box((j.x0 + j.x1) / 2, j.y, z, j.x1 - j.x0, 0.018, 0.048, z % 0.11 < 0.055 ? '#a37c4e' : '#967146', 4);
    }
    b.box((j.x0 + j.x1) / 2, j.y - 0.014, (j.z0 + j.z1) / 2, j.x1 - j.x0 + 0.02, 0.018, 0.06, '#7d5c39', 4);
    // 桩
    for (const x of [j.x0 + 0.05, j.x1 - 0.05]) {
      for (let z = j.z0 + 0.06; z <= j.z1 - 0.04; z += 0.4) {
        b.cyl(x, -0.62, z, 0.022, 1.32, '#6c5235', 4, 8);
        b.cyl(x, L.waterY - 0.02, z, 0.026, 0.05, '#3f4a3c', 8, 8);
      }
    }
    // 交叉支撑
    for (let z = j.z0 + 0.06; z < j.z1 - 0.3; z += 0.4) {
      for (const y of [-0.55, -1.05]) {
        b.box((j.x0 + j.x1) / 2, y, z + 0.2, 0.02, 0.02, 0.46, '#6b5136', 4, 0.7);
        b.box((j.x0 + j.x1) / 2, y, z + 0.2, 0.02, 0.02, 0.46, '#6b5136', 4, -0.7);
      }
    }
    // 栏杆
    for (let z = j.z0 + 0.04; z <= j.z1; z += 0.28) {
      b.box(j.x1 - 0.02, j.y + 0.1, z, 0.012, 0.18, 0.012, '#7d6a50', 4);
    }
    b.box(j.x1 - 0.02, j.y + 0.19, (j.z0 + j.z1) / 2, 0.014, 0.014, j.z1 - j.z0, '#8a7558', 4);
    // 系缆桩
    for (const z of [0.1, 0.7]) b.cyl(j.x1 - 0.08, j.y + 0.05, z, 0.018, 0.06, '#4c4b47', 2, 8);
  }

  function buildMarket(b) {
    const m = L.market;
    const y = 0.02;
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      b.box(m.x + dx * m.w * 0.46, y + 0.17, m.z + dz * m.d * 0.46, 0.018, 0.34, 0.018, '#6d5a41', 4);
    }
    // 波纹金属屋顶
    b.box(m.x, y + 0.36, m.z, m.w + 0.06, 0.02, m.d + 0.06, '#8d9297', 5, 0.03);
    b.box(m.x, y + 0.345, m.z - m.d * 0.48, m.w + 0.02, 0.06, 0.02, '#7a7f84', 5);
    // 背墙与侧墙
    b.box(m.x, y + 0.17, m.z - m.d / 2 + 0.01, m.w, 0.3, 0.014, '#a9a294', 5);
    b.box(m.x - m.w / 2 + 0.01, y + 0.16, m.z, 0.014, 0.28, m.d, '#a9a294', 5);
    // 柜台
    b.box(m.x, y + 0.08, m.z + 0.06, m.w * 0.82, 0.09, 0.1, '#8a6c47', 4);
    for (let i = 0; i < 4; i++) b.box(m.x - 0.2 + i * 0.13, y + 0.145, m.z + 0.06, 0.08, 0.035, 0.07, '#c9b48d', 4);
    // 吊灯
    for (const dx of [-0.2, 0.2]) {
      b.box(m.x + dx, y + 0.3, m.z + 0.12, 0.006, 0.08, 0.006, '#4c4a44', 2);
      b.sphere(m.x + dx, y + 0.25, m.z + 0.12, 0.018, '#ffe2a4', 9, 1, 1, 1);
    }
    // 鱼箱
    for (let i = 0; i < 3; i++) b.box(m.x - 0.28 + i * 0.1, y + 0.035, m.z - 0.1, 0.08, 0.06, 0.1, '#8d9a9c', 4);
  }

  function buildLamps(b) {
    const spots = [[0.52, -0.84], [2.02, -0.86], [-0.2, -0.66]];
    for (const [x, z] of spots) {
      b.cyl(x, 0.27, z, 0.011, 0.54, '#4c4b46', 2, 8);
      b.box(x, 0.55, z, 0.014, 0.02, 0.16, '#4c4b46', 2);
      b.box(x, 0.535, z + 0.07, 0.05, 0.04, 0.05, '#ffe6b0', 9);
      b.box(x, 0.565, z + 0.07, 0.07, 0.012, 0.07, '#3f3e3a', 2);
    }
  }

  function buildSeabed(b) {
    // 石块
    const rocks = [[-2.1, 1.9, 0.07], [-1.55, 2.25, 0.05], [0.35, 1.55, 0.04], [1.1, 2.25, 0.06], [-0.75, 0.35, 0.035], [2.25, -0.35, 0.05]];
    for (const [x, z, r] of rocks) b.sphere(x, L.seabedY + r * 0.3, z, r, '#8f8a7c', 8, 1, 0.55, 0.9);
    // 海草
    let seed = 7;
    const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 34; i++) {
      const x = -2.2 + rnd() * 4.4, z = 0.2 + rnd() * 2.2;
      if (terrainHeight(x, z) > L.waterY - 0.2) continue;
      const h = 0.12 + rnd() * 0.18;
      b.box(x, L.seabedY + h / 2, z, 0.012, h, 0.008, rnd() < 0.5 ? '#4e6b45' : '#7a8448', 10);
      b.box(x + 0.02, L.seabedY + h * 0.4, z + 0.01, 0.01, h * 0.7, 0.008, '#5f7a4a', 10);
    }
    // 海星
    for (const [x, z] of [[-1.9, 1.2], [0.75, 1.05], [1.9, 1.9]]) {
      for (let i = 0; i < 5; i++) {
        const a = i / 5 * Math.PI * 2;
        b.box(x + Math.cos(a) * 0.025, L.seabedY + 0.012, z + Math.sin(a) * 0.025, 0.05, 0.012, 0.014, '#c86f4a', 8, a);
      }
    }
    // 旧船锚
    const ax = -1.35, az = 1.65;
    b.cyl(ax, L.seabedY + 0.16, az, 0.011, 0.34, '#4e4d48', 2, 6);
    b.box(ax, L.seabedY + 0.03, az, 0.26, 0.02, 0.02, '#4e4d48', 2);
    b.box(ax - 0.12, L.seabedY + 0.07, az, 0.02, 0.1, 0.02, '#4e4d48', 2, 0.6);
    b.box(ax + 0.12, L.seabedY + 0.07, az, 0.02, 0.1, 0.02, '#4e4d48', 2, -0.6);
    b.cyl(ax, L.seabedY + 0.32, az, 0.018, 0.03, '#4e4d48', 2, 6);
    for (let i = 0; i < 6; i++) b.sphere(ax + 0.18 + i * 0.035, L.seabedY + 0.012, az + Math.sin(i) * 0.02, 0.012, '#5b5a52', 2, 1, 0.6, 1);
    // 轮胎
    for (let i = 0; i < 8; i++) {
      const a = i / 8 * Math.PI * 2;
      b.box(0.25 + Math.cos(a) * 0.055, L.seabedY + 0.018, 2.15 + Math.sin(a) * 0.055, 0.04, 0.03, 0.022, '#2e2e2c', 7, a);
    }
    // 淤泥斑块
    for (let i = 0; i < 20; i++) {
      const x = -2.2 + rnd() * 4.4, z = 0.1 + rnd() * 2.3;
      if (terrainHeight(x, z) > L.waterY - 0.15) continue;
      b.sphere(x, L.seabedY + 0.004, z, 0.08 + rnd() * 0.1, '#a89a74', 12, 1, 0.03, 1);
    }
  }

  function buildHeadland(b) {
    const cx = -2.38, cz = 2.28;
    for (let i = 0; i < 9; i++) {
      const a = i / 9 * Math.PI * 2;
      const r = 0.26 + (i % 3) * 0.04;
      b.sphere(cx + Math.cos(a) * r, 0.02, cz + Math.sin(a) * r, 0.07 + (i % 2) * 0.02, i % 2 ? '#8d897d' : '#7b786e', 8, 1, 0.8, 1);
    }
    b.cyl(cx, 0.22, cz, 0.012, 0.4, '#6f6c64', 2, 6);
    b.cyl(cx, 0.44, cz, 0.028, 0.06, '#4f8a5c', 9, 8);
    b.sphere(cx, 0.46, cz, 0.024, '#d7e6b0', 9, 1, 1, 1);
    b.sphere(cx - 0.1, 0.12, cz + 0.08, 0.06, '#6f8a55', 14, 1, 1, 1);
    b.cyl(cx - 0.1, 0.05, cz + 0.08, 0.008, 0.1, '#6b563e', 4, 6);
  }

  function buildBackdrop(b) {
    // 纸背景
    b.quad([-12, -3, -7], [12, -3, -7], [12, 12, -7], [-12, 12, -7], [0, 0, 1], [0.96, 0.91, 0.83], 17, [[0, 0], [1, 0], [1, 1], [0, 1]]);
    // 摄影棚台面
    b.quad([-12, -2.42, -7], [12, -2.42, -7], [12, -2.42, 12], [-12, -2.42, 12], [0, 1, 0], [0.95, 0.9, 0.82], 17, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  }

  function makeStatic() {
    const b = new Builder();
    buildBackdrop(b);
    buildTerrain(b);
    buildQuay(b);
    buildYard(b);
    buildTown(b);
    buildBreakwater(b);
    buildJetty(b);
    buildMarket(b);
    buildLamps(b);
    buildSeabed(b);
    buildHeadland(b);
    return new Float32Array(b.v);
  }

  /* ------------------------------------------------------------------ */
  /* 基础网格                                                             */
  /* ------------------------------------------------------------------ */
  function meshFromTris(tris) {
    const out = new Float32Array(tris.length * 8);
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      out.set([t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7]], i * 8);
    }
    return out;
  }
  // 顶点：pos3 normal3 uv2
  function cubeMesh() {
    const v = [];
    const face = (a, b, c, d, n) => {
      for (const p of [a, b, c, a, c, d]) v.push(p[0], p[1], p[2], n[0], n[1], n[2], 0, 0);
    };
    const h = 0.5;
    face([-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h], [0, 0, 1]);
    face([h, -h, -h], [-h, -h, -h], [-h, h, -h], [h, h, -h], [0, 0, -1]);
    face([h, -h, h], [h, -h, -h], [h, h, -h], [h, h, h], [1, 0, 0]);
    face([-h, -h, -h], [-h, -h, h], [-h, h, h], [-h, h, -h], [-1, 0, 0]);
    face([-h, h, h], [h, h, h], [h, h, -h], [-h, h, -h], [0, 1, 0]);
    face([-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h], [0, -1, 0]);
    return new Float32Array(v);
  }
  function cylinderMesh(seg) {
    seg = seg || 12;
    const v = [];
    for (let i = 0; i < seg; i++) {
      const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
      const x0 = Math.cos(a0) * 0.5, z0 = Math.sin(a0) * 0.5, x1 = Math.cos(a1) * 0.5, z1 = Math.sin(a1) * 0.5;
      const n0 = [Math.cos(a0), 0, Math.sin(a0)], n1 = [Math.cos(a1), 0, Math.sin(a1)];
      const quad = [[x0, -0.5, z0], [x1, -0.5, z1], [x1, 0.5, z1], [x0, 0.5, z0]];
      const nn = [n0, n1, n1, n0];
      for (const k of [0, 1, 2, 0, 2, 3]) v.push(quad[k][0], quad[k][1], quad[k][2], nn[k][0], nn[k][1], nn[k][2], k === 1 || k === 2 ? 1 : 0, k >= 2 ? 1 : 0);
      for (const k of [0, 1, 2]) v.push(0, 0.5, 0, 0, 1, 0, 0.5, 0.5);
      for (const k of [0, 2, 1]) v.push(quad[k][0], -0.5, quad[k][2], 0, -1, 0, 0.5, 0.5);
    }
    return new Float32Array(v);
  }
  function sphereMesh(rings, segs) {
    rings = rings || 7; segs = segs || 12;
    const v = [];
    const pt = (i, j) => {
      const phi = i / rings * Math.PI, th = j / segs * Math.PI * 2;
      return [Math.sin(phi) * Math.cos(th) * 0.5, Math.cos(phi) * 0.5, Math.sin(phi) * Math.sin(th) * 0.5];
    };
    for (let i = 0; i < rings; i++) for (let j = 0; j < segs; j++) {
      const a = pt(i, j), b = pt(i + 1, j), c = pt(i + 1, j + 1), d = pt(i, j + 1);
      const quad = [a, b, c, a, c, d];
      for (const p of quad) {
        const l = Math.hypot(p[0], p[1], p[2]) || 1;
        v.push(p[0], p[1], p[2], p[0] / l, p[1] / l, p[2] / l, 0, 0);
      }
    }
    return new Float32Array(v);
  }

  /* 船体：局部坐标，x 为船首方向，y=0 为水线 */
  function hullMesh(len, beam, freeboard, draft, topCol, botCol, deckCol) {
    const secs = [
      [-len / 2, beam * 0.42], [-len * 0.34, beam * 0.5], [-len * 0.1, beam * 0.5],
      [len * 0.18, beam * 0.46], [len * 0.36, beam * 0.32], [len / 2, 0.004]
    ];
    const v = [];
    const cTop = topCol || [0.12, 0.18, 0.30], cBot = botCol || [0.55, 0.13, 0.11], cDeck = deckCol || [0.28, 0.30, 0.28];
    const push = (p, n, c) => v.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2]);
    for (let s = 0; s < secs.length - 1; s++) {
      const [x0, w0] = secs[s], [x1, w1] = secs[s + 1];
      for (const side of [1, -1]) {
        const n = [0, 0, side];
        // 下段：防污漆
        push([x0, -draft, w0 * side], n, cBot); push([x1, -draft, w1 * side], n, cBot); push([x1, 0, w1 * side], n, cBot);
        push([x0, -draft, w0 * side], n, cBot); push([x1, 0, w1 * side], n, cBot); push([x0, 0, w0 * side], n, cBot);
        // 上段：船体色
        push([x0, 0, w0 * side], n, cTop); push([x1, 0, w1 * side], n, cTop); push([x1, freeboard, w1 * side], n, cTop);
        push([x0, 0, w0 * side], n, cTop); push([x1, freeboard, w1 * side], n, cTop); push([x0, freeboard, w0 * side], n, cTop);
      }
      // 船底
      push([x0, -draft, -w0], [0, -1, 0], cBot); push([x1, -draft, -w1], [0, -1, 0], cBot); push([x1, -draft, w1], [0, -1, 0], cBot);
      push([x0, -draft, -w0], [0, -1, 0], cBot); push([x1, -draft, w1], [0, -1, 0], cBot); push([x0, -draft, w0], [0, -1, 0], cBot);
      // 甲板
      push([x0, freeboard, -w0], [0, 1, 0], cDeck); push([x1, freeboard, w1], [0, 1, 0], cDeck); push([x1, freeboard, -w1], [0, 1, 0], cDeck);
      push([x0, freeboard, -w0], [0, 1, 0], cDeck); push([x0, freeboard, w0], [0, 1, 0], cDeck); push([x1, freeboard, w1], [0, 1, 0], cDeck);
    }
    return new Float32Array(v);
  }

  function gullMesh() {
    const v = [];
    const push = (p, n, u) => v.push(p[0], p[1], p[2], n[0], n[1], n[2], u, 0);
    const white = [0.95, 0.94, 0.9], grey = [0.62, 0.65, 0.68], dark = [0.12, 0.13, 0.14], beak = [0.86, 0.68, 0.28];
    // 身体（拉长的八面体）
    const body = [
      [0.11, 0, 0], [-0.1, 0, 0], [0, 0.035, 0], [0, -0.03, 0], [0, 0, 0.045], [0, 0, -0.045]
    ];
    const faces = [[0, 2, 4], [0, 4, 3], [0, 3, 5], [0, 5, 2], [1, 4, 2], [1, 3, 4], [1, 5, 3], [1, 2, 5]];
    for (const f of faces) {
      for (const i of f) push(body[i], [0, 1, 0], 0);
    }
    // 翅膀（用 uv.x 标记，着色器里扇动）
    const wing = (sgn) => {
      const a = [0, 0.012, 0.02], b = [-0.03, 0.012, 0.02], c = [-0.06, 0.02, sgn * 0.2], d = [0.02, 0.012, sgn * 0.05];
      push(a, [0, 1, 0], 1); push(b, [0, 1, 0], 1); push(c, [0, 1, 0], 1);
      push(a, [0, 1, 0], 1); push(c, [0, 1, 0], 1); push(d, [0, 1, 0], 1);
      // 黑色翼尖
      const c2 = [-0.075, 0.021, sgn * 0.235];
      push(c, [0, 1, 0], 1); push(c2, [0, 1, 0], 1); push([-0.045, 0.02, sgn * 0.17], [0, 1, 0], 1);
    };
    wing(1); wing(-1);
    // 喙
    push([0.11, 0, 0], [1, 0, 0], 0); push([0.15, 0, 0], [1, 0, 0], 0); push([0.11, -0.008, 0.012], [1, 0, 0], 0);
    return new Float32Array(v);
  }

  function fishMesh() {
    const v = [];
    const push = (p, n) => v.push(p[0], p[1], p[2], n[0], n[1], n[2], 0, 0);
    const body = [[0.5, 0, 0], [-0.4, 0, 0], [0, 0.18, 0], [0, -0.16, 0], [0, 0, 0.16], [0, 0, -0.16]];
    const faces = [[0, 2, 4], [0, 4, 3], [0, 3, 5], [0, 5, 2], [1, 4, 2], [1, 3, 4], [1, 5, 3], [1, 2, 5]];
    for (const f of faces) for (const i of f) push(body[i], [0, 1, 0]);
    // 尾鳍
    push([-0.4, 0, 0], [0, 0, 1]); push([-0.72, 0.2, 0], [0, 0, 1]); push([-0.72, -0.2, 0], [0, 0, 1]);
    return new Float32Array(v);
  }

  function ringMesh() {
    const v = [];
    const seg = 24, tube = 6, R = 0.5, r = 0.14;
    const push = (p, n, c) => v.push(p[0], p[1], p[2], n[0], n[1], n[2], c, 0);
    for (let i = 0; i < seg; i++) {
      const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
      const c0 = (i % 4 < 2) ? 1 : 0;
      for (let j = 0; j < tube; j++) {
        const b0 = j / tube * Math.PI * 2, b1 = (j + 1) / tube * Math.PI * 2;
        const P = (a, b) => [(R + r * Math.cos(b)) * Math.cos(a), r * Math.sin(b), (R + r * Math.cos(b)) * Math.sin(a)];
        const N = (a, b) => [Math.cos(b) * Math.cos(a), Math.sin(b), Math.cos(b) * Math.sin(a)];
        const p0 = P(a0, b0), p1 = P(a1, b0), p2 = P(a1, b1), p3 = P(a0, b1);
        const n0 = N(a0, b0), n1 = N(a1, b0), n2 = N(a1, b1), n3 = N(a0, b1);
        for (const k of [0, 1, 2, 0, 2, 3]) {
          const p = [p0, p1, p2, p3][k], n = [n0, n1, n2, n3][k];
          push(p, n, c0);
        }
      }
    }
    return new Float32Array(v);
  }

  globalThis.HarborScene = {
    makeStatic, cubeMesh, cylinderMesh, sphereMesh, hullMesh, gullMesh, fishMesh, ringMesh,
    col, shade
  };
})();


/* 果冻港湾 · WGSL 着色器 */
(function () {
  'use strict';

  const COMMON = /* wgsl */`
struct Globals {
  viewProj: mat4x4<f32>,
  lightVP: mat4x4<f32>,
  invViewProj: mat4x4<f32>,
  jelly: mat4x4<f32>,
  cam: vec4<f32>,
  light: vec4<f32>,
  misc: vec4<f32>,
  palA: vec4<f32>,
  palB: vec4<f32>,
  strata0: vec4<f32>,
  strata1: vec4<f32>,
  strata2: vec4<f32>,
  strata3: vec4<f32>,
  strata4: vec4<f32>,
  screen: vec4<f32>,
  extra: vec4<f32>,
};
struct Inst {
  model: mat4x4<f32>,
  color: vec4<f32>,
  params: vec4<f32>,
};
@group(0) @binding(0) var<uniform> G: Globals;
@group(0) @binding(1) var shadowTex: texture_depth_2d;
@group(0) @binding(2) var shadowSamp: sampler_comparison;
@group(0) @binding(3) var causticTex: texture_2d<f32>;
@group(0) @binding(4) var linSamp: sampler;
@group(0) @binding(5) var waterTex: texture_2d<f32>;
@group(0) @binding(6) var sceneColor: texture_2d<f32>;
@group(0) @binding(7) var sceneDepth: texture_depth_2d;
@group(0) @binding(8) var<storage, read> insts: array<Inst>;
@group(0) @binding(9) var depthSamp: sampler;

const PI: f32 = 3.14159265;

fn hash21(p: vec2<f32>) -> f32 {
  var h = dot(p, vec2<f32>(127.1, 311.7));
  return fract(sin(h) * 43758.5453);
}
fn noise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
fn jellyPos(p: vec3<f32>) -> vec3<f32> {
  return (G.jelly * vec4<f32>(p, 1.0)).xyz;
}
fn jellyN(n: vec3<f32>) -> vec3<f32> {
  return normalize((G.jelly * vec4<f32>(n, 0.0)).xyz);
}
fn strataColor(t: f32, x: f32) -> vec3<f32> {
  let w = sin(x * 5.3) * 0.022 + sin(x * 13.7 + 1.2) * 0.010 + sin(x * 31.0) * 0.005;
  let u = clamp(t + w, 0.0, 0.9999) * 5.0;
  let seam = 1.0 - 0.22 * smoothstep(0.0, 0.05, fract(u)) * smoothstep(0.12, 0.05, fract(u));
  var c = G.strata0.rgb;
  if (u < 1.0) { c = mix(G.strata0.rgb, G.strata1.rgb, smoothstep(0.0, 1.0, u)); }
  else if (u < 2.0) { c = mix(G.strata1.rgb, G.strata2.rgb, smoothstep(1.0, 2.0, u)); }
  else if (u < 3.0) { c = mix(G.strata2.rgb, G.strata3.rgb, smoothstep(2.0, 3.0, u)); }
  else if (u < 4.0) { c = mix(G.strata3.rgb, G.strata4.rgb, smoothstep(3.0, 4.0, u)); }
  else { c = G.strata4.rgb; }
  return c * seam;
}
fn paperColor(wp: vec3<f32>, n: vec3<f32>) -> vec3<f32> {
  let base = vec3<f32>(0.985, 0.940, 0.855);
  let d = length(wp.xz - vec2<f32>(0.3, 0.1));
  let glow = 1.0 + 0.045 * exp(-length(wp.xz - vec2<f32>(-1.2, -1.6)) * 0.32);
  var c = base * glow * (1.03 - 0.05 * smoothstep(0.0, 8.0, d));
  c *= 1.0 - 0.07 * smoothstep(4.0, 11.0, d);
  if (n.y > 0.5) {
    let dx = max(abs(wp.x - 0.85) - 2.62, 0.0);
    let dz = max(abs(wp.z - 0.55) - 2.62, 0.0);
    let d = length(vec2<f32>(dx, dz));
    c *= 1.0 - 0.17 * exp(-d * d * 2.6);
    let e2 = length((wp.xz - vec2<f32>(1.1, 1.2)) * vec2<f32>(0.72, 0.9));
    c *= 1.0 - 0.08 * smoothstep(4.2, 1.8, e2);
  }
  return c;
}
fn shadowAt(wp: vec3<f32>, n: vec3<f32>) -> f32 {
  let sc = G.lightVP * vec4<f32>(wp + n * 0.12, 1.0);
  let ndc = sc.xyz / sc.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, -ndc.y * 0.5 + 0.5);
  if (uv.x < 0.001 || uv.x > 0.999 || uv.y < 0.001 || uv.y > 0.999) { return 1.0; }
  let texel = G.misc.w;
  var s = 0.0;
  for (var y = -1; y <= 1; y = y + 1) {
    for (var x = -1; x <= 1; x = x + 1) {
      s = s + textureSampleCompareLevel(shadowTex, shadowSamp, uv + vec2<f32>(f32(x), f32(y)) * texel, ndc.z - 0.018);
    }
  }
  return s / 9.0;
}
fn causticAt(wp: vec3<f32>) -> f32 {
  let uv = fract(wp.xz * 0.95 + vec2<f32>(G.cam.w * 0.012, G.cam.w * 0.008));
  return textureSampleLevel(causticTex, linSamp, uv, 0.0).r;
}
fn envColor(r: vec3<f32>) -> vec3<f32> {
  let sky = mix(vec3<f32>(0.98, 0.90, 0.78), vec3<f32>(0.62, 0.74, 0.82), smoothstep(-0.05, 0.65, r.y));
  let sun = pow(max(dot(r, normalize(vec3<f32>(-0.42, 0.72, 0.52))), 0.0), 48.0) * vec3<f32>(1.0, 0.88, 0.68);
  let band = smoothstep(0.58, 0.70, r.y) * 0.10;
  return sky * 1.02 + sun * 0.9 + vec3<f32>(band);
}
fn lit(wp: vec3<f32>, n: vec3<f32>, albedo: vec3<f32>, rough: f32, emit: f32, sscale: f32) -> vec3<f32> {
  let L = normalize(-G.light.xyz);
  let V = normalize(G.cam.xyz - wp);
  let ndl = max(dot(n, L), 0.0);
  let sh = shadowAt(wp, n) * sscale;
  let hemi = mix(vec3<f32>(0.30, 0.40, 0.52), vec3<f32>(1.0, 0.93, 0.80), n.y * 0.5 + 0.5);
  let amb = hemi * 0.19;
  let diff = vec3<f32>(1.0, 0.91, 0.74) * ndl * sh * 1.62;
  let fill = max(dot(n, normalize(vec3<f32>(0.55, 0.25, -0.5))), 0.0) * vec3<f32>(0.10, 0.14, 0.20);
  let fill2 = max(dot(n, normalize(vec3<f32>(-0.6, 0.3, 0.25))), 0.0) * vec3<f32>(0.16, 0.13, 0.10);
  let H = normalize(L + V);
  let spec = pow(max(dot(n, H), 0.0), mix(96.0, 10.0, rough)) * (1.0 - rough) * 0.55 * sh;
  return albedo * (amb + diff + fill + fill2) + vec3<f32>(spec) + albedo * emit;
}

struct Surf {
  albedo: vec3<f32>,
  normal: vec3<f32>,
  rough: f32,
  emit: f32,
  alpha: f32,
};

fn surfFor(mat: f32, base: vec3<f32>, wp: vec3<f32>, n0: vec3<f32>, uv: vec2<f32>, lp: vec3<f32>) -> Surf {
  var s: Surf;
  s.albedo = base;
  s.normal = n0;
  s.rough = 0.72;
  s.emit = 0.0;
  s.alpha = 1.0;
  let m = i32(round(mat));
  if (m == 3) {
    let row = fract(lp.y * 34.0);
    let line = smoothstep(0.0, 0.16, row) * smoothstep(1.0, 0.84, row);
    s.albedo = base * (0.80 + 0.22 * line);
    s.rough = 0.55;
  } else if (m == 4) {
    let g = sin(lp.x * 74.0 + sin(lp.z * 15.0) * 3.0) * 0.5 + 0.5;
    s.albedo = base * (0.86 + 0.15 * g);
    s.rough = 0.82;
  } else if (m == 5) {
    let w = sin((lp.x + lp.z) * 190.0);
    s.albedo = base * (0.90 + 0.10 * w);
    s.normal = normalize(n0 + vec3<f32>(w * 0.16, 0.0, w * 0.16));
    s.rough = 0.42;
  } else if (m == 6) {
    let b = fract(lp.y * 18.0) + fract(lp.x * 7.0) * 0.25;
    s.albedo = base * (0.84 + 0.16 * smoothstep(0.0, 0.2, b));
    s.rough = 0.92;
  } else if (m == 8) {
    let n = noise2(lp.xz * 42.0 + lp.y * 9.0);
    s.albedo = base * (0.78 + 0.42 * n);
    s.rough = 0.96;
  } else if (m == 9) {
    s.emit = 1.7;
    s.rough = 0.3;
  } else if (m == 10) {
    s.albedo = base * (0.88 + 0.18 * sin(lp.y * 34.0));
    s.rough = 0.7;
  } else if (m == 12) {
    let n = noise2(lp.xz * 55.0);
    s.albedo = base * (0.90 + 0.16 * n);
    let t = G.cam.w * 0.7;
    let c1 = sin(lp.x * 96.0 + sin(lp.z * 31.0 + t) * 2.0 + t);
    let c2 = sin(lp.z * 84.0 + sin(lp.x * 25.0 - t) * 2.0 - t * 0.8);
    let caus = pow(max(c1 * c2, 0.0), 3.0);
    s.albedo = s.albedo + vec3<f32>(0.14, 0.20, 0.15) * caus * 0.8;
    s.albedo = s.albedo * (0.97 + 0.05 * sin(lp.x * 70.0 + sin(lp.z * 23.0) * 2.0));
    s.rough = 0.9;
  } else if (m == 13) {
    let n = noise2(lp.xz * 95.0);
    s.albedo = base * (0.88 + 0.22 * n);
    s.rough = 0.96;
  } else if (m == 14) {
    let n = noise2(lp.xz * 32.0);
    s.albedo = base * (0.80 + 0.34 * n);
    s.rough = 0.9;
  } else if (m == 16) {
    let c = floor(lp.xz * 46.0);
    let h = hash21(c);
    s.albedo = base * (0.82 + 0.26 * h);
    s.rough = 0.86;
  } else if (m == 19) {
    let n = noise2(lp.xz * 22.0 + lp.y * 11.0);
    s.albedo = base * (0.94 + 0.07 * n);
    s.rough = 0.86;
  } else if (m == 20) {
    let n = noise2(lp.xz * 44.0 + lp.y * 22.0);
    s.albedo = mix(base, vec3<f32>(0.33, 0.60, 0.48), 0.30 + 0.32 * n);
    s.rough = 0.62;
  } else if (m == 21) {
    s.albedo = strataColor(uv.y, lp.x + lp.z);
    s.rough = 0.9;
  } else if (m == 23) {
    s.albedo = base;
    s.rough = 0.08;
    s.emit = 0.06;
  } else if (m == 1) {
    s.albedo = base;
    s.rough = 0.05;
    s.alpha = 0.5;
  } else if (m == 7) {
    s.albedo = base * 0.95;
    s.rough = 0.95;
  } else if (m == 15) {
    let n = noise2(lp.xz * 26.0 + lp.y * 6.0);
    s.albedo = base * (0.90 + 0.12 * n);
    let sx = abs(fract(lp.x * 2.0 + 0.25) - 0.5);
    let sy = abs(fract(lp.y * 3.0 + 0.2) - 0.5);
    let seam = smoothstep(0.46, 0.5, sx) + smoothstep(0.46, 0.5, sy);
    s.albedo = s.albedo * (1.0 - 0.10 * clamp(seam, 0.0, 1.0));
    let wl = G.misc.x;
    let wet = smoothstep(wl + 0.12, wl - 0.05, wp.y);
    s.albedo = mix(s.albedo, s.albedo * vec3<f32>(0.62, 0.70, 0.62), wet * 0.65);
    s.rough = mix(0.9, 0.55, wet);
  } else if (m == 17) {
    s.albedo = paperColor(wp, n0);
    s.emit = 0.62;
    s.rough = 1.0;
  } else if (m == 11) {
    s.rough = 0.34;
  } else if (m == 24) {
    s.albedo = base;
    s.rough = 0.9;
  }
  return s;
}
fn applyUnderwater(wp: vec3<f32>, n: vec3<f32>, col: vec3<f32>) -> vec3<f32> {
  let wl = G.misc.x;
  if (wp.y >= wl) { return col; }
  let d = clamp((wl - wp.y) / 1.45, 0.0, 1.0);
  let tint = mix(G.palA.rgb, G.palB.rgb, 0.72);
  var c = mix(col, col * tint * 1.25 + tint * 0.10, d * 0.72);
  let cs = 0.0;
  c = c + vec3<f32>(0.52, 0.82, 0.72) * cs * (1.0 - d * 0.35) * 0.06 * max(n.y, 0.0);
  return c;
}
`;

  const STATIC_VS = /* wgsl */`
struct In {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) mat: f32,
  @location(4) uv: vec2<f32>,
};
struct Out {
  @builtin(position) pos: vec4<f32>,
  @location(0) wp: vec3<f32>,
  @location(1) n: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) uv: vec2<f32>,
  @location(4) mat: f32,
  @location(5) sh: vec4<f32>,
  @location(6) lp: vec3<f32>,
};
@vertex fn vs(in: In) -> Out {
  var o: Out;
  var lp = in.pos;
  if (i32(round(in.mat)) == 10) {
    lp.x = lp.x + sin(G.cam.w * 1.8 + in.pos.y * 9.0) * 0.016;
    lp.z = lp.z + cos(G.cam.w * 1.4 + in.pos.y * 7.0) * 0.010;
  }
  let wp = jellyPos(lp);
  o.pos = G.viewProj * vec4<f32>(wp, 1.0);
  o.wp = wp;
  o.n = jellyN(in.normal);
  o.color = in.color;
  o.uv = in.uv;
  o.mat = in.mat;
  o.lp = in.pos;
  o.sh = G.lightVP * vec4<f32>(wp, 1.0);
  return o;
}
@fragment fn fs(in: Out) -> @location(0) vec4<f32> {
  var s = surfFor(in.mat, in.color, in.wp, normalize(in.n), in.uv, in.lp);
  if (i32(round(in.mat)) == 17) {
    return vec4<f32>(s.albedo, 1.0);
  }
  var sscale = 1.0;
  let mm = i32(round(in.mat));
  if (mm == 15 || mm == 21) { sscale = 0.0; }
  var col = lit(in.wp, normalize(s.normal), s.albedo, s.rough, s.emit, sscale);
  col = applyUnderwater(in.wp, normalize(s.normal), col);
  return vec4<f32>(col, 1.0);
}
`;

  const INST_VS = /* wgsl */`
struct In {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};
struct Out {
  @builtin(position) pos: vec4<f32>,
  @location(0) wp: vec3<f32>,
  @location(1) n: vec3<f32>,
  @location(2) color: vec4<f32>,
  @location(3) uv: vec2<f32>,
  @location(4) mat: f32,
  @location(5) sh: vec4<f32>,
  @location(6) lp: vec3<f32>,
  @location(7) params: vec4<f32>,
};
@vertex fn vs(in: In, @builtin(instance_index) ii: u32) -> Out {
  let inst = insts[ii];
  var lp = (inst.model * vec4<f32>(in.pos, 1.0)).xyz;
  let m = i32(round(inst.params.x));
  if (m == 10) {
    lp.x = lp.x + sin(G.cam.w * 1.9 + lp.y * 8.0) * 0.02;
  }
  let wp = jellyPos(lp);
  var n = normalize((inst.model * vec4<f32>(in.normal, 0.0)).xyz);
  n = jellyN(n);
  var o: Out;
  o.pos = G.viewProj * vec4<f32>(wp, 1.0);
  o.wp = wp;
  o.n = n;
  o.color = inst.color;
  o.uv = in.uv;
  o.mat = inst.params.x;
  o.lp = lp;
  o.params = inst.params;
  o.sh = G.lightVP * vec4<f32>(wp, 1.0);
  return o;
}
@fragment fn fs(in: Out) -> @location(0) vec4<f32> {
  var s = surfFor(in.mat, in.color.rgb, in.wp, normalize(in.n), in.uv, in.lp);
  if (in.params.z > 0.5) {
    // 集装箱波纹
    let w = sin((in.lp.x + in.lp.z) * 260.0);
    s.albedo = s.albedo * (0.90 + 0.11 * w);
    s.normal = normalize(s.normal + vec3<f32>(w * 0.22, 0.0, w * 0.22));
    s.rough = 0.42;
  }
  var col = lit(in.wp, normalize(s.normal), s.albedo, s.rough, s.emit + in.params.y, 1.0);
  col = applyUnderwater(in.wp, normalize(s.normal), col);
  return vec4<f32>(col, in.color.a * s.alpha);
}
`;

  const GULL_VS = /* wgsl */`
struct In {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};
struct Out {
  @builtin(position) pos: vec4<f32>,
  @location(0) wp: vec3<f32>,
  @location(1) n: vec3<f32>,
  @location(2) lc: vec3<f32>,
  @location(3) flap: f32,
  @location(4) sh: vec4<f32>,
};
@vertex fn vs(in: In, @builtin(instance_index) ii: u32) -> Out {
  let inst = insts[ii];
  var p = in.pos;
  if (in.uv.x > 0.5) {
    let a = sin(G.cam.w * 9.0 + inst.params.y) * 0.62;
    let c = cos(a);
    let s = sin(a);
    p = vec3<f32>(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
  }
  let wp = jellyPos((inst.model * vec4<f32>(p, 1.0)).xyz);
  var o: Out;
  o.pos = G.viewProj * vec4<f32>(wp, 1.0);
  o.wp = wp;
  o.n = jellyN(normalize((inst.model * vec4<f32>(in.normal, 0.0)).xyz));
  o.lc = in.pos;
  o.flap = inst.params.y;
  o.sh = G.lightVP * vec4<f32>(wp, 1.0);
  return o;
}
@fragment fn fs(in: Out) -> @location(0) vec4<f32> {
  var base = vec3<f32>(0.96, 0.95, 0.91);
  let az = abs(in.lc.z);
  if (az > 0.17) { base = vec3<f32>(0.10, 0.11, 0.12); }
  else if (az > 0.035) { base = vec3<f32>(0.62, 0.66, 0.70); }
  if (in.lc.x > 0.12) { base = vec3<f32>(0.88, 0.68, 0.24); }
  let n = normalize(in.n);
  var col = lit(in.wp, n, base, 0.65, 0.0, 1.0);
  return vec4<f32>(col, 1.0);
}
`;

  const FISH_VS = /* wgsl */`
struct In {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};
struct Out {
  @builtin(position) pos: vec4<f32>,
  @location(0) wp: vec3<f32>,
  @location(1) n: vec3<f32>,
  @location(2) color: vec4<f32>,
  @location(3) sh: vec4<f32>,
};
@vertex fn vs(in: In, @builtin(instance_index) ii: u32) -> Out {
  let inst = insts[ii];
  var p = in.pos;
  let w = sin(G.cam.w * 7.0 + inst.params.y) * 0.35;
  if (p.x < -0.3) {
    p.z = p.z + w * (abs(p.x) - 0.3) * 1.6;
  }
  let wp = jellyPos((inst.model * vec4<f32>(p, 1.0)).xyz);
  var o: Out;
  o.pos = G.viewProj * vec4<f32>(wp, 1.0);
  o.wp = wp;
  o.n = jellyN(normalize((inst.model * vec4<f32>(in.normal, 0.0)).xyz));
  o.color = inst.color;
  o.sh = G.lightVP * vec4<f32>(wp, 1.0);
  return o;
}
@fragment fn fs(in: Out) -> @location(0) vec4<f32> {
  var col = lit(in.wp, normalize(in.n), in.color.rgb, 0.45, 0.0, 1.0);
  col = applyUnderwater(in.wp, normalize(in.n), col);
  return vec4<f32>(col, 1.0);
}
`;

  const RING_VS = /* wgsl */`
struct In {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};
struct Out {
  @builtin(position) pos: vec4<f32>,
  @location(0) wp: vec3<f32>,
  @location(1) n: vec3<f32>,
  @location(2) band: f32,
  @location(3) sh: vec4<f32>,
};
@vertex fn vs(in: In, @builtin(instance_index) ii: u32) -> Out {
  let inst = insts[ii];
  let wp = jellyPos((inst.model * vec4<f32>(in.pos, 1.0)).xyz);
  var o: Out;
  o.pos = G.viewProj * vec4<f32>(wp, 1.0);
  o.wp = wp;
  o.n = jellyN(normalize((inst.model * vec4<f32>(in.normal, 0.0)).xyz));
  o.band = in.uv.x;
  o.sh = G.lightVP * vec4<f32>(wp, 1.0);
  return o;
}
@fragment fn fs(in: Out) -> @location(0) vec4<f32> {
  let base = mix(vec3<f32>(0.92, 0.44, 0.16), vec3<f32>(0.96, 0.94, 0.88), in.band);
  let col = lit(in.wp, normalize(in.n), base, 0.6, 0.0, 1.0);
  return vec4<f32>(col, 1.0);
}
`;

  const CUSTOM_VS = /* wgsl */`
struct Obj {
  model: mat4x4<f32>,
  color: vec4<f32>,
  params: vec4<f32>,
};
@group(1) @binding(0) var<uniform> O: Obj;
struct In {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
};
struct Out {
  @builtin(position) pos: vec4<f32>,
  @location(0) wp: vec3<f32>,
  @location(1) n: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) mat: f32,
  @location(4) sh: vec4<f32>,
};
@vertex fn vs(in: In) -> Out {
  let lp = (O.model * vec4<f32>(in.pos, 1.0)).xyz;
  let wp = jellyPos(lp);
  var o: Out;
  o.pos = G.viewProj * vec4<f32>(wp, 1.0);
  o.wp = wp;
  o.n = jellyN(normalize((O.model * vec4<f32>(in.normal, 0.0)).xyz));
  o.color = in.color * O.color.rgb;
  o.mat = O.params.x;
  o.sh = G.lightVP * vec4<f32>(wp, 1.0);
  return o;
}
@fragment fn fs(in: Out) -> @location(0) vec4<f32> {
  let s = surfFor(in.mat, in.color, in.wp, normalize(in.n), vec2<f32>(0.0), in.wp);
  var col = lit(in.wp, normalize(s.normal), s.albedo, s.rough, s.emit + O.params.y, 1.0);
  col = applyUnderwater(in.wp, normalize(s.normal), col);
  return vec4<f32>(col, O.color.a);
}
`;

  const SHADOW_STATIC_VS = /* wgsl */`
struct In {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) mat: f32,
  @location(4) uv: vec2<f32>,
};
@vertex fn vs(in: In) -> @builtin(position) vec4<f32> {
  return G.lightVP * vec4<f32>(jellyPos(in.pos), 1.0);
}
`;
  const SHADOW_INST_VS = /* wgsl */`
struct In {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};
@vertex fn vs(in: In, @builtin(instance_index) ii: u32) -> @builtin(position) vec4<f32> {
  let inst = insts[ii];
  return G.lightVP * vec4<f32>(jellyPos((inst.model * vec4<f32>(in.pos, 1.0)).xyz), 1.0);
}
`;
  const SHADOW_CUSTOM_VS = /* wgsl */`
struct Obj {
  model: mat4x4<f32>,
  color: vec4<f32>,
  params: vec4<f32>,
};
@group(1) @binding(0) var<uniform> O: Obj;
struct In {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
};
@vertex fn vs(in: In) -> @builtin(position) vec4<f32> {
  return G.lightVP * vec4<f32>(jellyPos((O.model * vec4<f32>(in.pos, 1.0)).xyz), 1.0);
}
`;

  const CAUSTIC_FS = /* wgsl */`
@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  return vec4<f32>(p[vi], 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = pos.xy * G.screen.zw;
  var p = uv * 26.0;
  let t = G.cam.w * 0.35;
  var c = 0.0;
  for (var i = 0; i < 3; i = i + 1) {
    let a = 1.7 + f32(i) * 0.55;
    p = vec2<f32>(p.x * cos(a) - p.y * sin(a), p.x * sin(a) + p.y * cos(a)) + vec2<f32>(1.3, 0.7);
    c = c + pow(abs(sin(p.x * 1.3 + t) + sin(p.y * 1.1 - t * 0.8)), 4.0);
  }
  c = smoothstep(0.50, 1.30, c * 0.34);
  return vec4<f32>(c, 0.0, 0.0, 1.0);
}
`;

  const WATER_VS = /* wgsl */`
struct In {
  @location(0) pos: vec3<f32>,
  @location(1) uv: vec2<f32>,
};
struct Out {
  @builtin(position) pos: vec4<f32>,
  @location(0) wp: vec3<f32>,
  @location(1) n: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) vdepth: f32,
};
@vertex fn vs(in: In) -> Out {
  let texel = 2.0 / 64.0;
  let c = textureSampleLevel(waterTex, linSamp, in.uv, 0.0);
  let hl = textureSampleLevel(waterTex, linSamp, in.uv - vec2<f32>(texel, 0.0), 0.0).r;
  let hr = textureSampleLevel(waterTex, linSamp, in.uv + vec2<f32>(texel, 0.0), 0.0).r;
  let hd = textureSampleLevel(waterTex, linSamp, in.uv - vec2<f32>(0.0, texel), 0.0).r;
  let hu = textureSampleLevel(waterTex, linSamp, in.uv + vec2<f32>(0.0, texel), 0.0).r;
  let dx = 0.1625;
  let nx = (hl - hr) / (dx * 2.0) * 1.05;
  let nz = (hd - hu) / (dx * 2.0) * 1.05;
  let n = normalize(vec3<f32>(nx, 1.0, nz));
  let swell = sin(in.pos.x * 3.1 + G.cam.w * 1.25) * 0.024 + sin(in.pos.z * 2.35 - G.cam.w * 0.95) * 0.020;
  let p = vec3<f32>(in.pos.x, G.misc.x + c.r + swell, in.pos.z);
  let swx = cos(in.pos.x * 3.1 + G.cam.w * 1.25) * 0.024 * 3.1;
  let swz = cos(in.pos.z * 2.35 - G.cam.w * 0.95) * 0.020 * 2.35;
  let nn = normalize(n + vec3<f32>(-swx, 0.0, -swz));
  let wp = jellyPos(p);
  var o: Out;
  o.pos = G.viewProj * vec4<f32>(wp, 1.0);
  o.wp = wp;
  o.n = jellyN(nn);
  o.uv = in.uv;
  o.vdepth = o.pos.w;
  return o;
}
@fragment fn fs(in: Out) -> @location(0) vec4<f32> {
  var n = normalize(in.n);
  let rip = vec2<f32>(
    sin(in.wp.x * 58.0 + G.cam.w * 1.4) + sin(in.wp.z * 71.0 - G.cam.w * 1.1),
    cos(in.wp.z * 63.0 + G.cam.w * 1.2) + cos(in.wp.x * 49.0 - G.cam.w * 0.9)
  );
  n = normalize(n + vec3<f32>(rip.x * 0.045, 0.0, rip.y * 0.045));
  let V = normalize(G.cam.xyz - in.wp);
  let fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  let suv = in.pos.xy * G.screen.zw;
  let refrUV = clamp(suv + n.xz * 0.032 * vec2<f32>(1.0, -1.0), vec2<f32>(0.001), vec2<f32>(0.999));
  let sceneCol = textureSampleLevel(sceneColor, linSamp, refrUV, 0.0).rgb;
  let sd = textureSampleLevel(sceneDepth, depthSamp, refrUV, 0);
  let ndc = vec3<f32>(refrUV.x * 2.0 - 1.0, 1.0 - refrUV.y * 2.0, sd);
  var wpos = G.invViewProj * vec4<f32>(ndc, 1.0);
  wpos = wpos / wpos.w;
  let thickness = clamp((G.misc.x - wpos.y) / 1.7, 0.0, 1.0);
  let absorb = exp(-thickness * vec3<f32>(2.1, 0.72, 0.45));
  let deep = mix(G.palA.rgb, G.palB.rgb, 0.55);
  var refr = sceneCol * absorb + deep * (1.0 - absorb) * 0.85;
  let refl = envColor(reflect(-V, n));
  var col = mix(refr, refl, clamp(fres * 0.85 + 0.30, 0.0, 0.95));
  // 高光
  let L = normalize(-G.light.xyz);
  let H = normalize(L + V);
  col = col + vec3<f32>(1.0, 0.92, 0.78) * (pow(max(dot(n, H), 0.0), 320.0) * 2.6 + pow(max(dot(n, H), 0.0), 36.0) * 0.26 + pow(max(dot(n, H), 0.0), 8.0) * 0.05);
  // 水面细焦散
  let caus2 = textureSampleLevel(causticTex, linSamp, fract(in.wp.xz * 0.85 + vec2<f32>(G.cam.w * 0.01, G.cam.w * 0.007)), 0.0).r;
  col = col + G.palA.rgb * caus2 * 0.018;
  // 船体附近的白沫
  let sdx = in.wp.x - G.extra.x;
  let sdz = in.wp.z - G.extra.y;
  let shipFoam = smoothstep(0.34, 0.20, length(vec2<f32>(sdx * 1.0, sdz * 1.2))) * 0.35;
  let shipShade = smoothstep(0.46, 0.18, length(vec2<f32>(sdx, sdz * 1.5))) * 0.16;
  col = col * (1.0 - shipShade);
  // 泡沫
  let wt = textureSampleLevel(waterTex, linSamp, in.uv, 0.0);
  let lace = smoothstep(0.35, 0.95, sin(in.uv.x * 520.0 + G.cam.w * 0.9) * sin(in.uv.y * 470.0 - G.cam.w * 0.7) * 0.5 + 0.5);
  var foam = clamp(wt.g * 1.2 + shipFoam, 0.0, 1.0);
  let edge = min(min(in.uv.x, 1.0 - in.uv.x), min(in.uv.y, 1.0 - in.uv.y));
  let men = smoothstep(0.026, 0.0, edge);
  col = mix(col, vec3<f32>(0.94, 0.97, 0.93), foam * 0.75 + men * 0.55);
  // 边缘更通透一点
  let alpha = clamp(1.0 - men * 0.10, 0.0, 1.0);
  return vec4<f32>(col, alpha);
}
`;

  const WATER_SIDE_VS = /* wgsl */`
struct In {
  @location(0) pos: vec3<f32>,
  @location(1) uv: vec2<f32>,
  @location(2) aux: vec3<f32>,
};
struct Out {
  @builtin(position) pos: vec4<f32>,
  @location(0) wp: vec3<f32>,
  @location(1) n: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) aux: vec3<f32>,
};
@vertex fn vs(in: In) -> Out {
  let hs = textureSampleLevel(waterTex, linSamp, in.aux.xy, 0.0).r;
  let swell = sin(in.pos.x * 3.1 + G.cam.w * 1.25) * 0.024 + sin(in.pos.z * 2.35 - G.cam.w * 0.95) * 0.020;
  var p = in.pos;
  if (in.uv.y < 0.5) { p.y = G.misc.x + hs + swell; }
  let wp = jellyPos(p);
  let side = i32(round(in.aux.z));
  var n = vec3<f32>(0.0, 0.0, 1.0);
  if (side == 0) { n = vec3<f32>(0.0, 0.0, 1.0); }
  else if (side == 1) { n = vec3<f32>(0.0, 0.0, -1.0); }
  else if (side == 2) { n = vec3<f32>(-1.0, 0.0, 0.0); }
  else { n = vec3<f32>(1.0, 0.0, 0.0); }
  var o: Out;
  o.pos = G.viewProj * vec4<f32>(wp, 1.0);
  o.wp = wp;
  o.n = jellyN(n);
  o.uv = in.uv;
  o.aux = in.aux;
  return o;
}
@fragment fn fs(in: Out) -> @location(0) vec4<f32> {
  let t = clamp(in.uv.y, 0.0, 1.0);
  let V = normalize(G.cam.xyz - in.wp);
  let fres = pow(1.0 - abs(dot(normalize(in.n), V)), 3.0);
  let deep = mix(G.palA.rgb, G.palB.rgb, 0.55);
  var col = mix(G.palA.rgb * 0.82, deep, smoothstep(0.0, 0.9, t));
  col = col * (0.88 + 0.14 * sin(in.uv.x * 70.0 + in.wp.y * 9.0 + G.cam.w * 0.6));
  let caus = textureSampleLevel(causticTex, linSamp, fract(in.wp.xz * 0.34 + vec2<f32>(G.cam.w * 0.01, G.cam.w * 0.007)), 0.0).r;
  col = col + G.palA.rgb * caus * 0.18;
  let wt = textureSampleLevel(waterTex, linSamp, in.aux.xy, 0.0);
  col = mix(col, vec3<f32>(0.94, 0.97, 0.93), wt.g * 0.30);
  // 弯月面
  let men = smoothstep(0.06, 0.0, t);
  col = mix(col, vec3<f32>(1.0, 0.99, 0.94), men * 0.95);
  let shaft = pow(max(sin(in.wp.y * 7.0 + in.uv.x * 17.0 + G.cam.w * 0.5), 0.0), 3.0) * 0.10;
  col = col + G.palA.rgb * shaft;
  let bot = smoothstep(0.90, 1.0, t);
  col = mix(col, vec3<f32>(0.72, 0.82, 0.76), bot * 0.22);
  var alpha = 0.16 + 0.18 * fres + men * 0.62;
  alpha = clamp(alpha, 0.0, 0.92);
  return vec4<f32>(col, alpha);
}
`;

  const POST_FS = /* wgsl */`
struct PostIn {
  @builtin(position) pos: vec4<f32>,
};
@group(0) @binding(0) var hdr: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  return vec4<f32>(p[vi], 0.0, 1.0);
}
fn aces(x: vec3<f32>) -> vec3<f32> {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}
@fragment fn fs(in: PostIn) -> @location(0) vec4<f32> {
  let size = vec2<f32>(textureDimensions(hdr));
  let u = in.pos.xy / size;
  var col = textureSampleLevel(hdr, samp, u, 0.0).rgb;
  col = aces(col * 1.12);
  // 暖色分级与轻微对比
  col = mix(col, col * vec3<f32>(1.03, 0.99, 0.94), 0.6);
  let luma = dot(col, vec3<f32>(0.299, 0.587, 0.114));
  col = mix(vec3<f32>(luma), col, 1.16);
  col = (col - vec3<f32>(0.5)) * 1.10 + vec3<f32>(0.5);
  col = mix(col, col * vec3<f32>(0.96, 1.0, 1.05), (1.0 - luma) * 0.25);
  // 暗角
  let d = length(u - vec2<f32>(0.5, 0.48));
  col = col * (1.0 - 0.22 * smoothstep(0.22, 0.85, d));
  // 抖动
  var bayer = array<f32, 16>(0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  let bx = u32(in.pos.x) % 4u;
  let by = u32(in.pos.y) % 4u;
  let dith = (bayer[by * 4u + bx] / 16.0 - 0.5) / 255.0;
  col = col + vec3<f32>(dith);
  return vec4<f32>(clamp(col, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
`;

  globalThis.HarborShaders = {
    COMMON, STATIC_VS, INST_VS, GULL_VS, FISH_VS, RING_VS, CUSTOM_VS,
    SHADOW_STATIC_VS, SHADOW_INST_VS, SHADOW_CUSTOM_VS,
    CAUSTIC_FS, WATER_VS, WATER_SIDE_VS, POST_FS
  };
})();


/* 果冻港湾 · WebGPU 渲染器 */
(function () {
  'use strict';
  const C = globalThis.HarborCore;
  const S = globalThis.HarborScene;
  const SH = globalThis.HarborShaders;
  const L = C.L;
  const clamp = C.clamp;

  /* ---------------- 矩阵 ---------------- */
  function m4() { return new Float32Array(16); }
  function ident(o) { o.fill(0); o[0] = o[5] = o[10] = o[15] = 1; return o; }
  function mul(o, a, b) {
    for (let c = 0; c < 4; c++) {
      const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
      o[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
      o[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
      o[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      o[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return o;
  }
  function trs(o, x, y, z, yaw, pitch, roll, sx, sy, sz) {
    yaw = yaw || 0; pitch = pitch || 0; roll = roll || 0;
    sx = sx === undefined ? 1 : sx; sy = sy === undefined ? 1 : sy; sz = sz === undefined ? 1 : sz;
    const cy = Math.cos(yaw), sy2 = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);
    // R = Ry * Rz * Rx
    // 与本场景的 heading 约定一致：x' = c*x - s*z, z' = s*x + c*z
    const r00 = cy * cp, r01 = -cy * sp * cr - sy2 * sr, r02 = cy * sp * sr - sy2 * cr;
    const r10 = sp, r11 = cp * cr, r12 = -cp * sr;
    const r20 = sy2 * cp, r21 = -sy2 * sp * cr + cy * sr, r22 = sy2 * sp * sr + cy * cr;
    o[0] = r00 * sx; o[1] = r10 * sx; o[2] = r20 * sx; o[3] = 0;
    o[4] = r01 * sy; o[5] = r11 * sy; o[6] = r21 * sy; o[7] = 0;
    o[8] = r02 * sz; o[9] = r12 * sz; o[10] = r22 * sz; o[11] = 0;
    o[12] = x; o[13] = y; o[14] = z; o[15] = 1;
    return o;
  }
  function translate(o, x, y, z) { ident(o); o[12] = x; o[13] = y; o[14] = z; return o; }
  function scaleM(o, x, y, z) { ident(o); o[0] = x; o[5] = y; o[10] = z; return o; }
  function fromTo(o, ax, ay, az, bx, by, bz, r) {
    let dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz) || 0.0001;
    dx /= len; dy /= len; dz /= len;
    // 从 +Y 到 dir 的四元数
    let qx, qy, qz, qw;
    const dot = dy;
    if (dot < -0.9999) { qx = 1; qy = 0; qz = 0; qw = 0; }
    else {
      qx = dz; qy = 0; qz = -dx; qw = 1 + dot;
      const ql = Math.hypot(qx, qy, qz, qw) || 1;
      qx /= ql; qy /= ql; qz /= ql; qw /= ql;
    }
    const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
    const xx = qx * x2, xy = qx * y2, xz = qx * z2;
    const yy = qy * y2, yz = qy * z2, zz = qz * z2;
    const wx = qw * x2, wy = qw * y2, wz = qw * z2;
    o[0] = (1 - (yy + zz)) * r * 2; o[1] = (xy + wz) * r * 2; o[2] = (xz - wy) * r * 2; o[3] = 0;
    o[4] = (xy - wz) * len; o[5] = (1 - (xx + zz)) * len; o[6] = (yz + wx) * len; o[7] = 0;
    o[8] = (xz + wy) * r * 2; o[9] = (yz - wx) * r * 2; o[10] = (1 - (xx + yy)) * r * 2; o[11] = 0;
    o[12] = (ax + bx) / 2; o[13] = (ay + by) / 2; o[14] = (az + bz) / 2; o[15] = 1;
    return o;
  }
  function perspective(o, fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    o.fill(0);
    o[0] = f / aspect; o[5] = f;
    o[10] = far / (near - far); o[11] = -1;
    o[14] = near * far / (near - far);
    return o;
  }
  function ortho(o, l, r, b, t, n, f) {
    o.fill(0);
    o[0] = 2 / (r - l); o[5] = 2 / (t - b);
    o[10] = -1 / (f - n);
    o[12] = -(r + l) / (r - l); o[13] = -(t + b) / (t - b); o[14] = -n / (f - n); o[15] = 1;
    return o;
  }
  function lookAt(o, ex, ey, ez, tx, ty, tz, ux, uy, uz) {
    let zx = ex - tx, zy = ey - ty, zz = ez - tz;
    let zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
    let xx = uy * zz - uz * zy, xy = uz * zx - ux * zz, xz = ux * zy - uy * zx;
    let xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    o[0] = xx; o[1] = yx; o[2] = zx; o[3] = 0;
    o[4] = xy; o[5] = yy; o[6] = zy; o[7] = 0;
    o[8] = xz; o[9] = yz; o[10] = zz; o[11] = 0;
    o[12] = -(xx * ex + xy * ey + xz * ez);
    o[13] = -(yx * ex + yy * ey + yz * ez);
    o[14] = -(zx * ex + zy * ey + zz * ez);
    o[15] = 1;
    return o;
  }
  function invert(o, a) {
    const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
    const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!det) return ident(o);
    det = 1 / det;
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
  }

  function hexRGB(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255, 1];
  }
  const toHalf = (() => {
    const f = new Float32Array(1), i = new Int32Array(f.buffer);
    return (val) => {
      f[0] = val;
      const x = i[0];
      let bits = (x >> 16) & 0x8000;
      let m = (x >> 12) & 0x07ff;
      const e = (x >> 23) & 0xff;
      if (e < 103) return bits;
      if (e > 142) { bits |= 0x7c00; return bits; }
      if (e < 113) { m |= 0x0800; bits |= (m >> (114 - e)) + ((m >> (113 - e)) & 1); return bits; }
      bits |= ((e - 112) << 10) | (m >> 1);
      bits += m & 1;
      return bits;
    };
  })();

  /* ---------------- 实例数据 ---------------- */
  const INST_FLOATS = 24;
  const CAPS = { cube: 1400, cyl: 700, container: 240, gull: 16, fish: 80, ring: 2, under: 160, above: 240 };

  function pushInst(list, m, color, params) {
    list.push(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], m[12], m[13], m[14], m[15],
      color[0], color[1], color[2], color[3] === undefined ? 1 : color[3],
      params[0], params[1] || 0, params[2] || 0, params[3] === undefined ? 1 : params[3]);
  }

  /* ---------------- 渲染器 ---------------- */
  class Renderer {
    constructor(device, context, format, canvas, harbor) {
      this.device = device;
      this.harbor = harbor;
      this.ctx = context;
      this.format = format;
      this.canvas = canvas;
      this.time = 0;
      this.camPos = [5, 3, 5];
      this.lightDir = new Float32Array([0.52, -0.82, -0.38]);
      this.jelly = m4();
      this.viewProj = m4();
      this.lightVP = m4();
      this.invViewProj = m4();
      this.objSlots = 0;
      this.objData = new Float32Array(64 * 64);
      this.inst = {};
      for (const k of Object.keys(CAPS)) this.inst[k] = [];
      this.initStatic();
      this.initBuffers();
      this.initPipelines();
      this.resize(true);
    }

    initStatic() {
      const d = this.device;
      const data = S.makeStatic();
      this.staticCount = data.length / 12;
      this.staticBuf = d.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(this.staticBuf, 0, data);

      const mk = (arr, fv) => {
        const b = d.createBuffer({ size: arr.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
        d.queue.writeBuffer(b, 0, arr);
        return { buf: b, count: arr.length / (fv || 8) };
      };
      this.meshCube = mk(S.cubeMesh());
      this.meshCyl = mk(S.cylinderMesh(12));
      this.meshGull = mk(S.gullMesh());
      this.meshFish = mk(S.fishMesh());
      this.meshRing = mk(S.ringMesh());
      this.meshSphere = mk(S.sphereMesh(7, 12));
      this.hulls = [
        mk(S.hullMesh(1.72, 0.44, 0.36, 0.28, [0.10, 0.16, 0.28], [0.56, 0.12, 0.10], [0.24, 0.27, 0.25]), 9),
        mk(S.hullMesh(0.42, 0.19, 0.12, 0.12, [0.07, 0.07, 0.075], [0.32, 0.07, 0.06], [0.20, 0.20, 0.19]), 9),
        mk(S.hullMesh(0.46, 0.17, 0.14, 0.10, [0.92, 0.91, 0.87], [0.55, 0.12, 0.10], [0.55, 0.48, 0.36]), 9),
        mk(S.hullMesh(0.46, 0.17, 0.14, 0.10, [0.90, 0.89, 0.85], [0.14, 0.25, 0.34], [0.55, 0.48, 0.36]), 9),
        mk(S.hullMesh(0.52, 0.16, 0.12, 0.07, [0.94, 0.93, 0.88], [0.14, 0.22, 0.32], [0.60, 0.52, 0.38]), 9),
        mk(S.hullMesh(0.52, 0.16, 0.12, 0.07, [0.93, 0.92, 0.87], [0.42, 0.12, 0.09], [0.60, 0.52, 0.38]), 9)
      ];

      // 水面网格
      const N = 64, half = L.half, step = (half * 2) / N;
      const wv = [], wiv = [];
      const mask = (i, j) => i >= 0 && j >= 0 && i < N && j < N && (this.harbor ? this.harbor.water.mask[j * N + i] : true);
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        if (!mask(i, j)) continue;
        const x0 = -half + i * step, z0 = -half + j * step, x1 = x0 + step, z1 = z0 + step;
        const u0 = i / N, v0 = j / N, u1 = (i + 1) / N, v1 = (j + 1) / N;
        wv.push(x0, 0, z0, u0, v0, x1, 0, z0, u1, v0, x1, 0, z1, u1, v1);
        wv.push(x0, 0, z0, u0, v0, x1, 0, z1, u1, v1, x0, 0, z1, u0, v1);
      }
      this.waterCount = wv.length / 5;
      this.waterBuf = d.createBuffer({ size: wv.length * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(this.waterBuf, 0, new Float32Array(wv));

      // 水体侧面
      const sv = [];
      const addSide = (ax, az, bx, bz, nx, nz, tu0, tv0, tu1, tv1, side) => {
        const h0 = C.terrainHeight(ax, az), h1 = C.terrainHeight(bx, bz);
        if (h0 > L.waterY - 0.01 || h1 > L.waterY - 0.01) return;
        const ox = nx * 0.05, oz = nz * 0.05;
        const p0 = [ax + ox, L.waterY, az + oz], p1 = [bx + ox, L.waterY, bz + oz];
        const p2 = [bx + ox, h1, bz + oz], p3 = [ax + ox, h0, az + oz];
        sv.push(...p0, 0, 0, tu0, tv0, side, ...p1, 1, 0, tu1, tv0, side, ...p2, 1, 1, tu1, tv1, side);
        sv.push(...p0, 0, 0, tu0, tv0, side, ...p2, 1, 1, tu1, tv1, side, ...p3, 0, 1, tu0, tv1, side);
      };
      for (let i = 0; i < N; i++) {
        const x0 = -half + i * step, x1 = x0 + step;
        addSide(x0, half, x1, half, 0, 1, i / N, 1, (i + 1) / N, 1, 0);
        addSide(x1, -half, x0, -half, 0, -1, (i + 1) / N, 0, i / N, 0, 1);
        const z0 = -half + i * step, z1 = z0 + step;
        addSide(-half, z1, -half, z0, -1, 0, 0, (i + 1) / N, 0, i / N, 2);
        addSide(half, z0, half, z1, 1, 0, 1, i / N, 1, (i + 1) / N, 3);
      }
      this.sideCount = sv.length / 8;
      this.sideBuf = d.createBuffer({ size: sv.length * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(this.sideBuf, 0, new Float32Array(sv));
    }

    initBuffers() {
      const d = this.device;
      this.globals = new Float32Array(128);
      this.globalsBuf = d.createBuffer({ size: 512, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.objBuf = d.createBuffer({ size: 64 * 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.instBufs = {};
      for (const k of Object.keys(CAPS)) {
        const size = CAPS[k] * INST_FLOATS * 4;
        this.instBufs[k] = d.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      }
    }

    initPipelines() {
      const d = this.device;
      const mainEntries = [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 5, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 8, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 9, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'non-filtering' } }
      ];
      this.mainBGL = d.createBindGroupLayout({ entries: mainEntries });
      this.shadowBGL = d.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
          { binding: 8, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }
        ]
      });
      this.causticBGL = d.createBindGroupLayout({
        entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }]
      });
      this.customBGL = d.createBindGroupLayout({
        entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 96 } }]
      });
      this.postBGL = d.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } }
        ]
      });
      const mainLayout = d.createPipelineLayout({ bindGroupLayouts: [this.mainBGL] });
      const customLayout = d.createPipelineLayout({ bindGroupLayouts: [this.mainBGL, this.customBGL] });
      const shadowLayout = d.createPipelineLayout({ bindGroupLayouts: [this.shadowBGL] });
      const shadowCustomLayout = d.createPipelineLayout({ bindGroupLayouts: [this.shadowBGL, this.customBGL] });
      const causticLayout = d.createPipelineLayout({ bindGroupLayouts: [this.causticBGL] });
      const postLayout = d.createPipelineLayout({ bindGroupLayouts: [this.postBGL] });
      this.mainLayout = mainLayout;
      this.customLayout = customLayout;

      const staticLayout = {
        arrayStride: 48,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x3' },
          { shaderLocation: 3, offset: 36, format: 'float32' },
          { shaderLocation: 4, offset: 40, format: 'float32x2' }
        ]
      };
      const primLayout = {
        arrayStride: 32,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x2' }
        ]
      };
      const customVLayout = {
        arrayStride: 36,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x3' }
        ]
      };
      const waterLayout = {
        arrayStride: 20,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x2' }
        ]
      };
      const sideLayout = {
        arrayStride: 32,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x2' },
          { shaderLocation: 2, offset: 20, format: 'float32x3' }
        ]
      };
      this.layouts = { static: staticLayout, prim: primLayout, custom: customVLayout, water: waterLayout, side: sideLayout };

      const mkPipe = (vs, fs, buffers, layout, targetFormat, opts) => {
        opts = opts || {};
        return d.createRenderPipeline({
          layout,
          vertex: { module: vs, entryPoint: 'vs', buffers },
          fragment: fs ? {
            module: fs, entryPoint: 'fs', targets: [{
              format: targetFormat,
              blend: opts.blend ? {
                color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
              } : undefined
            }]
          } : undefined,
          primitive: { topology: 'triangle-list', cullMode: opts.cull || 'none' },
          depthStencil: opts.depth ? {
            format: opts.depthFormat || 'depth32float',
            depthWriteEnabled: opts.depthWrite !== false,
            depthCompare: opts.depthCompare || 'less',
            depthBias: opts.bias || 0,
            depthBiasSlopeScale: opts.biasSlope || 0
          } : undefined,
          multisample: { count: 1 }
        });
      };
      const mod = (code) => d.createShaderModule({ code });
      const M = {
        static: mod(SH.COMMON + SH.STATIC_VS),
        inst: mod(SH.COMMON + SH.INST_VS),
        gull: mod(SH.COMMON + SH.GULL_VS),
        fish: mod(SH.COMMON + SH.FISH_VS),
        ring: mod(SH.COMMON + SH.RING_VS),
        custom: mod(SH.COMMON + SH.CUSTOM_VS),
        shadowS: mod(SH.COMMON + SH.SHADOW_STATIC_VS),
        shadowI: mod(SH.COMMON + SH.SHADOW_INST_VS),
        shadowC: mod(SH.COMMON + SH.SHADOW_CUSTOM_VS),
        caustic: mod(SH.COMMON + SH.CAUSTIC_FS),
        water: mod(SH.COMMON + SH.WATER_VS),
        side: mod(SH.COMMON + SH.WATER_SIDE_VS),
        post: mod(SH.POST_FS)
      };
      this.modules = M;
      const hdr = 'rgba16float';
      this.pipes = {};
      this.pipes.static = mkPipe(M.static, M.static, [staticLayout], mainLayout, hdr, { depth: true });
      this.pipes.inst = mkPipe(M.inst, M.inst, [primLayout], mainLayout, hdr, { depth: true });
      this.pipes.gull = mkPipe(M.gull, M.gull, [primLayout], mainLayout, hdr, { depth: true });
      this.pipes.fish = mkPipe(M.fish, M.fish, [primLayout], mainLayout, hdr, { depth: true });
      this.pipes.ring = mkPipe(M.ring, M.ring, [primLayout], mainLayout, hdr, { depth: true });
      this.pipes.custom = mkPipe(M.custom, M.custom, [customVLayout], customLayout, hdr, { depth: true });
      this.pipes.under = mkPipe(M.inst, M.inst, [primLayout], mainLayout, hdr, { depth: true, depthWrite: false, blend: true, depthCompare: 'less-equal' });
      this.pipes.above = mkPipe(M.inst, M.inst, [primLayout], mainLayout, hdr, { depth: true, depthWrite: false, blend: true, depthCompare: 'less-equal' });
      this.pipes.water = mkPipe(M.water, M.water, [waterLayout], mainLayout, hdr, { depth: true });
      this.pipes.side = mkPipe(M.side, M.side, [sideLayout], mainLayout, hdr, { depth: true, depthWrite: false, blend: true, depthCompare: 'less-equal' });
      this.pipes.caustic = mkPipe(M.caustic, M.caustic, [], causticLayout, 'r8unorm', { depth: false });
      this.pipes.shadowS = mkPipe(M.shadowS, null, [staticLayout], shadowLayout, 'r8unorm', { depth: true, depthFormat: 'depth32float', depthWrite: true, bias: 12, biasSlope: 6.0 });
      this.pipes.shadowI = mkPipe(M.shadowI, null, [primLayout], shadowLayout, 'r8unorm', { depth: true, depthFormat: 'depth32float', depthWrite: true, bias: 12, biasSlope: 6.0 });
      this.pipes.shadowC = mkPipe(M.shadowC, null, [customVLayout], shadowCustomLayout, 'r8unorm', { depth: true, depthFormat: 'depth32float', depthWrite: true, bias: 12, biasSlope: 6.0 });
      this.pipes.post = mkPipe(M.post, M.post, [], postLayout, this.format, { depth: false });

      // 采样器
      this.shadowSamp = d.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' });
      this.linSamp = d.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
      this.depthSamp = d.createSampler({ magFilter: 'nearest', minFilter: 'nearest', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
      this.postSamp = d.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    }

    attachHarbor(harbor) {
      this.harbor = harbor;
    }

    resize(initial) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(320, Math.floor(this.canvas.clientWidth * dpr));
      const h = Math.max(240, Math.floor(this.canvas.clientHeight * dpr));
      if (!initial && w === this.W && h === this.H) return;
      this.W = w; this.H = h;
      this.canvas.width = w; this.canvas.height = h;
      const d = this.device;
      const destroy = (t) => { if (t) t.destroy(); };
      destroy(this.depthTex); destroy(this.depthCopy); destroy(this.colorTex); destroy(this.sceneCopy);
      this.depthTex = d.createTexture({ size: [w, h], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
      this.depthCopy = d.createTexture({ size: [w, h], format: 'depth32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      this.colorTex = d.createTexture({ size: [w, h], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
      this.sceneCopy = d.createTexture({ size: [w, h], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      if (!this.shadowTex) {
        this.shadowTex = d.createTexture({ size: [2048, 2048], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
        this.causticTex = d.createTexture({ size: [256, 256], format: 'r8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
        this.waterTex = d.createTexture({ size: [64, 64], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
        this.waterTexView = this.waterTex.createView();
        this.shadowView = this.shadowTex.createView();
        this.causticView = this.causticTex.createView();
        this.colorView = this.colorTex.createView();
        this.sceneView = this.sceneCopy.createView();
        this.depthView = this.depthTex.createView();
        this.depthCopyView = this.depthCopy.createView();
      } else {
        this.colorView = this.colorTex.createView();
        this.sceneView = this.sceneCopy.createView();
        this.depthView = this.depthTex.createView();
        this.depthCopyView = this.depthCopy.createView();
      }
      this.makeBindGroups();
    }

    makeBindGroups() {
      const d = this.device;
      this.instGroups = {};
      for (const k of Object.keys(CAPS)) {
        this.instGroups[k] = d.createBindGroup({
          layout: this.mainBGL,
          entries: [
            { binding: 0, resource: { buffer: this.globalsBuf } },
            { binding: 1, resource: this.shadowView },
            { binding: 2, resource: this.shadowSamp },
            { binding: 3, resource: this.causticView },
            { binding: 4, resource: this.linSamp },
            { binding: 5, resource: this.waterTexView },
            { binding: 6, resource: this.sceneView },
            { binding: 7, resource: this.depthCopyView },
            { binding: 8, resource: { buffer: this.instBufs[k] } },
            { binding: 9, resource: this.depthSamp }
          ]
        });
      }
      this.shadowGroups = {};
      for (const k of Object.keys(CAPS)) {
        this.shadowGroups[k] = d.createBindGroup({
          layout: this.shadowBGL,
          entries: [
            { binding: 0, resource: { buffer: this.globalsBuf } },
            { binding: 8, resource: { buffer: this.instBufs[k] } }
          ]
        });
      }
      this.causticGroup = d.createBindGroup({
        layout: this.causticBGL,
        entries: [{ binding: 0, resource: { buffer: this.globalsBuf } }]
      });
      this.postGroup = d.createBindGroup({
        layout: this.postBGL,
        entries: [
          { binding: 0, resource: this.colorView },
          { binding: 1, resource: this.postSamp }
        ]
      });
      this.customGroup = d.createBindGroup({
        layout: this.customBGL,
        entries: [{ binding: 0, resource: { buffer: this.objBuf, offset: 0, size: 96 } }]
      });
    }

    jellyMatrix(harbor) {
      const cy = -0.42;
      const t = harbor.tilt, j = harbor.jelly;
      const A = translate(m4(), 0, cy, 0);
      const R = trs(m4(), 0, 0, 0, 0, 0, t.z, 1, 1, 1);
      const RX = trs(m4(), 0, 0, 0, 0, 0, 0, 1, 1, 1);
      // 绕 X 的倾斜用 roll 组合：Rz(t.z) * Rx(t.x)
      const rx = m4();
      const cx = Math.cos(t.x), sx = Math.sin(t.x);
      ident(rx); rx[5] = cx; rx[6] = sx; rx[9] = -sx; rx[10] = cx;
      const rz = m4();
      const cz = Math.cos(t.z), sz = Math.sin(t.z);
      ident(rz); rz[0] = cz; rz[1] = sz; rz[4] = -sz; rz[5] = cz;
      const H = m4();
      ident(H); H[4] = j.sx; H[9] = j.sz;
      const Sq = scaleM(m4(), 1, 1 + j.sq, 1);
      const T2 = translate(m4(), 0, -cy, 0);
      let M = mul(m4(), A, rz);
      M = mul(m4(), M, rx);
      M = mul(m4(), M, H);
      M = mul(m4(), M, Sq);
      M = mul(m4(), M, T2);
      return M;
    }

    updateGlobals(harbor, cam) {
      const g = this.globals;
      g.set(cam.viewProj, 0);
      g.set(this.lightVP, 16);
      g.set(this.invViewProj, 32);
      g.set(this.jelly, 48);
      g[64] = cam.pos[0]; g[65] = cam.pos[1]; g[66] = cam.pos[2]; g[67] = harbor.time;
      g[68] = this.lightDir[0]; g[69] = this.lightDir[1]; g[70] = this.lightDir[2]; g[71] = 1.0;
      g[72] = harbor.waterLevel(); g[73] = harbor.time; g[74] = 1.0; g[75] = 1 / 2048;
      const p = harbor.palette;
      g[76] = p.shallow[0]; g[77] = p.shallow[1]; g[78] = p.shallow[2]; g[79] = 1.0;
      g[80] = p.deep[0]; g[81] = p.deep[1]; g[82] = p.deep[2]; g[83] = 1.0;
      for (let i = 0; i < 5; i++) {
        const c = hexRGB(p.strata[i]);
        g[84 + i * 4] = c[0]; g[85 + i * 4] = c[1]; g[86 + i * 4] = c[2]; g[87 + i * 4] = 1;
      }
      g[104] = this.W; g[105] = this.H; g[106] = 1 / this.W; g[107] = 1 / this.H;
      g[108] = harbor.ship.x; g[109] = harbor.ship.z; g[110] = harbor.ship.heading; g[111] = harbor.time;
      this.device.queue.writeBuffer(this.globalsBuf, 0, g);
    }

    updateLight(camTarget) {
      const c = camTarget || [0, -0.35, 0];
      const eye = [c[0] - this.lightDir[0] * 11, c[1] - this.lightDir[1] * 11, c[2] - this.lightDir[2] * 11];
      const view = lookAt(m4(), eye[0], eye[1], eye[2], c[0], c[1], c[2], 0, 1, 0);
      const proj = ortho(m4(), -3.6, 3.6, -3.6, 3.6, 0.1, 30);
      mul(this.lightVP, proj, view);
    }

    uploadInstances() {
      for (const k of Object.keys(CAPS)) {
        const list = this.inst[k];
        const n = Math.min(CAPS[k], Math.floor(list.length / INST_FLOATS));
        if (n > 0) {
          const data = new Float32Array(list.slice(0, n * INST_FLOATS));
          this.device.queue.writeBuffer(this.instBufs[k], 0, data);
        }
        this.instCount = this.instCount || {};
        this.instCount[k] = n;
      }
    }

    writeWaterTexture(harbor) {
      const N = 64, tex = harbor.water.tex;
      const half = new Uint16Array(N * N * 4);
      for (let i = 0; i < tex.length; i++) half[i] = toHalf(tex[i]);
      this.device.queue.writeTexture(
        { texture: this.waterTex },
        half,
        { bytesPerRow: N * 8, rowsPerImage: N },
        { width: N, height: N }
      );
    }

    drawInst(pass, key, mesh, pipe, count) {
      if (!count) return;
      pass.setPipeline(pipe);
      pass.setBindGroup(0, this.instGroups[key]);
      pass.setVertexBuffer(0, mesh.buf);
      pass.draw(mesh.count, count);
    }

    frame(harbor, cam) {
      this.harbor = harbor;
      this.time = harbor.time;
      this.jelly = this.jellyMatrix(harbor);
      this.viewProj.set(cam.viewProj);
      this.invViewProj.set(cam.inv);
      this.updateLight([0, -0.4, 0]);
      this.updateGlobals(harbor, cam);
      this.assemble(harbor);
      this.uploadInstances();
      this.writeWaterTexture(harbor);

      const d = this.device;

      // 1) 阴影 + 焦散（先提交，之后才能被采样）
      {
        const enc = d.createCommandEncoder();
        const pass = enc.beginRenderPass({
          colorAttachments: [],
          depthStencilAttachment: {
            view: this.shadowView,
            depthClearValue: 1,
            depthLoadOp: 'clear',
            depthStoreOp: 'store'
          }
        });
        pass.setBindGroup(0, this.shadowGroups.cube);
        pass.setPipeline(this.pipes.shadowS);
        pass.setVertexBuffer(0, this.staticBuf);
        pass.draw(this.staticCount);
        pass.setPipeline(this.pipes.shadowI);
        pass.setBindGroup(0, this.shadowGroups.container);
        pass.setVertexBuffer(0, this.meshCube.buf);
        pass.draw(this.meshCube.count, this.instCount.container);
        pass.setBindGroup(0, this.shadowGroups.cube);
        pass.setVertexBuffer(0, this.meshCube.buf);
        pass.draw(this.meshCube.count, this.instCount.cube);
        pass.setBindGroup(0, this.shadowGroups.cyl);
        pass.setVertexBuffer(0, this.meshCyl.buf);
        pass.draw(this.meshCyl.count, this.instCount.cyl);
        pass.setBindGroup(0, this.shadowGroups.fish);
        pass.setVertexBuffer(0, this.meshFish.buf);
        pass.draw(this.meshFish.count, this.instCount.fish);
        pass.setBindGroup(0, this.shadowGroups.gull);
        pass.setVertexBuffer(0, this.meshGull.buf);
        pass.draw(this.meshGull.count, this.instCount.gull);
        pass.setPipeline(this.pipes.shadowC);
        for (const h of this.hullDraws) {
          pass.setBindGroup(1, this.customGroup, [h.slot * 256]);
          pass.setVertexBuffer(0, h.mesh.buf);
          pass.draw(h.mesh.count);
        }
        pass.end();
        const cpass = enc.beginRenderPass({
          colorAttachments: [{
            view: this.causticView,
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: 'clear', storeOp: 'store'
          }]
        });
        cpass.setPipeline(this.pipes.caustic);
        cpass.setBindGroup(0, this.causticGroup);
        cpass.draw(3);
        cpass.end();
        d.queue.submit([enc.finish()]);
      }

      // 2) 不透明场景
      {
        const enc = d.createCommandEncoder();
        const pass = enc.beginRenderPass({
          colorAttachments: [{
            view: this.colorView,
            clearValue: { r: 0.95, g: 0.91, b: 0.84, a: 1 },
            loadOp: 'clear', storeOp: 'store'
          }],
          depthStencilAttachment: {
            view: this.depthView,
            depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store'
          }
        });
        pass.setBindGroup(0, this.instGroups.cube);
        pass.setPipeline(this.pipes.static);
        pass.setVertexBuffer(0, this.staticBuf);
        pass.draw(this.staticCount);
        this.drawInst(pass, 'container', this.meshCube, this.pipes.inst, this.instCount.container);
        this.drawInst(pass, 'cube', this.meshCube, this.pipes.inst, this.instCount.cube);
        this.drawInst(pass, 'cyl', this.meshCyl, this.pipes.inst, this.instCount.cyl);
        this.drawInst(pass, 'gull', this.meshGull, this.pipes.gull, this.instCount.gull);
        this.drawInst(pass, 'fish', this.meshFish, this.pipes.fish, this.instCount.fish);
        this.drawInst(pass, 'ring', this.meshRing, this.pipes.ring, this.instCount.ring);
        this.drawInst(pass, 'under', this.meshSphere, this.pipes.under, this.instCount.under);
        pass.setPipeline(this.pipes.custom);
        for (const h of this.hullDraws) {
          pass.setBindGroup(0, this.instGroups.cube);
          pass.setBindGroup(1, this.customGroup, [h.slot * 256]);
          pass.setVertexBuffer(0, h.mesh.buf);
          pass.draw(h.mesh.count);
        }
        pass.end();
        enc.copyTextureToTexture({ texture: this.colorTex }, { texture: this.sceneCopy }, [this.W, this.H, 1]);
        enc.copyTextureToTexture({ texture: this.depthTex }, { texture: this.depthCopy }, [this.W, this.H, 1]);
        d.queue.submit([enc.finish()]);
      }

      // 3) 水体
      {
        const enc = d.createCommandEncoder();
        const pass = enc.beginRenderPass({
          colorAttachments: [{
            view: this.colorView,
            loadOp: 'load', storeOp: 'store'
          }],
          depthStencilAttachment: {
            view: this.depthView,
            depthLoadOp: 'load', depthStoreOp: 'store'
          }
        });
        pass.setBindGroup(0, this.instGroups.cube);
        pass.setPipeline(this.pipes.side);
        pass.setVertexBuffer(0, this.sideBuf);
        pass.draw(this.sideCount);
        pass.setPipeline(this.pipes.water);
        pass.setVertexBuffer(0, this.waterBuf);
        pass.draw(this.waterCount);
        this.drawInst(pass, 'above', this.meshSphere, this.pipes.above, this.instCount.above);
        pass.end();
        d.queue.submit([enc.finish()]);
      }

      // 4) 输出
      {
        const enc = d.createCommandEncoder();
        const pass = enc.beginRenderPass({
          colorAttachments: [{
            view: this.ctx.getCurrentTexture().createView(),
            clearValue: { r: 0.95, g: 0.91, b: 0.84, a: 1 },
            loadOp: 'clear', storeOp: 'store'
          }]
        });
        pass.setPipeline(this.pipes.post);
        pass.setBindGroup(0, this.postGroup);
        pass.draw(3);
        pass.end();
        d.queue.submit([enc.finish()]);
      }
    }

    /* ---------------- 场景装配 ---------------- */
    assemble(harbor) {
      for (const k of Object.keys(CAPS)) this.inst[k].length = 0;
      this.hullDraws = [];
      this.objSlots = 0;
      const cube = (m, color, mat, emit, pat, alpha) => pushInst(this.inst.cube, m, color, [mat || 0, emit || 0, pat || 0, alpha === undefined ? 1 : alpha]);
      const cyl = (m, color, mat, emit, alpha) => pushInst(this.inst.cyl, m, color, [mat || 0, emit || 0, 0, alpha === undefined ? 1 : alpha]);
      const trans = (list, m, color, mat, emit) => pushInst(this.inst[list], m, color, [mat || 0, emit || 0, 0, color[3] === undefined ? 1 : color[3]]);
      const obj = (mesh, m, color, mat) => {
        const slot = this.objSlots++;
        const o = slot * 64;
        this.objData.set(m, o);
        this.objData[o + 16] = color[0]; this.objData[o + 17] = color[1]; this.objData[o + 18] = color[2]; this.objData[o + 19] = color[3] === undefined ? 1 : color[3];
        this.objData[o + 20] = mat; this.objData[o + 21] = 0; this.objData[o + 22] = 0; this.objData[o + 23] = 1;
        this.hullDraws.push({ mesh, slot });
      };
      const T = m4();
      const wl = harbor.waterLevel();
      const ship = harbor.ship, tug = harbor.tug;
      const shipM = trs(m4(), ship.x, wl + ship.heave, ship.z, ship.heading, ship.pitch, ship.roll, 1, 1, 1);
      const tugM = trs(m4(), tug.x, wl + (tug.heave || 0), tug.z, tug.heading, 0, 0, 1, 1, 1);
      const P = (base, x, y, z) => { const q = m4(); q.set(base); q[12] += x; q[13] += y; q[14] += z; return q; };
      const mulB = (a, b) => mul(m4(), a, b);

      /* 船体 */
      obj(this.hulls[0], shipM, [1, 1, 1, 1], 11);
      cube(mulB(shipM, trs(m4(), 0, 0.015, 0.222, 0, 0, 0, 1.66, 0.018, 0.012)), hexRGB('#e8e2d2'), 0);
      cube(mulB(shipM, trs(m4(), 0, 0.015, -0.222, 0, 0, 0, 1.66, 0.018, 0.012)), hexRGB('#e8e2d2'), 0);
      cube(mulB(shipM, trs(m4(), 0.1, 0.395, 0.215, 0, 0, 0, 1.2, 0.045, 0.014)), hexRGB('#efe9da'), 19);
      cube(mulB(shipM, trs(m4(), 0.1, 0.395, -0.215, 0, 0, 0, 1.2, 0.045, 0.014)), hexRGB('#efe9da'), 19);
      // 生活舱
      const deck = (x, y, z, sx, sy, sz, color, mat, rot) => cube(P(shipM, x, y, z), color, mat || 0, 0, 0, 1);
      cube(mulB(shipM, trs(m4(), -0.62, 0.53, 0, 0, 0, 0, 0.28, 0.36, 0.34)), hexRGB('#efe9da'), 19);
      cube(mulB(shipM, trs(m4(), -0.62, 0.48, 0, 0, 0, 0, 0.285, 0.035, 0.345)), hexRGB('#b84a3b'), 19);
      cube(mulB(shipM, trs(m4(), -0.48, 0.60, 0, 0, 0, 0, 0.10, 0.07, 0.66)), hexRGB('#f4eee0'), 19);
      cube(mulB(shipM, trs(m4(), -0.48, 0.625, 0, 0, 0, 0, 0.08, 0.055, 0.63)), hexRGB('#3f4b50'), 23);
      for (let i = 0; i < 5; i++) {
        cube(mulB(shipM, trs(m4(), -0.48, 0.52, -0.16 + i * 0.08, 0, 0, 0, 0.05, 0.055, 0.045)), hexRGB('#3f4b50'), 23);
        cube(mulB(shipM, trs(m4(), -0.76, 0.5, -0.16 + i * 0.08, 0, 0, 0, 0.02, 0.05, 0.045)), hexRGB('#3f4b50'), 23);
      }
      // 烟囱
      cube(mulB(shipM, trs(m4(), -0.68, 0.84, 0, 0, 0, 0, 0.09, 0.20, 0.11)), hexRGB('#efe9da'), 19);
      cube(mulB(shipM, trs(m4(), -0.68, 0.89, 0, 0, 0, 0, 0.095, 0.045, 0.115)), hexRGB('#e0b24a'), 0);
      cube(mulB(shipM, trs(m4(), -0.68, 0.865, 0, 0, 0, 0, 0.075, 0.015, 0.09)), hexRGB('#33322f'), 22);
      // 桅杆 + 雷达
      cube(mulB(shipM, trs(m4(), -0.18, 0.94, 0, 0, 0, 0, 0.014, 0.44, 0.014)), hexRGB('#d8d2c2'), 2);
      const radarM = mulB(shipM, trs(m4(), -0.18, 1.14, 0, harbor.time * 1.6, 0, 0, 0.10, 0.008, 0.018));
      cube(radarM, hexRGB('#3f3e3a'), 2);
      // 船首桅
      cube(mulB(shipM, trs(m4(), 0.6, 0.7, 0, 0, 0, 0, 0.012, 0.28, 0.012)), hexRGB('#d8d2c2'), 2);
      // 系泊缆
      if (harbor.phase === 'work' || harbor.phase === 'boomup' || harbor.phase === 'berth') {
        const bow = harbor.shipToWorld(0.82, 0.42, 0.18);
        const stern = harbor.shipToWorld(-0.78, 0.42, 0.18);
        const b1 = { x: -0.42, y: 0.1, z: -0.72 }, b2 = { x: -1.86, y: 0.1, z: -0.72 };
        cyl(fromTo(m4(), bow.x, bow.y, bow.z, b1.x, b1.y, b1.z, 0.005), hexRGB('#cbb894'), 24);
        cyl(fromTo(m4(), stern.x, stern.y, stern.z, b2.x, b2.y, b2.z, 0.005), hexRGB('#cbb894'), 24);
      }
      // 舷灯
      cube(mulB(shipM, trs(m4(), -0.38, 0.57, 0.31, 0, 0, 0, 0.016, 0.016, 0.016)), hexRGB('#d94b3a'), 9);
      cube(mulB(shipM, trs(m4(), -0.38, 0.57, -0.31, 0, 0, 0, 0.016, 0.016, 0.016)), hexRGB('#57a06a'), 9);
      // 螺旋桨
      const propM = mulB(shipM, trs(m4(), -0.9, -0.17, 0, harbor.time * 4.0, 0, 0, 0.035, 0.035, 0.035));
      for (let i = 0; i < 4; i++) {
        const a = i * Math.PI / 2;
        const bl = mulB(propM, trs(m4(), 0, Math.cos(a) * 0.35, Math.sin(a) * 0.35, 0, 0, a, 0.5, 0.18, 0.06));
        cube(bl, hexRGB('#9a8a6a'), 2);
      }
      cube(mulB(shipM, trs(m4(), -0.84, -0.05, 0, 0, 0, 0, 0.03, 0.3, 0.02)), hexRGB('#7c2f27'), 11);

      /* 拖船 */
      obj(this.hulls[1], tugM, [1, 1, 1, 1], 11);
      cube(mulB(tugM, trs(m4(), -0.02, 0.2, 0, 0, 0, 0, 0.2, 0.16, 0.15)), hexRGB('#d9d4c6'), 19);
      cube(mulB(tugM, trs(m4(), 0.06, 0.27, 0, 0, 0, 0, 0.1, 0.08, 0.16)), hexRGB('#b84a3b'), 19);
      cube(mulB(tugM, trs(m4(), 0.06, 0.29, 0, 0, 0, 0, 0.08, 0.05, 0.17)), hexRGB('#3f4b50'), 23);
      cube(mulB(tugM, trs(m4(), -0.13, 0.3, 0, 0, 0, 0, 0.06, 0.13, 0.06)), hexRGB('#33322f'), 22);
      cube(mulB(tugM, trs(m4(), -0.13, 0.34, 0, 0, 0, 0, 0.065, 0.02, 0.065)), hexRGB('#e0b24a'), 0);
      // 轮胎护舷
      for (let i = 0; i < 6; i++) {
        const a = i / 6 * Math.PI * 2;
        const m = mulB(tugM, trs(m4(), Math.cos(a) * 0.05, 0.02, Math.sin(a) * 0.085, a, 0, 0, 0.05, 0.025, 0.05));
        cyl(m, hexRGB('#2e2e2c'), 7);
      }
      cube(mulB(tugM, trs(m4(), 0.2, 0.03, 0, 0, 0, 0, 0.05, 0.06, 0.12)), hexRGB('#2e2e2c'), 7);
      // 拖缆
      if (tug.line) {
        const bow = harbor.shipToWorld(0.86, 0.2, 0);
        const stern = { x: tug.x - Math.cos(tug.heading) * 0.22, y: wl + 0.08, z: tug.z - Math.sin(tug.heading) * 0.22 };
        const cm = fromTo(m4(), bow.x, bow.y, bow.z, stern.x, stern.y, stern.z, 0.006);
        cyl(cm, hexRGB('#cbb894'), 24);
      }

      /* 渔船与帆船 */
      for (let i = 0; i < harbor.fishing.length; i++) {
        const b = harbor.fishing[i];
        const m = trs(m4(), b.x, wl + b.heave, b.z, b.heading, 0, b.roll, 1, 1, 1);
        obj(this.hulls[2 + (i % 2)], m, [1, 1, 1, 1], 11);
        cube(mulB(m, trs(m4(), -0.08, 0.2, 0, 0, 0, 0, 0.12, 0.1, 0.1)), hexRGB('#e6dfcf'), 19);
        cube(mulB(m, trs(m4(), -0.08, 0.25, 0, 0, 0, 0, 0.11, 0.02, 0.11)), hexRGB('#3f6f86'), 0);
        cube(mulB(m, trs(m4(), 0.08, 0.27, 0, 0, 0, 0, 0.012, 0.26, 0.012)), hexRGB('#8a6f4c'), 4);
        cube(mulB(m, trs(m4(), -0.08, 0.2, 0, 0, 0, 0, 0.1, 0.05, 0.09)), hexRGB('#2f3a3e'), 23);
      }
      for (let i = 0; i < harbor.boats.length; i++) {
        const b = harbor.boats[i];
        const m = trs(m4(), b.x, wl + b.heave, b.z, b.h, 0, b.roll, 1, 1, 1);
        obj(this.hulls[4 + (i % 2)], m, [1, 1, 1, 1], 11);
        cube(mulB(m, trs(m4(), 0, 0.26, 0, 0, 0, 0, 0.014, 0.5, 0.014)), hexRGB('#c8c1b0'), 2);
        cube(mulB(m, trs(m4(), 0.12, 0.13, 0, 0, 0, 0, 0.3, 0.014, 0.014)), hexRGB('#c8c1b0'), 2);
        cube(mulB(m, trs(m4(), 0.12, 0.1, 0, 0, 0, 0, 0.28, 0.04, 0.01)), hexRGB('#e6dfcf'), 4);
        cube(mulB(m, trs(m4(), -0.05, -0.24, 0, 0, 0, 0, 0.02, 0.34, 0.09)), hexRGB('#3f6f86'), 22);
      }

      /* 浮标 */
      for (const b of harbor.buoys) {
        const y = wl + b.heave;
        cyl(trs(m4(), b.x, y + 0.01, b.z, 0, 0, 0, 0.06, 0.06, 0.06), hexRGB(b.color), 0);
        cyl(trs(m4(), b.x, y + 0.045, b.z, 0, 0, 0, 0.03, 0.06, 0.03), hexRGB(b.color), 0);
        cube(trs(m4(), b.x, y + 0.085, b.z, 0, 0, 0, 0.012, 0.04, 0.012), hexRGB('#e8dfc8'), 2);
        cube(trs(m4(), b.x, y + 0.11, b.z, 0, 0, 0, 0.014, 0.014, 0.014), hexRGB(b.color), 9);
      }

      /* 救生圈 */
      {
        const r = harbor.ring;
        const m = trs(m4(), r.x, r.y + 0.01, r.z, r.angle || 0, 0, 0.06, 0.12, 0.12, 0.12);
        pushInst(this.inst.ring, m, [1, 1, 1, 1], [0, 0, 0, 1]);
      }

      /* 岸桥 */
      for (const c of harbor.cranes) this.buildCrane(harbor, c, cube, cyl, wl);

      /* 集装箱 */
      for (const ct of harbor.containers) {
        if (ct.state !== 'active') continue;
        const w = harbor.containerWorld(ct);
        const m = trs(m4(), w.x, w.y, w.z, w.heading, 0, 0, 0.225, 0.09, 0.086);
        pushInst(this.inst.container, m, hexRGB(ct.color), [0, 0, 1, 1]);
      }
      // 吊在半空的箱子
      for (const c of harbor.cranes) {
        if (!c.carrying) continue;
        const m = trs(m4(), c.x, c.spreaderY - 0.048, c.trolleyZ, 0, 0, 0, 0.225, 0.09, 0.086);
        pushInst(this.inst.container, m, hexRGB(c.carrying.color), [0, 0, 1, 1]);
      }

      /* 鱼 */
      for (const f of harbor.fish) {
        const m = trs(m4(), f.x, f.y, f.z, f.heading, 0, Math.sin(harbor.time * 2 + f.wander) * 0.1, f.size * 3.2, f.size * 2.1, f.size * 2.1);
        pushInst(this.inst.fish, m, hexRGB(f.species.color), [0, 0, harbor.time * 6 + f.wander, 1]);
      }

      /* 海鸥 */
      for (const g of harbor.gulls) {
        const perched = g.state === 'perch';
        const y = g.y + (perched ? 0.03 : 0);
        const m = trs(m4(), g.x, y, g.z, g.heading, 0, perched ? 0 : Math.sin(harbor.time * 0.8 + g.phase) * 0.2, 0.85, 0.85, 0.85);
        pushInst(this.inst.gull, m, [1, 1, 1, 1], [0, g.phase, 0, 1]);
      }

      /* 水母 / 气泡 / 水草气泡 */
      for (const j of harbor.jellies) {
        const s = j.size * (1 + j.pulse * 0.18);
        const m = trs(m4(), j.x, j.y, j.z, 0, 0, 0, s * 3.0, s * 1.4, s * 3.0);
        trans('under', m, [0.85, 0.90, 0.96, 0.46], 1, 0.22);
        for (let i = 0; i < 7; i++) {
          const a = i / 7 * Math.PI * 2;
          const x = j.x + Math.cos(a) * s * 0.7, z = j.z + Math.sin(a) * s * 0.7;
          const m2 = fromTo(m4(), x, j.y - s * 0.2, z, x + Math.sin(harbor.time + i) * 0.01, j.y - s * 1.8, z, 0.0035);
          trans('under', m2, [0.85, 0.9, 0.95, 0.22], 1, 0.05);
        }
      }
      for (const b of harbor.bubbles) {
        const m = trs(m4(), b.x, b.y, b.z, 0, 0, 0, b.r * 2, b.r * 2, b.r * 2);
        trans('under', m, [0.9, 0.96, 1.0, 0.45], 1, 0.2);
      }
      /* 粒子 */
      for (const p of harbor.particles) {
        const a = clamp(p.life / p.maxLife, 0, 1);
        if (p.kind === 'steam') {
          const m = trs(m4(), p.x, p.y, p.z, 0, 0, 0, p.size * 2, p.size * 2, p.size * 2);
          trans('above', m, [0.95, 0.94, 0.9, a * 0.42], 1, 0.05);
        } else if (p.kind === 'splash') {
          const m = trs(m4(), p.x, p.y, p.z, 0, 0, 0, p.size * 2, p.size * 2, p.size * 2);
          trans('above', m, [0.95, 0.98, 0.96, a * 0.8], 1, 0.1);
        }
      }
      for (const p of harbor.feed) {
        const m = trs(m4(), p.x, p.y, p.z, 0, 0, 0, 0.012, 0.012, 0.012);
        trans('under', m, [0.85, 0.55, 0.25, 0.9], 0, 0.1);
      }

      /* 水下光柱 */
      for (const [gx, gz, gh] of [[-1.15, 0.7, 1.15], [0.35, 1.35, 1.3], [1.25, 0.55, 1.0], [-0.45, 2.0, 0.9]]) {
        const m = trs(m4(), gx, wl - 0.58, gz, 0.25, 0.08, 0.1, 0.11, gh, 0.11);
        trans('under', m, [0.78, 0.96, 0.90, 0.055], 9, 0.3);
      }

      /* 灯塔光束 */
      {
        const lx = L.lighthouse.x, lz = L.lighthouse.z, ly = 1.0;
        for (const dir of [1, -1]) {
          const a = harbor.time * 0.5 + (dir > 0 ? 0 : Math.PI);
          const m = trs(m4(), lx + Math.cos(a) * 0.55, ly, lz + Math.sin(a) * 0.55, -a + Math.PI / 2, 0, 0, 0.03, 0.03, 1.1);
          trans('above', m, [1.0, 0.86, 0.55, 0.10], 9, 0.6);
        }
        const m = trs(m4(), lx, ly, lz, 0, 0, 0, 0.05, 0.05, 0.05);
        trans('above', m, [1.0, 0.9, 0.62, 0.7], 9, 1.2);
      }

      this.device.queue.writeBuffer(this.objBuf, 0, this.objData);
    }

    buildCrane(harbor, c, cube, cyl, wl) {
      const x = c.x;
      const red = hexRGB(c.color);
      const dark = hexRGB('#3d3b37');
      const steel = hexRGB('#6f747a');
      const yellow = hexRGB('#e0b24a');
      const railY = 0.02;
      // 门架支腿
      for (const z of [L.craneRail.z0, L.craneRail.z1]) {
        for (const dx of [-0.09, 0.09]) {
          cube(trs(m4(), x + dx, 0.3, z, 0, 0, 0, 0.05, 0.58, 0.05), red, 0);
          cube(trs(m4(), x + dx, 0.045, z, 0, 0, 0, 0.09, 0.05, 0.14), dark, 2);
        }
        cube(trs(m4(), x, 0.12, z, 0, 0, 0, 0.24, 0.035, 0.035), red, 0);
        cube(trs(m4(), x, 0.52, z, 0, 0, 0, 0.22, 0.035, 0.035), red, 0);
      }
      // 横梁
      cube(trs(m4(), x, 0.585, -0.82, 0, 0, 0, 0.24, 0.08, 0.42), red, 0);
      cube(trs(m4(), x, 0.585, -0.82, 0, 0, 0, 0.26, 0.02, 0.44), dark, 2);
      // A 架
      for (const dx of [-0.075, 0.075]) {
        const m = fromTo(m4(), x + dx, 0.62, -1.22, x + dx * 0.3, 1.0, -1.16, 0.018);
        cyl(m, red, 0);
      }
      cube(trs(m4(), x, 1.0, -1.16, 0, 0, 0, 0.2, 0.04, 0.05), red, 0);
      // 后伸臂 / 机械房
      cube(trs(m4(), x, 0.67, -1.5, 0, 0, 0, 0.26, 0.13, 0.24), hexRGB('#d9d2c2'), 19);
      cube(trs(m4(), x, 0.735, -1.5, 0, 0, 0, 0.27, 0.02, 0.25), dark, 2);
      // 主臂（绕 x 轴抬起）
      const a = c.boom;
      const pivotZ = -1.15, pivotY = 0.63;
      const boomLen = 2.3;
      const boomM = trs(m4(), x, pivotY, pivotZ, 0, 0, -a, 0.14, 0.075, boomLen);
      // 臂中心相对枢轴
      boomM[12] += 0;
      boomM[13] += Math.cos(a) * (boomLen / 2 - 0.35);
      boomM[14] += Math.cos(a) * (boomLen / 2 - 0.35) * 0 + Math.sin(a) * (boomLen / 2 - 0.35);
      // 用旋转后的方向重新放置
      {
        const dirZ = Math.cos(a), dirY = Math.sin(a);
        const cz = pivotZ + dirZ * (boomLen / 2 - 0.35);
        const cy = pivotY + dirY * (boomLen / 2 - 0.35);
        cube(trs(m4(), x, cy, cz, 0, 0, -a, 0.14, 0.075, boomLen), red, 0);
        cube(trs(m4(), x, cy + 0.045, cz, 0, 0, -a, 0.03, 0.02, boomLen * 0.96), steel, 2);
        // 腹杆
        for (let i = 0; i < 6; i++) {
          const t = -0.9 + i * 0.36;
          const zz = pivotZ + dirZ * (t + 0.35), yy = pivotY + dirY * (t + 0.35);
          cube(trs(m4(), x, yy, zz, 0, 0, -a, 0.1, 0.015, 0.015), red, 0);
        }
      }
      // 前拉索
      const tipZ = pivotZ + Math.cos(a) * 1.8, tipY = pivotY + Math.sin(a) * 1.8;
      for (const dx of [-0.06, 0.06]) {
        const m = fromTo(m4(), x + dx, 0.98, -1.16, x + dx * 0.5, tipY + 0.03, tipZ, 0.006);
        cyl(m, steel, 2);
      }
      // 小车
      const dz = c.trolleyZ - pivotZ;
      const ty = pivotY + Math.sin(a) * dz;
      const tz = pivotZ + Math.cos(a) * dz;
      cube(trs(m4(), x, ty + 0.09, tz, 0, 0, 0, 0.18, 0.07, 0.16), steel, 2);
      cube(trs(m4(), x, ty + 0.045, tz, 0, 0, 0, 0.13, 0.03, 0.12), red, 0);
      // 驾驶室
      cube(trs(m4(), x + 0.02, ty - 0.1, tz, 0, 0, 0, 0.11, 0.12, 0.12), hexRGB('#e6dfcf'), 19);
      cube(trs(m4(), x + 0.02, ty - 0.08, tz + 0.061, 0, 0, 0, 0.08, 0.06, 0.01), hexRGB('#3f4b50'), 23);
      // 吊具
      const sy = c.spreaderY;
      cube(trs(m4(), x, sy, tz, 0, 0, 0, 0.17, 0.035, 0.1), yellow, 0);
      cube(trs(m4(), x, sy - 0.025, tz, 0, 0, 0, 0.15, 0.015, 0.08), dark, 2);
      // 四根吊索
      for (const dx of [-0.07, 0.07]) for (const dz2 of [-0.045, 0.045]) {
        const m = fromTo(m4(), x + dx, ty + 0.06, tz + dz2, x + dx * 0.8, sy + 0.02, tz + dz2 * 0.8, 0.0035);
        cyl(m, hexRGB('#2f2e2b'), 22);
      }
      // 顶灯
      cube(trs(m4(), x, 1.03, -1.16, 0, 0, 0, 0.018, 0.018, 0.018), hexRGB('#ffd27a'), 9);
    }
  }

  async function createRenderer(canvas, harbor) {
    if (!navigator.gpu) throw new Error('WebGPU 不可用：当前浏览器没有 navigator.gpu');
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('WebGPU 不可用：未找到可用的图形适配器');
    const device = await adapter.requestDevice();
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('WebGPU 不可用：无法创建画布上下文');
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    const r = new Renderer(device, context, format, canvas, harbor);
    return r;
  }

  globalThis.HarborGPU = { Renderer, createRenderer, m4, ident, mul, trs, fromTo, perspective, ortho, lookAt, invert, hexRGB };
})();


/* 果冻港湾 · 应用层：相机、交互、界面、声音 */
(function () {
  'use strict';
  const C = globalThis.HarborCore;
  const G = globalThis.HarborGPU;
  const { clamp, lerp, L } = C;

  const canvas = document.getElementById('gpu');
  const loader = document.getElementById('loader');
  const fallback = document.getElementById('fallback');
  const panel = document.getElementById('panel');
  const pillText = document.getElementById('pillText');

  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const harbor = new C.Harbor({ seed: 20261204, reducedMotion: reduced });

  const camera = {
    yaw: -0.68, pitch: 0.57, dist: 16.2,
    yawT: -0.68, pitchT: 0.57, distT: 16.2,
    tx: 0.62, ty: -0.86, tz: 0.08,
    view: G.m4(), proj: G.m4(), viewProj: G.m4(), inv: G.m4(),
    pos: [0, 0, 0], mobile: false
  };
  function cameraDefaults() {
    camera.yawT = -0.68; camera.pitchT = 0.57; camera.distT = camera.mobile ? 23.5 : 16.2;
  }
  function applyCamera() {
    const aspect = Math.max(0.5, canvas.clientWidth / Math.max(1, canvas.clientHeight));
    const eye = [
      camera.tx + camera.dist * Math.cos(camera.pitch) * Math.sin(camera.yaw),
      camera.ty + camera.dist * Math.sin(camera.pitch),
      camera.tz + camera.dist * Math.cos(camera.pitch) * Math.cos(camera.yaw)
    ];
    camera.pos = eye;
    G.lookAt(camera.view, eye[0], eye[1], eye[2], camera.tx, camera.ty, camera.tz, 0, 1, 0);
    G.perspective(camera.proj, 28 * Math.PI / 180, aspect, 0.1, 60);
    G.mul(camera.viewProj, camera.proj, camera.view);
    G.invert(camera.inv, camera.viewProj);
  }

  /* ---------------- 声音 ---------------- */
  let audioCtx = null, master = null;
  function ensureAudio() {
    if (audioCtx) {
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return audioCtx;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    audioCtx = new AC();
    master = audioCtx.createGain();
    master.gain.value = 0.55;
    const comp = audioCtx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.knee.value = 12; comp.ratio.value = 4;
    master.connect(comp); comp.connect(audioCtx.destination);
    return audioCtx;
  }
  function playHorn() {
    if (!harbor.settings.sound) return;
    const ctx = ensureAudio();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = ctx.createGain();
    out.gain.setValueAtTime(0.0001, now);
    out.gain.exponentialRampToValueAtTime(0.5, now + 0.09);
    out.gain.setValueAtTime(0.5, now + 1.05);
    out.gain.exponentialRampToValueAtTime(0.0001, now + 2.3);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 520; lp.Q.value = 0.7;
    out.connect(lp); lp.connect(master);
    // 纯五度：两个低频锯齿波声部，各自轻微失谐
    const roots = [92, 138];
    for (const f of roots) {
      for (const det of [-5, 4]) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(f, now);
        osc.frequency.linearRampToValueAtTime(f * 0.985, now + 2.2);
        osc.detune.value = det;
        const g = ctx.createGain();
        g.gain.value = 0.16;
        osc.connect(g); g.connect(out);
        osc.start(now); osc.stop(now + 2.4);
      }
    }
    // 一点气声
    const buf = ctx.createBuffer(1, ctx.sampleRate * 0.35, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const ng = ctx.createGain(); ng.gain.value = 0.04;
    src.connect(ng); ng.connect(lp); src.start(now + 0.03);
  }
  function blip(freq, dur, gain, type) {
    if (!harbor.settings.sound) return;
    const ctx = ensureAudio(); if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = type || 'sine'; o.frequency.value = freq;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
  }

  /* ---------------- 指针 ---------------- */
  const pointers = new Map();
  let mode = null; // orbit | wave | tilt | ring
  let drag = { x: 0, y: 0, sx: 0, sy: 0, lastX: 0, lastY: 0, vx: 0, vy: 0, t: 0 };
  let pinchDist = 0;
  let hoverT = 0;

  function ndc(px, py) {
    const r = canvas.getBoundingClientRect();
    return [(px - r.left) / r.width * 2 - 1, -((py - r.top) / r.height) * 2 + 1];
  }
  function ray(px, py) {
    const [nx, ny] = ndc(px, py);
    const a = [nx, ny, 0], b = [nx, ny, 1];
    const un = (p) => {
      const m = camera.inv;
      const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
      const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
      const z = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
      const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
      return [x / w, y / w, z / w];
    };
    const p0 = un(a), p1 = un(b);
    let dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const l = Math.hypot(dx, dy, dz) || 1;
    return { o: p0, d: [dx / l, dy / l, dz / l] };
  }
  function hitPlaneY(r, y) {
    if (Math.abs(r.d[1]) < 1e-5) return null;
    const t = (y - r.o[1]) / r.d[1];
    if (t < 0.01) return null;
    return { x: r.o[0] + r.d[0] * t, y, z: r.o[2] + r.d[2] * t, t };
  }
  function hitSide(r) {
    let best = null;
    for (const s of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const axis = s[0] !== 0 ? 0 : 2;
      const sign = s[0] !== 0 ? s[0] : s[1];
      const plane = L.half * sign;
      const denom = r.d[axis];
      if (Math.abs(denom) < 1e-5) continue;
      const t = (plane - r.o[axis]) / denom;
      if (t < 0.01) continue;
      const p = [r.o[0] + r.d[0] * t, r.o[1] + r.d[1] * t, r.o[2] + r.d[2] * t];
      if (p[1] < -2.3 || p[1] > 1.05) continue;
      if (Math.abs(p[0]) > L.half + 0.02 || Math.abs(p[2]) > L.half + 0.02) continue;
      if (!best || t < best.t) best = { x: p[0], y: p[1], z: p[2], t };
    }
    return best;
  }
  function ringScreen() {
    const p = [harbor.ring.x, harbor.ring.y + 0.02, harbor.ring.z, 1];
    const m = camera.viewProj;
    const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
    const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
    const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    if (w <= 0) return null;
    const r = canvas.getBoundingClientRect();
    return [(x / w * 0.5 + 0.5) * r.width, (0.5 - y / w * 0.5) * r.height];
  }
  function updateCursor(px, py) {
    if (mode) return;
    const r = ray(px, py);
    const w = hitPlaneY(r, harbor.waterLevel());
    const inWater = w && Math.abs(w.x) < L.half && Math.abs(w.z) < L.half && C.isWaterAt(w.x, w.z, harbor.waterLevel());
    const side = hitSide(r);
    canvas.classList.toggle('over-water', !!inWater && !side);
    canvas.classList.toggle('over-side', !!side && !inWater);
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' && pointers.size === 1) {
      pointers.clear();
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    canvas.setPointerCapture(e.pointerId);
    if (pointers.size === 2) {
      const pts = [...pointers.values()];
      pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      mode = 'pinch';
      return;
    }
    drag.x = drag.sx = e.clientX; drag.y = drag.sy = e.clientY;
    drag.lastX = e.clientX; drag.lastY = e.clientY; drag.vx = drag.vy = 0; drag.t = performance.now();
    const r = ray(e.clientX, e.clientY);
    const rp = ringScreen();
    const cr = canvas.getBoundingClientRect();
    const nearRing = rp && Math.hypot(e.clientX - cr.left - rp[0], e.clientY - cr.top - rp[1]) < 34;
    if (nearRing && e.button === 0) {
      mode = 'ring'; harbor.grabRing();
      canvas.classList.add('dragging');
      return;
    }
    if (e.button === 2 || e.shiftKey) { mode = 'orbit'; canvas.classList.add('dragging'); return; }
    const side = hitSide(r);
    if (side) { mode = 'tilt'; canvas.classList.add('dragging'); return; }
    const w = hitPlaneY(r, harbor.waterLevel());
    if (w && Math.abs(w.x) < L.half && Math.abs(w.z) < L.half && C.isWaterAt(w.x, w.z, harbor.waterLevel())) {
      mode = 'wave';
      harbor.pointerWater = { x: w.x, z: w.z, active: true };
      harbor.splashAt(w.x, w.z, 1.0);
      canvas.classList.add('dragging');
      return;
    }
    mode = 'orbit'; canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (mode === 'pinch' && pointers.size >= 2) {
      const pts = [...pointers.values()];
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (pinchDist > 0) camera.distT = clamp(camera.distT * (pinchDist / Math.max(10, d)), 4.2, 16);
      pinchDist = d;
      return;
    }
    if (!mode) { updateCursor(e.clientX, e.clientY); return; }
    const dx = e.clientX - drag.lastX, dy = e.clientY - drag.lastY;
    drag.lastX = e.clientX; drag.lastY = e.clientY;
    const now = performance.now();
    const dt = Math.max(0.008, (now - drag.t) / 1000);
    drag.t = now;
    drag.vx = lerp(drag.vx, dx / dt, 0.4);
    drag.vy = lerp(drag.vy, dy / dt, 0.4);
    if (mode === 'orbit') {
      camera.yawT -= dx * 0.0055;
      camera.pitchT = clamp(camera.pitchT + dy * 0.0042, 0.08, 1.18);
    } else if (mode === 'wave') {
      const r = ray(e.clientX, e.clientY);
      const w = hitPlaneY(r, harbor.waterLevel());
      if (w && Math.abs(w.x) < L.half && Math.abs(w.z) < L.half) {
        harbor.pointerWater = { x: w.x, z: w.z, active: true };
        harbor.splashAt(w.x, w.z, clamp(Math.hypot(dx, dy) * 0.16, 0.35, 1.8));
      }
    } else if (mode === 'tilt') {
      harbor.tiltBy(dx, dy);
    } else if (mode === 'ring') {
      const r = ray(e.clientX, e.clientY);
      const w = hitPlaneY(r, harbor.waterLevel());
      if (w) harbor.moveRing(w.x, w.z);
      else {
        const s = hitSide(r);
        if (s) harbor.moveRing(s.x, s.z);
      }
      harbor.ring.y = Math.max(harbor.waterLevel() + 0.02, harbor.ring.y);
    }
  });
  function endPointer(e) {
    pointers.delete(e.pointerId);
    if (mode === 'pinch' && pointers.size < 2) { mode = null; canvas.classList.remove('dragging'); return; }
    if (mode === 'tilt') harbor.releaseTilt();
    if (mode === 'ring') {
      harbor.dropRing(clamp(drag.vx * 0.0011, -1.6, 1.6), clamp(drag.vy * 0.0011, -1.6, 1.6));
    }
    if (mode === 'wave') harbor.pointerWater.active = false;
    mode = null;
    canvas.classList.remove('dragging');
    updateCursor(e.clientX, e.clientY);
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', (e) => {
    if (!mode) { canvas.classList.remove('over-water', 'over-side'); }
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    camera.distT = clamp(camera.distT * Math.exp(e.deltaY * 0.0012), 4.2, 16);
  }, { passive: false });
  on(window, 'keydown', (e) => {
    if (e.code === 'Space') {
      e.preventDefault();
      doHorn();
    }
    if (e.code === 'KeyR' && (e.metaKey || e.ctrlKey)) return;
  });

  function doHorn() {
    if (!harbor.settings.sound) {
      harbor.settings.sound = true;
      const bs = document.getElementById('btnSound');
      if (bs) bs.textContent = '关闭声音';
      ensureAudio();
    }
    if (harbor.horn()) {
      playHorn();
      blip(70, 0.3, 0.05, 'sine');
    }
  }

  /* ---------------- 界面 ---------------- */
  const el = (id) => document.getElementById(id);
  const statMoved = el('statMoved'), statTrips = el('statTrips'), statFeeds = el('statFeeds');
  const statusText = el('statusText'), statusPct = el('statusPct'), statusBar = el('statusBar');
  const btnDepart = el('btnDepart'), btnHorn = el('btnHorn'), btnFeed = el('btnFeed');
  const btnReset = el('btnReset'), btnPause = el('btnPause'), btnSound = el('btnSound'), btnView = el('btnView');
  const activityEl = el('activity');

  const actRows = [
    ['水动力', '波高 0.0 cm'], ['岸桥 A', '待命'], ['岸桥 B', '待命'],
    ['拖船', '系泊'], ['鱼群', '集群 56 尾'], ['海鸥', '栖息 0 / 9']
  ].map(([n, v]) => {
    const row = document.createElement('div');
    row.className = 'act';
    row.innerHTML = '<i></i><b>' + n + '</b><em>' + v + '</em>';
    activityEl.appendChild(row);
    return { row, dot: row.querySelector('i'), val: row.querySelector('em') };
  });

  const swWrap = el('swatches');
  const paletteKeys = Object.keys(L.palettes);
  paletteKeys.forEach((key) => {
    const p = L.palettes[key];
    const b = document.createElement('button');
    b.className = 'swatch' + (key === harbor.paletteName ? ' sel' : '');
    b.dataset.key = key;
    const col = p.shallow.map((v) => Math.round(v * 255)).join(',');
    b.innerHTML = '<i style="background:rgb(' + col + ')"></i><span>' + p.name + '</span>';
    b.addEventListener('click', () => {
      harbor.setPalette(key);
      [...swWrap.children].forEach((c) => c.classList.toggle('sel', c.dataset.key === key));
      blip(520, 0.08, 0.03, 'sine');
    });
    swWrap.appendChild(b);
  });

  const sldStiff = el('sldStiff'), sldDamp = el('sldDamp'), sldTide = el('sldTide');
  const valStiff = el('valStiff'), valDamp = el('valDamp'), valTide = el('valTide');
  sldStiff.addEventListener('input', () => {
    harbor.settings.stiffness = parseFloat(sldStiff.value);
    valStiff.textContent = harbor.settings.stiffness.toFixed(2);
  });
  sldDamp.addEventListener('input', () => {
    harbor.settings.damping = parseFloat(sldDamp.value);
    valDamp.textContent = harbor.settings.damping.toFixed(3);
  });
  sldTide.addEventListener('input', () => {
    harbor.setTide(parseFloat(sldTide.value));
    valTide.textContent = (harbor.settings.tideTarget * 100).toFixed(0) + ' cm';
  });

  btnDepart.addEventListener('click', () => {
    const r = harbor.requestDepart();
    if (r) blip(r === 'return' ? 620 : 420, 0.12, 0.035, 'triangle');
    updateUI(true);
  });
  btnHorn.addEventListener('click', doHorn);
  btnFeed.addEventListener('click', () => {
    harbor.feedFish();
    blip(760, 0.1, 0.03, 'sine');
    setTimeout(() => blip(980, 0.12, 0.025, 'sine'), 70);
    updateUI(true);
  });
  btnPause.addEventListener('click', () => {
    harbor.paused = !harbor.paused;
    btnPause.textContent = harbor.paused ? '继续' : '暂停';
    pillText.textContent = harbor.paused ? '实时渲染 · 已暂停' : '实时渲染 · 运行中';
    updateUI(true);
  });
  btnSound.addEventListener('click', () => {
    harbor.settings.sound = !harbor.settings.sound;
    btnSound.textContent = harbor.settings.sound ? '关闭声音' : '开启声音';
    if (harbor.settings.sound) { ensureAudio(); blip(660, 0.12, 0.04, 'sine'); }
  });
  btnView.addEventListener('click', () => { cameraDefaults(); });
  btnReset.addEventListener('click', () => {
    harbor.reset();
    harbor.settings.sound = false;
    btnSound.textContent = '开启声音';
    btnPause.textContent = '暂停';
    pillText.textContent = '实时渲染 · 运行中';
    cameraDefaults();
    updateUI(true);
  });

  const panelToggle = el('panelToggle');
  const panelTop = document.querySelector('.panel-top');
  panelTop.addEventListener('click', () => {
    panel.classList.toggle('open');
    panelToggle.textContent = panel.classList.contains('open') ? '▾' : '▴';
  });

  let lastUI = 0;
  function updateUI(force) {
    const now = performance.now();
    if (!force && now - lastUI < 120) return;
    lastUI = now;
    statMoved.textContent = harbor.stats.moved;
    statTrips.textContent = harbor.stats.trips;
    statFeeds.textContent = harbor.stats.feeds;
    const st = harbor.status();
    statusText.textContent = st.text;
    const pct = Math.round(clamp(st.pct, 0, 1) * 100);
    statusPct.textContent = pct > 0 && st.text.indexOf('航行') >= 0 ? '' : '';
    statusBar.style.width = pct + '%';
    const acts = harbor.activity();
    for (let i = 0; i < actRows.length; i++) {
      const a = acts[i];
      actRows[i].val.textContent = a.value;
      actRows[i].dot.className = a.on ? 'on' : '';
    }
    btnDepart.textContent = harbor.departLabel();
    btnDepart.disabled = !harbor.departEnabled();
    btnHorn.disabled = harbor.paused;
    btnFeed.disabled = harbor.paused;
  }

  /* ---------------- 主循环 ---------------- */
  let renderer = null;
  let ready = false;
  let last = performance.now();
  let frameCount = 0;

  function loop(now) {
    if (disposed) return;
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    if (!harbor.paused) harbor.update(dt);
    // 相机缓动
    const k = 1 - Math.pow(0.001, dt);
    camera.yaw = lerp(camera.yaw, camera.yawT, k);
    camera.pitch = lerp(camera.pitch, camera.pitchT, k);
    camera.dist = lerp(camera.dist, camera.distT, k);
    if (!reduced && !mode && !harbor.paused) camera.yawT += dt * 0.006;
    applyCamera();
    if (renderer) {
      try {
        renderer.frame(harbor, camera);
      } catch (err) {
        showFallback(err);
        return;
      }
    }
    const ev = harbor.drainEvents();
    for (const e of ev) {
      if (e.type === 'horn') { if (e.auto && harbor.settings.sound) playHorn(); }
      else if (e.type === 'feed') { /* 已在按钮里处理 */ }
    }
    updateUI(false);
    frameCount++;
    if (!ready && frameCount > 2) {
      ready = true;
      loader.classList.add('gone');
      window.__harborReady = true;
      window.__harbor = {
        harbor, renderer, camera,
        step(seconds) {
          const n = Math.max(1, Math.round(seconds * 60));
          for (let i = 0; i < n; i++) harbor.update(1 / 60);
          updateUI(true);
        }
      };
    }
    rafId = requestAnimationFrame(loop);
  }

  function showFallback(err) {
    if (fallback.classList.contains('show')) return;
    console.info('WebGPU 不可用：', err && err.stack ? err.stack : err);
    fallback.classList.add('show');
    loader.classList.add('gone');
    pillText.textContent = '实时渲染 · 已降级';
    window.__harborError = String(err && err.message ? err.message : err);
  }

  async function boot() {
    camera.mobile = window.innerWidth < 980;
    if (camera.mobile) { camera.tx = 0.18; camera.ty = -1.0; camera.distT = 22.5; }
    try {
      renderer = await G.createRenderer(canvas, harbor);
      renderer.resize(true);
      applyCamera();
      window.__harbor = {
        harbor, renderer, camera,
        step(seconds) {
          const n = Math.max(1, Math.round(seconds * 60));
          for (let i = 0; i < n; i++) harbor.update(1 / 60);
          updateUI(true);
        }
      };
      rafId = requestAnimationFrame((t) => { last = t; loop(t); });
    } catch (err) {
      showFallback(err);
    }
  }

  on(window, 'resize', () => {
    const mobile = window.innerWidth < 980;
    if (mobile !== camera.mobile) {
      camera.mobile = mobile;
      camera.ty = mobile ? -1.0 : -0.86;
      camera.tx = mobile ? 0.18 : 0.62;
      cameraDefaults();
    }
    if (renderer) renderer.resize();
  });
  on(window, 'orientationchange', () => {
    setTimeout(() => { if (renderer) renderer.resize(); }, 200);
  });

  /* Vue 组件挂载时 DOM 已就绪，直接启动 */
  boot();

  cleanups.push(() => {
    harbor.paused = true;
    if (audioCtx) {
      try { audioCtx.close(); } catch (e) { /* 可能已关闭 */ }
      audioCtx = null;
    }
  });
})();

  return function unmountJellyHarbor() {
    disposed = true;
    cancelAnimationFrame(rafId);
    ac.abort();
    cleanups.forEach((fn) => {
      try { fn(); } catch (e) { /* 清理阶段的异常一律吞掉 */ }
    });
    delete window.__harbor;
    delete window.__harborReady;
    delete window.__harborError;
  };
}
