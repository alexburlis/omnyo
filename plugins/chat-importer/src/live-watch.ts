import path from "node:path";
import type {
  ExperimentalHostRpcContext,
  ExperimentalHostWatchEvent,
  ExperimentalHostWatchSubscription,
} from "@omnyo/plugin-sdk";
import { fileSessionId, protectedRoot, sessionHash } from "./exclusions.js";
import type {
  NativeChatSummary,
  NativeProviderId,
  ScanDropReason,
  chatImporterHostSignals,
} from "./host-contract.js";
import { isPathInside } from "./native/paths.js";

export const LIVE_WATCH_IDLE_MS = 120_000;

const RECONCILE_MS = 120_000;

const MAX_DIRTY_PATHS = 1024;

const PROTECTED_DIR =
  "**/.[oO][mM][nN][yY][oO]-[pP][rR][oO][tT][eE][cC][tT][eE][dD]";

type WatchContext = ExperimentalHostRpcContext<typeof chatImporterHostSignals>;

export interface LiveStore {
  readonly providerId: NativeProviderId;
  readonly storePath: string;
  readonly canonicalPath: string;
}

export interface ScanEntry {
  readonly providerId: NativeProviderId;
  readonly sourcePath: string;
  readonly mtimeMs: number;
  readonly outcome:
    | { readonly kind: "chat"; readonly chat: NativeChatSummary }
    | { readonly kind: "dropped"; readonly reason: ScanDropReason };
}

type StoreWatch =
  | { readonly kind: "unsubscribed" }
  | { readonly kind: "failed" }
  | {
      readonly kind: "watching";
      readonly token: object;
      readonly subscription: ExperimentalHostWatchSubscription;
    };

interface WatchedStore {
  readonly root: LiveStore;
  readonly entries: Map<string, ScanEntry>;
  watch: StoreWatch;
  dirty: Set<string> | null;
  reconciledAt: number;
}

export class LiveDiscovery {
  private readonly stores = new Map<NativeProviderId, WatchedStore>();
  private work: Promise<unknown> = Promise.resolve();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private cutoffMs = 0;
  private exclusions = new Set<string>();
  private signaled = false;

  refresh(
    getRoots: () => Promise<readonly LiveStore[]>,
    exclusions: readonly string[],
    cutoffMs: number,
    context: WatchContext,
    scan: (
      store: LiveStore,
      dirty: readonly string[] | null,
    ) => Promise<readonly ScanEntry[]>,
  ): Promise<{ stores: readonly LiveStore[]; entries: ScanEntry[] }> {
    return this.serialize(async () => {
      context.signal.throwIfAborted();
      this.keepAlive();
      this.signaled = false;
      const denied = new Set(exclusions);

      const inputChanged =
        cutoffMs < this.cutoffMs ||
        denied.size !== this.exclusions.size ||
        [...denied].some((id) => !this.exclusions.has(id));

      this.cutoffMs = cutoffMs;
      this.exclusions = denied;

      if (inputChanged) {
        for (const store of this.stores.values()) store.dirty = null;
      }

      const roots = await getRoots();
      context.signal.throwIfAborted();
      await Promise.all(
        [...this.stores.values()]
          .filter(
            ({ root }) =>
              !roots.some(
                (next) =>
                  next.providerId === root.providerId &&
                  next.canonicalPath === root.canonicalPath &&
                  next.storePath === root.storePath,
              ),
          )
          .map((store) => this.removeStore(store)),
      );

      const results = await Promise.allSettled(
        roots.map(async (root) => {
          const store = this.stores.get(root.providerId) ?? this.addStore(root);
          await this.ensureWatch(store, context);
          context.signal.throwIfAborted();
          const now = performance.now();

          const dirty =
            now - store.reconciledAt >= RECONCILE_MS ? null : store.dirty;

          store.dirty = new Set();

          try {
            if (dirty === null || dirty.size > 0) {
              const entries = await scan(
                root,
                dirty === null ? null : [...dirty],
              );

              context.signal.throwIfAborted();

              if (dirty === null) {
                store.entries.clear();
                store.reconciledAt = now;
              } else {
                for (const file of dirty) store.entries.delete(file);
              }

              for (const entry of entries)
                store.entries.set(entry.sourcePath, entry);
            }
          } catch (error) {
            store.dirty = null;
            throw error;
          }

          for (const [file, entry] of store.entries) {
            if (
              entry.mtimeMs < cutoffMs ||
              (entry.outcome.kind === "chat" &&
                entry.outcome.chat.lastMessageAt < cutoffMs)
            )
              store.entries.delete(file);
          }

          return [...store.entries.values()];
        }),
      );

      return {
        stores: roots,
        entries: results.flatMap((result) => {
          if (result.status === "rejected") throw result.reason;

          return result.value;
        }),
      };
    });
  }

