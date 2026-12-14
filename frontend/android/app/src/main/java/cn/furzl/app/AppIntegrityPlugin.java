package cn.furzl.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.charset.StandardCharsets;

/**
 * 向前端 Vue 暴露原生 Hybrid PQC 完整性状态与 ML-DSA-65 更新清单验签能力。
 */
@CapacitorPlugin(name = "AppIntegrity")
public class AppIntegrityPlugin extends Plugin {

    @PluginMethod
    public void getStatus(PluginCall call) {
        AppIntegrityGuard.Result r = AppIntegrityGuard.getOrVerify(getContext());
        JSObject ret = new JSObject();
        ret.put("verified", r.verified);
        ret.put("isDebug", r.isDebug);
        ret.put("reason", r.reason);
        ret.put("packageName", r.packageName);
        ret.put("versionCode", r.versionCode);
        ret.put("versionName", r.versionName);
        ret.put("certSha256", r.certSha256);
        ret.put("checkedFiles", r.checkedFiles);
        ret.put("verifyMs", r.verifyMs);
        ret.put("pqcAlgorithm", "ML-DSA-65+SHA3-512");
        call.resolve(ret);
    }

    @PluginMethod
    public void verifyReleaseManifest(PluginCall call) {
        String payload = call.getString("payload", "");
        String signature = call.getString("signature", "");
        if (payload == null || payload.isEmpty() || signature == null || signature.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("valid", false);
            ret.put("algorithm", "ML-DSA-65");
            call.resolve(ret);
            return;
        }
        boolean valid = AppIntegrityGuard.verifyMldsa65(payload.getBytes(StandardCharsets.UTF_8), signature);
        JSObject ret = new JSObject();
        ret.put("valid", valid);
        ret.put("algorithm", "ML-DSA-65");
        call.resolve(ret);
    }
}
