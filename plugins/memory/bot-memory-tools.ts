import {
  defineRpcContract,
  type ExperimentalPluginRpcHandlerContext as Caller,
  type PluginApi,
  type PluginAgentToolContext,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { DirectPorts } from "./bot-memory-rpc.js";
import {
  resolveMemoryOwner,
  type MemoryOwnerPorts,
} from "./bot-memory-owner.js";
import {
  headSchema,
  targetSchema,
  type MemoryTarget,
} from "./bot-memory-contract.js";
import {
  policy,
  saveSettings,
  settings,
  type LearningPolicy,
} from "./bot-memory-turn.js";
import { hash, Knowledge, requireMemory, stale } from "./bot-memory-data.js";
import {
  markWrong,
  memoryContext,
  type Allowance,
  type Window,
  type Lookup,
} from "./bot-memory-context.js";
import { proposeObservations, proposals } from "./bot-memory-learning.js";
import type { Task } from "./bot-memory-selection.js";
import type { Library, Turn } from "./bot-memory-turn.js";

type Call = PluginAgentToolContext & {
  protectionScope?: Readonly<
    Pick<
      Turn["access"]["scope"],
      "workspaceId" | "assignmentId" | "generation" | "audience" | "botId"
    > & { purpose: string }
  > | null;
};

export interface MemoryToolPorts {
  protectedThread(threadId: string): boolean;
  ready(): boolean;
  resolve(
    call: Call,
  ): { turn: Turn; task: Task; window: Window; limits: Allowance } | null;
  track(
    call: Call,
    delivery: { batch: string; current(): boolean; provided(): void },
  ): void;
}

export function registerTurnTools(
  api: PluginApi,
  library: Library,
  ports: MemoryToolPorts,
) {
  function resolve(call: Call) {
    const s = call.protectionScope;
    requireMemory(
      s &&
        ports.ready() &&
        !call.signal.aborted &&
        ports.protectedThread(call.threadId),
    );
    const bound = ports.resolve(call);
    requireMemory(bound);
    const { turn, task, limits } = bound;
    const a = turn.access.scope;
    requireMemory(
      call.threadId === turn.threadId &&
        call.projectId === a.projectId &&
        s.botId === a.botId &&
        s.workspaceId === a.workspaceId &&
        s.assignmentId === a.assignmentId &&
        s.generation === a.generation &&
        s.purpose === turn.purpose &&
        s.audience === a.audience,
    );
    const service = memoryContext(library, turn, task, limits);
    requireMemory(service.current(), stale);

    return { service, ...bound };
  }

  function binding(turn: Turn) {
    const {
      access,
      contextId,
      requestId,
      turnId,
      threadId,
      inputDigest,
      purpose,
      origin,
    } = turn;

    return hash([
      access.scope,
      access.actor,
      access.revision,
      contextId,
      requestId,
      turnId,
      threadId,
      inputDigest,
      purpose,
      origin,
    ]);
  }

  function lookup(call: Call, input: Lookup) {
    const { service, window, turn } = resolve(call);
    const expected = binding(turn);
    const { text, batch } = service.prepare(input, window);

    if (!batch)
      return service.receipt().incomplete
        ? "Detail exceeds the remaining allowance."
        : "No memory provided.";

    function delivery() {
      if (
        !ports.ready() ||
        call.signal.aborted ||
        !ports.protectedThread(call.threadId)
      )
        return null;
      const live = ports.resolve(call);

      if (
        !live ||
        binding(live.turn) !== expected ||
        !live.turn.access.current()
      )
        return null;
      const checked = memoryContext(library, live.turn, live.task, live.limits);

      return checked.current(batch) ? checked : null;
    }

    const current = () => delivery() !== null;

    requireMemory(current(), stale);
    ports.track(call, {
      batch,
      current,
      provided() {
        const checked = delivery();
        requireMemory(checked, stale);
        checked.provided(batch);
      },
    });

    return text;
  }

  api.agents.registerTool({
    name: "bot_memory_search",
    description:
      "Look up facts for this task within the remaining turn allowance.",
    parameters: z.strictObject({ search: z.string().trim().min(1).max(400) }),
    execute({ search }, ctx) {
      return lookup(ctx, { kind: "search", query: search });
    },
  });
  api.agents.registerTool({
    name: "bot_memory_detail",
    description: "Read one provided fact or its supporting source by ID.",
    parameters: z.strictObject({ id: z.string().trim().min(1).max(256) }),
    execute({ id }, ctx) {
      return lookup(ctx, { kind: "detail", id });
    },
  });
  api.agents.registerTool({
    name: "bot_memory_propose",
    description:
      "Nominate up to three observation IDs from this task for verification. This does not save a fact.",
    parameters: proposals,
    execute(input, ctx) {
      return JSON.stringify(
        proposeObservations(library, resolve(ctx).turn, input),
      );
    },
  });
  api.agents.configure(({ thread }) =>
    ports.protectedThread(thread.id)
      ? {
          tools: ports.ready()
            ? ["bot_memory_search", "bot_memory_detail", "bot_memory_propose"]
            : [],
          skills: [],
        }
      : { tools: [], skills: ["memory"] },
  );
}

const text = z.string();

const count = z.int().nonnegative();

const target = z.strictObject({ target: targetSchema });

const request = target.extend({ turnId: text.min(1).max(256) });

const controls = z.strictObject({
  canChange: z.boolean(),
  revision: count,
  effective: policy,
  allowed: policy,
});

const receipt = z.strictObject({
  requestId: text,
  project: text,
  invalid: z.boolean(),
  uncertain: z.boolean(),
  elapsed: z.number().nonnegative(),
  incomplete: count,
  omitted: text.nullable(),
  mode: z.enum(["none", "action", "review", "recall"]).nullable(),
  learned: z.array(headSchema.extend({ changeId: text, summary: text })),
  items: z.array(
    headSchema.extend({
      kind: z.enum(["summary", "detail"]),
      reason: text,
      summary: text,
      source: text,
      revision: text,
      feedback: z.enum(["wrong", "used"]).nullable(),
    }),
  ),
  usage: z.strictObject({
    summaries: count,
    characters: count,
    bytes: count,
    detail: count,
  }),
});

export const turnContract = defineRpcContract({
  botLearningSettings: { input: target, output: controls },
  botLearningChange: {
    input: target.extend({ expected: count, values: policy }),
    output: controls,
  },
  botContextReceipt: { input: request, output: receipt },
  botContextWrong: {
    input: request.extend({ head: headSchema }),
    output: receipt,
  },
});

export interface ReceiptPorts extends MemoryOwnerPorts<{
  access: Turn["access"];
  allowed: LearningPolicy;
}> {
  history(
    owner: Turn["access"],
    turnId: string,
  ): { turn: Turn; task: Task } | null;
  invalidateTurn(turn: Turn): void;
}

export function turnHandlers(library: Library, ports: ReceiptPorts) {
  function owner(call: Caller, t: MemoryTarget) {
    const { access, allowed } = resolveMemoryOwner(call, t, ports);

    return { k: new Knowledge(library.db, access), allowed };
  }

  function review(c: Caller, input: z.infer<typeof request>) {
    const { k } = owner(c, input.target);
    const run = ports.history(k.access, input.turnId);
    requireMemory(
      run &&
        run.turn.turnId === input.turnId &&
        run.turn.access.actor === k.actor &&
        new Knowledge(library.db, run.turn.access).scope === k.scope,
    );
    const reader = run.turn.access;

    const turn = {
      ...run.turn,
      access: {
        ...reader,
        current: () => k.access.current() && reader.current(),
        authorized: (e: Parameters<typeof reader.authorized>[0]) =>
          k.access.authorized(e) && reader.authorized(e),
      },
    };

    return {
      owner: k.access,
      turn,
      service: memoryContext(library, turn, run.task),
    };
  }

  return {
    botLearningSettings(input: z.infer<typeof target>, c: Caller) {
      const { k, allowed } = owner(c, input.target);

      return {
        ...settings(k, allowed),
        allowed,
        canChange: k.access.authority === "admin",
      };
    },
    botLearningChange(
      input: z.infer<typeof turnContract.botLearningChange.input>,
      c: Caller,
    ) {
      const { k, allowed } = owner(c, input.target);

      const saved = saveSettings(
        k.db,
        k.access,
        allowed,
        input.expected,
        input.values,
      );

      k.access.invalidate(k.access.scope, []);

      return {
        ...saved,
        canChange: k.access.authority === "admin",
        allowed,
      };
    },
    botContextReceipt(input: z.infer<typeof request>, c: Caller) {
      return review(c, input).service.receipt();
    },
    botContextWrong(
      input: z.infer<typeof turnContract.botContextWrong.input>,
      c: Caller,
    ) {
      const r = review(c, input);

      if (markWrong(library, r.turn, input.head, r.owner))
        ports.invalidateTurn(r.turn);

      return r.service.receipt();
    },
  };
}

export function registerTurnMemory(
  api: PluginApi,
  library: Library,
  ports: (MemoryToolPorts & ReceiptPorts) | DirectPorts,
) {
  api.rpc.register(turnContract, turnHandlers(library, ports), {
    experimental_discoverable: false,
  });

  if ("activate" in ports) {
    ports.activate(library);

    api.agents.configure(({ thread }) => ({
      tools: [],
      skills: ports.protectedThread(thread.id) ? [] : ["memory"],
    }));
  } else registerTurnTools(api, library, ports);
}
