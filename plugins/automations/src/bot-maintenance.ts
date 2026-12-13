import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { experimental_workflowModelV1 as workflow } from "@omnyo/plugin-sdk/workflow-model";
import { validateScheduleDefinition } from "./schedule-helpers.js";
import {
  closeAutomationRun,
  reviewedAction,
  type AutomationRunRow,
  getAutomation,
  getRunningAutomationRun,
  parseAutomationTrigger,
  type Db,
} from "./data.js";
import {
  digest,
  registerMaintenanceText,
  type MaintenanceText,
} from "./bot-maintenance-text.js";
import {
  candidates,
  factKey,
  issue,
  type Fact,
  type Finding,
  ranking,
  rankingCursor,
  selectPage,
  type Candidate,
  type Changes,
  type Page,
  type Suggestion,
} from "./bot-maintenance-proposals.js";

export type Action = Changes["action"];

export type Scope = {
  workspaceId: string;
  botId: string;
  projectId: string;
  assignmentId: string;
  generation: number;
  audience: string;
  membershipEpoch: number;
  permissionEpoch: number;
};

export const reviewed = z.strictObject({
  action: z.enum(["cleanup", "ranking"]),
  automationId: z.string().min(1),
  revision: z.string().min(1),
  account: workflow.maintenanceAccount,
  hostId: workflow.maintenanceInput.shape.hostId,
  model: workflow.maintenanceInput.shape.model,
  weekday: z.int().min(0).max(6),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  timezone: z.string().min(1),
});

export type Review = z.infer<typeof reviewed>;

export function weeklySchedule(input: Review) {
  const { weekday, time, timezone } = reviewed.parse(input);
  const [hour, minute] = time.split(":").map(Number);

  const schedule = {
    cron: [minute, hour, "*", "*", weekday].join(" "),
    timezone,
  };

  validateScheduleDefinition(schedule);

  return schedule;
}

export type Slot = {
  runId: string;
  scope: Scope;
  action: Action;
  revision: string;
  slotId: string;
};

export type Manifest = Slot & {
  review: Review;
  attemptId: string;
  page: Page;
};

type Block = "manual" | "paused" | "busy" | "quota" | "unavailable" | "revoked";

export interface MaintenanceOwners {
  read(slot: Slot, cursor: string | null): Promise<Changes | Block>;
  /** Read-only. Rechecked before sharing the prompt and before each account admission. */
  check(
    snapshot: Manifest,
    phase: "prepare" | "handoff" | "result" | "retain",
  ): Promise<boolean>;
  settle(
    attemptId: string,
    outcome: "unused" | "consumed" | "unresolved",
  ): Promise<void>;
  stage(
    snapshot: Manifest,
    changes: Candidate[],
    /** Check together with Memory's live source grants inside the candidate transaction. */
    current: () => boolean,
  ): Promise<"staged" | "suppressed" | "conflict">;
}

export type MaintenanceResolver = (
  automationId: string,
  action: Action,
  revision: string,
) => { scope: Scope; owners: MaintenanceOwners } | null;

export const maintenanceMigration = `
CREATE TABLE bot_upkeep_bindings(
  automation TEXT PRIMARY KEY, owner TEXT NOT NULL, binding TEXT NOT NULL,
  revision TEXT NOT NULL, policy TEXT NOT NULL
);
CREATE TABLE bot_maintenance_settings (
  scope TEXT NOT NULL, action TEXT NOT NULL, revision TEXT NOT NULL,
  automation_id TEXT UNIQUE, review TEXT, cursor TEXT, PRIMARY KEY(scope,action)
);
CREATE TABLE bot_maintenance_slots (
  attempt TEXT PRIMARY KEY, scope TEXT NOT NULL, action TEXT NOT NULL,
  slot TEXT NOT NULL, run_id TEXT NOT NULL UNIQUE, revision TEXT NOT NULL, status TEXT NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0, manifest TEXT, ordering TEXT, findings TEXT,
  UNIQUE(scope,action,slot)
);`;

export const status = z.enum([
  "checking",
  "prepared",
  "sent",
  "unresolved",
  "withdrawn",
  "invalid",
  "unavailable",
  "quota",
  "manual",
  "paused",
  "disabled",
  "busy",
  "revoked",
  "oversize",
  "unchanged",
  "review",
  "staged",
  "suppressed",
  "ranked",
  "no-change",
  "conflict",
]);

export type Status = z.infer<typeof status>;

