package cn.furzl.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.AssetManager;
import android.net.Uri;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import com.getcapacitor.Bridge;

import org.bouncycastle.crypto.digests.SHA3Digest;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * 啫喱小站 Hybrid PQC（ML-DSA-65 + SHA3-512）Web 热更新原生管理器：
 * 1. 下载前与解压后双阶段强制验证 NIST FIPS 204 ML-DSA-65 离线签名与 SHA3-512 摘要；
 * 2. 严格白名单域名（禁止跳转）、防 Zip Slip 路径穿越、防解压炸弹（单包 <= 12MB，解压 <= 25MB / 300 文件）；
 * 3. 结合启动前崩溃计数 + 8 秒首屏挂载看门狗，新包异常时自动回滚至上一稳定包或 APK 内置资源，绝不变砖；
 * 4. 安装新版 APK（versionCode 变更）自动废弃旧 OTA，内置 /fonts/* 兜底免重复打包字库。
 */
@SuppressLint("ApplySharedPref")
public final class OtaUpdateManager {

    private static final String TAG = "ZLFurOta";
    private static final String PREFS_NAME = "zl_fur_ota_state_v1";
    private static final String OTA_ROOT_DIR = "ota_bundles";
    private static final String INTEGRITY_JSON = "ota-integrity.json";
    private static final String INTEGRITY_SIG = "ota-integrity.pqc.sig";

    private static final String KEY_NATIVE_CODE = "native_version_code";
    private static final String KEY_ACTIVE_CODE = "active_code";
    private static final String KEY_ACTIVE_VER = "active_version";
    private static final String KEY_PREV_CODE = "prev_good_code";
    private static final String KEY_PREV_VER = "prev_good_version";
    private static final String KEY_STAGED_CODE = "staged_code";
    private static final String KEY_STAGED_VER = "staged_version";
    private static final String KEY_PENDING_CODE = "pending_code";
    private static final String KEY_PENDING_ATTEMPTS = "pending_boot_attempts";
    private static final String KEY_BLOCKED_CODES = "blocked_codes";

    private static final int MAX_ZIP_BYTES = 12 * 1024 * 1024;
    private static final long MAX_EXTRACTED_BYTES = 25L * 1024L * 1024L;
    private static final int MAX_EXTRACTED_FILES = 300;
    private static final int CONNECT_TIMEOUT_MS = 10_000;
    private static final int READ_TIMEOUT_MS = 25_000;

