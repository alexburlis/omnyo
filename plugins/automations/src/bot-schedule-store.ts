import type { Db, AutomationRunRow } from "./data.js";
import {
  getAutomation,
  getRunningAutomationRun,
  reviewedAction,
  claimAutomationScheduledRun,
  closeAutomationRun,
  createManualRun,
} from "./data.js";
import {
  scheduleReview,
  type ScheduleReview,
  type ScheduleStatus,
} from "./bot-schedule-contract.js";
import { describeBotTime, nextBotTimes } from "./schedule-helpers.js";

import { scheduleDigest } from "./bot-schedule-delivery.js";

function storedReview(value: string) {
  const review = scheduleReview.parse(JSON.parse(value));
  const { revision, ...payload } = review;

  if (revision !== scheduleDigest(payload))
    throw new Error("The stored schedule has changed.");

  return review;
}

export const botScheduleMigration = `
ALTER TABLE automations ADD COLUMN bot_action TEXT;
ALTER TABLE automation_runs ADD COLUMN bot_action TEXT;
CREATE TABLE bot_schedules(
 automation_id TEXT PRIMARY KEY REFERENCES automations(id),
 revision TEXT NOT NULL UNIQUE, review TEXT NOT NULL, phase TEXT NOT NULL
);
CREATE TABLE bot_schedule_runs(
 run_id TEXT PRIMARY KEY REFERENCES automation_runs(id),automation_id TEXT NOT NULL,
 occurrence TEXT NOT NULL,revision TEXT NOT NULL,review TEXT NOT NULL,grant_revision INTEGER NOT NULL,
 phase TEXT NOT NULL,reason TEXT,admitted INTEGER,started INTEGER,receipt TEXT,receipt_digest TEXT,delivery_id TEXT,manifest TEXT,
 bypass INTEGER NOT NULL DEFAULT 0,UNIQUE(automation_id,occurrence)
);
CREATE TABLE bot_schedule_calls(
 operation_key TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES bot_schedule_runs(run_id),
 digest TEXT NOT NULL, intent TEXT, receipt TEXT UNIQUE, receipt_digest TEXT, result TEXT, cleanup_pending INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE bot_schedule_inbox(
 run_id TEXT PRIMARY KEY REFERENCES bot_schedule_runs(run_id), destination TEXT NOT NULL, receipt TEXT UNIQUE NOT NULL, result TEXT NOT NULL
);
CREATE TABLE bot_schedule_requests(
 request_id TEXT PRIMARY KEY, payload TEXT NOT NULL,run_id TEXT REFERENCES automation_runs(id)
);`;

type Phase = ScheduleStatus["phase"];

type SlotPhase =
  | "approval"
  | "ready"
  | "checking"
  | "checked"
  | "dispatching"
  | "running"
  | "delivering"
  | "skipped"
  | "failed"
  | "unmet"
  | "succeeded"
  | "silent";

export type Slot = {
  occurrence?: string;
  id: string;
  automationId: string;
  review: ScheduleReview;
  phase: SlotPhase;
  reason: string | null;
  intended: number;
  admitted: number | null;
  started: number | null;
  receipt: string | null;
  receiptDigest: string | null;
  bypass: number;
};

export function readRule(db: Db, id: string) {
  const revision = reviewedAction(db, id);

  if (!revision) return null;

  const row = db
    .prepare<[string, string], { review: string; phase: Phase }>(
      "SELECT review,phase FROM bot_schedules WHERE automation_id=? AND revision=?",
    )
    .get(id, revision);

  if (!row)
    throw new Error(
      "Missing reviewed schedule. Restore its policy before continuing.",
    );
  const review = storedReview(row.review);

  if (review.revision !== revision)
    throw new Error("Mismatched schedule revision.");

  return { phase: row.phase, review };
}

export function readSlot(db: Db, id: string): Slot {
  const row = db
    .prepare<
      [string],
      Omit<Slot, "review"> & { review: string; grantRevision: number }
    >(`SELECT s.run_id id,s.automation_id automationId,s.occurrence,s.review,s.grant_revision grantRevision,s.phase,s.reason,r.scheduled_for intended,s.admitted,s.started,s.receipt,s.receipt_digest receiptDigest,s.bypass
 FROM bot_schedule_runs s JOIN automation_runs r ON r.id=s.run_id AND r.automation_id=s.automation_id AND r.bot_action=s.revision WHERE s.run_id=?`)
    .get(id);

  if (!row) throw new Error("Missing protected occurrence.");
  const review = storedReview(row.review);

  if (
    review.revision !== reviewedAction(db, id, true) ||
    row.grantRevision !== review.access.grantRevision
  )
    throw new Error("Mismatched occurrence.");

  return { ...row, review };
}

export function scheduleView(db: Db, automationId: string): ScheduleStatus {
  const rule = readRule(db, automationId);
  const job = getAutomation(db, automationId);

  if (!rule || !job) throw new Error("Schedule unavailable.");

  const runs = db
    .prepare<[string, string], ScheduleStatus["runs"][number]>(
      `SELECT s.run_id id,s.phase,s.reason,r.scheduled_for intended,s.admitted,s.started,s.receipt,
      CASE WHEN s.phase='succeeded' THEN coalesce(i.result,s.manifest,(SELECT result FROM bot_schedule_calls c WHERE c.run_id=s.run_id AND c.result IS NOT NULL ORDER BY rowid DESC LIMIT 1)) END result, i.receipt delivered
      FROM bot_schedule_runs s LEFT JOIN bot_schedule_inbox i ON i.run_id=s.run_id JOIN automation_runs r ON r.id=s.run_id WHERE s.automation_id=? AND s.revision=? ORDER BY s.rowid DESC LIMIT 20`,
    )
    .all(automationId, rule.review.revision);

  return {
    automationId,
    ...rule,
    next:
      job.nextRunAt === null
        ? null
        : describeBotTime(job.nextRunAt, rule.review.draft.timezone),
    runs: runs.map((r) => ({ ...r, delivered: !!r.delivered })),
  };
}

