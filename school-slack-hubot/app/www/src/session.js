import { APP_VERSION as NUMERIC_VERSION } from './update-keys.js';
// ログイン状態（セッション）の端末内暗号化保管。パスワードは受け取らず、保存も送信もしない。
export const SESSION_KEY = 'session';
export const APP_VERSION = `2026-12-11 login-gate v${NUMERIC_VERSION}`;
export const GATE_VERSION = 5;
/** リリース版仕様: 一回ログインすればログアウトしない限り維持し、起動時はダッシュボード直行。 */
export const LOGIN_GATE_EVERY_LAUNCH = false;
export const SESSION_SOURCES = ['slack', 'gmail', 'nlobby'];
export const UNLOCKED_FEATURES = ['collect:slack','collect:gmail','collect:nlobby','filters','notifications','local-ai'];
/** Slackワークスペースは固定（入力不要）。 */
export const SLACK_WORKSPACE = Object.freeze({ name: 'N高/S高/R高', domain: 'n-highschool.slack.com' });

export function normalizeEmail(email) {
  const e = String(email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error('メールアドレスの形式が正しくありません');
  return e;
}

/** 学校アカウント1つで共通ログイン。保存するのはメールアドレスとログイン時刻だけ。 */
export async function login(store, { email, provider, password, ...rest } = {}) {
  if (password !== undefined || 'pass' in rest) throw new Error('パスワードは保存しません');
  if (provider !== undefined && provider !== 'google') throw new Error('対応していないログイン方法です');
  const session = { provider: provider ?? 'google', gateVersion: GATE_VERSION, appVersion: APP_VERSION, email: email ? normalizeEmail(email) : null, workspace: { ...SLACK_WORKSPACE }, sources: [...SESSION_SOURCES], features: [...UNLOCKED_FEATURES], autoCollect: true, loggedInAt: new Date().toISOString() };
  await store.set(SESSION_KEY, session);
  // ログイン1回で全機能解放: 追加入力なしで全ソース収集を有効化（既存設定は保持）
  const cfg = (await store.get('collect_config').catch(() => null)) ?? {};
  await store.set('collect_config', { ...cfg, workspace: { ...SLACK_WORKSPACE }, enabled: { slack: true, gmail: true, nlobby: true } });
  return session;
}

export async function getSession(store) {
  const s = await store.get(SESSION_KEY).catch(() => null);
  // 旧形式セッションは無効化して削除し、専用ログイン画面を必ず出す（ログインからテスト可能に）
  if (s?.provider === 'google' && s?.gateVersion === GATE_VERSION) return s;
  if (s) await store.delete(SESSION_KEY).catch(() => {});
  return null;
}

/** ログアウト。wipe=true ならセッションに加え全データと暗号鍵も消す。 */
export async function logout(store, { wipe = false } = {}) {
  if (wipe) { await store.wipeAll(); return { ok: true, wiped: true }; }
  await store.delete(SESSION_KEY);
  const cfg = (await store.get('collect_config').catch(() => null)) ?? {};
  await store.set('collect_config', { ...cfg, enabled: { slack: false, gmail: false, nlobby: false } });
  return { ok: true, wiped: false };
}
