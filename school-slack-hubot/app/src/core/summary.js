// 全ての連絡を一覧用に要点だけにする抽出要約（端末内の純関数・外部送信なし）。
// 挨拶・定型句・URLを落とし、「冒頭の要件」＋「期限・提出・日時など行動に関わる文」を元の順で並べ、文字数で切る。
// 短文（SUMMARY_MIN以下）も挨拶・定型句を落とした要点にする。落とすものが無ければ本文そのもの（空にしない）。
// 全文は item.body のまま残す（詳細を開くと全文）。
export const SUMMARY_MIN = 120;   // これ以下の短文は文を選ばず、挨拶・定型句だけ落として全部残す
export const SUMMARY_MAX = 110;   // 要約の最大文字数（…を含まない）

const GREETING = /^(お疲れ様です|お疲れさまです|おつかれさまです|こんにちは|こんばんは|おはようございます|いつもお世話になっております|お世話になっております|お世話になります|ご無沙汰しております|皆さん|みなさん|皆様|みなさま|生徒の皆さん|保護者の皆様)[、。!！\s]*$/;
const BOILER = /^(以上(です|、?よろしくお願いします)?|よろしくお願い(いた)?します|宜しくお願い(いた)?します|何卒よろしくお願い(いた)?します|ご確認ください|-{3,}|={3,}|※このメールは.*|このメールは送信専用.*)[。!！\s]*$/;
const KEY = /(締切|締め切り|〆切|期限|提出|までに|必須|必ず|申込|申し込み|申請|回答|返信|手続|持参|変更|中止|延期|休講|休校|集合|日時|場所|会場|\d{1,2}\s*[/月]\s*\d{1,2}|\d{1,2}:\d{2}|ください)/g;

const clean = (s) => String(s ?? '').replace(/https?:\/\/\S+/g, '').replace(/<@[A-Z0-9]+>|<!(here|channel|everyone)>/g, '').replace(/[ \t　]+/g, ' ');

