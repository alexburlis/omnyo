// @vitest-environment jsdom
import type {
  BotSourceDirectory,
  BotSourceReader,
  BotSourceAdapter,
} from "@omnyo/plugin-sdk";
import { botAccessContract, accessView } from "./bot-access-contract.js";
import { afterEach, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  createCleanupStack,
} from "@omnyo/plugin-sdk/testing";
import { webcrypto } from "node:crypto";
import { profileRpcContract } from "./profile-contract.js";
import { useComposer } from "@omnyo/plugin-sdk/app";
import { ChatBot, messageBot, ProposalBanner } from "../bot-chat.js";
import { BotEditor } from "../bot-editor.js";
import { BotsSidebar } from "../bots-sidebar.js";
import { BotProfiles } from "../bot-profiles.js";
import { useBotProfiles } from "../use-bot-profiles.js";
import { useState } from "react";
import {
  loadPluginApp,
  renderSlot,
  installTestPluginRuntime,
} from "@omnyo/plugin-sdk/testing/app";
import {
  cleanup,
  act,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import plugin from "./server.js";
import { recipeCatalog, recipePackage } from "./bot-recipes.js";
import {
  assignmentRef,
  profileContract,
  emptyLocal,
  type ProfileCommand,
  type ProfileList,
  type BotProfile,
} from "./bot-profile-contract.js";

installTestPluginRuntime();

const cleanups = createCleanupStack();

afterEach(async () => {
  cleanup();
  sessionStorage.clear();
  await cleanups.run();
});

const admin = {
  experimental_callerUser: { userId: "local-owner", role: "owner" as const },
  callerSurface: "app" as const,
  experimental_humanActionContext: {
    sessionId: "A",
    ownerKey: "installation-one",
    expiresAt: Date.now() + 86400000,
    ownerInteractive: true as const,
    ownerAdminInteractive: true,
  },
};

const phone = {
  ...admin,
  callerSurface: "cli" as const,
  experimental_humanActionContext: {
    ...admin.experimental_humanActionContext,
    ownerAdminInteractive: false,
  },
};

const role = {
  name: "Reviewer",
  role: "Check changes",
  handle: "reviewer",
  playbook: "",
  skills: [],
};

const create = {
  action: "create",
  role,
  projectId: "web",
  local: emptyLocal(),
  proposalId: null,
} as const;

function target(p: BotProfile) {
  return { profileId: p.profileId, revision: p.revision };
}

async function setup(directory?: BotSourceDirectory) {
  let host = createFakePluginHost({ pluginId: "automations" });
  cleanups.add(() => host.harness.dispose());

  const projects = ["web", "mobile", "proj_personal"].map((id) => ({
    id,
    name: id,
    kind: id === "proj_personal" ? "personal" : "standard",
    sources: [{ hostId: "mac", path: "/test" }],
  }));

  const sources = [
    { id: "sentry", enabled: true, status: "running" },
    { id: "state-machines", enabled: true, status: "running" },
  ];

  const effects = vi.fn(() => {
    throw new Error("Unexpected worker");
  });

  const machine = {
    machineId: "m",
    projectId: "web",
    name: "Deploy",
    latestVersionId: "v1",
    openAttentionCount: 0,
    instances: [],
  };

  const route = { id: "r", projectId: "web", name: "Errors", enabled: true };

  function stub() {
    const sdk = host.harness.sdk;
    sdk.stub("projects.list", async () => projects);
    sdk.stub("projects.get", async () => projects[0]);
    sdk.stub("projects.defaultExecutionOptions", async () => null);
    sdk.stub("system.config", async () => ({ primaryHostId: "mac" }));
    sdk.stub("plugins.list", async () => ({ plugins: sources }));
    sdk.stub("plugins.callRpc", async ({ pluginId }: { pluginId: string }) =>
      pluginId === "sentry"
        ? { routes: [route], syncs: [] }
        : { ok: true, value: [machine] },
    );
    sdk.stub("threads.spawn", effects);
  }

  stub();
  await plugin({ ...host.api, experimental_botSources: directory });

  async function list(projectId: string | null = "web", ctx = admin) {
    return profileContract.bot_profiles_list.output.parse(
      await host.harness.callRpc("bot_profiles_list", { projectId }, ctx),
    );
  }

  async function apply(
    command: ProfileCommand,
    requestId = crypto.randomUUID() as string,
    ctx: Omit<typeof admin, "callerSurface"> & {
      callerSurface: "app" | "cli";
    } = admin,
    registration?: string,
  ) {
    return profileContract.bot_profile_apply.output.parse(
      await host.harness.callRpc(
        "bot_profile_apply",
        {
          requestId,
          command,
          registration: registration ?? (await list(null)).registration,
        },
        ctx,
      ),
    );
  }

  async function ok(command: ProfileCommand) {
    const result = await apply(command);
    expect(result).toMatchObject({ ok: true });

    return result;
  }

  return {
    get host() {
      return host;
    },
    list,
    apply,
    ok,
    effects,
    route,
    machine,
    sources,
    async reload() {
      host = await host.harness.reload(plugin);
      stub();
    },
  };
}

it("fences stale Web edits and bindings through reassignment and two reopens without touching Mobile", async () => {
  const h = await setup();
  await h.ok(create);
  const current = async () => (await h.list()).profiles[0]!;
  await h.ok({
    action: "assign",
    ...target(await current()),
    projectId: "mobile",
    local: { ...emptyLocal(), instructions: "Mobile only" },
  });

  const mobile = async () =>
    (await h.list("mobile")).profiles[0]!.assignments[0]!;

  const before = await mobile();
  const web = await current();
  const old = assignmentRef(web.assignments[0]!);

  const edit = {
    action: "edit" as const,
    ...target(web),
    assignment: old,
    local: { ...emptyLocal(), instructions: "Old" },
  };

  const binding = {
    action: "bind" as const,
    ...target(web),
    assignment: old,
    job: {
      source: "state-machine" as const,
      sourceId: "m",
      registration: (await h.list()).jobs[0]!.registration,
    },
  };

  await h.ok({ ...binding });
  const bound = await current();
  await h.ok({
    action: "remove",
    ...target(bound),
    assignment: assignmentRef(bound.assignments[0]!),
  });
  await h.ok({
    action: "assign",
    ...target((await h.list(null)).profiles[0]!),
    projectId: "web",
    local: emptyLocal(),
  });
  await h.reload();
  await h.reload();
  const fresh = await current();
  const a = fresh.assignments[0]!;
  expect(a.assignmentId).not.toBe(old.assignmentId);
  expect(a.generation).toBe(old.generation + 1);
  expect(a.bindings).toEqual([]);

  for (const cmd of [edit, binding]) {
    expect(await h.apply(cmd)).toMatchObject({ reason: "stale" });
    expect(await h.apply({ ...cmd, ...target(fresh) })).toMatchObject({
      reason: "stale",
    });
  }

  expect(await current()).toEqual(fresh);
  expect(await mobile()).toEqual(before);
  expect(JSON.stringify(await h.list())).not.toContain("Mobile only");
  const next = { ...edit, ...target(fresh), assignment: assignmentRef(a) };
  const one = await h.apply(next, "reviewed");
  expect(one.ok).toBe(true);
  expect(await h.apply(next, "reviewed")).toEqual(one);
  expect((await current()).assignments[0]!.revision).toBe(a.revision + 1);
  expect(h.effects).not.toHaveBeenCalled();
});

it("binds by source and project, keeps independent schedules, pins role revisions and retires handles", async () => {
  const h = await setup();

  const job = (await h.host.harness.callRpc("automations_create", {
    projectId: "web",
    name: "Hourly",
    enabled: false,
    trigger: { triggerType: "schedule", cron: "0 * * * *", timezone: "UTC" },
    origin: "human",
    execution: { mode: "script", interpreter: "sh", script: "echo hello" },
  })) as { id: string };

  const db = h.host.api.storage.database();

  const original = db
    .prepare("SELECT id,enabled,next_run_at,run_count FROM automations")
    .all();

  const current = async () => (await h.list()).profiles[0]!;
  await h.ok(create);

  for (const { source, sourceId, registration } of (await h.list()).jobs) {
    const p = await current();

    const cmd = {
      action: "bind" as const,
      ...target(p),
      assignment: assignmentRef(p.assignments[0]!),
      job: { source, sourceId, registration },
    };

    await h.ok(cmd);
    const after = await current();
    expect(
      await h.apply({
        ...cmd,
        ...target(after),
        assignment: assignmentRef(after.assignments[0]!),
      }),
    ).toMatchObject({ reason: "bound" });
  }

  const registration = (await h.list()).registration;
  await h.reload();
  const p = await current();
  expect(p.assignments[0]!.bindings).toHaveLength(3);
  expect(
    await h.apply(
      { action: "enable", ...target(p) },
      "hold",
      admin,
      registration,
    ),
  ).toMatchObject({ reason: "changed" });
  await h.ok({
    action: "update",
    ...target(p),
    role: { ...role, handle: "checks" },
  });
  expect(await h.apply(create)).toMatchObject({
    reason: "duplicate",
    profileId: null,
  });
  expect(
    (await current()).assignments[0]!.bindings.map((b) => b.roleRevision),
  ).toEqual([1, 1, 1]);
  h.machine.name = "Pipeline";
  h.route.name = "Issues";
  const reopened = h.host.api.storage.database();
  reopened
    .prepare("UPDATE automations SET name=? WHERE id=?")
    .run("Digest", job.id);
  expect((await h.list()).jobs.map((j) => j.name)).toEqual([
    "Digest",
    "Pipeline",
    "Issues",
  ]);
  h.sources[0]!.enabled = false;
  expect((await h.list()).sources).toContainEqual({
    source: "sentry",
    state: "disabled",
  });
  expect((await h.list()).jobs).toHaveLength(2);
  const updated = await current();
  await h.ok({
    action: "unbind",
    ...target(updated),
    assignment: assignmentRef(updated.assignments[0]!),
    job: { source: "sentry", sourceId: "r" },
  });
  await h.ok({ action: "archive", ...target(await current()) });
  expect((await h.list()).profiles).toEqual([]);
  expect(
    reopened
      .prepare("SELECT id,enabled,next_run_at,run_count FROM automations")
      .all(),
  ).toEqual(original);
  expect(reopened.pragma("foreign_key_check")).toEqual([]);
  expect(h.effects).not.toHaveBeenCalled();
});

it("requires a live verified owner, reconciles duplicate submissions and preserves independent pauses", async () => {
  const h = await setup();
  await expect(
    h.host.harness.callRpc("bot_profiles_list", { projectId: null }),
  ).rejects.toThrow(/Verify/);
  await expect(h.apply(create, "phone", phone)).rejects.toThrow(/Verify/);

  for (const handle of ["luna", "A", "", "a".repeat(41), "@test"])
    await expect(
      h.apply({ ...create, role: { ...role, handle } }),
    ).rejects.toThrow();
  expect(await h.apply({ ...create, projectId: "unknown" })).toMatchObject({
    reason: "unavailable",
  });

  const [one, two] = await Promise.all([
    h.apply(create, "same"),
    h.apply(create, "same"),
  ]);

  expect(one.ok).toBe(true);
  expect(two).toEqual(one);
  expect(
    await h.apply({ ...create, projectId: "mobile" }, "same"),
  ).toMatchObject({ reason: "changed" });
  const first = (await h.list()).profiles[0]!;
  expect(first.state).toBe("draft");
  await h.ok({ action: "enable", ...target(first) });
  await h.ok({ ...create, role: { ...role, handle: "writer" } });
  const second = (await h.list()).profiles[1]!;
  await h.ok({ action: "enable", ...target(second) });
  expect(
    (
      await h.apply(
        { action: "pause", ...target((await h.list()).profiles[1]!) },
        "individual",
        phone,
      )
    ).ok,
  ).toBe(true);

  const all = (await h.list()).profiles.map((p) =>
    assignmentRef(p.assignments[0]!),
  );

  const pause = await h.apply(
    { action: "pauseProject", projectId: "web", group: null, assignments: all },
    "batch",
  );

  expect(pause).toMatchObject({ ok: true, conflicts: [all[1]!.assignmentId] });

  if (!pause.ok) throw new Error("Missing pause receipt");
  await h.ok({
    action: "resumeProject",
    projectId: "web",
    group: "batch",
    assignments: pause.changed,
  });
  expect((await h.list()).profiles.map((p) => p.state)).toEqual([
    "active",
    "paused",
  ]);
  expect(h.effects).not.toHaveBeenCalled();
});

it("offers only a private proposal to the thread owner and never turns a tool call into an effect", async () => {
  const h = await setup();
  const harness = h.host.harness;
  harness.experimental_setTeamMembers([
    {
      userId: "local-owner",
      role: "owner",
      displayName: "Alex",
      handle: "alex",
      avatarUrl: null,
      githubLogin: null,
    },
  ]);
  harness.experimental_setThreadOwner("chat", "local-owner");

  const draft = {
    name: "Review",
    role: "Review releases",
    sources: "GitHub",
    reads: [
      {
        operation: "github.checks.read",
        purpose: "Review release checks",
        required: true,
      },
    ],
    trigger: "Tomorrow",
  };

  await expect(
    harness.callAgentTool(
      "omnyo_propose_bot",
      { ...draft, reads: [{ ...draft.reads[0], operation: "github.post" }] },
      { threadId: "chat", projectId: "web" },
    ),
  ).rejects.toThrow();

  const result = await harness.callAgentTool("omnyo_propose_bot", draft, {
    threadId: "chat",
    projectId: "web",
  });

  expect(JSON.stringify(result)).not.toContain(draft.role);
  expect((await h.list()).profiles).toEqual([]);

  const proposal = (await harness.callRpc(
    "bot_profile_proposal",
    { threadId: "chat" },
    admin,
  )) as { proposalId: string };

  expect(proposal).toMatchObject(draft);
  const approved = { ...create, proposalId: proposal.proposalId };

  const [first, retry] = await Promise.all([
    h.apply(approved, "single-proposal"),
    h.apply(approved, "single-proposal"),
  ]);

  expect(first).toMatchObject({ ok: true, profileId: expect.any(String) });
  expect(retry).toEqual(first);
  expect(await h.apply(approved)).toMatchObject({ reason: "stale" });
  expect((await h.list()).profiles).toMatchObject([
    { profileId: first.profileId },
  ]);
  expect(
    await harness.callRpc("bot_profile_proposal", { threadId: "chat" }, admin),
  ).toBeNull();
  expect(h.effects).not.toHaveBeenCalled();
});

it("grants a single linked rule, honors the live assignment, and never enables the schedule", () =>
  exerciseLinkedRule(false));

it("only lists a background grant until the linked rule changes", () =>
  exerciseLinkedRule(true));

async function exerciseLinkedRule(unattended: boolean) {
  let reader: BotSourceReader | undefined;
  let index: BotSourceDirectory["githubWatch"];
  const resourceId = unattended ? "github:37:acme/web#84" : "14";

  const read = vi.fn<BotSourceAdapter["read"]>(async (_call, authorize) => {
    authorize();

    return { receiptId: "github-receipt" };
  });

  const adapter: BotSourceAdapter = {
    contract: "scoped-read-v1",
    describe: async () => ({
      kind: "connected",
      accountId: "maya",
      accountLabel: "Maya",
      organizationId: "acme",
      resourceId,
      resourceLabel: "acme/web",
      operations: ["github.checks.read"],
      connectionRevision: "1",
      validatedAt: Date.now(),
      validUntil: Date.now() + 60000,
    }),
    test: async (_scope, _rev, authorize) => authorize(),
    read,
    cancel: async () => {},
    reconcile: async () => "unknown",
  };

  const h = await setup({
    registerReader(next, watch) {
      index = watch;
      reader = next;
    },
    register() {
      throw new Error("Unexpected adapter");
    },
    read: async () => {
      throw new Error("Unexpected admission");
    },
    activeGrantSession: (user, session) =>
      user === "local-owner" && session === "A",
    checkScope: (scope) =>
      scope.hostId === "mac" || scope.hostId === "coordinator"
        ? "allowed"
        : "host-policy",
    inspect: (pluginId) => ({
      kind: "active",
      pluginId,
      artifact: "verified",
      publisher: "Omnyo",
      version: "0.2.3",
      registrationId: "active",
      adapter,
    }),
  });

  const rpc = (method: string, input: unknown) =>
    h.host.harness.callRpc(method, input, admin);

  await rpc("automations_create", {
    projectId: "web",
    name: "Report",
    enabled: false,
    trigger: { triggerType: "schedule", cron: "0 * * * *", timezone: "UTC" },
    origin: "human",
    execution: { mode: "script", interpreter: "sh", script: "echo hello" },
  });
  await h.ok(create);
  const current = async () => (await h.list()).profiles[0]!;
  const p = await current();

  const job = (await h.list()).jobs.find(
    (item) => item.source === "automation",
  )!;

  await h.ok({
    action: "bind",
    ...target(p),
    assignment: assignmentRef(p.assignments[0]!),
    job: {
      source: job.source,
      sourceId: job.sourceId,
      registration: job.registration,
    },
  });
  const a = (await current()).assignments[0]!;
  const selection = { projectId: "web", assignmentId: a.assignmentId };

  const { rules } = botAccessContract.bot_access_list.output.parse(
    await rpc("bot_access_list", selection),
  );

  expect(rules).toMatchObject([{ id: job.sourceId, name: "Report" }]);

  const scope = {
    ...selection,
    profileId: p.profileId,
    workspaceId: "installation-one",
    generation: a.generation,
    assignmentRevision: a.revision,
    audience: "private",
    hostId: "mac",
    operation: "github.checks.read",
    accountId: "maya",
    organizationId: "acme",
    resourceId,
    purpose: "Explain a failed check",
    unattended,
    rule: { id: job.sourceId, revision: rules[0]!.revision },
  };

  const key = { projectId: "web", operationId: "checks", revision: 1 };
  const { projectId, ...detail } = scope;
  await rpc("bot_access_save", { ...key, required: true, scope: detail });

  const review = async () =>
    accessView.parse(await rpc("bot_access_review", key));

  const pending = await review();
  expect(pending.status).toBe("review");

  const ready = accessView.parse(
    await rpc("bot_access_allow", {
      ...key,
      reviewId: pending.connection!.reviewId,
      duration: "rule",
      expiresAt: null,
    }),
  );

  expect(ready.status).toBe("ready");
  const db = h.host.api.storage.database();
  expect(db.prepare("SELECT enabled,run_count FROM automations").get()).toEqual(
    { enabled: 0, run_count: 0 },
  );

  const call = {
    grantId: ready.grant!.id,
    grantRevision: 1,
    scope: { ...scope, principalId: "local-owner" },
    operationKey: "one",
  };

  if (!reader || !index) throw new Error("Missing read owner");
  const watches = () => index!.grants("local-owner", "acme/web", 84);
  expect(watches()).toEqual([]);
  await expect(reader("workspace-github", call)).rejects.toThrow();
  await h.ok({ action: "enable", ...target(await current()) });
  expect(watches()).toHaveLength(unattended ? 1 : 0);
  const grant = watches()[0];

  if (grant) {
    expect(index.current(grant)).toBe(true);
    expect(
      index.current({ ...grant, grantRevision: grant.grantRevision + 1 }),
    ).toBe(false);
    expect(
      index.current({
        ...grant,
        scope: { ...grant.scope, resourceId: "github:37:acme/web#85" },
      }),
    ).toBe(false);
  }

  await expect(reader("sentry", call)).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  expect(await reader("workspace-github", call)).toEqual({
    state: "completed",
    receiptId: "github-receipt",
  });
  db.prepare("UPDATE automations SET updated_at=updated_at+1 WHERE id=?").run(
    job.sourceId,
  );
  expect((await review()).status).toBe("rule-changed");
  expect(watches()).toEqual([]);

  if (grant) expect(index.current(grant)).toBe(false);
  await expect(
    reader("workspace-github", { ...call, operationKey: "two" }),
  ).rejects.toThrow();
  await h.ok({
    action: "remove",
    ...target(await current()),
    assignment: assignmentRef(a),
  });
  await h.ok({
    action: "assign",
    ...target((await h.list(null)).profiles[0]!),
    projectId,
    local: emptyLocal(),
  });
  expect((await review()).status).toBe("assignment-changed");
  await expect(reader("workspace-github", call)).rejects.toThrow();
  expect(read).toHaveBeenCalledOnce();
  expect(h.effects).not.toHaveBeenCalled();
}

function screenRpc(h: Awaited<ReturnType<typeof setup>>) {
  return Object.fromEntries(
    Object.keys(profileContract).map((method) => [
      method,
      (input: unknown) => h.host.harness.callRpc(method, input, admin),
    ]),
  );
}

it("rejects empty and reserved fields in place, previews locally and saves a starter inactive", async () => {
  const h = await setup();

  const open = (path: string) =>
    renderSlot(
      { component: BotProfiles },
      { path },
      { projectScope: { projectId: "web" }, rpc: screenRpc(h) },
    );

  const directory = open("");
  fireEvent.click(await screen.findByText("New bot"));
  expect(directory.navigateCalls).toMatchObject([
    { options: { subPath: "new-bot" } },
  ]);
  directory.unmount();
  const blank = open("new-bot");
  fireEvent.click(await screen.findByText("Save inactive"));
  expect(document.activeElement).toBe(screen.getByLabelText(/^Name/));
  fireEvent.click(screen.getByText("Cancel"));
  expect(blank.navigateCalls).toMatchObject([{ options: { subPath: "" } }]);
  blank.unmount();
  const examples = open("");
  fireEvent.click(await screen.findByLabelText("Try example Reviewer"));
  expect(screen.getByText(/Local sample/)).toBeTruthy();
  expect((await h.list()).profiles).toEqual([]);
  fireEvent.click(screen.getByLabelText("Review Reviewer"));
  expect(examples.navigateCalls).toMatchObject([
    { options: { subPath: "new-bot/reviewer" } },
  ]);
  examples.unmount();
  const panel = open("new-bot/reviewer");
  fireEvent.change(await screen.findByLabelText(/^Handle/), {
    target: { value: "luna" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: /Confirm/ }));
  fireEvent.click(screen.getByText("Save inactive"));
  expect(screen.getByText(/reserved/)).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText(/^Handle/));
  fireEvent.change(screen.getByLabelText(/^Handle/), {
    target: { value: "reviewer" },
  });
  fireEvent.click(screen.getByText("Save inactive"));
  await waitFor(() => expect(panel.navigateCalls.length).toBe(1));
  expect((await h.list()).profiles).toMatchObject([
    { state: "draft", handle: "reviewer" },
  ]);
  expect(h.effects).not.toHaveBeenCalled();
});

