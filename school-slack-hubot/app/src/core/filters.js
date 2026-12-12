// フィルター（ブロック）による重要度判定。Python版 site/sitecore/filters.py の移植。
// 純関数のみ（保存・通信・ログなし）。個人情報は端末内でのみ扱う。
// フィルター共有（export/import）はユーザー決定「フィルター共有は無し」により移植しない。
// 遠隔配布プリセットは呼び出し側が extraPresets として渡す（署名検証は updater 側の責務）。
import { SOURCES } from './hub.js';
import { PRESETS } from './presets.js';

export const OPS = ['boost', 'suppress', 'mute', 'pin', 'digest'];
export const OP_LABEL = { boost: '上げる', suppress: '下げる', mute: '隠す', pin: '必ず重要', digest: 'まとめ送り' };
export const MENTION = ['', 'direct', 'broadcast', 'none'];
export const SCOPES = ['', 'joined', 'not_joined'];
const BROADCAST = /@(channel|here|everyone|all)(?![\p{L}\p{N}_])|＠(channel|here|everyone|all)|全員宛|全体宛/iu;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const WEEKDAY_LABEL = '月火水木金土日';

export function norm(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().trim();
}

function baseMatch(kw = {}) {
  return { mode: 'all', keywords: [], exclude_keywords: [], channels: [], senders: [], kinds: [],
    mention: '', dm: null, channel_scope: '', time: null, weekdays: [], sources: [], ...kw };
}

// ---------- コース（PRESETS.md「コース選択」。年度は固定しない） ----------
export const COURSES = ['online', 'real', 'net'];
export const COURSE_LABEL = { '': '未選択', online: 'オンラインキャンパス', real: 'リアルキャンパス（通学）', net: 'ネットコース' };
export const COURSE_CHANNELS = {
  online: ['olcp_ユニット*', 'olcp_授業*', 'olcp_イベント交流*'],
  real: ['[0-9]*_通学*', '[0-9]*_リアル*', '通学_授業_*'],
  net: ['普通科_お知らせ*', 'info_*'], // 専用接頭辞未確認のため全校連絡の受け皿を対象にする
};
export const COMMON_CHANNELS = ['info_*', '普通科_*', 'オン通_*'];
export const PLUSONE_CHANNELS = ['[0-9]*plusone_*'];
export const CHANNEL_TOKENS = ['@course', '@common', '@plusone'];

/** settings.course → {"@course": [...], "@common": [...], "@plusone": [...]}。未選択なら @course は空。 */
export function courseChannelSets(course) {
  course = (course && typeof course === 'object') ? course : {};
  const kind = COURSES.includes(course.type) ? course.type : '';
  return { '@course': [...(COURSE_CHANNELS[kind] ?? [])],
    '@common': [...COMMON_CHANNELS],
    '@plusone': course.plusone ? [...PLUSONE_CHANNELS] : [] };
}

// ---------- プリセット ----------
export const COURSE_PRESETS = ['course_class', 'course_common', 'plusone'];

/** 内蔵プリセット＋遠隔配布分（同じ key は置き換え）。 */
export function allPresets(extraPresets = []) {
  if (!extraPresets.length) return PRESETS;
  const over = new Map(extraPresets.map(p => [p.key, p]));
  const out = PRESETS.map(p => { const o = over.get(p.key); over.delete(p.key); return o ?? p; });
  return out.concat(extraPresets.filter(p => over.has(p.key)));
}

export function presetCatalog(extraPresets = []) {
  return allPresets(extraPresets).map(p => ({ preset: p.key, category: p.category, name: p.name,
    description: p.description, match: structuredClone(p.match),
    action: { ...p.action }, default_on: p.defaultOn }));
}

