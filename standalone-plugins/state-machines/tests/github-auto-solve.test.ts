import { afterEach, describe, expect, it } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { githubAutoSolveRequest } from "../src/actions/github-workflow.js";
import { createOmnyoStateMachineAdapter } from "../src/actions/omnyo-adapter.js";
import {
  githubAutoSolveEffects,
  githubWorkflowOutcomes,
} from "../src/contracts/github-workflow.js";
import { compileDraft } from "../src/definition/draft.js";
import { validateDefinition } from "../src/definition/validate.js";
import type { ActionInvocation } from "../src/runtime/adapter.js";
import { createGithubAutoSolveDraft, createGithubWatcherDraft } from "../templates/index.js";
import { ControlledAdapter, setup as runtime, signal } from "./runtime-fixtures.js";

it("obtains one launch permission before a preloaded Auto Solve home, even after losing its reply", async () => {
  class LosingHome extends ControlledAdapter {
    requests = new Set<string>();
    async claimGithubStart(input: { requestId: string }) {
      if (this.requests.has(input.requestId)) throw new Error("Launch held");
      this.requests.add(input.requestId);

      return { runId: "ghas_direct" };
    }
    override async createHomeThread(input: Parameters<ControlledAdapter["createHomeThread"]>[0]) {
      await super.createHomeThread(input);

      return Promise.reject(new Error("lost home reply"));
    }
  }

  const adapter = new LosingHome();
  const f = setup(undefined, adapter);

  const { machineId } = f.service.createMachine({
    projectId: "project",
    name: "Auto Solve",
    template: "github-auto-solve",
    environmentId: "environment",
    defaultExecution: DEFAULT_EXECUTION,
    requestId: "create",
    initialContext: {
      runMode: "single-event",
      eventKey: "notif:org/repo:90:today",
      githubRepository: "org/repo",
    },
  });

  const { versionId } = f.service.publishVersion({
    machineId,
    expectedRevision: 0,
    requestId: "publish",
  });

  const start = {
    machineId,
    versionId,
    environmentId: "environment",
    home: { kind: "new", title: null } as const,
    requestId: "repeat",
  };

  await expect(f.service.startInstance(start)).rejects.toThrow("lost home reply");
  const reopened = setup(f.database, adapter);
  await expect(reopened.service.startInstance(start)).rejects.toThrow("Launch held");
  expect(adapter.homes).toHaveLength(1);
  expect(reopened.service.listInstances({ machineId })).toHaveLength(0);
  f.database.close();
});

function setup(database?: Parameters<typeof runtime>[0], adapter?: ControlledAdapter) {
  class GithubAdapter extends ControlledAdapter {
    async claimGithubStart() {
      return { runId: "ghas_flow" };
    }
  }

  return runtime(database, adapter ?? new GithubAdapter());
}

