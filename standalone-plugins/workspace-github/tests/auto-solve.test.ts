import { randomBytes } from "node:crypto";
import { createFakePluginHost } from "../testing/plugin-host";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { parseTriggers, type GithubAutoSolveInvocation } from "../auto-solve.js";
import {
  applyLargeDiffGuard,
  assertSafeChangedFiles,
  assertWorkflowPolicy,
  resolvePrTitle,
} from "../git-auto-solve.js";
import { discoveryContract } from "../host-contract.js";
import plugin from "../server.js";

function machineCall(
  harness: ReturnType<typeof createFakePluginHost>["harness"],
  method: string,
  input: GithubAutoSolveInvocation,
) {
  return harness.behavior.callRpc(method, input, {
    experimental_caller: { kind: "plugin", pluginId: "state-machines" },
  });
}

function defaultBranchRead(input: z.infer<ReturnType<typeof z.json>>, runId: number, sha: string) {
  const path = discoveryContract.gh.input.parse(input).args[1];
  const repository = { id: 711, full_name: "acme/target" };

  if (path === "repos/acme/target")
    return { stdout: JSON.stringify({ ...repository, default_branch: "main" }) };

  if (path === `repos/acme/target/actions/runs/${runId}`)
    return {
      stdout: JSON.stringify({
        id: runId,
        repository,
        head_repository: repository,
        head_sha: sha,
        head_branch: "main",
        event: "push",
        status: "completed",
        conclusion: "failure",
        pull_requests: [],
      }),
    };
  throw new Error("Unexpected default branch lookup.");
}

async function startPermission(
  harness: ReturnType<typeof createFakePluginHost>["harness"],
  raw: z.infer<ReturnType<typeof z.json>>,
  instanceId: string,
) {
  const input = z
    .object({
      machineId: z.string(),
      versionId: z.string(),
      requestId: z.string(),
      environmentId: z.string(),
      home: z.json(),
      context: z.json(),
    })
    .parse(raw);

  await harness.behavior.callRpc(
    "autoSolveClaimStart",
    { ...input, projectId: "proj_target", instanceId },
    { experimental_caller: { kind: "plugin", pluginId: "state-machines" } },
  );
}

const summaryPayloadSchema = z.object({
  result: z.object({
    payload: z.object({
      eventSummary: z.string(),
    }),
  }),
});

function baseInvocation(
  operation: GithubAutoSolveInvocation["operation"],
  context: GithubAutoSolveInvocation["context"] = {},
): GithubAutoSolveInvocation {
  return {
    instanceId: "ins_watcher",
    entryId: "ent_1",
    invocationId: "inv_1",
    attemptId: `try_${operation}_${Math.random().toString(16).slice(2)}`,
    generation: 1,
    specHash: "a".repeat(64),
    projectId: "proj_omnyo",
    environmentId: "env_omnyo",
    stateId: operation,
    operation,
    context: {
      triggers: "ci_activity",
      repoScope: "all-tracked",
      repoFilter: "",
      branchScope: "default-branch",
      ignoreDependabot: true,
      maxAgeDays: 7,
      reactionMode: "auto-fix-pr",
      deliveryMode: "draft-pr",
      targetBranch: "",
      mergeMethod: "squash",
      ciChangePolicy: "draft-pr-broken-workflow-only",
      requireReview: true,
      markNotificationRead: "on-pr",
      onFailure: "skip-and-continue",
      dailyLimit: 5,
      cooldownHours: 24,
      customInstructions: "",
      workerProviderId: "codex",
      workerModel: "gpt-6.2-sol",
      workerReasoningLevel: "high",
      ...context,
    },
    deadlineAt: Date.now() + 60_000,
  };
}

it("parses trigger lists with ci_activity default", () => {
  expect(parseTriggers("")).toEqual(["ci_activity"]);
  expect(parseTriggers("   ")).toEqual(["ci_activity"]);
  expect(parseTriggers("ci_activity, mention, review_requested")).toEqual([
    "ci_activity",
    "mention",
    "review_requested",
  ]);
  expect(parseTriggers("ALL")).toEqual(["all"]);
});

it("enforces workflow file edits and secret file policies in git-auto-solve guards", () => {
  expect(() => assertWorkflowPolicy(["src/index.ts", "tests/app.test.ts"], false)).not.toThrow();
  expect(() => assertWorkflowPolicy([".github/workflows/ci.yml"], false)).toThrow(
    "Code-fix PR cannot modify .github/workflows/ci.yml",
  );
  expect(() => assertWorkflowPolicy([".github/workflows/ci.yml"], true)).not.toThrow();

  expect(() => assertSafeChangedFiles([".env.example", "src/app.ts"])).not.toThrow();
  expect(() => assertSafeChangedFiles([".env.local"])).toThrow("Sensitive file");
  expect(() => assertSafeChangedFiles(["nested/.env.local"])).toThrow("Sensitive file");
  expect(() => assertSafeChangedFiles(["keys/id_ed25519"])).toThrow("Sensitive file");
});

it("validates notifications, actions runs, and PATCH thread read args in host contract", () => {
  expect(() =>
    discoveryContract.gh.input.parse({
      args: ["api", "notifications?all=true&per_page=50"],
      timeoutMs: 1000,
    }),
  ).not.toThrow();
  expect(() =>
    discoveryContract.gh.input.parse({
      args: ["api", "repos/acme/app/actions/runs/12345/jobs?per_page=30"],
      timeoutMs: 1000,
    }),
  ).not.toThrow();
  expect(() =>
    discoveryContract.gh.input.parse({
      args: ["api", "--method", "PATCH", "notifications/threads/9988"],
      timeoutMs: 1000,
    }),
  ).not.toThrow();
  expect(() =>
    discoveryContract.gh.input.parse({
      args: ["api", "repos/acme/app/pulls?state=open&base=main&per_page=30"],
      timeoutMs: 1000,
    }),
  ).not.toThrow();

  expect(() =>
    discoveryContract.gh.input.parse({
      args: ["api", "--method", "DELETE", "notifications/threads/9988"],
      timeoutMs: 1000,
    }),
  ).toThrow("Unsupported GitHub capability");
});

