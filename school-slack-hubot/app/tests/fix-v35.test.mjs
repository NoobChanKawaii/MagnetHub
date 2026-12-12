// v35（ベータ）: 背景映像（Mixkit）の回帰テスト。
// 純粋関数（MHBgCore）と、偽の DOM・偽の時計で動かす映像プレイヤーの状態遷移、配線（CSP・読込順・版）を確かめる。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { APP_VERSION } from '../src/update-keys.js';

const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
const has = (p) => existsSync(new URL(p, here));
// 配布元の作業場（VM）では site/static が正。公開リポジトリ側（app/ だけ）は同梱済み www/ を見る
const SITE = has('../../site/static/bg-player.js');
const STATIC = SITE ? '../../site/static/' : '../www/';
const PLAYER = read(STATIC + 'bg-player.js');
const CATALOG = read(STATIC + 'bg-videos.js');

function loadCore() {
  const module = { exports: {} };
  vm.runInNewContext(PLAYER, { module, Math, Number, String, Array, Object, Error, JSON });
  return module.exports;
}
function loadCatalog() {
  const ctx = { window: {} };
  vm.runInNewContext(CATALOG, ctx);
  return { cats: ctx.window.MH_BG_CATS, videos: ctx.window.MH_BG_VIDEOS };
}
const C = loadCore();
const plain = (x) => JSON.parse(JSON.stringify(x)); // vm の別 realm の値を比較できる形に
const CAT = loadCatalog();

test('カタログ: 500本超・形式・カテゴリ番号が範囲内・ID重複なし', () => {
  assert.ok(Array.isArray(CAT.videos) && CAT.videos.length > 500, '件数 ' + CAT.videos?.length);
  assert.ok(CAT.cats.length >= 20);
  const ids = new Set();
  for (const [id, slug, cats] of CAT.videos) {
    assert.ok(Number.isInteger(id) && id > 0);
    assert.match(slug, /^[a-z0-9-]+$/);
    assert.ok(Array.isArray(cats) && cats.every((c) => Number.isInteger(c) && c >= 0 && c < CAT.cats.length));
    assert.ok(!ids.has(id), '重複 ' + id); ids.add(id);
  }
  for (const k of ['mountain', 'underwater', 'ocean', 'forest', 'waterfall', 'stars']) assert.ok(CAT.cats.includes(k), k);
  // 全カテゴリに日本語ラベルがある
  for (const k of CAT.cats) assert.ok(C.CAT_LABELS[k], 'ラベルなし: ' + k);
});

test('URL生成・元ページ・タイトル整形', () => {
  assert.equal(C.videoUrl(4006, 720), 'https://assets.mixkit.co/videos/4006/4006-720.mp4');
  assert.equal(C.videoUrl(4006, 360), 'https://assets.mixkit.co/videos/4006/4006-360.mp4');
  assert.equal(C.videoUrl(4006, 1080), 'https://assets.mixkit.co/videos/4006/4006-1080.mp4');
  assert.throws(() => C.videoUrl(4006, 480));
  assert.throws(() => C.videoUrl('4006/../x', 720));
  assert.equal(C.pageUrl(4006, 'sea-waves-at-dusk'), 'https://mixkit.co/free-stock-video/sea-waves-at-dusk-4006/');
  assert.equal(C.titleFromSlug('sea-waves--at-dusk'), 'Sea waves at dusk');
  assert.equal(C.titleFromSlug(''), '');
});

test('画質: 自動は720上限（実効幅900超→720、他→360）、手動はそのまま、失敗時は下げる', () => {
  assert.equal(C.pickQuality('auto', 1440, 2), 720);
  assert.equal(C.pickQuality('auto', 3840, 2), 720); // 4Kでも1080にはしない
  assert.equal(C.pickQuality('auto', 800, 1), 360);
  assert.equal(C.pickQuality('auto', 500, 2), 720); // 実効1000
  assert.equal(C.pickQuality('auto', 450, 2), 360); // 実効900ちょうど
  assert.equal(C.pickQuality('1080', 300, 1), 1080);
  assert.equal(C.pickQuality('720', 300, 1), 720);
  assert.equal(C.pickQuality('360', 3000, 2), 360);
  assert.equal(C.pickQuality('bogus', 1920, 1), 720);
  assert.equal(C.downgrade(1080), 720);
  assert.equal(C.downgrade(720), 360);
  assert.equal(C.downgrade(360), null);
});

test('シャッフルバッグ: 出し切るまで重複なし、補充の境目でも直前と同じにしない', () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const bag = C.makeBag(50, rand);
  let last = -1;
  for (let round = 0; round < 20; round++) {
    const seen = new Set();
    for (let i = 0; i < 50; i++) {
      const v = bag.next();
      assert.ok(v >= 0 && v < 50);
      assert.ok(!seen.has(v), '同じ周で重複');
      assert.notEqual(v, last, '連続して同じ');
      seen.add(v); last = v;
    }
    assert.equal(seen.size, 50);
  }
  assert.equal(C.makeBag(0).next(), -1);
  const one = C.makeBag(1);
  assert.equal(one.next(), 0); assert.equal(one.next(), 0);
});

