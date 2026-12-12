// MagnetHub PC版（Tauri 2）ホスト層。非公式アプリ、読み取り専用。
// 個人情報は端末保管が絶対: ここが扱うのはデータ鍵の OS 安全領域への出し入れのみ。
//   macOS: Keychain（security コマンド） / Windows: DPAPI（暗号文ファイルのみ保管）
// 鍵・個人情報をログ・ファイル（DPAPI暗号文を除く）・外部に出さない。失敗時はエラー（平文フォールバックなし）。
// 実機未確認（VMに Rust/WebKitGTK なし）。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::Write;
use std::collections::HashMap;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::oneshot;

mod updater;

const SERVICE: &str = "MagnetHub";
const ACCOUNT: &str = "data-key";

fn run(cmd: &mut Command, input: Option<&str>) -> Result<String, String> {
    let mut child = cmd
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::null()) // 鍵が混ざり得る出力を出さない
        .spawn()
        .map_err(|_| "安全領域コマンドを実行できません".to_string())?;
    if let Some(s) = input {
        child.stdin.take().unwrap().write_all(s.as_bytes())
            .map_err(|_| "安全領域へ渡せません".to_string())?;
    }
    let out = child.wait_with_output().map_err(|_| "安全領域コマンド失敗".to_string())?;
    if !out.status.success() { return Err("安全領域コマンド失敗".into()); }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[cfg(target_os = "macos")]
