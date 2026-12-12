// v40: 重要度選別（端末内・純関数・外部送信なし）。
// 「重要表示なのに全然重要でない」の真因（v39 まで）:
//  ① Slack の一斉同報（<!channel>/<!here>）を「自分宛てメンション」と誤認（個人宛て扱い→根拠ありで「高」素通り）
//  ② 収集項目の基本点は一律 50 で、締切・期限・までに・変更・予約・キャンパス…のキーワードの重ね掛けだけで加点し、
//     任意参加・募集・宣伝・同報イベントと、必須の提出・手続きを区別していなかった
//  ③ 送信者の区分・宛先（個人/一斉）・行動要求の強さ・締切の種類と近さ・新しさ・既読を見ていなかった
// ここでは収集時に分かる信号を洗い出して点数と理由（内訳）にし、最後に「重要」へ上げてよい根拠が無ければ上限をかける。
import { mentionType, norm, termHit, globMatch, CHANNEL_TOKENS } from './filters.js';

export const ROLE_LABEL = { staff: '教職員', mentor: 'メンター', ta: 'TA', official: '公式（学校）', bot: '自動配信・bot', student: '生徒', unknown: '' };
export const STRENGTH_LABEL = { required: '必須の指示', request: '依頼', optional: '任意参加・募集', promo: '宣伝・PR', info: 'お知らせのみ', none: '対応不要' };
export const DUE_KIND_LABEL = { submission: '提出', procedure: '手続き', meeting: '面談', class: '授業・試験', application: '応募・申込', event: 'イベント開催日', other: '期限' };

const STAFF_RE = /先生|教諭|教員|担任|教務|事務局|事務室|学務|職員|スタッフ|staff|校長|教頭|進路指導|キャリア(担当|支援|センター)|サポート(デスク|センター|チーム)|学習サポート|運営事務/;
const MENTOR_RE = /メンター|mentor|チューター|tutor/;
const STUDENT_RE = /生徒会|在校生|[1-3１-３]年生|高校生|中等部生|生徒(?!指導)/;
const REQUIRED_STRONG = /必須|義務|必修|未提出|再提出|要回答|要返信|締切厳守|期限厳守|欠席扱い|出席必須|全員(提出|回答|参加必須|必ず)|生徒全員|対象者全員|提出がない場合|提出しないと|単位(認定|が出|を落|に関わ|になりません)/;
const REQUIRED_WEAK = /必ず|(提出|回答|返信)を?お待ち(して|申し)|提出してください|提出して下さい|提出すること|提出をお願い|回答してください|回答して下さい|回答をお願い|返信してください|返信をお願い|忘れずに|対象者は|該当者は|期限内に|までに(提出|回答|返信|手続|申請|支払)/;
const OPTIONAL_RE = /任意|ぜひ(ご|お)?(来場|越し|立ち寄り|見に|遊びに|応募)|お越し(ください|下さい)|ご来場(ください|下さい|お待ち)|(ご参加|ご来場|お越し|お立ち寄り)を?お待ち(して|申し)|希望者|希望する(人|方)|興味(の|が)?ある(人|方|生徒)|参加(は)?自由|自由参加|お気軽に|気軽に|奮って|ふるって|ぜひ(ご)?参加|参加者(を)?募集|(メンバー|部員|仲間|スタッフ|出演者|運営)(を)?募集|募集(中|します|しています|開始|しております)|エントリー(受付|募集|開始)|申(し)?込(み)?受付|先着|抽選|定員|参加費|どなたでも|誰でも参加|参加したい(人|方)|気になる(人|方)|見学(歓迎|自由|ok)|お待ちして(い)?ます|歓迎します|参加をお待ち|応募(を)?お待ち|お誘い/;
const PROMO_RE = /宣伝|広告|【pr】|\[pr\]|(^|[\s　])pr([\s　:：]|$)|キャンペーン|セール|割引|クーポン|プレゼント|フォロー(して|お願い)|拡散|ご紹介|紹介します|新発売|発売|配信開始|チャンネル登録|高評価|いいね|見てね|遊びに来て|ライブ配信|販売|グッズ|スポンサー|協賛|告知です|宣伝です|お得/;
const REQUEST_RE = /ください|下さい|お願いします|お願いいたします|お願い致します|してね|しましょう|すること|頂けますか|いただけますか|できますか|ますか[?？]|[?？]\s*$/;
const INFO_RE = /お知らせします|共有します|報告します|公開しました|掲載しました|アップしました|更新しました|発行しました|だより|便り|ニュースレター|newsletter|まとめました/;
// お便り・ニュースレター（紹介記事の寄せ集め。中の語で重要にしない）
const NEWSLETTER_RE = /だより|便り|ニュースレター|newsletter|号です|号を(公開|発行)|マガジン|メルマガ/;
const NO_ACTION_RE = /(対応|返信|回答|提出|返事|連絡|参加)(は|も)?(不要|必要ありません|いりません|しなくて大丈夫)|ご放念|対応不要/;
const SAFETY_RE = /休校|警報|安否|災害|避難|地震|台風|大雨|臨時休業/;
const CLASS_CHANGE_RE = /休講|授業変更|補講|振替(授業)?|時間割(の)?変更|教室変更|試験(日|時間)?(の)?変更/;

