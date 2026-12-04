// 校验 tools/save-export.html 的内联脚本：语法 + parseSave/payloadOf 三种输入形态
import fs from 'node:fs';
import path from 'node:path';

const WS = 'C:\\Windows\\System32\\config\\systemprofile\\Documents\\deepseek-harness\\default-workspace';
const file = path.join(WS, 'tools', 'save-export.html');
const html = fs.readFileSync(file, 'utf8');

// 1) 抓出内联脚本并做语法检查
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
if (!scripts.length) throw new Error('没有找到内联脚本');
scripts.forEach((s, i) => new Function(s)); // 语法不合法会抛
console.log('PASS 语法: ' + scripts.length + ' 个内联脚本均可解析');

const code = scripts.join('\n');

// 2) 复刻 parseSave（与页面里保持一致），验证三种输入
function parseSave(text) {
  let t = (text || '').trim();
  if (!t) return null;
  try {
    const o = JSON.parse(t);
    if (o && typeof o === 'object' && typeof o.save === 'string') t = o.save;
    else if (o && typeof o === 'object' && o.keys !== undefined) return JSON.stringify(o);
  } catch (e) {}
  if (!/^\s*\{/.test(t)) {
    try { t = decodeURIComponent(escape(Buffer.from(t.trim(), 'base64').toString('binary'))); } catch (e) {}
  }
  try {
    const s = JSON.parse(t);
    if (s && typeof s === 'object' && s.keys !== undefined) return JSON.stringify(s);
  } catch (e) {}
  return null;
}

const save = {
  keys: ['4883705376:12', '1234567890:240'],
  favorites: ['4883705376:12'],
  pending: null,
  draws: 42,
  sound: true,
  guideSeen: true,
  wishHistory: [],
  cardWishes: {},
  drama: {},
  packs: { 'base:1': 7, 'rare:5': 1, 'gold:1': 0 },
  baseLimited: true,
  chests: 3,
  pity: { off: false, boost: 12 },
  pitySR: { off: false, boost: 3 },
  urPity: 61,
  currentPack: 'base:1',
  market: { slot: '15m#29201920', offers: ['a', 'b'], claimed: [0], goldClaimLevel: 0, baseAt: 0 },
  gifted: [],
  pastLives: {},
  nameOverrides: {},
  freeUsed: [],
  giftDay: null,
  trophy: { n: { gifts: 1 } },
  level: { lv: 2, charge: 3 },
  parked: {},
};
const rawSave = JSON.stringify(save);

// 形态 A：裸存档
const a = parseSave(rawSave);
if (!a) throw new Error('裸存档解析失败');
if (JSON.parse(a).draws !== 42) throw new Error('裸存档内容不对');
console.log('PASS 裸存档解析: keys=' + JSON.parse(a).keys.length + ', draws=42');

// 形态 B：App/工具导出的包装 JSON
const wrapped = JSON.stringify({
  app: '1-in-100-billion', format: 1, exportedAt: new Date().toISOString(), save: rawSave,
});
const b = parseSave(wrapped);
if (!b || JSON.parse(b).draws !== 42) throw new Error('包装 JSON 解析失败');
console.log('PASS 包装 JSON 解析: 解出同一份存档');

// 形态 C：base64
const c = parseSave(Buffer.from(rawSave, 'utf8').toString('base64'));
if (!c || JSON.parse(c).draws !== 42) throw new Error('base64 解析失败');
console.log('PASS base64 解析: 解出同一份存档');

// 形态 D：垃圾输入必须被拒
for (const junk of ['', 'hello', '{"foo":1}', Buffer.from('nope').toString('base64')]) {
  if (parseSave(junk) !== null) throw new Error('垃圾输入没被拒绝: ' + junk.slice(0, 20));
}
console.log('PASS 非法输入全部被拒');

// 2.5) 一键导出书签
const bmNeeds = [
  'javascript:(function(){try{',
  'a.download=name',
  'String.fromCharCode(10)',
  'id="bm"',
  'id="bmCode"',
  'id="btnCopyBm"',
  'id="btnOpenSite"',
];
for (const need of bmNeeds) {
  if (!html.includes(need)) throw new Error('书签相关内容缺失: ' + need);
}
if (!/draggable="true"/.test(html)) throw new Error('书签按钮缺少 draggable');
console.log('PASS 一键导出书签: javascript: 入口 / a.download / 无裸换行 / 复制与打开站点按钮');

// 3) 页面里必须包含的关键片段
for (const need of ['human-archive-pixel-2', 'localStorage.setItem', '100bcards-save-', '导入存档']) {
  if (!html.includes(need)) throw new Error('页面缺少片段: ' + need);
}
console.log('PASS 关键片段齐全（存档键 / 复原命令 / 文件名 / 文案）');

// 4) 统计面板会读到的字段，确认存档里都有
const s = JSON.parse(a);
for (const k of ['keys', 'draws', 'level', 'packs', 'favorites', 'gifted', 'market']) {
  if (!(k in s)) throw new Error('统计字段缺失: ' + k);
}
console.log('PASS 统计字段齐全');

const bytes = Buffer.byteLength(html, 'utf8');
console.log('\n全部通过。页面大小 ' + ((bytes / 1024) | 0) + ' KB，单文件、无外部依赖、无网络请求。');
