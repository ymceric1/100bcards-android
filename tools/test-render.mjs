// test-render.mjs — 渲染重构的验收：静态补丁 + 调度器运行时行为
//
// 覆盖：
//   1. game-patches.json 每条在游戏源码里唯一命中
//   2. render-core.js 是 ES5、无语法错误
//   3. 调度器运行时：单 rAF、dt 统计、hz 锁定、rAF 路由、setInterval 提升、
//      自适应 DPR（升 / 降）、人像分帧轮转、后台暂停
//   4. 构建产物：render-core 在游戏脚本之前、10 条补丁标记都在
//   5. perf-120.css 全局合成层约束
import fs from 'node:fs';
import path from 'node:path';

const WS = 'C:\\Windows\\System32\\config\\systemprofile\\Documents\\deepseek-harness\\default-workspace';
const P = (p) => path.join(WS, p);

let pass = 0;
const ok = (m) => { pass++; console.log('PASS ' + m); };
const fail = (m) => { throw new Error('FAIL ' + m); };

/* ============================ 1. 补丁表 ============================ */

const blk = fs.readFileSync(P('100b/blk2.js'), 'utf8');
const spec = JSON.parse(fs.readFileSync(P('tools/game-patches.json'), 'utf8'));
if (!Array.isArray(spec.patches) || spec.patches.length < 8) fail('补丁条数不足');

for (const p of spec.patches) {
  const hits = blk.split(p.find).length - 1;
  const want = p.expect == null ? 1 : p.expect;
  if (hits !== want) fail(`补丁 ${p.id} 命中 ${hits} 次，期望 ${want}`);
  if (!p.replace || typeof p.replace !== 'string') fail(`补丁 ${p.id} 缺 replace`);
  if (!p.why) fail(`补丁 ${p.id} 缺 why`);
}
ok(`补丁表 ${spec.patches.length} 条，全部唯一命中且带说明`);

// 应用补丁后的游戏源码必须仍是合法 JS
let patchedGame = blk;
for (const p of spec.patches) patchedGame = patchedGame.split(p.find).join(p.replace);
const tmpGame = P('tools/_tmp_patched_game.mjs');
fs.writeFileSync(tmpGame, patchedGame, 'utf8');
const { execFileSync } = await import('node:child_process');
try {
  execFileSync(process.execPath, ['--check', tmpGame], { stdio: 'pipe' });
  ok('打补丁后的游戏脚本 node --check 通过');
} finally {
  fs.unlinkSync(tmpGame);
}

/* ============================ 2. render-core 静态 ============================ */

