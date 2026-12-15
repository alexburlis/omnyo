import { createHash, randomUUID } from "node:crypto";
import type { WorkflowSettings } from "./settings.js";
import type { Db } from "./data.js";
import type { JsonValue, JsonSchema } from "./types.js";
import {
  assertBoundedJson,
  canonicalizeJson,
  VALUE_LIMITS,
  SCHEMA_LIMITS,
} from "./json-value.js";
import type {
  Reader,
  WorkerCore,
  WorkerReceipt,
  WorkerRequest,
  WorkerReview,
  WorkerWait,
} from "./bot-contract.js";
import type { WorkerView, WorkerAction } from "./ui-contract.js";

type Receipt = Pick<WorkerReceipt, "requestId" | "threadId" | "evidence">;

type State =
  | { kind: "blocked" }
  | { kind: "ready"; repair: WorkerRequest["repair"] }
  | { kind: "submitted"; request: WorkerRequest }
  | {
      kind: "running";
      request: WorkerRequest;
      receipt: Receipt;
      wait: WorkerWait | null;
    }
  | {
      kind: "returned";
      request: WorkerRequest;
      receipt: Receipt;
      result?: JsonValue;
      operations: string[];
      reason: string;
    }
  | {
      kind: "invalid" | "failed";
      request: WorkerRequest;
      receipt: Receipt;
      reason: string;
    }
  | {
      kind: "complete";
      request: WorkerRequest;
      receipt: Receipt;
      result: JsonValue;
    };

interface Call {
  invocation: string;
  attempt: number;
  state: State;
  previous: Receipt[];
  source: "live" | "attached" | "cached";
  snoozed: string | null;
  issue: string | null;
}

type Status =
  | "running"
  | "succeeded"
  | "superseded"
  | "stop"
  | "takeover"
  | "cancelled";

interface Run {
  id: string;
  resumedFromRunId: string | null;
  createdAt: number;
  revision: number;
  status: Status;
  review: WorkerReview;
  calls: Call[];
  ceiling: Pick<WorkflowSettings, "maxAgentCalls" | "maxConcurrentAgents">;
}

const digest = (value: unknown) =>
  createHash("sha256").update(canonicalizeJson(value)).digest("hex");

const unavailable = () =>
  new Error("Worker history is unavailable. Check access and reopen the run.");

const stale = () =>
  new Error("The run changed. Review the current result before continuing.");

const unresolved =
  "The worker receipt is unconfirmed. Reconcile the original operation before retrying.";

function initialize(review: WorkerReview): Call[] {
  const calls: Call[] = [];

  let prefix = digest([
    review.lineage,
    review.scope,
    review.revision,
    review.machineId,
  ]);

  for (const [position, step] of review.steps.entries()) {
    assertBoundedJson(step.input, "Worker input", VALUE_LIMITS);
    assertBoundedJson(step.outputSchema, "Worker schema", SCHEMA_LIMITS);

    if (
      step.dependsOn.some((i) => !Number.isInteger(i) || i < 0 || i >= position)
    )
      throw new Error("Worker dependencies must refer to earlier steps.");
    prefix = digest(["worker-v1", prefix, position, step]);
    calls.push({
      invocation: prefix,
      attempt: 1,
      source: step.source.kind === "provider" ? "attached" : "live",
      state: { kind: "blocked" },
      previous: [],
      snoozed: null,
      issue: null,
    });
  }

  return calls;
}

function requestFor(run: Run, position: number): WorkerRequest {
  const { review, calls } = run;
  const call = calls[position]!;
  const step = review.steps[position]!;

  const inputs = step.dependsOn.map((i) => {
    const state = calls[i]!.state;

    if (state.kind !== "complete") throw stale();

    return state.result;
  });

  const repair = call.state.kind === "ready" ? call.state.repair : null;

  return {
    scope: review.scope,
    lineage: review.lineage,
    revision: review.revision,
    step,
    inputs,
    invocation: call.invocation,
    attempt: call.attempt,
    repair,
    operationKey: digest([call.invocation, inputs, call.attempt, repair]),
  };
}

function callCount(run: Run) {
  return run.calls.reduce((sum, c) => sum + c.attempt, 0);
}

function waitFor(call: Call) {
  return call.state.kind === "running" ? call.state.wait : null;
}

