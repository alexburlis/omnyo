import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, gte, isNull, or } from "drizzle-orm";
import {
  getEnvironment,
  botPauses,
  botReservations,
  botWindows,
  readCoordinatorStoreId,
  runImmediateTransactionWithBusyWait,
  queuedThreadMessages,
  threads,
  type DbConnection,
  type DbQueryConnection,
  type DbTransaction,
} from "@omnyo/db";
import {
  botIntentSchema,
  type BotIntent,
  type BotHostCommand,
  type BotHostEvent,
  type BotRunStatus,
  type BotReceipt,
  type BotUsage,
  type BotState,
} from "@omnyo/domain";
import type { ProtectedPoolRoute } from "@omnyo/plugin-sdk";
import { checkWorkAttempt, withWorkGate } from "./work-assignments.js";
import { ApiError } from "../../errors.js";

export type BotPolicy =
  | { kind: "held"; reason: string }
  | {
      kind: "verified";
      intentDigest: string;
      zone: string;
      unattended: boolean;
      includedOnly: boolean;
      allowance: {
        accountIdentity: string;
        accountId: string;
        accountRevision: number;
        routeId: string;
        allowanceId: string;
        model: string;
        upstream: string;
        remaining: number;
        validUntil: number;
      };
      confinement: boolean;
      transcriptFence: boolean;
      manualQueued: boolean;
      singleUse?: string[];
      teamParent?: string;
      limits: Partial<typeof defaults>;
    };

export type ResolveBotPolicy = (intent: BotIntent, actor: string) => BotPolicy;

export const defaults = {
  assignment: 2,
  workspace: 6,
  bot: 6,
  rule: 2,
  root: 2,
  assignmentRoots: 1,
  workspaceRoots: 2,
  wallMs: 600_000,
  children: 0,
  reads: 20,
};

type Reservation = typeof botReservations.$inferSelect;

type Effect = { threadId: string; queuedMessageId: string };

export function botDigest(value: unknown) {
  return createHash("sha256")
    .update(
      JSON.stringify(value, (_key, v: unknown) => {
        if (v !== null && typeof v === "object" && !Array.isArray(v))
          return Object.fromEntries(
            Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
          );

        return v;
      }),
    )
    .digest("hex");
}

function assignment(i: BotIntent) {
  return JSON.stringify([i.workspaceId, i.botId, i.projectId, i.assignmentId]);
}

function hold(reason: string): never {
  throw new ApiError(409, "bot_policy_hold", reason);
}

function receipt(row: Reservation): BotReceipt {
  return {
    requestId: row.id,
    digest: row.digest,
    threadId: row.threadId,
    queuedMessageId: row.queuedMessageId,
    state: row.state,
    lastContact: row.lastContact,
  };
}

function active(db: DbQueryConnection, id: string) {
  const row = db
    .select()
    .from(botReservations)
    .where(eq(botReservations.id, id))
    .get();

  if (!row) hold("Unknown bot request");

  return row;
}

function update(
  tx: DbTransaction,
  row: Reservation,
  patch: Partial<Reservation>,
) {
  return tx
    .update(botReservations)
    .set(patch)
    .where(eq(botReservations.id, row.id))
    .returning()
    .get();
}

function nextMidnight(now: number, timeZone: string) {
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  const today = date.format(now);

  let low = now,
    high = now + 36 * 3600000;

  while (low + 1 < high) {
    const mid = Math.floor((high + low) / 2);

    if (date.format(mid) === today) low = mid;
    else high = mid;
  }

  return high;
}

function currentWindow(
  tx: DbTransaction,
  workspaceId: string,
  zone: string,
  now: number,
) {
  const existing = tx
    .select()
    .from(botWindows)
    .where(eq(botWindows.workspaceId, workspaceId))
    .get();

  if (existing && now < existing.resetAt) return existing;

  const window = {
    workspaceId,
    zone,
    openedAt: now,
    resetAt: nextMidnight(now, zone),
  };

  return tx
    .insert(botWindows)
    .values(window)
    .onConflictDoUpdate({ target: botWindows.workspaceId, set: window })
    .returning()
    .get();
}

