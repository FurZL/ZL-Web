package cn.furzl.app;

import android.app.AlertDialog;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
    private static final long OTA_WATCHDOG_MS = 8_000L;

    SchedulePdfTransfer schedulePdf;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private Runnable otaWatchdogRunnable;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(AppIntegrityPlugin.class);
        registerPlugin(OtaUpdatePlugin.class);
        registerPlugin(PasskeyPlugin.class);
        registerPlugin(SecureStoragePlugin.class);
        registerPlugin(AppCachePlugin.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            schedulePdf = new SchedulePdfTransfer();
            registerPlugin(ScheduleImportPlugin.class);
            registerPlugin(SchoolEnrollmentPlugin.class);
            registerPlugin(SchoolSessionPlugin.class);
            registerPlugin(SchoolAcademicPlugin.class);
        }
        AppIntegrityGuard.Result integrity = AppIntegrityGuard.getOrVerify(this);
        OtaUpdateManager otaManager = OtaUpdateManager.getInstance(this);
        OtaUpdateManager.BootDecision otaBoot = otaManager.prepareAtStartup(integrity);

        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
            webView.setVerticalScrollBarEnabled(false);
            webView.setHorizontalScrollBarEnabled(false);

            if (!integrity.isDebug && !integrity.verified) {
                webView.stopLoading();
                webView.loadUrl("about:blank");
                webView.setVisibility(View.GONE);
                showIntegrityBlockedDialog(integrity.reason);
            } else {
                CosImageCache cosImageCache = new CosImageCache(this);
                this.bridge.setWebViewClient(new BridgeWebViewClient(this.bridge) {
                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                            WebResourceResponse pdf = schedulePdf.intercept(request);
                            if (pdf != null) return pdf;
                        }
                        WebResourceResponse fontFallback = otaManager.maybeServeBuiltinFont(request);
                        if (fontFallback != null) {
                            return fontFallback;
                        }
                        WebResourceResponse cached = cosImageCache.maybeIntercept(request);
                        if (cached != null) {
                            return cached;
                        }
                        return super.shouldInterceptRequest(view, request);
                    }
                });

                if (otaBoot.needsWatchdog) {
                    startOtaWatchdog();
                }
            }
        }
    }

    @Override
    public void onDestroy() {
        cancelOtaWatchdog();
        super.onDestroy();
    }

    void startOtaWatchdog() {
        cancelOtaWatchdog();
        OtaUpdateManager manager = OtaUpdateManager.getInstance(this);
        otaWatchdogRunnable = () -> manager.rollbackFromWatchdog(this.bridge);
        manager.setWatchdogCanceller(this::cancelOtaWatchdog);
        mainHandler.postDelayed(otaWatchdogRunnable, OTA_WATCHDOG_MS);
    }

    private void cancelOtaWatchdog() {
        if (otaWatchdogRunnable != null) {
            mainHandler.removeCallbacks(otaWatchdogRunnable);
            otaWatchdogRunnable = null;
        }
    }

    private void showIntegrityBlockedDialog(String reason) {
        new AlertDialog.Builder(this)
            .setTitle("安全完整性校验未通过")
            .setMessage(
                "检测到当前安装包签名或资源完整性异常（" + reason + "），可能经过非官方重打包或篡改。\n\n"
                + "为保护您的账号安全，请卸载当前应用并前往官网 www.furzl.cn 重新下载正版啫喱小站。"
            )
            .setCancelable(false)
            .setPositiveButton("退出应用", (dialog, which) -> {
                finishAffinity();
                System.exit(0);
            })
            .show();
    }
}
