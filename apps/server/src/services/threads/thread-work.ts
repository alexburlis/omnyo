import {
  PARENT_QUESTION_NAMESPACE,
  parentQuestionWait,
} from "./parent-question.js";
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import {
  advanceThreadHistoryRewriteRevision,
  advanceThreadWorkObligationRevision,
  invalidateArchiveAssessment,
  hosts,
  installedPlugins,
  terminalSessions,
  commandAdmissions,
  threadWaitResults,
  threads,
  listRetryingFailures,
  pendingInteractions,
  readStoredThreadWork,
  readThreadAttentionFacts,
  threadPluginMetadata,
  threadTurnMarks,
  threadWaitConditions,
  threadWaits,
  type DbConnection,
  type ThreadAttentionFacts,
  type ThreadConversationSequences,
} from "@omnyo/db";
import {
  INBOX_TERMINAL_EXIT_EVENT_PREFIX,
  chatsWaitingPhrase,
  explicitHandleSchema,
  describeExplicitWaitDeferral,
  isChatStallReceipt,
  isGenericFailureReason,
  pendingInteractionPayloadSchema,
  projectThreadWork,
  queuedMessageWaitingOnSchema,
  queuedMessageWork,
  serverUpdateWaitCopy,
  threadLifecycleWork,
  type QueuedMessageWaitingOn,
  type ThreadActivityState,
  type ThreadChangeKind,
  type ThreadQueuedWork,
  type ThreadRuntimeState,
  type ThreadStatus,
  type ThreadVisibility,
  type ThreadWorkActivity,
  type ThreadWorkActor,
  type ThreadWorkEvidence,
  type ThreadWorkSummary,
  type ThreadWorkWait,
} from "@omnyo/domain";
import type { AppDeps } from "../../types.js";
import type { NotificationHub } from "../../ws/hub.js";
import type { ProviderRegistryService } from "../providers/provider-registry.js";
import {
  listActiveProducers,
  listExpiredAgentEventWaits,
  listOpenFailures,
  listOutstandingReceipts,
  listOwnerInputs,
  listPendingChatConditionsForSources,
  type FailureRow,
  type ProducerRow,
} from "../inbox/store.js";
import { readableChatSource } from "../inbox/chat-requests.js";
import { getLastThreadErrorMessage } from "./thread-data.js";
import {
  loadFailedTurnErrorMessage,
  resolveFailedTurnDetails,
} from "./turn-failed.js";
import { ThreadWorkFacts } from "./thread-work-facts.js";
import {
  composerPredictionsId,
  archiveDelayReason,
  confirmArchiveAssessment,
  readBoundCompletionEvidence,
  readWorkContinuations,
} from "./thread-completion.js";
import {
  AUTO_COMPACTION_METADATA_NAMESPACE,
  getLatestMaintenanceRequest,
  parseAutoCompactionMetadataJson,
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
  shelvedAt: number | null;
  deletedAt: number | null;
}

