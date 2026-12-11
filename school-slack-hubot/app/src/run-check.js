// 実収集の結線: 有効ソースだけ収集器を作り pipeline を1回回す。
// 実取得は注入式 fetchers[source](ctx) → 生データ配列 | {loginRequired:true}。
// 認証情報はここに来ない（ログイン状態は WebView の Cookie 領域等、取得層の中だけ）。
import { createCollector } from './collectors.js';
import { runCollection } from './pipeline.js';
import { SOURCES } from './core/hub.js';
import { loadLearning, learnedWeights } from './learning.js';
import { digestDue, buildDigestEntry } from './morning-digest.js';
import { judgeAll, loadProfiles } from './pipeline.js';

/** 朝の締切まとめ（任意・既定オフ）: 設定時刻〜正午に1日1回、通知ベルへ1件だけ入れる。 */
export async function maybeMorningDigest(store, now = new Date()) {
  const settings = (await store.get('settings').catch(() => null)) ?? {};
  const state = (await store.get('state').catch(() => null)) ?? {};
  if (!digestDue(settings, state, now)) return null;
  const raw = (await store.get('items').catch(() => null)) ?? [];
  const profiles = await loadProfiles(store);
  const profile = profiles.find(x => x.id === state.profileId) ?? profiles[0];
  const entry = buildDigestEntry(judgeAll(raw, profile, state.judgeOpt ?? {}), { now });
  // 締切0件の日も「出した」扱いにして、その日は再判定しない
  await store.set('state', { ...state, morningDigestSent: `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}` });
  if (!entry) return null;
  const entries = ((await store.get('notification_entries').catch(() => null)) ?? [])
    .filter(e => e.id !== entry.id);
  await store.set('notification_entries', [entry, ...entries].slice(0, 50));
  return entry;
}

/** store の collect_config（暗号化保存）: {enabled:{slack:true,...}, nlobbyHost} */
export async function loadCollectConfig(store) {
  const c = (await store.get('collect_config')) ?? {};
  const enabled = {};
  for (const s of SOURCES) enabled[s] = c.enabled?.[s] === true;
  return { enabled, nlobbyHost: typeof c.nlobbyHost === 'string' && c.nlobbyHost ? c.nlobbyHost : 'nlobby.nnn.ed.jp' };
}

/** 収集できないソースの理由（画面にそのまま出す。黙って何もしないことはしない）。 */
export const UNAVAILABLE_MESSAGE = 'この端末では自動収集の取得部が使えません（PC版アプリ／Android版で動きます）';

/**
 * runCheck(reason) を作る。fetchers に無い/無効なソースは収集せず、理由を state.status に残す。
 * 有効ソースが1つも無ければ {ok:false,error:'not-configured'}（通知・項目は作らない）。
 */
export function createRunCheck({ store, fetchers = {}, opt = {} }) {
  let running = null;
  const runCheck = function runCheck(reason = 'manual') {
    if (running) return running; // 定期と手動とログイン直後の重なり防止
    running = (async () => {
      const cfg = await loadCollectConfig(store);
      const unavailable = SOURCES.filter(s => cfg.enabled[s] && typeof fetchers[s] !== 'function');
      const collectors = SOURCES
        .filter(s => cfg.enabled[s] && typeof fetchers[s] === 'function')
        .map(s => createCollector(s, fetchers[s], { nlobbyHost: cfg.nlobbyHost }));
      const nowIso = opt.nowIso ?? new Date().toISOString();
      const missing = Object.fromEntries(unavailable.map(s => [s, { ok: false, count: 0, error: 'unavailable' }]));
      if (!collectors.length) {
        const prev = (await store.get('state').catch(() => null)) ?? {};
        await store.set('state', { ...prev, lastAttemptAt: nowIso, status: missing });
        const digest = await maybeMorningDigest(store).catch(() => null);
        return { ok: false, error: 'not-configured', reason, status: missing, newImportant: 0, digest: digest?.count ?? 0 };
      }
      const settings = (await store.get('settings').catch(() => null)) ?? {};
      const learningOpt = { enabled: true, step: 5, cap: 20, ...(settings.learning ?? {}) };
      const learned = learnedWeights(await loadLearning(store), learningOpt);
      const r = await runCollection(collectors, store, { ...opt, nowIso, learned, learningCap: learningOpt.cap });
      const status = { ...r.status, ...missing };
      if (unavailable.length) {
        const st = (await store.get('state')) ?? {};
        await store.set('state', { ...st, status });
      }
      const digest = await maybeMorningDigest(store).catch(() => null);
      return { ok: true, reason, status, newImportant: r.notifications.length, notifications: r.notifications.length, lastRunAt: r.lastRunAt, digest: digest?.count ?? 0 };
    })().finally(() => { running = null; });
    return running;
  };
  Object.defineProperty(runCheck, 'running', { get: () => running !== null });
  return runCheck;
}

