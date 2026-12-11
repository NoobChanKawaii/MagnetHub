// Python版テスト（test_filters/test_hub/test_core Deadline/test_course）の純関数部分と同等のケース。
import { test} from 'node:test';
import assert from 'node:assert';
import * as C from '../src/core/index.js';

const blk = (id, op = 'boost', value = 20, match = {}) =>
({ id, name: id, enabled: true, match, action: { op, value}});
const item = (kw = {}) => ({ title: '', body: '', channel: '連絡', sender: '', kind: 'notification',
is_dm: false, is_mention: false, joined: true, created_at: '2026-12-12T23:30:00+09:00',...kw}); // 土曜23:30
const matches = (block, kw = {}) =>
C.blockMatches(C.normalizeBlock(block), item(kw), { my_names: ['ねこ']});

test('プリセット: 件数・名前・既定プロファイル往復・検証', () => {
const cat = C.presetCatalog();
assert.ok(cat.length >= 25);
const names = new Set(cat.map(c => c.name));
for (const want of ['締切・提出物', 'レポート期限', '授業変更・休講', '面談・予約', 'スクーリング', '行事・イベント',
'同好会の活動告知', '部活動', '全体メンション抑制', '先生からの連絡', 'DM優先', '質問への回答', '進路・大学',
'語学・留学', '課外活動', 'バイト・インターン', '推しキーワード', 'ミュートワード', '深夜通知抑制', '週末まとめ'])
assert.ok(names.has(want), want);
assert.deepEqual(C.normalizeProfiles(C.defaultProfiles()), C.defaultProfiles());
assert.throws(() => C.normalizeBlock({ name: '', match: {}}), C.FilterError);
assert.throws(() => C.normalizeBlock({ name: 'x', match: { time: { start: '25:00', end: '07:00'}}}), C.FilterError);
const b = C.normalizeBlock({ name: 'x', match: { keywords: 'a, b、c', weekdays: [6, 9, '5']},
action: { op: 'evil', value: 999}});
assert.deepEqual(b.match.keywords, ['a', 'b', 'c']);
assert.deepEqual(b.match.weekdays, [5, 6]);
assert.deepEqual(b.action, { op: 'boost', value: 100});
});

test('ブロック条件（Python MatchTest 同等）', () => {
assert.equal(matches(blk('a', 'boost', 20, { keywords: ['提出']}), { body: 'レポート提出'}), true);
assert.equal(matches(blk('a', 'boost', 20, { keywords: ['提出'], exclude_keywords: ['お礼']}), { body: '提出のお礼'}), false);
assert.equal(matches(blk('a', 'boost', 20, { keywords: ['@me']}), { body: 'ねこさん見てる？'}), true);
assert.equal(matches(blk('a', 'boost', 20, { channels: ['*同好会*']}), { channel: '同好会-将棋'}), true);
assert.equal(matches(blk('a', 'boost', 20, { channels: ['*同好会*']}), { channel: '同好会-将棋', is_dm: true}), false);
assert.equal(matches(blk('a', 'boost', 20, { senders: ['先生']}), { sender: '数学の先生（架空）'}), true);
assert.equal(matches(blk('a', 'boost', 20, { mention: 'broadcast'}), { body: '@channel 連絡です', is_mention: true}), true);
assert.equal(matches(blk('a', 'boost', 20, { mention: 'direct'}), { body: '@あなた お願い', is_mention: true}), true);
assert.equal(matches(blk('a', 'boost', 20, { mention: 'direct'}), { body: '@here お願い', is_mention: true}), false);
assert.equal(matches(blk('a', 'boost', 20, { time: { start: '23:00', end: '07:00'}})), true);
assert.equal(matches(blk('a', 'boost', 20, { weekdays: [5, 6]})), true);
assert.equal(matches(blk('a', 'boost', 20, { channel_scope: 'not_joined'}), { joined: false}), true);
assert.equal(matches(blk('a')), false); // 条件なしは何にも当たらない
assert.equal(matches(blk('a', 'boost', 20, { keywords: ['同好会'], channels: ['部活*']}),
{ body: '同好会', channel: '連絡'}), false);
assert.equal(matches(blk('a', 'boost', 20, { mode: 'any', keywords: ['同好会'], channels: ['部活*']}),
{ body: '同好会', channel: '連絡'}), true);
const exam = C.blockFromPreset('exam');
assert.equal(C.blockMatches(exam, item({ body: 'コンテスト応募作品の提出'}), {}), false);
assert.equal(C.blockMatches(exam, item({ body: '期末テスト範囲の連絡'}), {}), true);
});

