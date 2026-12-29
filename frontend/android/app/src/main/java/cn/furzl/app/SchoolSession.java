package cn.furzl.app;

import android.app.Activity;
import android.app.Application;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.WebStorage;
import android.webkit.WebView;
import androidx.annotation.RequiresApi;
import androidx.webkit.WebStorageCompat;
import androidx.webkit.WebViewFeature;
import java.net.URI;
import java.util.ArrayDeque;
import java.util.function.Consumer;

/** :school 主线程独占一个 WebView 数据目录。凭据只由系统 WebView 管理。 */
@RequiresApi(Build.VERSION_CODES.P)
final class SchoolSession {
    private static final String OWNER = "owner", ROUTE = "route", CHECKED = "checkedAt";
    private static SharedPreferences prefs;
    private static final ArrayDeque<Runnable> waiting = new ArrayDeque<>();
    private static boolean deleting;
    private static boolean clearFailed;
    private static Window window;

    private static final class Window {
        final Activity activity;
        final String owner;
        final String route;
        final Runnable stop;
        boolean revoked;

        Window(Activity activity, String owner, String route, Runnable stop) {
            this.activity = activity;
            this.owner = owner;
            this.route = route;
            this.stop = stop;
        }
    }

    private SchoolSession() {}

    static boolean validOwner(String value) {
        return value != null && value.matches("[A-Za-z0-9_-]{1,128}");
    }

    static void prepare(Context context) {
        if (prefs != null) return;
        if (!(context.getPackageName() + ":school").equals(Application.getProcessName())) {
            throw new IllegalStateException("School WebView must use its own process");
        }
        WebView.setDataDirectorySuffix("zstu_school");
        prefs = context.getSharedPreferences("school_session_v1", Context.MODE_PRIVATE);
    }

    static String featureUrl(String route, String feature) {
        String host = ScheduleOrigins.schoolHost(ScheduleOrigins.entry(route));
        if (host == null || feature == null) return null;
        String base = "https://" + host + "/jwglxt/";
        switch (feature) {
            case "menu": return ScheduleOrigins.entry(route);
            case "schedule": return base + "kbcx/xskbcx_cxXskbcxIndex.html";
            case "enrollment": return ScheduleOrigins.enrollmentEntry(route);
            case "curriculum": return base + "jxzxjhgl/jxzxjhxxwh_cxJxzxjhxxwhIndex.html?gnmkdm=N153505&layout=default";
            case "grades": return base + "cjcx/cjcx_cxDgXscj.html?gnmkdm=N305005&layout=default";
            default: return null;
        }
    }

    static boolean featurePage(String url, String route, String feature) {
        String expected = featureUrl(route, feature);
        return expected != null && ScheduleOrigins.schoolHost(expected).equals(ScheduleOrigins.schoolHost(url))
            && ("schedule".equals(feature) ? SchoolMenu.schedulePath(URI.create(url).getRawPath())
                : URI.create(expected).getRawPath().equals(URI.create(url).getRawPath()));
    }

    private static boolean remembers(String owner) {
        return validOwner(owner) && owner.equals(prefs.getString(OWNER, null));
    }

    private static boolean reusable(String owner, String route) {
        return remembers(owner) && route.equals(prefs.getString(ROUTE, null)) && prefs.getLong(CHECKED, 0) > 0;
    }

    static String entry(String route) {
        String menu = ScheduleOrigins.entry(route);
        return window != null && reusable(window.owner, route) ? menu : ScheduleOrigins.singleSignOn(menu);
    }

    // 等待旧窗口销毁和异步 Cookie 删除完成，防止迟到的回调擦掉新登录或旧页面写回。
    private static void enqueue(Runnable task) {
        waiting.addLast(task);
        drain();
    }

    private static void drain() {
        // ActivityResult 可能早于旧窗口 onDestroy 到达。紧接着启动的入口要等销毁完成。
        while (!deleting && (window == null || (!window.revoked && !window.activity.isFinishing())) && !waiting.isEmpty()) {
            waiting.removeFirst().run();
        }
    }

