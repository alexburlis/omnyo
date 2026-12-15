import type {
  ExperimentalPluginRpcHandlerContext as Caller,
  ExperimentalPluginRpcHandlersWithContext as Handlers,
} from "@omnyo/plugin-sdk";
import { isDeepStrictEqual } from "node:util";
import {
  createAutomation,
  getAutomation,
  getAutomationForProject,
  listAutomationsForProject,
  getRunningAutomationRun,
  getAutomationRun,
  parseAutomationExecution,
  parseAutomationTrigger,
  reviewedAction,
  type Db,
  type AutomationRow,
  type AutomationEnvValues,
} from "./data.js";
import { createAutomationId } from "./ids.js";
import {
  describeBotTime,
  nextBotTimes,
  resolveBotWallTime,
  validateOnceDefinition,
} from "./schedule-helpers.js";
import {
  scheduleAccess,
  scheduleReview,
  type ScheduleDraft,
  type ScheduleReview,
  type ScheduleRecovery,
  type ScheduleControl,
  type GraphMarker,
  type scheduleContract,
  type botWorkflowContract,
} from "./bot-schedule-contract.js";
import {
  advanceSlot,
  claimAgain,
  claimBotSlot,
  readRule,
  readSlot,
  scheduleView,
  settleSlot,
  type Slot,
} from "./bot-schedule-store.js";
import {
  scheduleDigest,
  UnstartedSchedule,
  type ScheduleOwners,
  type ScheduleReceipt,
} from "./bot-schedule-delivery.js";
import type { ReviewedScriptHost } from "./script-host.js";
import type { createWorkflowDispatch } from "./workflow-dispatch.js";

class WebhookHold extends Error {}

type Options = {
  db: Db;
  env: AutomationEnvValues;
  owners: ScheduleOwners | null;
  teamSlots?: import("@omnyo/plugin-sdk").TeamSlotOwner | undefined;
  host: ReviewedScriptHost;
  webhookInput?: (slot: Slot) => {
    evidence: string;
    available(): Promise<boolean>;
  };
  workflows?: ReturnType<typeof createWorkflowDispatch>;
  interval: number;
  clock?: () => number;
  changed: (projectId: string) => void;
};

type Owner = Pick<ScheduleReview["access"], "ownerId" | "workspaceId">;

function requireOwner(ctx: Caller, now: number, expected?: Owner) {
  const session:
    | (NonNullable<Caller["experimental_humanActionContext"]> & {
        ownerKey?: string;
      })
    | null
    | undefined = ctx.experimental_humanActionContext;

  if (
    ctx.experimental_caller.kind !== "client" ||
    ctx.callerSurface !== "app" ||
    ctx.experimental_callerUser?.role !== "owner" ||
    !session?.ownerAdminInteractive ||
    !session.ownerInteractive ||
    !session.ownerKey ||
    (expected &&
      (expected.ownerId !== ctx.experimental_callerUser.userId ||
        expected.workspaceId !== session.ownerKey)) ||
    session.expiresAt <= now ||
    ctx.experimental_signal.aborted
  )
    throw new Error("Review this schedule in an active owner admin session.");

  return {
    ownerId: ctx.experimental_callerUser.userId,
    workspaceId: session.ownerKey,
  };
}

function firstAfter(review: ScheduleReview, now: number) {
  const t = review.trigger;

  if (t.triggerType === "schedule") return nextBotTimes(t, now, 1)[0];
  validateOnceDefinition({ runAt: t.runAt, now });

  return t.runAt;
}

function marker(slot: Slot): GraphMarker {
  return {
    automationId: slot.automationId,
    runId: slot.id,
    revision: slot.review.revision,
    grantRevision: slot.review.access.grantRevision,
  };
}

