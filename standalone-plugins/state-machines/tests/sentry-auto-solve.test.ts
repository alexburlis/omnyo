import { afterEach, describe, expect, it } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { createOmnyoStateMachineAdapter } from "../src/actions/omnyo-adapter.js";
import { sentryAutoSolveRequest } from "../src/actions/sentry-workflow.js";
import {
  sentryAutoSolveEffects,
  sentryWorkflowOutcomes,
} from "../src/contracts/sentry-workflow.js";
import { selectTransition } from "../src/contracts/events.js";
import { compileDraft } from "../src/definition/draft.js";
import { validateDefinition } from "../src/definition/validate.js";
import type { ActionInvocation } from "../src/runtime/adapter.js";
import { createSentryAutoSolveDraft } from "../templates/index.js";
import { sentryStepDriver, setup, signal } from "./runtime-fixtures.js";

const hosts: FakePluginHost[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

const DEFAULT_EXECUTION = {
  providerId: "codex",
  model: "gpt-6.1-sol",
  reasoningLevel: "max",
} as const;

function makeAutoSolveDraft(overrides?: {
  deliveryMode?: string;
  requireReproduction?: boolean;
  requireReview?: boolean;
  sentryTriage?: string;
  onFailure?: string;
}) {
  return createSentryAutoSolveDraft({
    machineId: "mch_sentry_test",
    environmentId: "environment",
    defaultExecution: DEFAULT_EXECUTION,
    initialContext: overrides,
  });
}

function autoSolveInvocation(
  operation: "check-issues" | "create-pr" | "merge-pr" | "triage-sentry" | "cleanup",
): ActionInvocation {
  const draft = makeAutoSolveDraft();
  const state = draft.states.find((item) => item.kind === "command" && item.id === operation);

  if (!state || state.kind !== "command" || !state.action.environmentId)
    throw new Error(`Missing command fixture for ${operation}`);

  return {
    instanceId: "ins_auto",
    entryId: "ent_auto",
    invocationId: "inv_auto",
    attemptId: "try_auto",
    generation: 1,
    specHash: "b".repeat(64),
    projectId: "proj_test",
    environmentId: "environment",
    state: {
      ...state,
      action: { ...state.action, environmentId: "environment" },
    },
    context: { ...draft.initialContext, runId: "run_test", shortId: "WEB-42" },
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

          if (request.method === "autoSolve.authorize")
            return allowed
              ? {
                  allowed: true,
                  reference: "sentry-auto-solve:ins_auto",
                  scope: "create-pr:acme/app",
                }
              : { allowed: false };

          if (request.method === "autoSolve.log")
            return { text: "Auto-solve step completed", nextCursor: 27, truncated: false };

          if (request.method === "autoSolve.cancel")
            return {
              status: "quiescent",
              confirmedLive: false,
              result: { type: "cancelled", payload: {} },
            };

          return {
            status: "quiescent",
            confirmedLive: false,
            result: { type: "result", outcome: "pr-created", payload: { prNumber: 7 } },
          };
        },
      },
    },
    experimental_callHostRpc: () => {
      throw new Error("A Sentry auto-solve command must not execute on the host directly");
    },
  });

  hosts.push(host);

  return { adapter: createOmnyoStateMachineAdapter(host.api), requests };
}

