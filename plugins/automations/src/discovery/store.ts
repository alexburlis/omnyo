import type { ExperimentalPluginRpcHandlerContext as Caller } from "@omnyo/plugin-sdk";
import type { Db } from "../data.js";
import { z } from "zod";
import { requireOwner } from "./subscriptions.js";
import {
  digest,
  sourceKey,
  mandateSchema,
  nextChecks,
  referenceSchema,
  type Mandate,
} from "./policy.js";

export const discoveryMigration = `
  CREATE TABLE IF NOT EXISTS bot_mandates (
    id TEXT PRIMARY KEY, version INTEGER NOT NULL, revision INTEGER NOT NULL,
    state TEXT NOT NULL, next_at INTEGER, changed_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS bot_mandate_revisions (
    mandate TEXT NOT NULL, revision INTEGER NOT NULL, settings TEXT NOT NULL,
    accepted_at INTEGER NOT NULL, PRIMARY KEY (mandate,revision)
  );
  CREATE TABLE IF NOT EXISTS bot_discovery_sources (
    mandate TEXT NOT NULL, revision INTEGER NOT NULL, source TEXT NOT NULL,
    checkpoint TEXT NOT NULL, PRIMARY KEY(mandate,revision,source)
  );
  CREATE TABLE IF NOT EXISTS bot_discovery_runs (
    mandate TEXT NOT NULL, version INTEGER NOT NULL, receipt TEXT NOT NULL,
    started INTEGER NOT NULL, status TEXT NOT NULL, reads INTEGER DEFAULT 0, calls INTEGER DEFAULT 0, missing TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY(mandate,receipt)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS bot_discovery_running ON bot_discovery_runs(mandate) WHERE status='running';
  CREATE TABLE IF NOT EXISTS bot_discovery_findings (
    mandate TEXT NOT NULL, evidence TEXT NOT NULL, PRIMARY KEY(mandate,evidence)
  );
  CREATE TABLE IF NOT EXISTS bot_discovery_exploration (
    mandate TEXT NOT NULL, project TEXT NOT NULL, slot TEXT NOT NULL,
    fingerprint TEXT NOT NULL, question TEXT NOT NULL, disposition TEXT NOT NULL,
    PRIMARY KEY(mandate,project,slot)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS bot_discovery_explored ON bot_discovery_exploration(mandate,project,fingerprint) WHERE disposition<>'denied';
  CREATE TABLE IF NOT EXISTS bot_discovery_digest (
    mandate TEXT NOT NULL, version INTEGER NOT NULL, material TEXT NOT NULL,
    reference TEXT NOT NULL, urgent INTEGER NOT NULL, state TEXT NOT NULL, batch TEXT,
    PRIMARY KEY(mandate,material)
  );
  CREATE INDEX IF NOT EXISTS bot_discovery_pending ON bot_discovery_digest(mandate,version,state);
`;

const rowSchema = z.object({
  id: z.string(),
  version: z.number(),
  revision: z.number(),
  state: z.enum(["disabled", "active", "paused", "stopping"]),
  changedAt: z.number(),
  nextAt: z.number().nullable(),
  settings: z.string(),
});

export function getRule(db: Db, id: string) {
  const raw = db
    .prepare(`SELECT m.id,m.version,m.revision,m.state,m.next_at AS nextAt,m.changed_at AS changedAt,r.settings
    FROM bot_mandates m JOIN bot_mandate_revisions r ON m.id=r.mandate AND m.revision=r.revision WHERE m.id=?`)
    .get(id);

  if (!raw) return null;
  const { settings, ...row } = rowSchema.parse(raw);

  return { ...row, mandate: mandateSchema.parse(JSON.parse(settings)) };
}

export type Rule = NonNullable<ReturnType<typeof getRule>>;

export const checkpointSchema = z.object({
  after: z.string(),
  deadlines: z.array(referenceSchema).max(500),
  owned: z.array(referenceSchema).max(5),
  pending: z
    .object({
      upper: z.string(),
      page: z.string().nullable(),
      refs: z.array(referenceSchema),
    })
    .nullable(),
  retryAt: z.number(),
  coveredAt: z.number().nullable(),
});

export type Checkpoint = z.infer<typeof checkpointSchema>;

export function checkpoint(
  db: Db,
  rule: Rule,
  source: string,
  initial: string,
): Checkpoint {
  const row = db
    .prepare(
      "SELECT checkpoint FROM bot_discovery_sources WHERE mandate=? AND revision=? AND source=?",
    )
    .get(rule.id, rule.revision, source);

  return row
    ? checkpointSchema.parse(
        JSON.parse(z.object({ checkpoint: z.string() }).parse(row).checkpoint),
      )
    : {
        after: initial,
        deadlines: [],
        owned: [],
        pending: null,
        retryAt: 0,
        coveredAt: null,
      };
}

export function saveCheckpoint(
  db: Db,
  rule: Rule,
  source: string,
  value: Checkpoint,
) {
  db.prepare(`INSERT INTO bot_discovery_sources VALUES (?,?,?,?)
    ON CONFLICT(mandate,revision,source) DO UPDATE SET checkpoint=excluded.checkpoint`).run(
    rule.id,
    rule.revision,
    source,
    JSON.stringify(value),
  );
}

