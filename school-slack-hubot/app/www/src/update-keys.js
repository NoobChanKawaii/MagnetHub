// 遠隔アップデートの署名を検証する Ed25519 公開鍵（hex 64文字）。
// 配布元が鍵を作ったらここに入れて配る。空の間は更新を一切適用しない安全状態。
// 秘密鍵はここにも端末にも置かない（配布元が別途保管。RELEASE.md 参照）。
export const UPDATE_PUBLIC_KEYS = ['c4f5852235a86ac7e26e8ff503d1b3c334dcf88b5c5132b4cdbfa6cf271fa789'];

// アプリ同梱時点のコンポーネント版。適用済み版（暗号化ストア）と比べて新しい方を使う。
export const BUNDLED_VERSIONS = { presets: '0', rules: '0' };

export const DEFAULT_MANIFEST_URL = 'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/manifest.json';
// ベータ版（試行用）チャンネル。端末内設定 mh_update_channel=beta の端末だけが見る（既定は安定版）。
export const BETA_MANIFEST_URL = 'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/beta/manifest.json';

// この配布物の内部版（version.txt と揃える）。アプリ内更新通知の比較に使う。
// 正式版から表示版を 1 に振り直した（内部41=正式版1、以後 表示=内部-40）。
// 内部番号を1に戻すと既存アプリ（安定版v34／ベータv40）が「古い版」と判定して
// 正式版を受け取れなくなるため、更新判定の番号だけは単調増加を続ける。
export const APP_VERSION = '41';
export const DISPLAY_VERSION = '1';
/** 内部版 → 表示版（41→1、42→2…。振り直し前の版はそのまま） */
export function displayVersion(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 41 ? String(n - 40) : String(v);
}