describe("Sentry Auto-Solve template", () => {
  it.each([undefined, 120_000])(
    "uses its configured timer as the discovery authority (%s), with immediate event wakeups",
    async (checkEveryMs) => {
      const f = setup();

      try {
        const input: Parameters<typeof f.service.createMachine>[0] = {
          projectId: "project",
          name: "Cadence fixture",
          template: "sentry-auto-solve",
          environmentId: "environment",
          defaultExecution: DEFAULT_EXECUTION,
          requestId: "create-cadence",
        };

        if (checkEveryMs !== undefined) input.checkEveryMs = checkEveryMs;
        const machine = f.service.createMachine(input);

        const version = f.service.publishVersion({
          machineId: machine.machineId,
          expectedRevision: 0,
          requestId: "publish-cadence",
        });

        const instance = await f.service.startInstance({
          machineId: machine.machineId,
          versionId: version.versionId,
          environmentId: "environment",
          home: { kind: "none" },
          requestId: "start-cadence",
        });

        const tick = async () => {
          await f.service.tick();
          await f.service.tick();
        };

        const finishEmptyCheck = async () => {
          const invocation = f.adapter.starts.at(-1);

          if (!invocation) throw new Error("Expected a deterministic discovery command");
          expect(invocation.state.id).toBe("check-issues");
          expect(invocation.state.kind).toBe("command");
          f.adapter.settle(invocation, {
            status: "quiescent",
            confirmedLive: false,
            result: { type: "result", outcome: "no-issues", payload: {} },
          });
          f.advance(35_000);
          await tick();
          expect(f.service.inspectInstance({ instanceId: instance.instanceId }).stateId).toBe(
            "watch",
          );
        };

        await tick();
        await finishEmptyCheck();
        const starts = f.adapter.starts.length;
        f.advance((checkEveryMs ?? 900_000) - 1);
        await tick();
        expect(f.adapter.starts).toHaveLength(starts);
        f.advance(1);
        await tick();
        expect(f.adapter.starts).toHaveLength(starts + 1);
        await finishEmptyCheck();

        for (const eventType of ["sentry.check-now", "sentry.issue-received"]) {
          const before = f.adapter.starts.length;
          signal(f.service, instance.instanceId, eventType, eventType);
          await tick();
          expect(f.adapter.starts).toHaveLength(before + 1);
          await finishEmptyCheck();
        }

        expect(f.adapter.starts.every((invocation) => invocation.state.kind === "command")).toBe(
          true,
        );
      } finally {
        f.database.close();
      }
    },
  );

  it("compiles and validates with zero errors and zero warnings", () => {
    const draft = makeAutoSolveDraft();
    const compiled = compileDraft(draft);

    expect(compiled.valid).toBe(true);
    expect(compiled.problems).toEqual([]);
    expect(compiled.definition).not.toBeNull();

    if (!compiled.definition) throw new Error("Expected compiled definition");
    const validated = validateDefinition(compiled.definition);

    expect(validated.valid).toBe(true);
    expect(validated.problems).toEqual([]);
  });

  it.each(["failed", "timed-out"])("withholds retry solve when issue discovery %s", (type) => {
    const { definition } = compileDraft(makeAutoSolveDraft({ onFailure: "pause-for-review" }));

    if (!definition) throw new Error("Expected compiled definition");

    const next = (from: string, event: string) =>
      selectTransition(definition, from, { type: event, payload: {} }, definition.initialContext)
        ?.to;

    expect(next("check-issues", type)).toBe("needs-check");
    const gate = definition.states.find((state) => state.id === "needs-check");

    if (gate?.kind !== "manual") throw new Error("Missing check review");
    expect(gate.decisions.map((decision) => decision.id)).toEqual(["retry-check", "wait-next"]);
    expect(next(gate.id, "decision.retry-solve")).toBeUndefined();
    expect(next(gate.id, "decision.retry-check")).toBe("check-issues");
    expect(next(gate.id, "decision.wait-next")).toBe("watch");
  });

  it("avoids uninterpolated mustache placeholders in prompts", () => {
    const draft = makeAutoSolveDraft();

    for (const state of draft.states) {
      if (state.kind === "agent") expect(state.action.prompt).not.toMatch(/\{\{/);

      if (state.kind === "manual") expect(state.prompt).not.toMatch(/\{\{/);
    }
  });

  it("recognizes all 5 omnyo sentry auto-solve operations and rejects mismatched effects or dynamic argv", () => {
    for (const op of [
      "check-issues",
      "create-pr",
      "merge-pr",
      "triage-sentry",
      "cleanup",
    ] as const) {
      const inv = autoSolveInvocation(op);

      const argv =
        inv.state.kind === "command"
          ? inv.state.action.argv.map((part) => ("literal" in part ? part.literal : ""))
          : [];

      const request = sentryAutoSolveRequest(inv, argv);
      expect(request?.operation).toBe(op);
      expect(sentryWorkflowOutcomes(inv.state)).toBeTruthy();

      const badEffect = { ...inv, state: { ...inv.state, effect: "local-read" as const } };
      expect(() => sentryAutoSolveRequest(badEffect, argv)).toThrow("SCOPE_MISMATCH");

      if (inv.state.kind !== "command") throw new Error("Expected command");

      const dynamicArgv = {
        ...inv,
        state: {
          ...inv.state,
          action: {
            ...inv.state.action,
            argv: [
              { literal: "omnyo" },
              { literal: "sentry" },
              { literal: "auto-solve" },
              { contextPath: "deliveryMode" },
            ],
          },
        },
      };

      expect(() => sentryAutoSolveRequest(dynamicArgv, argv)).toThrow("SCOPE_MISMATCH");
      expect(sentryWorkflowOutcomes(dynamicArgv.state)).toBeNull();
    }

    expect(sentryAutoSolveEffects["create-pr"]).toBe("external-write");
    expect(sentryAutoSolveEffects["merge-pr"]).toBe("external-write");
    expect(sentryAutoSolveEffects["triage-sentry"]).toBe("external-write");
  });

  it("delegates auto-solve authorize, start, inspect, cancel and log to Sentry plugin RPCs", async () => {
    const { adapter, requests } = setupDelegation(true);
    const inv = autoSolveInvocation("create-pr");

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
      text: "Auto-solve step completed",
      nextCursor: 27,
      truncated: false,
    });
    await adapter.retire?.(inv);

    expect(requests.map((item) => [item.pluginId, item.method])).toEqual([
      ["sentry", "autoSolve.authorize"],
      ["sentry", "autoSolve.authorize"],
      ["sentry", "autoSolve.start"],
      ["sentry", "autoSolve.inspect"],
      ["sentry", "autoSolve.cancel"],
      ["sentry", "autoSolve.log"],
    ]);

    const { adapter: deniedAdapter, requests: deniedRequests } = setupDelegation(false);
    expect(await deniedAdapter.authorize?.(inv)).toEqual({ allowed: false });
    await expect(deniedAdapter.start(inv)).rejects.toThrow("AUTHORITY_REQUIRED");
    expect(deniedRequests.map((item) => item.method)).toEqual([
      "autoSolve.authorize",
      "autoSolve.authorize",
    ]);
  });

  it("executes a full webhook -> reproduce -> solve -> review retry -> auto-merge -> triage -> cleanup cycle", async () => {
    const f = setup();

    const completeStep = sentryStepDriver(f);

    try {
      const machine = f.service.createMachine({
        projectId: "project",
        name: "Auto-Solve Full",
        template: "sentry-auto-solve",
        environmentId: "environment",
        defaultExecution: DEFAULT_EXECUTION,
        initialContext: {
          deliveryMode: "pr-auto-merge",
          mergeMethod: "squash",
          requireReproduction: true,
          requireReview: true,
          sentryTriage: "resolve-next-release",
          onFailure: "skip-and-continue",
        },
        requestId: "create-auto-solve",
      });

      const version = f.service.publishVersion({
        machineId: machine.machineId,
        expectedRevision: 0,
        requestId: "publish-auto-solve",
      });

      const instance = await f.service.startInstance({
        machineId: machine.machineId,
        versionId: version.versionId,
        environmentId: "environment",
        home: { kind: "none" },
        requestId: "start-auto-solve",
      });

      await completeStep("check-issues", "no-issues");
      expect(f.service.inspectInstance({ instanceId: instance.instanceId }).stateId).toBe("watch");

      signal(f.service, instance.instanceId, "wh-1", "sentry.issue-received");
      await f.service.tick();

      await completeStep("check-issues", "issue-found", {
        runId: "run_1",
        activeRouteId: "route_1",
        issueKey: "acme:123",
        issueId: "123",
        shortId: "ACME-123",
        issueTitle: "TypeError: cannot read id",
        issueUrl: "https://acme.sentry.io/issues/123/",
        issueSummary: "Stacktrace details",
        worktreePath: "/tmp/wt-1",
        branch: "sentry/auto-acme-123",
        baseBranch: "main",
        baseSha: "a".repeat(40),
        githubRepository: "acme/app",
      });

      await completeStep("reproduce", "reproduced", {
        reproEnvironment: "Node/Vitest unit runtime",
        reproCommand: "pnpm test bug",
        rootCause: "Missing null check",
      });

      await completeStep("solve", "fixed", {
        commitSha: "b".repeat(40),
        summary: "Added null guard",
        verificationReport: "Before: TypeError thrown; After: pnpm test passes",
      });

      await completeStep("review", "changes-required", {
        feedback: "Cover edge case in unit test",
      });

      await completeStep("solve", "fixed", {
        commitSha: "c".repeat(40),
        summary: "Added guard and edge test",
        verificationReport: "Before: TypeError thrown; After: unit + edge case pass",
      });

      await completeStep("review", "approved", {
        summary: "Clean minimal fix with regression test",
      });

      await completeStep("create-pr", "pr-created", {
        prNumber: 99,
        prUrl: "https://github.com/acme/app/pull/99",
        headSha: "c".repeat(40),
      });

      await completeStep("merge-pr", "pending");
      expect(f.service.inspectInstance({ instanceId: instance.instanceId }).stateId).toBe(
        "wait-checks",
      );

      const beforeRetry = f.adapter.starts.length;
      f.advance(121_000);
      await f.service.tick();
      await f.service.tick();
      expect(f.adapter.starts.length).toBeGreaterThan(beforeRetry);

      await completeStep("merge-pr", "merged", { mergeCommit: "d".repeat(40) });
      await completeStep("triage-sentry", "triaged");
      await completeStep("cleanup", "cleaned");

      const finalState = f.service.inspectInstance({ instanceId: instance.instanceId });

      const ctxVal = (path: string) =>
        finalState.context.find((entry) => entry.path === path)?.value;

      expect(finalState.stateId).toBe("watch");
      expect(ctxVal("issueKey")).toBe("");
      expect(ctxVal("prNumber")).toBe(0);
      expect(ctxVal("reviewAttempted")).toBe(false);
    } finally {
      f.database.close();
    }
  });

  it("respects local deliveryMode, skipped reproduction/review, and pause-for-review on failure", async () => {
    const f = setup();

    const completeStep = sentryStepDriver(f);

    try {
      const localMachine = f.service.createMachine({
        projectId: "project",
        name: "Local Only",
        template: "sentry-auto-solve",
        environmentId: "environment",
        defaultExecution: DEFAULT_EXECUTION,
        initialContext: {
          deliveryMode: "local",
          requireReproduction: false,
          requireReview: false,
          sentryTriage: "none",
        },
        requestId: "create-local",
      });

      const localVer = f.service.publishVersion({
        machineId: localMachine.machineId,
        expectedRevision: 0,
        requestId: "pub-local",
      });

      const localInst = await f.service.startInstance({
        machineId: localMachine.machineId,
        versionId: localVer.versionId,
        environmentId: "environment",
        home: { kind: "none" },
        requestId: "start-local",
      });

      await completeStep("check-issues", "issue-found", {
        runId: "run_local",
        activeRouteId: "route_1",
        issueKey: "acme:5",
        issueId: "5",
        shortId: "ACME-5",
        issueTitle: "Bug",
        issueUrl: "https://acme.sentry.io/issues/5/",
        issueSummary: "Details",
        worktreePath: "/tmp/wt-local",
        branch: "sentry/auto-acme-5",
        baseBranch: "main",
        baseSha: "a".repeat(40),
        githubRepository: "",
      });

      await completeStep("solve", "fixed", {
        commitSha: "e".repeat(40),
        summary: "Local commit",
        verificationReport: "Verified locally without PR delivery",
      });

      await completeStep("cleanup", "cleaned");
      expect(f.service.inspectInstance({ instanceId: localInst.instanceId }).stateId).toBe("watch");

      const pauseMachine = f.service.createMachine({
        projectId: "project",
        name: "Pause On Failure",
        template: "sentry-auto-solve",
        environmentId: "environment",
        defaultExecution: DEFAULT_EXECUTION,
        initialContext: {
          onFailure: "pause-for-review",
          requireReproduction: true,
        },
        requestId: "create-pause",
      });

      const pauseVer = f.service.publishVersion({
        machineId: pauseMachine.machineId,
        expectedRevision: 0,
        requestId: "pub-pause",
      });

      const pauseInst = await f.service.startInstance({
        machineId: pauseMachine.machineId,
        versionId: pauseVer.versionId,
        environmentId: "environment",
        home: { kind: "none" },
        requestId: "start-pause",
      });

      await completeStep("check-issues", "issue-found", {
        runId: "run_pause",
        activeRouteId: "route_1",
        issueKey: "acme:6",
        issueId: "6",
        shortId: "ACME-6",
        issueTitle: "Flaky",
        issueUrl: "https://acme.sentry.io/issues/6/",
        issueSummary: "Details",
        worktreePath: "/tmp/wt-pause",
        branch: "sentry/auto-acme-6",
        baseBranch: "main",
        baseSha: "a".repeat(40),
        githubRepository: "acme/app",
      });

      await completeStep("reproduce", "not-reproducible", {
        reason: "Needs live Redis fixture",
      });

      expect(f.service.inspectInstance({ instanceId: pauseInst.instanceId }).stateId).toBe(
        "needs-person",
      );
      expect(f.service.listAttention({ instanceId: pauseInst.instanceId })).toMatchObject([
        {
          cause: { stateId: "reproduce", reason: "Needs live Redis fixture" },
          decisions: expect.arrayContaining([
            expect.objectContaining({ name: "retry-solve", targetStateId: "solve" }),
          ]),
        },
      ]);
    } finally {
      f.database.close();
    }
  });
});
