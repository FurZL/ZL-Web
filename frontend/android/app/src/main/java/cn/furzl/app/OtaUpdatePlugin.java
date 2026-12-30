package cn.furzl.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 向前端 Vue 暴露 Hybrid PQC（ML-DSA-65 + SHA3-512）Web 资源包热更新能力。
 */
@CapacitorPlugin(name = "OtaUpdate")
public class OtaUpdatePlugin extends Plugin {

    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void getStatus(PluginCall call) {
        OtaUpdateManager.StatusSnapshot s = OtaUpdateManager.getInstance(getContext()).getStatus();
        JSObject ret = new JSObject();
        ret.put("activeWebVersion", s.activeVersion);
        ret.put("activeWebVersionCode", s.activeCode);
        ret.put("stagedWebVersion", s.stagedVersion);
        ret.put("stagedWebVersionCode", s.stagedCode);
        ret.put("nativeVersionCode", s.nativeVersionCode);
        ret.put("nativeVersionName", s.nativeVersionName);
        ret.put("pendingConfirmation", s.pendingConfirmation);
        ret.put("rolledBackFrom", s.rolledBackFrom);
        call.resolve(ret);
    }

    @PluginMethod
    public void confirmReady(PluginCall call) {
        OtaUpdateManager.getInstance(getContext()).confirmReady();
        JSObject ret = new JSObject();
        ret.put("confirmed", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void downloadAndStage(PluginCall call) {
        String payload = call.getString("payload", "");
        String signature = call.getString("signature", "");
        ioExecutor.execute(() -> {
            OtaUpdateManager.StageResult res = OtaUpdateManager.getInstance(getContext())
                .downloadAndStage(payload, signature);
            JSObject ret = new JSObject();
            ret.put("status", res.status);
            ret.put("webVersion", res.webVersion);
            ret.put("webVersionCode", res.webVersionCode);
            ret.put("sizeBytes", res.sizeBytes);
            ret.put("reason", res.reason);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void applyNow(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            Runnable startWatchdog = null;
            if (getActivity() instanceof MainActivity) {
                startWatchdog = ((MainActivity) getActivity())::startOtaWatchdog;
            }
            boolean applied = OtaUpdateManager.getInstance(getContext())
                .applyStagedNow(getBridge(), startWatchdog);
            JSObject ret = new JSObject();
            ret.put("applied", applied);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void resetToBuiltin(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            OtaUpdateManager.getInstance(getContext()).resetToBuiltin(getBridge());
            JSObject ret = new JSObject();
            ret.put("reset", true);
            call.resolve(ret);
        });
    }
}
