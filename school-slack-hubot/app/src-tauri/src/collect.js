// MagnetHub 収集窓の同梱スクリプト（PC: Rust collect_source が initialization_script として注入 / Android: CollectPlugin が文書開始時に注入）。
// 読み取り専用: 各公式サイト自身の読み取りAPI/フィードだけを呼ぶ。送信・参加・リアクション・既読付けはしない。
// 結果は Tauri IPC（collect_result）または Android の端末内受け口で MagnetHub にだけ渡す。外部送信なし。パスワードには触れない。
(function () {
  'use strict';
  var SOURCE = '__MH_SOURCE__';
  // Slack で呼んでよいメソッド（すべて読み取り）。これ以外は呼べない。
  var SLACK_READ_ONLY = ['auth.test', 'client.counts', 'users.conversations', 'conversations.history', 'users.info'];

  // 非表示窓ではタイマー（setTimeout）が間引かれ・止まることがある。待ちは経過時刻で判定し、
  // setTimeout に加えて Rust 側が毎秒 eval で呼ぶ __mhTick()・DOM 変化でも起こす（どれか1つで進む）。
  var waiters = [];
  function tick() {
    var now = Date.now();
    waiters = waiters.filter(function (w) { if (now >= w.at) { w.fn(); return false; } return true; });
  }
  function sleep(ms) {
    return new Promise(function (r) {
      var done = false;
      var fn = function () { if (!done) { done = true; r(); } };
      if (!(ms > 0)) return fn();
      waiters.push({ at: Date.now() + ms, fn: fn });
      try { setTimeout(fn, ms); } catch (e) { /* tick に任せる */ }
    });
  }
  /** p が ms 以内に終わらなければ code で失敗（fetch が非表示窓で止まっても全体を止めない） */
  function within(p, ms, code) {
    return new Promise(function (resolve, reject) {
      var settled = false, timer = null, w = null;
      function end() {
        settled = true;
        try { clearTimeout(timer); } catch (e) { /* 無視 */ }
        waiters = waiters.filter(function (x) { return x !== w; });
      }
      var fire = function () { if (!settled) { end(); reject(codeErr(code)); } };
      w = { at: Date.now() + ms, fn: fire };
      waiters.push(w);
      try { timer = setTimeout(fire, ms); } catch (e) { /* tick に任せる */ }
      Promise.resolve(p).then(function (v) { if (!settled) { end(); resolve(v); } },
        function (e) { if (!settled) { end(); reject(e); } });
    });
  }
  function codeErr(code) { var e = new Error(code); e.code = code; return e; }
  function isLoginPage(loc) {
    var p = String(loc.pathname || '').toLowerCase();
    return loc.hostname === 'accounts.google.com' || /signin|sign_in|login/.test(p);
  }

  // --- Gmail 未読フィード（Atom）を文字列のまま読む ---
  // DOMParser は使わない: Gmail は Trusted Types を強制しており、TT 対応の WebKit（Safari 26 系）では
  // parseFromString(文字列) が TypeError になる（v32 で特定した exception:gmail:TypeError の真因の1つ）。
  function xmlText(s) {
    s = String(s || '');
    var cd = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(s);
    if (cd) return cd[1];
    return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, function (m, e) {
      var l = e.toLowerCase();
      if (l === 'amp') return '&'; if (l === 'lt') return '<'; if (l === 'gt') return '>';
      if (l === 'quot') return '"'; if (l === 'apos') return "'";
      var n = l.charAt(1) === 'x' ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10);
      try { return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; } catch (x) { return ''; }
    });
  }
  function xmlTag(block, tag) {
    var m = new RegExp('<' + tag + '(?:\\s[^>]*)?(?:/>|>([\\s\\S]*?)</' + tag + '>)', 'i').exec(block);
    return m && m[1] != null ? xmlText(m[1]).trim() : '';
  }
  function parseGmailAtom(body) {
    var blocks = String(body).match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
    return blocks.slice(0, 100).map(function (e) {
      var authorM = /<author[\s>][\s\S]*?<\/author>/i.exec(e), author = authorM ? authorM[0] : '';
      var linkM = /<link\b[^>]*\bhref\s*=\s*"([^"]*)"/i.exec(e) || /<link\b[^>]*\bhref\s*=\s*'([^']*)'/i.exec(e);
      // v40: 自動配信（no-reply 等）かどうかだけを判定に使う（アドレス自体は保存しない）
      var email = author ? xmlTag(author, 'email') : '';
      var it = { id: xmlTag(e, 'id'), title: xmlTag(e, 'title'), body: xmlTag(e, 'summary'),
        sender: author ? (xmlTag(author, 'name') || email) : '',
        created_at: xmlTag(e, 'issued') || xmlTag(e, 'modified'), url: linkM ? xmlText(linkM[1]) : '', kind: 'mail', read: false };
      if (/(^|[._+-])(no-?reply|do-?not-?reply|notifications?|mailer-daemon|newsletters?)([._+-]|@)/i.test(email)) it.is_bot = true;
      return it;
    }).filter(function (it) { return it.id; });
  }

  var GMAIL_FEED = '/mail/u/0/feed/atom';
  async function gmail(env, opt) {
    opt = opt || {};
    var fetchMs = opt.fetchMs != null ? opt.fetchMs : 20000;
    // 未読フィード（公式・読み取り専用）。セッション切れだとフィードだけが accounts.google.com へ
    // 別オリジン転送され、fetch は CORS で TypeError になる（ページ自体は Service Worker のキャッシュで開けてしまう）。
    // TypeError は「転送か通信か」を redirect:'manual' で切り分ける（転送なら要ログイン、通信なら gmail-fetch）。
    var r, lastErr = null;
    for (var attempt = 0; attempt < 2 && !r; attempt++) {
      try { r = await within(env.fetch(GMAIL_FEED, { credentials: 'include', cache: 'no-store' }), fetchMs, 'gmail-timeout'); }
      catch (e) {
        if (e && e.code === 'gmail-timeout') { lastErr = e; continue; }
        if (!e || e.name !== 'TypeError') throw e;
        lastErr = e;
        var probe = null;
        try { probe = await within(env.fetch(GMAIL_FEED, { credentials: 'include', cache: 'no-store', redirect: 'manual' }), fetchMs, 'gmail-timeout'); }
        catch (e2) { probe = null; }
        if (probe && (probe.type === 'opaqueredirect' || (probe.status >= 300 && probe.status < 400))) return { loginRequired: true };
        if (attempt === 0) await sleep(opt.retryMs != null ? opt.retryMs : 2000);
      }
    }
    if (!r) throw codeErr(lastErr && lastErr.code === 'gmail-timeout' ? 'gmail-timeout' : 'gmail-fetch');
    if (r.status === 401 || r.status === 403) return { loginRequired: true };
    if (!r.ok) throw codeErr('gmail-feed-' + r.status);
    var body;
    try { body = await r.text(); } catch (e) { throw codeErr('gmail-read'); }
    // ログイン画面（HTML）へ転送された場合はフィードではない＝要ログイン
    if (!/<feed[\s>]/.test(body)) return { loginRequired: true };
    return { items: parseGmailAtom(body), unreadSnapshot: true };
  }

  var SLACK_DOMAIN = 'n-highschool';
  /** Slack Web クライアントの localStorage から学校ワークスペースを探す（形式の版違いに耐える）。
   * 戻り値: {team} | {why:'no-config'|'no-team'|'no-token'}。トークンは収集窓の中だけで使い、外へ出さない。 */
  function slackTeam(env) {
    var ls = env.localStorage, keys = ['localConfig_v2'];
    try {
      for (var i = 0; i < (ls.length || 0); i++) {
        var k = ls.key(i);
        if (/^localConfig_v\d+$/.test(k) && keys.indexOf(k) < 0) keys.push(k);
      }
    } catch (e) { /* key 列挙不可なら v2 だけ */ }
    var anyCfg = false, found = null;
    keys.forEach(function (k) {
      if (found && found.token) return;
      var cfg = null;
      try { cfg = JSON.parse(ls.getItem(k) || 'null'); } catch (e) { cfg = null; }
      if (!cfg || typeof cfg !== 'object') return;
      var raw = cfg.teams || (cfg.data && cfg.data.teams) || null;
      if (!raw) return;
      anyCfg = true;
      var teams = Array.isArray(raw) ? raw : Object.keys(raw).map(function (id) { var t = raw[id]; if (t && !t.id) t.id = id; return t; });
      teams = teams.filter(function (t) { return t && typeof t === 'object'; });
      var mine = teams.filter(function (t) {
        return t.domain === SLACK_DOMAIN || String(t.url || '').indexOf('//' + SLACK_DOMAIN + '.slack.com') >= 0;
      })[0];
      // 学校以外のワークスペースは使わない。1つだけで domain 欄が無い形式のときだけそれを使う
      if (!mine && teams.length === 1 && !teams[0].domain && !teams[0].url) mine = teams[0];
      if (mine && (!found || (!found.token && mine.token))) found = mine;
    });
    if (!anyCfg) return { why: 'no-config' };
    if (!found) return { why: 'no-team' };
    if (!found.token) return { why: 'no-token' };
    return { team: found };
  }

  async function slackApi(env, opt) {
    opt = opt || {};
    // 非表示窓ではタイマーが間引かれるので回数でなく経過時間で待つ（最大 waitMs）
    var waitMs = opt.waitMs != null ? opt.waitMs : 30000;
    var retryMs = opt.retryMs != null ? opt.retryMs : 1500;
    var fetchMs = opt.fetchMs != null ? opt.fetchMs : 20000;
    var found, t0 = Date.now();
    for (;;) {
      found = slackTeam(env);
      if (found.team || Date.now() - t0 >= waitMs) break;
      await sleep(500);
    }
    // 設定自体が無い = 未ログイン。設定はあるのに学校の team/トークンが無い = 形式違いの可能性 → 原因コード付き
    if (found.why === 'no-config') return { loginRequired: true };
    if (!found.team) throw codeErr('slack-' + found.why);
    var team = found.team;
    // 取得経路: ワークスペースの API → 同一オリジン（app.slack.com、CORS 不要）。成功した経路を以後使う
    var bases = [];
    var u = String(team.url || '');
    if (/^https:\/\/[a-z0-9-]+\.slack\.com\/?$/.test(u)) bases.push(u.replace(/\/?$/, '/') + 'api/');
    if (bases.indexOf('https://' + SLACK_DOMAIN + '.slack.com/api/') < 0) bases.push('https://' + SLACK_DOMAIN + '.slack.com/api/');
    if (/^[A-Z0-9]+$/.test(String(team.id || ''))) bases.push('https://app.slack.com/api/');
    function urlOf(base, method) {
      return base + method + (base.indexOf('https://app.slack.com/') === 0 ? '?slack_route=' + team.id : '');
    }
    async function once(base, method, params) {
      var fd = new env.FormData();
      fd.append('token', team.token);
      Object.keys(params || {}).forEach(function (k) { fd.append(k, String(params[k])); });
      var r;
      try { r = await within(env.fetch(urlOf(base, method), { method: 'POST', body: fd, credentials: 'include' }), fetchMs, 'slack-timeout:' + method); }
      catch (e) { if (e.code) throw e; throw codeErr('slack-fetch:' + method); } // TypeError（通信/CORS 拒否）等
      if (r.status === 429) throw codeErr('slack-http-429:' + method);
      if (r.status && r.status >= 400) { var he = codeErr('slack-http-' + r.status + ':' + method); he.route = r.status === 404 || r.status >= 500; throw he; }
      var j;
      try { j = await r.json(); } catch (e) { var ne = codeErr('slack-not-json:' + method); ne.route = true; throw ne; }
      if (!j || typeof j !== 'object') { var oe = codeErr('slack-not-json:' + method); oe.route = true; throw oe; }
      if (!j.ok) { var err = new Error(method); err.slack = String(j.error || 'unknown'); throw err; }
      return j;
    }
    async function call(method, params) {
      if (SLACK_READ_ONLY.indexOf(method) < 0) throw new Error('not-read-only');
      var last = null;
      for (var b = 0; b < bases.length; b++) {
        for (var attempt = 0; attempt < 2; attempt++) {
          try {
            var j = await once(bases[b], method, params);
            if (b > 0) { bases = bases.slice(b).concat(bases.slice(0, b)); } // 通った経路を先頭へ
            return j;
          } catch (e) {
            last = e;
            var transient = /^slack-(fetch|timeout|http-429)/.test(e.code || '') || e.slack === 'ratelimited';
            if (attempt === 0 && transient) { await sleep(retryMs); continue; }
            break;
          }
        }
        // 経路の問題（通信失敗・HTML・404/5xx）なら次の経路へ。Slack のエラー応答・429 は経路を変えても同じ
        if (!(last && (/^slack-(fetch|timeout)/.test(last.code || '') || last.route))) throw last;
      }
      throw last;
    }
    var me;
    try { me = (await call('auth.test')).user_id; }
    catch (e) { if (e.slack === 'invalid_auth' || e.slack === 'not_authed' || e.slack === 'token_revoked') return { loginRequired: true }; throw e; }
    return { call: call, me: me };
  }

  async function slack(env, opt) {
    var api = await slackApi(env, opt);
    if (api.loginRequired) return api;
    var call = api.call, me = api.me;
    var counts = await call('client.counts', {});
    var convs = {};
    var cursor = '';
    for (var page = 0; page < 5; page++) {
      // 会話一覧は名前付けだけに使う。失敗しても未読本文の取得は続ける（名前は ID のまま）
      var lc;
      try { lc = await call('users.conversations', { types: 'public_channel,private_channel,mpim,im', exclude_archived: true, limit: 500, cursor: cursor }); }
      catch (e) { break; }
      (lc.channels || []).forEach(function (c) { convs[c.id] = c; });
      cursor = (lc.response_metadata && lc.response_metadata.next_cursor) || '';
      if (!cursor) break;
    }
    var states = [].concat(counts.channels || [], counts.mpims || [], counts.ims || []);
    var unread = states.filter(function (c) { return c.has_unreads || c.mention_count > 0 || c.dm_count > 0; })
      .sort(function (a, b) { return ((b.mention_count || 0) + (b.dm_count || 0)) - ((a.mention_count || 0) + (a.dm_count || 0)); });
    var targets = unread.slice(0, 12);
    // 13件目以降の未読チャンネルは今回読んでいない → 「今回に無い=既読」とみなしてはいけない
    var truncated = unread.length > targets.length;
    var cache = {}, titles = {};
    try { cache = JSON.parse(env.localStorage.getItem('mh_user_names') || '{}') || {}; } catch (e) { cache = {}; }
    // v40: 送信者区分（教職員/メンター/TA 等）の判定用に Slack プロフィールの肩書き（title）も同じ users.info から覚える（追加通信なし・端末内のみ）
    try { titles = JSON.parse(env.localStorage.getItem('mh_user_titles') || '{}') || {}; } catch (e) { titles = {}; }
    // 時間予算: Rust 側の 90 秒で丸ごと時間切れ（0件・失敗）にならないよう、予算内で取れた分を返す
    var t0 = Date.now(), budgetMs = opt && opt.budgetMs != null ? opt.budgetMs : 60000;
    var lookups = 0, maxLookups = opt && opt.maxLookups != null ? opt.maxLookups : 40, partial = false;
    async function userName(id) {
      if (!id) return '';
      // 名前と肩書きの両方を覚えていれば引かない（v39以前に名前だけ覚えた相手は、上限内で肩書きを引き直す）
      if (cache[id] && typeof titles[id] === 'string') return cache[id];
      if (Object.keys(cache).length > 2000) { cache = {}; titles = {}; }
      // 名前引き（users.info）は1回あたり上限付き。超えた分は ID のまま（次回以降キャッシュで埋まる）
      if (lookups >= maxLookups || Date.now() - t0 >= budgetMs) return cache[id] || id;
      lookups++;
      try { var u = (await call('users.info', { user: id })).user || {}; var p = u.profile || {};
        cache[id] = p.display_name || p.real_name || u.name || id;
        titles[id] = (u.is_bot ? 'bot ' : '') + String(p.title || '').slice(0, 60); } catch (e) { return cache[id] || id; } // 失敗は覚えない（次回再取得）
      return cache[id];
    }
    var items = [], histFail = null, histOk = 0;
    for (var t = 0; t < targets.length; t++) {
      var st = targets[t], conv = convs[st.id] || {};
      if (Date.now() - t0 >= budgetMs) { partial = true; break; }
      var hist;
      // 1チャンネルの失敗（権限・削除済み等）で全体を落とさない。全滅ならその理由で失敗
      try { hist = await call('conversations.history', { channel: st.id, limit: 15 }); histOk++; }
      catch (e) { histFail = e; continue; }
      var isDm = !!conv.is_im;
      var dmName = isDm ? await userName(conv.user) : '';
      for (var m = 0; m < (hist.messages || []).length; m++) {
        var msg = hist.messages[m];
        if (msg.subtype && msg.subtype !== 'bot_message' && msg.subtype !== 'thread_broadcast') continue;
        var text = String(msg.text || '');
        // v40: 個人宛て（<@自分>）と一斉同報（<!channel>/<!here>/<!everyone>/<!subteam^…>）を区別する。
        // 以前は両方を is_mention=true にし、本文の <!channel> も残していたため、一斉同報が「自分宛てメンション」と判定されていた。
        var direct = text.indexOf('<@' + me + '>') >= 0;
        var bc = /<!(channel|here|everyone)\b/.exec(text) || (/<!subteam\^/.test(text) ? [0, 'group'] : null);
        var mentionKind = direct ? 'direct' : bc ? bc[1] : '';
        var sender = msg.user ? await userName(msg.user) : (msg.username || (msg.bot_profile && msg.bot_profile.name) || '');
        text = text.replace(/<@([A-Z0-9]+)>/g, function (_, id) { return '@' + (cache[id] || id); })
          .replace(/<!(channel|here|everyone)(?:\|[^>]*)?>/g, '@$1')
          .replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]*))?>/g, function (_, n) { return n ? (n.charAt(0) === '@' ? n : '@' + n) : '@group'; })
          .replace(/<#[A-Z0-9]+\|([^>]*)>/g, '#$1');
        var isBot = !!(msg.bot_id || msg.subtype === 'bot_message' || msg.bot_profile) || (msg.user && /^bot /.test(titles[msg.user] || ''));
        items.push({ id: st.id + '-' + msg.ts, channel: isDm ? dmName : (conv.name || ''), sender: sender, text: text,
          ts: Math.floor(Number(msg.ts)), is_dm: isDm || !!conv.is_mpim, is_mention: !!mentionKind, mention_kind: mentionKind, joined: true,
          channel_type: isDm ? 'im' : conv.is_mpim ? 'mpim' : conv.is_private ? 'private' : 'public', is_bot: isBot,
          sender_title: msg.user ? String(titles[msg.user] || '').replace(/^bot /, '') : '',
          permalink: 'https://n-highschool.slack.com/archives/' + st.id + '/p' + String(msg.ts).replace('.', ''),
          read: Number(msg.ts) <= Number(st.last_read || 0), kind: isDm ? 'dm_unread' : mentionKind ? 'mention' : 'channel_post' });
      }
    }
    try { env.localStorage.setItem('mh_user_names', JSON.stringify(cache)); env.localStorage.setItem('mh_user_titles', JSON.stringify(titles)); } catch (e) { /* 無視 */ }
    if (histFail && !histOk) throw histFail;
    // 一部チャンネルが取れなかった回は「無い=既読」とみなさない
    return { items: items, unreadSnapshot: !histFail && !partial && !truncated };
  }

  var NOTICE_RE = /news|notice|notification|information|oshirase|announcement|announce|board|post|article|topics|info/i;
  var EXCLUDE_RE = /terms|privacy|help|faq|login|logout|signin|規約|ヘルプ|よくある質問|ログイン|ログアウト|ホーム|トップへ|戻る/;
  function dateIn(text) {
    var m = /(20\d{2})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/.exec(String(text || ''));
    if (!m) return undefined;
    var mo = ('0' + m[2]).slice(-2), d = ('0' + m[3]).slice(-2);
    return m[1] + '-' + mo + '-' + d;
  }
  function hashId(text) { var h = 5381; for (var i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0; return 'nlobby-h' + h.toString(36); }
  /** ログイン画面はパスが / のまま出るため、画面テキストでも判定する（実画面で確認済みの文言） */
  function isLoginText(doc) {
    var t = '';
    try { t = String((doc.body && doc.body.textContent) || doc.title || ''); } catch (e) { t = ''; }
    return /N Lobby ログイン|高校メールアドレスのみ利用できます|保護者メールアドレスのみ利用できます/.test(t);
  }
  /** N Lobbyログイン画面のGoogleログインボタン（同じ学校アカウントのSSO入口）を探す。
   *  パスワード入力はしない。ボタン押下だけ（アカウント選択・パスワードは公式画面で本人）。 */
  function googleLoginButton(doc) {
    var els = [];
    try { els = Array.prototype.slice.call(doc.querySelectorAll('a, button, [role="button"]') || []); } catch (e) { els = []; }
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var text = String(el.textContent || '').replace(/\s+/g, ' ').trim();
      var href = '';
      try { href = String(el.getAttribute && el.getAttribute('href') || el.href || ''); } catch (e) { href = ''; }
      if (/accounts\.google\.com/.test(href)) return el;
      if (/google/i.test(text) && /ログイン|サインイン|続行|login|sign in|continue/i.test(text)) return el;
    }
    return null;
  }
  /** ログイン画面ならGoogle SSOを1回だけ試す。戻り値: 'redirect'（遷移待ち）|'in'（入れた）|null（試せない/失敗） */
  async function tryNlobbySso(env, opt) {
    var btn = googleLoginButton(env.document);
    if (!btn || typeof btn.click !== 'function') return null;
    try {
      var last = Number(env.sessionStorage && env.sessionStorage.getItem('mh_nlobby_sso_at') || 0);
      if (last && Date.now() - last < 60000) return null; // 戻ってきた直後の再押下ループ防止
      if (env.sessionStorage) env.sessionStorage.setItem('mh_nlobby_sso_at', String(Date.now()));
    } catch (e) { /* ガードなしでも1回だけ押す */ }
    var href0 = env.location.href;
    try { btn.click(); } catch (e) { return null; }
    var waitMs = opt && opt.ssoWaitMs != null ? opt.ssoWaitMs : 10000, t0 = Date.now();
    while (Date.now() - t0 < waitMs) {
      await sleep(500);
      if (env.location.href !== href0) return 'redirect'; // Google/SSO中継へ遷移。戻った先で再実行される
      if (!isLoginText(env.document)) return 'in'; // SPAのままログイン完了
    }
    return env.location.href !== href0 ? 'redirect' : null;
  }
  /** 文書（表示中 DOM か fetch した HTML）からお知らせを抽出: リンク + Next.js の埋め込みデータ */
  function nlobbyExtract(doc, origin) {
    var out = [];
    var as = Array.prototype.slice.call(doc.querySelectorAll('a[href]') || []);
    as.forEach(function (a) {
      var href = a.getAttribute('href') || '';
      var title = String(a.textContent || '').replace(/\s+/g, ' ').trim();
      if (!NOTICE_RE.test(href) || title.length <= 3 || EXCLUDE_RE.test(href) || /規約|ヘルプ|よくある質問|ログイン|ログアウト/.test(title)) return;
      if (isJunkTitle(title) || /\/news\/?$/.test(href) || /auth|login|signin/i.test(href)) return; // ナビ（お知らせ一覧・ログイン等）は連絡ではない
      var abs = a.href && /^https:/.test(a.href) ? a.href : (/^\//.test(href) ? origin + href : href);
      if (!/^https:\/\/[a-z0-9.-]*nnn\.ed\.jp\//.test(abs)) return;
      abs = abs.replace(/#.*$/, ''); // ページ内アンカー違いで同じお知らせが別IDにならないように
      var near = '';
      try { near = a.parentElement ? a.parentElement.textContent : ''; } catch (e) { near = ''; }
      out.push({ id: abs, title: title.slice(0, 300), url: abs, created_at: dateIn(near) || dateIn(title), kind: 'nlobby_notice' });
    });
    // SSR/Next.js: <script id="__NEXT_DATA__"> の JSON から title と id を持つお知らせらしき配列を拾う
    var nd = doc.getElementById ? doc.getElementById('__NEXT_DATA__') : null;
    if (nd) {
      var data = null;
      try { data = JSON.parse(nd.textContent || 'null'); } catch (e) { data = null; }
      var budget = 20000;
      (function walk(v, key, depth) {
        if (!v || typeof v !== 'object' || depth > 12 || --budget < 0) return;
        if (Array.isArray(v)) {
          if (NOTICE_RE.test(key || '')) {
            v.slice(0, 100).forEach(function (n) {
              if (!n || typeof n !== 'object') return;
              var title = n.title || n.subject || n.name;
              var id = n.id != null ? n.id : n.newsId != null ? n.newsId : n.uuid;
              if (typeof title !== 'string' || title.trim().length <= 3 || id == null) return;
              var url = typeof n.url === 'string' && /^https:\/\/[a-z0-9.-]*nnn\.ed\.jp\//.test(n.url) ? n.url : '';
              out.push({ id: url || 'nlobby-' + String(id).slice(0, 80), title: title.replace(/\s+/g, ' ').trim().slice(0, 300), url: url,
                body: typeof n.body === 'string' ? n.body.slice(0, 2000) : undefined,
                created_at: n.publishedAt || n.published_at || n.createdAt || n.created_at || undefined, kind: 'nlobby_notice' });
            });
          }
          v.forEach(function (x) { walk(x, key, depth + 1); });
          return;
        }
        Object.keys(v).forEach(function (k) { walk(v[k], k, depth + 1); });
      })(data, '', 0);
    }
    // カード型DOM（a[href]でないお知らせ）: 見出し＋日付のある繰り返し要素から拾う
    try {
      var cards = Array.prototype.slice.call(doc.querySelectorAll('li, article') || []);
      cards.slice(0, 200).forEach(function (c) {
        var text = String(c.textContent || '').replace(/\s+/g, ' ').trim();
        var date = dateIn(text);
        if (!date || text.length <= 8 || text.length > 400) return;
        var head = '';
        try { var h = c.querySelector && c.querySelector('h1,h2,h3,h4,strong'); head = h ? String(h.textContent || '').replace(/\s+/g, ' ').trim() : ''; } catch (e) { head = ''; }
        var title = head.length > 3 ? head : text.replace(/(20\d{2})[\/\-.年]\d{1,2}[\/\-.月]\d{1,2}日?/, '').trim();
        if (title.length <= 3 || EXCLUDE_RE.test(title)) return;
        out.push({ id: hashId(title + '|' + date), title: title.slice(0, 300), url: '', created_at: date, kind: 'nlobby_notice' });
      });
    } catch (e) { /* カード抽出は予備経路 */ }
    // 同じお知らせがリンク（URL）と埋め込みデータ（nlobby-<番号>）の両方で拾われたら、URL の方に寄せて1件にする
    // （周期ごとに拾い方が変わると、同じ連絡が別IDで何度も新着になっていた）
    var byTail = {};
    out.forEach(function (it) { var m = /\/([^\/?#]+)\/?(?:\?.*)?$/.exec(it.url || ''); if (m) byTail[m[1] + '\n' + it.title] = it; });
    out = out.filter(function (it) {
      if (it.url || it.id.indexOf('nlobby-') !== 0) return true;
      var hit = byTail[it.id.slice(7) + '\n' + it.title];
      if (!hit) return true;
      if (!hit.body && it.body) hit.body = it.body;
      if (!hit.created_at && it.created_at) hit.created_at = it.created_at;
      return false;
    });
    var seen = {};
    return out.filter(function (it) { if (seen[it.id]) return false; seen[it.id] = 1; return true; }).slice(0, 100);
  }

  /** DOMParser が使えない時の最小の代用品（a[href] と __NEXT_DATA__ だけ。nlobbyExtract が使う範囲のみ） */
  function htmlShim(html) {
    html = String(html || '');
    var anchors = [], re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi, m;
    while ((m = re.exec(html)) && anchors.length < 2000) {
      var hm = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[1]);
      if (!hm) continue;
      (function (href, text) {
        anchors.push({ href: '', textContent: text, getAttribute: function (n) { return n === 'href' ? href : null; } });
      })(xmlText(hm[1] != null ? hm[1] : hm[2]), xmlText(m[2].replace(/<[^>]*>/g, ' ')));
    }
    var nd = /<script\b[^>]*\bid\s*=\s*["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
    return {
      querySelectorAll: function (sel) { return sel === 'a[href]' ? anchors : []; },
      getElementById: function (id) { return id === '__NEXT_DATA__' && nd ? { textContent: nd[1] } : null; },
    };
  }


  /** ナビ・バッジ等のゴミ題名（連絡ではない）。実機で「ログインする」「99+お知らせ」が新着に並んだ。 */
  function isJunkTitle(title) {
    var t = String(title || '').replace(/\s+/g, ' ').trim();
    return !t || /^(ログインする|ログイン|ログアウト|お知らせ|お知らせ一覧|ホーム|トップ|戻る|メニュー|マイページ)$/.test(t)
      || /^\d+\+?\s*お知らせ$/.test(t) || /^お知らせ\s*\d+\+?$/.test(t);
  }
  function textLines(el) {
    var raw = '';
    try { raw = String((el && (el.innerText || el.textContent)) || ''); } catch (e) { raw = ''; }
    return raw.split(/\n+/).map(function (x) { return x.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
  }
  var DATE_LINE = /^(20\d{2})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})日?(\s*\d{1,2}:\d{2})?$/;
  /** 一覧DOMから実お知らせだけ: /news/<id> リンク。題名は行の中で一番長いもの（日付・バッジ行を除く）。 */
  function nlobbyNewsList(doc, origin) {
    var out = [], seen = {};
    Array.prototype.slice.call(doc.querySelectorAll('a[href]') || []).forEach(function (a) {
      var href = a.getAttribute('href') || '';
      var m = /\/news\/([A-Za-z0-9_-]+)\/?(?:[?#].*)?$/.exec(href);
      if (!m || seen[m[1]]) return;
      var lines = textLines(a).filter(function (l) { return !DATE_LINE.test(l) && !/^(未読|既読|NEW|new)$/.test(l); });
      var title = lines.slice().sort(function (x, y) { return y.length - x.length; })[0] || '';
      title = title.replace(/^(20\d{2})[\/\-.年]\d{1,2}[\/\-.月]\d{1,2}日?\s*/, '').trim();
      if (title.length <= 3 || isJunkTitle(title) || EXCLUDE_RE.test(title)) return;
      var near = '';
      try { near = a.parentElement ? a.parentElement.textContent : ''; } catch (e) { near = ''; }
      seen[m[1]] = 1;
      var rest = lines.filter(function (l) { return l !== title && l.length > 3; });
      out.push({ id: origin + '/news/' + m[1], title: title.slice(0, 300), url: origin + '/news/' + m[1],
        body: rest.join('\n').slice(0, 2000) || undefined,
        created_at: dateIn(near) || dateIn(String(a.textContent || '')), kind: 'nlobby_notice' });
    });
    return out;
  }
  /** 詳細DOMから本文: main/article の行からナビ・定型を除く。題名行は本文に入れない。 */
  function nlobbyDetail(doc, title) {
    var root = null;
    try { root = doc.querySelector('main, article, [role="main"]') || doc.body; } catch (e) { root = doc.body; }
    if (!root) return { body: '' };
    var clone = root;
    try {
      if (root.cloneNode) {
        clone = root.cloneNode(true);
        Array.prototype.slice.call(clone.querySelectorAll('nav, header, footer, aside, button, script, style, form') || [])
          .forEach(function (el) { try { el.remove(); } catch (e) { /* 無視 */ } });
      }
    } catch (e) { clone = root; }
    var lines = textLines(clone), date, sender = '', body = [];
    lines.forEach(function (l) {
      if (isJunkTitle(l) || /^(お知らせ一覧へ|一覧へ戻る|戻る|ホーム|マイページ|ログアウト|ログインする)$/.test(l)) return;
      if (title && l === title) return;
      var dm = DATE_LINE.exec(l);
      if (dm && !date) { date = dateIn(l); return; }
      var sm = /^(?:発信|送信者|差出人|カテゴリ|区分)[:：]\s*(.+)$/.exec(l);
      if (sm && !sender) { sender = sm[1].trim().slice(0, 120); return; }
      body.push(l);
    });
    return { body: body.join('\n').slice(0, 8000), created_at: date, sender: sender || undefined };
  }
  var JOB_KEY = 'mh_nlobby_job';
  function jobLoad(env) {
    try { var j = JSON.parse(env.sessionStorage.getItem(JOB_KEY) || 'null'); return j && j.items ? j : null; } catch (e) { return null; }
  }
  function jobSave(env, job) { try { env.sessionStorage.setItem(JOB_KEY, JSON.stringify(job)); } catch (e) { /* 無視 */ } }
  function jobClear(env) { try { env.sessionStorage.removeItem(JOB_KEY); } catch (e) { /* 無視 */ } }
  async function waitFor(fn, waitMs) {
    var t0 = Date.now(), v = fn();
    while (!v && Date.now() - t0 < waitMs) { await sleep(500); v = fn(); }
    return v;
  }

  /**
   * N Lobby: 描画完了を sleep で待たない。①表示中 DOM を即抽出 ②空なら同一オリジンの一覧ページを fetch して
   * HTML から即抽出（非表示窓でも進む）③それでも空なら DOM 変化/tick で短く待つ。何も無ければ空で返す（時間切れにしない）。
   */
  async function nlobby(env, opt) {
    opt = opt || {};
    var doc = env.document;
    var origin = env.location && env.location.hostname ? 'https://' + env.location.hostname : 'https://nlobby.nnn.ed.jp';
    if (isLoginText(doc)) {
      // 同じ学校アカウントのGoogleセッションがあれば、そのままSSOで入って収集する
      var sso = await tryNlobbySso(env, opt);
      if (sso === 'redirect') return { ssoRedirect: true };
      if (sso !== 'in') return { loginRequired: true };
    }
    // 中身を取る本経路: /news 一覧（描画待ち）→ 詳細を順に開いて本文取得。
    // Next.js のクライアント描画なので、ホームDOMや一覧HTMLのfetchでは題名すら取れない（実機で確認）。
    var path = String((env.location && env.location.pathname) || '/');
    var canNav = env.location && typeof env.location.replace === 'function' && env.sessionStorage;
    if (canNav && opt.news !== false) {
      var job = jobLoad(env);
      if (job && Date.now() - (job.started || 0) > 150000) { jobClear(env); job = null; }
      var detailM = /^\/news\/([A-Za-z0-9_-]+)\/?$/.exec(path);
      if (job && detailM) {
        var cur = job.items[job.idx];
        if (cur && cur.url === origin + '/news/' + detailM[1]) {
          var det = await waitFor(function () {
            var d = nlobbyDetail(doc, cur.title);
            return d.body.length >= 20 ? d : null;
          }, opt.detailWaitMs != null ? opt.detailWaitMs : 6000) || nlobbyDetail(doc, cur.title);
          if (det.body) cur.body = det.body;
          if (det.created_at && !cur.created_at) cur.created_at = det.created_at;
          if (det.sender && !cur.sender) cur.sender = det.sender;
          job.idx++;
        }
        var next = job.items[job.idx];
        if (next && job.idx < (opt.detailCap != null ? opt.detailCap : 12) && Date.now() - job.started < 70000) {
          jobSave(env, job);
          env.location.replace(next.url);
          return { ssoRedirect: true };
        }
        jobClear(env);
        if (job.items.length) return { items: job.items.slice(0, 100) };
      }
      if (!/^\/news\/?$/.test(path)) {
        env.location.replace(origin + '/news');
        return { ssoRedirect: true };
      }
      var list = await waitFor(function () {
        var l = nlobbyNewsList(doc, origin);
        return l.length ? l : null;
      }, opt.listWaitMs != null ? opt.listWaitMs : 20000) || [];
      // 無限スクロール分を少しだけ追加で拾う
      for (var sc = 0; sc < 3 && list.length && list.length < 60; sc++) {
        try { if (env.scrollTo) env.scrollTo(0, 1e9); } catch (e) { break; }
        await sleep(opt.scrollMs != null ? opt.scrollMs : 800);
        var more = nlobbyNewsList(doc, origin), ids = {};
        list.forEach(function (it) { ids[it.id] = 1; });
        var added = 0;
        more.forEach(function (it) { if (!ids[it.id]) { list.push(it); added++; } });
        if (!added) break;
      }
      if (list.length) {
        var cap = opt.detailCap != null ? opt.detailCap : 12;
        if (cap > 0) {
          jobSave(env, { started: Date.now(), items: list, idx: 0 });
          env.location.replace(list[0].url);
          return { ssoRedirect: true };
        }
        return { items: list.slice(0, 100) };
      }
      // 一覧が空のままなら従来経路へ（失敗は nlobby-empty で見える化）
    }
    var items = nlobbyExtract(doc, origin).filter(function (it) { return !isJunkTitle(it.title); });
    var seen = {};
    items.forEach(function (it) { seen[it.id] = 1; });
    // ホームで1件拾えても終わらない: お知らせ一覧らしいリンク＋推測パスを辿って統合する
    // （従来はホームのリンク1件で即returnし、一覧を取りに行かなかった）
    if (env.fetch) {
      var cand = [];
      try {
        Array.prototype.slice.call(doc.querySelectorAll('a[href]') || []).forEach(function (a) {
          var href = a.getAttribute('href') || '', text = String(a.textContent || '').trim();
          if ((/お知らせ/.test(text) || NOTICE_RE.test(href)) && !EXCLUDE_RE.test(href) && !EXCLUDE_RE.test(text)) {
            var abs = a.href && /^https:/.test(a.href) ? a.href : (/^\//.test(href) ? origin + href : '');
            if (/^https:\/\/[a-z0-9.-]*nnn\.ed\.jp\//.test(abs) && cand.indexOf(abs) < 0) cand.push(abs.replace(/#.*$/, ''));
          }
        });
      } catch (e) { /* リンク列挙は予備 */ }
      (opt.paths || ['/news', '/notice', '/information', '/announcements', '/oshirase', '/']).forEach(function (path) {
        var u = origin + path; if (cand.indexOf(u) < 0) cand.push(u);
      });
      var fetchedNew = false;
      for (var i = 0; i < cand.length && i < 6 && !fetchedNew; i++) {
        var r;
        try { r = await within(env.fetch(cand[i], { credentials: 'include', redirect: 'follow' }), opt.fetchMs != null ? opt.fetchMs : 15000, 'nlobby-fetch-timeout'); }
        catch (e) { continue; }
        if (r.url && isLoginPage(new URL(r.url))) return { loginRequired: true };
        if (!r.ok) continue;
        var html = '';
        try { html = await r.text(); } catch (e) { continue; }
        if (/N Lobby ログイン|高校メールアドレスのみ利用できます/.test(html)) return { loginRequired: true };
        var parsed = null;
        if (env.DOMParser) { try { parsed = new env.DOMParser().parseFromString(html, 'text/html'); } catch (e) { parsed = null; } }
        nlobbyExtract(parsed || htmlShim(html), origin).filter(function (it) { return !isJunkTitle(it.title); }).forEach(function (it) {
          if (!seen[it.id]) { seen[it.id] = 1; items.push(it); fetchedNew = true; }
        });
      }
    }
    if (!items.length) {
      // SPAが後から描画する場合だけ短く待つ
      var waitMs = opt.waitMs != null ? opt.waitMs : 8000, t0 = Date.now(), mo = null, wake = null;
      try {
        if (env.MutationObserver && doc.body) {
          mo = new env.MutationObserver(function () { if (wake) wake(); });
          mo.observe(doc.body, { childList: true, subtree: true });
        }
        while (!items.length && Date.now() - t0 < waitMs) {
          await new Promise(function (res) { wake = res; sleep(500).then(res); });
          wake = null;
          if (isLoginText(doc)) return { loginRequired: true };
          items = nlobbyExtract(doc, origin).filter(function (it) { return !isJunkTitle(it.title); });
        }
      } finally { if (mo) mo.disconnect(); }
    }
    // 0件を「成功」にしない（取れていないのか本当に無いのか分からない状態を画面に出す）
    if (!items.length) throw codeErr('nlobby-empty');
    return { items: items.slice(0, 100) };
  }

  // 失敗理由の詳細コード（固定語・HTTP状態・Slackのエラーコードのみ。本文・宛先・URL等の個人情報は入れない）
  // 想定外の例外は文言を捨て、どの段階の何型の例外かだけ残す（例: exception:slack:TypeError）
  var SAFE = /^[a-z0-9_.:-]{1,40}$/i;
  function detailOf(e, where) {
    var d = e && (e.code || (e.slack ? 'slack:' + e.slack : e.message));
    d = String(d || '');
    if (SAFE.test(d) && !/\s/.test(d) && (e && (e.code || e.slack) || /^[a-z0-9_.:-]+$/.test(d) && /[-:]/.test(d))) return d;
    var name = e && typeof e.name === 'string' && /^[A-Za-z]{1,20}$/.test(e.name) ? e.name : '';
    var x = 'exception' + (where ? ':' + where : '') + (name ? ':' + name : '');
    return SAFE.test(x) ? x : 'exception';
  }

  /** 1ページにつき結果を必ず1回だけ返す（例外・想定外ホスト・ログイン画面でも）。 */
  async function run(env, send, progress, opt) {
    opt = opt || {};
    progress = progress || function () {};
    var done = false, where = '';
    function finish(p) { if (done) return; done = true; send(p); }
    try {
      var loc = env.location, host = loc.hostname;
      progress('started');
      if (SOURCE === 'nlobby' && host === 'accounts.google.com') {
        // N LobbyのSSO途中（アカウント選択が必要ならRust側が猶予後に要ログインで確定する）
        progress('waiting');
        return;
      }
      if (isLoginPage(loc)) {
        // SSO の途中経路かもしれないので少し待ち、ここに留まっていればログインが必要（Rust 側も URL で判定）
        progress('waiting');
        await sleep(opt.loginWaitMs != null ? opt.loginWaitMs : 6000);
        if (env.location.href === loc.href || isLoginPage(env.location)) finish({ loginRequired: true });
        return;
      }
      if (SOURCE === 'gmail' && host === 'mail.google.com') { where = 'gmail'; progress('extracting'); return finish(await gmail(env, opt)); }
      if (SOURCE === 'slack' && host === 'app.slack.com') { where = 'slack'; progress('extracting'); return finish(await slack(env, opt)); }
      if (SOURCE === 'slack' && /\.slack\.com$/.test(host)) {
        // ワークスペース直下（中継画面）: 自動遷移を待ち、進まなければブラウザ版クライアントへ1回だけ移動（閲覧のみ）
        progress('waiting');
        await sleep(opt.redirectWaitMs != null ? opt.redirectWaitMs : 5000);
        if (env.location.href !== loc.href) return; // 遷移した先のページで再実行される
        var key = 'mh_collect_redirected';
        var tried = false;
        try { tried = env.sessionStorage.getItem(key) === '1'; env.sessionStorage.setItem(key, '1'); } catch (e) { tried = true; }
        if (!tried) { progress('redirect'); env.location.replace('https://app.slack.com/client/'); return; }
        return finish({ loginRequired: true });
      }
      if (SOURCE === 'nlobby' && /(^|\.)nnn\.ed\.jp$/.test(host)) {
        if (host !== 'nlobby.nnn.ed.jp') {
          // N Lobby の SSO 中継（*.nnn.ed.jp）: 戻ってくるのを待つ
          progress('waiting');
          await sleep(opt.redirectWaitMs != null ? opt.redirectWaitMs : 8000);
          if (env.location.href !== loc.href) return;
          return finish({ loginRequired: true });
        }
        where = 'nlobby';
        progress('extracting');
        var nl = await nlobby(env, opt);
        if (nl && nl.ssoRedirect) return; // SSO遷移先で再実行される。ここでは確定しない
        return finish(nl);
      }
      finish({ error: 'host' }); // 想定外のページ（IPC が許可されない場合は Rust 側が URL で判定）
    } catch (e) {
      finish(e && e.code === 'nlobby-empty' ? { error: 'nlobby-empty', detail: 'nlobby-empty' } : { error: 'extract', detail: detailOf(e, where) });
    }
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { run: run, gmail: gmail, parseGmailAtom: parseGmailAtom, htmlShim: htmlShim, slack: slack, slackTeam: slackTeam, nlobby: nlobby, nlobbyExtract: nlobbyExtract, nlobbyNewsList: nlobbyNewsList, nlobbyDetail: nlobbyDetail, isJunkTitle: isJunkTitle, isLoginText: isLoginText, googleLoginButton: googleLoginButton, tryNlobbySso: tryNlobbySso, isLoginPage: isLoginPage, detailOf: detailOf, sleep: sleep, tick: tick, within: within, SLACK_READ_ONLY: SLACK_READ_ONLY }; return; }
  if (window.top !== window) return;
  // Rust 側が毎秒 eval で呼ぶ（非表示窓でタイマーが止まっても待ちを進める）。待ち解除以外の作用なし
  try { Object.defineProperty(window, '__mhTick', { value: tick, configurable: false, writable: false }); } catch (e) { /* 無視 */ }
  try { document.addEventListener('visibilitychange', tick); } catch (e) { /* 無視 */ }
  function ipc(cmd, args) {
    try {
      // Android版: 収集用 WebView の対象サイトにだけ置かれる受け口（WebViewCompat.addWebMessageListener）
      var android = window.MagnetHubBridge;
      if (android && typeof android.postMessage === 'function') { android.postMessage(JSON.stringify({ cmd: cmd, args: args })); return; }
      var p = window.__TAURI_INTERNALS__.invoke(cmd, args);
      if (p && p.catch) p.catch(function () { /* 拒否は Rust 側の URL 判定・時間切れ理由で画面に出る */ });
    } catch (e) { /* 同上 */ }
  }
  var send = function (payload) { ipc('collect_result', { source: SOURCE, payload: payload }); };
  var progress = function (stage) { ipc('collect_progress', { source: SOURCE, stage: stage }); };
  var start = function () { run(window, send, progress).catch(function () { send({ error: 'extract', detail: 'exception' }); }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
})();