export function newId(prefix = 'b_') {
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes); // 推測可能な乱数は使わない
  return prefix + [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function blockFromPreset(key, enabled = true, extraPresets = []) {
  const p = allPresets(extraPresets).find(x => x.key === key);
  if (!p) throw new FilterError(`知らないプリセットです: ${key}`);
  return { id: 'p_' + key, preset: key, name: p.name, enabled,
    match: structuredClone(p.match), action: { ...p.action } };
}

/** コース系ブロックのうち無いものだけ末尾に足す。既にあるもの（編集・オフ済みも）は触らない。 */
export function addCourseBlocks(profile, extraPresets = []) {
  const have = new Set(profile.blocks.map(b => b.preset));
  const known = new Set(allPresets(extraPresets).map(p => p.key));
  const added = [];
  for (const key of COURSE_PRESETS) {
    if (have.has(key) || !known.has(key)) continue;
    const b = blockFromPreset(key, true, extraPresets);
    if (profile.blocks.some(x => x.id === b.id)) b.id = newId();
    profile.blocks.push(b);
    added.push(b.name);
  }
  return added;
}

export function defaultProfiles() {
  const build = (keys, tweak = null) => PRESETS.filter(p => keys.has(p.key)).map(p => {
    const b = blockFromPreset(p.key);
    if (tweak?.[p.key]) b.action = { ...tweak[p.key] };
    return b;
  });
  const std = new Set(PRESETS.filter(p => p.defaultOn).map(p => p.key));
  const focus = new Set(['deadline', 'report', 'exam', 'class_change', 'meeting', 'procedure', 'urgent', 'teacher',
    'dm_priority', 'direct_mention', 'my_name', 'broadcast_suppress', 'chatter', 'mute_words', 'oshi', ...COURSE_PRESETS]);
  const loose = new Set(['urgent', 'dm_priority', 'direct_mention', 'my_name', 'oshi', 'mute_words', 'deadline',
    'event', 'club', 'bukatsu', 'extracurricular', 'game', ...COURSE_PRESETS]);
  return [
    { id: 'standard', name: '標準', description: '学習・手続き・個人宛を上げ、一斉メンションと雑談を下げる', blocks: build(std) },
    { id: 'focus', name: '集中（大事なものだけ）', description: '締切・試験・面談・個人宛だけを上げ、雑談は隠す',
      strict: true, blocks: build(focus, { chatter: { op: 'mute', value: 0 } }) },
    { id: 'relaxed', name: 'ゆるく（活動も見る）', description: 'イベント・同好会・部活・ゲームも拾う', blocks: build(loose) },
  ];
}

// ---------- 検証 ----------
export class FilterError extends Error {}

function strList(v, label, maxn = 200, maxlen = 60) {
  if (v === null || v === undefined || v === '') return [];
  if (typeof v === 'string') v = v.split(/[,、\n]/);
  if (!Array.isArray(v)) throw new FilterError(`${label} はリストで指定してください`);
  const out = [];
  for (const x0 of v.slice(0, maxn)) {
    const x = String(x0).trim();
    if (!x) continue;
    if (Array.from(x).length > maxlen) throw new FilterError(`${label} の語が長すぎます: ${x.slice(0, 20)}`);
    if (!out.includes(x)) out.push(x);
  }
  return out;
}

function pyInt(v) { // Python int() 相当。変換できなければ null
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : null;
  if (typeof v === 'string' && /^[+-]?\d+$/.test(v.trim())) return parseInt(v, 10);
  return null;
}

export function normalizeBlock(b, extraPresets = []) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new FilterError('ブロックの形が正しくありません');
  const name = String(b.name ?? '').trim().slice(0, 40);
  if (!name) throw new FilterError('ブロックの名前が空です');
  let preset = b.preset ?? null;
  if (preset !== null && !allPresets(extraPresets).some(p => p.key === preset)) preset = null;
  let bid = String(b.id || newId());
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(bid)) bid = newId();
  const m = b.match ?? {};
  const mm = baseMatch();
  mm.mode = m.mode === 'any' ? 'any' : 'all';
  for (const k of ['keywords', 'exclude_keywords', 'channels', 'senders']) mm[k] = strList(m[k], name);
  mm.kinds = strList(m.kinds, name).filter(k => /^[a-z_]{1,30}$/.test(k));
  mm.mention = MENTION.includes(m.mention) ? m.mention : '';
  mm.dm = (m.dm === true || m.dm === false) ? m.dm : null;
  mm.channel_scope = SCOPES.includes(m.channel_scope) ? m.channel_scope : '';
  const t = m.time;
  if (t && typeof t === 'object' && t.start && t.end) {
    if (!(TIME_RE.test(String(t.start)) && TIME_RE.test(String(t.end)))) {
      throw new FilterError(`「${name}」の時間帯は HH:MM 形式です`);
    }
    mm.time = { start: t.start, end: t.end };
  }
  const wds = [];
  for (const w0 of m.weekdays ?? []) {
    const w = pyInt(w0);
    if (w !== null && w >= 0 && w <= 6 && !wds.includes(w)) wds.push(w);
  }
  mm.weekdays = wds.sort((a, b) => a - b);
  mm.sources = SOURCES.filter(x => strList(m.sources, name).includes(x));
  const a = b.action ?? {};
  const op = OPS.includes(a.op) ? a.op : 'boost';
  let val = pyInt(a.value || 0);
  if (val === null) throw new FilterError(`「${name}」の強さは数値です`);
  val = Math.max(0, Math.min(100, val));
  return { id: bid, preset, name, enabled: b.enabled === undefined ? true : Boolean(b.enabled),
    match: mm, action: { op, value: val } };
}