it("opens the pinned assignment from the sidebar, reviews a job and distinguishes a project pause from a workspace pause", async () => {
  const h = await setup();
  await h.ok(create);
  const current = async () => (await h.list()).profiles[0]!;
  const profile = await current();
  const assignment = profile.assignments[0]!;
  await h.ok({ action: "enable", ...target(profile) });

  const options = {
    projectScope: { projectId: "web" },
    rpc: {
      ...screenRpc(h),
      bots_list: (input: unknown) =>
        h.host.harness.callRpc("bots_list", input, admin),
    },
  };

  const path =
    "profile/" + profile.profileId + "/web/" + assignment.assignmentId;

  const sidebar = renderSlot(
    { component: BotsSidebar },
    { subPath: "", onNavigate: vi.fn() },
    {
      ...options,
      sidebarThreads: { projects: [], threads: [], sections: [] },
    },
  );

  fireEvent.click(await screen.findByText(/Reviewer · @reviewer/));
  expect(sidebar.navigateCalls).toMatchObject([
    { method: "toPluginPanel", options: { subPath: path } },
  ]);
  sidebar.unmount();

  const detail = renderSlot({ component: BotProfiles }, { path }, options);
  fireEvent.click(await screen.findByText("Attach an existing job"));
  fireEvent.click(screen.getByLabelText("Attach Deploy"));
  expect(screen.getByText(/State Machines keeps control/)).toBeTruthy();
  fireEvent.click(screen.getByText("Cancel"));
  expect((await current()).assignments[0]!.bindings).toEqual([]);

  fireEvent.click(screen.getByText("Attach an existing job"));
  fireEvent.click(screen.getByLabelText("Attach Deploy"));
  fireEvent.click(screen.getByText("Attach job"));
  await screen.findByLabelText("Detach Deploy");
  fireEvent.click(screen.getByText("Pause in web"));
  expect(screen.getByText(/in web only. Deploy/)).toBeTruthy();
  fireEvent.click(screen.getByText("Pause in web"));
  await screen.findByText("Resume in web");
  expect((await current()).state).toBe("active");
  fireEvent.click(screen.getByLabelText("Open Deploy in State Machines"));
  expect(detail.navigateCalls).toMatchObject([
    {
      method: "experimental_navigateToPath",
      path: "/plugins/state-machines/machines/m/m",
    },
  ]);
  detail.unmount();

  const global = renderSlot(
    { component: BotProfiles },
    { path: "profile/" + profile.profileId },
    options,
  );

  fireEvent.click(await screen.findByText("Pause everywhere"));
  expect(screen.getByText(/all projects. web · Deploy/)).toBeTruthy();
  fireEvent.click(screen.getByText("Pause everywhere"));
  await screen.findByText("Resume everywhere");
  global.unmount();
  expect(await current()).toMatchObject({
    state: "paused",
    assignments: [{ state: "paused", bindings: [{ sourceId: "m" }] }],
  });
  expect(h.effects).not.toHaveBeenCalled();
});

