/**
 * Runs a task again and again with a pause in between. A pass that fails is reported
 * and the loop goes on. stop() waits for the pass that is in flight, so nothing is
 * still writing when the database closes.
 */
export class Loop {
  private timer: NodeJS.Timeout | null = null;
  private current: Promise<void> = Promise.resolve();
  private stopped = true;

  private readonly task: () => Promise<unknown>;
  private readonly onError: (error: unknown) => void;

  constructor(task: () => Promise<unknown>, onError: (error: unknown) => void) {
    this.task = task;
    this.onError = onError;
  }

  start(intervalMs: number): void {
    if (!this.stopped) return;
    this.stopped = false;
    const tick = () => {
      this.timer = null;
      this.current = this.task()
        .then(() => undefined, this.onError)
        .then(() => {
          if (!this.stopped) this.timer = setTimeout(tick, intervalMs);
        });
    };
    tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.current;
  }
}
