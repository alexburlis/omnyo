import { createHash } from "node:crypto";
import { audienceForThread } from "../../ws/audience.js";
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import {
  advanceThreadHistoryRewriteRevision,
  advanceThreadWorkObligationRevision,
  installedPlugins,
  listRetryingFailures,
  pendingInteractions,
  readStoredThreadWork,
  readThreadAttentionFacts,
  threadPluginMetadata,
  threadWaitConditions,
  threadWaits,
  threads,
  type DbConnection,
  type ThreadAttentionFacts,
  type ThreadConversationSequences,
} from "@omnyo/db";
import {
  isGenericFailureReason,
  pendingInteractionPayloadSchema,
  projectThreadWork,
  queuedMessageWaitingOnSchema,
  queuedMessageWork,
  threadLifecycleWork,
  type ThreadActivityState,
  type ThreadChangeKind,
  type ThreadQueuedWork,
  type ThreadRuntimeState,
  type ThreadStatus,
  type ThreadVisibility,
  type ThreadWorkActivity,
  type ThreadWorkActor,
  type ThreadWorkBlocker,
  type ThreadWorkEvidence,
  type ThreadWorkFailure,
  type ThreadWorkSummary,
  type ThreadWorkWait,
} from "@omnyo/domain";
import type { NotificationHub } from "../../ws/hub.js";
import type { ProviderRegistryService } from "../providers/provider-registry.js";
import { listOpenFailures, type FailureRow } from "../inbox/store.js";
import { getLastThreadErrorMessage } from "./thread-data.js";
import {
  loadFailedTurnErrorMessage,
  resolveFailedTurnDetails,
} from "./turn-failed.js";
import { ThreadWorkFacts } from "./thread-work-facts.js";
import {
  composerPredictionsId,
  readBoundCompletionEvidence,
  readWorkContinuations,
} from "./thread-completion.js";
import {
  AUTO_COMPACTION_METADATA_NAMESPACE,
  getLatestMaintenanceRequest,
  readAutoCompactionMetadata,
} from "./maintenance-run.js";

export interface ThreadWorkSource {
  id: string;
  providerId: string;
  title: string | null;
  titleFallback: string | null;
  originPluginId: string | null;
  visibility: ThreadVisibility;
  status: ThreadStatus;
  runtime: ThreadRuntimeState;
  activity: ThreadActivityState;
  queuedWork: ThreadQueuedWork;
  hasPendingInteraction: boolean;
  archivedAt: number | null;
  deletedAt: number | null;
}

export interface ThreadWorkSources {
  sources: readonly ThreadWorkSource[];
  attentionFacts: ReadonlyMap<string, ThreadAttentionFacts>;
}

export type ResolveThreadWorkSources = (
  threadIds: readonly string[],
) => ThreadWorkSources;

interface ThreadWorkGraph {
  sources: Map<string, ThreadWorkSource>;
  attentionFacts: Map<string, ThreadAttentionFacts>;
  dependents: Map<string, string[]>;
}

type DependentWork =
  | { kind: "activity"; activity: ThreadWorkActivity }
  | { kind: "failure"; failure: ThreadWorkFailure }
  | { kind: "blocker"; blocker: ThreadWorkBlocker }
  | { kind: "wait"; wait: ThreadWorkWait }
  | {
      kind: "postponement";
      postponement: NonNullable<ThreadWorkEvidence["postponement"]>;
    }
  | { kind: "unverified"; reason: string };

const OBLIGATION_CHANGES: ReadonlySet<ThreadChangeKind> = new Set([
  "status-changed",
  "queue-changed",
  "interactions-changed",
  "history-rewritten",
]);

const DEPENDENT_WORK_CHANGES: ReadonlySet<ThreadChangeKind> = new Set([
  ...OBLIGATION_CHANGES,
  "thread-created",
  "thread-deleted",
  "work-changed",
  "archived-changed",
  "parent-changed",
]);

function readContributorAvailability(
  db: DbConnection,
): ReadonlyMap<string, boolean> {
  return (
    contributorStates.get(db)?.() ??
    new Map(
      db
        .select({ id: installedPlugins.id, enabled: installedPlugins.enabled })
        .from(installedPlugins)
        .all()
        .map((plugin) => [plugin.id, plugin.enabled]),
    )
  );
}

export interface ActiveRootWorkSignals {
  readonly handledChildThreadIds: ReadonlySet<string>;
  readonly pluginWaits: readonly ThreadWorkWait[];
}

type StoredSignalContribution = (ReturnType<
  typeof readStoredThreadWork
> extends Map<string, infer V>
  ? V
  : never)["signals"][number];

function isContributionActiveAndValid(
  contribution: StoredSignalContribution,
  available: ReadonlyMap<string, boolean>,
  now: number,
): boolean {
  const active = available.get(contribution.pluginId) !== false;

  const valid =
    contribution.value.validUntil === null
      ? available.has(contribution.pluginId)
      : contribution.value.validUntil > now;

  return active && valid;
}

