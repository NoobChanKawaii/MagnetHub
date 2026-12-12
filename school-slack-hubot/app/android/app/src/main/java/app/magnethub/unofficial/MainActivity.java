package app.magnethub.unofficial;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

/**
 * MagnetHub Android（非公式・読み取り専用）。
 * - MagnetKeyVault: データ鍵を Android Keystore で保管（KeyVaultPlugin）
 * - MagnetCollect:  アプリ内ログインと自動収集（CollectPlugin）
 * - MagnetUpdater:  署名済みの画面一式の自動更新（UpdaterPlugin）
 * 本体画面の通信は GuardedWebViewClient で許可先だけに絞る。
 */
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(KeyVaultPlugin.class);
        registerPlugin(CollectPlugin.class);
        registerPlugin(UpdaterPlugin.class);
        // 自動更新で入れ替えた画面一式が起動できなかった場合は同梱版へ戻す（Capacitor が読む前に判定）
        UpdateState.beforeBoot(this);
        super.onCreate(savedInstanceState);
        if (bridge != null) bridge.setWebViewClient(new GuardedWebViewClient(bridge));
    }
}
