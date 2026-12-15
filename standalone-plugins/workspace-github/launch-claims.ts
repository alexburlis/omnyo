import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { z } from "zod";

export const launchMigrations = [
  `CREATE TABLE github_launch_claims (
    operation TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, intent TEXT NOT NULL,
    repo TEXT NOT NULL COLLATE NOCASE, repository_id INTEGER, pr_number INTEGER, head TEXT,
    event_key TEXT, source TEXT NOT NULL, purpose TEXT NOT NULL, project_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('reserved','uncertain','active','stopping','settled','declined')),
    machine_id TEXT, request_id TEXT, instance_id TEXT, home_id TEXT, run_id TEXT UNIQUE,
    accepted INTEGER NOT NULL DEFAULT 0,
    watcher_run TEXT UNIQUE, context_digest TEXT, event_payload TEXT,
    CHECK((repository_id IS NOT NULL AND pr_number IS NOT NULL AND head IS NOT NULL) OR event_key IS NOT NULL)
  )`,
  `CREATE UNIQUE INDEX github_launch_head ON github_launch_claims(repository_id,pr_number,head)
     WHERE state NOT IN ('settled','declined')`,
  `CREATE UNIQUE INDEX github_launch_event ON github_launch_claims(event_key)
     WHERE state NOT IN ('settled','declined')`,
  `CREATE UNIQUE INDEX github_launch_start ON github_launch_claims(machine_id,request_id)`,
];

const id = z.string().min(1).max(256);

const digest = z.string().regex(/^[a-f0-9]{64}$/);

export const headSchema = z.strictObject({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  repositoryId: z.int().positive(),
  prNumber: z.int().positive(),
  head: z.string().regex(/^[a-f0-9]{40}$/),
});

export type PullHead = z.infer<typeof headSchema>;

export const protectedReference = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("private"),
    assignmentId: id,
    generation: z.int().positive(),
    requestId: id,
  }),
  z.strictObject({
    kind: z.literal("work"),
    taskId: id,
    generation: z.int().positive(),
    attemptId: id,
  }),
]);

export const protectedCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("reserve"), reference: protectedReference }),
  z.strictObject({
    action: z.enum(["issue", "attach", "stop", "settle"]),
    reference: protectedReference,
    token: id,
  }),
]);

// Returned by the initiating plugin from its protected, persisted attempt. Never client input.
export const protectedIntent = headSchema.extend({
  ownerId: id,
  workspaceId: id,
  assignmentId: id,
  generation: z.int().positive(),
  watchId: id,
  epoch: z.int().positive(),
  revisions: z.array(digest).min(1).max(100),
  projectId: id,
  intentDigest: digest,
  destination: id,
  mode: z.enum(["diagnose", "fix"]),
  connection: z.enum(["personal", "app"]),
  evidence: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("eligible") }),
    z.strictObject({ kind: z.literal("accepted"), homeId: id.nullable() }),
    z.strictObject({ kind: z.literal("stop-requested") }),
    z.strictObject({ kind: z.enum(["settled", "verified-nonstart"]) }),
  ]),
});

const purpose = z.enum(["diagnose", "fix"]);

const source = z.enum(["auto", "automations", "tasks"]);

const phase = z.enum(["reserved", "uncertain", "active", "stopping", "settled", "declined"]);

const claimSchema = z.object({
  operation: id,
  token: id,
  intent: digest,
  repo: id,
  repository_id: z.number().nullable(),
  pr_number: z.number().nullable(),
  head: id.nullable(),
  event_key: z.string().nullable(),
  source,
  purpose,
  project_id: id,
  state: phase,
  machine_id: id.nullable(),
  request_id: id.nullable(),
  instance_id: id.nullable(),
  home_id: id.nullable(),
  run_id: id.nullable(),
  watcher_run: id.nullable(),
  context_digest: digest.nullable(),
  event_payload: z.string().nullable(),
});

export type Claim = z.infer<typeof claimSchema>;

export const launchViewSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("busy") }),
  z.strictObject({
    kind: z.literal("follow"),
    source,
    purpose,
    head: id,
    threadId: id,
    state: z.enum(["active", "stopping"]),
  }),
]);

export const protectedResult = z.union([
  launchViewSchema,
  z.strictObject({ kind: z.literal("reserved"), token: id }),
  z.strictObject({ kind: z.enum(["issued", "recorded", "consumed", "held"]) }),
]);

export function fingerprint(value: z.infer<ReturnType<typeof z.json>>) {
  return createHash("sha256")
    .update(
      JSON.stringify(value, (_key, v: z.infer<ReturnType<typeof z.json>>) => {
        if (!(v instanceof Object) || Array.isArray(v)) return v;

        return Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        );
      }),
    )
    .digest("hex");
}

