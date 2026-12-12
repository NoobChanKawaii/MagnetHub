// v14: 一覧の3点表示（何の連絡か／締切・日時／すること）・記号除去・期限切れ格下げ・重要度3段階表示
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';
import { APP_VERSION } from '../src/session.js';
import { brief, stripMarks, todoOf } from '../src/core/summary.js';
import { judgeAll } from '../src/pipeline.js';
import { defaultProfiles } from '../src/core/filters.js';

const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
const SITE = existsSync(new URL('../../site/static/app.js', here));
const siteJs = () => SITE ? read('../../site/static/app.js') : read('../www/app.js');
const NOW = new Date(2026, 11, 10, 12, 0).getTime();   // 2026-12-10 12:00（端末時刻）
const MARKS = /:[a-z_]+:|[*＊／★◆■●※【】]|^\s*[:：]/;

// 実機写真の実例（「*:mega:／開催日時:…／応募締切:…」形式）
const PHOTO = [
  { title: '#お知らせ', created_at: '2026-12-08T00:00:00Z', level: 'high',
    body: '*:mega: 冬期オンライン説明会のお知らせ*\n開催日時: 12/14（日）10:00〜11:30\n応募締切: 12/12 23:59\n参加希望者は下記フォームから応募してください。\nhttps://x.example/f' },
  { title: '#イベント', created_at: '2026-12-01T00:00:00Z', level: 'high',
    body: ':sparkles: *プログラミング講座* :sparkles:\n開催日時: 12/6 19:00\n応募締切: 12/5 23:59\nぜひご応募ください！' },
  { title: '【重要】進路希望調査の提出について', created_at: '2026-12-09T00:00:00Z', level: 'high',
    body: '*:memo: 進路希望調査*\n進路希望調査票を12/18までに担任へ提出してください。' },
];

test('バージョン目印は v17（src と www の両方）', () => {
  assert.match(APP_VERSION, /^2026-12-11 login-gate v\d+$/); // 正式版から表示版（内部-40）
  assert.match(read('../www/src/session.js'), /login-gate v\$\{DISPLAY_VERSION\}`/);
});

test('3点形式: 何の連絡か／締切・日時／すること（写真の実例）', () => {
  const [a, b, c] = PHOTO.map(it => brief(it, { now: NOW }));
  // v35: 締切は残り日数だけを主表示（正確な日時は exact）
  assert.deepEqual([a.what, a.when, a.todo], ['冬期オンライン説明会', '締切 ' + (a.days_left ? 'あと' + a.days_left + '日' : '今日'), '応募する']);
  assert.equal(a.exact, '締切 12/12 23:59');
  assert.equal(a.text, '冬期オンライン説明会｜' + a.when + '｜応募する');
  assert.equal(b.what, 'プログラミング講座');
  assert.equal(c.what, '進路希望調査の提出');
  assert.deepEqual([c.exact, c.todo], ['締切 12/18', '提出する']);
  assert.match(c.when, /^締切 あと\d+日$/);
});

test('記号・絵文字コード・装飾記号が残らない', () => {
  for (const it of PHOTO) {
    const r = brief(it, { now: NOW });
    for (const s of [r.what, r.when, r.todo]) assert.doesNotMatch(s, MARKS, s);
  }
  assert.equal(stripMarks('*:mega: お知らせ* :tada:'), 'お知らせ');
  assert.equal(stripMarks('🎉 文化祭 ✨'), '文化祭');
});

test('期限切れは「◯日過ぎ」と明示し、表示上の重要度を参考に下げる（level は保持）', () => {
  const b = brief(PHOTO[1], { now: NOW });
  assert.equal(b.expired, true);
  assert.match(b.when, /^締切 \d+日過ぎ$/); // v35: 日時の羅列をやめ、過ぎた日数だけ
  assert.equal(b.exact, '締切 12/5 23:59');
  assert.equal(b.display_level, 'low');
  const ok = brief(PHOTO[0], { now: NOW });
  assert.equal(ok.expired, false);
  assert.equal(ok.display_level, 'high');
  // 時刻を過ぎた当日も期限切れ
  assert.equal(brief(PHOTO[0], { now: new Date(2026, 11, 13, 0, 1).getTime() }).expired, true);
});

test('すること: 定型・動詞から判定、分からなければ「確認」', () => {
  const t = (body) => todoOf({ body });
  assert.equal(t('アンケートに12/20までに回答してください'), '回答する');
  assert.equal(t('面談の予約をお願いします'), '予約する');
  assert.equal(t('明日の朝礼は中止です。返信は不要です。'), '対応不要');
  assert.equal(t('体育祭の写真をアップしました'), '確認だけ');
  assert.equal(t('こんにちは'), '確認');
  assert.equal(t('*:mega: 奨学金*\n申込締切: 1/10'), '申し込む');
});

test('判定結果に brief・display_level が付き、期限切れは通知しない／全文は保持', () => {
  const profile = defaultProfiles()[0];
  const items = PHOTO.map((p, i) => ({ id: 'p' + i, source: 'slack', kind: 'channel_post', channel: 'お知らせ', sender: '事務局',
    score: 95, ts: i + 1, joined: true, ...p, level: undefined }));
  const r = judgeAll(items, profile, { now: NOW });
  const exp = r.find(x => x.id === 'p1');
  assert.equal(exp.expired, true);
  assert.equal(exp.display_level, 'low');
  assert.ok(['high', 'medium', 'low'].includes(exp.level));      // 内部の level は保持
  assert.equal(exp.body, PHOTO[1].body);                         // 詳細は全文
  assert.ok(r.every(x => x.brief && x.brief.text && !MARKS.test(x.brief.what)));
});

test('UI: 重要度は数字なしの「要対応／確認／参考」、一覧は3点表示、詳細は全文', () => {
  const a = siteJs();
  assert.match(a, /const LEVEL = \{ high: "要対応", medium: "確認", low: "参考" \};/);
  assert.doesNotMatch(a, /LEVEL\[[a-z.]+\] \+ " " \+ (it|i)\.score/);
  assert.match(a, /bf-what/);
  assert.match(a, /'<div class="msg-body">' \+ highlight\(it\.body \|\| it\.title/);
  if (SITE) assert.equal(read('../src/core/summary.js'), read('../www/src/core/summary.js'));
});

test('自動更新: 署名検証（正しい署名のみ通る・鍵なしは通らない）', async () => {
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { verifyManifest, versionGt } = await import('../tools/self-update.mjs');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  const sha = 'a'.repeat(64);
  const sig = sign(null, Buffer.from(`15\n${sha}`), privateKey).toString('hex');
  const m = { version: '15', zip_url: 'https://example.com/MagnetHub-PC.zip', sha256: sha, signature: sig };
  assert.equal(verifyManifest(m, [raw]), true);
  assert.equal(verifyManifest({ ...m, version: '16' }, [raw]), false);
  assert.equal(verifyManifest(m, []), false);
  assert.equal(verifyManifest({ ...m, zip_url: 'http://example.com/x.zip' }, [raw]), false);
  assert.equal(versionGt('15', '14'), true);
  assert.equal(versionGt('14', '14'), false);
});