test('ソース条件（mode=anyでも外れない）', () => {
const b = C.normalizeBlock({ name: 'a', match: { mode: 'any', keywords: ['振替'], senders: ['教務'], sources: ['slack']},
action: { op: 'boost', value: 5}});
assert.equal(C.blockMatches(b, { source: 'gmail', body: '振替', sender: '教務'}, {}), false);
assert.equal(C.blockMatches(b, { source: 'slack', body: '振替', sender: ''}, {}), true);
const only = C.normalizeBlock({ name: 'N Lobbyは全部上げる', match: { sources: ['nlobby']},
action: { op: 'boost', value: 10}});
assert.equal(C.blockMatches(only, { source: 'nlobby'}, {}), true);
assert.equal(C.blockMatches(only, { source: 'slack'}, {}), false);
});

test('コース別チャンネル（Python CourseChannelTest 同等）', () => {
const hit = (token, channel, course, kw = {}) => C.blockMatches(
C.normalizeBlock({ id: 'c', name: token, match: { channels: [token], channel_scope: 'joined', sources: ['slack']},
action: { op: 'boost', value: 20}}),
{ channel, is_dm: false, joined: true, source: 'slack',...kw},
{ channel_sets: C.courseChannelSets(course)});
for (const ch of ['olcp_ユニット1_2026', 'olcp_ユニット12_2027', 'olcp_授業_数学_2026', 'olcp_イベント交流_2028'])
assert.equal(hit('@course', ch, { type: 'online'}), true, ch);
for (const ch of ['2026_通学3_連絡', '2026_リアル1_連絡', '通学_授業_キャンパスA', '普通科_お知らせ', 'olcp_雑談'])
assert.equal(hit('@course', ch, { type: 'online'}), false, ch);
for (const ch of ['2026_通学3_連絡', '2031_通学10_ホームルーム', '2027_リアル1_連絡', '通学_授業_キャンパスA'])
assert.equal(hit('@course', ch, { type: 'real'}), true, ch);
for (const ch of ['olcp_ユニット1_2026', '通学について', '2026plusone_講座', '普通科_お知らせ', 'info_全体'])
assert.equal(hit('@course', ch, { type: 'real'}), false, ch);
assert.equal(hit('@course', '普通科_お知らせ', { type: 'net'}), true);
assert.equal(hit('@course', 'info_全体連絡', { type: 'net'}), true);
assert.equal(hit('@course', '普通科_雑談', { type: 'net'}), false);
for (const ch of ['olcp_ユニット1_2026', '2026_通学3_連絡', '普通科_お知らせ', 'info_全体'])
assert.equal(hit('@course', ch, {}), false, ch);
for (const t of ['', 'online', 'real', 'net']) {
for (const ch of ['info_全体', '普通科_お知らせ', '普通科_雑談', 'オン通_架空太郎_00000'])
assert.equal(hit('@common', ch, { type: t}), true, ch);
assert.equal(hit('@common', 'olcp_ユニット1_2026', { type: t}), false);
}
assert.equal(hit('@course', 'olcp_ユニット1_2026', { type: 'online'}, { joined: false}), false);
assert.equal(hit('@course', 'olcp_ユニット1_2026', { type: 'online'}, { is_dm: true}), false);
assert.equal(hit('@course', 'olcp_ユニット1_2026', { type: 'online'}, { source: 'gmail'}), false);
assert.equal(hit('@course', 'OLCP_ユニット1_2026', { type: 'online'}), true);
assert.equal(hit('@course', '２０２６_通学3_連絡', { type: 'real'}), true);
assert.equal(hit('@plusone', '2026plusone_プログラミング', { type: 'online', plusone: true}), true);
assert.equal(hit('@plusone', '2026plusone_プログラミング', { type: 'online', plusone: false}), false);
assert.equal(hit('@plusone', '2026plusone_x', { type: '', plusone: true}), true);
});

const NOTICE = '後期レポートの提出締切は今週の金曜日 23:59 です。未提出の人は必ず確認してください。';
const hit2 = (src, body, ts = 1_000_000, kw = {}) =>
({ id: src + body.slice(0, 3) + ts, source: src, ts, title: '', body, score: 50,...kw});

