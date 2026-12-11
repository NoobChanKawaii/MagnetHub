// 定期チェック骨組み: 最小間隔、重複実行防止、失敗しても継続。
// 実機: Android=WorkManager(最小約15分) / PC=常駐タイマー / iOS=BGAppRefreshTask+起動時即時。
export const MIN_INTERVAL_MS = { android: 15 * 60e3, pc: 60e3, ios: 15 * 60e3 };

export class Scheduler {
  constructor({ platform = 'pc', intervalMs = 15 * 60e3, task, now = () => Date.now() }) {
    if (typeof task !== 'function') throw new TypeError('task required');
    this.min = MIN_INTERVAL_MS[platform] ?? MIN_INTERVAL_MS.pc;
    // NaN/Infinity/文字列を渡されると Math.max が NaN を返し、due() が永久に false（以後一度も動かない）
    // かつ setInterval(NaN) が約1ms周期で空回りする。数値でなければ既定15分に倒す。
    const n = Number(intervalMs);
    this.intervalMs = Math.max(Number.isFinite(n) ? n : 15 * 60e3, this.min);
    this.task = task; this.now = now;
    this.running = false; this.lastRunAt = null; this.lastResult = null;
  }
  async runOnce(reason = 'timer') {
    if (this.running) return { skipped: 'already-running' };
    this.running = true;
    try {
      const r = await this.task(reason); // 収集→名寄せ→判定→通知（読み取り専用）
      this.lastResult = { ok: true, at: this.now() };
      return { ok: true, result: r };
    } catch (e) {
      // 例外メッセージには収集した件名・本文やURLが混ざり得るため保持しない。種類名だけ残す。
      this.lastResult = { ok: false, at: this.now(), error: String(e?.name || 'Error').slice(0, 40) };
      return { ok: false };
    } finally { this.running = false; this.lastRunAt = this.now(); }
  }
  // 端末の時計が過去へ戻った場合（手動変更・NTP補正）も止まらないよう、負の経過時間は「経過済み」とみなす。
  due() {
    if (this.lastRunAt === null) return true;
    const elapsed = this.now() - this.lastRunAt;
    return elapsed < 0 || elapsed >= this.intervalMs;
  }
  async tickIfDue() { return this.due() ? this.runOnce('timer') : { skipped: 'not-due' }; }
  async onAppOpen() { return this.runOnce('app-open'); } // iOS等の即時チェック
}