it("skips already-fixed and dependabot CI runs, selects active default-branch failure, and hydrates jobs", async () => {
  const now = new Date().toISOString();

  const { api, harness } = createFakePluginHost({
    sdk: {
      projects: {
        list: async () => [
          {
            id: "proj_app",
            name: "App",
            sources: [{ type: "local_path", hostId: "mac", path: "/work/app" }],
          },
        ],
      },
      hosts: { list: async () => [{ id: "mac", name: "Mac", status: "connected" }] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method === "discover") {
        return { repos: [{ repo: "acme/app", path: "/work/app" }], problems: [] };
      }

      if (call.method === "gh") {
        const { args } = discoveryContract.gh.input.parse(call.input);
        const endpoint = args[1] ?? "";

        if (endpoint.startsWith("notifications")) {
          return {
            stdout: JSON.stringify([
              {
                id: "n_fixed",
                reason: "ci_activity",
                unread: true,
                updated_at: now,
                repository: { full_name: "acme/app" },
                subject: {
                  title: "Tests workflow run failed for main branch",
                  type: "CheckSuite",
                  url: null,
                  latest_comment_url: null,
                },
              },
              {
                id: "n_dep",
                reason: "ci_activity",
                unread: true,
                updated_at: now,
                repository: { full_name: "acme/app" },
                subject: {
                  title: "Dependabot Updates workflow run failed for main branch",
                  type: "CheckSuite",
                  url: null,
                  latest_comment_url: null,
                },
              },
              {
                id: "n_active",
                reason: "ci_activity",
                unread: true,
                updated_at: now,
                repository: { full_name: "acme/app" },
                subject: {
                  title: "CI workflow run failed for main branch",
                  type: "CheckSuite",
                  url: null,
                  latest_comment_url: null,
                },
              },
            ]),
          };
        }

        if (endpoint === "repos/acme/app") {
          return { stdout: JSON.stringify({ default_branch: "main" }) };
        }

        if (endpoint.startsWith("repos/acme/app/actions/runs?")) {
          return {
            stdout: JSON.stringify({
              workflow_runs: [
                {
                  id: 201,
                  workflow_id: 20,
                  name: "Tests",
                  head_branch: "main",
                  head_sha: "sha_green",
                  event: "push",
                  status: "completed",
                  conclusion: "success",
                  created_at: "2026-12-04T12:10:00Z",
                  updated_at: "2026-12-04T12:11:00Z",
                  html_url: "https://github.com/acme/app/actions/runs/201",
                },
                {
                  id: 200,
                  workflow_id: 20,
                  name: "Tests",
                  head_branch: "main",
                  head_sha: "sha_old_red",
                  event: "push",
                  status: "completed",
                  conclusion: "failure",
                  created_at: "2026-12-04T12:00:00Z",
                  updated_at: "2026-12-04T12:01:00Z",
                  html_url: "https://github.com/acme/app/actions/runs/200",
                },
                {
                  id: 300,
                  workflow_id: 30,
                  name: "Dependabot Updates",
                  head_branch: "main",
                  head_sha: "sha_dep",
                  event: "dynamic",
                  status: "completed",
                  conclusion: "failure",
                  created_at: now,
                  updated_at: now,
                  html_url: "https://github.com/acme/app/actions/runs/300",
                },
                {
                  id: 400,
                  workflow_id: 40,
                  name: "CI",
                  head_branch: "main",
                  head_sha: "sha_ci_red",
                  event: "push",
                  status: "completed",
                  conclusion: "failure",
                  created_at: now,
                  updated_at: now,
                  html_url: "https://github.com/acme/app/actions/runs/400",
                },
              ],
            }),
          };
        }

        if (endpoint.startsWith("repos/acme/app/actions/runs/400/jobs")) {
          return {
            stdout: JSON.stringify({
              jobs: [
                {
                  name: "CI (Node 22)",
                  conclusion: "failure",
                  steps: [
                    { name: "Install", conclusion: "success" },
                    { name: "Lint", conclusion: "failure" },
                  ],
                },
              ],
            }),
          };
        }
      }

      throw new Error(`Unexpected host call: ${call.method}`);
    },
  });

  try {
    await plugin(api);

    const first = await machineCall(harness, "autoSolveStart", baseInvocation("check-events"));

    expect(first).toMatchObject({
      status: "quiescent",
      result: {
        type: "result",
        outcome: "event-found",
        payload: {
          githubRepository: "acme/app",
          targetProjectId: "proj_app",
          targetHostId: "mac",
          targetRepoPath: "/work/app",
          workflowName: "CI",
          workflowRunId: "400",
          headSha: "sha_ci_red",
          notificationId: "n_active",
        },
      },
    });

    const summary = summaryPayloadSchema.parse(first).result.payload.eventSummary;
    expect(summary).toContain("CI (Node 22)");
    expect(summary).toContain("Lint");

    const second = await machineCall(harness, "autoSolveStart", baseInvocation("check-events"));
    expect(second).toMatchObject({
      status: "quiescent",
      result: { type: "result", outcome: "no-events" },
    });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("supports customizable non-CI notifications with issue and comment hydration", async () => {
  const now = new Date().toISOString();

  const { api, harness } = createFakePluginHost({
    sdk: {
      projects: {
        list: async () => [
          {
            id: "proj_app",
            name: "App",
            sources: [{ type: "local_path", hostId: "mac", path: "/work/app" }],
          },
        ],
      },
      hosts: { list: async () => [{ id: "mac", name: "Mac", status: "connected" }] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method === "discover") {
        return { repos: [{ repo: "acme/app", path: "/work/app" }], problems: [] };
      }

      if (call.method === "gh") {
        const { args } = discoveryContract.gh.input.parse(call.input);
        const endpoint = args[1] ?? "";

        if (endpoint.startsWith("notifications")) {
          return {
            stdout: JSON.stringify([
              {
                id: "n_mention",
                reason: "mention",
                unread: true,
                updated_at: now,
                repository: { full_name: "acme/app" },
                subject: {
                  title: "Fix broken dark mode border",
                  type: "Issue",
                  url: "https://api.github.com/repos/acme/app/issues/77",
                  latest_comment_url: "https://api.github.com/repos/acme/app/issues/comments/888",
                },
              },
            ]),
          };
        }

        if (endpoint === "repos/acme/app") {
          return { stdout: JSON.stringify({ default_branch: "main" }) };
        }

        if (endpoint === "repos/acme/app/issues/77") {
          return {
            stdout: JSON.stringify({
              title: "Fix broken dark mode border",
              state: "open",
              html_url: "https://github.com/acme/app/issues/77",
              body: "Border contrast is missing in dark mode.",
              user: { login: "alex" },
            }),
          };
        }

        if (endpoint === "repos/acme/app/issues/comments/888") {
          return {
            stdout: JSON.stringify({
              body: "@bot please investigate this today",
              html_url: "https://github.com/acme/app/issues/77#issuecomment-888",
              user: { login: "alex" },
            }),
          };
        }
      }

      throw new Error(`Unexpected host call: ${call.method}`);
    },
  });

  try {
    await plugin(api);

    const res = await machineCall(
      harness,
      "autoSolveStart",
      baseInvocation("check-events", { triggers: "ci_activity, mention" }),
    );

    expect(res).toMatchObject({
      status: "quiescent",
      result: {
        type: "result",
        outcome: "event-found",
        payload: {
          eventKind: "notification",
          eventReason: "mention",
          notificationId: "n_mention",
          eventUrl: "https://github.com/acme/app/issues/77#issuecomment-888",
        },
      },
    });

    expect(summaryPayloadSchema.parse(res).result.payload.eventSummary).toContain(
      "@bot please investigate this today",
    );
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("dispatches single-event auto-solve inside targetProjectId and propagates ciSuggestions & draft warning on PR creation", async () => {
  const smCalls: { method: string; input: unknown }[] = [];
  const hostCalls: { method: string; input: unknown }[] = [];
  let cleanupCalls = 0;

  const { api, harness } = createFakePluginHost({
    sdk: {
      subscribe: () => () => {},
      projects: {
        list: async () => [
          {
            id: "proj_target",
            name: "Target",
            sources: [{ type: "local_path", hostId: "mac", path: "/work/target" }],
          },
        ],
      },
      hosts: { list: async () => [{ id: "mac", name: "Mac", status: "connected" }] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      threads: { list: async () => [] },
      environments: {
        list: async () => [
          {
            id: "env_target",
            projectId: "proj_target",
            hostId: "mac",
            path: "/work/target",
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
          if (request.pluginId === "state-machines") {
            smCalls.push({ method: request.method, input: request.input });

            if (request.method === "sm_instance_list") return { ok: true, value: [] };

            if (request.method === "sm_machine_list") return { ok: true, value: [] };

            if (request.method === "sm_machine_create") {
              return { ok: true, value: { machineId: "mch_target_as" } };
            }

            if (request.method === "sm_machine_draft_get") {
              return {
                ok: true,
                value: {
                  machineId: "mch_target_as",
                  draftRevision: 0,
                  document: {
                    initialContext: { runMode: "watch", solveCiSuggestions: "" },
                    states: [],
                  },
                },
              };
            }

            if (request.method === "sm_machine_publish") {
              return { ok: true, value: { versionId: "ver_1", number: 1 } };
            }

            if (request.method === "sm_instance_start") {
              await startPermission(harness, z.json().parse(request.input), "ins_target_1");

              return { ok: true, value: { instanceId: "ins_target_1" } };
            }

            if (request.method === "sm_instance_inspect") {
              return {
                ok: true,
                value: {
                  instanceId: "ins_target_1",
                  entryId: "ent_1",
                  stateId: "prepare-worktree",
                  homeThreadId: "thr_target_home",
                  context: [],
                },
              };
            }
          }

          if (request.pluginId === "push-notifications") {
            return { ok: true, status: "sent", acceptedTargetCount: 1 };
          }

          throw new Error(`Unexpected RPC: ${request.pluginId}.${request.method}`);
        },
      },
    },
    experimental_callHostRpc: async (call) => {
      hostCalls.push({ method: call.method, input: call.input });

      if (call.method === "gh") return defaultBranchRead(z.json().parse(call.input), 99, "sha1");

      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method === "discover") {
        return { repos: [{ repo: "acme/target", path: "/work/target" }], problems: [] };
      }

      if (call.method === "autoSolvePublishPr") {
        return {
          url: "https://github.com/acme/target/pull/12",
          number: 12,
          head: "b".repeat(40),
          branch: "github/auto-target-1",
          baseBranch: "main",
          draft: true,
        };
      }

      if (call.method === "autoSolveCleanupWorktree") {
        if (cleanupCalls++ === 0) throw new Error("Host timed out during removal");

        return { removed: true, preservedSha: "b".repeat(40) };
      }

      throw new Error(`Unexpected host call: ${call.method}`);
    },
  });

  try {
    await plugin(api);

    const dispatched = await machineCall(
      harness,
      "autoSolveStart",
      baseInvocation("dispatch-project", {
        runId: "ghrun_w1",
        eventKey: "ci:acme/target:1:main:sha1",
        eventKind: "ci-failure",
        eventReason: "ci_activity",
        githubRepository: "acme/target",
        targetProjectId: "proj_target",
        targetHostId: "mac",
        targetRepoPath: "/work/target",
        workflowName: "CI",
        workflowRunId: "99",
        headBranch: "main",
        headSha: "sha1",
        baseBranch: "main",
        eventTitle: "CI failed on main",
        eventUrl: "https://github.com/acme/target/actions/runs/99",
        eventSummary: "Lint failed",
      }),
    );

    expect(dispatched).toMatchObject({
      status: "quiescent",
      result: {
        type: "result",
        outcome: "dispatched",
        payload: {
          dispatchedInstanceId: "ins_target_1",
          dispatchedHomeThreadId: "thr_target_home",
        },
      },
    });

    const startCall = smCalls.find((item) => item.method === "sm_instance_start");
    expect(startCall?.input).toMatchObject({
      machineId: "mch_target_as",
      environmentId: "env_target",
      context: {
        runMode: "single-event",
        eventKey: "ci:acme/target:1:main:sha1",
      },
    });

    const db = api.storage.database();
    const now = new Date().toISOString();
    db.prepare("INSERT INTO github_auto_attempts VALUES (?,?,?,?,?,?,?,?,?,?)").run(
      "ghas_child1",
      "ins_watcher",
      "proj_omnyo",
      "acme/target",
      "ci:acme/target:1:main:sha1",
      now.slice(0, 10),
      "active",
      JSON.stringify({
        worktreePath: "/tmp/wt_target",
        branch: "github/auto-target-1",
        baseSha: "a".repeat(40),
        cleanupOwner: { hostId: "mac", sourcePath: "/work/target" },
      }),
      now,
      now,
    );

    const prRes = await machineCall(
      harness,
      "autoSolveStart",
      baseInvocation("create-pr", {
        runId: "ghas_child1",
        githubRepository: "acme/target",
        targetHostId: "mac",
        targetRepoPath: "/work/target",
        eventKind: "ci-failure",
        eventReason: "ci_activity",
        eventTitle: "Broken workflow action",
        eventUrl: "https://github.com/acme/target/actions/runs/99",
        workflowName: "CI",
        worktreePath: "/tmp/wt_target",
        branch: "github/auto-target-1",
        baseBranch: "main",
        baseSha: "a".repeat(40),
        commitSha: "b".repeat(40),
        classification: "ci-config-defect",
        deliveryMode: "pr",
        rootCause: "Bad action pin",
        reproCommand: "actionlint",
        fixSummary: "Updated action tag",
        verificationReport: "YAML valid",
        reviewSummary: "Approved",
        ciSuggestions: "Pin action SHAs",
        solveCiSuggestions: "Pin action SHAs",
      }),
    );

    expect(prRes).toMatchObject({
      status: "quiescent",
      result: {
        type: "result",
        outcome: "pr-created",
        payload: { prNumber: 12 },
      },
    });

    const publishCall = hostCalls.find((item) => item.method === "autoSolvePublishPr");
    expect(publishCall?.input).toMatchObject({
      draft: true,
      allowWorkflowEdits: true,
    });

    const publishInput = z
      .object({ title: z.string(), body: z.string() })
      .parse(publishCall?.input);

    expect(publishInput.title).toContain("[CI Config]");
    expect(publishInput.body).toContain("Warning — CI Configuration Change");
    expect(publishInput.body).toContain("Pin action SHAs");

    const mergeDenied = await machineCall(
      harness,
      "autoSolveAuthorize",
      baseInvocation("merge-pr", {
        deliveryMode: "pr-auto-merge",
        classification: "ci-config-defect",
        prNumber: 12,
        githubRepository: "acme/target",
      }),
    );

    expect(mergeDenied).toEqual({ allowed: false });

    const cleanupContext = {
      runId: "ghas_child1",
      githubRepository: "acme/target",
      targetHostId: "mac",
      targetRepoPath: "/work/target",
      worktreePath: "/tmp/wt_target",
      branch: "github/auto-target-1",
      lastOutcome: "pr-created",
      prUrl: "https://github.com/acme/target/pull/12",
    };

    const cleanup = (context = cleanupContext) =>
      machineCall(harness, "autoSolveStart", baseInvocation("cleanup", context));

    const attempt = () =>
      z
        .object({ state: z.string(), payload: z.string() })
        .parse(
          db
            .prepare("SELECT state,payload FROM github_auto_attempts WHERE id=?")
            .get("ghas_child1"),
        );

    expect(await cleanup({ ...cleanupContext, worktreePath: "/tmp/foreign" })).toMatchObject({
      result: { type: "failed" },
    });
    expect(cleanupCalls).toBe(0);
    expect(await cleanup()).toMatchObject({
      result: {
        type: "failed",
        payload: { reason: expect.stringContaining("Host timed out during removal") },
      },
    });
    expect(attempt().state).toBe("completed");
    expect(JSON.parse(attempt().payload)).toMatchObject({ teardown: { status: "pending" } });
    expect(await cleanup()).toMatchObject({
      status: "quiescent",
      result: { type: "result", outcome: "cleaned" },
    });
    expect(JSON.parse(attempt().payload)).toMatchObject({
      teardown: {
        status: "removed",
        preservedSha: "b".repeat(40),
      },
    });
    expect(cleanupCalls).toBe(2);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("evaluates autoSolveAuthorize policy without calling authStatus even when gh auth is unavailable", async () => {
  const hostCalls: string[] = [];

  const { api, harness } = createFakePluginHost({
    sdk: {
      projects: { list: async () => [] },
      hosts: { list: async () => [{ id: "mac", name: "Mac", status: "connected" }] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      hostCalls.push(call.method);

      if (call.method === "authStatus") return { state: "unavailable", error: "offline" };

      return { repos: [], problems: [] };
    },
  });

  try {
    await plugin(api);

    expect(
      await machineCall(harness, "autoSolveAuthorize", baseInvocation("check-events")),
    ).toEqual({ allowed: true });

    expect(
      await machineCall(
        harness,
        "autoSolveAuthorize",
        baseInvocation("create-pr", { githubRepository: "acme/target" }),
      ),
    ).toEqual({
      allowed: true,
      reference: "github-auto-solve:ins_watcher",
      scope: "create-pr:acme/target",
    });

    expect(
      await machineCall(
        harness,
        "autoSolveAuthorize",
        baseInvocation("create-pr", { deliveryMode: "local", githubRepository: "acme/target" }),
      ),
    ).toEqual({ allowed: false });

    expect(
      await machineCall(
        harness,
        "autoSolveAuthorize",
        baseInvocation("merge-pr", {
          deliveryMode: "pr-auto-merge",
          classification: "ci-config-defect",
          prNumber: 12,
          githubRepository: "acme/target",
        }),
      ),
    ).toEqual({ allowed: false });

    expect(hostCalls.filter((method) => method === "authStatus")).toEqual(["authStatus"]);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("resolves PR titles from commit subjects and guards >25-file diffs as draft", () => {
  expect(
    resolvePrTitle("fix: CI failed on main", "Fix readable spacing across linted source", false),
  ).toBe("fix: Fix readable spacing across linted source");

  expect(
    resolvePrTitle(
      "fix: CI failed on main",
      "refactor(ci): normalize workspace tsconfig paths",
      false,
    ),
  ).toBe("refactor(ci): normalize workspace tsconfig paths");

  expect(
    resolvePrTitle(
      "fix(ci): [CI Config] CI failed on main",
      "fix: Pin setup-node action SHA",
      true,
    ),
  ).toBe("fix(ci): [CI Config] Pin setup-node action SHA");

  expect(resolvePrTitle("fix: @alice review comment", "Some internal note", false)).toBe(
    "fix: @alice review comment",
  );

  const small = applyLargeDiffGuard(["a.ts", "b.ts"], false, "PR body");
  expect(small).toEqual({ draft: false, body: "PR body", largeDiff: false });

  const manyFiles = Array.from({ length: 26 }, (_, idx) => `src/f-${idx}.ts`);
  const large = applyLargeDiffGuard(manyFiles, false, "PR body");
  expect(large.draft).toBe(true);
  expect(large.largeDiff).toBe(true);
  expect(large.body).toContain("Large Diff Notice:");
  expect(large.body).toContain("26 files");
});

it("skips a new headSha CI failure when an open bot PR already targets the base branch", async () => {
  const now = new Date().toISOString();

  const { api, harness } = createFakePluginHost({
    sdk: {
      projects: {
        list: async () => [
          {
            id: "proj_app",
            name: "App",
            sources: [{ type: "local_path", hostId: "mac", path: "/work/app" }],
          },
        ],
      },
      hosts: { list: async () => [{ id: "mac", name: "Mac", status: "connected" }] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method === "discover") {
        return { repos: [{ repo: "acme/app", path: "/work/app" }], problems: [] };
      }

      if (call.method === "gh") {
        const { args } = discoveryContract.gh.input.parse(call.input);
        const endpoint = args[1] ?? "";

        if (endpoint.startsWith("notifications")) {
          return {
            stdout: JSON.stringify([
              {
                id: "n_dup_pr",
                reason: "ci_activity",
                unread: true,
                updated_at: now,
                repository: { full_name: "acme/app", default_branch: "main" },
                subject: {
                  title: "CI workflow run failed for main branch",
                  type: "CheckSuite",
                  url: null,
                  latest_comment_url: null,
                },
              },
            ]),
          };
        }

        if (endpoint.startsWith("repos/acme/app/actions/runs?per_page=")) {
          return {
            stdout: JSON.stringify({
              workflow_runs: [
                {
                  id: 501,
                  workflow_id: 99,
                  name: "CI",
                  head_branch: "main",
                  head_sha: "sha_newer_main_commit",
                  event: "push",
                  status: "completed",
                  conclusion: "failure",
                  created_at: now,
                  updated_at: now,
                  html_url: "https://github.com/acme/app/actions/runs/501",
                },
              ],
            }),
          };
        }

        if (endpoint.startsWith("repos/acme/app/pulls?")) {
          return {
            stdout: JSON.stringify([
              {
                number: 8,
                html_url: "https://github.com/acme/app/pull/8",
                body: "Existing bot PR\n<!-- omnyo-github-auto-run:ghas_existing -->",
                head: { ref: "github/auto-app-123456" },
              },
            ]),
          };
        }
      }

      throw new Error(`Unexpected host call: ${call.method}`);
    },
  });

  try {
    await plugin(api);

    const res = await machineCall(harness, "autoSolveStart", baseInvocation("check-events"));

    expect(res).toMatchObject({
      status: "quiescent",
      result: { type: "result", outcome: "no-events" },
    });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("parses { path, display, isHash } inspect context and dedups same CI stream across headShas", async () => {
  const smCalls: { method: string; input: unknown }[] = [];
  let runningInspectKey = "";

  const { api, harness } = createFakePluginHost({
    sdk: {
      projects: {
        list: async () => [
          {
            id: "proj_target",
            name: "Target",
            sources: [{ type: "local_path", hostId: "mac", path: "/work/target" }],
          },
        ],
      },
      hosts: { list: async () => [{ id: "mac", name: "Mac", status: "connected" }] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      environments: {
        list: async () => [
          {
            id: "env_target",
            hostId: "mac",
            path: "/work/target",
            status: "ready",
            managed: false,
            lifecycle: { phase: "active", retireAt: null },
          },
        ],
      },
      providers: {
        list: async () => [
          {
            id: "codex",
            name: "Codex",
            available: true,
            capabilities: { interactiveOnly: false },
          },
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
          smCalls.push({ method: request.method, input: request.input });

          if (request.pluginId !== "state-machines") {
            throw new Error(`Unexpected plugin: ${request.pluginId}`);
          }

          if (request.method === "sm_instance_list") {
            return runningInspectKey
              ? {
                  ok: true,
                  value: [
                    {
                      instanceId: "ins_active_1",
                      lifecycle: "running",
                      stateId: "investigate",
                      updatedAt: Date.now(),
                    },
                  ],
                }
              : { ok: true, value: [] };
          }

          if (request.method === "sm_machine_list") {
            return { ok: true, value: [] };
          }

          if (request.method === "sm_machine_create") {
            return { ok: true, value: { machineId: "mch_target" } };
          }

          if (request.method === "sm_machine_draft_get") {
            return {
              ok: true,
              value: {
                machineId: "mch_target",
                draftRevision: 0,
                document: { initialContext: { runMode: "watch" }, states: [] },
              },
            };
          }

          if (request.method === "sm_machine_publish") {
            return { ok: true, value: { versionId: "ver_1", number: 1 } };
          }

          if (request.method === "sm_instance_start") {
            await startPermission(harness, z.json().parse(request.input), "ins_new_1");

            return { ok: true, value: { instanceId: "ins_new_1" } };
          }

          if (request.method === "sm_instance_inspect") {
            return {
              ok: true,
              value: {
                instanceId: "ins_active_1",
                entryId: "ent_1",
                stateId: "investigate",
                homeThreadId: "thr_child_home",
                context: [
                  {
                    path: "eventKey",
                    display: JSON.stringify(runningInspectKey),
                    isHash: false,
                  },
                ],
              },
            };
          }

          throw new Error(`Unexpected RPC: ${request.method}`);
        },
      },
    },
    experimental_callHostRpc: async (call) =>
      call.method === "gh"
        ? defaultBranchRead(z.json().parse(call.input), 700, "sha_a")
        : { repos: [], problems: [] },
  });

  try {
    await plugin(api);

    const first = await machineCall(
      harness,
      "autoSolveStart",
      baseInvocation("dispatch-project", {
        runId: "ghrun_first",
        eventKey: "ci:acme/target:77:main:sha_a",
        eventKind: "ci-failure",
        eventReason: "ci_activity",
        githubRepository: "acme/target",
        targetProjectId: "proj_target",
        targetHostId: "mac",
        targetRepoPath: "/work/target",
        workflowName: "CI",
        workflowRunId: "700",
        headBranch: "main",
        headSha: "sha_a",
        baseBranch: "main",
        eventTitle: "CI failed on main",
        eventUrl: "https://github.com/acme/target/actions/runs/700",
      }),
    );

    expect(first).toMatchObject({
      status: "quiescent",
      result: {
        type: "result",
        outcome: "dispatched",
        payload: {
          dispatchedInstanceId: "ins_new_1",
          dispatchedHomeThreadId: "thr_child_home",
        },
      },
    });

    runningInspectKey = "ci:acme/target:77:main:sha_a";

    const second = await machineCall(
      harness,
      "autoSolveStart",
      baseInvocation("dispatch-project", {
        runId: "ghrun_second",
        eventKey: "ci:acme/target:77:main:sha_b",
        eventKind: "ci-failure",
        eventReason: "ci_activity",
        githubRepository: "acme/target",
        targetProjectId: "proj_target",
        targetHostId: "mac",
        targetRepoPath: "/work/target",
        workflowName: "CI",
        workflowRunId: "701",
        headBranch: "main",
        headSha: "sha_b",
        baseBranch: "main",
        eventTitle: "CI failed on main",
        eventUrl: "https://github.com/acme/target/actions/runs/701",
      }),
    );

    expect(second).toMatchObject({
      status: "quiescent",
      result: { type: "result", outcome: "already-active" },
    });
    expect(smCalls.some((item) => item.method === "sm_instance_inspect")).toBe(true);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("uses repository APIs for company CI and never falls back to personal notifications", async () => {
  const endpoints: string[] = [];
  const hostCalls: string[] = [];

  const { api, harness } = createFakePluginHost({
    sdk: {
      plugins: {
        callRpc: async (request) => {
          if (request.method !== "sm_instance_inspect")
            throw new Error("Unexpected machine request");

          return {
            ok: true,
            value: {
              instanceId: "ins_watcher",
              homeThreadId: "home",
              stateId: "prepare-worktree",
              lifecycle: "running",
              steps: [],
              unknownOutcomes: [],
              context: [{ path: "runId", display: JSON.stringify("ghas_company") }],
            },
          };
        },
      },
      projects: {
        list: async () => [
          {
            id: "proj_app",
            name: "App",
            sources: [{ type: "local_path", hostId: "mac", path: "/work/app" }],
          },
        ],
      },
      hosts: { list: async () => [{ id: "mac", name: "Mac", status: "connected" }] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
    },
    experimental_callHostRpc: async (call) => {
      hostCalls.push(call.method);

      if (call.method === "autoSolveWorktreePath") return { path: "/work/isolated" };

      if (call.method === "autoSolvePrepareWorktree") {
        const prepared = discoveryContract.autoSolvePrepareWorktree.input.parse(call.input);
        expect(prepared.expectedBaseSha).toBe("a".repeat(40));
        expect(prepared.baseBranch).toBe("main");

        return {
          path: "/work/isolated",
          branch: prepared.branch,
          baseBranch: "main",
          baseSha: prepared.expectedBaseSha,
        };
      }

      if (call.method === "discover")
        return { repos: [{ repo: "acme/app", path: "/work/app" }], problems: [] };
      throw new Error("Personal host access is forbidden in this company workflow");
    },
  });

  Object.defineProperty(api.server, "experimental_githubApp", {
    value: {
      status: async () => ({
        connected: true,
        repositories: ["acme/app"],
        appSlug: "company-bot",
        personalFallbackAllowed: false,
      }),
      issue: async () => ({
        token: randomBytes(24).toString("hex"),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        appId: "10",
        appSlug: "company-bot",
      }),
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      endpoints.push(url);

      if (url.includes("/issues/10")) return Response.json({ number: 10 });

      if (url.includes("/git/ref/heads/"))
        return Response.json({ object: { sha: "a".repeat(40) } });

      return Response.json(
        url.includes("actions/runs")
          ? { workflow_runs: [] }
          : { full_name: "acme/app", default_branch: "main" },
      );
    }),
  );

  try {
    await plugin(api);
    await harness.behavior.setSettings({ connection: "app" });
    expect(
      await machineCall(harness, "autoSolveStart", baseInvocation("check-events")),
    ).toMatchObject({ result: { outcome: "no-events" } });
    expect(endpoints.some((endpoint) => endpoint.includes("actions/runs"))).toBe(true);
    expect(endpoints.some((endpoint) => endpoint.includes("notifications"))).toBe(false);
    expect(hostCalls).not.toContain("gh");
    api.storage
      .database()
      .prepare("INSERT INTO github_auto_attempts VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(
        "ghas_company",
        "ins_watcher",
        "proj_omnyo",
        "acme/app",
        "notif:acme/app:10:today",
        "today",
        "active",
        "{}",
        "today",
        "today",
      );
    expect(
      await machineCall(
        harness,
        "autoSolveStart",
        baseInvocation("prepare-worktree", {
          runId: "ghas_company",
          eventKey: "notif:acme/app:10:today",
          eventKind: "notification",
          eventUrl: "https://github.com/acme/app/issues/10",
          githubRepository: "acme/app",
          targetHostId: "mac",
          targetRepoPath: "/work/app",
        }),
      ),
    ).toMatchObject({ result: { outcome: "ready", payload: { baseSha: "a".repeat(40) } } });
    expect(
      await machineCall(
        harness,
        "autoSolveStart",
        baseInvocation("check-events", { githubConnection: "personal" }),
      ),
    ).toMatchObject({ result: { type: "failed" } });
    expect(hostCalls).not.toContain("gh");
  } finally {
    vi.unstubAllGlobals();
    await harness.lifecycle.dispose();
  }
});

it("reconciles stale active attempts against State Machines lifecycle while keeping live runs blocked", async () => {
  const now = new Date().toISOString();
  const today = now.slice(0, 10);

  const { api, harness } = createFakePluginHost({
    sdk: {
      projects: {
        list: async () => [
          {
            id: "proj_app",
            name: "App",
            sources: [{ type: "local_path", hostId: "mac", path: "/work/app" }],
          },
        ],
      },
      hosts: { list: async () => [{ id: "mac", name: "Mac", status: "connected" }] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      plugins: {
        getSettings: async () => ({ ok: true, schema: {}, values: {} }),
        callRpc: async (request) => {
          if (request.pluginId !== "state-machines" || request.method !== "sm_instance_inspect") {
            throw new Error(`Unexpected RPC: ${request.pluginId}.${request.method}`);
          }

          const { instanceId } = z.object({ instanceId: z.string() }).parse(request.input);

          if (instanceId === "ins_stopped") {
            return { ok: true, value: { instanceId: "ins_stopped", lifecycle: "stopped" } };
          }

          if (instanceId === "ins_running") {
            return { ok: true, value: { instanceId: "ins_running", lifecycle: "running" } };
          }

          throw new Error(`Unexpected instance: ${instanceId}`);
        },
      },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method === "discover") {
        return { repos: [{ repo: "acme/app", path: "/work/app" }], problems: [] };
      }

      if (call.method === "gh") {
        const { args } = discoveryContract.gh.input.parse(call.input);
        const endpoint = args[1] ?? "";

        if (endpoint.startsWith("notifications")) {
          return {
            stdout: JSON.stringify([
              {
                id: "n_ci",
                reason: "ci_activity",
                unread: true,
                updated_at: now,
                repository: { full_name: "acme/app", default_branch: "main" },
                subject: {
                  title: "CI workflow run failed for main branch",
                  type: "CheckSuite",
                  url: null,
                  latest_comment_url: null,
                },
              },
              {
                id: "n_lint",
                reason: "ci_activity",
                unread: true,
                updated_at: now,
                repository: { full_name: "acme/app", default_branch: "main" },
                subject: {
                  title: "Lint workflow run failed for main branch",
                  type: "CheckSuite",
                  url: null,
                  latest_comment_url: null,
                },
              },
            ]),
          };
        }

        if (endpoint.startsWith("repos/acme/app/actions/runs?")) {
          return {
            stdout: JSON.stringify({
              workflow_runs: [
                {
                  id: 601,
                  workflow_id: 10,
                  name: "CI",
                  head_branch: "main",
                  head_sha: "sha_ci_new",
                  event: "push",
                  status: "completed",
                  conclusion: "failure",
                  created_at: now,
                  updated_at: now,
                  html_url: "https://github.com/acme/app/actions/runs/601",
                },
                {
                  id: 602,
                  workflow_id: 20,
                  name: "Lint",
                  head_branch: "main",
                  head_sha: "sha_lint_new",
                  event: "push",
                  status: "completed",
                  conclusion: "failure",
                  created_at: now,
                  updated_at: now,
                  html_url: "https://github.com/acme/app/actions/runs/602",
                },
              ],
            }),
          };
        }

        if (endpoint.startsWith("repos/acme/app/pulls?")) {
          return { stdout: JSON.stringify([]) };
        }

        if (endpoint.startsWith("repos/acme/app/actions/runs/601/jobs")) {
          return {
            stdout: JSON.stringify({
              jobs: [
                {
                  name: "CI",
                  conclusion: "failure",
                  steps: [{ name: "Test", conclusion: "failure" }],
                },
              ],
            }),
          };
        }
      }

      throw new Error(`Unexpected host call: ${call.method}`);
    },
  });

  try {
    await plugin(api);

    const db = api.storage.database();

    const insert = db.prepare("INSERT INTO github_auto_attempts VALUES (?,?,?,?,?,?,?,?,?,?)");

    insert.run(
      "ghas_stale",
      "ins_stopped",
      "proj_app",
      "acme/app",
      "ci:acme/app:10:main:sha_ci_old",
      today,
      "active",
      JSON.stringify({ lastOutcome: "" }),
      now,
      now,
    );
    insert.run(
      "ghas_live",
      "ins_running",
      "proj_app",
      "acme/app",
      "ci:acme/app:20:main:sha_lint_old",
      today,
      "active",
      JSON.stringify({ lastOutcome: "" }),
      now,
      now,
    );

    const res = await machineCall(harness, "autoSolveStart", baseInvocation("check-events"));

    expect(res).toMatchObject({
      status: "quiescent",
      result: {
        type: "result",
        outcome: "event-found",
        payload: {
          workflowName: "CI",
          headSha: "sha_ci_new",
        },
      },
    });

    const staleRow = z
      .object({ state: z.string(), payload: z.string() })
      .parse(
        db.prepare("SELECT state, payload FROM github_auto_attempts WHERE id=?").get("ghas_stale"),
      );

    expect(staleRow.state).toBe("cancelled");
    expect(JSON.parse(staleRow.payload)).toMatchObject({ lastOutcome: "instance-stopped" });

    const liveRow = z
      .object({ state: z.string() })
      .parse(db.prepare("SELECT state FROM github_auto_attempts WHERE id=?").get("ghas_live"));

    expect(liveRow.state).toBe("active");
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("ignores cooldownCiStreams for closed PRs while keeping open PR cooldown and marks cancelled attempts in cancel()", async () => {
  const now = new Date().toISOString();
  const today = now.slice(0, 10);

  const { api, harness } = createFakePluginHost({
    sdk: {
      projects: {
        list: async () => [
          {
            id: "proj_app",
            name: "App",
            sources: [{ type: "local_path", hostId: "mac", path: "/work/app" }],
          },
        ],
      },
      hosts: { list: async () => [{ id: "mac", name: "Mac", status: "connected" }] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method === "discover") {
        return { repos: [{ repo: "acme/app", path: "/work/app" }], problems: [] };
      }

      if (call.method === "gh") {
        const { args } = discoveryContract.gh.input.parse(call.input);
        const endpoint = args[1] ?? "";

        if (endpoint.startsWith("notifications")) {
          return {
            stdout: JSON.stringify([
              {
                id: "n_closed_pr",
                reason: "ci_activity",
                unread: true,
                updated_at: now,
                repository: { full_name: "acme/app", default_branch: "main" },
                subject: {
                  title: "CI workflow run failed for main branch",
                  type: "CheckSuite",
                  url: null,
                  latest_comment_url: null,
                },
              },
              {
                id: "n_open_pr",
                reason: "ci_activity",
                unread: true,
                updated_at: now,
                repository: { full_name: "acme/app", default_branch: "main" },
                subject: {
                  title: "Release workflow run failed for main branch",
                  type: "CheckSuite",
                  url: null,
                  latest_comment_url: null,
                },
              },
            ]),
          };
        }

        if (endpoint.startsWith("repos/acme/app/actions/runs?")) {
          return {
            stdout: JSON.stringify({
              workflow_runs: [
                {
                  id: 701,
                  workflow_id: 10,
                  name: "CI",
                  head_branch: "main",
                  head_sha: "sha_after_merge",
                  event: "push",
                  status: "completed",
                  conclusion: "failure",
                  created_at: now,
                  updated_at: now,
                  html_url: "https://github.com/acme/app/actions/runs/701",
                },
                {
                  id: 702,
                  workflow_id: 30,
                  name: "Release",
                  head_branch: "main",
                  head_sha: "sha_while_open",
                  event: "push",
                  status: "completed",
                  conclusion: "failure",
                  created_at: now,
                  updated_at: now,
                  html_url: "https://github.com/acme/app/actions/runs/702",
                },
              ],
            }),
          };
        }

        if (endpoint === "repos/acme/app/pulls/8") {
          return { stdout: JSON.stringify({ state: "closed" }) };
        }

        if (endpoint === "repos/acme/app/pulls/9") {
          return { stdout: JSON.stringify({ state: "open" }) };
        }

        if (endpoint.startsWith("repos/acme/app/pulls?")) {
          return { stdout: JSON.stringify([]) };
        }

        if (endpoint.startsWith("repos/acme/app/actions/runs/701/jobs")) {
          return {
            stdout: JSON.stringify({
              jobs: [{ name: "CI", conclusion: "failure", steps: [] }],
            }),
          };
        }
      }

      throw new Error(`Unexpected host call: ${call.method}`);
    },
  });

  try {
    await plugin(api);

    const db = api.storage.database();

    const insert = db.prepare("INSERT INTO github_auto_attempts VALUES (?,?,?,?,?,?,?,?,?,?)");

    insert.run(
      "ghas_merged_pr8",
      "ins_old_1",
      "proj_app",
      "acme/app",
      "ci:acme/app:10:main:sha_before_merge",
      today,
      "completed",
      JSON.stringify({ lastOutcome: "pr-created", prNumber: 8 }),
      now,
      now,
    );
    insert.run(
      "ghas_open_pr9",
      "ins_old_2",
      "proj_app",
      "acme/app",
      "ci:acme/app:30:main:sha_open_pr",
      today,
      "completed",
      JSON.stringify({ lastOutcome: "pr-created", prNumber: 9 }),
      now,
      now,
    );

    const found = await machineCall(harness, "autoSolveStart", baseInvocation("check-events"));

    expect(found).toMatchObject({
      status: "quiescent",
      result: {
        type: "result",
        outcome: "event-found",
        payload: {
          workflowName: "CI",
          headSha: "sha_after_merge",
        },
      },
    });

    const runId = z
      .object({ result: z.object({ payload: z.object({ runId: z.string() }) }) })
      .parse(found).result.payload.runId;

    const cancelled = await machineCall(
      harness,
      "autoSolveCancel",
      baseInvocation("cleanup", { runId }),
    );

    expect(cancelled).toMatchObject({
      status: "quiescent",
      result: { type: "cancelled" },
    });

    const cancelledRow = z
      .object({ state: z.string(), payload: z.string() })
      .parse(db.prepare("SELECT state, payload FROM github_auto_attempts WHERE id=?").get(runId));

    expect(cancelledRow.state).toBe("cancelled");
    expect(JSON.parse(cancelledRow.payload)).toMatchObject({ lastOutcome: "cancelled" });

    // Second check-events still skips workflow 30 because PR #9 is open.
    const next = await machineCall(harness, "autoSolveStart", baseInvocation("check-events", {}));

    expect(next).toMatchObject({
      status: "quiescent",
      result: { type: "result", outcome: "no-events" },
    });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("rejects manual controls and fabricated launch requests before reading the machine", async () => {
  const { api, harness } = createFakePluginHost({
    sdk: {
      hosts: { list: async () => [{ id: "mac", name: "Mac", status: "connected" }] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "authStatus") return { state: "ready", error: null };

      throw new Error("Unexpected host call");
    },
  });

  try {
    await plugin(api);
    const other = { experimental_callerUser: { userId: "another", role: "member" as const } };
    await expect(
      harness.behavior.callRpc("autoSolveCheckNow", { instanceId: "watcher" }, other),
    ).rejects.toThrow("workflow owner");
    await expect(
      harness.behavior.callRpc("autoSolveCancel", baseInvocation("cleanup"), other),
    ).rejects.toThrow("workflow owner");

    const unverified = {
      callerSurface: "app" as const,
      experimental_callerUser: { userId: "local-owner", role: "owner" as const },
    };

    await expect(
      harness.behavior.callRpc("autoSolveCheckNow", { instanceId: "watcher" }, unverified),
    ).rejects.toThrow("workflow owner");
    await expect(
      harness.behavior.callRpc("autoSolveCancel", baseInvocation("cleanup"), unverified),
    ).rejects.toThrow("workflow owner");
    await expect(
      harness.behavior.callRpc("githubLaunch", {
        action: "reserve",
        reference: { kind: "private", assignmentId: "a", generation: 1, requestId: "b" },
      }),
    ).rejects.toThrow("protected investigation");
    expect(api.storage.database().prepare("SELECT * FROM github_launch_claims").all()).toEqual([]);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("caches default_branch for 2h, skips re-polling closed PRs, and bounds repo checks to 4 in flight", async () => {
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const repos = Array.from({ length: 8 }, (_, index) => `acme/repo-${index}`);
  const defaultBranchCalls = new Map<string, number>();
  let closedPrCalls = 0;
  let activeRunsCalls = 0;
  let maxConcurrentRunsCalls = 0;

  const { api, harness } = createFakePluginHost({
    sdk: {
      projects: {
        list: async () => [
          {
            id: "proj_app",
            name: "App",
            sources: [{ type: "local_path", hostId: "mac", path: "/work" }],
          },
        ],
      },
      hosts: { list: async () => [{ id: "mac", name: "Mac", status: "connected" }] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method === "discover") {
        return {
          repos: repos.map((repo, index) => ({ repo, path: `/work/repo-${index}` })),
          problems: [],
        };
      }

      if (call.method === "gh") {
        const { args } = discoveryContract.gh.input.parse(call.input);
        const endpoint = args[1] ?? "";

        if (endpoint === "repos/acme/repo-0/pulls/7") {
          closedPrCalls += 1;

          return { stdout: JSON.stringify({ state: "closed" }) };
        }

        if (/^repos\/acme\/repo-\d+$/u.test(endpoint)) {
          defaultBranchCalls.set(endpoint, (defaultBranchCalls.get(endpoint) ?? 0) + 1);

          return { stdout: JSON.stringify({ default_branch: "main" }) };
        }

        if (endpoint.endsWith("/actions/runs?per_page=20")) {
          activeRunsCalls += 1;
          maxConcurrentRunsCalls = Math.max(maxConcurrentRunsCalls, activeRunsCalls);
          await new Promise((resolve) => setTimeout(resolve, 10));
          activeRunsCalls -= 1;

          return { stdout: JSON.stringify({ workflow_runs: [] }) };
        }
      }

      throw new Error(`Unexpected host call: ${call.method}`);
    },
  });

  try {
    await plugin(api);

    api.storage
      .database()
      .prepare("INSERT INTO github_auto_attempts VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(
        "ghas_closed_7",
        "ins_old",
        "proj_app",
        "acme/repo-0",
        "ci:acme/repo-0:10:main:sha_old",
        today,
        "completed",
        JSON.stringify({ prNumber: 7, lastOutcome: "pr-created" }),
        now,
        now,
      );

    await machineCall(
      harness,
      "autoSolveStart",
      baseInvocation("check-events", { triggers: "actions_failure" }),
    );
    expect(closedPrCalls).toBe(1);
    expect(defaultBranchCalls.size).toBe(8);
    expect(maxConcurrentRunsCalls).toBeGreaterThan(1);
    expect(maxConcurrentRunsCalls).toBeLessThanOrEqual(4);

    // Second tick reuses cached default_branch and persisted closed PR state without re-polling.
    await machineCall(
      harness,
      "autoSolveStart",
      baseInvocation("check-events", { triggers: "actions_failure" }),
    );
    expect(closedPrCalls).toBe(1);
    expect([...defaultBranchCalls.values()].every((count) => count === 1)).toBe(true);
  } finally {
    await harness.lifecycle.dispose();
  }
});
