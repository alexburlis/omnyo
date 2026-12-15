import type { PluginCliContext } from "./backend-contract.js";
import type { ExperimentalPluginRpcHandlerContext } from "./rpc-contract.js";

type Caller = ExperimentalPluginRpcHandlerContext;

type JsonValue =
  | null
  | string
  | number
  | boolean
  | JsonValue[]
  | { [key: string]: JsonValue };

type JsonSchema = boolean | { [key: string]: JsonValue };

export type Reader = PluginCliContext | ExperimentalPluginRpcHandlerContext;

export type Assignment =
  | { kind: "private"; assignmentId: string; generation: number }
  | {
      kind: "work";
      assignmentId: string;
      generation: number;
      workId: string;
      workGeneration: number;
    };

export interface WorkerScope {
  workspaceId: string;
  projectId: string;
  originThreadId: string;
  principalId: string;
  audience: string;
  assignment: Assignment;
  grantId: string;
  grantRevision: number;
  roleRevision: number;
  policyRevision: number;
  executionRevision: number;
  hostId: string;
  environmentId: string;
  policyDigest: string;
}

export interface ReviewedStep {
  title: string;
  owner: string;
  provider: string;
  model: string;
  operation: string;
  input: JsonValue;
  outputSchema: JsonSchema;
  dependsOn: number[];
  effect: string;
  source: { kind: "bot" } | { kind: "provider"; threadId: string };
}

export interface WorkerReview {
  lineage: string;
  machineId: string;
  title: string;
  revision: number;
  scope: WorkerScope;
  steps: ReviewedStep[];
}

export type WorkerWait = {
  episode: string;
  kind: "note" | "question" | "callback" | "deadline";
  reason: string;
};

export interface WorkerRequest {
  scope: WorkerScope;
  lineage: string;
  revision: number;
  invocation: string;
  operationKey: string;
  attempt: number;
  step: ReviewedStep;
  inputs: JsonValue[];
  repair: { threadId: string; decisionId: string } | null;
}

export type WorkerReceipt = {
  operationKey: string;
  requestId: string;
  threadId: string;
  evidence: string[];
} & (
  | { phase: "running"; wait: WorkerWait | null }
  | {
      phase: "returned";
      result: JsonValue | undefined;
      effects:
        | { state: "unknown" }
        | {
            state: "pending" | "failed" | "settled";
            requestId: string;
            operationIds: string[];
          };
    }
);

export type WorkerLookup =
  | { phase: "absent" }
  | { phase: "unknown" }
  | WorkerReceipt;

export type ObservedWorker = {
  id: string;
  revision: number;
  threadId: string;
  owner: string;
  projectId: string;
  machineId: string;
  originThreadId: string;
  createdAt: number;
  host: string;
  provider: string;
  model: string;
  attempt: number;
  taskKey: string | null;
  title: string;
  effect: string;
  operation: "diagnose" | "fix";
  evidence: string[];
  status: "running" | "complete" | "held" | "failed";
  result: string | null;
  wait: WorkerWait | null;
};

export interface WorkerCore {
  observed?(
    reader: Reader,
    projectId?: string,
    active?: boolean,
  ): ObservedWorker[];

  review(reference: string, reader: Reader): WorkerReview;

  permits(
    review: WorkerReview,
    access: "read" | "control" | "execute",
    reader: Reader | null,
    position?: number,
  ): boolean;

  lookupReceipt(request: WorkerRequest): Promise<WorkerLookup>;
  submit(request: WorkerRequest, reader?: Reader): Promise<WorkerReceipt>;
  acceptResult(
    request: WorkerRequest,
    receiptId: string,
    result: JsonValue,
  ): Promise<boolean>;
  complete(
    review: WorkerReview,
    operationKey: string,
    results: JsonValue[],
  ): Promise<boolean>;
  approveRepair(
    reader: Reader,
    request: WorkerRequest,
    receiptId: string,
  ): string;
  transferStatus(review: WorkerReview, key: string): "confirmed" | "unknown";
  transfer(
    reader: Reader,
    review: WorkerReview,
    action: "stop" | "takeover",
    key: string,
  ): Promise<boolean>;
  remind(
    review: WorkerReview,
    threadId: string,
    episode: string,
    key: string,
  ): Promise<boolean>;

  recordResult(
    request: WorkerRequest,
    threadId: string,
    value: JsonValue,
  ): Promise<boolean>;
}

interface SelectionScope {
  workspaceId: string;
  projectId: string;
  assignmentId: string;
  roleRevision: number;
  revision: string;
  recipient: string;
  destination: string;
  audience: string;
  generation: number;
  grantRevision: number;
}

interface Source extends SelectionScope {
  text: string;
}

interface Submission extends SelectionScope {
  sourceThreadId: string;
  sourceSeqEnd: number;
  operationKey: string;
  excerpt: string;
  question: string;
  session: "isolated";
}

type Result = {
  requestId: string;
  operationKey: string;
  status: "pending" | "complete";
  result: string | null;
};

export interface SelectionCore {
  source(reader: Caller, threadId: string, seq: number): Promise<Source>;
  lookup(
    reader: Caller,
    operationKey: string,
  ): Promise<Result | "absent" | "unknown">;
  submit(reader: Caller, request: Submission): Promise<Result>;
}

export type PrivateWorkers = {
  current(reference: string, threadId: string, requestId: string): boolean;
  selection: SelectionCore;
  workers: WorkerCore;
};

type OpenWorker = (reference: string, reader: Caller) => Promise<void>;

export type WorkerDirectory =
  | {
      issuer: "automations";
      register(owner: PrivateWorkers): void;
      open: OpenWorker;
    }
  | {
      issuer: "workflows";
      core(): WorkerCore | undefined;
      register(open: OpenWorker): void;
    }
  | { issuer: "side-chat"; selection: SelectionCore };
