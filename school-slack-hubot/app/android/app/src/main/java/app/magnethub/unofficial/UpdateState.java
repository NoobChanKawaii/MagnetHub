package app.magnethub.unofficial;

import android.content.Context;
import android.content.SharedPreferences;

import java.io.File;

/**
 * 自動更新で入れ替えた画面一式の状態。Capacitor が起動時に読む保存先（CapWebViewSettings / serverBasePath）を使う。
 * 新しい画面一式が起動を確かめる（confirm）前に2回起動に失敗したら、同梱の版へ自動で戻す。
 */
public final class UpdateState {
    private UpdateState() {}

    static final String PREFS = "mh_update";
    static final String CAP_PREFS = com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME;
    static final String CAP_PATH = com.getcapacitor.plugin.WebView.CAP_SERVER_PATH;
    static final String P_VERSION = "version";
    static final String P_PENDING = "pendingConfirm";
    static final String P_ATTEMPTS = "bootAttempts";
    static final String P_ROLLED_BACK = "rolledBack";

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
    static SharedPreferences cap(Context c) { return c.getSharedPreferences(CAP_PREFS, Context.MODE_PRIVATE); }

    static File root(Context c) { return new File(c.getFilesDir(), "mh-web"); }

    /** MainActivity の super.onCreate（Capacitor の読み込み）より前に呼ぶ。 */
    static void beforeBoot(Context c) {
        SharedPreferences p = prefs(c);
        if (!p.getBoolean(P_PENDING, false)) return;
        int attempts = p.getInt(P_ATTEMPTS, 0);
        if (attempts >= 1) {
            rollback(c, p.getString(P_VERSION, ""));
        } else {
            p.edit().putInt(P_ATTEMPTS, attempts + 1).commit();
        }
    }

    static void rollback(Context c, String version) {
        cap(c).edit().putString(CAP_PATH, "").commit();
        prefs(c).edit().putBoolean(P_PENDING, false).putInt(P_ATTEMPTS, 0).remove(P_VERSION)
            .putString(P_ROLLED_BACK, version == null ? "" : version).commit();
    }

    static void markApplied(Context c, String version, String path) {
        cap(c).edit().putString(CAP_PATH, path).commit();
        prefs(c).edit().putString(P_VERSION, version).putBoolean(P_PENDING, true).putInt(P_ATTEMPTS, 0).remove(P_ROLLED_BACK).commit();
    }

    static void confirm(Context c) {
        prefs(c).edit().putBoolean(P_PENDING, false).putInt(P_ATTEMPTS, 0).commit();
    }

    /** 今動いている入れ替え版（無ければ null＝同梱の版） */
    static String activeVersion(Context c) {
        String path = cap(c).getString(CAP_PATH, "");
        if (path == null || path.isEmpty() || !new File(path).isDirectory()) return null;
        return prefs(c).getString(P_VERSION, null);
    }
}
