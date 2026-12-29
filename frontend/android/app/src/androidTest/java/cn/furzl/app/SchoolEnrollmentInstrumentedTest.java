package cn.furzl.app;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.content.Context;
import android.content.Intent;
import android.os.SystemClock;
import android.view.MotionEvent;
import androidx.test.core.app.ActivityScenario;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

@RunWith(AndroidJUnit4.class)
public class SchoolEnrollmentInstrumentedTest {
    private static JSONObject request() throws Exception {
        return new JSONObject().put("id", "0123456789abcdef0123456789abcdef")
            .put("route", "webvpn").put("term", "2026-2")
            .put("courses", new JSONArray()
                .put(new JSONObject().put("code", "A101").put("group", "02").put("name", "材料化学"))
                .put(new JSONObject().put("code", "A102").put("group", "01").put("name", "化工原理"))
                .put(new JSONObject().put("code", "A103").put("group", "01").put("name", "环境化学")));
    }

    @Test public void validatesAndLocksLogicalClasses() throws Exception {
        JSONObject input = request();
        input.getJSONArray("courses").getJSONObject(0).put("checkOnly", true);
        EnrollmentPlan plan = new EnrollmentPlan(input);
        assertEquals(3, plan.codes.size());
        JSONObject course = plan.courses.get(0);
        assertTrue(plan.locked.contains(EnrollmentPlan.key(course)));
        JSONObject row = new JSONObject().put("code", "A101").put("group", "02")
            .put("id", "private-control-key").put("canApply", true).put("action", "enroll")
            .put("state", "超容量仍可申请").put("identity", "NOT_FOR_WEB");
        plan.record(course, row);
        assertEquals("uncertain", plan.results.get(EnrollmentPlan.key(course)).getString("status"));
        assertFalse(plan.response().contains("NOT_FOR_WEB"));
        assertFalse(plan.response().contains("private-control-key"));
        assertFalse(plan.response().contains("enroll"));
        JSONObject next = plan.courses.get(2);
        plan.markSent(next);
        assertTrue(plan.locked.contains(EnrollmentPlan.key(next)));
        assertEquals("uncertain", plan.results.get(EnrollmentPlan.key(next)).getString("status"));
        plan.record(next, row.put("code", "A103").put("group", "01").put("state", "待筛选"));
        assertEquals("pending", plan.results.get(EnrollmentPlan.key(next)).getString("status"));
        assertTrue(plan.locked.contains(EnrollmentPlan.key(next)));
        assertThrows(org.json.JSONException.class, () -> new EnrollmentPlan(request().put("route", "https://example.invalid")));
        assertThrows(org.json.JSONException.class, () -> new EnrollmentPlan(request().put("term", "2026-4")));
        assertThrows(org.json.JSONException.class, () -> new EnrollmentPlan(request().put("target", new JSONObject())));
        JSONObject empty = request().put("courses", new JSONArray());
        assertThrows(org.json.JSONException.class, () -> new EnrollmentPlan(empty));
        assertThrows(org.json.JSONException.class, () -> new EnrollmentPlan(request().put("syncOnly", true)));
        EnrollmentPlan preview = new EnrollmentPlan(empty.put("syncOnly", true));
        assertTrue(new EnrollmentPlan(new JSONObject(preview.payload)).syncOnly);
        JSONObject selected = new JSONObject().put("group", "(2026-2027-2)-A101-02").put("code", "A101")
            .put("state", "待筛选").put("course", "模拟课程").put("teacher", "模拟教师").put("credits", "2.5")
            .put("time", "周一").put("location", "测试教室").put("capacity", "").put("taken", "")
            .put("action", "enroll").put("id", "PRIVATE");
        JSONObject snapshot = new JSONObject().put("term", "2026-2").put("identity", "missing")
            .put("rows", new JSONArray().put(selected)).put("complete", true).put("firstRound", true);
        preview.selection = EnrollmentPlan.cleanSelection(preview.term, snapshot);
        assertTrue(preview.response().contains("待筛选"));
        assertFalse(preview.response().contains("PRIVATE"));
        assertFalse(preview.response().contains("enroll"));
        assertThrows(org.json.JSONException.class, () -> EnrollmentPlan.cleanSelection("2026-1", snapshot));
        assertThrows(org.json.JSONException.class, () -> EnrollmentPlan.cleanSelection(preview.term,
            new JSONObject(snapshot.toString()).put("identity", "conflict")));
        selected.put("group", "(2026-2027-2)-A102-02");
        assertThrows(org.json.JSONException.class, () -> EnrollmentPlan.cleanSelection(preview.term, snapshot));
        String start = ScheduleOrigins.enrollmentEntry("webvpn");
        assertTrue(EnrollmentPage.replaceInitialDocument(start, "webvpn", false));
        assertFalse(EnrollmentPage.replaceInitialDocument(start, "webvpn", true));
        assertFalse(EnrollmentPage.replaceInitialDocument(start, "campus", false));
        assertFalse(EnrollmentPage.replaceInitialDocument(ScheduleOrigins.entry("webvpn"), "webvpn", false));
        assertEquals(EnrollmentSyncIssue.SYNC_IDENTITY_INVALID, EnrollmentSyncIssue.fromObserver("invalid"));
        assertEquals(EnrollmentSyncIssue.SYNC_IDENTITY_CONFLICT, EnrollmentSyncIssue.fromObserver("conflict"));
        assertEquals(EnrollmentSyncIssue.SYNC_IDENTITY_CHANGED, EnrollmentSyncIssue.fromObserver("account"));
        assertEquals(EnrollmentSyncIssue.SYNC_SCRIPT, EnrollmentSyncIssue.fromObserver("page content"));
        assertEquals(EnrollmentSyncIssue.SYNC_EXPIRED, EnrollmentSyncIssue.fromCode("page content"));
    }

