package com.hundredbillion.cards;

import android.app.Activity;
import android.graphics.Color;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * 崩溃可视化：把异常堆栈直接铺在屏幕上（深色 + 等宽字体，可长按选择复制），
 * 没有 adb 也能截图。同时把内容写进 crash.txt。
 */
final class FatalScreen {

    private FatalScreen() {
    }

    static void show(Activity activity, String title, String detail) {
        if (activity == null || activity.isFinishing()) return;

        String full = title + "\n\n" + (detail == null ? "" : detail)
                + "\n\n日志文件：/sdcard/Android/data/" + activity.getPackageName() + "/files/crash.txt";

        CrashHandler.append(activity, CrashHandler.CRASH_FILE, full);

        int pad = dp(activity, 18);

        LinearLayout box = new LinearLayout(activity);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setBackgroundColor(0xFF07070D);
        box.setPadding(pad, pad, pad, pad);

        TextView head = new TextView(activity);
        head.setText("1 in 100 Billion · " + title);
        head.setTextColor(0xFFE8C476);
        head.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f);
        head.setGravity(Gravity.START);

        TextView body = new TextView(activity);
        body.setText(TextUtils.isEmpty(full) ? "(无堆栈)" : full);
        body.setTextColor(0xFFD8DEE9);
        body.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f);
        body.setTypeface(android.graphics.Typeface.MONOSPACE);
        body.setTextIsSelectable(true);
        body.setPadding(0, dp(activity, 12), 0, 0);

        box.addView(head, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        box.addView(body, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        ScrollView scroll = new ScrollView(activity);
        scroll.setBackgroundColor(Color.BLACK);
        scroll.addView(box, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        activity.setContentView(scroll);
    }

    private static int dp(Activity a, int value) {
        return Math.round(value * a.getResources().getDisplayMetrics().density);
    }
}
