import { formatErrorWithCode } from "./error-codes.js";
import { z } from "zod";
import {
  queuedMessageWaitingOnSchema,
  serverUpdateWaitCopy,
  type QueuedMessageWaitingOn,
} from "./queued-message.js";
import {
  chatRequestHandleSchema,
  threadQuestionInputSchema,
} from "./thread-attention.js";
import type { ThreadWorkLabel } from "./thread-work.js";

const MINUTE = 60_000;

const HOUR = 60 * MINUTE;

const DAY = 24 * HOUR;

export const INBOX_DISPLAY_MAX = 3;

export const INBOX_DEFAULT_WAIT_MS = 7 * DAY;

export const INBOX_AGENT_WAIT_CAP_MS = 30 * DAY;

export const INBOX_REMINDER_MS = 14 * DAY;

export const INBOX_RETRY_DECISION_MS = 30_000;

export const INBOX_HOST_EPISODE_MS = 24 * HOUR;

export const INBOX_STALL_GRACE_MS = 10 * MINUTE;

export const INBOX_GOAL_VERDICT_HOLD_MS = 15 * MINUTE;

export const INBOX_CHECK_MAX_INTERVAL_MS = DAY;

export const INBOX_UNDO_TOAST_MS = 10_000;

export const INBOX_FOR_TEXT_MAX = 60;

export const inboxViewValues = [
  "inbox",
  "waiting",
  "running",
  "resting",
  "archive",
] as const;

export const inboxViewSchema = z.enum(inboxViewValues);

export type InboxView = z.infer<typeof inboxViewSchema>;

export const inboxStateValues = [
  "needs-you",
  "failed",
  "blocked",
  "finished",
  "working",
  "waiting",
  "resting",
  "archive",
] as const;

export const inboxStateSchema = z.enum(inboxStateValues);

export type InboxState = z.infer<typeof inboxStateSchema>;

export const inboxReasonKindValues = [
  "question",
  "failure",
  "unverified",
  "decision",
  "ask",
  "deliver",
  "recap",
  "unassessed",
  "activity",
  "wait",
  "none",
] as const;

export const inboxReasonKindSchema = z.enum(inboxReasonKindValues);

export type InboxReasonKind = z.infer<typeof inboxReasonKindSchema>;

export const inboxCardKindValues = [
  "question",
  "result",
  "returned",
  "problem",
  "runs",
  "chain",
] as const;

export const inboxCardKindSchema = z.enum(inboxCardKindValues);

export type InboxCardKind = z.infer<typeof inboxCardKindSchema>;

export const inboxReceiptCauseValues = [
  "result",
  "question",
  "problem",
  "coverage-gap",
  "deadline",
  "partial",
  "dead-wake",
  "your-date",
  "reminder",
  "proposal",
  "stall",
  "late-result",
  "chain",
  "catch-up",
  "post-failed",
] as const;

export const inboxReceiptCauseSchema = z.enum(inboxReceiptCauseValues);

export type InboxReceiptCause = z.infer<typeof inboxReceiptCauseSchema>;

const RETURNED_CAUSES: ReadonlySet<InboxReceiptCause> = new Set([
  "deadline",
  "partial",
  "dead-wake",
  "reminder",
  "late-result",
]);

export function isReturnedCause(cause: InboxReceiptCause): boolean {
  return RETURNED_CAUSES.has(cause);
}

const WORK_REPORT_CAUSES: ReadonlySet<InboxReceiptCause> = new Set([
  "result",
  "problem",
  "question",
]);

export const inboxWaitKindValues = [
  "chat",
  "check",
  "event",
  "report",
  "date",
  "send-later",
  "join",
] as const;

export const inboxWaitKindSchema = z.enum(inboxWaitKindValues);

export type InboxWaitKind = z.infer<typeof inboxWaitKindSchema>;

export const inboxWaitStatusValues = [
  "proposed",
  "live",
  "evaluating",
  "dispatched",
  "closed",
] as const;

export const inboxWaitStatusSchema = z.enum(inboxWaitStatusValues);

export type InboxWaitStatus = z.infer<typeof inboxWaitStatusSchema>;

export const inboxWaitCreatorValues = ["agent", "owner", "automation"] as const;

export const inboxWaitCreatorSchema = z.enum(inboxWaitCreatorValues);

export type InboxWaitCreator = z.infer<typeof inboxWaitCreatorSchema>;

export const inboxProducerKindValues = ["goal"] as const;

export const inboxProducerKindSchema = z.enum(inboxProducerKindValues);

export type InboxProducerKind = z.infer<typeof inboxProducerKindSchema>;

export const inboxProducerVerdictValues = [
  "unmet",
  "met",
  "limit",
  "stopped",
  "failed",
] as const;

export const inboxProducerVerdictSchema = z.enum(inboxProducerVerdictValues);

export type InboxProducerVerdict = z.infer<typeof inboxProducerVerdictSchema>;

export const inboxConditionKindValues = [
  "chat",
  "check",
  "event",
  "report",
  "date",
] as const;

export const inboxConditionKindSchema = z.enum(inboxConditionKindValues);

export type InboxConditionKind = z.infer<typeof inboxConditionKindSchema>;

export const inboxOwnerInputKindValues = [
  "message",
  "answer",
  "happened",
  "resume",
  "send-later",
] as const;

export const inboxOwnerInputKindSchema = z.enum(inboxOwnerInputKindValues);

export type InboxOwnerInputKind = z.infer<typeof inboxOwnerInputKindSchema>;

export const inboxOwnerInputStateValues = [
  "queued",
  "running",
  "owed",
  "handed-off",
  "covered",
  "waived",
] as const;

export const inboxOwnerInputStateSchema = z.enum(inboxOwnerInputStateValues);

export type InboxOwnerInputState = z.infer<typeof inboxOwnerInputStateSchema>;

export const inboxFailureStateValues = [
  "deciding",
  "held",
  "actionable",
  "resolved",
] as const;

export const inboxFailureStateSchema = z.enum(inboxFailureStateValues);

export type InboxFailureState = z.infer<typeof inboxFailureStateSchema>;

export const inboxFailureViewSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  turnId: z.string().nullable(),
  requestId: z.string().nullable(),
  state: inboxFailureStateSchema,
  reason: z.string(),
  resolvedBy: z.string().nullable(),
});

export type InboxFailureView = z.infer<typeof inboxFailureViewSchema>;

export const inboxFailureListResponseSchema = z.object({
  failures: z.array(inboxFailureViewSchema),
});

export type InboxFailureListResponse = z.infer<
  typeof inboxFailureListResponseSchema
>;

export const inboxFailureAcknowledgeRequestSchema = z.object({
  turnId: z.string().trim().min(1).max(256).nullable(),
  reason: z.string().trim().min(1).max(1000),
});

export type InboxFailureAcknowledgeRequest = z.infer<
  typeof inboxFailureAcknowledgeRequestSchema
>;

export const inboxFailureAcknowledgeResponseSchema = z.object({
  failure: inboxFailureViewSchema,
  acknowledged: z.boolean(),
});

export type InboxFailureAcknowledgeResponse = z.infer<
  typeof inboxFailureAcknowledgeResponseSchema
>;

export const inboxProposalKindValues = [
  "report",
  "watch",
  "wait",
  "stop-waiting",
  "shelve",
  "archive",
] as const;

export const inboxProposalKindSchema = z.enum(inboxProposalKindValues);

export type InboxProposalKind = z.infer<typeof inboxProposalKindSchema>;

export const inboxCauseSchema = z.object({
  receiptId: z.string(),
  cause: inboxReceiptCauseSchema,
  threadId: z.string(),
  fromTitle: z.string().nullable(),
  summary: z.string(),
  at: z.number(),
});

export type InboxCause = z.infer<typeof inboxCauseSchema>;

export const inboxPrimarySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("answer") }),
  z.object({
    kind: z.literal("accept-proposal"),
    proposalKind: inboxProposalKindSchema,
    receiptId: z.string().nullable().optional(),
    checks: z.array(z.string()).optional(),
    waitId: z.string().nullable(),
    label: z.string(),
  }),
  z.object({ kind: z.literal("ok"), thenWaits: z.string().nullable() }),
  z.object({
    kind: z.literal("reply"),
    waiterTitles: z.array(z.string()),
  }),
  z.object({ kind: z.literal("archive") }),
  z.object({ kind: z.literal("your-call") }),
  z.object({
    kind: z.literal("resume"),
    targetThreadId: z.string(),
    targetTitle: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("problem-chooser"),
    targetThreadId: z.string(),
    retryAllowed: z.boolean(),
  }),
  z.object({
    kind: z.literal("keep-waiting"),
    waitId: z.string(),
    until: z.number(),
  }),
  z.object({ kind: z.literal("remind-later"), waitId: z.string() }),
  z.object({ kind: z.literal("continue-with-result"), waitId: z.string() }),
  z.object({
    kind: z.literal("archive-runs"),
    mode: z.enum(["done", "older"]),
    threadIds: z.array(z.string()).min(1),
  }),
  z.object({
    kind: z.literal("resume-all-at-reset"),
    resetAt: z.number(),
    threadIds: z.array(z.string()).min(2),
  }),
]);

export type InboxPrimary = z.infer<typeof inboxPrimarySchema>;

export function isInboxPrimaryReadyToArchive(primary: InboxPrimary): boolean {
  return (
    primary.kind === "archive" ||
    (primary.kind === "archive-runs" && primary.mode === "done")
  );
}

export const inboxRowActionValues = [
  "archive",
  "wait",
  "reply",
  "shelf",
] as const;

export const inboxRowActionSchema = z.enum(inboxRowActionValues);

export type InboxRowAction = z.infer<typeof inboxRowActionSchema>;

