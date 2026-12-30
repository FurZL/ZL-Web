import org.bouncycastle.jce.provider.BouncyCastleProvider;
import org.bouncycastle.jcajce.spec.MLDSAParameterSpec;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.Security;
import java.security.Signature;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Stream;

/**
 * ZL-FUR Hybrid PQC (NIST FIPS 204 ML-DSA-65 + SHA3-512) 构建与离线签名工具。
 * 用法：
 *   java -cp bcprov-jdk18on-1.87.jar PqcIntegrityTool.java keygen <outDir>
 *   java -cp bcprov-jdk18on-1.87.jar PqcIntegrityTool.java sign-assets <publicDir> <outAssetsDir> <privKeyFile> <pkg> <verCode> <verName> <certSha256> <certSha512>
 *   java -cp bcprov-jdk18on-1.87.jar PqcIntegrityTool.java sign-ota <bundleDir> <privKeyFile> <pkg> <webVerCode> <webVerName> <minNativeVerCode> <certSha256> <certSha512>
 *   java -cp bcprov-jdk18on-1.87.jar PqcIntegrityTool.java sign-payload <payloadFile> <privKeyFile> <outSigFile>
 *   java -cp bcprov-jdk18on-1.87.jar PqcIntegrityTool.java verify <payloadFile> <sigFile> <pubKeyFile>
 *   java -cp bcprov-jdk18on-1.87.jar PqcIntegrityTool.java sha3-512 <file>
 */
public class PqcIntegrityTool {

    private static final String PQC_ALG = "ML-DSA-65";
    private static final String HASH_ALG = "SHA3-512";

    public static void main(String[] args) throws Exception {
        Security.addProvider(new BouncyCastleProvider());
        if (args.length < 1) {
            throw new IllegalArgumentException("Missing command: keygen | sign-assets | sign-ota | sign-payload | verify | sha3-512");
        }
        switch (args[0]) {
            case "keygen":
                cmdKeygen(Path.of(args[1]));
                break;
            case "sign-assets":
                cmdSignAssets(
                    Path.of(args[1]),
                    Path.of(args[2]),
                    Path.of(args[3]),
                    args[4],
                    Integer.parseInt(args[5]),
                    args[6],
                    args[7].toLowerCase(),
                    args[8].toLowerCase()
                );
                break;
            case "sign-ota":
                cmdSignOta(
                    Path.of(args[1]),
                    Path.of(args[2]),
                    args[3],
                    Integer.parseInt(args[4]),
                    args[5],
                    Integer.parseInt(args[6]),
                    args[7].toLowerCase(),
                    args[8].toLowerCase()
                );
                break;
            case "sign-payload":
                cmdSignPayload(Path.of(args[1]), Path.of(args[2]), Path.of(args[3]));
                break;
            case "verify":
                cmdVerify(Path.of(args[1]), Path.of(args[2]), Path.of(args[3]));
                break;
            case "sha3-512":
                System.out.println(sha3_512Hex(Files.readAllBytes(Path.of(args[1]))));
                break;
            default:
                throw new IllegalArgumentException("Unknown command: " + args[0]);
        }
    }

    private static void cmdKeygen(Path outDir) throws Exception {
        Files.createDirectories(outDir);
        KeyPairGenerator kpg = KeyPairGenerator.getInstance("ML-DSA", "BC");
        kpg.initialize(MLDSAParameterSpec.ml_dsa_65, SecureRandom.getInstanceStrong());
        KeyPair kp = kpg.generateKeyPair();

        String privB64 = Base64.getEncoder().encodeToString(kp.getPrivate().getEncoded());
        String pubB64 = Base64.getEncoder().encodeToString(kp.getPublic().getEncoded());
        String pubFp = sha256Hex(kp.getPublic().getEncoded());

        Files.writeString(outDir.resolve("mldsa65-private.pkcs8.b64"), privB64 + "\n", StandardCharsets.UTF_8);
        Files.writeString(outDir.resolve("mldsa65-public.spki.b64"), pubB64 + "\n", StandardCharsets.UTF_8);

        System.out.println("ML-DSA-65 keypair generated.");
        System.out.println("PUBLIC_SPKI_SHA256=" + pubFp);
        System.out.println("PUBLIC_SPKI_BYTES=" + kp.getPublic().getEncoded().length);
        System.out.println("PRIVATE_PKCS8_BYTES=" + kp.getPrivate().getEncoded().length);
    }

