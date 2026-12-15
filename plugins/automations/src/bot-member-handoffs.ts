import { isDeepStrictEqual } from "node:util";
import type {
  BotSourceDirectory,
  TeamBotOwner,
  TeamBotGrant,
} from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import type {
  HandoffAuthority,
  HandoffPlan,
  HandoffRequest,
  WorkerReceipt,
} from "./bot-handoff-contract.js";
import { readHandoff } from "./bot-handoff-store.js";
import type { ProtectedHandoffs, createBotHandoffs } from "./bot-handoff.js";

type Worker = Parameters<NonNullable<TeamBotOwner["bindTransfers"]>>[0];

type Source = Parameters<NonNullable<TeamBotOwner["transfers"]>["request"]>[0];

type Target = HandoffAuthority["source"];

export const teamHandoffMigration = `
CREATE TABLE bot_team_callbacks (
  id TEXT PRIMARY KEY REFERENCES bot_handoffs(id),
  destination TEXT NOT NULL, channel TEXT NOT NULL, member TEXT NOT NULL,
  reserved INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'absent' CHECK(state IN ('absent','delivered','revoked')),
  payload TEXT
);
CREATE INDEX bot_team_callbacks_member ON bot_team_callbacks(channel,member);
`;

function deny(): never {
  throw new Error("Handoff access unavailable.");
}

