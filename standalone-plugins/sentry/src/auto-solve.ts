import { randomUUID } from "node:crypto";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { inboxPageSize, type Incident, type Route } from "../contract";
import { SentryClient } from "./intake";
import { incidentRevisionSchema } from "./incident-lifecycle";
import { publicTitle, scrubPublicText } from "./public-text";
import { runMarker } from "./publication-identity";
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

const teardownSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending"), reason: z.string().nullable(), checkedAt: z.string() }),
  z.object({ status: z.literal("removed"), preservedSha: z.string().nullable() }),
]);

const attemptPayloadSchema = z
  .object({
    shortId: z.string().default(""),
    issueUrl: z.string().default(""),
    worktreePath: z.string().default(""),
    branch: z.string().default(""),
    baseBranch: z.string().default(""),
    baseSha: z.string().default(""),
    routeVersion: z.number().optional(),
    cleanupOwner: z.object({ hostId: id, sourcePath: z.string().min(1) }).optional(),
    teardown: teardownSchema.optional(),
    lastOutcome: z.string().default(""),
    prNumber: z.number().int().nonnegative().default(0),
    prUrl: z.string().default(""),
    issueRevision: incidentRevisionSchema.nullable().default(null),
    fixAvailableAt: z.iso.datetime({ offset: true }).nullable().default(null),
  })
  .passthrough();

// Git can take minutes to unlink a full dependency tree. Allow time for both
// inspections and removal, while keeping lease cancellation live throughout.
const cleanupTimeoutMs = 300_000;

const AUTO_SOLVE_SYNC_FRESHNESS_MS = 3 * 60_000;

// Status, binding, archive, pin and shelf changes can acquire a lease. Treat
// unrecognized notifications as potential lease changes, too.
const nonLeaseThreadChanges = new Set([
  "events-appended",
  "history-rewritten",
  "history-compacted",
  "interactions-changed",
  "title-changed",
  "work-changed",
  "read-state-changed",
  "tabs-changed",
  "terminals-changed",
]);

const cleanupRowSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  route_id: z.string(),
  state: z.enum(["active", "completed", "skipped", "failed", "cancelled"]),
  payload: z.string(),
});

type CleanupRow = z.infer<typeof cleanupRowSchema>;

