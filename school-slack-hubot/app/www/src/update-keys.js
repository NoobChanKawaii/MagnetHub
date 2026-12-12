// 遠隔アップデートの署名を検証する Ed25519 公開鍵（hex 64文字）。
// 配布元が鍵を作ったらここに入れて配る。空の間は更新を一切適用しない安全状態。
// 秘密鍵はここにも端末にも置かない（配布元が別途保管。RELEASE.md 参照）。
export const UPDATE_PUBLIC_KEYS = ['c4f5852235a86ac7e26e8ff503d1b3c334dcf88b5c5132b4cdbfa6cf271fa789'];

// アプリ同梱時点のコンポーネント版。適用済み版（暗号化ストア）と比べて新しい方を使う。
export const BUNDLED_VERSIONS = { presets: '0', rules: '0' };

export const DEFAULT_MANIFEST_URL = 'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/manifest.json';
// ベータ版（試行用）チャンネル。端末内設定 mh_update_channel=beta の端末だけが見る（既定は安定版）。
export const BETA_MANIFEST_URL = 'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/beta/manifest.json';

// この配布物の版（version.txt と揃える）。アプリ内更新通知の比較に使う
export const APP_VERSION = '39';
