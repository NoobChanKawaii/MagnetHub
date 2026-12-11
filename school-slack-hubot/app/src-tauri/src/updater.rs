// アプリ単体自動更新のホスト側（std のみ。Tauri に依存しないので Linux でも rustc --test で検証できる）。
// 検証は二重: 画面側が Ed25519 署名済みマニフェストの sha256 を確認し、ここでも取得済みファイルの
// SHA-256 を計算して一致したものだけを入れ替える。個人情報は扱わない（配布物の取得と .app の入替のみ）。
//
// v32 で直した旧版（v29〜v31）の入替の欠陥:
//  1. 起動中の自分と同じ場所を `open` しても LaunchServices は既に動いている旧プロセスを前に出すだけで、
//     直後に exit(0) するとアプリが閉じたまま再起動しない → 終了を待ってから開く待機役を使う。
//  2. ダウンロードから直接開いた .app（App Translocation の読み取り専用コピー）や .dmg 上の .app は
//     入れ替えられず、理由も出ずに「更新しています…」のまま → 「アプリケーション」へ入れて開き直す。
//  3. 失敗理由が画面に届かない → 「コード|日本語の理由」の固定文で返す（個人情報なし）。
//  4. 同期コマンドで本体スレッドを止めていた → 呼び出し側（main.rs）で spawn_blocking。
#![allow(dead_code)]

use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

pub const APP_NAME: &str = "MagnetHub.app";
pub const EXE_REL: &str = "Contents/MacOS/magnethub";
pub const BACKUP_NAME: &str = ".MagnetHub.app.old";
pub const LEGACY_BACKUP_NAME: &str = "MagnetHub.app.old"; // v29〜v31 が残し得る退避
pub const URL_PREFIXES: [&str; 2] = [
    "https://github.com/NoobChanKawaii/MagnetHub/",
    "https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/",
];
pub const MAX_ZIP_BYTES: u64 = 100 * 1024 * 1024;

/// 失敗理由（画面へは "code|message" の固定文で渡す）
#[derive(Debug, Clone, PartialEq)]
pub struct UpdErr { pub code: &'static str, pub msg: &'static str }
impl UpdErr {
    pub const fn new(code: &'static str, msg: &'static str) -> Self { UpdErr { code, msg } }
    pub fn wire(&self) -> String { format!("{}|{}", self.code, self.msg) }
}
pub type R<T> = Result<T, UpdErr>;

pub fn url_allowed(url: &str) -> bool {
    !url.contains("..") && !url.contains('@') && URL_PREFIXES.iter().any(|p| url.starts_with(p))
}
pub fn version_ok(v: &str) -> bool {
    !v.is_empty() && v.len() <= 20 && v.chars().all(|c| c.is_ascii_digit() || c == '.')
        && !v.starts_with('.') && !v.ends_with('.') && !v.contains("..")
}
pub fn sha_ok(s: &str) -> bool { s.len() == 64 && s.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')) }

// ---------- SHA-256（外部コマンドに頼らない） ----------
const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
pub struct Sha256 { h: [u32; 8], buf: Vec<u8>, len: u64 }
impl Sha256 {
    pub fn new() -> Self {
        Sha256 { h: [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], buf: Vec::with_capacity(64), len: 0 }
    }
    fn block(&mut self, b: &[u8]) {
        let mut w = [0u32; 64];
        for i in 0..16 { w[i] = u32::from_be_bytes([b[i * 4], b[i * 4 + 1], b[i * 4 + 2], b[i * 4 + 3]]); }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let mut v = self.h;
        for i in 0..64 {
            let s1 = v[4].rotate_right(6) ^ v[4].rotate_right(11) ^ v[4].rotate_right(25);
            let ch = (v[4] & v[5]) ^ (!v[4] & v[6]);
            let t1 = v[7].wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = v[0].rotate_right(2) ^ v[0].rotate_right(13) ^ v[0].rotate_right(22);
            let maj = (v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]);
            let t2 = s0.wrapping_add(maj);
            v = [t1.wrapping_add(t2), v[0], v[1], v[2], v[3].wrapping_add(t1), v[4], v[5], v[6]];
        }
        for i in 0..8 { self.h[i] = self.h[i].wrapping_add(v[i]); }
    }
    pub fn update(&mut self, mut d: &[u8]) {
        self.len += d.len() as u64;
        if !self.buf.is_empty() {
            let take = (64 - self.buf.len()).min(d.len());
            self.buf.extend_from_slice(&d[..take]);
            d = &d[take..];
            if self.buf.len() == 64 { let b = std::mem::take(&mut self.buf); self.block(&b); }
        }
        while d.len() >= 64 { let (b, rest) = d.split_at(64); self.block(b); d = rest; }
        self.buf.extend_from_slice(d);
    }
    pub fn hex(mut self) -> String {
        let bits = self.len.wrapping_mul(8);
        let mut pad = vec![0x80u8];
        while (self.buf.len() + pad.len()) % 64 != 56 { pad.push(0); }
        pad.extend_from_slice(&bits.to_be_bytes());
        let len = self.len;
        self.update(&pad);
        self.len = len;
        self.h.iter().map(|x| format!("{:08x}", x)).collect()
    }
}
pub fn sha256_hex(data: &[u8]) -> String { let mut s = Sha256::new(); s.update(data); s.hex() }
pub fn sha256_file(p: &Path) -> io::Result<String> {
    let mut f = fs::File::open(p)?;
    let mut s = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    loop { let n = f.read(&mut buf)?; if n == 0 { break; } s.update(&buf[..n]); }
    Ok(s.hex())
}

