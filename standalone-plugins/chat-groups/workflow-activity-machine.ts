export type DiscoveryState =
  | { tag: "unknown" }
  | {
      tag: "discovering";
      epoch: number;
      previous: "unknown" | "disabled" | "enabled" | "failed";
      rediscoverQueued: boolean;
    }
  | { tag: "disabled"; epoch: number }
  | { tag: "enabled"; epoch: number }
  | { tag: "failed"; epoch: number };

export type ThreadKnowledge =
  | { tag: "unverified"; lastWorking: boolean }
  | { tag: "verified"; working: boolean }
  | { tag: "failed"; lastWorking: boolean };

export type ThreadFetch =
  | { tag: "idle"; lastCheckedAt: number }
  | { tag: "queued"; lastCheckedAt: number }
  | { tag: "in_flight"; epoch: number; revision: number; requeue: boolean };

export interface ThreadRecord {
  knowledge: ThreadKnowledge;
  fetch: ThreadFetch;
  revision: number;
}

export interface WorkflowActivitySnapshot {
  working: ReadonlySet<string>;
  uncertain: ReadonlySet<string>;
  failed: boolean;
}

export type WorkflowActivityEvent =
  | { type: "SYNC_THREADS"; ids: readonly string[]; now: number }
  | { type: "SET_ACTIVE_THREAD"; activeThreadId: string | null }
  | { type: "DISCOVER_REQUESTED" }
  | { type: "DISCOVER_SUCCEEDED"; workflowEnabled: boolean; now: number }
  | { type: "DISCOVER_FAILED" }
  | { type: "THREAD_CHANGED"; id: string; requireCheck: boolean; now: number }
  | { type: "POLL_TICK"; now: number; visible: boolean }
  | {
      type: "RPC_SUCCEEDED";
      id: string;
      epoch: number;
      revision: number;
      working: boolean;
      now: number;
    }
  | { type: "RPC_FAILED"; id: string; epoch: number; revision: number; now: number };

export type WorkflowActivityCommand =
  | { type: "DISCOVER_PLUGINS" }
  | { type: "CHECK_THREAD"; threadId: string; epoch: number; revision: number };

export interface WorkflowActivityStep {
  commands: WorkflowActivityCommand[];
  snapshotChanged: boolean;
}

const MAX_IN_FLIGHT = 6;

const FAST_POLL_MS = 4000;

const STEADY_POLL_MS = 30000;

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

function isWorkingKnowledge(knowledge: ThreadKnowledge): boolean {
  switch (knowledge.tag) {
    case "verified":
      return knowledge.working;
    case "unverified":
    case "failed":
      return knowledge.lastWorking;
    default:
      return assertNever(knowledge);
  }
}

function discoveryAllowsFetching(discovery: DiscoveryState): boolean {
  switch (discovery.tag) {
    case "enabled":
      return true;
    case "discovering":
      return discovery.previous === "enabled";
    case "unknown":
    case "disabled":
    case "failed":
      return false;
    default:
      return assertNever(discovery);
  }
}

function discoveryDisabled(discovery: DiscoveryState): boolean {
  switch (discovery.tag) {
    case "disabled":
      return true;
    case "discovering":
      return discovery.previous === "disabled";
    case "unknown":
    case "enabled":
    case "failed":
      return false;
    default:
      return assertNever(discovery);
  }
}

function discoveryEpoch(discovery: DiscoveryState): number {
  switch (discovery.tag) {
    case "unknown":
      return 0;
    case "discovering":
    case "disabled":
    case "enabled":
    case "failed":
      return discovery.epoch;
    default:
      return assertNever(discovery);
  }
}

function enqueueRecord(record: ThreadRecord): void {
  switch (record.fetch.tag) {
    case "idle":
      record.fetch = { tag: "queued", lastCheckedAt: record.fetch.lastCheckedAt };

      return;
    case "queued":
      return;
    case "in_flight":
      record.fetch = { ...record.fetch, requeue: true };

      return;
    default:
      assertNever(record.fetch);
  }
}

