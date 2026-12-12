// v36（ベータ）: 背景映像のループ廃止（ended／終了予測で次へ・0.5〜0.7倍速）と、
// ミニゲーム「マグネットキャッチ」（週シードの決定論・リプレイ証明・改竄検出・回数制限・ランキング雛形）の回帰テスト。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { APP_VERSION } from '../src/update-keys.js';

const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
const has = (p) => existsSync(new URL(p, here));
const SITE = has('../../site/static/game-core.js');
const STATIC = SITE ? '../../site/static/' : '../www/';
const CORE_SRC = read(STATIC + 'game-core.js');
const UI_SRC = read(STATIC + 'game-ui.js');
const PLAYER = read(STATIC + 'bg-player.js');
const plain = (x) => JSON.parse(JSON.stringify(x));

// Math.random / Date.now を壊した環境でも同じ結果になること（進行がそれらに依存しない証拠）
function loadCore({ poison = false } = {}) {
  const module = { exports: {} };
  const M = Object.create(Math);
  if (poison) M.random = () => { throw new Error('Math.random は使わない'); };
  class D extends Date { static now() { if (poison) throw new Error('Date.now は使わない'); return super.now(); } }
  vm.runInNewContext(CORE_SRC, { module, Math: M, Date: D, Number, String, Array, Object, Error, JSON, Map, Set, Uint32Array, parseInt });
  return module.exports;
}
const G = loadCore();
const WEEK = G.weekOf(Date.parse('2026-12-12T12:00:00+09:00'));
const DEV = '0123456789abcdef0123456789abcdef';

// シード付きの「それっぽい人間」: 狙い位置を少しずつ動かす＋時々キー
function play(C, seed, botSeed = 'bot', { keys = true } = {}) {
  const g = C.createGame(seed);
  const r = C.prng(botSeed);
  let aim = 500;
  while (!g.over) {
    const tgt = g.items.filter((i) => i.kind !== 'bomb').sort((a, b) => b.y - a.y)[0];
    if (tgt && r() < 0.35) { aim += Math.sign(tgt.x / 100 - aim) * Math.floor(20 + r() * 60); g.input('t', aim); }
    if (keys && r() < 0.01) g.input('d', [-1, 0, 1][Math.floor(r() * 3)]);
    if (keys && r() < 0.02) g.input('d', 0);
    g.step();
  }
  return g;
}
const proofOf = (g, meta = {}) => G.makeProof(g, { mode: 'ranked', week: WEEK, attempt: 1, name: 'たろう', device: DEV, realMs: g.tick * 1000 / 60 + 300, at: 1765500000000, ...meta });
const rehash = (p) => { const ev = G.decodeInputs(p.inputs); return { ...p, hash: G.chainHash(p, ev) }; };

// ---------------- 週・盤面 ----------------
test('週: 日本時間の ISO 週（月曜0時で切替・年またぎ W53/W01）', () => {
  assert.equal(WEEK, '2026-W50');
  assert.equal(G.weekOf(Date.parse('2026-12-13T23:59:59+09:00')), '2026-W50');
  assert.equal(G.weekOf(Date.parse('2026-12-14T00:00:00+09:00')), '2026-W51', 'UTC ではまだ日曜でも JST 月曜なら新しい週');
  assert.equal(G.weekOf(Date.parse('2027-01-01T10:00:00+09:00')), '2026-W53');
  assert.equal(G.weekOf(Date.parse('2027-01-04T10:00:00+09:00')), '2027-W01');
  assert.ok(G.isWeek('2026-W50') && !G.isWeek('2026-W54') && !G.isWeek('2026-50'));
});

test('同じ週は同じ盤面（別の読み込み・Math.random/Date.now を壊しても同一）、週替わり・練習は別盤面', () => {
  const P = loadCore({ poison: true });
  const s = G.weeklySeed(WEEK);
  assert.deepEqual(plain(P.spawns(s)), plain(G.spawns(s)));
  assert.ok(G.spawns(s).length > 80, '十分な数が出る');
  const next = G.weeklySeed('2026-W51');
  assert.notDeepEqual(plain(G.spawns(next)), plain(G.spawns(s)), '週替わりで新しい盤面');
  assert.notDeepEqual(plain(G.spawns('practice-00112233')), plain(G.spawns(s)));
  // 同じ入力なら同じ結果（壊した環境でも）
  const a = play(G, s), b = play(P, s);
  assert.equal(a.score, b.score); assert.equal(a.tick, b.tick); assert.deepEqual(plain(a.log), plain(b.log));
  assert.ok(a.score > 0);
});

