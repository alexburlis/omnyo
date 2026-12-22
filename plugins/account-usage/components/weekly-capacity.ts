import type { Group } from "../contract.ts";
import type { BarReading } from "./usage-rail.tsx";

const WEIGHTS = {
  codex: new Map([
    ["plus", 1],
    ["prolite", 10],
    ["pro100", 10],
    ["pro", 20],
    ["pro200", 20],
    ["promax", 50],
    ["pro500", 50],
  ]),
  claude: new Map([
    ["pro", 1],
    ["max", 5],
    ["max5x", 5],
    ["max20x", 10],
    ["ultra", 10],
  ]),
};

function weeklyWeight(provider: Group["poolProvider"], plan: string | null) {
  const key = plan
    ?.toLowerCase()
    .replace(/[\s_$-]/gu, "")
    .replace("×", "x")
    .replace(provider === "codex" ? /^chatgpt/u : /^claude/u, "");

  return key ? WEIGHTS[provider].get(key) : undefined;
}

export function weeklyCapacity(group: Group, entries: BarReading[]) {
  const current = new Map<string, BarReading>();
  const subscriptions = new Set<string>();

  for (const entry of entries) {
    const { bar, reading } = entry;

    if (reading.disabled || bar.status === "no-access") continue;
    const id = bar.sharedQuotaId ?? bar.accountId;
    subscriptions.add(id);

    if (
      bar.status === "error" ||
      reading.unknown ||
      bar.remainingPercent === null ||
      bar.windowMinutes !== 10_080
    )
      continue;

    const previous = current.get(id);

    if (!previous || (entry.observedAt ?? 0) > (previous.observedAt ?? 0))
      current.set(id, entry);
  }

  const readings = Array.from(current.values(), (entry) => ({
    entry,
    weight: weeklyWeight(group.poolProvider, entry.bar.plan),
  }));

  const known = readings.filter(({ weight }) => weight !== undefined);
  const counted = known.length ? known : readings;
  let capacity = 0;
  let remaining = 0;

  for (const { entry, weight = 1 } of counted) {
    capacity += weight;
    remaining += weight * (entry.bar.remainingPercent ?? 0);
  }

  const unweighted = known.length === 0 && counted.length > 1;
  const mixed = new Set(known.map(({ weight }) => weight)).size > 1;

  return {
    percent: capacity ? Math.round(remaining / capacity) : null,
    counted: counted.map(({ entry }) => entry),
    total: subscriptions.size,
    partial: counted.length < subscriptions.size,
    unweighted,
    estimated: unweighted || (group.poolProvider === "codex" && mixed),
    volume: known.length
      ? {
          remaining: remaining / 100,
          capacity,
          unit: group.poolProvider === "codex" ? "Plus" : "Pro",
        }
      : null,
  };
}