    private static void cmdSignAssets(
        Path publicDir,
        Path outAssetsDir,
        Path privKeyFile,
        String packageName,
        int versionCode,
        String versionName,
        String certSha256,
        String certSha512
    ) throws Exception {
        if (!Files.isDirectory(publicDir)) {
            throw new IllegalArgumentException("publicDir not found: " + publicDir);
        }

        TreeMap<String, String> fileHashes = new TreeMap<>();
        try (Stream<Path> walk = Files.walk(publicDir)) {
            List<Path> files = walk.filter(Files::isRegularFile).sorted().toList();
            for (Path file : files) {
                String rel = publicDir.relativize(file).toString().replace('\\', '/');
                // AAPT2 ignoreAssetsPattern 默认排除以 "." 开头的隐藏文件/目录（如 .well-known）
                boolean isHidden = false;
                for (String seg : rel.split("/")) {
                    if (seg.startsWith(".")) {
                        isHidden = true;
                        break;
                    }
                }
                if (isHidden) {
                    continue;
                }
                byte[] content = Files.readAllBytes(file);
                fileHashes.put(rel, sha3_512Hex(content));
            }
        }

        MessageDigest rootDigest = MessageDigest.getInstance(HASH_ALG, "BC");
        for (Map.Entry<String, String> entry : fileHashes.entrySet()) {
            rootDigest.update(entry.getKey().getBytes(StandardCharsets.UTF_8));
            rootDigest.update((byte) '\n');
            rootDigest.update(entry.getValue().getBytes(StandardCharsets.UTF_8));
            rootDigest.update((byte) '\n');
        }
        String assetsRootHash = toHex(rootDigest.digest());

        StringBuilder json = new StringBuilder();
        json.append("{");
        json.append("\"schema\":1,");
        json.append("\"alg\":\"ML-DSA-65+SHA3-512\",");
        json.append("\"packageName\":").append(jsonStr(packageName)).append(",");
        json.append("\"versionCode\":").append(versionCode).append(",");
        json.append("\"versionName\":").append(jsonStr(versionName)).append(",");
        json.append("\"certSha256\":").append(jsonStr(certSha256)).append(",");
        json.append("\"certSha512\":").append(jsonStr(certSha512)).append(",");
        json.append("\"fileCount\":").append(fileHashes.size()).append(",");
        json.append("\"assetsRootSha3_512\":").append(jsonStr(assetsRootHash)).append(",");
        json.append("\"files\":{");
        boolean first = true;
        for (Map.Entry<String, String> entry : fileHashes.entrySet()) {
            if (!first) json.append(",");
            first = false;
            json.append(jsonStr(entry.getKey())).append(":").append(jsonStr(entry.getValue()));
        }
        json.append("}}");

        byte[] payloadBytes = json.toString().getBytes(StandardCharsets.UTF_8);
        PrivateKey priv = loadPrivateKey(privKeyFile);
        byte[] sig = signBytes(payloadBytes, priv);
        String sigB64 = Base64.getEncoder().encodeToString(sig);

        Files.createDirectories(outAssetsDir);
        Files.write(outAssetsDir.resolve("integrity.json"), payloadBytes);
        Files.writeString(outAssetsDir.resolve("integrity.pqc.sig"), sigB64 + "\n", StandardCharsets.UTF_8);

        System.out.println("SIGNED_ASSETS_OK files=" + fileHashes.size() + " sigBytes=" + sig.length + " root=" + assetsRootHash.substring(0, 16) + "...");
    }

