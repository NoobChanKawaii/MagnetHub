// 情報ハブ: ソース次元（slack / gmail / nlobby）と、別ソース間の同じ連絡の名寄せ。
// Python版 site/sitecore/hub.py の移植。純関数のみ（保存・通信・ログなし）。
// 個人情報は端末内でのみ扱う前提。判定結果を外部へ送るコードはここに置かない。

export const SOURCES = ['slack', 'gmail', 'nlobby'];
export const SOURCE_LABEL = { slack: 'Slack', gmail: 'Gmail', nlobby: 'N Lobby'};
export const DEFAULT_SOURCE = 'slack';

const URL_RE = /https?:\/\/\S+/g;
// Python の \b（Unicode）は JS では再現できないため「語構成文字が続かない」で代替する
const MENTION_RE = /[@＠](channel|here|everyone|all|あなた)(?![\p{L}\p{N}_])/giu;
const NOISE_RE = /[\s　【】\[\]「」『』（）()〈〉《》・:：、。,.!！?？~〜\-_/／|｜*＊#＃>＞<＜"'`]+/g;
const TAG_RE = /[【\[［]([^】\]］]{1,6})[】\]］]/g; // 短い見出し記号
const BOILER = ['お知らせ', 'ご連絡', '連絡', '共有', '再送', '転送', 'fw', 'fwd', 're', '件名', '各位', '皆さん', 'みなさん', '生徒の皆さん'];

/** 記録のソース。無ければ default（既定 slack）。未知の値は null。 */
export function sourceOf(rec, def = DEFAULT_SOURCE) {
const v = rec?.source;
if (v === null || v === undefined || v === '') return def;
const s = String(v).trim().toLowerCase().replaceAll(' ', '');
return SOURCES.includes(s)? s: null;
}

function norm(s) {
return String(s?? '').normalize('NFKC').toLowerCase();
}

/** 比較用に正規化した本文。件名と本文を合わせ、定型を取り除く。 */
export function signature(title, body) {
let t = norm(title) + ' ' + norm(body);
t = t.replace(URL_RE, ' ').replace(TAG_RE, ' ').replace(MENTION_RE, ' ');
for (const b of BOILER) t = t.replaceAll(b, ' ');
return t.replace(NOISE_RE, '');
}

function bigrams(s) {
const ch = Array.from(s);
if (ch.length > 1) return new Set(ch.slice(0, -1).map((c, i) => c + ch[i + 1]));
return ch.length? new Set(ch): new Set();
}

/** 2つの signature の類似度（Dice 係数と短い方の被覆率の大きい方、0〜1）。 */
export function similarity(a, b) {
if (!a ||!b) return 0;
if (a === b) return 1;
const ga = bigrams(a), gb = bigrams(b);
let inter = 0;
for (const g of ga) if (gb.has(g)) inter++;
const dice = (2 * inter) / (ga.size + gb.size);
const small = Math.min(ga.size, gb.size);
const cover = small >= 8? inter / small: 0; // 極端に短い文は被覆率では判定しない
return Math.max(dice, cover * 0.95);
}

/** a, b: {source, ts, title, body}。別ソースの同じ連絡なら true。 */
export function sameNotice(a, b, windowHours = 72, threshold = 0.6) {
if (a.source === b.source) return false;
const ta = a.ts || 0, tb = b.ts || 0;
if (!ta ||!tb || Math.abs(ta - tb) > windowHours * 3600) return false;
const sa = a._sig?? signature(a.title, a.body);
const sb = b._sig?? signature(b.title, b.body);
if (Array.from(sa).length < 6 || Array.from(sb).length < 6) return false;
return similarity(sa, sb) >= threshold;
}

function primaryKey(it) {
return [it.hidden? 1: 0, -(it.score || 0), it.ts || 0, it.id || ''];
}
function cmpKey(a, b) {
const ka = primaryKey(a), kb = primaryKey(b);
for (let i = 0; i < ka.length; i++) {
if (ka[i] < kb[i]) return -1;
if (ka[i] > kb[i]) return 1;
}
return 0;
}

/** 前計算した {sig, bg} 同士の similarity（結果は similarity(a.sig, b.sig) と同じ）。 */
function simPre(a, b) {
if (a.sig === b.sig) return 1;
const [sm, lg] = a.bg.size <= b.bg.size ? [a.bg, b.bg] : [b.bg, a.bg];
let inter = 0;
for (const g of sm) if (lg.has(g)) inter++;
const dice = (2 * inter) / (a.bg.size + b.bg.size);
const cover = sm.size >= 8 ? inter / sm.size : 0;
return Math.max(dice, cover * 0.95);
}

