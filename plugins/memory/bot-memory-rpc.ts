import type {
  ExperimentalPluginRpcHandlerContext as Caller,
  ExperimentalPluginRpcHandlersWithContext,
  PluginAgentToolContext,
  PluginApi,
} from "@omnyo/plugin-sdk";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  botMemoryContract,
  factSchema,
  type MemoryDraft,
  type MemorySelection,
  type Fact,
  type Head,
  type Learning,
  type Intent,
  type MemoryTarget,
} from "./bot-memory-contract.js";
import {
  factId,
  hash,
  matches,
  requireMemory,
  type MemoryAccess,
} from "./bot-memory-data.js";
import {
  type MemoryAssignmentPorts,
  memoryDestinations,
  resolveMemoryOwner,
} from "./bot-memory-owner.js";
import type { SourceOwner } from "./bot-memory-source.js";
import type { BotMemoryStore } from "./bot-memory.js";

export type ProtectedCall = PluginAgentToolContext & {
  readonly protectionScope?: Readonly<{
    workspaceId: string;
    assignmentId: string;
    generation: number;
    purpose: string;
    audience: string;
    botId: string;
  }> | null;
};

export interface MemoryPorts extends MemoryAssignmentPorts {
  sources?: SourceOwner;
  selection?(
    access: MemoryAccess,
    pick: MemorySelection,
  ): { literal: string; observedAt: number } | null;
  reader(call: ProtectedCall): MemoryAccess | null;
  protectedThread(threadId: string): boolean;

  verifyIntent(caller: Caller, access: MemoryAccess, intent: Intent): boolean;
}

function ownerAccess(
  c: Caller,
  target: MemoryTarget,
  ports: MemoryPorts,
  intent?: Intent,
) {
  const { access } = resolveMemoryOwner(c, target, ports);

  if (intent?.kind === "learn")
    requireMemory(
      ports.verifyIntent(c, access, intent) && access.current(),
      "Review the original fact and its destination.",
    );

  return access;
}

const editable = factSchema.omit({ evidence: true }).strip();

export function editDigest(
  access: MemoryAccess,
  fact: Omit<Fact, "evidence">,
  expected: Head | null,
  reason: string,
) {
  return hash([
    access.scope,
    access.actor,
    editable.parse(fact),
    expected,
    reason,
  ]);
}

export function createMemoryHandlers(
  store: BotMemoryStore | null,
  ports: MemoryPorts | null,
): ExperimentalPluginRpcHandlersWithContext<typeof botMemoryContract> {
  function access(c: Caller, target: MemoryTarget, intent?: Intent) {
    requireMemory(ports && store);

    return ownerAccess(c, target, ports, intent);
  }

  function ready() {
    requireMemory(store);

    return store;
  }

  function selected(
    c: Caller,
    target: MemoryTarget,
    selection: MemorySelection,
  ) {
    const a = access(c, target);
    const source = ports?.selection?.(a, selection);
    requireMemory(source && a.current(), "Select the current message again.");

    return source;
  }

  return {
    botMemorySelection({ target, selection }, c) {
      return { literal: selected(c, target, selection).literal };
    },
    botMemoryRemember({ target, selection, draft, operationKey }, c) {
      requireMemory(ports);
      const { literal, observedAt } = selected(c, target, selection);
      const { start, end } = selection;

      return rememberSelection(
        ready(),
        c,
        {
          ...ports,
          verifyIntent(_caller, a, intent) {
            if (intent.kind !== "learn") return false;
            const e = intent.outputs[0]?.fact.evidence[0];

            return (
              !!e &&
              e.issuer === "chat" &&
              e.proof === "selection" &&
              a.authorized(e) &&
              a.current()
            );
          },
        },
        target,
        operationKey,
        draft,
        {
          ...selection,
          start: 0,
          end: literal.length,
          text: literal,
          authorization: start + ":" + end,
          observedAt,
        },
      );
    },
    botMemoryDiscardDraft({ target, id }, c) {
      ready().discardDraft(access(c, target), id);

      return null;
    },
    botMemoryDraft({ target, draft, replace }, c) {
      const a = access(c, target);
      const old = draft.expected ? ready().get(a, draft.expected.id) : null;
      requireMemory(!draft.expected || (old && matches(old, draft.expected)));
      const { expected, reason, ...fields } = draft;

      const content = editable.parse({
        ...old?.fact,
        ...fields,
        observedAt: Date.now(),
      });

      const digest = editDigest(a, content, expected, reason);

      const fact = factSchema.parse({
        ...content,
        evidence: [
          {
            issuer: "owner",
            object: factId(content),
            revision: digest,
            authorization: a.actor,
            proof: "explicit-edit",
            digest,
          },
        ],
      });

      const learning: Learning = {
        kind: "learn",
        operation: "save",
        inputs: [],
        outputs: [{ expected, fact }],
        reason,
      };

      if (replace !== undefined) ready().retainDraft(a, learning, replace);

      return learning;
    },
    botMemoryAllowance({ target, expected, bytes }, c) {
      const a = access(c, target);
      requireMemory(a.installationLimit && a.authority === "admin");

      return ready().setAllowance(a, bytes, a.installationLimit, expected);
    },
    botMemoryTargets(_, c) {
      requireMemory(ports && store);

      return memoryDestinations(c, ports);
    },
    botMemoryList({ target, query }, c) {
      return ready().list(access(c, target), query);
    },
    botMemoryGet({ target, factId }, c) {
      return ready().get(access(c, target), factId);
    },
    botMemoryHistory({ target, query, factId }, c) {
      return ready().history(access(c, target), query, factId);
    },
    botMemoryPreview({ target, intent }, c) {
      return ready().preview(access(c, target, intent), intent);
    },
    botMemoryConfirm({ target, intent, operationKey, digest, resolve }, c) {
      return ready().confirm(
        access(c, target, intent),
        operationKey,
        intent,
        digest,
        resolve,
      );
    },
    botMemoryReceipt({ target, operationKey }, c) {
      return ready().receipt(access(c, target), operationKey);
    },
  };
}

