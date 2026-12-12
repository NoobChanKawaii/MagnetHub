// 実収集の結線: 有効ソースだけ収集器を作り pipeline を1回回す。
// 実取得は注入式 fetchers[source](ctx) → 生データ配列 | {loginRequired:true}。
// 認証情報はここに来ない（ログイン状態は WebView の Cookie 領域等、取得層の中だけ）。
import { createCollector } from './collectors.js';
import { runCollection, judgeOptFromSettings } from './pipeline.js';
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
  for (const s of SOURCES) enabled[s] = c.enabled?.[s] !== false; // 標準で全ソースオン（明示オフのみ止める）
  return { enabled, nlobbyHost: typeof c.nlobbyHost === 'string' && c.nlobbyHost ? c.nlobbyHost : 'nlobby.nnn.ed.jp' };
}

/** 収集できないソースの理由（画面にそのまま出す。黙って何もしないことはしない）。 */
export const UNAVAILABLE_MESSAGE = 'この端末では自動収集の取得部が使えません（PC版アプリ／Android版で動きます）';

/**
 * runCheck(reason) を作る。fetchers に無い/無効なソースは収集せず、理由を state.status に残す。
 * 有効ソースが1つも無ければ {ok:false,error:'not-configured'}（通知・項目は作らない）。
 */
/** 1回の定期チェックの上限。取得層が応答しないまま固まっても、この時間で打ち切って次の周期を動かす。 */
export const MAX_RUN_MS = 5 * 60e3;

export function createRunCheck({ store, fetchers = {}, opt = {} }) {
  let running = null;
  const maxRunMs = Number.isFinite(opt.maxRunMs) && opt.maxRunMs > 0 ? opt.maxRunMs : MAX_RUN_MS;
  const runCheck = function runCheck(reason = 'manual') {
    if (running) return running; // 定期と手動とログイン直後の重なり防止
    let timer = null;
    const inner = (async () => {
      // 試行時刻を先に残す（固まった・失敗した回も「最終チェック」に出す。止まっていれば画面で分かる）
      try {
        const st0 = (await store.get('state').catch(() => null)) ?? {};
        await store.set('state', { ...st0, lastAttemptAt: opt.nowIso ?? new Date().toISOString() });
      } catch { /* 記録失敗でも収集は続ける */ }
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
      const learning = await loadLearning(store);
      const learned = learnedWeights(learning, learningOpt);
      // v40: 設定（閾値・ルール・優先度・除外・名前・コース）と「要る/要らない」も通知判定に渡す（画面と同じ判定）
      const judgeOpt = judgeOptFromSettings(settings, { learned, learningCap: learningOpt.cap, votes: learningOpt.enabled === false ? {} : learning.votes });
      const r = await runCollection(collectors, store, { ...opt, nowIso, learned, learningCap: learningOpt.cap, judgeOpt });
      const status = { ...r.status, ...missing };
      if (unavailable.length) {
        const st = (await store.get('state')) ?? {};
        await store.set('state', { ...st, status });
      }
      const digest = await maybeMorningDigest(store).catch(() => null);
      return { ok: true, reason, status, newImportant: r.notifications.length, notifications: r.notifications.length, lastRunAt: r.lastRunAt, digest: digest?.count ?? 0 };
    })();
    // 打ち切り: 固まった回が running を握り続けると、以後の定期チェックが永久に「実行中」で飛ばされる
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => { const e = new Error('run-timeout'); e.code = 'run-timeout'; reject(e); }, maxRunMs);

    });
    running = Promise.race([inner, limit]).finally(() => { clearTimeout(timer); running = null; });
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
export const COLLECT_ERROR_CODES = ['timeout', 'no-script', 'window', 'host', 'extract', 'ipc', 'nlobby-empty', 'unknown'];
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

/** collect_source の応答待ち上限（Rust 側の時間切れ 90 秒＋余裕） */
export const COLLECT_INVOKE_TIMEOUT_MS = 150e3;

export function tauriFetchers(env = globalThis, { timeoutMs = COLLECT_INVOKE_TIMEOUT_MS } = {}) {
  const invoke = env.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') return null;
  const make = (source) => async () => {
    let r, timer = null;
    // アプリ内通信自体の失敗（権限拒否等）。Tauri のエラー文は出さず理由コードだけ。
    // Rust 側は 90 秒で必ず返すが、応答が届かない場合に備えて画面側でも打ち切る（定期チェックを止めない）
    const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(collectError('timeout', 'host-no-reply')), timeoutMs); });
    try { r = await Promise.race([invoke('collect_source', { source }), limit]); }
    catch (e) { throw e?.code === 'timeout' ? e : collectError('ipc'); }
    finally { clearTimeout(timer); }
    if (r?.loginRequired) return { loginRequired: true };
    if (r?.error) throw collectError(r.error, r.detail ?? (r.stage ? 'stage:' + r.stage : undefined));
    return { items: Array.isArray(r?.items) ? r.items : [], unreadSnapshot: r?.unreadSnapshot === true };
  };
  return Object.fromEntries(SOURCES.map(s => [s, make(s)]));
}

/**
 * Android: Capacitor プラグイン MagnetCollect（CollectPlugin.java）経由の取得。
 * ログインは利用者がアプリ内の公式ログイン画面で行い、Cookie は端末の WebView 領域にのみ残る。
 * ネイティブ側が見えない WebView で公式サイトを開き、PC版と同じ収集スクリプト（collect.js）で抽出した生データだけを受け取る。
 * 応答の形は PC版（tauriFetchers）とそろえる: {items, unreadSnapshot} | {loginRequired} | 理由コード付きの失敗。
 * プラグイン不在（PC等）なら null。
 */
export function webviewFetchers(env = globalThis, { timeoutMs = COLLECT_INVOKE_TIMEOUT_MS } = {}) {
  const cap = env.Capacitor;
  const p = cap?.registerPlugin?.('MagnetCollect') ?? cap?.Plugins?.MagnetCollect;
  if (!p?.fetch) return null;
  const make = (source) => async () => {
    let r, timer = null;
    const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(collectError('timeout', 'host-no-reply')), timeoutMs); });
    try { r = await Promise.race([p.fetch({ source }), limit]); }
    catch (e) { throw e?.code === 'timeout' ? e : collectError('ipc'); }
    finally { clearTimeout(timer); }
    if (Array.isArray(r)) return r; // 旧形式（配列のみ）
    if (r?.loginRequired) return { loginRequired: true };
    if (r?.error) throw collectError(r.error, r.detail ?? (r.stage ? 'stage:' + r.stage : undefined));
    return { items: Array.isArray(r?.items) ? r.items : [], unreadSnapshot: r?.unreadSnapshot === true };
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

