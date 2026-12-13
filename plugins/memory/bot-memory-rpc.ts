import type {
  ExperimentalPluginRpcHandlerContext as Caller,
  ExperimentalPluginRpcHandlersWithContext,
} from "@omnyo/plugin-sdk";
import { createHash } from "node:crypto";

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
import { explicitAccess, type Library, type Turn } from "./bot-memory-turn.js";
import type { MemoryToolPorts, ReceiptPorts } from "./bot-memory-tools.js";
import type { BotMemoryStore } from "./bot-memory.js";

export interface DirectPorts extends ReceiptPorts {
  activate(library: Library): void;
  canViewRequest(access: Turn["access"], id: string): boolean;
  protectedThread(id: string): boolean;
}

export interface MemoryPorts extends MemoryAssignmentPorts {
  reflection?: import("./bot-reflection.js").ReflectionAccess;
  turns?: DirectPorts;
  tools?: MemoryToolPorts;
  sources?: SourceOwner;
  selection?(
    access: MemoryAccess,
    pick: MemorySelection,
  ): { literal: string; observedAt: number } | null;

  protectedThread(threadId: string): boolean;

  verifyIntent(caller: Caller, access: MemoryAccess, intent: Intent): boolean;
}

function ownerAccess(
  c: Caller,
  target: MemoryTarget,
  ports: MemoryPorts,
  intent?: Intent,
  store?: BotMemoryStore,
  writing = false,
) {
  let { access } = resolveMemoryOwner(c, target, ports);

  if (
    ports.turns &&
    (writing ||
      intent?.kind === "learn" ||
      (intent?.kind === "decide" && intent.edited))
  ) {
    requireMemory(store);
    const { allowed } = resolveMemoryOwner(c, target, ports.turns);
    access = explicitAccess({ db: store.db, store }, access, allowed);
    requireMemory(
      access.current(),
      "Remember is off. Check the learning settings.",
    );
  }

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
  function access(
    c: Caller,
    target: MemoryTarget,
    intent?: Intent,
    writing = false,
  ) {
    requireMemory(ports && store);

    return ownerAccess(c, target, ports, intent, store, writing);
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
    const a = access(c, target, undefined, true);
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
      const a = access(c, target, undefined, true);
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
    ownerAccess(caller, target, ports, intent, store),
    key,
    intent,
  );
}
