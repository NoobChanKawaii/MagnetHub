package app.magnethub.unofficial;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Android の自動更新（画面ファイル一式＝www の入れ替え）。
 * 画面側（src/android-updater.js）が manifest の Ed25519 署名を検証し、ここは
 *   download: 配布リポジトリからの取得と SHA-256 計算（大きなデータを画面へ渡さない）
 *   apply:    署名済み SHA-256 との再照合 → 安全な展開 → 次の読み込みから新しい画面一式を使う
 * を行う。APK 本体は入れ替えない（Android は利用者の確認なしにアプリ本体を更新できないため）。
 * 個人情報は送らない（GET のみ）。エラーは固定コードだけを返す。
 */
@CapacitorPlugin(name = "MagnetUpdater")
public class UpdaterPlugin extends Plugin {
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());

    private File zipFile() { return new File(getContext().getCacheDir(), "mh-update.zip"); }

    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        if (!UpdatePolicy.zipUrlAllowed(url)) { call.reject("zip-url", "zip-url"); return; }
        io.execute(() -> {
            HttpURLConnection c = null;
            File out = zipFile();
            try {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(true);
                c.setConnectTimeout(30_000);
                c.setReadTimeout(60_000);
                c.setRequestProperty("Cache-Control", "no-cache");
                int code = c.getResponseCode();
                if (code != 200 || !UpdatePolicy.finalUrlAllowed(c.getURL().toString())) { call.reject("download", "download"); return; }
                long len = c.getContentLengthLong();
                if (len > UpdatePolicy.MAX_DOWNLOAD_BYTES) { call.reject("download", "download"); return; }
                long total = 0;
                try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(out)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        total += n;
                        if (total > UpdatePolicy.MAX_DOWNLOAD_BYTES) throw new java.io.IOException("too-large");
                        os.write(buf, 0, n);
                    }
                }
                JSObject ret = new JSObject();
                ret.put("sha256", UpdatePolicy.sha256Hex(out));
                ret.put("size", total);
                call.resolve(ret);
            } catch (Exception e) {
                //noinspection ResultOfMethodCallIgnored
                out.delete();
                call.reject("download", "download");
            } finally {
                if (c != null) c.disconnect();
            }
        });
    }

    @PluginMethod
    public void apply(PluginCall call) {
        String version = call.getString("version");
        String sha256 = call.getString("sha256");
        if (!UpdatePolicy.versionOk(version) || !UpdatePolicy.sha256Ok(sha256)) { call.reject("apply", "apply"); return; }
        io.execute(() -> {
            Context ctx = getContext();
            File zip = zipFile();
            File root = UpdateState.root(ctx);
            File tmp = new File(root, "v" + version + ".tmp");
            File dest = new File(root, "v" + version);
            try {
                if (!zip.isFile() || !sha256.equals(UpdatePolicy.sha256Hex(zip))) { call.reject("sha256", "sha256"); return; }
                SafeZip.deleteRecursive(tmp);
                if (!tmp.mkdirs()) throw new java.io.IOException("mkdir");
                try (InputStream in = new FileInputStream(zip)) { SafeZip.extract(in, tmp); }
                if (!UpdatePolicy.bundleLooksValid(tmp)) { SafeZip.deleteRecursive(tmp); call.reject("bundle", "bundle"); return; }
                String previous = UpdateState.cap(ctx).getString(UpdateState.CAP_PATH, "");
                SafeZip.deleteRecursive(dest);
                if (!tmp.renameTo(dest)) throw new java.io.IOException("rename");
                //noinspection ResultOfMethodCallIgnored
                zip.delete();
                // 今の版と新しい版以外の古い入れ替え版を片付ける
                File[] olds = root.listFiles();
                if (olds != null) for (File f : olds) {
                    String p = f.getAbsolutePath();
                    if (!p.equals(dest.getAbsolutePath()) && !p.equals(previous)) SafeZip.deleteRecursive(f);
                }
                UpdateState.markApplied(ctx, version, dest.getAbsolutePath());
                JSObject ret = new JSObject();
                ret.put("applied", true);
                call.resolve(ret);
                // 応答を返してから新しい画面一式で読み直す（Capacitor が同じ保存先を次回起動時にも読む）
                main.postDelayed(() -> { if (bridge != null) bridge.setServerBasePath(dest.getAbsolutePath()); }, 300);
            } catch (Exception e) {
                SafeZip.deleteRecursive(tmp);
                call.reject("apply", "apply");
            }
        });
    }

    /** 新しい画面一式が正常に起動できたことを記録する（記録が無いまま2回起動に失敗すると同梱版へ戻す）。 */
    @PluginMethod
    public void confirm(PluginCall call) {
        UpdateState.confirm(getContext());
        call.resolve();
    }

    @PluginMethod
    public void state(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        String v = UpdateState.activeVersion(ctx);
        if (v != null) ret.put("version", v);
        String rb = UpdateState.prefs(ctx).getString(UpdateState.P_ROLLED_BACK, "");
        if (rb != null && !rb.isEmpty()) ret.put("rolledBack", rb);
        call.resolve(ret);
    }

    @Override
    protected void handleOnDestroy() {
        io.shutdown();
    }
}
