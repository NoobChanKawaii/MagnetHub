// 正式版2（内部42）: コンシェルジュ外部AI（指示文のみ・伏せ字）／最重要のみ／サイト圧縮・Liquid Glass
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { redactInstruction, buildGeminiRequest, parseAiPlan, askConciergeAi } from '../src/concierge-ai.js';
import { parseConcierge, conciergeReply, conciergeChat, applyProposal } from '../src/concierge.js';
import { judgeAll, judgeOptFromSettings } from '../src/pipeline.js';
import { defaultProfiles } from '../src/core/filters.js';
import { APP_VERSION, DISPLAY_VERSION } from '../src/update-keys.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('版: 正式版2（内部42）一式', () => {
  assert.equal(APP_VERSION, '42');
  assert.equal(DISPLAY_VERSION, '2');
  assert.equal(read('../../version.txt').trim(), '42');
  assert.equal(JSON.parse(read('../src-tauri/tauri.conf.json')).version, '42.0.0');
  assert.match(JSON.parse(read('../src-tauri/tauri.conf.json')).app.security.csp, /generativelanguage\.googleapis\.com/);
});

test('伏せ字: 名前・メール・電話・番号・宛先が外に出ない', () => {
  const { text, map } = redactInstruction('田中先生の連絡は拾って。連絡先は taro@example.jp、090-1234-5678、学籍12345678、@taro_sensei、#olcp_ユニット1 は隠して',
    ['田中先生', 'olcp_ユニット1']);
  for (const secret of ['田中先生', 'taro@example.jp', '090-1234-5678', '12345678', 'taro_sensei', 'olcp_ユニット1']) {
    assert.ok(!text.includes(secret), secret);
  }
  assert.match(text, /《対象1》/);
  assert.deepEqual(Object.values(map).sort(), ['olcp_ユニット1', '田中先生'].sort());
  // @channel は一般語なので残る
  assert.match(redactInstruction('@channel は弱めて').text, /@channel/);
});

test('送信内容は指示文だけ（連絡本文・件名・件数を含まない）', async () => {
  let sent = null;
  const fetchFn = async (url, init) => {
    sent = { url, init };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(
      { action: 'only_important', enabled: true, reply: '最重要だけにします' }) }] } }] }) };
  };
  const plan = await askConciergeAi({ message: '田中先生以外は最重要だけ見せて', apiKey: 'test-key', known: ['田中先生'], fetchFn });
  assert.equal(plan.action, 'only_important');
  const body = sent.init.body;
  assert.ok(!body.includes('田中先生'));
  assert.match(sent.url, /generativelanguage\.googleapis\.com/);
  assert.equal(sent.init.headers['x-goog-api-key'], 'test-key');
  assert.ok(!body.includes('test-key')); // キーはヘッダのみ
  assert.match(buildGeminiRequest('x').contents[0].parts[0].text, /指示文: x/);
});

test('AI出力の検証: 不正な操作・空ブロックは確認質問に落ち、伏せ字は端末内で戻る', () => {
  assert.equal(parseAiPlan('{"action":"send_message"}').action, 'clarify');
  assert.equal(parseAiPlan('not json').action, 'clarify');
  assert.equal(parseAiPlan({ action: 'add_blocks', blocks: [{ op: 'mute', keywords: [] }] }).action, 'clarify');
  const plan = parseAiPlan({ action: 'add_blocks', blocks: [{ op: 'boost', keywords: ['《対象1》'], channels: ['#《対象2》'] }] },
    { '《対象1》': '田中先生', '《対象2》': 'olcp_ユニット1' });
  assert.deepEqual(plan.blocks[0].keywords, ['田中先生']);
  assert.deepEqual(plan.blocks[0].channels, ['olcp_ユニット1']);
});