export const inboxCardSchema = z.object({
  kind: inboxCardKindSchema,
  causes: z.array(inboxCauseSchema),
  primary: inboxPrimarySchema,
  actions: z.array(inboxRowActionSchema),
  questionIds: z.array(z.string()),
  textOnly: z.boolean().optional(),
  questionMode: threadQuestionInputSchema.shape.mode.nullable(),
  questionFrom: z.string().nullable(),
  snoozedQuestionUntil: z.number().nullable(),
  stillOnYou: z.string().nullable(),
  notAssessed: z.string().nullable(),
  failure: z
    .object({
      threadId: z.string(),
      reason: z.string(),
      errorCode: z.string().nullable().optional(),
      queuedCount: z.number().int().nonnegative(),
      scheduledCount: z.number().int().nonnegative(),
    })
    .nullable(),
  since: z.number(),
});

export type InboxCard = z.infer<typeof inboxCardSchema>;

export const inboxWaitingGroupSchema = z.enum(["on-you", "comes-back"]);

export type InboxWaitingGroup = z.infer<typeof inboxWaitingGroupSchema>;

export const inboxWaitingKindSchema = z.enum([
  "check",
  "scheduled",
  "retry",
  "chat",
  "event",
]);

export type InboxWaitingKind = z.infer<typeof inboxWaitingKindSchema>;

export const inboxWaitingRowSchema = z.object({
  group: inboxWaitingGroupSchema,
  kind: inboxWaitingKindSchema,
  reason: z.string(),
  waitId: z.string().nullable(),
  waitThreadId: z.string().optional(),
  returnAt: z.number().nullable(),
  checkAt: z.number().nullable(),
  checkCount: z.number().int().nonnegative(),
  checking: z.boolean(),
  guaranteed: z.boolean(),
  behind: z.string().nullable(),
  retry: z
    .object({
      at: z.number().nullable(),
      attempt: z.number().int().nullable(),
      maxAttempts: z.number().int().nullable(),
    })
    .nullable(),
  questionId: z.string().nullable(),
});

export type InboxWaitingRow = z.infer<typeof inboxWaitingRowSchema>;

export const inboxGroupMemberSchema = z.object({
  failure: inboxCardSchema.shape.failure.unwrap().optional(),
  threadId: z.string(),
  title: z.string(),
  primary: inboxPrimarySchema,
  causes: z.array(inboxCauseSchema),
  since: z.number(),
  latch: z.string(),
});

export type InboxGroupMember = z.infer<typeof inboxGroupMemberSchema>;

export const inboxRunningProgressSchema = z.object({
  done: z.number().int().nonnegative(),
  total: z.number().int().positive(),
});

export type InboxRunningProgress = z.infer<typeof inboxRunningProgressSchema>;

export const inboxEntrySchema = z.object({
  threadId: z.string(),
  projectId: z.string(),
  title: z.string(),
  shelved: z.boolean(),
  automationId: z.string().nullable(),
  state: inboxStateSchema,
  reason: z.object({
    kind: inboxReasonKindSchema,
    text: z.string(),
    threadId: z.string(),
  }),
  recap: z.string().nullable(),
  archiveReady: z.boolean(),
  optionalQuestion: z
    .object({ id: z.string(), label: z.string(), threadId: z.string() })
    .nullable(),
  pendingResults: z.number().int().nonnegative(),
  view: inboxViewSchema,
  card: inboxCardSchema.nullable(),
  waiting: inboxWaitingRowSchema.nullable(),
  running: z
    .object({
      label: z.string(),
      progress: inboxRunningProgressSchema.nullable(),
      queued: z.literal(true).optional(),
      agents: z
        .array(z.object({ threadId: z.string(), note: z.string().nullable() }))
        .optional(),
    })
    .nullable(),
  affectedSubchats: z
    .array(
      z.object({ threadId: z.string(), title: z.string(), reason: z.string() }),
    )
    .optional(),
  runs: z.array(inboxGroupMemberSchema).nullable(),
  incident: z
    .object({
      key: z.string(),
      label: z.string(),
      resetAt: z.number().nullable(),
      members: z.array(inboxGroupMemberSchema),
    })
    .nullable(),
  sortAt: z.number(),
  latch: z.string(),
});

export type InboxEntry = z.infer<typeof inboxEntrySchema>;

export const inboxCountsSchema = z.object({
  needsYou: z.number().int().nonnegative(),
  inbox: z.number().int().nonnegative(),
  questions: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
  waiting: z.number().int().nonnegative(),
  onYou: z.array(z.string()),
  nextBackAt: z.number().nullable(),
});

export type InboxCounts = z.infer<typeof inboxCountsSchema>;

export const inboxSnapshotSchema = z.object({
  revision: z.string(),
  generatedAt: z.number(),
  inbox: z.array(inboxEntrySchema),
  waiting: z.array(inboxEntrySchema),
  running: z.array(inboxEntrySchema),
  shelf: z.array(inboxEntrySchema),
  counts: inboxCountsSchema,
  lastMove: z
    .object({
      moveId: z.string(),
      kind: z.string(),
      threadId: z.string(),
      at: z.number(),
    })
    .nullable(),
});

export type InboxSnapshot = z.infer<typeof inboxSnapshotSchema>;

export interface InboxQuestionFacts {
  id: string;
  revision: number;
  label: string;
  permission: boolean;
  textOnly?: boolean;
  snoozedUntil: number | null;
}

export interface InboxFailureFacts {
  id: string;
  state: Exclude<InboxFailureState, "resolved">;
  reason: string;
  errorCode?: string | null;
  retryAt: number | null;
  decisionDeadline: number | null;
  attempt: number | null;
  maxAttempts: number | null;
  canResume: boolean;
  outwardEffectRan: boolean;
  queuedCount: number;
  scheduledCount: number;
  incident: { key: string; label: string; resetAt: number | null } | null;
}

export interface InboxChatFacts {
  delegated?: { label: string; text: string; threadId: string };
  threadId: string;
  title: string;
  isRoot: boolean;
  hidden?: boolean;
  running: boolean;
  working: boolean;
  runningLabel: string | null;
  queuedOnly?: boolean;
  runningProgress: InboxRunningProgress | null;
  blockedLabel?: string;
  waitingLabel: string | null;
  queuedOwnerWork: boolean;
  checkingWaitId: string | null;
  requiredQuestions: InboxQuestionFacts[];
  optionalQuestions: InboxQuestionFacts[];
  failure: InboxFailureFacts | null;
  hostEpisode: { hostName: string | null } | null;
  coverageGap: string | null;
}

export interface InboxConditionFacts {
  key: string;
  kind: InboxConditionKind;
  target: string | null;
  label: string;
  met: boolean;
}

export interface InboxWaitFacts {
  id: string;
  threadId: string;
  kind: InboxWaitKind;
  status: Exclude<InboxWaitStatus, "closed">;
  forText: string;
  deferralReason?: string | null;
  createdBy: InboxWaitCreator;
  ownerAccepted: boolean;
  deadline: number | null;
  nextCheckAt: number | null;
  checkCount: number;
  reminderAt: number | null;
  readiness: "all" | "any";
  conditions: InboxConditionFacts[];
  proposalKind: InboxProposalKind | null;
  proposalReceiptId: string | null;
  questionId: string | null;
  behindTitle: string | null;
}

export interface InboxReceiptFacts {
  id: string;
  seq: number;
  threadId: string;
  fromTitle: string | null;
  cause: InboxReceiptCause;
  summary: string;
  waitId: string | null;
  createdAt: number;
  agentEventDeadline?: boolean;
}

export interface InboxAssessmentFacts {
  ask: string | null;
  recap: string | null;
  fresh: boolean;
  availability:
    | "missing"
    | "checking"
    | "available"
    | "stale"
    | "disabled"
    | "failed"
    | "skipped";
  reason: string;
  suggestion: boolean;
  archiveReady: boolean;
  archiveEligible: boolean;
}

export interface InboxWaiterFacts {
  threadId: string;
  title: string;
  createdBy: InboxWaitCreator;
}

export interface InboxFamilyFacts {
  rootId: string;
  projectId: string;
  title: string;
  createdAt: number;
  lastActivityAt?: number;
  archivedAt: number | null;
  shelvedAt: number | null;
  automationId: string | null;
  chats: InboxChatFacts[];
  receipts: InboxReceiptFacts[];
  waits: InboxWaitFacts[];
  waiters: InboxWaiterFacts[];
  assessment: InboxAssessmentFacts;
  continuation?: { threadId: string; title: string };
}

export function isChatStallReceipt(receipt: {
  cause: string;
  waitId: string | null;
}): boolean {
  return receipt.cause === "stall" && receipt.waitId === null;
}

export function chatsWaitingPhrase(titles: readonly string[]): string {
  const last = titles.at(-1) ?? "A chat";

  const names =
    titles.length <= 1 ? last : `${titles.slice(0, -1).join(", ")} and ${last}`;

  return `${names} ${titles.length > 1 ? "are" : "is"} waiting`;
}

function distinctWaiters(
  waiters: readonly InboxWaiterFacts[],
): InboxWaiterFacts[] {
  return [
    ...new Map(waiters.map((waiter) => [waiter.threadId, waiter])).values(),
  ];
}

function ownerWaiters(facts: InboxFamilyFacts): InboxWaiterFacts[] {
  return distinctWaiters(
    facts.waiters.filter((waiter) => waiter.createdBy !== "agent"),
  );
}

function deliverReason(facts: InboxFamilyFacts): string {
  return `${chatsWaitingPhrase(
    distinctWaiters(facts.waiters).map((waiter) => waiter.title),
  )} on this chat`;
}

