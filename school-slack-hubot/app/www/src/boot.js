// UI 起動時の最小結線: 鍵（OS 安全領域）→ 暗号化ストア → local-api（pipeline の判定）→ fetch ブリッジ。
// 画面（www/app.js・HTML・CSS）は一切変更しない。外部送信なし。
import { SecureStore } from './secure-store.js';
import { createLocalApi, installFetchBridge, WIPE_CONFIRM, STALE_MS } from './local-api.js';
import { platformKeyProvider } from './key-provider.js';
import { createRunCheck, webviewFetchers, tauriFetchers, consumePendingCheck } from './run-check.js';
import { Scheduler, MIN_INTERVAL_MS } from './scheduler.js';
import { SLACK_WORKSPACE } from './session.js';
import { DISPLAY_VERSION } from './update-keys.js';
import { getUpdateChannel, manifestUrlsForChannel } from './app-updater.js';
import { androidManifestUrlsForChannel } from './android-updater.js';
import { isAndroid, androidOpenLogin, androidListen, androidClearWebSession } from './android-host.js';

/** 暗号文（SecureStore が出す {v,iv,ct} JSON）だけを置く保存領域。鍵はここに置かない。 */
export function webStorageBackend(ls, prefix = 'mh.enc.') {
  if (!ls) throw new Error('保存領域がありません');
  return {
    get: async (k) => ls.getItem(prefix + k),
    set: async (k, v) => { ls.setItem(prefix + k, v); },
    delete: async (k) => { ls.removeItem(prefix + k); },
    keys: async () => {
      const out = [];
      for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k?.startsWith(prefix)) out.push(k.slice(prefix.length)); }
      return out;
    },
  };
}

/**
 * 完全削除（UI から呼ぶ）。利用者の確認ダイアログ必須。データ＋鍵を消し、空の状態で再起動する。
 * 画面デザインを変えないため、ボタンは追加せず window.magnetHub.wipeAll() として公開する。
 */
export async function requestWipe(api, env = globalThis) {
  const ok = typeof env.confirm === 'function' && env.confirm(
    '端末内の全データ（暗号化データと暗号鍵）を完全に削除します。元に戻せません。よろしいですか？');
  if (!ok) return { ok: false, error: 'cancelled' };
  const r = await api.handle('/api/data/wipe', { method: 'POST', body: { confirm: WIPE_CONFIRM } });
  if (r?.ok) { await androidClearWebSession(env); env.location?.reload?.(); }
  return r;
}

/** ログアウト（UI から呼ぶ）。wipe=true で全データと鍵も消す。 */
export async function requestLogout(api, env = globalThis, { wipe = false } = {}) {
  const msg = wipe
    ? 'ログアウトして、端末内の全データと暗号鍵も削除します。元に戻せません。よろしいですか？'
    : 'ログアウトしますか？（端末内のデータは残ります）';
  const ok = typeof env.confirm === 'function' && env.confirm(msg);
  if (!ok) return { ok: false, error: 'cancelled' };
  const r = await api.handle('/api/session/logout', { method: 'POST', body: wipe ? { wipe: true, confirm: WIPE_CONFIRM } : {} });
  // Android: 公式サイトのログイン状態（WebView の Cookie）も端末から消す（ログアウト後に自動で読み取らない）
  if (r?.ok) { await androidClearWebSession(env); env.location?.reload?.(); }
  return r;
}

/** Google公式ログイン画面。continueは*.google.comのみ許可（外部URLだと400 malformed）。
 * Gmailへ戻す形で学校Googleアカウントにログインし、Slack/N LobbyはそのセッションでSSOする。 */
export const GOOGLE_LOGIN_URL = 'https://accounts.google.com/AccountChooser?continue=' +
  encodeURIComponent('https://mail.google.com/mail/');

/** 公式ログイン等をシステムブラウザで開く（通常のサイトのGoogleログインと同じ方式）。
 * Tauri WebViewでは window.open が無効でGoogleも埋め込みログインを拒否するため、ホスト経由で外部ブラウザへ。 */
export async function openExternal(url, env = globalThis) {
  const invoke = env.__TAURI__?.core?.invoke;
  if (typeof invoke === 'function') { try { await invoke('open_external', { url }); return true; } catch { /* 下へ */ } }
  try { return !!env.open?.(url, '_blank', 'noopener'); } catch { return false; }
}

