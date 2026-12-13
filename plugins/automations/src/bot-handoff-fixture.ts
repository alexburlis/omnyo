import Database from "better-sqlite3";
import type { ExperimentalPluginRpcHandlerContext as Caller } from "@omnyo/plugin-sdk";
import { botHandoffMigration } from "./bot-handoff-store.js";
import {
  createBotHandoffs,
  peerBinding,
  type ProtectedHandoffs,
  type HandoffReservation,
} from "./bot-handoff.js";
import type {
  HandoffAuthority,
  HandoffRequest,
  WorkerReceipt,
} from "./bot-handoff-contract.js";

export const member: Caller = {
  callerSurface: "app",
  experimental_caller: { kind: "client" },
  experimental_callerUser: { userId: "mia", role: "member" },
  experimental_signal: new AbortController().signal,
};

const proof = {
  sessionId: "device",
  ownerKey: "workspace-owner",
  expiresAt: 4_000_000_000_000,
  ownerInteractive: true,
  ownerAdminInteractive: false,
} as const;

export const owner: Caller = {
  ...member,
  experimental_callerUser: { userId: "owner", role: "owner" },
  experimental_humanActionContext: proof,
};

export function ask(target: string): HandoffRequest {
  return { kind: "peer", purpose: "Classify logs", selectionId: "log", target };
}

export const broadcast: HandoffRequest = {
  kind: "broadcast",
  purpose: "Classify logs",
  selectionId: "log",
  targets: ["B", "C", "D"],
};

const start = Date.UTC(2026, 11, 13);