export class WorkflowActivityMachine {
  private discoveryState: DiscoveryState = { tag: "unknown" };
  private threads = new Map<string, ThreadRecord>();
  private activeThreadId: string | null;
  private currentWorking = new Set<string>();
  private currentUncertain = new Set<string>();
  private currentFailedIds = new Set<string>();
  private currentSnapshot: WorkflowActivitySnapshot;

  constructor(ids: readonly string[], activeThreadId: string | null) {
    this.activeThreadId = activeThreadId;

    for (const id of ids) {
      if (this.threads.has(id)) continue;
      this.threads.set(id, {
        knowledge: { tag: "unverified", lastWorking: false },
        fetch: { tag: "idle", lastCheckedAt: 0 },
        revision: 0,
      });
      this.currentUncertain.add(id);
    }

    this.currentSnapshot = {
      working: this.currentWorking,
      uncertain: this.currentUncertain,
      failed: false,
    };
  }

  get discovery(): DiscoveryState {
    return this.discoveryState;
  }

  get snapshot(): WorkflowActivitySnapshot {
    return this.currentSnapshot;
  }

  getThread(id: string): ThreadRecord | undefined {
    return this.threads.get(id);
  }

  dispatch(event: WorkflowActivityEvent): WorkflowActivityStep {
    const commands: WorkflowActivityCommand[] = [];

    switch (event.type) {
      case "SYNC_THREADS":
        this.handleSyncThreads(event.ids, commands);
        break;
      case "SET_ACTIVE_THREAD":
        this.activeThreadId = event.activeThreadId;
        break;
      case "DISCOVER_REQUESTED":
        this.requestDiscovery(commands);
        break;
      case "DISCOVER_SUCCEEDED":
        this.handleDiscoverSucceeded(event.workflowEnabled, event.now, commands);
        break;
      case "DISCOVER_FAILED":
        this.handleDiscoverFailed(commands);
        break;
      case "THREAD_CHANGED":
        this.handleThreadChanged(event.id, event.requireCheck, commands);
        break;
      case "POLL_TICK":
        this.handlePollTick(event.now, event.visible, commands);
        break;
      case "RPC_SUCCEEDED":
        this.handleRpcSettled(
          event.id,
          event.epoch,
          event.revision,
          event.now,
          { outcome: "succeeded", working: event.working },
          commands,
        );
        break;
      case "RPC_FAILED":
        this.handleRpcSettled(
          event.id,
          event.epoch,
          event.revision,
          event.now,
          { outcome: "failed" },
          commands,
        );
        break;
      default:
        assertNever(event);
    }

    const snapshotChanged = this.recomputeSnapshot();

    return { commands, snapshotChanged };
  }

  private handleSyncThreads(ids: readonly string[], commands: WorkflowActivityCommand[]): void {
    const nextIds = new Set(ids);

    for (const id of this.threads.keys()) if (!nextIds.has(id)) this.threads.delete(id);

    const isDisabled = this.discoveryState.tag === "disabled";
    const isFailed = this.discoveryState.tag === "failed";
    const canFetch = discoveryAllowsFetching(this.discoveryState);

    for (const id of nextIds) {
      if (this.threads.has(id)) continue;

      if (isDisabled)
        this.threads.set(id, {
          knowledge: { tag: "verified", working: false },
          fetch: { tag: "idle", lastCheckedAt: 0 },
          revision: 0,
        });
      else if (isFailed)
        this.threads.set(id, {
          knowledge: { tag: "failed", lastWorking: false },
          fetch: { tag: "idle", lastCheckedAt: 0 },
          revision: 0,
        });
      else if (canFetch)
        this.threads.set(id, {
          knowledge: { tag: "unverified", lastWorking: false },
          fetch: { tag: "queued", lastCheckedAt: 0 },
          revision: 0,
        });
      else
        this.threads.set(id, {
          knowledge: { tag: "unverified", lastWorking: false },
          fetch: { tag: "idle", lastCheckedAt: 0 },
          revision: 0,
        });
    }

    if (canFetch) this.drain(commands);
  }

