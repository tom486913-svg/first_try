(function (global) {
  'use strict';

  /**
   * Shake Rush · 手机端体感摇动引擎
   * - 负责权限能力判定（非安全上下文 / 不支持 / iOS 13+ 手势授权 / 直接监听）
   * - 监听 devicemotion，用低通滤波估计重力并计算线性加速度模长，带滞回+冷却的峰值检测
   * - 能量模型：每次摇动 +0.34~0.36，按 2.3/s 衰减，上限 1.0
   * - 通过 onStatus / onShake 回调把状态与反馈交给 UI 层
   * 不依赖任何外部资源；不直接操作 DOM。
   */

  var DEFAULTS = {
    threshold: 8.5,          // 摇动触发阈值 m/s^2
    rearmThreshold: 2.8,     // 回滞：线性加速度回落到该值以下才重新武装
    cooldownMs: 115,         // 两次摇动最小间隔
    baseGain: 0.34,          // 基础能量增益
    maxBonus: 0.02,          // 峰值越高最多额外 +0.02（增益上限 0.36）
    decayRate: 2.3,          // 能量衰减 / 秒
    maxEnergy: 1,
    gravityTau: 0.3,         // 重力低通时间常数（秒）
    noEventTimeoutMs: 2800   // 监听后多久没有有效数据判定为不可用
  };

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clock() {
    if (global.performance && typeof global.performance.now === 'function') return global.performance.now();
    return Date.now();
  }

  function createShakeEngine(options) {
    var opts = {};
    var key;
    for (key in DEFAULTS) opts[key] = DEFAULTS[key];
    if (options) {
      for (key in options) {
        if (Object.prototype.hasOwnProperty.call(options, key) && options[key] !== undefined) opts[key] = options[key];
      }
    }
    var onShake = typeof opts.onShake === 'function' ? opts.onShake : function () {};
    var onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : function () {};

    // 能力判定只做一次（页面生命周期内环境不变）
    var DeviceMotion = global.DeviceMotionEvent;
    var capability;
    if (global.isSecureContext === false) capability = 'insecure';
    else if (typeof DeviceMotion === 'undefined' || typeof global.addEventListener !== 'function') capability = 'unsupported';
    else if (typeof DeviceMotion.requestPermission === 'function') capability = 'permission';
    else capability = 'direct';

    var status = 'idle'; // idle | insecure | unsupported | prompt | requesting | denied | listening | active | no-events
    if (capability === 'insecure') status = 'insecure';
    else if (capability === 'unsupported') status = 'unsupported';

    var attached = false;
    var started = false;
    var granted = false;
    var requesting = false;
    var watchTimer = null;

    var energy = 0;
    var energyAt = clock();
    var gravity = null;
    var armed = true;
    var peakMag = 0;
    var lastShakeAt = -1e9;
    var lastSampleAt = 0;

    function setStatus(next) {
      if (status === next) return;
      status = next;
      try { onStatus(status); } catch (err) { /* UI 回调异常不影响传感器 */ }
    }

    function decay(t) {
      if (energy > 0) {
        var dt = (t - energyAt) / 1000;
        if (dt > 0) energy = Math.max(0, energy - opts.decayRate * dt);
      }
      energyAt = t;
      return energy;
    }

    function clearWatch() {
      if (watchTimer !== null) {
        clearTimeout(watchTimer);
        watchTimer = null;
      }
    }

    function armWatch() {
      clearWatch();
      watchTimer = setTimeout(function () {
        watchTimer = null;
        if (status === 'listening') setStatus('no-events');
      }, opts.noEventTimeoutMs);
    }

    function trigger(source, magnitude, t) {
      var now = typeof t === 'number' ? t : clock();
      decay(now);
      var gain = opts.baseGain;
      if (source === 'motion' && magnitude) {
        gain += clamp((magnitude - opts.threshold) / 25, 0, 1) * opts.maxBonus;
      }
      energy = Math.min(opts.maxEnergy, energy + gain);
      try {
        onShake({ source: source, energy: energy, gain: gain, magnitude: magnitude || 0 });
      } catch (err) { /* ignore */ }
    }

    function onMotion(ev) {
      if (!ev) return;
      var t = clock();
      var inc = ev.accelerationIncludingGravity;
      var acc = ev.acceleration;
      var ax;
      var ay;
      var az;
      var usable = false;

      if (inc && isNum(inc.x) && isNum(inc.y) && isNum(inc.z) && (Math.abs(inc.x) + Math.abs(inc.y) + Math.abs(inc.z)) > 0.05) {
        if (!gravity) {
          // 第一个有效样本用于初始化重力估计
          gravity = { x: inc.x, y: inc.y, z: inc.z };
          lastSampleAt = t;
          markActive();
          return;
        }
        var dt = clamp((t - lastSampleAt) / 1000, 0.001, 0.1);
        lastSampleAt = t;
        var alpha = Math.exp(-dt / opts.gravityTau);
        gravity.x = alpha * gravity.x + (1 - alpha) * inc.x;
        gravity.y = alpha * gravity.y + (1 - alpha) * inc.y;
        gravity.z = alpha * gravity.z + (1 - alpha) * inc.z;
        ax = inc.x - gravity.x;
        ay = inc.y - gravity.y;
        az = inc.z - gravity.z;
        usable = true;
      } else if (acc && isNum(acc.x) && isNum(acc.y) && isNum(acc.z)) {
        gravity = null;
        ax = acc.x;
        ay = acc.y;
        az = acc.z;
        usable = true;
      }
      if (!usable) return;
      markActive();

      var mag = Math.sqrt(ax * ax + ay * ay + az * az);
      if (!armed) {
        if (mag > peakMag) peakMag = mag;
        // 回滞重新武装：要么回落到绝对低值，要么从本次峰值明显回落（兼容画圈式连续摇动）
        var dropped = (peakMag - mag) >= 3.0 && mag <= peakMag * 0.65;
        if (mag <= opts.rearmThreshold || dropped) armed = true;
      }
      if (armed && mag >= opts.threshold && (t - lastShakeAt) >= opts.cooldownMs) {
        armed = false;
        peakMag = mag;
        lastShakeAt = t;
        trigger('motion', mag, t);
      }
    }

    function markActive() {
      if (status === 'active') return;
      clearWatch();
      setStatus('active');
    }

    function attach() {
      if (attached) return;
      attached = true;
      try {
        global.addEventListener('devicemotion', onMotion, { passive: true });
      } catch (err) {
        try { global.addEventListener('devicemotion', onMotion, false); } catch (err2) { /* ignore */ }
      }
    }

    function beginListening() {
      attach();
      setStatus('listening');
      armWatch();
    }

    /** 加入赛场后调用：非 iOS 直接开始监听；iOS 只切到「待授权」等待用户手势 */
    function start() {
      started = true;
      if (capability === 'insecure') return false;
      if (capability === 'unsupported') return false;
      if (capability === 'permission') {
        if (granted) {
          if (!attached) beginListening();
          return true;
        }
        setStatus('prompt');
        return false;
      }
      if (attached) return true;
      beginListening();
      return true;
    }

    /**
     * 必须在用户点击（手势）的同步调用栈里调用，尤其是 iOS 13+ 的 requestPermission。
     * 对非 iOS 浏览器/重试场景：重新挂起监听看门狗。
     */
    function requestPermission() {
      if (capability === 'insecure') { setStatus('insecure'); return Promise.resolve(false); }
      if (capability === 'unsupported') { setStatus('unsupported'); return Promise.resolve(false); }
      if (capability !== 'permission') {
        started = true;
        if (!attached) beginListening();
        else if (status !== 'active') { setStatus('listening'); armWatch(); }
        return Promise.resolve(true);
      }
      if (granted && attached) return Promise.resolve(true);
      if (requesting) return Promise.resolve(false);
      requesting = true;
      setStatus('requesting');
      var pending;
      try {
        // 关键：同步调用，保留用户手势上下文
        pending = global.DeviceMotionEvent.requestPermission();
      } catch (err) {
        requesting = false;
        setStatus('denied');
        return Promise.resolve(false);
      }
      return Promise.resolve(pending).then(function (result) {
        requesting = false;
        if (result === 'granted') {
          granted = true;
          started = true;
          beginListening();
          return true;
        }
        setStatus('denied');
        return false;
      }, function () {
        requesting = false;
        setStatus('denied');
        return false;
      });
    }

    function manualShake(source) { trigger(source || 'manual', 0); }
    function resetEnergy() { energy = 0; energyAt = clock(); armed = true; peakMag = 0; }

    return {
      start: start,
      requestPermission: requestPermission,
      manualShake: manualShake,
      resetEnergy: resetEnergy,
      getEnergy: function () { return decay(clock()); },
      getStatus: function () { return status; },
      getCapability: function () { return capability; },
      isStarted: function () { return started; }
    };
  }

  global.ShakeRushMotion = { create: createShakeEngine, DEFAULTS: DEFAULTS };
})(window);
