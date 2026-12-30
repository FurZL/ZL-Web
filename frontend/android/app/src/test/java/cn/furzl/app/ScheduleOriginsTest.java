package cn.furzl.app;

import static org.junit.Assert.*;
import org.junit.Test;

public class ScheduleOriginsTest {
    @Test public void menuOnlyPassesKnownReadOnlyPagesAndNumericModuleCodes() {
        String path = "kbcx/xsgrkb_cxXsgrkbIndex.html";
        String expected = "https://jwglxt-443.webvpn.zstu.edu.cn/jwglxt/" + path + "?gnmkdm=N8001&layout=default";
        assertEquals(expected, SchoolMenu.resolve("webvpn", "schedule", path + "|N8001"));
        assertTrue(SchoolSession.featurePage(expected, "webvpn", "schedule"));
        assertFalse(SchoolSession.featurePage(expected, "campus", "schedule"));
        assertNull(SchoolMenu.resolve("webvpn", "grades", path + "|N8001"));
        for (String invalid : new String[]{"pending", "ambiguous", "https://example.com/" + path + "|N8001",
                "kbcx/../" + path + "|N8001", path + "|N8001&doType=query", path + "|N1|N2",
                "kbcx/xsgrkb_export.html|N8001", "xsxk/selection.html|N8001"}) {
            assertNull(SchoolMenu.resolve("webvpn", "schedule", invalid));
        }
        assertNull(SchoolMenu.resolve("webvpn", "enrollment", "xsxk/submit.html|N8001"));
    }

    @Test public void sessionOnlyRecognizesTheRequestedFunctionOnTheChosenRoute() {
        for (String kind : new String[]{"menu", "schedule", "grades", "curriculum", "enrollment"}) {
            String vpn = SchoolSession.featureUrl("webvpn", kind);
            String campus = SchoolSession.featureUrl("campus", kind);
            assertTrue(SchoolSession.featurePage(vpn, "webvpn", kind));
            assertTrue(SchoolSession.featurePage(campus, "campus", kind));
            assertFalse(SchoolSession.featurePage(vpn, "campus", kind));
            assertFalse(SchoolSession.featurePage(vpn.replace(".html", ".html/extra"), "webvpn", kind));
            assertFalse(SchoolSession.featurePage(vpn.replace("https:", "http:"), "webvpn", kind));
            assertFalse(SchoolSession.featurePage(null, "webvpn", kind));
            assertFalse(SchoolSession.featurePage(vpn, "webvpn", kind.equals("menu") ? "enrollment" : "menu"));
            assertFalse(SchoolSession.loginPage(vpn));
        }
        assertNull(SchoolSession.featureUrl("https://example.invalid", "schedule"));
        assertNull(SchoolSession.featureUrl("campus", "https://example.invalid"));
        assertTrue(SchoolSession.loginPage("https://sso.zstu.edu.cn/login"));
        assertFalse(SchoolSession.loginPage("https://sso.zstu.edu.cn.invalid/login"));
        assertTrue(SchoolSession.validOwner("00000000-0000-4000-8000-000000000119"));
        assertFalse(SchoolSession.validOwner(null));
        assertFalse(SchoolSession.validOwner(""));
        assertFalse(SchoolSession.validOwner("owner/other"));
    }

    @Test public void enrollmentRequiresTheRightAppRouteAndExactSchoolDocument() {
        assertTrue(ScheduleOrigins.isEnrollmentCaller("https://app.furzl.cn/educlient?plan=1"));
        assertTrue(ScheduleOrigins.isEnrollmentCaller("https://app.furzl.cn/schedule"));
        for (String wrong : new String[] { "/about", "/schedule/", "/schedule/../educlient", "/%65duclient" }) {
            assertFalse(ScheduleOrigins.isEnrollmentCaller("https://app.furzl.cn" + wrong));
        }
        assertFalse(ScheduleOrigins.isEnrollmentCaller("https://app.furzl.cn.invalid/schedule"));
        String campus = ScheduleOrigins.enrollmentEntry("campus");
        String vpn = ScheduleOrigins.enrollmentEntry("webvpn");
        assertTrue(ScheduleOrigins.isEnrollmentPage(campus, "campus"));
        assertTrue(ScheduleOrigins.isEnrollmentPage(vpn, "webvpn"));
        assertFalse(ScheduleOrigins.isEnrollmentPage(vpn, "campus"));
        assertFalse(ScheduleOrigins.canRead(campus));
        assertFalse(ScheduleOrigins.isEnrollmentPage(ScheduleOrigins.entry("campus"), "campus"));
        assertFalse(ScheduleOrigins.isEnrollmentPage(campus.replace("xsxk/", "xsxk/../xsxk/"), "campus"));
        assertFalse(ScheduleOrigins.isEnrollmentPage(campus.replace(".html?", ".html/test?"), "campus"));
        assertNull(ScheduleOrigins.enrollmentEntry("https://example.invalid"));
    }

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
