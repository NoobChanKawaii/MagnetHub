/* ミニゲーム画面（v36 ベータ）。決定論コアは game-core.js（MHGameCore）。
   - 記録・表示名・端末IDは端末内 localStorage（mh_game_*）だけ。ランキングURLを設定した時だけ、
     表示名とリプレイ証明をそのURLへ送る（連絡の内容などは送らない）。既定は空＝通信しない。
   - 描画は canvas。遊んでいる間だけ requestAnimationFrame を回し、非表示・画面移動で止める。
   - 進行（シミュレーション）は固定 tick。実時間は「何 tick 進めるか」と証明の参考値（realMs）にだけ使う。 */
(function (root) {
  "use strict";
  if (typeof document === "undefined") return;
  const C = root.MHGameCore;
  const STEP_MS = 1000 / 60, COUNTDOWN_MS = 3000;
  const URL_RE = /^https:\/\/([a-z0-9-]+\.)+workers\.dev(\/[A-Za-z0-9._~\-/]*)?$/;
  const REASON_JA = {
    "not-object": "コードを読めません", "unknown-game": "別のゲーム・版のコードです", "bad-mode": "形式が不正です", "bad-ticks": "形式が不正です",
    "bad-score": "形式が不正です", "bad-device": "形式が不正です", "bad-hash": "形式が不正です", "bad-week": "週の形式が不正です",
    "seed-mismatch": "その週の盤面ではありません", "bad-attempt": "ランク戦の回数が不正です（週3回まで）", "other-week": "今週の記録ではありません",
    "bad-seed": "形式が不正です", "bad-inputs": "入力ログが壊れています", "hash-mismatch": "改竄を検出しました（ハッシュ不一致）",
    "bad-event": "入力ログが不正です", unordered: "入力ログが不正です", "events-after-end": "入力ログが不正です（終了後の入力）",
    "ticks-mismatch": "再現した結果と時間が一致しません", "score-mismatch": "再現したスコアと一致しません（改竄の疑い）",
  };
  const reasonJa = (rs) => (rs || []).map((r) => REASON_JA[r] || r).join("／");
  const flagJa = (fs) => (fs || []).map((f) => C.FLAG_LABELS[f] || f).join("／");

  const store = (() => { try { return root.localStorage; } catch (e) { return null; } })() || (() => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; })();
  const K = C.SKEYS;
  const nowMs = () => Date.now(); /* 週の判定と記録時刻だけに使う（進行には使わない） */
  const deviceId = () => {
    let d = store.getItem(K.device);
    if (!d || !C.DEVICE_RE.test(d)) {
      const b = new Uint8Array(16);
      (root.crypto && root.crypto.getRandomValues ? root.crypto.getRandomValues(b) : b.forEach((_, i) => { b[i] = Math.floor(Math.random() * 256); }));
      d = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
      store.setItem(K.device, d);
    }
    return d;
  };
  const displayName = () => C.cleanName(store.getItem(K.name) || "");
  const rankUrl = () => { const u = (store.getItem(K.url) || "").trim(); return URL_RE.test(u) ? u : ""; };
  const practiceSeed = () => {
    const b = new Uint8Array(6);
    (root.crypto && root.crypto.getRandomValues ? root.crypto.getRandomValues(b) : b.forEach((_, i) => { b[i] = Math.floor(Math.random() * 256); }));
    return "practice-" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  };
  const history = () => { const v = C.readJson(store, K.history, []); return Array.isArray(v) ? v : []; };
  const board = (week) => { const v = C.readJson(store, K.board, []); return Array.isArray(v) ? v.filter((r) => r && r.week === week) : []; };
  const saveBoard = (rows) => store.setItem(K.board, JSON.stringify(rows));
  const addToBoard = (proof, verdict, self) => {
    const r = C.mergeBoard(board(proof.week), C.entryOf(proof, verdict, self));
    if (r.changed) saveBoard(r.rows);
    return r.changed;
  };

  /* ---- 通信（ランキングURLを設定した時だけ） ---- */
  const endpoint = (base, path) => base.replace(/\/+$/, "") + "/" + path;
  const xfetch = async (url, init) => {
    const ac = typeof AbortController === "function" ? new AbortController() : null;
    const to = setTimeout(() => ac && ac.abort(), 8000);
    try {
      const res = await fetch(url, Object.assign({ credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", mode: "cors", signal: ac ? ac.signal : undefined }, init));
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data && data.error ? String(data.error).slice(0, 120) : "HTTP " + res.status);
      return data;
    } finally { clearTimeout(to); }
  };
  /* 送るのは証明（シード・入力ログ・スコア・ハッシュ・表示名・端末ランダムID）だけ */
  const submitProof = (proof) => {
    const base = rankUrl();
    if (!base) return Promise.resolve(null);
    return xfetch(endpoint(base, "submit"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ proof }) });
  };
  const fetchServerBoard = async (week) => {
    const base = rankUrl();
    if (!base) return null;
    const d = await xfetch(endpoint(base, "board") + "?week=" + encodeURIComponent(week), { method: "GET" });
    const rows = Array.isArray(d && d.rows) ? d.rows : [];
    return rows.slice(0, 100).map((r) => ({ name: C.cleanName(r && r.name), score: Number.isInteger(r && r.score) ? r.score : 0, review: !!(r && r.review) }));
  };

  const ICON_GAME = '<svg viewBox="0 0 24 24"><path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z"/></svg>';

  function mount(view, helpers) {
    const hp = helpers || {};
    const h = hp.h || ((s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));
    const toast = hp.toast || (() => {});
    const week = C.weekOf(nowMs());
    const left = C.rankedLeft(store, week);
    view.innerHTML =
      '<div class="page-head"><div><h1>ミニゲーム「マグネットキャッチ」</h1><p>落ちてくるコイン・宝石を磁石で集め、爆弾を避けます（60秒・ライフ3）。今週（' + h(week) + '）は全員同じ盤面です。ベータ版です。</p></div></div>' +
      '<div class="game-wrap">' +
      '<section class="card game-card"><div class="card-b">' +
      '<div class="game-hud" id="g-hud"><span>スコア <b id="g-score">0</b></span><span>ライフ <b id="g-lives">3</b></span><span>コンボ <b id="g-combo">0</b></span><span>残り <b id="g-time">60</b>秒</span></div>' +
      '<canvas class="game-canvas" id="g-canvas" width="500" height="700" aria-label="ゲーム画面。左右キーかマウス・タッチで磁石を動かします" tabindex="0"></canvas>' +
      '<div class="btn-flex game-btns"><button class="btn primary" id="g-ranked" type="button">ランク戦を始める（今週あと<span id="g-left">' + left + '</span>回）</button>' +
      '<button class="btn" id="g-practice" type="button">練習（無制限・ランキング対象外）</button>' +
      '<button class="btn" id="g-pause" type="button" disabled>一時停止</button></div>' +
      '<p class="note small">操作: ←→ / A D キー、またはマウス・指で左右に。スペースで一時停止。ランク戦は週3回まで、始めた時点で1回使います（途中でやめても戻りません）。練習は毎回別の盤面です。</p>' +
      '<div id="g-result" class="game-result" hidden></div>' +
      "</div></section>" +
      '<section class="card"><div class="card-h"><h2>今週のランキング</h2><span class="muted small">' + h(week) + '・この端末に読み込んだ検証済みの記録</span></div><div class="card-b">' +
      '<div id="g-board"></div>' +
      '<div class="btn-flex"><button class="btn" id="g-copy-best" type="button">自分のベストのスコアコードをコピー</button></div>' +
      '<label class="field"><span>友だちのスコアコードを貼り付け（複数可）</span><textarea id="g-import" rows="3" placeholder="MHG1.…" spellcheck="false"></textarea></label>' +
      '<div class="btn-flex"><button class="btn" id="g-import-btn" type="button">検証して読み込む</button></div>' +
      '<div id="g-import-out" class="small"></div>' +
      '<h3 class="game-sub">自分の記録（ランク戦）</h3><div id="g-history"></div>' +
      '<div id="g-server"></div>' +
      "</div></section>" +
      '<section class="card"><div class="card-h"><h2>公平さについて（正直に）</h2></div><div class="card-b small">' +
      "<p>盤面は週ごとのシードだけで決まり、全員同じです。スコアは入力の記録から完全に再現でき、読み込む時に再計算して一致するものだけ載せます。書き換えたコードはハッシュの不一致・再現スコアの不一致で弾きます。</p>" +
      "<p>入力が速すぎる・間隔が機械的・満点に近すぎる・実時間が合わない記録には「要審査」の印を付けます。</p>" +
      "<p><b>ただし、端末（アプリ）だけでマクロ・自動操作・改造を完全に防ぐことはできません。</b>ハッシュは誰でも計算できるため、改竄の検出はできても、なりすましや上手なボットは見分けきれません。週3回の制限も、この端末の中だけの約束です。順位は仲間内の遊びとして楽しんでください。</p>" +
      "</div></section>" +
      '<section class="card"><div class="card-h"><h2>表示名とランキングサーバー（任意）</h2></div><div class="card-b">' +
      '<div class="form-grid"><label class="field"><span>表示名（16文字まで・空なら「匿名」）</span><input type="text" id="g-name" maxlength="16" autocomplete="off" value="' + h(store.getItem(K.name) || "") + '"></label>' +
      '<label class="field"><span>ランキングURL（空＝通信しない）</span><input type="url" id="g-url" placeholder="https://〇〇.workers.dev" autocomplete="off" value="' + h(store.getItem(K.url) || "") + '"></label></div>' +
      '<div class="btn-flex"><button class="btn" id="g-save" type="button">保存</button></div>' +
      '<p class="note small">表示名・記録・端末IDはこの端末の中だけに保存します。ランキングURLを設定した時だけ、ランク戦の終了時に「表示名・端末ごとのランダムID・リプレイ証明（盤面のシード・操作の記録・スコア）」をそのURLへ送り、今週の順位を取得します。連絡の内容などの個人情報は送りません。使えるのは Cloudflare Workers（https://〇〇.workers.dev）のURLだけです。共有のサーバーはまだ用意していません。</p>' +
      "</div></section></div>";
    const $ = (s) => view.querySelector(s);
    const canvas = $("#g-canvas"), ctx = canvas.getContext ? canvas.getContext("2d") : null;
    let game = null, meta = null, raf = 0, last = 0, acc = 0, paused = false, countdown = 0, realMs = 0, alive = true;
    const keys = { left: false, right: false };

    const resize = () => {
      const r = canvas.getBoundingClientRect(), dpr = Math.min(2, root.devicePixelRatio || 1);
      const w = Math.max(200, Math.round((r.width || 500) * dpr));
      const hh = Math.round(w * C.H / C.W);
      if (canvas.width !== w || canvas.height !== hh) { canvas.width = w; canvas.height = hh; }
    };
    const draw = () => {
      if (!ctx) return;
      const w = canvas.width, hh = canvas.height, s = w / C.W;
      ctx.clearRect(0, 0, w, hh);
      ctx.fillStyle = "rgba(6,14,24,.55)"; ctx.fillRect(0, 0, w, hh);
      const g = game;
      if (g) {
        for (const it of g.items) {
          const x = it.x * s, y = it.y * s, r = it.r * s;
          ctx.beginPath();
          if (it.kind === "gem") { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath(); ctx.fillStyle = "#7cf3ff"; }
          else { ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = it.kind === "bomb" ? "#3a0d12" : "#ffd25e"; }
          ctx.fill();
          if (it.kind === "bomb") { ctx.strokeStyle = "#ff5a6a"; ctx.lineWidth = Math.max(1, r * 0.18); ctx.stroke(); }
        }
        const mx = g.mx * s, my = C.MY * s, hw = C.HALF * s;
        ctx.lineCap = "round"; ctx.lineWidth = Math.max(3, 1800 * s);
        ctx.strokeStyle = "#e5484d"; ctx.beginPath(); ctx.moveTo(mx - hw, my - hw * 0.6); ctx.lineTo(mx - hw, my); ctx.lineTo(mx, my); ctx.stroke();
        ctx.strokeStyle = "#3b82f6"; ctx.beginPath(); ctx.moveTo(mx, my); ctx.lineTo(mx + hw, my); ctx.lineTo(mx + hw, my - hw * 0.6); ctx.stroke();
      }
      let msg = "";
      if (!g) msg = "ランク戦か練習を選んでください";
      else if (countdown > 0) msg = String(Math.ceil(countdown / 1000));
      else if (paused) msg = "一時停止中（スペース／クリックで再開）";
      else if (g.over) msg = "おしまい！ " + g.score + " 点";
      if (msg) {
        ctx.fillStyle = "rgba(0,0,0,.45)"; ctx.fillRect(0, hh * 0.42, w, hh * 0.12);
        ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.font = "600 " + Math.round(w * (msg.length < 4 ? 0.09 : 0.045)) + "px system-ui, sans-serif";
        ctx.fillText(msg, w / 2, hh * 0.48);
      }
    };
    const hud = () => {
      const g = game;
      $("#g-score").textContent = g ? g.score : 0;
      $("#g-lives").textContent = g ? g.lives : C.LIVES;
      $("#g-combo").textContent = g ? g.combo + (g.mult() > 1 ? "（×" + g.mult() + "）" : "") : 0;
      $("#g-time").textContent = g ? Math.max(0, Math.ceil((C.DURATION_TICKS - g.tick) / C.TPS)) : 60;
      $("#g-pause").disabled = !g || g.over;
      $("#g-pause").textContent = paused ? "再開" : "一時停止";
    };
    const stopLoop = () => { if (raf) { cancelAnimationFrame(raf); raf = 0; } };
    const frame = (ts) => {
      raf = 0;
      if (!alive) return;
      if (!canvas.isConnected) { destroy(); return; }
      const dt = last ? Math.min(250, ts - last) : 0;
      last = ts;
      if (game && !game.over && !paused) {
        if (countdown > 0) countdown -= dt;
        else {
          realMs += dt; acc += dt;
          let n = 0;
          while (acc >= STEP_MS && n < 8 && !game.over) { game.step(); acc -= STEP_MS; n++; }
          if (n >= 8) acc = 0;
          if (game.over) finish();
        }
      }
      draw(); hud();
      if (game && !game.over && !paused && !document.hidden) raf = requestAnimationFrame(frame);
    };
    const runLoop = () => { if (!raf && alive && !document.hidden) { last = 0; raf = requestAnimationFrame(frame); } };
    const pause = (on) => {
      if (!game || game.over) return;
      if (on && !paused) { paused = true; stopLoop(); draw(); hud(); }
      else if (!on && paused) { paused = false; countdown = COUNTDOWN_MS; runLoop(); hud(); }
    };
    const start = (mode) => {
      if (game && !game.over && !confirm("遊んでいる途中です。やめて始め直しますか？" + (meta && meta.mode === "ranked" ? "（ランク戦の1回は戻りません）" : ""))) return;
      let attempt = 0, seed;
      if (mode === "ranked") {
        attempt = C.beginRanked(store, week);
        if (!attempt) { toast("今週のランク戦は使い切りました（練習は無制限です）", ""); return; }
        seed = C.weeklySeed(week);
        $("#g-left").textContent = C.rankedLeft(store, week);
      } else seed = practiceSeed();
      game = C.createGame(seed);
      meta = { mode, week, attempt, startedAt: nowMs() };
      paused = false; countdown = COUNTDOWN_MS; realMs = 0; acc = 0;
      keys.left = keys.right = false;
      $("#g-result").hidden = true;
      $("#g-ranked").disabled = C.rankedLeft(store, week) <= 0;
      resize(); canvas.focus && canvas.focus();
      runLoop();
    };
    const finish = () => {
      const g = game;
      const proof = C.makeProof(g, { mode: meta.mode, week: meta.week, attempt: meta.attempt, name: displayName(), device: deviceId(), realMs, at: nowMs() });
      const verdict = C.verifyProof(proof);
      const res = $("#g-result");
      res.hidden = false;
      if (meta.mode !== "ranked") {
        res.innerHTML = "<p><b>" + h(g.score) + " 点</b>（練習・ランキング対象外）。取った数 " + h(g.caught) + "・最大コンボ " + h(g.best) + "</p>";
        return;
      }
      if (!verdict.ok) { res.innerHTML = "<p>記録を検証できませんでした: " + h(reasonJa(verdict.reasons)) + "</p>"; return; }
      const hist = history();
      hist.unshift({ week: proof.week, score: proof.score, attempt: proof.attempt, at: proof.at, flags: verdict.flags, code: C.toCode(proof) });
      store.setItem(K.history, JSON.stringify(hist.slice(0, 30)));
      const better = addToBoard(proof, verdict, true);
      res.innerHTML = "<p><b>" + h(g.score) + " 点</b>（ランク戦 " + h(proof.attempt) + "/" + C.RANKED_PER_WEEK + " 回目）" + (better ? "・今週のベスト更新！" : "") + "</p>" +
        (verdict.flags.length ? '<p class="muted">要審査の印: ' + h(flagJa(verdict.flags)) + "</p>" : "") +
        '<div class="btn-flex"><button class="btn sm" type="button" id="g-copy-this">この記録のスコアコードをコピー</button></div>';
      $("#g-copy-this").addEventListener("click", () => copy(C.toCode(proof)));
      renderBoard(); renderHistory();
      if (rankUrl()) {
        submitProof(proof).then((r) => { toast(r && r.accepted === false ? "サーバーに登録されませんでした: " + (r.reason || "") : "ランキングサーバーへ送りました", r && r.accepted === false ? "error" : "ok"); renderServer(); })
          .catch((e) => toast("ランキングサーバーに送れませんでした: " + e.message, "error"));
      }
    };
    const copy = async (text) => {
      try { await navigator.clipboard.writeText(text); toast("コピーしました", "ok"); }
      catch (e) { const out = $("#g-import-out"); out.innerHTML = '<p>コピーできませんでした。下の文字列を手で選んでコピーしてください。</p><textarea rows="3" readonly class="game-code"></textarea>'; out.querySelector("textarea").value = text; }
    };
    const renderBoard = () => {
      const rows = C.sortBoard(board(week));
      $("#g-board").innerHTML = rows.length
        ? '<table class="tbl"><thead><tr><th class="r">順位</th><th>名前</th><th class="r">スコア</th><th></th></tr></thead><tbody>' +
          rows.map((r, i) => "<tr" + (r.self ? ' class="game-self"' : "") + '><td class="r">' + (i + 1) + "</td><td>" + h(r.name) + (r.self ? "（自分）" : "") + '</td><td class="r">' + h(r.score) + "</td><td>" +
            (r.flags && r.flags.length ? '<span class="chip" title="' + h(flagJa(r.flags)) + '">要審査</span>' : "") + "</td></tr>").join("") + "</tbody></table>"
        : '<p class="muted small">まだ記録がありません。ランク戦で遊ぶか、友だちのスコアコードを読み込んでください。</p>';
    };
    const renderHistory = () => {
      const hs = history().filter((x) => x.week === week);
      $("#g-history").innerHTML = hs.length
        ? '<ul class="game-hist">' + hs.map((x) => "<li>" + h(x.attempt) + "回目: <b>" + h(x.score) + "</b> 点" + (x.flags && x.flags.length ? '（要審査）' : "") + "</li>").join("") + "</ul>"
        : '<p class="muted small">今週のランク戦はまだです。</p>';
      $("#g-copy-best").disabled = !hs.length;
    };
    const renderServer = () => {
      const el = $("#g-server");
      if (!rankUrl()) { el.innerHTML = ""; return; }
      el.innerHTML = '<h3 class="game-sub">ランキングサーバーの順位</h3><p class="muted small">取得中…</p>';
      fetchServerBoard(week).then((rows) => {
        if (!el.isConnected) return;
        el.innerHTML = '<h3 class="game-sub">ランキングサーバーの順位</h3>' + (rows && rows.length
          ? '<table class="tbl"><tbody>' + rows.map((r, i) => '<tr><td class="r">' + (i + 1) + "</td><td>" + h(r.name) + '</td><td class="r">' + h(r.score) + "</td><td>" + (r.review ? '<span class="chip">要審査</span>' : "") + "</td></tr>").join("") + "</tbody></table>"
          : '<p class="muted small">まだ記録がありません。</p>');
      }).catch((e) => { if (el.isConnected) el.innerHTML = '<h3 class="game-sub">ランキングサーバーの順位</h3><p class="muted small">取得できませんでした: ' + h(e.message) + "</p>"; });
    };
    renderBoard(); renderHistory(); renderServer();

    $("#g-ranked").disabled = left <= 0;
    $("#g-ranked").addEventListener("click", () => start("ranked"));
    $("#g-practice").addEventListener("click", () => start("practice"));
    $("#g-pause").addEventListener("click", () => pause(!paused));
    $("#g-copy-best").addEventListener("click", () => {
      const best = history().filter((x) => x.week === week).sort((a, b) => b.score - a.score)[0];
      if (best) copy(best.code);
    });
    $("#g-import-btn").addEventListener("click", () => {
      const codes = ($("#g-import").value.match(/MHG1\.[A-Za-z0-9_-]+/g) || []).slice(0, 50);
      if (!codes.length) { $("#g-import-out").innerHTML = "<p>スコアコード（MHG1.で始まる文字列）が見つかりません。</p>"; return; }
      const me = deviceId();
      const lines = codes.map((code) => {
        const p = C.fromCode(code);
        if (!p) return "<li>NG: コードを読めません</li>";
        if (p.mode !== "ranked") return "<li>NG: 練習の記録はランキング対象外です</li>";
        const v = C.verifyProof(p, { week });
        if (!v.ok) return "<li>NG: " + h(reasonJa(v.reasons)) + "</li>";
        const added = addToBoard(p, v, p.device === me);
        return "<li>OK: " + h(C.cleanName(p.name)) + " " + h(p.score) + " 点" + (added ? "" : "（同じ端末のもっと良い記録があるため変更なし）") + (v.flags.length ? "・要審査: " + h(flagJa(v.flags)) : "") + "</li>";
      });
      $("#g-import-out").innerHTML = "<ul>" + lines.join("") + "</ul>";
      renderBoard();
    });
    $("#g-save").addEventListener("click", () => {
      const name = $("#g-name").value, url = $("#g-url").value.trim();
      if (url && !URL_RE.test(url)) { toast("ランキングURLは https://〇〇.workers.dev の形だけ使えます", "error"); return; }
      store.setItem(K.name, name.trim() ? C.cleanName(name) : "");
      store.setItem(K.url, url);
      toast(url ? "保存しました（ランク戦の結果をこのURLへ送ります）" : "保存しました（通信しません）", "ok");
      renderServer();
    });

    /* 操作: キー（押している間）・マウス／タッチ（狙い位置） */
    const setDir = () => { if (game) game.input("d", keys.left === keys.right ? 0 : keys.left ? -1 : 1); };
    const typing = (e) => { const t = (e.target && e.target.tagName || "").toLowerCase(); return t === "input" || t === "textarea" || t === "select"; };
    const onKey = (e) => {
      if (!canvas.isConnected) { destroy(); return; }
      if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      const down = e.type === "keydown";
      const k = e.key;
      if (k === "ArrowLeft" || k === "a" || k === "A") { keys.left = down; e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) setDir(); }
      else if (k === "ArrowRight" || k === "d" || k === "D") { keys.right = down; e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) setDir(); }
      else if ((k === " " || k === "p" || k === "P") && down && game && !game.over) { e.preventDefault(); e.stopImmediatePropagation(); pause(!paused); }
    };
    const aimAt = (e) => {
      if (!game || paused) return;
      const r = canvas.getBoundingClientRect();
      if (!r.width) return;
      game.input("t", ((e.clientX - r.left) / r.width) * 1000);
    };
    const onDown = (e) => { if (game && paused) { pause(false); return; } aimAt(e); };
    const onUp = (e) => { if (game && e.pointerType === "touch") game.input("t", -1); };
    const onVis = () => { if (document.hidden) pause(true); };
    const onBlur = () => { keys.left = keys.right = false; setDir(); };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("keyup", onKey, true);
    canvas.addEventListener("pointermove", aimAt);
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    document.addEventListener("visibilitychange", onVis);
    root.addEventListener("blur", onBlur);
    root.addEventListener("resize", resize);
    resize(); draw(); hud();

    function destroy() {
      if (!alive) return;
      alive = false; stopLoop();
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("keyup", onKey, true);
      document.removeEventListener("visibilitychange", onVis);
      root.removeEventListener("blur", onBlur);
      root.removeEventListener("resize", resize);
    }
    return destroy;
  }

  root.MHGameUI = { mount, URL_RE, ICON: ICON_GAME, _endpoint: endpoint };
})(typeof window !== "undefined" ? window : globalThis);
