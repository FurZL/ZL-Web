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
import androidx.annotation.RequiresApi;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.IntentCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.IOException;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** 独立 :school 进程。登录与选课始终留在校方 WebView，按钮由原生层逐班确认。 */
@RequiresApi(Build.VERSION_CODES.P)
public final class SchoolEnrollmentActivity extends AppCompatActivity {
    private static final boolean FIXTURE = BuildConfig.DEBUG && BuildConfig.ENROLLMENT_FIXTURE;
    // 只取页面观察器在本地标出的变更，不向校方发出网络请求。
    private static final long LOCAL_READ_MS = 750;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final EnrollmentDeadline deadline = new EnrollmentDeadline(SystemClock.elapsedRealtime());
    private final Runnable expire = this::checkDeadline;
    private WebView web;
    private TextView host, hint;
    private Button action, home;
    private AlertDialog dialog;
    private EnrollmentPlan plan;
    private EnrollmentPage page;
    private boolean active, closing, failed, triedLogin;
    private int serial;
    private String identity;
    private JSONObject awaiting;
    private ResultReceiver receiver;
    private boolean observing, boundOrRead, waitingForTerm;
    private EnrollmentSyncIssue syncIssue;
    private String readOnlyCounts = "";
    private final Runnable receiveChanges = () -> readSelection(false, false);
    private EnrollmentCenter center;
    private boolean centerBusy;
    private int revision = -1;
    private final Runnable readCenter = () -> centerList(false);

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        if (saved != null || Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            abort(R.string.enroll_expired);
            return;
        }
        try {
            plan = new EnrollmentPlan(new JSONObject(getIntent().getStringExtra("plan")));
            ResultReceiver ready = IntentCompat.getParcelableExtra(getIntent(), "ready", ResultReceiver.class);
            receiver = ready;
            if (ready != null) {
                Bundle data = new Bundle();
                data.putParcelable("stop", SchedulePdfTransfer.remote(new ResultReceiver(main) {
                    @Override protected void onReceiveResult(int code, Bundle data) { abort(R.string.enroll_expired); }
                }));
                ready.send(0, data);
            }
            SchoolSession.prepare(this);
            setContentView(R.layout.activity_schedule_import);
            ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.school_root), (v, insets) -> {
                Insets margin = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
                v.setPadding(margin.left, margin.top, margin.right, margin.bottom);
                return insets;
            });
            ((TextView) findViewById(R.id.school_title)).setText(FIXTURE ? R.string.enroll_demo : R.string.enroll_title);
            host = findViewById(R.id.school_host);
            hint = findViewById(R.id.school_hint);
            action = findViewById(R.id.read_schedule);
            home = findViewById(R.id.reopen_school);
            Button done = findViewById(R.id.cancel_school);
            done.setText(R.string.enroll_done);
            done.setOnClickListener(v -> complete());
            home.setEnabled(false);
            home.setOnClickListener(v -> web.loadUrl(ScheduleOrigins.entry(plan.route)));
            action.setText(R.string.enroll_classes);
            action.setFilterTouchesWhenObscured(true);
            getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
                @Override public void handleOnBackPressed() { complete(); }
            });
            web = new WebView(this);
            WebView.setWebContentsDebuggingEnabled(false);
            ((FrameLayout) findViewById(R.id.school_page)).addView(web);
            configure();
            SchoolSession.open(this, plan.route, () -> {
                if (web == null || closing) return;
                if (FIXTURE) {
                    try {
                        String data = EnrollmentPage.read(getAssets().open("enrollment-fixture.html"));
                        if (plan.center) data = data.replace("<body>", "<body data-center>");
                        String source = ScheduleOrigins.enrollmentEntry(plan.route);
                        web.loadDataWithBaseURL(source, data, "text/html", "utf-8", source);
                    } catch (IOException error) { abort(R.string.enroll_expired); }
                } else {
                    home.setEnabled(true);
                    web.loadUrl(SchoolSession.entry(plan.route));
                }
            }, () -> abort(R.string.enroll_expired));
        } catch (JSONException | RuntimeException error) { abort(R.string.enroll_query_error); }
    }

    @Override public void onUserInteraction() {
        super.onUserInteraction();
        recordInput();
    }

    // 网页变化、定时读取、自动同步和恢复到前台都不延长时限。
    void recordInput() {
        if (plan != null && !plan.syncOnly && !closing && !failed) {
            deadline.recordInput(SystemClock.elapsedRealtime(), active);
        }
    }

    // 到原定时刻再核对最后一次输入，避免每次触摸都重排主线程消息。
    private boolean checkDeadline() {
        if (closing) return false;
        long remaining = deadline.remaining(SystemClock.elapsedRealtime());
        if (remaining == 0) {
            abort(R.string.enroll_timeout);
            return false;
        }
        main.removeCallbacks(expire);
        main.postDelayed(expire, remaining);
        return true;
    }

    @Override protected void onResume() {
        super.onResume();
        active = true;
        if (!checkDeadline()) return;
        if (syncIssue != null) showSyncIssue();
        else if (center != null) centerList(true);
        else if (observing) {
            action.setEnabled(true);
            readSelection(true, false);
        }
    }

    @Override protected void onPause() {
        active = false;
        if (!closing && page != null) {
            if (center != null) {
                main.removeCallbacks(readCenter);
                center.dismiss();
                centerBusy = false;
                serial++;
            } else if (observing) {
                serial++;
                main.removeCallbacks(receiveChanges);
                dismiss();
                hint.setText(R.string.enroll_sync_paused);
            } else {
                idle();
                hint.setText(awaiting != null ? R.string.enroll_unknown : R.string.enroll_stopped);
            }
        }
        super.onPause();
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
        if (FIXTURE) settings.setBlockNetworkLoads(true);
        web.setSaveEnabled(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        ProgressBar progress = findViewById(R.id.school_progress);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage message) { return true; }
            @Override public void onProgressChanged(WebView view, int value) {
                progress.setProgress(value);
                progress.setVisibility(value < 100 ? View.VISIBLE : View.INVISIBLE);
            }
            @Override public void onReceivedTitle(WebView view, String title) {
                if (title != null && title.contains("访问提示")) showFailure(R.string.school_network);
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                // 某些 WebView 会把 loadDataWithBaseURL 的主文档也交给拦截器。
                if (FIXTURE && request.isForMainFrame()) {
                    if ("data".equals(request.getUrl().getScheme())) return null;
                    if (ScheduleOrigins.enrollmentEntry(plan.route).equals(request.getUrl().toString())) {
                        try {
                            return new WebResourceResponse("text/html", "UTF-8", getAssets().open("enrollment-fixture.html"));
                        } catch (IOException missing) { main.post(() -> abort(R.string.enroll_expired)); }
                    }
                }
                if (!FIXTURE && (!request.isForMainFrame() || ScheduleOrigins.schoolHost(request.getUrl().toString()) != null)) return null;
                if (!FIXTURE) main.post(() -> abort(R.string.school_blocked));
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", Collections.emptyMap(), null);
            }

            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                if (FIXTURE) return true;
                if (!request.isForMainFrame() || ScheduleOrigins.schoolHost(request.getUrl().toString()) != null) return false;
                abort(R.string.school_blocked);
                return true;
            }

            @Override public void onPageStarted(WebView v, String url, Bitmap icon) {
                if (closing || syncIssue != null) return;
                // 已连接的顶层文档一旦离开，不将旧查询或申请沿用到新文档。
                if (page != null) {
                    if (!observing) { complete(); return; }
                    if (!EnrollmentPage.replaceInitialDocument(url, plan.route, boundOrRead)) {
                        stopSync(EnrollmentSyncIssue.SYNC_RELOADED);
                        return;
                    }
                    // 上个文档没有绑定账号，也没有返回任何记录。废弃它的所有回调后再初始化。
                    invalidateObserver();
                }
                failed = false;
                action.setEnabled(false);
                String domain = ScheduleOrigins.schoolHost(url);
                if (domain == null) { abort(R.string.school_blocked); return; }
                if (FIXTURE) host.setText(R.string.enroll_demo_host);
                else host.setText(domain);
                hint.setText(R.string.enroll_auth);
            }

            @Override public void onPageFinished(WebView v, String url) {
                if (closing || failed || syncIssue != null || !url.equals(v.getUrl()) || page != null) return;
                String domain = ScheduleOrigins.schoolHost(url);
                if (domain == null) { abort(R.string.school_blocked); return; }
                if (FIXTURE) host.setText(R.string.enroll_demo_host);
                else host.setText(domain);
                SchoolSession.inspect(SchoolEnrollmentActivity.this, v, url, plan.route);
                if (ScheduleOrigins.isEnrollmentPage(url, plan.route)) {
                    if (plan.center) {
                        startCenter();
                        return;
                    }
                    if (plan.syncOnly) {
                        startSync();
                        return;
                    }
                    hint.setText(BuildConfig.ENROLLMENT_READ_ONLY ? R.string.enroll_readonly_connected : R.string.enroll_connected);
                    idle();
                } else if (ScheduleOrigins.isSchoolMenu(url) &&
                        domain.equals(ScheduleOrigins.schoolHost(ScheduleOrigins.entry(plan.route)))) {
                    action.setEnabled(true);
                    action.setText(R.string.enroll_menu);
                    action.setOnClickListener(view -> {
                        if (!url.equals(web.getUrl()) || closing || failed) return;
                        action.setEnabled(false);
                        SchoolMenu.find(SchoolEnrollmentActivity.this, web, plan.route, "enrollment", entry -> {
                            if (closing || failed || page != null) return;
                            if (entry == null) {
                                action.setEnabled(true);
                                hint.setText(R.string.school_menu_select);
                            } else web.loadUrl(entry);
                        });
                    });
                    if (plan.center) action.performClick();
                } else if (ScheduleOrigins.isAcademicLogin(url) && !triedLogin) {
                    hint.setText(R.string.school_separate);
                    action.setEnabled(true);
                    action.setText(R.string.school_sign_in);
                    action.setOnClickListener(view -> {
                        if (!url.equals(web.getUrl())) return;
                        triedLogin = true;
                        action.setEnabled(false);
                        web.loadUrl(ScheduleOrigins.singleSignOn(url));
                    });
                }
            }

            @Override public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                handler.cancel();
                abort(R.string.school_tls);
            }

            @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError error) {
                if (req.isForMainFrame()) showFailure(R.string.school_error);
            }

            @Override public void onReceivedHttpError(WebView v, WebResourceRequest req, WebResourceResponse response) {
                if (!req.isForMainFrame()) return;
                if (response.getStatusCode() == 401) SchoolSession.loginRequired(SchoolEnrollmentActivity.this);
                showFailure(response.getStatusCode() == 483 ? R.string.school_network : R.string.school_error);
            }

            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                detach();
                abort(R.string.enroll_webview_error);
                return true;
            }
        });
    }

    private void showFailure(int message) {
        if (closing || syncIssue != null) return;
        if (observing) { stopSync(EnrollmentSyncIssue.SYNC_PAGE); return; }
        failed = true;
        serial++;
        dismiss();
        action.setEnabled(false);
        hint.setText(awaiting == null ? message : R.string.enroll_unknown);
    }

    private void detach() {
        if (web == null) return;
        ((FrameLayout) findViewById(R.id.school_page)).removeView(web);
        web.destroy();
        web = null;
    }

    private void abort(int message) {
        if (closing) return;
        if (syncIssue != null) {
            if (message == R.string.enroll_timeout || message == R.string.enroll_expired) close();
            return;
        }
        if (plan != null && plan.syncOnly) {
            if (message == R.string.enroll_timeout) stopSync(EnrollmentSyncIssue.SYNC_TIMEOUT);
            else if (message == R.string.enroll_expired) stopSync(EnrollmentSyncIssue.SYNC_EXPIRED);
            else stopSync(EnrollmentSyncIssue.SYNC_PAGE);
            return;
        }
        int reason = message == R.string.enroll_timeout ? R.string.enroll_idle_timeout : message;
        setResult(RESULT_CANCELED, new Intent().putExtra("reason", getString(reason)));
        close();
    }

    private void complete() {
        if (closing) return;
        if (syncIssue != null) { close(); return; }
        if (observing) {
            if (!usable(serial)) { abort(R.string.enroll_expired); return; }
            // 立即返回时也要核实最后一次变更与身份。旧异步回调不能覆盖这份回执。
            serial++;
            main.removeCallbacks(receiveChanges);
            action.setEnabled(false);
            readSelection(true, true);
            return;
        }
        finishWithResult();
    }

    private void finishWithResult() {
        if (!observing && plan.results.isEmpty() && (!plan.center || plan.selection == null)) setResult(RESULT_CANCELED, new Intent());
        else {
            try {
                setResult(RESULT_OK, new Intent().putExtra("response", plan.response()));
            } catch (JSONException error) {
                abort(R.string.enroll_unknown);
                return;
            }
        }
        close();
    }

    private void close() {
        closing = true;
        dismiss();
        main.removeCallbacksAndMessages(null);
        if (page != null) page.invalidate();
        finish();
    }

    @Override protected void onDestroy() {
        closing = true;
        dismiss();
        main.removeCallbacksAndMessages(null);
        if (page != null) page.invalidate();
        if (web != null) {
            web.stopLoading();
            web.clearCache(true);
            web.clearHistory();
            web.clearFormData();
            detach();
        }
        SchoolSession.close(this);
        super.onDestroy();
    }

    private void dismiss() {
        if (center != null) center.dismiss();
        if (dialog != null) dialog.dismiss();
        dialog = null;
    }

    private void idle() {
        serial++;
        dismiss();
        action.setEnabled(!failed);
        action.setText(R.string.enroll_classes);
        action.setOnClickListener(v -> connect());
    }

    private void showCenter(boolean visible) {
        web.setImportantForAccessibility(visible ? View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            : View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
        center.setVisibility(visible ? View.VISIBLE : View.GONE);
    }

    private void startCenter() {
        try {
            page = new EnrollmentPage(web, plan);
            center = new EnrollmentCenter(this, this::centerCommand);
            ((FrameLayout) findViewById(R.id.school_page)).addView(center);
            ((TextView) findViewById(R.id.school_title)).setText("小站选课中心");
            home.setVisibility(View.GONE);
            action.setText("刷新选课信息");
            action.setOnClickListener(v -> centerList(true));
            centerList(true);
        } catch (IOException error) { abort(R.string.enroll_expired); }
    }

    private void centerList(boolean force) {
        if (center == null || centerBusy || !usable(serial)) return;
        try {
            centerCommand(new JSONObject().put("op", "list").put("after", force ? -1 : revision));
        } catch (JSONException invalid) { abort(R.string.enroll_query_error); }
    }

    private void centerCommand(JSONObject cmd) {
        if (centerBusy || !usable(serial)) return;
        final String op = cmd.optString("op");
        if (BuildConfig.ENROLLMENT_READ_ONLY && ("withdraw".equals(op) || "enroll".equals(op))) return;
        boolean list = "list".equals(op);
        if (!list && center.getVisibility() != View.VISIBLE) return;
        main.removeCallbacks(readCenter);
        centerBusy = true;
        int epoch = serial;
        try { cmd.put("offset", center.offset); }
        catch (JSONException invalid) { abort(R.string.enroll_query_error); return; }
        if (!list) {
            plan.selection = null;
            revision = -1;
        }
        page.evaluate(cmd, reply -> {
            if (!usable(epoch)) return;
            centerBusy = false;
            action.setEnabled(true);
            String error = reply.optString("error");
            if ("account".equals(error)) { abort(R.string.enroll_identity_changed); return; }
            if (!error.isEmpty()) {
                center.dismiss();
                plan.selection = null;
                if ("closed".equals(error)) { abort(R.string.enroll_closed); return; }
                hint.setText("identity".equals(error) ? R.string.enroll_identity_missing :
                    "term".equals(error) ? R.string.enroll_term_error : R.string.enroll_stopped);
                if (list) showCenter(false);
                revision = -1;
                return;
            }
            if (reply.optBoolean("prompt")) {
                center.dismiss();
                showCenter(false);
                plan.selection = null;
                revision = -1;
                hint.setText("请处理学校的确认或验证，完成后自动回到选课中心。");
            } else if (list && !reply.optBoolean("unchanged")) {
                revision = reply.getInt("revision");
                JSONObject selection = EnrollmentPlan.cleanSelection(plan.term, reply.optJSONObject("selection"));
                plan.selection = selection != null && selection.optBoolean("complete")
                    && "verified".equals(selection.optString("identity")) ? selection : null;
                center.render(reply);
                showCenter(true);
                String notice = EnrollmentPlan.text(reply, "notice");
                hint.setText(!notice.isEmpty() ? notice : BuildConfig.ENROLLMENT_READ_ONLY ?
                    "只读体验 · 不会提交选退课" : "本人逐班确认 · 请在「我的已选」核实结果");
            } else if (reply.optBoolean("sent")) {
                hint.setText("已发出操作，请核实学校结果，勿重复操作。");
            }
            main.postDelayed(readCenter, list ? LOCAL_READ_MS : 150);
        }, () -> { if (usable(epoch)) abort(R.string.enroll_query_error); });
    }

    private void startSync() {
        if (observing || closing || failed || !ScheduleOrigins.isEnrollmentPage(web.getUrl(), plan.route)) return;
        try {
            if (page == null) page = new EnrollmentPage(web, plan);
            observing = true;
            serial++;
            dismiss();
            home.setEnabled(false);
            action.setEnabled(true);
            action.setText(R.string.enroll_sync_details);
            action.setOnClickListener(v -> {
                JSONObject current = plan.selection;
                if (current == null) showReadOnly(getString(waitMessage()) + readOnlyCounts, false);
                else showReadOnly(selectionDetails(current), true);
            });
            hint.setText(R.string.enroll_sync_wait);
            if (active) readSelection(true, false);
        } catch (IOException error) { stopSync(EnrollmentSyncIssue.SYNC_SCRIPT); }
    }

    private int waitMessage() {
        return waitingForTerm ? R.string.enroll_sync_no_term : R.string.enroll_sync_wait;
    }

    private void invalidateObserver() {
        serial++;
        main.removeCallbacks(receiveChanges);
        observing = waitingForTerm = false;
        dismiss();
        if (page != null) page.invalidate();
        page = null;
    }

    private void stopSync(EnrollmentSyncIssue issue) {
        if (closing || syncIssue != null) return;
        syncIssue = issue;
        boolean notify = observing;
        invalidateObserver();
        if (notify) publishSelection(null);
        setResult(RESULT_CANCELED, new Intent().putExtra("syncIssue", issue.name()));
        if (!BuildConfig.ENROLLMENT_READ_ONLY || hint == null || web == null
                || issue == EnrollmentSyncIssue.SYNC_TIMEOUT || issue == EnrollmentSyncIssue.SYNC_EXPIRED) {
            close();
            return;
        }
        // 只读诊断保留现场，停止一切观察与交互。仍服从原会话时限和主进程关闭。
        failed = true;
        web.stopLoading();
        action.setEnabled(false);
        home.setEnabled(false);
        hint.setText(issue.message);
        if (active) showSyncIssue();
    }

    private void showSyncIssue() {
        if (dialog != null && dialog.isShowing()) return;
        dialog = new AlertDialog.Builder(this).setTitle(R.string.enroll_sync_stopped)
            .setMessage(getString(R.string.enroll_sync_issue, getString(syncIssue.message), syncIssue.name()) + readOnlyCounts)
            .setCancelable(false)
            .setPositiveButton(R.string.enroll_back, (d, which) -> close()).show();
    }

    private String readOnlySummary(JSONObject counts) {
        if (!BuildConfig.ENROLLMENT_READ_ONLY || counts == null) return "";
        int total = counts.optInt("total", -1);
        if (total < -1 || total > 999) return "";
        for (String key : new String[]{"headers", "matched", "panels", "aligned", "rejected"}) {
            int n = counts.optInt(key, -1);
            if (n < 0 || n > 999) return "";
        }
        return getString(R.string.enroll_sync_counts, total < 0 ? "—" : Integer.toString(total),
            counts.optInt("headers"), counts.optInt("matched"), counts.optInt("panels"),
            counts.optInt("aligned"), counts.optInt("rejected"));
    }

    private void readSelection(boolean force, boolean finish) {
        int version = serial;
        if (!observing || !usable(version)) return;
        try {
            JSONObject cmd = new JSONObject().put("op", "observe").put("force", force);
            if (BuildConfig.ENROLLMENT_READ_ONLY) cmd.put("counts", true);
            page.evaluate(cmd, reply -> {
                JSONObject current = reply.optJSONObject("selection");
                if (reply.optBoolean("bound") || current != null) boundOrRead = true;
                if (!usable(version)) return;
                if (BuildConfig.ENROLLMENT_READ_ONLY && !reply.optBoolean("unchanged")) {
                    readOnlyCounts = readOnlySummary(reply.optJSONObject("counts"));
                }
                if (reply.has("error")) {
                    stopSync(EnrollmentSyncIssue.fromObserver(reply.optString("error")));
                    return;
                }
                if (!reply.optBoolean("unchanged")) {
                    waitingForTerm = reply.optBoolean("waitingTerm");
                    JSONObject value = reply.get("selection") == JSONObject.NULL ? null : reply.getJSONObject("selection");
                    if (value != null && (value.toString().length() > 128 * 1024 || value.getJSONArray("rows").length() > 60)) {
                        stopSync(EnrollmentSyncIssue.SYNC_SIZE);
                        return;
                    }
                    publishSelection(EnrollmentPlan.cleanSelection(plan.term, value));
                }
                if (finish && waitingForTerm) stopSync(EnrollmentSyncIssue.SYNC_TERM_UNKNOWN);
                else if (finish) finishWithResult();
                else main.postDelayed(receiveChanges, LOCAL_READ_MS);
            }, issue -> {
                if (usable(version)) stopSync(issue);
            });
        } catch (JSONException error) { stopSync(EnrollmentSyncIssue.SYNC_DATA); }
    }

    private void publishSelection(JSONObject value) {
        plan.selection = value;
        if (receiver != null) {
            Bundle data = new Bundle();
            if (value != null) data.putString("selection", value.toString());
            receiver.send(1, data);
        }
        if (value == null) hint.setText(waitMessage());
        else {
            String time = android.text.format.DateFormat.format("HH:mm:ss", System.currentTimeMillis()).toString();
            hint.setText(getString(R.string.enroll_sync_status, time, value.optJSONArray("rows").length(),
                getString(value.optBoolean("complete") ? R.string.enroll_sync_total : R.string.enroll_sync_partial),
                getString("verified".equals(value.optString("identity")) ? R.string.enroll_sync_verified : R.string.enroll_sync_guest)));
        }
        if (dialog != null && dialog.isShowing()) {
            dialog.setMessage(getString(R.string.enroll_readonly_notice,
                value == null ? getString(waitMessage()) + readOnlyCounts : selectionDetails(value)));
        }
    }

    private String selectionDetails(JSONObject current) {
        JSONArray rows = current.optJSONArray("rows");
        int pending = 0, withDetails = 0;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if ("待筛选".equals(row.optString("state"))) pending++;
            if (!row.optString("time").isEmpty() && !row.optString("location").isEmpty()) withDetails++;
        }
        return getString(R.string.enroll_sync_summary, plan.term, rows.length(), pending, withDetails,
            getString("verified".equals(current.optString("identity")) ? R.string.enroll_sync_verified : R.string.enroll_sync_guest),
            getString(current.optBoolean("complete") ? R.string.enroll_sync_total : R.string.enroll_sync_partial),
            getString(current.optBoolean("firstRound") ? R.string.enroll_readonly_found : R.string.enroll_readonly_not_found)) + readOnlyCounts;
    }

    private boolean usable(int version) {
        return active && !closing && version == serial && !failed && web != null
            && deadline.remaining(SystemClock.elapsedRealtime()) > 0 && ScheduleOrigins.isEnrollmentPage(web.getUrl(), plan.route);
    }

    private void failedRequest(int message) {
        idle();
        hint.setText(awaiting == null ? message : R.string.enroll_unknown);
        awaiting = null;
        if (BuildConfig.ENROLLMENT_READ_ONLY) showReadOnly(getString(message), false);
    }

    private void showReadOnly(String detail, boolean completed) {
        AlertDialog.Builder builder = new AlertDialog.Builder(this).setTitle(R.string.enroll_readonly_title)
            .setMessage(getString(R.string.enroll_readonly_notice, detail));
        if (completed) {
            builder.setNegativeButton(R.string.enroll_readonly_continue, null)
                .setPositiveButton(R.string.enroll_back, (d, which) -> complete());
        } else builder.setPositiveButton(R.string.enroll_readonly_continue, null);
        dialog = builder.show();
    }

    private void invoke(JSONObject cmd, EnrollmentPage.Reply callback) {
        int version = serial;
        if (!usable(version)) return;
        page.evaluate(cmd, reply -> {
            if (!usable(version)) return;
            switch (reply.optString("error")) {
                case "": callback.accept(reply); break;
                case "identity": failedRequest(R.string.enroll_identity_missing); break;
                case "account": abort(R.string.enroll_identity_changed); break;
                case "mask": abort(R.string.enroll_identity_mask); break;
                case "category": failedRequest(R.string.enroll_category_error); break;
                case "term": failedRequest(R.string.enroll_term_error); break;
                case "closed": failedRequest(R.string.enroll_closed); break;
                case "school": failedRequest(R.string.enroll_blocked); break;
                case "changed": failedRequest(R.string.enroll_changed); break;
                default: failedRequest(R.string.enroll_query_error);
            }
        }, () -> {
            if (usable(version)) failedRequest(R.string.enroll_query_error);
        });
    }

    private void connect() {
        if (observing || plan.syncOnly || !usable(serial)) return;
        try {
            if (page == null) {
                page = new EnrollmentPage(web, plan);
                home.setEnabled(false);
            }
            awaiting = null;
            action.setEnabled(false);
            invoke(new JSONObject().put("op", "connect"), result -> {
                String account = result.optString("account");
                if (!account.matches("尾号 (?:[A-Za-z0-9_-]{2}|[A-Za-z0-9_-]{4})")) {
                    abort(R.string.enroll_identity_mask);
                    return;
                }
                idle();
                if (BuildConfig.ENROLLMENT_READ_ONLY) {
                    showReadOnly(getString(R.string.enroll_readonly_info, plan.term, getString(result.optBoolean("firstRound")
                        ? R.string.enroll_readonly_found : R.string.enroll_readonly_not_found), result.optInt("sections"),
                        result.optInt("counted")), true);
                    return;
                }
                identity = plan.term + "　" + account + "　" + result.getString("category");
                choose();
            });
        } catch (IOException | JSONException error) { failedRequest(R.string.enroll_query_error); }
    }

    private String name(JSONObject course) {
        return course.optString("name") + " · " + course.optString("group") + " 班";
    }

    private void choose() {
        List<JSONObject> list = new ArrayList<>(plan.courses);
        if (plan.target != null) {
            list.remove(plan.target);
            list.add(0, plan.target);
        }
        String[] labels = new String[list.size() + 1];
        labels[0] = "核对清单 · " + plan.codes.size() + " 个课号（仅查询）";
        for (int i = 0; i < list.size(); i++) {
            JSONObject course = list.get(i);
            String key = EnrollmentPlan.key(course);
            JSONObject result = plan.results.get(key);
            String state = result == null ? course.optString("code") : result.optString("reason");
            labels[i + 1] = name(course) + "\n" + state + (plan.locked.contains(key) ? " · 仅核对" : " · 逐班核对");
        }
        dialog = new AlertDialog.Builder(this).setTitle(identity)
            .setItems(labels, (d, i) -> {
                JSONObject pick = i == 0 ? null : list.get(i - 1);
                List<String> codes = pick == null ? new ArrayList<>(plan.codes) : Collections.singletonList(pick.optString("code"));
                serial++;
                review(pick, codes, 0);
            })
            .setNegativeButton(R.string.school_cancel, null)
            .setNeutralButton(R.string.enroll_back, (d, which) -> complete()).show();
    }

    private void review(JSONObject pick, List<String> codes, int index) {
        int version = serial;
        if (!usable(version)) return;
        String code = codes.get(index);
        hint.setText(getString(R.string.enroll_checking, index + 1, codes.size(), code));
        action.setText(R.string.enroll_stop);
        action.setOnClickListener(v -> failedRequest(R.string.enroll_stopped));
        try {
            JSONArray groups = new JSONArray();
            for (JSONObject course : plan.courses) {
                if (course.optString("code").equals(code)) groups.put(course.optString("group"));
            }
            JSONObject cmd = new JSONObject().put("op", "review").put("serial", version)
                .put("code", code).put("groups", groups);
            if (pick != null && !plan.locked.contains(EnrollmentPlan.key(pick))) cmd.put("group", pick.getString("group"));
            long limit = SystemClock.elapsedRealtime() + 11000;
            invoke(cmd, start -> read(pick, codes, index, version, limit));
        } catch (JSONException error) { failedRequest(R.string.enroll_query_error); }
    }

    // 只取已点击这一次查询的异步回调。停止、切后台、换页都会使旧回调失效。
    private void read(JSONObject pick, List<String> codes, int index, int version, long limit) throws JSONException {
        if (!usable(version)) return;
        if (SystemClock.elapsedRealtime() > limit) { failedRequest(R.string.enroll_query_error); return; }
        invoke(new JSONObject().put("op", "read").put("serial", version), reply -> {
            if (reply.optBoolean("waiting")) {
                main.postDelayed(() -> {
                    try { read(pick, codes, index, version, limit); }
                    catch (JSONException error) { failedRequest(R.string.enroll_query_error); }
                }, 225);
                return;
            }
            JSONArray rows = reply.getJSONArray("rows");
            String code = codes.get(index);
            for (JSONObject course : plan.courses) {
                if (!code.equals(course.getString("code")) || (pick != null && pick != course)) continue;
                JSONObject match = null;
                for (int i = 0; i < rows.length(); i++) {
                    JSONObject candidate = rows.getJSONObject(i);
                    if (EnrollmentPlan.key(course).equals(EnrollmentPlan.key(candidate))) {
                        if (match != null) { match = null; break; }
                        match = candidate;
                    }
                }
                String state = plan.record(course, match);
                if (pick != null) {
                    idle();
                    if (match != null && match.optBoolean("canApply") && "enroll".equals(match.optString("action"))
                            && !plan.locked.contains(EnrollmentPlan.key(course))) {
                        confirm(pick, match);
                    } else {
                        hint.setText(getString(R.string.enroll_result, name(pick), state));
                    }
                    return;
                }
            }
            if (index + 1 < codes.size()) {
                main.postDelayed(() -> {
                    if (usable(version)) { serial++; review(null, codes, index + 1); }
                }, 850);
            } else {
                idle();
                hint.setText(R.string.enroll_connected);
                choose();
            }
        });
    }

    private String normalized(String text) {
        return Normalizer.normalize(text, Normalizer.Form.NFKC).replaceAll("\\s", "")
            .replace("星期", "周").replace("—", "-").replace("–", "-");
    }

    private boolean changed(JSONObject course, JSONObject row) {
        for (String field : new String[]{"name", "teacher", "time", "campus", "location"}) {
            String planned = normalized(course.optString(field));
            String live = normalized(row.optString("name".equals(field) ? "course" : field));
            if (!planned.isEmpty() && !live.isEmpty() && !planned.equals(live)) return true;
        }
        return false;
    }

    private void confirm(JSONObject course, JSONObject row) {
        int version = serial;
        hint.setText(R.string.enroll_connected);
        boolean changed = changed(course, row);
        String message = identity + "\n课号 " + row.optString("code") + "\n"
            + row.optString("teacher") + "　" + row.optString("time") + "\n"
            + row.optString("campus") + "　" + row.optString("location") + "\n\n" + row.optString("state");
        if (!row.optString("taken").isEmpty() && !row.optString("capacity").isEmpty()) {
            message += " · " + row.optString("taken") + " 人 / 容量 " + row.optString("capacity");
        }
        if (row.optBoolean("firstRound")) message += "\n第一轮超出容量时学校可能随机筛选，申请后仍可能落选。";
        message += "\n\n" + (changed ? getString(R.string.enroll_recheck) :
            FIXTURE ? "本页只操作合成数据。" : "确认后将在学校页面点一次这个班的选课按钮，额外验证由本人完成。");
        AlertDialog.Builder builder = new AlertDialog.Builder(this).setTitle(name(course)).setMessage(message)
            .setNegativeButton(R.string.school_cancel, null);
        if (!changed) {
            builder.setPositiveButton(FIXTURE ? R.string.enroll_confirm_demo : R.string.enroll_confirm,
                (d, i) -> { if (usable(version)) submit(course, row); });
        }
        dialog = builder.show();
        if (!changed) dialog.getButton(AlertDialog.BUTTON_POSITIVE).setFilterTouchesWhenObscured(true);
    }

    private void submit(JSONObject course, JSONObject row) {
        if (BuildConfig.ENROLLMENT_READ_ONLY || plan.syncOnly || observing) return;
        if (awaiting != null || plan.locked.contains(EnrollmentPlan.key(course))) return;
        try {
            JSONObject cmd = new JSONObject().put("op", "apply").put("id", row.getString("id"))
                .put("code", course.getString("code")).put("group", course.getString("group"));
            plan.markSent(course);
            awaiting = course;
            action.setEnabled(false);
            hint.setText(R.string.enroll_wait);
            invoke(cmd, reply -> {
                if (!reply.optBoolean("sent")) {
                    // 适配器明确未点击时，须重新做单班查询后才可能再确认。
                    plan.locked.remove(EnrollmentPlan.key(course));
                    plan.record(course, null);
                    awaiting = null;
                    failedRequest(R.string.enroll_not_sent);
                    return;
                }
                watchReceipt(serial, SystemClock.elapsedRealtime() + 15000);
            });
        } catch (JSONException error) { failedRequest(R.string.enroll_unknown); }
    }

    private void watchReceipt(int version, long limit) {
        if (!usable(version) || awaiting == null) return;
        if (SystemClock.elapsedRealtime() > limit) { failedRequest(R.string.enroll_unknown); return; }
        try {
            JSONObject cmd = new JSONObject().put("op", "receipt").put("code", awaiting.getString("code"))
                .put("group", awaiting.getString("group"));
            invoke(cmd, result -> {
                JSONObject row = result.optJSONObject("row");
                if (row == null) {
                    main.postDelayed(() -> watchReceipt(version, limit), 600);
                    return;
                }
                if (!EnrollmentPlan.key(awaiting).equals(EnrollmentPlan.key(row))) {
                    failedRequest(R.string.enroll_unknown);
                    return;
                }
                String state = plan.record(awaiting, row);
                String courseName = name(awaiting);
                awaiting = null;
                idle();
                hint.setText(getString(R.string.enroll_result, courseName, state));
                dialog = new AlertDialog.Builder(this).setTitle(courseName)
                    .setMessage(state + "\n请以学校公布的结果为准。不会自动写入正式课表。")
                    .setNegativeButton(R.string.enroll_continue, (d, which) -> connect())
                    .setPositiveButton(R.string.enroll_back, (d, which) -> complete()).show();
            });
        } catch (JSONException error) { failedRequest(R.string.enroll_unknown); }
    }
}
