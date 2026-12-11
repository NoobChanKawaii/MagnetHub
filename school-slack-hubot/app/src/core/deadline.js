// 締切っぽい投稿の抽出。本文の日付表現を投稿時刻基準で実日付に直す。
// Python版 site/sitecore/deadline.py の移植。純関数のみ。

const CUE = /締切|締め切り|〆切|しめきり|期限|提出|までに|まで[。、！!\s]|まで$|本日中|今日中|明日中|今週中|今月中|due/i;
const WEEKDAYS = '月火水木金土日'; // 月=0

// (正規表現, 種類)。先に書いたものが優先。Python の (?<![来今]) は JS でも後読み可。
const PATTERNS = [
  [/(?:(\d{4})[年/\-.])?(\d{1,2})\s*[月/]\s*(\d{1,2})\s*日?/g, 'md'],
  [/本日中|今日中|今日まで|本日まで|本日[0-9０-９]|今日の/g, 'today'],
  [/明後日|あさって/g, 'd2'],
  [/明日|あした/g, 'd1'],
  [/来週\s*の?\s*([月火水木金土日])曜/g, 'nextwd'],
  [/今週\s*の?\s*([月火水木金土日])曜/g, 'thiswd'],
  [/(?<![来今])([月火水木金土日])曜日?\s*(?:まで|締|中)/g, 'wd'],
  [/今週中|今週末/g, 'eow'],
  [/今月中|今月末/g, 'eom'],
];

const DAY = 86400000;
// 日付は UTC の年月日として扱い、端末のタイムゾーンでずらさない
function utcDate(y, mo, d) {
  const t = Date.UTC(y, mo - 1, d);
  const dt = new Date(t);
  return (dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d) ? t : null;
}
function fmt(t) {
  const dt = new Date(t);
  const p = n => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())}`;
}
function weekdayMon(t) { return (new Date(t).getUTCDay() + 6) % 7; }

function baseDate(createdAt) {
  // Python版は datetime.fromisoformat(...).date()（その時刻の年月日）。文字列の年月日部をそのまま使う
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(createdAt ?? ''));
  if (m) {
    const t = utcDate(+m[1], +m[2], +m[3]);
    if (t !== null) return t;
  }
  const now = new Date();
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

function resolve(kind, m, base) {
  if (kind === 'md') {
    const y = m[1], mo = +m[2], d = +m[3];
    if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
    const year = y ? +y : new Date(base).getUTCFullYear();
    let t = utcDate(year, mo, d);
    if (t === null) return null;
    if (!y && t < base - 60 * DAY) t = utcDate(year + 1, mo, d); // 12月に「1/10まで」なら翌年
    return t;
  }
  if (kind === 'today') return base;
  if (kind === 'd1') return base + DAY;
  if (kind === 'd2') return base + 2 * DAY;
  if (kind === 'nextwd' || kind === 'thiswd' || kind === 'wd') {
    const wd = WEEKDAYS.indexOf(m[1]);
    if (kind === 'nextwd') return base + (7 - weekdayMon(base)) * DAY + wd * DAY;
    if (kind === 'thiswd') return base + (wd - weekdayMon(base)) * DAY;
    return base + ((wd - weekdayMon(base)) % 7 + 7) % 7 * DAY;
  }
  if (kind === 'eow') return base + (6 - weekdayMon(base)) * DAY;
  if (kind === 'eom') {
    const dt = new Date(base);
    return Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 1) - DAY;
  }
  return null;
}

/** 締切らしき表現があれば {due: "YYYY-MM-DD", phrase} を返す。無ければ null。
 *  日付だけ（例:「12/20 に集会」）は締切とみなさない。締切を示す語が近くにあるときだけ拾う。 */
export function extractDeadline(text, createdAt = null) {
  text = text || '';
  if (!CUE.test(text)) return null;
  const base = baseDate(createdAt);
  let best = null;
  for (const [pat, kind] of PATTERNS) {
    pat.lastIndex = 0;
    for (const m of text.matchAll(pat)) {
      const lo = Math.max(0, m.index - 25), hi = Math.min(text.length, m.index + m[0].length + 25);
      if (!CUE.test(text.slice(lo, hi))) continue; // 手がかり語が前後25文字以内
      const due = resolve(kind, m, base);
      if (due === null) continue;
      if (!best || due < best[0]) {
        best = [due, text.slice(Math.max(0, m.index - 8), m.index + m[0].length + 12).trim()];
      }
    }
  }
  if (!best) {
    const m = /至急|本日中|今日中/.exec(text); // 日付なしの締切表現
    if (m) return { due: fmt(base), phrase: text.slice(Math.max(0, m.index - 8), m.index + m[0].length + 12).trim() };
    return null;
  }
  return { due: fmt(best[0]), phrase: best[1] };
}
