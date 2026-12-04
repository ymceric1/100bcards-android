#!/system/bin/sh
# 抓 100bcards 闪退日志（手机端，无需电脑，需要 root）
#
# 用法（手机上任一终端 App + root）：
#   su -c "sh /sdcard/Download/capture-on-phone.sh"
#
# 产物：/sdcard/Download/100bcards-crash-<时间戳>.txt
#       把这个文件发回来即可（微信/QQ/网盘都行）

PKG=com.hundredbillion.cards
TS=$(date +%Y%m%d-%H%M%S)
OUT=/sdcard/Download/100bcards-crash-$TS.txt

sec() {
  echo ""
  echo "=============================================================="
  echo "== $1"
  echo "=============================================================="
}

{
  echo "100bcards 崩溃日志  $TS"
  echo "包名: $PKG"

  sec "设备信息"
  getprop ro.product.manufacturer
  getprop ro.product.model
  getprop ro.build.version.release
  getprop ro.build.version.sdk
  getprop ro.product.cpu.abi
  getprop ro.build.type
  getprop ro.build.tags

  sec "WebView 提供方"
  dumpsys webviewupdate 2>/dev/null | head -40

  sec "安装信息"
  dumpsys package $PKG 2>/dev/null | grep -E 'versionName|versionCode|firstInstallTime|lastUpdateTime|flags='

  sec "进程状态"
  ps -A 2>/dev/null | grep -i hundredbillion
  echo "---"
  dumpsys activity processes 2>/dev/null | grep -i -A2 hundredbillion | head -40

  sec "crash buffer（最关键）"
  logcat -b crash -d -v threadtime 2>/dev/null

  sec "main log 过滤"
  logcat -d -v threadtime 2>/dev/null | grep -iE 'hundredbillion|AndroidRuntime|FATAL|chromium|WebView|libc *:|DEBUG|tombstone|lowmemorykiller|OutOfMemory' | tail -400

  sec "dropbox 崩溃记录"
  dumpsys dropbox --print data_app_crash 2>/dev/null | tail -300

  sec "tombstones"
  ls -lt /data/tombstones 2>/dev/null | head -10
  echo "--- 最新一条 tombstone 前 150 行 ---"
  LATEST=$(ls -t /data/tombstones/tombstone_* 2>/dev/null | head -1)
  [ -n "$LATEST" ] && head -150 "$LATEST" 2>/dev/null

  sec "应用自写崩溃日志"
  cat /sdcard/Android/data/$PKG/files/crash.txt 2>/dev/null
  echo "--- startup ---"
  cat /sdcard/Android/data/$PKG/files/startup.txt 2>/dev/null

  sec "logcat 尾部 300 行（保底）"
  logcat -d -v threadtime 2>/dev/null | tail -300

} > "$OUT" 2>&1

echo "已写入: $OUT"
echo "大小: $(wc -c < "$OUT" 2>/dev/null) 字节"
echo ""
echo "建议流程："
echo "  1) 先执行: su -c 'logcat -c'"
echo "  2) 执行: am force-stop $PKG"
echo "  3) 打开 App，等它闪退"
echo "  4) 再跑一遍本脚本，把生成的 txt 发回来"