function sentences(text) {
  const out = [];
  for (const line of clean(text).split(/\n+/)) {
    for (const s0 of line.split(/(?<=[。！？!?])/)) {
      const s = s0.trim().replace(/^[・\-*●■◆□◇>＞#]+\s*/, '');
      if (s.length < 2 || GREETING.test(s) || BOILER.test(s)) continue;
      // 「教務の田中です。」「〇〇と申します。」だけの名乗りは要点ではない（「明日の面談は10時からです。」は残す）
      if (s.length < 20 && (/と申します[。!！]?$/.test(s) || /^[^はがをにでへと、。]{1,15}の[^はがをにでへと、。]{1,8}です[。!！]?$/.test(s)) && !s.match(KEY)) continue;
      out.push(s);
    }
  }
  return out;
}

const cut = (s, n) => (Array.from(s).length > n ? Array.from(s).slice(0, n).join('').replace(/[、。\s]+$/, '') + '…' : s);

const join = (ss) => ss.reduce((out, s) => (out ? out + (/[。！？!?]$/.test(out) ? '' : '／') + s : s), '');

/** 要点の文字列（全ての連絡）。空・空白のみは null。要点が本文と実質同じ短文は本文をそのまま返す。terms: 検索語（含む文を優先）。 */
export function summarize(text, { terms = [], max = SUMMARY_MAX, min = SUMMARY_MIN } = {}) {
  const raw = String(text ?? '');
  const flat = raw.replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  const ss = sentences(raw);
  if (Array.from(raw.trim()).length <= min) {
    // 短文: 挨拶・名乗り・定型句・URLだけ落とす。何も残らなければ本文（意味を落とさない）。
    const j = join(ss);
    if (!j || j === flat || j.replace(/／/g, ' ') === flat) return raw.trim();
    return /https?:\/\//.test(raw) && !j.includes('リンク') ? j + '（リンクあり）' : j;
  }
  if (!ss.length) return cut(raw.replace(/\s+/g, ' ').trim(), max);
  const t = terms.map(x => String(x).toLowerCase()).filter(Boolean);
  const scored = ss.map((s, i) => ({ s, i, k: (s.match(KEY) || []).length * 2 + (t.some(x => s.toLowerCase().includes(x)) ? 10 : 0) }));
  const pick = new Set([0]);
  for (const x of [...scored].sort((a, b) => b.k - a.k || a.i - b.i)) {
    if (!x.k) break;
    pick.add(x.i);
    if (pick.size >= 3) break;
  }
  let out = '';
  for (const i of [...pick].sort((a, b) => a - b)) {
    const next = out ? out + (/[。！？!?]$/.test(out) ? '' : '／') + ss[i] : ss[i];
    if (out && Array.from(next).length > max) break;
    out = next;
  }
  return cut(out, max);
}

// ---------- v14: 一覧用の3点表示（何の連絡か／締切・日時／自分がすること） ----------
// 端末内の純関数。記号・絵文字コード・装飾記号を除き、期限切れは表示上の重要度を「参考」に下げる。

/** 絵文字コード（:mega:）・絵文字・装飾記号・Slack記法を除いて空白を詰める。 */
export function stripMarks(s) {
  return String(s ?? '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/<@[A-Z0-9]+>|<!(here|channel|everyone)>|<#[A-Z0-9]+\|?([^>]*)>/g, '$2')
    .replace(/:[a-z0-9_+\-']+:/gi, '')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}\u{1F3FB}-\u{1F3FF}]/gu, '')
    .replace(/[*_~`>|＊／/＝=＃#★☆◆◇■□●○◎▼▽▲△♪※【】〔〕\[\]≪≫《》<>:：\-ー―─━]+(?=\s|$)|(^|\s)[*_~`>|＊／/＝=＃#★☆◆◇■□●○◎▼▽▲△♪※:：\-―─━]+/g, '$1')
    .replace(/[*_~`|＊★☆◆◇■□●○◎▼▽▲△♪※【】]/g, ' ')
    .replace(/\\+/g, ' ')
    .replace(/[:：]{2,}/g, ' ')
    .replace(/[\s　]+/g, ' ')
    .replace(/^[\s、。,.:：／/・\-]+|[\s、,:：／/・\-]+$/g, '')
    .trim();
}

const WHAT_MAX = 42;
const LABEL_LINE = /^(開催日時|日時|日程|期間|場所|会場|対象|定員|締切|締め切り|〆切|応募締切|申込締切|提出期限|回答期限|期限|内容|詳細|持ち物|費用|参加費|URL|リンク|問い合わせ|お問い合わせ)[\s:：]/;
// 見出しではない定型・メタ表現（これだけの行は飛ばし、続く実題名を拾う）
const GENERIC = /^(重要な?お知らせ|お知らせ|ご案内|ご連絡|連絡|締切間近|リマインド|再掲|再送|お疲れさまです|お疲れ様です|おつかれさまです|こんにちは|こんばんは|おはようございます|皆さん|みなさん|皆様|みなさま)$/;
const META_PREFIX = /^(?:締切間近\s*\d*\s*[:：]*\s*|リマインド\s*[:：]*\s*|再掲\s*[:：]*\s*|再送\s*[:：]*\s*|重要なお知らせ\s*[:：]*\s*|お知らせ\s*[:：]\s*)+/;
const GREET_PREFIX = /^(?:お疲れさまです|お疲れ様です|おつかれさまです|こんにちは|こんばんは|おはようございます|いつもお世話になっております|お世話になっております|お世話になります|皆さん|みなさん|皆様|みなさま|生徒の皆さん)[、。!！\s]*/;


// 一行圧縮（文圧縮）: 日時・補足括弧・フィラー・丁寧述語を落とし、見出し名詞句に寄せる
function compressWhat(t) {
  return t
    .replace(/（[^）]{12,}）|\([^)]{12,}\)/g, '')
    .replace(/(?:\d{4}\s*[年/\-.]\s*)?\d{1,2}\s*[月/]\s*\d{1,2}\s*日?(?:\s*[（(][月火水木金土日祝・]+[)）])?(?:\s*\d{1,2}\s*[:：時]\s*\d{0,2}\s*分?)?/g, '')
    .replace(/(ぜひ|皆さん|みなさん|下記|上記|こちら|この度|このたび|改めて|なお|また、)/g, '')
    .replace(/(開催|実施|開始|募集|受付|公開|発表)(します|いたします|しました|しています|中です|です|ます)$/, '$1')
    .replace(/(を|が|に)+(?=(開催|実施|開始|募集|受付|公開|発表)$)/, '')
    .replace(/(の募集|の受付)(です|ます|中)?$/, '$1')
    .replace(/(することができます|できます)$/, 'できる')
    .replace(/(です|ます|でした|ました|ください|お願いします)$/, '')
    .replace(/[\s　]+/g, ' ').replace(/^[\s、。,.:：／/・\-]+|[\s、,:：／/・\-]+$/g, '').trim();
}

function shortWhat(s) {
  let t = stripMarks(s).replace(META_PREFIX, '').replace(GREET_PREFIX, '').replace(/^(重要|お知らせ|ご案内|連絡|再送|リマインド)[\s:：]*/, '');
  t = compressWhat(t.replace(/[。！!？?]+$/, ''));
  t = t.replace(/(についての?)?(お知らせ|ご案内|ご連絡|のお願い)$/, '').replace(/(について|の件)$/, '').replace(/の$/, '').replace(/[。！!？?]+$/, '').trim();
  const chars = Array.from(t);
  if (chars.length <= WHAT_MAX) return t;
  // 見切れ防止: 句読点・中黒の切れ目で切り、語の途中では切らない
  const head = chars.slice(0, WHAT_MAX).join('');
  const cutAt = Math.max(head.lastIndexOf('、'), head.lastIndexOf('・'), head.lastIndexOf(' '));
  return (cutAt >= 16 ? head.slice(0, cutAt) : head).replace(/[、。・\s]+$/, '').replace(/(に|で|を|は|が|へ|と|の)$/, '') + '…';
}

function whatCandidate(rawLine) {
  // 太字・【】で囲まれた見出しを最優先で取り出す
  const bold = String(rawLine).match(/\*+([^*]{4,60})\*+/)?.[1];
  const bracket = String(rawLine).match(/【([^】]{4,60})】/)?.[1];
  const heading = [bold, bracket].map(x => x && shortWhat(x)).find(x => x && !GENERIC.test(x));
  if (heading) return { what: heading, score: 100 };
  let best = null;
  for (const part of String(rawLine).split(/(?<=[。！？!?])/)) {
    let l = stripMarks(part).replace(META_PREFIX, '').replace(GREET_PREFIX, '').replace(META_PREFIX, '').trim();
    if (!l || GENERIC.test(l) || LABEL_LINE.test(l) || GREETING.test(l) || BOILER.test(l)) continue;
    if (/^\d{1,2}[/月]\d{1,2}/.test(l) && l.length < 22) continue;   // 日付だけの行
    if (/^(締切|締め切り|期限|日時|開催日時|応募締切|申込締切|提出期限)/.test(l) && /\d{1,2}[/月]\d{1,2}/.test(l)) continue;
    if (l.length < 20 && !/[\s\d]/.test(l) && (/と申します[。!！]?$/.test(l) || /^[^はがをにでへと、。]{1,15}の[^はがをにでへと、。]{1,8}です[。!！]?$/.test(l))) continue;
    const w = shortWhat(l);
    if (!w || GENERIC.test(w)) continue;
    // 見出しらしい短い行を優先し、長い丁寧文・締切案内文は下げる
    let score = 50 - Math.min(30, Math.max(0, Array.from(l).length - 30));
    if (!/[。！？!?]$/.test(l) && Array.from(l).length <= 42) score += 25;
    if (/(募集|説明会|講座|セッション|調査|アンケート|奨学金|大会|イベント|企画|面談|提出|申込|応募|開催)/.test(l)) score += 10;
    if (/(締切|期限|までに|ください|お願いします|です|ます)[。！!]?$/.test(l)) score -= 18;
    if (!best || score > best.score) best = { what: w, score };
  }
  return best;
}

/** 何の連絡か: 件名（#チャンネル名以外）→ 本文の見出し候補（定型・メタ行は飛ばす）。 */
export function whatOf(it) {
  const title = String(it?.title ?? '');
  if (title && title[0] !== '#' && shortWhat(title) && !GENERIC.test(shortWhat(title))) return shortWhat(title);
  const bodyText = stripMarks(String(it?.body ?? ''));
  const freq = new Map();
  for (let i = 0; i + 2 <= bodyText.length; i++) { const g = bodyText.slice(i, i + 2); if (/[ぁ-んァ-ヶ一-龠]/.test(g)) freq.set(g, (freq.get(g) || 0) + 1); }
  const centroid = (w) => { let n = 0; for (let i = 0; i + 2 <= w.length; i++) n += Math.min(3, (freq.get(w.slice(i, i + 2)) || 1) - 1); return Math.min(20, n); };
  let best = null;
  String(it?.body ?? '').split(/\n+/).slice(0, 12).forEach((line, i) => {
    const c = whatCandidate(line);
    if (!c) return;
    const score = c.score + centroid(c.what) - i * 4;   // 位置バイアス＋本文重心、同点なら早い行
    if (!best || score > best.score) best = { what: c.what, score };
  });
  return best?.what || shortWhat(title) || '連絡';
}

const MD = /(?:(\d{4})\s*[年/\-.]\s*)?(\d{1,2})\s*[月/]\s*(\d{1,2})\s*日?(?:\s*[（(][月火水木金土日祝・]+[)）])?\s*(?:(\d{1,2})\s*[:：時]\s*(\d{2})?\s*分?)?/;
const DUE_CUE = /締切|締め切り|〆切|しめきり|期限|までに|まで[。、！!\s]|まで$|提出日/;
const EVENT_CUE = /開催|日時|日程|実施|集合|開始|当日|予定/;

function baseYear(createdAt, now) {
  const d = new Date(createdAt || now);
  return Number.isFinite(d.getTime()) ? d : new Date(now);
}
function parseWhen(line, base) {
  const m = line.match(MD);
  if (!m) return null;
  const mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  let y = m[1] ? +m[1] : base.getFullYear();
  if (!m[1] && mo < base.getMonth() + 1 - 6) y++;          // 12月投稿の「1/10」は翌年
  const hh = m[4] != null ? +m[4] : null, mm = m[5] != null ? +m[5] : 0;
  const time = hh != null && hh <= 24 ? `${hh}:${String(mm).padStart(2, '0')}` : '';
  // 時刻なしはその日の終わりまで有効
  const end = hh != null && hh <= 24 ? new Date(y, mo - 1, d, hh, mm).getTime() : new Date(y, mo - 1, d, 23, 59, 59).getTime();
  return { label: `${mo}/${d}` + (time ? ' ' + time : ''), at: end };
}

/** 締切・日時。{kind:'締切'|'日時', label, at, expired} または null。 */
export function whenOf(it, now = Date.now()) {
  const base = baseYear(it?.created_at, now);
  const lines = (String(it?.title ?? '') + '\n' + String(it?.body ?? '')).split(/\n+|(?<=[。！？!?])/).map(stripMarks).filter(Boolean);
  let due = null, ev = null;
  for (const l of lines) {
    if (!due && DUE_CUE.test(l)) due = parseWhen(l, base);
    if (!ev && EVENT_CUE.test(l)) ev = parseWhen(l, base);
  }
  if (!due && it?.deadline?.due) {
    const [y, mo, d] = String(it.deadline.due).split('-').map(Number);
    if (y && mo && d) {
      const t = parseWhen(String(it.deadline.phrase || '').match(MD)?.[0] || `${mo}/${d}`, new Date(y, mo - 1, 1));
      due = t && t.label.startsWith(`${mo}/${d}`) ? t : { label: `${mo}/${d}`, at: new Date(y, mo - 1, d, 23, 59, 59).getTime() };
    }
  }
  if (due) return { kind: '締切', ...due, expired: due.at < now };
  if (ev) return { kind: '日時', ...ev, expired: ev.at < now };
  return null;
}

// 先に書いたものが優先。[正規表現, すること]
const NO_ACTION = /(対応|返信|回答|提出|返事|連絡)(は|も)?(不要|必要ありません|いりません)|ご放念|対応不要/;
const ACTIONS = [
  [/応募|エントリー/, '応募する'],
  [/申し?込|申請|登録/, '申し込む'],
  [/提出|送付|アップロード/, '提出する'],
  [/回答|アンケート|フォーム|投票/, '回答する'],
  [/予約/, '予約する'],
  [/返信|返事|リアクション/, '返信する'],
  [/支払|振込|振り込/, '支払う'],
  [/持参|持ってき/, '持っていく'],
  [/出席|参加|集合|来て/, '参加する'],
  [/確認して|ご確認|目を通|読んで|視聴/, '確認する'],
];
const REQUEST = /ください|下さい|お願い|までに|締切|締め切り|〆切|期限|必須|必ず|すること|しましょう|して(ね|な)|忘れず/;
const NOTICE_ONLY = /お知らせします|共有します|報告します|アップしました|公開しました|掲載しました|中止|延期|休講|休校|変更になりました|決定しました|終了しました/;

/** 自分が何をすればいいか（本文の動詞・定型から）。分からなければ「確認」。 */
export function todoOf(it) {
  const text = stripMarks(String(it?.title ?? '') + '\n' + String(it?.body ?? '')).replace(/\s+/g, ' ');
  if (NO_ACTION.test(text)) return '対応不要';
  const ss = text.split(/(?<=[。！？!?])|\s(?=\S+\s*[:：])/);
  for (const [re, label] of ACTIONS) if (ss.some(s => re.test(s) && REQUEST.test(s))) return label;
  // 「応募締切: 12/5」のような見出し形式
  for (const [re, label] of ACTIONS) if (new RegExp('(' + re.source + ')\\s*(締切|締め切り|〆切|期限)').test(text)) return label;
  if (NOTICE_ONLY.test(text)) return '確認だけ';
  return '確認';
}

/** 表示上の重要度（要対応／確認／参考）。level/score は変えない。期限切れは参考に下げる。 */
export const DISPLAY_LEVEL = { high: '要対応', medium: '確認', low: '参考' };
export function displayLevel(level, when) {
  if (when?.expired) return 'low';
  return DISPLAY_LEVEL[level] ? level : 'low';
}

/** 一覧用の3点。{what, when, todo, expired, display_level, text} */
export function brief(it, { now = Date.now() } = {}) {
  const what = whatOf(it);
  const w = whenOf(it, now);
  // 締切は残り日数だけを主表示（あと◯日／今日／◯日過ぎ）。正確な日時は exact に残し、詳細で見せる
  let when = '', days_left = null;
  if (w?.kind === '締切') {
    const d = new Date(w.at);
    const n = new Date(now);
    days_left = Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5);
    when = '締切 ' + (days_left > 0 ? `あと${days_left}日` : days_left < 0 ? `${-days_left}日過ぎ` : w.expired ? '今日（時刻を過ぎました）' : '今日');
  } else if (w) when = w.expired ? `終了（${w.label}）` : `${w.kind} ${w.label}`;
  const todo = w?.expired && w.kind === '締切' ? '対応不要（締切切れ）' : todoOf(it);
  const display_level = displayLevel(it?.level, w);
  return { what, when, todo, expired: Boolean(w?.expired), display_level, days_left, exact: w ? `${w.kind} ${w.label}` : '', text: [what, when, todo].filter(Boolean).join('｜') };
}