export function inboxStateFromWorkLabel(
  label: ThreadWorkLabel,
  code: string,
  options?: { archived?: boolean; shelved?: boolean },
): InboxState {
  if (options?.archived) return "archive";

  switch (label) {
    case "needs-you":
      return "needs-you";
    case "working":
      return "working";
    case "failed":
      return "failed";
    case "blocked":
      return "blocked";
    case "waiting":
      return "waiting";
    case "external":
    case "ready-to-archive":
      return "finished";
    case "open":
      return options?.shelved || code === "shelved" ? "resting" : "finished";
  }
}

function rootChatOf(facts: InboxFamilyFacts): InboxChatFacts | undefined {
  return facts.chats.find((chat) => chat.isRoot);
}

function liveWaits(facts: InboxFamilyFacts): InboxWaitFacts[] {
  return facts.waits.filter(
    (wait) =>
      wait.threadId === facts.rootId &&
      wait.status !== "proposed" &&
      wait.kind !== "send-later",
  );
}

function questionCandidates(facts: InboxFamilyFacts) {
  const root = rootChatOf(facts);

  if (!root) return [];

  return [
    ...root.requiredQuestions.map((question) => ({
      chat: root,
      question,
      mode: "required" as const,
    })),
    ...root.optionalQuestions.map((question) => ({
      chat: root,
      question,
      mode: "optional" as const,
    })),
  ];
}

function actionableFailure(facts: InboxFamilyFacts): {
  chat: InboxChatFacts;
  failure: InboxFailureFacts;
} | null {
  const root = rootChatOf(facts);

  return root?.failure?.state === "actionable"
    ? { chat: root, failure: root.failure }
    : null;
}

function hasTimedHold(failure: InboxFailureFacts): boolean {
  return failure.retryAt !== null || failure.decisionDeadline !== null;
}

function heldFailure(facts: InboxFamilyFacts): InboxFailureFacts | null {
  const rootFailure = rootChatOf(facts)?.failure;

  return rootFailure &&
    rootFailure.state !== "actionable" &&
    hasTimedHold(rootFailure)
    ? rootFailure
    : null;
}

function ownerReceipts(facts: InboxFamilyFacts): InboxReceiptFacts[] {
  const root = rootChatOf(facts);

  return facts.receipts.filter((receipt) => {
    if (receipt.threadId !== facts.rootId) return false;

    if (receipt.cause === "stall") return !root?.running;

    return true;
  });
}

function isResumedAgentDeadline(
  facts: InboxFamilyFacts,
  receipt: InboxReceiptFacts,
): boolean {
  const root = rootChatOf(facts);

  return (
    receipt.cause === "deadline" &&
    receipt.agentEventDeadline === true &&
    receipt.threadId === facts.rootId &&
    root !== undefined &&
    root.working &&
    root.checkingWaitId === null
  );
}

function isWorkReport(
  facts: InboxFamilyFacts,
  receipt: InboxReceiptFacts,
): boolean {
  return (
    WORK_REPORT_CAUSES.has(receipt.cause) ||
    isResumedAgentDeadline(facts, receipt)
  );
}

function toCause(receipt: InboxReceiptFacts): InboxCause {
  return {
    receiptId: receipt.id,
    cause: receipt.cause,
    threadId: receipt.threadId,
    fromTitle: receipt.fromTitle,
    summary: receipt.summary,
    at: receipt.createdAt,
  };
}

function waitReturnAt(wait: InboxWaitFacts): number | null {
  if (wait.kind === "report") return wait.reminderAt ?? wait.deadline;

  return wait.deadline;
}

function earliest(values: readonly (number | null)[]): number | null {
  let best: number | null = null;

  for (const value of values)
    if (value !== null && (best === null || value < best)) best = value;

  return best;
}

function pendingProposal(facts: InboxFamilyFacts) {
  return facts.waits.find(
    (wait) =>
      wait.threadId === facts.rootId &&
      (wait.status === "proposed" || wait.proposalKind === "stop-waiting") &&
      wait.proposalKind !== null &&
      wait.proposalKind !== "archive",
  );
}

function proposalLabel(wait: InboxWaitFacts): string {
  switch (wait.proposalKind) {
    case "report":
      return `On you: ${wait.forText}?`;
    case "watch":
      return `Watch: ${wait.forText}?`;
    case "stop-waiting":
      return `Stop waiting: ${wait.forText}?`;
    case "shelve":
      return "Shelve?";
    default:
      return `Wait: ${wait.forText}`;
  }
}

function hasOngoingWork(facts: InboxFamilyFacts): boolean {
  const root = rootChatOf(facts);

  return (
    Boolean(root && (root.running || root.hostEpisode !== null)) ||
    liveWaits(facts).length > 0
  );
}

function hostWaitReason(facts: InboxFamilyFacts): string | null {
  const host = rootChatOf(facts)?.hostEpisode ?? null;

  return host
    ? `Waiting for ${host.hostName?.trim() || "the execution machine"} to reconnect.`
    : null;
}

function thenWaits(facts: InboxFamilyFacts): string | null {
  const waits = liveWaits(facts);

  const first = [...waits].sort(
    (a, b) =>
      (waitReturnAt(a) ?? Number.MAX_SAFE_INTEGER) -
      (waitReturnAt(b) ?? Number.MAX_SAFE_INTEGER),
  )[0];

  if (first) return first.forText;

  const root = rootChatOf(facts);
  const running = root?.running ? root : undefined;

  return (
    running?.runningLabel ??
    (running ? "Work continues" : hostWaitReason(facts))
  );
}

function resultPrimary(
  facts: InboxFamilyFacts,
  receipts: readonly InboxReceiptFacts[],
): InboxPrimary {
  const proposal = pendingProposal(facts);

  if (proposal)
    return {
      kind: "accept-proposal",
      proposalKind: proposal.proposalKind ?? "wait",
      waitId: proposal.id,
      receiptId: proposal.proposalReceiptId,
      checks: proposal.conditions.flatMap((condition) =>
        condition.kind === "event" && condition.target
          ? [condition.target]
          : [],
      ),
      label: proposalLabel(proposal),
    };

  const newest = (cause: InboxReceiptCause) =>
    [...receipts]
      .reverse()
      .find(
        (receipt) =>
          receipt.cause === cause && !isResumedAgentDeadline(facts, receipt),
      );

  if (newest("dead-wake")) return { kind: "reply", waiterTitles: [] };

  const deadline = newest("deadline") ?? newest("partial");

  if (deadline?.waitId)
    return {
      kind: "keep-waiting",
      waitId: deadline.waitId,
      until: deadline.createdAt + INBOX_DEFAULT_WAIT_MS,
    };

  const reminder = newest("reminder");

  if (reminder?.waitId)
    return { kind: "remind-later", waitId: reminder.waitId };

  const late = newest("late-result");

  if (late?.waitId)
    return { kind: "continue-with-result", waitId: late.waitId };

  if (hasOngoingWork(facts)) return { kind: "ok", thenWaits: thenWaits(facts) };

  const owed = receipts.some(isChatStallReceipt)
    ? distinctWaiters(facts.waiters)
    : ownerWaiters(facts);

  if (owed.length > 0)
    return { kind: "reply", waiterTitles: owed.map((waiter) => waiter.title) };

  if (facts.shelvedAt !== null) return { kind: "ok", thenWaits: null };

  if (
    facts.waiters.length === 0 &&
    ownerAsk(facts) === null &&
    isAssessed(facts) &&
    facts.assessment.archiveReady &&
    facts.assessment.archiveEligible
  )
    return { kind: "archive" };

  if (
    isAssessed(facts) &&
    !facts.assessment.archiveReady &&
    facts.assessment.suggestion
  )
    return { kind: "reply", waiterTitles: [] };

  return { kind: "your-call" };
}

function isAssessed(facts: InboxFamilyFacts): boolean {
  return (
    facts.assessment.fresh && facts.assessment.availability === "available"
  );
}

function deriveCheckingState(facts: InboxFamilyFacts): {
  checkingWaitId: string | null;
  checking: boolean;
} {
  const checkingWaitId = rootChatOf(facts)?.checkingWaitId ?? null;

  return {
    checkingWaitId,
    checking: checkingWaitId !== null,
  };
}

function notAssessedReason(facts: InboxFamilyFacts): string | null {
  const { assessment } = facts;

  if (isAssessed(facts)) return null;

  if (assessment.availability === "missing") return null;

  if (!assessment.fresh) return "The chat changed since its assessment.";

  return assessment.reason;
}

function cardKind(receipts: readonly InboxReceiptFacts[]): InboxCardKind {
  if (receipts.some((receipt) => isReturnedCause(receipt.cause)))
    return "returned";

  if (receipts.some((receipt) => receipt.cause === "chain")) return "chain";

  return "result";
}

function rowActions(kind: InboxCardKind): InboxRowAction[] {
  if (kind === "question") return [];

  if (kind === "problem") return ["archive", "reply", "shelf"];

  return ["archive", "wait", "reply", "shelf"];
}

function stillOnYou(facts: InboxFamilyFacts): string | null {
  const report = liveWaits(facts).find((wait) => wait.kind === "report");

  return report ? report.forText : null;
}

function snoozedQuestion(facts: InboxFamilyFacts) {
  const snoozed = questionCandidates(facts).filter(
    ({ question }) => question.snoozedUntil !== null,
  );

  return snoozed.find(({ mode }) => mode === "required") ?? snoozed[0] ?? null;
}

function ownerAsk(facts: InboxFamilyFacts): string | null {
  const { assessment } = facts;

  if (
    facts.shelvedAt !== null ||
    !assessment.fresh ||
    assessment.availability !== "available"
  )
    return null;

  const ask = assessment.ask?.trim();

  if (
    !ask ||
    hasOngoingWork(facts) ||
    heldFailure(facts) !== null ||
    snoozedQuestion(facts) !== null
  )
    return null;

  return ask;
}

