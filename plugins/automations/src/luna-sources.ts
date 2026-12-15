import {
  getAutomationForProject,
  getRunningAutomationRun,
  type Db,
} from "./data.js";
import type { LunaFact } from "./luna-contract.js";
import type { LunaScope } from "./luna.js";

type Reference = Pick<LunaFact, "obligation" | "link" | "actor">;

type ThreadReference = (threadId: string) => Reference | null;

type Chat = { threadId: string; path: string } & (
  | {
      kind: "metadata";
      status: string;
      updatedAt: number;
      questions: { id: string; revision: number; updatedAt: number }[];
      callbacks: { id: string; createdAt: number }[];
      waits: { id: string; generation: number; updatedAt: number }[];
    }
  | { kind: "excerpt"; sequence: number; text: string; observedAt: number }
);

export type LunaProjection =
  | { kind: "work" | "github"; facts: readonly LunaFact[] }
  | {
      kind: "jobs";
      automations: readonly { id: string; reference: Reference }[];
      otherRuns: readonly LunaFact[];
    }
  | { kind: "questions" | "excerpt"; chats: readonly Chat[] }
  | {
      kind: "room";
      projectId: string;
      channelId: string;
      revision: number;
      references: { messageId: string; threadId: string; observedAt: number }[];
      resolve: ThreadReference;
    }
  | {
      kind: "canvas";
      projectId: string;
      sectionId: string;
      revision: number;
      observedAt: number;
      links: { threadId: string; state: "open" | "resolved" }[];
      resolve: ThreadReference;
    };

function chatFacts(chat: Chat, scope: LunaScope): LunaFact[] {
  const { threadId, path } = chat;

  if (chat.kind === "excerpt") {
    if (
      scope.source.kind !== "excerpt" ||
      threadId !== scope.source.id ||
      chat.sequence !== scope.source.sequence
    )
      throw new Error("Unselected message");

    return [
      {
        id: threadId,
        revision: String(scope.grant.grantRevision),
        path,
        actor: "Chat",
        status: "Private excerpt",
        title: chat.text,
        observedAt: chat.observedAt,
        kind: "opportunity",
        link: "Message " + String(chat.sequence),
        obligation: {
          kind: "request",
          rootId: threadId,
          requestId: "message-" + String(chat.sequence),
        },
      },
    ];
  }

  if (scope.source.kind !== "questions") throw new Error("Unselected chat");

  const questions = chat.questions.map((question): LunaFact => ({
    id: question.id,
    revision: String(question.revision),
    path,
    actor: "You",
    status: "Open question",
    title: "Review a pending question",
    kind: "decision",
    observedAt: question.updatedAt,
    obligation: { kind: "request", rootId: threadId, requestId: question.id },
    link: "Question " + question.id,
  }));

  const callbacks = chat.callbacks.map((callback): LunaFact => ({
    id: callback.id,
    revision: String(callback.createdAt),
    path,
    actor: "Chat",
    status: "Waiting for a callback",
    title: "Follow the original request",
    kind: "running",
    observedAt: callback.createdAt,
    obligation: { kind: "request", rootId: threadId, requestId: callback.id },
    link: "Callback " + callback.id,
  }));

  const waits = chat.waits.map((wait): LunaFact => ({
    id: wait.id,
    revision: JSON.stringify([wait.generation, wait.updatedAt]),
    path,
    actor: "Chat",
    status: "Waiting for a dependency",
    title: "Check the existing wait",
    kind: "running",
    observedAt: wait.updatedAt,
    obligation: { kind: "request", rootId: threadId, requestId: wait.id },
    link: "Wait " + wait.id,
  }));

  return [...questions, ...callbacks, ...waits];
}

export function projectLunaFacts(
  db: Db,
  scope: LunaScope,
  projection: LunaProjection,
): readonly LunaFact[] | null {
  const {
    source,
    assignment: { projectId },
  } = scope;

  if (projection.kind !== source.kind) return null;

  switch (projection.kind) {
    case "work":
    case "github":
      return projection.facts;
    case "questions":
    case "excerpt":
      return projection.chats.flatMap((chat) => chatFacts(chat, scope));
    case "jobs": {
      const result = [...projection.otherRuns];

      for (const { id, reference } of projection.automations) {
        const job = getAutomationForProject(db, {
          projectId,
          automationId: id,
        });

        if (!job) return null;
        const run = getRunningAutomationRun(db, id);
        const failed = job.lastRunStatus === "failed";

        if (!run && job.lastRunStatus === "running") return null;
        result.push({
          ...reference,
          id,
          revision: JSON.stringify([job.updatedAt, run?.id]),
          observedAt: run?.startedAt ?? job.updatedAt,
          title: job.name,
          kind: run ? "running" : failed ? "blocked" : "opportunity",
          status: run
            ? "Running"
            : failed
              ? "Failed"
              : !job.enabled
                ? "Paused"
                : job.nextRunAt === null
                  ? "No next run"
                  : "Due " + new Date(job.nextRunAt).toISOString(),
          path:
            "/plugins/automations/automations/" +
            encodeURIComponent(projectId) +
            "/" +
            encodeURIComponent(id),
        });
      }

      return result;
    }

    case "room": {
      if (
        source.kind !== "room" ||
        source.id !== projection.channelId ||
        projectId !== projection.projectId
      )
        return null;
      const result: LunaFact[] = [];

      for (const link of projection.references) {
        const reference = projection.resolve(link.threadId);

        if (!reference) continue;
        result.push({
          ...reference,
          id: link.messageId,
          revision: String(projection.revision),
          observedAt: link.observedAt,
          title: "Room reference",
          status: "Linked in Team Chat",
          kind: "opportunity",
          path:
            "/plugins/team-chat/chat/c/" +
            encodeURIComponent(source.id) +
            "?msg=" +
            encodeURIComponent(link.messageId),
        });
      }

      return result;
    }

    case "canvas": {
      if (
        source.kind !== "canvas" ||
        source.id !== projection.sectionId ||
        projectId !== projection.projectId
      )
        return null;
      const result: LunaFact[] = [];

      for (const link of projection.links) {
        const reference = projection.resolve(link.threadId);

        if (!reference) continue;
        const closed = link.state === "resolved";
        result.push({
          ...reference,
          id: link.threadId,
          revision: String(projection.revision),
          observedAt: projection.observedAt,
          title: "Canvas chat",
          status: closed ? "Marked resolved" : "Marked open",
          kind: "opportunity",
          claim: closed ? "ready" : "not-ready",
          path:
            "/plugins/canvas/p/" +
            encodeURIComponent(projectId) +
            "/s/" +
            encodeURIComponent(source.id),
        });
      }

      return result;
    }
  }
}
