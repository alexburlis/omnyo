import type { ExperimentalPluginRpcHandlerContext as Caller } from "@omnyo/plugin-sdk";
import {
  digest,
  observationSchema,
  referenceSchema,
  eligible,
  inQuietHours,
  mandateSchema,
  nextChecks,
  stage,
  type Mandate,
  type Observation,
} from "./policy.js";
import { requireOwner } from "./subscriptions.js";
import type { Root } from "./runtime.js";

type Example = {
  observations: Observation[];
  omitted: string[];
  reads: number;
};

export function previewDiscovery(input: Mandate, sample: Example, at: number) {
  const m = mandateSchema.parse(input);
  const items = eligible(m, sample.observations, at).slice(0, 5);

  const held =
    inQuietHours(m, at) &&
    !items.some((o) => m.immediate.some((k) => k === o.signal));

  return {
    reasons: items.map((o) => ({
      fact: o.fact,
      reason: stage(o, at),
      missingRead: o.missingRead,
    })),
    omissions: sample.omitted,
    proposals: m.sources.map((s) => ({
      operation: s.operation,
      filter: s.filter,
      limit: s.maxReads,
    })),
    delivery: items.length === 0 ? "empty" : held ? "quiet" : "private",
    reads: sample.reads,
    maxReads: m.caps.reads,
    starts: m.weekly ? 1 : 0,
    dates: nextChecks(m, at),
  } as const;
}

export type Preview = ReturnType<typeof previewDiscovery>;

export interface Once {
  now(): number;
  authorize(ctx: Caller, m: Mandate): boolean;
  reserve(
    m: Mandate,
    requestId: string,
    deadline: number,
  ): Promise<Pick<Root, "chargeRead" | "settle" | "read"> | null>;
  resolve(m: Mandate, ref: Observation["ref"]): Observation | null;
}

export async function runDiscoveryOnce(
  ctx: Caller,
  input: Mandate,
  requestId: string,
  api: Once,
) {
  const m = mandateSchema.parse({ ...input, weekly: null });
  const deadline = api.now() + m.caps.minutes * 60000;

  function verify() {
    requireOwner(ctx, m, api.now());

    if (!requestId || api.now() >= deadline || !api.authorize(ctx, m))
      throw new Error("Check access before using this bot.");
  }

  verify();
  const root = await api.reserve(m, requestId, deadline);

  if (!root) throw new Error("Check the remaining read allowance.");
  const refs: Observation["ref"][] = [];
  const omitted: string[] = [];
  let reads = 0;
  let outcome: "held" | "partial" | "complete" = "held";

  try {
    for (const s of m.sources) {
      verify();

      if (
        s.expiresAt <= api.now() ||
        reads >= m.caps.reads ||
        !(await root.chargeRead(s))
      ) {
        omitted.push(s.operation);
        continue;
      }

      verify();
      reads++;

      const page = await root.read(s, {
        after: s.cursor,
        upper: String(api.now()),
        page: null,
      });

      if (
        page.kind !== "page" ||
        page.next !== null ||
        page.references.length > 100 ||
        page.references.some((ref) => ref.sourceId !== s.id)
      ) {
        omitted.push(s.operation);
        continue;
      }

      refs.push(...page.references);
    }

    outcome = omitted.length ? "partial" : "complete";
  } finally {
    await root.settle(outcome);
  }

  verify();
  const observations: Observation[] = [];

  for (const ref of refs) {
    const result = observationSchema.safeParse(api.resolve(m, ref));
    const s = m.sources.find((s) => s.id === ref.sourceId);

    if (
      !result.success ||
      !s ||
      s.expiresAt <= api.now() ||
      digest(result.data.ref) !== digest(referenceSchema.parse(ref)) ||
      result.data.checkedAt > api.now() ||
      api.now() - result.data.checkedAt > s.freshnessMinutes * 60000
    ) {
      omitted.push(ref.sourceId);
      continue;
    }

    observations.push(result.data);
  }

  return previewDiscovery(m, { observations, omitted, reads }, api.now());
}
