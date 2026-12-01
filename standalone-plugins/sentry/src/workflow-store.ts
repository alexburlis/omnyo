import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { hostContract, incidentSchema } from "../contract";
import { completionSchema, verificationSchema } from "./repair-result-contract";
import { assertNever } from "./state-machine";
import {
  diagnosisSchema,
  reviewSchema,
  workflowInvocationSchema,
  workflowObservationSchema,
  workflowPolicySchema,
  workflowWorkerResultSchema,
  type Observation,
  type WorkflowPolicy,
  type WorkerResult,
} from "./workflow-contract";

export const workflowTableDefinitions = [
  "CREATE TABLE workflow_bindings (run_id TEXT PRIMARY KEY, payload TEXT NOT NULL)",
  "CREATE TABLE workflow_policies (route_id TEXT PRIMARY KEY, payload TEXT NOT NULL)",
] as const;

const stepSchema = z.object({
  invocation: workflowInvocationSchema,
  state: z.enum(["pending", "running", "complete", "unknown", "cancelled"]),
  threadId: z.string().nullable(),
  workerResult: workflowWorkerResultSchema.nullable(),
  observation: workflowObservationSchema.nullable(),
  reason: z.string().nullable(),
});

const taskSchema = z.object({
  runId: z.string(),
  issueKey: z.string(),
  generation: z.string(),
  policy: workflowPolicySchema,
  instanceId: z.string().nullable(),
  recoveredFrom: z.string().nullable().default(null),
  rootThreadId: z.string().nullable().default(null),
  homeThreadId: z.string().nullable().default(null),
  retainedEnvironments: z.array(z.string()).default([]),
  status: z.enum(["active", "resolved", "deferred", "blocked"]),
  waiting: z.boolean().default(false),
  createdAt: z.string(),
  finishedAt: z.string().nullable().default(null),
  diagnosis: diagnosisSchema.nullable(),
  repair: completionSchema.nullable(),
  verification: verificationSchema.nullable(),
  review: reviewSchema.extend({ threadId: z.string() }).nullable(),
  merge: hostContract.workflowMerge.output.nullable(),
  plan: hostContract.workflowPlan.output
    .extend({
      releaseRequired: hostContract.workflowPlan.output.shape.releaseRequired.default(false),
    })
    .nullable(),
  release: hostContract.workflowRelease.output.nullable().default(null),
  delivery: hostContract.workflowDeliver.output.nullable(),
  deliveryPath: z.string().nullable(),
  verifiedSource: z.string().nullable().default(null),
  runtimeProof: z
    .object({
      sourceCommit: z.string(),
      passed: z.boolean(),
      evidence: z.array(z.string()),
      summary: z.string(),
    })
    .nullable(),
  steps: z.array(stepSchema),
});

export type WorkflowTask = z.infer<typeof taskSchema>;

export type WorkflowStep = z.infer<typeof stepSchema>;

export type StepPhase =
  | { kind: "pending"; workerResult: WorkerResult | null; reason: string | null }
  | {
      kind: "running";
      threadId: string;
      workerResult: WorkerResult | null;
      reason: string | null;
    }
  | {
      kind: "complete";
      threadId: string | null;
      workerResult: WorkerResult | null;
      observation: Observation;
      reason: string | null;
    }
  | {
      kind: "unknown";
      threadId: string | null;
      workerResult: WorkerResult | null;
      reason: string | null;
    }
  | {
      kind: "cancelled";
      threadId: string | null;
      workerResult: WorkerResult | null;
      reason: string | null;
    };

export function decodeStepPhase(step: WorkflowStep): StepPhase {
  switch (step.state) {
    case "pending":
      return { kind: "pending", workerResult: step.workerResult, reason: step.reason };
    case "running":
      if (step.threadId)
        return {
          kind: "running",
          threadId: step.threadId,
          workerResult: step.workerResult,
          reason: step.reason,
        };

      return { kind: "pending", workerResult: step.workerResult, reason: step.reason };
    case "complete":
      if (step.observation)
        return {
          kind: "complete",
          threadId: step.threadId,
          workerResult: step.workerResult,
          observation: step.observation,
          reason: step.reason,
        };

      return {
        kind: "unknown",
        threadId: step.threadId,
        workerResult: step.workerResult,
        reason: step.reason,
      };
    case "unknown":
      return {
        kind: "unknown",
        threadId: step.threadId,
        workerResult: step.workerResult,
        reason: step.reason,
      };
    case "cancelled":
      return {
        kind: "cancelled",
        threadId: step.threadId,
        workerResult: step.workerResult,
        reason: step.reason,
      };
    default:
      return assertNever(step.state);
  }
}

