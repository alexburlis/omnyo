import { listQueuedThreadMessages, threadIdleMoves } from "@omnyo/db";
import {
  IDEMPOTENCY_KEY_HEADER,
  sendMessageResponseSchema,
} from "@omnyo/server-contract";
import { describe, expect, it, vi } from "vitest";
import { SendReplay } from "../../src/routes/threads/send-replay.js";
import { listQueuedThreadCommands } from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function seedIdleThread(harness: TestAppHarness, value: string) {
  const { host } = seedHostSession(harness.deps, {
    id: `host-send-idempotency-${value}`,
  });

  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: `/tmp/send-idempotency-${value}`,
  });

  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: `/tmp/send-idempotency-${value}`,
    status: "ready",
  });

  const thread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    status: "idle",
  });

  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    providerThreadId: `provider-send-idempotency-${value}`,
    threadId: thread.id,
  });

  return thread;
}

async function sendFollowUp(
  harness: TestAppHarness,
  threadId: string,
  headers: Record<string, string>,
  text = "Run the tests",
): Promise<Response> {
  return harness.app.request(`/api/v1/threads/${threadId}/send`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({
      input: textInput(text),
      mode: "queue-if-active",
      model: "gpt-5",
      permissionMode: "full",
      reasoningLevel: "medium",
      serviceTier: "default",
    }),
  });
}

async function readSendResponse(response: Response) {
  expect(response.status).toBe(200);

  return sendMessageResponseSchema.parse(await readJson(response));
}

describe("send idempotency", () => {
  it("answers a re-sent Send with the first response instead of queueing a copy", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedIdleThread(harness, "sequential");
      const headers = { [IDEMPOTENCY_KEY_HEADER]: "tap-1" };

      const first = await readSendResponse(
        await sendFollowUp(harness, thread.id, headers),
      );

      const resent = await readSendResponse(
        await sendFollowUp(harness, thread.id, headers),
      );

      expect(first).toMatchObject({ delivery: "sent" });
      expect(resent).toEqual(first);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(1);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);

      const conflict = await sendFollowUp(
        harness,
        thread.id,
        headers,
        "Changed prompt",
      );

      expect(conflict.status).toBe(409);
      await expect(readJson(conflict)).resolves.toMatchObject({
        code: "idempotency_key_conflict",
      });

      const nextTap = await readSendResponse(
        await sendFollowUp(harness, thread.id, {
          [IDEMPOTENCY_KEY_HEADER]: "tap-2",
        }),
      );

      expect(nextTap).toMatchObject({ delivery: "queued" });

      const replay = await readSendResponse(
        await sendFollowUp(harness, thread.id, {
          [IDEMPOTENCY_KEY_HEADER]: "tap-2",
        }),
      );

      expect(replay).toEqual(nextTap);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(1);

      const legacy = await readSendResponse(
        await sendFollowUp(harness, thread.id, {}),
      );

      expect(legacy).toEqual(nextTap);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(1);

      await readSendResponse(
        await sendFollowUp(harness, thread.id, {}, "A different follow-up"),
      );
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(2);
    });
  });

  it("replays an accepted send during a move but refuses new sends", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedIdleThread(harness, "move");
      const headers = { [IDEMPOTENCY_KEY_HEADER]: "sent-before-move" };

      const first = await readSendResponse(
        await sendFollowUp(harness, thread.id, headers),
      );

      harness.db
        .insert(threadIdleMoves)
        .values({
          threadId: thread.id,
          moveId: "move",
          targetHostId: "host-send-idempotency-move",
          status: "preparing",
          request: "[]",
          createdAt: Date.now(),
        })
        .run();
      expect(
        await readSendResponse(await sendFollowUp(harness, thread.id, headers)),
      ).toEqual(first);
      expect(
        (
          await sendFollowUp(harness, thread.id, {
            [IDEMPOTENCY_KEY_HEADER]: "new-during-move",
          })
        ).status,
      ).toBe(409);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(1);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
    });
  });

  it("holds a re-send that arrives while the first attempt is still running", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedIdleThread(harness, "concurrent");
      const headers = { [IDEMPOTENCY_KEY_HEADER]: "tap-1" };

      const [first, resent] = await Promise.all([
        sendFollowUp(harness, thread.id, headers).then(readSendResponse),
        sendFollowUp(harness, thread.id, headers).then(readSendResponse),
      ]);

      expect(first).toMatchObject({ delivery: "sent" });
      expect(resent).toEqual(first);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(1);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
    });
  });
});

describe("send replay window", () => {
  const identity = {
    userId: "alice",
    ownerUserId: "alice",
    threadId: "thread",
    actor: { kind: "owner" },
    key: "key",
  } as const;

  it("isolates receipts by principal, owner, thread and verified actor", async () => {
    const replay = new SendReplay();
    const send = vi.fn(async () => ({ ok: true, delivery: "sent" }) as const);

    const identities = [
      identity,
      { ...identity, userId: "bob" },
      { ...identity, ownerUserId: "bob" },
      { ...identity, threadId: "other" },
      { ...identity, actor: { kind: "plugin", pluginId: "test" } },
      {
        ...identity,
        actor: { kind: "automation", automationId: "daily", runId: "a" },
      },
      {
        ...identity,
        actor: { kind: "automation", automationId: "daily", runId: "b" },
      },
    ] as const;

    for (const caller of identities) {
      await replay.run(caller, "payload", send);
      await replay.run(caller, "payload", send);
    }

    expect(send).toHaveBeenCalledTimes(identities.length);
  });

  it("keeps a receipt past a client timeout and expires it while idle", async () => {
    vi.useFakeTimers();

    try {
      const replay = new SendReplay();
      const send = vi.fn(async () => ({ ok: true, delivery: "sent" }) as const);
      await replay.run(identity, "payload", send);
      vi.advanceTimersByTime(75_001);
      await replay.run(identity, "payload", send);
      expect(send).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(45_000);
      expect(vi.getTimerCount()).toBe(0);
      await replay.run(identity, "payload", send);
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not submit again if a response exceeds the memory budget", async () => {
    const replay = new SendReplay();

    const large = vi.fn(
      async () =>
        ({
          ok: true,
          delivery: "waiting",
          waitId: "w".repeat(4 * 1024 * 1024),
        }) as const,
    );

    await replay.run(identity, "payload", large);
    await expect(replay.run(identity, "payload", large)).rejects.toMatchObject({
      status: 409,
      body: { code: "send_already_accepted" },
    });
    expect(large).toHaveBeenCalledOnce();
    const send = vi.fn(async () => ({ ok: true, delivery: "sent" }) as const);
    await replay.run({ ...identity, key: "small" }, "payload", send);
    await replay.run({ ...identity, key: "small" }, "payload", send);
    expect(send).toHaveBeenCalledOnce();
  });

  it("forgets failed sends immediately", async () => {
    const replay = new SendReplay();

    const send = vi
      .fn(async () => ({ ok: true, delivery: "sent" }) as const)
      .mockRejectedValueOnce(new Error("not accepted"));

    await expect(replay.run(identity, "payload", send)).rejects.toThrow(
      "not accepted",
    );
    await replay.run(identity, "payload", send);
    await replay.run(identity, "payload", send);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
