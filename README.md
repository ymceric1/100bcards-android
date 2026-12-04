# 100bcards-android

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE) [![version](https://img.shields.io/badge/version-1.0.0-informational)](#)

一个完全离线的 Android 单页应用容器：把整站资源打进 APK，用本地服务器承载，WebView 渲染。运行时不联网。

## 功能

- **离线运行** —— 资源全部内置于 APK，本地 `127.0.0.1:47654` 提供服务
- **高帧率渲染** —— 单 rAF 帧泵驱动全部画布，自适应分辨率（9 档量化、掉帧感知、显存承压回收）
- **深色模式 / 全宽显示** —— 独立开关
- **自定义卡牌** —— 按 ID + 年龄添加、给已有卡改名
- **存档导出 / 导入** —— JSON 格式，可换机迁移
- **市场冷却** —— 冷却跳过与手动刷新

## 安装

下载 [Releases](https://github.com/ymceric1/100bcards-android/releases) 里的 APK，允许「安装未知来源应用」即可，无需 Google Play。

- 包名 `com.hundredbillion.cards`
- minSdk 24 / targetSdk 34
- 签名固定，后续版本可直接覆盖升级

## 构建

### 本地（不需要 Android Studio）

```powershell
# 需要 JDK 17 + Android SDK（build-tools 34.0.0、platforms/android-34）
$env:JAVA_HOME  = "C:\path\to\jdk17"
$env:ANDROID_SDK_ROOT = "C:\path\to\sdk"
& scripts\build-apk.ps1
# 产物：dist/100bcards-1.0.0.apk
```

脚本直接调用 `aapt2 / javac / d8 / zipalign / apksigner`，无 Gradle。

### Android Studio / Gradle

用 Android Studio 打开本目录，或 `gradle assembleRelease`。

### GitHub Actions

推送到 `main` 或打 `v*` tag 自动构建，产物在该次运行的 Artifacts 里。

## 设置项

左下角齿轮按钮打开：

| 项 | 说明 |
| --- | --- |
| 市场冷却 | 开启后，货架 6 个包领完，点一下屏幕推进 15 分钟换新 |
| 刷新市场 | 手动立刻刷新，不受「领完」限制 |
| 高帧率模式 | 合成层优化与动效精简，关掉即回到原始观感 |
| 深色模式 | 深色配色，卡面保持浅色 |
| 全宽显示 | 取消内容区 520px 宽度上限 |
| 自定义卡牌 | 按 ID + 年龄加卡；给卡改名（≤20 字） |
| 导出 / 导入存档 | 写进 `Download/100bcards/`，或从文件导入 |

## 目录结构

```
app/src/main/
├── assets/index.html          # 离线站点（单文件）
├── java/com/hundredbillion/cards/
│   ├── MainActivity.java      # WebView 容器、高刷、帧统计
│   ├── LocalServer.java       # 127.0.0.1 静态服务器
│   ├── Bridge.java            # 保存图片、存档导出导入
│   ├── RenderGoneClient.java  # 渲染进程崩溃自恢复
│   ├── CrashHandler.java      # 崩溃堆栈落盘
│   └── FatalScreen.java       # 崩溃可视化
└── res/                       # 图标与字符串

scripts/   构建脚本
tools/     资源生成、注入补丁、测试与发布工具
keystore/  签名密钥
```

## 测试

```bash
node tools/test-render.mjs        # 渲染管线（25 项）
node tools/test-tweaks.mjs        # 设置面板与市场逻辑
node tools/test-save-export.mjs   # 存档工具
```

## 许可

容器层代码以 **GNU General Public License v3.0** 发布，全文见 [LICENSE](LICENSE)。

`app/src/main/assets/index.html` 为打包进 APK 的站点资源，其内容版权不适用本许可。

本项目按「现状」提供，不附带任何担保。
