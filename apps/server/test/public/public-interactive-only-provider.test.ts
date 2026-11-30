import { listQueuedThreadMessages } from "@omnyo/db";
import {
  INBOX_CALLER_AUTOMATION_HEADER,
  INBOX_CALLER_PLUGIN_HEADER,
  INBOX_CALLER_THREAD_HEADER,
} from "@omnyo/domain";
import { describe, expect, it } from "vitest";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { dispatchWake, registerWait } from "../../src/services/inbox/waits.js";
import { OWNER_ACTOR } from "../../src/services/inbox/actor.js";
import { queueParentSystemMessage } from "../../src/services/threads/parent-system-messages.js";

async function seedWorkspace(harness: TestAppHarness) {
  expect(
    harness.deps.providerRegistry.isInteractiveOnly("acp-antigravity"),
  ).toBe(true);
  const { host } = seedHostSession(harness.deps);
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });

  const environment = seedEnvironment(harness.deps, {
    projectId: project.id,
    hostId: host.id,
    status: "ready",
  });

  const parentThread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    providerId: "codex",
    status: "idle",
  });

  const agyThread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    providerId: "acp-antigravity",
    status: "idle",
  });

  return { host, project, environment, parentThread, agyThread };
}

describe("public interactive-only provider enforcement", () => {
  it("blocks automated thread creation vectors with 403 while allowing direct owner and normal providers", async () => {
    await withTestHarness(async (harness) => {
      const { environment, project, parentThread } =
        await seedWorkspace(harness);

      const baseBody = {
        origin: "app",
        projectId: project.id,
        environment: { type: "reuse", environmentId: environment.id },
        providerId: "acp-antigravity",
        model: "gemini-3.1-pro-high",
        input: [{ type: "text", text: "hello" }],
      };

      const threadCallerRes = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [INBOX_CALLER_THREAD_HEADER]: parentThread.id,
        },
        body: JSON.stringify(baseBody),
      });

      expect(threadCallerRes.status).toBe(403);
      expect(await readJson(threadCallerRes)).toMatchObject({
        code: "interactive_only_provider",
      });

      const automationCallerRes = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [INBOX_CALLER_AUTOMATION_HEADER]: "auto_1",
        },
        body: JSON.stringify(baseBody),
      });

      expect(automationCallerRes.status).toBe(403);

      const pluginCallerRes = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [INBOX_CALLER_PLUGIN_HEADER]: "workflows",
        },
        body: JSON.stringify(baseBody),
      });

      expect(pluginCallerRes.status).toBe(403);

      const parentThreadRes = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...baseBody,
          parentThreadId: parentThread.id,
        }),
      });

      expect(parentThreadRes.status).toBe(403);

      const sendAtRes = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...baseBody,
          sendAt: Date.now() + 60_000,
        }),
      });

      expect(sendAtRes.status).toBe(403);

      const ownerDirectRes = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(baseBody),
      });

      expect(ownerDirectRes.status).toBe(201);

      const normalDelegatedRes = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [INBOX_CALLER_THREAD_HEADER]: parentThread.id,
        },
        body: JSON.stringify({
          ...baseBody,
          providerId: "codex",
          model: "gpt-5",
          parentThreadId: parentThread.id,
        }),
      });

      expect(normalDelegatedRes.status).toBe(201);
    });
  });

  it("blocks PATCH parent attachment, non-owner sends/queues/waits, retries, and auto-wakes", async () => {
    await withTestHarness(async (harness) => {
      const { agyThread, parentThread } = await seedWorkspace(harness);

      const attachParentRes = await harness.app.request(
        `/api/v1/threads/${agyThread.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ parentThreadId: parentThread.id }),
        },
      );

      expect(attachParentRes.status).toBe(403);
      expect(await readJson(attachParentRes)).toMatchObject({
        code: "interactive_only_provider",
      });

      const sendBody = {
        mode: "steer",
        input: [{ type: "text", text: "follow up" }],
      };

      const queueBody = {
        input: [{ type: "text", text: "follow up" }],
        model: "gemini-3.1-pro-high",
      };

      const sendAtRes = await harness.app.request(
        `/api/v1/threads/${agyThread.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...sendBody, sendAt: Date.now() + 60_000 }),
        },
      );

      expect(sendAtRes.status).toBe(403);

      const selfCheckRes = await harness.app.request(
        `/api/v1/threads/${agyThread.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [INBOX_CALLER_THREAD_HEADER]: agyThread.id,
          },
          body: JSON.stringify({ ...sendBody, sendAt: Date.now() + 60_000 }),
        },
      );

      expect(selfCheckRes.status).toBe(403);

      const tellRes = await harness.app.request(
        `/api/v1/threads/${agyThread.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [INBOX_CALLER_THREAD_HEADER]: parentThread.id,
          },
          body: JSON.stringify({
            ...sendBody,
            senderThreadId: parentThread.id,
          }),
        },
      );

      expect(tellRes.status).toBe(403);

      const pluginSendRes = await harness.app.request(
        `/api/v1/threads/${agyThread.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [INBOX_CALLER_PLUGIN_HEADER]: "tasks",
          },
          body: JSON.stringify(sendBody),
        },
      );

      expect(pluginSendRes.status).toBe(403);

      const pluginQueueRes = await harness.app.request(
        `/api/v1/threads/${agyThread.id}/queued-messages`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [INBOX_CALLER_PLUGIN_HEADER]: "smart-queues",
          },
          body: JSON.stringify(queueBody),
        },
      );

      expect(pluginQueueRes.status).toBe(403);

      const ownerQueueRes = await harness.app.request(
        `/api/v1/threads/${agyThread.id}/queued-messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(queueBody),
        },
      );

      expect(ownerQueueRes.status).toBe(201);
      expect(listQueuedThreadMessages(harness.db, agyThread.id)).toHaveLength(
        1,
      );

      const waitRes = await harness.app.request(
        `/api/v1/threads/${agyThread.id}/waits`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            key: "wait_key",
            for: "something external",
            chats: [],
            events: ["external.event"],
          }),
        },
      );

      expect(waitRes.status).toBe(403);

      const seededWait = registerWait(
        harness.db,
        {
          threadId: agyThread.id,
          key: "legacy-wait",
          forText: "legacy wait",
          chats: [],
          events: [],
          check: { what: "legacy wait", at: Date.now() + 60_000 },
          report: null,
          readiness: "all",
          by: null,
          resume: null,
          after: null,
        },
        OWNER_ACTOR,
        Date.now(),
      );

      expect(
        await dispatchWake(harness.deps, {
          waitId: seededWait.wait.id,
          phase: "resume",
          now: Date.now(),
        }),
      ).toBe(false);

      expect(
        await queueParentSystemMessage(harness.deps, {
          parentThreadId: agyThread.id,
          input: [{ type: "text", text: "child finished", mentions: [] }],
          systemMessageKind: "child-completed",
          systemMessageSubject: {
            kind: "thread",
            threadId: parentThread.id,
            threadName: "Parent",
          },
        }),
      ).toBe(false);

      const agyErrorThread = seedThread(harness.deps, {
        projectId: agyThread.projectId,
        environmentId: agyThread.environmentId,
        providerId: "acp-antigravity",
        status: "error",
      });

      const pluginRetryRes = await harness.app.request(
        `/api/v1/threads/${agyErrorThread.id}/retry`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [INBOX_CALLER_PLUGIN_HEADER]: "provider-retry",
          },
          body: JSON.stringify({ sendAt: Date.now() + 60_000 }),
        },
      );

      expect(pluginRetryRes.status).toBe(403);

      const pluginContinueRes = await harness.app.request(
        `/api/v1/threads/${agyErrorThread.id}/continue`,
        {
          method: "POST",
          headers: {
            [INBOX_CALLER_PLUGIN_HEADER]: "provider-retry",
          },
        },
      );

      expect(pluginContinueRes.status).toBe(403);

      const ownerSendAtRetryRes = await harness.app.request(
        `/api/v1/threads/${agyErrorThread.id}/retry`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sendAt: Date.now() + 60_000 }),
        },
      );

      expect(ownerSendAtRetryRes.status).toBe(403);

      const ownerManualRetryRes = await harness.app.request(
        `/api/v1/threads/${agyErrorThread.id}/retry`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sendAt: null }),
        },
      );

      expect(ownerManualRetryRes.status).toBe(409);
      expect(ownerManualRetryRes.status).not.toBe(403);
    });
  });
});
