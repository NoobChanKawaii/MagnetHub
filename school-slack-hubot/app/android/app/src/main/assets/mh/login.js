// MagnetHub Android: アプリ内ログイン画面に注入する小さなスクリプト（N Lobby の公式サイトにだけ注入される）。
// PC版 src-tauri/src/main.rs の LOGIN_JS と同じ判定。
// - ログイン画面なら Google ログインボタンを1回押す（同じ学校アカウントのSSO。パスワードには触らない）。
// - ログイン画面の文言が消え、ホームらしい文言が見えたら完了の合図（固定語）だけを返す。本文は送らない。
(function () {
  if (location.hostname !== 'nlobby.nnn.ed.jp' || window.top !== window) return;
  var LOGIN_RE = /N Lobby ログイン|高校メールアドレスのみ利用できます|保護者メールアドレスのみ利用できます/;
  var HOME_RE = /お知らせ|ログアウト|マイページ|時間割|スクーリング/;
  function text() { return String((document.body && document.body.textContent) || ''); }
  function clickGoogle() {
    try {
      var last = Number(sessionStorage.getItem('mh_nlobby_sso_at') || 0);
      if (last && Date.now() - last < 30000) return;
    } catch (e) {}
    var els = document.querySelectorAll('a, button, [role="button"]');
    for (var i = 0; i < els.length; i++) {
      var t = String(els[i].textContent || '').replace(/\s+/g, ' ').trim();
      var href = String(els[i].getAttribute && els[i].getAttribute('href') || els[i].href || '');
      if (/accounts\.google\.com/.test(href) || (/google/i.test(t) && /ログイン|サインイン|続行|login|sign in|continue/i.test(t))) {
        try { sessionStorage.setItem('mh_nlobby_sso_at', String(Date.now())); } catch (e) {}
        els[i].click();
        return;
      }
    }
  }
  var sent = false;
  function probe() {
    var t = text();
    if (LOGIN_RE.test(t)) { clickGoogle(); return; }
    if (!sent && document.readyState === 'complete' && t.length > 50 && HOME_RE.test(t)) {
      sent = true;
      try { window.MagnetHubBridge.postMessage(JSON.stringify({ cmd: 'login_probe', args: { stateName: 'logged-in' } })); } catch (e) {}
    }
  }
  setInterval(probe, 800);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', probe);
  else probe();
})();