export function handoffFixture(path = ":memory:") {
  const started: string[] = [];
  const stops: string[] = [];
  const messages: string[] = [];
  const decisions = new Set<string>();
  const withdrawn = new Set<string>();
  const charges = new Map<string, HandoffReservation>();
  const workers = new Map<string, WorkerReceipt>();

  const deliveries = new Map<
    string,
    Parameters<ProtectedHandoffs["deliverOnce"]>[0]
  >();

  const options = {
    now: start,
    membershipGeneration: 0,
    membershipEpoch: "0123456789abcdef0123456789abcdef",
    enabled: true,
    review: false,
    transfers: 2,
    targetLimit: 3,
    maxCharacters: 4000,
    current: "current" as Awaited<ReturnType<ProtectedHandoffs["current"]>>,
    selection: "Attempt 2 failed reading fixture.json.",
    destination: "original",
    projectId: "web",
    source: "A",
    stop: "stopping" as Awaited<ReturnType<ProtectedHandoffs["stopOnce"]>>,
  };

  function assignment(name: string): HandoffAuthority["source"] {
    return {
      assignmentId: name,
      generation: 1,
      assignmentRevision: 1,
      roleRevision: 1,
      botId: name,
      name,
      hostId: `host-${name}`,
      model: "local",
      grantId: `grant-${name}`,
      grantRevision: 1,
      actions:
        name === "A"
          ? ["read", "write"]
          : name === "B"
            ? ["read", "publish"]
            : ["read", "write", "publish"],
      scope: {
        workspaceId: "workspace",
        projectId: options.projectId,
        principalId: "mia",
        membershipGeneration: options.membershipGeneration,
        audienceId: "room-1",
        room: {
          channelId: "room",
          name: "#release",
          generation: 1,
          membershipEpoch: options.membershipEpoch,
        },
      },
      maxCharacters: options.maxCharacters,
      transfers: name === "A" ? options.transfers : options.targetLimit,
      deadline: start + 30 * 60_000,
    };
  }

  const core: ProtectedHandoffs = {
    handoffPeer(memberId, id, revision) {
      const peer = assignment(id.slice("grant-".length));

      return memberId === peer.scope.principalId &&
        id === peer.grantId &&
        revision === peer.grantRevision
        ? peerBinding(peer)
        : null;
    },
    allowsTransfer(lineage) {
      return lineage.every(
        ({ authority }) => authority.selection.text === options.selection,
      );
    },
    eligible: (threadId) =>
      options.enabled && (threadId === options.source || workers.has(threadId)),
    async resolve(threadId, request) {
      const parent = workers.get(threadId);
      const source = assignment(threadId);

      const targets =
        request.kind === "broadcast" ? request.targets : [request.target];

      return {
        source,
        origin: parent
          ? {
              kind: "child",
              operationId: parent.operationId,
              invocationId: parent.invocationId,
              submissionId: parent.submissionId,
            }
          : {
              kind: "root",
              correlation: "existing-root",
              startedAt: start,
              budgetId: "accounting",
            },
        selection: { id: "log", revision: 1, text: options.selection },
        destination: parent ? threadId : options.destination,
        recipients: targets.map((target) => ({
          peer: assignment(target),
          edge: {
            policyRevision: 2,
            source: threadId,
            target,
            purpose: "Classify logs",
            audienceId: "room-1",
            maxCharacters: 4000,
            actions: ["read", "write", "publish"],
            approval: options.review ? "review" : "preapproved",
          },
        })),
      };
    },
    async access(_, caller) {
      return caller.experimental_callerUser?.role === "owner"
        ? "reviewer"
        : "requester";
    },
    async current(lineage) {
      for (const { authority } of lineage) {
        const { scope } = authority.source;

        if (
          scope.membershipGeneration !== options.membershipGeneration ||
          scope.room?.membershipEpoch !== options.membershipEpoch
        )
          return "revoked";
      }

      return options.current;
    },
    async requestDecisionOnce({ id }) {
      decisions.add(id);
    },
    async lookup(id) {
      const entry = charges.get(id);

      if (!entry) return "absent";

      return entry.transfers.map(({ target }) =>
        structuredClone(workers.get(target.assignmentId)!),
      );
    },
    async reserveBatchOnce({ authorize, ...batch }) {
      if (
        !authorize(
          batch.lineage[0]!.authority.destination,
          batch.transfers.map((t) => ({
            operationId: t.operationId,
            target: t.target.assignmentId,
          })),
        )
      )
        throw new Error("Access changed.");

      if (charges.has(batch.callbackId))
        throw new Error("Repeated reservation");

      charges.set(batch.callbackId, batch);

      return batch.transfers.map(({ operationId, target }) => {
        const receipt: WorkerReceipt = {
          operationId,
          submissionId: "s-" + operationId,
          invocationId: "i-" + operationId,
          workerId: target.assignmentId,
          state: "reserved",
          pendingOperations: [],
          reply: null,
        };

        workers.set(receipt.workerId, receipt);

        return structuredClone(receipt);
      });
    },
    async submitOnce(input) {
      if (!input.authorize(input)) throw new Error("Access changed.");
      const { receipt, excerpt } = input;
      started.push(receipt.workerId);
      messages.push(excerpt);
      const worker = workers.get(receipt.workerId)!;
      worker.state = "running";

      return structuredClone(worker);
    },
    async stopOnce(operationId) {
      stops.push(operationId);

      return options.stop;
    },
    async withdrawOnce(id) {
      withdrawn.add(id);
    },
    async callbackStatus(id) {
      return deliveries.has(id) ? "delivered" : "absent";
    },
    async deliverOnce(input) {
      if (!input.authorize(input.destination, input.results)) return "revoked";

      if (deliveries.has(input.callbackId))
        throw new Error("Repeated delivery");

      deliveries.set(input.callbackId, input);

      return "delivered";
    },
  };

  let db = new Database(path);
  db.exec(botHandoffMigration);
  const service = () => createBotHandoffs(db, core, () => options.now);

  function finish(id: string, text: string) {
    const row = workers.get(id)!;
    row.reply = { kind: "answer", text };
    row.state = "completed";
  }

  return {
    service,
    core,
    options,
    charges,
    started,
    stops,
    decisions,
    withdrawn,
    deliveries,
    workers,
    messages,
    finish,
    get db() {
      return db;
    },
    reopen() {
      db.close();
      db = new Database(path);

      return service();
    },
    close() {
      db.close();
    },
  };
}
