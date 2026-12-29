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
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URI;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

@RequiresApi(Build.VERSION_CODES.P)
@CapacitorPlugin(name = "SchoolSession")
public final class SchoolSessionPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private boolean opened;

    @PluginMethod public void status(PluginCall call) { manage(call, "status"); }
    @PluginMethod public void setRemember(PluginCall call) { manage(call, "setRemember"); }
    @PluginMethod public void clear(PluginCall call) { manage(call, "clear"); }
    @PluginMethod public void connect(PluginCall call) { open(call, false); }
    @PluginMethod public void probe(PluginCall call) { open(call, true); }

    private boolean trusted() {
        return bridge != null && bridge.getWebView() != null && ScheduleOrigins.isApp(bridge.getWebView().getUrl());
    }

    private boolean controls(boolean probe) {
        if (!trusted()) return false;
        String path = URI.create(bridge.getWebView().getUrl()).getRawPath();
        return "/educlient".equals(path) || (!probe && "/account/settings".equals(path));
    }

    private static JSObject state(Bundle data) {
        JSObject response = new JSObject();
        String route = data.getString("route");
        long checked = data.getLong("checkedAt", 0);
        response.put("remember", data.getBoolean("remember", false));
        response.put("route", route == null ? JSONObject.NULL : route);
        response.put("checkedAt", checked <= 0 ? JSONObject.NULL : checked);
        return response;
    }

    private void manage(PluginCall call, String command) {
        String owner = call.getString("owner");
        if ((!SchoolSession.validOwner(owner) && !("clear".equals(command) && owner == null))
            || ("setRemember".equals(command) && !(call.getData().opt("remember") instanceof Boolean))) {
            call.reject("教务登录设置无效。");
            return;
        }
        main.post(() -> {
            if (!trusted() || ("setRemember".equals(command) && !controls(false))) {
                call.reject("请先返回小站。");
                return;
            }
            boolean[] completed = {false};
            Runnable timeout = () -> {
                completed[0] = true;
                call.reject("学校登录设置未确认，请重试。");
            };
            ResultReceiver reply = new ResultReceiver(main) {
                @Override protected void onReceiveResult(int code, Bundle data) {
                    if (completed[0]) return;
                    completed[0] = true;
                    main.removeCallbacks(timeout);
                    if (code != 1 || data == null || !trusted()) call.reject("未能更新学校登录设置，请重试。");
                    else call.resolve(state(data));
                }
            };
            main.postDelayed(timeout, TimeUnit.SECONDS.toMillis(20));
            try {
                Intent intent = new Intent(getActivity(), SchoolSessionService.class).setAction(command)
                    .putExtra("owner", owner)
                    .putExtra("remember", Boolean.TRUE.equals(call.getBoolean("remember")))
                    .putExtra("reply", SchedulePdfTransfer.remote(reply));
                if (getActivity().startService(intent) == null) throw new IllegalStateException();
            } catch (RuntimeException error) {
                completed[0] = true;
                main.removeCallbacks(timeout);
                call.reject("无法连接独立教务窗口，请回到小站重试。");
            }
        });
    }

    private void open(PluginCall call, boolean probe) {
        String owner = call.getString("owner");
        String route = call.getString("route");
        String feature = probe ? call.getString("feature") : "menu";
        if (!SchoolSession.validOwner(owner) || SchoolSession.featureUrl(route, feature) == null
            || (probe && (!BuildConfig.DEBUG || !(BuildConfig.ENROLLMENT_READ_ONLY || BuildConfig.ENROLLMENT_FIXTURE)
                || "menu".equals(feature)))) {
            call.reject("学校登录请求无效。");
            return;
        }
        main.post(() -> {
            if (!controls(probe) || opened) {
                call.reject("请先关闭上次教务窗口。");
                return;
            }
            Intent intent = new Intent(getActivity(), SchoolSessionActivity.class)
                .putExtra("owner", owner).putExtra("route", route).putExtra("feature", feature);
            opened = true;
            try {
                startActivityForResult(call, intent, "receive");
            } catch (RuntimeException failure) {
                opened = false;
                call.reject("无法打开校方登录窗口。");
            }
        });
    }

    @ActivityCallback private void receive(PluginCall call, ActivityResult result) {
        opened = false;
        if (call == null) return;
        Intent intent = result.getData();
        if (!controls("probe".equals(call.getMethodName())) || result.getResultCode() != Activity.RESULT_OK
            || intent == null || intent.getExtras() == null) {
            call.reject("教务连接已中断，请重试。");
            return;
        }
        JSObject response = state(intent.getExtras());
        response.put("reached", intent.getBooleanExtra("reached", false));
        response.put("loginRequired", intent.getBooleanExtra("loginRequired", false));
        call.resolve(response);
    }
}
