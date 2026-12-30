import { calculateExponentialBackoffDelay } from "@omnyo/domain";
import {
  getParcelWatcherBackend,
  type ParcelAsyncSubscription,
  type ParcelWatcherError,
  type ParcelWatcherEventBatch,
  type ParcelWatcherSubscribeOptions,
} from "./parcel-watcher-backend.js";
import { pathExists } from "./path-exists.js";
import {
  isEventsDroppedMessage,
  isRescanRequiredMessage,
} from "./watch-recovery.js";
import {
  describeSubscribeFailure,
  isMissingWatchPath,
  toWatchErrorMessage,
} from "./watch-error.js";

export type { ParcelWatcherEventBatch } from "./parcel-watcher-backend.js";

interface RootSubscriptionArgs {
  rootPath: string;
  subscribeOptions?: ParcelWatcherSubscribeOptions;
  retryDelayMs: number;
  maxRetryDelayMs: number;
  onEvents: (events: ParcelWatcherEventBatch) => void;
  onReady?: () => void;
  onDroppedEvents: () => void;
  onWatchError: (message: string) => void;
}

type SubscriptionState =
  | { kind: "idle" }
  | { kind: "retrying"; timer: ReturnType<typeof setTimeout> }
  | { kind: "subscribed"; subscription: ParcelAsyncSubscription }
  | { kind: "disposed" };

export class RootSubscription {
  private state: SubscriptionState = { kind: "idle" };
  private retryAttempt = 0;
  private warned = false;
  private recoveryPending = false;
  private readonly pendingStarts = new Map<Promise<void>, AbortController>();
  private readonly pendingStops = new Set<Promise<void>>();

  constructor(private readonly args: RootSubscriptionArgs) {}

  start(): void {
    if (this.state.kind === "disposed") {
      return;
    }

    const controller = new AbortController();

    const pendingStart = this.startAsync(controller.signal).finally(() => {
      this.pendingStarts.delete(pendingStart);
    });

    this.pendingStarts.set(pendingStart, controller);
  }

  async dispose(): Promise<void> {
    const previous = this.state;
    this.state = { kind: "disposed" };

    if (previous.kind === "retrying") {
      clearTimeout(previous.timer);
    }

    for (const controller of this.pendingStarts.values()) {
      controller.abort();
    }

    if (previous.kind === "subscribed") {
      this.stopSubscription(previous.subscription);
    }

    await Promise.all([...this.pendingStarts.keys()]);
    await this.awaitPendingStops();
  }

  private isDisposed(): boolean {
    return this.state.kind === "disposed";
  }

  private async awaitPendingStops(): Promise<void> {
    while (this.pendingStops.size > 0) {
      await Promise.all([...this.pendingStops]);
    }
  }

  private stopSubscription(subscription: ParcelAsyncSubscription): void {
    const pendingStop = subscription
      .unsubscribe()
      .catch(() => {})
      .finally(() => {
        this.pendingStops.delete(pendingStop);
      });

    this.pendingStops.add(pendingStop);
  }

  private reportWatchError(message: string): void {
    if (this.warned) {
      return;
    }

    this.warned = true;
    this.args.onWatchError(message);
  }

  private scheduleRetry(): void {
    if (this.state.kind !== "idle") {
      return;
    }

    this.retryAttempt += 1;

    const timer = setTimeout(
      () => {
        if (this.state.kind !== "retrying" || this.state.timer !== timer) {
          return;
        }

        this.state = { kind: "idle" };
        this.start();
      },
      calculateExponentialBackoffDelay({
        attempt: this.retryAttempt,
        baseDelayMs: this.args.retryDelayMs,
        maxDelayMs: this.args.maxRetryDelayMs,
      }),
    );

    this.state = { kind: "retrying", timer };
  }

  private handleRecoverableSubscriptionFailure(): void {
    if (this.state.kind === "subscribed") {
      const subscription = this.state.subscription;
      this.state = { kind: "idle" };
      this.stopSubscription(subscription);
    }

    this.scheduleRetry();
  }

  private async startAsync(signal: AbortSignal): Promise<void> {
    if (this.state.kind === "disposed" || this.state.kind === "subscribed") {
      return;
    }

    try {
      if (!(await pathExists(this.args.rootPath))) {
        this.reportWatchError(
          `Watched path does not exist yet: ${this.args.rootPath}`,
        );
        this.scheduleRetry();

        return;
      }

      if (this.isDisposed()) {
        return;
      }

      let recoverableFailureObserved = false;
      let terminalFailureObserved = false;

      const subscription = await getParcelWatcherBackend().subscribe(
        this.args.rootPath,
        (error: ParcelWatcherError, events: ParcelWatcherEventBatch) => {
          if (this.isDisposed()) {
            return;
          }

          if (error) {
            const message = toWatchErrorMessage(error);

            if (isMissingWatchPath(message)) {
              recoverableFailureObserved = true;
              this.reportWatchError(message);
              this.handleRecoverableSubscriptionFailure();

              return;
            }

            if (isEventsDroppedMessage(message)) {
              this.args.onDroppedEvents();

              return;
            }

            if (isRescanRequiredMessage(message)) {
              recoverableFailureObserved = true;
              this.recoveryPending = true;
              this.args.onDroppedEvents();
              this.handleRecoverableSubscriptionFailure();

              return;
            }

            terminalFailureObserved = true;
            this.reportWatchError(message);

            if (this.state.kind === "subscribed") {
              this.state = { kind: "idle" };
            }

            return;
          }

          this.args.onEvents(events);
        },
        this.args.subscribeOptions,
        signal,
      );

      if (this.isDisposed()) {
        if (!terminalFailureObserved) {
          this.stopSubscription(subscription);
        }

        return;
      }

      if (recoverableFailureObserved) {
        this.stopSubscription(subscription);

        return;
      }

      if (terminalFailureObserved) {
        return;
      }

      if (this.state.kind === "retrying") {
        clearTimeout(this.state.timer);
      }

      this.warned = false;
      this.retryAttempt = 0;
      this.state = { kind: "subscribed", subscription };

      if (this.recoveryPending) {
        this.recoveryPending = false;
        this.args.onDroppedEvents();
      } else {
        this.args.onReady?.();
      }
    } catch (error) {
      if (this.isDisposed()) {
        return;
      }

      this.reportWatchError(
        describeSubscribeFailure(toWatchErrorMessage(error)),
      );
      this.scheduleRetry();
    }
  }
}
