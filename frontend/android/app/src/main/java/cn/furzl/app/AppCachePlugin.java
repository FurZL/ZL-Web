package cn.furzl.app;

import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 原生图片与 WebView 缓存统计及一键清理插件：
 * - 仅清理 COS 公开图片磁盘缓存与 WebView 临时 HTTP 缓存；
 * - 绝不触碰 Android Keystore 登录凭据（refresh_token）或用户认证状态。
 */
@CapacitorPlugin(name = "AppCache")
public class AppCachePlugin extends Plugin {

    @PluginMethod
    public void getCacheSize(PluginCall call) {
        long imageBytes = CosImageCache.getCacheSizeBytes(getContext());
        JSObject ret = new JSObject();
        ret.put("imageBytes", imageBytes);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearImageCache(PluginCall call) {
        long freedBytes = CosImageCache.clearAll(getContext());
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.post(() -> {
                try {
                    webView.clearCache(true);
                } catch (Exception ignored) {
                    // ignore WebView cache clear failure
                }
            });
        }
        JSObject ret = new JSObject();
        ret.put("clearedBytes", freedBytes);
        call.resolve(ret);
    }
}
