package app.magnethub.unofficial;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * データ鍵（AES-256-GCM 用、JS の SecureStore が作る）を Android Keystore の鍵（KEK）で包んで保管する。
 * - KEK は AndroidKeyStore 内で生成し、端末外へ出せない（取り出し不可）。
 * - 保存するのは「KEK で暗号化したデータ鍵」だけ（平文の鍵はファイルに置かない）。
 * - 安全領域が使えなければ失敗を返す（平文保存へのフォールバックはしない）。
 * - 鍵・暗号文はログに出さない。
 */
@CapacitorPlugin(name = "MagnetKeyVault")
public class KeyVaultPlugin extends Plugin {
    static final String KEYSTORE = "AndroidKeyStore";
    static final String KEK_ALIAS = "magnethub_data_kek_v1";
    static final String PREFS = "mh_key_vault";
    private static final String P_IV = "iv";
    private static final String P_CT = "ct";
    private static final int GCM_TAG_BITS = 128;

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static SecretKey kek(boolean create) throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(KEK_ALIAS)) {
            KeyStore.Entry e = ks.getEntry(KEK_ALIAS, null);
            if (e instanceof KeyStore.SecretKeyEntry) return ((KeyStore.SecretKeyEntry) e).getSecretKey();
        }
        if (!create) return null;
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        kg.init(new KeyGenParameterSpec.Builder(KEK_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build());
        return kg.generateKey();
    }

    @PluginMethod
    public void load(PluginCall call) {
        try {
            String iv = prefs().getString(P_IV, null), ct = prefs().getString(P_CT, null);
            JSObject ret = new JSObject();
            if (iv == null || ct == null) { call.resolve(ret); return; } // 未保存 = key なし
            SecretKey k = kek(false);
            if (k == null) { call.reject("安全領域の鍵がありません", "VAULT_MISSING"); return; }
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, k, new GCMParameterSpec(GCM_TAG_BITS, Base64.decode(iv, Base64.NO_WRAP)));
            byte[] plain = c.doFinal(Base64.decode(ct, Base64.NO_WRAP));
            ret.put("key", new String(plain, StandardCharsets.UTF_8));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("安全領域から鍵を読み込めません", "VAULT_LOAD");
        }
    }

    @PluginMethod
    public void save(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty() || key.length() > 256) { call.reject("鍵の形式が正しくありません", "VAULT_ARG"); return; }
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, kek(true));
            byte[] ct = c.doFinal(key.getBytes(StandardCharsets.UTF_8));
            boolean ok = prefs().edit()
                .putString(P_IV, Base64.encodeToString(c.getIV(), Base64.NO_WRAP))
                .putString(P_CT, Base64.encodeToString(ct, Base64.NO_WRAP))
                .commit();
            if (!ok) { call.reject("安全領域に鍵を保存できません", "VAULT_SAVE"); return; }
            call.resolve();
        } catch (Exception e) {
            call.reject("安全領域に鍵を保存できません", "VAULT_SAVE");
        }
    }

    @PluginMethod
    public void destroy(PluginCall call) {
        try {
            prefs().edit().clear().commit();
            KeyStore ks = KeyStore.getInstance(KEYSTORE);
            ks.load(null);
            if (ks.containsAlias(KEK_ALIAS)) ks.deleteEntry(KEK_ALIAS);
            call.resolve();
        } catch (Exception e) {
            call.reject("安全領域の鍵を削除できません", "VAULT_DESTROY");
        }
    }
}
