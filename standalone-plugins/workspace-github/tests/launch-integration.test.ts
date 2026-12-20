import type { BotSourceAdapter, BotSourceDirectory, PluginApi } from "@omnyo/plugin-sdk";
import { owner as interactiveOwner, grant as exampleGrant } from "../testing/watch.js";
import { watchMigration } from "../bot-watch-store.js";
import { watchContract } from "../bot-watch-contract.js";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { createFakePluginHost, type FakePluginHost } from "../testing/plugin-host";
import github from "../server.js";
import { githubWorkflowObservationSchema } from "../auto-solve.js";
import { githubAutoSolveRequest } from "../../state-machines/src/actions/github-workflow.js";
import { registerStateMachineRpc } from "../../state-machines/src/rpc.js";
import { createStateMachineService } from "../../state-machines/src/service.js";
import { ControlledAdapter } from "../../state-machines/tests/runtime-fixtures.js";
import type { StateMachineAdapter } from "../../state-machines/src/runtime/adapter.js";
import { protectedResult, type protectedIntent } from "../launch-claims.js";

const head = "a".repeat(40);

const repo = "acme/app";

const projectId = "proj";

const owner = { userId: "local-owner", role: "owner" } as const;

const verified = { ...interactiveOwner, experimental_callerUser: owner };

const grant = {
  ...exampleGrant,
  connectionRevision: "personal:23:42:718:mac",
  scope: {
    ...exampleGrant.scope,
    projectId,
    principalId: owner.userId,
    hostId: "mac",
    resourceId: "github:718:acme/app#41",
    accountId: "personal:23",
  },
};

const machine = { experimental_caller: { kind: "plugin", pluginId: "state-machines" } } as const;

const caller = { experimental_caller: { kind: "plugin", pluginId: "automations" } } as const;

const reference = {
  kind: "private",
  assignmentId: "assignment",
  generation: 1,
  requestId: "reviewed",
};

const hosts = new Set<FakePluginHost>();

afterEach(async () => {
  for (const host of hosts) await host.harness.lifecycle.dispose();
  hosts.clear();
});