it("keeps a selected message unchanged through duplicate correction, access loss, and cancellation", async () => {
  const h = await setup();
  await h.ok(create);
  const data = await h.list(null);
  const excerpt = "  Check only this exact line.\n";
  const cancel = vi.fn();
  const open = vi.fn();

  const mode = {
    kind: "create" as const,
    seed: { name: "Reviewer", role: "Review", threadId: "chat", excerpt },
  };

  const props = {
    data,
    initialProject: "web",
    onCancel: cancel,
    onOpen: open,
    mode,
  };

  const panel = renderSlot({ component: BotEditor }, props, {
    rpc: screenRpc(h),
  });

  expect(
    screen.getByRole("checkbox", { name: "Save automatically" }),
  ).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("checkbox", { name: /Confirm/ }));
  fireEvent.click(screen.getByText("Save inactive"));
  expect(await screen.findByText(/This handle is taken/)).toBeTruthy();
  expect(screen.getByText("Open existing bot")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText(/^Handle/));
  fireEvent.change(screen.getByLabelText(/^Handle/), {
    target: { value: "new" },
  });
  fireEvent.click(screen.getByText("Cancel"));
  expect(cancel).toHaveBeenCalledOnce();
  panel.unmount();
  renderSlot(
    { component: BotEditor },
    { ...props, data: { ...data, admin: false } },
    { rpc: screenRpc(h) },
  );
  expect(screen.getByLabelText(/^Private project/)).toHaveProperty(
    "value",
    excerpt,
  );
  expect(screen.getByLabelText(/^Handle/)).toHaveProperty("value", "new");
  expect(screen.getByText("Save inactive")).toHaveProperty("disabled", true);
  expect((await h.list()).profiles).toHaveLength(1);
  expect(open).not.toHaveBeenCalled();
});