function readerPresent(reader: Reader, workspaceId?: string) {
  const user = reader.experimental_callerUser;

  if (!user?.userId) return false;

  if (!("experimental_caller" in reader))
    return reader.callerSurface === "cli" && !reader.signal?.aborted;

  if (
    reader.experimental_caller.kind !== "client" ||
    reader.experimental_signal.aborted
  )
    return false;

  if (reader.callerSurface === "cli") return true;

  if (reader.callerSurface !== "app") return false;

  if (user.role !== "owner") return true;
  const session = reader.experimental_humanActionContext;

  return (
    !!session?.ownerInteractive &&
    !!session.sessionId &&
    session.expiresAt > Date.now() &&
    "ownerKey" in session &&
    typeof session.ownerKey === "string" &&
    !!session.ownerKey &&
    (workspaceId === undefined || session.ownerKey === workspaceId)
  );
}

export class WorkerHistory {
  constructor(
    private readonly db: Db,
    private readonly source:
      | WorkerCore
      | (() => WorkerCore | undefined)
      | undefined,
    private readonly validate: (
      schema: JsonSchema,
      value: JsonValue,
    ) => { valid: true } | { valid: false; error: string },
    private readonly limits: () => WorkflowSettings,
    private readonly closing: () => boolean,
  ) {}

  private get core() {
    return typeof this.source === "function" ? this.source() : this.source;
  }
  private read(sql: string, ...args: string[]): Run[] {
    return this.db
      .prepare<string[], string>(
        `SELECT state_json FROM workflow_bot_runs WHERE ${sql} ORDER BY created_at DESC, rowid DESC`,
      )
      .pluck()
      .all(...args)
      .map((text) => JSON.parse(text) as Run);
  }

  private current(id: string) {
    return this.read("id=?", id)[0];
  }

  private allowed(
    run: Run,
    access: "read" | "control" | "execute",
    reader: Reader | null,
    position?: number,
  ) {
    if (
      !this.core ||
      !run.review.scope.workspaceId ||
      (access !== "execute" &&
        (!reader || !readerPresent(reader, run.review.scope.workspaceId)))
    )
      return false;

    if (this.core.permits(run.review, access, reader) !== true) return false;

    if (position === undefined) return true;
    const required = new Set([position]);

    for (const index of required) {
      const step = run.review.steps[index];
      const call = run.calls[index];

      if (
        !step ||
        !call ||
        this.core.permits(run.review, access, reader, index) !== true
      )
        return false;

      if (access === "execute" || call.state.kind !== "blocked")
        for (const dependency of step.dependsOn) required.add(dependency);
    }

    return true;
  }

  private budget(run: Run) {
    const limits = this.limits();

    return {
      maxAgentCalls: Math.min(run.ceiling.maxAgentCalls, limits.maxAgentCalls),
      maxConcurrentAgents: Math.min(
        run.ceiling.maxConcurrentAgents,
        limits.maxConcurrentAgents,
      ),
    };
  }

  private insert(run: Run) {
    const { scope, lineage } = run.review;
    this.db
      .prepare("INSERT INTO workflow_bot_runs VALUES(?,?,?,?,?,?,?,?,?)")
      .run(
        run.id,
        lineage,
        scope.projectId,
        scope.originThreadId,
        run.resumedFromRunId,
        run.status,
        run.revision,
        JSON.stringify(run),
        run.createdAt,
      );
  }

  private save(run: Run) {
    const revision = run.revision++;

    if (
      !this.db
        .prepare(
          "UPDATE workflow_bot_runs SET revision=?,status=?,state_json=? WHERE id=? AND revision=?",
        )
        .run(run.revision, run.status, JSON.stringify(run), run.id, revision)
        .changes
    )
      throw stale();
  }

  private edit(id: string, change: (run: Run) => void) {
    return this.db
      .transaction(() => {
        const run = this.current(id);

        if (!run || run.status !== "running") throw stale();
        change(run);
        this.save(run);

        return run;
      })
      .immediate();
  }

