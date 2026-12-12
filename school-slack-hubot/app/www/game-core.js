/* ミニゲーム「マグネットキャッチ」（v36 ベータ）の決定論コア。画面・通信は持たない純粋関数だけ。
   - 盤面（出現アイテムの時刻・位置・速さ・種類）は週シードの PRNG だけで決まる。全員同じ週は同じ盤面。
   - 進行は 60 tick/秒の固定ステップ・整数演算のみ。Math.random / Date.now は使わない（時刻は呼び出し側が渡す）。
   - 入力ログ（tick ごとの方向キー／狙い位置）からスコアを完全に再現できる。
   - リプレイ証明 = シード＋入力ログ＋スコア＋ハッシュチェーン。検証は再シミュレーションで一致を確かめる。
   - 注意: ハッシュチェーンは「改竄の検出」用で、誰でも再計算できる（署名ではない）。端末だけでは
     自動操作（マクロ・ボット）を完全には防げない。人間らしくない入力は「要審査」の印を付けるだけ。
   ブラウザでは window.MHGameCore、Node（テスト）では module.exports、Cloudflare Workers では globalThis.MHGameCore。 */
(function (root) {
  "use strict";
  const GAME = "magnet", VERSION = 1;
  const TPS = 60, DURATION_TICKS = 60 * TPS, LIVES = 3, RANKED_PER_WEEK = 3;
  const W = 100000, H = 140000; /* 盤面（1/100 単位の整数）。表示は 1000×1400 */
  const MY = 128000, HALF = 8000, KEY_SPEED = 1800, AIM_SPEED = 3000;
  const PULL_RANGE_Y = 45000, PULL_RANGE_X = 26000, PULL = 18, VX_CAP = 500;
  const KIND = { coin: { r: 2800, pts: 10 }, gem: { r: 2600, pts: 50 }, bomb: { r: 3400, pts: 0 } };
  const JST_MS = 9 * 3600000;
  const MAX_CODE_LEN = 400000;

  /* ---------- 乱数（シードのみ） ---------- */
  const hash32 = (str) => {
    let h = 0x811c9dc5;
    const s = String(str);
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h >>> 0;
  };
  const prng = (seed) => {
    let a = hash32(seed) || 1;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const ri = (rand, n) => Math.floor(rand() * n); /* 0..n-1 の整数 */

  /* ---------- 週（日本時間の ISO 週。全員同じ区切り） ---------- */
  const pad2 = (n) => (n < 10 ? "0" : "") + n;
  const weekOf = (ms) => {
    const t = Number(ms);
    if (!Number.isFinite(t)) throw new Error("bad time");
    const j = new Date(t + JST_MS);
    const d = new Date(Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate()));
    const dow = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dow);
    const y0 = Date.UTC(d.getUTCFullYear(), 0, 1);
    const wk = Math.ceil(((d.getTime() - y0) / 86400000 + 1) / 7);
    return d.getUTCFullYear() + "-W" + pad2(wk);
  };
  const WEEK_RE = /^(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/;
  const isWeek = (w) => typeof w === "string" && WEEK_RE.test(w);
  const weeklySeed = (week) => { if (!isWeek(week)) throw new Error("bad week"); return "mh-magnet|" + week + "|v" + VERSION; };
  const PRACTICE_RE = /^practice-[0-9a-f]{8,32}$/;

  /* ---------- 盤面（出現表）: シードだけで決まる ---------- */
  const spawnCache = new Map();
  const spawns = (seed) => {
    const key = String(seed);
    if (spawnCache.has(key)) return spawnCache.get(key);
    const rand = prng("spawn|" + key);
    const out = [];
    let t = 30;
    while (t < DURATION_TICKS - 60) {
      const p = t / DURATION_TICKS; /* 0→1 で難しくなる */
      const roll = rand();
      const bombP = 0.22 + 0.13 * p;
      const kind = roll < bombP ? "bomb" : roll < bombP + 0.08 ? "gem" : "coin";
      const x = 6000 + ri(rand, 88001);
      let vy = 600 + Math.floor(500 * p) + ri(rand, 301);
      if (kind === "gem") vy = Math.floor(vy * 13 / 10);
      const vx = rand() < 0.3 ? (rand() < 0.5 ? -1 : 1) * (100 + ri(rand, 151)) : 0;
      out.push({ t, kind, x, vx, vy });
      t += 14 + Math.floor(26 * (1 - p)) + ri(rand, 9);
    }
    if (spawnCache.size > 16) spawnCache.clear();
    spawnCache.set(key, out);
    return out;
  };
  /* 理論上の最高点（全部取って倍率も最大に配る上限）。満点に近すぎる記録の目安 */
  const multOf = (combo) => Math.min(5, 1 + Math.floor(combo / 10));
  const maxScore = (seed) => {
    const bases = spawns(seed).filter((s) => s.kind !== "bomb").map((s) => KIND[s.kind].pts).sort((a, b) => a - b);
    return bases.reduce((sum, b, i) => sum + b * multOf(i), 0);
  };

  /* ---------- シミュレーション ---------- */
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const createGame = (seed) => {
    const table = spawns(seed);
    const g = {
      seed: String(seed), tick: 0, score: 0, lives: LIVES, combo: 0, best: 0, caught: 0, missed: 0, bombs: 0,
      mx: W / 2, dir: 0, aim: -1, items: [], next: 0, over: false, log: [],
    };
    /* 入力（方向 d: -1/0/1、狙い t: 0..1000 または -1=離した）。記録してから反映する（再生も同じ経路） */
    g.apply = (code, val) => {
      if (code === "d") g.dir = val;
      else if (code === "t") g.aim = val < 0 ? -1 : val * 100;
    };
    g.input = (code, raw) => {
      if (g.over) return false;
      let val;
      if (code === "d") { val = Number(raw); if (val !== -1 && val !== 0 && val !== 1) return false; if (val === g.dir) return false; }
      else if (code === "t") {
        val = Number(raw);
        if (!Number.isFinite(val)) return false;
        val = val < 0 ? -1 : clamp(Math.round(val / 5) * 5, 0, 1000);
        if ((val < 0 ? -1 : val * 100) === g.aim) return false;
      } else return false;
      const last = g.log[g.log.length - 1];
      if (last && last[0] === g.tick && last[1] === code) last[2] = val; else g.log.push([g.tick, code, val]);
      g.apply(code, val);
      return true;
    };
    g.step = () => {
      if (g.over) return false;
      /* 1) 磁石の移動（キー優先、無ければ狙い位置へ最大 AIM_SPEED） */
      if (g.dir) g.mx = clamp(g.mx + g.dir * KEY_SPEED, HALF, W - HALF);
      else if (g.aim >= 0) { const d = clamp(g.aim, HALF, W - HALF) - g.mx; g.mx += clamp(d, -AIM_SPEED, AIM_SPEED); }
      /* 2) 出現 */
      while (g.next < table.length && table[g.next].t === g.tick) {
        const s = table[g.next++];
        g.items.push({ kind: s.kind, x: s.x, y: -KIND[s.kind].r, vx: s.vx, vy: s.vy, r: KIND[s.kind].r });
      }
      /* 3) 落下・引き寄せ・取得 */
      const keep = [];
      for (const it of g.items) {
        if (it.kind !== "bomb") {
          const dy = MY - it.y, dx = g.mx - it.x;
          if (dy > 0 && dy < PULL_RANGE_Y && dx > -PULL_RANGE_X && dx < PULL_RANGE_X && dx !== 0) it.vx = clamp(it.vx + (dx > 0 ? PULL : -PULL), -VX_CAP, VX_CAP);
        }
        it.x += it.vx; it.y += it.vy;
        if (it.x < it.r) { it.x = it.r; it.vx = -it.vx; } else if (it.x > W - it.r) { it.x = W - it.r; it.vx = -it.vx; }
        const reach = HALF + ((it.r * 3) >> 2);
        if (it.y + it.r >= MY - 2000 && it.y - it.r <= MY + 1500 && Math.abs(it.x - g.mx) <= reach) {
          if (it.kind === "bomb") { g.lives--; g.bombs++; g.combo = 0; }
          else { g.score += KIND[it.kind].pts * multOf(g.combo); g.combo++; g.caught++; if (g.combo > g.best) g.best = g.combo; }
          continue;
        }
        if (it.y - it.r > H) { if (it.kind !== "bomb") { g.combo = 0; g.missed++; } continue; }
        keep.push(it);
      }
      g.items = keep;
      g.tick++;
      if (g.lives <= 0 || g.tick >= DURATION_TICKS) g.over = true;
      return !g.over;
    };
    g.mult = () => multOf(g.combo);
    return g;
  };
  /* 入力ログを再生して最終状態を返す（ログが終了後の tick を含む・順不同・不正値なら error） */
  const replay = (seed, events) => {
    const g = createGame(seed);
    let i = 0;
    const ev = Array.isArray(events) ? events : [];
    for (let k = 0; k < ev.length; k++) {
      const e = ev[k];
      if (!Array.isArray(e) || !Number.isInteger(e[0]) || e[0] < 0) return { error: "bad-event" };
      if (k && e[0] < ev[k - 1][0]) return { error: "unordered" };
      if (e[1] === "d" ? ![-1, 0, 1].includes(e[2]) : e[1] === "t" ? !(e[2] === -1 || (Number.isInteger(e[2]) && e[2] >= 0 && e[2] <= 1000 && e[2] % 5 === 0)) : true) return { error: "bad-event" };
    }
    while (!g.over) {
      while (i < ev.length && ev[i][0] === g.tick) { g.apply(ev[i][1], ev[i][2]); i++; }
      g.step();
    }
    if (i < ev.length) return { error: "events-after-end" };
    return { score: g.score, ticks: g.tick, caught: g.caught, missed: g.missed, bombs: g.bombs, best: g.best, lives: g.lives };
  };

  /* ---------- 入力ログの短い文字列化（tick 差分 base36 + 記号） ---------- */
  const D_CODE = { "-1": "L", "0": "N", "1": "R" };
  const encodeInputs = (events) => {
    let prev = 0;
    return events.map(([t, c, v]) => {
      const dt = (t - prev).toString(36); prev = t;
      if (c === "d") return dt + D_CODE[String(v)];
      return v < 0 ? dt + "U" : dt + "T" + v.toString(36);
    }).join(".");
  };
  const decodeInputs = (s) => {
    if (s === "") return [];
    if (typeof s !== "string" || s.length > MAX_CODE_LEN) return null;
    const out = [];
    let t = 0;
    for (const tok of s.split(".")) {
      const m = /^([0-9a-z]{1,4})([LNRTU])([0-9a-z]{0,3})$/.exec(tok);
      if (!m) return null;
      t += parseInt(m[1], 36);
      const c = m[2];
      if (c === "T") { if (!m[3]) return null; out.push([t, "t", parseInt(m[3], 36)]); }
      else if (m[3]) return null;
      else if (c === "U") out.push([t, "t", -1]);
      else out.push([t, "d", c === "L" ? -1 : c === "N" ? 0 : 1]);
    }
    return out;
  };

  /* ---------- SHA-256（同期・依存なし。ブラウザ／Node／Workers で同じ結果） ---------- */
  const K256 = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
  const utf8 = (str) => {
    const s = String(str), out = [];
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) { const d = s.charCodeAt(i + 1); if (d >= 0xdc00 && d < 0xe000) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; } }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  };
  const sha256hex = (str) => {
    const bytes = utf8(str), len = bytes.length;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    const bits = len * 8;
    for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? Math.floor(bits / 2 ** (8 * i)) & 255 : (bits >>> (8 * i)) & 255);
    const Hs = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const w = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let off = 0; off < bytes.length; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = (bytes[off + 4 * i] << 24) | (bytes[off + 4 * i + 1] << 16) | (bytes[off + 4 * i + 2] << 8) | bytes[off + 4 * i + 3];
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = Hs;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25), ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K256[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22), mj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + mj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      Hs[0] += a; Hs[1] += b; Hs[2] += c; Hs[3] += d; Hs[4] += e; Hs[5] += f; Hs[6] += g; Hs[7] += h;
    }
    return Array.from(Hs, (x) => x.toString(16).padStart(8, "0")).join("");
  };

  /* ---------- リプレイ証明 ---------- */
  const chainHash = (p, events) => {
    let h = sha256hex(["MHG1", p.game, p.v, p.mode, p.week, p.seed, p.attempt, p.device].join("|"));
    for (const [t, c, v] of events) h = sha256hex(h + "|" + t + c + v);
    return sha256hex(h + "|end|" + p.ticks + "|" + p.score);
  };
  const cleanName = (s) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 16) || "匿名";
  const DEVICE_RE = /^[0-9a-f]{16,32}$/;
  /* 終わったゲームから証明を作る。meta: { mode, week, attempt, name, device, realMs, at } */
  const makeProof = (g, meta) => {
    const m = meta || {};
    const p = {
      v: VERSION, game: GAME, mode: m.mode === "ranked" ? "ranked" : "practice", week: String(m.week || ""), seed: g.seed,
      attempt: m.mode === "ranked" ? Number(m.attempt) || 0 : 0, name: cleanName(m.name), device: String(m.device || ""),
      ticks: g.tick, score: g.score, inputs: encodeInputs(g.log),
      realMs: Number.isFinite(Number(m.realMs)) ? Math.round(Number(m.realMs)) : null, at: Number.isFinite(Number(m.at)) ? Math.round(Number(m.at)) : null,
    };
    p.hash = chainHash(p, g.log);
    return p;
  };

  /* 人間らしくない入力の印（拒否ではなく要審査） */
  const analyze = (events, ticks, realMs, score, seed) => {
    const flags = [];
    const ds = events.filter((e) => e[1] === "d");
    let j = 0;
    for (let i = 0; i < ds.length; i++) { while (ds[i][0] - ds[j][0] >= TPS) j++; if (i - j + 1 > 24) { flags.push("fast-keys"); break; } }
    if (ds.length >= 31) {
      const gaps = []; for (let i = 1; i < ds.length; i++) gaps.push(ds[i][0] - ds[i - 1][0]);
      const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      const sd = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) * (b - mean), 0) / gaps.length);
      if (mean > 0 && sd < 0.75) flags.push("regular-interval");
    }
    const ts = events.filter((e) => e[1] === "t" && e[2] >= 0);
    let jumps = 0;
    for (let i = 1; i < ts.length; i++) if (ts[i][0] - ts[i - 1][0] <= 1 && Math.abs(ts[i][2] - ts[i - 1][2]) > 400) jumps++;
    if (jumps > 25) flags.push("teleport-aim");
    if (ts.length >= 31) {
      const gaps = []; for (let i = 1; i < ts.length; i++) gaps.push(ts[i][0] - ts[i - 1][0]);
      const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      const sd = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) * (b - mean), 0) / gaps.length);
      if (mean >= 2 && sd < 0.5) flags.push("regular-interval");
    }
    if (score > 0 && score >= Math.floor(maxScore(seed) * 0.9)) flags.push("near-perfect");
    if (realMs != null && ticks > 0) {
      const ideal = (ticks * 1000) / TPS;
      if (realMs > ideal * 1.6) flags.push("slow-motion");
      else if (realMs < ideal * 0.8) flags.push("too-fast");
    }
    return Array.from(new Set(flags));
  };
  const FLAG_LABELS = {
    "fast-keys": "キー入力が速すぎる（1秒に24回超）", "regular-interval": "入力の間隔が機械的に一定", "teleport-aim": "狙い位置の瞬間移動が多い",
    "near-perfect": "理論上の最高点に近すぎる", "slow-motion": "実時間が長すぎる（スロー再生の疑い）", "too-fast": "実時間が短すぎる（早送りの疑い）",
  };
  /* 証明の検証: 形式→シード→ハッシュチェーン→再シミュレーションで一致。opts.week を渡すとその週だけ受け付ける */
  const verifyProof = (proof, opts) => {
    const o = opts || {}, reasons = [];
    const p = proof && typeof proof === "object" ? proof : null;
    const bad = (r) => ({ ok: false, reasons: [r], flags: [], score: null });
    if (!p) return bad("not-object");
    if (p.v !== VERSION || p.game !== GAME) return bad("unknown-game");
    if (p.mode !== "ranked" && p.mode !== "practice") return bad("bad-mode");
    if (!Number.isInteger(p.ticks) || p.ticks < 1 || p.ticks > DURATION_TICKS) return bad("bad-ticks");
    if (!Number.isInteger(p.score) || p.score < 0) return bad("bad-score");
    if (typeof p.device !== "string" || !DEVICE_RE.test(p.device)) return bad("bad-device");
    if (typeof p.hash !== "string" || !/^[0-9a-f]{64}$/.test(p.hash)) return bad("bad-hash");
    if (p.mode === "ranked") {
      if (!isWeek(p.week)) return bad("bad-week");
      if (p.seed !== weeklySeed(p.week)) return bad("seed-mismatch");
      if (!Number.isInteger(p.attempt) || p.attempt < 1 || p.attempt > RANKED_PER_WEEK) return bad("bad-attempt");
      if (o.week && p.week !== o.week) return bad("other-week");
    } else if (typeof p.seed !== "string" || !PRACTICE_RE.test(p.seed)) return bad("bad-seed");
    const events = decodeInputs(p.inputs);
    if (!events) return bad("bad-inputs");
    if (chainHash(p, events) !== p.hash) return bad("hash-mismatch");
    const r = replay(p.seed, events);
    if (r.error) return bad(r.error);
    if (r.ticks !== p.ticks) reasons.push("ticks-mismatch");
    if (r.score !== p.score) reasons.push("score-mismatch");
    if (reasons.length) return { ok: false, reasons, flags: [], score: r.score };
    const flags = analyze(events, p.ticks, p.realMs == null ? null : Number(p.realMs), p.score, p.seed);
    return { ok: true, reasons: [], flags, review: flags.length > 0, score: r.score, result: r };
  };

  /* ---------- スコアコード（コピペで渡せる文字列） ---------- */
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const b64urlEncode = (bytes) => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 3) {
      const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
      s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : "") + (i + 2 < bytes.length ? B64[n & 63] : "");
    }
    return s;
  };
  const b64urlDecode = (s) => {
    const out = [];
    let buf = 0, bits = 0;
    for (const ch of s) {
      const v = B64.indexOf(ch);
      if (v < 0) return null;
      buf = (buf << 6) | v; bits += 6;
      if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 255); }
    }
    return out;
  };
  const utf8Decode = (bytes) => {
    let s = "";
    for (let i = 0; i < bytes.length;) {
      const b = bytes[i];
      let c, n;
      if (b < 0x80) { c = b; n = 1; } else if (b >= 0xf0) { c = ((b & 7) << 18) | ((bytes[i + 1] & 63) << 12) | ((bytes[i + 2] & 63) << 6) | (bytes[i + 3] & 63); n = 4; }
      else if (b >= 0xe0) { c = ((b & 15) << 12) | ((bytes[i + 1] & 63) << 6) | (bytes[i + 2] & 63); n = 3; } else { c = ((b & 31) << 6) | (bytes[i + 1] & 63); n = 2; }
      s += String.fromCodePoint(c); i += n;
    }
    return s;
  };
  const CODE_PREFIX = "MHG1.";
  const toCode = (proof) => CODE_PREFIX + b64urlEncode(utf8(JSON.stringify(proof)));
  const fromCode = (code) => {
    const s = String(code || "").replace(/\s+/g, "");
    if (!s.startsWith(CODE_PREFIX) || s.length > MAX_CODE_LEN) return null;
    const bytes = b64urlDecode(s.slice(CODE_PREFIX.length));
    if (!bytes) return null;
    try { const p = JSON.parse(utf8Decode(bytes)); return p && typeof p === "object" && !Array.isArray(p) ? p : null; } catch (e) { return null; }
  };

  /* ---------- 端末内の記録（storage は localStorage 互換。時刻は呼び出し側が渡す） ---------- */
  const SKEYS = { ranked: "mh_game_ranked", history: "mh_game_history", board: "mh_game_board", name: "mh_game_name", device: "mh_game_device", url: "mh_game_rank_url" };
  const readJson = (st, k, dflt) => { try { const v = JSON.parse(st.getItem(k) || "null"); return v == null ? dflt : v; } catch (e) { return dflt; } };
  const rankedUsed = (st, week) => { const r = readJson(st, SKEYS.ranked, {}); return r && r.week === week && Number.isInteger(r.used) ? r.used : 0; };
  const rankedLeft = (st, week) => Math.max(0, RANKED_PER_WEEK - rankedUsed(st, week));
  /* ランク戦の開始で1回消費（途中でやめても戻らない）。残りが無ければ 0 */
  const beginRanked = (st, week) => {
    const used = rankedUsed(st, week);
    if (used >= RANKED_PER_WEEK) return 0;
    st.setItem(SKEYS.ranked, JSON.stringify({ week, used: used + 1 }));
    return used + 1;
  };
  const sortBoard = (rows) => rows.slice().sort((a, b) => b.score - a.score || (a.at || 0) - (b.at || 0) || String(a.device).localeCompare(String(b.device)));
  /* 端末IDごとに週の最良1件だけ残す */
  const mergeBoard = (rows, entry) => {
    const list = Array.isArray(rows) ? rows.filter((r) => r && r.week === entry.week) : [];
    const i = list.findIndex((r) => r.device === entry.device);
    if (i < 0) list.push(entry);
    else if (entry.score > list[i].score) list[i] = entry;
    else return { rows: sortBoard(list), changed: false };
    return { rows: sortBoard(list), changed: true };
  };
  const entryOf = (proof, verdict, self) => ({ week: proof.week, device: proof.device, name: cleanName(proof.name), score: proof.score, at: proof.at, attempt: proof.attempt,
    flags: verdict.flags || [], self: !!self, code: toCode(proof) });

  const core = {
    GAME, VERSION, TPS, DURATION_TICKS, LIVES, RANKED_PER_WEEK, W, H, MY, HALF, KIND, SKEYS, FLAG_LABELS, CODE_PREFIX,
    hash32, prng, weekOf, isWeek, weeklySeed, spawns, maxScore, multOf, createGame, replay, encodeInputs, decodeInputs,
    sha256hex, chainHash, makeProof, analyze, verifyProof, toCode, fromCode, cleanName, readJson,
    rankedUsed, rankedLeft, beginRanked, mergeBoard, sortBoard, entryOf, PRACTICE_RE, DEVICE_RE,
  };
  if (typeof module === "object" && module && module.exports) module.exports = core;
  root.MHGameCore = core;
})(typeof window !== "undefined" ? window : globalThis);
