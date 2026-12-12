// コンシェルジュ外部AI（任意・利用者自身の Gemini APIキー）。
// 送るのは「伏せ字にした指示文」と操作スキーマだけ。連絡の件名・本文・送信者一覧・件数は一切送らない。
// 既知のチャンネル名・送信者名・自分の名前が指示文に出たら《対象N》に置き換え、
// AIの返答に残った《対象N》は端末内でのみ元の名前に戻す（名前そのものは外に出ない）。
// AIの出力は信用しない: 許可した操作・値だけを検証して通し、それ以外は確認質問に落とす。

export const AI_MODEL_DEFAULT = 'gemini-flash-latest';
export const AI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/';
const ACTIONS = ['add_blocks', 'remove_blocks', 'undo', 'profile', 'read_all', 'read_expired',
  'only_important', 'morning_digest', 'learning', 'clarify', 'cannot', 'help'];
const OPS = ['boost', 'suppress', 'mute', 'pin'];
const SOURCES = ['slack', 'gmail', 'nlobby'];

export function redactInstruction(message, known = []) {
  let text = String(message ?? '').slice(0, 500);
  const map = {};
  const names = [...new Set((known ?? []).map(x => String(x ?? '').trim()).filter(x => x.length >= 2))]
    .sort((a, b) => b.length - a.length).slice(0, 200);
  for (const name of names) {
    if (!text.includes(name)) continue;
    const token = `《対象${Object.keys(map).length + 1}》`;
    map[token] = name;
    text = text.split(name).join(token);
  }
  text = text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '《メール》')
    .replace(/https?:\/\/\S+/g, '《URL》')
    .replace(/(?<!\d)0\d{1,4}[- ]?\d{1,4}[- ]?\d{3,4}(?!\d)/g, '《電話》')
    .replace(/\b[UC][A-Z0-9]{8,}\b/g, '《ID》')
    .replace(/(?<!\d)\d{7,}(?!\d)/g, '《番号》')
    .replace(/@(?!(channel|here|everyone|all)\b)[\w.-]+/gi, '《宛先》');
  return { text, map };
}

const PROMPT = `あなたは学校連絡アプリ MagnetHub のコンシェルジュの「指示の翻訳係」です。
利用者の指示文だけが渡されます。連絡の本文は渡されませんし、推測で補ってはいけません。
指示を、アプリ内で実行できる操作のJSONに翻訳してください。JSONだけを返してください。

許可する action:
- add_blocks: フィルター追加。blocks:[{op:"boost|suppress|mute|pin",keywords:[],exclude_keywords:[],channels:[],senders:[],sources:["slack|gmail|nlobby"],mention:"direct|broadcast|",dm:true|false|null}]
- remove_blocks: フィルター解除。keywords:[],channels:[]
- undo: 直前の変更の取り消し（「取り消し」「やっぱなし」単独もこれ）
- profile: profile_id:"standard|focus|relaxed"
- read_all / read_expired: アプリ内の既読整理
- only_important: enabled:true/false（「最重要だけ」「重要以外来ないように」「大事なものだけ見せて」は true、「全部表示に戻して」「最重要だけをやめて」は false）
- morning_digest: enabled, time:"HH:MM"|null
- learning: mode:"status|reset|forget|on|off", keywords:[]
- clarify: 曖昧で決められない時。question と choices（最大4個の短い候補文）
- cannot: 送信・返信・投稿・削除・申し込み・ログイン操作など読み取り専用でできない頼み
- help: 使い方の質問・挨拶・意味が取れない時

厳守:
- 否定を読み違えない（「重要にしないで」は boost ではない。対象が分かるなら suppress、曖昧なら clarify）
- 《対象N》などの伏せ字はそのまま keywords/channels/senders に入れる。実名を推測しない
- 指示に無いキーワードを勝手に足さない。ただし「宣伝っぽい」等の概念は代表語を2〜4語まで補ってよい
- 複合指示は blocks を分ける。「ただし○○は除いて」は exclude_keywords
- 対象が特定できない指示（「これ隠して」等）は clarify
- reply には利用者への短い日本語の説明（1〜2文）。適用は確認後なので断定しない`;

export function buildGeminiRequest(redactedText) {
  return {
    systemInstruction: { parts: [{ text: PROMPT }] },
    contents: [{ role: 'user', parts: [{ text: `指示文: ${redactedText}` }] }],
    generationConfig: { temperature: 0.1, maxOutputTokens: 900, responseMimeType: 'application/json' },
  };
}

