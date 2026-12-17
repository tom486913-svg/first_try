/* Shake Rush 大屏端 · 赛道舞台 Canvas 渲染器（8 泳道 / 自绘选手 / 尘土 / 冲线粒子 / 彩带） */
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const FALLBACK_COLOR = "#FF6A3D";

  // ---------- 颜色工具 ----------
  function normalizeHex(hex) {
    return typeof hex === "string" && /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : FALLBACK_COLOR;
  }
  function hexToRgb(hex) {
    const h = normalizeHex(hex).slice(1);
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
  }
  function toHex(r, g, b) {
    const c = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0");
    return "#" + c(r) + c(g) + c(b);
  }
  function mix(a, b, t) {
    const A = hexToRgb(a);
    const B = hexToRgb(b);
    return toHex(A.r + (B.r - A.r) * t, A.g + (B.g - A.g) * t, A.b + (B.b - A.b) * t);
  }
  function rgba(hex, a) {
    const c = hexToRgb(hex);
    return "rgba(" + c.r + ", " + c.g + ", " + c.b + ", " + a + ")";
  }
  const pad2 = (n) => String(n).padStart(2, "0");

  // ---------- 几何小工具 ----------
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
  function rot(dx, dy, a) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return { x: dx * c - dy * s, y: dx * s + dy * c };
  }
  function add(p, d) { return { x: p.x + d.x, y: p.y + d.y }; }
  function limb(ctx, a, b, w, color, outline) {
    ctx.lineCap = "round";
    if (outline) {
      ctx.strokeStyle = outline; ctx.lineWidth = w + 2.4;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    ctx.strokeStyle = color; ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }

  // ---------- 选手配色与部件 ----------
  const SKIN = ["#FFD9BA", "#F5C29B", "#E3A77E", "#FFE0C7", "#D99A72", "#F7C69E", "#FFD2B0", "#C98A62"];
  const HAIR = ["#171B30", "#2B1B16", "#1D1E2A", "#3B2418", "#141726", "#2E1D18", "#20222E", "#231712"];
  const LEG_DARK = "#0B1228";

  function makePalette(color, lane) {
    const skin = SKIN[lane & 7];
    return {
      color,
      jerseyHi: mix(color, "#FFFFFF", 0.36),
      jerseyLo: mix(color, "#1B1030", 0.3),
      leggings: mix(LEG_DARK, color, 0.36),
      leggingsFar: mix(LEG_DARK, color, 0.18),
      sleeveFar: mix(color, "#10162E", 0.34),
      band: mix(color, "#FFFFFF", 0.2),
      skin,
      skinFar: mix(skin, "#5A3A2A", 0.26),
      hair: HAIR[lane & 7],
      shoe: "#F8FAFF",
      shoeFar: "#D9DFEF",
      shoeAccent: mix(color, "#1B1206", 0.12),
      outline: "rgba(4, 8, 20, 0.72)",
    };
  }

  function drawShoe(ctx, ankle, angle, pal, far) {
    ctx.save();
    ctx.translate(ankle.x, ankle.y);
    ctx.rotate(angle);
    ctx.fillStyle = pal.outline; rr(ctx, -5, -3.6, 17.5, 9.2, 4.4); ctx.fill();
    ctx.fillStyle = far ? pal.shoeFar : pal.shoe; rr(ctx, -4, -2.6, 15, 7.2, 3.4); ctx.fill();
    ctx.fillStyle = pal.shoeAccent; rr(ctx, 5.2, -1.2, 4.6, 3.4, 1.5); ctx.fill();
    ctx.restore();
  }

  /** 两段式腿：aT 为大腿相对竖直向下的前摆角，bend 为屈膝角 */
  function drawLeg(ctx, hip, aT, bend, pal, opts) {
    const L1 = 21;
    const L2 = 21;
    const knee = add(hip, rot(0, L1, aT));
    const aS = aT - bend;
    const ankle = add(knee, rot(0, L2, aS));
    const col = opts.col;
    limb(ctx, hip, knee, 11.4, col, pal.outline);
    limb(ctx, knee, ankle, 8.6, col, pal.outline);
    // 袜子与跑鞋
    limb(ctx, add(ankle, rot(0, -7, aS)), ankle, 8.8, opts.far ? "#D6DDEE" : "#F8FAFF", pal.outline);
    drawShoe(ctx, ankle, aS * 0.35 + 0.15, pal, opts.far);
    return ankle;
  }

  function drawArmTo(ctx, shoulder, elbow, hand, pal, opts) {
    const far = !!opts.far;
    limb(ctx, shoulder, elbow, 8.8, opts.sleeve, pal.outline);
    limb(ctx, elbow, hand, 7.2, far ? pal.skinFar : pal.skin, pal.outline);
    const w1 = { x: elbow.x + (hand.x - elbow.x) * 0.66, y: elbow.y + (hand.y - elbow.y) * 0.66 };
    const w2 = { x: elbow.x + (hand.x - elbow.x) * 0.88, y: elbow.y + (hand.y - elbow.y) * 0.88 };
    limb(ctx, w1, w2, 8.0, far ? mix(pal.band, "#0B1024", 0.3) : pal.band, pal.outline);
    ctx.fillStyle = pal.outline; ctx.beginPath(); ctx.arc(hand.x + 0.5, hand.y + 0.4, 4.9, 0, TAU); ctx.fill();
    ctx.fillStyle = far ? pal.skinFar : pal.skin; ctx.beginPath(); ctx.arc(hand.x, hand.y, 4.2, 0, TAU); ctx.fill();
  }

  /** 摆臂：aU 上臂前摆角，bend 屈肘角 */
  function drawArm(ctx, shoulder, aU, bend, pal, opts) {
    const elbow = add(shoulder, rot(0, 14, aU));
    const hand = add(elbow, rot(0, 13.2, aU + bend));
    drawArmTo(ctx, shoulder, elbow, hand, pal, opts);
  }

  function drawTorso(ctx, hip, lean, pal, bib) {
    ctx.save();
    ctx.translate(hip.x, hip.y);
    ctx.rotate(lean);
    // 髋部 / 短裤
    ctx.fillStyle = pal.outline; rr(ctx, -10.4, -4.8, 20.8, 15, 6); ctx.fill();
    ctx.fillStyle = pal.leggings; rr(ctx, -9.2, -3.8, 18.4, 13, 5); ctx.fill();
    // 球衣
    const g = ctx.createLinearGradient(-11, -31, 10, 2);
    g.addColorStop(0, pal.jerseyHi);
    g.addColorStop(0.42, pal.color);
    g.addColorStop(1, pal.jerseyLo);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-9.4, 0.6);
    ctx.quadraticCurveTo(-11.6, -12, -11.2, -23);
    ctx.quadraticCurveTo(-10.8, -30.8, -2.4, -31.2);
    ctx.lineTo(5.2, -31.2);
    ctx.quadraticCurveTo(11.2, -30.4, 11.2, -22.4);
    ctx.quadraticCurveTo(11.6, -11, 9.6, 0.6);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(4, 8, 20, 0.55)"; ctx.lineWidth = 2; ctx.stroke();
    // 侧边亮条
    ctx.strokeStyle = "rgba(255, 255, 255, 0.62)"; ctx.lineWidth = 1.7; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(-7.4, -2.4); ctx.quadraticCurveTo(-9.3, -14, -8.8, -25.8); ctx.stroke();
    // 号码布
    ctx.fillStyle = "#F8FAFF"; rr(ctx, 0.2, -23.4, 11.4, 10, 2.4); ctx.fill();
    ctx.fillStyle = "#10162B";
    ctx.font = "800 7.6px Bahnschrift, Arial, sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(String(bib), 5.9, -18.2);
    // 腰带
    ctx.fillStyle = "rgba(255, 255, 255, 0.32)"; rr(ctx, -9, -3.6, 18, 2.6, 1.3); ctx.fill();
    ctx.restore();
  }

  function drawNeck(ctx, shoulder, head, lean, pal) {
    const a = { x: shoulder.x + Math.sin(lean) * 1.2, y: shoulder.y - 2 };
    const b = { x: head.x - 1.4, y: head.y + 7.5 };
    limb(ctx, a, b, 8.4, pal.skin, pal.outline);
  }

  function drawHead(ctx, center, pal, o) {
    const x = center.x;
    const y = center.y;
    const t = o.t;
    const seed = o.seed || 0;
    const wave1 = Math.sin(t * o.windRate + seed) * o.windAmp;
    const wave2 = Math.sin(t * o.windRate + 1.25 + seed) * o.windAmp;
    // 头带飘带（向后飘）
    const tails = [
      { x1: x - 6.5, y1: y - 6.2, cx: x - 15.5, cy: y - 8 + wave1 * 0.5, x2: x - 22.5, y2: y - 5 + wave1 },
      { x1: x - 7.0, y1: y - 3.2, cx: x - 15.0, cy: y - 2.5 + wave2 * 0.6, x2: x - 21.0, y2: y + 1.5 + wave2 },
    ];
    ctx.lineCap = "round";
    for (let i = 0; i < tails.length; i += 1) {
      const tl = tails[i];
      ctx.strokeStyle = pal.outline; ctx.lineWidth = 5;
      ctx.beginPath(); ctx.moveTo(tl.x1, tl.y1); ctx.quadraticCurveTo(tl.cx, tl.cy, tl.x2, tl.y2); ctx.stroke();
    }
    for (let i = 0; i < tails.length; i += 1) {
      const tl = tails[i];
      ctx.strokeStyle = pal.band; ctx.lineWidth = 2.8;
      ctx.beginPath(); ctx.moveTo(tl.x1, tl.y1); ctx.quadraticCurveTo(tl.cx, tl.cy, tl.x2, tl.y2); ctx.stroke();
    }
    // 后脑头发
    ctx.fillStyle = pal.outline; ctx.beginPath(); ctx.arc(x - 1.2, y - 1.6, 13.0, 0, TAU); ctx.fill();
    ctx.fillStyle = pal.hair; ctx.beginPath(); ctx.arc(x - 1.2, y - 2.0, 11.9, 0, TAU); ctx.fill();
    // 脸
    ctx.fillStyle = pal.outline; ctx.beginPath(); ctx.arc(x + 3.0, y + 2.5, 11.5, 0, TAU); ctx.fill();
    ctx.fillStyle = pal.skin; ctx.beginPath(); ctx.arc(x + 2.9, y + 2.1, 10.4, 0, TAU); ctx.fill();
    // 耳朵
    ctx.fillStyle = pal.skin; ctx.strokeStyle = "rgba(4, 8, 20, 0.45)"; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(x - 0.8, y + 3.6, 3.3, 0, TAU); ctx.fill(); ctx.stroke();
    // 头带
    ctx.save();
    ctx.translate(x + 1.2, y - 3.6);
    ctx.rotate(-0.14);
    ctx.fillStyle = pal.outline; rr(ctx, -11.8, -3.6, 24.0, 7.2, 3.2); ctx.fill();
    ctx.fillStyle = pal.band; rr(ctx, -10.8, -2.7, 22.0, 5.4, 2.7); ctx.fill();
    ctx.fillStyle = "rgba(255, 255, 255, 0.55)"; rr(ctx, -10.2, -0.7, 20.8, 1.6, 0.8); ctx.fill();
    ctx.restore();
    // 表情
    const mood = o.mood || "normal";
    ctx.strokeStyle = "#1A2036"; ctx.fillStyle = "#1A2036"; ctx.lineCap = "round";
    if (mood === "happy") {
      ctx.lineWidth = 1.8; ctx.beginPath(); ctx.arc(x + 7.4, y + 1.8, 2.5, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
    } else {
      ctx.beginPath(); ctx.ellipse(x + 7.2, y + 1.4, 1.5, 2.0, 0, 0, TAU); ctx.fill();
      ctx.lineWidth = 1.6; ctx.beginPath(); ctx.moveTo(x + 4.6, y - 1.9); ctx.lineTo(x + 9.7, y - 1.0); ctx.stroke();
    }
    if (mood === "happy" || mood === "open") {
      ctx.fillStyle = "#3A1420"; ctx.beginPath(); ctx.ellipse(x + 6.6, y + 6.6, 3.0, 2.4, 0.1, 0, TAU); ctx.fill();
      ctx.fillStyle = "#FF8A8A"; ctx.beginPath(); ctx.ellipse(x + 6.6, y + 7.4, 1.9, 1.2, 0.1, 0, TAU); ctx.fill();
    } else {
      ctx.strokeStyle = "#1A2036"; ctx.lineWidth = 1.7; ctx.beginPath(); ctx.arc(x + 6.2, y + 5.4, 2.8, 0.25, Math.PI - 0.55); ctx.stroke();
    }
    ctx.fillStyle = "rgba(255, 120, 110, 0.25)"; ctx.beginPath(); ctx.ellipse(x + 4.0, y + 5.4, 2.4, 1.6, 0, 0, TAU); ctx.fill();
  }

  // ---------- 姿态 ----------
  function drawIdlePose(ctx, o, pal, t) {
    const breathe = Math.sin(t * 2.1) * 0.9;
    const sway = Math.sin(t * 1.3) * 0.5;
    const hip = { x: 0, y: -41.2 + breathe };
    const lean = 0.035 + Math.sin(t * 1.05) * 0.018;
    const shoulder = add(hip, rot(0, -27, lean));
    const head = add(shoulder, rot(2.0, -12.2, lean - 0.03));
    const bib = ((o.lane | 0) & 7) + 1;
    drawArm(ctx, add(shoulder, rot(2, -1.5, lean)), 0.08 + sway * 0.03, 0.3 + sway * 0.05, pal, { far: true, sleeve: pal.sleeveFar });
    drawLeg(ctx, hip, -0.11 - sway * 0.015, 0.12, pal, { far: true, col: pal.leggingsFar });
    drawLeg(ctx, hip, 0.08 + sway * 0.015, 0.1, pal, { far: false, col: pal.leggings });
    drawTorso(ctx, hip, lean, pal, bib);
    drawArm(ctx, add(shoulder, rot(-2, 1.2, lean)), 0.14 - sway * 0.03, 0.32 + sway * 0.04, pal, { far: false, sleeve: pal.color });
    drawNeck(ctx, shoulder, head, lean, pal);
    drawHead(ctx, head, pal, { t, windRate: 2.6, windAmp: 1.6, seed: o.seed, mood: "normal" });
  }

  function drawReadyPose(ctx, o, pal, t) {
    const pulse = Math.sin(t * 9.5) * 0.8;
    const hip = { x: -2 + Math.sin(t * 1.5) * 1.0, y: -34.5 + pulse * 0.7 };
    const lean = 0.5 + pulse * 0.012;
    const shoulder = add(hip, rot(0, -27, lean));
    const head = add(shoulder, rot(3.4, -11.8, lean - 0.2));
    const bib = ((o.lane | 0) & 7) + 1;
    drawArm(ctx, add(shoulder, rot(2, -1.5, lean)), -0.6, 0.45, pal, { far: true, sleeve: pal.sleeveFar });
    drawLeg(ctx, hip, -0.3, 0.545, pal, { far: true, col: pal.leggingsFar });
    drawLeg(ctx, hip, 0.85, 1.036, pal, { far: false, col: pal.leggings });
    drawTorso(ctx, hip, lean, pal, bib);
    drawArm(ctx, add(shoulder, rot(-2, 1.2, lean)), 0.55 + pulse * 0.03, 1.15, pal, { far: false, sleeve: pal.color });
    drawNeck(ctx, shoulder, head, lean, pal);
    drawHead(ctx, head, pal, { t, windRate: 3.4, windAmp: 1.5, seed: o.seed, mood: "open" });
  }

  function drawRunPose(ctx, o, pal, t) {
    const spd = clamp(o.speedNorm || 0, 0, 1);
    const phase = o.stride || 0;
    const swing = 0.76 + 0.14 * spd;
    const bounce = -Math.abs(Math.sin(phase)) * (2.2 + 1.2 * spd);
    const hip = { x: 0, y: -40.4 + bounce };
    const lean = 0.2 + 0.09 * spd + 0.025 * Math.sin(phase * 2);
    const shoulder = add(hip, rot(0, -27, lean));
    const head = add(shoulder, rot(2.2, -12.0, lean * 0.88));
    const armSwing = 0.9 + 0.12 * spd;
    const bib = ((o.lane | 0) & 7) + 1;
    const legThetaFar = phase + Math.PI;
    const legThetaNear = phase;
    const drawRunLeg = (theta, far) => {
      const aT = swing * Math.sin(theta);
      const bend = 0.18 + 1.32 * Math.max(0, Math.sin(theta + 0.55));
      drawLeg(ctx, hip, aT, bend, pal, { far, col: far ? pal.leggingsFar : pal.leggings });
    };
    // 远侧手臂（与近侧腿同相）
    drawArm(ctx, add(shoulder, rot(2, -1.4, lean)), -0.12 + armSwing * Math.sin(phase), 1.4 + 0.2 * Math.sin(phase + 0.8), pal, { far: true, sleeve: pal.sleeveFar });
    drawRunLeg(legThetaFar, true);
    drawRunLeg(legThetaNear, false);
    drawTorso(ctx, hip, lean, pal, bib);
    // 近侧手臂（与远侧腿同相）
    const nearArmTheta = phase + Math.PI;
    drawArm(ctx, add(shoulder, rot(-2, 1.2, lean)), -0.12 + armSwing * Math.sin(nearArmTheta), 1.42 + 0.2 * Math.sin(nearArmTheta + 0.8), pal, { far: false, sleeve: pal.color });
    drawNeck(ctx, shoulder, head, lean, pal);
    drawHead(ctx, head, pal, { t, windRate: 9 + spd * 7, windAmp: 1.3 + spd * 1.8, seed: o.seed, mood: spd > 0.55 ? "open" : "normal" });
  }

  function drawCelebratePose(ctx, o, pal, t) {
    const seed = o.seed || 0;
    const phase = t * 5.0 + seed;
    const hop = Math.abs(Math.sin(phase));
    const lift = hop * 5.0;
    const hip = { x: 0, y: -41.2 - lift };
    const lean = -0.03 + 0.055 * Math.sin(t * 2.5 + seed);
    const shoulder = add(hip, rot(0, -27, lean));
    const head = add(shoulder, rot(2.0, -12.2, lean - 0.02));
    const air = 0.1 + hop * 0.5;
    const wave = Math.sin(phase) * 0.22;
    const bib = ((o.lane | 0) & 7) + 1;
    // 远侧手臂高举
    const sFar = add(shoulder, rot(2, -1.5, lean));
    const eFar = add(sFar, rot(0, -14, -0.42 - wave));
    const hFar = add(eFar, rot(0, -13.2, -0.72 - wave * 1.4));
    drawArmTo(ctx, sFar, eFar, hFar, pal, { far: true, sleeve: pal.sleeveFar });
    drawLeg(ctx, hip, -0.2, 0.12 + air, pal, { far: true, col: pal.leggingsFar });
    drawLeg(ctx, hip, 0.17, 0.1 + air * 0.85, pal, { far: false, col: pal.leggings });
    drawTorso(ctx, hip, lean, pal, bib);
    // 近侧手臂高举
    const sNear = add(shoulder, rot(-2, 1.2, lean));
    const eNear = add(sNear, rot(0, -14, 0.5 + wave * 0.5));
    const hNear = add(eNear, rot(0, -13.2, 0.22 + wave * 1.3));
    drawArmTo(ctx, sNear, eNear, hNear, pal, { far: false, sleeve: pal.color });
    drawNeck(ctx, shoulder, head, lean, pal);
    drawHead(ctx, head, pal, { t, windRate: 5.5, windAmp: 2.0, seed, mood: "happy" });
  }

  function drawRunner(ctx, o) {
    const color = normalizeHex(o.color);
    const lane = (o.lane | 0) & 7;
    const pal = makePalette(color, lane);
    const t = (o.time || 0) + (o.seed || 0) * 0.37;
    if (o.mode === "run") drawRunPose(ctx, o, pal, t);
    else if (o.mode === "ready") drawReadyPose(ctx, o, pal, t);
    else if (o.mode === "celebrate") drawCelebratePose(ctx, o, pal, t);
    else drawIdlePose(ctx, o, pal, t);
  }

  // ---------- 几何：与 CSS 舞台 1864×640 赛场匹配 ----------
  function computeGeometry(W, H) {
    const TOP = 30;
    const BOTTOM = 14;
    const AREA = H - TOP - BOTTOM;
    const LANE_H = AREA / 8;
    return { W, H, TOP, BOTTOM, AREA, LANE_H, START_X: 372, FINISH_X: 1800 };
  }

  // ---------- 尘土粒子 ----------
  function spawnDust(a, x, y, spd, color) {
    const life = 0.3 + Math.random() * 0.3;
    a.dust.push({
      x, y: y - Math.random() * 3,
      vx: -(16 + spd * 70 + Math.random() * 26),
      vy: -(6 + Math.random() * 26) * (0.4 + spd),
      life, maxLife: life,
      size: 1.8 + Math.random() * 3.2,
      color: Math.random() < 0.32 ? rgba(color, 0.85) : "rgba(205, 220, 255, 0.72)",
    });
  }

  function updateDust(ctx, a, dt) {
    const arr = a.dust;
    for (let k = arr.length - 1; k >= 0; k -= 1) {
      const p = arr[k];
      p.life -= dt;
      if (p.life <= 0) { arr.splice(k, 1); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 12 * dt; p.vx *= (1 - 1.5 * dt); p.size += dt * 4.5;
      const alpha = (p.life / p.maxLife) * 0.5;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, TAU); ctx.fill();
      ctx.restore();
    }
  }

  // ---------- 赛道渲染器 ----------
  class TrackRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.q = 1;
      this.W = 1864;
      this.H = 640;
      this.G = computeGeometry(this.W, this.H);
      this.staticCanvas = null;
      this.anim = [];
      for (let i = 0; i < 8; i += 1) {
        this.anim.push({ stride: i * 1.37, dust: [], dustAcc: 0, flash: 0 });
      }
      this.bursts = [];
      this.rings = [];
      this.resize();
    }

    /** 由主程序按 devicePixelRatio × 舞台缩放计算清晰度系数 */
    setQuality(q) {
      const next = clamp(q, 0.8, 2.25);
      if (Math.abs(next - this.q) < 0.03) return;
      this.q = next;
      this.resize();
    }

    resize() {
      const W = this.canvas.clientWidth || 1864;
      const H = this.canvas.clientHeight || 640;
      if (W !== this.W || H !== this.H) {
        this.W = W;
        this.H = H;
        this.G = computeGeometry(W, H);
        this.resetEffects();
      }
      this.canvas.width = Math.max(1, Math.round(W * this.q));
      this.canvas.height = Math.max(1, Math.round(H * this.q));
      this.buildStatic();
    }

    resetEffects() {
      this.bursts.length = 0;
      this.rings.length = 0;
      for (let i = 0; i < 8; i += 1) {
        this.anim[i].dust.length = 0;
        this.anim[i].flash = 0;
        this.anim[i].dustAcc = 0;
      }
    }

    /** 静态背景层：底色、泳道、里程碑、起终点，一次绘制后每帧贴图 */
    buildStatic() {
      const W = this.W;
      const H = this.H;
      const q = this.q;
      const G = this.G;
      const TOP = G.TOP;
      const LANE_H = G.LANE_H;
      const AREA = G.AREA;
      const START_X = G.START_X;
      const FINISH_X = G.FINISH_X;
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(W * q));
      c.height = Math.max(1, Math.round(H * q));
      const g = c.getContext("2d");
      g.setTransform(q, 0, 0, q, 0, 0);

      const bg = g.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, "#0A1230");
      bg.addColorStop(0.45, "#080E22");
      bg.addColorStop(1, "#0B1531");
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);

      const halo = g.createRadialGradient(W * 0.58, -140, 20, W * 0.58, -140, W * 0.62);
      halo.addColorStop(0, "rgba(96, 136, 255, 0.24)");
      halo.addColorStop(0.5, "rgba(70, 100, 255, 0.07)");
      halo.addColorStop(1, "rgba(70, 100, 255, 0)");
      g.fillStyle = halo;
      g.fillRect(0, 0, W, H);

      // 左侧信息区压暗（与 DOM 信息卡衔接）
      const leftFade = g.createLinearGradient(0, 0, 430, 0);
      leftFade.addColorStop(0, "rgba(5, 8, 18, 0.78)");
      leftFade.addColorStop(0.62, "rgba(5, 8, 18, 0.3)");
      leftFade.addColorStop(1, "rgba(5, 8, 18, 0)");
      g.fillStyle = leftFade;
      g.fillRect(0, TOP - 14, 430, AREA + 28);

      // 泳道底纹与分隔线
      for (let i = 0; i < 8; i += 1) {
        const top = TOP + i * LANE_H;
        if (i % 2 === 1) {
          g.fillStyle = "rgba(255, 255, 255, 0.022)";
          g.fillRect(0, top, W, LANE_H);
        }
        const laneBg = g.createLinearGradient(0, top, 0, top + LANE_H);
        laneBg.addColorStop(0, "rgba(4, 7, 18, 0.42)");
        laneBg.addColorStop(0.35, "rgba(8, 13, 30, 0)");
        laneBg.addColorStop(1, "rgba(10, 16, 38, 0.26)");
        g.fillStyle = laneBg;
        g.fillRect(0, top, W, LANE_H);
        const y = top + LANE_H;
        if (i < 7) {
          const sep = g.createLinearGradient(300, 0, W, 0);
          sep.addColorStop(0, "rgba(140, 165, 255, 0)");
          sep.addColorStop(0.14, "rgba(140, 165, 255, 0.17)");
          sep.addColorStop(0.8, "rgba(140, 165, 255, 0.12)");
          sep.addColorStop(1, "rgba(255, 228, 92, 0.22)");
          g.fillStyle = sep;
          g.fillRect(300, y - 0.75, W - 300, 1.5);
        }
      }
      const topLine = g.createLinearGradient(300, 0, W, 0);
      topLine.addColorStop(0, "rgba(140, 165, 255, 0)");
      topLine.addColorStop(0.15, "rgba(140, 165, 255, 0.24)");
      topLine.addColorStop(1, "rgba(255, 228, 92, 0.24)");
      g.fillStyle = topLine;
      g.fillRect(300, TOP - 1, W - 300, 2);

      // 里程碑刻度：每 10 米（以 80 米赛道为基准）
      g.textBaseline = "middle";
      g.textAlign = "center";
      g.font = "700 13px Bahnschrift, \"Microsoft YaHei\", sans-serif";
      for (let m = 10; m < 80; m += 10) {
        const x = START_X + (FINISH_X - START_X) * (m / 80);
        g.strokeStyle = "rgba(190, 210, 255, 0.075)";
        g.lineWidth = 1.5;
        g.setLineDash([5, 9]);
        g.beginPath(); g.moveTo(x, TOP + 2); g.lineTo(x, TOP + AREA); g.stroke();
        g.setLineDash([]);
        g.fillStyle = "rgba(196, 212, 255, 0.5)";
        g.fillText(m + "m", x, TOP - 12);
      }

      // 起点线
      g.save();
      g.strokeStyle = "rgba(255, 255, 255, 0.6)";
      g.lineWidth = 2.5;
      g.shadowColor = "rgba(150, 190, 255, 0.85)";
      g.shadowBlur = 12;
      g.beginPath(); g.moveTo(START_X, TOP + 2); g.lineTo(START_X, TOP + AREA - 2); g.stroke();
      g.restore();
      for (let i = 0; i < 8; i += 1) {
        const gy = TOP + i * LANE_H + LANE_H - 10;
        g.fillStyle = "rgba(255, 255, 255, 0.09)";
        rr(g, START_X - 22, gy + 5, 44, 4, 2); g.fill();
      }

      // 起终点文字
      g.textBaseline = "middle";
      g.textAlign = "left";
      g.font = "800 15px \"Microsoft YaHei\", Bahnschrift, sans-serif";
      g.fillStyle = "rgba(224, 234, 255, 0.86)";
      g.fillText("起点", START_X - 8, TOP - 12);
      g.font = "700 12px Bahnschrift, sans-serif";
      g.fillStyle = "rgba(170, 190, 235, 0.55)";
      g.fillText("START", START_X + 30, TOP - 11);
      g.textAlign = "right";
      g.font = "800 15px \"Microsoft YaHei\", Bahnschrift, sans-serif";
      g.fillStyle = "rgba(255, 238, 170, 0.94)";
      g.fillText("终点", W - 16, TOP - 12);
      g.font = "700 12px Bahnschrift, sans-serif";
      g.fillStyle = "rgba(255, 228, 150, 0.62)";
      g.fillText("FINISH", W - 54, TOP - 11);

      // 终点格纹门
      const stripW = 20;
      const cellW = stripW / 2;
      const cellH = LANE_H / 10;
      g.save();
      g.beginPath(); g.rect(FINISH_X - stripW / 2, TOP, stripW, AREA); g.clip();
      g.fillStyle = "#070C1B";
      g.fillRect(FINISH_X - stripW / 2, TOP, stripW, AREA);
      const rows = Math.ceil(AREA / cellH);
      for (let r = 0; r < rows; r += 1) {
        for (let k = 0; k < 2; k += 1) {
          if ((r + k) % 2 === 0) {
            g.fillStyle = "rgba(244, 247, 255, 0.92)";
            g.fillRect(FINISH_X - stripW / 2 + k * cellW, TOP + r * cellH, cellW, cellH + 0.6);
          }
        }
      }
      g.restore();
      g.save();
      g.shadowColor = "rgba(255, 220, 90, 0.95)";
      g.shadowBlur = 22;
      g.fillStyle = "#FFE45C";
      g.fillRect(FINISH_X - stripW / 2 - 4, TOP, 3, AREA);
      g.fillRect(FINISH_X + stripW / 2 + 1, TOP, 3, AREA);
      g.restore();
      const finishGlow = g.createLinearGradient(FINISH_X + 10, 0, W, 0);
      finishGlow.addColorStop(0, "rgba(255, 220, 90, 0.17)");
      finishGlow.addColorStop(1, "rgba(255, 220, 90, 0)");
      g.fillStyle = finishGlow;
      g.fillRect(FINISH_X + 10, TOP, W - FINISH_X - 10, AREA);

      // 底部渐隐
      const btm = g.createLinearGradient(0, TOP + AREA, 0, H);
      btm.addColorStop(0, "rgba(4, 7, 18, 0)");
      btm.addColorStop(1, "rgba(4, 7, 18, 0.6)");
      g.fillStyle = btm;
      g.fillRect(0, TOP + AREA, W, H - TOP - AREA);

      this.staticCanvas = c;
    }

    /** 冲线反馈：粒子爆发、扩散光环与泳道闪光 */
    triggerFinish(lane, color) {
      if (lane < 0 || lane > 7) return;
      const G = this.G;
      const col = normalizeHex(color);
      const top = G.TOP + lane * G.LANE_H;
      const groundY = top + G.LANE_H - 10;
      const cx = G.FINISH_X;
      const cy = groundY - 30;
      this.anim[lane].flash = 1;
      const palette = ["#FFFFFF", "#FFE45C", col, "#2ED9FF", "#FF7EC8"];
      for (let i = 0; i < 58; i += 1) {
        const ang = Math.random() * TAU;
        const power = 50 + Math.random() * 260;
        const life = 0.55 + Math.random() * 0.65;
        this.bursts.push({
          x: cx + (Math.random() - 0.5) * 18,
          y: cy + (Math.random() - 0.5) * 22,
          vx: Math.cos(ang) * power + 36,
          vy: Math.sin(ang) * power - 110,
          life, maxLife: life,
          size: 2.4 + Math.random() * 4.4,
          color: palette[(Math.random() * palette.length) | 0],
          shape: Math.random() < 0.55 ? "rect" : "circle",
          rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 14, grav: 540,
        });
      }
      this.rings.push({ x: cx, y: cy + 8, life: 0.5, maxLife: 0.5, r0: 10, r1: 100, color: "#FFE45C" });
      this.rings.push({ x: cx, y: cy + 8, life: 0.42, maxLife: 0.42, r0: 6, r1: 68, color: col });
    }

    drawBursts(ctx, dt) {
      for (let i = this.bursts.length - 1; i >= 0; i -= 1) {
        const p = this.bursts[i];
        p.life -= dt;
        if (p.life <= 0) { this.bursts.splice(i, 1); continue; }
        p.vy += p.grav * dt;
        p.vx *= 1 - 1.2 * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
        ctx.save();
        ctx.globalAlpha = clamp(p.life / p.maxLife, 0, 1);
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        if (p.shape === "rect") {
          ctx.fillRect(-p.size, -p.size * 0.45, p.size * 2, p.size * 0.9);
        } else {
          ctx.beginPath(); ctx.arc(0, 0, p.size * 0.85, 0, TAU); ctx.fill();
        }
        ctx.restore();
      }
      for (let i = this.rings.length - 1; i >= 0; i -= 1) {
        const r = this.rings[i];
        r.life -= dt;
        if (r.life <= 0) { this.rings.splice(i, 1); continue; }
        const k = 1 - r.life / r.maxLife;
        const radius = r.r0 + (r.r1 - r.r0) * (1 - (1 - k) * (1 - k));
        ctx.save();
        ctx.globalAlpha = clamp(r.life / r.maxLife, 0, 1);
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 2 + 5 * (r.life / r.maxLife);
        ctx.beginPath(); ctx.arc(r.x, r.y, radius, 0, TAU); ctx.stroke();
        ctx.restore();
      }
    }

    /** 每帧调用的主渲染：scene = { phase, time, dt, lanes, raceDistanceM } */
    render(scene) {
      const ctx = this.ctx;
      const G = this.G;
      const W = this.W;
      const TOP = G.TOP;
      const LANE_H = G.LANE_H;
      const START_X = G.START_X;
      const FINISH_X = G.FINISH_X;
      const phase = scene.phase;
      const time = scene.time;
      const dt = clamp(scene.dt || 0, 0, 0.05);
      const raceDist = scene.raceDistanceM || 80;
      // 背景
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(this.staticCanvas, 0, 0);
      ctx.setTransform(this.q, 0, 0, this.q, 0, 0);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const runnerScale = clamp(LANE_H * 0.00855, 0.42, 0.66);

      // 1) 泳道状态：空道流光虚线 / 占用道染色与冲线闪光
      for (let i = 0; i < 8; i += 1) {
        const L = scene.lanes[i];
        if (!L) continue;
        const top = TOP + i * LANE_H;
        const cy = top + LANE_H * 0.5;
        const color = normalizeHex(L.color);
        const a = this.anim[i];
        if (a.flash > 0) {
          a.flash = Math.max(0, a.flash - dt * 1.9);
          const fl = a.flash;
          const fg = ctx.createLinearGradient(START_X - 120, 0, FINISH_X + 30, 0);
          fg.addColorStop(0, rgba(color, 0));
          fg.addColorStop(0.25, rgba(color, 0.3 * fl));
          fg.addColorStop(0.8, "rgba(255, 255, 255, " + (0.24 * fl).toFixed(3) + ")");
          fg.addColorStop(1, rgba(color, 0.22 * fl));
          ctx.fillStyle = fg;
          ctx.fillRect(START_X - 120, top + 1, W - START_X + 100, LANE_H - 2);
        }
        if (!L.occupied) {
          ctx.save();
          // 流动虚线跑道
          ctx.strokeStyle = rgba(color, 0.3);
          ctx.lineWidth = 2;
          ctx.setLineDash([12, 14]);
          ctx.lineDashOffset = -time * 26;
          ctx.beginPath(); ctx.moveTo(START_X - 8, cy + 24); ctx.lineTo(FINISH_X - 34, cy + 24); ctx.stroke();
          ctx.setLineDash([]);
          // 方向箭头
          ctx.strokeStyle = rgba(color, 0.24);
          ctx.lineWidth = 2;
          for (let k = 0; k < 4; k += 1) {
            const ax = START_X + 330 + k * 330;
            if (ax > FINISH_X - 70) break;
            ctx.beginPath(); ctx.moveTo(ax - 7, cy + 13); ctx.lineTo(ax + 2, cy + 21); ctx.lineTo(ax - 7, cy + 29); ctx.stroke();
          }
          // 空位水印
          ctx.textBaseline = "middle";
          ctx.textAlign = "left";
          ctx.font = "800 21px \"Microsoft YaHei\", sans-serif";
          ctx.fillStyle = rgba(color, 0.42);
          ctx.fillText("空位 " + pad2(i + 1), START_X + 16, cy - 9);
          ctx.font = "700 11px Bahnschrift, sans-serif";
          ctx.fillStyle = "rgba(170, 188, 235, 0.32)";
          ctx.fillText("EMPTY LANE · SCAN TO JOIN", START_X + 112, cy - 8);
          ctx.restore();
          continue;
        }
        // 占用道：颜色洗染 + 底部霓虹光带
        const wash = ctx.createLinearGradient(START_X - 120, 0, FINISH_X + 24, 0);
        wash.addColorStop(0, rgba(color, 0));
        wash.addColorStop(0.12, rgba(color, 0.11));
        wash.addColorStop(0.6, rgba(color, 0.05));
        wash.addColorStop(1, rgba(color, 0.09));
        ctx.fillStyle = wash;
        ctx.fillRect(START_X - 120, top + 1, FINISH_X + 24 - (START_X - 120), LANE_H - 2);
        const lineG = ctx.createLinearGradient(START_X - 120, 0, FINISH_X + 26, 0);
        lineG.addColorStop(0, rgba(color, 0));
        lineG.addColorStop(0.12, rgba(color, 0.82));
        lineG.addColorStop(0.86, rgba(color, 0.56));
        lineG.addColorStop(1, rgba(color, 0.18));
        ctx.save();
        ctx.shadowColor = rgba(color, 0.85);
        ctx.shadowBlur = 10;
        ctx.fillStyle = lineG;
        ctx.fillRect(START_X - 120, top + LANE_H - 3, FINISH_X + 26 - (START_X - 120), 2.6);
        ctx.restore();
      }

      // 2) 选手：尘土、速度线、投影、角色
      for (let i = 0; i < 8; i += 1) {
        const L = scene.lanes[i];
        if (!L) continue;
        const a = this.anim[i];
        updateDust(ctx, a, dt);
        if (!L.occupied) continue;
        const top = TOP + i * LANE_H;
        const groundY = top + LANE_H - 10;
        const x = START_X + (FINISH_X - START_X) * clamp(L.vDist / raceDist, 0, 1);
        const color = normalizeHex(L.color);
        const spd = clamp(L.vSpeed || 0, 0, 1);
        const offline = L.connected === false;
        let mode;
        if (phase === "lobby") mode = "idle";
        else if (phase === "countdown") mode = "ready";
        else if (L.finished || phase === "finished") mode = "celebrate";
        else mode = "run";
        if (mode === "run") {
          if (!offline) {
            const cadence = 1.7 + 2.55 * spd;
            a.stride += dt * cadence * TAU;
            a.dustAcc += dt * (6 + 44 * spd);
            while (a.dustAcc >= 1) {
              a.dustAcc -= 1;
              if (a.dust.length < 34) spawnDust(a, x - 12 + (Math.random() - 0.5) * 8, groundY - 1, spd, color);
            }
          }
        } else {
          a.dustAcc = 0;
        }
        // 速度线
        if (mode === "run" && !offline && spd > 0.16) {
          ctx.save();
          const n = 3 + Math.round(spd * 3);
          for (let k = 0; k < n; k += 1) {
            const ly = groundY - 15 - k * 10 - (k % 2) * 3;
            const len = 26 + spd * 48 + Math.sin(time * 22 + i * 1.7 + k * 2.1) * 8;
            const off = 18 + (k % 2) * 8 + Math.sin(time * 17 + k) * 4;
            ctx.strokeStyle = rgba(color, 0.1 + spd * 0.36);
            ctx.lineWidth = 2.2 - (k % 2) * 0.6;
            ctx.beginPath(); ctx.moveTo(x - off - len, ly); ctx.lineTo(x - off, ly); ctx.stroke();
          }
          ctx.restore();
        }
        // 投影
        ctx.save();
        const shW = 22 + spd * 6;
        const sh = ctx.createRadialGradient(x, groundY + 3, 1, x, groundY + 3, shW);
        sh.addColorStop(0, "rgba(0, 0, 0, 0.55)");
        sh.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = sh;
        ctx.beginPath(); ctx.ellipse(x, groundY + 3, shW, 7, 0, 0, TAU); ctx.fill();
        ctx.restore();
        // 选手本体
        ctx.save();
        ctx.translate(x, groundY);
        ctx.scale(runnerScale, runnerScale);
        if (offline) ctx.globalAlpha = 0.5;
        drawRunner(ctx, {
          color, lane: i, mode, time, seed: i * 0.9,
          stride: a.stride, speedNorm: spd,
        });
        ctx.restore();
      }

      // 3) 冲线粒子与光环
      this.drawBursts(ctx, dt);
    }
  }

  // ---------- 领奖台头像：复用同一套选手绘制 ----------
  function renderRunnerAvatar(canvas, opts) {
    const size = opts.size || 256;
    const q = opts.quality || 1;
    const bw = Math.max(1, Math.round(size * q));
    if (canvas.width !== bw || canvas.height !== bw) {
      canvas.width = bw;
      canvas.height = bw;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(q, 0, 0, q, 0, 0);
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    const s = (size - 34) / 108;
    ctx.translate(size * 0.5, size - 20);
    ctx.scale(s, s);
    drawRunner(ctx, { color: opts.color, lane: opts.lane, mode: "celebrate", time: opts.time || 0, seed: opts.seed || 0, speedNorm: 0 });
    ctx.restore();
  }

  // ---------- 全屏彩带 ----------
  class Confetti {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.W = 1920;
      this.H = 1080;
      this.q = 1;
      this.particles = [];
      this.active = false;
      this.rainAcc = 0;
      this.colors = ["#FFE45C", "#FF6A3D", "#2ED9FF", "#B38CFF", "#FF7EC8", "#8BFF5A", "#FFFFFF"];
      this.resize(1);
    }

    resize(q) {
      const next = clamp(q, 0.8, 1.5);
      if (Math.abs(next - this.q) < 0.03) return;
      this.q = next;
      this.canvas.width = Math.round(this.W * this.q);
      this.canvas.height = Math.round(this.H * this.q);
    }

    clear() {
      this.particles.length = 0;
      this.rainAcc = 0;
      this.active = false;
      const ctx = this.ctx;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }

    burst(x, y, count, angle, spread, power, extraColors) {
      const colors = extraColors && extraColors.length ? this.colors.concat(extraColors) : this.colors;
      for (let i = 0; i < count; i += 1) {
        const a = angle + (Math.random() - 0.5) * spread;
        const p = power * (0.35 + Math.random() * 0.65);
        const life = 2.4 + Math.random() * 2.4;
        this.particles.push({
          x, y, vx: Math.cos(a) * p, vy: Math.sin(a) * p,
          w: 7 + Math.random() * 8, h: 4 + Math.random() * 5,
          color: colors[(Math.random() * colors.length) | 0],
          rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 12,
          flip: Math.random() * TAU, vf: 5 + Math.random() * 9,
          life, maxLife: life,
          grav: 420 + Math.random() * 160,
          shape: Math.random() < 0.18 ? "circle" : "rect",
          drag: Math.random() < 0.3 ? 0.9 : 1.6,
        });
      }
      this.active = true;
    }

    /** raining=true 时持续飘落少量彩带；无粒子且不飘落时自动清屏休眠 */
    update(dt, time, raining) {
      if (!this.active) return;
      const ctx = this.ctx;
      if (raining) {
        this.rainAcc += dt * 14;
        while (this.rainAcc >= 1) {
          this.rainAcc -= 1;
          if (this.particles.length < 240) {
            const life = 4.2 + Math.random() * 1.6;
            this.particles.push({
              x: Math.random() * this.W, y: -20,
              vx: (Math.random() - 0.5) * 60, vy: 110 + Math.random() * 160,
              w: 6 + Math.random() * 8, h: 4 + Math.random() * 4,
              color: this.colors[(Math.random() * this.colors.length) | 0],
              rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 8,
              flip: Math.random() * TAU, vf: 4 + Math.random() * 7,
              life, maxLife: life,
              grav: 90 + Math.random() * 60,
              shape: Math.random() < 0.2 ? "circle" : "rect",
              drag: 0.25,
            });
          }
        }
      } else {
        this.rainAcc = 0;
      }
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
        p.vx *= 1 - p.drag * dt;
        p.vy *= 1 - 0.22 * dt;
        p.x += p.vx * dt; p.y += p.vy * dt;
        p.rot += p.vr * dt; p.flip += p.vf * dt;
        if (p.y > this.H + 40 || p.x < -60 || p.x > this.W + 60) { p.life = 0; continue; }
        alive += 1;
        ctx.save();
        ctx.globalAlpha = clamp(p.life / 0.6, 0, 1);
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot + Math.sin(p.flip) * 0.6);
        ctx.fillStyle = p.color;
        if (p.shape === "circle") {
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
      } else if (this.particles.length > alive + 40) {
        this.particles = this.particles.filter((p) => p.life > 0);
      }
    }
  }

  window.ScreenTrack = { TrackRenderer, Confetti, renderRunnerAvatar, computeGeometry };
})();
