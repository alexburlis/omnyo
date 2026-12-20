import { cacheBaseline, measureCache } from "./prompt-cache.ts";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  assertNever,
  cohortSchema,
  emptyCounters,
  type Cohort,
  type CommitPart,
  type Counters,
  type FoldLedger,
} from "../contract.ts";

export type EventRow = Awaited<ReturnType<PluginApi["sdk"]["threads"]["events"]["list"]>>[number];

export type Thread = Awaited<ReturnType<PluginApi["sdk"]["threads"]["get"]>>;

const executionSchema = z.object({
  model: z.string(),
  effort: z.string(),
  mode: z.string(),
  steer: z.boolean(),
  turnId: z.string().nullable(),
});

const usageSchema = z.object({
  input: z.number(),
  output: z.number(),
  total: z.number(),
  cached: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  reasoning: z.number(),
});

const turnSchema = z.object({
  id: z.string(),
  session: z.string(),
  at: z.number(),
  output: z.number(),
  usage: z.boolean(),
  uncertain: z.boolean(),
  attributed: z.boolean(),
  cohort: cohortSchema,
  open: z.record(z.string(), z.number()),
  intervals: z.array(z.tuple([z.number(), z.number()])),
});

export const stateSchema = z.object({
  cache: cacheBaseline.optional(),
  version: z.literal(2),
  cohort: cohortSchema,
  turn: turnSchema.nullable(),
  requests: z.record(z.string(), executionSchema),
  native: z.record(z.string(), usageSchema),
  context: z
    .object({
      used: z.number().nullable(),
      capacity: z.number().nullable(),
      estimated: z.boolean(),
      at: z.number(),
    })
    .nullable(),
});

export type PersistedStateV2 = z.infer<typeof stateSchema>;

type Usage = z.infer<typeof usageSchema>;

export type RequestState =
  | {
      kind: "pending";
      model: string;
      effort: string;
      mode: string;
      steer: boolean;
    }
  | {
      kind: "bound";
      model: string;
      effort: string;
      mode: string;
      steer: boolean;
      turnId: string;
    };

export type ActiveTurn =
  | {
      kind: "measuring";
      id: string;
      session: string;
      at: number;
      output: number;
      cohort: Cohort;
      open: Record<string, number>;
      intervals: [number, number][];
    }
  | {
      kind: "tainted";
      id: string;
      session: string;
      at: number;
      output: number;
      cohort: Cohort;
    };

export interface State {
  cache?: z.infer<typeof cacheBaseline>;
  version: 2;
  cohort: Cohort;
  turn: ActiveTurn | null;
  requests: Record<string, RequestState>;
  native: Record<string, Usage>;
  context: PersistedStateV2["context"];
}

function encodeTurnV2(turn: ActiveTurn): z.infer<typeof turnSchema> {
  switch (turn.kind) {
    case "measuring":
      return {
        id: turn.id,
        session: turn.session,
        at: turn.at,
        output: turn.output,
        usage: turn.output > 0,
        uncertain: false,
        attributed: true,
        cohort: turn.cohort,
        open: turn.open,
        intervals: turn.intervals,
      };

    case "tainted":
      return {
        id: turn.id,
        session: turn.session,
        at: turn.at,
        output: turn.output,
        usage: turn.output > 0,
        uncertain: true,
        attributed: true,
        cohort: turn.cohort,
        open: {},
        intervals: [],
      };

    default:
      return assertNever(turn);
  }
}

function decodeTurnV2(raw: z.infer<typeof turnSchema>): ActiveTurn {
  if (raw.uncertain || !raw.attributed) {
    return {
      kind: "tainted",
      id: raw.id,
      session: raw.session,
      at: raw.at,
      output: raw.output,
      cohort: raw.cohort,
    };
  }

  return {
    kind: "measuring",
    id: raw.id,
    session: raw.session,
    at: raw.at,
    output: raw.output,
    cohort: raw.cohort,
    open: raw.open,
    intervals: raw.intervals,
  };
}

