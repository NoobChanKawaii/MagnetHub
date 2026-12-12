// v36（ベータ）背景映像の回帰テスト。ミニゲームと長尺Commonsは v38 で削除（fix-v38 参照）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { APP_VERSION } from '../src/update-keys.js';
const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
const has = (p) => existsSync(new URL(p, here));
const SITE = has('../../site/static/bg-player.js');
const STATIC = SITE ? '../../site/static/' : '../www/';
const PLAYER = read(STATIC + 'bg-player.js');
const plain = (x) => JSON.parse(JSON.stringify(x));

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

test('版: v36 以降の一式（版の一致は最新の fix で確認）', () => {
  assert.ok(Number(APP_VERSION) >= 36);
  assert.equal(JSON.parse(read('../src-tauri/tauri.conf.json')).version, APP_VERSION + '.0.0');
  for (const p of ['../../version.txt', '../../publish/version.txt', '../../publish/school-slack-hubot/version.txt']) if (has(p)) assert.equal(read(p).trim(), APP_VERSION, p);
  assert.match(JSON.parse(read('../package.json')).scripts.test, /tests\/fix-v36\.test\.mjs/);
});


import { readFileSync as _rfs } from "node:fs";
const _bg = _rfs(new URL("../../site/static/bg-player.js", import.meta.url), "utf8");
const _app = _rfs(new URL("../../site/static/app.js", import.meta.url), "utf8");
const _css = _rfs(new URL("../../site/static/app.css", import.meta.url), "utf8");
const _idx = _rfs(new URL("../../site/static/index.html", import.meta.url), "utf8");
const _csp = _rfs(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8");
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