  open(
    reference: string,
    reader: Reader,
    resumedFromRunId: string | null = null,
  ) {
    if (!this.core || !readerPresent(reader)) throw unavailable();
    const review = this.core.review(reference, reader);
    const { maxAgentCalls, maxConcurrentAgents } = this.limits();

    if (
      !review.lineage ||
      !review.steps.length ||
      review.steps.length > maxAgentCalls
    )
      throw unavailable();

    return this.db
      .transaction(() => {
        const next: Run = {
          id: "wfr_" + randomUUID(),
          createdAt: Date.now(),
          resumedFromRunId,
          review,
          revision: 1,
          status: "running",
          calls: initialize(review),
          ceiling: { maxAgentCalls, maxConcurrentAgents },
        };

        if (
          !this.allowed(next, "read", reader) ||
          !this.allowed(next, "control", reader) ||
          !this.allowed(next, "execute", null)
        )
          throw unavailable();

        const head = this.read(
          "lineage=? AND status <> 'superseded'",
          review.lineage,
        )[0];

        if (head) {
          if (
            digest(head.review) !== digest(review) ||
            !this.allowed(head, "control", reader)
          )
            throw stale();

          if (!resumedFromRunId || head.resumedFromRunId === resumedFromRunId)
            return head.id;

          if (head.id !== resumedFromRunId || head.status !== "running")
            throw stale();
          next.ceiling = head.ceiling;
          head.status = "superseded";
          this.save(head);
          next.calls = head.calls.map((call) => ({
            ...call,
            source:
              call.state.kind === "complete"
                ? "cached"
                : call.state.kind === "blocked"
                  ? "live"
                  : "attached",
          }));
        } else {
          if (resumedFromRunId) throw unavailable();

          if (
            this.db
              .prepare<[], number>(
                "SELECT COUNT(*) FROM workflow_bot_runs WHERE status IN ('running','stop','takeover')",
              )
              .pluck()
              .get()! >= this.limits().maxActiveRuns
          )
            throw new Error(
              "The worker limit is full. Wait for a run to finish.",
            );
        }

        this.insert(next);

        return next.id;
      })
      .immediate();
  }

  child(threadId: string) {
    return this.db
      .prepare<[string], { lineage: string; position: number }>(
        "SELECT lineage,position FROM workflow_bot_children WHERE thread_id=?",
      )
      .get(threadId);
  }

  private childRun(threadId: string) {
    const child = this.child(threadId);

    if (!child) return;
    const run = this.read("lineage=? AND status='running'", child.lineage)[0];

    if (!run || !this.allowed(run, "execute", null, child.position)) return;
    const state = run.calls[child.position]!.state;

    if (
      state.kind !== "running" ||
      state.receipt.threadId !== threadId ||
      state.wait
    )
      return;

    return { state, run };
  }

  parameters(threadId: string) {
    return this.childRun(threadId)?.state.request.step.outputSchema;
  }

  async result(threadId: string, value: JsonValue) {
    const active = this.childRun(threadId);

    const rejected = {
      ok: false,
      terminal: true,
      error: "This worker result requires review.",
    } as const;

    if (!active || !this.core) return rejected;
    const { request } = active.state;

    if (!(await this.core.recordResult(request, threadId, value)))
      return rejected;
    await this.reconcile(active.run.id);

    return this.validate(request.step.outputSchema, value).valid
      ? ({ ok: true } as const)
      : rejected;
  }

  private cancelReminder(call: Call) {
    this.db
      .prepare(
        "UPDATE workflow_bot_reminders SET state='cancelled' WHERE invocation=? AND state='pending'",
      )
      .run(call.invocation);
  }

  private updateCall(
    id: string,
    position: number,
    request: WorkerRequest,
    state: State,
    source?: Call["source"],
  ) {
    return this.edit(id, (run) => {
      const call = run.calls[position]!;

      if (
        !("request" in call.state) ||
        call.state.request.operationKey !== request.operationKey ||
        call.state.kind === "complete"
      )
        throw stale();

      if ("receipt" in state) {
        const { threadId } = state.receipt;
        this.db
          .prepare("INSERT OR IGNORE INTO workflow_bot_children VALUES (?,?,?)")
          .run(threadId, run.review.lineage, position);
        const child = this.child(threadId);

        if (
          child?.lineage !== run.review.lineage ||
          child.position !== position
        )
          throw stale();
      }

      const episode = waitFor(call)?.episode;
      call.state = state;
      call.issue = null;

      if (source) call.source = source;

      if (episode && waitFor(call)?.episode !== episode) {
        call.snoozed = null;
        this.cancelReminder(call);
      }
    });
  }

  private live(id: string, position: number, key: string) {
    const run = this.current(id);

    if (
      !run ||
      run.status !== "running" ||
      !this.allowed(run, "execute", null, position)
    )
      return false;
    const state = run.calls[position]!.state;

    return "request" in state && state.request.operationKey === key;
  }

