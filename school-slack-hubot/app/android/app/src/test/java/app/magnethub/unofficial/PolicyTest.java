package app.magnethub.unofficial;

import static org.junit.Assert.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.Test;

/** Android版ネイティブの純粋な判定部分（端末なしで動く）。PC版 main.rs と同じ判定であることも確かめる。 */
public class PolicyTest {

    @Test public void collectTargetsMatchDesktop() {
        assertEquals("https://mail.google.com/mail/u/0/", CollectPolicy.collectUrl("gmail"));
        assertEquals("https://app.slack.com/client/", CollectPolicy.collectUrl("slack"));
        assertEquals("https://nlobby.nnn.ed.jp/news", CollectPolicy.collectUrl("nlobby"));
        assertNull(CollectPolicy.collectUrl("evil"));
        assertTrue(CollectPolicy.hostOk("slack", "n-highschool.slack.com"));
        assertFalse(CollectPolicy.hostOk("slack", "slack.com.evil.example"));
        assertFalse(CollectPolicy.hostOk("gmail", "accounts.google.com"));
        assertTrue(CollectPolicy.hostOk("nlobby", "NLOBBY.NNN.ED.JP"));
    }

    @Test public void pageKindMatchesDesktop() {
        assertEquals("ok", CollectPolicy.pageKind("gmail", "about:blank"));
        assertEquals("ok", CollectPolicy.pageKind("gmail", "https://mail.google.com/mail/u/0/#inbox"));
        assertEquals("login", CollectPolicy.pageKind("gmail", "https://accounts.google.com/v3/signin/identifier"));
        assertEquals("login", CollectPolicy.pageKind("gmail", "https://workspace.google.com/intl/ja/gmail/"));
        assertEquals("sso", CollectPolicy.pageKind("nlobby", "https://accounts.google.com/o/oauth2/auth"));
        assertEquals("login", CollectPolicy.pageKind("slack", "https://slack.com/signin"));
        assertEquals("login", CollectPolicy.pageKind("slack", "https://n-highschool.slack.com/sign_in_with_password"));
        assertEquals("host", CollectPolicy.pageKind("slack", "https://example.com/"));
        assertEquals("host", CollectPolicy.pageKind("nlobby", "http://nlobby.nnn.ed.jp/news"));
    }

    @Test public void loginChain() {
        assertEquals(0, CollectPolicy.loginStart("google"));
        assertEquals(1, CollectPolicy.loginStart("slack"));
        assertEquals(2, CollectPolicy.loginStart("nlobby"));
        assertEquals(-1, CollectPolicy.loginStart("x"));
        assertTrue(CollectPolicy.loginStepDone(0, "https://mail.google.com/mail/u/0/"));
        assertFalse(CollectPolicy.loginStepDone(0, "https://accounts.google.com/"));
        assertTrue(CollectPolicy.loginStepDone(1, "https://app.slack.com/client/T123"));
        assertFalse(CollectPolicy.loginStepDone(1, "https://n-highschool.slack.com/"));
        assertFalse(CollectPolicy.loginStepDone(2, "https://nlobby.nnn.ed.jp/"));
        assertTrue(CollectPolicy.loginNavigationAllowed("https://accounts.google.com/"));
        assertFalse(CollectPolicy.loginNavigationAllowed("intent://open#Intent;end"));
        assertFalse(CollectPolicy.loginNavigationAllowed("slack://open"));
        assertFalse(CollectPolicy.loginNavigationAllowed("http://example.com/"));
    }

    @Test public void userAgentLooksLikeDesktopChrome() {
        String ua = CollectPolicy.desktopUserAgent("Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36");
        assertFalse(ua.contains("wv"));
        assertFalse(ua.contains("Android"));
        assertTrue(ua.contains("Chrome/143"));
        assertTrue(CollectPolicy.desktopUserAgent("x Chrome/150.0.1.2 y").contains("Chrome/150"));
    }

    @Test public void collectScriptFillsSourceOnly() {
        assertEquals("var s='slack';", CollectPolicy.collectScript("var s='__MH_SOURCE__';", "slack"));
    }

