/* 背景（v35〜 ベータ）: 大自然の映像（Mixkit）／写真ローテーション／静止写真。
   - 映像は <video> 2枚のダブルバッファ。普段は1本だけ再生し、次の映像は切替の少し前から読み込む。
   - v36-bg: 1シーンは切り替え間隔（既定3分）いっぱい続く。短いクリップは終わりの2秒前に同じ映像の頭へ
     自己クロスフェードして継ぎ目なしでつなぐ（v.loop は使わない）。0.5〜0.7倍速＋ゆっくりしたズーム（CSS、
     transform のみ）。シーン切替は暗転（黒が約1秒で落ち、切替後約1.6秒で戻る）。先読みは切替の15秒前から、
     暗転は先読み完了後に始める。切替がクリップ終端の直後（20秒以内）に来る時は終端で切り替える。
   - 画質は自動（720上限）／4K（2160・手動のみ。Mixkit に4Kは無いので1080→720へ自動で下げ、表示で明示）／1080（手動のみ）／720／360。失敗時は画質を下げて再試行→次の映像→連続失敗で写真へ。
   - 非表示で一時停止、reduced-motion・省データ・低バッテリー・オフラインでは写真。
   - 設定は端末内 localStorage（mh_bg_*）。取得はクッキー不要の CDN からだけで、個人情報は送らない。
   純粋関数は MHBgCore として切り出す（Node のテストから vm で読み込む）。 */