const hosts: FakePluginHost[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

const DEFAULT_EXECUTION = {
  providerId: "codex",
  model: "gpt-6.2-sol",
  reasoningLevel: "high",
} as const;

function makeWatcherDraft(overrides?: Record<string, string | number | boolean>) {
  return createGithubWatcherDraft({
    machineId: "mch_gh_watcher_test",
    environmentId: "environment",
    defaultExecution: DEFAULT_EXECUTION,
    initialContext: overrides,
  });
}

function makeAutoSolveDraft(overrides?: Record<string, string | number | boolean>) {
  return createGithubAutoSolveDraft({
    machineId: "mch_gh_auto_solve_test",
    environmentId: "environment",
    defaultExecution: DEFAULT_EXECUTION,
    initialContext: overrides,
  });
}

function githubInvocation(
  operation:
    | "check-events"
    | "dispatch-project"
    | "prepare-worktree"
    | "create-pr"
    | "merge-pr"
    | "record-report"
    | "triage-github"
    | "cleanup",
): ActionInvocation {
  const draft = operation === "dispatch-project" ? makeWatcherDraft() : makeAutoSolveDraft();

  const state = draft.states.find((item) => item.kind === "command" && item.id === operation);

  if (!state || state.kind !== "command" || !state.action.environmentId) {
    throw new Error(`Missing command fixture for ${operation}`);
  }

  return {
    instanceId: "ins_gh_auto",
    entryId: "ent_gh_auto",
    invocationId: "inv_gh_auto",
    attemptId: "try_gh_auto",
    generation: 1,
    specHash: "b".repeat(64),
    projectId: "proj_test",
    environmentId: "environment",
    state: {
      ...state,
      action: { ...state.action, environmentId: "environment" },
    },
    context: { ...draft.initialContext, runId: "ghrun_test", githubRepository: "acme/app" },
    dispatchedAt: 1000,
    deadlineAt: 61000,
    threadId: null,
    attempt: 1,
    homeThreadId: null,
  };
}

function setupDelegation(allowed = true) {
  const requests: { pluginId: string; method: string; input: unknown }[] = [];

  const host = createFakePluginHost({
    pluginId: "state-machines",
    sdk: {
      environments: {
        get: () => ({
          projectId: "proj_test",
          hostId: "host_original",
          path: "/workspace",
          managed: false,
          lifecycle: { phase: "active", retireAt: null },
        }),
      },
      plugins: {
        callRpc: (request) => {
          requests.push({
            pluginId: request.pluginId,
            method: request.method,
            input: request.input,
          });

          if (request.method === "autoSolveAuthorize") {
            return allowed
              ? {
                  allowed: true,
                  reference: "github-auto-solve:ins_gh_auto",
                  scope: "create-pr:acme/app",
                }
              : { allowed: false };
          }

          if (request.method === "autoSolveLog") {
            return { text: "GitHub step completed", nextCursor: 21, truncated: false };
          }

          if (request.method === "autoSolveCancel") {
            return {
              status: "quiescent",
              confirmedLive: false,
              result: { type: "cancelled", payload: {} },
            };
          }

          return {
            status: "quiescent",
            confirmedLive: false,
            result: { type: "result", outcome: "pr-created", payload: { prNumber: 9 } },
          };
        },
      },
    },
    experimental_callHostRpc: () => {
      throw new Error("A GitHub auto-solve command must not execute on the host directly");
    },
  });

  hosts.push(host);

  return { adapter: createOmnyoStateMachineAdapter(host.api), requests };
}

describe("GitHub Watcher & Auto-Solve templates", () => {
  it("compiles and validates both templates with zero errors and zero warnings", () => {
    for (const draft of [makeWatcherDraft(), makeAutoSolveDraft()]) {
      const compiled = compileDraft(draft);
      expect(compiled.valid).toBe(true);
      expect(compiled.problems).toEqual([]);
      expect(compiled.definition).not.toBeNull();

      if (!compiled.definition) throw new Error("Expected compiled definition");

      const validated = validateDefinition(compiled.definition);
      expect(validated.valid).toBe(true);
      expect(validated.problems).toEqual([]);

      for (const state of draft.states) {
        if (state.kind === "agent") expect(state.action.prompt).not.toMatch(/\{\{/);

        if (state.kind === "manual") expect(state.prompt).not.toMatch(/\{\{/);
      }
    }
  });

  it("recognizes all 8 omnyo workspace-github auto-solve operations and rejects mismatched effects or dynamic argv", () => {
    for (const op of [
      "check-events",
      "dispatch-project",
      "prepare-worktree",
      "create-pr",
      "merge-pr",
      "record-report",
      "triage-github",
      "cleanup",
    ] as const) {
      const inv = githubInvocation(op);

      const argv =
        inv.state.kind === "command"
          ? inv.state.action.argv.map((part) => ("literal" in part ? part.literal : ""))
          : [];

      const request = githubAutoSolveRequest(inv, argv);
      expect(request?.operation).toBe(op);
      expect(githubWorkflowOutcomes(inv.state)).toBeTruthy();

      const badEffect = { ...inv, state: { ...inv.state, effect: "local-read" as const } };
      expect(() => githubAutoSolveRequest(badEffect, argv)).toThrow("SCOPE_MISMATCH");

      if (inv.state.kind !== "command") throw new Error("Expected command");

      const dynamicArgv = {
        ...inv,
        state: {
          ...inv.state,
          action: {
            ...inv.state.action,
            argv: [
              { literal: "omnyo" },
              { literal: "workspace-github" },
              { literal: "auto-solve" },
              { contextPath: "deliveryMode" },
            ],
          },
        },
      };

      expect(() => githubAutoSolveRequest(dynamicArgv, argv)).toThrow("SCOPE_MISMATCH");
      expect(githubWorkflowOutcomes(dynamicArgv.state)).toBeNull();
    }

    expect(githubAutoSolveEffects["create-pr"]).toBe("external-write");
    expect(githubAutoSolveEffects["merge-pr"]).toBe("external-write");
    expect(githubAutoSolveEffects["triage-github"]).toBe("external-write");
  });

  it("delegates GitHub auto-solve authorize, start, inspect, cancel and log to workspace-github RPCs", async () => {
    const { adapter, requests } = setupDelegation(true);
    const inv = githubInvocation("create-pr");

    expect(await adapter.authorize?.(inv)).toMatchObject({ allowed: true });
    expect(await adapter.start(inv)).toMatchObject({
      status: "quiescent",
      result: { type: "result", outcome: "pr-created" },
    });
    expect(await adapter.inspect(inv)).toMatchObject({ status: "quiescent" });
    expect(await adapter.cancel(inv)).toMatchObject({
      status: "quiescent",
      result: { type: "cancelled" },
    });
    expect(await adapter.readLog({ invocation: inv, cursor: 0, limit: 50 })).toEqual({
      text: "GitHub step completed",
      nextCursor: 21,
      truncated: false,
    });
    await adapter.retire?.(inv);

    expect(requests.map((item) => [item.pluginId, item.method])).toEqual([
      ["workspace-github", "autoSolveAuthorize"],
      ["workspace-github", "autoSolveAuthorize"],
      ["workspace-github", "autoSolveStart"],
      ["workspace-github", "autoSolveInspect"],
      ["workspace-github", "autoSolveCancel"],
      ["workspace-github", "autoSolveLog"],
    ]);

    const { adapter: deniedAdapter, requests: deniedRequests } = setupDelegation(false);
    expect(await deniedAdapter.authorize?.(inv)).toEqual({ allowed: false });
    await expect(deniedAdapter.start(inv)).rejects.toThrow("AUTHORITY_REQUIRED");
    expect(deniedRequests.map((item) => item.method)).toEqual([
      "autoSolveAuthorize",
      "autoSolveAuthorize",
    ]);
  });

  it("runs watcher check -> dispatch -> watch and manual check-now signal", async () => {
    const f = setup();

    const completeStep = async (
      expectedStateId: string,
      outcome: string,
      payload: Record<string, string | number | boolean> = {},
    ) => {
      await f.service.tick();
      const inv = f.adapter.starts.at(-1);
      expect(inv?.state.id).toBe(expectedStateId);
      f.adapter.settle(inv!, {
        status: "quiescent",
        confirmedLive: false,
        result: { type: "result", outcome, payload },
        retrySafe: false,
      });
      f.advance(35_000);
      await f.service.tick();
      await f.service.tick();
    };

    const machine = f.service.createMachine({
      projectId: "project",
      name: "GitHub Events Watcher",
      template: "github-watcher",
      environmentId: "environment",
      defaultExecution: DEFAULT_EXECUTION,
      requestId: "req-gh-w-create",
    });

    const version = f.service.publishVersion({
      machineId: machine.machineId,
      expectedRevision: 0,
      requestId: "req-gh-w-pub",
    });

    const started = await f.service.startInstance({
      machineId: machine.machineId,
      versionId: version.versionId,
      environmentId: "environment",
      home: { kind: "none" },
      requestId: "req-gh-w-start",
    });

    await completeStep("check-events", "event-found", {
      runId: "ghrun_1",
      eventKey: "ci:acme/app:10:main:sha1",
      eventKind: "ci-failure",
      eventReason: "ci_activity",
      notificationId: "notif_1",
      githubRepository: "acme/app",
      targetProjectId: "project",
      targetHostId: "host_1",
      targetRepoPath: "/repo",
      workflowName: "CI",
      workflowRunId: "100",
      headBranch: "main",
      headSha: "sha1",
      baseBranch: "main",
      eventTitle: "CI failed on main",
      eventUrl: "https://github.com/acme/app/actions/runs/100",
      eventSummary: "Lint failed",
    });

    await completeStep("dispatch-project", "dispatched", {
      dispatchedInstanceId: "ins_child_1",
      dispatchedHomeThreadId: "thr_child_1",
    });

    const sleeping = f.service.inspectInstance({ instanceId: started.instanceId });
    expect(sleeping.stateId).toBe("watch");

    const catalog = f.service.eventCatalog({ instanceId: started.instanceId });
    const checkNow = catalog.find((entry) => entry.eventType === "github.check-now");
    expect(checkNow).toBeTruthy();

    await signal(f.service, started.instanceId, "evt_check_now_1", "github.check-now");
    await f.service.tick();
    await completeStep("check-events", "no-events");
    expect(f.service.inspectInstance({ instanceId: started.instanceId }).stateId).toBe("watch");
  });

  it("preserves ciSuggestions across solve-code, skips triage when markNotificationRead=never, and ends cleanly in single-event mode", async () => {
    const f = setup();

    const completeStep = async (
      expectedStateId: string,
      outcome: string,
      payload: Record<string, string | number | boolean> = {},
    ) => {
      await f.service.tick();
      const inv = f.adapter.starts.at(-1);
      expect(inv?.state.id).toBe(expectedStateId);
      f.adapter.settle(inv!, {
        status: "quiescent",
        confirmedLive: false,
        result: { type: "result", outcome, payload },
        retrySafe: false,
      });
      f.advance(35_000);
      await f.service.tick();
      await f.service.tick();
    };

    const machine = f.service.createMachine({
      projectId: "project",
      name: "GitHub Auto-Solve",
      template: "github-auto-solve",
      environmentId: "environment",
      defaultExecution: DEFAULT_EXECUTION,
      initialContext: {
        runMode: "single-event",
        markNotificationRead: "never",
        deliveryMode: "draft-pr",
        requireReview: true,
        eventKey: "ci:acme/app:10:main:sha1",
        eventKind: "ci-failure",
        eventReason: "ci_activity",
        githubRepository: "acme/app",
      },
      requestId: "req-gh-as-create",
    });

    const version = f.service.publishVersion({
      machineId: machine.machineId,
      expectedRevision: 0,
      requestId: "req-gh-as-pub",
    });

    const started = await f.service.startInstance({
      machineId: machine.machineId,
      versionId: version.versionId,
      environmentId: "environment",
      home: { kind: "none" },
      requestId: "req-gh-as-start",
    });

    await completeStep("prepare-worktree", "ready", {
      worktreePath: "/tmp/wt",
      branch: "github/auto-app-1",
      baseBranch: "main",
      baseSha: "a".repeat(40),
    });

    await completeStep("investigate", "both", {
      rootCause: "Missing blank line",
      reproCommand: "pnpm lint",
      fixPlan: "Run oxfmt",
      ciSuggestions: "Cache pnpm store across jobs",
    });

    await completeStep("solve-code", "fixed", {
      commitSha: "b".repeat(40),
      summary: "Formatted file",
      verificationReport: "pnpm lint exited 0",
      ciSuggestions: "Also run lint before full test suite",
    });

    await completeStep("review", "approved", { summary: "Minimal clean fix" });

    await completeStep("create-pr", "pr-created", {
      prNumber: 42,
      prUrl: "https://github.com/acme/app/pull/42",
      headSha: "b".repeat(40),
    });

    const invBeforeCleanup = f.adapter.starts.at(-1);
    expect(invBeforeCleanup?.state.id).toBe("cleanup");
    expect(invBeforeCleanup?.context.ciSuggestions).toBe("Cache pnpm store across jobs");
    expect(invBeforeCleanup?.context.solveCiSuggestions).toBe(
      "Also run lint before full test suite",
    );

    f.adapter.settle(invBeforeCleanup!, {
      status: "quiescent",
      confirmedLive: false,
      result: { type: "result", outcome: "cleaned", payload: {} },
      retrySafe: false,
    });
    f.advance(35_000);
    await f.service.tick();
    await f.service.tick();

    const finished = f.service.inspectInstance({ instanceId: started.instanceId });
    expect(finished.lifecycle).toBe("completed");
    expect(finished.stateId).toBe("done");
  });

  it("never auto-merges ci-config-defect even when deliveryMode=pr-auto-merge, and routes suggest-only to record-report", async () => {
    const f = setup();

    const completeStep = async (
      expectedStateId: string,
      outcome: string,
      payload: Record<string, string | number | boolean> = {},
    ) => {
      await f.service.tick();
      const inv = f.adapter.starts.at(-1);
      expect(inv?.state.id).toBe(expectedStateId);
      f.adapter.settle(inv!, {
        status: "quiescent",
        confirmedLive: false,
        result: { type: "result", outcome, payload },
        retrySafe: false,
      });
      f.advance(35_000);
      await f.service.tick();
      await f.service.tick();
    };

    const machine = f.service.createMachine({
      projectId: "project",
      name: "GitHub Auto-Solve CI",
      template: "github-auto-solve",
      environmentId: "environment",
      defaultExecution: DEFAULT_EXECUTION,
      initialContext: {
        runMode: "single-event",
        deliveryMode: "pr-auto-merge",
        ciChangePolicy: "draft-pr-broken-workflow-only",
        requireReview: false,
        markNotificationRead: "never",
        eventKey: "ci:acme/app:11:main:sha2",
        eventKind: "ci-failure",
        eventReason: "ci_activity",
        githubRepository: "acme/app",
      },
      requestId: "req-gh-ci-create",
    });

    const version = f.service.publishVersion({
      machineId: machine.machineId,
      expectedRevision: 0,
      requestId: "req-gh-ci-pub",
    });

    const started = await f.service.startInstance({
      machineId: machine.machineId,
      versionId: version.versionId,
      environmentId: "environment",
      home: { kind: "none" },
      requestId: "req-gh-ci-start",
    });

    await completeStep("prepare-worktree", "ready", {
      worktreePath: "/tmp/wt2",
      branch: "github/auto-app-2",
      baseBranch: "main",
      baseSha: "a".repeat(40),
    });

    await completeStep("investigate", "ci-config-defect", {
      rootCause: "Workflow uses broken action ref",
      reproCommand: "actionlint",
      fixPlan: "Pin valid action version",
      ciSuggestions: "Pin actions by SHA",
    });

    await completeStep("solve-ci", "fixed", {
      commitSha: "c".repeat(40),
      summary: "Fixed action ref",
      verificationReport: "actionlint clean",
      ciSuggestions: "",
    });

    await completeStep("create-pr", "pr-created", {
      prNumber: 43,
      prUrl: "https://github.com/acme/app/pull/43",
      headSha: "c".repeat(40),
    });

    const afterPr = f.adapter.starts.at(-1);
    expect(afterPr?.state.id).toBe("cleanup");
    await completeStep("cleanup", "cleaned");

    const suggestMachine = f.service.createMachine({
      projectId: "project",
      name: "GitHub Auto-Solve Suggest",
      template: "github-auto-solve",
      environmentId: "environment",
      defaultExecution: DEFAULT_EXECUTION,
      initialContext: {
        runMode: "single-event",
        ciChangePolicy: "suggest-only",
        markNotificationRead: "never",
        eventKey: "ci:acme/app:12:main:sha3",
        githubRepository: "acme/app",
      },
      requestId: "req-gh-sug-create",
    });

    const sugVersion = f.service.publishVersion({
      machineId: suggestMachine.machineId,
      expectedRevision: 0,
      requestId: "req-gh-sug-pub",
    });

    await f.service.startInstance({
      machineId: suggestMachine.machineId,
      versionId: sugVersion.versionId,
      environmentId: "environment",
      home: { kind: "none" },
      requestId: "req-gh-sug-start",
    });

    await completeStep("prepare-worktree", "ready", {
      worktreePath: "/tmp/wt3",
      branch: "github/auto-app-3",
      baseBranch: "main",
      baseSha: "a".repeat(40),
    });

    await completeStep("investigate", "ci-config-defect", {
      rootCause: "Missing cache key",
      reproCommand: "actionlint",
      fixPlan: "Add cache step",
      ciSuggestions: "Use setup-node cache",
    });

    await completeStep("record-report", "recorded");
    expect(f.adapter.starts.at(-1)?.state.id).toBe("cleanup");
    expect(started.instanceId).toBeTruthy();
  });
});
