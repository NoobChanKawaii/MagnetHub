// 定期チェック1回分: 収集→名寄せ→判定→暗号化ストア保存→通知候補。
// 個人情報は端末内のみ。外部送信コードは持たない。通知は候補を返すだけ（表示はOS層）。
import { collectAll, loginItemId, isJunkNlobby, createdAtOf } from './collectors.js';
import { group, mergeGroup, dedupExact, relate, looseSignature, daysLeft } from './core/hub.js';
import { extractDeadline } from './core/deadline.js';
import { judgeItem } from './core/judge.js';
import { summarize, brief } from './core/summary.js';
import { defaultProfiles, normalizeProfiles, courseChannelSets } from './core/filters.js';
import { importanceSignals, signalAdjustments, applyImportancePolicy } from './core/importance.js';
import { localAiJudge } from './local-ai.js';

const clampInt = (v, lo, hi, def) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def; };
/**
 * 設定 → 判定オプション。画面・定期チェック・通知で同じものを使う。
 * v39 までは閾値・キーワードルール・チャンネル優先度・除外チャンネル・自分の名前・コースが判定に一切渡っておらず、
 * 設定画面の「保存すると即座に重要度に反映」は事実と違っていた。
 */
export function judgeOptFromSettings(settings = {}, extra = {}) {
  const s = settings && typeof settings === 'object' ? settings : {};
  let high = clampInt(s.thresholds?.high, 1, 100, 80), medium = clampInt(s.thresholds?.medium, 0, 99, 60);
  if (medium >= high) medium = high - 1;
  const chName = (c) => String(c ?? '').replace(/^#/, '').trim();
  return {
    thresholds: { high, medium },
    myNames: (Array.isArray(s.workspace?.my_names) ? s.workspace.my_names : []).filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()).slice(0, 20),
    channelSets: courseChannelSets(s.course),
    rules: (Array.isArray(s.rules) ? s.rules : []).filter(r => r && typeof r.keyword === 'string' && r.keyword.trim() && Number.isFinite(Number(r.weight)))
      .map(r => ({ keyword: r.keyword.trim(), weight: clampInt(r.weight, -100, 100, 0) })).filter(r => r.weight).slice(0, 200),
    channelPriority: Object.fromEntries((Array.isArray(s.channels) ? s.channels : [])
      .filter(c => c && chName(c.name) && ['high', 'low'].includes(c.priority)).map(c => [chName(c.name), c.priority])),
    excludedChannels: (Array.isArray(s.excluded_channels) ? s.excluded_channels : []).map(chName).filter(Boolean),
    unjoinedRequiresInterest: s.scope?.unjoined_requires_interest !== false,
    onlyImportant: s.extras?.only_important === true,
    mergeWindowHours: clampInt(s.hub?.merge?.window_hours, 1, 24 * 14, 72),
    mergeThreshold: s.hub?.merge?.enabled === false ? 2 : (Number(s.hub?.merge?.threshold) > 0 ? Number(s.hub.merge.threshold) : 0.6),
    ...extra,
  };
}

export const MAX_ITEMS = 1000;

export async function loadProfiles(store) {
  const saved = await store.get('profiles');
  return saved ? normalizeProfiles(saved) : defaultProfiles();
}

