import type {
  Completion,
  Incident,
  ModelSelection,
  ProjectBatch,
  Publication,
  Route,
  Run,
  Verification,
} from "../contract";
import { assertNever } from "./state-machine";

const activeRunStates = {
  queued: true,
  preparing: true,
  investigating: true,
  verifying: true,
  publishing: true,
  "local-ready": false,
  "pr-open": false,
  "no-fix": false,
  "needs-evidence": false,
  failed: false,
  cancelled: false,
} satisfies Record<Run["state"], boolean>;

export function isActiveRun(state: Run["state"]): boolean {
  return activeRunStates[state];
}

export type RunPhase =
  | {
      kind: "queued";
      manual: boolean;
      manualStartRequestedAt: string | null;
      reason: string | null;
    }
  | { kind: "preflight"; reason: string | null }
  | { kind: "spawn-uncertain"; spawnRequestedAt: string; reason: string | null }
  | {
      kind: "investigating";
      threadId: string | null;
      environmentId: string | null;
      reason: string | null;
      reportRequests: number;
      lastTurnSeq: number | null;
      result: Completion | null;
    }
  | {
      kind: "interrupted";
      threadId: string | null;
      interruptedAt: string;
      reason: string | null;
      reportRequests: number;
      lastTurnSeq: number | null;
    }
  | {
      kind: "verifying";
      threadId: string | null;
      result: Completion | null;
      verification: Verification | null;
    }
  | {
      kind: "publishing";
      threadId: string | null;
      result: Completion | null;
      verification: Verification | null;
      publishAttemptedAt: string | null;
    }
  | { kind: "local-ready"; result: Completion | null; verification: Verification | null }
  | {
      kind: "pr-open";
      result: Completion | null;
      verification: Verification | null;
      publication: Publication | null;
    }
  | { kind: "no-fix"; result: Completion | null; reason: string | null }
  | { kind: "needs-evidence"; result: Completion | null; reason: string | null }
  | { kind: "failed"; reason: string | null; lastTurnSeq: number | null }
  | { kind: "cancelled"; reason: string | null };

export function decodeRunPhase(run: Run): RunPhase {
  switch (run.state) {
    case "queued":
      return {
        kind: "queued",
        manual: run.manual,
        manualStartRequestedAt: run.manualStartRequestedAt,
        reason: run.reason,
      };
    case "preparing":
      if (run.threadId)
        return {
          kind: "investigating",
          threadId: run.threadId,
          environmentId: run.environmentId,
          reason: run.reason,
          reportRequests: run.reportRequests,
          lastTurnSeq: run.lastTurnSeq,
          result: run.result,
        };

      if (run.spawnRequestedAt)
        return {
          kind: "spawn-uncertain",
          spawnRequestedAt: run.spawnRequestedAt,
          reason: run.reason,
        };

      return { kind: "preflight", reason: run.reason };
    case "investigating":
      if (run.interruptedAt)
        return {
          kind: "interrupted",
          threadId: run.threadId,
          interruptedAt: run.interruptedAt,
          reason: run.reason,
          reportRequests: run.reportRequests,
          lastTurnSeq: run.lastTurnSeq,
        };

      return {
        kind: "investigating",
        threadId: run.threadId,
        environmentId: run.environmentId,
        reason: run.reason,
        reportRequests: run.reportRequests,
        lastTurnSeq: run.lastTurnSeq,
        result: run.result,
      };
    case "verifying":
      return {
        kind: "verifying",
        threadId: run.threadId,
        result: run.result,
        verification: run.verification,
      };
    case "publishing":
      return {
        kind: "publishing",
        threadId: run.threadId,
        result: run.result,
        verification: run.verification,
        publishAttemptedAt: run.publishAttemptedAt,
      };
    case "local-ready":
      return { kind: "local-ready", result: run.result, verification: run.verification };
    case "pr-open":
      return {
        kind: "pr-open",
        result: run.result,
        verification: run.verification,
        publication: run.publication,
      };
    case "no-fix":
      return { kind: "no-fix", result: run.result, reason: run.reason };
    case "needs-evidence":
      return { kind: "needs-evidence", result: run.result, reason: run.reason };
    case "failed":
      return { kind: "failed", reason: run.reason, lastTurnSeq: run.lastTurnSeq };
    case "cancelled":
      return { kind: "cancelled", reason: run.reason };
    default:
      return assertNever(run.state);
  }
}