export function normalizeProfiles(profiles, extraPresets = []) {
  if (!Array.isArray(profiles) || !profiles.length) return defaultProfiles();
  const out = [], seen = new Set();
  for (const p of profiles.slice(0, 20)) {
    if (!p || typeof p !== 'object') continue;
    let pid = String(p.id ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(pid) || seen.has(pid)) pid = newId('pr_').slice(0, 9);
    seen.add(pid);
    const name = String(p.name ?? '').trim().slice(0, 30) || '無題のプロファイル';
    const blocks = [], bseen = new Set();
    for (const b of (p.blocks ?? []).slice(0, 80)) {
      const nb = normalizeBlock(b, extraPresets);
      if (bseen.has(nb.id)) nb.id = newId();
      bseen.add(nb.id);
      blocks.push(nb);
    }
    out.push({ id: pid, name, description: String(p.description ?? '').slice(0, 120), ...(p.strict === true || pid === 'focus' ? { strict: true } : {}), blocks });
  }
  return out.length ? out : defaultProfiles();
}

// ---------- 判定 ----------
// Slack の生の一斉同報記法（v39 以前に保存された本文に残っている）
const RAW_BROADCAST = /<!(channel|here|everyone)\b|<!subteam\^/;
export function mentionType(it) {
  // v40: 収集元が個人宛て/一斉同報を区別できる場合はそれを優先（本文に @channel と自分宛てが両方あれば自分宛て）
  const mk = it.mention_kind;
  if (mk === 'direct') return 'direct';
  if (mk === 'channel' || mk === 'here' || mk === 'everyone' || mk === 'group') return 'broadcast';
  const text = (it.title || '') + '\n' + (it.body || '');
  if (BROADCAST.test(text) || RAW_BROADCAST.test(text)) return 'broadcast';
  return it.is_mention ? 'direct' : 'none';
}

/** v40: 英数字だけの短い語（ta・due 等）は単語として一致させる（tanaka・residue に当てない）。日本語は部分一致のまま。 */
export function termHit(text, term) {
  const t = norm(term);
  if (!t) return false;
  if (!/^[a-z0-9][a-z0-9 ._-]*$/.test(t)) return text.includes(t);
  let i = text.indexOf(t);
  while (i >= 0) {
    const before = text[i - 1], after = text[i + t.length];
    if (!/[a-z0-9]/.test(before ?? '') && !/[a-z0-9]/.test(after ?? '')) return true;
    i = text.indexOf(t, i + 1);
  }
  return false;
}

function inWindow(hm, start, end) {
  return start <= end ? (hm >= start && hm < end) : (hm >= start || hm < end);
}

/** fnmatch 相当（* ? [seq] [!seq]）。大文字小文字は norm 済みで比較する。 */
export function globMatch(pat, name) {
  pat = norm(pat); name = norm(name);
  if (!/[*?]/.test(pat)) return pat === name;
  let re = '';
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === '*') re += '.*';
    else if (c === '?') re += '.';
    else if (c === '[') {
      let j = i + 1;
      if (pat[j] === '!') j++;
      if (pat[j] === ']') j++;
      while (j < pat.length && pat[j] !== ']') j++;
      if (j >= pat.length) re += '\\[';
      else {
        let stuff = pat.slice(i + 1, j).replaceAll('\\', '\\\\');
        if (stuff.startsWith('!')) stuff = '^' + stuff.slice(1);
        else if (stuff.startsWith('^')) stuff = '\\' + stuff;
        re += `[${stuff}]`;
        i = j;
      }
    } else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 's').test(name);
}

