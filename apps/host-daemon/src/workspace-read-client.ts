import type { HostWatcher, CatalogCacheScope } from "./watcher/index.js";
import { CatalogWatchOwner } from "./catalog-watch-owner.js";
import type { ChildProcess } from "node:child_process";
import { Socket } from "node:net";
import path from "node:path";
import type { WorkloadQosClamp } from "@omnyo/process-utils";
import {
  abandonManagedChild,
  forkManagedIpcChild,
  shutdownManagedIpcChild,
} from "./lib/managed-child-ipc.js";
import {
  createProvisionedWorkspace,
  WorkspaceError,
  type HostWorkspace,
  type ProvisionWorkspaceArgs,
} from "./workspace/index.js";
import {
  parseHostDaemonOnlineRpcResultForCommand,
  type HostDaemonOnlineRpcResult,
  type HostDaemonOnlineRpcResultForCommand,
} from "@omnyo/host-daemon-contract";
import type { CommandOf } from "./command-dispatch-support.js";
import {
  CommandDispatchError,
  ExpectedCommandDispatchError,
} from "./command-errors.js";
import type { LocalInjectedSkillSource } from "./injected-skills.js";
import {
  directoryReplacementResultSchema,
  workspaceReadResponseSchema,
  type WorkspaceReadRequest,
  type WorkspaceReadResponse,
  type LocalSkillCollection,
  type ReadonlyFilesystemCommand,
  type FilesystemMutationCommand,
} from "./workspace-read-protocol.js";

type Metadata = HostDaemonOnlineRpcResult<"host.list_command_metadata">;

type ReadRequest = Extract<
  WorkspaceReadRequest,
  {
    kind:
      | "metadata"
      | "provision"
      | "context"
      | "collect-local"
      | "rpc"
      | "mutate"
      | "access";
  }
>;

type ReadResponse = Extract<
  WorkspaceReadResponse,
  {
    kind:
      | "metadata"
      | "provision"
      | "context"
      | "collect-local"
      | "rpc"
      | "mutate"
      | "access";
  }
>;

interface PendingRead {
  resolve: (result: ReadResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  removeAbortListener: () => void;
}

const STARTUP_TIMEOUT_MS = 30_000;

const REQUEST_TIMEOUT_MS = 30_000;

const IDLE_TIMEOUT_MS = 45_000;

const STOP_TIMEOUT_MS = 1_000;

const READER_ENTRY_CANDIDATES = [
  "./omnyo-workspace-read-child.mjs",
  "./workspace-read-child.js",
  "./workspace-read-child.ts",
];

type ReadProcessPhase = "idle" | "starting" | "ready" | "draining" | "stopped";

class WorkspaceReadProcess {
  private child: ChildProcess | null = null;
  private phase: ReadProcessPhase = "idle";
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pending = new Map<number, PendingRead>();
  private readonly unsent = new Map<number, ReadRequest>();
  private nextId = 0;
  private timedOut = false;
  private slotReleased = false;

  constructor(
    private readonly onChange: () => void = () => undefined,
    private readonly options: {
      mutating?: boolean;
      qosClamp?: WorkloadQosClamp | null;
      onSlotReleased?: () => void;
    } = {},
  ) {}

  private releaseSlot(): void {
    if (this.slotReleased) return;
    this.slotReleased = true;
    this.options.onSlotReleased?.();
  }

