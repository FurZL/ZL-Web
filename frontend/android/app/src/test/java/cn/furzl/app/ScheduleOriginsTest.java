package cn.furzl.app;

import static org.junit.Assert.*;
import org.junit.Test;

public class ScheduleOriginsTest {
    private static final String PERSONAL = "/jwglxt/kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=QA";

    @Test public void onlyTheTwoFixedRoutesCanOpen() {
        assertTrue(ScheduleOrigins.canRead(ScheduleOrigins.entry("webvpn")));
        assertTrue(ScheduleOrigins.canRead(ScheduleOrigins.entry("campus")));
        assertNull(ScheduleOrigins.entry(null));
        assertNull(ScheduleOrigins.entry("https://example.invalid"));
        assertTrue(ScheduleOrigins.isApp("https://app.furzl.cn/schedule"));
        assertFalse(ScheduleOrigins.isApp("https://app.furzl.cn.invalid/schedule"));
    }

    @Test public void singleSignOnStaysOnTheVerifiedAcademicOrigin() {
        String login = "/jwglxt/xtgl/login_slogin.html";
        for (String route : new String[] {"campus", "webvpn"}) {
            String origin = "campus".equals(route) ? "https://jwglxt.zstu.edu.cn" : "https://jwglxt-443.webvpn.zstu.edu.cn";
            String sso = origin + "/sso/jasiglogin";
            assertEquals(sso, ScheduleOrigins.singleSignOn(ScheduleOrigins.entry(route)));
            assertTrue(ScheduleOrigins.isAcademicLogin(origin + login + "?lang=zh_CN"));
            assertEquals(sso, ScheduleOrigins.singleSignOn(origin + login + "?next=https://example.invalid/#ignored"));
            assertFalse(ScheduleOrigins.canRead(sso));
            assertNull(ScheduleOrigins.singleSignOn(sso));
            assertNull(ScheduleOrigins.singleSignOn(origin + PERSONAL));
            assertNull(ScheduleOrigins.singleSignOn(origin + "/other#" + login));
        }
        for (String origin : new String[] {"https://sso.zstu.edu.cn", "https://webvpn.zstu.edu.cn",
            "https://jwglxt.zstu.edu.cn:7443", "https://jwglxt.zstu.edu.cn.invalid", "http://jwglxt.zstu.edu.cn"}) {
            assertFalse(ScheduleOrigins.isAcademicLogin(origin + login));
            assertNull(ScheduleOrigins.singleSignOn(origin + login));
        }
        assertNull(ScheduleOrigins.singleSignOn(null));
    }

    @Test public void requiresExactHttpsAuthority() {
        String host = "jwglxt.zstu.edu.cn";
        assertEquals(host, ScheduleOrigins.schoolHost("https://" + host + ":443" + PERSONAL));
        for (String url : new String[] {
            null, "", "http://" + host, "https://" + host + ":8443", "https://" + host + ".invalid",
            "https://some." + host, "https://a@" + host, "https://" + host + "@example.invalid",
            "https://" + host + "\\@example.invalid", "file:///sdcard/data", "about:blank",
            "javascript:void(0)", "intent://example.invalid", "https://app.furzl.cn/schedule",
        }) assertNull(url, ScheduleOrigins.schoolHost(url));
    }

    @Test public void pdfNavigationMustBePersonalAndOnTheCurrentOrigin() {
        String origin = "https://jwglxt-443.webvpn.zstu.edu.cn";
        String export = "/jwglxt/kbcx/xskbcx_exportPdf.html?xnm=2026";
        assertTrue(ScheduleOrigins.isPdfNavigation(origin + PERSONAL, origin + export));
        assertTrue(ScheduleOrigins.isPdfNavigation(origin + PERSONAL, origin + "/jwglxt/kbcx/xsgrkb_file.pdf"));
        assertFalse(ScheduleOrigins.isPdfNavigation(origin + PERSONAL, "https://jwglxt.zstu.edu.cn" + export));
        assertFalse(ScheduleOrigins.isPdfNavigation(origin + "/login", origin + export));
        for (String path : new String[] {PERSONAL, PERSONAL + "&redirect=" + export,
            "/jwglxt/kbcx/bjkbcx_exportPdf.html", "/jwglxt/kbcx/xskbcx_export/../other.pdf", export + "#other"}) {
            assertFalse(ScheduleOrigins.isPdfNavigation(origin + PERSONAL, origin + path));
        }
    }

    @Test public void neverReadLoginOrUnrelatedPages() {
        for (String host : new String[] { "sso-443.webvpn.zstu.edu.cn", "sso.zstu.edu.cn", "webvpn.zstu.edu.cn" }) {
            assertNotNull(ScheduleOrigins.schoolHost("https://" + host + "/login"));
            assertFalse(ScheduleOrigins.canRead("https://" + host + PERSONAL));
        }
        for (String site : new String[] { "https://jwglxt-443.webvpn.zstu.edu.cn", "https://jwglxt.zstu.edu.cn" }) {
            assertTrue(ScheduleOrigins.canRead(site + PERSONAL));
            assertFalse(ScheduleOrigins.canRead(site + "/jwglxt/xtgl/login_slogin.html"));
            assertFalse(ScheduleOrigins.canRead(site + "/jwglxt/kbcx/bjkbcx_list.html"));
            assertFalse(ScheduleOrigins.canRead(site + "/jwglxt/kbcx/../cjcx/grades.html"));
            assertFalse(ScheduleOrigins.canRead(site + "/other?" + PERSONAL));
        }
    }
}
