import { z } from "zod";
import { waitDecision, type WaitDecision, type WaitRequest } from "./bot-wait.js";
import type Database from "better-sqlite3";
import {
  createGithubAutoSolveDraft,
  createGithubWatcherDraft,
  createLocalCheckLoop,
  createReleaseLoopDraft,
  createSentryAutoSolveDraft,
} from "../templates/index.js";
import {
  machineSchema,
  draftViewSchema,
  instanceViewSchema,
  versionSchema,
  instanceSchema,
  entrySchema,
  subscriptionSchema,
  inboxEventSchema,
  invocationSchema,
  attentionSchema,
  valueRowSchema,
  numberRowSchema,
  countRowSchema,
  idRowSchema,
  sequenceRowSchema,
  environmentRowSchema,
  receiptSchema,
  historyRowSchema,
  checkpointSchema,
  type Machine,
  type Version,
  type Instance,
  type Entry,
  type Subscription,
  type InboxEvent,
  type Invocation,
  type AttentionItem,
  type AttentionCause,
} from "./data/records.js";

export type { AttentionItem, AttentionCause } from "./data/records.js";

import { createHash, randomUUID } from "node:crypto";
import {
  isJsonObject,
  jsonValueSchema,
  type JsonObject,
  type JsonValue,
  type MachineDefinition,
  type StateDefinition,
} from "./contracts/definition.js";
import {
  canonicalJson,
  validateDefinition,
  compileDraft,
  createEmptyDraft,
  parseDraft,
  selectTransition,
  applyContextPatch,
} from "./definition/index.js";
import { semanticHash, snapshotHash } from "./definition/hash.js";
import { githubWorkflowOutcomes } from "./contracts/github-workflow.js";
import { parseActionResult } from "./contracts/result.js";
import { extractInvocationSubject } from "./subject.js";
import { migrateStateMachines, row, rows, type StateMachineDatabase } from "./data/store.js";
import { runtimeLimits as limits } from "./settings.js";
import { agentPreflightFailure } from "./runtime/adapter.js";
import type {
  Actor,
  AttemptStatus,
  HomeThreadRequest,
  InvocationObservation,
  InvocationResult,
  StartOutcome,
  StateMachineAdapter,
  StartHome,
} from "./runtime/adapter.js";
import { actorPrincipal, isLocalOwner } from "./runtime/principal.js";
import { DispatcherLoop } from "./runtime/dispatcher-loop.js";
import {
  applyInstanceRunState,
  decodeInstanceRunState,
  transitionInstanceRun,
  type InstanceRunEvent,
} from "./runtime/instance-lifecycle.js";
import {
  decodeInvocation,
  encodeInvocation,
  isInvocationTerminal,
  transitionInvocation,
  type CancelReason,
  type InvocationEvent,
} from "./runtime/invocation-lifecycle.js";

export type { StartHome } from "./runtime/adapter.js";

interface AuthorityDecision {
  allowed: boolean;
  reference?: string;
  scope?: string;
}

const ISSUE_KEY_FIELDS = ["issueKey", "shortId", "eventKey", "issueUrl", "eventUrl"] as const;

const SEMANTIC_ISSUE_KEY_SCHEMA = z.string().trim().min(1);

const RECOVERY_STEP_STATUSES = new Set<AttemptStatus>([
  "pending",
  "dispatching",
  "running",
  "result-ready",
  "cancel-requested",
  "uncertain",
  "succeeded",
]);

const LEGACY_MODEL_REJECTION =
  "CAPABILITY_UNAVAILABLE: selected model or reasoning level unavailable";

// Older releases threw this exact error after admission but before threads.spawn.
// Only an explicit check with the original rejection and an exhaustive worker
// lookup may settle that case. Missing workers alone never release ownership.
function reconcileObservation(
  invocation: Invocation,
  attention: AttentionItem,
  observed: InvocationObservation | null,
  firstPreflightGeneration: number,
): { observation: InvocationObservation; receivedAt?: number } | null {
  if (!observed || observed.confirmedLive) return null;

  if (observed.status === "quiescent") return { observation: observed };
  const { cause } = attention;

  if (
    invocation.generation >= firstPreflightGeneration ||
    observed.status !== "not-found" ||
    observed.threadId ||
    observed.result ||
    invocation.state.kind !== "agent" ||
    invocation.state.effect === "external-write" ||
    invocation.status !== "uncertain" ||
    !invocation.owned ||
    invocation.confirmedLive ||
    invocation.threadId !== null ||
    invocation.receivedAt !== null ||
    invocation.candidate !== null ||
    invocation.attempt !== 1 ||
    invocation.unknownAcknowledged ||
    attention.kind !== "uncertain" ||
    attention.entryId !== invocation.entryId ||
    attention.bodyMarkdown !== LEGACY_MODEL_REJECTION ||
    cause?.reason !== LEGACY_MODEL_REJECTION ||
    cause.threadId !== null ||
    cause.invocationId !== invocation.invocationId ||
    cause.stateId !== invocation.state.id ||
    cause.outcome !== "uncertain" ||
    cause.at < invocation.dispatchedAt ||
    cause.at > invocation.deadlineAt
  )
    return null;

  return { observation: agentPreflightFailure(LEGACY_MODEL_REJECTION), receivedAt: cause.at };
}

function semanticIssueKey(context: JsonObject): string | null {
  for (const field of ISSUE_KEY_FIELDS) {
    const parsed = SEMANTIC_ISSUE_KEY_SCHEMA.safeParse(context[field]);

    if (parsed.success) return `${field}:${parsed.data}`;
  }

  return null;
}

export class StateMachineError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details: JsonValue = null,
  ) {
    super(message);
    this.name = "StateMachineError";
  }
}

export interface ServiceOptions {
  database: StateMachineDatabase;
  adapter: StateMachineAdapter;
  clock?: () => number;
  onChange?: (change: { kind: string; id: string; revision: number }) => void;
}

export interface InstanceView extends z.infer<typeof instanceViewSchema> {}

const activeRowSchema = z.object({ instance_id: z.string(), document: z.string() });

function id(prefix: string): string {
  return `${prefix}_${randomUUID()}`;
}

function hash<T>(value: T): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function fail(code: string, message: string, details: JsonValue = null): never {
  throw new StateMachineError(code, message, details);
}

function boundJson<T>(value: T, bytes: number): void {
  if (Buffer.byteLength(canonicalJson(value)) > bytes)
    fail("OUTPUT_LIMIT", `Value exceeds ${bytes} bytes.`);
}

function needString(value: string, label: string): void {
  if (!z.string().trim().min(1).max(256).safeParse(value).success)
    fail("VALIDATION_FAILED", `${label} is required.`);
}

