import type { LunaEvidence, LunaPolicy, LunaSource } from "./luna-contract.js";

export function sourceKey(source: LunaSource) {
  return JSON.stringify([
    source.kind,
    "id" in source && source.id,
    source.kind === "excerpt" && source.sequence,
  ]);
}

const rank = { decision: 0, blocked: 1, running: 2, opportunity: 3 };

function identity({ obligation: key }: LunaEvidence) {
  switch (key.kind) {
    case "check":
      return [
        key.kind,
        key.repositoryId,
        key.pr,
        key.head,
        key.checkId,
        key.attempt,
      ];
    case "task":
      return [key.kind, key.assignmentId, key.generation, key.workId];
    case "request":
      return [key.kind, key.rootId, key.requestId];
    case "run":
      return [key.kind, key.issuer, key.runId];
  }
}

function compare(a: LunaEvidence, b: LunaEvidence) {
  return (
    rank[a.kind] - rank[b.kind] ||
    b.observedAt - a.observedAt ||
    a.id.localeCompare(b.id)
  );
}

export function lunaCards(
  evidence: readonly LunaEvidence[],
  level: LunaPolicy["level"],
) {
  const groups = new Map<string, LunaEvidence[]>();

  for (const item of evidence) {
    const key = JSON.stringify(identity(item));
    const existing = groups.get(key);

    if (existing) existing.push(item);
    else groups.set(key, [item]);
  }

  for (const items of groups.values()) items.sort(compare);

  return [...groups.entries()]
    .sort(([, a], [, b]) => compare(a[0]!, b[0]!))
    .slice(0, 5)
    .map(([key, items]) => {
      const first = items[0]!;
      const worker = items.find((item) => item.kind === "running");

      const claims = new Set(
        items.flatMap((item) => (item.claim ? [item.claim] : [])),
      );

      const overlap = new Set(
        items.flatMap((item) =>
          item.possibleOverlap ? [item.possibleOverlap] : [],
        ),
      );

      const target = first.kind === "decision" ? first : (worker ?? first);

      return {
        key,
        first,
        items,
        target,
        conflict: claims.size > 1,
        possibleOverlap: evidence.filter(
          (other) =>
            other.possibleOverlap &&
            overlap.has(other.possibleOverlap) &&
            JSON.stringify(identity(other)) !== key,
        ),
        action:
          level === "observe"
            ? "View source"
            : first.kind === "decision"
              ? "Open decision"
              : worker
                ? "Follow run"
                : first.kind === "blocked"
                  ? "Inspect blocker"
                  : "View details",
      };
    });
}
