package cn.furzl.app;

import android.content.Context;
import android.webkit.WebView;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** 在一次顶层文档内复用同一个适配器。仅原生窗口能构造这些固定操作。 */
final class EnrollmentPage {
    interface Reply { void accept(JSONObject result) throws JSONException; }
    interface Failure { void accept(EnrollmentSyncIssue issue); }

    private final String variable = "enrollment" + UUID.randomUUID().toString().replace("-", "");
    private final String nonce = JSONObject.quote(UUID.randomUUID().toString());
    private final WebView web;
    private final String route, url;
    private String initialize;
    private boolean invalid;

    static String read(InputStream in) throws IOException {
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            StringBuilder out = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) out.append(line).append('\n');
            return out.toString();
        }
    }

    EnrollmentPage(WebView web, EnrollmentPlan plan) throws IOException {
        this.web = web;
        route = plan.route;
        url = web.getUrl();
        if (!ScheduleOrigins.isEnrollmentPage(url, route)) throw new IOException("page");
        Context context = web.getContext();
        String adapter = read(context.getAssets().open("enrollment-core.js"));
        String controller = read(context.getResources().openRawResource(R.raw.school_enrollment));
        String origin = "https://" + ScheduleOrigins.schoolHost(url);
        initialize = "Object.defineProperty(window, '" + variable + "',{value:" + controller
            + "((chrome) => (" + adapter + ")," + JSONObject.quote(origin) + ","
            + JSONObject.quote(plan.term) + "," + nonce + "," + BuildConfig.ENROLLMENT_READ_ONLY
            + "," + plan.syncOnly + "," + plan.center + ")});\n";
    }

    void invalidate() { invalid = true; }

    // 初次登录后，教务可能先返回中间页再加载同一路径的新文档。
    static boolean replaceInitialDocument(String url, String route, boolean boundOrRead) {
        return !boundOrRead && ScheduleOrigins.isEnrollmentPage(url, route);
    }

    void evaluate(JSONObject cmd, Reply reply, Runnable error) {
        evaluate(cmd, reply, issue -> error.run());
    }

    void evaluate(JSONObject cmd, Reply reply, Failure error) {
        if (invalid || !url.equals(web.getUrl())) {
            error.accept(EnrollmentSyncIssue.SYNC_RELOADED);
            return;
        }
        // 标识符仅由本机随机生成。命令参数序列化为 JSON，不解释其内容。
        String function = "window." + variable;
        String call = initialize + "(typeof " + function + " === 'function' ? " + function
            + "(" + nonce + "," + cmd + ") : {error:'context'})";
        initialize = "";
        web.evaluateJavascript(call, result -> {
            if (invalid) return;
            if (!url.equals(web.getUrl())) {
                error.accept(EnrollmentSyncIssue.SYNC_RELOADED);
                return;
            }
            if (result == null || result.length() > 192 * 1024) {
                error.accept(result == null ? EnrollmentSyncIssue.SYNC_SCRIPT : EnrollmentSyncIssue.SYNC_SIZE);
                return;
            }
            final JSONObject value;
            try {
                value = new JSONObject(result);
            } catch (JSONException rejected) {
                error.accept(EnrollmentSyncIssue.SYNC_SCRIPT);
                return;
            }
            try {
                reply.accept(value);
            } catch (JSONException rejected) {
                error.accept(EnrollmentSyncIssue.SYNC_DATA);
            }
        });
    }
}
