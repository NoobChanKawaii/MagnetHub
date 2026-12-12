// v40: 背景映像60fps補間（素材24〜30fps×0.5〜0.7倍速のカクつき対策）
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { APP_VERSION } from '../src/update-keys.js';
const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
const has = (p) => existsSync(new URL(p, here));
const STATIC = has('../../site/static/bg-player.js') ? '../../site/static/' : '../www/';
const PLAYER = read(STATIC + 'bg-player.js');
const BG = (() => { const module = { exports: {} }; vm.runInNewContext(PLAYER, { module, Math, Number, String, Array, Object, Error, JSON }); return module.exports; })();

test('60fps補間: 素材fps実測・再生速度・重ね合わせ要否', () => {
  assert.equal(BG.TARGET_FPS, 60);
  assert.equal(BG.snapFps(23.976), 24);
  assert.equal(BG.snapFps(59.94), 60);
  assert.equal(BG.frameFps({presentedFrames:1,mediaTime:0},{presentedFrames:2,mediaTime:1/24}) > 23.9, true);
  assert.equal(BG.rateFor(24, 0.6), 0.85);
  assert.equal(BG.rateFor(30, 0.6), 0.7);
  assert.equal(BG.newFrameFps(24, 0.85), 20.4);
  assert.equal(BG.needsBlend(20.4), true);
  assert.equal(BG.needsBlend(60), false);
  assert.ok(BG.blendMs(20) > 0);
  assert.ok(BG.canvasSize(1200,800,2,1280,720).w > 0);
  let st={level:0,low:0,ok:0,downs:0};
  for(let i=0;i<3;i++) st=BG.ladderStep(st,40);
  assert.equal(st.level,1,'重ければ軽くする');
});

test('60fps補間: canvas+rAF+rVFC配線、フォールバックと停止', () => {
  assert.match(PLAYER, /bg-interp/);
  assert.match(PLAYER, /requestAnimationFrame/);
  assert.match(PLAYER, /requestVideoFrameCallback/);
  const css = read(STATIC + 'app.css');
  assert.match(css, /\.bg-interp\.on/);
  const app = read(STATIC + 'app.js');
  assert.match(app, /補間/);
  assert.match(app, /st\.fps/);
});

test('版: v40一式', () => {
  assert.ok(Number(APP_VERSION) >= 40);
  assert.equal(JSON.parse(read('../src-tauri/tauri.conf.json')).version, APP_VERSION + '.0.0');
  for (const p of ['../../version.txt', '../../publish/version.txt', '../../publish/school-slack-hubot/version.txt'])
    if (has(p)) assert.equal(read(p).trim(), APP_VERSION, p);
  assert.match(JSON.parse(read('../package.json')).scripts.test, /tests\/fix-v40\.test\.mjs/);
});

import { parseConcierge, conciergeReply, applyProposal } from '../src/concierge.js';
import { loadProfiles } from '../src/pipeline.js';
const memStore = (init = {}) => { const m = new Map(Object.entries(init));
  return { get: async k => m.get(k) ?? null, set: async (k, v) => m.set(k, v), delete: async k => m.delete(k) }; };
const ITEMS = [
  { id: '1', source: 'slack', channel: 'info_お知らせ', sender: 'staff_info', title: '三者面談のお知らせ', body: '12月23日に三者面談', read: false, expired: false, score: 80,
    brief: { text: '三者面談｜あと11日｜予約する', days_left: 11 }, score_breakdown: [{ label: '個人宛て', value: 40 }] },
  { id: '2', source: 'gmail', title: 'レポート提出期限', body: '12月15日まで', read: false, expired: false, score: 90,
    brief: { text: 'レポート｜あと2日｜提出する', days_left: 2 }, score_breakdown: [{ label: '締切が近い', value: 30 }] },
  { id: '3', source: 'slack', channel: '雑談', title: '雑談', body: 'hello', read: true, expired: false, score: 5, brief: { text: '雑談', days_left: null } },
];

test('コンシェルジュ: 複合指示・除外・送信元/DM/メンション指定', async () => {
  const r = conciergeReply('同好会の告知は拾って、雑談は隠して', { items: ITEMS, profiles: [] });
  assert.equal(r.proposal.type, 'add-blocks');
  assert.equal(r.proposal.blocks.length, 2);
  assert.equal(r.proposal.blocks[0].action.op, 'boost');
  assert.equal(r.proposal.blocks[1].action.op, 'mute');
  const store = memStore(); const before = (await loadProfiles(store))[0].blocks.length;
  await applyProposal(store, r.proposal, { loadProfiles });
  assert.equal((await loadProfiles(store))[0].blocks.length, before + 2);
  const undo = conciergeReply('さっきの取り消して', { items: ITEMS, profiles: [] });
  await applyProposal(store, undo.proposal, { loadProfiles });
  assert.equal((await loadProfiles(store))[0].blocks.length, before);
  const ex = parseConcierge('同好会は拾って、ただし宣伝は除いて');
  assert.ok(ex.exclude_keywords?.includes('宣伝') || ex.blocks?.[0]?.exclude_keywords?.includes('宣伝'), JSON.stringify(ex));
  assert.equal(parseConcierge('DMは必ず見せて').dm, true);
  assert.equal(parseConcierge('全体メンションは弱めて').mention, 'broadcast');
  assert.deepEqual(parseConcierge('Slackの同好会は拾って').sources, ['slack']);
  assert.equal(parseConcierge('拾って').intent, 'clarify');
});

test('コンシェルジュ: 検索・締切質問・理由・賢い要約', () => {
  const s = conciergeReply('面談の連絡ある？', { items: ITEMS, profiles: [] });
  assert.match(s.reply, /三者面談/);
  const d = conciergeReply('今週の締切は？', { items: ITEMS, profiles: [] });
  assert.match(d.reply, /レポート/); assert.ok(!d.reply.includes('三者面談'));
  const w = conciergeReply('なぜこれが重要？', { items: ITEMS, profiles: [] });
  assert.match(w.reply, /締切が近い/);
  const sum = conciergeReply('今日の要点を教えて', { items: ITEMS, profiles: [] });
  assert.match(sum.reply, /未読 2 件/); assert.match(sum.reply, /3日以内の締切 1 件/);
  assert.ok(sum.reply.indexOf('レポート') < sum.reply.indexOf('三者面談'), '締切近い順');
});

test('読み込み画面と軽量化', () => {
  const html = read(STATIC + 'index.html');
  assert.match(html, /id="mh-splash"/); assert.match(html, /読み込み中/); assert.match(html, /mh-splash-failsafe/);
  assert.match(read(STATIC + 'app.js'), /hideSplash/);
  assert.match(read('../src/boot.js'), /hideSplash/);
  const css = read(STATIC + 'app.css');
  assert.match(css, /html\.mh-lite2 \.app \*/);
  assert.match(css, /backdrop-filter: none !important/);
  assert.match(css, /content-visibility: auto/);
  assert.match(css, /--glass-blur: blur\(12px\)/);
});
