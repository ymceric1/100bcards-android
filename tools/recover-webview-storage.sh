#!/system/bin/sh
# 抢救旧版本的存档（需要 root）
#
# 背景：1.4.0 及更早版本的本地服务器端口是随机的，而 localStorage 按
#      origin（含端口）隔离 —— 每换一次端口就是另一个存档区。
#      那些旧档其实还在磁盘上，只是页面读不到。本脚本把 WebView 的
#      localStorage 数据库整体打包出来，交给 PC 端解析。
#
# 用法（手机任一终端，root）：
#   su -c "sh /sdcard/Download/recover-webview-storage.sh"
#
# 产物：/sdcard/Download/100bcards-leveldb-<时间戳>.tar.gz
#       把这个文件发回来，我这边解析出存档再转成备份 JSON。

set -e
PKG=com.hundredbillion.cards
TS=$(date +%Y%m%d-%H%M%S)
WORK=/data/local/tmp/100bcards-recover-$TS
OUT=/sdcard/Download/100bcards-leveldb-$TS.tar.gz

echo "== 目标应用: $PKG"
echo "== 临时目录: $WORK"
rm -rf "$WORK"
mkdir -p "$WORK"

found=0
for d in \
  "/data/data/$PKG/app_webview/Default/Local Storage/leveldb" \
  "/data/data/$PKG/app_webview/Local Storage/leveldb" \
  "/data/user/0/$PKG/app_webview/Default/Local Storage/leveldb" \
  "/data/user/0/$PKG/app_webview/Local Storage/leveldb"
do
  if [ -d "$d" ]; then
    echo "== 找到: $d"
    tag=$(echo "$d" | sed 's#/data/##; s#/#_#g')
    mkdir -p "$WORK/$tag"
    cp -a "$d/." "$WORK/$tag/" 2>/dev/null || true
    found=1
  fi
done

# 顺带把 IndexedDB 与 Local Storage 的备份目录也带上（老版本可能放在这里）
for d in \
  "/data/data/$PKG/app_webview/Default/Local Storage" \
  "/data/user/0/$PKG/app_webview/Default/Local Storage"
do
  if [ -d "$d" ]; then
    tag=$(echo "$d" | sed 's#/data/##; s#/#_#g')
    mkdir -p "$WORK/$tag"
    cp -a "$d/." "$WORK/$tag/" 2>/dev/null || true
    found=1
  fi
done

if [ "$found" = "0" ]; then
  echo "!! 没找到 WebView 存储目录，可能应用已被卸载或从未运行过。"
  exit 1
fi

# 应用私有目录里的自动备份（1.5.0 起才有）
for f in "/data/data/$PKG/files/autosave.json" "/data/user/0/$PKG/files/autosave.json"; do
  if [ -f "$f" ]; then
    echo "== 找到 autosave: $f"
    cp -a "$f" "$WORK/" 2>/dev/null || true
  fi
done

echo "== 打包到 $OUT"
cd /data/local/tmp
tar -czf "$OUT" "$(basename "$WORK")" 2>/dev/null || {
  # 某些 ROM 的 busybox tar 不支持 -z
  tar -cf "$OUT.tar" "$(basename "$WORK")"
  OUT="$OUT.tar"
}
rm -rf "$WORK"

echo ""
echo "完成: $OUT"
echo "大小: $(ls -l "$OUT" | awk '{print $5}') 字节"
echo ""
echo "把这个文件发回来即可。另外建议："
echo "  1) 先别卸载 App，卸载会连这些数据一起删掉"
echo "  2) 之后再升级到 1.5.0+，端口固定后存档就不会再乱跑了"