function limits(
  policy: Pick<Extract<BotPolicy, { kind: "verified" }>, "limits">,
) {
  const result = { ...defaults };

  for (const name of Object.keys(defaults) as (keyof typeof defaults)[]) {
    const value = policy.limits[name] ?? defaults[name];

    if (!Number.isSafeInteger(value) || value < 0) hold("Review bot limits");
    result[name] =
      name === "children" ? value : Math.min(defaults[name], value);
  }

  return result;
}

function isStart(i: BotIntent) {
  return (
    i.kind !== "source" &&
    i.kind !== "check" &&
    (i.mode === "unattended" || i.purpose === "team-ask")
  );
}

function sameLineage(a: BotIntent, b: BotIntent) {
  return (
    assignment(a) === assignment(b) &&
    a.generation === b.generation &&
    a.audience === b.audience &&
    a.mode === b.mode &&
    a.policyRevision === b.policyRevision &&
    a.assignmentRevision === b.assignmentRevision &&
    a.roleRevision === b.roleRevision &&
    a.executionRevision === b.executionRevision &&
    botDigest([a.route, a.grants, a.rule]) ===
      botDigest([b.route, b.grants, b.rule])
  );
}

function meters(
  tx: DbTransaction,
  i: BotIntent,
  p: Pick<Extract<BotPolicy, { kind: "verified" }>, "zone" | "limits">,
  now: number,
  exclude?: string,
) {
  const cap = limits(p);
  const key = assignment(i);
  const window = currentWindow(tx, i.workspaceId, p.zone, now);

  const rows = tx
    .select()
    .from(botReservations)
    .where(
      and(
        eq(botReservations.workspaceId, i.workspaceId),
        or(
          isNull(botReservations.settledAt),
          gte(botReservations.settledAt, window.openedAt),
        ),
      ),
    )
    .all()
    .filter(
      (r) =>
        r.id !== exclude &&
        !(r.state.phase === "terminal" && r.state.outcome === "unstarted"),
    );

  const daily = rows.filter(
    (r) =>
      isStart(r.intent) &&
      (r.startedAt === null || r.startedAt >= window.openedAt),
  );

  const local = (r: Reservation) => assignment(r.intent) === key;
  const open = rows.filter((r) => r.settledAt === null);
  const roots = new Map(open.map((r) => [r.intent.rootId ?? r.id, r]));
  const concurrent = [...roots.values()];

  const family =
    i.rootId === null
      ? []
      : tx
          .select()
          .from(botReservations)
          .where(eq(botReservations.workspaceId, i.workspaceId))
          .all()
          .filter(
            (r) =>
              r.id !== exclude &&
              (r.id === i.rootId || r.intent.rootId === i.rootId) &&
              !(
                r.state.phase === "terminal" && r.state.outcome === "unstarted"
              ),
          );

  const paused = !!tx
    .select()
    .from(botPauses)
    .where(eq(botPauses.assignmentKey, key))
    .get();

  const usage: BotUsage = {
    assignment: { used: daily.filter(local).length, limit: cap.assignment },
    workspace: { used: daily.length, limit: cap.workspace },
    zone: window.zone,
    resetAt: window.resetAt,
    paused,
    reads: family.filter((r) => r.intent.kind === "source").length,
    children: family.filter((r) => r.intent.kind === "child").length,
    turns: daily.filter((r) => local(r) && r.intent.kind === "turn").length,
    upkeep: daily.filter((r) => local(r) && r.intent.kind === "text").length,
    elapsedMs: 0,
  };

  return {
    usage,
    check(actor: string, p: Extract<BotPolicy, { kind: "verified" }>) {
      if (paused) hold("Assignment paused. Review access before resuming.");

      if (open.some((r) => local(r) && r.state.phase === "stopping"))
        hold("Waiting for stop confirmation");

      if (i.mode === "unattended" && (!p.unattended || !i.rule))
        hold("Enable a reviewed rule for unattended work");

      if (p.manualQueued && i.mode === "unattended")
        hold("A manual request is waiting");

      if (!p.includedOnly || !p.confinement || !p.transcriptFence)
        hold("Verify included access, host isolation and transcript storage");

      if (cap.wallMs === 0) hold("Run time limit reached");

      if (isStart(i)) {
        if (daily.length >= cap.workspace)
          hold("Workspace daily limit reached");

        if (usage.assignment.used >= cap.assignment)
          hold("Assignment daily limit reached");

        if (daily.filter((r) => r.intent.botId === i.botId).length >= cap.bot)
          hold("Bot daily limit reached");

        if (
          daily.filter((r) => local(r) && r.intent.rule?.id === i.rule?.id)
            .length >= cap.rule
        )
          hold("Rule daily limit reached");

        if (
          i.purpose !== "team-ask" &&
          family.filter((r) => isStart(r.intent)).length >= cap.root
        )
          hold("Root start limit reached");
      }

      if (i.parentId === null) {
        if (i.rootId !== null || i.kind === "child" || i.kind === "source")
          hold("A tracked parent is required");

        if (concurrent.length >= cap.workspaceRoots)
          hold("Workspace concurrent limit reached");

        if (concurrent.filter(local).length >= cap.assignmentRoots)
          hold("Assignment concurrent limit reached");

        return now + cap.wallMs;
      }

      const root = family.find(
        (r) => r.id === i.rootId && r.intent.parentId === null,
      );

      const parent = family.find((r) => r.id === i.parentId);

      const transfer =
        i.purpose === "team-ask" &&
        i.kind === "child" &&
        p.teamParent === root?.id &&
        parent === root &&
        root?.intent.purpose === "team-ask" &&
        root.intent.kind === "turn" &&
        root.intent.projectId === i.projectId &&
        root.intent.botId !== i.botId &&
        root.intent.audience !== i.audience &&
        root.state.phase === "terminal" &&
        root.state.outcome === "completed";

      if (
        !root ||
        !parent ||
        root.actor !== actor ||
        parent.actor !== actor ||
        (!transfer &&
          (i.purpose === "team-ask" ||
            root.state.phase !== "running" ||
            parent.state.phase !== "running" ||
            !sameLineage(root.intent, i) ||
            !sameLineage(parent.intent, i))) ||
        !parent.deadline ||
        parent.deadline <= now ||
        i.kind === "turn" ||
        i.kind === "check"
      )
        hold("Parent authority expired or changed");

      if (i.kind === "child" && usage.children >= cap.children)
        hold("Child limit reached");

      if (i.kind === "source" && usage.reads >= cap.reads)
        hold("Source request limit reached");

      return Math.min(parent.deadline, now + cap.wallMs);
    },
  };
}

