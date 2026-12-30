package cn.furzl.app;

import android.app.Activity;
import android.os.Build;
import android.webkit.WebView;
import androidx.annotation.RequiresApi;
import java.io.IOException;
import java.net.URI;
import java.util.function.Consumer;
import org.json.JSONObject;

/** 网页只提供候选路径和功能号。最终导航地址由客户端限定线路、主机、页面和参数。 */
@RequiresApi(Build.VERSION_CODES.P)
final class SchoolMenu {
    private SchoolMenu() {}
    private static String reader;

    static boolean schedulePath(String path) {
        return "/jwglxt/kbcx/xskbcx_cxXskbcxIndex.html".equals(path)
            || "/jwglxt/kbcx/xsgrkb_cxXsgrkbIndex.html".equals(path);
    }

    static String resolve(String route, String feature, String entry) {
        String expected = SchoolSession.featureUrl(route, feature);
        if (expected == null || "menu".equals(feature) || entry == null || entry.length() > 130) return null;
        String[] parts = entry.split("\\|", -1);
        if (parts.length != 2 || !parts[1].matches("(?:N[0-9]{3,8})?")) return null;
        String path = "/jwglxt/" + parts[0];
        URI uri = URI.create(expected);
        if ("schedule".equals(feature) ? !schedulePath(path) : !uri.getRawPath().equals(path)) return null;
        String page = "https://" + uri.getHost() + path;
        if (!parts[1].isEmpty()) return page + "?gnmkdm=" + parts[1] + "&layout=default";
        return uri.getRawQuery() == null ? page : page + "?" + uri.getRawQuery();
    }

    static void find(Activity activity, WebView web, String route, String feature, Consumer<String> callback) {
        String url = web.getUrl();
        if (!SchoolSession.isCurrent(activity) || !SchoolSession.featurePage(url, route, "menu")
                || SchoolSession.featureUrl(route, feature) == null) return;
        try {
            if (reader == null) reader = EnrollmentPage.read(activity.getAssets().open("school-menu.js"));
        } catch (IOException missing) {
            callback.accept(null);
            return;
        }
        // 与扩展共用解析器。每次调用使用局部作用域，避免在校方页面重复声明变量。
        String script = "(() => {\n" + reader + "\nreturn readSchoolMenu(" + JSONObject.quote(feature) + ");\n})()";
        web.evaluateJavascript(script, raw -> {
            if (!SchoolSession.isCurrent(activity) || !url.equals(web.getUrl())) return;
            String entry = raw != null && raw.length() <= 132 && raw.startsWith("\"") && raw.endsWith("\"")
                ? raw.substring(1, raw.length() - 1) : "";
            String page = resolve(route, feature, entry);
            if (BuildConfig.DEBUG && BuildConfig.ENROLLMENT_READ_ONLY) {
                String result = page != null ? "resolved" : entry.matches("pending|ambiguous|missing-link")
                    ? entry : entry.isEmpty() ? "script-error" : "unsupported";
                android.util.Log.i("SchoolProbe", feature + " menu-" + result);
            }
            callback.accept(page);
        });
    }
}
