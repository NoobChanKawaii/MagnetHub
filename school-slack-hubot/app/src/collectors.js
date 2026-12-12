// 収集部骨組み（Slack/Gmail/N Lobby）。読み取り専用・端末内完結。
// 実取得（ログイン済みWebView/IMAP等）は fetchItems として注入する。
// ここでは認証情報を保持・送信しない。パスワードは一切扱わない。
import { SOURCES } from './core/hub.js';

export const COLLECT_CAPS = { perSource: 200, title: 300, body: 8000 };

const clip = (s, n) => String(s ?? '').slice(0, n);

// 元の連絡へのリンクとして画面に出してよい URL だけを通す（site/sitecore/links.py と同じ方針）。
// 収集した連絡は他人が書いた内容なので、javascript: / data: / http: 等を UI の href や window.open に渡さない。
const WEB_HOSTS = {
  slack: (h) => h === 'slack.com' || h.endsWith('.slack.com'),
  gmail: (h) => h === 'mail.google.com',
  nlobby: (h, linkHost) => !!linkHost && (h === linkHost || h.endsWith('.' + linkHost)),
};
export function safeWebLink(url, source, { nlobbyHost = '' } = {}) {
  if (typeof url !== 'string' || url.length > 500) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  return WEB_HOSTS[source]?.(host, String(nlobbyHost || '').toLowerCase()) ? u.href : null;
}

function toTs(raw, created) {
  const t = Number(raw.ts);
  if (raw.ts !== undefined && raw.ts !== null && raw.ts !== '' && Number.isFinite(t) && t >= 0) return Math.floor(t);
  if (!created) return 0;
  const p = Date.parse(created);
  return Number.isFinite(p) ? Math.floor(p / 1000) : 0;
}

/** 端末のタイムゾーンの壁時計で ISO 8601（+09:00 等の時差つき）。不正なら null。 */
export function localIso(ms) {
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return null;
  const p = (n) => String(Math.trunc(Math.abs(n))).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    + `${off >= 0 ? '+' : '-'}${p(off / 60)}:${p(off % 60)}`;
}
/**
 * v40: 受信日時を端末の現地時刻にそろえる。Slack は created_at を持たず ts（秒）だけだったため、
 * 「今日の新着」・7日グラフ・時刻表示から Slack が丸ごと抜け、「明日までに」も毎日“明日”に読み替えられていた。
 * Gmail の UTC 表記（…Z）も日付だけ見ると日本時間の朝は前日になるので現地時刻へ直す。
 */
export function createdAtOf(createdAt, ts) {
  if (typeof createdAt === 'string' && createdAt) {
    // UTC 表記（…Z）だけ現地時刻へ直す。時差つき・時差なし・日付だけはそのまま（表記を変えない）
    const t = Date.parse(createdAt);
    if (Number.isFinite(t) && /T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/i.test(createdAt.trim())) return localIso(t);
    return clip(createdAt, 40);
  }
  const s = Number(ts);
  return Number.isFinite(s) && s > 0 ? localIso(s * 1000) : null;
}
const ENUM = (v, list) => (list.includes(v) ? v : '');
export const MENTION_KINDS = ['direct', 'channel', 'here', 'everyone', 'group'];
export const CHANNEL_TYPES = ['im', 'mpim', 'private', 'public'];

/** 収集生データを判定核が扱う項目形へ正規化する。不正なら null。 */
export function normalizeItem(raw, source, opt = {}) {
  if (!raw || typeof raw !== 'object' || !SOURCES.includes(source)) return null;
  const id = clip(raw.id ?? raw.permalink ?? raw.url, 300);
  if (!id) return null;
  const rawCreated = typeof (raw.created_at ?? raw.date) === 'string' ? clip(raw.created_at ?? raw.date, 40) : null;
  const ts = toTs(raw, rawCreated);
  const created = createdAtOf(rawCreated, ts);
  const web = safeWebLink(raw.permalink ?? raw.url, source, opt);
  const score = Number(raw.score);
  return {
    id: `${source}:${id}`,
    source,
    kind: clip(raw.kind || (source === 'gmail' ? 'mail' : source === 'nlobby' ? 'nlobby_notice' : 'channel_post'), 40),
    title: clip(raw.title ?? raw.subject, COLLECT_CAPS.title),
    body: clip(raw.body ?? raw.text ?? raw.snippet, COLLECT_CAPS.body),
    channel: clip(raw.channel, 120),
    sender: clip(raw.sender ?? raw.from, 120),
    is_dm: Boolean(raw.is_dm),
    is_mention: Boolean(raw.is_mention),
    // v40: 選別AIの信号（収集元が分かる分だけ。無ければ空＝不明として扱う）
    mention_kind: ENUM(raw.mention_kind, MENTION_KINDS),
    channel_type: ENUM(raw.channel_type, CHANNEL_TYPES),
    is_bot: Boolean(raw.is_bot),
    sender_title: clip(raw.sender_title, 60),
    joined: raw.joined !== false,
    score: Number.isFinite(score) ? Math.max(0, Math.min(100, Math.trunc(score))) : 50,
    judge: clip(raw.judge || source, 40),
    created_at: created,
    ts,
    read: Boolean(raw.read),
    starred: Boolean(raw.starred),
    links: web ? { web } : {},
  };
}