test('名寄せ（Python PureMergeTest 同等）', () => {
assert.equal(C.signature('お知らせ', '@channel ' + NOTICE + ' https://example.com/x'),
C.signature('', NOTICE));
assert.equal(C.sameNotice(hit2('slack', '@here ' + NOTICE),
hit2('gmail', '生徒の皆さんへ。' + NOTICE, 1_000_600, { title: '後期レポートの提出締切について'})), true);
const a = hit2('slack', NOTICE), b = hit2('slack', NOTICE, 1_000_100);
assert.equal(C.sameNotice(a, b), false); // 同ソースは束ねない
assert.equal(C.group([a, b]).length, 2);
const late = hit2('gmail', NOTICE, 1_000_000 + 73 * 3600);
assert.equal(C.sameNotice(a, late, 72), false);
assert.equal(C.sameNotice(a, late, 80), true);
assert.equal(C.sameNotice(a, hit2('gmail', '冬期スクーリングの持ち物リストを更新しました。受付は12/20まで。')), false);
assert.equal(C.sameNotice(hit2('slack', '了解'), hit2('gmail', '了解')), false);
const gs = C.group([hit2('nlobby', NOTICE, 1_000_200, { score: 60}), hit2('slack', NOTICE, 1_000_000, { score: 70}),
hit2('gmail', NOTICE, 1_000_300, { score: 95}), hit2('gmail', NOTICE, 1_000_100, { score: 90})]);
assert.deepEqual(gs.map(g => g.length).sort(), [1, 3]); // 各ソース1件まで
const big = gs.reduce((x, y) => x.length > y.length? x: y);
const merged = C.mergeGroup(big);
assert.deepEqual(merged.sources, ['slack', 'gmail', 'nlobby']);
assert.equal(merged.source_label, 'Slack＋Gmail＋N Lobby');
assert.equal(merged.id, big[0].id);
assert.deepEqual(new Set(merged.member_ids), new Set(big.map(m => m.id)));
const g2 = C.group([hit2('slack', NOTICE, 1_000_000, { score: 99, hidden: { kind: 'mute'}}),
hit2('gmail', NOTICE, 1_000_100, { score: 70})])[0];
assert.equal(g2[0].source, 'gmail'); // 代表は隠れていない方
const xs = [hit2('slack', NOTICE), hit2('gmail', NOTICE, 1_000_050),
hit2('nlobby', 'スクーリング時間割を掲載しました。1限 9:30〜 国語表現', 1_000_060)];
const ids = gs2 => gs2.map(g => g.map(m => m.id).sort()).sort();
assert.deepEqual(ids(C.group(xs)), ids(C.group([...xs].reverse())));
assert.equal(C.sourceOf({}), 'slack');
assert.equal(C.sourceOf({ source: 'Gmail'}), 'gmail');
assert.equal(C.sourceOf({ source: 'N Lobby'}), 'nlobby');
assert.equal(C.sourceOf({ source: 'twitter'}), null);
});

test('締切抽出（Python DeadlineTest 同等）', () => {
const due = t => C.extractDeadline(t, '2026-12-10T12:00:00+09:00')?.due?? null; // 木曜
assert.equal(due('提出は12/15までです'), '2026-12-15');
assert.equal(due('申込期限は12月20日'), '2026-12-20');
assert.equal(due('締切 2027/1/8'), '2027-01-08');
assert.equal(due('課題は1/10までに提出'), '2027-01-10');
assert.equal(due('明日までに返信してください'), '2026-12-11');
assert.equal(due('明後日までに提出'), '2026-12-12');
assert.equal(due('本日中に提出'), '2026-12-10');
assert.equal(due('締切は今週の金曜日'), '2026-12-11');
assert.equal(due('来週の月曜日までに提出'), '2026-12-14');
assert.equal(due('今月中に申し込み'), '2026-12-31');
assert.equal(due('12/20 にクリスマス会をします'), null);
assert.equal(due('今日の空きれい'), null);
assert.equal(due(''), null);
assert.equal(due('13/45 まで提出'), null);
assert.equal(due('12/20締切、ただし下書きは12/15までに提出'), '2026-12-15');
});

test('総合判定（Python ScoringTest の核と同等）', () => {
const blocks = [blk('a', 'boost', 20, { keywords: ['提出']}), blk('b', 'boost', 10, { keywords: ['課題']}),
blk('c', 'suppress', 25, { mention: 'broadcast'}), blk('d', 'pin', 0, { keywords: ['至急']}),
blk('e', 'mute', 0, { keywords: ['ネタバレ']})].map(b => C.normalizeBlock(b));
const j = kw => C.judgeItem(item(kw), { blocks});
const r1 = j({ body: '課題の提出は明日まで', score: 40});
assert.equal(r1.score, 40 + 20 + 5); // 2つ目のブーストは半分
assert.equal(r1.rescued, true);
const r2 = j({ body: '@channel お礼です', kind: 'mention', is_mention: true, score: 70});
assert.equal(r2.score, 45);
assert.equal(r2.demoted, true);
const r3 = j({ body: '至急の連絡', score: 10});
assert.deepEqual([r3.score, r3.level], [80, 'high']); // 必ず重要
const r4 = j({ body: 'ネタバレ注意の話', score: 90});
assert.equal(r4.hidden.kind, 'mute');
// 未参加・興味なしは隠す／興味ありは見える
const kw = [C.normalizeBlock(blk('a', 'boost', 20, { keywords: ['定例会']}))];
assert.equal(C.judgeItem(item({ body: '定例会のお知らせ', joined: false}),
{ blocks: kw, unjoinedRequiresInterest: true}).hidden, null);
assert.equal(C.judgeItem(item({ body: 'こんにちは', joined: false}),
{ blocks: kw, unjoinedRequiresInterest: true}).hidden.kind, 'unjoined');
});
