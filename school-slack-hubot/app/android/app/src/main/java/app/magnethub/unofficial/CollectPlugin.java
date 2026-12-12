package app.magnethub.unofficial;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;

/**
 * MagnetHub Android の自動収集（読み取り専用）とアプリ内ログイン。
 *
 * ログイン: 公式サイト（Google → Slack → N Lobby）をアプリ内の画面でそのまま表示する。
 *   パスワードは各公式サイトにだけ入力され、MagnetHub は受け取らない・保存しない。
 *   ログイン状態は端末の WebView の Cookie 領域にだけ残り（ログアウトまで維持）、JS 側へは渡さない。
 * 収集: ログイン済みの公式サイトを見えない WebView で開き、同梱の収集スクリプト（PC版と同じ collect.js）で
 *   読み取り、抽出結果（件名・本文など）だけを端末内の MagnetHub 画面へ返す。外部送信なし。
 *   収集スクリプトと結果の受け口は対象サイトのオリジンにだけ置く（WebViewCompat の origin rule）。
 * 送信・リアクション・参加などの操作は実装していない。
 * 個人情報・Cookie・抽出結果はログに出さない。
 */
@CapacitorPlugin(name = "MagnetCollect")
public class CollectPlugin extends Plugin {
    static final String PREFS = "mh_collect";
    static final String P_PENDING = "pending";
    static final String BRIDGE_NAME = "MagnetHubBridge";
    private static final long TICK_MS = 1000L;
    private static final long HEARTBEAT_MS = 30_000L;
    private static final long LOGIN_NEXT_DELAY_MS = 1200L;
    /** ログアウト時に消す公式サイトのオリジン（アプリ自身の保存領域 https://localhost は消さない） */
    static final String[] SERVICE_ORIGINS = {
        "https://accounts.google.com", "https://mail.google.com", "https://app.slack.com",
        "https://n-highschool.slack.com", "https://slack.com", "https://nlobby.nnn.ed.jp"
    };

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, CollectRun> runs = new HashMap<>();
    private LoginFlow login;
    private String collectTemplate;
    private String loginScript;
    private boolean heartbeatOn = false;

    private final Runnable heartbeat = new Runnable() {
        @Override public void run() {
            if (!heartbeatOn) return;
            notifyListeners("heartbeat", new JSObject());
            main.postDelayed(this, HEARTBEAT_MS);
        }
    };

    @Override
    public void load() {
        CookieManager.getInstance().setAcceptCookie(true);
        CollectCheckWorker.schedule(getContext());
        startHeartbeat();
    }

    // ---------------------------------------------------------------- 収集

    private static final class CollectRun {
        final String source;
        final PluginCall call;
        WebView webView;
        long started;
        long oddSince = 0;
        String oddKind = null;
        String stage = "";
        boolean done = false;
        boolean injectOnFinish = false;
        Runnable ticker;
        CollectRun(String source, PluginCall call) { this.source = source; this.call = call; }
    }

    @PluginMethod
    public void fetch(PluginCall call) {
        String source = call.getString("source");
        if (!CollectPolicy.isSource(source)) { call.reject("対応していないソースです", "SOURCE"); return; }
        main.post(() -> startRun(source, call));
    }

    private static JSObject error(String code, String detail) {
        JSObject o = new JSObject();
        o.put("error", code);
        if (detail != null) o.put("detail", detail);
        return o;
    }

