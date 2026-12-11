// WebView 用エントリ（index.html から type="module" で読む）。端末内処理を初期化してから既存の app.js を読み込む。
import { bootApp, showLoginGate, lockAppScreen, unlockAppScreen, startAutoCollect } from './boot.js';
import { installTauriHost } from './pc-host.js';
import { LOGIN_GATE_EVERY_LAUNCH } from './session.js';

lockAppScreen(); // 最初は専用ログイン画面のみ（ダッシュボードを先に出さない）
try {
  await installTauriHost(); // PC版(Tauri)のみ Keychain/DPAPI vault を注入
  const { api, check } = await bootApp();
  const r = await api.handle('/api/session', { method: 'GET' });
  const fresh = !r?.session;
  // リリース版: ログイン済みならログイン画面を出さずダッシュボード直行（未ログイン時のみ専用ログイン画面）
  if (fresh || LOGIN_GATE_EVERY_LAUNCH) await showLoginGate(api, globalThis);
  else unlockAppScreen();
  // ログイン直後（または起動時）に即時1回＋定期チェックを開始。結果は magnethub:collected で画面へ
  const auto = startAutoCollect(check, globalThis, { reason: fresh ? 'login' : 'app-open' });
  // アプリ内ログイン窓で Slack / N Lobby のログインが終わったら、その場でもう1回収集
  globalThis.__TAURI__?.event?.listen?.('mh-login-step', (e) => { if (e?.payload?.target !== 'google') auto.runNow('login-step'); });
} catch (e) {
  // 鍵・個人情報を含めない（エラー種別だけ）
  console.warn('MagnetHub: 端末内処理を開始できません', e?.name ?? 'Error');
  const d = document.createElement('div'); d.className = 'login-gate';
  d.innerHTML = '<section class="card" style="width:min(440px,94vw)"><div class="card-b"><p class="note">起動に失敗しました。アプリを再起動してください。</p></div></section>';
  document.body.appendChild(d);
}
const s = document.createElement('script');
s.src = './app.js';
document.body.appendChild(s);

// アプリ単体自動更新: 起動時に確認し、署名・ハッシュ検証済みの新版があれば
// そのまま入れ替えて再起動する（コマンド実行・再ダウンロード不要。個人情報は送らない）。
try {
  const { checkAndApplyAppUpdate } = await import('./app-updater.js');
  const showBar = (text) => {
    const bar = document.createElement('div');
    bar.textContent = text;
    bar.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:18px;z-index:9999;'
      + 'background:rgba(10,30,22,.92);color:#eafff3;padding:12px 18px;border-radius:999px;'
      + 'font-size:14px;box-shadow:0 8px 30px rgba(0,0,0,.35)';
    document.body.appendChild(bar);
    return bar;
  };
  let bar = null;
  const r = await checkAndApplyAppUpdate({
    onStatus: (v) => { bar = showBar(`MagnetHub の新しい版（v${v}）に更新しています…自動で再起動します。`); },
  });
  // 失敗・未対応は必ず表示を変えて閉じられるようにする（「更新しています…」のまま止めない）
  if (r.status !== 'applying' && (bar || r.version)) {
    bar = bar || showBar('');
    bar.textContent = r.status === 'error'
      ? `MagnetHub の更新に失敗しました（v${r.version ?? '?'}）。次回起動時に再試行します。クリックで閉じる`
      : `MagnetHub の新しい版（v${r.version}）があります。クリックで閉じる`;
    bar.style.cursor = 'pointer'; bar.title = 'クリックで閉じる'; bar.onclick = () => bar.remove();
    setTimeout(() => bar.remove(), 20000);
  }
} catch { /* オフライン等は無視（次回起動時に再試行） */ }
