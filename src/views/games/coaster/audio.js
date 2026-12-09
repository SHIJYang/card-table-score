/**
 * 涂鸦过山车 —— 空间音频
 *
 * 全用 WebAudio 现场合成，不依赖音频文件：
 * - 风声拆成低频呼啸 + 高频嘶声两层，随速度分别变化
 * - StereoPanner 让声像随弯道左右晃动
 * - 一段短混响模拟隧道/山谷回声
 * - 淡淡的树叶沙沙底噪，静止时也能听出「在户外」
 * 发车提示音、刹车、接缝声保持原有接口不变。
 */
export class AudioKit {
  constructor() {
    this.ac = null
    this.master = null
    this.windGain = null
    this.windFilter = null
    this.windHiGain = null
    this.windHiFilter = null
    this.panner = null
    this.echoSend = null
    this.ambGain = null
    this.enabled = true
    this._pan = 0
    this._echo = 0
  }

  /** 必须在用户手势里调用一次 */
  init() {
    if (!this.enabled) return
    try {
      if (!this.ac) {
        const C = window.AudioContext || window.webkitAudioContext
        if (!C) return
        this.ac = new C()
        this._buildGraph()
      }
      if (this.ac.state !== 'running') {
        this.ac.resume().catch(() => {})
        const b = this.ac.createBuffer(1, 1, 22050)
        const src = this.ac.createBufferSource()
        src.buffer = b
        src.connect(this.ac.destination)
        src.start(0)
      }
    } catch (e) {
      /* 静音也没关系 */
    }
  }

