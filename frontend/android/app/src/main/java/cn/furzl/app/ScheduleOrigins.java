package cn.furzl.app;

import java.net.URI;
import java.net.URISyntaxException;

/** 校方顶层导航和允许读取的页面是两个不同的范围。 */
final class ScheduleOrigins {
    private static final String CAMPUS = "jwglxt.zstu.edu.cn";
    private static final String VPN = "jwglxt-443.webvpn.zstu.edu.cn";
    private static final String MENU = "/jwglxt/xtgl/index_initMenu.html";
    private static final String LOGIN = "/jwglxt/xtgl/login_slogin.html";
    private static final String ENROLL = "/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html";

    static String entry(String route) {
        if ("webvpn".equals(route)) return "https://" + VPN + MENU;
        if ("campus".equals(route)) return "https://" + CAMPUS + MENU;
        return null;
    }

    private static URI https(String url) {
        if (url == null) return null;
        try {
            URI uri = new URI(url);
            String host = uri.getHost();
            if (host == null || !"https".equals(uri.getScheme()) || uri.getRawUserInfo() != null) return null;
            String authority = uri.getRawAuthority();
            return (host.equals(authority) || (host + ":443").equals(authority)) ? uri : null;
        } catch (URISyntaxException malformed) {
            return null;
        }
    }

    static boolean isApp(String url) {
        URI uri = https(url);
        return uri != null && "app.furzl.cn".equals(uri.getHost());
    }

    static String schoolHost(String url) {
        URI uri = https(url);
        if (uri == null) return null;
        String host = uri.getHost();
        switch (host) {
            case VPN:
            case CAMPUS:
            case "webvpn.zstu.edu.cn":
            case "sso-443.webvpn.zstu.edu.cn":
            case "sso.zstu.edu.cn":
                return host;
            default:
                return null;
        }
    }

    private static String academicPath(String url) {
        String host = schoolHost(url);
        return CAMPUS.equals(host) || VPN.equals(host) ? URI.create(url).getRawPath() : null;
    }

    static boolean isAcademicLogin(String url) {
        return LOGIN.equals(academicPath(url));
    }

    static boolean isEnrollmentCaller(String url) {
        if (!isApp(url)) return false;
        String path = URI.create(url).getRawPath();
        return "/educlient".equals(path) || "/schedule".equals(path);
    }

    static String enrollmentEntry(String route) {
        String school = entry(route);
        if (school == null) return null;
        return "https://" + schoolHost(school) + ENROLL + "?gnmkdm=N253512&layout=default";
    }

    static boolean isSchoolMenu(String url) {
        return MENU.equals(academicPath(url));
    }

    static boolean isEnrollmentPage(String url, String route) {
        return ENROLL.equals(academicPath(url)) && schoolHost(url).equals(schoolHost(entry(route)));
    }

    static String singleSignOn(String url) {
        String path = academicPath(url);
        if (!MENU.equals(path) && !LOGIN.equals(path)) return null;
        // 只使用已经校验的教务来源，绝不转发原网页的查询参数或片段。
        return "https://" + URI.create(url).getRawAuthority() + "/sso/jasiglogin";
    }

    static boolean canRead(String url) {
        String path = academicPath(url);
        if (path == null) return false;
        // 教务首页可承载同源的个人课表 iframe，读取脚本还会再次校验所在文档。
        return MENU.equals(path) || path.matches("(?i)/jwglxt/kbcx/(xskbcx|xsgrkb)_[a-z0-9_]+\\.html");
    }

    // 只有本次导出按钮发起的同源个人 PDF 导航可以交回原页面。普通查询仍正常导航。
    static boolean isPdfNavigation(String page, String target) {
        String path = academicPath(target);
        if (path == null || !canRead(page) || !schoolHost(page).equals(schoolHost(target))
            || URI.create(target).getRawFragment() != null) return false;
        return path.matches("(?i)/jwglxt/kbcx/(xskbcx|xsgrkb)_[a-z0-9_]*"
            + "(\\.pdf|(pdf|export|download|print|dykb|dyxs|dckb)[a-z0-9_]*\\.html)");
    }

    private ScheduleOrigins() {}
}