export function threadScope(i: BotIntent) {
  return {
    assignmentId: i.assignmentId,
    generation: i.generation,
    workspaceId: i.workspaceId,
    botId: i.botId,
    audience: i.audience,
    purpose: i.purpose,
  };
}

function queueDigest(tx: DbTransaction, effect: Effect, i: BotIntent) {
  const t = tx
    .select()
    .from(threads)
    .where(eq(threads.id, effect.threadId))
    .get();

  const q = tx
    .select()
    .from(queuedThreadMessages)
    .where(eq(queuedThreadMessages.id, effect.queuedMessageId))
    .get();

  const environment = t?.environmentId
    ? getEnvironment(tx, t.environmentId)
    : null;

  if (
    !t ||
    environment?.status !== "ready" ||
    environment.hostId !== i.route.hostId ||
    environment.path !== i.route.environment ||
    environment.projectId !== i.projectId ||
    !q ||
    t.deletedAt !== null ||
    t.archivedAt !== null ||
    q.threadId !== t.id ||
    t.projectId !== i.projectId ||
    t.providerId !== i.route.providerId ||
    q.model !== i.route.model ||
    q.reasoningLevel !== i.route.reasoningLevel ||
    q.permissionMode !== i.route.permissionMode ||
    (t.claudeProfileBinding?.profileId ?? null) !== i.route.profileId ||
    q.groupWithNext
  )
    hold("Queued execution settings changed");

  return botDigest([
    q.content,
    q.model,
    q.reasoningLevel,
    q.permissionMode,
    q.serviceTier,
    q.payloadKind,
    q.sendAt,
    t.environmentId,
    t.startupContext,
    t.ownerUserId,
    t.claudeProfileBinding,
  ]);
}

