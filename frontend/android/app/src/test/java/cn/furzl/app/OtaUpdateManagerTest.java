package cn.furzl.app;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public class OtaUpdateManagerTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void allowlistRejectsUntrustedOtaUrls() {
        assertTrue(OtaUpdateManager.isAllowedOtaUrl("https://www.furzl.cn/downloads/ZL-FUR-ota-2026.12.31-1.zip"));
        assertTrue(OtaUpdateManager.isAllowedOtaUrl("https://cos.ap-zl.furzl.cn/public/ota/bundle.zip"));

        assertFalse(OtaUpdateManager.isAllowedOtaUrl("http://www.furzl.cn/downloads/ZL-FUR-ota-1.zip"));
        assertFalse(OtaUpdateManager.isAllowedOtaUrl("https://evil.example/downloads/ota.zip"));
        assertFalse(OtaUpdateManager.isAllowedOtaUrl("https://www.furzl.cn@evil.example/ota.zip"));
        assertFalse(OtaUpdateManager.isAllowedOtaUrl("https://www.furzl.cn:8443/downloads/ota.zip"));
        assertFalse(OtaUpdateManager.isAllowedOtaUrl("https://www.furzl.cn/downloads/ota.apk"));
        assertFalse(OtaUpdateManager.isAllowedOtaUrl("https://www.furzl.cn/downloads/../secret.zip"));
    }

    @Test
    public void zipSlipGuardBlocksTraversalAndAbsolutePaths() throws IOException {
        File root = tmp.newFolder("ota_stage");
        File ok = OtaUpdateManager.resolveSafeZipTarget(root, "assets/index-abc.js");
        assertTrue(ok.getCanonicalPath().startsWith(root.getCanonicalPath() + File.separator));

        for (String bad : new String[] { "../evil.js", "assets/../../escape.js", "/etc/passwd", "\\windows\\win.ini" }) {
            try {
                OtaUpdateManager.resolveSafeZipTarget(root, bad);
                fail("Expected Zip Slip rejection for: " + bad);
            } catch (IOException expected) {
                // pass
            }
        }
    }

    @Test
    public void rootSha3_512IsDeterministicRegardlessOfMapOrder() {
        Map<String, String> a = new HashMap<>();
        a.put("index.html", "aaaa");
        a.put("assets/app.js", "bbbb");

        Map<String, String> b = new HashMap<>();
        b.put("assets/app.js", "bbbb");
        b.put("index.html", "aaaa");

        String ha = OtaUpdateManager.computeRootSha3_512(a);
        String hb = OtaUpdateManager.computeRootSha3_512(b);
        assertEquals(128, ha.length());
        assertEquals(ha, hb);
    }

    @Test
    public void blockedCsvHelpersAreIdempotent() {
        String csv = OtaUpdateManager.appendBlockedCsv("", 5);
        assertEquals("5", csv);
        assertTrue(OtaUpdateManager.isBlockedCsv(csv, 5));
        assertFalse(OtaUpdateManager.isBlockedCsv(csv, 6));

        csv = OtaUpdateManager.appendBlockedCsv(csv, 5);
        assertEquals("5", csv);
        csv = OtaUpdateManager.appendBlockedCsv(csv, 7);
        assertEquals("5,7", csv);
        assertTrue(OtaUpdateManager.isBlockedCsv(csv, 7));
    }
}
