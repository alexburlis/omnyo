import type { createPrWatches } from "./bot-watch.js";
import { LaunchCoordinator } from "./launch-coordinator.js";
import { fingerprint } from "./launch-claims.js";
import { randomUUID } from "node:crypto";
import type { ExperimentalHostClient, PluginApi } from "@omnyo/plugin-sdk";
import type Database from "better-sqlite3";
import { z } from "zod";
import type { GitHubAppAccess } from "./github-app.js";
import { hasRunMarker, runMarker, streamMarker } from "./git-auto-solve.js";
import type { discoveryContract } from "./host-contract.js";

const idSchema = z.string().min(1).max(256);

const stringField = z.string().catch("");

const intField = z.number().int().catch(0);

export const githubAutoSolveOperationSchema = z.enum([
  "check-events",
  "dispatch-project",
  "prepare-worktree",
  "create-pr",
  "merge-pr",
  "record-report",
  "triage-github",
  "cleanup",
]);

export const githubAutoSolveInvocationSchema = z
  .object({
    instanceId: idSchema,
    entryId: idSchema,
    invocationId: idSchema,
    attemptId: idSchema,
    generation: z.number().int().nonnegative(),
    specHash: idSchema,
    projectId: idSchema,
    environmentId: idSchema,
    stateId: idSchema,
    operation: githubAutoSolveOperationSchema,
    context: z.record(z.string(), z.json()),
    deadlineAt: z.number().nonnegative(),
  })
  .strict();

export type GithubAutoSolveInvocation = z.infer<typeof githubAutoSolveInvocationSchema>;

export const githubWorkflowAuthorizationSchema = z.strictObject({
  allowed: z.boolean(),
  reference: z.string().min(1).optional(),
  scope: z.string().min(1).optional(),
});

const invocationResultSchema = z.object({
  type: z.enum(["succeeded", "failed", "timed-out", "cancelled", "no-result", "result"]),
  outcome: z.string().min(1).optional(),
  payload: z.record(z.string(), z.json()).optional(),
});

export const githubWorkflowObservationSchema = z.strictObject({
  status: z.enum(["running", "quiescent", "not-found", "uncertain"]),
  confirmedLive: z.boolean(),
  threadId: z.string().optional(),
  result: invocationResultSchema.optional(),
  retrySafe: z.boolean().optional(),
  retainedBytes: z.number().nonnegative().optional(),
  waitingForPerson: z.strictObject({ threadId: z.string(), interactionId: z.string() }).optional(),
  reason: z.string().optional(),
});

export type GithubObservation = z.infer<typeof githubWorkflowObservationSchema>;

export const githubWorkflowLogSchema = z.strictObject({
  text: z.string(),
  nextCursor: z.number().int().nonnegative(),
  truncated: z.boolean(),
});

export type GithubRepoLocation = {
  repo: string;
  projectId: string | null;
  hostId: string | null;
  path: string | null;
  hostStatus?: string;
};

type JsonMap = Record<string, z.infer<ReturnType<typeof z.json>>>;

const repoScopeSchema = z.enum(["all-tracked", "project", "custom"]);

const branchScopeSchema = z.enum(["default-branch", "default-and-prs", "all"]);

const reactionModeSchema = z.enum(["auto-fix-pr", "investigate-only"]);

const deliveryModeSchema = z.enum(["local", "draft-pr", "pr", "pr-auto-merge"]);

const mergeMethodSchema = z.enum(["squash", "merge", "rebase"]);

const ciChangePolicySchema = z.enum([
  "suggest-only",
  "draft-pr-broken-workflow-only",
  "allow-ci-pr",
]);

const markReadSchema = z.enum(["never", "on-pr", "on-handled"]);

const onFailureSchema = z.enum(["skip-and-continue", "pause-for-review"]);

const teardownSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending"), checkedAt: z.string(), reason: z.string().nullable() }),
  z.object({ status: z.literal("removed"), preservedSha: z.string() }),
]);

const attemptPayloadSchema = z
  .object({
    eventKey: z.string().default(""),
    eventKind: z.string().default(""),
    eventTitle: z.string().default(""),
    eventUrl: z.string().default(""),
    worktreePath: z.string().default(""),
    branch: z.string().default(""),
    baseBranch: z.string().default(""),
    baseSha: z.string().default(""),
    cleanupOwner: z.object({ hostId: idSchema, sourcePath: z.string().min(1) }).optional(),
    teardown: teardownSchema.optional(),
    classification: z.string().default(""),
    ciSuggestions: z.string().default(""),
    lastOutcome: z.string().default(""),
    prNumber: z.number().int().nonnegative().default(0),
    prState: z.string().default(""),
    prUrl: z.string().default(""),
    dispatchedInstanceId: z.string().default(""),
    dispatchedHomeThreadId: z.string().default(""),
  })
  .passthrough();

const cleanupRowSchema = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.enum(["active", "completed", "skipped", "failed", "cancelled"]),
  payload: z.string(),
});

type CleanupRow = z.infer<typeof cleanupRowSchema>;

const notificationSchema = z.object({
  id: z.string(),
  reason: z.string(),
  unread: z.boolean(),
  updated_at: z.string(),
  repository: z.object({
    full_name: z.string(),
    default_branch: z.string().optional(),
  }),
  subject: z.object({
    title: z.string(),
    type: z.string(),
    url: z.string().nullable(),
    latest_comment_url: z.string().nullable(),
  }),
});

const repoMetaSchema = z.object({
  full_name: z.string().optional(),
  default_branch: z.string().default("main"),
});

const workflowRunSchema = z.object({
  id: z.number(),
  workflow_id: z.number(),
  name: z.string().default("CI"),
  head_branch: z.string().nullable().default("main"),
  head_sha: z.string(),
  event: z.string().default("push"),
  status: z.string(),
  conclusion: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string().optional(),
  html_url: z.string(),
});

const workflowRunsResponseSchema = z.object({
  workflow_runs: z.array(workflowRunSchema).default([]),
});

const workflowJobStepSchema = z.object({
  name: z.string(),
  conclusion: z.string().nullable(),
});

const workflowJobsResponseSchema = z.object({
  jobs: z
    .array(
      z.object({
        name: z.string(),
        conclusion: z.string().nullable(),
        html_url: z.string().optional(),
        steps: z.array(workflowJobStepSchema).default([]),
      }),
    )
    .default([]),
});

const issueOrPullDetailSchema = z.object({
  title: z.string().optional(),
  state: z.string().optional(),
  html_url: z.string().optional(),
  body: z.string().nullable().optional(),
  user: z.object({ login: z.string() }).nullable().optional(),
});

const commentDetailSchema = z.object({
  body: z.string().nullable().optional(),
  html_url: z.string().optional(),
  user: z.object({ login: z.string() }).nullable().optional(),
});

const openPullSchema = z.object({
  number: z.number().int(),
  html_url: z.string(),
  body: z.string().nullable().optional(),
  head: z.object({ ref: z.string() }),
});

const smMachineSummary = z.object({
  machineId: idSchema,
  projectId: idSchema,
  name: z.string(),
  latestVersionId: idSchema.nullable(),
  instances: z.array(
    z.object({
      instanceId: idSchema,
      lifecycle: z.enum(["running", "paused", "stopping", "stopped", "completed", "failed"]),
      stateId: idSchema,
      stateTitle: z.string(),
      updatedAt: z.number().nonnegative(),
    }),
  ),
});

const smInstanceSummary = z.object({
  instanceId: idSchema,
  lifecycle: z.enum(["running", "paused", "stopping", "stopped", "completed", "failed"]),
  stateId: idSchema,
  updatedAt: z.number().nonnegative(),
});

const smInstanceLifecycleSchema = z.object({
  instanceId: idSchema,
  lifecycle: z.enum(["running", "paused", "stopping", "stopped", "completed", "failed"]),
});

const pullStateSchema = z.object({
  state: z.string(),
});

const smInstanceDetail = z.object({
  instanceId: idSchema,
  entryId: idSchema,
  stateId: idSchema,
  homeThreadId: z.string().nullable().optional(),
  context: z
    .array(
      z.object({
        path: z.string(),
        display: z.string(),
        isHash: z.boolean().optional(),
        value: z.json().optional(),
      }),
    )
    .default([]),
});

function ciStreamKey(eventKey: string): string | null {
  if (!eventKey.startsWith("ci:")) return null;

  const parts = eventKey.split(":");

  return parts.length >= 4 ? parts.slice(0, 4).join(":") : null;
}

function readInspectContextString(detail: z.infer<typeof smInstanceDetail>, path: string): string {
  const entry = detail.context.find((item) => item.path === path);

  if (!entry) return "";

  const direct = z.string().safeParse(entry.value);

  if (direct.success) return direct.data;

  try {
    const parsed = z.string().safeParse(JSON.parse(entry.display));

    return parsed.success ? parsed.data : "";
  } catch {
    return "";
  }
}

const smEventEntry = z.object({
  eventType: idSchema,
  subscriptionId: idSchema.nullable(),
  epoch: z.number().int().positive().nullable(),
});

const smDraftDocument = z.object({
  contextSchema: z.object({ properties: z.record(z.string(), z.json()) }).optional(),
  initialContext: z.record(z.string(), z.json()).default({}),
  states: z
    .array(
      z
        .object({
          kind: z.string(),
          action: z
            .object({
              argv: z.array(z.json()).optional(),
              environmentId: z.string().nullable().optional(),
              execution: z
                .object({
                  providerId: z.string(),
                  model: z.string(),
                  reasoningLevel: z.string(),
                  serviceTier: z.string().optional(),
                })
                .nullable()
                .optional(),
            })
            .optional(),
        })
        .passthrough(),
    )
    .default([]),
});

const smDraftView = z.object({
  machineId: idSchema,
  draftRevision: z.number().int().nonnegative(),
  document: smDraftDocument,
});

const smVersionView = z.object({
  versionId: idSchema,
  number: z.number().int().positive(),
  definition: smDraftDocument,
});

const noticeReceipt = z
  .object({
    id: z.string().optional(),
    status: z.string(),
    acceptedTargetCount: z.number().int().nonnegative(),
  })
  .passthrough();

export function parseTriggers(raw: string): string[] {
  const tokens = raw
    .split(/[\s,]+/u)
    .map((part) => part.trim().toLowerCase())
    .filter((part) => /^[a-z0-9_]+$/u.test(part));

  return tokens.length > 0 ? [...new Set(tokens)] : ["ci_activity"];
}

function readConfig(raw: JsonMap) {
  return {
    runMode: z.enum(["watch", "single-event"]).catch("watch").parse(raw.runMode),
    triggers: stringField.catch("ci_activity").parse(raw.triggers) || "ci_activity",
    repoScope: repoScopeSchema.catch("all-tracked").parse(raw.repoScope),
    repoFilter: stringField.parse(raw.repoFilter),
    branchScope: branchScopeSchema.catch("default-branch").parse(raw.branchScope),
    ignoreDependabot: z.boolean().catch(true).parse(raw.ignoreDependabot),
    maxAgeDays: z.number().int().min(1).max(90).catch(7).parse(raw.maxAgeDays),
    reactionMode: reactionModeSchema.catch("auto-fix-pr").parse(raw.reactionMode),
    deliveryMode: deliveryModeSchema.catch("draft-pr").parse(raw.deliveryMode),
    targetBranch: stringField.parse(raw.targetBranch),
    mergeMethod: mergeMethodSchema.catch("squash").parse(raw.mergeMethod),
    ciChangePolicy: ciChangePolicySchema
      .catch("draft-pr-broken-workflow-only")
      .parse(raw.ciChangePolicy),
    requireReview: z.boolean().catch(true).parse(raw.requireReview),
    markNotificationRead: markReadSchema.catch("on-pr").parse(raw.markNotificationRead),
    onFailure: onFailureSchema.catch("skip-and-continue").parse(raw.onFailure),
    dailyLimit: z.number().int().min(1).max(100).catch(5).parse(raw.dailyLimit),
    cooldownHours: z.number().int().min(1).max(168).catch(24).parse(raw.cooldownHours),
    customInstructions: stringField.parse(raw.customInstructions),
    workerProviderId: stringField.parse(raw.workerProviderId),
    workerModel: stringField.parse(raw.workerModel),
    workerReasoningLevel: stringField.parse(raw.workerReasoningLevel),
  };
}

