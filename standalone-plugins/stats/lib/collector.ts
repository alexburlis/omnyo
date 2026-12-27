import type { PluginApi } from "@omnyo/plugin-sdk";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  CHANGED,
  assertNever,
  type ActiveCohort,
  type Cohort,
  type CommitPart,
  type CounterUsage,
  type FoldLedger,
  type Health,
  type Report,
  type ReportInput,
  type RoleProbeStatus,
  type Summary,
  type TurnScope,
} from "../contract.ts";
import {
  encodeStateV2,
  fold,
  initialState,
  parseStateV2,
  type EventRow,
  type State,
  type Thread,
} from "./fold.ts";
import { StatsStore } from "./store.ts";

const types: readonly [EventRow["type"], ...EventRow["type"][]] = [
  "client/turn/requested",
  "turn/input/accepted",
  "turn/started",
  "turn/completed",
  "thread/tokenUsage/updated",
  "thread/compacted",
  "thread/context/cleared",
  "provider/modelFallback",
  "item/started",
  "item/completed",
  "item/backgroundTask/completed",
  "system/interaction/lifecycle",
  "thread/contextWindowUsage/updated",
];

const threadLifecycleEvents: readonly (
  | "thread.created"
  | "thread.active"
  | "thread.idle"
  | "thread.failed"
  | "thread.archived"
  | "thread.unarchived"
)[] = [
  "thread.created",
  "thread.active",
  "thread.idle",
  "thread.failed",
  "thread.archived",
  "thread.unarchived",
];

const poolSchema = z.object({
  accounts: z.array(
    z.object({ id: z.string(), label: z.string().nullable(), provider: z.string() }),
  ),
});

const errorStatus = z.object({ status: z.number() });

type ListThread = Awaited<ReturnType<PluginApi["sdk"]["threads"]["list"]>>[number];

interface Acknowledgment {
  done: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
}

interface Pending {
  thread: Thread | ListThread | null;
  target: number;
  fresh: boolean;
  acknowledgments: Acknowledgment[];
}

interface Live {
  cohort: Cohort;
  chats: number;
  native: number;
}

type InventoryState =
  | { kind: "scanning_active"; generation: number; offset: number; liveReady: boolean }
  | { kind: "scanning_archived"; generation: number; offset: number }
  | { kind: "complete"; rescanRequested: boolean };

type WorkerActivity = "maintenance" | "discovering" | "reading" | "loop";

type WorkerState =
  | { kind: "idle" }
  | { kind: "initializing"; run: Promise<void> }
  | {
      kind: "working";
      run: Promise<void>;
      activity: WorkerActivity;
      reading: { id: string; pending: Pending } | null;
    }
  | { kind: "waiting"; run: Promise<void>; wake: () => void }
  | { kind: "failed"; error: string }
  | { kind: "disposed" };

type AccountRosterState =
  | { kind: "unread" }
  | { kind: "disabled" }
  | { kind: "connected"; accounts: Health["accounts"] }
  | { kind: "unavailable" };

function rosterText(roster: AccountRosterState): string {
  switch (roster.kind) {
    case "unread":
      return "Account roster has not been read. Usage-to-account mapping is unavailable.";

    case "disabled":
      return "Account Pooler is not enabled. Usage is not attributed to accounts; token attribution is Unknown.";

    case "connected":
      return "Account Pooler connected. Its current API provides no usage-to-account mapping; token attribution is Unknown.";

    case "unavailable":
      return "Account Pooler roster unavailable. No usage-to-account mapping is exposed; token attribution is Unknown.";

    default:
      return assertNever(roster);
  }
}

function rosterAccounts(roster: AccountRosterState): Health["accounts"] {
  switch (roster.kind) {
    case "connected":
      return roster.accounts;

    case "unread":
    case "disabled":
    case "unavailable":
      return [];

    default:
      return assertNever(roster);
  }
}

