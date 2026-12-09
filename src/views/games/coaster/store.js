/**
 * 涂鸦过山车 —— 轻量埋点
 *
 * 只记 page_view / ride_start / ride_finish / share 四个事件，
 * 全部落在 localStorage，无后端；隐私模式或配额满时静默降级。
 */
const KEY = 'doodle-coaster-funnel-v1'

function read() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}') || {}
  } catch (e) {
    return {}
  }
}

export function track(event) {
  try {
    const d = read()
    d[event] = (d[event] || 0) + 1
    localStorage.setItem(KEY, JSON.stringify(d))
  } catch (e) {
    /* 隐私模式或配额满：忽略 */
  }
}

export function funnel() {
  return read()
}
