package cn.furzl.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * 基于 Android Keystore（优先 StrongBox，自动降级 TEE）硬件级 AES-256-GCM 的安全键值存储插件：
 * - 用于加密保存原生 App 的 refresh_token 等高敏会话凭据，避免明文落入 SharedPreferences XML；
 * - 每条记录使用 Keystore 随机生成的 12 字节 IV 与绑定键名的 AAD（防跨键密文替换）；
 * - 零额外第三方依赖，密钥不出硬件安全模块，支持损坏/密钥重置后的安全自愈。
 */
@CapacitorPlugin(name = "SecureStorage")
public class SecureStoragePlugin extends Plugin {

    private static final String TAG = "ZLFurSecureStorage";
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "cn.furzl.app.secure_storage.aes256.v1";
    private static final String PREFS_NAME = "cn_furzl_secure_vault";
    private static final String CIPHER_TRANSFORMATION = "AES/GCM/NoPadding";
    private static final String PAYLOAD_PREFIX = "ks:v1:";
    private static final int GCM_IV_BYTES = 12;
    private static final int GCM_TAG_BITS = 128;

    private final Object keyLock = new Object();

    @PluginMethod
    public void get(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.trim().isEmpty()) {
            call.reject("INVALID_KEY");
            return;
        }
        try {
            SharedPreferences prefs = getVaultPrefs();
            String entryKey = hashEntryKey(key);
            String stored = prefs.getString(entryKey, null);
            if (stored == null || stored.isEmpty()) {
                JSObject ret = new JSObject();
                ret.put("value", JSObject.NULL);
                call.resolve(ret);
                return;
            }
            String plaintext = decryptPayload(key, stored);
            JSObject ret = new JSObject();
            ret.put("value", plaintext != null ? plaintext : JSObject.NULL);
            call.resolve(ret);
        } catch (Exception e) {
            Log.w(TAG, "Decrypt failed for key, clearing corrupted entry: " + e.getClass().getSimpleName());
            try {
                getVaultPrefs().edit().remove(hashEntryKey(key)).apply();
            } catch (Exception ignored) {
                // ignore cleanup failure
            }
            JSObject ret = new JSObject();
            ret.put("value", JSObject.NULL);
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void set(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || key.trim().isEmpty() || value == null) {
            call.reject("INVALID_ARGS");
            return;
        }
        try {
            String encrypted = encryptPayloadWithRetry(key, value);
            boolean saved = getVaultPrefs().edit().putString(hashEntryKey(key), encrypted).commit();
            if (!saved) {
                call.reject("STORAGE_WRITE_FAILED");
                return;
            }
            call.resolve();
        } catch (Exception e) {
            Log.e(TAG, "SecureStorage set failed", e);
            call.reject("ENCRYPT_FAILED: " + e.getClass().getSimpleName());
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.trim().isEmpty()) {
            call.reject("INVALID_KEY");
            return;
        }
        try {
            getVaultPrefs().edit().remove(hashEntryKey(key)).apply();
            call.resolve();
        } catch (Exception e) {
            call.reject("REMOVE_FAILED: " + e.getClass().getSimpleName());
        }
    }