function spawnRole(row: EventRow, createdAt: number): Cohort["chatRole"] {
  if (
    row.type !== "client/turn/requested" ||
    row.createdAt < createdAt ||
    row.data.source !== "spawn" ||
    row.data.target.kind !== "thread-start"
  )
    return "unknown";

  if (row.data.initiator === "agent" && row.data.senderThreadId !== null) return "subagent";

  if (row.data.initiator === "user" && row.data.senderThreadId === null) return "main";

  return "unknown";
}

function resolveAll(acknowledgments: readonly Acknowledgment[]): void {
  for (const ack of acknowledgments) ack.resolve();
}

function rejectAll(acknowledgments: readonly Acknowledgment[], error: Error): void {
  for (const ack of acknowledgments) ack.reject(error);
}

export class Collector {
  readonly store: StatsStore;
  private readonly lifetime = new AbortController();
  private readonly pending = new Map<string, Pending>();
  private readonly live = new Map<string, Live>();
  private readonly hostNames = new Map<string, string>();
  private readonly projectNames = new Map<string, string>();
  private readonly environments = new Map<string, string>();
  private inventoryGeneration = 1;
  private overflowedGeneration: number | null = null;
  private inventory: InventoryState = {
    kind: "scanning_active",
    generation: 1,
    offset: 0,
    liveReady: false,
  };
  private worker: WorkerState = { kind: "idle" };
  private accountRoster: AccountRosterState = { kind: "unread" };
  private coveredFrom = Date.now();
  private lastMaintenanceAt: number | null = null;
  private maintenancePending = false;
  private lastSignalAt = 0;
  private sourcePages = 0;
  private sourceEvents = 0;
  private lastPageMs = 0;
  private readonly readErrors = new Map<string, string>();
  private readonly deleted = new Set<string>();
  private readonly touchFingerprints = new Map<string, string>();

  constructor(private readonly api: PluginApi) {
    this.store = new StatsStore(api);
    api.events.on(
      "experimental_thread.events",
      ({ thread, sequence }) => {
        this.updateLive(thread);

        return this.enqueue(thread.id, thread, sequence, true);
      },
      {
        experimental_eventTypes: [...types, "item/backgroundTask/progress", "thread/name/updated"],
      },
    );

    for (const event of threadLifecycleEvents) {
      api.events.on(event, ({ thread }) => {
        this.updateLive(thread);

        return this.enqueue(thread.id, thread, 0, true);
      });
    }

    api.events.on("thread.deleted", ({ thread }) => {
      if (this.worker.kind === "disposed") return;
      this.flushConcurrency();
      this.live.delete(thread.id);
      this.publishLive();
      this.deleted.add(thread.id);

      if (this.deleted.size > 1024) {
        const first = this.deleted.values().next().value;

        if (first !== undefined) this.deleted.delete(first);
      }

      const queued = this.pending.get(thread.id);

      if (queued) {
        resolveAll(queued.acknowledgments);
        this.pending.delete(thread.id);
      }

      if (this.worker.kind === "working" && this.worker.reading?.id === thread.id)
        resolveAll(this.worker.reading.pending.acknowledgments);
      this.readErrors.delete(thread.id);
      this.store.markDeleted(thread.id);
      this.store.markComplete(thread.id);
      this.changed(true);
    });
    api.onDispose(async () => {
      this.lifetime.abort();
      const previousWorker = this.worker;
      this.worker = { kind: "disposed" };

      const error = new Error(
        "Stats collector was disposed before its queued history read finished",
      );

      for (const pending of this.pending.values()) rejectAll(pending.acknowledgments, error);

      if (previousWorker.kind === "working" && previousWorker.reading)
        rejectAll(previousWorker.reading.pending.acknowledgments, error);
      this.pending.clear();

      if (previousWorker.kind === "waiting") previousWorker.wake();

      if (
        previousWorker.kind === "initializing" ||
        previousWorker.kind === "working" ||
        previousWorker.kind === "waiting"
      ) {
        try {
          await previousWorker.run;
        } catch {
          if (!this.lifetime.signal.aborted)
            throw new Error("Stats collector stopped unexpectedly");
        }
      }
    });
  }

