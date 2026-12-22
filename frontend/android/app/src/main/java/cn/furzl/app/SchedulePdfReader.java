package cn.furzl.app;

import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.os.SystemClock;
import android.system.ErrnoException;
import android.util.Base64;
import android.webkit.WebView;
import android.webkit.WebResourceRequest;
import androidx.annotation.RequiresApi;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.IntConsumer;

/** 一次已确认的导出。校方 WebView 没有原生桥，按本次随机标识分块取出结果。 */
@RequiresApi(Build.VERSION_CODES.P)
final class SchedulePdfReader {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final String key = "__zlPdf_" + UUID.randomUUID().toString().replace("-", "");
    private final WebView web;
    private final String url;
    private final ResultReceiver receiver;
    private final IntConsumer complete;
    private boolean stopped;
    private byte[] file;
    private int received;
    private long acceptNavigationUntil;

    SchedulePdfReader(WebView web, ResultReceiver receiver, IntConsumer complete) {
        this.web = web;
        this.url = web.getUrl();
        this.receiver = receiver;
        this.complete = complete;
    }

    JSONObject request(String term, boolean confirmScope) throws JSONException {
        return new JSONObject().put("key", key).put("term", term).put("confirmScope", confirmScope);
    }

    void start(String script) {
        handler.postDelayed(() -> finish(R.string.school_pdf_timeout), TimeUnit.SECONDS.toMillis(20));
        acceptNavigationUntil = SystemClock.elapsedRealtime() + 1500;
        web.evaluateJavascript(script, this::next);
    }

    boolean takeNavigation(WebResourceRequest request) {
        if (stopped || !request.isForMainFrame() || request.isRedirect() || request.hasGesture()
            || !"GET".equals(request.getMethod()) || SystemClock.elapsedRealtime() >= acceptNavigationUntil) return false;
        String target = request.getUrl().toString();
        if (!ScheduleOrigins.isPdfNavigation(url, target)) return false;
        acceptNavigationUntil = 0;
        web.evaluateJavascript(read("false," + JSONObject.quote(target)), null);
        return true;
    }

    private String read(String args) {
        return "location.href===" + JSONObject.quote(url) + " && window." + key + " && window."
            + key + "(" + args + ")";
    }

    private void poll() {
        if (stopped) return;
        if (!url.equals(web.getUrl())) finish(R.string.school_pdf_changed);
        else web.evaluateJavascript(read("false"), this::next);
    }

    private void next(String result) {
        if (stopped) return;
        if (!url.equals(web.getUrl())) {
            finish(R.string.school_pdf_changed);
            return;
        }
        try {
            if (result == null || result.length() > 96 * 1024) throw new JSONException("size");
            JSONObject value = new JSONObject(result);
            if (value.optBoolean("waiting")) {
                handler.postDelayed(this::poll, 120);
                return;
            }
            switch (value.optString("error")) {
                case "": break;
                case "large": finish(R.string.school_pdf_large); return;
                case "changed": case "week": finish(R.string.school_pdf_changed); return;
                case "invalid": finish(R.string.school_pdf_invalid); return;
                default: finish(R.string.school_pdf_export); return;
            }
            int size = value.getInt("size");
            if (size < 10 || size > SchedulePdfTransfer.MAX_BYTES) throw new JSONException("size");
            if (file == null) file = new byte[size];
            byte[] part = Base64.decode(value.getString("chunk"), Base64.NO_WRAP);
            if (file.length != size || part.length != Math.min(48 * 1024, size - received)) {
                throw new JSONException("chunk");
            }
            System.arraycopy(part, 0, file, received, part.length);
            received += part.length;
            if (received < size) {
                handler.post(this::poll);
                return;
            }
            SchedulePdfTransfer.send(receiver, file, new ResultReceiver(handler) {
                @Override protected void onReceiveResult(int code, Bundle data) {
                    finish(code == 1 && !stopped && url.equals(web.getUrl()) ? 0 : R.string.school_pdf_export);
                }
            });
            file = null;
        } catch (JSONException | RuntimeException | ErrnoException invalid) {
            finish(R.string.school_pdf_export);
        }
    }

    private void finish(int error) {
        if (stopped) return;
        cancel(true);
        complete.accept(error);
    }

    void cancel(boolean notifyPage) {
        if (stopped) return;
        stopped = true;
        handler.removeCallbacksAndMessages(null);
        file = null;
        if (notifyPage && url.equals(web.getUrl())) web.evaluateJavascript(read("true"), null);
    }
}