function activeRootWorkSignalsFromSignals(
  contributions: readonly StoredSignalContribution[],
  available: ReadonlyMap<string, boolean>,
  now: number,
): ActiveRootWorkSignals {
  const handledChildThreadIds = new Set<string>();
  const pluginWaits: ThreadWorkWait[] = [];

  for (const contribution of [...contributions].sort((a, b) =>
    a.pluginId.localeCompare(b.pluginId),
  )) {
    if (!isContributionActiveAndValid(contribution, available, now)) continue;

    for (const handledId of contribution.value.handledChildThreadIds ?? [])
      handledChildThreadIds.add(handledId);

    pluginWaits.push(...contribution.value.waits);
  }

  return { handledChildThreadIds, pluginWaits };
}

export function readActiveRootWorkSignals(
  db: DbConnection,
  threadIds: readonly string[],
  now: number = Date.now(),
): ReadonlyMap<string, ActiveRootWorkSignals> {
  if (threadIds.length === 0) return new Map();

  const stored = readStoredThreadWork(db, [...new Set(threadIds)]);
  const available = readContributorAvailability(db);
  const result = new Map<string, ActiveRootWorkSignals>();

  for (const [threadId, saved] of stored.entries()) {
    const signals = activeRootWorkSignalsFromSignals(
      saved.signals,
      available,
      now,
    );

    if (
      signals.handledChildThreadIds.size > 0 ||
      signals.pluginWaits.length > 0
    )
      result.set(threadId, signals);
  }

  return result;
}

const contributorStates = new WeakMap<
  DbConnection,
  () => ReadonlyMap<string, boolean>
>();

const registeredHubs = new WeakSet<NotificationHub>();

export function setThreadWorkContributorStates(
  db: DbConnection,
  read: () => ReadonlyMap<string, boolean>,
): void {
  contributorStates.set(db, read);
}

function listWorkAncestorIds(db: DbConnection, threadId: string): string[] {
  const seen = new Set([threadId]);
  const ancestors: string[] = [];
  let frontier = [threadId];

  while (frontier.length > 0) {
    const next: string[] = [];

    for (const row of db
      .select({
        parentId: threads.parentThreadId,
        ownerId: threads.lifecycleOwnerThreadId,
        launcherId: threads.launchedByThreadId,
        predecessorId: sql<
          string | null
        >`CASE WHEN ${threads.originKind} = 'handoff' THEN ${threads.sourceThreadId} END`,
      })
      .from(threads)
      .where(inArray(threads.id, frontier))
      .all())
      for (const id of [
        row.parentId,
        row.ownerId,
        row.launcherId,
        row.predecessorId,
      ]) {
        if (id === null || seen.has(id)) continue;
        seen.add(id);
        ancestors.push(id);
        next.push(id);
      }

    frontier = next;
  }

  return ancestors;
}

function advancesObligation(
  db: DbConnection,
  threadId: string,
  changes: readonly ThreadChangeKind[],
): boolean {
  const obligations = changes.filter((change) =>
    OBLIGATION_CHANGES.has(change),
  );

  if (obligations.length === 0) return false;

  if (obligations.some((change) => change !== "status-changed")) return true;

  return getLatestMaintenanceRequest(db, threadId) === null;
}

function readMaintenanceBases(
  db: DbConnection,
  ids: readonly string[],
): Map<string, { requestSequence: number } & ThreadConversationSequences> {
  const result = new Map<
    string,
    { requestSequence: number } & ThreadConversationSequences
  >();

  for (let offset = 0; offset < ids.length; offset += 400) {
    for (const row of db
      .select({ threadId: threadPluginMetadata.threadId })
      .from(threadPluginMetadata)
      .where(
        and(
          inArray(
            threadPluginMetadata.threadId,
            ids.slice(offset, offset + 400),
          ),
          eq(threadPluginMetadata.pluginId, AUTO_COMPACTION_METADATA_NAMESPACE),
        ),
      )
      .all()) {
      const snapshot = readAutoCompactionMetadata(
        db,
        row.threadId,
      ).basisSnapshot;

      if (snapshot !== null) result.set(row.threadId, snapshot);
    }
  }

  return result;
}

