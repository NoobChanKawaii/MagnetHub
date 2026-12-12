// 定期チェック1回分: 収集→名寄せ→判定→暗号化ストア保存→通知候補。
// 個人情報は端末内のみ。外部送信コードは持たない。通知は候補を返すだけ（表示はOS層）。
import { collectAll, loginItemId, isJunkNlobby } from './collectors.js';
import { group, mergeGroup, dedupExact, relate, looseSignature } from './core/hub.js';
import { extractDeadline } from './core/deadline.js';
import { judgeItem, actionEvidence } from './core/judge.js';
import { summarize, brief } from './core/summary.js';
import { defaultProfiles, normalizeProfiles } from './core/filters.js';
import { localAiJudge } from './local-ai.js';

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
  return relate(group(dedupExact(raw.filter(it => !isJunkNlobby(it)).map(it => ({ ...it }))), judgeOpt.mergeWindowHours, judgeOpt.mergeThreshold).map(g => {
    const merged = mergeGroup(g);
    const judged = judgeItem(merged, {
      blocks: profile.blocks, strictProfile: profile.strict === true || profile.id === 'focus', thresholds: judgeOpt.thresholds,
      myNames: judgeOpt.myNames, channelSets: judgeOpt.channelSets,
      learned: judgeOpt.learned, learningCap: judgeOpt.learningCap,
    });
    const ai = localAiJudge(merged, { enabled: judgeOpt.localAi !== false });
    const th = judgeOpt.thresholds ?? { high: 80, medium: 60 };
    let score = Math.max(0, Math.min(100, judged.score + ai.adj));
    const bd = ai.adj ? [...judged.score_breakdown, { label: 'ローカルAI判定' + (ai.reasons.length ? `（${ai.reasons.join('・')}）` : ''), value: ai.adj }] : [...judged.score_breakdown];
    // v36 追加: 締切を過ぎたもの（応募など過ぎたら意味がない連絡）は締切として扱わない。連絡は残す。
    const nowMs = judgeOpt.now ?? Date.now();
    const pastDue = isPastDeadline(judged.deadline, nowMs);
    const live = pastDue ? { ...judged, deadline: null } : judged;
    // 期限・提出・個人宛てなど行動が要る根拠が無いものは「高」にしない（キーワードの重ね掛けで大げさに見えないように）
    if (score >= th.high && !actionEvidence({ ...merged, ...live })) {
      bd.push({ label: '行動が要る根拠（期限・提出・個人宛てなど）が無いため「中」まで', value: th.high - 1 - score });
      score = th.high - 1;
    }
    const full = merged.body || merged.title || '';
    const level = score >= th.high ? 'high' : score >= th.medium ? 'medium' : 'low';
    // 一覧用の3点（何の連絡か／締切・日時／すること）。期限切れは表示上「参考」（level/score は内部保持）
    const b = brief({ ...merged, ...judged, level }, { now: nowMs });
    // 当日でも時刻を過ぎた締切（brief が「締切 今日（時刻を過ぎました）」）も過ぎた扱い
    const past = pastDue || (b.expired && /^締切/.test(b.when) && judged.deadline?.due && judged.deadline.due <= localDay(nowMs));
    return { ...merged, ...judged, score, level,
      deadline: past ? null : judged.deadline, deadline_past: past ? judged.deadline : null,
      local_ai: ai, summary: summarize(full), brief: b, display_level: b.display_level, expired: b.expired, score_breakdown: bd };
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
  const judgeOpt = { thresholds: opt.thresholds, myNames: opt.myNames, channelSets: opt.channelSets, learned: opt.learned, learningCap: opt.learningCap };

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
  await store.set('state', { ...prevState, lastRunAt: nowIso, status, profileId: profile.id, judgeOpt });

  const notifications = judged.filter(it =>
    !it.hidden && it.level === 'high' && !it.expired && !it.read
    && !(it.member_ids ?? [it.id]).some(id => prevMember.has(id)));
  return { items: judged, status, notifications, profileId: profile.id, lastRunAt: nowIso };
}