  private async advance(run: Run, position: number, reader?: Reader) {
    const { id, review } = run;
    const core = this.core;
    let call = run.calls[position]!;

    if (!core || !this.allowed(run, "execute", null, position)) {
      this.cancelReminder(call);

      return;
    }

    const step = review.steps[position]!;

    if (
      call.state.kind === "complete" ||
      call.state.kind === "invalid" ||
      call.state.kind === "failed" ||
      step.dependsOn.some((i) => run.calls[i]!.state.kind !== "complete")
    )
      return;

    if (call.state.kind === "blocked" || call.state.kind === "ready") {
      call = this.edit(id, (latest) => {
        const current = latest.calls[position]!;

        if (current.state.kind !== "blocked" && current.state.kind !== "ready")
          throw stale();
        current.state = {
          kind: "submitted",
          request: requestFor(latest, position),
        };
      }).calls[position]!;
    }

    const prior = call.state;

    if (!("request" in prior)) return;
    const request = prior.request;
    const live = () => this.live(id, position, request.operationKey);
    const found = await core.lookupReceipt(request);

    if (!live()) return;

    if (found.phase === "unknown") throw unavailable();
    let receipt: WorkerReceipt;

    if (found.phase === "absent") {
      if (
        prior.kind !== "submitted" ||
        step.source.kind === "provider" ||
        this.closing() ||
        callCount(run) > this.budget(run).maxAgentCalls
      )
        throw unavailable();
      receipt = reader
        ? await core.submit(request, reader)
        : await core.submit(request);
    } else if (found.phase === "running" || found.phase === "returned")
      receipt = found;
    else throw unavailable();

    if (!live()) return;
    const { operationKey, requestId, threadId, evidence } = receipt;

    if (
      !requestId ||
      !threadId ||
      request.operationKey !== operationKey ||
      (request.repair && request.repair.threadId !== threadId) ||
      (step.source.kind === "provider" && step.source.threadId !== threadId) ||
      ("receipt" in prior &&
        (prior.receipt.requestId !== requestId ||
          prior.receipt.threadId !== threadId))
    )
      throw unavailable();

    const base = { request, receipt: { requestId, threadId, evidence } };

    const source =
      prior.kind === "submitted" && found.phase !== "absent"
        ? "attached"
        : undefined;

    if (receipt.phase === "running") {
      if (prior.kind === "returned") throw stale();

      if (
        prior.kind !== "running" ||
        call.issue ||
        digest(prior.wait) !== digest(receipt.wait) ||
        digest(evidence) !== digest(prior.receipt.evidence)
      )
        this.updateCall(
          id,
          position,
          request,
          { ...base, kind: "running", wait: receipt.wait },
          source,
        );

      if (
        receipt.wait?.kind === "note" &&
        call.snoozed !== receipt.wait.episode
      ) {
        const { episode } = receipt.wait;
        const params = [call.invocation, episode];

        if (
          this.db
            .prepare(
              "SELECT 1 FROM workflow_bot_reminders WHERE invocation=? AND episode=? AND state='pending' AND due_at<=?",
            )
            .get(...params, Date.now()) &&
          live() &&
          (await core.remind(review, threadId, episode, digest(params)))
        ) {
          this.db
            .prepare(
              "UPDATE workflow_bot_reminders SET state='sent' WHERE invocation=? AND episode=? AND state='pending'",
            )
            .run(...params);
        }
      }

      return;
    }

    const { result, effects } = receipt;

    const valid =
      result !== undefined && this.validate(step.outputSchema, result).valid;

    const previous = prior.kind === "returned" ? prior.result : undefined;
    const known = prior.kind === "returned" ? prior.operations : [];

    const correlated =
      effects.state !== "unknown" &&
      effects.requestId === requestId &&
      known.every((id) => effects.operationIds.includes(id)) &&
      effects.operationIds.every((id) => id.length > 0);

    const operations = correlated ? effects.operationIds : known;

    if (
      previous !== undefined &&
      result !== undefined &&
      digest(previous) !== digest(result)
    )
      throw stale();

    if (!correlated || effects.state === "pending") {
      const reason =
        correlated && effects.state === "pending"
          ? "Waiting for background work to finish."
          : unresolved;

      if (
        prior.kind !== "returned" ||
        call.issue ||
        prior.reason !== reason ||
        digest(known) !== digest(operations) ||
        (previous === undefined && valid)
      )
        this.updateCall(
          id,
          position,
          request,
          {
            ...base,
            kind: "returned",
            result: valid ? result : previous,
            operations,
            reason,
          },
          source,
        );

      return;
    }

    if (effects.state === "failed") {
      this.updateCall(
        id,
        position,
        request,
        {
          ...base,
          kind: "failed",
          reason: "A background operation failed. Review its evidence.",
        },
        source,
      );

      return;
    }

    if (effects.state !== "settled") throw unavailable();

    const value = valid ? result : previous;

    if (value === undefined) {
      this.updateCall(
        id,
        position,
        request,
        {
          ...base,
          kind: "invalid",
          reason:
            "The result did not match the reviewed output. Only this step needs repair.",
        },
        source,
      );

      return;
    }

    if (!(await core.acceptResult(request, requestId, value)) || !live())
      throw unavailable();
    this.updateCall(
      id,
      position,
      request,
      { ...base, kind: "complete", result: value },
      source,
    );
  }