function failureSummary(
  chat: InboxChatFacts,
  failure: InboxFailureFacts,
): NonNullable<InboxCard["failure"]> {
  return {
    threadId: chat.threadId,
    reason: failure.reason,
    ...(failure.errorCode ? { errorCode: failure.errorCode } : {}),
    queuedCount: failure.queuedCount,
    scheduledCount: failure.scheduledCount,
  };
}

function latchOf(card: InboxCard | null, view: InboxView): string {
  if (card === null) return view;

  return [
    view,
    card.kind,
    JSON.stringify(
      card.primary.kind === "accept-proposal"
        ? { ...card.primary, checks: undefined }
        : card.primary,
    ),
    ...card.causes.map((cause) => cause.receiptId),
    ...card.questionIds,
    ...(card.questionMode === null ? [] : [card.questionMode]),
  ].join("|");
}

function familyActivityAt(facts: InboxFamilyFacts): number {
  return Math.max(facts.createdAt, facts.lastActivityAt ?? 0);
}

function entry(
  facts: InboxFamilyFacts,
  fields: Pick<InboxEntry, "view"> &
    Partial<
      Pick<InboxEntry, "card" | "waiting" | "running" | "sortAt" | "incident">
    >,
): InboxEntry {
  const card = fields.card ?? null;

  return {
    threadId: facts.rootId,
    projectId: facts.projectId,
    title: facts.title,
    shelved: facts.shelvedAt !== null,
    automationId: facts.automationId,
    ...decideInboxState(facts),
    view: fields.view,
    card,
    waiting: fields.waiting ?? null,
    running: fields.running ?? null,
    runs: null,
    incident: fields.incident ?? null,
    sortAt:
      fields.sortAt ?? Math.max(familyActivityAt(facts), card?.since ?? 0),
    latch: latchOf(card, fields.view),
  };
}

function baseCard(
  facts: InboxFamilyFacts,
  kind: InboxCardKind,
  primary: InboxPrimary,
  receipts: readonly InboxReceiptFacts[],
  since: number,
): InboxCard {
  const snoozed = snoozedQuestion(facts);

  return {
    kind,
    causes: receipts.map(toCause),
    primary,
    actions: rowActions(kind),
    questionIds: [],
    questionMode: null,
    questionFrom: null,
    snoozedQuestionUntil:
      kind === "question" ? null : (snoozed?.question.snoozedUntil ?? null),
    stillOnYou: kind === "question" ? null : stillOnYou(facts),
    notAssessed: null,
    failure: null,
    since,
  };
}

function questionEntry(
  facts: InboxFamilyFacts,
  open: ReturnType<typeof questionCandidates>,
  receipts: readonly InboxReceiptFacts[],
  since: number,
): InboxEntry {
  const card = baseCard(facts, "question", { kind: "answer" }, receipts, since);

  const questionMode = open.some(({ mode }) => mode === "required")
    ? "required"
    : "optional";

  const root = rootChatOf(facts);
  const running = root?.running ? root : undefined;

  return entry(facts, {
    view: "inbox",
    card: {
      ...card,
      actions:
        questionMode === "required" ? card.actions : rowActions("result"),
      questionIds: open.map(({ question }) => question.id),
      ...(open.every(({ question }) => question.textOnly) && {
        textOnly: true,
      }),
      questionMode,
      questionFrom: null,
    },
    running: running
      ? {
          label: running.runningLabel ?? "Working",
          progress: running.runningProgress,
          ...(running.queuedOnly && { queued: true as const }),
        }
      : null,
  });
}

function runningEntry(
  facts: InboxFamilyFacts,
  chat: InboxChatFacts,
): InboxEntry {
  return entry(facts, {
    view: "running",
    running: {
      label: chat.runningLabel ?? "Working",
      progress: chat.runningProgress,
      ...(chat.queuedOnly && { queued: true as const }),
    },
  });
}

const WAITING_KIND: Readonly<Record<InboxWaitKind, InboxWaitingKind>> = {
  check: "check",
  join: "chat",
  chat: "chat",
  date: "scheduled",
  "send-later": "scheduled",
  event: "event",
  report: "event",
};

function scheduledSends(facts: InboxFamilyFacts): InboxWaitFacts[] {
  return facts.waits.filter(
    (wait) => wait.threadId === facts.rootId && wait.kind === "send-later",
  );
}

function waitingReason(wait: InboxWaitFacts): string {
  if (wait.deferralReason) return wait.deferralReason;

  const [condition] = wait.conditions;

  if (
    wait.kind === "event" &&
    wait.conditions.length === 1 &&
    condition?.kind === "event" &&
    !condition.met
  ) {
    const capacity = /^mac-capacity:[^:]+:([1-9][0-9]?):\//u.exec(
      condition.target ?? "",
    );

    if (capacity)
      return `Waiting for RAM pressure to drop and free disk space to exceed ${capacity[1]}%`;
  }

  return wait.forText;
}

function waitingRow(
  facts: InboxFamilyFacts,
  checkingWaitId: string | null,
): InboxWaitingRow | null {
  const waits = liveWaits(facts);
  const sends = scheduledSends(facts);
  const report = waits.find((wait) => wait.kind === "report");
  const held = heldFailure(facts);
  const snoozed = snoozedQuestion(facts);
  const child = rootChatOf(facts)?.delegated;

  const hostReason =
    hostWaitReason(facts) ?? (child?.label === "waiting" ? child.text : null);

  const checking =
    checkingWaitId === null
      ? null
      : (waits.find((wait) => wait.id === checkingWaitId) ?? null);

  const byReturn = (a: InboxWaitFacts, b: InboxWaitFacts) =>
    (waitReturnAt(a) ?? Number.MAX_SAFE_INTEGER) -
    (waitReturnAt(b) ?? Number.MAX_SAFE_INTEGER);

  const primaryWait =
    report ??
    checking ??
    [...waits].sort(byReturn)[0] ??
    [...sends].sort(byReturn)[0] ??
    null;

  if (
    primaryWait === null &&
    held === null &&
    snoozed === null &&
    hostReason === null
  )
    return null;

  const returnAt = earliest([
    ...waits.map(waitReturnAt),
    ...sends.map(waitReturnAt),
    snoozed?.question.snoozedUntil ?? null,
    held?.retryAt ?? held?.decisionDeadline ?? null,
  ]);

  const checkAt = earliest(
    waits
      .filter((wait) => wait.kind === "check" || wait.kind === "join")
      .map((wait) => wait.nextCheckAt),
  );

  const reason = primaryWait
    ? hostReason && !report && !checking
      ? `${hostReason} ${primaryWait.forText}`
      : waitingReason(primaryWait)
    : held
      ? `Retrying: ${held.reason}`
      : (hostReason ?? snoozed?.question.label ?? "Waiting");

  const kind: InboxWaitingKind =
    primaryWait !== null
      ? WAITING_KIND[primaryWait.kind]
      : held
        ? "retry"
        : hostReason !== null
          ? "event"
          : "scheduled";

  return {
    group: report ? "on-you" : "comes-back",
    kind,
    reason: waits.length > 1 ? `${waits.length} waits · ${reason}` : reason,
    waitId: primaryWait?.id ?? null,
    ...(primaryWait === null ? {} : { waitThreadId: primaryWait.threadId }),
    returnAt,
    checkAt,
    checkCount: primaryWait?.checkCount ?? 0,
    checking: checking !== null,
    guaranteed: returnAt !== null,
    behind: primaryWait?.behindTitle ?? null,
    retry: held
      ? {
          at: held.retryAt,
          attempt: held.attempt,
          maxAttempts: held.maxAttempts,
        }
      : null,
    questionId: primaryWait === null ? (snoozed?.question.id ?? null) : null,
  };
}

function workBlocker(facts: InboxFamilyFacts): InboxChatFacts | undefined {
  const root = rootChatOf(facts);

  return root?.blockedLabel !== undefined ? root : undefined;
}

export function decideInboxState(
  facts: InboxFamilyFacts,
): Pick<
  InboxEntry,
  | "state"
  | "reason"
  | "recap"
  | "archiveReady"
  | "optionalQuestion"
  | "pendingResults"