export type RunEvent =
  | { type: "run.markedManual"; clearReason?: boolean }
  | { type: "run.startRequested"; requestedAt: string }
  | { type: "run.replacedByRoute"; reason: string }
  | { type: "run.claimed" }
  | { type: "run.reclaimed" }
  | { type: "run.modelSelected"; model: ModelSelection }
  | {
      type: "package.attached";
      batchId: string;
      relatedIncidents: Incident[];
      packageTitle: string;
      model: ModelSelection;
      packageHandoff: string;
    }
  | { type: "spawn.requested"; spawnRequestedAt: string; model: ModelSelection }
  | { type: "preflight.failed"; reason: string }
  | { type: "preflight.interrupted"; reason: string }
  | { type: "thread.bound"; threadId: string; environmentId: string | null }
  | { type: "environment.attached"; environmentId: string }
  | {
      type: "worktree.configured";
      worktreePath: string;
      branch: string;
      baseSha: string;
      environmentKey: string;
    }
  | { type: "worktree.restored"; worktreePath: string; environmentKey: string }
  | { type: "worktree.preserved"; preservedSha: string }
  | { type: "workflow.workerStarted"; threadId: string; environmentId: string | null }
  | { type: "workflow.rerouted"; route: Route }
  | { type: "workflow.recovered"; environmentId: string; threadId: string }
  | { type: "workflow.blocked"; reason: string }
  | { type: "workflow.finished"; state: "no-fix" | "needs-evidence"; reason: string }
  | { type: "thread.active" }
  | { type: "thread.failed"; reason: string }
  | { type: "run.interrupted"; interruptedAt: string; reason: string; lastTurnSeq: number | null }
  | { type: "run.reminded"; lastTurnSeq: number | null; reason: string }
  | { type: "run.resumed" }
  | { type: "run.noteReason"; reason: string }
  | { type: "run.failed"; reason: string; lastTurnSeq: number | null }
  | { type: "run.stopped"; reason: string }
  | {
      type: "finish.reported";
      result: Completion;
      state: "no-fix" | "needs-evidence";
      reason: string;
    }
  | { type: "finish.proposalRecorded"; result: Completion }
  | { type: "finish.verifyStarted" }
  | { type: "finish.checksRecorded"; result: Completion }
  | { type: "finish.verified"; verification: Verification }
  | { type: "finish.localReady" }
  | { type: "finish.publishStarted"; publishAttemptedAt: string }
  | { type: "finish.published"; publication: Publication }
  | { type: "finish.failed"; reason: string };

