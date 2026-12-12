// WebView 用エントリ（index.html から type="module" で読む）。端末内処理を初期化してから既存の app.js を読み込む。
import { bootApp, showLoginGate, lockAppScreen, unlockAppScreen, startAutoCollect, splashStep, hideSplash } from './boot.js';
import { installTauriHost } from './pc-host.js';
import { LOGIN_GATE_EVERY_LAUNCH } from './session.js';
import { isAndroid, androidListen } from './android-host.js';

// アプリ単体自動更新: 起動直後に（ログイン画面の手前でも）確認し、署名・ハッシュ検証済みの新版があれば
// 入れ替えて再起動する（コマンド実行・再ダウンロード不要。個人情報は送らない）。
// ログイン待ち・収集の後ろに置くと、ログインや収集に不具合がある版から抜け出せないため先に走らせる。
// 失敗時は理由を出して閉じられるようにし、次回起動時に再試行する（「更新しています…」のまま止めない）。
export function showUpdateBar(doc, text) {
  const bar = doc.createElement('div');
  bar.className = 'mh-update-bar';
  bar.setAttribute('role', 'status');
  bar.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:18px;z-index:9999;max-width:min(680px,94vw);'
    + 'background:rgba(10,30,22,.94);color:#eafff3;padding:12px 18px;border-radius:18px;'
    + 'font-size:14px;line-height:1.5;box-shadow:0 8px 30px rgba(0,0,0,.35)';
  bar.textContent = text;
  doc.body.appendChild(bar);
  return bar;
}
/** 結果を表示に反映（テスト可能な純関数部分）。戻り値: 表示文 or null（表示不要） */
import { displayVersion } from './update-keys.js';
export function updateResultText(r) {
  if (!r || r.status === 'applying' || r.status === 'up-to-date') return null;
  if (r.status === 'error') return `MagnetHub の更新に失敗しました${r.version ? `（v${displayVersion(r.version)}）` : ''}: ${r.message || '理由不明'}。次回起動時に再試行します。`;
  if (r.status === 'unsupported' && r.version) return `MagnetHub の新しい版（v${displayVersion(r.version)}）があります。`;
  return null;
}
export async function runAppUpdate(env = globalThis) {
  const doc = env.document;
  let bar = null;
  let r;
  let channel = 'stable';
  try {
    const { checkAndApplyAppUpdate, getUpdateChannel, manifestUrlsForChannel } = await import('./app-updater.js');
    // 更新チャンネルは起動時に1回だけ読む（設定画面での切替は次回起動の確認から有効）
    channel = getUpdateChannel(env.localStorage);
    const onStatus = (v) => { bar = showUpdateBar(doc, `MagnetHub の新しい版（v${displayVersion(v)}${channel === 'beta' ? '・ベータ' : ''}）に更新しています…自動で再起動します。`); };
    if (isAndroid(env)) {
      // Android: 画面ファイル一式を署名・ハッシュ検証して入れ替える（APK本体は入れ替えない）
      const { checkAndApplyAndroidUpdate, androidManifestUrlsForChannel } = await import('./android-updater.js');
      r = await checkAndApplyAndroidUpdate({ ...androidManifestUrlsForChannel(channel), onStatus });
    } else {
      r = await checkAndApplyAppUpdate({ ...manifestUrlsForChannel(channel), onStatus });
    }
  } catch { r = { status: 'error', reason: 'error', message: '更新を確認できませんでした' }; }
  // 診断用に結果の種類だけ残す（個人情報なし）
  try { env.localStorage?.setItem('mh_update_last', JSON.stringify({ at: new Date().toISOString(), status: r.status, reason: r.reason ?? null, version: r.version ?? null, channel })); } catch { /* 無視 */ }
  const text = updateResultText(r);
  if (!text) { if (r.status !== 'applying' && bar) bar.remove(); return r; }
  // 署名・通信の失敗で新版の有無すら分からない時は、利用者の操作が要らないので静かに次回へ
  if (r.status === 'error' && !r.version && !bar) return r;
  bar = bar || showUpdateBar(doc, '');
  bar.textContent = text + ' ';
  if (r.reason === 'app-management' && env.__TAURI__?.core?.invoke) {
    const b = doc.createElement('button');
    b.type = 'button'; b.textContent = '設定を開く';
    b.style.cssText = 'margin-left:8px;padding:4px 10px;border-radius:999px;border:0;cursor:pointer';
    b.onclick = (ev) => { ev.stopPropagation(); env.__TAURI__.core.invoke('open_update_settings').catch(() => {}); };
    bar.appendChild(b);
  }
  const x = doc.createElement('button');
  x.type = 'button'; x.textContent = '閉じる'; x.setAttribute('aria-label', '閉じる');
  x.style.cssText = 'margin-left:8px;padding:4px 10px;border-radius:999px;border:0;cursor:pointer';
  x.onclick = () => bar.remove();
  bar.appendChild(x);
  if (r.reason !== 'app-management') setTimeout(() => bar.remove(), 30000);
  return r;
}

