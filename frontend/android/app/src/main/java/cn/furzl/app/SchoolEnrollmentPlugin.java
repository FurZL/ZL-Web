package cn.furzl.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import androidx.activity.result.ActivityResult;
import androidx.annotation.RequiresApi;
import androidx.core.os.BundleCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONException;
import org.json.JSONObject;

/** 主窗口只能传入待选班次、退出本次会话。正式申请只允许在原生窗口本人确认。 */
@RequiresApi(Build.VERSION_CODES.P)
@CapacitorPlugin(name = "SchoolEnrollment")
public final class SchoolEnrollmentPlugin extends Plugin {
    private String active;
    private ResultReceiver stop;
    private boolean cancelled;

    @PluginMethod
    public void open(PluginCall call) {
        final EnrollmentPlan plan;
        try {
            plan = new EnrollmentPlan(call.getData());
        } catch (JSONException | IllegalArgumentException error) {
            call.reject("请先保存本学期的待选清单，核对课号和教学班。");
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (active != null || !ScheduleOrigins.isEnrollmentCaller(bridge.getWebView().getUrl())) {
                call.reject("请返回小站选课页，关闭上次会话再试。");
                return;
            }
            active = plan.id;
            cancelled = false;
            Intent intent = new Intent(getActivity(), SchoolEnrollmentActivity.class);
            intent.putExtra("owner", call.getString("owner"));
            intent.putExtra("plan", plan.payload);
            intent.putExtra("ready", SchedulePdfTransfer.remote(new ResultReceiver(new Handler(Looper.getMainLooper())) {
                @Override protected void onReceiveResult(int code, Bundle data) {
                    if (code == 1) {
                        if (!plan.id.equals(active) || cancelled) return;
                        if (!ScheduleOrigins.isEnrollmentCaller(bridge.getWebView().getUrl())) {
                            disconnect();
                            return;
                        }
                        try {
                            String raw = data.getString("selection");
                            JSONObject selection = raw == null ? null :
                                EnrollmentPlan.cleanSelection(plan.term, new JSONObject(raw));
                            emitSelection(plan.id, selection);
                        } catch (JSONException invalid) {
                            emitSelection(plan.id, null);
                            disconnect();
                        }
                        return;
                    }
                    ResultReceiver handle = BundleCompat.getParcelable(data, "stop", ResultReceiver.class);
                    if (handle == null) return;
                    if (!plan.id.equals(active) || cancelled) handle.send(0, null);
                    else stop = handle;
                }
            }));
            try {
                startActivityForResult(call, intent, "receive");
            } catch (RuntimeException error) {
                active = null;
                call.reject("无法打开独立选课窗口，请使用学校官网。");
            }
        });
    }

    private void emitSelection(String id, JSONObject selection) {
        JSObject event = new JSObject().put("id", id);
        event.put("selection", selection == null ? JSONObject.NULL : selection);
        notifyListeners("selectionChanged", event, false);
    }

    private void disconnect() {
        cancelled = true;
        if (stop != null) stop.send(0, null);
        stop = null;
    }

    @Override protected void handleOnDestroy() {
        disconnect();
    }

    @PluginMethod
    public void close(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (active != null && active.equals(call.getString("id"))) disconnect();
            call.resolve();
        });
    }

    @ActivityCallback
    private void receive(PluginCall call, ActivityResult result) {
        String id = active;
        active = null;
        stop = null;
        if (call == null) return;
        if (cancelled || id == null || !id.equals(call.getString("id"))
                || !ScheduleOrigins.isEnrollmentCaller(bridge.getWebView().getUrl())) {
            call.reject("本次选课连接已失效，请先核对学校记录。");
            return;
        }
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null) {
            if (Boolean.TRUE.equals(call.getBoolean("syncOnly"))
                    && (data == null || data.hasExtra("syncIssue") || data.hasExtra("reason"))) {
                EnrollmentSyncIssue issue = EnrollmentSyncIssue.fromCode(data == null ? null : data.getStringExtra("syncIssue"));
                call.reject(getContext().getString(issue.message), issue.name());
                return;
            }
            String reason = data == null ? "窗口异常关闭，请先核对学校申请记录。" : data.getStringExtra("reason");
            if (reason == null) call.resolve(new JSObject().put("cancelled", true));
            else call.reject(reason);
            return;
        }
        try {
            JSObject value = new JSObject(data.getStringExtra("response"));
            if (!id.equals(value.opt("id")) || !call.getString("term").equals(value.opt("term"))) {
                throw new JSONException("expired");
            }
            if (!value.isNull("selection")) {
                value.put("selection", EnrollmentPlan.cleanSelection(call.getString("term"), value.getJSONObject("selection")));
            }
            call.resolve(value);
        } catch (JSONException error) {
            if (Boolean.TRUE.equals(call.getBoolean("syncOnly"))) {
                call.reject(getContext().getString(R.string.enroll_sync_data), EnrollmentSyncIssue.SYNC_DATA.name());
            } else call.reject("未收到有效回执，请先核对学校记录。");
        }
    }
}
