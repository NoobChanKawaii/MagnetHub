/* MagnetHub — 学校の情報ハブ（Slack・Gmail・N Lobby）フロントエンド（依存なし） */
(() => {
  "use strict";

  // ---------- 小物 ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const h = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ESC[c]);
  const view = $("#view");
  const WD = "日月火水木金土";
  const LEVEL = { high: "要対応", medium: "確認", low: "参考" };
  // 表示用の重要度（期限切れは「参考」）。level/score は内部の判定値のまま
  const lvOf = (it) => it.display_level || it.level;
  const KIND = { dm_unread: "DM", mention: "メンション", watch_unread: "監視チャンネル", notification: "通知", channel_post: "チャンネル投稿", mail: "メール", nlobby_notice: "N Lobbyお知らせ", schedule: "時間割", login_required: "ログイン切れ", login_ok: "ログイン復旧" };
  const SOURCE = { slack: "Slack", gmail: "Gmail", nlobby: "N Lobby" };
  const SOURCE_KEYS = ["slack", "gmail", "nlobby"];
  // アプリ単体更新のチャンネル（端末内設定。src/app-updater.js の UPDATE_CHANNEL_KEY と同じキー）
  const UPD_CHANNEL_KEY = "mh_update_channel";
  const updChannel = () => { try { return localStorage.getItem(UPD_CHANNEL_KEY) === "beta" ? "beta" : "stable"; } catch (e) { return "stable"; } };
  const updChannelSuffix = () => (updChannel() === "beta" ? "（ベータ）" : "");
  // 背景（v35 ベータ）: bg-player.js の MHBg を操作する設定カード。設定は端末内（mh_bg_*）で即時反映
  const BG_REASON = { mode: "", "reduced-motion": "（視差効果を減らす設定のため写真を表示中）", "save-data": "（省データ設定のため写真を表示中）",
    offline: "（オフラインのため写真を表示中）", battery: "（バッテリー残量が少ないため写真を表示中）", backoff: "（映像を取得できなかったため写真を表示中。しばらくして再試行します）",
    error: "（映像を取得できなかったため写真を表示中。しばらくして再試行します）", "no-catalog": "（映像の一覧がありません）" };
  function bgStatusHtml(st) {
    if (!st) return "背景映像は使えません";
    if (st.kind === "video" && st.current) {
      return "<span>再生中: <b>" + h(st.current.title) + "</b>（" + h(st.current.q) + "p" + (st.current.note ? "・" + h(st.current.note) : "") + "）</span>" +
        "<span>" + h(bgFpsText(st)) + "</span>" +
        '<span class="muted">映像: ' + h(st.current.source || "Mixkit") + ' — <a href="' + h(st.current.page) + '" target="_blank" rel="noopener noreferrer">元ページ</a></span>';
    }
    if (st.kind === "loading") return "<span>映像を読み込み中…（" + h(st.count) + " 本から選びます）</span>";
    return "<span>写真を表示中" + h(BG_REASON[st.reason] || "") + "</span>";
  }
  // v40: 表示fps（rAF の実測）と素材fpsを分けて出す。補間は前後の絵を重ねるだけで、新しい絵は増えない（真の60fpsではない）
  function bgFpsText(st) {
    const a = [st.fps ? "表示 " + st.fps + "fps（実測）" : "表示fpsを計測中"];
    a.push(st.srcFps ? "素材 " + st.srcFps + "fps×" + st.rate + "倍速＝新しい絵は毎秒" + st.newFps + "枚" : "素材のfpsを計測中");
    if (st.blend) a.push("その間を前後の絵の重ね合わせで補間（真の60fps映像ではありません）");
    else if (st.level >= 3) a.push("負荷が高いため補間を止め、素材のまま表示");
    else if (!st.canBlend) a.push("この環境では補間できないため素材のまま表示");
    if (st.lite) a.push(st.lite >= 2 ? "負荷軽減のためガラスのぼかしを停止中" : "負荷軽減のためガラスのぼかしを弱めています");
    return a.join("・");
  }
  function bgCardHtml() {
    const B = window.MHBg, C = window.MHBgCore;
    if (!B || !C) return "";
    const st = B.settings(), opt = (v, l, cur) => '<option value="' + h(v) + '"' + (String(cur) === String(v) ? " selected" : "") + ">" + h(l) + "</option>";
    const cats = B.cats().slice().sort((a, b) => (C.CAT_LABELS[a] || a).localeCompare(C.CAT_LABELS[b] || b, "ja"));
    return '<section class="card" id="s-bg"><div class="card-h"><h2>背景</h2><span class="muted small">大自然の映像（ベータ）・写真・静止から選べます（この端末だけの設定・すぐ反映）</span></div><div class="card-b">' +
      '<div class="form-grid"><label class="field"><span>モード</span><select id="bg-mode">' + opt("video", "映像", st.mode) + opt("photo", "写真（従来）", st.mode) + opt("still", "静止（写真固定）", st.mode) + "</select></label>" +
      '<label class="field"><span>カテゴリ</span><select id="bg-cat">' + opt("all", "すべて", st.cat) + cats.map((c) => opt(c, C.CAT_LABELS[c] || c, st.cat)).join("") + "</select></label>" +
      '<label class="field"><span>画質</span><select id="bg-quality">' + opt("auto", "自動（720まで）", st.quality) + opt("2160", "4K（2160・非常に重い）", st.quality) + opt("1080", "1080（とても重い）", st.quality) + opt("720", "720", st.quality) + opt("360", "360（軽い）", st.quality) + "</select></label>" +
      '<label class="field"><span>切り替え間隔</span><select id="bg-interval">' + C.INTERVALS.map((m) => opt(m, m + "分", st.interval)).join("") + "</select></label></div>" +
      '<div class="bg-now small" id="bg-now">' + bgStatusHtml(B.status()) + "</div>" +
      '<div class="btn-flex"><button class="btn" id="bg-next" type="button">次の映像へ</button></div>' +
      '<p class="note small">映像はMixkit（自然の景色だけ）から取得します。素材の多くは24〜30fpsです。新しい絵が毎秒20枚を下回らない速さで再生し、その間を前後の絵の重ね合わせで補間して画面の書き換え（表示fps）を60前後に保ちます。新しい絵そのものは増えないため真の60fps映像ではありません（表示fpsと素材fpsは実測値を表示）。50/60fpsと実測できた映像は優先して流し、重い時は描画解像度→ガラスのぼかし→補間の順に自動で軽くします。1つの映像は数分続き、切り替えは暗転します。連絡の内容など個人情報は送信しません。通信量が気になる場合は写真／360を選んでください。4K・1080は1本あたり数十MB以上と重く、無い映像は自動で画質を下げます。視差効果を減らす設定・省データ・バッテリー残量が少ない時・オフライン時は自動で写真になります。</p>' +
      "</div></section>";
  }
  let bgUnsub = null;
  function wireBgCard(root) {
    const B = window.MHBg;
    if (bgUnsub) { bgUnsub(); bgUnsub = null; }
    if (!B || !$("#s-bg", root)) return;
    const now = $("#bg-now", root), nextBtn = $("#bg-next", root);
    const paint = (st) => {
      if (!now.isConnected) { if (bgUnsub) { bgUnsub(); bgUnsub = null; } return; }
      now.innerHTML = bgStatusHtml(st);
      nextBtn.disabled = B.settings().mode !== "video";
    };
    bgUnsub = B.onChange(paint);
    paint(B.status());
    [["#bg-mode", "mode"], ["#bg-cat", "cat"], ["#bg-quality", "quality"], ["#bg-interval", "interval"]].forEach(([sel, key]) => {
      $(sel, root).addEventListener("change", (e) => {
        try { B.set({ [key]: key === "interval" ? Number(e.target.value) : e.target.value }); } catch (err) { toast("背景の設定を保存できませんでした", "error"); return; }
        paint(B.status());
      });
    });
    nextBtn.addEventListener("click", () => { if (!B.next()) toast("映像モードの時だけ使えます", ""); });
  }
  const ICON = {
    star: '<svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>',
    send: '<svg viewBox="0 0 24 24"><path d="M4 12l16-8-6 16-2-6z"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    dot: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    at: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.5"/><path d="M15.5 12v1.5a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.4 6.8"/></svg>',
    dl: '<svg viewBox="0 0 24 24"><path d="M12 4v10M7.5 9.5L12 14l4.5-4.5M5 19h14"/></svg>',
    up: '<svg viewBox="0 0 24 24"><path d="M7 11v9H4v-9zM7 11l4-7c1.5 0 2.5 1 2.2 2.6L12.6 10H18a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 16.8 20H7"/></svg>',
    down: '<svg viewBox="0 0 24 24"><path d="M7 13V4H4v9zM7 13l4 7c1.5 0 2.5-1 2.2-2.6L12.6 14H18a2 2 0 0 0 2-2.3l-1.2-6A2 2 0 0 0 16.8 4H7"/></svg>',
    ext: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
    info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/></svg>',
    eyeoff: '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 6.1A9.6 9.6 0 0 1 12 6c5 0 8.5 4.5 9.5 6-.5.8-1.6 2.3-3.2 3.6M6.6 7.6C4.6 8.9 3.2 10.8 2.5 12c1 1.5 4.5 6 9.5 6 1.6 0 3-.4 4.3-1.1M10 10a3 3 0 0 0 4 4"/></svg>',
    spark: '<svg viewBox="0 0 24 24"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6"/></svg>',
    focus: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg>',
    chat: '<svg viewBox="0 0 24 24"><path d="M4 5h16v11H8l-4 4z"/></svg>',
    mail: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="13" rx="2"/><path d="M4 7l8 6 8-6"/></svg>',
    lobby: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/></svg>',
  };
  const OPL = { boost: "上げる", suppress: "下げる", mute: "隠す", pin: "必ず重要", digest: "まとめ送り" };
  const srcIcon = (src) => src === "gmail" ? ICON.mail : src === "nlobby" ? ICON.lobby : ICON.chat;
  const srcBadge = (src) => '<span class="src-badge src-' + src + '">' + srcIcon(src) + h(SOURCE[src] || src) + "</span>";
  const srcBadges = (it) => (it.sources && it.sources.length ? it.sources : [it.source || "slack"]).map(srcBadge).join("");
  const srcName = (it) => (it.sources && it.sources.length ? it.sources : [it.source || "slack"]).map((x) => SOURCE[x] || x).join("＋");

  async function api(path, opts = {}) {
    const init = { method: opts.method || "GET", headers: {} };
    if (opts.body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.headers["X-Requested-With"] = "school-slack-site";
      init.body = JSON.stringify(opts.body);
    }
    let res;
    try {
      res = await fetch(path, init);
    } catch (e) {
      throw new Error("サーバーに接続できません。server.py が起動しているか確認してください。");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "エラー (" + res.status + ")");
    return data;
  }
  const post = (path, body) => api(path, { method: "POST", body });

  function toast(msg, kind = "") {
    const el = document.createElement("div");
    el.className = "toast " + kind;
    el.textContent = msg;
    $("#toasts").appendChild(el);
    setTimeout(() => el.remove(), kind === "error" ? 6000 : 3200);
  }

  // ---------- 日時 ----------
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  function fmtTime(iso, long) {
    if (!iso) return "—";
    const d = new Date(iso), now = new Date();
    const diff = (now - d) / 1000;
    const hm = pad(d.getHours()) + ":" + pad(d.getMinutes());
    if (!long) {
      if (diff < 60) return "たった今";
      if (diff < 3600) return Math.floor(diff / 60) + "分前";
      if (ymd(d) === ymd(now)) return "今日 " + hm;
      const y = new Date(now); y.setDate(y.getDate() - 1);
      if (ymd(d) === ymd(y)) return "昨日 " + hm;
    }
    return (d.getFullYear() !== now.getFullYear() ? d.getFullYear() + "/" : "") +
      (d.getMonth() + 1) + "/" + d.getDate() + "（" + WD[d.getDay()] + "）" + hm;
  }
  function daysUntil(due) {
    const t = new Date(ymd(new Date()) + "T00:00:00"), d = new Date(due + "T00:00:00");
    return Math.round((d - t) / 86400000);
  }
  function dueLabel(due) {
    const n = daysUntil(due);
    // v35: 締切は残り日数だけ（あと◯日／今日／◯日過ぎ）。正確な日付は詳細と title で見せる
    if (n < 0) return { text: Math.abs(n) + "日過ぎ", cls: "over" };
    if (n === 0) return { text: "今日", cls: "today" };
    return { text: "あと" + n + "日", cls: n <= 3 ? "soon" : "" };
  }
  function mdOf(due) { return due ? Number(due.slice(5, 7)) + "/" + Number(due.slice(8, 10)) : "?"; }
  // 判定理由（小さく表示）: 統合・まとめ・別表示の理由
  function whyOf(it) { return [it.dedup_reason, it.group_reason].filter(Boolean).join("／"); }
  function fmtAge(sec) {
    if (sec == null) return "—";
    if (sec < 60) return sec + "秒前";
    if (sec < 3600) return Math.floor(sec / 60) + "分前";
    if (sec < 86400) return Math.floor(sec / 3600) + "時間前";
    return Math.floor(sec / 86400) + "日前";
  }

  // ---------- ハイライト ----------
  function highlight(text, terms) {
    text = String(text || "");
    terms = (terms || []).filter(Boolean);
    if (!terms.length) return h(text);
    const re = new RegExp("(" + terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")", "gi");
    return text.split(re).map((part, i) => (i % 2 ? "<mark>" + h(part) + "</mark>" : h(part))).join("");
  }

  // ---------- ルーター ----------
  const routes = {};
  let current = { name: "", params: new URLSearchParams() };
  let leaveGuard = null;

  function parseHash() {
    const raw = location.hash.replace(/^#\/?/, "");
    const [name, qs] = raw.split("?");
    return { name: name || "dashboard", params: new URLSearchParams(qs || "") };
  }
  function go(name, params) {
    const qs = params && String(params) ? "?" + String(params) : "";
    location.hash = "#/" + name + qs;
  }
  let lastHash = location.hash;
  let routeCleanup = null; /* 画面を離れる時の後始末 */
  async function onRoute() {
    if (leaveGuard && !leaveGuard()) {
      history.replaceState(null, "", lastHash || "#/settings");
      return;
    }
    leaveGuard = null;
    if (routeCleanup) { try { routeCleanup(); } catch (e) { /* noop */ } routeCleanup = null; }
    if (!cfg) await loadCfg();
    lastHash = location.hash;
    closeDrawer();
    $("#tooltip").hidden = true;
    current = parseHash();
    if (!routes[current.name]) current.name = "dashboard";
    $$(".nav nav a").forEach((a) => a.classList.toggle("active", a.dataset.route === current.name));
    view.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
    try {
      await routes[current.name](current.params);
    } catch (e) {
      view.innerHTML = '<div class="card"><div class="empty">読み込みに失敗しました: ' + h(e.message) + "</div></div>";
    }
  }
  window.addEventListener("hashchange", onRoute);

  // ---------- サイト設定（画面の出し分けに使う） ----------
  let cfg = null;
  let allFacets = null;
  async function loadCfg() {
    try { cfg = (await api("./api/settings")).settings; } catch (e) { return null; }
    $$('[data-route="calendar"]').forEach((a) => (a.hidden = !cfg.extras.deadline_calendar.enabled));
    return cfg;
  }

  // ---------- 元のSlack投稿を開く（アプリ優先 → 開けなければWeb） ----------
  function openSlack(it) {
    const L = it.links || {};
    const mode = (cfg && cfg.links.open) || "app_first";
    if (!L.web && !L.app) { toast("この項目には元投稿へのリンクがありません（詳細を表示します）"); return openItem(it); }
    if (!it.read && list.items.includes(it)) setFlag([it.id], "read", true).catch(() => {});
    // ポップアップ警告は出さない: アプリ版はホスト（既定ブラウザ）経由、Web版は新しいタブ、
    // どちらも開けなければ詳細パネル（元投稿リンク付き）を静かに開く
    const openWeb = async () => {
      if (!L.web) return toast("Webのリンクがありません", "error");
      if (window.__TAURI__ && window.magnetHub?.openExternal) {
        try { if (await window.magnetHub.openExternal(L.web)) return; } catch (e) { /* 下へ */ }
        return openItem(it);
      }
      // "noopener" 指定の window.open は成功しても null を返す（＝誤ってブロック扱いになる）ため付けず、開いた後に切り離す
      let w = null;
      try { w = window.open(L.web, "_blank"); } catch (e) { w = null; }
      if (w) { try { w.opener = null; } catch (e) { /* 無視 */ } return; }
      openItem(it);
    };
    if (mode === "web" || !L.app) return openWeb();
    // slack:// を開く。アプリに切り替わるとこのページはフォーカスを失う（blur / hidden）。失わなければ Web に回す
    let left = false;
    const mark = () => (left = true);
    window.addEventListener("blur", mark, { once: true });
    document.addEventListener("visibilitychange", mark, { once: true });
    const a = document.createElement("a");
    a.href = L.app;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (it.mock) toast("モックデータのリンクは架空です（実データ接続後に本物の投稿へ飛びます）");
    if (mode === "app") return;
    setTimeout(() => {
      window.removeEventListener("blur", mark);
      document.removeEventListener("visibilitychange", mark);
      if (!left) openWeb();
    }, 1500);
  }
  window.__openSlack = openSlack; // E2E テスト用
  async function setFeedback(ids, vote) {
    const r = await post("./api/feedback", { ids, vote });
    list.items.forEach((it, i) => { if (ids.includes(it.id)) { it.feedback = vote; rerenderRow(i); } });
    const n = r.suggestions.length;
    $("#nav-sugg").textContent = n || "";
    if (vote && n) toast("判定の改善案が " + n + " 件あります（フィルター画面）", "ok");
    else if (vote) toast(vote > 0 ? "「要る」を記録しました。次から似た投稿が上がります" : "「要らない」を記録しました。次から似た投稿が下がります", "ok");
    return r;
  }

  // ---------- 共通の状態（ナビのバッジなど） ----------
  let knownLatest = null;
  async function refreshChrome() {
    try {
      const d = await api("./api/dashboard");
      const u = $("#nav-unread");
      u.textContent = d.today.unread || "";
      u.classList.toggle("hot", d.today.unread_high > 0);
      $("#nav-sugg").textContent = d.filter.suggestions || "";
      renderStatusChrome(d.status);
      renderOverridePill(d.filter.override);
      return d;
    } catch (e) {
      $("#mode-pill").innerHTML = '<span class="dot bad"></span>サーバー未接続';
      return null;
    }
  }
  function healthInfo(st) {
    if (st.mode === "mock") return { dot: "info", text: "モックデータ" };
    if (st.collecting) return { dot: "good", text: "収集中…" };
    const bad = (st.hub || []).filter((x) => x.enabled && x.state && x.state !== "ok" && x.state !== "pending");
    if (st.hub && bad.length === st.hub.filter((x) => x.enabled).length && bad.length) return { dot: "bad", text: "収集できていません" };
    if (bad.length) return { dot: "warn", text: "一部収集できていません" };
    return {
      running: { dot: "good", text: "監視中" },
      stale: { dot: "warn", text: "監視停止の疑い" },
      unknown: { dot: "warn", text: "監視状態不明" },
    }[st.health] || { dot: "", text: st.health };
  }
  function loginInfo(st) {
    const li = Object.assign({}, { logged_in: { dot: "good", text: "ログイン中" }, logged_out: { dot: "bad", text: "ログイン切れ" }, unknown: { dot: "", text: "不明" } }[st.login]);
    if (st.login_source === "mock") li.text += "（モック）";
    return li;
  }
  function renderStatusChrome(st) {
    const hi = healthInfo(st), li = loginInfo(st);
    $("#mode-pill").innerHTML = '<span class="dot ' + hi.dot + '"></span>' + h(hi.text);
    $("#mode-pill").title = st.mode === "mock" ? "ログイン前のため架空のモックデータを表示しています" : (st.hub || []).map((x) => x.label + "：" + (x.message || "")).join("\n");
    $("#nav-status").innerHTML =
      '<div class="nrow"><span class="dot ' + hi.dot + '"></span>' + h(hi.text) + "</div>" +
      // 収集できていないソースごとの理由（固定文・個人情報なし）
      (st.mode === "mock" ? "" : (st.hub || []).filter((x) => x.enabled && x.state && x.state !== "ok" && x.state !== "pending")
        .map((x) => '<div class="nrow"><span class="dot ' + (x.state === "login-required" ? "warn" : "bad") + '"></span>' + h(x.label + "：" + (x.message || x.state)) + "</div>").join("")) +
      '<div class="nrow"><span class="dot ' + li.dot + '"></span>Slack: ' + h(li.text) + "</div>" +
      '<div class="nrow">' + ICON.clock.replace("<svg", '<svg class="sm"') + "最終チェック " + h(st.last_check ? fmtTime(st.last_check) : "—") + "</div>";
  }

  function renderOverridePill(ov) {
    const pill = $("#ov-pill");
    if (!ov) { pill.hidden = true; return; }
    const until = new Date(ov.until);
    pill.hidden = false;
    pill.innerHTML = ICON.focus + '<span class="ov-t">' + h(ov.mode === "focus" ? "フォーカス中" : "一時プロファイル") + "</span>" +
      '<span class="ov-l">' + h(ov.label || "") + "</span><span class='muted'>〜" + h(fmtTime(ov.until).replace(/^今日 /, "")) + "</span>";
    pill.title = "一時的な絞り込み: " + (ov.label || "") + "（" + until.toLocaleString("ja-JP") + " まで）。クリックで変更・解除";
  }

  async function poll() {
    pollNotifications();
    if (document.hidden) return;
    try {
      const r = await api("./api/items?limit=20&sort=new");
      const latest = r.items.length ? r.items[0].created_at : null;
      if (knownLatest && latest && latest > knownLatest) {
        // 既読扱いの再通知（同じ締切の残り日数違いなど）では「新着」を出さない
        const n = r.items.filter((i) => i.created_at > knownLatest && !i.read).length;
        if (n) toast("新着 " + n + " 件", "ok");
        if (current.name === "dashboard" && $("#drawer").hidden) routes.dashboard(current.params);
        if (current.name === "inbox") showNewBanner();
      }
      if (latest) knownLatest = latest;
      refreshChrome();
    } catch (e) { /* 次の周期で再試行 */ }
  }
  function showNewBanner() {
    const b = $("#new-banner");
    if (b) b.hidden = false;
  }

  // ---------- 一覧（新着） ----------
  const list = { items: [], sel: new Set(), cursor: -1, terms: [], reload: null };

  function rowHTML(it, idx) {
    const tags = [];
    // 締切は3点表示（bf.when）に残り日数で出すので、そこに締切が無いときだけチップで出す（同じ日付を繰り返さない）
    if (it.deadline && !(it.brief && /^締切/.test(it.brief.when || ""))) {
      const dl = dueLabel(it.deadline.due);
      tags.push('<span class="chip dl ' + (dl.cls === "over" || dl.cls === "today" ? "over" : "") + '" title="' + h(it.deadline.due + "　「" + it.deadline.phrase + "」") + '">' +
        ICON.clock + "締切 " + h(dl.text) + "</span>");
    }
    if (it.update) tags.push('<span class="chip dl" title="似た連絡の再送で締切が変わりました">更新 締切 ' + h(mdOf(it.update.from)) + "→" + h(mdOf(it.update.to)) + "</span>");
    if (it.similar && it.similar.length) tags.push('<span class="chip merged" title="開くと各件の違い（日時・締切・送信元・変わった部分）を見られます">似た連絡 ' + it.similar.length + " 件</span>");
    if (it.dup_count) tags.push('<span class="chip" title="' + h(it.dedup_reason || "100%同じ連絡を1件に統合") + '">重複 ' + it.dup_count + " 件を統合</span>");
    if (it.is_mention) tags.push('<span class="chip' + (it.mention_type === "broadcast" ? " bc" : "") + '">' + ICON.at + (it.mention_type === "broadcast" ? "一斉メンション" : "メンション") + "</span>");
    if (it.rescued) tags.push('<span class="chip rescued" title="メンションなしですが、フィルターが興味に合うと判定して上げました">' + ICON.spark + "拾い上げ</span>");
    if (it.demoted) tags.push('<span class="chip demoted" title="メンション付きですが、フィルターが下げました">抑制</span>');
    if (it.hidden) tags.push('<span class="chip hid">' + ICON.eyeoff + h(it.hidden.label) + "</span>");
    if (it.hold && it.notify) tags.push('<span class="chip" title="通知はまとめて送ります">まとめ送り</span>');
    if (it.joined === false) tags.push('<span class="chip">未参加チャンネル</span>');
    if (it.excluded) tags.push('<span class="chip">除外チャンネル</span>');
    if (it.sources && it.sources.length > 1) tags.push('<span class="chip merged" title="同じ連絡が複数の連絡網に来たため1件に束ねています">' + ICON.spark + "名寄せ済み（" + h(srcName(it)) + "）</span>");
    // 一覧は長さに関わらず要点（端末内で作成した it.summary）。全文は詳細で読める。要点が本文と同じ短文はチップなし。検索語が要約から漏れるときは本文のまま。
    const full = it.body || it.title || "";
    const lost = (list.terms || []).some((t) => t && full.toLowerCase().includes(String(t).toLowerCase()) && !String(it.summary || "").toLowerCase().includes(String(t).toLowerCase()));
    const body = it.summary && !lost ? it.summary : full;
    // v14: 一覧は3点（何の連絡か／締切・日時／すること）。記号なし。検索語が漏れるときは従来どおり本文
    const bf = it.brief && !lost ? it.brief : null;
    if (bf || body !== full) tags.push('<span class="chip" title="要点だけ表示しています。開くと全文を読めます">要約</span>');
    return (
      '<li class="row' + (it.read ? "" : " unread") + (it.hidden ? " is-hidden" : "") + (list.sel.has(it.id) ? " selected" : "") + (idx === list.cursor ? " cursor" : "") +
      '" data-idx="' + idx + '" data-id="' + h(it.id) + '" title="' + h(clickDetail() ? "クリックで詳細" : "クリックで元の連絡を開く") + '">' +
      '<div class="cb"><input type="checkbox" aria-label="選択" ' + (list.sel.has(it.id) ? "checked" : "") + "></div>" +
      '<div class="lv"><span class="badge lv-' + lvOf(it) + '" title="スコア ' + it.score + '">' + LEVEL[lvOf(it)] + "</span></div>" +
      '<div class="main-col">' +
      '<div class="meta"><span class="badge lv-' + lvOf(it) + ' hide-lg">' + LEVEL[lvOf(it)] + "</span>" +
      srcBadges(it) +
      '<span class="kind">' + h(it.kind_label) + "</span>" +
      (it.channel && !it.is_dm ? '<span class="ch">#' + highlight(it.channel, list.terms) + "</span>" : "") +
      (it.category ? '<span class="cat">' + highlight(it.category, list.terms) + "</span>" : "") +
      (it.sender ? '<span class="who">' + highlight(it.sender, list.terms) + "</span>" : "") + "</div>" +
      ((it.title && it.title[0] !== "#" && ((it.source && it.source !== "slack") || (it.sources && it.sources.length > 1)))
        ? '<div class="item-title">' + highlight(it.title, list.terms) + "</div>" : "") +
      (bf ? '<div class="body brief"><b class="bf-what">' + highlight(bf.what, list.terms) + "</b>" +
        (bf.when ? '<span class="bf-when' + (bf.expired ? " over" : "") + '" title="' + h(bf.exact || "") + '">' + h(bf.when) + "</span>" : "") +
        '<span class="bf-todo">' + h(bf.todo) + "</span></div>"
        : '<div class="body">' + highlight(body, list.terms) + "</div>") +
      (tags.length ? '<div class="tags">' + tags.join("") + "</div>" : "") +
      (whyOf(it) ? '<div class="small muted why">' + h(whyOf(it)) + "</div>" : "") +
      "</div>" +
      '<div class="side"><span class="nowrap" title="' + h(fmtTime(it.created_at, true)) + '">' + h(fmtTime(it.created_at)) + "</span>" +
      '<div class="acts">' +
      '<button class="btn ghost icon sm star' + (it.starred ? " on" : "") + '" data-act="star" title="スター (f)">' + ICON.star + "</button>" +
      '<button class="btn ghost icon sm" data-act="read" title="' + (it.read ? "未読に戻す" : "既読にする") + ' (e)">' + (it.read ? ICON.dot : ICON.check) + "</button>" +
      '<button class="btn ghost icon sm fb-up' + (it.feedback > 0 ? " on" : "") + '" data-act="up" title="要る（判定を学習） (+)" aria-label="要る">' + ICON.up + "</button>" +
      '<button class="btn ghost icon sm fb-down' + (it.feedback < 0 ? " on" : "") + '" data-act="down" title="要らない（判定を学習） (-)" aria-label="要らない">' + ICON.down + "</button>" +
      (clickDetail()
        ? '<button class="btn ghost icon sm" data-act="slack" title="元の連絡を開く (o)" aria-label="元の連絡を開く">' + ICON.ext + "</button>"
        : '<button class="btn ghost icon sm" data-act="detail" title="詳細・判定の内訳 (i)" aria-label="詳細">' + ICON.info + "</button>") +
      "</div></div></li>"
    );
  }

  const clickDetail = () => cfg && cfg.links.click === "detail";

  function renderList(root, items, terms) {
    list.items = items;
    list.terms = terms || [];
    list.sel = new Set([...list.sel].filter((id) => items.some((i) => i.id === id)));
    if (list.cursor >= items.length) list.cursor = items.length - 1;
    root.innerHTML = items.length
      ? '<ul class="list">' + items.map(rowHTML).join("") + "</ul>"
      : '<div class="empty">該当する項目はありません</div>';
    updateSelInfo();
  }
  function rerenderRow(idx) {
    const li = $('.row[data-idx="' + idx + '"]', view);
    if (!li) return;
    const tmp = document.createElement("ul");
    tmp.innerHTML = rowHTML(list.items[idx], idx);
    li.replaceWith(tmp.firstChild);
  }
  function updateSelInfo() {
    const info = $("#sel-info");
    if (!info) return;
    const n = list.sel.size;
    info.textContent = n ? n + " 件選択中" : list.items.length + " 件表示";
    $$("[data-bulk]", view).forEach((b) => (b.disabled = !n));
    const all = $("#sel-all");
    if (all) {
      all.checked = n > 0 && n === list.items.length;
      all.indeterminate = n > 0 && n < list.items.length;
    }
  }
  function setCursor(idx, scroll = true) {
    if (!list.items.length) return;
    idx = Math.max(0, Math.min(list.items.length - 1, idx));
    $$(".row.cursor", view).forEach((r) => r.classList.remove("cursor"));
    list.cursor = idx;
    const li = $('.row[data-idx="' + idx + '"]', view);
    if (li) {
      li.classList.add("cursor");
      if (scroll) li.scrollIntoView({ block: "nearest" });
    }
  }

  async function setFlag(ids, flag, value) {
    await post("./api/items/" + (flag === "read" ? "read" : "star"), { ids, value });
    list.items.forEach((it, i) => {
      if (ids.includes(it.id)) {
        it[flag === "read" ? "read" : "starred"] = value;
        rerenderRow(i);
      }
    });
    if (flag === "read" || flag === "star") dashDirty = true;
    await refreshChrome();
    redrawDashboardIfIdle();
  }
  // ダッシュボードの数字（未読KPI・ソース別未読・重要リスト）を既読操作のたびに描き直す
  let dashDirty = false;
  function redrawDashboardIfIdle() {
    if (!dashDirty || current.name !== "dashboard" || !$("#drawer").hidden) return;
    dashDirty = false;
    routes.dashboard(current.params);
  }

  function bindList(root) {
    root.addEventListener("click", async (ev) => {
      const li = ev.target.closest(".row");
      if (!li) return;
      const idx = +li.dataset.idx, it = list.items[idx];
      const act = ev.target.closest("[data-act]");
      if (ev.target.matches("input[type=checkbox]")) {
        toggleSel(it.id, ev.target.checked, idx, ev.shiftKey);
        return;
      }
      try {
        if (act) {
          ev.stopPropagation();
          if (act.dataset.act === "star") await setFlag([it.id], "star", !it.starred);
          if (act.dataset.act === "read") await setFlag([it.id], "read", !it.read);
          if (act.dataset.act === "up") await setFeedback([it.id], it.feedback > 0 ? 0 : 1);
          if (act.dataset.act === "down") await setFeedback([it.id], it.feedback < 0 ? 0 : -1);
          if (act.dataset.act === "detail") { setCursor(idx, false); openItem(it); }
          if (act.dataset.act === "slack") openSlack(it);
          return;
        }
        if (ev.target.closest("a")) return;
        // 右側の操作列（時刻・ボタン・その周囲）は丸ごと「飛ばない」領域。
        // ボタンの隙間・時刻表示・余白を押しても元の投稿へ飛ばない（誤爆防止の仕様）
        if (ev.target.closest(".side")) return;
        setCursor(idx, false);
        if (clickDetail()) openItem(it); else openSlack(it);
      } catch (e) { toast(e.message, "error"); }
    });
  }
  let lastSelIdx = null;
  function toggleSel(id, on, idx, range) {
    const ids = range && lastSelIdx != null
      ? list.items.slice(Math.min(lastSelIdx, idx), Math.max(lastSelIdx, idx) + 1).map((i) => i.id)
      : [id];
    ids.forEach((x) => (on ? list.sel.add(x) : list.sel.delete(x)));
    lastSelIdx = idx;
    $$(".row", view).forEach((r) => {
      const s = list.sel.has(r.dataset.id);
      r.classList.toggle("selected", s);
      $("input[type=checkbox]", r).checked = s;
    });
    updateSelInfo();
  }

  function listToolbar(extra) {
    return (
      '<div class="listbar">' +
      '<input type="checkbox" id="sel-all" aria-label="すべて選択" title="すべて選択 (shift+a)">' +
      '<span class="sel-info" id="sel-info"></span>' +
      '<button class="btn sm" data-bulk="read" disabled>' + ICON.check + "既読</button>" +
      '<button class="btn sm" data-bulk="unread" disabled>未読に戻す</button>' +
      '<button class="btn sm" data-bulk="star" disabled>' + ICON.star + "スター</button>" +
      '<button class="btn sm" data-bulk="up" disabled title="要る">' + ICON.up + "要る</button>" +
      '<button class="btn sm" data-bulk="down" disabled title="要らない">' + ICON.down + "要らない</button>" +
      '<span class="spacer"></span>' + (extra || "") + "</div>"
    );
  }
  function bindToolbar(root) {
    $("#sel-all", root).addEventListener("change", (e) => {
      list.sel = e.target.checked ? new Set(list.items.map((i) => i.id)) : new Set();
      $$(".row", view).forEach((r) => {
        r.classList.toggle("selected", e.target.checked);
        $("input[type=checkbox]", r).checked = e.target.checked;
      });
      updateSelInfo();
    });
    $$("[data-bulk]", root).forEach((b) =>
      b.addEventListener("click", async () => {
        const ids = [...list.sel];
        try {
          if (b.dataset.bulk === "read") await setFlag(ids, "read", true);
          if (b.dataset.bulk === "unread") await setFlag(ids, "read", false);
          if (b.dataset.bulk === "star") await setFlag(ids, "star", true);
          if (b.dataset.bulk === "up" || b.dataset.bulk === "down") return await setFeedback(ids, b.dataset.bulk === "up" ? 1 : -1);
          toast(ids.length + " 件を更新しました", "ok");
        } catch (e) { toast(e.message, "error"); }
      })
    );
  }

  // ---------- 詳細ドロワー ----------
  function openItem(it) {
    const panel = $("#drawer .drawer-panel");
    const dl = it.deadline ? dueLabel(it.deadline.due) : null;
    const bd = it.score_breakdown || [];
    const total = bd.reduce((a, b) => a + b.value, 0);
    panel.innerHTML =
      "<header>" +
      '<span class="badge lv-' + lvOf(it) + '" title="スコア ' + it.score + '">' + LEVEL[lvOf(it)] + "</span>" + srcBadges(it) +
      '<h2 id="drawer-title">' + h(it.is_dm ? "DM: " + (it.sender || it.channel) : (it.channel ? "#" + it.channel : (it.title || it.kind_label))) + "</h2>" +
      '<button class="btn ghost icon" data-close title="閉じる (Esc)" aria-label="閉じる">' + ICON.x + "</button></header>" +
      '<div class="content">' +
      '<div class="msg-body">' + highlight(it.body || it.title || "（本文なし）", list.terms) + "</div>" +
      '<dl class="kv">' +
      "<dt>連絡網</dt><dd>" + srcBadges(it) + (it.sources && it.sources.length > 1 ? ' <span class="small muted">同じ連絡を名寄せして1件に束ねています</span>' : "") + "</dd>" +
      "<dt>種類</dt><dd>" + h(it.kind_label) + (it.mentions ? "（メンション " + it.mentions + "）" : "") + "</dd>" +
      "<dt>送信者</dt><dd>" + h(it.sender || "—") + "</dd>" +
      "<dt>" + (it.source === "slack" || !it.source ? "チャンネル" : "カテゴリ") + "</dt><dd>" + h(it.channel ? (it.is_dm ? it.channel : "#" + it.channel) : (it.category || "—")) + "</dd>" +
      "<dt>検知日時</dt><dd>" + h(fmtTime(it.created_at, true)) + "</dd>" +
      "<dt>" + (it.source === "gmail" ? "件名" : "タイトル") + "</dt><dd>" + h(it.title || "—") + "</dd>" +
      (it.merged && it.merged.length > 1
        ? "<dt>名寄せ元</dt><dd>" + it.merged.map((m) => '<div class="merged-src">' + srcBadge(m.source) + " " + h(m.title || m.channel || "") + ' <span class="small muted">' + h(fmtTime(m.created_at)) + "</span></div>").join("") + "</dd>" : "") +
      (it.similar && it.similar.length
        ? "<dt>似た連絡</dt><dd>" + it.similar.map((m) => '<div class="merged-src">' + srcBadge(m.source || "slack") + " " + h(m.sender || m.channel || "") +
            ' <span class="small muted">' + h(fmtTime(m.created_at, true)) + "</span>" +
            (m.due ? ' <span class="chip dl">締切 ' + h(m.due) + "・" + h(dueLabel(m.due).text) + "</span>" : "") +
            (m.diff ? '<div class="small">違い: ' + h(m.diff) + "</div>" : '<div class="small muted">本文の違いなし</div>') + "</div>").join("") + "</dd>" : "") +
      (whyOf(it) ? "<dt>判定理由</dt><dd class=\"small\">" + h(whyOf(it)) + (it.update ? "<div>旧締切 " + h(it.update.from) + " → 新締切 " + h(it.update.to) + "</div>" : "") + "</dd>" : "") +
      "<dt>締切</dt><dd>" + (dl ? h(it.deadline.due) + '　<span class="chip dl ' + (dl.cls === "over" || dl.cls === "today" ? "over" : "") + '">' + h(dl.text) + '</span><div class="small muted">「' + h(it.deadline.phrase) + "」から推定</div>" : it.deadline_past ? '<span class="muted">' + h(it.deadline_past.due) + " に終了（過ぎた締切は締切一覧・朝まとめ・締切順に出しません）</span>" : "—") + "</dd>" +
      (it.reason ? "<dt>監視側の理由</dt><dd>" + h(it.reason) + "</dd>" : "") +
      "<dt>フィルター</dt><dd>" + h(it.filter.profile) + (it.filter.matched.length
        ? '<div class="matched">' + it.filter.matched.map((m) => '<span class="chip op-' + m.op + '">' + h(m.name) + "・" + h(OPL[m.op]) + "</span>").join("") + "</div>"
        : '<div class="small muted">当たったブロックはありません</div>') + "</dd>" +
      (it.hidden ? "<dt>表示</dt><dd>" + ICON.eyeoff.replace("<svg", '<svg class="sm"') + " " + h(it.hidden.label) + "</dd>" : "") +
      "<dt>通知</dt><dd>" + (it.notify ? (it.hold ? "まとめ送り（" + h(it.hold) + "）" : "通知対象") : '<span class="muted">通知対象外（スコア・種類・おやすみ時間・ミュートによる）</span>') + "</dd>" +
      "<dt>元の連絡</dt><dd>" + (it.links && it.links.web ? '<a href="' + h(it.links.web) + '" target="_blank" rel="noopener" class="mono">' + h(it.links.web) + "</a>" + (it.mock ? '<div class="small muted">モックのため架空のリンク</div>' : "") : '<span class="muted">リンクなし</span>') + "</dd>" +
      '<dt>ID</dt><dd class="mono">' + h(it.id) + "</dd>" +
      "</dl>" +
      '<div><div class="small muted">スコアの内訳</div><table class="breakdown">' +
      bd.map((b, i) => "<tr><td>" + h(b.label) + '</td><td class="' + (i && b.value > 0 ? "pos" : i && b.value < 0 ? "neg" : "") + '">' + (i && b.value > 0 ? "+" : "") + b.value + "</td></tr>").join("") +
      '<tr class="total"><td>合計（0〜100に丸め）</td><td>' + it.score + (total !== it.score ? ' <span class="muted small">(' + total + ")</span>" : "") + "</td></tr></table></div>" +
      "</div>" +
      '<div class="fb-box"><span class="small muted">この投稿は</span>' +
      '<button class="btn sm fb-up' + (it.feedback > 0 ? " on" : "") + '" data-d="up">' + ICON.up + "要る</button>" +
      '<button class="btn sm fb-down' + (it.feedback < 0 ? " on" : "") + '" data-d="down">' + ICON.down + "要らない</button>" +
      '<span class="small muted">→ 判定に反映（チャンネル・送信者ごとに学習）</span></div>' +
      "</div>" +
      "<footer>" +
      ((it.links && (it.links.web || it.links.app)) ? '<button class="btn primary" data-d="slack">' + ICON.ext + h(srcName(it)) + "で開く</button>" : "") +
      '<button class="btn" data-d="read">' + (it.read ? "未読に戻す" : ICON.check + "既読にする") + "</button>" +
      '<button class="btn" data-d="star">' + ICON.star + (it.starred ? "スターを外す" : "スター") + "</button>" +
      "</footer>";
    $("#drawer").classList.remove("closing"); $("#drawer").hidden = false;
    $("[data-close]", panel).focus();
    panel.onclick = async (ev) => {
      const b = ev.target.closest("[data-d]");
      if (!b) return;
      const idx = list.items.findIndex((x) => x.id === it.id);
      try {
        if (b.dataset.d === "slack") return openSlack(it);
        if (b.dataset.d === "up" || b.dataset.d === "down") {
          const v = b.dataset.d === "up" ? (it.feedback > 0 ? 0 : 1) : (it.feedback < 0 ? 0 : -1);
          await setFeedback([it.id], v);
          it.feedback = v;
        }
        if (b.dataset.d === "read") await setFlag([it.id], "read", !it.read);
        if (b.dataset.d === "star") await setFlag([it.id], "star", !it.starred);
        openItem(idx >= 0 ? list.items[idx] : it);
      } catch (e) { toast(e.message, "error"); }
    };
    // 開いたら既読に（未読のときだけ）
    if (!it.read) {
      it.read = true; // ダッシュボード側の項目（list.items 外）も既読表示に
      setFlag([it.id], "read", true).then(() => { if (!$("#drawer").hidden) openItem(it); }).catch((e) => { it.read = false; toast(e.message, "error"); });
    }
  }
  function closeDrawer() { const d = $("#drawer"); if (d.hidden || d.classList.contains("closing")) return; d.classList.add("closing"); setTimeout(() => { d.hidden = true; d.classList.remove("closing"); redrawDashboardIfIdle(); }, 290); }
  function openModal(html, onOpen) {
    const p = $("#modal .modal-panel");
    p.innerHTML = html;
    $("#modal").classList.remove("closing"); $("#modal").hidden = false;
    if (onOpen) onOpen(p);
  }
  function closeModal() { const m = $("#modal"); if (m.hidden || m.classList.contains("closing")) return; m.classList.add("closing"); setTimeout(() => { m.hidden = true; m.classList.remove("closing"); }, 270); }
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) {
      if (e.target.closest("#modal")) closeModal(); else closeDrawer();
    }
  });

  // ---------- ダッシュボード ----------
  routes.dashboard = async () => {
    const d = await api("./api/dashboard");
    const t = d.today, st = d.status;
    const kpi = (k, v, sub, href, alert) =>
      '<a class="card kpi' + (alert ? " alert" : "") + '" href="' + href + '"><span class="k">' + k + '</span><span class="v">' + v + '</span><span class="d">' + sub + "</span></a>";
    const max = Math.max(1, ...d.days.map((x) => x.high + x.medium + x.low));
    const step = max <= 4 ? 1 : Math.ceil(max / 4);
    const top = step * Math.ceil(max / step);
    const todayStr = ymd(new Date());
    const hi = healthInfo(st), li = loginInfo(st);

    view.innerHTML =
      '<div class="page-head"><div><h1>ダッシュボード</h1><p>' + h(fmtTime(d.now, true)) + " 時点</p></div>" +
      '<div class="actions"><a class="btn" href="#/inbox?f=unread">未読を見る</a><a class="btn primary" href="#/inbox?f=high">重要な新着</a></div></div>' +
      '<div class="kpis">' +
      kpi("今日の重要", t.high, "今日の新着 " + t.total + " 件中", "#/inbox?f=high", t.high > 0) +
      kpi("今日の新着", t.total, "中 " + t.medium + " 件", "#/inbox?f=all", false) +
      kpi("未読の重要", t.unread_high, "未読 " + t.unread + " 件中", "#/inbox?f=high", t.unread_high > 0) +
      kpi("未読メンション", t.mentions_unread, "自分宛て", "#/inbox?f=mention", false) +
      kpi("未読DM", t.dm_unread, "ダイレクトメッセージ", "#/inbox?f=dm", false) +
      "</div>" +
      '<section class="card src-card"><div class="card-h"><h2>3つの連絡網</h2><span class="muted small">Slack・Gmail・N Lobby を同じ学校アカウントで収集' +
      ((d.sources && d.sources.merged) ? "／名寄せ済み " + d.sources.merged + " 件" : "") + '</span></div><div class="card-b"><div class="src-grid">' +
      SOURCE_KEYS.map((src) => {
        const c = ((d.sources && d.sources.by_source) || []).find((x) => x.source === src) || { unread: 0, total: 0, high: 0, enabled: true };
        const hubSt = ((st.hub) || []).find((x) => x.source === src) || {};
        const last = c.latest || (hubSt.queue && hubSt.queue.mtime) || "";
        return '<a class="src-stat src-' + src + (c.enabled === false ? " off" : "") + '" href="#/inbox?f=all&source=' + src + '">' +
          '<span class="src-stat-h">' + srcBadge(src) + '<span class="src-state">' + h(hubSt.state === "ok" ? "収集中" : hubSt.state === "login-required" ? "要ログイン" : hubSt.state === "failed" ? "取得失敗" : hubSt.state === "unavailable" ? "取得不可" : hubSt.state === "off" || c.enabled === false ? "停止中" : "準備中") + "</span></span>" +
          '<span class="src-stat-v">' + c.unread + '<small> 未読</small></span>' +
          '<span class="src-stat-d">全 ' + c.total + " 件・重要 " + c.high + " 件</span>" +
          '<span class="src-stat-d">最終取得 ' + h(last ? fmtTime(last) : (st.mode === "mock" ? "モックデータ" : "—")) + "</span>" +
          (hubSt.message && hubSt.state !== "ok" ? '<span class="src-stat-d">' + h(hubSt.message) + "</span>" : "") +
          (hubSt.state === "login-required" && window.magnetHub && window.magnetHub.openLogin ? '<button class="btn sm primary" type="button" data-login="' + h(src) + '">' + h(SOURCE[src] || src) + "にログイン</button>" : "") +
          // 取得失敗（想定外ページ・読み取り失敗・時間切れ）はセッション切れのこともあるので、再ログインの導線も出す
          (hubSt.state === "failed" && ["host", "extract", "timeout", "unknown"].includes(hubSt.reason) && window.magnetHub && window.magnetHub.openLogin ? '<button class="btn sm" type="button" data-login="' + h(src) + '">' + h(SOURCE[src] || src) + "に再ログイン</button>" : "") +
          "</a>";
      }).join("") +
      "</div></div></section>" +
      '<div class="grid2">' +
      '<section class="card"><div class="card-h"><h2>締切っぽい連絡</h2><span class="muted small">本文の日付表現から推定</span><div class="right"><a class="small" href="#/inbox?f=deadline&sort=deadline">すべて</a></div></div>' +
      '<div class="card-b flush">' +
      (d.deadlines.length
        ? '<ul class="dl-list">' + d.deadlines.slice(0, 8).map((it) => {
            const dl = dueLabel(it.deadline.due), dd = new Date(it.deadline.due + "T00:00:00");
            return '<li data-id="' + h(it.id) + '"><div class="dl-date ' + dl.cls + '" title="' + h(it.deadline.due) + '"><b>' + h(dl.text) + "</b><small>" + (dd.getMonth() + 1) + "/" + dd.getDate() + "（" + WD[dd.getDay()] + "）</small></div>" +
              '<div class="dl-text"><div class="t">' + h(it.brief ? [it.brief.what, it.brief.todo].filter(Boolean).join("｜") : it.summary || it.body || it.title) + '</div><div class="m">' + srcBadges(it) + " " + h(it.is_dm ? "DM " + it.sender : it.channel ? "#" + it.channel + (it.sender ? "　" + it.sender : "") : (it.category ? it.category + "　" : "") + (it.sender || "")) + "</div></div>" +
              '<span class="badge lv-' + lvOf(it) + '">' + LEVEL[lvOf(it)] + "</span></li>";
          }).join("") + "</ul>"
        : '<div class="empty">締切らしき投稿はありません</div>') +
      "</div></section>" +
      '<section class="card"><div class="card-h"><h2>直近7日の新着（重要度別）</h2></div><div class="card-b">' +
      '<div class="legend"><span><i class="l-high"></i>高</span><span><i class="l-medium"></i>中</span><span><i class="l-low"></i>低</span></div>' +
      '<div class="chart" role="img" aria-label="直近7日の重要度別新着件数">' +
      '<div class="yaxis num">' + [top, top / 2, 0].map((v) => "<span>" + (Number.isInteger(v) ? v : "") + "</span>").join("") + "</div>" +
      '<div class="plot">' + [0, 0.5].map((p) => '<div class="gridline" data-top="' + p + '"></div>').join("") +
      d.days.map((x, i) => {
        const dd = new Date(x.date + "T00:00:00");
        return '<div class="col" data-i="' + i + '"><div class="track"><div class="stack">' +
          ["low", "medium", "high"].filter((k) => x[k]).map((k) => '<div class="seg-' + k + '" data-h="' + (x[k] / top) + '"></div>').join("") +
          '</div></div><div class="xl' + (x.date === todayStr ? " today" : "") + '">' + (x.date === todayStr ? "今日" : (dd.getMonth() + 1) + "/" + dd.getDate()) + "</div></div>";
      }).join("") + "</div></div>" +
      '<table class="sr"><caption>日別件数</caption><tr><th>日付</th><th>高</th><th>中</th><th>低</th></tr>' +
      d.days.map((x) => "<tr><td>" + x.date + "</td><td>" + x.high + "</td><td>" + x.medium + "</td><td>" + x.low + "</td></tr>").join("") + "</table>" +
      "</div></section></div>" +
      '<div class="grid2">' +
      '<section class="card"><div class="card-h"><h2>チャンネル・カテゴリ別の新着</h2><div class="right"><span class="muted small">未読の多い順</span></div></div><div class="card-b flush">' +
      (d.channels.length
        ? '<table class="tbl"><thead><tr><th>チャンネル / カテゴリ</th><th class="r">未読</th><th class="r">今日</th><th class="r hide-sm">重要</th><th class="r hide-sm">合計</th><th class="hide-sm">最新</th></tr></thead><tbody>' +
          d.channels.slice(0, 12).map((c) =>
            '<tr class="link" data-ch="' + h(c.source === "slack" && !c.is_dm ? c.name : "") + '" data-src="' + h(c.source || "slack") + '" data-sender="' + h(c.is_dm ? c.name.replace(/^DM: /, "") : "") + '"><td>' + srcBadge(c.source || "slack") + " " + h(c.is_dm || c.source !== "slack" ? c.name : "#" + c.name) + '</td><td class="r num">' + (c.unread ? "<b>" + c.unread + "</b>" : '<span class="muted">0</span>') +
            '</td><td class="r num">' + c.today + '</td><td class="r num hide-sm">' + c.high + '</td><td class="r num hide-sm">' + c.total + '</td><td class="muted small nowrap hide-sm">' + h(fmtTime(c.latest)) + "</td></tr>").join("") +
          "</tbody></table>"
        : '<div class="empty">データがありません</div>') +
      "</div></section>" +
      '<section class="card"><div class="card-h"><h2>未読の重要な新着</h2><div class="right"><a class="small" href="#/inbox?f=high">すべて</a></div></div><div class="card-b flush" id="dash-imp"></div></section>' +
      "</div>" +
      '<section class="card"><div class="card-h"><h2>監視状態</h2><div class="right"><a class="small" href="#/status">詳細</a></div></div><div class="card-b"><div class="status-grid">' +
      '<div class="stat"><div class="k">収集（アプリ内）</div><div class="v"><span class="dot ' + hi.dot + '"></span>' + h(hi.text) + "</div></div>" +
      '<div class="stat"><div class="k">Slackログイン</div><div class="v"><span class="dot ' + li.dot + '"></span>' + h(li.text) + "</div></div>" +
      '<div class="stat"><div class="k">最終チェック</div><div class="v">' + h(st.last_check ? fmtTime(st.last_check) : "—") + "</div></div>" +
      '<div class="stat"><div class="k">重要度判定</div><div class="v">端末内ルール＋ローカルAI</div><div class="d">外部送信なし</div></div>' +
      "</div></div></section>";

    // 棒の高さ（CSP のため style 属性ではなく CSSOM で）
    const plot = $(".chart .plot", view);
    const trackH = $(".chart .track", view) ? $(".chart .track", view).clientHeight : 150;
    $$(".chart [data-h]", view).forEach((el) => (el.style.height = Math.max(2, +el.dataset.h * trackH - 2) + "px"));
    $$(".chart .gridline", view).forEach((g) => (g.style.top = (+g.dataset.top * trackH) + "px"));
    // ホバーのツールチップ
    const tip = $("#tooltip");
    $$(".chart .col", view).forEach((col) => {
      const x = d.days[+col.dataset.i];
      col.addEventListener("mousemove", (e) => {
        tip.innerHTML = '<div class="tt-h">' + h(fmtTime(x.date + "T12:00:00", true).replace(/\d+:\d+$/, "")) + "</div>" +
          [["要対応", x.high], ["確認", x.medium], ["参考", x.low], ["合計", x.high + x.medium + x.low]].map((r) => '<div class="tt-r"><span>' + r[0] + "</span><b>" + r[1] + "</b></div>").join("");
        tip.hidden = false;
        tip.style.left = Math.min(innerWidth - 160, e.clientX + 14) + "px";
        tip.style.top = e.clientY + 14 + "px";
      });
      col.addEventListener("mouseleave", () => (tip.hidden = true));
    });
    plot && plot.setAttribute("data-ready", "1");

    const imp = $("#dash-imp", view);
    list.sel.clear();
    list.cursor = -1;
    renderList(imp, d.important_unread, []);
    bindList(imp);
    $$(".dl-list li", view).forEach((li) => li.addEventListener("click", () => {
      const it = d.deadlines.find((i) => i.id === li.dataset.id) || d.important_unread.find((i) => i.id === li.dataset.id);
      if (it) openItem(it); else go("inbox", new URLSearchParams({ f: "deadline", sort: "deadline" }));
    }));
    $$(".tbl tr.link", view).forEach((tr) => tr.addEventListener("click", () => {
      go("inbox", new URLSearchParams({ f: tr.dataset.sender ? "dm" : "all", ...(tr.dataset.src ? { source: tr.dataset.src } : {}) }));
    }));
  };

  // ---------- 新着 ----------
  // v40: 「重要」を先頭に（「すべて」と入れ替え）。件数・選択状態・キーボード操作は配列順に従う
  const QUICK = [
    ["high", "重要", { level: "high" }],
    ["unread", "未読", { unread_only: "1" }],
    ["all", "すべて", {}],
    ["mention", "メンション", { mentions_only: "1" }],
    ["dm", "DM", { dm_only: "1" }],
    ["deadline", "締切あり", { has_deadline: "1" }],
    ["starred", "スター", { starred_only: "1" }],
  ];
  let tabFocus = null; // キーボードでタブを移った時、描き直し後もそのタブにフォーカスを戻す
  routes.inbox = async (params) => {
    const f = params.get("f") || "unread";
    const src = SOURCE_KEYS.includes(params.get("source")) ? params.get("source") : "";
    const sort = params.get("sort") || "new";
    const page = Math.max(0, +(params.get("page") || 0));
    const size = 50;
    // 不明な f は「すべて」扱い（先頭＝重要に化けて件数が減ったように見えないように）
    const base = Object.assign({}, (QUICK.find((x) => x[0] === f) || QUICK.find((x) => x[0] === "all"))[2]);
    const q = new URLSearchParams(Object.assign({}, base, src ? { source: src } : {}, { sort, limit: size, offset: page * size }));
    const [r, counts, srcCounts] = await Promise.all([
      api("./api/items?" + q),
      Promise.all(QUICK.map((x) => api("./api/items?" + new URLSearchParams(Object.assign({ limit: 1 }, x[2], src ? { source: src } : {}))).then((y) => y.total))),
      Promise.all(["", ...SOURCE_KEYS].map((x) => api("./api/items?" + new URLSearchParams(Object.assign({ limit: 1 }, base, x ? { source: x } : {}))).then((y) => y.total))),
    ]);
    view.innerHTML =
      '<div class="page-head"><div><h1>新着</h1><p>Slack・Gmail・N Lobby の3つの連絡網をまとめて表示。開くと既読になります。</p></div>' +
      '<div class="actions"><button class="btn primary" id="read-all">' + ICON.check + '一括既読（未読を全部消す）</button></div></div>' +
      '<div class="seg" id="quick" role="tablist" aria-label="絞り込み">' +
      QUICK.map((x, i) => '<button role="tab" data-f="' + x[0] + '" class="' + (x[0] === f ? "on" : "") + '" aria-selected="' + (x[0] === f) + '" tabindex="' + (x[0] === f ? 0 : -1) + '">' + x[1] + '<em class="count">' + counts[i] + "</em></button>").join("") +
      "</div>" +
      '<div class="seg src-tabs" id="src-tabs" role="tablist" aria-label="連絡網で絞り込み">' +
      [["", "すべての連絡網"], ...SOURCE_KEYS.map((x) => [x, SOURCE[x]])].map(([x, label], i) =>
        '<button role="tab" data-src="' + x + '" class="' + (x === src ? "on" : "") + '" aria-selected="' + (x === src) + '">' +
        (x ? srcIcon(x) : "") + label + '<em class="count">' + srcCounts[i] + "</em></button>").join("") +
      "</div>" +
      '<div class="card" id="inbox-card">' +
      listToolbar('<select id="sort" aria-label="並び順"><option value="new">新しい順</option><option value="score">重要度順</option><option value="deadline">締切が近い順</option><option value="old">古い順</option></select>') +
      '<div id="new-banner" class="note" hidden>新着があります。<a href="#" id="reload-link">更新する</a></div>' +
      '<div id="list-root"></div>' +
      '<div class="pager"><span>' + r.total + " 件中 " + (r.total ? page * size + 1 : 0) + "–" + Math.min(r.total, (page + 1) * size) + " 件</span>" +
      '<span><button class="btn sm" id="prev" ' + (page ? "" : "disabled") + '>前へ</button> <button class="btn sm" id="next" ' + ((page + 1) * size < r.total ? "" : "disabled") + ">次へ</button></span></div></div>";
    $("#quick").style.marginBottom = "8px";
    $("#src-tabs").style.marginBottom = "12px";
    $("#sort").value = sort;
    if (tabFocus) { const tb = $(tabFocus + " button.on"); if (tb) tb.focus(); tabFocus = null; }
    list.sel.clear();
    list.cursor = 0;
    renderList($("#list-root"), r.items, []);
    bindList($("#list-root"));
    bindToolbar(view);
    const nav = (o) => go("inbox", new URLSearchParams(Object.assign({ f, sort, page }, src ? { source: src } : {}, o)));
    $$("#quick button").forEach((b) => b.addEventListener("click", () => nav({ f: b.dataset.f, page: 0 })));
    // v40: タブ列は ← → / Home / End で移動（role="tablist" の操作に合わせる）
    ["#quick", "#src-tabs"].forEach((sel) => $(sel).addEventListener("keydown", (e) => {
      const tabs = $$(sel + " button"), i = tabs.indexOf(document.activeElement);
      const j = i < 0 ? -1 : e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : -1;
      if (j < 0) return;
      e.preventDefault(); tabFocus = sel; tabs[j].focus(); tabs[j].click();
    }));
    $$("#src-tabs button").forEach((b) => b.addEventListener("click", () => {
      const o = { f, sort, page: 0 };
      if (b.dataset.src) o.source = b.dataset.src;
      go("inbox", new URLSearchParams(o));
    }));
    $("#sort").addEventListener("change", (e) => nav({ sort: e.target.value, page: 0 }));
    $("#prev").addEventListener("click", () => nav({ page: page - 1 }));
    $("#next").addEventListener("click", () => nav({ page: page + 1 }));
    $("#reload-link").addEventListener("click", (e) => { e.preventDefault(); onRoute(); });
    $("#read-all").addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      try {
        // 表示中の50件だけでなく蓄積済み全件を既読にして、新着横の数字を消す
        const r = await post("./api/items/read-all", {});
        list.items.forEach((it) => { it.read = true; });
        dashDirty = true;
        await refreshChrome(); // バッジ・未読数を即時更新
        toast((r.updated || 0) + " 件を既読にしました", "ok");
        onRoute(); // タブ件数・一覧も描き直す
      } catch (e) { btn.disabled = false; toast(e.message, "error"); }
    });
    list.reload = onRoute;
  };

  // ---------- 設定 ----------
  routes.settings = async () => {
    const [r, updI] = await Promise.all([api("./api/settings"), api("./api/update").catch(() => null)]);
    let saved = JSON.stringify(r.settings);
    const draft = JSON.parse(saved);
    const facets = (await api("./api/items?limit=1&include_excluded=1")).facets;
    const dirty = () => JSON.stringify(draft) !== saved;
    leaveGuard = () => !dirty() || confirm("保存していない変更があります。破棄して移動しますか？");

    const render = () => {
      const s = draft;
      const kinds = r.kinds.filter((k) => k !== "login_ok");
      // 常駐監視（resident/）＋サイトサーバー構成のときだけ、キュー・状態ファイル等の欄を出す（アプリ版には無い）
      const legacy = !!r.resident_snippet;
      view.innerHTML =
        '<div class="page-head"><div><h1>設定</h1><p>監視チャンネル・重要度ルール・通知条件・連絡網。保存すると即座に一覧の重要度に反映されます。</p></div></div>' +
        '<div class="settings"><nav class="toc">' +
        [["s-ch", "監視チャンネル"], ["s-ex", "除外チャンネル"], ["s-rules", "キーワードルール"], ["s-th", "重要度の閾値"], ["s-notify", "通知条件"], ["s-judge", "重要度判定"]].concat(legacy ? [["s-src", "データ元"]] : [], [["s-hub", "連絡網・名寄せ"]], legacy ? [["s-col", "収集部（Gmail・N Lobby）"]] : [], [["s-upd", "遠隔アップデート"], ["s-bg", "背景"]], legacy ? [["s-res", "常駐監視へ反映"]] : [])
          .map(([id, l]) => '<a href="#" data-to="' + id + '">' + l + "</a>").join("") + "</nav>" +
        '<div class="sections">' +
        // 監視チャンネル
        '<section class="card" id="s-ch"><div class="card-h"><h2>監視チャンネル</h2><span class="muted small">新着を拾うチャンネルと優先度（優先度でスコアを補正: 高 +10 / 低 −15）</span></div><div class="card-b">' +
        (s.channels.length
          ? '<table class="tbl edit-tbl"><thead><tr><th>チャンネル</th><th>監視</th><th>優先度</th><th class="r">新着</th><th></th></tr></thead><tbody>' +
            s.channels.map((c, i) => '<tr><td>#' + h(c.name) + '</td><td><input type="checkbox" data-ch-watch="' + i + '" ' + (c.watch ? "checked" : "") + ' aria-label="監視する"></td>' +
              '<td><select data-ch-pr="' + i + '">' + [["high", "高"], ["normal", "標準"], ["low", "低"]].map(([v, l]) => '<option value="' + v + '" ' + (c.priority === v ? "selected" : "") + ">" + l + "</option>").join("") + "</select></td>" +
              '<td class="r num muted">' + (facets.channel[c.name] || 0) + '</td><td class="r"><button class="btn ghost sm danger" data-ch-del="' + i + '">削除</button></td></tr>').join("") +
            "</tbody></table>"
          : '<div class="muted small">監視チャンネルはありません</div>') +
        '<div class="add-row"><input type="text" id="ch-new" placeholder="チャンネル名（# なし）" list="known-ch"><select id="ch-new-pr"><option value="normal">標準</option><option value="high">高</option><option value="low">低</option></select><button class="btn" id="ch-add">追加</button></div>' +
        '<datalist id="known-ch">' + Object.keys(facets.channel).filter((c) => c !== "（なし）").map((c) => '<option value="' + h(c) + '">').join("") + "</datalist>" +
        "</div></section>" +
        // 除外
        '<section class="card" id="s-ex"><div class="card-h"><h2>除外チャンネル</h2><span class="muted small">新着・ダッシュボード・通知から外す</span></div><div class="card-b">' +
        '<div class="tag-input">' + (s.excluded_channels.length ? s.excluded_channels.map((c, i) => '<span class="chip">#' + h(c) + '<button data-ex-del="' + i + '" aria-label="外す">×</button></span>').join("") : '<span class="muted small">なし</span>') + "</div>" +
        '<div class="add-row"><input type="text" id="ex-new" placeholder="チャンネル名" list="known-ch"><button class="btn" id="ex-add">除外に追加</button></div></div></section>' +
        // ルール
        '<section class="card" id="s-rules"><div class="card-h"><h2>キーワード・重要度ルール</h2><span class="muted small">本文・タイトル・チャンネル名に含まれるとスコアを加減（−100〜+100）</span></div><div class="card-b">' +
        '<table class="tbl edit-tbl"><thead><tr><th>キーワード</th><th>重み</th><th class="r">該当</th><th></th></tr></thead><tbody>' +
        s.rules.map((x, i) => '<tr><td><input type="text" data-rule-kw="' + i + '" value="' + h(x.keyword) + '" maxlength="50"></td><td><input type="number" data-rule-w="' + i + '" value="' + x.weight + '" min="-100" max="100"></td>' +
          '<td class="r"></td><td class="r"><button class="btn ghost sm danger" data-rule-del="' + i + '">削除</button></td></tr>').join("") +
        "</tbody></table>" +
        '<div class="add-row"><input type="text" id="rule-new" placeholder="キーワード（例: 三者面談）" maxlength="50"><input type="number" id="rule-new-w" value="10" min="-100" max="100" aria-label="重み"><button class="btn" id="rule-add">ルールを追加</button></div>' +
        '<p class="note">マイナスの重みで「雑談」などを下げられます。' + (legacy ? "監視側（常駐）の判定スコアにこの補正を足したものが、サイトでの重要度になります。" : "アプリ版の重要度の調整は「フィルター」のブロックで行います。") + '</p>' +
        "</div></section>" +
        // 閾値
        '<section class="card" id="s-th"><div class="card-h"><h2>重要度の閾値</h2></div><div class="card-b"><div class="form-grid">' +
        '<label class="field"><span>「高」とみなすスコア</span><input type="number" data-path="thresholds.high" min="1" max="100" value="' + s.thresholds.high + '"></label>' +
        '<label class="field"><span>「中」とみなすスコア</span><input type="number" data-path="thresholds.medium" min="0" max="100" value="' + s.thresholds.medium + '"><span class="hint">これ未満は「低」</span></label>' +
        "</div></div></section>" +
        // 通知
        '<section class="card" id="s-notify"><div class="card-h"><h2>通知条件</h2><span class="muted small">どの新着を「通知対象」とするか</span></div><div class="card-b">' +
        '<div class="form-grid"><label class="field"><span>通知の最低スコア</span><input type="number" data-path="notify.min_score" min="0" max="100" value="' + s.notify.min_score + '"></label></div>' +
        '<div class="field"><span>通知する種類</span><div class="tag-input">' + kinds.map((k) => '<label class="check"><input type="checkbox" data-kind="' + k + '" ' + (s.notify.kinds.includes(k) ? "checked" : "") + ">" + h(KIND[k]) + "</label>").join("　") + "</div></div>" +
        '<div class="form-grid"><label class="check"><input type="checkbox" data-path="notify.quiet_hours.enabled" ' + (s.notify.quiet_hours.enabled ? "checked" : "") + '>おやすみ時間（この間の新着は通知対象外）</label>' +
        '<label class="field"><span>開始</span><input type="time" data-path="notify.quiet_hours.start" value="' + h(s.notify.quiet_hours.start) + '"></label>' +
        '<label class="field"><span>終了</span><input type="time" data-path="notify.quiet_hours.end" value="' + h(s.notify.quiet_hours.end) + '"></label></div>' +
        "</div></section>" +
        // 重要度判定（判定APIは廃止。端末内のみ）
        '<section class="card" id="s-judge"><div class="card-h"><h2>重要度判定</h2><span class="muted small">端末内ルール＋ローカルAI</span></div><div class="card-b">' +
        '<p class="note small">重要度はこの端末の中だけで判定します（フィルターのルール＋ローカルAI）。本文・個人情報を外部のAPIへ送ることはありません。期限・提出・個人宛てなど行動が要る根拠がない連絡は「高」にしません。v40 からは送信者の区分（教職員・メンター・TA・自動配信）、宛先（自分宛て／一斉メンション／DM）、行動要求の強さ（必須／任意参加・募集／宣伝）、締切の種類と近さ（提出・手続き・面談・授業は上げ、任意の応募締切やイベント開催日は上げない）、同じ内容の一斉配信、新しさ・既読も見ます。任意参加・宣伝・一斉同報のイベントは原則「重要」にしません。理由は各連絡の「判定の内訳」に出ます。「要る／要らない」を押した連絡はその判定を最優先します。</p>' +
        "</div></section>" +
        // データ元
        (legacy ? '<section class="card" id="s-src"><div class="card-h"><h2>データ元</h2></div><div class="card-b">' +
        '<div class="form-grid"><label class="field"><span>モード</span><select data-path="source.mode">' +
        [["auto", "自動（報告キューがあれば実データ、無ければモック）"], ["live", "実データのみ"], ["mock", "モックのみ（架空データ）"]].map(([v, l]) => '<option value="' + v + '" ' + (s.source.mode === v ? "selected" : "") + ">" + l + "</option>").join("") + "</select></label>" +
        '<label class="field"><span>停止とみなす時間（分）</span><input type="number" data-path="source.stale_minutes" min="1" max="1440" value="' + s.source.stale_minutes + '"><span class="hint">状態ファイルがこの時間更新されないと「監視停止の疑い」</span></label></div>' +
        '<label class="field"><span>報告キュー（JSON Lines、読み取り専用）</span><input type="text" data-path="source.queue_file" value="' + h(s.source.queue_file) + '"></label>' +
        '<label class="field"><span>常駐監視の状態ファイル（status.json）</span><input type="text" data-path="source.state_file" value="' + h(s.source.state_file) + '"></label>' +
        '<label class="field"><span>常駐監視の設定ファイル</span><input type="text" data-path="source.resident_config" value="' + h(s.source.resident_config) + '"></label>' +
        "</div></section>" : "") +
        // 連絡網（情報ハブ）
        '<section class="card" id="s-hub"><div class="card-h"><h2>連絡網・名寄せ</h2><span class="muted small">' + (legacy ? "Slack・Gmail・N Lobby の収集部が積むキュー（読み取り専用で参照）" : "Slack・Gmail・N Lobby をアプリ内で収集（読み取り専用）") + '</span></div><div class="card-b">' +
        (legacy ? ["slack", "gmail", "nlobby"].map((src) => '<div class="form-grid"><label class="check"><input type="checkbox" data-path="hub.sources.' + src + '.enabled" ' + (s.hub.sources[src].enabled ? "checked" : "") + ">" + srcBadge(src) + " を集める</label>" +
          (src === "slack" ? '<span class="hint">キューは「データ元 → 報告キュー」</span>' : '<label class="field"><span>' + h(SOURCE[src]) + ' のキュー（JSON Lines）</span><input type="text" data-path="hub.sources.' + src + '.queue_file" value="' + h(s.hub.sources[src].queue_file) + '"></label>') + "</div>").join("") : '<p class="note small">ログインすると Slack・Gmail・N Lobby の3つとも自動で集めます。集めるものの選択やオン／オフの操作は不要です（セッションが切れたときだけ再ログインしてください）。</p>') +
        '<label class="field"><span>N Lobby の元ページへのリンクを許すホスト名（空ならリンクを出さない）</span><input type="text" data-path="hub.sources.nlobby.link_host" value="' + h(s.hub.sources.nlobby.link_host) + '" placeholder="例: example.ed.jp"></label>' +
        '<div class="form-grid"><label class="check"><input type="checkbox" data-path="hub.merge.enabled" ' + (s.hub.merge.enabled ? "checked" : "") + ">別の連絡網の同じ連絡を1件に束ねる</label>" +
        '<label class="field"><span>束ねる時間幅（時間）</span><input type="number" data-path="hub.merge.window_hours" min="1" max="336" value="' + s.hub.merge.window_hours + '"></label>' +
        '<label class="field"><span>本文の類似度（0.3〜1.0）</span><input type="number" data-path="hub.merge.threshold" min="0.3" max="1" step="0.05" value="' + s.hub.merge.threshold + '"></label></div>' +
        '<p class="note small">Gmail は既読化・ラベル変更・送信をせず、N Lobby は閲覧だけです。同じ連絡網の中の似た投稿は束ねません。</p></div></section>' +
        // 収集部（旧・常駐構成のみ。アプリ版はログインで3ソース自動収集）
        (legacy ? '<section class="card" id="s-col"><div class="card-h"><h2>収集部（Gmail・N Lobby）</h2><span class="muted small">定期チェック（tick.py）のたびに、オンのものだけが読み取り専用で集める</span></div><div class="card-b">' +
        '<div class="form-grid"><label class="check"><input type="checkbox" data-path="collectors.gmail.enabled" ' + (s.collectors.gmail.enabled ? "checked" : "") + ">" + srcBadge("gmail") + " を IMAP（読み取り専用）で集める</label></div>" +
        '<div class="form-grid"><label class="field"><span>学校のメールアドレス</span><input type="text" data-path="collectors.gmail.address" value="' + h(s.collectors.gmail.address) + '" placeholder="例: your.name@your-school.ed.jp" autocomplete="off"></label>' +
        '<label class="field"><span>アプリパスワードを入れた環境変数の名前</span><input type="text" data-path="collectors.gmail.password_env" value="' + h(s.collectors.gmail.password_env) + '" placeholder="MAGNETHUB_GMAIL_PASSWORD"></label>' +
        '<label class="field"><span>初回に読む日数</span><input type="number" data-path="collectors.gmail.initial_days" min="1" max="60" value="' + s.collectors.gmail.initial_days + '"></label>' +
        '<label class="field"><span>初回に積む最大件数</span><input type="number" data-path="collectors.gmail.initial_max" min="1" max="200" value="' + s.collectors.gmail.initial_max + '"></label></div>' +
        '<p class="note warn">パスワードはここに入れません（保存もしません）。環境変数の名前だけを指定してください。学校の Google Workspace では、管理者設定で IMAP やアプリパスワードが使えないことがあります（その場合は収集できません。手順はセットアップガイド）。既読化・ラベル変更・送信・削除はしません。</p>' +
        '<div class="form-grid"><label class="check"><input type="checkbox" data-path="collectors.nlobby.enabled" ' + (s.collectors.nlobby.enabled ? "checked" : "") + ">" + srcBadge("nlobby") + " をログイン済みブラウザで閲覧して集める</label>" +
        '<label class="field"><span>Playwright の入った Python（空なら tick.py と同じ）</span><input type="text" data-path="collectors.nlobby.python" value="' + h(s.collectors.nlobby.python) + '" placeholder="例: ~/magnethub-venv/bin/python3"></label></div>' +
        '<div class="form-grid"><label class="field"><span>お知らせのページ URL（1行に1つ。https://）</span><textarea rows="3" data-nl-urls="nlobby_notice" placeholder="未設定なら何もしません">' + h(s.collectors.nlobby.urls.filter((u) => u.kind === "nlobby_notice").map((u) => u.url).join("\n")) + "</textarea></label>" +
        '<label class="field"><span>スクーリング時間割のページ URL（1行に1つ）</span><textarea rows="3" data-nl-urls="schedule">' + h(s.collectors.nlobby.urls.filter((u) => u.kind === "schedule").map((u) => u.url).join("\n")) + "</textarea></label></div>" +
        '<p class="note small">N Lobby の実際の URL は未確認です。自分のブラウザで開いたページの URL を貼ってください。初回は <code class="mono">python3 collectors/nlobby_collect.py login</code> で開いた画面に本人がログインします（パスワードは保存しません）。ページを開いて読むだけで、クリック・申込・提出はしません。</p>' +
        "</div></section>" : "") +
        // 遠隔アップデート
        '<section class="card" id="s-upd"><div class="card-h"><h2>遠隔アップデート</h2><span class="muted small">配布元の更新を定期確認して自動で最新にする</span></div><div class="card-b">' +
        // アプリ単体更新のチャンネル（アプリ版のみ。端末内だけに保存し、次回起動時の更新確認から有効）
        (legacy ? "" : '<div class="field" id="upd-channel" role="radiogroup" aria-label="更新チャンネル"><span>更新チャンネル（この端末だけの設定）</span>' +
          '<div class="btn-flex"><label class="check"><input type="radio" name="upd-channel" value="stable"' + (updChannel() === "stable" ? " checked" : "") + '>安定版</label>' +
          '<label class="check"><input type="radio" name="upd-channel" value="beta"' + (updChannel() === "beta" ? " checked" : "") + '>ベータ版（試行用）</label></div>' +
          '<p class="note small">ベータ版は試行中の版で、不安定な場合があります（案内された人だけ選んでください）。切り替えは次回起動時の更新確認から有効です。ベータ版から安定版に戻しても版は下がらず、安定版が追いつくまで今の版のまま使います。</p></div>') +
        (legacy
          ? '<label class="field"><span>更新元URL（マニフェスト。https:// のみ。空なら確認しない）</span><input type="text" data-path="update.manifest_url" value="' + h(s.update.manifest_url) + '" placeholder="配布元から案内された https://…/manifest.json"></label>' +
            '<div class="form-grid"><label class="check"><input type="checkbox" data-path="update.auto_apply" ' + (s.update.auto_apply ? "checked" : "") + ">更新があれば自動で適用する</label>" +
            '<label class="field"><span>確認の間隔（分）</span><input type="number" data-path="update.check_minutes" min="5" max="1440" value="' + s.update.check_minutes + '"></label></div>'
          // v40: アプリ版では「更新元URL・間隔」の入力欄は何にも使われていなかった（見かけだけ）。実際の確認先と確認の仕方を表示する
          : '<div class="field"><span>更新先（このアプリが実際に確認する manifest）</span>' + ((updI && updI.manifest_urls) || []).map((u) => '<code class="mono small">' + h(u) + "</code>").join("<br>") + "</div>" +
            '<p class="note small">更新の確認はアプリを開くたびに自動で行い、署名と SHA-256 の検証に通った新しい版だけを入れ替えます（前回の確認: ' + h(updI && updI.last_check ? fmtTime(updI.last_check) : "まだありません") + "）。</p>") +
        '<p class="note small">コードの更新は署名検証を通ったものだけ、プリセット・判定ルールはハッシュと形の検証を通ったものだけを適用します。設定・既読などのデータは上書きしません。状態は「監視状態」画面で見られます。</p></div></section>' +
        // 背景（v35 ベータ。端末内 localStorage、即時反映）
        bgCardHtml() +
        // 常駐監視へ
        (legacy ? '<section class="card" id="s-res"><div class="card-h"><h2>常駐監視へ反映</h2><div class="right"><button class="btn sm" id="copy-snip">コピー</button></div></div><div class="card-b">' +
        '<p class="small sub">サイトは常駐監視（resident/）のファイルを書き換えません。監視チャンネル・キーワードを常駐側にも効かせるには、下の内容を <code class="mono">resident/config.json</code> の同名キーに貼り付けて常駐監視を再起動してください（保存後の内容が出ます）。</p>' +
        '<pre class="code" id="snip">' + h(JSON.stringify(r.resident_snippet, null, 2)) + "</pre>"
          : '<section class="card" id="s-res"><div class="card-h"><h2>初期設定</h2></div><div class="card-b">') +
        '<div><button class="btn danger" id="reset-all">すべて初期設定に戻す</button></div>' +
        "</div></section>" +
        '<section class="card" id="s-account"><div class="card-h"><h2>アカウント</h2><span class="muted small">学校アカウント共通（Slack・Gmail・N Lobby）</span></div><div class="card-b">' +
        '<p class="note small" id="account-email">ログイン状態を確認中…</p>' +
        '<p class="note small">パスワードは保存されていません。ログイン状態はこの端末内に暗号化保管されています。</p>' +
        '<div class="btn-flex"><button class="btn" id="logout">ログアウト</button>' +
        '<button class="btn danger" id="logout-wipe">ログアウトして全データ削除</button></div>' +
        "</div></section>" +
        '<section class="card" id="s-wipe"><div class="card-h"><h2>完全削除</h2><span class="muted small">端末内の全データと暗号鍵を消す</span></div><div class="card-b">' +
        '<p class="note warn">暗号化データと暗号鍵の両方を削除します。元に戻せません。個人情報は端末の外に出ていません。</p>' +
        '<div><button class="btn danger" id="wipe-all" data-lg-slide>全データを完全削除</button></div>' +
        "</div></section>" +
        '<div class="savebar' + (dirty() ? " dirty" : "") + '" id="savebar"><span class="msg" id="save-msg">' + (dirty() ? "未保存の変更があります" : "保存済み") + '</span><button class="btn" id="discard" ' + (dirty() ? "" : "disabled") + '>変更を破棄</button><button class="btn primary" id="save" ' + (dirty() ? "" : "disabled") + ">保存 (Ctrl+S)</button></div>" +
        "</div></div>";
      bind();
    };
    const markDirty = () => {
      const d = dirty(), bar = $("#savebar");
      bar.classList.toggle("dirty", d);
      $("#save-msg").textContent = d ? "未保存の変更があります" : "保存済み";
      $("#save").disabled = $("#discard").disabled = !d;
    };
    const setPath = (path, val) => {
      const keys = path.split("."), last = keys.pop();
      keys.reduce((o, k) => o[k], draft)[last] = val;
    };
    const keepScroll = (fn) => { const y = scrollY; fn(); render(); scrollTo(0, y); };
    const bind = () => {
      $$("[data-path]", view).forEach((el) => el.addEventListener(el.type === "checkbox" || el.tagName === "SELECT" ? "change" : "input", () => {
        setPath(el.dataset.path, el.type === "checkbox" ? el.checked : el.type === "number" ? (el.value === "" ? "" : +el.value) : el.value);
        markDirty();
      }));
      $$("[data-nl-urls]", view).forEach((el) => el.addEventListener("input", () => {
        const kind = el.dataset.nlUrls;
        const keep = draft.collectors.nlobby.urls.filter((u) => u.kind !== kind);
        const add = el.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).map((url) => ({ url, kind, label: kind === "schedule" ? "スクーリング時間割" : "お知らせ" }));
        draft.collectors.nlobby.urls = kind === "schedule" ? keep.concat(add) : add.concat(keep);
        markDirty();
      }));
      $$("[data-kind]", view).forEach((el) => el.addEventListener("change", () => {
        const set = new Set(draft.notify.kinds);
        el.checked ? set.add(el.dataset.kind) : set.delete(el.dataset.kind);
        draft.notify.kinds = r.kinds.filter((k) => set.has(k));
        markDirty();
      }));
      $$("[data-ch-watch]", view).forEach((el) => el.addEventListener("change", () => { draft.channels[+el.dataset.chWatch].watch = el.checked; markDirty(); }));
      $$("[data-ch-pr]", view).forEach((el) => el.addEventListener("change", () => { draft.channels[+el.dataset.chPr].priority = el.value; markDirty(); }));
      $$("[data-ch-del]", view).forEach((el) => el.addEventListener("click", () => keepScroll(() => draft.channels.splice(+el.dataset.chDel, 1))));
      $$("[data-ex-del]", view).forEach((el) => el.addEventListener("click", () => keepScroll(() => draft.excluded_channels.splice(+el.dataset.exDel, 1))));
      $$("[data-rule-kw]", view).forEach((el) => el.addEventListener("input", () => { draft.rules[+el.dataset.ruleKw].keyword = el.value; markDirty(); }));
      $$("[data-rule-w]", view).forEach((el) => el.addEventListener("input", () => { draft.rules[+el.dataset.ruleW].weight = el.value === "" ? "" : +el.value; markDirty(); }));
      $$("[data-rule-del]", view).forEach((el) => el.addEventListener("click", () => keepScroll(() => draft.rules.splice(+el.dataset.ruleDel, 1))));
      const addOnEnter = (input, btn) => input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); btn.click(); } });
      $("#ch-add").addEventListener("click", () => {
        const v = $("#ch-new").value.trim().replace(/^#/, "");
        if (!v) return;
        if (draft.channels.some((c) => c.name.toLowerCase() === v.toLowerCase())) return toast("すでに登録されています", "error");
        keepScroll(() => draft.channels.push({ name: v, watch: true, priority: $("#ch-new-pr").value }));
        $("#ch-new").focus();
      });
      $("#ex-add").addEventListener("click", () => {
        const v = $("#ex-new").value.trim().replace(/^#/, "");
        if (!v) return;
        if (draft.excluded_channels.some((c) => c.toLowerCase() === v.toLowerCase())) return toast("すでに除外されています", "error");
        keepScroll(() => draft.excluded_channels.push(v));
        $("#ex-new").focus();
      });
      $("#rule-add").addEventListener("click", () => {
        const v = $("#rule-new").value.trim();
        if (!v) return;
        if (draft.rules.some((x) => x.keyword === v)) return toast("同じキーワードがあります", "error");
        keepScroll(() => draft.rules.push({ keyword: v, weight: +$("#rule-new-w").value || 0 }));
        $("#rule-new").focus();
      });
      addOnEnter($("#ch-new"), $("#ch-add"));
      addOnEnter($("#ex-new"), $("#ex-add"));
      addOnEnter($("#rule-new"), $("#rule-add"));
      $$(".toc a", view).forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); $("#" + a.dataset.to).scrollIntoView({ behavior: "smooth", block: "start" }); }));
      $("#save").addEventListener("click", save);
      $("#discard").addEventListener("click", () => { Object.keys(draft).forEach((k) => delete draft[k]); Object.assign(draft, JSON.parse(saved)); render(); });
      if ($("#copy-snip")) $("#copy-snip").addEventListener("click", async () => {
        try { await navigator.clipboard.writeText($("#snip").textContent); toast("コピーしました", "ok"); } catch (e) { toast("コピーできませんでした。手で選択してください", "error"); }
      });
      if (window.magnetHub?.session) {
        window.magnetHub.session().then((s) => {
          const el = $("#account-email");
          if (el) el.textContent = s ? "ログイン中: " + s.email : "未ログインです。再読み込みするとログイン画面が出ます。";
        }).catch(() => {});
      } else { const el = $("#account-email"); if (el) el.textContent = "ログインはアプリ版でのみ使えます"; }
      $("#logout").addEventListener("click", async () => {
        if (!window.magnetHub?.logout) { toast("ログアウトはアプリ版でのみ使えます", "error"); return; }
        try { await window.magnetHub.logout(); } catch (e) { toast(e.message, "error"); }
      });
      $("#logout-wipe").addEventListener("click", async () => {
        if (!window.magnetHub?.logout) { toast("ログアウトはアプリ版でのみ使えます", "error"); return; }
        try { await window.magnetHub.logout({ wipe: true }); } catch (e) { toast(e.message, "error"); }
      });
      $("#wipe-all").addEventListener("click", async () => {
        if (!window.magnetHub?.wipeAll) { toast("完全削除はアプリ版でのみ使えます", "error"); return; }
        try { await window.magnetHub.wipeAll(); } catch (e) { toast(e.message, "error"); }
      });
      wireBgCard(view);
      $$('input[name="upd-channel"]', view).forEach((el) => el.addEventListener("change", () => {
        if (!el.checked) return;
        try { localStorage.setItem(UPD_CHANNEL_KEY, el.value === "beta" ? "beta" : "stable"); } catch (e) { toast("更新チャンネルを保存できませんでした", "error"); return; }
        toast(el.value === "beta" ? "ベータ版に切り替えました（次回起動時の更新確認から有効）" : "安定版に切り替えました（次回起動時から。版は下がりません）", "ok");
        refreshUpdate();
      }));
      $("#reset-all").addEventListener("click", async () => {
        if (!confirm("すべての設定を初期値に戻します。よろしいですか？")) return;
        try {
          await post("./api/settings/reset", {});
          leaveGuard = null;
          toast("初期設定に戻しました", "ok");
          routes.settings();
        } catch (e) { toast(e.message, "error"); }
      });
    };
    const save = async () => {
      try {
        const res = await api("./api/settings", { method: "PUT", body: { settings: draft } });
        saved = JSON.stringify(res.settings);
        Object.keys(draft).forEach((k) => delete draft[k]);
        Object.assign(draft, JSON.parse(saved));
        r.resident_snippet = res.resident_snippet;
        allFacets = null;
        const y = scrollY; render(); scrollTo(0, y);
        toast("設定を保存しました", "ok");
        refreshChrome();
      } catch (e) {
        toast("保存できません: " + e.message, "error");
      }
    };
    routes.settings.save = save;
    render();
  };

  // ---------- 監視状態 ----------
  routes.status = async () => {
    const [st, act] = await Promise.all([api("./api/status"), api("./api/activity")]);
    const hi = healthInfo(st), li = loginInfo(st);
    const file = (label, f, note) =>
      '<tr><td class="nowrap">' + label + '</td><td class="mono path">' + h(f.path || "—") + '</td><td class="nowrap">' +
      (f.exists ? '<span class="diff-ok">あり</span>' : '<span class="diff-bad">なし</span>') + '</td><td class="small muted nowrap">' +
      (f.exists ? h(fmtTime(f.mtime)) + "（" + fmtAge(f.age_sec) + "）" : h(note || "")) + "</td></tr>";
    const rw = st.resident_watch_channels, sw = st.site_watch_channels;
    let diff = '<span class="muted">常駐監視の設定ファイルがまだありません</span>';
    if (Array.isArray(rw)) {
      const onlySite = sw.filter((c) => !rw.includes(c)), onlyRes = rw.filter((c) => !sw.includes(c));
      diff = !onlySite.length && !onlyRes.length
        ? '<span class="diff-ok">一致しています</span>'
        : '<span class="diff-bad">差があります</span>' +
          (onlySite.length ? "<div class='small'>サイトだけ: " + onlySite.map((c) => "#" + h(c)).join("、") + "</div>" : "") +
          (onlyRes.length ? "<div class='small'>常駐側だけ: " + onlyRes.map((c) => "#" + h(c)).join("、") + "</div>" : "") +
          '<div class="small"><a href="#/settings">設定 → 常駐監視へ反映</a> の内容を貼り付けてください</div>';
    }
    // 常駐監視（resident/）の報告キュー・状態ファイルが実在するとき（サイトサーバー構成）だけ、その欄を出す。
    // アプリ版は常駐・キュー・状態ファイル・判定APIを持たない（アプリ起動中にアプリ内で収集）ので、実際のローカル状態だけを出す。
    const resident = !!((st.queue && st.queue.exists) || (st.state && st.state.exists) || (st.resident_config && st.resident_config.exists));
    const ST_LABEL = { ok: "収集できています", "login-required": "要ログイン", failed: "取得失敗", unavailable: "取得不可", off: "停止中", pending: "準備中" };
    view.innerHTML =
      '<div class="page-head"><div><h1>監視状態</h1><p>' + (resident ? "常駐ブラウザ監視（resident/）の稼働状況とデータ元。" : "アプリ内収集（アプリ起動中のみ・定期チェックごと）の状況。常駐監視・報告キュー・判定APIはありません。") + '</p></div><div class="actions"><button class="btn" id="st-reload">再確認</button></div></div>' +
      (st.mode === "mock" ? '<p class="note warn">いまは<b>モックデータ（架空）</b>を表示しています。' + (resident ? "常駐監視が報告キューに書き込み始めると、自動で実データに切り替わります（設定 → データ元）。" : "ログインすると、アプリ内で収集した実データに切り替わります。") + "</p>" : "") +
      '<div class="status-grid" id="st-grid">' +
      '<div class="card stat"><div class="k">' + (resident ? "常駐監視" : "収集（アプリ内）") + '</div><div class="v"><span class="dot ' + hi.dot + '"></span>' + h(hi.text) + '</div><div class="d">' + (st.mode === "mock" ? "モックデータ" : resident ? "実データ（報告キュー）" : "アプリ起動中のみ・常駐なし") + "</div></div>" +
      '<div class="card stat"><div class="k">Slackログイン</div><div class="v"><span class="dot ' + li.dot + '"></span>' + h(li.text) + '</div><div class="d">' +
      (st.last_login_event ? h(KIND[st.last_login_event.kind]) + " " + h(fmtTime(st.last_login_event.created_at)) : "ログイン関連のイベントなし") + "</div></div>" +
      '<div class="card stat"><div class="k">最終チェック</div><div class="v">' + h(st.last_check ? fmtTime(st.last_check, true) : "—") + '</div><div class="d">' +
      (st.monitor && st.monitor.unread != null ? "Slack上の未読 " + h(st.monitor.unread) + " / 項目 " + h(st.monitor.items) : resident ? "常駐監視の status.json の更新時刻" : st.last_check ? "アプリ内収集の最終実行" : "まだ収集していません") + "</div></div>" +
      (resident
        ? '<div class="card stat"><div class="k">報告キュー</div><div class="v num">' + st.record_count + ' 件</div><div class="d">' + (st.queue.exists ? "最終追記 " + h(fmtTime(st.queue.mtime)) : "ファイルなし") + "</div></div>"
        : '<div class="card stat"><div class="k">端末内の蓄積</div><div class="v num">' + (st.mode === "mock" ? 0 : st.record_count) + ' 件</div><div class="d">この端末に暗号化保管</div></div>') +
      "</div>" +
      '<div class="grid2" id="st-g2">' +
      (resident
        ? '<section class="card"><div class="card-h"><h2>ファイル</h2></div><div class="card-b flush"><table class="tbl"><tbody>' +
          file("報告キュー", st.queue, "常駐監視が未起動") + file("状態ファイル", st.state, "常駐監視が未起動") + file("常駐の設定", st.resident_config, "config.example.json から作成") +
          "</tbody></table></div></section>" +
          '<section class="card"><div class="card-h"><h2>監視チャンネルの一致</h2></div><div class="card-b">' + diff + "</div></section>"
        : '<section class="card"><div class="card-h"><h2>連絡網ごとの収集</h2></div><div class="card-b flush"><table class="tbl"><tbody>' +
          ((st.hub || []).map((x) => '<tr><td class="nowrap">' + srcBadge(x.source) + '</td><td class="nowrap">' + (st.mode === "mock" ? '<span class="muted">モック表示中</span>' : h(ST_LABEL[x.state] || x.state || "—")) + '</td><td class="r num nowrap">' + (st.mode === "mock" ? 0 : x.record_count) + ' 件</td><td class="small muted">' + h(st.mode === "mock" ? "" : x.message || "") + "</td></tr>").join("") || '<tr><td class="muted">なし</td></tr>') +
          "</tbody></table></div></section>" +
          '<section class="card"><div class="card-h"><h2>重要度判定</h2></div><div class="card-b">' +
          '<dl class="kv"><dt>判定</dt><dd>端末内ルール＋ローカルAI</dd><dt>外部送信</dt><dd>なし（判定APIなし・本文は端末外へ送りません）</dd>' +
          "<dt>常駐監視</dt><dd>なし（アプリ起動中のみ収集）</dd><dt>報告キュー・状態ファイル</dt><dd>なし</dd></dl></div></section>") +
      "</div>" +
      '<section class="card"><div class="card-h"><h2>操作履歴</h2><span class="muted small">設定変更・送信キューの操作</span></div><div class="card-b flush">' +
      (act.entries.length
        ? '<table class="tbl"><tbody>' + act.entries.map((a) => '<tr><td class="small muted nowrap">' + h(fmtTime(a.at, true)) + '</td><td><span class="chip">' + h({ settings: "設定" }[a.kind] || a.kind) + "</span></td><td>" + h(a.message) + "</td></tr>").join("") + "</tbody></table>"
        : '<div class="empty">まだ操作はありません</div>') +
      "</div></section>";
    $("#st-g2").style.margin = "16px 0";
    $$("dl.kv", view).forEach((d) => (d.style.marginTop = "12px"));
    $("#st-reload").addEventListener("click", () => { refreshChrome(); onRoute(); });
  };

  // ============================================================
  // 通知ベル・ブラウザ通知（従来 poll() から呼ばれていたが未定義だった pollNotifications を実装）
  // ============================================================
  let lastNotifId = null, notifReady = false, bellUnseen = 0, bellHeld = [];
  const bellEntries = [];
  async function pollNotifications() {
    try {
      const r = await api("./api/notifications" + (lastNotifId ? "?after=" + encodeURIComponent(lastNotifId) : ""));
      const fresh = r.entries || [];
      if (fresh.length) {
        if (notifReady) {
          bellUnseen += fresh.length;
          fresh.slice().reverse().forEach(browserNotify);
        }
        lastNotifId = fresh[0].id;
        bellEntries.unshift(...fresh);
        bellEntries.length = Math.min(bellEntries.length, 50);
      }
      bellHeld = r.held || [];
      notifReady = true;
      renderBell();
    } catch (e) { /* 次の周期で再試行 */ }
  }
  function browserNotify(n) {
    if (!cfg || !cfg.notify.browser || !("Notification" in window) || Notification.permission !== "granted") return;
    try {
      const nt = new Notification(n.title || "MagnetHub", { body: n.body || "", tag: n.id });
      nt.onclick = () => { window.focus(); go("inbox", new URLSearchParams({ f: "unread" })); nt.close(); };
    } catch (e) { /* 通知を出せない環境 */ }
  }
  const NTYPE = { item: "新着", batch: "まとめ", digest: "ダイジェスト", nudge: "再通知", login: "ログイン" };
  function renderBell() {
    const c = $("#bell-count");
    c.textContent = bellUnseen > 99 ? "99+" : bellUnseen || "";
    c.hidden = !bellUnseen;
    const panel = $("#bell-panel");
    if (panel.hidden) return;
    const perm = "Notification" in window ? Notification.permission : "unsupported";
    panel.innerHTML =
      '<div class="bell-h"><b>通知</b><span class="spacer"></span><button class="btn ghost sm" data-bell="run" title="通知処理を今すぐ1回実行">今すぐ確認</button></div>' +
      (perm === "default" ? '<div class="bell-perm"><span class="small">このブラウザに通知を出せます</span><button class="btn sm primary" data-bell="perm">ブラウザ通知を許可</button></div>' : "") +
      (bellHeld.length ? '<div class="bell-held small">' + ICON.clock + " まとめ送り待ち " + bellHeld.length + " 件（深夜・週末などのまとめで届きます）</div>" : "") +
      (bellEntries.length
        ? '<ul class="bell-list">' + bellEntries.slice(0, 20).map((n) =>
            '<li class="lv-' + h(n.level || "low") + '"><div class="bell-t"><span class="chip">' + h(NTYPE[n.type] || n.type) + "</span>" + h(n.title) +
            '</div><div class="bell-b">' + h(n.body || "").replace(/\n/g, "<br>") + '</div><div class="bell-at small muted">' + h(fmtTime(n.at)) + "</div></li>").join("") + "</ul>"
        : '<div class="empty small">まだ通知はありません。新しい連絡が来るとここに出ます。</div>') +
      '<div class="bell-f"><a href="#/inbox?f=unread" data-bell="go">未読を見る</a><a href="#/setup" data-bell="go">通知の設定</a></div>';
  }
  $("#bell").addEventListener("click", (e) => {
    e.stopPropagation();
    const p = $("#bell-panel");
    p.hidden = !p.hidden;
    $("#bell").setAttribute("aria-expanded", String(!p.hidden));
    if (!p.hidden) { bellUnseen = 0; renderBell(); }
  });
  $("#bell-panel").addEventListener("click", async (e) => {
    e.stopPropagation();
    const b = e.target.closest("[data-bell]");
    if (!b) return;
    if (b.dataset.bell === "go") { $("#bell-panel").hidden = true; return; }
    if (b.dataset.bell === "perm") {
      try { await Notification.requestPermission(); } catch (err) { /* 古いブラウザ */ }
      renderBell();
    }
    if (b.dataset.bell === "run") {
      try {
        const r = await post("./api/notifications/run", {});
        toast(r.first_run ? "初回のため、今ある連絡は通知済みにしました" : "新しい通知 " + r.notifications + " 件", "ok");
        await pollNotifications();
      } catch (err) { toast(err.message, "error"); }
    }
  });
  document.addEventListener("click", (e) => {
    const p = $("#bell-panel");
    if (!p.hidden && !e.target.closest(".bell-wrap")) { p.hidden = true; $("#bell").setAttribute("aria-expanded", "false"); }
  });

  // ============================================================
  // 遠隔アップデートの状態（ナビ下部: 現在バージョン / 最終確認 / 更新あり）
  // ============================================================
  let updInfo = null;
  const UPD_RESULT = { launch_only: "更新の確認はアプリを開いた時に毎回行います（今すぐ確認するにはアプリを開き直してください）", applied: "更新を適用しました", up_to_date: "最新です", available: "更新があります", error: "確認に失敗", not_configured: "更新元が未設定", never: "まだ確認していません", rolled_back: "途中の更新を元に戻しました" };
  async function refreshUpdate() {
    try { updInfo = await api("./api/update"); } catch (e) { return null; }
    let el = $("#nav-update");
    if (!el) {
      el = document.createElement("a");
      el.id = "nav-update";
      el.href = "#/status";
      el.className = "nav-update";
      const foot = $(".nav-foot");
      foot.insertBefore(el, foot.lastElementChild);
    }
    const u = updInfo, avail = Object.keys(u.available || {}).length;
    el.classList.toggle("has-update", !!(avail || u.restart_required));
    el.innerHTML = '<span class="ver">v' + h(u.versions.app) + h(updChannelSuffix()) + "</span>" +
      (u.restart_required ? '<span class="upd-flag">再起動で反映</span>' : avail ? '<span class="upd-flag">更新あり</span>' : "") +
      '<span class="small muted">' + (u.configured ? "最終確認 " + h(u.last_check ? fmtTime(u.last_check) : "—") : "更新元 未設定") + "</span>";
    el.title = "MagnetHub " + u.versions.app + "／プリセット " + u.versions.presets + "／ルール " + u.versions.rules + "（" + (UPD_RESULT[u.last_result] || u.last_result) + "）";
    return u;
  }
  function updateCardHTML(u) {
    const avail = Object.entries(u.available || {});
    const comp = { app: "本体", presets: "プリセット", rules: "判定ルール" };
    return '<section class="card" id="upd-card"><div class="card-h"><h2>遠隔アップデート</h2><span class="muted small">' + (u.check_on_launch ? "アプリを開くたびに確認（検証済みの新版は自動で入れ替え）" : u.configured && u.check_minutes ? "配布元のマニフェストを約" + u.check_minutes + "分ごとに確認" : "更新元は未設定（確認しません）") + "</span>" +
      '<div class="right"><button class="btn sm" id="upd-check"' + (u.configured ? "" : " disabled") + ">今すぐ確認</button>" +
      (avail.length && !u.auto_apply ? ' <button class="btn sm primary" id="upd-apply">更新を適用</button>' : "") + "</div></div><div class=\"card-b\">" +
      '<div class="status-grid">' +
      '<div class="stat"><div class="k">現在のバージョン</div><div class="v">' + h(u.versions.app) + h(updChannelSuffix()) + '</div><div class="d">プリセット ' + h(u.versions.presets) + "／ルール " + h(u.versions.rules) + "</div></div>" +
      '<div class="stat"><div class="k">最終確認</div><div class="v">' + h(u.last_check ? fmtTime(u.last_check) : "—") + '</div><div class="d">' + h(UPD_RESULT[u.last_result] || u.last_result) + "</div></div>" +
      '<div class="stat"><div class="k">更新あり</div><div class="v">' + (avail.length ? '<span class="dot warn"></span>' + avail.length + " 件" : u.restart_required ? '<span class="dot warn"></span>再起動で反映' : '<span class="dot good"></span>なし') + '</div><div class="d">' +
      h(avail.map(([k, v]) => comp[k] + " " + v).join("、") || (u.last_applied ? "前回の適用 " + fmtTime(u.last_applied.at) : "")) + "</div></div>" +
      '<div class="stat"><div class="k">署名の検証</div><div class="v">' + (u.signing ? '<span class="dot good"></span>有効' : '<span class="dot"></span>鍵なし') + '</div><div class="d">' + (u.signing ? "署名が通ったコード更新だけ適用" : "コードの更新は適用しません（データ更新のみ）") + "</div></div>" +
      "</div>" +
      (u.last_error ? '<p class="note warn">' + h(u.last_error) + "</p>" : "") +
      Object.entries(u.skipped || {}).map(([k, v]) => '<p class="note small">' + h(comp[k] || k) + ": " + h(v) + "</p>").join("") +
      (u.configured ? "" : '<p class="note small">更新元URLが未設定のため、確認は行いません（このままでも問題なく動きます）。配布元のURLは「設定 → 遠隔アップデート」で入れます。</p>') +
      '<p class="small muted">更新は ハッシュ検証 → まとめて入れ替え → 失敗したら元に戻す の順で行い、設定・既読などのあなたのデータは書き換えません。</p>' +
      "</div></section>";
  }
  function bindUpdateCard(root, after) {
    const run = (apply) => async () => {
      try {
        const u = await post("./api/update/check", apply ? { apply: true } : {});
        toast(UPD_RESULT[u.last_result] || u.last_result, u.last_result === "error" ? "error" : "ok");
        await refreshUpdate();
        if (after) after();
      } catch (e) { toast(e.message, "error"); }
    };
    const c = $("#upd-check", root), a = $("#upd-apply", root);
    if (c) c.addEventListener("click", run(false));
    if (a) a.addEventListener("click", run(true));
  }
  // 監視状態の画面に「連絡網ごとの収集状態」と「遠隔アップデート」を足す
  const statusBase = routes.status;
  routes.status = async (params) => {
    await statusBase(params);
    const [st, u] = await Promise.all([api("./api/status"), refreshUpdate()]);
    const wrap = document.createElement("div");
    wrap.className = "status-extra";
    // キュー・収集部の表は常駐＋サイトサーバー構成のときだけ（アプリ版は上の「連絡網ごとの収集」に実際の状態を出している）
    const resident = !!((st.queue && st.queue.exists) || (st.state && st.state.exists) || (st.resident_config && st.resident_config.exists));
    wrap.innerHTML = (!resident ? "" :
      '<section class="card"><div class="card-h"><h2>連絡網ごとの収集</h2><span class="muted small">各収集部が積むキュー（読み取り専用で参照）</span></div><div class="card-b flush"><table class="tbl"><thead><tr><th>連絡網</th><th>状態</th><th class="r">記録</th><th>キュー</th><th class="hide-sm">最終追記</th></tr></thead><tbody>' +
      (st.hub || []).map((x) => "<tr><td>" + srcBadge(x.source) + "</td><td>" + (x.enabled ? '<span class="diff-ok">収集する</span>' : '<span class="muted">オフ</span>') +
        '</td><td class="r num">' + x.record_count + '</td><td class="mono path small">' + h(x.queue.path || "—") + '</td><td class="small muted nowrap hide-sm">' +
        (x.queue.exists ? h(fmtTime(x.queue.mtime)) : st.mode === "mock" ? "モック表示中" : "まだありません") + "</td></tr>").join("") +
      "</tbody></table>" +
      '<p class="small muted pad">収集部（定期チェックで動く）: ' + (st.hub || []).filter((x) => x.source !== "slack").map((x) => {
        const c = x.collector, label = h(SOURCE[x.source]);
        if (!x.collector_enabled) return label + " オフ";
        if (!c) return label + " まだ動いていません";
        const okSt = { ok: "正常", disabled: "オフ", not_configured: "URL未設定", busy: "実行中のため見送り" };
        return label + " " + (c.login_required ? '<span class="diff-bad">ログインが必要</span>' : okSt[c.last_status] ? '<span class="diff-ok">' + okSt[c.last_status] + "</span>" : '<span class="diff-bad">失敗</span>') +
          "（" + h(fmtTime(c.last_run)) + (c.last_added ? "・" + c.last_added + "件取り込み" : "") + "）" + (c.last_error && !okSt[c.last_status] ? ' <span class="small">' + h(c.last_error) + "</span>" : "");
      }).join("　／　") + "</p>" +
      '<p class="small muted pad">名寄せ: ' + (st.merge && st.merge.enabled ? "オン（" + st.merge.window_hours + "時間以内・類似度 " + st.merge.threshold + " 以上の、別の連絡網の同じ連絡を1件に束ねる）" : "オフ") + "</p></div></section>") +
      (u ? updateCardHTML(u) : "");
    view.appendChild(wrap);
    bindUpdateCard(wrap, () => onRoute());
  };

  // ============================================================
  // 締切カレンダー
  // ============================================================
  routes.calendar = async (params) => {
    const now = new Date();
    const m = /^(\d{4})-(\d{2})$/.exec(params.get("m") || "");
    const y = m ? +m[1] : now.getFullYear(), mo = m ? +m[2] - 1 : now.getMonth();
    const first = new Date(y, mo, 1), last = new Date(y, mo + 1, 0);
    const r = await api("./api/items?" + new URLSearchParams({ has_deadline: "1", limit: "500", sort: "deadline" }));
    const byDay = {};
    r.items.forEach((it) => { (byDay[it.deadline.due] = byDay[it.deadline.due] || []).push(it); });
    const cells = [];
    for (let i = 0; i < first.getDay(); i++) cells.push(null);
    for (let d = 1; d <= last.getDate(); d++) cells.push(new Date(y, mo, d));
    while (cells.length % 7) cells.push(null);
    const ym = (yy, mm) => { const dd = new Date(yy, mm, 1); return dd.getFullYear() + "-" + pad(dd.getMonth() + 1); };
    const today = ymd(now);
    const inMonth = r.items.filter((it) => it.deadline.due.slice(0, 7) === ym(y, mo));
    view.innerHTML =
      '<div class="page-head"><div><h1>締切カレンダー</h1><p>Slack・Gmail・N Lobby の連絡から推定した締切（本文の日付表現から）</p></div>' +
      '<div class="actions"><a class="btn" href="#/calendar?m=' + ym(y, mo - 1) + '">前の月</a><a class="btn" href="#/calendar">今月</a><a class="btn" href="#/calendar?m=' + ym(y, mo + 1) + '">次の月</a></div></div>' +
      '<section class="card"><div class="card-h"><h2>' + y + "年" + (mo + 1) + "月</h2><span class=\"muted small\">" + inMonth.length + ' 件</span></div><div class="card-b flush">' +
      '<div class="cal" role="grid" aria-label="' + y + "年" + (mo + 1) + '月の締切">' +
      [..."日月火水木金土"].map((w, i) => '<div class="cal-wd' + (i === 0 ? " sun" : i === 6 ? " sat" : "") + '">' + w + "</div>").join("") +
      cells.map((d) => {
        if (!d) return '<div class="cal-cell empty"></div>';
        const key = ymd(d), its = byDay[key] || [];
        return '<div class="cal-cell' + (key === today ? " today" : "") + (key < today ? " past" : "") + '"><div class="cal-d">' + d.getDate() + "</div>" +
          its.slice(0, 4).map((it) => '<button class="cal-it lv-' + it.level + '" data-id="' + h(it.id) + '" title="' + h(it.body || it.title) + '">' + srcBadge((it.sources || [it.source])[0]) + '<span class="t">' + h((it.title && it.source !== "slack" ? it.title : it.body || it.title).slice(0, 40)) + "</span></button>").join("") +
          (its.length > 4 ? '<a class="small" href="#/inbox?f=deadline&sort=deadline">ほか ' + (its.length - 4) + " 件</a>" : "") + "</div>";
      }).join("") + "</div></div></section>" +
      '<section class="card cal-list"><div class="card-h"><h2>この月の締切一覧</h2></div><div class="card-b flush" id="cal-list"></div></section>';
    list.sel.clear();
    list.cursor = -1;
    renderList($("#cal-list"), inMonth, []);
    bindList($("#cal-list"));
    $$(".cal-it", view).forEach((b) => b.addEventListener("click", () => openItem(r.items.find((i) => i.id === b.dataset.id))));
  };

  // ============================================================
  // フィルター（プロファイル・ブロックの編集、ライブプレビュー、一時的な絞り込み、改善案）
  // ============================================================
  const MENTION_L = { "": "指定なし", direct: "個人宛メンション", broadcast: "一斉メンション（@channel 等）", none: "メンションなし" };
  const csv = (a) => (a || []).join(", ");
  const parseList = (v) => String(v || "").split(/[,、\n]/).map((x) => x.trim()).filter(Boolean);
  function blockSummary(b) {
    const m = b.match, out = [];
    if (m.sources && m.sources.length) out.push(m.sources.map(srcBadge).join(""));
    if (m.keywords.length) out.push('<span class="chip">語: ' + h(m.keywords.slice(0, 6).join("・")) + (m.keywords.length > 6 ? "…" : "") + "</span>");
    if (m.exclude_keywords.length) out.push('<span class="chip">除外: ' + h(m.exclude_keywords.slice(0, 4).join("・")) + "</span>");
    if (m.channels.length) out.push('<span class="chip">#' + h(m.channels.slice(0, 4).join(" #")) + "</span>");
    if (m.senders.length) out.push('<span class="chip">送信者: ' + h(m.senders.slice(0, 4).join("・")) + "</span>");
    if (m.mention) out.push('<span class="chip">' + h(MENTION_L[m.mention]) + "</span>");
    if (m.dm !== null) out.push('<span class="chip">' + (m.dm ? "DMのみ" : "DM以外") + "</span>");
    if (m.channel_scope) out.push('<span class="chip">' + (m.channel_scope === "joined" ? "参加中のみ" : "未参加のみ") + "</span>");
    if (m.time) out.push('<span class="chip">' + h(m.time.start + "〜" + m.time.end) + "</span>");
    if (m.weekdays.length) out.push('<span class="chip">' + m.weekdays.map((w) => "月火水木金土日"[w]).join("") + "曜</span>");
    if (out.length > 1 && m.mode === "any") out.unshift('<span class="chip">どれか1つ</span>');
    return out.join("") || '<span class="muted small">条件なし（何にも当たりません）</span>';
  }
  function blockEditor(b, onSave) {
    const m = b.match;
    const ck = (name, val, on, label) => '<label class="check"><input type="checkbox" name="' + name + '" value="' + h(val) + '" ' + (on ? "checked" : "") + "><span>" + label + "</span></label>";
    openModal(
      "<h2>ブロックの編集</h2>" +
      '<form id="blk-form" class="blk-form">' +
      '<label class="field"><span>名前</span><input type="text" name="name" maxlength="40" value="' + h(b.name) + '" required></label>' +
      '<div class="field"><span>連絡網（空なら Slack・Gmail・N Lobby すべて）</span><div class="opts">' + SOURCE_KEYS.map((s) => ck("sources", s, (m.sources || []).includes(s), srcBadge(s))).join("") + "</div></div>" +
      '<label class="field"><span>キーワード（カンマ区切り。@me は自分の呼ばれ方）</span><input type="text" name="keywords" value="' + h(csv(m.keywords)) + '"></label>' +
      '<label class="field"><span>除外キーワード（含むと当たらない）</span><input type="text" name="exclude_keywords" value="' + h(csv(m.exclude_keywords)) + '"></label>' +
      '<div class="row2"><label class="field"><span>チャンネル（Slack。* 可）</span><input type="text" name="channels" value="' + h(csv(m.channels)) + '"></label>' +
      '<label class="field"><span>送信者・差出人（部分一致）</span><input type="text" name="senders" value="' + h(csv(m.senders)) + '"></label></div>' +
      '<div class="row2"><label class="field"><span>メンション</span><select name="mention">' + Object.entries(MENTION_L).map(([k, v]) => '<option value="' + k + '" ' + (m.mention === k ? "selected" : "") + ">" + v + "</option>").join("") + "</select></label>" +
      '<label class="field"><span>DM</span><select name="dm"><option value="">指定なし</option><option value="true" ' + (m.dm === true ? "selected" : "") + '>DMのみ</option><option value="false" ' + (m.dm === false ? "selected" : "") + ">DM以外</option></select></label></div>" +
      '<div class="row2"><label class="field"><span>時間帯 開始</span><input type="time" name="t_start" value="' + h(m.time ? m.time.start : "") + '"></label><label class="field"><span>終了</span><input type="time" name="t_end" value="' + h(m.time ? m.time.end : "") + '"></label></div>' +
      '<div class="field"><span>曜日</span><div class="opts">' + [..."月火水木金土日"].map((w, i) => ck("weekdays", i, m.weekdays.includes(i), w)).join("") + "</div></div>" +
      '<div class="row2"><label class="field"><span>条件の組み合わせ</span><select name="mode"><option value="all">すべて満たす</option><option value="any" ' + (m.mode === "any" ? "selected" : "") + ">どれか1つ</option></select></label>" +
      '<label class="field"><span>参加状態（Slack）</span><select name="channel_scope"><option value="">指定なし</option><option value="joined" ' + (m.channel_scope === "joined" ? "selected" : "") + '>参加中のみ</option><option value="not_joined" ' + (m.channel_scope === "not_joined" ? "selected" : "") + ">未参加のみ</option></select></label></div>" +
      '<div class="row2"><label class="field"><span>当たったら</span><select name="op">' + Object.entries(OPL).map(([k, v]) => '<option value="' + k + '" ' + (b.action.op === k ? "selected" : "") + ">" + v + "</option>").join("") + "</select></label>" +
      '<label class="field"><span>強さ: <b id="blk-v">' + b.action.value + '</b></span><input type="range" name="value" min="0" max="60" step="5" value="' + b.action.value + '"></label></div>' +
      '<div class="acts"><button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">ブロックを保存</button></div></form>',
      (panel) => {
        const f = $("#blk-form", panel);
        f.value.addEventListener("input", () => ($("#blk-v", panel).textContent = f.value.value));
        f.addEventListener("submit", (e) => {
          e.preventDefault();
          const fd = new FormData(f);
          const t = fd.get("t_start") && fd.get("t_end") ? { start: fd.get("t_start"), end: fd.get("t_end") } : null;
          onSave(Object.assign({}, b, {
            name: String(fd.get("name") || "").trim() || b.name,
            match: {
              mode: fd.get("mode"), keywords: parseList(fd.get("keywords")), exclude_keywords: parseList(fd.get("exclude_keywords")),
              channels: parseList(fd.get("channels")), senders: parseList(fd.get("senders")), kinds: m.kinds || [],
              mention: fd.get("mention"), dm: fd.get("dm") === "" ? null : fd.get("dm") === "true", channel_scope: fd.get("channel_scope"),
              time: t, weekdays: fd.getAll("weekdays").map(Number), sources: fd.getAll("sources"),
            },
            action: { op: fd.get("op"), value: +fd.get("value") },
          }));
          closeModal();
        });
      }
    );
  }
  routes.filters = async () => {
    const r = await api("./api/filters");
    let saved = JSON.stringify({ profiles: r.profiles, active_profile: r.active_profile, my_names: r.my_names, scope: r.scope, learning: r.learning });
    const draft = JSON.parse(saved);
    let editId = draft.active_profile, preview = null, pvTimer = null;
    const dirty = () => JSON.stringify(draft) !== saved;
    leaveGuard = () => !dirty() || confirm("保存していないフィルターの変更があります。破棄して移動しますか？");
    const prof = () => draft.profiles.find((p) => p.id === editId) || draft.profiles[0];
    const cats = [...new Set(r.presets.map((p) => p.category))];
    const loadPreview = () => {
      clearTimeout(pvTimer);
      pvTimer = setTimeout(async () => {
        try { preview = await post("./api/filters/preview", { profile: prof() }); } catch (e) { preview = { error: e.message }; }
        renderPreview();
      }, 250);
    };
    const renderPreview = () => {
      const el = $("#fl-preview");
      if (!el) return;
      if (!preview) { el.innerHTML = '<div class="skeleton"></div>'; return; }
      if (preview.error) { el.innerHTML = '<p class="note warn">' + h(preview.error) + "</p>"; return; }
      const p = preview;
      el.innerHTML =
        '<div class="pv-stats"><div><b class="num">' + p.levels.high + '</b><span>高</span></div><div><b class="num">' + p.levels.medium + '</b><span>中</span></div><div><b class="num">' + p.levels.low + '</b><span>低</span></div><div><b class="num">' + p.hidden + '</b><span>隠れる</span></div><div><b class="num">' + p.rescued + '</b><span>拾い上げ</span></div><div><b class="num">' + p.demoted + "</b><span>抑制</span></div></div>" +
        '<div class="small muted">上位（このフィルターで判定した場合）</div><ul class="pv-list">' +
        p.top.map((i) => '<li><span class="badge lv-' + lvOf(i) + '">' + LEVEL[lvOf(i)] + '</span><span class="pv-t">' + h((i.is_dm ? "DM " + i.sender : i.channel ? "#" + i.channel : i.sender) + "　" + (i.brief ? i.brief.text : i.summary || i.body || i.title)) + "</span></li>").join("") + "</ul>" +
        (p.hidden_items.length ? '<div class="small muted">隠れるもの</div><ul class="pv-list hid">' + p.hidden_items.map((i) => "<li>" + ICON.eyeoff + '<span class="pv-t">' + h((i.hidden && i.hidden.label ? "［" + i.hidden.label + "］" : "") + (i.body || i.title)) + "</span></li>").join("") + "</ul>" : "");
      $$("[data-hits]", view).forEach((x) => (x.textContent = (p.block_hits[x.dataset.hits] || 0) + " 件"));
    };
    const render = () => {
      const P = prof();
      view.innerHTML =
        '<div class="page-head"><div><h1>フィルター</h1><p>ブロックを並べて「欲しい連絡だけ」を上げる。Slack・Gmail・N Lobby の3つの連絡網に横断で効きます（連絡網を絞るブロックも作れます）。</p></div>' +
        '<div class="actions"><button class="btn" id="fl-focus">' + ICON.focus + "一時的に絞り込む</button>" +
        (r.share ? '<a class="btn" href="./api/filters/export?profile_id=' + encodeURIComponent(P.id) + '">' + ICON.dl + 'エクスポート</a><button class="btn" id="fl-import">読み込む</button>' : "") + "</div></div>" +
        (r.override ? '<p class="note">一時的な絞り込み中: <b>' + h(r.override.label || (r.override.mode === "focus" ? "フォーカス" : "一時プロファイル")) + "</b>（" + h(fmtTime(r.override.until, true)) + ' まで） <button class="btn sm" id="fl-ov-off">解除</button></p>' : "") +
        (r.suggestions.length ? '<section class="card sugg"><div class="card-h"><h2>判定の改善案</h2><span class="muted small">「要る / 要らない」の記録から</span></div><div class="card-b">' +
          r.suggestions.map((s) => '<div class="sugg-row"><span>' + h(s.text) + '</span><button class="btn sm primary" data-sugg="' + h(s.id) + '">適用</button></div>').join("") + "</div></section>" : "") +
        '<div class="seg" id="fl-profiles" role="tablist" aria-label="プロファイル">' +
        draft.profiles.map((p) => '<button data-pid="' + h(p.id) + '" class="' + (p.id === editId ? "on" : "") + '">' + h(p.name) + (p.id === draft.active_profile ? ' <em class="count">使用中</em>' : "") + "</button>").join("") +
        '<button id="fl-newprof" title="今のプロファイルを複製して新しく作る">' + ICON.plus + "</button></div>" +
        '<div class="fl-layout">' +
        '<section class="card"><div class="card-h"><h2>' + h(P.name) + '</h2><span class="muted small">' + h(P.description || "") + '</span><div class="right">' +
        (P.id !== draft.active_profile ? '<button class="btn sm primary" id="fl-use">このプロファイルを使う</button> ' : "") +
        '<button class="btn sm ghost" id="fl-rename">' + ICON.edit + '名前</button><button class="btn sm ghost danger" id="fl-delprof"' + (draft.profiles.length < 2 ? " disabled" : "") + ">" + ICON.trash + "</button></div></div>" +
        '<div class="card-b flush"><ul class="blk-list">' +
        (P.blocks.length ? P.blocks.map((b, i) =>
          '<li class="blk' + (b.enabled ? "" : " off") + '" data-i="' + i + '"><label class="switch" title="オン/オフ"><input type="checkbox" data-blk-on="' + i + '" ' + (b.enabled ? "checked" : "") + "><span></span></label>" +
          '<div class="blk-main"><div class="blk-name">' + h(b.name) + ' <span class="chip op-' + b.action.op + '">' + h(OPL[b.action.op]) + (["boost", "suppress"].includes(b.action.op) ? " " + b.action.value : "") + '</span><span class="small muted" data-hits="' + h(b.id) + '"></span></div>' +
          '<div class="blk-cond">' + blockSummary(b) + "</div></div>" +
          '<div class="blk-acts"><button class="btn ghost icon sm" data-blk-up="' + i + '" title="上へ"' + (i ? "" : " disabled") + '>↑</button><button class="btn ghost icon sm" data-blk-edit="' + i + '" title="編集">' + ICON.edit + '</button><button class="btn ghost icon sm danger" data-blk-del="' + i + '" title="削除">' + ICON.trash + "</button></div></li>").join("")
          : '<li class="empty">ブロックがありません。下の「ブロックを足す」から選んでください。</li>') +
        "</ul>" +
        '<div class="blk-add"><button class="btn" id="fl-add">' + ICON.plus + 'ブロックを足す</button><button class="btn ghost" id="fl-add-blank">空のブロックを作る</button></div></div></section>' +
        '<aside class="fl-side"><section class="card"><div class="card-h"><h2>プレビュー</h2><span class="muted small">保存前の判定結果</span></div><div class="card-b" id="fl-preview"></div></section>' +
        '<section class="card"><div class="card-h"><h2>自分の呼ばれ方・範囲</h2></div><div class="card-b">' +
        '<label class="field"><span>自分の呼ばれ方（@me。カンマ区切り）</span><input type="text" id="fl-names" value="' + h(csv(draft.my_names)) + '" placeholder="例: 山田, やまだ, Yamada"></label>' +
        '<label class="check"><input type="checkbox" id="fl-unjoined" ' + (draft.scope.include_unjoined_public ? "checked" : "") + '>未参加のパブリックチャンネルも対象にする（Slack）</label>' +
        '<label class="check"><input type="checkbox" id="fl-interest" ' + (draft.scope.unjoined_requires_interest ? "checked" : "") + '>未参加チャンネルは興味ブロックに当たったものだけ表示</label>' +
        '<label class="check"><input type="checkbox" id="fl-learn" ' + (draft.learning.enabled ? "checked" : "") + ">「要る / 要らない」から学習する（記録 " + r.feedback_count + " 件）</label>" +
        "</div></section></aside></div>" +
        '<div class="savebar' + (dirty() ? " dirty" : "") + '" id="savebar"><span class="msg">' + (dirty() ? "未保存の変更があります" : "保存済み") + '</span><button class="btn" id="fl-discard" ' + (dirty() ? "" : "disabled") + '>変更を破棄</button><button class="btn primary" id="save" ' + (dirty() ? "" : "disabled") + ">保存 (Ctrl+S)</button></div>";
      bind();
      renderPreview();
    };
    const changed = (pv = true) => { const y = scrollY; render(); scrollTo(0, y); if (pv) loadPreview(); };
    const save = async () => {
      try {
        const res = await api("./api/filters", { method: "PUT", body: draft });
        saved = JSON.stringify({ profiles: res.profiles, active_profile: res.active_profile, my_names: res.my_names, scope: res.scope, learning: res.learning });
        Object.assign(draft, JSON.parse(saved));
        Object.assign(r, res);
        if (!draft.profiles.some((p) => p.id === editId)) editId = draft.active_profile;
        changed();
        toast("フィルターを保存しました。一覧の重要度に反映されます", "ok");
        refreshChrome();
      } catch (e) { toast("保存できません: " + e.message, "error"); }
    };
    routes.filters.save = save;
    const bind = () => {
      const P = prof();
      $$("#fl-profiles [data-pid]").forEach((b) => b.addEventListener("click", () => { editId = b.dataset.pid; changed(); }));
      $("#fl-newprof").addEventListener("click", () => {
        if (draft.profiles.length >= 20) return toast("プロファイルは20個までです", "error");
        const name = prompt("新しいプロファイルの名前", P.name + "のコピー");
        if (!name) return;
        const id = "pr_" + Math.random().toString(36).slice(2, 8);
        draft.profiles.push({ id, name: name.slice(0, 30), description: "", blocks: JSON.parse(JSON.stringify(P.blocks)) });
        editId = id;
        changed();
      });
      const use = $("#fl-use");
      if (use) use.addEventListener("click", () => { draft.active_profile = P.id; changed(false); });
      $("#fl-rename").addEventListener("click", () => { const n = prompt("プロファイルの名前", P.name); if (n) { P.name = n.slice(0, 30); changed(false); } });
      $("#fl-delprof").addEventListener("click", () => {
        if (!confirm("プロファイル「" + P.name + "」を削除しますか？（保存するまで確定しません）")) return;
        draft.profiles = draft.profiles.filter((p) => p.id !== P.id);
        if (draft.active_profile === P.id) draft.active_profile = draft.profiles[0].id;
        editId = draft.active_profile;
        changed();
      });
      $$("[data-blk-on]", view).forEach((el) => el.addEventListener("change", () => { P.blocks[+el.dataset.blkOn].enabled = el.checked; changed(); }));
      $$("[data-blk-up]", view).forEach((el) => el.addEventListener("click", () => { const i = +el.dataset.blkUp; [P.blocks[i - 1], P.blocks[i]] = [P.blocks[i], P.blocks[i - 1]]; changed(false); }));
      $$("[data-blk-del]", view).forEach((el) => el.addEventListener("click", () => { P.blocks.splice(+el.dataset.blkDel, 1); changed(); }));
      $$("[data-blk-edit]", view).forEach((el) => el.addEventListener("click", () => {
        const i = +el.dataset.blkEdit;
        blockEditor(P.blocks[i], (nb) => { P.blocks[i] = nb; changed(); });
      }));
      $("#fl-add-blank").addEventListener("click", () => blockEditor({ id: "b_" + Math.random().toString(36).slice(2, 10), preset: null, name: "新しいブロック", enabled: true,
        match: { mode: "all", keywords: [], exclude_keywords: [], channels: [], senders: [], kinds: [], mention: "", dm: null, channel_scope: "", time: null, weekdays: [], sources: [] },
        action: { op: "boost", value: 20 } }, (nb) => { P.blocks.push(nb); changed(); }));
      $("#fl-add").addEventListener("click", () => {
        const have = new Set(P.blocks.map((b) => b.preset).filter(Boolean));
        openModal("<h2>ブロックを足す</h2><p class=\"sub small\">よく使う条件のひな形です。足したあとで自由に編集できます。</p><div class=\"palette\">" +
          cats.map((c) => "<h3>" + h(c) + '</h3><div class="pal-grid">' + r.presets.filter((p) => p.category === c).map((p) =>
            '<button class="pal" data-preset="' + h(p.preset) + '"' + (have.has(p.preset) ? " disabled" : "") + "><b>" + h(p.name) + '</b><span class="small muted">' + h(p.description) + "</span>" + (have.has(p.preset) ? '<span class="chip">追加済み</span>' : "") + "</button>").join("") + "</div>").join("") +
          '</div><div class="acts"><button class="btn" data-close>閉じる</button></div>', (panel) => {
          $$("[data-preset]", panel).forEach((b) => b.addEventListener("click", () => {
            const p = r.presets.find((x) => x.preset === b.dataset.preset);
            P.blocks.push({ id: "p_" + p.preset, preset: p.preset, name: p.name, enabled: true, match: JSON.parse(JSON.stringify(p.match)), action: Object.assign({}, p.action) });
            closeModal();
            changed();
          }));
        });
      });
      $("#fl-names").addEventListener("change", (e) => { draft.my_names = parseList(e.target.value); changed(); });
      $("#fl-unjoined").addEventListener("change", (e) => { draft.scope.include_unjoined_public = e.target.checked; changed(); });
      $("#fl-interest").addEventListener("change", (e) => { draft.scope.unjoined_requires_interest = e.target.checked; changed(); });
      $("#fl-learn").addEventListener("change", (e) => { draft.learning.enabled = e.target.checked; changed(); });
      $("#save").addEventListener("click", save);
      $("#fl-discard").addEventListener("click", () => { Object.assign(draft, JSON.parse(saved)); if (!draft.profiles.some((p) => p.id === editId)) editId = draft.active_profile; changed(); });
      $$("[data-sugg]", view).forEach((b) => b.addEventListener("click", async () => {
        if (dirty() && !confirm("保存していない変更は破棄されます。改善案を適用しますか？")) return;
        try { await post("./api/suggestions/apply", { id: b.dataset.sugg }); toast("改善案を適用しました", "ok"); leaveGuard = null; refreshChrome(); routes.filters(); } catch (e) { toast(e.message, "error"); }
      }));
      const off = $("#fl-ov-off");
      if (off) off.addEventListener("click", async () => { try { await post("./api/override", { override: null }); refreshChrome(); leaveGuard = null; routes.filters(); } catch (e) { toast(e.message, "error"); } });
      $("#fl-focus").addEventListener("click", () => focusDialog(P));
      const imp = $("#fl-import");
      if (imp) imp.addEventListener("click", () => {
        const inp = document.createElement("input");
        inp.type = "file"; inp.accept = "application/json,.json";
        inp.addEventListener("change", async () => {
          try {
            const data = JSON.parse(await inp.files[0].text());
            await post("./api/filters/import", { data });
            toast("読み込みました", "ok"); leaveGuard = null; routes.filters();
          } catch (e) { toast("読み込めません: " + e.message, "error"); }
        });
        inp.click();
      });
    };
    render();
    loadPreview();
  };
  function focusDialog(P) {
    const until = new Date(Date.now() + 3 * 3600000);
    const local = (d) => ymd(d) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
    openModal('<h2>一時的に絞り込む</h2><p class="sub small">試験前など、しばらくの間だけ選んだブロック・キーワードに当たる連絡だけを表示します。時間が来たら自動で元に戻ります。</p>' +
      '<form id="ov-form"><div class="field"><span>見たいブロック</span><div class="opts">' + P.blocks.filter((b) => ["boost", "pin"].includes(b.action.op)).map((b) => '<label class="check"><input type="checkbox" name="b" value="' + h(b.id) + '"><span>' + h(b.name) + "</span></label>").join("") + "</div></div>" +
      '<label class="field"><span>キーワード（カンマ区切り）</span><input type="text" name="kw" placeholder="例: 試験, レポート"></label>' +
      '<label class="check"><input type="checkbox" name="dm" checked>DM は常に表示</label>' +
      '<div class="row2"><label class="field"><span>名前</span><input type="text" name="label" maxlength="40" value="試験前"></label><label class="field"><span>終わり</span><input type="datetime-local" name="until" value="' + local(until) + '"></label></div>' +
      '<div class="acts"><button type="button" class="btn" data-close>キャンセル</button><button class="btn primary" type="submit">' + ICON.focus + "絞り込む</button></div></form>", (panel) => {
      $("#ov-form", panel).addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await post("./api/override", { override: { mode: "focus", block_ids: fd.getAll("b"), keywords: parseList(fd.get("kw")), keep_dm: !!fd.get("dm"), label: fd.get("label"), until: new Date(fd.get("until")).toISOString() } });
          closeModal(); toast("一時的な絞り込みを始めました", "ok"); refreshChrome(); leaveGuard = null; onRoute();
        } catch (err) { toast(err.message, "error"); }
      });
    });
  }
  $("#ov-pill").addEventListener("click", () => go("filters"));

  // ============================================================
  // セットアップ・使い方（定期チェック基本形。学校アカウント＋フィルターだけで完結）
  // ============================================================

  // コンシェルジュ: 提案→確認後適用。既定は端末内処理。自分のGemini APIキーを設定した場合だけ、
  // 伏せ字にした指示文を外部AIに送って翻訳させる（連絡本文は送らない）。
  const conciergeLog = [];
  routes.concierge = async () => {
    const ai = await api("./api/concierge/ai").catch(() => ({ configured: false }));
    view.innerHTML =
      '<div class="page-head"><div><h1>コンシェルジュ</h1><p>フィルター操作と整理整頓をお願いできます。変更は提案だけして、適用は確認後です。' +
      (ai.configured ? '外部AI接続中: 送るのは伏せ字にした指示文だけです。連絡の本文・件名は端末から出しません。'
                     : 'いまは端末内処理です。下で自分のGemini APIキーを設定すると、指示文だけを外部AIに送って賢くなります（連絡本文は送りません）。') + '</p></div></div>' +
      '<section class="card"><div class="card-b" id="cg-log" aria-live="polite"></div>' +
      '<div class="card-b"><label class="field"><span>お願い（例: 最重要以外来ないように／同好会の告知は拾って／取り消し）</span>' +
      '<input type="text" id="cg-input" placeholder="最重要以外来ないように" autocomplete="off"></label>' +
      '<button class="btn primary" id="cg-send">送る</button></div></section>' +
      '<section class="card"><div class="card-h"><h2>外部AI（任意）</h2><span class="muted small">' + (ai.configured ? '接続中' : '未設定（端末内処理）') + '</span></div><div class="card-b">' +
      '<p class="note small">自分のGemini APIキーを入れると、コンシェルジュが自然な言い方を理解できるようになります。キーはこの端末内に暗号化して保存し、画面には二度と表示しません。外部AIに送るのは、名前・メール・番号などを伏せた指示文だけです。連絡の本文・件名・送信者一覧は送りません。キーは Google AI Studio（aistudio.google.com/apikey）で無料で作れます。</p>' +
      '<label class="field"><span>Gemini APIキー</span><input type="password" id="cg-key" placeholder="' + (ai.configured ? '設定済み（変える時だけ入力）' : 'AIza…') + '" autocomplete="off"></label>' +
      '<button class="btn primary" id="cg-key-save">キーを保存</button> ' +
      (ai.configured ? '<button class="btn" id="cg-key-clear">接続をやめる</button>' : '') +
      '</div></section>';
    $("#cg-key-save").addEventListener("click", async () => {
      const key = $("#cg-key").value.trim();
      if (!key) { toast("APIキーを入力してください", "error"); return; }
      try { await api("./api/concierge/ai", { method: "PUT", body: { apiKey: key } }); toast("外部AIを接続しました", "ok"); routes.concierge(); }
      catch (e) { toast(e.message, "error"); }
    });
    const clearBtn = $("#cg-key-clear");
    if (clearBtn) clearBtn.addEventListener("click", async () => {
      await api("./api/concierge/ai", { method: "PUT", body: { clear: true } }).catch(() => {});
      toast("外部AI接続をやめました（端末内処理に戻ります）", "ok"); routes.concierge();
    });
    const logEl = $("#cg-log");
    const renderLog = () => {
      logEl.innerHTML = conciergeLog.length ? conciergeLog.map((m, i) =>
        '<p class="' + (m.who === "me" ? "cg-me" : "cg-bot") + '">' + h(m.text).replace(/\n/g, "<br>") +
        (m.proposal && !m.done ? ' <button class="btn sm primary" data-cg-apply="' + i + '">適用する</button> <button class="btn sm" data-cg-dismiss="' + i + '">やめる</button>' : "") +
        // v40: 確認質問の候補（押すとその言い方で送る）
        (m.choices && m.choices.length && i === conciergeLog.length - 1 ? '<span class="cg-choices">' + m.choices.map((c) => ' <button class="btn sm" data-cg-choice="' + h(c) + '">' + h(c) + "</button>").join("") + "</span>" : "") + "</p>").join("")
        : '<p class="muted">「同好会の告知は拾って」のようにお願いしてみてください。</p>';
      $$("[data-cg-apply]", logEl).forEach((b) => b.addEventListener("click", async () => {
        const m = conciergeLog[Number(b.dataset.cgApply)];
        try {
          const r = await post("./api/concierge/apply", { proposal: m.proposal });
          m.done = true;
          conciergeLog.push({ who: "bot", text: r.message || "適用しました" });
          toast("適用しました", "ok"); refreshChrome();
        } catch (e) { conciergeLog.push({ who: "bot", text: "適用できません: " + e.message }); }
        renderLog();
      }));
      $$("[data-cg-choice]", logEl).forEach((b) => b.addEventListener("click", () => { $("#cg-input").value = b.dataset.cgChoice; send(); }));
      $$("[data-cg-dismiss]", logEl).forEach((b) => b.addEventListener("click", () => {
        conciergeLog[Number(b.dataset.cgDismiss)].done = true;
        conciergeLog.push({ who: "bot", text: "分かりました。何も変更していません。" });
        renderLog();
      }));
    };
    const send = async () => {
      const input = $("#cg-input");
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      conciergeLog.push({ who: "me", text });
      renderLog();
      try {
        const r = await post("./api/concierge/chat", { message: text });
        conciergeLog.push({ who: "bot", text: r.reply, proposal: r.proposal || null, choices: r.choices || null });
      } catch (e) { conciergeLog.push({ who: "bot", text: "うまく処理できません: " + e.message }); }
      renderLog();
    };
    $("#cg-send").addEventListener("click", send);
    // v40: 日本語入力の変換確定の Enter で送らない（以前は変換途中の文が送られていた）
    $("#cg-input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) send(); });
    renderLog();
  };

  routes.setup = async () => {
    const [rs, st, u, fl] = await Promise.all([api("./api/settings"), api("./api/status"), refreshUpdate(), api("./api/filters")]);
    const s = rs.settings;
    const hubSt = (src) => (st.hub || []).find((x) => x.source === src) || { queue: {} };
    const perm = "Notification" in window ? Notification.permission : "unsupported";
    const step = (n, title, body, done) => '<section class="card setup-step' + (done ? " done" : "") + '"><div class="card-h"><span class="step-n">' + (done ? ICON.check : n) + "</span><h2>" + title + '</h2></div><div class="card-b">' + body + "</div></section>";
    const COURSE_KEYS = ["course_class", "course_common", "plusone"];
    const courseMissing = (pid) => {
      const p = fl.profiles.find((x) => x.id === pid);
      const have = new Set(((p && p.blocks) || []).map((b) => b.preset));
      return COURSE_KEYS.filter((k) => !have.has(k)).map((k) => (fl.presets.find((x) => x.preset === k) || { name: k }).name);
    };
    const COURSE_CH = { online: ["olcp_ユニット*", "olcp_授業*", "olcp_イベント交流*"], real: ["<年度>_通学*", "<年度>_リアル*", "通学_授業_*"], net: ["普通科_お知らせ*", "info_*"] };
    const EXTRA = { morning_digest: "朝の締切まとめ（任意・締切が近い連絡を朝に1回）", deadline_calendar: "締切カレンダー", unread_nudge: "未読の重要を再通知", channel_health: "チャンネルの健康度", filter_share: "フィルターの共有（書き出し・読み込み）", quiet_batch: "おやすみ時間の分をまとめて送る" };
    view.innerHTML =
      '<div class="page-head"><div><h1>セットアップ・使い方</h1><p>基本は「学校アカウントでログイン＋フィルターを選ぶ」だけ。約15分ごとの定期チェックで Slack・Gmail・N Lobby をまとめて見ます。</p></div></div>' +
      '<p class="note">このツールは<b>読み取り専用</b>です。Slack のチャンネル参加・リアクション・送信、Gmail の既読化・ラベル変更・送信、N Lobby の操作は一切しません。ログイン情報・パスワードは保存しません。配布・利用の前に、学校のルールを確認してください。</p>' +
      '<div class="setup-steps">' +
      step(1, "学校アカウント", '<p class="small sub">ログインは各サービスの画面で本人が行います（このサイトには入力しません）。ここには表示用の情報だけを入れます。</p>' +
        '<div class="form-grid"><label class="field"><span>Slack ワークスペース（your-school.slack.com の your-school）</span><input type="text" id="su-domain" value="' + h(s.workspace.domain) + '" placeholder="your-school"></label>' +
        '<label class="field"><span>アカウントの目印（任意。パスワードは入れない）</span><input type="text" id="su-hint" value="' + h(s.workspace.account_hint) + '" placeholder="例: 学校の Google アカウント"></label></div>' +
        '<label class="field"><span>自分の呼ばれ方（メンションなしの呼びかけも拾う。カンマ区切り）</span><input type="text" id="su-names" value="' + h(s.workspace.my_names.join(", ")) + '"></label>', !!(s.workspace.domain && s.workspace.my_names.length)) +
      step(2, "連絡網（Slack・Gmail・N Lobby）", '<p class="small sub">同じ学校アカウントの3つの連絡網をまとめて見ます。使わないものはオフにできます。同じ連絡が複数に来たら1件に束ねて「Slack＋Gmail」のように出所を表示します。</p><div class="src-toggles">' +
        SOURCE_KEYS.map((src) => {
          const x = hubSt(src);
          return '<label class="check src-toggle">' + '<input type="checkbox" data-src-on="' + src + '" ' + (s.hub.sources[src].enabled ? "checked" : "") + ">" + srcBadge(src) +
            '<span class="small muted">' + (st.mode === "mock" ? "モック表示中" : x.queue.exists ? "記録 " + x.record_count + " 件・最終 " + h(fmtTime(x.queue.mtime)) : "収集部の記録がまだありません") + "</span></label>";
        }).join("") + "</div>" +
        '<label class="check"><input type="checkbox" id="su-merge" ' + (s.hub.merge.enabled ? "checked" : "") + ">同じ連絡を1件に束ねる（名寄せ）</label>", true) +
      step(3, "コースを選ぶ（Slack の授業チャンネル）", '<p class="small sub">選んだコースで、授業系ブロック「自分の授業・ユニット連絡」の対象チャンネルが切り替わります。全コース共通の連絡（info_ / 普通科_ / 自分の オン通_ チャンネル・DM）はどのコースでも対象です。Gmail・N Lobby はコースで変わりません。</p><div class="opts">' +
        [["", "未選択"], ["online", "オンラインキャンパス"], ["real", "リアルキャンパス（通学）"], ["net", "ネットコース"]].map(([v, l]) => '<label class="check"><input type="radio" name="su-course" value="' + v + '" ' + ((s.course.type || "") === v ? "checked" : "") + ">" + h(l) + "</label>").join("") +
        '</div><p class="small muted" id="su-course-ch"></p>' +
        '<label class="check"><input type="checkbox" id="su-plusone" ' + (s.course.plusone ? "checked" : "") + '><span>+ONE 授業を受けている <span class="small muted">（&lt;年度&gt;plusone_ の参加中チャンネルを上げる。コースとは別）</span></span></label>' +
        '<label class="check"><input type="checkbox" id="su-course-add" ' + (courseMissing(fl.active_profile).length ? "checked" : "") + '><span>選んだプロファイルに無いコース系ブロックだけを足す <span class="small muted" id="su-course-miss"></span></span></label>' +
        '<p class="note">コースを変えても、作ったり編集したりしたブロックは書き換えません。変わるのは、ブロックのチャンネル欄の <code class="mono">@course</code>（コースの授業チャンネル）と <code class="mono">@plusone</code>（+ONE。オフなら何にも当たらない）が指す先だけです。チャンネル名は年度を固定せず、接頭辞で判定します。</p>', !!s.course.type) +
      step(4, "フィルターを選ぶ", '<p class="small sub">まずは既定のプロファイルから。あとで「フィルター」画面でブロックを自由に編集できます。</p><div class="opts">' +
        fl.profiles.map((p) => '<label class="check"><input type="radio" name="su-prof" value="' + h(p.id) + '" ' + (p.id === fl.active_profile ? "checked" : "") + "><span><b>" + h(p.name) + '</b> <span class="small muted">' + h(p.description || "") + "</span></span></label>").join("") +
        '</div><p><a class="btn sm" href="#/filters">フィルターを編集する</a></p>', true) +
      step(5, "通知", '<label class="check"><input type="checkbox" id="su-browser" ' + (s.notify.browser ? "checked" : "") + ">このサイトを開いている間、ブラウザの通知で知らせる</label>" +
        (perm === "default" ? '<p><button class="btn sm primary" id="su-perm">ブラウザ通知を許可</button></p>' : '<p class="small muted">ブラウザ通知: ' + ({ granted: "許可済み", denied: "ブロックされています（ブラウザの設定から変更）", unsupported: "このブラウザは非対応" }[perm] || perm) + "</p>") +
        '<p class="small muted">サイトを閉じていても、定期チェック（tick.py）が約15分ごとに判定・通知の記録を行い、次に開いたときにベルにまとめて出ます。</p>', perm === "granted") +
      step(6, "遠隔アップデート", (u ? '<p class="small">現在 <b>v' + h(u.versions.app) + "</b>（プリセット " + h(u.versions.presets) + "／ルール " + h(u.versions.rules) + "）・" + (u.configured ? "最終確認 " + h(u.last_check ? fmtTime(u.last_check) : "—") : "更新元は未設定") + "</p>" : "") +
        '<p class="small sub">配布元が更新を出すと、定期チェックのたびに自動で最新になります（あなたの操作は不要）。設定・既読などのデータは書き換えません。更新元URLは配布元から案内されたものを「設定 → 遠隔アップデート」に入れます。未設定でもそのまま使えます。</p>', !!(u && u.configured)) +
      step(7, "追加機能（任意・既定はオフ）", "" +
        Object.entries(EXTRA).map(([k, l]) => '<label class="check"><input type="checkbox" data-extra="' + k + '" ' + (s.extras[k].enabled ? "checked" : "") + ">" + h(l) + "</label>").join("") +
        '<label class="field"><span>朝の締切まとめの時刻</span><input type="time" id="su-digest-time" value="' + h((s.extras.morning_digest && s.extras.morning_digest.time) || "07:30") + '"></label>', false) +
      "</div>" +
      '<div class="setup-done"><button class="btn primary" id="su-save">' + ICON.check + (s.setup_done ? "保存する" : "保存してセットアップを完了") + "</button>" + (s.setup_done ? '<span class="small muted">セットアップは完了しています</span>' : "") + "</div>" +
      '<section class="card"><div class="card-h"><h2>定期チェックの設定（PCで1回だけ）</h2></div><div class="card-b">' +
      '<p class="small">約15分ごとに <code class="mono">tick.py</code> を1回動かします（常駐は不要）。リアルタイムで受け取りたい人だけ、PC常駐や VPS を任意で使えます。詳しくは <code class="mono">SETUP-GUIDE.md</code>。</p>' +
      '<pre class="code">*/15 * * * * cd ~/MagnetHub/site &amp;&amp; python3 tick.py &gt;&gt; data/tick.log 2&gt;&amp;1</pre></div></section>';
    const body = () => {
      const sources = {};
      SOURCE_KEYS.forEach((src) => (sources[src] = { enabled: $('[data-src-on="' + src + '"]').checked }));
      const extras = {};
      $$("[data-extra]").forEach((el) => (extras[el.dataset.extra] = { enabled: el.checked }));
      if (extras.morning_digest) extras.morning_digest.time = ($("#su-digest-time") || {}).value || "07:30";
      return {
        workspace: { domain: $("#su-domain").value.trim(), account_hint: $("#su-hint").value.trim(), my_names: parseList($("#su-names").value) },
        hub: { sources, merge: { enabled: $("#su-merge").checked } },
        notify: { browser: $("#su-browser").checked },
        course: { type: ($('input[name="su-course"]:checked') || { value: "" }).value, plusone: $("#su-plusone").checked },
        extras, setup_done: true,
      };
    };
    const courseInfo = () => {
      const v = ($('input[name="su-course"]:checked') || { value: "" }).value;
      $("#su-course-ch").textContent = v ? "対象: " + COURSE_CH[v].join(" / ") : "未選択: 「自分の授業・ユニット連絡」は何にも当たりません（共通の連絡はそのまま対象）";
      const pid = ($('input[name="su-prof"]:checked') || {}).value || fl.active_profile;
      const miss = courseMissing(pid);
      $("#su-course-miss").textContent = miss.length ? "（足すもの: " + miss.join("、") + "）" : "（このプロファイルには入っています）";
    };
    $$('input[name="su-course"], input[name="su-prof"]').forEach((el) => el.addEventListener("change", courseInfo));
    courseInfo();
    const perm2 = $("#su-perm");
    if (perm2) perm2.addEventListener("click", async () => { try { await Notification.requestPermission(); } catch (e) { /* 非対応 */ } routes.setup(); });
    $("#su-save").addEventListener("click", async () => {
      try {
        await api("./api/settings", { method: "PUT", body: { settings: body() } });
        const pid = ($('input[name="su-prof"]:checked') || {}).value;
        if (pid && pid !== fl.active_profile) await post("./api/filters/activate", { profile_id: pid });
        let added = [];
        if ($("#su-course-add").checked) added = (await post("./api/filters/course-blocks", { profile_id: pid || fl.active_profile })).added || [];
        await loadCfg();
        allFacets = null;
        toast(added.length ? "保存しました（足したブロック: " + added.join("、") + "）" : "保存しました", "ok");
        refreshChrome();
        routes.setup();
      } catch (e) { toast("保存できません: " + e.message, "error"); }
    });
  };
  setTimeout(() => { pollNotifications(); refreshUpdate(); }, 1200);
  setInterval(refreshUpdate, 300000);

  // ---------- グローバル操作 ----------
  $("#refresh-btn").addEventListener("click", () => { allFacets = null; refreshChrome(); onRoute(); });
  function showHelp() {
    openModal(
      "<h2>キーボードショートカット</h2><div class='keys'>" +
      [["j / k", "次 / 前の項目"], ["Enter / o", "項目を開く"], ["x", "選択の切り替え"], ["Shift+A", "すべて選択"], ["e", "既読 / 未読の切り替え"],
        ["f", "スター"], ["g d / g i", "ダッシュボード / 新着へ"], ["g c", "設定へ"], ["r", "再読み込み"], ["Esc", "閉じる"], ["Ctrl+S", "設定を保存"]]
        .map(([k, d]) => "<div><kbd>" + h(k) + "</kbd></div><div>" + h(d) + "</div>").join("") +
      "</div><div class='acts'><button class='btn' data-close>閉じる</button></div>"
    );
  }
  $("#help-btn").addEventListener("click", showHelp);

  let gPending = false;
  document.addEventListener("keydown", async (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "s" && current.name === "settings") {
      e.preventDefault();
      if (routes.settings.save && !$("#save").disabled) routes.settings.save();
      return;
    }
    if (e.key === "Escape") {
      if (!$("#modal").hidden) return closeModal();
      if (!$("#drawer").hidden) return closeDrawer();
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      return;
    }
    const tag = (e.target.tagName || "").toLowerCase();
    if (["input", "textarea", "select"].includes(tag) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!$("#modal").hidden) return;
    if (gPending) {
      gPending = false;
      const dest = { d: "dashboard", i: "inbox", c: "settings", m: "status" }[e.key];
      if (dest) { e.preventDefault(); go(dest); }
      return;
    }
    if (e.key === "g") { gPending = true; setTimeout(() => (gPending = false), 1200); return; }
    if (e.key === "?") return showHelp();
    if (e.key === "r") { allFacets = null; refreshChrome(); return onRoute(); }
    if (!list.items.length || !$(".row", view)) return;
    const it = list.items[list.cursor];
    try {
      if (e.key === "j") { setCursor(list.cursor + 1); if (!$("#drawer").hidden) openItem(list.items[list.cursor]); }
      else if (e.key === "k") { setCursor(list.cursor - 1); if (!$("#drawer").hidden) openItem(list.items[list.cursor]); }
      else if ((e.key === "Enter" || e.key === "o") && it) openItem(it);
      else if (e.key === "x" && it) toggleSel(it.id, !list.sel.has(it.id), list.cursor, false);
      else if (e.key === "A" && e.shiftKey) $("#sel-all") && $("#sel-all").click();
      else if (e.key === "e") {
        const ids = list.sel.size ? [...list.sel] : it ? [it.id] : [];
        const target = ids.length ? !list.items.find((x) => x.id === ids[0]).read : true;
        if (ids.length) await setFlag(ids, "read", target);
      } else if (e.key === "f" && it) await setFlag([it.id], "star", !it.starred);
    } catch (err) { toast(err.message, "error"); }
  });
  window.addEventListener("beforeunload", (e) => {
    if (leaveGuard && current.name === "settings" && $("#save") && !$("#save").disabled) { e.preventDefault(); e.returnValue = ""; }
  });

  // ---------- 端末内の自動収集（ログイン直後＋定期）と画面の結線 ----------
  window.addEventListener("magnethub:collect-start", () => { refreshChrome(); });
  window.addEventListener("magnethub:collected", () => { dashDirty = true; poll(); redrawDashboardIfIdle(); });
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-login]");
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    const how = await window.magnetHub.openLogin(b.dataset.login);
    toast(how === "in-app" ? "公式ログイン画面を開きました。ログインが終わると自動で収集します" : how === "external" ? "ブラウザで公式ログイン画面を開きました。ログイン後、ベルの「今すぐ確認」で収集します" : "ログイン画面を開けませんでした", how ? "ok" : "error");
  }, true);

  // ---------- 起動 ----------
  loadCfg();
  const hideSplash = () => { const sp = document.getElementById("mh-splash"); if (sp && !sp.classList.contains("done")) { sp.classList.add("done"); setTimeout(() => sp.remove(), 600); } };
  window.__mhHideSplash = hideSplash;
  // v40: 読み込み画面の進み具合（アプリ版は boot-web.js の段階の続き。Web版はここから）
  const splashStep = window.__mhSplashStep || ((p, t) => {
    const sp = document.getElementById("mh-splash"), bar = sp && sp.querySelector(".mh-splash-bar"), sub = document.getElementById("mh-splash-sub");
    if (!bar || sp.classList.contains("done") || p < (Number(bar.getAttribute("aria-valuenow")) || 0)) return;
    bar.setAttribute("aria-valuenow", String(p)); bar.querySelector("b").style.transform = "scaleX(" + Math.max(0.06, p / 100) + ")";
    if (sub && t) sub.textContent = t;
  });
  splashStep(85, "連絡を整理しています…");
  refreshChrome().then(() => api("./api/items?limit=1&sort=new").then((r) => { if (r.items[0]) knownLatest = r.items[0].created_at; }).catch(() => {}));
  // v40: 最初の画面を描き終えてから消す（以前は onRoute の開始直後＝描画前に消え、空の画面が一瞬見えていた）。
  // 5秒を超えたら待たずに消す（読み込み中の骨組み表示へ）
  Promise.race([onRoute().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]).then(() => {
    splashStep(100, "準備ができました");
    requestAnimationFrame(() => requestAnimationFrame(hideSplash));
  });
  setInterval(poll, 30000);
})();