> {
  const root = rootChatOf(facts);

  const assessed =
    facts.assessment.fresh && facts.assessment.availability === "available";

  const recap = assessed ? facts.assessment.recap : null;

  const receipts = ownerReceipts(facts).sort((a, b) => a.seq - b.seq);

  const pendingResults = receipts.filter(
    (receipt) => receipt.cause === "result",
  ).length;

  const open = questionCandidates(facts).filter(
    ({ question }) => question.snoozedUntil === null,
  );

  const optional = open.find(({ mode }) => mode === "optional");

  const result = (
    state: InboxState,
    kind: InboxReasonKind,
    text: string,
    threadId = facts.rootId,
    optionalQuestion: InboxEntry["optionalQuestion"] = optional
      ? {
          id: optional.question.id,
          label: optional.question.label,
          threadId: optional.chat.threadId,
        }
      : null,
  ) => ({
    state,
    reason: { kind, text, threadId },
    recap,
    pendingResults,
    optionalQuestion,
    archiveReady:
      state === "finished" &&
      kind !== "ask" &&
      facts.shelvedAt === null &&
      assessed &&
      facts.assessment.archiveReady &&
      facts.assessment.archiveEligible,
  });

  if (facts.archivedAt !== null)
    return result(
      inboxStateFromWorkLabel("open", "archived", { archived: true }),
      "none",
      "",
    );

  if (facts.continuation)
    return {
      ...result(
        inboxStateFromWorkLabel("open", "continued"),
        "recap",
        `Continued in ${facts.continuation.title}`,
        facts.continuation.threadId,
      ),
      recap: null,
      archiveReady: false,
      pendingResults: 0,
    };

  const required =
    open.find(
      ({ mode, question }) => mode === "required" && !question.textOnly,
    ) ?? open.find(({ mode }) => mode === "required");

  const questionResult = ({ chat, question }: (typeof open)[number]) =>
    result(
      inboxStateFromWorkLabel(
        open.every((item) => item.question.textOnly) ? "blocked" : "needs-you",
        "required-input",
      ),
      "question",
      question.label,
      chat.threadId,
      null,
    );

  if (required) return questionResult(required);
  const failed = actionableFailure(facts);

  if (failed)
    return result(
      inboxStateFromWorkLabel("failed", "run-failed"),
      "failure",
      formatErrorWithCode(
        `Failed: ${failed.failure.reason}`,
        failed.failure.errorCode,
      ),
      facts.rootId,
    );

  const gap = root?.coverageGap ? root : undefined;

  if (gap)
    return result(
      inboxStateFromWorkLabel("needs-you", "unverified-work"),
      "unverified",
      gap.coverageGap ?? "Work ownership could not be verified.",
      facts.rootId,
    );

  const decision = [...receipts]
    .reverse()
    .find((receipt) => !isWorkReport(facts, receipt));

  const proposal = pendingProposal(facts);

  if (proposal)
    return result(
      inboxStateFromWorkLabel("needs-you", "proposal"),
      "decision",
      proposalLabel(proposal),
      facts.rootId,
    );

  if (decision) {
    const needsReply = resultPrimary(facts, receipts).kind === "reply";

    return result(
      inboxStateFromWorkLabel(
        needsReply ? "blocked" : "needs-you",
        "decision-receipt",
      ),
      "decision",
      decision.summary,
      facts.rootId,
    );
  }

  const child = root?.delegated;

  if (child && child.label !== "working") {
    if (child.label === "needs-you")
      return result("needs-you", "question", child.text, child.threadId);

    if (child.label === "blocked")
      return result("blocked", "failure", child.text, child.threadId);
  }

  const ask = ownerAsk(facts);

  if (ask && child?.label !== "working")
    return result(inboxStateFromWorkLabel("open", "assessed-ask"), "ask", ask);

  const { checkingWaitId, checking } = deriveCheckingState(facts);

  const running = root?.running ? root : undefined;
  const working = root?.working ? root : undefined;
  const snoozed = snoozedQuestion(facts);

  const activity = (chat: InboxChatFacts, badge = false) =>
    result(
      inboxStateFromWorkLabel("working", "owned-work"),
      "activity",
      chat.runningLabel ?? "Working",
      facts.rootId,
      badge && optional
        ? {
            id: optional.question.id,
            label: optional.question.label,
            threadId: optional.chat.threadId,
          }
        : null,
    );

  const waiting = (row: InboxWaitingRow) =>
    result(
      inboxStateFromWorkLabel("waiting", "external-wait"),
      "wait",
      row.reason,
    );

  if (working && (!checking || child?.label === "working")) {
    const row = snoozed?.mode === "required" ? waitingRow(facts, null) : null;

    return row ? waiting(row) : activity(running ?? working, true);
  }

  const blocker = workBlocker(facts);

  if (!running && blocker?.blockedLabel !== undefined)
    return result(
      inboxStateFromWorkLabel("blocked", "blocked"),
      "ask",
      blocker.blockedLabel,
      facts.rootId,
    );

  const owesDelivery = facts.shelvedAt === null && facts.waiters.length > 0;

  const deliver = () =>
    result(
      inboxStateFromWorkLabel("waiting", "owes-delivery"),
      "deliver",
      deliverReason(facts),
    );

  if (receipts.length > 0) {
    const continues = hasOngoingWork(facts);

    if (owesDelivery && !continues) return deliver();

    if (continues)
      return running
        ? activity(running)
        : result(
            inboxStateFromWorkLabel("waiting", "external-wait"),
            "wait",
            waitingRow(facts, checkingWaitId)?.reason ?? "Waiting",
          );
  } else {
    if (checking) {
      const row = waitingRow(facts, checkingWaitId);

      if (row) return waiting(row);
    }

    if (snoozed !== null && (snoozed.mode === "required" || !running)) {
      const row = waitingRow(facts, null);

      if (row) return waiting(row);
    }

    if (running) return activity(running);
    const row = waitingRow(facts, null);

    if (row) return waiting(row);

    if (owesDelivery) return deliver();

    if (facts.shelvedAt !== null)
      return result(
        inboxStateFromWorkLabel("open", "shelved", { shelved: true }),
        "none",
        "",
      );
  }

  if (assessed)
    return result(
      inboxStateFromWorkLabel("open", "assessed-open"),
      "recap",
      facts.assessment.reason,
    );
  const missing = notAssessedReason(facts);

  return result(
    inboxStateFromWorkLabel("open", "assessment-unavailable"),
    "unassessed",
    missing ?? "No completion assessment is available.",
  );
}

export function projectInboxFamily(facts: InboxFamilyFacts): InboxEntry {
  const root = rootChatOf(facts);

  if (facts.archivedAt !== null) return entry(facts, { view: "archive" });

  const activityAt = familyActivityAt(facts);

  if (facts.continuation)
    return entry(facts, {
      view: facts.shelvedAt === null ? "inbox" : "resting",
      card: baseCard(facts, "result", { kind: "your-call" }, [], activityAt),
    });

  const receipts = ownerReceipts(facts).sort((a, b) => a.seq - b.seq);

  const latestReceiptAt = receipts.reduce(
    (max, receipt) => Math.max(max, receipt.createdAt),
    0,
  );

  const latestAt = Math.max(activityAt, latestReceiptAt);

  const open = questionCandidates(facts).filter(
    ({ question }) => question.snoozedUntil === null,
  );

  if (open.some(({ mode }) => mode === "required"))
    return questionEntry(facts, open, receipts, latestAt);

  const failed = actionableFailure(facts);

  if (failed) {
    const { chat, failure } = failed;

    const primary: InboxPrimary = failure.canResume
      ? {
          kind: "resume",
          targetThreadId: facts.rootId,
          targetTitle: null,
        }
      : {
          kind: "problem-chooser",
          targetThreadId: facts.rootId,
          retryAllowed: !failure.outwardEffectRan,
        };

    const card = baseCard(facts, "problem", primary, receipts, latestAt);

    return entry(facts, {
      view: "inbox",
      card: { ...card, failure: failureSummary(chat, failure) },
      incident:
        failure.incident === null ? null : { ...failure.incident, members: [] },
    });
  }

  const gap = root?.coverageGap ? root : undefined;

  if (gap) {
    const card = baseCard(
      facts,
      "problem",
      { kind: "your-call" },
      receipts,
      latestAt,
    );

    return entry(facts, {
      view: "inbox",
      card: {
        ...card,
        failure: {
          threadId: facts.rootId,
          reason: gap.coverageGap ?? "Work ownership could not be verified.",
          queuedCount: 0,
          scheduledCount: 0,
        },
      },
    });
  }

  const proposal = pendingProposal(facts);

  if (!proposal && open.length > 0)
    return questionEntry(facts, open, receipts, latestAt);

  const child = root?.delegated;

  if (
    !proposal &&
    child &&
    (child.label === "needs-you" || child.label === "blocked")
  ) {
    return entry(facts, {
      view: "inbox",
      card: {
        ...baseCard(facts, "result", { kind: "your-call" }, receipts, latestAt),
        questionFrom: child.text,
      },
    });
  }

  if (proposal || (ownerAsk(facts) !== null && child?.label !== "working")) {
    const card = baseCard(
      facts,
      cardKind(receipts),
      resultPrimary(facts, receipts),
      receipts,
      latestAt,
    );

    return entry(facts, { view: "inbox", card });
  }

  const running = root?.running ? root : undefined;
  const snoozed = snoozedQuestion(facts);

  const { checkingWaitId, checking } = deriveCheckingState(facts);
  const working = root?.working ? root : undefined;

  const onlyWorkReports = receipts.every((receipt) =>
    isWorkReport(facts, receipt),
  );

  if (working && (!checking || child?.label === "working") && onlyWorkReports) {
    const row = snoozed?.mode === "required" ? waitingRow(facts, null) : null;

    return row
      ? entry(facts, { view: "waiting", waiting: row })
      : runningEntry(facts, running ?? working);
  }

  if (!running && workBlocker(facts) !== undefined)
    return entry(facts, {
      view: facts.shelvedAt === null ? "inbox" : "resting",
      card: baseCard(
        facts,
        "problem",
        { kind: "reply", waiterTitles: [] },
        receipts,
        latestAt,
      ),
    });

  if (receipts.length > 0) {
    const kind = cardKind(receipts);
    const primary = resultPrimary(facts, receipts);

    if (
      ((!running && !working) || checking) &&
      primary.kind === "ok" &&
      receipts.every((receipt) => receipt.cause === "result") &&
      (hostWaitReason(facts) !== null ||
        liveWaits(facts).some((wait) => wait.kind !== "report"))
    ) {
      const row = waitingRow(facts, checkingWaitId);

      if (row) return entry(facts, { view: "waiting", waiting: row });
    }

    const card = baseCard(facts, kind, primary, receipts, latestAt);

    return entry(facts, {
      view: "inbox",
      card: { ...card, notAssessed: notAssessedReason(facts) },
    });
  }

  if (checking) {
    const row = waitingRow(facts, checkingWaitId);

    if (row) return entry(facts, { view: "waiting", waiting: row });
  }

  if (snoozed !== null && (snoozed.mode === "required" || !running)) {
    const row = waitingRow(facts, null);

    if (row) return entry(facts, { view: "waiting", waiting: row });
  }

  if (running) return runningEntry(facts, running);

  const row = waitingRow(facts, null);

  if (row) return entry(facts, { view: "waiting", waiting: row });

  if (facts.shelvedAt !== null) return entry(facts, { view: "resting" });

  const card = baseCard(
    facts,
    "result",
    resultPrimary(facts, []),
    [],
    activityAt,
  );

  return entry(facts, {
    view: "inbox",
    card: { ...card, notAssessed: notAssessedReason(facts) },
  });
}

function byCodepoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareNewestFirst(a: InboxEntry, b: InboxEntry): number {
  return b.sortAt - a.sortAt || byCodepoint(a.threadId, b.threadId);
}

function compareCards(a: InboxEntry, b: InboxEntry): number {
  const aq = a.card?.kind === "question" ? 0 : 1;
  const bq = b.card?.kind === "question" ? 0 : 1;

  if (aq !== bq) return aq - bq;

  return compareNewestFirst(a, b);
}

function compareWaiting(a: InboxEntry, b: InboxEntry): number {
  const ag = a.waiting?.group === "on-you" ? 0 : 1;
  const bg = b.waiting?.group === "on-you" ? 0 : 1;

  if (ag !== bg) return ag - bg;

  const ar = a.waiting?.returnAt ?? Number.MAX_SAFE_INTEGER;
  const br = b.waiting?.returnAt ?? Number.MAX_SAFE_INTEGER;

  if (ar !== br) return ar - br;

  return compareNewestFirst(a, b);
}

function memberOf(item: InboxEntry): InboxGroupMember {
  return {
    ...(item.card?.failure ? { failure: item.card.failure } : {}),
    threadId: item.threadId,
    title: item.title,
    primary: item.card?.primary ?? { kind: "your-call" },
    causes: item.card?.causes ?? [],
    since: item.card?.since ?? item.sortAt,
    latch: item.latch,
  };
}

function strongestMember(
  members: readonly InboxEntry[],
): Pick<
  InboxEntry,
  | "state"
  | "reason"
  | "recap"
  | "archiveReady"
  | "pendingResults"
  | "affectedSubchats"
> {
  const rank: Record<InboxState, number> = {
    "needs-you": 0,
    failed: 1,
    blocked: 2,
    working: 3,
    waiting: 4,
    finished: 5,
    resting: 6,
    archive: 7,
  };

  const strongest = members.reduce<InboxEntry | null>(
    (best, member) =>
      best === null ||
      rank[member.state] < rank[best.state] ||
      (best.state === "finished" &&
        member.state === "finished" &&
        best.archiveReady &&
        !member.archiveReady)
        ? member
        : best,
    null,
  );

  if (strongest === null) throw new Error("Inbox group has no members");

  const affectedSubchats = members.flatMap(
    (member) => member.affectedSubchats ?? [],
  );

  return {
    ...(affectedSubchats.length ? { affectedSubchats } : {}),
    state: strongest.state,
    reason: strongest.reason,
    recap: strongest.recap,
    archiveReady:
      strongest.state === "finished" &&
      members.every((member) => member.archiveReady),
    pendingResults: members.reduce(
      (sum, member) => sum + member.pendingResults,
      0,
    ),
  };
}

function groupEntriesBy(
  entries: readonly InboxEntry[],
  getKey: (item: InboxEntry) => string | null,
): { grouped: InboxEntry[][]; ungrouped: InboxEntry[] } {
  const groups = new Map<string, InboxEntry[]>();
  const ungrouped: InboxEntry[] = [];

  for (const item of entries) {
    const key = getKey(item);

    if (key === null) {
      ungrouped.push(item);

      continue;
    }

    const bucket = groups.get(key);

    if (bucket) bucket.push(item);
    else groups.set(key, [item]);
  }

  return { grouped: [...groups.values()], ungrouped };
}

function sortByNewestAndThread(members: readonly InboxEntry[]): InboxEntry[] {
  return [...members].sort(compareNewestFirst);
}

function groupIncidents(entries: readonly InboxEntry[]): InboxEntry[] {
  const { grouped, ungrouped: rest } = groupEntriesBy(entries, (item) =>
    item.card?.kind === "problem" && item.incident !== null
      ? JSON.stringify([item.incident.key, item.incident.resetAt])
      : null,
  );

  for (const members of grouped) {
    const ordered = sortByNewestAndThread(members);
    const latest = ordered[0];

    if (
      members.length < 2 ||
      latest?.card == null ||
      latest.incident === null
    ) {
      rest.push(...members.map((item) => ({ ...item, incident: null })));

      continue;
    }

    const resetAt = latest.incident.resetAt;

    const group = ordered.map(memberOf);

    rest.push({
      ...latest,
      ...strongestMember(ordered),
      card: {
        ...latest.card,
        actions: [],
        primary:
          resetAt === null || group.length > 100
            ? { kind: "your-call" }
            : {
                kind: "resume-all-at-reset",
                resetAt,
                threadIds: group.map((member) => member.threadId),
              },
        causes: ordered.flatMap((item) => item.card?.causes ?? []),
      },
      sortAt: latest.sortAt,
      incident: { ...latest.incident, resetAt, members: group },
      latch: ["incident", ...group.map((member) => member.latch)].join("|"),
    });
  }

  return rest;
}

function groupRuns(entries: readonly InboxEntry[]): InboxEntry[] {
  const { grouped, ungrouped: rest } = groupEntriesBy(entries, (item) => {
    const kind = item.card?.kind;

    return item.automationId !== null &&
      (kind === "result" || kind === "returned") &&
      item.card?.primary.kind !== "accept-proposal"
      ? item.automationId
      : null;
  });

  for (const members of grouped) {
    if (members.length < 2) {
      rest.push(...members);

      continue;
    }

    const ordered = sortByNewestAndThread(members);
    const latest = ordered[0];

    if (latest === undefined || latest.card === null) continue;

    const done = ordered.filter(
      (item) => item.card?.primary.kind === "archive",
    );

    const primary: InboxPrimary =
      done.length > 0
        ? {
            kind: "archive-runs",
            mode: "done",
            threadIds: done.map((item) => item.threadId),
          }
        : {
            kind: "archive-runs",
            mode: "older",
            threadIds: ordered.slice(1).map((item) => item.threadId),
          };

    const runs = ordered.map(memberOf);

    rest.push({
      ...latest,
      ...strongestMember(ordered),
      card: {
        ...latest.card,
        kind: "runs",
        actions: [],
        primary,
        causes: ordered.flatMap((item) => item.card?.causes ?? []),
        since: latest.sortAt,
      },
      runs,
      sortAt: latest.sortAt,
      latch: ["runs", ...runs.map((run) => run.latch)].join("|"),
    });
  }

  return rest;
}

export const INBOX_SECTION_KEYS = [
  "need",
  "failed",
  "finished",
  "ready",
  "run",
  "waiting",
  "shelf",
] as const;

export type InboxSectionKey = (typeof INBOX_SECTION_KEYS)[number];

export function inboxEntryAsksWhileWorking(entry: InboxEntry): boolean {
  return (
    entry.state === "working" &&
    entry.card?.kind === "question" &&
    !entry.card.textOnly &&
    entry.card.questionFrom === null &&
    entry.reason.threadId === entry.threadId
  );
}

export function inboxEntrySection(entry: InboxEntry): InboxSectionKey {
  if (
    (entry.state === "needs-you" || entry.state === "blocked") &&
    (entry.card?.textOnly ||
      entry.reason.kind === "ask" ||
      entry.card?.primary.kind === "reply")
  )
    return "finished";

  switch (entry.state) {
    case "failed":
      return "failed";
    case "needs-you":
    case "blocked":
      return "need";
    case "finished":
      return entry.archiveReady ? "ready" : "finished";
    case "working":
      return inboxEntryAsksWhileWorking(entry) ? "need" : "run";
    case "waiting":
      return "waiting";
    case "resting":
    case "archive":
      return "shelf";
  }
}

export function inboxEntryNeedsYou(entry: InboxEntry): boolean {
  return inboxEntrySection(entry) === "need";
}

export function inboxEntryNeedsAttention(entry: InboxEntry): boolean {
  const section = inboxEntrySection(entry);

  return section === "need" || section === "failed";
}

export function isTriageableNeedsYouEntry(entry: InboxEntry): boolean {
  return entry.state !== "blocked" && inboxEntryNeedsYou(entry);
}

export function selectInboxNeedsYouEntries(
  snapshot: InboxSnapshot | null,
  options?: { excludeThreadIds?: ReadonlySet<string> },
): InboxEntry[] {
  return (
    snapshot?.inbox.filter(
      (entry) =>
        inboxEntryNeedsAttention(entry) &&
        !options?.excludeThreadIds?.has(entry.threadId),
    ) ?? []
  );
}

export function computeInboxCounts(
  lists: Pick<InboxSnapshot, "inbox" | "waiting" | "running">,
): InboxCounts {
  const { inbox, waiting, running } = lists;

  return {
    needsYou: inbox.filter(inboxEntryNeedsYou).length,
    inbox: inbox.length,
    questions: inbox.filter((entry) => entry.card?.kind === "question").length,
    running: running.length,
    waiting: waiting.length,
    onYou: waiting.flatMap((entry) =>
      entry.waiting?.group === "on-you"
        ? [entry.waiting.reason ?? entry.title]
        : [],
    ),
    nextBackAt: earliest(
      waiting.map((entry) =>
        entry.waiting?.guaranteed ? entry.waiting.returnAt : null,
      ),
    ),
  };
}