export function scopeId(s: Scope) {
  return digest(
    JSON.stringify([
      s.workspaceId,
      s.botId,
      s.projectId,
      s.assignmentId,
      s.generation,
      s.audience,
      s.membershipEpoch,
      s.permissionEpoch,
    ]),
  );
}

const settings = z.object({
  revision: z.string(),
  review: z.string().nullable(),
  cursor: z.string().nullable(),
});

const receipt = z.object({
  status,
  consumed: z.number(),
  ordering: z.string().nullable(),
});

export class BotMaintenance {
  constructor(
    private db: Db,
    readonly text: MaintenanceText,
    private readonly resolve?: MaintenanceResolver,
  ) {}

  scheduled(automationId: string) {
    return this.db
      .prepare<
        [string],
        {
          scope: string;
          revision: string;
          action: Action;
          review: string | null;
        }
      >(
        "SELECT scope,action,revision,review FROM bot_maintenance_settings WHERE automation_id=?",
      )
      .get(automationId);
  }
  async claimed(run: AutomationRunRow, signal: AbortSignal) {
    const rule = this.scheduled(run.automationId);

    const marker = reviewedAction(this.db, run.id, true);

    if (
      !rule ||
      (marker !== null && marker !== "upkeep:" + rule.revision) ||
      marker !== reviewedAction(this.db, run.automationId)
    )
      throw new Error("Unverified maintenance schedule.");

    const owner =
      rule.review &&
      this.resolve?.(run.automationId, rule.action, rule.revision);

    const result =
      owner && scopeId(owner.scope) === rule.scope
        ? await this.run(
            {
              runId: run.id,
              scope: owner.scope,
              action: rule.action,
              revision: rule.revision,
              slotId: String(run.scheduledFor),
            },
            owner.owners,
            run.startedAt,
            signal,
          )
        : { status: rule.review ? "unavailable" : "disabled" };

    const complete = [
      "staged",
      "suppressed",
      "no-change",
      "ranked",
      "review",
    ].includes(result.status);

    closeAutomationRun(this.db, {
      runId: run.id,
      reviewedRevision: marker ?? undefined,
      now: Date.now(),
      status: complete ? "succeeded" : "skipped",
      skipReason: complete ? null : result.status,
    });
  }
  recoverInterrupted() {
    const rows = this.db
      .prepare<[], { id: string }>(
        "SELECT id FROM automation_runs WHERE status='running'",
      )
      .all();

    for (const { id } of rows) {
      const reviewedRevision = reviewedAction(this.db, id, true);

      if (reviewedRevision?.startsWith("upkeep:"))
        closeAutomationRun(this.db, {
          runId: id,
          reviewedRevision,
          status: "skipped",
          skipReason: "interrupted",
          now: Date.now(),
        });
    }

    this.db
      .prepare(`UPDATE bot_maintenance_slots
      SET status=CASE WHEN consumed=1 THEN 'unresolved' ELSE 'unavailable' END,
      manifest=NULL,findings=NULL WHERE status IN ('checking','prepared','sent')`)
      .run();
  }

  private settings(scope: string, action: Action) {
    return settings
      .optional()
      .parse(
        this.db
          .prepare(
            "SELECT revision, review, cursor FROM bot_maintenance_settings WHERE scope=? AND action=?",
          )
          .get(scope, action),
      );
  }

  configure(
    scope: Scope,
    action: Action,
    previous: string | null,
    revision: string,
    review: Review | null,
  ) {
    if (
      revision === previous ||
      (review && (review.action !== action || review.revision !== revision))
    )
      throw new Error("Review changed");

    if (review) weeklySchedule(review);
    const id = scopeId(scope);
    this.db.transaction(() => {
      if ((this.settings(id, action)?.revision ?? null) !== previous)
        throw new Error("Stale schedule");

      const updated = this.db
        .prepare(`INSERT INTO bot_maintenance_settings(scope,action,revision,review,automation_id)
        VALUES(?,?,?,?,?) ON CONFLICT(scope,action) DO UPDATE SET revision=excluded.revision,review=excluded.review,
        automation_id=COALESCE(automation_id,excluded.automation_id)
        WHERE automation_id IS NULL OR excluded.automation_id IS NULL OR automation_id=excluded.automation_id`)
        .run(
          id,
          action,
          revision,
          review && JSON.stringify(review),
          review?.automationId ?? null,
        );

      if (!updated.changes)
        throw new Error("Maintenance schedule identity changed.");
    })();
  }

