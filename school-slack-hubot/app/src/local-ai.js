// ローカルAI判定（端末内のみ・外部送信なし・モデルDLなし）。
// 文字n-gram TF-IDFコサイン類似で「行動が必要な連絡」「興味」原型との近さを測る軽量意味判定。
// 将来の埋め込みモデル（WebGPU等）は provider 差し込み口のみ用意し、既定は内蔵方式。
// v40: 「興味・参加系」に近いほど加点していたため、任意参加・募集の告知ほど重要に見えていた（選別の誤りの一因）。
// 興味は理由表示だけにして点は付けない。行動語から「予約・確認・変更・登録・更新」等の一般語を外し、宣伝側に募集・先着・抽選等を足した。
const PROTOTYPES = {
  action: '提出 締切 期限 必須 回答 再提出 未提出 返信 休講 持参 支払い 手続き 申請',
  interest: '同好会 イベント 募集 参加 作品 発表 大会 交流 企画 告知 開催',
  noise: '宣伝 広告 セール 割引 クーポン キャンペーン おすすめ ランキング 先着 抽選 無料 プレゼント フォロー 拡散 お気軽に 参加者募集',
};
const norm = s => String(s ?? '').toLowerCase().replace(/\s+/g, ' ');
function grams(text) {
  const t = norm(text).replace(/[^a-z0-9ぁ-んァ-ヶ一-龠ー]/g, '');
  const m = new Map();
  for (let n = 2; n <= 3; n++) for (let i = 0; i + n <= t.length; i++) {
    const g = t.slice(i, i + n); m.set(g, (m.get(g) || 0) + 1);
  }
  return m;
}
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (const v of a.values()) na += v * v;
  for (const [k, v] of b) { nb += v * v; if (a.has(k)) dot += a.get(k) * v; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
const PROTO_VECS = Object.fromEntries(Object.entries(PROTOTYPES).map(([k, v]) => [k, grams(v)]));

/** 項目1件のローカルAI補正。adj は -10..+10、理由付き。純関数・通信なし。 */
export function localAiJudge(item, { enabled = true } = {}) {
  if (!enabled || item?.kind === 'login_required') return { adj: 0, reasons: [], sims: {} };
  const vec = grams([item?.title, item?.body, item?.channel].filter(Boolean).join(' '));
  const sims = Object.fromEntries(Object.entries(PROTO_VECS).map(([k, v]) => [k, +cosine(vec, v).toFixed(3)]));
  let adj = Math.round(sims.action * 50 - sims.noise * 45);
  adj = Math.max(-10, Math.min(10, adj));
  const reasons = [];
  if (sims.action >= 0.08) reasons.push('行動が必要な連絡に近い');
  if (sims.interest >= 0.08) reasons.push('興味・参加系に近い（加点なし）');
  if (sims.noise >= 0.08) reasons.push('宣伝・ノイズに近い');
  return { adj, reasons, sims };
}
export const LOCAL_AI_INFO = { mode: 'builtin-ngram', external: false, modelDownload: false };
