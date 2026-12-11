// 「要る / 要らない」フィードバック学習。端末内（暗号化ストア）のみ、外部送信なし。
// 投票は項目ID＋チャンネル/差出人の写しで保持し、重みは都度集計する（リセット・部分忘却が簡単）。

export const LEARNING_KEY = 'learning_state';

export function emptyLearning() { return { votes: {} }; }

export async function loadLearning(store) {
  const s = await store.get(LEARNING_KEY).catch(() => null);
  return s && typeof s === 'object' && s.votes && typeof s.votes === 'object' ? s : emptyLearning();
}

/** 投票を記録/取消する。items は判定済み（member_ids で束も展開）。vote: 1 | -1 | 0（取消） */
export async function recordFeedback(store, items, ids, vote) {
  const v = vote > 0 ? 1 : vote < 0 ? -1 : 0;
  const want = new Set((ids ?? []).map(String));
  const state = await loadLearning(store);
  let updated = 0;
  for (const it of items) {
    const members = it.member_ids ?? [it.id];
    if (!members.some(m => want.has(String(m))) && !want.has(String(it.id))) continue;
    for (const m of members) {
      if (v === 0) delete state.votes[m];
      else state.votes[m] = { vote: v, channel: it.is_dm ? '' : (it.channel ?? ''), sender: it.sender ?? '' };
      updated++;
    }
  }
  await store.set(LEARNING_KEY, state);
  return { updated, count: Object.keys(state.votes).length };
}

/** judge.js の opt.learned 形式 {channel:{名前:点}, sender:{名前:点}} に集計。 */
export function learnedWeights(state, { enabled = true, step = 5, cap = 20 } = {}) {
  const out = { channel: {}, sender: {} };
  if (!enabled) return out;
  const s = Number.isFinite(step) && step > 0 ? step : 5;
  const c = Number.isFinite(cap) && cap > 0 ? cap : 20;
  for (const rec of Object.values(state?.votes ?? {})) {
    const v = (rec?.vote > 0 ? 1 : rec?.vote < 0 ? -1 : 0) * s;
    if (!v) continue;
    if (rec.channel) out.channel[rec.channel] = Math.max(-c, Math.min(c, (out.channel[rec.channel] ?? 0) + v));
    if (rec.sender) out.sender[rec.sender] = Math.max(-c, Math.min(c, (out.sender[rec.sender] ?? 0) + v));
  }
  for (const k of ['channel', 'sender'])
    for (const name of Object.keys(out[k])) if (!out[k][name]) delete out[k][name];
  return out;
}

/** 項目ごとの投票（画面の要る/要らない表示用）。束のどれかに投票があればそれを出す。 */
export function feedbackOf(state, item) {
  for (const m of item.member_ids ?? [item.id]) {
    const v = state?.votes?.[m]?.vote;
    if (v) return v > 0 ? 1 : -1;
  }
  return 0;
}

/** キーワードに当たるチャンネル/差出人の学習だけ忘れる。戻り値: 消した投票数 */
export async function forgetLearning(store, keywords) {
  const state = await loadLearning(store);
  const kws = (keywords ?? []).map(String).filter(Boolean);
  let removed = 0;
  for (const [id, rec] of Object.entries(state.votes)) {
    if (kws.some(k => (rec.channel && rec.channel.includes(k)) || (rec.sender && rec.sender.includes(k)))) {
      delete state.votes[id]; removed++;
    }
  }
  await store.set(LEARNING_KEY, state);
  return removed;
}

export async function resetLearning(store) {
  const state = await loadLearning(store);
  const n = Object.keys(state.votes).length;
  await store.set(LEARNING_KEY, emptyLearning());
  return n;
}

/** コンシェルジュ説明用: 学習の効き具合を短く。 */
export function learningSummary(state, opt = {}) {
  const w = learnedWeights(state, opt);
  const rows = [
    ...Object.entries(w.channel).map(([n, v]) => [`#${n}`, v]),
    ...Object.entries(w.sender).map(([n, v]) => [n, v]),
  ].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 5);
  const count = Object.keys(state?.votes ?? {}).length;
  if (!count) return '学習の記録はまだありません。「要る / 要らない」を押すと、似た連絡の順位に反映されます。';
  const lines = rows.map(([n, v]) => `・${n}: ${v > 0 ? '+' : ''}${v}点`);
  return `学習の記録は ${count} 件です。効いているのは:\n${lines.join('\n')}\n直すなら「○○の学習を消して」「学習をリセットして」と言ってください。`;
}
