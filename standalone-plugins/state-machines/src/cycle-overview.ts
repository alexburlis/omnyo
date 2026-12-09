import { z } from "zod";
import { type JsonObject, type JsonValue, isJsonObject } from "./contracts/definition.js";
import {
  isCheckoffAttention,
  type RpcAttentionView,
  type RpcCycleOverview,
} from "./contracts/rpc.js";
import { type AttemptStatus } from "./contracts/events.js";
import { type AttentionItem, type InboxEvent, type Invocation } from "./data/records.js";
import { type Actor } from "./runtime/adapter.js";
import { type InstanceView, type StateMachineService } from "./service.js";
import { extractInvocationSubject } from "./subject.js";

export const ACTIVE_STEP_STATUSES = new Set<string>([
  "pending",
  "dispatching",
  "running",
  "result-ready",
  "cancel-requested",
  "uncertain",
]);

function isTerminalProblemStatus(status: AttemptStatus): boolean {
  return status === "failed" || status === "timed-out" || status === "uncertain";
}

function unrecoveredProblemSteps<
  T extends {
    invocationId: string;
    stateId: string;
    attempt: number;
    status: AttemptStatus;
    dismissedAt: number | null;
    skipped: boolean;
  },
>(steps: readonly T[], currentEntryInvocationIds: ReadonlySet<string>): T[] {
  return steps.filter((step) => {
    if (step.dismissedAt !== null) return false;

    if (step.skipped) return true;

    if (!currentEntryInvocationIds.has(step.invocationId)) return false;

    if (!isTerminalProblemStatus(step.status)) return false;

    return !steps.some(
      (later) =>
        later.stateId === step.stateId &&
        later.attempt > step.attempt &&
        (later.status === "succeeded" || ACTIVE_STEP_STATUSES.has(later.status)),
    );
  });
}

function contextObject(entries: readonly { path: string; value: JsonValue }[]): JsonObject {
  const result: JsonObject = {};

  for (const { path, value } of entries) {
    result[path] = value;
  }

  return result;
}

const nonEmptyTextSchema = z.string().trim().min(1);

const positiveIntSchema = z.number().int().positive();

const zeroNumberSchema = z.literal(0);

function nonEmptyString(value: JsonValue | undefined): string | null {
  const parsed = nonEmptyTextSchema.safeParse(value);

  return parsed.success ? parsed.data : null;
}

function readString(source: JsonObject, ...keys: string[]): string | null {
  for (const key of keys) {
    const found = nonEmptyString(source[key]);

    if (found) return found;
  }

  return null;
}

function readPositiveInt(source: JsonObject, ...keys: string[]): number | null {
  for (const key of keys) {
    const parsed = positiveIntSchema.safeParse(source[key]);

    if (parsed.success) return parsed.data;
  }

  return null;
}

function mergeJsonObject(target: JsonObject, source: JsonValue | undefined): void {
  if (!isJsonObject(source)) return;

  for (const [key, value] of Object.entries(source)) {
    if (value === null || value === undefined) continue;

    if (z.string().safeParse(value).success && nonEmptyString(value) === null) continue;

    if (zeroNumberSchema.safeParse(value).success && (key === "prNumber" || key === "dailyLimit"))
      continue;

    target[key] = value;
  }
}

export interface SidebarCycleProjection {
  key: string;
  label: string;
  title: string | null;
  updatedAt: number;
  completedAt: number | null;
  attentionKind: "checkoff" | "needs-input" | null;
  steps: {
    invocationId: string;
    threadId: string;
    stateId: string;
    stateTitle: string;
    status: AttemptStatus;
    attempt: number;
    dispatchedAt: number | null;
    completedAt: number | null;
    failureReason: string | null;
    dismissedAt: number | null;
    skipped: boolean;
  }[];
}

export interface SidebarInstanceProjection {
  openCheckoffCount: number;
  openBlockedCount: number;
  cycles: SidebarCycleProjection[];
}

