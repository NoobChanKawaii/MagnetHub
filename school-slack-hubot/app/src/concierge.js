// コンシェルジュ: 既定は端末内処理のみ。利用者が自分のGemini APIキーを設定した場合だけ、
// 伏せ字にした指示文を外部AIに送って操作に翻訳させる（連絡本文は送らない。concierge-ai.js）。
// 自然言語 → フィルター変更/整理の「提案」を作り、適用は確認後（applyProposal）にだけ行う。
// v40（作り直し）: v39 までの弱点 —「重要にしないで」を“上げる”と読む（否定を無視）、「これ隠して」で「これ」という語をミュート、
// 「削除して」「返信して」を黙ってミュート扱い、「面談？」の記号付きで検索が空振り、「AとBは拾って」を1語扱い、
// 取り消しはコンシェルジュの最後の1ブロックだけ — を直した。分からない時は決めつけず確認質問し、できないことは正直に断る。
import { newId, normalizeProfiles, normalizeBlock, blockMatches } from './core/filters.js';
import { loadLearning, forgetLearning, resetLearning, learningSummary, LEARNING_KEY } from './learning.js';
import { askConciergeAi } from './concierge-ai.js';

export const UNDO_KEY = 'concierge_undo';
const UNDO_MAX = 10;

const norm = (t) => String(t ?? '').normalize('NFKC').toLowerCase();
const PUNCT = /[。、！!？?「」『』（）()…〜~]+/g;
const STOP = /^(の|は|を|が|に|へ|と|も|から|まで|だけ|全部|すべて|やつ|もの|こと)+/;
const DEICTIC = /^(これ|それ|あれ|この|その|あの|ここ|そこ|あそこ|全部|ぜんぶ|なんか|なにか|何か|いい感じ|適当|いろいろ|色々|例の|あれこれ|今の|さっき)$/;
const VAGUE = /^(うるさい|うるさいの|邪魔|じゃま|多すぎ|多い|どうでもいい|つまらない|微妙|変な|余計|いらないの|いらないやつ)$/;
const GENERIC = /^(フィルター|プロファイル|ブロック|設定|既読|未読|整理|要点|まとめ|連絡|お知らせ|投稿|メッセージ|通知|もの|やつ)$/;
const SUFFIX = /(っぽい|ぽい|系|関係|関連|みたい|的|など|とか|あたり|まわり|周り)(の|な)?$/;
const VERB_TAIL = /(は|を|も)?(拾って|拾う|上げて|重要にして|必ず見せて|見せて|隠して|隠す|消して|ミュートして|下げて|弱めて|いらない|要らない|不要|通知して|教えて|ください|下さい|ほしい|欲しい|お願い|して|する|だよ|です|ます|隠さないで|消さないで|下げないで|上げないで|通知しないで|重要じゃない|重要ではない|重要でない|大事じゃない|重要にしないで|拾わないで|優先しないで)+\s*$/;

export function keywordsOf(text) {
  const cleaned = String(text).replace(PUNCT, ' ').trim()
    .replace(VERB_TAIL, '')
    .replace(/^(これからは|今後は|今後|これから)/, '');
  return cleaned.split(/[、,・\s]+|(?<=[^\s]{2})と(?=[^\s]{2})|(?<=[^\s]{2})や(?=[^\s]{2})|とか|および|及び|の(?=[^の]{2,})/)
    .map(s => s.replace(STOP, '').replace(/(は|を|が|の|も)$/, '').replace(SUFFIX, '').trim())
    .filter(s => s.length >= 2 && !DEICTIC.test(s) && !GENERIC.test(s) && !VAGUE.test(s))
    .slice(0, 4);
}

// 概念 → 実際に当てる語・チャンネル（「宣伝っぽいの」「雑談」などの言い方を、効く条件に直す）
const CONCEPTS = {
  宣伝: { keywords: ['宣伝', 'PR', '広告', 'キャンペーン', 'プレゼント', 'セール', '割引'] },
  広告: { alias: '宣伝' }, pr: { alias: '宣伝' },
  募集: { keywords: ['募集', '参加者募集', 'エントリー', '応募', '先着', '抽選'] },
  任意参加: { keywords: ['任意', '希望者', '参加自由', '自由参加', 'お気軽に'] }, 任意: { alias: '任意参加' },
  イベント: { keywords: ['イベント', '交流会', 'オフ会', '説明会', 'セミナー', 'ワークショップ', '大会'] },
  雑談: { keywords: [], channels: ['random', '*雑談*', '*zatsudan*', 'times-*', 'times_*', '*chat*'] },
  同好会: { keywords: ['同好会', '部活', 'サークル'], channels: ['*同好会*', 'club-*', '*-club', '*_club'] },
  部活: { alias: '同好会' }, サークル: { alias: '同好会' },
  締切: { keywords: ['締切', '締め切り', '〆切', '期限', 'までに'] }, 期限: { alias: '締切' },
  課題: { keywords: ['課題', 'レポート', '提出物', '宿題'] }, レポート: { alias: '課題' },
  面談: { keywords: ['面談', '三者面談', '個別相談', '面接'] },
  授業: { keywords: ['授業', '休講', '補講', '振替', '時間割'] },
  進路: { keywords: ['進路', '大学', '受験', '入試', '出願', 'オープンキャンパス'] },
};
function concept(k) {
  let c = CONCEPTS[norm(k)] ?? CONCEPTS[k];
  if (c?.alias) c = CONCEPTS[c.alias];
  return c ?? null;
}
function expandBlockTerms(keywords) {
  const kw = new Set(), ch = new Set();
  for (const k of keywords) {
    const c = concept(k);
    if (c) { (c.keywords.length ? c.keywords : []).forEach(x => kw.add(x)); (c.channels ?? []).forEach(x => ch.add(x)); if (!c.keywords.length && !c.channels) kw.add(k); }
    else kw.add(k);
  }
  return { keywords: [...kw].slice(0, 12), channels: [...ch] };
}
function expandKw(kw) {
  const out = new Set(kw.map(norm));
  for (const k of kw) { const c = concept(k); if (c) c.keywords.forEach(x => out.add(norm(x))); }
  return [...out];
}