export interface Controls {
  now(): number;
  mayManage(caller: Caller, m: Mandate): boolean;
  included(m: Mandate): boolean;
  bind(rule: Rule, missed: "skip"): void;
  stop(id: string, version: number): Promise<"stopped" | "unknown">;
}

export type Change = "save" | "enable" | "replace" | "pause" | "stop";

function sameProfile(a: Mandate, b: Mandate) {
  return (
    a.workspaceId === b.workspaceId &&
    a.ownerId === b.ownerId &&
    a.botId === b.botId
  );
}

export function discoveryControls(db: Db, controls: Controls) {
  function review(ctx: Caller, id: string, change: Change, input: Mandate) {
    const now = controls.now();
    const m = mandateSchema.parse(input);
    requireOwner(ctx, m, now);
    const current = getRule(db, id);

    if (
      !controls.mayManage(ctx, m) ||
      (current &&
        (!sameProfile(current.mandate, m) ||
          !controls.mayManage(ctx, current.mandate)))
    )
      throw new Error("Check access to the selected bot.");

    if (
      (current === null) !== (change === "save") ||
      !id.trim() ||
      current?.state === "stopping" ||
      (current &&
        change !== "replace" &&
        digest(m) !== digest(current.mandate)) ||
      (change === "enable" && current?.state === "active") ||
      (change === "pause" && current?.state !== "active")
    )
      throw new Error("Refresh the current routine before continuing.");
    const dates = nextChecks(m, now);

    const enabling =
      change === "enable" ||
      (change === "replace" && current?.state === "active");

    if (enabling && m.sources.some((s) => s.expiresAt <= now))
      throw new Error("Renew source access first.");

    if (
      m.weekly &&
      (enabling || change === "save" || change === "replace") &&
      !controls.included(m)
    )
      throw new Error("Verify included capacity for this account.");
    const version = current?.version ?? 0;

    return {
      current,
      id,
      change,
      mandate: m,
      dates,
      version,
      reviewedAt: now,
      key: digest([id, change, m, dates, version]),
      weeklyKey: m.weekly
        ? digest([id, version, m.weekly, m.caps, dates])
        : null,
    };
  }

  async function settle(id: string, version: number) {
    const rule = getRule(db, id);

    if (rule?.state !== "stopping" || rule.version !== version)
      throw new Error("Check the latest stop request.");
    const receipt = await controls.stop(id, version);

    if (receipt === "stopped")
      db.transaction(() => {
        db.prepare(
          "UPDATE bot_discovery_runs SET status='stopped' WHERE mandate=? AND status='running' AND version<?",
        ).run(id, version);
        db.prepare(
          "UPDATE bot_mandates SET state='paused' WHERE id=? AND version=? AND state='stopping'",
        ).run(id, version);
      })();

    return receipt;
  }

  async function apply(
    ctx: Caller,
    proposal: ReturnType<typeof review>,
    confirmedWeekly: string | null = null,
  ) {
    const { id, change } = proposal;

    const updated = db
      .transaction(() => {
        const { current, mandate, dates, key, version, weeklyKey } = review(
          ctx,
          id,
          change,
          proposal.mandate,
        );

        const stopping = change === "pause" || change === "stop";

        if (
          key !== proposal.key ||
          (!stopping && weeklyKey !== confirmedWeekly)
        )
          throw new Error(
            "The review changed. Confirm the new dates and limits.",
          );

        if (
          change === "replace" &&
          current &&
          digest(current.mandate) === digest(mandate)
        )
          return current;

        if (
          !stopping &&
          db
            .prepare(
              "SELECT 1 FROM bot_discovery_runs WHERE mandate=? AND status='running'",
            )
            .get(id)
        )
          throw new Error("Wait for the current check or stop it first.");
        const changed = !current || digest(current.mandate) !== digest(mandate);
        const revision = (current?.revision ?? 0) + Number(changed);
        const now = controls.now();

        if (changed && current) {
          for (const source of mandate.sources) {
            const key = sourceKey(mandate, source);
            db.prepare(`INSERT INTO bot_discovery_sources SELECT mandate,?,source,checkpoint FROM bot_discovery_sources
            WHERE mandate=? AND revision=? AND source=?`).run(
              revision,
              id,
              current.revision,
              key,
            );
          }
        }

        if (changed)
          db.prepare("INSERT INTO bot_mandate_revisions VALUES(?,?,?,?)").run(
            id,
            revision,
            JSON.stringify(mandate),
            now,
          );

        const state = stopping
          ? "stopping"
          : change === "enable"
            ? "active"
            : (current?.state ?? "disabled");

        db.prepare(`INSERT INTO bot_mandates VALUES (?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET version=excluded.version,revision=excluded.revision,state=excluded.state,
        next_at=excluded.next_at,changed_at=excluded.changed_at`).run(
          id,
          version + 1,
          revision,
          state,
          state === "active" ? dates[0] : null,
          now,
        );
        db.prepare(
          "UPDATE bot_discovery_digest SET state='withdrawn' WHERE mandate=? AND state='pending'",
        ).run(id);
        const rule = getRule(db, id);

        if (!rule) throw new Error("Could not save this routine.");
        controls.bind(rule, "skip");

        return rule;
      })
      .immediate();

    if (updated.state === "stopping") await settle(id, updated.version);

    return getRule(db, id);
  }

  return { review, apply, settle };
}
