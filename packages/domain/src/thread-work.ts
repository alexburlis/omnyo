import { z } from "zod";
import {
  serverUpdateWaitCopy,
  type QueuedMessageWaitingOn,
} from "./queued-message.js";
import type { ThreadRuntimeState } from "./thread.js";
import type { ThreadStatus } from "./thread-status.js";

const text = z.string().trim().min(1).max(1000);

const displayText = z.string().trim().min(1).max(2000);

export const threadWorkLabelSchema = z.enum([
  "needs-you",
  "working",
  "blocked",
  "failed",
  "waiting",
  "open",
  "external",
  "ready-to-archive",
]);

export const threadWorkActorSchema = z.object({
  kind: z.enum(["user", "agent", "thread", "external", "unknown"]),
  id: z.string().nullable(),
  label: text,
});

export const threadWorkActivitySchema = z.object({
  id: text,
  kind: z.enum(["turn", "queue", "workflow", "agent", "command", "plugin"]),
  label: text,
  phase: z.enum(["running", "queued"]),
  actor: threadWorkActorSchema,
  /** The plugin, such as the concurrency limit, holding this queued work. */
  heldBy: z.string().trim().min(1).max(120).optional(),
});

export const threadWorkInputSchema = z.object({
  id: text,
  label: displayText,
  kind: z.enum(["question", "permission"]),
  textOnly: z.boolean().optional(),
});

export const threadWorkFailureSchema = z.object({
  code: text,
  errorCode: text.optional(),
  text,
  sourceId: z.string().nullable(),
  failureId: z.string().nullable().optional(),
  turnId: z.string().nullable().optional(),
  category: text.optional(),
  providerCode: text.optional(),
  next: displayText.optional(),
});

export const threadWorkNoticeActionSchema = z.object({
  pluginId: text,
  kind: text,
  refId: text,
});

export const threadWorkNoticeSchema = z.object({
  retryAt: z.number().optional(),
  id: text,
  severity: z.enum(["warning", "info"]),
  code: text,
  title: text,
  text: displayText,
  sourceId: z.string().nullable(),
  next: displayText.nullable().optional(),
  action: threadWorkNoticeActionSchema.nullable().optional(),
});

const archiveDismissalSchema = z.object({
  count: z.union([z.literal(1), z.literal(2)]),
  inputSeq: z.number().int().nonnegative(),
});

export const threadWorkPostponementSchema = z.object({
  reason: text,
  until: z.number().nullable(),
  resumeActor: threadWorkActorSchema,
  archiveDismissal: archiveDismissalSchema.optional(),
});

export const threadWorkWaitSchema = z.object({
  id: text,
  reason: text,
  actor: threadWorkActorSchema,
});

export const threadWorkSignalsSchema = z
  .object({
    complete: z.boolean(),
    validUntil: z.number().nullable(),
    activity: z.array(threadWorkActivitySchema).max(100),
    waits: z.array(threadWorkWaitSchema).max(100),
    failures: z.array(threadWorkFailureSchema).max(100),
    postponement: threadWorkPostponementSchema.nullable(),
    notices: z.array(threadWorkNoticeSchema).max(50).optional(),
  })
  .strict();

const assessedOutcome = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("action") }),
  z.object({ kind: z.literal("informational") }),
  z.object({ kind: z.literal("unassessed") }),
  z.object({
    kind: z.literal("open"),
    owner: z.enum(["user", "agent", "external", "unknown"]),
  }),
]);

export const archiveCommitmentsSchema = z
  .array(
    z
      .object({
        requestSeq: z.number().int().nonnegative(),
        task: z.string().trim().min(1).max(120),
        status: z.enum(["verified", "open", "cancelled"]),
        evidence: z.string().trim().max(180),
        referenceSeq: z.number().int().nonnegative().nullable(),
      })
      .strict(),
  )
  .max(64);