export function applyRunEvent(run: Run, event: RunEvent): Run | null {
  const phase = decodeRunPhase(run);

  switch (event.type) {
    case "run.markedManual":
      if (phase.kind !== "queued") return null;

      return {
        ...run,
        manual: true,
        reason: event.clearReason ? null : run.reason,
      };
    case "run.startRequested":
      if (phase.kind !== "queued") return null;

      return {
        ...run,
        manualStartRequestedAt: run.manualStartRequestedAt ?? event.requestedAt,
      };
    case "run.replacedByRoute":
      if (phase.kind !== "queued") return null;

      return { ...run, state: "cancelled", reason: event.reason };
    case "run.claimed":
      if (phase.kind !== "queued") return null;

      return { ...run, state: "preparing", reason: null };
    case "run.reclaimed":
      return {
        ...run,
        state: run.threadId ? "investigating" : "preparing",
        reason: null,
        reportRequests: 0,
        lastTurnSeq: null,
        interruptedAt: null,
      };
    case "run.modelSelected":
      if (phase.kind !== "queued" || run.threadId || run.spawnRequestedAt) return null;

      return { ...run, model: event.model };
    case "package.attached":
      if (run.packageHandoff !== null && event.packageHandoff !== run.packageHandoff)
        throw new Error("Package handoff is immutable; retain the original repair scope");

      return {
        ...run,
        batchId: event.batchId,
        relatedIncidents: event.relatedIncidents,
        packageTitle: event.packageTitle,
        model: event.model,
        packageHandoff: event.packageHandoff,
        reason: null,
      };
    case "spawn.requested":
      if (phase.kind !== "preflight") return null;

      return {
        ...run,
        spawnRequestedAt: event.spawnRequestedAt,
        model: event.model,
      };
    case "preflight.failed":
      if (phase.kind !== "preflight" && phase.kind !== "spawn-uncertain") return null;

      return { ...run, state: "failed", reason: event.reason };
    case "preflight.interrupted":
      if (phase.kind !== "preflight") return null;

      return { ...run, state: "queued", reason: event.reason };
    case "thread.bound": {
      if (run.threadId && run.threadId !== event.threadId)
        throw new Error("Run already owns another thread");

      const environmentId = event.environmentId ?? run.environmentId;

      if (phase.kind === "queued" || phase.kind === "preflight" || phase.kind === "spawn-uncertain")
        return {
          ...run,
          state: "investigating",
          threadId: event.threadId,
          environmentId,
        };

      return { ...run, threadId: event.threadId, environmentId };
    }

    case "environment.attached":
      return { ...run, environmentId: event.environmentId };
    case "worktree.configured":
      return {
        ...run,
        worktreePath: event.worktreePath,
        branch: event.branch,
        baseSha: event.baseSha,
        environmentKey: event.environmentKey,
      };
    case "worktree.restored":
      return {
        ...run,
        worktreePath: event.worktreePath,
        environmentKey: event.environmentKey,
      };
    case "worktree.preserved":
      return { ...run, preservedSha: event.preservedSha };
    case "workflow.workerStarted":
      if (phase.kind === "cancelled" || phase.kind === "local-ready" || phase.kind === "pr-open")
        return null;

      return {
        ...run,
        threadId: event.threadId,
        environmentId: event.environmentId ?? run.environmentId,
        state: "investigating",
        interruptedAt: null,
      };
    case "workflow.rerouted":
      return {
        ...run,
        route: event.route,
        threadId: null,
        environmentId: null,
        worktreePath: null,
        branch: null,
        baseSha: null,
        environmentKey: null,
      };
    case "workflow.recovered":
      return {
        ...run,
        environmentId: event.environmentId,
        threadId: event.threadId,
      };
    case "workflow.blocked":
      if (
        phase.kind === "cancelled" ||
        phase.kind === "local-ready" ||
        phase.kind === "pr-open" ||
        phase.kind === "no-fix"
      )
        return null;

      return { ...run, state: "needs-evidence", reason: event.reason };
    case "workflow.finished":
      if (phase.kind === "cancelled") return null;

      return { ...run, state: event.state, reason: event.reason };
    case "thread.active":
      if (phase.kind === "interrupted")
        return { ...run, state: "investigating", reason: null, interruptedAt: null };

      if (phase.kind === "investigating" && phase.reason !== null)
        return { ...run, reason: null, interruptedAt: null };

      return null;
    case "thread.failed":
      if (
        phase.kind !== "preflight" &&
        phase.kind !== "spawn-uncertain" &&
        phase.kind !== "investigating" &&
        phase.kind !== "interrupted"
      )
        return null;

      return { ...run, reason: event.reason };
    case "run.interrupted":
      if (phase.kind !== "investigating" && phase.kind !== "interrupted") return null;

      return {
        ...run,
        interruptedAt: run.interruptedAt ?? event.interruptedAt,
        reason: event.reason,
        lastTurnSeq: event.lastTurnSeq,
      };
    case "run.reminded":
      if (phase.kind !== "investigating") return null;

      return {
        ...run,
        reportRequests: 1,
        lastTurnSeq: event.lastTurnSeq,
        reason: event.reason,
      };
    case "run.resumed":
      if (
        phase.kind !== "investigating" &&
        phase.kind !== "interrupted" &&
        phase.kind !== "preflight" &&
        phase.kind !== "spawn-uncertain"
      )
        return null;

      return { ...run, state: "investigating", reason: null, interruptedAt: null };
    case "run.noteReason":
      if (phase.kind === "cancelled" || phase.kind === "local-ready" || phase.kind === "pr-open")
        return null;

      return { ...run, reason: event.reason };
    case "run.failed":
      if (
        phase.kind !== "preflight" &&
        phase.kind !== "spawn-uncertain" &&
        phase.kind !== "investigating" &&
        phase.kind !== "interrupted"
      )
        return null;

      return { ...run, state: "failed", reason: event.reason, lastTurnSeq: event.lastTurnSeq };
    case "run.stopped":
      if (phase.kind === "local-ready" || phase.kind === "pr-open" || phase.kind === "cancelled")
        return null;

      return { ...run, state: "cancelled", reason: event.reason };
    case "finish.reported":
      if (
        phase.kind !== "investigating" &&
        phase.kind !== "interrupted" &&
        phase.kind !== "failed" &&
        phase.kind !== "no-fix" &&
        phase.kind !== "needs-evidence"
      )
        return null;

      return {
        ...run,
        result: event.result,
        state: event.state,
        reason: event.reason,
        interruptedAt: null,
      };
    case "finish.proposalRecorded":
      if (phase.kind !== "investigating" && phase.kind !== "interrupted") return null;

      return { ...run, result: event.result };
    case "finish.verifyStarted":
      if (phase.kind !== "investigating" && phase.kind !== "interrupted") return null;

      return {
        ...run,
        state: "verifying",
        reason: null,
        verification: null,
        interruptedAt: null,
      };
    case "finish.checksRecorded":
      if (phase.kind !== "verifying") return null;

      return { ...run, result: event.result };
    case "finish.verified":
      if (phase.kind !== "verifying") return null;

      return { ...run, verification: event.verification };
    case "finish.localReady":
      if (phase.kind !== "verifying") return null;

      return { ...run, state: "local-ready" };
    case "finish.publishStarted":
      if (phase.kind !== "verifying") return null;

      return {
        ...run,
        state: "publishing",
        publishAttemptedAt: event.publishAttemptedAt,
      };
    case "finish.published":
      if (phase.kind !== "publishing") return null;

      return { ...run, state: "pr-open", publication: event.publication };
    case "finish.failed":
      if (
        phase.kind !== "verifying" &&
        phase.kind !== "publishing" &&
        phase.kind !== "investigating" &&
        phase.kind !== "interrupted"
      )
        return null;

      return { ...run, state: "investigating", reason: event.reason, interruptedAt: null };
    default:
      return assertNever(event);
  }
}

