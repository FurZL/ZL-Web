package cn.furzl.app;

import android.content.Intent;
import android.graphics.Bitmap;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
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
import androidx.annotation.RequiresApi;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import java.io.IOException;
import java.util.Collections;
import java.util.concurrent.TimeUnit;

/** 仅确认校方页面。正式版只打开登录和教务首页，不提供任意 URL 或脚本入口。 */
@RequiresApi(Build.VERSION_CODES.P)
public final class SchoolSessionActivity extends AppCompatActivity {
    private static final boolean FIXTURE = BuildConfig.DEBUG && BuildConfig.ENROLLMENT_FIXTURE;
    private static final String SAMPLE = "school-session-fixture.html";
    private final Handler main = new Handler(Looper.getMainLooper());
    private final long deadline = SystemClock.elapsedRealtime() + TimeUnit.MINUTES.toMillis(12);
    private final Runnable expire = () -> complete(false);
    private String owner, route, feature;
    private volatile String target;
    private View shield;
    private WebView web;
    private TextView host, hint;
    private Button sso, home, checkAgain;
    private boolean probe, loginRequired, triedSso, resumedProbe, failed;
    private int generation;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        owner = getIntent().getStringExtra("owner");
        route = getIntent().getStringExtra("route");
        feature = getIntent().getStringExtra("feature");
        target = SchoolSession.featureUrl(route, feature);
        probe = !"menu".equals(feature);
        if (saved != null || !SchoolSession.validOwner(owner) || target == null
            || (probe && !(FIXTURE || (BuildConfig.DEBUG && BuildConfig.ENROLLMENT_READ_ONLY)))) {
            finish();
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
            ((TextView) findViewById(R.id.school_title)).setText(probe ? R.string.school_probe_title : R.string.school_session_title);
            host = findViewById(R.id.school_host);
            hint = findViewById(R.id.school_hint);
            sso = findViewById(R.id.school_sso);
            sso.setOnClickListener(v -> {
                if (!triedSso && SchoolSession.isCurrent(this) && ScheduleOrigins.isAcademicLogin(web.getUrl())) {
                    triedSso = true;
                    sso.setVisibility(View.GONE);
                    web.loadUrl(ScheduleOrigins.singleSignOn(web.getUrl()));
                }
            });
            home = findViewById(R.id.reopen_school);
            home.setVisibility(View.GONE);
            home.setOnClickListener(v -> {
                if (!probe && !FIXTURE && SchoolSession.isCurrent(this)) {
                    home.setVisibility(View.GONE);
                    web.loadUrl(ScheduleOrigins.entry(route));
                }
            });
            checkAgain = findViewById(R.id.read_schedule);
            checkAgain.setVisibility(View.GONE);
            checkAgain.setText(R.string.school_session_retry);
            checkAgain.setOnClickListener(v -> {
                if (!probe && !failed && SchoolSession.isCurrent(this)
                    && SchoolSession.featurePage(web.getUrl(), route, "menu")) {
                    checkAgain.setVisibility(View.GONE);
                    hint.setText(R.string.school_session_check);
                    check(web.getUrl(), "menu", ++generation, 0);
                }
            });
            findViewById(R.id.cancel_school).setOnClickListener(v -> cancel());
            getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
                @Override public void handleOnBackPressed() { cancel(); }
            });
            web = new WebView(this);
            WebView.setWebContentsDebuggingEnabled(false);
            FrameLayout frame = findViewById(R.id.school_page);
            frame.addView(web);
            // 不隐藏 WebView，避免校方页面在后台暂停渲染。只读入口始终隔开触摸和辅助操作。
            shield = new View(this);
            shield.setBackgroundColor(android.graphics.Color.WHITE);
            shield.setClickable(true);
            shield.setVisibility(View.GONE);
            frame.addView(shield);
            configure();
            SchoolSession.open(this, route, this::start, this::finish);
        } catch (RuntimeException failure) {
            finish();
        }
    }

    private void start() {
        String menu = ScheduleOrigins.entry(route);
        if (probe) target = null;
        load(FIXTURE ? menu + (probe ? "" : "?fixtureLogin=1") : probe ? menu : SchoolSession.entry(route));
    }

    private void load(String url) {
        if (!FIXTURE) {
            web.loadUrl(url);
            return;
        }
        try {
            String html = EnrollmentPage.read(getAssets().open(SAMPLE));
            web.loadDataWithBaseURL(url, html, "text/html", "utf-8", url);
        } catch (IOException missing) {
            finish();
        }
    }

    private void configure() {
        web.setSaveEnabled(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        WebSettings settings = web.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        if (FIXTURE) settings.setBlockNetworkLoads(true);
        ProgressBar progress = findViewById(R.id.school_progress);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage message) { return true; }
            @Override public void onProgressChanged(WebView v, int value) {
                progress.setProgress(value);
                progress.setVisibility(value < 100 ? View.VISIBLE : View.INVISIBLE);
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (FIXTURE && request.isForMainFrame()) {
                    if ("data".equals(request.getUrl().getScheme())) return null;
                    if (url.equals(target)) {
                        try {
                            return new WebResourceResponse("text/html", "UTF-8", getAssets().open(SAMPLE));
                        } catch (IOException missing) { main.post(() -> complete(false)); }
                    }
                }
                if (!FIXTURE && allowed(request)) return null;
                if (request.isForMainFrame()) main.post(() -> problem(R.string.school_session_blocked));
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", Collections.emptyMap(), null);
            }

            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                if (!FIXTURE && allowed(request)) return false;
                if (request.isForMainFrame()) problem(R.string.school_session_blocked);
                return true;
            }

            @Override public void onPageStarted(WebView v, String url, Bitmap icon) {
                generation++;
                failed = false;
                checkAgain.setVisibility(View.GONE);
                home.setVisibility(View.GONE);
                String domain = ScheduleOrigins.schoolHost(url);
                if (domain == null) { complete(false); return; }
                if (FIXTURE) host.setText(R.string.enroll_demo_host);
                else host.setText(domain);
                sso.setVisibility(View.GONE);
                hint.setText(R.string.school_session_check);
                // 验证功能入口时不暴露查询、保存、选课和退选按钮。
                boolean cover = probe && !SchoolSession.loginPage(url);
                shield.setVisibility(cover ? View.VISIBLE : View.GONE);
                v.setImportantForAccessibility(cover ? View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                    : View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
                v.setFocusable(!cover);
            }

            @Override public void onPageFinished(WebView v, String url) {
                if (failed || !SchoolSession.isCurrent(SchoolSessionActivity.this) || !url.equals(v.getUrl())) return;
                if (SchoolSession.loginPage(url)) {
                    showLogin(url);
                } else if (SchoolSession.featurePage(url, route, feature) && (!probe || url.equals(target))) {
                    check(url, feature, ++generation, 0);
                } else if (probe && !resumedProbe && SchoolSession.featurePage(url, route, "menu")) {
                    findEntry(url, ++generation, SystemClock.elapsedRealtime());
                } else if (probe) {
                    problem(R.string.school_session_unknown);
                } else {
                    hint.setText(R.string.school_session_unknown);
                    if (!probe && !FIXTURE) home.setVisibility(View.VISIBLE);
                }
            }

            @Override public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                handler.cancel();
                if (error.getUrl() != null && error.getUrl().equals(v.getUrl())) problem(R.string.school_session_certificate);
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError error) {
                if (req.isForMainFrame()) problem(R.string.school_session_network);
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest req, WebResourceResponse response) {
                if (req.isForMainFrame()) {
                    probeFailure("http-" + response.getStatusCode());
                    if (response.getStatusCode() == 401) {
                        loginRequired = true;
                        SchoolSession.loginRequired(SchoolSessionActivity.this);
                    }
                    problem(R.string.school_session_http);
                }
            }
            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                detach();
                complete(false);
                return true;
            }
        });
    }

    private boolean allowed(WebResourceRequest request) {
        String url = request.getUrl().toString();
        if (request.isForMainFrame() && ScheduleOrigins.schoolHost(url) == null) return false;
        // 只允许功能页本身的 GET，阻止加载后的成绩请求、导出请求或选课操作。
        String path = request.getUrl().getPath();
        if (path != null && path.matches("(?i)/jwglxt/(cjcx|xsxk|kbcx|jxzxjhgl)/.*")) {
            return probe && request.isForMainFrame() && "GET".equals(request.getMethod()) && url.equals(target);
        }
        return true;
    }

    private void showLogin(String url) {
        loginRequired = true;
        SchoolSession.loginRequired(this);
        if (FIXTURE || probe) { complete(false); return; }
        if (!probe) home.setVisibility(View.VISIBLE);
        web.setVisibility(View.VISIBLE);
        if (ScheduleOrigins.isAcademicLogin(url)) {
            hint.setText(triedSso ? R.string.school_returned : R.string.school_separate);
            sso.setVisibility(triedSso ? View.GONE : View.VISIBLE);
        } else hint.setText(R.string.school_session_auth);
    }

    private void findEntry(String url, int current, long started) {
        if (generation != current || !SchoolSession.isCurrent(this) || !url.equals(web.getUrl())) return;
        SchoolSession.inspectPage(this, web, url, "menu", state -> {
            if (generation != current) return;
            if (state < 0) { showLogin(url); return; }
            if (state == 0) { waitForMenu(url, current, started); return; }
            SchoolMenu.find(this, web, route, feature, entry -> {
                if (generation != current) return;
                if (entry == null) { waitForMenu(url, current, started); return; }
                resumedProbe = true;
                target = entry;
                generation++;
                load(entry);
            });
        });
    }

    private void waitForMenu(String url, int current, long started) {
        if (SystemClock.elapsedRealtime() - started < TimeUnit.SECONDS.toMillis(7)) {
            main.postDelayed(() -> findEntry(url, current, started), 500);
        } else {
            probeFailure("menu-unavailable");
            complete(false);
        }
    }

    private void check(String url, String kind, int current, int attempt) {
        if (generation != current || !SchoolSession.isCurrent(this) || !url.equals(web.getUrl())) return;
        SchoolSession.inspectPage(this, web, url, kind, outcome -> {
            if (generation != current) return;
            if (outcome < 0) {
                showLogin(url);
            } else if (outcome == 1) {
                probeFailure("reached");
                complete(true);
            } else if (attempt < (probe ? 16 : 5)) {
                main.postDelayed(() -> check(url, kind, current, attempt + 1), 600);
            } else if (probe) {
                probeFailure("unrecognized-" + kind);
                complete(false);
            } else {
                // 登录后菜单可能延迟渲染。保留原窗口，只有本人要求时才重新检查或访问首页。
                hint.setText(R.string.school_session_unrecognized);
                if (!FIXTURE) home.setVisibility(View.VISIBLE);
                checkAgain.setEnabled(true);
                checkAgain.setVisibility(View.VISIBLE);
            }
        });
    }

    // 仅在只读测试包区分入口失败原因，不记录地址、页面文字或账号。
    private void probeFailure(String reason) {
        if (BuildConfig.DEBUG && BuildConfig.ENROLLMENT_READ_ONLY && probe) {
            android.util.Log.i("SchoolProbe", feature + " " + reason);
        }
    }

    private void problem(int message) {
        if (!SchoolSession.isCurrent(this)) return;
        if (probe) probeFailure(getResources().getResourceEntryName(message));
        if (FIXTURE || probe) { complete(false); return; }
        generation++;
        failed = true;
        hint.setText(message);
        sso.setVisibility(View.GONE);
        checkAgain.setVisibility(View.GONE);
        home.setVisibility(View.VISIBLE);
    }

    private void cancel() {
        // 用户停止整轮检查时返回 RESULT_CANCELED，不能当成单个入口未识别而继续。
        if (probe) finish();
        else complete(false);
    }

    private void complete(boolean reached) {
        if (isFinishing()) return;
        if (SchoolSession.isCurrent(this)) {
            setResult(RESULT_OK, new Intent().putExtras(SchoolSession.status(owner))
                .putExtra("reached", reached).putExtra("loginRequired", loginRequired));
        }
        finish();
    }

    @Override protected void onResume() {
        super.onResume();
        main.removeCallbacks(expire);
        main.postDelayed(expire, Math.max(0, deadline - SystemClock.elapsedRealtime()));
    }

    private void detach() {
        if (web == null) return;
        ((FrameLayout) findViewById(R.id.school_page)).removeView(web);
        web.destroy();
        web = null;
    }

    @Override protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        if (web != null) web.stopLoading();
        detach();
        SchoolSession.close(this);
        super.onDestroy();
    }
}
