/**
 * 涂鸦过山车 × 月牙湾 —— 共用地图
 *
 * 手绘 2D 轨道（x 水平、y 向下，单位米）与海湾世界的固定对应关系：
 *   - x：世界 x = 手绘 x + BAY_X0（不缩放、不随轨道居中，画布上的地形背景因此永远稳定）
 *   - z：沿 corridorZ(x) 的沙滩⇄浅海走廊，叠加手绘自交的深度错位
 * 2D 画布背景与 3D 场景适配器都从这里取数，保证「画布上看到的蓝色水域」就是「3D 里的海」。
 */
import { terrainHeight } from '../sea/terrain.js';

export const BAY_X0 = -108;      // 手绘 x = 0 对应的海湾世界 x（画布左侧是海，右侧是沙滩/陆地）

/* 贯穿沙滩与浅海的蜿蜒走廊：x 增大时 z 在 [-20, 16] 之间摆动 */
export function corridorZ(x) {
  return -2 + 13 * Math.sin((x + 20) * 0.02) + 5 * Math.sin(x * 0.045 + 1.0);
}

export function worldX(drawnX) { return drawnX + BAY_X0; }

/* 走廊上某手绘 x 处的地形高度（< -0.25 视为「水」；手绘线压到地平线以下即入水） */
export function corridorGround(drawnX) {
  const wx = worldX(drawnX);
  return terrainHeight(wx, corridorZ(wx));
}

let _ranges = null;
/* 手绘坐标里属于海域的 x 区间列表 [[x0, x1], …]（米），扫描一次后缓存 */
export function seaRanges(maxX = 260) {
  if (_ranges && _ranges.max >= maxX) return _ranges.list;
  const list = [];
  let start = null;
  for (let x = -40; x <= maxX; x += 0.25) {
    const water = corridorGround(x) < -0.25;
    if (water && start === null) start = x;
    if (!water && start !== null) { list.push([start, x]); start = null; }
  }
  if (start !== null) list.push([start, maxX]);
  _ranges = { max: maxX, list };
  return list;
}