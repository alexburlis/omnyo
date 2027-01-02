import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  reviewContinuation,
  validThread,
  nonempty,
  positive,
  hold,
} from "../../apps/server/src/services/threads/continuation-review.ts";
import { scopeKey } from "./commitments.mjs";

export { validThread };

const buffered = promisify(execFile);

const batchSize = 10;

const pageSize = 1000;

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

export function decide(row) {
  const review = reviewContinuation(row);

  if (review.kind === "hold") return review;

  const { pending, refs, reason } = review;
  const w = row.work;
  const { assessment, archive } = w;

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
    reason,
    scope:
      reason === "propose" ? scopeKey(archive.pendingObjective, pending) : null,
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
