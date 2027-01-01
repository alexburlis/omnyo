import { shouldQueueFollowUpMessage } from "@omnyo/client-core";
import type {
  PromptInput,
  ThreadQueuedMessage,
  ThreadRuntimeDisplayStatus,
} from "@omnyo/domain";
import type { PendingSentMessage } from "@/hooks/cache-owners/pending-sent-messages";
import { buildOptimisticUserMessageRow } from "@/hooks/cache-owners/optimistic-user-message";
import type { OutboxEntry } from "./send-outbox-entry";
import type { StagingFollowUp } from "./staging-follow-ups";

const EMPTY: readonly PendingSentMessage[] = [];

const NO_QUEUED_MESSAGES: readonly ThreadQueuedMessage[] = [];

type ThreadMessageOutboxEntry = OutboxEntry & {
  action: Extract<OutboxEntry["action"], { kind: "thread-message" }>;
};

interface PendingFollowUp {
  submissionId: string;
  createdAt: number;
  input: PromptInput[];
  message: Partial<
    Pick<
      ThreadQueuedMessage,
      "model" | "reasoningLevel" | "permissionMode" | "serviceTier"
    >
  >;
}

export function followUpShowsInChat(
  status: ThreadRuntimeDisplayStatus | undefined,
  submissionId?: string,
  turnStartSubmissionIds?: ReadonlySet<string>,
): boolean {
  if (
    submissionId !== undefined &&
    turnStartSubmissionIds?.has(submissionId) === true
  )
    return true;

  return status === undefined || !shouldQueueFollowUpMessage(status);
}

export function queuedMessageShowsInChat(
  message: ThreadQueuedMessage,
  status: ThreadRuntimeDisplayStatus | undefined,
  turnStartSubmissionIds?: ReadonlySet<string>,
  queuePaused = false,
): boolean {
  if (queuePaused) return false;

  const submissionId = submissionIdOf(message);

  if (!submissionId) return false;

  if (
    message.failureReason !== null ||
    (message.sendAt !== null && message.waitingOn?.kind !== "provisioning") ||
    message.payload.kind !== "inline" ||
    message.initiator !== "user" ||
    message.senderThreadId !== null
  )
    return false;

  // INVARIANT: A start stays in the timeline while the scheduler selects a host, provisions its workspace and hands off to the provider. A durable blocker always wins over a local prediction.
  const wait = message.waitingOn;

  if (wait?.kind === "thread-busy" && wait.starting !== undefined)
    return wait.starting;

  const startsTurn =
    message.origin === "app" ||
    turnStartSubmissionIds?.has(submissionId) === true;

  if (wait?.kind === "provisioning" || wait?.kind === "turn-starting")
    return startsTurn;

  return (
    (wait === null || wait.kind === "thread-busy") &&
    (status === "idle" || startsTurn)
  );
}

function isWaitingFollowUp(
  entry: OutboxEntry,
  threadId: string,
): entry is ThreadMessageOutboxEntry {
  return (
    entry.action.kind === "thread-message" &&
    "threadId" in entry.action.target &&
    entry.action.target.threadId === threadId &&
    entry.state.kind === "waiting" &&
    entry.action.message.input.some(
      (part) => part.submissionId === entry.submissionId,
    )
  );
}

export function outboxEntryPlacement(
  entry: OutboxEntry,
  threadId: string,
  status: ThreadRuntimeDisplayStatus | undefined,
  turnStartSubmissionIds?: ReadonlySet<string>,
): "chat" | "queue" | "card" {
  if (!isWaitingFollowUp(entry, threadId)) return "card";

  return followUpShowsInChat(status, entry.submissionId, turnStartSubmissionIds)
    ? "chat"
    : "queue";
}

function pendingFollowUps(
  threadId: string,
  staging: readonly StagingFollowUp[],
  entries: readonly OutboxEntry[],
): PendingFollowUp[] {
  const followUps = new Map<string, PendingFollowUp>();

  for (const item of staging)
    if (item.threadId === threadId)
      followUps.set(item.submissionId, {
        submissionId: item.submissionId,
        createdAt: item.createdAt,
        input: item.input,
        message: {},
      });

  for (const entry of entries) {
    if (!isWaitingFollowUp(entry, threadId)) continue;
    const { input, ...message } = entry.action.message;

    const paths = new Map(
      entry.attachments.map((file) => [file.token, file.uploadedPath]),
    );

    followUps.set(entry.submissionId, {
      submissionId: entry.submissionId,
      createdAt: entry.createdAt,
      input: input.map((part) => {
        if (part.type !== "localImage" && part.type !== "localFile")
          return part;

        return { ...part, path: paths.get(part.path) ?? part.path };
      }),
      message,
    });
  }

  return [...followUps.values()].sort((a, b) => a.createdAt - b.createdAt);
}

