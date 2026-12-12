package app.magnethub.unofficial;

import java.net.URI;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 収集・ログインの判定（Android 依存なしの純ロジック。JUnit で検証する）。
 * PC版 src-tauri/src/main.rs の collect_url / collect_host_ok / collect_page_kind / login_step_done と同じ規則。
 * 読み取り専用: ここで決めるのは「どの公式ページを開くか」と「今どの画面にいるか」だけ。
 */
public final class CollectPolicy {
    private CollectPolicy() {}

    public static final List<String> SOURCES = Collections.unmodifiableList(Arrays.asList("slack", "gmail", "nlobby"));

    /** ログインの順番（Google → Slack → N Lobby）。PC版 LOGIN_NAMES / LOGIN_URLS と同じ。 */
    public static final List<String> LOGIN_NAMES = Collections.unmodifiableList(Arrays.asList("google", "slack", "nlobby"));
    public static final List<String> LOGIN_URLS = Collections.unmodifiableList(Arrays.asList(
        "https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F",
        "https://n-highschool.slack.com/",
        "https://nlobby.nnn.ed.jp/"
    ));

    /** 収集窓の時間切れ（PC版 COLLECT_TIMEOUT_SECS と同じ） */
    public static final long COLLECT_TIMEOUT_MS = 90_000L;
    /** ログイン画面・想定外ページにこの時間留まったら確定（SSO の途中経路は数秒で抜ける） */
    public static final long ODD_GRACE_MS = 10_000L;
    /** N Lobby の Google SSO 途中に留まってよい時間 */
    public static final long SSO_GRACE_MS = 25_000L;
    /** 収集結果（JSON 文字列）の上限。これを超える応答は捨てる */
    public static final int MAX_PAYLOAD_CHARS = 8 * 1024 * 1024;

    /** 収集スクリプトからの進み具合の合図（固定語のみ） */
    public static final Set<String> STAGES = Collections.unmodifiableSet(new LinkedHashSet<>(Arrays.asList("started", "waiting", "extracting", "redirect")));

    public static boolean isSource(String s) { return s != null && SOURCES.contains(s); }

    public static String collectUrl(String source) {
        if ("gmail".equals(source)) return "https://mail.google.com/mail/u/0/";
        // ワークスペース直下は「アプリで開く」中継画面で止まることがあるため、ブラウザ版クライアントを直接開く
        if ("slack".equals(source)) return "https://app.slack.com/client/";
        // お知らせ一覧を直接開く
        if ("nlobby".equals(source)) return "https://nlobby.nnn.ed.jp/news";
        return null;
    }

    public static boolean hostOk(String source, String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        if ("gmail".equals(source)) return h.equals("mail.google.com");
        if ("slack".equals(source)) return h.equals("app.slack.com") || h.endsWith(".slack.com");
        if ("nlobby".equals(source)) return h.equals("nlobby.nnn.ed.jp") || h.endsWith(".nnn.ed.jp");
        return false;
    }

    /** 収集スクリプトを注入・受け付けてよいオリジン（WebViewCompat の origin rule 形式）。 */
    public static Set<String> allowedOriginRules(String source) {
        Set<String> s = new LinkedHashSet<>();
        if ("gmail".equals(source)) s.add("https://mail.google.com");
        if ("slack".equals(source)) { s.add("https://app.slack.com"); s.add("https://*.slack.com"); }
        if ("nlobby".equals(source)) { s.add("https://nlobby.nnn.ed.jp"); s.add("https://*.nnn.ed.jp"); }
        return Collections.unmodifiableSet(s);
    }

    static URI parse(String url) {
        if (url == null) return null;
        try { return new URI(url); } catch (Exception e) { return null; }
    }

    static String hostOf(String url) {
        URI u = parse(url);
        return u == null || u.getHost() == null ? null : u.getHost().toLowerCase(Locale.ROOT);
    }

    public static boolean isLoginPage(String url) {
        URI u = parse(url);
        if (u == null) return false;
        String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
        String p = u.getRawPath() == null ? "" : u.getRawPath().toLowerCase(Locale.ROOT);
        return host.equals("accounts.google.com") || p.contains("signin") || p.contains("sign_in") || p.contains("login");
    }

    /**
     * 収集窓の現在ページ: "ok"（対象サイト／読み込み前） / "sso"（N Lobby の Google SSO 途中）
     * / "login"（ログイン画面） / "host"（想定外ページ）。
     */
    public static String pageKind(String source, String url) {
        URI u = parse(url);
        if (u == null || u.getHost() == null) return "ok"; // about:blank・読み込み前
        String host = u.getHost().toLowerCase(Locale.ROOT);
        if ("https".equalsIgnoreCase(u.getScheme()) && "nlobby".equals(source) && host.equals("accounts.google.com")) return "sso";
        if (isLoginPage(url) || host.equals("slack.com")) return "login";
        if (!"https".equalsIgnoreCase(u.getScheme())) return "host";
        if (hostOk(source, host)) return "ok";
        // Gmail 未ログイン時は Google の案内ページ（workspace.google.com 等）へ飛ぶ
        if ("gmail".equals(source) && (host.equals("google.com") || host.endsWith(".google.com"))) return "login";
        return "host";
    }

    /** 各段階の「ログイン完了」= 公式サイトのログイン後画面に着いたこと。N Lobby は画面テキスト確認で確定する。 */
    public static boolean loginStepDone(int step, String url) {
        URI u = parse(url);
        if (u == null || u.getHost() == null || !"https".equalsIgnoreCase(u.getScheme())) return false;
        String host = u.getHost().toLowerCase(Locale.ROOT);
        String path = u.getRawPath() == null ? "" : u.getRawPath();
        if (step == 0) return host.equals("mail.google.com");
        if (step == 1) return host.equals("app.slack.com") && path.startsWith("/client");
        return false; // N Lobby のログイン画面はパスが / のまま出るため URL では判定しない
    }

    /** ログイン窓で開いてよいページか（https のみ。アプリ起動リンク intent:// slack:// 等は開かない）。 */
    public static boolean loginNavigationAllowed(String url) {
        URI u = parse(url);
        return u != null && "https".equalsIgnoreCase(u.getScheme()) && u.getHost() != null;
    }

    public static int loginStart(String target) {
        return LOGIN_NAMES.indexOf(target);
    }

    /**
     * 埋め込みWebView拒否を避けるため、通常の Chrome（デスクトップ）と同じ UA を名乗る（PC版と同じ方針）。
     * 版数は端末の WebView の実際の Chrome 版を使い、Slack の対応版（143 以上）に満たなければ 143 を名乗る。
     */
    public static final int MIN_CHROME_MAJOR = 143;
    private static final Pattern CHROME_VER = Pattern.compile("Chrome/(\\d+)");

    public static String desktopUserAgent(String webViewUa) {
        int major = MIN_CHROME_MAJOR;
        if (webViewUa != null) {
            Matcher m = CHROME_VER.matcher(webViewUa);
            if (m.find()) {
                try { major = Math.max(MIN_CHROME_MAJOR, Integer.parseInt(m.group(1))); } catch (NumberFormatException ignored) { /* 既定 */ }
            }
        }
        return "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + major + ".0.0.0 Safari/537.36";
    }

    /** 収集スクリプトに埋め込む値。固定の3ソース以外は受け付けない。 */
    public static String collectScript(String template, String source) {
        if (!isSource(source) || template == null) throw new IllegalArgumentException("source");
        return template.replace("__MH_SOURCE__", source);
    }
}
