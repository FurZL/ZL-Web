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
import org.json.JSONException;

@CapacitorPlugin(name = "ScheduleImport")
public class ScheduleImportPlugin extends Plugin {
    private String activeId;

    @PluginMethod
    public void open(PluginCall call) {
        String route = call.getString("route");
        String id = call.getString("id");
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            call.reject("需要 Android 9 或更高版本才能隔离教务登录。", "UNSUPPORTED");
            return;
        }
        if (ScheduleOrigins.entry(route) == null || id == null || !id.matches("[0-9a-f]{32}")) {
            call.reject("导入请求无效");
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (activeId != null || !ScheduleOrigins.isApp(bridge.getWebView().getUrl())) {
                call.reject("请返回小站课表页再试");
                return;
            }
            activeId = id;
            Intent intent = new Intent(getActivity(), ScheduleImportActivity.class);
            intent.putExtra("route", route);
            intent.putExtra("owner", call.getString("owner"));
            SchedulePdfTransfer pdf = ((MainActivity) getActivity()).schedulePdf;
            pdf.clear();
            if (!BuildConfig.ENROLLMENT_READ_ONLY && Boolean.TRUE.equals(call.getBoolean("allowPdf", false))) {
                intent.putExtra(SchedulePdfTransfer.RECEIVER, pdf.begin(id));
            }
            try {
                startActivityForResult(call, intent, "receiveSchedule");
            } catch (RuntimeException unavailable) {
                activeId = null;
                pdf.clear();
                call.reject("无法打开独立教务窗口，请改用文件导入");
            }
        });
    }

    @ActivityCallback
    @RequiresApi(Build.VERSION_CODES.P)
    private void receiveSchedule(PluginCall call, ActivityResult result) {
        String id = activeId;
        activeId = null;
        SchedulePdfTransfer pdf = ((MainActivity) getActivity()).schedulePdf;
        if (call == null) {
            pdf.clear();
            return;
        }
        if (id == null || !id.equals(call.getString("id")) || !ScheduleOrigins.isApp(bridge.getWebView().getUrl())) {
            pdf.clear();
            call.reject("本次导入已过期，请重新开始");
            return;
        }
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null) {
            pdf.clear();
            String reason = data == null ? null : data.getStringExtra("reason");
            if (reason != null) call.reject(reason, "STOPPED");
            else call.resolve(new JSObject().put("cancelled", true));
            return;
        }
        String term = data.getStringExtra("pdfTerm");
        if (term != null && term.matches("20[0-9]{2}–20[0-9]{2} 第[一二三]学期") && pdf.publish(id)) {
            call.resolve(new JSObject().put("id", id).put("pdf", true).put("term", term));
            return;
        }
        pdf.clear();
        if (!data.hasExtra("draft")) {
            call.reject("课表文件已过期，请重新读取");
            return;
        }
        try {
            JSObject value = new JSObject(data.getStringExtra("draft"));
            value.put("id", id);
            call.resolve(value);
        } catch (JSONException malformed) {
            call.reject("课表内容不完整，请重新查询");
        }
    }
}
