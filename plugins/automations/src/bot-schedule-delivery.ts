import type {
  ScheduleReview,
  ScheduleAccess,
  ScheduleTarget,
  ScheduleDraft,
} from "./bot-schedule-contract.js";
import type { Slot } from "./bot-schedule-store.js";
import { getAutomationForProject, type Db } from "./data.js";
import type { PluginApi, BotSubmissionApi } from "@omnyo/plugin-sdk";
import {
  createAccessStore,
  scopeFor,
  type StoredGrant,
} from "./bot-access-store.js";
import type { createBotAccess } from "./bot-access.js";
import { roleSchema } from "./bot-profile-contract.js";
import { listProfiles } from "./bot-profile-store.js";
import { prepareBotRequest } from "./bot-request.js";
import { createHash, randomUUID } from "node:crypto";

export const scheduleDigest = (payload: object) =>
  createHash("sha256").update(JSON.stringify(payload)).digest("hex");

type CheckSlot = Pick<Slot, "id" | "automationId"> & {
  review: Pick<ScheduleReview, "access" | "draft" | "revision">;
};

type TurnEffect = Pick<ScheduleEffect, "verify" | "webhookInput"> & {
  slot: CheckSlot;
};

export type ScheduleEffect = {
  slot: Slot;
  verify: () => void;
  webhookInput?: string | undefined;
};

export type ScheduleReceipt = {
  requestId: string;
  digest: string;
  state:
    | { phase: "queued" | "waiting" | "starting" | "running" | "stopping" }
    | {
        phase: "terminal";
        outcome: "failed" | "stopped" | "unstarted" | "completed";
      };
};

export interface ScheduleOwners {
  connector?(input: {
    ownerId: string;
    workspaceId: string;
    target: ScheduleTarget;
    hostId: string;
    roleRevision: number;
    requestId: string;
    rule: { id: string; revision: number };
    question: string;
    verify: () => void;
  }): Promise<string>;
  targets(
    ownerId: string,
    projectId: string,
    workspaceId: string,
  ): (ScheduleTarget & { name: string })[];

  preview?(
    ownerId: string,
    workspaceId: string,
    draft: ScheduleDraft,
    pinned?: ScheduleAccess,
  ): Promise<ScheduleAccess>;
  resolve(
    ownerId: string,
    draft: ScheduleDraft,
    pinned?: ScheduleAccess,
  ): ScheduleAccess | null;
  canRead(ownerId: string, review: ScheduleReview): boolean;
  canManage(ownerId: string, review: ScheduleReview): boolean;
  closedReceipt(slot: Slot): Promise<ScheduleReceipt | null>;
  readCondition?(
    slot: CheckSlot,
    verify: () => void,
    id: string,
  ): Promise<Uint8Array>;
  readInput(effect: ScheduleEffect, inputId: string): Promise<Uint8Array>;
  submit(effect: ScheduleEffect): Promise<ScheduleReceipt>;
  lookup(effect: ScheduleEffect): Promise<ScheduleReceipt | null>;
  lookupDelivery(effect: ScheduleEffect): Promise<{ receiptId: string } | null>;
  deliver(effect: ScheduleEffect): Promise<{ receiptId: string }>;
  workflowReceipt(
    effect: ScheduleEffect,
    graphRunId: string,
    requestId: string,
  ): Promise<string>;
  workflowText(
    effect: ScheduleEffect,
    request: { requestId: string; prompt: string; graphRunId: string },
  ): Promise<string>;
}

type Intent = Parameters<BotSubmissionApi["lookupReceipt"]>[0];

type Background = ReturnType<NonNullable<BotSubmissionApi["scheduled"]>>;

type Call = {
  digest: string;
  intent: string | null;
  receipt: string | null;
  receipt_digest: string | null;
  result: string | null;
  cleanup_pending: number;
};

export class UnstartedSchedule extends Error {}

type Placement = Parameters<
  NonNullable<Background["privateAsk"]>["release"]
>[0];

function changed(): never {
  throw new Error(
    "Review schedule access, the original assignment and its included account.",
  );
}

export function grantRef(g: StoredGrant) {
  const { operation, resourceId, accountId, organizationId } = g.request.scope;

  return {
    issuer: g.issuer,
    artifact: g.artifact,
    grantId: g.id,
    revision: g.revision,
    connectionRevision: g.connectionRevision,
    operation,
    resourceId,
    accountId,
    organizationId,
  };
}

