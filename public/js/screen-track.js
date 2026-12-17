/* Shake Rush 大屏端 · 赛马转播赛道 Canvas 渲染器（v0.1.1）
 * 200m 草地赛道（8 赛道 × 62px）、跟随镜头（可视 50m，领先者保持约 70% 画面处）、
 * 起点闸门、终点门柱/格纹/PHOTO FINISH、静态看台层缓存、扬尘与金色冲线粒子、彩带。
 * 依赖：window.ScreenHorse（screen-horse.js）。
 */
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const fract = (v) => v - Math.floor(v);
  const pseudo = (n) => fract(Math.sin(n * 127.1 + 311.7) * 43758.5453);
  const mod = (v, m) => ((v % m) + m) % m;

  function rr(ctx, x, y, w, h, r) {
    const rad = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y); ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad); ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad); ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }
  function crossOffset(g0, g1, o) {
    if (g0 === g1) return false;
    if (g1 > g0) return g0 < o && o <= g1;
    return o > g0 || o <= g1;
  }

  // ---------- 画布与赛道几何 ----------
  const W = 1920, H = 616;
  const SKY_H = 86, AD_TOP = 86, AD_BOT = 106, RAIL_Y = 106, LANES_TOP = 114, LANE_H = 62, LANES_BOT = 610;
  const RACE_LEN = 200;
  const PX_PER_M = 1920 / 50;          // 可视窗口 50m
  const VIEW_M = 50;
  const LEAD_FRAC = 0.70;
  const AHEAD_M = VIEW_M * LEAD_FRAC;  // 35m
  const MIN_CAM = -520 / PX_PER_M;     // 起跑时让起跑线位于 x=520（避开左侧转播条）
  const MAX_CAM = RACE_LEN - AHEAD_M;  // 冲线后镜头停在终点区域（终点线在 70%）
  const HORSE_SCALE = 0.62;
  const GROUND_OFF = 24;
  const GATE_BACK_M = -2.95, GATE_FRONT_M = -0.05, GATE_HORSE_M = 1.35;
  const groundY = (lane) => LANES_TOP + lane * LANE_H + LANE_H / 2 + GROUND_OFF; // 169 + 62*lane

  const CROWD_COLS = ['#EDD9B9', '#F2B26B', '#7FD6FF', '#FF8D7A', '#F4E36B', '#B5A1FF', '#8EF0A8', '#E6E9F0', '#FF9ED0', '#C9D6E3'];
  const LED_TEXTS = ['SHAKE RUSH', '夜场赛马大奖赛', 'NIGHT RACING SERIES', '200M TURF SPRINT', 'LIVE · MAIN ROUND'];
  const AD_STYLES = [
    { bg: '#0E3A40', fg: '#FFE08A', text: 'SHAKE RUSH · 夜场赛马大奖赛' },
    { bg: '#F1C353', fg: '#0B2230', text: 'NIGHT RACE SERIES · 200M' },
    { bg: '#123A5C', fg: '#EAF6FF', text: 'TURF SPRINT · LIVE' },
    { bg: '#7A1F2A', fg: '#FFE7C2', text: '冲线看时间 · 未完赛看距离' },
    { bg: '#0E3A40', fg: '#8FE3FF', text: 'SHAKE RUSH · 8 LANES · 8 HORSES' },
    { bg: '#E9EEF2', fg: '#0C2732', text: '夜场赛马大奖赛 · MAIN ROUND' },
  ];

  class TrackRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.q = 1;
      this.time = 0;
      this.phase = 'lobby';
      this.camLeft = MIN_CAM;
      this.gateOpen = 0;
      this.snapCam = false;
      this.finishFlash = 0;
      this.dust = [];
      this.sparks = [];
      this.bgLayer = null;
      this.turfTile = null;
      this.checkerPattern = null;
      this.lanes = [];
      for (let i = 0; i < 8; i += 1) {
        this.lanes.push({
          phase: pseudo(i * 3.17 + 0.4), k: 0, exit: 0, runoff: 0, armRaise: 0, finished: false, rank: 0,
          connected: true, vDist: 0, color: null, g0: 0,
        });
      }
      this.setQuality(1);
    }

    setQuality(q) {
      const nq = clamp(Number(q) || 1, 0.75, 2.2);
      if (this.bgLayer && Math.abs(nq - this.q) < 0.01) return;
      this.q = nq;
      this.canvas.width = Math.round(W * nq);
      this.canvas.height = Math.round(H * nq);
      this.buildBackground();
      this.buildTurf();
      this.buildChecker();
    }

    /** 阶段切换：起跑时开闸；回大厅/倒计时时复位镜头与粒子 */
    setPhase(prev, next, opts) {
      const instant = !!(opts && opts.instant);
      if (next === 'lobby' || next === 'countdown') {
        this.gateOpen = 0;
        this.camLeft = MIN_CAM;
        this.finishFlash = 0;
        this.dust.length = 0;
        this.sparks.length = 0;
        for (const sim of this.lanes) {
          sim.k = 0; sim.exit = 0; sim.runoff = 0; sim.armRaise = 0; sim.finished = false; sim.rank = 0; sim.vDist = 0;
          sim.phase = pseudo(sim.phase * 7.7 + 1.3);
        }
      } else if (next === 'racing') {
        if (instant) {
          this.gateOpen = 1;
          this.snapCam = true;
          for (const sim of this.lanes) { sim.exit = 1; }
        } else {
          this.gateOpen = 0;
          for (const sim of this.lanes) { sim.exit = 0; sim.phase = pseudo(sim.phase * 5.1 + 2.7); }
        }
      } else if (next === 'finished') {
        this.gateOpen = 1;
        if (instant) this.snapCam = true;
        for (const sim of this.lanes) { sim.exit = 1; }
      }
      this.phase = next;
      void prev;
    }

    getCamera() {
      return { leftM: this.camLeft, viewM: VIEW_M, pxPerM: PX_PER_M, minCam: MIN_CAM, maxCam: MAX_CAM, raceLen: RACE_LEN };
    }

    resetEffects() {
      this.dust.length = 0;
      this.sparks.length = 0;
      this.finishFlash = 0;
    }

    // ---------- 静态层：看台 / 泛光灯 / 夜空（带视差，缓存到离屏画布） ----------
    buildBackground() {
      const q = this.q, LW = 2600, LH = SKY_H;
      const c = document.createElement('canvas');
      c.width = Math.round(LW * q); c.height = Math.round(LH * q);
      const g = c.getContext('2d');
      g.setTransform(q, 0, 0, q, 0, 0);
      // 夜空
      let gr = g.createLinearGradient(0, 0, 0, LH);
      gr.addColorStop(0, '#03101b'); gr.addColorStop(0.45, '#08222f'); gr.addColorStop(0.82, '#0d3a3d'); gr.addColorStop(1, '#0a282b');
      g.fillStyle = gr; g.fillRect(0, 0, LW, LH);
      // 星点
      for (let i = 0; i < 110; i += 1) {
        const x = pseudo(i * 3.1 + 1) * LW, y = pseudo(i * 7.3 + 2) * 36, r = 0.5 + pseudo(i + 5) * 0.9;
        g.fillStyle = 'rgba(200,230,255,' + (0.12 + pseudo(i + 9) * 0.34).toFixed(3) + ')';
        g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
      }
      // 远处城市光斑
      for (let i = 0; i < 80; i += 1) {
        const x = pseudo(i * 5.7 + 3) * LW, y = 44 + pseudo(i * 2.9 + 8) * 20;
        const col = i % 3 === 0 ? '255,200,110' : (i % 3 === 1 ? '120,220,255' : '255,120,150');
        const r = 3 + pseudo(i + 1) * 7;
        const rg = g.createRadialGradient(x, y, 0, x, y, r);
        rg.addColorStop(0, 'rgba(' + col + ',0.30)'); rg.addColorStop(1, 'rgba(' + col + ',0)');
        g.fillStyle = rg; g.fillRect(x - r, y - r, r * 2, r * 2);
      }
      // 看台主体与顶棚
      g.fillStyle = '#071a22'; g.fillRect(0, 32, LW, 54);
      const roof = g.createLinearGradient(0, 4, 0, 32);
      roof.addColorStop(0, '#0a1d26'); roof.addColorStop(1, '#123640');
      g.fillStyle = roof; g.beginPath(); g.moveTo(0, 20); g.lineTo(LW, 20); g.lineTo(LW, 31); g.lineTo(0, 31); g.closePath(); g.fill();
      g.fillStyle = '#06141b'; g.fillRect(0, 29.5, LW, 3.5);
      g.fillStyle = 'rgba(255,215,120,0.55)'; g.fillRect(0, 30.6, LW, 1.3);
      // 顶棚支柱
      for (let x = 60; x < LW; x += 325) {
        g.fillStyle = '#0d2a33'; g.fillRect(x, 20, 11, 54);
        g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(x, 20, 2.5, 54);
      }
      // 顶棚下沿射灯
      for (let x = 24; x < LW; x += 54) {
        const a = 0.4 + 0.35 * pseudo(x);
        const lg = g.createRadialGradient(x, 35, 0, x, 35, 8);
        lg.addColorStop(0, 'rgba(255,242,205,' + a + ')'); lg.addColorStop(1, 'rgba(255,235,180,0)');
        g.fillStyle = lg; g.beginPath(); g.arc(x, 35, 8, 0, TAU); g.fill();
      }
      // 观众席
      g.fillStyle = '#0b2129'; g.fillRect(0, 39, LW, 29);
      for (let row = 0; row < 5; row += 1) {
        const y = 42 + row * 5.3;
        if (row % 2 === 0) { g.fillStyle = 'rgba(255,255,255,0.028)'; g.fillRect(0, y - 2.3, LW, 2.3); }
        for (let x = (row % 2) * 3; x < LW; x += 6.2) {
          const p = pseudo(x * 0.37 + row * 11.3);
          if (p < 0.22) continue;
          const ccol = CROWD_COLS[Math.floor(pseudo(x * 0.91 + row * 3.7) * CROWD_COLS.length)];
          g.globalAlpha = 0.30 + 0.50 * pseudo(x + row * 7);
          g.fillStyle = ccol;
          g.beginPath(); g.arc(x, y + (pseudo(x * 1.7 + row) - 0.5) * 1.5, 1.15 + pseudo(x * 2.3 + row) * 0.6, 0, TAU); g.fill();
        }
      }
      g.globalAlpha = 1;
      // 前栏杆与 LED 围挡
      g.fillStyle = '#0a1c24'; g.fillRect(0, 68, LW, 7);
      g.fillStyle = 'rgba(200,230,240,0.25)'; g.fillRect(0, 68, LW, 1.2);
      const led = g.createLinearGradient(0, 75, 0, 86);
      led.addColorStop(0, '#0d2b38'); led.addColorStop(1, '#061720');
      g.fillStyle = led; g.fillRect(0, 75, LW, 11);
      g.font = '700 8.5px "Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif';
      g.textBaseline = 'middle'; g.textAlign = 'left';
      let sx = 12, k = 0;
      while (sx < LW - 220) {
        const txt = LED_TEXTS[k % LED_TEXTS.length];
        g.fillStyle = k % 2 ? '#FFD86B' : '#9FE6FF';
        g.fillText(txt, sx, 80.8);
        const tw2 = g.measureText(txt).width;
        g.fillStyle = '#FFD86B';
        g.beginPath(); g.moveTo(sx + tw2 + 12, 78.3); g.lineTo(sx + tw2 + 14.6, 80.8); g.lineTo(sx + tw2 + 12, 83.3); g.lineTo(sx + tw2 + 9.4, 80.8); g.closePath(); g.fill();
        sx += tw2 + 34; k += 1;
      }
      // 泛光灯塔
      const towers = [280, 940, 1600, 2260];
      for (const tx of towers) {
        const beam = g.createLinearGradient(tx, 14, tx, 86);
        beam.addColorStop(0, 'rgba(255,244,214,0.20)'); beam.addColorStop(1, 'rgba(255,244,214,0)');
        g.fillStyle = beam;
        g.beginPath(); g.moveTo(tx - 24, 16); g.lineTo(tx + 24, 16); g.lineTo(tx + 130, 86); g.lineTo(tx - 130, 86); g.closePath(); g.fill();
        g.fillStyle = '#0b222b'; g.fillRect(tx - 3, 16, 6, 62);
        g.fillStyle = 'rgba(255,255,255,0.10)'; g.fillRect(tx - 3, 16, 1.5, 62);
        // 灯光桁架与灯塔斜撑
        g.strokeStyle = 'rgba(140,190,205,0.28)'; g.lineWidth = 1.4;
        g.beginPath(); g.moveTo(tx - 42, 26); g.lineTo(tx - 6, 62); g.moveTo(tx + 42, 26); g.lineTo(tx + 6, 62); g.stroke();
        g.fillStyle = '#122c36'; rr(g, tx - 42, 26, 84, 3, 1.5); g.fill();
        rr(g, tx - 40, 3, 80, 23, 4);
        g.fillStyle = '#0f242e'; g.fill();
        g.strokeStyle = 'rgba(150,200,214,0.35)'; g.lineWidth = 1; g.stroke();
        g.fillStyle = 'rgba(3,12,16,0.7)'; g.fillRect(tx - 39, 13.6, 78, 1.6);
        for (let r = 0; r < 2; r += 1) {
          for (let ci = 0; ci < 6; ci += 1) {
            const lx = tx - 29 + ci * 11.6, ly = 9.2 + r * 8.6;
            const gl = g.createRadialGradient(lx, ly, 0, lx, ly, 8);
            gl.addColorStop(0, 'rgba(255,250,225,0.80)'); gl.addColorStop(0.35, 'rgba(255,236,180,0.30)'); gl.addColorStop(1, 'rgba(255,220,150,0)');
            g.fillStyle = gl; g.beginPath(); g.arc(lx, ly, 8, 0, TAU); g.fill();
            g.fillStyle = '#FFF6DA'; g.beginPath(); g.arc(lx, ly, 1.9, 0, TAU); g.fill();
          }
        }
      }
      this.bgLayer = c;
      this.bgW = LW;
    }

    // ---------- 静态层：草皮草叶纹理（与世界对齐平铺） ----------
    buildTurf() {
      const q = this.q, tw = 512, th = LANES_BOT - LANES_TOP;
      const c = document.createElement('canvas');
      c.width = Math.round(tw * q); c.height = Math.round(th * q);
      const g = c.getContext('2d');
      g.setTransform(q, 0, 0, q, 0, 0);
      for (let i = 0; i < 420; i += 1) {
        const x = pseudo(i * 2.17 + 1) * tw, y = pseudo(i * 4.31 + 2) * th;
        const light = pseudo(i * 1.37 + 5) > 0.45;
        g.strokeStyle = light
          ? 'rgba(130,215,150,' + (0.07 + 0.13 * pseudo(i + 3)).toFixed(3) + ')'
          : 'rgba(4,44,28,' + (0.09 + 0.15 * pseudo(i + 7)).toFixed(3) + ')';
        g.lineWidth = 1.1; g.lineCap = 'round';
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + (pseudo(i + 11) - 0.5) * 2.6, y - 2.4 - pseudo(i + 13) * 2.6); g.stroke();
      }
      for (let i = 0; i < 80; i += 1) {
        const x = pseudo(i * 3.3 + 21) * tw, y = pseudo(i * 5.1 + 22) * th;
        g.fillStyle = 'rgba(214,236,160,' + (0.08 + 0.14 * pseudo(i + 31)).toFixed(3) + ')';
        g.fillRect(x, y, 1.7, 1.2);
      }
      this.turfTile = c;
    }

    buildChecker() {
      const c = document.createElement('canvas'); c.width = 16; c.height = 16;
      const g = c.getContext('2d');
      for (let r = 0; r < 2; r += 1) {
        for (let col = 0; col < 2; col += 1) {
          g.fillStyle = (r + col) % 2 === 0 ? '#F7F5EE' : '#0D1B22';
          g.fillRect(col * 8, r * 8, 8, 8);
        }
      }
      this.checkerPattern = this.ctx.createPattern(c, 'repeat');
    }

    // ---------- 粒子 ----------
    spawnDust(lane, wx, k, legIdx) {
      const n = k > 0.62 ? 2 : 1;
      for (let j = 0; j < n; j += 1) {
        const grass = Math.random() < 0.26;
        const life = 0.42 + Math.random() * 0.46;
        this.dust.push({
          lane, x: wx + (Math.random() - 0.5) * 0.14, y: 1 + Math.random() * 3,
          vx: -(0.35 + Math.random() * 0.9) * (0.55 + k), vy: 12 + Math.random() * 26 * (0.55 + k),
          life, maxLife: life, r: 2.0 + Math.random() * 2.2 + k * 1.5, grass, front: legIdx >= 2,
        });
      }
      while (this.dust.length > 150) this.dust.shift();
    }

    /** 冲线金色闪光 + 火花（由主程序在选手 finished 由 false→true 时调用） */
    triggerFinish(lane, color, rank) {
      this.finishFlash = 1;
      const gy = groundY(lane);
      for (let i = 0; i < 24; i += 1) {
        const ang = -Math.PI * (0.12 + Math.random() * 0.76);
        const sp = 130 + Math.random() * 330;
        const life = 0.65 + Math.random() * 0.65;
        this.sparks.push({
          wx: RACE_LEN + (Math.random() - 0.5) * 0.3, dx: 0, y: gy - 10 + (Math.random() - 0.5) * 26,
          vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, life, maxLife: life,
          size: 1.8 + Math.random() * 2.4, grav: 640,
          color: i % 3 === 0 ? '#FFFFFF' : (i % 3 === 1 ? '#FFD86B' : (color || '#FFD86B')),
        });
      }
      while (this.sparks.length > 150) this.sparks.shift();
      void rank;
    }

    // ---------- 每帧模拟 ----------
    update(dt, scene) {
      const phase = scene.phase;
      const lanes = Array.isArray(scene.lanes) ? scene.lanes : [];
      const isRace = phase === 'racing';
      const targetGate = phase === 'racing' || phase === 'finished' ? 1 : 0;
      const gRate = phase === 'finished' ? 7 : 12;
      this.gateOpen += (targetGate - this.gateOpen) * (1 - Math.exp(-dt * gRate));
      if (Math.abs(targetGate - this.gateOpen) < 0.002) this.gateOpen = targetGate;

      let leader = 0;
      for (let i = 0; i < 8; i += 1) {
        const sim = this.lanes[i];
        const pl = lanes[i];
        if (!pl || !pl.occupied) {
          sim.k += (0 - sim.k) * (1 - Math.exp(-dt * 6));
          sim.exit = 0; sim.runoff = 0; sim.armRaise = 0; sim.finished = false; sim.rank = 0;
          sim.connected = true; sim.vDist = 0; sim.color = null;
          continue;
        }
        const dist = clamp(Number(pl.vDist) || 0, 0, RACE_LEN);
        sim.vDist = dist;
        if (dist > leader) leader = dist;
        const wasFinished = sim.finished;
        sim.finished = pl.finished === true;
        sim.rank = pl.rank || 0;
        sim.connected = pl.connected !== false;
        sim.color = pl.color || null;
        // 出闸平移
        const exitTarget = isRace || phase === 'finished' ? 1 : 0;
        sim.exit += (exitTarget - sim.exit) * (1 - Math.exp(-dt * (exitTarget ? 13 : 20)));
        if (Math.abs(exitTarget - sim.exit) < 0.004) sim.exit = exitTarget;
        // 步态强度
        let targetK = 0, kRate = 6;
        if (isRace && !sim.finished) { targetK = sim.connected ? clamp(Number(pl.vSpeed) || 0, 0, 1) : 0; kRate = 9; }
        else if (sim.finished) { targetK = 0; kRate = 1.55; }
        else if (phase === 'finished') { targetK = 0; kRate = 4.5; }
        sim.k += (targetK - sim.k) * (1 - Math.exp(-dt * kRate));
        if (sim.k < 0.004) sim.k = 0;
        if (sim.k > 1.05) sim.k = 1.05;
        // 步态相位推进 + 落蹄扬尘
        if (sim.k > 0.035) {
          const gp = window.ScreenHorse.gaitParams(clamp(sim.k, 0, 1));
          const freq = gp.freq * (0.92 + i * 0.021);
          sim.g0 = sim.phase;
          sim.phase = fract(sim.phase + dt * freq);
          if (isRace && sim.k > 0.09) {
            const wxm = dist + sim.runoff - (1 - sim.exit) * GATE_HORSE_M;
            const sx = (wxm - this.camLeft) * PX_PER_M;
            if (sx > 340 && sx < 1960) {
              const OFF = [0.0, 0.10, 0.44, 0.56];
              for (let li = 0; li < 4; li += 1) {
                if (crossOffset(sim.g0, sim.phase, OFF[li])) {
                  this.spawnDust(i, wxm + (li >= 2 ? 0.30 : -0.34), clamp(sim.k, 0, 1), li);
                }
              }
            }
          }
        }
        // 冲线后的减速滑行偏移（按名次错开，避免同一位置重叠）
        let runoffTarget = 0;
        if (sim.finished) runoffTarget = 1.5 + Math.max(0, 4 - (sim.rank || 8)) * 0.85;
        sim.runoff += (runoffTarget - sim.runoff) * (1 - Math.exp(-dt * (sim.finished ? 1.9 : 8)));
        // 庆祝举臂
        const armTarget = sim.finished ? 1 : 0;
        sim.armRaise += (armTarget - sim.armRaise) * (1 - Math.exp(-dt * 3.6));
        if (sim.armRaise < 0.004) sim.armRaise = 0;
        void wasFinished;
      }

      // 跟随镜头
      let camTarget;
      if (phase === 'lobby' || phase === 'countdown') camTarget = MIN_CAM;
      else camTarget = clamp(leader - AHEAD_M, MIN_CAM, MAX_CAM);
      const camRate = phase === 'lobby' || phase === 'countdown' ? 9 : 7.2;
      if (this.snapCam) { this.camLeft = camTarget; this.snapCam = false; }
      else this.camLeft += (camTarget - this.camLeft) * (1 - Math.exp(-dt * camRate));
      if (Math.abs(camTarget - this.camLeft) < 0.004) this.camLeft = camTarget;

      // 粒子更新
      for (let i = this.dust.length - 1; i >= 0; i -= 1) {
        const p = this.dust[i];
        p.life -= dt;
        if (p.life <= 0) { this.dust.splice(i, 1); continue; }
        p.x += p.vx * dt; p.y += p.vy * dt; p.vy -= 34 * dt; p.vx *= 1 - 0.9 * dt;
      }
      for (let i = this.sparks.length - 1; i >= 0; i -= 1) {
        const p = this.sparks[i];
        p.life -= dt;
        if (p.life <= 0) { this.sparks.splice(i, 1); continue; }
        p.dx += p.vx * dt; p.y += p.vy * dt; p.vy += p.grav * dt; p.vx *= 1 - 0.6 * dt;
      }
      if (this.finishFlash > 0) this.finishFlash = Math.max(0, this.finishFlash - dt / 0.62);
    }

    // ---------- 绘制 ----------
    drawBackground(ctx, cam) {
      const off = mod(-cam * PX_PER_M * 0.22, this.bgW);
      ctx.drawImage(this.bgLayer, -off, 0, this.bgW, SKY_H);
      ctx.drawImage(this.bgLayer, this.bgW - off, 0, this.bgW, SKY_H);
      // 地平线雾化，让看台与广告板分层
      const hz = ctx.createLinearGradient(0, 66, 0, AD_TOP);
      hz.addColorStop(0, 'rgba(4,16,20,0)'); hz.addColorStop(1, 'rgba(4,16,20,0.72)');
      ctx.fillStyle = hz; ctx.fillRect(0, 66, W, AD_TOP - 66);
    }

    drawAdBoards(ctx, cam) {
      const boardM = 13, bw = boardM * PX_PER_M;
      const first = Math.floor(cam / boardM) - 1;
      ctx.save();
      ctx.beginPath(); ctx.rect(0, AD_TOP, W, AD_BOT - AD_TOP); ctx.clip();
      for (let idx = first; idx < first + 8; idx += 1) {
        const x = (idx * boardM - cam) * PX_PER_M;
        if (x > W || x + bw < 0) continue;
        const st = AD_STYLES[mod(idx, AD_STYLES.length)];
        ctx.fillStyle = '#06141a'; ctx.fillRect(x, AD_TOP, bw, AD_BOT - AD_TOP);
        const g = ctx.createLinearGradient(0, AD_TOP, 0, AD_BOT);
        g.addColorStop(0, st.bg); g.addColorStop(1, st.bg);
        ctx.fillStyle = st.bg; ctx.fillRect(x + 3, AD_TOP + 2, bw - 7, AD_BOT - AD_TOP - 4);
        ctx.fillStyle = 'rgba(255,255,255,0.10)'; ctx.fillRect(x + 3, AD_TOP + 2, bw - 7, 3);
        ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.fillRect(x + 3, AD_BOT - 5, bw - 7, 3);
        ctx.fillStyle = st.fg;
        ctx.font = '800 12px "Bahnschrift", "Arial Narrow", "Microsoft YaHei", "Segoe UI", sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(st.text, x + (bw - 4) / 2, AD_TOP + (AD_BOT - AD_TOP) / 2 + 0.5);
      }
      ctx.restore();
      ctx.fillStyle = 'rgba(3,12,16,0.9)'; ctx.fillRect(0, AD_BOT - 1.5, W, 1.5);
    }

    drawRailAndTurf(ctx, cam) {
      ctx.fillStyle = '#0b1a1d'; ctx.fillRect(0, RAIL_Y, W, LANES_TOP - RAIL_Y);
      // 草皮底色 + 割草条纹（与世界对齐，5m 一条）
      ctx.fillStyle = '#1b7a44'; ctx.fillRect(0, LANES_TOP, W, H - LANES_TOP);
      const stripeM = 5, sw = stripeM * PX_PER_M;
      const firstS = Math.floor(cam / stripeM);
      for (let idx = firstS; idx < firstS + 13; idx += 1) {
        const x = (idx * stripeM - cam) * PX_PER_M;
        ctx.fillStyle = idx % 2 === 0 ? '#22894f' : '#1a7441';
        ctx.fillRect(x, LANES_TOP, sw + 0.6, LANES_BOT - LANES_TOP);
      }
      // 草叶纹理平铺（世界锚定）
      const tileW = 512;
      let tx = -mod(cam * PX_PER_M, tileW);
      for (; tx < W; tx += tileW) ctx.drawImage(this.turfTile, tx, LANES_TOP, tileW, LANES_BOT - LANES_TOP);
      // 赛道明暗层次
      const shade = ctx.createLinearGradient(0, LANES_TOP, 0, LANES_BOT);
      shade.addColorStop(0, 'rgba(255,255,255,0.05)'); shade.addColorStop(0.45, 'rgba(0,0,0,0)'); shade.addColorStop(1, 'rgba(0,0,0,0.12)');
      ctx.fillStyle = shade; ctx.fillRect(0, LANES_TOP, W, LANES_BOT - LANES_TOP);
      // 分道线
      for (let i = 1; i < 8; i += 1) {
        const y = LANES_TOP + i * LANE_H;
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.18)' : 'rgba(8,28,24,0.22)';
        ctx.fillRect(0, y - 0.9, W, 1.8);
        ctx.fillStyle = 'rgba(255,255,255,0.10)';
        ctx.fillRect(0, y + 0.9, W, 1.2);
      }
      // 上栏杆（白色栏杆 + 立柱，随镜头滚动）
      ctx.fillStyle = '#E9EEF0'; ctx.fillRect(0, RAIL_Y + 1, W, 2.6);
      ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(0, RAIL_Y + 3.6, W, 1.2);
      for (let n = Math.floor(cam / 2.5); n <= Math.floor((cam + VIEW_M) / 2.5) + 1; n += 1) {
        const x = (n * 2.5 - cam) * PX_PER_M;
        ctx.fillStyle = '#DDE5E8'; ctx.fillRect(x - 1.5, RAIL_Y + 0.5, 3, LANES_TOP - RAIL_Y - 1);
        ctx.fillStyle = 'rgba(0,0,0,0.22)'; ctx.fillRect(x + 1.5, RAIL_Y + 0.5, 1, LANES_TOP - RAIL_Y - 1);
      }
      // 底部收边
      ctx.fillStyle = '#0e3b29'; ctx.fillRect(0, LANES_BOT, W, H - LANES_BOT);
      ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(0, LANES_BOT, W, 1.5);
      ctx.fillStyle = '#E9EEF0'; ctx.fillRect(0, LANES_BOT + 2, W, 1.6);
    }

    drawMarkers(ctx, cam) {
      const startM = Math.ceil(cam / 10) * 10;
      ctx.save();
      ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
      for (let w = startM; w <= Math.floor(cam + VIEW_M); w += 10) {
        if (w < 0 || w > 200) continue;
        const x = (w - cam) * PX_PER_M;
        // 横跨赛道的淡刻度线
        ctx.fillStyle = 'rgba(255,255,255,0.09)';
        ctx.fillRect(x - 0.75, LANES_TOP, 1.5, LANES_BOT - LANES_TOP);
        // 距离牌（贴近上栏杆下方）
        const major = w % 50 === 0;
        const label = w === 0 ? 'START' : (w === 200 ? 'FINISH' : w + 'm');
        const bw = major ? 52 : 36;
        rr(ctx, x + 5, LANES_TOP + 4, bw, 17, 4);
        ctx.fillStyle = major ? 'rgba(246,196,83,0.94)' : 'rgba(4,18,22,0.66)';
        ctx.fill();
        ctx.strokeStyle = major ? 'rgba(60,42,8,0.65)' : 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 1; ctx.stroke();
        ctx.fillStyle = major ? '#16222A' : '#EAF3F5';
        ctx.font = '800 ' + (major ? 10.5 : 10) + 'px "Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif';
        if (w !== 200) ctx.fillText(label, x + 5 + bw / 2, LANES_TOP + 13);
      }
      ctx.restore();
    }

    drawGantry(ctx, cam) {
      const fx = (RACE_LEN - cam) * PX_PER_M;
      if (fx < -160 || fx > 2080) return;
      // 顶部柔和金色光晕
      const halo = ctx.createRadialGradient(fx, 46, 6, fx, 46, 120);
      halo.addColorStop(0, 'rgba(255,220,130,0.22)'); halo.addColorStop(1, 'rgba(255,220,130,0)');
      ctx.fillStyle = halo; ctx.fillRect(fx - 120, 0, 240, 130);
      // 立柱
      for (const off of [-34, 34]) {
        const px = fx + off;
        const pg = ctx.createLinearGradient(px - 5, 0, px + 5, 0);
        pg.addColorStop(0, '#182f39'); pg.addColorStop(0.5, '#dfe8ec'); pg.addColorStop(1, '#5b7280');
        ctx.fillStyle = pg; ctx.fillRect(px - 4.5, 56, 9, 554);
        ctx.fillStyle = '#0c1a20'; ctx.fillRect(px - 6.5, 604, 13, 6);
        ctx.fillStyle = 'rgba(255,216,107,0.8)'; ctx.fillRect(px - 1.2, 66, 2.4, 534);
      }
      // 顶梁
      rr(ctx, fx - 80, 27, 160, 31, 6);
      const bg = ctx.createLinearGradient(fx, 27, fx, 58);
      bg.addColorStop(0, '#12303a'); bg.addColorStop(1, '#07161d');
      ctx.fillStyle = bg; ctx.fill();
      ctx.strokeStyle = '#E9BE5D'; ctx.lineWidth = 1.6; ctx.stroke();
      for (let r = 0; r < 2; r += 1) {
        for (let cI = 0; cI < 4; cI += 1) {
          ctx.fillStyle = (r + cI) % 2 === 0 ? '#F5F1E6' : '#16232B';
          ctx.fillRect(fx - 75 + cI * 7, 33 + r * 9, 7, 9);
          ctx.fillStyle = (r + cI) % 2 === 0 ? '#16232B' : '#F5F1E6';
          ctx.fillRect(fx + 47 + cI * 7, 33 + r * 9, 7, 9);
        }
      }
      ctx.fillStyle = '#FFE08A';
      ctx.font = '800 17px "Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('FINISH', fx, 42.5);
      // PHOTO FINISH 牌与摄影机
      rr(ctx, fx - 46, 62, 92, 17, 4);
      ctx.fillStyle = '#F2C555'; ctx.fill();
      ctx.strokeStyle = '#5A4315'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = '#132029';
      ctx.font = '800 9.5px "Bahnschrift", "Segoe UI", sans-serif';
      ctx.fillText('PHOTO FINISH', fx, 71);
      rr(ctx, fx + 50, 60, 17, 10, 2); ctx.fillStyle = '#dfe8ec'; ctx.fill();
      ctx.fillStyle = '#0e1c22'; ctx.fillRect(fx + 42, 62.5, 9, 5);
      // 终点格纹带
      if (this.checkerPattern) {
        ctx.fillStyle = this.checkerPattern;
        ctx.fillRect(fx - 8, LANES_TOP, 16, LANES_BOT - LANES_TOP);
      }
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillRect(fx - 9.5, LANES_TOP, 1.5, LANES_BOT - LANES_TOP);
      ctx.fillRect(fx + 8, LANES_TOP, 1.5, LANES_BOT - LANES_TOP);
    }

    drawGateFrames(ctx, cam, scene) {
      const x0 = (GATE_BACK_M - cam) * PX_PER_M, x1 = (GATE_FRONT_M - cam) * PX_PER_M;
      if (x1 < -80 || x0 > W + 40) return;
      const lanes = scene.lanes || [];
      for (let i = 0; i < 8; i += 1) {
        const top = LANES_TOP + i * LANE_H, bot = top + LANE_H;
        // 闸厢内部阴影
        ctx.fillStyle = 'rgba(4,14,16,0.46)';
        ctx.fillRect(x0, top + 3, x1 - x0, LANE_H - 5);
        ctx.fillStyle = 'rgba(210,190,130,0.16)';
        ctx.fillRect(x0, bot - 6, x1 - x0, 5);
        // 后柱与前柱
        ctx.fillStyle = '#7f929d'; ctx.fillRect(x0 - 3, top, 5, LANE_H);
        ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(x0 - 3, top, 1.5, LANE_H);
        const pg = ctx.createLinearGradient(x1 - 4, 0, x1 + 4, 0);
        pg.addColorStop(0, '#f0f4f6'); pg.addColorStop(0.55, '#b9c6ce'); pg.addColorStop(1, '#65767f');
        ctx.fillStyle = pg; ctx.fillRect(x1 - 3, top, 7, LANE_H);
        // 顶梁
        ctx.fillStyle = '#90a2ad'; ctx.fillRect(x0 - 3, top - 1, x1 - x0 + 7, 4.5);
        ctx.fillStyle = 'rgba(0,0,0,0.28)'; ctx.fillRect(x0 - 3, top + 3.5, x1 - x0 + 7, 1.2);
        // 号码牌（玩家颜色）
        const pl = lanes[i];
        const col = pl && pl.occupied ? pl.color : '#5f7b86';
        rr(ctx, x0 + 10, top - 8, 26, 15, 3.5);
        ctx.fillStyle = col; ctx.fill();
        ctx.strokeStyle = 'rgba(4,12,16,0.7)'; ctx.lineWidth = 1.2; ctx.stroke();
        ctx.fillStyle = '#0B1620';
        ctx.font = '800 10.5px "Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), x0 + 23, top - 0.2);
        // 顶部警示灯
        ctx.fillStyle = 'rgba(255,90,70,' + (this.gateOpen > 0.5 ? 0.35 : 0.9) + ')';
        ctx.beginPath(); ctx.arc(x1 - 8, top - 5, 3, 0, TAU); ctx.fill();
      }
      // 起点线（0m）
      const sx = (0 - cam) * PX_PER_M;
      if (sx > -10 && sx < W + 10) {
        ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.fillRect(sx - 1.5, LANES_TOP, 3, LANES_BOT - LANES_TOP);
      }
    }

    drawGateDoors(ctx, cam) {
      const x1 = (GATE_FRONT_M - cam) * PX_PER_M;
      if (x1 < -60 || x1 > W + 60 || this.gateOpen > 0.985) return;
      const open = this.gateOpen;
      const ease = open * open * (3 - 2 * open);
      for (let i = 0; i < 8; i += 1) {
        const top = LANES_TOP + i * LANE_H + 3, bot = top + LANE_H - 6;
        ctx.save();
        ctx.translate(x1 - 1, top);
        ctx.rotate(-ease * 1.2);
        const h = bot - top;
        // 闸门挡板（半透明栅格，关闭时能隐约看到马匹）
        rr(ctx, -1, 0, 8, h, 2);
        ctx.fillStyle = 'rgba(196,214,222,0.24)'; ctx.fill();
        ctx.strokeStyle = 'rgba(240,248,250,0.78)'; ctx.lineWidth = 1.6; ctx.stroke();
        ctx.fillStyle = 'rgba(240,248,250,0.55)';
        ctx.fillRect(-1, h * 0.3, 8, 1.6); ctx.fillRect(-1, h * 0.62, 8, 1.6);
        ctx.fillStyle = 'rgba(246,196,83,0.9)'; ctx.fillRect(-1, h - 7, 8, 3);
        ctx.restore();
      }
    }

    drawDust(ctx, cam) {
      if (!this.dust.length) return;
      for (const p of this.dust) {
        const a = clamp(p.life / p.maxLife, 0, 1);
        const sx = (p.x - cam) * PX_PER_M;
        if (sx < -30 || sx > W + 30) continue;
        const sy = groundY(p.lane) - p.y;
        ctx.globalAlpha = a * (p.grass ? 0.62 : 0.44);
        ctx.fillStyle = p.grass ? '#9cb96c' : '#D8CBA8';
        ctx.beginPath(); ctx.arc(sx, sy, p.r * (1.7 - a * 0.8), 0, TAU); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    drawSparks(ctx, cam) {
      if (!this.sparks.length) return;
      ctx.save();
      for (const p of this.sparks) {
        const a = clamp(p.life / 0.5, 0, 1);
        const sx = (p.wx - cam) * PX_PER_M + p.dx;
        ctx.globalAlpha = a;
        ctx.strokeStyle = p.color; ctx.lineWidth = p.size * 0.9; ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(sx - p.vx * 0.035, p.y - p.vy * 0.035); ctx.lineTo(sx, p.y); ctx.stroke();
        ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.arc(sx, p.y, p.size, 0, TAU); ctx.fill();
      }
      ctx.restore();
    }

    drawFinishFlash(ctx, cam) {
      if (this.finishFlash <= 0) return;
      const fx = (RACE_LEN - cam) * PX_PER_M;
      const a = this.finishFlash;
      ctx.save();
      const g = ctx.createLinearGradient(fx - 70, 0, fx + 70, 0);
      g.addColorStop(0, 'rgba(255,215,110,0)');
      g.addColorStop(0.5, 'rgba(255,238,176,' + (0.62 * a).toFixed(3) + ')');
      g.addColorStop(1, 'rgba(255,215,110,0)');
      ctx.fillStyle = g; ctx.fillRect(fx - 70, 18, 140, 594);
      ctx.globalAlpha = a; ctx.fillStyle = '#FFEDB0'; ctx.fillRect(fx - 1.5, 24, 3, 586);
      ctx.restore();
    }

    drawSpeedLines(ctx, sx, gy, lane, k, time) {
      ctx.save(); ctx.lineCap = 'round'; ctx.strokeStyle = '#FFFFFF';
      for (let j = 0; j < 5; j += 1) {
        const a = pseudo(lane * 13.7 + j * 4.1 + 1.7);
        const b = pseudo(lane * 7.3 + j * 9.9 + 4.2);
        const ph = fract(time * (1.5 + a * 1.6) + b);
        const len = (14 + 38 * k) * (0.6 + 0.5 * b);
        const lx = sx - 30 - ph * (72 + 62 * k) - a * 26;
        const ly = gy - 8 - b * 44;
        ctx.globalAlpha = (1 - ph) * (0.14 + 0.30 * k) * (0.6 + 0.4 * a);
        ctx.lineWidth = 1.2 + 1.1 * b;
        ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + len, ly); ctx.stroke();
      }
      ctx.restore();
    }

    drawHorses(ctx, cam, scene) {
      const phase = scene.phase;
      const lanes = scene.lanes || [];
      const time = this.time;
      const tension = phase === 'countdown' ? clamp(scene.countdownTension || 0, 0, 1) : 0;
      for (let i = 0; i < 8; i += 1) {
        const pl = lanes[i];
        if (!pl || !pl.occupied) continue;
        const sim = this.lanes[i];
        const wx = sim.vDist + sim.runoff - (1 - sim.exit) * GATE_HORSE_M;
        const sx = (wx - cam) * PX_PER_M;
        if (sx < -120 || sx > 2048) continue;
        const gy = groundY(i);
        let mode;
        if (phase === 'racing' || phase === 'finished') {
          if (sim.finished || sim.armRaise > 0.35) mode = 'celebrate';
          else if (phase === 'finished' && sim.k < 0.07) mode = 'tired';
          else if (!sim.connected && sim.k < 0.07) mode = 'tired';
          else mode = 'race';
        } else mode = 'gate';
        // 地面投影
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.beginPath(); ctx.ellipse(sx - 2, gy + 2, 31, 5.4, 0, 0, TAU); ctx.fill();
        ctx.restore();
        // 速度线（在马的后面）
        if (sim.k > 0.3 && (phase === 'racing' || phase === 'finished')) {
          this.drawSpeedLines(ctx, sx, gy, i, clamp(sim.k, 0, 1), time);
        }
        window.ScreenHorse.drawHorse(ctx, {
          x: sx, y: gy, scale: HORSE_SCALE, color: pl.color, lane: i, time: time, seed: i + 0.5,
          phase: sim.phase, k: sim.k, mode: mode, tension: tension, armRaise: sim.armRaise,
          alpha: sim.connected ? 1 : 0.55,
        });
        // 冲线后的小型名次标签（冲线庆祝阶段）
        if (sim.finished && sim.armRaise > 0.5 && phase === 'racing') {
          ctx.save();
          ctx.globalAlpha = clamp(sim.armRaise, 0, 1) * 0.92;
          const tag = '#' + (sim.rank || '');
          const tw = 34;
          rr(ctx, sx - tw / 2, gy - 74, tw, 18, 6);
          ctx.fillStyle = sim.rank === 1 ? '#F6C453' : 'rgba(8,22,28,0.82)';
          ctx.fill();
          ctx.strokeStyle = sim.rank === 1 ? '#FFF2C2' : 'rgba(255,255,255,0.4)'; ctx.lineWidth = 1.2; ctx.stroke();
          ctx.fillStyle = sim.rank === 1 ? '#132029' : '#F2F6F7';
          ctx.font = '800 12px "Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif';
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(tag, sx, gy - 64.6);
          ctx.restore();
        }
      }
    }

    render(scene) {
      const dt = clamp(Number(scene.dt) || 0, 0, 0.05);
      this.time = Number(scene.time) || 0;
      this.update(dt, scene);
      const ctx = this.ctx, cam = this.camLeft;
      ctx.setTransform(this.q, 0, 0, this.q, 0, 0);
      ctx.clearRect(0, 0, W, H);
      this.drawBackground(ctx, cam);
      this.drawAdBoards(ctx, cam);
      this.drawRailAndTurf(ctx, cam);
      this.drawMarkers(ctx, cam);
      this.drawGantry(ctx, cam);
      this.drawGateFrames(ctx, cam, scene);
      this.drawDust(ctx, cam);
      this.drawHorses(ctx, cam, scene);
      this.drawGateDoors(ctx, cam);
      this.drawSparks(ctx, cam);
      this.drawFinishFlash(ctx, cam);
    }
  }

  // ---------- 彩带（结果页 / 冲线庆祝，覆盖整个舞台） ----------
  class Confetti {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.q = 0;
      this.W = 1920; this.H = 1080;
      this.particles = [];
      this.rainAcc = 0;
      this.active = false;
      this.colors = ['#FFD84D', '#FF6A3D', '#2ED9FF', '#8BFF5A', '#B38CFF', '#FF7EC8', '#FFA53D', '#5B8CFF', '#FFFFFF'];
      this.resize(1);
    }
    resize(q) {
      const nq = clamp(Number(q) || 1, 0.6, 1.6);
      if (this.q === nq && this.canvas.width) return;
      this.q = nq;
      this.canvas.width = Math.round(1920 * nq);
      this.canvas.height = Math.round(1080 * nq);
    }
    burst(x, y, count, angle, power, life, colors) {
      const cols = colors && colors.length ? colors : this.colors;
      for (let i = 0; i < count; i += 1) {
        const a = angle + (Math.random() - 0.5) * 0.85;
        const sp = power * (0.45 + Math.random() * 0.85);
        const lf = life * (0.7 + Math.random() * 0.6);
        this.particles.push({
          x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
          w: 7 + Math.random() * 8, h: 4 + Math.random() * 4,
          color: cols[(Math.random() * cols.length) | 0],
          rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 9,
          flip: Math.random() * TAU, vf: 5 + Math.random() * 7,
          life: lf, maxLife: lf, grav: 260 + Math.random() * 160,
          shape: Math.random() < 0.22 ? 'circle' : 'rect', drag: 0.55,
        });
      }
      this.active = true;
    }
    clear() {
      this.particles.length = 0;
      this.active = false;
      this.rainAcc = 0;
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    update(dt, time, raining) {
      if (raining) {
        this.rainAcc += dt;
        while (this.rainAcc > 0.045) {
          this.rainAcc -= 0.045;
          const lf = 2.6 + Math.random() * 1.4;
          this.particles.push({
            x: Math.random() * 1920, y: -20, vx: (Math.random() - 0.5) * 70, vy: 105 + Math.random() * 150,
            w: 6 + Math.random() * 8, h: 4 + Math.random() * 4,
            color: this.colors[(Math.random() * this.colors.length) | 0],
            rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 8,
            flip: Math.random() * TAU, vf: 4 + Math.random() * 7,
            life: lf, maxLife: lf, grav: 90 + Math.random() * 60,
            shape: Math.random() < 0.2 ? 'circle' : 'rect', drag: 0.25,
          });
        }
        this.active = true;
      } else {
        this.rainAcc = 0;
      }
      if (!this.active) return;
      const ctx = this.ctx;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.setTransform(this.q, 0, 0, this.q, 0, 0);
      let alive = 0;
      for (let i = 0; i < this.particles.length; i += 1) {
        const p = this.particles[i];
        p.life -= dt;
        if (p.life <= 0) continue;
        p.vy += p.grav * dt;
        p.vx += Math.sin(time * 3 + p.flip) * 26 * dt;
        p.vx *= 1 - p.drag * dt; p.vy *= 1 - 0.22 * dt;
        p.x += p.vx * dt; p.y += p.vy * dt;
        p.rot += p.vr * dt; p.flip += p.vf * dt;
        if (p.y > 1120 || p.x < -70 || p.x > 1990) { p.life = 0; continue; }
        alive += 1;
        ctx.save();
        ctx.globalAlpha = clamp(p.life / 0.6, 0, 1);
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot + Math.sin(p.flip) * 0.6);
        ctx.fillStyle = p.color;
        if (p.shape === 'circle') {
          ctx.beginPath(); ctx.arc(0, 0, p.w * 0.42, 0, TAU); ctx.fill();
        } else {
          const sy = Math.cos(p.flip);
          ctx.scale(1, Math.abs(sy) < 0.15 ? 0.15 : sy);
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        }
        ctx.restore();
      }
      if (alive === 0) {
        this.particles.length = 0;
        this.active = false;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      } else if (this.particles.length > alive + 60) {
        this.particles = this.particles.filter((p) => p.life > 0);
      }
    }
  }

  function renderHorseAvatar(canvas, opts) {
    if (window.ScreenHorse) window.ScreenHorse.renderAvatar(canvas, opts);
  }

  window.ScreenTrack = {
    TrackRenderer, Confetti, renderHorseAvatar,
    WORLD: { W, H, PX_PER_M, VIEW_M, MIN_CAM, MAX_CAM, LANES_TOP, LANE_H, LANES_BOT, SKY_H, RACE_LEN, groundY },
  };
})();