// ---------- base64 ----------
const B64: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
pub fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let n = ((chunk[0] as u32) << 16) | ((*chunk.get(1).unwrap_or(&0) as u32) << 8) | (*chunk.get(2).unwrap_or(&0) as u32);
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64[n as usize & 63] as char } else { '=' });
    }
    out
}
pub fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let mut table = [255u8; 256];
    for (i, c) in B64.iter().enumerate() { table[*c as usize] = i as u8; }
    let bytes: Vec<u8> = s.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if bytes.len() % 4 != 0 { return None; }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    let last = bytes.len() / 4;
    for (ci, chunk) in bytes.chunks(4).enumerate() {
        let mut vals = [0u8; 4];
        let mut pad = 0;
        for (i, b) in chunk.iter().enumerate() {
            if *b == b'=' { pad += 1; } else {
                if pad > 0 || table[*b as usize] == 255 { return None; }
                vals[i] = table[*b as usize];
            }
        }
        if pad > 2 || (pad > 0 && ci + 1 != last) { return None; }
        let n = ((vals[0] as u32) << 18) | ((vals[1] as u32) << 12) | ((vals[2] as u32) << 6) | vals[3] as u32;
        out.push((n >> 16) as u8);
        if pad < 2 { out.push((n >> 8) as u8); }
        if pad < 1 { out.push(n as u8); }
    }
    Some(out)
}

// ---------- 場所の判定 ----------
/// .../MagnetHub.app/Contents/MacOS/magnethub → .../MagnetHub.app（拡張子 .app のときだけ）
pub fn app_root_of(exe: &Path) -> Option<PathBuf> {
    exe.ancestors().nth(3).map(|p| p.to_path_buf()).filter(|p| p.extension().map(|e| e == "app").unwrap_or(false))
}
/// Gatekeeper の App Translocation（ダウンロードから直接開いた .app の読み取り専用コピー）で動いているか
pub fn is_translocated(app_root: &Path) -> bool {
    app_root.components().any(|c| c.as_os_str() == "AppTranslocation")
}
/// 書き込めないボリューム（.dmg 等）の上か
pub fn is_on_disk_image(app_root: &Path) -> bool { app_root.starts_with("/Volumes") }

/// 入れ替え先。通常は今の場所。翻訳コピー・ディスクイメージ上なら「アプリケーション」へ置く
/// （/Applications に書けなければ ~/Applications）。
pub fn install_target(app_root: &Path, applications_writable: bool, home: Option<&Path>) -> PathBuf {
    if !is_translocated(app_root) && !is_on_disk_image(app_root) { return app_root.to_path_buf(); }
    if applications_writable || home.is_none() { return Path::new("/Applications").join(APP_NAME); }
    home.unwrap().join("Applications").join(APP_NAME)
}