function signal() {
  let resolve!: () => void;

  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

type ThreadLookup = { deletedAt: number | null; during?: () => Promise<void> };

async function fixture(
  loss?: "home" | "instance",
  source: "pr" | "push" | "project" | "upgrade" = "pr",
) {
  const lookup: ThreadLookup = { deletedAt: null };
  const repository = { id: 718, full_name: repo };
  const now = new Date().toISOString();

  const run = {
    id: 810,
    workflow_id: 53,
    name: "Verify",
    event: source === "push" ? "push" : "pull_request",
    repository,
    head_repository: repository,
    head_branch: source === "push" ? "main" : "topic",
    head_sha: head,
    status: "completed",
    conclusion: "failure",
    created_at: now,
    html_url: "https://github.com/acme/app/actions/runs/810",
    pull_requests: source === "push" ? [] : [{ number: 41 }],
  };

  const selectedCheck = { attempt: 1, revoked: false };

  const cancelSession = {
    ...verified.experimental_humanActionContext!,
    expiresAt: Number.MAX_SAFE_INTEGER,
  };

  let expireOnInspect = false;

  const intent: z.infer<typeof protectedIntent> = {
    repo,
    repositoryId: repository.id,
    prNumber: 41,
    head,
    projectId,
    ownerId: owner.userId,
    workspaceId: grant.scope.workspaceId,
    assignmentId: grant.scope.assignmentId,
    generation: grant.scope.generation,
    watchId: "",
    epoch: 1,
    revisions: [],
    intentDigest: "b".repeat(64),
    mode: "fix",
    destination: "protected-detail",
    connection: "personal",
    evidence: { kind: "eligible" },
  };

  const grants = [grant];

  const other = {
    ...intent,
    projectId: "proj-b",
    assignmentId: "assignment-b",
    intentDigest: "d".repeat(64),
  };

  let liveHead = head;
  let issueCount = 0;
  let worktrees = 0;
  let reports = 0;
  let githubHost: FakePluginHost;

  class Adapter extends ControlledAdapter {
    async claimGithubStart(
      input: Parameters<NonNullable<StateMachineAdapter["claimGithubStart"]>>[0],
    ) {
      const result = await githubHost.harness.behavior.callRpc(
        "autoSolveClaimStart",
        input,
        machine,
      );

      issueCount++;

      return z.object({ runId: z.string() }).parse(result);
    }
    override async createHomeThread(input: Parameters<ControlledAdapter["createHomeThread"]>[0]) {
      const result = await super.createHomeThread(input);

      if (loss === "home") throw new Error("Unconfirmed home");

      return result;
    }
  }

  const adapter = new Adapter();
  let time = Date.now();

  const mount = (api: FakePluginHost["api"]) => {
    const service = createStateMachineService({
      database: api.storage.database(),
      adapter,
      clock: () => time,
    });

    registerStateMachineRpc(api, service, { listEnvironments: async () => [] });

    return service;
  };

  let sm = createFakePluginHost({ pluginId: "state-machines" });
  let service = mount(sm.api);
  hosts.add(sm);
  const barrier = signal();
  const reached = signal();

  const restricted = createFakePluginHost({
    sdk: {
      threads: {
        get: async () => {
          throw new Error("Thread unavailable");
        },
      },
    },
  });

  hosts.add(restricted);
  let pause = false;
  let disconnected = false;
  githubHost = createFakePluginHost({
    pluginId: "workspace-github",
    sdk: {
      forCaller: (user) => (user.userId === owner.userId ? githubHost.api.sdk : restricted.api.sdk),
      subscribe: () => () => {},
      projects: {
        list: async () =>
          [projectId, other.projectId].map((id) => ({
            id,
            name: "Project",
            sources: [{ type: "local_path", path: "/repo", hostId: "mac" }],
          })),
      },
      hosts: { list: async () => [{ id: "mac", name: "Mac", status: "connected" }] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      threads: {
        list: async () => [],
        get: async ({ threadId }) => {
          await lookup.during?.();

          return { id: threadId, projectId, archivedAt: null, deletedAt: lookup.deletedAt };
        },
      },
      environments: {
        list: async () => [
          {
            id: "env",
            projectId,
            hostId: "mac",
            path: "/repo",
            status: "ready",
            managed: false,
            lifecycle: { phase: "active", retireAt: null },
          },
        ],
      },
      providers: {
        list: async () => [
          { id: "codex", available: true, capabilities: { interactiveOnly: false } },
        ],
        models: async () => ({
          models: [
            {
              id: "gpt-6.2-sol",
              model: "gpt-6.2-sol",
              supportedReasoningEfforts: [{ reasoningEffort: "high" }],
            },
          ],
        }),
      },
      plugins: {
        getSettings: async () => ({ ok: true, schema: {}, values: {} }),
        callRpc: async (request) => {
          if (
            (request.pluginId === "automations" || request.pluginId === "tasks") &&
            request.method === "resolveGithubLaunchIntent"
          )
            return z
              .object({ reference: z.object({ assignmentId: z.literal(other.assignmentId) }) })
              .safeParse(request.input).success
              ? other
              : intent;

          if (
            request.pluginId === "push-notifications" &&
            request.method === "notifications.send"
          ) {
            reports++;

            return { status: "recorded", acceptedTargetCount: 0 };
          }

          if (request.pluginId !== "state-machines") throw new Error("Unexpected plugin");

          if (request.method === "sm_github_overlap" && pause) {
            pause = false;
            reached.resolve();
            await barrier.promise;
          }

          if (disconnected) throw new Error("Lost response");

          if (expireOnInspect && request.method === "sm_instance_inspect")
            cancelSession.expiresAt = 0;

          const result = await sm.harness.behavior.callRpc(request.method, request.input, {
            experimental_caller: { kind: "plugin", pluginId: "workspace-github" },
          });

          if (loss === "instance" && request.method === "sm_instance_start") {
            disconnected = true;
            throw new Error("Lost response");
          }

          return result;
        },
      },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "discover") return { repos: [{ repo, path: "/repo" }], problems: [] };

      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method === "autoSolveCleanupWorktree") {
        expect(call.input).toMatchObject({ protectedPaths: ["/repo"] });

        return { removed: true, preservedSha: "f".repeat(40) };
      }

      if (call.method === "autoSolveWorktreePath") return { path: "/worktree" };

      if (call.method === "autoSolvePrepareWorktree") {
        worktrees++;
        const { branch } = z.object({ branch: z.string() }).parse(call.input);

        return { path: "/worktree", branch, baseBranch: "main", baseSha: "f".repeat(40) };
      }

      if (call.method !== "gh") throw new Error("Unexpected host write");
      const path = z.object({ args: z.array(z.string()) }).parse(call.input).args[1];

      const data = {
        user: { id: 23, login: "reviewer" },
        "repos/acme/app": { ...repository, owner: { id: 42 }, default_branch: "main" },
        [`repos/acme/app/actions/runs?head_sha=${liveHead}&per_page=100`]: {
          total_count: 1,
          workflow_runs: [
            {
              ...run,
              head_branch: "topic",
              head_sha: liveHead,
              run_number: 1,
              run_attempt: selectedCheck.attempt,
              check_suite_id: 3,
            },
          ],
        },
        "repos/acme/app/actions/runs/810/jobs?filter=all&per_page=100": {
          total_count: 1,
          jobs: [
            {
              id: selectedCheck.attempt,
              name: "Web",
              run_id: 810,
              head_sha: liveHead,
              status: "completed",
              conclusion: "failure",
              run_attempt: selectedCheck.attempt,
            },
          ],
        },
        [`repos/acme/app/commits/${liveHead}/check-runs?filter=latest&per_page=100`]: {
          total_count: 0,
          check_runs: [],
        },
        [`repos/acme/app/commits/${liveHead}/statuses?per_page=100`]: [],
        "repos/acme/app/actions/runs?per_page=10": { workflow_runs: [run] },
        "repos/acme/app/actions/runs?per_page=20": { workflow_runs: [run] },
        "repos/acme/app/actions/runs/810": run,
        "repos/acme/app/actions/runs/810/jobs?per_page=30": { jobs: [] },
        "repos/acme/app/pulls?state=open&base=main&per_page=30": [],
        "repos/acme/app/issues/77": { number: 77, state: "open" },
        "repos/acme/other/pulls/41": {
          number: 41,
          state: "open",
          draft: false,
          head: { sha: liveHead, ref: "topic", repo: { id: 99, full_name: "acme/other" } },
          base: { repo: { id: 99, full_name: "acme/other" } },
        },
        "repos/acme/app/pulls?state=open&head=acme%3Atopic&per_page=100": [
          { number: 41 },
          { number: 42 },
        ],
        "repos/acme/app/pulls/42": {
          number: 42,
          state: "open",
          draft: false,
          head: { sha: liveHead, ref: "other-topic", repo: repository },
          base: { repo: repository },
        },
        "repos/acme/app/pulls/41": {
          node_id: "pull-41",
          merged: false,
          updated_at: now,
          number: 41,
          state: "open",
          draft: false,
          head: { sha: liveHead, ref: "topic", repo: repository },
          base: { repo: repository },
        },
      };

      const entry = Object.entries(data).find(([key]) => key === path);

      if (!entry) throw new Error("Unexpected provider read " + path);

      return { stdout: JSON.stringify(entry[1]) };
    },
  });
  hosts.add(githubHost);

  async function mountGithub(api: PluginApi) {
    let issuer: BotSourceAdapter;

    const directory: Pick<BotSourceDirectory, "githubWatch" | "read" | "register"> = {
      githubWatch: {
        grants: () => grants,
        current: (g) => !selectedCheck.revoked && grants.some((row) => g.grantId === row.grantId),
      },
      register(adapter) {
        issuer = adapter;
      },
      async read(request) {
        const receipt = await issuer.read(
          { ...request, connectionRevision: grant.connectionRevision },
          () => {
            if (selectedCheck.revoked) throw new Error("Revoked");
          },
        );

        return { state: "completed", ...receipt };
      },
    };

    Object.defineProperty(api, "experimental_botSources", { value: directory });
    await github(api);
  }

  if (source === "upgrade") {
    const { storage } = githubHost.api;
    const migrate = storage.migrate.bind(storage);
    storage.migrate = (db, statements) =>
      migrate(db, statements.slice(0, statements.indexOf(watchMigration) + 1));
  }

  await mountGithub(githubHost.api);

  const watch = async (target = intent, permission = grant) => {
    const projectId = target.projectId;

    const view = watchContract.privateChecks.output.parse(
      await githubHost.harness.behavior.callRpc(
        "privateChecks",
        {
          repo,
          number: 41,
          projectId,
          command: { kind: "watch", projectId, grantId: permission.grantId, grantRevision: 1 },
        },
        verified,
      ),
    );

    const row = view.watches[0]!;
    expect(row.hold).toBeNull();
    target.watchId = row.watchId;
    target.epoch = row.epoch;
    target.head = row.evidence!.head;
    target.revisions = row.evidence!.checks.map((check) => check.revision);
  };

  await watch();

  const invocation = {
    instanceId: "watcher",
    entryId: "entry",
    invocationId: "invoke",
    generation: 1,
    specHash: "c".repeat(64),
    projectId,
    environmentId: "env",
    deadlineAt: Date.now() + 60000,
  };

  const config = {
    triggers: "actions_failure",
    branchScope: "default-and-prs",
    reactionMode: "investigate-only",
    markNotificationRead: "never",
  };

  const check = async (attemptId: string) =>
    githubHost.harness.behavior.callRpc(
      "autoSolveStart",
      {
        ...invocation,
        attemptId,
        stateId: "check-events",
        operation: "check-events",
        context: config,
      },
      machine,
    );

  const payload =
    source === "project" || source === "upgrade"
      ? null
      : z
          .object({
            result: z.object({
              outcome: z.literal("event-found"),
              payload: z.record(z.string(), z.json()),
            }),
          })
          .parse(await check("select")).result.payload;

  const dispatch = async (attemptId: string) =>
    githubHost.harness.behavior.callRpc(
      "autoSolveStart",
      {
        ...invocation,
        attemptId,
        stateId: "dispatch-project",
        operation: "dispatch-project",
        context: { ...config, ...payload },
      },
      machine,
    );

  const bot = async (action: string, token?: string, requestId = "reviewed") =>
    protectedResult.parse(
      await githubHost.harness.behavior.callRpc(
        "githubLaunch",
        token
          ? { action, reference: { ...reference, requestId }, token }
          : { action, reference: { ...reference, requestId } },
        caller,
      ),
    );

  const db = () => githubHost.api.storage.database();

  return {
    adapter,
    dispatch,
    check,
    bot,
    async watchOtherProject() {
      const { assignmentId, projectId } = other;

      const second = {
        ...grant,
        grantId: "grant-b",
        scope: { ...grant.scope, assignmentId, projectId },
      };

      grants.push(second);
      await watch(other, second);
      expect(other.watchId).not.toEqual(intent.watchId);

      return () =>
        githubHost.harness.behavior.callRpc(
          "githubLaunch",
          {
            action: "reserve",
            reference: { ...reference, assignmentId, requestId: "reviewed-b" },
          },
          caller,
        );
    },
    work: (kind: "private" | "work") =>
      githubHost.harness.behavior.callRpc(
        "githubLaunch",
        {
          action: "reserve",
          reference:
            kind === "private"
              ? reference
              : { kind, generation: 1, taskId: "work", attemptId: "second" },
        },
        {
          experimental_caller: { kind: "plugin", pluginId: "tasks" },
          experimental_callerUser: owner,
        },
      ),
    cancel: (instanceId: string) => {
      const row = z
        .object({ run_id: z.string() })
        .parse(
          db()
            .prepare("SELECT run_id FROM github_launch_claims WHERE instance_id=?")
            .get(instanceId),
        );

      return githubHost.harness.behavior.callRpc(
        "autoSolveCancel",
        {
          ...invocation,
          instanceId,
          attemptId: "stop",
          stateId: "cleanup",
          operation: "cleanup",
          context: { runId: row.run_id },
        },
        { ...verified, experimental_humanActionContext: cancelSession },
      );
    },
    intent,
    selectedCheck,
    revokeOnInspect() {
      expireOnInspect = true;
    },
    lookup,
    db,
    service: () => service,
    async finish(stateId: string) {
      await service.tick();
      const step = adapter.starts.at(-1)!;
      expect(step.state.id).toBe(stateId);

      if (step.state.kind === "agent") {
        expect(step.context.reactionMode).toBe("investigate-only");
        adapter.settle(step, {
          status: "quiescent",
          confirmedLive: false,
          result: {
            type: "result",
            outcome: "report-only",
            payload: { summary: "Report", ciSuggestions: "" },
          },
        });
      } else {
        const input = githubAutoSolveRequest(step, [
          "omnyo",
          "workspace-github",
          "auto-solve",
          stateId,
        ]);

        const response = githubWorkflowObservationSchema.parse(
          await githubHost.harness.behavior.callRpc("autoSolveStart", input, machine),
        );

        expect(response.result).toEqual(expect.objectContaining({ type: "result" }));
        adapter.settle(step, {
          status: response.status,
          confirmedLive: response.confirmedLive,
          result: {
            type: "result",
            outcome: response.result?.outcome,
            payload: response.result?.payload ?? {},
          },
        });
      }

      time += 35000;
      await service.tick();
      await service.tick();
    },
    issued: () => issueCount,
    worktrees: () => worktrees,
    reports: () => reports,
    prepare: async (instanceId: string, attemptId: string) => {
      const { context } = service.inspectInstance({ instanceId });

      return githubHost.harness.behavior.callRpc(
        "autoSolveStart",
        {
          ...invocation,
          instanceId,
          attemptId,
          stateId: "prepare-worktree",
          operation: "prepare-worktree",
          context: Object.fromEntries(context.map(({ path, value }) => [path, value])),
        },
        machine,
      );
    },
    direct: async (key: string, repoName: string, url: string) => {
      const { machineId } = service.createMachine({
        projectId,
        name: "Direct",
        requestId: "create-" + key,
        template: "github-auto-solve",
        environmentId: "env",
        defaultExecution: { providerId: "codex", model: "gpt-6.2-sol", reasoningLevel: "high" },
        initialContext:
          source === "project"
            ? { ...config, runMode: "watch", repoScope: "project" }
            : {
                runMode: "single-event",
                githubRepository: repoName,
                eventKey: key,
                eventKind: "notification",
                eventUrl: url,
                headBranch: "topic",
                headSha: url ? "" : head,
              },
      });

      const { versionId } = service.publishVersion({
        machineId,
        expectedRevision: 0,
        requestId: "publish-" + key,
      });

      return service.startInstance({
        machineId,
        versionId,
        requestId: "start-" + key,
        environmentId: "env",
        home: { kind: "new", title: "Direct" },
      });
    },
    async acknowledgeHead() {
      const current = watchContract.privateChecks.output.parse(
        await githubHost.harness.behavior.callRpc(
          "privateChecks",
          { repo, number: 41, projectId, command: { kind: "refresh", watchId: intent.watchId } },
          verified,
        ),
      ).watches[0]!;

      expect(current.reviewRequired).toBe(true);
      await githubHost.harness.behavior.callRpc(
        "privateChecks",
        {
          repo,
          number: 41,
          projectId,
          command: {
            kind: "review",
            watchId: current.watchId,
            epoch: current.epoch,
            head: liveHead,
          },
        },
        verified,
      );
      await watch();
    },
    changeHead() {
      liveHead = "c".repeat(40);
    },
    pause() {
      pause = true;

      return reached.promise;
    },
    resume() {
      barrier.resolve();
    },
    status: (readable: boolean) =>
      githubHost.harness.behavior.callRpc(
        "githubLaunchStatus",
        { repo, number: 41, head },
        { experimental_callerUser: readable ? owner : { userId: "viewer", role: "member" } },
      ),
    async reopen() {
      hosts.delete(githubHost);
      hosts.delete(sm);
      githubHost = await githubHost.harness.lifecycle.reload(mountGithub);
      sm = await sm.harness.lifecycle.reload(async (api) => {
        service = mount(api);
      });
      hosts.add(githubHost);
      hosts.add(sm);
      disconnected = false;
    },
  };
}