test('コードに Math.random / Date.now / performance.now を使っていない（進行は決定論）', () => {
  const code = CORE_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.ok(!/Math\.random|Date\.now|performance\.now/.test(code));
});

// ---------------- リプレイ証明 ----------------
test('リプレイ: 入力ログからスコアを完全再現、スコアコードで往復しても検証OK（日本語の表示名も）', () => {
  const g = play(G, G.weeklySeed(WEEK), 'human-1');
  const p = proofOf(g);
  const r = G.replay(p.seed, G.decodeInputs(p.inputs));
  assert.equal(r.score, g.score); assert.equal(r.ticks, g.tick);
  const code = G.toCode(p);
  assert.match(code, /^MHG1\.[A-Za-z0-9_-]+$/);
  const back = G.fromCode(code);
  assert.deepEqual(back, plain(p));
  assert.equal(back.name, 'たろう');
  const v = G.verifyProof(back, { week: WEEK });
  assert.equal(v.ok, true, JSON.stringify(v.reasons));
  assert.equal(v.score, g.score);
  assert.deepEqual(plain(v.flags), []);
  assert.equal(G.fromCode('MHG1.!!!'), null);
  assert.equal(G.fromCode('hello'), null);
});

test('SHA-256 は Node の crypto と一致（ハッシュチェーンの土台）', () => {
  for (const s of ['', 'abc', 'マグネット😀', 'x'.repeat(200)]) assert.equal(G.sha256hex(s), createHash('sha256').update(s).digest('hex'));
});

test('改竄検出: スコア・入力・シード・回数・週を書き換えると弾く', () => {
  const g = play(G, G.weeklySeed(WEEK), 'human-2');
  const p = plain(proofOf(g));
  const reason = (x, o) => G.verifyProof(x, o).reasons[0];
  assert.equal(reason({ ...p, score: p.score + 100 }), 'hash-mismatch', 'スコアだけ変えるとハッシュ不一致');
  assert.equal(reason(rehash({ ...p, score: p.score + 100 })), 'score-mismatch', 'ハッシュを付け直しても再現スコアで弾く');
  const ev = G.decodeInputs(p.inputs);
  const shifted = G.encodeInputs(ev.map(([t, c, v]) => [t, c, c === 't' && v >= 0 ? Math.min(1000, v + 300) : v]));
  assert.equal(reason({ ...p, inputs: shifted }), 'hash-mismatch', '入力を変えるとハッシュ不一致');
  const re = G.verifyProof(rehash({ ...p, inputs: shifted }));
  assert.equal(re.ok, false); assert.equal(re.reasons[0], 'score-mismatch', '入力を変えてハッシュを付け直しても、申告スコアと再現が合わない');
  assert.equal(reason(rehash({ ...p, seed: G.weeklySeed('2026-W49') })), 'seed-mismatch');
  assert.equal(reason(rehash({ ...p, attempt: 4 })), 'bad-attempt');
  assert.equal(reason(p, { week: '2026-W51' }), 'other-week');
  assert.equal(reason(rehash({ ...p, ticks: p.ticks - 1 })), 'ticks-mismatch');
  assert.equal(reason(rehash({ ...p, inputs: p.inputs + '.' + (5000).toString(36) + 'R' })), 'events-after-end');
  assert.equal(reason({ ...p, inputs: 'zzz' }), 'bad-inputs');
  assert.equal(reason({ ...p, device: 'me' }), 'bad-device');
  assert.equal(reason(rehash({ ...p, mode: 'practice' })), 'bad-seed', '週シードを練習と偽れない');
  assert.equal(G.verifyProof(null).ok, false);
});

