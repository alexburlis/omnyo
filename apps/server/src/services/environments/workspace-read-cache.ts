import {
  createAsyncTtlMemo,
  type AsyncTtlMemo,
} from "../lib/async-ttl-memo.js";
import type { EnvironmentChangeKind } from "@omnyo/domain";
import type { HostDaemonOnlineRpcResult } from "@omnyo/host-daemon-contract";
import type { ServerChangedMessage } from "../../ws/hub.js";

const IGNORED_ENVIRONMENT_CHANGES: ReadonlySet<EnvironmentChangeKind> = new Set(
  ["metadata-changed", "thread-storage-changed"],
);

interface EnvironmentReadCacheReadArgs<TValue> {
  environmentId: string;
  hostId: string;
  key: string;
  load: () => Promise<TValue>;
}

interface EnvironmentReadCacheOptions {
  now: () => number;
  ttlMs: number;
  staleWhileRevalidate?: boolean;
}

interface EnvironmentReadCacheInvalidation {
  invalidateEnvironment(environmentId: string): void;
  invalidateHost(hostId: string): void;
  markStaleHost(hostId: string): void;
}

export class EnvironmentReadCache<
  TValue,
> implements EnvironmentReadCacheInvalidation {
  private readonly cache: AsyncTtlMemo<string, TValue>;
  private readonly staleWhileRevalidate: boolean;
  private readonly lastSettled = new Map<string, TValue>();
  private readonly staleKeys = new Set<string>();

  constructor(options: EnvironmentReadCacheOptions) {
    this.staleWhileRevalidate = options.staleWhileRevalidate === true;
    this.cache = createAsyncTtlMemo({ ...options, maxEntries: 1_024 });
  }

  read(args: EnvironmentReadCacheReadArgs<TValue>): Promise<TValue> {
    const fullKey = `${args.environmentId} ${args.hostId} ${args.key}`;

    if (this.staleWhileRevalidate && this.staleKeys.has(fullKey)) {
      const staleValue = this.lastSettled.get(fullKey);
      this.staleKeys.delete(fullKey);

      const refresh = this.cache.run(
        fullKey,
        async () => {
          const value = await args.load();
          this.rememberSettled(fullKey, value);

          return value;
        },
        true,
      );

      if (staleValue !== undefined) {
        void refresh.catch(() => undefined);

        return Promise.resolve(staleValue);
      }

      return refresh;
    }

    return this.cache.run(fullKey, async () => {
      const value = await args.load();

      if (this.staleWhileRevalidate) {
        this.rememberSettled(fullKey, value);
      }

      return value;
    });
  }

  private rememberSettled(key: string, value: TValue): void {
    this.lastSettled.delete(key);

    while (this.lastSettled.size >= 1_024) {
      const oldest = this.lastSettled.keys().next();

      if (oldest.done) break;
      this.lastSettled.delete(oldest.value);
      this.staleKeys.delete(oldest.value);
    }

    this.lastSettled.set(key, value);
    this.staleKeys.delete(key);
  }

  markStaleEnvironment(environmentId: string): void {
    const prefix = `${environmentId} `;

    for (const key of this.lastSettled.keys()) {
      if (key.startsWith(prefix)) {
        this.staleKeys.add(key);
      }
    }
  }

  invalidateEnvironment(environmentId: string): void {
    const prefix = `${environmentId} `;
    this.cache.invalidateWhere((key) => key.startsWith(prefix));

    for (const key of [...this.lastSettled.keys()]) {
      if (key.startsWith(prefix)) {
        this.lastSettled.delete(key);
        this.staleKeys.delete(key);
      }
    }
  }

  markStaleHost(hostId: string): void {
    for (const key of this.lastSettled.keys()) {
      if (key.split(" ")[1] === hostId) {
        this.staleKeys.add(key);
      }
    }
  }

  invalidateHost(hostId: string): void {
    this.cache.invalidateWhere((key) => key.split(" ")[1] === hostId);

    for (const key of [...this.lastSettled.keys()]) {
      if (key.split(" ")[1] === hostId) {
        this.lastSettled.delete(key);
        this.staleKeys.delete(key);
      }
    }
  }
}

const WORKSPACE_STATUS_CACHE_TTL_MS = 15_000;

const WORKSPACE_PULL_REQUEST_CACHE_TTL_MS = 30_000;

interface WorkspaceReadCachesDeps {
  hub: {
    onChangedMessage(
      listener: (message: ServerChangedMessage) => void,
    ): () => void;
  };
  now?: () => number;
}

export class WorkspaceReadCaches {
  readonly status: EnvironmentReadCache<
    HostDaemonOnlineRpcResult<"workspace.status">
  >;
  readonly pullRequest: EnvironmentReadCache<
    HostDaemonOnlineRpcResult<"workspace.pull_request">
  >;

  constructor(deps: WorkspaceReadCachesDeps) {
    const now = deps.now ?? Date.now;
    this.status = new EnvironmentReadCache({
      now,
      ttlMs: WORKSPACE_STATUS_CACHE_TTL_MS,
      staleWhileRevalidate: true,
    });
    this.pullRequest = new EnvironmentReadCache({
      now,
      ttlMs: WORKSPACE_PULL_REQUEST_CACHE_TTL_MS,
      staleWhileRevalidate: true,
    });
    deps.hub.onChangedMessage((message) => {
      this.handleChangedMessage(message);
    });
  }

  private get caches(): EnvironmentReadCacheInvalidation[] {
    return [this.status, this.pullRequest];
  }

  invalidateEnvironment(environmentId: string): void {
    for (const cache of this.caches) {
      cache.invalidateEnvironment(environmentId);
    }
  }

  invalidateHost(hostId: string): void {
    for (const cache of this.caches) {
      cache.invalidateHost(hostId);
    }
  }

  markStaleHost(hostId: string): void {
    for (const cache of this.caches) {
      cache.markStaleHost(hostId);
    }
  }

  private handleChangedMessage(message: ServerChangedMessage): void {
    if (message.entity === "environment") {
      const relevantChanges = message.changes.filter(
        (change) => !IGNORED_ENVIRONMENT_CHANGES.has(change),
      );

      if (relevantChanges.length === 0) {
        return;
      }

      if (
        relevantChanges.some(
          (change) =>
            change !== "work-status-changed" && change !== "git-refs-changed",
        )
      ) {
        this.status.invalidateEnvironment(message.id);
        this.pullRequest.invalidateEnvironment(message.id);
      } else {
        this.status.markStaleEnvironment(message.id);

        if (relevantChanges.includes("git-refs-changed")) {
          this.pullRequest.invalidateEnvironment(message.id);
        }
      }

      return;
    }

    if (
      message.entity === "host" &&
      message.changes.some(
        (change) =>
          change === "host-connected" || change === "host-disconnected",
      )
    ) {
      this.invalidateHost(message.id);
    }
  }
}
