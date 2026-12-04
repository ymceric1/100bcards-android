#!/system/bin/sh
# 抓浏览器里的 100bcards 存档（root，不需要在浏览器里执行任何 JS）
#
# 原理：浏览器的 localStorage 是磁盘上的 leveldb 文件，
#      100bcards.com 的存档键 human-archive-pixel-2 就在里面。
#      用 root 直接把这些文件打包出来，PC 端解析即可，绕过
#      "地址栏 javascript: 在加载中的空文档上被拒绝访问 localStorage" 的问题。
#
# 用法（手机任一终端，root）：
#   su -c "sh /sdcard/Download/dump-browser-storage.sh"
#
# 产物：
#   /sdcard/Download/100bcards-browser-storage-<时间戳>.tar.gz
#   发回来我解析；文件不大（几 MB）。

set -u
TS=$(date +%Y%m%d-%H%M%S)
WORK=/data/local/tmp/bstorage-$TS
OUT=/sdcard/Download/100bcards-browser-storage-$TS.tar.gz
KEY=human-archive-pixel-2

echo "== 扫描已安装应用里的浏览器"
rm -rf "$WORK"; mkdir -p "$WORK"

# pm list packages 列出全部包名（含系统应用，很多 ROM 的浏览器是系统级）
ALL=$(pm list packages 2>/dev/null | sed 's/^package://')
CAND=""
for p in $ALL; do
  case "$p" in
    *browser*|*chrome*|*chromium*|*firefox*|*quark*|*ucmobile*|*ucbrowser*|*mqqbrowser*|*baidu*|*sogou*|*qihoo*|*opera*|*edge*|*brave*|*kiwi*|*lemur*|*vivo*|*bbk*|*miui*|*heytap*|*oppo*|*huawei*|*honor*)
      CAND="$CAND $p";;
  esac
done
echo "  候选包:${CAND:- (无匹配)}"

hit=0
for p in $CAND; do
  for base in "/data/data/$p" "/data/user/0/$p"; do
    [ -d "$base" ] || continue
    # Chromium 系：localStorage 在 app_webview 下；部分 ROM 用别的目录名
    for rel in \
      "app_webview/Default/Local Storage/leveldb" \
      "app_webview/Local Storage/leveldb" \
      "app_webview/Default/Local Storage" \
      "app_webview/Local Storage" \
      "app_webview_0/Default/Local Storage/leveldb" \
      "app_webview_sandbox/Default/Local Storage/leveldb" \
      "files/mozilla" \
      "cache/webview/Default/Local Storage/leveldb"
    do
      d="$base/$rel"
      [ -d "$d" ] || continue
      # 先看这个目录里有没有我们的存档键（leveldb 的 key 是 ASCII，grep -a 能命中）
      if grep -qs -a "$KEY" "$d" 2>/dev/null; then
        tag=$(echo "$p-$rel" | tr '/' '_' | tr -cd 'A-Za-z0-9._-')
        echo "  ★ 命中: $d"
        mkdir -p "$WORK/$tag"
        cp -a "$d/." "$WORK/$tag/" 2>/dev/null
        hit=$((hit+1))
      fi
    done
  done
done

# 兜底：把所有 browser 类应用的 app_webview 目录整个带上（未命中时也有分析价值）
if [ "$hit" = "0" ]; then
  echo "  ! 没有直接命中 key，改为打包所有候选应用的 app_webview/Local Storage（可能较大）"
  for p in $CAND; do
    for base in "/data/data/$p" "/data/user/0/$p"; do
      [ -d "$base/app_webview" ] || continue
      tag=$(echo "$p-appwebview" | tr -cd 'A-Za-z0-9._-')
      mkdir -p "$WORK/$tag"
      cp -a "$base/app_webview/Default/Local Storage/." "$WORK/$tag/" 2>/dev/null || \
      cp -a "$base/app_webview/Local Storage/." "$WORK/$tag/" 2>/dev/null || true
    done
  done
fi

# 顺带把本 App 的历史存档也带上（旧版本的随机端口分区可能在里面）
for base in "/data/data/com.hundredbillion.cards" "/data/user/0/com.hundredbillion.cards"; do
  [ -d "$base" ] || continue
  for rel in "app_webview/Default/Local Storage" "app_webview/Local Storage" "files"; do
    [ -d "$base/$rel" ] || continue
    tag=$(echo "100bcards-$rel" | tr '/' '_' | tr -cd 'A-Za-z0-9._-')
    mkdir -p "$WORK/$tag"
    cp -a "$base/$rel/." "$WORK/$tag/" 2>/dev/null || true
  done
  hit=$((hit+1))
done

SIZE=$(du -sk "$WORK" 2>/dev/null | awk '{print $1}')
echo "== 待打包: ${SIZE:-?} KB, 命中 $hit 处"

cd /data/local/tmp
tar -czf "$OUT" "$(basename "$WORK")" 2>/dev/null || {
  tar -cf "$OUT.tar" "$(basename "$WORK")"
  OUT="$OUT.tar"
}
rm -rf "$WORK"

echo ""
echo "完成: $OUT"
echo "大小: $(ls -l "$OUT" 2>/dev/null | awk '{print $5}') 字节"
echo ""
echo "提示："
echo "  · 这个包只含 localStorage 数据库文件，不含任何账号/密码"
echo "  · 把这个 tar.gz 发回来，我解析出 human-archive-pixel-2 再转成备份 JSON"
