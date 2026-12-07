import {
  type ExperimentalPluginRpcHandlerContext,
  type ExperimentalPluginRpcHandlersWithContext,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import { type JsonValue, type MachineDefinition, isJsonObject } from "./contracts/definition.js";
import {
  type RpcAttentionView,
  type RpcDraftView,
  type RpcEnvironment,
  type RpcHistoryEntry,
  type RpcInstanceView,
  stateMachinesRpc,
} from "./contracts/rpc.js";
import { type Machine, type Version } from "./data/records.js";
import {
  type DefinitionProblem,
  canonicalJson,
  compileDraft,
  DefinitionValidationError,
} from "./definition/index.js";
import { type EditorDraft } from "./definition/draft.js";
import { actorPrincipal, isLocalOwner, legacyOwnerPrincipal } from "./runtime/principal.js";
import { type Actor } from "./runtime/adapter.js";
import { StateMachineError, StateMachineService, type InstanceView } from "./service.js";
import { extractInvocationSubject } from "./subject.js";

interface RpcError {
  code: string;
  message: string;
  issues?: { path: string; message: string }[];
}

type Envelope<Value> = { ok: true; value: Value } | { ok: false; error: RpcError };

export interface RpcOptions {
  listEnvironments(projectId: string): Promise<RpcEnvironment[]>;
  acknowledgeThreadFailure?: (threadId: string, reason: string) => Promise<void>;
  onDismissException?: (instanceId: string) => void;
}

function callerActor(context?: ExperimentalPluginRpcHandlerContext): Actor {
  if (!context) throw new StateMachineError("FORBIDDEN", "An authenticated caller is required.");
  const principal = context.experimental_callerUser;

  if (principal)
    return {
      kind: "client",
      principal: {
        ...principal,
        callerSurface:
          context.callerSurface ??
          (context.experimental_caller.kind === "plugin" ? "plugin" : "app"),
      },
    };

  if (context.experimental_caller.kind === "plugin")
    return { kind: "client", principal: { ...legacyOwnerPrincipal, callerSurface: "plugin" } };
  throw new StateMachineError("FORBIDDEN", "An authenticated user is required.");
}

function requireOwnerSdk(actor: Actor): void {
  if (!isLocalOwner(actorPrincipal(actor)))
    throw new StateMachineError(
      "CAPABILITY_UNAVAILABLE",
      "Team execution requires a caller-scoped SDK. Owner execution was not used.",
    );
}

const SENTRY_WORKFLOW_PLUGINS = ["sentry", "workspace-github"] as const;

const DISMISS_EXCEPTION_PLUGINS = ["glance"] as const;

const MACHINE_LIST_PLUGINS = ["sentry", "workspace-github", "automations"] as const;

const ACTIVE_STEP_STATUSES = new Set<string>([
  "pending",
  "dispatching",
  "running",
  "result-ready",
  "cancel-requested",
  "uncertain",
]);

function uniqueThreadIds(ids: readonly (string | null)[]): string[] {
  return [...new Set(ids.filter((value): value is string => value !== null))];
}

type OptionalRpcHandlers<Contract extends typeof stateMachinesRpc> = {
  [Method in keyof Contract]: (
    input: Parameters<ExperimentalPluginRpcHandlersWithContext<Contract>[Method]>[0],
    context?: ExperimentalPluginRpcHandlerContext,
  ) => ReturnType<ExperimentalPluginRpcHandlersWithContext<Contract>[Method]>;
};

function assertCaller(
  context: ExperimentalPluginRpcHandlerContext | undefined,
  allowedPlugins: readonly string[] = [],
): void {
  if (!context || context.experimental_caller.kind === "client") return;

  if (!allowedPlugins.includes(context.experimental_caller.pluginId)) {
    throw new StateMachineError(
      "FORBIDDEN",
      "Only the Omnyo client may perform this state machine operation.",
    );
  }
}

async function attempt<Value>(operation: () => Value | Promise<Value>): Promise<Envelope<Value>> {
  try {
    return { ok: true, value: await operation() };
  } catch (error) {
    if (error instanceof StateMachineError) {
      const issues = z
        .array(z.object({ path: z.string(), message: z.string() }))
        .safeParse(error.details);

      const failure: RpcError = { code: error.code, message: error.message };

      if (issues.success) failure.issues = issues.data;

      return { ok: false, error: failure };
    }

    if (error instanceof DefinitionValidationError)
      return {
        ok: false,
        error: {
          code: "VALIDATION_FAILED",
          message: "Resolve the definition problems.",
          issues: error.problems.map(({ path, message }) => ({ path, message })),
        },
      };

    if (error instanceof z.ZodError)
      return {
        ok: false,
        error: {
          code: "VALIDATION_FAILED",
          message: "The request does not match the required fields.",
          issues: error.issues.map((issue) => ({
            path: `/${issue.path.join("/")}`,
            message: issue.message,
          })),
        },
      };

    return {
      ok: false,
      error: {
        code: "CAPABILITY_UNAVAILABLE",
        message: "This operation could not be completed. The stored workflow has not been reset.",
      },
    };
  }
}

function changes(
  current: EditorDraft,
  base: MachineDefinition | null,
): RpcDraftView["changeSummary"] {
  const statesBefore = new Map(base?.states.map((state) => [state.id, state]) ?? []);
  const statesAfter = new Map(current.states.map((state) => [state.id, state]));
  const edgesBefore = new Map(base?.transitions.map((edge) => [edge.id, edge]) ?? []);
  const edgesAfter = new Map(current.transitions.map((edge) => [edge.id, edge]));
  const stateChanges: RpcDraftView["changeSummary"]["states"]["changed"] = [];

  for (const state of current.states) {
    const previous = statesBefore.get(state.id);

    if (!previous || canonicalJson(previous) === canonicalJson(state)) continue;
    const before = new Map(Object.entries(previous));
    const after = new Map(Object.entries(state));

    const fields = [...new Set([...before.keys(), ...after.keys()])].filter((key) => {
      if (!before.has(key) || !after.has(key)) return true;

      return canonicalJson(before.get(key)) !== canonicalJson(after.get(key));
    });

    stateChanges.push({ stateId: state.id, fields });
  }

  return {
    states: {
      added: [...statesAfter.keys()].filter((key) => !statesBefore.has(key)),
      removed: [...statesBefore.keys()].filter((key) => !statesAfter.has(key)),
      changed: stateChanges,
    },
    transitions: {
      added: [...edgesAfter.keys()].filter((key) => !edgesBefore.has(key)),
      removed: [...edgesBefore.keys()].filter((key) => !edgesAfter.has(key)),
      changed: current.transitions.flatMap((edge) => {
        const before = edgesBefore.get(edge.id);

        return before && canonicalJson(before) !== canonicalJson(edge) ? [edge.id] : [];
      }),
    },
  };
}

function problems(document: EditorDraft, items: DefinitionProblem[]): RpcDraftView["problems"] {
  return items.map((problem) => {
    const segments = problem.path.split("/");
    const stateIndex = segments[1] === "states" ? Number(segments[2]) : -1;
    const transitionIndex = segments[1] === "transitions" ? Number(segments[2]) : -1;

    return {
      ...problem,
      stateId: document.states[stateIndex]?.id ?? null,
      transitionId: document.transitions[transitionIndex]?.id ?? null,
    };
  });
}

function draftView(service: StateMachineService, machineId: string, actor?: Actor): RpcDraftView {
  const draft = service.getDraft({ machineId }, actor);
  const versions = service.listVersions({ machineId }, actor);
  const latest = versions[0];
  const validation = compileDraft(draft.document);

  return {
    machineId,
    draftRevision: draft.revision,
    baseVersionNumber: latest?.number ?? null,
    document: draft.document,
    problems: problems(draft.document, validation.problems),
    changeSummary: changes(draft.document, latest?.document ?? null),
    updatedAt: draft.updatedAt,
  };
}

function versionSummary(service: StateMachineService, version: Version, actor?: Actor) {
  return {
    versionId: version.versionId,
    number: version.number,
    publishedAt: version.createdAt,
    note: version.note,
    instanceCount: service.countVersionInstances({ versionId: version.versionId }, actor),
  };
}

function instanceSummary(instance: InstanceView) {
  return {
    instanceId: instance.instanceId,
    versionId: instance.versionId,
    versionNumber: instance.versionNumber,
    lifecycle: instance.lifecycle,
    phase: instance.phase,
    stateId: instance.stateId,
    stateTitle: instance.summary,
    startedAt: instance.createdAt,
    updatedAt: instance.updatedAt,
  };
}

function machineSummary(service: StateMachineService, machine: Machine, actor?: Actor) {
  const draft = draftView(service, machine.machineId, actor);
  const change = draft.changeSummary;

  const latest = machine.publishedVersionId
    ? service.getVersion({ versionId: machine.publishedVersionId }, actor)
    : null;

  return {
    machineId: machine.machineId,
    projectId: machine.projectId,
    name: machine.name,
    description: machine.description,
    latestVersionId: latest?.versionId ?? null,
    latestVersionNumber: latest?.number ?? null,
    draftChangeCount: Math.max(
      latest && canonicalJson(latest.document) !== canonicalJson(draft.document) ? 1 : 0,
      change.states.added.length +
        change.states.removed.length +
        change.states.changed.length +
        change.transitions.added.length +
        change.transitions.removed.length +
        change.transitions.changed.length,
    ),
    instances: service.listInstances({ machineId: machine.machineId }, actor).map(instanceSummary),
    openAttentionCount: service.countMachineAttention({ machineId: machine.machineId }, actor),
    updatedAt: machine.updatedAt,
  };
}

function instanceView(
  service: StateMachineService,
  instance: InstanceView,
  actor?: Actor,
): RpcInstanceView {
  const version = service.getVersion({ versionId: instance.versionId }, actor);
  const machine = service.getDraft({ machineId: instance.machineId }, actor);

  return {
    instanceId: instance.instanceId,
    machineId: instance.machineId,
    principal: instance.principal,
    machineName: machine.document.name,
    versionId: instance.versionId,
    versionNumber: instance.versionNumber,
    latestVersionNumber: instance.latestVersionNumber,
    revision: instance.revision,
    controlRevision: instance.controlRevision,
    asOf: instance.asOf,
    lifecycle: instance.lifecycle,
    phase: instance.phase,
    pauseAfterStep: instance.pauseAfterStep,
    stateId: instance.stateId,
    entryId: instance.entryId,
    summary: instance.summary,
    pendingResultCount: instance.pendingResultCount,
    expiredWhilePaused:
      instance.lifecycle === "paused"
        ? instance.steps.flatMap((step) =>
            step.deadlineAt !== null && step.deadlineAt <= instance.asOf
              ? [
                  version.document.states.find((state) => state.id === step.stateId)?.title ??
                    step.stateId,
                ]
              : [],
          )
        : [],
    lastTransition: instance.lastTransition,
    context: instance.context.map(({ path, display, value }) => ({
      path,
      display,
      isHash: z
        .string()
        .regex(/^[a-f\d]{40}(?:[a-f\d]{24})?$/i)
        .safeParse(value).success,
    })),
    budgets: instance.budgets,
    cyclesCompleted: instance.cyclesCompleted,
    steps: instance.steps.map((step) => ({
      ...step,
      environmentLabel: step.environmentId,
      markUnknownAllowed:
        instance.lifecycle === "stopping" &&
        !step.confirmedLive &&
        ["dispatching", "running", "result-ready", "cancel-requested", "uncertain"].includes(
          step.status,
        ),
    })),
    unknownOutcomes: instance.unknownOutcomes.map((item) => ({
      ...item,
      stateId:
        instance.steps.find((step) => step.invocationId === item.invocationId)?.stateId ??
        instance.stateId,
    })),
    standingAuthority: instance.standingAuthority,
    quarantined: instance.quarantined,
    homeThreadId: instance.homeThreadId,
    definition: version.document,
  };
}

export function attentionView(
  service: StateMachineService,
  item: ReturnType<StateMachineService["listAttention"]>[number],
  actor?: Actor,
): RpcAttentionView {
  const instance = service.inspectInstance({ instanceId: item.instanceId }, actor);
  const version = service.getVersion({ versionId: instance.versionId }, actor);
  const state = version.document.states.find((candidate) => candidate.id === instance.stateId);

  const kind = z
    .enum([
      "gate",
      "uncertain",
      "retries-exhausted",
      "authority-required",
      "instance-failed",
      "non-yielding-cycle",
      "capability-unavailable",
      "agent-input",
    ])
    .parse(item.kind);

  return {
    attentionId: item.attentionId,
    kind,
    machineId: instance.machineId,
    machineName: service.getDraft({ machineId: instance.machineId }, actor).document.name,
    instanceId: item.instanceId,
    entryId: item.entryId,
    stateId: instance.stateId,
    stateTitle: state?.title ?? instance.stateId,
    invocationId: item.invocationId,
    revision: instance.revision,
    title: item.title,
    bodyMarkdown: item.bodyMarkdown,
    evidenceSummary: item.evidenceSummary,
    cause: item.cause,
    homeThreadId: instance.homeThreadId,
    createdAt: item.createdAt,
    decisions: item.decisions.map((decision) => {
      const target =
        decision.targetStateId === null
          ? null
          : (version.document.states.find((candidate) => candidate.id === decision.targetStateId) ??
            null);

      return {
        ...decision,
        evidenceRequired: kind !== "uncertain" && decision.evidenceRequired,
        targetTitle:
          decision.targetStateId === null || target?.kind === "choice"
            ? null
            : (target?.title ?? decision.targetStateId),
        evidencePrompt:
          state?.kind === "manual"
            ? (state.decisions.find((candidate) => candidate.id === decision.name)
                ?.evidencePrompt ?? "")
            : kind !== "uncertain" && decision.evidenceRequired
              ? "Describe the verified outcome and evidence."
              : "",
        acknowledgement:
          target && "effect" in target && target.effect === "external-write"
            ? `I understand “${target.title}” can make external changes.`
            : null,
      };
    }),
  };
}

function stringField(data: JsonValue, key: string): string | null {
  if (!isJsonObject(data)) return null;
  const parsed = z.string().safeParse(data[key]);

  return parsed.success ? parsed.data : null;
}

function attentionOpenedText(kind: string): string {
  switch (kind) {
    case "gate":
      return "Waiting for your decision";
    case "uncertain":
      return "Outcome unknown";
    case "retries-exhausted":
      return "Retries used up";
    case "authority-required":
      return "Needs approval Omnyo can't verify";
    case "instance-failed":
      return "Run stopped on an error";
    case "non-yielding-cycle":
      return "Cycle limit reached";
    case "capability-unavailable":
      return "Capability unavailable";
    case "agent-input":
      return "The step's agent asked a question";
    default:
      return "Needs attention";
  }
}

type HistoryItem = ReturnType<StateMachineService["listHistory"]>["items"][number];

const stepHistoryKinds = new Set(["attempt-ended", "result-ready", "dispatch", "retired"]);

const plainHistoryKindSchema = z.enum(["transition", "event", "control", "decision"]);

function historyKind(item: HistoryItem, attentionKind: string | null): RpcHistoryEntry["kind"] {
  if (stepHistoryKinds.has(item.kind)) return "step";

  if (item.kind === "started") return "control";

  if (attentionKind === "gate") return "decision";

  const plain = plainHistoryKindSchema.safeParse(item.kind);

  return plain.success ? plain.data : "problem";
}

function historyText(item: HistoryItem, attentionKind: string | null): string {
  if (item.kind === "transition")
    return `${stringField(item.data, "from") ?? "State"} → ${stringField(item.data, "to") ?? "state"}`;

  if (item.kind === "dispatch") return "Step started";

  if (item.kind === "retired") return "Step closed";

  if (attentionKind !== null) return attentionOpenedText(attentionKind);

  const operation = stringField(item.data, "operation");

  if (operation) return `Control: ${operation}`;

  const decision = stringField(item.data, "decision");

  if (decision) return `Decision: ${decision}`;

  if (item.kind === "result-ready") return "Result submitted · finishing";

  const status = stringField(item.data, "status");

  if (status) return `Step ${status}`;

  return (
    stringField(item.data, "type") ??
    (item.kind === "started" ? "Instance started" : (stringField(item.data, "title") ?? item.kind))
  );
}

function historyEntry(item: HistoryItem): RpcHistoryEntry {
  const attentionKind = item.kind === "problem" ? stringField(item.data, "kind") : null;
  const kind = historyKind(item, attentionKind);
  const client = item.kind === "control" || item.kind === "decision" || item.kind === "started";
  const to = stringField(item.data, "to");
  const status = stringField(item.data, "status");
  const text = historyText(item, attentionKind);

  return {
    seq: item.sequence,
    at: item.at,
    kind,
    actor: client ? { kind: "client" } : { kind: "system" },
    text,
    stateId: to ?? stringField(item.data, "stateId"),
    invocationId: stringField(item.data, "invocationId"),
    disposition: stringField(item.data, "disposition"),
    coalescedCount: 0,
    detail: isJsonObject(item.data)
      ? Object.entries(item.data).map(([label, value]) => ({ label, value: canonicalJson(value) }))
      : [{ label: "Data", value: canonicalJson(item.data) }],
    problem:
      kind === "problem" || status === "failed" || status === "timed-out" || status === "uncertain",
  };
}

export function createStateMachineRpcHandlers(
  service: StateMachineService,
  options: RpcOptions,
): OptionalRpcHandlers<typeof stateMachinesRpc> {
  const handle =
    <Input, Output>(
      run: (input: Input, actor: Actor) => Output | Promise<Output>,
      allowed: readonly string[] = [],
    ) =>
    (input: Input, context?: ExperimentalPluginRpcHandlerContext) =>
      attempt(() => {
        assertCaller(context, allowed);

        return run(input, callerActor(context));
      });

  const handleWorkflow = <Input, Output>(
    run: (input: Input, actor: Actor) => Output | Promise<Output>,
  ) => handle(run, SENTRY_WORKFLOW_PLUGINS);

  const historyPageCursor = <T>(items: T[], limit: number, nextCursor: number | null) =>
    items.length === limit ? nextCursor : null;

  return {
    sm_machine_list: handle(
      (input, actor) =>
        service
          .listMachines({ projectId: input.projectId ?? undefined, limit: input.limit }, actor)
          .map((machine) => machineSummary(service, machine, actor)),
      MACHINE_LIST_PLUGINS,
    ),
    sm_sidebar_list: handle((input, actor) =>
      service
        .listMachines({ projectId: input.projectId ?? undefined, limit: input.limit ?? 200 }, actor)
        .map((machine) => {
          const instances = service.listInstances(
            { machineId: machine.machineId, limit: 100 },
            actor,
          );

          const attentionItems = service.listAttention(
            { machineId: machine.machineId, limit: 100 },
            actor,
          );

          const attentionByInstance = new Map<string, number>();

          for (const item of attentionItems) {
            attentionByInstance.set(
              item.instanceId,
              (attentionByInstance.get(item.instanceId) ?? 0) + 1,
            );
          }

          return {
            machineId: machine.machineId,
            projectId: machine.projectId,
            name: machine.name,
            openAttentionCount: service.countMachineAttention(
              { machineId: machine.machineId },
              actor,
            ),
            instances: instances.map((instance) => {
              const threadInvocations = service.listInstanceThreadInvocations(
                instance.instanceId,
                actor,
              );

              const skippedInvocations = service.listSkippedInvocations(instance.instanceId, actor);
              const skippedIds = new Set(skippedInvocations.map((item) => item.invocationId));

              const cycleMap = new Map<
                string,
                {
                  key: string;
                  label: string;
                  title: string | null;
                  updatedAt: number;
                  steps: {
                    invocationId: string;
                    threadId: string;
                    stateId: string;
                    stateTitle: string;
                    status: (typeof threadInvocations)[number]["status"];
                    attempt: number;
                    dispatchedAt: number | null;
                    failureReason: string | null;
                    dismissedAt: number | null;
                    skipped: boolean;
                  }[];
                }
              >();

              for (const inv of threadInvocations) {
                if (!inv.threadId) continue;
                const subject = extractInvocationSubject(inv.context, inv.entryId);
                const timestamp = inv.dispatchedAt || instance.updatedAt;
                const existing = cycleMap.get(subject.key);

                const step = {
                  invocationId: inv.invocationId,
                  threadId: inv.threadId,
                  stateId: inv.state.id,
                  stateTitle: inv.state.title,
                  status: inv.status,
                  attempt: inv.attempt,
                  dispatchedAt: inv.dispatchedAt || null,
                  failureReason: inv.failureReason ?? null,
                  dismissedAt: inv.dismissedAt ?? null,
                  skipped: skippedIds.has(inv.invocationId),
                };

                if (existing) {
                  existing.steps.push(step);

                  if (timestamp > existing.updatedAt) existing.updatedAt = timestamp;

                  if (!existing.title && subject.title) existing.title = subject.title;
                } else {
                  cycleMap.set(subject.key, {
                    key: subject.key,
                    label: subject.label,
                    title: subject.title,
                    updatedAt: timestamp,
                    steps: [step],
                  });
                }
              }

              const cycles = [...cycleMap.values()]
                .map((cycle) => ({
                  ...cycle,
                  steps: [...cycle.steps].sort(
                    (left, right) =>
                      (left.dispatchedAt ?? 0) - (right.dispatchedAt ?? 0) ||
                      left.attempt - right.attempt ||
                      left.invocationId.localeCompare(right.invocationId),
                  ),
                }))
                .sort(
                  (left, right) =>
                    right.updatedAt - left.updatedAt || left.key.localeCompare(right.key),
                );

              const stepThreadIds = uniqueThreadIds([
                ...instance.steps.map((step) => step.threadId),
                ...threadInvocations.map((inv) => inv.threadId),
              ]);

              return {
                instanceId: instance.instanceId,
                lifecycle: instance.lifecycle,
                phase: instance.phase,
                stateId: instance.stateId,
                stateTitle: instance.summary,
                homeThreadId: instance.homeThreadId,
                openAttentionCount: attentionByInstance.get(instance.instanceId) ?? 0,
                skippedExceptionCount: skippedInvocations.filter(
                  (item) => item.dismissedAt === null,
                ).length,
                activeStepThreadIds: uniqueThreadIds(
                  instance.steps
                    .filter((step) => ACTIVE_STEP_STATUSES.has(step.status))
                    .map((step) => step.threadId),
                ),
                stepThreadIds,
                cycles,
                updatedAt: instance.updatedAt,
              };
            }),
            updatedAt: machine.updatedAt,
          };
        }),
    ),
    sm_machine_create: handleWorkflow((input, actor) => ({
      machineId: service.createMachine(input, actor).machineId,
    })),
    sm_machine_draft_get: handleWorkflow((input, actor) =>
      draftView(service, input.machineId, actor),
    ),
    sm_machine_draft_save: handleWorkflow((input, actor) => {
      service.saveDraft(input, actor);

      return draftView(service, input.machineId, actor);
    }),
    sm_machine_validate: handleWorkflow((input, actor) => {
      const checked = service.validateDraft(input, actor);
      const draft = draftView(service, input.machineId, actor);

      return {
        revision: draft.draftRevision,
        problems: problems(draft.document, checked.problems),
        nextVersionNumber: (draft.baseVersionNumber ?? 0) + 1,
        changeSummary: draft.changeSummary,
      };
    }),
    sm_machine_publish: handleWorkflow((input, actor) => {
      const version = service.publishVersion(input, actor);

      return { versionId: version.versionId, number: version.number };
    }),
    sm_machine_versions: handleWorkflow((input, actor) =>
      service.listVersions(input, actor).map((version) => versionSummary(service, version, actor)),
    ),
    sm_machine_version_get: handleWorkflow((input, actor) => {
      const version = service.getVersion(input, actor);

      if (version.machineId !== input.machineId)
        throw new StateMachineError(
          "SCOPE_MISMATCH",
          "The version belongs to a different machine.",
        );

      return {
        ...versionSummary(service, version, actor),
        machineId: version.machineId,
        definition: version.document,
      };
    }),
    sm_machine_export: handle((input, actor) => ({
      definition: service.exportDefinition(input, actor),
    })),
    sm_instance_list: handleWorkflow((input, actor) =>
      service.listInstances(input, actor).map(instanceSummary),
    ),
    sm_instance_start: handleWorkflow(async ({ home, ...input }, actor) => {
      service.getDraft({ machineId: input.machineId }, actor);
      requireOwnerSdk(actor);

      return {
        instanceId: (
          await service.startInstance(
            {
              ...input,
              home:
                home?.kind === "thread"
                  ? { kind: "thread", threadId: home.threadId }
                  : { kind: "new", title: home?.title ?? null },
            },
            actor,
          )
        ).instanceId,
      };
    }),
    sm_instance_inspect: handleWorkflow((input, actor) =>
      instanceView(service, service.inspectInstance(input, actor), actor),
    ),
    sm_instance_control: (input, context) => {
      const operation = input.operation;

      const allowWorkflow = operation.kind !== "mark-unknown" && operation.kind !== "cancel-step";

      return handle(
        (_input, actor) => {
          const specific = allowWorkflow
            ? {}
            : { entryId: operation.entryId, invocationId: operation.invocationId };

          const unknown =
            operation.kind === "mark-unknown"
              ? {
                  expectedRevision: operation.expectedRevision,
                  evidence: operation.evidence,
                  reason: operation.reason ?? "Outcome could not be verified",
                  acknowledged: operation.acknowledged,
                }
              : {};

          return instanceView(
            service,
            service.controlInstance(
              {
                instanceId: input.instanceId,
                expectedControlRevision: input.expectedControlRevision,
                operation: operation.kind,
                requestId: input.requestId,
                ...specific,
                ...unknown,
              },
              actor,
            ),
            actor,
          );
        },
        allowWorkflow ? SENTRY_WORKFLOW_PLUGINS : [],
      )(input, context);
    },
    sm_instance_signal: handleWorkflow((input, actor) => ({
      eventId: service.signalInstance(
        {
          instanceId: input.instanceId,
          entryId: input.entryId,
          subscriptionId: input.subscriptionId,
          epoch: input.epoch,
          sourceId: input.sourceId ?? "Omnyo client",
          eventId: input.eventId ?? input.requestId,
          subject: input.subject ?? input.entryId,
          type: input.eventType,
          payload: input.payload,
          requestId: input.requestId,
        },
        actor,
      ).eventId,
    })),
    sm_attention_list: handle((input, actor) =>
      service
        .listAttention(
          { instanceId: input.instanceId ?? undefined, machineId: input.machineId ?? undefined },
          actor,
        )
        .map((item) => attentionView(service, item, actor)),
    ),
    sm_attention_resolve: handle(async (input, actor) => {
      await service.resolveAttention(input, actor);

      return { resolved: true as const };
    }),
    sm_history_list: handle((input, actor) => {
      const kinds = input.kinds.flatMap((kind) =>
        kind === "step"
          ? ["result-ready", "attempt-ended"]
          : kind === "control"
            ? ["started", "control"]
            : [kind],
      );

      const page = service.listHistory(
        {
          instanceId: input.instanceId,
          before: input.before ?? undefined,
          after: input.after,
          limit: input.limit,
          kinds,
        },
        actor,
      );

      return {
        entries: page.items.map(historyEntry),
        nextCursor: historyPageCursor(page.items, input.limit, page.nextCursor),
      };
    }),
    sm_state_history: handle((input, actor) => {
      const page = service.listStateHistory(
        {
          instanceId: input.instanceId,
          stateId: input.stateId ?? undefined,
          before: input.before ?? undefined,
          after: input.after,
          limit: input.limit,
        },
        actor,
      );

      return {
        visits: page.items.map((entry) => ({
          entryId: entry.entryId,
          enteredAt: entry.enteredAt,
          exitedAt: entry.exitedAt,
          exitTrigger: entry.exitTrigger,
          attempts: entry.attempts,
        })),
        nextCursor: historyPageCursor(page.items, input.limit, page.nextCursor),
        retainedSince: page.retainedSince,
      };
    }),
    sm_events_catalog: handleWorkflow((input, actor) => {
      const instance = service.inspectInstance(input, actor);

      return service.eventCatalog(input, actor).map((entry) => ({
        eventType: entry.eventType,
        label: entry.label,
        source: entry.source,
        personOnly: entry.personOnly,
        subscriptionId: entry.subscriptionId,
        epoch: entry.epoch,
        stateIds: [instance.stateId],
      }));
    }),
    sm_log_read: handle(async (input, actor) => {
      const page = await service.readLog(input, actor);

      return {
        ...page,
        nextCursor:
          page.nextCursor === input.cursor && page.text.length === 0 ? null : page.nextCursor,
      };
    }),
    sm_environment_list: handle((input, actor) => {
      requireOwnerSdk(actor);

      return options.listEnvironments(input.projectId);
    }),
    sm_exception_dismiss: handle(async (input, actor) => {
      const result = service.dismissSkippedInvocation(input, actor);
      options.onDismissException?.(input.instanceId);

      if (result.threadId && options.acknowledgeThreadFailure) {
        try {
          await options.acknowledgeThreadFailure(
            result.threadId,
            "Dismissed skipped state machine exception",
          );
        } catch {
          // Best-effort acknowledgement: already acknowledged or absent failure rows must not fail dismiss.
        }
      }

      return { dismissedAt: result.dismissedAt };
    }, DISMISS_EXCEPTION_PLUGINS),
  };
}

export type StateMachineRpcHandlers = ReturnType<typeof createStateMachineRpcHandlers>;

export function registerStateMachineRpc(
  api: PluginApi,
  service: StateMachineService,
  options: RpcOptions,
): StateMachineRpcHandlers {
  const handlers = createStateMachineRpcHandlers(service, options);

  api.rpc.register(stateMachinesRpc, handlers, {
    experimental_discoverable: true,
    experimental_description:
      "Durable State Machines definitions, instances, decisions and execution history.",
  });

  return handlers;
}