    static final Set<String> ALLOWED_OTA_HOSTS = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList("www.furzl.cn", "furzl.cn", "cos.ap-zl.furzl.cn"))
    );

    private static volatile OtaUpdateManager instance;
    private final Context appContext;
    private final Object lock = new Object();
    private volatile BootDecision lastBootDecision;
    private volatile Runnable watchdogCanceller;

    public static final class BootDecision {
        public final int activeCode;
        public final String activeVersion;
        public final String activeDirPath;
        public final boolean needsWatchdog;
        public final int rolledBackFrom;

        BootDecision(int activeCode, String activeVersion, String activeDirPath, boolean needsWatchdog, int rolledBackFrom) {
            this.activeCode = activeCode;
            this.activeVersion = activeVersion;
            this.activeDirPath = activeDirPath;
            this.needsWatchdog = needsWatchdog;
            this.rolledBackFrom = rolledBackFrom;
        }
    }

    public static final class StatusSnapshot {
        public final int activeCode;
        public final String activeVersion;
        public final int stagedCode;
        public final String stagedVersion;
        public final long nativeVersionCode;
        public final String nativeVersionName;
        public final boolean pendingConfirmation;
        public final int rolledBackFrom;

        StatusSnapshot(
            int activeCode,
            String activeVersion,
            int stagedCode,
            String stagedVersion,
            long nativeVersionCode,
            String nativeVersionName,
            boolean pendingConfirmation,
            int rolledBackFrom
        ) {
            this.activeCode = activeCode;
            this.activeVersion = activeVersion;
            this.stagedCode = stagedCode;
            this.stagedVersion = stagedVersion;
            this.nativeVersionCode = nativeVersionCode;
            this.nativeVersionName = nativeVersionName;
            this.pendingConfirmation = pendingConfirmation;
            this.rolledBackFrom = rolledBackFrom;
        }
    }

    public static final class StageResult {
        public final String status;
        public final String webVersion;
        public final int webVersionCode;
        public final long sizeBytes;
        public final String reason;

        StageResult(String status, String webVersion, int webVersionCode, long sizeBytes, String reason) {
            this.status = status;
            this.webVersion = webVersion;
            this.webVersionCode = webVersionCode;
            this.sizeBytes = sizeBytes;
            this.reason = reason;
        }
    }

    private OtaUpdateManager(Context context) {
        this.appContext = context.getApplicationContext();
    }

    public static OtaUpdateManager getInstance(Context context) {
        if (instance == null) {
            synchronized (OtaUpdateManager.class) {
                if (instance == null) {
                    instance = new OtaUpdateManager(context);
                }
            }
        }
        return instance;
    }

    public void setWatchdogCanceller(Runnable canceller) {
        this.watchdogCanceller = canceller;
    }

    private void cancelWatchdog() {
        Runnable r = this.watchdogCanceller;
        if (r != null) {
            this.watchdogCanceller = null;
            r.run();
        }
    }

    /**
     * 在 MainActivity.onCreate 的 super.onCreate() 之前执行：
     * 处理 APK 升级清理、待激活包切换、上次启动失败回滚、ML-DSA-65 + SHA3-512 复核并写入 Capacitor serverBasePath。
     */
    public BootDecision prepareAtStartup(AppIntegrityGuard.Result integrity) {
        synchronized (lock) {
            SharedPreferences prefs = prefs();
            long currentNative = integrity.versionCode;
            long recordedNative = prefs.getLong(KEY_NATIVE_CODE, -1L);
            int rolledBackFrom = 0;

            // 1. 覆盖安装了新版（或不同版）APK -> 清空旧版 OTA，直接使用新 APK 内置 Web 资源
            if (recordedNative != currentNative) {
                Log.i(TAG, "Native versionCode changed (" + recordedNative + " -> " + currentNative + "), resetting OTA bundles");
                clearAllOtaStateLocked(currentNative);
                writeCapacitorServerPath("");
                BootDecision dec = new BootDecision(0, "", "", false, 0);
                lastBootDecision = dec;
                return dec;
            }

            // 2. 非 Debug 且 APK 自身完整性未通过 -> 禁止加载任何 OTA
            if (!integrity.isDebug && !integrity.verified) {
                writeCapacitorServerPath("");
                BootDecision dec = new BootDecision(0, "", "", false, 0);
                lastBootDecision = dec;
                return dec;
            }

            int activeCode = prefs.getInt(KEY_ACTIVE_CODE, 0);
            String activeVer = prefs.getString(KEY_ACTIVE_VER, "");
            int prevCode = prefs.getInt(KEY_PREV_CODE, 0);
            String prevVer = prefs.getString(KEY_PREV_VER, "");
            int stagedCode = prefs.getInt(KEY_STAGED_CODE, 0);
            String stagedVer = prefs.getString(KEY_STAGED_VER, "");
            int pendingCode = prefs.getInt(KEY_PENDING_CODE, 0);
            int pendingAttempts = prefs.getInt(KEY_PENDING_ATTEMPTS, 0);

            // 3. 若有已暂存的新包（且未拉黑）-> 提升为本次启动的待确认激活包
            if (stagedCode > 0 && stagedCode != activeCode && !isBlocked(prefs, stagedCode)) {
                File stagedDir = bundleDir(stagedCode);
                if (verifyOtaBundleDir(stagedDir, stagedCode, currentNative, integrity.isDebug)) {
                    if (activeCode > 0 && pendingCode != activeCode) {
                        prevCode = activeCode;
                        prevVer = activeVer;
                    }
                    activeCode = stagedCode;
                    activeVer = stagedVer;
                    pendingCode = stagedCode;
                    pendingAttempts = 0;
                    stagedCode = 0;
                    stagedVer = "";
                    prefs.edit()
                        .putInt(KEY_ACTIVE_CODE, activeCode)
                        .putString(KEY_ACTIVE_VER, activeVer)
                        .putInt(KEY_PREV_CODE, prevCode)
                        .putString(KEY_PREV_VER, prevVer)
                        .putInt(KEY_PENDING_CODE, pendingCode)
                        .putInt(KEY_PENDING_ATTEMPTS, 0)
                        .putInt(KEY_STAGED_CODE, 0)
                        .putString(KEY_STAGED_VER, "")
                        .commit();
                    Log.i(TAG, "Promoted staged OTA v" + activeVer + " (code=" + activeCode + ")");
                } else {
                    Log.w(TAG, "Staged OTA code=" + stagedCode + " failed verification; discarding");
                    deleteRecursive(stagedDir);
                    prefs.edit().putInt(KEY_STAGED_CODE, 0).putString(KEY_STAGED_VER, "").commit();
                }
            }

            // 4. 上次启动未调用 confirmReady()（崩溃/白屏）-> 自动回滚并拉黑坏版本
            if (activeCode > 0 && activeCode == pendingCode && pendingAttempts >= 1) {
                Log.e(TAG, "OTA code=" + activeCode + " failed to confirm on previous boot; rolling back");
                rolledBackFrom = activeCode;
                addBlocked(prefs, activeCode);
                deleteRecursive(bundleDir(activeCode));

                if (prevCode > 0 && prevCode != activeCode && !isBlocked(prefs, prevCode)
                    && verifyOtaBundleDir(bundleDir(prevCode), prevCode, currentNative, integrity.isDebug)) {
                    activeCode = prevCode;
                    activeVer = prevVer;
                } else {
                    activeCode = 0;
                    activeVer = "";
                    prevCode = 0;
                    prevVer = "";
                }
                pendingCode = 0;
                pendingAttempts = 0;
                prefs.edit()
                    .putInt(KEY_ACTIVE_CODE, activeCode)
                    .putString(KEY_ACTIVE_VER, activeVer)
                    .putInt(KEY_PREV_CODE, prevCode)
                    .putString(KEY_PREV_VER, prevVer)
                    .putInt(KEY_PENDING_CODE, 0)
                    .putInt(KEY_PENDING_ATTEMPTS, 0)
                    .commit();
            }

            // 5. 激活目录全量 ML-DSA-65 + SHA3-512 启动前复核
            if (activeCode > 0) {
                File dir = bundleDir(activeCode);
                if (!verifyOtaBundleDir(dir, activeCode, currentNative, integrity.isDebug)) {
                    Log.e(TAG, "Active OTA code=" + activeCode + " failed integrity check; falling back to built-in APK");
                    if (rolledBackFrom == 0) rolledBackFrom = activeCode;
                    addBlocked(prefs, activeCode);
                    deleteRecursive(dir);
                    activeCode = 0;
                    activeVer = "";
                    pendingCode = 0;
                    prefs.edit()
                        .putInt(KEY_ACTIVE_CODE, 0)
                        .putString(KEY_ACTIVE_VER, "")
                        .putInt(KEY_PENDING_CODE, 0)
                        .putInt(KEY_PENDING_ATTEMPTS, 0)
                        .commit();
                }
            }

            boolean needsWatchdog = false;
            String activePath = "";
            if (activeCode > 0) {
                activePath = bundleDir(activeCode).getAbsolutePath();
                if (activeCode == pendingCode) {
                    needsWatchdog = true;
                    prefs.edit().putInt(KEY_PENDING_ATTEMPTS, pendingAttempts + 1).commit();
                }
            }

            writeCapacitorServerPath(activePath);
            BootDecision dec = new BootDecision(activeCode, activeVer, activePath, needsWatchdog, rolledBackFrom);
            lastBootDecision = dec;
            return dec;
        }
    }

    /** 前端 App.vue 首屏成功挂载后调用：确认当前 OTA 稳定，解除看门狗并清理冗余旧目录。 */
    public void confirmReady() {
        cancelWatchdog();
        synchronized (lock) {
            SharedPreferences prefs = prefs();
            int activeCode = prefs.getInt(KEY_ACTIVE_CODE, 0);
            String activeVer = prefs.getString(KEY_ACTIVE_VER, "");
            int pendingCode = prefs.getInt(KEY_PENDING_CODE, 0);
            if (activeCode > 0 && pendingCode == activeCode) {
                prefs.edit()
                    .putInt(KEY_PENDING_CODE, 0)
                    .putInt(KEY_PENDING_ATTEMPTS, 0)
                    .putInt(KEY_PREV_CODE, activeCode)
                    .putString(KEY_PREV_VER, activeVer)
                    .commit();
                pruneOldBundlesLocked(activeCode, activeCode, prefs.getInt(KEY_STAGED_CODE, 0));
                Log.i(TAG, "OTA v" + activeVer + " (code=" + activeCode + ") confirmed ready");
            }
        }
    }

    /** 8 秒内前端未调用 confirmReady() 时触发：原地回滚并重载 WebView，无需用户杀进程。 */
    public void rollbackFromWatchdog(Bridge bridge) {
        String fallbackPath;
        int badCode;
        synchronized (lock) {
            SharedPreferences prefs = prefs();
            int activeCode = prefs.getInt(KEY_ACTIVE_CODE, 0);
            int pendingCode = prefs.getInt(KEY_PENDING_CODE, 0);
            if (activeCode <= 0 || activeCode != pendingCode) {
                return;
            }
            badCode = activeCode;
            Log.e(TAG, "Watchdog timeout for OTA code=" + badCode + "; rolling back immediately");
            addBlocked(prefs, badCode);
            deleteRecursive(bundleDir(badCode));

            int prevCode = prefs.getInt(KEY_PREV_CODE, 0);
            String prevVer = prefs.getString(KEY_PREV_VER, "");
            AppIntegrityGuard.Result integrity = AppIntegrityGuard.getOrVerify(appContext);

            int nextCode = 0;
            String nextVer = "";
            fallbackPath = "";
            if (prevCode > 0 && prevCode != badCode && !isBlocked(prefs, prevCode)
                && verifyOtaBundleDir(bundleDir(prevCode), prevCode, integrity.versionCode, integrity.isDebug)) {
                nextCode = prevCode;
                nextVer = prevVer;
                fallbackPath = bundleDir(prevCode).getAbsolutePath();
            }

            prefs.edit()
                .putInt(KEY_ACTIVE_CODE, nextCode)
                .putString(KEY_ACTIVE_VER, nextVer)
                .putInt(KEY_PENDING_CODE, 0)
                .putInt(KEY_PENDING_ATTEMPTS, 0)
                .commit();
            writeCapacitorServerPath(fallbackPath);
            lastBootDecision = new BootDecision(nextCode, nextVer, fallbackPath, false, badCode);
        }

        if (bridge != null) {
            if (fallbackPath.isEmpty()) {
                bridge.setServerAssetPath("public");
            } else {
                bridge.setServerBasePath(fallbackPath);
            }
        }
    }

    /** 校验外层发布清单 ML-DSA-65 签名后，下载、校验 SHA3-512、解压并逐文件复核热更新包。 */
    public StageResult downloadAndStage(String manifestJson, String signatureB64) {
        if (manifestJson == null || manifestJson.isEmpty() || signatureB64 == null || signatureB64.isEmpty()) {
            return new StageResult("invalid", "", 0, 0, "EMPTY_PAYLOAD");
        }
        AppIntegrityGuard.Result integrity = AppIntegrityGuard.getOrVerify(appContext);
        if (!integrity.isDebug && !integrity.verified) {
            return new StageResult("invalid", "", 0, 0, "HOST_INTEGRITY_FAILED");
        }

        // 1. 原生层独立复核外层发布清单 ML-DSA-65 签名（绝不信任 JS 传入的解析字段）
        if (!AppIntegrityGuard.verifyMldsa65(manifestJson.getBytes(StandardCharsets.UTF_8), signatureB64)) {
            return new StageResult("invalid", "", 0, 0, "MANIFEST_SIGNATURE_INVALID");
        }

        final String webVersion;
        final int webVersionCode;
        final int minNative;
        final int maxNative;
        final String bundleUrl;
        final String expectedSha3;
        final long declaredSize;
        try {
            JSONObject root = new JSONObject(manifestJson);
            if (!"cn.furzl.app".equals(root.optString("package_name", ""))) {
                return new StageResult("invalid", "", 0, 0, "PACKAGE_MISMATCH");
            }
            if (!integrity.isDebug) {
                String cert256 = root.optString("cert_sha256", "").toLowerCase(Locale.US);
                if (!constantTimeEquals(cert256, BuildConfig.EXPECTED_CERT_SHA256.toLowerCase(Locale.US))) {
                    return new StageResult("invalid", "", 0, 0, "CERT_MISMATCH");
                }
            }
            JSONObject wb = root.optJSONObject("web_bundle");
            if (wb == null) {
                return new StageResult("no_bundle", "", 0, 0, "NO_WEB_BUNDLE");
            }
            webVersion = wb.optString("web_version", "").trim();
            webVersionCode = wb.optInt("web_version_code", 0);
            minNative = wb.optInt("min_native_version_code", 1);
            maxNative = wb.optInt("max_native_version_code", Integer.MAX_VALUE);
            bundleUrl = wb.optString("url", "").trim();
            expectedSha3 = wb.optString("sha3_512", "").trim().toLowerCase(Locale.US);
            declaredSize = wb.optLong("size_bytes", 0);
        } catch (Throwable t) {
            return new StageResult("invalid", "", 0, 0, "MANIFEST_PARSE_ERROR");
        }

        if (webVersion.isEmpty() || webVersionCode <= 0 || expectedSha3.length() != 128) {
            return new StageResult("invalid", webVersion, webVersionCode, 0, "BUNDLE_FIELDS_INVALID");
        }
        if (!isAllowedOtaUrl(bundleUrl)) {
            return new StageResult("invalid", webVersion, webVersionCode, 0, "URL_NOT_ALLOWED");
        }
        if (declaredSize > MAX_ZIP_BYTES) {
            return new StageResult("invalid", webVersion, webVersionCode, 0, "BUNDLE_TOO_LARGE");
        }
        if (integrity.versionCode < minNative || integrity.versionCode > maxNative) {
            return new StageResult("incompatible_native", webVersion, webVersionCode, 0, "NATIVE_VERSION_INCOMPATIBLE");
        }

        synchronized (lock) {
            SharedPreferences prefs = prefs();
            if (isBlocked(prefs, webVersionCode)) {
                return new StageResult("blocked", webVersion, webVersionCode, 0, "VERSION_BLOCKED_AFTER_ROLLBACK");
            }
            int activeCode = prefs.getInt(KEY_ACTIVE_CODE, 0);
            if (webVersionCode <= activeCode) {
                return new StageResult("already_active", webVersion, webVersionCode, 0, "ALREADY_ACTIVE");
            }
            int stagedCode = prefs.getInt(KEY_STAGED_CODE, 0);
            if (stagedCode == webVersionCode && verifyOtaBundleDir(bundleDir(stagedCode), stagedCode, integrity.versionCode, integrity.isDebug)) {
                return new StageResult("already_staged", webVersion, webVersionCode, declaredSize, "ALREADY_STAGED");
            }
        }

        // 2. 在锁外流式下载 ZIP 并同步计算 SHA3-512
        File otaRoot = otaRootDir();
        if (!otaRoot.exists() && !otaRoot.mkdirs()) {
            return new StageResult("error", webVersion, webVersionCode, 0, "MKDIR_FAILED");
        }
        File tempZip = new File(otaRoot, "download_" + webVersionCode + "_" + System.currentTimeMillis() + ".zip");
        File stageDir = new File(otaRoot, "stage_" + webVersionCode + "_" + System.currentTimeMillis());

        try {
            long downloadedBytes = downloadAndVerifyZip(bundleUrl, tempZip, expectedSha3);
            if (downloadedBytes <= 0) {
                return new StageResult("error", webVersion, webVersionCode, 0, "DOWNLOAD_OR_HASH_FAILED");
            }

            // 3. 安全解压（防 Zip Slip + 防解压炸弹）
            if (!extractZipSafely(tempZip, stageDir)) {
                return new StageResult("invalid", webVersion, webVersionCode, 0, "EXTRACT_FAILED");
            }

            // 4. 逐文件验证包内 ota-integrity.json 的 ML-DSA-65 签名与 SHA3-512 根哈希
            if (!verifyOtaBundleDir(stageDir, webVersionCode, integrity.versionCode, integrity.isDebug)) {
                return new StageResult("invalid", webVersion, webVersionCode, 0, "BUNDLE_INTEGRITY_FAILED");
            }

            // 5. 原子落盘至 v_<webVersionCode> 并标记 staged
            synchronized (lock) {
                File targetDir = bundleDir(webVersionCode);
                deleteRecursive(targetDir);
                if (!stageDir.renameTo(targetDir)) {
                    return new StageResult("error", webVersion, webVersionCode, 0, "RENAME_FAILED");
                }
                SharedPreferences prefs = prefs();
                prefs.edit()
                    .putLong(KEY_NATIVE_CODE, integrity.versionCode)
                    .putInt(KEY_STAGED_CODE, webVersionCode)
                    .putString(KEY_STAGED_VER, webVersion)
                    .commit();
                pruneOldBundlesLocked(
                    prefs.getInt(KEY_ACTIVE_CODE, 0),
                    prefs.getInt(KEY_PREV_CODE, 0),
                    webVersionCode
                );
            }
            Log.i(TAG, "Staged verified OTA v" + webVersion + " (code=" + webVersionCode + ", bytes=" + downloadedBytes + ")");
            return new StageResult("staged", webVersion, webVersionCode, downloadedBytes, "OK");
        } catch (Throwable t) {
            Log.e(TAG, "OTA downloadAndStage error", t);
            return new StageResult("error", webVersion, webVersionCode, 0, "EXCEPTION");
        } finally {
            if (tempZip.exists()) tempZip.delete();
            if (stageDir.exists()) deleteRecursive(stageDir);
        }
    }

    /** 立即切换至已就绪的热更新包并启动 8 秒防白屏看门狗。 */
    public boolean applyStagedNow(Bridge bridge, Runnable startWatchdog) {
        String targetPath;
        synchronized (lock) {
            SharedPreferences prefs = prefs();
            int stagedCode = prefs.getInt(KEY_STAGED_CODE, 0);
            String stagedVer = prefs.getString(KEY_STAGED_VER, "");
            if (stagedCode <= 0) {
                return false;
            }
            AppIntegrityGuard.Result integrity = AppIntegrityGuard.getOrVerify(appContext);
            File dir = bundleDir(stagedCode);
            if (!verifyOtaBundleDir(dir, stagedCode, integrity.versionCode, integrity.isDebug)) {
                deleteRecursive(dir);
                prefs.edit().putInt(KEY_STAGED_CODE, 0).putString(KEY_STAGED_VER, "").commit();
                return false;
            }
            int activeCode = prefs.getInt(KEY_ACTIVE_CODE, 0);
            String activeVer = prefs.getString(KEY_ACTIVE_VER, "");
            int pendingCode = prefs.getInt(KEY_PENDING_CODE, 0);
            SharedPreferences.Editor ed = prefs.edit();
            if (activeCode > 0 && pendingCode != activeCode) {
                ed.putInt(KEY_PREV_CODE, activeCode).putString(KEY_PREV_VER, activeVer);
            }
            ed.putInt(KEY_ACTIVE_CODE, stagedCode)
                .putString(KEY_ACTIVE_VER, stagedVer)
                .putInt(KEY_PENDING_CODE, stagedCode)
                .putInt(KEY_PENDING_ATTEMPTS, 1)
                .putInt(KEY_STAGED_CODE, 0)
                .putString(KEY_STAGED_VER, "")
                .commit();
            targetPath = dir.getAbsolutePath();
            writeCapacitorServerPath(targetPath);
            lastBootDecision = new BootDecision(stagedCode, stagedVer, targetPath, true, 0);
        }
        if (startWatchdog != null) {
            startWatchdog.run();
        }
        if (bridge != null) {
            bridge.setServerBasePath(targetPath);
        }
        return true;
    }

    /** 紧急重置：清空全部 OTA 并切回 APK 内置资源。 */
    public void resetToBuiltin(Bridge bridge) {
        cancelWatchdog();
        synchronized (lock) {
            AppIntegrityGuard.Result integrity = AppIntegrityGuard.getOrVerify(appContext);
            clearAllOtaStateLocked(integrity.versionCode);
            writeCapacitorServerPath("");
            lastBootDecision = new BootDecision(0, "", "", false, 0);
        }
        if (bridge != null) {
            bridge.setServerAssetPath("public");
        }
    }

    public StatusSnapshot getStatus() {
        AppIntegrityGuard.Result integrity = AppIntegrityGuard.getOrVerify(appContext);
        synchronized (lock) {
            SharedPreferences prefs = prefs();
            int activeCode = prefs.getInt(KEY_ACTIVE_CODE, 0);
            String activeVer = prefs.getString(KEY_ACTIVE_VER, "");
            int stagedCode = prefs.getInt(KEY_STAGED_CODE, 0);
            String stagedVer = prefs.getString(KEY_STAGED_VER, "");
            int pendingCode = prefs.getInt(KEY_PENDING_CODE, 0);
            BootDecision dec = lastBootDecision;
            int rolledBackFrom = dec != null ? dec.rolledBackFrom : 0;
            return new StatusSnapshot(
                activeCode,
                activeVer,
                stagedCode,
                stagedVer,
                integrity.versionCode,
                integrity.versionName,
                activeCode > 0 && activeCode == pendingCode,
                rolledBackFrom
            );
        }
    }

    /**
     * 字体回退拦截：当热更目录生效且省略了 ~1MB 字体文件时，对 https://app.furzl.cn/fonts/*
     * 自动从 APK 内置 assets/public/fonts/* 零延迟直出，大幅缩小每次热更包体积。
     */
    public WebResourceResponse maybeServeBuiltinFont(WebResourceRequest request) {
        BootDecision dec = lastBootDecision;
        if (dec == null || dec.activeCode <= 0 || request == null) return null;
        if (!"GET".equalsIgnoreCase(request.getMethod())) return null;
        Uri uri = request.getUrl();
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())) return null;
        if (!"app.furzl.cn".equalsIgnoreCase(uri.getHost())) return null;
        String path = uri.getPath();
        if (path == null || !path.startsWith("/fonts/") || path.contains("..")) return null;

        // 若热更包自身包含新版字体文件则交给 Capacitor 默认逻辑
        File otaFile = new File(dec.activeDirPath, path.substring(1));
        if (otaFile.isFile()) return null;

        String assetPath = "public" + path;
        try {
            AssetManager am = appContext.getAssets();
            InputStream stream = am.open(assetPath);
            String mime = guessFontMime(path);
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "public, max-age=31536000, immutable");
            headers.put("Access-Control-Allow-Origin", "https://app.furzl.cn");
            return new WebResourceResponse(mime, mime.startsWith("text/") || mime.contains("javascript") ? "utf-8" : null, 200, "OK", headers, stream);
        } catch (IOException ignored) {
            return null;
        }
    }

    private static String guessFontMime(String path) {
        String lower = path.toLowerCase(Locale.US);
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".ttf")) return "font/ttf";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js")) return "application/javascript";
        return "application/octet-stream";
    }

    // ---------- 校验与文件辅助 ----------

    static boolean isAllowedOtaUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty() || rawUrl.length() > 512) return false;
        try {
            URI uri = URI.create(rawUrl);
            if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
            if (uri.getUserInfo() != null) return false;
            String host = uri.getHost();
            if (host == null || !ALLOWED_OTA_HOSTS.contains(host.toLowerCase(Locale.US))) return false;
            int port = uri.getPort();
            if (port != -1 && port != 443) return false;
            String path = uri.getPath();
            return path != null && path.endsWith(".zip") && !path.contains("..");
        } catch (Exception e) {
            return false;
        }
    }

    static File resolveSafeZipTarget(File destDir, String entryName) throws IOException {
        if (entryName == null || entryName.isEmpty() || entryName.startsWith("/") || entryName.startsWith("\\")) {
            throw new IOException("Invalid zip entry path: " + entryName);
        }
        String destCanonical = destDir.getCanonicalPath();
        File target = new File(destDir, entryName);
        String targetCanonical = target.getCanonicalPath();
        if (!targetCanonical.equals(destCanonical) && !targetCanonical.startsWith(destCanonical + File.separator)) {
            throw new IOException("Zip Slip blocked: " + entryName);
        }
        return target;
    }

    static String computeRootSha3_512(Map<String, String> sortedHashes) {
        SHA3Digest rootDigest = new SHA3Digest(512);
        List<String> keys = new ArrayList<>(sortedHashes.keySet());
        Collections.sort(keys);
        for (String relPath : keys) {
            byte[] pathBytes = relPath.getBytes(StandardCharsets.UTF_8);
            byte[] hashBytes = sortedHashes.get(relPath).toLowerCase(Locale.US).getBytes(StandardCharsets.UTF_8);
            rootDigest.update(pathBytes, 0, pathBytes.length);
            rootDigest.update((byte) '\n');
            rootDigest.update(hashBytes, 0, hashBytes.length);
            rootDigest.update((byte) '\n');
        }
        byte[] out = new byte[rootDigest.getDigestSize()];
        rootDigest.doFinal(out, 0);
        return toHex(out);
    }

    private long downloadAndVerifyZip(String bundleUrl, File outZip, String expectedSha3Hex) throws IOException {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(bundleUrl);
            conn = (HttpURLConnection) u.openConnection();
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestProperty("Accept", "application/zip,application/octet-stream");
            int code = conn.getResponseCode();
            if (code != 200) {
                Log.w(TAG, "OTA download HTTP " + code);
                return -1;
            }
            long contentLen = conn.getContentLengthLong();
            if (contentLen > MAX_ZIP_BYTES) {
                Log.w(TAG, "OTA download Content-Length exceeds limit: " + contentLen);
                return -1;
            }

            SHA3Digest sha3 = new SHA3Digest(512);
            long total = 0;
            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 FileOutputStream fos = new FileOutputStream(outZip);
                 BufferedOutputStream out = new BufferedOutputStream(fos)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) {
                    total += n;
                    if (total > MAX_ZIP_BYTES) {
                        Log.w(TAG, "OTA download stream exceeded limit");
                        return -1;
                    }
                    sha3.update(buf, 0, n);
                    out.write(buf, 0, n);
                }
                out.flush();
            }
            byte[] digestOut = new byte[sha3.getDigestSize()];
            sha3.doFinal(digestOut, 0);
            String actualHex = toHex(digestOut);
            if (!constantTimeEquals(actualHex, expectedSha3Hex)) {
                Log.e(TAG, "OTA zip SHA3-512 mismatch!");
                return -1;
            }
            return total;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private boolean extractZipSafely(File zipFile, File destDir) {
        if (!destDir.exists() && !destDir.mkdirs()) return false;
        long totalBytes = 0;
        int fileCount = 0;
        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(zipFile)))) {
            ZipEntry entry;
            byte[] buf = new byte[16384];
            while ((entry = zis.getNextEntry()) != null) {
                String name = entry.getName().replace('\\', '/');
                if (entry.isDirectory()) {
                    File d = resolveSafeZipTarget(destDir, name);
                    if (!d.exists() && !d.mkdirs()) return false;
                    continue;
                }
                fileCount++;
                if (fileCount > MAX_EXTRACTED_FILES) {
                    Log.e(TAG, "OTA zip exceeds max file count");
                    return false;
                }
                File target = resolveSafeZipTarget(destDir, name);
                File parent = target.getParentFile();
                if (parent != null && !parent.exists() && !parent.mkdirs()) return false;
                try (FileOutputStream fos = new FileOutputStream(target);
                     BufferedOutputStream out = new BufferedOutputStream(fos)) {
                    int n;
                    while ((n = zis.read(buf)) != -1) {
                        totalBytes += n;
                        if (totalBytes > MAX_EXTRACTED_BYTES) {
                            Log.e(TAG, "OTA zip exceeds max extracted size");
                            return false;
                        }
                        out.write(buf, 0, n);
                    }
                }
                zis.closeEntry();
            }
            return fileCount > 0;
        } catch (Throwable t) {
            Log.e(TAG, "OTA zip extraction failed", t);
            return false;
        }
    }

    private boolean verifyOtaBundleDir(File dir, int expectedWebCode, long currentNativeCode, boolean isDebug) {
        try {
            if (dir == null || !dir.isDirectory()) return false;
            File indexHtml = new File(dir, "index.html");
            File manifestFile = new File(dir, INTEGRITY_JSON);
            File sigFile = new File(dir, INTEGRITY_SIG);
            if (!indexHtml.isFile() || !manifestFile.isFile() || !sigFile.isFile()) {
                return false;
            }

            byte[] manifestBytes = readFileBytes(manifestFile);
            String sigB64 = new String(readFileBytes(sigFile), StandardCharsets.UTF_8).trim();
            if (!AppIntegrityGuard.verifyMldsa65(manifestBytes, sigB64)) {
                return false;
            }

            JSONObject manifest = new JSONObject(new String(manifestBytes, StandardCharsets.UTF_8));
            if (manifest.optInt("schema", 0) != 1 || !"ota-web-bundle".equals(manifest.optString("kind", ""))) {
                return false;
            }
            if (!"cn.furzl.app".equals(manifest.optString("packageName", ""))) {
                return false;
            }
            if (manifest.optInt("webVersionCode", -1) != expectedWebCode) {
                return false;
            }
            if (currentNativeCode < manifest.optInt("minNativeVersionCode", 1)) {
                return false;
            }
            if (!isDebug) {
                String exp256 = BuildConfig.EXPECTED_CERT_SHA256.toLowerCase(Locale.US);
                String exp512 = BuildConfig.EXPECTED_CERT_SHA512.toLowerCase(Locale.US);
                if (!constantTimeEquals(manifest.optString("certSha256", "").toLowerCase(Locale.US), exp256)
                    || !constantTimeEquals(manifest.optString("certSha512", "").toLowerCase(Locale.US), exp512)) {
                    return false;
                }
            }

            JSONObject expectedFiles = manifest.getJSONObject("files");
            List<String> actualPaths = new ArrayList<>();
            listDirFilesRecursive(dir, "", actualPaths);
            Collections.sort(actualPaths);

            if (actualPaths.size() != expectedFiles.length() || actualPaths.size() != manifest.optInt("fileCount", -1)) {
                return false;
            }

            Map<String, String> actualHashes = new HashMap<>(actualPaths.size());
            for (String relPath : actualPaths) {
                if (!expectedFiles.has(relPath)) return false;
                String expectedHash = expectedFiles.getString(relPath).toLowerCase(Locale.US);
                String actualHash = sha3_512FileHex(new File(dir, relPath));
                if (!constantTimeEquals(actualHash, expectedHash)) {
                    return false;
                }
                actualHashes.put(relPath, actualHash);
            }
            String actualRoot = computeRootSha3_512(actualHashes);
            return constantTimeEquals(actualRoot, manifest.optString("assetsRootSha3_512", "").toLowerCase(Locale.US));
        } catch (Throwable t) {
            Log.e(TAG, "verifyOtaBundleDir exception", t);
            return false;
        }
    }

    private void listDirFilesRecursive(File baseDir, String relPrefix, List<String> out) {
        File dir = relPrefix.isEmpty() ? baseDir : new File(baseDir, relPrefix);
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File child : children) {
            String name = child.getName();
            if (relPrefix.isEmpty() && (INTEGRITY_JSON.equals(name) || INTEGRITY_SIG.equals(name))) {
                continue;
            }
            String rel = relPrefix.isEmpty() ? name : (relPrefix + "/" + name);
            if (child.isDirectory()) {
                listDirFilesRecursive(baseDir, rel, out);
            } else if (child.isFile()) {
                out.add(rel);
            }
        }
    }

    private SharedPreferences prefs() {
        return appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private void writeCapacitorServerPath(String path) {
        SharedPreferences capPrefs = appContext.getSharedPreferences(
            com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME,
            Activity.MODE_PRIVATE
        );
        if (path == null || path.isEmpty()) {
            capPrefs.edit().remove(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH).commit();
        } else {
            capPrefs.edit().putString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, path).commit();
        }
    }

    private File otaRootDir() {
        return new File(appContext.getFilesDir(), OTA_ROOT_DIR);
    }

    private File bundleDir(int code) {
        return new File(otaRootDir(), "v_" + code);
    }

    private void clearAllOtaStateLocked(long nativeCode) {
        deleteRecursive(otaRootDir());
        prefs().edit()
            .clear()
            .putLong(KEY_NATIVE_CODE, nativeCode)
            .commit();
    }

    private void pruneOldBundlesLocked(int keepA, int keepB, int keepC) {
        File root = otaRootDir();
        File[] children = root.listFiles();
        if (children == null) return;
        Set<String> keep = new HashSet<>();
        if (keepA > 0) keep.add("v_" + keepA);
        if (keepB > 0) keep.add("v_" + keepB);
        if (keepC > 0) keep.add("v_" + keepC);
        for (File f : children) {
            if (!keep.contains(f.getName())) {
                deleteRecursive(f);
            }
        }
    }

    static boolean isBlockedCsv(String csv, int code) {
        if (csv == null || csv.isEmpty() || code <= 0) return false;
        String target = String.valueOf(code);
        for (String part : csv.split(",")) {
            if (target.equals(part.trim())) return true;
        }
        return false;
    }

    static String appendBlockedCsv(String csv, int code) {
        if (code <= 0 || isBlockedCsv(csv, code)) return csv == null ? "" : csv;
        if (csv == null || csv.isEmpty()) return String.valueOf(code);
        return csv + "," + code;
    }

    private boolean isBlocked(SharedPreferences prefs, int code) {
        return isBlockedCsv(prefs.getString(KEY_BLOCKED_CODES, ""), code);
    }

    private void addBlocked(SharedPreferences prefs, int code) {
        String updated = appendBlockedCsv(prefs.getString(KEY_BLOCKED_CODES, ""), code);
        prefs.edit().putString(KEY_BLOCKED_CODES, updated).commit();
    }

    private static void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        target.delete();
    }

    private static byte[] readFileBytes(File file) throws IOException {
        try (InputStream in = new FileInputStream(file); ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) bos.write(buf, 0, n);
            return bos.toByteArray();
        }
    }

    private static String sha3_512FileHex(File file) throws IOException {
        SHA3Digest digest = new SHA3Digest(512);
        try (InputStream in = new BufferedInputStream(new FileInputStream(file))) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) digest.update(buf, 0, n);
        }
        byte[] out = new byte[digest.getDigestSize()];
        digest.doFinal(out, 0);
        return toHex(out);
    }

    private static boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null) return false;
        return MessageDigest.isEqual(a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
    }

    private static String toHex(byte[] bytes) {
        char[] hex = new char[bytes.length * 2];
        final char[] digits = "0123456789abcdef".toCharArray();
        for (int i = 0; i < bytes.length; i++) {
            int v = bytes[i] & 0xFF;
            hex[i * 2] = digits[v >>> 4];
            hex[i * 2 + 1] = digits[v & 0x0F];
        }
        return new String(hex);
    }
}
