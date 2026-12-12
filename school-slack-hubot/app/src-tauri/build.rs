// 自前コマンドの権限（Tauri 2 ACL）を定義する。各 allow-<command> を capabilities/*.json で窓ごとに許可:
//   main（同梱画面）: 鍵・外部オープン・ログイン窓・収集起動 / mh-collect-*（公式サイト）: collect_result・collect_progress のみ
// アプリマニフェストがあると、どの capability にも許可されていない呼び出しは Tauri が拒否する（ログイン窓は IPC なし）。
fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "vault_kind", "vault_load", "vault_save", "vault_destroy", "open_external",
            "open_login_window", "login_probe", "collect_source", "collect_result", "collect_progress", "apply_app_update", "download_update_zip", "download_update_file", "open_update_settings",
        ]),
    ))
    .expect("tauri-build に失敗しました");
}