/** ログイン切れ項目の id（ソースごとに固定。毎回別 id にすると周期ごとに通知・蓄積されてしまう）。 */
export const loginItemId = (source) => `${source}:login_required`;

/** N Lobbyのナビ・バッジ等のゴミ項目（連絡ではない）。実機で新着に並んだもの。 */
export function isJunkNlobby(it) {
  if (!it || it.source !== 'nlobby' || it.kind === 'login_required') return false;
  const t = String(it.title || '').replace(/\s+/g, ' ').trim();
  const junk = !t || /^(ログインする|ログイン|ログアウト|お知らせ|お知らせ一覧|ホーム|トップ|戻る|メニュー|マイページ)$/.test(t)
    || /^\d+\+?\s*お知らせ$/.test(t) || /^お知らせ\s*\d+\+?$/.test(t);
  return junk && String(it.body || '').trim().length < 20;
}

/**
 * 1ソース分の収集器。fetchItems(ctx) は生データ配列を返す読み取り専用関数。
 * ログイン切れは {loginRequired:true} を返すか kind:'login_required' 項目で表す。
 */
export function createCollector(source, fetchItems, opt = {}) {
  if (!SOURCES.includes(source)) throw new Error(`unknown source: ${source}`);
  if (typeof fetchItems !== 'function') throw new TypeError('fetchItems required');
  return {
    source,
    async collect(ctx = {}) {
      const raw = await fetchItems(ctx);
      if (raw?.loginRequired) {
        return { source, items: [normalizeItem({
          id: 'login_required', kind: 'login_required', score: 100,
          title: `${source} のログインが切れています`, body: 'アプリで再ログインしてください。',
          created_at: ctx.nowIso ?? null,
        }, source)], loginRequired: true };
      }
      // {items, unreadSnapshot:true} = そのソースの未読の全量（ここに無い既存項目はサービス側で既読）
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
      const seen = new Set(), items = [];
      for (const r of list.slice(0, COLLECT_CAPS.perSource)) {
        const it = normalizeItem(r, source, opt);
        // 収集データ側が login_required を名乗って固定 id を乗っ取るのを防ぐ
        if (it && it.id === loginItemId(source)) continue;
        if (isJunkNlobby(it)) continue;
        if (it && !seen.has(it.id)) { seen.add(it.id); items.push(it); }
      }
      return { source, items, loginRequired: false, unreadSnapshot: raw?.unreadSnapshot === true };
    },
  };
}

/** 全ソース収集。1ソース失敗しても他は継続。エラー文に個人情報を含めない。 */
export async function collectAll(collectors, ctx = {}) {
  const results = await Promise.allSettled(collectors.map(c => c.collect(ctx)));
  const items = [], status = {};
  results.forEach((r, i) => {
    const src = collectors[i].source;
    if (r.status === 'fulfilled') {
      items.push(...r.value.items);
      status[src] = { ok: true, count: r.value.items.length, loginRequired: r.value.loginRequired, ...(r.value.unreadSnapshot ? { unreadSnapshot: true } : {}) };
    } else {
      // 理由コードだけ残す（例外の本文は個人情報を含み得るので保存・表示しない）
      const code = typeof r.reason?.code === 'string' && /^[a-z-]{1,20}$/.test(r.reason.code) ? r.reason.code : null;
      const detail = typeof r.reason?.detail === 'string' && /^[a-z0-9_.:-]{1,40}$/i.test(r.reason.detail) ? r.reason.detail : null;
      status[src] = { ok: false, count: 0, error: 'collect-failed', ...(code ? { reason: code } : {}), ...(detail ? { detail } : {}) };
    }
  });
  return { items, status };
}