mod vault {
    use super::*;
    pub fn kind() -> &'static str { "keychain" }
    pub fn load(_app: &tauri::AppHandle) -> Result<Option<String>, String> {
        match run(Command::new("security").args(
            ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"]), None) {
            Ok(s) if !s.is_empty() => Ok(Some(s)),
            _ => Ok(None), // 未登録
        }
    }
    pub fn save(_app: &tauri::AppHandle, key: &str) -> Result<(), String> {
        // 注: security CLI は -w 引数で鍵を受け取る（pc-vault.js と同方式）。同一ユーザーの
        // プロセス一覧で一瞬見える可能性あり。将来は Security.framework 直結に置換推奨。
        run(Command::new("security").args(
            ["add-generic-password", "-U", "-s", SERVICE, "-a", ACCOUNT, "-w", key]), None)?;
        Ok(())
    }
    pub fn destroy(_app: &tauri::AppHandle) -> Result<(), String> {
        let _ = run(Command::new("security").args(
            ["delete-generic-password", "-s", SERVICE, "-a", ACCOUNT]), None);
        Ok(())
    }
}

#[cfg(target_os = "windows")]
mod vault {
    use super::*;
    use tauri::Manager;
    pub fn kind() -> &'static str { "dpapi" }
    fn cipher_path(app: &tauri::AppHandle) -> Result<String, String> {
        let dir = app.path().app_data_dir().map_err(|_| "保存先がありません".to_string())?;
        std::fs::create_dir_all(&dir).map_err(|_| "保存先を作れません".to_string())?;
        Ok(dir.join("data-key.dpapi").to_string_lossy().replace('\'', "''"))
    }
    fn ps(app: &tauri::AppHandle, script: &str, input: Option<&str>) -> Result<String, String> {
        let head = format!("Add-Type -AssemblyName System.Security; $p='{}';", cipher_path(app)?);
        run(Command::new("powershell.exe").args(
            ["-NoProfile", "-NonInteractive", "-Command", &format!("{head}{script}")]), input)
    }
    pub fn load(app: &tauri::AppHandle) -> Result<Option<String>, String> {
        let s = ps(app, "if(!(Test-Path $p)){exit 0}; $c=[IO.File]::ReadAllBytes($p); \
            $b=[Security.Cryptography.ProtectedData]::Unprotect($c,$null,'CurrentUser'); \
            [Console]::Out.Write([Convert]::ToBase64String($b))", None)?;
        Ok(if s.is_empty() { None } else { Some(s) })
    }
    pub fn save(app: &tauri::AppHandle, key: &str) -> Result<(), String> {
        // 鍵は stdin 経由（引数・ログに出さない）。保管するのは DPAPI 暗号文のみ。
        ps(app, "$k=[Console]::In.ReadToEnd().Trim(); $b=[Convert]::FromBase64String($k); \
            $c=[Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'); \
            [IO.File]::WriteAllBytes($p,$c)", Some(key))?;
        Ok(())
    }
    pub fn destroy(app: &tauri::AppHandle) -> Result<(), String> {
        ps(app, "if(Test-Path $p){Remove-Item -Force $p}", None)?;
        Ok(())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod vault {
    pub fn kind() -> &'static str { "none" }
    pub fn load(_a: &tauri::AppHandle) -> Result<Option<String>, String> {
        Err("対応していないOSです（鍵の安全領域がありません）".into())
    }
    pub fn save(_a: &tauri::AppHandle, _k: &str) -> Result<(), String> {
        Err("対応していないOSです（鍵の安全領域がありません）".into())
    }
    pub fn destroy(_a: &tauri::AppHandle) -> Result<(), String> { Ok(()) }
}

/// vault・外部オープン・ログイン・収集の起動は自前画面（main）からだけ受け付ける。
/// 収集用の公式サイト窓（リモートページ）から鍵や任意コマンドに触らせない。
fn main_only(w: &WebviewWindow) -> Result<(), String> {
    if w.label() == "main" { Ok(()) } else { Err("許可されていない呼び出し元です".into()) }
}

#[tauri::command]
fn vault_kind(window: WebviewWindow) -> Result<&'static str, String> { main_only(&window)?; Ok(vault::kind()) }
#[tauri::command]
fn vault_load(app: tauri::AppHandle, window: WebviewWindow) -> Result<Option<String>, String> { main_only(&window)?; vault::load(&app) }
#[tauri::command]
fn vault_save(app: tauri::AppHandle, window: WebviewWindow, key: String) -> Result<(), String> { main_only(&window)?; vault::save(&app, &key) }
#[tauri::command]
fn vault_destroy(app: tauri::AppHandle, window: WebviewWindow) -> Result<(), String> { main_only(&window)?; vault::destroy(&app) }

/// 外部ブラウザで開く（アプリ内ログイン窓が使えない時の予備）。許可先は学校関連の https のみ。
#[tauri::command]
fn open_external(window: WebviewWindow, url: String) -> Result<(), String> {
    main_only(&window)?;
    const ALLOWED: [&str; 6] = [
        "https://accounts.google.com/", "https://n-highschool.slack.com/",
        "https://app.slack.com/", "https://mail.google.com/",
        "https://nlobby.nnn.ed.jp/", "https://secure.nnn.ed.jp/",
    ];
    if !ALLOWED.iter().any(|a| url.starts_with(a)) { return Err("許可されていない宛先です".into()); }
    #[cfg(target_os = "macos")]
    let r = Command::new("open").arg(&url).spawn();
    #[cfg(target_os = "windows")]
    let r = Command::new("cmd").args(["/C", "start", "", &url]).spawn();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let r: std::io::Result<std::process::Child> = Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "unsupported"));
    r.map(|_| ()).map_err(|_| "ブラウザを開けませんでした".to_string())
}

// ---------- アプリ内ログイン（公式サイトをそのまま表示。パスワードは各公式サイトにだけ入力され、MagnetHub は受け取らない） ----------
// Google の埋め込みWebView拒否を避けるため通常ブラウザと同じ UA を名乗る（実機未検証）。
// Slack はブラウザ版数で弾く（2026-12時点で Safari 26+ / Chrome 143+ が公式要件）。
// 旧 Safari 17.5 UA は「サポートされていません」になるため、要件を満たす版数を名乗る。
#[cfg(target_os = "windows")]
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
#[cfg(not(target_os = "windows"))]
const BROWSER_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const LOGIN_NAMES: [&str; 3] = ["google", "slack", "nlobby"];
const LOGIN_URLS: [&str; 3] = [
    "https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F",
    "https://n-highschool.slack.com/",
    "https://nlobby.nnn.ed.jp/",
];

/// ログイン窓の進行状態（login_probe コマンドと共有する）。
#[derive(Default)]
struct LoginState(Mutex<LoginProg>);
#[derive(Default, Clone, Copy)]
struct LoginProg { step: usize, chain: bool }

/// ログイン窓に注入する小さなスクリプト（N Lobbyだけに作用）。
/// - ログイン画面なら Google ログインボタンを1回押す（同じ学校アカウントのSSO。パスワードは触らない）。
/// - ログイン画面の文言が消え、ホームらしい文言が見えたら login_probe で完了を伝える（本文は送らない）。
const LOGIN_JS: &str = r#"
(function () {
  if (location.hostname !== 'nlobby.nnn.ed.jp') return;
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
      try { window.__TAURI_INTERNALS__.invoke('login_probe', { stateName: 'logged-in' }); } catch (e) {}
    }
  }
  setInterval(probe, 800);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', probe);
  else probe();
})();
"#;