it.each(["home", "instance", undefined] as const)(
  "reopens both stores after %s loss with one Auto Solve permission",
  async (loss) => {
    const f = await fixture(loss);
    const result = await f.dispatch("first");
    expect(result).toMatchObject(
      loss ? { status: "uncertain" } : { result: { outcome: "dispatched" } },
    );
    expect(f.issued()).toBe(1);
    await f.reopen();
    expect(await f.bot("reserve")).toEqual({ kind: "busy" });
    expect(await f.status(false)).toEqual({ kind: "busy" });
    const active = loss !== "home";

    if (active)
      expect(await f.status(true)).toEqual({
        kind: "follow",
        source: "auto",
        head,
        purpose: "diagnose",
        threadId: "home-1",
        state: "active",
      });
    const replay = await f.dispatch("delayed");
    expect(replay).toMatchObject(
      active ? { result: { outcome: "dispatched" } } : { status: "uncertain" },
    );
    expect(f.db().prepare("SELECT state FROM github_auto_attempts ORDER BY rowid").all()).toEqual(
      active ? [{ state: "completed" }, { state: "active" }] : [{ state: "active" }],
    );
    await f.reopen();
    expect(f.issued()).toBe(1);
    expect(f.adapter.homes).toHaveLength(1);
    expect(f.service().listInstances({ projectId })).toHaveLength(active ? 1 : 0);
    expect(
      f
        .db()
        .prepare("SELECT DISTINCT token FROM github_launch_claims WHERE state!='declined'")
        .all(),
    ).toHaveLength(1);

    if (active) {
      const instance = f.service().listInstances({ projectId })[0]!;
      expect(await f.cancel(instance.instanceId)).toMatchObject({ result: { type: "cancelled" } });
      expect(await f.bot("reserve", undefined, "new-review")).toMatchObject({ kind: "reserved" });
      expect(await f.check("after-stop")).toMatchObject({ result: { outcome: "no-events" } });
      expect(await f.bot("reserve")).toEqual({ kind: "busy" });
    }
  },
);