function stepResult(
  outcome: string,
  payload: Record<string, string | number | boolean> = {},
): GithubObservation {
  return {
    status: "quiescent",
    confirmedLive: false,
    result: { type: "result", outcome, payload },
    retrySafe: false,
  };
}

function stepFailed(reason: string): GithubObservation {
  return {
    status: "quiescent",
    confirmedLive: false,
    result: { type: "failed", payload: { reason } },
    retrySafe: false,
  };
}

function isFailingConclusion(conclusion: string | null): boolean {
  if (!conclusion) return false;

  return ["failure", "startup_failure", "timed_out", "action_required"].includes(
    conclusion.toLowerCase(),
  );
}

function combineCiSuggestions(first: string, second: string): string {
  const items = [first.trim(), second.trim()].filter(Boolean);

  if (items.length === 0) return "";

  return [...new Set(items)].join("\n\n");
}

function isDependabotRun(run: z.infer<typeof workflowRunSchema>): boolean {
  return run.event === "dynamic" || run.name.toLowerCase() === "dependabot updates";
}

function parseCheckSuiteTitle(
  title: string,
): { workflowName: string; branch: string; isFailure: boolean } | null {
  const match =
    /^(.+?)\s+workflow run\s+(failed|timed out|cancelled|action required|succeeded|skipped)\s+for\s+(.+?)\s+branch$/iu.exec(
      title.trim(),
    );

  if (!match) return null;

  const outcome = match[2]!.toLowerCase();

  return {
    workflowName: match[1]!.trim(),
    branch: match[3]!.trim(),
    isFailure: outcome !== "succeeded" && outcome !== "skipped" && outcome !== "cancelled",
  };
}

function safeApiEndpoint(url: string | null): string | null {
  if (!url) return null;
  const prefix = "https://api.github.com/";

  if (!url.startsWith(prefix)) return null;
  const endpoint = url.slice(prefix.length);

  if (
    !/^repos\/[\w.-]+\/[\w.-]+\/(?:(?:issues|pulls)\/\d+|issues\/comments\/\d+)(?:\?[^\s]*)?$/u.test(
      endpoint,
    )
  ) {
    return null;
  }

  return endpoint;
}

function hasAutoSolveWorkerCommand(document: z.infer<typeof smDraftDocument>): boolean {
  return document.states.some((state) => {
    if (state.kind !== "command" || !state.action?.argv) return false;

    const literals = state.action.argv.flatMap((part) => {
      const parsed = z.object({ literal: z.string() }).safeParse(part);

      return parsed.success ? [parsed.data.literal] : [];
    });

    return (
      literals[0] === "omnyo" &&
      literals[1] === "workspace-github" &&
      literals[2] === "auto-solve" &&
      literals[3] === "prepare-worktree"
    );
  });
}

type CandidateEvent = {
  eventKey: string;
  eventKind: "ci-failure" | "notification";
  eventReason: string;
  notificationId: string;
  repo: string;
  targetProjectId: string;
  targetHostId: string;
  targetRepoPath: string;
  workflowName: string;
  workflowRunId: string;
  headBranch: string;
  headSha: string;
  baseBranch: string;
  eventTitle: string;
  eventUrl: string;
  eventSummary: string;
  updatedAt: string;
  isDefaultBranch: boolean;
};

type RpcInput = Parameters<PluginApi["sdk"]["plugins"]["callRpc"]>[0]["input"];

export interface GithubAutoSolveDeps {
  verifyAttempts: ReturnType<typeof createPrWatches>["verifyAttempts"];
  api: PluginApi;
  githubApp?: GitHubAppAccess;
  connectionMode?(): Promise<"app" | "personal">;
  db: Database.Database;
  gh(args: string[], timeoutMs?: number): Promise<string>;
  discoveryHost: ExperimentalHostClient<typeof discoveryContract>;
  getPrimaryHostId(): Promise<string>;
  getRepoLocations(): Promise<GithubRepoLocation[]>;
  isExcludedRepo(repo: string): boolean;
}

export class GithubAutoSolve {
  private static readonly DEFAULT_BRANCH_TTL_MS = 2 * 60 * 60_000;
  private static readonly DEFAULT_BRANCH_CACHE_MAX = 256;
  private static readonly CLOSED_PR_CACHE_MAX = 512;
  private static readonly REPO_CHECK_CONCURRENCY = 4;

  readonly launches: LaunchCoordinator;
  private readonly teardownInFlight = new Map<string, Promise<string | null>>();
  private readonly defaultBranchCache = new Map<string, { branch: string; expiresAt: number }>();
  private readonly closedPullCache = new Set<string>();
  constructor(private readonly deps: GithubAutoSolveDeps) {
    this.launches = new LaunchCoordinator(
      deps.db,
      deps.api,
      deps.verifyAttempts,
      async (context, path) =>
        JSON.parse(await this.gh({ context, instanceId: "github-launch" }, ["api", path], 15000)),
      (method, input, schema) => this.callSm(method, input, schema),
    );
  }

  private async connection(
    invocation: Pick<GithubAutoSolveInvocation, "context">,
  ): Promise<"app" | "personal"> {
    if (!this.deps.githubApp) throw new Error("The trusted GitHub App provider is unavailable");
    const status = await this.deps.githubApp.status();
    const connection = invocation.context.githubConnection ?? (await this.deps.connectionMode?.());

    if (connection === "personal") {
      if (!status.personalFallbackAllowed)
        throw new Error("Personal GitHub access is not authorized");

      return "personal";
    }

    if (connection !== undefined && connection !== "app")
      throw new Error("Unknown GitHub connection");

    if (!status.connected)
      throw new Error("Connect a GitHub App or explicitly choose an allowed personal connection");

    return "app";
  }

  private async gh(
    invocation: Pick<GithubAutoSolveInvocation, "context" | "instanceId">,
    args: string[],
    timeoutMs?: number,
  ): Promise<string> {
    if ((await this.connection(invocation)) === "app" && this.deps.githubApp) {
      return this.deps.githubApp.read(
        args,
        stringField.parse(invocation.context.runId) || invocation.instanceId,
      );
    }

    return this.deps.gh(args, timeoutMs);
  }

  private async callSm<Result>(
    method: string,
    input: RpcInput,
    schema: z.ZodType<Result>,
  ): Promise<Result> {
    const envSchema = z.discriminatedUnion("ok", [
      z.object({ ok: z.literal(true), value: schema }),
      z.object({ ok: z.literal(false), error: z.object({ code: idSchema, message: z.string() }) }),
    ]);

    const res = envSchema.parse(
      await this.deps.api.sdk.plugins.callRpc({
        pluginId: "state-machines",
        method,
        input,
        outputSchema: envSchema,
      }),
    );

    if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);