  private isDisposed(): boolean {
    return this.worker.kind === "disposed";
  }

  private isLiveReady(): boolean {
    switch (this.inventory.kind) {
      case "scanning_active":
        return this.inventory.liveReady;

      case "scanning_archived":
      case "complete":
        return true;

      default:
        return assertNever(this.inventory);
    }
  }

  private markRescanNeeded(): void {
    switch (this.inventory.kind) {
      case "complete":
        this.inventory = { kind: "complete", rescanRequested: true };
        break;

      case "scanning_active":
      case "scanning_archived":
        this.overflowedGeneration = this.inventory.generation;
        break;

      default:
        assertNever(this.inventory);
    }
  }

  private setWorking(
    activity: WorkerActivity,
    reading: { id: string; pending: Pending } | null,
  ): void {
    switch (this.worker.kind) {
      case "initializing":
      case "working":
      case "waiting":
        this.worker = { kind: "working", run: this.worker.run, activity, reading };
        break;

      case "idle":
      case "failed":
      case "disposed":
        break;

      default:
        assertNever(this.worker);
    }
  }

  private changed(force = false, live = false): void {
    if (this.lifetime.signal.aborted || this.worker.kind === "disposed") return;
    const now = Date.now();

    if (!force && now - this.lastSignalAt < 1000) return;
    this.lastSignalAt = now;
    this.api.realtime.publish(CHANGED, { asOf: now, live, data: !live });
  }

  private acknowledgment(): Acknowledgment {
    let resolve = () => {};

    let reject = (_error: Error) => {};

    const done = new Promise<void>((complete, fail) => {
      resolve = complete;
      reject = fail;
    });

    void done.catch(() => {
      if (!this.lifetime.signal.aborted)
        this.api.log.warn("Stats queued history read failed; its saved cursor was preserved.");
    });

    return { done, resolve, reject };
  }

  private enqueue(
    id: string,
    thread: Pending["thread"],
    target: number,
    fresh: boolean,
  ): Promise<void> {
    if (this.worker.kind === "disposed") {
      const ack = this.acknowledgment();
      ack.reject(new Error("Stats collector was disposed before queuing history read"));

      return ack.done;
    }

    const previous = this.pending.get(id);

    if (!previous && this.pending.size >= 1000) {
      this.markRescanNeeded();
      const ack = this.acknowledgment();
      ack.reject(new Error("Stats history queue is full; reconciliation remains queued"));

      return ack.done;
    }

    const ack = this.acknowledgment();

    this.pending.set(id, {
      thread: thread ?? previous?.thread ?? null,
      target: Math.max(target, previous?.target ?? 0),
      fresh: fresh || (previous?.fresh ?? false),
      acknowledgments: previous ? [...previous.acknowledgments, ack] : [ack],
    });

    if (this.worker.kind === "waiting") this.worker.wake();

    return ack.done;
  }

  private requeueContinuation(id: string, thread: Thread | ListThread, pending: Pending): void {
    if (this.worker.kind === "disposed") {
      rejectAll(pending.acknowledgments, new Error("Stats collector was disposed"));

      return;
    }

    const previous = this.pending.get(id);

    if (!previous && this.pending.size >= 1000) {
      this.markRescanNeeded();
      rejectAll(
        pending.acknowledgments,
        new Error("Stats history queue is full; reconciliation remains queued"),
      );

      return;
    }

    this.pending.set(id, {
      thread: previous?.thread ?? thread,
      target: Math.max(pending.target, previous?.target ?? 0),
      fresh: pending.fresh || (previous?.fresh ?? false),
      acknowledgments: previous
        ? [...pending.acknowledgments, ...previous.acknowledgments]
        : [...pending.acknowledgments],
    });

    if (this.worker.kind === "waiting") this.worker.wake();
  }