it.each(["deleted", "settled", "stopping"])(
  "rechecks the destination after the thread read when %s",
  async (change) => {
    const f = await fixture();
    const { token } = z.object({ token: z.string() }).parse(await f.bot("reserve"));
    await f.bot("issue", token);
    f.intent.evidence = { kind: "accepted", homeId: "home-bot" };
    expect(await f.bot("attach", token)).toEqual({ kind: "recorded" });
    f.lookup.during = async () => {
      if (change === "deleted") {
        f.lookup.deletedAt = 1;

        return;
      }

      f.intent.evidence = change === "settled" ? { kind: "settled" } : { kind: "stop-requested" };
      expect(await f.bot(change === "settled" ? "settle" : "stop", token)).toEqual({
        kind: "recorded",
      });
    };

    const status = await f.status(true);

    if (change === "stopping") {
      expect(status).toMatchObject({ kind: "follow", state: "stopping", threadId: "home-bot" });
    } else expect(status).toEqual({ kind: "busy" });
  },
);

it("shares one head claim across two project assignments without returning the other project's receipt", async () => {
  const f = await fixture();
  const reserveB = await f.watchOtherProject();
  const reached = f.pause();
  const delayed = f.bot("reserve");
  await reached;

  try {
    expect(await reserveB()).toMatchObject({ kind: "reserved" });
  } finally {
    f.resume();
  }

  expect(await delayed).toEqual({ kind: "busy" });
  expect(
    f.db().prepare("SELECT project_id,state FROM github_launch_claims ORDER BY project_id").all(),
  ).toEqual([
    { project_id: "proj", state: "declined" },
    { project_id: "proj-b", state: "reserved" },
  ]);
});

