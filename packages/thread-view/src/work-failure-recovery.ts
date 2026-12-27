import {
  type CommandPhase,
  classifyShellCommandPhase,
  extractPrimaryShellExecutable,
} from "./command-phase.js";

export type WorkFailureCategory =
  | "command"
  | "exploration"
  | "file-change"
  | "tool"
  | "error"
  | "other";

export interface WorkFailureStep {
  category: WorkFailureCategory;
  failed: boolean;
  interrupted: boolean;
  succeeded: boolean;
  command?: string;
  toolName?: string;
}

export interface WorkFailureRecoverySummary {
  totalFailed: number;
  unrecoveredCount: number;
  recoveredWorkCount: number;
  recoveredExplorationCount: number;
  interruptedCount: number;
}

function recordFailure(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

class PendingFailures {
  exploration = 0;
  investigation = 0;
  fileChange = 0;
  build = 0;
  ship = 0;
  testOnly = 0;
  errors = 0;
  readonly tools = new Map<string, number>();
  readonly executables = new Map<string, number>();

  get needsPhase(): boolean {
    return (
      this.investigation > 0 ||
      this.fileChange > 0 ||
      this.build > 0 ||
      this.ship > 0 ||
      this.testOnly > 0 ||
      this.tools.size > 0 ||
      this.executables.size > 0
    );
  }

  get unrecoveredWork(): number {
    let count =
      this.fileChange + this.build + this.ship + this.testOnly + this.errors;

    for (const n of this.tools.values()) count += n;

    for (const n of this.executables.values()) count += n;

    return count;
  }

  recover(step: WorkFailureStep, phase: CommandPhase | null): void {
    switch (step.category) {
      case "tool":
        if (step.toolName !== undefined) this.tools.delete(step.toolName);

        return;
      case "file-change":
        this.fileChange = 0;
        this.investigation = 0;
        this.exploration = 0;

        return;
      case "exploration":
        this.investigation = 0;
        this.exploration = 0;

        return;
      case "command":
        this.exploration = 0;

        if (phase === "test") {
          this.testOnly = 0;
          this.tools.clear();
          this.executables.clear();
        }

        if (phase === "test" || phase === "build") {
          this.fileChange = 0;
          this.build = 0;
          this.investigation = 0;
        }

        if (phase === "investigate") this.investigation = 0;

        if (phase === "ship") this.ship = 0;

        if (this.executables.size > 0) {
          const executable = extractPrimaryShellExecutable(step.command ?? "");

          if (executable !== null) this.executables.delete(executable);
        }

        return;
      case "error":
      case "other":
        return;
    }
  }

  add(step: WorkFailureStep, phase: CommandPhase | null): void {
    switch (step.category) {
      case "command": {
        if (phase === "investigate") this.investigation += 1;
        else if (phase === "build") this.build += 1;
        else if (phase === "ship") this.ship += 1;
        else if (phase === "test") this.testOnly += 1;
        else {
          const executable = extractPrimaryShellExecutable(step.command ?? "");

          if (executable === null) this.testOnly += 1;
          else recordFailure(this.executables, executable);
        }

        return;
      }

      case "exploration":
        this.exploration += 1;

        return;
      case "file-change":
        this.fileChange += 1;

        return;
      case "tool":
        if (step.toolName === undefined) this.testOnly += 1;
        else recordFailure(this.tools, step.toolName);

        return;
      case "other":
        this.testOnly += 1;

        return;
      case "error":
        this.errors += 1;

        return;
    }
  }
}

export function analyzeWorkFailureRecovery(
  steps: readonly WorkFailureStep[],
): WorkFailureRecoverySummary {
  let totalFailed = 0;
  let interruptedCount = 0;
  let firstFailure = -1;
  let lastFailure = -1;

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!;

    if (step.interrupted) {
      interruptedCount += 1;
      continue;
    }

    if (!step.failed) continue;

    if (firstFailure === -1) firstFailure = i;

    lastFailure = i;
    totalFailed += 1;
  }

  if (firstFailure === -1) {
    return {
      totalFailed,
      unrecoveredCount: 0,
      recoveredWorkCount: 0,
      recoveredExplorationCount: 0,
      interruptedCount,
    };
  }

  const pending = new PendingFailures();
  let failedExploration = 0;

  for (let i = firstFailure; i < steps.length; i += 1) {
    const step = steps[i]!;
    const failed = step.failed && !step.interrupted;

    if (!failed && !step.succeeded) continue;

    const phase =
      step.category === "command" && (failed || pending.needsPhase)
        ? classifyShellCommandPhase(step.command ?? "")
        : null;

    if (step.succeeded) pending.recover(step, phase);

    if (failed) {
      if (step.category === "exploration" || phase === "investigate") {
        failedExploration += 1;
      }

      pending.add(step, phase);
    }

    if (i >= lastFailure && pending.exploration === 0 && !pending.needsPhase) {
      break;
    }
  }

  const unrecoveredWork = pending.unrecoveredWork;
  const unrecoveredExploration = pending.exploration + pending.investigation;

  return {
    totalFailed,
    unrecoveredCount: unrecoveredWork + unrecoveredExploration,
    recoveredWorkCount: totalFailed - failedExploration - unrecoveredWork,
    recoveredExplorationCount: failedExploration - unrecoveredExploration,
    interruptedCount,
  };
}