  private readonly pending = new Map<string, Promise<void>>();

  reconcile(id: string, reader?: Reader): Promise<void> {
    const pending = this.pending.get(id);

    if (pending)
      return reader ? pending.then(() => this.reconcile(id, reader)) : pending;
    const work = this.tick(id, reader).finally(() => this.pending.delete(id));
    this.pending.set(id, work);

    return work;
  }

  private async tick(id: string, reader?: Reader) {
    const run = this.current(id);

    if (
      !run ||
      !this.core ||
      run.status === "superseded" ||
      run.status === "succeeded" ||
      run.status === "cancelled"
    )
      return;

    if (!this.allowed(run, "execute", null)) {
      for (const call of run.calls) this.cancelReminder(call);

      return;
    }

    if (run.status === "stop" || run.status === "takeover") {
      const outcome = this.core.transferStatus(
        run.review,
        digest([run.id, run.status]),
      );

      if (outcome === "confirmed") {
        run.status = "cancelled";
        this.save(run);
      }

      return;
    }

    const { maxConcurrentAgents, maxAgentCalls } = this.budget(run);

    let capacity =
      maxConcurrentAgents -
      run.calls.filter(
        ({ state }) =>
          state.kind === "submitted" ||
          state.kind === "running" ||
          state.kind === "returned",
      ).length;

    const withinBudget = callCount(run) <= maxAgentCalls;

    await Promise.all(
      run.calls.map(async (call, position) => {
        if (call.state.kind === "blocked" || call.state.kind === "ready") {
          if (
            !withinBudget ||
            !this.allowed(run, "execute", null, position) ||
            capacity <= 0 ||
            run.review.steps[position]!.dependsOn.some(
              (i) => run.calls[i]!.state.kind !== "complete",
            )
          )
            return;
          capacity--;
        }

        try {
          await this.advance(run, position, reader);
        } catch {
          const current = this.current(id);

          if (
            current?.status === "running" &&
            current.calls[position]?.attempt === call.attempt &&
            !current.calls[position]?.issue
          )
            this.edit(id, (r) => {
              r.calls[position]!.issue = unresolved;
            });
        }
      }),
    );
    const current = this.current(id);

    const ready = (candidate: Run) =>
      candidate.status === "running" &&
      candidate.calls.every(
        (c, i) =>
          c.state.kind === "complete" &&
          this.allowed(candidate, "execute", null, i),
      ) &&
      this.allowed(candidate, "execute", null);

    if (!current || !ready(current)) return;

    const results = current.calls.map((c) => {
      if (c.state.kind !== "complete") throw stale();

      return c.state.result;
    });

    if (
      await this.core.complete(
        current.review,
        digest([
          "completion",
          current.review,
          current.calls.map((call) => [call.invocation, call.attempt]),
        ]),
        results,
      )
    ) {
      const latest = this.current(id);

      if (!latest || latest.revision !== current.revision || !ready(latest))
        return;
      this.edit(id, (r) => {
        r.status = "succeeded";
      });
    }
  }

  async reconcileChild(lineage: string) {
    const run = this.read("lineage=? AND status='running'", lineage)[0];

    if (run) await this.reconcile(run.id);
  }

