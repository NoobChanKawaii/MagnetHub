// コンシェルジュ: アプリ内だけで完結するチャットbot。外部送信なし・端末内処理のみ。
// 自然言語 → フィルター変更/整理の「提案」を作り、適用は確認後（applyProposal）にだけ行う。
import { newId, normalizeProfiles } from './core/filters.js';

const STOP = /^(の|は|を|が|に|へ|と|も|から|まで|だけ|全部|すべて|連絡|お知らせ|投稿|やつ|もの|こと)+/;
function keywordsOf(text) {
  const cleaned = String(text)
    .replace(/(は|を)?(拾って|上げて|重要にして|必ず見せて|見せて|隠して|消して|ミュートして|下げて|いらない|不要|通知して|教えて|ください|ほしい|欲しい|お願い|して|する|だよ|です|ます)[。！!？?]*$/g, '')
    .replace(/^(これからは|今後は|今後|これから)/, '');
  return cleaned.split(/[、,・\s]+|の(?=[^の]{2,})/)
    .map(s => s.replace(STOP, '').replace(/(は|を|が)$/, '').trim())
    .filter(s => s.length >= 2 && !/^(フィルター|プロファイル|既読|未読|整理|要点|まとめ)$/.test(s))
    .slice(0, 4);
}

export function parseConcierge(message) {
  const m = String(message ?? '').trim().slice(0, 500);
  if (!m) return { intent: 'help' };
  if (/(既読|整理|片付け|片づけ)/.test(m)) {
    if (/(期限切れ|締切切れ|過ぎた|終わった)/.test(m)) return { intent: 'read-expired' };
    return { intent: 'read-all' };
  }
  if (/(集中|大事なものだけ)/.test(m) && /(して|切り替え|モード|プロファイル)/.test(m)) return { intent: 'profile', profile_id: 'focus' };
  if (/(ゆるく|ゆるい|活動も見)/.test(m)) return { intent: 'profile', profile_id: 'relaxed' };
  if (/(標準|普通|いつも通り|いつもどおり)/.test(m) && /(戻|切り替え|プロファイル)/.test(m)) return { intent: 'profile', profile_id: 'standard' };
  if (/(要点|まとめ|何が大事|大事なの|今日の|未読.*(教|何|どれ)|状況)/.test(m)) return { intent: 'summary' };
  const kw = keywordsOf(m);
  if (/(隠して|消して|ミュート|いらない|不要|見たくない)/.test(m) && kw.length)
    return { intent: 'add-block', op: 'mute', keywords: kw };
  if (/(下げて|弱めて|優先度.*下)/.test(m) && kw.length)
    return { intent: 'add-block', op: 'suppress', keywords: kw };
  if (/(拾って|上げて|重要|必ず|見せて|通知して|優先)/.test(m) && kw.length)
    return { intent: 'add-block', op: 'boost', keywords: kw };
  return { intent: 'help' };
}

const OP_TEXT = { boost: '上げて拾う', suppress: '下げる', mute: '隠す' };

/** 提案を作るだけ。ここでは何も変更しない。items は判定済み連絡（要点説明用）。 */
export function conciergeReply(message, { items = [], profiles = [], activeProfile = null } = {}) {
  const p = parseConcierge(message);
  if (p.intent === 'summary') {
    const vis = items.filter(i => !i.hidden);
    const unread = vis.filter(i => !i.read);
    const top = unread.filter(i => !i.expired).slice(0, 5);
    const lines = top.map(i => '・' + (i.brief?.text || i.summary || i.title || ''));
    return { reply: `未読 ${unread.length} 件です。` + (lines.length ? '大事そうな順に:\n' + lines.join('\n') : '期限内の大事な未読はありません。'), proposal: null };
  }
  if (p.intent === 'read-all' || p.intent === 'read-expired') {
    const n = p.intent === 'read-all'
      ? items.filter(i => !i.read).length
      : items.filter(i => !i.read && i.expired).length;
    const label = p.intent === 'read-all' ? '未読を全部既読にする' : '期限切れの未読だけ既読にする';
    return { reply: `${label}整理を提案します（対象 ${n} 件）。よければ「適用する」を押してください。`,
      proposal: { type: p.intent, description: label, ids: p.intent === 'read-expired' ? items.filter(i => !i.read && i.expired).flatMap(i => i.member_ids ?? [i.id]) : undefined } };
  }
  if (p.intent === 'profile') {
    const prof = profiles.find(x => x.id === p.profile_id);
    if (!prof) return { reply: 'そのプロファイルが見つかりませんでした。', proposal: null };
    if (activeProfile === prof.id) return { reply: `すでに「${prof.name}」を使っています。`, proposal: null };
    return { reply: `フィルターを「${prof.name}」に切り替える提案です。よければ「適用する」を押してください。`,
      proposal: { type: 'activate-profile', profile_id: prof.id, description: `プロファイルを「${prof.name}」に切り替える` } };
  }
  if (p.intent === 'add-block') {
    const block = { id: newId(), name: 'コンシェルジュ: ' + p.keywords.join('・'), enabled: true,
      match: { mode: 'any', keywords: p.keywords, exclude_keywords: [], channels: [], senders: [], kinds: [], mention: '', dm: null, channel_scope: '', time: null, weekdays: [], sources: [] },
      action: { op: p.op, value: p.op === 'boost' ? 30 : p.op === 'suppress' ? 30 : 0 } };
    return { reply: `「${p.keywords.join('・')}」を含む連絡を${OP_TEXT[p.op]}フィルターを提案します。よければ「適用する」を押してください。`,
      proposal: { type: 'add-block', block, description: `「${p.keywords.join('・')}」を${OP_TEXT[p.op]}` } };
  }
  return { reply: 'できることは3つです。\n・フィルター操作:「同好会の告知は拾って」「雑談は隠して」「集中モードにして」\n・整理整頓:「未読を全部既読にして」「期限切れだけ整理して」\n・要点説明:「今日の要点を教えて」\n変更は提案だけして、適用は確認後です。外部には何も送りません。', proposal: null };
}

/** 確認後の適用。権限はフィルター操作と整理整頓だけ（送信・削除・ログイン変更はしない）。 */
export async function applyProposal(store, proposal, { loadProfiles }) {
  const type = proposal?.type;
  if (type === 'add-block') {
    const profiles = await loadProfiles(store);
    const active = (await store.get('active_profile')) ?? profiles[0].id;
    const prof = profiles.find(x => x.id === active) ?? profiles[0];
    prof.blocks = [...prof.blocks, proposal.block];
    await store.set('profiles', normalizeProfiles(profiles));
    return { ok: true, message: 'フィルターに追加しました: ' + (proposal.description ?? '') };
  }
  if (type === 'activate-profile') {
    const profiles = await loadProfiles(store);
    if (!profiles.some(x => x.id === proposal.profile_id)) throw new Error('そのプロファイルはありません');
    await store.set('active_profile', proposal.profile_id);
    return { ok: true, message: '切り替えました: ' + (proposal.description ?? '') };
  }
  if (type === 'read-all' || type === 'read-expired') {
    const raw = (await store.get('items')) ?? [];
    let updated = 0;
    for (const it of raw) {
      if (it.read) continue;
      if (type === 'read-expired' && !(proposal.ids ?? []).includes(it.id)) continue;
      it.read = true; updated++;
    }
    await store.set('items', raw);
    return { ok: true, message: `${updated} 件を既読にしました` };
  }
  throw new Error('適用できない提案です');
}
