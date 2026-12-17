/* Shake Rush 大屏端 · 赛马与骑手程序化绘制（v0.1.1 赛马主题）
 * 侧视、面朝右；设计坐标：地面 y=0，向上为负；约 1 设计单位 = 0.62px（赛道单条高 62px）。
 * 由 screen-track.js 每帧调用：每匹马给定 phase（步态相位 0..1）、k（速度强度 0..1）、mode 等。
 * 全部图形用 Canvas 路径自绘，不依赖任何外部图片 / 字体 / 网络资源。
 */
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const fract = (v) => v - Math.floor(v);
  const easeInOut = (t) => { const c = clamp(t, 0, 1); return c < 0.5 ? 2 * c * c : 1 - Math.pow(-2 * c + 2, 2) / 2; };
  const pseudo = (n) => fract(Math.sin(n * 127.1 + 311.7) * 43758.5453);

  // ---------- 颜色工具 ----------
  function normHex(hex) { return typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : '#FF6A3D'; }
  function hexToRgb(hex) {
    const h = normHex(hex).slice(1);
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
  }
  function mix(a, b, t) {
    const A = hexToRgb(a); const B = hexToRgb(b);
    const c = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
    return '#' + c(A.r + (B.r - A.r) * t) + c(A.g + (B.g - A.g) * t) + c(A.b + (B.b - A.b) * t);
  }
  function rgba(hex, a) {
    const c = hexToRgb(hex);
    return 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + a + ')';
  }

  const OL = 'rgba(6,12,12,0.62)';

  // ---------- 8 匹赛马毛色（按赛道 1..8 区分：枣红/深棕/黑/灰白/栗/帕洛米诺/青灰/骝毛） ----------
  // socks 顺序：[后远, 后近, 前远, 前近]；blaze: 'strip' | 'star' | 'none'
  const COATS = [
    { base: '#9A4C24', light: '#C36C3A', dark: '#6C3417', belly: '#7C3C1D', points: '#8A4420', mane: '#EBC98F', maneDark: '#C69A5F', muzzle: '#3C2419', socks: [1, 0, 0, 1], blaze: 'strip' },
    { base: '#6C3B22', light: '#92572F', dark: '#45230F', belly: '#552B15', points: '#1D1411', mane: '#1D1512', maneDark: '#0E0908', muzzle: '#2B1912', socks: [0, 1, 0, 0], blaze: 'star' },
    { base: '#33343F', light: '#55576A', dark: '#1B1C24', belly: '#26272F', points: '#14141A', mane: '#18181F', maneDark: '#08080C', muzzle: '#16161C', socks: [0, 1, 0, 1], blaze: 'none' },
    { base: '#B4BCC8', light: '#DEE3EA', dark: '#8992A1', belly: '#98A1B0', points: '#6B7382', mane: '#F2F4F7', maneDark: '#C4CAD4', muzzle: '#4B505C', socks: [1, 1, 0, 0], blaze: 'strip' },
    { base: '#7C3E2B', light: '#A4583F', dark: '#572719', belly: '#693221', points: '#693221', mane: '#3B1F17', maneDark: '#24110C', muzzle: '#2E1812', socks: [1, 0, 1, 0], blaze: 'strip' },
    { base: '#CFA05C', light: '#EDC787', dark: '#A87A3C', belly: '#BC8D4B', points: '#C29455', mane: '#F8EAC6', maneDark: '#D8BE8D', muzzle: '#6C5239', socks: [1, 0, 1, 0], blaze: 'strip' },
    { base: '#7B8596', light: '#9DA8B9', dark: '#596274', belly: '#6A7384', points: '#3E4657', mane: '#2B313F', maneDark: '#171B25', muzzle: '#343B49', socks: [0, 1, 0, 1], blaze: 'star' },
    { base: '#8B4C26', light: '#B06838', dark: '#603016', belly: '#743B1C', points: '#211714', mane: '#1C1411', maneDark: '#0F0A09', muzzle: '#2B1912', socks: [0, 0, 1, 1], blaze: 'strip' },
  ];

  // 骑手服图案（按赛道）：pat 图案 / ink 图案色 / sleeve 袖子色（main=玩家色, white, dark）
  const SILK = [
    { pat: 'sash', ink: '#F7F3E8', sleeve: 'white' },
    { pat: 'hoops', ink: '#0E2233', sleeve: 'main' },
    { pat: 'stripes', ink: '#15212B', sleeve: 'dark' },
    { pat: 'chevron', ink: '#11241A', sleeve: 'main' },
    { pat: 'solid', ink: '#FFFFFF', sleeve: 'white' },
    { pat: 'hoops', ink: '#FBF5F8', sleeve: 'main' },
    { pat: 'sash', ink: '#13202C', sleeve: 'dark' },
    { pat: 'stripes', ink: '#F4F2EA', sleeve: 'main' },
  ];
  const SKINS = ['#F2C9A4', '#D9A277', '#F6D3B4', '#C98F63', '#E8B78E', '#F4CDAA', '#B97F56', '#DFA87C'];

  // ---------- 步态参数（随速度强度 k 变化） ----------
  function gaitParams(k) {
    const kk = clamp(k, 0, 1);
    return {
      duty: lerp(0.40, 0.30, kk),      // 支撑相占比（越小腾空期越长）
      reachH: lerp(6.5, 16.5, kk),     // 后腿前后摆幅
      reachF: lerp(6.0, 15.5, kk),     // 前腿前后摆幅
      liftH: lerp(4.5, 14.5, kk),      // 后腿抬蹄高度
      liftF: lerp(5.5, 17.0, kk),      // 前腿抬蹄高度
      bob: lerp(0.7, 2.4, kk),         // 躯干上下起伏
      pitch: lerp(0.018, 0.085, kk),   // 躯干俯仰
      freq: lerp(1.85, 3.45, kk),      // 建议步频（步/秒），由调用方推进 phase
    };
  }

  // ---------- 基础绘制工具 ----------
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
  function dot(ctx, x, y, r, fill, outline, ow) {
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (outline) { ctx.strokeStyle = outline; ctx.lineWidth = ow || 1.2; ctx.stroke(); }
  }
  function seg(ctx, x1, y1, x2, y2, w, color, outline, ow) {
    ctx.lineCap = 'round';
    if (outline) {
      ctx.strokeStyle = outline; ctx.lineWidth = w + (ow || 2.2);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    }
    ctx.strokeStyle = color; ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  }
  // 两段式关节求解：返回关节点 (kx,ky) 与末端 (ex,ey)；dir=+1 关节向后（飞节），-1 向前（前膝/肘）
  function solveJoint(ax, ay, fx, fy, L1, L2, dir) {
    let dx = fx - ax, dy = fy - ay;
    let d = Math.hypot(dx, dy);
    const maxD = L1 + L2 - 0.3, minD = Math.abs(L1 - L2) + 1.4;
    if (d > maxD) { const s = maxD / d; dx *= s; dy *= s; d = maxD; }
    else if (d < minD) { const s = minD / Math.max(d, 0.001); dx *= s; dy *= s; d = minD; }
    const base = Math.atan2(dy, dx);
    const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
    const off = Math.acos(cosA);
    const a1 = base + dir * off;
    return { kx: ax + Math.cos(a1) * L1, ky: ay + Math.sin(a1) * L1, ex: ax + dx, ey: ay + dy };
  }

  // ---------- 头部（在头部局部坐标中：x 朝鼻端，y 朝下；原点在枕部 poll） ----------
  function drawHead(ctx, px, py, headA, coat, o) {
    const farCoat = mix(coat.base, '#08110F', 0.34);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(headA);
    // 远侧耳朵
    ctx.fillStyle = mix(coat.dark, '#06100E', 0.25);
    ctx.beginPath(); ctx.moveTo(-3.0, -2.6); ctx.lineTo(-3.8, -8.4); ctx.lineTo(0.4, -4.0); ctx.closePath(); ctx.fill();
    // 头部主体
    ctx.beginPath();
    ctx.moveTo(-3.2, -3.4);
    ctx.bezierCurveTo(3.2, -5.0, 9.6, -2.8, 15.4, 1.4);
    ctx.quadraticCurveTo(17.6, 3.0, 16.4, 5.0);
    ctx.quadraticCurveTo(14.8, 7.0, 11.6, 6.6);
    ctx.bezierCurveTo(6.2, 7.0, 1.0, 5.6, -3.4, 2.6);
    ctx.closePath();
    const hg = ctx.createLinearGradient(0, -5, 2, 8);
    hg.addColorStop(0, coat.light); hg.addColorStop(0.55, coat.base); hg.addColorStop(1, coat.dark);
    ctx.fillStyle = hg; ctx.fill();
    ctx.strokeStyle = OL; ctx.lineWidth = 1.3; ctx.stroke();
    // 口鼻
    ctx.fillStyle = coat.muzzle;
    ctx.beginPath(); ctx.ellipse(13.6, 4.6, 3.4, 2.9, 0.25, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.beginPath(); ctx.ellipse(14.6, 3.2, 1.05, 0.8, 0.3, 0, TAU); ctx.fill();
    // 面部白斑
    if (coat.blaze === 'strip') {
      ctx.fillStyle = 'rgba(246,244,236,0.92)';
      ctx.beginPath();
      ctx.moveTo(1.6, -3.3); ctx.quadraticCurveTo(6.4, -2.8, 11.4, 0.6);
      ctx.quadraticCurveTo(13.6, 2.2, 14.6, 4.0); ctx.quadraticCurveTo(12.8, 4.6, 11.6, 3.2);
      ctx.quadraticCurveTo(7.4, 0.4, 1.4, -1.2); ctx.closePath(); ctx.fill();
    } else if (coat.blaze === 'star') {
      ctx.fillStyle = 'rgba(246,244,236,0.92)';
      ctx.beginPath(); ctx.moveTo(3.2, -3.2); ctx.lineTo(5.4, -1.4); ctx.lineTo(3.4, 0.2); ctx.lineTo(1.2, -1.5); ctx.closePath(); ctx.fill();
    }
    // 眼睛
    dot(ctx, 5.6, -1.0, 1.35, '#120D0B', null);
    dot(ctx, 5.95, -1.45, 0.45, 'rgba(255,255,255,0.85)', null);
    // 近侧耳朵
    ctx.beginPath(); ctx.moveTo(-2.4, -2.6); ctx.quadraticCurveTo(-2.6, -7.8, -1.2, -9.4); ctx.quadraticCurveTo(1.6, -7.2, 1.8, -3.6); ctx.closePath();
    ctx.fillStyle = coat.base; ctx.fill(); ctx.strokeStyle = OL; ctx.lineWidth = 1.1; ctx.stroke();
    ctx.fillStyle = 'rgba(46,22,18,0.75)';
    ctx.beginPath(); ctx.moveTo(-1.5, -3.6); ctx.quadraticCurveTo(-1.6, -6.6, -0.9, -7.8); ctx.quadraticCurveTo(0.4, -6.2, 0.6, -4.0); ctx.closePath(); ctx.fill();
    // 笼头（鼻革/颊革/额革）与衔铁
    ctx.strokeStyle = '#1B1410'; ctx.lineWidth = 1.25; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(10.2, -1.2); ctx.lineTo(11.0, 6.2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-1.8, -2.6); ctx.quadraticCurveTo(3.6, -0.2, 5.2, 5.4); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(1.6, -3.6); ctx.lineTo(6.4, -2.2); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 0.8;
    ctx.beginPath(); ctx.moveTo(10.4, -1.0); ctx.lineTo(11.0, 5.8); ctx.stroke();
    dot(ctx, 12.2, 5.9, 1.4, '#D9B45C', '#3B2A12', 0.7);
    ctx.restore();
    void px; void py; void farCoat; void o;
  }

  // ---------- 腿 ----------
  function drawLeg(ctx, lj, coat, far) {
    const shades = far ? 0.34 : 0;
    const base = far ? mix(coat.base, '#071310', shades) : coat.base;
    const light = far ? mix(coat.light, '#071310', shades) : coat.light;
    const point = far ? mix(coat.points, '#071310', 0.25) : coat.points;
    const sockCol = far ? '#C9CDD2' : '#F1F1EC';
    const hind = lj.leg.hind;
    const widUp = (hind ? 7.4 : 6.8) * (far ? 0.92 : 1);
    const widLo = (hind ? 4.9 : 4.4) * (far ? 0.92 : 1);
    const s = lj.sol;
    const A = lj.leg.attach;
    // 上段（大腿/前臂）
    seg(ctx, A.x, A.y, s.kx, s.ky, widUp, base, OL, 2.0);
    seg(ctx, A.x - 0.4, A.y + 1.2, lerp(A.x, s.kx, 0.72), lerp(A.y, s.ky, 0.72), widUp * 0.40, light, null);
    // 下段（小腿/管骨）；白袜覆盖靠近蹄部的一段
    const a2 = Math.atan2(lj.foot.y - 5.4 - s.ky, lj.foot.x - s.kx);
    const hasSock = coat.socks[lj.leg.idx] === 1;
    seg(ctx, s.kx, s.ky, s.ex, s.ey, widLo, point, OL, 1.9);
    if (hasSock) {
      const px1 = lerp(s.kx, s.ex, 0.30), py1 = lerp(s.ky, s.ey, 0.30);
      seg(ctx, px1, py1, s.ex, s.ey, widLo - 0.2, sockCol, OL, 1.7);
    }
    // 球节与蹄
    dot(ctx, s.ex, s.ey, 2.5, hasSock ? sockCol : point, OL, 1.2);
    const planted = lj.foot.stance && lj.foot.lift < 0.4;
    let hx, hy;
    if (planted) { hx = s.ex + 3.3; hy = -0.3; }
    else { hx = s.ex + Math.cos(a2 + 0.42) * 4.3; hy = s.ey + Math.sin(a2 + 0.42) * 4.3; }
    seg(ctx, s.ex, s.ey, hx, hy, 3.6, '#17130F', OL, 1.3);
    seg(ctx, lerp(s.ex, hx, 0.45), lerp(s.ey, hy, 0.45), hx, hy, 2.6, '#3A3029', null);
    // 后腿飞节小凸起 / 前腿膝部
    dot(ctx, s.kx, s.ky, widUp * 0.30, hind ? base : light, null);
  }

  // ---------- 尾巴（链式飘动，锥形多边形） ----------
  function drawTail(ctx, root, coat, moving, kk, g, t, seed, armRaise) {
    const N = 7, segLen = 6.1;
    let theta = moving
      ? Math.PI + 0.12 + 0.12 * Math.sin(TAU * g + 0.4) + 0.05 * Math.sin(t * 5.1 + seed)
      : Math.PI - lerp(0.90, 0.42, armRaise) + 0.15 * Math.sin(t * 1.35 + seed);
    const pts = [{ x: root.x, y: root.y }];
    let x = root.x, y = root.y;
    for (let i = 0; i < N; i += 1) {
      let bend;
      if (moving) {
        bend = (i === 0 ? -0.22 : -0.10) + (0.07 + 0.07 * kk) * Math.sin(t * TAU * (0.8 + 0.55 * kk) - i * 0.85 + seed * 2) + 0.07 * Math.sin(TAU * g - i * 0.38 + seed);
      } else {
        bend = (0.15 - i * 0.055) * (i === 0 ? 0.45 : 1) + 0.14 * Math.sin(t * 1.9 - i * 0.72 + seed * 3) - 0.09 * armRaise;
      }
      theta += bend;
      x += Math.cos(theta) * segLen;
      y += Math.sin(theta) * segLen * (moving ? 0.92 : 1);
      pts.push({ x, y });
    }
    const widths = [5.2, 6.0, 5.7, 4.9, 4.0, 3.0, 1.9, 0.9];
    const left = [], right = [];
    for (let i = 0; i <= N; i += 1) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(N, i + 1)];
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len, ny = dx / len;
      const hw = widths[i] / 2;
      left.push({ x: pts[i].x + nx * hw, y: pts[i].y + ny * hw });
      right.push({ x: pts[i].x - nx * hw, y: pts[i].y - ny * hw });
    }
    for (let i = 0; i < N; i += 1) {
      const w0 = widths[i] * (liftScale(moving, kk, i)), w1 = widths[i + 1] * liftScale(moving, kk, i + 1);
      void w0; void w1;
    }
    ctx.beginPath();
    ctx.moveTo(left[0].x, left[0].y);
    for (let i = 1; i <= N; i += 1) ctx.lineTo(left[i].x, left[i].y);
    for (let i = N; i >= 0; i -= 1) ctx.lineTo(right[i].x, right[i].y);
    ctx.closePath();
    ctx.fillStyle = coat.mane; ctx.fill();
    ctx.strokeStyle = OL; ctx.lineWidth = 1.3; ctx.stroke();
    // 发丝：两缕游离尾丝 + 内部高光/暗纹，让尾巴更像毛发而不是硬片
    for (let s = 0; s < 2; s += 1) {
      let th2 = theta - 0.05 + (s === 0 ? 0.16 : -0.12) + 0.06 * Math.sin(t * 2.3 + s * 2 + seed);
      let wx = root.x, wy = root.y;
      ctx.beginPath(); ctx.moveTo(wx, wy);
      for (let i = 0; i < N; i += 1) {
        th2 += (moving ? -0.06 : 0.12 - i * 0.03) + (moving ? 0.10 : 0.15) * Math.sin(t * (moving ? 7.5 + 3 * kk : 2.4) - i * 0.8 + s * 1.7 + seed);
        wx += Math.cos(th2) * segLen * (0.86 + 0.06 * s);
        wy += Math.sin(th2) * segLen * (0.86 + 0.06 * s);
        ctx.lineTo(wx, wy);
      }
      ctx.strokeStyle = s === 0 ? coat.maneDark : coat.mane; ctx.lineWidth = s === 0 ? 1.9 : 1.5; ctx.lineCap = 'round';
      ctx.stroke();
    }
    ctx.strokeStyle = coat.maneDark; ctx.lineWidth = 1.4; ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 1; i < N; i += 1) {
      if (i === 1) ctx.moveTo(pts[i].x, pts[i].y - 0.8); else ctx.lineTo(pts[i].x, pts[i].y - 0.8);
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.24)'; ctx.lineWidth = 1.0;
    ctx.beginPath(); ctx.moveTo(pts[1].x, pts[1].y + 1.3); ctx.lineTo(pts[3].x, pts[3].y + 1.1); ctx.stroke();
  }
  function liftScale() { return 1; }
  const o0 = null;

  // ---------- 腿与骑手关节 ----------
  function legPoints(hipX, hipY, moving) {
    const kneeX = hipX + lerp(6.5, 7.6, moving ? 1 : 0);
    const kneeY = hipY + lerp(5.2, 4.8, moving ? 1 : 0);
    const ankleX = hipX + lerp(3.8, 2.5, moving ? 1 : 0);
    const ankleY = hipY + lerp(14.8, 14.3, moving ? 1 : 0);
    return { kneeX, kneeY, ankleX, ankleY };
  }
  function drawJockeyLeg(ctx, hx, hy, moving, pantsCol, bootCol, far) {
    const p = legPoints(hx, hy, moving);
    seg(ctx, hx, hy + 0.6, p.kneeX, p.kneeY, 5.6, pantsCol, OL, 1.8);
    dot(ctx, p.kneeX, p.kneeY, 2.8, pantsCol, OL, 1.1);
    seg(ctx, p.kneeX, p.kneeY, p.ankleX, p.ankleY, 4.5, bootCol, OL, 1.6);
    seg(ctx, lerp(p.kneeX, p.ankleX, 0.04), lerp(p.kneeY, p.ankleY, 0.04), lerp(p.kneeX, p.ankleX, 0.26), lerp(p.kneeY, p.ankleY, 0.26), 5.0, '#262832', null);
    seg(ctx, p.ankleX, p.ankleY, p.ankleX + 4.2, p.ankleY + 1.3, 3.9, bootCol, OL, 1.5);
    if (!far) {
      ctx.strokeStyle = 'rgba(255,255,255,0.20)'; ctx.lineWidth = 1.0; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(lerp(p.kneeX, p.ankleX, 0.22) - 1.0, lerp(p.kneeY, p.ankleY, 0.22)); ctx.lineTo(lerp(p.kneeX, p.ankleX, 0.82) - 1.0, lerp(p.kneeY, p.ankleY, 0.82)); ctx.stroke();
    }
    return p;
  }
  function drawArm(ctx, sx, sy, hx, hy, sleeveCol, skinCol, cuffCol, far, a, b) {
    const s = solveJoint(sx, sy, hx, hy, a, b, 1);
    seg(ctx, sx, sy, s.kx, s.ky, 5.0, sleeveCol, OL, 1.8);
    seg(ctx, s.kx, s.ky, hx, hy, 4.0, sleeveCol, OL, 1.7);
    // 袖口
    seg(ctx, lerp(s.kx, hx, 0.80), lerp(s.ky, hy, 0.80), lerp(s.kx, hx, 0.97), lerp(s.ky, hy, 0.97), 4.3, cuffCol, null);
    // 手套
    dot(ctx, hx, hy, 2.55, far ? '#CFCCC2' : '#F3F0E6', OL, 1.1);
    return s;
  }
  function drawWhip(ctx, hx, hy, angle, len) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const tx = hx + c * len, ty = hy + s * len;
    // 握把
    seg(ctx, hx - c * 2.2, hy - s * 2.2, hx + c * 5.2, hy + s * 5.2, 2.3, '#2A1B12', OL, 1.2);
    // 鞭身
    seg(ctx, hx + c * 5, hy + s * 5, tx, ty, 1.55, '#F0DDB2', 'rgba(6,12,12,0.55)', 1.0);
    // 鞭梢皮瓣
    const nx = -s, ny = c;
    ctx.fillStyle = '#3A2416';
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.quadraticCurveTo(tx + c * 3.2 + nx * 3.4, ty + s * 3.2 + ny * 3.4, tx + c * 7.2 + nx * 1.8, ty + s * 7.2 + ny * 1.8);
    ctx.quadraticCurveTo(tx + c * 5.4 - nx * 1.6, ty + s * 5.4 - ny * 1.6, tx - nx * 2.8, ty - ny * 2.8);
    ctx.closePath(); ctx.fill();
  }

  // ---------- 骑手（躯干/头/手臂/鞭均在马体局部坐标中，随马起伏俯仰） ----------
  function drawJockey(ctx, J) {
    const color = J.color;
    const st = J.style;
    const main = color;
    const mainHi = mix(color, '#FFFFFF', 0.32);
    const mainLo = mix(color, '#08131C', 0.42);
    const sleeveNear = st.sleeve === 'white' ? '#F5F1E6' : st.sleeve === 'dark' ? '#172532' : main;
    const sleeveFar = st.sleeve === 'white' ? '#C9C5BA' : st.sleeve === 'dark' ? '#0D1721' : mainLo;
    const pants = '#F2F1EA', pantsFar = '#C7C6BE';
    const boot = '#15171F', bootFar = '#0B0C11';
    const skin = J.skin, skinFar = mix(skin, '#4A2C1C', 0.30);
    const px = J.hipX, py = J.hipY, lean = J.lean;
    const tdx = Math.sin(lean), tdy = -Math.cos(lean);
    const shX = px + tdx * 14.6, shY = py + tdy * 14.6;
    const cuff = '#F6F3EA';

    // 远侧手臂（在马颈另一侧）
    drawArm(ctx, shX - 1.8, shY + 0.4, J.hand.x - 2.6, J.hand.y + 1.0, sleeveFar, skinFar, '#B9B6AC', true, 6.0, 6.2);
    // 远侧腿
    drawJockeyLeg(ctx, px + 2.4, py + 0.4, J.moving, pantsFar, bootFar, true);

    // 躯干
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(lean);
    const tw = 10.8, th = 16.8;
    rr(ctx, -tw / 2, -th, tw, th + 1.4, 4.6);
    const tg = ctx.createLinearGradient(-tw / 2, 0, tw / 2, 0);
    tg.addColorStop(0, mainLo); tg.addColorStop(0.45, main); tg.addColorStop(1, mainHi);
    ctx.fillStyle = tg; ctx.fill();
    ctx.save();
    rr(ctx, -tw / 2, -th, tw, th + 1.4, 4.6); ctx.clip();
    ctx.fillStyle = st.ink;
    if (st.pat === 'sash') {
      ctx.save(); ctx.rotate(-0.62); ctx.fillRect(-14, -9.8, 28, 3.2); ctx.restore();
    } else if (st.pat === 'hoops') {
      ctx.fillRect(-8, -12.6, 16, 2.8); ctx.fillRect(-8, -6.8, 16, 2.8);
    } else if (st.pat === 'stripes') {
      ctx.fillRect(-3.9, -18, 2.3, 20); ctx.fillRect(1.5, -18, 2.3, 20);
    } else if (st.pat === 'chevron') {
      ctx.beginPath(); ctx.moveTo(-9, -12.4); ctx.lineTo(0, -8.6); ctx.lineTo(9, -12.4); ctx.lineTo(9, -9.4); ctx.lineTo(0, -5.6); ctx.lineTo(-9, -9.4); ctx.closePath(); ctx.fill();
    } else {
      ctx.fillRect(-9, -th, 18, 2.7);
    }
    ctx.restore();
    // 领口与拉链
    ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 1.2; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-3.4, -th + 0.9); ctx.lineTo(3.4, -th + 0.9); ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,0.22)'; ctx.lineWidth = 0.8;
    ctx.beginPath(); ctx.moveTo(0, -th + 2); ctx.lineTo(0, -1.2); ctx.stroke();
    rr(ctx, -tw / 2, -th, tw, th + 1.4, 4.6);
    ctx.strokeStyle = OL; ctx.lineWidth = 1.35; ctx.stroke();
    ctx.restore();

    // 近侧腿 + 马镫皮带 + 马镫
    const lp = legPoints(px, py, J.moving);
    ctx.strokeStyle = '#40281A'; ctx.lineWidth = 1.3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(5.8, -53.4); ctx.lineTo(lp.ankleX + 0.4, lp.ankleY + 0.4); ctx.stroke();
    drawJockeyLeg(ctx, px, py, J.moving, pants, boot, false);
    ctx.strokeStyle = '#D9B45C'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(lp.ankleX - 1.3, lp.ankleY - 1.0); ctx.lineTo(lp.ankleX - 1.1, lp.ankleY + 3.3); ctx.lineTo(lp.ankleX + 3.6, lp.ankleY + 3.7); ctx.stroke();

    // 头与头盔
    const headX = shX + tdx * 5.6 + 1.0, headY = shY + tdy * 5.6 - 0.5;
    seg(ctx, shX + tdx * 1.2, shY + tdy * 1.2, headX - 0.3, headY + 1.8, 4.6, skin, OL, 1.6);
    dot(ctx, headX, headY, 4.15, skin, OL, 1.3);
    dot(ctx, headX + 2.5, headY + 1.2, 2.0, skin, null);
    // 下巴带
    ctx.strokeStyle = '#1A1D24'; ctx.lineWidth = 1.0;
    ctx.beginPath(); ctx.moveTo(headX - 1.6, headY + 1.6); ctx.lineTo(headX + 0.6, headY + 4.8); ctx.stroke();
    ctx.save();
    ctx.translate(headX - 0.5, headY - 0.7);
    ctx.rotate(lean * 0.38 + 0.08);
    // 帽壳
    ctx.beginPath(); ctx.ellipse(0, -0.4, 6.0, 5.5, 0, 0, TAU);
    const hg = ctx.createLinearGradient(-5, -5, 3, 4);
    hg.addColorStop(0, mainHi); hg.addColorStop(0.55, main); hg.addColorStop(1, mainLo);
    ctx.fillStyle = hg; ctx.fill(); ctx.strokeStyle = OL; ctx.lineWidth = 1.3; ctx.stroke();
    // 帽条
    ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1.7; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-3.9, -3.7); ctx.quadraticCurveTo(0, -5.4, 3.6, -3.9); ctx.stroke();
    // 护目镜带与镜片
    ctx.strokeStyle = 'rgba(10,14,20,0.85)'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(-5.2, 1.1); ctx.lineTo(4.6, 1.1); ctx.stroke();
    dot(ctx, 4.3, 1.2, 2.0, '#9FD9E8', '#12202A', 1.0);
    dot(ctx, 3.7, 0.6, 0.6, 'rgba(255,255,255,0.8)', null);
    // 帽檐
    ctx.fillStyle = '#131A22';
    ctx.beginPath(); ctx.moveTo(2.2, 0.2); ctx.quadraticCurveTo(7.8, -0.2, 9.8, 2.1); ctx.quadraticCurveTo(6.6, 2.1, 3.4, 2.3); ctx.closePath(); ctx.fill();
    ctx.restore();

    // 鞭子 + 近侧手臂
    drawWhip(ctx, J.hand.x, J.hand.y, J.whipAngle, 19.5);
    drawArm(ctx, shX + 0.4, shY + 0.7, J.hand.x, J.hand.y, sleeveNear, skin, cuff, false, 6.1, 6.3);
  }

  // ---------- 完整赛马（主入口） ----------
  function drawHorse(ctx, o) {
    const lane = (((o.lane | 0) % 8) + 8) % 8;
    const coat = COATS[lane];
    const color = normHex(o.color || '#FF6A3D');
    const style = SILK[lane];
    const skin = SKINS[lane];
    const S = o.scale || 0.62;
    const t = o.time || 0;
    const seed = (o.seed != null ? o.seed : lane + 0.5) * 1.37;
    const mode = o.mode || 'race';
    const k = clamp(o.k == null ? 0 : o.k, 0, 1.2);
    const kk = clamp(k, 0, 1);
    const tension = clamp(o.tension || 0, 0, 1);
    const armRaise = clamp(o.armRaise || 0, 0, 1);
    const g = fract(o.phase || 0);
    const moving = (mode === 'race' || mode === 'celebrate') && kk > 0.035;
    const prance = (mode === 'podium' || mode === 'celebrate') && !moving && armRaise > 0.3;
    const tired = mode === 'tired';
    const p = gaitParams(kk);

    let bobY, pitch, neckA, headA, paw = 0, hop = 0;
    if (moving) {
      const c = Math.cos(2 * TAU * (g - 0.59));
      const c2 = Math.cos(2 * TAU * (g - 0.59) + 0.5);
      bobY = p.bob * c;
      pitch = p.pitch * c + 0.02 * kk;
      neckA = lerp(-0.94, -0.54, kk) + lerp(0.05, 0.075, kk) * c2 - armRaise * 0.22;
      headA = neckA + lerp(0.98, 0.80, kk) - 0.05 * c2 - armRaise * 0.10;
    } else {
      const br = Math.sin(t * 1.6 + seed);
      if (prance) hop = Math.pow(Math.max(0, Math.sin(t * 3.1 + seed)), 2) * armRaise;
      bobY = 0.42 * br * (1 + tension * 0.6) + (tired ? 0.9 * br : 0) - hop * 1.8;
      pitch = 0.007 * Math.sin(t * 1.1 + seed * 1.7) - 0.035 * tension - hop * 0.02;
      neckA = -1.0 + 0.032 * Math.sin(t * 1.05 + seed * 2) - 0.10 * tension - 0.20 * armRaise + (tired ? 0.34 : 0);
      headA = neckA + 0.86 + 0.05 * Math.sin(t * 1.25 + seed * 3) + 0.2 * armRaise + (tired ? 0.22 : 0);
      if (!tired && mode !== 'podium') paw = 1;
    }

    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.scale(S, S);
    if (o.alpha != null) ctx.globalAlpha = o.alpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
    const bp = (bx, by) => {
      const dx = bx, dy = by + 42;
      return { x: dx * cosP - dy * sinP, y: dx * sinP + dy * cosP - 42 + bobY };
    };
    const invBp = (gx, gy) => {
      const dy = gy + 42 - bobY, dx = gx;
      return { x: dx * cosP + dy * sinP, y: -dx * sinP + dy * cosP - 42 };
    };

    // ----- 颈/头关键点 -----
    const B = bp(23, -47);
    const ux = Math.cos(neckA), uy = Math.sin(neckA);
    const nx = -uy, ny = ux; // 指向喉侧（下方）
    const NECK_LEN = 25.5;
    const pollX = B.x + ux * NECK_LEN, pollY = B.y + uy * NECK_LEN;
    const bitGX = pollX + Math.cos(headA) * 12.2 - Math.sin(headA) * 5.9;
    const bitGY = pollY + Math.sin(headA) * 12.2 + Math.cos(headA) * 5.9;
    const bitLocal = invBp(bitGX, bitGY);

    // ----- 四条腿的目标与关节 -----
    const legs = [
      { idx: 0, hind: true, far: true, attach: bp(-18, -42), nom: -20.0, off: 0.00 },
      { idx: 1, hind: true, far: false, attach: bp(-21, -42), nom: -22.5, off: 0.10 },
      { idx: 2, hind: false, far: true, attach: bp(14, -42), nom: 17.0, off: 0.44 },
      { idx: 3, hind: false, far: false, attach: bp(17, -42), nom: 19.5, off: 0.56 },
    ];
    const pawPeriod = lerp(4.9, 2.9, tension);
    const pawU = fract(t / pawPeriod + seed * 0.37);
    const footFor = (leg) => {
      const nom = leg.nom;
      if (moving) {
        const reach = leg.hind ? p.reachH : p.reachF;
        const liftMax = leg.hind ? p.liftH : p.liftF;
        let lp = fract(g - leg.off);
        if (lp < 0) lp += 1;
        if (lp < p.duty) {
          const u = lp / p.duty;
          return { x: nom + reach * (1 - 2 * u), lift: 0, stance: true, u };
        }
        const u = (lp - p.duty) / (1 - p.duty);
        const e = easeInOut(u);
        const sw = Math.sin(Math.PI * u);
        let fx = nom + reach * (-1 + 2 * e);
        let lift = liftMax * Math.pow(sw, leg.hind ? 1.05 : 0.9);
        // 前腿摆动前半段略收蹄、后腿前半段向后踢出，步态更有弹性
        if (!leg.hind) fx -= sw * 2.2 * kk;
        else fx += sw * 1.4 * kk;
        return { x: fx, lift, stance: false, u };
      }
      // 待命：近侧前蹄周期性刨地（倒计时紧张时更频繁）
      if (paw && leg.idx === 3 && pawU < 0.26) {
        const u = pawU / 0.26;
        return { x: nom + 2.0 + 4.6 * Math.cos(Math.PI * u), lift: 6.0 * Math.pow(Math.sin(Math.PI * u), 0.75), stance: false, u };
      }
      if (prance && leg.idx === 3) {
        const lift = Math.max(0, (2.0 + 2.2 * Math.sin(t * 3.1 + seed)) * armRaise);
        return { x: nom + 3.4, lift, stance: lift < 0.2, u: 0 };
      }
      return { x: nom, lift: 0, stance: true, u: 0 };
    };
    const joints = legs.map((leg) => {
      const foot = footFor(leg);
      const L1 = leg.hind ? 19 : 17, L2 = 18.5;
      const sol = solveJoint(leg.attach.x, leg.attach.y, foot.x, -5.4 - foot.lift, L1, L2, leg.hind ? 1 : -1);
      return { leg, foot, sol };
    });

    // 1) 远侧腿
    drawLeg(ctx, joints[0], coat, true);
    drawLeg(ctx, joints[2], coat, true);

    // 2) 尾巴
    drawTail(ctx, bp(-28.5, -50), coat, moving, kk, g, t, seed, armRaise);

    // 3) 近侧腿（在躯干之下，由躯干遮住大腿根，避免关节外露）
    drawLeg(ctx, joints[1], coat, false);
    drawLeg(ctx, joints[3], coat, false);

    // 4) 躯干（身体局部坐标：绕体心 (0,-42) 俯仰 + 起伏）
    ctx.save();
    ctx.translate(0, bobY);
    ctx.translate(0, -42); ctx.rotate(pitch); ctx.translate(0, 42);

    const bodyPath = () => {
      ctx.beginPath();
      ctx.moveTo(27, -45);
      ctx.bezierCurveTo(28.4, -52, 24, -57, 16, -56);
      ctx.bezierCurveTo(8, -55, 2, -52.6, -4, -52.6);
      ctx.bezierCurveTo(-12, -52.6, -20, -56.6, -27, -52.6);
      ctx.bezierCurveTo(-32.4, -49, -32.2, -42, -28.6, -37);
      ctx.bezierCurveTo(-24, -31, -14, -28.4, -4, -29.4);
      ctx.bezierCurveTo(6, -30.4, 16, -30.4, 22, -34);
      ctx.bezierCurveTo(26, -36.5, 27.6, -40, 27, -45);
      ctx.closePath();
    };
    bodyPath();
    const bg = ctx.createLinearGradient(0, -58, 0, -28);
    bg.addColorStop(0, coat.light); bg.addColorStop(0.42, coat.base); bg.addColorStop(1, coat.dark);
    ctx.fillStyle = bg; ctx.fill();
    // 肌肉体块与阴影
    ctx.save(); ctx.clip();
    ctx.fillStyle = rgba(coat.light, 0.34);
    ctx.beginPath(); ctx.ellipse(-18, -44, 11, 11.5, 0.22, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(16, -44, 8.6, 10, -0.25, 0, TAU); ctx.fill();
    ctx.fillStyle = rgba(coat.dark, 0.40);
    ctx.beginPath(); ctx.ellipse(1, -30.4, 22, 4.6, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = rgba(coat.light, 0.30);
    ctx.beginPath(); ctx.ellipse(-2, -51.5, 22, 2.6, -0.02, 0, TAU); ctx.fill();
    // 肩部与臀部肌肉弧线（细线，增加体积感）
    ctx.strokeStyle = rgba(coat.dark, 0.34); ctx.lineWidth = 1.3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(-17, -45, 9.2, -2.5, -0.5); ctx.stroke();
    ctx.beginPath(); ctx.arc(15, -44, 8.2, 2.1, 3.5); ctx.stroke();
    // 臀后反光
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath(); ctx.ellipse(-24, -49, 5.4, 3.0, -0.55, 0, TAU); ctx.fill();
    ctx.restore();
    bodyPath();
    ctx.strokeStyle = OL; ctx.lineWidth = 1.4; ctx.stroke();

    // 肚带
    ctx.strokeStyle = '#241812'; ctx.lineWidth = 2.8; ctx.lineCap = 'butt';
    ctx.beginPath(); ctx.moveTo(9.6, -54); ctx.quadraticCurveTo(11.4, -43, 8.4, -30.4); ctx.stroke();
    dot(ctx, 9.4, -37.5, 1.2, '#D9B45C', null);

    // 鞍布（玩家色）+ 号码布
    ctx.beginPath();
    ctx.moveTo(-7.2, -53.8); ctx.lineTo(11.8, -53.4);
    ctx.quadraticCurveTo(15.4, -45, 12.4, -35.6);
    ctx.quadraticCurveTo(3, -33.4, -6.6, -36.4);
    ctx.quadraticCurveTo(-9.8, -45, -7.2, -53.8);
    ctx.closePath();
    const cg = ctx.createLinearGradient(-6, -54, 10, -34);
    cg.addColorStop(0, mix(color, '#FFFFFF', 0.22)); cg.addColorStop(0.5, color); cg.addColorStop(1, mix(color, '#08131C', 0.34));
    ctx.fillStyle = cg; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(-5.4, -52.2); ctx.lineTo(10.2, -51.9); ctx.quadraticCurveTo(12.6, -45, 10.4, -37.2); ctx.quadraticCurveTo(3, -35.5, -5, -37.8); ctx.quadraticCurveTo(-7.4, -45, -5.4, -52.2); ctx.closePath(); ctx.stroke();
    ctx.strokeStyle = OL; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(-7.2, -53.8); ctx.lineTo(11.8, -53.4); ctx.quadraticCurveTo(15.4, -45, 12.4, -35.6); ctx.quadraticCurveTo(3, -33.4, -6.6, -36.4); ctx.quadraticCurveTo(-9.8, -45, -7.2, -53.8); ctx.closePath(); ctx.stroke();
    // 号码布
    rr(ctx, 2.0, -50.6, 11.2, 11.2, 2.4);
    ctx.fillStyle = '#F7F4EA'; ctx.fill(); ctx.strokeStyle = 'rgba(12,18,22,0.65)'; ctx.lineWidth = 1.0; ctx.stroke();
    ctx.fillStyle = '#12202A';
    ctx.font = '800 9.6px "Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(lane + 1), 7.6, -44.7);

    // 马鞍
    ctx.fillStyle = '#2B1A12';
    ctx.beginPath();
    ctx.moveTo(-6.8, -53.2); ctx.quadraticCurveTo(-6.2, -59.2, -2.2, -57.4);
    ctx.quadraticCurveTo(2.4, -55.2, 8.2, -56.2); ctx.quadraticCurveTo(12.6, -56.6, 11.6, -53.0);
    ctx.quadraticCurveTo(3, -51.6, -6.8, -53.2); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = OL; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.strokeStyle = 'rgba(255,220,170,0.28)'; ctx.lineWidth = 1.0;
    ctx.beginPath(); ctx.moveTo(-4.6, -55.6); ctx.quadraticCurveTo(1.6, -54.8, 8.2, -54.8); ctx.stroke();
    ctx.restore(); // 退出身体变换

    // 5) 颈部
    ctx.save();
    ctx.translate(B.x, B.y);
    ctx.rotate(neckA);
    ctx.beginPath();
    ctx.moveTo(-2.0, 11.0);
    ctx.quadraticCurveTo(10, 10.0, 24.6, 5.0);
    ctx.quadraticCurveTo(27.4, 2.6, 25.9, -3.4);
    ctx.quadraticCurveTo(14, -11.2, -3.4, -10.0);
    ctx.closePath();
    const ng = ctx.createLinearGradient(0, -10, 0, 10);
    ng.addColorStop(0, coat.light); ng.addColorStop(0.48, coat.base); ng.addColorStop(1, coat.dark);
    ctx.fillStyle = ng; ctx.fill();
    ctx.strokeStyle = OL; ctx.lineWidth = 1.35; ctx.stroke();
    // 颈部高光
    ctx.strokeStyle = rgba(coat.light, 0.5); ctx.lineWidth = 2.2; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(2.4, -6.4); ctx.quadraticCurveTo(13, -7.0, 22.0, -2.6); ctx.stroke();
    ctx.restore();

    // 6) 鬃毛（沿颈脊飘动）
    const crestV = (u) => -8.9 + (u / 25.5) * (u / 25.5) * 5.2;
    const tuftCount = 9;
    for (let i = 0; i < tuftCount; i += 1) {
      const u = 24.4 - i * 2.75;
      const v = crestV(u) + 0.8;
      const bx = B.x + ux * u + nx * v, by = B.y + uy * u + ny * v;
      const fl = Math.sin(t * (moving ? 7.5 + 4 * kk : 1.5) + i * 1.25 + seed * 2);
      let dx, dy, len;
      if (moving) {
        dx = -0.95; dy = -0.14 - 0.14 * fl - 0.08 * Math.sin(TAU * g + i * 0.55);
        len = 6.0 + 1.6 * kk + 0.7 * fl;
      } else {
        dx = -0.36 - 0.16 * Math.sin(t * 1.1 + i * 0.8 + seed);
        dy = 0.9;
        len = 4.4 + 0.5 * fl;
      }
      const norm = Math.hypot(dx, dy) || 1;
      const tx = bx + (dx / norm) * len, ty = by + (dy / norm) * len;
      const mx = bx + (dx / norm) * len * 0.5 + (moving ? 0 : 1.1), my = by + (dy / norm) * len * 0.55 - (moving ? 0.5 + 0.6 * fl : 0.9);
      ctx.beginPath();
      ctx.moveTo(bx - ux * 1.0 - nx * 1.0, by - uy * 1.0 - ny * 1.0);
      ctx.quadraticCurveTo(mx, my - 1.5, tx, ty);
      ctx.quadraticCurveTo(mx + (moving ? 0.4 : -1.6), my + 1.8, bx + ux * 1.6 - nx * 0.4, by + uy * 1.6 - ny * 0.4);
      ctx.closePath();
      ctx.fillStyle = i % 3 === 1 ? coat.maneDark : coat.mane; ctx.fill();
      ctx.strokeStyle = 'rgba(6,12,12,0.38)'; ctx.lineWidth = 0.7; ctx.stroke();
    }

    // 7) 头部与笼头
    drawHead(ctx, pollX, pollY, headA, coat, o);
    // 额发
    {
      const fl = Math.sin(t * (moving ? 8 : 1.4) + seed * 1.6);
      const hx0 = pollX + Math.cos(headA) * 1.6 - Math.sin(headA) * 3.0;
      const hy0 = pollY + Math.sin(headA) * 1.6 + Math.cos(headA) * 3.0;
      const fx = moving ? -1 : -0.4, fy = moving ? -0.45 - 0.2 * fl : 0.85;
      const flen = moving ? 6.2 + 0.8 * fl : 4.4;
      ctx.beginPath();
      ctx.moveTo(hx0 - 1.2, hy0 + 0.6);
      ctx.quadraticCurveTo(hx0 + fx * flen * 0.5, hy0 + fy * flen * 0.5 - 1.6, hx0 + fx * flen, hy0 + fy * flen);
      ctx.quadraticCurveTo(hx0 + fx * flen * 0.45 - 0.4, hy0 + fy * flen * 0.45 + 2.0, hx0 + 1.2, hy0 - 0.8);
      ctx.closePath();
      ctx.fillStyle = coat.mane; ctx.fill(); ctx.strokeStyle = 'rgba(6,12,12,0.38)'; ctx.lineWidth = 0.7; ctx.stroke();
    }

    // 8) 骑手
    let lean, hipX, hipY;
    if (moving) {
      lean = lerp(0.80, 1.06, kk);
      hipX = 0.8 + 0.5 * Math.sin(TAU * 2 * g + 0.7);
      hipY = -58.0 + 0.8 * Math.cos(2 * TAU * (g - 0.59));
    } else {
      lean = lerp(0.26, 0.50, tension);
      hipX = 0.2; hipY = -56.4 - hop * 1.2;
    }
    lean = lerp(lean, 0.12, armRaise);
    hipX = lerp(hipX, 0.2, armRaise);
    if (prance) hipY -= hop * 0.4;
    const pumpX = 27.6 + 1.5 * Math.sin(TAU * 2 * g + 0.95);
    const pumpY = -58.2 + 1.7 * Math.cos(TAU * 2 * g + 0.95);
    const restX = 19.8 + 0.9 * Math.sin(t * 0.8 + seed);
    const restY = -54.2 + 0.8 * Math.sin(t * 0.95 + seed * 2) + tension * 1.6;
    const upX = hipX + 9.6 + 3.0 * Math.sin(t * 8.4 + seed);
    const upY = hipY - 25.2 + 2.2 * Math.cos(t * 8.4 + seed);
    const baseH = moving ? { x: pumpX, y: pumpY } : { x: restX, y: restY };
    const hand = { x: lerp(baseH.x, upX, armRaise), y: lerp(baseH.y, upY, armRaise) };
    // 马鞭角度
    let whipBase;
    if (moving) {
      const flick = Math.pow(Math.max(0, Math.sin(t * 8.4 + seed * 1.7)), 6) * Math.min(1, kk * 1.5);
      whipBase = -2.42 + 2.55 * flick + 0.08 * Math.sin(TAU * g + 0.7);
    } else {
      whipBase = -1.88 + 0.07 * Math.sin(t * 1.3 + seed) - tension * 0.25;
    }
    const whipAngle = lerp(whipBase, -1.50 + 0.34 * Math.sin(t * 9.0 + seed * 2), armRaise);

    // 缰绳（先画，位于手与衔铁之间）
    {
      const hx = hand.x, hy = hand.y;
      const mx = (hx + bitLocal.x) / 2, my = (hy + bitLocal.y) / 2 + (moving ? 2.6 : 4.2 - tension * 1.6);
      ctx.strokeStyle = '#241710'; ctx.lineWidth = 1.15; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(hx, hy); ctx.quadraticCurveTo(mx, my, bitLocal.x, bitLocal.y); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,230,190,0.22)'; ctx.lineWidth = 0.5;
      ctx.beginPath(); ctx.moveTo(hx, hy - 0.5); ctx.quadraticCurveTo(mx, my - 0.6, bitLocal.x, bitLocal.y - 0.4); ctx.stroke();
    }
    ctx.save();
    ctx.translate(0, bobY);
    ctx.translate(0, -42); ctx.rotate(pitch); ctx.translate(0, 42);
    drawJockey(ctx, { color, style, skin, moving, kk, g, t, seed, armRaise, tension, lean, hipX, hipY, hand, whipAngle, bitLocal });
    ctx.restore();

    ctx.restore();
  }

  // ---------- 领奖台 / 成绩头像渲染（动态） ----------
  function renderAvatar(canvas, o) {
    const w = o.w || 320, h = o.h || 300;
    const q = clamp(o.quality || 1, 0.5, 3);
    const pw = Math.max(2, Math.round(w * q)), ph = Math.max(2, Math.round(h * q));
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(q, 0, 0, q, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const lane = (((o.lane | 0) % 8) + 8) % 8;
    const color = normHex(o.color || '#FF6A3D');
    const t = o.time || 0;
    const seed = lane * 1.37 + 0.7;
    const rank = o.rank || 2;
    const cx = w * 0.5, gy = h * 0.865;
    // 光晕
    const glow = ctx.createRadialGradient(cx, h * 0.46, 8, cx, h * 0.46, w * 0.62);
    glow.addColorStop(0, rgba(color, 0.36));
    glow.addColorStop(0.5, rgba(color, rank === 1 ? 0.18 : 0.10));
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);
    // 地面光圈
    ctx.save(); ctx.translate(cx, gy); ctx.scale(1, 0.24);
    const gr = ctx.createRadialGradient(0, 0, 4, 0, 0, w * 0.42);
    gr.addColorStop(0, 'rgba(255,255,255,0.26)'); gr.addColorStop(0.45, rgba(color, 0.20)); gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(0, 0, w * 0.42, 0, TAU); ctx.fill(); ctx.restore();
    // 闪烁星点
    ctx.save();
    for (let i = 0; i < 14; i += 1) {
      const a = pseudo(i * 3.7 + lane) * TAU + t * (0.25 + 0.2 * pseudo(i + 2));
      const rr0 = (0.22 + 0.5 * pseudo(i * 1.9 + 4)) * w;
      const px = cx + Math.cos(a) * rr0;
      const py = h * 0.5 + Math.sin(a * 1.3) * rr0 * 0.55;
      const tw = 0.35 + 0.65 * Math.abs(Math.sin(t * (1.3 + pseudo(i + 7)) + i));
      const sz = (rank === 1 ? 2.4 : 1.7) * (0.6 + 0.7 * pseudo(i * 2.3));
      ctx.globalAlpha = tw * (rank === 1 ? 0.85 : 0.55);
      ctx.fillStyle = rank === 1 ? '#FFE28A' : mix(color, '#FFFFFF', 0.55);
      ctx.beginPath();
      ctx.moveTo(px, py - sz * 2); ctx.lineTo(px + sz * 0.6, py - sz * 0.6); ctx.lineTo(px + sz * 2, py); ctx.lineTo(px + sz * 0.6, py + sz * 0.6);
      ctx.lineTo(px, py + sz * 2); ctx.lineTo(px - sz * 0.6, py + sz * 0.6); ctx.lineTo(px - sz * 2, py); ctx.lineTo(px - sz * 0.6, py - sz * 0.6);
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();
    // 马与骑手（站立庆祝/领奖台姿态）
    const s = Math.min(w / 162, h / 152);
    drawHorse(ctx, {
      x: cx - 2.0, y: gy, scale: s, color, lane, time: t, seed: seed, phase: fract(t * 0.4),
      k: 0, mode: 'podium', tension: 0, armRaise: 1,
    });
    void o;
  }

  window.ScreenHorse = {
    COATS, SILK, gaitParams, drawHorse, renderAvatar, HORSE_SCALE: 0.62,
    debug: { solveJoint, gaitParams },
  };
})();
