import { createHash, randomUUID } from "node:crypto";
import type {
  ExperimentalPluginRpcHandlerContext as Caller,
  PluginApi,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { Db } from "./data.js";
import {
  conditionRpc,
  conditionState,
  eventRpc,
  evidence,
  hold,
  level,
  policy,
  target,
  waitDecision,
  type ConditionState,
  type Decision,
  type Evidence,
  type Level,
  type Options,
  type Policy,
  type RuleInput,
  type RuleView,
  type Target,
} from "./bot-event-contract.js";

export const botEventMigration = `
CREATE TABLE bot_event_rules (
  key TEXT NOT NULL, revision INTEGER NOT NULL, policy TEXT NOT NULL,
  enabled INTEGER NOT NULL, enabled_at INTEGER NOT NULL, cursor TEXT, status TEXT NOT NULL,
  decision TEXT, PRIMARY KEY(key,revision)
);
CREATE UNIQUE INDEX bot_current_rule ON bot_event_rules(key) WHERE enabled=1;
CREATE TABLE bot_event_receipts (
  seq INTEGER PRIMARY KEY, receipt TEXT UNIQUE NOT NULL, request_id TEXT UNIQUE NOT NULL, key TEXT NOT NULL, revision INTEGER NOT NULL,
  action TEXT NOT NULL, digest TEXT NOT NULL, event TEXT NOT NULL, expires INTEGER NOT NULL,
  phase TEXT NOT NULL, detail TEXT NOT NULL, effect TEXT,
  FOREIGN KEY(key,revision) REFERENCES bot_event_rules(key,revision)
);
CREATE INDEX bot_event_queue ON bot_event_receipts(action,phase,seq);
CREATE INDEX bot_event_rule ON bot_event_receipts(key,revision,seq);
`;

const ruleRow = z.object({
  key: z.string(),
  revision: z.int(),
  policy: z.string().transform((s) => policy.parse(JSON.parse(s))),
  enabled: z.number().transform((n) => n === 1),
  enabled_at: z.int(),
  cursor: z.string().nullable(),
  status: z.string(),
  decision: z
    .string()
    .nullable()
    .transform((s) => (s === null ? null : waitDecision.parse(JSON.parse(s)))),
});

type Rule = z.infer<typeof ruleRow>;

const queuePhases = "'staged','accepting','ready','issuing','active'";

const receiptRow = z.object({
  receipt: z.string(),
  request_id: z.uuid(),
  key: z.string(),
  revision: z.int(),
  digest: z.string(),
  event: z.string().transform((s) => evidence.parse(JSON.parse(s))),
  expires: z.int(),
  phase: z.enum([
    "staged",
    "accepting",
    "ready",
    "issuing",
    "active",
    "done",
    "held",
    "expired",
    "closed",
    "failed",
  ]),
  detail: z.string(),
  effect: z.string().nullable(),
});

type Receipt = z.infer<typeof receiptRow>;

const RECEIPT_TRANSITIONS: Record<
  Receipt["phase"],
  readonly Receipt["phase"][]
> = {
  staged: ["accepting", "ready", "expired", "held", "failed", "done", "closed"],
  accepting: ["ready", "expired", "held", "closed"],
  ready: ["issuing", "expired", "held", "done", "closed"],
  issuing: ["active", "done", "held", "failed"],
  active: ["active", "done", "held", "failed"],
  done: [],
  held: [],
  expired: [],
  closed: [],
  failed: [],
};

const retireablePhases = (
  Object.entries(RECEIPT_TRANSITIONS) as [
    Receipt["phase"],
    readonly Receipt["phase"][],
  ][]
)
  .filter(([, next]) => next.includes("closed"))
  .map(([phase]) => `'${phase}'`)
  .join(",");

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function key(input: Target) {
  const { projectId, assignmentId, generation, triggerId } = input;

  return hash([projectId, assignmentId, generation, triggerId]);
}

function identity(e: Evidence) {
  return e.kind === "github"
    ? [
        e.kind,
        e.repositoryId,
        e.prNumber,
        e.provider,
        e.runId,
        e.checkId,
        e.attempt,
        e.head,
        e.revision,
      ]
    : [e.kind, e.organization, e.projectId, e.issueId, e.revision];
}

function matches(p: Policy, e: Evidence) {
  const f = p.filter;

  if (e.connection !== p.connection || e.accountRevision !== p.accountRevision)
    return false;

  if (f.kind === "github")
    return (
      e.kind === "github" &&
      e.repo === f.repo &&
      e.repositoryId === f.repositoryId &&
      e.prNumber === f.prNumber &&
      e.name === f.name &&
      (!f.provider || e.provider === f.provider) &&
      e.head === f.head &&
      e.ready &&
      ["failure", "timed_out"].includes(e.conclusion)
    );

  return (
    e.kind === "sentry" &&
    e.organization === f.organization &&
    e.projectId === f.projectId &&
    e.status === "unresolved"
  );
}

type Review =
  | { policy: Policy; reason: string | null }
  | { policy: null; reason: string };

type SentryIssue = {
  id: string;
  projectId: string;
  organization: string;
  status: string;
  substatus: string;
  lastSeen: string;
  level: string;
};

type Observation =
  | { kind: "complete"; events: Extract<Evidence, { kind: "github" }>[] }
  | {
      kind: "issues";
      issues: SentryIssue[];
      accountRevision: string;
      connection: string;
    }
  | { kind: "unavailable" | "incomplete" | "revoked" };

function normalizeIssues(
  read: Extract<Observation, { kind: "issues" }>,
): Evidence[] {
  return read.issues
    .map((issue) => ({
      kind: "sentry" as const,
      issueId: issue.id,
      organization: issue.organization,
      projectId: issue.projectId,
      accountRevision: read.accountRevision,
      connection: read.connection,
      occurredAt: Date.parse(issue.lastSeen),
      revision: JSON.stringify([issue.lastSeen, issue.substatus]),
      status: issue.status,
      substatus: issue.substatus,
      level: issue.level,
    }))
    .sort(
      (a, b) =>
        a.occurredAt - b.occurredAt || a.issueId.localeCompare(b.issueId),
    );
}

class EventConflict extends Error {}

type Check = "current" | "revoked" | "changed" | "unavailable";

export type Attempt = {
  reference: {
    kind: "private";
    assignmentId: string;
    generation: number;
    requestId: string;
  };
  policy: Policy;
  revision: number;
  event: Extract<Evidence, { kind: "github" }>;
  expiresAt: number;
  mode: "diagnose" | "fix";
  destination: string;
};

export type Effect =
  | { kind: "active" | "follow" }
  | { kind: "report"; reportId: string; summary?: string }
  | {
      kind: "patch";
      patchDigest: string;
      testReceipt: string;
      retained?: string;
    }
  | { kind: "failed" | "held"; reason: string }
  | { kind: "unknown" };

export type EventSponsor = {
  recover(): Promise<void>;
  submit(
    attempt: Attempt,
    start: (guard: () => boolean) => Promise<Effect>,
  ): Promise<Effect>;
  current(requestId: string): boolean;
  settled(requestId: string): Promise<void>;
};

export interface BotEventOwners {
  review(
    target: Target,
    principal: string,
    level: Level,
    revision: number,
    options?: Options,
  ): Review;
  readable(policy: Policy): boolean;
  observe(
    policy: Policy,
    cursor: string | null,
    wake?: string | null,
  ): Promise<Observation>;
  verify(policy: Policy, revision: number, event?: Evidence): Check;
  /** Serialize current() with the private claim, grant and budget check at final handoff. */
  start(attempt: Attempt, current: () => boolean): Promise<Effect>;
  /** Look up the original private attempt without issuing new work. */
  lookup(attempt: Attempt): Promise<Effect>;
}

type WaitEvent =
  | { kind: "tick" | "close" }
  | { kind: "accept"; receiptId: string; digest: string };

export type EventSources = {
  transition(
    binding: NonNullable<Policy["wait"]> & {
      projectId: string;
      principal: string;
      intent: string;
    },
    event: WaitEvent,
  ): Promise<Decision>;
  check(
    receipt: string,
    condition: NonNullable<Policy["condition"]>,
    expires: number,
  ): Promise<ConditionState>;
  wake(projectId: string): Promise<string | null>;
};

export function eventSources(api: PluginApi): EventSources {
  return {
    transition: (binding, event) =>
      api.sdk.plugins.callRpc({
        pluginId: "state-machines",
        method: "sm_bot_wait",
        input: { binding, event },
        outputSchema: waitDecision,
        signal: AbortSignal.timeout(10000),
      }),
    check: (receipt, condition, expires) =>
      api.sdk.plugins.callRpc({
        pluginId: "omnyo--wait-sources",
        method: "bot_condition",
        input: { receipt, condition, expires },
        outputSchema: conditionState,
        signal: AbortSignal.timeout(30000),
      }),
    wake: (projectId) =>
      api.sdk.plugins.callRpc({
        pluginId: "sentry",
        method: "bot_project_wake",
        input: { projectId },
        outputSchema: z.string().nullable(),
        signal: AbortSignal.timeout(10000),
      }),
  };
}

export function requireAdmin(caller: Caller, now: number) {
  const action:
    | (NonNullable<Caller["experimental_humanActionContext"]> & {
        ownerKey?: string;
      })
    | null
    | undefined = caller.experimental_humanActionContext;

  if (
    caller.experimental_signal.aborted ||
    caller.experimental_caller.kind !== "client" ||
    caller.callerSurface !== "app" ||
    caller.experimental_callerUser?.role !== "owner" ||
    !action?.ownerKey ||
    !action?.ownerAdminInteractive ||
    !action.ownerInteractive ||
    !(action.expiresAt > now)
  )
    throw new Error("Open this rule as an interactive owner admin.");

  return {
    principal: caller.experimental_callerUser.userId,
    workspaceId: action.ownerKey,
  };
}

type ConnectorRegistry = Pick<
  ReturnType<typeof import("./bot-connector-owner.js").createConnectorRegistry>,
  "reserve" | "current"
>;

export function createBotEvents(
  db: Db,
  owners: BotEventOwners,
  sources: EventSources,
  now: () => number = Date.now,
  connectors?: ConnectorRegistry,
) {
  let sponsor: EventSponsor | undefined;

  function rules(sql: string, ...args: unknown[]) {
    return z
      .array(ruleRow)
      .parse(
        db.prepare("SELECT * FROM bot_event_rules WHERE " + sql).all(...args),
      );
  }

  function latest(k: string) {
    return rules("key=? ORDER BY revision DESC LIMIT 1", k)[0];
  }

  function status(rule: Rule, text: string) {
    db.prepare(
      "UPDATE bot_event_rules SET status=? WHERE key=? AND revision=?",
    ).run(text, rule.key, rule.revision);
  }

  function retire(rule: Rule, reason: string) {
    db.prepare(
      "UPDATE bot_event_rules SET enabled=0,status=? WHERE key=? AND revision=?",
    ).run(reason, rule.key, rule.revision);
    db.prepare(
      `UPDATE bot_event_receipts SET phase='closed',detail=? WHERE key=? AND revision=? AND phase IN (${retireablePhases})`,
    ).run(reason, rule.key, rule.revision);
  }

  function view(
    input: Target,
    { principal, workspaceId }: ReturnType<typeof requireAdmin>,
    options?: Options,
  ): RuleView {
    const k = key(input);
    const latestRule = latest(k);

    if (
      latestRule &&
      (latestRule.policy.principal !== principal ||
        latestRule.policy.workspaceId !== workspaceId)
    )
      throw new Error("This rule belongs to another owner.");
    const revision = latestRule?.revision ?? 0;

    const choices = level.options.map((selected) => {
      let result: Review;

      try {
        result = owners.review(
          input,
          principal,
          selected,
          revision + 1,
          options ?? latestRule?.policy.options,
        );
      } catch {
        return {
          level: selected,
          digest: null,
          policy: null,
          reason: "Review unavailable. Check the source and grants.",
        };
      }

      if (!result.policy)
        return {
          level: selected,
          digest: null,
          policy: null,
          reason: result.reason,
        };
      const p = policy.parse(result.policy);

      if (
        p.principal !== principal ||
        p.workspaceId !== workspaceId ||
        key(p) !== k ||
        p.level !== selected
      )
        throw new Error("The review scope changed.");

      const reused =
        p.wait &&
        rules(
          "json_extract(policy,'$.wait.subscriptionId')=? AND json_extract(policy,'$.wait.epoch')=? LIMIT 1",
          p.wait.subscriptionId,
          p.wait.epoch,
        ).length > 0;

      const reason =
        hold(p) ??
        result.reason ??
        (reused ? "Select a new subscription to replace this wait." : null) ??
        (p.wait && p.wait.deadline > p.expiresAt
          ? "Choose a deadline within the reviewed access period."
          : null) ??
        (p.expiresAt <= now() || (p.wait && p.wait.deadline <= now())
          ? "Review a new deadline."
          : null);

      return {
        level: selected,
        digest:
          reason === null
            ? hash([revision + 1, latestRule?.enabled ?? false, p])
            : null,
        policy: p,
        reason,
      };
    });

    const readable = latestRule && owners.readable(latestRule.policy);

    const last = readable
      ? receipts(
          "key=? AND revision=? ORDER BY seq DESC LIMIT 1",
          k,
          revision,
        )[0]
      : undefined;

    return {
      target: input,
      revision,
      choices,
      effective: latestRule?.enabled && readable ? latestRule.policy : null,
      enabledAt: latestRule?.enabled ? latestRule.enabled_at : null,
      lastRevision: last?.event.revision ?? null,
      lastReceipt: last
        ? { id: last.receipt, detail: last.detail, event: last.event }
        : null,
      decision: readable ? latestRule.decision : null,
      status: !latestRule
        ? "Rule off"
        : readable
          ? latestRule.status
          : "Access changed. Review access or pause the rule.",
    };
  }

  function handle(input: RuleInput, caller: Caller) {
    const command = input.command;

    const scope = target.parse({
      projectId: input.projectId,
      assignmentId: input.assignmentId,
      generation: input.generation,
      triggerId: input.triggerId,
    });

    return db
      .transaction(() => {
        const admin = requireAdmin(caller, now());
        const k = key(scope);
        const old = latest(k);

        if (command.kind === "view") return view(scope, admin, input.options);

        if (
          command.revision !== (old?.revision ?? 0) ||
          (old &&
            (old.policy.principal !== admin.principal ||
              old.policy.workspaceId !== admin.workspaceId))
        )
          throw new Error("This rule changed. Review the current revision.");

        if (command.kind === "pause") {
          if (old?.enabled)
            retire(old, "Rule paused. Earlier results are preserved.");
        } else {
          const selected = view(scope, admin, input.options).choices.find(
            (option) => option.level === command.level,
          );

          if (
            !selected?.policy ||
            selected.reason !== null ||
            selected.digest !== command.digest
          )
            throw new Error(selected?.reason ?? "The reviewed scope changed.");
          const p = selected.policy;

          if (owners.verify(p, command.revision + 1) !== "current")
            throw new Error("Review access before enabling this rule.");
          const currentAdmin = requireAdmin(caller, now());

          if (
            currentAdmin.principal !== p.principal ||
            currentAdmin.workspaceId !== p.workspaceId
          )
            throw new Error("The review scope changed.");

          if (old?.enabled) retire(old, "Replaced by a newer review.");
          db.prepare(
            "INSERT INTO bot_event_rules(key,revision,policy,enabled,enabled_at,status) VALUES(?,?,?,1,?,?)",
          ).run(
            k,
            command.revision + 1,
            JSON.stringify(p),
            now(),
            "Waiting for a new matching event.",
          );
        }

        return view(scope, admin, input.options);
      })
      .immediate();
  }

  function receipts(sql: string, ...args: unknown[]) {
    return z
      .array(receiptRow)
      .parse(
        db
          .prepare("SELECT * FROM bot_event_receipts WHERE " + sql)
          .all(...args),
      );
  }

  function current(r: Rule) {
    const live = latest(r.key);

    return (
      live?.enabled === true &&
      live.revision === r.revision &&
      now() < r.policy.expiresAt
    );
  }

  function stage(rule: Rule, events: Evidence[], cursor: string | null) {
    return db
      .transaction(() => {
        if (
          !current(rule) ||
          latest(rule.key)?.cursor !== rule.cursor ||
          owners.verify(rule.policy, rule.revision) !== "current"
        )
          return;
        const p = rule.policy;

        for (const value of events) {
          const e = evidence.parse(value);

          if (
            e.accountRevision !== p.accountRevision ||
            e.connection !== p.connection
          )
            throw new Error("Source changed.");

          const receipt = hash([
            rule.key,
            p.accountRevision,
            p.connection,
            identity(e),
          ]);

          const digest = hash(e);
          const prior = receipts("receipt=?", receipt)[0];

          if (prior) {
            if (prior.digest !== digest) throw new EventConflict();
            continue;
          }

          if (
            !matches(p, e) ||
            e.occurredAt <= rule.enabled_at ||
            e.occurredAt > now()
          )
            continue;
          const expires = Math.min(p.expiresAt, e.occurredAt + p.maxAgeMs);
          const expired = now() >= expires;

          const save = () =>
            db
              .prepare(`INSERT INTO bot_event_receipts(receipt,request_id,key,revision,action,digest,event,expires,phase,detail)
          VALUES(?,?,?,?,?,?,?,?,?,?)`)
              .run(
                receipt,
                randomUUID(),
                rule.key,
                rule.revision,
                hash([p.assignmentId, p.generation, p.actionId]),
                digest,
                JSON.stringify(e),
                expires,
                expired ? "expired" : "staged",
                expired ? "The event expired." : "Waiting for admission.",
              );

          if (connectors && !expired && e.kind === "github") {
            if (owners.verify(p, rule.revision, e) !== "current")
              throw new Error("The verified event changed.");
            connectors.reserve(
              { policy: p, revision: rule.revision, event: e, receipt },
              save,
            );
          } else save();

          if (expired) status(rule, "The event expired.");

          if (e.kind === "github") cursor = e.revision;
        }

        if (cursor)
          db.prepare(
            "UPDATE bot_event_rules SET cursor=? WHERE key=? AND revision=?",
          ).run(cursor, rule.key, rule.revision);
      })
      .immediate();
  }

  function move(
    r: Rule,
    row: Receipt,
    phase: Receipt["phase"],
    detail: string,
    effect: Effect | null = null,
  ) {
    if (!RECEIPT_TRANSITIONS[row.phase].includes(phase)) {
      throw new Error(
        `Invalid bot event receipt transition: ${row.phase} -> ${phase}`,
      );
    }

    return db
      .transaction(() => {
        const changed = db
          .prepare(
            "UPDATE bot_event_receipts SET phase=?,detail=?,effect=? WHERE receipt=? AND phase=?",
          )
          .run(
            phase,
            detail,
            effect ? JSON.stringify(effect) : null,
            row.receipt,
            row.phase,
          ).changes;

        if (changed) status(r, detail);

        return changed === 1;
      })
      .immediate();
  }

  async function transition(r: Rule, event: WaitEvent) {
    const p = r.policy;

    if (!p.wait) throw new Error("This rule has no wait.");

    const result = await sources.transition(
      {
        ...p.wait,
        principal: p.principal,
        projectId: p.projectId,
        intent: hash([r.key, r.revision, p]),
      },
      event,
    );

    if (result.kind === "accepted") {
      const winner = receipts(
        "key=? AND revision=? AND receipt=?",
        r.key,
        r.revision,
        result.receiptId,
      )[0];

      if (
        !winner ||
        winner.phase === "staged" ||
        winner.digest !== result.digest ||
        result.at < winner.event.occurredAt ||
        result.at >= winner.expires ||
        result.at >= p.wait.deadline
      )
        throw new Error(
          "The subscription returned an inconsistent event receipt.",
        );
    } else if (result.kind === "expired" && result.at < p.wait.deadline)
      throw new Error("The subscription expired before its deadline.");

    if (result.kind !== "pending") {
      db.transaction(() => {
        const stored = db
          .prepare(
            "UPDATE bot_event_rules SET decision=? WHERE key=? AND revision=? AND decision IS NULL",
          )
          .run(JSON.stringify(result), r.key, r.revision);

        if (!stored.changes) {
          const existing = rules("key=? AND revision=?", r.key, r.revision)[0];

          if (!existing?.decision || hash(existing.decision) !== hash(result))
            throw new Error("The subscription winner changed.");

          return;
        }

        if (result.kind === "closed" || result.kind === "expired")
          retire(
            r,
            result.kind === "expired"
              ? "Deadline reached. No worker started."
              : "The subscription closed.",
          );
      }).immediate();
    }

    return result;
  }

  function eligible(rule: Rule, row: Receipt) {
    return (
      current(rule) &&
      now() < row.expires &&
      (!connectors ||
        connectors.current({
          policy: rule.policy,
          revision: rule.revision,
          event: row.event,
          receipt: row.receipt,
        })) &&
      owners.verify(rule.policy, rule.revision, row.event) === "current"
    );
  }

  function conditionExpires(rule: Rule, row: Receipt) {
    return Math.min(row.expires, rule.policy.wait?.deadline ?? row.expires);
  }

  function conditionAllowed(
    id: string,
    c: Policy["condition"],
    expires: number,
  ) {
    const row = receipts("receipt=? AND phase='staged'", id)[0];
    const r = row && latest(row.key);

    return !!(
      r &&
      r.revision === row.revision &&
      c &&
      hash(c) === hash(r.policy.condition) &&
      expires === conditionExpires(r, row) &&
      now() < expires &&
      eligible(r, row)
    );
  }

  async function admit(r: Rule, row: Receipt) {
    const p = r.policy;

    if (row.expires <= now())
      return move(r, row, "expired", "The event expired.");
    const check = owners.verify(p, r.revision, row.event);

    if (check === "unavailable") {
      status(r, "Source unavailable. Waiting for verification.");

      return false;
    }

    if (!current(r) || check !== "current")
      return move(
        r,
        row,
        "held",
        "The check or access changed. Review a new event.",
      );

    if (p.condition) {
      const expires = conditionExpires(r, row);

      if (now() >= expires)
        return move(r, row, "expired", "Condition expired.");
      let outcome: ConditionState;

      try {
        outcome = await sources.check(row.receipt, p.condition, expires);
      } catch {
        status(
          r,
          "Wait Sources unavailable. The condition has not been confirmed.",
        );

        return false;
      }

      if (outcome === "unavailable") {
        status(r, "Condition unavailable. Check the source or host.");

        return false;
      }

      if (outcome !== "met")
        return move(
          r,
          row,
          outcome === "expired"
            ? "expired"
            : outcome === "failed"
              ? "failed"
              : "done",
          outcome === "false"
            ? "Condition false. No work started."
            : outcome === "failed"
              ? "Condition failed. Review the check."
              : "Condition expired.",
        );
    }

    if (!eligible(r, row))
      return move(
        r,
        row,
        "held",
        "Access or evidence changed before acceptance.",
      );

    return move(r, row, p.wait ? "accepting" : "ready", "Event verified.");
  }

  async function accept(r: Rule, row: Receipt) {
    if (!eligible(r, row)) {
      if (row.expires <= now())
        return move(r, row, "expired", "The event expired.");

      if (owners.verify(r.policy, r.revision, row.event) === "unavailable") {
        status(r, "Source unavailable. Waiting to reconcile the event.");

        return false;
      }

      return move(r, row, "held", "The check or grant changed.");
    }

    const result = await transition(r, {
      kind: "accept",
      receiptId: row.receipt,
      digest: row.digest,
    });

    if (result.kind === "pending") {
      status(r, "Waiting for the original subscription receipt.");

      return false;
    }

    if (
      result.kind !== "accepted" ||
      result.receiptId !== row.receipt ||
      result.digest !== row.digest
    )
      return move(r, row, "closed", "Another event or the deadline won.");

    return move(r, row, "ready", "Event accepted.");
  }

  function attempt(r: Rule, row: Receipt): Attempt {
    const p = r.policy;

    if (
      row.event.kind !== "github" ||
      (p.level !== "investigate" && p.level !== "fix") ||
      hold(p)
    )
      throw new Error("No private attempt is authorized.");

    return {
      reference: {
        kind: "private",
        assignmentId: p.assignmentId,
        generation: p.generation,
        requestId: row.request_id,
      },
      policy: p,
      revision: r.revision,
      event: row.event,
      expiresAt: row.expires,
      mode: p.level === "fix" ? "fix" : "diagnose",
      destination: p.privateThreadId,
    };
  }

  function record(r: Rule, row: Receipt, result: Effect) {
    switch (result.kind) {
      case "unknown":
        status(
          r,
          "Worker outcome unknown. Reconcile this attempt before continuing.",
        );

        return;
      case "follow":
        move(
          r,
          row,
          "done",
          "An existing investigation owns this head.",
          result,
        );

        return;
      case "active":
        move(r, row, "active", "Private worker running.", result);

        return;
      case "report":
        if (r.policy.level !== "investigate" || !result.reportId)
          throw new Error("The requested private result was not confirmed.");
        move(
          r,
          row,
          "done",
          result.summary
            ? "Private report · " + result.summary
            : "Private report ready.",
          result,
        );

        return;
      case "patch":
        if (
          r.policy.level !== "fix" ||
          !result.testReceipt ||
          !/^[a-f0-9]{64}$/u.test(result.patchDigest)
        )
          throw new Error("A tested local patch was not confirmed.");
        move(
          r,
          row,
          "done",
          result.retained
            ? "Tested local patch · " +
                result.patchDigest +
                " · " +
                result.retained
            : "Tested local patch ready.",
          result,
        );

        return;
      case "held":
      case "failed":
        move(r, row, result.kind, result.reason, result);

        return;
    }
  }

  async function dispatch(r: Rule, row: Receipt) {
    const p = r.policy;

    const issued = db
      .transaction(() => {
        if (!eligible(r, row)) {
          move(
            r,
            row,
            row.expires <= now() ? "expired" : "held",
            "The event expired or its permission changed.",
          );

          return false;
        }

        if (p.level === "notify") {
          move(r, row, "done", "Private finding recorded. No model started.");

          return false;
        }

        return move(r, row, "issuing", "Awaiting the private worker receipt.");
      })
      .immediate();

    if (!issued) return;
    const issuing = { ...row, phase: "issuing" as const };

    try {
      const approved = attempt(r, row);

      const start = (guard: () => boolean) =>
        owners.start(approved, () => eligible(r, row) && guard());

      const effect = sponsor
        ? await sponsor.submit(approved, start)
        : await start(() => true);

      record(r, issuing, effect);
      await sponsor?.settled(row.request_id);
    } catch {
      record(r, issuing, { kind: "unknown" });
    }
  }

  async function deliver() {
    for (const row of receipts(
      "phase IN ('staged','accepting') ORDER BY seq",
    )) {
      const r = rules("key=? AND revision=?", row.key, row.revision)[0]!;

      if (!r.policy.wait) continue;

      try {
        if (
          r.decision &&
          (r.decision.kind !== "accepted" ||
            r.decision.receiptId !== row.receipt)
        ) {
          move(r, row, "closed", "Another event or the deadline won.");
          continue;
        }

        if (row.phase === "staged" && !(await admit(r, row))) continue;

        const matching = receipts(
          "receipt=? AND phase='accepting'",
          row.receipt,
        )[0];

        if (matching) await accept(r, matching);
      } catch {
        status(
          r,
          "State Machines unavailable. Waiting to reconcile the subscription.",
        );
      }
    }

    const heads = receipts(`seq IN (
      SELECT MIN(seq) FROM bot_event_receipts WHERE phase IN (${queuePhases}) GROUP BY action
    ) ORDER BY seq`);

    for (const row of heads) {
      const r = rules("key=? AND revision=?", row.key, row.revision)[0]!;

      try {
        if (row.phase === "issuing" || row.phase === "active") {
          record(r, row, await owners.lookup(attempt(r, row)));
          await sponsor?.settled(row.request_id);
          continue;
        }

        if (row.phase === "staged" && (r.policy.wait || !(await admit(r, row))))
          continue;
        const ready = receipts("receipt=? AND phase='ready'", row.receipt)[0];

        if (ready) await dispatch(r, ready);
      } catch {
        status(
          r,
          row.phase === "issuing" || row.phase === "active"
            ? "Worker outcome unknown. Check the original attempt."
            : "Event source unavailable. The receipt is saved.",
        );
      }
    }
  }

  async function collect(r: Rule) {
    const p = r.policy;

    // INVARIANT: an elapsed rule must not close a simultaneous or earlier machine deadline.
    if (
      !r.decision &&
      p.wait &&
      p.wait.deadline <= p.expiresAt &&
      now() >= p.expiresAt
    )
      return;
    const check = owners.verify(p, r.revision);

    if (!current(r) || check === "revoked" || check === "changed") {
      db.transaction(() =>
        retire(r, "Rule expired or access changed. Review a new rule."),
      ).immediate();

      return;
    }

    if (check === "unavailable") {
      status(r, "Source unavailable. Check access.");

      return;
    }

    if (r.decision) return;

    const cursor =
      p.filter.kind === "sentry"
        ? await sources.wake(p.filter.projectId)
        : null;

    if (p.filter.kind === "sentry" && (!cursor || r.cursor === cursor)) return;

    if (!current(r) || owners.verify(p, r.revision) !== "current") return;
    const observation = await owners.observe(p, r.cursor, cursor);

    if (observation.kind === "revoked") {
      db.transaction(() => retire(r, "Source access was revoked.")).immediate();
    } else if (observation.kind === "issues" && p.filter.kind === "sentry") {
      stage(r, normalizeIssues(observation), cursor);
    } else if (observation.kind === "complete" && p.filter.kind === "github") {
      stage(r, observation.events, null);
    } else {
      status(
        r,
        observation.kind === "incomplete"
          ? "Incomplete check. Waiting for all results."
          : "Source unavailable. Check access.",
      );
    }
  }

  async function cycle() {
    for (const r of rules("enabled=1 ORDER BY rowid")) {
      try {
        await collect(r);
      } catch (error) {
        if (error instanceof EventConflict) {
          db.transaction(() =>
            retire(r, "Conflicting event content. Review the source."),
          ).immediate();
        } else {
          status(r, "Source unavailable. Check the connection.");
        }
      }
    }

    await deliver();
    await sponsor?.recover();

    for (const r of rules(
      "decision IS NULL AND json_type(policy,'$.wait')='object' ORDER BY rowid",
    )) {
      try {
        await transition(r, { kind: r.enabled ? "tick" : "close" });
      } catch {
        status(
          r,
          "State Machines unavailable. Waiting to reconcile the subscription.",
        );
      }
    }
  }

  interface PendingWake {
    run: () => Promise<void>;
    resolve: () => void;
    reject: (error: unknown) => void;
  }

  interface PendingSweepWaiter {
    resolve: () => void;
    reject: (error: unknown) => void;
  }

  type SweepCoordinatorState =
    | { kind: "idle" }
    | {
        kind: "sweeping";
        promise: Promise<void>;
        pendingWakes: PendingWake[];
      }
    | {
        kind: "waking";
        promise: Promise<void>;
        sweepWaiters: PendingSweepWaiter[];
        pendingWakes: PendingWake[];
      };

  let coordinator: SweepCoordinatorState = { kind: "idle" };

  function drainCoordinator(
    pendingWakes: PendingWake[],
    sweepWaiters: PendingSweepWaiter[],
  ): void {
    const nextWake = pendingWakes.shift();

    if (nextWake !== undefined) {
      startWake(nextWake, pendingWakes, sweepWaiters);

      return;
    }

    if (sweepWaiters.length > 0) {
      void startSweep(pendingWakes, sweepWaiters).catch(() => {});

      return;
    }

    coordinator = { kind: "idle" };
  }

  function startSweep(
    pendingWakes: PendingWake[],
    waiters: PendingSweepWaiter[],
  ): Promise<void> {
    const promise: Promise<void> = cycle().then(
      () => {
        if (
          coordinator.kind === "sweeping" &&
          coordinator.promise === promise
        ) {
          drainCoordinator(coordinator.pendingWakes, []);
        }

        for (const waiter of waiters) waiter.resolve();
      },
      (error: unknown) => {
        if (
          coordinator.kind === "sweeping" &&
          coordinator.promise === promise
        ) {
          drainCoordinator(coordinator.pendingWakes, []);
        }

        for (const waiter of waiters) waiter.reject(error);

        throw error;
      },
    );

    coordinator = { kind: "sweeping", promise, pendingWakes };

    return promise;
  }

  function startWake(
    wake: PendingWake,
    pendingWakes: PendingWake[],
    sweepWaiters: PendingSweepWaiter[],
  ): Promise<void> {
    const promise: Promise<void> = wake.run().then(
      () => {
        if (coordinator.kind === "waking" && coordinator.promise === promise) {
          drainCoordinator(coordinator.pendingWakes, coordinator.sweepWaiters);
        }

        wake.resolve();
      },
      (error: unknown) => {
        if (coordinator.kind === "waking" && coordinator.promise === promise) {
          drainCoordinator(coordinator.pendingWakes, coordinator.sweepWaiters);
        }

        wake.reject(error);
      },
    );

    coordinator = {
      kind: "waking",
      promise,
      sweepWaiters,
      pendingWakes,
    };

    return promise;
  }

  function sweep(): Promise<void> {
    if (coordinator.kind === "sweeping") {
      return coordinator.promise;
    }

    if (coordinator.kind === "waking") {
      return new Promise<void>((resolve, reject) => {
        if (coordinator.kind === "waking") {
          coordinator.sweepWaiters.push({ resolve, reject });
        }
      });
    }

    return startSweep([], []);
  }

  function currentAttempt(requestId: string) {
    const row = receipts(
      "request_id=? AND phase IN ('issuing','active')",
      requestId,
    )[0];

    const rule = row && latest(row.key);

    if (!row || !rule || rule.revision !== row.revision || !eligible(rule, row))
      return null;

    return sponsor && !sponsor.current(requestId) ? null : attempt(rule, row);
  }

  const luna = {
    async wake(
      ruleKey: string,
      revision: number,
      eventRevision: string,
      authorized: () => boolean,
      route: (id: string, start: () => Promise<void>) => Promise<void>,
    ) {
      if (!sponsor || !authorized()) return;

      async function review() {
        if (!sponsor || !authorized()) return;
        const r = latest(ruleKey);

        if (
          !r ||
          r.revision !== revision ||
          !current(r) ||
          r.policy.level !== "investigate" ||
          r.policy.filter.kind !== "github" ||
          r.policy.edit ||
          r.policy.wait ||
          r.policy.condition ||
          owners.verify(r.policy, revision) !== "current"
        )
          return;
        const evidence = await owners.observe(r.policy, r.cursor);

        if (evidence.kind !== "complete" || !authorized()) return;

        const found = evidence.events.filter(
          (e) => e.revision === eventRevision,
        );

        if (found.length !== 1) return;
        stage(r, found, null);

        const row = receipts(
          `key=? AND revision=? AND json_extract(event,'$.revision')=? AND phase IN ('staged','ready') AND seq IN (
          SELECT MIN(seq) FROM bot_event_receipts WHERE phase IN (${queuePhases}) GROUP BY action
        )`,
          r.key,
          r.revision,
          eventRevision,
        )[0];

        if (
          !row ||
          !authorized() ||
          (row.phase === "staged" && !(await admit(r, row)))
        )
          return;
        const ready = receipts("receipt=? AND phase='ready'", row.receipt)[0];

        if (ready && authorized())
          await route(ready.request_id, () => dispatch(r, ready));
      }

      if (coordinator.kind === "idle") {
        await new Promise<void>((resolve, reject) => {
          startWake({ run: review, resolve, reject }, [], []);
        });

        return;
      }

      await new Promise<void>((resolve, reject) => {
        if (coordinator.kind !== "idle") {
          coordinator.pendingWakes.push({ run: review, resolve, reject });
        }
      });
    },
    bind(next: EventSponsor) {
      if (sponsor) throw new Error("A Luna event owner is already registered.");
      sponsor = next;

      return () => {
        if (sponsor === next) sponsor = undefined;
      };
    },
    approved(ownerId: string, workspaceId: string, projectId: string) {
      return rules(
        "enabled=1 AND json_extract(policy,'$.principal')=? AND json_extract(policy,'$.workspaceId')=? AND json_extract(policy,'$.projectId')=? ORDER BY key",
        ownerId,
        workspaceId,
        projectId,
      ).filter(
        (r) =>
          r.policy.level === "investigate" &&
          r.policy.filter.kind === "github" &&
          !r.policy.edit &&
          !!r.policy.allowance &&
          current(r) &&
          owners.verify(r.policy, r.revision) === "current",
      );
    },
    read(requestId: string) {
      const row = receipts(
        "request_id=? AND phase IN ('issuing','active','done','held','failed')",
        requestId,
      )[0];

      const rule = row && latest(row.key);

      if (
        !rule ||
        !row ||
        row.revision !== rule.revision ||
        rule.policy.level !== "investigate" ||
        rule.policy.edit ||
        !eligible(rule, row)
      )
        return null;

      return {
        attempt: attempt(rule, row),
        phase: row.phase,
        effect: row.effect ? (JSON.parse(row.effect) as Effect) : null,
      };
    },
  };

  return {
    handle,
    sweep,
    conditionAllowed,
    currentAttempt,
    luna,
  };
}

export type BotEventOwnerFactory = (
  current: (requestId: string) => Attempt | null,
) => BotEventOwners;

export function registerBotEvents(
  api: PluginApi,
  db: Db,
  createOwners: BotEventOwnerFactory,
  runCondition: (
    receipt: string,
    target: string,
    verify: () => void,
  ) => Promise<ConditionState>,
  connectors?: ConnectorRegistry,
) {
  let current: ReturnType<typeof createBotEvents>["currentAttempt"] | undefined;

  const owners = createOwners((requestId) =>
    db.open && current ? current(requestId) : null,
  );

  const events = createBotEvents(
    db,
    owners,
    eventSources(api),
    Date.now,
    connectors,
  );

  api.rpc.register(
    eventRpc,
    {
      bot_event_rule(input, ctx) {
        return events.handle(input, ctx);
      },
    },
    { experimental_discoverable: false },
  );

  function requireWaitSources(ctx: Caller) {
    const caller = ctx.experimental_caller;

    if (
      caller.kind !== "plugin" ||
      caller.pluginId !== "omnyo--wait-sources" ||
      ctx.callerSurface !== "plugin" ||
      ctx.experimental_callerUser
    )
      throw new Error("Only Wait Sources can verify a condition.");
    ctx.experimental_signal.throwIfAborted();
  }

  api.rpc.register(
    conditionRpc,
    {
      bot_condition_current: ({ receipt, condition, expires }, ctx) => {
        requireWaitSources(ctx);

        return events.conditionAllowed(receipt, condition, expires);
      },
      bot_condition_run: async (request, ctx) => {
        requireWaitSources(ctx);
        const { receipt, condition: c, expires } = request;

        const verify = () => {
          ctx.experimental_signal.throwIfAborted();

          if (!events.conditionAllowed(receipt, c, expires))
            throw new Error("Review this condition again.");
        };

        verify();

        if (c.family !== "command") return "failed" as const;

        return runCondition(receipt, c.target, verify);
      },
    },
    { experimental_discoverable: false },
  );
  current = events.currentAttempt;

  return events;
}