  receipt(attempt: string) {
    return receipt.parse(
      this.db
        .prepare(
          "SELECT status, consumed, ordering FROM bot_maintenance_slots WHERE attempt=?",
        )
        .get(attempt),
    );
  }

  findings(scope: Scope, attempt: string, live: Fact[]): Finding[] {
    const raw = this.db
      .prepare(
        "SELECT findings FROM bot_maintenance_slots WHERE scope=? AND attempt=? AND action='cleanup'",
      )
      .pluck()
      .get(scopeId(scope), attempt);

    if (typeof raw !== "string") return [];
    const records = new Map(live.map((f) => [factKey(f), f.id]));

    return z
      .array(z.strictObject({ key: z.string(), issue }))
      .parse(JSON.parse(raw))
      .flatMap((item) => {
        const id = records.get(item.key);

        return id ? [{ id, issue: item.issue }] : [];
      });
  }

  order(scope: Scope, items: Suggestion[]) {
    const setting = this.settings(scopeId(scope), "ranking");

    if (!setting?.review) return { method: "deterministic", items } as const;
    const current = rankingCursor(items);

    const record = this.db
      .prepare(`SELECT ordering FROM bot_maintenance_slots
      WHERE scope=? AND action='ranking' AND status='ranked' AND manifest=? AND revision=?
      ORDER BY rowid DESC LIMIT 1`)
      .pluck()
      .get(scopeId(scope), current, setting.revision);

    if (typeof record !== "string")
      return { method: "deterministic", items } as const;
    const keys = z.array(z.string()).parse(JSON.parse(record));

    const sorted = keys.map((key) =>
      items.find((item) => digest(item.id) === key),
    );

    if (
      sorted.length !== items.length ||
      sorted.some((item) => !item) ||
      new Set(sorted).size !== items.length
    )
      throw new Error("Invalid stored order");

    return {
      method: "model",
      items: sorted.filter((item) => item !== undefined),
    } as const;
  }