export class StateMachineService {
  private readonly db: StateMachineDatabase;
  private readonly statements = new Map<string, Database.Statement>();
  private readonly versions = new Map<string, Version>();
  private readonly adapter: StateMachineAdapter;
  private readonly clock: () => number;
  private readonly generation: number;
  private readonly onChange: ServiceOptions["onChange"];
  private readonly loop = new DispatcherLoop();
  private activeCursor = "";
  constructor(options: ServiceOptions) {
    this.db = options.database;
    this.adapter = options.adapter;
    this.clock = options.clock ?? Date.now;
    this.onChange = options.onChange;
    migrateStateMachines(this.db);
    this.generation = this.db.transaction(() => {
      this.query(
        "INSERT INTO sm_meta(key,value) VALUES('generation',1) ON CONFLICT(key) DO UPDATE SET value=value+1",
      ).run();

      this.query(
        "INSERT OR IGNORE INTO sm_meta(key,value) SELECT 'first_agent_preflight_generation',value FROM sm_meta WHERE key='generation'",
      ).run();

      return valueRowSchema.parse(
        this.query("SELECT value FROM sm_meta WHERE key='generation'").get(),
      ).value;
    })();
    this.reconcileStoppedGates();
  }
  private transitionRun(instance: Instance, event: InstanceRunEvent): void {
    applyInstanceRunState(instance, transitionInstanceRun(decodeInstanceRunState(instance), event));
  }
  private stepInvocation(invocation: Invocation, event: InvocationEvent): Invocation {
    return encodeInvocation(transitionInvocation(decodeInvocation(invocation), event));
  }
  private resolveStoppedGates(instance: Instance): boolean {
    if (instance.lifecycle !== "stopped") return false;
    const now = this.clock();

    return (
      this.query(
        "UPDATE sm_attention SET resolved_at=?,document=json_set(document,'$.resolvedAt',?) WHERE instance_id=? AND entry_id=? AND resolved_at IS NULL AND json_extract(document,'$.kind') IN ('gate','authority-required','agent-input')",
      ).run(now, now, instance.instanceId, instance.entryId).changes > 0
    );
  }
  private reconcileStoppedGates(): void {
    const instances = this.activeRows(
      instanceSchema,
      this.query(
        "SELECT i.id AS instance_id,i.document FROM sm_instances i WHERE i.lifecycle='stopped' AND EXISTS(SELECT 1 FROM sm_attention a WHERE a.instance_id=i.id AND a.entry_id=json_extract(i.document,'$.entryId') AND a.resolved_at IS NULL AND json_extract(a.document,'$.kind') IN ('gate','authority-required','agent-input'))",
      ).all(),
    );

    for (const original of instances) {
      const revision = this.tx(() => {
        const instance = this.instance(original.instanceId);

        if (!this.resolveStoppedGates(instance)) return null;
        instance.revision++;
        this.saveInstance(instance);

        return instance.revision;
      });

      if (revision !== null) this.changed("instance", original.instanceId, revision);
    }
  }
  private query(sql: string): Database.Statement {
    const existing = this.statements.get(sql);

    if (existing) return existing;
    const statement = this.db.prepare(sql);
    this.statements.set(sql, statement);

    return statement;
  }
  private tx<T>(operation: () => T): T {
    return this.db.transaction(() => {
      if (
        valueRowSchema.parse(this.query("SELECT value FROM sm_meta WHERE key='generation'").get())
          .value !== this.generation
      )
        fail("CAPABILITY_UNAVAILABLE", "This dispatcher has been replaced.");

      return operation();
    })();
  }
  private machine(machineId: string): Machine {
    return (
      row(
        machineSchema,
        this.query("SELECT document FROM sm_machines WHERE id=?").get(machineId),
      ) ?? fail("NOT_FOUND", "Machine not found.")
    );
  }
  private ownedMachine(machineId: string, actor?: Actor): void {
    if (
      actor?.kind === "worker" ||
      !this.query(
        "SELECT 1 FROM sm_machines WHERE id=? AND COALESCE(json_extract(document,'$.ownerUserId'),'local-owner')=?",
      ).get(machineId, actorPrincipal(actor).userId)
    )
      fail("NOT_FOUND", "Machine not found.");
  }
  private ownedInstance(instanceId: string, actor?: Actor): void {
    const principal = actorPrincipal(actor);

    const owned = this.query(
      "SELECT i.id FROM sm_instances i JOIN sm_machines m ON m.id=i.machine_id WHERE i.id=? AND CASE WHEN json_valid(i.document) THEN COALESCE(json_extract(i.document,'$.principal.userId'),'local-owner')=? ELSE 1 END AND COALESCE(json_extract(m.document,'$.ownerUserId'),'local-owner')=?",
    ).get(instanceId, principal.userId, principal.userId);

    if (actor?.kind === "worker" || !owned) fail("NOT_FOUND", "Instance not found.");
  }
  private version(versionId: string): Version {
    const cached = this.versions.get(versionId);

    if (cached) return cached;

    const version =
      row(
        versionSchema,
        this.query("SELECT document FROM sm_versions WHERE id=?").get(versionId),
      ) ?? fail("NOT_FOUND", "Version not found.");

    this.versions.set(versionId, version);

    return version;
  }
  private quarantine(instanceId: string): void {
    this.tx(() =>
      this.query(
        "INSERT OR IGNORE INTO sm_quarantine(instance_id,code,reference,created_at) VALUES(?,?,?,?)",
      ).run(instanceId, "CORRUPT_RECORD", instanceId, this.clock()),
    );
  }
  private activeRows<T, Input>(schema: z.ZodType<T>, inputs: Input[]): T[] {
    const result: T[] = [];

    for (const input of inputs) {
      const envelope = activeRowSchema.parse(input);

      try {
        result.push(schema.parse(JSON.parse(envelope.document)));
      } catch {
        this.quarantine(envelope.instance_id);
      }
    }

    return result;
  }
  private instance(instanceId: string): Instance {
    if (this.query("SELECT instance_id FROM sm_quarantine WHERE instance_id=?").get(instanceId))
      fail(
        "CAPABILITY_UNAVAILABLE",
        "This instance is quarantined. Its state and owned work were preserved.",
        { reference: instanceId },
      );

    try {
      return (
        row(
          instanceSchema,
          this.query("SELECT document FROM sm_instances WHERE id=?").get(instanceId),
        ) ?? fail("NOT_FOUND", "Instance not found.")
      );
    } catch (error) {
      if (error instanceof StateMachineError) throw error;
      this.quarantine(instanceId);
      fail("CAPABILITY_UNAVAILABLE", "The instance record is corrupt. It has not been reset.", {
        reference: instanceId,
      });
    }
  }
  private definition(instance: Instance): MachineDefinition {
    return this.version(instance.versionId).document;
  }
  private state(instance: Instance): StateDefinition {
    return (
      this.definition(instance).states.find((state) => state.id === instance.stateId) ??
      fail("VALIDATION_FAILED", "Pinned state is missing.")
    );
  }
  private saveInstance(instance: Instance): void {
    instance.updatedAt = this.clock();
    this.query(
      "INSERT INTO sm_instances(id,machine_id,version_id,project_id,environment_id,lifecycle,updated_at,document) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET lifecycle=excluded.lifecycle,updated_at=excluded.updated_at,document=excluded.document",
    ).run(
      instance.instanceId,
      instance.machineId,
      instance.versionId,
      instance.projectId,
      instance.environmentId,
      instance.lifecycle,
      instance.updatedAt,
      JSON.stringify(instance),
    );
  }
  private saveMachine(machine: Machine): void {
    this.query(
      "INSERT INTO sm_machines(id,project_id,updated_at,document) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,document=excluded.document",
    ).run(machine.machineId, machine.projectId, machine.updatedAt, JSON.stringify(machine));
  }
  private saveInvocation(invocation: Invocation): void {
    this.query(
      "INSERT INTO sm_invocations(id,instance_id,entry_id,status,environment_id,owned,retired,due_at,document) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,owned=excluded.owned,retired=excluded.retired,due_at=excluded.due_at,document=excluded.document",
    ).run(
      invocation.invocationId,
      invocation.instanceId,
      invocation.entryId,
      invocation.status,
      invocation.environmentId,
      invocation.owned ? 1 : 0,
      invocation.retired ? 1 : 0,
      invocation.dueAt,
      JSON.stringify(invocation),
    );
  }
  private invocations(instanceId: string): Invocation[] {
    return rows(
      invocationSchema,
      this.query(
        "SELECT document FROM sm_invocations WHERE instance_id=? AND entry_id=? UNION SELECT document FROM sm_invocations WHERE instance_id=? AND owned=1",
      ).all(instanceId, this.instance(instanceId).entryId, instanceId),
    );
  }
  private saveSubscription(subscription: Subscription): void {
    this.query(
      "INSERT INTO sm_subscriptions(id,instance_id,entry_id,document) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document",
    ).run(
      subscription.subscriptionId,
      subscription.instanceId,
      subscription.entryId,
      JSON.stringify(subscription),
    );
  }
  private subscriptions(instanceId: string, entryId: string): Subscription[] {
    return rows(
      subscriptionSchema,
      this.query("SELECT document FROM sm_subscriptions WHERE instance_id=? AND entry_id=?").all(
        instanceId,
        entryId,
      ),
    );
  }
  private history(instance: Instance, kind: string, data: JsonValue): void {
    this.query("INSERT INTO sm_history(instance_id,kind,created_at,document) VALUES(?,?,?,?)").run(
      instance.instanceId,
      kind,
      this.clock(),
      JSON.stringify(data),
    );
  }
  private request<T, P>(
    scope: string,
    requestId: string,
    payload: P,
    resultSchema: z.ZodType<T>,
    operation: () => T,
  ): T {
    needString(requestId, "requestId");
    const payloadHash = hash(payload);

    const stored = this.query(
      "SELECT payload_hash,document FROM sm_requests WHERE scope=? AND request_id=?",
    ).get(scope, requestId);

    const existing = stored ? receiptSchema.parse(stored) : null;

    if (existing) {
      if (existing.payload_hash !== payloadHash)
        fail("EVENT_ID_CONFLICT", "The request ID was already used with different input.");

      return resultSchema.parse(JSON.parse(existing.document));
    }

    const result = resultSchema.parse(operation());
    this.query(
      "INSERT INTO sm_requests(scope,request_id,payload_hash,document,created_at) VALUES(?,?,?,?,?)",
    ).run(scope, requestId, payloadHash, JSON.stringify(result), this.clock());

    return result;
  }
  private changed(kind: string, idValue: string, revision: number): void {
    this.wake();
    this.onChange?.({ kind, id: idValue, revision });
  }
  createMachine(
    input: {
      projectId: string;
      name: string;
      description?: string;
      requestId: string;
      document?: unknown;
      template?:
        | "blank"
        | "release-loop"
        | "local-check-loop"
        | "sentry-auto-solve"
        | "github-watcher"
        | "github-auto-solve";
      environmentId?: string;
      defaultExecution?: {
        providerId: string;
        model: string;
        reasoningLevel: string;
        serviceTier?: string;
      };
      checkEveryMs?: number;
      initialContext?: JsonObject;
    },
    actor?: Actor,
  ): Machine {
    needString(input.projectId, "projectId");
    needString(input.name, "name");

    const result = this.tx(() =>
      this.request(
        actorPrincipal(actor).userId === "local-owner"
          ? `create:${input.projectId}`
          : `create:user:${JSON.stringify([actorPrincipal(actor).userId, input.projectId])}`,
        input.requestId,
        input,
        machineSchema,
        () => {
          const machineId = id("mch");

          if (input.template === "local-check-loop")
            needString(input.environmentId ?? "", "environmentId");

          const workflow =
            input.template === "github-watcher"
              ? createGithubWatcherDraft
              : input.template === "github-auto-solve"
                ? createGithubAutoSolveDraft
                : input.template === "sentry-auto-solve"
                  ? createSentryAutoSolveDraft
                  : null;

          const document = workflow
            ? workflow({
                machineId,
                name: input.name,
                description: input.description || undefined,
                environmentId: input.environmentId,
                defaultExecution: input.defaultExecution,
                checkEveryMs: input.checkEveryMs,
                initialContext: input.initialContext,
              })
            : input.template === "release-loop"
              ? createReleaseLoopDraft({
                  machineId,
                  name: input.name,
                  environmentId: input.environmentId,
                })
              : input.template === "local-check-loop"
                ? createLocalCheckLoop({
                    machineId,
                    name: input.name,
                    environmentId: input.environmentId ?? "",
                  })
                : createEmptyDraft({
                    machineId,
                    name: input.name,
                    description: input.description,
                  });

          if (input.description !== undefined && input.description.length > 0)
            document.description = input.description;

          let importedDocument = document;

          if (input.document !== undefined) {
            const rawJson = jsonValueSchema.parse(input.document);

            if (isJsonObject(rawJson)) {
              const patched: JsonObject = {
                ...rawJson,
                machineId,
                name: input.name,
              };

              if (input.description !== undefined && input.description.length > 0)
                patched.description = input.description;

              importedDocument = parseDraft(patched);
            } else {
              importedDocument = parseDraft(input.document);
            }
          }

          const machine: Machine = {
            ownerUserId: actorPrincipal(actor).userId,
            machineId,
            projectId: input.projectId,
            name: input.name,
            description: importedDocument.description,
            draftRevision: 0,
            document: importedDocument,
            publishedVersionId: null,
            updatedAt: this.clock(),
          };

          this.saveMachine(machine);

          return machine;
        },
      ),
    );

    this.changed("machine", result.machineId, result.draftRevision);

    return result;
  }
  listMachines(query: { projectId?: string; limit?: number } = {}, actor?: Actor): Machine[] {
    const limit = Math.min(limits.readPage, Math.max(1, query.limit ?? limits.readPage));
    const clauses = ["COALESCE(json_extract(document,'$.ownerUserId'),'local-owner')=?"];
    const parameters: (string | number)[] = [actorPrincipal(actor).userId];

    if (query.projectId) {
      clauses.push("project_id=?");
      parameters.push(query.projectId);
    }

    return rows(
      machineSchema,
      this.query(
        `SELECT document FROM sm_machines WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC LIMIT ?`,
      ).all(...parameters, limit),
    );
  }
  getDraft(input: { machineId: string }, actor?: Actor) {
    this.ownedMachine(input.machineId, actor);
    const machine = this.machine(input.machineId);

    return {
      machineId: machine.machineId,
      revision: machine.draftRevision,
      document: machine.document,
      updatedAt: machine.updatedAt,
    };
  }
  saveDraft(
    input: { machineId: string; expectedRevision: number; document: unknown; requestId: string },
    actor?: Actor,
  ) {
    this.ownedMachine(input.machineId, actor);
    boundJson(input.document, 262_144);

    const result = this.tx(() =>
      this.request(`draft:${input.machineId}`, input.requestId, input, draftViewSchema, () => {
        const machine = this.machine(input.machineId);

        if (machine.draftRevision !== input.expectedRevision)
          fail("REVISION_CONFLICT", "The draft changed. Reload the latest draft.");
        const document = parseDraft(input.document);

        if (document.machineId !== machine.machineId)
          fail("SCOPE_MISMATCH", "The draft belongs to a different machine.");
        machine.document = document;
        machine.name = document.name;
        machine.description = document.description;
        machine.draftRevision++;
        machine.updatedAt = this.clock();
        this.saveMachine(machine);

        return this.getDraft(input, actor);
      }),
    );

    this.changed("machine", input.machineId, result.revision);

    return result;
  }
  validateDraft(
    input: { machineId: string; revision?: number },
    actor?: Actor,
  ): ReturnType<typeof validateDefinition> {
    this.ownedMachine(input.machineId, actor);
    const machine = this.machine(input.machineId);

    if (input.revision !== undefined && machine.draftRevision !== input.revision)
      fail("REVISION_CONFLICT", "The draft changed.");

    return compileDraft(machine.document);
  }
  publishVersion(
    input: { machineId: string; expectedRevision: number; requestId: string; note?: string },
    actor?: Actor,
  ): Version {
    this.ownedMachine(input.machineId, actor);

    const result = this.tx(() =>
      this.request(`publish:${input.machineId}`, input.requestId, input, versionSchema, () => {
        const machine = this.machine(input.machineId);

        if (machine.draftRevision !== input.expectedRevision)
          fail("REVISION_CONFLICT", "The draft changed.");
        const checked = compileDraft(machine.document);

        if (!checked.valid || !checked.definition)
          fail(
            "VALIDATION_FAILED",
            "Resolve the draft problems before publishing.",
            checked.problems.map((problem) => ({ ...problem })),
          );

        if (checked.definition.machineId !== machine.machineId)
          fail("SCOPE_MISMATCH", "The definition belongs to a different machine.");

        const number = numberRowSchema.parse(
          this.query(
            "SELECT COALESCE(MAX(number),0)+1 AS number FROM sm_versions WHERE machine_id=?",
          ).get(machine.machineId),
        ).number;

        const version: Version = {
          versionId: id("ver"),
          machineId: machine.machineId,
          number,
          document: checked.definition,
          semanticHash: semanticHash(checked.definition),
          snapshotHash: snapshotHash(checked.definition),
          note: z
            .string()
            .max(2000)
            .parse(input.note ?? ""),
          createdAt: this.clock(),
        };

        this.query("INSERT INTO sm_versions(id,machine_id,number,document) VALUES(?,?,?,?)").run(
          version.versionId,
          machine.machineId,
          number,
          JSON.stringify(version),
        );
        machine.publishedVersionId = version.versionId;
        this.saveMachine(machine);

        return version;
      }),
    );

    this.changed("machine", input.machineId, input.expectedRevision);

    return result;
  }
  listVersions(input: { machineId: string }, actor?: Actor): Version[] {
    this.ownedMachine(input.machineId, actor);

    return rows(
      versionSchema,
      this.query(
        "SELECT document FROM sm_versions WHERE machine_id=? ORDER BY number DESC LIMIT 100",
      ).all(input.machineId),
    );
  }
  getVersion(input: { versionId: string }, actor?: Actor): Version {
    this.ownedMachine(this.version(input.versionId).machineId, actor);

    return structuredClone(this.version(input.versionId));
  }
  exportDefinition(input: { machineId: string; versionId?: string }, actor?: Actor) {
    this.ownedMachine(input.machineId, actor);
    const machine = this.machine(input.machineId);

    if (!input.versionId) return machine.document;
    const version = this.version(input.versionId);

    if (version.machineId !== input.machineId)
      fail("SCOPE_MISMATCH", "Version belongs to a different machine.");

    return structuredClone(version.document);
  }
  // Legacy Auto Solve instances predate the GitHub launch index. Return only
  // overlap, never a private instance ID, even across project boundaries.
  githubOverlap(input: {
    repo: string;
    head: string;
    prNumber: number;
    excludeInstance: string | null;
    indexed: { instanceId: string; runId: string }[];
  }): boolean {
    const indexed = new Map(input.indexed.map((item) => [item.instanceId, item.runId]));

    const rows = this.query(`SELECT document FROM sm_instances i WHERE
      (lifecycle IN ('running','paused','stopping') OR EXISTS (
        SELECT 1 FROM sm_invocations a WHERE a.instance_id=i.id AND (a.owned=1 OR a.status='uncertain')))
      AND id IS NOT ? AND json_extract(document,'$.context.githubRepository')=? COLLATE NOCASE
      AND json_extract(document,'$.context.eventKey')<>''`).all(input.excludeInstance, input.repo);

    return rows.some((row) => {
      const instance = instanceSchema.parse(
        JSON.parse(z.object({ document: z.string() }).parse(row).document),
      );

      if (
        !this.definition(instance).states.some((state) =>
          githubWorkflowOutcomes(state)?.includes("ready"),
        )
      )
        return false;
      const { headSha, eventUrl, runId } = instance.context;

      if (runId && indexed.get(instance.instanceId) === runId) return false;

      if (headSha && headSha !== input.head) return false;
      const pr = /\/pull\/(\d+)/u.exec(z.string().catch("").parse(eventUrl));

      return !pr || Number(pr[1]) === input.prNumber;
    });
  }
  private requireResolvedEnvironment(environmentId: string): void {
    if (
      this.query(
        "SELECT id FROM sm_invocations WHERE environment_id=? AND owned=1 AND status='uncertain' LIMIT 1",
      ).get(environmentId)
    )
      fail("INVOCATION_UNCERTAIN", "An unresolved invocation still owns this environment.");
  }
  async startInstance(
    input: {
      machineId: string;
      versionId: string;
      environmentId: string;
      context?: JsonObject;
      home: StartHome;
      requestId: string;
    },
    actor?: Actor,
  ): Promise<InstanceView> {
    this.ownedMachine(input.machineId, actor);
    const machine = this.machine(input.machineId);
    const version = this.version(input.versionId);

    if (version.machineId !== machine.machineId)
      fail("SCOPE_MISMATCH", "Version belongs to a different machine.");

    const existing = this.query(
      "SELECT document FROM sm_requests WHERE scope=? AND request_id=?",
    ).get(`start:${input.machineId}`, input.requestId);

    if (existing)
      return this.tx(() =>
        this.request(`start:${input.machineId}`, input.requestId, input, instanceViewSchema, () =>
          fail("NOT_FOUND", "Start receipt missing."),
        ),
      );

    const environment = await this.adapter.validateEnvironment({
      principal: actorPrincipal(actor),
      projectId: machine.projectId,
      environmentId: input.environmentId,
    });

    if (!environment.persistent)
      fail("ENVIRONMENT_LIFETIME_UNSUPPORTED", "Choose an existing persistent environment.");

    const context = input.context ?? version.document.initialContext;
    boundJson(context, 65_536);
    const checked = applyContextPatch(context, [], { context }, version.document.contextSchema);

    this.requireResolvedEnvironment(input.environmentId);

    const instanceId = id("ins");

    const firstAgentState = version.document.states.find((state) => state.kind === "agent");

    const homeRequest: HomeThreadRequest = {
      principal: actorPrincipal(actor),
      instanceId,
      projectId: machine.projectId,
      environmentId: input.environmentId,
      machineName: machine.name,
      requestId: input.requestId,
    };

    if (firstAgentState) {
      homeRequest.execution = firstAgentState.action.execution;
    }

    if (
      checked.eventKey &&
      version.document.states.some((state) => githubWorkflowOutcomes(state)?.includes("ready"))
    ) {
      if (!this.adapter.claimGithubStart || !isLocalOwner(actorPrincipal(actor)))
        fail("CAPABILITY_UNAVAILABLE", "GitHub launch ownership cannot be verified.");

      const permission = await this.adapter.claimGithubStart({
        instanceId,
        projectId: machine.projectId,
        machineId: input.machineId,
        versionId: input.versionId,
        environmentId: input.environmentId,
        requestId: input.requestId,
        home: input.home,
        context: checked,
      });

      checked.runId = permission.runId;
    }

    const homeThreadId = await this.prepareHome(input.home, homeRequest);

    const result = this.tx(() =>
      this.request(`start:${input.machineId}`, input.requestId, input, instanceViewSchema, () => {
        this.requireResolvedEnvironment(input.environmentId);

        const instance: Instance = {
          principal: actorPrincipal(actor),
          instanceId,
          machineId: machine.machineId,
          versionId: version.versionId,
          versionNumber: version.number,
          projectId: machine.projectId,
          environmentId: input.environmentId,
          revision: 0,
          controlRevision: 0,
          lifecycle: "running",
          phase: "waiting",
          pauseAfterStep: false,
          stateId: version.document.initialStateId,
          entryId: "",
          context: checked,
          sequence: 0,
          createdAt: this.clock(),
          updatedAt: this.clock(),
          cyclesCompleted: 0,
          lastTransition: null,
          starts: [],
          budget: {},
          quarantine: null,
          homeThreadId,
        };

        this.enter(instance, instance.stateId, null);
        this.saveInstance(instance);
        this.history(instance, "started", {
          versionId: version.versionId,
          entryId: instance.entryId,
        });

        return this.inspectInstance({ instanceId: instance.instanceId }, actor);
      }),
    );

    this.changed("instance", result.instanceId, result.revision);

    return result;
  }
  private async prepareHome(home: StartHome, request: HomeThreadRequest): Promise<string | null> {
    if (home.kind === "none") return null;

    if (home.kind === "thread") {
      const problem = await this.adapter.homeThreadProblem({
        projectId: request.projectId,
        principal: request.principal,
        threadId: home.threadId,
      });

      if (problem !== null) fail("HOME_THREAD_INVALID", problem);

      return home.threadId;
    }

    try {
      return (
        await this.adapter.createHomeThread({
          ...request,
          machineName: home.title ?? request.machineName,
        })
      ).threadId;
    } catch (error) {
      fail(
        "HOME_THREAD_UNAVAILABLE",
        `Couldn't create this run's home chat: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
  }
  private enter(instance: Instance, stateId: string, cause: AttentionCause | null): void {
    instance.stateId = stateId;
    instance.entryId = id("ent");
    instance.sequence++;
    const state = this.state(instance);

    const entry: Entry = {
      entryId: instance.entryId,
      instanceId: instance.instanceId,
      stateId,
      sequence: instance.sequence,
      enteredAt: this.clock(),
      exitedAt: null,
      attempts: 0,
      exitTrigger: null,
    };

    this.query(
      "INSERT INTO sm_entries(id,instance_id,state_id,sequence,closed_at,document) VALUES(?,?,?,?,NULL,?)",
    ).run(entry.entryId, instance.instanceId, entry.stateId, entry.sequence, JSON.stringify(entry));

    if (state.kind === "end") {
      this.transitionRun(instance, { kind: "enter-end", outcome: state.outcome });
    } else {
      this.transitionRun(instance, {
        kind: "enter-state",
        phase:
          state.kind === "manual"
            ? "needs-person"
            : state.kind === "agent" || state.kind === "command"
              ? "queued"
              : "waiting",
      });
    }

    if (state.kind === "manual")
      this.attention(
        instance,
        "gate",
        state.title,
        state.prompt,
        null,
        state.decisions.map((decision) => ({
          name: decision.id,
          label: decision.label,
          targetStateId:
            this.definition(instance).transitions.find(
              (transition) =>
                transition.from === state.id &&
                transition.trigger.kind === "decision" &&
                transition.trigger.decisionId === decision.id,
            )?.to ?? null,
          evidenceRequired: decision.evidenceRequired,
          disabledReason: null,
        })),
        null,
        cause,
      );

    if (state.kind === "agent" || state.kind === "command") {
      const invocation = encodeInvocation({
        principal: instance.principal,
        instanceId: instance.instanceId,
        entryId: instance.entryId,
        invocationId: id("inv"),
        attemptId: id("try"),
        generation: this.generation,
        specHash: hash({ state, context: instance.context }),
        projectId: instance.projectId,
        environmentId: state.action.environmentId,
        state,
        context: instance.context,
        attempt: 1,
        maxAttempts: Math.min(3, state.maxAttempts),
        retainedBytes: 0,
        homeThreadId: instance.homeThreadId,
        phase: { kind: "queued", admissionReason: null, dueAt: this.clock() },
      });

      if (invocation.environmentId !== instance.environmentId)
        fail("SCOPE_MISMATCH", "Every action must use the instance environment.");
      this.saveInvocation(invocation);
    }

    const eventTypes = new Set<string>();

    for (const { from, trigger } of this.definition(instance).transitions) {
      if (from === state.id && trigger.kind === "event") eventTypes.add(trigger.eventType);
    }

    if (state.kind === "wait")
      for (const trigger of state.triggers)
        if (trigger.kind === "event") eventTypes.add(trigger.eventType);

    const openSubscription = (eventType: string, everyMs: number | null = null) =>
      this.saveSubscription({
        subscriptionId: id("sub"),
        instanceId: instance.instanceId,
        entryId: instance.entryId,
        eventType,
        epoch: 1,
        openedAt: this.clock(),
        settled: 0,
        nextDue: everyMs === null ? null : this.clock() + everyMs,
        everyMs,
        observation: null,
        observationHash: null,
        observedAt: null,
        observationCount: 0,
        sourceVersion: null,
        pendingEvent: null,
      });

    for (const eventType of eventTypes) openSubscription(eventType);

    if (state.kind === "wait")
      for (const trigger of state.triggers)
        if (trigger.kind === "check") openSubscription("timer", trigger.everyMs);
  }
  private attention(
    instance: Instance,
    kind: string,
    title: string,
    bodyMarkdown: string,
    invocationId: string | null,
    decisions: AttentionItem["decisions"] = [],
    interactionId: string | null = null,
    cause: AttentionCause | null = null,
  ): AttentionItem {
    const existing = rows(
      attentionSchema,
      this.query(
        "SELECT document FROM sm_attention WHERE instance_id=? AND entry_id=? AND resolved_at IS NULL",
      ).all(instance.instanceId, instance.entryId),
    ).find(
      (item) =>
        item.kind === kind &&
        item.invocationId === invocationId &&
        item.interactionId === interactionId,
    );

    if (existing) return existing;
    instance.revision++;

    const item: AttentionItem = {
      attentionId: id("att"),
      kind,
      instanceId: instance.instanceId,
      entryId: instance.entryId,
      invocationId,
      revision: instance.revision,
      title,
      bodyMarkdown,
      evidenceSummary: null,
      interactionId,
      cause,
      createdAt: this.clock(),
      resolvedAt: null,
      decisions,
    };

    this.query(
      "INSERT INTO sm_attention(id,instance_id,entry_id,resolved_at,document) VALUES(?,?,?,NULL,?)",
    ).run(item.attentionId, item.instanceId, item.entryId, JSON.stringify(item));
    this.transitionRun(instance, {
      kind: "set-phase",
      phase: kind === "uncertain" ? "uncertain" : "needs-person",
    });

    this.history(instance, "problem", {
      attentionId: item.attentionId,
      kind: item.kind,
      invocationId: item.invocationId,
    });

    return item;
  }
  eventCatalog(
    input: { instanceId: string },
    actor?: Actor,
  ): {
    eventType: string;
    label: string;
    source: string;
    personOnly: boolean;
    subscriptionId: string;
    epoch: number;
    payloadSchema: JsonValue;
  }[] {
    this.ownedInstance(input.instanceId, actor);
    const instance = this.instance(input.instanceId);

    return this.subscriptions(instance.instanceId, instance.entryId).map((subscription) => ({
      eventType: subscription.eventType,
      label: subscription.eventType,
      source: subscription.eventType === "timer" ? "observer" : "Omnyo client",
      personOnly: subscription.eventType.startsWith("person."),
      subscriptionId: subscription.subscriptionId,
      epoch: subscription.epoch,
      payloadSchema: {},
    }));
  }

  async botChoices({ principal, projectId }: { principal: string; projectId: string }) {
    const rows = z
      .array(idRowSchema)
      .parse(
        this.query(
          "SELECT id FROM sm_instances WHERE project_id=? AND lifecycle='running' AND json_extract(document,'$.principal.userId')=? ORDER BY id",
        ).all(projectId, principal),
      );

    const choices = [];

    for (const row of rows) {
      const instance = this.instance(row.id);
      const { instanceId, versionId, entryId, homeThreadId: threadId } = instance;

      if (
        !threadId ||
        instance.phase !== "waiting" ||
        (await this.adapter.homeThreadProblem({
          principal: instance.principal,
          projectId,
          threadId,
        }))
      )
        continue;
      const state = this.state(instance);

      if (state.kind !== "wait") continue;

      for (const { eventType, subscriptionId, epoch, everyMs } of this.subscriptions(
        instanceId,
        entryId,
      )) {
        if (
          everyMs !== null ||
          eventType.startsWith("person.") ||
          eventType === "timer" ||
          !state.triggers.some(
            (t) =>
              t.kind === "event" && t.eventType === eventType && Object.keys(t.filter).length === 0,
          ) ||
          this.query("SELECT 1 FROM sm_bot_waits WHERE subscription_id=? AND epoch=?").get(
            subscriptionId,
            epoch,
          )
        )
          continue;
        choices.push({
          instanceId,
          versionId,
          entryId,
          threadId,
          eventType,
          subscriptionId,
          epoch,
        });
      }
    }

    return choices;
  }
  // A bot consumes only the scoped wait result. Never signal the general graph or
  // start its next command with the authority of an event rule.
  async botWait({ binding, event }: WaitRequest): Promise<WaitDecision> {
    if (binding.eventType.startsWith("person.") || binding.eventType === "timer")
      fail("VALIDATION_FAILED", "Bot events cannot supply a person or timer signal.");

    const key = [binding.subscriptionId, binding.epoch];
    const intent = hash(binding);

    const read = () => {
      const stored = this.query(
        "SELECT intent,document FROM sm_bot_waits WHERE subscription_id=? AND epoch=?",
      ).get(...key);

      if (!stored) return null;
      const record = z.object({ intent: z.string(), document: z.string() }).parse(stored);

      if (record.intent !== intent)
        fail("EVENT_ID_CONFLICT", "The wait already belongs to another rule.");
      const prior = waitDecision.parse(JSON.parse(record.document));

      if (
        prior.kind === "accepted" &&
        event.kind === "accept" &&
        prior.receiptId === event.receiptId &&
        prior.digest !== event.digest
      )
        fail("EVENT_ID_CONFLICT", "The accepted event changed.");

      return prior;
    };

    const prior = this.tx(read);

    if (prior && prior.kind !== "pending") return prior;
    const instance = this.instance(binding.instanceId);

    if (
      !prior &&
      !this.subscriptions(binding.instanceId, binding.entryId).some(
        (item) =>
          item.subscriptionId === binding.subscriptionId &&
          item.eventType === binding.eventType &&
          item.epoch === binding.epoch &&
          item.everyMs === null,
      )
    )
      fail("STALE_SUBSCRIPTION", "The reviewed wait no longer exists.");

    if (
      instance.principal.userId !== binding.principal ||
      instance.projectId !== binding.projectId ||
      instance.versionId !== binding.versionId ||
      instance.homeThreadId !== binding.threadId
    )
      fail("SCOPE_MISMATCH", "The wait requires the reviewed owner, version and home chat.");

    if (
      event.kind === "accept" &&
      (await this.adapter.homeThreadProblem({
        principal: instance.principal,
        projectId: instance.projectId,
        threadId: binding.threadId,
      }))
    )
      fail("CAPABILITY_UNAVAILABLE", "The wait's home chat is unavailable.");

    return this.tx(() => {
      // Acquire the write lock before sampling the coordinator clock.
      this.query(
        "INSERT OR IGNORE INTO sm_bot_waits(subscription_id,epoch,intent,document) VALUES(?,?,?,?)",
      ).run(...key, intent, JSON.stringify({ kind: "pending" }));
      const current = read();

      if (current && current.kind !== "pending") return current;
      const active = this.instance(binding.instanceId);

      const subscription = this.subscriptions(binding.instanceId, binding.entryId).find(
        (item) => item.subscriptionId === binding.subscriptionId,
      );

      const at = this.clock();
      let next: WaitDecision;

      if (
        event.kind === "close" ||
        active.entryId !== binding.entryId ||
        active.principal.userId !== binding.principal ||
        active.homeThreadId !== binding.threadId ||
        active.versionId !== binding.versionId ||
        active.projectId !== binding.projectId ||
        !subscription ||
        subscription.epoch !== binding.epoch ||
        subscription.eventType !== binding.eventType ||
        subscription.everyMs !== null ||
        !["running", "paused"].includes(active.lifecycle)
      ) {
        next = { kind: "closed", at };
      } else if (at >= binding.deadline) {
        next = { kind: "expired", at };
      } else if (event.kind === "accept") {
        if (active.lifecycle !== "running" || active.phase !== "waiting")
          fail("CAPABILITY_UNAVAILABLE", "The machine is not waiting.");
        const state = this.state(active);

        if (
          state.kind !== "wait" ||
          !state.triggers.some(
            (trigger) =>
              trigger.kind === "event" &&
              trigger.eventType === binding.eventType &&
              Object.entries(trigger.filter).every(
                ([key, value]) =>
                  (key === "kind" || key === "receiptId" || key === "digest") &&
                  event[key] === value,
              ),
          )
        )
          fail("VALIDATION_FAILED", "The event does not match the reviewed machine filter.");
        next = { kind: "accepted", at, receiptId: event.receiptId, digest: event.digest };
      } else return { kind: "pending" } as const;
      this.query("UPDATE sm_bot_waits SET document=? WHERE subscription_id=? AND epoch=?").run(
        JSON.stringify(next),
        ...key,
      );

      return next;
    });
  }

  signalInstance(
    input: {
      instanceId: string;
      subscriptionId: string;
      epoch: number;
      sourceId: string;
      eventId: string;
      entryId: string;
      subject: string;
      type: string;
      payload: JsonValue;
      requestId?: string;
    },
    actor?: Actor,
  ): { eventId: string; sequence: number; disposition: string; epoch: number } {
    this.ownedInstance(input.instanceId, actor);
    boundJson(input.payload, 16_384);
    needString(input.sourceId, "sourceId");
    needString(input.eventId, "eventId");
    needString(input.subject, "subject");

    const result = this.tx(() => {
      const instance = this.instance(input.instanceId);

      if (instance.entryId !== input.entryId)
        fail("STALE_ENTRY", "This signal belongs to an earlier state visit.");

      const subscription = row(
        subscriptionSchema,
        this.query("SELECT document FROM sm_subscriptions WHERE id=?").get(input.subscriptionId),
      );

      if (
        !subscription ||
        subscription.instanceId !== input.instanceId ||
        subscription.entryId !== input.entryId ||
        subscription.eventType !== input.type
      )
        fail("STALE_SUBSCRIPTION", "The event is not subscribed in this visit.");

      if (subscription.epoch !== input.epoch)
        fail(
          input.epoch < subscription.epoch ? "EXPIRED_RECEIPT" : "STALE_SUBSCRIPTION",
          "This subscription window has expired.",
          { epoch: subscription.epoch },
        );
      const dedupKey = hash({ sourceId: input.sourceId, eventId: input.eventId });

      const payloadHash = hash({
        type: input.type,
        payload: input.payload,
        subject: input.subject,
      });

      const stored = this.query(
        "SELECT payload_hash,document FROM sm_inbox WHERE instance_id=? AND subscription_id=? AND epoch=? AND dedup_key=?",
      ).get(input.instanceId, input.subscriptionId, input.epoch, dedupKey);

      const prior = stored ? receiptSchema.parse(stored) : null;

      if (prior) {
        if (prior.payload_hash !== payloadHash)
          fail("EVENT_ID_CONFLICT", "The event ID was already accepted with different content.");
        const event = inboxEventSchema.parse(JSON.parse(prior.document));

        return {
          eventId: event.eventId,
          sequence: event.sequence,
          disposition: "accepted",
          epoch: input.epoch,
        };
      }

      if (["stopping", "stopped", "completed", "failed"].includes(instance.lifecycle))
        fail("STALE_SUBSCRIPTION", "This instance no longer accepts events.");

      const state = this.state(instance);

      if (state.kind === "wait") {
        const filters = state.triggers.filter(
          (trigger) => trigger.kind === "event" && trigger.eventType === input.type,
        );

        const payload = z.record(z.string(), jsonValueSchema).safeParse(input.payload);

        const matches = filters.some(
          (trigger) =>
            trigger.kind === "event" &&
            Object.entries(trigger.filter).every(
              ([key, value]) =>
                payload.success &&
                Object.hasOwn(payload.data, key) &&
                canonicalJson(payload.data[key]) === canonicalJson(value),
            ),
        );

        if (filters.length && !matches)
          fail("VALIDATION_FAILED", "The event payload does not match this subscription filter.");
      }

      const event = this.enqueue(
        instance,
        input.type,
        input.payload,
        input.subject,
        input.subscriptionId,
        input.epoch,
        dedupKey,
        payloadHash,
      );

      this.saveInstance(instance);

      return {
        eventId: event.eventId,
        sequence: event.sequence,
        disposition: "accepted",
        epoch: input.epoch,
      };
    });

    this.changed("instance", input.instanceId, this.instance(input.instanceId).revision);

    return result;
  }
  private enqueue(
    instance: Instance,
    type: string,
    payload: JsonValue,
    subject: string,
    subscriptionId: string | null = null,
    epoch: number | null = null,
    dedupKey: string | null = null,
    payloadHash = hash({ type, payload }),
  ): InboxEvent {
    if (this.pendingEventCount(instance.instanceId) >= limits.pendingEvents)
      fail("BACKPRESSURE", "The accepted event queue is full.");
    instance.sequence++;

    const event: InboxEvent = {
      eventId: id("evt"),
      instanceId: instance.instanceId,
      entryId: instance.entryId,
      sequence: instance.sequence,
      type,
      payload,
      subject,
      receivedAt: this.clock(),
      status: "pending",
      reason: null,
      subscriptionId,
      epoch,
    };

    this.query(
      "INSERT INTO sm_inbox(id,instance_id,entry_id,sequence,status,subscription_id,epoch,dedup_key,payload_hash,document) VALUES(?,?,?,?,?,?,?,?,?,?)",
    ).run(
      event.eventId,
      event.instanceId,
      event.entryId,
      event.sequence,
      event.status,
      subscriptionId,
      epoch,
      dedupKey,
      payloadHash,
      JSON.stringify(event),
    );

    return event;
  }
  controlInstance(
    input: {
      instanceId: string;
      expectedControlRevision: number;
      operation: "pause" | "pause-after-step" | "resume" | "stop" | "cancel-step" | "mark-unknown";
      requestId: string;
      entryId?: string;
      invocationId?: string;
      reason?: string;
      evidence?: string;
      expectedRevision?: number;
      acknowledged?: boolean;
    },
    actor?: Actor,
  ): InstanceView {
    this.ownedInstance(input.instanceId, actor);

    const result = this.tx(() =>
      this.request(
        `control:${input.instanceId}`,
        input.requestId,
        input,
        instanceViewSchema,
        () => {
          const instance = this.instance(input.instanceId);

          if (instance.controlRevision !== input.expectedControlRevision)
            fail("REVISION_CONFLICT", "Run controls changed. Reload the run.");

          if (input.entryId !== undefined && input.entryId !== instance.entryId)
            fail("STALE_ENTRY", "This control belongs to an earlier state visit.");

          const active = this.invocations(instance.instanceId).filter(
            (invocation) =>
              invocation.entryId === instance.entryId &&
              !isInvocationTerminal(decodeInvocation(invocation).phase),
          );

          const invocation = input.invocationId
            ? active.find((item) => item.invocationId === input.invocationId)
            : active[0];

          if (input.operation === "pause") {
            if (instance.lifecycle !== "running")
              fail("VALIDATION_FAILED", "Only a running instance can pause.");
            this.transitionRun(instance, { kind: "pause" });
          }

          if (input.operation === "pause-after-step") {
            if (instance.lifecycle !== "running")
              fail("VALIDATION_FAILED", "Only a running instance can pause.");
            this.transitionRun(instance, {
              kind: "pause-after-step",
              hasOwnedWork: active.some((item) => item.owned),
            });
          }

          if (input.operation === "resume") {
            if (instance.lifecycle !== "paused")
              fail("VALIDATION_FAILED", "Only a paused instance can resume.");
            this.transitionRun(instance, { kind: "resume" });
          }

          if (input.operation === "stop") {
            if (["completed", "failed", "stopped"].includes(instance.lifecycle))
              fail("VALIDATION_FAILED", "This instance has ended.");
            const hasOwnedWork = active.some((item) => item.owned);

            for (const item of active) {
              this.saveInvocation(
                this.stepInvocation(item, {
                  kind: "request-cancel",
                  reason: "stop",
                  at: this.clock(),
                  setQuiescent: !item.owned,
                }),
              );
            }

            this.transitionRun(instance, { kind: "stop", hasOwnedWork });
          }

          if (input.operation === "cancel-step") {
            if (!invocation || !input.invocationId || !input.entryId)
              fail("STALE_ENTRY", "Select the exact active step.");
            const wasOwned = invocation.owned;

            const next = this.stepInvocation(invocation, {
              kind: "request-cancel",
              reason: "cancel",
              at: this.clock(),
              setQuiescent: false,
            });

            if (!wasOwned) this.enqueue(instance, "cancelled", {}, next.invocationId);
            this.saveInvocation(next);
          }

          if (input.operation === "mark-unknown") {
            if (
              instance.lifecycle !== "stopping" ||
              !invocation ||
              !input.invocationId ||
              !input.entryId
            )
              fail(
                "STOP_PENDING",
                "Mark outcome unknown is available only for an exact stopping step.",
              );

            if (input.expectedRevision !== instance.revision)
              fail("REVISION_CONFLICT", "The run changed.");

            if (input.acknowledged !== true)
              fail("VALIDATION_FAILED", "Acknowledge that this records an unknown outcome.");

            if (invocation.confirmedLive)
              fail("STOP_PENDING", "The step is confirmed running. Wait for it to stop.");
            needString(input.reason ?? "", "reason");
            needString(input.evidence ?? "", "evidence");

            const marked = this.stepInvocation(invocation, {
              kind: "mark-unknown",
              acknowledge: true,
            });

            this.saveInvocation(marked);
            this.transitionRun(instance, { kind: "mark-unknown" });
            this.attention(
              instance,
              "uncertain",
              "Outcome unknown",
              input.reason ?? "",
              marked.invocationId,
              [
                {
                  name: "reconcile",
                  label: "Reconcile worker",
                  targetStateId: null,
                  evidenceRequired: false,
                  disabledReason: null,
                },
              ],
            );
          }

          this.resolveStoppedGates(instance);
          instance.controlRevision++;
          instance.revision++;
          this.saveInstance(instance);
          this.history(instance, "control", {
            operation: input.operation,
            entryId: instance.entryId,
            recordedBy: "Omnyo client",
          });

          return this.inspectInstance(input, actor);
        },
      ),
    );

    this.changed("instance", input.instanceId, result.revision);

    return result;
  }
  countVersionInstances(input: { versionId: string }, actor?: Actor): number {
    this.ownedMachine(this.version(input.versionId).machineId, actor);

    return countRowSchema.parse(
      this.query("SELECT COUNT(*) AS count FROM sm_instances WHERE version_id=?").get(
        input.versionId,
      ),
    ).count;
  }
  countMachineAttention(input: { machineId: string }, actor?: Actor): number {
    this.ownedMachine(input.machineId, actor);

    return countRowSchema.parse(
      this.query(
        "SELECT COUNT(*) AS count FROM sm_attention a JOIN sm_instances i ON i.id=a.instance_id WHERE i.machine_id=? AND a.resolved_at IS NULL AND json_extract(a.document,'$.kind')!='uncertain'",
      ).get(input.machineId),
    ).count;
  }
  listAttention(
    input: { instanceId?: string; machineId?: string; limit?: number } = {},
    actor?: Actor,
  ): AttentionItem[] {
    const clauses = [
      "a.resolved_at IS NULL",
      "COALESCE(json_extract(i.document,'$.principal.userId'),'local-owner')=?",
    ];

    const parameters: (string | number)[] = [actorPrincipal(actor).userId];

    if (input.instanceId) this.ownedInstance(input.instanceId, actor);

    if (input.machineId) this.ownedMachine(input.machineId, actor);

    if (input.instanceId) {
      clauses.push("a.instance_id=?");
      parameters.push(input.instanceId);
    } else {
      // Unknown launches are operational evidence in the individual run.
      // Exclude them before limiting inbox and home-chat decisions.
      clauses.push("json_extract(a.document,'$.kind')!='uncertain'");
    }

    if (input.machineId) {
      clauses.push("i.machine_id=?");
      parameters.push(input.machineId);
    }

    parameters.push(Math.min(100, Math.max(1, input.limit ?? 100)));

    return rows(
      attentionSchema,
      this.query(
        `SELECT a.document FROM sm_attention a JOIN sm_instances i ON i.id=a.instance_id WHERE ${clauses.join(" AND ")} ORDER BY a.rowid LIMIT ?`,
      ).all(...parameters),
    );
  }
  listHomeAttention(): { item: AttentionItem; homeThreadId: string }[] {
    return this.listAttention({ limit: 100 }).flatMap((item) => {
      if (item.kind === "agent-input") return [];
      const { homeThreadId } = this.instance(item.instanceId);

      return homeThreadId === null ? [] : [{ item, homeThreadId }];
    });
  }
  async resolveAttention(
    input: {
      instanceId: string;
      attentionId: string;
      entryId: string;
      expectedRevision: number;
      decision: string;
      evidence: string;
      requestId: string;
    },
    actor?: Actor,
  ): Promise<InstanceView> {
    this.ownedInstance(input.instanceId, actor);
    let observation: InvocationObservation | null = null;

    const original = row(
      attentionSchema,
      this.query("SELECT document FROM sm_attention WHERE id=?").get(input.attentionId),
    );

    if (original?.invocationId && input.decision === "reconcile") {
      const invocation = this.invocations(input.instanceId).find(
        (item) => item.invocationId === original.invocationId,
      );

      if (invocation) observation = await this.adapter.inspect(invocation);
    }

    const result = this.tx(() =>
      this.request(
        `resolve:${input.instanceId}`,
        input.requestId,
        input,
        instanceViewSchema,
        () => {
          const instance = this.instance(input.instanceId);

          if (instance.revision !== input.expectedRevision)
            fail("REVISION_CONFLICT", "The run changed.");

          if (instance.entryId !== input.entryId)
            fail("STALE_ENTRY", "This decision belongs to an earlier visit.");

          const attention = row(
            attentionSchema,
            this.query("SELECT document FROM sm_attention WHERE id=?").get(input.attentionId),
          );

          if (
            !attention ||
            attention.resolvedAt ||
            attention.instanceId !== input.instanceId ||
            attention.entryId !== input.entryId
          )
            fail("STALE_ENTRY", "This attention item is no longer current.");
          const decision = attention.decisions.find((item) => item.name === input.decision);

          if (!decision) fail("VALIDATION_FAILED", "Choose an allowed decision.");

          if (decision.disabledReason) fail("STOP_PENDING", decision.disabledReason);

          if (decision.evidenceRequired && !attention.invocationId)
            needString(input.evidence, "evidence");

          if (attention.invocationId) {
            const invocation = this.invocations(instance.instanceId).find(
              (item) => item.invocationId === attention.invocationId,
            );

            if (!invocation) fail("NOT_FOUND", "Step not found.");

            const firstPreflight = valueRowSchema.parse(
              this.query(
                "SELECT value FROM sm_meta WHERE key='first_agent_preflight_generation'",
              ).get(),
            );

            const settled = reconcileObservation(
              invocation,
              attention,
              observation,
              firstPreflight.value,
            );

            if (!settled)
              fail("INVOCATION_UNCERTAIN", "The exact step has not been confirmed stopped.");

            this.applyObservation(instance, invocation, settled.observation, {
              clearUnknownAcknowledged: true,
              receivedAt: settled.receivedAt,
            });
          } else
            this.enqueue(
              instance,
              `decision.${input.decision}`,
              { evidence: input.evidence },
              input.attentionId,
            );
          attention.resolvedAt = this.clock();
          attention.evidenceSummary = input.evidence.slice(0, 2_000);
          this.query("UPDATE sm_attention SET resolved_at=?,document=? WHERE id=?").run(
            attention.resolvedAt,
            JSON.stringify(attention),
            attention.attentionId,
          );

          if (attention.cause?.invocationId) {
            const causeInv = row(
              invocationSchema,
              this.query("SELECT document FROM sm_invocations WHERE id=? AND instance_id=?").get(
                attention.cause.invocationId,
                instance.instanceId,
              ),
            );

            if (
              causeInv &&
              causeInv.dismissedAt === null &&
              isInvocationTerminal(decodeInvocation(causeInv).phase)
            ) {
              this.saveInvocation(
                this.stepInvocation(causeInv, { kind: "dismiss", at: attention.resolvedAt }),
              );
            }
          }

          instance.revision++;
          this.saveInstance(instance);
          this.history(instance, "decision", {
            attentionId: attention.attentionId,
            decision: input.decision,
            evidence: input.evidence,
            recordedBy: "Omnyo client",
          });

          return this.inspectInstance(input, actor);
        },
      ),
    );

    this.changed("instance", input.instanceId, result.revision);

    return result;
  }
  submitResult(
    input: {
      instanceId: string;
      entryId: string;
      invocationId: string;
      attemptId: string;
      generation: number;
      result: unknown;
    },
    actor: Actor,
  ): { accepted: true; status: "result-ready"; receivedAt: number } {
    const result = this.tx(() => {
      const instance = this.instance(input.instanceId);

      if (instance.entryId !== input.entryId)
        fail("STALE_ENTRY", "This result belongs to an earlier visit.");

      const invocation = this.invocations(instance.instanceId).find(
        (item) => item.invocationId === input.invocationId,
      );

      if (
        !invocation ||
        invocation.attemptId !== input.attemptId ||
        invocation.generation !== input.generation ||
        invocation.state.kind !== "agent" ||
        !invocation.threadId ||
        actor.kind !== "worker" ||
        actor.threadId !== invocation.threadId ||
        actorPrincipal(actor).userId !== invocation.principal.userId ||
        !invocation.owned
      )
        fail("SCOPE_MISMATCH", "Result tool is restricted to the exact owned step.");
      const parsed = parseActionResult(invocation.state, input.result);

      const candidate: InvocationResult = {
        type: "result",
        outcome: parsed.outcome,
        payload: parsed.payload,
      };

      if (invocation.candidate) {
        if (hash(invocation.candidate) !== hash(candidate))
          fail("EVENT_ID_CONFLICT", "A different result was already submitted.");

        return {
          accepted: true as const,
          status: "result-ready" as const,
          receivedAt: invocation.receivedAt ?? this.clock(),
        };
      }

      if (isInvocationTerminal(decodeInvocation(invocation).phase))
        fail("STALE_ENTRY", "The step has already ended.");
      const receivedAt = this.clock();

      const updated = this.stepInvocation(invocation, {
        kind: "submit-result",
        candidate,
        receivedAt,
        dueAt: receivedAt,
      });

      this.saveInvocation(updated);
      instance.revision++;
      this.saveInstance(instance);
      this.history(instance, "result-ready", {
        invocationId: updated.invocationId,
        attemptId: updated.attemptId,
        receivedAt,
      });

      return {
        accepted: true as const,
        status: "result-ready" as const,
        receivedAt,
      };
    });

    this.changed("instance", input.instanceId, this.instance(input.instanceId).revision);

    return result;
  }
  inspectInstance(input: { instanceId: string }, actor?: Actor): InstanceView {
    this.ownedInstance(input.instanceId, actor);
    const instance = this.instance(input.instanceId);
    const invocations = this.invocations(instance.instanceId);

    const latest = numberRowSchema.parse(
      this.query(
        "SELECT COALESCE(MAX(number),0) AS number FROM sm_versions WHERE machine_id=?",
      ).get(instance.machineId),
    ).number;

    const { starts: _starts, budget, sequence: _sequence, context, quarantine, ...base } = instance;

    return {
      ...base,
      latestVersionNumber: latest,
      asOf: this.clock(),
      summary: this.state(instance).title,
      pendingResultCount: this.pendingEventCount(instance.instanceId),
      context: Object.entries(context).map(([path, value]) => ({
        path,
        value,
        display: canonicalJson(value),
      })),
      budgets: Object.entries(budget).map(([subject, used]) => ({
        label: "Repair rounds",
        used,
        limit: this.definition(instance).limits.repairAttemptsPerSubject,
        subject,
      })),
      steps: invocations
        .filter((invocation) => invocation.entryId === instance.entryId || invocation.owned)
        .map((invocation) => ({
          invocationId: invocation.invocationId,
          entryId: invocation.entryId,
          attemptId: invocation.attemptId,
          generation: invocation.status === "pending" ? this.generation : invocation.generation,
          specHash: invocation.specHash,
          stateId: invocation.state.id,
          kind: invocation.state.kind,
          status: invocation.status,
          admissionReason: invocation.admissionReason,
          queuedAt:
            invocation.status === "pending" && invocation.nextRetryAt === null
              ? invocation.dueAt
              : null,
          attempt: invocation.attempt,
          maxAttempts: invocation.maxAttempts,
          dispatchedAt: invocation.dispatchedAt || null,
          deadlineAt: invocation.deadlineAt || null,
          nextRetryAt: invocation.nextRetryAt,
          environmentId: invocation.environmentId,
          threadId: invocation.threadId,
          confirmedLive: invocation.confirmedLive,
        })),
      unknownOutcomes: invocations
        .filter((invocation) => invocation.status === "uncertain")
        .map((invocation) => ({
          invocationId: invocation.invocationId,
          blocksRestartIn: invocation.owned ? invocation.environmentId : null,
        })),
      standingAuthority: invocations
        .filter((invocation) => invocation.authority !== null)
        .map((invocation) => ({
          stateId: invocation.state.id,
          reference: invocation.authority?.reference ?? "",
          scope: invocation.authority?.scope ?? "",
        })),
      quarantined: quarantine,
    };
  }
  listInstances(
    input: {
      machineId?: string;
      projectId?: string;
      status?: string;
      cursor?: string;
      limit?: number;
    } = {},
    actor?: Actor,
  ): InstanceView[] {
    const clauses: string[] = [
      "COALESCE(json_extract(document,'$.principal.userId'),'local-owner')=?",
    ];

    const parameters: (string | number)[] = [actorPrincipal(actor).userId];

    if (input.machineId) this.ownedMachine(input.machineId, actor);

    if (input.machineId) {
      clauses.push("machine_id=?");
      parameters.push(input.machineId);
    }

    if (input.projectId) {
      clauses.push("project_id=?");
      parameters.push(input.projectId);
    }

    if (input.status) {
      clauses.push("lifecycle=?");
      parameters.push(input.status);
    }

    if (input.cursor) {
      clauses.push("id>?");
      parameters.push(input.cursor);
    }

    parameters.push(Math.min(100, Math.max(1, input.limit ?? 100)));

    const matches = z
      .array(idRowSchema)
      .parse(
        this.query(
          `SELECT id FROM sm_instances ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""} ORDER BY id LIMIT ?`,
        ).all(...parameters),
      );

    return matches.map((item) => this.inspectInstance({ instanceId: item.id }, actor));
  }
  /** List every owned instance in a machine for sidebar projection without page limits. */
  listSidebarInstances(
    machineId: string,
    actor?: Actor,
  ): (InstanceView & { checkEveryMs?: number })[] {
    this.ownedMachine(machineId, actor);

    const matches = z
      .array(idRowSchema)
      .parse(
        this.query(
          "SELECT id FROM sm_instances WHERE machine_id=? AND COALESCE(json_extract(document,'$.principal.userId'),'local-owner')=? ORDER BY id",
        ).all(machineId, actorPrincipal(actor).userId),
      );

    return matches.map((item) => {
      const instance = this.instance(item.id);
      const state = this.state(instance);

      const checks =
        state.kind === "wait" ? state.triggers.filter((trigger) => trigger.kind === "check") : [];

      return {
        ...this.inspectInstance({ instanceId: item.id }, actor),
        checkEveryMs: checks.length === 1 ? checks[0]?.everyMs : undefined,
      };
    });
  }
  private attentionHistory(instanceId: string, limit = -1): AttentionItem[] {
    // Older entry transitions recorded the resolution time only in the indexed column.
    return rows(
      attentionSchema,
      this.query(
        "SELECT json_set(document,'$.resolvedAt',resolved_at) AS document FROM sm_attention WHERE instance_id=? ORDER BY rowid DESC LIMIT ?",
      ).all(instanceId, limit),
    ).reverse();
  }
  /** Load complete unbounded thread invocations, open attention, and skipped failures for sidebar projection. */
  listInstanceSidebarHistory(instanceId: string, actor?: Actor) {
    this.ownedInstance(instanceId, actor);
    const instance = this.instance(instanceId);

    const threadInvocations = rows(
      invocationSchema,
      this.query(
        "SELECT document FROM sm_invocations WHERE instance_id=? AND json_extract(document,'$.threadId') IS NOT NULL ORDER BY json_extract(document,'$.dispatchedAt') DESC, id DESC",
      ).all(instanceId),
    );

    const allAttention = this.attentionHistory(instanceId);

    return {
      threadInvocations,
      attention: allAttention.filter((item) => item.resolvedAt === null),
      skippedInvocations: this.skippedInvocationsFrom(
        threadInvocations,
        instance.entryId,
        allAttention,
      ),
    };
  }
  private skippedInvocationsFrom(
    invocations: readonly Invocation[],
    entryId: string,
    allAttention: readonly AttentionItem[],
  ): Invocation[] {
    const attentionInvocationIds = new Set<string>();

    for (const item of allAttention) {
      if (item.invocationId) attentionInvocationIds.add(item.invocationId);

      if (item.cause?.invocationId) attentionInvocationIds.add(item.cause.invocationId);
    }

    const newestCycleByIssue = new Map<string, { cycleKey: string; dispatchedAt: number }>();
    const highestRecoveryAttemptByCycleState = new Map<string, number>();

    for (const invocation of invocations) {
      if (invocation.threadId === null) continue;

      const cycleKey = extractInvocationSubject(invocation.context, invocation.entryId).key;
      const issueKey = semanticIssueKey(invocation.context);

      if (issueKey !== null) {
        const existing = newestCycleByIssue.get(issueKey);

        if (!existing || invocation.dispatchedAt > existing.dispatchedAt) {
          newestCycleByIssue.set(issueKey, { cycleKey, dispatchedAt: invocation.dispatchedAt });
        }
      }

      if (RECOVERY_STEP_STATUSES.has(invocation.status)) {
        const stateKey = `${cycleKey}\0${invocation.state.id}`;
        const previousHighest = highestRecoveryAttemptByCycleState.get(stateKey) ?? 0;

        if (invocation.attempt > previousHighest) {
          highestRecoveryAttemptByCycleState.set(stateKey, invocation.attempt);
        }
      }
    }

    return invocations.filter((invocation) => {
      if (invocation.threadId === null || invocation.entryId === entryId) return false;

      if (
        invocation.status !== "failed" &&
        invocation.status !== "timed-out" &&
        invocation.status !== "cancelled"
      )
        return false;

      if (attentionInvocationIds.has(invocation.invocationId)) return false;

      const cycleKey = extractInvocationSubject(invocation.context, invocation.entryId).key;
      const issueKey = semanticIssueKey(invocation.context);

      if (issueKey !== null && newestCycleByIssue.get(issueKey)?.cycleKey !== cycleKey) {
        return false;
      }

      const recoveryAttempt =
        highestRecoveryAttemptByCycleState.get(`${cycleKey}\0${invocation.state.id}`) ?? 0;

      return recoveryAttempt <= invocation.attempt;
    });
  }
  listInstanceThreadInvocations(instanceId: string, actor?: Actor): Invocation[] {
    this.ownedInstance(instanceId, actor);

    return rows(
      invocationSchema,
      this.query(
        "SELECT document FROM sm_invocations WHERE instance_id=? AND json_extract(document,'$.threadId') IS NOT NULL ORDER BY json_extract(document,'$.dispatchedAt') DESC, id DESC LIMIT 100",
      ).all(instanceId),
    );
  }
  listSkippedInvocations(instanceId: string, actor?: Actor): Invocation[] {
    this.ownedInstance(instanceId, actor);

    const instance = this.instance(instanceId);

    const allAttention = this.attentionHistory(instanceId);

    return this.skippedInvocationsFrom(
      this.listInstanceThreadInvocations(instanceId, actor),
      instance.entryId,
      allAttention,
    );
  }
  listHomeInstances(): { instance: Instance; machineName: string; summary: string }[] {
    const matched = this.activeRows(
      instanceSchema,
      this.query(
        "SELECT id AS instance_id,document FROM sm_instances WHERE json_extract(document,'$.homeThreadId') IS NOT NULL ORDER BY updated_at DESC LIMIT 200",
      ).all(),
    );

    return matched.map((instance) => ({
      instance,
      machineName: this.machine(instance.machineId).name,
      summary: this.state(instance).title,
    }));
  }
  dismissSkippedInvocation(input: { instanceId: string; invocationId: string }, actor?: Actor) {
    this.ownedInstance(input.instanceId, actor);

    let updatedRevision: number | null = null;

    const result = this.tx(() => {
      const instance = this.instance(input.instanceId);

      const invocation = row(
        invocationSchema,
        this.query("SELECT document FROM sm_invocations WHERE id=? AND instance_id=?").get(
          input.invocationId,
          input.instanceId,
        ),
      );

      if (!invocation) fail("NOT_FOUND", "Step invocation not found.");

      if (!isInvocationTerminal(decodeInvocation(invocation).phase))
        fail("CONFLICT", "Only ended step invocations can be dismissed.");

      if (invocation.dismissedAt !== null) {
        return {
          dismissedAt: invocation.dismissedAt,
          threadId: invocation.threadId,
        };
      }

      const dismissed = this.stepInvocation(invocation, { kind: "dismiss", at: this.clock() });
      this.saveInvocation(dismissed);
      instance.revision++;
      this.saveInstance(instance);
      updatedRevision = instance.revision;

      return {
        dismissedAt: dismissed.dismissedAt ?? this.clock(),
        threadId: dismissed.threadId,
      };
    });

    if (updatedRevision !== null) this.changed("instance", input.instanceId, updatedRevision);

    return result;
  }
  cacheInvocationFailureReason(invocationId: string, reason: string): boolean {
    const clean = reason.trim();

    if (!clean) return false;

    return this.tx(() => {
      const invocation = row(
        invocationSchema,
        this.query("SELECT document FROM sm_invocations WHERE id=?").get(invocationId),
      );

      if (!invocation || invocation.failureReason === clean) return false;

      this.saveInvocation({ ...invocation, failureReason: clean.slice(0, 2_000) });

      return true;
    });
  }
  listCycleEvidence(input: { instanceId: string }, actor?: Actor) {
    this.ownedInstance(input.instanceId, actor);
    this.instance(input.instanceId);

    const invocations = rows(
      invocationSchema,
      this.query(
        "SELECT document FROM sm_invocations WHERE instance_id=? ORDER BY rowid DESC LIMIT 500",
      ).all(input.instanceId),
    ).reverse();

    const inboxEvents = rows(
      inboxEventSchema,
      this.query(
        "SELECT document FROM sm_inbox WHERE instance_id=? AND json_extract(document,'$.type')!='timer' ORDER BY sequence DESC LIMIT 500",
      ).all(input.instanceId),
    ).reverse();

    const attentionItems = this.attentionHistory(input.instanceId, 200);

    return { invocations, inboxEvents, attentionItems };
  }
  private historyPageQuery(input: { after?: number; before?: number; limit?: number }) {
    if (input.after !== undefined && input.before !== undefined)
      fail("VALIDATION_FAILED", "Choose before or after, not both.");
    const descending = input.after === undefined;

    return {
      descending,
      order: descending ? "DESC" : "ASC",
      op: descending ? "<" : ">",
      cursor: descending ? (input.before ?? Number.MAX_SAFE_INTEGER) : (input.after ?? 0),
      limit: Math.min(100, Math.max(1, input.limit ?? 100)),
    };
  }
  listHistory(
    input: {
      instanceId: string;
      after?: number;
      before?: number;
      kinds?: string[];
      limit?: number;
    },
    actor?: Actor,
  ) {
    this.ownedInstance(input.instanceId, actor);
    this.instance(input.instanceId);

    const page = this.historyPageQuery(input);
    const kinds = input.kinds?.slice(0, 32) ?? [];

    const matches = z
      .array(historyRowSchema)
      .parse(
        this.query(
          `SELECT sequence,kind,created_at,document FROM sm_history WHERE instance_id=? AND sequence${page.op}? ${kinds.length ? `AND kind IN (${kinds.map(() => "?").join(",")})` : ""} ORDER BY sequence ${page.order} LIMIT ?`,
        ).all(input.instanceId, page.cursor, ...kinds, page.limit),
      );

    return {
      items: matches.map((item) => ({
        sequence: item.sequence,
        kind: item.kind,
        at: item.created_at,
        data: jsonValueSchema.parse(JSON.parse(item.document)),
      })),
      nextCursor: matches.at(-1)?.sequence ?? null,
      checkpoint: checkpointSchema
        .nullable()
        .parse(
          this.query(
            "SELECT through_sequence,events_pruned,entries_pruned FROM sm_checkpoints WHERE instance_id=?",
          ).get(input.instanceId) ?? null,
        ),
    };
  }
  listStateHistory(
    input: {
      instanceId: string;
      stateId?: string;
      after?: number;
      before?: number;
      limit?: number;
    },
    actor?: Actor,
  ) {
    this.ownedInstance(input.instanceId, actor);
    this.instance(input.instanceId);

    const page = this.historyPageQuery(input);

    const parameters: (string | number)[] = [input.instanceId, page.cursor];

    if (input.stateId) parameters.push(input.stateId);
    parameters.push(page.limit);

    const entries = rows(
      entrySchema,
      this.query(
        `SELECT document FROM sm_entries WHERE instance_id=? AND sequence${page.op}? ${input.stateId ? "AND state_id=?" : ""} ORDER BY sequence ${page.order} LIMIT ?`,
      ).all(...parameters),
    );

    return {
      items: entries,
      retainedSince: z
        .object({ at: z.number().nullable() })
        .parse(
          this.query(
            `SELECT MIN(json_extract(document,'$.enteredAt')) AS at FROM sm_entries WHERE instance_id=? ${input.stateId ? "AND state_id=?" : ""}`,
          ).get(...(input.stateId ? [input.instanceId, input.stateId] : [input.instanceId])),
        ).at,
      nextCursor: entries.at(-1)?.sequence ?? null,
      checkpoint: checkpointSchema
        .nullable()
        .parse(
          this.query(
            "SELECT through_sequence,entries_pruned FROM sm_checkpoints WHERE instance_id=?",
          ).get(input.instanceId) ?? null,
        ),
    };
  }
  async readLog(
    input: { invocationId: string; cursor?: number; limit?: number },
    actor?: Actor,
  ): Promise<{ text: string; nextCursor: number; truncated: boolean }> {
    const invocation =
      row(
        invocationSchema,
        this.query("SELECT document FROM sm_invocations WHERE id=?").get(input.invocationId),
      ) ?? fail("NOT_FOUND", "Step not found.");

    this.ownedInstance(invocation.instanceId, actor);

    if (invocation.retired) fail("NOT_FOUND", "This step's retained log was compacted.");

    return this.adapter.readLog({
      invocation,
      cursor: Math.max(0, input.cursor ?? 0),
      limit: Math.min(limits.logPageBytes, Math.max(1, input.limit ?? limits.logPageBytes)),
    });
  }
  tracksThread(threadId: string): boolean {
    const trackedInvocation = this.query(
      "SELECT 1 FROM sm_invocations WHERE owned=1 AND json_extract(document,'$.threadId')=? LIMIT 1",
    ).get(threadId);

    if (trackedInvocation) return true;

    const trackedHome = this.query(
      "SELECT 1 FROM sm_instances WHERE lifecycle IN ('running','paused','stopping') AND json_extract(document,'$.homeThreadId')=? LIMIT 1",
    ).get(threadId);

    return Boolean(trackedHome);
  }
  wakeForThread(threadId: string): boolean {
    if (!this.tracksThread(threadId)) return false;
    this.wake();

    return true;
  }
  wake(): void {
    this.loop.wake();
  }
  async run(signal: AbortSignal): Promise<void> {
    return this.loop.run(signal, () => this.tickBody());
  }
  async tick(): Promise<void> {
    return this.loop.tick(() => this.tickBody());
  }
  private async tickBody(): Promise<void> {
    const owned = this.activeRows(
      invocationSchema,
      this.query(
        "SELECT instance_id,document FROM sm_invocations WHERE owned=1 AND due_at<=? AND NOT EXISTS(SELECT 1 FROM sm_quarantine q WHERE q.instance_id=sm_invocations.instance_id) ORDER BY due_at,id LIMIT 100",
      ).all(this.clock()),
    );

    for (const invocation of owned) await this.reconcile(invocation);

    await this.retireClosed();

    // INVARIANT: Visit every active run even when idle rows keep their timestamps.
    const batchSize = 100;

    const page = this.query(
      `SELECT id AS instance_id,document FROM sm_instances
       WHERE id>? AND lifecycle IN ('running','paused','stopping')
       AND NOT EXISTS(SELECT 1 FROM sm_quarantine q WHERE q.instance_id=sm_instances.id)
       ORDER BY id LIMIT ?`,
    ).all(this.activeCursor, batchSize + 1);

    this.activeCursor =
      page.length > batchSize ? activeRowSchema.parse(page[batchSize - 1]).instance_id : "";
    const active = this.activeRows(instanceSchema, page.slice(0, batchSize));

    for (const original of active.sort((a, b) => a.updatedAt - b.updatedAt)) {
      try {
        await this.observeDue(original);

        const revision = this.tx(() => {
          const instance = this.instance(original.instanceId);
          const before = instance.revision;
          const lifecycle = instance.lifecycle;

          if (lifecycle === "running") this.reduce(instance);
          this.rotateSubscriptions(instance);

          if (instance.revision !== before || instance.lifecycle !== lifecycle)
            this.saveInstance(instance);
          this.compact(instance);

          return instance.revision === before ? null : instance.revision;
        });

        if (revision !== null) this.changed("instance", original.instanceId, revision);

        const pending = this.invocations(original.instanceId).find(
          (invocation) =>
            invocation.status === "pending" &&
            (!invocation.nextRetryAt || invocation.nextRetryAt <= this.clock()),
        );

        if (pending) await this.dispatch(pending);
      } catch (error) {
        if (error instanceof StateMachineError && error.message.includes("replaced")) throw error;
        this.quarantine(original.instanceId);
      }
    }
  }
  private scheduleRetirement(invocation: Invocation): void {
    this.query(
      "INSERT OR IGNORE INTO sm_retirements(attempt_id,instance_id,entry_id,due_at,created_at,byte_count,document) VALUES(?,?,?,?,?,?,?)",
    ).run(
      invocation.attemptId,
      invocation.instanceId,
      invocation.entryId,
      this.clock() + 1000,
      this.clock(),
      invocation.retainedBytes,
      JSON.stringify(invocation),
    );
  }
  private async retireClosed(): Promise<void> {
    const source = this.adapter.retire
      ? this.query(
          `WITH retained AS MATERIALIZED (
            SELECT instance_id, MIN(CASE WHEN due_at<=? THEN created_at END) AS oldest, SUM(byte_count) AS bytes
            FROM sm_retirements GROUP BY instance_id
          ), due AS MATERIALIZED (
            SELECT r.instance_id,r.bytes FROM retained r
            WHERE r.oldest IS NOT NULL
              AND NOT EXISTS(SELECT 1 FROM sm_quarantine q WHERE q.instance_id=r.instance_id)
              AND NOT EXISTS(SELECT 1 FROM sm_attention a WHERE a.instance_id=r.instance_id AND a.resolved_at IS NULL)
            ORDER BY r.oldest,r.instance_id LIMIT 100
          ), cutoffs AS MATERIALIZED (
            SELECT d.instance_id,(SELECT sequence FROM sm_entries WHERE instance_id=d.instance_id ORDER BY sequence DESC LIMIT 1 OFFSET 9999) AS sequence FROM due d
          ), pressure AS MATERIALIZED (
            SELECT instance_id FROM due WHERE bytes>=? OR (SELECT COALESCE(SUM(bytes),0) FROM retained)>=?
          ), old_candidates AS MATERIALIZED(SELECT r.attempt_id,r.created_at FROM cutoffs c CROSS JOIN sm_entries e CROSS JOIN sm_retirements r WHERE e.instance_id=c.instance_id AND e.sequence<c.sequence AND e.closed_at IS NOT NULL AND r.entry_id=e.id AND r.due_at<=? ORDER BY r.created_at,r.attempt_id LIMIT 2), aged_candidates AS MATERIALIZED(SELECT r.attempt_id,r.created_at FROM due d CROSS JOIN sm_retirements r CROSS JOIN sm_entries e WHERE r.instance_id=d.instance_id AND r.created_at<? AND r.due_at<=? AND e.id=r.entry_id AND e.closed_at IS NOT NULL ORDER BY r.created_at,r.attempt_id LIMIT 2), pressure_candidates AS MATERIALIZED(SELECT r.attempt_id,r.created_at FROM pressure p CROSS JOIN sm_retirements r CROSS JOIN sm_entries e WHERE r.instance_id=p.instance_id AND r.due_at<=? AND e.id=r.entry_id AND e.closed_at IS NOT NULL ORDER BY r.created_at,r.attempt_id LIMIT 2), candidates AS(SELECT * FROM old_candidates UNION SELECT * FROM aged_candidates UNION SELECT * FROM pressure_candidates ORDER BY created_at,attempt_id LIMIT 2) SELECT r.instance_id,r.document FROM candidates c JOIN sm_retirements r ON r.attempt_id=c.attempt_id ORDER BY c.created_at,c.attempt_id`,
        ).all(
          this.clock(),
          45 * 1024 * 1024,
          225 * 1024 * 1024,
          this.clock(),
          this.clock() - limits.historyAgeMs,
          this.clock(),
          this.clock(),
        )
      : this.query(
          "SELECT r.instance_id,r.document FROM sm_retirements r JOIN sm_entries e ON e.id=r.entry_id WHERE r.due_at<=? AND e.closed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM sm_quarantine q WHERE q.instance_id=r.instance_id) ORDER BY r.created_at,r.attempt_id LIMIT 2",
        ).all(this.clock());

    const invocations = this.activeRows(invocationSchema, source);

    for (const invocation of invocations) {
      let retired = false;

      try {
        await this.adapter.retire?.(invocation);
        retired = true;
      } catch {
        retired = false;
      }

      this.tx(() => {
        if (!retired) {
          this.query("UPDATE sm_retirements SET due_at=? WHERE attempt_id=?").run(
            this.clock() + limits.reconcileMs,
            invocation.attemptId,
          );

          return;
        }

        const current = row(
          invocationSchema,
          this.query("SELECT document FROM sm_invocations WHERE id=?").get(invocation.invocationId),
        );

        if (current?.attemptId === invocation.attemptId && !current.owned)
          this.saveInvocation(this.stepInvocation(current, { kind: "retire" }));

        this.query("DELETE FROM sm_retirements WHERE attempt_id=?").run(invocation.attemptId);
        const instance = this.instance(invocation.instanceId);
        this.history(instance, "retired", {
          invocationId: invocation.invocationId,
          attemptId: invocation.attemptId,
          specHash: invocation.specHash,
          quiescentAt: invocation.quiescentAt,
          retainedBytes: invocation.retainedBytes,
        });
      });
    }
  }
  private enqueueInternal(
    instance: Instance,
    subscription: Subscription,
    event: { type: string; payload: JsonValue; subject: string },
  ): boolean {
    const existing = row(
      inboxEventSchema,
      this.query(
        "SELECT document FROM sm_inbox WHERE instance_id=? AND subscription_id=? AND epoch=0 AND status='pending' LIMIT 1",
      ).get(instance.instanceId, subscription.subscriptionId),
    );

    if (existing) {
      existing.type = event.type;
      existing.payload = event.payload;
      existing.subject = event.subject;
      this.query("UPDATE sm_inbox SET payload_hash=?,document=? WHERE id=?").run(
        hash(event),
        JSON.stringify(existing),
        existing.eventId,
      );

      return true;
    }

    if (this.pendingEventCount(instance.instanceId) >= limits.pendingEvents) return false;
    this.query(
      "DELETE FROM sm_inbox WHERE subscription_id=? AND epoch=0 AND status!='pending'",
    ).run(subscription.subscriptionId);
    this.enqueue(
      instance,
      event.type,
      event.payload,
      event.subject,
      subscription.subscriptionId,
      0,
      "internal",
    );

    return true;
  }
  private async observeDue(original: Instance): Promise<void> {
    if (original.lifecycle !== "running") return;

    for (const subscription of this.subscriptions(original.instanceId, original.entryId)) {
      if (subscription.nextDue === null || subscription.nextDue > this.clock()) continue;

      if (subscription.pendingEvent) {
        this.withActiveSubscription(original, subscription.subscriptionId, (instance, current) => {
          if (!current.pendingEvent) return;

          if (this.enqueueInternal(instance, current, current.pendingEvent)) {
            current.pendingEvent = null;
            current.nextDue = this.clock() + (current.everyMs ?? 300000);
          } else current.nextDue = this.clock() + 1000;
        });
        continue;
      }

      const state = this.state(original);

      let observation: Awaited<ReturnType<NonNullable<StateMachineAdapter["observe"]>>> | null =
        null;

      try {
        observation = this.adapter.observe
          ? await this.adapter.observe({
              principal: original.principal,
              instanceId: original.instanceId,
              entryId: original.entryId,
              subscriptionId: subscription.subscriptionId,
              state,
              context: original.context,
              environmentId: original.environmentId,
            })
          : null;

        if (observation) {
          boundJson(observation.value, 16384);

          if (observation.event) boundJson(observation.event.payload, 16384);
        }
      } catch (error) {
        this.tx(() => {
          const instance = this.instance(original.instanceId);

          if (instance.entryId === original.entryId) {
            const revision = instance.revision;
            this.attention(
              instance,
              "capability-unavailable",
              "Observation failed",
              error instanceof Error ? error.message : "The observer failed.",
              null,
            );
            subscription.nextDue = this.clock() + (subscription.everyMs ?? 300000);
            this.saveSubscription(subscription);

            if (instance.revision !== revision) this.saveInstance(instance);
          }
        });
        continue;
      }

      this.withActiveSubscription(original, subscription.subscriptionId, (instance, current) => {
        current.nextDue = this.clock() + (current.everyMs ?? 300000);
        current.observedAt = this.clock();
        current.observationCount++;
        let event: { type: string; payload: JsonValue; subject: string } | null = null;

        if (observation) {
          const valueHash = hash(observation.value);

          const fresh =
            observation.sourceVersion === undefined ||
            current.sourceVersion === null ||
            observation.sourceVersion > current.sourceVersion;

          const changed = fresh && valueHash !== current.observationHash;

          if (fresh) {
            current.observation = observation.value;
            current.observationHash = valueHash;
            current.sourceVersion = observation.sourceVersion ?? current.sourceVersion;
          }

          if (changed && observation.event) event = observation.event;
        } else
          event = {
            type: "timer",
            subject: subscription.subscriptionId,
            payload: {
              intendedAt: subscription.nextDue,
              actualAt: this.clock(),
              missedCount: Math.max(
                0,
                Math.floor(
                  (this.clock() - (subscription.nextDue ?? this.clock())) /
                    (subscription.everyMs ?? 300000),
                ),
              ),
            },
          };

        if (event && !this.enqueueInternal(instance, current, event)) {
          current.pendingEvent = event;
          current.nextDue = this.clock() + 1000;
        }
      });
    }
  }
  private withActiveSubscription(
    original: Instance,
    subscriptionId: string,
    fn: (
      instance: Instance,
      current: ReturnType<StateMachineService["subscriptions"]>[number],
    ) => void,
  ): void {
    this.tx(() => {
      const instance = this.instance(original.instanceId);

      if (instance.entryId !== original.entryId || instance.lifecycle !== "running") return;

      const current = row(
        subscriptionSchema,
        this.query(
          "SELECT document FROM sm_subscriptions WHERE id=? AND instance_id=? AND entry_id=?",
        ).get(subscriptionId, instance.instanceId, instance.entryId),
      );

      if (!current) return;
      const sequence = instance.sequence;
      fn(instance, current);
      this.saveSubscription(current);

      if (instance.sequence !== sequence) this.saveInstance(instance);
    });
  }
  private reduce(instance: Instance): void {
    let cause: AttentionCause | null = null;
    let microsteps = 0;
    let processed = 0;

    while (instance.lifecycle === "running" && processed < 100) {
      const state = this.state(instance);

      const pending = row(
        inboxEventSchema,
        this.query(
          "SELECT document FROM sm_inbox WHERE instance_id=? AND status='pending' ORDER BY sequence LIMIT 1",
        ).get(instance.instanceId),
      );

      const stale = pending !== null && pending.entryId !== instance.entryId;

      const active = this.invocations(instance.instanceId).find(
        (invocation) =>
          invocation.entryId === instance.entryId &&
          (invocation.owned || !isInvocationTerminal(decodeInvocation(invocation).phase)),
      );

      if (active && !stale) break;

      const event: InboxEvent | null =
        pending ??
        (state.kind === "choice"
          ? {
              eventId: id("evt"),
              instanceId: instance.instanceId,
              entryId: instance.entryId,
              sequence: instance.sequence,
              type: "always",
              payload: {},
              subject: instance.entryId,
              receivedAt: this.clock(),
              status: "pending",
              reason: null,
              subscriptionId: null,
              epoch: null,
            }
          : null);

      if (!event) break;
      processed++;
      let transition = null;

      try {
        if (!stale)
          transition = selectTransition(
            this.definition(instance),
            instance.stateId,
            { type: event.type, payload: event.payload, outcome: event.outcome },
            instance.context,
            event.type.startsWith("result.") ? event.payload : undefined,
          );
      } catch (error) {
        this.attention(
          instance,
          "instance-failed",
          "Transition could not be evaluated",
          error instanceof Error ? error.message : "Guard evaluation failed.",
          null,
        );
        this.transitionRun(instance, { kind: "pause-on-fault" });
        break;
      }

      if (transition && microsteps >= this.definition(instance).limits.microstepsPerWake) {
        this.attention(
          instance,
          "non-yielding-cycle",
          "NON_YIELDING_CYCLE",
          "The machine did not yield within its transition limit.",
          null,
        );
        this.transitionRun(instance, { kind: "pause-on-fault" });
        instance.revision++;
        break;
      }

      event.status = transition ? "consumed" : "ignored";
      event.reason = stale ? "stale visit" : transition ? null : "no matching transition";

      if (pending)
        this.query("UPDATE sm_inbox SET status=?,document=? WHERE id=?").run(
          event.status,
          JSON.stringify(event),
          event.eventId,
        );

      if (event.subscriptionId && event.epoch !== 0) {
        const subscription = row(
          subscriptionSchema,
          this.query("SELECT document FROM sm_subscriptions WHERE id=?").get(event.subscriptionId),
        );

        if (subscription && subscription.epoch === event.epoch) {
          subscription.settled++;
          this.saveSubscription(subscription);
        }
      }

      this.history(instance, "event", {
        eventId: event.eventId,
        type: event.type,
        disposition: event.status,
        reason: event.reason,
      });

      if (!transition) {
        if (!stale && (state.kind === "agent" || state.kind === "command")) {
          this.attention(
            instance,
            "instance-failed",
            "Step ended without a transition",
            "The step has stopped, but this definition has no matching outcome route. Stop this run and publish an explicit route before starting another instance.",
            event.subject,
            [],
            null,
            this.causeOf(instance, state, event),
          );
          instance.revision++;
          this.transitionRun(instance, { kind: "complete-pause-after-step" });

          break;
        }

        if (!pending) {
          this.attention(
            instance,
            "instance-failed",
            "No choice matched",
            "Add a default choice transition.",
            null,
          );
          this.transitionRun(instance, { kind: "pause-on-fault" });
          break;
        }

        continue;
      }

      let context: JsonObject;

      try {
        context = applyContextPatch(
          instance.context,
          transition.contextPatch,
          { context: instance.context, event: event.payload, result: event.payload },
          this.definition(instance).contextSchema,
        );
      } catch (error) {
        this.attention(
          instance,
          "instance-failed",
          "Context change failed",
          error instanceof Error ? error.message : "Invalid context.",
          null,
        );
        this.transitionRun(instance, { kind: "pause-on-fault" });
        break;
      }

      const entry = row(
        entrySchema,
        this.query("SELECT document FROM sm_entries WHERE id=?").get(instance.entryId),
      );

      if (!entry) fail("NOT_FOUND", "Current visit is missing.");

      // A choice can route the failed step to a manual gate in the same tick.
      const target = this.definition(instance).states.find(
        (candidate) => candidate.id === transition.to,
      );

      if (state.kind !== "choice" && (target?.kind === "manual" || target?.kind === "choice"))
        cause = this.causeOf(instance, state, event);

      entry.exitedAt = this.clock();
      entry.exitTrigger = event.type;
      this.query("UPDATE sm_entries SET closed_at=?,document=? WHERE id=?").run(
        entry.exitedAt,
        JSON.stringify(entry),
        entry.entryId,
      );
      this.query(
        "UPDATE sm_attention SET resolved_at=?,document=json_set(document,'$.resolvedAt',?) WHERE instance_id=? AND entry_id=? AND resolved_at IS NULL",
      ).run(entry.exitedAt, entry.exitedAt, instance.instanceId, instance.entryId);
      instance.context = context;
      instance.revision++;
      microsteps++;

      if (
        transition.to === this.definition(instance).initialStateId &&
        (event.type === "succeeded" || event.type.startsWith("result."))
      )
        instance.cyclesCompleted++;
      instance.lastTransition = { transitionId: transition.id, at: this.clock() };
      this.history(instance, "transition", {
        transitionId: transition.id,
        from: instance.stateId,
        to: transition.to,
        entryId: instance.entryId,
      });
      this.enter(instance, transition.to, target?.kind === "manual" ? cause : null);

      if (instance.pauseAfterStep) {
        this.transitionRun(instance, { kind: "complete-pause-after-step" });
        break;
      }

      if (this.state(instance).kind !== "choice") break;
    }
  }
  private async dispatch(original: Invocation): Promise<void> {
    const instance = this.instance(original.instanceId);

    if (
      instance.lifecycle !== "running" ||
      instance.entryId !== original.entryId ||
      this.query(
        "SELECT 1 FROM sm_attention WHERE instance_id=? AND entry_id=? AND resolved_at IS NULL AND json_extract(document,'$.kind')!='gate' LIMIT 1",
      ).get(instance.instanceId, instance.entryId)
    )
      return;
    let authority: AuthorityDecision = { allowed: original.state.effect !== "external-write" };
    let authorizeError: string | null = null;
    let capacityWait: string | null = null;

    try {
      this.ownedMachine(instance.machineId, { kind: "client", principal: original.principal });

      if (
        original.principal.userId !== instance.principal.userId ||
        (!isLocalOwner(original.principal) && original.state.effect === "external-write")
      )
        fail("AUTHORITY_REQUIRED", "The execution principal cannot use this standing authority.");

      if (this.adapter.authorize)
        authority = await this.adapter.authorize({
          ...original,
          generation: this.generation,
          deadlineAt: this.clock() + original.state.deadlineMs,
        });

      if (authority.allowed && original.state.kind === "agent" && this.adapter.agentAdmission)
        capacityWait = await this.adapter.agentAdmission(original);
    } catch (error) {
      authority = { allowed: false };
      authorizeError =
        error instanceof Error && error.message.trim().length > 0
          ? error.message.trim()
          : "Authorization check failed before start.";
    }

    const reservation = this.tx(() => {
      const latest = this.instance(instance.instanceId);

      const current = row(
        invocationSchema,
        this.query("SELECT document FROM sm_invocations WHERE id=?").get(original.invocationId),
      );

      if (
        !current ||
        current.status !== "pending" ||
        latest.lifecycle !== "running" ||
        latest.entryId !== current.entryId
      )
        return null;

      const preDispatchFailureReason =
        authorizeError ??
        (current.state.effect !== "external-write" && !authority.allowed
          ? "Step precondition check refused execution before start."
          : null);

      if (preDispatchFailureReason !== null) {
        this.saveInvocation(
          this.stepInvocation(current, { kind: "fail-before-dispatch", at: this.clock() }),
        );
        this.enqueue(latest, "failed", { reason: preDispatchFailureReason }, current.invocationId);
        latest.revision++;
        this.saveInstance(latest);
        this.history(latest, "attempt-ended", {
          invocationId: current.invocationId,
          attemptId: current.attemptId,
          status: "failed",
          quiescentAt: this.clock(),
          reason: preDispatchFailureReason,
        });

        return null;
      }

      if (
        current.state.effect === "external-write" &&
        (!authority.allowed || !authority.reference || !authority.scope)
      ) {
        this.attention(
          latest,
          "authority-required",
          "AUTHORITY_REQUIRED",
          "This action requires an exact existing standing authority. Client decisions cannot grant it.",
          current.invocationId,
        );
        this.saveInstance(latest);

        return null;
      }

      const owners = z
        .array(environmentRowSchema)
        .parse(this.query("SELECT environment_id FROM sm_invocations WHERE owned=1").all());

      const startsBefore = latest.starts.length;
      latest.starts = latest.starts.filter((at) => at > this.clock() - limits.actionRateWindowMs);

      const reason =
        owners.length >= limits.globalActions
          ? "Plugin concurrency limit"
          : owners.some((owner) => owner.environment_id === current.environmentId)
            ? "Environment is busy"
            : latest.starts.length >= this.definition(latest).limits.actionStartsPerFiveMinutes
              ? "Action start rate limit"
              : capacityWait;

      if (reason) {
        if (
          current.admissionReason === reason &&
          latest.phase === "queued" &&
          current.nextRetryAt === null
        ) {
          if (latest.starts.length !== startsBefore) this.saveInstance(latest);

          return null;
        }

        latest.revision++;
        this.saveInvocation(this.stepInvocation(current, { kind: "defer-admission", reason }));
        this.transitionRun(latest, { kind: "set-phase", phase: "queued" });
        this.saveInstance(latest);

        return null;
      }

      let repairSubject: string | null = null;

      const repairProfile =
        current.state.kind === "agent" &&
        this.definition(latest).transitions.some(
          (edge) => edge.from === current.state.id && edge.trigger.kind === "budget-exhausted",
        );

      if (repairProfile) {
        const sourceSchema = this.definition(latest).contextSchema.properties.sourceSha;

        const source = z
          .string()
          .regex(/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/)
          .safeParse(latest.context.sourceSha);

        if (sourceSchema && !source.success) {
          this.attention(
            latest,
            "instance-failed",
            "VALIDATION_FAILED",
            "A repair needs the exact pinned source SHA.",
            current.invocationId,
          );
          this.saveInstance(latest);

          return null;
        }

        const subject = source.success ? source.data : latest.instanceId;

        if (!Object.hasOwn(latest.budget, subject) && Object.keys(latest.budget).length >= 1000) {
          this.attention(
            latest,
            "retries-exhausted",
            "Repair subject limit reached",
            "This instance retains 1,000 source repair counters. Inspect its evidence, stop and archive it, then explicitly start a new instance to continue. Existing counters are preserved.",
            current.invocationId,
          );
          this.saveInstance(latest);

          return null;
        }

        const used = latest.budget[subject] ?? 0;

        if (used >= this.definition(latest).limits.repairAttemptsPerSubject) {
          this.saveInvocation(this.stepInvocation(current, { kind: "exhaust-budget" }));
          this.enqueue(latest, "budget-exhausted", { subject, used }, current.invocationId);
          latest.revision++;
          this.saveInstance(latest);

          return null;
        }

        repairSubject = subject;
        latest.budget[subject] = used + 1;
      }

      this.adjustAttempts(current.entryId, 1);

      const admitted = this.stepInvocation(current, {
        kind: "admit",
        dispatchedAt: this.clock(),
        deadlineAt: this.clock() + current.state.deadlineMs,
        generation: this.generation,
        dueAt: this.clock() + 1_000,
        authority:
          authority.reference && authority.scope
            ? { reference: authority.reference, scope: authority.scope }
            : null,
      });

      latest.starts.push(admitted.dispatchedAt);
      this.transitionRun(latest, { kind: "set-phase", phase: "executing" });
      latest.revision++;
      this.saveInvocation(admitted);
      this.saveInstance(latest);

      return { admitted, pending: current, repairSubject };
    });

    if (!reservation) {
      const latest = this.instance(instance.instanceId);

      if (latest.revision !== instance.revision)
        this.changed("instance", latest.instanceId, latest.revision);

      return;
    }

    const { admitted: invocation, pending, repairSubject } = reservation;
    let observation: StartOutcome;

    try {
      observation = await this.adapter.start(invocation);
    } catch (error) {
      observation = {
        status: "uncertain",
        confirmedLive: false,
        reason: error instanceof Error ? error.message : "Submission outcome is unknown.",
      };
    }

    this.tx(() => {
      const latest = this.instance(invocation.instanceId);

      const current = row(
        invocationSchema,
        this.query("SELECT document FROM sm_invocations WHERE id=?").get(invocation.invocationId),
      );

      if (!current?.owned || current.attemptId !== invocation.attemptId) return;

      if (observation.status === "machine-busy") {
        this.releaseBusyStart(latest, current, pending, repairSubject, observation.reason);
      } else {
        this.history(latest, "dispatch", {
          invocationId: invocation.invocationId,
          attemptId: invocation.attemptId,
          deadlineAt: invocation.deadlineAt,
          generation: this.generation,
        });
        this.applyObservation(latest, current, observation);
      }

      this.saveInstance(latest);
    });
    this.changed("instance", invocation.instanceId, this.instance(invocation.instanceId).revision);
  }
  private adjustAttempts(entryId: string, delta: 1 | -1): void {
    const entry = row(
      entrySchema,
      this.query("SELECT document FROM sm_entries WHERE id=?").get(entryId),
    );

    if (!entry) return;
    entry.attempts += delta;
    this.query("UPDATE sm_entries SET document=? WHERE id=?").run(JSON.stringify(entry), entryId);
  }
  private releaseBusyStart(
    instance: Instance,
    current: Invocation,
    pending: Invocation,
    repairSubject: string | null,
    reason: string,
  ): void {
    // The intent was committed before spawn so a crash must still reconcile it.
    // Only the matching refused start may give its reservation back.
    if (
      current.state.kind !== "agent" ||
      current.threadId !== null ||
      current.confirmedLive ||
      current.candidate !== null ||
      instance.entryId !== current.entryId
    ) {
      this.makeUncertain(instance, current, "Conflicting evidence about the worker launch.");

      return;
    }

    const index = instance.starts.lastIndexOf(current.dispatchedAt);

    if (index >= 0) instance.starts.splice(index, 1);
    this.adjustAttempts(current.entryId, -1);

    if (repairSubject !== null) {
      const used = instance.budget[repairSubject]!;

      if (used === 1) delete instance.budget[repairSubject];
      else instance.budget[repairSubject] = used - 1;
    }

    instance.revision++;

    // A control may have arrived while spawn was in flight. Never revive stopped work.
    if (
      current.cancelReason !== null ||
      instance.lifecycle === "stopping" ||
      instance.lifecycle === "stopped"
    ) {
      const stopping = instance.lifecycle === "stopping" || instance.lifecycle === "stopped";
      this.saveInvocation(
        this.stepInvocation(pending, {
          kind: "request-cancel",
          reason: stopping ? "stop" : "cancel",
          at: this.clock(),
          setQuiescent: true,
        }),
      );

      if (stopping) {
        this.transitionRun(instance, {
          kind: "owned-work-quiescent",
          remainingOwned: this.invocations(instance.instanceId).some((item) => item.owned),
        });
        this.closeUncertainty(instance, current);
        this.resolveStoppedGates(instance);
      } else this.enqueue(instance, "cancelled", {}, current.invocationId);

      return;
    }

    this.saveInvocation(this.stepInvocation(pending, { kind: "defer-admission", reason }));
    this.transitionRun(instance, { kind: "set-phase", phase: "queued" });

    if (instance.pauseAfterStep)
      this.transitionRun(instance, { kind: "complete-pause-after-step" });
  }
  private async reconcile(original: Invocation): Promise<void> {
    let observation: InvocationObservation;

    const timedOut =
      this.clock() >= original.deadlineAt &&
      (original.receivedAt === null || original.receivedAt > original.deadlineAt);

    const graceElapsed =
      original.receivedAt !== null &&
      this.clock() - original.receivedAt >= limits.quiescenceGraceMs;

    try {
      observation =
        original.cancelReason !== null ||
        original.status === "cancel-requested" ||
        timedOut ||
        graceElapsed
          ? await this.adapter.cancel(original)
          : await this.adapter.inspect(original);
    } catch (error) {
      observation = {
        status: "uncertain",
        confirmedLive: false,
        reason: error instanceof Error ? error.message : "The exact worker could not be inspected.",
      };
    }

    const revision = this.tx(() => {
      const instance = this.instance(original.instanceId);
      const before = instance.revision;

      const current = row(
        invocationSchema,
        this.query("SELECT document FROM sm_invocations WHERE id=?").get(original.invocationId),
      );

      if (!current || !current.owned || current.attemptId !== original.attemptId) return null;
      const status = current.status;
      const threadId = current.threadId;
      const live = current.confirmedLive;
      const deadlineAt = current.deadlineAt;
      const candidate = current.candidate;
      const phase = instance.phase;
      const lifecycle = instance.lifecycle;
      const sequence = instance.sequence;

      const cancelReason: CancelReason | null =
        timedOut && !current.cancelReason
          ? "timeout"
          : graceElapsed && !current.cancelReason
            ? "grace"
            : null;

      let updated = this.applyObservation(instance, current, observation, { cancelReason });

      if (graceElapsed && observation.status !== "quiescent")
        updated = this.makeUncertain(
          instance,
          updated,
          "The result was submitted, but the worker has not stopped within 60 seconds.",
        );

      if (
        instance.revision === before &&
        (updated.status !== status ||
          updated.threadId !== threadId ||
          updated.confirmedLive !== live ||
          updated.deadlineAt !== deadlineAt ||
          updated.candidate !== candidate ||
          instance.phase !== phase ||
          instance.lifecycle !== lifecycle)
      )
        instance.revision++;

      if (instance.revision !== before || instance.sequence !== sequence)
        this.saveInstance(instance);

      return instance.revision === before ? null : instance.revision;
    });

    if (revision !== null) this.changed("instance", original.instanceId, revision);
  }

  private causeOf(
    instance: Instance,
    state: StateDefinition,
    event: InboxEvent,
  ): AttentionCause | null {
    if (state.kind !== "agent" && state.kind !== "command") return null;

    const invocation = row(
      invocationSchema,
      this.query("SELECT document FROM sm_invocations WHERE id=? AND instance_id=?").get(
        event.subject,
        instance.instanceId,
      ),
    );

    if (!invocation) return null;

    const stated = isJsonObject(event.payload)
      ? z.string().trim().min(1).safeParse(event.payload.reason)
      : null;

    const reported = rows(
      attentionSchema,
      this.query(
        "SELECT document FROM sm_attention WHERE instance_id=? AND entry_id=? ORDER BY rowid DESC",
      ).all(instance.instanceId, invocation.entryId),
    ).find((item) => item.invocationId === invocation.invocationId && item.bodyMarkdown !== "");

    const reason = stated?.success ? stated.data : (reported?.bodyMarkdown ?? null);

    return {
      stateId: state.id,
      stateTitle: state.title,
      outcome: event.type,
      reason: reason === null ? null : reason.slice(0, 2_000),
      invocationId: invocation.invocationId,
      threadId: invocation.threadId,
      at: invocation.quiescentAt ?? this.clock(),
    };
  }
  private closeUncertainty(instance: Instance, invocation: Invocation): void {
    const now = this.clock();

    const resolved = this.query(
      "UPDATE sm_attention SET resolved_at=?,document=json_set(document,'$.resolvedAt',?) WHERE instance_id=? AND entry_id=? AND resolved_at IS NULL AND json_extract(document,'$.kind')='uncertain' AND json_extract(document,'$.invocationId')=?",
    ).run(now, now, instance.instanceId, invocation.entryId, invocation.invocationId);

    if (resolved.changes && instance.phase === "uncertain") {
      this.transitionRun(instance, { kind: "set-phase", phase: "executing" });
      instance.revision++;
    }
  }
  private makeUncertain(instance: Instance, invocation: Invocation, reason: string): Invocation {
    const uncertain = this.stepInvocation(invocation, {
      kind: "mark-unknown",
      acknowledge: false,
      dueAt: this.clock() + limits.reconcileMs,
    });

    this.transitionRun(instance, { kind: "set-phase", phase: "uncertain" });
    this.attention(
      instance,
      "uncertain",
      "Outcome unknown",
      reason,
      uncertain.invocationId,
      [
        {
          name: "reconcile",
          label: "Reconcile worker",
          targetStateId: null,
          evidenceRequired: false,
          disabledReason: uncertain.confirmedLive ? "The step is confirmed running." : null,
        },
      ],
      null,
      {
        stateId: uncertain.state.id,
        stateTitle: uncertain.state.title,
        outcome: "uncertain",
        reason,
        invocationId: uncertain.invocationId,
        threadId: uncertain.threadId,
        at: this.clock(),
      },
    );
    this.saveInvocation(uncertain);
    this.transitionRun(instance, { kind: "complete-pause-after-step" });

    return uncertain;
  }
  private updateAgentInput(
    instance: Instance,
    invocation: Invocation,
    observation: InvocationObservation,
    threadId: string | null,
  ): { ok: true } | { ok: false; invocation: Invocation } {
    const waiting = observation.waitingForPerson;

    if (invocation.state.kind !== "agent" && !waiting) return { ok: true };

    if (
      waiting &&
      (invocation.state.kind !== "agent" || waiting.threadId !== threadId || !waiting.interactionId)
    ) {
      return {
        ok: false,
        invocation: this.makeUncertain(
          instance,
          invocation,
          "The pending question could not be linked to the exact owned worker.",
        ),
      };
    }

    const questions = rows(
      attentionSchema,
      this.query(
        "SELECT document FROM sm_attention WHERE instance_id=? AND entry_id=? AND resolved_at IS NULL AND json_extract(document,'$.kind')='agent-input' AND json_extract(document,'$.invocationId')=?",
      ).all(instance.instanceId, invocation.entryId, invocation.invocationId),
    );

    let resolved = false;

    for (const question of questions) {
      if (question.interactionId === waiting?.interactionId) continue;
      question.resolvedAt = this.clock();
      this.query("UPDATE sm_attention SET resolved_at=?,document=? WHERE id=?").run(
        question.resolvedAt,
        JSON.stringify(question),
        question.attentionId,
      );
      instance.revision++;
      resolved = true;
      this.history(instance, "problem", {
        attentionId: question.attentionId,
        kind: "agent-input",
        disposition: "resolved",
        interactionId: question.interactionId,
      });
    }

    if (waiting) {
      this.attention(
        instance,
        "agent-input",
        "Worker needs an answer",
        "Open the worker thread to answer its pending question.",
        invocation.invocationId,
        [],
        waiting.interactionId,
      );
    } else if (
      resolved &&
      instance.phase === "needs-person" &&
      !this.query(
        "SELECT id FROM sm_attention WHERE instance_id=? AND entry_id=? AND resolved_at IS NULL LIMIT 1",
      ).get(instance.instanceId, instance.entryId)
    ) {
      this.transitionRun(instance, { kind: "set-phase", phase: "executing" });
    }

    return { ok: true };
  }
  private applyObservation(
    instance: Instance,
    invocation: Invocation,
    observation: InvocationObservation,
    options: {
      clearUnknownAcknowledged?: boolean;
      cancelReason?: CancelReason | null;
      receivedAt?: number;
    } = {},
  ): Invocation {
    const threadId = observation.threadId ?? invocation.threadId;
    const confirmedLive = observation.confirmedLive;
    const retrySafe = observation.retrySafe ?? invocation.retrySafe;
    const retainedBytes = observation.retainedBytes ?? invocation.retainedBytes;
    const now = this.clock();
    let dueAt = now + 1_000;
    let nextDeadlineAt = invocation.deadlineAt;

    if (observation.status === "uncertain" || observation.status === "not-found") {
      const observed = this.stepInvocation(invocation, {
        kind: "observe-uncertain",
        threadId,
        confirmedLive,
        retrySafe,
        retainedBytes,
        dueAt,
      });

      return this.makeUncertain(
        instance,
        observed,
        observation.reason ?? "The submission may have started. It will not be submitted again.",
      );
    }

    if (
      invocation.status === "uncertain" &&
      (observation.status === "quiescent" ||
        (confirmedLive && threadId !== null && invocation.receivedAt === null))
    )
      this.closeUncertainty(instance, invocation);

    const inputCheck = this.updateAgentInput(instance, invocation, observation, threadId);

    if (!inputCheck.ok) return inputCheck.invocation;

    let candidate = invocation.candidate;
    let receivedAt = invocation.receivedAt;

    if (observation.result && !candidate) {
      boundJson(observation.result, 16_384);
      candidate = observation.result;
      receivedAt = options.receivedAt ?? now;
    }

    if (observation.status === "running" || confirmedLive) {
      let next = invocation;

      if (options.cancelReason)
        next = this.stepInvocation(next, {
          kind: "request-cancel",
          reason: options.cancelReason,
          at: dueAt,
          setQuiescent: false,
          preserveExistingReason: true,
        });

      if (
        observation.status === "running" &&
        observation.deferred &&
        !options.cancelReason &&
        invocation.cancelReason === null
      ) {
        switch (observation.deferred.kind) {
          case "concurrency-queue":
            nextDeadlineAt = Math.max(invocation.deadlineAt, now + invocation.state.deadlineMs);
            dueAt = now + 5_000;
            break;
          case "provider-retry": {
            const resumeAt = Math.max(now, observation.deferred.resumeAt ?? now);
            nextDeadlineAt = Math.max(
              invocation.deadlineAt,
              resumeAt + invocation.state.deadlineMs,
            );
            dueAt = Math.min(Math.max(now + 5_000, resumeAt + 1_000), now + 60_000);
            break;
          }

          case "retry-decision":
            nextDeadlineAt = Math.max(invocation.deadlineAt, now + 60_000);
            dueAt = now + 1_000;
            break;
        }
      }

      next = this.stepInvocation(next, {
        kind: "observe-running",
        threadId,
        confirmedLive,
        retrySafe,
        retainedBytes,
        deadlineAt: nextDeadlineAt,
        dueAt,
        candidate,
        receivedAt,
      });
      this.saveInvocation(next);

      return next;
    }

    const effectiveCancelReason = invocation.cancelReason ?? options.cancelReason ?? null;

    let result: InvocationResult = candidate ?? {
      type: invocation.state.kind === "agent" ? "no-result" : "failed",
      payload: {},
    };

    if (receivedAt !== null && receivedAt > invocation.deadlineAt)
      result = { type: "timed-out", payload: {} };

    if (effectiveCancelReason === "timeout") result = { type: "timed-out", payload: {} };

    if (effectiveCancelReason === "cancel" || effectiveCancelReason === "stop")
      result = { type: "cancelled", payload: {} };
    const success = result.type === "succeeded" || result.type === "result";

    const status = success
      ? "succeeded"
      : result.type === "timed-out"
        ? "timed-out"
        : result.type === "cancelled"
          ? "cancelled"
          : "failed";

    const parsedReason = z.object({ reason: z.string() }).loose().safeParse(result.payload);
    const payloadReason = parsedReason.success ? parsedReason.data.reason.trim() : "";

    const failureReason = !success
      ? observation.reason?.trim() || payloadReason || invocation.failureReason
      : null;

    const settled = this.stepInvocation(invocation, {
      kind: "observe-quiescent",
      at: this.clock(),
      threadId,
      retrySafe,
      retainedBytes,
      status,
      candidate,
      receivedAt,
      dueAt,
      failureReason,
      clearUnknownAcknowledged: options.clearUnknownAcknowledged,
    });

    this.scheduleRetirement(settled);

    const retry =
      result.type === "failed" &&
      settled.retrySafe &&
      settled.attempt < settled.maxAttempts &&
      instance.lifecycle === "running" &&
      !instance.pauseAfterStep &&
      (settled.state.kind === "agent" || settled.state.action.retrySafety === "adapter-verified");

    this.history(instance, "attempt-ended", {
      invocationId: settled.invocationId,
      attemptId: settled.attemptId,
      status: settled.status,
      quiescentAt: settled.quiescentAt,
    });

    let finalInvocation = settled;

    if (retry) {
      const nextRetryAt = this.clock() + (limits.retryBackoffsMs[settled.attempt - 1] ?? 30_000);

      finalInvocation = this.stepInvocation(settled, {
        kind: "schedule-retry",
        attemptId: id("try"),
        attempt: settled.attempt + 1,
        nextRetryAt,
      });
      this.transitionRun(instance, { kind: "set-phase", phase: "retry-wait" });
    } else if (instance.lifecycle === "stopping" || instance.lifecycle === "stopped") {
      this.transitionRun(instance, {
        kind: "owned-work-quiescent",
        remainingOwned: this.invocations(instance.instanceId).some(
          (other) => other.invocationId !== settled.invocationId && other.owned,
        ),
      });
    } else if (instance.entryId === settled.entryId && !settled.unknownAcknowledged) {
      const event = this.enqueue(
        instance,
        result.type === "result" ? `result.${result.outcome ?? ""}` : result.type,
        result.payload,
        settled.invocationId,
      );

      if (result.outcome) {
        event.outcome = result.outcome;
        this.query("UPDATE sm_inbox SET document=? WHERE id=?").run(
          JSON.stringify(event),
          event.eventId,
        );
      }
    }

    this.resolveStoppedGates(instance);
    instance.revision++;
    this.saveInvocation(finalInvocation);

    return finalInvocation;
  }
  private rotateSubscriptions(instance: Instance): void {
    for (const subscription of this.subscriptions(instance.instanceId, instance.entryId)) {
      if (
        subscription.settled < limits.subscriptionWindow &&
        this.clock() - subscription.openedAt < limits.subscriptionWindowMs
      )
        continue;

      const pending = this.query(
        "SELECT id FROM sm_inbox WHERE subscription_id=? AND epoch=? AND status='pending' LIMIT 1",
      ).get(subscription.subscriptionId, subscription.epoch);

      if (pending) continue;
      this.query(
        "DELETE FROM sm_inbox WHERE subscription_id=? AND epoch=? AND status!='pending'",
      ).run(subscription.subscriptionId, subscription.epoch);
      subscription.epoch++;
      subscription.openedAt = this.clock();
      subscription.settled = 0;
      this.saveSubscription(subscription);
    }
  }
  private pendingEventCount(instanceId: string): number {
    return countRowSchema.parse(
      this.query(
        "SELECT COUNT(*) AS count FROM sm_inbox WHERE instance_id=? AND status='pending'",
      ).get(instanceId),
    ).count;
  }

  private compact(instance: Instance): void {
    const cutoffRow = this.query(
      "SELECT sequence FROM sm_history WHERE instance_id=? ORDER BY sequence DESC LIMIT 1 OFFSET ?",
    ).get(instance.instanceId, limits.historyRecords - 1);

    const cutoff = cutoffRow ? sequenceRowSchema.parse(cutoffRow) : null;

    const hasExpired = this.query(
      "SELECT sequence FROM sm_history WHERE instance_id=? AND created_at<? LIMIT 1",
    ).get(instance.instanceId, this.clock() - limits.historyAgeMs);

    const expired = hasExpired
      ? z
          .object({ sequence: z.number().nullable() })
          .parse(
            this.query(
              "SELECT MAX(sequence) AS sequence FROM sm_history WHERE instance_id=? AND created_at<?",
            ).get(instance.instanceId, this.clock() - limits.historyAgeMs),
          )
      : { sequence: null };

    const through = Math.max(cutoff ? cutoff.sequence - 1 : 0, expired.sequence ?? 0);

    if (through > 0) {
      const result = this.query("DELETE FROM sm_history WHERE instance_id=? AND sequence<=?").run(
        instance.instanceId,
        through,
      );

      if (Number(result.changes))
        this.query(
          "INSERT INTO sm_checkpoints(instance_id,through_sequence,updated_at) VALUES(?,?,?) ON CONFLICT(instance_id) DO UPDATE SET through_sequence=MAX(through_sequence,excluded.through_sequence),updated_at=excluded.updated_at",
        ).run(instance.instanceId, through, this.clock());
    }

    const retainedRow = this.query(
      "SELECT sequence FROM sm_entries WHERE instance_id=? ORDER BY sequence DESC LIMIT 1 OFFSET ?",
    ).get(instance.instanceId, limits.historyRecords - 1);

    const retainedEntry = retainedRow ? sequenceRowSchema.parse(retainedRow) : null;

    if (retainedEntry) {
      const eligible = z
        .array(idRowSchema)
        .parse(
          this.query(
            "SELECT id FROM sm_entries WHERE instance_id=? AND sequence<? AND closed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM sm_invocations i WHERE i.entry_id=sm_entries.id AND (i.owned=1 OR i.retired=0)) AND NOT EXISTS(SELECT 1 FROM sm_attention a WHERE a.entry_id=sm_entries.id AND a.resolved_at IS NULL) AND NOT EXISTS(SELECT 1 FROM sm_retirements r WHERE r.entry_id=sm_entries.id) LIMIT 100",
          ).all(instance.instanceId, retainedEntry.sequence),
        );

      for (const entry of eligible) {
        this.query("DELETE FROM sm_inbox WHERE entry_id=? AND status!='pending'").run(entry.id);
        this.query("DELETE FROM sm_subscriptions WHERE entry_id=?").run(entry.id);
        this.query("DELETE FROM sm_invocations WHERE entry_id=? AND owned=0").run(entry.id);
        this.query("DELETE FROM sm_attention WHERE entry_id=? AND resolved_at IS NOT NULL").run(
          entry.id,
        );
        this.query("DELETE FROM sm_entries WHERE id=?").run(entry.id);
      }
    }

    this.query("DELETE FROM sm_requests WHERE created_at<? AND scope NOT LIKE 'start:%'").run(
      this.clock() - limits.requestAgeMs,
    );
  }
}

export function createStateMachineService(options: ServiceOptions): StateMachineService {
  return new StateMachineService(options);
}
