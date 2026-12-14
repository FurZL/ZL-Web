package cn.furzl.app;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.content.res.AssetManager;
import android.os.Build;
import android.os.SystemClock;
import android.util.Base64;
import android.util.Log;

import org.bouncycastle.crypto.digests.SHA3Digest;
import org.bouncycastle.crypto.params.AsymmetricKeyParameter;
import org.bouncycastle.crypto.signers.MLDSASigner;
import org.bouncycastle.crypto.util.PublicKeyFactory;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * ZL-FUR Hybrid PQC 原生完整性守护：
 * 1. Android SigningInfo 校验 APK ECDSA P-384 签名证书的 SHA-256 + SHA-512 双指纹；
 * 2. 使用 NIST FIPS 204 ML-DSA-65 公钥校验 assets/integrity.json 的后量子签名；
 * 3. 全量校验 assets/public 目录下所有 Web 产物的 SHA3-512 哈希与根摘要，防止篡改或注入额外脚本。
 */
public final class AppIntegrityGuard {

    private static final String TAG = "ZLFurIntegrity";
    private static volatile Result cachedResult;

    private AppIntegrityGuard() {}

    public static final class Result {
        public final boolean verified;
        public final boolean isDebug;
        public final String reason;
        public final String packageName;
        public final long versionCode;
        public final String versionName;
        public final String certSha256;
        public final int checkedFiles;
        public final long verifyMs;

        Result(
            boolean verified,
            boolean isDebug,
            String reason,
            String packageName,
            long versionCode,
            String versionName,
            String certSha256,
            int checkedFiles,
            long verifyMs
        ) {
            this.verified = verified;
            this.isDebug = isDebug;
            this.reason = reason;
            this.packageName = packageName;
            this.versionCode = versionCode;
            this.versionName = versionName;
            this.certSha256 = certSha256;
            this.checkedFiles = checkedFiles;
            this.verifyMs = verifyMs;
        }
    }

    public static Result getOrVerify(Context context) {
        if (cachedResult != null) {
            return cachedResult;
        }
        synchronized (AppIntegrityGuard.class) {
            if (cachedResult == null) {
                cachedResult = runVerification(context.getApplicationContext());
            }
            return cachedResult;
        }
    }

    /** 使用编译期内置的 NIST FIPS 204 ML-DSA-65 公钥校验任意 UTF-8 载荷与 Base64 签名。 */
    public static boolean verifyMldsa65(byte[] payload, String signatureB64) {
        try {
            String pubB64 = BuildConfig.MLDSA65_PUBLIC_KEY_B64;
            if (pubB64 == null || pubB64.isEmpty() || signatureB64 == null || signatureB64.trim().isEmpty()) {
                return false;
            }
            byte[] spkiBytes = Base64.decode(pubB64, Base64.DEFAULT);
            byte[] sigBytes = Base64.decode(signatureB64.trim(), Base64.DEFAULT);
            AsymmetricKeyParameter pubKey = PublicKeyFactory.createKey(spkiBytes);
            MLDSASigner verifier = new MLDSASigner();
            verifier.init(false, pubKey);
            verifier.update(payload, 0, payload.length);
            return verifier.verifySignature(sigBytes);
        } catch (Throwable t) {
            Log.e(TAG, "ML-DSA-65 verify error", t);
            return false;
        }
    }

