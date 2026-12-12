package app.magnethub.unofficial;

import java.net.URI;
import java.util.Locale;

/**
 * アプリ本体の画面（MagnetHub の WebView）から出てよい通信先（Android 依存なしの純ロジック）。
 * 個人情報は端末内のみ・コンシェルジュはローカル絶対のため、本体画面からの通信は次だけに絞る:
 *   - アプリ自身（https://localhost 配下の同梱ファイル）
 *   - 更新確認先（GitHub の MagnetHub 配布リポジトリ）
 *   - 背景映像の配信元（Mixkit）
 * これ以外（外部AI・解析・任意サイト）への fetch/XHR/画像読み込みは WebView の層で遮断する。
 * 公式サイトの収集は別の収集用 WebView で行い、結果は端末内でだけ受け渡す。
 */
public final class NetworkPolicy {
    private NetworkPolicy() {}

    public static final String APP_HOST = "localhost";

    public static boolean isAllowedAppRequest(String url) {
        if (url == null) return false;
        URI u;
        try { u = new URI(url); } catch (Exception e) { return false; }
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        if (scheme.equals("data") || scheme.equals("blob")) return true; // 端末内で作ったデータ
        if (!scheme.equals("https")) return false;
        if (u.getRawUserInfo() != null) return false;
        if (u.getPort() != -1 && u.getPort() != 443) return false;
        String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
        String path = u.getRawPath() == null ? "" : u.getRawPath();
        if (host.equals(APP_HOST)) return true;
        if (host.equals("assets.mixkit.co")) return path.startsWith("/videos/");
        if (host.equals("raw.githubusercontent.com")) return path.startsWith("/NoobChanKawaii/MagnetHub/");
        if (host.equals("github.com")) return path.startsWith("/NoobChanKawaii/MagnetHub/");
        return false;
    }
}
