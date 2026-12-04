package com.hundredbillion.cards;

import android.util.Log;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * 只给 API 26+ 用：WebView 渲染进程被系统杀掉（绝大多数情况是页面太大 OOM）时，
 * 默认行为是让整个 App 一起崩，这里改成重建 WebView，App 不会闪退。
 */
public class RenderGoneClient extends WebViewClient {

    interface Recover {
        void onRendererGone(boolean crashed);
    }

    private static final String TAG = "100bcards";
    private final Recover recover;

    RenderGoneClient(Recover recover) {
        this.recover = recover;
    }

    @Override
    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        boolean crashed = detail != null && detail.didCrash();
        Log.e(TAG, "renderer gone, crashed=" + crashed);
        CrashHandler.append(view.getContext(), CrashHandler.CRASH_FILE,
                "WebView 渲染进程退出 (crashed=" + crashed + ")，通常是内存不足；已自动重建页面。");
        if (recover != null) recover.onRendererGone(crashed);
        return true; // 吃掉，App 不跟着崩
    }
}
