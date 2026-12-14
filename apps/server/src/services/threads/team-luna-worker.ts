import { lunaEvent } from "./luna-source.js";
import { readLunaChat } from "./luna-evidence.js";
import { isDeepStrictEqual } from "node:util";
import { eq } from "drizzle-orm";
import {
  botReservations,
  isPrivateBotThread,
  LOCAL_OWNER_USER_ID,
  type DbConnection,
} from "@omnyo/db";
import type { TeamBotGrant, TeamBotOwner } from "@omnyo/plugin-sdk";
import type { TeamBotBoundary } from "./team-bot-access.js";
import type { TeamBotExecution } from "./team-bot-coordinator.js";
import { activeBotGrantSession } from "../system/bot-access.js";
import { botDigest } from "./bot-ledger.js";

type Worker = Parameters<NonNullable<TeamBotOwner["bindLuna"]>>[0];

/** A reservation is an interactive consent, never a durable right to start a new turn.
 * The existing Team ledger owns a dispatched turn and its result across restarts. */
export function bindLunaWorker(
  db: DbConnection,
  owner: TeamBotOwner,
  execution: TeamBotExecution,
  resolve: (g: TeamBotGrant) => TeamBotBoundary | null,
) {
  function ownership(
    g: TeamBotGrant,
    threadId: string,
    sequence: number,
    sessionId: string,
    excerpt: string,
  ) {
    const event = lunaEvent(db, threadId, sequence);

    if (!event) return null;
    const projectId = g.assignment.projectId;
    const selection = { threadId, projectId };

    const access = {
      principal: { userId: LOCAL_OWNER_USER_ID, role: "owner" as const },
      sessionId,
      current: () =>
        activeBotGrantSession(db, LOCAL_OWNER_USER_ID, sessionId) &&
        !isPrivateBotThread(db, threadId),
    };

    const live = () => {
      const status = readLunaChat(db, access, {
        ...selection,
        content: { kind: "metadata" },
      });

      if (
        status?.kind !== "metadata" ||
        status.status !== "idle" ||
        status.callbacks.length ||
        status.waits.length ||
        status.questions.length
      )
        return false;

      const result = readLunaChat(db, access, {
        ...selection,
        content: { kind: "excerpt", sequence, eventId: event.id },
      });

      return result?.kind === "excerpt" && result.text === excerpt;
    };

    return live() ? live : null;
  }

  const approvals = new Map<
    string,
    { proof: string; current: () => boolean; expiresAt: number }
  >();

  const active = new Set<string>();
  const key = (operation: string) => "luna:" + operation;

  function boundary(g: TeamBotGrant) {
    return g.memberId === LOCAL_OWNER_USER_ID &&
      g.issuedBy === LOCAL_OWNER_USER_ID &&
      g.room === null &&
      g.context === "question" &&
      g.operations.includes("read")
      ? resolve(g)
      : null;
  }

  function proof({
    operation,
    grant,
    binding,
    purpose,
    excerpt,
    deadline,
  }: Parameters<Worker["submit"]>[0] | Parameters<Worker["reserve"]>[0]) {
    return botDigest([
      operation,
      grant.id,
      grant.revision,
      grant.assignment,
      binding,
      purpose,
      excerpt,
      deadline,
    ]);
  }

  const worker: Worker = {
    current: (g) => !!boundary(g),
    reserve(input) {
      const { caller, operation, grant: g, review, deadline, excerpt } = input;
      const human = caller.experimental_humanActionContext;
      const time = Date.now();

      for (const [id, approval] of approvals)
        if (approval.expiresAt <= time) approvals.delete(id);

      if (
        !boundary(g) ||
        caller.experimental_signal.aborted ||
        caller.experimental_caller.kind !== "client" ||
        caller.callerSurface !== "app" ||
        caller.experimental_callerUser?.userId !== LOCAL_OWNER_USER_ID ||
        caller.experimental_callerUser.role !== "owner" ||
        !human?.ownerInteractive ||
        !("ownerKey" in human) ||
        human.ownerKey !== g.assignment.workspaceId ||
        !activeBotGrantSession(db, g.memberId, human.sessionId) ||
        review.expiresAt <= time ||
        review.expiresAt > human.expiresAt ||
        !/^[a-f0-9]{64}$/u.test(review.digest) ||
        deadline <= time ||
        deadline > time + 600000 ||
        !excerpt.trim() ||
        excerpt.length > 4000 ||
        approvals.has(operation) ||
        owner.runs?.load(key(operation))
      )
        return false;

      const current = ownership(
        g,
        input.threadId,
        input.sequence,
        human.sessionId,
        excerpt,
      );

      if (!current) return false;
      approvals.set(operation, {
        proof: proof(input),
        current,
        expiresAt: review.expiresAt,
      });

      return true;
    },
    async submit(input) {
      const { operation, grant: g, deadline } = input;
      const approved = approvals.get(operation);
      approvals.delete(operation);
      const target = boundary(g);

      if (
        !target ||
        !approved ||
        approved.proof !== proof(input) ||
        approved.expiresAt <= Date.now()
      )
        throw new Error("Review this Luna request again.");

      const current = () =>
        deadline > Date.now() &&
        approved.current() &&
        isDeepStrictEqual(target, boundary(g)) &&
        input.current();

      if (!current()) throw new Error("Luna access changed.");
      active.add(operation);

      try {
        owner.grants.used(g);
        await execution.submit({
          operationKey: key(operation),
          deadline,
          question: input.purpose,
          excerpt: input.excerpt,
          boundary: target,
          current,
          admission: {
            memberId: g.memberId,
            membershipGeneration: g.membershipGeneration,
            grantId: g.id,
            grantRevision: g.revision,
            assignmentRevision: g.assignment.assignmentRevision,
            roleRevision: g.assignment.roleRevision,
          },
        });
      } finally {
        active.delete(operation);
      }
    },
    started(operation) {
      const entry = db
        .select({ startedAt: botReservations.startedAt })
        .from(botReservations)
        .where(eq(botReservations.operationKey, "team/" + key(operation)))
        .get();

      return !!entry?.startedAt;
    },
    result(operation, g) {
      const target = boundary(g);

      if (!target || owner.runs?.load(key(operation))?.grantId !== g.id)
        return { state: "unknown" };

      return execution.read(target, key(operation));
    },
    stop(operation) {
      approvals.delete(operation);

      if (active.has(operation)) execution.stop?.(key(operation));
    },
  };

  owner.bindLuna?.(worker);

  return () => {
    approvals.clear();

    for (const id of active) worker.stop(id);
  };
}
