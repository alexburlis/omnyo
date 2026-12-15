import type {
  ExperimentalPluginRpcHandlerContext,
  WorkAssignmentCore,
  WorkPublicationSources as PublicationSources,
} from "@omnyo/plugin-sdk";
import {
  createCleanupStack,
  createFakePluginHost,
  makeProjectResponse,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import { it, expect, afterEach, vi } from "vitest";
import { resolveRpcActor } from "../access";
import { createStore, registerHandlers } from "../api";
import { OWNER, PRIYA, TEAM } from "../test-fixtures";
import { workActors } from "../db/work-access";
import { deleteAttachmentById } from "../attachments";
import { registerLifecycle } from "../lifecycle";
import { registerTasksCli } from "../cli";
import { registerMentions } from "../mentions";
import { deliverCommentToLatestAgent } from "../steer";
import { handlers } from "../delegate";
import { workIntent, type WorkIntent } from "../shared/publication";
import { publicationHandlers } from "./publication";
import { buildWorkItemDetail } from "./ledger";
import {
  assignment,
  bindPrivateAttempt,
  currentAttempt,
  settlePrivateAttempt,
} from "./assignments";
import { discoverChatPullRequests } from "./evidence";

const cleanups = createCleanupStack();

afterEach(() => cleanups.run());

const source = { kind: "manual", reference: "web-test attempt 2" } as const;

const action = {
  kind: "create" as const,
  source,
  title: "Missing fixture",
  summary: null,
  owner: PRIYA.userId,
  milestone: null,
  proposal: null,
};

function setup(core?: WorkAssignmentCore) {
  const host = createFakePluginHost({
    pluginId: "tasks",
    sdk: {
      threads: {
        list: async () => [
          makeThreadResponse({ id: "thr_private", title: "Private chat" }),
        ],
      },
      projects: {
        list: async () => [
          makeProjectResponse({ id: "proj_one", name: "Web" }),
        ],
      },
    },
  });

  cleanups.add(() => host.harness.dispose());
  const { api, harness } = host;
  harness.experimental_setTeamMembers(TEAM);

  if (core) Object.assign(api.experimental_team!, { workAssignments: core });

  const ctx: ExperimentalPluginRpcHandlerContext = {
    experimental_caller: { kind: "client" },
    callerSurface: "app",
    experimental_callerUser: OWNER,
    experimental_signal: new AbortController().signal,
    experimental_humanActionContext: {
      ownerInteractive: true,
      ownerAdminInteractive: false,
      expiresAt: Date.now() + 60000,
      sessionId: "owner",
      ownerKey: "workspace",
    },
  };

  const actor = resolveRpcActor(api, ctx);
  const store = createStore(api);
  const db = store.database;

  const project = store.tasks.createProject({
    name: "Web",
    prefix: "WEB",
    color: "blue",
    linkedAppProjectId: "proj_one",
  });

  const input = { appProjectId: "proj_one", projectId: project.id, action };

  const open = (sources?: PublicationSources) =>
    publicationHandlers(api, createStore(api), sources);

  const preview = (next: WorkIntent["action"], sources?: PublicationSources) =>
    open(sources).workReview({ ...input, action: next }, actor, ctx);

  const accept = (request: string, sources?: PublicationSources) =>
    open(sources).workAccept({ request }, actor, ctx);

  return {
    api,
    harness,
    ctx,
    actor,
    store,
    db,
    input,
    project,
    open,
    preview,
    accept,
  };
}

it("keeps reviews and completed receipts inside the issuing workspace across reconnects", async () => {
  const { preview, open, ctx, store, actor } = setup();
  const { request } = await preview(action);
  const review = open();

  function reconnect(ownerKey: string) {
    return {
      ...ctx,
      experimental_humanActionContext: {
        ...ctx.experimental_humanActionContext!,
        ownerKey,
        sessionId: "next-owner-session",
      },
    };
  }

  const other = reconnect("other-workspace");
  expect(() => review.workReceipt({ request }, actor, other)).toThrow(
    /changed/,
  );
  await expect(review.workAccept({ request }, actor, other)).rejects.toThrow(
    /changed/,
  );
  expect(store.tasks.listTasks()).toEqual([]);

  const result = await review.workAccept(
    { request },
    actor,
    reconnect("workspace"),
  );

  expect(() => review.workReceipt({ request }, actor, other)).toThrow(
    /changed/,
  );
  await expect(review.workAccept({ request }, actor, other)).rejects.toThrow(
    /changed/,
  );
  expect(await review.workReceipt({ request }, actor, ctx)).toEqual({
    state: "complete",
    result,
  });
  expect(store.tasks.listTasks()).toHaveLength(1);
});

it("retains a private draft, checks human authority, and commits one exact task on competing accepts", async () => {
  const { preview, open, accept, db, store, harness, actor, ctx } = setup();
  const draft = await preview(action);
  expect(store.tasks.listTasks()).toEqual([]);
  expect(harness.realtimeSignals).toEqual([]);
  expect(
    workIntent.safeParse({
      appProjectId: "a",
      projectId: "b",
      action: { ...action, chat: "secret" },
    }).success,
  ).toBe(false);
  await expect(
    open().workAccept({ request: draft.request }, actor, {
      ...ctx,
      experimental_humanActionContext: null,
    }),
  ).rejects.toThrow("owner session");
  await expect(
    open().workAccept({ request: draft.request }, actor, {
      ...ctx,
      callerSurface: "cli",
    }),
  ).rejects.toThrow("owner session");

  expect(
    await open().workReceipt({ request: draft.request }, actor, ctx),
  ).toEqual({ state: "draft" });

  const handler = open();
  expect(
    await handler.workReceipt(
      { request: draft.request, restore: true },
      actor,
      ctx,
    ),
  ).toMatchObject({ state: "review", preview: draft, intent: { action } });
  expect(store.tasks.listTasks()).toEqual([]);

  const firstAccept = handler.workAccept(
    { request: draft.request },
    actor,
    ctx,
  );

  expect(() =>
    handler.workReceipt({ request: draft.request }, actor, ctx),
  ).toThrow(/Still checking/);

  const [first, again] = await Promise.all([
    firstAccept,
    accept(draft.request),
  ]);

  expect(first).toEqual(again);
  expect(
    await open().workReceipt({ request: draft.request }, actor, ctx),
  ).toEqual({ state: "complete", result: first });
  expect(store.tasks.listTasks()).toMatchObject([
    { title: action.title, description: "", ownerUserId: PRIYA.userId },
  ]);
  expect(
    db.prepare("SELECT actor,action FROM work_publications").all(),
  ).toEqual([{ actor: "Alex", action: "create" }]);
  expect(assignment(store, first.taskId)).toMatchObject({
    reference: source.reference,
    profile_id: null,
    generation: 0,
  });
  expect(harness.sdk.callsTo("threads.spawn")).toEqual([]);
  expect(harness.sdk.callsTo("threads.send")).toEqual([]);
  expect(harness.realtimeSignals).toHaveLength(2);
});

it("rejects a stale item, a moved target, a relink and audience drift, then links without replacing edits or attachments", async () => {
  const {
    api: harnessApi,
    ctx,
    preview,
    accept,
    store,
    project,
    db,
    actor,
    harness,
  } = setup();

  const task = store.tasks.createTask({
    projectId: project.id,
    title: "Original",
    ownerUserId: PRIYA.userId,
  });

  const link = { kind: "link" as const, taskId: task.id, source };

  const comment = store.tasks.createComment({
    kind: "user",
    taskId: task.id,
    authorName: "Priya",
    body: "My comment",
  });

  const attachment = store.tasks.createAttachment({
    commentId: comment.id,
    fileName: "notes.txt",
    mime: "text/plain",
    sizeBytes: 4,
    isImage: false,
    blobPath: "notes.txt",
  });

  const first = await preview(link);
  store.tasks.updateTask(task.id, { title: "Priya's version" });
  await expect(
    publicationHandlers(harnessApi, store).workReceipt(
      { request: first.request, restore: true },
      actor,
      ctx,
    ),
  ).rejects.toThrow("changed");
  await expect(accept(first.request)).rejects.toThrow("changed");
  const second = await preview(link);
  store.tasks.updateProject(project.id, { linkedAppProjectId: "proj_else" });
  await expect(accept(second.request)).rejects.toThrow("changed");
  store.tasks.updateProject(project.id, { linkedAppProjectId: "proj_one" });
  await expect(accept(second.request)).rejects.toThrow("changed");
  const third = await preview(link);

  const other = store.tasks.createProject({
    name: "Other",
    prefix: "OTH",
    color: "red",
    linkedAppProjectId: "proj_one",
  });

  store.tasks.moveTaskToProject(task.id, other.id);
  await expect(accept(third.request)).rejects.toThrow("changed");
  store.tasks.moveTaskToProject(task.id, project.id);
  const fourth = await preview(link);
  harness.experimental_setTeamMembers(TEAM.slice(0, 2));
  await expect(accept(fourth.request)).rejects.toThrow("changed");
  expect(db.prepare("SELECT * FROM work_publications").all()).toEqual([]);
  const final = await preview(link);
  expect(final.fields).toEqual([
    { label: "Reference", before: null, after: source.reference },
  ]);
  const result = await accept(final.request);
  expect(await accept(final.request)).toEqual(result);
  expect(store.tasks.getTask(task.id)).toMatchObject({
    title: "Priya's version",
    ownerUserId: PRIYA.userId,
  });
  expect(store.tasks.listComments(task.id)).toEqual([comment]);
  expect(store.tasks.getAttachment(attachment.id)).toEqual(attachment);
  const removeBlobs = vi.fn(async () => {});
  await expect(
    workActors.run({ ...actor, via: "cli" }, () =>
      deleteAttachmentById(harnessApi, store.tasks, attachment.id, {
        actor,
        removeBlobs,
      }),
    ),
  ).rejects.toThrow("verified Work attempt");
  expect(removeBlobs).not.toHaveBeenCalled();

  const detail = buildWorkItemDetail(
    db,
    { ...actor, ...PRIYA },
    TEAM,
    result.key,
    new Date(),
  );

  expect(detail?.responsibility?.history).toMatchObject([
    { actor: "Alex", action: "link", fields: final.fields },
  ]);
  expect(JSON.stringify(detail?.responsibility)).not.toContain("notes.txt");

  const follow = await preview({
    kind: "followup",
    taskId: task.id,
    commentId: comment.id,
    source,
  });

  expect(follow.hold).toMatch(/Draft/);
  await expect(accept(follow.request)).rejects.toThrow("Draft");
  expect(harness.sdk.callsTo("threads.send")).toEqual([]);
});

it("rechecks the issuer, audience and selected check on the approved head", async () => {
  const { preview, accept, store, project } = setup();
  const url = "https://github.com/example/web/actions/runs/12";

  const proof = {
    issuer: "workspace-github" as const,
    consumer: "tasks" as const,
    appProjectId: "proj_one",
    projectId: project.id,
    audience: TEAM.map((m) => m.userId),
    owner: OWNER.userId,
    workspaceId: "workspace",
    head: "abcdef",
    epoch: 2,
    generation: 1,
    assignmentId: "a",
    expires: Date.now() + 60000,
    watchId: "watch",
    checks: [{ revision: "r", label: "web-test", url }],
  };

  const sources: PublicationSources = {
    profiles: () => [],
    verifyAttempts: vi.fn(async () => {}),
    findings: () => [proof],
  };

  const finding = {
    ...action,
    source: {
      kind: "finding" as const,
      watchId: "watch",
      head: "abcdef",
      epoch: 2,
      selected: ["r"],
    },
  };

  const p = await preview(finding, sources);
  proof.workspaceId = "other-workspace";
  await expect(accept(p.request, sources)).rejects.toThrow("changed");
  proof.workspaceId = "workspace";
  proof.audience = [];
  await expect(accept(p.request, sources)).rejects.toThrow("changed");
  proof.audience = TEAM.map((m) => m.userId);
  proof.expires = 0;
  await expect(accept(p.request, sources)).rejects.toThrow("changed");
  proof.expires = Date.now() + 60000;
  proof.epoch = 3;
  await expect(accept(p.request, sources)).rejects.toThrow("changed");
  expect(store.tasks.listTasks()).toHaveLength(0);
  proof.epoch = 2;
  const accepted = await accept(p.request, sources);
  expect(assignment(store, accepted.taskId)?.reference).toBe(url);
  expect(sources.verifyAttempts).toHaveBeenCalledWith(
    expect.objectContaining({
      owner: "local-owner",
      workspaceId: "workspace",
      projectId: project.id,
    }),
    "watch",
    "abcdef",
    2,
    ["r"],
  );
});

it("filters stored private attempts across Work, attachments, evidence, steering and mentions", async () => {
  const { api, store, harness, project, db, actor, preview, accept } = setup();

  const task = store.tasks.createTask({
    projectId: project.id,
    title: "Shared issue",
  });

  const threadId = "thr_private";
  store.tasks.upsertTaskThread({
    taskId: task.id,
    threadId,
    title: "Private chat",
    presetName: "Private",
    liveStatus: "working",
  });

  const comment = store.tasks.createComment({
    kind: "agent",
    threadId,
    authorName: "Worker",
    taskId: task.id,
    body: "Private reply",
  });

  store.tasks.createAttachment({
    commentId: comment.id,
    fileName: "Private.txt",
    mime: "text/plain",
    blobPath: "notes.txt",
    sizeBytes: 2,
    isImage: false,
  });
  db.prepare("INSERT INTO task_bot_attempts VALUES(?,?,?,?,?,?,?,?)").run(
    "attempt",
    task.id,
    1,
    threadId,
    "intent",
    "submission",
    "dest",
    "held",
  );
  await registerLifecycle(api, store);
  await harness.emitThreadEvent("thread.failed", {
    thread: makeThreadResponse({ id: threadId, title: "Private chat" }),
    error: "failed",
  });
  expect(harness.realtimeSignals).toEqual([]);
  registerTasksCli(api, store, { name: "tasks", version: "test" });

  const blocked = await harness.runCli(
    ["comment", task.key, "--body", "Private report"],
    { threadId },
  );

  expect(blocked.exitCode).toBe(1);
  expect(store.tasks.listComments(task.id)).toEqual([]);
  registerMentions(api, store);
  const shared = registerHandlers(api, store);

  const results = [
    buildWorkItemDetail(db, actor, TEAM, task.key, new Date()),
    await shared.searchThreads({ query: "" }),
    await shared.listComments({ taskId: task.id }),
    shared.listTaskThreads({ taskId: task.id }),
    await shared.listTaskPullRequests({ taskId: task.id }),
    shared.listAttachments({ commentsOfTaskId: task.id }),
    await harness.registrations.mentionProviders[0]?.resolve(task.id),
    harness.realtimeSignals,
  ];

  expect(JSON.stringify(results)).not.toMatch(/thr_private|Private/);
  expect(store.sidebarSummary()[0]?.activeAgentCount).toBe(0);
  await expect(
    handlers(api, store).taskThreadsAttach(
      { taskId: task.id, threadId },
      actor,
    ),
  ).rejects.toThrow("unavailable");
  await expect(
    handlers(api, store).taskThreadsDetach(
      { taskId: task.id, threadId },
      actor,
    ),
  ).rejects.toThrow("unavailable");
  await discoverChatPullRequests(api, store);
  expect(
    await deliverCommentToLatestAgent(api, store.tasks, {
      taskId: task.id,
      commentId: "other",
      body: "Message",
      authorName: "A",
    }),
  ).toBe(0);
  expect(harness.sdk.callsTo("threads.get")).toEqual([]);
  expect(harness.sdk.callsTo("threads.send")).toEqual([]);
  const linked = await preview({ kind: "link", taskId: task.id, source });
  await accept(linked.request);
  const denied = await harness.runCli(["update", task.key, "--status", "done"]);
  expect(denied.exitCode).toBe(1);
  expect(denied.stderr).toContain("verified Work attempt");
  workActors.run({ ...actor, via: "agent", threadId }, () => {
    expect(() => store.tasks.updateTask(task.id, { status: "done" })).toThrow(
      "verified Work attempt",
    );
    expect(() => store.tasks.deleteTask(task.id)).toThrow();
    expect(() =>
      store.tasks.updatePosition(task.id, { status: "done" }),
    ).toThrow();
  });
  expect(store.tasks.getTask(task.id)?.status).toBe("backlog");
});

it.each(["reserve", "fence", "commit", "activate"])(
  "resumes twice following interruption at %s",
  async (stop) => {
    let fault = true;
    let activated = false;

    function interrupt(phase: string) {
      if (fault && phase === stop) {
        fault = false;
        throw new Error("interrupted");
      }
    }

    const bound: string[] = [];

    const core: WorkAssignmentCore = {
      register: () => () => {},
      canShareThread: () => true,
      bindAttempt: (b) => {
        expect(currentAttempt(store, b)).toBe(false);
        bound.push(b.attemptId);
      },
      assertAttempt: (b) => {
        expect(bound).toContain(b.attemptId);
      },
      inspect: () => ({
        attempts: bound,
        questions: 2,
        running: 1,
        uncertain: false,
      }),
      reserve: (_, save) => {
        save();
        interrupt("reserve");
      },
      fenceGeneration: () => interrupt("fence"),
      activateGeneration: () => {
        interrupt("commit");
        activated = true;
        interrupt("activate");
      },
    };

    const { preview, accept, db, store, open, actor, ctx } = setup(core);
    const { taskId } = await accept((await preview(action)).request);

    const sources: PublicationSources = {
      verifyAttempts: async () => {
        throw new Error("unexpected check");
      },
      findings: () => [],
      profiles: (_, appProjectId) => [
        {
          id: "reviewer",
          appProjectId,
          revision: "1",
          name: "Reviewer",
        },
      ],
    };

    const review = await preview(
      { kind: "assign", taskId, profileId: "reviewer" },
      sources,
    );

    expect(review).toMatchObject({ running: 1, questions: 2 });
    expect(await preview({ kind: "link", taskId, source })).toMatchObject({
      running: 1,
      questions: 2,
    });
    expect(assignment(store, taskId)?.profile_id).toBeNull();
    await expect(accept(review.request, sources)).rejects.toThrow(
      "interrupted",
    );
    expect(assignment(store, taskId)?.pending).toBe(review.request);
    expect(
      await open().workReceipt({ request: review.request }, actor, ctx),
    ).toEqual({ state: "pending", taskId });

    const first = await open(sources).workResume(
      { taskId, request: review.request },
      actor,
      ctx,
    );

    expect(await accept(review.request, sources)).toEqual(first);
    expect(activated).toBe(true);
    expect(assignment(store, taskId)).toMatchObject({
      generation: 1,
      pending: null,
      profile_id: "reviewer",
    });
    expect(
      db.prepare("SELECT action FROM work_publications ORDER BY rowid").all(),
    ).toEqual([{ action: "create" }, { action: "assign" }]);

    const binding = {
      taskId,
      generation: 1,
      attemptId: "a",
      threadId: "thr_private",
    };

    const details = {
      profileId: "reviewer",
      intent: "i",
      submission: "s",
      destination: "d",
    };

    bindPrivateAttempt(store, core, binding, details);
    expect(currentAttempt(store, binding)).toBe(true);
    settlePrivateAttempt(store, core, binding);
    expect(currentAttempt(store, binding)).toBe(false);
    const active = { ...binding, attemptId: "b", threadId: "thr_b" };
    bindPrivateAttempt(store, core, active, { ...details, submission: "s2" });
    const takeover = await preview({ kind: "takeover", taskId });
    expect(assignment(store, taskId)?.profile_id).toBe("reviewer");
    await accept(takeover.request);
    expect(() => settlePrivateAttempt(store, core, active)).toThrow(
      "no longer active",
    );
    expect(assignment(store, taskId)).toMatchObject({
      generation: 2,
      responsible_name: "Alex",
      pending: null,
      profile_id: null,
    });
  },
);

it("reports absent issuers while keeping manual references available", async () => {
  const { open, input, actor, ctx, preview, accept, store } = setup();
  const { appProjectId, projectId } = input;
  expect(
    await open().workChoices({ appProjectId, projectId }, actor, ctx),
  ).toEqual({
    profiles: [],
    findings: [],
    unavailable: ["Automations", "Workspace GitHub"],
  });
  await expect(preview({ ...action, proposal: "missing" })).rejects.toThrow(
    /unavailable/,
  );
  expect(store.tasks.listTasks()).toEqual([]);
  const draft = await preview(action);
  const result = await accept(draft.request);
  expect(assignment(store, result.taskId)?.reference).toBe(source.reference);
});

it("rechecks a private Linear source under the same owner at acceptance and never duplicates Work", async () => {
  const { api, actor, ctx, open, preview, accept, store, harness } = setup();
  const request = "fdc592d8-25aa-4456-8009-c779040966f1";
  const fingerprint = "1".repeat(64);

  const issue = {
    request,
    appProjectId: "proj_one",
    fingerprint,
    assignmentId: "a",
    generation: 1,
    bindingRevision: "v",
    organizationId: "org",
    audience: "private",
    issueId: "issue",
    account: "app",
    evidence: {
      identifier: "WEB-42",
      url: "https://linear.app/example/issue/WEB-42",
      team: "web",
      previous: "Doing",
      current: "Review",
      assignee: "Alex",
      actor: "Mia",
      kind: "entered",
      evidenceAt: "2026-10-10T12:15:00Z",
    },
  };

  let available = true;
  Object.assign(api, {
    experimental_botSources: {
      inspect: () => ({
        kind: "active",
        pluginId: "automations",
        registrationId: "reg",
      }),
    },
  });
  harness.sdk.stub(
    "plugins.callRpc",
    async ({
      method,
      input,
      outputSchema,
    }: {
      method: string;
      input: unknown;
      outputSchema: { parse(i: unknown): unknown };
    }) => {
      expect(method).toBe("botConnectors.linear.review");
      expect(input).toEqual({
        workspaceId: "workspace",
        principalId: OWNER.userId,
        request,
      });

      return outputSchema.parse(available ? issue : null);
    },
  );
  expect(await open().workLinear({ request }, actor, ctx)).toEqual(issue);
  const reference = "Linear · WEB-42 · org/issue";

  const change = {
    ...action,
    owner: null,
    title: "Triage WEB-42",
    source: { kind: "linear" as const, request, fingerprint, reference },
  };

  await expect(
    preview({
      ...change,
      source: { ...change.source, reference: "Another issue" },
    }),
  ).rejects.toThrow();
  const first = await preview(change);
  const duplicate = await preview(change);
  available = false;
  await expect(accept(first.request)).rejects.toThrow();
  expect(store.tasks.listTasks()).toEqual([]);
  available = true;
  const result = await accept(first.request);
  expect(await accept(first.request)).toEqual(result);
  expect(await accept(duplicate.request)).toEqual(result);
  expect(store.tasks.listTasks()).toHaveLength(1);
  expect(assignment(store, result.taskId)?.reference).toBe(reference);
});
