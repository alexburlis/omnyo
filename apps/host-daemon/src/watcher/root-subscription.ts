import fs from "node:fs/promises";
import path from "node:path";
import { aborted } from "node:util";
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

const DARWIN_FSEVENTS_MAX_EXCLUSION_PATHS = 8;

const DEFAULT_RETRY_RESET_STABILITY_MS = 10_000;

const PRIORITY_EXCLUSION_SEGMENTS = [
  ".git",
  "node_modules",
  "DerivedData",
  ".next",
  ".build",
  ".turbo",
  "target",
  "dist",
  "build",
  ".cache",
  "Pods",
  "SourcePackages",
  "vendor",
  ".venv",
  "venv",
  "coverage",
];

const PRIORITY_EXCLUSION_RANK = new Map(
  PRIORITY_EXCLUSION_SEGMENTS.map((segment, index) => [segment, index]),
);

function isGlobPattern(value: string): boolean {
  return /[*?[\]{}]|[@+*?!]\(/u.test(value);
}

function escapeGlobSegment(value: string): string {
  return value.replace(/[\\*?[\]{}(),!]/gu, (char) => `\\${char}`);
}

function literalPriorityScore(entry: string): number {
  if (entry === ".git") {
    return -1;
  }

  const normalized = entry.replace(/\\/gu, "/");

  const segments = normalized
    .split("/")
    .filter((segment) => segment.length > 0);

  const firstSegment = segments[0];
  const lastSegment = segments[segments.length - 1];

  const firstRank =
    firstSegment === undefined
      ? undefined
      : PRIORITY_EXCLUSION_RANK.get(firstSegment);

  const lastRank =
    lastSegment === undefined
      ? undefined
      : PRIORITY_EXCLUSION_RANK.get(lastSegment);

  if (firstRank !== undefined && lastRank !== undefined) {
    return Math.min(firstRank, lastRank);
  }

  return lastRank ?? firstRank ?? PRIORITY_EXCLUSION_SEGMENTS.length;
}

function literalDepth(entry: string): number {
  return entry
    .replace(/\\/gu, "/")
    .split("/")
    .filter((segment) => segment.length > 0).length;
}

function toOverflowIgnoreGlob(rootPath: string, entry: string): string {
  const relativePath = path
    .relative(rootPath, path.resolve(rootPath, entry))
    .split(path.sep)
    .join("/");

  if (relativePath.length === 0 || relativePath.startsWith("../")) {
    return entry;
  }

  const escaped = escapeGlobSegment(relativePath);

  return `{${escaped},${escaped}/**}`;
}

export function prepareFSEventsSubscribeOptions(
  rootPath: string,
  opts?: ParcelWatcherSubscribeOptions,
  platform: NodeJS.Platform = process.platform,
): ParcelWatcherSubscribeOptions | undefined {
  if (
    platform !== "darwin" ||
    opts?.backend === "kqueue" ||
    opts?.ignore === undefined
  ) {
    return opts;
  }

  const ignore: (string | RegExp)[] = [];
  const literals: string[] = [];

  for (const entry of opts.ignore) {
    if (typeof entry !== "string" || isGlobPattern(entry)) {
      ignore.push(entry);
    } else {
      literals.push(entry);
    }
  }

  if (literals.length <= DARWIN_FSEVENTS_MAX_EXCLUSION_PATHS) {
    return opts;
  }

  const ranked = literals
    .map((entry, index) => ({
      entry,
      index,
      score: literalPriorityScore(entry),
      depth: literalDepth(entry),
    }))
    .sort(
      (left, right) =>
        left.score - right.score ||
        left.depth - right.depth ||
        left.entry.localeCompare(right.entry),
    );

  const keptIndexes = new Set(
    ranked
      .slice(0, DARWIN_FSEVENTS_MAX_EXCLUSION_PATHS)
      .map((item) => item.index),
  );

  for (let index = 0; index < literals.length; index += 1) {
    const entry = literals[index];

    if (entry === undefined) {
      continue;
    }

    if (keptIndexes.has(index)) {
      ignore.push(entry);
    } else {
      ignore.push(toOverflowIgnoreGlob(rootPath, entry));
    }
  }

  return { ...opts, ignore };
}

async function resolveShallowSubscribeOptions(
  rootPath: string,
  baseOptions: ParcelWatcherSubscribeOptions | undefined,
  platform: NodeJS.Platform,
): Promise<ParcelWatcherSubscribeOptions> {
  let exclusions: string[] = [];

  try {
    const entries = await fs.readdir(rootPath, { withFileTypes: true });

    // INVARIANT: kqueue follows links, so one dangling child can fail registration for the entire root.
    exclusions = entries
      .filter(
        (entry) =>
          entry.isDirectory() || (platform === "darwin" && !entry.isFile()),
      )
      .map((entry) => path.join(rootPath, entry.name))
      .sort();
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? error.code
        : undefined;

    if (code !== "EACCES" && code !== "EPERM") {
      throw error;
    }
  }

  const ignore = Array.from(
    new Set([...(baseOptions?.ignore ?? []), "*/*", ...exclusions]),
  );

  if (platform === "darwin") {
    return {
      ...baseOptions,
      ignore,
      backend: "kqueue",
    };
  }

  return {
    ...baseOptions,
    ignore,
  };
}

export interface RootSubscriptionArgs {
  rootPath: string;
  subscribeOptions?: ParcelWatcherSubscribeOptions;
  shallow?: boolean;
  platform?: NodeJS.Platform;
  retryDelayMs: number;
  maxRetryDelayMs: number;
  retryResetStabilityMs?: number;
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
  private retryResetTimer: ReturnType<typeof setTimeout> | null = null;
  private warned = false;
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
    this.clearRetryResetTimer();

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

  private clearRetryResetTimer(): void {
    if (this.retryResetTimer !== null) {
      clearTimeout(this.retryResetTimer);
      this.retryResetTimer = null;
    }
  }

  private scheduleRetryReset(): void {
    this.clearRetryResetTimer();

    if (this.retryAttempt === 0) {
      return;
    }

    const stabilityMs =
      this.args.retryResetStabilityMs ?? DEFAULT_RETRY_RESET_STABILITY_MS;

    if (stabilityMs <= 0) {
      this.retryAttempt = 0;

      return;
    }

    const timer = setTimeout(() => {
      if (this.retryResetTimer !== timer) {
        return;
      }

      this.retryResetTimer = null;

      if (this.state.kind === "subscribed") {
        this.retryAttempt = 0;
      }
    }, stabilityMs);

    timer.unref?.();
    this.retryResetTimer = timer;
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
    this.clearRetryResetTimer();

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

    const platform = this.args.platform ?? process.platform;

    try {
      // INVARIANT: Filesystem preflight owns no subscription and must not hold up disposal.
      const cancelled = aborted(signal, this).then(() => undefined);

      const exists = await Promise.race([
        pathExists(this.args.rootPath),
        cancelled,
      ]);

      if (this.isDisposed()) return;

      if (!exists) {
        this.reportWatchError(
          `Watched path does not exist yet: ${this.args.rootPath}`,
        );
        this.scheduleRetry();

        return;
      }

      const rawOptions = this.args.shallow
        ? await Promise.race([
            resolveShallowSubscribeOptions(
              this.args.rootPath,
              this.args.subscribeOptions,
              platform,
            ),
            cancelled,
          ])
        : this.args.subscribeOptions;

      if (this.isDisposed()) {
        return;
      }

      const subscribeOptions = prepareFSEventsSubscribeOptions(
        this.args.rootPath,
        rawOptions,
        platform,
      );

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

            if (
              isEventsDroppedMessage(message) ||
              isRescanRequiredMessage(message)
            ) {
              this.args.onDroppedEvents();

              return;
            }

            terminalFailureObserved = true;
            this.clearRetryResetTimer();
            this.reportWatchError(message);

            if (this.state.kind === "subscribed") {
              this.state = { kind: "idle" };
            }

            return;
          }

          this.args.onEvents(events);
        },
        subscribeOptions,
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
      this.state = { kind: "subscribed", subscription };
      this.scheduleRetryReset();
      this.args.onReady?.();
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
