// Android版（Capacitor）ホスト結線。ネイティブ側（android/app/src/main/java/app/magnethub/unofficial/）の
//   MagnetCollect（CollectPlugin.java）: アプリ内ログイン・自動収集・定期の印・ログアウト時のログイン状態削除
//   MagnetUpdater（UpdaterPlugin.java）: 署名済み画面一式の自動更新
// を画面側から使うための小さな口。Android でなければ何もしない（PC/ブラウザは従来通り）。
// 認証情報・Cookie はここに来ない。個人情報をログに出さない。

/** Capacitor の Android 実行環境か */
export function isAndroid(env = globalThis) {
  try { return env.Capacitor?.getPlatform?.() === 'android'; } catch { return false; }
}

/** 登録済みネイティブプラグイン（無ければ null） */
export function androidPlugin(name, env = globalThis) {
  if (!isAndroid(env)) return null;
  const cap = env.Capacitor;
  try { return cap.registerPlugin?.(name) ?? cap.Plugins?.[name] ?? null; } catch { return cap.Plugins?.[name] ?? null; }
}

/** ネイティブのイベント購読。戻り値は解除関数（の Promise）。購読できなければ null。 */
export function androidListen(name, cb, env = globalThis, pluginName = 'MagnetCollect') {
  const p = androidPlugin(pluginName, env);
  if (typeof p?.addListener !== 'function') return null;
  try {
    return Promise.resolve(p.addListener(name, (data) => cb(data ?? {})))
      .then((h) => () => { try { h?.remove?.(); } catch { /* 無視 */ } })
      .catch(() => null);
  } catch { return null; }
}

/** アプリ内の公式ログイン画面を開く（Google → Slack → N Lobby の順）。開けたら true。 */
export async function androidOpenLogin(target = 'google', env = globalThis) {
  const p = androidPlugin('MagnetCollect', env);
  if (typeof p?.openLogin !== 'function') return false;
  try { await p.openLogin({ target }); return true; } catch { return false; }
}

/** ログアウト時: 公式サイトのログイン状態（Cookie 等）を端末から消す。アプリ自身のデータは消さない。 */
export async function androidClearWebSession(env = globalThis) {
  const p = androidPlugin('MagnetCollect', env);
  if (typeof p?.clearWebSession !== 'function') return false;
  try { await p.clearWebSession(); return true; } catch { return false; }
}