type VerifiedPolicy = Extract<BotPolicy, { kind: "verified" }>;

function routeDigest(p: VerifiedPolicy) {
  const { accountIdentity, upstream } = p.allowance;

  return botDigest([accountIdentity, upstream]);
}

export function currentAllowance(
  i: BotIntent,
  p: VerifiedPolicy,
  now: number,
  pinned?: string,
) {
  const a = p.allowance;
  const r = i.route;

  return (
    p.includedOnly &&
    !!a?.accountIdentity &&
    !!a.upstream &&
    a.accountId === r.accountId &&
    a.accountRevision === r.accountRevision &&
    a.routeId === r.routeId &&
    a.allowanceId === r.allowanceId &&
    a.model === r.model &&
    Number.isFinite(a.remaining) &&
    a.remaining > 0 &&
    Number.isSafeInteger(a.validUntil) &&
    a.validUntil > now &&
    (pinned === undefined || pinned === routeDigest(p))
  );
}

export class BotLedger {
  constructor(
    private readonly db: DbConnection,
    private readonly resolve: ResolveBotPolicy,
    private readonly clock: () => number = Date.now,
  ) {}

  private policy(i: BotIntent, actor: string, pinned?: string) {
    const p = this.resolve(structuredClone(i), actor);

    if (p.kind === "held") hold(p.reason);

    if (p.intentDigest !== botDigest(i))
      hold("Reviewed bot access or route changed");

    if (!currentAllowance(i, p, this.clock(), pinned))
      hold("Verify the current included allowance for the reviewed account.");

    return p;
  }

  poolRoute(sessionId: string): ProtectedPoolRoute | null {
    const thread = this.db
      .select()
      .from(threads)
      .where(eq(threads.id, sessionId))
      .get();

    if (
      !thread ||
      (thread.protectionDigest == null && thread.protectionScopeJson == null)
    )
      return null;

    const runs = this.db
      .select()
      .from(botReservations)
      .where(
        and(
          eq(botReservations.threadId, sessionId),
          isNull(botReservations.settledAt),
        ),
      )
      .all();

    const run = runs[0];

    const denied = {
      kind: "held" as const,
      reason: "Review the protected run and its included allowance.",
    };

    if (
      !run ||
      runs.length !== 1 ||
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      !run.deadline ||
      run.deadline <= this.clock() ||
      (run.state.phase !== "starting" && run.state.phase !== "running")
    )
      return denied;

    try {
      checkWorkAttempt(this.db, sessionId);
    } catch (error) {
      if (error instanceof ApiError) return denied;
      throw error;
    }

    const i = run.intent;
    const { route } = i;
    const grant = i.grants.find((g) => g.operation === "private.ask");

    if (
      !grant ||
      route.providerId !== "codex" ||
      thread.protectionDigest !== botDigest(threadScope(i)) ||
      thread.protectionScopeJson !== JSON.stringify(threadScope(i)) ||
      run.digest !== botDigest(i)
    )
      return denied;

    try {
      const current = this.policy(i, run.actor, run.budget.routeDigest);

      if (
        !current.confinement ||
        !current.transcriptFence ||
        (i.mode === "unattended" && !current.unattended)
      )
        return denied;

      return {
        kind: "included",
        requestId: run.id,
        sessionId,
        actorUserId: thread.ownerUserId,
        hostId: route.hostId,
        provider: "codex",
        model: route.model,
        accountId: route.accountId,
        accountRevision: route.accountRevision,
        accountIdentity: current.allowance.accountIdentity,
        upstream: current.allowance.upstream,
        grantRevision: grant.revision,
        allowanceId: route.allowanceId,
        routeId: route.routeId,
      };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;

      return { kind: "held", reason: error.message };
    }
  }

