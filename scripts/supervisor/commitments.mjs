import { createHash } from "node:crypto";

export const positive = (n) => Number.isSafeInteger(n) && n > 0;

export const nonempty = (s) => typeof s === "string" && s.trim().length > 0;

export function scopeKey(goal, open) {
  return createHash("sha256")
    .update(JSON.stringify([goal, [...open].sort()]))
    .digest("hex");
}

export function commitments(entries, source, latest) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 64)
    return null;
  const tasks = new Map();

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
