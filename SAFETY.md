# MagnetHub 安全性の確認方法（公開用）

最終更新: 2026-12-20 / バージョン: 正式版 v5（更新判定用の内部番号 45）

非公式アプリ向けの公的な安全性認定試験はありません。代わりに、使う人が自分で確かめられる材料を公開します。

## 1. ハッシュ公開
配布zipと同梱の `SHA256SUMS.txt` で、ファイルが改ざんされていないか確認できます。
- Mac: `shasum -a 256 MagnetHub-PC.zip` の結果を公開値と比べる
- Windows: `certutil -hashfile MagnetHub-PC.zip SHA256`
- zip内の主要ファイルは `SHA256SUMS.txt` と照合できます（生成: `node app/tools/make-hashes.mjs`）

## 2. 署名
- 自動更新はEd25519署名＋SHA-256検証付きで、正式版として配信中です。署名とハッシュが一致した場合のみ入れ替えます。
- Macアプリ（.app）のApple Developer署名・公証は未実施です。初回は右クリック→「開く」が必要です。
- Windowsインストーラのコード署名も未実施です。
Apple公証・Windowsコード署名を実施したら、証明書の発行者名と検証手順をここに追記してください。

## 3. ウイルススキャン結果
2026-12-20にClaude Security（ベータ）でコードの脆弱性スキャンを実施し、検出された中程度2件（Gmail収集の異常Dateヘッダ対策、ローカルAPIのトークン認証追加）は修正済みです。ウイルススキャン（spctl/Defender）結果は未公開です。配布前に以下を実施し、結果URLと日時をここに記録してください。
- VirusTotal等へ配布zip（個人情報を含まないもの）を提出し、結果ページURLを公開する
- Mac: `spctl --assess --type execute MagnetHub.app` / Windows: Microsoft Defenderでスキャン
- 結果欄: 日時［未実施］/ 対象ハッシュ［ ］/ 結果URL［ ］/ 判定［ ］

## 4. プライバシー
`PRIVACY.md` を参照。個人情報は端末保管のみ、読み取り専用です。コンシェルジュも含め処理はすべて端末内のみで、指示文も連絡も外部へ送りません（外部AI接続はありません）。