export type BatchPhase =
  | { kind: "preparing"; reason: string | null }
  | { kind: "planning-uncertain"; spawnRequestedAt: string; reason: string | null }
  | {
      kind: "planning";
      threadId: string | null;
      reason: string | null;
      reportRequests: number;
      lastTurnSeq: number | null;
    }
  | {
      kind: "waiting";
      threadId: string | null;
      reason: string | null;
      summaryMarker: string | null;
      summarySentAt: string | null;
    }
  | {
      kind: "summarizing";
      threadId: string | null;
      reason: string | null;
      summaryMarker: string | null;
      summarySentAt: string | null;
      lastTurnSeq: number | null;
    }
  | { kind: "stopping"; threadId: string | null; reason: string | null }
  | { kind: "complete"; summary: string | null; reason: string | null }
  | { kind: "failed"; reason: string | null; lastTurnSeq: number | null }
  | { kind: "cancelled"; reason: string | null };

export function decodeBatchPhase(batch: ProjectBatch): BatchPhase {
  switch (batch.state) {
    case "preparing":
      return { kind: "preparing", reason: batch.reason };
    case "planning":
      if (batch.spawnRequestedAt && !batch.threadId)
        return {
          kind: "planning-uncertain",
          spawnRequestedAt: batch.spawnRequestedAt,
          reason: batch.reason,
        };

      return {
        kind: "planning",
        threadId: batch.threadId,
        reason: batch.reason,
        reportRequests: batch.reportRequests,
        lastTurnSeq: batch.lastTurnSeq,
      };
    case "waiting":
      return {
        kind: "waiting",
        threadId: batch.threadId,
        reason: batch.reason,
        summaryMarker: batch.summaryMarker,
        summarySentAt: batch.summarySentAt,
      };
    case "summarizing":
      return {
        kind: "summarizing",
        threadId: batch.threadId,
        reason: batch.reason,
        summaryMarker: batch.summaryMarker,
        summarySentAt: batch.summarySentAt,
        lastTurnSeq: batch.lastTurnSeq,
      };
    case "stopping":
      return { kind: "stopping", threadId: batch.threadId, reason: batch.reason };
    case "complete":
      return { kind: "complete", summary: batch.summary, reason: batch.reason };
    case "failed":
      return { kind: "failed", reason: batch.reason, lastTurnSeq: batch.lastTurnSeq };
    case "cancelled":
      return { kind: "cancelled", reason: batch.reason };
    default:
      return assertNever(batch.state);
  }
}

