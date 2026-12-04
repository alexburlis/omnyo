import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { z } from "zod";
import { rpcContract } from "../contract";
import { createSentryPlugin } from "../server";
import { hasRunMarker } from "../src/publication-identity";
import { route, sentryIssue } from "./fixtures";

const hosts: FakePluginHost[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

const baseRoute = {
  ...route(),
  enabled: true,
  delivery: "pr" as const,
  githubRepository: "acme/app",
};

function makeInvocation(
  operation: "check-issues" | "create-pr" | "merge-pr" | "triage-sentry" | "cleanup",
  context: Record<string, string | number | boolean> = {},
  attemptId = `try_${operation}`,
) {
  return {
    instanceId: "ins_1",
    entryId: "ent_1",
    invocationId: `inv_${operation}`,
    attemptId,
    generation: 1,
    specHash: "a".repeat(64),
    projectId: baseRoute.projectId,
    environmentId: "env_1",
    stateId: operation,
    operation,
    context: {
      deliveryMode: "draft-pr",
      targetBranch: "",
      mergeMethod: "squash",
      requireReproduction: true,
      requireReview: true,
      sentryTriage: "resolve-next-release",
      severityFilter: "error",
      onFailure: "skip-and-continue",
      dailyLimit: 5,
      routeId: "",
      ...context,
    },
    deadlineAt: Date.now() + 60_000,
  };
}

describe("Sentry Auto-Solve & Fresh Chat RPCs", () => {
  it("always spawns distinct fresh chats for chat.solveIssue and chat.solveProject without blocking on repo_claims", async () => {
    let threadSeq = 0;

    const host = createFakePluginHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      sdk: {
        environments: {
          list: () => [],
        },
        providers: {
          models: () => {
            throw new Error("No explicit solver model configured");
          },
        },
        threads: {
          spawn: () => ({ id: `thr_fresh_${++threadSeq}`, environmentId: null }),
        },
      },
    });

    hosts.push(host);
    host.harness.experimental_setThreadOwner("thr_home_9", "usr_owner_1");

    await createSentryPlugin(async (input) => {
      const url = new URL(String(input));

      if (url.pathname.endsWith("/events/latest/")) {
        return Response.json({
          title: "TypeError: Cannot read id",
          culprit: "src/app.ts in run",
          message: "Bearer secret_token_1234567890 failed",
          entries: [
            {
              type: "exception",
              data: {
                values: [
                  {
                    type: "TypeError",
                    value: "Cannot read id",
                    stacktrace: {
                      frames: [
                        { filename: "src/app.ts", function: "run", lineNo: 42, inApp: true },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        });
      }

      if (url.pathname.endsWith("/issues/")) {
        return Response.json([
          { ...sentryIssue("101"), culprit: "src/a.ts", count: "25", userCount: 8 },
          { ...sentryIssue("102"), culprit: "src/b.ts", count: "99", userCount: 30 },
        ]);
      }

      return Response.json({
        ...sentryIssue("101"),
        culprit: "src/a.ts",
        count: "25",
        userCount: 8,
      });
    })(host.api);

    await host.harness.behavior.callRpc("routes.save", baseRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: baseRoute.id, enabled: true });
    await host.harness.behavior.callRpc("sync", { dryRun: false });

    const first = await host.harness.behavior.callRpc("chat.solveIssue", {
      routeId: baseRoute.id,
      issueUrl: "https://acme.sentry.io/issues/101/",
      model: null,
    });

    const second = await host.harness.behavior.callRpc("chat.solveIssue", {
      routeId: baseRoute.id,
      issueUrl: "https://acme.sentry.io/issues/101/",
      model: null,
    });

    const projectChat = await host.harness.behavior.callRpc("chat.solveProject", {
      projectId: baseRoute.projectId,
      routeId: null,
      search: "",
      severity: "",
      model: null,
    });

    expect(first).toMatchObject({ threadId: "thr_fresh_1", kind: "issue", shortId: "CLIENT-101" });
    expect(second).toMatchObject({ threadId: "thr_fresh_2", kind: "issue", shortId: "CLIENT-101" });
    expect(projectChat).toMatchObject({
      threadId: "thr_fresh_3",
      kind: "project",
      issueCount: 2,
    });

    const spawns = host.harness.inspection.sdk.callsTo("threads.spawn");
    expect(spawns).toHaveLength(3);

    const firstPrompt = JSON.stringify(spawns[0]);
    expect(firstPrompt).not.toContain("secret_token_1234567890");
    expect(firstPrompt).toContain("src/app.ts:42");

    const inboxByEvents = rpcContract["inbox.list"].output.parse(
      await host.harness.behavior.callRpc("inbox.list", {
        projectId: baseRoute.projectId,
        routeId: null,
        search: "src/b.ts",
        severity: "",
        sort: "events",
        offset: 0,
      }),
    );

    expect(inboxByEvents.incidents.map((item) => item.id)).toEqual(["102"]);
    expect(inboxByEvents.incidents[0]?.count).toBe(99);
    expect(inboxByEvents.incidents[0]?.userCount).toBe(30);
  });

  it("executes autoSolve check-issues -> create-pr -> merge-pr -> triage-sentry -> cleanup and enforces dailyLimit", async () => {
    const sentryRequests: Array<{ method: string; path: string; body: string | null }> = [];
    const hostCalls: Array<{ method: string; input: unknown }> = [];

    const host = createFakePluginHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      experimental_callHostRpc: (request) => {
        hostCalls.push({ method: request.method, input: request.input });

        switch (request.method) {
          case "inspectRepository":
            return {
              repositoryPath: baseRoute.repositoryPath,
              commonDirectory: "/projects/umbrella/.git",
              baseSha: "a".repeat(40),
              branch: "main",
              remoteUrl: "acme/app",
              dirtyPaths: [],
            };
          case "worktreePath":
            return { path: "/tmp/wt-as-1" };
          case "createWorktree":
            return {
              path: "/tmp/wt-as-1",
              baseSha: "a".repeat(40),
              branch: "sentry/auto-client-102",
            };
          case "autoSolvePublish":
            return {
              url: "https://github.com/acme/app/pull/55",
              number: 55,
              head: "b".repeat(40),
              branch: "sentry/auto-client-102",
              baseBranch: "main",
              draft: false,
            };
          case "autoSolveMerge":
            return {
              status: "merged",
              head: "b".repeat(40),
              mergeCommit: "c".repeat(40),
              prUrl: "https://github.com/acme/app/pull/55",
              reason: null,
            };
          case "autoSolveCleanupWorktree":
            return { removed: true, preservedSha: "c".repeat(40) };
          default:
            throw new Error(`Unexpected host call: ${request.method}`);
        }
      },
    });

    hosts.push(host);

    let issueResolved = false;
    const postedComments: Array<{ type: string; data: { text: string } }> = [];

    await createSentryPlugin(async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      sentryRequests.push({
        method,
        path: url.pathname,
        body: init?.body ? String(init.body) : null,
      });

      if (url.pathname.endsWith("/issues/")) {
        return Response.json([
          { ...sentryIssue("101"), level: "error", lastSeen: "2026-10-18T11:00:00Z" },
          {
            ...sentryIssue("102"),
            level: "fatal",
            culprit: "src/crash.ts",
            lastSeen: "2026-10-18T10:00:00Z",
          },
        ]);
      }

      if (url.pathname.endsWith("/events/latest/")) {
        return Response.json({ title: "Fatal panic", culprit: "src/crash.ts" });
      }

      if (url.pathname.endsWith("/issues/102/")) {
        if (method === "PUT") issueResolved = true;

        return Response.json({
          ...sentryIssue("102"),
          level: "fatal",
          status: issueResolved ? "resolved" : "unresolved",
        });
      }

      if (url.pathname.endsWith("/activities/")) return Response.json({ activity: [] });

      if (url.pathname.endsWith("/comments/")) {
        if (method === "POST") {
          const parsedBody = z.object({ text: z.string() }).parse(JSON.parse(String(init?.body)));
          postedComments.push({ type: "note", data: { text: parsedBody.text } });

          return Response.json({ id: `note_${postedComments.length}` });
        }

        return Response.json(postedComments);
      }

      return Response.json([]);
    })(host.api);

    await host.harness.behavior.callRpc("routes.save", baseRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: baseRoute.id, enabled: true });

    const checkRes = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation("check-issues", {
          deliveryMode: "pr-auto-merge",
          severityFilter: "fatal",
          dailyLimit: 1,
        }),
      ),
    );

    expect(checkRes.result).toMatchObject({
      type: "result",
      outcome: "issue-found",
      payload: {
        issueId: "102",
        shortId: "CLIENT-102",
        issueTitle: "src/crash.ts",
        worktreePath: "/tmp/wt-as-1",
      },
    });

    const foundPayload = z
      .object({ runId: z.string(), branch: z.string() })
      .parse(checkRes.result?.payload);

    const runId = foundPayload.runId;
    const branch = foundPayload.branch;

    expect(
      await host.harness.behavior.callRpc(
        "autoSolve.authorize",
        makeInvocation("create-pr", {
          deliveryMode: "pr-auto-merge",
          activeRouteId: baseRoute.id,
          githubRepository: "acme/app",
        }),
      ),
    ).toMatchObject({ allowed: true, scope: "create-pr:acme/app" });

    const prRes = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation("create-pr", {
          runId,
          activeRouteId: baseRoute.id,
          shortId: "CLIENT-102",
          issueTitle: "Fatal panic",
          issueUrl: "https://acme.sentry.io/issues/102/",
          worktreePath: "/tmp/wt-as-1",
          branch,
          baseBranch: "main",
          baseSha: "a".repeat(40),
          commitSha: "b".repeat(40),
          fixSummary: "Fixed panic",
          reproCommand: "pnpm test",
          rootCause: "Null deref",
          reviewSummary: "Approved",
          deliveryMode: "pr-auto-merge",
          githubRepository: "acme/app",
        }),
      ),
    );

    expect(prRes.result).toMatchObject({
      outcome: "pr-created",
      payload: { prNumber: 55, prUrl: "https://github.com/acme/app/pull/55" },
    });

    const mergeRes = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation("merge-pr", {
          runId,
          activeRouteId: baseRoute.id,
          worktreePath: "/tmp/wt-as-1",
          branch,
          baseBranch: "main",
          githubRepository: "acme/app",
          prNumber: 55,
          headSha: "b".repeat(40),
          mergeMethod: "squash",
        }),
      ),
    );

    expect(mergeRes.result).toMatchObject({
      outcome: "merged",
      payload: { mergeCommit: "c".repeat(40) },
    });

    const triageRes = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation("triage-sentry", {
          runId,
          activeRouteId: baseRoute.id,
          issueId: "102",
          prUrl: "https://github.com/acme/app/pull/55",
          mergeCommit: "c".repeat(40),
          fixSummary: "Fixed panic",
          sentryTriage: "resolve-next-release",
        }),
      ),
    );

    expect(triageRes.result).toMatchObject({ outcome: "triaged" });
    expect(
      sentryRequests.some((req) => req.method === "PUT" && req.body?.includes("inNextRelease")),
    ).toBe(true);

    const cleanupRes = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation("cleanup", {
          runId,
          activeRouteId: baseRoute.id,
          worktreePath: "/tmp/wt-as-1",
          branch,
          lastOutcome: "merged",
          prUrl: "https://github.com/acme/app/pull/55",
        }),
      ),
    );

    expect(cleanupRes.result).toMatchObject({ outcome: "cleaned" });
    expect(hostCalls.map((item) => item.method)).toContain("autoSolveCleanupWorktree");

    // Second check-issues hits dailyLimit: 1
    const blockedByLimit = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation(
          "check-issues",
          { deliveryMode: "pr-auto-merge", severityFilter: "all", dailyLimit: 1 },
          "try_check_2",
        ),
      ),
    );

    expect(blockedByLimit.result).toMatchObject({ outcome: "no-issues" });
  });

  it("wakes running State Machine instances via sm_instance_signal when a signed Sentry webhook arrives", async () => {
    const signals: unknown[] = [];

    const host = createFakePluginHost({
      pluginId: "sentry",
      settings: {
        apiOrigin: "https://de.sentry.io",
        apiToken: "tok_synthetic",
        webhookSecret: "whsec_test_secret",
      },
      sdk: {
        plugins: {
          callRpc: (request) => {
            if (request.pluginId !== "state-machines") throw new Error("Unexpected plugin");

            if (request.method === "sm_instance_list") {
              return {
                ok: true,
                value: [
                  {
                    instanceId: "ins_watch_1",
                    lifecycle: "running",
                    stateId: "watch",
                    updatedAt: Date.now(),
                  },
                ],
              };
            }

            if (request.method === "sm_events_catalog") {
              return {
                ok: true,
                value: [
                  {
                    eventType: "sentry.issue-received",
                    subscriptionId: "sub_wh_1",
                    epoch: 3,
                  },
                ],
              };
            }

            if (request.method === "sm_instance_inspect") {
              return {
                ok: true,
                value: {
                  instanceId: "ins_watch_1",
                  entryId: "ent_watch_1",
                  stateId: "watch",
                },
              };
            }

            if (request.method === "sm_instance_signal") {
              signals.push(request.input);

              return { ok: true, value: { eventId: "evt_wh_1" } };
            }

            throw new Error(`Unexpected sm method: ${request.method}`);
          },
        },
      },
    });

    hosts.push(host);

    await createSentryPlugin()(host.api);
    await host.harness.behavior.callRpc("routes.save", baseRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: baseRoute.id, enabled: true });

    const payload = JSON.stringify({
      action: "created",
      data: { issue: { id: "900", project: { id: baseRoute.sentryProjectId } } },
    });

    const sig = createHmac("sha256", "whsec_test_secret").update(payload).digest("hex");

    const response = await host.harness.behavior.fetchHttp("POST", "/webhook", {
      headers: {
        "content-type": "application/json",
        "sentry-hook-signature": sig,
        "request-id": "req_wh_1",
      },
      body: payload,
    });

    expect(response.status).toBe(202);
    await expect.poll(() => signals.length).toBe(1);
    expect(signals[0]).toMatchObject({
      instanceId: "ins_watch_1",
      entryId: "ent_watch_1",
      subscriptionId: "sub_wh_1",
      epoch: 3,
      eventType: "sentry.issue-received",
    });

    const statusRes = rpcContract.status.output.parse(
      await host.harness.behavior.callRpc("status", null),
    );

    expect(statusRes.webhookConfigured).toBe(true);
    expect(statusRes.webhookPath).toBe("/plugins/sentry/webhook");
  });

  it("selects the active environment matching the target route repository path in autoSolve.setup", async () => {
    const createdPayloads: unknown[] = [];

    const host = createFakePluginHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      sdk: {
        environments: {
          list: () => [
            {
              id: "env_scratch",
              name: "Scratch",
              projectId: baseRoute.projectId,
              hostId: baseRoute.hostId,
              path: "/tmp/scratch",
              status: "ready",
              managed: false,
              lifecycle: { phase: "active", retireAt: null },
            },
            {
              id: "env_repo",
              name: "Repo",
              projectId: baseRoute.projectId,
              hostId: baseRoute.hostId,
              path: baseRoute.repositoryPath,
              status: "ready",
              managed: false,
              lifecycle: { phase: "active", retireAt: null },
            },
          ],
        },
        providers: {
          list: () => [{ id: "codex", available: true }],
          models: () => ({
            models: [{ id: "gpt-5.4", supportedReasoningEfforts: [{ reasoningEffort: "high" }] }],
          }),
        },
        plugins: {
          callRpc: (request) => {
            if (request.pluginId !== "state-machines") throw new Error("Unexpected plugin");

            if (request.method === "sm_machine_create") {
              createdPayloads.push(request.input);

              return { ok: true, value: { machineId: "mch_setup_1" } };
            }

            throw new Error(`Unexpected sm method: ${request.method}`);
          },
        },
      },
    });

    hosts.push(host);

    await createSentryPlugin()(host.api);
    await host.harness.behavior.callRpc("routes.save", baseRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: baseRoute.id, enabled: true });

    const setupRes = rpcContract["autoSolve.setup"].output.parse(
      await host.harness.behavior.callRpc("autoSolve.setup", {
        projectId: baseRoute.projectId,
        deliveryMode: "draft-pr",
        routeId: baseRoute.id,
        startNow: false,
      }),
    );

    expect(setupRes.machineId).toBe("mch_setup_1");
    expect(createdPayloads).toHaveLength(1);
    expect(createdPayloads[0]).toMatchObject({
      projectId: baseRoute.projectId,
      environmentId: "env_repo",
      template: "sentry-auto-solve",
      initialContext: expect.objectContaining({
        deliveryMode: "draft-pr",
        routeId: baseRoute.id,
      }),
    });
  });

  it("autoSolve.setup skips interactive-only providers when falling back from preferredSolver", async () => {
    const createdPayloads: unknown[] = [];

    const host = createFakePluginHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      sdk: {
        environments: {
          list: () => [
            {
              id: "env_repo",
              name: "Repo",
              projectId: baseRoute.projectId,
              hostId: baseRoute.hostId,
              path: baseRoute.repositoryPath,
              status: "ready",
              managed: false,
              lifecycle: { phase: "active", retireAt: null },
            },
          ],
        },
        providers: {
          list: () => [
            {
              id: "acp-antigravity",
              available: true,
              capabilities: { interactiveOnly: true },
            },
            {
              id: "codex",
              available: true,
              capabilities: { interactiveOnly: false },
            },
          ],
          models: (input) =>
            input?.providerId === "codex"
              ? {
                  models: [
                    {
                      id: "fallback-codex",
                      supportedReasoningEfforts: [{ reasoningEffort: "high" }],
                    },
                  ],
                }
              : {
                  models: [
                    {
                      id: "gemini-3.1-pro",
                      supportedReasoningEfforts: [{ reasoningEffort: "high" }],
                    },
                  ],
                },
        },
        plugins: {
          callRpc: (request) => {
            if (request.pluginId !== "state-machines") throw new Error("Unexpected plugin");

            if (request.method === "sm_machine_create") {
              createdPayloads.push(request.input);

              return { ok: true, value: { machineId: "mch_setup_fallback" } };
            }

            throw new Error(`Unexpected sm method: ${request.method}`);
          },
        },
      },
    });

    hosts.push(host);

    await createSentryPlugin()(host.api);
    await host.harness.behavior.callRpc("routes.save", baseRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: baseRoute.id, enabled: true });

    const setupRes = rpcContract["autoSolve.setup"].output.parse(
      await host.harness.behavior.callRpc("autoSolve.setup", {
        projectId: baseRoute.projectId,
        deliveryMode: "draft-pr",
        routeId: baseRoute.id,
        startNow: false,
      }),
    );

    expect(setupRes.machineId).toBe("mch_setup_fallback");
    expect(createdPayloads).toHaveLength(1);
    expect(createdPayloads[0]).toMatchObject({
      environmentId: "env_repo",
      defaultExecution: {
        providerId: "codex",
        model: "fallback-codex",
        reasoningLevel: "high",
      },
    });
  });

  it("normalizes bare targetBranch onto origin/ for remote routes and sends push notification with Devin PR report", async () => {
    const inspectRefs: string[] = [];
    const publishInputs: unknown[] = [];
    const notifications: unknown[] = [];

    const remoteRoute = { ...baseRoute, id: "client_remote", baseRef: "origin/main" };

    const host = createFakePluginHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      sdk: {
        plugins: {
          callRpc: (request) => {
            if (request.pluginId === "state-machines" && request.method === "sm_instance_inspect") {
              return {
                ok: true,
                value: {
                  instanceId: "ins_1",
                  entryId: "ent_1",
                  stateId: "create-pr",
                  homeThreadId: "thr_home_9",
                },
              };
            }

            if (
              request.pluginId === "push-notifications" &&
              request.method === "notifications.send"
            ) {
              notifications.push(request.input);

              return {
                id: "ntf_pr_1",
                status: "dispatched",
                duplicate: false,
                durable: true,
                acceptedTargetCount: 1,
              };
            }

            throw new Error(`Unexpected plugin RPC: ${request.pluginId}.${request.method}`);
          },
        },
      },
      experimental_callHostRpc: (request) => {
        if (request.method === "inspectRepository") {
          const parsed = z.object({ baseRef: z.string() }).parse(request.input);
          inspectRefs.push(parsed.baseRef);

          return {
            repositoryPath: remoteRoute.repositoryPath,
            commonDirectory: "/projects/umbrella/.git",
            baseSha: "a".repeat(40),
            branch: parsed.baseRef,
            remoteUrl: "acme/app",
            dirtyPaths: [],
          };
        }

        if (request.method === "worktreePath") return { path: "/tmp/wt-as-remote" };

        if (request.method === "createWorktree") {
          const parsed = z.object({ branch: z.string(), baseSha: z.string() }).parse(request.input);

          return {
            path: "/tmp/wt-as-remote",
            baseSha: parsed.baseSha,
            branch: parsed.branch,
          };
        }

        if (request.method === "autoSolvePublish") {
          publishInputs.push(request.input);

          return {
            url: "https://github.com/acme/app/pull/88",
            number: 88,
            head: "b".repeat(40),
            branch: "sentry/auto-client-103",
            baseBranch: "sentry-e2e/controlled-test",
            draft: true,
          };
        }

        throw new Error(`Unexpected host call: ${request.method}`);
      },
    });

    hosts.push(host);
    host.harness.experimental_setThreadOwner("thr_home_9", "usr_owner_1");

    await createSentryPlugin(async (input) => {
      const url = new URL(String(input));

      if (url.pathname.endsWith("/issues/")) {
        return Response.json([{ ...sentryIssue("103"), level: "error" }]);
      }

      if (url.pathname.endsWith("/events/latest/")) {
        return Response.json({ title: "Unhandled status", culprit: "AuthCallbackView.tsx" });
      }

      return Response.json([]);
    })(host.api);

    await host.harness.behavior.callRpc("routes.save", remoteRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: remoteRoute.id, enabled: true });

    const checkRes = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation("check-issues", {
          routeId: remoteRoute.id,
          targetBranch: "sentry-e2e/controlled-test",
        }),
      ),
    );

    expect(inspectRefs).toEqual(["origin/sentry-e2e/controlled-test"]);
    expect(checkRes.result).toMatchObject({
      outcome: "issue-found",
      payload: {
        baseBranch: "sentry-e2e/controlled-test",
      },
    });

    const found = z
      .object({ runId: z.string(), branch: z.string() })
      .parse(checkRes.result?.payload);

    await host.harness.behavior.callRpc(
      "autoSolve.start",
      makeInvocation("create-pr", {
        runId: found.runId,
        activeRouteId: remoteRoute.id,
        shortId: "CLIENT-103",
        issueTitle: "Unhandled status",
        issueUrl: "https://acme.sentry.io/issues/103/",
        worktreePath: "/tmp/wt-as-remote",
        branch: found.branch,
        baseBranch: "sentry-e2e/controlled-test",
        baseSha: "a".repeat(40),
        commitSha: "b".repeat(40),
        reproEnvironment: "Headless Chromium on Vite localhost:4173",
        reproCommand: "playwright open /auth/callback?status=cancelled",
        rootCause: "STATUS_CONTENT lookup returned undefined",
        fixSummary: "Fallback unknown status values cleanly",
        verificationReport: "Before: TypeError crash; After: renders unknown status cleanly",
        reviewSummary: "Approved",
        deliveryMode: "draft-pr",
        githubRepository: "acme/app",
      }),
    );

    expect(publishInputs).toHaveLength(1);
    const publishedBody = z.object({ body: z.string() }).parse(publishInputs[0]).body;
    expect(hasRunMarker(publishedBody, found.runId)).toBe(true);
    expect(publishedBody.split("\n")).toContain(`sentry-run:${found.runId}`);
    expect(publishInputs[0]).toMatchObject({
      draft: true,
      baseBranch: "sentry-e2e/controlled-test",
      body: expect.stringContaining(
        "### Reproduction environment\nHeadless Chromium on Vite localhost:4173",
      ),
    });
    expect(publishInputs[0]).toMatchObject({
      body: expect.stringContaining(
        "### Before / after verification\nBefore: TypeError crash; After: renders unknown status cleanly",
      ),
    });

    expect(notifications).toEqual([
      {
        id: `sentry-autosolve-pr-${found.runId}`,
        title: "Draft PR #88 ready: CLIENT-103",
        body: expect.stringContaining("Verified in Headless Chromium on Vite localhost:4173"),
        recipientUserIds: ["usr_owner_1"],
        routePath: "/threads/thr_home_9",
      },
    ]);

    const logRes = rpcContract["autoSolve.log"].output.parse(
      await host.harness.behavior.callRpc("autoSolve.log", {
        ...makeInvocation("create-pr"),
        cursor: 0,
        limit: 8192,
      }),
    );

    expect(logRes.text).toContain(
      "Sent Omnyo push notification (dispatched, targets=1, id=ntf_pr_1)",
    );
  });

  it("omits recipientUserIds when home thread owner cannot be resolved for create-pr notification", async () => {
    const notifications: unknown[] = [];

    const host = createFakePluginHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      sdk: {
        plugins: {
          callRpc: (request) => {
            if (request.pluginId === "state-machines" && request.method === "sm_instance_inspect") {
              return {
                ok: true,
                value: {
                  instanceId: "ins_1",
                  entryId: "ent_1",
                  stateId: "create-pr",
                  homeThreadId: "thr_local_only",
                },
              };
            }

            if (
              request.pluginId === "push-notifications" &&
              request.method === "notifications.send"
            ) {
              notifications.push(request.input);

              return {
                id: "ntf_pr_local",
                status: "queued",
                duplicate: false,
                durable: true,
                acceptedTargetCount: 0,
              };
            }

            throw new Error(`Unexpected plugin RPC: ${request.pluginId}.${request.method}`);
          },
        },
      },
      experimental_callHostRpc: (request) => {
        if (request.method === "autoSolvePublish") {
          return {
            url: "https://github.com/acme/app/pull/89",
            number: 89,
            head: "b".repeat(40),
            branch: "sentry/auto-client-104",
            baseBranch: "main",
            draft: true,
          };
        }

        throw new Error(`Unexpected host call: ${request.method}`);
      },
    });

    hosts.push(host);
    host.harness.experimental_setThreadOwner("thr_local_only", null);

    await createSentryPlugin(async () => Response.json([]))(host.api);
    await host.harness.behavior.callRpc("routes.save", baseRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: baseRoute.id, enabled: true });

    await host.harness.behavior.callRpc(
      "autoSolve.start",
      makeInvocation("create-pr", {
        runId: "run_local_owner",
        activeRouteId: baseRoute.id,
        shortId: "CLIENT-104",
        issueTitle: "Local fallback bug",
        issueUrl: "https://acme.sentry.io/issues/104/",
        worktreePath: "/tmp/wt-as-local",
        branch: "sentry/auto-client-104",
        baseBranch: "main",
        baseSha: "a".repeat(40),
        commitSha: "b".repeat(40),
        reproCommand: "pnpm test",
        rootCause: "Missing guard",
        fixSummary: "Added guard",
        reviewSummary: "Approved",
        deliveryMode: "draft-pr",
        githubRepository: "acme/app",
      }),
    );

    expect(notifications).toEqual([
      {
        id: "sentry-autosolve-pr-run_local_owner",
        title: "Draft PR #89 ready: CLIENT-104",
        body: expect.stringContaining("https://github.com/acme/app/pull/89"),
        routePath: "/threads/thr_local_only",
      },
    ]);
  });
});
