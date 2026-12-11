# MagnetHub 安全性の確認方法（公開用）

最終更新: 2026-12-11 / バージョン: v24

非公式アプリ向けの公的な安全性認定試験はありません。代わりに、使う人が自分で確かめられる材料を公開します。

## 1. ハッシュ公開
配布zipと同梱の `SHA256SUMS.txt` で、ファイルが改ざんされていないか確認できます。
- Mac: `shasum -a 256 MagnetHub-PC.zip` の結果を公開値と比べる
- Windows: `certutil -hashfile MagnetHub-PC.zip SHA256`
- zip内の主要ファイルは `SHA256SUMS.txt` と照合できます（生成: `node app/tools/make-hashes.mjs`）

## 2. 署名
- 自動更新はEd25519署名＋SHA-256検証付きです。ただし署名鍵・更新先URLは未設定のため、現在は安全側で自動更新無効です。
- Macアプリ（.app）のApple Developer署名・公証は未実施です。初回は右クリック→「開く」が必要です。
- Windowsインストーラのコード署名も未実施です。
署名を実施したら、証明書の発行者名と検証手順をここに追記してください。

## 3. ウイルススキャン結果
現時点では第三者スキャン結果は未公開（未実施）です。配布前に以下を実施し、結果URLと日時をここに記録してください。
- VirusTotal等へ配布zip（個人情報を含まないもの）を提出し、結果ページURLを公開する
- Mac: `spctl --assess --type execute MagnetHub.app` / Windows: Microsoft Defenderでスキャン
- 結果欄: 日時［未実施］/ 対象ハッシュ［ ］/ 結果URL［ ］/ 判定［ ］

## 4. プライバシー
`PRIVACY.md` を参照。個人情報は端末保管のみ、外部送信なし、読み取り専用です。
