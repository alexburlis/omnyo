import { z } from "zod";
import { incidentSchema, routeSchema } from "../contract";
import { sha } from "./contract-fields";
import { SentryClient, SentryFailure } from "./intake";
import { assertRequiredChecks, diagnosticsReleaseSchema } from "./repair-result-contract";
import type { Connection, SentryRunner } from "./runner";
import { assertNever } from "./state-machine";

const leaseMinutes = 24 * 60;

const renewWithinMs = 2 * 60 * 60 * 1000;

export const diagnosticsHoldSchema = z.object({
  runId: z.string(),
  issue: incidentSchema,
  route: routeSchema,
  apiOrigin: z.string(),
  release: diagnosticsReleaseSchema,
  commit: sha,
  state: z.enum(["pending", "paused", "resumed", "interrupted"]),
  until: z.string().nullable(),
  checkedAt: z.number(),
  reason: z.string().nullable(),
});

export type DiagnosticsHold = z.infer<typeof diagnosticsHoldSchema>;

type HoldPhase =
  | { kind: "pending"; reason: string | null }
  | { kind: "paused"; until: string; reason: string | null }
  | { kind: "resumed" }
  | { kind: "interrupted"; reason: string };

function decodeHoldPhase(hold: DiagnosticsHold): HoldPhase {
  switch (hold.state) {
    case "pending":
      return { kind: "pending", reason: hold.reason };
    case "paused":
      if (hold.until) return { kind: "paused", until: hold.until, reason: hold.reason };

      return { kind: "pending", reason: hold.reason };
    case "resumed":
      return { kind: "resumed" };
    case "interrupted":
      return { kind: "interrupted", reason: hold.reason ?? "Diagnostics pause interrupted" };
    default:
      return assertNever(hold.state);
  }
}

function encodeHoldPhase(
  hold: DiagnosticsHold,
  phase: HoldPhase,
  checkedAt: number,
): DiagnosticsHold {
  switch (phase.kind) {
    case "pending":
      return { ...hold, state: "pending", until: null, reason: phase.reason, checkedAt };
    case "paused":
      return { ...hold, state: "paused", until: phase.until, reason: phase.reason, checkedAt };
    case "resumed":
      return { ...hold, state: "resumed", until: null, reason: null, checkedAt };
    case "interrupted":
      return { ...hold, state: "interrupted", until: null, reason: phase.reason, checkedAt };
    default:
      return assertNever(phase);
  }
}

type FlowRunner =
  | { kind: "idle" }
  | { kind: "running"; work: Promise<void> }
  | { kind: "runningQueued"; work: Promise<void> }
  | { kind: "disposing"; work: Promise<void>; done: Promise<void> }
  | { kind: "disposed" };

export class DiagnosticsReleaseFlow {
  private flow: FlowRunner = { kind: "idle" };

  constructor(
    private readonly runner: SentryRunner,
    private readonly connection: () => Promise<Connection>,
    private readonly transport: typeof fetch,
  ) {}

  async begin(threadId: string, projectId: string, key: string) {
    const { store } = this.runner;
    const run = store.ownedThread(threadId);

    if (!run || run.route.projectId !== projectId || store.issueOwner(key)?.id !== run.id)
      throw new Error("This thread does not own the diagnostic issue");
    const issue = [run.incident, ...run.relatedIncidents].find((item) => item.key === key);
    const proposal = run.result;
    const finding = proposal?.issueFindings?.find((item) => item.key === key);
    const verification = run.verification;

    if (
      !issue ||
      !finding?.diagnosticsRelease ||
      finding.outcome !== "blocked" ||
      !["local-ready", "pr-open"].includes(run.state) ||
      proposal?.outcome !== "fix-ready" ||
      proposal.classification !== "Reproduced" ||
      !proposal.commit ||
      !proposal.reproduction ||
      !verification ||
      verification.head !== proposal.commit
    )
      throw new Error(
        "A verified logging regression and an exact diagnostics release are required",
      );

    assertRequiredChecks(run.route, verification);
    const regression = proposal.reproduction;

    if (
      !run.route.checks.some(
        (check) => [check.command, ...check.args].join(" ") === regression.command,
      ) ||
      !finding.evidence.some(
        (path) => regression.evidence.includes(path) && verification.changedFiles.includes(path),
      )
    )
      throw new Error(
        "An executed route check must exercise the committed logging regression for this issue",
      );

    const config = await this.connection();

    if (!config.apiToken || config.resolveFixedIssues === false)
      throw new Error("Sentry triage and write access are required");

    if (!run.route.githubRepository || run.route.environment === "*")
      throw new Error(
        "A diagnostics pause requires an exact repository and deployment environment",
      );

    const live = store.getRoute(run.route.id);

    if (!live.enabled || live.version !== run.route.version || !this.ownsIssue(run.id, issue.key))
      throw new Error(
        "The route or issue ownership changed; the diagnostics pause was not started",
      );

    const prior = store.diagnosticsHold(key);

    if (prior && (prior.state === "pending" || prior.state === "paused") && prior.runId !== run.id)
      throw new Error("A different run owns this issue's diagnostics pause");

    if (prior?.runId === run.id) {
      await this.reconcile();

      return store.diagnosticsHold(key);
    }

    store.saveDiagnosticsHold({
      runId: run.id,
      issue,
      route: run.route,
      apiOrigin: config.apiOrigin,
      release: finding.diagnosticsRelease,
      commit: proposal.commit,
      state: "pending",
      until: null,
      checkedAt: 0,
      reason: null,
    });
    await this.reconcile();

    return store.diagnosticsHold(key);
  }