test('カテゴリ絞り込み: 該当だけ／不明・0件ならすべて', () => {
  const all = C.filterVideos(CAT.videos, CAT.cats, 'all');
  assert.equal(all.length, CAT.videos.filter((v) => C.isNatureSlug(v[1])).length); // v38: 自然の景色だけ
  const ci = CAT.cats.indexOf('underwater');
  const uw = C.filterVideos(CAT.videos, CAT.cats, 'underwater');
  assert.ok(uw.length > 0 && uw.length < all.length);
  assert.ok(uw.every((v) => v[2].includes(ci)));
  assert.equal(C.filterVideos(CAT.videos, CAT.cats, 'nope').length, all.length);
  assert.deepEqual(plain(C.filterVideos(undefined, CAT.cats, 'all')), []);
});

test('設定キー・既定値・正規化', () => {
  assert.deepEqual(plain(C.KEYS), { mode: 'mh_bg_mode', cat: 'mh_bg_cat', quality: 'mh_bg_quality', interval: 'mh_bg_interval' });
  assert.deepEqual(plain(C.DEFAULTS), { mode: 'video', cat: 'all', quality: 'auto', interval: 3 });
  assert.deepEqual(plain(C.INTERVALS), [1, 3, 6, 10]);
  assert.deepEqual(plain(C.normalize({ mode: 'x', cat: '__proto__', quality: 999, interval: '7' })), plain(C.DEFAULTS));
  assert.deepEqual(plain(C.normalize({ mode: 'still', cat: 'snow', quality: '360', interval: '10' })), { mode: 'still', cat: 'snow', quality: '360', interval: 10 });
  const m = new Map();
  const st = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
  assert.deepEqual(plain(C.loadSettings(st)), plain(C.DEFAULTS));
  C.saveSettings(st, { mode: 'photo', cat: 'mountain', quality: '1080', interval: 6 });
  assert.equal(m.get('mh_bg_mode'), 'photo');
  assert.deepEqual(plain(C.loadSettings(st)), { mode: 'photo', cat: 'mountain', quality: '1080', interval: 6 });
  assert.deepEqual(plain(C.loadSettings({ getItem() { throw new Error('denied'); } })), plain(C.DEFAULTS));
});

test('映像を使わない条件: 写真/静止・reduced-motion・省データ・オフライン・低バッテリー（非充電）', () => {
  const ok = { mode: 'video', catalogSize: 10 };
  assert.equal(C.videoBlockReason(ok), '');
  assert.equal(C.videoBlockReason({ ...ok, mode: 'photo' }), 'mode');
  assert.equal(C.videoBlockReason({ ...ok, mode: 'still' }), 'mode');
  assert.equal(C.videoBlockReason({ ...ok, reducedMotion: true }), 'reduced-motion');
  assert.equal(C.videoBlockReason({ ...ok, saveData: true }), 'save-data');
  assert.equal(C.videoBlockReason({ ...ok, offline: true }), 'offline');
  assert.equal(C.videoBlockReason({ ...ok, battery: { level: 0.15, charging: false } }), 'battery');
  assert.equal(C.videoBlockReason({ ...ok, battery: { level: 0.15, charging: true } }), '');
  assert.equal(C.videoBlockReason({ ...ok, battery: { level: 0.2, charging: false } }), '');
  assert.equal(C.videoBlockReason({ mode: 'video', catalogSize: 0 }), 'no-catalog');
});

// ---------------- 偽の DOM で映像プレイヤーを動かす ----------------
function makeEl(tag) {
  const listeners = {};
  const attrs = {};
  const cls = new Set();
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
    Object.assign(el, { muted: false, loop: false, playsInline: false, preload: '', paused: true, loads: 0, plays: 0 });
    Object.defineProperty(el, 'src', { get: () => attrs.src || '', set: (v) => { attrs.src = String(v); } });
    el.load = () => { el.loads++; };
    el.play = () => { el.plays++; el.paused = false; return Promise.resolve(); };
    el.pause = () => { el.paused = true; };
  }
  return el;
}
function makeWorld({ videos = CAT.videos, reduced = false, saveData = false, store = {}, battery = null, width = 1440, dpr = 2 } = {}) {
  let now = 1_000_000;
  let timers = [], seq = 0;
  const setTimeout = (f, ms = 0) => { const id = ++seq; timers.push({ id, at: now + Math.max(0, ms), f }); return id; };
  const clearTimeout = (id) => { timers = timers.filter((t) => t.id !== id); };
  class FakeDate extends Date { static now() { return now; } }
  const bg = makeEl('div'); bg.className = 'forest-bg';
  const docL = {};
  const document = {
    hidden: false, readyState: 'complete',
    querySelector: (s) => (s === '.forest-bg' ? bg : null),
    createElement: makeEl,
    addEventListener: (t, f) => (docL[t] ||= []).push(f),
  };
  const winL = {};
  const ls = new Map(Object.entries(store));
  const navigator = { onLine: true, connection: { saveData } };
  if (battery) {
    const b = { ...battery, l: {}, addEventListener(t, f) { (b.l[t] ||= []).push(f); } };
    navigator.getBattery = () => Promise.resolve(b);
    navigator._battery = b;
  }
  const win = {
    document, navigator, setTimeout, clearTimeout, Date: FakeDate, Promise, Math, Number, String, Array, Object, Error, JSON, Set, Map, encodeURIComponent,
    localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)) },
    matchMedia: () => ({ matches: reduced }), innerWidth: width, devicePixelRatio: dpr,
    addEventListener: (t, f) => (winL[t] ||= []).push(f),
    Image: class { set src(v) { this._s = v; } decode() { return Promise.resolve(); } },
    MH_BG_CATS: CAT.cats, MH_BG_VIDEOS: videos,
  };
  win.window = win;
  vm.runInNewContext(PLAYER, win);
  const vids = bg.children.filter((c) => c.tag === 'video');
  const flush = () => new Promise((r) => setImmediate(r));
  const world = {
    win, bg, vids, ls, navigator, document, api: win.MHBg,
    get now() { return now; },
    timers: () => timers.slice(),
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
    withSrc: () => vids.filter((v) => v.getAttribute('src')),
    async ok(v) { v.fire('canplay'); await flush(); await flush(); await flush(); },
    async fail(v) { v.fire('error'); await flush(); await flush(); await flush(); },
    setHidden(h) { document.hidden = h; (docL.visibilitychange || []).forEach((f) => f()); },
    fireWin(t) { (winL[t] || []).forEach((f) => f()); },
  };
  return world;
}