export type BatchEvent =
  | { type: "thread.bound"; threadId: string }
  | { type: "batch.prepared"; rootPath: string; sourceId: string; incidents: Incident[] }
  | { type: "batch.emptyCompleted"; summary: string }
  | { type: "batch.spawnRequested"; spawnRequestedAt: string }
  | { type: "batch.prepareFailed"; message: string; uncertainReason: string }
  | { type: "batch.packageAdded"; runId: string }
  | {
      type: "batch.waitingEntered";
      runIds: string[];
      blocked: ProjectBatch["blocked"];
      summary: string;
    }
  | { type: "batch.completeSummaryRevised"; summary: string }
  | {
      type: "batch.completionRefused";
      runIds: string[];
      blocked: ProjectBatch["blocked"];
      summary: string;
      reason: string;
    }
  | {
      type: "batch.completed";
      runIds: string[];
      blocked: ProjectBatch["blocked"];
      summary: string;
    }
  | { type: "batch.noteReason"; reason: string | null }
  | {
      type: "batch.readFailure";
      deleted: boolean;
      activeStates: readonly ProjectBatch["state"][];
      deletedReason: string;
      fallbackReason: string;
      unavailableReason: string;
    }
  | { type: "batch.summaryStarted"; marker: string; lastTurnSeq: number | null }
  | { type: "batch.summarySent"; marker: string; sentAt: string }
  | { type: "batch.summaryConfirmed"; sentAt: string }
  | { type: "batch.turnInterrupted"; reason: string; lastTurnSeq: number | null }
  | { type: "batch.turnWaiting"; lastTurnSeq: number | null }
  | { type: "batch.planReminded"; lastTurnSeq: number | null; reason: string }
  | { type: "batch.turnFailed"; reason: string; lastTurnSeq: number | null }
  | { type: "batch.resumedPreparation"; model: ModelSelection | null }
  | { type: "batch.launchRejected"; reason: string }
  | { type: "batch.resumedThread"; lastTurnSeq: number | null }
  | { type: "batch.stopping"; reason: string }
  | { type: "batch.stopped"; reason: string }
  | { type: "batch.threadFailed"; reason: string }
  | { type: "batch.threadActive"; interruptedReason: string };

