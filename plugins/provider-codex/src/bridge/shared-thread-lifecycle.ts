import { z } from "zod";
import type { CodexAppServerConnection } from "./app-server-connection.js";

export const THREAD_UNSUBSCRIBE_TIMEOUT_MS = 3_000;

export const THREAD_CLOSE_WAIT_TIMEOUT_MS = 5_000;

export type CloseWaitOutcome =
  | "closed"
  | "already-unloaded"
  | "connection-exited"
  | "unsubscribe-failed"
  | "timed-out";

export type SharedNativeThreadState<TSession> =
  | { kind: "opening"; owner: TSession }
  | { kind: "ready"; owner: TSession }
  | {
      kind: "closing";
      closedPromise: Promise<CloseWaitOutcome>;
      resolveClosed: (outcome: CloseWaitOutcome) => void;
      timer: ReturnType<typeof setTimeout> | null;
    };

export type ThreadClosedObservation<TSession> =
  | { kind: "confirmed-close" }
  | { kind: "unsolicited-close"; owner: TSession }
  | { kind: "untracked" };

export interface CloseThreadOptions {
  unsubscribeTimeoutMs?: number;
  closeWaitTimeoutMs?: number;
}

export const threadUnsubscribeResultSchema = z
  .object({ status: z.enum(["notLoaded", "notSubscribed", "unsubscribed"]) })
  .passthrough();

function assertNever(value: never): never {
  throw new Error(
    `Unexpected shared thread lifecycle state: ${JSON.stringify(value)}`,
  );
}

function waitForPromiseWithSignal<T>(
  promise: Promise<T>,
  options: { signal?: AbortSignal; timeoutMs?: number },
): Promise<
  { kind: "settled"; value: T } | { kind: "aborted" } | { kind: "timed-out" }
> {
  if (options.signal?.aborted) {
    return Promise.resolve({ kind: "aborted" });
  }

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }

      if (options.signal !== undefined) {
        options.signal.removeEventListener("abort", onAbort);
      }
    };

    const finish = (
      result:
        | { kind: "settled"; value: T }
        | { kind: "aborted" }
        | { kind: "timed-out" },
    ): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = (): void => {
      finish({ kind: "aborted" });
    };

    if (options.signal !== undefined) {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    if (options.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        finish({ kind: "timed-out" });
      }, options.timeoutMs);
      timer.unref?.();
    }

    void promise.then(
      (value) => {
        finish({ kind: "settled", value });
      },
      () => {
        finish({ kind: "aborted" });
      },
    );
  });
}

export class SharedThreadLifecycleRegistry<TSession> {
  private readonly states = new Map<
    string,
    SharedNativeThreadState<TSession>
  >();
  private readonly externalCloseWaiters = new Map<string, Set<() => void>>();

  getOwner(codexThreadId: string): TSession | undefined {
    const state = this.states.get(codexThreadId);

    switch (state?.kind) {
      case undefined:
      case "closing":
        return undefined;
      case "opening":
      case "ready":
        return state.owner;
      default:
        return assertNever(state);
    }
  }

  isClosing(codexThreadId: string): boolean {
    return this.states.get(codexThreadId)?.kind === "closing";
  }

  has(codexThreadId: string): boolean {
    return this.states.has(codexThreadId);
  }

  ownedCodexThreadIds(owner: TSession): string[] {
    const ids: string[] = [];

    for (const [codexThreadId, state] of this.states) {
      switch (state.kind) {
        case "closing":
          break;
        case "opening":
        case "ready":
          if (state.owner === owner) {
            ids.push(codexThreadId);
          }

          break;
        default:
          assertNever(state);
      }
    }

    return ids;
  }

  async waitUntilUnloaded(
    codexThreadId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    while (!signal?.aborted) {
      const state = this.states.get(codexThreadId);

      if (state?.kind !== "closing") {
        return;
      }

      const outcome = await waitForPromiseWithSignal(state.closedPromise, {
        ...(signal !== undefined ? { signal } : {}),
      });

      if (outcome.kind === "aborted") {
        return;
      }
    }
  }