/** Return to the private Team Chat receipt. There is no host thread, private home or tool session. */
export function memberHandoffs(
  db: Db,
  owner: TeamBotOwner,
  directory: BotSourceDirectory,
) {
  let worker: Worker | undefined;
  const proposals = new Map<string, Source>();

  function peer(grant: TeamBotGrant): Target | null {
    const binding = worker?.peer(grant.memberId, grant.id, grant.revision);

    if (!binding) return null;

    const c = owner
      .candidates(binding.scope.workspaceId)
      .find((c) => c.assignment.assignmentId === binding.assignmentId);

    if (!c) return null;

    return {
      ...binding,
      name: c.assignment.handle,
      hostId: c.hostId,
      model: c.model,
      scope: {
        ...binding.scope,
        room: { ...binding.scope.room, name: binding.scope.room.channelId },
      },
      actions: ["answer"],
      maxCharacters: 4000,
      transfers: 3,
      deadline: grant.expiresAt,
    };
  }

  function authority(input: Source): HandoffAuthority | null {
    const { memberId, grantId, revision, key, excerpt, purpose, targets } =
      input;

    const root = worker?.selected(memberId, grantId, revision, key, excerpt);

    if (!root) return null;
    const grants = owner.grants.list(memberId);

    const grant = grants.find(
      (g) => g.id === grantId && g.revision === revision,
    );

    const source = grant && peer(grant);

    if (!source) return null;
    const recipients: HandoffAuthority["recipients"] = [];

    for (const id of targets) {
      const peers = grants
        .filter((g) => g.assignment.assignmentId === id)
        .map(peer)
        .filter((p) => p && isDeepStrictEqual(p.scope, source.scope));

      const target = peers[0];

      if (!target || peers.length !== 1 || source.botId === target.botId)
        return null;
      recipients.push({
        peer: target,
        edge: {
          source: source.assignmentId,
          target: id,
          purpose,
          audienceId: source.scope.audienceId,
          policyRevision: revision,
          actions: ["answer"],
          maxCharacters: 4000,
          approval: "review",
        },
      });
    }

    return {
      origin: {
        kind: "root",
        correlation: root.requestId,
        budgetId: root.requestId,
        startedAt: root.startedAt,
      },
      source: { ...source, deadline: Math.min(source.deadline, root.deadline) },
      destination: "team:" + key,
      selection: { id: excerpt.messageId, revision: 1, text: excerpt.text },
      recipients,
    };
  }

  function targets(req: HandoffRequest) {
    return req.kind === "peer" ? [req.target] : req.targets;
  }

  function permitted(chain: HandoffPlan[]) {
    const plan = chain[0];

    if (chain.length !== 1 || !plan || !plan.threadId.startsWith("team:"))
      return false;
    const { source, selection } = plan.authority;

    const live = authority({
      key: plan.threadId.slice(5),
      memberId: source.scope.principalId,
      grantId: source.grantId,
      revision: source.grantRevision,
      excerpt: { messageId: selection.id, text: selection.text },
      purpose: plan.request.purpose,
      targets: targets(plan.request),
    });

    return (
      !!live &&
      isDeepStrictEqual(live, plan.authority) &&
      live.origin.kind === "root" &&
      plan.correlation === live.origin.correlation
    );
  }

  function receipt(
    id: string,
    operationId: string,
    target: Target,
  ): WorkerReceipt {
    const row = owner.runs?.load(operationId);

    const result =
      row &&
      worker?.result(
        target.scope.principalId,
        target.grantId,
        target.grantRevision,
        operationId,
      );

    const identity = {
      operationId,
      workerId: "team:" + operationId,
      invocationId: id + "/" + operationId,
      submissionId: "team/" + operationId,
    };

    if (result?.state === "answered")
      return {
        ...identity,
        state: "completed",
        reply: { kind: "answer", text: result.text },
        pendingOperations: [],
      };

    if (!row)
      return {
        ...identity,
        state: "reserved",
        reply: null,
        pendingOperations: [],
      };

    if (result?.state === "failed")
      return {
        ...identity,
        state: "failed",
        reply: null,
        pendingOperations: [],
      };

    return {
      ...identity,
      state: result?.state === "running" ? "running" : "unknown",
      reply: null,
      pendingOperations: [operationId],
    };
  }

  function lookup(id: string) {
    if (
      !db
        .prepare("SELECT 1 FROM bot_team_callbacks WHERE id=? AND reserved=1")
        .get(id)
    )
      return "absent" as const;
    const { children, plan } = readHandoff(db, id);

    return children.map((row) =>
      receipt(id, row.operation, plan.authority.recipients[row.ordinal]!.peer),
    );
  }

  function status(id: string, destination: string) {
    return (
      db
        .prepare<
          [string, string],
          { state: "absent" | "revoked" | "delivered" }
        >("SELECT state FROM bot_team_callbacks WHERE id=? AND destination=?")
        .get(id, destination)?.state ?? "unknown"
    );
  }

  const core: ProtectedHandoffs = {
    handoffPeer: (...args) => worker?.peer(...args) ?? null,
    eligible: (key) => proposals.has(key),
    async resolve(key, request) {
      const input = proposals.get(key);

      if (
        !input ||
        !isDeepStrictEqual(input.targets, targets(request)) ||
        input.purpose !== request.purpose
      )
        return null;

      return authority(input);
    },
    allowsTransfer(chain, results) {
      if (!permitted(chain)) return false;
      const plan = chain[0]!;

      return results.every(({ operationId, target, outcome }) => {
        const peer = plan.authority.recipients.find(
          (t) => t.peer.assignmentId === target,
        )?.peer;

        if (!peer || outcome.kind === "decision") return false;

        if (outcome.kind !== "answer") return true;

        const reply = worker?.result(
          peer.scope.principalId,
          peer.grantId,
          peer.grantRevision,
          operationId,
        );

        return reply?.state === "answered" && reply.text === outcome.text;
      });
    },
    async current(chain) {
      const ids = chain.flatMap((p) => [
        p.authority.source.assignmentId,
        ...targets(p.request),
      ]);

      return !worker?.available(ids)
        ? "unknown"
        : permitted(chain)
          ? "current"
          : "revoked";
    },
    async access(plan, caller) {
      if (
        caller.callerSurface !== "app" ||
        caller.experimental_caller.kind !== "client" ||
        caller.experimental_signal.aborted
      )
        return "denied";
      const user = caller.experimental_callerUser;
      const proof = caller.experimental_humanActionContext;
      const scope = plan.authority.source.scope;
      const requester = user?.userId === scope.principalId;

      if (
        user?.role === "owner" &&
        proof?.ownerAdminInteractive &&
        proof.ownerInteractive &&
        "ownerKey" in proof &&
        proof.ownerKey === scope.workspaceId &&
        proof.expiresAt > Date.now() &&
        directory.activeGrantSession(user.userId, proof.sessionId)
      )
        return requester ? "requester-reviewer" : "reviewer";

      return requester ? "requester" : "denied";
    },
    async requestDecisionOnce({ id, threadId }) {
      const { plan } = readHandoff(db, id);
      const { room, principalId } = plan.authority.source.scope;

      if (
        !room ||
        threadId !== plan.authority.destination ||
        !permitted([plan])
      )
        deny();
      db.prepare(
        "INSERT INTO bot_team_callbacks(id,destination,channel,member) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING",
      ).run(id, threadId, room.channelId, principalId);
    },
    async lookup(id) {
      return lookup(id);
    },
    async reserveBatchOnce({ callbackId: id, lineage, transfers, authorize }) {
      return db
        .transaction(() => {
          const dest = lineage[0]!.authority.destination;

          if (
            !permitted(lineage) ||
            !authorize(
              dest,
              transfers.map((t) => ({
                operationId: t.operationId,
                target: t.target.assignmentId,
              })),
            ) ||
            !db
              .prepare(
                "UPDATE bot_team_callbacks SET reserved=1 WHERE id=? AND destination=? AND state='absent'",
              )
              .run(id, dest).changes
          )
            deny();
          const rows = lookup(id);

          if (rows === "absent") return deny();

          return rows;
        })
        .immediate();
    },
    async submitOnce(input) {
      const { operationId: key, invocationId } = input.receipt;
      const id = invocationId.split("/")[0]!;
      const { plan, children } = readHandoff(db, id);
      const child = children.find((c) => c.operation === key);

      if (
        !child ||
        !worker ||
        !input.authorize(input) ||
        !permitted(input.lineage)
      )
        return deny();
      const { peer } = plan.authority.recipients[child.ordinal]!;

      const current = () =>
        input.authorize(input) &&
        permitted(input.lineage) &&
        status(id, plan.authority.destination) === "absent";

      if (!current()) return deny();
      await worker.start({
        key,
        parentId: plan.correlation,
        memberId: peer.scope.principalId,
        grantId: peer.grantId,
        revision: peer.grantRevision,
        purpose: input.purpose,
        excerpt: input.excerpt,
        deadline: plan.deadline,
        current,
      });

      return receipt(id, key, peer);
    },
    async stopOnce(key) {
      const row = owner.runs?.load(key);

      if (!row || row.result.state === "failed") return "stopped";
      worker?.stop(key);

      return "unknown";
    },
    async callbackStatus(id, destination) {
      return status(id, destination);
    },
    async withdrawOnce(id, destination) {
      db.prepare(
        "UPDATE bot_team_callbacks SET state='revoked' WHERE id=? AND destination=? AND state='absent'",
      ).run(id, destination);
    },
    async deliverOnce({
      callbackId: id,
      destination,
      results,
      authorize,
      lineage,
    }) {
      return db
        .transaction(() => {
          if (!permitted(lineage) || !authorize(destination, results))
            return "revoked" as const;
          db.prepare(
            "UPDATE bot_team_callbacks SET state='delivered',payload=? WHERE id=? AND destination=? AND reserved=1 AND state='absent'",
          ).run(JSON.stringify(results), id, destination);
          const state = status(id, destination);

          return state === "absent" ? ("unknown" as const) : state;
        })
        .immediate();
    },
  };

  function bind(handoffs: ReturnType<typeof createBotHandoffs>) {
    owner.bindTransfers = (host) => {
      worker = host;
      owner.transfers = {
        async request(input) {
          const thread = "team:" + input.key;

          if (proposals.has(thread) || !input.targets.length) return deny();
          proposals.set(thread, input);

          const common = {
            selectionId: input.excerpt.messageId,
            purpose: input.purpose,
          };

          try {
            await handoffs.request(
              thread,
              input.targets.length === 1
                ? { ...common, kind: "peer", target: input.targets[0]! }
                : { ...common, kind: "broadcast", targets: input.targets },
            );
          } finally {
            proposals.delete(thread);
          }
        },
        links(channel, member) {
          const ids = db
            .prepare<[string, string | null, string | null], { id: string }>(
              "SELECT id FROM bot_team_callbacks WHERE channel=? AND (? IS NULL OR member=?) ORDER BY rowid DESC LIMIT 50",
            )
            .all(channel, member, member);

          return ids.flatMap(({ id }) => {
            const { phase, plan } = readHandoff(db, id);

            return permitted([plan]) ? [{ id, phase }] : [];
          });
        },
      };
    };
  }

  return { core, bind };
}