export function registerLookup(
  api: PluginApi,
  store: BotMemoryStore,
  ports: MemoryPorts,
) {
  function read(ctx: ProtectedCall) {
    const s = ctx.protectionScope;

    const live = () =>
      ports.ready() &&
      !ctx.signal.aborted &&
      ports.protectedThread(ctx.threadId);

    requireMemory(s && live());
    const a = ports.reader(ctx);
    requireMemory(
      a &&
        a.authority === "reader" &&
        a.scope.botId === s.botId &&
        a.scope.workspaceId === s.workspaceId &&
        a.scope.projectId === ctx.projectId &&
        a.scope.audience === s.audience &&
        a.scope.assignmentId === s.assignmentId &&
        a.scope.generation === s.generation,
    );

    return { ...a, current: () => a.current() && live() };
  }

  api.agents.registerTool({
    name: "bot_memory_search",
    description: "Search eligible knowledge for this private assignment.",
    parameters: z.strictObject({ search: z.string().trim().min(1).max(400) }),
    execute({ search }, ctx) {
      return JSON.stringify(store.lookup(read(ctx), { search }));
    },
  });
  api.agents.registerTool({
    name: "bot_memory_detail",
    description: "Inspect a current fact from this assignment by ID.",
    parameters: z.strictObject({ id: z.string().min(1).max(256) }),
    execute({ id }, ctx) {
      return JSON.stringify(store.lookup(read(ctx), {}, id)[0] ?? null);
    },
  });
  api.agents.configure(({ thread }) =>
    ports.protectedThread(thread.id)
      ? {
          tools: ports.ready()
            ? ["bot_memory_search", "bot_memory_detail"]
            : [],
          skills: [],
        }
      : { tools: [], skills: ["memory"] },
  );
}

export function rememberSelection(
  store: BotMemoryStore,
  caller: Caller,
  ports: MemoryPorts,
  target: MemoryTarget,
  key: string,
  draft: MemoryDraft,
  source: {
    text: string;
    revision: string;
    observedAt: number;
    threadId: string;
    messageId: string;
    start: number;
    end: number;
    digest: string;
    authorization: string;
  },
) {
  const {
    text,
    start,
    end,
    digest,
    threadId,
    messageId,
    revision,
    authorization,
  } = source;

  const literal = text.slice(start, end);
  requireMemory(
    Number.isSafeInteger(start) &&
      Number.isSafeInteger(end) &&
      start >= 0 &&
      start < end &&
      end <= text.length &&
      createHash("sha256").update(literal).digest("hex") === digest &&
      literal === draft.value &&
      literal.trim() === literal &&
      !/[\uD800-\uDFFF]/u.test(literal) &&
      !draft.expected &&
      draft.summary === literal &&
      !draft.conditions &&
      !draft.exception,
  );
  const { expected, reason, ...fields } = draft;

  const fact = factSchema.parse({
    ...fields,
    observedAt: source.observedAt,
    evidence: [
      {
        issuer: "chat",
        object: threadId + "#msg=" + messageId,
        revision,
        authorization,
        proof: "selection",
        digest,
      },
    ],
  });

  const intent: Learning = {
    kind: "learn",
    operation: "save",
    inputs: [],
    outputs: [{ expected, fact }],
    reason,
  };

  return store.remember(
    ownerAccess(caller, target, ports, intent),
    key,
    intent,
  );
}
