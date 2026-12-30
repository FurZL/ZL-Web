package cn.furzl.app;

import android.content.Intent;
import android.graphics.Bitmap;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.os.SystemClock;
import android.view.View;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.annotation.RequiresApi;
import androidx.core.content.IntentCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.concurrent.TimeUnit;

/** 仅在 :school 进程内使用。没有 Capacitor 桥、任意 URL 或脚本入口。 */
@RequiresApi(Build.VERSION_CODES.P)
public final class ScheduleImportActivity extends AppCompatActivity {
    private static final long TIMEOUT = TimeUnit.MINUTES.toMillis(12);
    private final Handler timer = new Handler(Looper.getMainLooper());
    private final long expiresAt = SystemClock.elapsedRealtime() + TIMEOUT;
    private WebView web;
    private TextView host, hint;
    private Button read, signIn;
    private ProgressBar progress;
    private int navigation;
    private boolean failed, ready, closing, retriedSignIn;
    private String entry, route, feature;
    private boolean openedFeature;
    private ResultReceiver pdfReceiver;
    private SchedulePdfReader pdfReader;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            stop(R.string.school_unavailable);
            return;
        }
        route = getIntent().getStringExtra("route");
        entry = ScheduleOrigins.entry(route);
        feature = getIntent().getStringExtra("feature");
        if (saved != null || entry == null || (feature != null && (BuildConfig.ENROLLMENT_READ_ONLY
            || BuildConfig.ENROLLMENT_FIXTURE || !("grades".equals(feature) || "curriculum".equals(feature))))) {
            stop(R.string.school_expired);
            return;
        }
        try {
            SchoolSession.prepare(this);
            setContentView(R.layout.activity_schedule_import);
            ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.school_root), (v, insets) -> {
                Insets margin = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
                v.setPadding(margin.left, margin.top, margin.right, margin.bottom);
                return insets;
            });
            host = findViewById(R.id.school_host);
            hint = findViewById(R.id.school_hint);
            read = findViewById(R.id.read_schedule);
            signIn = findViewById(R.id.school_sso);
            progress = findViewById(R.id.school_progress);
            pdfReceiver = IntentCompat.getParcelableExtra(getIntent(), SchedulePdfTransfer.RECEIVER, ResultReceiver.class);
            if (feature == null) read.setOnClickListener(v -> readTimetable(pdfReceiver != null));
            else {
                TextView title = findViewById(R.id.school_title);
                title.setText(featureTitle());
                read.setText(featureTitle());
                read.setOnClickListener(v -> openFeature());
            }
            signIn.setOnClickListener(v -> retrySignIn());
            findViewById(R.id.cancel_school).setOnClickListener(v -> close(null));
            findViewById(R.id.reopen_school).setOnClickListener(v -> {
                if (ready && !closing) web.loadUrl(entry);
            });
            getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
                @Override public void handleOnBackPressed() {
                    if (web != null && !closing && web.canGoBack()) web.goBack();
                    else close(null);
                }
            });
            web = new WebView(this);
            WebView.setWebContentsDebuggingEnabled(false);
            ((FrameLayout) findViewById(R.id.school_page)).addView(web);
            configure();
            SchoolSession.open(this, route, () -> {
                if (!closing && web != null) {
                    ready = true;
                    web.loadUrl(SchoolSession.entry(route));
                }
            }, () -> stop(R.string.school_expired));
        } catch (RuntimeException unavailable) {
            stop(R.string.school_unavailable);
        }
    }

    @Override protected void onResume() {
        super.onResume();
        if (closing) return;
        long remaining = expiresAt - SystemClock.elapsedRealtime();
        if (remaining <= 0) stop(R.string.school_expired);
        else {
            timer.removeCallbacks(expire);
            timer.postDelayed(expire, remaining);
        }
    }

    private final Runnable expire = () -> stop(R.string.school_expired);

    private void retrySignIn() {
        if (!ready || closing || failed || retriedSignIn || web == null) return;
        if (SystemClock.elapsedRealtime() >= expiresAt) {
            stop(R.string.school_expired);
            return;
        }
        String url = web.getUrl();
        if (!ScheduleOrigins.isAcademicLogin(url)) return;
        retriedSignIn = true;
        signIn.setVisibility(View.GONE);
        web.loadUrl(ScheduleOrigins.singleSignOn(url));
    }

    private void configure() {
        WebSettings settings = web.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        web.setSaveEnabled(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage message) { return true; }
            @Override public void onReceivedTitle(WebView view, String title) {
                // 外网直连时，校园网访问提示页可能沿用教务地址并返回成功状态。
                if (!closing && title != null && title.contains("访问提示")) showFailure(R.string.school_network);
            }
            @Override public void onProgressChanged(WebView view, int value) {
                progress.setProgress(value);
                progress.setVisibility(value < 100 ? View.VISIBLE : View.INVISIBLE);
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                // 表单 POST 不一定触发 shouldOverrideUrlLoading，主文档也要在发出前检查。
                if (!req.isForMainFrame() || ScheduleOrigins.schoolHost(req.getUrl().toString()) != null) return null;
                timer.post(() -> stop(R.string.school_blocked));
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", Collections.emptyMap(), null);
            }

            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                if (!req.isForMainFrame()) return false;
                if (feature == null && pdfReader != null
                    && pdfReader.takeNavigation(req)) return true;
                if (ScheduleOrigins.schoolHost(req.getUrl().toString()) != null) return false;
                stop(R.string.school_blocked);
                return true;
            }

            @Override public void onPageStarted(WebView v, String url, Bitmap icon) {
                cancelPdf();
                navigation++;
                failed = false;
                read.setEnabled(false);
                read.setVisibility(View.VISIBLE);
                signIn.setVisibility(View.GONE);
                String domain = ScheduleOrigins.schoolHost(url);
                if (domain == null) {
                    stop(R.string.school_blocked);
                    return;
                }
                host.setText(domain);
                if (feature != null) read.setText(featureTitle());
                hint.setText(feature == null ? R.string.school_login : R.string.academic_login);
            }

            @Override public void onPageFinished(WebView v, String url) {
                if (closing || failed || pdfReader != null || !url.equals(v.getUrl())) return;
                String domain = ScheduleOrigins.schoolHost(url);
                if (domain == null) {
                    stop(R.string.school_blocked);
                    return;
                }
                host.setText(domain);
                if (SchoolSession.featurePage(url, route, "menu")) {
                    inspectMenu(url);
                    return;
                }
                SchoolSession.inspect(ScheduleImportActivity.this, v, url, route);
                if (ScheduleOrigins.isAcademicLogin(url)) {
                    hint.setText(retriedSignIn ? R.string.school_returned : R.string.school_separate);
                    if (!retriedSignIn) {
                        read.setVisibility(View.GONE);
                        signIn.setVisibility(View.VISIBLE);
                    }
                    return;
                }
                if (feature != null) {
                    if (SchoolSession.featurePage(url, route, feature)) {
                        openedFeature = true;
                        if ("grades".equals(feature)) {
                            hint.setText(R.string.academic_grades_help);
                            read.setVisibility(View.GONE);
                        } else {
                            hint.setText(R.string.academic_plan_help);
                            read.setText(R.string.academic_plan_read);
                            read.setEnabled(pdfReceiver != null);
                        }
                    }
                    return;
                }
                boolean eligible = ScheduleOrigins.canRead(url);
                hint.setText(eligible ? R.string.school_query : R.string.school_login);
                read.setEnabled(eligible);
            }

            @Override public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                handler.cancel();
                stop(R.string.school_tls);
            }

            @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError error) {
                if (req.isForMainFrame()) showFailure(R.string.school_error);
            }

            @Override public void onReceivedHttpError(WebView v, WebResourceRequest req, WebResourceResponse resp) {
                if (req.isForMainFrame()) showFailure(resp.getStatusCode() == 483
                    ? R.string.school_network : R.string.school_error);
            }

            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                detachWebView();
                stop(R.string.school_unavailable);
                return true;
            }
        });
    }

    private void showFailure(int message) {
        cancelPdf();
        navigation++;
        failed = true;
        signIn.setVisibility(View.GONE);
        read.setVisibility(View.VISIBLE);
        read.setEnabled(false);
        hint.setText(message);
    }

    private static String script(InputStream in) throws IOException {
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            StringBuilder out = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) out.append(line).append('\n');
            return out.toString();
        }
    }

    private int featureTitle() {
        return "grades".equals(feature) ? R.string.academic_grades : R.string.academic_plan;
    }

    private void inspectMenu(String url) {
        int generation = navigation;
        SchoolSession.inspectPage(this, web, url, "menu", result -> {
            if (closing || failed || generation != navigation || result < 0) return;
            read.setEnabled(true);
            // 只自动进入一次，避免校方拒绝访问并跳回首页时反复请求。
            if (result == 1 && !openedFeature) openFeature();
            else hint.setText(feature == null ? R.string.school_query : R.string.academic_choose);
        });
    }

    private void openFeature() {
        if (!ready || closing || failed || web == null || !read.isEnabled() || pdfReader != null) return;
        if (SystemClock.elapsedRealtime() >= expiresAt) {
            stop(R.string.school_expired);
            return;
        }
        String url = web.getUrl();
        if (SchoolSession.featurePage(url, route, "menu")) {
            int generation = navigation;
            read.setEnabled(false);
            SchoolMenu.find(this, web, route, feature == null ? "schedule" : feature, page -> {
                if (closing || failed || generation != navigation) return;
                if (page == null) {
                    read.setEnabled(true);
                    hint.setText(R.string.school_menu_select);
                    return;
                }
                openedFeature = true;
                web.loadUrl(page);
            });
        } else if ("curriculum".equals(feature) && pdfReceiver != null && SchoolSession.featurePage(url, route, feature)) {
            int generation = navigation;
            new AlertDialog.Builder(this)
                .setTitle(R.string.academic_plan_confirm)
                .setMessage(R.string.academic_plan_detail)
                .setNegativeButton(R.string.school_cancel, null)
                .setPositiveButton(R.string.academic_plan_send, (d, which) -> {
                    if (generation != navigation || closing || failed || pdfReader != null || web == null
                        || !url.equals(web.getUrl()) || SystemClock.elapsedRealtime() >= expiresAt) return;
                    read.setEnabled(false);
                    hint.setText(R.string.academic_plan_progress);
                    pdfReader = new SchedulePdfReader(web, pdfReceiver, error -> {
                        pdfReader = null;
                        if (closing || generation != navigation) return;
                        if (error == 0) close(new Intent().putExtra("curriculumPdf", true));
                        else planFailed();
                    });
                    try {
                        String reader = script(getAssets().open("curriculum-pdf.js"));
                        String current = script(getResources().openRawResource(R.raw.school_curriculum));
                        pdfReader.start("((globalThis) => {\n" + reader + "\n" + current
                            + "\nreturn readSchoolCurriculum(window, " + JSONObject.quote("https://" + ScheduleOrigins.schoolHost(url))
                            + ", " + pdfReader.request("", false) + ", globalThis.furzlReadCurriculumPdf);\n})({})");
                    } catch (IOException | JSONException | RuntimeException invalid) {
                        cancelPdf();
                        planFailed();
                    }
                }).show();
        }
    }

    private void planFailed() {
        read.setEnabled(true);
        hint.setText(R.string.academic_plan_error);
    }

    // 未确认时仅判断当前页是否有导出入口；只有确认后的单次请求才带随机标识。
    private String readScript(String url, boolean allowPdf, JSONObject request) throws IOException {
        String parser = script(getAssets().open("portal-parser.js"));
        String extract = script(getResources().openRawResource(R.raw.school_schedule));
        String origin = "https://" + ScheduleOrigins.schoolHost(url);
        String pdf = allowPdf ? script(getResources().openRawResource(R.raw.school_pdf)) : "";
        String offer = allowPdf ? ", ctx => schoolPdf(window, ctx, " + request + ")" : "";
        return "((globalThis, module) => {\n" + parser + "\n" + extract + "\n" + pdf
            + "\nreturn readSchoolSchedule(window, " + JSONObject.quote(origin)
            + ", module.exports.parsePortalResponse" + offer + ");\n})({}, {exports:{}})";
    }

    private void readTimetable(boolean offerPdf) {
        if (!ready || closing || failed || !read.isEnabled() || pdfReader != null) return;
        if (SystemClock.elapsedRealtime() >= expiresAt) {
            stop(R.string.school_expired);
            return;
        }
        String url = web.getUrl();
        if (!ScheduleOrigins.canRead(url)) {
            hint.setText(R.string.school_empty);
            return;
        }
        int generation = navigation;
        read.setEnabled(false);
        try {
            String js = readScript(url, offerPdf, null);
            web.evaluateJavascript(js, result -> {
                if (closing || web == null || generation != navigation || !url.equals(web.getUrl())) return;
                read.setEnabled(true);
                showResult(result, generation, offerPdf);
            });
        } catch (IOException | RuntimeException unavailable) {
            stop(R.string.school_unavailable);
        }
    }

    @RequiresApi(Build.VERSION_CODES.P)
    private void confirmPdf(JSONObject value, int generation) throws JSONException {
        String term = value.getString("term");
        if (!term.matches("20[0-9]{2}–20[0-9]{2} 第[一二三]学期")) throw new JSONException("term");
        boolean confirmScope = value.optBoolean("confirmScope", true);
        String url = web.getUrl();
        new AlertDialog.Builder(this)
            .setTitle(getString(R.string.school_pdf_title, term))
            .setMessage(R.string.school_pdf_detail)
            .setNegativeButton(R.string.school_cancel, null)
            .setNeutralButton(R.string.school_local, (d, which) -> {
                if (generation == navigation && !closing) readTimetable(false);
            })
            .setPositiveButton(R.string.school_pdf_continue, (d, which) -> {
                if (generation != navigation || closing || failed || pdfReader != null || web == null
                    || !ScheduleOrigins.canRead(url) || !url.equals(web.getUrl())) return;
                if (SystemClock.elapsedRealtime() >= expiresAt) {
                    stop(R.string.school_expired);
                    return;
                }
                read.setEnabled(false);
                hint.setText(R.string.school_pdf_progress);
                pdfReader = new SchedulePdfReader(web, pdfReceiver, error -> {
                    pdfReader = null;
                    if (closing || generation != navigation) return;
                    if (error == 0) close(new Intent().putExtra("pdfTerm", term));
                    else {
                        read.setEnabled(true);
                        hint.setText(error);
                    }
                });
                try {
                    pdfReader.start(readScript(url, true, pdfReader.request(term, confirmScope)));
                } catch (IOException | JSONException | RuntimeException invalid) {
                    cancelPdf();
                    read.setEnabled(true);
                    hint.setText(R.string.school_pdf_export);
                }
            }).show();
    }

    private void cancelPdf() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && pdfReader != null) {
            pdfReader.cancel(web != null);
            pdfReader = null;
        }
    }

    // 页面只能返回固定类别，错误提示不回显任何校方内容。
    private static int readError(String reason) {
        switch (reason) {
            case "loading": return R.string.school_loading;
            case "multiple": return R.string.school_multiple;
            case "day": return R.string.school_day;
            case "name": return R.string.school_name;
            case "period": return R.string.school_period;
            case "weeks": return R.string.school_weeks;
            case "time": return R.string.school_time;
            default: return R.string.school_layout;
        }
    }

    private void showResult(String result, int generation, boolean offerPdf) {
        if (result == null || result.length() > 192 * 1024) {
            hint.setText(R.string.school_large);
            return;
        }
        try {
            JSONObject value = new JSONObject(result);
            switch (value.optString("error")) {
                case "week": hint.setText(R.string.school_week); return;
                case "empty": hint.setText(R.string.school_empty); return;
                case "limit": hint.setText(R.string.school_large); return;
                case "partial": hint.setText(readError(value.optString("reason"))); return;
                case "": break;
                default: hint.setText(R.string.school_layout); return;
            }
            if (offerPdf && value.optBoolean("pdf") && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                confirmPdf(value, generation);
                return;
            }
            String draft = ScheduleDraft.sanitize(value);
            Intent data = new Intent().putExtra("draft", draft);
            if (value.optBoolean("confirmScope", true)) {
                new AlertDialog.Builder(this)
                    .setTitle(R.string.school_confirm)
                    .setMessage(R.string.school_confirm_detail)
                    .setNegativeButton(R.string.school_review, null)
                    .setPositiveButton(R.string.school_continue, (d, which) -> {
                        if (generation == navigation && !closing) close(data);
                    }).show();
            } else close(data);
        } catch (JSONException invalid) {
            hint.setText(R.string.school_layout);
        }
    }

    private void stop(int message) {
        if (closing) return;
        setResult(RESULT_CANCELED, new Intent().putExtra("reason", getString(message)));
        close(null);
    }

    private void detachWebView() {
        WebView v = web;
        web = null;
        if (v == null) return;
        ((FrameLayout) findViewById(R.id.school_page)).removeView(v);
        v.destroy();
    }

    private void close(Intent data) {
        if (closing) return;
        closing = true;
        cancelPdf();
        timer.removeCallbacksAndMessages(null);
        if (data != null) setResult(RESULT_OK, data);
        finish();
    }

    @Override protected void onDestroy() {
        closing = true;
        cancelPdf();
        timer.removeCallbacksAndMessages(null);
        if (web != null) {
            web.stopLoading();
            web.clearCache(true);
            web.clearHistory();
            web.clearFormData();
            detachWebView();
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) SchoolSession.close(this);
        super.onDestroy();
    }
}
