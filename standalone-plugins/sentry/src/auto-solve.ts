import { randomUUID } from "node:crypto";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { Route } from "../contract";
import { SentryClient } from "./intake";
import { hasRunMarker, runMarker } from "./publication-identity";
import type { SentryRunner } from "./runner";
import {
  autoSolveDeliveryModeSchema,
  autoSolveMergeMethodSchema,
  autoSolveOnFailureSchema,
  autoSolveSetupInputSchema,
  autoSolveSeverityFilterSchema,
  autoSolveTriageSchema,
  workflowObservationSchema,
  type AutoSolveInvocation,
  type AutoSolveMachineSummary,
  type Observation,
} from "./workflow-contract";

const id = z.string().min(1).max(256);

const stringField = z.string().catch("");

const intField = z.number().int().catch(0);

const attemptPayloadSchema = z
  .object({
    shortId: z.string().default(""),
    issueUrl: z.string().default(""),
    worktreePath: z.string().default(""),
    branch: z.string().default(""),
    baseBranch: z.string().default(""),
    baseSha: z.string().default(""),
    lastOutcome: z.string().default(""),
    prNumber: z.number().int().nonnegative().default(0),
    prUrl: z.string().default(""),
  })
  .passthrough();

const smMachineSummary = z.object({
  machineId: id,
  projectId: id,
  name: z.string(),
  latestVersionId: id.nullable(),
  instances: z.array(
    z.object({
      instanceId: id,
      lifecycle: z.enum(["running", "paused", "stopping", "stopped", "completed", "failed"]),
      stateId: id,
      stateTitle: z.string(),
      updatedAt: z.number().nonnegative(),
    }),
  ),
});

const smInstanceSummary = z.object({
  instanceId: id,
  lifecycle: z.enum(["running", "paused", "stopping", "stopped", "completed", "failed"]),
  stateId: id,
  updatedAt: z.number().nonnegative(),
});

const smInstanceDetail = z.object({
  instanceId: id,
  entryId: id,
  stateId: id,
  homeThreadId: z.string().nullable().optional(),
});

const smEventEntry = z.object({
  eventType: id,
  subscriptionId: id.nullable(),
  epoch: z.number().int().positive().nullable(),
});

const smDraftDocument = z.object({
  initialContext: z.record(z.string(), z.json()).default({}),
  states: z
    .array(
      z
        .object({
          kind: z.string(),
          action: z
            .object({
              argv: z.array(z.json()).optional(),
            })
            .optional(),
        })
        .passthrough(),
    )
    .default([]),
});

const smDraftView = z.object({
  machineId: id,
  draftRevision: z.number().int().nonnegative(),
  document: smDraftDocument,
});

function hasAutoSolveCommand(document: z.infer<typeof smDraftDocument>): boolean {
  return document.states.some((state) => {
    if (state.kind !== "command" || !state.action?.argv) return false;

    const literals = state.action.argv.flatMap((part) => {
      const parsed = z.object({ literal: z.string() }).safeParse(part);

      return parsed.success ? [parsed.data.literal] : [];
    });

    return literals[0] === "omnyo" && literals[1] === "sentry" && literals[2] === "auto-solve";
  });
}

type JsonMap = Record<string, z.infer<ReturnType<typeof z.json>>>;

function readConfig(raw: JsonMap): AutoSolveMachineSummary["config"] {
  return {
    deliveryMode: autoSolveDeliveryModeSchema.catch("draft-pr").parse(raw.deliveryMode),
    targetBranch: stringField.parse(raw.targetBranch),
    mergeMethod: autoSolveMergeMethodSchema.catch("squash").parse(raw.mergeMethod),
    requireReproduction: z.boolean().catch(true).parse(raw.requireReproduction),
    requireReview: z.boolean().catch(true).parse(raw.requireReview),
    sentryTriage: autoSolveTriageSchema.catch("comment").parse(raw.sentryTriage),
    severityFilter: autoSolveSeverityFilterSchema.catch("error").parse(raw.severityFilter),
    onFailure: autoSolveOnFailureSchema.catch("skip-and-continue").parse(raw.onFailure),
    dailyLimit: z.number().int().min(1).max(100).catch(5).parse(raw.dailyLimit),
    routeId: stringField.parse(raw.routeId),
  };
}

function stepResult(
  outcome: string,
  payload: Record<string, string | number | boolean> = {},
): Observation {
  return {
    status: "quiescent",
    confirmedLive: false,
    result: { type: "result", outcome, payload },
    retrySafe: false,
  };
}

