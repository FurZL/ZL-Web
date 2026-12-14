package cn.furzl.app;

import android.app.Activity;
import android.credentials.CreateCredentialException;
import android.credentials.CreateCredentialRequest;
import android.credentials.CreateCredentialResponse;
import android.credentials.CredentialManager;
import android.credentials.CredentialOption;
import android.credentials.GetCredentialException;
import android.credentials.GetCredentialRequest;
import android.credentials.GetCredentialResponse;
import android.os.Build;
import android.os.Bundle;
import android.os.OutcomeReceiver;
import androidx.annotation.NonNull;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Android 14+ / 15+ 原生 Credential Manager 通行密钥（Passkey）桥接插件：
 * - 直接调用系统原生 android.credentials.CredentialManager，不强依赖 Google Play 服务；
 * - 支持系统内置及第三方 Credential Provider（如 Bitwarden / 1Password / 厂商密码本 / Google）；
 * - 旧系统或无提供商的精简模拟器（如普通 MuMu）优雅返回错误码，绝不崩溃。
 */
@CapacitorPlugin(name = "Passkey")
public class PasskeyPlugin extends Plugin {

    private static final String TYPE_PUBLIC_KEY_CREDENTIAL =
        "androidx.credentials.TYPE_PUBLIC_KEY_CREDENTIAL";
    private static final String KEY_REQUEST_JSON =
        "androidx.credentials.BUNDLE_KEY_REQUEST_JSON";
    private static final String KEY_REGISTRATION_RESPONSE_JSON =
        "androidx.credentials.BUNDLE_KEY_REGISTRATION_RESPONSE_JSON";
    private static final String KEY_AUTHENTICATION_RESPONSE_JSON =
        "androidx.credentials.BUNDLE_KEY_AUTHENTICATION_RESPONSE_JSON";

    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject ret = new JSObject();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ret.put("available", false);
            ret.put("reason", "ANDROID_API_BELOW_34");
            call.resolve(ret);
            return;
        }
        CredentialManager cm = getContext().getSystemService(CredentialManager.class);
        ret.put("available", cm != null);
        ret.put("reason", cm != null ? "OK" : "NO_SERVICE");
        call.resolve(ret);
    }

    @PluginMethod
    public void createPasskey(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            call.reject("UNSUPPORTED: Android 14+ required");
            return;
        }
        String optionsJson = call.getString("optionsJson", "");
        if (optionsJson == null || optionsJson.trim().isEmpty()) {
            call.reject("INVALID_OPTIONS");
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("ACTIVITY_UNAVAILABLE");
            return;
        }
        runCreatePasskeyApi34(activity, optionsJson, call);
    }

    @PluginMethod
    public void getPasskey(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            call.reject("UNSUPPORTED: Android 14+ required");
            return;
        }
        String optionsJson = call.getString("optionsJson", "");
        if (optionsJson == null || optionsJson.trim().isEmpty()) {
            call.reject("INVALID_OPTIONS");
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("ACTIVITY_UNAVAILABLE");
            return;
        }
        runGetPasskeyApi34(activity, optionsJson, call);
    }

    @RequiresApi(api = Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
    private void runCreatePasskeyApi34(Activity activity, String optionsJson, PluginCall call) {
        CredentialManager cm = activity.getSystemService(CredentialManager.class);
        if (cm == null) {
            call.reject("UNSUPPORTED: CredentialManager unavailable");
            return;
        }
        Bundle data = new Bundle();
        data.putString(KEY_REQUEST_JSON, optionsJson);
        Bundle candidate = new Bundle();
        candidate.putString(KEY_REQUEST_JSON, optionsJson);

        CreateCredentialRequest req = new CreateCredentialRequest.Builder(
            TYPE_PUBLIC_KEY_CREDENTIAL,
            data,
            candidate
        )
            .setAlwaysSendAppInfoToProvider(true)
            .build();

        cm.createCredential(
            activity,
            req,
            null,
            activity.getMainExecutor(),
            new OutcomeReceiver<CreateCredentialResponse, CreateCredentialException>() {
                @Override
                public void onResult(@NonNull CreateCredentialResponse response) {
                    String json = response.getData().getString(KEY_REGISTRATION_RESPONSE_JSON);
                    if (json == null || json.isEmpty()) {
                        call.reject("EMPTY_CREDENTIAL_RESPONSE");
                        return;
                    }
                    JSObject ret = new JSObject();
                    ret.put("credentialJson", json);
                    call.resolve(ret);
                }

                @Override
                public void onError(@NonNull CreateCredentialException error) {
                    String type = error.getType();
                    if (CreateCredentialException.TYPE_USER_CANCELED.equals(type)) {
                        call.reject("USER_CANCELED");
                    } else if (CreateCredentialException.TYPE_NO_CREATE_OPTIONS.equals(type)) {
                        call.reject("UNSUPPORTED: NO_PROVIDER");
                    } else {
                        call.reject(type + ": " + error.getMessage());
                    }
                }
            }
        );
    }

    @RequiresApi(api = Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
    private void runGetPasskeyApi34(Activity activity, String optionsJson, PluginCall call) {
        CredentialManager cm = activity.getSystemService(CredentialManager.class);
        if (cm == null) {
            call.reject("UNSUPPORTED: CredentialManager unavailable");
            return;
        }
        Bundle data = new Bundle();
        data.putString(KEY_REQUEST_JSON, optionsJson);
        Bundle candidate = new Bundle();
        candidate.putString(KEY_REQUEST_JSON, optionsJson);

        CredentialOption option = new CredentialOption.Builder(
            TYPE_PUBLIC_KEY_CREDENTIAL,
            data,
            candidate
        )
            .setIsSystemProviderRequired(false)
            .build();

        GetCredentialRequest req = new GetCredentialRequest.Builder(new Bundle())
            .addCredentialOption(option)
            .build();

        cm.getCredential(
            activity,
            req,
            null,
            activity.getMainExecutor(),
            new OutcomeReceiver<GetCredentialResponse, GetCredentialException>() {
                @Override
                public void onResult(@NonNull GetCredentialResponse response) {
                    String json = response.getCredential().getData().getString(KEY_AUTHENTICATION_RESPONSE_JSON);
                    if (json == null || json.isEmpty()) {
                        call.reject("EMPTY_CREDENTIAL_RESPONSE");
                        return;
                    }
                    JSObject ret = new JSObject();
                    ret.put("credentialJson", json);
                    call.resolve(ret);
                }

                @Override
                public void onError(@NonNull GetCredentialException error) {
                    String type = error.getType();
                    if (GetCredentialException.TYPE_USER_CANCELED.equals(type)) {
                        call.reject("USER_CANCELED");
                    } else if (GetCredentialException.TYPE_NO_CREDENTIAL.equals(type)) {
                        call.reject("NO_CREDENTIAL");
                    } else {
                        call.reject(type + ": " + error.getMessage());
                    }
                }
            }
        );
    }
}
