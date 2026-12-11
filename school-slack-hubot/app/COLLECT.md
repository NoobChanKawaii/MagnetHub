# 実収集の結線と Gmail 代替設計

## 結線（実装済み・骨組み）
- JS: `src/run-check.js` が有効ソース（暗号化ストア `collect_config.enabled`）だけ収集器を作り、
  `pipeline.runCollection`（収集→名寄せ→判定→AES-256-GCM保存→通知候補）を1回回す。
  定期と手動の重なりは1本化。未設定なら項目・通知を作らず `not-configured`。
- Android: `CollectPlugin.java`（Capacitor `MagnetCollect`）がログイン済み WebView の
  表示 DOM を読み取り専用で抽出。Cookie は端末 WebView 領域のみ、JS へ渡さない。
  ログイン画面へ遷移したら `loginRequired`。既読化は許容、送信系操作なし。
- 定期実行: WorkManager（約15分）は要チェックフラグを残すだけ。WebView は
  バックグラウンド Worker で安定動作しないため、実収集は次回起動時に
  `runCheck('periodic')` が実行する。**約15分間隔の無人収集は未保証**（実機未確認）。

## Gmail: IMAP が使えない場合の代替
学校 Workspace は管理者設定で IMAP／アプリパスワードが無効なことがある。
優先順位:
1. **WebView 収集（本命・実装骨組みあり）**: Slack/N Lobby と同じログイン済み
   WebView で Gmail 一覧 DOM を読む。追加認証情報なし、端末内完結。
   弱点: DOM 変更に弱い、本文取得は一覧表示範囲まで。
2. IMAP（PC版 `collectors/gmail_collect.py` 実装済み）: 有効な環境のみ。
   アプリパスワードは環境変数のみ、EXAMINE+BODY.PEEK 読み取り専用。
3. Gmail API OAuth（`gmail.readonly`）: 制限付きスコープのため Google の
   審査・検証が要り、非公式配布では現実的でない。採用しない。

## 未確認（正直に）
- 実機でのログイン維持期間、Slack/Gmail/N Lobby 実 DOM 抽出セレクタ。
- Android Java のコンパイル（SDK 不在）と WorkManager 実機動作。
- collect_config を切り替える設定 UI（現状はストア直接設定のみ）。