export function encodeStateV2(state: State): PersistedStateV2 {
  const requests: Record<string, z.infer<typeof executionSchema>> = {};

  for (const [id, request] of Object.entries(state.requests)) {
    switch (request.kind) {
      case "pending":
        requests[id] = {
          model: request.model,
          effort: request.effort,
          mode: request.mode,
          steer: request.steer,
          turnId: null,
        };
        break;

      case "bound":
        requests[id] = {
          model: request.model,
          effort: request.effort,
          mode: request.mode,
          steer: request.steer,
          turnId: request.turnId,
        };
        break;

      default:
        assertNever(request);
    }
  }

  return {
    version: 2,
    cohort: state.cohort,
    turn: state.turn ? encodeTurnV2(state.turn) : null,
    requests,
    cache: state.cache,
    native: state.native,
    context: state.context,
  };
}

export function decodeStateV2(raw: PersistedStateV2): State {
  const requests: Record<string, RequestState> = {};

  for (const [id, request] of Object.entries(raw.requests)) {
    requests[id] =
      request.turnId === null
        ? {
            kind: "pending",
            model: request.model,
            effort: request.effort,
            mode: request.mode,
            steer: request.steer,
          }
        : {
            kind: "bound",
            model: request.model,
            effort: request.effort,
            mode: request.mode,
            steer: request.steer,
            turnId: request.turnId,
          };
  }

  return {
    version: 2,
    cohort: raw.cohort,
    turn: raw.turn ? decodeTurnV2(raw.turn) : null,
    requests,
    cache: raw.cache,
    native: raw.native,
    context: raw.context,
  };
}

export function parseStateV2(serialized: string): State {
  return decodeStateV2(stateSchema.parse(JSON.parse(serialized)));
}

export function initialState(cohort: Cohort): State {
  return {
    version: 2,
    cohort,
    turn: null,
    requests: {},
    native: {},
    context: null,
  };
}

function usage(input: {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  reasoningOutputTokens: number;
  cacheReadInputTokens?: number;
  cacheWriteInputTokens?: number;
}): Usage {
  return {
    input: input.inputTokens,
    output: input.outputTokens,
    total: input.totalTokens,
    cached: input.cachedInputTokens,
    reasoning: input.reasoningOutputTokens,
    cacheRead: input.cacheReadInputTokens ?? 0,
    cacheWrite: input.cacheWriteInputTokens ?? 0,
  };
}

function taintTurn(turn: ActiveTurn): ActiveTurn {
  if (turn.kind === "tainted") return turn;

  return {
    kind: "tainted",
    id: turn.id,
    session: turn.session,
    at: turn.at,
    output: turn.output,
    cohort: turn.cohort,
  };
}

function startAttributedTurn(
  state: State,
  id: string,
  session: string,
  at: number,
  request: Extract<RequestState, { kind: "bound" }>,
  ledger: FoldLedger,
): void {
  const scope = ledger.scope(id);

  if (scope) ledger.saveScope(id, { ...scope, key: "main" });

  const cohort: Cohort = {
    ...state.cohort,
    model: request.model,
    effort: request.effort,
    mode: request.mode,
    agentRole: state.cohort.chatRole,
  };

  state.cohort = cohort;
  state.turn = {
    kind: "measuring",
    id,
    session,
    at,
    output: 0,
    cohort,
    open: {},
    intervals: [],
  };
}

function clearBoundRequests(state: State, turnId: string): void {
  for (const [id, request] of Object.entries(state.requests))
    if (request.kind === "bound" && request.turnId === turnId) delete state.requests[id];
}

function blocked(intervals: [number, number][], from: number, to: number): number {
  let end = from;
  let result = 0;

  for (const [left, right] of intervals.slice().sort((a, b) => a[0] - b[0])) {
    result += Math.max(0, Math.min(to, right) - Math.max(from, left, end));
    end = Math.max(end, right);
  }

  return result;
}