it.each(["bot", "auto"])("serializes concurrent claims with %s winning", async (winner) => {
  const f = await fixture();
  const reached = f.pause();
  const delayed = winner === "bot" ? f.dispatch("dispatch") : f.bot("reserve");
  await reached;
  const won = winner === "bot" ? await f.bot("reserve") : await f.dispatch("dispatch");
  f.resume();

  if (winner === "bot") {
    const { token } = z.object({ token: z.string() }).parse(won);
    expect(await delayed).toMatchObject({ result: { outcome: "already-active" } });
    await expect(f.bot("issue", "wrong")).rejects.toThrow("Wrong launch owner");
    expect(await f.bot("issue", token)).toEqual({ kind: "issued" });
    await f.reopen();
    expect(await f.bot("issue", token)).toEqual({ kind: "consumed" });
    f.intent.evidence = { kind: "accepted", homeId: "home-bot" };
    expect(await f.bot("attach", token)).toEqual({ kind: "recorded" });
    expect(await f.status(true)).toMatchObject({
      kind: "follow",
      threadId: "home-bot",
      purpose: "fix",
    });
    f.intent.evidence = { kind: "stop-requested" };
    await f.bot("stop", token);
    expect(await f.status(true)).toMatchObject({ kind: "follow", state: "stopping" });
    expect(await f.bot("settle", token)).toEqual({ kind: "held" });
    f.intent.evidence = { kind: "settled" };
    await f.bot("settle", token);
    expect(await f.dispatch("delayed")).toMatchObject({ result: { outcome: "already-active" } });
    expect(f.adapter.homes).toHaveLength(0);
  } else {
    expect(won).toMatchObject({ result: { outcome: "dispatched" } });
    expect(await delayed).toEqual({ kind: "busy" });
    await expect(f.work("private")).rejects.toThrow("Wrong protected launch owner");
    expect(await f.work("work")).toMatchObject({
      kind: "follow",
      source: "auto",
      purpose: "diagnose",
      threadId: "home-1",
    });
    expect(f.adapter.homes).toHaveLength(1);
  }
});