  private parseState(id: string, cohort: Cohort): State {
    const cursor = this.store.cursor(id);

    if (!cursor.state) return initialState(cohort);
    const state = parseStateV2(cursor.state);
    state.cohort = {
      ...state.cohort,
      machine: cohort.machine,
      project: cohort.project,
      chat: id,
      provider: cohort.provider,
      chatRole: cohort.chatRole,
    };

    if (state.turn) {
      const turnAttributed =
        state.turn.kind === "measuring" ||
        state.turn.cohort.agentRole !== "unknown" ||
        state.turn.cohort.model !== "" ||
        state.turn.cohort.effort !== "" ||
        state.turn.cohort.mode !== "";

      state.turn.cohort = {
        ...state.turn.cohort,
        machine: cohort.machine,
        project: cohort.project,
        chatRole: cohort.chatRole,
        agentRole: turnAttributed ? cohort.chatRole : state.turn.cohort.agentRole,
      };
    }

    return state;
  }

  private cohort(thread: Thread | ListThread): Cohort {
    const machine =
      "environmentHostId" in thread
        ? (thread.environmentHostId ?? "")
        : (this.environments.get(thread.environmentId ?? "") ?? "");

    return {
      machine,
      project: thread.projectId,
      chat: thread.id,
      provider: thread.providerId,
      model: "",
      effort: "",
      mode: "",
      account: "",
      chatRole: this.chatRole(thread),
      agentRole: "unknown",
    };
  }

  private chatRole(thread: Thread | ListThread): Cohort["chatRole"] {
    const known = this.metadataRole(thread);

    return known === "unknown" ? this.store.chatRole(thread.id).chatRole : known;
  }

  private metadataRole(thread: Thread | ListThread): Cohort["chatRole"] {
    if (
      !("parentThreadId" in thread) ||
      !("lifecycleOwnerThreadId" in thread) ||
      !("originKind" in thread)
    )
      return "unknown";

    if (thread.lifecycleOwnerThreadId) return "subagent";

    if (thread.originKind === "fork") return "main";

    return thread.parentThreadId ? "unknown" : "main";
  }

  private touch(
    thread: Thread | ListThread,
    cohort: Cohort,
    roleProbeStatus?: RoleProbeStatus,
  ): void {
    const title = thread.title ?? thread.titleFallback ?? thread.id;
    const machineName = this.hostNames.get(cohort.machine) ?? cohort.machine;
    const projectName = this.projectNames.get(cohort.project) ?? cohort.project;
    const deleted = thread.deletedAt !== null;
    const archived = thread.archivedAt !== null;
    const fingerprint = `${title}\0${machineName}\0${projectName}\0${deleted ? 1 : 0}\0${archived ? 1 : 0}\0${cohort.chatRole}\0${roleProbeStatus ?? ""}`;

    if (this.touchFingerprints.get(thread.id) === fingerprint) {
      return;
    }

    this.store.touchChat({
      id: thread.id,
      title,
      machineName,
      projectName,
      deleted,
      archived,
      chatRole: cohort.chatRole,
      roleProbeStatus,
    });

    if (this.touchFingerprints.has(thread.id)) {
      this.touchFingerprints.delete(thread.id);
    } else if (this.touchFingerprints.size >= 2_000) {
      const oldest = this.touchFingerprints.keys().next().value;

      if (oldest !== undefined) this.touchFingerprints.delete(oldest);
    }

    this.touchFingerprints.set(thread.id, fingerprint);
  }

  private updateLive(thread: Thread | ListThread, knownCohort?: Cohort): void {
    if (this.worker.kind === "disposed") return;

    const chats =
      thread.status === "active" && thread.archivedAt === null && thread.deletedAt === null ? 1 : 0;

    const native =
      thread.archivedAt === null && thread.deletedAt === null
        ? "activity" in thread
          ? thread.activity.activeBackgroundAgentCount
          : thread.activeBackgroundAgentCount
        : 0;

    const previous = this.live.get(thread.id);
    let cohort = knownCohort ?? previous?.cohort ?? this.cohort(thread);

    if (!knownCohort && !previous) {
      const cursor = this.store.cursor(thread.id);

      if (cursor.state) cohort = parseStateV2(cursor.state).cohort;
    }

    cohort = { ...cohort, chatRole: this.chatRole(thread) };

    this.touch(thread, cohort);

    if (
      previous?.chats === chats &&
      previous?.native === native &&
      JSON.stringify(previous?.cohort) === JSON.stringify(cohort)
    )
      return;
    this.flushConcurrency();

    if (chats + native > 0) this.live.set(thread.id, { cohort, chats, native });
    else this.live.delete(thread.id);
    this.publishLive();
    this.changed(true, true);
  }