it("ignores a late Web result, switches all private sections and requires an assignment in All projects", async () => {
  const h = await setup();
  await h.ok({
    ...create,
    local: { ...emptyLocal(), instructions: "secret web" },
  });
  const web = await h.list();
  await h.ok({
    action: "assign",
    ...target(web.profiles[0]!),
    projectId: "mobile",
    local: { ...emptyLocal(), instructions: "secret mobile" },
  });
  const mobile = await h.list("mobile");
  const all = await h.list(null);
  let resolve!: (data: ProfileList) => void;

  const wait = new Promise<ProfileList>((done) => {
    resolve = done;
  });

  function Scope() {
    const [scope, setScope] = useState<string | null>("web");
    const { data } = useBotProfiles(scope);

    return (
      <>
        <button onClick={() => setScope("mobile")}>Mobile</button>
        <button onClick={() => setScope(null)}>All</button>
        <output>{JSON.stringify(data)}</output>
      </>
    );
  }

  const component = renderSlot(
    { component: Scope },
    {},
    {
      rpc: {
        bot_profiles_list: (i: unknown) => {
          const { projectId } =
            profileContract.bot_profiles_list.input.parse(i);

          return projectId === "web" ? wait : projectId === null ? all : mobile;
        },
      },
    },
  );

  fireEvent.click(screen.getByText("Mobile"));
  expect(await screen.findByText(/secret mobile/)).toBeTruthy();
  await act(async () => resolve(web));
  expect(screen.queryByText(/secret web/)).toBeNull();
  fireEvent.click(screen.getByText("All"));
  await waitFor(() => expect(screen.queryByText(/secret mobile/)).toBeNull());
  component.unmount();
  expect(all.profiles).toHaveLength(1);
  const id = all.profiles[0]!.profileId;

  const panel = renderSlot(
    { component: BotProfiles },
    { path: "profile/" + id },
    { rpc: screenRpc(h) },
  );

  expect(await screen.findByText("Project assignments")).toBeTruthy();
  expect(screen.queryByText("Edit assignment")).toBeNull();
  expect(screen.queryByText(/secret/)).toBeNull();
  const calls = panel.rpcCalls.length;
  await panel.emitRealtime("automations", { kind: "bot-profiles-changed" });
  expect(panel.rpcCalls.length).toBeGreaterThan(calls);
});

