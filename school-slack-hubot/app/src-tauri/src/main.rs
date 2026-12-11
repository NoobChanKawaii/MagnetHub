// MagnetHub PC版（Tauri 2）ホスト層。非公式アプリ、読み取り専用。
// 個人情報は端末保管が絶対: ここが扱うのはデータ鍵の OS 安全領域への出し入れのみ。
//   macOS: Keychain（security コマンド） / Windows: DPAPI（暗号文ファイルのみ保管）
// 鍵・個人情報をログ・ファイル（DPAPI暗号文を除く）・外部に出さない。失敗時はエラー（平文フォールバックなし）。
// 実機未確認（VMに Rust/WebKitGTK なし）。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::Write;
use std::collections::HashMap;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::oneshot;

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
        2 => host == "nlobby.nnn.ed.jp" && !is_login_page(u),
        _ => false,
    }
}

/// target=google なら Google → Slack → N Lobby の順に公式ログインを案内し、各完了を main へ通知する。
#[tauri::command]
async fn open_login_window(app: tauri::AppHandle, window: WebviewWindow, target: String) -> Result<(), String> {
    main_only(&window)?;
    let start = LOGIN_NAMES.iter().position(|n| *n == target).ok_or("対応していないログイン先です")?;
    if let Some(w) = app.get_webview_window("mh-login") {
        let _ = w.navigate(LOGIN_URLS[start].parse().unwrap());
        let _ = w.set_focus();
        return Ok(());
    }
    let chain = start == 0;
    let step = Arc::new(AtomicUsize::new(start));
    let (app2, step2) = (app.clone(), step.clone());
    let w = WebviewWindowBuilder::new(&app, "mh-login", WebviewUrl::External(LOGIN_URLS[start].parse().unwrap()))
        .title("MagnetHub ログイン（公式サイト）")
        .inner_size(520.0, 760.0)
        .user_agent(BROWSER_UA)
        .on_navigation(move |u| {
            let s = step2.load(Ordering::SeqCst);
            if s < 3 && login_step_done(s, u) {
                step2.store(s + 1, Ordering::SeqCst);
                let _ = app2.emit_to("main", "mh-login-step", serde_json::json!({ "target": LOGIN_NAMES[s], "done": true }));
                let app3 = app2.clone();
                let next = s + 1;
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(1200)).await;
                    if let Some(w) = app3.get_webview_window("mh-login") {
                        if chain && next < 3 { let _ = w.navigate(LOGIN_URLS[next].parse().unwrap()); }
                        else { let _ = w.close(); }
                    }
                });
            }
            true
        })
        .build()
        .map_err(|_| "ログイン画面を開けませんでした".to_string())?;
    let app4 = app.clone();
    w.on_window_event(move |e| {
        if let tauri::WindowEvent::Destroyed = e {
            let done = step.load(Ordering::SeqCst);
            let _ = app4.emit_to("main", "mh-login-closed", serde_json::json!({ "next": LOGIN_NAMES.get(done).copied() }));
        }
    });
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
        "nlobby" => Some("https://nlobby.nnn.ed.jp/"),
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
                    if t.elapsed() >= Duration::from_secs(COLLECT_ODD_GRACE_SECS) {
                        break if kind == "login" { serde_json::json!({ "loginRequired": true }) } else { serde_json::json!({ "error": "host" }) };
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
        .invoke_handler(tauri::generate_handler![
            vault_kind, vault_load, vault_save, vault_destroy, open_external,
            open_login_window, collect_source, collect_result, collect_progress,
            apply_app_update, download_update_zip
        ])
        .run(tauri::generate_context!())
        .expect("MagnetHub 起動失敗");
}

// ---------- アプリ単体自動更新（macOS）: 署名・ハッシュ検証済み zip を受け取り .app を入れ替えて再起動 ----------
// 検証（Ed25519 署名＋SHA-256）は画面側（src/app-updater.js）が済ませたものだけがここに来る。
// コマンド実行・再ダウンロードは不要。失敗時は現行版をそのまま残す（入れ替え前なら無傷、途中なら戻す）。
fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let mut table = [255u8; 256];
    for (i, c) in b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".iter().enumerate() {
        table[*c as usize] = i as u8;
    }
    let bytes: Vec<u8> = s.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if bytes.len() % 4 != 0 { return None; }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for chunk in bytes.chunks(4) {
        let mut vals = [0u8; 4];
        let mut pad = 0;
        for (i, b) in chunk.iter().enumerate() {
            if *b == b'=' { pad += 1; } else {
                if pad > 0 || table[*b as usize] == 255 { return None; }
                vals[i] = table[*b as usize];
            }
        }
        if pad > 2 { return None; }
        let n = ((vals[0] as u32) << 18) | ((vals[1] as u32) << 12) | ((vals[2] as u32) << 6) | vals[3] as u32;
        out.push((n >> 16) as u8);
        if pad < 2 { out.push((n >> 8) as u8); }
        if pad < 1 { out.push(n as u8); }
    }
    Some(out)
}