  usage(i: BotIntent, actor = "owner") {
    return this.db.transaction(
      (tx) => meters(tx, i, this.policy(i, actor), this.clock()).usage,
      { behavior: "immediate" },
    );
  }

  status(
    actor: string,
    projectId: string | null,
    requestId?: string,
  ): BotRunStatus[] {
    return this.db.transaction(
      (tx) => {
        const now = this.clock();

        const rows = tx
          .select()
          .from(botReservations)
          .where(
            and(
              eq(botReservations.actor, actor),
              requestId === undefined
                ? undefined
                : eq(botReservations.id, requestId),
            ),
          )
          .orderBy(desc(botReservations.reservedAt))
          .all();

        const result: BotRunStatus[] = [];
        const shown = new Set<string>();

        for (const row of rows) {
          const i = row.intent;
          const key = assignment(i);

          if (
            i.parentId !== null ||
            (projectId !== null && i.projectId !== projectId) ||
            shown.has(key)
          )
            continue;
          shown.add(key);

          const usage = meters(
            tx,
            { ...i, rootId: row.id },
            row.budget,
            now,
          ).usage;

          if (row.startedAt !== null)
            usage.elapsedMs = Math.max(
              0,
              (row.settledAt ?? now) - row.startedAt,
            );

          const {
            hostId,
            environment,
            model,
            providerId,
            permissionMode,
            reasoningLevel,
            tools,
          } = i.route;

          const routeState =
            row.threadId &&
            providerId === "codex" &&
            (row.state.phase === "running" || row.state.phase === "starting")
              ? this.poolRoute(row.threadId)
              : null;

          result.push({
            ...(routeState?.kind === "held" && {
              holdReason: routeState.reason,
            }),
            requestId: row.id,
            assignmentId: i.assignmentId,
            projectId: i.projectId,
            usage,
            state: row.state,
            lastContact: row.lastContact,
            route: {
              hostId,
              environment,
              model,
              providerId,
              permissionMode,
              reasoningLevel,
              tools,
            },
            mode: i.mode,
          });
        }

        return result;
      },
      { behavior: "immediate" },
    );
  }

  lookup(
    actor: string,
    intent: BotIntent,
    mode: "inspect" | "submit" = "submit",
  ) {
    if (intent.storeId !== readCoordinatorStoreId(this.db))
      hold("Coordinator store changed");

    const row = this.db
      .select()
      .from(botReservations)
      .where(eq(botReservations.operationKey, intent.operationKey))
      .get();

    if (!row || (mode === "inspect" && row.actor !== actor)) return null;

    if (row.actor !== actor || row.digest !== botDigest(intent))
      hold("Bot request conflicts with an existing operation");

    return receipt(row);
  }

  reserve(actor: string, intent: BotIntent) {
    return runImmediateTransactionWithBusyWait(this.db, 125, (tx) =>
      this.bind(tx, actor, intent),
    );
  }

