// 朝の締切まとめ（任意機能・既定オフ）。締切が近い連絡を朝に1回だけまとめて知らせる。
// 端末内のみ。通知本文はアプリ内表示用（外部送信なし）。

export const DIGEST_DAYS = 3; // 今日〜3日以内の締切
export const DIGEST_CATCHUP_UNTIL = 12; // 朝に開けなかった日は正午まで追いつく

/** settings.extras.morning_digest を安全に読む。 */
export function digestConfig(settings) {
  const d = settings?.extras?.morning_digest ?? {};
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(d.time ?? ''));
  const hh = m ? Math.min(23, +m[1]) : 7, mm = m ? Math.min(59, +m[2]) : 30;
  return { enabled: d.enabled === true, time: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`, hh, mm };
}

function ymd(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 締切が近い（今日〜days日以内・期限切れでない・隠れていない）連絡を締切順に。 */
export function nearDeadlines(items, { now = new Date(), days = DIGEST_DAYS, limit = 10 } = {}) {
  const today = ymd(now);
  const limitDate = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
  const seen = new Set();
  return (items ?? [])
    .filter(it => !it.hidden && !it.expired && it.deadline?.due && it.deadline.due >= today && it.deadline.due <= limitDate)
    .filter(it => !seen.has(it.id) && seen.add(it.id))
    .sort((a, b) => a.deadline.due.localeCompare(b.deadline.due) || (b.score ?? 0) - (a.score ?? 0))
    .slice(0, limit)
    .map(it => ({
      id: it.id, due: it.deadline.due,
      days_left: Math.round((Date.parse(it.deadline.due + 'T00:00:00') - Date.parse(today + 'T00:00:00')) / 864e5),
      read: !!it.read, brief: it.brief?.text || it.summary || it.title || '',
      channel: it.channel ?? '', sender: it.sender ?? '', source: it.source ?? '',
    }));
}

/** 今この瞬間に朝まとめを出すべきか。1日1回、設定時刻〜正午の間だけ。 */
export function digestDue(settings, state, now = new Date()) {
  const cfg = digestConfig(settings);
  if (!cfg.enabled) return false;
  if (state?.morningDigestSent === ymd(now)) return false;
  const mins = now.getHours() * 60 + now.getMinutes();
  return mins >= cfg.hh * 60 + cfg.mm && now.getHours() < DIGEST_CATCHUP_UNTIL;
}

/** 通知ベル用エントリ。締切が0件の日は出さない（null）。 */
export function buildDigestEntry(items, { now = new Date() } = {}) {
  const near = nearDeadlines(items, { now });
  if (!near.length) return null;
  const label = d => d === 0 ? '今日' : d === 1 ? '明日' : `${d}日後`;
  return {
    id: `digest:${ymd(now)}`, type: 'digest', level: 'high',
    title: `朝の締切まとめ（${near.length}件）`,
    body: near.map(x => `・[${label(x.days_left)} ${x.due.slice(5).replace('-', '/')}] ${x.brief}`).join('\n'),
    at: now.toISOString(), count: near.length, items: near,
  };
}