it("holds an older plugin without losing a draft or making a second write after a lost response", async () => {
  const h = await setup();
  const rpc = screenRpc(h);

  const save = vi.fn(async (input: unknown) => {
    await h.host.harness.callRpc("bot_profile_apply", input, admin);
    throw new Error("Lost response");
  });

  const panel = renderSlot(
    { component: BotProfiles },
    { path: "new-bot" },
    { projectScope: { projectId: "web" }, rpc },
  );

  fireEvent.change(await screen.findByLabelText(/^Name/), {
    target: { value: "Recover me" },
  });
  panel.unmount();

  const old = renderSlot(
    { component: BotProfiles },
    { path: "new-bot" },
    {
      projectScope: { projectId: "web" },
      rpc: { bot_profiles_list: () => ({ version: 0 }) },
    },
  );

  expect(await screen.findByText(/Profiles unavailable/)).toBeTruthy();
  expect(screen.queryByText("Save inactive")).toBeNull();
  old.unmount();

  const current = renderSlot(
    { component: BotProfiles },
    { path: "new-bot" },
    {
      projectScope: { projectId: "web" },
      rpc: { ...rpc, bot_profile_apply: save },
    },
  );

  expect(await screen.findByLabelText(/^Name/)).toHaveProperty(
    "value",
    "Recover me",
  );
  fireEvent.change(screen.getByLabelText(/^Handle/), {
    target: { value: "recovery" },
  });
  fireEvent.change(screen.getByLabelText(/^Shared/), {
    target: { value: "Check" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: /Confirm/ }));
  fireEvent.click(screen.getByText("Save inactive"));
  await waitFor(() => expect(current.navigateCalls.length).toBe(1));
  expect(save).toHaveBeenCalledOnce();
  expect((await h.list()).profiles).toHaveLength(1);
});

it("acknowledges proposal review once and respects dismissal during the read", async () => {
  let decline!: (reason: Error) => void;

  const load = vi.fn(
    () =>
      new Promise<never>((_, reject) => {
        decline = reject;
      }),
  );

  const banner = renderSlot(
    { component: ProposalBanner },
    {},
    {
      composer: { scope: { kind: "thread", threadId: "chat" }, text: "" },
      rpc: { bot_profile_proposal: load },
    },
  );

  await banner.emitRealtime("automations", {
    kind: "bot-proposal",
    threadId: "chat",
  });
  const review = await screen.findByRole("button", { name: "Review bot" });
  fireEvent.click(review);
  fireEvent.click(review);
  expect(load).toHaveBeenCalledOnce();
  expect(review.getAttribute("aria-busy")).toBe("true");
  fireEvent.click(screen.getByText("Dismiss"));
  await act(async () => decline(new Error("Unavailable")));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText("Review bot")).toBeNull();
});

it("marks the selected draft busy and clears it after an unavailable handoff", async () => {
  const h = await setup();
  const data = await h.list();
  let decline!: (reason: Error) => void;

  const load = vi.fn(
    () =>
      new Promise<never>((_, reject) => {
        decline = reject;
      }),
  );

  renderSlot(
    { component: BotProfiles },
    { path: "" },
    {
      projectScope: { projectId: "web" },
      rpc: {
        bot_profiles_list: () => ({
          ...data,
          drafts: [{ name: "Reviewer", draftId: "draft", projectId: "web" }],
        }),
        bot_profile_open_draft: load,
      },
    },
  );

  const draft = await screen.findByRole("button", {
    name: /Review draft · Reviewer/,
  });

  fireEvent.click(draft);
  fireEvent.click(draft);
  expect(load).toHaveBeenCalledOnce();
  expect(draft.getAttribute("aria-busy")).toBe("true");
  await act(async () => decline(new Error("Unavailable")));
  expect(await screen.findByText(/Draft unavailable/)).toBeTruthy();
  expect(draft.hasAttribute("disabled")).toBe(false);
});