it("refuses a changed head or intent before issuing the reserved permission", async () => {
  const f = await fixture();
  const { token } = z.object({ token: z.string() }).parse(await f.bot("reserve"));
  f.intent.mode = "diagnose";
  await expect(f.bot("issue", token)).rejects.toThrow("intent changed");
  f.intent.mode = "fix";
  f.changeHead();
  await expect(f.bot("issue", token)).rejects.toThrow(/Refresh|latest check/);
  expect(f.adapter.homes).toHaveLength(0);
});

it("holds an ambiguous branch, matches a review across paths, and permits an unrelated repository and an issue once", async () => {
  const f = await fixture();
  expect(await f.bot("reserve")).toMatchObject({ kind: "reserved" });
  await expect(f.direct("branch", repo, "")).rejects.toThrow("Refresh");
  await expect(
    f.direct("review", repo, "https://github.com/acme/app/pull/41#review"),
  ).rejects.toThrow("Work is already in progress");
  expect(f.adapter.homes).toHaveLength(0);
  await f.direct("other", "acme/other", "https://github.com/acme/other/pull/41");
  const first = await f.direct("issue", repo, "https://github.com/acme/app/issues/77");
  await f.reopen();
  const replay = await f.direct("issue", repo, "https://github.com/acme/app/issues/77");
  expect(replay.instanceId).toBe(first.instanceId);
  expect(f.adapter.homes).toHaveLength(2);
  expect(f.issued()).toBe(2);
});

it("rechecks the live commit on retry and reuses the recorded worktree only for that run", async () => {
  const f = await fixture();
  await f.dispatch("dispatch");
  const { instanceId } = f.service().listInstances({ projectId })[0]!;
  const prepared = await f.prepare(instanceId, "first");
  expect(prepared).toMatchObject({
    result: { outcome: "ready", payload: { worktreePath: "/worktree" } },
  });
  await f.reopen();
  expect(await f.prepare(instanceId, "retry")).toEqual(prepared);
  f.changeHead();
  expect(await f.prepare(instanceId, "stale")).toMatchObject({ result: { type: "failed" } });
  expect(f.worktrees()).toBe(1);
  expect(f.issued()).toBe(1);
});

