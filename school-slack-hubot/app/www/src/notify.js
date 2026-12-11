// 通知表示用ペイロード。個人情報露出防止のため件名・本文・差出人は含めず件数のみ。
export function buildNotification(notifications = []) {
  const count = notifications.length;
  if (!count) return null;
  return { title: 'MagnetHub', body: `重要な連絡が${count}件あります`, count };
}
