// 校验注入脚本：从 assets/index.html 抽出 <script id="app-tweaks"> 与 native-bridge，
// 在最小 DOM 桩上跑一遍，确认 1) 语法合法 2) 时间加速真的生效 3) 设置面板能挂载且只有三个主按钮
// 4) 市场区域内的点击不弹提示 5) 手动「刷新市场」不受领完限制。
import fs from 'node:fs';
import path from 'node:path';

const WS = 'C:\\Windows\\System32\\config\\systemprofile\\Documents\\deepseek-harness\\default-workspace';
const html = fs.readFileSync(path.join(WS, 'android', 'app', 'src', 'main', 'assets', 'index.html'), 'utf8');

function grab(id) {
  const re = new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>');
  const m = html.match(re);
  if (!m) throw new Error('missing script #' + id);
  return m[1];
}

const tweaks = grab('app-tweaks');
const bridge = grab('native-bridge');

// --- 语法检查 ---
new Function(tweaks);
new Function(bridge);
console.log('PASS 语法: native-bridge / app-tweaks 均可解析');

// --- 已删除项不得残留 ---
for (const bad of ['twFix', 'twUnlock', 'unlockAll', 'unlockDock', 'watchDock', 'resetMarket', '修复市场']) {
  if (tweaks.includes(bad)) throw new Error('面板残留已删除项: ' + bad);
}
console.log('PASS 删除项: twFix / twUnlock / unlockAll / unlockDock / watchDock / resetMarket 均无残留');