/**
 * 項目を名寄せした束のリストを返す（各束は項目のリスト。先頭が代表）。入力順は問わない。
 * v40 軽量化: v39 までは全組み合わせで毎回 bigram 集合を作り直し（1000件で約7秒・画面の1リクエストごと）、
 * 判定結果は同じまま、署名と bigram を1回だけ作り、時間窓（既定72時間）を外れた束は以後比べないようにした。
 */
export function group(items, windowHours = 72, threshold = 0.6) {
const work = [...items].sort((x, y) => (x.ts || 0) - (y.ts || 0) || String(x.id || '').localeCompare(String(y.id || '')));
const win = windowHours * 3600;
const pre = new Map(work.map(it => { const sig = signature(it.title, it.body); return [it, { sig, bg: bigrams(sig), len: Array.from(sig).length }]; }));
const groups = [];
let active = [];
for (const it of work) {
const a = pre.get(it), ts = it.ts || 0;
let best = null, bestSim = 0;
if (ts && a.len >= 6) {
active = active.filter(g => g.maxTs >= ts - win);
for (const g of active) {
if (g.srcs.has(it.source)) continue; // 1つの束には各ソース1件まで
let top = 0;
for (const m of g.members) {
const b = pre.get(m);
if (!m.ts || Math.abs(ts - m.ts) > win || b.len < 6) continue;
const sim = simPre(a, b);
if (sim >= threshold && sim > top) top = sim;
}
if (top > bestSim) { best = g; bestSim = top; }
}
}
if (best) { best.members.push(it); best.srcs.add(it.source); best.maxTs = Math.max(best.maxTs, ts); }
else { const g = { members: [it], srcs: new Set([it.source]), maxTs: ts }; groups.push(g); if (ts) active.push(g); }
}
return groups.map(g => [...g.members].sort(cmpKey));
}

/** 束を1件の表示用項目にする。代表の項目を土台に、出所と束ねた項目の要約を足す。 */
export function mergeGroup(g) {
const primary = {...g[0]};
const order = Object.fromEntries(SOURCES.map((s, k) => [s, k]));
const srcs = [...new Set(g.map(m => m.source || DEFAULT_SOURCE))]
.sort((a, b) => (order[a]?? 9) - (order[b]?? 9));
primary.sources = srcs;
primary.source_label = srcs.map(s => SOURCE_LABEL[s]?? s).join('＋');
primary.member_ids = g.flatMap(m => [m.id, ...(m.dup_ids ?? [])]);
const dups = g.reduce((n, m) => n + (m.dup_ids?.length ?? 0), 0);
if (dups) primary.dup_count = dups;
if (g[0].dedup_by) primary.dedup_reason = DEDUP_REASON[g[0].dedup_by];
primary.merged = g.length > 1
? g.map(m => Object.fromEntries(
['id', 'source', 'sender', 'title', 'created_at', 'score', 'links', 'category', 'channel', 'is_dm']
.map(k => [k, m[k]?? null])))
: [];
if (g.length > 1) {
primary.read = g.every(m => m.read);
primary.starred = g.some(m => m.starred);
primary.is_mention = g.some(m => m.is_mention);
if (!primary.channel) {
const m = g.find(x => x.channel);
if (m) primary.channel = m.channel;
}
if (!primary.category) {
const m = g.find(x => x.category);
if (m) primary.category = m.category;
}
primary.is_dm = Boolean(g[0].is_dm);
const dls = g.filter(m => m.deadline).map(m => m.deadline);
if (dls.length &&!primary.deadline) {
primary.deadline = dls.reduce((a, b) => (b.due < a.due? b: a));
}
}
return primary;
}

// ---------------------------------------------------------------------------
// v35: 重複の扱い（「100%同じもの」だけ統合し、似ているだけの連絡は消さずに見分けられる形で並べる）
// ---------------------------------------------------------------------------

const flat = (s) => norm(s).replace(/\s+/g, ' ').trim();

/**
 * 同一ソース内の「同じID」を表すキー。基本は収集時の id そのもの。
 * N Lobby だけは同じお知らせがリンク（URL）と埋め込みデータ（nlobby-<番号>）の2通りの id で
 * 拾われることがあるため、URL 末尾の番号と件名が一致すれば同じIDとみなす。
 */
