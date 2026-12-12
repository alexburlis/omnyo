import {
  listQueuedThreadMessages,
  upsertProjectExecutionDefaults,
} from "@omnyo/db";
import {
  INBOX_CALLER_AUTOMATION_HEADER,
  INBOX_CALLER_PLUGIN_HEADER,
  INBOX_CALLER_THREAD_HEADER,
  threadWorkSummarySchema,
} from "@omnyo/domain";
import { describe, expect, it, vi } from "vitest";
import { PLUGIN_RPC_CALLER_HEADER } from "../../src/services/plugins/plugin-rpc-caller.js";
import { availableModelFixture } from "../helpers/available-models.js";
import { registerProviderHostRpcResponder } from "../helpers/host-rpc.js";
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
  vi.spyOn(
    harness.deps.providerRegistry,
    "isInteractiveOnly",
  ).mockImplementation((id) => id === "acp-antigravity");
  const { host, session } = seedHostSession(harness.deps);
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

  return { host, session, project, environment, parentThread, agyThread };
}

describe("public interactive-only provider enforcement", () => {
  it("allows delegated work with the shipped Antigravity registration", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        projectId: project.id,
        hostId: host.id,
        status: "ready",
      });

      const parent = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "idle",
      });

      expect(
        harness.deps.providerRegistry.isInteractiveOnly("acp-antigravity"),
      ).toBe(false);

      const response = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [INBOX_CALLER_THREAD_HEADER]: parent.id,
        },
        body: JSON.stringify({
          origin: "app",
          projectId: project.id,
          environment: { type: "reuse", environmentId: environment.id },
          providerId: "acp-antigravity",
          model: "gemini-3.1-pro-high",
          parentThreadId: parent.id,
          input: [{ type: "text", text: "hello" }],
        }),
      });

      expect(response.status).toBe(201);
    });
  });

  it("blocks work on a legacy wait that cannot wake an interactive-only chat", async () => {
    await withTestHarness(async (harness) => {
      const { agyThread, parentThread } = await seedWorkspace(harness);
      const now = Date.now();

      for (const thread of [agyThread, parentThread]) {
        const { wait } = registerWait(
          harness.db,
          {
            threadId: thread.id,
            key: "legacy-check",
            forText: "Build completion",
            chats: [],
            events: [],
            check: { what: "Build completion", at: now + 60_000 },
            report: null,
            readiness: "all",
            by: null,
            resume: null,
            after: null,
          },
          OWNER_ACTOR,
          now,
        );

        const response = await harness.app.request(
          `/api/v1/threads/${thread.id}/work`,
        );

        expect(response.status).toBe(200);
        const work = threadWorkSummarySchema.parse(await response.json());
        expect(work.primary.label).toBe(
          thread.id === agyThread.id ? "blocked" : "waiting",
        );

        const detail = await harness.app.request(
          `/api/v1/threads/${thread.id}`,
        );

        expect(detail.status).toBe(200);
        expect(await readJson(detail)).toMatchObject({
          work: { primary: work.primary },
        });
        expect(work.waits.map(({ id }) => id)).toEqual([wait.id]);
        expect(work.archive.eligible).toBe(false);

        if (thread.id === agyThread.id) {
          expect(work.nextActors.map(({ kind }) => kind)).toEqual(["user"]);
        }
      }
    });
  });

  it("requires manual follow-up when an interactive-only chat has an assessed dependency", async () => {
    await withTestHarness(async (harness) => {
      const { agyThread, parentThread } = await seedWorkspace(harness);

      for (const thread of [agyThread, parentThread]) {
        const path = `/api/v1/threads/${thread.id}/work`;

        const before = threadWorkSummarySchema.parse(
          await readJson(await harness.app.request(path)),
        );

        const response = await harness.app.request(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            pluginId: "composer-predictions",
            contribution: {
              kind: "assessment",
              assessment: {
                basis: before.basis,
                contractVersion: 1,
                availability: "available",
                reason: "The build is still running.",
                sourceSeq: null,
                text: null,
                noSuggestionReason: null,
                waitingOn: "build completion",
                archiveReady: false,
              },
            },
          }),
        });

        expect(response.status).toBe(200);

        const work = threadWorkSummarySchema.parse(
          await readJson(await harness.app.request(path)),
        );

        if (thread.id === agyThread.id) {
          expect(work.primary.label).toBe("blocked");
          expect(work.nextActors.map(({ kind }) => kind)).toEqual(["user"]);
          expect(work.archive.eligible).toBe(false);
        } else {
          expect(work.primary.label).toBe("external");
        }
      }
    });
  });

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

      const callbackRes = await harness.app.request(
        `/api/v1/threads/${agyThread.id}/attention`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [INBOX_CALLER_THREAD_HEADER]: agyThread.id,
          },
          body: JSON.stringify({
            action: "wait",
            sourceThreadId: parentThread.id,
            reason: "the result",
          }),
        },
      );

      expect(callbackRes.status).toBe(403);
      expect(await readJson(callbackRes)).toMatchObject({
        code: "interactive_only_provider",
      });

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

  it("falls back from interactive-only project defaults when plugin callers omit providerId while still rejecting explicit interactive-only requests", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, environment, project } =
        await seedWorkspace(harness);

      vi.spyOn(harness.pluginService, "resolveRpcCaller").mockImplementation(
        (token) =>
          token === "verified-sm-token"
            ? {
                ok: true,
                caller: { kind: "plugin", pluginId: "state-machines" },
              }
            : { ok: false },
      );

      registerProviderHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        restoreCommandCaptureAfterResponse: true,
        modelsByProviderId: {
          codex: {
            models: [
              availableModelFixture({
                model: "gpt-5",
                isDefault: true,
              }),
            ],
            selectedOnlyModels: [],
          },
        },
      });

      upsertProjectExecutionDefaults(harness.db, {
        projectId: project.id,
        providerId: "acp-antigravity",
        model: "gemini-3.1-pro-high",
        reasoningLevel: "high",
        permissionMode: "full",
        serviceTier: "default",
      });

      const pluginDefaultRes = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [PLUGIN_RPC_CALLER_HEADER]: "verified-sm-token",
          [INBOX_CALLER_PLUGIN_HEADER]: "state-machines",
        },
        body: JSON.stringify({
          origin: "app",
          projectId: project.id,
          environment: { type: "reuse", environmentId: environment.id },
          input: [{ type: "text", text: "home" }],
        }),
      });

      const created = (await readJson(pluginDefaultRes)) as {
        providerId?: string;
        code?: string;
        message?: string;
      };

      expect({ status: pluginDefaultRes.status, body: created }).toMatchObject({
        status: 201,
        body: { providerId: "codex" },
      });

      const explicitPluginRes = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [PLUGIN_RPC_CALLER_HEADER]: "verified-sm-token",
          [INBOX_CALLER_PLUGIN_HEADER]: "state-machines",
        },
        body: JSON.stringify({
          origin: "app",
          projectId: project.id,
          environment: { type: "reuse", environmentId: environment.id },
          providerId: "acp-antigravity",
          model: "gemini-3.1-pro-high",
          input: [{ type: "text", text: "home" }],
        }),
      });

      expect(explicitPluginRes.status).toBe(403);
      expect(await readJson(explicitPluginRes)).toMatchObject({
        code: "interactive_only_provider",
      });
    });
  });
});