  private requestDiscovery(commands: WorkflowActivityCommand[]): void {
    switch (this.discoveryState.tag) {
      case "discovering":
        this.discoveryState = { ...this.discoveryState, rediscoverQueued: true };

        return;
      case "unknown":
        this.discoveryState = {
          tag: "discovering",
          epoch: 0,
          previous: "unknown",
          rediscoverQueued: false,
        };
        commands.push({ type: "DISCOVER_PLUGINS" });

        return;
      case "disabled":
      case "enabled":
      case "failed":
        this.discoveryState = {
          tag: "discovering",
          epoch: this.discoveryState.epoch,
          previous: this.discoveryState.tag,
          rediscoverQueued: false,
        };
        commands.push({ type: "DISCOVER_PLUGINS" });

        return;
      default:
        assertNever(this.discoveryState);
    }
  }

  private handleDiscoverSucceeded(
    workflowEnabled: boolean,
    now: number,
    commands: WorkflowActivityCommand[],
  ): void {
    if (this.discoveryState.tag !== "discovering") return;

    const { epoch, previous, rediscoverQueued } = this.discoveryState;

    if (!workflowEnabled) {
      const nextEpoch = previous === "disabled" ? epoch : epoch + 1;

      for (const record of this.threads.values()) {
        record.knowledge = { tag: "verified", working: false };
        record.fetch = {
          tag: "idle",
          lastCheckedAt: record.fetch.tag === "in_flight" ? now : record.fetch.lastCheckedAt,
        };
      }

      if (rediscoverQueued) {
        this.discoveryState = {
          tag: "discovering",
          epoch: nextEpoch,
          previous: "disabled",
          rediscoverQueued: false,
        };
        commands.push({ type: "DISCOVER_PLUGINS" });
      } else this.discoveryState = { tag: "disabled", epoch: nextEpoch };

      return;
    }

    const nextEpoch = previous === "enabled" ? epoch : epoch + 1;
    this.discoveryState = { tag: "enabled", epoch: nextEpoch };

    for (const record of this.threads.values()) enqueueRecord(record);

    this.drain(commands);

    if (rediscoverQueued) {
      this.discoveryState = {
        tag: "discovering",
        epoch: nextEpoch,
        previous: "enabled",
        rediscoverQueued: false,
      };
      commands.push({ type: "DISCOVER_PLUGINS" });
    }
  }

  private handleDiscoverFailed(commands: WorkflowActivityCommand[]): void {
    if (this.discoveryState.tag !== "discovering") return;

    const { epoch, previous, rediscoverQueued } = this.discoveryState;
    const nextEpoch = previous === "enabled" ? epoch + 1 : epoch;

    for (const record of this.threads.values()) {
      record.knowledge = {
        tag: "failed",
        lastWorking: isWorkingKnowledge(record.knowledge),
      };
      record.fetch = {
        tag: "idle",
        lastCheckedAt: record.fetch.tag === "in_flight" ? 0 : record.fetch.lastCheckedAt,
      };
    }

    if (rediscoverQueued) {
      this.discoveryState = {
        tag: "discovering",
        epoch: nextEpoch,
        previous: "failed",
        rediscoverQueued: false,
      };
      commands.push({ type: "DISCOVER_PLUGINS" });
    } else this.discoveryState = { tag: "failed", epoch: nextEpoch };
  }

  private handleThreadChanged(
    id: string,
    requireCheck: boolean,
    commands: WorkflowActivityCommand[],
  ): void {
    if (discoveryDisabled(this.discoveryState)) return;

    const record = this.threads.get(id);

    if (record === undefined) return;

    if (requireCheck) {
      record.revision += 1;
      record.knowledge = {
        tag: "unverified",
        lastWorking: isWorkingKnowledge(record.knowledge),
      };
    }

    enqueueRecord(record);
    this.drain(commands);
  }

  private handlePollTick(now: number, visible: boolean, commands: WorkflowActivityCommand[]): void {
    if (!visible) return;

    if (this.discoveryState.tag === "unknown" || this.discoveryState.tag === "failed") {
      this.requestDiscovery(commands);

      return;
    }

    if (!discoveryAllowsFetching(this.discoveryState)) return;

    for (const record of this.threads.values()) {
      if (record.fetch.tag !== "idle") continue;

      const interval =
        isWorkingKnowledge(record.knowledge) || record.knowledge.tag === "failed"
          ? FAST_POLL_MS
          : STEADY_POLL_MS;

      if (now - record.fetch.lastCheckedAt >= interval) enqueueRecord(record);
    }

    this.drain(commands);
  }