const DUE_KINDS = [
  ['meeting', /面談|個別相談|三者面談|面接|カウンセリング/],
  ['procedure', /手続|申請|支払|学費|授業料|証明書|奨学金|振込|振り込|口座|保険|届(け|出)|願書|出願|履修|登録(して|を|の締切|期限)/],
  ['submission', /提出|課題|レポート|提出物|アップロード|回答|アンケート|フォーム|返信|書類|宿題/],
  ['application', /応募|エントリー|申込|申し込|参加申|募集|予約受付|参加登録/],
  ['class', /授業|スクーリング|休講|補講|振替|時間割|試験|テスト|追試|再試|出席/],
  ['event', /開催|イベント|説明会|セミナー|ワークショップ|交流会|オフ会|大会|ライブ|配信|講演|発表会|体験会|見学会|フェス|祭/],
];
const ACTIONABLE_DUE = new Set(['submission', 'procedure', 'meeting', 'class']);

const ANNOUNCE_CH = /^(info|news|announce|お知らせ|連絡|周知|全体|普通科|オン通|事務)|お知らせ|announce|_info|info_|連絡網|全体連絡/;
const CLUB_CH = /同好会|部活|club|サークル|circle|(^|[-_])bu([-_]|$)|部$/;
const CHATTER_CH = /random|雑談|zatsudan|(^|[-_])times([-_]|$)|^times|chat|自己紹介|趣味|free/;

function roleOf(it) {
  if (it.is_bot) return 'bot';
  const who = norm([it.sender || '', it.sender_title || ''].join(' '));
  if (STAFF_RE.test(who)) return 'staff';
  if (MENTOR_RE.test(who)) return 'mentor';
  if (termHit(who, 'ta') || /ティーチングアシスタント/.test(who)) return 'ta';
  if (it.source === 'nlobby') return 'official';
  if (STUDENT_RE.test(who)) return 'student';
  return 'unknown';
}

function channelKind(it, channelSets) {
  if (it.source === 'gmail') return 'mail';
  if (it.source === 'nlobby') return 'board';
  if (it.channel_type === 'mpim') return 'group_dm';
  if (it.is_dm) return 'dm';
  const ch = norm(it.channel);
  const inSet = (tok) => (channelSets?.[tok] ?? []).some(p => globMatch(p, ch));
  if (inSet('@course')) return 'course';
  if (CHATTER_CH.test(ch)) return 'chatter';
  if (CLUB_CH.test(ch)) return 'club';
  if (inSet('@common') || ANNOUNCE_CH.test(ch)) return 'announce';
  return 'channel';
}

/** 締切の種類（本文の語から）。必須の指示つき応募は手続き扱い。 */
export function dueKindOf(text, required) {
  for (const [kind, re] of DUE_KINDS) {
    if (!re.test(text)) continue;
    if (kind === 'application' && required) return 'procedure';
    return kind;
  }
  return 'other';
}

/** 行動要求の強さ。required / request / optional / promo / info / none */
export function actionStrengthOf(text) {
  if (NO_ACTION_RE.test(text)) return 'none';
  const promo = PROMO_RE.test(text), optional = OPTIONAL_RE.test(text);
  if (REQUIRED_STRONG.test(text)) return 'required';
  if (REQUIRED_WEAK.test(text) && !promo && !optional && !NEWSLETTER_RE.test(text)) return 'required';
  if (promo) return 'promo';
  if (NEWSLETTER_RE.test(text)) return 'info';
  if (optional) return 'optional';
  if (REQUEST_RE.test(text)) return 'request';
  if (INFO_RE.test(text)) return 'info';
  return 'info';
}

const LEAD = 140;
/**
 * 項目の信号を洗い出す。it は判定中の項目（deadline は期限切れを除いた生きている締切）。
 * ctx: { now(ms), myNames, channelSets, daysLeft }
 */
