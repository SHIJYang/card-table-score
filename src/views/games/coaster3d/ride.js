/**
 * 骑行逻辑 —— 沿轨道的能量物理（重力 + 空气阻力 + 滚动阻力 + 链式提升）。
 * 状态机：hold（站台待发）→ run（滑行一圈）→ 回到站台自动重新 hold。
 */
import { findS, sampleRails } from './track.js';

export class Ride {
  constructor(rails, level) {
    this.rails = rails;
    this.level = level;
    this.rd = level.ride;
    this.total = rails.total;
    // 站台发车点 / 提升段起点：由关卡标注的 xz 反查弧长
    this.sRel = findS(rails, level.release[0], level.release[1]);
    this.sLift = findS(rails, level.liftStart[0], level.liftStart[1]);
    this.liftSpan = ((this.sRel - this.sLift) % this.total + this.total) % this.total;
    this.crossings = 0;     // 水面穿越计数（给水花模块触发）
    this.events = [];       // 本帧事件：{type:'enter'|'exit'|'land', s, v, dir}
    this.reset();
  }

  reset() {
    this.s = this.sRel;
    this.v = 0;
    this.state = 'hold';
    this.holdT = 0;
    this.t = 0;
    this.laps = 0;
    this.prevY = null;
    this.lift = false;
  }

  /* 立即发车（跳过倒计时） */
  go() {
    if (this.state === 'hold') { this.state = 'run'; this.v = this.rd.startV; this.holdT = this.rd.holdSec; }
  }

  inLift(s) {
    const rel = ((s - this.sLift) % this.total + this.total) % this.total;
    return rel < this.liftSpan;
  }

  update(dt) {
    this.events.length = 0;
    if (dt <= 0) return;
    const rd = this.rd;
    if (this.state === 'hold') {
      this.holdT += dt;
      if (this.holdT >= rd.holdSec) { this.state = 'run'; this.v = rd.startV; }
      return;
    }
    // 子步积分：保证高速与帧率无关
    const steps = Math.max(1, Math.min(8, Math.ceil(dt / (1 / 90))));
    const h = dt / steps;
    for (let k = 0; k < steps; k++) {
      const i = Math.floor((((this.s % this.total) + this.total) % this.total) / this.rails.ds) % this.rails.count;
      const ty = this.rails.slope[i];
      let a = -rd.gravity * ty - rd.drag * this.v * this.v - rd.roll;
      const lift = this.inLift(this.s);
      this.lift = lift;
      if (lift) a += this.v < rd.liftMaxV ? rd.liftAccel : -1.5;
      this.v = Math.max(0.6, this.v + a * h);
      this.s += this.v * h;
      this.t += h;
      const y = sampleRails(this.rails, this.s).p[1];
      if (this.prevY !== null) {
        if (this.prevY >= 0 && y < 0) this.events.push({ type: 'enter', s: this.s, v: this.v, y });
        else if (this.prevY < 0 && y >= 0) this.events.push({ type: 'exit', s: this.s, v: this.v, y });
      }
      this.prevY = y;
      // 回到发车点：完成一圈
      if (this.s >= this.sRel + this.total) {
        this.laps++;
        this.s -= this.total;
        this.state = 'hold';
        this.holdT = 0;
        this.v = 0;
        this.events.push({ type: 'lap', s: this.s, v: 0 });
        break;
      }
    }
  }

  /* 当前帧的骑行数据（供 HUD 与相机） */
  telemetry(rails) {
    const f = sampleRails(rails, this.s);
    const i = Math.floor((((this.s % this.total) + this.total) % this.total) / rails.ds) % rails.count;
    const lat = this.v * this.v * rails.kappa[i];
    const g = Math.sqrt(1 + (lat / 9.81) ** 2);
    // 坡度方向：+ 表示上坡
    const grade = Math.asin(Math.max(-1, Math.min(1, rails.slope[i]))) * 180 / Math.PI;
    return {
      s: this.s, v: this.v, y: f.p[1], x: f.p[0], z: f.p[2],
      kmh: this.v * 3.6, grade, g, lat, lift: this.lift,
      state: this.state, phase: this.phaseName(f.p, this.s),
      progress: (((this.s - this.sRel) % this.total) + this.total) % this.total / this.total,
      lapTime: this.t, laps: this.laps,
    };
  }

  /* 区段名：按“发车点起的行程比例”分段（与关卡设计对应），水下以高度判定 */
  phaseName(p, s) {
    const r = ((((s ?? this.s) - this.sRel) % this.total) + this.total) % this.total;
    if (r < 4) return 'station';
    if (p[1] < -0.25) return 'underwater';
    const u = r / this.total;
    if (u < 0.17) return 'descent';    // 高台长下坡
    if (u < 0.30) return 'valley';     // 谷底连续驼峰
    if (u < 0.395) return 'shore';     // 海岸俯冲入水区
    if (u < 0.585) return 'climb';     // 出水爬升 / 链式提升
    return 'return';                   // 高架返程回到站台
  }
}