function requestFor(
  slot: CheckSlot,
  g: StoredGrant,
  key: string,
  digest: string,
  check = false,
): Omit<Intent, "storeId" | "route"> {
  const a = slot.review.access;

  return {
    ...a.target,
    workspaceId: a.workspaceId,
    botId: a.botId,
    assignmentRevision: a.assignmentRevision,
    roleRevision: a.roleRevision,
    executionRevision: a.executionRevision,
    policyRevision: a.policyRevision,
    audience: a.audience,
    destination: a.destination,
    operationKey: key,
    attemptId: key,
    operationDigest: digest,
    contextDigest: slot.review.revision,
    kind: check ? "check" : "turn",
    purpose: check ? "source-read" : "private-ask",
    mode: "unattended",
    rootId: null,
    parentId: null,
    rule: { id: slot.automationId, revision: a.ruleRevision },
    grants: [grantRef(g)],
  };
}

export function protectedScheduleOwners(
  db: Db,
  api: PluginApi,
  access: ReturnType<typeof createBotAccess>,
): ScheduleOwners | null {
  const scheduled = api.experimental_botSubmissions?.scheduled;
  const interactive = api.experimental_botSubmissions?.privateAsk;

  if (!scheduled || !interactive) return null;
  const store = createAccessStore(db);

  const inbox = db.prepare<[string, string], { receiptId: string }>(
    "SELECT receipt receiptId FROM bot_schedule_inbox WHERE run_id=? AND destination=?",
  );

  function assignments(workspace: string, project: string) {
    return listProfiles(db, workspace, new Set([project]), project).flatMap(
      (profile) => profile.assignments.map((a) => ({ a, profile })),
    );
  }

  function binding(
    ownerId: string,
    workspaceId: string,
    draft: ScheduleDraft,
    pinned?: ScheduleAccess,
  ) {
    const { target, source } = draft;
    const { projectId, assignmentId, generation } = target;

    const match = assignments(workspaceId, projectId).find(
      ({ a }) => a.assignmentId === assignmentId && a.generation === generation,
    );

    if (
      !match ||
      match.profile.state !== "active" ||
      match.a.state !== "active"
    )
      return changed();
    const { a, profile } = match;
    const local = a.local;

    if (local?.ceiling !== "schedule" || !local.hostId)
      throw new Error(
        "Enable reviewed schedules and select a host in the project assignment.",
      );
    const hostId = local.hostId;
    const roleRevision = pinned?.roleRevision ?? a.roleRevision;

    const role =
      roleRevision === a.roleRevision
        ? (a.pinnedRole ?? profile)
        : roleSchema.parse(
            JSON.parse(
              db
                .prepare<[string, number], { role: string }>(
                  "SELECT role FROM bot_roles WHERE profile_id=? AND revision=?",
                )
                .get(profile.profileId, roleRevision)?.role ?? "null",
            ),
          );

    const job =
      source.kind === "job"
        ? getAutomationForProject(db, {
            projectId,
            automationId: source.automationId,
          })
        : null;

    const needsModel = job?.runMode !== "script";

    const needsInput =
      source.kind === "job" && (!needsModel || !!source.precheckId);

    if (needsInput !== !!draft.inputId)
      throw new Error("Select the approved message for the check only.");

    const grants = store.usage(ownerId, "automations").filter((g) => {
      const s = g.request.scope;

      return (
        g.duration === "project" &&
        g.state === "active" &&
        g.expiresAt !== null &&
        g.expiresAt > Date.now() &&
        g.request.projectId === projectId &&
        s.workspaceId === workspaceId &&
        s.profileId === profile.profileId &&
        s.assignmentId === assignmentId &&
        s.generation === generation &&
        s.assignmentRevision === a.revision &&
        s.audience === "private" &&
        s.hostId === hostId &&
        s.unattended &&
        !s.rule
      );
    });

    function grant(operation: string, resourceId: string) {
      const matches = grants.filter(
        (g) =>
          g.request.scope.operation === operation &&
          g.request.scope.resourceId === resourceId,
      );

      const g = matches[0];

      if (matches.length !== 1 || !g)
        throw new Error(
          "Review one expiring background grant in Access for " +
            operation +
            ".",
        );
      access.verifyForExecution(
        g.id,
        g.revision,
        scopeFor(ownerId, g.request),
        "schedule-review",
        roleRevision,
        {
          providerId: local!.providerId ?? "source",
          model: local!.model ?? "none",
          reasoningLevel: local!.reasoning ?? "none",
        },
      );

      return g;
    }

    const input = needsInput ? grant("schedule.input", draft.inputId!) : null;

    const g = needsModel
      ? grant("private.ask", projectId)
      : (input ?? changed());

    const core = scheduled!(ownerId, g.sessionId);
    const home = core.privateAsk ?? changed();
    const project = home.project(projectId) ?? changed();

    const { hostIdentity, launcherRevision } = core.host(
      hostId,
      needsModel ? (local.model ?? undefined) : undefined,
    );

    if (
      needsModel &&
      (!launcherRevision ||
        local.providerId !== "codex" ||
        !local.model ||
        !local.reasoning)
    )
      return changed();

    const dependencies: ScheduleAccess["dependencies"] =
      source.kind === "ask"
        ? source.attachments
        : input
          ? [
              {
                id: input.request.scope.resourceId,
                revision: input.connectionRevision,
              },
            ]
          : [];

    for (const d of dependencies) {
      if (
        (source.kind === "ask" && !d.selection) ||
        !home.source(projectId, d.id, d.revision)
      )
        throw new Error("Review access to the selected message.");
    }

    const instructions = [role.role, role.playbook, local.instructions]
      .filter(Boolean)
      .join("\n\n");

    const accountId = g.request.scope.accountId;

    function snapshot(revision?: number): ScheduleAccess {
      return {
        ownerId,
        workspaceId,
        botId: profile.profileId,
        name: role.name,
        project,
        target,
        audience: "private",
        destination:
          (draft.delivery === "home" ? "Private home" : "Private history") +
          " · " +
          assignmentId,
        roleRevision,
        assignmentRevision: a.revision,
        executionRevision: a.revision,
        policyRevision: 3,
        grantId: g.id,
        grantRevision: g.revision,
        inputGrant: input ? { id: input.id, revision: input.revision } : null,
        ruleRevision:
          parseInt(
            scheduleDigest({
              draft,
              role: instructions,
              grant: g.id,
              revision: g.revision,
            }).slice(0, 12),
            16,
          ) + 1,
        ceiling: needsModel
          ? "Read only · No tools or network"
          : "Read one approved message",
        hostId,
        hostIdentity,
        model: needsModel
          ? {
              providerId: "codex",
              model: local!.model!,
              reasoningLevel: local!.reasoning!,
              profileId: null,
              accountId,
              accountRevision: revision ?? changed(),
              launcherRevision: launcherRevision!,
              allowanceId: g.connectionRevision,
              cap: local!.backgroundLimit,
              included: true,
            }
          : null,
        dependencies,
      };
    }

    return {
      snapshot,
      instructions,
      core,
      home,
      g,
      input,
      accountId,
      hostId,
      local,
      needsModel,
    };
  }

  function live({ slot, verify }: { slot: CheckSlot; verify: () => void }) {
    verify();
    const { access: a, draft } = slot.review;

    return binding(a.ownerId, a.workspaceId, draft, a);
  }

  function selected(
    effect: { slot: CheckSlot; verify: () => void },
    core: Background,
    g: StoredGrant,
    inputId: string,
    index: number,
    reasoningLevel?: string,
  ) {
    const { slot, verify } = effect;
    const key = slot.id + ":input:" + index;

    const request = requestFor(
      slot,
      g,
      key,
      scheduleDigest({ inputId, index }),
      true,
    );

    const model = slot.review.access.model;

    return core.readInput(
      request,
      slot.review.access.hostId,
      inputId,
      () => {
        verify();

        return true;
      },
      model && reasoningLevel ? { ...model, reasoningLevel } : undefined,
    );
  }

  async function readCheckInput(
    effect: { slot: CheckSlot; verify: () => void },
    id: string,
  ) {
    const { input, core } = live(effect);

    if (!input || input.request.scope.resourceId !== id) return changed();

    return Buffer.from(selected(effect, core, input, id, 0));
  }

  function turns(table: "bot_schedule_calls" | "bot_connector_calls") {
    const call = db.prepare<[string, string], Call>(
      `SELECT * FROM ${table} WHERE operation_key=? AND run_id=?`,
    );

    async function release(
      home: NonNullable<Background["privateAsk"]>,
      key: string,
      placement: Placement,
    ) {
      await home.release(placement);
      db.prepare(
        `UPDATE ${table} SET cleanup_pending=0 WHERE operation_key=?`,
      ).run(key);
    }

    async function reconcile(effect: TurnEffect, key: string) {
      const { core, home } = live(effect);
      const row = call.get(key, effect.slot.id);

      if (!row) return null;

      if (!row.intent) throw new UnstartedSchedule();
      const intent: Placement = JSON.parse(row.intent);

      if (!("storeId" in intent)) {
        if (row.cleanup_pending) await release(home, key, intent);
        throw new UnstartedSchedule();
      }

      const receipt = await core.lookupReceipt(intent);

      if (receipt?.state.phase === "terminal") {
        if (
          receipt.state.outcome === "completed" &&
          (receipt.requestId !== row.receipt ||
            receipt.digest !== row.receipt_digest ||
            !row.result)
        )
          return changed();

        if (row.cleanup_pending) await release(home, key, intent);
      }

      return receipt;
    }

    async function turn(effect: TurnEffect, key: string, question: string) {
      const { slot, verify } = effect;
      const { access: a, draft } = slot.review;
      const { core, home, local, g, instructions } = live(effect);
      const model = a.model ?? changed();

      const digest = scheduleDigest({
        question,
        revision: slot.review.revision,
        webhookInput: effect.webhookInput,
      });

      const old = call.get(key, slot.id);

      if (old) {
        if (old.digest !== digest) return changed();

        return (await reconcile(effect, key)) ?? changed();
      }

      if (!question.trim() || question.length > 16384)
        throw new Error("Review the prompt length.");
      const parts: string[] = effect.webhookInput ? [effect.webhookInput] : [];

      if (draft.source.kind === "ask") {
        for (const [index, item] of draft.source.attachments.entries()) {
          const full = selected(
            effect,
            core,
            g,
            item.id,
            index,
            local.reasoning!,
          );

          const selection = item.selection ?? changed();
          const text = full.slice(selection.start, selection.end);

          if (
            !text ||
            selection.end > full.length ||
            createHash("sha256").update(text).digest("hex") !==
              selection.digest ||
            /[\uD800-\uDFFF]/u.test(text)
          )
            return changed();
          parts.push(text);
        }
      }

      const excerpt = parts.length ? parts.join("\n\n") : null;

      if (excerpt && excerpt.length > 16384) return changed();
      const text = JSON.stringify({ role: instructions, question, excerpt });

      const request = requestFor(
        slot,
        g,
        randomUUID(),
        scheduleDigest({ text, threadId: null }),
      );

      const current = () => {
        try {
          verify();

          return true;
        } catch {
          return false;
        }
      };

      db.prepare(
        `INSERT INTO ${table}(operation_key,run_id,digest) VALUES(?,?,?)`,
      ).run(key, slot.id, digest);

      let intent: Intent;

      try {
        intent = await home.prepare(
          request,
          {
            threadId: null,
            hostId: a.hostId,
            model: model.model,
            reasoningLevel: local.reasoning!,
            recordHost(id) {
              verify();

              if (id !== a.hostIdentity) changed();

              const placement: Placement = {
                ...request,
                route: { hostId: a.hostId, hostIdentity: id },
              };

              db.prepare(
                `UPDATE ${table} SET intent=?,cleanup_pending=1 WHERE operation_key=?`,
              ).run(JSON.stringify(placement), key);
            },
          },
          current,
          (receipt, result) => {
            verify();

            if (
              receipt.state.phase !== "running" ||
              !receipt.state.answeredAt ||
              !db
                .prepare(
                  `UPDATE ${table} SET receipt=?,receipt_digest=?,result=? WHERE operation_key=? AND run_id=? AND receipt IS NULL`,
                )
                .run(receipt.requestId, receipt.digest, result, key, slot.id)
                .changes
            )
              changed();
          },
        );
      } catch {
        const row = call.get(key, slot.id);

        if (row?.cleanup_pending && row.intent)
          await release(home, key, JSON.parse(row.intent));
        throw new UnstartedSchedule();
      }

      db.prepare(
        `UPDATE ${table} SET intent=?,cleanup_pending=1 WHERE operation_key=?`,
      ).run(JSON.stringify(intent), key);
      let submission: ReturnType<typeof prepareBotRequest>;

      try {
        const r = intent.route;

        if (
          r.hostId !== a.hostId ||
          r.hostIdentity !== a.hostIdentity ||
          r.providerId !== model.providerId ||
          r.model !== model.model ||
          r.reasoningLevel !== model.reasoningLevel ||
          r.profileId !== model.profileId ||
          r.accountId !== model.accountId ||
          r.accountRevision !== model.accountRevision ||
          r.allowanceId !== model.allowanceId ||
          r.launcherRevision !== model.launcherRevision
        )
          return changed();
        verify();

        submission = prepareBotRequest(
          { experimental_botSubmissions: core },
          { text, threadId: null, intent },
          intent.operationKey,
        );

        if (submission.intent.operationDigest !== intent.operationDigest)
          return changed();
      } catch {
        await release(home, key, intent);
        throw new UnstartedSchedule();
      }

      try {
        await submission.send();
      } finally {
        const receipt = await core.lookupReceipt(intent);

        if (!receipt || receipt.state.phase === "terminal")
          await release(home, key, intent);
      }

      return (await reconcile(effect, key)) ?? changed();
    }

    function graphResult(
      effect: TurnEffect,
      key: string,
      receipt: ScheduleReceipt | null,
    ) {
      effect.verify();

      if (
        receipt?.state.phase !== "terminal" ||
        receipt.state.outcome !== "completed"
      )
        return changed();

      return call.get(key, effect.slot.id)?.result ?? changed();
    }

    return { turn, reconcile, graphResult, call, release };
  }

  const { turn, reconcile, graphResult, call, release } =
    turns("bot_schedule_calls");

  function graphKey(
    effect: ScheduleEffect,
    graphRunId: string,
    requestId: string,
  ) {
    return (
      "graph:" +
      scheduleDigest({ runId: effect.slot.id, requestId, graphRunId })
    );
  }

  return {
    async connector({
      ownerId,
      workspaceId,
      target,
      hostId,
      roleRevision,
      requestId,
      rule,
      question,
      verify,
    }) {
      verify();

      const draft: ScheduleDraft = {
        target,
        source: { kind: "ask", local: requestId, attachments: [], question },
        timezone: "UTC",
        missed: "skip",
        maxAgeMs: 86400000,
        delivery: "silent",
      };

      const b = binding(ownerId, workspaceId, draft);

      const model = await b.core.reviewModel(
        b.hostId,
        b.accountId,
        b.local.model!,
      );

      if (model.allowanceId !== b.g.connectionRevision) return changed();
      const a = b.snapshot(model.accountRevision);

      if (
        a.hostId !== hostId ||
        a.roleRevision !== roleRevision ||
        !a.model ||
        a.model.cap < 1
      )
        return changed();
      const snapshot = scheduleDigest(a);

      function current() {
        verify();

        if (
          snapshot !==
          scheduleDigest(
            binding(ownerId, workspaceId, draft).snapshot(
              model.accountRevision,
            ),
          )
        )
          changed();
      }

      current();
      const worker = turns("bot_connector_calls");
      const key = "connector:" + requestId;

      const slot = {
        id: requestId,
        automationId: rule.id,
        review: {
          draft,
          access: {
            ...a,
            ruleRevision: rule.revision,
            destination: "Private connector draft · " + requestId,
          },
          revision: scheduleDigest({ rule, requestId, snapshot }),
        },
      };

      const effect = { slot, verify: current };
      const response = await worker.turn(effect, key, question);

      return worker.graphResult(effect, key, response);
    },
    targets(_owner, project, workspace) {
      if (!interactive.project(project)) return [];

      return assignments(workspace, project).map(({ a, profile }) => ({
        assignmentId: a.assignmentId,
        generation: a.generation,
        projectId: project,
        name: (a.pinnedRole ?? profile).name,
      }));
    },
    async preview(owner, workspace, draft, pinned) {
      const b = binding(owner, workspace, draft, pinned);

      if (!b.needsModel) return b.snapshot();

      const model = await b.core.reviewModel(
        b.hostId,
        b.accountId,
        b.local.model!,
      );

      if (model.allowanceId !== b.g.connectionRevision) return changed();

      return b.snapshot(model.accountRevision);
    },
    resolve(owner, draft, pinned) {
      if (!pinned) return changed();

      return binding(owner, pinned.workspaceId, draft, pinned).snapshot(
        pinned.model?.accountRevision,
      );
    },
    canManage(owner, review) {
      const a = review.access;

      return owner === a.ownerId && !!interactive.project(a.target.projectId);
    },
    async closedReceipt(slot) {
      const a = slot.review.access;
      const row = call.get(slot.id, slot.id);

      if (!row?.intent || slot.review.mode !== "agent") return null;
      const intent: Placement = JSON.parse(row.intent);

      if (
        !("storeId" in intent) ||
        intent.contextDigest !== slot.review.revision ||
        intent.rule?.id !== slot.automationId ||
        intent.rule.revision !== a.ruleRevision ||
        intent.grants.length !== 1 ||
        intent.grants[0]?.grantId !== a.grantId ||
        intent.grants[0]?.revision !== a.grantRevision
      )
        return null;
      const grant = store.get(a.grantId);

      if (grant.principal !== a.ownerId) return null;
      const core = scheduled!(a.ownerId, grant.sessionId);
      const receipt = await core.lookupReceipt(intent);

      if (
        receipt?.state.phase !== "terminal" ||
        (row.receipt !== null &&
          (row.receipt !== receipt.requestId ||
            row.receipt_digest !== receipt.digest))
      )
        return null;

      if (row.cleanup_pending)
        await release(core.privateAsk ?? changed(), slot.id, intent);

      return receipt;
    },
    canRead(owner, review) {
      const { access: a } = review;

      if (owner !== a.ownerId || !interactive.project(a.target.projectId))
        return false;

      const active = assignments(a.workspaceId, a.target.projectId).some(
        ({ a: x }) =>
          x.assignmentId === a.target.assignmentId &&
          x.generation === a.target.generation &&
          x.revision === a.assignmentRevision,
      );

      return (
        active &&
        [a.grantId, a.inputGrant?.id].every((id) => {
          if (!id) return true;
          const g = store.get(id);

          return (
            g.state === "active" &&
            g.principal === owner &&
            g.revision ===
              (id === a.grantId ? a.grantRevision : a.inputGrant?.revision) &&
            !!g.expiresAt &&
            g.expiresAt > Date.now() &&
            api.experimental_botSources?.activeGrantSession(owner, g.sessionId)
          );
        }) &&
        a.dependencies.every((d) =>
          interactive.source(a.target.projectId, d.id, d.revision),
        )
      );
    },
    async readCondition(slot, verify, id) {
      return readCheckInput({ slot, verify }, id);
    },
    readInput: readCheckInput,
    submit: (effect) =>
      turn(effect, effect.slot.id, effect.slot.review.summary),
    lookup: (effect) => reconcile(effect, effect.slot.id),
    async workflowText(effect, op) {
      const key = graphKey(effect, op.graphRunId, op.requestId);

      return graphResult(effect, key, await turn(effect, key, op.prompt));
    },
    async workflowReceipt(effect, graphRunId, requestId) {
      const key = graphKey(effect, graphRunId, requestId);

      return graphResult(effect, key, await reconcile(effect, key));
    },
    async deliver({ slot, verify }) {
      verify();
      const { destination } = slot.review.access;

      const receiptId = scheduleDigest({
        run: slot.id,
        destination,
        revision: slot.review.revision,
      });

      const result =
        slot.review.mode === "workflow"
          ? db
              .prepare<[string], { manifest: string }>(
                "SELECT manifest FROM bot_schedule_runs WHERE run_id=?",
              )
              .get(slot.id)?.manifest
          : db
              .prepare<[string], { result: string }>(
                "SELECT result FROM bot_schedule_calls WHERE run_id=? AND result IS NOT NULL ORDER BY rowid DESC LIMIT 1",
              )
              .get(slot.id)?.result;

      if (!result && slot.review.mode !== "script") return changed();
      db.prepare("INSERT INTO bot_schedule_inbox VALUES(?,?,?,?)").run(
        slot.id,
        destination,
        receiptId,
        result ??
          (slot.review.mode === "script" ? "Check met." : "Workflow complete."),
      );

      return { receiptId };
    },
    async lookupDelivery({ slot, verify }) {
      verify();

      return inbox.get(slot.id, slot.review.access.destination) ?? null;
    },
  };
}