export function recountInboxSnapshot(snapshot: InboxSnapshot): InboxSnapshot {
  return {
    ...snapshot,
    counts: computeInboxCounts(snapshot),
  };
}

export function inboxProposal(entry: InboxEntry) {
  const primary = entry.card?.primary;

  if (
    primary?.kind !== "accept-proposal" ||
    primary.waitId === null ||
    primary.proposalKind === "archive" ||
    (primary.proposalKind === "watch" && !primary.checks?.length)
  )
    return null;

  const cause = entry.card?.causes.find(
    (c) => c.cause === "proposal" && c.receiptId === primary.receiptId,
  );

  const request = {
    threadId: entry.threadId,
    waitId: primary.waitId,
    latch: entry.latch,
    displayedReceiptIds: cause ? [cause.receiptId] : [],
  };

  return {
    label: primary.label,
    checks: primary.checks ?? [],
    explanation:
      primary.proposalKind === "watch"
        ? "Omnyo can repeat these checks until the watch ends."
        : primary.proposalKind === "report"
          ? "Omnyo will wait for you to report when this happens."
          : primary.proposalKind === "shelve"
            ? "Move this chat to the Shelf."
            : primary.proposalKind === "stop-waiting"
              ? "Approve to stop waiting. Deny to keep the current wait."
              : "Omnyo will wait for this event.",
    approve: { action: "accept-proposal", ...request } as const,
    deny: { action: "deny-proposal", ...request } as const,
  };
}

export const inboxClassification = {
  proposal: inboxProposal,
  sectionKeys: INBOX_SECTION_KEYS,
  asksWhileWorking: inboxEntryAsksWhileWorking,
  section: inboxEntrySection,
  needsYou: inboxEntryNeedsYou,
  needsAttention: inboxEntryNeedsAttention,
  isTriageable: isTriageableNeedsYouEntry,
  selectNeedsYouEntries: selectInboxNeedsYouEntries,
  computeCounts: computeInboxCounts,
  recount: recountInboxSnapshot,
} as const;

export function buildInboxSnapshot(args: {
  entries: readonly InboxEntry[];
  now: number;
  revision: string;
  lastMove: InboxSnapshot["lastMove"];
}): InboxSnapshot {
  const inbox = groupIncidents(
    groupRuns(args.entries.filter((item) => item.view === "inbox")),
  ).sort(compareCards);

  const waiting = args.entries
    .filter((item) => item.view === "waiting")
    .sort(compareWaiting);

  const running = args.entries
    .filter((item) => item.view === "running")
    .sort(compareNewestFirst);

  const shelf = args.entries
    .filter((item) => item.shelved)
    .sort(compareNewestFirst);

  return {
    revision: args.revision,
    generatedAt: args.now,
    inbox,
    waiting,
    running,
    shelf,
    counts: computeInboxCounts({ inbox, waiting, running }),
    lastMove: args.lastMove,
  };
}

export function displayedReceiptIds(
  card: Pick<InboxCard, "causes">,
  focused: boolean,
): string[] {
  const ids = card.causes.map((cause) => cause.receiptId);

  return focused ? ids : ids.slice(0, INBOX_DISPLAY_MAX);
}

export function nextCheckInterval(previousMs: number, firstMs: number): number {
  const base = previousMs <= 0 ? firstMs : previousMs * 2;

  return Math.min(base, INBOX_CHECK_MAX_INTERVAL_MS);
}

export const INBOX_TERMINAL_EXIT_EVENT_PREFIX = "terminal-exit:";

export const INBOX_CORE_EVENT_FAMILIES = [
  "terminal-exit",
  "host-reconnect",
  "coordinator-version",
  "automation-run",
] as const;

export const INBOX_EVENT_FAMILY_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

export const INBOX_EVENT_POLL_MIN_MS = 60_000;

export const INBOX_EVENT_KEY_MAX = 500;

export function splitEventKey(
  key: string,
): { family: string; target: string } | null {
  const index = key.indexOf(":");

  if (index <= 0) return null;

  return { family: key.slice(0, index), target: key.slice(index + 1) };
}

export const MACHINE_ACCESS_REQUEST_HEADER = "x-omnyo-request-machine-access";

export const INBOX_CALLER_THREAD_HEADER = "x-omnyo-caller-thread-id";

export const INBOX_CALLER_AUTOMATION_HEADER = "x-omnyo-automation-id";

export const INBOX_CALLER_AUTOMATION_RUN_HEADER = "x-omnyo-automation-run-id";

export const INBOX_CALLER_PLUGIN_HEADER = "x-omnyo-caller-plugin";

const nonEmptyString = z.string().min(1);

const positiveInt = z.number().int().positive();

const receiptIdsSchema = z.array(nonEmptyString).max(200);

const latchSchema = nonEmptyString.optional();

const actBase = {
  threadId: nonEmptyString,
  displayedReceiptIds: receiptIdsSchema,
  latch: latchSchema,
};

const actWaitBase = {
  ...actBase,
  waitId: nonEmptyString,
};

export const inboxActRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ok"), ...actBase }),
  z.object({
    action: z.literal("archive"),
    ...actBase,
    stopRunning: z.boolean().default(false),
  }),
  z.object({ action: z.literal("wait"), ...actBase, until: positiveInt }),
  z.object({
    action: z.literal("wait-report"),
    ...actBase,
    event: z.string().trim().min(1).max(INBOX_FOR_TEXT_MAX),
  }),
  z.object({ action: z.literal("accept-proposal"), ...actWaitBase }),
  z.object({
    action: z.literal("deny-proposal"),
    ...actWaitBase,
    latch: nonEmptyString,
  }),
  z.object({
    action: z.literal("keep-waiting"),
    ...actWaitBase,
    until: positiveInt,
  }),
  z.object({ action: z.literal("remind-later"), ...actWaitBase }),
  z.object({
    action: z.literal("happened"),
    threadId: nonEmptyString,
    waitId: nonEmptyString,
    note: z.string().trim().max(4000).nullable().default(null),
  }),
  z.object({
    action: z.literal("shelf"),
    threadId: nonEmptyString,
    shelved: z.boolean(),
  }),
  z.object({
    action: z.literal("snooze-question"),
    threadId: nonEmptyString,
    questionId: nonEmptyString,
    until: positiveInt,
    latch: latchSchema,
  }),
  z.object({
    action: z.literal("cancel-wait"),
    threadId: nonEmptyString,
    waitId: nonEmptyString,
  }),
  z.object({
    action: z.literal("resume"),
    ...actBase,
    targetThreadId: nonEmptyString,
  }),
  z.object({ action: z.literal("continue-with-result"), ...actWaitBase }),
  z.object({
    action: z.literal("archive-runs"),
    threadId: nonEmptyString,
    threadIds: z.array(nonEmptyString).min(1).max(100),
    latch: latchSchema,
  }),
  z.object({
    action: z.literal("resume-all-at-reset"),
    threadId: nonEmptyString,
    threadIds: z.array(nonEmptyString).min(2).max(100),
    latch: latchSchema,
  }),
]);

export type InboxActRequest = z.infer<typeof inboxActRequestSchema>;

export const inboxIncidentSchema = z.object({
  key: z.string().trim().min(1).max(200),
  label: z.string().trim().min(1).max(INBOX_FOR_TEXT_MAX),
  resetAt: z.number().int().positive().nullable(),
});

export type InboxIncident = z.infer<typeof inboxIncidentSchema>;

export const inboxRetryDeclineRequestSchema = z.object({
  turnRequestId: z.string().min(1).nullable(),
  reason: z.string().trim().min(1).max(500),
  incident: inboxIncidentSchema.nullable(),
});

export type InboxRetryDeclineRequest = z.infer<
  typeof inboxRetryDeclineRequestSchema
>;

export const inboxPendingEventsQuerySchema = z.object({
  prefix: z.string().trim().min(1).max(100),
});

export type InboxPendingEventsQuery = z.infer<
  typeof inboxPendingEventsQuerySchema
>;

export const inboxPendingEventsResponseSchema = z.object({
  keys: z.array(z.string()),
});

export type InboxPendingEventsResponse = z.infer<
  typeof inboxPendingEventsResponseSchema
>;

export const inboxEventReportRequestSchema = z.object({
  key: z.string().trim().min(1).max(300),
  result: z.string().trim().min(1).max(2000),
});

export type InboxEventReportRequest = z.infer<
  typeof inboxEventReportRequestSchema
>;

export const inboxEventSourceViewSchema = z.object({
  family: z.string(),
  owner: z.string(),
  label: z.string(),
  keyFormat: z.string(),
  examples: z.array(z.string()),
  approval: z.enum(["none", "owner"]),
  kind: z.enum(["poll", "push"]),
  everyMs: z.number().nullable(),
  pendingKeys: z.number().int().nonnegative(),
  health: z.object({
    state: z.enum(["idle", "ok", "failing", "proof-failed"]),
    lastCheckAt: z.number().nullable(),
    lastOkAt: z.number().nullable(),
    lastError: z.string().nullable(),
    consecutiveFailures: z.number().int().nonnegative(),
    proof: z.string().nullable(),
  }),
});

export type InboxEventSourceView = z.infer<typeof inboxEventSourceViewSchema>;

export const inboxEventSourcesResponseSchema = z.object({
  sources: z.array(inboxEventSourceViewSchema),
});

export type InboxEventSourcesResponse = z.infer<
  typeof inboxEventSourcesResponseSchema
>;

export const inboxEventCheckRequestSchema = z.object({
  key: z.string().trim().min(1).max(INBOX_EVENT_KEY_MAX),
});

export type InboxEventCheckRequest = z.infer<
  typeof inboxEventCheckRequestSchema
>;

