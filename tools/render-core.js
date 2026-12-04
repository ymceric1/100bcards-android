/* ============================================================================
 * render-core.js — unified frame scheduler + adaptive resolution core
 * ----------------------------------------------------------------------------
 * Injected into <head> (early boot, BEFORE the game script) and again before
 * </body> (late boot). Idempotent: the second injection returns immediately.
 *
 * What it does
 *   1. One and only one native requestAnimationFrame loop (__R.pump).
 *      window.requestAnimationFrame is routed into that pump, so every game
 *      loop (fx, pack3d, sky, mini shelf, portraits) rides the same frame.
 *   2. Real dt (clamped to [0,50]ms), 120 frame sliding stats, hz estimation.
 *   3. Adaptive device pixel ratio driven by measured per frame cost.
 *   4. Runtime knobs that the patched game source reads directly
 *      (__R.dpr / __R.areaBudget / __R.idleCapMs / __R.miniPerFrame).
 *   5. setInterval(fn, <=120ms) is promoted onto the pump (once per frame),
 *      with faithful clearInterval() semantics via synthetic ids.
 *   6. Portrait redraw budget (__R.pxSlice / __R.pxStep) so 20 visible cards
 *      share the frame instead of each drawing at 120Hz.
 *
 * ES5 only: var + function declarations, no arrows, no block scoped
 * declarations, no template literals (old WebView safe).
 * ==========================================================================*/