export function encodeStepPhase(step: WorkflowStep, phase: StepPhase): WorkflowStep {
  switch (phase.kind) {
    case "pending":
      return {
        ...step,
        state: "pending",
        threadId: null,
        workerResult: phase.workerResult,
        observation: null,
        reason: phase.reason,
      };
    case "running":
      return {
        ...step,
        state: "running",
        threadId: phase.threadId,
        workerResult: phase.workerResult,
        observation: null,
        reason: phase.reason,
      };
    case "complete":
      return {
        ...step,
        state: "complete",
        threadId: phase.threadId,
        workerResult: phase.workerResult,
        observation: phase.observation,
        reason: phase.reason,
      };
    case "unknown":
      return {
        ...step,
        state: "unknown",
        threadId: phase.threadId,
        workerResult: phase.workerResult,
        observation: null,
        reason: phase.reason,
      };
    case "cancelled":
      return {
        ...step,
        state: "cancelled",
        threadId: phase.threadId,
        workerResult: phase.workerResult,
        observation: null,
        reason: phase.reason,
      };
    default:
      return assertNever(phase);
  }
}

export type StepEvent =
  | { type: "step.running"; threadId: string }
  | { type: "step.submitted"; threadId: string; result: WorkerResult }
  | { type: "step.completed"; observation: Observation; reason?: string | null }
  | { type: "step.unknown"; reason: string }
  | { type: "step.cancelled" };

export function transitionStepPhase(phase: StepPhase, event: StepEvent): StepPhase {
  switch (event.type) {
    case "step.running":
      if (phase.kind === "complete" || phase.kind === "cancelled") return phase;

      return {
        kind: "running",
        threadId: event.threadId,
        workerResult: phase.workerResult,
        reason: phase.reason,
      };
    case "step.submitted":
      if (phase.kind === "complete" || phase.kind === "cancelled") return phase;

      if (phase.kind === "pending")
        return {
          kind: "running",
          threadId: event.threadId,
          workerResult: event.result,
          reason: phase.reason,
        };

      return { ...phase, threadId: event.threadId, workerResult: event.result };
    case "step.completed":
      if (phase.kind === "complete" || phase.kind === "cancelled") return phase;

      return {
        kind: "complete",
        threadId: phase.kind === "pending" ? null : phase.threadId,
        workerResult: phase.workerResult,
        observation: event.observation,
        reason: event.reason !== undefined ? event.reason : phase.reason,
      };
    case "step.unknown":
      if (phase.kind === "complete" || phase.kind === "cancelled") return phase;

      return {
        kind: "unknown",
        threadId: phase.kind === "pending" ? null : phase.threadId,
        workerResult: phase.workerResult,
        reason: event.reason,
      };
    case "step.cancelled":
      if (phase.kind === "complete" || phase.kind === "cancelled") return phase;

      return {
        kind: "cancelled",
        threadId: phase.kind === "pending" ? null : phase.threadId,
        workerResult: phase.workerResult,
        reason: phase.reason,
      };
    default:
      return assertNever(event);
  }
}

export type TaskLifecycle =
  | { kind: "active-unstarted" }
  | { kind: "active-running"; instanceId: string }
  | { kind: "active-waiting"; instanceId: string }
  | { kind: "blocked"; instanceId: string | null; waiting: boolean; finishedAt: string | null }
  | { kind: "resolved"; instanceId: string | null; finishedAt: string }
  | { kind: "deferred"; instanceId: string | null; finishedAt: string };