    private static UiAutomation fixture() {
        assumeTrue(BuildConfig.DEBUG && BuildConfig.ENROLLMENT_FIXTURE);
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals(BuildConfig.APPLICATION_ID, context.getPackageName());
        assertTrue(context.getPackageName().endsWith(".enrollmenttest"));
        UiAutomation ui = InstrumentationRegistry.getInstrumentation().getUiAutomation();
        AccessibilityServiceInfo service = ui.getServiceInfo();
        service.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
            | AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS;
        ui.setServiceInfo(service);
        return ui;
    }

    // 需独立测试包、离线小站数据和显式 instrumentation 参数，常规版本不启动主界面。
    @Test public void centerSearchApplyAndWithdrawInApp() throws Exception {
        assumeTrue("true".equals(InstrumentationRegistry.getArguments().getString("plannerFixture")));
        UiAutomation ui = fixture();
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        try (java.io.InputStream ignored = context.getAssets().open("public/planner-fixture.marker");
                ActivityScenario<MainActivity> site = ActivityScenario.launch(MainActivity.class)) {
            openPlannerWindow(site, "进入选课中心");
            find(ui, "小站选课中心");
            clickNative(ui, "主修课程");
            find(ui, "环境化学");
            click(ui, "申请此班");
            click(ui, "取消");
            find(ui, "环境化学 · 可选");
            click(ui, "申请此班");
            click(ui, "确认申请");
            find(ui, "环境化学 · 待筛选");
            click(ui, "我的已选");
            click(ui, "退选此班");
            click(ui, "取消");
            click(ui, "退选此班");
            click(ui, "确认退选");
            find(ui, "退选成功");
            click(ui, "完成");
            awaitPlanner(site, "return document.body.innerText.includes('我的已选 · 9 班');", false);
        }
    }