  bind(tx: DbTransaction, actor: string, input: BotIntent, effect?: Effect) {
    const i = botIntentSchema.parse(input);
    const old = this.lookup(actor, i);

    if (old) {
      if (old.queuedMessageId !== (effect?.queuedMessageId ?? null))
        hold("Conflicting queue entry");

      return old;
    }

    if (i.purpose === "team-ask") {
      if (
        effect ||
        (i.kind !== "turn" && i.kind !== "child") ||
        (i.mode === "interactive"
          ? !!i.rule
          : i.kind !== "turn" ||
            !i.rule ||
            "team/" + i.rule.id !== i.operationKey ||
            i.rule.revision !== i.policyRevision) ||
        !/^team:[a-f0-9]{64}$/.test(i.audience) ||
        i.destination !== i.audience ||
        i.grants.length !== 1 ||
        i.grants[0]?.issuer !== "automations" ||
        i.grants[0].operation !==
          (i.mode === "unattended" ? "team.schedule" : "team.ask") ||
        i.grants[0].resourceId !== i.projectId ||
        i.route.environment !== "team:selected" ||
        i.route.providerId !== "codex" ||
        i.route.profileId !== null ||
        i.route.tools.length ||
        i.route.roots.length ||
        i.route.credentialRefs.length ||
        i.route.destinations.length
      )
        hold("Invalid team bot scope");
    } else if (
      (i.kind === "source" || i.kind === "check"
        ? "source-read"
        : i.kind === "text"
          ? "upkeep"
          : "private-ask") !== i.purpose
    )
      hold("Invalid bot purpose");

    if (
      i.kind === "check" &&
      (i.route.providerId !== "source" ||
        i.route.model !== "none" ||
        i.mode !== "unattended" ||
        effect)
    )
      hold("A check requires a model-free read.");

    if (i.kind === "text" && i.mode !== "unattended")
      hold("Review the background allowance for upkeep.");
    const now = this.clock();
    const policy = this.policy(i, actor);
    meters(tx, i, policy, now).check(actor, policy);

    if (policy.singleUse?.length) {
      const once = new Set(policy.singleUse);

      const used = tx
        .select({ intent: botReservations.intent })
        .from(botReservations)
        .where(eq(botReservations.workspaceId, i.workspaceId))
        .all();

      if (
        used.some((row) => row.intent.grants.some((g) => once.has(g.grantId)))
      )
        hold("This one-time grant is already reserved. Review a new grant.");
    }

    const digest = botDigest(i);
    const id = randomUUID();

    const scope = threadScope(i);

    const marker = {
      protectionScopeJson: JSON.stringify(scope),
      protectionDigest: botDigest(scope),
    };

    const bound = effect ? queueDigest(tx, effect, i) : null;

    if (effect) {
      const thread = tx
        .update(threads)
        .set(marker)
        .where(
          and(
            eq(threads.id, effect.threadId),
            or(
              isNull(threads.protectionDigest),
              eq(threads.protectionDigest, marker.protectionDigest),
            ),
          ),
        )
        .run();

      const queue = tx
        .update(queuedThreadMessages)
        .set({
          protectionScopeJson: JSON.stringify({ ...scope, id }),
          protectionDigest: digest,
          waitingOn: JSON.stringify({
            kind: "bot-policy",
            reason: "Waiting for protected dispatch",
          }),
        })
        .where(
          and(
            eq(queuedThreadMessages.id, effect.queuedMessageId),
            isNull(queuedThreadMessages.protectionDigest),
          ),
        )
        .run();

      if (thread.changes !== 1 || queue.changes !== 1)
        hold("Bot submission scope changed");
    }

    return receipt(
      tx
        .insert(botReservations)
        .values({
          id,
          workspaceId: i.workspaceId,
          operationKey: i.operationKey,
          actor,
          intent: i,
          budget: {
            zone: policy.zone,
            limits: limits(policy),
            routeDigest: routeDigest(policy),
          },
          digest,
          ...effect,
          queueDigest: bound,
          reservedAt: now,
          state: { phase: "queued" },
        })
        .returning()
        .get(),
    );
  }

  queuedIntent(id: string, actor: string) {
    const row = active(this.db, id);

    if (row.actor !== actor) hold("Unknown bot request");

    return row.state.phase === "queued" ? row.intent : null;
  }