  private ownsIssue(runId: string, issueKey: string) {
    const { store } = this.runner;
    const run = store.getRun(runId);

    return (
      store.issueOwner(issueKey)?.id === runId &&
      run.state !== "cancelled" &&
      (!run.batchId ||
        !["cancelled", "complete", "stopping", "failed"].includes(
          store.getBatch(run.batchId).state,
        ))
    );
  }

  async reconcile(): Promise<void> {
    switch (this.flow.kind) {
      case "disposed":
        return;
      case "disposing":
        return this.flow.done;
      case "running": {
        const { work } = this.flow;
        this.flow = { kind: "runningQueued", work };

        return work;
      }

      case "runningQueued":
        return this.flow.work;
      case "idle": {
        const work = this.runLoop();
        this.flow = { kind: "running", work };

        return work;
      }

      default:
        return assertNever(this.flow);
    }
  }

  private async runLoop(): Promise<void> {
    try {
      while (true) {
        await this.checkNext();

        if (this.flow.kind === "runningQueued") {
          this.flow = { kind: "running", work: this.flow.work };
          continue;
        }

        if (this.flow.kind === "running") this.flow = { kind: "idle" };

        return;
      }
    } catch (error) {
      if (this.flow.kind === "running" || this.flow.kind === "runningQueued")
        this.flow = { kind: "idle" };
      throw error;
    }
  }

  private async checkNext() {
    const { store } = this.runner;
    const pending = store.activeDiagnosticsHolds(8);

    if (!pending.length) return;
    const config = await this.connection();

    for (const hold of pending) {
      if (this.flow.kind === "disposing" || this.flow.kind === "disposed") return;
      const phase = decodeHoldPhase(hold);
      let nextPhase: HoldPhase;

      try {
        nextPhase = await this.advance(hold, phase, config);
      } catch (error) {
        const reason =
          error instanceof SentryFailure ? error.code : "diagnostics-check-unavailable";

        nextPhase =
          phase.kind === "paused"
            ? { kind: "paused", until: phase.until, reason }
            : phase.kind === "pending"
              ? { kind: "pending", reason }
              : phase;
      }

      store.saveDiagnosticsHold(encodeHoldPhase(hold, nextPhase, Date.now()));
    }

    this.runner.changed();
  }

  private async advance(
    hold: DiagnosticsHold,
    phase: HoldPhase,
    config: Connection,
  ): Promise<HoldPhase> {
    if (phase.kind === "resumed" || phase.kind === "interrupted") return phase;
    const { route, issue } = hold;
    const { store } = this.runner;

    const withReason = (reason: string): HoldPhase =>
      phase.kind === "paused"
        ? { kind: "paused", until: phase.until, reason }
        : { kind: "pending", reason };

    if (!config.apiToken || config.apiOrigin !== hold.apiOrigin)
      return withReason("Sentry access or the original region is unavailable");
    const client = new SentryClient(hold.apiOrigin, config.apiToken, this.transport);
    const current = await client.diagnosticsIssueState(route, issue.id);

    const expectedUnchanged =
      phase.kind === "paused"
        ? current.status === "ignored" && current.until === phase.until
        : current.status === "unresolved" && !current.hasCondition;

    if (!expectedUnchanged)
      return {
        kind: "interrupted",
        reason: "Issue disposition changed outside the diagnostics pause",
      };

    const live = store.getRoute(route.id);

    const allowed =
      config.resolveFixedIssues !== false &&
      live.enabled &&
      live.version === route.version &&
      this.ownsIssue(hold.runId, issue.key);

    if (!allowed) {
      if (phase.kind === "paused")
        await client.setDiagnosticsPause(route, issue.id, null, phase.until);

      return { kind: "interrupted", reason: "The diagnostics pause's route or ownership changed" };
    }

    const releaseState = await client.diagnosticReleaseState(route, hold.release, hold.commit);

    if (releaseState === "identity-unconfirmed")
      return withReason("The release record does not prove the exact project and commit");

    if (releaseState === "shipped") {
      if (phase.kind === "paused")
        await client.setDiagnosticsPause(route, issue.id, null, phase.until);

      return { kind: "resumed" };
    }

    if (phase.kind === "paused" && Date.parse(phase.until) - Date.now() > renewWithinMs)
      return { kind: "paused", until: phase.until, reason: null };

    if (
      store.getRoute(route.id).version !== route.version ||
      !this.ownsIssue(hold.runId, issue.key)
    )
      return withReason("The diagnostics pause's route or ownership changed");

    const currentUntil = phase.kind === "paused" ? phase.until : null;
    const until = await client.setDiagnosticsPause(route, issue.id, leaseMinutes, currentUntil);

    if (!until) throw new SentryFailure("diagnostics-pause-readback-unconfirmed");

    return { kind: "paused", until, reason: null };
  }

  async dispose() {
    switch (this.flow.kind) {
      case "disposed":
        return;
      case "disposing":
        return this.flow.done;
      case "idle":
        this.flow = { kind: "disposed" };

        return;
      case "running":
      case "runningQueued": {
        const { work } = this.flow;

        const done = work.then(
          () => {
            this.flow = { kind: "disposed" };
          },
          () => {
            this.flow = { kind: "disposed" };
          },
        );

        this.flow = { kind: "disposing", work, done };

        return done;
      }

      default:
        return assertNever(this.flow);
    }
  }
}
