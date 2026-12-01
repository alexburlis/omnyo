import { assertNever } from "../assert-never.js";

export type DispatcherState =
  | { kind: "idle" }
  | { kind: "ticking"; wakePending: boolean; stopping: boolean }
  | { kind: "sleeping"; timer: ReturnType<typeof setTimeout>; wake: () => void };

export class DispatcherLoop {
  private state: DispatcherState = { kind: "idle" };

  get current(): DispatcherState {
    return this.state;
  }

  wake(): void {
    switch (this.state.kind) {
      case "idle":
        return;
      case "ticking":
        this.state = { ...this.state, wakePending: true };

        return;
      case "sleeping": {
        const { timer, wake } = this.state;
        clearTimeout(timer);
        this.state = { kind: "idle" };
        wake();

        return;
      }

      default:
        return assertNever(this.state);
    }
  }

  async tick(runTick: () => Promise<void>): Promise<void> {
    await this.executeTick(runTick, false);
  }

  async run(signal: AbortSignal, runTick: () => Promise<void>, sleepMs = 1_000): Promise<void> {
    if (signal.aborted) return;

    const onAbort = () => {
      switch (this.state.kind) {
        case "idle":
          return;
        case "ticking":
          this.state = { ...this.state, stopping: true };

          return;
        case "sleeping": {
          const { timer, wake } = this.state;
          clearTimeout(timer);
          this.state = { kind: "idle" };
          wake();

          return;
        }

        default:
          return assertNever(this.state);
      }
    };

    signal.addEventListener("abort", onAbort, { once: true });

    try {
      while (!signal.aborted) {
        const outcome = await this.executeTick(runTick, signal.aborted);

        if (signal.aborted || outcome.stopping) break;

        if (outcome.wakePending) continue;

        await new Promise<void>((resolve) => {
          if (signal.aborted) {
            resolve();

            return;
          }

          const timer = setTimeout(() => {
            if (this.state.kind === "sleeping") {
              this.state = { kind: "idle" };
              resolve();
            }
          }, sleepMs);

          this.state = { kind: "sleeping", timer, wake: resolve };
        });
      }
    } finally {
      signal.removeEventListener("abort", onAbort);

      if (this.state.kind === "sleeping") {
        clearTimeout(this.state.timer);
        const { wake } = this.state;
        this.state = { kind: "idle" };
        wake();
      }
    }
  }

  private async executeTick(
    runTick: () => Promise<void>,
    stopping: boolean,
  ): Promise<{ wakePending: boolean; stopping: boolean }> {
    if (this.state.kind === "ticking") {
      this.state = { ...this.state, wakePending: true };

      return { wakePending: true, stopping: this.state.stopping };
    }

    if (this.state.kind === "sleeping") {
      const { timer, wake } = this.state;
      clearTimeout(timer);
      this.state = { kind: "idle" };
      wake();
    }

    this.state = { kind: "ticking", wakePending: false, stopping };

    let wakePending = false;
    let wasStopping = stopping;

    try {
      await runTick();
    } finally {
      if (this.state.kind === "ticking") {
        wakePending = this.state.wakePending;
        wasStopping = this.state.stopping;
      }

      this.state = { kind: "idle" };
    }

    return { wakePending, stopping: wasStopping };
  }
}