it("reviews only the selected text, restores selection and returns to the original private chat", async () => {
  const h = await setup();
  const threadId = "thread-with-selection";

  const message = {
    id: "m1",
    threadId,
    role: "assistant" as const,
    text: "Before. Only this. After.",
    sourceSeqEnd: 2,
    experimental_messageSeq: 1,
  };

  const options = {
    projectScope: { projectId: "web" },
    composer: {
      scope: { kind: "thread" as const, threadId },
      text: "Keep my unsent draft",
    },
    rpc: screenRpc(h),
  };

  const popup = vi.fn(() => true);

  function Selection() {
    const composer = useComposer();

    return (
      <>
        <p>{message.text}</p>
        <button
          onClick={() =>
            messageBot({
              openPanel: () => false,
              message,
              threadId,
              selectedText: window.getSelection()?.toString(),
              composer: { ...composer, experimental_openPopup: popup },
            })
          }
        >
          Review selection
        </button>
      </>
    );
  }

  const original = renderSlot({ component: Selection }, {}, options);
  const node = screen.getByText(message.text).firstChild!;
  const range = document.createRange();
  range.setStart(node, 8);
  range.setEnd(node, 18);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);

  function open() {
    fireEvent.click(screen.getByText("Review selection"));
    expect(popup).toHaveBeenCalledWith("review-bot");
    const panel = renderSlot({ component: ChatBot }, {}, options);
    fireEvent.click(screen.getByText("Review bot"));

    return panel;
  }

  const first = open();
  expect(await screen.findByLabelText(/^Private project/)).toHaveProperty(
    "value",
    "Only this.",
  );
  selection.removeAllRanges();
  fireEvent.click(screen.getByText("Cancel"));
  first.unmount();
  await waitFor(() => expect(selection.toString()).toBe("Only this."));
  const panel = open();
  fireEvent.change(await screen.findByLabelText(/^Name/), {
    target: { value: "Report" },
  });
  fireEvent.change(screen.getByLabelText(/^Handle/), {
    target: { value: "report" },
  });
  fireEvent.change(screen.getByLabelText(/^Shared responsibility/), {
    target: { value: "Report changes" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: /Confirm/ }));
  message.text = "A different source";
  fireEvent.click(screen.getByText("Save inactive"));
  await waitFor(() => expect(panel.navigateCalls).toHaveLength(1));
  expect(original.composer.text).toBe("Keep my unsent draft");
  const p = (await h.list()).profiles[0]!;
  const a = p.assignments[0]!;
  expect(a.local?.instructions).toBe("Only this.");
  const path = "profile/" + p.profileId + "/web/" + a.assignmentId;
  expect(panel.navigateCalls).toMatchObject([
    { method: "toPluginPanel", options: { subPath: path, open: "here" } },
  ]);
  panel.unmount();
  const detail = renderSlot({ component: BotProfiles }, { path }, options);
  fireEvent.click(await screen.findByText("Return to private chat"));
  expect(detail.navigateCalls).toMatchObject([
    { method: "toThread", threadId },
  ]);
  expect(h.effects).not.toHaveBeenCalled();
});

it("keeps a reminder in chat or opens the standalone scheduler without creating a profile", async () => {
  const h = await setup();
  const text = "Check my release tomorrow";

  const show = () =>
    renderSlot(
      { component: ChatBot },
      {},
      {
        composer: { scope: { kind: "thread", threadId: "chat" }, text },
        rpc: screenRpc(h),
      },
    );

  const once = show();
  fireEvent.click(screen.getByText("Use once"));
  expect(once.navigateCalls).toEqual([]);
  once.unmount();
  const schedule = show();
  fireEvent.click(screen.getByText("Schedule only"));
  expect(schedule.navigateCalls).toMatchObject([
    {
      method: "toCompose",
      options: { initialPrompt: "Create a new Omnyo automation to " + text },
    },
  ]);
  schedule.unmount();
  show();
  fireEvent.click(screen.getByText("Review bot"));
  expect(await screen.findByLabelText(/^Shared responsibility/)).toHaveProperty(
    "value",
    text,
  );
  fireEvent.click(screen.getByText("Cancel"));
  expect((await h.list()).profiles).toEqual([]);
  expect(h.effects).not.toHaveBeenCalled();
});

it("keeps pinned instructions on the reviewed role and rejects other owners and revoked sessions", async () => {
  const h = await setup();
  await h.ok({ ...create, local: { ...emptyLocal(), pinned: true } });
  const p = (await h.list()).profiles[0]!;
  await h.ok({
    action: "update",
    ...target(p),
    role: { ...role, role: "Other work" },
  });
  const updated = (await h.list()).profiles[0]!;
  expect(updated.assignments[0]!.pinnedRole?.role).toBe(role.role);

  const foreign = {
    ...admin,
    experimental_humanActionContext: {
      ...admin.experimental_humanActionContext,
      ownerKey: "other",
    },
  };

  expect((await h.list(null, foreign)).profiles).toEqual([]);
  expect(await h.apply(create, "foreign", foreign)).toMatchObject({
    reason: "duplicate",
    profileId: null,
  });
  expect(
    await h.apply(
      { action: "archive", ...target(updated) },
      "archive",
      foreign,
    ),
  ).toMatchObject({ reason: "stale" });
  const stale = h.host.harness;
  await h.reload();
  await expect(
    stale.callRpc("bot_profiles_list", { projectId: null }, admin),
  ).rejects.toThrow();
  expect((await h.list()).profiles).toEqual([updated]);
});

it("hands a private draft from a confirmed phone to the administrator without granting create access", async () => {
  const h = await setup();
  const { registration } = await h.list();

  const request = {
    registration,
    draft: {
      draftId: "phone-draft",
      projectId: "web",
      role,
      local: { ...emptyLocal(), instructions: "Only Web" },
      proposalId: null,
    },
  };

  const send = () =>
    h.host.harness.callRpc("bot_profile_share_draft", request, phone);

  expect(await send()).toEqual(await send());
  expect((await h.list()).profiles).toEqual([]);
  expect((await h.list("mobile")).drafts).toEqual([]);
  expect((await h.list()).drafts).toEqual([
    { name: "Reviewer", draftId: "phone-draft", projectId: "web" },
  ]);
  const input = { draftId: "phone-draft" };
  await expect(
    h.host.harness.callRpc("bot_profile_open_draft", input, phone),
  ).rejects.toThrow(/Verify/);
  await h.reload();
  expect(
    await h.host.harness.callRpc("bot_profile_open_draft", input, admin),
  ).toEqual(request.draft);
  const command = { ...create, ...request.draft };
  await h.ok(command);
  expect((await h.list()).drafts).toEqual([]);
  expect(
    await h.apply({ ...command, role: { ...role, handle: "other" } }),
  ).toMatchObject({ reason: "stale" });
  expect(h.effects).not.toHaveBeenCalled();
});