fn is_login_page(u: &tauri::Url) -> bool {
    let p = u.path().to_ascii_lowercase();
    u.host_str() == Some("accounts.google.com") || p.contains("signin") || p.contains("sign_in") || p.contains("login")
}
/// 各段階の「ログイン完了」= 公式サイトのログイン後画面に着いたこと。
fn login_step_done(step: usize, u: &tauri::Url) -> bool {
    let host = u.host_str().unwrap_or("");
    match step {
        0 => host == "mail.google.com",
        1 => host == "app.slack.com" && u.path().starts_with("/client"),
        // N Lobbyのログイン画面はパスが / のまま出るため、URLだけでは完了と判定できない
        // （着いた瞬間に完了扱いして窓を閉じていたのがログイン切れの真因）。画面テキスト確認（login_probe）で確定する。
        2 => false,
        _ => false,
    }
}

/// target=google なら Google → Slack → N Lobby の順に公式ログインを案内し、各完了を main へ通知する。
/// N Lobby は画面テキスト確認（login_probe）で完了を確定する（URL判定ではログイン画面を完了と誤認する）。
fn advance_login(app: &tauri::AppHandle, state: &LoginState) {
    let prog = { let mut g = state.0.lock().unwrap(); let p = *g; g.step = p.step + 1; p };
    if prog.step >= 3 { return; }
    let _ = app.emit_to("main", "mh-login-step", serde_json::json!({ "target": LOGIN_NAMES[prog.step], "done": true }));
    let app2 = app.clone();
    let next = prog.step + 1;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1200)).await;
        if let Some(w) = app2.get_webview_window("mh-login") {
            if prog.chain && next < 3 { let _ = w.navigate(LOGIN_URLS[next].parse().unwrap()); }
            else { let _ = w.close(); }
        }
    });
}

#[tauri::command]
async fn open_login_window(app: tauri::AppHandle, window: WebviewWindow, state: State<'_, LoginState>, target: String) -> Result<(), String> {
    main_only(&window)?;
    let start = LOGIN_NAMES.iter().position(|n| *n == target).ok_or("対応していないログイン先です")?;
    { let mut g = state.0.lock().unwrap(); *g = LoginProg { step: start, chain: start == 0 }; }
    if let Some(w) = app.get_webview_window("mh-login") {
        let _ = w.navigate(LOGIN_URLS[start].parse().unwrap());
        let _ = w.set_focus();
        return Ok(());
    }
    let app2 = app.clone();
    let w = WebviewWindowBuilder::new(&app, "mh-login", WebviewUrl::External(LOGIN_URLS[start].parse().unwrap()))
        .title("MagnetHub ログイン（公式サイト）")
        .inner_size(520.0, 760.0)
        .user_agent(BROWSER_UA)
        .initialization_script(LOGIN_JS)
        .on_navigation(move |u| {
            // Google/Slack はURLで完了判定できる。N Lobby は login_probe（画面テキスト）で確定する。
            let st = app2.state::<LoginState>();
            let step = st.0.lock().unwrap().step;
            if step < 2 && login_step_done(step, u) { advance_login(&app2, &st); }
            true
        })
        .build()
        .map_err(|_| "ログイン画面を開けませんでした".to_string())?;
    let app4 = app.clone();
    w.on_window_event(move |e| {
        if let tauri::WindowEvent::Destroyed = e {
            let done = app4.state::<LoginState>().0.lock().unwrap().step;
            let _ = app4.emit_to("main", "mh-login-closed", serde_json::json!({ "next": LOGIN_NAMES.get(done).copied() }));
        }
    });
    Ok(())
}