const smMachineSummary = z.object({
  machineId: id,
  projectId: id,
  name: z.string(),
  latestVersionId: id.nullable(),
  latestVersionNumber: z.number().int().positive().nullable().optional(),
  openAttentionCount: z.number().int().nonnegative().optional(),
  instances: z.array(
    z.object({
      instanceId: id,
      lifecycle: z.enum(["running", "paused", "stopping", "stopped", "completed", "failed"]),
      phase: z
        .enum(["waiting", "queued", "executing", "retry-wait", "needs-person", "uncertain"])
        .nullable()
        .optional(),
      versionNumber: z.number().int().positive().optional(),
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

const smInstanceLifecycleSchema = z.object({
  instanceId: id,
  lifecycle: z.enum(["running", "paused", "stopping", "stopped", "completed", "failed"]),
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

const VITE_HASH_SUFFIX = /-(?=[A-Za-z0-9_-]*[A-Z0-9])[A-Za-z0-9_-]{8}$/;

function cleanSentryCulprit(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();

  if (!trimmed) return "";

  const frameMatch = /^\?\((.+)\)$/.exec(trimmed);
  const inner = (frameMatch?.[1] ?? trimmed).trim();

  if (!inner) return "";

  const pluginAssetMatch = /^api\/v1\/plugin-app-assets\/[^/]+\/(.+)$/.exec(inner);

  if (pluginAssetMatch) {
    const assetName = pluginAssetMatch[1]
      .replace(/\.(?:[cm]?js|map)$/i, "")
      .replace(VITE_HASH_SUFFIX, "")
      .trim();

    return assetName ? `plugin ${assetName} bundle` : "plugin bundle";
  }

  const assetMatch = /^(?:assets|chunks)\/(.+)$/.exec(inner);

  if (assetMatch) {
    return assetMatch[1]
      .replace(/\.(?:[cm]?js|map)$/i, "")
      .replace(VITE_HASH_SUFFIX, "")
      .trim();
  }

  return frameMatch ? inner : trimmed;
}

/** Derives a readable, non-PII issue title from Sentry incident metadata. */
export function formatSentryIssueTitle(
  candidate: Pick<Incident, "title" | "culprit" | "exceptionType">,
): string {
  return (
    cleanSentryCulprit(candidate.title) ||
    cleanSentryCulprit(candidate.culprit) ||
    (candidate.exceptionType ?? "").trim() ||
    "Error"
  );
}

type RpcInput = Parameters<PluginApi["sdk"]["plugins"]["callRpc"]>[0]["input"];

export class SentryAutoSolve {
  private readonly db;
  private readonly inFlightSteps = new Map<
    string,
    { invocation: AutoSolveInvocation; work: Promise<Observation> }
  >();

  private readonly inFlightCleanup = new Map<string, Promise<string | null>>();
  private activeCleanupScan: Promise<void> | null = null;
  private activeAttemptCursor = "";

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
    signal?: AbortSignal,
  ): Promise<Result> {
    const envSchema = z.discriminatedUnion("ok", [
      z.object({ ok: z.literal(true), value: schema }),
      z.object({ ok: z.literal(false), error: z.object({ code: id, message: z.string() }) }),
    ]);

    const request = { pluginId: "state-machines", method, input, outputSchema: envSchema };

    const res = envSchema.parse(
      await this.api.sdk.plugins.callRpc(signal ? { ...request, signal } : request),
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

  private dailyAttemptBudget(instanceId: string, day: string, dailyLimit: number) {
    const counts = z
      .object({ counted: z.number(), failed: z.number() })
      .parse(
        this.db
          .prepare(
            "SELECT COALESCE(SUM(CASE WHEN state IN ('active','completed','skipped') THEN 1 ELSE 0 END), 0) AS counted, COALESCE(SUM(CASE WHEN state='failed' THEN 1 ELSE 0 END), 0) AS failed FROM auto_solve_attempts WHERE instance_id=? AND day=?",
          )
          .get(instanceId, day),
      );

    const failedCap = Math.max(dailyLimit * 2, 10);

    return {
      allowed: counts.counted < dailyLimit && counts.failed < failedCap,
      used: counts.counted,
      failedToday: counts.failed,
      failedCap,
    };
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
      const route = routes.find((item) => item.id === activeRouteId);
      const repo = route?.githubRepository;

      if (!repo || (repoFromCtx && repoFromCtx !== repo)) return { allowed: false };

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

      if (
        !routes.some(
          (route) =>
            route.id === invocation.context.activeRouteId &&
            route.githubRepository === repo &&
            this.runner.publicationProvider(route) !== "github-app",
        )
      )
        return { allowed: false };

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
        scrubPublicText(log),
        new Date().toISOString(),
      );

    return observation;
  }

  private savedStep(invocation: AutoSolveInvocation) {
    const row = this.db
      .prepare(
        "SELECT payload, log, instance_id, operation FROM auto_solve_steps WHERE attempt_id=?",
      )
      .get(invocation.attemptId);

    if (!row) return null;

    const parsed = z
      .object({
        payload: z.string(),
        log: z.string(),
        instance_id: z.string(),
        operation: z.string(),
      })
      .parse(row);

    if (parsed.instance_id !== invocation.instanceId || parsed.operation !== invocation.operation)
      throw new Error("Attempt belongs to a different workflow step");

    const observation = workflowObservationSchema.parse(JSON.parse(parsed.payload));
    const runId = stringField.parse(invocation.context.runId);

    if (
      invocation.operation === "cleanup" &&
      runId &&
      observation.result?.type === "result" &&
      observation.result.outcome === "cleaned"
    ) {
      const current = this.db
        .prepare(
          "SELECT id,project_id,route_id,state,payload FROM auto_solve_attempts WHERE id=? AND instance_id=? AND project_id=?",
        )
        .get(runId, invocation.instanceId, invocation.projectId);

      if (!current) return null;

      const attempt = attemptPayloadSchema.parse(
        JSON.parse(cleanupRowSchema.parse(current).payload),
      );

      if ((attempt.worktreePath || attempt.branch) && attempt.teardown?.status !== "removed")
        return null;
    }

    return { observation, log: parsed.log };
  }

  async start(invocation: AutoSolveInvocation): Promise<Observation> {
    const active = this.inFlightSteps.get(invocation.attemptId);

    if (active) {
      if (
        active.invocation.instanceId !== invocation.instanceId ||
        active.invocation.operation !== invocation.operation
      )
        throw new Error("Attempt belongs to a different workflow step");

      return active.work;
    }

    const work = this.performStart(invocation);
    this.inFlightSteps.set(invocation.attemptId, { invocation, work });

    try {
      return await work;
    } finally {
      this.inFlightSteps.delete(invocation.attemptId);
    }
  }

  private async performStart(invocation: AutoSolveInvocation): Promise<Observation> {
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
      const reason = scrubPublicText(error instanceof Error ? error.message : String(error));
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

    const runId = stringField.parse(invocation.context.runId);

    if (runId) {
      const owned = this.db
        .prepare(
          "SELECT id FROM auto_solve_attempts WHERE id=? AND instance_id=? AND state='active'",
        )
        .get(runId, invocation.instanceId);

      if (owned) this.updateAttempt(runId, "cancelled", { lastOutcome: "cancelled" });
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

  log(invocation: AutoSolveInvocation, cursor: number, limit: number) {
    const existing = this.savedStep(invocation);
    const full = scrubPublicText(existing?.log ?? "");
    const text = full.slice(cursor, cursor + limit);
    const nextCursor = cursor + text.length;

    return {
      text,
      nextCursor,
      truncated: nextCursor < full.length,
    };
  }

  private async reconcileStaleActiveAttempts(
    currentInstanceId: string | null,
    logs: string[],
    signal?: AbortSignal,
  ): Promise<void> {
    const activeRows = z
      .array(
        z.object({
          id: z.string(),
          instance_id: z.string(),
          payload: z.string(),
        }),
      )
      .parse(
        currentInstanceId !== null
          ? this.db
              .prepare(
                "SELECT id,instance_id,payload FROM auto_solve_attempts WHERE state='active'",
              )
              .all()
          : this.db
              .prepare(
                "SELECT id,instance_id,payload FROM auto_solve_attempts WHERE state='active' AND id>? ORDER BY id LIMIT 4",
              )
              .all(this.activeAttemptCursor),
      );

    if (currentInstanceId === null)
      this.activeAttemptCursor = activeRows.length === 4 ? (activeRows.at(-1)?.id ?? "") : "";

    for (const row of activeRows) {
      if (row.instance_id === currentInstanceId || signal?.aborted) continue;

      try {
        const inspected = await this.callSm(
          "sm_instance_inspect",
          { instanceId: row.instance_id },
          smInstanceLifecycleSchema,
          signal,
        );

        if (
          inspected.lifecycle === "stopped" ||
          inspected.lifecycle === "failed" ||
          inspected.lifecycle === "completed"
        ) {
          const parsedPayload = attemptPayloadSchema.safeParse(JSON.parse(row.payload));
          const existingOutcome = parsedPayload.success ? parsedPayload.data.lastOutcome : "";

          if (
            !this.db
              .prepare("SELECT id FROM auto_solve_attempts WHERE id=? AND state='active'")
              .get(row.id)
          )
            continue;
          this.updateAttempt(
            row.id,
            inspected.lifecycle === "completed" ? "completed" : "cancelled",
            { lastOutcome: existingOutcome || `instance-${inspected.lifecycle}` },
          );
          logs.push(
            `Reconciled stale active attempt ${row.id} (${row.instance_id} is ${inspected.lifecycle}).`,
          );
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        if (
          message.startsWith("NOT_FOUND:") &&
          this.db
            .prepare("SELECT id FROM auto_solve_attempts WHERE id=? AND state='active'")
            .get(row.id)
        ) {
          this.updateAttempt(row.id, "cancelled", { lastOutcome: "instance-missing" });
          logs.push(`Reconciled stale active attempt ${row.id} (${row.instance_id} not found).`);
        }
      }
    }
  }

  private async runCheckIssues(
    invocation: AutoSolveInvocation,
    logs: string[],
  ): Promise<Observation> {
    const conn = await this.connection();

    if (!conn.apiToken) return stepFailed("Sentry auth token is not configured");

    await this.reconcileStaleActiveAttempts(invocation.instanceId, logs);

    const config = readConfig(invocation.context);
    const routes = this.enabledRoutes(invocation.projectId, config.routeId);

    if (!routes.length) {
      logs.push("No enabled Sentry routes match this project/filter.");

      return stepResult("no-issues");
    }

    const day = new Date().toISOString().slice(0, 10);
    const budget = this.dailyAttemptBudget(invocation.instanceId, day, config.dailyLimit);

    if (!budget.allowed) {
      logs.push(
        budget.used >= config.dailyLimit
          ? `Daily attempt limit reached (${budget.used}/${config.dailyLimit}).`
          : `Daily failure safety cap reached (${budget.failedToday}/${budget.failedCap}).`,
      );

      return stepResult("no-issues");
    }

    const nowMs = Date.now();
    const watchedRoutes = routes.filter((item) => item.watch);
    const forceSync = invocation.context.forceSync === true;

    if (forceSync && watchedRoutes.length > 0) {
      await this.runner.sync(
        false,
        watchedRoutes.map((item) => item.id),
      );
    } else if (watchedRoutes.length > 0) {
      const coldRouteIds: string[] = [];
      const staleRouteIds: string[] = [];

      for (const route of watchedRoutes) {
        const state = this.runner.store.sync(route.id);

        if (state.retryAt !== null && nowMs < state.retryAt) continue;

        const completedMs = state.completedAt ? Date.parse(state.completedAt) : Number.NaN;

        if (!Number.isFinite(completedMs)) {
          coldRouteIds.push(route.id);
        } else if (nowMs - completedMs >= AUTO_SOLVE_SYNC_FRESHNESS_MS) {
          staleRouteIds.push(route.id);
        }
      }

      if (coldRouteIds.length > 0) {
        void this.runner.sync(false, coldRouteIds).catch(() => {
          this.api.log.warn("Sentry cold sync failed; retrying after backoff.");
        });
      } else if (staleRouteIds.length > 0) {
        void this.runner.sync(false, staleRouteIds).catch(() => {
          this.api.log.warn("Sentry background sync failed; using the last known inbox.");
        });
      }
    }

    const eligible: Incident[] = [];

    for (let offset = 0; ; offset += inboxPageSize) {
      const page = this.runner.store.listInbox({
        projectId: invocation.projectId,
        routeId: config.routeId || null,
        search: "",
        severity: "",
        sort: "recent",
        offset,
      });

      eligible.push(
        ...page.incidents.filter((incident) => {
          if (!routes.some((route) => incident.matchedRouteIds.includes(route.id))) return false;

          if (!this.runner.store.automaticIssueAvailable(incident)) return false;

          if (config.severityFilter === "fatal") return incident.level === "fatal";

          if (config.severityFilter === "error")
            return incident.level === "error" || incident.level === "fatal";

          return true;
        }),
      );

      if (offset + inboxPageSize >= page.total) break;
    }

    eligible.sort((a, b) => {
      const aFatal = a.level === "fatal" ? 1 : 0;
      const bFatal = b.level === "fatal" ? 1 : 0;

      if (aFatal !== bFatal) return bFatal - aFatal;

      return Date.parse(b.lastSeen) - Date.parse(a.lastSeen);
    });

    const candidate = eligible[0];

    if (!candidate) {
      logs.push("No new eligible Sentry issues found.");

      return stepResult("no-issues");
    }

    const route = routes.find((item) => candidate.matchedRouteIds.includes(item.id));

    if (!route) return stepFailed("The incident has no matching enabled route");

    if (config.deliveryMode !== "local" && !route.githubRepository) {
      return stepFailed(
        `Route "${route.name}" has no GitHub repository configured for PR delivery.`,
      );
    }

    const runId = "asrun_" + randomUUID().replaceAll("-", "");
    const now = new Date().toISOString();

    const reserved = this.db.transaction(() => {
      const currentRoute = this.runner.store.getRoute(route.id);

      if (!currentRoute.enabled || currentRoute.version !== route.version) return false;

      if (!this.runner.store.automaticIssueAvailable(candidate)) return false;

      if (!this.dailyAttemptBudget(invocation.instanceId, day, config.dailyLimit).allowed) {
        return false;
      }

      this.db.prepare("INSERT INTO auto_solve_attempts VALUES (?,?,?,?,?,?,?,?,?,?)").run(
        runId,
        invocation.instanceId,
        invocation.projectId,
        route.id,
        candidate.key,
        day,
        "active",
        JSON.stringify({
          shortId: candidate.shortId,
          issueUrl: candidate.url,
          issueRevision: incidentRevisionSchema.parse(candidate),
          routeVersion: route.version,
          deliveryMode: config.deliveryMode,
          lastOutcome: "preparing",
        }),
        now,
        now,
      );

      return true;
    })();

    if (!reserved) return stepResult("no-issues");

    const client = new SentryClient(conn.apiOrigin, conn.apiToken, this.transport);
    const configuredTarget = config.targetBranch.trim();

    const inspectRef = configuredTarget
      ? configuredTarget.startsWith("origin/") || configuredTarget.startsWith("refs/")
        ? configuredTarget
        : route.baseRef.startsWith("origin/")
          ? `origin/${configuredTarget}`
          : configuredTarget
      : route.baseRef;

    const baseBranch = inspectRef.replace(/^(?:origin\/|refs\/heads\/)/u, "");

    let prepared;

    try {
      prepared = await Promise.all([
        client.latestEventSummary(route, candidate.id),
        this.runner.inspectRepository(
          route.hostId,
          {
            repositoryPath: route.repositoryPath,
            baseRef: inspectRef,
            expectedRepository: route.githubRepository,
          },
          { timeoutMs: 60_000 },
        ),
        this.runner.host.call(
          "worktreePath",
          { pathKey: runId },
          { hostId: route.hostId, timeoutMs: 30_000 },
        ),
      ]);
    } catch (error) {
      this.updateAttempt(runId, "failed", { lastOutcome: "preflight-failed" });
      throw error;
    }

    const [issueSummary, repo, wt] = prepared;

    const slug =
      candidate.shortId
        .toLowerCase()
        .replace(/[^a-z0-9-]+/gu, "-")
        .replace(/^-+|-+$/gu, "")
        .slice(0, 40) || candidate.id;

    const branch = `sentry/auto-${slug}-${runId.slice(-6)}`;

    this.updateAttempt(runId, "active", {
      worktreePath: wt.path,
      branch,
      baseBranch,
      baseSha: repo.baseSha,
      cleanupOwner: { hostId: route.hostId, sourcePath: repo.repositoryPath },
    });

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

    this.updateAttempt(runId, "active", {
      worktreePath: createdWt.path,
      branch: createdWt.branch,
      baseBranch,
      baseSha: createdWt.baseSha,
      lastOutcome: "investigating",
      prNumber: 0,
      prUrl: "",
    });

    logs.push(`Selected ${candidate.shortId} on route ${route.name} -> worktree ${createdWt.path}`);

    return stepResult("issue-found", {
      runId,
      activeRouteId: route.id,
      issueKey: candidate.key,
      issueId: candidate.id,
      shortId: candidate.shortId,
      issueTitle: formatSentryIssueTitle(candidate),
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

  private publicationAttempt(invocation: AutoSolveInvocation, runId: string, route: Route) {
    const row = this.db
      .prepare(
        "SELECT payload FROM auto_solve_attempts WHERE id=? AND instance_id=? AND project_id=? AND route_id=? AND state='active'",
      )
      .get(runId, invocation.instanceId, invocation.projectId, route.id);

    if (!row) throw new Error("The workflow does not own an active publication attempt");

    const attempt = attemptPayloadSchema.parse(
      JSON.parse(z.object({ payload: z.string() }).parse(row).payload),
    );

    if (
      attempt.worktreePath !== invocation.context.worktreePath ||
      attempt.branch !== invocation.context.branch ||
      attempt.baseBranch !== invocation.context.baseBranch ||
      (attempt.routeVersion !== undefined && attempt.routeVersion !== route.version)
    )
      throw new Error("The publication target differs from the owned attempt");

    return attempt;
  }

  private async runCreatePr(invocation: AutoSolveInvocation, logs: string[]): Promise<Observation> {
    const config = readConfig(invocation.context);
    const runId = stringField.parse(invocation.context.runId);
    const activeRouteId = stringField.parse(invocation.context.activeRouteId);
    const issueTitle = stringField.parse(invocation.context.issueTitle);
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

    if (
      !route.enabled ||
      route.projectId !== invocation.projectId ||
      (githubRepoCtx && githubRepoCtx !== route.githubRepository)
    )
      return stepFailed("The configured publication route has changed");
    const repository = route.githubRepository;

    if (!repository || config.deliveryMode === "local")
      return stepFailed("PR delivery is not enabled");

    const attempt = this.publicationAttempt(invocation, runId, route);

    if (
      attempt.baseSha !== baseSha ||
      (attempt.deliveryMode !== undefined && attempt.deliveryMode !== config.deliveryMode)
    )
      return stepFailed("Publication differs from the admitted revision or delivery policy");

    const { shortId, issueUrl } = attempt;
    const title = publicTitle(`fix(${shortId}): ${issueTitle || "Resolve Sentry issue"}`);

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
    ]
      .filter(Boolean)
      .join("\n\n");

    const body = `${scrubPublicText(rawBody)}\n\n${runMarker(runId)}`;

    const draft =
      this.runner.publicationProvider(route) === "github-app" || config.deliveryMode === "draft-pr";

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
        publisher: this.runner.publicationProvider(route),
        checks: route.checks,
      },
      { hostId: route.hostId, timeoutMs: 300_000 },
    );

    this.updateAttempt(runId, "active", {
      prNumber: published.number,
      prHead: published.head,
      fixAvailableAt: attempt.fixAvailableAt ?? new Date().toISOString(),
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
      publicTitle(notifyTitle),
      scrubPublicText(notifyBody),
      noticeOptions,
    );

    if (receipt)
      logs.push(
        `Sent Omnyo push notification (${receipt.status}, target count ${receipt.acceptedTargetCount})`,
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

    if (
      !route.enabled ||
      route.projectId !== invocation.projectId ||
      (githubRepoCtx && githubRepoCtx !== route.githubRepository)
    )
      return stepFailed("The configured publication route has changed");
    const repository = route.githubRepository;

    if (
      !repository ||
      this.runner.publicationProvider(route) === "github-app" ||
      config.deliveryMode !== "pr-auto-merge"
    )
      return stepFailed("Automatic merge is not authorized for this publisher");

    const attempt = this.publicationAttempt(invocation, runId, route);

    if (
      attempt.prNumber !== prNumber ||
      (attempt.prHead !== undefined && attempt.prHead !== headSha) ||
      (attempt.deliveryMode !== undefined && attempt.deliveryMode !== config.deliveryMode)
    )
      return stepFailed("Merge differs from the admitted pull request or delivery policy");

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

  private async workspaceLeasePaths(hostId: string, branch: string, signal: AbortSignal) {
    const seen = new Set<string>();
    const paths = new Set<string>();

    for (let offset = 0; ; offset += 100) {
      signal.throwIfAborted();
      const page = await this.api.sdk.environments.list({ hostId, limit: 100, offset, signal });

      for (const environment of page) {
        if (seen.has(environment.id)) throw new Error("Workspace lease inventory changed");
        seen.add(environment.id);

        if (environment.path) paths.add(environment.path);
      }

      if (page.length < 100) break;
    }

    for (const archived of [false, true]) {
      const threads = new Set<string>();

      for (let offset = 0; ; offset += 200) {
        signal.throwIfAborted();

        const page = await this.api.sdk.threads.list({
          hostId,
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

    return paths;
  }

  private recordTeardown(id: string, teardown: z.infer<typeof teardownSchema>) {
    // Cleanup retries do not reset the solve result's retry or deduplication window.
    this.db
      .prepare(
        "UPDATE auto_solve_attempts SET payload=json_set(payload,'$.teardown',json(?)) WHERE id=?",
      )
      .run(JSON.stringify(teardown), id);
  }

  private settleCleanup(row: CleanupRow): Promise<string | null> {
    const existing = this.inFlightCleanup.get(row.id);

    if (existing) return existing;

    const pending = this.removeOwnedCheckout(row).finally(() => {
      this.inFlightCleanup.delete(row.id);
    });

    this.inFlightCleanup.set(row.id, pending);

    return pending;
  }

  private async removeOwnedCheckout(row: CleanupRow): Promise<string | null> {
    const current = cleanupRowSchema.parse(
      this.db
        .prepare("SELECT id,project_id,route_id,state,payload FROM auto_solve_attempts WHERE id=?")
        .get(row.id),
    );

    const payload = attemptPayloadSchema.parse(JSON.parse(current.payload));

    if (payload.teardown?.status === "removed") return null;

    if (!payload.worktreePath && !payload.branch) return null;

    const checkedAt = new Date().toISOString();
    this.recordTeardown(row.id, {
      status: "pending",
      reason: payload.teardown?.reason ?? null,
      checkedAt,
    });

    try {
      if (!payload.worktreePath || !payload.branch || !payload.baseSha)
        throw new Error("The recorded checkout identity is incomplete");

      let target = payload.cleanupOwner;

      if (!target) {
        const route = this.runner.store.getRoute(row.route_id);

        if (route.projectId !== row.project_id || route.version !== payload.routeVersion)
          throw new Error("The legacy checkout route changed before its owner could be verified");

        target = { hostId: route.hostId, sourcePath: route.repositoryPath };
      }

      const { hostId } = target;
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(cleanupTimeoutMs)]);
      let protectedPaths: ReadonlySet<string> | undefined;

      const stopCleanup = () =>
        controller.abort(new Error("Workspace leases changed during cleanup"));

      const unsubscribe = this.api.sdk.subscribe({
        event: "environment:changed",
        callback: ({ changes }) => {
          // Environment notifications have no path. Only ignore changes that
          // cannot bind a new workspace or change its identity.
          if (
            !changes.length ||
            changes.some(
              (kind) => kind !== "work-status-changed" && kind !== "thread-storage-changed",
            )
          )
            stopCleanup();
        },
      });

      let unsubscribeThreads: (() => void) | undefined;

      try {
        unsubscribeThreads = this.api.sdk.subscribe({
          event: "thread:changed",
          callback: ({ changes, metadata }) => {
            if (changes.length && changes.every((kind) => nonLeaseThreadChanges.has(kind))) return;

            // The host checks these exact paths, including aliases and descendants.
            // A new or unknown binding must invalidate the in-flight check.
            const entry = metadata?.listEntry;

            if (entry?.environmentHostId && entry.environmentHostId !== hostId) return;

            if (
              entry?.environmentHostId === hostId &&
              entry.environmentBranchName !== payload.branch &&
              entry.environmentPath &&
              protectedPaths?.has(entry.environmentPath)
            )
              return;
            stopCleanup();
          },
        });

        protectedPaths = await this.workspaceLeasePaths(hostId, payload.branch, signal);
        signal.throwIfAborted();

        const removed = await this.runner.host.call(
          "autoSolveCleanupWorktree",
          {
            sourcePath: target.sourcePath,
            path: payload.worktreePath,
            branch: payload.branch,
            baseSha: payload.baseSha,
            runId: row.id,
            protectedPaths: [...protectedPaths],
          },
          { hostId, timeoutMs: cleanupTimeoutMs, signal },
        );

        this.recordTeardown(row.id, { status: "removed", preservedSha: removed.preservedSha });

        return null;
      } finally {
        unsubscribeThreads?.();
        unsubscribe();
      }
    } catch (error) {
      const reason = scrubPublicText(error instanceof Error ? error.message : String(error)).slice(
        0,
        400,
      );

      if (reason !== payload.teardown?.reason)
        this.api.log.warn("Sentry worktree cleanup pending for " + row.id + ": " + reason);
      this.recordTeardown(row.id, { status: "pending", reason, checkedAt });

      return reason;
    }
  }

  async reconcileCleanup(): Promise<void> {
    if (this.activeCleanupScan) return this.activeCleanupScan;

    const pending = this.reconcileCleanupBatch().finally(() => {
      this.activeCleanupScan = null;
    });

    this.activeCleanupScan = pending;
    await pending;
  }

  private async reconcileCleanupBatch() {
    await this.reconcileStaleActiveAttempts(null, [], AbortSignal.timeout(3_000));

    // Reuse the normal plugin reconcile cycle. Old terminal states are not receipts.
    const rows = z.array(cleanupRowSchema).parse(
      this.db
        .prepare(
          `SELECT id,project_id,route_id,state,payload FROM auto_solve_attempts
       WHERE state <> 'active'
         AND (NULLIF(json_extract(payload,'$.worktreePath'),'') IS NOT NULL
           OR NULLIF(json_extract(payload,'$.branch'),'') IS NOT NULL)
         AND COALESCE(json_extract(payload,'$.teardown.status'),'pending') = 'pending'
       ORDER BY COALESCE(json_extract(payload,'$.teardown.checkedAt'),''),id LIMIT 5`,
        )
        .all(),
    );

    for (const row of rows) await this.settleCleanup(row);
  }

  private async runCleanup(invocation: AutoSolveInvocation, logs: string[]): Promise<Observation> {
    const runId = stringField.parse(invocation.context.runId);
    const activeRouteId = stringField.parse(invocation.context.activeRouteId);
    const worktreePath = stringField.parse(invocation.context.worktreePath);
    const branch = stringField.parse(invocation.context.branch);

    if (!runId) {
      if (worktreePath || branch) return stepFailed("Cleanup requires an owned attempt");

      return stepResult("cleaned");
    }

    const record = this.db
      .prepare(
        "SELECT id,project_id,route_id,state,payload FROM auto_solve_attempts WHERE id=? AND instance_id=? AND project_id=?",
      )
      .get(runId, invocation.instanceId, invocation.projectId);

    if (!record) return stepFailed("The workflow does not own this cleanup attempt");
    const row = cleanupRowSchema.parse(record);
    const payload = attemptPayloadSchema.parse(JSON.parse(row.payload));

    if (
      (activeRouteId && activeRouteId !== row.route_id) ||
      (worktreePath && worktreePath !== payload.worktreePath) ||
      (branch && branch !== payload.branch)
    )
      return stepFailed("The cleanup target differs from the owned attempt");

    if (row.state === "active") {
      const lastOutcome = stringField.parse(invocation.context.lastOutcome);
      const prUrl = stringField.parse(invocation.context.prUrl);
      const succeeded = ["fixed", "pr-created", "merged"].includes(lastOutcome);
      const skipped = ["not-reproducible", "not-actionable", "cannot-fix"].includes(lastOutcome);
      row.state = succeeded ? "completed" : skipped ? "skipped" : "failed";
      // The persisted checkout identity makes a terminal attempt pending until the host proves removal.
      this.updateAttempt(runId, row.state, { lastOutcome, prUrl });
    }

    const reason = await this.settleCleanup(row);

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

  private updateAttempt(
    runId: string,
    state: "active" | "completed" | "skipped" | "failed" | "cancelled",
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

        let instanceSummary: AutoSolveMachineSummary["instance"] = null;

        if (top) {
          instanceSummary = {
            instanceId: top.instanceId,
            status: top.lifecycle,
            stateId: top.stateId,
            stateTitle: top.stateTitle,
            updatedAt: top.updatedAt,
            lastOutcome: latestAttempt?.lastOutcome ?? "",
            shortId: latestAttempt?.shortId ?? "",
            prUrl: latestAttempt?.prUrl ?? "",
          };

          if (top.phase !== undefined) instanceSummary.phase = top.phase;

          if (top.versionNumber !== undefined) instanceSummary.versionNumber = top.versionNumber;
        }

        const machineSummary: AutoSolveMachineSummary = {
          machineId: item.machineId,
          projectId: item.projectId,
          name: item.name,
          publishedVersionId: item.latestVersionId,
          config: readConfig(draft.document.initialContext),
          instance: instanceSummary,
        };

        if (item.latestVersionNumber !== undefined) {
          machineSummary.latestVersionNumber = item.latestVersionNumber;
        }

        if (item.openAttentionCount !== undefined) {
          machineSummary.openAttentionCount = item.openAttentionCount;
        }

        results.push(machineSummary);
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

            const preferred = catalog.models.find((model) => model.isDefault) ?? catalog.models[0];

            if (!catalog.modelLoadError && preferred) {
              defaultExecution = {
                providerId: firstProvider.id,
                model: preferred.id,
                reasoningLevel: preferred.defaultReasoningEffort,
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
