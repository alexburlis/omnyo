import { expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { createConnection } from "@omnyo/db";
import { createTestDb } from "../helpers/test-app.js";
import { workAssignmentCore } from "../../src/services/threads/work-assignments.js";
import { createBotSourceRegistry } from "../../src/services/plugins/bot-source-registry.js";

const owner = {
  experimental_callerUser: { userId: "local-owner", role: "owner" as const },
  callerSurface: "app" as const,
  experimental_humanActionContext: {
    sessionId: "review",
    ownerKey: "workspace",
    ownerInteractive: true as const,
    ownerAdminInteractive: true,
    expiresAt: Date.now() + 600000,
  },
};

const load = (file: string) =>
  vi.importActual<{ default(api: PluginApi): Promise<void> }>(
    new URL("../../../../" + file + ".ts", import.meta.url).pathname,
  );

it("uses the registered grant for one private PR and never for a worker or another assignment", async () => {
  const [automations, github, tasks] = await Promise.all([
    load("plugins/automations/src/server"),
    load("standalone-plugins/workspace-github/server"),
    load("plugins/tasks/server"),
  ]);

  const rows = ["automations", "workspace-github", "tasks"].map((id) => ({
    id,
    sourceKind: "builtin" as const,
    sourceBuiltinName: id,
    rootDir: "/builtin/" + id,
    version: "1.0.0",
    activeArtifactId: null,
    installedAt: 1,
    enabled: true,
    removedAt: null,
  }));

  const live = new Map<string, object>();

  const registry = createBotSourceRegistry({
    catalog: rows.map(({ id }) => ({ pluginId: id, name: id })),
    installed: (id) => rows.find((r) => r.id === id),
    active: (id) => ({ handle: live.get(id), status: "running" }),
    checkScope: (scope) =>
      scope.projectId === "proj_web" && scope.hostId === "mac"
        ? "allowed"
        : "host-policy",
    activeGrantSession: (id, session) =>
      id === "local-owner" && session === "review",
  });

  const primaryHostId = "mac";

  const effects = vi.fn(() => {
    throw new Error("Unexpected effect");
  });

  const sdk = {
    projects: {
      list: async () => [
        {
          id: "proj_web",
          name: "Web",
          kind: "standard",
          sources: [{ type: "local_path", hostId: "mac", path: "/web" }],
        },
      ],
    },
    hosts: { list: async () => [{ id: "mac", status: "connected" }] },
    system: { config: async () => ({ primaryHostId }) },
    plugins: {
      list: async () => ({ plugins: [] }),
      getSettings: async () => ({ ok: true, schema: {}, values: {} }),
      callRpc: effects,
    },
    threads: { spawn: effects },
  };

  const repo = {
    private: false,
    visibility: "public",
    id: 37,
    owner: { id: 42 },
    full_name: "acme/web",
  };

  const sha = "a".repeat(40);
  const reads: string[] = [];
  const projectId = "proj_web";
  const bots = createFakePluginHost({ pluginId: "automations", sdk });

  let coreDb = createTestDb();
  let interrupt: string | null = null;
  let work = createFakePluginHost({ pluginId: "tasks", sdk });

  let gh = createFakePluginHost({
    pluginId: "workspace-github",
    sdk,
    settings: { connection: "personal" },
    experimental_callHostRpc: async (call) => {
      expect(call.hostId).toBe("mac");

      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method === "discover")
        return {
          repos: [{ repo: repo.full_name, path: "/web" }],
          problems: [],
        };
      const { args } = call.input as { args: string[] };
      const path = args[1]!;

      if (call.method !== "gh" || args.length !== 2 || args[0] !== "api")
        return effects();
      reads.push(path);
      const json = (data: unknown) => ({ stdout: JSON.stringify(data) });

      if (path === "user") return json({ id: 9, login: "dev" });

      if (path === "repos/acme/web") return json(repo);

      if (path === "repos/acme/web/pulls/84")
        return json({
          number: 84,
          node_id: "pr",
          head: { repo, ref: "feature", sha },
          base: { repo },
          state: "open",
          draft: false,
          merged: false,
          updated_at: "2026-10-14T01:00:00Z",
        });

      if (
        path ===
        "repos/acme/web/actions/runs?head_sha=" + sha + "&per_page=100"
      )
        return json({ total_count: 0, workflow_runs: [] });

      if (
        path ===
        "repos/acme/web/commits/" +
          sha +
          "/check-runs?filter=latest&per_page=100"
      )
        return json({ total_count: 0, check_runs: [] });

      if (path === "repos/acme/web/commits/" + sha + "/statuses?per_page=100")
        return json([
          {
            id: 88,
            context: "lint",
            state: "failure",
            created_at: "2026-10-14T01:00:00Z",
          },
        ]);

      return effects();
    },
  });

  async function activate(api: PluginApi, index: number) {
    const row = rows[index]!;
    const candidate = registry.candidate(row, row);

    if (index === 1)
      Object.defineProperty(api.server, "experimental_githubApp", {
        configurable: true,
        value: {
          status: async () => ({
            connected: false,
            personalFallbackAllowed: true,
            appSlug: null,
            repositories: [],
          }),
          issue: effects,
        },
      });

    if (index === 2) {
      const core = workAssignmentCore(coreDb, () => {});

      function stopAt(step: string) {
        if (interrupt === step) throw new Error("Interrupted after " + step);
      }

      Object.assign(api.experimental_team!, {
        workAssignments: {
          ...core,
          reserve(transfer, save) {
            core.reserve(transfer, save);
            stopAt("reserve");
          },
          fenceGeneration(transfer) {
            core.fenceGeneration(transfer);
            stopAt("fence");
          },
          activateGeneration(transfer) {
            stopAt("commit");
            core.activateGeneration(transfer);
            stopAt("activate");
          },
        } satisfies typeof core,
      });
    }

    await [automations, github, tasks][index]!.default({
      ...api,
      experimental_botSources: candidate.directory,
    });
    candidate.bind(api, row.id + "-build");
    live.set(row.id, api);

    return candidate.directory;
  }

  try {
    await activate(bots.api, 0);
    const original = await activate(gh.api, 1);
    const db = bots.api.storage.database();
    db.prepare(
      "INSERT INTO bot_profiles VALUES('reviewer','workspace','active',1,1,'reviewer')",
    ).run();
    db.prepare("INSERT INTO bot_roles VALUES('reviewer',1,?)").run(
      JSON.stringify({
        name: "Reviewer",
        role: "Watch changes",
        handle: "reviewer",
        playbook: "",
        skills: [],
      }),
    );
    db.prepare(
      "INSERT INTO bot_assignments VALUES('a','reviewer',?,1,1,'active',NULL,NULL,?)",
    ).run(
      projectId,
      JSON.stringify({
        instructions: "",
        pinned: false,
        hostId: "mac",
        providerId: null,
        model: null,
        reasoning: null,
        ceiling: "interactive",
        backgroundLimit: 0,
      }),
    );
    const key = { projectId, operationId: "checks", revision: 1 };

    const scope = {
      profileId: "reviewer",
      workspaceId: "workspace",
      assignmentId: "a",
      generation: 1,
      assignmentRevision: 1,
      audience: "private",
      hostId: "mac",
      operation: "github.checks.read",
      resourceId: "github:37:acme/web#84",
      organizationId: "42",
      accountId: "personal:9",
      purpose: "Watch CI",
      unattended: true,
      rule: null,
    };

    const rpc = (method: string, input: unknown) =>
      bots.harness.callRpc(method, input, owner);

    const checks = (command: object) =>
      gh.harness.callRpc(
        "privateChecks",
        { repo: repo.full_name, number: 84, projectId, command },
        owner,
      ) as Promise<{
        choices: unknown[];
        watches: { watchId: string; evidence: unknown; hold: string | null }[];
      }>;

    const status = () => checks({ kind: "status" });
    expect(await status()).toMatchObject({ choices: [], watches: [] });
    await rpc("bot_access_save", { ...key, required: true, scope });

    const review = (await rpc("bot_access_review", key)) as {
      connection: { reviewId: string };
      status: string;
    };

    expect(review.status).toBe("review");
    const approval = { ...key, reviewId: review.connection.reviewId };
    await expect(
      rpc("bot_access_allow", {
        ...approval,
        duration: "once",
        expiresAt: null,
      }),
    ).rejects.toThrow();

    const { grant } = (await rpc("bot_access_allow", {
      ...approval,
      duration: "project",
      expiresAt: Date.now() + 3600000,
    })) as { grant: { id: string; revision: number } };

    expect(await status()).toMatchObject({
      choices: [{ grantId: grant.id }],
      watches: [],
    });
    expect(reads.some((path) => path.includes("/pulls/"))).toBe(false);
    const bound = { ...scope, projectId, principalId: "local-owner" };
    expect(() =>
      registry.prepareGrant(grant.id, grant.revision, bound, "dispatch", 1, {
        providerId: "codex",
        model: "m",
        reasoningLevel: "low",
      }),
    ).toThrow();
    expect(
      original.githubWatch?.grants("local-owner", repo.full_name, 85),
    ).toEqual([]);

    const command = {
      kind: "watch",
      projectId,
      grantId: grant.id,
      grantRevision: grant.revision,
    };

    const started = await checks(command);
    expect(started.watches).toMatchObject([
      {
        hold: null,
        evidence: { head: sha, checks: [{ name: "lint", failure: true }] },
      },
    ]);
    const watchId = started.watches[0]!.watchId;
    await checks({ kind: "refresh", watchId });
    expect(
      gh.harness.realtimeSignals.filter(
        (s) => s.channel === "private-checks-changed",
      ),
    ).toMatchObject([
      { userIds: ["local-owner"] },
      { userIds: ["local-owner"] },
    ]);

    for (let i = 0; i < 2; i++) {
      gh = await gh.harness.lifecycle.reload(async (api) => {
        await activate(api, 1);
      });
      expect((await status()).watches).toEqual(
        started.watches.map((w) =>
          expect.objectContaining({ watchId: w.watchId, hold: null }),
        ),
      );
      expect(
        gh.api.storage
          .database()
          .prepare("SELECT count(*) FROM bot_pr_findings")
          .pluck()
          .get(),
      ).toBe(1);
      expect(gh.api.storage.database().pragma("foreign_key_check")).toEqual([]);
    }

    expect(
      original.githubWatch?.grants("local-owner", repo.full_name, 84),
    ).toEqual([]);
    expect(
      db
        .prepare("SELECT count(*) FROM bot_grant_calls WHERE state='completed'")
        .pluck()
        .get(),
    ).toBe(2);

    const requestId = "interrupted";
    const store = gh.api.storage.database();
    store
      .prepare("INSERT INTO bot_pr_reads(operationKey,watchId) VALUES(?,?)")
      .run(requestId, watchId);
    store
      .prepare("UPDATE bot_pr_watches SET pending=? WHERE id=?")
      .run(requestId, watchId);
    db.prepare(
      "INSERT INTO bot_grant_calls VALUES(?,?,?,?, 'reserved',NULL)",
    ).run(bound.principalId, requestId, grant.id, grant.revision);
    const before = reads.filter((p) => p.endsWith("pulls/84")).length;
    expect(
      (await checks({ kind: "refresh", watchId })).watches[0]!.hold,
    ).toBeTruthy();
    expect(reads.filter((p) => p.endsWith("pulls/84"))).toHaveLength(before);
    expect(
      (await checks({ kind: "refresh", watchId })).watches[0]!.hold,
    ).toBeNull();
    expect(reads.filter((p) => p.endsWith("pulls/84"))).toHaveLength(
      before + 2,
    );
    expect(original.workPublication).toBeUndefined();
    await activate(work.api, 2);

    const call = (method: string, input: unknown) =>
      work.harness.callRpc(method, input, owner);

    const { project } = (await call("createProject", {
      name: "Web",
      prefix: "WEB",
      color: "blue",
      linkedAppProjectId: projectId,
    })) as { project: { id: string } };

    const destination = { projectId: project.id, appProjectId: projectId };

    const options = async () =>
      (await call("workChoices", destination)) as {
        profiles: { id: string }[];
        findings: {
          watchId: string;
          head: string;
          epoch: number;
          checks: { revision: string }[];
        }[];
      };

    const choices = await options();
    expect(choices.profiles).toEqual([{ id: "reviewer", name: "Reviewer" }]);
    expect(choices.findings).toHaveLength(1);
    const finding = choices.findings[0]!;
    expect(finding.watchId).toBe(watchId);

    const draft = {
      ...destination,
      action: {
        kind: "create",
        title: "Check lint",
        summary: null,
        owner: null,
        milestone: null,
        proposal: "reviewer",
        source: {
          kind: "finding",
          watchId,
          head: sha,
          epoch: finding.epoch,
          selected: [finding.checks[0]!.revision],
        },
      },
    };

    const reviewWork = async (input: unknown) =>
      (await call("workReview", input)) as {
        request: string;
        fields: unknown[];
      };

    const first = await reviewWork(draft);
    expect(first.fields[0]).toEqual({
      label: "Reference",
      before: null,
      after: "https://github.com/acme/web/commit/" + sha + "/checks",
    });
    repo.private = true;
    repo.visibility = "private";
    await expect(
      call("workAccept", { request: first.request }),
    ).rejects.toThrow();
    expect((await options()).findings).toEqual([]);
    expect(
      work.api.storage.database().prepare("SELECT * FROM tasks").all(),
    ).toEqual([]);
    repo.private = false;
    repo.visibility = "public";
    await checks({ kind: "refresh", watchId });
    const { request } = await reviewWork(draft);

    const accepted = (await call("workAccept", { request })) as {
      taskId: string;
    };

    expect(accepted).toMatchObject({ key: "WEB-1", generation: 0 });
    const taskId = accepted.taskId;

    const assign = {
      ...destination,
      action: { kind: "assign", taskId, profileId: "reviewer" },
    };

    const stale = await reviewWork(assign);
    db.prepare(
      "UPDATE bot_assignments SET revision=revision+1 WHERE id='a'",
    ).run();
    await expect(
      call("workAccept", { request: stale.request }),
    ).rejects.toThrow();
    db.prepare("UPDATE bot_assignments SET revision=1 WHERE id='a'").run();
    let generation = 0;

    for (const boundary of ["reserve", "fence", "commit", "activate"]) {
      const reviewed = await reviewWork(assign);
      const identity = { request: reviewed.request, taskId };
      interrupt = boundary;
      await expect(
        call("workAccept", { request: reviewed.request }),
      ).rejects.toThrow("Interrupted after " + boundary);
      expect(await call("workReceipt", { request: reviewed.request })).toEqual({
        state: "pending",
        taskId,
      });
      await expect(reviewWork(assign)).rejects.toThrow(/pending/);
      interrupt = null;
      generation++;

      for (let restart = 0; restart < 2; restart++) {
        const image = coreDb.$client.serialize();
        coreDb.$client.close();
        coreDb = createConnection(image);
        work = await work.harness.lifecycle.reload(async (api) => {
          await activate(api, 2);
        });
        expect(await call("workResume", identity)).toMatchObject({
          generation,
        });
        expect(await call("workAccept", { request })).toEqual(accepted);

        const journal = work.api.storage
          .database()
          .prepare(
            "SELECT action,actor,fields FROM work_publications ORDER BY rowid",
          )
          .all();

        expect(journal).toHaveLength(generation + 1);
        expect(journal[0]).toMatchObject({ action: "create", actor: "Owner" });
        expect(journal.at(-1)).toMatchObject({
          action: "assign",
          actor: "Owner",
        });
        expect(JSON.stringify(journal)).not.toContain(watchId);
        expect(work.api.storage.database().pragma("foreign_key_check")).toEqual(
          [],
        );
      }
    }

    const take = await reviewWork({
      ...destination,
      action: { kind: "takeover", taskId },
    });

    expect(await call("workAccept", { request: take.request })).toMatchObject({
      generation: 5,
    });
    expect(
      coreDb.$client
        .prepare("SELECT generation, transfer FROM bot_assignment_fences")
        .all(),
    ).toEqual([{ generation: 5, transfer: null }]);
    rows[1]!.enabled = false;
    expect((await options()).findings).toEqual([]);
    rows[1]!.enabled = true;
    const count = reads.length;
    db.prepare(
      "UPDATE bot_assignments SET revision=revision+1 WHERE id='a'",
    ).run();
    expect((await status()).watches[0]!.evidence).toBeNull();
    db.prepare("UPDATE bot_assignments SET revision=1 WHERE id='a'").run();
    rows[0]!.enabled = false;
    expect((await options()).profiles).toEqual([]);
    expect((await status()).watches[0]!.evidence).toBeNull();
    rows[0]!.enabled = true;
    await rpc("bot_access_revoke", {
      ...key,
      grantId: grant.id,
      grantRevision: grant.revision,
    });
    expect(
      (await checks({ kind: "refresh", watchId })).watches[0]!.evidence,
    ).toBeNull();
    expect(reads).toHaveLength(count);
    expect(effects).not.toHaveBeenCalled();
    expect(reads.some((p) => p.includes("notifications"))).toBe(false);
    expect(
      store.prepare("SELECT count(*) FROM github_auto_attempts").pluck().get(),
    ).toBe(0);
    expect(
      db
        .prepare("SELECT count(*) FROM bot_grant_calls WHERE state='reserved'")
        .pluck()
        .get(),
    ).toBe(0);
  } finally {
    await work.harness.lifecycle.dispose();
    coreDb.$client.close();
    await gh.harness.lifecycle.dispose();
    await bots.harness.lifecycle.dispose();
  }
});
