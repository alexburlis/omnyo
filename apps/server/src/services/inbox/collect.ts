import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import {
  listHostsByIds,
  listThreadsWithPendingInteractionState,
  queuedThreadMessages,
  threadPluginMetadata,
  threads,
  threadTurnMarks,
  type DbConnection,
} from "@omnyo/db";
import {
  buildInboxSnapshot,
  delegatedActivity,
  describeExplicitWaitDeferral,
  formatErrorWithCode,
  isGenericFailureReason,
  isChatStallReceipt,
  projectInboxFamily,
  type InboxChatFacts,
  type InboxEntry,
  type InboxFamilyFacts,
  type InboxFailureFacts,
  type InboxSnapshot,
  type InboxWaitFacts,
  type ThreadListEntry,
  type ThreadWorkInput,
  type ThreadWorkActor,
} from "@omnyo/domain";
import type { AppDeps } from "../../types.js";
import { readWorkContinuations } from "../threads/thread-completion.js";
import { toThreadListEntryResponses } from "../threads/thread-runtime-display.js";
import { readActiveRootWorkSignals } from "../threads/thread-work.js";
import { ThreadWorkFacts } from "../threads/thread-work-facts.js";
import { resolveFailedTurnDetails } from "../threads/turn-failed.js";
import { isAdmittingToInbox } from "./admission.js";
import { listFamilyThreads, type InboxThreadRow } from "./family.js";
import { readTurnProgress } from "./turn-progress.js";
import {
  getLatestMove,
  listLatestEndedTurnMarks,
  listExpiredAgentEventWaits,
  listActiveProducers,
  listConditions,
  listOpenFailures,
  listOpenWaits,
  listOutstandingReceipts,
  listOwnerInputs,
  listPendingChatConditionsForSources,
  type FailureRow,
  type WaitRow,
} from "./store.js";

type CollectDeps = Parameters<typeof toThreadListEntryResponses>[0] &
  Pick<AppDeps, "db">;

function groupBy<T>(
  rows: readonly T[],
  key: (row: T) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();

  for (const row of rows) {
    const id = key(row);
    const group = groups.get(id);

    if (group) group.push(row);
    else groups.set(id, [row]);
  }

  return groups;
}

function listInboxRoots(
  db: DbConnection,
  rootIds: readonly string[] | undefined,
  ownerUserId?: string,
): InboxThreadRow[] {
  if (rootIds?.length === 0) return [];

  return db
    .select()
    .from(threads)
    .where(
      and(
        rootIds === undefined ? undefined : inArray(threads.id, [...rootIds]),
        ownerUserId === undefined
          ? undefined
          : eq(threads.ownerUserId, ownerUserId),
        isNull(threads.deletedAt),
        eq(threads.visibility, "visible"),
        eq(threads.pluginHome, false),
        isNull(threads.parentThreadId),
        isNull(threads.lifecycleOwnerThreadId),
        or(isNull(threads.archivedAt), isNotNull(threads.shelvedAt)),
      ),
    )
    .all();
}

interface FailureRetryMetadata {
  sendAt: number | null;
  attempt: number | null;
}

function failureFacts(
  db: DbConnection,
  retryByMessageId: ReadonlyMap<string, FailureRetryMetadata>,
  failure: FailureRow,
  queuedCount: number,
  scheduledCount: number,
): InboxFailureFacts {
  const retry =
    failure.retryQueuedMessageId === null
      ? undefined
      : retryByMessageId.get(failure.retryQueuedMessageId);

  const needsFallback =
    isGenericFailureReason(failure.reason) || failure.errorCode === null;

  const resolved = needsFallback
    ? resolveFailedTurnDetails(db, failure.threadId, { turnId: failure.turnId })
    : null;

  const reason = !isGenericFailureReason(failure.reason)
    ? failure.reason
    : (resolved?.message ?? failure.reason);

  const errorCode = failure.errorCode ?? resolved?.code ?? null;

  return {
    id: failure.id,
    state:
      failure.state === "resolved" ||
      (failure.state === "held" &&
        retry === undefined &&
        failure.decisionDeadline === null)
        ? "actionable"
        : failure.state,
    reason,
    errorCode,
    retryAt: retry?.sendAt ?? (retry === undefined ? null : failure.updatedAt),
    decisionDeadline: failure.decisionDeadline,
    attempt: retry?.attempt ?? null,
    maxAttempts: null,
    canResume: true,
    outwardEffectRan: true,
    queuedCount,
    scheduledCount,
    incident:
      failure.incidentKey === null
        ? null
        : {
            key: failure.incidentKey,
            label: failure.incidentLabel ?? reason,
            resetAt: failure.resetAt,
          },
  };
}