pub fn dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".magnethub-write-test-{}", std::process::id()));
    match fs::create_dir(&probe) { Ok(_) => { let _ = fs::remove_dir(&probe); true } Err(_) => false }
}

/// OS エラー → 理由（固定文）。EPERM はmacOSの「アプリの管理」保護で起きる。
pub fn classify(e: &io::Error) -> UpdErr {
    match e.raw_os_error() {
        Some(1) => UpdErr::new("app-management", "macOSの「アプリの管理」でMagnetHubが許可されていないため入れ替えできません。システム設定 → プライバシーとセキュリティ → アプリの管理 で MagnetHub をオンにしてから、アプリを開き直してください"),
        Some(13) => UpdErr::new("permission", "アプリがある場所に書き込めないため入れ替えできません"),
        Some(30) => UpdErr::new("readonly", "読み取り専用の場所（ディスクイメージ等）から起動しているため入れ替えできません"),
        Some(28) => UpdErr::new("disk-full", "ディスクの空きが足りないため更新できません"),
        _ => UpdErr::new("swap", "アプリを入れ替えられませんでした"),
    }
}

/// 展開済みの新しい .app を target に置く。target に旧版があれば退避→設置→検証、失敗なら元に戻す。
/// place: 新版を target へ置く関数（同一ボリュームなら rename、だめなら複製）。
pub fn swap_bundle(new_app: &Path, target: &Path, place: &dyn Fn(&Path, &Path) -> io::Result<()>) -> R<()> {
    if !new_app.join(EXE_REL).is_file() { return Err(UpdErr::new("bad-zip", "更新データにアプリが含まれていません")); }
    let parent = target.parent().ok_or(UpdErr::new("swap", "入れ替え先がありません"))?;
    fs::create_dir_all(parent).map_err(|e| classify(&e))?;
    let backup = parent.join(BACKUP_NAME);
    let had_old = target.exists();
    if had_old {
        let _ = fs::remove_dir_all(&backup);
        fs::rename(target, &backup).map_err(|e| classify(&e))?;
    }
    let placed = place(new_app, target);
    if placed.is_err() || !target.join(EXE_REL).is_file() {
        let _ = fs::remove_dir_all(target);
        if had_old { let _ = fs::rename(&backup, target); }
        return Err(match placed { Err(e) => classify(&e), Ok(_) => UpdErr::new("swap", "入れ替えに失敗したため現行版に戻しました") });
    }
    if had_old { let _ = fs::remove_dir_all(&backup); } // 消せなくても次回起動時に掃除
    Ok(())
}

/// 起動時の掃除: 旧版の退避と一時ファイル（失敗は無視）
pub fn cleanup_leftovers(app_root: Option<&Path>, tmp: &Path) {
    if let Some(parent) = app_root.and_then(|r| r.parent()) {
        for n in [BACKUP_NAME, LEGACY_BACKUP_NAME] { let _ = fs::remove_dir_all(parent.join(n)); }
    }
    if let Ok(rd) = fs::read_dir(tmp) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with("magnethub-update-") || name.starts_with("magnethub-dl-") {
                let p = e.path();
                if p.is_dir() { let _ = fs::remove_dir_all(&p); } else { let _ = fs::remove_file(&p); }
            }
        }
    }
}

/// 終了を待ってから新版を開く待機役（/bin/sh）。引数: $1=待つPID $2=開く .app。最大30秒待つ。
pub const RELAUNCH_SH: &str = "p=\"$1\"; a=\"$2\"; i=0; while /bin/kill -0 \"$p\" 2>/dev/null && [ \"$i\" -lt 150 ]; do /bin/sleep 0.2; i=$((i+1)); done; /usr/bin/open \"$a\"";