/// ログイン窓（N Lobby）からの完了合図。固定語だけ受け付け、窓ラベルとホストを検査する。本文・個人情報は来ない。
#[tauri::command]
fn login_probe(app: tauri::AppHandle, webview: tauri::Webview, state: State<'_, LoginState>, state_name: String) -> Result<(), String> {
    if webview.label() != "mh-login" || state_name != "logged-in" { return Err("許可されていない呼び出しです".into()); }
    let host = webview.url().ok().and_then(|u| u.host_str().map(|h| h.to_string())).unwrap_or_default();
    if host != "nlobby.nnn.ed.jp" { return Err("許可されていない呼び出し元です".into()); }
    if state.0.lock().unwrap().step == 2 { advance_login(&app, &state); }
    Ok(())
}

// ---------- 自動収集（読み取り専用）: ログイン済みの公式サイトを非表示窓で開き、同梱スクリプトで抽出 ----------
// 取得は各公式サイト自身への読み取りAPI/フィードのみ。抽出結果は collect_result で main 経由の暗号化ストアへ。外部送信なし。
// IPC 権限（Tauri 2 ACL）: build.rs の AppManifest でコマンド権限を定義し、capabilities/collector.json で
// 収集窓（公式サイトのリモートURL）には collect_result / collect_progress だけを許可する。鍵などはリモートから呼べない。
// スクリプトが応答しない場合（IPC拒否・ログイン画面・想定外ページ）も Rust 側で現在URLを見て理由を返す（黙って時間切れにしない）。
const COLLECT_JS: &str = include_str!("collect.js");
const COLLECT_TIMEOUT_SECS: u64 = 90;
/// ログイン画面・想定外ページにこの秒数留まったら確定（SSO の途中経路は数秒で抜ける）
const COLLECT_ODD_GRACE_SECS: u64 = 10;

struct Slot { tx: Option<oneshot::Sender<serde_json::Value>>, stage: &'static str }
#[derive(Default)]
struct Pending(Mutex<HashMap<String, Slot>>);

fn collect_url(source: &str) -> Option<&'static str> {
    match source {
        "gmail" => Some("https://mail.google.com/mail/u/0/"),
        // ワークスペース直下は「アプリで開く」中継画面で止まることがあるため、ブラウザ版クライアントを直接開く
        "slack" => Some("https://app.slack.com/client/"),
        // お知らせ一覧を直接開く（ホーム経由だとナビしか拾えず中身が取れなかった）
        "nlobby" => Some("https://nlobby.nnn.ed.jp/news"),
        _ => None,
    }
}
fn collect_host_ok(source: &str, host: &str) -> bool {
    match source {
        "gmail" => host == "mail.google.com",
        "slack" => host == "app.slack.com" || host.ends_with(".slack.com"),
        "nlobby" => host == "nlobby.nnn.ed.jp" || host.ends_with(".nnn.ed.jp"),
        _ => false,
    }
}
/// 収集窓の現在ページ: "ok"（対象サイト／読み込み前） / "login"（ログイン画面） / "host"（想定外ページ）
fn collect_page_kind(source: &str, u: &tauri::Url) -> &'static str {
    let host = match u.host_str() { Some(h) => h, None => return "ok" }; // about:blank 等
    // N Lobby収集がGoogle SSOへ遷移した途中。すぐ要ログインにせず、戻ってくる猶予を与える
    if source == "nlobby" && host == "accounts.google.com" { return "sso"; }
    if is_login_page(u) || host == "slack.com" { return "login"; }
    if collect_host_ok(source, host) { return "ok"; }
    // Gmail 未ログイン時は Google の案内ページ（workspace.google.com 等）へ飛ぶ
    if source == "gmail" && (host == "google.com" || host.ends_with(".google.com")) { return "login"; }
    "host"
}

