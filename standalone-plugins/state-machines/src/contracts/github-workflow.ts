import { z } from "zod";
import type { Effect, StateDefinition } from "./definition.js";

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

export const githubAutoSolveEffects = {
  "check-events": "external-read",
  "dispatch-project": "local-edit",
  "prepare-worktree": "local-edit",
  "create-pr": "external-write",
  "merge-pr": "external-write",
  "record-report": "external-read",
  "triage-github": "external-write",
  cleanup: "local-edit",
} satisfies Record<z.infer<typeof githubAutoSolveOperationSchema>, Effect>;

export const githubAutoSolveCommandSchema = z.tuple([
  z.literal("omnyo"),
  z.literal("workspace-github"),
  z.literal("auto-solve"),
  githubAutoSolveOperationSchema,
]);

const githubAutoSolveOutcomes = {
  "check-events": ["event-found", "no-events"],
  "dispatch-project": ["dispatched", "unroutable", "already-active"],
  "prepare-worktree": ["ready", "already-fixed", "skipped"],
  "create-pr": ["pr-created"],
  "merge-pr": ["merged", "pending", "checks-failed"],
  "record-report": ["recorded"],
  "triage-github": ["triaged"],
  cleanup: ["cleaned"],
} satisfies Record<z.infer<typeof githubAutoSolveOperationSchema>, string[]>;

export function githubWorkflowOutcomes(state: StateDefinition): readonly string[] | null {
  if (state.kind !== "command" || state.action.shell !== false) return null;

  const parsed =
    state.action.argv.every((part) => "literal" in part) &&
    githubAutoSolveCommandSchema.safeParse(
      state.action.argv.map((part) => ("literal" in part ? part.literal : "")),
    );

  if (!parsed || !parsed.success) return null;

  if (state.effect !== githubAutoSolveEffects[parsed.data[3]]) return null;

  return githubAutoSolveOutcomes[parsed.data[3]];
}
