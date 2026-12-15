import type { PluginStorage } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  digest,
  id,
  reference,
  scope,
  status,
  type Installation,
  type Reference,
} from "./model.js";

const migration = `
CREATE TABLE IF NOT EXISTS linear_cursor(
  scope TEXT PRIMARY KEY, baseline INTEGER NOT NULL, through INTEGER NOT NULL, revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS linear_status(
  scope TEXT NOT NULL, issue TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL, assignee TEXT,
  PRIMARY KEY(scope,issue)
);
CREATE TABLE IF NOT EXISTS linear_removed(
  installation TEXT NOT NULL,issue TEXT NOT NULL,PRIMARY KEY(installation,issue)
);
CREATE TABLE IF NOT EXISTS linear_inbox(
  installation TEXT NOT NULL, delivery TEXT NOT NULL, digest TEXT NOT NULL,
  scope TEXT NOT NULL, observation TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','held','done')),
  PRIMARY KEY(installation,delivery)
);
CREATE INDEX IF NOT EXISTS linear_pending ON linear_inbox(scope,state);
CREATE TABLE IF NOT EXISTS linear_revisions(
  reference TEXT PRIMARY KEY, scope TEXT NOT NULL, observation TEXT NOT NULL,
  fingerprint TEXT NOT NULL, staged INTEGER NOT NULL DEFAULT 0
);
`;

const observation = z.object({
  ref: reference,
  actorId: id.nullable(),
  removed: z.boolean(),
  prior: status.optional(),
});

export type Observation = z.infer<typeof observation>;

export type Cursor = { baseline: number; through: number; revision: number };

type Db = ReturnType<PluginStorage["database"]>;

function installationKey(binding: Installation) {
  return digest(binding.organizationId, binding.installationId);
}

export class LinearStore {
  constructor(
    private readonly db: Db,
    migrate: PluginStorage["migrate"],
  ) {
    migrate(db, [migration]);
  }

  cursor(config: Installation) {
    return this.db
      .prepare<[string], Cursor>(
        "SELECT baseline,through,revision FROM linear_cursor WHERE scope=?",
      )
      .get(scope(config));
  }

  removed(config: Installation, issue: string) {
    return !!this.db
      .prepare("SELECT 1 FROM linear_removed WHERE installation=? AND issue=?")
      .get(installationKey(config), issue);
  }

  receive(config: Installation, delivery: string, hash: string, item: Observation) {
    const installation = installationKey(config);

    return this.db
      .transaction(() => {
        const inserted = this.db
          .prepare("INSERT INTO linear_inbox VALUES(?,?,?,?,?,'pending') ON CONFLICT DO NOTHING")
          .run(installation, delivery, hash, scope(config), JSON.stringify(item));

        if (inserted.changes === 1) {
          if (item.removed)
            this.db
              .prepare("INSERT OR IGNORE INTO linear_removed VALUES(?,?)")
              .run(installation, item.ref.issueId);

          return true;
        }

        const row = this.db
          .prepare<[string, string], { digest: string }>(
            "SELECT digest FROM linear_inbox WHERE installation=? AND delivery=?",
          )
          .get(installation, delivery);

        return row?.digest === hash;
      })
      .immediate();
  }

  advance(config: Installation, prior: Cursor | undefined, through: number, changes: Reference[]) {
    return this.db
      .transaction(() => {
        const latest = this.cursor(config);

        if (latest?.revision !== prior?.revision || through < (latest?.through ?? 0))
          throw new Error("Linear cursor changed");
        const binding = scope(config);

        const previous = this.db.prepare<[string, string, number], z.infer<typeof status>>(
          "SELECT state,assignee FROM linear_status WHERE scope=? AND issue=? AND at<?",
        );

        const snapshot = this.db.prepare(`INSERT INTO linear_status VALUES(?,?,?,?,?)
          ON CONFLICT(scope,issue) DO UPDATE SET at=excluded.at,state=excluded.state,assignee=excluded.assignee WHERE excluded.at>linear_status.at`);

        for (const ref of changes) {
          const at = Date.parse(ref.updatedAt);

          if (at > through) continue;
          const before = ref.status ? previous.get(binding, ref.issueId, at) : undefined;

          if (ref.status)
            snapshot.run(binding, ref.issueId, at, ref.status.state, ref.status.assignee);

          if (!prior || at <= prior.baseline) continue;
          const hash = digest(ref.type, ref.id, ref.issueId, ref.updatedAt);
          this.receive(config, "poll:" + hash, hash, {
            ref,
            actorId: null,
            removed: false,
            prior: before,
          });
        }

        this.db
          .prepare(`INSERT INTO linear_cursor VALUES(?,?,?,1)
        ON CONFLICT(scope) DO UPDATE SET through=excluded.through, revision=revision+1`)
          .run(scope(config), prior?.baseline ?? through, through);
      })
      .immediate();
  }

  pending(config: Installation) {
    return this.db
      .prepare<
        [string],
        { delivery: string; observation: string }
      >(`SELECT delivery,observation FROM linear_inbox
      WHERE scope=? AND state!='done' ORDER BY rowid`)
      .all(scope(config))
      .map((row) => ({
        delivery: row.delivery,
        ...observation.parse(JSON.parse(row.observation)),
      }));
  }

  settle(config: Installation, delivery: string, state: "done" | "held") {
    this.db
      .prepare("UPDATE linear_inbox SET state=? WHERE scope=? AND delivery=? AND state!='done'")
      .run(state, scope(config), delivery);
  }

  remember(config: Installation, key: string, ref: Reference, fingerprint: string) {
    this.db
      .prepare(
        "INSERT INTO linear_revisions(reference,scope,observation,fingerprint) VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
      )
      .run(key, scope(config), JSON.stringify(ref), fingerprint);

    return this.lookup(config, key);
  }

  lookup(config: Installation, key: string) {
    const row = this.db
      .prepare<[string, string], { observation: string; fingerprint: string; staged: number }>(
        "SELECT observation,fingerprint,staged FROM linear_revisions WHERE scope=? AND reference=?",
      )
      .get(scope(config), key);

    return row
      ? {
          ref: reference.parse(JSON.parse(row.observation)),
          fingerprint: row.fingerprint,
          staged: row.staged === 1,
        }
      : null;
  }

  staged(config: Installation, key: string) {
    this.db
      .prepare("UPDATE linear_revisions SET staged=1 WHERE scope=? AND reference=?")
      .run(scope(config), key);
  }
}