(function (root) {
  "use strict";
  const KEYS = { mode: "mh_bg_mode", cat: "mh_bg_cat", quality: "mh_bg_quality", interval: "mh_bg_interval" };
  const MODES = ["video", "photo", "still"];
  const QUALITIES = ["auto", "2160", "1080", "720", "360"];
  const INTERVALS = [1, 3, 6, 10];
  const DEFAULTS = { mode: "video", cat: "all", quality: "auto", interval: 3 };
  const CAT_LABELS = {
    aurora: "オーロラ", canyon: "峡谷", cliff: "断崖", cloud: "雲", desert: "砂漠", fog: "霧", forest: "森",
    glacier: "氷河", island: "島", jungle: "ジャングル", landscape: "風景", meadow: "草原", mountain: "山",
    nature: "自然", ocean: "海（大洋）", rain: "雨", river: "川", sea: "海", sky: "空", snow: "雪",
    stars: "星空", underwater: "水中", valley: "谷", volcano: "火山", waterfall: "滝",
  };
  const FADE_MS = 2000, PRELOAD_LEAD_MS = 15000, LOAD_TIMEOUT_MS = 45000, MAX_FAILS = 3, RETRY_MS = 10 * 60000;
  const RATE_MIN = 0.5, RATE_MAX = 0.7, MIN_DWELL_MS = 4000;
  /* 暗転: 落とす時間・戻す時間（app.css の .bg-dim と揃える）。自己ループの読み込みは継ぎ目の8秒前から */
  const DIM_IN_MS = 1000, DIM_OUT_MS = 1600, LOOP_PREP_MS = 8000, LOOP_GUARD_MS = PRELOAD_LEAD_MS + 5000;
  const SOURCE_MAX_Q = 1080; /* Mixkit は 1080 まで（2160/1440 は 403） */
  /* 再生速度 0.5〜0.7（0.05刻み）。短いクリップを長く・落ち着いて見せる */
  const pickRate = (rand = Math.random) => {
    const steps = Math.round((RATE_MAX - RATE_MIN) / 0.05);
    const r = Number(rand());
    const k = Math.min(steps, Math.max(0, Math.floor((Number.isFinite(r) ? r : 0) * (steps + 1))));
    return Math.round((RATE_MIN + k * 0.05) * 100) / 100;
  };
  /* v36-bg: 次のシーン切替までの時間 = 切り替え間隔そのもの（クリップの長さでは切り替えない＝1シーン数分） */
  const switchDelay = (intervalMs) => {
    const iv = Number(intervalMs);
    return Number.isFinite(iv) && iv > 0 ? Math.max(MIN_DWELL_MS, Math.round(iv)) : DEFAULTS.interval * 60000;
  };
  /* 自己クロスフェード（同じ映像の頭へ戻る）を始めるまでの時間。長さ不明なら null（ended で頭出し） */
  const loopDelay = (durationSec, currentSec, rate) => {
    const d = Number(durationSec), c = Number(currentSec) || 0, r = Number(rate) || 1;
    if (!Number.isFinite(d) || d <= 0) return null;
    return Math.max(0, Math.round(((d - c) / r) * 1000 - FADE_MS));
  };
  /* クリップ終端での動き: 切替が先なら何もしない／終端の直後に切替が来るなら終端で切替／それ以外は自己ループ */
  const clipEndAction = (msToSwitch, msToLoop) => {
    if (msToLoop == null) return "none";
    if (msToSwitch <= msToLoop) return "none";
    if (msToSwitch - msToLoop <= LOOP_GUARD_MS) return "switch";
    return "loop";
  };
  /* 暗転の時間（reduced-motion は即時） */
  const dimPlan = (reducedMotion) => (reducedMotion ? { inMs: 0, outMs: 0 } : { inMs: DIM_IN_MS, outMs: DIM_OUT_MS });
  /* 実際に取りに行く画質（4K指定でもソース上限まで）。表示用に要求との差も返す */
  const sourceQuality = (want, maxQ = SOURCE_MAX_Q) => Math.min(Number(want) || 720, maxQ);
  const qualityNote = (want, got) => (Number(want) >= 2160 && Number(got) < 2160 ? "4Kなし→" + Number(got) + "p" : "");

  const videoUrl = (id, q) => {
    if (!Number.isInteger(id) || id <= 0) throw new Error("bad video id");
    if (![360, 720, 1080].includes(Number(q))) throw new Error("bad quality");
    return `https://assets.mixkit.co/videos/${id}/${id}-${Number(q)}.mp4`;
  };
  const pageUrl = (id, slug) => `https://mixkit.co/free-stock-video/${encodeURIComponent(String(slug))}-${Number(id)}/`;
  const titleFromSlug = (slug) => {
    const s = String(slug || "").replace(/-+/g, " ").trim();
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
  };
  /* 長尺カタログ（Wikimedia Commons・2分以上）。形式 [hash路, ファイル名, 画質ビット, 秒, [カテゴリ番号], ライセンス, 作者] */
  const LONG_KEYS = [480, 720, 1080, 2160];
  const longQualities = (mask) => LONG_KEYS.filter((q, i) => (Number(mask) >> i) & 1);
  const longPickQuality = (mask, want) => {
    const have = longQualities(mask); if (!have.length) return null;
    const w = Number(want) || 720;
    const over = have.filter((q) => q >= w); /* 720指定で480しか無いより1080を選ぶ（画質優先・ストリーミング） */
    return over.length ? Math.min(...over) : Math.max(...have);
  };
  const longUrl = (entry, q) => {
    const name = encodeURIComponent(String(entry[1]).replace(/ /g, "_")).replace(/%2F/g, "/");
    return `https://upload.wikimedia.org/wikipedia/commons/transcoded/${entry[0]}/${name}/${name}.${Number(q)}p.vp9.webm`;
  };
  const longPageUrl = (entry) => `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(String(entry[1]).replace(/ /g, "_"))}`;
  const longTitle = (entry) => String(entry[1] || "").replace(/\.[a-z0-9]+$/i, "").replace(/_+/g, " ").trim();
  /* 題名で自然映像らしいものだけに絞る（Commons検索には報道・人物・都市等が大量に混ざるため）。
     90秒〜15分・1080pトランスコード有りのみ */
  const LONG_GOOD = /timelapse|time-lapse|aerial|drone|waterfall|aurora|northern lights|milky way|stars|sunset|sunrise|ocean|waves|beach|forest|mountain|alps|glacier|desert|dunes|snow|rain|river|stream|lake|valley|canyon|volcano|lava|underwater|coral|reef|meadow|clouds|fog|mist|island|landscape|nature|scenery/i;
  const LONG_BAD = /news|noticia|testimony|hearing|hospital|amazon|petrobras|lava jato|nesdis|satellite|hubble|nasa|ww1|ww2|surfing|wingsuit|canyoning|jumping|festival|course|curso|agenda|saturn|eclipse|weather|storm|data|laser|360|portrait|city|link|road|street|people|interview|train|hotel|tour|removal|paragliding|vlog|animal|mine|b-roll|military|army|navy/i;
  const filterLong = (videos, cats, cat) => {
    const list = Array.isArray(videos) ? videos.filter((v) => Array.isArray(v) && typeof v[0] === "string" && typeof v[1] === "string" && (v[2] & 4) && v[3] >= 90 && v[3] <= 900 && LONG_GOOD.test(v[1]) && !LONG_BAD.test(v[1])) : [];
    if (!cat || cat === "all") return list;
    const ci = Array.isArray(cats) ? cats.indexOf(cat) : -1;
    if (ci < 0) return [];
    return list.filter((v) => Array.isArray(v[4]) && v[4].includes(ci));
  };
  /* 自動は 720 上限（実効幅 900 超→720、それ以外→360）。1080 は手動で選んだ時だけ */
  const pickQuality = (setting, cssWidth, dpr) => {
    if (setting === "2160" || setting === "1080" || setting === "720" || setting === "360") return Number(setting);
    const w = (Number(cssWidth) || 0) * (Number(dpr) || 1);
    return w > 900 ? 720 : 360;
  };
  const downgrade = (q) => (q >= 2160 ? 1080 : q >= 1080 ? 720 : q >= 720 ? 360 : null);
  const normalize = (raw) => {
    const r = raw || {};
    const iv = Number(r.interval);
    return {
      mode: MODES.includes(r.mode) ? r.mode : DEFAULTS.mode,
      cat: typeof r.cat === "string" && (r.cat === "all" || Object.prototype.hasOwnProperty.call(CAT_LABELS, r.cat)) ? r.cat : DEFAULTS.cat,
      quality: QUALITIES.includes(String(r.quality)) ? String(r.quality) : DEFAULTS.quality,
      interval: INTERVALS.includes(iv) ? iv : DEFAULTS.interval,
    };
  };
  const loadSettings = (storage) => {
    const g = (k) => { try { return storage ? storage.getItem(k) : null; } catch (e) { return null; } };
    return normalize({ mode: g(KEYS.mode), cat: g(KEYS.cat), quality: g(KEYS.quality), interval: g(KEYS.interval) });
  };
  const saveSettings = (storage, s) => {
    const n = normalize(s);
    for (const k of Object.keys(KEYS)) storage.setItem(KEYS[k], String(n[k]));
    return n;
  };
  /* 自然の景色だけに絞る（v38）: slugに人物・動物・建物・乗り物・抽象・文字等が入るものは除外。
     Commons長尺カタログは題名と中身が一致せず人物・報道・謎の文字が頻繁に混ざったため再生から外した。
     1シーンは自己クロスフェード＋低速再生で数分続く。 */
  const BG_BAD_SLUG = /(^|-)(person|people|man|woman|women|men|female|male|girl|boy|child|kid|baby|feet|foot|hand|hands|face|surfer|surfing|swimming|swimmer|skier|skiers|skiing|snowboard|hiking|climbing|walking|running|tourist|tourists|lovers|couple|workers|animal|animals|dog|cat|horse|horses|sheep|cow|cows|elephant|elephants|gorilla|monkey|monkeys|camel|camels|bird|birds|seagull|seabird|swan|swans|fish|shark|turtle|whale|dolphin|dolphins|boat|boats|ship|ships|sailboat|yacht|pier|bridge|building|buildings|house|houses|city|town|village|street|road|car|cars|train|plane|airplane|rocket|satellite|castle|cathedral|church|temple|lighthouse|harbor|port|tent|camp|camper|van|bike|raft|kayak|canoe|canoes|abstract|ink|fabric|silhouette|clock|window|roof|wall|garden|pool|tank|sign|text|logo|fireworks|christmas|halloween|tour|rafting|safari|farm|vineyard|containers|construction|cathedral|notre|dame|london|york|canada|canadian|skyline|countryside|grazing|goat|goats|deer|cabin|texture|concept|loop|spatial|superimposed|matter)(-|$)/;
  const isNatureSlug = (slug) => typeof slug === "string" && slug.length > 0 && !BG_BAD_SLUG.test(slug);
  /* カテゴリで絞った映像一覧（cats は MH_BG_CATS、videos は MH_BG_VIDEOS） */
  const filterVideos = (videos, cats, cat) => {
    const list = Array.isArray(videos) ? videos.filter((v) => Array.isArray(v) && Number.isInteger(v[0]) && isNatureSlug(v[1])) : [];
    if (!cat || cat === "all") return list;
    const ci = Array.isArray(cats) ? cats.indexOf(cat) : -1;
    if (ci < 0) return list;
    const out = list.filter((v) => Array.isArray(v[2]) && v[2].includes(ci));
    return out.length ? out : list;
  };
  /* シャッフルバッグ: 全部出し切るまで重複なし。補充の境目でも直前と同じものは避ける */
  const makeBag = (n, rand = Math.random) => {
    let bag = [], last = -1;
    const refill = () => {
      bag = Array.from({ length: n }, (_, i) => i);
      for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; }
      if (n > 1 && bag[bag.length - 1] === last) { const t = bag[0]; bag[0] = bag[bag.length - 1]; bag[bag.length - 1] = t; }
    };
    return {
      size: n,
      next() { if (n <= 0) return -1; if (!bag.length) refill(); last = bag.pop(); return last; },
      remaining() { return bag.length; },
    };
  };
  /* 映像を使ってよいか（使わない理由を返す。空文字なら使える） */
  const videoBlockReason = (env) => {
    const e = env || {};
    if (e.mode !== "video") return "mode";
    if (e.reducedMotion) return "reduced-motion";
    if (e.saveData) return "save-data";
    if (e.offline) return "offline";
    if (e.battery && e.battery.charging === false && Number(e.battery.level) < 0.2) return "battery";
    if (e.backoff) return "backoff";
    if (!e.catalogSize) return "no-catalog";
    return "";
  };

  const core = { KEYS, MODES, QUALITIES, INTERVALS, DEFAULTS, CAT_LABELS, FADE_MS, PRELOAD_LEAD_MS, MAX_FAILS, RETRY_MS,
    RATE_MIN, RATE_MAX, MIN_DWELL_MS, DIM_IN_MS, DIM_OUT_MS, LOOP_PREP_MS, LOOP_GUARD_MS, SOURCE_MAX_Q,
    pickRate, switchDelay, loopDelay, clipEndAction, dimPlan, sourceQuality, qualityNote, videoUrl, pageUrl, titleFromSlug, LONG_KEYS, longQualities, longPickQuality, longUrl, longPageUrl, longTitle, filterLong, pickQuality, downgrade, normalize, loadSettings, saveSettings, filterVideos, isNatureSlug, makeBag, videoBlockReason };
  if (typeof module === "object" && module && module.exports) module.exports = core;
  root.MHBgCore = core;

  /* ---------------- ここから画面（ブラウザのみ） ---------------- */
  if (typeof document === "undefined") return;
  const start = () => {
    const bg = document.querySelector(".forest-bg");
    if (!bg) return;
    const ls = (() => { try { return root.localStorage; } catch (e) { return null; } })();
    let settings = loadSettings(ls);
    const listeners = new Set();
    const state = { kind: "photo", reason: "", current: null };
    const emit = () => listeners.forEach((f) => { try { f(api.status()); } catch (e) { /* 表示側の失敗は無視 */ } });

    /* ---- 写真（従来の大自然ローテーション。映像のフォールバックも兼ねる） ---- */
    const PHOTO_MS = 360000;
    const scenes = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => `/nature-${n}.jpg`);
    const slides = [0, 1].map(() => {
      const d = document.createElement("div");
      d.className = "nature-slide";
      bg.insertBefore(d, bg.firstChild);
      return d;
    });
    let pIdx = Math.floor(Date.now() / PHOTO_MS) % scenes.length, pCur = 0, pTimer = 0, pRotate = false;
    const showPhoto = (slide, i) => {
      slide.style.backgroundImage = `url("${scenes[i]}")`;
      slide.classList.toggle("alt", i % 2 === 1);
      slide.classList.add("on");
    };
    showPhoto(slides[0], pIdx);
    const readyImg = (i) => { const im = new Image(); im.src = scenes[i]; return (im.decode ? im.decode() : Promise.resolve()).catch(() => {}); };
    const photoStep = () => {
      pTimer = 0;
      if (document.hidden || !pRotate) return;
      const i = (pIdx + 1) % scenes.length;
      readyImg(i).then(() => {
        if (document.hidden || !pRotate) return;
        pIdx = i;
        showPhoto(slides[1 - pCur], pIdx);
        slides[pCur].classList.remove("on");
        pCur = 1 - pCur;
        photoArm();
      });
    };
    const photoArm = () => { if (pRotate && !pTimer && !document.hidden) pTimer = setTimeout(photoStep, PHOTO_MS); };
    const photoRun = (rotate) => { pRotate = !!rotate; clearTimeout(pTimer); pTimer = 0; photoArm(); };

    /* ---- 映像 ---- */
    const vids = [0, 1].map(() => {
      const v = document.createElement("video");
      v.className = "bg-video";
      v.muted = true; v.defaultMuted = true; v.loop = false; v.playsInline = true; /* v36: ループしない */
      v.setAttribute("muted", ""); v.setAttribute("playsinline", ""); v.setAttribute("aria-hidden", "true");
      v.setAttribute("disablepictureinpicture", ""); v.setAttribute("disableremoteplayback", "");
      v.preload = "none";
      slides[0].after(v); /* 写真より上、霧・ティントより下 */
      return v;
    });
    /* 暗転用の黒い膜（映像の上・霧/ティントの下） */
    const dimEl = document.createElement("div");
    dimEl.className = "bg-dim"; dimEl.setAttribute("aria-hidden", "true");
    vids[0].after(dimEl);
    let vCur = -1; /* 再生中の video の番号（-1 = なし） */
    let cur = null, loopTimer = 0, loopSlot = -1, dimTimer = 0, cutTimer = 0; /* cur = 再生中の {item, q, rate} */
    let list = [], bag = makeBag(0), fails = 0, backoffUntil = 0, retryTimer = 0;
    let switchTimer = 0, preloadTimer = 0, dueAt = 0, remainMs = 0, loading = null, prepared = null, gen = 0;
    const fadeTimers = [0, 0]; /* 切替後に旧 video を解放する予約（その枠に次を読む時は即解放） */
    const cancels = [null, null]; /* 枠ごとの読み込み中断 */
    const cancelLoad = (slot) => { const c = cancels[slot]; if (c) c(); };
    const env = { reducedMotion: false, saveData: false, battery: null };
    try { env.reducedMotion = root.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { /* 古い WebView */ }
    try { env.saveData = !!(navigator.connection && navigator.connection.saveData); } catch (e) { /* 同上 */ }

    const release = (v) => { try { v.pause(); } catch (e) { /* noop */ } v.classList.remove("on"); v.removeAttribute("src"); try { v.load(); } catch (e) { /* noop */ } };
    const clearTimers = () => { clearTimeout(switchTimer); clearTimeout(preloadTimer); switchTimer = preloadTimer = 0; };
    const rebuildList = () => {
      /* 自然の景色だけ（Mixkit・slug絞り込み済み）。長尺Commonsは中身が保証できないため使わない */
      list = filterVideos(root.MH_BG_VIDEOS, root.MH_BG_CATS, settings.cat).map((e) => ({ mix: e }));
      bag = makeBag(list.length);
    };
    const itemQuality = (item, want) => item.long ? longPickQuality(item.long[2], want) : sourceQuality(want);
    const itemUrl = (item, q) => item.long ? longUrl(item.long, q) : videoUrl(item.mix[0], q);
    const quality = () => pickQuality(settings.quality, root.innerWidth || 1280, root.devicePixelRatio || 1);
    const intervalMs = () => settings.interval * 60000;

    /* 待機中の video に1本読み込む。成功で {v, item} を返す。失敗時は画質を下げ、駄目なら次の映像へ（呼び出し側で数える） */
    const loadInto = (slot, item, q, myGen) => new Promise((resolve, reject) => {
      const v = vids[slot];
      if (fadeTimers[slot]) { clearTimeout(fadeTimers[slot]); fadeTimers[slot] = 0; release(v); }
      /* 同じ枠の古い読み込みは聞き耳ごと外す（古い canplay/error が新しい読み込みを解放・誤判定しないように） */
      cancelLoad(slot);
      let done = false, to = 0;
      const fin = (ok, why) => {
        if (done) return; done = true; clearTimeout(to);
        v.removeEventListener("canplay", onOk); v.removeEventListener("error", onErr);
        const mine = cancels[slot] === cancel;
        if (mine) cancels[slot] = null;
        if (why === "cancel") { reject(new Error("stale")); return; }
        if (myGen !== gen) { if (mine) release(v); reject(new Error("stale")); return; }
        ok ? resolve({ slot, item, q }) : reject(new Error(why));
      };
      const cancel = () => fin(false, "cancel");
      cancels[slot] = cancel;
      const onOk = () => fin(true);
      const onErr = () => fin(false, "error");
      v.addEventListener("canplay", onOk); v.addEventListener("error", onErr);
      to = setTimeout(() => fin(false, "timeout"), LOAD_TIMEOUT_MS);
      v.preload = "auto";
      v.src = itemUrl(item, q);
      try { v.load(); } catch (e) { fin(false, "load"); }
    });
    /* 次の1本を用意（画質を下げつつ再試行→次の映像。連続 MAX_FAILS 回で写真へ） */
    const prepareNext = (myGen) => {
      if (prepared) return Promise.resolve(prepared);
      if (loading) return loading;
      const slot = vCur === 0 ? 1 : 0;
      const attempt = (item, q) => loadInto(slot, item, itemQuality(item, q), myGen).catch((err) => {
        if (err.message === "stale") throw err;
        release(vids[slot]);
        const lower = downgrade(itemQuality(item, q));
        if (lower) return attempt(item, lower);
        fails++;
        if (fails >= MAX_FAILS || !navigator.onLine) throw new Error("give-up");
        const ni = bag.next();
        return attempt(list[ni], quality());
      });
      const first = list[bag.next()];
      const p = attempt(first, quality()).then((r) => { if (myGen === gen) prepared = r; return r; });
      loading = p.finally(() => { if (loading === p2) loading = null; });
      const p2 = loading;
      return loading;
    };
    const giveUp = (why) => {
      backoffUntil = Date.now() + RETRY_MS;
      fails = 0;
      toPhoto(why || "backoff");
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => { backoffUntil = 0; apply(); }, RETRY_MS);
    };
    const swapTo = (r) => {
      if (r.used) return Promise.resolve(); /* 同じ1本で二重に切り替えない */
      r.used = true;
      if (prepared === r) prepared = null;
      const v = vids[r.slot];
      const old = vCur >= 0 ? vids[vCur] : null;
      const rate = pickRate();
      try { v.defaultPlaybackRate = rate; v.playbackRate = rate; } catch (e) { /* 非対応なら等速 */ }
      /* 映像→映像は暗転で切替（先読みは済んでいる）。写真→最初の映像は従来どおりフェードイン */
      const dim = old ? dimPlan(env.reducedMotion) : null;
      const myGen = gen;
      const darken = () => new Promise((res) => {
        if (!dim || !dim.inMs) { res(); return; }
        dimEl.classList.add("on");
        clearTimeout(dimTimer); dimTimer = setTimeout(res, dim.inMs);
      });
      const go = () => {
        if (myGen !== gen) { dimEl.classList.remove("on"); return; }
        if (old) {
          /* 暗い間に一瞬で入れ替える（下でクロスフェードさせない） */
          bg.classList.add("bg-cut");
          clearTimeout(cutTimer); cutTimer = setTimeout(() => bg.classList.remove("bg-cut"), 80);
        }
        v.classList.add("on");
        if (old && old !== v) {
          const os = vids.indexOf(old);
          clearTimeout(fadeTimers[os]); fadeTimers[os] = 0;
          release(old);
        }
        dimEl.classList.remove("on"); /* ゆっくり明ける（CSS の DIM_OUT_MS） */
        vCur = r.slot; fails = 0;
        cur = { item: r.item, q: r.q, rate: v.playbackRate || rate };
        bg.classList.add("has-video");
        if (document.hidden) { try { v.pause(); } catch (e) { /* noop */ } }
        const want = quality();
        state.kind = "video"; state.reason = ""; state.current = r.item.long
          ? { q: r.q, want, note: qualityNote(want, r.q), title: longTitle(r.item.long), page: longPageUrl(r.item.long), source: "Wikimedia Commons（" + (r.item.long[5] || "") + (r.item.long[6] ? " / " + r.item.long[6] : "") + "）", sec: r.item.long[3] }
          : { id: r.item.mix[0], slug: r.item.mix[1], q: r.q, want, note: qualityNote(want, r.q), title: titleFromSlug(r.item.mix[1]), page: pageUrl(r.item.mix[0], r.item.mix[1]), source: "Mixkit" };
        /* 写真のクロスフェードは映像の裏では止める（1枚だけ残す） */
        photoRun(false);
        emit();
        armSwitch(switchDelay(intervalMs()));
      };
      return darken().then(() => {
        if (myGen !== gen) return null;
        const p = v.play();
        return (p && p.then ? p : Promise.resolve()).then(go);
      });
    };
    /* ---- 1シーンを数分つなぐ自己ループ（同じ映像の頭へクロスフェード） ---- */
    const cancelLoop = () => {
      clearTimeout(loopTimer); loopTimer = 0;
      if (loopSlot >= 0) { const sl = loopSlot; loopSlot = -1; cancelLoad(sl); if (sl !== vCur) release(vids[sl]); }
    };
    const crossLoop = (slot, from, myGen) => {
      loopTimer = 0;
      if (myGen !== gen || vCur !== from || loopSlot !== slot || document.hidden || !cur) return;
      loopSlot = -1;
      const v = vids[slot], old = vids[from];
      try { v.currentTime = 0; v.defaultPlaybackRate = cur.rate; v.playbackRate = cur.rate; } catch (e) { /* noop */ }
      const p = v.play();
      (p && p.then ? p : Promise.resolve()).then(() => {
        if (myGen !== gen || vCur !== from) return;
        v.classList.add("on"); old.classList.remove("on");
        clearTimeout(fadeTimers[from]);
        fadeTimers[from] = setTimeout(() => { fadeTimers[from] = 0; release(old); }, FADE_MS + 300);
        vCur = slot;
        armLoop();
      }).catch(() => {});
    };
    const prepLoop = () => {
      loopTimer = 0;
      if (document.hidden || state.kind !== "video" || vCur < 0 || loading || prepared || !cur) return;
      const slot = vCur === 0 ? 1 : 0, from = vCur, myGen = gen;
      loopSlot = slot;
      loadInto(slot, cur.item, cur.q, myGen).then(() => {
        if (myGen !== gen || loopSlot !== slot || vCur !== from) return;
        const v0 = vids[from];
        const wait = loopDelay(v0.duration, v0.currentTime, v0.playbackRate || cur.rate);
        loopTimer = setTimeout(() => crossLoop(slot, from, myGen), wait == null ? 0 : wait);
      }).catch((err) => {
        if (loopSlot === slot) { loopSlot = -1; if (err.message !== "stale") release(vids[slot]); }
        /* 読めなければ ended で同じ映像を頭出しする */
      });
    };
    const armLoop = () => {
      clearTimeout(loopTimer); loopTimer = 0;
      if (document.hidden || state.kind !== "video" || vCur < 0 || loopSlot >= 0) return;
      const v = vids[vCur];
      const ld = loopDelay(v.duration, v.currentTime, v.playbackRate || (cur && cur.rate));
      const act = clipEndAction(switchTimer ? dueAt - Date.now() : Infinity, ld);
      if (act === "switch") armSwitchRaw(ld); /* 終端の直後に切替が来るなら終端で暗転切替 */
      else if (act === "loop") loopTimer = setTimeout(prepLoop, Math.max(0, ld - LOOP_PREP_MS));
    };
    const doSwitch = () => {
      switchTimer = 0;
      if (document.hidden) return;
      cancelLoop();
      const myGen = gen;
      prepareNext(myGen).then((r) => (myGen === gen ? swapTo(r) : null)).catch((err) => {
        if (err.message === "stale" || myGen !== gen) return;
        giveUp(navigator.onLine ? "error" : "offline");
      });
    };
    const armSwitch = (ms) => { cancelLoop(); armSwitchRaw(ms); if (ms > 0) armLoop(); };
    const armSwitchRaw = (ms) => {
      clearTimers();
      if (document.hidden) { remainMs = ms; return; }
      dueAt = Date.now() + ms;
      const lead = Math.max(0, ms - PRELOAD_LEAD_MS);
      const myGen = gen;
      preloadTimer = setTimeout(() => { preloadTimer = 0; if (!document.hidden && myGen === gen) cancelLoop(); if (!document.hidden && myGen === gen) prepareNext(myGen).catch((err) => { if (err.message === "give-up" && myGen === gen) giveUp(navigator.onLine ? "error" : "offline"); }); }, lead);
      switchTimer = setTimeout(doSwitch, ms);
    };
    const stopVideo = () => {
      cancelLoop(); clearTimeout(dimTimer); clearTimeout(cutTimer); dimEl.classList.remove("on"); bg.classList.remove("bg-cut"); cur = null;
      gen++; clearTimers(); loading = null; prepared = null; cancelLoad(0); cancelLoad(1);
      fadeTimers.forEach((t, i) => { clearTimeout(t); fadeTimers[i] = 0; });
      vids.forEach(release); vCur = -1;
      bg.classList.remove("has-video");
    };
    const toPhoto = (why) => {
      stopVideo();
      state.kind = "photo"; state.reason = why; state.current = null;
      photoRun(settings.mode !== "still");
      emit();
    };
    const apply = () => {
      const reason = videoBlockReason({ mode: settings.mode, reducedMotion: env.reducedMotion, saveData: env.saveData,
        offline: navigator.onLine === false, battery: env.battery, backoff: backoffUntil > Date.now(),
        catalogSize: Array.isArray(root.MH_BG_VIDEOS) ? filterVideos(root.MH_BG_VIDEOS, root.MH_BG_CATS, settings.cat).length : 0 });
      if (reason) {
        /* 写真モードでも reduced-motion・省データなら回さない（従来どおり静止） */
        const rotate = settings.mode !== "still" && !env.reducedMotion && !env.saveData;
        stopVideo();
        state.kind = "photo"; state.reason = reason; state.current = null;
        photoRun(rotate);
        emit();
        return;
      }
      if (state.kind === "video" && vCur >= 0) { armSwitch(switchDelay(intervalMs())); emit(); return; }
      stopVideo();
      rebuildList();
      state.kind = "loading"; state.reason = ""; emit();
      armSwitch(0); /* 最初の1本はすぐ読む（読めるまでは写真が見えている） */
    };

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        if (vCur >= 0) { try { vids[vCur].pause(); } catch (e) { /* noop */ } }
        remainMs = switchTimer ? Math.max(0, dueAt - Date.now()) : 0;
        clearTimers(); cancelLoop();
        clearTimeout(pTimer); pTimer = 0;
      } else {
        if (vCur >= 0) { const p = vids[vCur].play(); if (p && p.catch) p.catch(() => {}); }
        if (state.kind === "video" || state.kind === "loading") armSwitch(remainMs || 0);
        photoArm();
      }
    });
    root.addEventListener("offline", () => { if (settings.mode === "video") apply(); });
    root.addEventListener("online", () => { backoffUntil = 0; if (settings.mode === "video" && state.kind !== "video") apply(); });
    try {
      if (navigator.getBattery) navigator.getBattery().then((b) => {
        const upd = () => { env.battery = { level: b.level, charging: b.charging }; apply(); };
        b.addEventListener("levelchange", upd); b.addEventListener("chargingchange", upd);
        env.battery = { level: b.level, charging: b.charging };
        if (videoBlockReason({ mode: "video", catalogSize: 1, battery: env.battery })) apply();
      }).catch(() => {});
    } catch (e) { /* 非対応 */ }
    /* 再生中の映像が途中で壊れたら次へ */
    vids.forEach((v, i) => v.addEventListener("error", () => { if (i === vCur && v.getAttribute("src")) { fails++; if (fails >= MAX_FAILS) giveUp("error"); else armSwitch(0); } }));
    /* v36-bg: 自己クロスフェードが間に合わずクリップが終わったら、同じ映像を頭出しして続ける（シーンは切り替えない） */
    vids.forEach((v, i) => v.addEventListener("ended", () => {
      if (i !== vCur || !v.getAttribute("src") || document.hidden || state.kind !== "video") return;
      if (switchTimer && dueAt <= Date.now()) return;
      cancelLoop();
      try { v.currentTime = 0; } catch (e) { /* noop */ }
      const p = v.play(); if (p && p.catch) p.catch(() => {});
      armLoop();
    }));

    const api = {
      settings: () => ({ ...settings }),
      set(patch) {
        const before = settings;
        settings = saveSettings(ls || { setItem() {} }, { ...settings, ...patch });
        if (before.cat !== settings.cat || before.quality !== settings.quality || before.mode !== settings.mode) backoffUntil = 0;
        if (before.mode === "video" && settings.mode === "video" && (before.cat !== settings.cat || before.quality !== settings.quality)) {
          if (state.kind === "video" && vCur >= 0) {
            /* 再生中の映像は残し、先読み分だけ捨てて新しい条件の1本へ暗転で切替（写真に一瞬戻さない） */
            cancelLoop(); gen++; clearTimers(); loading = null; prepared = null; cancelLoad(0); cancelLoad(1);
            const other = vCur === 0 ? 1 : 0;
            clearTimeout(fadeTimers[other]); fadeTimers[other] = 0; release(vids[other]);
            rebuildList();
            armSwitch(0);
            emit();
            return { ...settings };
          }
          stopVideo(); state.kind = "photo";
        }
        apply();
        return { ...settings };
      },
      next() { if (settings.mode !== "video") return false; backoffUntil = 0; if (state.kind !== "video" && state.kind !== "loading") { apply(); return true; } armSwitch(0); return true; },
      status: () => ({ kind: state.kind, reason: state.reason, current: state.current ? { ...state.current } : null, count: list.length, total: Array.isArray(root.MH_BG_VIDEOS) ? root.MH_BG_VIDEOS.length : 0 }),
      onChange(f) { listeners.add(f); return () => listeners.delete(f); },
      cats: () => (Array.isArray(root.MH_BG_CATS) ? root.MH_BG_CATS.slice() : []),
    };
    root.MHBg = api;
    apply();
  };
  /* body 末尾で読むので通常は即開始（app.js が設定画面を描く前に MHBg を用意する） */
  if (document.readyState === "loading" && !document.querySelector(".forest-bg")) document.addEventListener("DOMContentLoaded", start); else start();
})(typeof window !== "undefined" ? window : globalThis);