export const threadWorkAssessmentSchema = z
  .object({
    basis: text,
    contractVersion: z.literal(1),
    availability: z.enum([
      "checking",
      "available",
      "disabled",
      "failed",
      "skipped",
    ]),
    reason: text,
    sourceSeq: z.number().int().nonnegative().nullable(),
    text: z.string().nullable(),
    noSuggestionReason: text.nullable(),
    waitingOn: text.nullable().default(null),
    ask: z.string().trim().max(200).nullable().default(null),
    recap: z.string().trim().max(400).nullable().default(null),
    outcome: assessedOutcome.optional(),
    objective: z
      .object({
        commitments: archiveCommitmentsSchema.optional(),
        goal: z.string().trim().min(1).max(160),
        status: z.enum(["fulfilled", "ongoing", "uncertain"]),
      })
      .optional(),
    archiveReady: z.boolean().nullable(),
  })
  .strict();

export const threadWorkContributionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("assessment"),
      assessment: threadWorkAssessmentSchema,
    })
    .strict(),
  z
    .object({ kind: z.literal("signals"), signals: threadWorkSignalsSchema })
    .strict(),
]);

export const publishThreadWorkSchema = z
  .object({
    pluginId: z.string().trim().min(1).max(120),
    contribution: threadWorkContributionSchema,
  })
  .strict();

const threadWorkPrimarySchema = z.object({
  label: threadWorkLabelSchema,
  reason: z.object({ code: text, text: displayText }),
});

export const threadWorkSummarySchema = z.object({
  continuationCandidate: z.boolean().optional(),
  unarchiveRevision: z.number().int().nonnegative().optional(),
  /** Stable through completion of the current turn. Invalidated by new work or reopening. */
  producerEpoch: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  revision: z.string(),
  basis: z.string(),
  interactiveOnly: z.literal(true).optional(),
  primary: threadWorkPrimarySchema,
  activity: z.array(threadWorkActivitySchema),
  requiredInput: z.array(threadWorkInputSchema),
  optionalInput: z.array(threadWorkInputSchema),
  failures: z.array(threadWorkFailureSchema),
  notices: z.array(threadWorkNoticeSchema).optional(),
  waits: z.array(threadWorkWaitSchema),
  nextActors: z.array(threadWorkActorSchema),
  assessment: z.object({
    outcome: assessedOutcome.optional(),
    availability: z.enum([
      "missing",
      "checking",
      "available",
      "stale",
      "disabled",
      "failed",
      "skipped",
    ]),
    reason: text,
    sourceSeq: z.number().int().nonnegative().nullable(),
    suggestion: z.enum(["available", "omitted", "unavailable"]),
    noSuggestionReason: text.nullable(),
    waitingOn: text.nullable(),
    ask: z.string().trim().max(200).nullable().default(null),
    recap: z.string().trim().max(400).nullable().default(null),
  }),
  postponement: threadWorkPostponementSchema.nullable(),
  archive: z.object({
    verifiedObjective: z.string().optional(),
    pendingObjective: z.string().optional(),
    commitments: archiveCommitmentsSchema.optional(),
    dismissal: archiveDismissalSchema.optional(),
    eligible: z.boolean(),
    recommended: z.boolean(),
    reason: text,
  }),
});

export type ThreadWorkLabel = z.infer<typeof threadWorkLabelSchema>;

export type ThreadWorkActor = z.infer<typeof threadWorkActorSchema>;

export type ThreadWorkActivity = z.infer<typeof threadWorkActivitySchema>;

export type ThreadWorkInput = z.infer<typeof threadWorkInputSchema>;

export type ThreadWorkFailure = z.infer<typeof threadWorkFailureSchema>;

export type ThreadWorkNoticeAction = z.infer<
  typeof threadWorkNoticeActionSchema
>;

export type ThreadWorkNotice = z.infer<typeof threadWorkNoticeSchema>;

export type ThreadWorkWait = z.infer<typeof threadWorkWaitSchema>;

export interface ThreadWorkBlocker {
  id: string;
  code: string;
  reason: string;
  actor: ThreadWorkActor;
}

export type ThreadWorkSignals = z.infer<typeof threadWorkSignalsSchema>;

export type ThreadWorkAssessment = z.infer<typeof threadWorkAssessmentSchema>;

export type ThreadWorkContribution = z.infer<
  typeof threadWorkContributionSchema
>;

export type PublishThreadWork = z.infer<typeof publishThreadWorkSchema>;

export type ThreadWorkSummary = z.infer<typeof threadWorkSummarySchema>;

