/* Shake Rush 大屏端 v0.1.2 · 结算频率走势图（Canvas 手绘，无任何外链库）
 * 将每位玩家的 rateHistory 按各自模式满速（config.modeFullRates[mode]）归一化为节奏强度 0–100% 同图对比。
 * 调用：ScreenRateChart.draw(canvas, { width, height, quality, players, fullRates, durationMs })
 * 返回：{ seriesCount, xMax, maxT, allZero, pointCount }
 */
(function () {
  'use strict';
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const HEX_RE = /^#[0-9a-fA-F]{6}$/;
  const NUM = '"Bahnschrift", "DIN Alternate", "Roboto Condensed", "Arial Narrow", "Segoe UI", sans-serif';
  const CN = '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Segoe UI", sans-serif';
  const TAU = Math.PI * 2;

  function fullFor(fullRates, mode) {
    const fr = fullRates || {};
    const v = Number(mode === 'shake' ? fr.shake : fr.tap);
    return Number.isFinite(v) && v > 0 ? v : (mode === 'shake' ? 6 : 8);
  }

  function draw(canvas, opts) {
    const o = opts || {};
    const width = Math.max(160, Math.round(Number(o.width) || 960));
    const height = Math.max(90, Math.round(Number(o.height) || 200));
    const q = clamp(Number(o.quality) || 1, 1, 2);
    const pw = Math.round(width * q), ph = Math.round(height * q);
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(q, 0, 0, q, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const players = Array.isArray(o.players) ? o.players : [];
    const durationMs = Math.max(1000, Number(o.durationMs) || 30000);

    // ---- 整理数据系列：只保留有有效采样的玩家 ----
    const series = [];
    let maxT = 0;
    let pointCount = 0;
    let allZero = true;
    for (const p of players) {
      if (!p || typeof p !== 'object') continue;
      const full = fullFor(o.fullRates, p.mode);
      const raw = Array.isArray(p.rateHistory) ? p.rateHistory : [];
      const hist = [];
      for (const s of raw) {
        if (!s || typeof s !== 'object') continue;
        const t = Number(s.t), r = Number(s.rate);
        if (!Number.isFinite(t) || !Number.isFinite(r)) continue;
        hist.push({ t: Math.max(0, t), rate: Math.max(0, r) });
      }
      if (!hist.length) continue;
      hist.sort((a, b) => a.t - b.t);
      const lastT = hist[hist.length - 1].t;
      if (lastT > maxT) maxT = lastT;
      if (hist.some((s) => s.rate > 0.0001)) allZero = false;
      pointCount += hist.length;
      series.push({
        player: p, hist, full,
        color: HEX_RE.test(p.color || '') ? p.color : '#FF6A3D',
        rank: Number(p.rank) > 0 ? Number(p.rank) : 99,
        lane: Number.isFinite(Number(p.lane)) ? Number(p.lane) : 0,
      });
    }
    series.sort((a, b) => (a.rank - b.rank) || (a.lane - b.lane));
    const xMax = Math.max(durationMs, maxT);

    // ---- 坐标系布局 ----
    const padL = 46, padR = 14, padT = 20, padB = 24;
    const plotW = Math.max(40, width - padL - padR);
    const plotH = Math.max(30, height - padT - padB);
    const xOf = (t) => padL + clamp(t / xMax, 0, 1) * plotW;
    const yOf = (v) => padT + (1 - clamp(v, 0, 1)) * (plotH - 1);

    // ---- 顶部说明 ----
    ctx.textBaseline = 'middle';
    ctx.font = '700 10.5px ' + CN;
    ctx.fillStyle = 'rgba(180,206,212,0.82)';
    ctx.textAlign = 'left';
    ctx.fillText('节奏强度（各模式满速 = 100%）', padL, 9);
    ctx.textAlign = 'right';
    ctx.fillText('比赛用时', padL + plotW, 9);

    // ---- 横向网格与 Y 轴刻度 0–100% ----
    const yTicks = [0, 0.25, 0.5, 0.75, 1];
    for (const v of yTicks) {
      const y = yOf(v);
      ctx.strokeStyle = v === 0 ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.085)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + plotW, y); ctx.stroke();
      ctx.font = '700 10px ' + NUM;
      ctx.fillStyle = 'rgba(190,214,220,0.78)';
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(Math.round(v * 100) + '%', padL - 7, y);
    }

    // ---- 纵向网格与 X 轴刻度（每 5 秒；最晚采样超出 30s 时补末端刻度）----
    const drawXTick = (t, isEnd) => {
      const x = xOf(t);
      ctx.strokeStyle = 'rgba(255,255,255,0.055)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + plotH); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.3)';
      ctx.beginPath(); ctx.moveTo(x, padT + plotH); ctx.lineTo(x, padT + plotH + 3.5); ctx.stroke();
      ctx.font = '700 10px ' + NUM;
      ctx.fillStyle = 'rgba(190,214,220,0.74)';
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      let label = (t % 1000 === 0) ? (t / 1000) + 's' : (t / 1000).toFixed(1) + 's';
      if (isEnd) label = (t / 1000).toFixed(1).replace(/\.0$/, '') + 's';
      // 末端标签靠右时避免越界
      const tw = ctx.measureText(label).width;
      const lx = clamp(x, padL + tw / 2, padL + plotW - tw / 2);
      ctx.fillText(label, lx, padT + plotH + 6.5);
    };
    let lastTick = -1;
    for (let t = 0; t <= xMax + 0.5; t += 5000) { drawXTick(t, false); lastTick = t; }
    if (xMax - lastTick > 250) drawXTick(xMax, true);

    // ---- 曲线（按名次倒序绘制：冠军在最上层）----
    ctx.save();
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (let idx = series.length - 1; idx >= 0; idx -= 1) {
      const s = series[idx];
      const top = s.rank === 1;
      const pts = s.hist.map((h) => ({ x: xOf(h.t), y: yOf(clamp(h.rate / s.full, 0, 1)) }));
      const single = pts.length === 1;
      const trace = () => {
        ctx.beginPath();
        if (single) {
          ctx.moveTo(Math.max(padL, pts[0].x - 9), pts[0].y);
          ctx.lineTo(pts[0].x, pts[0].y);
        } else {
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
        }
      };
      // 深色底衬，保证多条曲线重叠时仍可辨识
      ctx.shadowBlur = 0; ctx.shadowColor = 'transparent';
      ctx.strokeStyle = 'rgba(3,12,16,0.62)'; ctx.lineWidth = top ? 5.6 : 4.6;
      trace(); ctx.stroke();
      // 玩家色曲线
      ctx.shadowColor = 'rgba(' + hexToRgbStr(s.color) + ',0.55)'; ctx.shadowBlur = 6;
      ctx.strokeStyle = s.color; ctx.lineWidth = top ? 2.7 : 2.0;
      trace(); ctx.stroke();
      // 末端标记
      const last = pts[pts.length - 1];
      ctx.shadowBlur = 0; ctx.shadowColor = 'transparent';
      ctx.beginPath(); ctx.arc(last.x, last.y, top ? 3.9 : 3.2, 0, TAU);
      ctx.fillStyle = s.color; ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.86)'; ctx.lineWidth = 1.25; ctx.stroke();
    }
    ctx.restore();

    // ---- 全 0 数据提示 ----
    if (series.length && allZero) {
      ctx.font = '700 11px ' + CN;
      ctx.fillStyle = 'rgba(255,208,138,0.92)';
      ctx.textAlign = 'right'; ctx.textBaseline = 'top';
      ctx.fillText('全员节奏强度 0% · 本轮未产生有效输入', padL + plotW - 8, padT + 6);
    }

    return { seriesCount: series.length, xMax, maxT, allZero: series.length ? allZero : true, pointCount };
  }

  function hexToRgbStr(hex) {
    const h = HEX_RE.test(hex) ? hex.slice(1) : 'FF6A3D';
    return parseInt(h.slice(0, 2), 16) + ',' + parseInt(h.slice(2, 4), 16) + ',' + parseInt(h.slice(4, 6), 16);
  }

  window.ScreenRateChart = { draw };
})();