  waitForCloseSignal(
    codexThreadId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (signal?.aborted) {
      return Promise.resolve(false);
    }

    const state = this.states.get(codexThreadId);

    if (state?.kind === "closing") {
      return waitForPromiseWithSignal(state.closedPromise, {
        timeoutMs,
        ...(signal !== undefined ? { signal } : {}),
      }).then(
        (result) =>
          result.kind === "settled" &&
          (result.value === "closed" ||
            result.value === "already-unloaded" ||
            result.value === "connection-exited"),
      );
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const waiters =
        this.externalCloseWaiters.get(codexThreadId) ?? new Set<() => void>();

      const cleanup = (): void => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }

        if (signal !== undefined) {
          signal.removeEventListener("abort", onAbort);
        }

        waiters.delete(onClosed);

        if (
          waiters.size === 0 &&
          this.externalCloseWaiters.get(codexThreadId) === waiters
        ) {
          this.externalCloseWaiters.delete(codexThreadId);
        }
      };

      const finish = (closed: boolean): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(closed);
      };

      const onClosed = (): void => {
        finish(true);
      };

      const onAbort = (): void => {
        finish(false);
      };

      waiters.add(onClosed);
      this.externalCloseWaiters.set(codexThreadId, waiters);

      if (signal !== undefined) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      timer = setTimeout(() => {
        finish(false);
      }, timeoutMs);
      timer.unref?.();
    });
  }

  beginOpening(
    codexThreadId: string,
    owner: TSession,
  ): { previousOwner: TSession | null } {
    const previous = this.states.get(codexThreadId);
    let previousOwner: TSession | null = null;

    switch (previous?.kind) {
      case undefined:
      case "closing":
        break;
      case "opening":
      case "ready":
        previousOwner = previous.owner;
        break;
      default:
        assertNever(previous);
    }

    this.states.set(codexThreadId, { kind: "opening", owner });

    return { previousOwner };
  }

  markReady(codexThreadId: string, owner: TSession): void {
    this.states.set(codexThreadId, { kind: "ready", owner });
  }

  rollbackOpening(
    codexThreadId: string,
    owner: TSession,
    previousOwner: TSession | null,
    isPreviousOwnerLive: (session: TSession) => boolean,
  ): void {
    const current = this.states.get(codexThreadId);

    if (current?.kind !== "opening" || current.owner !== owner) {
      return;
    }

    if (previousOwner !== null && isPreviousOwnerLive(previousOwner)) {
      this.states.set(codexThreadId, { kind: "ready", owner: previousOwner });

      return;
    }

    this.states.delete(codexThreadId);
  }

  beginClose(
    codexThreadId: string,
    owner: TSession,
    connection: CodexAppServerConnection,
    options?: CloseThreadOptions,
  ): Promise<CloseWaitOutcome> {
    const state = this.states.get(codexThreadId);

    switch (state?.kind) {
      case undefined:
        return Promise.resolve("already-unloaded");
      case "closing":
        return state.closedPromise;
      case "opening":
      case "ready":
        if (state.owner !== owner) {
          return Promise.resolve("already-unloaded");
        }

        if (connection.exited) {
          this.states.delete(codexThreadId);

          return Promise.resolve("connection-exited");
        }

        return this.startClosing(codexThreadId, connection, options);
      default:
        return assertNever(state);
    }
  }

  beginCloseLoadedUnregistered(
    codexThreadId: string,
    connection: CodexAppServerConnection,
    options?: CloseThreadOptions,
  ): Promise<CloseWaitOutcome> {
    const state = this.states.get(codexThreadId);

    switch (state?.kind) {
      case "closing":
        return state.closedPromise;
      case "opening":
      case "ready":
        return Promise.resolve("already-unloaded");
      case undefined:
        if (connection.exited) {
          return Promise.resolve("connection-exited");
        }

        return this.startClosing(codexThreadId, connection, options);
      default:
        return assertNever(state);
    }
  }

  onThreadClosed(codexThreadId: string): ThreadClosedObservation<TSession> {
    this.wakeExternalCloseWaiters(codexThreadId);

    const state = this.states.get(codexThreadId);

    switch (state?.kind) {
      case undefined:
        return { kind: "untracked" };
      case "closing":
        this.settleClosing(codexThreadId, state, "closed");

        return { kind: "confirmed-close" };
      case "opening":
      case "ready":
        this.states.delete(codexThreadId);

        return { kind: "unsolicited-close", owner: state.owner };
      default:
        return assertNever(state);
    }
  }

  onConnectionExited(): void {
    const closingEntries: Array<
      [string, Extract<SharedNativeThreadState<TSession>, { kind: "closing" }>]
    > = [];

    for (const [codexThreadId, state] of [...this.states.entries()]) {
      switch (state.kind) {
        case "closing":
          closingEntries.push([codexThreadId, state]);
          break;
        case "opening":
        case "ready":
          this.states.delete(codexThreadId);
          break;
        default:
          assertNever(state);
      }
    }

    for (const [codexThreadId, state] of closingEntries) {
      this.settleClosing(codexThreadId, state, "connection-exited");
    }

    for (const codexThreadId of [...this.externalCloseWaiters.keys()]) {
      this.wakeExternalCloseWaiters(codexThreadId);
    }
  }

  private startClosing(
    codexThreadId: string,
    connection: CodexAppServerConnection,
    options?: CloseThreadOptions,
  ): Promise<CloseWaitOutcome> {
    let resolveClosed!: (outcome: CloseWaitOutcome) => void;

    const closedPromise = new Promise<CloseWaitOutcome>((resolve) => {
      resolveClosed = resolve;
    });

    const closeWaitTimeoutMs =
      options?.closeWaitTimeoutMs ?? THREAD_CLOSE_WAIT_TIMEOUT_MS;

    const unsubscribeTimeoutMs =
      options?.unsubscribeTimeoutMs ?? THREAD_UNSUBSCRIBE_TIMEOUT_MS;

    const closingState: Extract<
      SharedNativeThreadState<TSession>,
      { kind: "closing" }
    > = {
      kind: "closing",
      closedPromise,
      resolveClosed,
      timer: null,
    };

    closingState.timer = setTimeout(() => {
      this.settleClosing(codexThreadId, closingState, "timed-out");
    }, closeWaitTimeoutMs);
    closingState.timer.unref?.();

    this.states.set(codexThreadId, closingState);

    void connection
      .request({
        method: "thread/unsubscribe",
        params: { threadId: codexThreadId },
        resultSchema: threadUnsubscribeResultSchema,
        timeoutMs: unsubscribeTimeoutMs,
      })
      .then(
        (result) => {
          if (
            result.status === "notLoaded" ||
            result.status === "notSubscribed"
          ) {
            this.settleClosing(codexThreadId, closingState, "already-unloaded");
          }
        },
        () => {
          this.settleClosing(
            codexThreadId,
            closingState,
            connection.exited ? "connection-exited" : "unsubscribe-failed",
          );
        },
      );

    return closedPromise;
  }

  private settleClosing(
    codexThreadId: string,
    entry: Extract<SharedNativeThreadState<TSession>, { kind: "closing" }>,
    outcome: CloseWaitOutcome,
  ): void {
    if (this.states.get(codexThreadId) !== entry) {
      return;
    }

    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }

    this.states.delete(codexThreadId);
    entry.resolveClosed(outcome);
  }

  private wakeExternalCloseWaiters(codexThreadId: string): void {
    const waiters = this.externalCloseWaiters.get(codexThreadId);

    if (waiters === undefined) {
      return;
    }

    this.externalCloseWaiters.delete(codexThreadId);

    for (const wake of waiters) {
      wake();
    }
  }
}