function matchAttentionCycleKey(
  item: AttentionItem,
  cycles: readonly { key: string; steps: readonly { invocationId: string }[] }[],
  fallbackKey: string | null,
): string | null {
  const targetInvocationId = item.invocationId ?? item.cause?.invocationId ?? null;

  if (targetInvocationId) {
    const byInvocation = cycles.find((cycle) =>
      cycle.steps.some((step) => step.invocationId === targetInvocationId),
    );

    if (byInvocation) return byInvocation.key;
  }

  if (fallbackKey && cycles.some((cycle) => cycle.key === fallbackKey)) return fallbackKey;

  return cycles[0]?.key ?? null;
}

export function projectSidebarInstance(input: {
  instance: InstanceView;
  threadInvocations: readonly Invocation[];
  skippedInvocations: readonly { invocationId: string; dismissedAt: number | null }[];
  attentionItems: readonly AttentionItem[];
}): SidebarInstanceProjection {
  const { instance, threadInvocations, skippedInvocations, attentionItems } = input;
  const skippedIds = new Set(skippedInvocations.map((item) => item.invocationId));

  const cycleMap = new Map<
    string,
    {
      key: string;
      label: string;
      title: string | null;
      updatedAt: number;
      steps: SidebarCycleProjection["steps"];
    }
  >();

  for (const inv of threadInvocations) {
    if (!inv.threadId) continue;
    const subject = extractInvocationSubject(inv.context, inv.entryId);
    const timestamp = inv.quiescentAt ?? inv.receivedAt ?? (inv.dispatchedAt || instance.updatedAt);
    const existing = cycleMap.get(subject.key);

    const step: SidebarCycleProjection["steps"][number] = {
      invocationId: inv.invocationId,
      threadId: inv.threadId,
      stateId: inv.state.id,
      stateTitle: inv.state.title,
      status: inv.status,
      attempt: inv.attempt,
      dispatchedAt: inv.dispatchedAt || null,
      completedAt: inv.quiescentAt ?? inv.receivedAt ?? null,
      failureReason: inv.failureReason ?? null,
      dismissedAt: inv.dismissedAt ?? null,
      skipped: skippedIds.has(inv.invocationId),
    };

    if (existing) {
      existing.steps.push(step);

      if (timestamp > existing.updatedAt) existing.updatedAt = timestamp;

      if (!existing.title && subject.title) existing.title = subject.title;
    } else {
      cycleMap.set(subject.key, {
        key: subject.key,
        label: subject.label,
        title: subject.title,
        updatedAt: timestamp,
        steps: [step],
      });
    }
  }

  const rawCycles = [...cycleMap.values()]
    .map((cycle) => ({
      ...cycle,
      steps: [...cycle.steps].sort(
        (left, right) =>
          (left.dispatchedAt ?? 0) - (right.dispatchedAt ?? 0) ||
          left.attempt - right.attempt ||
          left.invocationId.localeCompare(right.invocationId),
      ),
    }))
    .sort((left, right) => right.updatedAt - left.updatedAt || left.key.localeCompare(right.key));

  const activeSubject = extractInvocationSubject(contextObject(instance.context), instance.entryId);

  const attentionByCycle = new Map<string, AttentionItem[]>();

  for (const item of attentionItems) {
    const key = matchAttentionCycleKey(item, rawCycles, activeSubject.key);

    if (!key) continue;
    const list = attentionByCycle.get(key) ?? [];
    list.push(item);
    attentionByCycle.set(key, list);
  }

  const instanceActivelyWorking =
    (instance.lifecycle === "running" ||
      instance.lifecycle === "paused" ||
      instance.lifecycle === "stopping") &&
    instance.phase !== "waiting";

  const currentEntryInvocationIds = new Set(
    threadInvocations
      .filter((inv) => inv.entryId === instance.entryId)
      .map((inv) => inv.invocationId),
  );

  const cycles: SidebarCycleProjection[] = rawCycles.map((cycle) => {
    const cycleAttention = attentionByCycle.get(cycle.key) ?? [];
    const hasCheckoff = cycleAttention.some((item) => isCheckoffAttention(item));
    const hasBlockedAttention = cycleAttention.some((item) => !isCheckoffAttention(item));
    const problems = unrecoveredProblemSteps(cycle.steps, currentEntryInvocationIds);

    const attentionKind: "checkoff" | "needs-input" | null =
      hasBlockedAttention || problems.length > 0 ? "needs-input" : hasCheckoff ? "checkoff" : null;

    const hasRunningStep = cycle.steps.some((step) => ACTIVE_STEP_STATUSES.has(step.status));
    const isActiveCycle = cycle.key === activeSubject.key && instanceActivelyWorking;

    const isDone = attentionKind === null && !hasRunningStep && !isActiveCycle;

    const latestStepAt = cycle.steps.reduce(
      (max, step) => Math.max(max, step.completedAt ?? step.dispatchedAt ?? 0),
      cycle.updatedAt,
    );

    return {
      ...cycle,
      completedAt: isDone ? latestStepAt : null,
      attentionKind,
    };
  });

  const checkoffCount = attentionItems.filter((item) => isCheckoffAttention(item)).length;
  const blockedAttention = attentionItems.filter((item) => !isCheckoffAttention(item));

  const coveredInvocationIds = new Set(
    blockedAttention.flatMap((item) =>
      [item.invocationId, item.cause?.invocationId ?? null].filter(
        (value): value is string => value !== null,
      ),
    ),
  );

  const extraSkippedCount = skippedInvocations.filter(
    (item) => item.dismissedAt === null && !coveredInvocationIds.has(item.invocationId),
  ).length;

  return {
    openCheckoffCount: checkoffCount,
    openBlockedCount: blockedAttention.length + extraSkippedCount,
    cycles,
  };
}

