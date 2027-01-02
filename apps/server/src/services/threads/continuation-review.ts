import type { ThreadListEntry, ThreadWorkSummary } from "@omnyo/domain";

const zeroActivity = [
  "activeGoalCount",
  "activePlanModeCount",
  "activeBackgroundCommandCount",
  "activeBackgroundAgentCount",
  "activeSubagentCount",
  "activeWorkflowCount",
] as const;

const empty = (a: unknown) => Array.isArray(a) && !a.length;

export const validThread = (id: unknown) =>
  typeof id === "string" && /^thr_[A-Za-z0-9_-]{1,120}$/u.test(id);

export const positive = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n > 0;

export const nonempty = (s: unknown): s is string =>
  typeof s === "string" && s.trim().length > 0;

export function commitments(
  entries: ThreadWorkSummary["archive"]["commitments"],
  source: number,
  latest?: number,
) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 64)
    return null;

  const tasks = new Map<
    string,
    {
      request: number;
      status: "open" | "verified" | "cancelled";
      ref: number | null;
    }
  >();

  for (const entry of entries) {
    if (
      !entry ||
      !nonempty(entry.task) ||
      entry.task.length > 120 ||
      typeof entry.evidence !== "string" ||
      entry.evidence.length > 180
    )
      return null;
    const { task, status, evidence } = entry;
    const request = entry.requestSeq === 0 ? latest : entry.requestSeq;
    const ref = entry.referenceSeq === 0 ? latest : entry.referenceSeq;
    const key = JSON.stringify([request, task.trim()]);

    if (!positive(request) || request >= source || tasks.has(key)) return null;

    if (ref !== null && (!positive(ref) || ref <= request || ref >= source))
      return null;

    if (status === "open") {
      if (ref !== null) return null;
    } else {
      if (!nonempty(evidence)) return null;

      if (status === "cancelled") {
        if (ref === null) return null;
      } else if (status !== "verified") return null;
    }

    tasks.set(key, { request, status, ref });
  }

  return tasks;
}

function root(row: ThreadListEntry) {
  return (
    row.visibility === "visible" &&
    row.quiet === false &&
    row.parentThreadId === null &&
    row.lifecycleOwnerThreadId === null &&
    row.originKind === null &&
    row.originPluginId === null &&
    row.sourceThreadId === null &&
    row.pluginHome === false &&
    row.agentLaunched === false &&
    row.archivedAt === null &&
    row.deletedAt === null &&
    row.shelvedAt === null
  );
}

export function hold(reason: string) {
  return { kind: "hold", reason } as const;
}

export function reviewContinuation(row: ThreadListEntry) {
  if (!row || !validThread(row.id) || !root(row)) return hold("excluded");
  const w = row.work;

  if (
    row.status !== "idle" ||
    row.runtime?.displayStatus !== "idle" ||
    row.queuedWork !== "none" ||
    !zeroActivity.every((k) => row.activity?.[k] === 0)
  )
    return hold("busy");

  if (
    !w ||
    ![
      row.projectId,
      row.environmentId,
      row.providerId,
      row.environmentPath,
      row.environmentHostId,
    ].every(nonempty) ||
    !nonempty(w.basis) ||
    !nonempty(w.revision) ||
    typeof w.producerEpoch !== "string" ||
    !/^[a-f0-9]{64}$/u.test(w.producerEpoch)
  )
    return hold("unknown");

  if (
    row.hasPendingInteraction !== false ||
    row.attention?.kind !== "none" ||
    row.attention.requiredCount !== 0 ||
    row.attention.optionalCount !== 0 ||
    row.attention.callback !== null ||
    w.interactiveOnly !== undefined ||
    !empty(w.optionalInput) ||
    !empty(w.requiredInput)
  )
    return hold("input");

  if (
    !empty(w.activity) ||
    !empty(w.waits) ||
    !empty(w.failures) ||
    w.postponement !== null ||
    (w.notices !== undefined &&
      (!Array.isArray(w.notices) ||
        w.notices.some((n) => n?.severity !== "info")))
  )
    return hold("owned");
  const { archive, assessment, primary, nextActors } = w;

  if (
    archive?.eligible !== true ||
    assessment?.availability !== "available" ||
    !positive(assessment.sourceSeq) ||
    assessment.ask !== null ||
    assessment.waitingOn !== null
  )
    return hold("unknown");
  const outcome = assessment.outcome;
  const open = outcome?.kind === "open";

  if (open) {
    if (
      outcome.owner !== "agent" ||
      !Array.isArray(nextActors) ||
      nextActors.length !== 1 ||
      nextActors[0]?.kind !== "agent" ||
      nextActors[0].id !== null
    )
      return hold("otherOwner");

    if (
      primary?.label !== "open" ||
      primary.reason?.code !== "assessed-open" ||
      archive.recommended !== false ||
      archive.dismissal !== undefined ||
      archive.verifiedObjective !== undefined ||
      !nonempty(archive.pendingObjective)
    )
      return hold("unknown");
  } else {
    const unassigned =
      primary?.reason?.code === "assessed-open" &&
      primary.label === "open" &&
      Array.isArray(nextActors) &&
      nextActors.length === 1 &&
      nextActors[0]?.kind === "unknown";

    const ready =
      primary?.reason?.code === "assessed-complete" &&
      primary.label === "ready-to-archive" &&
      empty(nextActors);

    if (
      (outcome?.kind !== "action" && outcome?.kind !== "informational") ||
      !(ready || unassigned)
    )
      return hold("unknown");

    if (
      archive.pendingObjective ||
      (Array.isArray(archive.commitments) &&
        archive.commitments.some((t) => t?.status === "open"))
    )
      return hold("disagreement");
  }

  const tasks = commitments(archive.commitments, assessment.sourceSeq);

  if (!tasks || (!open && !nonempty(archive.verifiedObjective)))
    return hold("insufficient");

  const refs = new Set<number>();
  const pending: string[] = [];

  for (const [id, task] of tasks) {
    if (task.status === "cancelled") return hold("withdrawn");

    if (task.status === "open") pending.push(id);
    else if (task.ref !== null) refs.add(task.ref);
  }

  if (open && !pending.length) return hold("disagreement");

  if (!open && !refs.size) return hold("reportedDone");

  return {
    kind: "shadow",
    reason: open ? "propose" : "reportedDone",
    refs: [...refs],
    pending,
  } as const;
}