function scopeOf(m) {
  const sources = [];
  if (/slack|スラック/i.test(m)) sources.push('slack');
  if (/gmail|メール|メイル/i.test(m)) sources.push('gmail');
  if (/n\s?lobby|nlobby|エヌロビー/i.test(m)) sources.push('nlobby');
  const channels = [...m.matchAll(/#([\w\-ぁ-んァ-ヶ一-龠ー]+)/g)].map(x => x[1]);
  const dm = /\bdm\b|ダイレクト|個人宛/i.test(m) ? true : null;
  const mention = /全体メンション|一斉|@channel|@here|全員宛/i.test(m) ? 'broadcast'
    : /自分宛|私宛|メンション(され|付き)/.test(m) ? 'direct' : '';
  return { sources, channels, dm, mention };
}

// 否定・解除は肯定より先に見る（「重要にしないで」を“上げる”と読まない）
const NEG_RE = [
  ['unmute', /(隠さないで|消さないで|ミュートしないで|非表示にしないで|隠すのやめて|ミュート(を)?(解除|外して|やめて)|隠れないように|見えるようにして)/],
  ['unsuppress', /(下げないで|弱めないで|下げるのやめて)/],
  ['suppress', /(重要じゃない|重要ではない|重要でない|大事じゃない|大事ではない|重要にしないで|上げないで|通知しないで|優先しないで|拾わないで|目立たせないで)/],
];
const OP_RE = [
  ['mute', /(隠して|消して|ミュート|いらない|要らない|不要|見たくない|出さないで|非表示)/],
  ['suppress', /(下げて|弱めて|優先度.*下|控えめに|目立たなく)/],
  ['boost', /(拾って|上げて|重要にして|大事にして|必ず見せて|見せて|通知して|優先して|逃したくない|見逃したくない)/],
];
const anyOp = (m) => NEG_RE.some(([, re]) => re.test(m)) || OP_RE.some(([, re]) => re.test(m));

function clauseBlock(clause) {
  const neg = NEG_RE.find(([, re]) => re.test(clause));
  const hit = neg ?? OP_RE.find(([, re]) => re.test(clause));
  if (!hit) return null;
  let body = clause, exclude = [];
  const ex = /(?:ただし|但し|except)(.+?)(?:は)?(?:除いて|以外|を除く|は別)/.exec(body) || /(.+?)以外/.exec(body);
  if (ex && ex[1].length <= 30) { exclude = keywordsOf(ex[1]); body = body.replace(ex[0], ''); }
  const scope = scopeOf(body);
  let kw = keywordsOf(body.replace(/#[\w\-ぁ-んァ-ヶ一-龠ー]+/g, '').replace(/slack|スラック|gmail|メール|n\s?lobby/gi, ''));
  kw = kw.filter(k => !/^(dm|メンション|全体|全体メンション|一斉|自分|個人|宛て?|自分宛|私宛)$/i.test(k));
  const deictic = /(これ|それ|あれ|この|その|あの)/.test(body) && !kw.length;
  if (!kw.length && !scope.channels.length && scope.dm == null && !scope.mention) return { op: hit[0], empty: true, deictic };
  const op = hit[0];
  return { op, keywords: kw, exclude_keywords: exclude, ...scope };
}
function itemText(i) {
  return norm([i.title, i.body, i.summary, i.brief?.text, i.channel, i.sender, i.source].filter(Boolean).join(' '));
}
function searchItems(items, keywords, { days = null } = {}) {
  const terms = expandKw(keywords);
  return items.filter(i => !i.hidden)
    .filter(i => days == null || (i.brief?.days_left != null && i.brief.days_left >= 0 && i.brief.days_left <= days))
    .map(i => ({ i, hits: terms.filter(t => itemText(i).includes(t)).length }))
    .filter(x => !terms.length || x.hits > 0)
    .sort((a, b) => b.hits - a.hits
      || ((a.i.brief?.days_left ?? 999) - (b.i.brief?.days_left ?? 999))
      || (b.i.score ?? 0) - (a.i.score ?? 0))
    .map(x => x.i);
}
const itemLine = (i) => '・' + (i.brief?.text || i.summary || i.title || '(無題)')
  + (i.channel ? `（#${i.channel}）` : i.source ? `（${i.source}）` : '') + (i.read ? '' : '［未読］');

// 読み取り専用で「できない」頼み（黙ってミュート等にすり替えない）
const CANT_RE = /(送信|送って|返信|返事|投稿|書き込|リアクション|いいね|削除|消去|ログアウト|ログイン|パスワード|退会|申し込んで|申込んで|応募して|提出して|参加登録|連絡して)(して|しといて|しておいて)?(ください|下さい|ほしい|欲しい|おいて|くれ|よ|お願い)?[。！!]*$/;
const UNDO_RE = /((さっき|直前|最後|今の)(の)?.{0,8}(取り消|戻して|やめて|キャンセル))|元に戻して|もとに戻して|やっぱり(やめ|なし|取り消)|^(取り消し|取消|取り消して|取消して|戻して|キャンセル|やっぱなし|なしで|アンドゥ|undo)[。！!]*$/i;

export function parseConcierge(message) {
  const m = String(message ?? '').trim().slice(0, 500);
  if (!m) return { intent: 'help' };
  if (/(何ができる|なにができる|できること|できないこと|使い方|ヘルプ|^help$)/i.test(m)) return { intent: 'help' };
  if (/^(こんにちは|こんばんは|おはよう|やあ|hello|hi)[。！!\s]*$/i.test(m)) return { intent: 'greeting' };
  // 学習の一言修正（「要る/要らない」の効きを直す）は「取り消し」より先に見る
  if (/学習/.test(m)) {
    if (/(リセット|全部消|全て消|すべて消|初期化)/.test(m)) return { intent: 'reset-learning' };
    if (/(止め|オフ|やめ|無効)/.test(m)) return { intent: 'set-learning', enabled: false };
    if (/(再開|オン|始め|有効)/.test(m)) return { intent: 'set-learning', enabled: true };
    if (/(消して|忘れて|取り消)/.test(m)) {
      const kw = keywordsOf(m.replace(/学習/g, ''));
      if (kw.length) return { intent: 'forget-learning', keywords: kw };
      return { intent: 'reset-learning' };
    }
    return { intent: 'learning-status' };
  }
  if (UNDO_RE.test(m)) return { intent: 'undo-last' };
  // 読み取り専用でできない頼み（返信・送信・削除・ログイン変更など）
  if (CANT_RE.test(m) && !/(既読|フィルター|ブロック|学習)/.test(m)) return { intent: 'cannot', what: m.match(CANT_RE)[1] };
  // フィルター自体を外す（「同好会のフィルターを消して」）
  if (/(フィルター|ブロック)/.test(m) && /(消して|削除|外して|取り消|やめて|解除)/.test(m)) {
    return { intent: 'remove-blocks', keywords: keywordsOf(m.replace(/(フィルター|ブロック)(を)?(消して|削除して|削除|外して|取り消して|やめて|解除して)?/g, '')), op: null };
  }
  if (/(既読|整理|片付け|片づけ)/.test(m) && !/(フィルター|ブロック)/.test(m)) {
    if (/(期限切れ|締切切れ|過ぎた|終わった)/.test(m)) return { intent: 'read-expired' };
    if (/(しないで|やめて|戻して)/.test(m)) return { intent: 'clarify', ask: 'read' };
    return { intent: 'read-all' };
  }
  if (/(集中|大事なものだけ)/.test(m) && /(して|切り替え|モード|プロファイル)/.test(m)) return { intent: 'profile', profile_id: 'focus' };
  if (/(ゆるく|ゆるい|活動も見)/.test(m)) return { intent: 'profile', profile_id: 'relaxed' };
  if (/(標準|普通|いつも通り|いつもどおり)/.test(m) && /(戻|切り替え|プロファイル)/.test(m)) return { intent: 'profile', profile_id: 'standard' };
  // 最重要のみ表示（「最重要以外来ないように」「重要だけ見せて」／解除は「全部表示に戻して」）
  if (/(最重要|重要|大事なもの|大事な連絡)(だけ|のみ)(見せて|表示|拾って|にして)?/.test(m)
      || /(最重要|重要|大事なもの|大事な連絡)(の連絡|のもの|な連絡)?以外.*(来ない|出さない|表示しない|隠して|いらない|更新)/.test(m)) {
    if (/(やめて|解除|戻して|オフ|なしにして)/.test(m)) return { intent: 'only-important', enabled: false };
    return { intent: 'only-important', enabled: true };
  }
  if (/(全部|すべて|全て)(表示|見せて|出して).*(戻して|ほしい|ください)?$/.test(m) && /(戻|全部表示|すべて表示)/.test(m)) {
    return { intent: 'only-important', enabled: false };
  }
  // 朝の締切まとめ（任意）のオン/オフ・時刻
  if (/(朝の締切|締切まとめ|朝まとめ|朝のまとめ)/.test(m)) {
    const tm = /(\d{1,2})\s*時(?:\s*(\d{1,2})\s*分)?/.exec(m);
    const time = tm ? `${String(Math.min(23, +tm[1])).padStart(2, '0')}:${String(Math.min(59, +(tm[2] ?? 0))).padStart(2, '0')}` : null;
    if (/(止め|オフ|やめ|いらない|不要)/.test(m)) return { intent: 'morning-digest', enabled: false, time };
    return { intent: 'morning-digest', enabled: true, time };
  }
  // 理由の質問（低い/隠れた理由を先に見る：「重要じゃないのはなぜ」）
  if (/(なぜ|なんで|どうして|理由)/.test(m)) {
    const low = /(低い|下が|重要じゃない|重要でない|大事じゃない|隠れ|消え|出ない|見えない|参考)/.test(m);
    const kw = keywordsOf(m.replace(/(なぜ|なんで|どうして|理由は?|って|なの|ですか|でしょう)/g, ' ')
      .replace(/(が|は)?(重要|大事|高い|低い|上に|下に|上が|下が|隠れ|消え|出ない|出てこない|見えない|参考|拾われ)(なの|に|な|で|じゃない|でない|ない|になって|になった|って|て)?(いる|る|た)?/g, ' ')
      .replace(/(これ|この|それ|その|あれ|あの)(連絡|お知らせ)?/g, ' '));
    return { intent: 'why', low, keywords: kw };
  }
  // 締切の質問（今週・明日・3日以内など）
  if (/(締切|期限|〆切)/.test(m) && /(教|ある|何|どれ|近い|今週|明日|今日|以内|一覧|リスト|[?？])/.test(m) && !anyOp(m)) {
    const dm2 = /(\d+)\s*日以内/.exec(m);
    const days = dm2 ? +dm2[1] : /今日/.test(m) ? 0 : /明日/.test(m) ? 1 : /今週|週間/.test(m) ? 7 : 3;
    return { intent: 'deadlines', days, keywords: keywordsOf(m.replace(/(締切|期限|〆切|今週|明日|今日|\d+\s*日以内|以内|教えて|ある|一覧|リスト|近い|は|の)/g, ' ')) };
  }
  if (/(要点|まとめて|何が大事|大事なの|今日の|未読.*(教|何|どれ)|状況)/.test(m) && !anyOp(m)) return { intent: 'summary' };
  // 連絡の検索・質問（「○○について教えて」「○○の連絡ある？」「○○いつ？」）
  if (/(について|の連絡|のお知らせ|探して|検索|ある[?？]?$|ありますか|あった[?？]?$|いつ|何件|教えて|[?？]$)/.test(m) && !anyOp(m)) {
    const kw = keywordsOf(m.replace(/(について|の連絡|のお知らせ|探して|検索して|検索|ありますか|ある|あった|いつ|何件|教えて|ください)/g, ' '));
    if (kw.length) return { intent: 'search', keywords: kw };
  }
  // 複合指示: 「Xは拾って、Yは隠して」のように節ごとに別の操作
  const clauses = m.split(/[、,。]|けど|けれど|あと(?=\S)|それと|それから|一方/).map(x => x.trim()).filter(Boolean);
  const blocks = [];
  for (const c of (clauses.length > 1 ? clauses : [m])) {
    const b = clauseBlock(c);
    if (b) { blocks.push(b); continue; }
    // 「ただし宣伝は除いて」のように操作語の無い除外の節は、直前の指示の除外条件にする
    const ex = /^(?:ただし|但し)?(.+?)(?:は|を)?(?:除いて|除く|以外|は別)/.exec(c);
    const prev = blocks[blocks.length - 1];
    if (ex && prev && !prev.empty) prev.exclude_keywords = [...(prev.exclude_keywords ?? []), ...keywordsOf(ex[1])];
  }
  const real = blocks.filter(b => !b.empty);
  if (!real.length && blocks.length) return { intent: 'clarify', ask: blocks[0].deictic ? 'deictic' : 'target', op: blocks[0].op };
  if (!real.length) return { intent: 'help', unknown: true };
  // 同じ語を「拾う」と「隠す」に同時に指定 → 決めつけず確認
  const seen = new Map();
  for (const b of real) for (const k of b.keywords) {
    const prev = seen.get(k);
    if (prev && prev !== b.op) return { intent: 'clarify', ask: 'conflict', keyword: k };
    seen.set(k, b.op);
  }
  const removes = real.filter(b => b.op === 'unmute' || b.op === 'unsuppress');
  if (removes.length && removes.length === real.length) {
    return { intent: 'remove-blocks', keywords: removes.flatMap(b => b.keywords), channels: removes.flatMap(b => b.channels), op: removes[0].op === 'unmute' ? 'mute' : 'suppress' };
  }
  const adds = real.filter(b => !removes.includes(b));
  if (adds.length > 1) return { intent: 'add-blocks', blocks: adds };
  return { intent: 'add-block', ...adds[0] };
}

const OP_TEXT = { boost: '上げて拾う', suppress: '下げる（表示は残す）', mute: '隠す（新着・通知から外す）' };

function explainItem(it, low) {
  const bd = (it.score_breakdown ?? []).filter(x => x.value && !/^基本点/.test(x.label));
  const pos = bd.filter(x => x.value > 0).sort((a, b) => b.value - a.value).slice(0, 4);
  const neg = bd.filter(x => x.value < 0).sort((a, b) => a.value - b.value).slice(0, 4);
  const fmt = (x) => `${x.label}（${x.value > 0 ? '+' : ''}${x.value}）`;
  const lv = { high: '重要', medium: '確認', low: '参考' }[it.level] ?? it.level;
  const head = `「${it.brief?.text || it.title || it.summary || '(無題)'}」は ${lv}（スコア ${it.score}）です。`;
  const hid = it.hidden ? `いまは「${it.hidden.label}」のため新着に出していません。` : '';
  const main = low
    ? (neg.length ? `下げている理由: ${neg.map(fmt).join('、')}。` : '下げる理由は特にありません（加点が少ないだけです）。') + (pos.length ? `加点: ${pos.map(fmt).join('、')}。` : '')
    : (pos.length ? `主な理由: ${pos.map(fmt).join('、')}。` : '締切や宛先などから判定しています。') + (neg.length ? `減点: ${neg.map(fmt).join('、')}。` : '');
  return head + hid + main + '違うと思ったら一覧の「要る／要らない」を押すか、「○○は下げて」「○○は拾って」と言ってください。';
}

function affectedCount(block, items) {
  try {
    const b = normalizeBlock(block);
    return items.filter(i => blockMatches(b, i, {})).length;
  } catch { return 0; }
}

/** 提案を作るだけ。ここでは何も変更しない。items は判定済み連絡（要点説明用）。 */
export function conciergeReply(message, { items = [], profiles = [], activeProfile = null, learning = null, learningOpt = {} } = {}) {
  const p = parseConcierge(message);
  const none = (reply, extra = {}) => ({ reply, proposal: null, ...extra });
  if (p.intent === 'learning-status') return none(learningSummary(learning ?? { votes: {} }, learningOpt));
  if (p.intent === 'reset-learning' || p.intent === 'forget-learning' || p.intent === 'set-learning') {
    const desc = p.intent === 'reset-learning' ? '学習の記録を全部消す'
      : p.intent === 'forget-learning' ? `「${p.keywords.join('・')}」の学習だけ消す`
      : p.enabled ? '学習を再開する' : '学習を止める（記録は残る）';
    return { reply: `${desc}提案です。よければ「適用する」を押してください（あとで「さっきの取り消して」で戻せます）。`,
      proposal: { type: p.intent, keywords: p.keywords, enabled: p.enabled, description: desc } };
  }
  if (p.intent === 'only-important') {
    if (!p.enabled) return { reply: '「最重要のみ表示」を解除して、全部表示に戻す提案です。よければ「適用する」を押してください。',
      proposal: { type: 'only-important', enabled: false, description: '最重要のみ表示を解除して全部表示に戻す' } };
    const hide = items.filter(i => !i.hidden && i.level !== 'high').length;
    return { reply: `最重要（重要判定）の連絡だけ表示し、それ以外は新着・通知から外す提案です。今の連絡では ${hide} 件が外れます。消えるわけではなく、「全部表示に戻して」か「取り消し」で戻せます。よければ「適用する」を押してください。`,
      proposal: { type: 'only-important', enabled: true, description: '最重要の連絡だけ表示する' } };
  }
  if (p.intent === 'morning-digest') {
    const desc = p.enabled ? `朝の締切まとめをオンにする${p.time ? `（${p.time}）` : ''}` : '朝の締切まとめをオフにする';
    return { reply: `${desc}提案です。締切が3日以内の連絡を朝に1回だけまとめます。よければ「適用する」を押してください。`,
      proposal: { type: 'morning-digest', enabled: p.enabled, time: p.time, description: desc } };
  }
  if (p.intent === 'greeting') {
    const unread = items.filter(i => !i.hidden && !i.read).length;
    return none(`こんにちは。未読は ${unread} 件です。「今日の要点」「今週の締切は？」「面談の連絡ある？」「なぜこれが重要？」のように聞いてください。フィルターの指示もできます（例:「同好会は拾って、雑談は隠して」）。`);
  }
  if (p.intent === 'cannot') {
    return none(`ごめんなさい、「${p.what}」はできません。MagnetHub は読み取り専用で、Slack・Gmail・N Lobby への送信・返信・投稿・リアクション・削除・申し込み・ログイン操作はしません（パスワードも扱いません）。できるのは、表示の絞り込み（拾う・下げる・隠す）、アプリ内の既読整理、学習の調整、連絡の検索と要点の説明です。表示から外したいだけなら「○○は隠して」と言ってください。`,
      { choices: ['今日の要点', '何ができる？'] });
  }
  if (p.intent === 'clarify') {
    if (p.ask === 'conflict') return none(`「${p.keyword}」を拾うのと隠すのを同時に頼まれました。どちらにしますか？`, { choices: [`${p.keyword}は拾って`, `${p.keyword}は隠して`] });
    if (p.ask === 'read') return none('既読の整理を取り消したい場合は「さっきの取り消して」と言ってください（コンシェルジュで既読にした分だけ戻せます）。', { choices: ['さっきの取り消して'] });
    const top = [...new Set(items.filter(i => !i.hidden && i.channel && !i.is_dm).map(i => i.channel))].slice(0, 3);
    const verb = { mute: '隠して', suppress: '下げて', boost: '拾って', unmute: '隠さないで', unsuppress: '下げないで' }[p.op] ?? '拾って';
    return none((p.ask === 'deictic' ? '「これ・それ」だと、どの連絡か分かりません。' : '何を対象にするか分かりませんでした。') +
      `キーワード・チャンネル名・送信元で教えてください。例:「同好会は${verb}」「#雑談は${verb}」「DMは${verb}」「宣伝は${verb}」`,
      { choices: [...top.map(c => `#${c}は${verb}`), `宣伝は${verb}`].slice(0, 4) });
  }
  if (p.intent === 'search') {
    const found = searchItems(items, p.keywords).slice(0, 6);
    if (!found.length) return none(`「${p.keywords.join('・')}」に当たる連絡は見つかりませんでした（${expandKw(p.keywords).slice(0, 6).join('・')} でも探しました）。隠れている連絡は数えていません。`);
    return none(`「${p.keywords.join('・')}」の連絡が ${found.length} 件${found.length >= 6 ? '以上' : ''}あります:\n` + found.map(itemLine).join('\n'));
  }
  if (p.intent === 'deadlines') {
    const found = searchItems(items, p.keywords, { days: p.days }).slice(0, 8);
    const label = p.days === 0 ? '今日' : p.days === 1 ? '明日まで' : `${p.days}日以内`;
    if (!found.length) return none(`${label}の締切${p.keywords.length ? `（${p.keywords.join('・')}）` : ''}はありません。`);
    return none(`${label}の締切 ${found.length} 件（近い順）:\n` + found.map(itemLine).join('\n'));
  }
  if (p.intent === 'why') {
    const pool = items.filter(i => p.low ? true : !i.hidden);
    let target = p.keywords.length ? searchItems(pool.map(i => ({ ...i, hidden: null })), p.keywords)[0] : null;
    if (p.keywords.length && !target) return none(`「${p.keywords.join('・')}」に当たる連絡が見つかりませんでした。連絡の件名の一部で聞いてみてください。`);
    if (!target) target = items.filter(i => !i.hidden && !i.read && !i.expired).sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
    if (!target) return none('未読の大事な連絡はありません。');
    return none(explainItem(target, p.low));
  }
  if (p.intent === 'undo-last') {
    return { reply: '直前にコンシェルジュで適用した変更を取り消す提案です。よければ「適用する」を押してください。',
      proposal: { type: 'undo-last', description: '直前のコンシェルジュの変更を取り消す' } };
  }
  if (p.intent === 'summary') {
    const vis = items.filter(i => !i.hidden);
    const unread = vis.filter(i => !i.read);
    const live = unread.filter(i => !i.expired);
    const top = [...live].sort((a, b) =>
      ((a.level === 'high' ? 0 : 1) - (b.level === 'high' ? 0 : 1))
      || ((a.brief?.days_left ?? 999) <= 3 ? 0 : 1) - ((b.brief?.days_left ?? 999) <= 3 ? 0 : 1)
      || (b.score ?? 0) - (a.score ?? 0)).slice(0, 5);
    const soon = live.filter(i => i.brief?.days_left != null && i.brief.days_left >= 0 && i.brief.days_left <= 3).length;
    const high = live.filter(i => i.level === 'high').length;
    const bySrc = {};
    for (const i of unread) bySrc[i.source ?? '?'] = (bySrc[i.source ?? '?'] ?? 0) + 1;
    const srcText = Object.entries(bySrc).map(([k, v]) => `${k} ${v}`).join('・');
    const lines = top.map(itemLine);
    return none(`未読 ${unread.length} 件（${srcText || 'なし'}）${high ? `、うち重要 ${high} 件` : ''}${soon ? `、3日以内の締切 ${soon} 件` : ''}です。` +
      (lines.length ? '大事な順に:\n' + lines.join('\n') : '期限内の大事な未読はありません。'));
  }
  if (p.intent === 'read-all' || p.intent === 'read-expired') {
    const target = p.intent === 'read-all' ? items.filter(i => !i.read) : items.filter(i => !i.read && i.expired);
    const label = p.intent === 'read-all' ? '未読を全部既読にする' : '期限切れの未読だけ既読にする';
    if (!target.length) return none(`${p.intent === 'read-all' ? '未読' : '期限切れの未読'}はありません。`);
    return { reply: `${label}整理を提案します（対象 ${target.length} 件）。アプリ内の表示だけで、Slack・Gmail・N Lobby 側の既読は変わりません。あとで「さっきの取り消して」で戻せます。よければ「適用する」を押してください。`,
      proposal: { type: p.intent, description: label, ids: target.flatMap(i => i.member_ids ?? [i.id]) } };
  }
  if (p.intent === 'profile') {
    const prof = profiles.find(x => x.id === p.profile_id);
    if (!prof) return none('そのプロファイルが見つかりませんでした。');
    if (activeProfile === prof.id) return none(`すでに「${prof.name}」を使っています。`);
    return { reply: `フィルターを「${prof.name}」に切り替える提案です（${prof.description || ''}）。よければ「適用する」を押してください。`,
      proposal: { type: 'activate-profile', profile_id: prof.id, description: `プロファイルを「${prof.name}」に切り替える` } };
  }
  if (p.intent === 'remove-blocks') {
    const prof = profiles.find(x => x.id === activeProfile) ?? profiles[0];
    const kws = (p.keywords ?? []).map(norm), chs = (p.channels ?? []).map(norm);
    const hits = (prof?.blocks ?? []).filter(b => b.enabled && (!p.op || b.action?.op === p.op)
      && (kws.some(k => norm(b.name).includes(k) || b.match.keywords.some(x => norm(x).includes(k) || k.includes(norm(x))) || b.match.channels.some(c => norm(c).includes(k)))
        || chs.some(c => b.match.channels.some(x => norm(x).includes(c)))));
    if (!hits.length) {
      const what = [...(p.keywords ?? []), ...(p.channels ?? []).map(c => '#' + c)].join('・') || '指定のもの';
      return none(p.op === 'mute'
        ? `「${what}」を隠しているフィルターは見つかりませんでした。今は隠していないはずです。見えない連絡があれば「なぜ○○が出ない？」と聞いてください。`
        : `「${what}」に当たるフィルターは見つかりませんでした。`);
    }
    const desc = `${hits.map(b => `「${b.name}」`).join('・')}を外す`;
    return { reply: `${desc}提案です（今の連絡のうち ${items.filter(i => hits.some(b => blockMatches(b, i, {}))).length} 件に効いていました）。よければ「適用する」を押してください。`,
      proposal: { type: 'remove-blocks', block_ids: hits.map(b => b.id), description: desc } };
  }
  if (p.intent === 'add-block' || p.intent === 'add-blocks') {
    const mk = (b) => {
      const t = expandBlockTerms(b.keywords);
      const label = [...b.keywords, ...b.channels.map(c => '#' + c)].join('・') || (b.dm ? 'DM' : b.mention === 'broadcast' ? '全体メンション' : b.mention === 'direct' ? '自分宛て' : '');
      return { id: newId(), name: ('コンシェルジュ: ' + label + (b.op === 'mute' ? '（隠す）' : b.op === 'suppress' ? '（下げる）' : '')).slice(0, 40), enabled: true,
        match: { mode: 'any', keywords: t.keywords, exclude_keywords: b.exclude_keywords ?? [],
          channels: [...(b.channels ?? []), ...t.channels], senders: [], kinds: [], mention: b.mention ?? '', dm: b.dm ?? null,
          channel_scope: '', time: null, weekdays: [], sources: b.sources ?? [] },
        action: { op: b.op, value: b.op === 'boost' ? 30 : b.op === 'suppress' ? 30 : 0 } };
    };
    const descOf = (b, blk) => `「${[...b.keywords, ...b.channels.map(c => '#' + c)].join('・') || (b.dm ? 'DM' : b.mention === 'broadcast' ? '全体メンション' : '自分宛て')}」を${OP_TEXT[b.op]}` +
      (b.exclude_keywords?.length ? `（${b.exclude_keywords.join('・')}は除く）` : '') +
      (b.sources?.length ? `［${b.sources.join('/')}のみ］` : '') +
      (blk.match.keywords.length > b.keywords.length || blk.match.channels.length > b.channels.length ? `［${[...blk.match.keywords, ...blk.match.channels.map(c => '#' + c)].slice(0, 6).join('・')} などに当てます］` : '');
    const list = p.intent === 'add-block' ? [p] : p.blocks;
    const blocks = list.map(mk);
    const desc = list.map((b, k) => descOf(b, blocks[k])).join('、');
    const counts = blocks.map(b => affectedCount(b, items.filter(i => !i.hidden || b.action.op !== 'mute')));
    const countText = `今の連絡のうち ${counts.join('件・')}件に効きます。`;
    const warn = counts.some(n => items.length >= 10 && n > items.length * 0.6) ? '範囲が広すぎるかもしれません（大半の連絡に当たります）。' : '';
    const hint = list.some(b => b.op === 'mute') ? '隠した連絡は「監視状態」や「なぜ○○が出ない？」で確認でき、「さっきの取り消して」で戻せます。' : '「さっきの取り消して」で戻せます。';
    if (blocks.length === 1) {
      return { reply: `${desc}フィルターを提案します。${countText}${warn}${hint}よければ「適用する」を押してください。`,
        proposal: { type: 'add-block', block: blocks[0], description: desc } };
    }
    return { reply: `${blocks.length}件まとめて提案します: ${desc}。${countText}${warn}${hint}よければ「適用する」を押してください。`,
      proposal: { type: 'add-blocks', blocks, description: desc } };
  }
  const help = '例えばこんなことができます。\n・質問:「今日の要点」「今週の締切は？」「面談の連絡ある？」「なぜこれが重要？」「なぜ○○が出ない？」\n・フィルター:「同好会は拾って、雑談は隠して」「宣伝っぽいのは下げて」「DMは必ず見せて」「全体メンションは弱めて」「○○は隠さないで」「さっきの取り消して」\n・整理:「未読を全部既読にして」「期限切れだけ整理して」\n・学習:「○○の学習を消して」「学習どうなってる？」\n・朝の締切まとめ（任意）:「朝の締切まとめを7時にオンにして」\nできないこと: 送信・返信・投稿・リアクション・削除・申し込み・ログイン操作（読み取り専用です）。\n変更は提案だけして、適用は確認後です。Gemini APIキーを設定すると、伏せ字にした指示文だけを外部AIに送って賢く翻訳します（連絡本文は送りません）。';
  return none(p.unknown ? 'すみません、どうしたいのか分かりませんでした。\n' + help : help, p.unknown ? { choices: ['今日の要点', '何ができる？'] } : {});
}

async function pushUndo(store, entry) {
  const log = ((await store.get(UNDO_KEY).catch(() => null)) ?? []).filter(x => x && x.type);
  log.push({ ...entry, at: new Date().toISOString() });
  await store.set(UNDO_KEY, log.slice(-UNDO_MAX));
}
async function activeProf(store, loadProfiles) {
  const profiles = await loadProfiles(store);
  const active = (await store.get('active_profile')) ?? profiles[0].id;
  return { profiles, prof: profiles.find(x => x.id === active) ?? profiles[0] };
}

/** 確認後の適用。権限はフィルター操作と整理整頓だけ（送信・削除・ログイン変更はしない）。適用ごとに取り消し記録を残す。 */
export async function applyProposal(store, proposal, { loadProfiles }) {
  const type = proposal?.type;
  const undoHint = '（取り消すなら「さっきの取り消して」）';
  if (type === 'add-block' || type === 'add-blocks') {
    const { profiles, prof } = await activeProf(store, loadProfiles);
    const add = type === 'add-block' ? [proposal.block] : (proposal.blocks ?? []);
    prof.blocks = [...prof.blocks, ...add];
    const saved = normalizeProfiles(profiles);
    await store.set('profiles', saved);
    const ids = saved.find(x => x.id === prof.id).blocks.slice(-add.length).map(b => b.id);
    await pushUndo(store, { type: 'add-blocks', profile_id: prof.id, block_ids: ids, description: proposal.description });
    return { ok: true, message: (add.length > 1 ? `フィルターに ${add.length} 件追加しました: ` : 'フィルターに追加しました: ') + (proposal.description ?? '') + undoHint };
  }
  if (type === 'remove-blocks') {
    const { profiles, prof } = await activeProf(store, loadProfiles);
    const want = new Set(proposal.block_ids ?? []);
    const removed = prof.blocks.map((b, i) => ({ b, i })).filter(x => want.has(x.b.id));
    if (!removed.length) return { ok: true, message: '外せるフィルターはありませんでした' };
    prof.blocks = prof.blocks.filter(b => !want.has(b.id));
    await store.set('profiles', normalizeProfiles(profiles));
    await pushUndo(store, { type: 'remove-blocks', profile_id: prof.id, removed });
    return { ok: true, message: 'フィルターを外しました: ' + removed.map(x => x.b.name).join('・') + undoHint };
  }
  if (type === 'undo-last') {
    const log = (await store.get(UNDO_KEY).catch(() => null)) ?? [];
    const last = log.pop();
    if (!last) {
      // 取り消し記録が無い（v39 以前に追加した等）場合は、従来どおり最後のコンシェルジュのブロックを外す
      const { profiles, prof } = await activeProf(store, loadProfiles);
      const idx = prof.blocks.map((b, i) => [b, i]).filter(([b]) => String(b.name ?? '').startsWith('コンシェルジュ:')).pop()?.[1];
      if (idx == null) return { ok: true, message: '取り消せるコンシェルジュの変更はありませんでした' };
      const [removed] = prof.blocks.splice(idx, 1);
      await store.set('profiles', normalizeProfiles(profiles));
      return { ok: true, message: '取り消しました: ' + removed.name };
    }
    let msg = '取り消しました: ' + (last.description ?? last.type);
    if (last.type === 'add-blocks' || last.type === 'remove-blocks') {
      const profiles = await loadProfiles(store);
      const prof = profiles.find(x => x.id === last.profile_id) ?? profiles[0];
      if (last.type === 'add-blocks') prof.blocks = prof.blocks.filter(b => !(last.block_ids ?? []).includes(b.id));
      else for (const { b, i } of [...(last.removed ?? [])].sort((x, y) => x.i - y.i)) prof.blocks.splice(Math.min(i, prof.blocks.length), 0, b);
      await store.set('profiles', normalizeProfiles(profiles));
    } else if (last.type === 'activate-profile') {
      if (last.prev) await store.set('active_profile', last.prev);
    } else if (last.type === 'read') {
      const back = new Set(last.ids ?? []);
      const raw = (await store.get('items')) ?? [];
      let n = 0;
      for (const it of raw) if (back.has(it.id) && it.read) { it.read = false; n++; }
      await store.set('items', raw);
      msg = `既読にした ${n} 件を未読に戻しました`;
    } else if (last.type === 'settings') {
      const settings = (await store.get('settings')) ?? {};
      for (const [k, v] of Object.entries(last.prev ?? {})) settings[k] = v;
      await store.set('settings', settings);
    } else if (last.type === 'learning') {
      await store.set(LEARNING_KEY, last.prev ?? { votes: {} });
    }
    await store.set(UNDO_KEY, log);
    return { ok: true, message: msg };
  }
  if (type === 'activate-profile') {
    const profiles = await loadProfiles(store);
    if (!profiles.some(x => x.id === proposal.profile_id)) throw new Error('そのプロファイルはありません');
    const prev = (await store.get('active_profile')) ?? profiles[0].id;
    await store.set('active_profile', proposal.profile_id);
    await pushUndo(store, { type: 'activate-profile', prev, description: proposal.description });
    return { ok: true, message: '切り替えました: ' + (proposal.description ?? '') + undoHint };
  }
  if (type === 'read-all' || type === 'read-expired') {
    const raw = (await store.get('items')) ?? [];
    const only = type === 'read-expired' ? new Set(proposal.ids ?? []) : null;
    const changed = [];
    for (const it of raw) {
      if (it.read) continue;
      if (only && !only.has(it.id)) continue;
      it.read = true; changed.push(it.id);
    }
    await store.set('items', raw);
    await pushUndo(store, { type: 'read', ids: changed, description: proposal.description });
    return { ok: true, message: `${changed.length} 件を既読にしました` + undoHint };
  }
  if (type === 'reset-learning' || type === 'forget-learning') {
    const prev = await loadLearning(store);
    const n = type === 'reset-learning' ? await resetLearning(store) : await forgetLearning(store, proposal.keywords ?? []);
    if (n) await pushUndo(store, { type: 'learning', prev, description: proposal.description });
    if (type === 'reset-learning') return { ok: true, message: `学習の記録を全部消しました（${n} 件）` + (n ? undoHint : '') };
    return { ok: true, message: n ? `学習を ${n} 件消しました: ${proposal.description ?? ''}${undoHint}` : 'その学習の記録はありませんでした' };
  }
  if (type === 'set-learning' || type === 'morning-digest' || type === 'only-important') {
    const settings = (await store.get('settings')) ?? {};
    const key = type === 'set-learning' ? 'learning' : 'extras';
    await pushUndo(store, { type: 'settings', prev: { [key]: structuredClone(settings[key] ?? {}) }, description: proposal.description });
    if (type === 'set-learning') settings.learning = { ...(settings.learning ?? {}), enabled: proposal.enabled === true };
    else if (type === 'only-important') settings.extras = { ...(settings.extras ?? {}), only_important: proposal.enabled === true };
    else settings.extras = { ...(settings.extras ?? {}),
      morning_digest: { ...(settings.extras?.morning_digest ?? {}), enabled: proposal.enabled === true,
        ...(proposal.time ? { time: proposal.time } : {}) } };
    await store.set('settings', settings);
    return { ok: true, message: '適用しました: ' + (proposal.description ?? '') + undoHint };
  }
  throw new Error('適用できない提案です');
}

/** 外部AIの検証済み plan → 提案。適用は従来どおり確認後（applyProposal）だけ。 */
export function conciergeReplyFromPlan(plan, ctx = {}) {
  const { items = [], profiles = [], activeProfile = null } = ctx;
  const none = (reply, extra = {}) => ({ reply, proposal: null, ...extra });
  switch (plan?.action) {
    case 'undo': return conciergeReply('取り消し', ctx);
    case 'profile': return conciergeReply({ standard: '標準に戻して', focus: '集中モードにして', relaxed: 'ゆるくして' }[plan.profile_id] ?? '何ができる？', ctx);
    case 'read_all': return conciergeReply('未読を全部既読にして', ctx);
    case 'read_expired': return conciergeReply('期限切れだけ整理して', ctx);
    case 'only_important': return conciergeReply(plan.enabled ? '最重要のみ拾って' : '全部表示に戻して', ctx);
    case 'morning_digest': return conciergeReply(plan.enabled ? `朝の締切まとめを${plan.time ? plan.time.replace(':', '時') + '分' : ''}にオンにして` : '朝の締切まとめをオフにして', ctx);
    case 'learning': return conciergeReply(plan.mode === 'reset' ? '学習をリセットして'
      : plan.mode === 'forget' ? `${(plan.keywords ?? []).join('と')}の学習を消して`
      : plan.mode === 'on' ? '学習を再開して' : plan.mode === 'off' ? '学習を止めて' : '学習どうなってる？', ctx);
    case 'cannot': return none(plan.reply || 'ごめんなさい、それはできません。MagnetHub は読み取り専用で、送信・返信・投稿・削除・申し込み・ログイン操作はしません。表示の絞り込みと整理ならできます。',
      { choices: ['今日の要点', '何ができる？'] });
    case 'clarify': return none(plan.question || 'どうしたいのか、もう少し具体的に教えてください。',
      plan.choices?.length ? { choices: plan.choices } : {});
    case 'help': return conciergeReply('何ができる？', ctx);
    case 'remove_blocks': {
      const prof = profiles.find(x => x.id === activeProfile) ?? profiles[0];
      const kws = (plan.keywords ?? []).map(norm), chs = (plan.channels ?? []).map(norm);
      const hits = (prof?.blocks ?? []).filter(b => b.enabled
        && (kws.some(k => norm(b.name).includes(k) || b.match.keywords.some(x => norm(x).includes(k) || k.includes(norm(x))) || b.match.channels.some(c => norm(c).includes(k)))
          || chs.some(c => b.match.channels.some(x => norm(x).includes(c)))));
      if (!hits.length) return none(`「${[...(plan.keywords ?? []), ...(plan.channels ?? []).map(c => '#' + c)].join('・')}」に当たるフィルターは見つかりませんでした。`);
      const desc = `${hits.map(b => `「${b.name}」`).join('・')}を外す`;
      return { reply: `${desc}提案です。よければ「適用する」を押してください。`,
        proposal: { type: 'remove-blocks', block_ids: hits.map(b => b.id), description: desc } };
    }
    case 'add_blocks': {
      const blocks = plan.blocks.map(b => {
        const t = expandBlockTerms(b.keywords);
        const label = [...b.keywords, ...b.channels.map(c => '#' + c), ...b.senders].join('・')
          || (b.dm ? 'DM' : b.mention === 'broadcast' ? '全体メンション' : '自分宛て');
        return { id: newId(), name: ('コンシェルジュ: ' + label + (b.op === 'mute' ? '（隠す）' : b.op === 'suppress' ? '（下げる）' : '')).slice(0, 40), enabled: true,
          match: { mode: 'any', keywords: t.keywords, exclude_keywords: b.exclude_keywords ?? [],
            channels: [...b.channels, ...t.channels], senders: b.senders ?? [], kinds: [], mention: b.mention ?? '', dm: b.dm ?? null,
            channel_scope: '', time: null, weekdays: [], sources: b.sources ?? [] },
          action: { op: b.op, value: b.op === 'boost' || b.op === 'suppress' ? 30 : 0 } };
      });
      const desc = plan.blocks.map(b => `「${[...b.keywords, ...b.channels.map(c => '#' + c), ...b.senders].join('・') || (b.dm ? 'DM' : b.mention === 'broadcast' ? '全体メンション' : '自分宛て')}」を${OP_TEXT[b.op] ?? '上げる'}`
        + (b.exclude_keywords?.length ? `（${b.exclude_keywords.join('・')}は除く）` : '')).join('、');
      const counts = blocks.map(b => affectedCount(b, items.filter(i => !i.hidden || b.action.op !== 'mute')));
      const head = plan.reply ? plan.reply + '\n' : '';
      return { reply: `${head}${desc}フィルターを提案します。今の連絡のうち ${counts.join('件・')}件に効きます。「取り消し」で戻せます。よければ「適用する」を押してください。`,
        proposal: blocks.length === 1
          ? { type: 'add-block', block: blocks[0], description: desc }
          : { type: 'add-blocks', blocks, description: desc } };
    }
    default: return conciergeReply('', ctx);
  }
}

const LOCAL_DATA_INTENTS = new Set(['summary', 'search', 'deadlines', 'why', 'greeting', 'help']);
/**
 * コンシェルジュ入口。連絡の中身が要る質問は端末内で答える（本文を外に出さないため）。
 * フィルター指示は、APIキー設定時だけ伏せ字の指示文を外部AIに翻訳させ、失敗したら端末内処理に落とす。
 */
export async function conciergeChat(message, ctx = {}, ai = {}) {
  const local = () => conciergeReply(message, ctx);
  const intent = parseConcierge(message).intent;
  if (!ai.apiKey) {
    const r = local();
    if (intent === 'help' && parseConcierge(message).unknown) {
      r.reply += '\n（コンシェルジュ画面で自分のGemini APIキーを設定すると、指示文だけを外部AIに送って、もっと自然な言い方も理解できるようになります。連絡本文は送りません）';
    }
    return r;
  }
  if (LOCAL_DATA_INTENTS.has(intent)) return local();
  try {
    const plan = await askConciergeAi({ message, apiKey: ai.apiKey, model: ai.model, known: ai.known ?? [], fetchFn: ai.fetchFn });
    return conciergeReplyFromPlan(plan, ctx);
  } catch {
    const r = local();
    r.reply += '\n（外部AIに接続できなかったため、端末内処理で答えています）';
    return r;
  }
}
