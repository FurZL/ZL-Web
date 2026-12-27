package cn.furzl.app;

import android.content.Context;
import android.net.Uri;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 公开静态图片（https://cos.ap-zl.furzl.cn/ 与 https://www.furzl.cn/）原生持久化磁盘缓存：
 * - 仅缓存白名单域名的公开不可变图片资源（头像、图库缩略图/展示图、活动图、站点 Logo），绝不触碰 api.furzl.cn 私有签名图片或非图片响应；
 * - 禁止自动跟随重定向，防止跳转至非白名单域；
 * - 命中缓存时 ~1ms 本地直出，省去重复公网流量并支持离线浏览已看过图片；
 * - 采用原子重命名落盘、单图 8MB 上限与 80MB 后台 LRU 自动清理，严格遵循系统网络安全配置（TLS 1.3 + CT）。
 */
public final class CosImageCache {

    private static final String TAG = "ZLFurImgCache";
    private static final Set<String> ALLOWED_HOSTS = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList("cos.ap-zl.furzl.cn", "www.furzl.cn"))
    );
    private static final String CACHE_DIR_NAME = "cos_img_cache_v1";
    private static final long MAX_CACHE_BYTES = 80L * 1024L * 1024L;
    private static final long TRIM_TARGET_BYTES = 64L * 1024L * 1024L;
    private static final int MAX_SINGLE_BYTES = 8 * 1024 * 1024;
    private static final long MAX_AGE_MS = 30L * 24L * 60L * 60L * 1000L;
    private static final long TOUCH_INTERVAL_MS = 60L * 60L * 1000L;

    private final File cacheDir;
    private final ExecutorService trimExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean trimScheduled = new AtomicBoolean(false);

    public CosImageCache(Context context) {
        this.cacheDir = new File(context.getApplicationContext().getCacheDir(), CACHE_DIR_NAME);
        if (!this.cacheDir.exists()) {
            this.cacheDir.mkdirs();
        }
    }

    public static long getCacheSizeBytes(Context context) {
        File dir = new File(context.getApplicationContext().getCacheDir(), CACHE_DIR_NAME);
        File[] files = dir.listFiles();
        if (files == null) return 0L;
        long total = 0L;
        for (File f : files) {
            if (f.isFile()) total += f.length();
        }
        return total;
    }

    public static long clearAll(Context context) {
        File dir = new File(context.getApplicationContext().getCacheDir(), CACHE_DIR_NAME);
        File[] files = dir.listFiles();
        if (files == null) return 0L;
        long freed = 0L;
        for (File f : files) {
            if (f.isFile()) {
                long len = f.length();
                if (f.delete()) {
                    freed += len;
                }
            }
        }
        return freed;
    }

    public WebResourceResponse maybeIntercept(WebResourceRequest request) {
        if (request == null || !"GET".equalsIgnoreCase(request.getMethod())) {
            return null;
        }
        Uri uri = request.getUrl();
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())) {
            return null;
        }
        String host = uri.getHost();
        if (host == null || !ALLOWED_HOSTS.contains(host.toLowerCase(Locale.ROOT))) {
            return null;
        }
        if ("www.furzl.cn".equalsIgnoreCase(host) && !looksLikeImagePath(uri.getPath())) {
            return null;
        }

        String urlStr = uri.toString();
        String key = sha256Hex(urlStr);
        if (key == null) {
            return null;
        }

        File dataFile = new File(cacheDir, key + ".bin");
        File metaFile = new File(cacheDir, key + ".meta");

        // 1. 优先命中本地磁盘缓存（支持彻底离线浏览）
        if (dataFile.isFile() && dataFile.length() > 0 && metaFile.isFile()) {
            long now = System.currentTimeMillis();
            long age = now - dataFile.lastModified();
            if (age < MAX_AGE_MS) {
                try {
                    String mime = readMeta(metaFile);
                    if (age > TOUCH_INTERVAL_MS) {
                        dataFile.setLastModified(now);
                    }
                    return buildImageResponse(mime, new BufferedInputStream(new FileInputStream(dataFile)));
                } catch (Exception e) {
                    Log.w(TAG, "Cache read failed, falling back to network: " + e.getClass().getSimpleName());
                }
            }
        }

        // 2. 未命中则走原生 HTTPS 拉取并落盘
        return fetchAndCache(urlStr, dataFile, metaFile);
    }

    private WebResourceResponse fetchAndCache(String urlStr, File dataFile, File metaFile) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(10000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Accept", "image/webp,image/avif,image/*,*/*;q=0.8");

            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                return null;
            }

            String rawType = conn.getContentType();
            String mime = normalizeMime(rawType, urlStr);
            if (!mime.startsWith("image/")) {
                return null;
            }

            int contentLength = conn.getContentLength();
            if (contentLength > MAX_SINGLE_BYTES) {
                return null;
            }

            ByteArrayOutputStream baos = new ByteArrayOutputStream(
                contentLength > 0 ? Math.min(contentLength, 256 * 1024) : 64 * 1024
            );
            byte[] buf = new byte[16 * 1024];
            int total = 0;
            try (InputStream in = conn.getInputStream()) {
                int n;
                while ((n = in.read(buf)) != -1) {
                    total += n;
                    if (total > MAX_SINGLE_BYTES) {
                        return null;
                    }
                    baos.write(buf, 0, n);
                }
            }

            byte[] bytes = baos.toByteArray();
            if (bytes.length == 0) {
                return null;
            }

            writeAtomic(dataFile, bytes);
            writeAtomic(metaFile, mime.getBytes(StandardCharsets.UTF_8));
            scheduleTrimIfNeeded();

            return buildImageResponse(mime, new ByteArrayInputStream(bytes));
        } catch (Exception ignored) {
            // 断网或请求异常时交回 WebView 默认处理，不崩溃
            return null;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private static WebResourceResponse buildImageResponse(String mime, InputStream stream) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "public, max-age=2592000, immutable");
        headers.put("Access-Control-Allow-Origin", "https://app.furzl.cn");
        headers.put("X-ZLFur-Cache", "disk");
        return new WebResourceResponse(mime, null, 200, "OK", headers, stream);
    }

    private void writeAtomic(File target, byte[] data) {
        File tmp = new File(cacheDir, target.getName() + "." + Thread.currentThread().getId() + ".tmp");
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            fos.write(data);
            fos.flush();
        } catch (Exception e) {
            tmp.delete();
            return;
        }
        if (!tmp.renameTo(target)) {
            tmp.delete();
        }
    }

    private void scheduleTrimIfNeeded() {
        if (!trimScheduled.compareAndSet(false, true)) {
            return;
        }
        trimExecutor.execute(() -> {
            try {
                trimCache();
            } finally {
                trimScheduled.set(false);
            }
        });
    }

    private void trimCache() {
        File[] files = cacheDir.listFiles((dir, name) -> name.endsWith(".bin"));
        if (files == null || files.length == 0) {
            return;
        }
        long total = 0;
        for (File f : files) {
            total += f.length();
        }
        if (total <= MAX_CACHE_BYTES) {
            return;
        }
        Arrays.sort(files, Comparator.comparingLong(File::lastModified));
        for (File f : files) {
            if (total <= TRIM_TARGET_BYTES) {
                break;
            }
            long len = f.length();
            String base = f.getName().substring(0, f.getName().length() - 4);
            f.delete();
            new File(cacheDir, base + ".meta").delete();
            total -= len;
        }
    }

    private static String readMeta(File metaFile) throws Exception {
        byte[] raw = new byte[(int) Math.min(metaFile.length(), 128)];
        try (FileInputStream fis = new FileInputStream(metaFile)) {
            int n = fis.read(raw);
            if (n <= 0) return "image/webp";
            String s = new String(raw, 0, n, StandardCharsets.UTF_8).trim();
            return s.startsWith("image/") ? s : "image/webp";
        }
    }

    private static boolean looksLikeImagePath(String path) {
        if (path == null) return false;
        String lower = path.toLowerCase(Locale.ROOT);
        return lower.endsWith(".png")
            || lower.endsWith(".jpg")
            || lower.endsWith(".jpeg")
            || lower.endsWith(".webp")
            || lower.endsWith(".avif")
            || lower.endsWith(".gif")
            || lower.endsWith(".ico");
    }

    private static String normalizeMime(String rawContentType, String urlStr) {
        if (rawContentType != null) {
            String clean = rawContentType.split(";")[0].trim().toLowerCase(Locale.ROOT);
            if (clean.startsWith("image/")) {
                return clean;
            }
        }
        String lower = urlStr.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".avif")) return "image/avif";
        if (lower.endsWith(".webp")) return "image/webp";
        return "application/octet-stream";
    }

    private static String sha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(64);
            for (byte b : digest) {
                sb.append(Character.forDigit((b >>> 4) & 0xF, 16));
                sb.append(Character.forDigit(b & 0xF, 16));
            }
            return sb.toString();
        } catch (Exception e) {
            return null;
        }
    }
}
