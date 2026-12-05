import type { DraftTransition, GraphDefinition, Trigger } from "../data/contract.js";

/**
 * Splits a machine's transitions into its main path and its exception paths
 * so the canvas can lead with the happy path and disclose the rest on demand.
 *
 * A transition is an exception when its trigger reports a failure (failed,
 * timed out, cancelled, no result, budget exhausted) or names a failing
 * result outcome. States reachable from the initial state through
 * non-exception transitions form the main path; every transition that starts
 * outside it, or is itself an exception, is secondary. Nothing is hidden from
 * the data: the canvas, inspector and outline only choose how loudly to show it.
 */
export type EdgeTier = "primary" | "secondary";

export interface FlowAnalysis {
  /** Tier per transition id. Every transition has an entry. */
  readonly tier: ReadonlyMap<string, EdgeTier>;
  /** States not reachable from the initial state through primary transitions. */
  readonly offPath: ReadonlySet<string>;
  /** Number of secondary transitions (with a target) leaving each state. */
  readonly secondaryOut: ReadonlyMap<string, number>;
  /** Number of secondary transitions (with a target) entering each state. */
  readonly secondaryIn: ReadonlyMap<string, number>;
}

export const EXCEPTION_TRIGGER_KINDS: ReadonlySet<Trigger["kind"]> = new Set([
  "failed",
  "timed-out",
  "cancelled",
  "no-result",
  "budget-exhausted",
]);

const FAILING_OUTCOME =
  /(^|-)(err|error|errors|fail|failed|failure|failing|timeout|timed-out|cannot|unfixable|rejected|unknown|exhausted|missing|stuck|blocked|invalid)(-|$)|^not-|^changes-required$/;

/** True when a trigger reports that the step did not do its job. */
export function isExceptionTrigger(trigger: Trigger): boolean {
  if (EXCEPTION_TRIGGER_KINDS.has(trigger.kind)) return true;

  return trigger.kind === "result" && FAILING_OUTCOME.test(trigger.outcome);
}

function increment(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

export function analyzeFlow(definition: GraphDefinition): FlowAnalysis {
  const stateIds = new Set(definition.states.map((state) => state.id));
  const tier = new Map<string, EdgeTier>();
  const secondaryOut = new Map<string, number>();
  const secondaryIn = new Map<string, number>();

  const initial = definition.initialStateId;

  if (initial === null || !stateIds.has(initial)) {
    for (const edge of definition.transitions) tier.set(edge.id, "primary");

    return { tier, offPath: new Set(), secondaryOut, secondaryIn };
  }

  const forward = new Map<string, DraftTransition[]>();

  for (const edge of definition.transitions) {
    if (edge.to === null || isExceptionTrigger(edge.trigger)) continue;

    const list = forward.get(edge.from) ?? [];
    list.push(edge);
    forward.set(edge.from, list);
  }

  const reached = new Set<string>([initial]);
  const queue = [initial];

  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const edge of forward.get(next) ?? []) {
      if (edge.to === null || reached.has(edge.to)) continue;

      reached.add(edge.to);
      queue.push(edge.to);
    }
  }

  for (const edge of definition.transitions) {
    const primary = reached.has(edge.from) && !isExceptionTrigger(edge.trigger);
    tier.set(edge.id, primary ? "primary" : "secondary");

    if (primary || edge.to === null) continue;

    increment(secondaryOut, edge.from);
    increment(secondaryIn, edge.to);
  }

  const offPath = new Set([...stateIds].filter((id) => !reached.has(id)));

  return { tier, offPath, secondaryOut, secondaryIn };
}
