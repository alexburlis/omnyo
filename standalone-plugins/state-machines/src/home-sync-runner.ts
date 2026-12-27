export const syncEveryMs = 60_000;

interface HomeTimers {
  interval: ReturnType<typeof setInterval>;
  debounce: ReturnType<typeof setTimeout> | null;
}

export class HomeSyncRunner {
  private timers: HomeTimers | null = null;

  constructor(private readonly sync: () => void) {}

  get running(): boolean {
    return this.timers !== null;
  }

  async run(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;

    const timers: HomeTimers = { interval: setInterval(this.sync, syncEveryMs), debounce: null };
    this.timers = timers;

    try {
      this.sync();

      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    } finally {
      clearInterval(timers.interval);

      if (timers.debounce !== null) clearTimeout(timers.debounce);

      if (this.timers === timers) this.timers = null;
    }
  }

  schedule(): void {
    const timers = this.timers;

    if (!timers || timers.debounce !== null) return;

    timers.debounce = setTimeout(() => {
      timers.debounce = null;

      if (this.timers === timers) this.sync();
    }, 250);
  }
}