    @Test public void appNetworkIsLocalOnly() {
        assertTrue(NetworkPolicy.isAllowedAppRequest("https://localhost/index.html"));
        assertTrue(NetworkPolicy.isAllowedAppRequest("data:image/png;base64,AA=="));
        assertTrue(NetworkPolicy.isAllowedAppRequest("https://assets.mixkit.co/videos/123/123-720.mp4"));
        assertTrue(NetworkPolicy.isAllowedAppRequest("https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/android/manifest.json"));
        assertFalse(NetworkPolicy.isAllowedAppRequest("https://raw.githubusercontent.com/someone/else/main/x.json"));
        assertFalse(NetworkPolicy.isAllowedAppRequest("https://api.openai.com/v1/chat"));
        assertFalse(NetworkPolicy.isAllowedAppRequest("http://assets.mixkit.co/videos/1.mp4"));
        assertFalse(NetworkPolicy.isAllowedAppRequest("https://user@assets.mixkit.co/videos/1.mp4"));
        assertFalse(NetworkPolicy.isAllowedAppRequest("https://assets.mixkit.co:8443/videos/1.mp4"));
        assertFalse(NetworkPolicy.isAllowedAppRequest("https://assets.mixkit.co.evil.example/videos/1.mp4"));
        assertFalse(NetworkPolicy.isAllowedAppRequest("https://mail.google.com/"));
    }

    @Test public void updateUrlsAndVersions() {
        assertTrue(UpdatePolicy.versionOk("44"));
        assertFalse(UpdatePolicy.versionOk("44/../x"));
        assertTrue(UpdatePolicy.sha256Ok(repeat("ab", 32)));
        assertFalse(UpdatePolicy.sha256Ok(repeat("AB", 32)));
        assertTrue(UpdatePolicy.zipUrlAllowed("https://github.com/NoobChanKawaii/MagnetHub/releases/download/v44/www-android.zip"));
        assertFalse(UpdatePolicy.zipUrlAllowed("https://github.com/NoobChanKawaii/MagnetHub/../../evil/x.zip"));
        assertFalse(UpdatePolicy.zipUrlAllowed("https://github.com@evil.example/NoobChanKawaii/MagnetHub/x.zip"));
        assertFalse(UpdatePolicy.zipUrlAllowed("https://example.com/x.zip"));
        assertTrue(UpdatePolicy.finalUrlAllowed("https://release-assets.githubusercontent.com/github-production-release-asset/1"));
        assertFalse(UpdatePolicy.finalUrlAllowed("http://release-assets.githubusercontent.com/x"));
        assertTrue(UpdatePolicy.versionGt("44", "43"));
        assertTrue(UpdatePolicy.versionGt("43.1", "43"));
        assertFalse(UpdatePolicy.versionGt("43", "43"));
        assertFalse(UpdatePolicy.versionGt("9", "43"));
    }

    @Test public void sha256Hex() throws Exception {
        assertEquals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            UpdatePolicy.sha256Hex(new ByteArrayInputStream(new byte[0])));
    }

    @Test public void safeZipExtractsBundleAndRejectsTraversal() throws Exception {
        File dir = Files.createTempDirectory("mhzip").toFile();
        try {
            byte[] good = zip(new String[][] { { "index.html", "<html>" }, { "src/boot-web.js", "x" }, { "app.js", "y" } });
            assertEquals(3, SafeZip.extract(new ByteArrayInputStream(good), new File(dir, "ok")));
            assertTrue(UpdatePolicy.bundleLooksValid(new File(dir, "ok")));
            for (String bad : new String[] { "../evil.js", "/abs.js", "a/../../evil.js", "C:\\evil.js" }) {
                assertFalse(bad, SafeZip.nameOk(bad));
                byte[] z = zip(new String[][] { { bad, "x" } });
                try {
                    SafeZip.extract(new ByteArrayInputStream(z), new File(dir, "bad"));
                    fail("rejected: " + bad);
                } catch (SafeZip.ZipRejected expected) { /* ok */ }
            }
            assertFalse(new File(dir, "evil.js").exists());
            assertFalse(UpdatePolicy.bundleLooksValid(new File(dir, "missing")));
        } finally {
            SafeZip.deleteRecursive(dir);
        }
        assertFalse(dir.exists());
    }

    private static byte[] zip(String[][] entries) throws Exception {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        try (ZipOutputStream z = new ZipOutputStream(bo)) {
            for (String[] e : entries) {
                z.putNextEntry(new ZipEntry(e[0]));
                z.write(e[1].getBytes(StandardCharsets.UTF_8));
                z.closeEntry();
            }
        }
        return bo.toByteArray();
    }

    private static String repeat(String s, int n) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < n; i++) b.append(s);
        return b.toString();
    }
}
