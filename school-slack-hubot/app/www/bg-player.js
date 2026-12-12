/* 背景（v35〜 ベータ）: 大自然の映像（Mixkit）／写真ローテーション／静止写真。
   - 映像は <video> 2枚のダブルバッファ。普段は1本だけ再生し、次の映像は切替の少し前から読み込む。
   - v36-bg: 1シーンは切り替え間隔（既定3分）いっぱい続く。短いクリップは終わりの2秒前に同じ映像の頭へ
     自己クロスフェードして継ぎ目なしでつなぐ（v.loop は使わない）。0.5〜0.7倍速＋ゆっくりしたズーム（CSS、
     transform のみ）。シーン切替は暗転（黒が約1秒で落ち、切替後約1.6秒で戻る）。先読みは切替の15秒前から、
     暗転は先読み完了後に始める。切替がクリップ終端の直後（20秒以内）に来る時は終端で切り替える。
   - 画質は自動（720上限）／4K（2160・手動のみ。Mixkit に4Kは無いので1080→720へ自動で下げ、表示で明示）／1080（手動のみ）／720／360。失敗時は画質を下げて再試行→次の映像→連続失敗で写真へ。
   - v40（作り直し）: 素材の多くは24〜30fpsで、0.5〜0.7倍速だと新しい絵が毎秒12〜21枚しかなくカクつく。
     ①素材fpsを rVFC の mediaTime/presentedFrames（無ければデコード枚数）で実測し、新しい絵が毎秒20枚を
       下回らない再生速度にする（24fps→0.85倍・30fps→0.7倍。50/60fpsは従来の0.5〜0.7倍）。
       実測値は端末内（mh_bg_fps）に覚え、50/60fpsと分かった映像を2回に1回優先して流す。
     ②新しい絵が来た時だけ canvas 2枚の片方へ1回描き、上の canvas の不透明度を合成側（Web Animations）で
       動かして前後の絵を重ねる＝フレーム補間（ブレンド）。画面は毎リフレッシュ書き換わるが新しい絵は増えない
       （真の60fpsではない）。表示fps（rAF の実測）と素材fpsは分けて出す。
     ③表示fpsが続けて落ちたら 描画解像度70%→ガラスのぼかし半減→補間停止（映像を直接表示）→ぼかし停止 の順に
       自動で軽くし、余裕が戻れば1段ずつ戻す（落ちた回数3回で戻すのをやめる）。描画解像度は画面×dpr と
       素材の小さい方で、画面と同じ縦横比（歪ませない）。
     ④ゆっくりズームは映像・補間レイヤー共通の位相（自己ループのクロスフェードでズームがずれない）。
       自己ループの継ぎ目では補間レイヤーを下げて映像どうしのクロスフェードを見せる。非表示で全停止。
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
  /* v40（作り直し）: 表示fps（rAF の実測）と素材fps（rVFC の実測）を分けて扱う */
  const TARGET_FPS = 60, MIN_NEW_FPS = 20, HIGH_FPS = 48, FPS_KEY = "mh_bg_fps", FPS_MEMO_MAX = 1200;
  const COMMON_FPS = [24, 25, 30, 48, 50, 60]; /* 23.976・29.97・59.94 は通称どおり 24・30・60 と表示（1ms単位の時刻では区別できない） */
  /* よくあるfpsへ寄せる（4%以内）。それ以外は小数1桁 */
  const snapFps = (f) => {
    const x = Number(f);
    if (!Number.isFinite(x) || x <= 0) return 0;
    let best = 0, bd = Infinity;
    for (const c of COMMON_FPS) { const d = Math.abs(c - x) / c; if (d < bd) { bd = d; best = c; } }
    return bd <= 0.04 ? best : Math.round(x * 10) / 10;
  };
  /* rVFC の続く2枚（presentedFrames が1だけ進んだ組）の mediaTime 差＝1枚の長さ。再生速度に依らない素材fps */
  const frameFps = (prev, next) => {
    if (!prev || !next) return 0;
    const df = Number(next.presentedFrames) - Number(prev.presentedFrames), dt = Number(next.mediaTime) - Number(prev.mediaTime);
    if (df !== 1 || !(dt > 0)) return 0;
    const f = 1 / dt;
    return f >= 5 && f <= 240 ? f : 0;
  };
  /* 1枚の長さの「中ほど半分」の平均から素材fps（外れ値に強く、1ms単位の時刻（WebM 等）で 41/42ms が
     交互に来ても 24fps になる。中央値だと 23.976 に寄っていた） */
  const robustFps = (xs) => {
    const d = (Array.isArray(xs) ? xs : []).filter((x) => Number.isFinite(x) && x > 0).map((f) => 1 / f).sort((p, q) => p - q);
    if (!d.length) return 0;
    const q = Math.floor(d.length / 4), mid = d.slice(q, d.length - q);
    return 1 / (mid.reduce((a, b) => a + b, 0) / mid.length);
  };
  /* 再生速度: 基本は 0.5〜0.7倍（落ち着いた動き）。ただし新しい絵が毎秒 MIN_NEW_FPS 枚を下回る低fps素材は
     0.05刻みで切り上げて速める（24fps→0.85・25fps→0.8・30fps→0.7）。素材fps不明なら基本のまま */
  const rateFor = (srcFps, base) => {
    const b = Number(base) > 0 ? Number(base) : RATE_MIN, f = Number(srcFps);
    if (!Number.isFinite(f) || f <= 0) return b;
    const need = Math.ceil((MIN_NEW_FPS / f) * 20 - 1e-9) / 20;
    return Math.round(Math.min(1, Math.max(b, need)) * 100) / 100;
  };
  /* 画面に出る新しい絵の枚数/秒 = 素材fps × 再生速度 */
  const newFrameFps = (srcFps, rate) => Math.round((Number(srcFps) || 0) * (Number(rate) || 1) * 10) / 10;
  /* 新しい絵が毎秒55枚未満なら前後を重ねる（それ以上は重ねる意味がない） */
  const needsBlend = (newFps) => Number(newFps) > 0 && Number(newFps) < 55;
  /* 前後の絵を重ねる時間（次の絵が来る少し前に重ね終える） */
  const blendMs = (newFps) => { const f = Number(newFps); return f > 0 ? Math.max(8, Math.round((1000 / f) * 0.92)) : 0; };
  /* 描画解像度: 画面（CSS px × dpr）と素材のうち小さい方（素材以上に細かくしても意味がない）。
     縦横比は画面と同じ（cover で切り抜く。以前は高さだけ800で頭打ちにして縦長の窓で歪んでいた） */
  const canvasSize = (cssW, cssH, dpr, vw, vh, scale = 1) => {
    const W = Number(cssW) || 0, H = Number(cssH) || 0, V = Number(vw) || 0, VH = Number(vh) || 0;
    if (W <= 0 || H <= 0 || V <= 0 || VH <= 0) return { w: 0, h: 0 };
    const k = Math.max(W / V, H / VH); /* 素材1pxが画面の何CSS pxになるか（cover） */
    const sc = Math.min(1, Math.max(0.25, Number(scale) || 1));
    const w = Math.max(2, Math.round(Math.min(W * (Number(dpr) || 1), W / k) * sc));
    return { w, h: Math.max(2, Math.round((w * H) / W)) };
  };
  /* 負荷に応じた段階（下ほど軽い）。表示fpsの実測で自動に上下する */
  const LADDER = [
    { scale: 1, blend: true, lite: 0 },   /* 補間・描画は原寸 */
    { scale: 0.7, blend: true, lite: 0 }, /* 補間・描画解像度70% */
    { scale: 0.7, blend: true, lite: 1 }, /* ＋ガラスのぼかしを弱める */
    { scale: 1, blend: false, lite: 1 },  /* 補間を止めて映像を直接表示 */
    { scale: 1, blend: false, lite: 2 },  /* ＋ガラスのぼかしを止め、面の濃さで読みやすさを保つ */
  ];
  /* 1秒ごとの表示fpsで段階を決める。50未満が3秒続いたら1段軽く、57以上が20秒続いたら1段戻す。
     落ちた回数が3回になったら戻すのをやめる（行ったり来たりしない）。画面は60Hz以上とみなす
     （観測した最大fpsを画面のリフレッシュとみなすと、最初から重いMacでは「遅い画面」と誤認して軽くしなかった） */
  const LADDER_DOWN_FPS = 50, LADDER_UP_FPS = 57;
  const ladderStep = (st, fps) => {
    const s0 = st || {};
    const s = { level: Number(s0.level) || 0, low: Number(s0.low) || 0, ok: Number(s0.ok) || 0, downs: Number(s0.downs) || 0 };
    const f = Number(fps);
    if (!Number.isFinite(f) || f <= 0) return s;
    const downAt = LADDER_DOWN_FPS, upAt = LADDER_UP_FPS;
    if (f < downAt) { s.low++; s.ok = 0; } else if (f >= upAt) { s.ok++; s.low = 0; } else { s.low = 0; s.ok = 0; }
    if (s.low >= 3 && s.level < LADDER.length - 1) { s.level++; s.low = 0; s.ok = 0; s.downs++; }
    else if (s.ok >= 20 && s.level > 0 && s.downs < 3) { s.level--; s.ok = 0; s.low = 0; }
    return s;
  };
  /* 実測した素材fpsの記録（端末内のみ・映像id→fps） */
  const loadFpsMemo = (storage) => {
    try { const o = JSON.parse((storage && storage.getItem(FPS_KEY)) || "{}"); return o && typeof o === "object" && !Array.isArray(o) ? o : {}; } catch (e) { return {}; }
  };
  const rememberFps = (memo, id, fps) => {
    const m = Object.assign({}, memo), f = snapFps(fps);
    if (!Number.isInteger(id) || id <= 0 || !f) return m;
    m[id] = f;
    const ks = Object.keys(m);
    if (ks.length > FPS_MEMO_MAX) for (const k of ks.slice(0, ks.length - FPS_MEMO_MAX)) delete m[k];
    return m;
  };
  /* 次に流す映像: 50/60fpsと実測できた映像があれば2回に1回それを選ぶ（最近流したものは避ける）。無ければ -1 */
  const pickPreferHigh = (list, memo, recent, turn, rand = Math.random) => {
    if (Number(turn) % 2 !== 0 || !Array.isArray(list) || !memo) return -1;
    const recentSet = new Set(Array.isArray(recent) ? recent : []);
    const cand = [];
    list.forEach((e, i) => { const id = e && e.mix ? e.mix[0] : null; if (id != null && Number(memo[id]) >= HIGH_FPS && !recentSet.has(id)) cand.push(i); });
    if (!cand.length) return -1;
    return cand[Math.min(cand.length - 1, Math.floor(Number(rand()) * cand.length) || 0)];
  };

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
  /* v40: v38の除外語をすり抜けていたもの（複数形・人物と人の動作・動物・人工物/地名の街・宇宙CG・VFX素材）。
     実カタログの通過分を1件ずつ見て追加（例: photographer-taking-pictures…, seagulls-flying…, stars-in-space…,
     smoke-slowly-flows…on-a-dark-environment, tunnel-of-lights…, times-square…）。 */
  const BG_BAD_SLUG2 = /(^|-)(photographer|photograper|explorer|astronaut|baker|glazier|hiker|hikers|diver|divers|surfers|biker|bikers|motorcycle|motorcyclist|paddleboarder|driver|kids|friends|group|young|sisters|meditating|saluting|reading|book|taking|pictures|playing|play|walks|together|spending|drinking|wine|dj|pizza|dough|flour|table|balcony|seagulls|pigeons|cranes|crane|eagle|chameleon|jellyfish|butterfly|herd|sheeps|worm|life|tents|cabins|huts|umbrellas|boardwalk|fountain|watering|pot|tap|pour|motorboat|steering|wheel|dock|unloading|parachutes|interior|room|terrace|departure|digging|ferri|canal|venice|paris|seine|tokyo|shanghai|containerport|metropolis|times|square|shrine|sensoji|mosque|monastery|crucifix|marina|industrial|chimneys|pollution|agricultural|sgricultural|plantations|rice|tea|turbines|roads|roading|tunnel|dam|park|gulhane|observatory|tower|communication|rooftop|camping|campfire|fire|ranch|furnace|glass|tire|speeding|ride|ramps|banner|sailing|tacking|space|nebula|nebulae|galaxy|galaxies|universe|cosmos|planet|mars|earth|ufo|render|3d|rings|hourglass|infinite|gradient|glitter|particles|overlay|screen|ethereal|fantasy|heart|busy)(-|$)/;
  /* 単色の背景の上の素材（VFX）・ブラックホール。煙は火山以外（煙の素材は黒背景のVFXばかり） */
  const BG_VFX = /(^|-)((black|dark|blue|white|green)-(blue-)?(background|environment)|black-hole)(-|$)/;
  const isNatureSlug = (slug) => typeof slug === "string" && slug.length > 0 && !BG_BAD_SLUG.test(slug) && !BG_BAD_SLUG2.test(slug) &&
    !BG_VFX.test(slug) && !(/(^|-)smoke(-|$)/.test(slug) && !/volcan/.test(slug));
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
    pickRate, switchDelay, loopDelay, clipEndAction, dimPlan, sourceQuality, qualityNote, TARGET_FPS, MIN_NEW_FPS, HIGH_FPS, FPS_KEY, snapFps, frameFps, robustFps, rateFor, newFrameFps, needsBlend, blendMs, canvasSize, LADDER, ladderStep, loadFpsMemo, rememberFps, pickPreferHigh, videoUrl, pageUrl, titleFromSlug, LONG_KEYS, longQualities, longPickQuality, longUrl, longPageUrl, longTitle, filterLong, pickQuality, downgrade, normalize, loadSettings, saveSettings, filterVideos, isNatureSlug, makeBag, videoBlockReason };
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

    /* ---- v40（作り直し）: フレーム補間（ブレンド）・表示fpsの実測・負荷に応じた自動フォールバック ----
       メインスレッドの仕事は「新しい絵が来た時に canvas へ1回描く」だけ。前後の絵を重ねる動き（上の canvas の
       不透明度）は Web Animations で合成側が毎リフレッシュ進めるので、メインスレッドが忙しくても重ね合わせは止まらない */
    const wrap = document.createElement("div");
    wrap.className = "bg-interp void"; wrap.setAttribute("aria-hidden", "true");
    const cvBase = document.createElement("canvas"), cvTop = document.createElement("canvas");
    wrap.insertBefore(cvBase, null); wrap.insertBefore(cvTop, null);
    vids[0].after(wrap); /* DOM順: video, 補間レイヤー, 暗転膜（暗転は補間の上にかかる） */
    const ctx2d = (c) => { try { return c.getContext ? c.getContext("2d", { alpha: false }) : null; } catch (e) { return null; } };
    const bctx = ctx2d(cvBase), tctx = ctx2d(cvTop);
    const raf = typeof root.requestAnimationFrame === "function" ? root.requestAnimationFrame.bind(root) : null;
    const caf = typeof root.cancelAnimationFrame === "function" ? root.cancelAnimationFrame.bind(root) : null;
    const canBlend = !!(bctx && tctx && typeof cvTop.animate === "function" && raf);
    const frameApi = (v) => (typeof v.requestVideoFrameCallback === "function" ? "rvfc" : typeof v.getVideoPlaybackQuality === "function" ? "poll" : "");
    let fpsMemo = loadFpsMemo(ls), recentIds = [], turn = 0;
    const fx = { on: false, rafId: 0, frames: 0, at: 0, fps: 0, lastEmit: 0,
      ladder: { level: 0, low: 0, ok: 0, downs: 0 }, chain: 0, parity: 0, drawn: 0, anim: null, blending: false,
      prevMeta: null, samples: [], srcFps: 0, measured: false, startedAt: 0, holdUntil: 0, pollFrames: -1, poll0: null };
    const lvl = () => LADDER[Math.min(LADDER.length - 1, fx.ladder.level)];
    const curRate = () => (vCur >= 0 && vids[vCur].playbackRate) || (cur && cur.rate) || RATE_MIN;
    /* 素材fpsが未計測の間は24fpsとみなす（重ねる側に倒す） */
    const curNewFps = () => newFrameFps(fx.srcFps || 24, curRate());
    const wantBlend = () => canBlend && fx.on && lvl().blend && needsBlend(curNewFps());
    const coverDraw = (ctx, src, sw, sh, dw, dh) => {
      const scale = Math.max(dw / sw, dh / sh), w = dw / scale, h = dh / scale;
      ctx.drawImage(src, (sw - w) / 2, (sh - h) / 2, w, h, 0, 0, dw, dh);
    };
    /* 負荷軽減のガラス表示（映像を表示中だけ。写真に戻れば外す） */
    const applyLite = () => {
      const de = document.documentElement;
      if (!de || !de.classList) return;
      const l = state.kind === "video" && fx.on ? lvl().lite : 0;
      de.classList.toggle("mh-lite", l >= 1); de.classList.toggle("mh-lite2", l >= 2);
    };
    /* 中身が無効（サイズ変更・切替直後）: 黒い canvas を見せないよう即座に隠す */
    const voidInterp = () => {
      wrap.classList.add("void"); wrap.classList.remove("on");
      if (fx.anim) { try { fx.anim.cancel(); } catch (e) { /* noop */ } fx.anim = null; }
      fx.drawn = 0; fx.parity = 0; fx.blending = false;
    };
    /* 補間をやめる（中身は有効なまま 0.6秒で下げ、下の映像を見せる） */
    const fadeOutInterp = () => { wrap.classList.remove("on"); fx.blending = false; fx.drawn = 0; fx.parity = 0; };
    /* 新しい絵が来た: 奇数枚目は下へ描いて上を消す（上→下）、偶数枚目は上へ描いて上を出す（下→上）。
       描く先は常に「今は見えていない方」なので、描いた瞬間に絵が飛ばない */
    const drawFrame = (v) => {
      if (!wantBlend() || Date.now() < fx.holdUntil) { if (fx.blending || wrap.classList.contains("on")) fadeOutInterp(); return; }
      const sz = canvasSize(root.innerWidth || 1280, root.innerHeight || 800, root.devicePixelRatio || 1, v.videoWidth, v.videoHeight, lvl().scale);
      if (!sz.w) return;
      if (cvBase.width !== sz.w || cvBase.height !== sz.h) { voidInterp(); cvBase.width = cvTop.width = sz.w; cvBase.height = cvTop.height = sz.h; }
      const toTop = fx.parity === 1;
      try { coverDraw(toTop ? tctx : bctx, v, v.videoWidth, v.videoHeight, sz.w, sz.h); } catch (e) { voidInterp(); return; }
      fx.parity = toTop ? 0 : 1; fx.drawn++;
      if (fx.anim) { try { fx.anim.cancel(); } catch (e) { /* noop */ } fx.anim = null; }
      if (fx.drawn === 1) { cvTop.style.opacity = "0"; return; } /* 1枚目は下だけ。2枚目から重ね始める */
      const to = toTop ? 1 : 0;
      cvTop.style.opacity = String(to);
      try { fx.anim = cvTop.animate([{ opacity: 1 - to }, { opacity: to }], { duration: blendMs(curNewFps()), easing: "linear" }); } catch (e) { fx.anim = null; }
      if (!fx.blending) { fx.blending = true; wrap.classList.remove("void"); wrap.classList.add("on"); emit(); }
    };
    /* 素材fpsが分かった: 端末内に記録。再生開始直後（暗転が明ける間）なら新しい絵が毎秒20枚以上になる速度へ直す */
    const noteFps = (f) => {
      if (!f || fx.measured) return;
      fx.measured = true; fx.srcFps = f;
      const id = cur && cur.item && cur.item.mix ? cur.item.mix[0] : 0;
      if (id) { fpsMemo = rememberFps(fpsMemo, id, f); try { if (ls) ls.setItem(FPS_KEY, JSON.stringify(fpsMemo)); } catch (e) { /* 記録できなくても再生は続ける */ } }
      if (cur && vCur >= 0 && Date.now() - fx.startedAt < 6000) {
        const want = rateFor(f, cur.baseRate), v = vids[vCur];
        if (Math.abs((v.playbackRate || 0) - want) > 0.004) {
          try { v.defaultPlaybackRate = want; v.playbackRate = want; } catch (e) { /* noop */ }
          cur.rate = want; armLoop();
        }
      }
      emit();
    };
    const onFrame = (v, meta) => {
      if (meta && !fx.measured) {
        const f = frameFps(fx.prevMeta, meta);
        fx.prevMeta = { mediaTime: meta.mediaTime, presentedFrames: meta.presentedFrames };
        if (f) fx.samples.push(f);
        if (fx.samples.length >= 8) noteFps(snapFps(robustFps(fx.samples)));
      }
      drawFrame(v);
    };
    /* rVFC 非対応: デコード済みフレーム数の変化で新しい絵を検出（currentTime は毎リフレッシュ進むので使えない） */
    const pollFrame = (v) => {
      if (v.readyState < 2) return;
      let q = null; try { q = v.getVideoPlaybackQuality(); } catch (e) { return; }
      const n = q ? q.totalVideoFrames : NaN;
      if (!Number.isFinite(n) || n === fx.pollFrames) return;
      fx.pollFrames = n;
      if (!fx.measured) {
        if (!fx.poll0) fx.poll0 = { n, t: v.currentTime };
        else if (v.currentTime - fx.poll0.t >= 1.5) noteFps(snapFps((n - fx.poll0.n) / (v.currentTime - fx.poll0.t)));
      }
      drawFrame(v);
    };
    /* rVFC の登録。登録し直すたびに番号を進め、古い登録は再登録せずに終わる（以前は非表示→再表示や
       同じ枠への切替で二重登録になり、同じ絵を2回取り込んで補間が効かなくなっていた） */
    const armFrames = () => {
      const slot = vCur; if (slot < 0) return;
      const v = vids[slot], my = ++fx.chain;
      fx.prevMeta = null; fx.pollFrames = -1;
      if (frameApi(v) !== "rvfc") return;
      const cb = (now, meta) => {
        if (my !== fx.chain || !fx.on || vCur !== slot) return;
        onFrame(v, meta);
        try { v.requestVideoFrameCallback(cb); } catch (e) { /* noop */ }
      };
      try { v.requestVideoFrameCallback(cb); } catch (e) { /* noop */ }
    };
    /* 表示fpsの実測（1秒ごと）と負荷判定。rVFC 非対応ならここで新しい絵を見る */
    const tick = (now) => {
      fx.rafId = 0;
      if (!fx.on || document.hidden) return;
      fx.frames++;
      if (!fx.at) fx.at = now;
      else if (now - fx.at >= 1000) {
        const fps = Math.round((fx.frames * 1000) / (now - fx.at));
        fx.frames = 0; fx.at = now; fx.fps = fps;
        /* 切替直後・暗転中・ループの継ぎ目は判定に使わない（一時的な落ち込みで軽くしすぎない） */
        if (Date.now() - fx.startedAt > 4000 && Date.now() >= fx.holdUntil && !dimEl.classList.contains("on")) {
          const before = fx.ladder.level;
          fx.ladder = ladderStep(fx.ladder, fps);
          if (fx.ladder.level !== before) { applyLite(); emit(); }
        }
        if (listeners.size && now - fx.lastEmit >= 2000) { fx.lastEmit = now; emit(); }
      }
      if (vCur >= 0 && frameApi(vids[vCur]) === "poll") pollFrame(vids[vCur]);
      if (raf) fx.rafId = raf(tick);
    };
    /* 再生開始（fresh=新しい映像）・再表示 */
    const startFx = (fresh, knownFps) => {
      if (vCur < 0 || state.kind !== "video" || document.hidden) return;
      fx.on = true;
      if (fresh) {
        fx.samples = []; fx.prevMeta = null; fx.poll0 = null; fx.pollFrames = -1; fx.startedAt = Date.now();
        fx.srcFps = Number(knownFps) || 0; fx.measured = !!fx.srcFps;
      }
      armFrames();
      applyLite();
      if (raf && !fx.rafId) { fx.at = 0; fx.frames = 0; fx.rafId = raf(tick); }
    };
    const stopFx = () => {
      fx.on = false; fx.chain++;
      if (fx.rafId && caf) caf(fx.rafId);
      fx.rafId = 0; fx.at = 0; fx.frames = 0; fx.fps = 0;
      voidInterp(); applyLite();
    };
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
      const hi = pickPreferHigh(list, fpsMemo, recentIds, turn++);
      const first = list[hi >= 0 ? hi : bag.next()];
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
      const baseRate = pickRate();
      const known = r.item.mix ? Number(fpsMemo[r.item.mix[0]]) || 0 : 0;
      const rate = rateFor(known, baseRate); /* v40: 実測済みの低fps素材は最初から新しい絵が毎秒20枚以上になる速さ */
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
        cur = { item: r.item, q: r.q, rate: v.playbackRate || rate, baseRate };
        if (r.item.mix) { recentIds.push(r.item.mix[0]); if (recentIds.length > 12) recentIds.shift(); }
        bg.classList.add("has-video");
        if (document.hidden) { try { v.pause(); } catch (e) { /* noop */ } }
        const want = quality();
        state.kind = "video"; state.reason = ""; state.current = r.item.long
          ? { q: r.q, want, note: qualityNote(want, r.q), title: longTitle(r.item.long), page: longPageUrl(r.item.long), source: "Wikimedia Commons（" + (r.item.long[5] || "") + (r.item.long[6] ? " / " + r.item.long[6] : "") + "）", sec: r.item.long[3] }
          : { id: r.item.mix[0], slug: r.item.mix[1], q: r.q, want, note: qualityNote(want, r.q), title: titleFromSlug(r.item.mix[1]), page: pageUrl(r.item.mix[0], r.item.mix[1]), source: "Mixkit" };
        /* 写真のクロスフェードは映像の裏では止める（1枚だけ残す） */
        photoRun(false);
        /* 補間レイヤーは新しい映像の絵で描き直す。写真→最初の映像は映像のフェードイン（2秒）が終わってから重ねる */
        voidInterp(); fx.holdUntil = old ? 0 : Date.now() + FADE_MS + 300;
        startFx(true, known);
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
        /* 継ぎ目は映像どうしのクロスフェードを見せる（補間レイヤーを下げ、終わったら新しい側で重ね直す） */
        fx.holdUntil = Date.now() + FADE_MS + 300; fadeOutInterp(); armFrames();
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
      stopFx();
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
        stopFx();
        if (vCur >= 0) { try { vids[vCur].pause(); } catch (e) { /* noop */ } }
        remainMs = switchTimer ? Math.max(0, dueAt - Date.now()) : 0;
        clearTimers(); cancelLoop();
        clearTimeout(pTimer); pTimer = 0;
      } else {
        if (vCur >= 0) { const p = vids[vCur].play(); if (p && p.catch) p.catch(() => {}); }
        if (state.kind === "video") startFx(false);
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
      /* v40: fps は表示fps（rAF の実測）、srcFps は素材fps（rVFC の実測。未計測は0）、newFps は新しい絵の枚数/秒。
         blend=前後の絵を重ねて表示中（真の60fpsではない）、level=負荷段階（0〜4）、lite=ガラスの軽量表示 */
      status: () => {
        const rate = cur ? Math.round(curRate() * 100) / 100 : 0;
        return { kind: state.kind, reason: state.reason, fps: fx.fps, targetFps: TARGET_FPS,
          srcFps: fx.srcFps, rate, newFps: fx.srcFps && rate ? newFrameFps(fx.srcFps, rate) : 0,
          blend: fx.blending, level: fx.ladder.level, lite: state.kind === "video" && fx.on ? lvl().lite : 0,
          canBlend: canBlend && (vCur < 0 || !!frameApi(vids[vCur])),
          current: state.current ? { ...state.current } : null, count: list.length, total: Array.isArray(root.MH_BG_VIDEOS) ? root.MH_BG_VIDEOS.length : 0 };
      },
      onChange(f) { listeners.add(f); return () => listeners.delete(f); },
      cats: () => (Array.isArray(root.MH_BG_CATS) ? root.MH_BG_CATS.slice() : []),
    };
    root.MHBg = api;
    apply();
  };
  /* body 末尾で読むので通常は即開始（app.js が設定画面を描く前に MHBg を用意する） */
  if (document.readyState === "loading" && !document.querySelector(".forest-bg")) document.addEventListener("DOMContentLoaded", start); else start();
})(typeof window !== "undefined" ? window : globalThis);