#[tauri::command]
async fn collect_source(app: tauri::AppHandle, window: WebviewWindow, state: State<'_, Pending>, source: String) -> Result<serde_json::Value, String> {
    main_only(&window)?;
    run_collect_window(&app, &state, &source).await
}

async fn run_collect_window(app: &tauri::AppHandle, state: &State<'_, Pending>, source: &str) -> Result<serde_json::Value, String> {
    let url = collect_url(source).ok_or("対応していないソースです")?;
    let label = format!("mh-collect-{source}");
    if let Some(old) = app.get_webview_window(&label) { let _ = old.destroy(); }
    let (tx, mut rx) = oneshot::channel();
    state.0.lock().unwrap().insert(label.clone(), Slot { tx: Some(tx), stage: "" });
    let script = COLLECT_JS.replace("__MH_SOURCE__", source);
    let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url.parse().unwrap()))
        .title("MagnetHub 収集中")
        .visible(false)
        .focused(false)
        .user_agent(BROWSER_UA)
        .initialization_script(&script)
        .build();
    let w = match built {
        Ok(w) => w,
        Err(_) => { state.0.lock().unwrap().remove(&label); return Ok(serde_json::json!({ "error": "window" })); }
    };
    let started = std::time::Instant::now();
    let mut odd: Option<(std::time::Instant, &'static str)> = None;
    let out = loop {
        match tokio::time::timeout(Duration::from_secs(1), &mut rx).await {
            Ok(Ok(v)) => break v,
            Ok(Err(_)) => break serde_json::json!({ "error": "no-script" }),
            Err(_) => {}
        }
        // 非表示窓では setTimeout が止まることがあるため、毎秒スクリプトの待ちを外から進める（待ち解除のみ・読み取り専用）
        let _ = w.eval("window.__mhTick&&window.__mhTick()");
        let kind = w.url().map(|u| collect_page_kind(source, &u)).unwrap_or("ok");
        if kind == "ok" {
            odd = None;
        } else {
            match odd {
                Some((t, k)) if k == kind => {
                    let grace = if kind == "sso" { 25 } else { COLLECT_ODD_GRACE_SECS };
                    if t.elapsed() >= Duration::from_secs(grace) {
                        break if kind == "login" || kind == "sso" { serde_json::json!({ "loginRequired": true }) } else { serde_json::json!({ "error": "host" }) };
                    }
                }
                _ => odd = Some((std::time::Instant::now(), kind)),
            }
        }
        if started.elapsed() >= Duration::from_secs(COLLECT_TIMEOUT_SECS) {
            // 同梱スクリプトから合図が一度も来ていない = スクリプト未実行か IPC 拒否
            let stage: &'static str = { state.0.lock().unwrap().get(&label).map(|s| s.stage).unwrap_or("") };
            break serde_json::json!({ "error": if stage.is_empty() { "no-script" } else { "timeout" }, "stage": stage });
        }
    };
    let _ = w.destroy();
    state.0.lock().unwrap().remove(&label);
    Ok(out)
}

/// 収集窓の同梱スクリプトだけが呼べる。窓ラベルと現在の公式サイトのホストが一致しない呼び出しは捨てる。
fn collect_caller_ok(webview: &tauri::Webview, source: &str) -> bool {
    if webview.label() != format!("mh-collect-{source}") { return false; }
    let host = webview.url().ok().and_then(|u| u.host_str().map(|h| h.to_string())).unwrap_or_default();
    collect_host_ok(source, &host)
}

#[tauri::command]
fn collect_result(webview: tauri::Webview, state: State<'_, Pending>, source: String, payload: serde_json::Value) -> Result<(), String> {
    if !collect_caller_ok(&webview, &source) { return Err("許可されていない呼び出し元です".into()); }
    let mut map = state.0.lock().unwrap();
    for key in [format!("mh-collect-{source}")] {
        if let Some(slot) = map.get_mut(&key) { if let Some(tx) = slot.tx.take() { let _ = tx.send(payload); break; } }
    }
    Ok(())
}