test('要審査の印: 等間隔・高速連続のキー、狙いの瞬間移動、満点近く、実時間の不一致（拒否はせず印だけ）', () => {
  const regular = Array.from({ length: 60 }, (_, i) => [i * 10, 'd', i % 2 ? 0 : 1]);
  assert.ok(G.analyze(regular, 3600, 60000, 0, 'practice-00').includes('regular-interval'));
  const fast = Array.from({ length: 40 }, (_, i) => [100 + i * 2 + (i % 3), 'd', i % 2 ? -1 : 1]);
  assert.ok(G.analyze(fast, 3600, 60000, 0, 'practice-00').includes('fast-keys'));
  const tele = Array.from({ length: 60 }, (_, i) => [Math.floor(i / 2) * 5 + (i % 2), 't', i % 2 ? 0 : 1000]); // 1 tick で端から端へ×30
  assert.ok(G.analyze(tele, 3600, 60000, 0, 'practice-00').includes('teleport-aim'));
  const seed = G.weeklySeed(WEEK);
  assert.ok(G.analyze([], 3600, 60000, G.maxScore(seed), seed).includes('near-perfect'));
  assert.ok(G.analyze([], 3600, 120000, 0, seed).includes('slow-motion'));
  assert.ok(G.analyze([], 3600, 20000, 0, seed).includes('too-fast'));
  // ふつうの人間らしい記録は印なし・それっぽい人間の記録は通る
  const g = play(G, seed, 'human-3');
  assert.deepEqual(plain(G.verifyProof(proofOf(g)).flags), []);
  // 等間隔ボットの本物の記録は検証OKだが review=true
  const b = G.createGame(seed);
  while (!b.over) { if (b.tick % 6 === 0) b.input('d', (b.tick / 6) % 2 ? -1 : 1); b.step(); }
  const vb = G.verifyProof(proofOf(b));
  assert.equal(vb.ok, true); assert.equal(vb.review, true); assert.ok(vb.flags.includes('regular-interval') || vb.flags.includes('fast-keys'));
});

// ---------------- 回数制限・端末内ランキング ----------------
test('ランク戦は週3回まで（開始で消費）、週が変われば戻る。練習は対象外', () => {
  const m = new Map(); const st = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
  assert.equal(G.rankedLeft(st, WEEK), 3);
  assert.deepEqual([G.beginRanked(st, WEEK), G.beginRanked(st, WEEK), G.beginRanked(st, WEEK)], [1, 2, 3]);
  assert.equal(G.beginRanked(st, WEEK), 0, '4回目は不可');
  assert.equal(G.rankedLeft(st, WEEK), 0);
  assert.equal(G.rankedLeft(st, '2026-W51'), 3, '週替わりで新しい3回');
  assert.equal(G.beginRanked(st, '2026-W51'), 1);
  // 壊れた値でも落ちない
  m.set('mh_game_ranked', '{bad'); assert.equal(G.rankedLeft(st, WEEK), 3);
  assert.equal(G.SKEYS.ranked, 'mh_game_ranked');
});

test('端末内ランキング: 端末IDごとに週の最良1件、スコア順', () => {
  const e = (device, score, at = 1) => ({ week: WEEK, device, name: device, score, at });
  let rows = [];
  rows = G.mergeBoard(rows, e('a', 100)).rows;
  rows = G.mergeBoard(rows, e('b', 300)).rows;
  const r1 = G.mergeBoard(rows, e('a', 50));
  assert.equal(r1.changed, false, '悪い記録では変えない');
  rows = G.mergeBoard(rows, e('a', 400)).rows;
  assert.deepEqual(rows.map((r) => [r.device, r.score]), [['a', 400], ['b', 300]]);
  rows = G.mergeBoard([...rows, { ...e('c', 999), week: '2026-W49' }], e('d', 10)).rows;
  assert.ok(!rows.some((r) => r.device === 'c'), '別の週は混ぜない');
});

