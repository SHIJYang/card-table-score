/**
 * 涂鸦过山车 —— 本地存档 / 成绩榜 / 埋点
 *
 * 全部落在 localStorage，无后端；存的是分享码，体积很小。
 * 函数都做了容错：隐私模式 / 配额满时静默降级，绝不影响游玩。
 */
const KEY = 'doodle-coaster-v1'

function read() {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return blank()
    const d = JSON.parse(raw)
    return { ...blank(), ...d }
  } catch (e) {
    return blank()
  }
}

function blank() {
  return { saves: [], best: {}, funnel: {} }
}

function write(d) {
  try {
    localStorage.setItem(KEY, JSON.stringify(d))
  } catch (e) {
    /* 隐私模式或配额满：忽略 */
  }
}

const now = () => Date.now()

/* ---------- 作品库 ---------- */
export function listSaves() {
  return read().saves.slice().sort((a, b) => b.at - a.at)
}

export function saveTrack({ code, codeKey = 't', name = '', len = 0 }) {
  if (!code) return null
  const d = read()
  const existing = d.saves.find((s) => s.code === code)
  if (existing) {
    existing.at = now()
    write(d)
    return existing
  }
  const item = { code, codeKey, name: name || `轨道 ${d.saves.length + 1}`, len, at: now(), rides: 0 }
  d.saves.unshift(item)
  if (d.saves.length > 30) d.saves.length = 30
  write(d)
  return item
}

export function removeTrack(code) {
  const d = read()
  d.saves = d.saves.filter((s) => s.code !== code)
  write(d)
}

export function renameTrack(code, name) {
  const d = read()
  const item = d.saves.find((s) => s.code === code)
  if (item) item.name = name
  write(d)
}

/* ---------- 成绩榜 ---------- */
export function recordRide(code, { len = 0, time = 0, topSpeed = 0, finished = true } = {}) {
  const d = read()
  const item = d.saves.find((s) => s.code === code)
  if (item) item.rides = (item.rides || 0) + 1
  const key = code || 'anonymous'
  const cur = d.best[key]
  // 成绩以「完成 + 用时短」为优；同一条轨道保留最好一次
  const better = !cur || (finished && !cur.finished) || (finished === cur.finished && time < cur.time)
  if (better) d.best[key] = { time, topSpeed, len, finished, at: now() }
  write(d)
  return d.best[key]
}

export function bestOf(code) {
  return read().best[code] || null
}

export function leaderboard() {
  const d = read()
  const names = new Map(d.saves.map((s) => [s.code, s.name]))
  return Object.entries(d.best)
    .map(([code, b]) => ({ code, name: names.get(code) || '未命名轨道', ...b }))
    .filter((x) => x.finished)
    .sort((a, b) => a.time - b.time)
    .slice(0, 10)
}

/* ---------- 埋点漏斗 ---------- */
export function track(event) {
  const d = read()
  d.funnel[event] = (d.funnel[event] || 0) + 1
  write(d)
}

export function funnel() {
  return read().funnel
}
