// 把 tools/perf-120.css 合并进 tools/prep-assets.mjs 的注入脚本（幂等）
// 做法：在 var PERF_CSS=[...].join(""); 之后插入 var PERF_CSS_120=<JSON 字符串>;，
//      并把 st.textContent=PERF_CSS 改成 PERF_CSS+PERF_CSS_120。
// CSS 以 JSON 字面量形式嵌进模板字符串，语法安全（会剔除反引号与 ${）。
import fs from 'node:fs';
import path from 'node:path';

const WS = 'C:\\Windows\\System32\\config\\systemprofile\\Documents\\deepseek-harness\\default-workspace';
const cssPath = path.join(WS, 'tools', 'perf-120.css');
const mjsPath = path.join(WS, 'tools', 'prep-assets.mjs');

if (!fs.existsSync(cssPath)) {
  console.error('缺少 ' + cssPath);
  process.exit(1);
}

let css = fs.readFileSync(cssPath, 'utf8');
const before = css.length;
css = css.replace(/`/g, "'").replace(/\$\{/g, '$ {');

let src = fs.readFileSync(mjsPath, 'utf8');

// 1) 去掉上一轮插入的块（幂等）
const marker = 'var PERF_CSS_120=';
const startIdx = src.indexOf(marker);
if (startIdx !== -1) {
  const endIdx = src.indexOf(';', src.indexOf('\n', startIdx) === -1 ? startIdx : src.indexOf('\n', startIdx));
  const lineEnd = src.indexOf('\n', startIdx);
  src = src.slice(0, startIdx) + src.slice(lineEnd + 1);
}

// 2) 找到 PERF_CSS 定义结尾
const perfIdx = src.indexOf('var PERF_CSS=[');
if (perfIdx === -1) {
  console.error('prep-assets.mjs 里找不到 var PERF_CSS=[');
  process.exit(1);
}
const joinIdx = src.indexOf('].join("");', perfIdx);
if (joinIdx === -1) {
  console.error('找不到 PERF_CSS 的 ].join(""); 结尾');
  process.exit(1);
}
const insertAt = joinIdx + '].join("");'.length;

const literal = JSON.stringify(css);
const block = '\n    var PERF_CSS_120=' + literal + ';';
src = src.slice(0, insertAt) + block + src.slice(insertAt);

// 3) perfApply 里拼上
src = src.replace('st.textContent=PERF_CSS;', 'st.textContent=PERF_CSS+PERF_CSS_120;');

// 4) 再兜一次幂等：如果出现两个 PERF_CSS_120 定义，只保留最后一个
const defs = [...src.matchAll(/var PERF_CSS_120=/g)].length;
if (defs > 1) {
  const first = src.indexOf('var PERF_CSS_120=');
  const firstLineEnd = src.indexOf('\n', first);
  src = src.slice(0, first) + src.slice(firstLineEnd + 1);
}

fs.writeFileSync(mjsPath, src, 'utf8');
console.log(JSON.stringify({
  css: { path: cssPath, bytes: before, sanitized: before !== css.length },
  mjs: { path: mjsPath, bytes: Buffer.byteLength(src, 'utf8'), defs: [...src.matchAll(/var PERF_CSS_120=/g)].length },
  applied: src.includes('st.textContent=PERF_CSS+PERF_CSS_120;'),
}, null, 2));