// ---------------- 検証サーバー雛形 ----------------
const WORKER_DIR = '../../publish/docs/leaderboard-worker/';
test('検証サーバー雛形: game-core.js はアプリと同一、再シミュレーション一致のみ登録・端末ごと最良1件・回数・レート制限', { skip: !has(WORKER_DIR + 'worker.mjs') && '雛形なし' }, async () => {
  assert.equal(read(WORKER_DIR + 'game-core.js'), CORE_SRC, '決定論ロジックは同じファイルを共有');
  const { handle } = await import(new URL(WORKER_DIR + 'worker.mjs', here));
  const kv = new Map();
  const env = { BOARD: { get: async (k) => (kv.has(k) ? kv.get(k) : null), put: async (k, v) => { kv.set(k, v); } } };
  const now = Date.parse('2026-12-12T12:00:00+09:00');
  const post = (proof, ip = '1.2.3.4') => handle(new Request('https://x.workers.dev/submit', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip }, body: JSON.stringify({ proof }) }), env, now);
  const g1 = play(G, G.weeklySeed(WEEK), 'srv-1'), g2 = play(G, G.weeklySeed(WEEK), 'srv-2');
  const [lo, hi] = g1.score < g2.score ? [g1, g2] : [g2, g1];
  assert.ok(lo.score < hi.score);
  let r = await post(proofOf(hi, { attempt: 1 }));
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { accepted: true, improved: true, score: hi.score, review: [] });
  r = await post(proofOf(lo, { attempt: 2 }));
  assert.equal((await r.json()).improved, false, '悪い記録は板を変えない');
  r = await post(proofOf(lo, { attempt: 2 }));
  assert.equal(r.status, 409, '同じ回数番号は1回だけ');
  r = await post(rehash({ ...plain(proofOf(lo, { attempt: 3 })), score: 99999 }));
  assert.equal(r.status, 422); assert.match((await r.json()).reason, /score-mismatch/);
  r = await post(proofOf(lo, { attempt: 1, week: '2026-W49', seed: undefined }));
  assert.equal(r.status, 422);
  const b = await handle(new Request('https://x.workers.dev/board?week=' + WEEK), env, now);
  const board = await b.json();
  assert.deepEqual(board.rows, [{ name: 'たろう', score: hi.score, review: false }], '端末IDは返さない');
  assert.equal(b.headers.get('Access-Control-Allow-Origin'), '*');
  assert.ok(![...kv.keys()].some((k) => k.includes('1.2.3.4')), 'IP そのものは保存しない');
  // レート制限（1時間10回）
  let last;
  for (let i = 0; i < 12; i++) last = await post({ mode: 'ranked' }, '9.9.9.9');
  assert.equal(last.status, 429);
});

// ---------------- 背景映像（ループしない） ----------------
function makeEl(tag, opts) {
  const listeners = {}, attrs = {}, cls = new Set();
  const el = {
    tag, attrs, style: {}, children: [], parent: null,
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c, on) => (on ?? !cls.has(c)) ? cls.add(c) : cls.delete(c) },
    get className() { return [...cls].join(' '); }, set className(v) { cls.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
    setAttribute(k, v) { attrs[k] = String(v); }, getAttribute(k) { return k in attrs ? attrs[k] : null; }, removeAttribute(k) { delete attrs[k]; },
    addEventListener(t, f) { (listeners[t] ||= new Set()).add(f); }, removeEventListener(t, f) { listeners[t]?.delete(f); },
    fire(t) { [...(listeners[t] || [])].forEach((f) => f({ type: t })); },
    get firstChild() { return el.children[0] || null; },
    insertBefore(n, ref) { n.parent = el; const i = ref ? el.children.indexOf(ref) : -1; i < 0 ? el.children.push(n) : el.children.splice(i, 0, n); },
    after(n) { const p = el.parent; n.parent = p; p.children.splice(p.children.indexOf(el) + 1, 0, n); },
  };
  if (tag === 'video') {
    Object.assign(el, { muted: false, loop: true, playsInline: false, preload: '', paused: true, loads: 0, plays: 0, currentTime: 0, playbackRate: 1, defaultPlaybackRate: 1 });
    Object.defineProperty(el, 'src', { get: () => attrs.src || '', set: (v) => { attrs.src = String(v); } });
    Object.defineProperty(el, 'duration', { get: () => (attrs.src ? opts.duration : NaN) });
    el.load = () => { el.loads++; };
    el.play = () => { el.plays++; el.paused = false; return Promise.resolve(); };
    el.pause = () => { el.paused = true; };
  }
  return el;
}
const CAT_SRC = read(STATIC + 'bg-videos.js');
const CAT = (() => { const ctx = { window: {} }; vm.runInNewContext(CAT_SRC, ctx); return { cats: ctx.window.MH_BG_CATS, videos: ctx.window.MH_BG_VIDEOS }; })();
function makeWorld({ duration = NaN, store = {}, videos = CAT.videos } = {}) {
  let now = 1_000_000, timers = [], seq = 0;
  const opts = { duration };
  const setTimeout = (f, ms = 0) => { const id = ++seq; timers.push({ id, at: now + Math.max(0, ms), f }); return id; };
  const clearTimeout = (id) => { timers = timers.filter((t) => t.id !== id); };
  class FakeDate extends Date { static now() { return now; } }
  const bg = makeEl('div', opts); bg.className = 'forest-bg';
  const docL = {};
  const document = { hidden: false, readyState: 'complete', querySelector: (s) => (s === '.forest-bg' ? bg : null), createElement: (t) => makeEl(t, opts), addEventListener: (t, f) => (docL[t] ||= []).push(f) };
  const ls = new Map(Object.entries(store));
  const win = {
    document, navigator: { onLine: true, connection: { saveData: false } }, setTimeout, clearTimeout, Date: FakeDate, Promise, Math, Number, String, Array, Object, Error, JSON, Set, Map, encodeURIComponent,
    localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)) },
    matchMedia: () => ({ matches: false }), innerWidth: 1440, devicePixelRatio: 2, addEventListener: () => {},
    Image: class { set src(v) { this._s = v; } decode() { return Promise.resolve(); } }, MH_BG_CATS: CAT.cats, MH_BG_VIDEOS: videos,
  };
  win.window = win;
  vm.runInNewContext(PLAYER, win);
  const vids = bg.children.filter((c) => c.tag === 'video');
  const flush = () => new Promise((r) => setImmediate(r));
  return {
    api: win.MHBg, vids, opts, bg,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flush(); await flush();
        timers.sort((a, b) => a.at - b.at || a.id - b.id);
        const t = timers[0];
        if (!t || t.at > end) break;
        timers.shift(); now = t.at; t.f();
      }
      now = end; await flush(); await flush();
    },
    loading: () => vids.filter((v) => v.getAttribute('src') && !v.classList.contains('on')),
    playing: () => vids.filter((v) => v.classList.contains('on')),
    async ok(v) { v.fire('canplay'); for (let i = 0; i < 4; i++) await flush(); },
    idOf: (v) => Number(v.src.match(/videos\/(\d+)\//)[1]),
  };
}
const BG = (() => { const module = { exports: {} }; vm.runInNewContext(PLAYER, { module, Math, Number, String, Array, Object, Error, JSON }); return module.exports; })();