export function createBotSchedules(options: Options) {
  const { db, env, host, workflows, interval, changed } = options;
  const clock = options.clock ?? (() => Date.now());
  const inFlight = new Set<string>();

  function owners() {
    if (!options.owners)
      throw new Error(
        "Protected schedule access is unavailable. Keep this job standalone.",
      );

    return options.owners;
  }

  function jobFor(projectId: string, automationId: string) {
    const job = getAutomationForProject(db, { projectId, automationId });

    if (!job) throw new Error("Schedule unavailable.");

    return job;
  }

  function graphSetup(job: AutomationRow) {
    if (job.runMode !== "workflow") return null;

    if (!workflows)
      throw new Error("Protected workflow access is unavailable.");

    return workflows.reviewedSetup(job);
  }

  function jobDigest(job: AutomationRow, precheckId?: string) {
    return scheduleDigest({
      id: job.id,
      name: job.name,
      projectId: job.projectId,
      execution: job.execution,
      target: job.targetThreadId,
      graph: graphSetup(job),
      precheck: precheckId ? jobFor(job.projectId, precheckId).execution : null,
    });
  }

  function resolveAccess(
    owner: string,
    draft: ScheduleDraft,
    pinned?: ScheduleReview["access"],
  ) {
    const access = scheduleAccess.safeParse(
      owners().resolve(owner, draft, pinned),
    );

    if (!access.success)
      throw new Error(
        "Review assignment access, selected inputs and included usage before continuing.",
      );

    return access.data;
  }

  function live(review: ScheduleReview, id?: string) {
    const { access: a, draft } = review;
    const access = resolveAccess(a.ownerId, draft, a);

    if (!isDeepStrictEqual(access, a))
      throw new Error(
        "Access or execution settings changed. Review the action.",
      );

    if (id) {
      const job = jobFor(a.target.projectId, id);

      if (
        reviewedAction(db, id) !== review.revision ||
        !isDeepStrictEqual(
          parseAutomationTrigger(job.triggerConfig),
          review.trigger,
        ) ||
        (draft.source.kind === "job" &&
          (jobDigest(job, draft.source.precheckId) !== review.jobDigest ||
            (job.triggerType === "schedule" && !job.enabled)))
      )
        throw new Error("The schedule changed.");
    }
  }

  function manageable(owner: Owner, id: string, projectId: string) {
    const rule = readRule(db, id);

    if (
      !rule ||
      rule.review.access.ownerId !== owner.ownerId ||
      rule.review.access.workspaceId !== owner.workspaceId ||
      rule.review.access.target.projectId !== projectId ||
      !owners().canManage(owner.ownerId, rule.review)
    )
      throw new Error("Schedule unavailable.");

    return rule;
  }

  function readable(owner: Owner, id: string, projectId: string) {
    const rule = manageable(owner, id, projectId);

    if (!owners().canRead(owner.ownerId, rule.review))
      throw new Error("Schedule unavailable.");

    return rule;
  }

  type Rule = ReturnType<typeof manageable>;

  function recoveryFor(id: string, rule: Rule): ScheduleRecovery | null {
    const { phase, review } = rule;

    if (phase === "finished" || phase === "cancelled") return null;
    const recovery = { automationId: id, revision: review.revision };

    if (phase === "handover") return { ...recovery, action: "cancel" };
    const run = getRunningAutomationRun(db, id);

    if (run) {
      const slot = readSlot(db, run.id);

      if (slot.review.revision !== review.revision)
        throw new Error("Schedule changed.");

      if (!["ready", "approval", "checked"].includes(slot.phase))
        return { ...recovery, action: "reconcile" };
    }

    return {
      ...recovery,
      action:
        review.draft.source.kind === "ask"
          ? "cancel"
          : phase === "paused" && !run
            ? "review"
            : "pause",
    };
  }

  async function preview(draft: ScheduleDraft, ctx: Caller) {
    const owner = requireOwner(ctx, clock());
    const { target, source, timezone } = draft;
    const previewAccess = owners().preview;

    const access = previewAccess
      ? scheduleAccess.parse(
          await previewAccess(owner.ownerId, owner.workspaceId, draft),
        )
      : resolveAccess(owner.ownerId, draft);

    if (
      !isDeepStrictEqual(access.target, target) ||
      access.ownerId !== owner.ownerId ||
      access.workspaceId !== owner.workspaceId
    )
      throw new Error("Check the selected assignment.");

    const job =
      source.kind === "job"
        ? jobFor(target.projectId, source.automationId)
        : null;

    const oldId = source.kind === "job" ? source.automationId : source.replace;

    const prior =
      oldId && reviewedAction(db, oldId)
        ? manageable(owner, oldId, target.projectId)
        : null;

    const restricted = prior && !owners().canRead(owner.ownerId, prior.review);

    if (
      restricted &&
      (!job ||
        source.kind !== "job" ||
        recoveryFor(job.id, prior)?.action !== "review" ||
        prior.review.access.target.assignmentId !== target.assignmentId ||
        prior.review.access.target.generation !== target.generation)
    )
      throw new Error("Pause the schedule and review fresh access first.");

    if (
      source.kind === "ask" &&
      source.replace &&
      (!prior ||
        prior.review.draft.source.kind !== "ask" ||
        prior.phase !== "active" ||
        getRunningAutomationRun(db, source.replace))
    )
      throw new Error("Only an unstarted question can be replaced.");

    if (
      job?.targetThreadId ||
      prior?.phase === "handover" ||
      (job && prior?.review.draft.source.kind === "ask")
    )
      throw new Error("Choose a standalone job without a conversation target.");
    const execution = job ? parseAutomationExecution(job, env) : null;
    const mode = execution?.mode ?? "agent";
    const model = access.model;

    if ((mode === "script") !== (model === null))
      throw new Error("Review included usage and the selected model.");

    if (
      execution?.mode === "agent" &&
      (execution.model !== model?.model ||
        execution.providerId !== model.providerId ||
        execution.targetThreadId ||
        (execution.environment.type === "host" &&
          execution.environment.hostId !== access.hostId))
    )
      throw new Error("Review the agent host and model.");
    const graph = job ? graphSetup(job) : null;

    if (
      graph &&
      (graph.binding.hostId !== access.hostId ||
        graph.binding.model !== model?.model ||
        graph.binding.providerId !== model.providerId)
    )
      throw new Error("Review the imported workflow binding.");

    if (job && graph) {
      if (!workflows)
        throw new Error("Protected workflow access is unavailable.");
      await workflows.requireReviewedCapability(job);
      requireOwner(ctx, clock(), owner);
    }

    const checkId =
      source.kind === "job"
        ? mode === "script"
          ? source.automationId
          : source.precheckId
        : null;

    let check = null;

    if (checkId) {
      const script = jobFor(target.projectId, checkId);
      const config = parseAutomationExecution(script, env);

      if (
        config.mode !== "script" ||
        !config.scriptFile ||
        !draft.inputId ||
        !access.inputGrant ||
        Object.keys(config.env ?? {}).length ||
        (config.interpreter && !["sh", "bash"].includes(config.interpreter))
      )
        throw new Error(
          "Select a fixed-string shell check and a read-only input.",
        );
      check = await host.pin({
        hostId: access.hostId,
        automationId: checkId,
        inputId: draft.inputId,
        scriptFile: config.scriptFile,
        timeoutMs: config.timeoutMs,
      });
    }

    const original = job ? parseAutomationTrigger(job.triggerConfig) : null;

    const trigger =
      source.kind === "ask"
        ? {
            triggerType: "once" as const,
            runAt: resolveBotWallTime(source.local, timezone),
          }
        : original?.triggerType === "schedule"
          ? { ...original, cron: source.cron ?? original.cron, timezone }
          : original;

    if (!trigger) throw new Error("Select a schedule.");
    const now = clock();

    if (trigger.triggerType === "once")
      validateOnceDefinition({ runAt: trigger.runAt, now });

    const dates = (
      trigger.triggerType === "schedule"
        ? nextBotTimes(trigger, now)
        : [trigger.runAt]
    ).map((t) => describeBotTime(t, timezone));

    const summary =
      source.kind === "ask"
        ? source.question
        : execution?.mode === "agent"
          ? execution.prompt
          : graph
            ? [
                "Workflow " +
                  graph.graphId +
                  " · version " +
                  graph.graphVersion,
                "Setup " + graph.bindingRevision,
                ...Object.entries(graph.binding.inputs).map(
                  ([field, value]) => field + " · " + JSON.stringify(value),
                ),
              ].join("\n")
            : (check?.args.join(" ") ?? "");

    const payload = {
      access,
      draft,
      name: job?.name ?? "Private question",
      mode,
      summary,
      trigger,
      check,
      dates,
      current: restricted
        ? "Paused. Previous access and results are unavailable."
        : job
          ? [
              prior?.review.access.name ?? "Standalone",
              job.enabled ? "enabled" : "paused",
              original?.triggerType === "schedule"
                ? original.cron + " · " + original.timezone
                : original
                  ? new Date(original.runAt).toISOString()
                  : null,
              job.nextRunAt ? new Date(job.nextRunAt).toISOString() : null,
              prior?.review.access.model?.accountId,
              prior?.review.access.model?.cap,
              prior?.review.access.destination,
            ]
              .filter((v) => v != null)
              .join(" · ")
          : "Private question",
      currentRevision: prior?.review.revision ?? null,
      activeRun: job ? (getRunningAutomationRun(db, job.id)?.id ?? null) : null,
      jobDigest:
        job && source.kind === "job"
          ? jobDigest(job, source.precheckId)
          : scheduleDigest(source),
    };

    const normalized = scheduleReview.omit({ revision: true }).parse(payload);
    const review = { ...normalized, revision: scheduleDigest(normalized) };
    requireOwner(ctx, clock(), owner);
    live(review);

    return review;
  }

  function activate(id: string, review: ScheduleReview, now: number) {
    const next = firstAfter(review, now);
    db.prepare(
      `UPDATE automations SET bot_action=?,enabled=1,next_run_at=?,trigger_config=?,updated_at=? WHERE id=?`,
    ).run(review.revision, next, JSON.stringify(review.trigger), now, id);
    db.prepare(
      "UPDATE bot_schedules SET phase='active' WHERE automation_id=?",
    ).run(id);
  }

  function install(review: ScheduleReview) {
    const { draft, revision, access } = review;
    const { source } = draft;
    const now = clock();
    live(review);

    const id =
      source.kind === "job" ? source.automationId : createAutomationId();

    if (source.kind === "ask") {
      if (!access.model) throw new Error("Review the model first.");

      if (source.replace) {
        const old = readable(access, source.replace, draft.target.projectId);

        if (
          old.phase !== "active" ||
          old.review.revision !== review.currentRevision ||
          getRunningAutomationRun(db, source.replace) ||
          getAutomation(db, source.replace)?.runCount
        )
          throw new Error("Question already started.");
        stop(source.replace, "cancelled");
      }

      createAutomation(db, {
        id,
        name: review.name,
        projectId: draft.target.projectId,
        trigger: review.trigger,
        enabled: false,
        runMode: "agent",
        origin: "human",
        createdByThreadId: null,
        nextRunAt: null,
        execution: {
          mode: "agent",
          prompt: "Private scheduled question",
          providerId: access.model.providerId,
          model: access.model.model,
          permissionMode: "accept-edits",
          reasoningLevel: access.model.reasoningLevel,
          environment: {
            type: "host",
            hostId: access.hostId,
            workspace: { type: "personal" },
          },
        },
      });
    } else {
      const job = jobFor(draft.target.projectId, id);

      if (
        reviewedAction(db, id) !== review.currentRevision ||
        jobDigest(job, source.precheckId) !== review.jobDigest ||
        (getRunningAutomationRun(db, id)?.id ?? null) !== review.activeRun ||
        (review.activeRun && review.currentRevision)
      )
        throw new Error(
          "Schedule changed or is still running. Review it again.",
        );
    }

    db.prepare(`INSERT INTO bot_schedules(automation_id,revision,review,phase) VALUES(?,?,?,'handover')
    ON CONFLICT(automation_id) DO UPDATE SET revision=excluded.revision,review=excluded.review,phase=excluded.phase`).run(
      id,
      revision,
      JSON.stringify(review),
    );
    db.prepare("UPDATE automations SET bot_action=? WHERE id=?").run(
      revision,
      id,
    );

    if (!review.activeRun) activate(id, review, now);

    return scheduleView(db, id);
  }

  function stop(id: string, phase: "paused" | "cancelled") {
    db.prepare("UPDATE bot_schedules SET phase=? WHERE automation_id=?").run(
      phase,
      id,
    );
    db.prepare(
      "UPDATE automations SET enabled=0,next_run_at=NULL,updated_at=? WHERE id=?",
    ).run(clock(), id);
  }

  function signedInput(slot: Slot) {
    if (!slot.occurrence?.startsWith("again:webhook:")) return;

    if (!options.webhookInput) throw new WebhookHold();

    try {
      return options.webhookInput(slot);
    } catch {
      throw new WebhookHold();
    }
  }

  function verify(slot: Slot) {
    const current = readRule(db, slot.automationId);

    if (
      current?.phase !== "active" ||
      current.review.revision !== slot.review.revision ||
      getRunningAutomationRun(db, slot.automationId)?.id !== slot.id
    )
      throw new Error("Paused or superseded.");
    live(slot.review, slot.automationId);
    signedInput(slot);
  }

  function effect(slot: Slot) {
    return {
      slot,
      verify: () => verify(slot),
      webhookInput: signedInput(slot)?.evidence,
    };
  }

  function recordReceipt(slot: Slot, receipt: ScheduleReceipt) {
    if (
      !receipt.requestId ||
      !receipt.digest ||
      !db
        .prepare(
          `UPDATE bot_schedule_runs SET receipt=?,receipt_digest=? WHERE run_id=? AND (receipt IS NULL OR (receipt=? AND receipt_digest=?))`,
        )
        .run(
          receipt.requestId,
          receipt.digest,
          slot.id,
          receipt.requestId,
          receipt.digest,
        ).changes
    )
      throw new Error("The original receipt changed.");
  }

  async function verifyIncluded(slot: Slot) {
    const { access, draft } = slot.review;
    const preview = owners().preview;
    const hook = signedInput(slot);

    if (hook && !(await hook.available())) throw new WebhookHold();

    if (access.model && preview) {
      const current = await preview(
        access.ownerId,
        access.workspaceId,
        draft,
        access,
      );

      if (!isDeepStrictEqual(scheduleAccess.parse(current), access))
        throw new Error("Review included usage.");
    }

    verify(slot);
  }

  async function finish(slot: Slot) {
    await verifyIncluded(slot);

    if (slot.review.draft.delivery === "home") {
      const pending = slot.phase === "delivering";

      if (!pending)
        slot = advanceSlot(
          db,
          slot,
          "delivering",
          "Confirm the original delivery receipt.",
        );

      const delivery = pending
        ? await owners().lookupDelivery(effect(slot))
        : await owners().deliver(effect(slot));

      if (!delivery?.receiptId) throw new Error("Unknown delivery.");
      db.prepare(
        "UPDATE bot_schedule_runs SET delivery_id=? WHERE run_id=?",
      ).run(delivery.receiptId, slot.id);
    }

    const silent = slot.review.draft.delivery === "silent";
    settleSlot(
      db,
      slot,
      silent ? "silent" : "succeeded",
      silent ? "Silent success." : "Completed.",
      clock(),
    );
  }

  async function dispatch(id: string, resume = false) {
    if (inFlight.has(id)) return;
    let slot = readSlot(db, id);
    const { review, automationId } = slot;
    const now = clock();

    if (slot.phase === "approval") return;
    inFlight.add(id);

    try {
      verify(slot);

      if (slot.phase === "delivering") return await finish(slot);

      if (slot.phase === "checking") {
        settleSlot(
          db,
          slot,
          "failed",
          "The read-only check was interrupted. Review before running again.",
          now,
        );

        return;
      }

      if (slot.phase === "ready" || slot.phase === "checked") {
        if (now - slot.intended > review.draft.maxAgeMs) {
          settleSlot(db, slot, "skipped", "This occurrence expired.", now);

          return;
        }

        if (slot.phase === "ready" && review.check && !slot.bypass) {
          slot = advanceSlot(db, slot, "checking");

          const input = await owners().readInput(
            effect(slot),
            review.check.inputId,
          );

          const result = await host.execute(review.check, input, () => {
            verify(slot);

            if (review.mode === "script")
              db.prepare(
                "UPDATE bot_schedule_runs SET started=? WHERE run_id=?",
              ).run(clock(), id);
          });

          if (result !== "met") {
            settleSlot(
              db,
              slot,
              result,
              result === "unmet"
                ? "No change. No agent started."
                : "Check failed. No agent started.",
              clock(),
            );

            return;
          }

          slot = advanceSlot(db, slot, "checked");
        }

        verify(slot);

        if (clock() - slot.intended > review.draft.maxAgeMs) {
          settleSlot(
            db,
            slot,
            "skipped",
            "This occurrence expired during its check.",
            clock(),
          );

          return;
        }

        if (review.mode === "script") {
          return await finish(slot);
        }

        await verifyIncluded(slot);
        slot = advanceSlot(
          db,
          slot,
          "dispatching",
          "Waiting for the original receipt.",
        );
        db.prepare("UPDATE bot_schedule_runs SET started=? WHERE run_id=?").run(
          clock(),
          id,
        );

        if (review.mode === "agent") {
          const receipt = await owners().submit(effect(slot));
          recordReceipt(slot, receipt);
          slot = advanceSlot(db, slot, "running");
          await settleReceipt(slot, receipt);

          return;
        }
      }

      if (slot.phase !== "running" && slot.phase !== "dispatching") return;

      if (review.mode === "workflow") {
        const run = getAutomationRun(db, id);

        if (!workflows || !run) throw new Error("Missing graph runner.");

        if (slot.phase === "running" || resume) await verifyIncluded(slot);

        const result = await workflows.reviewedRun(
          jobFor(review.access.target.projectId, automationId),
          run,
          marker(slot),
          effect(slot).verify,
          resume,
          (graphRunId, requestId) =>
            owners().workflowReceipt(effect(slot), graphRunId, requestId),
        );

        recordReceipt(slot, {
          requestId: result.runId,
          digest: result.executionDigest,
          state: { phase: "running" },
        });

        if (result.status === "complete") await finish(slot);
        else if (result.status === "failed")
          settleSlot(db, slot, "failed", "Workflow failed.", clock());
        else
          advanceSlot(
            db,
            slot,
            "running",
            result.status === "partial"
              ? "Reconcile the unfinished workflow before resuming."
              : null,
          );

        return;
      }

      const receipt = await owners().lookup(effect(slot));

      if (!receipt) throw new Error("Unconfirmed submission.");
      recordReceipt(slot, receipt);
      await settleReceipt(slot, receipt);
    } catch (error) {
      const current = readSlot(db, id);

      if (
        error instanceof WebhookHold &&
        current.started === null &&
        (current.phase === "ready" || current.phase === "checked")
      ) {
        settleSlot(
          db,
          current,
          "failed",
          "Signed input access changed. No agent started.",
          clock(),
        );
      } else if (
        error instanceof UnstartedSchedule &&
        review.mode === "agent"
      ) {
        db.prepare(
          "UPDATE bot_schedule_runs SET started=NULL WHERE run_id=?",
        ).run(id);
        settleSlot(
          db,
          current,
          "failed",
          "The protected worker did not start.",
          clock(),
        );
      } else if (current.phase === "checking")
        settleSlot(
          db,
          current,
          "failed",
          "Check failed or access changed. No agent started.",
          clock(),
        );
      else if (getRunningAutomationRun(db, automationId)?.id === id)
        advanceSlot(
          db,
          current,
          current.phase,
          current.started !== null || current.phase === "delivering"
            ? "Outcome unknown. Reconcile the original receipt."
            : "Held. Check the schedule, host, attachment access and included allowance.",
        );
    } finally {
      inFlight.delete(id);
      changed(review.access.target.projectId);
    }
  }

  async function settleReceipt(slot: Slot, receipt: ScheduleReceipt) {
    if (receipt.state.phase === "terminal") {
      if (receipt.state.outcome === "completed") await finish(slot);
      else
        settleSlot(
          db,
          slot,
          "failed",
          "The protected worker did not complete.",
          clock(),
        );
    } else
      advanceSlot(
        db,
        slot,
        "running",
        receipt.state.phase === "waiting"
          ? "Waiting for protected admission."
          : null,
      );
  }

  async function due(id: string, now: number) {
    if (reviewedAction(db, id)?.startsWith("room:")) {
      if (!options.teamSlots)
        throw new Error("Team schedule owner unavailable.");
      await options.teamSlots.due(id, now);
      const job = getAutomation(db, id);

      if (job) changed(job.projectId);

      return;
    }

    const run = claimBotSlot(db, id, now, interval);

    if (run) await dispatch(run.id);
    else {
      const job = getAutomation(db, id);

      if (job) changed(job.projectId);
    }
  }

  async function recover(now: number) {
    options.teamSlots?.recover();

    const rules = db
      .prepare<[], { id: string; phase: string }>(
        `SELECT automation_id id,phase FROM bot_schedules WHERE phase='handover' OR (phase='active' AND EXISTS (SELECT 1 FROM automation_runs r WHERE r.automation_id=bot_schedules.automation_id AND r.status='running'))`,
      )
      .all();

    const results = await Promise.allSettled(
      rules.map(async ({ id, phase }) => {
        if (phase === "handover") {
          db.transaction(() => {
            const rule = readRule(db, id);

            if (rule?.phase !== "handover" || getRunningAutomationRun(db, id))
              return;
            const job = getAutomation(db, id);

            if (
              !job ||
              rule.review.draft.source.kind !== "job" ||
              jobDigest(job, rule.review.draft.source.precheckId) !==
                rule.review.jobDigest
            )
              throw new Error("Review the changed job.");

            if (
              rule.review.trigger.triggerType === "once" &&
              rule.review.trigger.runAt <= now
            )
              stop(id, "cancelled");
            else activate(id, rule.review, now);
            changed(job.projectId);
          }).immediate();
        } else await due(id, now);
      }),
    );

    if (results.some((result) => result.status === "rejected"))
      throw new Error("A reviewed schedule could not be reconciled.");
  }

  async function recoverControl(
    input: ScheduleControl,
    ctx: Caller,
    owner: Owner,
  ) {
    const { projectId, automationId: id, revision, action, requestId } = input;
    const payload = scheduleDigest(input);

    function check() {
      const rule = manageable(owner, id, projectId);

      if (rule.review.revision !== revision) throw new Error("Review changed.");

      const prior = db
        .prepare<[string], { payload: string }>(
          "SELECT payload FROM bot_schedule_requests WHERE request_id=?",
        )
        .get(requestId);

      if (prior) {
        if (prior.payload !== payload)
          throw new Error("Different request for this receipt.");

        return null;
      }

      if (
        owners().canRead(owner.ownerId, rule.review) ||
        recoveryFor(id, rule)?.action !== action
      )
        throw new Error("Review current access before changing this schedule.");
      const running = getRunningAutomationRun(db, id);
      const slot = running ? readSlot(db, running.id) : null;

      return { rule, slot };
    }

    const before = check();

    if (!before) return;
    const slot = before.slot;

    if (slot && inFlight.has(slot.id))
      throw new Error("Wait for the original receipt.");

    if (slot) inFlight.add(slot.id);

    try {
      const receipt =
        slot &&
        action === "reconcile" &&
        slot.phase !== "checking" &&
        slot.phase !== "delivering"
          ? await owners().closedReceipt(slot)
          : null;

      db.transaction(() => {
        requireOwner(ctx, clock(), owner);
        const live = check();

        if (!live) return;

        if (live.slot?.id !== slot?.id || live.slot?.phase !== slot?.phase)
          throw new Error("The original receipt changed.");

        if (action === "reconcile") {
          if (!slot) throw new Error("Missing original receipt.");

          if (slot.phase !== "checking" && slot.phase !== "delivering") {
            if (receipt?.state.phase !== "terminal")
              throw new Error("Wait for the original receipt.");
            recordReceipt(slot, receipt);
          }

          settleSlot(
            db,
            slot,
            "failed",
            "Access changed. No private result is available.",
            clock(),
          );

          if (live.rule.review.trigger.triggerType === "schedule")
            stop(id, "paused");
        } else if (action === "pause" || action === "cancel") {
          if (slot)
            settleSlot(
              db,
              slot,
              "skipped",
              "Access changed before dispatch.",
              clock(),
            );
          stop(id, action === "pause" ? "paused" : "cancelled");
        } else throw new Error("Review access first.");
        db.prepare("INSERT INTO bot_schedule_requests VALUES(?,?,?)").run(
          requestId,
          payload,
          slot?.id ?? null,
        );
      }).immediate();
      changed(projectId);
    } finally {
      if (slot) inFlight.delete(slot.id);
    }
  }

  const handlers: Handlers<typeof scheduleContract> = {
    bot_schedule_list({ projectId, automationId, assignmentId }, ctx) {
      const owner = requireOwner(ctx, clock());

      if (!options.owners)
        return { targets: [], jobs: [], schedules: [], recovery: [] };

      const targets = owners()
        .targets(owner.ownerId, projectId, owner.workspaceId)
        .filter(
          (t) =>
            t.projectId === projectId &&
            (!assignmentId || t.assignmentId === assignmentId),
        );

      const rows = db
        .prepare<[string, string | null, string | null], { id: string }>(
          "SELECT a.id FROM bot_schedules b JOIN automations a ON a.id=b.automation_id WHERE a.project_id=? AND (? IS NULL OR a.id=?)",
        )
        .all(projectId, automationId ?? null, automationId ?? null);

      const recovery: ScheduleRecovery[] = [];

      const schedules = rows.flatMap(({ id }) => {
        const rule = readRule(db, id);

        if (
          !rule ||
          rule.review.access.ownerId !== owner.ownerId ||
          rule.review.access.workspaceId !== owner.workspaceId ||
          rule.review.access.target.projectId !== projectId ||
          !owners().canManage(owner.ownerId, rule.review) ||
          (assignmentId &&
            assignmentId !== rule.review.access.target.assignmentId)
        )
          return [];

        if (!owners().canRead(owner.ownerId, rule.review)) {
          const choice = recoveryFor(id, rule);

          if (choice) recovery.push(choice);

          return [];
        }

        return [scheduleView(db, id)];
      });

      const paused = new Set(
        recovery
          .filter((r) => r.action === "review")
          .map((r) => r.automationId),
      );

      const jobs = targets.length
        ? listAutomationsForProject(db, projectId)
            .filter(
              (j) =>
                !j.targetThreadId &&
                (!reviewedAction(db, j.id) || paused.has(j.id)),
            )
            .map((j) => ({
              id: j.id,
              name: j.name,
              mode: j.runMode,
              trigger: parseAutomationTrigger(j.triggerConfig),
            }))
        : [];

      return { targets, jobs, schedules, recovery };
    },
    bot_schedule_preview: preview,
    async bot_schedule_confirm({ draft, revision }, ctx) {
      const owner = requireOwner(ctx, clock());

      const accepted = db
        .prepare<[string], { id: string }>(
          "SELECT automation_id id FROM bot_schedules WHERE revision=?",
        )
        .get(revision);

      if (accepted) {
        const prior = readable(owner, accepted.id, draft.target.projectId);

        if (!isDeepStrictEqual(prior.review.draft, draft))
          throw new Error("Schedule receipt conflict.");

        return scheduleView(db, accepted.id);
      }

      const review = await preview(draft, ctx);

      if (review.revision !== revision)
        throw new Error("The review changed. Check the new dates and access.");
      requireOwner(ctx, clock(), owner);
      const result = db.transaction(() => install(review)).immediate();
      changed(draft.target.projectId);

      return result;
    },
    async bot_schedule_control(input, ctx) {
      const { projectId, automationId: id, requestId, action } = input;
      const owner = requireOwner(ctx, clock());

      const original = manageable(owner, id, projectId);

      if (
        original.phase !== "handover" &&
        !owners().canRead(owner.ownerId, original.review)
      ) {
        await recoverControl(input, ctx, owner);

        return null;
      }

      const runId = db
        .transaction(() => {
          const { review, phase } = manageable(owner, id, projectId);

          if (review.revision !== input.revision)
            throw new Error("Review changed.");
          const payload = scheduleDigest(input);

          const prior = db
            .prepare<[string], { payload: string }>(
              "SELECT payload FROM bot_schedule_requests WHERE request_id=?",
            )
            .get(requestId);

          if (prior) {
            if (payload !== prior.payload)
              throw new Error("Different request for this receipt.");

            return null;
          }

          const running = getRunningAutomationRun(db, id);
          const now = clock();
          let run: string | null = null;

          if (action === "cancel" && phase === "handover") {
            db.prepare("UPDATE automations SET bot_action=NULL WHERE id=?").run(
              id,
            );
            db.prepare(
              "DELETE FROM bot_schedules WHERE automation_id=? AND phase='handover'",
            ).run(id);

            return null;
          }

          if (
            action === "cancel" &&
            review.draft.source.kind === "ask" &&
            !running &&
            (phase === "active" || phase === "paused")
          )
            stop(id, "cancelled");
          else if (action === "pause" && phase === "active") {
            stop(id, "paused");

            if (running) {
              const slot = readSlot(db, running.id);

              if (["ready", "approval", "checked"].includes(slot.phase))
                settleSlot(db, slot, "skipped", "Paused by the owner.", now);
            }
          } else if (action === "resume" && phase === "paused") {
            live(review);

            if (
              review.trigger.triggerType === "once" &&
              review.trigger.runAt <= now
            ) {
              db.prepare(
                "UPDATE bot_schedules SET phase=? WHERE automation_id=?",
              ).run(running ? "active" : "finished", id);
            } else activate(id, review, now);
          } else if (
            phase === "active" &&
            running &&
            running.id === input.runId &&
            (action === "approve" || action === "reconcile")
          ) {
            const slot = readSlot(db, running.id);
            verify(slot);

            if (action === "approve") {
              if (
                slot.phase !== "approval" ||
                now - slot.intended > review.draft.maxAgeMs ||
                (getAutomation(db, id)?.nextRunAt ?? Infinity) <= now
              )
                throw new Error("The approval expired.");
              advanceSlot(db, slot, "ready");
              db.prepare(
                "UPDATE bot_schedule_runs SET admitted=? WHERE run_id=?",
              ).run(now, slot.id);
            }

            run = slot.id;
          } else if (
            phase === "active" &&
            !running &&
            (action === "again" || action === "bypass") &&
            review.trigger.triggerType === "schedule"
          ) {
            live(review, id);

            if (
              action === "bypass" &&
              (!review.check || review.mode === "script")
            )
              throw new Error("No bypass is available.");

            const last = db
              .prepare<[string, string], { id: string }>(
                "SELECT run_id id FROM bot_schedule_runs WHERE automation_id=? AND revision=? ORDER BY rowid DESC LIMIT 1",
              )
              .get(id, review.revision);

            if (
              !last ||
              last.id !== input.runId ||
              (getAutomation(db, id)?.nextRunAt ?? Infinity) <= now
            )
              throw new Error("Join the current occurrence instead.");
            run = claimAgain(
              db,
              id,
              review,
              requestId,
              action === "bypass",
              now,
            ).id;
          } else
            throw new Error(
              "This action is unavailable. Check the current run.",
            );
          db.prepare("INSERT INTO bot_schedule_requests VALUES(?,?,?)").run(
            requestId,
            payload,
            run,
          );

          return run;
        })
        .immediate();

      changed(projectId);

      if (runId) await dispatch(runId, action === "reconcile");
      requireOwner(ctx, clock(), owner);

      if (!reviewedAction(db, id)) return null;
      readable(owner, id, projectId);

      return scheduleView(db, id);
    },
  };

  function graphAccess(mark: GraphMarker, ctx: Caller) {
    if (
      ctx.experimental_caller.kind !== "plugin" ||
      ctx.experimental_caller.pluginId !== "state-machines" ||
      !workflows
    )
      throw new Error("Only State Machines can request graph access.");
    const slot = readSlot(db, mark.runId);

    if (
      !isDeepStrictEqual(mark, marker(slot)) ||
      slot.review.mode !== "workflow" ||
      !["dispatching", "running", "delivering"].includes(slot.phase)
    )
      throw new Error("Missing current graph review.");
    verify(slot);

    return { slot, ...workflows.savedBotGraph(mark) };
  }

  const graphHandlers: Handlers<typeof botWorkflowContract> = {
    bot_workflow_verify(input, ctx) {
      const { request, slot } = graphAccess(input.marker, ctx);

      if (
        slot.phase === "delivering" &&
        input.operation !== "export" &&
        input.operation !== "lookup"
      )
        throw new Error("Graph execution is complete.");

      if (!isDeepStrictEqual(request, JSON.parse(input.admission)))
        throw new Error("Graph admission changed.");

      return true;
    },
    bot_workflow_text(input, ctx) {
      const { slot, graphRunId } = graphAccess(input.marker, ctx);

      if (
        slot.phase === "delivering" ||
        graphRunId !== input.graphRunId ||
        !input.requestId.startsWith(graphRunId + ":")
      )
        throw new Error("Graph receipt changed.");

      return owners().workflowText(effect(slot), input);
    },
  };

  async function manual(id: string, key?: string | null) {
    const rule = readRule(db, id);

    if (!rule || (rule.phase !== "active" && rule.phase !== "finished"))
      throw new Error("Review or resume this schedule first.");
    const request = key ? scheduleDigest({ id, key }) : null;

    const run = db
      .transaction(() => {
        if (request) {
          const prior = db
            .prepare<[string], { run_id: string }>(
              "SELECT run_id FROM bot_schedule_requests WHERE request_id=?",
            )
            .get(request);

          if (prior) {
            if (reviewedAction(db, prior.run_id, true) !== rule.review.revision)
              throw new Error(
                "The request belongs to a previous schedule revision.",
              );

            return getAutomationRun(db, prior.run_id);
          }
        }

        const now = clock();
        const current = claimBotSlot(db, id, now, interval);

        const last =
          current ??
          db
            .prepare<[string, string], { id: string }>(
              "SELECT run_id id FROM bot_schedule_runs WHERE automation_id=? AND revision=? ORDER BY rowid DESC LIMIT 1",
            )
            .get(id, rule.review.revision);

        if (!last)
          throw new Error(
            "No occurrence is due. Wait for the next scheduled time.",
          );

        if (request)
          db.prepare("INSERT INTO bot_schedule_requests VALUES(?,?,?)").run(
            request,
            request,
            last.id,
          );

        return getAutomationRun(db, last.id);
      })
      .immediate();

    if (!run) throw new Error("Check the original receipt.");

    if (run.status === "running") await dispatch(run.id);

    return getAutomationRun(db, run.id) ?? run;
  }

  function scheduledReplies({
    ownerId,
    workspaceId,
    target,
  }: Owner & { target: ScheduleDraft["target"] }) {
    if (!options.owners) return [];

    const replies = db
      .prepare<
        [string, string, string, string, number],
        { id: string; result: string; destination: string }
      >(`
     SELECT i.run_id id,i.result,i.destination FROM bot_schedule_inbox i
     JOIN bot_schedule_runs s ON s.run_id=i.run_id AND s.delivery_id=i.receipt
     WHERE s.phase='succeeded' AND json_extract(s.review,'$.access.ownerId')=?
     AND json_extract(s.review,'$.access.workspaceId')=? AND json_extract(s.review,'$.access.target.projectId')=?
     AND json_extract(s.review,'$.access.target.assignmentId')=? AND json_extract(s.review,'$.access.target.generation')=?
     ORDER BY i.rowid DESC LIMIT 20`)
      .all(
        ownerId,
        workspaceId,
        target.projectId,
        target.assignmentId,
        target.generation,
      );

    return replies.flatMap(({ id, result, destination }) => {
      const { review, intended } = readSlot(db, id);

      if (
        review.draft.delivery !== "home" ||
        review.access.destination !== destination ||
        !owners().canRead(ownerId, review)
      )
        return [];

      return [
        {
          id,
          intended,
          title:
            review.draft.source.kind === "ask" ? review.summary : review.name,
          result,
        },
      ];
    });
  }

  function conditionReview(id: string) {
    const rule = readRule(db, id);

    if (
      rule?.phase !== "active" ||
      !rule.review.check ||
      !rule.review.access.inputGrant
    )
      throw new Error("Select an active reviewed check with a read grant.");
    live(rule.review, id);

    return rule.review;
  }

  async function runCondition(receipt: string, id: string, verify: () => void) {
    const review = conditionReview(id);
    const check = review.check!;

    const current = () => {
      verify();

      if (conditionReview(id).revision !== review.revision)
        throw new Error("The reviewed condition changed.");
    };

    current();
    const owner = owners();

    if (!owner.readCondition)
      throw new Error("The confined reader is unavailable.");

    const input = await owner.readCondition(
      { id: receipt, automationId: id, review },
      current,
      check.inputId,
    );

    const result = await host.execute(check, input, current);

    return result === "unmet" ? ("false" as const) : result;
  }

  return {
    handlers,
    graphHandlers,
    due,
    recover,
    manual,
    scheduledReplies,
    conditionReview,
    runCondition,
  };
}

export type BotSchedules = ReturnType<typeof createBotSchedules>;