    private static void cmdSignOta(
        Path bundleDir,
        Path privKeyFile,
        String packageName,
        int webVersionCode,
        String webVersionName,
        int minNativeVersionCode,
        String certSha256,
        String certSha512
    ) throws Exception {
        if (!Files.isDirectory(bundleDir) || !Files.isRegularFile(bundleDir.resolve("index.html"))) {
            throw new IllegalArgumentException("Invalid OTA bundleDir (missing index.html): " + bundleDir);
        }

        TreeMap<String, String> fileHashes = new TreeMap<>();
        try (Stream<Path> walk = Files.walk(bundleDir)) {
            List<Path> files = walk.filter(Files::isRegularFile).sorted().toList();
            for (Path file : files) {
                String rel = bundleDir.relativize(file).toString().replace('\\', '/');
                if ("ota-integrity.json".equals(rel) || "ota-integrity.pqc.sig".equals(rel)) {
                    continue;
                }
                boolean isHidden = false;
                for (String seg : rel.split("/")) {
                    if (seg.startsWith(".")) {
                        isHidden = true;
                        break;
                    }
                }
                if (isHidden) continue;
                fileHashes.put(rel, sha3_512Hex(Files.readAllBytes(file)));
            }
        }

        MessageDigest rootDigest = MessageDigest.getInstance(HASH_ALG, "BC");
        for (Map.Entry<String, String> entry : fileHashes.entrySet()) {
            rootDigest.update(entry.getKey().getBytes(StandardCharsets.UTF_8));
            rootDigest.update((byte) '\n');
            rootDigest.update(entry.getValue().getBytes(StandardCharsets.UTF_8));
            rootDigest.update((byte) '\n');
        }
        String assetsRootHash = toHex(rootDigest.digest());

        StringBuilder json = new StringBuilder();
        json.append("{");
        json.append("\"schema\":1,");
        json.append("\"kind\":\"ota-web-bundle\",");
        json.append("\"alg\":\"ML-DSA-65+SHA3-512\",");
        json.append("\"packageName\":").append(jsonStr(packageName)).append(",");
        json.append("\"webVersionCode\":").append(webVersionCode).append(",");
        json.append("\"webVersion\":").append(jsonStr(webVersionName)).append(",");
        json.append("\"minNativeVersionCode\":").append(minNativeVersionCode).append(",");
        json.append("\"certSha256\":").append(jsonStr(certSha256)).append(",");
        json.append("\"certSha512\":").append(jsonStr(certSha512)).append(",");
        json.append("\"fileCount\":").append(fileHashes.size()).append(",");
        json.append("\"assetsRootSha3_512\":").append(jsonStr(assetsRootHash)).append(",");
        json.append("\"files\":{");
        boolean first = true;
        for (Map.Entry<String, String> entry : fileHashes.entrySet()) {
            if (!first) json.append(",");
            first = false;
            json.append(jsonStr(entry.getKey())).append(":").append(jsonStr(entry.getValue()));
        }
        json.append("}}");

        byte[] payloadBytes = json.toString().getBytes(StandardCharsets.UTF_8);
        PrivateKey priv = loadPrivateKey(privKeyFile);
        byte[] sig = signBytes(payloadBytes, priv);
        String sigB64 = Base64.getEncoder().encodeToString(sig);

        Files.write(bundleDir.resolve("ota-integrity.json"), payloadBytes);
        Files.writeString(bundleDir.resolve("ota-integrity.pqc.sig"), sigB64 + "\n", StandardCharsets.UTF_8);

        System.out.println("SIGNED_OTA_OK files=" + fileHashes.size() + " sigBytes=" + sig.length + " root=" + assetsRootHash.substring(0, 16) + "...");
    }

    private static void cmdSignPayload(Path payloadFile, Path privKeyFile, Path outSigFile) throws Exception {
        byte[] payloadBytes = Files.readAllBytes(payloadFile);
        PrivateKey priv = loadPrivateKey(privKeyFile);
        byte[] sig = signBytes(payloadBytes, priv);
        String sigB64 = Base64.getEncoder().encodeToString(sig);
        Files.writeString(outSigFile, sigB64 + "\n", StandardCharsets.UTF_8);
        System.out.println("SIGNED_PAYLOAD_OK sigBytes=" + sig.length);
    }

    private static void cmdVerify(Path payloadFile, Path sigFile, Path pubKeyFile) throws Exception {
        byte[] payloadBytes = Files.readAllBytes(payloadFile);
        byte[] sigBytes = Base64.getDecoder().decode(Files.readString(sigFile, StandardCharsets.UTF_8).trim());
        PublicKey pub = loadPublicKey(pubKeyFile);
        Signature verifier = Signature.getInstance(PQC_ALG, "BC");
        verifier.initVerify(pub);
        verifier.update(payloadBytes);
        boolean ok = verifier.verify(sigBytes);
        if (!ok) {
            throw new SecurityException("ML-DSA-65 signature verification FAILED!");
        }
        System.out.println("VERIFY_OK alg=" + PQC_ALG + " payloadBytes=" + payloadBytes.length);
    }

    private static PrivateKey loadPrivateKey(Path path) throws Exception {
        byte[] der = Base64.getDecoder().decode(Files.readString(path, StandardCharsets.UTF_8).trim());
        return KeyFactory.getInstance("ML-DSA", "BC").generatePrivate(new PKCS8EncodedKeySpec(der));
    }

    private static PublicKey loadPublicKey(Path path) throws Exception {
        byte[] der = Base64.getDecoder().decode(Files.readString(path, StandardCharsets.UTF_8).trim());
        return KeyFactory.getInstance("ML-DSA", "BC").generatePublic(new X509EncodedKeySpec(der));
    }

    private static byte[] signBytes(byte[] data, PrivateKey priv) throws Exception {
        Signature signer = Signature.getInstance(PQC_ALG, "BC");
        signer.initSign(priv, SecureRandom.getInstanceStrong());
        signer.update(data);
        return signer.sign();
    }

    private static String sha3_512Hex(byte[] data) throws Exception {
        MessageDigest md = MessageDigest.getInstance(HASH_ALG, "BC");
        return toHex(md.digest(data));
    }

    private static String sha256Hex(byte[] data) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        return toHex(md.digest(data));
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format("%02x", b));
        }
        return sb.toString();
    }

    private static String jsonStr(String s) {
        StringBuilder sb = new StringBuilder(s.length() + 2);
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\b': sb.append("\\b"); break;
                case '\f': sb.append("\\f"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
            }
        }
        sb.append('"');
        return sb.toString();
    }
}
