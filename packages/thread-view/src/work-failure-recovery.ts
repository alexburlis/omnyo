import {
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

function isStepRecovered(
  step: WorkFailureStep,
  later: readonly WorkFailureStep[],
): boolean {
  switch (step.category) {
    case "error":
      return false;
    case "command": {
      const phase = classifyShellCommandPhase(step.command ?? "");

      if (phase === "test") {
        return later.some(
          (next) =>
            next.succeeded &&
            next.category === "command" &&
            classifyShellCommandPhase(next.command ?? "") === "test",
        );
      }

      if (phase === "build") {
        return later.some((next) => {
          if (!next.succeeded || next.category !== "command") return false;
          const nextPhase = classifyShellCommandPhase(next.command ?? "");

          return nextPhase === "build" || nextPhase === "test";
        });
      }

      if (phase === "ship") {
        return later.some(
          (next) =>
            next.succeeded &&
            next.category === "command" &&
            classifyShellCommandPhase(next.command ?? "") === "ship",
        );
      }

      if (phase === "investigate") {
        return later.some((next) => {
          if (!next.succeeded) return false;

          if (
            next.category === "exploration" ||
            next.category === "file-change"
          ) {
            return true;
          }

          if (next.category !== "command") return false;
          const nextPhase = classifyShellCommandPhase(next.command ?? "");

          return (
            nextPhase === "investigate" ||
            nextPhase === "build" ||
            nextPhase === "test"
          );
        });
      }

      const executable = extractPrimaryShellExecutable(step.command ?? "");

      return later.some((next) => {
        if (!next.succeeded || next.category !== "command") return false;
        const nextPhase = classifyShellCommandPhase(next.command ?? "");

        if (nextPhase === "test") return true;

        return (
          executable !== null &&
          extractPrimaryShellExecutable(next.command ?? "") === executable
        );
      });
    }

    case "exploration":
      return later.some(
        (next) =>
          next.succeeded &&
          (next.category === "exploration" ||
            next.category === "file-change" ||
            next.category === "command"),
      );
    case "file-change":
      return later.some((next) => {
        if (!next.succeeded) return false;

        if (next.category === "file-change") return true;

        if (next.category !== "command") return false;
        const nextPhase = classifyShellCommandPhase(next.command ?? "");

        return nextPhase === "build" || nextPhase === "test";
      });
    case "tool":
      return later.some((next) => {
        if (!next.succeeded) return false;

        if (
          next.category === "tool" &&
          step.toolName !== undefined &&
          next.toolName === step.toolName
        ) {
          return true;
        }

        return (
          next.category === "command" &&
          classifyShellCommandPhase(next.command ?? "") === "test"
        );
      });
    case "other":
      return later.some(
        (next) =>
          next.succeeded &&
          next.category === "command" &&
          classifyShellCommandPhase(next.command ?? "") === "test",
      );
  }
}

export function analyzeWorkFailureRecovery(
  steps: readonly WorkFailureStep[],
): WorkFailureRecoverySummary {
  let totalFailed = 0;
  let unrecoveredCount = 0;
  let recoveredWorkCount = 0;
  let recoveredExplorationCount = 0;
  let interruptedCount = 0;

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!;

    if (step.interrupted) {
      interruptedCount += 1;
      continue;
    }

    if (!step.failed) continue;

    totalFailed += 1;
    const recovered = isStepRecovered(step, steps.slice(i + 1));

    if (!recovered) {
      unrecoveredCount += 1;
      continue;
    }

    const isExploration =
      step.category === "exploration" ||
      (step.category === "command" &&
        classifyShellCommandPhase(step.command ?? "") === "investigate");

    if (isExploration) {
      recoveredExplorationCount += 1;
    } else {
      recoveredWorkCount += 1;
    }
  }

  return {
    totalFailed,
    unrecoveredCount,
    recoveredWorkCount,
    recoveredExplorationCount,
    interruptedCount,
  };
}