/// 進み具合の合図（固定語のみ・個人情報なし）。時間切れ時の切り分け（スクリプト未実行か抽出の遅れか）に使う。
#[tauri::command]
fn collect_progress(webview: tauri::Webview, state: State<'_, Pending>, source: String, stage: String) -> Result<(), String> {
    if !collect_caller_ok(&webview, &source) { return Err("許可されていない呼び出し元です".into()); }
    const STAGES: [&str; 4] = ["started", "waiting", "extracting", "redirect"];
    let st = STAGES.iter().copied().find(|s| *s == stage).ok_or("不明な段階です")?;
    let mut map = state.0.lock().unwrap();
    for key in [format!("mh-collect-{source}")] {
        if let Some(slot) = map.get_mut(&key) { slot.stage = st; }
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .manage(Pending::default())
        .manage(LoginState::default())
        .manage(UpdateDl::default())
        .setup(|app| {
            // 旧版の退避・一時ファイルの掃除（前回の更新で消せなかった分）
            let root = std::env::current_exe().ok().and_then(|e| updater::app_root_of(&e));
            updater::cleanup_leftovers(root.as_deref(), &std::env::temp_dir());
            // 定期チェックの心拍: 窓が隠れて WebView のタイマーが止まっても 30 秒ごとに画面側を起こす
            let h = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(30));
                let _ = h.emit_to("main", "mh-heartbeat", ());
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault_kind, vault_load, vault_save, vault_destroy, open_external,
            open_login_window, login_probe, collect_source, collect_result, collect_progress,
            apply_app_update, download_update_zip, download_update_file, open_update_settings
        ])
        .run(tauri::generate_context!())
        .expect("MagnetHub 起動失敗");
}

// ---------- アプリ単体自動更新 ----------
// 検証（Ed25519 署名）は画面側（src/app-updater.js）。ここでは取得・SHA-256 再確認・入替・再起動。
// 判定・入替の中身は updater.rs（std のみ、単体テストあり）。重い処理は spawn_blocking で本体スレッドを止めない。
// エラーは "コード|理由" の固定文（個人情報なし）で返し、画面がそのまま理由を表示する。
#[derive(Default)]
struct UpdateDl(Mutex<Option<std::path::PathBuf>>);

fn curl_get(url: &str, out: &std::path::Path) -> Result<(), updater::UpdErr> {
    #[cfg(target_os = "windows")]
    let curl = "curl.exe";
    #[cfg(not(target_os = "windows"))]
    let curl = "/usr/bin/curl";
    let ok = Command::new(curl)
        .args(["-fsSL", "--proto", "=https", "--proto-redir", "=https", "--retry", "2",
               "--connect-timeout", "20", "--max-time", "180", "--max-filesize", "104857600", "-o"])
        .arg(out).arg(url)
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .status().map(|s| s.success()).unwrap_or(false);
    if !ok { let _ = std::fs::remove_file(out); return Err(updater::UpdErr::new("download", "更新データを取得できませんでした（通信を確認してください）")); }
    let mut head = [0u8; 2];
    let is_zip = std::fs::File::open(out).and_then(|mut f| { use std::io::Read; f.read_exact(&mut head) }).is_ok() && &head == b"PK";
    if !is_zip { let _ = std::fs::remove_file(out); return Err(updater::UpdErr::new("bad-zip", "更新データが壊れています")); }
    Ok(())
}

/// 更新 zip をホスト側で取得して一時ファイルに置き、SHA-256 と大きさだけを返す（大きなデータを画面へ渡さない）。
#[tauri::command]
async fn download_update_file(window: WebviewWindow, state: State<'_, UpdateDl>, url: String) -> Result<serde_json::Value, String> {
    main_only(&window)?;
    if !updater::url_allowed(&url) { return Err(updater::UpdErr::new("zip-url", "許可されていない取得先です").wire()); }
    let path = std::env::temp_dir().join(format!("magnethub-dl-{}.zip", std::process::id()));
    let p2 = path.clone();
    let (sha, size) = tauri::async_runtime::spawn_blocking(move || -> Result<(String, u64), updater::UpdErr> {
        curl_get(&url, &p2)?;
        let size = std::fs::metadata(&p2).map(|m| m.len()).unwrap_or(0);
        let sha = updater::sha256_file(&p2).map_err(|_| updater::UpdErr::new("download", "更新データを読めません"))?;
        Ok((sha, size))
    }).await.map_err(|_| updater::UpdErr::new("download", "更新データを取得できませんでした").wire())?.map_err(|e| e.wire())?;
    *state.0.lock().unwrap() = Some(path);
    Ok(serde_json::json!({ "sha256": sha, "size": size }))
}

