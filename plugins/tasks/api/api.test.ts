import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  createCleanupStack,
  createFakePluginHost,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cliActor } from "../access";
import { OWNER, TEAM, asUser } from "../test-fixtures";
import { registerAttachments } from "../attachments";
import { attachmentDownloadUrl } from "../shared/attachments";
import { tasksRpcContract } from "../shared/contract";
import { createComment, createStore, registerTasksApi } from ".";

const cleanups = createCleanupStack();

afterEach(async () => {
  await cleanups.run();
});

function createApiHost(
  options: Omit<
    NonNullable<Parameters<typeof createFakePluginHost>[0]>,
    "pluginId"
  > = {},
) {
  const host = createFakePluginHost({ pluginId: "tasks", ...options });
  cleanups.add(() => host.harness.dispose());
  host.harness.behavior.experimental_setTeamMembers(TEAM);

  const store = createStore(host.api);
  registerTasksApi(host.api, store);

  return { ...host, store };
}

describe("Tasks RPC domain API", () => {
  it.each(["get", "send"])(
    "returns and publishes a persisted comment while notification %s is blocked",
    async (blockedOperation) => {
      let releaseDelivery = () => {};

      const deliveryGate = new Promise<void>((resolve) => {
        releaseDelivery = resolve;
      });

      const { api, harness } = createFakePluginHost({
        pluginId: "tasks",
        sdk: {
          threads: {
            get: async ({ threadId }) => {
              if (blockedOperation === "get") await deliveryGate;

              return makeThreadResponse({ id: threadId, status: "active" });
            },
            send: async () => {
              if (blockedOperation === "send") await deliveryGate;
            },
          },
        },
      });

      const store = createStore(api);
      registerTasksApi(api, store);

      const project = store.tasks.createProject({
        name: "Delivery gate",
        prefix: "GATE",
        color: "blue",
      });

      const task = store.tasks.createTask({
        projectId: project.id,
        title: "Persist before delivery",
      });

      store.tasks.createComment({
        taskId: task.id,
        kind: "agent",
        authorName: "Worker",
        threadId: "thr_delivery_gate",
        body: "Prior reply",
      });
      let responseReturned = false;

      const response = asUser(harness, OWNER)
        .call("createComment", {
          taskId: task.id,
          body: "New context",
          notify: true,
        })
        .then((result) => {
          responseReturned = true;

          return tasksRpcContract.createComment.output.parse(result);
        });

      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(store.tasks.listComments(task.id)).toHaveLength(2);
        expect(responseReturned).toBe(true);
        const { comment } = await response;
        expect(comment.notifiedCount).toBe(0);
        expect(harness.realtimeSignals).toEqual([
          {
            channel: "comments:changed",
            payload: { taskId: task.id },
            userIds: [OWNER.userId],
          },
        ]);
        releaseDelivery();
        await expect
          .poll(() => store.tasks.getComment(comment.id)?.notifiedCount)
          .toBe(1);
        expect(harness.realtimeSignals).toEqual([
          {
            channel: "comments:changed",
            payload: { taskId: task.id },
            userIds: [OWNER.userId],
          },
          {
            channel: "comments:changed",
            payload: { taskId: task.id },
            userIds: [OWNER.userId],
          },
        ]);
      } finally {
        releaseDelivery();
        await response;
      }
    },
  );

  it("keeps a saved comment when background notification fails", async () => {
    const { api, harness } = createFakePluginHost({
      pluginId: "tasks",
      sdk: {
        threads: {
          get: async ({ threadId }) => makeThreadResponse({ id: threadId }),
          send: async () => {
            throw new Error("Delivery unavailable");
          },
        },
      },
    });

    try {
      const store = createStore(api);
      registerTasksApi(api, store);

      const project = store.tasks.createProject({
        name: "Failed delivery",
        prefix: "FAIL",
        color: "blue",
      });

      const task = store.tasks.createTask({
        projectId: project.id,
        title: "Keep the comment",
      });

      store.tasks.createComment({
        taskId: task.id,
        kind: "agent",
        authorName: "Worker",
        threadId: "thr_failed_delivery",
        body: "Prior reply",
      });

      const { comment } = await asUser(harness, OWNER).callParsed(
        "createComment",
        {
          taskId: task.id,
          body: "New context",
          notify: true,
        },
        { schema: tasksRpcContract.createComment.output },
      );

      expect(comment.notifiedCount).toBe(0);
      await expect.poll(() => harness.realtimeSignals.length).toBe(2);
      expect(store.tasks.getComment(comment.id)).toMatchObject({
        body: "New context",
        notifiedCount: 0,
      });
      expect(harness.logEntries).toContainEqual({
        level: "warn",
        message: expect.stringContaining("Delivery unavailable"),
      });
    } finally {
    }
  });

  it("deletes through the typed RPC policy and rejects saved-description references", async () => {
    const { api, harness } = createFakePluginHost({ pluginId: "tasks" });
    const store = createStore(api);
    registerAttachments(api, store.tasks);
    registerTasksApi(api, store);

    const project = store.tasks.createProject({
      name: "Attachments",
      prefix: "ATT",
      color: "blue",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Referenced image",
    });

    const uploaded = await asUser(harness, OWNER).fetch(
      "POST",
      `/attachments/upload?taskId=${task.id}&fileName=diagram.png&mime=image%2Fpng`,
      { body: "image", headers: { "content-type": "image/png" } },
    );

    const { attachmentId } = (await uploaded.json()) as {
      attachmentId: string;
    };

    store.tasks.updateTask(task.id, {
      description: `![diagram](${attachmentDownloadUrl(attachmentId)})`,
    });
    const signalsBeforeConflict = harness.realtimeSignals.length;

    const conflict = await asUser(harness, OWNER).callParsed(
      "deleteAttachment",
      { attachmentId },
      { schema: tasksRpcContract.deleteAttachment.output },
    );

    expect(conflict).toEqual({
      ok: false,
      error: {
        code: "attachment_referenced",
        message:
          'Attachment "diagram.png" is used in the task description. Remove it from the description before deleting the attachment.',
      },
    });
    expect(store.tasks.getAttachment(attachmentId)).toBeDefined();
    expect(harness.realtimeSignals).toHaveLength(signalsBeforeConflict);

    const deleted = await asUser(harness, OWNER).callParsed(
      "deleteAttachment",
      {
        attachmentId,
        removeDescriptionReferences: true,
      },
      { schema: tasksRpcContract.deleteAttachment.output },
    );

    expect(deleted).toMatchObject({
      ok: true,
      deleted: true,
      attachment: { id: attachmentId },
    });
    expect(store.tasks.getAttachment(attachmentId)).toBeUndefined();
    expect(store.tasks.getTask(task.id)?.description).toBe("");
    expect(harness.realtimeSignals.at(-1)).toEqual({
      userIds: [OWNER.userId],
      channel: "tasks:changed",
      payload: { taskId: task.id, projectId: project.id },
    });

    await expect(
      asUser(harness, OWNER).call("deleteAttachment", { attachmentId }),
    ).resolves.toEqual({ ok: true, deleted: false, attachment: null });
  });

  it("persists one successful notification to the latest replying agent", async () => {
    const { api, harness } = createFakePluginHost({
      pluginId: "tasks",
      sdk: {
        threads: {
          get: async ({ threadId }) =>
            makeThreadResponse({ id: threadId, status: "active" }),
          send: async () => undefined,
        },
      },
    });

    const store = createStore(api);
    registerTasksApi(api, store);

    const project = store.tasks.createProject({
      name: "Notifications",
      prefix: "NTF",
      color: "blue",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Notify workers",
    });

    for (const [threadId, liveStatus] of [
      ["thr_one", "working"],
      ["thr_two", "working"],
      ["thr_done", "completed"],
    ] as const) {
      store.tasks.upsertTaskThread({
        taskId: task.id,
        threadId,
        presetName: "Default",
        title: threadId,
        liveStatus,
      });
    }

    store.tasks.createComment({
      taskId: task.id,
      kind: "agent",
      authorName: "First agent",
      threadId: "thr_one",
      body: "First reply",
    });
    store.tasks.createComment({
      taskId: task.id,
      kind: "agent",
      authorName: "Second agent",
      threadId: "thr_two",
      body: "Latest reply",
    });

    const result = await asUser(harness, OWNER).callParsed(
      "createComment",
      {
        taskId: task.id,
        body: "Keep both workers aligned.",
        notify: true,
      },
      { schema: tasksRpcContract.createComment.output },
    );

    expect(result.comment.notifiedCount).toBe(0);
    await expect
      .poll(() => store.tasks.getComment(result.comment.id)?.notifiedCount)
      .toBe(1);
    expect(harness.sdk.callsTo("threads.send")).toEqual([
      [expect.objectContaining({ threadId: "thr_two" })],
    ]);
    expect(harness.realtimeSignals.at(-1)).toEqual({
      userIds: [OWNER.userId],
      channel: "comments:changed",
      payload: { taskId: task.id },
    });
  });

  it("resolves the live thread title for agent comments and falls back otherwise", async () => {
    const { api, harness } = createFakePluginHost({
      pluginId: "tasks",
      sdk: {
        threads: {
          get: async ({ threadId }: { threadId: string }) => {
            if (threadId === "thr_titled") {
              return makeThreadResponse({
                id: threadId,
                title: "Fix the login bug",
              });
            }

            if (threadId === "thr_fallback_only") {
              return makeThreadResponse({
                id: threadId,
                title: null,
                titleFallback: "Untitled work",
              });
            }

            if (threadId === "thr_blank_title") {
              return makeThreadResponse({
                id: threadId,
                title: "   ",
                titleFallback: "Recovered fallback",
              });
            }

            if (threadId === "thr_side_chat") {
              return makeThreadResponse({
                id: threadId,
                title: "Internal side chat",
                originKind: "fork",
                originPluginId: "side-chat",
                visibility: "hidden",
              });
            }

            throw new Error("thread_not_found");
          },
        },
      },
    });

    const store = createStore(api);
    registerTasksApi(api, store);

    const project = store.tasks.createProject({
      name: "Notifications",
      prefix: "NTF",
      color: "blue",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Wire up comments",
    });

    store.tasks.createComment({
      taskId: task.id,
      kind: "agent",
      authorName: "agent (thr_titled)",
      threadId: "thr_titled",
      body: "Titled",
    });
    store.tasks.createComment({
      taskId: task.id,
      kind: "agent",
      authorName: "agent (thr_fallback_only)",
      threadId: "thr_fallback_only",
      body: "Fallback title",
    });
    store.tasks.createComment({
      taskId: task.id,
      kind: "agent",
      authorName: "agent (thr_blank_title)",
      threadId: "thr_blank_title",
      body: "Blank title",
    });
    store.tasks.createComment({
      taskId: task.id,
      kind: "agent",
      authorName: "agent (thr_side_chat)",
      threadId: "thr_side_chat",
      body: "Side chat",
    });
    store.tasks.createComment({
      taskId: task.id,
      kind: "agent",
      authorName: "agent (thr_missing)",
      threadId: "thr_missing",
      body: "Missing thread",
    });
    store.tasks.createComment({
      taskId: task.id,
      kind: "agent",
      authorName: "agent (legacy)",
      threadId: null,
      body: "Legacy",
    });
    store.tasks.createComment({
      taskId: task.id,
      kind: "user",
      authorName: "You",
      threadId: null,
      body: "Human note",
    });

    const result = await asUser(harness, OWNER).callParsed(
      "listComments",
      { taskId: task.id },
      { schema: tasksRpcContract.listComments.output },
    );

    const titleByBody = new Map(
      result.comments.map((comment) => [comment.body, comment.threadTitle]),
    );

    expect(titleByBody.get("Titled")).toBe("Fix the login bug");
    expect(titleByBody.get("Fallback title")).toBe("Untitled work");
    expect(titleByBody.get("Blank title")).toBe("Recovered fallback");
    expect(titleByBody.get("Side chat")).toBeNull();
    expect(titleByBody.get("Missing thread")).toBeNull();
    expect(titleByBody.get("Legacy")).toBeNull();
    expect(titleByBody.get("Human note")).toBeNull();
    expect(harness.sdk.callsTo("threads.get")).toHaveLength(5);
  });

  it("resolves the authoring provider badge for agent comments and falls back otherwise", async () => {
    const { api, harness } = createFakePluginHost({
      pluginId: "tasks",
      sdk: {
        threads: {
          get: async ({ threadId }: { threadId: string }) => {
            if (threadId === "thr_codex") {
              return makeThreadResponse({ id: threadId, providerId: "codex" });
            }

            if (threadId === "thr_custom") {
              return makeThreadResponse({
                id: threadId,
                providerId: "acp-custom",
              });
            }

            if (threadId === "thr_side_chat") {
              return makeThreadResponse({
                id: threadId,
                title: "Internal side chat",
                originKind: "fork",
                originPluginId: "side-chat",
                visibility: "hidden",
                providerId: "claude-code",
              });
            }

            if (threadId === "thr_uninstalled") {
              return makeThreadResponse({
                id: threadId,
                providerId: "acp-gone",
              });
            }

            throw new Error("thread_not_found");
          },
        },
        providers: {
          list: async () => [
            {
              id: "codex",
              displayName: "Codex",
              logoUrl: null,
              icon: { glyph: "Check" },
              strings: { iconTint: { light: "#123456", dark: "#abcdef" } },
            },
            { id: "claude-code", displayName: "Claude Code", logoUrl: null },
            {
              id: "acp-custom",
              displayName: "Custom Agent",
              logoUrl: "/api/v1/system/providers/acp-custom/logo",
            },
          ],
        },
      },
    });

    const store = createStore(api);
    registerTasksApi(api, store);

    const project = store.tasks.createProject({
      name: "Providers",
      prefix: "PRV",
      color: "blue",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Provider badges",
    });

    const agentComment = (body: string, threadId: string | null): void => {
      store.tasks.createComment({
        taskId: task.id,
        kind: "agent",
        authorName: `agent (${threadId ?? "legacy"})`,
        threadId,
        body,
      });
    };

    agentComment("Codex", "thr_codex");
    agentComment("Custom logo", "thr_custom");
    agentComment("Side chat", "thr_side_chat");
    agentComment("Uninstalled", "thr_uninstalled");
    agentComment("Missing thread", "thr_missing");
    agentComment("Legacy", null);
    store.tasks.createComment({
      taskId: task.id,
      kind: "user",
      authorName: "You",
      threadId: null,
      body: "Human note",
    });

    const result = await asUser(harness, OWNER).callParsed(
      "listComments",
      { taskId: task.id },
      { schema: tasksRpcContract.listComments.output },
    );

    const byBody = new Map(
      result.comments.map((comment) => [comment.body, comment]),
    );

    expect(byBody.get("Codex")?.provider).toEqual({
      id: "codex",
      name: "Codex",
      logoUrl: null,
      icon: { glyph: "Check" },
      strings: { iconTint: { light: "#123456", dark: "#abcdef" } },
    });
    expect(byBody.get("Custom logo")?.provider).toEqual({
      id: "acp-custom",
      name: "Custom Agent",
      logoUrl: "/api/v1/system/providers/acp-custom/logo",
      icon: null,
      strings: { iconTint: null },
    });
    expect(byBody.get("Side chat")?.provider).toEqual({
      id: "claude-code",
      name: "Claude Code",
      logoUrl: null,
      icon: null,
      strings: { iconTint: null },
    });
    expect(byBody.get("Side chat")?.threadTitle).toBeNull();
    expect(byBody.get("Uninstalled")?.provider).toEqual({
      id: "acp-gone",
      name: "acp-gone",
      logoUrl: null,
      icon: null,
      strings: { iconTint: null },
    });
    expect(byBody.get("Missing thread")?.provider).toBeNull();
    expect(byBody.get("Legacy")?.provider).toBeNull();
    expect(byBody.get("Human note")?.provider).toBeNull();
    expect(harness.sdk.callsTo("providers.list")).toHaveLength(1);
  });

  it("lists Omnyo workspace projects as id/name options", async () => {
    const { api, harness } = createFakePluginHost({
      pluginId: "tasks",
      sdk: {
        projects: {
          list: async () => [
            { id: "proj_personal", name: "Personal", extra: "dropped" },
            { id: "proj_omnyo", name: "omnyo" },
          ],
        },
      },
    });

    registerTasksApi(api, createStore(api));

    const result = await asUser(harness, OWNER).callParsed(
      "listAppProjects",
      null,
      {
        schema: tasksRpcContract.listAppProjects.output,
      },
    );

    expect(harness.sdk.callsTo("projects.list")).toHaveLength(1);
    expect(result.appProjects).toEqual([
      { id: "proj_personal", name: "Personal" },
      { id: "proj_omnyo", name: "omnyo" },
    ]);
    expect(harness.sdk.callsTo("projects.list")).toEqual([
      [{ includePersonal: true }],
    ]);
  });

  it("lists machines as id/name options from the Omnyo SDK", async () => {
    const { api, harness } = createFakePluginHost({
      pluginId: "tasks",
      sdk: {
        hosts: {
          list: async () => [
            {
              id: "host_primary",
              name: "Sawyer Air",
              status: "connected",
            },
            {
              id: "host_remote",
              name: "Build box",
              status: "disconnected",
            },
          ],
        },
      },
    });

    registerTasksApi(api, createStore(api));

    await expect(
      asUser(harness, OWNER).call("listMachines", {}),
    ).resolves.toEqual({
      machines: [
        { id: "host_primary", name: "Sawyer Air" },
        { id: "host_remote", name: "Build box" },
      ],
    });
    expect(harness.sdk.callsTo("hosts.list")).toEqual([[]]);
  });

  it("searches threads and returns recent threads in updated order", async () => {
    const thread = (
      id: string,
      title: string | null,
      titleFallback: string | null,
      updatedAt: number,
      status: string,
    ) => ({ id, title, titleFallback, updatedAt, status });

    const { api, harness } = createFakePluginHost({
      pluginId: "tasks",
      sdk: {
        threads: {
          search: async () => ({
            active: {
              results: [
                {
                  thread: thread("thr_old", "Old match", null, 10, "idle"),
                },
                {
                  thread: thread("thr_new", null, "New fallback", 30, "active"),
                },
              ],
            },
            archived: {
              results: [
                {
                  thread: thread(
                    "thr_middle",
                    "Middle match",
                    null,
                    20,
                    "error",
                  ),
                },
              ],
            },
          }),
          list: async () => [
            thread("thr_recent_old", "Recent old", null, 40, "idle"),
            thread("thr_recent_new", null, "Recent new", 50, "starting"),
          ],
        },
      },
    });

    registerTasksApi(api, createStore(api));

    await expect(
      asUser(harness, OWNER).call("searchThreads", {
        query: "match",
        limit: 2,
      }),
    ).resolves.toEqual({
      threads: [
        { id: "thr_new", title: "New fallback", status: "active" },
        { id: "thr_middle", title: "Middle match", status: "error" },
      ],
    });
    await expect(
      asUser(harness, OWNER).call("searchThreads", { query: "" }),
    ).resolves.toEqual({
      threads: [
        { id: "thr_recent_new", title: "Recent new", status: "starting" },
        { id: "thr_recent_old", title: "Recent old", status: "idle" },
      ],
    });
    expect(harness.sdk.callsTo("threads.search")).toEqual([
      [{ query: "match", limitPerGroup: "10" }],
    ]);
    expect(harness.sdk.callsTo("threads.list")).toEqual([[{ limit: 10 }]]);
  });

  it("does not send for notify=false or when no prior agent has replied", async () => {
    const { api, harness } = createFakePluginHost({
      pluginId: "tasks",
      sdk: { threads: { send: async () => undefined } },
    });

    const store = createStore(api);
    registerTasksApi(api, store);

    const project = store.tasks.createProject({
      name: "Quiet comments",
      prefix: "QIT",
      color: "blue",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Avoid loops",
    });

    store.tasks.upsertTaskThread({
      taskId: task.id,
      threadId: "thr_worker",
      presetName: "Default",
      title: "Worker",
      liveStatus: "working",
    });

    const quietResult = await asUser(harness, OWNER).callParsed(
      "createComment",
      {
        taskId: task.id,
        body: "Record this without notifying.",
        notify: false,
      },
      { schema: tasksRpcContract.createComment.output },
    );

    const agentComment = await createComment(
      api,
      store,
      {
        taskId: task.id,
        kind: "agent",
        authorName: "Worker",
        presetName: null,
        threadId: "thr_worker",
        body: "Reporting progress.",
        notify: true,
        awaitDelivery: true,
      },
      cliActor(api),
    );

    expect(quietResult.comment.notifiedCount).toBe(0);
    expect(agentComment.notifiedCount).toBe(0);
    expect(harness.sdk.callsTo("threads.send")).toEqual([]);
    expect(harness.realtimeSignals.slice(-2)).toEqual([
      {
        userIds: [OWNER.userId],
        channel: "comments:changed",
        payload: { taskId: task.id },
      },
      {
        userIds: [OWNER.userId],
        channel: "comments:changed",
        payload: { taskId: task.id },
      },
    ]);
  });

  it("allows an empty comment body only with attachment intent", async () => {
    const { harness, store } = createApiHost();

    const project = store.tasks.createProject({
      name: "Attachment comments",
      prefix: "ACM",
      color: "blue",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Attach without text",
    });

    await expect(
      asUser(harness, OWNER).call("createComment", {
        taskId: task.id,
        body: "",
        notify: false,
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });

    await expect(
      asUser(harness, OWNER).call("createComment", {
        taskId: task.id,
        body: "",
        notify: false,
        allowEmptyBody: true,
      }),
    ).resolves.toEqual({
      comment: expect.objectContaining({
        taskId: task.id,
        body: "",
        notifiedCount: 0,
      }),
    });
  });

  it("keeps the comment when delivery to the latest responder fails", async () => {
    const { api, harness } = createFakePluginHost({
      pluginId: "tasks",
      sdk: {
        threads: {
          get: async ({ threadId }) =>
            makeThreadResponse({ id: threadId, status: "active" }),
          send: async (input) => {
            if (input.threadId === "thr_failing") {
              throw new Error("active turn finished");
            }
          },
        },
      },
    });

    const store = createStore(api);
    registerTasksApi(api, store);

    const project = store.tasks.createProject({
      name: "Partial delivery",
      prefix: "PRT",
      color: "blue",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Keep comments durable",
    });

    for (const threadId of ["thr_success", "thr_failing"]) {
      store.tasks.upsertTaskThread({
        taskId: task.id,
        threadId,
        presetName: "Default",
        title: threadId,
        liveStatus: "working",
      });
    }

    store.tasks.createComment({
      taskId: task.id,
      kind: "agent",
      authorName: "Earlier agent",
      threadId: "thr_success",
      body: "Earlier reply",
    });
    store.tasks.createComment({
      taskId: task.id,
      kind: "agent",
      authorName: "Latest agent",
      threadId: "thr_failing",
      body: "Latest reply",
    });

    const result = await asUser(harness, OWNER).callParsed(
      "createComment",
      {
        taskId: task.id,
        body: "This comment must survive delivery failures.",
        notify: true,
      },
      { schema: tasksRpcContract.createComment.output },
    );

    expect(result.comment.notifiedCount).toBe(0);
    expect(store.tasks.getComment(result.comment.id)).toMatchObject({
      body: "This comment must survive delivery failures.",
      notifiedCount: 0,
    });
    expect(harness.sdk.callsTo("threads.send")).toHaveLength(1);
    expect(harness.logEntries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: "warn",
          message: expect.stringContaining("thr_failing"),
        }),
      ]),
    );
  });

  it("removes task and comment attachment blobs when deleting a task", async () => {
    const { api, harness, store } = createApiHost();
    registerAttachments(api, store.tasks);

    const project = store.tasks.createProject({
      name: "Cleanup",
      prefix: "CLN",
      color: "blue",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Delete blobs",
    });

    const comment = store.tasks.createComment({
      taskId: task.id,
      kind: "user",
      authorName: "Sawyer",
      body: "Attached context",
    });

    try {
      const taskUpload = await asUser(harness, OWNER).fetch(
        "POST",
        `/attachments/upload?taskId=${task.id}&fileName=task.txt&mime=text%2Fplain`,
        { body: "task blob", headers: { "content-type": "text/plain" } },
      );

      const commentUpload = await asUser(harness, OWNER).fetch(
        "POST",
        `/attachments/upload?commentId=${comment.id}&fileName=comment.txt&mime=text%2Fplain`,
        { body: "comment blob", headers: { "content-type": "text/plain" } },
      );

      const taskAttachmentId = (
        (await taskUpload.json()) as { attachmentId: string }
      ).attachmentId;

      const commentAttachmentId = (
        (await commentUpload.json()) as { attachmentId: string }
      ).attachmentId;

      const taskAttachment = store.tasks.getAttachment(taskAttachmentId);
      const commentAttachment = store.tasks.getAttachment(commentAttachmentId);

      if (!taskAttachment || !commentAttachment) {
        throw new Error("attachment rows were not created");
      }

      const database = api.storage
        .database()
        .prepare<[], { name: string; file: string }>("PRAGMA database_list")
        .all()
        .find((entry) => entry.name === "main");

      if (!database) throw new Error("test database path is missing");

      const blobDirectories = [taskAttachment, commentAttachment].map(
        (attachment) =>
          dirname(join(dirname(database.file), attachment.blobPath)),
      );

      await expect(
        asUser(harness, OWNER).call("deleteTask", { taskId: task.id }),
      ).resolves.toEqual({ deleted: true });

      for (const blobDirectory of blobDirectories) {
        await expect(stat(blobDirectory)).rejects.toMatchObject({
          code: "ENOENT",
        });
      }
    } finally {
    }
  });

  it("removes attachment blobs when force-deleting a project", async () => {
    const { api, harness, store } = createApiHost();
    registerAttachments(api, store.tasks);

    const project = store.tasks.createProject({
      name: "Project cleanup",
      prefix: "PRJ",
      color: "blue",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Delete project blobs",
    });

    try {
      const upload = await asUser(harness, OWNER).fetch(
        "POST",
        `/attachments/upload?taskId=${task.id}&fileName=project.txt&mime=text%2Fplain`,
        { body: "project blob", headers: { "content-type": "text/plain" } },
      );

      const attachmentId = ((await upload.json()) as { attachmentId: string })
        .attachmentId;

      const attachment = store.tasks.getAttachment(attachmentId);

      if (!attachment) throw new Error("attachment row was not created");

      const database = api.storage
        .database()
        .prepare<[], { name: string; file: string }>("PRAGMA database_list")
        .all()
        .find((entry) => entry.name === "main");

      if (!database) throw new Error("test database path is missing");

      const blobDirectory = dirname(
        join(dirname(database.file), attachment.blobPath),
      );

      await expect(
        asUser(harness, OWNER).call("deleteProject", {
          projectId: project.id,
          force: true,
        }),
      ).resolves.toEqual({ ok: true, deleted: true });
      await expect(stat(blobDirectory)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
    }
  });

  it("runs the project and task flow with comments, filtering, summary SQL, and invalidations", async () => {
    const { harness, store } = createApiHost();

    const projectResult = await asUser(harness, OWNER).callParsed(
      "createProject",
      {
        name: "Plugin",
        prefix: "PLUG",
        color: "blue",
      },
      { schema: tasksRpcContract.createProject.output },
    );

    const project = projectResult.project;

    const labelResult = await asUser(harness, OWNER).callParsed(
      "createLabel",
      {
        projectId: project.id,
        name: "Backend",
        color: "green",
      },
      { schema: tasksRpcContract.createLabel.output },
    );

    const createResult = await asUser(harness, OWNER).callParsed(
      "createTask",
      {
        projectId: project.id,
        title: "Ship domain API",
      },
      { schema: tasksRpcContract.createTask.output },
    );

    expect(createResult.ok).toBe(true);

    if (!createResult.ok) throw new Error(createResult.error.message);

    const updateResult = await asUser(harness, OWNER).callParsed(
      "updateTask",
      {
        taskId: createResult.task.id,
        status: "in_review",
        priority: "high",
        dueDate: "2026-07-20",
        labelIds: [labelResult.label.id],
        authorName: "Sawyer",
      },
      { schema: tasksRpcContract.updateTask.output },
    );

    expect(updateResult).toMatchObject({
      ok: true,
      task: { status: "in_review" },
    });
    expect(store.tasks.listComments(createResult.task.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "system",
          authorName: "Alex",
          body: "Status changed to In Review by Alex",
          notifiedCount: 0,
        }),
        expect.objectContaining({
          kind: "system",
          body: "Priority changed to High by Alex",
        }),
        expect.objectContaining({
          kind: "system",
          body: "Due date changed to 2026-07-20 by Alex",
        }),
        expect.objectContaining({
          kind: "system",
          body: "Labels changed to Backend by Alex",
        }),
      ]),
    );

    const moveResult = await asUser(harness, OWNER).callParsed(
      "boardMove",
      {
        taskId: createResult.task.id,
        status: "done",
        authorName: "Sawyer",
      },
      { schema: tasksRpcContract.boardMove.output },
    );

    expect(moveResult).toMatchObject({ ok: true, task: { status: "done" } });

    store.tasks.upsertTaskThread({
      taskId: createResult.task.id,
      threadId: "thr_worker",
      presetName: "Default",
      title: "Implement API",
      liveStatus: "working",
    });

    const listResult = await asUser(harness, OWNER).callParsed(
      "listTasks",
      {
        projectId: project.id,
        statuses: ["done"],
      },
      { schema: tasksRpcContract.listTasks.output },
    );

    expect(listResult.tasks).toEqual([
      expect.objectContaining({
        id: createResult.task.id,
        key: "PLUG-1",
        status: "done",
        labelIds: [labelResult.label.id],
      }),
    ]);

    const subtask = store.tasks.createTask({
      projectId: project.id,
      parentTaskId: createResult.task.id,
      title: "Nested implementation detail",
    });

    store.tasks.upsertTaskThread({
      taskId: subtask.id,
      threadId: "thr_subtask_worker",
      presetName: "Default",
      title: "Implement nested detail",
      liveStatus: "working",
    });
    store.tasks.createTask({
      projectId: project.id,
      title: "Open top-level follow-up",
      status: "todo",
    });
    store.tasks.createTask({
      projectId: project.id,
      title: "Canceled top-level follow-up",
      status: "canceled",
    });

    const openCount = await asUser(harness, OWNER).callParsed(
      "sidebarOpenTaskCount",
      null,
      { schema: tasksRpcContract.sidebarOpenTaskCount.output },
    );

    expect(openCount).toEqual({ openTaskCount: 2 });

    const summary = await asUser(harness, OWNER).callParsed(
      "sidebarSummary",
      null,
      {
        schema: tasksRpcContract.sidebarSummary.output,
      },
    );

    expect(summary).toEqual({
      projects: [
        {
          projectId: project.id,
          taskCount: 3,
          activeAgentCount: 1,
        },
      ],
    });
    await expect(
      asUser(harness, OWNER).call("deleteProject", { projectId: project.id }),
    ).resolves.toEqual({
      ok: false,
      error: {
        code: "project_not_empty",
        message:
          "A project must be empty before it can be deleted; pass force: true to delete its tasks",
      },
    });
    expect(harness.realtimeSignals).toEqual(
      expect.arrayContaining([
        {
          userIds: TEAM.map((member) => member.userId),
          channel: "projects:changed",
          payload: { projectId: project.id },
        },
        {
          userIds: TEAM.map((member) => member.userId),
          channel: "tasks:changed",
          payload: { taskId: createResult.task.id, projectId: project.id },
        },
        {
          userIds: TEAM.map((member) => member.userId),
          channel: "comments:changed",
          payload: { taskId: createResult.task.id },
        },
      ]),
    );

    await expect(
      asUser(harness, OWNER).call("updateProject", {
        projectId: project.id,
        prefix: "NEW",
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("manages milestones and their task assignments through the domain API", async () => {
    const { harness, store } = createApiHost();
    const owner = asUser(harness, OWNER);

    const project = store.tasks.createProject({
      name: "Plugin",
      prefix: "PLUG",
      color: "blue",
    });

    const other = store.tasks.createProject({
      name: "Other",
      prefix: "OTH",
      color: "green",
    });

    const { milestone: beta } = await owner.callParsed(
      "createMilestone",
      {
        projectId: project.id,
        name: "Beta",
        description: "Open to testers",
        targetDate: "2026-12-31",
      },
      { schema: tasksRpcContract.createMilestone.output },
    );

    const { milestone: launch } = await owner.callParsed(
      "createMilestone",
      { projectId: project.id, name: "Launch" },
      { schema: tasksRpcContract.createMilestone.output },
    );

    expect(beta).toMatchObject({
      projectId: project.id,
      name: "Beta",
      description: "Open to testers",
      targetDate: "2026-12-31",
    });
    expect(launch).toMatchObject({ description: "", targetDate: null });
    await expect(
      owner.call("createMilestone", { projectId: project.id, name: "beta" }),
    ).rejects.toThrow("A milestone named beta already exists in this project");
    await expect(
      owner.call("createMilestone", {
        projectId: project.id,
        name: "Bad",
        targetDate: "2026-13-01",
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      owner.call("updateMilestone", { milestoneId: beta.id }),
    ).rejects.toMatchObject({ code: "invalid_input" });

    const created = await owner.callParsed(
      "createTask",
      { projectId: project.id, title: "In beta", milestoneId: beta.id },
      { schema: tasksRpcContract.createTask.output },
    );

    if (!created.ok) throw new Error(created.error.message);
    expect(created.task.milestone).toEqual({ id: beta.id, name: "Beta" });
    expect(created.task).not.toHaveProperty("milestoneId");

    const foreign = store.tasks.createMilestone({
      projectId: other.id,
      name: "Elsewhere",
    });

    await expect(
      owner.callParsed(
        "createTask",
        { projectId: project.id, title: "Wrong", milestoneId: foreign.id },
        { schema: tasksRpcContract.createTask.output },
      ),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "milestone_project_mismatch" },
    });
    await expect(
      owner.callParsed(
        "updateTask",
        { taskId: created.task.id, milestoneId: foreign.id },
        { schema: tasksRpcContract.updateTask.output },
      ),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "milestone_project_mismatch" },
    });
    expect(store.tasks.getTask(created.task.id)?.milestone?.id).toBe(beta.id);

    const reassigned = await owner.callParsed(
      "updateTask",
      { taskId: created.task.id, milestoneId: launch.id },
      { schema: tasksRpcContract.updateTask.output },
    );

    expect(reassigned).toMatchObject({
      ok: true,
      task: { milestone: { id: launch.id, name: "Launch" } },
    });

    const cleared = await owner.callParsed(
      "updateTask",
      { taskId: created.task.id, milestoneId: null },
      { schema: tasksRpcContract.updateTask.output },
    );

    expect(cleared).toMatchObject({ ok: true, task: { milestone: null } });
    expect(
      store.tasks
        .listComments(created.task.id)
        .filter((comment) => comment.kind === "system")
        .map((comment) => comment.body),
    ).toEqual(
      expect.arrayContaining([
        "Milestone changed to Launch by Alex",
        "Milestone removed by Alex",
      ]),
    );

    await owner.call("updateTask", {
      taskId: created.task.id,
      milestoneId: beta.id,
    });

    const listed = await owner.callParsed(
      "getTask",
      { taskId: created.task.id },
      { schema: tasksRpcContract.getTask.output },
    );

    expect(listed.task?.milestone).toEqual({ id: beta.id, name: "Beta" });

    const renamed = await owner.callParsed(
      "updateMilestone",
      {
        milestoneId: beta.id,
        name: "Public beta",
        description: "",
        targetDate: null,
      },
      { schema: tasksRpcContract.updateMilestone.output },
    );

    expect(renamed.milestone).toMatchObject({
      name: "Public beta",
      description: "",
      targetDate: null,
    });
    expect(
      (
        await owner.callParsed(
          "listTasks",
          { projectId: project.id },
          { schema: tasksRpcContract.listTasks.output },
        )
      ).tasks[0]?.milestone,
    ).toEqual({ id: beta.id, name: "Public beta" });

    const reordered = await owner.callParsed(
      "reorderMilestone",
      { milestoneId: launch.id, afterMilestoneId: beta.id },
      { schema: tasksRpcContract.reorderMilestone.output },
    );

    expect(reordered.milestone.id).toBe(launch.id);
    expect(
      (
        await owner.callParsed(
          "listMilestones",
          { projectId: project.id },
          { schema: tasksRpcContract.listMilestones.output },
        )
      ).milestones.map((milestone) => milestone.name),
    ).toEqual(["Launch", "Public beta"]);

    harness.realtimeSignals.length = 0;

    await expect(
      owner.call("deleteMilestone", { milestoneId: beta.id }),
    ).resolves.toEqual({ deleted: true });
    await expect(
      owner.call("deleteMilestone", { milestoneId: beta.id }),
    ).resolves.toEqual({ deleted: false });
    expect(store.tasks.getTask(created.task.id)).toMatchObject({
      title: "In beta",
      milestone: null,
    });

    const audience = TEAM.map((member) => member.userId);

    expect(harness.realtimeSignals).toEqual(
      expect.arrayContaining([
        {
          userIds: audience,
          channel: "projects:changed",
          payload: { projectId: project.id },
        },
        {
          userIds: audience,
          channel: "tasks:changed",
          payload: { taskId: created.task.id, projectId: project.id },
        },
      ]),
    );

    const inOther = store.tasks.createTask({
      projectId: project.id,
      title: "Moves away",
      milestoneId: launch.id,
    });

    const moved = await owner.callParsed(
      "moveTaskToProject",
      { taskId: inOther.id, projectId: other.id },
      { schema: tasksRpcContract.moveTaskToProject.output },
    );

    expect(moved).toMatchObject({ ok: true, task: { milestone: null } });
  });

  it("resolves task keys case-insensitively and degrades bad keys to null", async () => {
    const { harness, store } = createApiHost();

    const project = store.tasks.createProject({
      name: "Plugin",
      prefix: "PLUG",
      color: "blue",
    });

    const label = store.tasks.createLabel({
      projectId: project.id,
      name: "Backend",
      color: "green",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Ship task embeds",
    });

    store.tasks.addTaskLabel(task.id, label.id);

    const found = await asUser(harness, OWNER).callParsed(
      "getTaskByKey",
      { taskKey: task.key },
      { schema: tasksRpcContract.getTaskByKey.output },
    );

    expect(found.task).toMatchObject({
      id: task.id,
      key: task.key,
      labelIds: [label.id],
    });

    const caseInsensitive = await asUser(harness, OWNER).callParsed(
      "getTaskByKey",
      {
        taskKey: task.key.toLowerCase(),
      },
      { schema: tasksRpcContract.getTaskByKey.output },
    );

    expect(caseInsensitive.task?.id).toBe(task.id);

    for (const taskKey of ["PLUG-999", "NOPE-1", "not a key", "PLUG-"]) {
      const missing = await asUser(harness, OWNER).callParsed(
        "getTaskByKey",
        { taskKey },
        { schema: tasksRpcContract.getTaskByKey.output },
      );

      expect(missing.task).toBeNull();
    }
  });

  it("moves a task and its sub-tasks to another project, keeping old keys resolvable", async () => {
    const { harness, store } = createApiHost();

    const ops = store.tasks.createProject({
      name: "Ops",
      prefix: "OPS",
      color: "orange",
    });

    const home = store.tasks.createProject({
      name: "Home",
      prefix: "HOME",
      color: "purple",
    });

    const opsUrgent = store.tasks.createLabel({
      projectId: ops.id,
      name: "Urgent",
      color: "red",
    });

    const opsInfra = store.tasks.createLabel({
      projectId: ops.id,
      name: "Infra",
      color: "gray",
    });

    const homeUrgent = store.tasks.createLabel({
      projectId: home.id,
      name: "urgent",
      color: "pink",
    });

    store.tasks.createTask({ projectId: home.id, title: "Existing" });

    const existingDone = store.tasks.createTask({
      projectId: home.id,
      title: "Existing done",
      status: "done",
    });

    const parent = store.tasks.createTask({
      projectId: ops.id,
      title: "Parent",
      status: "done",
    });

    const child = store.tasks.createTask({
      projectId: ops.id,
      title: "Child",
      parentTaskId: parent.id,
    });

    store.tasks.addTaskLabel(parent.id, opsUrgent.id);
    store.tasks.addTaskLabel(parent.id, opsInfra.id);
    store.tasks.addTaskLabel(child.id, opsInfra.id);

    const result = await asUser(harness, OWNER).callParsed(
      "moveTaskToProject",
      {
        taskId: parent.id,
        projectId: home.id,
        authorName: "Jem",
      },
      { schema: tasksRpcContract.moveTaskToProject.output },
    );

    if (!result.ok) throw new Error(result.error.message);
    expect(result.task).toMatchObject({
      id: parent.id,
      projectId: home.id,
      key: "HOME-3",
      parentTaskId: null,
      status: "done",
    });
    expect(result.task.position).toBeGreaterThan(existingDone.position);

    const movedChild = store.tasks.getTask(child.id);
    expect(movedChild).toMatchObject({
      projectId: home.id,
      key: "HOME-4",
      parentTaskId: parent.id,
    });
    expect(store.tasks.getProject(home.id)?.nextTaskNumber).toBe(5);

    const homeInfra = store.tasks
      .listLabels(home.id)
      .find((label) => label.name === "Infra");

    expect(homeInfra).toMatchObject({ color: "gray" });
    expect([...result.task.labelIds].sort()).toEqual(
      [homeUrgent.id, homeInfra!.id].sort(),
    );
    expect(store.tasks.listTaskLabels(child.id)).toEqual([
      { taskId: child.id, labelId: homeInfra!.id },
    ]);

    for (const [taskKey, id] of [
      ["OPS-1", parent.id],
      ["ops-2", child.id],
      ["HOME-3", parent.id],
    ] as const) {
      const found = await asUser(harness, OWNER).callParsed(
        "getTaskByKey",
        { taskKey },
        { schema: tasksRpcContract.getTaskByKey.output },
      );

      expect(found.task?.id).toBe(id);
    }

    expect(store.tasks.listComments(parent.id).at(-1)).toMatchObject({
      kind: "system",
      body: "Moved from OPS-1 to HOME-3 by Alex",
    });
    expect(store.tasks.listComments(child.id).at(-1)).toMatchObject({
      kind: "system",
      body: "Moved from OPS-2 to HOME-4 by Alex",
    });
    expect(harness.realtimeSignals).toEqual(
      expect.arrayContaining([
        {
          userIds: TEAM.map((member) => member.userId),
          channel: "tasks:changed",
          payload: { taskId: parent.id, projectId: ops.id },
        },
        {
          userIds: TEAM.map((member) => member.userId),
          channel: "tasks:changed",
          payload: { taskId: parent.id, projectId: home.id },
        },
      ]),
    );
  });

  it("detaches a sub-task moved on its own and lets live keys win over aliases", async () => {
    const { harness, store } = createApiHost();

    const ops = store.tasks.createProject({
      name: "Ops",
      prefix: "OPS",
      color: "orange",
    });

    const home = store.tasks.createProject({
      name: "Home",
      prefix: "HOME",
      color: "purple",
    });

    const parent = store.tasks.createTask({
      projectId: ops.id,
      title: "Parent",
    });

    const child = store.tasks.createTask({
      projectId: ops.id,
      title: "Child",
      parentTaskId: parent.id,
    });

    const moved = await asUser(harness, OWNER).callParsed(
      "moveTaskToProject",
      {
        taskId: child.id,
        projectId: home.id,
      },
      { schema: tasksRpcContract.moveTaskToProject.output },
    );

    expect(moved).toMatchObject({
      ok: true,
      task: { key: "HOME-1", parentTaskId: null },
    });
    expect(store.tasks.listSubtasks(parent.id)).toEqual([]);

    const signalsBeforeNoop = harness.realtimeSignals.length;

    const noop = await asUser(harness, OWNER).callParsed(
      "moveTaskToProject",
      {
        taskId: child.id,
        projectId: home.id,
      },
      { schema: tasksRpcContract.moveTaskToProject.output },
    );

    expect(noop).toMatchObject({ ok: true, task: { key: "HOME-1" } });
    expect(harness.realtimeSignals).toHaveLength(signalsBeforeNoop);

    store.tasks.updateProject(ops.id, { prefix: "OPX" });

    const reused = store.tasks.createProject({
      name: "New ops",
      prefix: "OPS",
      color: "blue",
    });

    store.tasks.createTask({ projectId: reused.id, title: "Fresh one" });

    const fresh = store.tasks.createTask({
      projectId: reused.id,
      title: "Fresh two",
    });

    expect(store.tasks.getTaskByKey("OPS-2")?.id).toBe(fresh.id);

    const back = await asUser(harness, OWNER).callParsed(
      "moveTaskToProject",
      {
        taskId: child.id,
        projectId: reused.id,
      },
      { schema: tasksRpcContract.moveTaskToProject.output },
    );

    expect(back).toMatchObject({ ok: true, task: { key: "OPS-3" } });
    expect(store.tasks.getTaskByKey("HOME-1")?.id).toBe(child.id);
    expect(store.tasks.getTaskByKey("OPS-2")?.id).toBe(fresh.id);
  });

  it("returns a typed error when a task would exceed one sub-task level", async () => {
    const { api, harness } = createFakePluginHost({ pluginId: "tasks" });
    registerTasksApi(api, createStore(api));

    const projectResult = await asUser(harness, OWNER).callParsed(
      "createProject",
      {
        name: "Depth",
        prefix: "DEP",
        color: "purple",
      },
      { schema: tasksRpcContract.createProject.output },
    );

    const parentResult = await asUser(harness, OWNER).callParsed(
      "createTask",
      {
        projectId: projectResult.project.id,
        title: "Parent",
      },
      { schema: tasksRpcContract.createTask.output },
    );

    if (!parentResult.ok) throw new Error(parentResult.error.message);

    const childResult = await asUser(harness, OWNER).callParsed(
      "createTask",
      {
        projectId: projectResult.project.id,
        title: "Child",
        parentTaskId: parentResult.task.id,
      },
      { schema: tasksRpcContract.createTask.output },
    );

    if (!childResult.ok) throw new Error(childResult.error.message);

    await expect(
      asUser(harness, OWNER).call("createTask", {
        projectId: projectResult.project.id,
        title: "Grandchild",
        parentTaskId: childResult.task.id,
      }),
    ).resolves.toEqual({
      ok: false,
      error: {
        code: "subtask_depth_exceeded",
        message: "Tasks support at most one level of sub-tasks",
      },
    });
  });

  it("allows legacy built-in rows to be renamed and deleted", async () => {
    const { harness, store } = createApiHost();

    const preset = store.tasks.createPreset({
      name: "Sonnet · high",
      providerId: "claude-code",
      modelId: "claude-sonnet-5",
      reasoningLevel: "high",
      serviceTier: null,
      permissionMode: "full",
      environmentKind: "project-default",
      baseBranch: null,
      machineId: null,
      instructions: "",
      builtin: true,
    });

    const updated = await asUser(harness, OWNER).call("updatePreset", {
      presetId: preset.id,
      name: "Renamed",
      modelId: "claude-sonnet-6",
      permissionMode: "accept-edits",
    });

    expect(updated).toMatchObject({
      preset: {
        name: "Renamed",
        modelId: "claude-sonnet-6",
        permissionMode: "accept-edits",
        builtin: true,
      },
    });
    await expect(
      asUser(harness, OWNER).call("deletePreset", { presetId: preset.id }),
    ).resolves.toEqual({ deleted: true });
    expect(store.tasks.getPreset(preset.id)).toBeUndefined();
  });

  it("resolves task pull requests from environment metadata, deduped by URL", async () => {
    const pullRequestsByEnvironment: Record<string, PullRequestLookup> = {
      env_shared: {
        outcome: "available",
        pullRequest: makePullRequest({
          number: 12,
          url: "https://github.com/acme/omnyo/pull/12",
          state: "open",
          updatedAt: "2026-07-15T10:00:00.000Z",
        }),
      },
      env_merged: {
        outcome: "available",
        pullRequest: makePullRequest({
          number: 9,
          title: "Older merged work",
          url: "https://github.com/acme/omnyo/pull/9",
          state: "merged",
          updatedAt: "2026-07-16T09:00:00.000Z",
        }),
      },
      env_no_pr: { outcome: "absent" },
    };

    const environmentByThread: Record<string, string | null> = {
      thr_writer00: "env_shared",
      thr_reviewer0: "env_shared",
      thr_merger000: "env_merged",
      thr_no_env000: null,
      thr_no_pr0000: "env_no_pr",
    };

    const { api, harness } = createFakePluginHost({
      pluginId: "tasks",
      sdk: {
        threads: {
          get: async ({ threadId }: { threadId: string }) => {
            if (threadId === "thr_deleted00") {
              throw new Error("thread_not_found");
            }

            return makeThreadResponse({
              id: threadId,
              environmentId: environmentByThread[threadId] ?? null,
            });
          },
        },
        environments: {
          pullRequest: async ({ environmentId }: { environmentId: string }) =>
            pullRequestsByEnvironment[environmentId]!,
        },
      },
    });

    const store = createStore(api);
    registerTasksApi(api, store);

    const project = store.tasks.createProject({
      name: "PRs",
      prefix: "PR",
      color: "blue",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Ship it",
    });

    for (const threadId of [
      ...Object.keys(environmentByThread),
      "thr_deleted00",
    ]) {
      store.tasks.upsertTaskThread({
        taskId: task.id,
        threadId,
        presetName: "Default",
        title: threadId,
        liveStatus: "working",
      });
    }

    const result = await asUser(harness, OWNER).callParsed(
      "listTaskPullRequests",
      { taskId: task.id },
      { schema: tasksRpcContract.listTaskPullRequests.output },
    );

    expect(
      result.pullRequests.map((pullRequest) => ({
        ...pullRequest,
        threadIds: [...pullRequest.threadIds].sort(),
      })),
    ).toEqual([
      {
        url: "https://github.com/acme/omnyo/pull/9",
        number: 9,
        title: "Older merged work",
        state: "merged",
        updatedAt: "2026-07-16T09:00:00.000Z",
        threadIds: ["thr_merger000"],
      },
      {
        url: "https://github.com/acme/omnyo/pull/12",
        number: 12,
        title: "Fix the pill",
        state: "open",
        updatedAt: "2026-07-15T10:00:00.000Z",
        threadIds: ["thr_reviewer0", "thr_writer00"],
      },
    ]);
    expect(result.unavailableThreadIds).toEqual(["thr_deleted00"]);
    expect(
      harness.sdk
        .callsTo("environments.pullRequest")
        .map(([input]) => (input as { environmentId: string }).environmentId)
        .sort(),
    ).toEqual(["env_merged", "env_no_pr", "env_shared"]);
  });

  it("separates unavailable lookups (auth failure, crash) from genuine absence", async () => {
    const { api, harness } = createFakePluginHost({
      pluginId: "tasks",
      sdk: {
        threads: {
          get: async ({ threadId }: { threadId: string }) =>
            makeThreadResponse({
              id: threadId,
              environmentId:
                threadId === "thr_absent000"
                  ? "env_absent"
                  : threadId === "thr_crash0000"
                    ? "env_crash"
                    : "env_no_auth",
            }),
        },
        environments: {
          pullRequest: async ({
            environmentId,
          }: {
            environmentId: string;
          }): Promise<PullRequestLookup> => {
            if (environmentId === "env_absent") return { outcome: "absent" };

            if (environmentId === "env_crash") {
              throw new Error("host offline");
            }

            return {
              outcome: "unavailable",
              message: "gh pr view failed: authentication required",
            };
          },
        },
      },
    });

    const store = createStore(api);
    registerTasksApi(api, store);

    const project = store.tasks.createProject({
      name: "PRs",
      prefix: "PR",
      color: "blue",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Ship it",
    });

    for (const threadId of [
      "thr_no_auth00",
      "thr_no_auth01",
      "thr_absent000",
      "thr_crash0000",
    ]) {
      store.tasks.upsertTaskThread({
        taskId: task.id,
        threadId,
        presetName: "Default",
        title: threadId,
        liveStatus: "working",
      });
    }

    const result = await asUser(harness, OWNER).callParsed(
      "listTaskPullRequests",
      { taskId: task.id },
      { schema: tasksRpcContract.listTaskPullRequests.output },
    );

    expect(result.pullRequests).toEqual([]);
    expect([...result.unavailableThreadIds].sort()).toEqual([
      "thr_crash0000",
      "thr_no_auth00",
      "thr_no_auth01",
    ]);
  });

  it("overlaps distinct environment lookups while deduplicating shared ones", async () => {
    const resolvers = new Map<string, (lookup: PullRequestLookup) => void>();

    const { api, harness } = createFakePluginHost({
      pluginId: "tasks",
      sdk: {
        threads: {
          get: async ({ threadId }: { threadId: string }) =>
            makeThreadResponse({
              id: threadId,
              environmentId: threadId === "thr_beta00000" ? "env_b" : "env_a",
            }),
        },
        environments: {
          pullRequest: ({ environmentId }: { environmentId: string }) =>
            new Promise<PullRequestLookup>((resolve) => {
              resolvers.set(environmentId, resolve);
            }),
        },
      },
    });

    const store = createStore(api);
    registerTasksApi(api, store);

    const project = store.tasks.createProject({
      name: "PRs",
      prefix: "PR",
      color: "blue",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Ship it",
    });

    for (const threadId of [
      "thr_alpha0000",
      "thr_alpha0001",
      "thr_beta00000",
    ]) {
      store.tasks.upsertTaskThread({
        taskId: task.id,
        threadId,
        presetName: "Default",
        title: threadId,
        liveStatus: "working",
      });
    }

    const resultPromise = asUser(harness, OWNER).call("listTaskPullRequests", {
      taskId: task.id,
    });

    await vi.waitFor(() => {
      expect([...resolvers.keys()].sort()).toEqual(["env_a", "env_b"]);
    });
    expect(harness.sdk.callsTo("environments.pullRequest")).toHaveLength(2);

    resolvers.get("env_a")!({
      outcome: "available",
      pullRequest: makePullRequest({
        number: 21,
        url: "https://github.com/acme/omnyo/pull/21",
      }),
    });
    resolvers.get("env_b")!({ outcome: "absent" });

    const result = tasksRpcContract.listTaskPullRequests.output.parse(
      await resultPromise,
    );

    expect(result.pullRequests).toHaveLength(1);
    expect(result.pullRequests[0]).toMatchObject({ number: 21 });
    expect([...result.pullRequests[0]!.threadIds].sort()).toEqual([
      "thr_alpha0000",
      "thr_alpha0001",
    ]);
    expect(harness.sdk.callsTo("environments.pullRequest")).toHaveLength(2);
  });

  it("keeps the freshest payload when two environments share a PR URL", async () => {
    const lookupByEnvironment: Record<string, PullRequestLookup> = {
      env_stale: {
        outcome: "available",
        pullRequest: makePullRequest({
          number: 30,
          title: "Before merge",
          state: "open",
          url: "https://github.com/acme/omnyo/pull/30",
          updatedAt: "2026-07-15T08:00:00.000Z",
        }),
      },
      env_fresh: {
        outcome: "available",
        pullRequest: makePullRequest({
          number: 30,
          title: "After merge",
          state: "merged",
          url: "https://github.com/acme/omnyo/pull/30",
          updatedAt: "2026-07-16T12:00:00.000Z",
        }),
      },
    };

    const { api, harness } = createFakePluginHost({
      pluginId: "tasks",
      sdk: {
        threads: {
          get: async ({ threadId }: { threadId: string }) =>
            makeThreadResponse({
              id: threadId,
              environmentId:
                threadId === "thr_stale0000" ? "env_stale" : "env_fresh",
            }),
        },
        environments: {
          pullRequest: async ({ environmentId }: { environmentId: string }) =>
            lookupByEnvironment[environmentId]!,
        },
      },
    });

    const store = createStore(api);
    registerTasksApi(api, store);

    const project = store.tasks.createProject({
      name: "PRs",
      prefix: "PR",
      color: "blue",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Ship it",
    });

    for (const threadId of ["thr_stale0000", "thr_fresh0000"]) {
      store.tasks.upsertTaskThread({
        taskId: task.id,
        threadId,
        presetName: "Default",
        title: threadId,
        liveStatus: "working",
      });
    }

    const result = await asUser(harness, OWNER).callParsed(
      "listTaskPullRequests",
      { taskId: task.id },
      { schema: tasksRpcContract.listTaskPullRequests.output },
    );

    expect(
      result.pullRequests.map((pullRequest) => ({
        ...pullRequest,
        threadIds: [...pullRequest.threadIds].sort(),
      })),
    ).toEqual([
      {
        url: "https://github.com/acme/omnyo/pull/30",
        number: 30,
        title: "After merge",
        state: "merged",
        updatedAt: "2026-07-16T12:00:00.000Z",
        threadIds: ["thr_fresh0000", "thr_stale0000"],
      },
    ]);
  });

  it("handles empty IN filters, combined filters, and page limit bounds", () => {
    const { store } = createApiHost();

    const project = store.tasks.createProject({
      name: "Core",
      prefix: "CORE",
      color: "blue",
    });

    const label = store.tasks.createLabel({
      projectId: project.id,
      name: "bug",
      color: "red",
    });

    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Fix filter",
      status: "todo",
      priority: "high",
    });

    store.tasks.addTaskLabel(task.id, label.id);

    expect(
      store.tasks.listTasksPage({ projectId: project.id, statuses: [] }).tasks,
    ).toEqual([]);
    expect(
      store.tasks.listTasksPage({ projectId: project.id, priorities: [] })
        .tasks,
    ).toEqual([]);
    expect(
      store.tasks.listTasksPage({ projectId: project.id, labelIds: [] }).tasks,
    ).toEqual([]);

    const filtered = store.tasks.listTasksPage({
      projectId: project.id,
      statuses: ["todo"],
      priorities: ["high"],
      labelIds: [label.id],
    });

    expect(filtered.tasks.map((entry) => entry.id)).toEqual([task.id]);

    for (const badLimit of [0, -1, 1.5, 10_000]) {
      expect(() =>
        store.tasks.listTasksPage({ projectId: project.id, limit: badLimit }),
      ).toThrow(/limit must be an integer/i);
    }

    expect(() =>
      store.tasks.listTasksPage({
        projectId: project.id,
        sort: "priority",
        cursor: "not-valid-base64-cursor",
      }),
    ).toThrow();
  });

  it("enforces store invariants on empty names, invalid dates, circular nesting, and missing IDs", () => {
    const { store } = createApiHost();

    expect(() => store.tasks.createFolder({ name: "   " })).toThrow();
    expect(() =>
      store.tasks.createProject({ name: "   ", prefix: "BAD", color: "red" }),
    ).toThrow();

    const folder = store.tasks.createFolder({ name: "Work" });

    const subFolder = store.tasks.createFolder({
      name: "Sub",
      parentFolderId: folder.id,
    });

    expect(() =>
      store.tasks.updateFolder(folder.id, { parentFolderId: subFolder.id }),
    ).toThrow();

    const project = store.tasks.createProject({
      name: "Valid",
      prefix: "VAL",
      color: "blue",
    });

    const parent = store.tasks.createTask({
      projectId: project.id,
      title: "Parent",
    });

    const child = store.tasks.createTask({
      projectId: project.id,
      title: "Child",
      parentTaskId: parent.id,
    });

    expect(() => store.tasks.updateTask(parent.id, { title: "   " })).toThrow();
    expect(() =>
      store.tasks.updateTask(parent.id, { dueDate: "not-a-date" }),
    ).toThrow();
    expect(() =>
      store.tasks.updateTask(parent.id, { parentTaskId: parent.id }),
    ).toThrow();
    expect(() =>
      store.tasks.updateTask(parent.id, { parentTaskId: child.id }),
    ).toThrow();
    expect(() => store.tasks.getTask("nonexistent")).not.toThrow();
    expect(store.tasks.getTask("nonexistent")).toBeUndefined();
    expect(store.tasks.getTaskByKey("NOPE-999")).toBeUndefined();
    expect(store.tasks.getTaskByKey("invalid-key")).toBeUndefined();
  });
});

type PullRequestLookup =
  | { outcome: "available"; pullRequest: ReturnType<typeof makePullRequest> }
  | { outcome: "absent" }
  | { outcome: "unavailable"; message: string };

function makePullRequest(
  overrides: Partial<{
    number: number;
    title: string;
    state: "open" | "draft" | "merged" | "closed";
    url: string;
    updatedAt: string;
  }> = {},
) {
  return {
    number: 12,
    title: "Fix the pill",
    state: "open" as const,
    url: "https://github.com/acme/omnyo/pull/12",
    baseRefName: "main",
    headRefName: "omnyo/fix-the-pill",
    updatedAt: "2026-07-15T10:00:00.000Z",
    autoMerge: false,
    inMergeQueue: false,
    checks: {
      state: "passing" as const,
      totalCount: 1,
      passedCount: 1,
      failedCount: 0,
      pendingCount: 0,
    },
    review: { state: "none" as const, reviewRequestCount: 0 },
    mergeability: {
      state: "mergeable" as const,
      mergeStateStatus: null,
      mergeable: null,
    },
    attention: "none" as const,
    ...overrides,
  };
}
