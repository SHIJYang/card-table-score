/**
 * 涂鸦过山车 —— 2D 手绘层与 3D 描边共用的调色板。
 *
 * 纸色 / 墨色 / 强调红只在这里定义一次：scene2d 的 canvas 绘制和 scene3d 的 INK 后期
 * 都从这里取色，两边的墨线色温才不会各走各的。
 */
export const PAPER = ['#fbfaf6', '#f6f5ef', '#eeefe8']
export const INK = '#2d3e4f'
export const ACCENT = '#d6342c'

/** #rrggbb → 线性空间的 [r, g, b]（3D 着色器在线性空间里工作，不能直接吃 sRGB） */
export function linearRGB(hex) {
  const n = parseInt(hex.slice(1), 16)
  const f = (v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return [f((n >> 16) & 255), f((n >> 8) & 255), f(n & 255)]
}
