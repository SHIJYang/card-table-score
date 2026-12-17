/**
 * 手绘 2D 轨道 → 月牙湾世界 3D 轨道点列
 *
 * 几何完全照搬已推送原版 coaster/scene3d.js 的 frames3D（不做任何高度压缩 / 限坡 / 贴地 / 平滑）：
 *   step = max(0.5, len / 1400)，n = floor(len / step) + 1，s_i = min(len, i · step)
 *   P[i]  = [x, groundY − y, z]        —— 竖直方向 1:1，画多大圈就是多大圈
 *   U0[i] = [σ·ty, σ·tx, 0]            —— 2D 切线法线（σ = track.sigma），随切线整圈旋转
 * 海湾世界的落位只做刚体平移与走廊映射（不改形状）：
 *   x_world = worldX(x)
 *   z_world = corridorZ(x_world) + zAt(track, s)   —— 走廊贴海岸线 + 原版自交深度错位
 */
import { sample, zAt } from '../coaster/geometry.js';
import { corridorZ, worldX } from './bayMap.js';

/* 原版 frames3D 步长 */
export function frameStep(track) {
  return Math.max(0.5, track.len / 1400);
}

/**
 * @returns {{ pts: Float64Array, u0: Float64Array, n: number, ds: number, s0: number }}
 *   pts[i*3..] 世界坐标；u0[i*3..] 参考上方向（2D 轨道法线）；ds 采样步长；s0 = 0（无延伸段）
 */
export function buildBayTrack(track, groundY) {
  const len = track.len;
  const ds = frameStep(track);
  const n = Math.floor(len / ds) + 1;
  const pts = new Float64Array(n * 3);
  const u0 = new Float64Array(n * 3);
  const sig = track.sigma ?? 1;
  for (let i = 0; i < n; i++) {
    const s = Math.min(len, i * ds);
    const p = sample(track, s);
    const wx = worldX(p.x);
    pts[i * 3] = wx;
    pts[i * 3 + 1] = groundY - p.y;
    pts[i * 3 + 2] = corridorZ(wx) + zAt(track, s);
    u0[i * 3] = sig * p.ty;
    u0[i * 3 + 1] = sig * p.tx;
    u0[i * 3 + 2] = 0;
  }
  return { pts, u0, n, ds, s0: 0 };
}