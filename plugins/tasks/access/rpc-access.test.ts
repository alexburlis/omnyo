import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  createCleanupStack,
  createFakePluginHost,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createStore } from "../api";
import plugin from "../server";
import { publicationContract } from "../shared/publication";
import { botEvidenceContract } from "../shared/bot-evidence";
import { tasksRpcContract } from "../shared/contract";
import { delegationRpcContract } from "../delegate/contract";
import { attachmentDownloadUrl } from "../shared/attachments";
import { OWNER, PRIYA, SAM, TEAM, asUser } from "../test-fixtures";
import { ALL_RPC_ACCESS, HTTP_ACCESS, OWNER_ACTIONS } from "./rules";

const cleanups = createCleanupStack();

afterEach(() => cleanups.run());

async function setup(creatorUserId: string = PRIYA.userId) {
  const { api, harness } = createFakePluginHost({
    pluginId: "tasks",
    sdk: {
      threads: {
        get: async ({ threadId }) =>
          makeThreadResponse({ id: threadId, status: "active" }),
      },
    },
  });

  cleanups.add(() => harness.dispose());
  harness.experimental_setTeamMembers(TEAM);
  await plugin(api, {
    gh: { run: async () => ({ ok: true, stdout: "" }) },
    now: () => new Date(),
  });
  const store = createStore(api);

  const project = store.tasks.createProject({
    name: "Work",
    prefix: "WORK",
    color: "blue",
  });

  const destination = store.tasks.createProject({
    name: "Other",
    prefix: "OTHER",
    color: "green",
  });

  const folder = store.tasks.createFolder({ name: "Folder" });

  const task = store.tasks.createTask({
    projectId: project.id,
    title: "Shared work",
    creatorUserId,
  });

  const label = store.tasks.createLabel({
    projectId: project.id,
    name: "Feature",
    color: "blue",
  });

  const milestone = store.tasks.createMilestone({
    projectId: project.id,
    name: "Beta",
  });

  const comment = store.tasks.createComment({
    taskId: task.id,
    kind: "user",
    authorName: "Priya Shah",
    authorUserId: PRIYA.userId,
    body: "Context",
  });

  const preset = store.tasks.createPreset({
    name: "Worker",
    providerId: "codex",
    modelId: "test-model",
    reasoningLevel: "high",
    serviceTier: "fast",
    permissionMode: "full",
    environmentKind: "project-default",
    baseBranch: null,
    machineId: null,
    instructions: "",
  });

  store.tasks.upsertTaskThread({
    taskId: task.id,
    threadId: "thr_priya",
    presetName: "Linked chat",
    title: "Member chat",
    liveStatus: "working",
    ownerUserId: PRIYA.userId,
  });

  const upload = await harness.fetchHttp(
    "POST",
    `/attachments/upload?${new URLSearchParams({ taskId: task.id, fileName: "proof.txt", mime: "text/plain" })}`,
    { body: "proof", headers: { "content-type": "text/plain" } },
  );

  expect(upload.status).toBe(201);

  const { attachmentId } = z
    .object({ attachmentId: z.string() })
    .parse(await upload.json());

  harness.realtimeSignals.length = 0;

  return {
    api,
    harness,
    store,
    project,
    destination,
    folder,
    task,
    label,
    milestone,
    comment,
    preset,
    attachmentId,
  };
}

const reviewTime = "2026-12-05T12:00:00.000Z";

