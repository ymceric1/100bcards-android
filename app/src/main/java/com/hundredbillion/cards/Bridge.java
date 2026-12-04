package com.hundredbillion.cards;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * 网页 -> 原生 的桥。页面里的 window.claude.use('downloads') 已被注入脚本接管到 saveImage，
 * 因此「保存图片」按钮、长按卡片都能把 PNG 落到相册。
 */
public class Bridge {

    private static final String TAG = "100bcards";
    private static final String ALBUM = "100bcards";

    private final MainActivity activity;
    private final WebView webView;

    Bridge(MainActivity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
    }

    @JavascriptInterface
    public void onReady() {
        Log.i(TAG, "page ready");
    }

    @JavascriptInterface
    public void openUrl(final String url) {
        if (url == null) return;
        if (url.startsWith("http://127.0.0.1")) return;
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    activity.startActivity(i);
                } catch (Exception e) {
                    Log.w(TAG, "openUrl failed", e);
                }
            }
        });
    }

    /** dataUrl 支持 "data:image/png;base64,xxx" 与纯 base64。 */
    @JavascriptInterface
    public void saveImage(final String dataUrl, final String filename) {
        if (dataUrl == null || dataUrl.length() < 32) {
            toastLater("保存失败：图片数据为空");
            return;
        }
        new Thread(new Runnable() {
            @Override
            public void run() {
                String savedPath = null;
                try {
                    byte[] png = decode(dataUrl);
                    if (png == null || png.length == 0) {
                        toastLater("保存失败：无法解码图片");
                        return;
                    }
                    String name = sanitize(filename, png);
                    savedPath = writeToGallery(png, name);
                    toastLater(savedPath != null ? ("已保存到相册：" + savedPath) : "保存失败");
                } catch (Throwable t) {
                    Log.e(TAG, "saveImage failed", t);
                    toastLater("保存失败：" + t.getMessage());
                }
            }
        }, "save-image").start();
    }

    private static byte[] decode(String dataUrl) {
        String s = dataUrl.trim();
        int comma = s.indexOf(',');
        if (s.startsWith("data:") && comma > 0) s = s.substring(comma + 1);
        s = s.replace("\n", "").replace("\r", "");
        try {
            return Base64.decode(s, Base64.DEFAULT);
        } catch (Exception e) {
            return null;
        }
    }

    private static String sanitize(String filename, byte[] png) {
        String name = filename == null ? "" : filename.trim();
        if (name.isEmpty()) name = "card.png";
        name = name.replaceAll("[\\\\/:*?\"<>|]", "_");
        if (!name.toLowerCase().endsWith(".png")) name = name + ".png";
        if (!name.regionMatches(true, 0, "card", 0, 4)) name = "card-" + name;
        return name;
    }

    /** 返回可读的保存位置描述；失败返回 null。 */
    private String writeToGallery(byte[] png, String name) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver cr = activity.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
            values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
            values.put(MediaStore.Images.Media.RELATIVE_PATH,
                    Environment.DIRECTORY_PICTURES + File.separator + ALBUM);
            values.put(MediaStore.Images.Media.IS_PENDING, 1);
            Uri uri = null;
            try {
                uri = cr.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return null;
                OutputStream out = cr.openOutputStream(uri);
                if (out == null) return null;
                out.write(png);
                out.flush();
                out.close();
                ContentValues done = new ContentValues();
                done.put(MediaStore.Images.Media.IS_PENDING, 0);
                cr.update(uri, done, null, null);
                return "Pictures/" + ALBUM + "/" + name;
            } catch (Exception e) {
                Log.w(TAG, "mediastore write failed", e);
                if (uri != null) {
                    try {
                        cr.delete(uri, null, null);
                    } catch (Exception ignored) {
                    }
                }
                return writeToAppDir(png, name);
            }
        }
        // API 24-28：优先写公共 Pictures（需要 WRITE_EXTERNAL_STORAGE），否则写应用私有目录
        boolean granted = activity.checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                == PackageManager.PERMISSION_GRANTED;
        if (granted) {
            File dir = new File(Environment.getExternalStoragePublicDirectory(
                    Environment.DIRECTORY_PICTURES), ALBUM);
            if (dir.exists() || dir.mkdirs()) {
                File file = new File(dir, name);
                if (writeFile(file, png)) {
                    MediaScannerConnection.scanFile(activity,
                            new String[]{file.getAbsolutePath()}, new String[]{"image/png"}, null);
                    return "Pictures/" + ALBUM + "/" + name;
                }
            }
        }
        return writeToAppDir(png, name);
    }

    private String writeToAppDir(byte[] png, String name) {
        File dir = activity.getExternalFilesDir(Environment.DIRECTORY_PICTURES);
        if (dir == null) dir = new File(activity.getFilesDir(), "pictures");
        if (!dir.exists() && !dir.mkdirs()) return null;
        File file = new File(dir, name);
        if (!writeFile(file, png)) return null;
        return file.getAbsolutePath();
    }

    private static boolean writeFile(File file, byte[] data) {
        FileOutputStream fos = null;
        try {
            fos = new FileOutputStream(file);
            fos.write(data);
            fos.flush();
            return true;
        } catch (Exception e) {
            Log.w(TAG, "write file failed", e);
            return false;
        } finally {
            if (fos != null) {
                try {
                    fos.close();
                } catch (Exception ignored) {
                }
            }
        }
    }

    private void toastLater(final String msg) {
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(activity, msg, Toast.LENGTH_SHORT).show();
            }
        });
    }

    /* ---------------- 存档导出 / 导入 ---------------- */

    /** 把文本（存档备份）写进 Download/100bcards/。 */
    @JavascriptInterface
    public void saveText(final String text, final String filename) {
        if (text == null || text.length() == 0) {
            toastLater("没有可导出的内容");
            return;
        }
        new Thread(new Runnable() {
            @Override
            public void run() {
                String name = filename == null || filename.trim().isEmpty()
                        ? "100bcards-save.json" : filename.trim();
                name = name.replaceAll("[\\\\/:*?\"<>|]", "_");
                String where = null;
                byte[] data;
                try {
                    data = text.getBytes("UTF-8");
                } catch (Exception e) {
                    data = text.getBytes();
                }
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.Downloads.DISPLAY_NAME, name);
                        values.put(MediaStore.Downloads.MIME_TYPE, "application/json");
                        values.put(MediaStore.Downloads.RELATIVE_PATH,
                                Environment.DIRECTORY_DOWNLOADS + File.separator + ALBUM);
                        values.put(MediaStore.Downloads.IS_PENDING, 1);
                        Uri uri = activity.getContentResolver()
                                .insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        if (uri != null) {
                            OutputStream out = activity.getContentResolver().openOutputStream(uri);
                            if (out != null) {
                                out.write(data);
                                out.flush();
                                out.close();
                                ContentValues done = new ContentValues();
                                done.put(MediaStore.Downloads.IS_PENDING, 0);
                                activity.getContentResolver().update(uri, done, null, null);
                                where = "Download/" + ALBUM + "/" + name;
                            }
                        }
                    } else {
                        File dir = new File(Environment.getExternalStoragePublicDirectory(
                                Environment.DIRECTORY_DOWNLOADS), ALBUM);
                        if (dir.exists() || dir.mkdirs()) {
                            File f = new File(dir, name);
                            if (writeFile(f, data)) {
                                MediaScannerConnection.scanFile(activity,
                                        new String[]{f.getAbsolutePath()},
                                        new String[]{"application/json"}, null);
                                where = "Download/" + ALBUM + "/" + name;
                            }
                        }
                    }
                } catch (Throwable t) {
                    Log.w(TAG, "saveText failed", t);
                }
                if (where == null) {
                    File fallback = activity.getExternalFilesDir(null);
                    if (fallback != null && writeFile(new File(fallback, name), data)) {
                        where = fallback.getAbsolutePath() + "/" + name;
                    }
                }
                toastLater(where != null ? ("已导出：" + where) : "导出失败");
            }
        }, "save-text").start();
    }

    /** 打开系统文件选择器，把读到的内容回调给页面的 window[callback](name, text)。 */
    @JavascriptInterface
    public void pickFile(final String callback) {
        final String cb = callback == null || callback.trim().isEmpty() ? "__onPickFile" : callback.trim();
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                activity.startFilePicker(cb);
            }
        });
    }

    /** 预留：把 PNG 变成缩略图用于调试。 */
    static Bitmap decodeThumb(byte[] png) {
        try {
            return BitmapFactory.decodeByteArray(png, 0, png.length);
        } catch (Exception e) {
            return null;
        }
    }
}