it("reviews private learning at creation and records consent for only the new assignment", async () => {
  let live = "current";
  let assignments: Parameters<BotSourceDirectory["registerReader"]>[2];

  const h = await setup({
    learningRegistration: () => live,
    registerReader(_, __, read) {
      assignments = read;
    },
    register() {
      throw new Error("Unexpected adapter");
    },
    read: async () => {
      throw new Error("Unexpected read");
    },
    activeGrantSession: () => false,
    checkScope: () => "allowed",
    inspect: () => ({ kind: "unsupported" }),
  });

  const data = await h.list(null);
  const onOpen = vi.fn();

  const panel = renderSlot(
    { component: BotEditor },
    {
      data,
      mode: {
        kind: "create" as const,
        seed: { name: "Reviewer", role: "Review", excerpt: "Exact excerpt" },
      },
      initialProject: "proj_personal",
      onCancel: vi.fn(),
      onOpen,
    },
    { rpc: screenRpc(h) },
  );

  const automatic = screen.getByRole("checkbox", {
    name: "Save automatically",
  });

  expect(automatic).toHaveProperty("checked", true);
  fireEvent.click(automatic);
  fireEvent.click(screen.getByRole("checkbox", { name: /Confirm/ }));
  const handle = screen.getByLabelText(/^Handle/);
  fireEvent.change(handle, { target: { value: "luna" } });
  fireEvent.click(screen.getByText("Save inactive"));
  expect(document.activeElement).toBe(handle);
  expect(automatic).toHaveProperty("checked", false);
  expect(screen.getByLabelText(/^Private project/)).toHaveProperty(
    "value",
    "Exact excerpt",
  );
  fireEvent.change(handle, { target: { value: "reviewer" } });
  fireEvent.click(automatic);
  fireEvent.click(screen.getByText("Save inactive"));
  await waitFor(() => expect(onOpen).toHaveBeenCalledOnce());
  panel.unmount();
  expect(assignments!("installation-one")).toMatchObject([
    { active: false, automaticLearning: true },
  ]);
  live = "new";
  expect(
    await h.apply({ ...create, automaticLearning: "current" }),
  ).toMatchObject({ ok: false, reason: "changed" });
  await h.ok({ ...create, role: { ...role, handle: "worker" } });
  expect(assignments!("installation-one")).toMatchObject([
    { automaticLearning: true },
    { automaticLearning: false },
  ]);
  expect(h.effects).not.toHaveBeenCalled();
});

async function openImportPanel() {
  vi.stubGlobal("crypto", webcrypto);
  const h = await setup();
  h.host.harness.sdk.stub("hosts.list", async () => []);
  const app = await loadPluginApp(() => import("../app.js"));
  renderSlot(
    { component: app.navPanels[0]!.component },
    { subPath: "import" },
    {
      pluginId: "automations",
      projectScope: { projectId: "web" },
      rpc: Object.fromEntries(
        ["workflow_options", ...Object.keys(profileRpcContract)].map(
          (method) => [
            method,
            (input: unknown) => h.host.harness.callRpc(method, input, admin),
          ],
        ),
      ),
    },
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Import or export a profile" }),
  );
  const select = screen.getByLabelText("Destination project");
  await waitFor(() =>
    expect(select.querySelector("option[value=web]")).toBeTruthy(),
  );
  fireEvent.change(select, { target: { value: "web" } });

  const picker = screen.getByLabelText(
    "Omnyo profile package or Markdown role",
  );

  await waitFor(() => expect(picker.matches(":disabled")).toBe(false));

  return h;
}

async function uploadRole(filename: string, text: string) {
  const picker = screen.getByLabelText(
    "Omnyo profile package or Markdown role",
  );

  await waitFor(() => expect(picker.matches(":disabled")).toBe(false));

  const bytes = new TextEncoder().encode(text);
  fireEvent.change(picker, {
    target: {
      files: [
        {
          name: filename,
          size: bytes.length,
          arrayBuffer: async () => bytes.buffer,
        },
      ],
    },
  });

  await screen.findByText(/Selected version/);
}

