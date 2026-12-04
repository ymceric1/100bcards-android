package com.hundredbillion.cards;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Choreographer;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.ValueCallback;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.PrintWriter;
import java.io.StringWriter;

/**
 * 单 Activity 容器：用 127.0.0.1 上的本地静态服务器承载 assets/index.html。
 *
 * 关键点：
 * 1) http://127.0.0.1 属于 secure context，localStorage / canvas / WebAudio 行为与浏览器一致；
 * 2) 用 WindowInsets 给内容加系统栏内边距 —— Android 15+ 强制 edge-to-edge 时，
 *    页面底部的「市场/图鉴/奖杯」导航条不会被系统手势条盖住；
 * 3) 硬件层 + 持续性能模式 + 最高刷新率 display mode，尽量跑满屏幕帧率。
 */
public class MainActivity extends Activity {

    private static final String TAG = "100bcards";
    private static final int BG_COLOR = 0xFF07070D;
    private static final int REQ_PICK_FILE = 1001;

    /** 固定本地端口：localStorage 按 origin(含端口) 隔离，端口一变存档就换了地盘。 */
    private static final int PREFERRED_PORT = 47654;
    private static final String SAVE_KEY = "human-archive-pixel-2";
    private static final String AUTOSAVE = "autosave.json";

    /**
     * 帧率日志总开关。默认关闭：正常使用时不打日志，也不做任何额外 JS 轮询。
     * 排查掉帧时改 true 重编译即可，不进 BuildConfig（本工程没有 buildConfigField 依赖）。
     */
    private static final boolean DEBUG_FRAME_STATS = false;
    /** 原生 vsync 统计的滑动窗口帧数。 */
    private static final int FPS_WINDOW = 120;
    /** 页面统计划拉间隔。 */
    private static final long FRAME_STATS_MS = 5000L;
    /** 存档自动备份间隔：20s 太密，会和渲染抢主线程。 */
    private static final long AUTO_BACKUP_MS = 30000L;
    /** 页面 avgMs 超过这个值视为「正在吃力」，跳过这一轮备份。 */
    private static final double BUSY_AVG_MS = 12.0;
    /** 高刷目标值的判定门槛。 */
    private static final float HIGH_REFRESH_HZ = 90.0f;

    private static final String BACK_JS =
            "(function(){try{"
            + "var d=document.querySelector('dialog[open]');"
            + "if(d){d.close();return 'dialog'}"
            + "if(window.history.length>1){window.history.back();return 'history'}"
            + "}catch(e){}return 'none'})();";

    private WebView webView;
    private LocalServer server;
    private String origin = null;
    private long lastBackAt = 0L;
    private int recoveries = 0;
    private String pickCallback = null;
    private final Handler ui = new Handler(Looper.getMainLooper());

    /** 上一轮挑出来的目标刷新率；0 = 还没算过。 */
    private float targetRefreshRate = 0f;
    /** 上一轮挑出来的 mode id；-1 = 还没算过。 */
    private int bestModeId = -1;
    /** 是否已经往 WindowManager 写过高刷偏好。 */
    private boolean refreshApplied = false;
    /** 1.5s 后的校验重试次数，最多再来一次，避免死循环。 */
    private int refreshRetries = 0;

    /** 原生侧 vsync 帧率（120 帧滑动窗口，单位 hz）。 */
    private volatile float nativeFps = 0f;
    private final long[] frameStamps = new long[FPS_WINDOW];
    private int frameIndex = 0;
    private int frameCount = 0;
    private boolean frameTickerRunning = false;

    private final Runnable autoBackupTask = new Runnable() {
        @Override
        public void run() {
            dumpBackupIfIdle();
            ui.postDelayed(this, AUTO_BACKUP_MS);
        }
    };

    /** 首次设置高刷后 1.5s 校验一次，系统/ROM 可能又把 mode 覆盖回 60Hz。 */
    private final Runnable refreshCheckTask = new Runnable() {
        @Override
        public void run() {
            verifyRefreshRate();
        }
    };

