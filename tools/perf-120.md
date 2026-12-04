# perf-120.css 说明（120Hz 目标）

## 为什么能把 120Hz 跑满
120Hz 只有 8.3ms 一帧。掉帧几乎从来不来自"元素多"，而来自这一帧被塞了 layout、paint 或离屏模糊。
`perf-120.css` 把切换过程能碰到的开销砍成只剩合成（GPU 上改矩阵和 alpha）：

- `main > section { contain: content }` + `#frame>main{contain:paint}`：每个 section 自成布局与绘制边界，
  切 tab 时只重算/重绘进入的那一块，另外 4 个 section 不参与布局，footer 和背景层也不被连带重绘。
- `#frame`、`#sharedDock` 只做 `contain: layout style`（不加 paint，否则会切断 3D 卡片的光晕溢出）。
- 长列表 `contain: paint` + 子项 `content-visibility: auto`：图鉴/奖杯/市场里屏外卡片既不排版也不绘制，
  首屏只需处理真正可见的十几张。
- 背景 blur（`.aura`）、`backdrop-filter`、飞行元素的 `filter` / `box-shadow`、`entry-icon` 的高光扫描动画
  全部关掉或静态化。这些是"每帧重新卷积/重新栅格化"的开销，和元素数量无关，留着就必然吃掉半帧以上。

## 切换为什么不再掉帧
- tab 切换靠 `hidden`：离场 section 立刻带 `[hidden]` 消失，不参与动画；入场用
  `animation: perf-view-in 150ms`，只动 `opacity` 与 `translate3d(0,8px,0)`——两个纯合成属性，
  中途不产生 layout，也不触发 paint。
- 用 `animation` 而不是 `transition`：动画播完浏览器自动收回合成层，不需要常驻 `will-change`，
  不会留一堆永久升层的 section 白占显存；`fill-mode` 保持默认 none，结束即回落到基样式。
- 8px 的位移刻意取小于 1% 视口高：足够读出"轻推"的方向感，又不会让 GPU 每帧采样一大片新像素。
- 弹窗入场上浮 4px + 2% 缩放，同样只走合成；`.level-dialog` 遮罩收到 120ms 线性淡入。
- 按压反馈 90ms（不到 120Hz 的 11 帧），用 `transform`/`opacity` 而不是改 padding 或背景色。

## 参数与理由
| 场景 | 时长 | 缓动 | 理由 |
|---|---|---|---|
| section 进出 | 150ms | `cubic-bezier(.22,.75,.24,1)` | 前段陡→点击即响应，后段缓→收尾不拖泥带水；120Hz 上约 18 帧 |
| 弹窗入场 | 150ms | 同上 | 与页面切换同节奏，开关不打架 |
| 遮罩淡入 | 120ms | linear | 纯 alpha 层，线性最短且无插值过冲 |
| 按压反馈 | 90ms | `ease-out` | 手感即时，且不跨越 8.3ms 帧预算两次以上 |

## 视觉副作用（都可接受）
1. 失去磨砂玻璃：弹窗遮罩的 `backdrop-filter` 模糊没了，改成半透明深色底，观感略"实"。
2. `.aura` 光晕不再糊开：改为低透明度径向渐变，SSR/UR 卡的光晕是硬边轮廓而非柔光。
3. 底部 4 个 `.entry` 图标不再有缓慢扫过的高光（原 5.5s 循环）。
4. 飞行中的卡包/宝箱没有投影与滤镜，运动时更"平"，但静止时无差别。
5. 卡片入场位移比原来小（8px），切换从"滑动"变成"轻轻一推"。
6. 星空 canvas 透明度降到 0.55，背景更暗一点，省一层 alpha 填充。

## 安全性
- 全部规则受 `html.perf` 前缀约束，关掉高帧率模式立即整份失效。
- 没有动 `display` / `content-visibility: hidden`，`hidden` 属性的 show/hide 语义完全保持不变。
- `!important` 只用在需要压过 `html.tab-layout #frame>main>section:not(#homeView){animation:none}`
  和覆盖 blur/backdrop-filter 的地方。
