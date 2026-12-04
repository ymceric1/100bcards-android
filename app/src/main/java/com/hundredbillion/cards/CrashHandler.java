package com.hundredbillion.cards;

import android.content.Context;
import android.os.Build;
import android.util.Log;

import java.io.File;
import java.io.FileWriter;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * 崩溃兜底：把堆栈写到 /sdcard/Android/data/<pkg>/files/crash.txt，
 * 同时交给系统默认处理（保持系统层面的崩溃上报）。
 */
public final class CrashHandler implements Thread.UncaughtExceptionHandler {

    private static final String TAG = "100bcards";
    public static final String CRASH_FILE = "crash.txt";
    public static final String STARTUP_FILE = "startup.txt";

    private final Context app;
    private final Thread.UncaughtExceptionHandler previous;

    private CrashHandler(Context app, Thread.UncaughtExceptionHandler previous) {
        this.app = app;
        this.previous = previous;
    }

    public static void install(Context context) {
        Context app = context.getApplicationContext();
        Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        if (prev instanceof CrashHandler) return;
        Thread.setDefaultUncaughtExceptionHandler(new CrashHandler(app, prev));
    }

    @Override
    public void uncaughtException(Thread thread, Throwable error) {
        try {
            String text = describe(thread, error);
            Log.e(TAG, text, error);
            append(app, CRASH_FILE, text);
        } catch (Throwable ignored) {
        }
        if (previous != null) previous.uncaughtException(thread, error);
    }

    public static String describe(Thread thread, Throwable error) {
        StringWriter sw = new StringWriter();
        PrintWriter pw = new PrintWriter(sw);
        String when = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(new Date());
        pw.println("===== 100bcards crash " + when + " =====");
        pw.println("thread: " + (thread == null ? "?" : thread.getName()));
        pw.println("device: " + Build.MANUFACTURER + " " + Build.MODEL
                + " / Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")"
                + " / " + Build.SUPPORTED_ABIS[0]);
        pw.println("app: " + BuildConfigLike.VERSION_NAME + " (" + BuildConfigLike.VERSION_CODE + ")");
        pw.println();
        if (error != null) error.printStackTrace(pw);
        pw.flush();
        return sw.toString();
    }

    public static File file(Context context, String name) {
        File dir = context.getExternalFilesDir(null);
        if (dir == null) dir = context.getFilesDir();
        if (dir == null) return null;
        if (!dir.exists()) dir.mkdirs();
        return new File(dir, name);
    }

    public static void append(Context context, String name, String text) {
        File f = file(context, name);
        if (f == null) return;
        FileWriter w = null;
        try {
            w = new FileWriter(f, true);
            w.write(text);
            w.write('\n');
            w.flush();
        } catch (Throwable ignored) {
        } finally {
            if (w != null) try {
                w.close();
            } catch (Throwable ignored) {
            }
        }
    }

    public static void clear(Context context, String name) {
        File f = file(context, name);
        if (f != null && f.exists()) {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
    }

    public static String read(Context context, String name) {
        File f = file(context, name);
        if (f == null || !f.exists()) return null;
        try {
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
            return null;
        }
    }

    /** 版本信息（避免为了 BuildConfig 打开构建特性）。 */
    static final class BuildConfigLike {
        static final String VERSION_NAME = "1.0.0";
        static final int VERSION_CODE = 1000000;
    }
}
