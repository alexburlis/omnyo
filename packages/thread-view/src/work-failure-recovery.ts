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

function recordFailure(
  groups: Map<string, WorkFailureStep[]>,
  key: string,
  step: WorkFailureStep,
): void {
  const group = groups.get(key);

  if (group) group.push(step);
  else groups.set(key, [step]);
}

class PendingFailures {
  readonly exploration: WorkFailureStep[] = [];
  readonly investigation: WorkFailureStep[] = [];
  readonly fileChange: WorkFailureStep[] = [];
  readonly build: WorkFailureStep[] = [];
  readonly ship: WorkFailureStep[] = [];
  readonly testOnly: WorkFailureStep[] = [];
  readonly errors: WorkFailureStep[] = [];
  readonly tools = new Map<string, WorkFailureStep[]>();
  readonly executables = new Map<string, WorkFailureStep[]>();

  get needsPhase(): boolean {
    return (
      this.investigation.length > 0 ||
      this.fileChange.length > 0 ||
      this.build.length > 0 ||
      this.ship.length > 0 ||
      this.testOnly.length > 0 ||
      this.tools.size > 0 ||
      this.executables.size > 0
    );
  }

  get unrecoveredWork(): number {
    let count =
      this.fileChange.length +
      this.build.length +
      this.ship.length +
      this.testOnly.length +
      this.errors.length;

    for (const n of this.tools.values()) count += n.length;

    for (const n of this.executables.values()) count += n.length;

    return count;
  }

  recover(step: WorkFailureStep, phase: CommandPhase | null): void {
    switch (step.category) {
      case "tool":
        if (step.toolName !== undefined) this.tools.delete(step.toolName);

        return;
      case "file-change":
        this.fileChange.length = 0;
        this.investigation.length = 0;
        this.exploration.length = 0;

        return;
      case "exploration":
        this.investigation.length = 0;
        this.exploration.length = 0;

        return;
      case "command":
        this.exploration.length = 0;

        if (phase === "test") {
          this.testOnly.length = 0;
          this.tools.clear();
          this.executables.clear();
        }

        if (phase === "test" || phase === "build") {
          this.fileChange.length = 0;
          this.build.length = 0;
          this.investigation.length = 0;
        }

        if (phase === "investigate") this.investigation.length = 0;

        if (phase === "ship") this.ship.length = 0;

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
        if (phase === "investigate") this.investigation.push(step);
        else if (phase === "build") this.build.push(step);
        else if (phase === "ship") this.ship.push(step);
        else if (phase === "test") this.testOnly.push(step);
        else {
          const executable = extractPrimaryShellExecutable(step.command ?? "");

          if (executable === null) this.testOnly.push(step);
          else recordFailure(this.executables, executable, step);
        }

        return;
      }

      case "exploration":
        this.exploration.push(step);

        return;
      case "file-change":
        this.fileChange.push(step);

        return;
      case "tool":
        if (step.toolName === undefined) this.testOnly.push(step);
        else recordFailure(this.tools, step.toolName, step);

        return;
      case "other":
        this.testOnly.push(step);

        return;
      case "error":
        this.errors.push(step);

        return;
    }
  }
}

export function analyzeWorkFailureRecovery(
  steps: readonly WorkFailureStep[],
  onUnrecovered?: (step: WorkFailureStep) => void,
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

    if (
      i >= lastFailure &&
      pending.exploration.length === 0 &&
      !pending.needsPhase
    ) {
      break;
    }
  }

  if (onUnrecovered) {
    for (const group of [
      pending.exploration,
      pending.investigation,
      pending.fileChange,
      pending.build,
      pending.ship,
      pending.testOnly,
      pending.errors,
      ...pending.tools.values(),
      ...pending.executables.values(),
    ]) {
      for (const step of group) onUnrecovered(step);
    }
  }

  const unrecoveredWork = pending.unrecoveredWork;

  const unrecoveredExploration =
    pending.exploration.length + pending.investigation.length;

  return {
    totalFailed,
    unrecoveredCount: unrecoveredWork + unrecoveredExploration,
    recoveredWorkCount: totalFailed - failedExploration - unrecoveredWork,
    recoveredExplorationCount: failedExploration - unrecoveredExploration,
    interruptedCount,
  };
}