export function applyBatchEvent(batch: ProjectBatch, event: BatchEvent): ProjectBatch | null {
  const phase = decodeBatchPhase(batch);

  switch (event.type) {
    case "thread.bound":
      if (batch.threadId && batch.threadId !== event.threadId)
        throw new Error("Project investigation already owns a thread");

      return { ...batch, threadId: event.threadId };
    case "batch.prepared":
      if (phase.kind !== "preparing") return null;

      return {
        ...batch,
        rootPath: event.rootPath,
        sourceId: event.sourceId,
        incidents: event.incidents,
      };
    case "batch.emptyCompleted":
      if (phase.kind !== "preparing") return null;

      return { ...batch, state: "complete", summary: event.summary };
    case "batch.spawnRequested":
      if (phase.kind !== "preparing") return null;

      return { ...batch, spawnRequestedAt: event.spawnRequestedAt, state: "planning" };
    case "batch.prepareFailed":
      if (phase.kind === "cancelled" || phase.kind === "complete" || phase.kind === "stopping")
        return null;

      if (phase.kind === "planning-uncertain" || batch.spawnRequestedAt)
        return { ...batch, state: "planning", reason: event.uncertainReason };

      return { ...batch, state: "failed", reason: event.message.slice(0, 500) };
    case "batch.launchRejected":
      if (phase.kind !== "planning-uncertain" || batch.threadId || batch.runIds.length) return null;

      return { ...batch, state: "failed", spawnRequestedAt: null, reason: event.reason };
    case "batch.packageAdded":
      if (phase.kind !== "planning" && phase.kind !== "summarizing") return null;

      return { ...batch, runIds: [...batch.runIds, event.runId] };
    case "batch.waitingEntered":
      if (
        phase.kind === "cancelled" ||
        phase.kind === "complete" ||
        phase.kind === "stopping" ||
        phase.kind === "failed"
      )
        return null;

      return {
        ...batch,
        state: "waiting",
        runIds: event.runIds,
        blocked: event.blocked,
        summary: event.summary,
        summaryMarker: phase.kind === "waiting" ? batch.summaryMarker : null,
        summarySentAt: phase.kind === "waiting" ? batch.summarySentAt : null,
        reason: null,
      };
    case "batch.completeSummaryRevised":
      if (phase.kind !== "complete") return null;

      return { ...batch, summary: event.summary };
    case "batch.completionRefused":
      if (phase.kind === "cancelled" || phase.kind === "complete" || phase.kind === "stopping")
        return null;

      return {
        ...batch,
        state: "planning",
        runIds: event.runIds,
        blocked: event.blocked,
        summary: event.summary,
        summaryMarker: null,
        summarySentAt: null,
        reason: event.reason,
      };
    case "batch.completed":
      if (phase.kind === "cancelled" || phase.kind === "complete" || phase.kind === "stopping")
        return null;

      return {
        ...batch,
        state: "complete",
        runIds: event.runIds,
        blocked: event.blocked,
        summary: event.summary,
        reason: null,
      };
    case "batch.noteReason":
      if (phase.kind === "cancelled" || phase.kind === "complete" || phase.kind === "stopping")
        return null;

      if (batch.reason === event.reason) return null;

      return { ...batch, reason: event.reason };
    case "batch.readFailure": {
      if (
        phase.kind === "cancelled" ||
        phase.kind === "complete" ||
        phase.kind === "stopping" ||
        phase.kind === "failed"
      )
        return null;

      const isActiveState = event.activeStates.includes(batch.state);

      if (!isActiveState && event.fallbackReason === event.unavailableReason) return null;

      if (event.deleted && isActiveState)
        return { ...batch, state: "failed", reason: event.deletedReason };

      if (
        event.fallbackReason !== event.unavailableReason ||
        batch.reason !== event.unavailableReason
      )
        return { ...batch, reason: event.fallbackReason };

      return null;
    }

    case "batch.summaryStarted":
      if (phase.kind !== "waiting" && phase.kind !== "summarizing") return null;

      return {
        ...batch,
        state: "summarizing",
        summaryMarker: event.marker,
        reason: null,
        lastTurnSeq: event.lastTurnSeq,
      };
    case "batch.summarySent":
      if (phase.kind !== "summarizing" || phase.summaryMarker !== event.marker) return null;

      return { ...batch, summarySentAt: event.sentAt };
    case "batch.summaryConfirmed":
      if (phase.kind !== "waiting" && phase.kind !== "summarizing") return null;

      return { ...batch, summarySentAt: event.sentAt, reason: null };
    case "batch.turnInterrupted":
      if (phase.kind !== "planning" && phase.kind !== "summarizing") return null;

      return { ...batch, reason: event.reason, lastTurnSeq: event.lastTurnSeq };
    case "batch.turnWaiting":
      if (phase.kind !== "planning" && phase.kind !== "summarizing") return null;

      return {
        ...batch,
        state: "waiting",
        summaryMarker: null,
        summarySentAt: null,
        lastTurnSeq: event.lastTurnSeq,
      };
    case "batch.planReminded":
      if (phase.kind !== "planning") return null;

      return {
        ...batch,
        reportRequests: 1,
        lastTurnSeq: event.lastTurnSeq,
        reason: event.reason,
      };
    case "batch.turnFailed":
      if (phase.kind !== "planning" && phase.kind !== "summarizing") return null;

      return { ...batch, state: "failed", reason: event.reason, lastTurnSeq: event.lastTurnSeq };
    case "batch.resumedPreparation":
      if (
        phase.kind === "cancelled" ||
        phase.kind === "complete" ||
        phase.kind === "stopping" ||
        batch.threadId ||
        batch.spawnRequestedAt
      )
        return null;

      return { ...batch, state: "preparing", reason: null, model: event.model ?? batch.model };
    case "batch.resumedThread":
      if (
        phase.kind === "cancelled" ||
        phase.kind === "complete" ||
        phase.kind === "stopping" ||
        !batch.threadId
      )
        return null;

      return {
        ...batch,
        state: batch.state === "planning" || !batch.runIds.length ? "planning" : "summarizing",
        reason: null,
        reportRequests: 0,
        lastTurnSeq: event.lastTurnSeq ?? batch.lastTurnSeq,
      };
    case "batch.stopping":
      if (phase.kind === "complete" || phase.kind === "cancelled") return null;

      return { ...batch, state: "stopping", reason: event.reason };
    case "batch.stopped":
      if (phase.kind === "complete" || phase.kind === "cancelled") return null;

      return { ...batch, state: "cancelled", reason: event.reason };
    case "batch.threadFailed":
      if (
        phase.kind === "cancelled" ||
        phase.kind === "complete" ||
        phase.kind === "stopping" ||
        phase.kind === "failed"
      )
        return null;

      return { ...batch, reason: event.reason };
    case "batch.threadActive":
      if (
        phase.kind === "cancelled" ||
        phase.kind === "complete" ||
        phase.kind === "stopping" ||
        batch.reason !== event.interruptedReason
      )
        return null;

      return { ...batch, reason: null };
    default:
      return assertNever(event);
  }
}