(function () {
  'use strict';

  if (window.__R) { return; }

  var W = window;
  var D = document;

  var hasPerf = !!(W.performance && typeof W.performance.now === 'function');
  var nowFn = hasPerf ? function () { return W.performance.now(); } : function () { return new Date().getTime(); };

  /* captured by value before the override: the pump keeps the only native rAF */
  var rawRaf = (typeof W.requestAnimationFrame === 'function') ? W.requestAnimationFrame : null;
  var rawCaf = (typeof W.cancelAnimationFrame === 'function') ? W.cancelAnimationFrame : null;
  var nativeRaf = rawRaf
    ? function (cb) { return rawRaf.call(W, cb); }
    : function (cb) { return W.setTimeout(function () { cb(nowFn()); }, 16); };
  var nativeCaf = rawCaf
    ? function (id) { rawCaf.call(W, id); }
    : function (id) { W.clearTimeout(id); };

  var nativeSetInterval = W.setInterval;
  var nativeClearInterval = W.clearInterval;

  /* ---- tunables ---------------------------------------------------------- */
  var WIN = 120;          /* statistics sliding window, frames               */
  var EVAL_EVERY = 30;    /* adapt() cadence                                 */
  var WARMUP = 60;        /* frames before hz lock / adaptation start        */
  var DOWN_GAP = 45;      /* min frames between two downward dpr steps       */
  var HZ_CANDIDATES = [60, 90, 120, 144];

  /* ---- public surface ---------------------------------------------------- */
  var R = {
    /* state, updated every frame */
    now: nowFn(),
    dt: 0,
    frame: 0,
    fps: 0,
    avgMs: 0,
    p95Ms: 0,
    dropped: 0,
    errors: 0,

    /* resolution / quality budget, read by the patched game source */
    dpr: 1.25,
    maxDpr: 2.0,                    /* 上限按满血给；真机显存吃紧时靠 governor 回收 */
    areaBudget: 1600000,
    idleCapMs: 0,          /* 0 = do not cap the idle pack3d loop            */
    miniPerFrame: 4,       /* shelf cards painted per frame                  */
    pxHz: 0,               /* 0 = portraits are rAF driven, not setInterval  */
    pxBudget: 8,           /* portrait canvases repainted per frame          */

    /* scheduling */
    hz: 60,
    targetMs: 1000 / 60,
    budgetMs: (1000 / 60) * 0.82,
    auto: true,
    lite: 0,
    lastDprChange: null,
    rafMode: 'pump',
    version: 'render-core/1'
  };

  /* ---- internals --------------------------------------------------------- */
  var subs = [];          /* {id, fn} — registration order                  */
  var subSeq = 1;
  var rafQ = [];          /* {id, fn} — game rAF callbacks for this frame   */
  var rafSeq = 1;
  var ticks = {};         /* synthetic setInterval tasks                    */
  var tickSeq = 900000001;

  var rafId = 0;
  var lastTs = 0;
  var dtWin = [];
  var costWin = [];
  var hzSamples = [];
  var hzLocked = false;

  var appliedDpr = R.dpr;
  var downStreak = 0;
  var upStreak = 0;
  var pxGoodStreak = 0;
  var pxCur = 0;

  /* ---- small helpers ----------------------------------------------------- */
  function mean(arr) {
    if (!arr.length) { return 0; }
    var s = 0, i;
    for (i = 0; i < arr.length; i++) { s += arr[i]; }
    return s / arr.length;
  }

  function pct(arr, p) {
    if (!arr.length) { return 0; }
    var a = arr.slice().sort(function (x, y) { return x - y; });
    var i = Math.ceil(p * a.length) - 1;
    if (i < 0) { i = 0; }
    if (i > a.length - 1) { i = a.length - 1; }
    return a[i];
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function dprCap() {
    var d = (typeof W.devicePixelRatio === 'number' && W.devicePixelRatio > 0) ? W.devicePixelRatio : 1;
    return Math.min(d, R.maxDpr);
  }

  /* 移动端显存有限：把分辨率上限收在原站手机预算附近，而不是一路探到 2.0x。
     撑爆 GPU 层预算时，WebView 会反复丢弃/重建合成层 —— 那正是「整屏闪」的来源。 */
  var isMobile = true;
  try {
    var coarse = W.matchMedia && W.matchMedia('(pointer:coarse)').matches;
    var ua = (W.navigator && W.navigator.userAgent) || '';
    isMobile = !!coarse || /Android|iPhone|iPad|iPod/i.test(ua);
  } catch (e) { isMobile = true; }

  /* 分辨率上限按满血给（真机显存通常足够），只做「承压后回收」：
     · webglcontextlost / 连续多轮降档 / 长时间低 JS 耗时却持续掉帧 → 判定显存吃紧
     · 进入 lite：分辨率落到 1.00、人像预算降到 2、挂 html.perf-lite 让 CSS 关掉装饰层
     · 恢复：连续多轮稳定且有余量 → 退出 lite，正常升档
     这样不会为了保险牺牲日常画质，只在真出问题时退让。 */
  var lite = false;
  var liteSince = 0;
  var liteStable = 0;
  var downSteps = 0;
  var vramPressure = 0;

  /* 分辨率只在这些档位之间切换。
     原因：每改一次 dpr 都要 resize 重设 canvas 后备缓冲，那一帧是空白的 —— 就是屏幕上看到的闪。
     连续取值会在临界点来回震荡（每秒闪好几次），量化成 9 档后最多切换 8 次就收敛。 */
  var DPR_STEPS = [0.62, 0.72, 0.85, 1.00, 1.12, 1.25, 1.40, 1.60, 1.85, 2.00];
  var dprStep = 5;              /* 1.25，与原手机端预算一致的起点 */
  var lastChangeFrame = -9999;
  var CHANGE_GAP = 300;         /* 两次调档之间至少 300 帧（120Hz 上 2.5 秒） */
  var ADAPT_AFTER = 240;        /* 前 4 秒不调档：启动期本来就有大量布局抖动 */

  /* 记住上次收敛到的档位：下次启动直接用它，避免每次开 App 都重新试一遍
     （每次调档都会 resize 重设画布，那一帧是空白的，也就是用户看到的闪）。 */
  var DPR_KEY = '100b-dpr';
  (function restoreStep() {
    try {
      var raw = W.localStorage && W.localStorage.getItem(DPR_KEY);
      var v = raw === null || raw === undefined ? NaN : parseInt(raw, 10);
      if (isFinite(v) && v >= 0 && v < DPR_STEPS.length) { dprStep = v; }
    } catch (e) { /* 隐私模式下 localStorage 可能抛错 */ }
  })();

  function saveStep() {
    try {
      if (W.localStorage) { W.localStorage.setItem(DPR_KEY, String(dprStep)); }
    } catch (e) { /* ignore */ }
  }

  /* ---- 显存承压回收（lite 模式） --------------------------------------- */

  function enterLite(reason) {
    if (lite) { return; }
    lite = true;
    liteSince = R.frame;
    liteStable = 0;
    vramPressure++;
    R.lite = 1;
    R.pxBudget = 2;
    /* 落到 1.00 这一档：比 0.62 好看，又足够把每帧像素量砍掉一半 */
    dprStep = Math.min(dprStep, 3);
    R.dpr = DPR_STEPS[dprStep];
    lastChangeFrame = R.frame;
    saveStep();
    applyDpr();
    try {
      if (D && D.documentElement) { D.documentElement.className += ' perf-lite'; }
    } catch (e) { /* ignore */ }
    R.liteReason = reason;
  }

  function exitLite() {
    if (!lite) { return; }
    lite = false;
    R.lite = 0;
    R.pxBudget = 6;
    liteStable = 0;
    try {
      if (D && D.documentElement && D.documentElement.classList) {
        D.documentElement.classList.remove('perf-lite');
      }
    } catch (e) { /* ignore */ }
    R.liteReason = 'recovered';
  }

  /* WebGL 上下文丢失是显存被回收最硬的证据（浏览器主动丢弃了 GPU 资源）。 */
  (function watchContextLoss() {
    if (!D || typeof D.addEventListener !== 'function') { return; }
    D.addEventListener('webglcontextlost', function (ev) {
      try {
        if (ev && ev.target && ev.target.tagName === 'CANVAS') {
          enterLite('webglcontextlost');
        }
      } catch (e) { /* ignore */ }
    }, true);
  })();

  function capStep() {
    var cap = dprCap();
    var i = DPR_STEPS.length - 1;
    while (i > 0 && DPR_STEPS[i] > cap + 0.001) { i--; }
    return i;
  }

  function fireResize() {
    var ev = null;
    try {
      ev = new Event('resize');
    } catch (e1) {
      try {
        ev = D.createEvent('Event');
        ev.initEvent('resize', false, false);
      } catch (e2) {
        ev = null;
      }
    }
    if (!ev) { return; }
    try { W.dispatchEvent(ev); } catch (e3) { R.errors++; }
  }

  function countTicks() {
    var n = 0, k;
    for (k in ticks) { if (Object.prototype.hasOwnProperty.call(ticks, k)) { n++; } }
    return n;
  }

  /* ---- hz estimation ----------------------------------------------------- */
  function lockHz() {
    var s = hzSamples.slice().sort(function (a, b) { return a - b; });
    var med = s[Math.floor(s.length / 2)];
    if (!(med > 0)) { return; }
    var measured = 1000 / med;
    var best = 60, bestD = 1e9, i, d;
    for (i = 0; i < HZ_CANDIDATES.length; i++) {
      d = Math.abs(measured - HZ_CANDIDATES[i]);
      if (d < bestD) { bestD = d; best = HZ_CANDIDATES[i]; }
    }
    R.hz = best;
    R.targetMs = 1000 / best;
    R.budgetMs = R.targetMs * 0.82;
    hzLocked = true;
  }

  /* ---- adaptive resolution ---------------------------------------------- */
  function applyDpr() {
    appliedDpr = R.dpr;
    R.lastDprChange = {
      frame: R.frame,
      dpr: Math.round(R.dpr * 1000) / 1000,
      at: Math.round(R.now)
    };
    fireResize();
  }

  function adapt() {
    var budget = R.budgetMs;
    var cost = R.avgMs;
    var moved = false;

    /* 关键：只测 JS 耗时会漏掉光栅化/合成的开销。
       12 张人像时 JS 只有 2ms，但浏览器每帧要 27ms 画完 —— 只看 cost 会一路加压到 2.0x。
       所以主信号用「实际帧间隔」：统计最近 120 帧里有多少帧明显晚于 vsync。 */
    var n = dtWin.length;
    var lateCount = 0;
    var i;
    for (i = 0; i < n; i++) {
      if (dtWin[i] > R.targetMs * 1.3) { lateCount++; }
    }
    var lateRatio = n ? lateCount / n : 0;
    var intervalMean = mean(dtWin);
    var gapOk = (R.frame - lastChangeFrame) >= CHANGE_GAP;
    var maxStep = capStep();

    /* 掉帧（>20% 的帧晚于 vsync*1.3）或 JS 本身就吃满预算 → 降一档。
       需要连续两轮评估都认为该降，避免单帧抖动引起误判。 */
    var wantDown = (lateRatio > 0.20 || cost > budget);
    var wantUp = (lateRatio < 0.02 && cost < budget * 0.55 && intervalMean <= R.targetMs * 1.06);

    if (wantDown) { downStreak++; upStreak = 0; } else if (wantUp) { upStreak++; downStreak = 0; } else { downStreak = 0; upStreak = 0; }

    if (gapOk && wantDown && downStreak >= 2 && dprStep > 0) {
      dprStep--;
      R.dpr = DPR_STEPS[dprStep];
      lastChangeFrame = R.frame;
      downStreak = 0;
      moved = true;
      saveStep();
      /* 压力大时先用降分辨率解决；连续降两档后开始收人像预算 */
      if (dprStep <= 3 && R.pxBudget > 2) { R.pxBudget--; }
      downSteps++;
      /* 连降 3 档还是压不住 → 判定显存/带宽吃紧，进 lite 彻底回收 */
      if (downSteps >= 3 && !lite) { enterLite('sustained-drop'); }
    } else if (gapOk && wantUp && upStreak >= 3 && dprStep < maxStep) {
      dprStep++;
      R.dpr = DPR_STEPS[dprStep];
      lastChangeFrame = R.frame;
      upStreak = 0;
      moved = true;
      saveStep();
    } else if (wantUp && dprStep >= maxStep && R.pxBudget < 12) {
      /* 已经顶到分辨率上限：把余量转成人像分帧预算 */
      pxGoodStreak++;
      if (pxGoodStreak >= 3) {
        R.pxBudget++;
        pxGoodStreak = 0;
      }
    } else {
      pxGoodStreak = 0;
    }

    R.lateRatio = Math.round(lateRatio * 1000) / 1000;
    R.dprStep = dprStep;

    /* lite 的恢复条件：连续 5 轮都稳定且有余量，且至少待了 1200 帧（10 秒）
       —— 恢复得太急会在压力回来时反复进出，反而更闪。 */
    if (lite) {
      if (lateRatio < 0.02 && cost < budget * 0.5) {
        liteStable++;
        if (liteStable >= 5 && (R.frame - liteSince) > 1200) { exitLite(); }
      } else {
        liteStable = 0;
      }
    } else if (lateRatio < 0.01) {
      /* 长期健康 → 把连降计数清零，避免隔几秒就误判一次 */
      if (R.frame - lastChangeFrame > 600) { downSteps = 0; }
    }

    if (moved && Math.abs(R.dpr - appliedDpr) > 0.001) { applyDpr(); }
  }

  R.setAuto = function (v) {
    R.auto = !!v;
    downStreak = 0;
    upStreak = 0;
    pxGoodStreak = 0;
    return R.auto;
  };

  /* ---- synthetic setInterval tasks (promoted to the pump) ---------------- */
  function runTicks() {
    var k, t;
    for (k in ticks) {
      if (!Object.prototype.hasOwnProperty.call(ticks, k)) { continue; }
      t = ticks[k];
      if (!t || t.busy) { continue; }
      t.busy = true;
      try {
        t.fn.apply(W, t.args);
      } catch (e) {
        R.errors++;
      }
      t.busy = false;
    }
  }

  /* ---- portrait budget --------------------------------------------------- */
  /* Returns the subset of pxLive entries that may be repainted this frame.
     n <= pxBudget  -> every entry (single card page: full 120Hz)
     n >  pxBudget  -> rotating window of pxBudget entries                 */
  R.pxSlice = function (map) {
    var entries = [];
    if (!map || typeof map.forEach !== 'function') { return entries; }
    map.forEach(function (v, k) { entries.push([k, v]); });
    var n = entries.length;
    if (!n) { return entries; }
    var budget = R.pxBudget > 0 ? Math.floor(R.pxBudget) : n;
    if (n <= budget) {
      R.pxCards = n;
      return entries;
    }
    var start = pxCur % n;
    var out = [];
    var i;
    for (i = 0; i < budget; i++) { out.push(entries[(start + i) % n]); }
    pxCur = (start + budget) % n;
    R.pxCards = budget;
    return out;
  };

  R.pxEach = function (map, cb) {
    var s = R.pxSlice(map);
    var i;
    for (i = 0; i < s.length; i++) {
      try { cb(s[i][0], s[i][1]); } catch (e) { R.errors++; }
    }
    return s.length;
  };

  /* pxTick walks pxLive itself; pxStep just keeps it on the pump cadence.
     The per-frame slicing happens inside pxSlice above.                   */
  R.pxStep = function (fn) {
    if (typeof fn !== 'function') { return; }
    try { fn(); } catch (e) { R.errors++; }
  };

  /* ---- subscribers ------------------------------------------------------- */
  R.add = function (fn, id) {
    if (typeof fn !== 'function') { return null; }
    var key = id ? String(id) : ('s' + (subSeq++));
    var i;
    for (i = 0; i < subs.length; i++) {
      if (subs[i].id === key) { subs[i].fn = fn; return key; }
    }
    subs.push({ id: key, fn: fn });
    return key;
  };

  R.remove = function (id) {
    var key = String(id);
    var i;
    for (i = 0; i < subs.length; i++) {
      if (subs[i].id === key) { subs.splice(i, 1); return true; }
    }
    return false;
  };

  R.subscribe = function (fn) { return R.add(fn, null); };

  /* ---- the single pump --------------------------------------------------- */
  function start() {
    if (rafId) { return; }
    if (D.hidden) { return; }
    lastTs = 0;
    rafId = nativeRaf(pump);
  }

  function body(ts) {
    var interval = 0;
    if (lastTs) { interval = ts - lastTs; }
    lastTs = ts;

    var dt = interval;
    if (!(dt >= 0)) { dt = 0; }
    if (dt > 50) { dt = 50; }
    R.dt = dt;
    R.now = ts;

    var t0 = nowFn();

    /* 1. game loops that asked for an animation frame */
    if (rafQ.length) {
      var q = rafQ;
      rafQ = [];
      var i;
      for (i = 0; i < q.length; i++) {
        try { q[i].fn(ts); } catch (e) { R.errors++; }
      }
    }

    /* 2. promoted short setInterval tasks, never more than once a frame */
    runTicks();

    /* 3. explicit subscribers, registration order */
    if (subs.length) {
      var list = subs.slice();
      var j;
      for (j = 0; j < list.length; j++) {
        try { list[j].fn(ts, R); } catch (e) { R.errors++; }
      }
    }

    var cost = nowFn() - t0;
    if (!(cost >= 0)) { cost = 0; }

    R.frame++;
    costWin.push(cost);
    if (costWin.length > WIN) { costWin.shift(); }
    if (interval > 0 && interval < 200) {
      dtWin.push(interval);
      if (dtWin.length > WIN) { dtWin.shift(); }
    }
    if (!hzLocked && interval > 0.5 && interval < 60) {
      hzSamples.push(interval);
      if (hzSamples.length >= WARMUP) { lockHz(); }
    }

    R.avgMs = mean(costWin);
    R.p95Ms = pct(costWin, 0.95);
    R.fps = dtWin.length ? (1000 / mean(dtWin)) : 0;
    if (interval > 0 && interval > R.targetMs * 1.8) { R.dropped++; }

    if (R.auto && (R.frame % EVAL_EVERY) === 0 && R.frame >= ADAPT_AFTER) { adapt(); }
  }

  function pump(ts) {
    rafId = 0;
    try {
      body(ts);
    } catch (e) {
      R.errors++;
    }
    if (D.hidden) {
      lastTs = 0;
      R.dt = 0;
      return;
    }
    /* exactly one pump in flight: start() may have been reached from a
       rAF request during body(), in which case rafId is already set */
    if (!rafId) { rafId = nativeRaf(pump); }
  }

  R.pump = pump;

  /* ---- visibility -------------------------------------------------------- */
  function onVis() {
    if (D.hidden) {
      if (rafId) { nativeCaf(rafId); rafId = 0; }
      lastTs = 0;
      R.dt = 0;
    } else {
      lastTs = 0;
      R.dt = 0;
      start();
    }
  }
  if (typeof D.addEventListener === 'function') {
    D.addEventListener('visibilitychange', onVis, false);
  }

  /* ---- rAF routing: every loop rides the pump ---------------------------- */
  W.requestAnimationFrame = function (cb) {
    if (typeof cb !== 'function') { return 0; }
    var id = 'r' + (rafSeq++);
    rafQ.push({ id: id, fn: cb });
    return id;
  };
  W.cancelAnimationFrame = function (id) {
    if (id === undefined || id === null) { return; }
    var i;
    for (i = 0; i < rafQ.length; i++) {
      if (rafQ[i].id === id) { rafQ.splice(i, 1); return; }
    }
  };

  /* ---- setInterval promotion -------------------------------------------- */
  W.setInterval = function (fn, delay) {
    if (typeof fn === 'function' && typeof delay === 'number' && delay <= 120) {
      var id = tickSeq++;
      ticks[id] = {
        id: id,
        fn: fn,
        args: Array.prototype.slice.call(arguments, 2),
        delay: delay > 0 ? delay : 0,
        busy: false
      };
      R.promoted = (R.promoted || 0) + 1;
      return id;
    }
    return nativeSetInterval.apply(W, arguments);
  };

  W.clearInterval = function (id) {
    if (typeof id === 'number' && Object.prototype.hasOwnProperty.call(ticks, id)) {
      delete ticks[id];
      return;
    }
    return nativeClearInterval.call(W, id);
  };

  /* ---- 手动回收：原生层或调试时可直接调 -------------------------------- */
  R.enterLite = function (why) { enterLite(why || 'manual'); return R.lite; };
  R.exitLite = function () { exitLite(); return R.lite; };

  /* ---- diagnostics ------------------------------------------------------- */
  R.stats = function () {
    return {
      hz: R.hz,
      fps: Math.round(R.fps * 10) / 10,
      avgMs: round2(R.avgMs),
      p95Ms: round2(R.p95Ms),
      dpr: Math.round(R.dpr * 1000) / 1000,
      dprStep: dprStep,
      lite: R.lite ? 1 : 0,
      vramPressure: vramPressure,
      dropped: R.dropped,
      lateRatio: R.lateRatio || 0,
      frame: R.frame,
      budgetMs: round2(R.budgetMs),
      areaBudget: R.areaBudget,
      pxBudget: R.pxBudget,
      pxCards: R.pxCards || 0,
      auto: R.auto ? 1 : 0,
      hidden: D.hidden ? 1 : 0,
      subscribers: subs.length,
      rafQueue: rafQ.length,
      promoted: R.promoted || 0,
      ticks: countTicks(),
      errors: R.errors
    };
  };

  R.probe = function () {
    var s = R.stats();
    s.hz = R.hz;
    s.fps = Math.round(R.fps * 10) / 10;
    s.avgMs = round2(R.avgMs);
    s.p95Ms = round2(R.p95Ms);
    s.dpr = Math.round(R.dpr * 1000) / 1000;
    s.dropped = R.dropped;
    s.subscribers = subs.length;
    try {
      W.console.log('[render-core] hz=' + s.hz +
        ' fps=' + s.fps +
        ' avg=' + s.avgMs + 'ms' +
        ' p95=' + s.p95Ms + 'ms' +
        ' dpr=' + s.dpr +
        ' dropped=' + s.dropped +
        ' subs=' + s.subscribers);
    } catch (e) { /* console may be closed */ }
    return s;
  };

  /* ---- boot -------------------------------------------------------------- */
  /* areaBudget/maxDpr 在 R 初始化时已按移动/桌面定好，这里不要覆盖 */
  R.targetMs = 1000 / R.hz;
  R.budgetMs = R.targetMs * 0.82;
  appliedDpr = R.dpr;

  W.__R = R;

  /* first frame immediately: the hz probe starts collecting right away */
  if (!D.hidden) { start(); }
})();