function submissionIdOf(message: ThreadQueuedMessage): string | undefined {
  return message.content.find((part) => part.submissionId)?.submissionId;
}

function pendingRow(args: {
  threadId: string;
  submissionId: string;
  createdAt: number;
  input: ThreadQueuedMessage["content"];
}): PendingSentMessage {
  const row = buildOptimisticUserMessageRow({
    submissionId: args.submissionId,
    createdAt: args.createdAt,
    input: args.input,
    clientRequestId: null,
    mode: "auto",
    threadId: args.threadId,
    threadStatus: null,
  });

  return { row, accepted: false, supersededAtSeq: null };
}

function optimisticQueuedFollowUp(
  threadId: string,
  followUp: PendingFollowUp,
): ThreadQueuedMessage {
  return {
    id: `optimistic-queued-${followUp.submissionId}`,
    origin: null,
    originPluginId: null,
    initiator: "user",
    senderThreadId: null,
    threadId,
    content: followUp.input.map((part) => ({
      ...part,
      submissionId: followUp.submissionId,
    })),
    model: followUp.message.model ?? "pending",
    reasoningLevel: followUp.message.reasoningLevel ?? "medium",
    permissionMode: followUp.message.permissionMode ?? "auto",
    serviceTier: followUp.message.serviceTier ?? "default",
    groupWithNext: false,
    sendAt: null,
    waitingOn: { kind: "thread-busy" },
    failureReason: null,
    payload: { kind: "inline" },
    editable: false,
    createdAt: followUp.createdAt,
    updatedAt: followUp.createdAt,
  };
}

export function projectThreadDelivery(
  threadId: string,
  status: ThreadRuntimeDisplayStatus | undefined,
  staging: readonly StagingFollowUp[],
  entries: readonly OutboxEntry[],
  queue: readonly ThreadQueuedMessage[],
  turnStartSubmissionIds?: ReadonlySet<string>,
  queuePaused = false,
) {
  const timeline: PendingSentMessage[] = [];
  const queued: ThreadQueuedMessage[] = [];
  const localQueue: ThreadQueuedMessage[] = [];
  const queuedIds = new Set<string>();
  const known = new Set<string>();
  const ephemeral = new Set<string>();

  for (const message of queue) {
    if (message.threadId !== threadId) continue;
    const id = submissionIdOf(message);

    if (id) known.add(id);

    if (
      id &&
      queuedMessageShowsInChat(
        message,
        status,
        turnStartSubmissionIds,
        queuePaused,
      )
    ) {
      timeline.push(
        pendingRow({
          threadId,
          submissionId: id,
          createdAt: message.createdAt,
          input: message.content,
        }),
      );
    } else {
      queued.push(message);

      if (id) queuedIds.add(id);
    }
  }

  for (const followUp of pendingFollowUps(threadId, staging, entries)) {
    const { submissionId, createdAt, input } = followUp;

    if (known.has(submissionId)) continue;

    if (
      followUpShowsInChat(status, submissionId, turnStartSubmissionIds) &&
      !queuePaused
    ) {
      const row = pendingRow({
        threadId,
        submissionId,
        createdAt,
        input,
      });

      timeline.push(row);

      // INVARIANT: A failed IndexedDB write must be able to retract a staged bubble.
      if (!entries.some((entry) => entry.submissionId === submissionId))
        ephemeral.add(row.row.id);
    } else {
      queuedIds.add(submissionId);
      localQueue.push(optimisticQueuedFollowUp(threadId, followUp));
    }
  }

  return {
    timeline: timeline.length
      ? timeline.sort((a, b) => a.row.createdAt - b.row.createdAt)
      : EMPTY,
    queued: queued.length ? queued : NO_QUEUED_MESSAGES,
    localQueue: localQueue.length ? localQueue : NO_QUEUED_MESSAGES,
    queuedIds,
    ephemeral,
    turnStartSubmissionIds,
    paused: new Set(
      entries
        .filter((entry) => entry.state.kind === "paused")
        .map((entry) => entry.submissionId),
    ),
  };
}