/**
 * PC版（Tauri）: Rust 側 collect_source が隠しWebView（ログイン済みセッション）で公式サイトを開き、
 * 読み取り専用で抽出した生データだけを返す。パスワード・Cookie はJS側に来ない。Tauri でなければ null。
 */
/** 収集失敗の理由コード（画面表示用）。これ以外は 'unknown'。 */
export const COLLECT_ERROR_CODES = ['timeout', 'no-script', 'window', 'host', 'extract', 'ipc', 'unknown'];
/** 詳細コードは固定語・HTTP状態・Slackエラーコード程度だけ通す（個人情報を画面・保存に混ぜない） */
export function safeDetail(d) {
  return typeof d === 'string' && /^[a-z0-9_.:-]{1,40}$/i.test(d) ? d : undefined;
}
function collectError(code, detail) {
  const e = new Error('collect-failed');
  e.code = COLLECT_ERROR_CODES.includes(code) ? code : 'unknown';
  const d = safeDetail(detail);
  if (d) e.detail = d;
  return e;
}

export function tauriFetchers(env = globalThis) {
  const invoke = env.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') return null;
  const make = (source) => async () => {
    let r;
    // アプリ内通信自体の失敗（権限拒否等）。Tauri のエラー文は出さず理由コードだけ
    try { r = await invoke('collect_source', { source }); } catch { throw collectError('ipc'); }
    if (r?.loginRequired) return { loginRequired: true };
    if (r?.error) throw collectError(r.error, r.detail ?? (r.stage ? 'stage:' + r.stage : undefined));
    return { items: Array.isArray(r?.items) ? r.items : [], unreadSnapshot: r?.unreadSnapshot === true };
  };
  return Object.fromEntries(SOURCES.map(s => [s, make(s)]));
}

/**
 * Android: Capacitor プラグイン MagnetCollect（CollectPlugin.java）経由の取得。
 * ログインは利用者が WebView で行い、Cookie は端末の WebView 領域にのみ残る。
 * JS 側は抽出済み生データだけ受け取る。プラグイン不在（PC等）なら null。
 */
export function webviewFetchers(env = globalThis) {
  const cap = env.Capacitor;
  const p = cap?.registerPlugin?.('MagnetCollect') ?? cap?.Plugins?.MagnetCollect;
  if (!p?.fetch) return null;
  const make = (source) => async () => {
    const r = await p.fetch({ source });
    if (r?.loginRequired) return { loginRequired: true };
    return Array.isArray(r?.items) ? r.items : [];
  };
  return Object.fromEntries(SOURCES.map(s => [s, make(s)]));
}

/** 定期実行（WorkManager）が残した「要チェック」フラグを消費する。無ければ false。 */
export async function consumePendingCheck(env = globalThis) {
  const cap = env.Capacitor;
  const p = cap?.registerPlugin?.('MagnetCollect') ?? cap?.Plugins?.MagnetCollect;
  if (!p?.consumePendingCheck) return false;
  try { return (await p.consumePendingCheck())?.pending === true; } catch { return false; }
}