test('プレイヤー: 起動→最初の1本を720で読み→再生、2枚目は切替15秒前まで読まない、切替後は旧videoを解放', async () => {
  const w = makeWorld();
  assert.equal(w.vids.length, 2);
  // v36 からループしない（fix-v36 で確認）
  assert.ok(w.vids.every((v) => v.muted && v.loop === false && v.playsInline && v.getAttribute('playsinline') === ''));
  await w.advance(0);
  assert.equal(w.api.status().kind, 'loading');
  const [first] = w.loading();
  assert.ok(first, '最初の1本を読み始める');
  assert.match(first.src, /^https:\/\/assets\.mixkit\.co\/videos\/(\d+)\/\1-720\.mp4$/);
  await w.ok(first);
  assert.equal(w.api.status().kind, 'video');
  assert.equal(w.playing().length, 1);
  assert.ok(w.bg.classList.contains('has-video'));
  const cur = w.api.status().current;
  assert.equal(cur.q, 720);
  assert.match(cur.page, /^https:\/\/mixkit\.co\/free-stock-video\/[a-z0-9-]+-\d+\/$/);
  // 既定3分。2分44秒の時点ではまだ1本だけ
  await w.advance(3 * 60000 - 16000);
  assert.equal(w.withSrc().length, 1, '切替の15秒前までは1本だけ');
  await w.advance(2000);
  const [nxt] = w.loading();
  assert.ok(nxt, '15秒前から次を読む');
  assert.notEqual(nxt.src, first.src);
  await w.ok(nxt);
  assert.equal(w.playing().length, 1, '先読み中は切り替えない');
  await w.advance(15100); // 3分到達＋暗転1秒
  assert.equal(w.playing()[0], nxt);
  assert.equal(w.api.status().current.id, Number(nxt.src.match(/videos\/(\d+)\//)[1]));
  await w.advance(2400); // クロスフェード後
  assert.equal(first.getAttribute('src'), null, '旧videoはsrc解放');
  assert.equal(w.withSrc().length, 1);
});

test('プレイヤー: 取得失敗は 720→360 と下げ、それでも駄目なら次の映像。連続3回で写真へ→時間をおいて再試行', async () => {
  const w = makeWorld();
  await w.advance(0);
  let v = w.loading()[0];
  const id1 = v.src.match(/videos\/(\d+)\//)[1];
  assert.match(v.src, /-720\.mp4$/);
  await w.fail(v);
  v = w.loading()[0];
  assert.equal(v.src, `https://assets.mixkit.co/videos/${id1}/${id1}-360.mp4`, '同じ映像を360で再試行');
  await w.fail(v);
  v = w.loading()[0];
  assert.ok(!v.src.includes(`/${id1}/`), '次の映像へ');
  assert.match(v.src, /-720\.mp4$/);
  await w.fail(v); await w.fail(w.loading()[0]);
  await w.fail(w.loading()[0]); await w.fail(w.loading()[0]);
  assert.equal(w.api.status().kind, 'photo');
  assert.equal(w.api.status().reason, 'error');
  assert.equal(w.withSrc().length, 0, '写真へ戻ったら映像は持たない');
  await w.advance(9 * 60000);
  assert.equal(w.withSrc().length, 0);
  await w.advance(2 * 60000);
  assert.equal(w.api.status().kind, 'loading', '間隔を空けて再試行');
  assert.equal(w.loading().length, 1);
});

test('プレイヤー: 1080 は手動のみ。無ければ720に下げる', async () => {
  const w = makeWorld({ store: { mh_bg_quality: '1080' } });
  await w.advance(0);
  const v = w.loading()[0];
  assert.match(v.src, /-1080\.mp4$/);
  await w.fail(v);
  assert.match(w.loading()[0].src, /-720\.mp4$/);
  await w.ok(w.loading()[0]);
  assert.equal(w.api.status().current.q, 720);
  // 自動では小さい画面で360
  const w2 = makeWorld({ width: 800, dpr: 1 });
  await w2.advance(0);
  assert.match(w2.loading()[0].src, /-360\.mp4$/);
});

test('プレイヤー: 非表示で一時停止・タイマー停止、表示復帰で再開（残り時間から）', async () => {
  const w = makeWorld({ store: { mh_bg_interval: '1' } });
  await w.advance(0);
  await w.ok(w.loading()[0]);
  const cur = w.playing()[0];
  await w.advance(20000);
  w.setHidden(true);
  assert.ok(cur.paused);
  assert.equal(w.timers().length, 0, '非表示中はタイマーなし');
  await w.advance(10 * 60000);
  assert.equal(w.withSrc().length, 1, '非表示中は読み込まない');
  w.setHidden(false);
  assert.ok(!cur.paused);
  await w.advance(40000 - 15000 - 1000);
  assert.equal(w.withSrc().length, 1);
  await w.advance(2000);
  assert.equal(w.loading().length, 1, '残り15秒で先読み');
});

test('プレイヤー: reduced-motion・省データ・写真/静止モード・低バッテリーでは映像を一切取得しない', async () => {
  for (const opt of [{ reduced: true }, { saveData: true }, { store: { mh_bg_mode: 'photo' } }, { store: { mh_bg_mode: 'still' } }]) {
    const w = makeWorld(opt);
    await w.advance(5 * 60000);
    assert.equal(w.withSrc().length, 0, JSON.stringify(opt));
    assert.equal(w.api.status().kind, 'photo');
  }
  const w = makeWorld({ battery: { level: 0.1, charging: false } });
  await w.advance(0);
  assert.equal(w.api.status().kind, 'photo');
  assert.equal(w.api.status().reason, 'battery');
  assert.equal(w.withSrc().length, 0);
  // 充電を始めたら映像へ
  const b = w.navigator._battery; b.charging = true; b.l.chargingchange.forEach((f) => f());
  await w.advance(0);
  assert.equal(w.api.status().kind, 'loading');
});

test('プレイヤー: オフラインで写真へ、オンライン復帰で再開', async () => {
  const w = makeWorld();
  await w.advance(0);
  await w.ok(w.loading()[0]);
  w.navigator.onLine = false; w.fireWin('offline');
  assert.equal(w.api.status().kind, 'photo');
  assert.equal(w.withSrc().length, 0);
  w.navigator.onLine = true; w.fireWin('online');
  await w.advance(0);
  assert.equal(w.api.status().kind, 'loading');
});

test('プレイヤー: 設定は即時反映（カテゴリ・モード・間隔）と「次の映像へ」', async () => {
  const w = makeWorld();
  await w.advance(0);
  await w.ok(w.loading()[0]);
  w.api.set({ cat: 'underwater' });
  assert.equal(w.ls.get('mh_bg_cat'), 'underwater');
  await w.advance(0);
  const ci = CAT.cats.indexOf('underwater');
  const v = w.loading()[0];
  const id = Number(v.src.match(/videos\/(\d+)\//)[1]);
  assert.ok(CAT.videos.find((x) => x[0] === id)[2].includes(ci), '水中から選ぶ');
  assert.equal(w.api.status().count, C.filterVideos(CAT.videos, CAT.cats, 'underwater').length);
  await w.ok(v);
  // 次の映像へ: 即読み→切替
  assert.equal(w.api.next(), true);
  await w.advance(0);
  const n = w.loading()[0];
  assert.ok(n);
  await w.ok(n);
  await w.advance(1100); // 暗転してから切替
  assert.equal(w.playing()[0], n);
  // 間隔10分へ: 9分44秒までは先読みしない
  w.api.set({ interval: 10 });
  assert.equal(w.ls.get('mh_bg_interval'), '10');
  await w.advance(10 * 60000 - 16000);
  assert.equal(w.loading().length, 0);
  // 写真へ切替で映像を即解放
  w.api.set({ mode: 'photo' });
  assert.equal(w.api.status().kind, 'photo');
  await w.advance(3000);
  assert.equal(w.withSrc().length, 0);
  assert.equal(w.api.next(), false);
});

test('プレイヤー: 先読みが済んだ1本をそのまま使う（二重取得・二重切替しない）', async () => {
  const w = makeWorld({ store: { mh_bg_interval: '1' } });
  await w.advance(0);
  await w.ok(w.loading()[0]);
  await w.advance(46000);
  const pre = w.loading()[0];
  await w.ok(pre);
  const src = pre.src, loads = pre.loads;
  // 非表示→復帰を挟んでも同じ1本
  w.setHidden(true); w.setHidden(false);
  await w.advance(15000);
  assert.equal(w.playing()[0], pre);
  assert.equal(pre.src, src);
  assert.equal(pre.loads, loads, '読み直していない');
  assert.equal(w.playing().length, 1);
});

test('プレイヤー: 先読み中にカテゴリを変えても、古い読み込みの canplay が新しい読み込みを壊さない', async () => {
  const w = makeWorld({ store: { mh_bg_interval: '1' } });
  await w.advance(0);
  await w.ok(w.loading()[0]);
  const cur = w.playing()[0];
  await w.advance(46000); // 先読み開始（まだ canplay 前）
  const slot = w.loading()[0];
  const oldSrc = slot.src;
  w.api.set({ cat: 'waterfall' });
  await w.advance(0);
  assert.equal(w.playing()[0], cur, '再生中の映像は残す（写真に戻さない）');
  assert.equal(w.api.status().kind, 'video');
  const fresh = w.loading()[0];
  assert.equal(fresh, slot, '同じ枠に読み直す');
  assert.notEqual(fresh.src, oldSrc);
  const ci = CAT.cats.indexOf('waterfall');
  assert.ok(CAT.videos.find((x) => x[0] === Number(fresh.src.match(/videos\/(\d+)\//)[1]))[2].includes(ci));
  const newSrc = fresh.src;
  await w.ok(fresh);
  await w.advance(1100); // 暗転してから切替
  assert.equal(w.playing()[0], fresh, '新しい1本へ切り替わる');
  assert.equal(fresh.getAttribute('src'), newSrc, '古い聞き耳に解放されていない');
  await w.advance(2400);
  assert.equal(cur.getAttribute('src'), null);
});

test('プレイヤー: 読み込み中に写真→映像と戻しても、新しい読み込みが生きる', async () => {
  const w = makeWorld();
  await w.advance(0);
  const first = w.loading()[0];
  w.api.set({ mode: 'photo' });
  w.api.set({ mode: 'video' });
  await w.advance(0);
  const again = w.loading()[0];
  assert.equal(again, first, '同じ枠');
  const src = again.src;
  await w.ok(again);
  assert.equal(w.api.status().kind, 'video');
  assert.equal(again.getAttribute('src'), src);
  assert.ok(again.classList.contains('on'));
});

// ---------------- 配線 ----------------
test('index.html: bg-videos.js → bg-player.js → app.js の順で読む・no-referrer', () => {
  const html = read(STATIC + 'index.html');
  const iv = html.indexOf('bg-videos.js'), ip = html.indexOf('bg-player.js');
  const ia = SITE ? html.indexOf('/app.js"') : html.indexOf('boot-web.js');
  assert.ok(iv > 0 && iv < ip && ip < ia, `順序 ${iv} ${ip} ${ia}`);
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  // www（アプリ同梱）にも同期されている
  const www = read('../www/index.html');
  assert.ok(www.indexOf('./bg-videos.js') > 0 && www.indexOf('./bg-videos.js') < www.indexOf('./bg-player.js') && www.indexOf('./bg-player.js') < www.indexOf('boot-web.js'));
  assert.ok(has('../www/bg-player.js') && has('../www/bg-videos.js'));
  assert.equal(read('../www/bg-player.js'), PLAYER);
});

test('CSP: media-src に assets.mixkit.co（アプリ・サイト両方）', () => {
  const conf = JSON.parse(read('../src-tauri/tauri.conf.json'));
  const csp = conf.app.security.csp;
  assert.match(csp, /media-src 'self' https:\/\/assets\.mixkit\.co;/); // v38: Commons長尺は使わない
  assert.match(csp, /script-src 'self';/, 'script-src は広げない');
  if (has('../../site/server.py')) assert.match(read('../../site/server.py'), /media-src 'self' https:\/\/assets\.mixkit\.co/);
});

test('app.js: 設定に「背景」カード（mh_bg_*・出典・注記）、旧ローテーションは bg-player.js へ移設', () => {
  const app = read(SITE ? '../../site/static/app.js' : '../www/app.js');
  assert.match(app, /\["s-bg", "背景"\]/);
  assert.match(app, /bgCardHtml\(\)/);
  assert.match(app, /wireBgCard\(view\)/);
  // v40: 「60fps以上で補間表示」と言い切らず、真の60fpsではないこと・実測値を出すことを明記
  assert.match(app, /映像はMixkit（自然の景色だけ）から取得します。素材の多くは24〜30fpsです。/);
  assert.match(app, /新しい絵そのものは増えないため真の60fps映像ではありません（表示fpsと素材fpsは実測値を表示）。/);
  assert.match(app, /1つの映像は数分続き、切り替えは暗転します。連絡の内容など個人情報は送信しません。/);
  assert.doesNotMatch(app, /60fps以上で補間表示します|・60fps補間/);
  assert.match(app, /4K（2160・非常に重い）/);
  assert.match(app, /映像: ' \+ h\(st\.current\.source \|\| \"Mixkit\"\)/);
  assert.match(app, /次の映像へ/);
  assert.ok(!app.includes('nature-slide'), '写真スライドは bg-player.js だけが作る');
  assert.ok(PLAYER.includes('nature-slide'));
  for (const k of Object.values(C.KEYS)) assert.ok(PLAYER.includes(`"${k}"`));
  assert.ok(!/blur\(/.test(PLAYER), 'ぼかしは入れない');
});

test('版: v35 以降の一式（版の一致は最新の fix で確認）', () => {
  assert.ok(Number(APP_VERSION) >= 35);
  assert.equal(JSON.parse(read('../src-tauri/tauri.conf.json')).version, APP_VERSION + '.0.0');
  for (const p of ['../../version.txt', '../../publish/version.txt', '../../publish/school-slack-hubot/version.txt']) {
    if (has(p)) assert.equal(read(p).trim(), APP_VERSION, p);
  }
  assert.match(JSON.parse(read('../package.json')).scripts.test, /tests\/fix-v35\.test\.mjs/);
});

test('文書: PRIVACY・SETUP-GUIDE に背景映像（任意・個人情報なし）', { skip: !has('../../PRIVACY.md') && '文書なし' }, () => {
  assert.match(read('../../PRIVACY.md'), /assets\.mixkit\.co[\s\S]*個人情報は送信しません/);
  assert.match(read('../../SETUP-GUIDE.md'), /背景映像[\s\S]*個人情報は送信しません/);
});

// ---------------------------------------------------------------------------
// v35 追加: 同じ連絡が何回も来る問題（100%同じものだけ統合／似た連絡は見分けて残す／残り日数表示）
// ---------------------------------------------------------------------------
import { SecureStore, exportKeyRaw, importKeyRaw } from '../src/secure-store.js';
import { createCollector } from '../src/collectors.js';
import { runCollection, judgeAll } from '../src/pipeline.js';
import { defaultProfiles } from '../src/core/filters.js';
import { dedupExact, canonicalId, relate, daysLeft, remainLabel, diffSnippet } from '../src/core/hub.js';
import { brief } from '../src/core/summary.js';

async function dstore() {
  const map = new Map(); let savedKey = null;
  const store = new SecureStore(
    { get: async k => map.get(k) ?? null, set: async (k, v) => map.set(k, v),
      delete: async k => map.delete(k), keys: async () => [...map.keys()] },
    { load: async () => savedKey ? importKeyRaw(savedKey) : null,
      save: async k => { savedKey = await exportKeyRaw(k); }, destroy: async () => { savedKey = null; } });
  await store.init();
  return store;
}
const D_NOW = '2026-12-10T10:00:00+09:00';
const D_TS = Math.floor(Date.parse(D_NOW) / 1000);
const PROFILE = defaultProfiles()[0];
const judge = (raw) => judgeAll(raw, PROFILE, { now: Date.parse(D_NOW) });
const slackMsg = (id, text, ts, kw = {}) => ({ id, channel: 'info_学園からのお知らせ', sender: 'staff_info', text, ts, created_at: new Date(ts * 1000).toISOString(), score: 90, ...kw });
const REMIND = (n) => `【リマインド】進路希望調査の提出期限は12月20日です。あと${n}日です。まだの人は必ず提出してください。`;

test('重複: 同じIDを何度収集しても増えず、再通知もしない', async () => {
  const store = await dstore();
  const col = createCollector('slack', async () => [slackMsg('C1-1', REMIND(10), D_TS)]);
  const r1 = await runCollection([col], store, { nowIso: D_NOW });
  const r2 = await runCollection([col], store, { nowIso: D_NOW });
  const r3 = await runCollection([col], store, { nowIso: D_NOW });
  assert.equal(r1.items.length, 1);
  assert.equal(r3.items.length, 1);
  assert.equal((await store.get('items')).length, 1);
  assert.equal(r1.notifications.length, 1);
  assert.equal(r2.notifications.length + r3.notifications.length, 0);
});

test('重複: 件名・本文・送信者が完全一致（複数チャンネルへの同報・時刻違い含む）は1件に統合し、理由と元IDを残す', () => {
  const a = { id: 'slack:C1-1', source: 'slack', channel: 'a', sender: 'staff', title: '', body: '明日の集会は体育館で9時から行います。持ち物は上履きと筆記用具です。', ts: D_TS, created_at: D_NOW };
  const b = { ...a, id: 'slack:C2-1', channel: 'b', body: '明日の集会は体育館で9時から行います。持ち物は上履きと筆記用具です。 ' }; // 空白違いは正規化で同じ
  const c = { ...a, id: 'slack:C3-1', channel: 'c', ts: D_TS + 3600 }; // チャンネル・時刻が違っても100%同じ内容 → 統合する
  const d = { ...a, id: 'slack:C4-1', sender: 'other' }; // 送信者が違う → 統合しない
  const out = dedupExact([a, b, c, d]);
  assert.equal(out.length, 2);
  const keep = out.find(x => x.id === 'slack:C1-1');
  assert.deepEqual(keep.dup_ids, ['slack:C2-1', 'slack:C3-1']);
  const j = judge([a, b, c, d].map(x => ({ ...x, read: false })));
  const e = j.find(x => (x.member_ids || []).includes('slack:C2-1'));
  assert.ok(e && e.member_ids.includes('slack:C1-1'), '統合先の member_ids に両方');
  assert.equal(e.dup_count, 2);
  assert.match(e.dedup_reason, /完全に同じ/);
  // 統合の片方を読めば既読（同じ連絡）
  assert.equal(dedupExact([{ ...a, read: true }, { ...b, read: false }])[0].read, true);
});

test('重複: N Lobby の URL とお知らせ番号の2通りのIDは同じIDとして統合（件名が違えば別）', () => {
  const u = { id: 'nlobby:https://nlobby.nnn.ed.jp/news/12', source: 'nlobby', title: '冬期スクーリングのお知らせ', body: '', ts: 0 };
  const n = { id: 'nlobby:nlobby-12', source: 'nlobby', title: '冬期スクーリングのお知らせ', body: '詳細はこちら', ts: D_TS };
  assert.equal(canonicalId(u), canonicalId(n));
  const out = dedupExact([u, n]);
  assert.equal(out.length, 1);
  assert.equal(out[0].body, '詳細はこちら');
  assert.equal(out[0].dedup_by, 'id');
  assert.equal(dedupExact([u, { ...n, title: '別のお知らせ' }]).length, 2);
  // 誤統合しない: クエリだけ違うURL／日時不明で件名だけ同じ別URL
  const q12 = { id: 'nlobby:https://nlobby.nnn.ed.jp/news?id=12', source: 'nlobby', title: '今週のお知らせ', body: '', ts: 0 };
  assert.equal(dedupExact([q12, { ...q12, id: 'nlobby:https://nlobby.nnn.ed.jp/news?id=13' }]).length, 2);
  assert.equal(dedupExact([{ ...q12, id: 'nlobby:https://nlobby.nnn.ed.jp/news/1' }, { ...q12, id: 'nlobby:https://nlobby.nnn.ed.jp/week/2' }]).length, 2);
});

test('重複: N Lobby 収集窓がリンクと埋め込みデータの両方で拾った同じお知らせは1件（本文・日時は引き継ぐ）', async () => {
  const code = read('../src-tauri/src/collect.js').replace('__MH_SOURCE__', 'nlobby');
  const module = { exports: {} };
  vm.runInNewContext(code, { module, setTimeout, clearTimeout, Promise, JSON, Object, String, Number, Array, Math, Error, Date, URL });
  const nd = JSON.stringify({ props: { pageProps: { news: [{ id: 12, title: '冬期スクーリングのお知らせ', body: '持ち物の案内', publishedAt: '2026-12-09' }] } } });
  const doc = {
    querySelectorAll: () => [{ href: 'https://nlobby.nnn.ed.jp/news/12#top', textContent: ' 冬期スクーリングのお知らせ ', getAttribute: () => '/news/12#top' }],
    getElementById: (id) => (id === '__NEXT_DATA__' ? { textContent: nd } : null),
  };
  const sent = [];
  await module.exports.run({ location: { href: 'https://nlobby.nnn.ed.jp/', hostname: 'nlobby.nnn.ed.jp', pathname: '/' }, document: doc },
    (p) => sent.push(p), () => {}, { loginWaitMs: 0, redirectWaitMs: 0, retryMs: 0, waitMs: 0 });
  const items = plain(sent[0].items);
  assert.equal(items.length, 1, JSON.stringify(items));
  assert.equal(items[0].id, 'https://nlobby.nnn.ed.jp/news/12'); // アンカー違いでIDを変えない
  assert.equal(items[0].body, '持ち物の案内');
  assert.equal(items[0].created_at, '2026-12-09');
});

test('似た連絡: 残り日数だけ違う再通知は消さずに代表1件＋似た連絡にまとめ、違う部分を見せる', () => {
  const raw = [REMIND(10), REMIND(5), REMIND(1)].map((t, k) => ({ id: 'slack:C1-' + k, source: 'slack', channel: 'info', sender: 'staff', title: '', body: t, ts: D_TS - (3 - k) * 86400, created_at: new Date((D_TS - (3 - k) * 86400) * 1000).toISOString(), read: false }));
  const j = judge(raw);
  assert.equal(j.length, 1);
  assert.equal(j[0].id, 'slack:C1-2'); // 代表は一番新しいもの
  assert.equal(j[0].similar.length, 2);
  assert.deepEqual(new Set(j[0].member_ids), new Set(raw.map(r => r.id)));
  assert.ok(j[0].similar.every(s => s.due === '2026-12-20'));
  assert.match(j[0].similar[0].diff, /5/);
  assert.match(j[0].group_reason, /似た連絡/);
});

test('似た連絡: 締切が変わった再送は別表示にして「更新（旧→新）」を付ける／本文が違う連絡は束ねない', () => {
  const base = { source: 'slack', channel: 'info', sender: 'staff', title: '', read: false };
  const raw = [
    { ...base, id: 'slack:a', body: '進路希望調査の提出期限は12月20日です。必ず提出してください。', ts: D_TS - 86400 * 2 },
    { ...base, id: 'slack:b', body: '進路希望調査の提出期限は12月22日です。必ず提出してください。', ts: D_TS - 86400 },
    { ...base, id: 'slack:c', body: '修学旅行の申込期限は12月20日です。必ず提出してください。', ts: D_TS },
  ].map(x => ({ ...x, created_at: new Date(x.ts * 1000).toISOString() }));
  const j = judge(raw);
  assert.equal(j.length, 3);
  const newer = j.find(x => x.id === 'slack:b'), older = j.find(x => x.id === 'slack:a'), other = j.find(x => x.id === 'slack:c');
  assert.deepEqual(newer.update, { from: '2026-12-20', to: '2026-12-22' });
  assert.match(newer.group_reason, /締切が違うため別表示/);
  assert.equal(older.superseded_by, 'slack:b');
  assert.equal(other.update, undefined);
  assert.equal(other.similar, undefined);
  // 別のチャンネル・別の連絡網の同文は「再通知」としては束ねない（チャンネル単位）
  assert.equal(relate([{ id: 'x', source: 'slack', channel: 'a', title: '', body: REMIND(3), ts: 1 }, { id: 'y', source: 'slack', channel: 'b', title: '', body: REMIND(2), ts: 2 }]).length, 2);
});

test('似た連絡: 既読の連絡の同じ締切の再通知は新着バッジ・通知を増やさない／締切が変わった再送は未読で通知', async () => {
  const store = await dstore();
  await runCollection([createCollector('slack', async () => [slackMsg('C1-1', REMIND(10), D_TS - 86400 * 5)])], store, { nowIso: D_NOW });
  // 画面で既読にする
  await store.set('items', (await store.get('items')).map(it => ({ ...it, read: true })));
  const r = await runCollection([createCollector('slack', async () => [
    slackMsg('C1-1', REMIND(10), D_TS - 86400 * 5), slackMsg('C1-2', REMIND(3), D_TS)])], store, { nowIso: D_NOW });
  assert.equal(r.notifications.length, 0);
  assert.equal(r.items.filter(x => !x.read).length, 0, '未読が増えない');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].similar.length, 1);
  const changed = '【リマインド】進路希望調査の提出期限は12月23日です。あと3日です。まだの人は必ず提出してください。';
  const r2 = await runCollection([createCollector('slack', async () => [
    slackMsg('C1-1', REMIND(10), D_TS - 86400 * 5), slackMsg('C1-2', REMIND(3), D_TS), slackMsg('C1-3', changed, D_TS + 60)])], store, { nowIso: D_NOW });
  const upd = r2.items.find(x => x.id === 'slack:C1-3');
  assert.equal(upd.read, false);
  assert.deepEqual(upd.update, { from: '2026-12-20', to: '2026-12-23' });
  assert.equal(r2.notifications.length, 1);
  assert.equal(r2.notifications[0].id, 'slack:C1-3');
});

test('ログイン切れ項目は周期ごとに時刻が新しくならない（毎回「新着」に見えない）', async () => {
  const store = await dstore();
  const col = createCollector('gmail', async () => ({ loginRequired: true }));
  await runCollection([col], store, { nowIso: '2026-12-10T10:00:00+09:00' });
  const r = await runCollection([col], store, { nowIso: '2026-12-10T10:15:00+09:00' });
  assert.equal(r.items[0].created_at, '2026-12-10T10:00:00+09:00');
  assert.equal(r.notifications.length, 0);
});

test('残り日数: 今日・明日・過ぎの境界（あと◯日／今日／◯日過ぎ）', () => {
  const now = new Date(2026, 11, 10, 12, 0).getTime();
  assert.equal(daysLeft('2026-12-10', now), 0);
  assert.equal(daysLeft('2026-12-11', now), 1);
  assert.equal(daysLeft('2026-12-09', now), -1);
  assert.equal(daysLeft('2027-01-01', now), 22); // 年またぎ
  assert.equal(daysLeft('x', now), null);
  assert.deepEqual([0, 1, 2, -1, -5].map(remainLabel), ['今日', 'あと1日', 'あと2日', '1日過ぎ', '5日過ぎ']);
  // 深夜0時直前・直後でもずれない
  assert.equal(daysLeft('2026-12-11', new Date(2026, 11, 10, 23, 59).getTime()), 1);
  assert.equal(daysLeft('2026-12-11', new Date(2026, 11, 11, 0, 1).getTime()), 0);
  const it = (body) => ({ title: '', body, created_at: '2026-12-08T09:00:00+09:00' });
  assert.equal(brief(it('提出期限は12月10日です'), { now }).when, '締切 今日');
  assert.equal(brief(it('提出期限は12月11日です'), { now }).when, '締切 あと1日');
  assert.equal(brief(it('提出期限は12月9日です'), { now }).when, '締切 1日過ぎ');
  assert.equal(brief(it('提出期限は12月10日 9:00です'), { now }).when, '締切 今日（時刻を過ぎました）');
  assert.equal(brief(it('提出期限は12月11日です'), { now }).exact, '締切 12/11'); // 正確な日付は詳細用に残す
});

test('UI: 締切は残り日数を主表示、似た連絡・更新・判定理由を表示、既読の再通知では新着トーストを出さない', () => {
  const a = read(STATIC + 'app.js');
  assert.match(a, /"日過ぎ"/);
  assert.doesNotMatch(a, /日超過/);
  assert.match(a, /似た連絡 ' \+ it\.similar\.length/);
  assert.match(a, /更新 締切 /);
  assert.match(a, /<dt>似た連絡<\/dt>/);
  assert.match(a, /<dt>判定理由<\/dt>/);
  assert.match(a, /i\.created_at > knownLatest && !i\.read/);
  // 一覧の締切チップで日付を繰り返さない（旧: "締切 12/20・あと3日"）
  assert.doesNotMatch(a, /"締切 " \+ h\(it\.deadline\.due\.slice\(5\)/);
  if (SITE) assert.equal(read('../www/app.js'), read('../www/app.js')); // 同期は sync-www で確認
});

test('差分の抜き出し', () => {
  assert.equal(diffSnippet('提出は。あと10日です。必ず', '提出は。あと5日です。必ず'), '…。あと5日で…');
  assert.equal(diffSnippet('提出は。あと1日です。必ず', '提出は。あと10日です。必ず'), '…。あと10日で…'); // 数字を途中で切らない
  assert.equal(diffSnippet('提出は。あと10日です。必ず', '提出は。あと1日です。必ず'), '…。あと1日で…');
  assert.equal(diffSnippet('同じ', '同じ'), '');
});

test('文書: 起動ファイルは「ターミナル／コマンドプロンプトを開いてドラッグ&ドロップ→Enter」が主手順', () => {
  const docs = ['../../SETUP-GUIDE.md', '../../BUILD-PC.md', '../../publish/SETUP-GUIDE.md', '../../publish/BUILD-PC.md'].filter(has);
  for (const p of docs) {
    const s = read(p);
    assert.match(s, /ターミナルを開く/, p);
    assert.match(s, /コマンドプロンプトを開く/, p);
    assert.match(s, /ドラッグ&ドロップ/, p);
    assert.match(s, /`bash `/, p);
    assert.match(s, /`call `/, p);
    assert.doesNotMatch(s, /一度ダブルクリックすると/, p);
  }
});