function part(parts: Map<string, CommitPart>, cohort: Cohort): CommitPart {
  const key = JSON.stringify(cohort);
  let value = parts.get(key);

  if (!value) {
    value = { cohort: { ...cohort }, observations: [], samples: [] };
    parts.set(key, value);
  }

  return value;
}

function add(parts: Map<string, CommitPart>, cohort: Cohort, at: number, counters: Counters): void {
  part(parts, cohort).observations.push({ at, counters });
}

const blockedTypes = new Set([
  "toolCall",
  "commandExecution",
  "fileChange",
  "webSearch",
  "webFetch",
  "imageView",
  "imageGeneration",
  "delegation",
]);

export function fold(
  state: State,
  row: EventRow,
  parts: Map<string, CommitPart>,
  ledger: FoldLedger,
): void {
  const turnId = row.scope.kind === "turn" ? row.scope.turnId : null;

  switch (row.type) {
    case "client/turn/requested": {
      const request = row.data;

      if (
        request.target.kind === "steer" &&
        state.turn &&
        request.execution.model !== state.turn.cohort.model
      )
        state.turn = taintTurn(state.turn);
      state.requests[request.requestId] = {
        kind: "pending",
        model: request.execution.model,
        effort: request.execution.reasoningLevel,
        mode: request.execution.serviceTier,
        steer: request.target.kind === "steer",
      };
      const keys = Object.keys(state.requests);

      if (keys.length > 32) delete state.requests[keys[0]];
      break;
    }

    case "turn/input/accepted": {
      const request = state.requests[row.data.clientRequestId];

      if (request && turnId !== null) {
        const bound: RequestState = {
          kind: "bound",
          model: request.model,
          effort: request.effort,
          mode: request.mode,
          steer: request.steer,
          turnId,
        };

        state.requests[row.data.clientRequestId] = bound;
        const scope = ledger.scope(turnId);

        if (scope && !scope.nested && !bound.steer && state.turn?.id !== turnId) {
          startAttributedTurn(state, turnId, scope.session, scope.at, bound, ledger);
          clearBoundRequests(state, turnId);
        } else if (state.turn?.id === turnId) {
          delete state.requests[row.data.clientRequestId];
        }
      }

      break;
    }

    case "turn/started": {
      if (!turnId) break;
      ledger.saveScope(turnId, {
        key: row.data.parentToolCallId ? `agent:${row.data.parentToolCallId}` : `unknown:${turnId}`,
        nested: Boolean(row.data.parentToolCallId),
        at: row.createdAt,
        session: row.data.providerThreadId,
      });

      if (row.data.parentToolCallId || state.turn?.id === turnId) break;

      const entry = Object.values(state.requests).find(
        (request): request is Extract<RequestState, { kind: "bound" }> =>
          request.kind === "bound" && request.turnId === turnId && !request.steer,
      );

      if (!entry) break;
      startAttributedTurn(state, turnId, row.data.providerThreadId, row.createdAt, entry, ledger);
      clearBoundRequests(state, turnId);
      break;
    }

    case "thread/compacted":
      if (state.cache) state.cache.compacted = true;
      break;

    case "thread/context/cleared":
      delete state.cache;
      break;

    case "thread/tokenUsage/updated": {
      const total = usage(row.data.tokenUsage.total);
      const last = usage(row.data.tokenUsage.last);
      const scope = turnId === null ? null : ledger.scope(turnId);

      const stream = JSON.stringify([
        row.data.providerThreadId,
        state.cohort.provider === "codex"
          ? (scope?.key ?? (turnId === null ? "main" : `unknown:${turnId}`))
          : "main",
      ]);

      const keys: (keyof Usage)[] = [
        "input",
        "output",
        "total",
        "cached",
        "cacheRead",
        "cacheWrite",
        "reasoning",
      ];

      if (
        keys.some(
          (key) =>
            !Number.isSafeInteger(total[key]) ||
            total[key] < 0 ||
            !Number.isSafeInteger(last[key]) ||
            last[key] < 0,
        )
      )
        throw new Error("Invalid provider token counter");
      const baseline = ledger.stream(stream);
      const coreKeys: (keyof Usage)[] = ["input", "output", "total"];

      const reset = baseline === null || coreKeys.some((key) => total[key] < baseline[key]);

      const delta = { ...last };

      if (!reset && baseline)
        for (const key of keys) delta[key] = Math.max(0, total[key] - baseline[key]);
      const unknown = reset && keys.some((key) => total[key] !== last[key]);

      const counters = {
        ...emptyCounters(),
        ...delta,
        usageEvents: 1,
        unknownBaselines: unknown ? 1 : 0,
      };

      const next = { ...total };

      if (!reset && baseline)
        for (const key of keys) next[key] = Math.max(total[key], baseline[key]);
      ledger.saveStream(stream, next);
      const ownsTurn = state.turn !== null && (turnId === null || turnId === state.turn.id);

      const attributed = ownsTurn
        ? (state.turn?.cohort ?? state.cohort)
        : { ...state.cohort, model: "", effort: "", mode: "" };

      const cohort: Cohort = {
        ...attributed,
        agentRole: scope?.nested
          ? "subagent"
          : turnId !== null && scope?.key === "main"
            ? state.cohort.chatRole
            : "unknown",
      };

      if (keys.some((key) => delta[key] > 0) || unknown) {
        const cache =
          scope?.key === "main" && (delta.input > 0 || delta.cached > 0)
            ? measureCache(state, cohort, delta, {
                at: row.createdAt,
                stream,
                comparable:
                  !unknown &&
                  (!reset || baseline === null) &&
                  delta.input === last.input &&
                  delta.cached === last.cached,
                readReported:
                  row.data.tokenUsage.last.cacheReadInputTokens !== undefined &&
                  row.data.tokenUsage.total.cacheReadInputTokens !== undefined,
                ttlMs: row.data.tokenUsage.promptCacheTtlMs,
              })
            : undefined;

        part(parts, cohort).observations.push({ at: row.createdAt, counters, cache });
      }

      if (state.turn && ownsTurn) {
        state.turn.output += delta.output;

        // INVARIANT: Concurrent generation invalidates speed estimates but preserves token counts.
        const overlapsTool =
          state.turn.kind === "measuring" &&
          delta.output > 0 &&
          Object.keys(state.turn.open).some((key) => key.startsWith("tool:"));

        if (unknown || overlapsTool || (!reset && delta.output > 0 && delta.output !== last.output))
          state.turn = taintTurn(state.turn);
      }

      break;
    }

    case "provider/modelFallback": {
      if (state.turn) {
        const tainted = taintTurn(state.turn);
        tainted.cohort.model = "";
        state.turn = tainted;
      }

      state.cohort.model = "";
      break;
    }

    case "item/started":
    case "item/completed": {
      const item = row.data.item;
      const turn = state.turn;

      if (
        !turn ||
        (turnId !== null && turnId !== turn.id) ||
        ("parentToolCallId" in item && item.parentToolCallId)
      )
        break;

      if (!blockedTypes.has(item.type)) {
        if (
          turn.kind === "measuring" &&
          (item.type === "agentMessage" || item.type === "reasoning") &&
          Object.keys(turn.open).some((id) => id.startsWith("tool:"))
        )
          state.turn = taintTurn(turn);
        break;
      }

      const key = `tool:${item.id}`;

      if (row.type === "item/started") {
        if (turn.kind === "measuring") {
          if (Object.keys(turn.open).length < 512 || turn.open[key] !== undefined)
            turn.open[key] ??= row.createdAt;
          else state.turn = taintTurn(turn);
        }
      } else {
        if (turn.kind === "measuring") {
          const duration = "durationMs" in item ? item.durationMs : undefined;

          const start =
            turn.open[key] ??
            (duration !== undefined && duration >= 0 ? row.createdAt - duration : null);

          delete turn.open[key];

          if (start === null || start > row.createdAt) state.turn = taintTurn(turn);
          else if (turn.intervals.length < 512) turn.intervals.push([start, row.createdAt]);
          else state.turn = taintTurn(turn);
        }

        const counters = emptyCounters();
        counters.toolCalls = 1;
        add(parts, turn.cohort, row.createdAt, counters);
      }

      break;
    }

    case "system/interaction/lifecycle": {
      const turn = state.turn;

      if (!turn || row.data.interaction.status === "resolving" || turn.kind !== "measuring") break;
      const key = `wait:${row.data.interaction.id}`;

      if (row.data.interaction.status === "pending") {
        if (Object.keys(turn.open).length < 512 || turn.open[key] !== undefined)
          turn.open[key] ??= row.createdAt;
        else state.turn = taintTurn(turn);
      } else {
        const start = turn.open[key];
        delete turn.open[key];

        if (start === undefined || start > row.createdAt) state.turn = taintTurn(turn);
        else if (turn.intervals.length < 512) turn.intervals.push([start, row.createdAt]);
        else state.turn = taintTurn(turn);
      }

      break;
    }

    case "item/backgroundTask/completed": {
      const supplied = row.data.item.usage;

      if (!supplied || !["local_agent", "local_subagent"].includes(row.data.item.taskType)) break;
      const previous = state.native[row.data.item.id];

      const current = {
        input: 0,
        output: 0,
        total: supplied.totalTokens,
        cached: supplied.toolUses,
        reasoning: supplied.durationMs,
        cacheRead: 0,
        cacheWrite: 0,
      };

      const counters = emptyCounters();
      counters.nativeTokens = Math.max(0, current.total - (previous?.total ?? 0));
      counters.nativeToolUses = Math.max(0, current.cached - (previous?.cached ?? 0));
      counters.nativeMs = Math.max(0, current.reasoning - (previous?.reasoning ?? 0));
      state.native[row.data.item.id] = current;
      const keys = Object.keys(state.native);

      if (keys.length > 64) delete state.native[keys[0]];
      add(
        parts,
        { ...state.cohort, model: "", effort: "", mode: "", agentRole: "subagent" },
        row.createdAt,
        counters,
      );
      break;
    }

    case "thread/contextWindowUsage/updated": {
      const context = row.data.contextWindowUsage;
      state.context = {
        used: context.usedTokens,
        capacity: context.modelContextWindow,
        estimated: context.estimated,
        at: row.createdAt,
      };
      break;
    }

    case "turn/completed": {
      const turn = state.turn;

      if (!turn || turnId !== turn.id) break;
      const counters = emptyCounters();
      counters.turns = 1;

      if (row.data.status !== "completed") counters.failedTurns = 1;

      switch (turn.kind) {
        case "tainted":
          break;

        case "measuring": {
          if (
            row.data.status === "completed" &&
            turn.output > 0 &&
            Object.keys(turn.open).length === 0
          ) {
            const elapsed =
              row.createdAt - turn.at - blocked(turn.intervals, turn.at, row.createdAt);

            if (elapsed > 0) {
              counters.measuredTurns = 1;
              counters.modelMs = elapsed;
              counters.speedOutput = turn.output;
              part(parts, turn.cohort).samples.push({
                id: `${row.threadId}:${turn.session}:${turn.id}`,
                at: row.createdAt,
                output: turn.output,
                modelMs: elapsed,
              });
            }
          }

          break;
        }

        default:
          assertNever(turn);
      }

      add(parts, turn.cohort, row.createdAt, counters);
      state.turn = null;
      break;
    }
  }
}