  async recover() {
    if (!this.core) return;

    const runs = this.read("status IN ('running','stop','takeover')");

    const results = await Promise.allSettled(
      runs.map((run) => this.reconcile(run.id)),
    );

    if (results.some((result) => result.status === "rejected"))
      throw unavailable();
  }

  views(
    reader: Reader,
    filter: {
      projectId?: string;
      threadId?: string;
      machineId?: string;
      runId?: string | null;
      active?: boolean;
    },
  ) {
    if (!this.core || !readerPresent(reader)) return [];

    const runs = filter.runId
      ? this.read("id=?", filter.runId)
      : filter.threadId
        ? this.read("origin_thread_id=?", filter.threadId)
        : filter.projectId
          ? this.read("project_id=?", filter.projectId)
          : this.read("status='running'");

    const observed =
      this.core.observed?.(reader, filter.projectId, filter.active) ?? [];

    const attached: WorkerView[] = observed.flatMap((entry): WorkerView[] => {
      const active =
        entry.status === "running" || entry.status === "held" || !!entry.wait;

      if (
        (filter.runId && entry.id !== filter.runId) ||
        (filter.threadId &&
          entry.originThreadId !== filter.threadId &&
          entry.threadId !== filter.threadId) ||
        (filter.machineId && entry.machineId !== filter.machineId) ||
        (filter.projectId && entry.projectId !== filter.projectId) ||
        ((filter.active ||
          (!filter.threadId && !filter.runId && !filter.projectId)) &&
          !active)
      )
        return [];

      return [
        {
          id: entry.id,
          title: entry.title,
          createdAt: entry.createdAt,
          revision: entry.revision,
          machineId: entry.machineId,
          projectId: entry.projectId,
          originThreadId: entry.originThreadId,
          host: entry.host,
          destination: entry.taskKey ? "Private · " + entry.taskKey : "Private",
          ...(entry.taskKey && { taskKey: entry.taskKey }),
          status: active
            ? "running"
            : entry.status === "complete"
              ? "succeeded"
              : "cancelled",
          resumedFromRunId: null,
          canControl: false,
          calls: [
            {
              position: 0,
              title: entry.title,
              owner: entry.owner,
              provider: entry.provider,
              model: entry.model,
              attempt: entry.attempt,
              operation: entry.operation,
              effect: entry.effect,
              dependencies: [],
              threadId: entry.threadId,
              source: entry.status === "held" ? "held" : "attached",
              status: entry.wait ? "waiting" : entry.status,
              reason:
                entry.wait?.reason ??
                (entry.status === "held"
                  ? "Waiting for the original receipt."
                  : null),
              result: entry.result,
              evidence: entry.evidence,
              wait: entry.wait?.kind ?? null,
              snoozed: false,
              reminder: null,
              canRepair: false,
              canRemind: false,
            },
          ],
        },
      ];
    });

    const owned = runs.flatMap((run): WorkerView[] => {
      const { scope, machineId, title, steps } = run.review;

      if (
        (filter.projectId && scope.projectId !== filter.projectId) ||
        (filter.threadId && scope.originThreadId !== filter.threadId) ||
        (filter.machineId && filter.machineId !== machineId) ||
        (filter.active && run.status !== "running") ||
        !this.allowed(run, "read", reader)
      )
        return [];

      const visible = steps.map((_, position) =>
        this.allowed(run, "read", reader, position),
      );

      const canControl =
        run.status === "running" && this.allowed(run, "control", reader);

      const repairAvailable = callCount(run) < this.budget(run).maxAgentCalls;

      const calls = run.calls.flatMap((call, position): WorkerView["calls"] => {
        if (!visible[position]) return [];
        const { state } = call;
        const step = steps[position]!;
        const wait = waitFor(call);

        const reminder =
          wait &&
          this.db
            .prepare<[string, string], { due: number; state: string }>(
              "SELECT due_at AS due,state FROM workflow_bot_reminders WHERE invocation=? AND episode=?",
            )
            .get(call.invocation, wait.episode);

        const reason =
          call.issue ??
          (state.kind === "blocked"
            ? step.dependsOn.some(
                (i) => run.calls[i]!.state.kind !== "complete",
              )
              ? "Waiting for a verified dependency."
              : "Waiting for admission."
            : state.kind === "submitted"
              ? "Checking the submission receipt."
              : state.kind === "ready"
                ? "Repair approved. Checking access."
                : "reason" in state
                  ? state.reason
                  : (wait?.reason ?? null));

        const control =
          canControl && this.allowed(run, "control", reader, position);

        const held = !!reason && !wait;

        return [
          {
            position,
            title: step.title,
            owner: step.owner,
            provider: step.provider,
            model: step.model,
            operation: step.operation,
            effect: step.effect,
            attempt: call.attempt,
            dependencies: step.dependsOn
              .filter((i) => visible[i])
              .map((i) => steps[i]!.title),
            threadId:
              "receipt" in state
                ? state.receipt.threadId
                : state.kind === "ready"
                  ? (state.repair?.threadId ?? null)
                  : null,
            source:
              run.status === "superseded"
                ? "superseded"
                : held
                  ? "held"
                  : call.source,
            status: wait
              ? "waiting"
              : state.kind === "complete" ||
                  state.kind === "invalid" ||
                  state.kind === "failed"
                ? state.kind
                : held
                  ? "held"
                  : "running",
            reason,
            result:
              state.kind === "complete" ? JSON.stringify(state.result) : null,
            evidence: [
              ...call.previous.flatMap((r) => r.evidence),
              ...("receipt" in state ? state.receipt.evidence : []),
            ],
            wait: wait?.kind ?? null,
            snoozed: !!wait && call.snoozed === wait.episode,
            reminder: reminder?.state === "pending" ? reminder.due : null,
            canRepair:
              control &&
              state.kind === "invalid" &&
              repairAvailable &&
              step.source.kind === "bot" &&
              !call.issue &&
              this.allowed(run, "execute", null, position),
            canRemind: control && wait?.kind === "note" && !reminder,
          },
        ];
      });

      return [
        {
          id: run.id,
          title,
          machineId,
          createdAt: run.createdAt,
          projectId: scope.projectId,
          host: scope.hostId,
          destination: scope.audience,
          originThreadId: scope.originThreadId,
          revision: run.revision,
          status: run.status,
          resumedFromRunId: run.resumedFromRunId,
          canControl,
          calls,
        },
      ];
    });

    return [...owned, ...attached].sort(
      (a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id),
    );
  }

