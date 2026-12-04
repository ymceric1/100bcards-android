# 1 in 100 Billion · Android 离线版

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)  [![version](https://img.shields.io/badge/version-1.0.0-informational)](#)  

把 <https://100bcards.com/>（单文件网页抽卡游戏「1 in 100 Billion」）封装成可安装的 Android 应用。
**完全离线**：网页的 JS / CSS / 字体 / 卡池数据全部内联在一个 7.3MB 的 `index.html` 里，已原样打包进 APK，运行时不需要任何外网连接。

---

## 一、这东西是怎么跑的

```
MainActivity
  └─ LocalServer  (127.0.0.1, 随机端口, 只读 assets/)
       └─ WebView 加载 http://127.0.0.1:PORT/index.html
            ├─ 游戏逻辑全部在页面 JS 里跑
            ├─ 存档：WebView localStorage（键 human-archive-pixel-2）
            └─ 保存图片：window.claude.use('downloads') → AndroidBridge.saveImage()
```

为什么不用 `file://`：

- `http://127.0.0.1` 属于 secure context，`crypto.getRandomValues`、`navigator.clipboard`、canvas 导出的行为跟浏览器一致；
- localStorage 的分区稳定，升级安装不会莫名其妙掉档；
- 应用自身不需要网络权限之外的任何东西，也不会有明文流量风险（`usesCleartextTraffic` 仅对 127.0.0.1 生效）。

## 二、目录结构

```
.
├── .github/workflows/android.yml    # GitHub Actions：push 即出 APK
├── app/
│   ├── build.gradle.kts             # 无任何第三方依赖
│   └── src/main/
│       ├── AndroidManifest.xml
│       ├── assets/index.html        # 7.4MB 离线网页（已剥离统计脚本 + 注入渲染/设置）
│       ├── java/com/hundredbillion/cards/
│       │   ├── MainActivity.java    # WebView 容器、120Hz、Chromeographer 帧统计、存档备份
│       │   ├── LocalServer.java     # 迷你静态服务器（127.0.0.1:47654 固定端口）
│       │   ├── Bridge.java          # 保存卡图到相册、存档导出/导入、文件选择
│       │   ├── RenderGoneClient.java# 渲染进程崩溃自恢复
│       │   ├── CrashHandler.java    # 崩溃堆栈落盘
│       │   └── FatalScreen.java     # 崩溃可视化
│       └── res/mipmap-*/ic_launcher.png
├── keystore/100bcards.jks           # 固定签名密钥（必须随仓库保留）
├── build.gradle.kts
├── settings.gradle.kts
├── gradle.properties
├── gradle/wrapper/gradle-wrapper.properties
├── scripts/
│   ├── build-apk.ps1                # 免 Gradle 手工构建（aapt2/javac/d8/zipalign/apksigner）
│   └── publish.ps1                  # 一键推 GitHub
└── tools/
    ├── render-core.js               # 单帧泵 + 自适应分辨率（注入到 <head>）
    ├── game-patches.json            # 10 条源码精确补丁（解限帧）
    ├── perf-120.css                 # 全局合成层 CSS（v3）
    ├── theme.css                    # 深色模式 / 全宽 / 安全区
    ├── prep-assets.mjs              # 生成 assets/index.html（编辑表 + 保真校验）
    ├── test-render.mjs              # 渲染管线验收（20 项）
    ├── test-tweaks.mjs              # 设置面板 / 市场逻辑验收
    ├── test-save-export.mjs         # 存档工具验收
    ├── save-export.html             # 浏览器存档搬运工具（单文件）
    ├── grab-crash.ps1               # adb 抓崩溃日志
    ├── capture-on-phone.sh          # 手机端（root）抓日志
    └── recover-webview-storage.sh   # 抢救旧版 WebView 存储
```

## 三、构建路线 A：GitHub Actions（推荐，不用装 Android SDK）

1. 新建一个空仓库，把本目录内容推上去：

   ```bash
   git init
   git add .
   git commit -m "feat: 100bcards offline android wrapper"
   git branch -M main
   git remote add origin git@github.com:<你的账号>/100bcards-android.git
   git push -u origin main
   ```

   Windows 上如果没有装 git，也可以先跑 `scripts/publish.ps1`（见文件内说明）。

2. 打开仓库的 **Actions** 页面，`build-apk` 会在 push 后自动运行，约 3～5 分钟。

3. 运行结束后在该次 workflow 页面底部 **Artifacts → 100bcards-apk** 下载 ZIP，里面就是
   `app-release.apk`。

4. 想直接出 Release：打个 tag 再 push，workflow 会自动创建 Release 并挂上 APK。

   ```bash
   git tag v1.0.0 && git push origin v1.0.0
   ```

## 四、构建路线 B：本地 Android Studio / Gradle

用 Android Studio 直接 `Open` 本目录即可（AGP 8.5.2 / Gradle 8.7 / JDK 17 / compileSdk 34）。

命令行：

```bash
# 用本机已装的 gradle（8.7+）
gradle assembleRelease

# 产物
app/build/outputs/apk/release/app-release.apk
```

第一次跑需要 `ANDROID_HOME` 指向已安装 SDK 的位置（或让 Android Studio 生成 `local.properties`）。

## 五、安装

```bash
adb install -r app-release.apk
```

或者把 APK 传到手机上点开安装，首次需要在系统设置里允许「安装未知来源应用」。
这是自签名包，不需要 Google Play，也不需要联网校验。

### 签名与版本更新（重要）

签名密钥固定在仓库里：`keystore/100bcards.jks`，别名 `androiddebugkey`，口令 `android`。

```
证书 SHA-256：4C:37:70:EA:A3:32:63:4D:83:7E:DB:8E:71:A3:2C:9F:D2:82:A0:A7:F1:03:41:1C:F7:71:8D:E7:C9:2E:66:1A
```

- **1.3.0 及之后的所有版本都用这把密钥**，可以直接覆盖安装，存档不动
- 本机构建（`scripts/build-apk.ps1`）与 GitHub Actions（`app/build.gradle.kts` 里的 `signingConfigs.stable`）用的是同一个文件，两条路线出的包可以互相覆盖
- `scripts/build-apk.ps1` 会把 keystore 放在 `keystore/` 而不是 `build/`，因为 `build/` 每次构建都会清空 —— 早期版本正是踩了这个坑：1.2.0 及更早的密钥每次重新生成，签名各不相同，那些版本之间**无法覆盖升级**，只能卸载重装（先在旧版「设置 → 导出存档」备份，装好新版再导入）
- 想换自己的正式签名：改 `keystore/100bcards.jks` 这个文件即可，之后所有版本的指纹随之固定


## 六、应用内行为说明

| 场景 | 表现 |
| --- | --- |
| 抽卡、图鉴、合成、礼物码 | 全部本地执行，无网络请求 |
| 存档 | 存在应用私有目录的 WebView localStorage；**清除应用数据 = 删档**，备份请在系统里用应用备份/迁移 |
| 「保存图片」按钮 | 存到相册 `Pictures/100bcards/card.png`，Toast 提示路径 |
| 长按卡片图 | 同样触发保存 |
| 人物引用出处等站外链接 | 用系统浏览器打开，App 内不加载 |
| 返回键 | 先关弹窗 → 再退一步浏览历史 → 再按一次退出 |
| 音效 | 已关闭「必须用户手势才能播放」的限制，抽卡音乐直接响 |
| **设置（左下角齿轮）** | 市场冷却 / 刷新市场 / 高帧率模式，另有存档导出导入，见第六半节 |
| **底部入口栏** | 已按系统栏 insets 留边，Android 15 强制 edge-to-edge 时「市场/图鉴/奖杯」不会被手势条盖住 |

已知差异：Android WebView 不支持系统分享面板，页面里的「分享」改为「保存图片 + 复制礼物码」，功能等价。

## 六半、设置面板（v1.6.0 起）

首页左下角（`ⓘ` 与语言按钮之间）的齿轮按钮，点开标题为「设置」的面板，三个主按钮：

| 按钮 | 说明 |
| --- | --- |
| **市场冷却（已开启／已关闭）** | 开启后，**货架 6 个包全部领完**，再点一下屏幕就推进 15 分钟换新货架；没领完点击不生效也不打扰 |
| **刷新市场** | 手动立刻推进 15 分钟，**不受「必须领完」限制**，随时可用 |
| **高帧率模式（已开启／已关闭）** | 合成层 / 去模糊 / 静止装饰动画 / 切换过渡优化，见第八节 |

面板底部还有「导出存档」「导入存档」两项（用于备份与换机）。

> 注意两者区别：**只有自动刷新**（随便点屏幕那种）才要求货架清空；手动「刷新市场」是逃生门，任何时候都能按。

面板后面还有 **深色模式（已开启／已关闭）**、**全宽显示（已开启／已关闭）**，以及可折叠的「自定义卡牌」区块。

### 自定义卡牌（v1.7.0）

游戏里每张卡由 `id + age` 唯一确定（存档 `keys` 就是 `["id:age", …]`），所以面板里提供两种操作：

| 操作 | 说明 |
| --- | --- |
| **按 ID 添加** | 填 `ID`（1–100000000000）与 `年龄`（月，0–1464，留空随机），点「添加此卡」写入 `keys` 并重载 |
| **给卡改名** | 从下拉框选一张已有的卡，填新名字（≤20 字），点「改名」写入 `nameOverrides` 并重载 |

改名只影响显示，不改任何数值。所有输入都会校验（非法 ID、越界年龄、重复卡、超长名字都会被拒并给短提示）。

存档格式（可与网页版互通）：

```json
{ "app": "1-in-100-billion", "format": 1, "exportedAt": "...", "save": "<localStorage[human-archive-pixel-2] 的原始字符串>" }
```

导入时也接受「裸存档 JSON」和 base64 两种形式；校验通过后写回 `localStorage` 并重载页面。

### 从浏览器版（100bcards.com）搬存档

`tools/save-export.html` 是一个单文件离线小工具，双击就能用：

1. 在 100bcards.com 打开 Console，粘贴工具里给出的那段代码 → 自动下载 `100bcards-save-*.json` 并复制到剪贴板
2. 回到这个 HTML，把内容粘进第 2 步（或直接拖文件进去），它会校验并显示卡片数 / 抽包数 / 等级 / 存包数 / 市场槽位等摘要
3. 「给 App 用」下载标准备份 JSON → App 里「设置 → 导入存档 → 从文件选择…」
4. 反向搬运：切到「给浏览器用」，复制生成的 `localStorage.setItem('human-archive-pixel-2', '…'); location.reload();`，粘回车即可

工具全部在本机运行，不发任何网络请求；也能识别裸存档与 base64。
自检：`node tools/test-save-export.mjs`。

## 七、渲染管线（v1.8.2：单帧泵 + 自适应分辨率）

这一版不是打补丁，是**重写渲染的驱动方式**。原站有 5 套各自独立的绘制循环，每套都带自己的限帧，这是"卡顿、不连贯"的根因：

| 循环 | 画什么 | 原来的限帧 | 现在 |
| --- | --- | --- | --- |
| `fxLoop` | 全屏粒子 / 光带（`#fx`） | `now-fxLast<30` → 33fps | 每帧 |
| `packFrame` | 卡包 3D（`#pack3d`） | 空闲 `now-drawn<40` → 25fps | 每帧（`idleCapMs=0`） |
| `skyLoop` | 星空（`#sky`） | `++skyFrame%2` → 半速 | 每帧 |
| `pxTick` | 每张卡的像素人像 | `setInterval(...,110)` → 9fps | 挂到泵上 + 分帧预算 |
| `miniLoop` | 货架/托盘小卡包 | 每帧只画 1–2 个 | 每帧 4 个 |

### 7.1 单帧泵（`tools/render-core.js`）

在 `<head>` 里、游戏脚本之前注入，覆写 `requestAnimationFrame`，让**全站只有一条 rAF**：

```js
window.__R = {
  add(fn, id), remove(id),          // 订阅者，按注册顺序串行执行
  pxSlice(map), pxStep(fn),         // 人像分帧预算
  stats(), probe(),                 // hz/fps/avgMs/p95Ms/dpr/dropped/lateRatio
  dpr, areaBudget, idleCapMs, miniPerFrame, auto
}
```

- `dt` 用真实帧间隔，clamp 到 `[0,50]ms`，后台恢复不跳变
- 120 帧滑动窗口统计 `avgMs` / `p95Ms` / `fp`，用前 60 帧的间隔中位数反推屏幕刷新率（锁到 60/90/120/144）
- `setInterval(fn, ≤120ms)` 自动提升到泵上（每帧一次），`clearInterval` 语义保持
- `document.hidden` 时停泵，回前台自动恢复且首帧 `dt=0`

### 7.2 自适应分辨率（关键修正）

第一版只测 **JS 耗时**，实测发现它会在掉帧时继续加压：12 张人像的图鉴页 JS 只花 2ms，但浏览器光栅化要 27ms，于是 `dpr` 一路从 1.65 涨到 2.0，帧率 37fps。

改成以**实际帧间隔**为主信号：

```js
lateRatio = 最近120帧中 (dt > target*1.3) 的比例
lateRatio > 0.20 或 avgMs > budget   → dpr -= 0.06（下限 0.62）
lateRatio < 0.02 且 avgMs < budget*0.55 → dpr += 0.08（上限 min(devicePixelRatio,2)）
```

同一环境下的前后对比：

| | 修复前 | 修复后 |
| --- | --- | --- |
| DPR | 1.65 → 2.0 | 稳定 1.01 |
| FPS | 36.8 | 69.2 |
| 人像预算 | 8 | 自动降到 4 |

`dpr` 变化会派发 `resize`，`sizeFx()` / `sizeSky()` 会自动按新分辨率重新分配画布。

### 7.3 人像分帧

`pxTick` 会遍历所有可见人像 canvas 重绘。20 张卡全画的话是 20 次重绘/帧，120fps 下必崩。所以 `pxSlice(pxLive)` 给每帧一个**轮转窗口**（默认 8 张，随压力自动降到 2、随余量升到 12）：

| 可见卡数 | 每张卡的重绘频率（120Hz 下） |
| --- | --- |
| 1（结果页） | 120Hz |
| 2 | 120Hz |
| 8 | 120Hz |
| 12 | 80Hz |
| 20 | 48Hz |

### 7.4 源码补丁表（`tools/game-patches.json`）

限帧常量在闭包里，外部改不到，所以对离线副本做**逐字节精确替换**，每条必须唯一命中，否则整批失败（防止上游改版后静默打歪）：

```
patch 10 条 → fx-unthrottle / pack-idle-unthrottle / sky-every-frame /
              portrait-on-pump / portrait-loop-budget / portrait-clear-on-pump /
              mini-per-frame / dpr-adaptive / sky-dpr-adaptive / particle-cap-raise
```

`prep-assets.mjs` 已重构成「编辑表」模型：删除、插入、替换统一成 `{start, end, text}`，按内容逐条校验 + 反推原文，比原来的双指针走位更严格。

### 7.5 原生侧（`MainActivity`）

- `preferredDisplayModeId` + `preferredRefreshRate` 双写（部分 ROM 只认其一），同分辨率里取 `>=120Hz` 最高者
- `onResume` 重新申请高刷 + 1.5s 后校验，低于 90Hz 会 `Log.w` 并重试一次
- `Choreographer` 统计原生 vsync 帧率（120 帧窗口），每 5s 拉一次 `__R.stats()` 对比
- 设备最高只有 60Hz 时明确记录 `display max = 60Hz, 120fps target unreachable`
- 存档备份间隔 30s，且先探 `__R.avgMs > 12` 就跳过这一轮，不和渲染抢主线程

### 7.6 抗闪烁（v1.8.2，重要）

闪烁分两批，第二批是「显示卡牌时」的闪烁，根因很具体：

**卡面待机动画 `@keyframes sway` 同时动画 `transform` 与 `--mx`：**

```css
@keyframes sway{
  0%,42%,100%{transform:rotateX(0deg) rotateY(0deg);--mx:130%}
  58%{transform:rotateX(2deg) rotateY(-8deg);--mx:80%}
  80%{transform:rotateX(-1.5deg) rotateY(8deg);--mx:5%}
}
```

`--mx` 喂给 `.card-inner:after` 的 `background-position`（横向流光）。**自定义属性无法交给合成器**，所以整张卡每帧都要重算样式并重绘 —— 3 倍屏上就是持续的卡片抖动/闪烁。

而原站的入场变体是**六种**，每一种都在尾部接 `sway`：

| 变体 | 原动画 |
| --- | --- |
| （无） | `sway` |
| `reveal` | `reveal, sway` |
| `reveal-0`（**N 级卡**） | `rise-in, sway` |
| `reveal-1` | `soft-flip, sway` |
| `reveal-2` | `float-spin, sway` |
| `reveal-3` | `bloom-spin, sway` |
| `reveal-4` | `ur-arrive, sway` |

1.8.1 只覆盖了 `reveal` 一档，N 级卡走的 `reveal-0` 完全没被接管 —— 所以「显示 N 级卡时闪烁」。现在六档 + 基础态全部换成纯 `transform` 的 `perf-sway`：

```css
html.perf .card.reveal-0 .card-body{animation:rise-in 600ms … backwards,perf-sway 9s 600ms … infinite}
```

实测（真实 Chromium，加载游戏原始样式做级联校验）：

```
有 perf：reveal-0 → rise-in, perf-sway ；reveal → reveal, perf-sway ；… ；base → perf-sway
无 perf：reveal-0 → rise-in, sway      ；reveal → reveal, sway      ；… ；base → sway
残留 sway 的变体：[]（零）
```

另外两处一并处理：

| 项 | 问题 | 处理 |
| --- | --- | --- |
| `.card-inner:before` | 纸纹（两层 1px 周期 `repeating-linear-gradient`）叠 `mix-blend-mode: multiply`，把整张卡（含每帧重绘的人像 canvas）拉进独立混合组，每次更新都要对整卡面积重新混合；3 倍屏上还有摩尔纹 | `mix-blend-mode: normal`（纹样只有 3.5% 黑，肉眼几乎无差） |
| `.ur-rays i` | 220vmax 的 `repeating-conic-gradient` + mask，26 秒无限旋转且带 `will-change`，即使容器 `opacity:0` 也一直在合成 | 常态 `animation:none`，只在 `.ur-rays.go`（UR 演出）期间开启 |

**第一批（v1.8.1）**：dpr 连续取值导致反复 resize 重设画布、`content-visibility:auto` + 滚动容器 `contain:paint`、canvas 强制提层 `translateZ(0)` / `contain:strict` / `#pack3d` 的 `contain:paint` —— 全部量化/删除。实测首页静置 6s 与图鉴滚动 5s 的 canvas 重分配次数从 2～4 次降到 **0**。

还有一处本轮撤掉的改动：1.8.0 给 `.card-stack` / `.stack-sheet` 加的 0.6px `translateZ` 分层「防 z-fighting」，在层数多时（N 级卡重复数最多）反而让深度排序来回翻转。已完全交回原站的二维堆叠。

#### 第一批问题对照（v1.8.1 已修）

| 原因 | 表现 | 处理 |
| --- | --- | --- |
| **dpr 连续取值 + 每次调档都 resize** | 每次调档重设 canvas 后备缓冲，那一帧是空白的 → 每秒闪好几次 | dpr 量化成 9 个固定档位（`0.62…2.00`），两次调档至少隔 300 帧，前 4 秒不调；松档位**持久化**到 `localStorage['100b-dpr']`，下次启动直接用 |
| **`content-visibility:auto` + 滚动容器 `contain:paint`** | 列表子项进出视口先空白后补绘；滚动时整块闪白 | 删除。列表只保留 `contain: layout style` |
| **canvas 强制提层 `translateZ(0)` / `contain:strict` / `#pack3d` 的 `contain:paint`** | 每个 canvas 一个合成层（20 张卡=20 层），层重建时先输出空白；`strict` 含 size containment 让全屏 fixed canvas 尺寸推导不稳 | 全部删除。canvas 不再提层也不再裁切，重绘压力交给单帧泵与人像分帧 |

实测（真实 Chromium，`MutationObserver` 计数 canvas 宽高写入次数）：

| 场景 | 1.8.0 | 1.8.1 |
| --- | --- | --- |
| 首页静置 6s | 1 次 resize / 1 次 dpr 变更 / 2 次 canvas 重分配 | **0 / 0 / 0** |
| 图鉴滚动 5s | 2 / 2 / 4 | **0 / 0 / 0** |

### 7.7 显存承压回收（`perf-lite`）

分辨率上限不收紧（真机显存通常够用），只在**真的承压**时回收：

- 触发条件：`webglcontextlost`（浏览器主动丢弃 GPU 资源，最硬的证据），或连续 3 档降分辨率仍压不住
- 回收动作：dpr 落到 `1.00`、人像预算降到 2、`<html>` 挂 `perf-lite` —— 由 CSS 关掉 `#sky`/`#fx` 全屏装饰 canvas、`.rays`/`.beat-pulse`/`.aura`、镭射动画与整屏渐变
- 恢复：连续 5 轮评估都有余量且至少待了 1200 帧（10 秒）才退出，避免反复进出
- 手动接口：`__R.enterLite()` / `__R.exitLite()`，状态见 `__R.stats().lite` 与 `vramPressure`

### 7.8 仍然无法纯合成的部分

CSS 只能限制影响面，绘制本身在 JS/canvas 里：

- `#pack3d` 的 WebGL 撕口光斑、`#fx` / `#sky` 的逐帧 canvas 像素填充
- `.rays` 的 conic-gradient 旋转（依赖自定义属性 `--spin`，每帧重绘，已静态化）
- 长列表 `content-visibility:auto` 首次进入视口的一次性布局
- 一个环境依赖：系统开了「移除动画」（`prefers-reduced-motion: reduce`）时，游戏自己会关掉所有循环


- `WebView.setLayerType(LAYER_TYPE_HARDWARE)` —— 滚动与动画交给 GPU 合成
- `setRendererPriorityPolicy(RENDERER_PRIORITY_IMPORTANT, false)` —— 渲染进程保持前台优先级，不被系统降级
- `setSustainedPerformanceMode(true)` —— 长时间抽卡不因温度墙突然掉帧
- **`preferredDisplayModeId` + `preferredRefreshRate` 双写** —— 前者钉死具体 `Display.Mode`，后者是给 WindowManager 的偏好提示；部分 ROM 只认其中一个，所以两个都设。挑选规则：同分辨率候选中取 `>=120Hz` 的最高者（144Hz 屏就用 144），没有 120+ 才退到兼容 mode 的最高值，并 `Log.w` 记录实际值
- `FLAG_HARDWARE_ACCELERATED`、关掉 WebView 调试通道与系统点击音效

页面侧（注入 `#perf-style` + `<style id="perf-style-120">`，全部规则以 `html.perf` 开头，设置里关掉即整体失效）：

- **切换是本轮重点**：`#frame>main>section` 入场用 150ms `cubic-bezier(.22,.75,.24,1)` 的 `transform+opacity` 动画（120Hz 上约 18 帧），离场的 section 直接 `[hidden]` 不参与动画，避免新旧两页同时合成
- `main>section { contain: content }`、`#frame { contain: layout style }`、`#sharedDock { contain: layout style }` —— 切换只影响自己那块，不牵动整页布局
- 弹窗入场上浮 4px + 2% 缩放（150ms），遮罩 120ms 纯淡入；`backdrop-filter` 全关
- 按压反馈压到 90ms，只动 `transform/opacity`；`.entry-icon:after` 的 5.5s 高光扫描动画静态化
- 去掉 `.aura` 的 `filter: blur()`、飞行卡包/宝箱的 `filter` 与 `box-shadow`（逐帧重栅格化的元凶）
- 图鉴、奖杯、市场格子 `content-visibility: auto` + `contain: paint`
- 禁止 `scroll-behavior: smooth` 抢主线程

> 如果切换动画让你觉得晃，或者某处光晕被 `contain: paint` 裁掉，设置里把「高帧率模式」关掉即回到原站观感。

## 八、深色模式与全宽显示

- **深色模式**：`html.dark` 覆盖 CSS 变量（`--paper #f5eee1→#141320`、`--ink #221b25→#ece7dc`、`--muted`、`--bronze`、`--ivory`…），**卡片卡面刻意保持浅色**（实体卡放在深色桌面上），只反转页面底色与文字；共 56 条 `html.dark` 规则
- **全宽显示（默认开启）**：`html.wide` 取消 `.frame` 的 `max-width:520px`，修掉宽屏手机左右露出深色渐变、看起来像「两边有黑框」的问题；同时把 `--ch` 里的 `100vw` 分量锚到 680px 内容列，卡片不会被拉得过大。窄屏上此项无副作用
- **安全区**：`--safe-b: env(safe-area-inset-bottom, 0px)` 兜底，`#sharedDock` 用 `max(12px, var(--safe-b))`，避免底部 dock 压到手势条

两个开关都在设置面板，状态存在 `localStorage['100b-tweaks']`，与存档分开。

## 九、市场冷却的原理

原站市场是时间驱动的：货架 **每 15 分钟**（`SHELF_INTERVAL`）换 6 个包，免费基础包 **每 5 分钟**（`BASE_CD`）可再领。

源码里 `Date.now()` 只出现在 4 处，全部是 market：

```
marketState(now = Date.now())    // slotKey(now) → 货架槽位
baseLeft(m) = m.baseAt + BASE_CD - Date.now()
tickMarket()                     // 倒计时刷新
领取基础包时 m.baseAt = Date.now()
```

所以注入脚本只做一件事：`Date.now = () => 真实时间 + warp`，`warp` 每次点击 += 15 分钟。
抽卡概率、人物生成、寿命模型都不读时钟，**只影响市场刷新，不影响抽卡结果与存档结构**。
开关状态单独存在 `localStorage['100b-tweaks']`，与存档键 `human-archive-pixel-2` 分开。

自检：`node tools/test-tweaks.mjs`（校验注入语法、设置面板挂载、时间推进量、源码常量是否仍是 15min/5min）。



## 十、更新网页内容

官方页面改版后，重新抓一次即可（需要 node 18+）：

```bash
node tools/prep-assets.mjs
# 会重新生成 app/src/main/assets/index.html（保留自动剥离统计脚本 + 注入原生桥 + 注入设置项）
node tools/make-icons.mjs      # 可选，重画图标
node tools/test-tweaks.mjs     # 可选，校验注入脚本仍然可用
```

> 如果官方改了市场的刷新节奏（例如不再用 `SHELF_INTERVAL=15*60*1000`），
> `test-tweaks.mjs` 最后两条常量断言会失败，改注入脚本里的 `STEP` 即可。

## 十一、许可与权利

### 11.1 本仓库代码：GPLv3

本仓库的容器层代码（`MainActivity` / `LocalServer` / `Bridge` / `CrashHandler` / `FatalScreen` /
`render-core.js` / `game-patches.json` / `perf-120.css` / `theme.css` / `prep-assets.mjs` / 构建脚本与测试）
以 **GNU General Public License v3.0** 发布，全文见 [LICENSE](LICENSE)。

```
Copyright (C) 2026 100bcards-android contributors

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.
```

### 11.2 打包进 APK 的网页内容：不属于本许可

`app/src/main/assets/index.html` 是 <https://100bcards.com/> 的离线副本，
其中的文案、卡面美术、人物数据、抽卡数值与网页代码版权归原作者所有，**不适用 GPLv3**，
本仓库仅因技术原因（离线打包）原样附带。分发本项目构建的 APK 前，请自行确认你获得了原作者的许可。

如果原作者提出异议，删除该文件即可让本仓库退化为一个通用的 WebView 离线容器。

### 11.3 无担保

本项目按「现状」提供，不附带任何明示或暗示的担保。使用本项目的风险由使用者自行承担。
### 11.4 关于仓库里的签名密钥

`keystore/100bcards.jks`（别名 `androiddebugkey`，口令 `android`）是为了让**后续版本能直接覆盖安装**才放进仓库的：
Android 要求同一包名的更新必须用同一把密钥签名。

代价是：任何拿到这个文件的人都能签出「看起来是官方更新」的 APK。如果你只打算自己用，这没问题；
如果要正式分发，请换成你自己的密钥并且**不要**把它开源（在 `app/build.gradle.kts` 的 `signingConfigs` 里指过去即可）。

指纹（SHA-256）：`4C:37:70:EA:A3:32:63:4D:83:7E:DB:8E:71:A3:2C:9F:D2:82:A0:A7:F1:03:41:1C:F7:71:8D:E7:C9:2E:66:1A`
### 11.5 关于 CI 工作流

`.github/workflows/android.yml` 需要 token 具备 `Workflows: write` 权限才能推送，
本项目发布时所用的细粒度 PAT 没有该权限，因此该文件**未随仓库上传**。
需要云构建时：在 GitHub 网页里新建这个文件，把本地的 `.github/workflows/android.yml` 内容粘进去即可（内容见仓库外的同路径文件，或按 README 第三节的两条命令手写）。