    return res.value;
  }

  private async resolveHostId(preferredHostId?: string): Promise<string> {
    if (preferredHostId) return preferredHostId;

    return this.deps.getPrimaryHostId();
  }

  private async resolveRepoLocation(
    repo: string,
  ): Promise<{ projectId: string; hostId: string; path: string } | null> {
    const locations = await this.deps.getRepoLocations();
    const match = locations.find((item) => item.repo.toLowerCase() === repo.toLowerCase());

    if (!match || !match.projectId || !match.hostId || !match.path) return null;

    return { projectId: match.projectId, hostId: match.hostId, path: match.path };
  }

  async authorize(invocation: GithubAutoSolveInvocation) {
    const config = readConfig(invocation.context);
    await this.connection(invocation);

    if (
      invocation.operation === "check-events" ||
      invocation.operation === "dispatch-project" ||
      invocation.operation === "prepare-worktree" ||
      invocation.operation === "record-report" ||
      invocation.operation === "cleanup"
    ) {
      return { allowed: true };
    }

    const repo = stringField.parse(invocation.context.githubRepository);

    if (invocation.operation === "create-pr") {
      if (config.deliveryMode === "local" || !repo) return { allowed: false };

      const classification = stringField.parse(invocation.context.classification);

      if (classification === "ci-config-defect" && config.ciChangePolicy === "suggest-only") {
        return { allowed: false };
      }

      return {
        allowed: true,
        reference: `github-auto-solve:${invocation.instanceId}`,
        scope: `create-pr:${repo}`,
      };
    }

    if (invocation.operation === "merge-pr") {
      const prNumber = intField.parse(invocation.context.prNumber);
      const classification = stringField.parse(invocation.context.classification);

      if (
        config.deliveryMode !== "pr-auto-merge" ||
        classification === "ci-config-defect" ||
        prNumber <= 0 ||
        !repo
      ) {
        return { allowed: false };
      }

      return {
        allowed: true,
        reference: `github-auto-solve:${invocation.instanceId}`,
        scope: `merge-pr:${repo}#${prNumber}`,
      };
    }

    if (invocation.operation === "triage-github") {
      if (
        (await this.connection(invocation)) !== "personal" ||
        config.markNotificationRead === "never"
      )
        return { allowed: false };

      return {
        allowed: true,
        reference: `github-auto-solve:${invocation.instanceId}`,
        scope: `triage-github:${repo || "notifications"}`,
      };
    }

    return { allowed: false };
  }

  private saveStep(
    invocation: GithubAutoSolveInvocation,
    observation: GithubObservation,
    log: string,
  ): GithubObservation {
    const saved = this.deps.db
      .prepare(
        "INSERT INTO github_auto_steps (attempt_id, instance_id, operation, status, payload, log, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(attempt_id) DO UPDATE SET status=excluded.status, payload=excluded.payload, log=excluded.log, updated_at=excluded.updated_at WHERE github_auto_steps.instance_id=excluded.instance_id AND github_auto_steps.operation=excluded.operation",
      )
      .run(
        invocation.attemptId,
        invocation.instanceId,
        invocation.operation,
        observation.status,
        JSON.stringify(observation),
        log,
        new Date().toISOString(),
      );

    if (!saved.changes) throw new Error("Auto Solve attempt belongs to another step.");

    return observation;
  }

  private savedStep(invocation: GithubAutoSolveInvocation) {
    const row = this.deps.db
      .prepare(
        "SELECT instance_id, operation, payload, log FROM github_auto_steps WHERE attempt_id=?",
      )
      .get(invocation.attemptId);

    if (!row) return null;

    const parsed = z
      .object({
        instance_id: z.string(),
        operation: z.string(),
        payload: z.string(),
        log: z.string(),
      })
      .parse(row);

    if (parsed.instance_id !== invocation.instanceId || parsed.operation !== invocation.operation)
      throw new Error("Auto Solve attempt belongs to another step.");

    const observation = githubWorkflowObservationSchema.parse(JSON.parse(parsed.payload));
    const runId = stringField.parse(invocation.context.runId);

    if (
      invocation.operation === "cleanup" &&
      runId &&
      observation.result?.type === "result" &&
      observation.result.outcome === "cleaned"
    ) {
      const owned = this.deps.db
        .prepare(
          "SELECT id,repo,state,payload FROM github_auto_attempts WHERE id=? AND instance_id=? AND project_id=?",
        )
        .get(runId, invocation.instanceId, invocation.projectId);

      if (!owned) return null;
      const attempt = attemptPayloadSchema.parse(JSON.parse(cleanupRowSchema.parse(owned).payload));

      if ((attempt.worktreePath || attempt.branch) && attempt.teardown?.status !== "removed")
        return null;
    }

    return { observation, log: parsed.log };
  }

  async start(invocation: GithubAutoSolveInvocation): Promise<GithubObservation> {
    const existing = this.savedStep(invocation);

    if (existing)
      return existing.observation.status === "uncertain"
        ? this.inspect(invocation)
        : existing.observation;

    const logs: string[] = [];

    const finish = (obs: GithubObservation): GithubObservation =>
      this.saveStep(invocation, obs, logs.join("\n"));

    try {
      const authorization = await this.authorize(invocation);

      if (!authorization.allowed) return finish(stepFailed("Workflow operation is not authorized"));

      switch (invocation.operation) {
        case "check-events":
          return finish(await this.runCheckEvents(invocation, logs));
        case "dispatch-project":
          return finish(await this.runDispatchProject(invocation, logs));
        case "prepare-worktree":
          return finish(await this.runPrepareWorktree(invocation, logs));
        case "create-pr":
          return finish(await this.runCreatePr(invocation, logs));
        case "merge-pr":
          return finish(await this.runMergePr(invocation, logs));
        case "record-report":
          return finish(await this.runRecordReport(invocation, logs));
        case "triage-github":
          return finish(await this.runTriageGithub(invocation, logs));
        case "cleanup":
          return finish(await this.runCleanup(invocation, logs));
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      logs.push(`Error: ${reason}`);

      if (invocation.operation === "dispatch-project") {
        const watcherRun = stringField.parse(invocation.context.runId);

        const recovered = await this.recoverDispatch(invocation);

        if (recovered) return recovered.status === "uncertain" ? recovered : finish(recovered);

        this.updateAttempt(watcherRun, "failed", {
          lastOutcome: "dispatch-failed",
        });
      }

      return finish(stepFailed(reason.slice(0, 500)));
    }
  }

  private async recoverDispatch(
    invocation: GithubAutoSolveInvocation,
  ): Promise<GithubObservation | null> {
    const run = stringField.parse(invocation.context.runId);
    const prior = this.launches.claims.watcher(run);

    if (!prior) return null;

    if (
      prior.event_key !== invocation.context.eventKey ||
      prior.repo !== invocation.context.githubRepository ||
      (invocation.context.targetProjectId &&
        prior.project_id !== invocation.context.targetProjectId) ||
      prior.purpose !==
        (readConfig(invocation.context).reactionMode === "investigate-only" ? "diagnose" : "fix")
    )
      return stepFailed("Auto Solve event changed.");

    if (prior.state === "declined") return stepResult("already-active");
    await this.launches.reconcile();
    const claim = this.launches.claims.watcher(run);

    if (claim?.instance_id && (claim.state === "active" || claim.state === "settled"))
      return stepResult("dispatched", {
        dispatchedInstanceId: claim.instance_id,
        dispatchedHomeThreadId: claim.home_id ?? "",
      });

    return {
      status: "uncertain",
      confirmedLive: false,
      reason: "Launch unconfirmed. Check the original Auto Solve run.",
    };
  }

  async inspect(invocation: GithubAutoSolveInvocation): Promise<GithubObservation> {
    const existing = this.savedStep(invocation);

    if (existing && existing.observation.status !== "uncertain") return existing.observation;

    if (invocation.operation === "dispatch-project") {
      const recovered = await this.recoverDispatch(invocation);

      if (recovered)
        return recovered.status === "uncertain"
          ? recovered
          : this.saveStep(invocation, recovered, "Recovered the original dispatch.");
    }

    return {
      status: "uncertain",
      confirmedLive: false,
      reason: "GitHub auto-solve step receipt not found",
    };
  }

  async requestStop(
    invocation: GithubAutoSolveInvocation,
    requireOwner: () => void,
  ): Promise<GithubObservation> {
    const runId = idSchema.parse(invocation.context.runId);
    const claim = this.launches.claims.worker(runId);

    if (
      !claim ||
      claim.instance_id !== invocation.instanceId ||
      claim.project_id !== invocation.projectId ||
      (claim.state !== "active" && claim.state !== "stopping")
    )
      throw new Error("Auto Solve run is not active.");
    const instanceId = invocation.instanceId;

    const instance = await this.callSm(
      "sm_instance_inspect",
      { instanceId },
      smInstanceDetail.extend({ controlRevision: z.int().nonnegative() }),
    );

    if (readInspectContextString(instance, "runId") !== runId)
      throw new Error("Auto Solve run changed.");
    requireOwner();
    this.launches.claims.stop(claim);
    await this.callSm(
      "sm_instance_control",
      {
        instanceId,
        expectedControlRevision: instance.controlRevision,
        operation: { kind: "stop" },
        requestId: "gh-stop-" + fingerprint([runId, instance.controlRevision]),
      },
      smInstanceLifecycleSchema,
    );
    await this.launches.reconcile();

    if (this.launches.claims.worker(runId)?.state === "settled")
      return { status: "quiescent", confirmedLive: false, result: { type: "cancelled" } };

    return {
      status: "uncertain",
      confirmedLive: false,
      reason: "Stop requested. Waiting for Auto Solve to finish.",
    };
  }

  cancel(invocation: GithubAutoSolveInvocation): GithubObservation {
    const existing = this.savedStep(invocation);

    if (existing) return existing.observation;

    const runId = stringField.parse(invocation.context.runId);

    if (runId) {
      const owned = this.deps.db
        .prepare(
          "SELECT id FROM github_auto_attempts WHERE id=? AND instance_id=? AND state='active'",
        )
        .get(runId, invocation.instanceId);

      if (owned) {
        const claim = this.launches.claims.worker(runId) ?? this.launches.claims.watcher(runId);

        if (claim) {
          this.launches.claims.stop(claim);

          return {
            status: "uncertain",
            confirmedLive: false,
            reason: "Stop requested. Waiting for Auto Solve to finish.",
          };
        }

        this.updateAttempt(runId, "cancelled", { lastOutcome: "cancelled" });
      }
    }

    return this.saveStep(
      invocation,
      {
        status: "quiescent",
        confirmedLive: false,
        result: { type: "cancelled", payload: {} },
      },
      "Cancelled before execution",
    );
  }

  log(invocation: GithubAutoSolveInvocation, cursor: number, limit: number) {
    const existing = this.savedStep(invocation);
    const full = existing?.log ?? "";
    const text = full.slice(cursor, cursor + limit);
    const nextCursor = cursor + text.length;

    return {
      text,
      nextCursor,
      truncated: nextCursor < full.length,
    };
  }

  private updateAttempt(
    runId: string,
    state: "active" | "completed" | "skipped" | "failed" | "cancelled",
    patch: Partial<z.infer<typeof attemptPayloadSchema>>,
  ) {
    if (!runId) return;

    const row = this.deps.db
      .prepare("SELECT payload FROM github_auto_attempts WHERE id=?")
      .get(runId);

    if (!row) return;

    const current = attemptPayloadSchema.parse(
      JSON.parse(z.object({ payload: z.string() }).parse(row).payload),
    );

    const next = { ...current, ...patch };
    this.deps.db
      .prepare("UPDATE github_auto_attempts SET state=?, payload=?, updated_at=? WHERE id=?")
      .run(state, JSON.stringify(next), new Date().toISOString(), runId);
  }

  private rememberClosedPull(cacheKey: string, rowId: string): void {
    this.closedPullCache.delete(cacheKey);
    this.closedPullCache.add(cacheKey);

    while (this.closedPullCache.size > GithubAutoSolve.CLOSED_PR_CACHE_MAX) {
      const oldest = this.closedPullCache.values().next().value;

      if (oldest === undefined) break;
      this.closedPullCache.delete(oldest);
    }

    this.deps.db
      .prepare(
        "UPDATE github_auto_attempts SET payload = json_set(payload, '$.prState', 'closed') WHERE id = ?",
      )
      .run(rowId);
  }

  private async findOpenBotPull(
    invocation: GithubAutoSolveInvocation,
    repo: string,
    baseBranch: string,
    streamKey: string | null,
    cache?: Map<string, z.infer<typeof openPullSchema>[]>,
  ): Promise<{ number: number; url: string } | null> {
    const cacheKey = `${repo.toLowerCase()}:${baseBranch}`;
    let pulls = cache?.get(cacheKey);

    if (!pulls) {
      try {
        const raw = await this.gh(
          invocation,
          [
            "api",
            `repos/${repo}/pulls?state=open&base=${encodeURIComponent(baseBranch)}&per_page=30`,
          ],
          15_000,
        );

        pulls = z.array(openPullSchema).parse(JSON.parse(raw));
      } catch (error) {
        if ((await this.connection(invocation)) === "app") throw error;

        pulls = [];
      }

      cache?.set(cacheKey, pulls);
    }

    const streamTag = streamKey ? streamMarker(streamKey) : null;

    const matched = pulls.find((pr) => {
      if (!pr.head.ref.startsWith("github/auto-")) return false;

      const body = pr.body ?? "";

      if (streamTag && body.includes(streamTag)) return true;

      return (
        body.includes("<!-- omnyo-github-auto-run:") &&
        !body.includes("<!-- omnyo-github-auto-stream:")
      );
    });

    return matched ? { number: matched.number, url: matched.html_url } : null;
  }

  private async resolveHomeThreadId(instanceId: string): Promise<string | null> {
    try {
      const detail = await this.callSm("sm_instance_inspect", { instanceId }, smInstanceDetail);

      return detail.homeThreadId ?? null;
    } catch {
      return null;
    }
  }

  private async notify(
    id: string,
    title: string,
    body: string,
    homeThreadId: string | null,
    logs: string[],
  ) {
    const ownerUserId = homeThreadId
      ? (this.deps.api.experimental_team?.getThreadOwnerUserId(homeThreadId) ?? null)
      : null;

    const routePath = homeThreadId ? `/threads/${homeThreadId}` : undefined;

    try {
      const base = {
        id,
        title: title.slice(0, 80),
        body: body.slice(0, 500),
      };

      const input =
        routePath && ownerUserId
          ? { ...base, routePath, recipientUserIds: [ownerUserId] }
          : routePath
            ? { ...base, routePath }
            : ownerUserId
              ? { ...base, recipientUserIds: [ownerUserId] }
              : base;

      const receipt = await this.deps.api.sdk.plugins.callRpc({
        pluginId: "push-notifications",
        method: "notifications.send",
        input,
        outputSchema: noticeReceipt,
      });

      logs.push(
        `Sent Omnyo push notification (${receipt.status}, targets=${receipt.acceptedTargetCount})`,
      );
    } catch {
      logs.push("Push notification route unavailable; outcome is retained");
    }
  }

  private async reconcileStaleActiveAttempts(
    currentInstanceId: string,
    logs: string[],
  ): Promise<void> {
    await this.launches.reconcile();

    const activeRows = z
      .array(
        z.object({
          id: z.string(),
          instance_id: z.string(),
          payload: z.string(),
        }),
      )
      .parse(
        this.deps.db
          .prepare("SELECT id, instance_id, payload FROM github_auto_attempts WHERE state='active'")
          .all(),
      );

    for (const row of activeRows) {
      if (
        row.instance_id === currentInstanceId ||
        this.launches.claims.worker(row.id) ||
        this.launches.claims.watcher(row.id)
      )
        continue;

      try {
        const inspected = await this.callSm(
          "sm_instance_inspect",
          { instanceId: row.instance_id },
          smInstanceLifecycleSchema,
        );

        if (
          inspected.lifecycle === "stopped" ||
          inspected.lifecycle === "failed" ||
          inspected.lifecycle === "completed"
        ) {
          const parsedPayload = attemptPayloadSchema.safeParse(JSON.parse(row.payload));
          const existingOutcome = parsedPayload.success ? parsedPayload.data.lastOutcome : "";

          this.updateAttempt(
            row.id,
            inspected.lifecycle === "completed" ? "completed" : "cancelled",
            { lastOutcome: existingOutcome || `instance-${inspected.lifecycle}` },
          );
          logs.push(
            `Reconciled stale active attempt ${row.id} (${row.instance_id} is ${inspected.lifecycle}).`,
          );
        }
      } catch {
        logs.push("Could not verify an earlier Auto Solve run. Its work remains reserved.");
      }
    }
  }

  private async runCheckEvents(
    invocation: GithubAutoSolveInvocation,
    logs: string[],
  ): Promise<GithubObservation> {
    const config = readConfig(invocation.context);
    const triggers = parseTriggers(config.triggers);
    const day = new Date().toISOString().slice(0, 10);

    const usedToday = z
      .object({ count: z.number() })
      .parse(
        this.deps.db
          .prepare(
            "SELECT COUNT(*) AS count FROM github_auto_attempts WHERE instance_id=? AND day=?",
          )
          .get(invocation.instanceId, day),
      ).count;

    if (usedToday >= config.dailyLimit) {
      logs.push(`Daily attempt limit reached (${usedToday}/${config.dailyLimit}).`);

      return stepResult("no-events");
    }

    const allLocations = await this.deps.getRepoLocations();

    const filterSet = new Set(
      config.repoFilter
        .split(/[\s,]+/u)
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean),
    );

    const connection = await this.connection(invocation);

    const installed =
      connection === "app"
        ? (await this.deps.githubApp!.status()).repositories.map((repo) => repo.toLowerCase())
        : null;

    const scopedLocations = allLocations.filter((loc) => {
      if (installed && !installed.includes(loc.repo.toLowerCase())) return false;

      if (this.deps.isExcludedRepo(loc.repo)) return false;

      if (config.repoScope === "project" && loc.projectId !== invocation.projectId) return false;

      if (config.repoScope === "custom" && !filterSet.has(loc.repo.toLowerCase())) return false;

      if (filterSet.size > 0 && !filterSet.has(loc.repo.toLowerCase())) return false;

      return true;
    });

    if (!scopedLocations.length) {
      logs.push(`No scoped repositories match repoScope=${config.repoScope}.`);

      return stepResult("no-events");
    }

    const locationByRepo = new Map(scopedLocations.map((loc) => [loc.repo.toLowerCase(), loc]));
    const cutoffIso = new Date(Date.now() - config.cooldownHours * 3_600_000).toISOString();
    const ageCutoffMs = Date.now() - config.maxAgeDays * 86_400_000;

    await this.reconcileStaleActiveAttempts(invocation.instanceId, logs);

    const existingRows = z
      .array(
        z.object({
          id: z.string(),
          event_key: z.string(),
          repo: z.string(),
          state: z.string(),
          payload: z.string(),
          updated_at: z.string(),
        }),
      )
      .parse(
        this.deps.db
          .prepare(
            "SELECT id, event_key, repo, state, payload, updated_at FROM github_auto_attempts",
          )
          .all(),
      );

    const excludedKeys = new Set(
      existingRows
        .filter(
          (row) =>
            row.state === "active" ||
            row.state === "completed" ||
            row.state === "skipped" ||
            ((row.state === "failed" || row.state === "cancelled") && row.updated_at > cutoffIso),
        )
        .map((row) => row.event_key),
    );

    const activeCiStream = new Set(
      existingRows
        .filter((row) => row.state === "active" && row.event_key.startsWith("ci:"))
        .map((row) => row.event_key.split(":").slice(0, 4).join(":")),
    );

    const cooldownCiStreams = new Set<string>();
    const pullStateCache = new Map<string, string>();

    for (const row of existingRows) {
      if (row.state !== "completed" || row.updated_at <= cutoffIso) continue;

      const streamKey = ciStreamKey(row.event_key);

      if (!streamKey) continue;

      try {
        const payload = attemptPayloadSchema.safeParse(JSON.parse(row.payload));

        if (
          payload.success &&
          (payload.data.prNumber > 0 || payload.data.lastOutcome === "pr-created")
        ) {
          if (payload.data.prNumber > 0 && row.repo) {
            const cacheKey = `${row.repo.toLowerCase()}#${payload.data.prNumber}`;

            if (
              payload.data.prState.toLowerCase() === "closed" ||
              this.closedPullCache.has(cacheKey)
            ) {
              continue;
            }

            let prState = pullStateCache.get(cacheKey);

            if (prState === undefined) {
              try {
                const rawPr = await this.gh(
                  invocation,
                  ["api", `repos/${row.repo}/pulls/${payload.data.prNumber}`],
                  15_000,
                );

                prState = pullStateSchema.parse(JSON.parse(rawPr)).state.toLowerCase();
              } catch {
                // Fail closed toward keeping the cooldown if the PR lookup fails.
                prState = "open";
              }

              pullStateCache.set(cacheKey, prState);
            }

            if (prState === "closed") {
              this.rememberClosedPull(cacheKey, row.id);
              continue;
            }
          }

          cooldownCiStreams.add(streamKey);
        }
      } catch {
        // Ignore unparseable legacy payload
      }
    }

    const defaultBranchFallbackCache = new Map<string, string>();
    const runsCache = new Map<string, z.infer<typeof workflowRunSchema>[]>();

    const getDefaultBranch = async (repo: string): Promise<string> => {
      const cacheKey = `${connection}:${repo.toLowerCase()}`;
      const cached = this.defaultBranchCache.get(cacheKey);
      const nowMs = Date.now();

      if (cached !== undefined && cached.expiresAt > nowMs) {
        this.defaultBranchCache.delete(cacheKey);
        this.defaultBranchCache.set(cacheKey, cached);

        return cached.branch;
      }

      if (cached !== undefined) {
        this.defaultBranchCache.delete(cacheKey);
      }

      const fallback = defaultBranchFallbackCache.get(cacheKey);

      if (fallback !== undefined) return fallback;

      try {
        const raw = await this.gh(invocation, ["api", `repos/${repo}`], 15_000);
        const branch = repoMetaSchema.parse(JSON.parse(raw)).default_branch || "main";
        this.defaultBranchCache.delete(cacheKey);
        this.defaultBranchCache.set(cacheKey, {
          branch,
          expiresAt: Date.now() + GithubAutoSolve.DEFAULT_BRANCH_TTL_MS,
        });

        while (this.defaultBranchCache.size > GithubAutoSolve.DEFAULT_BRANCH_CACHE_MAX) {
          const oldest = this.defaultBranchCache.keys().next().value;

          if (oldest === undefined) break;
          this.defaultBranchCache.delete(oldest);
        }

        return branch;
      } catch (error) {
        if (connection === "app") throw error;
        defaultBranchFallbackCache.set(cacheKey, "main");

        return "main";
      }
    };

    const getRuns = async (repo: string): Promise<z.infer<typeof workflowRunSchema>[]> => {
      const key = repo.toLowerCase();
      const cached = runsCache.get(key);

      if (cached) return cached;

      try {
        const raw = await this.gh(
          invocation,
          ["api", `repos/${repo}/actions/runs?per_page=20`],
          20_000,
        );

        const runs = workflowRunsResponseSchema.parse(JSON.parse(raw)).workflow_runs;
        runsCache.set(key, runs);

        return runs;
      } catch (error) {
        if (connection === "app") throw error;
        runsCache.set(key, []);

        return [];
      }
    };

    const latestRunsPerStream = (runs: z.infer<typeof workflowRunSchema>[]) => {
      const byStream = new Map<string, z.infer<typeof workflowRunSchema>>();

      const sorted = [...runs]
        .filter((run) => run.status === "completed")
        .sort((a, b) => b.created_at.localeCompare(a.created_at));

      for (const run of sorted) {
        const branch = run.head_branch ?? "main";
        const streamKey = `${run.workflow_id}:${branch}`;

        if (!byStream.has(streamKey)) byStream.set(streamKey, run);
      }

      return [...byStream.values()];
    };

    const branchAllowed = (
      run: z.infer<typeof workflowRunSchema>,
      defaultBranch: string,
    ): boolean => {
      const branch = run.head_branch ?? "";

      if (config.branchScope === "default-branch") return branch === defaultBranch;

      if (config.branchScope === "default-and-prs")
        return branch === defaultBranch || run.event === "pull_request";

      return true;
    };

    const candidates = new Map<string, CandidateEvent>();

    const addCiCandidate = (
      repo: string,
      reason: string,
      notificationId: string,
      run: z.infer<typeof workflowRunSchema>,
      defaultBranch: string,
    ) => {
      const branch = run.head_branch ?? defaultBranch;
      const eventKey = `ci:${repo}:${run.workflow_id}:${branch}:${run.head_sha}`;
      const streamPrefix = `ci:${repo}:${run.workflow_id}:${branch}`;

      if (
        excludedKeys.has(eventKey) ||
        activeCiStream.has(streamPrefix) ||
        cooldownCiStreams.has(streamPrefix)
      ) {
        return;
      }

      if (config.ignoreDependabot && isDependabotRun(run)) return;

      if (!branchAllowed(run, defaultBranch)) return;

      const updatedAt = run.updated_at ?? run.created_at;
      const updatedMs = Date.parse(updatedAt);

      if (Number.isFinite(updatedMs) && updatedMs < ageCutoffMs) return;

      const loc = locationByRepo.get(repo.toLowerCase());

      if (!loc) return;

      if (!candidates.has(eventKey)) {
        candidates.set(eventKey, {
          eventKey,
          eventKind: "ci-failure",
          eventReason: reason,
          notificationId,
          repo: loc.repo,
          targetProjectId: loc.projectId ?? "",
          targetHostId: loc.hostId ?? "",
          targetRepoPath: loc.path ?? "",
          workflowName: run.name,
          workflowRunId: String(run.id),
          headBranch: branch,
          headSha: run.head_sha,
          baseBranch: defaultBranch,
          eventTitle: `${run.name} failed on ${branch}`,
          eventUrl: run.html_url,
          eventSummary: "",
          updatedAt,
          isDefaultBranch: branch === defaultBranch,
        });
      }
    };

    const onlyDirectActions = triggers.length === 1 && triggers[0] === "actions_failure";

    if (connection === "personal" && !onlyDirectActions) {
      const notifRaw = await this.gh(
        invocation,
        ["api", "notifications?all=true&per_page=50"],
        20_000,
      );

      const notifications = z.array(notificationSchema).parse(JSON.parse(notifRaw));

      for (const notif of notifications) {
        const loc = locationByRepo.get(notif.repository.full_name.toLowerCase());

        if (!loc) continue;

        const updatedMs = Date.parse(notif.updated_at);

        if (Number.isFinite(updatedMs) && updatedMs < ageCutoffMs) continue;

        const reason = notif.reason.toLowerCase();
        const matchesTrigger = triggers.includes("all") || triggers.includes(reason);

        if (!matchesTrigger) continue;

        if (reason === "ci_activity" || notif.subject.type === "CheckSuite") {
          const parsedTitle = parseCheckSuiteTitle(notif.subject.title);

          if (parsedTitle && !parsedTitle.isFailure) continue;

          const defaultBranch =
            notif.repository.default_branch ?? (await getDefaultBranch(loc.repo));

          const runs = await getRuns(loc.repo);
          const streams = latestRunsPerStream(runs);

          const matchedRun = parsedTitle
            ? (streams.find(
                (run) =>
                  run.name.toLowerCase() === parsedTitle.workflowName.toLowerCase() &&
                  (run.head_branch ?? "") === parsedTitle.branch,
              ) ?? streams.find((run) => (run.head_branch ?? "") === parsedTitle.branch))
            : streams.find((run) => isFailingConclusion(run.conclusion));

          if (!matchedRun || !isFailingConclusion(matchedRun.conclusion)) continue;

          addCiCandidate(loc.repo, reason, notif.id, matchedRun, defaultBranch);
          continue;
        }

        const eventKey = `notif:${loc.repo}:${notif.id}:${notif.updated_at}`;

        if (excludedKeys.has(eventKey)) continue;

        const defaultBranch = notif.repository.default_branch ?? (await getDefaultBranch(loc.repo));

        let url = `https://github.com/${loc.repo}`;

        const summaryParts: string[] = [
          `Repository: ${loc.repo}`,
          `Reason: ${reason} (${notif.subject.type})`,
          `Title: ${notif.subject.title}`,
        ];

        const subjectEndpoint = safeApiEndpoint(notif.subject.url);

        if (subjectEndpoint) {
          try {
            const detail = issueOrPullDetailSchema.parse(
              JSON.parse(await this.gh(invocation, ["api", subjectEndpoint], 15_000)),
            );

            if (detail.html_url) url = detail.html_url;

            if (detail.user?.login) summaryParts.push(`Author: ${detail.user.login}`);

            if (detail.body) summaryParts.push(`Body:\n${detail.body.slice(0, 2000)}`);
          } catch {
            // Retain base notification details if hydration fails
          }
        }

        const commentEndpoint = safeApiEndpoint(notif.subject.latest_comment_url);

        if (commentEndpoint && commentEndpoint !== subjectEndpoint) {
          try {
            const comment = commentDetailSchema.parse(
              JSON.parse(await this.gh(invocation, ["api", commentEndpoint], 15_000)),
            );

            if (comment.html_url) url = comment.html_url;

            if (comment.body) {
              summaryParts.push(
                `Latest comment (${comment.user?.login ?? "unknown"}):\n${comment.body.slice(0, 1500)}`,
              );
            }
          } catch {
            // Optional comment hydration
          }
        }

        candidates.set(eventKey, {
          eventKey,
          eventKind: "notification",
          eventReason: reason,
          notificationId: notif.id,
          repo: loc.repo,
          targetProjectId: loc.projectId ?? "",
          targetHostId: loc.hostId ?? "",
          targetRepoPath: loc.path ?? "",
          workflowName: "",
          workflowRunId: "",
          headBranch: defaultBranch,
          headSha: "",
          baseBranch: defaultBranch,
          eventTitle: notif.subject.title,
          eventUrl: url,
          eventSummary: summaryParts.join("\n\n").slice(0, 8000),
          updatedAt: notif.updated_at,
          isDefaultBranch: true,
        });
      }
    }

    if (
      triggers.includes("actions_failure") ||
      triggers.includes("all") ||
      (connection === "app" && triggers.includes("ci_activity"))
    ) {
      const targets = scopedLocations.slice(0, 20);
      let nextIndex = 0;

      const worker = async () => {
        while (nextIndex < targets.length) {
          const loc = targets[nextIndex++];

          if (!loc) return;

          const [defaultBranch, runs] = await Promise.all([
            getDefaultBranch(loc.repo),
            getRuns(loc.repo),
          ]);

          for (const run of latestRunsPerStream(runs)) {
            if (!isFailingConclusion(run.conclusion)) continue;
            addCiCandidate(loc.repo, "actions_failure", "", run, defaultBranch);
          }
        }
      };

      const workerCount = Math.min(GithubAutoSolve.REPO_CHECK_CONCURRENCY, targets.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    }

    const sorted = [...candidates.values()].sort((a, b) => {
      if (a.eventKind === "ci-failure" && b.eventKind !== "ci-failure") return -1;

      if (b.eventKind === "ci-failure" && a.eventKind !== "ci-failure") return 1;

      if (a.isDefaultBranch && !b.isDefaultBranch) return -1;

      if (b.isDefaultBranch && !a.isDefaultBranch) return 1;

      return b.updatedAt.localeCompare(a.updatedAt);
    });

    const openPrCache = new Map<string, z.infer<typeof openPullSchema>[]>();
    let selected: CandidateEvent | undefined;

    for (const candidate of sorted) {
      if (candidate.eventKind === "ci-failure") {
        const openPr = await this.findOpenBotPull(
          invocation,
          candidate.repo,
          candidate.baseBranch,
          ciStreamKey(candidate.eventKey),
          openPrCache,
        );

        if (openPr) {
          logs.push(
            `Skipped ${candidate.eventKey}: open bot PR #${openPr.number} (${openPr.url}) already targets ${candidate.baseBranch}.`,
          );
          continue;
        }
      }

      selected = candidate;
      break;
    }

    if (!selected) {
      logs.push(`Checked ${scopedLocations.length} repo(s); no matching active events.`);

      return stepResult("no-events");
    }

    let eventSummary = selected.eventSummary;

    if (selected.eventKind === "ci-failure" && selected.workflowRunId) {
      const jobLines: string[] = [];

      try {
        const jobsRaw = await this.gh(
          invocation,
          ["api", `repos/${selected.repo}/actions/runs/${selected.workflowRunId}/jobs?per_page=30`],
          20_000,
        );

        const jobs = workflowJobsResponseSchema.parse(JSON.parse(jobsRaw)).jobs;

        for (const job of jobs) {
          if (!isFailingConclusion(job.conclusion)) continue;

          const failedSteps = job.steps
            .filter((step) => isFailingConclusion(step.conclusion))
            .map((step) => step.name);

          jobLines.push(
            `- ${job.name} (${job.conclusion ?? "failure"})${
              failedSteps.length ? ` -> failing steps: ${failedSteps.join(", ")}` : ""
            }`,
          );
        }
      } catch {
        // Hydrated job details are optional
      }

      eventSummary = [
        `Repository: ${selected.repo}`,
        `Workflow: ${selected.workflowName} (run ${selected.workflowRunId})`,
        `Branch: ${selected.headBranch} @ ${selected.headSha}`,
        `Run URL: ${selected.eventUrl}`,
        jobLines.length ? `Failing jobs:\n${jobLines.join("\n")}` : "",
      ]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 8000);
    }

    const runId = `ghrun_${randomUUID().replaceAll("-", "")}`;
    const now = new Date().toISOString();

    const inserted = this.deps.db
      .transaction(() => {
        if (
          this.deps.db
            .prepare(`SELECT 1 FROM github_auto_attempts WHERE event_key=? AND
        (state IN ('active','completed','skipped') OR updated_at>?)`)
            .get(selected.eventKey, cutoffIso) ||
          this.deps.db
            .prepare(
              "SELECT 1 FROM github_auto_attempts WHERE instance_id=? AND day=? LIMIT 1 OFFSET ?",
            )
            .get(invocation.instanceId, day, config.dailyLimit - 1)
        )
          return false;
        this.deps.db
          .prepare(
            "INSERT INTO github_auto_attempts (id, instance_id, project_id, repo, event_key, day, state, payload, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
          )
          .run(
            runId,
            invocation.instanceId,
            invocation.projectId,
            selected.repo,
            selected.eventKey,
            day,
            "active",
            JSON.stringify({
              eventKey: selected.eventKey,
              eventKind: selected.eventKind,
              eventTitle: selected.eventTitle,
              eventUrl: selected.eventUrl,
              lastOutcome: "event-found",
            }),
            now,
            now,
          );

        return true;
      })
      .immediate();

    if (!inserted) return stepResult("no-events");

    logs.push(`Selected ${selected.repo} (${selected.eventKind}): ${selected.eventTitle}`);

    return stepResult("event-found", {
      runId,
      eventKey: selected.eventKey,
      eventKind: selected.eventKind,
      eventReason: selected.eventReason,
      notificationId: selected.notificationId,
      githubRepository: selected.repo,
      targetProjectId: selected.targetProjectId,
      targetHostId: selected.targetHostId,
      targetRepoPath: selected.targetRepoPath,
      workflowName: selected.workflowName,
      workflowRunId: selected.workflowRunId,
      headBranch: selected.headBranch,
      headSha: selected.headSha,
      baseBranch: selected.baseBranch,
      eventTitle: selected.eventTitle,
      eventUrl: selected.eventUrl,
      eventSummary,
    });
  }

  private async runDispatchProject(
    invocation: GithubAutoSolveInvocation,
    logs: string[],
  ): Promise<GithubObservation> {
    const config = readConfig(invocation.context);
    const watcherRunId = stringField.parse(invocation.context.runId);
    const eventKey = stringField.parse(invocation.context.eventKey);
    const eventKind = stringField.parse(invocation.context.eventKind);
    const eventReason = stringField.parse(invocation.context.eventReason);
    const notificationId = stringField.parse(invocation.context.notificationId);
    const githubRepository = stringField.parse(invocation.context.githubRepository);
    let targetProjectId = stringField.parse(invocation.context.targetProjectId);
    let targetHostId = stringField.parse(invocation.context.targetHostId);
    let targetRepoPath = stringField.parse(invocation.context.targetRepoPath);
    const workflowName = stringField.parse(invocation.context.workflowName);
    const workflowRunId = stringField.parse(invocation.context.workflowRunId);
    const headBranch = stringField.parse(invocation.context.headBranch);
    const headSha = stringField.parse(invocation.context.headSha);
    const baseBranch = stringField.parse(invocation.context.baseBranch);
    const eventTitle = stringField.parse(invocation.context.eventTitle);
    const eventUrl = stringField.parse(invocation.context.eventUrl);
    const eventSummary = stringField.parse(invocation.context.eventSummary);

    if ((!targetProjectId || !targetHostId || !targetRepoPath) && githubRepository) {
      const resolved = await this.resolveRepoLocation(githubRepository);

      if (resolved) {
        targetProjectId = targetProjectId || resolved.projectId;
        targetHostId = targetHostId || resolved.hostId;
        targetRepoPath = targetRepoPath || resolved.path;
      }
    }

    if (!targetProjectId || !targetHostId || !targetRepoPath) {
      this.updateAttempt(watcherRunId, "skipped", { lastOutcome: "unroutable" });
      logs.push(`Repository ${githubRepository} has no attached Omnyo project/checkout.`);

      return stepResult("unroutable");
    }

    if (!watcherRunId || !eventKey) return stepFailed("An Auto Solve event is required.");
    const previous = await this.recoverDispatch(invocation);

    if (previous) return previous;

    const running = await this.callSm(
      "sm_instance_list",
      { projectId: targetProjectId, status: "running", limit: 50 },
      z.array(smInstanceSummary),
    );

    const streamPrefix = ciStreamKey(eventKey);

    for (const inst of running) {
      if (inst.instanceId === invocation.instanceId) continue;

      try {
        const detail = await this.callSm(
          "sm_instance_inspect",
          { instanceId: inst.instanceId },
          smInstanceDetail,
        );

        const activeKey = readInspectContextString(detail, "eventKey");

        if (
          activeKey === eventKey ||
          (streamPrefix !== null && ciStreamKey(activeKey) === streamPrefix)
        ) {
          this.updateAttempt(watcherRunId, "skipped", { lastOutcome: "already-active" });
          logs.push("Work is already in progress. No second worker started.");

          return stepResult("already-active");
        }
      } catch {
        // Ignore single unreadable instance
      }
    }

    const envs = await this.deps.api.sdk.environments.list({ projectId: targetProjectId });

    const readyEnvs = envs.filter(
      (env) =>
        env.status === "ready" &&
        !env.managed &&
        env.lifecycle.phase === "active" &&
        env.lifecycle.retireAt === null,
    );

    const preferredEnv =
      readyEnvs.find((env) => env.hostId === targetHostId && env.path === targetRepoPath) ??
      readyEnvs.find((env) => env.path === targetRepoPath) ??
      readyEnvs.find((env) => env.hostId === targetHostId) ??
      readyEnvs[0];

    if (!preferredEnv) {
      this.updateAttempt(watcherRunId, "skipped", { lastOutcome: "unroutable" });
      logs.push(`No ready persistent environment found in project ${targetProjectId}.`);

      return stepResult("unroutable");
    }

    const resolveExecution = async (
      environmentId: string,
    ): Promise<{ providerId: string; model: string; reasoningLevel: string } | undefined> => {
      try {
        const providers = await this.deps.api.sdk.providers.list({ environmentId });

        const nonInteractive = providers.filter(
          (provider) => provider.available && !provider.capabilities.interactiveOnly,
        );

        const preferredProvider =
          (config.workerProviderId
            ? nonInteractive.find((item) => item.id === config.workerProviderId)
            : undefined) ??
          nonInteractive.find((item) => item.id === "codex") ??
          nonInteractive[0];

        if (!preferredProvider) return undefined;

        const catalog = await this.deps.api.sdk.providers.models({
          environmentId,
          providerId: preferredProvider.id,
        });

        const preferredModel =
          (config.workerModel
            ? catalog.models.find(
                (item) => item.id === config.workerModel || item.model === config.workerModel,
              )
            : undefined) ??
          catalog.models.find((item) => item.id === "gpt-6.2-sol") ??
          catalog.models[0];

        if (!preferredModel) return undefined;

        const preferredEffort =
          (config.workerReasoningLevel
            ? preferredModel.supportedReasoningEfforts.find(
                (item) => item.reasoningEffort === config.workerReasoningLevel,
              )?.reasoningEffort
            : undefined) ??
          preferredModel.supportedReasoningEfforts.find((item) => item.reasoningEffort === "high")
            ?.reasoningEffort ??
          preferredModel.supportedReasoningEfforts[0]?.reasoningEffort ??
          "high";

        return {
          providerId: preferredProvider.id,
          model: preferredModel.id,
          reasoningLevel: preferredEffort,
        };
      } catch {
        return undefined;
      }
    };

    const existingMachines = await this.callSm(
      "sm_machine_list",
      { projectId: targetProjectId, limit: 100 },
      z.array(smMachineSummary),
    );

    let chosenMachineId: string | null = null;
    let chosenVersionId: string | null = null;
    let chosenEnvId: string = preferredEnv.id;
    let baseContext: JsonMap = {};

    for (const machine of existingMachines) {
      if (!machine.latestVersionId) continue;

      try {
        const version = await this.callSm(
          "sm_machine_version_get",
          { machineId: machine.machineId, versionId: machine.latestVersionId },
          smVersionView,
        );

        if (
          !hasAutoSolveWorkerCommand(version.definition) ||
          !version.definition.contextSchema?.properties.githubConnection
        )
          continue;

        const actionEnvs = new Set(
          version.definition.states.flatMap((state) =>
            state.action?.environmentId ? [state.action.environmentId] : [],
          ),
        );

        const allAgentsHaveExecution = version.definition.states
          .filter((state) => state.kind === "agent")
          .every((state) => Boolean(state.action?.execution));

        if (!allAgentsHaveExecution || actionEnvs.size !== 1) continue;

        const envId = [...actionEnvs][0]!;

        if (!readyEnvs.some((env) => env.id === envId)) continue;

        chosenMachineId = machine.machineId;
        chosenVersionId = version.versionId;
        chosenEnvId = envId;
        baseContext = version.definition.initialContext;
        break;
      } catch {
        // Ignore unreadable machine versions
      }
    }

    if (!chosenMachineId || !chosenVersionId) {
      const defaultExecution = await resolveExecution(preferredEnv.id);

      if (!defaultExecution) {
        this.updateAttempt(watcherRunId, "failed", { lastOutcome: "dispatch-failed" });

        return stepFailed(`No non-interactive provider/model is available in ${targetProjectId}`);
      }

      const created = await this.callSm(
        "sm_machine_create",
        {
          projectId: targetProjectId,
          name: "GitHub Auto-Solve",
          description:
            "Investigates failing GitHub CI runs or notifications in an isolated worktree, fixes root causes, runs independent review, and opens Draft PRs.",
          template: "github-auto-solve",
          environmentId: preferredEnv.id,
          defaultExecution,
          requestId: `gh-as-create-${randomUUID()}`,
        },
        z.object({ machineId: idSchema }),
      );

      const draft = await this.callSm(
        "sm_machine_draft_get",
        { machineId: created.machineId },
        smDraftView,
      );

      const published = await this.callSm(
        "sm_machine_publish",
        {
          machineId: created.machineId,
          expectedRevision: draft.draftRevision,
          note: "Initial publish from GitHub Events Watcher",
          requestId: `gh-as-pub-${randomUUID()}`,
        },
        z.object({ versionId: idSchema, number: z.number().int().positive() }),
      );

      chosenMachineId = created.machineId;
      chosenVersionId = published.versionId;
      chosenEnvId = preferredEnv.id;
      baseContext = draft.document.initialContext;
    }

    const childRunId = `ghas_${fingerprint(watcherRunId).slice(0, 32)}`;

    const childContext = {
      ...baseContext,
      githubConnection: await this.connection(invocation),
      runMode: "single-event",
      triggers: config.triggers,
      repoScope: "project",
      repoFilter: "",
      branchScope: config.branchScope,
      ignoreDependabot: config.ignoreDependabot,
      maxAgeDays: config.maxAgeDays,
      reactionMode: config.reactionMode,
      deliveryMode: config.deliveryMode,
      targetBranch: config.targetBranch,
      mergeMethod: config.mergeMethod,
      ciChangePolicy: config.ciChangePolicy,
      requireReview: config.requireReview,
      markNotificationRead: config.markNotificationRead,
      onFailure: config.onFailure,
      dailyLimit: config.dailyLimit,
      cooldownHours: config.cooldownHours,
      customInstructions: config.customInstructions,
      runId: childRunId,
      eventKey,
      eventKind,
      eventReason,
      notificationId,
      githubRepository,
      targetProjectId,
      targetHostId,
      targetRepoPath,
      workflowName,
      workflowRunId,
      headBranch,
      headSha,
      baseBranch,
      eventTitle,
      eventUrl,
      eventSummary,
      lastOutcome: "dispatched",
    };

    const shortTitle =
      `${config.reactionMode === "investigate-only" ? "Investigation" : eventKind === "ci-failure" ? "CI Fix" : "GitHub"} · ${githubRepository} · ${workflowName || eventTitle}`.slice(
        0,
        120,
      );

    const start = {
      machineId: chosenMachineId,
      versionId: chosenVersionId,
      environmentId: chosenEnvId,
      context: childContext,
      home: { kind: "new" as const, title: shortTitle.trim() },
      requestId: `gh-as-start-${fingerprint(watcherRunId)}`,
    };

    const claim = await this.launches.dispatch(
      { ...start, projectId: targetProjectId },
      watcherRunId,
    );

    if (claim.state === "declined") {
      this.updateAttempt(watcherRunId, "skipped", { lastOutcome: "already-active" });
      logs.push("Work is already in progress. No second worker started.");

      return stepResult("already-active");
    }

    const started = await this.callSm(
      "sm_instance_start",
      start,
      z.object({ instanceId: idSchema }),
    );

    let dispatchedHomeThreadId = "";

    try {
      const detail = await this.callSm(
        "sm_instance_inspect",
        { instanceId: started.instanceId },
        smInstanceDetail,
      );

      dispatchedHomeThreadId = detail.homeThreadId ?? "";
    } catch {
      // Optional homeThreadId lookup
    }

    this.launches.attach(claim, started.instanceId, dispatchedHomeThreadId || null);

    logs.push(
      `Dispatched ${started.instanceId} in project ${targetProjectId} (homeThread=${dispatchedHomeThreadId || "none"})`,
    );

    return stepResult("dispatched", {
      dispatchedInstanceId: started.instanceId,
      dispatchedHomeThreadId,
    });
  }

  private async runPrepareWorktree(
    invocation: GithubAutoSolveInvocation,
    logs: string[],
  ): Promise<GithubObservation> {
    const config = readConfig(invocation.context);

    const runId = stringField.parse(invocation.context.runId);

    const eventKind = stringField.parse(invocation.context.eventKind);
    const githubRepository = stringField.parse(invocation.context.githubRepository);
    let targetHostId = stringField.parse(invocation.context.targetHostId);
    let targetRepoPath = stringField.parse(invocation.context.targetRepoPath);
    const workflowRunId = stringField.parse(invocation.context.workflowRunId);
    const headBranch = stringField.parse(invocation.context.headBranch);
    const baseBranch = stringField.parse(invocation.context.baseBranch);

    if (!githubRepository) return stepFailed("githubRepository is required to prepare worktree");

    if (
      !(await this.launches.prepare(
        invocation.context,
        invocation.projectId,
        invocation.instanceId,
      ))
    ) {
      this.updateAttempt(runId, "skipped", { lastOutcome: "already-active" });
      logs.push("Work is already in progress. No second worker started.");

      return stepResult("skipped");
    }

    if (!targetHostId || !targetRepoPath) {
      const resolved = await this.resolveRepoLocation(githubRepository);

      if (resolved) {
        targetHostId = targetHostId || resolved.hostId;
        targetRepoPath = targetRepoPath || resolved.path;
      }
    }

    if (!targetHostId || !targetRepoPath) {
      this.updateAttempt(runId, "skipped", { lastOutcome: "skipped" });
      logs.push(`No checkout path found on any connected machine for ${githubRepository}.`);

      return stepResult("skipped");
    }

    if (eventKind === "ci-failure" && workflowRunId) {
      try {
        const raw = await this.gh(
          invocation,
          ["api", `repos/${githubRepository}/actions/runs?per_page=10`],
          15_000,
        );

        const runs = workflowRunsResponseSchema.parse(JSON.parse(raw)).workflow_runs;
        const targetRun = runs.find((item) => String(item.id) === workflowRunId);

        if (targetRun) {
          const newest = runs
            .filter(
              (item) =>
                item.status === "completed" &&
                item.workflow_id === targetRun.workflow_id &&
                (item.head_branch ?? "") === (headBranch || targetRun.head_branch || ""),
            )
            .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];

          if (newest && newest.conclusion === "success") {
            this.updateAttempt(runId, "completed", { lastOutcome: "already-fixed" });
            logs.push(`Workflow run ${newest.id} on ${headBranch} already succeeded.`);

            return stepResult("already-fixed");
          }
        }
      } catch {
        // Proceed with investigation if recheck API transiently fails
      }

      const eventKey = stringField.parse(invocation.context.eventKey);

      const openPr = await this.findOpenBotPull(
        invocation,
        githubRepository,
        config.targetBranch.trim() || baseBranch || headBranch || "main",
        ciStreamKey(eventKey),
      );

      if (openPr) {
        this.updateAttempt(runId, "skipped", {
          lastOutcome: "skipped",
          prNumber: openPr.number,
          prUrl: openPr.url,
        });

        logs.push(
          `Skipped ${eventKey || githubRepository}: open bot PR #${openPr.number} (${openPr.url}) already exists.`,
        );

        return stepResult("skipped");
      }
    }

    const hostId = await this.resolveHostId(targetHostId);

    const slug =
      (githubRepository.split("/")[1] ?? "repo")
        .toLowerCase()
        .replace(/[^a-z0-9-]+/gu, "-")
        .replace(/^-+|-+$/gu, "")
        .slice(0, 32) || "repo";

    const branch = `github/auto-${slug}-${runId.slice(-6)}`;

    const wtPath = await this.deps.discoveryHost.call(
      "autoSolveWorktreePath",
      { pathKey: runId },
      { hostId, timeoutMs: 30_000 },
    );

    // A reviewed retry checks the live PR above, then continues in the same isolated
    // checkout. The host rejects a second preparation at an existing path.
    const prior = this.deps.db
      .prepare(
        `SELECT payload FROM github_auto_attempts WHERE id=? AND instance_id=?
       AND project_id=? AND event_key=? AND state='active'`,
      )
      .get(runId, invocation.instanceId, invocation.projectId, invocation.context.eventKey);

    if (!prior) return stepFailed("Auto Solve attempt is no longer active.");

    const receipt = attemptPayloadSchema.parse(
      JSON.parse(z.object({ payload: z.string() }).parse(prior).payload),
    );

    if (receipt.worktreePath) {
      if (
        receipt.worktreePath !== wtPath.path ||
        receipt.branch !== branch ||
        !receipt.baseSha ||
        receipt.lastOutcome === "preparing-checkout" ||
        (receipt.cleanupOwner &&
          (receipt.cleanupOwner.hostId !== hostId ||
            receipt.cleanupOwner.sourcePath !== targetRepoPath))
      )
        return stepFailed(
          "The original Auto Solve checkout changed or its creation is unconfirmed. Review the run.",
        );

      return stepResult("ready", {
        worktreePath: receipt.worktreePath,
        branch,
        baseBranch: receipt.baseBranch,
        baseSha: receipt.baseSha,
      });
    }

    let resolvedBaseBranch = config.targetBranch.trim() || baseBranch;
    let expectedBaseSha: string | undefined;

    if ((await this.connection(invocation)) === "app" && this.deps.githubApp) {
      if (!resolvedBaseBranch) {
        const metadata = repoMetaSchema.parse(
          await this.deps.githubApp.request(
            githubRepository,
            "clone",
            runId,
            `repos/${githubRepository}`,
          ),
        );

        resolvedBaseBranch = metadata.default_branch;
      }

      const branchRef = z
        .object({ object: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/u) }) })
        .parse(
          await this.deps.githubApp.request(
            githubRepository,
            "clone",
            runId,
            `repos/${githubRepository}/git/ref/heads/${resolvedBaseBranch}`,
          ),
        );

      expectedBaseSha = branchRef.object.sha;
    }

    const request: z.input<typeof discoveryContract.autoSolvePrepareWorktree.input> = {
      sourcePath: targetRepoPath,
      worktreePath: wtPath.path,
      branch,
      baseBranch: resolvedBaseBranch,
      expectedRepository: githubRepository,
    };

    if (expectedBaseSha) request.expectedBaseSha = expectedBaseSha;

    this.updateAttempt(runId, "active", {
      worktreePath: wtPath.path,
      branch,
      baseBranch: resolvedBaseBranch,
      baseSha: expectedBaseSha ?? "",
      cleanupOwner: { hostId, sourcePath: targetRepoPath },
      lastOutcome: "preparing-checkout",
    });

    const prepared = await this.deps.discoveryHost.call("autoSolvePrepareWorktree", request, {
      hostId,
      timeoutMs: 120_000,
    });

    this.updateAttempt(runId, "active", {
      worktreePath: prepared.path,
      branch: prepared.branch,
      baseBranch: prepared.baseBranch,
      baseSha: prepared.baseSha,
      lastOutcome: "investigating",
    });

    logs.push(
      `Prepared isolated worktree ${prepared.path} on ${prepared.branch} (${prepared.baseSha})`,
    );

    return stepResult("ready", {
      worktreePath: prepared.path,
      branch: prepared.branch,
      baseBranch: prepared.baseBranch,
      baseSha: prepared.baseSha,
    });
  }

  private async runCreatePr(
    invocation: GithubAutoSolveInvocation,
    logs: string[],
  ): Promise<GithubObservation> {
    const config = readConfig(invocation.context);
    const runId = stringField.parse(invocation.context.runId);
    const eventKey = stringField.parse(invocation.context.eventKey);
    const streamKey = ciStreamKey(eventKey);
    const githubRepository = stringField.parse(invocation.context.githubRepository);
    const targetHostId = stringField.parse(invocation.context.targetHostId);
    const eventKind = stringField.parse(invocation.context.eventKind);
    const eventReason = stringField.parse(invocation.context.eventReason);
    const eventTitle = stringField.parse(invocation.context.eventTitle);
    const eventUrl = stringField.parse(invocation.context.eventUrl);
    const workflowName = stringField.parse(invocation.context.workflowName);
    const worktreePath = stringField.parse(invocation.context.worktreePath);
    const branch = stringField.parse(invocation.context.branch);
    const baseBranch = stringField.parse(invocation.context.baseBranch);
    const baseSha = stringField.parse(invocation.context.baseSha);
    const commitSha = stringField.parse(invocation.context.commitSha);
    const classification = stringField.parse(invocation.context.classification);
    const rootCause = stringField.parse(invocation.context.rootCause);
    const reproCommand = stringField.parse(invocation.context.reproCommand);
    const fixSummary = stringField.parse(invocation.context.fixSummary);
    const verificationReport = stringField.parse(invocation.context.verificationReport);
    const reviewSummary = stringField.parse(invocation.context.reviewSummary);

    const ciSuggestions = combineCiSuggestions(
      stringField.parse(invocation.context.ciSuggestions),
      stringField.parse(invocation.context.solveCiSuggestions),
    );

    if (!githubRepository) return stepFailed("githubRepository is required to open a PR");

    const isCiConfigDefect = classification === "ci-config-defect";
    const allowWorkflowEdits = isCiConfigDefect && config.ciChangePolicy !== "suggest-only";
    const draft = isCiConfigDefect ? true : config.deliveryMode === "draft-pr";

    const title = (
      isCiConfigDefect
        ? `fix(ci): [CI Config] ${eventTitle || workflowName || "Repair workflow configuration"}`
        : `fix: ${eventTitle || workflowName || "Resolve GitHub event"}`
    ).slice(0, 190);

    const reproSection = reproCommand
      ? reproCommand.includes("\n") || reproCommand.includes("`")
        ? `### Reproduction / verification command\n${reproCommand}`
        : `### Reproduction / verification command\n\`${reproCommand}\``
      : "";

    const rawBody = [
      isCiConfigDefect
        ? "> **Warning — CI Configuration Change:** This Draft PR modifies `.github/workflows/`. Review carefully before marking ready or merging."
        : "",
      `Automated fix for GitHub ${eventKind === "ci-failure" ? "CI failure" : "event"} (\`${eventReason || "ci_activity"}\`) in \`${githubRepository}\`.`,
      eventUrl ? `Source event: ${eventUrl}` : "",
      rootCause ? `### Root cause\n${rootCause}` : "",
      reproSection,
      fixSummary ? `### Fix summary\n${fixSummary}` : "",
      verificationReport ? `### Verification\n${verificationReport}` : "",
      reviewSummary ? `### Independent review\n${reviewSummary}` : "",
      ciSuggestions
        ? `### Suggested CI Improvements${allowWorkflowEdits ? "" : " (not modified in this PR)"}\n${ciSuggestions}`
        : "",
      runMarker(runId),
      streamKey ? streamMarker(streamKey) : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const body = hasRunMarker(rawBody, runId) ? rawBody : `${rawBody}\n\n${runMarker(runId)}`;
    const hostId = await this.resolveHostId(targetHostId || undefined);

    const publishInput = {
      path: worktreePath,
      repository: githubRepository,
      baseSha,
      head: commitSha,
      branch,
      baseBranch,
      runId,
      title,
      body,
      draft,
      allowWorkflowEdits,
    };

    const published =
      (await this.connection(invocation)) === "app" && this.deps.githubApp
        ? await this.deps.githubApp.publish(
            publishInput,
            await this.deps.discoveryHost.call(
              "autoSolveExportPatch",
              {
                path: worktreePath,
                repository: githubRepository,
                baseSha,
                head: commitSha,
                branch,
                allowWorkflowEdits,
              },
              { hostId, timeoutMs: 120_000 },
            ),
          )
        : await this.deps.discoveryHost.call("autoSolvePublishPr", publishInput, {
            hostId,
            timeoutMs: 300_000,
          });

    this.updateAttempt(runId, "active", {
      classification,
      ciSuggestions,
      prNumber: published.number,
      prUrl: published.url,
      lastOutcome: "pr-created",
    });

    logs.push(`Opened ${draft ? "draft " : ""}PR #${published.number}: ${published.url}`);

    const homeThreadId = await this.resolveHomeThreadId(invocation.instanceId);

    await this.notify(
      `github-autosolve-pr-${runId}`,
      `${draft ? "Draft PR" : "PR"} #${published.number} · ${githubRepository}`,
      [
        eventTitle || "GitHub fix ready",
        fixSummary,
        ciSuggestions ? `CI suggestion: ${ciSuggestions}` : "",
        published.url,
      ]
        .filter(Boolean)
        .join(" — "),
      homeThreadId,
      logs,
    );

    return stepResult("pr-created", {
      prNumber: published.number,
      prUrl: published.url,
      headSha: published.head,
    });
  }

  private async runMergePr(
    invocation: GithubAutoSolveInvocation,
    logs: string[],
  ): Promise<GithubObservation> {
    const config = readConfig(invocation.context);
    const runId = stringField.parse(invocation.context.runId);
    const githubRepository = stringField.parse(invocation.context.githubRepository);
    const targetHostId = stringField.parse(invocation.context.targetHostId);
    const worktreePath = stringField.parse(invocation.context.worktreePath);
    const branch = stringField.parse(invocation.context.branch);
    const baseBranch = stringField.parse(invocation.context.baseBranch);
    const prNumber = intField.parse(invocation.context.prNumber);
    const prHeadSha = stringField.parse(invocation.context.prHeadSha);
    const classification = stringField.parse(invocation.context.classification);

    if (classification === "ci-config-defect") {
      return stepFailed("CI workflow PRs cannot be auto-merged");
    }

    if (!githubRepository || prNumber <= 0) {
      return stepFailed("GitHub repository and PR number are required to auto-merge");
    }

    const hostId = await this.resolveHostId(targetHostId || undefined);

    const mergeInput = {
      runId,
      path: worktreePath,
      repository: githubRepository,
      prNumber,
      head: prHeadSha,
      branch,
      baseBranch,
      mergeMethod: config.mergeMethod,
    };

    const merged =
      (await this.connection(invocation)) === "app" && this.deps.githubApp
        ? await this.deps.githubApp.merge(mergeInput)
        : await this.deps.discoveryHost.call("autoSolveMergePr", mergeInput, {
            hostId,
            timeoutMs: 120_000,
          });

    logs.push(`Merge status for PR #${prNumber}: ${merged.status} ${merged.reason ?? ""}`.trim());

    if (merged.status === "merged" && merged.mergeCommit) {
      this.updateAttempt(runId, "active", { lastOutcome: "merged" });

      return stepResult("merged", { mergeCommit: merged.mergeCommit });
    }

    if (merged.status === "pending") return stepResult("pending");

    if (merged.status === "checks-failed") {
      this.updateAttempt(runId, "active", { lastOutcome: "checks-failed" });

      return stepResult("checks-failed");
    }

    return stepFailed(merged.reason ?? "Auto-merge blocked");
  }

  private async runRecordReport(
    invocation: GithubAutoSolveInvocation,
    logs: string[],
  ): Promise<GithubObservation> {
    const runId = stringField.parse(invocation.context.runId);
    const githubRepository = stringField.parse(invocation.context.githubRepository);
    const eventTitle = stringField.parse(invocation.context.eventTitle);
    const classification = stringField.parse(invocation.context.classification);
    const fixSummary = stringField.parse(invocation.context.fixSummary);
    const rootCause = stringField.parse(invocation.context.rootCause);

    const ciSuggestions = combineCiSuggestions(
      stringField.parse(invocation.context.ciSuggestions),
      stringField.parse(invocation.context.solveCiSuggestions),
    );

    this.updateAttempt(runId, "completed", {
      classification,
      ciSuggestions,
      lastOutcome: "reported",
    });

    const homeThreadId = await this.resolveHomeThreadId(invocation.instanceId);

    await this.notify(
      `github-autosolve-report-${runId}`,
      `GitHub report · ${githubRepository}`,
      [eventTitle, fixSummary || rootCause, ciSuggestions ? `CI suggestions: ${ciSuggestions}` : ""]
        .filter(Boolean)
        .join(" — "),
      homeThreadId,
      logs,
    );

    logs.push(
      `Recorded investigation report for ${githubRepository} (${classification || "report"}).`,
    );

    return stepResult("recorded");
  }

  private async runTriageGithub(
    invocation: GithubAutoSolveInvocation,
    logs: string[],
  ): Promise<GithubObservation> {
    const config = readConfig(invocation.context);
    const notificationId = stringField.parse(invocation.context.notificationId);
    const prNumber = intField.parse(invocation.context.prNumber);

    const shouldMark =
      (await this.connection(invocation)) === "personal" &&
      Boolean(notificationId) &&
      (config.markNotificationRead === "on-handled" ||
        (config.markNotificationRead === "on-pr" && prNumber > 0));

    if (shouldMark) {
      try {
        await this.gh(
          invocation,
          ["api", "--method", "PATCH", `notifications/threads/${notificationId}`],
          15_000,
        );
        logs.push(`Marked GitHub notification ${notificationId} as read.`);
      } catch (error) {
        logs.push(
          `Notification read warning: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } else {
      logs.push("Skipped marking GitHub notification read per policy.");
    }

    return stepResult("triaged");
  }

  private async protectedWorktreePaths(hostId: string, branch: string, signal: AbortSignal) {
    const paths = new Set<string>();
    const environments = new Set<string>();
    const sdk = this.deps.api.sdk;

    for (let offset = 0; ; offset += 100) {
      signal.throwIfAborted();
      const page = await sdk.environments.list({ hostId, limit: 100, offset, signal });

      for (const environment of page) {
        if (environments.has(environment.id)) throw new Error("Workspace lease inventory changed");
        environments.add(environment.id);

        if (environment.path) paths.add(environment.path);
      }

      if (page.length < 100) break;
    }

    for (const archived of [false, true]) {
      const threads = new Set<string>();

      for (let offset = 0; ; offset += 200) {
        signal.throwIfAborted();

        const page = await sdk.threads.list({
          archived,
          includeHidden: true,
          experimental_workspaceLeaseOnly: !archived,
          limit: 200,
          offset,
          signal,
        });

        for (const thread of page) {
          if (threads.has(thread.id)) throw new Error("Chat lease inventory changed");
          threads.add(thread.id);

          if (
            thread.environmentHostId !== hostId ||
            (archived && !thread.pinnedAt && !thread.shelvedAt)
          )
            continue;

          if (thread.environmentBranchName === branch)
            throw new Error("An Omnyo chat still uses this checkout's branch");

          if (thread.environmentPath) paths.add(thread.environmentPath);
        }

        if (page.length < 200) break;
      }
    }

    return [...paths];
  }

  private recordTeardown(id: string, teardown: z.infer<typeof teardownSchema>) {
    this.deps.db
      .prepare(
        "UPDATE github_auto_attempts SET payload=json_set(payload,'$.teardown',json(?)) WHERE id=?",
      )
      .run(JSON.stringify(teardown), id);
  }

  private settleCleanup(runId: string, signal?: AbortSignal): Promise<string | null> {
    const current = this.teardownInFlight.get(runId);

    if (current) return current;

    const pending = this.removeOwnedCheckout(runId, signal).finally(() => {
      this.teardownInFlight.delete(runId);
    });

    this.teardownInFlight.set(runId, pending);

    return pending;
  }

  private async removeOwnedCheckout(runId: string, limit?: AbortSignal): Promise<string | null> {
    const row = cleanupRowSchema.parse(
      this.deps.db
        .prepare("SELECT id,repo,state,payload FROM github_auto_attempts WHERE id=?")
        .get(runId),
    );

    if (row.state === "active") return "The solve attempt is still active";
    const payload = attemptPayloadSchema.parse(JSON.parse(row.payload));

    if (payload.teardown?.status === "removed" || (!payload.worktreePath && !payload.branch))
      return null;

    const checkedAt = new Date().toISOString();
    this.recordTeardown(runId, {
      status: "pending",
      reason: payload.teardown?.reason ?? null,
      checkedAt,
    });

    try {
      if (!payload.cleanupOwner || !payload.baseSha || !payload.worktreePath || !payload.branch)
        throw new Error("The recorded checkout ownership or base commit could not be verified");

      const controller = new AbortController();
      const signals = [controller.signal, AbortSignal.timeout(20_000)];

      if (limit) signals.push(limit);
      const signal = AbortSignal.any(signals);
      const sdk = this.deps.api.sdk;
      const cancel = () => controller.abort(new Error("Workspace leases changed during cleanup"));
      const unsubscribe = sdk.subscribe({ event: "environment:changed", callback: cancel });
      const unsubscribeThreads = sdk.subscribe({ event: "thread:changed", callback: cancel });

      try {
        const { hostId, sourcePath } = payload.cleanupOwner;
        const protectedPaths = await this.protectedWorktreePaths(hostId, payload.branch, signal);

        const receipt = await this.deps.discoveryHost.call(
          "autoSolveCleanupWorktree",
          {
            runId,
            sourcePath,
            path: payload.worktreePath,
            branch: payload.branch,
            baseSha: payload.baseSha,
            protectedPaths,
          },
          { hostId, signal, timeoutMs: 20_000 },
        );

        if (!receipt.preservedSha) throw new Error("The host did not verify branch preservation");

        this.recordTeardown(runId, { status: "removed", preservedSha: receipt.preservedSha });

        return null;
      } finally {
        unsubscribeThreads();
        unsubscribe();
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 400) : "Unknown host failure";

      if (reason !== payload.teardown?.reason)
        this.deps.api.log.warn("GitHub worktree cleanup pending for " + runId + ": " + reason);
      this.recordTeardown(runId, { status: "pending", reason, checkedAt });

      return reason;
    }
  }

  async reconcileCleanup(signal: AbortSignal): Promise<void> {
    const rows = z.array(z.object({ id: z.string() })).parse(
      this.deps.db
        .prepare(
          `SELECT id FROM github_auto_attempts WHERE state <> 'active'
       AND (NULLIF(json_extract(payload,'$.worktreePath'),'') IS NOT NULL
         OR NULLIF(json_extract(payload,'$.branch'),'') IS NOT NULL)
       AND COALESCE(json_extract(payload,'$.teardown.status'),'pending') = 'pending'
       ORDER BY COALESCE(json_extract(payload,'$.teardown.checkedAt'),''),id LIMIT 2`,
        )
        .all(),
    );

    for (const row of rows) {
      if (signal.aborted) return;
      await this.settleCleanup(row.id, signal);
    }
  }

  private async runCleanup(
    invocation: GithubAutoSolveInvocation,
    logs: string[],
  ): Promise<GithubObservation> {
    const runId = stringField.parse(invocation.context.runId);
    const path = stringField.parse(invocation.context.worktreePath);
    const branch = stringField.parse(invocation.context.branch);
    const repo = stringField.parse(invocation.context.githubRepository);
    const hostId = stringField.parse(invocation.context.targetHostId);
    const sourcePath = stringField.parse(invocation.context.targetRepoPath);

    if (!runId)
      return path || branch
        ? stepFailed("Cleanup requires an owned attempt")
        : stepResult("cleaned");

    const record = this.deps.db
      .prepare(
        "SELECT id,repo,state,payload FROM github_auto_attempts WHERE id=? AND instance_id=? AND project_id=?",
      )
      .get(runId, invocation.instanceId, invocation.projectId);

    if (!record) return stepFailed("The workflow does not own this cleanup attempt");
    const row: CleanupRow = cleanupRowSchema.parse(record);
    const payload = attemptPayloadSchema.parse(JSON.parse(row.payload));

    if (
      (path && path !== payload.worktreePath) ||
      (branch && branch !== payload.branch) ||
      (repo && repo.toLowerCase() !== row.repo.toLowerCase()) ||
      (payload.cleanupOwner &&
        ((hostId && hostId !== payload.cleanupOwner.hostId) ||
          (sourcePath && sourcePath !== payload.cleanupOwner.sourcePath)))
    )
      return stepFailed("The cleanup target differs from the owned attempt");

    if (row.state === "active") {
      const lastOutcome = stringField.parse(invocation.context.lastOutcome);

      const succeeded = ["fixed", "pr-created", "merged", "reported", "already-fixed"].includes(
        lastOutcome,
      );

      const skipped = ["transient-flake", "not-actionable", "cannot-fix", "skipped"].includes(
        lastOutcome,
      );

      this.updateAttempt(runId, succeeded ? "completed" : skipped ? "skipped" : "failed", {
        lastOutcome,
        prUrl: stringField.parse(invocation.context.prUrl),
      });
    }

    const reason = await this.settleCleanup(runId);

    if (reason !== null) {
      logs.push("Worktree cleanup is pending: " + reason);

      return stepFailed("Worktree cleanup is pending: " + reason);
    }

    logs.push(
      payload.worktreePath
        ? "Verified worktree cleanup and retained branch."
        : "Nothing to clean up.",
    );

    return stepResult("cleaned");
  }

  async checkNow(
    instanceId: string,
    requireOwner: () => void,
  ): Promise<{ signaled: boolean; reason: string | null }> {
    const detail = await this.callSm("sm_instance_inspect", { instanceId }, smInstanceDetail);

    const catalog = await this.callSm("sm_events_catalog", { instanceId }, z.array(smEventEntry));

    const sub = catalog.find(
      (entry) =>
        entry.eventType === "github.check-now" &&
        entry.subscriptionId !== null &&
        entry.epoch !== null,
    );

    if (!sub || !sub.subscriptionId || !sub.epoch) {
      return {
        signaled: false,
        reason: `Instance is not currently waiting in Watch GitHub (${detail.stateId})`,
      };
    }

    requireOwner();
    await this.callSm(
      "sm_instance_signal",
      {
        instanceId,
        entryId: detail.entryId,
        subscriptionId: sub.subscriptionId,
        epoch: sub.epoch,
        eventType: "github.check-now",
        requestId: `gh-check-${randomUUID()}`,
        sourceId: "workspace-github",
        eventId: randomUUID(),
        subject: "github",
        payload: {},
      },
      z.object({ eventId: idSchema }),
    );

    return { signaled: true, reason: null };
  }
}