/* 背景（映像／写真ローテーション／静止）は bg-player.js（v35）。設定は「設定 → 背景」 */

/* Liquid Glass: 光の追従 / タブの滑るインジケータ / 数字カウントアップ */
(() => {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ポインタ位置でガラスの反射光を動かす（--mx/--my） */
  if (!reduced && window.matchMedia("(pointer: fine)").matches) {
    let raf = 0, ev = null;
    document.addEventListener("pointermove", (e) => {
      ev = e;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const el = ev.target.closest && ev.target.closest(".card, .kpi, .btn, .src-stat");
        if (!el) return;
        const r = el.getBoundingClientRect();
        el.style.setProperty("--mx", ((ev.clientX - r.left) / r.width * 100).toFixed(1) + "%");
        el.style.setProperty("--my", ((ev.clientY - r.top) / r.height * 100).toFixed(1) + "%");
      });
    }, { passive: true });
  }

  /* セグメントタブ: 選択ピルがスプリングで滑る */
  const placeThumb = (seg) => {
    const thumb = seg.querySelector(".seg-thumb");
    const on = seg.querySelector("button.on");
    if (!thumb || !on) { if (thumb) thumb.style.opacity = "0"; return; }
    const prev = parseFloat(seg.dataset.lensX || "NaN");
    const dist = isFinite(prev) ? Math.abs(on.offsetLeft - prev) : 0;
    seg.dataset.lensX = on.offsetLeft;
    thumb.style.opacity = "1";
    thumb.style.width = on.offsetWidth + "px";
    /* レンズ移動: 距離に応じて伸びながら移動し、通過するラベルが膨らむ */
    const stretch = reduced || dist < 4 ? 1 : Math.min(1.45, 1 + dist / 260);
    thumb.style.transform = "translateX(" + on.offsetLeft + "px) scaleX(" + stretch + ")";
    if (dist >= 4 && !reduced) {
      seg.classList.add("traveling");
      const lo = Math.min(prev, on.offsetLeft), hi = Math.max(prev, on.offsetLeft);
      seg.querySelectorAll("button").forEach((b) => {
        if (b.offsetLeft > lo && b.offsetLeft < hi) b.classList.add("lens-pass");
      });
      clearTimeout(seg._lensT);
      seg._lensT = setTimeout(() => {
        seg.classList.remove("traveling");
        seg.querySelectorAll(".lens-pass").forEach((b) => b.classList.remove("lens-pass"));
        thumb.style.transform = "translateX(" + on.offsetLeft + "px)";
      }, 380);
    }
  };
  const enhanceSegs = (root) => {
    root.querySelectorAll(".seg:not(.lg)").forEach((seg) => {
      seg.classList.add("lg");
      const thumb = document.createElement("span");
      thumb.className = "seg-thumb";
      thumb.setAttribute("aria-hidden", "true");
      seg.prepend(thumb);
      requestAnimationFrame(() => placeThumb(seg));
      seg.addEventListener("click", (e) => {
        const b = e.target.closest("button");
        if (!b) return;
        /* クリック直後に .on が移る実装/再描画のどちらでも追従する */
        requestAnimationFrame(() => placeThumb(seg));
        setTimeout(() => placeThumb(seg), 60);
      });
    });
    root.querySelectorAll(".seg.lg").forEach(placeThumb);
  };

  /* KPI・ソース統計の数字カウントアップ */
  const countUp = (el) => {
    if (el.dataset.counted) return;
    const node = [...el.childNodes].find((n) => n.nodeType === 3 && /\d/.test(n.textContent));
    if (!node) return;
    const target = parseInt(node.textContent.replace(/[^\d]/g, ""), 10);
    if (!isFinite(target)) return;
    el.dataset.counted = "1";
    if (reduced || target === 0) return;
    const t0 = performance.now(), dur = 750;
    const tick = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 4);
      node.textContent = String(Math.round(target * eased));
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  const enhanceNumbers = (root) => {
    root.querySelectorAll(".kpi .v, .src-stat-v").forEach(countUp);
  };

  /* ボタン: 引っ張ると少し伸びて、離すとスプリングで戻る */
  if (!reduced && window.matchMedia("(pointer: fine)").matches) {
    document.addEventListener("pointerdown", (e) => {
      const btn = e.target.closest && e.target.closest(".btn:not(.ghost)");
      if (!btn) return;
      const sx = e.clientX, sy = e.clientY;
      const move = (ev) => {
        const dx = Math.max(-7, Math.min(7, (ev.clientX - sx) * .22));
        const dy = Math.max(-5, Math.min(5, (ev.clientY - sy) * .22));
        if (Math.abs(dx) + Math.abs(dy) > 1.5) btn.classList.add("pulling");
        btn.style.setProperty("--pull-x", dx.toFixed(1) + "px");
        btn.style.setProperty("--pull-y", dy.toFixed(1) + "px");
      };
      const up = () => {
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", up);
        btn.classList.remove("pulling");
        btn.style.setProperty("--pull-x", "0px");
        btn.style.setProperty("--pull-y", "0px");
      };
      document.addEventListener("pointermove", move, { passive: true });
      document.addEventListener("pointerup", up);
    }, { passive: true });
  }

  /* 静止時負荷ゼロ: 非表示タブでは背景アニメーションを止める */
  document.addEventListener("visibilitychange", () => {
    document.documentElement.classList.toggle("paused", document.hidden);
  });

  const view = document.querySelector("#view");
  const enhance = () => { enhanceSegs(document); enhanceNumbers(document); };
  if (view) new MutationObserver(() => requestAnimationFrame(enhance)).observe(view, { childList: true });
  window.addEventListener("resize", () => document.querySelectorAll(".seg.lg").forEach(placeThumb));
  enhance();
})();