function rpcInputs(seed: Awaited<ReturnType<typeof setup>>) {
  const {
    task,
    project,
    destination,
    folder,
    label,
    milestone,
    comment,
    preset,
    attachmentId,
  } = seed;

  return {
    ping: null,
    workLinear: { request: "fdc592d8-25aa-4456-8009-c779040966f1" },
    workChoices: { appProjectId: "proj_one", projectId: project.id },
    workReview: {
      appProjectId: "proj_one",
      projectId: project.id,
      action: { kind: "takeover", taskId: task.id },
    },
    workAccept: { request: "fdc592d8-25aa-4456-8009-c779040966f1" },
    workReceipt: { request: "fdc592d8-25aa-4456-8009-c779040966f1" },
    workResume: {
      taskId: task.id,
      request: "fdc592d8-25aa-4456-8009-c779040966f1",
    },
    botEvidenceSlice: {
      projectId: "proj_one",
      profileId: "profile",
      assignmentId: "assignment",
      generation: 1,
    },
    createFolder: { name: "New folder" },
    renameFolder: { folderId: folder.id, name: "Renamed" },
    moveFolder: { folderId: folder.id, parentFolderId: null },
    deleteFolder: { folderId: folder.id },
    listFolders: null,
    createProject: { name: "New project", prefix: "NEW", color: "blue" },
    updateProject: { projectId: project.id, name: "Renamed" },
    renameProjectPrefix: { projectId: project.id, prefix: "RENAMED" },
    deleteProject: { projectId: project.id },
    listProjects: {},
    createTask: { projectId: project.id, title: "Created by member" },
    getTask: { taskId: task.id },
    getTaskByKey: { taskKey: task.key },
    updateTask: { taskId: task.id, title: "Edited by member" },
    deleteTask: { taskId: task.id },
    listTasks: { projectId: project.id },
    boardMove: { taskId: task.id, status: "in_review" },
    moveTaskToProject: { taskId: task.id, projectId: destination.id },
    createLabel: { projectId: project.id, name: "Inline", color: "blue" },
    updateLabel: { labelId: label.id, name: "Renamed" },
    deleteLabel: { labelId: label.id },
    listLabels: { projectId: project.id },
    createMilestone: { projectId: project.id, name: "Launch" },
    updateMilestone: { milestoneId: milestone.id, name: "Renamed" },
    reorderMilestone: { milestoneId: milestone.id },
    deleteMilestone: { milestoneId: milestone.id },
    listMilestones: { projectId: project.id },
    createComment: { taskId: task.id, body: comment.body, notify: false },
    listComments: { taskId: task.id },
    listAttachments: { taskId: task.id },
    deleteAttachment: { attachmentId },
    listTaskThreads: { taskId: task.id },
    listTaskPullRequests: { taskId: task.id },
    createPreset: {
      name: "New worker",
      providerId: "codex",
      modelId: "test-model",
      reasoningLevel: "high",
      permissionMode: "full",
    },
    updatePreset: { presetId: preset.id, name: "Renamed" },
    deletePreset: { presetId: preset.id },
    listPresets: null,
    listMachines: {},
    searchThreads: { query: "Work" },
    listAppProjects: null,
    sidebarOpenTaskCount: null,
    sidebarSummary: null,
    workSession: null,
    listWorkReviewAttention: {},
    dismissNeedsYou: {
      key: "review:github:example/work#1:usr_priya",
      requestedAt: reviewTime,
    },
    restoreNeedsYou: {
      key: "review:github:example/work#1:usr_priya",
      token: "test",
    },
    setWorkStatusSource: { taskId: task.id, source: "derived" },
    linkPullRequest: {
      taskId: task.id,
      url: "https://github.com/not-connected/work/pull/1",
    },
    unlinkPullRequest: {
      taskId: task.id,
      repo: "not-connected/work",
      number: 1,
    },
    refreshWorkEvidence: { taskId: task.id },
    approveWorkRepository: { repo: "not-connected/work" },
    setDeploySource: {
      projectId: project.id,
      source: { repo: "not-connected/work", environment: "production" },
    },
    checkDeploySource: {
      repo: "not-connected/work",
      environment: "production",
    },
    listDeployEnvironments: { repo: "not-connected/work" },
    listWorkItems: {
      who: "everyone",
      view: "all",
      projectId: null,
      appProjectId: null,
      earlierStages: false,
    },
    workSummary: { who: "everyone", appProjectId: null },
    getWorkItem: { taskKey: task.key },
    delegate: { taskId: task.id, presetId: preset.id },
    taskThreadsAttach: { taskId: task.id, threadId: "thr_priya" },
    taskThreadsDetach: { taskId: task.id, threadId: "thr_priya" },
  } satisfies Record<keyof typeof ALL_RPC_ACCESS, unknown>;
}

function snapshot(seed: Awaited<ReturnType<typeof setup>>) {
  const db = seed.api.storage.database();

  return {
    rows: [
      "task_bot_assignments",
      "work_reviews",
      "work_publications",
      "tasks",
      "projects",
      "folders",
      "labels",
      "milestones",
      "comments",
      "presets",
      "attachments",
      "task_threads",
      "work_pull_requests",
      "work_needs_you_dismissals",
      "work_repositories",
      "work_deploy_sources",
      "work_pr_deploys",
      "task_pull_requests",
    ].map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()),
    signals: [...seed.harness.realtimeSignals],
    sends: [...seed.harness.sdk.callsTo("threads.send")],
    spawns: [...seed.harness.sdk.callsTo("threads.spawn")],
  };
}

