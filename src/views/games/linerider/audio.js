/**
 * 极简 WebAudio 音效（不加载任何外部资源）
 */
export class Sfx {
  constructor() {
    this.ctx = null
    this.enabled = true
    this.noise = null
  }

  _ac() {
    if (typeof window === 'undefined') return null
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext
      if (!AC) return null
      this.ctx = new AC()
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {})
    return this.ctx
  }

  _noiseBuffer(ac) {
    if (this.noise) return this.noise
    const len = ac.sampleRate * 1.2
    const buf = ac.createBuffer(1, len, ac.sampleRate)
    const d = buf.getChannelData(0)
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1
    this.noise = buf
    return buf
  }

  _tone(freq, dur, gain = 0.06, type = 'sine', slide = 0) {
    if (!this.enabled) return
    const ac = this._ac()
    if (!ac) return
    const o = ac.createOscillator()
    const g = ac.createGain()
    o.type = type
    o.frequency.setValueAtTime(freq, ac.currentTime)
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), ac.currentTime + dur)
    g.gain.setValueAtTime(0.0001, ac.currentTime)
    g.gain.exponentialRampToValueAtTime(gain, ac.currentTime + 0.012)
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + dur)
    o.connect(g).connect(ac.destination)
    o.start()
    o.stop(ac.currentTime + dur + 0.02)
  }

  _breath(dur = 0.4, gain = 0.08, freq = 900) {
    if (!this.enabled) return
    const ac = this._ac()
    if (!ac) return
    const src = ac.createBufferSource()
    src.buffer = this._noiseBuffer(ac)
    const filter = ac.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.setValueAtTime(freq, ac.currentTime)
    filter.frequency.exponentialRampToValueAtTime(freq * 0.35, ac.currentTime + dur)
    filter.Q.value = 0.9
    const g = ac.createGain()
    g.gain.setValueAtTime(gain, ac.currentTime)
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + dur)
    src.connect(filter).connect(g).connect(ac.destination)
    src.start()
    src.stop(ac.currentTime + dur + 0.05)
  }

  click() {
    this._tone(660, 0.05, 0.035, 'triangle', -120)
  }

  draw() {
    const now = typeof performance !== 'undefined' ? performance.now() : 0
    if (this._lastDraw && now - this._lastDraw < 55) return
    this._lastDraw = now
    this._breath(0.09, 0.028, 2600)
  }

  play() {
    this._breath(0.45, 0.07, 1300)
    this._tone(320, 0.16, 0.03, 'sine', 260)
  }

  stop() {
    this._tone(300, 0.12, 0.03, 'sine', -160)
  }

  boost() {
    this._tone(760, 0.16, 0.045, 'sawtooth', 520)
  }

  crash() {
    this._breath(0.3, 0.12, 320)
    this._tone(110, 0.22, 0.06, 'sine', -60)
  }

  land() {
    this._breath(0.14, 0.06, 500)
  }
}

export const sfx = new Sfx()