  private active(): ActiveCohort[] {
    const subagentRole: Cohort["agentRole"] = "subagent";

    return [...this.live.values()].flatMap((value) => [
      { cohort: { ...value.cohort, agentRole: value.cohort.chatRole }, count: value.chats },
      {
        cohort: {
          ...value.cohort,
          model: "",
          effort: "",
          mode: "",
          agentRole: subagentRole,
        },
        count: value.native,
      },
    ]);
  }

  private flushConcurrency(): void {
    const now = Date.now();

    if (this.isLiveReady()) this.store.recordConcurrency(now, this.active(), this.coveredFrom);
    this.coveredFrom = now;
  }

  private publishLive(): void {
    const now = Date.now();
    this.store.recordConcurrency(now, this.active(), now);
  }

  summary(): Summary {
    let chats = 0;
    let native = 0;
    const roles = { main: 0, subagent: 0, unknown: 0 };

    for (const value of this.live.values()) {
      chats += value.chats;
      native += value.native;
      roles[value.cohort.chatRole] += value.chats;
    }

    return this.store.summary(Date.now(), chats + native, chats, native, this.isLiveReady(), roles);
  }

  health(): Health {
    const stored = this.store.health();
    const workerError = this.worker.kind === "failed" ? this.worker.error : null;

    return {
      ...stored,
      queueDepth: this.pending.size,
      indexing:
        this.inventory.kind !== "complete" ||
        this.worker.kind === "working" ||
        this.pending.size > 0,
      error:
        this.readErrors.values().next().value ??
        workerError ??
        (stored.roleReadFailures > 0
          ? `Could not resolve ${stored.roleReadFailures} chat roles. Refresh to retry; token collection continues.`
          : null),
      accountState: rosterText(this.accountRoster),
      accounts: rosterAccounts(this.accountRoster),
      lastMaintenanceAt: this.lastMaintenanceAt,
      sourcePages: this.sourcePages,
      sourceEvents: this.sourceEvents,
      lastPageMs: this.lastPageMs,
    };
  }

  report(input: ReportInput): Report {
    return this.store.report(input, this.summary(), this.health());
  }

  refresh(): void {
    if (this.worker.kind === "disposed") return;
    this.store.retryRoleFailures();
    this.inventoryGeneration += 1;
    this.overflowedGeneration = null;
    this.inventory = {
      kind: "scanning_active",
      generation: this.inventoryGeneration,
      offset: 0,
      liveReady: this.isLiveReady(),
    };

    if (this.worker.kind === "waiting") this.worker.wake();
  }

  private async metadata(signal: AbortSignal): Promise<void> {
    const results = await Promise.allSettled([
      this.api.sdk.hosts.list({ signal }),
      this.api.sdk.projects.list({ includePersonal: true, signal }),
    ]);

    if (results[0].status === "fulfilled")
      for (const host of results[0].value) this.hostNames.set(host.id, host.name);

    if (results[1].status === "fulfilled")
      for (const project of results[1].value) this.projectNames.set(project.id, project.name);

    for (const result of results)
      if (result.status === "rejected")
        this.api.log.warn(
          "Stats could not resolve a dimension label; stored IDs remain available.",
        );

    try {
      const { plugins } = await this.api.sdk.plugins.list({ signal });

      if (!plugins.some((plugin) => plugin.id === "account-pool" && plugin.enabled)) {
        this.accountRoster = { kind: "disabled" };

        return;
      }

      const status = await this.api.sdk.plugins.callRpc({
        pluginId: "account-pool",
        method: "status.get",
        input: null,
        outputSchema: poolSchema,
      });

      this.accountRoster = {
        kind: "connected",
        accounts: status.accounts.map((account) => ({
          id: account.id,
          label: account.label ?? account.id,
          provider: account.provider,
        })),
      };
    } catch {
      this.accountRoster = { kind: "unavailable" };
      this.api.log.warn("Stats account roster read failed; no account attribution was inferred.");
    }
  }