  private prepareHandoff(
    tx: DbTransaction,
    row: Reservation,
    refusal?: string,
  ) {
    try {
      const { intent: i, threadId, queuedMessageId, id } = row;

      if (refusal) hold(refusal);

      if (
        readCoordinatorStoreId(tx) !== i.storeId ||
        row.digest !== botDigest(i)
      )
        hold("Invalid bot reservation");

      if ((threadId === null) !== (queuedMessageId === null))
        hold("Incomplete bot reservation");

      if (threadId && queuedMessageId) {
        checkWorkAttempt(this.db, threadId, tx);

        const thread = tx
          .select()
          .from(threads)
          .where(eq(threads.id, threadId))
          .get();

        const queued = tx
          .select()
          .from(queuedThreadMessages)
          .where(eq(queuedThreadMessages.id, queuedMessageId))
          .get();

        const scope = threadScope(i);

        if (
          !thread?.protectionDigest ||
          thread.protectionDigest !== botDigest(scope) ||
          thread.protectionScopeJson !== JSON.stringify(scope) ||
          queued?.protectionScopeJson !== JSON.stringify({ ...scope, id }) ||
          queued?.protectionDigest !== row.digest ||
          queueDigest(tx, { threadId, queuedMessageId }, i) !== row.queueDigest
        )
          hold("Queued bot request changed");
      }

      const now = this.clock();
      const policy = this.policy(i, row.actor, row.budget.routeDigest);

      const deadline = Math.min(
        row.deadline ?? Infinity,
        i.executionConfinement ? now + i.executionConfinement.wallMs : Infinity,
        meters(tx, i, policy, now, id).check(row.actor, policy),
      );

      if (now >= deadline) hold("Run time limit reached");

      return update(tx, row, {
        state: { phase: "starting" },
        handedAt: now,
        deadline,
      });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const reason = error.message.slice(0, 200);

      if (row.queuedMessageId)
        tx.update(queuedThreadMessages)
          .set({ waitingOn: JSON.stringify({ kind: "bot-policy", reason }) })
          .where(eq(queuedThreadMessages.id, row.queuedMessageId))
          .run();
      update(tx, row, {
        state: { phase: "waiting", reason },
        handedAt: null,
        deadline: null,
      });

      return null;
    }
  }

  handoff(
    id: string,
    send: (command: BotHostCommand) => void,
    actor?: string,
    refusal?: string,
  ) {
    const claimed = this.db.transaction(
      (tx) => {
        const row = active(tx, id);

        if (actor !== undefined && actor !== row.actor)
          hold("Unknown bot request");

        return (
          row.state.phase === "queued" &&
          this.prepareHandoff(tx, row, refusal) !== null
        );
      },
      { behavior: "immediate" },
    );

    if (claimed)
      this.db.transaction(
        (tx) => {
          const row = active(tx, id);

          if (row.state.phase !== "starting") return;
          const ready = this.prepareHandoff(tx, row);

          if (ready?.deadline == null) return;
          const { threadId, queuedMessageId, deadline } = ready;

          const queued = queuedMessageId
            ? tx
                .select({ content: queuedThreadMessages.content })
                .from(queuedThreadMessages)
                .where(eq(queuedThreadMessages.id, queuedMessageId))
                .get()
            : null;

          if (queuedMessageId && !queued) hold("Missing protected prompt");

          const dispatch = () =>
            send({
              id,
              intent: ready.intent,
              deadline,
              message:
                threadId && queuedMessageId && queued
                  ? { threadId, queuedMessageId, content: queued.content }
                  : null,
            });

          if (threadId) withWorkGate(this.db, threadId, dispatch);
          else dispatch();
        },
        { behavior: "immediate" },
      );

    return receipt(active(this.db, id));
  }

  recordHost(
    id: string,
    event: BotHostEvent,
    session: { hostId: string; instanceId: string },
    actor: string,
  ) {
    const row = active(this.db, id);

    if (
      row.actor !== actor ||
      row.handedAt === null ||
      row.intent.route.hostId !== session.hostId ||
      row.intent.route.hostIdentity !== session.instanceId
    )
      hold("Unexpected host receipt");

    return this.record(id, event);
  }

  cancel(id: string, actor: string) {
    return this.db.transaction(
      (tx) => {
        const row = active(tx, id);

        if (row.actor !== actor) hold("Unknown bot request");

        if (row.state.phase === "terminal") return receipt(row);

        if (row.handedAt !== null)
          hold("Request a stop and wait for confirmation.");

        return this.record(id, "unstarted");
      },
      { behavior: "immediate" },
    );
  }