    /** Choreographer：跟 vsync 同步数帧，只做算术，不触碰 View 树。 */
    private final Choreographer.FrameCallback frameTicker = new Choreographer.FrameCallback() {
        @Override
        public void doFrame(long frameTimeNanos) {
            try {
                long now = frameTimeNanos / 1000000L;
                frameStamps[frameIndex] = now;
                frameIndex = (frameIndex + 1) % FPS_WINDOW;
                if (frameCount < FPS_WINDOW) frameCount++;
                if (frameCount >= 2) {
                    int oldest = frameIndex - frameCount;
                    if (oldest < 0) oldest += FPS_WINDOW;
                    long span = now - frameStamps[oldest];
                    if (span > 0L) {
                        nativeFps = (frameCount - 1) * 1000f / span;
                    }
                }
            } catch (Throwable t) {
                Log.w(TAG, "frame tick failed", t);
            }
            if (frameTickerRunning) {
                Choreographer.getInstance().postFrameCallback(this);
            }
        }
    };

    /** 每 5s 拉一次页面 __R.stats()，与原生 nativeFps 一起打成一行 log。 */
    private final Runnable frameStatsTask = new Runnable() {
        @Override
        public void run() {
            pullWebFrameStats();
            if (DEBUG_FRAME_STATS) ui.postDelayed(this, FRAME_STATS_MS);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        CrashHandler.install(this);
        CrashHandler.append(this, CrashHandler.STARTUP_FILE,
                "---- launch " + System.currentTimeMillis()
                        + " device=" + Build.MANUFACTURER + " " + Build.MODEL
                        + " api=" + Build.VERSION.SDK_INT
                        + " webview=" + safeWebViewVersion());

        try {
            setupWindow();
        } catch (Throwable t) {
            Log.w(TAG, "setupWindow failed", t);
        }

        try {
            boot();
        } catch (Throwable t) {
            Log.e(TAG, "boot failed", t);
            CrashHandler.append(this, CrashHandler.STARTUP_FILE, "boot failed:\n" + stack(t));
            showFatal("启动失败", t);
        }
    }

    private void boot() throws Exception {
        final FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(BG_COLOR);
        applySystemBarInsets(root);
        setContentView(root);

        webView = createWebView();
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        configureWebView(webView);

        server = new LocalServer(this, "index.html", PREFERRED_PORT);
        server.start();
        origin = "http://127.0.0.1:" + server.getPort();
        CrashHandler.append(this, CrashHandler.STARTUP_FILE, "serving on " + origin);
        webView.loadUrl(origin + "/index.html");
    }

    private WebView createWebView() {
        WebView view = new WebView(this);
        // release 关掉调试通道：少一层 inspect 桥接，也能省掉调试端口的常驻开销
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
                WebView.setWebContentsDebuggingEnabled(false);
            }
        } catch (Throwable t) {
            Log.w(TAG, "disable webview debugging failed", t);
        }
        view.setBackgroundColor(BG_COLOR);
        // 硬件层：滚动/动画交给 GPU 合成，避免软件重绘掉帧
        view.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        return view;
    }

    /**
     * 给内容区加系统栏内边距。不这么做的话，Android 15+（targetSdk<35 也被强制 edge-to-edge）
     * 会把页面底部那排入口按钮压在导航手势条下面，看起来就像"市场/图鉴没了"。
     */
    private void applySystemBarInsets(final View root) {
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                int top = 0, bottom = 0, left = 0, right = 0;
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        android.graphics.Insets bars = insets.getInsets(
                                WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                        top = bars.top;
                        bottom = bars.bottom;
                        left = bars.left;
                        right = bars.right;
                    } else {
                        top = insets.getSystemWindowInsetTop();
                        bottom = insets.getSystemWindowInsetBottom();
                        left = insets.getSystemWindowInsetLeft();
                        right = insets.getSystemWindowInsetRight();
                    }
                } catch (Throwable t) {
                    Log.w(TAG, "insets failed", t);
                }
                v.setPadding(left, top, right, bottom);
                return insets;
            }
        });
    }

    /*
     * 为什么 120Hz 要 preferredDisplayModeId + preferredRefreshRate 双管齐下：
     * preferredDisplayModeId 是「我要这个具体 mode」，由 DisplayManager 按 mode id 精确匹配，
     * 但部分 ROM（尤其厂商魔改的 WM）在 addView 之后会重新挑 mode，把 id 覆盖回去；
     * preferredRefreshRate 是给 WindowManager 的「偏好提示」，只表达想要多快，不绑定具体 mode，
     * 另一批 ROM 只认这个字段而忽略 mode id。
     * 两个一起设、冲突时以 mode id 为准（AOSP: modeId 有效时忽略 refreshRate），覆盖两类实现，
     * 所以这里同时赋 best.getRefreshRate() 和 best.getModeId()。
     */
    private void setupWindow() {
        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // 保险：显式要求硬件加速，避免个别 ROM 上 WebView 掉到软件合成路径
        w.addFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            w.setStatusBarColor(BG_COLOR);
            w.setNavigationBarColor(BG_COLOR);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            w.setStatusBarContrastEnforced(false);
            w.setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // 明确要求「内容不延伸到系统栏下面」，与上面的 insets 处理双保险
            w.setDecorFitsSystemWindows(true);
            WindowInsetsController c = w.getInsetsController();
            if (c != null) {
                c.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            int flags = w.getDecorView().getSystemUiVisibility();
            flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            w.getDecorView().setSystemUiVisibility(flags);
        }
        enableHighRefreshRate();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try {
                w.setSustainedPerformanceMode(true);
            } catch (Throwable ignored) {
            }
        }
    }

    /**
     * 选屏幕支持的最高刷新率模式（90/120/144Hz 设备不再被锁 60Hz）。
     *
     * 策略：只在「分辨率与当前 mode 一致」的候选里挑 —— 优先挑 >=120Hz 里最高的那个；
     * 一个都没有时退回全部兼容 mode 里刷新率最高的（90Hz 屏也有收益）。
     * 选中后同时写 preferredDisplayModeId（钉死 mode）和 preferredRefreshRate（WM 偏好提示）。
     */
    private void enableHighRefreshRate() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        try {
            android.view.Display display = getWindowManager().getDefaultDisplay();
            if (display == null) return;
            android.view.Display.Mode current = display.getMode();

            android.view.Display.Mode[] modes = null;
            try {
                modes = display.getSupportedModes();
            } catch (Throwable t) {
                // 个别 ROM 的 getSupportedModes() 会抛 UnsupportedOperationException
                Log.w(TAG, "getSupportedModes unsupported", t);
            }
            if (modes == null || modes.length == 0) return;

            android.view.Display.Mode bestHigh = null;   // >=120Hz 里最高
            android.view.Display.Mode bestAny = current; // 兼容 mode 里最高
            float maxSupported = 0f;                     // 设备全部 mode 里的最高值
            for (int i = 0; i < modes.length; i++) {
                android.view.Display.Mode mode = modes[i];
                if (mode == null) continue;
                try {
                    // 分辨率/密度与当前 mode 不同的候选直接跳过，避免切到低分辨率模式
                    if (current != null && (mode.getPhysicalWidth() != current.getPhysicalWidth()
                            || mode.getPhysicalHeight() != current.getPhysicalHeight())) {
                        continue;
                    }
                    if (mode.getPhysicalWidth() <= 0 || mode.getPhysicalHeight() <= 0) continue;
                    float rate = mode.getRefreshRate();
                    if (rate <= 0f) continue;
                    if (rate > maxSupported) maxSupported = rate;

                    if (rate > bestAny.getRefreshRate() + 0.01f) bestAny = mode;
                    if (rate >= 120.0f - 0.01f
                            && (bestHigh == null || rate > bestHigh.getRefreshRate() + 0.01f)) {
                        bestHigh = mode;
                    }
                } catch (Throwable t) {
                    Log.w(TAG, "inspect mode failed", t);
                }
            }

            // 同分辨率里没有高刷候选时，再全量看一遍，判断是不是「设备本身就只有 60Hz」
            if (maxSupported <= 0f) {
                for (int i = 0; i < modes.length; i++) {
                    try {
                        if (modes[i] != null && modes[i].getRefreshRate() > maxSupported) {
                            maxSupported = modes[i].getRefreshRate();
                        }
                    } catch (Throwable ignored) {
                    }
                }
            }
            if (maxSupported > 0f && maxSupported < HIGH_REFRESH_HZ) {
                // 系统里根本不存在高刷 mode（或在设置里被关掉了），再设也没用
                Log.i(TAG, "display max = " + maxSupported + "Hz, 120fps target unreachable");
            }

            android.view.Display.Mode best = bestHigh != null ? bestHigh : bestAny;
            if (best == null) return;
            float target = best.getRefreshRate();
            targetRefreshRate = target;
            bestModeId = best.getModeId();

            float currentRate = current != null ? current.getRefreshRate() : 0f;
            boolean onTarget = Math.abs(currentRate - target) <= 0.5f;
            if (onTarget && refreshApplied) {
                // 已经钉在目标 mode 上：只把偏好重述一次（ROM 在 resume 时会回落到 60Hz）
                reassertRefresh();
                Log.i(TAG, "refresh rate keep " + currentRate + "Hz");
                return;
            }

            writeRefreshMode();
            refreshApplied = true;
            Log.i(TAG, "refresh rate -> " + target + "Hz (modeId=" + best.getModeId() + ")");
            // 设了 120 但没拿到，说明系统温控/省电给了别的 mode，留一条 warn 便于排查
            if (target < 120.0f - 0.01f) {
                Log.w(TAG, "120Hz unavailable, best supported refresh=" + target + "Hz");
            }
            scheduleRefreshCheck(1500L);
        } catch (Throwable t) {
            Log.w(TAG, "refresh rate switch failed", t);
        }
    }

    /** 把 targetRefreshRate / bestModeId 写进窗口属性（mode id 优先，refreshRate 兜底）。 */
    private void writeRefreshMode() {
        if (bestModeId < 0 || targetRefreshRate <= 0f) return;
        WindowManager.LayoutParams lp = getWindow().getAttributes();
        lp.preferredDisplayModeId = bestModeId;
        lp.preferredRefreshRate = targetRefreshRate;
        getWindow().setAttributes(lp);
    }

    /** onResume 路径上的「重述」：属性没变就什么都不写，省一次 WM 事务。 */
    private void reassertRefresh() {
        try {
            if (bestModeId < 0 || targetRefreshRate <= 0f) return;
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            if (lp.preferredDisplayModeId == bestModeId
                    && Math.abs(lp.preferredRefreshRate - targetRefreshRate) <= 0.5f) {
                return;
            }
            writeRefreshMode();
            Log.i(TAG, "refresh rate re-assert -> " + targetRefreshRate + "Hz (modeId=" + bestModeId + ")");
        } catch (Throwable t) {
            Log.w(TAG, "re-assert refresh failed", t);
        }
    }

    private void scheduleRefreshCheck(long delayMs) {
        ui.removeCallbacks(refreshCheckTask);
        ui.postDelayed(refreshCheckTask, delayMs);
    }

    /**
     * 1.5s 后校验：WindowManager 可能已经被 ROM / 省电模式改回 60Hz。
     * 明显低于 90Hz 且目标是高刷时再设置一次；最多重试一轮，避免和系统互相拉扯。
     */
    private void verifyRefreshRate() {
        try {
            if (isFinishing()) return;
            android.view.Display display = getWindowManager().getDefaultDisplay();
            if (display == null) return;
            float actual = display.getRefreshRate();
            if (targetRefreshRate >= HIGH_REFRESH_HZ - 0.01f && actual < HIGH_REFRESH_HZ) {
                if (refreshRetries < 1) {
                    refreshRetries++;
                    Log.w(TAG, "refresh rate fell back to " + actual + "Hz (target="
                            + targetRefreshRate + "Hz), re-applying");
                    writeRefreshMode();
                    scheduleRefreshCheck(1500L);
                } else {
                    Log.w(TAG, "refresh rate stuck at " + actual + "Hz after retry");
                }
            } else {
                Log.i(TAG, "refresh rate verified " + actual + "Hz (target=" + targetRefreshRate + "Hz)");
            }
        } catch (Throwable t) {
            Log.w(TAG, "verify refresh failed", t);
        }
    }

    /* ---------------- 原生 vsync 帧率统计 ---------------- */

    private void startFrameStats() {
        if (frameTickerRunning) return;
        if (Looper.myLooper() != Looper.getMainLooper()) return;
        frameTickerRunning = true;
        try {
            Choreographer.getInstance().postFrameCallback(frameTicker);
        } catch (Throwable t) {
            frameTickerRunning = false;
            Log.w(TAG, "start frame stats failed", t);
            return;
        }
        if (DEBUG_FRAME_STATS) {
            ui.removeCallbacks(frameStatsTask);
            ui.postDelayed(frameStatsTask, FRAME_STATS_MS);
        }
    }

    private void stopFrameStats() {
        frameTickerRunning = false;
        ui.removeCallbacks(frameStatsTask);
        try {
            Choreographer.getInstance().removeFrameCallback(frameTicker);
        } catch (Throwable ignored) {
        }
    }

    /** 拉一次 window.__R.stats()，和 nativeFps 合成一行 log。只在 DEBUG_FRAME_STATS 下执行。 */
    private void pullWebFrameStats() {
        final WebView view = webView;
        if (!DEBUG_FRAME_STATS || view == null) return;
        String js = "(function(){try{return JSON.stringify(window.__R?window.__R.stats():null)}catch(e){return null}})();";
        try {
            view.evaluateJavascript(js, new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    String json = unquote(value);
                    if (json == null || "null".equals(json) || json.length() == 0) {
                        Log.i(TAG, frameLine("n/a", "0", "0", "0"));
                        return;
                    }
                    String fps = "0", avg = "0", p95 = "0", dpr = "0";
                    try {
                        Object parsed = new org.json.JSONTokener(json).nextValue();
                        if (parsed instanceof org.json.JSONObject) {
                            org.json.JSONObject o = (org.json.JSONObject) parsed;
                            fps = fmt(o.optDouble("fps", 0d), 1);
                            avg = fmt(o.optDouble("avgMs", 0d), 2);
                            p95 = fmt(o.optDouble("p95Ms", 0d), 2);
                            dpr = fmt(o.optDouble("dpr", 0d), 2);
                        }
                    } catch (Throwable t) {
                        Log.w(TAG, "parse frame stats failed", t);
                    }
                    Log.i(TAG, frameLine(fps, avg, p95, dpr));
                }
            });
        } catch (Throwable t) {
            Log.w(TAG, "pull frame stats failed", t);
        }
    }

    private String frameLine(String webFps, String avg, String p95, String dpr) {
        return "frame: native=" + fmt(nativeFps, 1) + "hz"
                + " web=" + webFps + "fps"
                + " avg=" + avg + "ms"
                + " p95=" + p95 + "ms"
                + " dpr=" + dpr;
    }

    private static String fmt(double v, int digits) {
        return String.format(java.util.Locale.US, "%." + digits + "f", v);
    }

    /** evaluateJavascript 的回调里，返回的字符串会再被 JSON 编码一层，去掉外层引号。 */
    private static String unquote(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.length() >= 2 && s.charAt(0) == '"' && s.charAt(s.length() - 1) == '"') {
            try {
                Object o = new org.json.JSONTokener(s).nextValue();
                if (o instanceof String) return (String) o;
            } catch (Throwable ignored) {
            }
            return s.substring(1, s.length() - 1);
        }
        return s;
    }

    private static double parseDoubleSafe(String raw) {
        String s = unquote(raw);
        if (s == null || s.length() == 0) return 0d;
        try {
            return Double.parseDouble(s);
        } catch (Throwable ignored) {
            return 0d;
        }
    }

    @SuppressWarnings("deprecation")
    private void configureWebView(WebView view) {
        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);        // localStorage 存档开关，必须开启
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setLoadWithOverviewMode(false);
        s.setUseWideViewPort(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }
        String ua = s.getUserAgentString();
        s.setUserAgentString(ua + " 100bcards-android/1.1.0");

        view.setOverScrollMode(View.OVER_SCROLL_NEVER);
        view.setVerticalScrollBarEnabled(false);
        view.setHorizontalScrollBarEnabled(false);

        // 降噪开关：点击音效/渐隐边/滚动条动画都会额外触发一次合成，120fps 下都是浪费
        view.setSoundEffectsEnabled(false);
        view.setVerticalFadingEdgeEnabled(false);
        view.setHorizontalFadingEdgeEnabled(false);
        view.setScrollbarFadingEnabled(true);
        // false = 不做「跳过缓存绘制」的省内存优化，明确保持硬件绘制缓存路径
        view.setWillNotCacheDrawing(false);
        // 触感反馈：长按/滚动边界抖动会插入一次 VIBRATE 调用，关掉省主线程一跳
        view.setHapticFeedbackEnabled(false);

        // 硬件层离屏预栅格化（API 23+）：滚动时首帧不再等光栅化，减少白块
        try {
            s.setOffscreenPreRaster(true);
        } catch (Throwable t) {
            Log.w(TAG, "setOffscreenPreRaster failed", t);
        }

        // 关掉自动填充插桩（API 26+）：密码管理器的 autofill pass 会拖慢输入响应
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                view.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
            } catch (Throwable t) {
                Log.w(TAG, "disable autofill failed", t);
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
            } catch (Throwable ignored) {
            }
            view.setWebViewClient(new RenderGoneClient(new RenderGoneClient.Recover() {
                @Override
                public void onRendererGone(boolean crashed) {
                    recoverWebView(crashed);
                }
            }) {
                @Override
                public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                    return handleUrl(request.getUrl());
                }

                @Override
                public void onPageFinished(WebView v, String url) {
                    restoreFromBackup();
                    dumpBackup();
                }
            });
        } else {
            view.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                    return handleUrl(request.getUrl());
                }

                @Override
                @SuppressWarnings("deprecation")
                public boolean shouldOverrideUrlLoading(WebView v, String url) {
                    return handleUrl(Uri.parse(url));
                }
            });
        }

        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onConsoleMessage(String message, int lineNumber, String sourceID) {
                Log.d(TAG, "console[" + lineNumber + "] " + message);
            }
        });

        view.addJavascriptInterface(new Bridge(this, view), "AndroidBridge");
    }

    private void recoverWebView(boolean crashed) {
        if (recoveries >= 3) {
            showFatal("页面反复崩溃", new RuntimeException(
                    "WebView 渲染进程已连续退出 " + recoveries + " 次，通常是设备内存不足。"));
            return;
        }
        recoveries++;
        try {
            FrameLayout root = (FrameLayout) webView.getParent();
            root.removeView(webView);
            webView.destroy();
            WebView fresh = createWebView();
            configureWebView(fresh);
            webView = fresh;
            root.addView(webView, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            if (origin != null) webView.loadUrl(origin + "/index.html");
        } catch (Throwable t) {
            Log.e(TAG, "recover failed", t);
            showFatal("页面崩溃后重建失败", t);
        }
    }

    /* ---------------- 存档自动备份 / 恢复 ---------------- */
    // localStorage 是按 origin 隔离的，只要端口或路径变了就会"换一个存档区"。
    // 这里把当前存档镜像到应用私有目录，页面里没有存档时自动灌回去。

    private java.io.File backupFile() {
        return new java.io.File(getFilesDir(), AUTOSAVE);
    }

    private String readBackup() {
        try {
            java.io.File f = backupFile();
            if (!f.exists() || f.length() <= 2) return null;
            byte[] data = new byte[(int) f.length()];
            java.io.FileInputStream in = new java.io.FileInputStream(f);
            try {
                int off = 0;
                while (off < data.length) {
                    int n = in.read(data, off, data.length - off);
                    if (n <= 0) break;
                    off += n;
                }
            } finally {
                in.close();
            }
            return new String(data, "UTF-8");
        } catch (Throwable t) {
            Log.w(TAG, "read backup failed", t);
            return null;
        }
    }

    private void writeBackup(String text) {
        try {
            java.io.FileOutputStream out = new java.io.FileOutputStream(backupFile());
            try {
                out.write(text.getBytes("UTF-8"));
                out.flush();
            } finally {
                out.close();
            }
        } catch (Throwable t) {
            Log.w(TAG, "write backup failed", t);
        }
    }

    /** 页面里还没有存档时，用原生备份灌回去。 */
    private void restoreFromBackup() {
        if (webView == null) return;
        String backup = readBackup();
        if (backup == null) return;
        String js = "(function(){try{"
                + "if(localStorage.getItem('" + SAVE_KEY + "'))return 'skip';"
                + "localStorage.setItem('" + SAVE_KEY + "'," + quote(backup) + ");"
                + "location.reload();return 'restored';"
                + "}catch(e){return 'err'}})();";
        try {
            webView.evaluateJavascript(js, null);
        } catch (Throwable t) {
            Log.w(TAG, "restore failed", t);
        }
    }

    /** 把页面里的存档镜像到原生（定时 + onPause）。 */
    private void dumpBackup() {
        if (webView == null) return;
        String js = "(function(){try{return localStorage.getItem('" + SAVE_KEY + "')||''}catch(e){return ''}})();";
        try {
            webView.evaluateJavascript(js, new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if (value == null) return;
                    String text;
                    try {
                        Object parsed = new org.json.JSONTokener(value).nextValue();
                        text = parsed instanceof String ? (String) parsed : null;
                    } catch (Throwable t) {
                        return;
                    }
                    if (text != null && text.length() > 2) writeBackup(text);
                }
            });
        } catch (Throwable t) {
            Log.w(TAG, "dump failed", t);
        }
    }

    /**
     * 页面空闲时才备份：先读一次 __R.avgMs，超过 12ms 说明这一帧已经很吃力，
     * evaluateJavascript 再挤进去只会更糟，这一轮直接跳过（onPause 里仍然强制备份）。
     */
    private void dumpBackupIfIdle() {
        final WebView view = webView;
        if (view == null) return;
        String js = "(function(){try{var r=window.__R;"
                + "return (r&&r.avgMs>0)?String(r.avgMs):'0'}catch(e){return '0'}})();";
        try {
            view.evaluateJavascript(js, new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    double avg = parseDoubleSafe(value);
                    if (avg > BUSY_AVG_MS) {
                        Log.d(TAG, "skip backup: page busy avg=" + fmt(avg, 2) + "ms");
                        return;
                    }
                    dumpBackup();
                }
            });
        } catch (Throwable t) {
            Log.w(TAG, "idle probe failed", t);
        }
    }

    private boolean handleUrl(Uri uri) {
        if (uri == null) return true;
        String url = uri.toString();
        if (origin != null && url.startsWith(origin)) return false;
        if (url.startsWith("http://127.0.0.1")) return false;
        if (url.startsWith("http://") || url.startsWith("https://")) {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, uri);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            } catch (Exception e) {
                Log.w(TAG, "no browser for " + url, e);
            }
            return true;
        }
        return true;
    }

    /* ---------------- 存档导入用的文件选择 ---------------- */

    void startFilePicker(String callback) {
        pickCallback = callback;
        try {
            Intent i = new Intent(Intent.ACTION_GET_CONTENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("*/*");
            startActivityForResult(Intent.createChooser(i, "选择存档备份"), REQ_PICK_FILE);
        } catch (Throwable t) {
            Log.e(TAG, "picker failed", t);
            pickCallback = null;
            toast("打不开文件选择器");
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_PICK_FILE) return;

        String cb = pickCallback;
        pickCallback = null;
        if (cb == null || webView == null) return;

        String name = "backup.json";
        String text = null;
        if (resultCode == RESULT_OK && data != null && data.getData() != null) {
            Uri uri = data.getData();
            try {
                name = queryName(uri);
            } catch (Throwable ignored) {
            }
            try {
                text = readAll(uri);
            } catch (Throwable t) {
                Log.e(TAG, "read picked file failed", t);
            }
        }
        final String js = "window." + cb + "&&window." + cb + "("
                + quote(name) + "," + quote(text == null ? "" : text) + ")";
        try {
            webView.evaluateJavascript(js, null);
        } catch (Throwable t) {
            Log.e(TAG, "callback failed", t);
        }
    }

    private String queryName(Uri uri) {
        android.database.Cursor c = null;
        try {
            c = getContentResolver().query(uri, null, null, null, null);
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String n = c.getString(idx);
                    if (n != null && n.length() > 0) return n;
                }
            }
        } catch (Throwable ignored) {
        } finally {
            if (c != null) try {
                c.close();
            } catch (Throwable ignored) {
            }
        }
        return "backup.json";
    }

    private String readAll(Uri uri) throws IOException {
        InputStream in = getContentResolver().openInputStream(uri);
        if (in == null) throw new IOException("openInputStream returned null");
        try {
            ByteArrayOutputStream bos = new ByteArrayOutputStream(8192);
            byte[] buf = new byte[16384];
            int n;
            int guard = 0;
            while ((n = in.read(buf)) > 0) {
                bos.write(buf, 0, n);
                if (++guard > 4096) break; // 最多约 64MB，防止误选大文件
            }
            return new String(bos.toByteArray(), "UTF-8");
        } finally {
            try {
                in.close();
            } catch (IOException ignored) {
            }
        }
    }

    private static String quote(String s) {
        if (s == null) return "null";
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"':
                    sb.append("\\\"");
                    break;
                case '\\':
                    sb.append("\\\\");
                    break;
                case '\n':
                    sb.append("\\n");
                    break;
                case '\r':
                    sb.append("\\r");
                    break;
                case '\t':
                    sb.append("\\t");
                    break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
            }
        }
        return sb.append('"').toString();
    }

    private void toast(final String msg) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void showFatal(String title, Throwable error) {
        String detail = stack(error);
        try {
            FatalScreen.show(this, title, detail);
        } catch (Throwable t) {
            Log.e(TAG, "showFatal failed", t);
        }
    }

    private static String stack(Throwable error) {
        if (error == null) return "(no stack)";
        StringWriter sw = new StringWriter();
        PrintWriter pw = new PrintWriter(sw);
        error.printStackTrace(pw);
        pw.flush();
        return sw.toString();
    }

    private static String safeWebViewVersion() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                return WebView.getCurrentWebViewPackage() == null
                        ? "unknown"
                        : WebView.getCurrentWebViewPackage().versionName;
            }
        } catch (Throwable ignored) {
        }
        return "pre-26";
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && webView != null) {
            webView.evaluateJavascript(BACK_JS, null);
            if (webView.canGoBack()) {
                webView.goBack();
                return true;
            }
            long now = System.currentTimeMillis();
            if (now - lastBackAt < 2000) {
                finish();
            } else {
                lastBackAt = now;
                Toast.makeText(this, "再按一次退出", Toast.LENGTH_SHORT).show();
            }
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onPause() {
        // 进后台不需要保帧，直接强制备份一次，不等空闲探测
        dumpBackup();
        ui.removeCallbacks(autoBackupTask);
        ui.removeCallbacks(frameStatsTask);
        stopFrameStats();
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        // 回到前台：系统可能切过省电模式 / 覆写过 display mode，重新把高刷要回来
        try {
            refreshRetries = 0;
            enableHighRefreshRate();
        } catch (Throwable t) {
            Log.w(TAG, "resume refresh rate failed", t);
        }
        startFrameStats();
        ui.removeCallbacks(autoBackupTask);
        ui.postDelayed(autoBackupTask, AUTO_BACKUP_MS);
    }

    @Override
    protected void onDestroy() {
        try {
            if (webView != null) {
                webView.loadUrl("about:blank");
                webView.removeJavascriptInterface("AndroidBridge");
                webView.setWebChromeClient(null);
                webView.setWebViewClient(null);
                if (webView.getParent() instanceof ViewGroup) {
                    ((ViewGroup) webView.getParent()).removeView(webView);
                }
                webView.destroy();
                webView = null;
            }
        } catch (Throwable e) {
            Log.w(TAG, "destroy webview", e);
        }
        if (server != null) {
            server.close();
            server = null;
        }
        super.onDestroy();
    }
}