export function registerThreadWorkRevisions(
  db: DbConnection,
  hub: NotificationHub,
): void {
  if (registeredHubs.has(hub)) return;
  registeredHubs.add(hub);
  const notifying = new Set<string>();

  hub.onThreadChanged((threadId, changes, metadata) => {
    if (notifying.has(threadId)) return;

    if (advancesObligation(db, threadId, changes)) {
      if (changes.includes("history-rewritten"))
        advanceThreadHistoryRewriteRevision(db, threadId);
      advanceThreadWorkObligationRevision(db, threadId);

      const owner = db
        .select({ id: threads.lifecycleOwnerThreadId })
        .from(threads)
        .where(eq(threads.id, threadId))
        .get()?.id;

      if (owner !== null && owner !== undefined && owner !== threadId)
        advanceThreadWorkObligationRevision(db, owner);
    }

    if (
      !changes.some((change) => DEPENDENT_WORK_CHANGES.has(change)) &&
      metadata?.backgroundActivityChanged !== true
    )
      return;

    for (const ancestorId of listWorkAncestorIds(db, threadId)) {
      notifying.add(ancestorId);

      try {
        hub.notifyThread(
          ancestorId,
          ["work-changed"],
          audienceForThread(db, ancestorId),
        );
      } finally {
        notifying.delete(ancestorId);
      }
    }
  });
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function collectThreadWorkGraph(
  db: DbConnection,
  roots: readonly ThreadWorkSource[],
  attentionFacts: ReadonlyMap<string, ThreadAttentionFacts>,
  resolveSources: ResolveThreadWorkSources,
): ThreadWorkGraph {
  const sources = new Map(roots.map((source) => [source.id, source]));
  const facts = new Map(attentionFacts);
  const dependents = new Map<string, string[]>();
  const expanded = new Set<string>();
  let frontier = [...sources.keys()];

  while (frontier.length > 0) {
    const found = new Set<string>();

    for (const id of frontier) expanded.add(id);

    for (let offset = 0; offset < frontier.length; offset += 400) {
      const batch = frontier.slice(offset, offset + 400);
      const members = new Set(batch);

      const rows = db
        .select({
          id: threads.id,
          parentId: threads.parentThreadId,
          ownerId: threads.lifecycleOwnerThreadId,
          launcherId: threads.launchedByThreadId,
        })
        .from(threads)
        .where(
          and(
            or(
              inArray(threads.parentThreadId, batch),
              inArray(threads.lifecycleOwnerThreadId, batch),
              inArray(threads.launchedByThreadId, batch),
            ),
            isNull(threads.archivedAt),
            isNull(threads.deletedAt),
          ),
        )
        .all();

      const rowIds = [...new Set(rows.map((row) => row.id))];
      const handoffPredecessors = new Set<string>();

      for (
        let childOffset = 0;
        childOffset < rowIds.length;
        childOffset += 400
      ) {
        const childBatch = rowIds.slice(childOffset, childOffset + 400);

        for (const continuation of db
          .select({ sourceId: threads.sourceThreadId })
          .from(threads)
          .where(
            and(
              inArray(threads.sourceThreadId, childBatch),
              eq(threads.originKind, "handoff"),
              isNull(threads.deletedAt),
            ),
          )
          .all()) {
          if (continuation.sourceId !== null)
            handoffPredecessors.add(continuation.sourceId);
        }
      }

      for (const row of rows) {
        if (handoffPredecessors.has(row.id)) continue;

        let linked = false;

        for (const ancestorId of [row.parentId, row.ownerId, row.launcherId]) {
          if (
            ancestorId === null ||
            ancestorId === row.id ||
            !members.has(ancestorId)
          )
            continue;
          const children = dependents.get(ancestorId) ?? [];

          if (!children.includes(row.id)) children.push(row.id);
          dependents.set(ancestorId, children);
          linked = true;
        }

        if (linked) found.add(row.id);
      }
    }

    const missing = [...found].filter((id) => !sources.has(id));

    if (missing.length > 0) {
      const resolved = resolveSources(missing);

      for (const source of resolved.sources) sources.set(source.id, source);

      for (const [id, fact] of resolved.attentionFacts) facts.set(id, fact);
    }

    frontier = [...found].filter((id) => sources.has(id) && !expanded.has(id));
  }

  return { sources, attentionFacts: facts, dependents };
}

function dependentsFirst(graph: ThreadWorkGraph): ThreadWorkSource[] {
  const order: ThreadWorkSource[] = [];
  const visited = new Set<string>();

  const visit = (source: ThreadWorkSource): void => {
    if (visited.has(source.id)) return;
    visited.add(source.id);

    for (const childId of graph.dependents.get(source.id) ?? []) {
      const child = graph.sources.get(childId);

      if (child !== undefined) visit(child);
    }

    order.push(source);
  };

  for (const source of graph.sources.values()) visit(source);

  return order;
}

function dependentWork(
  child: ThreadWorkSource,
  work: ThreadWorkSummary,
): DependentWork | null {
  const label =
    [child.title, child.titleFallback].find((value) => value?.trim()) ??
    (child.visibility === "hidden" ? "Background worker" : "Linked chat");

  const actor = { kind: "thread" as const, id: child.id, label };

  if (work.primary.label === "working")
    return {
      kind: "activity",
      activity: {
        id: child.id,
        kind: child.originPluginId === "workflows" ? "workflow" : "agent",
        label,
        phase: work.activity.some((activity) => activity.phase === "running")
          ? "running"
          : "queued",
        actor,
      },
    };

  if (child.visibility === "hidden") return null;

  if (work.primary.label === "failed") {
    const childFailure = work.failures[0];

    return {
      kind: "failure",
      failure: {
        code: "child-failed",
        text: `${label}: ${work.primary.reason.text}`.slice(0, 1000),
        sourceId: child.id,
        ...(childFailure?.failureId !== undefined && {
          failureId: childFailure.failureId,
        }),
        ...(childFailure?.turnId !== undefined && {
          turnId: childFailure.turnId,
        }),
      },
    };
  }

  if (work.primary.label === "blocked")
    return {
      kind: "blocker",
      blocker: {
        id: child.id,
        code: "child-blocked",
        reason: `${label}: ${work.primary.reason.text}`.slice(0, 1000),
        actor,
      },
    };

  if (work.primary.label === "needs-you" && !work.archive.eligible)
    return {
      kind: "blocker",
      blocker: {
        id: child.id,
        code: "child-needs-you",
        reason: `${label}: ${work.primary.reason.text}`.slice(0, 1000),
        actor,
      },
    };

  if (work.primary.label === "waiting")
    return {
      kind: "wait",
      wait: {
        id: child.id,
        reason: `${label}: ${work.primary.reason.text}`.slice(0, 1000),
        actor,
      },
    };

  if (work.postponement !== null)
    return {
      kind: "postponement",
      postponement: {
        ...work.postponement,
        reason: `${label}: ${work.postponement.reason}`.slice(0, 1000),
      },
    };

  if (!work.archive.eligible)
    return {
      kind: "unverified",
      reason: `${label}: ${work.primary.reason.text}`.slice(0, 1000),
    };

  return null;
}

interface PendingWaitCondition {
  kind: string;
  target: string | null;
  label: string;
}

function inboxWaitActor(
  kind: string,
  pending: readonly PendingWaitCondition[],
): ThreadWorkActor {
  if (kind === "report") return { kind: "user", id: null, label: "You" };

  const chat = pending.find(
    (condition) => condition.kind === "chat" && condition.target !== null,
  );

  if (chat !== undefined)
    return {
      kind: "thread",
      id: chat.target,
      label: chat.label.trim().slice(0, 1000) || "Source chat",
    };

  return {
    kind: "external",
    id: null,
    label: pending[0]?.label.trim().slice(0, 1000) || "Omnyo Inbox",
  };
}

function readInboxWaits(
  db: DbConnection,
  ids: readonly string[],
): Map<string, ThreadWorkWait[]> {
  const result = new Map<string, ThreadWorkWait[]>();

  for (let offset = 0; offset < ids.length; offset += 400) {
    const rows = db
      .select({
        id: threadWaits.id,
        threadId: threadWaits.threadId,
        kind: threadWaits.kind,
        forText: threadWaits.forText,
        questionId: threadWaits.questionId,
      })
      .from(threadWaits)
      .where(
        and(
          inArray(threadWaits.threadId, ids.slice(offset, offset + 400)),
          inArray(threadWaits.status, ["live", "evaluating", "dispatched"]),
          ne(threadWaits.kind, "send-later"),
        ),
      )
      .orderBy(asc(threadWaits.createdAt))
      .all()
      .filter((row) => !(row.kind === "date" && row.questionId !== null));

    if (rows.length === 0) continue;

    const pending = new Map<string, PendingWaitCondition[]>();

    for (const condition of db
      .select({
        waitId: threadWaitConditions.waitId,
        kind: threadWaitConditions.kind,
        target: threadWaitConditions.target,
        label: threadWaitConditions.label,
      })
      .from(threadWaitConditions)
      .where(
        and(
          inArray(
            threadWaitConditions.waitId,
            rows.map((row) => row.id),
          ),
          eq(threadWaitConditions.state, "pending"),
        ),
      )
      .all()) {
      const entries = pending.get(condition.waitId) ?? [];
      entries.push(condition);
      pending.set(condition.waitId, entries);
    }

    for (const row of rows) {
      const waits = result.get(row.threadId) ?? [];

      waits.push({
        id: row.id,
        reason:
          `${row.kind === "report" ? "On you" : "Waiting for"}: ${row.forText}`.slice(
            0,
            1000,
          ),
        actor: inboxWaitActor(row.kind, pending.get(row.id) ?? []),
      });
      result.set(row.threadId, waits);
    }
  }

  return result;
}

export function buildThreadWorkSummaries(
  {
    db,
    providerRegistry,
  }: {
    db: DbConnection;
    providerRegistry?: Pick<ProviderRegistryService, "isInteractiveOnly">;
  },
  roots: readonly ThreadWorkSource[],
  resolveSources: ResolveThreadWorkSources,
  attentionFacts?: ReadonlyMap<string, ThreadAttentionFacts>,
  workFacts = new ThreadWorkFacts(db),
): Map<string, ThreadWorkSummary> {
  const graph = collectThreadWorkGraph(
    db,
    roots,
    attentionFacts ??
      readThreadAttentionFacts(
        db,
        roots.map((source) => source.id),
      ),
    resolveSources,
  );

  const sources = dependentsFirst(graph);
  const ids = sources.map((source) => source.id);
  const facts = graph.attentionFacts;
  const stored = readStoredThreadWork(db, ids);
  const maintenanceBases = readMaintenanceBases(db, ids);
  const inboxWaits = readInboxWaits(db, ids);
  const retryingFailures = listRetryingFailures(db, ids);

  const errorSourceIds = sources
    .filter(
      (source) => source.status === "error" && !retryingFailures.has(source.id),
    )
    .map((source) => source.id);

  const openFailureByThread = new Map<string, FailureRow>();

  for (let offset = 0; offset < errorSourceIds.length; offset += 400) {
    for (const row of listOpenFailures(
      db,
      errorSourceIds.slice(offset, offset + 400),
    ))
      openFailureByThread.set(row.threadId, row);
  }

  const archiveCandidates = [...stored.entries()].flatMap(
    ([threadId, state]) => {
      if (!state.assessments.some(({ value }) => value.archiveReady === true))
        return [];
      const maintenance = maintenanceBases.get(threadId);

      const conversation =
        maintenance?.requestSequence === state.conversation.lastInput
          ? maintenance
          : state.conversation;

      return [
        {
          threadId,
          requestSeq: conversation.lastInput,
          completionSeq: conversation.lastCompleted,
        },
      ];
    },
  );

  const completion = readBoundCompletionEvidence(db, archiveCandidates);

  const continuations = readWorkContinuations(
    db,
    archiveCandidates.map(({ threadId }) => threadId),
  );

  const available = readContributorAvailability(db);

  const interactions = new Map<
    string,
    Array<
      Pick<typeof pendingInteractions.$inferSelect, "id" | "status" | "payload">
    >
  >();

  workFacts.ensure(ids);
  const queue = workFacts.queue;

  for (let offset = 0; offset < ids.length; offset += 400) {
    const batch = ids.slice(offset, offset + 400);

    for (const row of db
      .select({
        id: pendingInteractions.id,
        threadId: pendingInteractions.threadId,
        status: pendingInteractions.status,
        payload: pendingInteractions.payload,
      })
      .from(pendingInteractions)
      .where(
        and(
          inArray(pendingInteractions.threadId, batch),
          inArray(pendingInteractions.status, ["pending", "resolving"]),
        ),
      )
      .all()) {
      const entries = interactions.get(row.threadId) ?? [];
      entries.push(row);
      interactions.set(row.threadId, entries);
    }
  }

  const result = new Map<string, ThreadWorkSummary>();

  for (const source of sources) {
    const saved = stored.get(source.id);
    const attention = facts.get(source.id);
    const now = Date.now();

    const contributions = [...(saved?.signals ?? [])].sort((a, b) =>
      a.pluginId.localeCompare(b.pluginId),
    );

    const { handledChildThreadIds } = activeRootWorkSignalsFromSignals(
      contributions,
      available,
      now,
    );

    const delegated: DependentWork[] = [];

    for (const childId of graph.dependents.get(source.id) ?? []) {
      const child = graph.sources.get(childId);
      const work = result.get(childId);

      if (child === undefined || work === undefined) continue;
      const fact = dependentWork(child, work);

      if (fact === null) continue;

      if (fact.kind === "failure" && handledChildThreadIds.has(childId))
        continue;

      delegated.push(fact);
    }

    const evidence: ThreadWorkEvidence = {
      revision: "",
      basis: "",
      ...(providerRegistry?.isInteractiveOnly(source.providerId) && {
        interactiveOnly: true,
      }),
      activity: [],
      requiredInput: [],
      optionalInput: [],
      failures: [],
      notices: [],
      blockers: [],
      waits: [],
      coverageComplete: saved?.corrupt !== true,
      unknownReason:
        saved?.corrupt === true
          ? "Stored work evidence could not be read."
          : null,
      assessment: null,
      postponement: null,
      closed: source.archivedAt !== null || source.deletedAt !== null,
    };

    for (const question of attention?.questions ?? []) {
      const input = {
        id: question.id,
        label: question.question.prompt,
        ...(question.question.options.length === 0 && { textOnly: true }),
        kind: "question" as const,
      };

      if (question.question.mode === "required")
        evidence.requiredInput.push(input);
      else evidence.optionalInput.push(input);
    }

    for (const interaction of interactions.get(source.id) ?? [])
      if (interaction.status === "pending") {
        const described = describePendingInteractionRequiredInput(
          interaction.payload,
        );

        evidence.requiredInput.push({
          id: interaction.id,
          label: described.label,
          kind: described.kind,
          ...(described.textOnly && { textOnly: true }),
        });
      } else
        evidence.waits.push({
          id: interaction.id,
          reason: "Waiting for the agent to apply your answer.",
          actor: { kind: "agent", id: source.id, label: "Agent" },
        });

    if (source.hasPendingInteraction && evidence.requiredInput.length === 0)
      evidence.requiredInput.push({
        id: `interaction:${source.id}`,
        label: "A pending permission or question needs your answer.",
        kind: "permission",
      });

    for (const wait of inboxWaits.get(source.id) ?? []) {
      evidence.waits.push(
        evidence.interactiveOnly
          ? {
              ...wait,
              reason: `Resume this chat manually. ${wait.reason}`.slice(
                0,
                1000,
              ),
              actor: { kind: "user", id: null, label: "You" },
            }
          : wait,
      );
    }

    const lifecycle = threadLifecycleWork(source);

    if (lifecycle.turn !== null) evidence.activity.unshift(lifecycle.turn);

    if (lifecycle.hostWait !== null) evidence.waits.push(lifecycle.hostWait);

    if (lifecycle.provisioning !== null)
      evidence.activity.push(lifecycle.provisioning);

    for (const entry of queue.get(source.id) ?? []) {
      if (entry.failureReason !== null) continue;

      if (entry.payloadKind === "retry") continue;

      const fact = queuedMessageWork(
        {
          id: entry.id,
          pausedAfterStop: !entry.autoSendAllowedAfterStop,
          sendAt: entry.payloadKind === "inline" ? entry.sendAt : null,
          waitingOn:
            entry.waitingOn === null
              ? null
              : queuedMessageWaitingOnSchema.parse(JSON.parse(entry.waitingOn)),
        },
        {
          threadId: source.id,
          threadStatus: source.status,
          waitingForHost: source.runtime.displayStatus === "waiting-for-host",
          hasRequiredInput: evidence.requiredInput.length > 0,
          pluginAvailable: (pluginId) => available.get(pluginId) === true,
          now: Date.now(),
        },
      );

      if (fact.kind === "activity") evidence.activity.push(fact.activity);
      else if (fact.kind === "blocked")
        (evidence.blockers ??= []).push(fact.blocker);
      else if (fact.kind === "wait") evidence.waits.push(fact.wait);
      else if (fact.kind === "unverified") {
        evidence.coverageComplete = false;
        evidence.unknownReason = fact.reason;
      }
    }

    if (source.queuedWork === "failed")
      evidence.failures.push({
        code: "queue-failed",
        text: "A queued message failed to send.",
        sourceId: source.id,
      });

    const retrying = retryingFailures.get(source.id);

    if (source.status === "error" && retrying !== undefined) {
      const retryReason = !isGenericFailureReason(retrying.reason)
        ? retrying.reason
        : (resolveFailedTurnDetails(db, source.id)?.message ?? retrying.reason);

      evidence.waits.push({
        id: retrying.id,
        reason: `Retrying: ${retryReason}`.slice(0, 1000),
        actor: { kind: "external", id: retrying.id, label: "Automatic retry" },
      });
    } else if (source.status === "error") {
      const openFailure = openFailureByThread.get(source.id);

      const needsFallback =
        openFailure === undefined ||
        isGenericFailureReason(openFailure.reason) ||
        openFailure.errorCode === null;

      const resolved = needsFallback
        ? resolveFailedTurnDetails(db, source.id, {
            turnId: openFailure?.turnId ?? null,
          })
        : null;

      const rawReason =
        (openFailure !== undefined &&
        !isGenericFailureReason(openFailure.reason)
          ? openFailure.reason.trim()
          : "") ||
        resolved?.message.trim() ||
        loadFailedTurnErrorMessage(db, source.id)?.trim() ||
        getLastThreadErrorMessage(db, source.id)?.trim() ||
        "";

      const errorCode = openFailure?.errorCode ?? resolved?.code;

      evidence.failures.push({
        code: "run-failed",
        ...(errorCode ? { errorCode } : {}),
        ...(resolved?.category ? { category: resolved.category } : {}),
        ...(resolved?.providerCode
          ? { providerCode: resolved.providerCode }
          : {}),
        text: rawReason
          ? rawReason.slice(0, 1000)
          : "The last agent run failed and needs recovery.",
        sourceId: source.id,
        ...(openFailure !== undefined && {
          failureId: openFailure.id,
          turnId: openFailure.turnId,
        }),
      });
    }

    for (const [kind, count, label] of [
      ["workflow", source.activity.activeWorkflowCount, "Workflow"],
      ["agent", source.activity.activeBackgroundAgentCount, "Background agent"],
      [
        "command",
        source.activity.activeBackgroundCommandCount,
        "Background command",
      ],
    ] as const) {
      if (
        lifecycle.hostWait === null &&
        count > 0 &&
        !evidence.activity.some((activity) => activity.kind === kind)
      )
        evidence.activity.push({
          id: `${kind}:${source.id}`,
          kind,
          label: `${label}${count > 1 ? `s (${count})` : ""} running.`,
          phase: "running",
          actor: { kind: "agent", id: source.id, label },
        });
    }

    if (
      source.activity.activeGoalCount > 0 ||
      source.activity.activePlanModeCount > 0
    ) {
      evidence.coverageComplete = false;
      evidence.unknownReason =
        source.activity.activeGoalCount > 0
          ? "A goal remains active; completion has not been established."
          : "A plan remains active; completion has not been established.";
    }

    for (const contribution of contributions) {
      const activeAndValid = isContributionActiveAndValid(
        contribution,
        available,
        now,
      );

      const claimsOwnership =
        contribution.value.activity.length > 0 ||
        contribution.value.waits.length > 0;

      evidence.failures.push(...contribution.value.failures);

      if (
        contribution.intentRevision === saved?.obligationRevision &&
        (contribution.value.postponement?.until === null ||
          (contribution.value.postponement?.until ?? 0) > now)
      )
        evidence.postponement ??= contribution.value.postponement;

      if (
        !contribution.value.complete ||
        (!activeAndValid && claimsOwnership)
      ) {
        evidence.coverageComplete = false;
        evidence.unknownReason = `Work owned by ${contribution.pluginId} could not be verified.`;
      }

      if (!activeAndValid) continue;
      evidence.activity.push(...contribution.value.activity);
      evidence.waits.push(...contribution.value.waits);

      if (contribution.value.notices?.length)
        (evidence.notices ??= []).push(...contribution.value.notices);
    }

    const maintenanceBasis = maintenanceBases.get(source.id);

    const conversation =
      maintenanceBasis !== undefined &&
      maintenanceBasis.requestSequence === saved?.conversation.lastInput
        ? maintenanceBasis
        : saved?.conversation;

    evidence.basis = digest([
      3,
      source.id,
      conversation?.lastInput ?? 0,
      conversation?.lastStarted ?? 0,
      conversation?.lastCompleted ?? 0,
      saved?.historyRewriteRevision ?? 0,
    ]);

    const assessments = [...(saved?.assessments ?? [])].sort(
      (a, b) => b.version - a.version || a.pluginId.localeCompare(b.pluginId),
    );

    const selected =
      assessments.find(
        (candidate) => candidate.value.basis === evidence.basis,
      ) ?? assessments[0];

    evidence.assessment = selected?.value ?? null;

    if (selected && available.get(selected.pluginId) === false)
      evidence.assessment = {
        ...selected.value,
        availability: "disabled",
        reason: "Completion assessments are disabled.",
        archiveReady: null,
      };
    const assessment = evidence.assessment;

    if (
      assessment?.basis === evidence.basis &&
      assessment.availability === "available" &&
      assessment.archiveReady
    ) {
      const bound =
        assessment.sourceSeq === conversation?.lastCompleted
          ? completion.evidence.get(source.id)
          : undefined;

      const report = bound?.report;
      const official = selected?.pluginId === composerPredictionsId;
      const mode = official ? completion.mode : "same-chat";
      const continued = continuations.has(source.id);

      const fixed =
        official &&
        mode === "codex" &&
        bound?.prediction?.provider === "codex" &&
        bound.prediction.basis === evidence.basis;

      const completeReport =
        mode === "same-chat" &&
        report?.status === "complete" &&
        report.kind === "action" &&
        !(official && bound?.prediction?.provider === "codex")
          ? report
          : undefined;

      const ready =
        !continued &&
        report?.status !== "open" &&
        report?.kind !== "informational" &&
        (fixed || completeReport !== undefined);

      evidence.assessment = {
        ...assessment,
        archiveReady: ready,
        reason: continued
          ? "Work continued in another chat."
          : report?.status === "open"
            ? report.blocker
            : ready
              ? (completeReport?.evidence ?? assessment.reason)
              : mode === "codex"
                ? "No current Fixed Codex prediction verifies the requested outcome."
                : "No current completion report verifies the requested outcome.",
        recap: ready ? (completeReport?.outcome ?? assessment.recap) : null,
      };
    }

    const own = delegated.length > 0 ? projectThreadWork(evidence) : null;

    if (own !== null) {
      const delegatedActivity = delegated.flatMap((fact) =>
        fact.kind === "activity" ? [fact.activity] : [],
      );

      const insertionIndex = lifecycle.turn === null ? 0 : 1;
      evidence.activity = [
        ...evidence.activity.slice(0, insertionIndex),
        ...delegatedActivity,
        ...evidence.activity.slice(insertionIndex),
      ];
      evidence.failures = [
        ...evidence.failures,
        ...delegated.flatMap((fact) =>
          fact.kind === "failure" ? [fact.failure] : [],
        ),
      ];
      evidence.blockers = [
        ...(evidence.blockers ?? []),
        ...delegated.flatMap((fact) =>
          fact.kind === "blocker" ? [fact.blocker] : [],
        ),
      ];
      evidence.waits = [
        ...delegated.flatMap((fact) =>
          fact.kind === "wait" ? [fact.wait] : [],
        ),
        ...evidence.waits,
      ];

      for (const fact of delegated) {
        if (fact.kind === "postponement")
          evidence.postponement ??= fact.postponement;
        else if (fact.kind === "unverified") {
          evidence.coverageComplete = false;
          evidence.unknownReason ??= fact.reason;
        }
      }
    }

    evidence.revision = digest([
      evidence.basis,
      saved?.obligationRevision ?? 0,
      source.status,
      source.runtime.displayStatus,
      source.queuedWork,
      attention?.questions.map((question) => [
        question.id,
        question.revision,
        question.updatedAt,
      ]),
      attention?.callbacks.map((callback) => [
        callback.id,
        callback.sourceState,
        callback.afterSeq,
      ]),
      [...(interactions.get(source.id) ?? [])],
      source.activity,
      evidence.activity,
      evidence.requiredInput,
      evidence.failures,
      evidence.notices,
      [...handledChildThreadIds].sort(),
      evidence.blockers,
      evidence.waits,
      evidence.postponement,
      evidence.unknownReason,
      contributions.map((contribution) => [
        contribution.pluginId,
        contribution.version,
        available.get(contribution.pluginId) ?? true,
      ]),
      evidence.coverageComplete,
      assessments.map((candidate) => [
        candidate.pluginId,
        candidate.version,
        available.get(candidate.pluginId) ?? true,
      ]),
      evidence.assessment?.availability,
      evidence.assessment?.archiveReady,
      evidence.assessment?.reason,
      evidence.assessment?.recap,
      ...(evidence.interactiveOnly ? [true] : []),
    ]);
    const work = projectThreadWork(evidence);

    if (saved && !saved.corrupt && source.deletedAt === null)
      work.producerEpoch = digest([
        source.id,
        saved.unarchiveRevision,
        saved.historyRewriteRevision,
        saved.conversation.lastInput,
        saved.conversation.lastStarted,
      ]);
    result.set(
      source.id,
      own === null
        ? work
        : {
            ...work,
            experimental_ownState: {
              primary: own.primary,
              hasActivity: own.activity.length > 0,
            },
          },
    );
  }

  return result;
}

function firstLine(text: string): string {
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();

    if (trimmed.length > 0) return trimmed;
  }

  return "";
}