const strList = (v, max = 8) => (Array.isArray(v) ? v : [])
  .map(x => String(x ?? '').trim().slice(0, 40)).filter(Boolean).slice(0, max);

function restore(v, map) {
  let s = String(v ?? '');
  for (const [token, name] of Object.entries(map)) s = s.split(token).join(name);
  return s.replace(/《(対象\d+|メール|URL|電話|ID|番号|宛先)》/g, '').trim();
}

/** AIのJSONを検証して安全な plan にする。不正なら clarify に落とす（決めつけて実行しない）。 */
export function parseAiPlan(raw, map = {}) {
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { obj = null; }
  }
  const clarify = (q) => ({ action: 'clarify', question: q || 'どうしたいのか、もう少し具体的に教えてください。', choices: [], reply: '' });
  if (!obj || typeof obj !== 'object' || !ACTIONS.includes(obj.action)) return clarify();
  const plan = { action: obj.action, reply: restore(obj.reply, map).slice(0, 300) };
  if (obj.action === 'add_blocks') {
    plan.blocks = (Array.isArray(obj.blocks) ? obj.blocks : []).slice(0, 4).map(b => ({
      op: OPS.includes(b?.op) ? b.op : 'boost',
      keywords: strList(b?.keywords).map(x => restore(x, map)).filter(Boolean),
      exclude_keywords: strList(b?.exclude_keywords).map(x => restore(x, map)).filter(Boolean),
      channels: strList(b?.channels).map(x => restore(x, map).replace(/^#/, '')).filter(Boolean),
      senders: strList(b?.senders).map(x => restore(x, map)).filter(Boolean),
      sources: strList(b?.sources).filter(x => SOURCES.includes(x)),
      mention: ['direct', 'broadcast'].includes(b?.mention) ? b.mention : '',
      dm: b?.dm === true ? true : b?.dm === false ? false : null,
    })).filter(b => b.keywords.length || b.channels.length || b.senders.length || b.mention || b.dm !== null);
    if (!plan.blocks.length) return clarify('何を対象にするか分かりませんでした。キーワードやチャンネル名で教えてください。');
  }
  if (obj.action === 'remove_blocks') {
    plan.keywords = strList(obj.keywords).map(x => restore(x, map)).filter(Boolean);
    plan.channels = strList(obj.channels).map(x => restore(x, map).replace(/^#/, '')).filter(Boolean);
    if (!plan.keywords.length && !plan.channels.length) return clarify('どのフィルターを外すか教えてください。');
  }
  if (obj.action === 'profile') {
    if (!['standard', 'focus', 'relaxed'].includes(obj.profile_id)) return clarify();
    plan.profile_id = obj.profile_id;
  }
  if (obj.action === 'only_important') plan.enabled = obj.enabled !== false;
  if (obj.action === 'morning_digest') {
    plan.enabled = obj.enabled !== false;
    plan.time = /^\d{2}:\d{2}$/.test(obj.time ?? '') ? obj.time : null;
  }
  if (obj.action === 'learning') {
    plan.mode = ['status', 'reset', 'forget', 'on', 'off'].includes(obj.mode) ? obj.mode : 'status';
    plan.keywords = strList(obj.keywords).map(x => restore(x, map)).filter(Boolean);
  }
  if (obj.action === 'clarify') {
    plan.question = restore(obj.question, map).slice(0, 200) || 'どうしたいのか、もう少し具体的に教えてください。';
    plan.choices = strList(obj.choices, 4).map(x => restore(x, map)).filter(Boolean);
  }
  return plan;
}

/** 指示文（伏せ字済み）だけを Gemini に送り、検証済み plan を返す。失敗は例外（呼び出し側で端末内処理に落とす）。 */
export async function askConciergeAi({ message, apiKey, model = AI_MODEL_DEFAULT, known = [], fetchFn = globalThis.fetch, timeoutMs = 20000 }) {
  if (!apiKey) throw new Error('ai-not-configured');
  const { text, map } = redactInstruction(message, known);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetchFn(AI_ENDPOINT + encodeURIComponent(model || AI_MODEL_DEFAULT) + ':generateContent', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(buildGeminiRequest(text)),
      signal: ctrl.signal,
      credentials: 'omit', referrerPolicy: 'no-referrer',
    });
  } finally { clearTimeout(timer); }
  if (!res?.ok) throw new Error('ai-http-' + (res?.status ?? 'unknown'));
  const data = await res.json();
  const out = data?.candidates?.[0]?.content?.parts?.map(p => p.text ?? '').join('') ?? '';
  if (!out) throw new Error('ai-empty');
  return parseAiPlan(out, map);
}