export interface ThreadWorkEvidence {
  revision: string;
  basis: string;
  interactiveOnly?: true;
  activity: ThreadWorkActivity[];
  requiredInput: ThreadWorkInput[];
  optionalInput: ThreadWorkInput[];
  failures: ThreadWorkFailure[];
  notices?: ThreadWorkNotice[];
  blockers?: ThreadWorkBlocker[];
  waits: ThreadWorkWait[];
  coverageComplete: boolean;
  unknownReason: string | null;
  assessment: ThreadWorkAssessment | null;
  archiveDelayReason?: string;
  postponement: z.infer<typeof threadWorkPostponementSchema> | null;
  archiveHold?: z.infer<typeof threadWorkPostponementSchema>;
  closed: boolean;
  snoozedRequiredQuestion?: {
    id: string;
    label: string;
    until: number;
  } | null;
  proposal?: { id: string; label: string } | null;
  decisionReceipt?: {
    id: string;
    summary: string;
    needsReply: boolean;
  } | null;
  checkingWait?: ThreadWorkWait | null;
  owesDelivery?: { reason: string } | null;
  shelved?: boolean;
  continuation?: { threadId: string; title: string } | null;
}

export const THREAD_WORK_LABELS: Record<ThreadWorkLabel, string> = {
  "needs-you": "Needs you",
  working: "Working",
  blocked: "Blocked",
  failed: "Failed",
  waiting: "Waiting",
  open: "Open",
  external: "External",
  "ready-to-archive": "Ready to archive",
};

const RUNNING_THREAD_STATUSES: ReadonlySet<ThreadStatus> = new Set([
  "starting",
  "active",
  "stopping",
]);

const FAILED_RUN_HELD_WAITS: ReadonlySet<QueuedMessageWaitingOn["kind"]> =
  new Set(["thread-busy", "stopping", "turn-starting"]);

export interface ThreadLifecycleWork {
  turn: ThreadWorkActivity | null;
  provisioning: ThreadWorkActivity | null;
  hostWait: ThreadWorkWait | null;
}

export function threadLifecycleWork(thread: {
  id: string;
  status: ThreadStatus;
  runtime: ThreadRuntimeState;
}): ThreadLifecycleWork {
  const waitingForHost = thread.runtime.displayStatus === "waiting-for-host";

  return {
    turn:
      RUNNING_THREAD_STATUSES.has(thread.status) && !waitingForHost
        ? {
            id: `turn:${thread.id}`,
            kind: "turn",
            label: "The agent is working.",
            phase: "running",
            actor: { kind: "agent", id: thread.id, label: "Agent" },
          }
        : null,
    provisioning:
      thread.runtime.displayStatus === "provisioning"
        ? {
            id: `provision:${thread.id}`,
            kind: "queue",
            label: "The execution environment is being prepared.",
            phase: "queued",
            actor: { kind: "agent", id: thread.id, label: "Environment setup" },
          }
        : null,
    hostWait: waitingForHost
      ? {
          id: `host:${thread.id}`,
          reason: "Waiting for the execution machine to reconnect.",
          actor: { kind: "external", id: null, label: "Execution machine" },
        }
      : null,
  };
}

export type QueuedMessageWork =
  | { kind: "activity"; activity: ThreadWorkActivity }
  | { kind: "blocked"; blocker: ThreadWorkBlocker }
  | { kind: "wait"; wait: ThreadWorkWait }
  | { kind: "unverified"; reason: string }
  | { kind: "none" };