const isEntry = typeof document !== 'undefined' && !globalThis.__MH_NO_AUTOBOOT__;
if (isEntry) {
  const updating = runAppUpdate(globalThis).catch(() => {});
  lockAppScreen(); // 最初は専用ログイン画面のみ（ダッシュボードを先に出さない）
  // v40: 読み込み画面に段階ごとの進み具合を出す（app.js も最初の画面を描き終えるまで続きを出す）
  globalThis.__mhSplashStep = (p, t) => splashStep(p, t, globalThis);
  try {
    splashStep(20, '端末内の鍵を準備しています…');
    await installTauriHost(); // PC版(Tauri)のみ Keychain/DPAPI vault を注入
    splashStep(40, '保存データを開いています…');
    const { api, check } = await bootApp();
    splashStep(55, 'ログイン状態を確認しています…');
    const r = await api.handle('/api/session', { method: 'GET' });
    const fresh = !r?.session;
    // リリース版: ログイン済みならログイン画面を出さずダッシュボード直行（未ログイン時のみ専用ログイン画面）
    if (fresh || LOGIN_GATE_EVERY_LAUNCH) await showLoginGate(api, globalThis);
    else { unlockAppScreen(); splashStep(70, '画面を準備しています…'); }
    // ログイン直後（または起動時）に即時1回＋定期チェックを開始。結果は magnethub:collected で画面へ
    const auto = startAutoCollect(check, globalThis, { reason: fresh ? 'login' : 'app-open' });
    const ev = globalThis.__TAURI__?.event;
    // アプリ内ログイン窓で Slack / N Lobby のログインが終わったら、その場でもう1回収集
    ev?.listen?.('mh-login-step', (e) => { if (e?.payload?.target !== 'google') auto.runNow('login-step'); });
    // ホストの心拍（30秒ごと）: 窓が隠れて WebView のタイマーが止まっても定期チェックを進める
    ev?.listen?.('mh-heartbeat', () => { void auto.scheduler.tickIfDue(); });
    if (isAndroid(globalThis)) {
      // Android: 同じ合図をネイティブ（CollectPlugin.java）から受ける
      androidListen('loginStep', (e) => { if (e?.target !== 'google' && e?.done !== false) auto.runNow('login-step'); });
      androidListen('heartbeat', () => { void auto.scheduler.tickIfDue(); });
      // 新しい画面一式で起動できたことを伝える（伝えないまま2回失敗すると同梱版へ自動で戻る）
      const { confirmAndroidBoot } = await import('./android-updater.js');
      void confirmAndroidBoot();
    }
  } catch (e) {
    // 鍵・個人情報を含めない（エラー種別だけ）
    console.warn('MagnetHub: 端末内処理を開始できません', e?.name ?? 'Error');
    hideSplash(); // v40: 以前は読み込み画面（z-index 400）が失敗表示（200）を14秒間覆っていた
    const d = document.createElement('div'); d.className = 'login-gate';
    d.innerHTML = '<section class="card" style="width:min(440px,94vw)"><div class="card-b"><p class="note">起動に失敗しました。アプリを再起動してください。</p></div></section>';
    document.body.appendChild(d);
  }
  const s = document.createElement('script');
  s.src = './app.js';
  document.body.appendChild(s);
  await updating;
}
