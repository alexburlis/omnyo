import { createHash } from "node:crypto";
import { canonicalizeJson } from "./json-value.js";
import type { JsonSchema, JsonValue } from "./types.js";

export { canonicalizeJson } from "./json-value.js";

export const WORKFLOW_CALL_CACHE_VERSION: "workflow-call-cache-v1" =
  "workflow-call-cache-v1";

export interface ResolvedWorkflowExecutionSelection {
  providerId: string;
  model: string;
  reasoningLevel: string;
  permissionMode: string;
}

interface WorkflowCallExecutionSemantics {
  workerPromptVersion: string;
  resultProtocolVersion: string;
  maxRepairAttempts: number;
}

export interface WorkflowPlacement {
  environmentId: string;
  hostId: string;
  workspacePath: string;
}

export interface WorkflowCallCacheInput {
  placement?: WorkflowPlacement | null;
  version: typeof WORKFLOW_CALL_CACHE_VERSION;
  previousCacheKey: string | null;
  prompt: string;
  selection: ResolvedWorkflowExecutionSelection;
  outputSchema: JsonSchema | null;
  executionSemantics: WorkflowCallExecutionSemantics;
}

export type WorkflowCallResultStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";

type NonNullJsonValue = Exclude<JsonValue, null>;

interface WorkflowCallResultCandidate<Result extends NonNullJsonValue> {
  status: WorkflowCallResultStatus;
  result: Result | null;
}

type WorkflowCallReuseDecision<Result extends NonNullJsonValue> =
  | { reusable: false }
  | { reusable: true; result: Result };

export function computeWorkflowCallCacheKey(
  input: WorkflowCallCacheInput,
): string {
  const semanticInput: WorkflowCallCacheInput = {
    version: input.version,
    previousCacheKey: input.previousCacheKey,
    prompt: input.prompt,
    selection: {
      providerId: input.selection.providerId,
      model: input.selection.model,
      reasoningLevel: input.selection.reasoningLevel,
      permissionMode: input.selection.permissionMode,
    },
    outputSchema: input.outputSchema,
    executionSemantics: {
      workerPromptVersion: input.executionSemantics.workerPromptVersion,
      resultProtocolVersion: input.executionSemantics.resultProtocolVersion,
      maxRepairAttempts: input.executionSemantics.maxRepairAttempts,
    },
  };

  const identity =
    input.placement == null
      ? semanticInput
      : {
          ...semanticInput,
          version: "workflow-call-cache-v2",
          placement: input.placement,
        };

  return createHash("sha256")
    .update(canonicalizeJson(identity), "utf8")
    .digest("hex");
}

export function reusableSuccessfulResult<Result extends NonNullJsonValue>(
  candidate: WorkflowCallResultCandidate<Result> | null,
): WorkflowCallReuseDecision<Result> {
  if (candidate?.status !== "succeeded" || candidate.result === null) {
    return { reusable: false };
  }

  return { reusable: true, result: candidate.result };
}
