/* Shake Rush 大屏端 · WebAudio 合成音效（默认静音，由用户手势开启，无任何外部资源）
 * v0.1.1 赛马转播版：开闸铃声 / 倒计时 / 冲线号角 / 结果礼乐 / 收尾提示 / 马蹄声氛围（合成）。
 */
(function () {
  'use strict';

  class ScreenAudio {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.enabled = false;
      this.noiseBuffer = null;
      this.hoofLevel = 0;
      this.hoofTimer = 0;
      this.hoofAcc = 0;
    }

    /** 在用户手势中调用：创建/恢复 AudioContext，返回是否可用 */
    async enable() {
      if (!this.ctx) this.init();
      if (!this.ctx) return false;
      try {
        if (this.ctx.state === 'suspended') await this.ctx.resume();
      } catch (err) { /* 忽略：保持静音不影响主流程 */ }
      this.enabled = true;
      this.startHoofLoop();
      return true;
    }

    disable() {
      this.enabled = false;
      this.hoofLevel = 0;
    }

    init() {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.34;
        if (typeof this.ctx.createDynamicsCompressor === 'function') {
          const comp = this.ctx.createDynamicsCompressor();
          comp.threshold.value = -18; comp.knee.value = 16; comp.ratio.value = 6;
          comp.attack.value = 0.004; comp.release.value = 0.22;
          this.master.connect(comp);
          comp.connect(this.ctx.destination);
        } else {
          this.master.connect(this.ctx.destination);
        }
      } catch (err) {
        this.ctx = null; this.master = null;
      }
    }

    tone(o) {
      const ctx = this.ctx;
      const t0 = ctx.currentTime + (o.start || 0);
      const dur = o.dur || 0.15;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = o.type || 'sine';
      osc.frequency.setValueAtTime(Math.max(20, o.freq), t0);
      if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t0 + dur);
      const vol = o.vol == null ? 0.3 : o.vol;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol, t0 + (o.attack || 0.01));
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g); g.connect(this.master);
      osc.start(t0); osc.stop(t0 + dur + 0.04);
    }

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
      filter.type = o.filter || 'bandpass';
      filter.frequency.setValueAtTime(o.freq || 1400, t0);
      if (o.to) filter.frequency.exponentialRampToValueAtTime(Math.max(40, o.to), t0 + dur);
      filter.Q.value = o.q == null ? 0.9 : o.q;
      const g = ctx.createGain();
      const vol = o.vol == null ? 0.2 : o.vol;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol, t0 + (o.attack || 0.015));
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(filter); filter.connect(g); g.connect(this.master);
      src.start(t0, Math.random() * 0.4);
      src.stop(t0 + dur + 0.05);
    }

    /** 马蹄声氛围：由主程序 10Hz 左右传入 0..1 的比赛激烈程度 */
    setHoof(level) {
      this.hoofLevel = Math.max(0, Math.min(1, Number(level) || 0));
    }

    startHoofLoop() {
      if (this.hoofTimer) return;
      this.hoofTimer = setInterval(() => {
        if (!this.enabled || !this.ctx || this.ctx.state === 'closed') return;
        const lv = this.hoofLevel;
        if (lv < 0.08) { this.hoofAcc = 0; return; }
        this.hoofAcc += 1;
        // 约 12–15 次/秒的密集马蹄滚动，按激烈程度抽查触发
        if (this.hoofAcc >= 2) {
          this.hoofAcc = 0;
          if (Math.random() < 0.35 + lv * 0.55) this.clop(lv);
        }
      }, 74);
    }

    clop(lv) {
      try {
        this.noise({ freq: 700 + Math.random() * 500, to: 260, filter: 'bandpass', q: 1.1, dur: 0.055, vol: 0.035 + 0.055 * lv });
        this.tone({ freq: 105 + Math.random() * 30, to: 62, type: 'sine', dur: 0.06, vol: 0.05 + 0.06 * lv });
      } catch (err) { /* 忽略 */ }
    }

    play(name) {
      if (!this.enabled || !this.ctx || this.ctx.state === 'closed') return;
      try {
        switch (name) {
          case 'ui':
            this.tone({ freq: 660, to: 920, type: 'triangle', dur: 0.09, vol: 0.22 });
            break;
          case 'join':
            this.tone({ freq: 740, type: 'triangle', dur: 0.09, vol: 0.2 });
            this.tone({ freq: 988, type: 'triangle', dur: 0.12, vol: 0.2, start: 0.07 });
            break;
          case 'tick':
            this.tone({ freq: 880, type: 'triangle', dur: 0.14, vol: 0.42 });
            this.tone({ freq: 1760, type: 'sine', dur: 0.08, vol: 0.13 });
            this.noise({ freq: 3000, filter: 'highpass', dur: 0.05, vol: 0.05 });
            break;
          case 'gate':
            // 闸门开启：金属搭扣 + 低沉重响
            this.noise({ freq: 2400, to: 620, filter: 'bandpass', q: 0.8, dur: 0.24, vol: 0.22 });
            this.tone({ freq: 150, to: 55, type: 'square', dur: 0.2, vol: 0.16 });
            break;
          case 'go':
            // 开闸 + 起跑铃 + 呼啸
            this.noise({ freq: 2600, to: 700, filter: 'bandpass', q: 0.8, dur: 0.22, vol: 0.2 });
            [0, 0.085, 0.17].forEach((st) => {
              this.tone({ freq: 1568, type: 'triangle', dur: 0.34, vol: 0.16, start: st });
              this.tone({ freq: 3136, type: 'sine', dur: 0.22, vol: 0.06, start: st });
            });
            this.noise({ freq: 800, to: 4200, dur: 0.55, vol: 0.14, start: 0.03 });
            break;
          case 'finish':
            [880, 1108.73, 1318.51, 1760].forEach((f, i) => {
              this.tone({ freq: f, type: 'triangle', dur: i === 3 ? 0.4 : 0.16, vol: 0.26, start: i * 0.058 });
            });
            this.noise({ freq: 4800, type: 'highpass', dur: 0.5, vol: 0.12, attack: 0.05 });
            this.noise({ freq: 5200, type: 'highpass', dur: 0.26, vol: 0.07, start: 0.02 });
            break;
          case 'closing':
            [0, 0.16].forEach((st) => {
              this.tone({ freq: 1046.5, type: 'square', dur: 0.11, vol: 0.1, start: st });
              this.tone({ freq: 1318.5, type: 'square', dur: 0.11, vol: 0.1, start: st + 0.065 });
            });
            break;
          case 'final':
            // 收尾窗口最后 3 秒的滴答警示
            this.tone({ freq: 1174.7, type: 'square', dur: 0.08, vol: 0.11 });
            break;
          case 'fanfare': {
            const seq = [523.25, 659.25, 783.99, 1046.5, 1318.51];
            seq.forEach((f, i) => {
              this.tone({ freq: f, type: 'sawtooth', dur: i === seq.length - 1 ? 0.5 : 0.2, vol: 0.12, start: i * 0.11 });
              this.tone({ freq: f * 2, type: 'triangle', dur: 0.18, vol: 0.075, start: i * 0.11 });
            });
            [523.25, 659.25, 783.99, 1046.5, 1318.51].forEach((f) => {
              this.tone({ freq: f, type: 'triangle', dur: 1.5, vol: 0.085, start: 0.56, attack: 0.03 });
            });
            this.noise({ freq: 6000, type: 'highpass', dur: 1.0, vol: 0.08, start: 0.56, attack: 0.08 });
            this.noise({ freq: 2400, to: 700, dur: 0.55, vol: 0.08, start: 0.02 });
            break;
          }
          case 'error':
            this.tone({ freq: 220, to: 150, type: 'square', dur: 0.16, vol: 0.14 });
            this.tone({ freq: 180, to: 120, type: 'square', dur: 0.18, vol: 0.12, start: 0.16 });
            break;
          default:
            break;
        }
      } catch (err) { /* 音效失败不影响主流程 */ }
    }
  }

  window.ScreenAudio = ScreenAudio;
})();