  private async discover(signal: AbortSignal): Promise<void> {
    const snapshot = this.inventory;

    if (snapshot.kind === "complete") return;
    const archived = snapshot.kind === "scanning_archived";

    const page = await this.api.sdk.threads.list({
      archived,
      includeHidden: true,
      limit: 100,
      offset: snapshot.offset,
      signal,
    });

    if (
      this.isDisposed() ||
      signal.aborted ||
      this.inventory.kind !== snapshot.kind ||
      this.inventory.generation !== snapshot.generation ||
      this.inventory.offset !== snapshot.offset
    )
      return;

    for (const thread of page) {
      if (this.isDisposed()) return;

      if (thread.environmentId && "environmentHostId" in thread && thread.environmentHostId)
        this.environments.set(thread.environmentId, thread.environmentHostId);

      if (this.environments.size > 512) {
        const oldest = this.environments.keys().next().value;

        if (oldest !== undefined) this.environments.delete(oldest);
      }

      this.updateLive(thread, this.live.get(thread.id)?.cohort ?? undefined);
      void this.enqueue(thread.id, thread, 0, false);
    }

    if (
      this.inventory.kind !== snapshot.kind ||
      this.inventory.generation !== snapshot.generation ||
      this.inventory.offset !== snapshot.offset
    )
      return;

    if (page.length >= 100) {
      this.inventory = { ...snapshot, offset: snapshot.offset + page.length };

      return;
    }

    if (snapshot.kind === "scanning_active") {
      if (!snapshot.liveReady) this.coveredFrom = Date.now();
      this.inventory = {
        kind: "scanning_archived",
        generation: snapshot.generation,
        offset: 0,
      };
      this.publishLive();
    } else {
      this.inventory = {
        kind: "complete",
        rescanRequested: this.overflowedGeneration === snapshot.generation,
      };
      this.changed(true);
    }
  }