/** ログイン前はダッシュボード等のアプリ画面を出さない（背景＋専用ログイン画面のみ）。 */
export function lockAppScreen(env = globalThis) {
  const doc = env.document; if (!doc?.body) return;
  if (!doc.getElementById?.('mh-login-style')) {
    const st = doc.createElement('style'); st.id = 'mh-login-style';
    st.textContent = 'body.mh-locked .app,body.mh-locked .drawer,body.mh-locked .modal,body.mh-locked .toasts{display:none!important}' +
      '.login-gate{position:fixed;inset:0;z-index:200;display:grid;place-items:center;padding:20px}' +
      '.mh-google-btn{display:flex;align-items:center;justify-content:center;gap:12px;width:100%;padding:13px 16px;border-radius:999px;border:1px solid rgba(0,0,0,.12);background:#fff;color:#1f1f1f;font-size:16px;font-weight:600;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.25)}' +
      '.mh-google-btn:hover{filter:brightness(.97)} .mh-google-btn:active{transform:scale(.98)}';
    (doc.head ?? doc.body).appendChild(st);
  }
  doc.body.classList?.add('mh-locked');
}
/** v40: 読み込み画面の進み具合（段階ごとに進み、後戻りしない）。棒の伸びは transform（合成側）で、
 *  上を流れる光は止まらないので固まって見えない。#mh-splash が無い・消えた後は何もしない。 */
export function splashStep(pct, text, env = globalThis) {
  const doc = env.document, sp = doc?.getElementById?.('mh-splash');
  if (!sp || sp.classList?.contains?.('done')) return false;
  const bar = sp.querySelector?.('.mh-splash-bar'), fill = bar?.querySelector?.('b'), sub = doc.getElementById?.('mh-splash-sub');
  const now = Number(bar?.getAttribute?.('aria-valuenow')) || 0;
  const p = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  if (p < now) return false;
  bar?.setAttribute?.('aria-valuenow', String(p));
  if (fill?.style) fill.style.transform = `scaleX(${Math.max(0.06, p / 100)})`;
  if (sub && text) sub.textContent = String(text);
  return true;
}
export function hideSplash(env = globalThis) {
  const sp = env.document?.getElementById?.('mh-splash');
  if (sp && !sp.classList?.contains?.('done')) { sp.classList?.add?.('done'); (env.setTimeout ?? setTimeout)(() => sp.remove?.(), 600); }
}
export function unlockAppScreen(env = globalThis) { env.document?.body?.classList?.remove('mh-locked'); }

const GOOGLE_G = '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.7-.4-3.9z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.7-.4-3.9z"/></svg>';

/** ログイン先ごとの公式ページ（外部ブラウザ予備用）。 */
export const LOGIN_URLS = Object.freeze({
  google: GOOGLE_LOGIN_URL,
  slack: 'https://' + SLACK_WORKSPACE.domain + '/',
  nlobby: 'https://nlobby.nnn.ed.jp/',
});

/** ホスト（Tauri / Android）のログイン進行イベント購読（無ければ null）。 */
function hostListen(env, name, cb) {
  if (isAndroid(env)) return androidListen(name === 'mh-login-step' ? 'loginStep' : name, cb, env);
  return tauriListen(env, name, cb);
}
/** Tauri のイベント購読（無ければ null）。 */
function tauriListen(env, name, cb) {
  const listen = env.__TAURI__?.event?.listen;
  if (typeof listen !== 'function') return null;
  try { return Promise.resolve(listen(name, (e) => cb(e?.payload ?? {}))).catch(() => null); } catch { return null; }
}

/**
 * 公式ログインを開く。PC版はアプリ内の公式ログイン窓（完了を自動検知）、
 * 使えなければ外部ブラウザ。戻り値 'in-app' | 'external' | false。
 */
export async function openLogin(target = 'google', env = globalThis) {
  // Android版: アプリ内の公式ログイン画面（Google → Slack → N Lobby。完了は loginStep で自動検知）
  if (isAndroid(env) && await androidOpenLogin(target === 'gmail' ? 'google' : target, env)) return 'in-app';
  const invoke = env.__TAURI__?.core?.invoke;
  if (typeof invoke === 'function') {
    try { await invoke('open_login_window', { target }); return 'in-app'; } catch { /* 外部ブラウザへ */ }
  }
  return (await openExternal(LOGIN_URLS[target] ?? GOOGLE_LOGIN_URL, env)) ? 'external' : false;
}

// 更新チャンネルがベータか（表示用。app-updater.js の UPDATE_CHANNEL_KEY と同じ端末内キー）
const betaChannel = (env) => { try { return env.localStorage?.getItem?.('mh_update_channel') === 'beta'; } catch { return false; } };