export function importanceSignals(it, ctx = {}) {
  const title = String(it.title || ''), body = String(it.body || '');
  const text = norm(title + '\n' + body);
  const lead = norm(title + '\n' + Array.from(body).slice(0, LEAD).join(''));
  // 件名＋本文の最初の1文（安全・休講の判定用。長文の奥の「災害時の連絡先」等では上げない）
  const plain = body.replace(/<[@#!][^>]*>/g, ' ').replace(/[@＠](channel|here|everyone)\b/gi, ' ').trim();
  const head = norm(title + '\n' + Array.from(plain.split(/[。\n！]|!(?=\s|$)/)[0] ?? '').slice(0, 60).join(''));
  const newsletter = NEWSLETTER_RE.test(lead);
  const mention = mentionType(it);
  const role = roleOf(it);
  const chan = channelKind(it, ctx.channelSets);
  const myName = (ctx.myNames ?? []).some(n => norm(n).length >= 2 && termHit(text, n));
  const humanDm = chan === 'dm' && role !== 'bot';
  const personal = humanDm || mention === 'direct' || myName;
  const strength = actionStrengthOf(lead + '\n' + text);
  const required = strength === 'required';
  const due = it.deadline?.due ?? null;
  const daysLeft = due && Number.isFinite(ctx.daysLeft) ? ctx.daysLeft : null;
  const dueKind = due ? dueKindOf(lead + '\n' + text, required) : null;
  const actionableDue = Boolean(due) && (ACTIONABLE_DUE.has(dueKind) || (required && dueKind !== 'event'));
  const optionalLike = strength === 'optional' || strength === 'promo' || (!required && (dueKind === 'application' || dueKind === 'event'));
  const broadcast = mention === 'broadcast' || chan === 'announce' || chan === 'board' || (chan === 'mail' && role === 'bot');
  // 公式の発信か（教職員・メンター・TA・学校の掲示・お知らせ系チャンネル・自分のコース・メール）。生徒どうしの投稿の「締切」は根拠にしない
  const official = ['staff', 'mentor', 'ta', 'official'].includes(role) || ['announce', 'course', 'board'].includes(chan) || (chan === 'mail' && role !== 'bot');
  const copies = (it.dup_count ?? 0) + (it.similar?.length ?? 0);
  const nowSec = (ctx.now ?? Date.now()) / 1000;
  const ageDays = it.ts ? Math.max(0, (nowSec - it.ts) / 86400) : null;
  return {
    role, chan, mention, personal, humanDm, myName, strength, required, dueKind, daysLeft, actionableDue, optionalLike,
    broadcast, official, copies, ageDays, read: Boolean(it.read), pastDue: Boolean(ctx.pastDue),
    safety: SAFETY_RE.test(head) && strength !== 'promo' && !newsletter,
    classChange: CLASS_CHANGE_RE.test(head) && !newsletter,
    request: REQUEST_RE.test(text) || required,
  };
}

/** 信号 → 加点・減点（内訳つき）。プリセットのブロックと二重にならない軸だけを足す。 */
export function signalAdjustments(sig) {
  const lines = [];
  const add = (label, value) => { if (value) lines.push({ label, value }); };
  // 行動要求の強さ
  if (sig.strength === 'required') add('行動要求: 必須・全員対象の指示', 10);
  else if (sig.strength === 'promo') add('行動要求: 宣伝・PR（自分がすべきことは無い）', -20);
  else if (sig.strength === 'optional') add('行動要求: 任意参加・募集（参加は自由）', -12);
  else if (sig.strength === 'none') add('行動要求: 対応不要と書かれている', -10);
  else if (sig.strength === 'info' && !sig.personal) add('行動要求: お知らせのみ（依頼なし）', -5);
  // 締切の近さ×種類（提出・手続き・面談・授業だけ。任意の応募締切やイベント開催日は加点しない）
  if (sig.actionableDue && sig.daysLeft != null && sig.daysLeft >= 0) {
    const v = sig.daysLeft <= 1 ? 15 : sig.daysLeft <= 3 ? 10 : sig.daysLeft <= 7 ? 5 : 0;
    add(`締切: ${DUE_KIND_LABEL[sig.dueKind] ?? '期限'} ${sig.daysLeft === 0 ? '今日' : 'あと' + sig.daysLeft + '日'}`, v);
  }
  // 送信者区分（教職員・メンター・TA の加点はプリセット「先生・スタッフ」側。ここは自動配信と生徒の一般投稿だけ）
  if (sig.role === 'bot' && !sig.required && sig.dueKind !== 'procedure') add('送信者: 自動配信・bot', -10);
  if (sig.role === 'student' && !sig.personal && !sig.required) add('送信者: 生徒の一般投稿', -5);
  // 一斉同報の重複（同じ内容が複数チャンネル・複数回）
  if (sig.copies >= 2 && !sig.personal) add(`同じ内容が${sig.copies + 1}か所に一斉配信`, -5);
  // 新しさ・既読（期限の生きている連絡は下げない）
  const live = sig.actionableDue && sig.daysLeft != null && sig.daysLeft >= 0;
  if (!live && sig.ageDays != null && sig.ageDays > 14) add(`古い連絡（${Math.floor(sig.ageDays)}日前）`, -10);
  else if (!live && sig.ageDays != null && sig.ageDays > 5) add(`少し古い連絡（${Math.floor(sig.ageDays)}日前）`, -5);
  if (!live && sig.read) add('既読で締切の無い連絡', -5);
  return lines;
}

/**
 * 最終方針: 「重要」へ上げてよい根拠が無いものに上限、本当に必要なものに下限をかける。
 * opt: { th:{high,medium}, userIntent(利用者の明示ブロック/学習で拾っている), userPin, vote(1|-1|0) }
 * 戻り値: { score, lines:[{label,value}], reason }
 */
export function applyImportancePolicy(score, sig, opt = {}) {
  const th = opt.th ?? { high: 80, medium: 60 };
  const lines = [];
  let s = score;
  const cap = (max, label) => { if (s > max) { lines.push({ label, value: max - s }); s = max; } };
  const floor = (min, label) => { if (s < min) { lines.push({ label, value: min - s }); s = min; } };
  if (opt.vote < 0) { cap(th.medium - 1, 'あなたが「要らない」にした連絡'); return { score: s, lines }; }
  if (opt.vote > 0) { floor(th.high, 'あなたが「要る」にした連絡'); return { score: s, lines }; }
  const near = sig.actionableDue && sig.daysLeft != null && sig.daysLeft >= 0 && (sig.official || sig.required || sig.personal);
  const intent = opt.userIntent || opt.userPin;
  // 「必ず重要」: 自作ブロックは常に、既定のブロック（至急・緊急など）は宣伝・任意参加でない時だけ
  if (opt.userPin || (opt.pinned && !(sig.strength === 'promo' || sig.optionalLike))) floor(th.high, `ブロック「${opt.pinned || '必ず重要'}」で必ず重要`);
  // 下限: 必須が埋もれない
  if (sig.required && near && sig.daysLeft <= 3) floor(th.high, `必須の${DUE_KIND_LABEL[sig.dueKind] ?? '対応'}で締切が近い（${sig.daysLeft === 0 ? '今日' : 'あと' + sig.daysLeft + '日'}）`);
  if (sig.personal && ['staff', 'mentor', 'ta'].includes(sig.role) && sig.request && sig.strength !== 'promo')
    floor(th.high, `${ROLE_LABEL[sig.role]}から自分宛ての依頼`);
  if (sig.safety) floor(th.high, '安全・休校に関わる連絡');
  if (sig.classChange && (sig.personal || sig.chan === 'course')) floor(th.high, '自分の授業の変更・休講');
  if (intent) return { score: s, lines }; // 利用者が明示的に拾っているもの（自作ブロック・学習）は上限をかけない
  // 締切を過ぎた一斉連絡は「重要」から外す（自分宛ての催促・安全情報は残す）
  if (sig.pastDue && !sig.personal && !sig.safety) cap(th.high - 1, '締切を過ぎた連絡のため「確認」まで');
  // 上限: 任意参加・宣伝・同報イベントは原則「重要」にしない
  const evidence = sig.personal || sig.required || sig.safety || (near && sig.daysLeft <= 7)
    || (sig.classChange && (sig.chan === 'course' || sig.role === 'staff'));
  if (sig.strength === 'promo' && !sig.personal) cap(th.medium - 1, '宣伝・PRのため「参考」まで');
  else if (sig.chan === 'chatter' && !sig.personal && !sig.required) cap(th.medium - 1, '雑談チャンネルの一般投稿のため「参考」まで');
  else if (s < th.high) return { score: s, lines };
  else if (sig.optionalLike && !sig.personal) cap(th.high - 1, '任意参加・募集・イベント告知のため「確認」まで');
  else if (sig.broadcast && !sig.personal && !sig.required && !sig.safety && !(near && sig.daysLeft <= 3))
    cap(th.high - 1, '一斉同報で自分への必須の依頼・近い締切が無いため「確認」まで');
  else if (!evidence) cap(th.high - 1, sig.actionableDue && !sig.official
    ? '生徒どうしの投稿で公式の依頼ではないため「確認」まで'
    : '行動が要る根拠（必須・近い締切・個人宛てなど）が無いため「確認」まで');
  return { score: s, lines };
}

export { CHANNEL_TOKENS };