  private async page(id: string, pending: Pending, signal: AbortSignal): Promise<boolean> {
    let thread = pending.thread;

    if (!thread) thread = await this.api.sdk.threads.get({ threadId: id, signal });

    if (
      thread.environmentId &&
      !this.environments.has(thread.environmentId) &&
      !("environmentHostId" in thread)
    ) {
      const environment = await this.api.sdk.environments.get({
        environmentId: thread.environmentId,
        signal,
      });

      this.environments.set(thread.environmentId, environment.hostId);

      if (this.environments.size > 512) {
        const oldest = this.environments.keys().next().value;

        if (oldest !== undefined) this.environments.delete(oldest);
      }
    }

    let cohort = this.cohort(thread);

    if (!this.deleted.has(id)) this.touch(thread, cohort);

    if (
      this.metadataRole(thread) === "unknown" &&
      this.store.chatRole(id).roleProbeStatus === "unchecked"
    ) {
      let roleProbeStatus: RoleProbeStatus = "checked";

      try {
        const requests = await this.api.sdk.threads.events.list({
          threadId: id,
          afterSeq: "0",
          limit: "1",
          order: "asc",
          types: ["client/turn/requested"],
          signal,
        });

        this.sourcePages += 1;
        this.sourceEvents += requests.length;
        const role = requests[0] ? spawnRole(requests[0], thread.createdAt) : "unknown";
        cohort = { ...cohort, chatRole: role };
      } catch (error) {
        if (signal.aborted) throw error;

        if (errorStatus.safeParse(error).data?.status !== 404) {
          roleProbeStatus = "failed";
          this.api.log.warn(
            `Stats could not read spawn provenance for ${id}; its role remains Unknown.`,
          );
        }
      }

      this.touch(thread, cohort, roleProbeStatus);

      if (!this.deleted.has(id)) this.updateLive(thread, cohort);
    }

    const cursor = this.store.cursor(id);
    const state = this.parseState(id, cohort);
    let limit = 100;
    let rows: EventRow[];
    const started = performance.now();

    for (;;) {
      try {
        rows = await this.api.sdk.threads.events.list({
          threadId: id,
          afterSeq: String(cursor.seq),
          limit: String(limit),
          order: "asc",
          types,
          signal,
        });
        break;
      } catch (error) {
        if (errorStatus.safeParse(error).data?.status === 413 && limit > 1) {
          limit = Math.max(1, Math.floor(limit / 2));
          continue;
        }

        throw error;
      }
    }

    this.sourcePages += 1;
    this.sourceEvents += rows.length;
    this.lastPageMs = performance.now() - started;
    const parts = new Map<string, CommitPart>();
    const scopes = new Map<string, TurnScope>();
    const streams = new Map<string, CounterUsage>();

    const ledger: FoldLedger = {
      scope: (turnId) => scopes.get(turnId) ?? this.store.turnScope(id, turnId),
      saveScope: (turnId, value) => {
        scopes.set(turnId, value);
      },
      stream: (key) => streams.get(key) ?? this.store.stream(id, key),
      saveStream: (key, value) => {
        streams.set(key, value);
      },
    };

    for (const row of rows) {
      if (row.seq <= cursor.seq || row.createdAt < thread.createdAt) continue;

      if (state.cohort.chatRole === "unknown" && this.metadataRole(thread) === "unknown") {
        const role = spawnRole(row, thread.createdAt);

        if (role !== "unknown") {
          state.cohort.chatRole = role;

          if (state.turn) {
            state.turn.cohort.chatRole = role;

            if (
              state.turn.kind === "measuring" ||
              state.turn.cohort.agentRole !== "unknown" ||
              state.turn.cohort.model !== "" ||
              state.turn.cohort.effort !== "" ||
              state.turn.cohort.mode !== ""
            )
              state.turn.cohort.agentRole = role;
          }

          this.touch(thread, state.cohort, "checked");

          if (!this.deleted.has(id)) this.updateLive(thread, state.cohort);
        }
      }

      fold(state, row, parts, ledger);
    }

    const seq = rows.length > 0 ? rows[rows.length - 1].seq : cursor.seq;
    const exhausted = rows.length < limit;
    this.store.commit({
      threadId: id,
      seq: exhausted ? Math.max(seq, pending.target) : seq,
      state: JSON.stringify(encodeStateV2(state)),
      parts: [...parts.values()],
      ledger: {
        scopes: [...scopes].map(([turnId, value]) => ({ turnId, value })),
        streams: [...streams].map(([key, value]) => ({ key, value })),
      },
    });
    const live = this.live.get(id);

    if (
      exhausted &&
      live &&
      !this.deleted.has(id) &&
      JSON.stringify(live.cohort) !== JSON.stringify(state.turn?.cohort ?? state.cohort)
    ) {
      this.flushConcurrency();
      this.live.set(id, { ...live, cohort: state.turn?.cohort ?? state.cohort });
      this.publishLive();
    }

    if (!exhausted) this.requeueContinuation(id, thread, pending);
    else this.store.markComplete(id);
    this.changed();

    return exhausted;
  }

  private async wait(signal: AbortSignal, ms: number): Promise<void> {
    if (
      signal.aborted ||
      this.worker.kind !== "working" ||
      this.pending.size > 0 ||
      this.inventory.kind !== "complete" ||
      this.maintenancePending
    )
      return;

    const run = this.worker.run;

    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);