#[tauri::command]
fn apply_app_update(app: tauri::AppHandle, window: WebviewWindow, zip_base64: String, version: String) -> Result<(), String> {
    main_only(&window)?;
    if version.is_empty() || !version.chars().all(|c| c.is_ascii_digit() || c == '.') {
        return Err("不正なバージョンです".into());
    }
    #[cfg(target_os = "macos")]
    {
        use std::path::PathBuf;
        let zip = base64_decode(&zip_base64).ok_or("更新データが壊れています")?;
        if zip.len() < 4 || &zip[..2] != b"PK" { return Err("更新データが壊れています".into()); }
        let exe = std::env::current_exe().map_err(|_| "アプリの場所が分かりません".to_string())?;
        // .../MagnetHub.app/Contents/MacOS/magnethub → .../MagnetHub.app
        let app_root: PathBuf = exe.ancestors().nth(3).map(|p| p.to_path_buf())
            .filter(|p| p.extension().map(|e| e == "app").unwrap_or(false))
            .ok_or("アプリ形式で起動していないため自動更新できません")?;
        let tmp = std::env::temp_dir().join(format!("magnethub-update-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).map_err(|_| "一時フォルダを作れません".to_string())?;
        let zip_path = tmp.join("update.zip");
        std::fs::write(&zip_path, &zip).map_err(|_| "更新データを置けません".to_string())?;
        let status = Command::new("/usr/bin/ditto")
            .args(["-x", "-k"]).arg(&zip_path).arg(&tmp)
            .status().map_err(|_| "展開できません".to_string())?;
        if !status.success() { return Err("展開に失敗しました".into()); }
        let new_app = tmp.join("MagnetHub.app");
        if !new_app.join("Contents/MacOS/magnethub").is_file() {
            return Err("更新データにアプリが含まれていません".into());
        }
        // 入れ替え: 現行を退避 → 新版を置く（失敗したら戻す）→ 新版を開いて終了
        let backup = app_root.with_extension("app.old");
        let _ = std::fs::remove_dir_all(&backup);
        std::fs::rename(&app_root, &backup).map_err(|_| "アプリを入れ替えられません（権限）".to_string())?;
        let placed = Command::new("/usr/bin/ditto").arg(&new_app).arg(&app_root)
            .status().map(|s| s.success()).unwrap_or(false);
        if !placed || !app_root.join("Contents/MacOS/magnethub").is_file() {
            let _ = std::fs::remove_dir_all(&app_root);
            let _ = std::fs::rename(&backup, &app_root);
            return Err("入れ替えに失敗したため現行版に戻しました".into());
        }
        let _ = Command::new("/usr/bin/xattr").args(["-dr", "com.apple.quarantine"]).arg(&app_root).status();
        let _ = std::fs::remove_dir_all(&backup);
        let _ = std::fs::remove_dir_all(&tmp);
        Command::new("/usr/bin/open").arg(&app_root).spawn()
            .map_err(|_| "新しいアプリを開けませんでした".to_string())?;
        std::thread::sleep(Duration::from_millis(400));
        app.exit(0);
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, zip_base64);
        Err("このOSではアプリ単体更新に未対応です".into())
    }
}

// ---------- 更新 zip の取得（ホスト側） ----------
// WebView の fetch は GitHub Releases ダウンロードに CORS ヘッダが無く失敗するため、
// curl で取得して base64 で画面へ返す。取得先は配布リポジトリのみ。検証は画面側。
fn base64_encode(data: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let n = ((chunk[0] as u32) << 16)
            | ((*chunk.get(1).unwrap_or(&0) as u32) << 8)
            | (*chunk.get(2).unwrap_or(&0) as u32);
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

#[tauri::command]
fn download_update_zip(window: WebviewWindow, url: String) -> Result<String, String> {
    main_only(&window)?;
    const PREFIXES: [&str; 2] = [
        "https://github.com/NoobChanKawaii/MagnetHub/",
        "https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/",
    ];
    if !PREFIXES.iter().any(|p| url.starts_with(p)) {
        return Err("許可されていない取得先です".into());
    }
    let tmp = std::env::temp_dir().join(format!("magnethub-dl-{}.zip", std::process::id()));
    #[cfg(target_os = "windows")]
    let curl = "curl.exe";
    #[cfg(not(target_os = "windows"))]
    let curl = "/usr/bin/curl";
    let status = Command::new(curl)
        .args(["-fsSL", "--max-time", "180", "--max-filesize", "104857600", "-o"])
        .arg(&tmp).arg(&url)
        .status().map_err(|_| "更新データを取得できません".to_string())?;
    if !status.success() {
        let _ = std::fs::remove_file(&tmp);
        return Err("更新データの取得に失敗しました".into());
    }
    let data = std::fs::read(&tmp).map_err(|_| "更新データを読めません".to_string())?;
    let _ = std::fs::remove_file(&tmp);
    if data.len() < 4 || &data[..2] != b"PK" { return Err("更新データが壊れています".into()); }
    Ok(base64_encode(&data))
}
