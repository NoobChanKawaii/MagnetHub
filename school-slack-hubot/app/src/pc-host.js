// Tauri PC版ホスト結線: Rust側 vault コマンド（Keychain/DPAPI）を
// key-provider.js が受け付ける globalThis.magnetHubHost.keyVault 形で注入する。
// Tauri でない環境では何もしない（Android/ブラウザは従来通り）。鍵はログに出さない。

/** invoke: Tauri の invoke 関数（テスト注入用）。kind は 'keychain'|'dpapi' のみ受け付ける。 */
export async function installTauriHost(env = globalThis, invoke = env.__TAURI__?.core?.invoke) {
  if (typeof invoke !== 'function' || env.magnetHubHost?.keyVault) return false;
  let kind;
  try { kind = await invoke('vault_kind'); } catch { return false; }
  if (!['keychain', 'dpapi'].includes(kind)) return false; // 安全領域なし → 起動失敗させる
  env.magnetHubHost = {
    ...(env.magnetHubHost ?? {}),
    keyVault: {
      kind,
      load: async () => (await invoke('vault_load')) ?? null,
      save: (key) => invoke('vault_save', { key }),
      destroy: () => invoke('vault_destroy'),
    },
  };
  return true;
}
