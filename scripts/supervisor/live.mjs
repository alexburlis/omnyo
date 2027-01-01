import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { commitments, nonempty, positive, scopeKey } from "./commitments.mjs";

const buffered = promisify(execFile);

const batchSize = 10;

const pageSize = 1000;

const zeroActivity = [
  "activeGoalCount",
  "activePlanModeCount",
  "activeBackgroundCommandCount",
  "activeBackgroundAgentCount",
  "activeSubagentCount",
  "activeWorkflowCount",
];

const empty = (a) => Array.isArray(a) && !a.length;

export const validThread = (id) =>
  typeof id === "string" && /^thr_[A-Za-z0-9_-]{1,120}$/u.test(id);

async function read(args) {
  const { stdout } = await buffered("omnyo", ["thread", ...args, "--json"], {
    timeout: 15000,
    maxBuffer: 32 * 1024 * 1024,
    encoding: "utf8",
  });

  return JSON.parse(stdout);
}

export const local = {
  async list(id) {
    if (id !== undefined) {
      if (!validThread(id)) throw new Error("Invalid thread");

      return read(["list", "--thread", id]);
    }

    const rows = [];

    for (let offset = 0; offset < 100 * pageSize; offset += pageSize) {
      const page = await read([
        "list",
        "--limit",
        String(pageSize),
        "--offset",
        String(offset),
      ]);

      if (!Array.isArray(page) || page.length > pageSize)
        throw new Error("Invalid thread page");
      rows.push(...page);

      if (page.length < pageSize) return rows;
    }

    throw new Error("Incomplete roster");
  },
  async proofs(id, refs) {
    if (
      !validThread(id) ||
      !refs.length ||
      refs.length > batchSize ||
      !refs.every(positive)
    )
      throw new Error("Invalid proof lookup");

    return read([
      "proof",
      id,
      ...refs.flatMap((n) => ["--event-seq", String(n)]),
    ]);
  },
};

function root(row) {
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

function hold(reason) {
  return { kind: "hold", reason };
}

export function decide(row) {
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
      !["action", "informational"].includes(outcome?.kind) ||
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

  if ([...tasks.values()].some((t) => t.status === "cancelled"))
    return hold("withdrawn");

  const refs = [
    ...new Set(
      [...tasks.values()]
        .filter((t) => t.status === "verified" && t.ref !== null)
        .map((t) => t.ref),
    ),
  ];

  const pending = [...tasks]
    .filter(([, task]) => task.status === "open")
    .map(([id]) => id);

  if (open && !pending.length) return hold("disagreement");

  if (!open && !refs.length) return hold("reportedDone");

  const key = createHash("sha256")
    .update(
      JSON.stringify([
        row.id,
        row.projectId,
        row.providerId,
        row.environmentId,
        row.environmentHostId,
        row.environmentPath,
        row.environmentBranchName,
        row.claudeProfileBinding,
        row.serviceTier,
        w.revision,
        w.producerEpoch,
        w.basis,
        assessment.sourceSeq,
        archive.commitments,
        archive.pendingObjective,
      ]),
    )
    .digest("hex");

  return {
    kind: "shadow",
    reason: open ? "propose" : "reportedDone",
    scope: open ? scopeKey(archive.pendingObjective, pending) : null,
    key,
    refs,
  };
}

async function fresh(reader, id, d) {
  const rows = await reader.list(id);

  const check =
    Array.isArray(rows) && rows.length === 1 ? decide(rows[0]) : null;

  return (
    check?.kind === "shadow" && check.key === d.key && check.reason === d.reason
  );
}

async function inspect(reader, id, d) {
  const evidence = { passed: 0, failed: 0, unknown: 0 };

  for (let i = 0; i < d.refs.length; i += batchSize) {
    if (!(await fresh(reader, id, d))) return hold("changed");
    const refs = d.refs.slice(i, i + batchSize);
    const response = await reader.proofs(id, refs);

    if (
      response?.threadId !== id ||
      !Array.isArray(response.proofs) ||
      response.proofs.length !== refs.length
    ) {
      evidence.unknown += refs.length;
      continue;
    }

    for (const [index, seq] of refs.entries()) {
      const match = response.proofs[index],
        event = match?.execution;

      if (match?.status !== "matched" || event?.eventSeq !== seq)
        evidence.unknown++;
      else if (event.status === "failed") evidence.failed++;
      else if (
        event.status !== "completed" ||
        !Number.isInteger(event.exitCode)
      )
        evidence.unknown++;
      else if (event.exitCode === 0) evidence.passed++;
      else evidence.failed++;
    }
  }

  if (!(await fresh(reader, id, d))) return hold("changed");

  return {
    kind: "checked",
    reason: evidence.failed
      ? "conflict"
      : evidence.unknown
        ? "unconfirmed"
        : d.reason,
    evidence,
  };
}

export async function predict(reader, id, seq) {
  const rows = await reader.list(id);

  if (
    !Array.isArray(rows) ||
    rows.length > 1 ||
    (rows.length === 1 && rows[0]?.id !== id)
  )
    throw new Error("Unexpected thread");

  const [row] = rows;

  if (row?.work?.assessment?.sourceSeq !== seq) return null;
  const decision = decide(row);

  const { reason } =
    decision.kind === "shadow" && decision.reason === "propose"
      ? await inspect(reader, id, decision)
      : decision;

  if (["changed", "excluded", "busy", "unknown"].includes(reason)) return null;

  return reason === "propose" ? { reason, scope: decision.scope } : { reason };
}

export async function observe(
  reader,
  { inspect: verify = false, thread } = {},
) {
  const rows = await reader.list(thread);

  if (
    !Array.isArray(rows) ||
    (thread !== undefined && (rows.length !== 1 || rows[0]?.id !== thread))
  )
    throw new Error("Missing thread");

  const decisions = {},
    evidence = { passed: 0, failed: 0, unknown: 0 };

  const seen = new Set();

  for (const row of rows) {
    if (!nonempty(row?.id) || seen.has(row.id))
      throw new Error("Roster changed");
    seen.add(row.id);
  }

  for (const row of rows) {
    let result = decide(row);

    if (verify && result.kind === "shadow") {
      result = await inspect(reader, row.id, result);

      if (result.kind === "checked")
        for (const key of Object.keys(evidence))
          evidence[key] += result.evidence[key];
    }

    decisions[result.reason] = (decisions[result.reason] ?? 0) + 1;
  }

  return {
    mode: verify ? "inspect" : "shadow",
    total: rows.length,
    decisions,
    evidence,
  };
}