// --- 最小 DOM 桩 ---
const store = new Map();
const listeners = {};
function makeClassList(el) {
  const set = new Set();
  const sync = () => { el.className = [...set].join(' '); };
  return {
    add(...c) { c.forEach((x) => set.add(x)); sync(); },
    remove(...c) { c.forEach((x) => set.delete(x)); sync(); },
    contains(c) { return set.has(c); },
    toggle(c, force) {
      const on = force === undefined ? !set.has(c) : !!force;
      if (on) set.add(c); else set.delete(c);
      sync();
      return on;
    },
    get value() { return [...set].join(' '); },
    _set: set,
  };
}
function makeEl(tag) {
  const el = {
    tagName: (tag || 'div').toUpperCase(),
    children: [],
    style: {},
    dataset: {},
    attributes: {},
    textContent: '',
    innerHTML: '',
    className: '',
    id: '',
    type: '',
    value: '',
    open: false,
    setAttribute(k, v) { this.attributes[k] = v; },
    getAttribute(k) { return this.attributes[k]; },
    appendChild(c) { this.children.push(c); return c; },
    insertBefore(c) { this.children.unshift(c); return c; },
    insertAdjacentHTML() {},
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
    addEventListener(t, f) { (this._ev ||= {})[t] = f; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    close() { this.open = false; },
    showModal() { this.open = true; },
    getBoundingClientRect() { return { width: 40, height: 40, x: 0, y: 0 }; },
  };
  el.classList = makeClassList(el);
  return el;
}
const dialog = makeEl('dialog');
const dialogTitle = makeEl('h2');
const dialogBody = makeEl('div');
const nav = makeEl('nav');
nav.className = 'tools';
const marketBtn = makeEl('button'); marketBtn.id = 'marketButton'; marketBtn.hidden = true;
const giftBtn = makeEl('button'); giftBtn.id = 'giftButton'; giftBtn.hidden = true;
const homeEntries = makeEl('div'); homeEntries.className = 'home-entries';
const footLeft = makeEl('div'); footLeft.className = 'foot-left';

// 面板按钮是 innerHTML 生成的，桩里按 innerHTML 中出现的 id 惰性造元素并缓存，
// 这样 panel() 里的 on(id, fn) 能真的绑上 click。
const panelEls = new Map();
function panelEl(id) {
  if (panelEls.has(id)) return panelEls.get(id);
  if (!String(dialogBody.innerHTML).includes('id="' + id + '"')) return null;
  const el = makeEl('button');
  el.id = id;
  el.textContent = '';
  panelEls.set(id, el);
  return el;
}

function findById(id) {
  const stack = [...(nav.children || []), ...((documentStub.body && documentStub.body.children) || [])];
  while (stack.length) {
    const el = stack.shift();
    if (!el) continue;
    if (el.id === id) return el;
    if (el.children) stack.push(...el.children);
  }
  return null;
}

const documentStub = {
  readyState: 'complete',
  documentElement: makeEl('html'),
  addEventListener(t, f) { (listeners[t] ||= []).push(f); },
  dispatchEvent(e) { (listeners[e.type] || []).forEach((f) => f(e)); return true; },
  getElementById(id) {
    if (id === 'marketButton') return marketBtn;
    if (id === 'giftButton') return giftBtn;
    const f = findById(id);
    if (f) return f;
    if (id === 'dialog') return dialog;
    if (id === 'dialogTitle') return dialogTitle;
    if (id === 'dialogBody') return dialogBody;
    const p = panelEl(id);
    if (p) return p;
    return null;
  },
  querySelector(sel) {
    if (sel.includes('nav.tools')) return nav;
    if (sel.includes('foot-left')) return footLeft;
    if (sel.includes('home-entries')) return homeEntries;
    return null;
  },
  createElement(tag) { return makeEl(tag); },
  querySelectorAll() { return []; },
  body: makeEl('body'),
};

const windowStub = { addEventListener() {}, __fake: true };
globalThis.window = windowStub;
globalThis.document = documentStub;
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.setTimeout = (f) => { try { f(); } catch (e) {} return 0; };
globalThis.setInterval = () => 0;
globalThis.clearInterval = () => {};
globalThis.clearTimeout = () => {};
globalThis.MutationObserver = class { constructor() {} observe() {} disconnect() {} };
globalThis.location = { reload() { windowStub.__reloaded = true; } };
globalThis.FileReader = class { readAsDataURL() { this.onload && this.onload(); } };

const realNow = Date.now.bind(Date);
const STEP = 15 * 60 * 1000;

// 每次执行脚本后只保留这一次实例的全局 click 监听
function runTweaks() {
  listeners.click = [];
  new Function(tweaks)();
  return (listeners.click || []).slice();
}

let clickHandlers = runTweaks();

// --- 断言 1: Date.now 被接管且默认不偏移 ---
if (Math.abs(Date.now() - realNow()) > 50) throw new Error('Date.now 默认偏移不该生效');
console.log('PASS Date.now 接管: 默认偏移 0');

// --- 断言 2: 齿轮按钮挂到左下角 foot-left ---
const gear = footLeft.children[0];
if (!gear || gear.id !== 'tweakButton') throw new Error('未插入设置按钮');
console.log('PASS 设置按钮挂载在左下角 foot-left: #' + gear.id + ' aria=' + gear.getAttribute('aria-label'));

// --- 断言 3: 面板只有三个主按钮，文案严格匹配 ---
gear._ev.click({ preventDefault() {}, stopPropagation() {} });
if (dialogTitle.textContent !== '设置') throw new Error('标题不是 设置: ' + dialogTitle.textContent);
if (!dialog.open) throw new Error('dialog 未打开');
for (const [id, prefix] of [['twSkip', '市场冷却（'], ['twNow', '刷新市场'], ['twPerf', '高帧率模式（']]) {
  const re = new RegExp('id="' + id + '"[^>]*>([^<]*)<');
  const m = dialogBody.innerHTML.match(re);
  if (!m) throw new Error('面板缺少按钮 #' + id);
  if (!m[1].startsWith(prefix)) throw new Error('#' + id + ' 文案不符: ' + m[1]);
  if (id !== 'twNow' && !m[1].endsWith('）')) throw new Error('#' + id + ' 缺省状态括号: ' + m[1]);
  console.log('PASS 面板按钮 #' + id + ' = ' + m[1]);
}
for (const id of ['twExport', 'twImport']) {
  if (!dialogBody.innerHTML.includes('id="' + id + '"')) throw new Error('面板缺少存档按钮 #' + id);
}
console.log('PASS 面板底部保留 导出存档 / 导入存档');

// --- 断言 4: 打开跳过冷却后，货架 2/6 不推进、6/6 推进；市场内点击不弹提示 ---
store.set('100b-tweaks', JSON.stringify({ skipMarket: true }));
delete globalThis.window.__appTweaksInstalled;
Date.now = realNow; // 复位，避免第二实例绑定到已打补丁的 Date.now 造成双重偏移
footLeft.children.length = 0; // 让新实例重新挂一个齿轮
clickHandlers = runTweaks();
const gear2 = footLeft.children[0];
if (!gear2 || gear2.id !== 'tweakButton') throw new Error('第二实例未挂载设置按钮');

function marketSave(claimedCount) {
  const offers = ['a', 'b', 'c', 'd', 'e', 'f'];
  const claimed = [...Array(claimedCount).keys()];
  store.set('human-archive-pixel-2', JSON.stringify({
    keys: [], market: { slot: '15m#1', offers, claimed, baseAt: 0 },
  }));
}
const marketView = makeEl('div'); marketView.id = 'marketView';
const inMarketTarget = { closest: (sel) => (sel === '#marketView' ? marketView : null) };
const outsideTarget = {};
const fire = (target) => clickHandlers.forEach((f) => f({ target }));
const toast = () => documentStub.getElementById('tweakToast');

marketSave(2);
let tA = Date.now(); fire(inMarketTarget); let tB = Date.now();
if (Math.abs(tB - tA) > 50) throw new Error('市场内点击在 2/6 时推进了: ' + (tB - tA));
if (toast()) throw new Error('市场内点击弹了提示: ' + toast().textContent);
console.log('PASS 货架 2/6 + 市场内点击：不推进、不弹提示');

marketSave(6);
tA = Date.now(); fire(inMarketTarget); tB = Date.now();
if (Math.abs(tB - tA - STEP) > 50) throw new Error('市场内 6/6 点击未推进: ' + (tB - tA));
if (toast()) throw new Error('市场内点击弹了提示: ' + toast().textContent);
console.log('PASS 货架 6/6 + 市场内点击：推进 15 分钟且仍不弹提示');

// --- 断言 5: 自动刷新仍受「领完 6 包」限制 ---
marketSave(2);
tA = Date.now(); fire(outsideTarget); tB = Date.now();
if (Math.abs(tB - tA) > 50) throw new Error('没领完就推进了: ' + (tB - tA));
if (!toast() || toast().textContent !== '还剩 4 包') throw new Error('提示文案不符: ' + (toast() && toast().textContent));
console.log('PASS 自动刷新 2/6：不推进，提示「还剩 4 包」');

marketSave(6);
tA = Date.now(); fire(outsideTarget); tB = Date.now();
if (Math.abs(tB - tA - STEP) > 50) throw new Error('领完后没推进 15 分钟: ' + (tB - tA));
console.log('PASS 自动刷新 6/6：推进 15 分钟');

// --- 断言 6: 手动「刷新市场」在 2/6 也立刻推进 ---
marketSave(2);
gear2._ev.click({ preventDefault() {}, stopPropagation() {} });
const nowBtn = documentStub.getElementById('twNow');
if (!nowBtn || !nowBtn._ev || !nowBtn._ev.click) throw new Error('「刷新市场」按钮没有绑定处理');
tA = Date.now(); nowBtn._ev.click({ preventDefault() {}, stopPropagation() {} }); tB = Date.now();
if (Math.abs(tB - tA - STEP) > 50) throw new Error('手动刷新在 2/6 未推进: ' + (tB - tA));
if (!toast() || toast().textContent !== '已刷新') throw new Error('手动刷新提示不符: ' + (toast() && toast().textContent));
console.log('PASS 手动「刷新市场」：货架 2/6 也立刻推进 15 分钟，提示「已刷新」');

// 手动刷新后货架仍是 2/6，自动刷新依旧被拦
tA = Date.now(); fire(outsideTarget); tB = Date.now();
if (Math.abs(tB - tA) > 50) throw new Error('手动刷新后自动刷新绕过了限制: ' + (tB - tA));
console.log('PASS 手动刷新不改写限制：自动刷新仍被 2/6 拦住');

// 没有 market 数据时（首次进市场前）不拦着
store.delete('human-archive-pixel-2');
tA = Date.now(); fire(outsideTarget); tB = Date.now();
if (tB - tA < STEP - 50) throw new Error('无 market 数据时应当放行');
console.log('PASS 无 market 数据：放行（首次进入市场前不拦）');

// --- 断言 7: 深色模式 / 全宽显示 两个新按钮 ---
const evt = () => ({ preventDefault() {}, stopPropagation() {} });
function clickId(id) {
  const el = documentStub.getElementById(id);
  if (!el || !el._ev || !el._ev.click) throw new Error('#' + id + ' 没有绑定处理');
  el._ev.click(evt());
  return el;
}
function btnText(id) {
  const m = dialogBody.innerHTML.match(new RegExp('id="' + id + '"[^>]*>([^<]*)<'));
  return m ? m[1] : null;
}

gear2._ev.click(evt()); // 重绘面板，确保新按钮都在
if (btnText('twDark') !== '深色模式（已关闭）') throw new Error('深色按钮初始文案不符: ' + btnText('twDark'));
if (btnText('twWide') !== '全宽显示（已开启）') throw new Error('全宽按钮初始文案不符: ' + btnText('twWide'));
console.log('PASS 面板新增按钮 #twDark = ' + btnText('twDark') + ' / #twWide = ' + btnText('twWide'));

const root = documentStub.documentElement;
clickId('twDark');
if (!root.classList.contains('dark')) throw new Error('点深色模式后 documentElement 没有 dark 类');
if (btnText('twDark') !== '深色模式（已开启）') throw new Error('深色按钮开启文案不符: ' + btnText('twDark'));
const persistedTheme = JSON.parse(store.get('100b-tweaks') || '{}');
if (persistedTheme.dark !== true) throw new Error('dark 未持久化: ' + store.get('100b-tweaks'));
clickId('twDark');
if (root.classList.contains('dark')) throw new Error('再次点击后 dark 类没有移除');
console.log('PASS 深色模式：点击加 dark、再点移除，状态写入 localStorage');

// wide 默认开启（用来自动消除两侧留白），所以第一次点是把已开的关掉
if (!root.classList.contains('wide')) throw new Error('wide 默认应为开启');
clickId('twWide');
if (root.classList.contains('wide')) throw new Error('点击后 wide 类没有移除');
if (JSON.parse(store.get('100b-tweaks')).wide !== false) throw new Error('wide=false 未持久化');
clickId('twWide');
if (!root.classList.contains('wide')) throw new Error('再次点击后 wide 类没有恢复');
if (JSON.parse(store.get('100b-tweaks')).wide !== true) throw new Error('wide=true 未持久化');
console.log('PASS 全宽显示：默认开启，点击可关可开，状态写入 localStorage');

// 面板顺序：高帧率 → 深色 → 全宽 → 自定义卡牌 → 存档备份
{
  const order = ['twSkip', 'twNow', 'twPerf', 'twDark', 'twWide', 'twCardHead', 'twAddCard', 'twRename', 'twExport', 'twImport'];
  let last = -1;
  for (const id of order) {
    const at = dialogBody.innerHTML.indexOf('id="' + id + '"');
    if (at < 0) throw new Error('面板缺少 #' + id);
    if (at < last) throw new Error('面板顺序错乱于 #' + id);
    last = at;
  }
  if (!dialogBody.innerHTML.includes('ID 1–100000000000，年龄按月（0–1464）')) throw new Error('缺少 ID/年龄说明');
  if (!dialogBody.innerHTML.includes('改名只影响显示')) throw new Error('缺少改名说明');
  if (!/id="twCardBox"[^>]*display:none/.test(dialogBody.innerHTML)) throw new Error('自定义卡牌区块默认应当收起');
  console.log('PASS 面板顺序: 冷却/刷新/高帧率/深色/全宽/自定义卡牌/存档备份，卡牌区块默认收起');
}

// --- 断言 8: 自定义卡牌「添加此卡」 ---
const SAVE_KEY = 'human-archive-pixel-2';
const readSaveOf = () => JSON.parse(store.get(SAVE_KEY) || 'null');
function panelInput(id, value) {
  const el = documentStub.getElementById(id);
  if (!el) throw new Error('面板缺少输入框 #' + id);
  el.value = value;
  return el;
}

store.set(SAVE_KEY, JSON.stringify({ keys: [] }));
panelInput('twCardId', '4883705376');
panelInput('twCardAge', '12');
clickId('twAddCard');
let save = readSaveOf();
if (!save || !Array.isArray(save.keys) || save.keys.indexOf('4883705376:12') < 0) {
  throw new Error('添加此卡未写入 keys: ' + store.get(SAVE_KEY));
}
if (toast().textContent !== '已添加') throw new Error('添加提示不符: ' + toast().textContent);
console.log('PASS 添加此卡: keys 出现 4883705376:12，提示「已添加」');

// 重复添加同 key
clickId('twAddCard');
save = readSaveOf();
if (save.keys.length !== 1) throw new Error('重复添加写了第二份: ' + JSON.stringify(save.keys));
if (toast().textContent !== '已有此卡') throw new Error('重复添加提示不符: ' + toast().textContent);
console.log('PASS 已有此卡: 重复添加不写入，提示「已有此卡」');

// --- 断言 9: 非法 ID / 年龄被拒绝且不写存档 ---
for (const bad of ['abc', '0', '100000000001', '']) {
  store.set(SAVE_KEY, JSON.stringify({ keys: [] }));
  panelInput('twCardId', bad);
  panelInput('twCardAge', '12');
  clickId('twAddCard');
  const after = readSaveOf();
  if (after.keys.length !== 0) throw new Error('非法 ID 被写入存档: ' + bad + ' → ' + JSON.stringify(after.keys));
  if (toast().textContent !== 'ID 无效') throw new Error('非法 ID 提示不符(' + bad + '): ' + toast().textContent);
}
console.log('PASS 非法 ID: abc / 0 / 100000000001 / 空 均提示「ID 无效」且不写存档');

store.set(SAVE_KEY, JSON.stringify({ keys: [] }));
panelInput('twCardId', '4883705376');
panelInput('twCardAge', '1465');
clickId('twAddCard');
if (readSaveOf().keys.length !== 0) throw new Error('越界年龄被写入存档');
if (toast().textContent !== '年龄无效') throw new Error('越界年龄提示不符: ' + toast().textContent);
console.log('PASS 年龄越界 1465: 提示「年龄无效」且不写存档');

// 留空随机
store.set(SAVE_KEY, JSON.stringify({ keys: [] }));
panelInput('twCardId', '4883705376');
panelInput('twCardAge', '');
clickId('twAddCard');
save = readSaveOf();
if (save.keys.length !== 1 || !/^4883705376:\d{1,4}$/.test(String(save.keys[0]))) {
  throw new Error('留空年龄未随机成 4883705376:随机月: ' + JSON.stringify(save.keys));
}
console.log('PASS 留空年龄: 随机生成 ' + save.keys[0]);

// --- 断言 10: 改名写入 nameOverrides ---
store.set(SAVE_KEY, JSON.stringify({ keys: ['4883705376:12'] }));
panelInput('twCardPick', '4883705376:12');
panelInput('twCardName', '新名字');
clickId('twRename');
save = readSaveOf();
if (!save.nameOverrides || save.nameOverrides['4883705376:12'] !== '新名字') {
  throw new Error('改名未写入 nameOverrides: ' + store.get(SAVE_KEY));
}
if (toast().textContent !== '已改名') throw new Error('改名提示不符: ' + toast().textContent);
console.log('PASS 改名: nameOverrides["4883705376:12"] = 新名字，提示「已改名」');

panelInput('twCardName', '这个名字明显超过了二十个字符的限制长度所以必须被拒绝掉');
clickId('twRename');
if (readSaveOf().nameOverrides['4883705376:12'] !== '新名字') throw new Error('超长名字覆盖了旧值');
if (toast().textContent !== '名字太长') throw new Error('超长提示不符: ' + toast().textContent);
console.log('PASS 名字太长: 超 20 字拒绝写入，提示「名字太长」');

// --- 断言 11: 关键常量与站点一致 ---
const blk = fs.readFileSync(path.join(WS, '100b', 'blk2.js'), 'utf8');
for (const [name, re] of [
  ['SHELF_INTERVAL=15min', /SHELF_INTERVAL=15\*60\*1000/],
  ['BASE_CD=5min', /BASE_CD=5\*60\*1000/],
]) {
  if (!re.test(blk)) throw new Error('源码常量不匹配: ' + name);
  console.log('PASS 常量核对: ' + name);
}

console.log('\n全部通过：五按钮面板 / 深色+全宽 / 自定义卡牌 / 手动刷新不限 / 市场内点击不弹提示 / 自动刷新仍受 6 包限制。');