    @Test public void centerPagingAndFilter() throws Exception {
        assumeTrue("true".equals(InstrumentationRegistry.getArguments().getString("plannerFixture")));
        UiAutomation ui = fixture();
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        try (java.io.InputStream ignored = context.getAssets().open("public/planner-fixture.marker");
                ActivityScenario<MainActivity> site = ActivityScenario.launch(MainActivity.class)) {
            openPlannerWindow(site, "进入选课中心");
            clickNative(ui, "通识选修课");
            find(ui, "已加载 21 门课程");
            click(ui, "后 20 条");
            find(ui, "演示课程21");
            clickNative(ui, "点此查看更多");
            find(ui, "已加载 22 门课程");
            find(ui, "已加载全部 22 门课程");
            click(ui, "筛选本页");
            android.os.Bundle args = new android.os.Bundle();
            args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "ZZZ");
            assertTrue(find(ui, "筛选本页课程、教师或地点").performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args));
            find(ui, "本页没有匹配项");
            click(ui, "清除筛选");
            find(ui, "演示课程22");
            click(ui, "前 20 条");
            find(ui, "1–20 / 22");
            click(ui, "完成");
        }
    }

    @Test public void plannerRoundTrip() throws Exception {
        assumeTrue("true".equals(InstrumentationRegistry.getArguments().getString("plannerFixture")));
        UiAutomation ui = fixture();
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        try (java.io.InputStream ignored = context.getAssets().open("public/planner-fixture.marker");
                ActivityScenario<MainActivity> site = ActivityScenario.launch(MainActivity.class)) {
            openPlannerWindow(site, "连接学校核对");
            find(ui, "隔离演练 · 本页不联网");
            click(ui, "核对待选课程");
            click(ui, "核对清单");
            find(ui, "超容量仍可申请");
            click(ui, "材料化学 · 02 班");
            click(ui, "确认模拟申请此班");
            click(ui, "确认申请");
            find(ui, "不会自动写入正式课表");
            click(ui, "完成并返回");
            // A102 已处于待筛选。只接受 A101 自己所在行的回执。
            awaitPlanner(site, "const rows=[...document.querySelectorAll('li.course-row')]"
                + ".filter(r=>r.innerText.includes('A101 · 02'));"
                + "return rows.length===1 && !rows[0].innerText.includes('A102 · 01')"
                + " && rows[0].innerText.includes('教务 · 已申请 · 待筛选');", false);
        }
    }

    @Test public void liveSchoolChangesReturnToPlanner() throws Exception {
        assumeTrue("true".equals(InstrumentationRegistry.getArguments().getString("plannerFixture")));
        UiAutomation ui = fixture();
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        try (java.io.InputStream ignored = context.getAssets().open("public/planner-fixture.marker");
                ActivityScenario<MainActivity> site = ActivityScenario.launch(MainActivity.class)) {
            openPlannerWindow(site, "核验并同步");
            find(ui, "隔离演练 · 本页不联网");
            find(ui, "已读 10 个教学班（完整）");
            click(ui, "同步已选 · 查看详情");
            find(ui, "其中 10 个待筛选，10 个有时间和地点");
            // 不点击查询或申请。只等合成学校页将 07 班换成 08 班并公布结果。
            find(ui, "其中 0 个待筛选");
            click(ui, "完成并返回");
            awaitPlanner(site, "const d=[...document.querySelectorAll('details')]"
                + ".find(x=>x.querySelector('summary')?.textContent.includes('学校明细'));"
                + "if(!d)return false;const rows=d.querySelectorAll('li');"
                + "return rows.length===1 && ['(2026-2027-2)-A900-08','未选上','模拟教室二','未列入本地预选']"
                + ".every(s=>rows[0].textContent.includes(s)) && !d.textContent.includes('A900-07');", false);
        }
    }

    // Android 15 上 UiAutomation 可能只暴露 WebView 容器。网页只在本包离线夹具内定位。
    @Test public void sharedSessionAcrossFourSchoolEntries() throws Exception {
        assumeTrue("true".equals(InstrumentationRegistry.getArguments().getString("plannerFixture")));
        fixture();
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        try (java.io.InputStream ignored = context.getAssets().open("public/planner-fixture.marker");
                ActivityScenario<MainActivity> site = ActivityScenario.launch(MainActivity.class)) {
            awaitPlanner(site, "return !!window.Capacitor?.nativePromise && document.querySelectorAll('li.course-row').length>0;", false);
            String owner = "00000000-0000-4000-8000-000000000119";
            JSONObject request = new JSONObject().put("owner", owner).put("route", "webvpn");
            assertFalse(session(site, "clear", request).getBoolean("remember"));
            assertTrue(session(site, "setRemember", request.put("remember", true)).getBoolean("remember"));
            JSONObject login = session(site, "connect", request);
            assertTrue(login.getBoolean("reached"));
            assertEquals("webvpn", login.getString("route"));
            assertTrue(login.getLong("checkedAt") > 0);
            for (String feature : new String[]{"schedule", "grades", "curriculum", "enrollment"}) {
                JSONObject probe = session(site, "probe", request.put("feature", feature));
                assertTrue(feature, probe.getBoolean("reached"));
                assertFalse(feature, probe.getBoolean("loginRequired"));
            }
            JSONObject switched = session(site, "status", new JSONObject().put("owner", "another-synthetic-owner"));
            assertFalse(switched.getBoolean("remember"));
            assertTrue(switched.isNull("checkedAt"));
            assertTrue(session(site, "probe", request).getBoolean("loginRequired"));
            // 未开启保持登录时，临时窗口也可连接，关闭后不得复用。
            assertTrue(session(site, "connect", request).getBoolean("reached"));
            assertFalse(session(site, "probe", request).getBoolean("reached"));
            assertTrue(session(site, "setRemember", request.put("remember", true)).getBoolean("remember"));
            assertTrue(session(site, "connect", request).getBoolean("reached"));
            assertFalse(session(site, "setRemember", request.put("remember", false)).getBoolean("remember"));
            assertTrue(session(site, "probe", request).getBoolean("loginRequired"));
            // 校内演练让菜单一直不可见。窗口须留在原地，重新核验后才能复用。
            assertTrue(session(site, "setRemember", request.put("remember", true)).getBoolean("remember"));
            JSONObject campus = session(site, "connect", request.put("route", "campus"));
            assertTrue(campus.getBoolean("reached"));
            assertEquals("campus", campus.getString("route"));
            assertTrue(session(site, "probe", request).getBoolean("reached"));
            assertFalse(session(site, "probe", request.put("route", "webvpn")).getBoolean("reached"));
            assertFalse(session(site, "clear", request).getBoolean("remember"));
        }
    }

    private static JSONObject session(ActivityScenario<MainActivity> site, String method, JSONObject args) throws Exception {
        String key = JSONObject.quote("session_" + java.util.UUID.randomUUID());
        String script = "const key=" + key + ";if(!window[key]){window[key]='pending';"
            + "window.Capacitor.nativePromise('SchoolSession'," + JSONObject.quote(method) + "," + args + ")"
            + ".then(r=>window[key]=r,()=>window[key]='failed')}return window[key];";
        long limit = SystemClock.elapsedRealtime() + 25000;
        boolean delayed = method.equals("connect") && "campus".equals(args.optString("route"));
        while (SystemClock.elapsedRealtime() < limit) {
            java.util.concurrent.CompletableFuture<String> result = new java.util.concurrent.CompletableFuture<>();
            site.onActivity(activity -> activity.getBridge().getWebView()
                .evaluateJavascript("(()=>{" + script + "})()", result::complete));
            String value = result.get(6, java.util.concurrent.TimeUnit.SECONDS);
            if (delayed && "\"pending\"".equals(value)) {
                delayed = false;
                UiAutomation ui = fixture();
                find(ui, "尚未识别到登录后的菜单");
                click(ui, "显示演练菜单");
                click(ui, "重新核验当前页面");
            }
            assertNotEquals("教务登录调用失败 " + method, "\"failed\"", value);
            if (value != null && value.startsWith("{")) return new JSONObject(value);
            SystemClock.sleep(150);
        }
        throw new AssertionError("教务登录调用超时 " + method);
    }

    private static void openPlannerWindow(ActivityScenario<MainActivity> site, String label) throws Exception {
        awaitPlanner(site, "const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==="
            + JSONObject.quote(label) + ");if(!b || b.disabled || !b.getClientRects().length)return false;"
            + "b.scrollIntoView({block:'center',behavior:'instant'});const r=b.getBoundingClientRect();"
            + "const x=r.left+r.width/2,y=r.top+r.height/2;"
            + "return b.contains(document.elementFromPoint(x,y)) && [x/innerWidth,y/innerHeight];", true);
    }

    private static void awaitPlanner(ActivityScenario<MainActivity> site, String probe, boolean tap) throws Exception {
        long limit = SystemClock.elapsedRealtime() + 12000;
        while (SystemClock.elapsedRealtime() < limit) {
            java.util.concurrent.CompletableFuture<String> reply = new java.util.concurrent.CompletableFuture<>();
            site.onActivity(activity -> activity.getBridge().getWebView()
                .evaluateJavascript("(()=>{" + probe + "})()", reply::complete));
            String value = reply.get(2, java.util.concurrent.TimeUnit.SECONDS);
            if (!tap && "true".equals(value)) return;
            if (tap && value != null && value.startsWith("[")) {
                JSONArray point = new JSONArray(value);
                float x = (float) point.getDouble(0), y = (float) point.getDouble(1);
                assertTrue(x > 0 && x < 1 && y > 0 && y < 1);
                site.onActivity(activity -> {
                    android.webkit.WebView view = activity.getBridge().getWebView();
                    long now = SystemClock.uptimeMillis();
                    for (int action : new int[]{MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP}) {
                        MotionEvent event = MotionEvent.obtain(now, SystemClock.uptimeMillis(), action,
                            x * view.getWidth(), y * view.getHeight(), 0);
                        try { view.dispatchTouchEvent(event); } finally { event.recycle(); }
                    }
                });
                return;
            }
            SystemClock.sleep(125);
        }
        fail(tap ? "离线网页未显示可点击的连接按钮" : "返回小站后未在对应班次显示最新学校状态");
    }

    // 不启用此独立调试变体时，连窗口都不能启动。多进程由 UiAutomation 只访问本测试包。
    @Test public void reviewCancelAndApplyOneSyntheticSection() throws Exception {
        UiAutomation ui = fixture();
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        context.startActivity(new Intent(context, SchoolEnrollmentActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra("plan", request().toString()));
        find(ui, "隔离演练 · 本页不联网");
        click(ui, "核对待选课程");
        click(ui, "核对清单");
        find(ui, "超容量仍可申请");
        find(ui, "待筛选");
        click(ui, "材料化学 · 02 班");
        find(ui, "学校可能随机筛选");
        click(ui, "取消");
        click(ui, "核对待选课程");
        click(ui, "环境化学 · 01 班");
        click(ui, "确认模拟申请此班");
        find(ui, "不会自动写入正式课表");
        click(ui, "继续核对");
        find(ui, "环境化学 · 01 班\n已申请 · 待筛选 · 仅核对");
        click(ui, "材料化学 · 02 班");
        click(ui, "确认模拟申请此班");
        click(ui, "确认申请");
        find(ui, "不会自动写入正式课表");
        click(ui, "完成并返回");
    }

    private static AccessibilityNodeInfo find(UiAutomation ui, String text) {
        return find(ui, text, false, false);
    }

    private static AccessibilityNodeInfo find(UiAutomation ui, String text, boolean forClick, boolean nativeOnly) {
        long limit = SystemClock.elapsedRealtime() + 12000;
        while (SystemClock.elapsedRealtime() < limit) {
            for (AccessibilityWindowInfo window : ui.getWindows()) {
                AccessibilityNodeInfo root = window.getRoot();
                if (root == null || !BuildConfig.APPLICATION_ID.contentEquals(String.valueOf(root.getPackageName()))) continue;
                AccessibilityNodeInfo node = search(root, text, forClick, nativeOnly);
                if (node != null) return node;
                break;
            }
            SystemClock.sleep(125);
        }
        throw new AssertionError("未出现演练控件 " + text);
    }

    // Chromium 的虚拟节点并非总会实现文本查找，需遍历 WebView 子树。
    private static AccessibilityNodeInfo search(AccessibilityNodeInfo node, String text, boolean forClick, boolean nativeOnly) {
        if (node == null) return null;
        // UiAutomation 还能找到原网页中的同名链接。必须验证覆盖层实际发送的命令。
        if (nativeOnly && "android.webkit.WebView".contentEquals(node.getClassName())) return null;
        if (node.isEnabled() && (String.valueOf(node.getText()).contains(text)
                || String.valueOf(node.getContentDescription()).contains(text))) {
            // 演练说明可能比异步载入的同名按钮更早出现，不能把说明当作点击目标。
            if (!forClick) return node;
            AccessibilityNodeInfo target = node;
            while (target != null && !target.isClickable()) target = target.getParent();
            if (target != null && target.isEnabled()) return target;
        }
        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo result = search(node.getChild(i), text, forClick, nativeOnly);
            if (result != null) return result;
        }
        return null;
    }

    private static void click(UiAutomation ui, String text) {
        performClick(find(ui, text, true, false), text);
    }

    private static void clickNative(UiAutomation ui, String text) {
        performClick(find(ui, text, true, true), text);
    }

    private static void performClick(AccessibilityNodeInfo node, String text) {
        if (!node.isVisibleToUser()) {
            node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.getId());
            SystemClock.sleep(250);
        }
        assertTrue(text, node.performAction(AccessibilityNodeInfo.ACTION_CLICK));
    }
}
