import {
  githubAutoSolveCommandSchema,
  githubAutoSolveEffects,
} from "../contracts/github-workflow.js";
import type { ActionInvocation } from "../runtime/adapter.js";
import {
  sentryWorkflowAuthorizationSchema,
  sentryWorkflowLogSchema,
  sentryWorkflowObservationSchema,
} from "./sentry-workflow.js";

export const githubWorkflowAuthorizationSchema = sentryWorkflowAuthorizationSchema;

export const githubWorkflowObservationSchema = sentryWorkflowObservationSchema;

export const githubWorkflowLogSchema = sentryWorkflowLogSchema;

export function githubAutoSolveRequest(invocation: ActionInvocation, argv: readonly string[]) {
  if (argv[0] !== "omnyo" || argv[1] !== "workspace-github" || argv[2] !== "auto-solve")
    return null;

  const parsed = githubAutoSolveCommandSchema.safeParse(argv);

  if (!parsed.success || invocation.state.kind !== "command")
    throw new Error("SCOPE_MISMATCH: invalid GitHub auto-solve command");

  const [, , , operation] = parsed.data;

  if (
    invocation.state.effect !== githubAutoSolveEffects[operation] ||
    invocation.state.action.shell !== false ||
    invocation.state.action.argv.some((part) => !("literal" in part))
  )
    throw new Error("SCOPE_MISMATCH: GitHub auto-solve effect or command differs");

  return {
    instanceId: invocation.instanceId,
    entryId: invocation.entryId,
    invocationId: invocation.invocationId,
    attemptId: invocation.attemptId,
    generation: invocation.generation,
    specHash: invocation.specHash,
    projectId: invocation.projectId,
    environmentId: invocation.environmentId,
    stateId: invocation.state.id,
    operation,
    context: invocation.context,
    deadlineAt: invocation.deadlineAt,
  };
}