describe("Work access through the fake plugin host", () => {
  it("enumerates every registered RPC and HTTP route with a valid input fixture", async () => {
    const seed = await setup();
    const inputs = rpcInputs(seed);

    const contracts = {
      ...publicationContract,
      ...tasksRpcContract,
      ...delegationRpcContract,
      ...botEvidenceContract,
    };

    expect([...seed.harness.registrations.rpcMethods].sort()).toEqual(
      [...Object.keys(contracts), "ping"].sort(),
    );
    expect([...seed.harness.registrations.rpcMethods].sort()).toEqual(
      Object.keys(ALL_RPC_ACCESS).sort(),
    );
    expect(Object.keys(inputs).sort()).toEqual(
      Object.keys(ALL_RPC_ACCESS).sort(),
    );
    expect(
      Object.entries(ALL_RPC_ACCESS)
        .filter(([, rule]) => rule === "open")
        .map(([method]) => method),
    ).toEqual(["ping"]);

    for (const [method, rule] of Object.entries(ALL_RPC_ACCESS)) {
      if (rule === "owner")
        expect(OWNER_ACTIONS[method]).toEqual(expect.any(String));
    }

    for (const method of Object.keys(contracts) as Array<
      keyof typeof contracts
    >) {
      expect(
        await contracts[method].input["~standard"].validate(inputs[method]),
        method,
      ).not.toHaveProperty("issues");
    }

    expect(
      seed.harness.registrations.httpRoutes
        .map((route) => `${route.method} ${route.path}`)
        .sort(),
    ).toEqual(Object.keys(HTTP_ACCESS).sort());

    for (const route of seed.harness.registrations.httpRoutes) {
      const expected = route.method === "POST" ? "token" : "local";
      expect(route.auth).toBe(expected);
    }
  });

  it("denies every non-health RPC for null or plugin principals before side effects", async () => {
    const seed = await setup();
    const inputs = rpcInputs(seed);
    const before = snapshot(seed);

    for (const method of Object.keys(inputs) as Array<keyof typeof inputs>) {
      if (method === "ping") continue;
      await expect(
        seed.harness.callRpc(method, inputs[method], {
          experimental_callerUser: null,
        }),
        method,
      ).rejects.toThrow("Work needs a signed-in team member.");
      await expect(
        seed.harness.callRpc(method, inputs[method], {
          experimental_caller: { kind: "plugin", pluginId: "other" },
          experimental_callerUser: OWNER,
        }),
        method,
      ).rejects.toThrow("Work does not accept calls from other plugins.");
    }

    await expect(seed.harness.callRpc("ping", null)).resolves.toMatchObject({
      ok: true,
    });
    await expect(
      seed.harness.callRpc("ping", null, {
        experimental_caller: { kind: "plugin", pluginId: "other" },
        experimental_callerUser: OWNER,
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(snapshot(seed)).toEqual(before);
  });

  it("keeps an admin's Work session member-scoped without owner capabilities", async () => {
    const seed = await setup();

    const session = await asUser(seed.harness, {
      userId: "usr_admin",
      role: "admin",
    }).call("workSession", null);

    expect(session).toMatchObject({
      currentUser: { userId: "usr_admin", role: "admin" },
      capabilities: {
        manageProjects: false,
        managePresets: false,
        delegate: false,
        configureDeploySources: false,
      },
    });
  });

  it("requires a fresh interactive owner for every publication method", async () => {
    const seed = await setup();
    const inputs = rpcInputs(seed);
    const before = snapshot(seed);

    for (const method of Object.keys(inputs) as Array<keyof typeof inputs>) {
      if (ALL_RPC_ACCESS[method] !== "interactive") continue;

      for (const user of [PRIYA, OWNER]) {
        await expect(
          asUser(seed.harness, user).call(method, inputs[method]),
        ).rejects.toThrow("owner session");
      }
    }

    expect(snapshot(seed)).toEqual(before);
  });

  it("denies every owner RPC for a member before domain or SDK work", async () => {
    const seed = await setup();
    const inputs = rpcInputs(seed);
    const before = snapshot(seed);

    for (const method of Object.keys(inputs) as Array<keyof typeof inputs>) {
      if (ALL_RPC_ACCESS[method] !== "owner") continue;
      await expect(
        asUser(seed.harness, PRIYA).call(method, inputs[method]),
        method,
      ).rejects.toThrow(
        `Only the workspace owner can ${OWNER_ACTIONS[method]}.`,
      );
    }

    expect(snapshot(seed)).toEqual(before);
  });

  it.each(
    Object.entries(ALL_RPC_ACCESS)
      .filter(([, rule]) => rule === "member")
      .map(([method]) => method),
  )("permits a valid member call to %s", async (method) => {
    const seed = await setup();
    const inputs: Record<string, unknown> = rpcInputs(seed);

    if (method === "dismissNeedsYou") {
      const pr = seed.store.work.upsertPullRequest({
        repo: "example/work",
        number: 1,
        url: "https://github.com/example/work/pull/1",
      });

      seed.store.work.approveRepository(
        pr.repo,
        "owner_approved",
        OWNER.userId,
        new Date().toISOString(),
      );
      seed.store.work.linkPullRequest({
        prId: pr.id,
        taskId: seed.task.id,
        source: "manual",
        threadId: null,
        linkedByUserId: OWNER.userId,
      });
      seed.store.database
        .prepare("UPDATE work_pull_requests SET state = 'open' WHERE id = ?")
        .run(pr.id);
      seed.store.work.replaceReviewRequests(
        pr.id,
        [{ kind: "user", login: "priya-s", requestedAt: reviewTime }],
        reviewTime,
      );
    }

    await expect(
      asUser(seed.harness, PRIYA).call(method, inputs[method]),
    ).resolves.toBeDefined();
  });

  it("uses creator rights for deletion and authenticated actor metadata for writes", async () => {
    const seed = await setup(OWNER.userId);
    const priya = asUser(seed.harness, PRIYA);

    await expect(
      priya.call("deleteTask", { taskId: seed.task.id }),
    ).rejects.toThrow(
      `Only the workspace owner or the person who created ${seed.task.key} can delete it.`,
    );
    expect(seed.store.tasks.getTask(seed.task.id)).toBeDefined();
    await priya.call("updateTask", {
      taskId: seed.task.id,
      ownerUserId: PRIYA.userId,
    });
    await expect(
      priya.call("deleteTask", { taskId: seed.task.id }),
    ).rejects.toThrow("Only the workspace owner");
    await expect(
      priya.call("updateTask", {
        taskId: seed.task.id,
        ownerUserId: "usr_ghost",
      }),
    ).rejects.toThrow("That person is not on this team.");
    await priya.call("updateTask", {
      taskId: seed.task.id,
      status: "in_review",
      authorName: "Forged owner",
    });
    expect(seed.store.tasks.getTask(seed.task.id)?.statusSource).toBe("manual");
    expect(seed.store.tasks.listComments(seed.task.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          body: "Status changed to In Review by Priya Shah",
        }),
      ]),
    );

    const created = tasksRpcContract.createTask.output.parse(
      await priya.call("createTask", {
        projectId: seed.project.id,
        title: "Member creation",
        ownerUserId: SAM.userId,
      }),
    );

    expect(created).toMatchObject({
      ok: true,
      task: { creatorUserId: PRIYA.userId, ownerUserId: SAM.userId },
    });

    if (!created.ok) throw new Error(created.error.message);
    await expect(
      priya.call("deleteTask", { taskId: created.task.id }),
    ).resolves.toEqual({ deleted: true });
    await expect(
      asUser(seed.harness, OWNER).call("deleteTask", { taskId: seed.task.id }),
    ).resolves.toEqual({ deleted: true });
  });

  it("stores a member comment without notifying an owner's agent", async () => {
    const seed = await setup();
    seed.store.tasks.createComment({
      taskId: seed.task.id,
      kind: "agent",
      authorName: "Owner agent",
      threadId: "thr_owner",
      body: "Prior reply",
    });

    const result = tasksRpcContract.createComment.output.parse(
      await asUser(seed.harness, PRIYA).call("createComment", {
        taskId: seed.task.id,
        body: "Member comment",
        notify: true,
      }),
    );

    expect(result.comment).toMatchObject({
      authorName: "Priya Shah",
      authorUserId: PRIYA.userId,
      notifiedCount: 0,
    });
    expect(seed.harness.sdk.callsTo("threads.send")).toEqual([]);
  });

  it("names the complete roster in every realtime audience", async () => {
    const seed = await setup();
    await asUser(seed.harness, PRIYA).call("updateTask", {
      taskId: seed.task.id,
      title: "Updated",
    });

    expect(seed.harness.realtimeSignals.length).toBeGreaterThan(0);

    for (const signal of seed.harness.realtimeSignals)
      expect(signal.userIds).toEqual(TEAM.map((member) => member.userId));
  });

  it("handles the fixed owner identity with an empty roster", async () => {
    const seed = await setup();
    seed.store.tasks.updateTask(seed.task.id, { ownerUserId: PRIYA.userId });
    seed.harness.experimental_setTeamMembers([]);

    await expect(
      asUser(seed.harness, OWNER).call("updateTask", {
        taskId: seed.task.id,
        ownerUserId: OWNER.userId,
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(seed.store.tasks.listComments(seed.task.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ body: "Owner changed to Owner by Owner" }),
      ]),
    );
  });

  it.each([
    "owner",
    "owner cleared",
    "title",
    "description",
    "parent",
    "milestone",
    "milestone cleared",
    "board move",
    "project move",
    "attachment delete",
    "chat unlink",
  ])("records the member in activity for %s", async (change) => {
    const seed = await setup();

    const parent = seed.store.tasks.createTask({
      projectId: seed.project.id,
      title: "Parent item",
    });

    const writes = {
      owner: {
        method: "updateTask",
        input: { taskId: seed.task.id, ownerUserId: PRIYA.userId },
        body: "Owner changed to Priya Shah by Priya Shah",
      },
      "owner cleared": {
        method: "updateTask",
        input: { taskId: seed.task.id, ownerUserId: null },
        body: "Owner removed by Priya Shah",
      },
      title: {
        method: "updateTask",
        input: { taskId: seed.task.id, title: "Edited" },
        body: "Title changed by Priya Shah",
      },
      description: {
        method: "updateTask",
        input: { taskId: seed.task.id, description: "Edited" },
        body: "Description edited by Priya Shah",
      },
      parent: {
        method: "updateTask",
        input: { taskId: seed.task.id, parentTaskId: parent.id },
        body: "Parent item changed by Priya Shah",
      },
      milestone: {
        method: "updateTask",
        input: { taskId: seed.task.id, milestoneId: seed.milestone.id },
        body: "Milestone changed to Beta by Priya Shah",
      },
      "milestone cleared": {
        method: "updateTask",
        input: { taskId: seed.task.id, milestoneId: null },
        body: "Milestone removed by Priya Shah",
      },
      "board move": {
        method: "boardMove",
        input: {
          taskId: seed.task.id,
          status: "in_review",
          authorName: "Forged name",
        },
        body: "Status changed to In Review by Priya Shah",
      },
      "project move": {
        method: "moveTaskToProject",
        input: {
          taskId: seed.task.id,
          projectId: seed.destination.id,
          authorName: "Forged name",
        },
        body: `Moved from ${seed.task.key} to OTHER-1 by Priya Shah`,
      },
      "attachment delete": {
        method: "deleteAttachment",
        input: { attachmentId: seed.attachmentId },
        body: "Priya Shah removed proof.txt",
      },
      "chat unlink": {
        method: "taskThreadsDetach",
        input: { taskId: seed.task.id, threadId: "thr_priya" },
        body: "Priya Shah unlinked a chat",
      },
    };

    if (!(change in writes)) throw new Error(`Missing activity case ${change}`);
    const write = writes[change as keyof typeof writes];

    if (change === "milestone cleared") {
      seed.store.tasks.updateTask(seed.task.id, {
        milestoneId: seed.milestone.id,
      });
    }

    await asUser(seed.harness, PRIYA).call(write.method, write.input);
    expect(seed.store.tasks.listComments(seed.task.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "system", body: write.body }),
      ]),
    );
  });

  it("lets a member assign milestones but keeps managing them with the owner", async () => {
    const seed = await setup();
    const priya = asUser(seed.harness, PRIYA);

    const foreign = seed.store.tasks.createMilestone({
      projectId: seed.destination.id,
      name: "Elsewhere",
    });

    await expect(
      priya.call("updateTask", {
        taskId: seed.task.id,
        milestoneId: seed.milestone.id,
      }),
    ).resolves.toMatchObject({
      ok: true,
      task: { milestone: { id: seed.milestone.id, name: "Beta" } },
    });
    await expect(
      priya.call("updateTask", {
        taskId: seed.task.id,
        milestoneId: foreign.id,
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "milestone_project_mismatch" },
    });
    await expect(
      priya.call("listMilestones", { projectId: seed.project.id }),
    ).resolves.toMatchObject({
      milestones: [{ id: seed.milestone.id, name: "Beta" }],
    });

    for (const [method, input] of [
      ["createMilestone", { projectId: seed.project.id, name: "Late" }],
      ["updateMilestone", { milestoneId: seed.milestone.id, name: "Later" }],
      ["reorderMilestone", { milestoneId: seed.milestone.id }],
      ["deleteMilestone", { milestoneId: seed.milestone.id }],
    ] as const) {
      await expect(priya.call(method, input), method).rejects.toThrow(
        "Only the workspace owner can manage milestones.",
      );
      await expect(
        asUser(seed.harness, OWNER).call(method, input),
        method,
      ).resolves.toBeDefined();
    }
  });

  it("lets a member remove their own attachment over HTTP", async () => {
    const seed = await setup();

    const response = await asUser(seed.harness, PRIYA).fetch(
      "DELETE",
      `/attachments/delete?attachmentId=${seed.attachmentId}`,
    );

    expect(response.status).toBe(200);
    expect(seed.store.tasks.getAttachment(seed.attachmentId)).toBeUndefined();
    expect(seed.store.tasks.listComments(seed.task.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ body: "Priya Shah removed proof.txt" }),
      ]),
    );
  });

  it.each(["task", "comment"])(
    "guards %s attachments over HTTP and RPC before removing blobs or references",
    async (ownership) => {
      const seed = await setup(OWNER.userId);

      const uploadQuery = new URLSearchParams({
        fileName: "shared.txt",
        mime: "text/plain",
      });

      uploadQuery.set(
        ownership === "task" ? "taskId" : "commentId",
        ownership === "task" ? seed.task.id : seed.comment.id,
      );

      const uploaded = await seed.harness.fetchHttp(
        "POST",
        `/attachments/upload?${uploadQuery}`,
        { body: "shared proof" },
      );

      const { attachmentId } = z
        .object({ attachmentId: z.string() })
        .parse(await uploaded.json());

      const attachment = seed.store.tasks.getAttachment(attachmentId);

      if (!attachment) throw new Error("Expected uploaded attachment");

      const database = seed.api.storage
        .database()
        .prepare<[], { file: string }>("PRAGMA database_list")
        .all()[0];

      if (!database) throw new Error("Expected plugin database");
      const blob = join(dirname(database.file), attachment.blobPath);
      const description = attachmentDownloadUrl(attachmentId);
      seed.store.tasks.updateTask(seed.task.id, { description });
      seed.harness.realtimeSignals.length = 0;
      const before = snapshot(seed);

      for (const method of ["GET", "DELETE"]) {
        const path = method === "GET" ? "download" : "delete";

        const response = await seed.harness.fetchHttp(
          method,
          `/attachments/${path}?attachmentId=${attachmentId}`,
        );

        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "not_found" });
      }

      const download = await asUser(seed.harness, PRIYA).fetch(
        "GET",
        `/attachments/download?attachmentId=${attachmentId}`,
      );

      expect(download.status).toBe(200);
      expect(await download.text()).toBe("shared proof");

      const denied = await asUser(seed.harness, PRIYA).fetch(
        "DELETE",
        `/attachments/delete?attachmentId=${attachmentId}&removeDescriptionReferences=true`,
      );

      expect(denied.status).toBe(404);
      expect(await denied.json()).toEqual({ error: "not_found" });
      await expect(
        asUser(seed.harness, PRIYA).call("deleteAttachment", {
          attachmentId,
          removeDescriptionReferences: true,
        }),
      ).rejects.toThrow("Only the workspace owner");
      expect(snapshot(seed)).toEqual(before);
      expect(await readFile(blob, "utf8")).toBe("shared proof");
      expect(seed.store.tasks.getTask(seed.task.id)?.description).toBe(
        description,
      );

      seed.store.tasks.updateTask(seed.task.id, { description: "" });

      const deleted = await asUser(seed.harness, OWNER).fetch(
        "DELETE",
        `/attachments/delete?attachmentId=${attachmentId}`,
      );

      expect(deleted.status).toBe(200);
      expect(seed.store.tasks.getAttachment(attachmentId)).toBeUndefined();
      await expect(readFile(blob)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );
});