    @SuppressLint("SetJavaScriptEnabled")
    private static void configure(WebView wv) {
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportMultipleWindows(false); // window.open は同じ画面で開く（別窓・外部アプリを開かない）
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setUserAgentString(CollectPolicy.desktopUserAgent(s.getUserAgentString()));
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SAFE_BROWSING_ENABLE)) {
            androidx.webkit.WebSettingsCompat.setSafeBrowsingEnabled(s, true);
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true);
    }

    private String asset(String name) throws Exception {
        try (InputStream in = getContext().getAssets().open(name); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    private void startRun(String source, PluginCall call) {
        CollectRun old = runs.get(source);
        if (old != null) finish(old, error("window", "replaced"));
        Activity act = getActivity();
        if (act == null || bridge == null || bridge.getWebView() == null) { call.resolve(error("window", null)); return; }
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            call.resolve(error("window", "webview-old")); // Android System WebView の更新が必要
            return;
        }
        final String script;
        try {
            if (collectTemplate == null) collectTemplate = asset("mh/collect.js");
            script = CollectPolicy.collectScript(collectTemplate, source);
        } catch (Exception e) {
            call.resolve(error("no-script", "asset"));
            return;
        }
        final CollectRun run = new CollectRun(source, call);
        runs.put(source, run);
        WebView wv;
        try {
            wv = new WebView(act);
        } catch (Exception e) {
            runs.remove(source);
            call.resolve(error("window", null));
            return;
        }
        run.webView = wv;
        configure(wv);
        wv.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        wv.setFocusable(false);
        Set<String> rules = CollectPolicy.allowedOriginRules(source);
        try {
            WebViewCompat.addWebMessageListener(wv, BRIDGE_NAME, rules, (view, message, sourceOrigin, isMainFrame, reply) ->
                onCollectMessage(run, message, sourceOrigin, isMainFrame));
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                WebViewCompat.addDocumentStartJavaScript(wv, script, rules);
            } else {
                run.injectOnFinish = true; // 古い WebView: 読み込み完了後に対象サイトでだけ注入
            }
        } catch (Exception e) {
            finish(run, error("window", "bridge"));
            return;
        }
        wv.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // 公式サイトの https ページ以外（アプリ起動リンク等）は開かない
                return !CollectPolicy.loginNavigationAllowed(request.getUrl().toString());
            }
            @SuppressWarnings("deprecation")
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
                // Android 6（API 23）はこちらだけが呼ばれる
                return !CollectPolicy.loginNavigationAllowed(url);
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (run.injectOnFinish && !run.done && CollectPolicy.hostOk(run.source, CollectPolicy.hostOf(url))
                    && "https".equals(Uri.parse(url).getScheme())) {
                    view.evaluateJavascript(script, null);
                }
            }
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                finish(run, error("window", "renderer-gone"));
                return true;
            }
        });
        // 見える状態のまま本体画面の背面に置く（非表示だとタイマーが止まる端末があるため）。操作・読み上げの対象外。
        ViewGroup parent = (ViewGroup) bridge.getWebView().getParent();
        parent.addView(wv, 0, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        run.started = System.currentTimeMillis();
        String url = CollectPolicy.collectUrl(source);
        wv.loadUrl(url);
        run.ticker = new Runnable() {
            @Override public void run() {
                if (run.done) return;
                tick(run);
                if (!run.done) main.postDelayed(this, TICK_MS);
            }
        };
        main.postDelayed(run.ticker, TICK_MS);
    }

    private void tick(CollectRun run) {
        WebView wv = run.webView;
        if (wv == null) { finish(run, error("window", null)); return; }
        // 背面の WebView でタイマーが間引かれても、収集スクリプトの待ちを外から進める（待ち解除のみ）
        wv.evaluateJavascript("window.__mhTick&&window.__mhTick()", null);
        long now = System.currentTimeMillis();
        String kind = CollectPolicy.pageKind(run.source, wv.getUrl());
        if ("ok".equals(kind)) {
            run.oddKind = null;
        } else if (kind.equals(run.oddKind)) {
            long grace = "sso".equals(kind) ? CollectPolicy.SSO_GRACE_MS : CollectPolicy.ODD_GRACE_MS;
            if (now - run.oddSince >= grace) {
                if ("login".equals(kind) || "sso".equals(kind)) {
                    JSObject o = new JSObject();
                    o.put("loginRequired", true);
                    finish(run, o);
                } else {
                    finish(run, error("host", null));
                }
                return;
            }
        } else {
            run.oddKind = kind;
            run.oddSince = now;
        }
        if (now - run.started >= CollectPolicy.COLLECT_TIMEOUT_MS) {
            // 同梱スクリプトから合図が一度も来ていない = スクリプト未実行
            finish(run, error(run.stage.isEmpty() ? "no-script" : "timeout", run.stage.isEmpty() ? null : "stage:" + run.stage));
        }
    }

    private void onCollectMessage(CollectRun run, WebMessageCompat message, Uri sourceOrigin, boolean isMainFrame) {
        if (run.done || !isMainFrame || sourceOrigin == null) return;
        if (!"https".equals(sourceOrigin.getScheme()) || !CollectPolicy.hostOk(run.source, sourceOrigin.getHost())) return;
        String data = message == null ? null : message.getData();
        if (data == null || data.length() > CollectPolicy.MAX_PAYLOAD_CHARS) return;
        try {
            JSONObject m = new JSONObject(data);
            String cmd = m.optString("cmd");
            JSONObject args = m.optJSONObject("args");
            if (args == null || !run.source.equals(args.optString("source"))) return;
            if ("collect_progress".equals(cmd)) {
                String st = args.optString("stage");
                if (CollectPolicy.STAGES.contains(st)) run.stage = st;
            } else if ("collect_result".equals(cmd)) {
                JSONObject payload = args.optJSONObject("payload");
                if (payload == null) return;
                finish(run, new JSObject(payload.toString()));
            }
        } catch (Exception ignored) {
            // 形の違う合図は捨てる（中身はログに出さない）
        }
    }

    private void finish(CollectRun run, JSObject result) {
        if (run.done) return;
        run.done = true;
        if (run.ticker != null) main.removeCallbacks(run.ticker);
        if (runs.get(run.source) == run) runs.remove(run.source);
        WebView wv = run.webView;
        run.webView = null;
        if (wv != null) {
            try {
                ViewGroup p = (ViewGroup) wv.getParent();
                if (p != null) p.removeView(wv);
                wv.stopLoading();
                wv.destroy();
            } catch (Exception ignored) { /* 破棄の失敗は結果に影響させない */ }
        }
        CookieManager.getInstance().flush(); // ログイン状態を端末内に確定して残す
        run.call.resolve(result);
    }

    // ---------------------------------------------------------------- ログイン

    private static final class LoginFlow {
        int step;
        boolean chain;
        View root;
        WebView webView;
        TextView label;
        OnBackPressedCallback back;
        boolean injectOnFinish;
    }

    @PluginMethod
    public void openLogin(PluginCall call) {
        String target = call.getString("target", "google");
        int start = CollectPolicy.loginStart(target);
        if (start < 0) { call.reject("対応していないログイン先です", "TARGET"); return; }
        main.post(() -> {
            try {
                showLogin(start);
                call.resolve();
            } catch (Exception e) {
                call.reject("ログイン画面を開けませんでした", "LOGIN_WINDOW");
            }
        });
    }

    @PluginMethod
    public void closeLogin(PluginCall call) {
        main.post(() -> { closeLoginNow(); call.resolve(); });
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getContext().getResources().getDisplayMetrics());
    }

    private void updateLabel() {
        if (login == null || login.label == null) return;
        String[] names = {"Google", "Slack", "N Lobby"};
        int i = Math.min(login.step, 2);
        login.label.setText((login.chain ? (i + 1) + " / 3　" : "") + names[i] + " の公式ログイン画面です。パスワードは公式サイトにだけ入力され、MagnetHub は受け取りません。");
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void showLogin(int start) throws Exception {
        if (login != null) {
            login.step = start;
            login.chain = start == 0;
            updateLabel();
            login.webView.loadUrl(CollectPolicy.LOGIN_URLS.get(start));
            return;
        }
        Activity act = getActivity();
        if (!(act instanceof AppCompatActivity)) throw new IllegalStateException("activity");
        if (loginScript == null) loginScript = asset("mh/login.js");
        final LoginFlow f = new LoginFlow();
        f.step = start;
        f.chain = start == 0;

        LinearLayout root = new LinearLayout(act);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#0b1512"));
        root.setClickable(true);
        root.setFitsSystemWindows(true);

        LinearLayout bar = new LinearLayout(act);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(14), dp(8), dp(8), dp(8));
        TextView label = new TextView(act);
        label.setTextColor(Color.parseColor("#e8f6f0"));
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        bar.addView(label, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        Button close = new Button(act);
        close.setText("閉じる");
        close.setAllCaps(false);
        close.setOnClickListener(v -> closeLoginNow());
        bar.addView(close, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        WebView wv = new WebView(act);
        configure(wv);
        f.webView = wv;
        f.label = label;
        root.addView(wv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // N Lobby: ログイン画面なら Google ログインを1回押し、ホーム画面の文言が見えたら完了の合図（固定語）だけを返す
        Set<String> nlobby = java.util.Collections.singleton("https://nlobby.nnn.ed.jp");
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(wv, BRIDGE_NAME, nlobby, (view, message, origin, isMainFrame, reply) -> {
                if (login != f || !isMainFrame || origin == null || !"nlobby.nnn.ed.jp".equals(origin.getHost())) return;
                String data = message == null ? null : message.getData();
                if (data == null || data.length() > 200) return;
                try {
                    JSONObject m = new JSONObject(data);
                    JSONObject args = m.optJSONObject("args");
                    if ("login_probe".equals(m.optString("cmd")) && args != null && "logged-in".equals(args.optString("stateName")) && f.step == 2) {
                        advanceLogin(f);
                    }
                } catch (Exception ignored) { /* 形の違う合図は捨てる */ }
            });
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                WebViewCompat.addDocumentStartJavaScript(wv, loginScript, nlobby);
            } else {
                f.injectOnFinish = true;
            }
        }
        wv.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !CollectPolicy.loginNavigationAllowed(request.getUrl().toString());
            }
            @SuppressWarnings("deprecation")
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return !CollectPolicy.loginNavigationAllowed(url);
            }
            @Override public void onPageStarted(WebView view, String url, Bitmap favicon) { checkLoginUrl(f, url); }
            @Override public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) { checkLoginUrl(f, url); }
            @Override public void onPageFinished(WebView view, String url) {
                checkLoginUrl(f, url);
                if (f.injectOnFinish && "nlobby.nnn.ed.jp".equals(CollectPolicy.hostOf(url))) view.evaluateJavascript(loginScript, null);
            }
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (login == f) closeLoginNow();
                return true;
            }
        });
        f.back = new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (login != f) return;
                if (f.webView.canGoBack()) f.webView.goBack(); else closeLoginNow();
            }
        };
        ((AppCompatActivity) act).getOnBackPressedDispatcher().addCallback((AppCompatActivity) act, f.back);
        ViewGroup content = (ViewGroup) act.findViewById(android.R.id.content);
        content.addView(root, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        f.root = root;
        login = f;
        updateLabel();
        wv.loadUrl(CollectPolicy.LOGIN_URLS.get(start));
    }

    private void checkLoginUrl(LoginFlow f, String url) {
        if (login != f || f.step >= 2) return;
        if (CollectPolicy.loginStepDone(f.step, url)) advanceLogin(f);
    }

    private void advanceLogin(LoginFlow f) {
        int done = f.step;
        if (done >= 3) return;
        f.step = done + 1;
        CookieManager.getInstance().flush();
        JSObject ev = new JSObject();
        ev.put("target", CollectPolicy.LOGIN_NAMES.get(done));
        ev.put("done", true);
        notifyListeners("loginStep", ev);
        final int next = done + 1;
        main.postDelayed(() -> {
            if (login != f) return;
            if (f.chain && next < 3) { updateLabel(); f.webView.loadUrl(CollectPolicy.LOGIN_URLS.get(next)); }
            else closeLoginNow();
        }, LOGIN_NEXT_DELAY_MS);
    }

    private void closeLoginNow() {
        LoginFlow f = login;
        if (f == null) return;
        login = null;
        try {
            if (f.back != null) f.back.remove();
            if (f.root != null && f.root.getParent() instanceof ViewGroup) ((ViewGroup) f.root.getParent()).removeView(f.root);
            if (f.webView != null) { f.webView.stopLoading(); f.webView.destroy(); }
        } catch (Exception ignored) { /* 破棄の失敗は無視 */ }
        CookieManager.getInstance().flush();
        JSObject ev = new JSObject();
        if (f.step < 3) ev.put("next", CollectPolicy.LOGIN_NAMES.get(f.step));
        notifyListeners("loginClosed", ev);
    }

    // ---------------------------------------------------------------- 定期・ログアウト

    /** 定期実行（WorkManager）が残した「要チェック」フラグを消費する。フラグ以外の情報は持たない。 */
    @PluginMethod
    public void consumePendingCheck(PluginCall call) {
        SharedPreferences p = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        boolean pending = p.getBoolean(P_PENDING, false);
        if (pending) p.edit().putBoolean(P_PENDING, false).apply();
        JSObject ret = new JSObject();
        ret.put("pending", pending);
        call.resolve(ret);
    }

    /** ログアウト: 公式サイトのログイン状態（Cookie・サイトの保存領域）を端末から消す。アプリ自身のデータは消さない。 */
    @PluginMethod
    public void clearWebSession(PluginCall call) {
        main.post(() -> {
            for (CollectRun r : new ArrayList<>(runs.values())) finish(r, error("window", "logout"));
            closeLoginNow();
            WebStorage ws = WebStorage.getInstance();
            for (String o : SERVICE_ORIGINS) ws.deleteOrigin(o);
            CookieManager cm = CookieManager.getInstance();
            cm.removeAllCookies(ok -> { cm.flush(); call.resolve(); });
        });
    }

    private void startHeartbeat() {
        if (heartbeatOn) return;
        heartbeatOn = true;
        main.postDelayed(heartbeat, HEARTBEAT_MS);
    }

    private void stopHeartbeat() {
        heartbeatOn = false;
        main.removeCallbacks(heartbeat);
    }

    @Override
    protected void handleOnResume() { startHeartbeat(); }

    @Override
    protected void handleOnPause() {
        stopHeartbeat();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void handleOnDestroy() {
        stopHeartbeat();
        for (CollectRun r : new ArrayList<>(runs.values())) finish(r, error("window", "closed"));
        closeLoginNow();
    }
}