        if (this.worker.kind === "waiting" && this.worker.wake === done)
          this.worker = { kind: "working", run, activity: "loop", reading: null };
        resolve();
      };

      const timer = setTimeout(done, ms);
      this.worker = { kind: "waiting", run, wake: done };
      signal.addEventListener("abort", done, { once: true });
    });
  }

  start(signal: AbortSignal): Promise<void> {
    switch (this.worker.kind) {
      case "disposed":
        return Promise.resolve();

      case "initializing":
      case "working":
      case "waiting":
        return this.worker.run;

      case "idle":
      case "failed": {
        const run = this.run(AbortSignal.any([signal, this.lifetime.signal]));
        this.worker = { kind: "initializing", run };

        return run;
      }

      default:
        return assertNever(this.worker);
    }
  }

  private async run(signal: AbortSignal): Promise<void> {
    let sinceDiscovery = 0;
    let freshPages = 0;

    try {
      await this.metadata(signal);

      if (signal.aborted || this.isDisposed()) return;
      this.setWorking("loop", null);

      while (!signal.aborted && !this.isDisposed()) {
        if (this.isLiveReady() && Date.now() - this.coveredFrom >= 15000) {
          this.flushConcurrency();
          this.changed(false, true);
        }

        if (
          this.maintenancePending ||
          this.lastMaintenanceAt === null ||
          Date.now() - this.lastMaintenanceAt > 3_600_000
        ) {
          this.setWorking("maintenance", null);
          this.maintenancePending = this.store.maintenance(Date.now());

          if (!this.maintenancePending) this.lastMaintenanceAt = Date.now();
          await delay(10, undefined, { signal });
        }

        if (
          this.inventory.kind !== "complete" &&
          (this.pending.size === 0 || sinceDiscovery >= 5) &&
          this.pending.size < 900
        ) {
          this.setWorking("discovering", null);
          await this.discover(signal);
          sinceDiscovery = 0;
        }

        const fresh = (id: string, pending: Pending): boolean => pending.fresh || this.live.has(id);

        const backlog = [...this.pending].find(([id, pending]) => !fresh(id, pending));

        const entry =
          (freshPages >= 5 ? backlog : undefined) ??
          [...this.pending].find(([id, pending]) => fresh(id, pending)) ??
          this.pending.entries().next().value;

        if (entry) {
          const [id, pending] = entry;
          freshPages = fresh(id, pending) ? freshPages + 1 : 0;
          this.pending.delete(id);
          this.setWorking("reading", { id, pending });

          try {
            const exhausted = await this.page(id, pending, signal);
            this.readErrors.delete(id);

            if (exhausted) resolveAll(pending.acknowledgments);
          } catch (error) {
            rejectAll(
              pending.acknowledgments,
              error instanceof Error ? error : new Error("Stats history read failed"),
            );

            if (signal.aborted || this.isDisposed()) break;

            if (errorStatus.safeParse(error).data?.status === 404) {
              this.flushConcurrency();
              this.store.markDeleted(id);
              this.store.markComplete(id);
              this.live.delete(id);
              this.publishLive();
              this.readErrors.delete(id);
            } else {
              this.readErrors.set(id, `Could not collect chat ${id}. Refresh to retry.`);

              if (this.readErrors.size > 1024) {
                const oldest = this.readErrors.keys().next().value;

                if (oldest !== undefined) this.readErrors.delete(oldest);
              }

              this.api.log.error(
                `Stats history read failed for ${id}; saved cursor was preserved.`,
              );
            }
          } finally {
            this.setWorking("loop", null);
          }

          sinceDiscovery += 1;
          await delay(10, undefined, { signal });
        } else {
          if (this.inventory.kind === "complete" && this.inventory.rescanRequested) {
            this.refresh();
            continue;
          }

          if (this.inventory.kind !== "complete") continue;
          this.flushConcurrency();
          this.changed(false, true);

          await this.wait(signal, this.live.size > 0 ? 15000 : 3_600_000);
        }
      }
    } catch (error) {
      if (!signal.aborted && this.worker.kind !== "disposed") {
        this.worker = {
          kind: "failed",
          error:
            "Stats collection stopped unexpectedly. The collector will retry from its saved cursor.",
        };
        throw error;
      }
    } finally {
      this.flushConcurrency();

      if (this.worker.kind !== "disposed" && this.worker.kind !== "failed")
        this.worker = { kind: "idle" };
    }
  }
}