const OBLIGATION_CHANGES: ReadonlySet<ThreadChangeKind> = new Set([
  "status-changed",
  "queue-changed",
  "interactions-changed",
  "history-rewritten",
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
  const pluginWaits: ThreadWorkWait[] = [];

  for (const contribution of [...contributions].sort((a, b) =>
    a.pluginId.localeCompare(b.pluginId),
  )) {
    if (!isContributionActiveAndValid(contribution, available, now)) continue;

    pluginWaits.push(...contribution.value.waits);
  }

  return { pluginWaits };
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

    if (signals.pluginWaits.length > 0) result.set(threadId, signals);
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

function readWorkMetadata(db: DbConnection, ids: readonly string[]) {
  const parentQuestions = new Map<string, ThreadWorkWait>();

  const maintenanceBases = new Map<
    string,
    { requestSequence: number } & ThreadConversationSequences
  >();

  for (let offset = 0; offset < ids.length; offset += 400) {
    for (const row of db
      .select({
        threadId: threadPluginMetadata.threadId,
        pluginId: threadPluginMetadata.pluginId,
        metadataJson: threadPluginMetadata.metadataJson,
      })
      .from(threadPluginMetadata)
      .where(
        and(
          inArray(
            threadPluginMetadata.threadId,
            ids.slice(offset, offset + 400),
          ),
          inArray(threadPluginMetadata.pluginId, [
            AUTO_COMPACTION_METADATA_NAMESPACE,
            PARENT_QUESTION_NAMESPACE,
          ]),
        ),
      )
      .all()) {
      if (row.pluginId === PARENT_QUESTION_NAMESPACE) {
        const wait = parentQuestionWait(db, row.threadId, row.metadataJson);

        if (wait !== null) parentQuestions.set(row.threadId, wait);
        continue;
      }

      const snapshot = parseAutoCompactionMetadataJson(
        row.metadataJson,
      ).basisSnapshot;

      if (snapshot !== null) maintenanceBases.set(row.threadId, snapshot);
    }
  }

  return { maintenanceBases, parentQuestions };
}

export function registerThreadWorkRevisions(
  db: DbConnection,
  hub: NotificationHub,
): void {
  if (registeredHubs.has(hub)) return;
  registeredHubs.add(hub);

  hub.onThreadChanged((threadId, changes) => {
    if (
      changes.some(
        (change) =>
          change === "terminals-changed" ||
          change === "interactions-changed" ||
          change === "queue-changed",
      )
    )
      invalidateArchiveAssessment(db, threadId);

    if (advancesObligation(db, threadId, changes)) {
      if (changes.includes("history-rewritten"))
        advanceThreadHistoryRewriteRevision(db, threadId);
      advanceThreadWorkObligationRevision(db, threadId);
    }
  });
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function proposalLabelForWait(
  proposalKind: string | null,
  forText: string,
): string {
  switch (proposalKind) {
    case "report":
      return `On you: ${forText}?`;
    case "watch":
      return `Watch: ${forText}?`;
    case "stop-waiting":
      return `Stop waiting: ${forText}?`;
    case "shelve":
      return "Shelve?";
    default:
      return `Wait: ${forText}`;
  }
}

interface PendingWaitCondition {
  conditionKey: string;
  kind: string;
  target: string | null;
  label: string;
}

function explicitDeferralActor(
  waitingOn: QueuedMessageWaitingOn,
): ThreadWorkActor {
  switch (waitingOn.kind) {
    case "plugin":
      return {
        kind: "external",
        id: waitingOn.pluginId,
        label:
          waitingOn.pluginId === "concurrency-limit"
            ? "Machine capacity"
            : waitingOn.pluginId,
      };
    case "host-offline":
    case "host-away":
      return { kind: "external", id: null, label: waitingOn.hostName };
    case "server-update":
      return {
        kind: "external",
        id: null,
        label: serverUpdateWaitCopy(waitingOn).actor,
      };
    case "bot-policy":
      return { kind: "external", id: null, label: "Bot policy" };
    case "interaction":
      return { kind: "user", id: null, label: "You" };
    default:
      return { kind: "external", id: null, label: "Omnyo Inbox" };
  }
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

function readPendingCommands(
  db: DbConnection,
  pending: Map<string, PendingWaitCondition[]>,
) {
  const ids = new Set<string>();

  for (const conditions of pending.values()) {
    for (const { kind, target } of conditions) {
      if (kind !== "event" || !target) continue;

      if (target.startsWith(INBOX_TERMINAL_EXIT_EVENT_PREFIX))
        ids.add(target.slice(INBOX_TERMINAL_EXIT_EVENT_PREFIX.length));
      else if (target.startsWith("terminal:"))
        ids.add(target.slice("terminal:".length));
    }
  }

  const commands = new Map<string, ThreadWorkActivity>();

  if (ids.size === 0) return commands;

  for (const job of db
    .select({
      id: terminalSessions.id,
      threadId: terminalSessions.threadId,
      host: hosts.name,
      status: terminalSessions.status,
      admission: commandAdmissions.phase,
    })
    .from(terminalSessions)
    .leftJoin(
      commandAdmissions,
      eq(commandAdmissions.terminalId, terminalSessions.id),
    )
    .innerJoin(hosts, eq(hosts.id, terminalSessions.hostId))
    .innerJoin(threads, eq(threads.id, terminalSessions.threadId))
    .where(
      and(
        inArray(terminalSessions.id, [...ids]),
        eq(terminalSessions.singleCommand, true),
        inArray(terminalSessions.status, ["starting", "running"]),
        isNull(terminalSessions.exitedAt),
        eq(hosts.ownerUserId, threads.ownerUserId),
        isNull(hosts.destroyedAt),
        eq(hosts.phase, "active"),
      ),
    )
    .all()) {
    const phase = job.status === "starting" ? "queued" : "running";
    commands.set(job.id, {
      id: job.id,
      kind: "command",
      phase,
      label:
        job.admission === "queued"
          ? `Waiting for other work on ${job.host}`.slice(0, 1000)
          : `${phase === "queued" ? "Starting" : "Running"} command on ${job.host}`.slice(
              0,
              1000,
            ),
      actor: { kind: "agent", id: job.threadId, label: "Command" },
    });
  }

  return commands;
}

function explicitChatActor(
  db: DbConnection,
  threadId: string,
  conditions: PendingWaitCondition[],
  config: Pick<AppDeps["config"], "crossHostAllowedCallerHosts"> | undefined,
): ThreadWorkActor | null {
  for (const condition of conditions) {
    if (!condition.target?.startsWith("chat:")) continue;
    let key: unknown;

    try {
      key = JSON.parse(condition.conditionKey);
    } catch {
      continue;
    }

    const parsed = explicitHandleSchema.safeParse(key);

    if (!parsed.success || parsed.data.kind !== "chat") continue;
    const handle = parsed.data;

    const result = db
      .select()
      .from(threadWaitResults)
      .where(
        and(
          eq(threadWaitResults.threadId, threadId),
          eq(threadWaitResults.handleKind, "chat"),
          eq(threadWaitResults.correlationId, handle.id),
          eq(threadWaitResults.producerAttempt, handle.generation),
        ),
      )
      .get();

    const source = result && readableChatSource(db, result, config);

    if (!source) continue;

    return {
      kind: "thread",
      id: source.id,
      label: (
        source.title?.trim() ||
        source.titleFallback?.trim() ||
        "Another chat"
      ).slice(0, 1000),
    };
  }

  return null;
}

interface ReadThreadWorkWaitsResult {
  commandsByThread: Map<string, ThreadWorkActivity[]>;
  waitsByThread: Map<string, ThreadWorkWait[]>;
  snoozesByThread: Map<
    string,
    Array<{ questionId: string; until: number | null }>
  >;
  proposalsByThread: Map<string, { id: string; label: string }>;
  checkingWaitById: Map<string, ThreadWorkWait>;
}

function readThreadWorkWaits(
  db: DbConnection,
  ids: readonly string[],
  config: Pick<AppDeps["config"], "crossHostAllowedCallerHosts"> | undefined,
): ReadThreadWorkWaitsResult {
  const commandsByThread = new Map<string, ThreadWorkActivity[]>();
  const waitsByThread = new Map<string, ThreadWorkWait[]>();

  const snoozesByThread = new Map<
    string,
    Array<{ questionId: string; until: number | null }>
  >();

  const proposalsByThread = new Map<string, { id: string; label: string }>();
  const checkingWaitById = new Map<string, ThreadWorkWait>();

  for (let offset = 0; offset < ids.length; offset += 400) {
    const rows = db
      .select({
        id: threadWaits.id,
        threadId: threadWaits.threadId,
        kind: threadWaits.kind,
        status: threadWaits.status,
        forText: threadWaits.forText,
        questionId: threadWaits.questionId,
        deadline: threadWaits.deadline,
        proposalKind: threadWaits.proposalKind,
        explicitPhase: threadWaits.explicitPhase,
        explicitWaitingOn: threadWaits.explicitWaitingOn,
      })
      .from(threadWaits)
      .where(
        and(
          inArray(threadWaits.threadId, ids.slice(offset, offset + 400)),
          inArray(threadWaits.status, [
            "proposed",
            "live",
            "evaluating",
            "dispatched",
          ]),
          ne(threadWaits.kind, "send-later"),
        ),
      )
      .orderBy(asc(threadWaits.createdAt))
      .all();

    if (rows.length === 0) continue;

    const liveRows = rows.filter((row) => {
      if (
        (row.status === "proposed" || row.proposalKind === "stop-waiting") &&
        row.proposalKind !== null &&
        row.proposalKind !== "archive"
      ) {
        if (!proposalsByThread.has(row.threadId)) {
          proposalsByThread.set(row.threadId, {
            id: row.id,
            label: proposalLabelForWait(row.proposalKind, row.forText),
          });
        }

        return row.status !== "proposed";
      }

      if (row.kind === "date" && row.questionId !== null) {
        const list = snoozesByThread.get(row.threadId) ?? [];
        list.push({ questionId: row.questionId, until: row.deadline });
        snoozesByThread.set(row.threadId, list);

        return false;
      }

      return row.status !== "proposed";
    });

    if (liveRows.length === 0) continue;

    const pending = new Map<string, PendingWaitCondition[]>();

    for (const condition of db
      .select({
        waitId: threadWaitConditions.waitId,
        conditionKey: threadWaitConditions.conditionKey,
        kind: threadWaitConditions.kind,
        target: threadWaitConditions.target,
        label: threadWaitConditions.label,
      })
      .from(threadWaitConditions)
      .where(
        and(
          inArray(
            threadWaitConditions.waitId,
            liveRows.map((row) => row.id),
          ),
          eq(threadWaitConditions.state, "pending"),
        ),
      )
      .all()) {
      const entries = pending.get(condition.waitId) ?? [];
      entries.push(condition);
      pending.set(condition.waitId, entries);
    }

    const commands = readPendingCommands(db, pending);

    for (const row of liveRows) {
      const explicitDeferral =
        row.explicitPhase !== null &&
        row.explicitPhase !== "closed" &&
        row.explicitWaitingOn !== null
          ? row.explicitWaitingOn
          : null;

      const conditions = pending.get(row.id) ?? [];
      const explicit = row.explicitPhase !== null;
      const prefix = explicit ? "terminal:" : INBOX_TERMINAL_EXIT_EVENT_PREFIX;

      const dependencies = conditions.filter(({ kind, target }) => {
        if (
          row.status !== "live" ||
          explicitDeferral !== null ||
          (explicit && row.explicitPhase !== "waiting") ||
          kind !== "event" ||
          !target?.startsWith(prefix)
        )
          return true;
        const command = commands.get(target.slice(prefix.length));

        if (!command || command.actor.id !== row.threadId) return true;
        const activity = commandsByThread.get(row.threadId) ?? [];

        if (!activity.includes(command)) activity.push(command);
        commandsByThread.set(row.threadId, activity);

        return false;
      });

      const chat =
        explicit && explicitDeferral === null
          ? explicitChatActor(db, row.threadId, dependencies, config)
          : null;

      const wait: ThreadWorkWait = {
        id: row.id,
        reason: (explicitDeferral !== null
          ? describeExplicitWaitDeferral(explicitDeferral)
          : `${row.kind === "report" ? "On you" : "Waiting for"}: ${row.forText}`
        ).slice(0, 1000),
        actor:
          explicitDeferral !== null
            ? explicitDeferralActor(explicitDeferral)
            : (chat ??
              (dependencies.length === 0 && conditions.length > 0
                ? { kind: "agent", id: row.threadId, label: "Command" }
                : inboxWaitActor(row.kind, dependencies))),
      };

      const waits = waitsByThread.get(row.threadId) ?? [];
      waits.push(wait);
      waitsByThread.set(row.threadId, waits);

      if (row.kind === "check" || row.kind === "join") {
        checkingWaitById.set(row.id, wait);
      }
    }
  }

  return {
    commandsByThread,
    waitsByThread,
    snoozesByThread,
    proposalsByThread,
    checkingWaitById,
  };
}

export function buildThreadWorkSummaries(
  {
    db,
    config,
    providerRegistry,
  }: {
    db: DbConnection;
    config?: Pick<AppDeps["config"], "crossHostAllowedCallerHosts">;
    providerRegistry?: Pick<ProviderRegistryService, "isInteractiveOnly">;
  },
  roots: readonly ThreadWorkSource[],
  attentionFacts?: ReadonlyMap<string, ThreadAttentionFacts>,
  workFacts = new ThreadWorkFacts(db),
): Map<string, ThreadWorkSummary> {
  const sources = [...roots];
  const ids = sources.map((source) => source.id);

  if (ids.length === 0) return new Map();

  const facts = attentionFacts ?? readThreadAttentionFacts(db, ids);
  const stored = readStoredThreadWork(db, ids);
  const { maintenanceBases, parentQuestions } = readWorkMetadata(db, ids);

  const {
    commandsByThread,
    waitsByThread: inboxWaits,
    snoozesByThread,
    proposalsByThread,
    checkingWaitById,
  } = readThreadWorkWaits(db, ids, config);

  const retryingFailures = listRetryingFailures(db, ids);
  const openFailureByThread = new Map<string, FailureRow>();

  for (let offset = 0; offset < ids.length; offset += 400) {
    for (const row of listOpenFailures(db, ids.slice(offset, offset + 400)))
      openFailureByThread.set(row.threadId, row);
  }

  const producersByThread = new Map<string, ProducerRow>();

  for (const producer of listActiveProducers(db, ids)) {
    if (!producersByThread.has(producer.threadId))
      producersByThread.set(producer.threadId, producer);
  }

  const openMarksByThread = new Map<
    string,
    typeof threadTurnMarks.$inferSelect
  >();

  for (let offset = 0; offset < ids.length; offset += 400) {
    for (const mark of db
      .select()
      .from(threadTurnMarks)
      .where(
        and(
          inArray(threadTurnMarks.threadId, ids.slice(offset, offset + 400)),
          isNull(threadTurnMarks.endedAt),
        ),
      )
      .all()) {
      openMarksByThread.set(mark.threadId, mark);
    }
  }

  const runningOwnerInputsByThread = new Map<
    string,
    Array<{ turnId: string | null }>
  >();

  for (const input of listOwnerInputs(db, {
    threadIds: ids,
    states: ["running"],
  })) {
    const entries = runningOwnerInputsByThread.get(input.threadId) ?? [];
    entries.push({ turnId: input.turnId });
    runningOwnerInputsByThread.set(input.threadId, entries);
  }

  const waitersByThread = new Map<
    string,
    Array<{ threadId: string; createdBy: string }>
  >();

  for (const row of listPendingChatConditionsForSources(db, ids)) {
    const sourceId = row.condition.target;

    if (sourceId === null || row.condition.state === "met") continue;
    const entries = waitersByThread.get(sourceId) ?? [];
    entries.push({
      threadId: row.wait.threadId,
      createdBy: row.wait.createdBy,
    });
    waitersByThread.set(sourceId, entries);
  }

  const receiptsByThread = new Map<
    string,
    ReturnType<typeof listOutstandingReceipts>
  >();

  const deadlineWaitIds: string[] = [];

  for (const receipt of listOutstandingReceipts(db, ids)) {
    if (receipt.threadId !== receipt.rootThreadId) continue;
    const entries = receiptsByThread.get(receipt.threadId) ?? [];
    entries.push(receipt);
    receiptsByThread.set(receipt.threadId, entries);

    if (receipt.cause === "deadline" && receipt.waitId !== null)
      deadlineWaitIds.push(receipt.waitId);
  }

  const agentEventDeadlines = new Map(
    listExpiredAgentEventWaits(db, [...new Set(deadlineWaitIds)]).map(
      (wait) => [wait.id, wait.threadId],
    ),
  );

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
  const continuations = readWorkContinuations(db, ids);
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

    const snoozes = snoozesByThread.get(source.id) ?? [];

    let snoozedRequiredQuestion: ThreadWorkEvidence["snoozedRequiredQuestion"] =
      null;

    let snoozedOptionalWait: ThreadWorkWait | null = null;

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
      shelved: source.shelvedAt !== null,
      continuation: continuations.get(source.id) ?? null,
      proposal: proposalsByThread.get(source.id) ?? null,
    };

    for (const question of attention?.questions ?? []) {
      const snooze = snoozes.find((entry) => entry.questionId === question.id);

      if (snooze !== undefined) {
        if (question.question.mode === "required") {
          snoozedRequiredQuestion ??= {
            id: question.id,
            label: question.question.prompt,
            until: snooze.until ?? now,
          };
        } else {
          snoozedOptionalWait ??= {
            id: `snooze:${question.id}`,
            reason: question.question.prompt,
            actor: { kind: "user", id: null, label: "You" },
          };
        }

        continue;
      }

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

    evidence.snoozedRequiredQuestion = snoozedRequiredQuestion;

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

    const questionWait = parentQuestions.get(source.id);

    if (questionWait !== undefined) evidence.waits.push(questionWait);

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
    else evidence.activity.push(...(commandsByThread.get(source.id) ?? []));

    if (lifecycle.provisioning !== null)
      evidence.activity.push(lifecycle.provisioning);

    const entries = queue.get(source.id) ?? [];

    const returned = evidence.closed ? null : workFacts.returns.get(source.id);

    const retry =
      returned && entries.find((entry) => entry.id === returned.messageId);

    const waiting =
      retry?.waitingOn && retry.failureReason === null
        ? queuedMessageWaitingOnSchema.parse(JSON.parse(retry.waitingOn))
        : null;

    const notice =
      returned?.cleanup ??
      (waiting?.kind === "plugin"
        ? {
            kind: "waiting" as const,
            title: waiting.reason,
            detail: "Your message is saved in the original machine’s queue.",
            retryAt: undefined,
          }
        : null);

    if (returned && notice) {
      const { kind, title, detail, retryAt } = notice;
      const id = returned.messageId;

      const actor = {
        kind: "external" as const,
        id,
        label: returned.cleanup ? "Workspace cleanup" : "Message queue",
      };

      const code = "workspace-cleanup";

      (evidence.notices ??= []).push({
        id,
        code,
        title,
        text: detail,
        sourceId: source.id,
        severity: kind === "blocked" ? "warning" : "info",
        ...(retryAt !== undefined && { retryAt }),
      });

      if (kind === "blocked")
        (evidence.blockers ??= []).push({ id, code, reason: title, actor });
      else evidence.waits.push({ id, reason: title, actor });
    }

    for (const entry of entries) {
      if (notice) continue;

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
    const openFailure = openFailureByThread.get(source.id);

    const hasTimedOpenFailure =
      openFailure !== undefined &&
      openFailure.state !== "actionable" &&
      openFailure.decisionDeadline !== null;

    if (source.status === "error" && retrying !== undefined) {
      const retryReason = !isGenericFailureReason(retrying.reason)
        ? retrying.reason
        : (resolveFailedTurnDetails(db, source.id)?.message ?? retrying.reason);

      evidence.waits.push({
        id: retrying.id,
        reason: `Retrying: ${retryReason}`.slice(0, 1000),
        actor: { kind: "external", id: retrying.id, label: "Automatic retry" },
      });
    } else if (hasTimedOpenFailure && openFailure !== undefined) {
      const retryReason = !isGenericFailureReason(openFailure.reason)
        ? openFailure.reason
        : (resolveFailedTurnDetails(db, source.id, {
            turnId: openFailure.turnId,
          })?.message ?? openFailure.reason);

      evidence.waits.push({
        id: openFailure.id,
        reason: `Retrying: ${retryReason}`.slice(0, 1000),
        actor: {
          kind: "external",
          id: openFailure.id,
          label: "Automatic retry",
        },
      });
    } else if (
      source.status === "error" ||
      (openFailure !== undefined && openFailure.state === "actionable")
    ) {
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
        !evidence.activity.some(
          (activity) => activity.kind === kind && activity.phase === "running",
        )
      )
        evidence.activity.push({
          id: `${kind}:${source.id}`,
          kind,
          label: `${label}${count > 1 ? `s (${count})` : ""} running.`,
          phase: "running",
          actor: { kind: "agent", id: source.id, label },
        });
    }

    const activeProducer = producersByThread.get(source.id);

    if (
      (source.activity.activeGoalCount > 0 && activeProducer === undefined) ||
      source.activity.activePlanModeCount > 0
    ) {
      evidence.coverageComplete = false;
      evidence.unknownReason =
        source.activity.activeGoalCount > 0
          ? "A goal remains active; completion has not been established."
          : "A plan remains active; completion has not been established.";
    }

    let dismissal: ThreadWorkSummary["archive"]["dismissal"];
    let archiveHold: ThreadWorkEvidence["postponement"] = null;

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

      const hold = contribution.value.postponement;

      if (contribution.pluginId === "tidy" && hold && hold.until === null) {
        // INVARIANT: Legacy Tidy published only dismissals, so its version survives deletion of the local override.
        dismissal = hold.archiveDismissal ?? {
          count: contribution.version > 1 ? 2 : 1,
          inputSeq: 0,
        };
        archiveHold = {
          ...hold,
          reason: "Archive suggestions paused until you resume them.",
          resumeActor: {
            kind: "user",
            id: null,
            label: "Resume archive suggestions",
          },
        };
      } else if (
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

    let verifiedObjective: string | undefined;

    if (
      assessment?.basis === evidence.basis &&
      assessment.availability === "available" &&
      assessment.archiveReady
    ) {
      const bound =
        assessment.sourceSeq === conversation?.lastCompleted
          ? completion.evidence.get(source.id)
          : undefined;

      const official = selected?.pluginId === composerPredictionsId;
      evidence.assessment = confirmArchiveAssessment(
        assessment,
        bound,
        official ? completion.mode : "same-chat",
        continuations.has(source.id),
        saved?.pendingArchiveObjective,
        saved?.archiveCommitments,
        (assessment.sourceSeq ?? 0) <= (saved?.archiveInvalidThrough ?? 0),
      );

      if (evidence.assessment.archiveReady && bound) {
        verifiedObjective = evidence.assessment.objective?.goal;
        evidence.archiveDelayReason = archiveDelayReason(
          bound.completedAt,
          evidence.assessment.outcome?.kind === "action"
            ? "action"
            : "informational",
          now,
        );
      }
    }

    if (
      archiveHold &&
      (source.archivedAt === null ||
        source.deletedAt !== null ||
        !evidence.coverageComplete)
    )
      evidence.archiveHold = archiveHold;

    const openMark = openMarksByThread.get(source.id);

    const turnHasOwnerInput =
      openMark !== undefined &&
      (runningOwnerInputsByThread.get(source.id) ?? []).some(
        (input) => input.turnId === openMark.turnId || input.turnId === null,
      );

    const checkingWait =
      evidence.activity.length > 0 &&
      !evidence.activity.some(
        (item) => item.kind === "command" && item.phase === "running",
      ) &&
      openMark?.waitId !== null &&
      openMark?.waitId !== undefined &&
      !turnHasOwnerInput
        ? (checkingWaitById.get(openMark.waitId) ?? null)
        : null;

    evidence.checkingWait = checkingWait;

    const liveTurnRunning = lifecycle.turn !== null;

    const ownReceipts = (receiptsByThread.get(source.id) ?? []).filter(
      (receipt) => !isChatStallReceipt(receipt) || !liveTurnRunning,
    );

    const decision = [...ownReceipts].reverse().find((receipt) => {
      if (
        receipt.cause === "result" ||
        receipt.cause === "problem" ||
        receipt.cause === "question"
      )
        return false;

      if (
        receipt.cause === "deadline" &&
        receipt.waitId !== null &&
        agentEventDeadlines.get(receipt.waitId) === source.id &&
        evidence.activity.length > 0 &&
        checkingWait === null
      )
        return false;

      return true;
    });

    const waiters = waitersByThread.get(source.id) ?? [];

    const hasOngoing =
      evidence.activity.length > 0 ||
      lifecycle.hostWait !== null ||
      evidence.waits.length > 0;

    if (decision !== undefined) {
      const hasDeadWake = ownReceipts.some(
        (receipt) => receipt.cause === "dead-wake",
      );

      const hasOwedWaiter =
        !hasOngoing &&
        (ownReceipts.some(isChatStallReceipt)
          ? waiters.length > 0
          : waiters.some((waiter) => waiter.createdBy !== "agent"));

      evidence.decisionReceipt = {
        id: decision.id,
        summary: decision.summary,
        needsReply: hasDeadWake || hasOwedWaiter,
      };
    }

    if (snoozedOptionalWait !== null && evidence.activity.length === 0) {
      evidence.waits.push(snoozedOptionalWait);
    }

    if (source.shelvedAt === null && waiters.length > 0) {
      const distinctTitles = [...new Set(waiters.map((w) => w.threadId))];

      evidence.owesDelivery = {
        reason: chatsWaitingPhrase(distinctTitles.map(() => "A chat")),
      };
    }

    evidence.revision = digest([
      evidence.basis,
      saved?.obligationRevision ?? 0,
      source.status,
      source.runtime.displayStatus,
      source.queuedWork,
      evidence.failures.length === 0 ? source.shelvedAt : null,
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
      evidence.blockers,
      evidence.waits,
      evidence.snoozedRequiredQuestion,
      evidence.proposal,
      evidence.decisionReceipt,
      evidence.checkingWait,
      evidence.owesDelivery,
      evidence.continuation,
      evidence.postponement ?? evidence.archiveHold ?? null,
      saved?.pendingArchiveObjective,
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
      saved?.archiveInvalidThrough,
      saved?.archiveCommitments,
      evidence.assessment?.archiveReady,
      evidence.archiveDelayReason,
      evidence.assessment?.outcome,
      evidence.assessment?.reason,
      evidence.assessment?.recap,
      ...(evidence.interactiveOnly ? [true] : []),
    ]);
    const work = projectThreadWork(evidence);

    if (saved?.archiveCommitments)
      work.archive.commitments = saved.archiveCommitments;

    if (verifiedObjective) work.archive.verifiedObjective = verifiedObjective;

    if (dismissal) work.archive.dismissal = dismissal;

    if (saved?.pendingArchiveObjective)
      work.archive.pendingObjective = saved.pendingArchiveObjective;

    if (saved && !saved.corrupt)
      work.unarchiveRevision = saved.unarchiveRevision;

    if (saved && !saved.corrupt && source.deletedAt === null)
      work.producerEpoch = digest([
        source.id,
        saved.unarchiveRevision,
        saved.historyRewriteRevision,
        conversation?.lastInput ?? 0,
        conversation?.lastStarted ?? 0,
      ]);
    result.set(source.id, work);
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