/// 旧方式（v31 の画面が使う）: zip を base64 で返す。v32 の画面は download_update_file を使う。
#[tauri::command]
async fn download_update_zip(window: WebviewWindow, url: String) -> Result<String, String> {
    main_only(&window)?;
    if !updater::url_allowed(&url) { return Err(updater::UpdErr::new("zip-url", "許可されていない取得先です").wire()); }
    tauri::async_runtime::spawn_blocking(move || -> Result<String, updater::UpdErr> {
        let tmp = std::env::temp_dir().join(format!("magnethub-dl-b64-{}.zip", std::process::id()));
        curl_get(&url, &tmp)?;
        let data = std::fs::read(&tmp).map_err(|_| updater::UpdErr::new("download", "更新データを読めません"));
        let _ = std::fs::remove_file(&tmp);
        Ok(updater::base64_encode(&data?))
    }).await.map_err(|_| updater::UpdErr::new("download", "更新データを取得できませんでした").wire())?.map_err(|e| e.wire())
}

/// macOS の「アプリの管理」設定を開く（入替が EPERM で拒否されたときの案内ボタン用）
#[tauri::command]
fn open_update_settings(window: WebviewWindow) -> Result<(), String> {
    main_only(&window)?;
    #[cfg(target_os = "macos")]
    {
        Command::new("/usr/bin/open").arg("x-apple.systempreferences:com.apple.preference.security?Privacy_AppBundles")
            .spawn().map(|_| ()).map_err(|_| "設定を開けませんでした".to_string())
    }
    #[cfg(not(target_os = "macos"))]
    { Err("このOSでは不要です".into()) }
}

