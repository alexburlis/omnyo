import { z } from "zod";
import type { CacheMetrics, Cohort, CounterUsage } from "../contract.ts";

export const cacheBaseline = z.object({
  stream: z.string(),
  at: z.number(),
  input: z.number(),
  read: z.number(),
  model: z.string(),
  compacted: z.boolean(),
  ttlMs: z.number().nullable(),
});

type Baseline = z.infer<typeof cacheBaseline>;

export function measureCache(
  state: { cache?: Baseline },
  cohort: Cohort,
  delta: CounterUsage,
  sample: {
    at: number;
    stream: string;
    comparable: boolean;
    readReported: boolean;
    ttlMs?: number;
  },
): CacheMetrics | undefined {
  const prior = state.cache;
  const codex = cohort.provider === "codex";
  const input = codex ? delta.input : delta.input + delta.cached;
  const read = codex ? delta.cached : delta.cacheRead;

  // Claude's cached counter includes creation. Missing read attribution isn't a zero-hit observation.
  if (
    !input ||
    read > input ||
    (!codex &&
      (cohort.provider !== "claude-code" ||
        !sample.readReported ||
        delta.cacheRead + delta.cacheWrite !== delta.cached))
  ) {
    delete state.cache;

    return undefined;
  }

  const current = {
    stream: sample.stream,
    at: sample.at,
    input,
    read,
    model: cohort.model,
    compacted: false,
    ttlMs: sample.ttlMs ?? null,
  };

  if (sample.comparable) state.cache = current;
  else delete state.cache;

  const comparable =
    prior &&
    sample.comparable &&
    prior.stream === sample.stream &&
    sample.at >= prior.at &&
    prior.input >= 4096 &&
    input >= 4096;

  const drop =
    comparable &&
    prior.read / prior.input >= 0.8 &&
    prior.read / prior.input - read / input >= 0.4 - Number.EPSILON;

  return {
    input,
    read,
    samples: 1,
    comparisons: comparable ? 1 : 0,
    drops: drop ? 1 : 0,
    compacted: drop && prior.compacted ? 1 : 0,
    modelChanged: drop && prior.model && cohort.model && prior.model !== cohort.model ? 1 : 0,
    pastTtl: drop && prior.ttlMs !== null && sample.at - prior.at >= prior.ttlMs ? 1 : 0,
  };
}