/** 専用ログイン画面。最初にこれだけを表示し、「Googleでログイン」からGoogle公式画面へ飛ぶ。 */
export function showLoginGate(api, env = globalThis) {
  lockAppScreen(env);
  return new Promise((resolve) => {
    const doc = env.document;
    hideSplash(env);
    const wrap = doc.createElement('div');
    wrap.className = 'login-gate';
    wrap.innerHTML =
      '<section class="card" style="width:min(440px,94vw)"><div class="card-h"><h2>MagnetHub</h2></div><div class="card-b">' +
      // v40: 版表示はどの画面も「v40（ベータ）」にそろえる（以前はログイン画面だけ内部名「2026-12-11 login-gate v40」）
      `<p class="note small">バージョン: v${DISPLAY_VERSION}${betaChannel(env) ? '（ベータ）' : ''}</p>` +
      `<p class="note">Slackワークスペース：<b>${SLACK_WORKSPACE.name}</b>（${SLACK_WORKSPACE.domain}）</p>` +
      '<p class="note">学校アカウントでログインするだけで、Slack・Gmail・N Lobbyの自動収集が始まります。あとの入力はありません。</p>' +
      `<button class="mh-google-btn" id="mh-google-login" type="button">${GOOGLE_G}<span>Googleでログイン</span></button>` +
      '<p class="note small">押すとGoogleの公式ログイン画面が開きます。パスワードはGoogle側でのみ入力し、MagnetHubは受け取りも保存もしません。ログイン状態だけをこの端末内に暗号化して保管します。</p>' +
      '<p class="note small" id="mh-login-status" aria-live="polite"></p>' +
      '<div id="mh-login-done" hidden><p class="note small">' + (isAndroid(env)
        ? 'Gmailの受信トレイが表示されたらログイン完了です。自動で進まない場合は、ログイン画面の「閉じる」を押してから下のボタンを押してください。'
        : 'Gmailの受信トレイが表示されたらログイン完了です。ブラウザで開いた場合は、このMagnetHubの画面に戻って（Macは Dock の MagnetHub をクリック、または ⌘+Tab）下のボタンを押してください。') + '</p>' +
      '<button class="btn primary" id="mh-login-complete" type="button" style="width:100%">ログイン完了・自動収集を開始</button></div>' +
      '<p class="note warn small" id="mh-login-err" hidden></p>' +
      '</div></section>';
    doc.body.appendChild(wrap);
    const status = (t) => { const el = wrap.querySelector('#mh-login-status'); if (el) el.textContent = t; };
    let finishing = false, unlisten = null;
    const complete = async () => {
      if (finishing) return; finishing = true;
      const r = await api.handle('/api/session/login', { method: 'POST', body: { provider: 'google' } });
      if (r?.ok) {
        Promise.resolve(unlisten).then(u => { try { u?.(); } catch { /* 無視 */ } });
        wrap.remove(); unlockAppScreen(env); resolve(r.session); return;
      }
      finishing = false;
      const err = wrap.querySelector('#mh-login-err');
      err.hidden = false; err.textContent = r?.error || 'ログインできませんでした';
    };
    // アプリ内ログイン窓が Gmail に着いた＝Googleログイン完了 → 押さなくても自動で入る
    unlisten = hostListen(env, 'mh-login-step', (p) => { if (p?.target === 'google' && p?.done) { status('Googleログインを確認しました。自動収集を開始します…'); complete(); } });
    wrap.querySelector('#mh-google-login').addEventListener('click', async () => {
      wrap.querySelector('#mh-login-done').hidden = false;
      const how = await openLogin('google', env);
      if (how === 'in-app') status('アプリ内にGoogle公式ログイン画面を開きました。ログインが終わると自動でダッシュボードへ進みます（続けてSlack・N Lobbyのログイン画面も順に開きます）。');
      else if (how === 'external') status('ブラウザでGoogle公式ログイン画面を開きました。ログイン後はこの画面に戻り「ログイン完了・自動収集を開始」を押してください。');
      else { const e = wrap.querySelector('#mh-login-err'); e.hidden = false;
        e.innerHTML = 'ブラウザを開けませんでした。次のアドレスをブラウザで開いてください：<br><a href="' + GOOGLE_LOGIN_URL + '" target="_blank" rel="noopener">' + GOOGLE_LOGIN_URL + '</a>'; }
    });
    wrap.querySelector('#mh-login-complete').addEventListener('click', complete);
  });
}