export const inboxEventCheckResponseSchema = z.object({
  key: z.string(),
  family: z.string().nullable(),
  valid: z.boolean(),
  error: z.string().nullable(),
  describe: z.string().nullable(),
  kind: z.enum(["poll", "push"]).nullable(),
  approval: z.enum(["none", "owner"]).nullable(),
  fired: z.boolean().nullable(),
  result: z.string().nullable(),
});

export type InboxEventCheckResponse = z.infer<
  typeof inboxEventCheckResponseSchema
>;

export const inboxEventReportResponseSchema = z.object({
  resumed: z.number().int().nonnegative(),
});

export type InboxEventReportResponse = z.infer<
  typeof inboxEventReportResponseSchema
>;

export const inboxRetryDeclineResponseSchema = z.object({
  state: z.enum(["actionable", "none"]),
});

export type InboxRetryDeclineResponse = z.infer<
  typeof inboxRetryDeclineResponseSchema
>;

export const inboxActResultSchema = z.object({
  moveId: z.string().nullable(),
  entry: inboxEntrySchema.nullable(),
});

export type InboxActResult = z.infer<typeof inboxActResultSchema>;

export const inboxUndoRequestSchema = z.object({ moveId: z.string().min(1) });

export type InboxUndoRequest = z.infer<typeof inboxUndoRequestSchema>;

const explicitId = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._-]+$/u);

export const explicitHandleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("terminal"), id: explicitId }).strict(),
  chatRequestHandleSchema,
  z
    .object({
      kind: z.literal("event"),
      id: explicitId,
      generation: z.number().int().positive(),
    })
    .strict(),
]);

export type ExplicitHandle = z.infer<typeof explicitHandleSchema>;

export const explicitResultSchema = z.object({
  handle: explicitHandleSchema,
  outcome: z.enum(["succeeded", "failed", "cancelled", "timedOut", "unknown"]),
  resultRef: z.string().min(1).max(512),
  summary: z.string().max(2000),
  receivedAt: z.number().int(),
});

export type ExplicitResult = z.infer<typeof explicitResultSchema>;

export const yieldInputSchema = z
  .object({
    handles: z.array(explicitHandleSchema).min(1).max(20),
    mode: z.enum(["any", "all"]),
    nextStep: z.string().trim().min(1).max(500),
    deadline: z.number().int().positive(),
    requestKey: explicitId,
  })
  .strict();

export type YieldInput = z.infer<typeof yieldInputSchema>;

export const explicitWaitContextSchema = z.object({
  nextStep: z.string(),
  waitId: z.string(),
  generation: z.number().int(),
  status: z.enum(["ready", "timedOut", "owner"]),
  results: z.array(explicitResultSchema),
  missing: z.array(explicitHandleSchema),
});

export type ExplicitWaitContext = z.infer<typeof explicitWaitContextSchema>;

export const explicitWaitQuerySchema = z
  .object({
    handles: yieldInputSchema.shape.handles,
  })
  .strict();

export const explicitCancelSchema = z
  .object({ generation: z.number().int().positive() })
  .strict();

export const explicitSubscribeSchema = z
  .object({
    key: z.string().trim().min(1).max(INBOX_EVENT_KEY_MAX),
    expiresAt: z.number().int().positive(),
  })
  .strict();

export type ExplicitInspection = {
  results: ExplicitResult[];
  pending: ExplicitHandle[];
};

export type ExplicitPhase =
  | "inline"
  | "yielding"
  | "waiting"
  | "claimed"
  | "accepted"
  | "closed"
  | "quarantined"
  | "migrated";

export function describeExplicitWaitDeferral(
  waitingOn: QueuedMessageWaitingOn,
): string {
  switch (waitingOn.kind) {
    case "plugin":
      return waitingOn.pluginId === "concurrency-limit"
        ? waitingOn.reason
        : `Held by ${waitingOn.pluginId} · ${waitingOn.reason}`;
    case "host-offline":
      return `Waiting for ${waitingOn.hostName} to be ready`;
    case "host-away":
      return `Waiting while ${waitingOn.hostName} is Away`;
    case "server-update":
      return serverUpdateWaitCopy(waitingOn).status;
    case "bot-policy":
      return waitingOn.reason;
    case "interaction":
      return "Waiting for your reply";
    case "stopping":
      return "Waiting for the chat to stop";
    case "provisioning":
      return "Waiting for workspace";
    case "turn-starting":
      return "Waiting for turn to start";
    case "thread-busy":
      return "Waiting for the current turn";
    case "time":
      return waitingOn.reason ?? "Waiting to resume";
    case "superseded":
      return "Superseded";
  }
}

export const explicitWaitStateSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  current: z
    .object({
      waitId: z.string(),
      generation: z.number().int().positive(),
      phase: z.enum(["yielding", "waiting", "claimed", "uncertain"]),
      cancelled: z.boolean().optional(),
      waitingOn: queuedMessageWaitingOnSchema.nullable().optional(),
      deadline: z.number().int(),
      nextStep: z.string(),
      met: z.number().int().nonnegative(),
      total: z.number().int().positive(),
    })
    .nullable(),
});

export type ExplicitWaitState = z.infer<typeof explicitWaitStateSchema>;

export type ExplicitDelivery = {
  kind: "automatic" | "owner";
  delivery: "unsent" | "sent";
  context: ExplicitWaitContext;
};

export const inboxWaitViewSchema = z.object({
  id: z.string(),
  key: z.string(),
  generation: z.number().int(),
  kind: inboxWaitKindSchema,
  status: inboxWaitStatusSchema,
  forText: z.string(),
  marker: z.string(),
  deadline: z.number().nullable(),
  nextCheckAt: z.number().nullable(),
  checkCount: z.number().int(),
  createdBy: inboxWaitCreatorSchema,
  ownerAccepted: z.boolean(),
  conditions: z.array(
    z.object({
      key: z.string(),
      kind: z.string(),
      label: z.string(),
      met: z.boolean(),
    }),
  ),
});

export type InboxWaitView = z.infer<typeof inboxWaitViewSchema>;

export const inboxWaitRegisterRequestSchema = z.object({
  key: z.string().trim().min(1).max(200),
  for: z.string().trim().min(1).max(INBOX_FOR_TEXT_MAX),
  chats: z.array(z.string().min(1)).max(20).default([]),
  events: z
    .array(z.string().min(1).max(INBOX_EVENT_KEY_MAX))
    .max(20)
    .default([]),
  check: z
    .object({
      what: z.string().trim().min(1).max(500),
      at: z.number().int().positive(),
    })
    .nullable()
    .default(null),
  report: z
    .string()
    .trim()
    .min(1)
    .max(INBOX_FOR_TEXT_MAX)
    .nullable()
    .default(null),
  readiness: z.enum(["all", "any"]).default("all"),
  by: z
    .union([
      z.number().int().positive(),
      z.object({ durationMs: z.number().int().positive() }).strict(),
    ])
    .nullable()
    .default(null),
  resume: z.string().trim().min(1).max(2000).nullable().default(null),
  after: z.string().min(1).nullable().default(null),
});

export type InboxWaitRegisterRequest = z.infer<
  typeof inboxWaitRegisterRequestSchema
>;

export const inboxWaitRegisterResponseSchema = z.object({
  wait: inboxWaitViewSchema,
  existing: z.boolean(),
});

export type InboxWaitRegisterResponse = z.infer<
  typeof inboxWaitRegisterResponseSchema
>;

export const inboxWaitListResponseSchema = z.object({
  explicit: explicitWaitStateSchema.optional(),
  waitingChatIds: z.array(z.string()).optional(),
  waits: z.array(inboxWaitViewSchema),
});

export type InboxWaitListResponse = z.infer<typeof inboxWaitListResponseSchema>;

export const inboxWaitMetRequestSchema = z.object({
  condition: z.string().min(1),
  result: z.string().max(8000).nullable().default(null),
});

export type InboxWaitMetRequest = z.infer<typeof inboxWaitMetRequestSchema>;

export const inboxWaitActionResponseSchema = z.object({
  wait: inboxWaitViewSchema,
  proposed: z.boolean(),
});

export type InboxWaitActionResponse = z.infer<
  typeof inboxWaitActionResponseSchema
>;

export const inboxWaitDetailResponseSchema = z.object({
  wait: inboxWaitViewSchema,
  closedReason: z.string().nullable(),
});

export type InboxWaitDetailResponse = z.infer<
  typeof inboxWaitDetailResponseSchema
>;

export const INBOX_PRODUCER_LABEL_MAX = 120;

export const inboxProducerStartRequestSchema = z.object({
  kind: inboxProducerKindSchema,
  label: z.string().trim().min(1).max(INBOX_PRODUCER_LABEL_MAX),
});

export type InboxProducerStartRequest = z.infer<
  typeof inboxProducerStartRequestSchema
>;

export const inboxProducerSettleRequestSchema = z.object({
  verdict: inboxProducerVerdictSchema,
  summary: z.string().trim().min(1).max(500),
});

export type InboxProducerSettleRequest = z.infer<
  typeof inboxProducerSettleRequestSchema
>;

export const inboxProducerViewSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  kind: inboxProducerKindSchema,
  label: z.string(),
  status: z.enum(["active", "ended"]),
  heldUntil: z.number().nullable(),
  endedReason: z.string().nullable(),
});

export type InboxProducerView = z.infer<typeof inboxProducerViewSchema>;

export const inboxProducerResponseSchema = z.object({
  producer: inboxProducerViewSchema,
  receiptId: z.string().nullable(),
});

export type InboxProducerResponse = z.infer<typeof inboxProducerResponseSchema>;

export const INBOX_WAIT_MARKER_PATTERN =
  /\[(?:(?:omnyo|bb) wait [0-9a-f-]{36}|callback-wait:[0-9a-f-]{36})\]/;
