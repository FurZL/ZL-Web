package cn.furzl.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import androidx.activity.result.ActivityResult;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URI;
import java.util.UUID;

/** 只接收固定的功能名，成绩仅在校方窗口查看。 */
@CapacitorPlugin(name = "SchoolAcademic")
public final class SchoolAcademicPlugin extends Plugin {
    private String request;

    private boolean academicPage() {
        String url = bridge.getWebView().getUrl();
        return ScheduleOrigins.isApp(url) && "/educlient".equals(URI.create(url).getRawPath());
    }

    @PluginMethod
    public void open(PluginCall call) {
        String route = call.getString("route");
        String type = call.getString("type");
        String owner = call.getString("owner");
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P || BuildConfig.ENROLLMENT_READ_ONLY
            || BuildConfig.ENROLLMENT_FIXTURE || !SchoolSession.validOwner(owner)
            || ScheduleOrigins.entry(route) == null || !("grades".equals(type) || "curriculum".equals(type))) {
            call.reject("请在 Android 9 及以上的正式版小站中打开学校教务。");
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (request != null || !academicPage()) {
                call.reject("请返回小站教务页后重试。");
                return;
            }
            request = UUID.randomUUID().toString().replace("-", "");
            Intent intent = new Intent(getActivity(), ScheduleImportActivity.class)
                .putExtra("owner", owner).putExtra("route", route).putExtra("feature", type);
            SchedulePdfTransfer pdf = ((MainActivity) getActivity()).schedulePdf;
            if ("curriculum".equals(type)) intent.putExtra(SchedulePdfTransfer.RECEIVER, pdf.begin(request));
            try {
                startActivityForResult(call, intent, "receive");
            } catch (RuntimeException unavailable) {
                request = null;
                if ("curriculum".equals(type)) pdf.clear();
                call.reject("无法打开学校教务窗口，请稍后重试。");
            }
        });
    }

    @ActivityCallback
    @RequiresApi(Build.VERSION_CODES.P)
    private void receive(PluginCall call, ActivityResult result) {
        String id = request;
        request = null;
        SchedulePdfTransfer pdf = ((MainActivity) getActivity()).schedulePdf;
        if (call == null) {
            pdf.clear();
            return;
        }
        boolean plan = "curriculum".equals(call.getString("type"));
        if (id == null || !academicPage()) {
            if (plan) pdf.clear();
            call.reject("本次教务操作已过期，请返回教务页。");
            return;
        }
        Intent data = result.getData();
        if (result.getResultCode() == Activity.RESULT_OK && data != null && plan
            && data.getBooleanExtra("curriculumPdf", false) && pdf.publish(id)) {
            call.resolve(new JSObject().put("id", id).put("pdf", true));
            return;
        }
        if (plan) pdf.clear();
        String reason = data == null ? null : data.getStringExtra("reason");
        if (reason != null) call.reject(reason, "STOPPED");
        else if (result.getResultCode() == Activity.RESULT_OK) call.reject("执行计划已过期，请重新读取。");
        else call.resolve(new JSObject().put("cancelled", true));
    }
}