    private static Result runVerification(Context ctx) {
        long start = SystemClock.elapsedRealtime();
        String pkg = ctx.getPackageName();
        long verCode = 0;
        String verName = "";
        String actualSha256 = "";

        try {
            PackageManager pm = ctx.getPackageManager();
            PackageInfo pi = getPackageInfoWithSigning(pm, pkg);
            verCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? pi.getLongVersionCode() : pi.versionCode;
            verName = pi.versionName != null ? pi.versionName : "";

            byte[] certBytes = extractPrimarySignerBytes(pi);
            if (certBytes == null) {
                return fail(pkg, verCode, verName, "", "SIGNER_MISSING", start);
            }
            actualSha256 = digestHex("SHA-256", certBytes);
            String actualSha512 = digestHex("SHA-512", certBytes);

            // Debug 构建仅记录元信息并放行，避免阻塞日常调试
            if (BuildConfig.DEBUG) {
                long ms = SystemClock.elapsedRealtime() - start;
                Log.i(TAG, "Debug build: integrity enforcement bypassed (" + ms + "ms)");
                return new Result(true, true, "DEBUG_BYPASS", pkg, verCode, verName, actualSha256, 0, ms);
            }

            if (!"cn.furzl.app".equals(pkg)) {
                return fail(pkg, verCode, verName, actualSha256, "PACKAGE_MISMATCH", start);
            }

            // 1. 校验 ECDSA P-384 APK 签名证书双指纹（常量时间比对）
            String expected256 = BuildConfig.EXPECTED_CERT_SHA256.toLowerCase(Locale.US);
            String expected512 = BuildConfig.EXPECTED_CERT_SHA512.toLowerCase(Locale.US);
            if (expected256.isEmpty() || expected512.isEmpty()) {
                return fail(pkg, verCode, verName, actualSha256, "ANCHOR_UNCONFIGURED", start);
            }
            if (!constantTimeEquals(actualSha256, expected256) || !constantTimeEquals(actualSha512, expected512)) {
                return fail(pkg, verCode, verName, actualSha256, "CERT_FINGERPRINT_MISMATCH", start);
            }

            // 2. 读取 assets/integrity.json 与 assets/integrity.pqc.sig 并校验 ML-DSA-65 后量子签名
            AssetManager am = ctx.getAssets();
            byte[] manifestBytes = readAssetBytes(am, "integrity.json");
            String sigB64 = new String(readAssetBytes(am, "integrity.pqc.sig"), StandardCharsets.UTF_8).trim();
            if (!verifyMldsa65(manifestBytes, sigB64)) {
                return fail(pkg, verCode, verName, actualSha256, "PQC_SIGNATURE_INVALID", start);
            }

            // 3. 绑定校验：清单中的包名、版本号、证书指纹必须与运行中的 APK 严格一致
            JSONObject manifest = new JSONObject(new String(manifestBytes, StandardCharsets.UTF_8));
            if (manifest.optInt("schema", 0) != 1) {
                return fail(pkg, verCode, verName, actualSha256, "MANIFEST_SCHEMA_INVALID", start);
            }
            if (!pkg.equals(manifest.optString("packageName", ""))
                || verCode != manifest.optLong("versionCode", -1)
                || !constantTimeEquals(manifest.optString("certSha256", "").toLowerCase(Locale.US), actualSha256)
                || !constantTimeEquals(manifest.optString("certSha512", "").toLowerCase(Locale.US), actualSha512)) {
                return fail(pkg, verCode, verName, actualSha256, "MANIFEST_BINDING_MISMATCH", start);
            }

            // 4. 全量扫描 assets/public，校验文件集合与逐文件 SHA3-512（阻断任何篡改或额外注入脚本）
            JSONObject expectedFiles = manifest.getJSONObject("files");
            List<String> actualPaths = new ArrayList<>();
            listAssetFilesRecursive(am, "public", "", actualPaths);
            Collections.sort(actualPaths);

            if (actualPaths.size() != expectedFiles.length() || actualPaths.size() != manifest.optInt("fileCount", -1)) {
                return fail(pkg, verCode, verName, actualSha256, "ASSET_FILE_SET_MISMATCH", start);
            }

            SHA3Digest rootDigest = new SHA3Digest(512);
            for (String relPath : actualPaths) {
                if (!expectedFiles.has(relPath)) {
                    return fail(pkg, verCode, verName, actualSha256, "UNEXPECTED_ASSET_FILE", start);
                }
                String expectedHash = expectedFiles.getString(relPath).toLowerCase(Locale.US);
                String actualHash = sha3_512AssetHex(am, "public/" + relPath);
                if (!constantTimeEquals(actualHash, expectedHash)) {
                    return fail(pkg, verCode, verName, actualSha256, "ASSET_HASH_MISMATCH", start);
                }
                byte[] pathBytes = relPath.getBytes(StandardCharsets.UTF_8);
                byte[] hashBytes = actualHash.getBytes(StandardCharsets.UTF_8);
                rootDigest.update(pathBytes, 0, pathBytes.length);
                rootDigest.update((byte) '\n');
                rootDigest.update(hashBytes, 0, hashBytes.length);
                rootDigest.update((byte) '\n');
            }
            byte[] rootOut = new byte[rootDigest.getDigestSize()];
            rootDigest.doFinal(rootOut, 0);
            String actualRoot = toHex(rootOut);
            if (!constantTimeEquals(actualRoot, manifest.optString("assetsRootSha3_512", "").toLowerCase(Locale.US))) {
                return fail(pkg, verCode, verName, actualSha256, "ASSET_ROOT_MISMATCH", start);
            }

            long ms = SystemClock.elapsedRealtime() - start;
            Log.i(TAG, "Hybrid PQC integrity PASSED (ML-DSA-65+SHA3-512, files=" + actualPaths.size() + ", " + ms + "ms)");
            return new Result(true, false, "OK", pkg, verCode, verName, actualSha256, actualPaths.size(), ms);
        } catch (Throwable t) {
            Log.e(TAG, "Integrity verification exception", t);
            return fail(pkg, verCode, verName, actualSha256, "VERIFY_EXCEPTION", start);
        }
    }