export function canonicalId(it) {
  const id = String(it?.id ?? '');
  if (it?.source === 'nlobby') {
    // URL はクエリ無しのものだけ（news?id=12 と news?id=13 を同じにしない）
    const m = /^nlobby:(?:nlobby-(.+)|https:\/\/[^?#]*\/([^/?#]+)\/?(?:#.*)?)$/.exec(id);
    if (m) return `nlobby#${m[1] ?? m[2]}#${flat(it.title)}`;
  }
  return id;
}

/** 正規化後の件名・本文・送信者・日時が完全一致するかのキー。中身が無ければ null（統合しない）。 */
export function exactKey(it) {
  const t = flat(it?.title), b = flat(it?.body);
  // 100%同じ内容（件名・本文・送信者が完全一致）は、チャンネル・時刻が違っても1件にまとめる
  // （同じお知らせが複数チャンネルに並ぶ問題）。中身が薄いものは偶然一致し得るので統合しない。
  if (Array.from(t + b).length < 30) return null;
  return JSON.stringify([t, b, flat(it?.sender)]);
}

/**
 * 100%同じものだけを1件にする（保存データは消さない。表示時に束ねるだけ）。
 * 古い方を残し、統合した側の id は dup_ids に入れる（既読・通知済みの判定に使う）。
 */
export function dedupExact(items) {
  const work = [...items].sort((x, y) => (x.ts || 0) - (y.ts || 0) || String(x.id || '').localeCompare(String(y.id || '')));
  const out = [], byKey = new Map();
  for (const it of work) {
    const idKey = 'id:' + canonicalId(it), xKey = exactKey(it);
    const viaId = byKey.get(idKey), hit = viaId ?? (xKey ? byKey.get('x:' + xKey) : undefined);
    if (hit) {
      hit.dup_ids = [...(hit.dup_ids ?? []), it.id];
      hit.read = Boolean(hit.read || it.read);
      hit.starred = Boolean(hit.starred || it.starred);
      if (!hit.body && it.body) hit.body = it.body;
      if (!hit.created_at && it.created_at) hit.created_at = it.created_at;
      if (!hit.ts && it.ts) hit.ts = it.ts;
      const why = viaId ? 'id' : 'content';
      hit.dedup_by = hit.dedup_by && hit.dedup_by !== why ? 'id+content' : why;
      continue;
    }
    const keep = { ...it };
    out.push(keep);
    byKey.set(idKey, keep);
    if (xKey) byKey.set('x:' + xKey, keep);
  }
  return out;
}

export const DEDUP_REASON = {
  id: '同じIDの連絡のため1件に統合',
  content: '件名・本文・送信者が完全に同じため1件に統合',
  'id+content': '同じID・同じ内容の連絡のため1件に統合',
};

/** 数字・残り日数の言い回し・曜日だけ違う再通知を同じとみなすための署名。 */
export function looseSignature(title, body) {
  return signature(title, body)
    .replace(/\d+/g, '')
    .replace(/あと|残り|いよいよ|まもなく|明後日|本日|今日|明日|当日|前日/g, '')
    .replace(/[年月日時分秒曜火水木金土]/g, '');
}

/** 締切の残り日数（今日=0、過ぎたら負）。due は "YYYY-MM-DD"。now は端末の現在時刻。 */
export function daysLeft(due, now = Date.now()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(due ?? ''));
  if (!m) return null;
  const d = new Date(now);
  const today = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) - today) / 864e5);
}

/** 残り日数の表示（あと◯日／今日／◯日過ぎ）。 */
export function remainLabel(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '';
  if (n === 0) return '今日';
  return n > 0 ? `あと${n}日` : `${-n}日過ぎ`;
}

const fmtMd = (due) => (due ? String(due).slice(5).replace('-', '/').replace(/^0/, '').replace('/0', '/') : '');

/** 2つの本文の違う部分（共通の前後を除いた真ん中）を、数字を途中で切らず前後少しの文脈つきで短く返す。 */
export function diffSnippet(base, other, max = 40) {
  const a = Array.from(String(base ?? '')), b = Array.from(String(other ?? ''));
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  if (i === b.length - j && i === a.length - j) return '';
  const digit = (c) => /[0-9０-９]/.test(c ?? '');
  while (i > 0 && digit(b[i - 1])) i--; // 「あと10日」と「あと1日」で「0」だけにならないように数字はまとめて出す
  while (j > 0 && digit(b[b.length - j])) j--;
  const from = Math.max(0, i - 3), to = Math.min(b.length, b.length - j + 2);
  const mid = b.slice(from, to).join('').replace(/\s+/g, ' ').trim();
  if (!mid) return '';
  const cut = Array.from(mid);
  return (from > 0 ? '…' : '') + (cut.length > max ? cut.slice(0, max).join('') + '…' : mid + (to < b.length ? '…' : ''));
}