function truncateRequiredInputLabel(label: string): string {
  const maxLength = 200;

  return label.length <= maxLength
    ? label
    : `${label.slice(0, maxLength - 1).trimEnd()}…`;
}

const FALLBACK_PENDING_INTERACTION_LABEL =
  "A pending permission or question needs your answer.";

function describePendingInteractionRequiredInput(rawPayload: string): {
  label: string;
  kind: "permission" | "question";
  textOnly?: boolean;
} {
  let rawJson: unknown;

  try {
    rawJson = JSON.parse(rawPayload) as unknown;
  } catch {
    return {
      label: FALLBACK_PENDING_INTERACTION_LABEL,
      kind: "permission",
    };
  }

  const parsed = pendingInteractionPayloadSchema.safeParse(rawJson);

  if (!parsed.success) {
    if (
      typeof rawJson === "object" &&
      rawJson !== null &&
      "kind" in rawJson &&
      rawJson.kind === "plugin" &&
      "title" in rawJson &&
      typeof rawJson.title === "string"
    ) {
      const title = firstLine(rawJson.title);

      if (title) {
        return {
          label: truncateRequiredInputLabel(title),
          kind: "permission",
        };
      }
    }

    return {
      label: FALLBACK_PENDING_INTERACTION_LABEL,
      kind: "permission",
    };
  }

  const payload = parsed.data;

  if (payload.kind === "user_question") {
    const prompt = firstLine(payload.questions[0]?.prompt ?? "");

    return {
      label: truncateRequiredInputLabel(
        prompt || FALLBACK_PENDING_INTERACTION_LABEL,
      ),
      kind: "question",
      textOnly: payload.questions.every(
        (question) => !question.options?.length,
      ),
    };
  }

  if (payload.kind === "approval") {
    const { subject } = payload;

    if (subject.kind === "command") {
      const command = firstLine(subject.command);

      return {
        label: truncateRequiredInputLabel(
          command
            ? `Approve command: ${command}`
            : firstLine(payload.reason ?? "") || "Approve command",
        ),
        kind: "permission",
      };
    }

    if (subject.kind === "file_change") {
      return {
        label: truncateRequiredInputLabel(
          firstLine(payload.reason ?? "") || "Approve file changes",
        ),
        kind: "permission",
      };
    }

    if (subject.kind === "permission_grant") {
      return {
        label: truncateRequiredInputLabel(
          subject.toolName
            ? `Grant permissions to ${subject.toolName}`
            : firstLine(payload.reason ?? "") || "Grant additional permissions",
        ),
        kind: "permission",
      };
    }

    if (subject.kind === "tool_use") {
      return {
        label: truncateRequiredInputLabel(
          firstLine(subject.presentation.label.pending) ||
            firstLine(payload.reason ?? "") ||
            `Approve ${subject.tool}`,
        ),
        kind: "permission",
      };
    }

    return {
      label: "Review the plan before the agent continues",
      kind: "permission",
    };
  }

  return {
    label: truncateRequiredInputLabel(
      firstLine(payload.title) || FALLBACK_PENDING_INTERACTION_LABEL,
    ),
    kind: "permission",
  };
}