it("saves the reviewed Markdown role through the Bots import panel without a connected host", async () => {
  const h = await openImportPanel();
  const role = "R".repeat(4000);
  await uploadRole("role.md", role);

  const name = "N".repeat(100);
  fireEvent.change(screen.getByLabelText("Profile name"), {
    target: { value: name },
  });
  fireEvent.change(screen.getByLabelText("Handle without @"), {
    target: { value: "triage" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Review profile" }));
  await screen.findByText(role);
  expect((await h.list()).profiles).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Save disabled draft" }));
  await screen.findByRole("heading", { name: "@triage saved · Disabled" });
  expect((await h.list()).profiles).toMatchObject([
    {
      state: "draft",
      name,
      role,
      assignments: [{ bindings: [], local: emptyLocal() }],
    },
  ]);
  expect(h.effects).not.toHaveBeenCalled();
});

it("reopens the same package, cancels a real conflict and exports an independent disabled copy", async () => {
  const h = await openImportPanel();
  const button = (name: string) => screen.getByRole("button", { name });

  const choose = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  const pkg = {
    schemaVersion: 1,
    kind: "omnyo-profile",
    packageId: "triage",
    revision: 7,
    profile: {
      name: "Reports",
      handle: "triage",
      role: "Review reports.",
      capabilities: ["issues.read"],
      skills: [
        {
          id: "reports.sort",
          sha256: "ac".repeat(32),
          version: "1.0.2",
          required: true,
        },
      ],
      schedules: [
        {
          id: "morning",
          hostTarget: "local",
          trigger: {
            kind: "weekly",
            weekday: 1,
            time: "09:00",
            timezone: "Europe/Berlin",
          },
        },
      ],
    },
  };

  const upload = (value: typeof pkg) =>
    uploadRole("reports.omnyoprofile", JSON.stringify(value));

  await upload(pkg);
  fireEvent.click(button("Review profile"));
  await screen.findByText(/Required skills are missing/);
  expect(screen.getByText(/Unsupported here/)).toBeTruthy();
  expect(screen.getByText(/Disabled · Host local/)).toBeTruthy();
  fireEvent.click(button("Save disabled draft"));
  await screen.findByRole("heading", { name: "@triage saved · Disabled" });
  fireEvent.click(button("Done"));
  await upload(pkg);
  fireEvent.click(button("Review profile"));
  await screen.findByRole("heading", { name: "Previously imported" });

  const [first] = (await h.list()).profiles;
  await h.ok({
    action: "update",
    ...target(first!),
    role: {
      ...role,
      name: "Reports",
      handle: "triage",
      role: "Local edit",
      playbook: "Private playbook",
    },
  });

  const incoming = {
    ...pkg,
    revision: 8,
    profile: { ...pkg.profile, role: "Incoming edit" },
  };

  fireEvent.click(button("Change destination"));
  choose("Workspace profile", first!.profileId);
  await upload(incoming);
  await screen.findByText(/Selected version 8/);
  fireEvent.click(button("Review profile"));
  await screen.findByLabelText("Choose role");
  expect(button("Save disabled update").matches(":disabled")).toBe(true);
  expect(screen.getByText("Local edit")).toBeTruthy();
  expect(screen.getByText("Incoming edit")).toBeTruthy();
  fireEvent.click(button("Keep existing"));
  expect((await h.list()).profiles).toMatchObject([
    { role: "Local edit", revision: 2 },
  ]);
  expect(document.activeElement).toBe(button("Import or export a profile"));

  fireEvent.click(button("Import or export a profile"));
  await upload(incoming);
  fireEvent.click(button("Review profile"));
  await screen.findByRole("heading", { name: "Two profiles share a handle" });
  fireEvent.click(button("Save as a new profile"));
  choose("Handle without @", "triage-web");
  fireEvent.click(button("Review profile"));
  await screen.findByRole("heading", { name: "Review disabled draft" });
  fireEvent.click(button("Save disabled draft"));
  await screen.findByRole("heading", { name: "@triage-web saved · Disabled" });
  fireEvent.click(button("Done"));
  await screen.findByRole("option", { name: /Update Reports \(@triage-web\)/ });

  const profiles = (await h.list()).profiles;
  expect(profiles).toHaveLength(2);
  const copy = profiles.find((p) => p.handle === "triage-web")!;
  expect(copy.profileId).not.toBe(first!.profileId);
  expect(copy).toMatchObject({
    name: "Reports",
    state: "draft",
    role: "Incoming edit",
    playbook: "",
    assignments: [{ bindings: [], local: emptyLocal() }],
  });
  choose("Workspace profile", copy.profileId);
  fireEvent.click(button("Review export of @triage-web"));

  const link = await screen.findByRole("link", {
    name: "Download reviewed profile",
  });

  const text = decodeURIComponent(link.getAttribute("href")!.split(",")[1]!);
  expect(JSON.parse(text)).toEqual({
    ...incoming,
    profile: { ...incoming.profile, handle: "triage-web" },
  });

  const db = h.host.api.storage.database();

  const count = (table: string) =>
    db
      .prepare("SELECT count(*) FROM " + table)
      .pluck()
      .get();

  expect(
    [
      "profile_import_revisions",
      "bot_assignments",
      "bot_grants",
      "bot_schedules",
      "automation_runs",
    ].map(count),
  ).toEqual([2, 2, 0, 0, 0]);
  expect(h.effects).not.toHaveBeenCalled();
});

it("validates every supported starter as a portable package and rejects unavailable or changed starter provenance", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const h = await setup();

  for (const entry of recipeCatalog) {
    if (entry.unavailable) continue;
    const payload = recipePackage(entry.id);
    expect(
      await h.host.harness.callRpc(
        "workflow_profile_inspect",
        { kind: "package", text: JSON.stringify(payload) },
        admin,
      ),
    ).toEqual(payload);
  }

  const registration = (await h.list()).registration;
  const starter = { recipeId: 138, version: 1 };
  const draftId = "starter-handoff";
  await h.host.harness.callRpc(
    "bot_profile_share_draft",
    {
      registration,
      draft: {
        draftId,
        starter,
        role,
        projectId: "web",
        local: emptyLocal(),
        proposalId: null,
      },
    },
    phone,
  );
  const command = { ...create, starter, draftId };
  await expect(h.apply(command, undefined, phone)).rejects.toThrow();

  for (const invalid of [
    { recipeId: 126, version: 1 },
    { recipeId: 138, version: 2 },
  ]) {
    await expect(h.apply({ ...command, starter: invalid })).rejects.toThrow();
  }

  expect(
    await h.apply({ ...command, starter: { recipeId: 116, version: 1 } }),
  ).toMatchObject({ ok: false, reason: "changed" });
  expect((await h.list()).profiles).toEqual([]);
  const receipt = await h.apply(command, "accept");
  expect(receipt.ok).toBe(true);
  expect(await h.apply(command, "accept")).toEqual(receipt);
  expect((await h.list()).profiles).toMatchObject([
    { state: "draft", starter },
  ]);
  expect(h.effects).not.toHaveBeenCalled();
});

it("opens the registered catalog and saves a verified disabled profile with durable starter provenance", async () => {
  const h = await setup();
  const app = await loadPluginApp(() => import("../app.js"));

  const popup = app.composerCustomizations
    .flatMap((c) => c.experimental_popups ?? [])
    .find((p) => p.id === "starter-recipes")!;

  const slot = renderSlot(
    popup,
    {},
    {
      pluginId: "automations",
      context: { projectId: "web", threadId: "chat" },
      composer: {
        text: "Keep my words",
        scope: { kind: "thread", threadId: "chat" },
      },
    },
  );

  const before = structuredClone(slot.composer.draft);
  fireEvent.click(screen.getByText("Project brief"));
  fireEvent.click(screen.getByText("Create bot · Review disabled draft"));
  expect(slot.navigateCalls).toMatchObject([
    { options: { subPath: "new-bot/starter-128-v1/web" } },
  ]);
  expect(slot.composer.draft).toEqual(before);
  expect((await h.list()).profiles).toEqual([]);
  slot.unmount();

  const panel = renderSlot(
    { component: app.navPanels[0]!.component },
    { subPath: "new-bot/starter-128-v1/web" },
    {
      projectScope: { projectId: "different-sidebar-project" },
      rpc: screenRpc(h),
    },
  );

  expect(
    await screen.findByDisplayValue(recipePackage(128).profile.role),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: /Confirm/ }));
  fireEvent.click(screen.getByText("Save inactive"));
  await waitFor(() => expect(panel.navigateCalls.length).toBe(1));
  await h.reload();
  expect((await h.list()).profiles).toMatchObject([
    {
      state: "draft",
      name: "Project brief",
      starter: { recipeId: 128, version: 1 },
      assignments: [{ bindings: [] }],
    },
  ]);
  const db = h.host.api.storage.database();

  for (const table of ["bot_grants", "bot_homes", "recipe_runs", "automations"])
    expect(
      db
        .prepare("SELECT count(*) FROM " + table)
        .pluck()
        .get(),
    ).toBe(0);
  expect(h.effects).not.toHaveBeenCalled();
});
