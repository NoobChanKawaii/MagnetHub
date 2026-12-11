// データ鍵の取得インターフェース（SecureStore の keyProvider）。鍵の実体は OS 安全領域にのみ保管する。
//   Android: Android Keystore（ネイティブ MagnetKeyVault プラグインが KEK で包んで保管）
//   PC:      Windows DPAPI / macOS Keychain（ホスト側 vault を注入する抽象化。実装はホスト層）
// 方針: 安全領域が無ければ失敗させる（平文や localStorage への鍵保存にフォールバックしない）。
// 鍵はログ・例外メッセージ・ファイルに出さない。JS 内では取り出し不可（extractable:false）の CryptoKey として保持。
import { importKeyRaw, exportKeyRaw, SecureStoreError } from './secure-store.js';

export class KeyVaultUnavailableError extends SecureStoreError {}

/**
 * vault: { load(): Promise<string|null>, save(b64: string): Promise<void>, destroy(): Promise<void> }
 * 生鍵（base64）を受け渡すだけの最小インターフェース。どの OS 安全領域でもこれを実装すればよい。
 */
export function createKeyProvider(vault) {
  if (!vault || ['load', 'save', 'destroy'].some(m => typeof vault[m] !== 'function')) {
    throw new KeyVaultUnavailableError('鍵の安全領域（Keystore/DPAPI/Keychain）がありません');
  }
  return {
    async load() {
      let b64;
      try { b64 = await vault.load(); } catch { throw new SecureStoreError('安全領域から鍵を読み込めません'); }
      return b64 ? importKeyRaw(b64) : null;
    },
    async save(key) {
      // 生成直後の鍵だけ一度 export して安全領域に渡す。以後は非取り出し鍵で読み直す。
      try { await vault.save(await exportKeyRaw(key)); }
      catch { throw new SecureStoreError('安全領域に鍵を保存できません'); }
    },
    async destroy() {
      try { await vault.destroy(); } catch { throw new SecureStoreError('安全領域の鍵を削除できません'); }
    },
  };
}

/** Android: Capacitor ネイティブプラグイン MagnetKeyVault（KeyVaultPlugin.java）。 */
export function androidKeystoreVault(cap = globalThis.Capacitor) {
  if (!cap || cap.getPlatform?.() !== 'android') return null;
  const p = cap.registerPlugin?.('MagnetKeyVault') ?? cap.Plugins?.MagnetKeyVault;
  if (!p) return null;
  return {
    load: async () => (await p.load())?.key ?? null,
    save: (key) => p.save({ key }),
    destroy: () => p.destroy(),
  };
}

/**
 * PC: ホスト（Electron preload / Tauri 等）が DPAPI（Windows）や Keychain（macOS）で実装した vault を
 * globalThis.magnetHubHost.keyVault として注入する想定。{load, save, destroy} を満たすものだけ受け付ける。
 */
export function pcHostVault(host = globalThis.magnetHubHost) {
  const v = host?.keyVault;
  if (!v || !['dpapi', 'keychain'].includes(v.kind)) return null;
  return v;
}

/** 実行環境に応じた OS 安全領域の keyProvider。無ければ KeyVaultUnavailableError。 */
export function platformKeyProvider(env = globalThis) {
  return createKeyProvider(androidKeystoreVault(env.Capacitor) ?? pcHostVault(env.magnetHubHost));
}
