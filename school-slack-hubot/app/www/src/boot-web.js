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

// 新しい版の通知だけ（適用は起動ファイル側。個人情報は送らない・manifestのGETのみ）
try {
  const { APP_VERSION, DEFAULT_MANIFEST_URL } = await import('./update-keys.js');
  const m = await (await fetch(DEFAULT_MANIFEST_URL, { credentials: 'omit' })).json();
  const newer = String(m?.version ?? '').split('.').map(Number)
    .some((n, i) => n > (Number(APP_VERSION.split('.')[i]) || 0)
      && String(m.version).split('.').slice(0, i).every((p, j) => Number(p) === (Number(APP_VERSION.split('.')[j]) || 0)));
  if (newer) {
    const bar = document.createElement('div');
    bar.textContent = `MagnetHub の新しい版（v${m.version}）があります。フォルダの「起動-Mac.command」を開くと自動で更新されます。`;
    bar.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:18px;z-index:9999;'
      + 'background:rgba(10,30,22,.92);color:#eafff3;padding:12px 18px;border-radius:999px;'
      + 'font-size:14px;box-shadow:0 8px 30px rgba(0,0,0,.35);cursor:pointer';
    bar.title = 'クリックで閉じる';
    bar.onclick = () => bar.remove();
    document.body.appendChild(bar);
  }
} catch { /* オフライン等は無視 */ }