/* Liquid Glass llms.txt: sweepPage(turn) + slide-to-confirm(drag) 軽量再現 */
(() => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // turn: ナビ遷移で色の波が横切る（静止時負荷ゼロ、遷移時のみ生成）
  document.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest('.nav nav a[href^="#/"]');
    if (!a || reduced || a.classList.contains("active")) return;
    const s = document.createElement("div"); s.className = "lg-sweep";
    document.body.appendChild(s);
    document.documentElement.classList.add("lg-lean");
    requestAnimationFrame(() => s.classList.add("go"));
    setTimeout(() => { s.remove(); document.documentElement.classList.remove("lg-lean"); }, 800);
  });
  // drag: [data-lg-slide] をスライド確定トラック化。端まで引くと click を発火、離すと戻る
  const enhanceSlide = (root) => root.querySelectorAll("[data-lg-slide]:not(.lg-done)").forEach((el) => {
    el.classList.add("lg-done");
    const track = document.createElement("div"); track.className = "lg-slide";
    track.setAttribute("role", "button"); track.setAttribute("aria-label", el.textContent.trim());
    track.innerHTML = '<div class="fill"></div><div class="label"></div><div class="thumb">›</div>';
    track.querySelector(".label").textContent = el.textContent.trim() + "（右へスライド）";
    el.replaceWith(track);
    const thumb = track.querySelector(".thumb"), fill = track.querySelector(".fill");
    let drag = null;
    thumb.addEventListener("pointerdown", (e) => { drag = e.clientX; track.classList.add("dragging"); thumb.setPointerCapture(e.pointerId); });
    thumb.addEventListener("pointermove", (e) => {
      if (drag === null) return;
      const max = track.clientWidth - 48;
      const x = Math.max(0, Math.min(max, e.clientX - drag));
      thumb.style.left = (3 + x) + "px"; fill.style.width = (x + 48) + "px";
      if (x >= max - 2) { drag = null; track.classList.remove("dragging"); el.click(); }
    });
    const end = () => { if (drag !== null) { drag = null; track.classList.remove("dragging"); thumb.style.left = "3px"; fill.style.width = "0"; } };
    thumb.addEventListener("pointerup", end); thumb.addEventListener("pointercancel", end);
  });
  const view = document.querySelector("#view");
  if (view) new MutationObserver(() => enhanceSlide(view)).observe(view, { childList: true, subtree: true });
  enhanceSlide(document);
})();
