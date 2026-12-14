import { createThreadForkFromRequest } from "../../src/services/threads/thread-fork.js";
import { expect, it, vi } from "vitest";
import type { WorkerQuestions } from "../../src/services/interactions/bot-worker-questions.js";
import {
  claimQueuedThreadMessageGroup,
  createQueuedThreadMessageInTransaction,
  listQueuedThreadMessages,
  listThreadQuestions,
} from "@omnyo/db";
import {
  threadQuestionInputSchema,
  threadQuestionAnswerSchema,
} from "@omnyo/domain";
import {
  executeAttentionCommand,
  threadAttentionSnapshot,
} from "../../src/services/interactions/thread-attention.js";
import { seedThreadFixture, seedThread } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it("keeps a native worker question on the child and atomically queues one owner answer for that generation", async () => {
  let id = "";
  const dispatch = vi.fn<WorkerQuestions["dispatch"]>();
  let current = true;
  let fence = "private:1";
  await withTestHarness(
    {
      workerQuestions: {
        binding: (threadId) => (threadId === id ? { fence, current } : null),
        enqueue(tx, args) {
          expect(args.fence).toBe("private:1");

          return createQueuedThreadMessageInTransaction(tx, {
            threadId: args.threadId,
            content: [{ type: "text", text: args.text, mentions: [] }],
            model: "model",
            reasoningLevel: "medium",
            permissionMode: "auto",
            serviceTier: "default",
            waitingOn: { kind: "thread-busy" },
            sendAt: null,
            payload: { kind: "inline" },
            systemNotice: null,
          });
        },
        dispatch,
      },
    },
    async (h) => {
      const { thread: parent, environment, project } = seedThreadFixture(h);

      const child = seedThread(h.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: parent.id,
      });

      id = child.id;
      dispatch.mockImplementation(async (threadId, key, generation) => {
        expect(threadId).toBe(id);
        expect(generation).toBe("private:1");

        const rows = claimQueuedThreadMessageGroup(h.db, h.hub, key, {
          kind: "explicit-send",
        });

        expect(rows?.map((row) => row.id)).toEqual([key]);
        expect(rows?.[0]?.threadId).toBe(id);
      });
      const native = { kind: "native", invokingThreadId: id } as const;
      const actor = { kind: "thread", threadId: id } as const;
      const owner = { kind: "owner" } as const;
      const human = { kind: "interactive", verified: () => true } as const;

      const open = () =>
        executeAttentionCommand(
          h.deps,
          id,
          {
            action: "open",
            questions: [
              threadQuestionInputSchema.parse({
                mode: "required",
                prompt: "Which check?",
                options: [
                  { label: "Unit", value: "unit" },
                  { label: "Integration", value: "integration" },
                ],
              }),
            ],
          },
          actor,
          native,
        );

      await expect(
        createThreadForkFromRequest(h.deps, {
          sourceThreadId: id,
          origin: "sdk",
          visibility: "hidden",
        }),
      ).rejects.toThrow("Source thread not found");
      const first = await open();
      expect(first.routedToThreadId).toBeNull();
      expect(threadAttentionSnapshot(h.deps).questions).toHaveLength(0);
      expect(
        threadAttentionSnapshot(h.deps, undefined, true).questions,
      ).toHaveLength(1);
      const q = first.questions[0]!;
      const identity = { id: q.id, revision: q.revision };
      await expect(
        executeAttentionCommand(
          h.deps,
          id,
          { action: "withdraw", ...identity },
          { kind: "thread", threadId: parent.id },
          { kind: "native", invokingThreadId: parent.id },
        ),
      ).rejects.toThrow();

      const answer = {
        action: "answer",
        ...identity,
        answer: threadQuestionAnswerSchema.parse({ selected: ["unit"] }),
      } as const;

      for (const command of [answer, { action: "skip", ...identity }]) {
        const result = await h.app.request(
          "/api/v1/threads/" + id + "/attention",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(command),
          },
          { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
        );

        expect(result.status).toBe(403);
      }

      expect(listQueuedThreadMessages(h.db, id)).toHaveLength(0);
      await executeAttentionCommand(h.deps, id, answer, owner, human);
      await executeAttentionCommand(h.deps, id, answer, owner, human);
      expect(listThreadQuestions(h.db, id, true)[0]?.state).toBe("answered");
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(listQueuedThreadMessages(h.db, parent.id)).toHaveLength(0);

      const queue = listQueuedThreadMessages(h.db, id, {
        includeClaimed: true,
      });

      expect(queue).toHaveLength(1);
      expect(queue[0]?.content).toContain("Unit");
      const second = (await open()).questions[0]!;
      fence = "private:2";
      await expect(
        executeAttentionCommand(
          h.deps,
          id,
          { ...answer, id: second.id },
          owner,
          human,
        ),
      ).rejects.toThrow(/assignment changed/);
      expect(
        threadAttentionSnapshot(h.deps, undefined, true).questions,
      ).toHaveLength(0);
      current = false;
      await expect(
        executeAttentionCommand(
          h.deps,
          id,
          { ...answer, id: second.id },
          owner,
          human,
        ),
      ).rejects.toThrow(/assignment changed/);
      expect(
        listQueuedThreadMessages(h.db, id, { includeClaimed: true }),
      ).toHaveLength(1);
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(
        threadAttentionSnapshot(h.deps, undefined, true).questions,
      ).toHaveLength(0);
    },
  );
});
