// v13: 長文の要約表示・判定API前提の表示除去・重要度の過剰判定抑制・監視状態画面の実態表示
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { APP_VERSION } from '../src/session.js';
import { summarize, SUMMARY_MAX } from '../src/core/summary.js';
import { judgeAll } from '../src/pipeline.js';
import { defaultProfiles } from '../src/core/filters.js';
import { createLocalApi, defaultSettings } from '../src/local-api.js';

const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
// 配布zip（app/ のみ）には site/ が無いので、その場合は同期済みの www/ を相対パスを戻して使う
const SITE = existsSync(new URL('../../site/static/app.js', here));
const siteJs = () => SITE ? read('../../site/static/app.js') : read('../www/app.js').replaceAll('"./', '"/').replaceAll("'./", "'/").replaceAll('url(./', 'url(/');
const profile = defaultProfiles()[0];
const mk = (o) => ({ id: 'i' + Math.random(), source: 'slack', kind: 'channel_post', channel: 'お知らせ', sender: '生徒会',
  title: '', score: 50, created_at: '2026-12-10T00:00:00Z', ts: 1, joined: true, ...o });
const one = (o) => judgeAll([mk(o)], profile)[0];

test('バージョン目印は v13（src と www の両方）', () => {
  assert.match(APP_VERSION, /login-gate v\d+$/);
  assert.match(read('../www/src/session.js'), /login-gate v\$\{DISPLAY_VERSION\}`/);
  assert.doesNotMatch(read('../src/session.js') + read('../www/src/session.js'), /login-gate v12'/);
});

// ---------- 1. 要約 ----------
const LONG = 'お疲れ様です。\n教務の田中です。\n冬期スクーリングについて連絡します。会場は本校キャンパスで、例年通りの日程で行います。'
  + '詳しくは添付資料を見てください。持ち物は筆記用具と上履きです。昼食は各自で用意してください。'
  + '出欠フォームは12/20までに必ず回答してください。回答がない場合は欠席扱いになります。\nhttps://example.com/form\nよろしくお願いします。';

test('要約: 長文は挨拶・URLを落とし、冒頭の要件＋期限の文を上限文字数内で返す', () => {
  const s = summarize(LONG);
  assert.ok(s && Array.from(s).length <= SUMMARY_MAX + 1, s);
  assert.match(s, /^冬期スクーリング/);
  assert.match(s, /12\/20までに必ず回答/);
  assert.doesNotMatch(s, /お疲れ様|https?:|よろしく/);
});
test('要約: 短文も要点化（挨拶・名乗り・定型句を落とす）。要点＝本文なら本文そのまま。空・空白は null', () => {
  assert.equal(summarize('明日の面談は10時からです。'), '明日の面談は10時からです。');
  assert.equal(summarize('お疲れ様です。\n教務の田中です。\n明日の面談は10時からです。\nよろしくお願いします。'), '明日の面談は10時からです。');
  assert.equal(summarize('皆さん\n体育祭の写真をアップしました'), '体育祭の写真をアップしました');
  assert.equal(summarize('了解です'), '了解です');            // 全部落ちるなら本文（空にしない）
  assert.equal(summarize('お疲れ様です。'), 'お疲れ様です。');
  assert.equal(summarize('https://x.example/a'), 'https://x.example/a');
  assert.equal(summarize('資料です https://x.example/a'), '資料です（リンクあり）');
  assert.equal(summarize(''), null);
  assert.equal(summarize('  \n '), null);
  assert.equal(summarize(null), null);
});
const MID = 'こんにちは。\n生徒会です。\n来週の文化祭準備について、各クラスの代表は12/15の16:00に生徒会室へ集合してください。持ち物は特にありません。'
  + '当日は各クラスの出し物の最終確認と、備品の貸し出し手続きを行います。欠席する場合は事前に担任へ連絡してください。よろしくお願いします。';
test('要約: 短文・中程度・長文すべて要点表示（本文より短く、核心を残す）', () => {
  const short = 'お疲れ様です。\n明日の朝礼は中止です。\nよろしくお願いします。';
  for (const [t, must] of [[short, /朝礼は中止/], [MID, /12\/15の16:00/], [LONG, /12\/20までに必ず回答/]]) {
    const s = summarize(t);
    assert.ok(s && Array.from(s).length < Array.from(t).length, t.slice(0, 10) + ' => ' + s);
    assert.match(s, must);
    assert.doesNotMatch(s, /お疲れ様|こんにちは|よろしく/);
  }
  assert.ok(Array.from(MID).length > 120 && Array.from(MID).length < Array.from(LONG).length + 50);
});
test('要約: 端末内の純関数（外部送信の手段を持たない）', () => {
  const src = read('../src/core/summary.js');
  assert.doesNotMatch(src, /fetch|XMLHttpRequest|WebSocket|sendBeacon|import\s/);
  assert.equal(src, read('../www/src/core/summary.js'));
});
test('要約: 句点のない長い1文も文字数で切る', () => {
  const s = summarize('あ'.repeat(400));
  assert.ok(s.endsWith('…') && Array.from(s).length <= SUMMARY_MAX + 1);
});
test('判定結果に summary が付き、全文（body）は変えない', () => {
  const r = one({ body: LONG });
  assert.equal(r.body, LONG);
  assert.ok(r.summary && r.summary.length < LONG.length);
  const sh = one({ body: 'お疲れ様です。\n明日の朝礼は中止です。' });
  assert.equal(sh.summary, '明日の朝礼は中止です。');
  assert.equal(sh.body, 'お疲れ様です。\n明日の朝礼は中止です。');   // 全文は保持（詳細で読める）
  assert.equal(one({ body: '短い連絡' }).summary, '短い連絡');
});
test('UI: 一覧は summary を使い、詳細ドロワーは全文（site と www 同一）', () => {
  const a = siteJs(), b = read('../www/app.js');
  assert.equal(a, b.replaceAll('"./', '"/').replaceAll("'./", "'/").replaceAll('url(./', 'url(/'));
  assert.match(a, /const body = it\.summary && !lost \? it\.summary : full;/);
  assert.match(a, /'<div class="msg-body">' \+ highlight\(it\.body \|\| it\.title/);
});

// ---------- 2. 判定APIの除去 ----------
test('UI: 判定APIはない。Geminiはコンシェルジュ任意接続（指示文のみ）だけ', () => {
  for (const [p, js] of [['site', siteJs()], ['www', read('../www/app.js')]]) {
    assert.doesNotMatch(js, /GEMINI_API_KEY|judge\.provider|judge\.api_key_env|judge\.send_message_text|api_key_present/i, p);
    assert.doesNotMatch(js, /<h2>判定API<\/h2>|<dt>判定API<\/dt>|"判定API"\]/, p);
    assert.match(js, /連絡の本文・件名は端末から出しません|連絡本文は送りません/, p);
  }
});
test('アプリの設定・状態の判定は端末内のみ（保存済みの古い判定API設定も無効化）', async () => {
  const s = defaultSettings({ judge: { provider: 'gemini', api_key_env: 'GEMINI_API_KEY', send_message_text: true } });
  assert.deepEqual(s.judge, { provider: 'local', label: '端末内ルール＋ローカルAI', external: false });
  const map = new Map();
  const store = { get: async (k) => map.get(k) ?? null, set: async (k, v) => map.set(k, v) };
  const st = await createLocalApi({ store }).handle('/api/status');
  assert.equal(st.judge.external, false);
  assert.equal(st.queue.exists, false); assert.equal(st.state.exists, false);
});
test('外部AI送信は concierge-ai.js だけ（判定・要約は端末内のみ）', () => {
  const dir = new URL('../src/', here);
  const files = [...readdirSync(dir).map((f) => 'src/' + f), ...readdirSync(new URL('core/', dir)).map((f) => 'src/core/' + f)].filter((f) => f.endsWith('.js'));
  for (const f of files) {
    if (f === 'src/concierge-ai.js') continue;
    assert.doesNotMatch(read('../' + f), /generativelanguage|openai|anthropic\.com/i, f);
  }
  // 判定・要約系は Gemini の語すら持たない
  for (const f of ['src/local-ai.js', 'src/pipeline.js', 'src/core/judge.js', 'src/core/summary.js', 'src/core/importance.js']) {
    assert.doesNotMatch(read('../' + f), /gemini/i, f);
  }
});

// ---------- 3. 重要度の調整 ----------
test('長文のお便り（キーワード多数・個人宛てでない・行動の根拠なし）は「高」にしない', () => {
  const r = one({ body: '生徒会だより冬号です。今月はイベントが盛りだくさん！スクーリングの様子、試験勉強のコツ、レポートの書き方講座、時間割の変更のお知らせ、面談の予約方法などを紹介しています。災害時の連絡先も載っています。ぜひ読んでください。' });
  assert.notEqual(r.level, 'high', JSON.stringify(r.score_breakdown));
  assert.equal(r.filter.pinned, null); // 本文の奥の「災害」だけでは必ず重要にしない
});
test('上げるブロックの重ね掛けは2番目以降の合計を上限で抑える', () => {
  const r = one({ body: '試験とレポートと時間割変更とスクーリングと証明書の話' });
  const extra = r.score_breakdown.filter((b) => b.label.includes('重なり')).reduce((a, b) => a + b.value, 0);
  assert.ok(extra <= 10, String(extra));
});
test('本当に行動が要るものは「高」のまま: 個人宛てDMの期限・冒頭の緊急・提出締切', () => {
  assert.equal(one({ kind: 'dm_unread', is_dm: true, sender: '担任', body: '面談の日程、明日までに返信してください。' }).level, 'high');
  assert.equal(one({ body: '緊急：本日は警報のため休校です。' }).level, 'high');
  assert.equal(one({ title: 'レポート提出', body: '情報Ⅰのレポートの提出締切は12月20日です。必ず提出してください。' }).level, 'high');
});
test('Classroom「新しい課題」は引き続き除外（回帰）', () => {
  const r = one({ source: 'gmail', kind: 'mail', title: '新しい課題: 数学', sender: 'Google Classroom', body: '新しい課題が投稿されました classroom.google.com 提出期限 12月20日' });
  assert.equal(r.hidden?.kind, 'classroom');
});

// ---------- 4. 監視状態画面 ----------
test('UI: 監視状態は常駐・報告キュー・状態ファイルが実在するときだけその欄を出す', () => {
  const js = siteJs();
  const blk = js.slice(js.indexOf('routes.status = async'), js.indexOf('// 通知ベル'));
  assert.match(blk, /const resident = !!\(\(st\.queue && st\.queue\.exists\)/);
  assert.match(blk, /常駐監視・報告キュー・判定APIはありません/);
  assert.match(blk, /resident\s*\n?\s*\? '<section class="card"><div class="card-h"><h2>ファイル<\/h2>/);
  assert.doesNotMatch(js, /'<div class="stat"><div class="k">常駐監視<\/div>/); // ダッシュボードも
});