  async control(reader: Reader, input: WorkerAction) {
    const core = this.core;

    if (!core) throw unavailable();
    const { id, action, position } = input;

    const run = this.edit(id, (current) => {
      if (
        !this.allowed(current, "read", reader) ||
        !this.allowed(current, "control", reader)
      )
        throw unavailable();

      if (current.revision !== input.revision) throw stale();

      if (action === "stop" || action === "takeover") {
        current.status = action;

        for (const call of current.calls) this.cancelReminder(call);

        return;
      }

      if (
        position === undefined ||
        !this.allowed(current, "read", reader, position) ||
        !this.allowed(current, "control", reader, position)
      )
        throw unavailable();
      const call = current.calls[position];

      if (!call) throw stale();
      const { state } = call;

      if (action === "repair") {
        if (
          state.kind !== "invalid" ||
          callCount(current) >= this.budget(current).maxAgentCalls ||
          state.request.step.source.kind !== "bot" ||
          call.issue ||
          !this.allowed(current, "execute", null, position)
        )
          throw stale();

        const decisionId = core.approveRepair(
          reader,
          state.request,
          state.receipt.requestId,
        );

        if (!decisionId) throw unavailable();
        call.previous.push(state.receipt);
        call.attempt++;
        call.state = {
          kind: "ready",
          repair: { decisionId, threadId: state.receipt.threadId },
        };

        return;
      }

      const wait = waitFor(call);

      if (!wait) throw stale();

      if (action === "remind") {
        if (
          wait.kind !== "note" ||
          !this.db
            .prepare(
              "INSERT OR IGNORE INTO workflow_bot_reminders VALUES (?,?,?,'pending')",
            )
            .run(call.invocation, wait.episode, Date.now() + 3 * 86400000)
            .changes
        )
          throw stale();
      } else {
        call.snoozed = action === "snooze" ? wait.episode : null;
      }
    });

    if (action === "stop" || action === "takeover") {
      if (
        !(await core.transfer(
          reader,
          run.review,
          action,
          digest([run.id, action]),
        ))
      )
        return false;
      run.status = "cancelled";
      this.save(run);
    } else if (action === "repair") await this.reconcile(run.id, reader);

    return true;
  }
}