export function decodeTaskLifecycle(task: WorkflowTask): TaskLifecycle {
  switch (task.status) {
    case "active":
      if (task.instanceId === null) return { kind: "active-unstarted" };

      return task.waiting
        ? { kind: "active-waiting", instanceId: task.instanceId }
        : { kind: "active-running", instanceId: task.instanceId };
    case "blocked":
      return {
        kind: "blocked",
        instanceId: task.instanceId,
        waiting: task.waiting,
        finishedAt: task.finishedAt,
      };
    case "resolved":
      return {
        kind: "resolved",
        instanceId: task.instanceId,
        finishedAt: task.finishedAt ?? task.createdAt,
      };
    case "deferred":
      return {
        kind: "deferred",
        instanceId: task.instanceId,
        finishedAt: task.finishedAt ?? task.createdAt,
      };
    default:
      return assertNever(task.status);
  }
}

export function encodeTaskLifecycle(task: WorkflowTask, lifecycle: TaskLifecycle): WorkflowTask {
  switch (lifecycle.kind) {
    case "active-unstarted":
      return { ...task, status: "active", instanceId: null, waiting: false, finishedAt: null };
    case "active-running":
      return {
        ...task,
        status: "active",
        instanceId: lifecycle.instanceId,
        waiting: false,
        finishedAt: null,
      };
    case "active-waiting":
      return {
        ...task,
        status: "active",
        instanceId: lifecycle.instanceId,
        waiting: true,
        finishedAt: null,
      };
    case "blocked":
      return {
        ...task,
        status: "blocked",
        instanceId: lifecycle.instanceId,
        waiting: lifecycle.waiting,
        finishedAt: lifecycle.finishedAt,
      };
    case "resolved":
      return {
        ...task,
        status: "resolved",
        instanceId: lifecycle.instanceId,
        waiting: false,
        finishedAt: lifecycle.finishedAt,
      };
    case "deferred":
      return {
        ...task,
        status: "deferred",
        instanceId: lifecycle.instanceId,
        waiting: false,
        finishedAt: lifecycle.finishedAt,
      };
    default:
      return assertNever(lifecycle);
  }
}

const payloadRow = z.object({ payload: z.string() });

export class WorkflowStore {
  constructor(private readonly db: ReturnType<PluginApi["storage"]["database"]>) {}

  hasRun(runId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM workflow_bindings WHERE run_id=?").get(runId));
  }

  isEnabledRoute(routeId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          "SELECT 1 FROM workflow_policies WHERE route_id=? AND json_extract(payload, '$.enabled')=1",
        )
        .get(routeId),
    );
  }

  policies(): WorkflowPolicy[] {
    return this.db
      .prepare("SELECT payload FROM workflow_policies ORDER BY route_id")
      .all()
      .map((row) => workflowPolicySchema.parse(JSON.parse(payloadRow.parse(row).payload)));
  }

  tasks(): WorkflowTask[] {
    return this.db
      .prepare("SELECT payload FROM workflow_bindings ORDER BY rowid")
      .all()
      .map((row) => taskSchema.parse(JSON.parse(payloadRow.parse(row).payload)));
  }

  task(runId: string): WorkflowTask {
    const row = this.db.prepare("SELECT payload FROM workflow_bindings WHERE run_id=?").get(runId);

    if (!row) throw new Error("Workflow does not own this run");

    return taskSchema.parse(JSON.parse(payloadRow.parse(row).payload));
  }

  save(task: WorkflowTask) {
    this.db
      .prepare(
        "INSERT INTO workflow_bindings(run_id,payload) VALUES(?,?) ON CONFLICT(run_id) DO UPDATE SET payload=excluded.payload",
      )
      .run(task.runId, JSON.stringify(taskSchema.parse(task)));
  }

  savePolicy(policy: WorkflowPolicy) {
    this.db
      .prepare(
        "INSERT INTO workflow_policies VALUES(?,?) ON CONFLICT(route_id) DO UPDATE SET payload=excluded.payload",
      )
      .run(policy.routeId, JSON.stringify(workflowPolicySchema.parse(policy)));
  }

  incidents(routeId: string) {
    return this.db
      .prepare(
        "SELECT incidents.payload FROM incidents JOIN route_incidents ON route_incidents.incident_id=incidents.id WHERE route_incidents.route_id=? ORDER BY json_extract(incidents.payload, '$.lastSeen') DESC, incidents.rowid",
      )
      .all(routeId)
      .map((row) => incidentSchema.parse(JSON.parse(payloadRow.parse(row).payload)));
  }

  transaction(change: () => void) {
    this.db.transaction(change)();
  }
}