test('スクショの失敗3件が通る: 取り消し単独／最重要以外／最重要のみ', () => {
  assert.equal(parseConcierge('取り消し').intent, 'undo-last');
  assert.deepEqual(parseConcierge('フィルターを最重要の連絡以外来ないように更新'), { intent: 'only-important', enabled: true });
  assert.deepEqual(parseConcierge('最重要のみ拾って'), { intent: 'only-important', enabled: true });
  assert.deepEqual(parseConcierge('全部表示に戻して'), { intent: 'only-important', enabled: false });
  const r = conciergeReply('最重要のみ拾って', { items: [{ level: 'high' }, { level: 'low' }, { level: 'medium' }] });
  assert.equal(r.proposal.type, 'only-important');
  assert.match(r.reply, /2 件が外れます/);
});

test('最重要のみ: 適用で設定に入り、判定で非重要が隠れ、取り消しで戻る', async () => {
  const mem = new Map();
  const store = { get: async (k) => mem.get(k) ?? null, set: async (k, v) => mem.set(k, v) };
  const loadProfiles = async () => defaultProfiles();
  await applyProposal(store, { type: 'only-important', enabled: true, description: '最重要のみ' }, { loadProfiles });
  assert.equal(mem.get('settings').extras.only_important, true);
  const opt = judgeOptFromSettings(mem.get('settings'));
  assert.equal(opt.onlyImportant, true);
  const items = judgeAll([
    { id: 'a', source: 'slack', kind: 'channel_post', channel: '連絡', sender: '教務', title: '提出締切', body: 'レポート提出締切は明日です。必ず提出してください。', score: 95, ts: 1 },
    { id: 'b', source: 'slack', kind: 'channel_post', channel: '雑談', sender: '生徒', title: '空', body: '今日の空きれい', score: 10, ts: 2 },
  ], defaultProfiles()[0], opt);
  assert.equal(items.find(i => i.id === 'b').hidden?.kind, 'only-important');
  await applyProposal(store, { type: 'undo-last' }, { loadProfiles });
  assert.notEqual(mem.get('settings').extras?.only_important, true);
});

test('外部AI接続時: 指示はAI翻訳、本文が要る質問は端末内、失敗時は端末内に落とす', async () => {
  const ctx = { items: [{ level: 'high', read: false, brief: { text: '面談｜明日' } }], profiles: defaultProfiles(), activeProfile: 'standard' };
  let calls = 0;
  const fetchFn = async () => { calls++; return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text:
    JSON.stringify({ action: 'add_blocks', blocks: [{ op: 'mute', keywords: ['宣伝'] }], reply: '宣伝を隠します' }) }] } }] }) }; };
  const r = await conciergeChat('宣伝っぽいのはもう見たくないんだよね', ctx, { apiKey: 'k', fetchFn });
  assert.equal(r.proposal.type, 'add-block');
  assert.equal(calls, 1);
  const q = await conciergeChat('今日の要点を教えて', ctx, { apiKey: 'k', fetchFn });
  assert.match(q.reply, /未読/);
  assert.equal(calls, 1); // 本文が要る質問は外部に送らない
  const fail = await conciergeChat('宣伝は隠して', ctx, { apiKey: 'k', fetchFn: async () => { throw new Error('down'); } });
  assert.match(fail.reply, /外部AIに接続できなかった/);
  const nokey = await conciergeChat('なんかいい感じにして', ctx, {});
  assert.match(nokey.reply, /Gemini APIキー/);
});

test('サイト: 圧縮は用語だけ残り、Liquid Glassのモーションがある', () => {
  const site = read('../../publish/docs/index.html');
  assert.match(site, /class="keep">後期レポートの提出/);
  assert.match(site, /class="drop"/);
  assert.match(site, /残った用語だけ見ればOK/);
  assert.match(site, /Liquid Glass/);
  assert.match(site, /--spring:cubic-bezier/);
  assert.match(site, /backdrop-filter:blur\(18px\) saturate/);
  assert.match(site, /正式版 v2/);
  assert.match(site, /伏せ字にした指示文だけを外部AI/);
});

test('プライバシー文言: 外部AIは任意・指示文のみと明記', () => {
  const priv = read('../../PRIVACY.md');
  assert.match(priv, /伏せた指示文だけをGoogleのGemini APIへ送ります/);
  assert.match(priv, /連絡の件名・本文・送信者一覧は送りません/);
});