  _noise(seconds) {
    const len = Math.floor(this.ac.sampleRate * seconds)
    const buf = this.ac.createBuffer(2, len, this.ac.sampleRate)
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch)
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1
    }
    return buf
  }

  _buildGraph() {
    const ac = this.ac
    this.master = ac.createGain()
    this.master.gain.value = 0.9
    this.master.connect(ac.destination)

    // 混响：合成的双声道脉冲响应，模拟山谷/隧道的短回声
    const revLen = Math.floor(ac.sampleRate * 1.1)
    const ir = ac.createBuffer(2, revLen, ac.sampleRate)
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch)
      for (let i = 0; i < revLen; i++) {
        const t = i / revLen
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 3.2) * (i % 97 === 0 ? 1.6 : 1)
      }
    }
    this.convolver = ac.createConvolver()
    this.convolver.buffer = ir
    this.echoSend = ac.createGain()
    this.echoSend.gain.value = 0
    this.echoSend.connect(this.convolver)
    this.convolver.connect(this.master)

    // 声像节点：风声和接缝声经过它，随弯道左右晃
    if (ac.createStereoPanner) {
      this.panner = ac.createStereoPanner()
      this.panner.connect(this.master)
      this.panner.connect(this.echoSend)
    }

    // 风声底层：低通噪声，随速度变响变亮
    const windSrc = ac.createBufferSource()
    windSrc.buffer = this._noise(2)
    windSrc.loop = true
    this.windFilter = ac.createBiquadFilter()
    this.windFilter.type = 'lowpass'
    this.windFilter.frequency.value = 300
    this.windGain = ac.createGain()
    this.windGain.gain.value = 0
    windSrc.connect(this.windFilter)
    this.windFilter.connect(this.windGain)
    this.windGain.connect(this.panner || this.master)
    windSrc.start()

    // 风声高层：带通嘶声，高速时才明显
    const hiSrc = ac.createBufferSource()
    hiSrc.buffer = this._noise(2)
    hiSrc.loop = true
    hiSrc.playbackRate.value = 1.13
    this.windHiFilter = ac.createBiquadFilter()
    this.windHiFilter.type = 'bandpass'
    this.windHiFilter.frequency.value = 2600
    this.windHiFilter.Q.value = 0.8
    this.windHiGain = ac.createGain()
    this.windHiGain.gain.value = 0
    hiSrc.connect(this.windHiFilter)
    this.windHiFilter.connect(this.windHiGain)
    this.windHiGain.connect(this.panner || this.master)
    hiSrc.start()

    // 户外底噪：很轻的树叶沙沙
    const ambSrc = ac.createBufferSource()
    ambSrc.buffer = this._noise(2)
    ambSrc.loop = true
    ambSrc.playbackRate.value = 0.72
    const ambFilter = ac.createBiquadFilter()
    ambFilter.type = 'bandpass'
    ambFilter.frequency.value = 900
    ambFilter.Q.value = 0.5
    this.ambGain = ac.createGain()
    this.ambGain.gain.value = 0.016
    ambSrc.connect(ambFilter)
    ambFilter.connect(this.ambGain)
    this.ambGain.connect(this.master)
    ambSrc.start()
  }

  setEnabled(on) {
    this.enabled = on
    if (!on) this.wind(0)
    if (on) this.init()
    if (this.master) this.master.gain.setTargetAtTime(on ? 0.9 : 0, this.ac.currentTime, 0.05)
  }

  /** 风声，v 为速度（米/秒） */
  wind(v) {
    if (!this.ac || !this.enabled) return
    const a = Math.min(1, Math.max(0, v) / 35)
    const t = this.ac.currentTime
    this.windGain.gain.setTargetAtTime(a * a * 0.3, t, 0.08)
    this.windFilter.frequency.setTargetAtTime(280 + a * 1500, t, 0.08)
    this.windHiGain.gain.setTargetAtTime(Math.max(0, a - 0.35) * 0.16, t, 0.1)
    this.windHiFilter.frequency.setTargetAtTime(2200 + a * 2200, t, 0.1)
  }

  /** 骑行时每帧调用：pan -1~1 左右声像，echo 0~1 混响量 */
  setSpace({ pan = 0, echo = 0 } = {}) {
    if (!this.ac || !this.enabled) return
    this._pan += (pan - this._pan) * 0.12
    this._echo += (echo - this._echo) * 0.08
    const t = this.ac.currentTime
    if (this.panner) this.panner.pan.setTargetAtTime(clamp(this._pan, -1, 1) * 0.7, t, 0.08)
    if (this.echoSend) this.echoSend.gain.setTargetAtTime(this._echo * 0.5, t, 0.12)
  }

  /** 发车前两声提示 */
  chime() {
    if (!this.ac || !this.enabled) return
    const t = this.ac.currentTime
    ;[
      [659.3, 0],
      [523.3, 0.42],
    ].forEach(([f, d]) => {
      const o = this.ac.createOscillator()
      const g = this.ac.createGain()
      o.type = 'sine'
      o.frequency.value = f
      g.gain.setValueAtTime(0.0001, t + d)
      g.gain.exponentialRampToValueAtTime(0.18, t + d + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 1.1)
      o.connect(g)
      g.connect(this.master)
      o.start(t + d)
      o.stop(t + d + 1.15)
    })
  }

  /** 刹车松开：一声闷响 + 一小段气流 */
  release() {
    if (!this.ac || !this.enabled) return
    const t = this.ac.currentTime
    const o = this.ac.createOscillator()
    const g = this.ac.createGain()
    o.type = 'sine'
    o.frequency.setValueAtTime(120, t)
    o.frequency.exponentialRampToValueAtTime(55, t + 0.25)
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(0.3, t + 0.01)
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3)
    o.connect(g)
    g.connect(this.master)
    o.start(t)
    o.stop(t + 0.32)
    const src = this.ac.createBufferSource()
    src.buffer = this._noise(0.45)
    const f = this.ac.createBiquadFilter()
    f.type = 'highpass'
    f.frequency.value = 1800
    const hg = this.ac.createGain()
    hg.gain.value = 0.09
    src.connect(f)
    f.connect(hg)
    hg.connect(this.master)
    src.start(t + 0.05)
  }

  /** 终点刹车 */
  brake() {
    if (!this.ac || !this.enabled) return
    const src = this.ac.createBufferSource()
    src.buffer = this._noise(0.6)
    const f = this.ac.createBiquadFilter()
    f.type = 'bandpass'
    f.frequency.value = 2400
    f.Q.value = 1.5
    const g = this.ac.createGain()
    g.gain.value = 0.25
    src.connect(f)
    f.connect(g)
    g.connect(this.master)
    src.start()
  }

  /** 轨道接缝声，带一点随机左右 */
  click() {
    if (!this.ac || !this.enabled) return
    const o = this.ac.createOscillator()
    const g = this.ac.createGain()
    const t = this.ac.currentTime
    o.type = 'square'
    o.frequency.value = 860 + Math.random() * 120
    g.gain.setValueAtTime(0.05, t)
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.03)
    o.connect(g)
    if (this.panner) {
      const p = this.ac.createStereoPanner()
      p.pan.value = (Math.random() - 0.5) * 1.2
      g.connect(p)
      p.connect(this.master)
    } else {
      g.connect(this.master)
    }
    o.start(t)
    o.stop(t + 0.04)
  }

  dispose() {
    try {
      this.wind(0)
      this.ac?.close?.()
    } catch (e) {
      /* ignore */
    }
    this.ac = null
  }
}

function clamp(v, a, b) {
  return Math.max(a, Math.min(b, v))
}