export function queuedMessageWork(
  message: {
    id: string;
    pausedAfterStop?: boolean;
    sendAt: number | null;
    waitingOn: QueuedMessageWaitingOn | null;
  },
  context: {
    threadId: string;
    threadStatus: ThreadStatus;
    waitingForHost: boolean;
    hasRequiredInput: boolean;
    pluginAvailable: (pluginId: string) => boolean;
    now: number;
  },
): QueuedMessageWork {
  const waiting = message.waitingOn;

  if (waiting?.kind === "bot-policy")
    return {
      kind: "wait",
      wait: {
        id: message.id,
        reason: waiting.reason,
        actor: { kind: "external", id: null, label: "Bot policy" },
      },
    };

  if (waiting?.kind === "superseded")
    return {
      kind: "blocked",
      blocker: {
        id: message.id,
        code: "retry-superseded",
        reason:
          "A newer message overtook this retry. Send or delete the queued input.",
        actor: { kind: "user", id: null, label: "You" },
      },
    };

  if (message.pausedAfterStop)
    return {
      kind: "blocked",
      blocker: {
        id: message.id,
        code: "queue-paused",
        reason: "Queue paused after Stop.",
        actor: { kind: "user", id: null, label: "You" },
      },
    };

  if (message.sendAt !== null && message.sendAt > context.now)
    return {
      kind: "wait",
      wait: {
        id: message.id,
        reason:
          waiting?.kind === "time" && waiting.reason
            ? waiting.reason
            : "Waiting for the scheduled message time.",
        actor: {
          kind: "external",
          id: message.id,
          label:
            waiting?.kind === "time" && waiting.reason
              ? "Machine capacity"
              : "Scheduled dispatch",
        },
      },
    };

  if (waiting?.kind === "host-offline" || waiting?.kind === "host-away")
    return {
      kind: "wait",
      wait: {
        id: message.id,
        reason: `Waiting for ${waiting.hostName} to become available.`,
        actor: { kind: "external", id: null, label: waiting.hostName },
      },
    };

  if (waiting?.kind === "server-update")
    return {
      kind: "wait",
      wait: {
        id: message.id,
        reason: serverUpdateWaitCopy(waiting).status,
        actor: {
          kind: "external",
          id: null,
          label: serverUpdateWaitCopy(waiting).actor,
        },
      },
    };

  if (waiting?.kind === "interaction")
    return context.hasRequiredInput
      ? { kind: "none" }
      : {
          kind: "unverified",
          reason:
            "The queued message's input dependency has not been verified.",
        };

  if (waiting?.kind === "plugin" && !context.pluginAvailable(waiting.pluginId))
    return {
      kind: "unverified",
      reason: `Dispatch readiness from ${waiting.pluginId} could not be verified.`,
    };

  if (
    context.waitingForHost ||
    (context.threadStatus === "error" &&
      waiting !== null &&
      FAILED_RUN_HELD_WAITS.has(waiting.kind))
  )
    return { kind: "none" };

  return {
    kind: "activity",
    activity: {
      id: message.id,
      kind: "queue",
      label:
        waiting?.kind === "plugin"
          ? waiting.reason
          : waiting?.kind === "thread-busy" && waiting.starting
            ? "Starting your message."
            : "A message is queued to continue the work.",
      phase: "queued",
      actor: { kind: "agent", id: context.threadId, label: "Agent queue" },
      ...(waiting?.kind === "plugin" && { heldBy: waiting.pluginId }),
    },
  };
}