test('背景: 再生速度0.5〜0.7、1シーンは切替間隔いっぱい（数分）・暗転計画・4Kはソース上限へ', () => {
  for (let i = 0; i <= 20; i++) { const r = BG.pickRate(() => i / 20.0001); assert.ok(r >= 0.5 && r <= 0.7, String(r)); }
  assert.equal(BG.pickRate(() => 0), 0.5); assert.equal(BG.pickRate(() => 0.9999), 0.7);
  assert.equal(BG.switchDelay(180000), 180000, 'クリップが短くても3分続ける');
  assert.equal(BG.switchDelay(600000), 600000);
  assert.equal(BG.loopDelay(20, 0, 0.5), 38000, '自己ループは終端2秒前');
  assert.equal(BG.clipEndAction(180000, 38000), 'loop');
  assert.equal(BG.clipEndAction(40000, 38000), 'switch', '終端直後に切替なら終端で切替');
  assert.deepEqual(plain(BG.dimPlan(false)), { inMs: 1000, outMs: 1600 });
  assert.deepEqual(plain(BG.dimPlan(true)), { inMs: 0, outMs: 0 }, 'reduced-motionは即時');
  assert.equal(BG.pickQuality('2160', 1440, 2), 2160);
  assert.equal(BG.sourceQuality(2160), 1080, 'Mixkit上限1080');
  assert.equal(BG.qualityNote(2160, 1080), '4Kなし→1080p');
  assert.equal(BG.longPickQuality(0b0101, 2160), 1080, '長尺も実在する画質まで');
  assert.equal(BG.longPickQuality(0b0101, 720), 1080, '720が無い長尺は480でなく1080（画質優先）');
  assert.match(BG.longUrl(['e/ea', 'A B.webm'], 1080), /transcoded\/e\/ea\/A_B\.webm\/A_B\.webm\.1080p\.vp9\.webm$/);
});

test('背景: 長尺カタログは自然映像だけに絞る（報道・短尺・低画質を除く）', () => {
  const cats = ['waterfall', 'forest'];
  const rows = [
    ['a/aa', 'Big Waterfall timelapse.webm', 0b0101, 240, [0], 'CC BY 4.0', 'x'],
    ['b/bb', 'City news report.webm', 0b0101, 240, [0], 'CC BY 4.0', 'x'],
    ['c/cc', 'Forest stream.webm', 0b0001, 240, [1], 'CC0', 'x'],
    ['d/dd', 'Mountain lake.webm', 0b0101, 30, [1], 'CC0', 'x'],
  ];
  assert.equal(BG.filterLong(rows, cats, 'all').length, 1);
  assert.equal(BG.filterLong(rows, cats, 'waterfall').length, 1);
  assert.equal(BG.filterLong(rows, cats, 'forest').length, 0);
});

