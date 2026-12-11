// 項目1件の総合判定。Python版 site/sitecore/store.py enrich() のスコア計算核の移植。
// 保存・通信・通知・リンク生成は含まない（アプリ側の責務）。純関数のみ。
import { blockMatches, evaluate, interestHit, mentionType, norm } from './filters.js';
import { extractDeadline } from './deadline.js';

export const PRIORITY_ADJ = { high: 10, normal: 0, low: -15 };
export const SYSTEM_KINDS = new Set(['login_required', 'login_ok']);

/** Google Classroomの課題通知か（既定で除外。ユーザーが本当にいらないと明言）。 */
export function isClassroomAssignment(it) {
  const t = norm([it.title || '', it.body || '', it.sender || '', it.url || it.permalink || ''].join(' '));
  const classroom = /google\s*classroom|classroom\.google\.com|no-?reply@classroom/.test(t);
  const assignment = /新しい課題|課題が投稿|課題の投稿|new assignment|assignment (posted|created)/.test(t);
  return assignment && (classroom || /^新しい課題/.test(norm(it.title || '')));
}

export const OVERLAP_CAP = 10;     // 2番目以降の上げるブロックの合計上限
export const WEAK_PIN_BOOST = 10;  // 根拠が弱い「必ず重要」の代わりの加点
export const LEAD_CHARS = 80;      // 件名＋本文冒頭として見る文字数

const isPersonal = (it) => Boolean(it.is_dm) || (Boolean(it.is_mention) && mentionType(it) === 'direct');

function weakKeywordPin(pinName, blocks, it) {
  const b = blocks.find(x => x.enabled && x.name === pinName && x.action?.op === 'pin');
  const m = b?.match;
  if (!m?.keywords?.length) return false;
  // キーワード以外の条件（送信者・チャンネル・DM・メンション・種類）付きのブロックは利用者の明示意図として尊重
  if (m.senders?.length || m.channels?.length || m.kinds?.length || m.mention || m.dm != null) return false;
  if (isPersonal(it)) return false;
  const lead = norm((it.title || '') + ' ' + Array.from(it.body || '').slice(0, LEAD_CHARS).join(''));
  return !m.keywords.some(k => k !== '@me' && norm(k) && lead.includes(norm(k)));
}

// 本当に行動が要る根拠（これが無いものは「高」にしない）
const ACTION_WORDS = /締切|締め切り|〆切|期限|提出|必須|必ず|要回答|回答して|返信|申込|申し込み|申請|手続き|至急|緊急|休講|休校|警報|安否/;
/** 高判定に値する根拠があるか。DM・個人宛てメンション・締切の推定・必ず重要・件名/冒頭の行動語。 */
export function actionEvidence(it) {
  if (SYSTEM_KINDS.has(it.kind)) return true;
  if (isPersonal(it) || it.deadline || it.filter?.pinned) return true;
  const lead = norm((it.title || '') + ' ' + Array.from(it.body || '').slice(0, LEAD_CHARS).join(''));
  return ACTION_WORDS.test(lead);
}

/**
 * it: enrich 前の項目（title/body/channel/sender/kind/source/is_dm/is_mention/joined/score/created_at）。
 * opt: {
 *   blocks,               // 有効プロファイルのブロック（正規化済み）
 *   myNames, channelSets, // フィルター文脈
 *   thresholds: {high, medium},
 *   channelPriority,      // 'high'|'normal'|'low'|null（チャンネル設定）
 *   rules: [{keyword, weight}],        // 共通キーワード
 *   managedRules: [{keyword, weight, sources}], // 配布ルール（署名検証済みのものだけ渡す）
 *   learned: {channel, sender}, learningCap,    // フィードバック学習
 *   unjoinedRequiresInterest,          // 未参加は興味ブロック必須か
 *   focus: {blocks, keepDm, label}|null, // 一時上書き（フォーカス）
 * }
 * 戻り値: スコア・重要度・隠す理由・締切・内訳など（Python版 enrich の該当フィールドと同名）。
 */