#[cfg(target_os = "macos")]
fn apply_mac(zip: Option<Vec<u8>>, file: Option<std::path::PathBuf>, expected: Option<String>) -> Result<std::path::PathBuf, updater::UpdErr> {
    use updater::UpdErr;
    let exe = std::env::current_exe().map_err(|_| UpdErr::new("location", "アプリの場所が分かりません"))?;
    let app_root = updater::app_root_of(&exe).ok_or(UpdErr::new("location", "アプリ形式（MagnetHub.app）で起動していないため自動更新できません"))?;
    let work = std::env::temp_dir().join(format!("magnethub-update-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work).map_err(|e| updater::classify(&e))?;
    let zip_path = work.join("update.zip");
    match (zip, file) {
        (Some(bytes), _) => {
            if bytes.len() < 4 || &bytes[..2] != b"PK" { return Err(UpdErr::new("bad-zip", "更新データが壊れています")); }
            std::fs::write(&zip_path, &bytes).map_err(|e| updater::classify(&e))?;
        }
        (None, Some(f)) => { std::fs::rename(&f, &zip_path).or_else(|_| std::fs::copy(&f, &zip_path).map(|_| ())).map_err(|e| updater::classify(&e))?; }
        (None, None) => return Err(UpdErr::new("download", "更新データがありません")),
    }
    if let Some(want) = expected {
        let got = updater::sha256_file(&zip_path).map_err(|_| UpdErr::new("sha256", "更新データを読めません"))?;
        if got != want { return Err(UpdErr::new("sha256", "更新データが署名と一致しません（取得し直します）")); }
    }
    let ok = Command::new("/usr/bin/ditto").args(["-x", "-k"]).arg(&zip_path).arg(&work)
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .status().map(|s| s.success()).unwrap_or(false);
    if !ok { return Err(UpdErr::new("unzip", "更新データを展開できませんでした")); }
    let new_app = work.join(updater::APP_NAME);
    let _ = Command::new("/usr/bin/xattr").args(["-dr", "com.apple.quarantine"]).arg(&new_app).status();
    let place = |a: &std::path::Path, b: &std::path::Path| -> std::io::Result<()> {
        // 同じボリュームなら一瞬で置ける rename、だめなら ditto で複製（属性・実行権を保つ）
        if std::fs::rename(a, b).is_ok() { return Ok(()); }
        let ok = Command::new("/usr/bin/ditto").arg(a).arg(b).status().map(|s| s.success()).unwrap_or(false);
        if ok { Ok(()) } else { Err(std::io::Error::new(std::io::ErrorKind::Other, "ditto")) }
    };
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
    let target = updater::install_target(&app_root, updater::dir_writable(std::path::Path::new("/Applications")), home.as_deref());
    let r = updater::swap_bundle(&new_app, &target, &place);
    // 今の場所に書けない（読み取り専用・権限）なら「アプリケーション」へ置いて、そちらを開く
    let target = match r {
        Ok(()) => target,
        Err(e) if (e.code == "readonly" || e.code == "permission") && !target.starts_with("/Applications") => {
            let alt = std::path::Path::new("/Applications").join(updater::APP_NAME);
            let alt = if updater::dir_writable(std::path::Path::new("/Applications")) { alt }
                else { home.ok_or(e.clone())?.join("Applications").join(updater::APP_NAME) };
            updater::swap_bundle(&new_app, &alt, &place)?;
            alt
        }
        Err(e) => { let _ = std::fs::remove_dir_all(&work); return Err(e); }
    };
    let _ = Command::new("/usr/bin/xattr").args(["-dr", "com.apple.quarantine"]).arg(&target).status();
    let _ = std::fs::remove_dir_all(&work);
    Ok(target)
}

/// 検証済みの新版で .app を入れ替え、終了を待って新版を開き直す（macOS）。
/// 取得済みファイル（download_update_file）を使う場合は sha256 必須。旧方式の zipBase64 も受け付ける。
#[tauri::command]
async fn apply_app_update(app: tauri::AppHandle, window: WebviewWindow, state: State<'_, UpdateDl>,
                          version: String, sha256: Option<String>, zip_base64: Option<String>) -> Result<(), String> {
    main_only(&window)?;
    if !updater::version_ok(&version) { return Err(updater::UpdErr::new("version", "不正なバージョンです").wire()); }
    if let Some(s) = &sha256 { if !updater::sha_ok(s) { return Err(updater::UpdErr::new("sha256", "不正なハッシュです").wire()); } }
    #[cfg(target_os = "macos")]
    {
        let zip = match zip_base64.filter(|s| !s.is_empty()) {
            Some(b) => Some(updater::base64_decode(&b).ok_or(updater::UpdErr::new("bad-zip", "更新データが壊れています").wire())?),
            None => None,
        };
        let file = if zip.is_none() {
            if sha256.is_none() { return Err(updater::UpdErr::new("sha256", "ハッシュの指定がありません").wire()); }
            state.0.lock().unwrap().take()
        } else { None };
        let target = tauri::async_runtime::spawn_blocking(move || apply_mac(zip, file, sha256)).await
            .map_err(|_| updater::UpdErr::new("swap", "入れ替え処理が中断しました").wire())?.map_err(|e| e.wire())?;
        // 待機役: この MagnetHub の終了を待ってから新版を開く（実行中に open しても旧プロセスが前に出るだけのため）
        let pid = std::process::id().to_string();
        Command::new("/bin/sh").args(["-c", updater::RELAUNCH_SH, "magnethub-relaunch", &pid]).arg(&target)
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
            .spawn().map_err(|_| updater::UpdErr::new("relaunch", "新しい版は入りましたが自動で開けませんでした。MagnetHub を開き直してください").wire())?;
        let app2 = app.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(300)); app2.exit(0); });
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, state, zip_base64, sha256);
        Err(updater::UpdErr::new("unsupported", "このOSではアプリ単体更新に未対応です").wire())
    }
}
