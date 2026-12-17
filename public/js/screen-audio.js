/* Shake Rush 大屏端 · WebAudio 合成音效（默认静音，由用户点击开启，无任何外部资源） */
(function () {
  'use strict';

  class ScreenAudio {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.enabled = false;
      this.noiseBuffer = null;
    }

    /** 在用户手势中调用：创建/恢复 AudioContext，返回是否可用 */
    async enable() {
      if (!this.ctx) this.init();
      if (!this.ctx) return false;
      try {
        if (this.ctx.state === "suspended") await this.ctx.resume();
      } catch (err) { /* 忽略：保持静音不影响主流程 */ }
      this.enabled = true;
      return true;
    }

    disable() {
      this.enabled = false;
    }

    init() {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.34;
        if (typeof this.ctx.createDynamicsCompressor === "function") {
          const comp = this.ctx.createDynamicsCompressor();
          comp.threshold.value = -18;
          comp.knee.value = 16;
          comp.ratio.value = 6;
          comp.attack.value = 0.004;
          comp.release.value = 0.22;
          this.master.connect(comp);
          comp.connect(this.ctx.destination);
        } else {
          this.master.connect(this.ctx.destination);
        }
      } catch (err) {
        this.ctx = null;
        this.master = null;
      }
    }

    /** 单音包络 */
    tone(o) {
      const ctx = this.ctx;
      const t0 = ctx.currentTime + (o.start || 0);
      const dur = o.dur || 0.15;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = o.type || "sine";
      osc.frequency.setValueAtTime(Math.max(20, o.freq), t0);
      if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t0 + dur);
      const vol = o.vol == null ? 0.3 : o.vol;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol, t0 + (o.attack || 0.01));
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g);
      g.connect(this.master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.04);
    }

    /** 噪声（呼啸/镲片感） */
    noise(o) {
      const ctx = this.ctx;
      if (!this.noiseBuffer) {
        const len = Math.floor(ctx.sampleRate * 1.2);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
        this.noiseBuffer = buf;
      }
      const t0 = ctx.currentTime + (o.start || 0);
      const dur = o.dur || 0.3;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = o.filter || "bandpass";
      filter.frequency.setValueAtTime(o.freq || 1400, t0);
      if (o.to) filter.frequency.exponentialRampToValueAtTime(Math.max(40, o.to), t0 + dur);
      filter.Q.value = o.q == null ? 0.9 : o.q;
      const g = ctx.createGain();
      const vol = o.vol == null ? 0.2 : o.vol;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol, t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(filter);
      filter.connect(g);
      g.connect(this.master);
      src.start(t0, Math.random() * 0.4);
      src.stop(t0 + dur + 0.05);
    }

    play(name) {
      if (!this.enabled || !this.ctx || this.ctx.state === "closed") return;
      try {
        switch (name) {
          case "ui":
            this.tone({ freq: 660, to: 920, type: "triangle", dur: 0.09, vol: 0.22 });
            break;
          case "join":
            this.tone({ freq: 740, type: "triangle", dur: 0.09, vol: 0.2 });
            this.tone({ freq: 988, type: "triangle", dur: 0.12, vol: 0.2, start: 0.07 });
            break;
          case "tick":
            this.tone({ freq: 880, type: "triangle", dur: 0.14, vol: 0.45 });
            this.tone({ freq: 1760, type: "sine", dur: 0.08, vol: 0.14 });
            break;
          case "go":
            this.tone({ freq: 520, to: 1560, type: "sawtooth", dur: 0.3, vol: 0.22 });
            [659.25, 987.77, 1318.5].forEach((f, i) => {
              this.tone({ freq: f, type: "triangle", dur: 0.62, vol: 0.2, start: 0.03 + i * 0.015 });
            });
            this.noise({ freq: 900, to: 3600, dur: 0.42, vol: 0.18 });
            break;
          case "finish":
            [880, 1108.73, 1318.51, 1760].forEach((f, i) => {
              this.tone({ freq: f, type: "triangle", dur: i === 3 ? 0.34 : 0.15, vol: 0.26, start: i * 0.055 });
            });
            this.noise({ freq: 5200, type: "highpass", dur: 0.28, vol: 0.08, start: 0.02 });
            break;
          case "fanfare": {
            const seq = [523.25, 659.25, 783.99, 1046.5];
            seq.forEach((f, i) => {
              this.tone({ freq: f, type: "sawtooth", dur: i === 3 ? 0.42 : 0.2, vol: 0.13, start: i * 0.105 });
              this.tone({ freq: f * 2, type: "triangle", dur: 0.18, vol: 0.08, start: i * 0.105 });
            });
            [523.25, 659.25, 783.99, 1046.5].forEach((f) => {
              this.tone({ freq: f, type: "triangle", dur: 1.35, vol: 0.11, start: 0.44, attack: 0.03 });
            });
            this.noise({ freq: 6000, type: "highpass", dur: 0.9, vol: 0.09, start: 0.44 });
            this.noise({ freq: 2400, to: 700, dur: 0.5, vol: 0.08, start: 0.02 });
            break;
          }
          case "error":
            this.tone({ freq: 220, to: 150, type: "square", dur: 0.16, vol: 0.14 });
            this.tone({ freq: 180, to: 120, type: "square", dur: 0.18, vol: 0.12, start: 0.16 });
            break;
          default:
            break;
        }
      } catch (err) { /* 音效失败不影响主流程 */ }
    }
  }

  window.ScreenAudio = ScreenAudio;
})();
