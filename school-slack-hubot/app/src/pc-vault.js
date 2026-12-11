// PC ホスト層の鍵 vault 実装（差し込み口）。鍵は OS 安全領域のみに保管し、平文ファイルに置かない。
//   macOS: Keychain（security コマンド、generic password）
//   Windows: DPAPI（PowerShell ProtectedData。保管するのは DPAPI 暗号文のみ）
// exec は注入式（テスト用）。実機未確認。失敗時は例外（平文フォールバックなし）。
// 使い方: ホスト側で globalThis.magnetHubHost = { keyVault: createPcVault(...) } として注入する。

const SERVICE = 'MagnetHub';
const ACCOUNT = 'data-key';

export function createMacKeychainVault(exec) {
  return {
    kind: 'keychain',
    async load() {
      try {
        const out = await exec('security', ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w']);
        return out.trim() || null;
      } catch { return null; } // 未登録
    },
    async save(key) {
      await exec('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', ACCOUNT, '-w', key]);
    },
    async destroy() {
      try { await exec('security', ['delete-generic-password', '-s', SERVICE, '-a', ACCOUNT]); } catch { /* 無ければ完了 */ }
    },
  };
}

// cipherPath: DPAPI 暗号文ファイルの置き場所（ホストが決める。平文鍵は書かない）
export function createWindowsDpapiVault(exec, cipherPath) {
  if (!cipherPath) throw new Error('DPAPI暗号文の置き場所が必要です');
  const ps = (script, input) => exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], input);
  const head = "Add-Type -AssemblyName System.Security; $p='" + cipherPath.replace(/'/g, "''") + "';";
  return {
    kind: 'dpapi',
    async load() {
      const out = await ps(head + "if(!(Test-Path $p)){exit 0}; $c=[IO.File]::ReadAllBytes($p); $b=[Security.Cryptography.ProtectedData]::Unprotect($c,$null,'CurrentUser'); [Console]::Out.Write([Convert]::ToBase64String($b))");
      return out.trim() || null;
    },
    async save(key) {
      // 鍵は stdin 経由（引数・ログに出さない）
      await ps(head + "$k=[Console]::In.ReadToEnd().Trim(); $b=[Convert]::FromBase64String($k); $c=[Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'); [IO.File]::WriteAllBytes($p,$c)", key);
    },
    async destroy() {
      await ps(head + "if(Test-Path $p){Remove-Item -Force $p}");
    },
  };
}

/** platform: 'darwin'|'win32'。exec(file,args,input?) => Promise<string>（stdout）。 */
export function createPcVault({ platform, exec, cipherPath } = {}) {
  if (typeof exec !== 'function') throw new Error('exec が必要です');
  if (platform === 'darwin') return createMacKeychainVault(exec);
  if (platform === 'win32') return createWindowsDpapiVault(exec, cipherPath);
  throw new Error('対応していないOSです（鍵の安全領域がありません）');
}