    private static Result fail(String pkg, long verCode, String verName, String certSha256, String reason, long start) {
        long ms = SystemClock.elapsedRealtime() - start;
        Log.e(TAG, "Hybrid PQC integrity FAILED: " + reason + " (" + ms + "ms)");
        return new Result(false, BuildConfig.DEBUG, reason, pkg, verCode, verName, certSha256, 0, ms);
    }

    @SuppressWarnings("deprecation")
    private static PackageInfo getPackageInfoWithSigning(PackageManager pm, String pkg) throws PackageManager.NameNotFoundException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES));
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
        }
        return pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES);
    }

    @SuppressWarnings("deprecation")
    private static byte[] extractPrimarySignerBytes(PackageInfo pi) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && pi.signingInfo != null) {
            SigningInfo info = pi.signingInfo;
            Signature[] sigs = info.hasMultipleSigners()
                ? info.getApkContentsSigners()
                : info.getSigningCertificateHistory();
            if (sigs != null && sigs.length > 0) {
                return sigs[sigs.length - 1].toByteArray();
            }
            return null;
        }
        if (pi.signatures != null && pi.signatures.length > 0) {
            return pi.signatures[0].toByteArray();
        }
        return null;
    }

    private static void listAssetFilesRecursive(AssetManager am, String assetDir, String relPrefix, List<String> out) throws IOException {
        String[] entries = am.list(assetDir);
        if (entries == null || entries.length == 0) {
            return;
        }
        for (String name : entries) {
            String fullAssetPath = assetDir + "/" + name;
            String relPath = relPrefix.isEmpty() ? name : (relPrefix + "/" + name);
            String[] children = am.list(fullAssetPath);
            if (children != null && children.length > 0) {
                listAssetFilesRecursive(am, fullAssetPath, relPath, out);
            } else {
                out.add(relPath);
            }
        }
    }

    private static byte[] readAssetBytes(AssetManager am, String path) throws IOException {
        try (InputStream in = am.open(path); ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) {
                bos.write(buf, 0, n);
            }
            return bos.toByteArray();
        }
    }

    private static String sha3_512AssetHex(AssetManager am, String path) throws IOException {
        SHA3Digest digest = new SHA3Digest(512);
        try (InputStream in = am.open(path)) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) {
                digest.update(buf, 0, n);
            }
        }
        byte[] out = new byte[digest.getDigestSize()];
        digest.doFinal(out, 0);
        return toHex(out);
    }

    private static String digestHex(String alg, byte[] data) throws Exception {
        MessageDigest md = MessageDigest.getInstance(alg);
        return toHex(md.digest(data));
    }

    private static boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null) return false;
        return MessageDigest.isEqual(
            a.getBytes(StandardCharsets.UTF_8),
            b.getBytes(StandardCharsets.UTF_8)
        );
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