  stop(): Promise<void> {
    return this.serialize(() => this.close());
  }

  private async close(): Promise<void> {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.signaled = false;
    this.exclusions.clear();
    await Promise.all(
      [...this.stores.values()].map((store) => this.removeStore(store)),
    );
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const result = this.work.then(task, task);
    this.work = result;

    return result;
  }

  private keepAlive(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);

    const timer = setTimeout(() => {
      void this.serialize(async () => {
        if (this.idleTimer === timer) await this.close();
      });
    }, LIVE_WATCH_IDLE_MS);

    timer.unref();
    this.idleTimer = timer;
  }

  private addStore(root: LiveStore): WatchedStore {
    const store: WatchedStore = {
      root,
      entries: new Map(),
      watch: { kind: "unsubscribed" },
      dirty: null,
      reconciledAt: 0,
    };

    this.stores.set(root.providerId, store);

    return store;
  }

  private async removeStore(store: WatchedStore): Promise<void> {
    this.stores.delete(store.root.providerId);

    if (store.watch.kind === "watching")
      await store.watch.subscription.dispose();
  }

  private async ensureWatch(
    store: WatchedStore,
    context: WatchContext,
  ): Promise<void> {
    if (store.watch.kind === "watching") return;

    const error = new Error(
      `Live CLI file watching is unavailable for ${store.root.providerId}.`,
    );

    if (store.watch.kind === "failed") {
      store.watch = { kind: "unsubscribed" };
      throw error;
    }

    const token = {};

    try {
      const subscription = await context.experimental_watch(
        {
          rootPath: store.root.canonicalPath,
          ignoredPaths: [PROTECTED_DIR, `${PROTECTED_DIR}/**`],
          debounceMs: 750,
          maxWaitMs: 1500,
        },
        (event) => this.onWatchEvent(store, context, token, event),
      );

      store.watch = { kind: "watching", token, subscription };
      store.dirty = null;
    } catch {
      context.signal.throwIfAborted();
      context.lifecycle.signal.throwIfAborted();
      throw error;
    }
  }

  private async onWatchEvent(
    store: WatchedStore,
    context: WatchContext,
    token: object,
    event: ExperimentalHostWatchEvent,
  ): Promise<void> {
    const { providerId, canonicalPath, storePath } = store.root;
    const watch = store.watch;

    if (
      this.stores.get(providerId) !== store ||
      watch.kind !== "watching" ||
      watch.token !== token ||
      context.lifecycle.signal.aborted
    )
      return;

    let relevant = false;

    if (event.kind === "changed") {
      for (const change of event.changes) {
        if (
          !path.isAbsolute(change.path) ||
          !isPathInside(canonicalPath, change.path) ||
          protectedRoot(change.path)
        )
          continue;
        const relative = path.relative(canonicalPath, change.path);
        const file = path.join(storePath, relative);
        const segments = relative.split(path.sep);
        const id = fileSessionId(providerId, file);

        if (id && (providerId === "codex" || segments.length === 2)) {
          if (this.exclusions.has(sessionHash(providerId, id))) continue;

          const known = store.entries.get(file)?.outcome;

          if (
            change.type === "update" &&
            known?.kind === "dropped" &&
            (known.reason === "omnyo-session" ||
              known.reason === "scripted-session" ||
              known.reason === "subagent-session")
          )
            continue;
          relevant = true;
          store.dirty?.add(file);
        } else if (
          change.type === "delete" &&
          [...store.entries.keys()].some((candidate) =>
            isPathInside(file, candidate),
          )
        ) {
          relevant = true;
          store.dirty = null;
        }
      }

      if (store.dirty !== null && store.dirty.size > MAX_DIRTY_PATHS)
        store.dirty = null;
    } else {
      relevant = true;
      store.dirty = null;

      if (event.kind === "watch-error") {
        store.watch = { kind: "failed" };
        await watch.subscription.dispose();
      }
    }

    if (!relevant || this.signaled || this.stores.get(providerId) !== store)
      return;
    this.signaled = true;
    await context.experimental_emitSignal("changed", null);
  }
}
