package com.hundredbillion.cards;

import android.content.res.AssetManager;
import android.util.Log;

import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.Charset;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * 极简本地静态服务器：只服务 assets/ 下的文件，绑定 127.0.0.1 的随机端口。
 * 目的是给 WebView 一个正常的 http 源（secure context + 稳定的 localStorage 分区），
 * 同时保证应用不需要任何网络权限。
 */
final class LocalServer {

    private static final String TAG = "100bcards";
    private static final Charset UTF8 = Charset.forName("UTF-8");
    private static final byte[] CRLF = new byte[]{13, 10};

    private final AssetManager assets;
    private final String defaultPath;
    private final int preferredPort;
    private ServerSocket socket;
    private Thread acceptThread;
    private ExecutorService workers;
    private volatile boolean running = false;

    LocalServer(android.content.Context context, String defaultPath, int preferredPort) {
        this.assets = context.getAssets();
        this.defaultPath = defaultPath;
        this.preferredPort = preferredPort;
    }

    /**
     * 端口必须尽量稳定：localStorage 是按 origin（含端口）隔离的，
     * 端口一变就是另一个存档区，玩家的进度会"消失"。
     * 所以先试固定端口，被占用时在同一段里顺延，全都失败才退回随机端口。
     */
    void start() throws IOException {
        ServerSocket ss = bindStable();
        socket = ss;
        running = true;
        workers = Executors.newFixedThreadPool(4);
        acceptThread = new Thread(() -> {
            while (running) {
                try {
                    final Socket client = ss.accept();
                    client.setSoTimeout(8000);
                    workers.execute(() -> serve(client));
                } catch (IOException e) {
                    if (running) Log.w(TAG, "accept: " + e.getMessage());
                } catch (Exception e) {
                    Log.w(TAG, "accept unexpected", e);
                }
            }
        }, "asset-server-accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
        Log.i(TAG, "serving assets on port " + getPort() + " (preferred " + preferredPort + ")");
    }

    private ServerSocket bindStable() throws IOException {
        InetAddress loopback = InetAddress.getByName("127.0.0.1");
        if (preferredPort > 0) {
            for (int i = 0; i < 12; i++) {
                int port = preferredPort + i;
                ServerSocket candidate = new ServerSocket();
                candidate.setReuseAddress(true);
                try {
                    candidate.bind(new InetSocketAddress(loopback, port), 16);
                    if (i > 0) Log.w(TAG, "preferred port busy, using " + port);
                    return candidate;
                } catch (IOException busy) {
                    try {
                        candidate.close();
                    } catch (IOException ignored) {
                    }
                }
            }
            Log.e(TAG, "all stable ports busy, falling back to a random port "
                    + "(存档会落在一个新的 origin 下，建议检查端口占用)");
        }
        ServerSocket fallback = new ServerSocket();
        fallback.setReuseAddress(true);
        fallback.bind(new InetSocketAddress(loopback, 0), 16);
        return fallback;
    }

    int getPort() {
        ServerSocket ss = socket;
        return ss == null ? -1 : ss.getLocalPort();
    }

    void close() {
        running = false;
        try {
            if (socket != null) socket.close();
        } catch (IOException ignored) {
        }
        socket = null;
        if (workers != null) {
            workers.shutdownNow();
            try {
                workers.awaitTermination(500, TimeUnit.MILLISECONDS);
            } catch (InterruptedException ignored) {
            }
            workers = null;
        }
        acceptThread = null;
    }

    private void serve(Socket client) {
        try {
            InputStream rawIn = client.getInputStream();
            BufferedReader reader = new BufferedReader(new InputStreamReader(rawIn, UTF8));
            String requestLine = reader.readLine();
            if (requestLine == null) return;
            // 丢弃请求头
            String line;
            int guard = 0;
            while ((line = reader.readLine()) != null && !line.isEmpty() && guard++ < 100) {
                // no-op
            }

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) {
                writeText(client, 400, "Bad Request", "bad request");
                return;
            }
            String method = parts[0];
            String path = parts[1];
            int q = path.indexOf('?');
            if (q >= 0) path = path.substring(0, q);
            int h = path.indexOf('#');
            if (h >= 0) path = path.substring(0, h);
            path = decode(path);

            if (!"/".equals(method) && !"HEAD".equals(method) && !"GET".equals(method)) {
                writeText(client, 405, "Method Not Allowed", "method not allowed");
                return;
            }
            boolean head = "HEAD".equals(method);

            if (path.isEmpty() || "/".equals(path)) path = "/" + defaultPath;
            if (path.contains("..") || path.indexOf('\0') >= 0) {
                writeText(client, 400, "Bad Request", "bad request");
                return;
            }
            if (path.startsWith("/")) path = path.substring(1);

            // 7.3MB 的 index.html 不整体读进内存：用 chunked 边读边写，省一半堆。
            InputStream body = null;
            try {
                body = assets.open(path, AssetManager.ACCESS_STREAMING);
            } catch (IOException notFound) {
                writeText(client, 404, "Not Found", "not found: " + path);
                return;
            }

            String mime = mimeOf(path);
            StringBuilder sb = new StringBuilder();
            sb.append("HTTP/1.1 200 OK\r\n");
            sb.append("Content-Type: ").append(mime).append("\r\n");
            sb.append("Transfer-Encoding: chunked\r\n");
            sb.append("Cache-Control: no-store\r\n");
            sb.append("X-Content-Type-Options: nosniff\r\n");
            sb.append("Connection: close\r\n");
            sb.append("\r\n");
            OutputStream out = new BufferedOutputStream(client.getOutputStream(), 64 * 1024);
            out.write(sb.toString().getBytes(UTF8));
            if (!head) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = body.read(buf)) > 0) {
                    out.write(Integer.toHexString(n).getBytes(UTF8));
                    out.write(CRLF);
                    out.write(buf, 0, n);
                    out.write(CRLF);
                }
            }
            out.write("0".getBytes(UTF8));
            out.write(CRLF);
            out.write(CRLF);
            out.flush();
            out.close();
            try {
                body.close();
            } catch (IOException ignored) {
            }
        } catch (Exception e) {
            Log.w(TAG, "serve: " + e.getMessage());
        } finally {
            try {
                client.close();
            } catch (IOException ignored) {
            }
        }
    }


    private void writeText(Socket client, int code, String reason, String text) {
        try {
            byte[] body = text.getBytes(UTF8);
            StringBuilder sb = new StringBuilder();
            sb.append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\r\n");
            sb.append("Content-Type: text/plain; charset=utf-8\r\n");
            sb.append("Content-Length: ").append(body.length).append("\r\n");
            sb.append("Cache-Control: no-store\r\n");
            sb.append("Connection: close\r\n\r\n");
            OutputStream out = new BufferedOutputStream(client.getOutputStream());
            out.write(sb.toString().getBytes(UTF8));
            out.write(body);
            out.flush();
            out.close();
        } catch (IOException ignored) {
        }
    }

    private static String mimeOf(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html; charset=utf-8";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".json")) return "application/json; charset=utf-8";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".ttf")) return "font/ttf";
        if (p.endsWith(".txt")) return "text/plain; charset=utf-8";
        return "application/octet-stream";
    }

    private static String decode(String s) {
        try {
            return java.net.URLDecoder.decode(s, "UTF-8");
        } catch (Exception e) {
            return s;
        }
    }
}