  request(
    input:
      | Omit<Extract<ReadRequest, { kind: "metadata" }>, "id">
      | Omit<Extract<ReadRequest, { kind: "provision" }>, "id">
      | Omit<Extract<ReadRequest, { kind: "context" }>, "id">
      | Omit<Extract<ReadRequest, { kind: "collect-local" }>, "id">
      | Omit<Extract<ReadRequest, { kind: "rpc" }>, "id">
      | Omit<Extract<ReadRequest, { kind: "access" }>, "id">
      | Omit<Extract<ReadRequest, { kind: "mutate" }>, "id">,
    signal?: AbortSignal,
  ): Promise<ReadResponse> {
    if (this.phase === "draining" || this.phase === "stopped")
      return Promise.reject(new Error("Workspace reader stopped"));

    if (signal?.aborted) {
      return Promise.reject(
        new WorkspaceError(
          "provision_cancelled",
          "Workspace provisioning was cancelled",
        ),
      );
    }

    const id = this.nextId++;
    const request: ReadRequest = { ...input, id };

    return new Promise((resolve, reject) => {
      const timer =
        request.kind === "mutate"
          ? null
          : setTimeout(() => {
              const error = new ExpectedCommandDispatchError(
                "workspace_read_timeout",
                `Workspace ${request.kind} read timed out`,
              );

              if (
                request.kind !== "rpc" ||
                (request.command.type !== "host.read_file_chunk" &&
                  request.command.type !== "host.read_image_thumbnail") ||
                this.pending.size <= 1
              ) {
                this.fail(error);

                return;
              }

              this.timedOut = true;
              this.unsent.delete(id);
              this.pending.get(id)?.removeAbortListener();
              this.pending.delete(id);
              reject(error);
            }, REQUEST_TIMEOUT_MS);

      timer?.unref();

      const onAbort = () => {
        this.fail(
          new WorkspaceError(
            "provision_cancelled",
            "Workspace provisioning was cancelled",
          ),
        );
      };

      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve,
        reject,
        timer,
        removeAbortListener: () =>
          signal?.removeEventListener("abort", onAbort),
      });
      this.unsent.set(id, request);

      try {
        this.ensureChild();
        this.flush();

        if (signal?.aborted) onAbort();
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  invalidate(): void {
    this.send({ kind: "invalidate" });
  }

  isStopped(): boolean {
    return this.phase === "draining" || this.phase === "stopped";
  }

  startIdle(): void {
    this.ensureChild();
    this.setReferenced(false);
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  canReadChunk(): boolean {
    return (
      !this.isStopped() &&
      !this.timedOut &&
      this.pending.size < MAX_SHARED_CHUNK_READS
    );
  }

  isReusable(): boolean {
    return (
      this.phase === "ready" &&
      !this.timedOut &&
      this.child?.connected === true &&
      this.pending.size === 0
    );
  }

  setReferenced(referenced: boolean): void {
    const child = this.child;

    if (child === null) return;

    const stderr = child.stderr instanceof Socket ? child.stderr : null;

    for (const handle of [child, child.channel, stderr]) {
      if (referenced) handle?.ref();
      else handle?.unref();
    }
  }

  async dispose(): Promise<void> {
    if (this.options.mutating) {
      const wasReady = this.phase === "ready";
      this.clearStartupTimer();
      this.phase = "draining";

      if (wasReady) this.send({ kind: "shutdown" });
      this.child?.unref();
      this.child?.channel?.unref();
      this.child?.stderr?.destroy();

      return;
    }

    if (this.phase === "stopped" && this.child === null) {
      this.releaseSlot();

      return;
    }

    this.phase = "stopped";
    this.rejectPending(new Error("Workspace reader stopped"));
    const child = this.child;
    this.child = null;

    if (child === null) {
      this.releaseSlot();

      return;
    }

    try {
      await shutdownManagedIpcChild(child, STOP_TIMEOUT_MS, {
        kind: "shutdown",
      });
    } finally {
      this.releaseSlot();
    }
  }

  private ensureChild(): void {
    if (this.child !== null) return;

    const { child } = forkManagedIpcChild({
      baseUrl: import.meta.url,
      candidates: READER_ENTRY_CANDIDATES,
      execArgv: ["--max-old-space-size=128"],
      missingMessage: "Workspace read child entry is missing",
      ...(this.options.qosClamp !== undefined
        ? { qosClamp: this.options.qosClamp }
        : {}),
      serialization: this.options.mutating ? undefined : "advanced",
      stderr: "pipe",
    });

    this.child = child;
    this.phase = "starting";
    child.stderr?.resume();
    this.startupTimer = setTimeout(() => {
      this.fail(
        new ExpectedCommandDispatchError(
          "workspace_read_timeout",
          "Workspace reader did not become ready",
        ),
      );
    }, STARTUP_TIMEOUT_MS);
    this.startupTimer.unref();
    child.on("message", (message: unknown) => {
      if (this.child !== child) return;
      const parsed = workspaceReadResponseSchema.safeParse(message);

      if (!parsed.success) {
        this.fail(new Error("Workspace reader returned an invalid response"));

        return;
      }

      const response = parsed.data;

      switch (response.kind) {
        case "ready": {
          const draining = this.phase === "draining";

          if (!draining) {
            this.phase = "ready";
          }

          this.clearStartupTimer();
          this.flush();

          if (draining) this.send({ kind: "shutdown" });

          return;
        }

        case "changed":
          this.onChange();

          return;
        case "metadata":
        case "provision":
        case "context":
        case "collect-local":
        case "rpc":
        case "mutate":
        case "access":
        case "error": {
          const pending = this.pending.get(response.id);

          if (pending === undefined) return;
          this.pending.delete(response.id);

          if (pending.timer !== null) clearTimeout(pending.timer);
          pending.removeAbortListener();

          if (response.kind === "error") {
            pending.reject(
              response.expected
                ? new ExpectedCommandDispatchError(
                    response.code,
                    response.message,
                  )
                : new CommandDispatchError(response.code, response.message),
            );
          } else {
            pending.resolve(response);
          }
        }
      }
    });
    child.on("error", (error) => {
      if (this.child === child) this.fail(error);
    });
    child.on("disconnect", () => {
      if (this.child === child && this.pending.size > 0)
        this.fail(new Error("Workspace reader disconnected"));
    });
    child.on("exit", (code, signal) => {
      if (this.child === child) {
        if (this.phase === "draining" && this.pending.size === 0) {
          this.child = null;
          this.phase = "stopped";

          return;
        }

        this.fail(new Error(`Workspace reader exited (${signal ?? code})`));
      }
    });
  }

  private flush(): void {
    if (this.phase !== "ready") return;

    for (const [id, request] of this.unsent) {
      this.unsent.delete(id);
      this.send(request);
    }
  }

  private send(message: WorkspaceReadRequest): void {
    const child = this.child;

    if (child === null || !child.connected) return;

    try {
      child.send(message, (error) => {
        if (error && this.child === child) this.fail(error);
      });
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private fail(error: Error): void {
    this.phase = "stopped";
    this.rejectPending(
      error,
      this.options.mutating
        ? new CommandDispatchError(
            "mutation_outcome_unknown",
            `Filesystem mutation connection failed; confirm its outcome before retrying: ${error.message}`,
          )
        : error,
    );
    const child = this.child;
    this.child = null;

    if (child !== null) {
      if (this.options.mutating) {
        if (child.connected) child.disconnect();
        child.stderr?.destroy();
        child.unref();
        this.releaseSlot();
      } else {
        if (child.exitCode !== null || child.signalCode !== null) {
          this.releaseSlot();
        } else {
          child.once("exit", () => this.releaseSlot());
        }

        abandonManagedChild(child);
      }
    } else {
      this.releaseSlot();
    }

    this.onChange();
  }

  private clearStartupTimer(): void {
    if (this.startupTimer !== null) clearTimeout(this.startupTimer);
    this.startupTimer = null;
  }

  private rejectPending(unsentError: Error, sentError = unsentError): void {
    this.clearStartupTimer();

    for (const [id, pending] of this.pending) {
      if (pending.timer !== null) clearTimeout(pending.timer);
      pending.removeAbortListener();
      pending.reject(this.unsent.has(id) ? unsentError : sentError);
    }

    this.pending.clear();
    this.unsent.clear();
  }
}

const MAX_METADATA_READERS = 2;

const MAX_READONLY_WORKSPACE_CHILDREN = 2;

interface ReadonlyPoolParticipant {
  evictIdle(): Promise<void> | undefined;
  hasWaiters(): boolean;
  onSlotAvailable(): void;
}

class ReadonlyProcessLimiter {
  private live = 0;
  private readonly participants = new Set<ReadonlyPoolParticipant>();

  register(participant: ReadonlyPoolParticipant): () => void {
    this.participants.add(participant);

    return () => {
      this.participants.delete(participant);
    };
  }

  tryReserve(): (() => void) | null {
    if (this.live >= MAX_READONLY_WORKSPACE_CHILDREN) return null;

    this.live += 1;
    let released = false;

    return () => {
      if (released) return;
      released = true;
      this.live = Math.max(0, this.live - 1);

      for (const participant of this.participants) {
        participant.onSlotAvailable();
      }
    };
  }

  evictIdle(skip?: ReadonlyPoolParticipant): Promise<void> | undefined {
    for (const participant of this.participants) {
      if (participant === skip) continue;
      const evicted = participant.evictIdle();

      if (evicted !== undefined) return evicted;
    }

    return undefined;
  }

  hasOtherWaiters(skip?: ReadonlyPoolParticipant): boolean {
    for (const participant of this.participants) {
      if (participant !== skip && participant.hasWaiters()) return true;
    }

    return false;
  }
}

const readonlyProcessLimiter = new ReadonlyProcessLimiter();

interface KeyedProcessEntry<TKey> {
  key: TKey;
  process: WorkspaceReadProcess;
  active: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  ready: Promise<void> | null;
}

class KeyedWorkspaceProcessPool<TKey> {
  private readonly entries = new Map<TKey, KeyedProcessEntry<TKey>>();
  private readonly waiters: {
    key: TKey;
    grant: (entry: KeyedProcessEntry<TKey>) => void;
    reject: (error: Error) => void;
  }[] = [];
  private readonly pendingDisposals = new Set<Promise<void>>();
  private disposed = false;
  private readonly readonlyParticipant: ReadonlyPoolParticipant;
  private readonly unregisterReadonly: (() => void) | null;

  constructor(
    private readonly options: {
      maxEntries: number;
      disposedMessage: string;
      createProcess: (onSlotReleased?: () => void) => WorkspaceReadProcess;
      readonlyLimiter?: ReadonlyProcessLimiter;
    },
  ) {
    this.readonlyParticipant = {
      evictIdle: () => {
        const entry = this.findEvictable();

        return entry === undefined ? undefined : this.evictEntry(entry);
      },
      hasWaiters: () => this.waiters.length > 0,
      onSlotAvailable: () => {
        if (!this.disposed && this.waiters.length > 0) {
          this.pumpWaiters();
        }
      },
    };
    this.unregisterReadonly =
      options.readonlyLimiter?.register(this.readonlyParticipant) ?? null;
  }

  getProcess(key: TKey): WorkspaceReadProcess | undefined {
    return this.entries.get(key)?.process;
  }

  forEachProcess(fn: (process: WorkspaceReadProcess) => void): void {
    for (const entry of this.entries.values()) fn(entry.process);
  }

  private trackDisposal(disposal: Promise<void>): Promise<void> {
    const tracked = disposal
      .catch(() => undefined)
      .finally(() => {
        this.pendingDisposals.delete(tracked);
      });

    this.pendingDisposals.add(tracked);

    return tracked;
  }

  private touchEntry(key: TKey, entry: KeyedProcessEntry<TKey>): void {
    this.entries.delete(key);
    this.entries.set(key, entry);

    if (entry.idleTimer !== null) clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }

  private findEvictable(): KeyedProcessEntry<TKey> | undefined {
    let fallback: KeyedProcessEntry<TKey> | undefined;

    for (const entry of this.entries.values()) {
      if (entry.active !== 0) continue;

      if (entry.process.isStopped()) return entry;
      fallback ??= entry;
    }

    return fallback;
  }

  private evictEntry(entry: KeyedProcessEntry<TKey>): Promise<void> {
    if (entry.idleTimer !== null) clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    this.entries.delete(entry.key);

    const disposal = entry.ready
      ? entry.ready.then(() => entry.process.dispose())
      : entry.process.dispose();

    return this.trackDisposal(disposal);
  }

  private grantSameKeyWaiters(key: TKey, entry: KeyedProcessEntry<TKey>): void {
    for (let index = 0; index < this.waiters.length;) {
      const waiter = this.waiters[index]!;

      if (waiter.key !== key) {
        index += 1;
        continue;
      }

      this.waiters.splice(index, 1);
      entry.active += 1;
      waiter.grant(entry);
    }
  }

  private pumpWaiters(): void {
    if (this.disposed) {
      for (const waiter of this.waiters.splice(0)) {
        waiter.reject(new Error(this.options.disposedMessage));
      }

      return;
    }

    while (this.waiters.length > 0) {
      const first = this.waiters[0]!;
      const existing = this.entries.get(first.key);

      if (existing !== undefined && !existing.process.isStopped()) {
        this.waiters.shift();
        this.touchEntry(first.key, existing);
        existing.active += 1;
        this.grantSameKeyWaiters(first.key, existing);
        first.grant(existing);
        continue;
      }

      let ready: Promise<void> | null = null;
      let releaseSlot: (() => void) | undefined;

      if (this.options.readonlyLimiter !== undefined) {
        if (existing !== undefined) {
          this.evictEntry(existing);
          break;
        }

        if (this.entries.size >= this.options.maxEntries) {
          const evictable = this.findEvictable();

          if (evictable === undefined) break;
          this.evictEntry(evictable);
          break;
        }

        const reserved = this.options.readonlyLimiter.tryReserve();

        if (reserved === null) {
          this.options.readonlyLimiter.evictIdle(this.readonlyParticipant);
          break;
        }

        releaseSlot = reserved;
      } else {
        if (existing !== undefined) {
          ready = this.evictEntry(existing);
        } else if (this.entries.size >= this.options.maxEntries) {
          const evictable = this.findEvictable();

          if (evictable === undefined) break;
          ready = this.evictEntry(evictable);
        }
      }

      this.waiters.shift();

      const created: KeyedProcessEntry<TKey> = {
        key: first.key,
        process: this.options.createProcess(releaseSlot),
        active: 1,
        idleTimer: null,
        ready,
      };

      this.entries.set(first.key, created);
      this.grantSameKeyWaiters(first.key, created);
      first.grant(created);
    }
  }

  tryAcquire(key: TKey): KeyedProcessEntry<TKey> | undefined {
    const existing = this.entries.get(key);

    if (existing !== undefined && !existing.process.isStopped()) {
      this.touchEntry(key, existing);
      existing.active += 1;

      return existing;
    }

    let ready: Promise<void> | null = null;
    let releaseSlot: (() => void) | undefined;

    if (this.options.readonlyLimiter !== undefined) {
      if (existing !== undefined) {
        this.evictEntry(existing);

        return undefined;
      }

      if (this.entries.size >= this.options.maxEntries) {
        const evictable = this.findEvictable();

        if (evictable !== undefined) {
          this.evictEntry(evictable);
        }

        return undefined;
      }

      const reserved = this.options.readonlyLimiter.tryReserve();

      if (reserved === null) {
        this.options.readonlyLimiter.evictIdle(this.readonlyParticipant);

        return undefined;
      }

      releaseSlot = reserved;
    } else {
      if (existing !== undefined) {
        ready = this.evictEntry(existing);
      }

      if (this.entries.size >= this.options.maxEntries) {
        const evictable = this.findEvictable();

        if (evictable !== undefined) {
          const evictedDisposal = this.evictEntry(evictable);
          ready = ready
            ? Promise.all([ready, evictedDisposal]).then(() => undefined)
            : evictedDisposal;
        }
      }

      if (this.entries.size >= this.options.maxEntries) {
        return undefined;
      }
    }

    const created: KeyedProcessEntry<TKey> = {
      key,
      process: this.options.createProcess(releaseSlot),
      active: 1,
      idleTimer: null,
      ready,
    };

    this.entries.set(key, created);

    return created;
  }

  acquire(key: TKey): Promise<KeyedProcessEntry<TKey>> {
    const existing = this.entries.get(key);

    if (existing !== undefined && !existing.process.isStopped()) {
      this.touchEntry(key, existing);
      existing.active += 1;

      return Promise.resolve(existing);
    }

    if (this.waiters.length === 0) {
      const acquired = this.tryAcquire(key);

      if (acquired !== undefined) {
        return Promise.resolve(acquired);
      }
    }

    return new Promise<KeyedProcessEntry<TKey>>((grant, reject) => {
      this.waiters.push({ key, grant, reject });
      this.pumpWaiters();
    });
  }

  release(entry: KeyedProcessEntry<TKey>): void {
    entry.active -= 1;

    if (
      this.disposed ||
      entry.active !== 0 ||
      this.entries.get(entry.key) !== entry
    ) {
      return;
    }

    if (this.waiters.length > 0) {
      this.pumpWaiters();
    } else if (
      entry.process.isStopped() ||
      this.options.readonlyLimiter?.hasOtherWaiters(this.readonlyParticipant)
    ) {
      this.entries.delete(entry.key);
      void this.trackDisposal(entry.process.dispose());
    } else {
      entry.idleTimer = setTimeout(() => {
        if (this.entries.get(entry.key) !== entry) return;
        this.entries.delete(entry.key);
        entry.idleTimer = null;
        void this.trackDisposal(entry.process.dispose());
      }, IDLE_TIMEOUT_MS);
      entry.idleTimer.unref();
    }
  }

  async dispose(
    extraProcesses: readonly WorkspaceReadProcess[] = [],
  ): Promise<void> {
    this.disposed = true;
    this.unregisterReadonly?.();

    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(new Error(this.options.disposedMessage));
    }

    const entries = [...this.entries.values()];
    this.entries.clear();

    for (const entry of entries) {
      if (entry.idleTimer !== null) clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }

    await Promise.all([
      ...extraProcesses.map((process) => process.dispose()),
      ...entries.map((entry) => entry.process.dispose()),
      ...this.pendingDisposals,
    ]);
  }
}

export class IsolatedCommandMetadataCatalog {
  private readonly pool = new KeyedWorkspaceProcessPool<string>({
    maxEntries: MAX_METADATA_READERS,
    disposedMessage: "Command metadata catalog is disposed",
    readonlyLimiter: readonlyProcessLimiter,
    createProcess: (onSlotReleased) =>
      new WorkspaceReadProcess(() => undefined, { onSlotReleased }),
  });
  private readonly pending = new Map<
    string,
    { scope: CatalogCacheScope; result: Promise<Metadata> }
  >();
  private disposed = false;

  private readonly watches: CatalogWatchOwner;

  constructor(
    onChange: (scopes: CatalogCacheScope[]) => void,
    watcher: HostWatcher,
  ) {
    this.watches = new CatalogWatchOwner(
      watcher,
      ({ cwd }) => {
        const key = cwd === null ? "" : path.resolve(cwd);
        this.pool.getProcess(key)?.invalidate();
      },
      onChange,
    );
  }

  invalidate(): void {
    this.pool.forEachProcess((process) => process.invalidate());
  }

  async list(
    command: CommandOf<"host.list_command_metadata">,
  ): Promise<Metadata> {
    if (this.disposed) throw new Error("Command metadata catalog is disposed");
    const requestKey = JSON.stringify(command);
    const existing = this.pending.get(requestKey);

    if (existing) return existing.result;
    const pending = this.read(command);
    this.pending.set(requestKey, {
      scope: { cwd: command.cwd, providerId: command.providerId },
      result: pending,
    });

    try {
      return await pending;
    } finally {
      if (this.pending.get(requestKey)?.result === pending)
        this.pending.delete(requestKey);
    }
  }

  retain(scopes: readonly CatalogCacheScope[]): Promise<void> {
    for (const [key, { scope }] of this.pending) {
      if (
        !scopes.some(
          (s) => s.cwd === scope.cwd && s.providerId === scope.providerId,
        )
      )
        this.pending.delete(key);
    }

    return this.watches.retain(scopes);
  }

  private async read(
    command: CommandOf<"host.list_command_metadata">,
  ): Promise<Metadata> {
    const key = command.cwd === null ? "" : path.resolve(command.cwd);
    const reader = await this.pool.acquire(key);

    try {
      if (reader.ready !== null) {
        await reader.ready;
        reader.ready = null;
      }

      if (this.disposed) {
        throw new Error("Command metadata catalog is disposed");
      }

      const process = reader.process;

      return await this.watches.read(
        { cwd: command.cwd, providerId: command.providerId },
        async () => {
          const response = await process.request({ kind: "metadata", command });

          if (response.kind !== "metadata")
            throw new Error("Workspace reader returned the wrong result");

          return response;
        },
      );
    } finally {
      this.pool.release(reader);
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.pending.clear();

    await Promise.all([this.watches.dispose(), this.pool.dispose()]);
  }
}

export async function provisionIsolatedWorkspace(
  options: ProvisionWorkspaceArgs,
): Promise<HostWorkspace> {
  const response = await filesystemReaders.run(async (reader) => {
    const result = await reader.request(
      {
        kind: "provision",
        path: options.path,
        ...(options.shellPath !== undefined
          ? { shellPath: options.shellPath }
          : {}),
      },
      options.signal,
    );

    if (result.kind !== "provision")
      throw new Error("Workspace reader returned the wrong result");

    return result;
  }, options.signal);

  return createProvisionedWorkspace(response.result, options);
}

export async function readIsolatedWorkspaceAgentContext(
  command: CommandOf<"host.read_workspace_agent_context">,
): Promise<HostDaemonOnlineRpcResult<"host.read_workspace_agent_context">> {
  return filesystemReaders.run(async (reader) => {
    const response = await reader.request({ kind: "context", command });

    if (response.kind !== "context")
      throw new Error("Workspace reader returned the wrong result");

    return response.result;
  });
}

export async function collectIsolatedLocalSkillSource(
  source: LocalInjectedSkillSource,
): Promise<LocalSkillCollection> {
  return filesystemReaders.run(async (reader) => {
    const response = await reader.request({ kind: "collect-local", source });

    if (response.kind !== "collect-local")
      throw new Error("Workspace reader returned the wrong result");

    return response.result;
  });
}

interface IdleReader {
  process: WorkspaceReadProcess;
  timer: ReturnType<typeof setTimeout>;
}

const MAX_SHARED_CHUNK_READS = 128;

const MAX_CHUNK_READERS = 2;

const CHUNK_READER_SCALE_UP_PENDING = 8;

export const STANDBY_IDLE_TIMEOUT_MS = 45_000;

interface ReaderWaiter {
  grant: (reader: WorkspaceReadProcess) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

const READER_POOL_ACTIVE_LIMIT = 4;

class FilesystemReaderPool {
  private readonly idle: IdleReader[] = [];

  private standby: WorkspaceReadProcess | null = null;
  private standbyIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly chunkReaders = new Set<WorkspaceReadProcess>();
  private readonly waiters: ReaderWaiter[] = [];
  private activeCount = 0;
  private drainEpoch = 0;
  private readonly readonlyParticipant: ReadonlyPoolParticipant;

  constructor(
    private readonly idleLimit: number,
    private readonly activeLimit: number = READER_POOL_ACTIVE_LIMIT,
  ) {
    this.readonlyParticipant = {
      evictIdle: () => this.evictIdleProcess(),
      hasWaiters: () => this.waiters.length > 0,
      onSlotAvailable: () => this.pumpWaiters(),
    };
    readonlyProcessLimiter.register(this.readonlyParticipant);
  }

  private evictIdleProcess(): Promise<void> | undefined {
    const entry = this.idle.pop();

    if (entry !== undefined) {
      clearTimeout(entry.timer);

      return entry.process.dispose();
    }

    if (
      this.standby &&
      !this.standby.isStopped() &&
      !this.chunkReaders.has(this.standby) &&
      this.standby.pendingCount === 0
    ) {
      this.clearStandbyIdleTimer();
      const standby = this.standby;
      this.standby = null;

      return standby.dispose();
    }

    return undefined;
  }

  start(): void {
    if (this.standby && !this.standby.isStopped()) return;
    const releaseSlot = readonlyProcessLimiter.tryReserve();

    if (releaseSlot === null) return;
    this.standby = new WorkspaceReadProcess(() => undefined, {
      qosClamp: null,
      onSlotReleased: releaseSlot,
    });
    this.standby.startIdle();
    this.scheduleStandbyIdleTimer(this.standby);
  }

  async runChunk<T>(
    perform: (reader: WorkspaceReadProcess) => Promise<T>,
  ): Promise<T> {
    if (!this.standby || this.standby.isStopped()) this.start();
    const epoch = this.drainEpoch;

    const candidates: WorkspaceReadProcess[] = [];

    if (this.standby?.canReadChunk()) {
      candidates.push(this.standby);
    }

    for (const active of this.chunkReaders) {
      if (active !== this.standby && active.canReadChunk()) {
        candidates.push(active);
      }
    }

    candidates.sort((left, right) => left.pendingCount - right.pendingCount);

    let reader = candidates[0];

    const liveChunkReaderCount =
      this.chunkReaders.size +
      (this.standby &&
      !this.standby.isStopped() &&
      !this.chunkReaders.has(this.standby)
        ? 1
        : 0);

    if (
      reader === undefined ||
      (reader.pendingCount >= CHUNK_READER_SCALE_UP_PENDING &&
        liveChunkReaderCount < MAX_CHUNK_READERS)
    ) {
      if (liveChunkReaderCount < MAX_CHUNK_READERS) {
        const releaseSlot = readonlyProcessLimiter.tryReserve();

        if (releaseSlot !== null) {
          reader = new WorkspaceReadProcess(() => undefined, {
            qosClamp: null,
            onSlotReleased: releaseSlot,
          });
        }
      }
    }

    if (reader === undefined) {
      return this.run(perform);
    }

    if (reader === this.standby) this.clearStandbyIdleTimer();
    reader.setReferenced(true);
    this.chunkReaders.add(reader);

    try {
      return await perform(reader);
    } finally {
      if (reader.pendingCount === 0 && this.chunkReaders.delete(reader)) {
        if (epoch !== this.drainEpoch) {
          void reader.dispose();
        } else if (
          reader === this.standby &&
          reader.isReusable() &&
          !readonlyProcessLimiter.hasOtherWaiters(this.readonlyParticipant)
        ) {
          reader.setReferenced(false);
          this.scheduleStandbyIdleTimer(reader);
        } else {
          if (reader === this.standby) this.standby = null;
          void reader.dispose();
        }
      }
    }
  }

  private pumpWaiters(): void {
    while (this.waiters.length > 0 && this.activeCount < this.activeLimit) {
      const reader = this.acquireOrReserve();

      if (reader === null) break;

      const waiter = this.waiters.shift()!;
      waiter.cleanup();
      this.activeCount += 1;
      waiter.grant(reader);
    }
  }

  async run<T>(
    perform: (reader: WorkspaceReadProcess) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) {
      throw signal.reason ?? new Error("Aborted");
    }

    const epoch = this.drainEpoch;
    let reader: WorkspaceReadProcess | null = null;

    if (this.activeCount < this.activeLimit) {
      reader = this.acquireOrReserve();

      if (reader !== null) {
        this.activeCount += 1;
      }
    }

    if (reader === null) {
      reader = await this.waitForSlot(signal);
    }

    try {
      return await perform(reader);
    } finally {
      if (epoch !== this.drainEpoch) {
        this.activeCount = Math.max(0, this.activeCount - 1);
        void reader.dispose();
      } else {
        const nextWaiter = this.waiters.shift();

        if (nextWaiter !== undefined) {
          if (reader.isReusable()) {
            nextWaiter.cleanup();
            reader.setReferenced(true);
            nextWaiter.grant(reader);
          } else {
            this.activeCount = Math.max(0, this.activeCount - 1);
            this.waiters.unshift(nextWaiter);
            void reader.dispose();
          }
        } else {
          this.activeCount = Math.max(0, this.activeCount - 1);
          this.release(reader);
        }
      }
    }
  }

  private waitForSlot(signal?: AbortSignal): Promise<WorkspaceReadProcess> {
    return new Promise((resolve, reject) => {
      const waiter: ReaderWaiter = {
        grant: resolve,
        reject,
        cleanup: () => {
          signal?.removeEventListener("abort", onAbort);
        },
      };

      const onAbort = () => {
        const index = this.waiters.indexOf(waiter);

        if (index !== -1) this.waiters.splice(index, 1);
        waiter.cleanup();
        reject(
          signal?.reason instanceof Error
            ? signal.reason
            : new Error("Workspace read aborted"),
        );
      };

      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiters.push(waiter);
    });
  }

  async drain(): Promise<void> {
    this.drainEpoch += 1;
    this.clearStandbyIdleTimer();

    for (const waiter of this.waiters.splice(0)) {
      waiter.cleanup();
      waiter.reject(new Error("Filesystem reader pool drained"));
    }

    const readers = this.idle.splice(0);
    const chunkReaders = new Set(this.chunkReaders);
    this.chunkReaders.clear();

    if (this.standby) chunkReaders.add(this.standby);
    this.standby = null;

    await Promise.all([
      ...Array.from(chunkReaders, (reader) => reader.dispose()),
      ...readers.map(({ process, timer }) => {
        clearTimeout(timer);

        return process.dispose();
      }),
    ]);
  }

  private acquireOrReserve(): WorkspaceReadProcess | null {
    for (let entry = this.idle.pop(); entry; entry = this.idle.pop()) {
      clearTimeout(entry.timer);

      if (entry.process.isReusable()) {
        entry.process.setReferenced(true);

        return entry.process;
      }

      void entry.process.dispose();
    }

    const releaseSlot = readonlyProcessLimiter.tryReserve();

    if (releaseSlot === null) {
      if (
        readonlyProcessLimiter.evictIdle(this.readonlyParticipant) === undefined
      ) {
        this.evictIdleProcess();
      }

      return null;
    }

    return new WorkspaceReadProcess(() => undefined, {
      onSlotReleased: releaseSlot,
    });
  }

  private release(reader: WorkspaceReadProcess): void {
    const standbyIdle =
      this.standby &&
      !this.standby.isStopped() &&
      !this.chunkReaders.has(this.standby)
        ? 1
        : 0;

    if (
      !reader.isReusable() ||
      this.idle.length + standbyIdle >= this.idleLimit ||
      readonlyProcessLimiter.hasOtherWaiters(this.readonlyParticipant)
    ) {
      void reader.dispose();

      return;
    }

    reader.setReferenced(false);

    const entry: IdleReader = {
      process: reader,
      timer: setTimeout(() => {
        const index = this.idle.indexOf(entry);

        if (index === -1) return;

        this.idle.splice(index, 1);
        void reader.dispose();
      }, IDLE_TIMEOUT_MS),
    };

    entry.timer.unref();
    this.idle.push(entry);
  }

  private clearStandbyIdleTimer(): void {
    if (this.standbyIdleTimer !== null) {
      clearTimeout(this.standbyIdleTimer);
      this.standbyIdleTimer = null;
    }
  }

  private scheduleStandbyIdleTimer(reader: WorkspaceReadProcess): void {
    this.clearStandbyIdleTimer();

    if (
      this.standby !== reader ||
      this.chunkReaders.has(reader) ||
      reader.pendingCount > 0
    ) {
      return;
    }

    this.standbyIdleTimer = setTimeout(() => {
      this.standbyIdleTimer = null;

      if (
        this.standby !== reader ||
        this.chunkReaders.has(reader) ||
        reader.pendingCount > 0
      ) {
        return;
      }

      this.standby = null;
      void reader.dispose();
    }, STANDBY_IDLE_TIMEOUT_MS);
    this.standbyIdleTimer.unref();
  }
}

const READER_POOL_IDLE_LIMIT = 1;

const filesystemReaders = new FilesystemReaderPool(READER_POOL_IDLE_LIMIT);

export function startFileChunkReader(): void {
  filesystemReaders.start();
}

export function drainIsolatedFilesystemReaders(): Promise<void> {
  return filesystemReaders.drain();
}

const inFlightWorkspaceStatus = new Map<
  string,
  Promise<HostDaemonOnlineRpcResultForCommand<CommandOf<"workspace.status">>>
>();

function workspaceStatusDedupeKey(
  command: CommandOf<"workspace.status">,
  shellPath: string | undefined,
): string {
  return [
    path.resolve(command.workspaceContext.workspacePath),
    command.mergeBaseBranch ?? "",
    String(command.maxFiles),
    String(command.maxUntrackedLineStatFiles),
    String(command.maxUntrackedLineStatBytes),
    shellPath ?? "",
  ].join("\0");
}

export function readIsolatedFilesystemCommand<
  TCommand extends ReadonlyFilesystemCommand,
>(
  command: TCommand,
  options: { shellPath?: string; signal?: AbortSignal } = {},
): Promise<HostDaemonOnlineRpcResultForCommand<TCommand>> {
  const perform = async (reader: WorkspaceReadProcess) => {
    const response = await reader.request(
      {
        kind: "rpc",
        command,
        ...(options.shellPath === undefined
          ? {}
          : { shellPath: options.shellPath }),
      },
      options.signal,
    );

    if (response.kind !== "rpc")
      throw new Error("Workspace reader returned the wrong result");

    return parseHostDaemonOnlineRpcResultForCommand(command, response.result);
  };

  if (command.type === "workspace.status" && options.signal === undefined) {
    const dedupeKey = workspaceStatusDedupeKey(command, options.shellPath);
    const existing = inFlightWorkspaceStatus.get(dedupeKey);

    if (existing !== undefined) {
      return existing as Promise<HostDaemonOnlineRpcResultForCommand<TCommand>>;
    }

    const request: Promise<
      HostDaemonOnlineRpcResultForCommand<CommandOf<"workspace.status">>
    > = filesystemReaders
      .run(async (reader) => {
        const response = await reader.request(
          {
            kind: "rpc",
            command,
            ...(options.shellPath === undefined
              ? {}
              : { shellPath: options.shellPath }),
          },
          options.signal,
        );

        if (response.kind !== "rpc")
          throw new Error("Workspace reader returned the wrong result");

        return parseHostDaemonOnlineRpcResultForCommand(
          command,
          response.result,
        );
      })
      .finally(() => {
        if (inFlightWorkspaceStatus.get(dedupeKey) === request) {
          inFlightWorkspaceStatus.delete(dedupeKey);
        }
      });

    inFlightWorkspaceStatus.set(dedupeKey, request);

    return request as Promise<HostDaemonOnlineRpcResultForCommand<TCommand>>;
  }

  if (
    (command.type !== "host.read_file_chunk" &&
      command.type !== "host.read_image_thumbnail") ||
    options.signal !== undefined
  )
    return filesystemReaders.run(perform, options.signal);

  return filesystemReaders.runChunk(perform);
}

export function readIsolatedReadonlyGitCommand<
  TCommand extends Extract<
    FilesystemMutationCommand,
    { type: "host.inspect_git_source" | "host.list_branch_options" }
  >,
>(
  command: TCommand,
  options: { dataDir: string; shellPath?: string; signal?: AbortSignal },
): Promise<HostDaemonOnlineRpcResultForCommand<TCommand>> {
  return filesystemReaders.run(async (reader) => {
    const response = await reader.request(
      {
        kind: "mutate",
        command,
        dataDir: options.dataDir,
        ...(options.shellPath === undefined
          ? {}
          : { shellPath: options.shellPath }),
      },
      options.signal,
    );

    if (response.kind !== "mutate")
      throw new Error("Workspace reader returned the wrong result");

    return parseHostDaemonOnlineRpcResultForCommand(command, response.result);
  }, options.signal);
}

export function canAccessIsolatedPath(
  path: string,
  signal?: AbortSignal,
): Promise<boolean> {
  return filesystemReaders.run(async (reader) => {
    const response = await reader.request({ kind: "access", path }, signal);

    if (response.kind !== "access")
      throw new Error("Workspace reader returned the wrong result");

    return response.accessible;
  }, signal);
}

function mutatingReader(): WorkspaceReadProcess {
  return new WorkspaceReadProcess(() => undefined, { mutating: true });
}

export class IsolatedFilesystemMutator {
  private reader = mutatingReader();
  private readerActive = 0;
  private readerIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(private readonly options: { dataDir: string }) {}

  private clearReaderIdleTimer(): void {
    if (this.readerIdleTimer !== null) {
      clearTimeout(this.readerIdleTimer);
      this.readerIdleTimer = null;
    }
  }

  private scheduleReaderIdleTimer(reader: WorkspaceReadProcess): void {
    this.clearReaderIdleTimer();

    if (this.stopped || this.reader !== reader || this.readerActive > 0) {
      return;
    }

    this.readerIdleTimer = setTimeout(() => {
      this.readerIdleTimer = null;

      if (this.stopped || this.reader !== reader || this.readerActive > 0) {
        return;
      }

      if (!reader.isStopped()) {
        void reader.dispose();
      }
    }, IDLE_TIMEOUT_MS);
    this.readerIdleTimer.unref();
  }

  private async mutate(
    command: FilesystemMutationCommand,
    options: { shellPath?: string },
  ): Promise<unknown> {
    if (this.stopped)
      throw new ExpectedCommandDispatchError(
        "filesystem_mutator_stopped",
        "Filesystem mutator is stopped",
      );

    this.clearReaderIdleTimer();

    if (this.reader.isStopped()) this.reader = mutatingReader();
    this.readerActive += 1;

    const activeReader = this.reader;

    try {
      const response = await activeReader.request({
        kind: "mutate",
        command,
        dataDir: this.options.dataDir,
        ...options,
      });

      if (response.kind !== "mutate")
        throw new Error("Filesystem mutator returned the wrong result");

      return response.result;
    } finally {
      this.readerActive = Math.max(0, this.readerActive - 1);

      if (this.readerActive === 0) {
        this.scheduleReaderIdleTimer(activeReader);
      }
    }
  }

  async execute<
    TCommand extends Exclude<
      FilesystemMutationCommand,
      { type: "skill.replace_directory" }
    >,
  >(
    command: TCommand,
    options: { shellPath?: string } = {},
  ): Promise<HostDaemonOnlineRpcResultForCommand<TCommand>> {
    return parseHostDaemonOnlineRpcResultForCommand(
      command,
      await this.mutate(command, options),
    );
  }

  async replaceDirectory(
    args: Omit<
      Extract<FilesystemMutationCommand, { type: "skill.replace_directory" }>,
      "type"
    >,
  ): Promise<void> {
    directoryReplacementResultSchema.parse(
      await this.mutate({ type: "skill.replace_directory", ...args }, {}),
    );
  }

  async dispose(): Promise<void> {
    this.stopped = true;
    this.clearReaderIdleTimer();
    await this.reader.dispose();
  }
}
