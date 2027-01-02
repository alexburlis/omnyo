import {
  getThread,
  listUnarchivedAssignedChildThreads,
  setPluginSettingsValues,
} from "@omnyo/db";
import {
  encodeClientTurnRequestIdNumber,
  turnScope,
  type ToolCallResponse,
} from "@omnyo/domain";
import { describe, expect, it } from "vitest";
import { installFakeGitWorktreeProvider } from "../helpers/environment-provider.js";
import {
  internalAuthHeaders,
  waitForQueuedCommand,
  reportQueuedCommandSuccess,
  listQueuedThreadCommands,
} from "../helpers/commands.js";
import {
  seedEvent,
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

async function fixture(h: TestAppHarness) {
  const guide = await h.pluginService.install("builtin:omnyo-guide", {
    kind: "root",
  });

  expect(guide.status, guide.statusDetail ?? "").toBe("running");
  const { session } = seedHostSession(h.deps);
  const { project } = seedProjectWithSource(h.deps, { hostId: session.hostId });

  const env = seedEnvironment(h.deps, {
    hostId: session.hostId,
    projectId: project.id,
  });

  const parent = seedThread(h.deps, {
    projectId: project.id,
    environmentId: env.id,
    providerId: "codex",
    status: "active",
  });

  const context = {
    threadId: parent.id,
    environmentId: env.id,
    providerThreadId: "provider-parent",
  };

  seedThreadRuntimeState(h.deps, {
    ...context,
    inputText: "Check links and measure performance",
    permissionMode: "accept-edits",
  });
  seedTurnStarted(h.deps, { ...context, turnId: "turn-parent" });
  seedEvent(h.deps, {
    ...context,
    sequence: 4,
    type: "turn/input/accepted",
    scope: turnScope("turn-parent"),
    data: {
      clientRequestId: encodeClientTurnRequestIdNumber({ value: 1 }),
      providerThreadId: context.providerThreadId,
    },
  });

  const call = async (
    args: unknown,
    callId = "first",
    turnId = "turn-parent",
  ) => {
    const response = await h.app.request("/internal/session/tool-call", {
      method: "POST",
      headers: internalAuthHeaders(h),
      body: JSON.stringify({
        sessionId: session.id,
        threadId: parent.id,
        providerThreadId: context.providerThreadId,
        turnId,
        callId,
        tool: "parallel_tasks",
        arguments: args,
      }),
    });

    const body = (await response.json()) as ToolCallResponse;
    expect(response.status, JSON.stringify(body)).toBe(200);

    return body;
  };

  const children = () =>
    listUnarchivedAssignedChildThreads(h.db, { parentThreadId: parent.id });

  return { call, children, parent };
}

const links = { tasks: [{ goal: "Check broken links", mode: "inspect" }] };

describe("parallel tasks", () => {
  it("binds a batch to its source, preserves the receipt across retries and limits concurrent admissions", async () => {
    await withTestHarness(async (h) => {
      const { call, parent, children } = await fixture(h);
      const reply = await call(links);
      expect(reply, JSON.stringify(reply)).toMatchObject({ success: true });
      const [first] = children();
      expect(first).toMatchObject({
        parentThreadId: parent.id,
        launchedByThreadId: parent.id,
        lifecycleOwnerThreadId: parent.id,
        environmentId: parent.environmentId,
        originPluginId: "omnyo-guide",
        providerId: parent.providerId,
      });
      expect((await call(links)).success).toBe(true);
      expect(children()).toHaveLength(1);
      expect(
        (await call({ tasks: [{ goal: "Different goal" }] })).success,
      ).toBe(false);
      setPluginSettingsValues(h.db, "omnyo-guide", {
        parallelTaskLimit: JSON.stringify("1"),
      });

      const overLimit = await call(
        { tasks: [{ goal: "Extra task" }] },
        "limit",
      );

      expect(overLimit.success).toBe(false);
      expect(JSON.stringify(overLimit.contentItems)).toContain("limit reached");
      setPluginSettingsValues(h.db, "omnyo-guide", {
        parallelTaskLimit: JSON.stringify("3"),
      });

      const results = await Promise.all(
        ["Check page speed", "Verify checkout", "Review copy"].map((goal, i) =>
          call({ tasks: [{ goal }] }, String(i)),
        ),
      );

      expect(results.filter((x) => x.success)).toHaveLength(2);
      expect(children()).toHaveLength(3);
      expect(JSON.stringify(await call({ action: "list" }))).toContain(
        first!.id,
      );
      expect(
        (await call({ action: "stop", taskId: parent.id }, "stop")).success,
      ).toBe(false);
      expect(getThread(h.db, parent.id)?.status).toBe("active");
    });
  });
  it("reports failed isolation separately and never retries an edit in the parent", async () => {
    await withTestHarness(async (h) => {
      const { call, children } = await fixture(h);

      const response = await call({
        tasks: [
          { goal: "Fix trial button", mode: "edit" },
          { goal: "Trace page speed" },
        ],
      });

      expect(response.success).toBe(false);
      expect(JSON.stringify(response.contentItems)).toContain("git-worktree");
      expect(children().map((row) => row.title)).toEqual(["Trace page speed"]);
    });
  });
  it("asks the worktree provider for an isolated edit and shares inspection context", async () => {
    await withTestHarness(async (h) => {
      const { call, parent, children } = await fixture(h);
      const provider = installFakeGitWorktreeProvider();

      const response = await call({
        tasks: [
          {
            goal: "Fix trial button",
            mode: "edit",
            context: "Keep current pricing",
          },
          { goal: "Trace page speed" },
        ],
      });

      expect(response, JSON.stringify(response)).toMatchObject({
        success: true,
      });
      const rows = children();
      expect(rows).toHaveLength(2);
      const edit = rows.find((row) => row.title === "Fix trial button");
      expect(edit).toBeDefined();
      expect(edit?.environmentId).not.toEqual(parent.environmentId);
      await provider.waitForProvision();
      expect(
        rows.find((row) => row.title === "Trace page speed")?.environmentId,
      ).toBe(parent.environmentId);
    });
  });
  it("steers and stops only the selected active worker", async () => {
    await withTestHarness(async (h) => {
      const { call, parent } = await fixture(h);

      const child = seedThread(h.deps, {
        projectId: parent.projectId,
        environmentId: parent.environmentId,
        parentThreadId: parent.id,
        lifecycleOwnerThreadId: parent.id,
        launchedByThreadId: parent.id,
        originPluginId: "omnyo-guide",
        status: "active",
      });

      const context = {
        threadId: child.id,
        environmentId: parent.environmentId!,
        providerThreadId: "provider-worker",
      };

      seedThreadRuntimeState(h.deps, context);
      seedTurnStarted(h.deps, { ...context, turnId: "turn-worker" });

      const steer = {
        action: "steer",
        taskId: child.id,
        message: "Measure mobile too",
      };

      const response = await call(steer, "steer");
      expect(response, JSON.stringify(response)).toMatchObject({
        success: true,
      });
      expect(
        listQueuedThreadCommands(h, "turn.submit", child.id),
      ).toMatchObject([
        {
          target: { expectedTurnId: "turn-worker" },
          input: [
            { type: "text", text: expect.stringContaining(steer.message) },
          ],
        },
      ]);
      const stopping = call({ action: "stop", taskId: child.id }, "stop");

      const interrupt = await waitForQueuedCommand(
        h,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === child.id &&
          command.intent === "interrupt",
      );

      await reportQueuedCommandSuccess(h, interrupt, {
        providerCheckpointId: null,
      });
      expect(await stopping).toMatchObject({ success: true });
      expect(getThread(h.db, child.id)?.status).toBe("idle");
      expect(listQueuedThreadCommands(h, "thread.stop", parent.id)).toEqual([]);
      expect(getThread(h.db, parent.id)?.status).toBe("active");
    });
  });
  it("rejects stale turns, unrelated messages, invalid goals and disabled work", async () => {
    await withTestHarness(async (h) => {
      const { call, children } = await fixture(h);
      expect((await call(links, "stale", "wrong")).success).toBe(false);
      expect(
        (
          await call({
            action: "steer",
            taskId: "unrelated",
            message: "change plans",
          })
        ).success,
      ).toBe(false);
      expect((await call({ tasks: [{ goal: " " }] })).success).toBe(false);
      setPluginSettingsValues(h.db, "omnyo-guide", {
        parallelTaskLimit: JSON.stringify("0"),
      });
      expect((await call(links)).success).toBe(false);
      expect(children()).toEqual([]);
    });
  });
});