/** 端末のタイムゾーンでの日付 YYYY-MM-DD。 */
export function localDay(ms = Date.now()) {
  const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
/** 締切日（YYYY-MM-DD）が今日より前なら true。締切の一覧・朝まとめ・締切順・「高」の根拠から外す。 */
export function isPastDeadline(deadline, now = Date.now()) {
  return Boolean(deadline?.due) && deadline.due < localDay(now);
}

/** 保存済み項目を名寄せ・判定して表示順に並べる（定期チェックと画面で共通）。 */
export function judgeAll(raw, profile, judgeOpt = {}) {
  // ①100%同じもの（同じID・完全一致）だけ統合 ②別の連絡網の同じ連絡を束ねる ③判定 ④似た再通知を見分ける
  const nowMs = judgeOpt.now ?? Date.now();
  const th = judgeOpt.thresholds ?? { high: 80, medium: 60 };
  const blockById = new Map((profile.blocks ?? []).map(b => [b.id, b]));
  const excluded = new Set((judgeOpt.excludedChannels ?? []).map(c => String(c).normalize('NFKC').toLowerCase()));
  // v40: 保存済みの Slack 項目（created_at なし）は ts から現地時刻を補う（「今日」の件数・相対締切の基準日が狂わないように）
  const prep = (it) => (it.created_at || !it.ts ? { ...it } : { ...it, created_at: createdAtOf(null, it.ts) });
  return relate(group(dedupExact(raw.filter(it => !isJunkNlobby(it)).map(prep)), judgeOpt.mergeWindowHours, judgeOpt.mergeThreshold).map(g => {
    const merged = mergeGroup(g);
    const judged = judgeItem(merged, {
      blocks: profile.blocks, strictProfile: profile.strict === true || profile.id === 'focus', thresholds: th,
      myNames: judgeOpt.myNames, channelSets: judgeOpt.channelSets, rules: judgeOpt.rules,
      channelPriority: merged.is_dm ? null : (judgeOpt.channelPriority?.[merged.channel] ?? null),
      unjoinedRequiresInterest: judgeOpt.unjoinedRequiresInterest,
      learned: judgeOpt.learned, learningCap: judgeOpt.learningCap,
    });
    const ai = localAiJudge(merged, { enabled: judgeOpt.localAi !== false });
    const bd = ai.adj ? [...judged.score_breakdown, { label: 'ローカルAI判定' + (ai.reasons.length ? `（${ai.reasons.join('・')}）` : ''), value: ai.adj }] : [...judged.score_breakdown];
    // v36 追加: 締切を過ぎたもの（応募など過ぎたら意味がない連絡）は締切として扱わない。連絡は残す。
    const pastDue = isPastDeadline(judged.deadline, nowMs);
    const live = pastDue ? { ...judged, deadline: null } : judged;
    // v40: 選別AI。送信者区分・宛先・行動要求の強さ・締切の種類と近さ・同報数・新しさ・既読から加減し、理由を内訳に残す
    let score = judged.score + ai.adj;
    const system = merged.kind === 'login_required' || merged.kind === 'login_ok';
    let sig = null;
    if (!system) {
      sig = importanceSignals({ ...merged, deadline: live.deadline }, {
        now: nowMs, myNames: judgeOpt.myNames, channelSets: judgeOpt.channelSets,
        daysLeft: live.deadline?.due ? daysLeft(live.deadline.due, nowMs) : null, pastDue });
      for (const l of signalAdjustments(sig)) { bd.push(l); score += l.value; }
    }
    score = Math.max(0, Math.min(100, score));
    if (sig) {
      // 利用者の明示意図（自作ブロックの上げる/必ず重要、または学習で+10以上）は上限の対象外。「要る/要らない」は項目ごとに最優先
      const userBlocks = (judged.filter.matched ?? []).map(m => blockById.get(m.id)).filter(b => b && !b.preset && ['boost', 'pin'].includes(b.action?.op));
      const pinBlock = (profile.blocks ?? []).find(b => b.enabled && b.name === judged.filter.pinned);
      const vote = (merged.member_ids ?? [merged.id]).map(id => judgeOpt.votes?.[id]?.vote).find(v => v) ?? 0;
      const pol = applyImportancePolicy(score, sig, { th, vote, pinned: judged.filter.pinned,
        userIntent: userBlocks.length > 0 || (judged.filter.learned ?? 0) >= 10, userPin: Boolean(pinBlock && !pinBlock.preset) });
      for (const l of pol.lines) bd.push(l);
      score = pol.score;
    }
    const full = merged.body || merged.title || '';
    const level = score >= th.high ? 'high' : score >= th.medium ? 'medium' : 'low';
    // 一覧用の3点（何の連絡か／締切・日時／すること）。期限切れは表示上「参考」（level/score は内部保持）
    const b = brief({ ...merged, ...judged, level }, { now: nowMs });
    // 当日でも時刻を過ぎた締切（brief が「締切 今日（時刻を過ぎました）」）も過ぎた扱い
    const past = pastDue || (b.expired && /^締切/.test(b.when) && judged.deadline?.due && judged.deadline.due <= localDay(nowMs));
    let hidden = judged.hidden;
    if (!hidden && !system && judgeOpt.onlyImportant && (level !== 'high' || past)) {
      hidden = { kind: 'only-important', label: '最重要のみ表示中（コンシェルジュで解除できます）' };
    }
    if (!hidden && !system && !merged.is_dm && merged.channel && excluded.has(String(merged.channel).normalize('NFKC').toLowerCase())) {
      hidden = { kind: 'excluded', label: `除外チャンネル（#${merged.channel}）` };
    }
    return { ...merged, ...judged, score, level, hidden, excluded: hidden?.kind === 'excluded',
      deadline: past ? null : judged.deadline, deadline_past: past ? judged.deadline : null,
      local_ai: ai, signals: sig, summary: summarize(full), brief: b, display_level: b.display_level, expired: b.expired, score_breakdown: bd };
  })).sort((a, b) => (b.ts || 0) - (a.ts || 0));
}

/**
 * @param collectors createCollector() の配列
 * @param store SecureStore（init済み）
 * @param opt {profileId, thresholds, myNames, channelSets, nowIso}
 */
export async function runCollection(collectors, store, opt = {}) {
  const nowIso = opt.nowIso ?? new Date().toISOString();
  const { items: fresh, status } = await collectAll(collectors, { nowIso, now: Date.parse(nowIso) });
  const prev = (await store.get('items')) ?? [];
  const profiles = await loadProfiles(store);
  const activeId = opt.profileId ?? (await store.get('active_profile'));
  const profile = profiles.find(p => p.id === activeId) ?? profiles[0];
  // v40: 定期チェック（通知）も画面と同じ判定オプション（設定＋学習＋要る/要らない）で判定する
  const judgeOpt = { now: Date.parse(nowIso), ...(opt.judgeOpt ?? { thresholds: opt.thresholds, myNames: opt.myNames, channelSets: opt.channelSets, learned: opt.learned, learningCap: opt.learningCap }) };

  // 通知済みかどうかは名寄せ後の束で見る。束の誰か1件でも前回からあれば、
  // 新しい出所が既存の束に加わっただけ（または代表が入れ替わっただけ）なので再通知しない。
  const prevMember = new Set(prev.map(it => it.id));

  // 既存項目の既読/スターは保持し、新規分と合わせる（上限 MAX_ITEMS 件、古い順に落とす）
  const byId = new Map(prev.filter(it => !isJunkNlobby(it)).map(it => [it.id, it])); // 旧版が拾ったナビ等のゴミは消す
  // ログインが復旧したソースの「ログイン切れ」項目は消す（次に切れた時に改めて通知されるように）
  for (const [src, st] of Object.entries(status)) {
    if (st.ok && !st.loginRequired) byId.delete(loginItemId(src));
  }
  // 未読の全量を返すソース（Gmail未読フィード・Slack未読）は、今回に無い既存の未読をサービス側で既読とみなす
  const freshIds = new Set(fresh.map(it => it.id));
  for (const [src, st] of Object.entries(status)) {
    if (!st.ok || st.loginRequired || !st.unreadSnapshot) continue;
    for (const [id, it] of byId) {
      if (it.source === src && !it.read && !freshIds.has(id) && it.kind !== 'login_required') byId.set(id, { ...it, read: true });
    }
  }
  // 既読の連絡と「数字・残り日数だけ違う」同じ締切の再通知は、届いた時点で既読扱い（新着バッジを増やさない）
  const readFamilies = new Map();
  const famKey = (it) => JSON.stringify([it.source, String(it.channel || it.sender || '').normalize('NFKC').toLowerCase().trim(), looseSignature(it.title, it.body)]);
  const dueOf = (it) => extractDeadline((it.title || '') + '\n' + (it.body || ''), it.created_at)?.due ?? null;
  for (const it of byId.values()) {
    if (!it.read || it.kind === 'login_required' || Array.from(looseSignature(it.title, it.body)).length < 8) continue;
    const k = famKey(it);
    if (!readFamilies.has(k)) readFamilies.set(k, []);
    readFamilies.get(k).push(dueOf(it));
  }
  for (const it of fresh) {
    const old = byId.get(it.id);
    if (old) {
      // 既読はサービス側・アプリ側どちらかで読んだら既読（サービスで読んだ分も画面の未読数から減る）
      const keepTime = it.kind === 'login_required' || !it.ts; // 毎回「今」の時刻で届く項目は最初の時刻を保つ（毎周期「新着」に見えないように）
      byId.set(it.id, { ...it, read: Boolean(it.read || old.read), starred: Boolean(it.starred || old.starred),
        ...(keepTime ? { ts: old.ts || it.ts, created_at: old.created_at ?? it.created_at } : {}) });
      continue;
    }
    const dues = !it.read && it.kind !== 'login_required' ? readFamilies.get(famKey(it)) : null;
    if (dues) {
      const due = dueOf(it);
      // 締切が変わった再送（両方に締切があって違う）は「更新」なので未読のまま
      if (due === null || dues.some(d => d === null || d === due)) { byId.set(it.id, { ...it, read: true, auto_read: 'same-reminder' }); continue; }
    }
    byId.set(it.id, it);
  }
  const all = [...byId.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, MAX_ITEMS);
  const judged = judgeAll(all, profile, judgeOpt);

  const prevStatus = ((await store.get('state').catch(() => null)) ?? {}).status ?? {};
  for (const [src, st] of Object.entries(status)) {
    if (st.ok && !st.loginRequired) { st.lastOkAt = nowIso; st.lastOkCount = st.count ?? 0; }
    else if (prevStatus[src]?.lastOkAt) { st.lastOkAt = prevStatus[src].lastOkAt; st.lastOkCount = prevStatus[src].lastOkCount; }
  }
  await store.set('items', all);
  const prevState = (await store.get('state').catch(() => null)) ?? {};
  const { learned: _l, votes: _v, ...slimOpt } = judgeOpt; // 学習の写しは state に重複保存しない
  await store.set('state', { ...prevState, lastRunAt: nowIso, status, profileId: profile.id, judgeOpt: slimOpt });

  const notifications = judged.filter(it =>
    !it.hidden && it.level === 'high' && !it.expired && !it.read
    && !(it.member_ids ?? [it.id]).some(id => prevMember.has(id)));
  return { items: judged, status, notifications, profileId: profile.id, lastRunAt: nowIso };
}