it("keeps a report-only worker through cleanup, then admits one newly reviewed request", async () => {
  const f = await fixture();
  expect(await f.dispatch("first")).toMatchObject({ result: { outcome: "dispatched" } });
  await f.finish("prepare-worktree");
  await f.finish("investigate");
  await f.finish("record-report");
  expect(f.reports()).toBe(1);
  expect(await f.bot("reserve")).toEqual({ kind: "busy" });
  await f.finish("cleanup");
  expect(f.service().listInstances({ projectId })).toMatchObject([{ lifecycle: "completed" }]);
  expect(f.adapter.starts.map((step) => step.state.id)).toEqual([
    "prepare-worktree",
    "investigate",
    "record-report",
    "cleanup",
  ]);
  await f.reopen();
  expect(await f.bot("reserve")).toEqual({ kind: "busy" });
  expect(await f.check("after-report")).toMatchObject({ result: { outcome: "no-events" } });

  const { token } = z
    .object({ token: z.string() })
    .parse(await f.bot("reserve", undefined, "fresh"));

  expect(await f.bot("issue", token, "fresh")).toEqual({ kind: "issued" });
  expect(await f.bot("issue", token, "fresh")).toEqual({ kind: "consumed" });
  expect(f.adapter.homes).toHaveLength(1);
});

it("holds an unindexed worker in another project on the same head", async () => {
  const f = await fixture();
  f.db()
    .prepare(`INSERT INTO github_auto_attempts
   (id,instance_id,project_id,repo,event_key,day,state,payload,created_at,updated_at)
   VALUES ('old','older-worker','other-project',?,?,'2026-01-01','active','{}','then','then')`)
    .run(repo, "ci:acme/app:321:topic:" + head);
  expect(await f.bot("reserve")).toEqual({ kind: "busy" });
  expect(await f.dispatch("legacy")).toMatchObject({ result: { outcome: "already-active" } });
  expect(f.adapter.homes).toHaveLength(0);
});

it("keeps a different PR available beside an unindexed review in the same repository", async () => {
  const f = await fixture();
  f.db()
    .prepare(`INSERT INTO github_auto_attempts
   (id,instance_id,project_id,repo,event_key,day,state,payload,created_at,updated_at)
   VALUES ('old','older-worker','other-project',?,?,'2026-01-01','active',?,'then','then')`)
    .run(
      repo,
      "notif:acme/app:123:today",
      JSON.stringify({ eventUrl: "https://github.com/acme/app/pull/42#review" }),
    );
  expect(await f.bot("reserve")).toMatchObject({ kind: "reserved" });
});

it("rechecks the selected check attempt and grant before issuing a launch", async () => {
  const f = await fixture();
  const { token } = z.object({ token: z.string() }).parse(await f.bot("reserve"));
  await f.reopen();
  f.selectedCheck.attempt++;
  await expect(f.bot("issue", token)).rejects.toThrow(/latest check/);
  f.selectedCheck.revoked = true;
  await expect(f.bot("issue", token)).rejects.toThrow(/grant/);
  expect(f.db().prepare("SELECT state FROM github_launch_claims").all()).toEqual([
    { state: "reserved" },
  ]);
  expect(f.issued()).toBe(0);
});

it("runs a verified default-branch push once on its own event key while the PR is busy", async () => {
  const f = await fixture(undefined, "push");
  expect(await f.bot("reserve")).toMatchObject({ kind: "reserved" });
  expect(await f.dispatch("first")).toMatchObject({ result: { outcome: "dispatched" } });
  await f.reopen();
  expect(await f.dispatch("delayed")).toMatchObject({ result: { outcome: "dispatched" } });
  expect(await f.check("later")).toMatchObject({ result: { outcome: "no-events" } });
  expect(
    f
      .db()
      .prepare("SELECT repository_id, event_key FROM github_launch_claims WHERE source='auto'")
      .all(),
  ).toEqual([{ repository_id: null, event_key: "ci:acme/app:53:main:" + head }]);
  expect(f.adapter.homes).toHaveLength(1);
  expect(f.issued()).toBe(1);
});

it("reserves for a project polling its own event before preparing a worktree", async () => {
  const f = await fixture(undefined, "project");
  await f.direct("poll", repo, "");
  await f.finish("check-events");
  await f.finish("prepare-worktree");
  expect(f.worktrees()).toBe(1);
  expect(await f.bot("reserve")).toEqual({ kind: "busy" });
  await f.reopen();
  expect(await f.status(true)).toMatchObject({
    kind: "follow",
    purpose: "diagnose",
    threadId: "home-1",
  });
  expect(f.service().listInstances({ projectId })).toHaveLength(1);
});

it("keeps a second PR available and binds a new head to its own review", async () => {
  const f = await fixture();
  const first = z.object({ token: z.string() }).parse(await f.bot("reserve"));
  await f.direct("other-pr", repo, "https://github.com/acme/app/pull/42");
  f.changeHead();
  await f.acknowledgeHead();
  await expect(f.bot("issue", first.token)).rejects.toThrow("intent changed");

  const second = z
    .object({ token: z.string() })
    .parse(await f.bot("reserve", undefined, "new-head"));

  expect(second.token).not.toBe(first.token);
  expect(await f.bot("issue", second.token, "new-head")).toEqual({ kind: "issued" });
  expect(f.adapter.homes).toHaveLength(1);
});