test('背景: 短いクリップは自己クロスフェードで継ぎ目なくつなぎ、シーン切替は暗転', async () => {
  const w = makeWorld({ duration: 20, store: { mh_bg_interval: '3' } });
  assert.ok(w.vids.every((v) => v.loop === false), 'loop=false');
  await w.advance(0);
  const first = w.loading()[0];
  await w.ok(first);
  assert.equal(w.playing()[0], first);
  const firstId = w.idOf(first);
  // 終端（20秒/0.5〜0.7倍）の手前で同じ映像を裏に読み、自己クロスフェード
  await w.advance(45000);
  const loopVid = w.loading()[0] || w.playing().find((v) => v !== first);
  if (loopVid) { await w.ok(loopVid); await w.advance(5000); }
  assert.equal(w.idOf(w.playing()[0]), firstId, '同じ映像を数分続ける（頻繁に切り替えない）');
  // ended が来ても次シーンへは行かず頭出しして続ける
  w.playing()[0].fire('ended');
  await w.advance(0);
  assert.equal(w.idOf(w.playing()[0]), firstId);
  assert.equal(w.api.status().kind, 'video');
});

test('背景: 既存の軽量化・フォールバックの配線は残る（非表示停止・reduced-motion 等・連続失敗・CSP）', () => {
  assert.match(PLAYER, /visibilitychange/);
  assert.match(PLAYER, /reduced-motion/); assert.match(PLAYER, /save-data/); assert.match(PLAYER, /"battery"/);
  assert.match(PLAYER, /MAX_FAILS/);
  assert.match(PLAYER, /v\.loop = false/);
  assert.ok(!/v\.loop = true/.test(PLAYER));
});