/** 項目の日時を {hm: "HH:MM", weekday: 月=0} にする。created_at 文字列はその壁時計のまま読む。 */
export function itemDateParts(it) {
  if (it._dt instanceof Date) {
    const d = it._dt;
    const p = n => String(n).padStart(2, '0');
    return { hm: `${p(d.getHours())}:${p(d.getMinutes())}`, weekday: (d.getDay() + 6) % 7 };
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(it.created_at ?? ''));
  if (!m) return null;
  const wd = (new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay() + 6) % 7;
  return { hm: `${m[4]}:${m[5]}`, weekday: wd };
}

/** it: title/body/channel/sender/kind/is_dm/is_mention/joined/created_at（または _dt）。
 *  ctx: {my_names: [...], channel_sets: {...}} */
export function blockMatches(b, it, ctx = {}) {
  const m = b.match;
  const text = ctx._text ?? norm([it.title || '', it.body || ''].join(' '));
  const results = [];
  if (m.keywords.length) {
    const kws = m.keywords.flatMap(k => k === '@me' ? (ctx.my_names ?? []) : [k]);
    results.push(kws.some(k => termHit(text, k)));
  }
  if (m.channels.length) {
    const sets = ctx.channel_sets ?? {};
    const pats = m.channels.flatMap(c => CHANNEL_TOKENS.includes(c) ? (sets[c] ?? []) : [c]);
    results.push(!it.is_dm && pats.some(c => globMatch(c, it.channel || '')));
  }
  if (m.senders.length) {
    // v40: 送信者は表示名に加えて Slack の肩書き（sender_title）も見る。「ta」は単語一致（tanaka を TA にしない）
    const who = norm([it.sender || '', it.sender_title || ''].join(' '));
    results.push(Boolean(who.trim()) && m.senders.some(s => termHit(who, s)));
  }
  if (m.kinds.length) results.push(m.kinds.includes(it.kind));
  if (m.mention) results.push((ctx._mention ?? mentionType(it)) === m.mention);
  if (m.dm !== null) results.push(Boolean(it.is_dm) === m.dm);
  if (m.channel_scope) results.push((it.joined === false) === (m.channel_scope === 'not_joined'));
  const dt = itemDateParts(it);
  if (m.time) results.push(dt !== null && inWindow(dt.hm, m.time.start, m.time.end));
  if (m.weekdays.length) results.push(dt !== null && m.weekdays.includes(dt.weekday));
  if (m.sources?.length) {
    // ソース指定は「どこに効かせるか」の範囲なので、mode=any でも必ず満たす
    const srcs = it.sources ?? [it.source || 'slack'];
    if (!srcs.some(x => m.sources.includes(x))) return false;
    if (!results.length) results.push(true); // ソースだけを指定したブロック
  }
  if (!results.length) return false;
  const ok = m.mode === 'all' ? results.every(Boolean) : results.some(Boolean);
  if (ok && m.exclude_keywords.length && m.exclude_keywords.some(k => termHit(text, k))) return false;
  return ok;
}

/** 有効なブロックを順に当てる。戻り値: {adj, pin, mute, digest, matched: [...]} */
export function evaluate(blocks, it, ctx = {}) {
  const c = { ...ctx,
    _text: norm([it.title || '', it.body || ''].join(' ')),
    _mention: mentionType(it) };
  const res = { adj: 0, pin: null, mute: null, digest: null, matched: [] };
  for (const b of blocks) {
    if (!b.enabled || !blockMatches(b, it, c)) continue;
    const { op, value } = b.action;
    res.matched.push({ id: b.id, name: b.name, op, value });
    if (op === 'boost') res.adj += value;
    else if (op === 'suppress') res.adj -= value;
    else if (op === 'pin' && !res.pin) res.pin = b.name;
    else if (op === 'mute' && !res.mute) res.mute = b.name;
    else if (op === 'digest' && !res.digest) res.digest = b.name;
  }
  return res;
}

/** 興味ブロック（上げる/必ず重要）に1つでも当たったか。未参加チャンネルの拾い上げに使う。 */
export function interestHit(matched) {
  return matched.some(x => x.op === 'boost' || x.op === 'pin');
}
