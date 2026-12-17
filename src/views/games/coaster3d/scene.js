/**
 * 月牙湾 · 场景文件（供涂鸦过山车等玩法复用）
 *
 * 把海域渲染引擎（sea/）与过山车世界需要的零件（coaster3d/：轨道网格、车厢、树木、水花、配色）组装成可运行场景：
 *   const scene = await createBayScene(canvas)   // 成功后 scene.coaster 可挂任意“过山车世界”实现
 * 目前的使用方：coaster3d/bayScene3d.js（涂鸦过山车的手绘轨道骑进月牙湾）。
 * 独立展示页 BayCoaster.vue 也走这里。
 */
import { SeaEngine } from '../sea/engine.js';
import { THEMES, BRAND, LEVELS, GROVES } from './layout.js';

export { THEMES, BRAND, LEVELS, GROVES };

/** 创建月牙湾海域场景（不含固定轨道）。opts.coaster 可传 true 用月牙湾固定线路，或传自定义世界对象。 */
export async function createBayScene(canvas, opts = {}) {
  const res = await SeaEngine.create(canvas, {
    coaster: opts.coaster === true,   // true = 月牙湾固定线路；自定义世界由调用方在创建后挂到 engine.coaster
    levelKey: opts.levelKey ?? 'crescent',
    themeKey: opts.themeKey ?? 'coral',
  });
  if (res?.error) return { error: res.error, stack: res.stack };
  return res;
}