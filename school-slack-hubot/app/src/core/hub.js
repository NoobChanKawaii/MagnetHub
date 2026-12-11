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

/** 項目を名寄せした束のリストを返す（各束は項目のリスト。先頭が代表）。入力順は問わない。 */
export function group(items, windowHours = 72, threshold = 0.6) {
const work = [...items].sort((x, y) => (x.ts || 0) - (y.ts || 0) || String(x.id || '').localeCompare(String(y.id || '')));
const sigs = new Map(work.map(it => [it, signature(it.title, it.body)]));
const groups = [];
for (const it of work) {
const probe = {...it, _sig: sigs.get(it)};
let best = null, bestSim = 0;
for (const g of groups) {
if (g.some(m => m.source === it.source)) continue; // 1つの束には各ソース1件まで
let ok = false, top = 0;
for (const m of g) {
if (sameNotice(probe, {...m, _sig: sigs.get(m)}, windowHours, threshold)) {
ok = true;
top = Math.max(top, similarity(sigs.get(it), sigs.get(m)));
}
}
if (ok && top > bestSim) { best = g; bestSim = top;}
}
if (best) best.push(it); else groups.push([it]);
}
return groups.map(g => [...g].sort(cmpKey));
}

/** 束を1件の表示用項目にする。代表の項目を土台に、出所と束ねた項目の要約を足す。 */
export function mergeGroup(g) {
const primary = {...g[0]};
const order = Object.fromEntries(SOURCES.map((s, k) => [s, k]));
const srcs = [...new Set(g.map(m => m.source || DEFAULT_SOURCE))]
.sort((a, b) => (order[a]?? 9) - (order[b]?? 9));
primary.sources = srcs;
primary.source_label = srcs.map(s => SOURCE_LABEL[s]?? s).join('＋');
primary.member_ids = g.map(m => m.id);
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