// ---------------- 画面・配線 ----------------
test('画面: ナビに「ミニゲーム」、game-core → game-ui → app.js の順、routes.game、非表示で停止、正直な注記', () => {
  const html = read(STATIC + 'index.html');
  assert.match(html, /href="(\.)?\/?#\/game" data-route="game"[\s\S]*?ミニゲーム/);
  const ic = html.indexOf('game-core.js'), iu = html.indexOf('game-ui.js'), ia = SITE ? html.indexOf('/app.js"') : html.indexOf('boot-web.js');
  assert.ok(html.indexOf('bg-player.js') < ic && ic < iu && iu < ia, `順序 ${ic} ${iu} ${ia}`);
  const app = read(SITE ? '../../site/static/app.js' : '../www/app.js');
  assert.match(app, /routes\.game = async/);
  assert.match(app, /routeCleanup = window\.MHGameUI\.mount\(view/);
  assert.match(app, /if \(routeCleanup\) \{ try \{ routeCleanup\(\); \}/);
  assert.match(UI_SRC, /visibilitychange/); assert.match(UI_SRC, /cancelAnimationFrame/);
  assert.match(UI_SRC, /端末（アプリ）だけでマクロ・自動操作・改造を完全に防ぐことはできません/);
  assert.match(UI_SRC, /ランキングURL（空＝通信しない）/);
  assert.match(UI_SRC, /連絡の内容などの個人情報は送りません/);
  // 通信は1か所だけ、ランキングURLが有効な時だけ
  assert.equal((UI_SRC.match(/\bfetch\(/g) || []).length, 1);
  assert.match(UI_SRC, /const base = rankUrl\(\);\s*if \(!base\) return Promise\.resolve\(null\);/);
  assert.match(UI_SRC, /const base = rankUrl\(\);\s*if \(!base\) return null;/);
  assert.match(UI_SRC, /credentials: "omit"/);
  // ランキングURLは workers.dev の https だけ（CSP と揃える）
  const re = new RegExp(UI_SRC.match(/const URL_RE = \/(.+)\/;/)[1]);
  assert.ok(re.test('https://magnethub-leaderboard.someone.workers.dev'));
  assert.ok(!re.test('http://a.workers.dev') && !re.test('https://evil.example.com') && !re.test('https://workers.dev.evil.com') && !re.test(''));
});

test('www（アプリ同梱）に同期済み・CSP の connect-src に *.workers.dev（アプリ・サイト）', () => {
  for (const f of ['game-core.js', 'game-ui.js', 'bg-player.js']) assert.ok(has('../www/' + f), f);
  assert.equal(read('../www/game-core.js'), CORE_SRC);
  assert.equal(read('../www/bg-player.js'), PLAYER);
  const www = read('../www/index.html');
  assert.ok(www.indexOf('./game-core.js') > 0 && www.indexOf('./game-ui.js') < www.indexOf('boot-web.js'));
  const csp = JSON.parse(read('../src-tauri/tauri.conf.json')).app.security.csp;
  assert.match(csp, /connect-src [^;]*https:\/\/\*\.workers\.dev/);
  assert.match(csp, /script-src 'self';/);
  if (has('../../site/server.py')) assert.match(read('../../site/server.py'), /connect-src 'self' https:\/\/\*\.workers\.dev/);
});

test('版: v36 以降の一式（版の一致は最新の fix で確認）', () => {
  assert.ok(Number(APP_VERSION) >= 36);
  assert.equal(JSON.parse(read('../src-tauri/tauri.conf.json')).version, APP_VERSION + '.0.0');
  for (const p of ['../../version.txt', '../../publish/version.txt', '../../publish/school-slack-hubot/version.txt']) if (has(p)) assert.equal(read(p).trim(), APP_VERSION, p);
  assert.match(JSON.parse(read('../package.json')).scripts.test, /tests\/fix-v36\.test\.mjs/);
});

test('文書: PRIVACY・SETUP-GUIDE にミニゲーム（端末内のみ・URL設定時だけ表示名とスコア証明を送信）', { skip: !has('../../PRIVACY.md') && '文書なし' }, () => {
  assert.match(read('../../PRIVACY.md'), /ミニゲーム[\s\S]*端末の中だけ[\s\S]*ランキングURL[\s\S]*表示名とスコアの証明[\s\S]*個人情報は送信しません/);
  assert.match(read('../../SETUP-GUIDE.md'), /ミニゲーム[\s\S]*端末の中だけ[\s\S]*表示名とスコアの証明/);
});

// v36 追加分（長尺映像・暗転・4K・収集部撤去・期限切れ締切・アイコン・ギザギザ削除）
import { readFileSync as _rfs } from "node:fs";
const _bg = _rfs(new URL("../../site/static/bg-player.js", import.meta.url), "utf8");
const _app = _rfs(new URL("../../site/static/app.js", import.meta.url), "utf8");
const _css = _rfs(new URL("../../site/static/app.css", import.meta.url), "utf8");
const _idx = _rfs(new URL("../../site/static/index.html", import.meta.url), "utf8");
const _csp = _rfs(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8");
test("v36追加: 長尺カタログ（数分・731本）とURL/画質選択", async () => {
  const vm = await import("node:vm");
  const ctx = { window: {} }; vm.createContext(ctx);
  vm.runInContext(_rfs(new URL("../../site/static/bg-long.js", import.meta.url), "utf8"), ctx);
  const v = ctx.window.MH_BG_LONG;
  assert.ok(v.length > 500);
  assert.ok(v.every((x) => x[3] >= 90));
  assert.ok(v.filter((x) => x[3] >= 120).length > 400);
  const core = (await import("../../site/static/bg-player.js")).default || globalThis.MHBgCore;
  const c = core && core.longUrl ? core : null;
  assert.ok(_bg.includes("MH_BG_LONG") && _bg.includes("upload.wikimedia.org"));
  assert.ok(_idx.includes("bg-long.js"));
  assert.ok(_csp.includes("https://upload.wikimedia.org"));
});
test("v36追加: 暗転切替・4Kオプション・ギザギザ削除・収集部は旧構成のみ", () => {
  assert.ok(_bg.includes("bg-dim") && _css.includes(".bg-dim"));
  assert.ok(_app.includes('opt("2160", "4K'));
  assert.ok(_css.includes("ギザギザ（木々のシルエット）は削除"));
  assert.ok(_app.includes('legacy ? [["s-col"'));
  assert.ok(_app.includes("ログインすると Slack・Gmail・N Lobby の3つとも自動で集めます"));
});
test("v36追加: 過ぎた締切は締切として扱わない", () => {
  const pipe = _rfs(new URL("../src/pipeline.js", import.meta.url), "utf8");
  assert.ok(pipe.includes("deadline_past"));
  assert.ok(_app.includes("過ぎた締切は締切一覧・朝まとめ・締切順に出しません"));
});
