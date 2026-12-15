import type { ResolveBotPolicy } from "../threads/bot-ledger.js";
import type { DbConnection } from "@omnyo/db";
import type { ExperimentalPluginRpcHandlerContext } from "@omnyo/plugin-sdk";
import type { createTeamBotCoordinator } from "../threads/team-bot-coordinator.js";
import { createHandoffCallbacks } from "./bot-handoff-callback.js";

type Callbacks = ReturnType<typeof createHandoffCallbacks>;

type Batch = Parameters<Callbacks["reserve"]>[0];

type Delivery = Parameters<Callbacks["deliverOnce"]>[0];

export interface TeamHandoffExecution {
  policy: ResolveBotPolicy;
  enqueue: Parameters<typeof createHandoffCallbacks>[1];
  eligible(threadId: string): boolean;
  resolve(threadId: string, request: unknown): Promise<unknown>;
  allowsTransfer(
    lineage: Batch["lineage"],
    results: Delivery["results"],
  ): boolean;
  current(
    lineage: Batch["lineage"],
  ): Promise<"current" | "revoked" | "unknown">;
  access(
    plan: Batch["lineage"][number],
    caller: ExperimentalPluginRpcHandlerContext,
  ): Promise<
    "requester" | "reviewer" | "requester-reviewer" | "read" | "denied"
  >;
  requestDecisionOnce(input: {
    id: string;
    threadId: string;
    rendererId: "bot-handoff";
    deadline: number;
  }): Promise<void>;
  lookup(callbackId: string): Promise<unknown[] | "absent" | "unknown">;
  reserveBatchOnce(batch: Batch): Promise<unknown[]>;
  submitOnce(input: {
    lineage: Batch["lineage"];
    authorize(input: unknown): boolean;
  }): Promise<unknown>;
  stopOnce(
    operationId: string,
    receipt: unknown,
  ): Promise<"stopping" | "stopped" | "unknown">;
}

export function teamHandoffPolicy(
  worker: TeamHandoffExecution,
  peer: ReturnType<typeof createTeamBotCoordinator>["handoffPeer"],
  live: () => string | null,
): ResolveBotPolicy {
  return (intent, actor) => {
    if (
      !live() ||
      (intent.kind !== "turn" && intent.kind !== "child") ||
      intent.purpose === "private-ask" ||
      !/^team:[a-f0-9]{64}$/.test(intent.audience) ||
      intent.destination !== intent.audience ||
      intent.grants.length !== 1 ||
      intent.grants[0]?.issuer !== "automations" ||
      intent.grants[0]?.operation !== "team.ask" ||
      intent.route.tools.length !== 1 ||
      intent.route.tools[0] !== "omnyo_bot_handoff" ||
      intent.route.roots.length ||
      intent.route.destinations.length ||
      intent.route.credentialRefs.length
    )
      return { kind: "held", reason: "The team handoff is not authorized." };

    const grant = intent.grants[0];
    const current = peer(actor, grant.grantId, grant.revision);

    if (
      !current ||
      current.assignmentId !== intent.assignmentId ||
      current.assignmentRevision !== intent.assignmentRevision ||
      current.generation !== intent.generation ||
      current.roleRevision !== intent.roleRevision ||
      current.scope.workspaceId !== intent.workspaceId ||
      current.scope.projectId !== intent.projectId ||
      current.botId !== intent.botId
    )
      return { kind: "held", reason: "The team authorization changed." };

    return worker.policy(intent, actor);
  };
}

export function createTeamHandoffPort(
  db: DbConnection,
  worker: TeamHandoffExecution,
  peer: ReturnType<typeof createTeamBotCoordinator>["handoffPeer"],
  live: () => string | null,
) {
  const callbacks = createHandoffCallbacks(db, (...args) =>
    worker.enqueue(...args),
  );

  function requireLive() {
    if (!live()) throw new Error("Handoff owner is unavailable.");
  }

  return {
    eligible: (thread: string) => !!live() && worker.eligible(thread),
    handoffPeer: (...args: Parameters<typeof peer>) =>
      live() ? peer(...args) : null,
    allowsTransfer: (chain: Batch["lineage"], results: Delivery["results"]) =>
      !!live() && worker.allowsTransfer(chain, results),
    async current(chain: Batch["lineage"]) {
      if (!live()) return "unknown" as const;
      const status = await worker.current(chain);

      return live() ? status : ("unknown" as const);
    },
    async access(...args: Parameters<TeamHandoffExecution["access"]>) {
      if (!live()) return "denied" as const;
      const status = await worker.access(...args);

      return live() ? status : ("denied" as const);
    },
    async resolve(...args: Parameters<TeamHandoffExecution["resolve"]>) {
      requireLive();
      const authority = await worker.resolve(...args);
      requireLive();

      return authority;
    },
    async lookup(id: string) {
      requireLive();
      const value = await worker.lookup(id);
      requireLive();

      return value;
    },
    async requestDecisionOnce(
      input: Parameters<TeamHandoffExecution["requestDecisionOnce"]>[0],
    ) {
      requireLive();
      await worker.requestDecisionOnce(input);
    },
    async reserveBatchOnce(input: Batch) {
      requireLive();
      callbacks.reserve(input);

      return worker.reserveBatchOnce(input);
    },
    async submitOnce(input: Parameters<TeamHandoffExecution["submitOnce"]>[0]) {
      requireLive();

      if (!input.authorize(input)) throw new Error("Handoff approval changed.");

      return worker.submitOnce(input);
    },
    async stopOnce(...args: Parameters<TeamHandoffExecution["stopOnce"]>) {
      requireLive();

      return worker.stopOnce(...args);
    },
    callbackStatus: (...args: Parameters<Callbacks["callbackStatus"]>) => {
      requireLive();

      return callbacks.callbackStatus(...args);
    },
    withdrawOnce: (...args: Parameters<Callbacks["withdrawOnce"]>) => {
      requireLive();

      return callbacks.withdrawOnce(...args);
    },
    deliverOnce(input: Delivery) {
      requireLive();

      return callbacks.deliverOnce(input);
    },
  };
}