export function projectThreadWork(
  evidence: ThreadWorkEvidence,
): ThreadWorkSummary {
  const candidate = evidence.assessment;
  const fresh = candidate !== null && candidate.basis === evidence.basis;

  const assessment: ThreadWorkSummary["assessment"] =
    candidate === null
      ? {
          availability: "missing",
          reason: "No completion assessment is available.",
          sourceSeq: null,
          suggestion: "unavailable",
          noSuggestionReason: null,
          waitingOn: null,
          ask: null,
          recap: null,
        }
      : !fresh
        ? {
            availability: "stale",
            reason: "The chat has changed since its completion assessment.",
            sourceSeq: candidate.sourceSeq,
            suggestion: "unavailable",
            noSuggestionReason: null,
            waitingOn: null,
            ask: null,
            recap: null,
          }
        : {
            availability:
              candidate.availability === "available" &&
              (candidate.outcome?.kind === "unassessed" ||
                (candidate.archiveReady === null &&
                  !candidate.ask &&
                  !candidate.waitingOn))
                ? "skipped"
                : candidate.availability,
            ...(candidate.availability === "available" &&
              candidate.outcome && { outcome: candidate.outcome }),
            reason: candidate.reason,
            sourceSeq: candidate.sourceSeq,
            suggestion:
              candidate.availability !== "available"
                ? "unavailable"
                : candidate.text?.trim()
                  ? "available"
                  : "omitted",
            noSuggestionReason: candidate.noSuggestionReason,
            waitingOn: candidate.waitingOn,
            ask: candidate.ask,
            recap: candidate.recap,
          };

  const blockers = evidence.blockers ?? [];
  const postponement = evidence.postponement ?? evidence.archiveHold ?? null;

  const ownerAsk =
    fresh && assessment.availability === "available"
      ? candidate.ask?.trim() || null
      : null;

  const externalEvent =
    fresh && assessment.availability === "available" && ownerAsk === null
      ? candidate.waitingOn
      : null;

  const requiresManualFollowUp =
    evidence.interactiveOnly === true && externalEvent !== null;

  const snoozedRequiredQuestion = evidence.snoozedRequiredQuestion ?? null;
  const proposal = evidence.proposal ?? null;
  const decisionReceipt = evidence.decisionReceipt ?? null;
  const checkingWait = evidence.checkingWait ?? null;

  const owesDelivery = evidence.shelved
    ? null
    : (evidence.owesDelivery ?? null);

  const continuation = evidence.continuation ?? null;

  const eligible =
    !evidence.closed &&
    continuation === null &&
    evidence.coverageComplete &&
    evidence.requiredInput.length === 0 &&
    evidence.activity.length === 0 &&
    evidence.failures.length === 0 &&
    blockers.length === 0 &&
    evidence.waits.length === 0 &&
    postponement === null &&
    proposal === null &&
    decisionReceipt === null &&
    snoozedRequiredQuestion === null &&
    checkingWait === null &&
    owesDelivery === null &&
    !requiresManualFollowUp;

  const recommended =
    eligible &&
    !evidence.shelved &&
    ownerAsk === null &&
    externalEvent === null &&
    fresh &&
    assessment.availability === "available" &&
    assessment.outcome?.kind !== "open" &&
    candidate.archiveReady === true &&
    !evidence.archiveDelayReason;

  let label: ThreadWorkLabel = "open";
  let code = "assessment-" + assessment.availability;
  let reason = evidence.unknownReason ?? assessment.reason;

  if (continuation !== null) {
    label = "open";
    code = "continued";
    reason = `Continued in ${continuation.title}`;
  } else if (evidence.requiredInput.length > 0) {
    const decision = evidence.requiredInput.find((input) => !input.textOnly);
    label = decision ? "needs-you" : "blocked";
    code = "required-input";
    reason =
      decision?.label ??
      evidence.requiredInput[0]?.label ??
      "Answer the pending question.";
  } else if (evidence.activity.length === 0 && evidence.failures.length > 0) {
    label = "failed";
    code = evidence.failures[0]?.code ?? "work-failed";
    reason = evidence.failures[0]?.text ?? "Work needs recovery.";
  } else if (proposal !== null) {
    label = "needs-you";
    code = "proposal";
    reason = proposal.label;
  } else if (decisionReceipt !== null) {
    label = decisionReceipt.needsReply ? "blocked" : "needs-you";
    code = "decision-receipt";
    reason = decisionReceipt.summary;
  } else if (snoozedRequiredQuestion !== null) {
    label = evidence.interactiveOnly ? "blocked" : "waiting";
    code = "snoozed-question";
    reason = snoozedRequiredQuestion.label;
  } else if (checkingWait !== null) {
    label = evidence.interactiveOnly ? "blocked" : "waiting";
    code = "checking-wait";
    reason = checkingWait.reason;
  } else if (evidence.activity.length > 0) {
    label = "working";
    code = "owned-work";
    const first = evidence.activity[0]?.label ?? "Work is running.";
    reason =
      evidence.activity.length === 1
        ? first
        : `${first.slice(0, 940)}; ${evidence.activity.length - 1} other active items`;
  } else if (blockers.length > 0) {
    label = "blocked";
    code = blockers[0]?.code ?? "blocked";
    reason = blockers[0]?.reason ?? "Work is blocked and needs attention.";
  } else if (evidence.waits.length > 0) {
    label = evidence.interactiveOnly ? "blocked" : "waiting";
    code = evidence.interactiveOnly ? "interactive-only-wait" : "external-wait";
    reason =
      evidence.waits[0]?.reason ?? "Waiting for the recorded dependency.";
  } else if (owesDelivery !== null) {
    label = "waiting";
    code = "owes-delivery";
    reason = owesDelivery.reason;
  } else if (postponement !== null) {
    code =
      evidence.coverageComplete && evidence.postponement === null
        ? "archive-suggestions-paused"
        : "postponed";
    reason = postponement.reason;
  } else if (ownerAsk !== null && !evidence.closed && !evidence.shelved) {
    label = "open";
    code = "assessed-ask";
    reason = ownerAsk;
  } else if (externalEvent !== null) {
    label = requiresManualFollowUp ? "blocked" : "external";
    code = requiresManualFollowUp
      ? "manual-follow-up-required"
      : "predicted-external-wait";
    reason = requiresManualFollowUp
      ? `Follow up in this chat when the dependency is ready (${externalEvent}).`
      : `Waiting on ${externalEvent}`;
  } else if (recommended) {
    label = "ready-to-archive";
    code = "assessed-complete";
    reason = candidate?.reason ?? "The requested work is assessed as complete.";
  } else if (!evidence.coverageComplete) {
    code = "unverified-work";
    reason = evidence.unknownReason ?? "Work ownership could not be verified.";
  } else if (evidence.shelved) {
    label = "open";
    code = "shelved";
    reason = "Shelved.";
  } else if (fresh && assessment.availability === "available") {
    code = "assessed-open";
    reason = evidence.archiveDelayReason ?? candidate.reason;
  }

  const reportedOwner =
    code === "assessed-open" && assessment.outcome?.kind === "open"
      ? assessment.outcome.owner
      : undefined;

  const actors: ThreadWorkActor[] = [
    ...(reportedOwner && reportedOwner !== "unknown"
      ? [
          {
            kind: reportedOwner,
            id: null,
            label:
              reportedOwner === "user"
                ? "You"
                : reportedOwner === "agent"
                  ? "Agent"
                  : "External dependency",
          } satisfies ThreadWorkActor,
        ]
      : []),
    ...(code === "required-input" ||
    code === "proposal" ||
    code === "decision-receipt" ||
    code === "assessed-ask" ||
    label === "failed" ||
    code === "manual-follow-up-required"
      ? [{ kind: "user", id: null, label: "You" } satisfies ThreadWorkActor]
      : []),
    ...evidence.activity.map((activity) => activity.actor),
    ...blockers.map((blocker) => blocker.actor),
    ...(checkingWait === null ? [] : [checkingWait.actor]),
    ...evidence.waits.map((wait) => wait.actor),
    ...(postponement === null ? [] : [postponement.resumeActor]),
    ...(label === "external" && externalEvent !== null
      ? [
          {
            kind: "external",
            id: null,
            label: externalEvent,
          } satisfies ThreadWorkActor,
        ]
      : []),
  ];

  const nextActors = actors.filter(
    (actor, index) =>
      actors.findIndex(
        (other) =>
          other.kind === actor.kind &&
          other.id === actor.id &&
          other.label === actor.label,
      ) === index,
  );

  if (nextActors.length === 0 && label !== "ready-to-archive")
    nextActors.push({
      kind: "unknown",
      id: null,
      label: "Next owner unconfirmed",
    });

  const notices = (evidence.notices ?? []).filter(
    (notice, index, all) =>
      all.findIndex((other) => other.id === notice.id) === index,
  );

  return {
    revision: evidence.revision,
    basis: evidence.basis,
    ...(evidence.interactiveOnly && { interactiveOnly: true }),
    primary: { label, reason: { code, text: reason } },
    activity: evidence.activity,
    requiredInput: evidence.requiredInput,
    optionalInput: evidence.optionalInput,
    failures: evidence.failures,
    ...(notices.length > 0 && { notices }),
    waits: evidence.waits,
    nextActors,
    assessment,
    postponement,
    archive: {
      eligible,
      recommended,
      reason: recommended
        ? reason
        : !evidence.coverageComplete
          ? (evidence.unknownReason ?? "Work ownership could not be verified.")
          : !eligible
            ? "The chat still has unresolved work."
            : ownerAsk !== null
              ? ownerAsk
              : externalEvent !== null
                ? `Waiting on ${externalEvent}`
                : (evidence.archiveDelayReason ?? assessment.reason),
    },
  };
}