/**
 * ログイン後の自動収集: 即時1回＋プラットフォーム最小間隔の定期チェック＋画面復帰時。
 * 結果ごとに magnethub:collected を発火（画面の数字・状態を再描画させる）。2回目以降の呼び出しは同じ制御を返す。
 */
export function startAutoCollect(check, env = globalThis, { platform, intervalMs, reason = 'login' } = {}) {
  if (env.__mhAutoCollect) return env.__mhAutoCollect;
  const plat = platform ?? (env.Capacitor ? 'android' : 'pc');
  const fire = (name, detail) => {
    try { const CE = env.CustomEvent ?? globalThis.CustomEvent; env.dispatchEvent?.(new CE(name, { detail })); } catch { /* 無視 */ }
  };
  const sch = new Scheduler({
    platform: plat, intervalMs: intervalMs ?? MIN_INTERVAL_MS[plat] ?? MIN_INTERVAL_MS.pc,
    task: async (why) => {
      fire('magnethub:collect-start', { reason: why });
      try { const r = await check(why); fire('magnethub:collected', { ok: r?.ok !== false, reason: why, newImportant: r?.newImportant ?? 0, status: r?.status ?? {} }); return r; }
      catch (e) { fire('magnethub:collected', { ok: false, reason: why }); throw e; }
    },
  });
  const timer = (env.setInterval ?? setInterval)(() => { void sch.tickIfDue(); }, sch.intervalMs);
  timer?.unref?.();
  const onVisible = () => { if (!env.document?.hidden) void sch.tickIfDue(); };
  env.document?.addEventListener?.('visibilitychange', onVisible);
  // ログイン完了直後の再収集が「実行中」で飲まれないよう、実行中なら終わった直後に1回だけ回す
  let queued = null;
  const runQueued = (why) => {
    if (!sch.running) return sch.runOnce(why);
    if (!queued) queued = (async () => {
      while (sch.running) await new Promise((r) => setTimeout(r, 500));
      queued = null;
      return sch.runOnce(why);
    })();
    return queued;
  };
  const ctrl = {
    scheduler: sch,
    first: sch.runOnce(reason),
    runNow: (why = 'manual') => runQueued(why),
    stop() { (env.clearInterval ?? clearInterval)(timer); env.document?.removeEventListener?.('visibilitychange', onVisible); env.__mhAutoCollect = null; },
  };
  env.__mhAutoCollect = ctrl;
  return ctrl;
}

/** UI 起動時に呼ぶ。失敗時は例外（平文保存へのフォールバックはしない）。 */
export async function bootApp({ env = globalThis, keyProvider, storage, runCheck = null } = {}) {
  const store = new SecureStore(storage ?? webStorageBackend(env.localStorage), keyProvider ?? platformKeyProvider(env));
  await store.init();
  // 実収集: 明示注入が無ければ WebView プラグイン取得で結線（有効ソースは collect_config 次第）
  const check = runCheck ?? createRunCheck({ store, fetchers: webviewFetchers(env) ?? tauriFetchers(env) ?? {} });
  // v40: 設定・監視状態の「遠隔アップデート」表示は、実際に使うチャンネルと前回の起動時確認の結果（端末内）から作る
  const updateInfo = () => {
    const channel = getUpdateChannel(env.localStorage);
    const u = isAndroid(env) ? androidManifestUrlsForChannel(channel) : manifestUrlsForChannel(channel);
    let last = null;
    try { last = JSON.parse(env.localStorage?.getItem?.('mh_update_last') || 'null'); } catch { last = null; }
    return { channel, urls: [u.manifestUrl, ...u.extraManifestUrls], last };
  };
  const api = createLocalApi({ store, runCheck: check, staleMs: env.Capacitor ? STALE_MS.android : STALE_MS.pc, updateInfo });
  // 定期実行が残した要チェックがあれば起動時に1回回す（失敗しても起動は止めない）
  consumePendingCheck(env).then(p => { if (p) return check('periodic'); }).catch(() => {});
  const uninstall = installFetchBridge(api, env);
  env.magnetHub = Object.freeze({
    wipeAll: () => requestWipe(api, env),
    session: async () => (await api.handle('/api/session', { method: 'GET' }))?.session ?? null,
    logout: (opts) => requestLogout(api, env, opts),
    openExternal: (url) => openExternal(url, env),
    openLogin: (target) => openLogin(target, env),
    collectNow: () => (env.__mhAutoCollect ? env.__mhAutoCollect.runNow('manual') : check('manual')),
  });
  return { store, api, uninstall, check };
}