it.each([
  { projectId: "unrelated" },
  { assignmentId: "other" },
  { workspaceId: "different" },
  { generation: 2 },
  { repositoryId: 99 },
  { prNumber: 42 },
  { connection: "app" as const },
])("rejects a protected target outside the selected watch %#", async (change) => {
  const f = await fixture();
  Object.assign(f.intent, change);
  await expect(f.bot("reserve")).rejects.toThrow("assignment and selected checks");
  expect(f.db().prepare("SELECT * FROM github_launch_claims").all()).toEqual([]);
});

it("prevents a Work fix from using the private diagnosis permission, including after settlement", async () => {
  const f = await fixture();
  f.intent.mode = "diagnose";
  const { token } = z.object({ token: z.string() }).parse(await f.bot("reserve"));
  f.intent.mode = "fix";
  expect(await f.work("work")).toEqual({ kind: "busy" });
  f.intent.mode = "diagnose";
  expect(await f.bot("issue", token)).toEqual({ kind: "issued" });
  f.intent.evidence = { kind: "accepted", homeId: "home-bot" };
  await f.bot("attach", token);
  f.intent.evidence = { kind: "verified-nonstart" };
  expect(await f.bot("settle", token)).toEqual({ kind: "held" });
  expect(await f.status(true)).toMatchObject({ kind: "follow", purpose: "diagnose" });
  f.intent.evidence = { kind: "settled" };
  expect(await f.bot("settle", token)).toEqual({ kind: "recorded" });
  f.intent.mode = "fix";
  f.intent.evidence = { kind: "eligible" };
  expect(await f.work("work")).toEqual({ kind: "busy" });
});

it("upgrades the populated watch store and keeps the original attempt across two reopens", async () => {
  const f = await fixture(undefined, "upgrade");
  f.db()
    .prepare(`INSERT INTO github_auto_attempts
   (id,instance_id,project_id,repo,event_key,day,state,payload,created_at,updated_at)
   VALUES ('old','older-worker','proj',?,'notif:old','2026-01-01','completed','{}','then','then')`)
    .run(repo);

  const history = () =>
    ["bot_pr_watches", "bot_pr_findings", "bot_pr_check_attempts", "github_auto_attempts"].map(
      (table) =>
        f
          .db()
          .prepare("SELECT * FROM " + table)
          .all(),
    );

  const before = history();
  expect(before.every((rows) => rows.length === 1)).toBe(true);
  expect(
    f.db().prepare("SELECT name FROM sqlite_master WHERE name='github_launch_claims'").get(),
  ).toBeUndefined();
  await f.reopen();
  await f.reopen();
  expect(history()).toEqual(before);
  expect(f.db().pragma("foreign_key_check")).toEqual([]);
  expect(await f.bot("reserve")).toMatchObject({ kind: "reserved" });
  expect(await f.check("after-upgrade")).toMatchObject({ result: { outcome: "event-found" } });
});

it("retains a stopped worker without a home until its terminal receipt arrives", async () => {
  const f = await fixture();
  const { token } = z.object({ token: z.string() }).parse(await f.bot("reserve"));
  await f.bot("issue", token);
  f.intent.evidence = { kind: "accepted", homeId: null };
  expect(await f.bot("attach", token)).toEqual({ kind: "recorded" });
  f.intent.evidence = { kind: "stop-requested" };
  expect(await f.bot("stop", token)).toEqual({ kind: "recorded" });
  await f.reopen();
  f.intent.evidence = { kind: "verified-nonstart" };
  expect(await f.bot("settle", token)).toEqual({ kind: "held" });
  expect(await f.status(true)).toEqual({ kind: "busy" });
  f.intent.evidence = { kind: "settled" };
  expect(await f.bot("settle", token)).toEqual({ kind: "recorded" });
  expect(await f.status(true)).toBeNull();
});

it("never replaces a receipt from another step with a reused attempt ID", async () => {
  const f = await fixture();
  await expect(f.dispatch("select")).rejects.toThrow("another step");
  expect(f.adapter.homes).toHaveLength(0);
  expect(await f.check("select")).toMatchObject({ result: { outcome: "event-found" } });
});

it("leaves a worker active when the owner session expires during inspection", async () => {
  const f = await fixture();
  await f.dispatch("first");
  const { instanceId } = f.service().listInstances({ projectId })[0]!;
  f.revokeOnInspect();
  await expect(f.cancel(instanceId)).rejects.toThrow("workflow owner");
  expect(await f.status(true)).toMatchObject({ kind: "follow", state: "active" });
  expect(f.service().inspectInstance({ instanceId }).lifecycle).toBe("running");
});
