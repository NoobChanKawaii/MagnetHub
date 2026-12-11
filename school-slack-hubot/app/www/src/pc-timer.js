// PC常駐タイマー骨組み（Tauri/Electron等の常駐層から使う）。
// 最小60秒間隔、重複実行防止はScheduler側、失敗しても継続。
// 個人情報は端末内のみ。通知は件数のみ（notify.js）。
import { Scheduler } from './scheduler.js';
import { buildNotification } from './notify.js';

export class PcResidentTimer {
  /**
   * @param task async () => ({notifications?: Array}) 収集→判定1回分
   * @param notify (payload) => void OS通知表示（注入式）
   * @param setIntervalFn/clearIntervalFn テスト注入用
   */
  constructor({ task, notify = () => {}, intervalMs = 15 * 60e3,
                setIntervalFn = setInterval, clearIntervalFn = clearInterval, now } = {}) {
    if (typeof task !== 'function') throw new TypeError('task required');
    this.notify = notify;
    this.setIntervalFn = setIntervalFn;
    this.clearIntervalFn = clearIntervalFn;
    this.timer = null;
    this.scheduler = new Scheduler({
      platform: 'pc', intervalMs, now,
      task: async (reason) => {
        const result = await task(reason);
        const payload = buildNotification(result?.notifications ?? []);
        if (payload) this.notify(payload);
        return result;
      },
    });
  }
  get intervalMs() { return this.scheduler.intervalMs; }
  get running() { return this.timer !== null; }
  /** 起動時に即時1回＋以後定期。既に開始済みなら何もしない。 */
  async start() {
    if (this.timer !== null) return { skipped: 'already-started' };
    this.timer = this.setIntervalFn(() => { void this.scheduler.tickIfDue(); }, this.intervalMs);
    this.timer?.unref?.(); // 常駐層の終了を妨げない
    return this.scheduler.onAppOpen();
  }
  stop() {
    if (this.timer !== null) this.clearIntervalFn(this.timer);
    this.timer = null;
  }
}
