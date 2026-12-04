# 抓 100bcards 闪退日志（Windows + adb 版）
#
# 前提：手机开启「开发者选项 → USB 调试」，数据线连电脑，电脑装 platform-tools（adb 在 PATH 里）。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File tools\grab-crash.ps1
#   powershell -ExecutionPolicy Bypass -File tools\grab-crash.ps1 -Serial 1234567890
#
# 产物：dist\logs\100bcards-log-<时间戳>.txt   （直接把这个文件发回来）

param(
    [string]$Serial = '',
    [string]$Package = 'com.hundredbillion.cards',
    [int]$TailLines = 4000
)

$ErrorActionPreference = 'Continue'

$adb = (Get-Command adb -ErrorAction SilentlyContinue).Source
if (-not $adb) {
    $cand = @("$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe",
              'C:\platform-tools\adb.exe',
              'C:\ab\platform-tools\adb.exe')
    foreach ($c in $cand) { if (Test-Path $c) { $adb = $c; break } }
}
if (-not $adb) {
    Write-Host '找不到 adb。装一个 platform-tools：' -ForegroundColor Yellow
    Write-Host '  https://dl.google.com/android/repository/platform-tools-latest-windows.zip'
    Write-Host '  解压后把 platform-tools 目录加进 PATH，或在手机端用 tools\capture-on-phone.sh'
    exit 1
}

$adbArgs = @()
if ($Serial) { $adbArgs += @('-s', $Serial) }

Write-Host "adb: $adb"
& $adb $adbArgs start-server 2>&1 | Out-Null

$devices = & $adb devices
Write-Host '--- 已连接设备 ---'
$devices | Select-Object -Skip 1 | Where-Object { $_ -match '\S' } | ForEach-Object { Write-Host $_ }

if (-not ($devices | Select-Object -Skip 1 | Where-Object { $_ -match "device\s*$" })) {
    Write-Host ''
    Write-Host '没有处于 device 状态的设备：检查 USB 调试授权弹窗 / 换数据线 / 用 -Serial 指定。' -ForegroundColor Yellow
    exit 1
}

$ws = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$logDir = Join-Path $ws 'dist\logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$out = Join-Path $logDir "100bcards-log-$stamp.txt"

function Section($title, [scriptblock]$block) {
    Add-Content -Path $out -Value ''
    Add-Content -Path $out -Value ('=' * 78)
    Add-Content -Path $out -Value "== $title"
    Add-Content -Path $out -Value ('=' * 78)
    try {
        $text = & $block 2>&1 | Out-String
        Add-Content -Path $out -Value $text
    } catch {
        Add-Content -Path $out -Value ("[抓取失败] " + $_.Exception.Message)
    }
}

Set-Content -Path $out -Value "100bcards 崩溃日志  $stamp`n包名: $Package`nadb: $adb"

Section '设备信息' {
    & $adb $adbArgs shell "getprop ro.product.manufacturer; getprop ro.product.model; getprop ro.build.version.release; getprop ro.build.version.sdk; getprop ro.product.cpu.abi; getprop ro.build.type"
}

Section 'WebView 提供方' {
    & $adb $adbArgs shell "dumpsys webviewupdate | head -40"
}

Section '是否安装 / 版本' {
    & $adb $adbArgs shell "dumpsys package $Package | grep -E 'versionName|versionCode|firstInstallTime|lastUpdateTime|flags='"
}

Section '进程状态' {
    & $adb $adbArgs shell "ps -A | grep -i hundredbillion; echo ---; dumpsys activity processes | grep -i -A2 hundredbillion | head -40"
}

Section 'crash buffer（最关键）' {
    & $adb $adbArgs logcat -b crash -d -v threadtime
}

Section 'main/system log 过滤后' {
    & $adb $adbArgs logcat -d -v threadtime -t $TailLines |
        Select-String -Pattern 'hundredbillion|AndroidRuntime|FATAL|chromium|WebView|libc\s*:|DEBUG|tombstone|ActivityManager.*(died|crash)|lowmemorykiller|OutOfMemory'
}

Section 'dropbox 崩溃记录' {
    & $adb $adbArgs shell "dumpsys dropbox --print data_app_crash 2>/dev/null | tail -300"
}

Section 'tombstones（需要 root）' {
    & $adb $adbArgs shell "su -c 'ls -lt /data/tombstones 2>/dev/null | head -10; echo ---; cat \$(ls -t /data/tombstones/tombstone_* 2>/dev/null | head -1) 2>/dev/null | head -120'"
}

Section '应用私有目录里的自写崩溃日志（需要 root）' {
    & $adb $adbArgs shell "su -c 'cat /sdcard/Android/data/$Package/files/crash.txt 2>/dev/null; echo ---; cat /sdcard/Android/data/$Package/files/startup.txt 2>/dev/null'"
}

Section 'logcat 全量尾部（最后 300 行，保底）' {
    & $adb $adbArgs logcat -d -v threadtime -t 300
}

Write-Host ''
Write-Host "日志已写入: $out" -ForegroundColor Green
Write-Host "大小: $((Get-Item $out).Length) 字节 —— 把这个文件发回来即可。"
Write-Host ''
Write-Host '如果只是想复现一次再抓，可以：' -ForegroundColor Cyan
Write-Host "  1) adb logcat -c           # 清空日志"
Write-Host "  2) adb shell am force-stop $Package"
Write-Host "  3) 点开 App，等它闪退"
Write-Host "  4) 再跑一遍本脚本"