  private handleRpcSettled(
    id: string,
    epoch: number,
    revision: number,
    now: number,
    result: { outcome: "succeeded"; working: boolean } | { outcome: "failed" },
    commands: WorkflowActivityCommand[],
  ): void {
    const record = this.threads.get(id);

    if (record === undefined || record.fetch.tag !== "in_flight") return;

    if (record.fetch.epoch !== epoch || record.fetch.revision !== revision) return;

    if (
      !discoveryAllowsFetching(this.discoveryState) ||
      discoveryEpoch(this.discoveryState) !== epoch
    ) {
      record.fetch = { tag: "idle", lastCheckedAt: now };

      return;
    }

    if (record.revision === revision)
      if (result.outcome === "succeeded")
        record.knowledge = { tag: "verified", working: result.working };
      else
        record.knowledge = {
          tag: "failed",
          lastWorking: isWorkingKnowledge(record.knowledge),
        };

    if (record.fetch.requeue) record.fetch = { tag: "queued", lastCheckedAt: now };
    else record.fetch = { tag: "idle", lastCheckedAt: now };

    this.drain(commands);
  }

  private drain(commands: WorkflowActivityCommand[]): void {
    if (!discoveryAllowsFetching(this.discoveryState)) return;

    const epoch = discoveryEpoch(this.discoveryState);
    let inFlightCount = 0;

    for (const record of this.threads.values())
      if (record.fetch.tag === "in_flight") inFlightCount += 1;

    while (inFlightCount < MAX_IN_FLIGHT) {
      let nextId: string | null = null;

      if (this.activeThreadId !== null) {
        const activeRecord = this.threads.get(this.activeThreadId);

        if (activeRecord !== undefined && activeRecord.fetch.tag === "queued")
          nextId = this.activeThreadId;
      }

      if (nextId === null)
        for (const [id, record] of this.threads)
          if (record.fetch.tag === "queued") {
            nextId = id;
            break;
          }

      if (nextId === null) break;

      const nextRecord = this.threads.get(nextId);

      if (nextRecord === undefined) break;

      nextRecord.fetch = {
        tag: "in_flight",
        epoch,
        revision: nextRecord.revision,
        requeue: false,
      };
      inFlightCount += 1;
      commands.push({
        type: "CHECK_THREAD",
        threadId: nextId,
        epoch,
        revision: nextRecord.revision,
      });
    }
  }

  private recomputeSnapshot(): boolean {
    let workingMatches = 0;
    let uncertainMatches = 0;
    let failedMatches = 0;
    let dirty = false;

    for (const [id, record] of this.threads) {
      const working = isWorkingKnowledge(record.knowledge);
      const uncertain = record.knowledge.tag !== "verified";
      const failed = record.knowledge.tag === "failed";

      if (working) {
        workingMatches += 1;

        if (!this.currentWorking.has(id)) dirty = true;
      }

      if (uncertain) {
        uncertainMatches += 1;

        if (!this.currentUncertain.has(id)) dirty = true;
      }

      if (failed) {
        failedMatches += 1;

        if (!this.currentFailedIds.has(id)) dirty = true;
      }
    }

    if (
      !dirty &&
      workingMatches === this.currentWorking.size &&
      uncertainMatches === this.currentUncertain.size &&
      failedMatches === this.currentFailedIds.size
    )
      return false;

    const nextWorking = new Set<string>();
    const nextUncertain = new Set<string>();
    const nextFailedIds = new Set<string>();

    for (const [id, record] of this.threads) {
      if (isWorkingKnowledge(record.knowledge)) nextWorking.add(id);

      if (record.knowledge.tag !== "verified") nextUncertain.add(id);

      if (record.knowledge.tag === "failed") nextFailedIds.add(id);
    }

    this.currentWorking = nextWorking;
    this.currentUncertain = nextUncertain;
    this.currentFailedIds = nextFailedIds;
    this.currentSnapshot = {
      working: nextWorking,
      uncertain: nextUncertain,
      failed: nextFailedIds.size > 0,
    };

    return true;
  }
}