type Reservation = {
  operation: string;
  intent: string;
  repo: string;
  target: PullHead | null;
  source: Claim["source"];
  purpose: Claim["purpose"];
  projectId: string;
  auto?: {
    eventKey: string;
    runId: string;
    watcherRun?: string;
    machineId?: string;
    requestId?: string;
    contextDigest: string;
    payload: string;
  };
};

export class LaunchClaims {
  constructor(private readonly db: Database.Database) {}

  private one(where: string, ...args: unknown[]) {
    const row = this.db.prepare(`SELECT * FROM github_launch_claims WHERE ${where}`).get(...args);

    return row ? claimSchema.parse(row) : null;
  }

  operation(key: string) {
    return this.one("operation=?", key);
  }
  worker(runId: string) {
    return this.one("run_id=?", runId);
  }
  watcher(runId: string) {
    return this.one("watcher_run=?", runId);
  }
  start(machineId: string, requestId: string) {
    return this.one("machine_id=? AND request_id=?", machineId, requestId);
  }
  current(repo: string, number: number, head: string) {
    return this.one(
      "repo=? AND pr_number=? AND head=? AND state NOT IN ('settled','declined')",
      repo,
      number,
      head,
    );
  }
  owner(target: PullHead) {
    return this.one(
      "repository_id=? AND pr_number=? AND head=? AND state NOT IN ('settled','declined')",
      target.repositoryId,
      target.prNumber,
      target.head,
    );
  }
  pending() {
    return z
      .array(claimSchema)
      .parse(
        this.db
          .prepare(
            "SELECT * FROM github_launch_claims WHERE source='auto' AND state NOT IN ('settled','declined') AND instance_id IS NOT NULL",
          )
          .all(),
      );
  }

  // Every losing operation gets a durable negative receipt. It cannot turn into a queued start.
  reserve(input: Reservation, legacyOverlap: boolean) {
    return this.db
      .transaction(() => {
        const prior = this.operation(input.operation);

        if (prior) {
          if (prior.intent !== input.intent)
            throw new Error("Launch intent changed. Review the current request.");

          return prior;
        }

        const { target, auto } = input;

        const conflict =
          legacyOverlap ||
          (target && this.owner(target)) ||
          (auto && this.one("event_key=? AND state NOT IN ('settled','declined')", auto.eventKey));

        this.db
          .prepare(`INSERT INTO github_launch_claims
        (operation,token,intent,repo,repository_id,pr_number,head,event_key,source,purpose,project_id,state,
        machine_id,request_id,run_id,watcher_run,context_digest,event_payload) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(
            input.operation,
            randomUUID(),
            input.intent,
            input.repo,
            target?.repositoryId ?? null,
            target?.prNumber ?? null,
            target?.head ?? null,
            auto?.eventKey ?? null,
            input.source,
            input.purpose,
            input.projectId,
            conflict ? "declined" : "reserved",
            auto?.machineId ?? null,
            auto?.requestId ?? null,
            auto?.runId ?? null,
            auto?.watcherRun ?? null,
            auto?.contextDigest ?? null,
            auto?.payload ?? null,
          );

        return this.operation(input.operation)!;
      })
      .immediate();
  }

  // Only this compare-and-set emits initial permission. An absent receipt is never proof of non-start.
  issue(claim: Claim, instanceId: string | null) {
    return (
      this.db
        .prepare(`UPDATE github_launch_claims SET state='uncertain',instance_id=?
      WHERE token=? AND operation=? AND intent=? AND state='reserved'`)
        .run(instanceId, claim.token, claim.operation, claim.intent).changes === 1
    );
  }
  attach(claim: Claim, instanceId: string | null, homeId: string | null) {
    return (
      this.db
        .prepare(`UPDATE github_launch_claims SET state=CASE WHEN state='stopping' THEN 'stopping' ELSE 'active' END,
      accepted=1, home_id=COALESCE(home_id,?) WHERE token=? AND instance_id IS ? AND (home_id IS NULL OR home_id IS ?)
      AND state IN ('uncertain','active','stopping')`)
        .run(homeId, claim.token, instanceId, homeId).changes === 1
    );
  }
  stop(claim: Claim) {
    this.db
      .prepare(
        "UPDATE github_launch_claims SET state='stopping' WHERE token=? AND state IN ('reserved','uncertain','active')",
      )
      .run(claim.token);
  }
  settle(claim: Claim, outcome: "settled" | "verified-nonstart" = "settled") {
    // A stop preserves acceptance, even for a worker without a home. A stale
    // non-start response must never release that worker's reservation.
    return (
      this.db
        .prepare(
          `UPDATE github_launch_claims SET state='settled' WHERE token=? AND state <> 'declined'
          AND (accepted=0 OR ?='settled')`,
        )
        .run(claim.token, outcome).changes === 1
    );
  }
}
