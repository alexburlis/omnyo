import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { resolveBuildQueueDir } from "./build-queue.mjs";
import { readTypecheckHistory } from "./lib/typecheck-metrics.mjs";

function estimates(pairs) {
  const groups = new Map();

  for (const { profile, beforeMs, afterMs, first, verified } of pairs) {
    if (
      !/^[a-f0-9]{64}$/u.test(profile) ||
      verified !== true ||
      ![beforeMs, afterMs].every((ms) => Number.isSafeInteger(ms) && ms > 0) ||
      !["before", "after"].includes(first)
    )
      throw new Error("Invalid or unverified typecheck pair");
    const group = groups.get(profile) ?? { first: [], deltas: [] };
    group.deltas.push(beforeMs - afterMs);
    group.first.push(first);
    groups.set(profile, group);
  }

  const result = new Map();

  for (const [key, { first, deltas }] of groups) {
    if (deltas.length < 5 || first.some((v, i) => i > 0 && first[i - 1] === v))
      continue;
    deltas.sort((a, b) => a - b);
    const mid = Math.floor(deltas.length / 2);
    result.set(
      key,
      (deltas[mid] + deltas[Math.floor((deltas.length - 1) / 2)]) / 2,
    );
  }

  return result;
}

function totals() {
  return {
    runs: 0,
    passed: 0,
    failed: 0,
    scoped: 0,
    elapsedMs: 0,
    matched: 0,
    estimatedSavedMs: null,
    otherJobsWaitingMs: 0,
    modeledOtherWaitSavedMs: null,
  };
}

export function savingsReport(rows, pairs = []) {
  const savings = estimates(pairs);
  const waits = rows.filter((row) => row.kind === "wait");
  const daily = {};
  const total = totals();

  for (const r of rows) {
    if (r.kind !== "check") continue;
    const day = new Date(r.end).toISOString().slice(0, 10);

    const saved =
      r.outcome === "passed" && r.mode === "scoped"
        ? savings.get(r.profile)
        : undefined;

    let overlap = 0;
    let downstream = 0;

    for (const w of waits) {
      const start = w.end - w.waitMs;

      const shared =
        Math.min(r.end, w.end) - Math.max(r.end - r.elapsedMs, start);

      if (shared <= 0) continue;
      overlap += shared;

      // INVARIANT: This scenario shifts only the waiters still queued at completion.
      if (saved !== undefined && w.admitted && w.end >= r.end) {
        downstream += Math.max(-shared, saved);
      }
    }

    for (const t of [total, (daily[day] ??= totals())]) {
      t.runs++;

      if (r.outcome === "passed") t.passed++;
      else t.failed++;

      if (r.mode === "scoped") t.scoped++;
      t.elapsedMs += r.elapsedMs;
      t.otherJobsWaitingMs += overlap;

      if (saved !== undefined) {
        t.matched++;
        t.estimatedSavedMs = (t.estimatedSavedMs ?? 0) + saved;
        t.modeledOtherWaitSavedMs =
          (t.modeledOtherWaitSavedMs ?? 0) + downstream;
      }
    }
  }

  return { total, daily };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { pairs: { type: "string" }, runs: { type: "boolean" } },
  });

  const rows = readTypecheckHistory(resolveBuildQueueDir());

  const pairs = values.pairs
    ? JSON.parse(readFileSync(values.pairs, "utf8"))
    : [];

  console.log(
    JSON.stringify(
      {
        ...savingsReport(rows, pairs),
        runs: values.runs ? rows.filter((r) => r.kind === "check") : undefined,
      },
      null,
      2,
    ),
  );
}