function waitFacts(
  wait: WaitRow,
  conditions: ReturnType<typeof listConditions>,
  titleOf: (threadId: string) => string | null,
  actor: ThreadWorkActor | undefined,
): InboxWaitFacts {
  const own = conditions;
  const chat = own.find((condition) => condition.kind === "chat");

  return {
    id: wait.id,
    threadId: wait.threadId,
    kind:
      wait.explicitPhase !== null && actor?.kind !== "thread"
        ? "event"
        : wait.kind,
    status: wait.status === "closed" ? "dispatched" : wait.status,
    forText: wait.forText,
    ...(wait.explicitPhase !== null &&
    wait.explicitPhase !== "closed" &&
    wait.explicitWaitingOn !== null
      ? { deferralReason: describeExplicitWaitDeferral(wait.explicitWaitingOn) }
      : {}),
    createdBy: wait.createdBy,
    ownerAccepted: wait.ownerAccepted,
    deadline: wait.deadline,
    nextCheckAt: wait.nextCheckAt,
    checkCount: wait.checkCount,
    reminderAt: wait.reminderAt,
    readiness: wait.readiness,
    conditions: own.map((condition) => ({
      key: condition.conditionKey,
      kind: condition.kind,
      target: condition.target,
      label: condition.label,
      met: condition.state === "met",
    })),
    proposalKind:
      wait.status === "proposed" || wait.proposalKind === "stop-waiting"
        ? wait.proposalKind
        : null,
    proposalReceiptId: wait.proposalReceiptId,
    questionId: wait.questionId,
    behindTitle:
      actor?.kind === "thread" && wait.explicitPhase !== null
        ? actor.label
        : chat?.target == null
          ? null
          : titleOf(chat.target),
  };
}