const coreSrc = fs.readFileSync(P('tools/render-core.js'), 'utf8');
if (/=>/.test(coreSrc)) fail('render-core.js 含箭头函数（要求 ES5）');
if (/\blet\s+[A-Za-z_$]/.test(coreSrc)) fail('render-core.js 含 let（要求 ES5）');
if (/`/.test(coreSrc)) fail('render-core.js 含模板字符串（要求 ES5）');
ok('render-core.js 是 ES5（无箭头函数 / let / 模板字符串）');

for (const need of ['window.__R', 'R.add', 'R.remove', 'R.stats', 'R.pxSlice', 'R.pxStep',
                    'idleCapMs', 'miniPerFrame', 'areaBudget', 'R.pump', 'requestAnimationFrame']) {
  if (!coreSrc.includes(need)) fail('render-core.js 缺少 ' + need);
}
ok('render-core.js 暴露的 API 齐全');

/* ============================ 3. 调度器运行时 ============================ */

function bootRuntime(opts) {
  const cfg = Object.assign({ dpr: 3, workMs: 0 }, opts || {});
  let nowVal = 0;
  let nativeQueue = [];
  const listeners = {};
  const events = [];
  const nativeRafCalls = { count: 0 };

  const win = {
    requestAnimationFrame(cb) { nativeRafCalls.count++; nativeQueue.push(cb); return nativeRafCalls.count; },
    cancelAnimationFrame() {},
    performance: { now: () => nowVal },
    devicePixelRatio: cfg.dpr,
    setInterval: () => 12345,
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    addEventListener() {},
    dispatchEvent(ev) { events.push(ev.type); return true; },
    console: { log() {} },
  };
  const doc = {
    hidden: false,
    className: '',
    addEventListener(t, fn) { (listeners[t] || (listeners[t] = [])).push(fn); },
    createEvent() { return { initEvent() {} }; },
  };
  // documentElement：render-core 用 className 拼接 + classList.remove
  doc.documentElement = {
    className: '',
    get classList() {
      const self = this;
      return {
        contains: (c) => (' ' + self.className + ' ').indexOf(' ' + c + ' ') >= 0,
        add: (c) => { if ((' ' + self.className + ' ').indexOf(' ' + c + ' ') < 0) self.className += ' ' + c; },
        remove: (c) => {
          self.className = (' ' + self.className + ' ').split(' ' + c + ' ').join(' ').trim();
        },
        toggle: (c, on) => { on ? self.classList.add(c) : self.classList.remove(c); },
      };
    },
  };

  const prevWindow = globalThis.window;
  const prevDoc = globalThis.document;
  const prevEvent = globalThis.Event;
  const prevPerf = globalThis.performance;

  globalThis.window = win;
  globalThis.document = doc;
  globalThis.performance = win.performance;
  globalThis.Event = class { constructor(t) { this.type = t; } };

  // eslint-disable-next-line no-new-func
  new Function(coreSrc)();

  const R = win.__R;
  if (!R) fail('render-core 没有挂上 window.__R');

  return {
    R, win, doc, events, listeners, nativeRafCalls,
    get now() { return nowVal; },
    setWork(ms) {
      R.add(function () { nowVal += ms; }, 'work');
    },
    frame(ts, workMs) {
      nowVal = ts;
      if (typeof workMs === 'number') nowVal += 0; // 工时为 0，具体由 setWork 注入
      const q = nativeQueue;
      nativeQueue = [];
      for (const cb of q) cb(ts);
      return q.length;
    },
    pending() { return nativeQueue.length; },
    restore() {
      globalThis.window = prevWindow;
      globalThis.document = prevDoc;
      globalThis.Event = prevEvent;
      globalThis.performance = prevPerf;
    },
  };
}

/* --- 3a. 单 rAF：无论多少订阅者，原生 rAF 始终只有一个在飞 --- */
{
  const rt = bootRuntime();
  for (let i = 0; i < 40; i++) rt.R.add(() => {}, 'sub' + i);
  let maxPending = 0;
  for (let i = 1; i <= 30; i++) {
    rt.frame(i * 8.34);
    maxPending = Math.max(maxPending, rt.pending());
  }
  if (maxPending !== 1) fail('原生 rAF 未收敛为单飞，峰值 ' + maxPending);
  ok('单帧泵：40 个订阅者下原生 rAF 始终只有 1 个在飞');
  rt.restore();
}

/* --- 3b. rAF 路由：游戏侧 requestAnimationFrame 在泵内执行 --- */
{
  const rt = bootRuntime();
  let ran = 0, gotTs = -1;
  rt.win.requestAnimationFrame((ts) => { ran++; gotTs = ts; });
  if (ran !== 0) fail('rAF 回调被同步执行了');
  rt.frame(16.7);
  if (ran !== 1) fail('rAF 回调没有在泵内执行，ran=' + ran);
  if (Math.abs(gotTs - 16.7) > 0.001) fail('rAF 时间戳没有透传，got=' + gotTs);
  ok('rAF 路由：游戏回调排队到泵内执行，且拿到真实时间戳');
  rt.restore();
}

/* --- 3c. dt 与 hz 锁定：8.34ms/帧 → 120Hz --- */
{
  const rt = bootRuntime();
  for (let i = 1; i <= 90; i++) rt.frame(1000 + i * 8.34);
  if (rt.R.hz !== 120) fail('hz 未锁到 120，实际 ' + rt.R.hz);
  if (Math.abs(rt.R.fps - 120) > 2) fail('fps 统计不准，实际 ' + rt.R.fps);
  if (Math.abs(rt.R.budgetMs - 8.34 * 0.82) > 0.5) fail('帧预算不对 ' + rt.R.budgetMs);
  ok(`hz 锁定 ${rt.R.hz}Hz / fps=${rt.R.fps.toFixed(1)} / 预算=${rt.R.budgetMs.toFixed(2)}ms`);
  rt.restore();
}

/* --- 3d. 自适应 DPR：吃满帧 → 降；很闲 → 升到上限 --- */
{
  const rt = bootRuntime({ dpr: 3 });
  rt.setWork(14); // 每帧 14ms 的活，预算 6.8ms
  let minDpr = 9;
  for (let i = 1; i <= 1500; i++) {
    rt.frame(1000 + i * 8.34);
    minDpr = Math.min(minDpr, rt.R.dpr);
  }
  if (!(rt.R.dpr < 1.25)) fail('过载时 DPR 没有下降，仍是 ' + rt.R.dpr);
  if (rt.R.dpr < 0.61) fail('DPR 击穿下限 0.62，实际 ' + rt.R.dpr);
  ok(`自适应降档：14ms/帧时 DPR ${1.25} → ${rt.R.dpr.toFixed(2)}（最低 ${minDpr.toFixed(2)}，下限 0.62）`);
  rt.restore();
}
{
  const rt = bootRuntime({ dpr: 3 });
  rt.setWork(0.5);
  for (let i = 1; i <= 2400; i++) rt.frame(1000 + i * 8.34);
  if (rt.R.dpr < 1.85) fail('空闲时 DPR 没有升到上限，实际 ' + rt.R.dpr);
  if (rt.R.dpr > 2.001) fail('DPR 越过 min(devicePixelRatio,2) 上限，实际 ' + rt.R.dpr);
  ok(`自适应升档：0.5ms/帧时 DPR 升到 ${rt.R.dpr.toFixed(2)}（上限 min(3,2)=2）`);
  rt.restore();
}
{
  const rt = bootRuntime({ dpr: 3 });
  let resizes = 0;
  rt.win.addEventListener('resize', () => resizes++);
  rt.setWork(14);
  for (let i = 1; i <= 600; i++) rt.frame(1000 + i * 8.34);
  if (!rt.events.includes('resize')) fail('DPR 变化后没有派发 resize（画布不会重设）');
  ok('DPR 变化会派发 resize，驱动画布按新分辨率重新分配');
  rt.restore();
}

/* --- 3d2. 回归：JS 很便宜但实际掉帧（光栅化慢）时，必须降档而不是升档 --- */
{
  const rt = bootRuntime({ dpr: 3 });
  rt.setWork(1.5); // JS 只花 1.5ms，远低于 6.8ms 预算
  // 但每帧实际间隔 27ms（≈37fps）——模拟软件光栅化/合成吃满
  for (let i = 1; i <= 1200; i++) rt.frame(1000 + i * 27);
  if (!(rt.R.dpr < 1.25)) fail('掉帧时 DPR 没有下降（只测 JS 耗时的老 bug 回归了），实际 ' + rt.R.dpr);
  ok(`掉帧感知：JS 仅 1.5ms 但帧间隔 27ms 时，DPR ${1.25} → ${rt.R.dpr.toFixed(2)}（按 lateRatio 降档）`);
  rt.restore();
}

/* --- 3e. setInterval 提升：≤120ms 挂到泵上，>120ms 走原生 --- */
{
  const rt = bootRuntime();
  let slow = 0, fast = 0;
  const fastId = rt.win.setInterval(() => fast++, 110);
  const slowId = rt.win.setInterval(() => slow++, 60000);
  if (typeof fastId !== 'number') fail('setInterval 返回的不是数字 id');
  if (fast !== 0) fail('提升后的 interval 被同步执行了');
  for (let i = 1; i <= 5; i++) rt.frame(1000 + i * 8.34);
  if (fast !== 5) fail('≤120ms 的 interval 没有每帧执行一次，实际 ' + fast);
  if (slow !== 0) fail('>120ms 的 interval 不该被提升，实际跑了 ' + slow);
  rt.win.clearInterval(fastId);
  const before = fast;
  for (let i = 6; i <= 10; i++) rt.frame(1000 + i * 8.34);
  if (fast !== before) fail('clearInterval 没有生效，仍在执行');
  ok('setInterval：110ms 提升为每帧一次，60s 保持原生，clearInterval 语义正确');
  void slowId;
  rt.restore();
}

/* --- 3f. 人像分帧：20 张卡时轮转覆盖，单张卡时每帧全画 --- */
{
  const rt = bootRuntime();
  const map = new Map();
  for (let i = 0; i < 20; i++) map.set('card' + i, { visible: true });
  const seen = new Set();
  for (let f = 0; f < 20; f++) {
    const slice = rt.R.pxSlice(map);
    if (slice.length > rt.R.pxBudget) fail('单帧切片超过 pxBudget：' + slice.length);
    for (const [k] of slice) seen.add(k);
  }
  if (seen.size !== 20) fail('20 帧内没有轮转覆盖全部 20 张卡，只覆盖 ' + seen.size);
  ok(`人像分帧：20 张卡 / 每帧 ${rt.R.pxBudget} 张，20 帧内全部覆盖（单卡页面则 n<=budget 全画）`);

  const solo = new Map([['only', {}]]);
  const one = rt.R.pxSlice(solo);
  if (one.length !== 1) fail('单卡时应全画，实际 ' + one.length);
  ok('人像分帧：单张卡片时退化为每帧全画（结果页 120fps）');
  rt.restore();
}

/* --- 3g. 后台暂停：hidden 后不再申请帧 --- */
{
  const rt = bootRuntime();
  rt.frame(1000 + 8.34);
  if (rt.pending() !== 1) fail('前台时应有 1 个待执行帧');
  rt.doc.hidden = true;
  (rt.listeners.visibilitychange || []).forEach((fn) => fn());
  rt.frame(1000 + 16.68);
  if (rt.pending() !== 0) fail('后台时仍在申请帧，pending=' + rt.pending());
  rt.doc.hidden = false;
  (rt.listeners.visibilitychange || []).forEach((fn) => fn());
  if (rt.pending() !== 1) fail('回到前台后没有恢复泵');
  ok('可见性：后台停止申请帧，回前台自动恢复');
  rt.restore();
}

/* --- 3h. 运行时旋钮默认值 --- */
{
  const rt = bootRuntime();
  const R = rt.R;
  if (R.idleCapMs !== 0) fail('idleCapMs 默认应为 0（不限制空闲帧率）');
  if (!(R.miniPerFrame >= 2)) fail('miniPerFrame 默认过小');
  if (!(R.areaBudget >= 1100000)) fail('areaBudget 不应低于原手机预算');
  if (!(R.dpr >= 1.0)) fail('初始 dpr 过低');
  ok(`运行时旋钮：idleCap=${R.idleCapMs}ms / miniPerFrame=${R.miniPerFrame} / areaBudget=${R.areaBudget} / dpr=${R.dpr}`);
  rt.restore();
}

/* --- 3h. 显存承压回收（lite） --- */
{
  const rt = bootRuntime({ dpr: 3 });
  // 先跑到一个较高的档位
  rt.setWork(0.5);
  for (let i = 1; i <= 1200; i++) rt.frame(1000 + i * 8.34);
  const before = rt.R.dpr;

  // webglcontextlost 是最硬的显存证据
  (rt.listeners.webglcontextlost || []).forEach((fn) =>
    fn({ target: { tagName: 'CANVAS' } }),
  );
  const after = rt.R.stats();
  if (!after.lite) fail('webglcontextlost 后没有进入 lite');
  if (rt.R.dpr > 1.001) fail('lite 时 DPR 没有降到 1.00，实际 ' + rt.R.dpr);
  if (rt.R.pxBudget !== 2) fail('lite 时 pxBudget 没有降到 2，实际 ' + rt.R.pxBudget);
  if (!rt.doc.documentElement.classList.contains('perf-lite')) fail('html 上没有 perf-lite 类');
  ok(`显存回收：webglcontextlost → DPR ${before.toFixed(2)} → ${rt.R.dpr.toFixed(2)}、pxBudget=2、挂上 perf-lite`);

  // 手动恢复
  rt.R.exitLite();
  if (rt.R.stats().lite) fail('exitLite 后仍在 lite');
  if (rt.doc.documentElement.classList.contains('perf-lite')) fail('exitLite 后 perf-lite 类没移除');
  ok('显存回收：exitLite 能恢复且在 html 上撤掉 perf-lite');
  rt.restore();
}

/* --- 3i. 连降 3 档也会进 lite（不需要 WebGL 丢上下文） --- */
{
  const rt = bootRuntime({ dpr: 3 });
  rt.setWork(14);
  let entered = false;
  for (let i = 1; i <= 3000; i++) {
    rt.frame(1000 + i * 8.34);
    if (rt.R.stats().lite) { entered = true; break; }
  }
  if (!entered) fail('持续过载 3 轮降档后仍没进入 lite');
  ok(`显存回收：持续过载（JS 14ms/帧）最终进入 lite，DPR=${rt.R.dpr.toFixed(2)}`);
  rt.restore();
}

/* ============================ 4. 构建产物 ============================ */

const builtPath = P('android/app/src/main/assets/index.html');
if (fs.existsSync(builtPath)) {
  const built = fs.readFileSync(builtPath, 'utf8');
  const rcAt = built.indexOf('id="render-core"');
  const gameAt = built.indexOf('const NL_TOK=');
  if (rcAt < 0) fail('产物里没有 render-core 注入');
  if (!(rcAt < gameAt)) fail('render-core 没有排在游戏脚本之前');
  ok('产物：render-core 在游戏脚本之前注入');

  const markers = [
    ['fx-unthrottle', 'if(false){fxRaf=requestAnimationFrame(fxLoop);return;}'],
    ['pack-idle', 'window.__R.idleCapMs'],
    ['sky', 'if(true){'],
    ['portrait', "window.__R.pxStep(pxTick)"],
    ['portrait-slice', 'window.__R.pxSlice(pxLive)'],
    ['mini', 'window.__R.miniPerFrame'],
    ['dpr', 'R?R.dpr:(mobileRender?1.25:2)'],
    ['sky-dpr', 'window.__R.dpr*1.15'],
    ['particles', 'window.__R?480'],
  ];
  for (const [name, needle] of markers) {
    if (!built.includes(needle)) fail('产物缺少补丁标记：' + name + ' / ' + needle);
  }
  ok(`产物：${markers.length} 个补丁标记全部落地`);
} else {
  console.log('SKIP 产物检查：assets/index.html 还没生成');
}

/* ============================ 5. 全局 CSS ============================ */

const cssPath = P('tools/perf-120.css');
const css = fs.readFileSync(cssPath, 'utf8');
{
  const open = (css.match(/\{/g) || []).length;
  const close = (css.match(/\}/g) || []).length;
  if (open !== close) fail(`CSS 括号不配平 {=${open} }=${close}`);
  if (/@import/.test(css)) fail('CSS 含 @import');
  if (/url\(/.test(css)) fail('CSS 含外部 url()');
  // display:none 只允许出现在 html.perf-lite（显存承压回收）里，且这些元素都不参与 hidden 语义
  const noneLines = css.split('\n').filter((l) => /display\s*:\s*none/.test(l));
  const badNone = noneLines.filter((l) => !/html\.perf-lite/.test(l));
  if (badNone.length) fail('非 perf-lite 规则用了 display:none：' + badNone[0].slice(0, 80));
  ok(`CSS 禁令：display:none 只出现在 perf-lite（${noneLines.length} 条装饰层回收规则）`);
  const rules = css.split('}').filter((b) => /html\.perf/.test(b));
  if (rules.length < 40) fail('html.perf 规则过少，只有 ' + rules.length);
  ok(`perf-120.css：括号配平、无 @import/url/display:none、${rules.length} 条 html.perf 规则`);

  // 回归：原站 @keyframes sway 同时动 transform 与 --mx（自定义属性 → 每帧重算样式+重绘整卡）。
  // 所有挂了 sway 的 .card-body 变体都必须被 perf-sway 接管，否则对应稀有度的卡会持续闪烁。
  const revealVariants = ['reveal', 'reveal-0', 'reveal-1', 'reveal-2', 'reveal-3', 'reveal-4'];
  for (const v of revealVariants) {
    const needle = `html.perf .card.${v} .card-body{animation:`;
    if (!css.includes(needle)) fail(`缺少 ${v} 的卡面动画接管规则（该稀有度会继续跑 sway 并闪烁）`);
    const line = css.split('\n').find((l) => l.includes(needle));
    if (!/perf-sway/.test(line)) fail(`${v} 的接管规则里没有 perf-sway`);
    if (/(^|[,{ ])sway\s/.test(line.replace(/perf-sway/g, ''))) fail(`${v} 的接管规则里仍残留 sway`);
  }
  if (!css.includes('html.perf .card .card-body{animation:perf-sway')) {
    fail('缺少卡面基础动画接管（.card .card-body → perf-sway）');
  }
  ok(`卡面动画接管：${revealVariants.length} 档 reveal 变体 + 基础态全部改为 perf-sway（不再动 --mx）`);
}

const themePath = P('tools/theme.css');
if (fs.existsSync(themePath)) {
  const theme = fs.readFileSync(themePath, 'utf8');
  if (!theme.includes('html.dark')) fail('theme.css 缺少 html.dark');
  if (!theme.includes('html.wide')) fail('theme.css 缺少 html.wide');
  ok('theme.css：深色（html.dark）与全宽（html.wide）规则存在');
}

console.log(`\n全部通过（${pass} 项）。渲染管线：单 rAF 泵 + 自适应分辨率 + 全动作补帧。`);