#[cfg(test)]
mod tests {
    use super::*;
    fn tmpdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mh-upd-test-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&d); fs::create_dir_all(&d).unwrap(); d
    }
    fn make_app(dir: &Path, marker: &str) -> PathBuf {
        let app = dir.join(APP_NAME);
        fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        fs::write(app.join(EXE_REL), marker).unwrap();
        app
    }
    #[test] fn sha256_vectors() {
        assert_eq!(sha256_hex(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
        let big = vec![b'a'; 1_000_000];
        assert_eq!(sha256_hex(&big), "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
        let mut s = Sha256::new(); for c in big.chunks(777) { s.update(c); }
        assert_eq!(s.hex(), "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
    }
    #[test] fn base64_roundtrip_and_reject() {
        for n in 0..70usize { let d: Vec<u8> = (0..n).map(|i| (i * 37 % 256) as u8).collect(); assert_eq!(base64_decode(&base64_encode(&d)).unwrap(), d); }
        assert!(base64_decode("QQ==QQ==").is_none()); // 途中の詰め物
        assert!(base64_decode("Q!==").is_none());
        assert!(base64_decode("QQ=").is_none());
    }
    #[test] fn url_and_version_rules() {
        assert!(url_allowed("https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/v32/MagnetHub.app.zip"));
        assert!(url_allowed("https://github.com/NoobChanKawaii/MagnetHub/releases/download/v32/MagnetHub.app.zip"));
        assert!(!url_allowed("https://github.com/NoobChanKawaii/MagnetHub.evil/x.zip"));
        assert!(!url_allowed("https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/../../evil/x.zip"));
        assert!(!url_allowed("http://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/x.zip"));
        assert!(version_ok("32") && version_ok("32.1") && !version_ok("") && !version_ok("3;rm") && !version_ok(".3") && !version_ok("3..2"));
        assert!(sha_ok(&"a".repeat(64)) && !sha_ok(&"A".repeat(64)) && !sha_ok("abc"));
    }
    #[test] fn locations() {
        let exe = Path::new("/Applications/MagnetHub.app/Contents/MacOS/magnethub");
        assert_eq!(app_root_of(exe).unwrap(), Path::new("/Applications/MagnetHub.app"));
        assert!(app_root_of(Path::new("/usr/local/bin/magnethub")).is_none());
        let tl = Path::new("/private/var/folders/xy/T/AppTranslocation/1234-ABCD/d/MagnetHub.app");
        assert!(is_translocated(tl));
        assert!(!is_translocated(Path::new("/Applications/MagnetHub.app")));
        assert_eq!(install_target(Path::new("/Applications/MagnetHub.app"), false, None), Path::new("/Applications/MagnetHub.app"));
        assert_eq!(install_target(Path::new("/Users/u/Downloads/MagnetHub.app"), true, None), Path::new("/Users/u/Downloads/MagnetHub.app"));
        assert_eq!(install_target(tl, true, Some(Path::new("/Users/u"))), Path::new("/Applications/MagnetHub.app"));
        assert_eq!(install_target(tl, false, Some(Path::new("/Users/u"))), Path::new("/Users/u/Applications/MagnetHub.app"));
        assert_eq!(install_target(Path::new("/Volumes/MagnetHub/MagnetHub.app"), true, None), Path::new("/Applications/MagnetHub.app"));
    }
    #[test] fn classify_errors() {
        assert_eq!(classify(&io::Error::from_raw_os_error(1)).code, "app-management");
        assert_eq!(classify(&io::Error::from_raw_os_error(13)).code, "permission");
        assert_eq!(classify(&io::Error::from_raw_os_error(30)).code, "readonly");
        assert_eq!(classify(&io::Error::new(io::ErrorKind::Other, "x")).code, "swap");
        assert!(UpdErr::new("a", "b").wire() == "a|b");
    }
    #[test] fn swap_replaces_and_cleans_backup() {
        let d = tmpdir("swap");
        let inst = d.join("Applications"); fs::create_dir_all(&inst).unwrap();
        let target = make_app(&inst, "old");
        let stage = d.join("stage"); fs::create_dir_all(&stage).unwrap();
        let new_app = make_app(&stage, "new");
        swap_bundle(&new_app, &target, &|a, b| fs::rename(a, b)).unwrap();
        assert_eq!(fs::read_to_string(target.join(EXE_REL)).unwrap(), "new");
        assert!(!inst.join(BACKUP_NAME).exists());
        let _ = fs::remove_dir_all(&d);
    }
    #[test] fn swap_restores_old_on_failure() {
        let d = tmpdir("restore");
        let inst = d.join("Applications"); fs::create_dir_all(&inst).unwrap();
        let target = make_app(&inst, "old");
        let stage = d.join("stage"); fs::create_dir_all(&stage).unwrap();
        let new_app = make_app(&stage, "new");
        let r = swap_bundle(&new_app, &target, &|_, b| { fs::create_dir_all(b)?; Err(io::Error::from_raw_os_error(28)) });
        assert_eq!(r.unwrap_err().code, "disk-full");
        assert_eq!(fs::read_to_string(target.join(EXE_REL)).unwrap(), "old"); // 旧版は無傷
        let r2 = swap_bundle(&stage.join("nothing.app"), &target, &|a, b| fs::rename(a, b));
        assert_eq!(r2.unwrap_err().code, "bad-zip");
        assert_eq!(fs::read_to_string(target.join(EXE_REL)).unwrap(), "old");
        let _ = fs::remove_dir_all(&d);
    }
    #[test] fn swap_into_empty_applications() {
        let d = tmpdir("fresh");
        let target = d.join("home/Applications").join(APP_NAME);
        let stage = d.join("stage"); fs::create_dir_all(&stage).unwrap();
        let new_app = make_app(&stage, "new");
        swap_bundle(&new_app, &target, &|a, b| fs::rename(a, b)).unwrap();
        assert_eq!(fs::read_to_string(target.join(EXE_REL)).unwrap(), "new");
        let _ = fs::remove_dir_all(&d);
    }
    #[test] fn cleanup_removes_leftovers_only() {
        let d = tmpdir("clean");
        let inst = d.join("Applications"); fs::create_dir_all(&inst).unwrap();
        let cur = make_app(&inst, "cur");
        fs::create_dir_all(inst.join(BACKUP_NAME)).unwrap();
        fs::create_dir_all(inst.join(LEGACY_BACKUP_NAME)).unwrap();
        fs::create_dir_all(inst.join("Other.app")).unwrap();
        let t = d.join("tmp"); fs::create_dir_all(t.join("magnethub-update-1")).unwrap();
        fs::write(t.join("magnethub-dl-2.zip"), "x").unwrap(); fs::write(t.join("keep.txt"), "x").unwrap();
        cleanup_leftovers(Some(&cur), &t);
        assert!(cur.exists() && inst.join("Other.app").exists() && t.join("keep.txt").exists());
        assert!(!inst.join(BACKUP_NAME).exists() && !inst.join(LEGACY_BACKUP_NAME).exists());
        assert!(!t.join("magnethub-update-1").exists() && !t.join("magnethub-dl-2.zip").exists());
        let _ = fs::remove_dir_all(&d);
    }
    #[test] fn relaunch_waits_for_exit_then_opens() {
        // /usr/bin/open の代わりに記録だけする版で、待機役が「終了を待ってから開く」ことを確かめる
        let d = tmpdir("relaunch");
        let log = d.join("opened");
        let script = RELAUNCH_SH.replace("/usr/bin/open \"$a\"", &format!("echo \"$a\" > '{}'", log.display())).replace("/bin/kill", "kill").replace("/bin/sleep", "sleep");
        let mut victim = std::process::Command::new("sleep").arg("1").spawn().unwrap();
        let pid = victim.id().to_string();
        let start = std::time::Instant::now();
        let st = std::process::Command::new("/bin/sh").args(["-c", &script, "relaunch", &pid, "/Applications/MagnetHub.app"]).spawn().unwrap();
        let _ = victim.wait();
        let out = st.wait_with_output().unwrap();
        assert!(out.status.success());
        assert!(start.elapsed().as_millis() >= 900, "相手の終了前に開いてはいけない");
        assert_eq!(fs::read_to_string(&log).unwrap().trim(), "/Applications/MagnetHub.app");
        let _ = fs::remove_dir_all(&d);
    }
}