export const FAMILY_DAYS = 14;

/**
 * 似た連絡（同じ連絡網・同じチャンネル/送信者で、数字や残り日数だけ違う再通知・再送）を見分ける。
 * - 締切が同じ（または片方に締切が無い）ものは代表1件＋similar（似た連絡）にまとめる。消さない。
 * - 締切が違うものは別の項目として並べ、新しい方に update {from,to}（旧→新の締切）を付ける。
 * items は判定済みの表示用項目（deadline を持つ）。代表は一番新しい（隠れていない）もの。
 */
export function relate(items, { days = FAMILY_DAYS } = {}) {
  const out = [], fams = new Map();
  for (const it of items) {
    const sig = it.kind === 'login_required' ? '' : looseSignature(it.title, it.body);
    if (Array.from(sig).length < 8) { out.push(it); continue; }
    const key = JSON.stringify([it.source || DEFAULT_SOURCE, flat(it.sender || it.channel), sig]); // 送信者が同じならチャンネル違いでも同じ連絡として束ねる
    if (!fams.has(key)) fams.set(key, []);
    fams.get(key).push(it);
  }
  for (const fam of fams.values()) {
    if (fam.length === 1) { out.push(fam[0]); continue; }
    fam.sort((a, b) => (a.ts || 0) - (b.ts || 0) || String(a.id).localeCompare(String(b.id)));
    // 時間が大きく離れたもの（days 日超の空白）は別の連絡として扱う
    const runs = [[fam[0]]];
    for (let k = 1; k < fam.length; k++) {
      if ((fam[k].ts || 0) - (fam[k - 1].ts || 0) > days * 86400) runs.push([]);
      runs[runs.length - 1].push(fam[k]);
    }
    for (const run of runs) {
      // 締切ごとに分ける。締切の無い再通知は直前（無ければ最初）の締切の束に入れる
      const subs = [];
      for (const it of run) {
        const due = it.deadline?.due ?? null;
        let sub = due ? subs.find(s => s.due === due) : subs[subs.length - 1];
        if (!sub) { sub = { due, list: [] }; subs.push(sub); }
        if (!sub.due && due) sub.due = due;
        sub.list.push(it);
      }
      let prevDue = null, prevEntry = null;
      for (const sub of subs) {
        const entry = representative(sub.list);
        if (prevDue && sub.due && sub.due !== prevDue) {
          entry.update = { from: prevDue, to: sub.due };
          entry.group_reason = `似ているが締切が違うため別表示（締切が ${fmtMd(prevDue)} → ${fmtMd(sub.due)} に更新）`;
          if (prevEntry) {
            prevEntry.superseded_by = entry.id;
            prevEntry.group_reason = `似た連絡で締切が ${fmtMd(sub.due)} に更新されています`;
          }
        }
        if (sub.due) prevDue = sub.due;
        prevEntry = entry;
        out.push(entry);
      }
    }
  }
  return out;
}

function representative(list) {
  if (list.length === 1) return list[0];
  const ordered = [...list].sort((a, b) => (a.hidden ? 1 : 0) - (b.hidden ? 1 : 0) || (b.ts || 0) - (a.ts || 0));
  const rep = ordered[0];
  const ids = new Set();
  for (const m of list) for (const id of m.member_ids ?? [m.id]) ids.add(id);
  const repText = (rep.title || '') + '\n' + (rep.body || '');
  const dups = list.reduce((n, m) => n + (m.dup_count ?? 0), 0);
  const dedupReason = list.find(m => m.dedup_reason)?.dedup_reason;
  return {
    ...rep,
    ...(dups ? { dup_count: dups, dedup_reason: dedupReason } : {}),
    member_ids: [...ids],
    read: list.every(m => m.read),
    starred: list.some(m => m.starred),
    similar: ordered.slice(1).map(m => ({
      id: m.id, source: m.source ?? null, sender: m.sender ?? null, channel: m.channel ?? null,
      title: m.title ?? null, created_at: m.created_at ?? null, due: m.deadline?.due ?? null, read: Boolean(m.read),
      diff: diffSnippet(repText, (m.title || '') + '\n' + (m.body || '')),
    })),
    group_reason: `似た連絡（数字・残り日数などだけ違う再通知）${list.length - 1}件をまとめて表示`,
  };
}