export function collectInboxEntries(
  deps: CollectDeps,
  options: {
    now: number;
    rootIds?: readonly string[];
    ownerUserId?: string;
  } = { now: Date.now() },
): InboxEntry[] {
  const db = deps.db;

  const roots = listInboxRoots(db, options.rootIds, options.ownerUserId).filter(
    (root) => !isAdmittingToInbox(root.id),
  );

  const continuations = readWorkContinuations(
    db,
    roots.map(({ id }) => id),
  );

  const memberIds = roots.map((root) => root.id);

  const families = listFamilyThreads(db, memberIds, {
    excludeHandoffPredecessors: true,
  });

  const children = roots.flatMap((root) =>
    (families.get(root.id) ?? []).filter(
      (row) =>
        row.ownerUserId === root.ownerUserId &&
        row.parentThreadId !== null &&
        row.visibility === "visible" &&
        row.archivedAt === null &&
        row.shelvedAt === null &&
        row.originKind === null,
    ),
  );

  const childrenByParent = groupBy(children, (child) => child.parentThreadId!);
  const familyIds = [...memberIds, ...children.map((child) => child.id)];

  const workFacts = new ThreadWorkFacts(db);

  const allEntries = toThreadListEntryResponses(deps, {
    threads: listThreadsWithPendingInteractionState(db, {
      threadIds: familyIds,
      includeHidden: true,
    }),
    workFacts,
  });

  const rootIds = new Set(memberIds);
  const entries = new Map<string, ThreadListEntry>();

  for (const entry of allEntries) {
    if (rootIds.has(entry.id)) entries.set(entry.id, entry);
  }

  const delegated = delegatedActivity(allEntries);

  const disconnectedHostIds = new Set<string>();

  for (const entry of entries.values()) {
    if (
      entry.runtime.displayStatus === "waiting-for-host" &&
      entry.environmentHostId !== null
    )
      disconnectedHostIds.add(entry.environmentHostId);
  }

  const disconnectedHosts = new Map(
    listHostsByIds(db, [...disconnectedHostIds]).map((host) => [host.id, host]),
  );

  const receipts = listOutstandingReceipts(
    db,
    roots.map((root) => root.id),
  );

  const deadlineWaitIds = receipts.flatMap((receipt) =>
    receipt.cause === "deadline" && receipt.waitId !== null
      ? [receipt.waitId]
      : [],
  );

  const agentEventDeadlines = new Map(
    listExpiredAgentEventWaits(db, [...new Set(deadlineWaitIds)]).map(
      (wait) => [wait.id, wait.threadId],
    ),
  );

  const waits = listOpenWaits(db, memberIds).filter(
    (wait) =>
      !wait.explicitPhase ||
      wait.explicitPhase === "waiting" ||
      wait.explicitPhase === "claimed",
  );

  const conditions = listConditions(
    db,
    waits.map((wait) => wait.id),
  );

  const failures = listOpenFailures(db, familyIds);

  const retryQueuedMessageIds = [
    ...new Set(
      failures.flatMap((failure) =>
        failure.retryQueuedMessageId === null
          ? []
          : [failure.retryQueuedMessageId],
      ),
    ),
  ];

  const retryByMessageId = new Map<string, FailureRetryMetadata>(
    retryQueuedMessageIds.length === 0
      ? []
      : db
          .select({
            id: queuedThreadMessages.id,
            sendAt: queuedThreadMessages.sendAt,
            attempt: queuedThreadMessages.retryAttempt,
          })
          .from(queuedThreadMessages)
          .where(
            and(
              inArray(queuedThreadMessages.id, retryQueuedMessageIds),
              isNull(queuedThreadMessages.failureReason),
            ),
          )
          .all()
          .map((row) => [row.id, { sendAt: row.sendAt, attempt: row.attempt }]),
  );

  const runningInputs = listOwnerInputs(db, {
    threadIds: memberIds,
    states: ["running"],
  });

  const producers = listActiveProducers(db, memberIds);

  const marks =
    memberIds.length === 0
      ? []
      : db
          .select()
          .from(threadTurnMarks)
          .where(
            and(
              inArray(threadTurnMarks.threadId, memberIds),
              isNull(threadTurnMarks.endedAt),
            ),
          )
          .all();

  const queued = memberIds.flatMap((id) => workFacts.queue.get(id) ?? []);

  const automationIds = new Map<string, string>();

  for (const row of roots.length === 0
    ? []
    : db
        .select({
          threadId: threadPluginMetadata.threadId,
          metadata: threadPluginMetadata.metadataJson,
        })
        .from(threadPluginMetadata)
        .where(
          and(
            eq(threadPluginMetadata.pluginId, "automations"),
            inArray(
              threadPluginMetadata.threadId,
              roots.map((root) => root.id),
            ),
          ),
        )
        .all()) {
    let parsed: unknown;

    try {
      parsed = JSON.parse(row.metadata);
    } catch {
      continue;
    }

    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "automationId" in parsed &&
      typeof parsed.automationId === "string"
    )
      automationIds.set(row.threadId, parsed.automationId);
  }

  const rootTitles = new Map(roots.map((root) => [root.id, root.title]));
  const failuresByThread = groupBy(failures, (row) => row.threadId);

  const queuedByThread = groupBy(
    queued.filter((row) => row.payloadKind === "inline"),
    (row) => row.threadId,
  );

  const marksByThread = groupBy(marks, (row) => row.threadId);
  const producersByThread = groupBy(producers, (row) => row.threadId);
  const inputsByThread = groupBy(runningInputs, (row) => row.threadId);

  const waitsByThread = groupBy(
    waits.map((wait, index) => ({ wait, index })),
    (row) => row.wait.threadId,
  );

  const waitById = new Map(waits.map((wait) => [wait.id, wait]));
  const conditionsByWait = groupBy(conditions, (row) => row.waitId);
  const receiptsByRoot = groupBy(receipts, (row) => row.rootThreadId);

  const titleOf = (threadId: string): string | null =>
    entries.get(threadId)?.title ?? rootTitles.get(threadId) ?? null;

  const pendingChatConditionsBySource = new Map<
    string,
    ReturnType<typeof listPendingChatConditionsForSources>
  >();

  const ownerStallReceiptIds = new Set<string>();

  const callbackSourceIds = new Set([
    ...roots.map((root) => root.id),
    ...receipts.flatMap((receipt) =>
      isChatStallReceipt(receipt) ? [receipt.threadId] : [],
    ),
  ]);

  const pendingChatConditions = listPendingChatConditionsForSources(db, [
    ...callbackSourceIds,
  ]);

  const agentStallSourceIds = [
    ...new Set(
      pendingChatConditions.flatMap((row) =>
        row.condition.target !== null &&
        row.condition.state === "pending" &&
        row.condition.stallReceiptId !== null &&
        (row.wait.status === "live" || row.wait.status === "evaluating") &&
        row.wait.createdBy === "agent"
          ? [row.condition.target]
          : [],
      ),
    ),
  ];

  const latestEndedTurnMarksBySource = listLatestEndedTurnMarks(
    db,
    agentStallSourceIds,
  );

  for (const row of pendingChatConditions) {
    const source = row.condition.target;

    if (source === null) continue;

    if (
      row.condition.state === "pending" &&
      row.condition.stallReceiptId !== null &&
      (row.wait.status === "live" || row.wait.status === "evaluating") &&
      (row.wait.createdBy !== "agent" ||
        latestEndedTurnMarksBySource.get(source)?.endedOutcome === "stopped")
    )
      ownerStallReceiptIds.add(row.condition.stallReceiptId);

    const forSource = pendingChatConditionsBySource.get(source);

    if (forSource === undefined) {
      pendingChatConditionsBySource.set(source, [row]);
    } else {
      forSource.push(row);
    }
  }

  const rootSignalsByRoot = readActiveRootWorkSignals(
    db,
    roots.map((root) => root.id),
    options.now,
  );

  const result: InboxEntry[] = [];

  for (const root of roots) {
    const continuation = continuations.get(root.id);
    const rootSignals = rootSignalsByRoot.get(root.id);
    const pluginWaits = rootSignals?.pluginWaits ?? [];

    const members = [root];
    const display = delegated.get(root.id)?.work;
    const sourceId = display?.nextActors[0]?.id;

    const agents =
      display?.primary.label === "working"
        ? display.nextActors.flatMap((actor) =>
            actor.id
              ? [{ threadId: actor.id, ...readTurnProgress(db, actor.id) }]
              : [],
          )
        : [];

    const childTurn = agents[0];

    const chats: InboxChatFacts[] = members.map((member) => {
      const entry = entries.get(member.id);
      const work = entry?.work ?? null;
      const failure = failuresByThread.get(member.id)?.at(-1);

      const memberQueued = queuedByThread.get(member.id) ?? [];

      const ownerQueued = memberQueued.filter((row) => row.ownerQueued);

      const scheduled = ownerQueued.filter(
        (row) => row.sendAt !== null && row.sendAt > options.now,
      ).length;

      const mark = marksByThread.get(member.id)?.[0];
      const producer = producersByThread.get(member.id)?.[0];

      const runtime = entry?.runtime.displayStatus ?? member.status;

      const host = entry?.environmentHostId
        ? disconnectedHosts.get(entry.environmentHostId)
        : undefined;

      const hostEpisode =
        runtime === "waiting-for-host"
          ? {
              hostName:
                host?.ownerUserId === root.ownerUserId ? host.name : null,
            }
          : null;

      const liveTurn =
        runtime === "starting" ||
        runtime === "active" ||
        runtime === "stopping";

      const active = work?.activity.find((item) => item.phase === "running");

      const queuedOnly =
        !liveTurn && !childTurn && !active && (work?.activity.length ?? 0) > 0;

      const working =
        liveTurn ||
        display?.primary.label === "working" ||
        (failure === undefined && (work?.activity.length ?? 0) > 0);

      const running =
        working ||
        (hostEpisode === null &&
          failure === undefined &&
          producer !== undefined);

      const turn = liveTurn ? readTurnProgress(db, member.id) : null;

      const turnHasOwnerInput =
        mark !== undefined &&
        (inputsByThread.get(member.id) ?? []).some(
          (input) => input.turnId === mark.turnId || input.turnId === null,
        );

      const markWait =
        mark?.waitId === null || mark?.waitId === undefined
          ? undefined
          : waitById.get(mark.waitId);

      const checkingWaitId =
        running &&
        mark !== undefined &&
        markWait !== undefined &&
        (markWait.kind === "check" || markWait.kind === "join") &&
        !work?.activity.some(
          (item) => item.kind === "command" && item.phase === "running",
        ) &&
        !turnHasOwnerInput
          ? markWait.id
          : null;

      const snoozes = (waitsByThread.get(member.id) ?? [])
        .map(({ wait }) => wait)
        .filter((wait) => wait.kind === "date" && wait.questionId !== null);

      const questionFacts = (input: ThreadWorkInput) => {
        const snooze = snoozes.find((wait) => wait.questionId === input.id);

        return {
          id: input.id,
          revision: snooze?.questionRevision ?? 0,
          label: input.label,
          permission: input.kind === "permission",
          ...(input.textOnly && { textOnly: true }),
          snoozedUntil: snooze?.deadline ?? null,
        };
      };

      return {
        threadId: member.id,
        title: member.title ?? member.titleFallback ?? "Untitled chat",
        isRoot: member.id === root.id,
        hidden: member.visibility === "hidden",
        running,
        working,
        ...(display && sourceId
          ? {
              delegated: {
                label: display.primary.label,
                text: display.primary.reason.text,
                threadId: sourceId,
              },
            }
          : {}),
        queuedOnly,
        runningLabel:
          (childTurn
            ? [display?.primary.reason.text, childTurn.note]
                .filter(Boolean)
                .join(" · ")
            : null) ??
          turn?.note ??
          active?.label ??
          work?.activity[0]?.label ??
          producer?.label ??
          null,
        runningProgress: childTurn?.progress ?? turn?.progress ?? null,
        ...(work?.interactiveOnly &&
          work.primary.label === "blocked" && {
            blockedLabel: work.primary.reason.text,
          }),
        waitingLabel: null,
        queuedOwnerWork: ownerQueued.length > scheduled,
        checkingWaitId,
        requiredQuestions: (work?.requiredInput ?? []).map(questionFacts),
        optionalQuestions: (work?.optionalInput ?? []).map(questionFacts),
        failure:
          failure === undefined
            ? null
            : failureFacts(
                db,
                retryByMessageId,
                failure,
                ownerQueued.length - scheduled,
                scheduled,
              ),
        hostEpisode,
        coverageGap: null,
      };
    });

    const familyWaits = members
      .flatMap((member) => waitsByThread.get(member.id) ?? [])
      .sort((left, right) => left.index - right.index)
      .map(({ wait }) => wait)
      .filter((wait) => !(wait.kind === "date" && wait.questionId !== null))
      .map((wait) =>
        waitFacts(
          wait,
          conditionsByWait.get(wait.id) ?? [],
          titleOf,
          entries
            .get(wait.threadId)
            ?.work?.waits.find(({ id }) => id === wait.id)?.actor,
        ),
      );

    for (const member of members) {
      for (const row of (queuedByThread.get(member.id) ?? []).filter(
        (item) =>
          item.autoSendAllowedAfterStop &&
          item.failureReason === null &&
          item.sendAt !== null &&
          item.sendAt > options.now,
      )) {
        if (row.ownerQueued) {
          familyWaits.push({
            id: row.id,
            threadId: member.id,
            kind: "send-later",
            status: "live",
            forText: "Your message sends",
            createdBy: "owner",
            ownerAccepted: true,
            deadline: row.sendAt,
            nextCheckAt: null,
            checkCount: 0,
            reminderAt: null,
            readiness: "all",
            conditions: [],
            proposalKind: null,
            proposalReceiptId: null,
            questionId: null,
            behindTitle: null,
          });
        } else if (row.senderThreadId !== null) {
          familyWaits.push({
            id: row.id,
            threadId: member.id,
            kind: "date",
            status: "live",
            forText: `Message from ${titleOf(row.senderThreadId) ?? "another chat"}`,
            createdBy: "agent",
            ownerAccepted: false,
            deadline: row.sendAt,
            nextCheckAt: null,
            checkCount: 0,
            reminderAt: null,
            readiness: "all",
            conditions: [],
            proposalKind: null,
            proposalReceiptId: null,
            questionId: null,
            behindTitle: null,
          });
        }
      }
    }

    const rootEntry = entries.get(root.id);
    const work = rootEntry?.work ?? null;
    const assessment = work?.assessment;

    const existingWaitIds = new Set(familyWaits.map((wait) => wait.id));

    for (const wait of pluginWaits) {
      if (existingWaitIds.has(wait.id)) continue;
      existingWaitIds.add(wait.id);
      familyWaits.push({
        id: wait.id,
        threadId: root.id,
        kind: "event",
        status: "live",
        forText: wait.reason,
        createdBy: "agent",
        ownerAccepted: true,
        deadline: null,
        nextCheckAt: null,
        checkCount: 0,
        reminderAt: null,
        readiness: "all",
        conditions: [],
        proposalKind: null,
        proposalReceiptId: null,
        questionId: null,
        behindTitle: null,
      });
    }

    const waiters = (pendingChatConditionsBySource.get(root.id) ?? [])
      .filter(({ condition }) => condition.state !== "met")
      .map(({ wait }) => ({
        threadId: wait.threadId,
        title: titleOf(wait.threadId) ?? "A chat",
        createdBy: wait.createdBy,
      }));

    const failureById = new Map(
      chats
        .map((chat) => chat.failure)
        .filter((failure): failure is InboxFailureFacts => failure !== null)
        .map((failure) => [failure.id, failure]),
    );

    const facts: InboxFamilyFacts = {
      ...(continuation ? { continuation } : {}),
      rootId: root.id,
      projectId: root.projectId,
      title: root.title ?? root.titleFallback ?? "Untitled chat",
      createdAt: root.createdAt,
      lastActivityAt: Math.max(
        root.createdAt,
        root.lastMessageAt ?? 0,
        root.latestAttentionAt,
        ...members.map((member) =>
          Math.max(
            member.createdAt,
            member.lastMessageAt ?? 0,
            member.latestAttentionAt,
          ),
        ),
      ),
      archivedAt: root.archivedAt,
      shelvedAt: root.shelvedAt,
      automationId: automationIds.get(root.id) ?? null,
      chats,
      receipts: (receiptsByRoot.get(root.id) ?? [])
        .filter(
          (receipt) =>
            receipt.threadId === root.id &&
            (!isChatStallReceipt(receipt) ||
              ownerStallReceiptIds.has(receipt.id)),
        )
        .map((receipt) => {
          let summary = receipt.summary;

          if (receipt.cause === "problem") {
            const stripped = summary.replace(/^Failed:\s*/iu, "");

            const linked =
              receipt.outcomeRef === null
                ? undefined
                : failureById.get(receipt.outcomeRef);

            if (linked !== undefined && isGenericFailureReason(stripped)) {
              summary = formatErrorWithCode(
                `Failed: ${linked.reason}`,
                linked.errorCode,
              );
            } else if (linked !== undefined && linked.errorCode) {
              summary = formatErrorWithCode(summary, linked.errorCode);
            }
          }

          return {
            id: receipt.id,
            seq: receipt.seq,
            threadId: receipt.threadId,
            fromTitle:
              receipt.threadId === root.id ? null : titleOf(receipt.threadId),
            cause: receipt.cause,
            summary,
            waitId: receipt.waitId,
            agentEventDeadline:
              receipt.waitId !== null &&
              agentEventDeadlines.get(receipt.waitId) === receipt.threadId,
            createdAt: receipt.createdAt,
          };
        }),
      waits: familyWaits,
      waiters,
      assessment:
        work?.primary.reason.code === "unverified-work"
          ? {
              fresh: true,
              availability: "skipped",
              reason: work.primary.reason.text,
              ask: null,
              recap: null,
              suggestion: false,
              archiveReady: false,
              archiveEligible: false,
            }
          : {
              fresh:
                assessment !== undefined &&
                assessment.availability !== "stale" &&
                assessment.availability !== "missing",
              availability: assessment?.availability ?? "missing",
              reason:
                assessment?.reason ?? "No completion assessment is available.",
              ask: assessment?.ask ?? null,
              recap: assessment?.recap ?? null,
              suggestion: assessment?.suggestion === "available",
              archiveReady: work?.archive.recommended ?? false,
              archiveEligible: work?.archive.eligible ?? false,
            },
    };

    const projected = projectInboxFamily(facts);

    const affectedSubchats = (childrenByParent.get(root.id) ?? []).flatMap(
      (child) => {
        const failure = failuresByThread.get(child.id)?.at(-1);

        if (!failure) return [];

        return [
          {
            threadId: child.id,
            title: child.title ?? child.titleFallback ?? "Untitled chat",
            reason: formatErrorWithCode(failure.reason, failure.errorCode),
          },
        ];
      },
    );

    if (affectedSubchats.length) projected.affectedSubchats = affectedSubchats;

    if (projected.running && agents.length)
      projected.running.agents = agents.map(({ threadId, note }) => ({
        threadId,
        note,
      }));
    result.push(projected);
  }

  return result;
}

export function collectInboxSnapshot(
  deps: CollectDeps,
  now: number = Date.now(),
  ownerUserId?: string,
): InboxSnapshot {
  const entries = collectInboxEntries(deps, { now, ownerUserId });
  const latest = getLatestMove(deps.db, ownerUserId);

  const revision = createHash("sha256")
    .update(
      JSON.stringify(
        entries.map((entry) => [
          entry.threadId,
          entry.latch,
          entry.view,
          entry.state,
          entry.reason.text,
          ...(entry.affectedSubchats ?? []),
        ]),
      ),
    )
    .digest("hex")
    .slice(0, 16);

  return buildInboxSnapshot({
    entries,
    now,
    revision,
    lastMove:
      latest === null || latest.undoneAt !== null
        ? null
        : {
            moveId: latest.id,
            kind: latest.kind,
            threadId: latest.rootThreadId,
            at: latest.createdAt,
          },
  });
}

export function collectInboxEntry(
  deps: CollectDeps,
  rootId: string,
  now: number = Date.now(),
  ownerUserId?: string,
): InboxEntry | null {
  return (
    collectInboxEntries(deps, { now, rootIds: [rootId], ownerUserId })[0] ??
    null
  );
}
