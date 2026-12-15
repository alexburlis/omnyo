import { createHash } from "node:crypto";
import type { HomePorts } from "./bot-home.js";

interface ReadApi {
  experimental_team?: { getThreadOwnerUserId(threadId: string): string | null };
  sdk: {
    threads: {
      get(input: { threadId: string }): Promise<{
        id: string;
        projectId: string;
        archivedAt: number | null;
        deletedAt: number | null;
      }>;
      message(input: {
        threadId: string;
        seq: number;
        before: number;
        after: number;
      }): Promise<{ message: { messageSeq: number; text: string } }>;
    };
  };
}

export function createHomeSource(
  api: ReadApi,
): Pick<HomePorts, "sourceProject" | "readSelection"> {
  const owns = (owner: string, threadId: string) =>
    api.experimental_team?.getThreadOwnerUserId(threadId) === owner;

  async function sourceProject(owner: string, threadId: string) {
    if (!owns(owner, threadId)) return null;
    const thread = await api.sdk.threads.get({ threadId });

    return thread.id === threadId &&
      owns(owner, threadId) &&
      thread.archivedAt === null &&
      thread.deletedAt === null
      ? thread.projectId
      : null;
  }

  return {
    sourceProject,
    async readSelection(a, selection) {
      const { threadId, messageId } = selection;
      const seq = Number(messageId);

      if (
        !Number.isSafeInteger(seq) ||
        seq < 1 ||
        String(seq) !== messageId ||
        (await sourceProject(a.ownerId, threadId)) !== a.target.projectId
      )
        return null;

      const { message } = await api.sdk.threads.message({
        threadId,
        seq,
        before: 0,
        after: 0,
      });

      if (
        message.messageSeq !== seq ||
        (await sourceProject(a.ownerId, threadId)) !== a.target.projectId
      )
        return null;
      const revision = createHash("sha256").update(message.text).digest("hex");

      return {
        text: message.text,
        revision,
        dependencies: [
          { kind: "source", id: threadId + "#msg=" + messageId, revision },
        ],
      };
    },
  };
}