    private SharedPreferences getVaultPrefs() {
        return getContext().getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private String encryptPayloadWithRetry(String key, String plaintext) throws Exception {
        try {
            return encryptPayload(key, plaintext);
        } catch (Exception firstError) {
            // 若旧 Keystore 密钥因系统安全策略重置失效，重建密钥后再加密一次
            Log.w(TAG, "Retrying encryption after resetting Keystore key: " + firstError.getClass().getSimpleName());
            resetKey();
            return encryptPayload(key, plaintext);
        }
    }

    private String encryptPayload(String key, String plaintext) throws Exception {
        SecretKey secretKey = getOrCreateKey();
        Cipher cipher = Cipher.getInstance(CIPHER_TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, secretKey);
        byte[] iv = cipher.getIV();
        if (iv == null || iv.length != GCM_IV_BYTES) {
            throw new IllegalStateException("Unexpected GCM IV length");
        }
        cipher.updateAAD(buildAad(key));
        byte[] ciphertext = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
        byte[] combined = new byte[iv.length + ciphertext.length];
        System.arraycopy(iv, 0, combined, 0, iv.length);
        System.arraycopy(ciphertext, 0, combined, iv.length, ciphertext.length);
        String encoded = Base64.encodeToString(combined, Base64.URL_SAFE | Base64.NO_WRAP);
        return PAYLOAD_PREFIX + encoded;
    }

    private String decryptPayload(String key, String payload) throws Exception {
        if (!payload.startsWith(PAYLOAD_PREFIX)) {
            throw new IllegalArgumentException("Invalid vault payload prefix");
        }
        byte[] combined = Base64.decode(
            payload.substring(PAYLOAD_PREFIX.length()),
            Base64.URL_SAFE | Base64.NO_WRAP
        );
        if (combined.length <= GCM_IV_BYTES + 16) {
            throw new IllegalArgumentException("Truncated vault payload");
        }
        byte[] iv = new byte[GCM_IV_BYTES];
        byte[] ciphertext = new byte[combined.length - GCM_IV_BYTES];
        System.arraycopy(combined, 0, iv, 0, GCM_IV_BYTES);
        System.arraycopy(combined, GCM_IV_BYTES, ciphertext, 0, ciphertext.length);

        SecretKey secretKey = loadExistingKey();
        if (secretKey == null) {
            return null;
        }
        Cipher cipher = Cipher.getInstance(CIPHER_TRANSFORMATION);
        cipher.init(Cipher.DECRYPT_MODE, secretKey, new GCMParameterSpec(GCM_TAG_BITS, iv));
        cipher.updateAAD(buildAad(key));
        byte[] plaintext = cipher.doFinal(ciphertext);
        return new String(plaintext, StandardCharsets.UTF_8);
    }

    private SecretKey loadExistingKey() throws Exception {
        synchronized (keyLock) {
            KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
            ks.load(null);
            if (!ks.containsAlias(KEY_ALIAS)) {
                return null;
            }
            KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
            return null;
        }
    }

    private SecretKey getOrCreateKey() throws Exception {
        synchronized (keyLock) {
            SecretKey existing = loadExistingKey();
            if (existing != null) {
                return existing;
            }
            boolean hasStrongBox =
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                && getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE);
            if (hasStrongBox) {
                try {
                    SecretKey strongBoxKey = generateKey(true);
                    Log.i(TAG, "Generated AES-256-GCM vault key in StrongBox Keystore");
                    return strongBoxKey;
                } catch (Exception e) {
                    Log.w(TAG, "StrongBox unavailable, falling back to TEE Keystore: " + e.getClass().getSimpleName());
                }
            }
            SecretKey teeKey = generateKey(false);
            Log.i(TAG, "Generated AES-256-GCM vault key in Android Keystore (TEE)");
            return teeKey;
        }
    }

    private SecretKey generateKey(boolean useStrongBox) throws Exception {
        KeyGenerator keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        KeyGenParameterSpec.Builder builder = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true);
        if (useStrongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            builder.setIsStrongBoxBacked(true);
        }
        keyGen.init(builder.build());
        return keyGen.generateKey();
    }

    private void resetKey() {
        synchronized (keyLock) {
            try {
                KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
                ks.load(null);
                if (ks.containsAlias(KEY_ALIAS)) {
                    ks.deleteEntry(KEY_ALIAS);
                }
            } catch (Exception ignored) {
                // ignore delete error
            }
        }
    }

    private static byte[] buildAad(String key) {
        return ("cn.furzl.app:secure_storage:v1:" + key).getBytes(StandardCharsets.UTF_8);
    }

    private static String hashEntryKey(String key) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest(("vault:" + key).getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder(67);
        sb.append("v1_");
        for (byte b : digest) {
            sb.append(Character.forDigit((b >>> 4) & 0xF, 16));
            sb.append(Character.forDigit(b & 0xF, 16));
        }
        return sb.toString();
    }
}