function stepFailed(reason: string): Observation {
  return {
    status: "quiescent",
    confirmedLive: false,
    result: { type: "failed", payload: { reason } },
    retrySafe: false,
  };
}

type RpcInput = Parameters<PluginApi["sdk"]["plugins"]["callRpc"]>[0]["input"];

export class SentryAutoSolve {
  private readonly db;

  constructor(
    private readonly api: PluginApi,
    private readonly runner: SentryRunner,
    private readonly connection: () => Promise<{ apiOrigin: string; apiToken?: string }>,
    private readonly transport: typeof fetch,
  ) {
    this.db = runner.store.database;
  }

  private async callSm<Result>(
    method: string,
    input: RpcInput,
    schema: z.ZodType<Result>,
  ): Promise<Result> {
    const envSchema = z.discriminatedUnion("ok", [
      z.object({ ok: z.literal(true), value: schema }),
      z.object({ ok: z.literal(false), error: z.object({ code: id, message: z.string() }) }),
    ]);

    const res = envSchema.parse(
      await this.api.sdk.plugins.callRpc({
        pluginId: "state-machines",
        method,
        input,
        outputSchema: envSchema,
      }),
    );

    if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);

    return res.value;
  }

  private enabledRoutes(projectId: string, routeIdFilter: string): Route[] {
    return this.runner.store
      .listRoutes()
      .filter(
        (route) =>
          route.enabled &&
          route.projectId === projectId &&
          (!routeIdFilter || route.id === routeIdFilter),
      );
  }

  async authorize(invocation: AutoSolveInvocation) {
    const conn = await this.connection();

    if (!conn.apiToken) return { allowed: false };

    const config = readConfig(invocation.context);
    const routes = this.enabledRoutes(invocation.projectId, config.routeId);

    if (invocation.operation === "check-issues" || invocation.operation === "cleanup") {
      return { allowed: true };
    }

    if (invocation.operation === "create-pr") {
      if (config.deliveryMode === "local") return { allowed: false };
      const activeRouteId = stringField.parse(invocation.context.activeRouteId);
      const repoFromCtx = stringField.parse(invocation.context.githubRepository);
      const route = routes.find((item) => item.id === activeRouteId) ?? routes[0];
      const repo = repoFromCtx || route?.githubRepository || "";

      if (!repo) return { allowed: false };

      return {
        allowed: true,
        reference: `sentry-auto-solve:${invocation.instanceId}`,
        scope: `create-pr:${repo}`,
      };
    }

    if (invocation.operation === "merge-pr") {
      if (config.deliveryMode !== "pr-auto-merge") return { allowed: false };
      const prNumber = intField.parse(invocation.context.prNumber);
      const repo = stringField.parse(invocation.context.githubRepository);

      if (prNumber <= 0 || !repo) return { allowed: false };

      return {
        allowed: true,
        reference: `sentry-auto-solve:${invocation.instanceId}`,
        scope: `merge-pr:${repo}#${prNumber}`,
      };
    }

    if (invocation.operation === "triage-sentry") {
      if (config.sentryTriage === "none") return { allowed: false };
      const issueKey = stringField.parse(invocation.context.issueKey);

      if (!issueKey) return { allowed: false };

      return {
        allowed: true,
        reference: `sentry-auto-solve:${invocation.instanceId}`,
        scope: `triage-sentry:${issueKey}`,
      };
    }

    return { allowed: false };
  }

  private saveStep(
    invocation: AutoSolveInvocation,
    observation: Observation,
    log: string,
  ): Observation {
    this.db
      .prepare(
        "INSERT INTO auto_solve_steps VALUES (?,?,?,?,?,?,?) ON CONFLICT(attempt_id) DO UPDATE SET status=excluded.status, payload=excluded.payload, log=excluded.log, updated_at=excluded.updated_at",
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

    return observation;
  }

  private savedStep(invocation: AutoSolveInvocation) {
    const row = this.db
      .prepare("SELECT payload, log FROM auto_solve_steps WHERE attempt_id=?")
      .get(invocation.attemptId);

    if (!row) return null;

    const parsed = z.object({ payload: z.string(), log: z.string() }).parse(row);

    return {
      observation: workflowObservationSchema.parse(JSON.parse(parsed.payload)),
      log: parsed.log,
    };
  }

  async start(invocation: AutoSolveInvocation): Promise<Observation> {
    const existing = this.savedStep(invocation);

    if (existing) return existing.observation;

    const logs: string[] = [];

    const finish = (obs: Observation): Observation =>
      this.saveStep(invocation, obs, logs.join("\n"));

    try {
      switch (invocation.operation) {
        case "check-issues":
          return finish(await this.runCheckIssues(invocation, logs));
        case "create-pr":
          return finish(await this.runCreatePr(invocation, logs));
        case "merge-pr":
          return finish(await this.runMergePr(invocation, logs));
        case "triage-sentry":
          return finish(await this.runTriageSentry(invocation, logs));
        case "cleanup":
          return finish(await this.runCleanup(invocation, logs));
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      logs.push(`Error: ${reason}`);

      return finish(stepFailed(reason.slice(0, 500)));
    }
  }

  inspect(invocation: AutoSolveInvocation): Observation {
    const existing = this.savedStep(invocation);

    if (existing) return existing.observation;

    return {
      status: "uncertain",
      confirmedLive: false,
      reason: "Auto-solve step receipt not found",
    };
  }

  cancel(invocation: AutoSolveInvocation): Observation {
    const existing = this.savedStep(invocation);

    if (existing) return existing.observation;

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

  log(invocation: AutoSolveInvocation, cursor: number, limit: number) {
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

  private async runCheckIssues(
    invocation: AutoSolveInvocation,
    logs: string[],
  ): Promise<Observation> {
    const conn = await this.connection();

    if (!conn.apiToken) return stepFailed("Sentry auth token is not configured");

    const config = readConfig(invocation.context);
    const routes = this.enabledRoutes(invocation.projectId, config.routeId);

    if (!routes.length) {
      logs.push("No enabled Sentry routes match this project/filter.");

      return stepResult("no-issues");
    }

    const day = new Date().toISOString().slice(0, 10);

    const usedToday = z
      .object({ count: z.number() })
      .parse(
        this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM auto_solve_attempts WHERE instance_id=? AND day=?",
          )
          .get(invocation.instanceId, day),
      ).count;

    if (usedToday >= config.dailyLimit) {
      logs.push(`Daily attempt limit reached (${usedToday}/${config.dailyLimit}).`);

      return stepResult("no-issues");
    }

    await this.runner.sync(
      false,
      routes.map((item) => item.id),
    );

    const cutoffIso = new Date(Date.now() - 86_400_000).toISOString();

    const attemptedRows = z
      .array(z.object({ issue_key: z.string(), state: z.string(), updated_at: z.string() }))
      .parse(
        this.db
          .prepare(
            "SELECT issue_key, state, updated_at FROM auto_solve_attempts WHERE instance_id=?",
          )
          .all(invocation.instanceId),
      );

    const excludedKeys = new Set(
      attemptedRows
        .filter(
          (row) =>
            row.state === "active" ||
            row.state === "completed" ||
            row.state === "skipped" ||
            (row.state === "failed" && row.updated_at > cutoffIso),
        )
        .map((row) => row.issue_key),
    );

    const page = this.runner.store.listInbox({
      projectId: invocation.projectId,
      routeId: config.routeId || null,
      search: "",
      severity: "",
      sort: "recent",
      offset: 0,
    });

    const eligible = page.incidents
      .filter((incident) => {
        if (excludedKeys.has(incident.key)) return false;

        if (config.severityFilter === "fatal") return incident.level === "fatal";

        if (config.severityFilter === "error") {
          return incident.level === "error" || incident.level === "fatal";
        }

        return true;
      })
      .sort((a, b) => {
        const aFatal = a.level === "fatal" ? 1 : 0;
        const bFatal = b.level === "fatal" ? 1 : 0;

        if (aFatal !== bFatal) return bFatal - aFatal;

        return b.lastSeen.localeCompare(a.lastSeen);
      });

    const candidate = eligible[0];

    if (!candidate) {
      logs.push("No new eligible Sentry issues found.");

      return stepResult("no-issues");
    }

    const route = routes.find((item) => candidate.matchedRouteIds.includes(item.id)) ?? routes[0]!;

    if (config.deliveryMode !== "local" && !route.githubRepository) {
      return stepFailed(
        `Route "${route.name}" has no GitHub repository configured for PR delivery.`,
      );
    }

    const client = new SentryClient(conn.apiOrigin, conn.apiToken, this.transport);
    const issueSummary = await client.latestEventSummary(route, candidate.id);
    const configuredTarget = config.targetBranch.trim();

    const inspectRef = configuredTarget
      ? configuredTarget.startsWith("origin/") || configuredTarget.startsWith("refs/")
        ? configuredTarget
        : route.baseRef.startsWith("origin/")
          ? `origin/${configuredTarget}`
          : configuredTarget
      : route.baseRef;

    const baseBranch = inspectRef.replace(/^(?:origin\/|refs\/heads\/)/u, "");

    const repo = await this.runner.host.call(
      "inspectRepository",
      {
        repositoryPath: route.repositoryPath,
        baseRef: inspectRef,
        expectedRepository: route.githubRepository,
      },
      { hostId: route.hostId, timeoutMs: 60_000 },
    );

    const runId = "asrun_" + randomUUID().replaceAll("-", "");

    const slug =
      candidate.shortId
        .toLowerCase()
        .replace(/[^a-z0-9-]+/gu, "-")
        .replace(/^-+|-+$/gu, "")
        .slice(0, 40) || candidate.id;

    const branch = `sentry/auto-${slug}-${runId.slice(-6)}`;

    const wt = await this.runner.host.call(
      "worktreePath",
      { pathKey: runId },
      { hostId: route.hostId, timeoutMs: 30_000 },
    );

    const createdWt = await this.runner.host.call(
      "createWorktree",
      {
        sourcePath: repo.repositoryPath,
        path: wt.path,
        branch,
        baseSha: repo.baseSha,
        restore: false,
      },
      { hostId: route.hostId, timeoutMs: 60_000 },
    );

    const now = new Date().toISOString();

    const storedPayload = {
      shortId: candidate.shortId,
      issueUrl: candidate.url,
      worktreePath: createdWt.path,
      branch: createdWt.branch,
      baseBranch,
      baseSha: createdWt.baseSha,
      lastOutcome: "investigating",
      prNumber: 0,
      prUrl: "",
    };

    this.db
      .prepare("INSERT INTO auto_solve_attempts VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(
        runId,
        invocation.instanceId,
        invocation.projectId,
        route.id,
        candidate.key,
        day,
        "active",
        JSON.stringify(storedPayload),
        now,
        now,
      );

    logs.push(`Selected ${candidate.shortId} on route ${route.name} -> worktree ${createdWt.path}`);

    return stepResult("issue-found", {
      runId,
      activeRouteId: route.id,
      issueKey: candidate.key,
      issueId: candidate.id,
      shortId: candidate.shortId,
      issueTitle: candidate.title ?? candidate.culprit ?? candidate.exceptionType,
      issueUrl: candidate.url,
      issueSummary,
      worktreePath: createdWt.path,
      branch: createdWt.branch,
      baseBranch,
      baseSha: createdWt.baseSha,
      githubRepository: route.githubRepository ?? "",
    });
  }

  private async resolveHomeThreadId(instanceId: string): Promise<string | null> {
    try {
      const detail = await this.callSm("sm_instance_inspect", { instanceId }, smInstanceDetail);

      return detail.homeThreadId ?? null;
    } catch {
      return null;
    }
  }

  private async runCreatePr(invocation: AutoSolveInvocation, logs: string[]): Promise<Observation> {
    const config = readConfig(invocation.context);
    const runId = stringField.parse(invocation.context.runId);
    const activeRouteId = stringField.parse(invocation.context.activeRouteId);
    const shortId = stringField.parse(invocation.context.shortId);
    const issueTitle = stringField.parse(invocation.context.issueTitle);
    const issueUrl = stringField.parse(invocation.context.issueUrl);
    const worktreePath = stringField.parse(invocation.context.worktreePath);
    const branch = stringField.parse(invocation.context.branch);
    const baseBranch = stringField.parse(invocation.context.baseBranch);
    const baseSha = stringField.parse(invocation.context.baseSha);
    const commitSha = stringField.parse(invocation.context.commitSha);
    const fixSummary = stringField.parse(invocation.context.fixSummary);
    const reproEnvironment = stringField.default("").parse(invocation.context.reproEnvironment);
    const reproCommand = stringField.parse(invocation.context.reproCommand);
    const rootCause = stringField.parse(invocation.context.rootCause);
    const verificationReport = stringField.default("").parse(invocation.context.verificationReport);
    const reviewSummary = stringField.parse(invocation.context.reviewSummary);
    const githubRepoCtx = stringField.parse(invocation.context.githubRepository);

    const route = this.runner.store.getRoute(activeRouteId);
    const repository = githubRepoCtx || route.githubRepository;

    if (!repository) return stepFailed("GitHub repository is required to open a PR");

    const title = `fix(${shortId}): ${issueTitle || "Resolve Sentry issue"}`.slice(0, 190);

    const reproSection = reproCommand
      ? reproCommand.includes("\n") || reproCommand.includes("`")
        ? `### Reproduction\n${reproCommand}`
        : `### Reproduction\n\`${reproCommand}\``
      : "";

    const rawBody = [
      `Automated fix for Sentry issue [${shortId}](${issueUrl}).`,
      reproEnvironment ? `### Reproduction environment\n${reproEnvironment}` : "",
      reproSection,
      rootCause ? `### Root cause\n${rootCause}` : "",
      fixSummary ? `### Fix summary\n${fixSummary}` : "",
      verificationReport ? `### Before / after verification\n${verificationReport}` : "",
      reviewSummary ? `### Independent review\n${reviewSummary}` : "",
      runMarker(runId),
    ]
      .filter(Boolean)
      .join("\n\n");

    const body = hasRunMarker(rawBody, runId) ? rawBody : `${rawBody}\n\n${runMarker(runId)}`;

    const draft = config.deliveryMode === "draft-pr";

    const published = await this.runner.host.call(
      "autoSolvePublish",
      {
        path: worktreePath,
        repository,
        baseSha,
        head: commitSha,
        branch,
        baseBranch,
        runId,
        title,
        body,
        draft,
        checks: route.checks,
      },
      { hostId: route.hostId, timeoutMs: 300_000 },
    );

    this.updateAttempt(runId, "active", {
      prNumber: published.number,
      prUrl: published.url,
      lastOutcome: "pr-created",
    });

    logs.push(`Opened ${draft ? "draft " : ""}PR #${published.number}: ${published.url}`);

    const homeThreadId = await this.resolveHomeThreadId(invocation.instanceId);

    const ownerUserId = homeThreadId
      ? (this.api.experimental_team?.getThreadOwnerUserId(homeThreadId) ?? null)
      : null;

    const notifyTitle = `${draft ? "Draft PR" : "PR"} #${published.number} ready: ${shortId}`.slice(
      0,
      80,
    );

    const notifyBody = [
      issueTitle || "Sentry issue resolved",
      reproEnvironment ? `Verified in ${reproEnvironment}` : "",
      fixSummary,
      published.url,
    ]
      .filter(Boolean)
      .join(" — ")
      .slice(0, 500);

    const noticeOptions =
      homeThreadId && ownerUserId
        ? { routePath: `/threads/${homeThreadId}`, recipientUserIds: [ownerUserId] }
        : homeThreadId
          ? { routePath: `/threads/${homeThreadId}` }
          : ownerUserId
            ? { recipientUserIds: [ownerUserId] }
            : undefined;

    const receipt = await this.runner.notify(
      `sentry-autosolve-pr-${runId}`,
      notifyTitle,
      notifyBody,
      noticeOptions,
    );

    if (receipt)
      logs.push(
        `Sent Omnyo push notification (${receipt.status}, targets=${receipt.acceptedTargetCount}, id=${receipt.id})`,
      );
    else logs.push("Push notification route unavailable; PR status is retained");

    return stepResult("pr-created", {
      prNumber: published.number,
      prUrl: published.url,
      headSha: published.head,
    });
  }

  private async runMergePr(invocation: AutoSolveInvocation, logs: string[]): Promise<Observation> {
    const config = readConfig(invocation.context);
    const runId = stringField.parse(invocation.context.runId);
    const activeRouteId = stringField.parse(invocation.context.activeRouteId);
    const worktreePath = stringField.parse(invocation.context.worktreePath);
    const branch = stringField.parse(invocation.context.branch);
    const baseBranch = stringField.parse(invocation.context.baseBranch);
    const prNumber = intField.parse(invocation.context.prNumber);
    const headSha = stringField.parse(invocation.context.headSha);
    const githubRepoCtx = stringField.parse(invocation.context.githubRepository);

    const route = this.runner.store.getRoute(activeRouteId);
    const repository = githubRepoCtx || route.githubRepository;

    if (!repository) return stepFailed("GitHub repository is required to auto-merge PR");

    const merged = await this.runner.host.call(
      "autoSolveMerge",
      {
        runId,
        path: worktreePath,
        repository,
        prNumber,
        head: headSha,
        branch,
        baseBranch,
        mergeMethod: config.mergeMethod,
      },
      { hostId: route.hostId, timeoutMs: 120_000 },
    );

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

  private async runTriageSentry(
    invocation: AutoSolveInvocation,
    logs: string[],
  ): Promise<Observation> {
    const conn = await this.connection();

    if (!conn.apiToken) return stepFailed("Sentry auth token is not configured");

    const config = readConfig(invocation.context);
    const runId = stringField.parse(invocation.context.runId);
    const activeRouteId = stringField.parse(invocation.context.activeRouteId);
    const issueId = stringField.parse(invocation.context.issueId);
    const prUrl = stringField.parse(invocation.context.prUrl);
    const mergeCommit = stringField.parse(invocation.context.mergeCommit);
    const fixSummary = stringField.parse(invocation.context.fixSummary);
    const reproCommand = stringField.parse(invocation.context.reproCommand);

    const route = this.runner.store.getRoute(activeRouteId);
    const client = new SentryClient(conn.apiOrigin, conn.apiToken, this.transport);

    const reproEnvironment = stringField.default("").parse(invocation.context.reproEnvironment);
    const verificationReport = stringField.default("").parse(invocation.context.verificationReport);

    const noteLines = [
      `Omnyo Sentry Auto-Solve processed this issue (run ${runId}).`,
      fixSummary ? `Fix: ${fixSummary}` : "",
      reproEnvironment ? `Environment: ${reproEnvironment}` : "",
      reproCommand ? `Reproduction: ${reproCommand}` : "",
      verificationReport ? `Verification: ${verificationReport}` : "",
      prUrl ? `PR: ${prUrl}` : "",
      mergeCommit ? `Merge commit: ${mergeCommit}` : "",
    ].filter(Boolean);

    await client.note(route, issueId, noteLines.join("\n\n"), `auto-solve:${runId}`);

    if (config.sentryTriage === "resolve-next-release") {
      await client.resolveInNextRelease(route, issueId);
    } else if (config.sentryTriage === "resolve") {
      await client.resolve(route, issueId);
    }

    logs.push(`Applied Sentry triage policy "${config.sentryTriage}" on issue ${issueId}`);

    return stepResult("triaged");
  }

  private async runCleanup(invocation: AutoSolveInvocation, logs: string[]): Promise<Observation> {
    const runId = stringField.parse(invocation.context.runId);
    const activeRouteId = stringField.parse(invocation.context.activeRouteId);
    const worktreePath = stringField.parse(invocation.context.worktreePath);
    const branch = stringField.parse(invocation.context.branch);
    const lastOutcome = stringField.parse(invocation.context.lastOutcome);
    const prUrl = stringField.parse(invocation.context.prUrl);

    const succeeded = ["fixed", "pr-created", "merged"].includes(lastOutcome);
    const skipped = ["not-reproducible", "not-actionable", "cannot-fix"].includes(lastOutcome);
    const finalState = succeeded ? "completed" : skipped ? "skipped" : "failed";

    if (runId) {
      this.updateAttempt(runId, finalState, { lastOutcome, prUrl });
    }

    if (worktreePath && branch && activeRouteId) {
      try {
        const route = this.runner.store.getRoute(activeRouteId);
        await this.runner.host.call(
          "autoSolveCleanupWorktree",
          {
            sourcePath: route.repositoryPath,
            path: worktreePath,
            branch,
            forceDiscard: !succeeded,
          },
          { hostId: route.hostId, timeoutMs: 60_000 },
        );
        logs.push(`Cleaned up worktree ${worktreePath} (state=${finalState}).`);
      } catch (error) {
        logs.push(`Cleanup warning: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      logs.push("Nothing to clean up.");
    }

    return stepResult("cleaned");
  }

  private updateAttempt(
    runId: string,
    state: "active" | "completed" | "skipped" | "failed",
    patch: Partial<z.infer<typeof attemptPayloadSchema>>,
  ) {
    if (!runId) return;

    const row = this.db.prepare("SELECT payload FROM auto_solve_attempts WHERE id=?").get(runId);

    if (!row) return;

    const current = attemptPayloadSchema.parse(
      JSON.parse(z.object({ payload: z.string() }).parse(row).payload),
    );

    const next = { ...current, ...patch };
    this.db
      .prepare("UPDATE auto_solve_attempts SET state=?, payload=?, updated_at=? WHERE id=?")
      .run(state, JSON.stringify(next), new Date().toISOString(), runId);
  }

  async signalWebhook(sentryProjectIds: string[]): Promise<void> {
    if (!sentryProjectIds.length) return;

    const idSet = new Set(sentryProjectIds);

    const omnyoProjectIds = [
      ...new Set(
        this.runner.store
          .listRoutes()
          .filter((route) => route.enabled && idSet.has(route.sentryProjectId))
          .map((route) => route.projectId),
      ),
    ];

    for (const projectId of omnyoProjectIds) {
      try {
        const running = await this.callSm(
          "sm_instance_list",
          { projectId, status: "running" },
          z.array(smInstanceSummary),
        );

        for (const inst of running) {
          const catalog = await this.callSm(
            "sm_events_catalog",
            { instanceId: inst.instanceId },
            z.array(smEventEntry),
          );

          const sub = catalog.find(
            (entry) =>
              entry.eventType === "sentry.issue-received" &&
              entry.subscriptionId !== null &&
              entry.epoch !== null,
          );

          if (!sub || !sub.subscriptionId || !sub.epoch) continue;

          const detail = await this.callSm(
            "sm_instance_inspect",
            { instanceId: inst.instanceId },
            smInstanceDetail,
          );

          await this.callSm(
            "sm_instance_signal",
            {
              instanceId: inst.instanceId,
              entryId: detail.entryId,
              subscriptionId: sub.subscriptionId,
              epoch: sub.epoch,
              eventType: "sentry.issue-received",
              requestId: `sentry-wh-${randomUUID()}`,
              sourceId: "sentry-webhook",
              eventId: randomUUID(),
              subject: "sentry",
              payload: { sentryProjectIds },
            },
            z.object({ eventId: id }),
          );
        }
      } catch {
        // State Machines plugin may be disabled or unavailable; ignore cleanly.
      }
    }
  }

  async machines(projectId: string | null): Promise<{
    available: boolean;
    machines: AutoSolveMachineSummary[];
  }> {
    let list: z.infer<typeof smMachineSummary>[];

    try {
      list = await this.callSm("sm_machine_list", { projectId }, z.array(smMachineSummary));
    } catch {
      return { available: false, machines: [] };
    }

    const results: AutoSolveMachineSummary[] = [];

    for (const item of list) {
      try {
        const draft = await this.callSm(
          "sm_machine_draft_get",
          { machineId: item.machineId },
          smDraftView,
        );

        if (!hasAutoSolveCommand(draft.document)) continue;

        const sortedInstances = [...item.instances].sort((a, b) => {
          if (a.lifecycle === "running" && b.lifecycle !== "running") return -1;

          if (b.lifecycle === "running" && a.lifecycle !== "running") return 1;

          return b.updatedAt - a.updatedAt;
        });

        const top = sortedInstances[0];
        let latestAttempt: z.infer<typeof attemptPayloadSchema> | null = null;

        if (top) {
          const row = this.db
            .prepare(
              "SELECT payload FROM auto_solve_attempts WHERE instance_id=? ORDER BY created_at DESC LIMIT 1",
            )
            .get(top.instanceId);

          if (row) {
            latestAttempt = attemptPayloadSchema.parse(
              JSON.parse(z.object({ payload: z.string() }).parse(row).payload),
            );
          }
        }

        results.push({
          machineId: item.machineId,
          projectId: item.projectId,
          name: item.name,
          publishedVersionId: item.latestVersionId,
          config: readConfig(draft.document.initialContext),
          instance: top
            ? {
                instanceId: top.instanceId,
                status: top.lifecycle,
                stateId: top.stateId,
                stateTitle: top.stateTitle,
                updatedAt: top.updatedAt,
                lastOutcome: latestAttempt?.lastOutcome ?? "",
                shortId: latestAttempt?.shortId ?? "",
                prUrl: latestAttempt?.prUrl ?? "",
              }
            : null,
        });
      } catch {
        // Ignore single unreadable machine draft
      }
    }

    return { available: true, machines: results };
  }

  async setup(rawInput: z.infer<typeof autoSolveSetupInputSchema>) {
    const input = autoSolveSetupInputSchema.parse(rawInput);

    const environments = await this.api.sdk.environments.list({ projectId: input.projectId });

    const readyEnvs = environments.filter(
      (item) => item.status === "ready" && !item.managed && item.lifecycle.phase === "active",
    );

    const targetRoute =
      this.enabledRoutes(input.projectId, input.routeId)[0] ??
      (input.routeId
        ? this.runner.store
            .listRoutes()
            .find(
              (routeItem) =>
                routeItem.id === input.routeId && routeItem.projectId === input.projectId,
            )
        : undefined);

    const preferredEnv =
      (targetRoute
        ? (readyEnvs.find(
            (item) =>
              item.hostId === targetRoute.hostId && item.path === targetRoute.repositoryPath,
          ) ?? readyEnvs.find((item) => item.hostId === targetRoute.hostId))
        : undefined) ?? readyEnvs[0];

    let defaultExecution:
      | {
          providerId: string;
          model: string;
          reasoningLevel: string;
          serviceTier?: string;
        }
      | undefined;

    const preferredSolver = this.runner.store.modelDefaults().solver;

    if (preferredEnv) {
      if ((await this.runner.modelAvailable(preferredSolver, preferredEnv.hostId)) === "ready") {
        defaultExecution = preferredSolver;
      } else {
        try {
          const providers = await this.api.sdk.providers.list({
            environmentId: preferredEnv.id,
          });

          const firstProvider = providers.find(
            (item) => item.available && !item.capabilities.interactiveOnly,
          );

          if (firstProvider) {
            const catalog = await this.api.sdk.providers.models({
              environmentId: preferredEnv.id,
              providerId: firstProvider.id,
            });

            const firstModel = catalog.models[0];

            if (firstModel) {
              defaultExecution = {
                providerId: firstProvider.id,
                model: firstModel.id,
                reasoningLevel: firstModel.supportedReasoningEfforts[0]?.reasoningEffort ?? "high",
              };
            }
          }
        } catch {
          // Leave defaultExecution unset; user can select in draft editor
        }
      }
    }

    type CreateAutoSolveMachinePayload = {
      projectId: string;
      name: string;
      description: string;
      template: "sentry-auto-solve";
      environmentId?: string;
      defaultExecution?: typeof defaultExecution;
      checkEveryMs: number;
      initialContext: Record<string, string | number | boolean>;
      requestId: string;
    };

    const createPayload: CreateAutoSolveMachinePayload = {
      projectId: input.projectId,
      name: input.name ?? "Sentry Auto-Solve",
      description:
        "Polls Sentry on a schedule or wakes on webhook, replicates each issue first, solves and reviews it, and keeps local commits, opens PRs, or auto-merges.",
      template: "sentry-auto-solve",
      checkEveryMs: input.checkEveryMs,
      initialContext: {
        deliveryMode: input.deliveryMode,
        targetBranch: input.targetBranch,
        mergeMethod: input.mergeMethod,
        requireReproduction: input.requireReproduction,
        requireReview: input.requireReview,
        sentryTriage: input.sentryTriage,
        severityFilter: input.severityFilter,
        onFailure: input.onFailure,
        dailyLimit: input.dailyLimit,
        routeId: input.routeId,
      },
      requestId: `sentry-auto-setup-${randomUUID()}`,
    };

    if (preferredEnv) createPayload.environmentId = preferredEnv.id;

    if (defaultExecution) createPayload.defaultExecution = defaultExecution;

    const created = await this.callSm(
      "sm_machine_create",
      createPayload,
      z.object({ machineId: id }),
    );

    let instanceId: string | null = null;

    if (input.startNow && preferredEnv && defaultExecution) {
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
          note: "Initial publish from Sentry Auto-Solve setup",
          requestId: `sentry-auto-pub-${randomUUID()}`,
        },
        z.object({ versionId: id }),
      );

      const started = await this.callSm(
        "sm_instance_start",
        {
          machineId: created.machineId,
          versionId: published.versionId,
          environmentId: preferredEnv.id,
          context: draft.document.initialContext,
          home: { kind: "new", title: createPayload.name },
          requestId: `sentry-auto-start-${randomUUID()}`,
        },
        z.object({ instanceId: id }),
      );

      instanceId = started.instanceId;
    }

    return {
      machineId: created.machineId,
      projectId: input.projectId,
      instanceId,
    };
  }

  async checkNow(instanceId: string): Promise<{ signaled: boolean; reason: string | null }> {
    const detail = await this.callSm("sm_instance_inspect", { instanceId }, smInstanceDetail);

    const catalog = await this.callSm("sm_events_catalog", { instanceId }, z.array(smEventEntry));

    const sub = catalog.find(
      (entry) =>
        entry.eventType === "sentry.check-now" &&
        entry.subscriptionId !== null &&
        entry.epoch !== null,
    );

    if (!sub || !sub.subscriptionId || !sub.epoch) {
      return {
        signaled: false,
        reason: `Instance is not currently waiting in Watch Sentry (${detail.stateId})`,
      };
    }

    await this.callSm(
      "sm_instance_signal",
      {
        instanceId,
        entryId: detail.entryId,
        subscriptionId: sub.subscriptionId,
        epoch: sub.epoch,
        eventType: "sentry.check-now",
        requestId: `sentry-check-${randomUUID()}`,
        sourceId: "sentry-ui",
        eventId: randomUUID(),
        subject: "sentry",
        payload: {},
      },
      z.object({ eventId: id }),
    );

    return { signaled: true, reason: null };
  }
}
