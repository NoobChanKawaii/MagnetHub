package app.magnethub.unofficial;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Android の自動更新（画面ファイル一式の入れ替え）の判定（Android 依存なしの純ロジック。JUnit で検証する）。
 * 署名（Ed25519）の検証は画面側（src/android-updater.js）。ここでは取得先・形式・SHA-256 を二重に確かめる。
 */
public final class UpdatePolicy {
    private UpdatePolicy() {}

    public static final long MAX_DOWNLOAD_BYTES = 64L * 1024 * 1024;
    private static final Pattern VERSION = Pattern.compile("^\\d{1,6}(\\.\\d{1,6}){0,3}$");
    private static final Pattern SHA256 = Pattern.compile("^[0-9a-f]{64}$");
    private static final String[] PREFIXES = {
        "https://github.com/NoobChanKawaii/MagnetHub/",
        "https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/",
    };

    public static boolean versionOk(String v) { return v != null && VERSION.matcher(v).matches(); }
    public static boolean sha256Ok(String s) { return s != null && SHA256.matcher(s).matches(); }

    /** 取得の開始 URL は配布リポジトリのみ（PC版 zipUrlAllowed と同じ） */
    public static boolean zipUrlAllowed(String url) {
        if (url == null || url.contains("..") || url.contains("@")) return false;
        for (String p : PREFIXES) if (url.startsWith(p)) return true;
        return false;
    }

    /** リダイレクト後の最終取得先（GitHub Releases は objects/release-assets へ転送される） */
    public static boolean finalUrlAllowed(String url) {
        try {
            URI u = new URI(url);
            if (!"https".equalsIgnoreCase(u.getScheme()) || u.getRawUserInfo() != null) return false;
            String h = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
            if (h.equals("github.com") || h.equals("raw.githubusercontent.com")) return zipUrlAllowed(url);
            return h.equals("objects.githubusercontent.com") || h.equals("release-assets.githubusercontent.com");
        } catch (Exception e) {
            return false;
        }
    }

    public static boolean versionGt(String a, String b) {
        String[] pa = String.valueOf(a).split("\\."), pb = String.valueOf(b).split("\\.");
        for (int i = 0; i < Math.max(pa.length, pb.length); i++) {
            long x = i < pa.length ? parse(pa[i]) : 0, y = i < pb.length ? parse(pb[i]) : 0;
            if (x != y) return x > y;
        }
        return false;
    }

    private static long parse(String s) {
        try { return Long.parseLong(s); } catch (NumberFormatException e) { return 0; }
    }

    public static String sha256Hex(InputStream in) throws IOException {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
            StringBuilder sb = new StringBuilder();
            for (byte b : md.digest()) sb.append(String.format(Locale.ROOT, "%02x", b));
            return sb.toString();
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IOException("sha256");
        }
    }

    public static String sha256Hex(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) { return sha256Hex(in); }
    }

    /** 入れ替え先の画面一式として最低限の形か（index.html と端末内処理の起動部がある） */
    public static boolean bundleLooksValid(File dir) {
        File index = new File(dir, "index.html");
        File boot = new File(dir, "src/boot-web.js");
        File app = new File(dir, "app.js");
        return index.isFile() && boot.isFile() && app.isFile();
    }
}