  record(id: string, event: BotHostEvent) {
    return this.db.transaction(
      (tx) => {
        const row = active(tx, id);

        if (row.state.phase === "terminal") return receipt(row);
        const now = this.clock();

        if (row.queuedMessageId)
          tx.delete(queuedThreadMessages)
            .where(
              and(
                eq(queuedThreadMessages.id, row.queuedMessageId),
                eq(queuedThreadMessages.protectionDigest, row.digest),
              ),
            )
            .run();

        if (event === "unstarted") {
          if (row.startedAt !== null)
            hold("A started operation cannot be released");

          return receipt(
            update(tx, row, {
              state: { phase: "terminal", outcome: event },
              settledAt: now,
              lastContact: row.handedAt === null ? null : now,
            }),
          );
        }

        if (row.handedAt === null) hold("No command was handed off");
        currentWindow(tx, row.workspaceId, row.budget.zone, now);
        const startedAt = row.startedAt ?? row.handedAt;

        const answeredAt =
          ("answeredAt" in row.state ? row.state.answeredAt : undefined) ??
          (event === "answered" ? now : undefined);

        const answer = answeredAt === undefined ? {} : { answeredAt };

        const state: BotState =
          event === "started" || event === "answered"
            ? {
                phase: row.state.phase === "stopping" ? "stopping" : "running",
                ...answer,
              }
            : { phase: "terminal", outcome: event, ...answer };

        return receipt(
          update(tx, row, {
            state,
            startedAt,
            lastContact: now,
            settledAt: state.phase === "terminal" ? now : null,
          }),
        );
      },
      { behavior: "immediate" },
    );
  }

  pause(id: string, stop: (id: string) => void, actor?: string) {
    const commands = this.db.transaction(
      (tx) => {
        const target = active(tx, id);

        if (actor !== undefined && target.actor !== actor)
          hold("Unknown bot request");
        const key = assignment(target.intent);
        const now = this.clock();
        tx.insert(botPauses)
          .values({ assignmentKey: key, pausedAt: now })
          .onConflictDoNothing()
          .run();
        const commands: string[] = [];

        for (const row of tx
          .select()
          .from(botReservations)
          .where(
            and(
              eq(botReservations.workspaceId, target.workspaceId),
              isNull(botReservations.settledAt),
            ),
          )
          .all()) {
          if (assignment(row.intent) !== key || row.state.phase === "stopping")
            continue;

          if (row.handedAt === null) {
            update(tx, row, {
              state: { phase: "waiting", reason: "Assignment paused" },
            });

            if (row.queuedMessageId)
              tx.update(queuedThreadMessages)
                .set({
                  waitingOn: JSON.stringify({
                    kind: "bot-policy",
                    reason: "Assignment paused",
                  }),
                })
                .where(eq(queuedThreadMessages.id, row.queuedMessageId))
                .run();
          } else {
            update(tx, row, { state: { ...row.state, phase: "stopping" } });
            commands.push(row.id);
          }
        }

        return commands;
      },
      { behavior: "immediate" },
    );

    commands.forEach(stop);
  }

  resume(id: string, actor?: string) {
    return this.db.transaction(
      (tx) => {
        const row = active(tx, id);

        if (actor !== undefined && actor !== row.actor)
          hold("Unknown bot request");

        if (row.state.phase !== "waiting" && row.state.phase !== "terminal")
          return receipt(row);

        if (
          meters(tx, row.intent, row.budget, this.clock()).usage.paused &&
          tx
            .select()
            .from(botReservations)
            .where(
              and(
                eq(botReservations.workspaceId, row.workspaceId),
                isNull(botReservations.settledAt),
              ),
            )
            .all()
            .some(
              (other) =>
                assignment(other.intent) === assignment(row.intent) &&
                other.state.phase === "stopping",
            )
        )
          hold("Waiting for stop confirmation");
        this.policy(row.intent, row.actor, row.budget.routeDigest);
        tx.delete(botPauses)
          .where(eq(botPauses.assignmentKey, assignment(row.intent)))
          .run();

        if (row.state.phase === "terminal") return receipt(row);

        return receipt(update(tx, row, { state: { phase: "queued" } }));
      },
      { behavior: "immediate" },
    );
  }
}