    private static void purge(String keepOwner, Runnable done) {
        deleting = true;
        // 先撤销复用资格。若清理中途进程被杀，下次发现没有已认证的线路仍要重新清理。
        boolean committed = prefs.edit().clear().putString(OWNER, keepOwner).commit();
        Runnable complete = () -> {
            clearFailed = !committed;
            deleting = false;
            done.run();
            drain();
        };
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
                WebStorageCompat.deleteBrowsingData(WebStorage.getInstance(), complete);
            } else {
                WebStorage.getInstance().deleteAllData();
                CookieManager.getInstance().removeAllCookies(ignored -> {
                    CookieManager.getInstance().flush();
                    complete.run();
                });
            }
        } catch (RuntimeException unavailable) {
            clearFailed = true;
            deleting = false;
            done.run();
            drain();
        }
    }

    static void open(Activity activity, String route, Runnable ready, Runnable stop) {
        String owner = activity.getIntent().getStringExtra(OWNER);
        enqueue(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) return;
            if (window != null || ScheduleOrigins.entry(route) == null || (owner != null && !validOwner(owner))) {
                stop.run();
                return;
            }
            window = new Window(activity, owner, route, stop);
            Runnable launch = () -> {
                if (!isCurrent(activity)) return;
                if (clearFailed) stop.run();
                else ready.run();
            };
            if (!clearFailed && reusable(owner, route)) launch.run();
            else purge(remembers(owner) ? owner : null, launch);
        });
    }

    static boolean isCurrent(Activity activity) {
        return window != null && window.activity == activity && !window.revoked
            && !activity.isFinishing() && !activity.isDestroyed();
    }

    static void close(Activity activity) {
        if (window == null || window.activity != activity) return;
        Window last = window;
        window = null;
        if (!last.revoked && !deleting && !reusable(last.owner, last.route)) {
            purge(remembers(last.owner) ? last.owner : null, () -> {});
        } else drain();
    }

    static Bundle status(String owner) {
        Bundle result = new Bundle();
        if (remembers(owner)) {
            result.putBoolean("remember", true);
            result.putString(ROUTE, prefs.getString(ROUTE, null));
            result.putLong(CHECKED, prefs.getLong(CHECKED, 0));
        }
        return result;
    }

    static void manage(String command, String owner, boolean remember, Consumer<Bundle> reply) {
        enqueue(() -> {
            boolean reset = "clear".equals(command);
            boolean change = "setRemember".equals(command);
            if ((!reset && !validOwner(owner)) || (!reset && !change && !"status".equals(command))) {
                reply.accept(null);
                return;
            }
            boolean otherOwner = (prefs.contains(OWNER) && !remembers(owner))
                || (window != null && !java.util.Objects.equals(owner, window.owner));
            if (!reset && !otherOwner && !clearFailed && (!change || (remember && remembers(owner)))) {
                reply.accept(status(owner));
                return;
            }
            if (window != null) {
                // 只有 onDestroy 销毁 WebView 后才能完成清理。
                window.revoked = true;
                prefs.edit().clear().commit();
                waiting.addFirst(() -> purge(change && remember ? owner : null,
                    () -> reply.accept(clearFailed ? null : status(owner))));
                window.stop.run();
                return;
            }
            purge(change && remember ? owner : null, () -> reply.accept(clearFailed ? null : status(owner)));
        });
    }

    static void authenticated(Activity activity) {
        if (!isCurrent(activity) || !remembers(window.owner)) return;
        CookieManager.getInstance().flush();
        prefs.edit().putString(ROUTE, window.route).putLong(CHECKED, System.currentTimeMillis()).apply();
    }

    static void loginRequired(Activity activity) {
        if (isCurrent(activity)) prefs.edit().remove(ROUTE).remove(CHECKED).apply();
    }

    static boolean loginPage(String url) {
        String host = ScheduleOrigins.schoolHost(url);
        return ScheduleOrigins.isAcademicLogin(url) || "sso.zstu.edu.cn".equals(host)
            || "sso-443.webvpn.zstu.edu.cn".equals(host) || "webvpn.zstu.edu.cn".equals(host);
    }

    static void inspect(Activity activity, WebView view, String url, String route) {
        if (loginPage(url)) {
            loginRequired(activity);
            return;
        }
        for (String feature : new String[]{"menu", "schedule", "enrollment", "curriculum", "grades"}) {
            if (featurePage(url, route, feature)) {
                inspectPage(activity, view, url, feature, outcome -> {});
                return;
            }
        }
    }

    // 固定脚本只检查登录表单和功能标识，不读取成绩、课表、账户或输入值。
    static void inspectPage(Activity activity, WebView view, String url, String feature, Consumer<Integer> result) {
        String selector;
        String title;
        switch (feature) {
            case "menu":
                selector = "#cdNav,#navbar_container,a[href*=logout],a[data-addtab]";
                title = "我的教务|信息查询|学生成绩查询|选课报名|退出登录|注销登录|学生首页";
                break;
            case "schedule":
                selector = "#kbgrid_table_0,#kbgrid_table_1,#kbgrid_table,#xnm,#xqm,select[name=xnm],select[name=xqm]";
                title = "个人课表查询|学生课表查询";
                break;
            case "grades":
                selector = "#tabGrid,#xnm,#xqm,#search_go,#xnm_chosen,#xqm_chosen,#cjcx,#btn_search,.ui-jqgrid";
                title = "成绩查询|学生个人成绩";
                break;
            case "curriculum":
                selector = "#jxzxjh,#tab_kcxx,#zxjhyl";
                title = "教学执行计划|执行计划预览|课程信息";
                break;
            case "enrollment":
                selector = "#contentBox,#nav_tab,#kklx,[id^=tab_kklx_],#kcmc,#searchBox,#yixuanBox";
                title = "自主选课|选课信息";
                break;
            default: result.accept(0); return;
        }
        boolean menu = "menu".equals(feature);
        String headings = menu ? "h1,h2,h3,.navbar-brand,a,button"
            : "h1,h2,h3,h4,.navbar-brand,.panel-title,.page-header,.title,[role=heading]";
        // 手机版折叠导航后不显示“信息查询”。只认成对的可见控件，通知正文不能证明已进入菜单。
        String mobileMenu = menu
            ? "const labels=new Set();for(const e of document.querySelectorAll('button,a,[role=button]')){"
                + "if(!visible(e))continue;for(const v of [e.innerText,e.getAttribute('aria-label'),e.title])"
                + "if(v)labels.add(v.trim())}"
                + "if(labels.has('已阅读'))return 0;"
                + "if(labels.has('退出')&&labels.has('功能菜单'))return 1;"
            : "";
        String script = "(()=>{const visible=e=>e.getClientRects().length&&!e.closest('[hidden],[aria-hidden=true]')"
            + "&&getComputedStyle(e).visibility==='visible';"
            + "const shown=s=>{for(const e of document.querySelectorAll(s))if(visible(e))return true;return false};"
            + "if(shown('input[type=password],input[autocomplete=one-time-code],input[name=captcha]'))return -1;"
            + "if(!document.body||document.readyState==='loading')return 0;"
            + "if(/登录失效|请重新登录|访问提示|权限不足|无权访问|系统异常|错误提示/.test(document.title))return 0;"
            + mobileMenu
            + "const marker=/" + title + "/;"
            + "if(shown('" + selector + "')||(marker.test(document.title)&&document.body.childElementCount>0))return 1;"
            + "for(const e of document.querySelectorAll('" + headings + "'))"
            + "if(visible(e)&&marker.test(e.innerText))return 1;"
            + "return document.body.getElementsByTagName('*').length>10?0:2})()";
        view.evaluateJavascript(script, raw -> {
            if (!isCurrent(activity) || !url.equals(view.getUrl())) return;
            int code = "1".equals(raw) ? 1 : "-1".equals(raw) ? -1 : 0;
            if (BuildConfig.DEBUG && BuildConfig.ENROLLMENT_READ_ONLY && code == 0 && activity instanceof SchoolSessionActivity) {
                String reason = "0".equals(raw) ? "unmatched" : "2".equals(raw) ? "incomplete" : "script-error";
                android.util.Log.i("SchoolProbe", feature + " " + reason);
            }
            if (code == 1) authenticated(activity);
            else if (code == -1) loginRequired(activity);
            result.accept(code);
        });
    }
}