function formatDurationCompact(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const seconds = Math.round(ms / 1000);

  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = seconds % 60;

  if (minutes < 60) return remSeconds > 0 ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;

  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

function extractCulpritLocation(context: JsonObject): string | null {
  const direct = readString(context, "culprit", "filePath", "culpritLocation", "location");

  if (direct) return direct;

  const text = readString(context, "issueSummary", "rootCause", "eventSummary");

  if (!text) return null;

  const match = text.match(/([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]{1,8}(?::\d+(?::\d+)?)?)/);

  return match?.[1]?.replace(/^\/+/, "") ?? null;
}

function resolveReproductionStatus(
  steps: readonly { stateId: string; status: AttemptStatus }[],
  context: JsonObject,
  hasActiveWork: boolean,
): RpcCycleOverview["reproduction"]["status"] {
  const outcome = readString(context, "lastOutcome");

  if (outcome === "not-reproducible" || outcome === "not-actionable") return "not-reproducible";

  const reproSteps = steps.filter(
    (step) =>
      step.stateId.includes("reproduc") ||
      step.stateId.includes("replicat") ||
      step.stateId === "repro",
  );

  if (reproSteps.some((step) => ACTIVE_STEP_STATUSES.has(step.status))) return "pending";

  if (reproSteps.some((step) => step.status === "succeeded")) return "verified";

  if (reproSteps.some((step) => isTerminalProblemStatus(step.status))) return "failed";

  if (readString(context, "reproCommand", "reproEnvironment")) return "verified";

  if (steps.some((step) => step.stateId.includes("solve") || step.stateId.includes("fix")))
    return "skipped";

  return hasActiveWork ? "pending" : "skipped";
}

function sameIssueKey(left: JsonObject, right: JsonObject): string | null {
  return (
    readString(left, "issueKey", "shortId", "eventKey", "issueUrl", "eventUrl") ??
    readString(right, "issueKey", "shortId", "eventKey", "issueUrl", "eventUrl")
  );
}

function matchesIssueContext(candidate: JsonObject, target: JsonObject): boolean {
  for (const field of ["issueKey", "shortId", "eventKey", "issueUrl", "eventUrl"] as const) {
    const a = nonEmptyString(target[field]);
    const b = nonEmptyString(candidate[field]);

    if (a && b && a === b) return true;
  }

  return false;
}

function buildContextPairs(
  context: JsonObject,
  instance: InstanceView,
): { label: string; value: string }[] {
  const pairs: { label: string; value: string }[] = [];

  const push = (label: string, value: string | null) => {
    if (value) pairs.push({ label, value });
  };

  push("Repository", readString(context, "githubRepository"));
  push("Issue", readString(context, "issueKey", "shortId", "eventKey"));
  push("Branch", readString(context, "branch", "headBranch"));
  push("Base", readString(context, "baseBranch", "targetBranch"));
  push("Delivery", readString(context, "deliveryMode", "reactionMode"));
  push("Outcome", readString(context, "lastOutcome", "classification"));
  push("Environment", readString(context, "reproEnvironment") ?? instance.environmentId);

  return pairs;
}

function mergeCycleContext(input: {
  matchingInvocations: readonly Invocation[];
  allInboxEvents: readonly InboxEvent[];
  instanceContext: JsonObject;
  isCurrentInstanceCycle: boolean;
  cycleKey: string;
}): JsonObject {
  const merged: JsonObject = {};
  const matchingInvIds = new Set(input.matchingInvocations.map((inv) => inv.invocationId));
  const matchingEntryIds = new Set(input.matchingInvocations.map((inv) => inv.entryId));

  for (const inv of input.matchingInvocations) {
    mergeJsonObject(merged, inv.context);
  }

  const targetIdentity = { ...merged };

  for (const evt of input.allInboxEvents) {
    const matchesInvOrEntry = matchingInvIds.has(evt.subject) || matchingEntryIds.has(evt.entryId);

    const payloadObj = isJsonObject(evt.payload) ? evt.payload : null;
    const payloadSubject = payloadObj ? extractInvocationSubject(payloadObj, evt.entryId) : null;

    const matchesIdentity =
      payloadSubject?.key === input.cycleKey ||
      (payloadObj !== null &&
        sameIssueKey(targetIdentity, payloadObj) !== null &&
        matchesIssueContext(payloadObj, targetIdentity));

    if (!matchesInvOrEntry && !matchesIdentity) continue;
    mergeJsonObject(merged, evt.payload);
  }

  if (input.isCurrentInstanceCycle) {
    mergeJsonObject(merged, input.instanceContext);
  }

  return merged;
}

function buildRegressionHistory(input: {
  service: StateMachineService;
  machineId: string;
  cycleKey: string;
  targetContext: JsonObject;
  targetLabel: string;
  actor?: Actor;
}): RpcCycleOverview["history"] {
  const instances = input.service.listInstances(
    { machineId: input.machineId, limit: 30 },
    input.actor,
  );

  const buckets = new Map<string, RpcCycleOverview["history"][number]>();

  for (const inst of instances) {
    const evidence = input.service.listCycleEvidence({ instanceId: inst.instanceId }, input.actor);

    for (const inv of evidence.invocations) {
      const subject = extractInvocationSubject(inv.context, inv.entryId);
      const sameRun = subject.key === input.cycleKey;

      const sameIssue = matchesIssueContext(inv.context, input.targetContext);

      if (!sameRun && !sameIssue) continue;

      const timestamp = inv.quiescentAt ?? inv.receivedAt ?? (inv.dispatchedAt || inst.updatedAt);
      const prNumber = readPositiveInt(inv.context, "prNumber");
      const prUrl = readString(inv.context, "prUrl");
      const outcome = readString(inv.context, "lastOutcome") ?? inv.status;
      const existing = buckets.get(subject.key);

      if (!existing) {
        buckets.set(subject.key, {
          cycleKey: subject.key,
          label: subject.label,
          title: subject.title,
          updatedAt: timestamp,
          outcome,
          prNumber,
          prUrl,
          threadId: inv.threadId,
        });
      } else {
        if (timestamp > existing.updatedAt) existing.updatedAt = timestamp;

        if (!existing.title && subject.title) existing.title = subject.title;

        if (prNumber) existing.prNumber = prNumber;

        if (prUrl) existing.prUrl = prUrl;

        if (readString(inv.context, "lastOutcome")) existing.outcome = outcome;

        if (inv.threadId) existing.threadId = inv.threadId;
      }
    }
  }

  return [...buckets.values()].sort((left, right) => right.updatedAt - left.updatedAt).slice(0, 12);
}

export function buildCycleOverview(input: {
  service: StateMachineService;
  instanceId: string;
  cycleKey: string;
  actor?: Actor;
  formatAttention: (item: AttentionItem) => RpcAttentionView;
}): RpcCycleOverview {
  const { service, instanceId, cycleKey, actor, formatAttention } = input;
  const instance = service.inspectInstance({ instanceId }, actor);
  const draft = service.getDraft({ machineId: instance.machineId }, actor);
  const evidence = service.listCycleEvidence({ instanceId }, actor);

  const skippedIds = new Set(
    service.listSkippedInvocations(instanceId, actor).map((item) => item.invocationId),
  );

  const matchingInvocations = evidence.invocations
    .filter((inv) => extractInvocationSubject(inv.context, inv.entryId).key === cycleKey)
    .sort(
      (left, right) =>
        (left.dispatchedAt || 0) - (right.dispatchedAt || 0) ||
        left.attempt - right.attempt ||
        left.invocationId.localeCompare(right.invocationId),
    );

  const activeContext = contextObject(instance.context);
  const activeSubject = extractInvocationSubject(activeContext, instance.entryId);
  const isCurrentInstanceCycle = activeSubject.key === cycleKey || cycleKey === instance.entryId;

  const mergedContext = mergeCycleContext({
    matchingInvocations,
    allInboxEvents: evidence.inboxEvents,
    instanceContext: activeContext,
    isCurrentInstanceCycle,
    cycleKey,
  });

  const matchingInvIds = new Set(matchingInvocations.map((inv) => inv.invocationId));
  const matchingEntryIds = new Set(matchingInvocations.map((inv) => inv.entryId));

  const openAttentionRaw = evidence.attentionItems.filter((item) => {
    if (item.resolvedAt !== null) return false;

    if (item.invocationId && matchingInvIds.has(item.invocationId)) return true;

    if (item.cause?.invocationId && matchingInvIds.has(item.cause.invocationId)) return true;

    if (matchingEntryIds.has(item.entryId)) return true;

    return isCurrentInstanceCycle && item.entryId === instance.entryId;
  });

  const pendingAttention = openAttentionRaw.map(formatAttention);

  const steps: RpcCycleOverview["steps"] = matchingInvocations.map((inv) => ({
    invocationId: inv.invocationId,
    threadId: inv.threadId ?? null,
    stateId: inv.state.id,
    stateTitle: inv.state.title,
    status: inv.status,
    attempt: inv.attempt,
    dispatchedAt: inv.dispatchedAt || null,
    completedAt: inv.quiescentAt ?? inv.receivedAt ?? null,
    failureReason: inv.failureReason ?? null,
    dismissedAt: inv.dismissedAt ?? null,
    skipped: skippedIds.has(inv.invocationId),
  }));

  const currentEntryInvocationIds = new Set(
    matchingInvocations
      .filter((inv) => inv.entryId === instance.entryId)
      .map((inv) => inv.invocationId),
  );

  const skippedSteps = steps.filter((step) => step.skipped && step.dismissedAt === null);
  const unrecoveredProblems = unrecoveredProblemSteps(steps, currentEntryInvocationIds);
  const hasCheckoff = pendingAttention.some((item) => isCheckoffAttention(item));

  const hasBlocked =
    pendingAttention.some((item) => !isCheckoffAttention(item)) || unrecoveredProblems.length > 0;

  const hasRunningStep = steps.some((step) => ACTIVE_STEP_STATUSES.has(step.status));

  const rowState: RpcCycleOverview["rowState"] = hasBlocked
    ? "needs-input"
    : hasCheckoff
      ? "checkoff"
      : hasRunningStep ||
          (isCurrentInstanceCycle &&
            (instance.lifecycle === "running" ||
              instance.lifecycle === "paused" ||
              instance.lifecycle === "stopping") &&
            instance.phase !== "waiting")
        ? "running"
        : "done";

  const statusLabel =
    rowState === "checkoff"
      ? "Ready to check off"
      : rowState === "needs-input"
        ? (pendingAttention[0]?.title ?? "Needs input")
        : rowState === "running"
          ? instance.summary
          : "Completed";

  const latestInvocation = matchingInvocations.at(-1);

  const subjectFromInv = latestInvocation
    ? extractInvocationSubject(latestInvocation.context, latestInvocation.entryId)
    : activeSubject;

  const updatedAt = steps.reduce(
    (max, step) => Math.max(max, step.completedAt ?? step.dispatchedAt ?? 0),
    instance.updatedAt,
  );

  const firstDispatch = steps.reduce<number | null>(
    (min, step) =>
      step.dispatchedAt !== null && (min === null || step.dispatchedAt < min)
        ? step.dispatchedAt
        : min,
    null,
  );

  const succeededSteps = steps.filter((step) => step.status === "succeeded").length;
  const fixSummary = readString(mergedContext, "fixSummary", "summary");

  const rootCauseSummary =
    readString(mergedContext, "rootCause", "cause", "eventReason") ??
    unrecoveredProblems[0]?.failureReason ??
    pendingAttention[0]?.cause?.reason ??
    null;

  const title =
    readString(mergedContext, "issueTitle", "eventTitle") ??
    subjectFromInv.title ??
    (matchingInvocations.length === 0 ? instance.summary : null);

  const verdict =
    pendingAttention[0]?.cause?.reason ??
    fixSummary ??
    rootCauseSummary ??
    readString(mergedContext, "reviewSummary", "verificationReport");

  const reproStep = steps.find(
    (step) =>
      (step.stateId.includes("reproduc") || step.stateId.includes("replicat")) && step.threadId,
  );

  const primaryThreadId =
    [...steps].reverse().find((step) => step.threadId !== null)?.threadId ?? instance.homeThreadId;

  const history = buildRegressionHistory({
    service,
    machineId: instance.machineId,
    cycleKey,
    targetContext: mergedContext,
    targetLabel: subjectFromInv.label,
    actor,
  });

  const prNumber = readPositiveInt(mergedContext, "prNumber");
  const lastOutcome = readString(mergedContext, "lastOutcome", "classification");

  const telemetry: { label: string; value: string }[] = [
    { label: "Steps", value: `${succeededSteps}/${Math.max(1, steps.length)}` },
    {
      label: "Duration",
      value:
        firstDispatch !== null && updatedAt >= firstDispatch
          ? formatDurationCompact(updatedAt - firstDispatch)
          : "Just started",
    },
    {
      label: "Attempts",
      value: `${steps.reduce((sum, step) => Math.max(sum, step.attempt), 1)}`,
    },
    {
      label: "Delivery",
      value:
        readString(mergedContext, "mergeCommit") !== null
          ? "Merged"
          : prNumber !== null
            ? `PR #${prNumber}`
            : readString(mergedContext, "commitSha") !== null
              ? "Local commit"
              : (lastOutcome ?? instance.lifecycle),
    },
  ];

  return {
    machineId: instance.machineId,
    machineName: draft.document.name,
    instanceId,
    instanceLifecycle: instance.lifecycle,
    instancePhase: instance.phase,
    cycleKey,
    label: subjectFromInv.label || cycleKey,
    title,
    verdict,
    rowState,
    statusLabel,
    regressionCount: Math.max(0, history.filter((item) => item.cycleKey !== cycleKey).length),
    updatedAt,
    completedAt: rowState === "done" ? updatedAt : null,
    primaryThreadId,
    homeThreadId: instance.homeThreadId,
    pendingAttention,
    skippedSteps,
    steps,
    rootCause: {
      summary: rootCauseSummary,
      location: extractCulpritLocation(mergedContext),
      issueSummary: readString(mergedContext, "issueSummary", "eventSummary"),
      issueKey: readString(mergedContext, "issueKey", "eventKey"),
      shortId: readString(mergedContext, "shortId"),
      issueUrl: readString(mergedContext, "issueUrl", "eventUrl"),
      culpritExcerpt:
        readString(mergedContext, "reviewFeedback") ??
        unrecoveredProblems[0]?.failureReason ??
        null,
    },
    reproduction: {
      status: resolveReproductionStatus(steps, mergedContext, rowState !== "done"),
      environment: readString(mergedContext, "reproEnvironment") ?? instance.environmentId,
      command: readString(mergedContext, "reproCommand"),
      threadId: reproStep?.threadId ?? null,
    },
    fix: {
      summary: fixSummary,
      plan: readString(mergedContext, "fixPlan"),
      branch: readString(mergedContext, "branch", "headBranch"),
      baseBranch: readString(mergedContext, "baseBranch", "targetBranch"),
      commitSha: readString(mergedContext, "commitSha", "headSha", "prHeadSha"),
      prNumber,
      prUrl: readString(mergedContext, "prUrl"),
      reviewSummary: readString(mergedContext, "reviewSummary"),
      verificationReport: readString(mergedContext, "verificationReport"),
      mergeCommit: readString(mergedContext, "mergeCommit"),
      lastOutcome,
    },
    telemetry,
    contextPairs: buildContextPairs(mergedContext, instance),
    history,
  };
}