export function advanceSlot(
  db: Db,
  slot: Slot,
  phase: SlotPhase,
  reason: string | null = null,
) {
  const change = db
    .prepare(
      "UPDATE bot_schedule_runs SET phase=?,reason=? WHERE run_id=? AND phase=?",
    )
    .run(phase, reason, slot.id, slot.phase);

  if (!change.changes) throw new Error("Occurrence already changed.");

  return readSlot(db, slot.id);
}

export function settleSlot(
  db: Db,
  slot: Slot,
  phase: "skipped" | "failed" | "unmet" | "succeeded" | "silent",
  reason: string,
  now: number,
) {
  db.transaction(() => {
    advanceSlot(db, slot, phase, reason);

    const closed = closeAutomationRun(db, {
      runId: slot.id,
      reviewedRevision: slot.review.revision,
      now,
      status:
        phase === "failed"
          ? "failed"
          : phase === "skipped" || phase === "unmet"
            ? "skipped"
            : "succeeded",
      error: phase === "failed" ? reason : null,
      skipReason: phase === "skipped" || phase === "unmet" ? reason : null,
      output: phase === "succeeded" || phase === "silent" ? reason : null,
    });

    if (!closed) throw new Error("Occurrence no longer active.");
    const job = getAutomation(db, slot.automationId);

    if (job && !job.enabled)
      db.prepare(
        "UPDATE bot_schedules SET phase=? WHERE revision=? AND phase IN ('active','paused')",
      ).run(
        job.triggerType === "once" ? "finished" : "paused",
        slot.review.revision,
      );
  })();
}

function saveSlot(
  db: Db,
  run: AutomationRunRow,
  review: ScheduleReview,
  occurrence: string,
  phase: SlotPhase,
  reason: string | null,
  bypass = false,
) {
  db.prepare("UPDATE automation_runs SET bot_action=? WHERE id=?").run(
    review.revision,
    run.id,
  );
  db.prepare(`INSERT INTO bot_schedule_runs(run_id,automation_id,occurrence,revision,review,grant_revision,phase,reason,admitted,bypass)
 VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    run.id,
    run.automationId,
    occurrence,
    review.revision,
    JSON.stringify(review),
    review.access.grantRevision,
    phase,
    reason,
    phase === "ready" ? run.startedAt : null,
    Number(bypass),
  );
}

export function claimBotSlot(
  db: Db,
  id: string,
  now: number,
  interval: number,
) {
  return db
    .transaction(() => {
      const job = getAutomation(db, id);
      const rule = readRule(db, id);

      if (!job || !rule || rule.phase !== "active") return null;
      const { review } = rule;
      const active = getRunningAutomationRun(db, id);

      if (active) {
        const slot = readSlot(db, active.id);

        if (slot.phase !== "approval") return active;

        if (
          now - slot.intended <= review.draft.maxAgeMs &&
          (job.nextRunAt === null || job.nextRunAt > now)
        )
          return active;
        settleSlot(
          db,
          slot,
          "skipped",
          "Expired or superseded while awaiting approval.",
          now,
        );
      }

      if (!job.enabled || job.nextRunAt === null || job.nextRunAt > now)
        return null;
      let at: number | null = job.nextRunAt;
      const { trigger, draft } = review;

      for (let i = 0; i < 256 && at !== null && at <= now; i++) {
        const next: number | null =
          trigger.triggerType === "once"
            ? null
            : nextBotTimes(trigger, at, 1)[0];

        const late = now - at > interval;

        const skip =
          next !== null && next <= now
            ? "Superseded by a newer check."
            : now - at > draft.maxAgeMs
              ? "This check expired."
              : late && draft.missed === "skip"
                ? "Skipped a missed check."
                : null;

        const ask = late && draft.missed === "ask";
        const occurrence = "at:" + at;

        const result = claimAutomationScheduledRun(db, {
          automationId: id,
          expectedNextRunAt: at,
          newNextRunAt: next,
          now,
          reviewedRevision: review.revision,
          skipReason: skip,
          persistClaim(run) {
            saveSlot(
              db,
              run,
              review,
              occurrence,
              skip ? "skipped" : ask ? "approval" : "ready",
              skip ??
                (ask ? "Approve this missed check before it expires." : null),
            );
          },
        });

        if (!result.advanced) return null;

        if (!skip) return result.run;

        if (next === null)
          db.prepare(
            "UPDATE bot_schedules SET phase='finished' WHERE revision=?",
          ).run(review.revision);
        at = next;
      }

      return null;
    })
    .immediate();
}

export function claimAgain(
  db: Db,
  id: string,
  review: ScheduleReview,
  requestId: string,
  bypass: boolean,
  now: number,
) {
  const occurrence = "again:" + requestId;

  const { run, deduped } = createManualRun(db, {
    automationId: id,
    reviewedRevision: review.revision,
    runMode: review.mode,
    idempotencyKey: occurrence,
    now,
    persistClaim(run) {
      saveSlot(db, run, review, occurrence, "ready", null, bypass);
    },
  });

  if (deduped) throw new Error("Wait for the current occurrence to finish.");

  return run;
}