  async run(
    slot: Slot,
    owners: MaintenanceOwners,
    now: number,
    signal: AbortSignal,
  ) {
    slot = structuredClone(slot);
    const scope = scopeId(slot.scope);
    const { action, revision, slotId } = slot;

    if (
      !this.db
        .prepare(
          "SELECT 1 FROM automation_runs WHERE id=? AND trigger='schedule' AND CAST(scheduled_for AS TEXT)=?",
        )
        .get(slot.runId, slotId)
    )
      throw new Error("Unverified maintenance schedule occurrence.");
    const attempt = digest(JSON.stringify([scope, action, slotId]));

    const claim = this.db
      .prepare(`INSERT INTO bot_maintenance_slots(attempt,scope,action,slot,run_id,revision,status)
      VALUES(?,?,?,?,?,?,'checking') ON CONFLICT(scope,action,slot) DO NOTHING`)
      .run(attempt, scope, action, slotId, slot.runId, revision);

    if (!claim.changes) return this.receipt(attempt);

    const finish = (state: Status, cursor?: string, order?: string[]) =>
      this.db.transaction(() => {
        if (cursor !== undefined) {
          const updated = this.db
            .prepare(`UPDATE bot_maintenance_settings SET cursor=?
          WHERE scope=? AND action=? AND revision=? AND review IS NOT NULL AND cursor IS ?`)
            .run(cursor, scope, action, revision, setting?.cursor ?? null);

          if (!updated.changes) state = "withdrawn";
        }

        this.db
          .prepare(`UPDATE bot_maintenance_slots SET status=?, ordering=?,
        findings=CASE WHEN ? IN ('withdrawn','revoked','unresolved') THEN NULL ELSE findings END,
        manifest=CASE WHEN ?='ranked' THEN ? ELSE NULL END WHERE attempt=?`)
          .run(
            state,
            state === "ranked" && order
              ? JSON.stringify(order.map(digest))
              : null,
            state,
            state,
            cursor ?? null,
            attempt,
          );

        return this.receipt(attempt);
      })();

    const setting = this.settings(scope, action);

    if (!setting?.review) return finish("disabled");

    if (setting.revision !== revision) return finish("revoked");
    const review = reviewed.parse(JSON.parse(setting.review));
    const schedule = weeklySchedule(review);

    const current = () => {
      const automation = getAutomation(this.db, review.automationId);
      const run = getRunningAutomationRun(this.db, review.automationId);

      const trigger =
        automation && parseAutomationTrigger(automation.triggerConfig);

      return (
        !signal.aborted &&
        this.settings(scope, action)?.revision === revision &&
        automation?.enabled === true &&
        automation.projectId === slot.scope.projectId &&
        trigger?.triggerType === "schedule" &&
        trigger.cron === schedule.cron &&
        trigger.timezone === schedule.timezone &&
        run?.id === slot.runId &&
        run.trigger === "schedule" &&
        String(run.scheduledFor) === slotId
      );
    };

    if (!current()) return finish("paused");

    const changes = await owners
      .read(structuredClone(slot), setting.cursor)
      .catch(() => "unavailable" as const);

    if (typeof changes === "string") return finish(changes);

    if (!current() || changes.action !== action) return finish("revoked");

    let page;

    try {
      page = selectPage(changes, setting.cursor, now);
    } catch {
      return finish("invalid");
    }

    if (typeof page === "string") return finish(page);
    const snapshot: Manifest = { ...slot, review, page, attemptId: attempt };

    if (page.action === "cleanup" && (page.findings.length || !page.prompt)) {
      if (
        !(await owners.check(structuredClone(snapshot), "retain")) ||
        !current()
      )
        return finish("revoked");
      const keys = new Map(page.facts.map((f) => [f.id, factKey(f)]));
      this.db
        .prepare("UPDATE bot_maintenance_slots SET findings=? WHERE attempt=?")
        .run(
          JSON.stringify(
            page.findings.map(({ id, issue }) => ({
              key: keys.get(id),
              issue,
            })),
          ),
          attempt,
        );

      if (!page.prompt) return finish("review");
    }

    const binding = digest(JSON.stringify(snapshot));

    const valid = async (phase: Parameters<MaintenanceOwners["check"]>[1]) =>
      current() &&
      (await owners.check(structuredClone(snapshot), phase)) &&
      current();

    let denied = false;

    const check = async (phase: "prepare" | "handoff" | "result") => {
      if (!(await valid(phase))) {
        denied = true;

        return false;
      }

      if (phase === "result") return this.receipt(attempt).status === "sent";
      const sent = phase === "handoff";

      return (
        this.db
          .prepare(`UPDATE bot_maintenance_slots SET status=?,consumed=?,manifest=?
        WHERE attempt=? AND status=?`)
          .run(
            sent ? "sent" : "prepared",
            Number(sent),
            binding,
            attempt,
            sent ? "prepared" : "checking",
          ).changes === 1
      );
    };

    try {
      if (!(await valid("prepare"))) return finish("revoked");

      const result = await this.text.complete(
        {
          hostId: review.hostId,
          model: review.model,
          prompt: page.prompt,
          attemptId: attempt,
          timeoutMs: 60_000,
          maxOutputBytes: 65_536,
          maintenance: {
            ...review.account,
            purpose: action,
            slotId,
            attemptId: attempt,
            manifestDigest: binding,
            promptDigest: digest(page.prompt),
          },
        },
        check,
        signal,
      );

      const sent = this.receipt(attempt).consumed === 1;

      if (!sent)
        return finish(
          denied || !current()
            ? "revoked"
            : !result.ok && result.code === "allowance_unavailable"
              ? "quota"
              : "unavailable",
        );

      if (denied || !(await valid("retain"))) return finish("withdrawn");

      if (!result.ok || result.attemptId !== attempt)
        return finish("unresolved");

      if (page.action === "ranking") {
        let order;

        try {
          order = ranking(page.suggestions, result.text);
        } catch {
          return finish("invalid");
        }

        return finish("ranked", page.cursor, order);
      }

      let proposals;

      try {
        proposals = candidates(page, attempt, result.text);
      } catch {
        return finish("invalid");
      }

      if (!proposals.length) return finish("no-change", page.cursor);

      const outcome = await owners.stage(
        structuredClone(snapshot),
        proposals,
        current,
      );

      if (!(await valid("retain"))) return finish("withdrawn");

      return outcome === "conflict"
        ? finish(outcome)
        : finish(outcome, page.cursor);
    } catch {
      return finish(
        this.receipt(attempt).consumed
          ? denied
            ? "withdrawn"
            : "unresolved"
          : denied
            ? "revoked"
            : "unavailable",
      );
    } finally {
      const row = this.receipt(attempt);
      await owners.settle(
        attempt,
        !row.consumed
          ? "unused"
          : row.status === "unresolved"
            ? "unresolved"
            : "consumed",
      );
    }
  }
}

export function registerBotMaintenance(
  api: PluginApi,
  db: Db,
  resolve?: MaintenanceResolver,
) {
  return new BotMaintenance(db, registerMaintenanceText(api), resolve);
}