export function judgeItem(it, opt = {}) {
  const th = opt.thresholds ?? { high: 80, medium: 60 };
  const system = SYSTEM_KINDS.has(it.kind);
  const base = Number.isFinite(Math.trunc(it.score)) ? Math.trunc(it.score || 0) : 0;
  const text = norm([it.title || '', it.body || '', it.channel || ''].join(' '));
  const breakdown = [{ label: it.judge ? `基本点（${it.judge}）` : '基本点', value: base }];
  let adj = 0;

  const pri = opt.channelPriority;
  if (pri && PRIORITY_ADJ[pri]) {
    adj += PRIORITY_ADJ[pri];
    breakdown.push({ label: `チャンネル優先度 ${pri}`, value: PRIORITY_ADJ[pri] });
  }
  for (const r of opt.rules ?? []) {
    if (norm(r.keyword) && text.includes(norm(r.keyword))) {
      adj += r.weight;
      breakdown.push({ label: `共通キーワード「${r.keyword}」`, value: r.weight });
    }
  }
  for (const r of opt.managedRules ?? []) {
    const src = it.source || 'slack';
    if ((!r.sources?.length || r.sources.includes(src)) && norm(r.keyword) && text.includes(norm(r.keyword))) {
      adj += r.weight;
      breakdown.push({ label: `配布ルール「${r.keyword}」`, value: r.weight });
    }
  }

  const fctx = { my_names: opt.myNames ?? [], channel_sets: opt.channelSets ?? {} };
  const ev = system
    ? { adj: 0, pin: null, mute: null, digest: null, matched: [] }
    : evaluate(opt.blocks ?? [], it, fctx);
  // 上げるブロックが重なったら、いちばん強いもの以外は半分だけ、しかも合計 OVERLAP_CAP まで
  // （長文はキーワードを多数含みやすく、重ね掛けで何でも最重要に見えていたため）
  const boosts = ev.matched.filter(m => m.op === 'boost' && m.value).sort((a, b) => b.value - a.value);
  let extra = 0;
  boosts.forEach((m, k) => {
    let v = k === 0 ? m.value : Math.floor((m.value + 1) / 2);
    if (k) { v = Math.max(0, Math.min(v, OVERLAP_CAP - extra)); extra += v; }
    if (!v) return;
    adj += v;
    breakdown.push({ label: `ブロック「${m.name}」` + (k ? '（重なり半減）' : ''), value: v });
  });
  for (const m of ev.matched) {
    if (m.op === 'suppress' && m.value) {
      adj -= m.value;
      breakdown.push({ label: `ブロック「${m.name}」`, value: -m.value });
    }
  }

  let learned = 0;
  if (!system && opt.learned) {
    const lc = it.is_dm ? 0 : (opt.learned.channel?.[it.channel] ?? 0);
    const ls = opt.learned.sender?.[it.sender] ?? 0;
    const cap = opt.learningCap ?? 0;
    learned = Math.max(-cap, Math.min(cap, lc + ls));
    if (learned) {
      adj += learned;
      breakdown.push({ label: 'フィードバック学習', value: learned });
    }
  }

  // 「必ず重要」がキーワードだけで当たり、その語が件名・冒頭にも無い長文の奥にあるだけなら根拠が弱い。
  // （例: お便りの末尾の「災害時の連絡先」）個人宛てでなければ最重要に固定せず、ふつうの加点に留める。
  if (ev.pin && !system && weakKeywordPin(ev.pin, opt.blocks ?? [], it)) {
    breakdown.push({ label: `ブロック「${ev.pin}」（本文の奥の語だけなので加点のみ）`, value: WEAK_PIN_BOOST });
    adj += WEAK_PIN_BOOST;
    ev.pin = null;
  }
  let score = Math.max(0, Math.min(100, base + adj));
  if (ev.pin && score < th.high) {
    breakdown.push({ label: `ブロック「${ev.pin}」で必ず重要`, value: th.high - score });
    score = th.high;
  }
  const level = score >= th.high ? 'high' : score >= th.medium ? 'medium' : 'low';

  let hidden = null;
  if (!system) {
    if (isClassroomAssignment(it) && !ev.pin) hidden = { kind: 'classroom', label: 'Google Classroomの課題通知（既定で除外）' };
    else if (opt.strictProfile && !isPersonal(it) && !ev.pin
        && (ev.mute || !ev.matched.some(m => m.op === 'boost' && m.value))) {
      // 集中プロファイル: 大事なものだけ。上げるブロックに当たらない連絡は新着・通知から隠す（ミュートより理由を優先）
      hidden = { kind: 'focus', label: '集中フィルター外（大事なものだけ表示）' };
    }
    else if (ev.mute && !ev.pin) hidden = { kind: 'mute', label: `ミュート（${ev.mute}）` };
    else if (it.joined === false && opt.unjoinedRequiresInterest && !interestHit(ev.matched)) {
      hidden = { kind: 'unjoined', label: '未参加チャンネル（興味ブロックに当たらない）' };
    } else if (opt.focus) {
      const keep = opt.focus.keepDm && it.is_dm;
      if (!keep && !opt.focus.blocks.some(b => blockMatches(b, it, fctx))) {
        hidden = { kind: 'focus', label: `フォーカス外（${opt.focus.label || '一時的な絞り込み'}）` };
      }
    }
  }

  return {
    base_score: base,
    score,
    level,
    score_breakdown: breakdown,
    mention_type: mentionType(it),
    deadline: system ? null : extractDeadline((it.title || '') + '\n' + (it.body || ''), it.created_at),
    hidden,
    rescued: !system && !it.is_mention && !it.is_dm && base < th.medium && score >= th.medium,
    demoted: !system && Boolean(it.is_mention) && base >= th.medium && score < th.medium,
    filter: { matched: ev.matched, learned, pinned: ev.pin, digest: ev.digest },
    hold: ev.digest || null,
  };
}
