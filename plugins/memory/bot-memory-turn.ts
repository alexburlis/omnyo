import type Database from "better-sqlite3";
import { z } from "zod";
import type { MemoryAccess, BotMemoryStore } from "./bot-memory.js";
import { Knowledge, hash, requireMemory, stale } from "./bot-memory-data.js";

export const memoryTurnMigration = `
CREATE TABLE bot_learning_settings (
  scope TEXT PRIMARY KEY REFERENCES bot_scopes(scope),
  revision INTEGER NOT NULL, policy TEXT NOT NULL, actor TEXT NOT NULL
);
CREATE TABLE bot_turns (
  turn TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES bot_scopes(scope),
  request TEXT NOT NULL, thread TEXT NOT NULL, actor TEXT NOT NULL,
  origin TEXT NOT NULL, purpose TEXT NOT NULL, inputs TEXT NOT NULL,
  mode TEXT, omitted TEXT, elapsed REAL NOT NULL DEFAULT 0,
  incomplete INTEGER NOT NULL DEFAULT 0,
  UNIQUE(scope,turn)
);
CREATE TABLE bot_turn_reads (
  scope TEXT NOT NULL, turn TEXT NOT NULL, context TEXT NOT NULL,
  id TEXT NOT NULL, version INTEGER NOT NULL, batch TEXT NOT NULL,
  kind TEXT NOT NULL, reason TEXT NOT NULL, chars INTEGER NOT NULL, bytes INTEGER NOT NULL,
  sent INTEGER, feedback TEXT, result TEXT,
  PRIMARY KEY(scope,turn,id,version,kind),
  FOREIGN KEY(scope,turn) REFERENCES bot_turns(scope,turn),
  FOREIGN KEY(scope,id,version) REFERENCES bot_fact_versions(scope,id,version)
);
CREATE INDEX bot_context_members ON bot_turn_reads(context);
CREATE INDEX bot_version_usage ON bot_turn_reads(scope,id,version,sent);
CREATE TABLE bot_turn_proposals (
  scope TEXT NOT NULL, turn TEXT NOT NULL, observation TEXT NOT NULL,
  outcome TEXT, result TEXT, fact TEXT, receipt TEXT,
  PRIMARY KEY(scope,turn,observation),
  FOREIGN KEY(scope,turn) REFERENCES bot_turns(scope,turn)
);
CREATE INDEX bot_contested ON bot_turn_proposals(scope,fact,outcome);
`;

export const policy = z.strictObject({
  remember: z.boolean(),
  automatic: z.boolean(),
  recall: z.boolean(),
  reflection: z.boolean(),
});

export type LearningPolicy = z.infer<typeof policy>;

export interface Turn {
  access: MemoryAccess;
  requestId: string;
  turnId: string;
  threadId: string;
  contextId: string;
  origin: "private" | "shared" | "external" | "room" | "member";
  purpose: string;
  inputDigest: string;
  permitted: LearningPolicy;
}

export type Library = { db: Database.Database; store: BotMemoryStore };

export function learningDefaults(
  personal: boolean,
  allowed: LearningPolicy,
  existing?: LearningPolicy,
): LearningPolicy {
  return {
    remember: allowed.remember && (existing?.remember ?? true),
    automatic: allowed.automatic && (existing?.automatic ?? personal),
    recall: allowed.recall && (existing?.recall ?? true),
    reflection: allowed.reflection && (existing?.reflection ?? false),
  };
}

export function settings(k: Knowledge, allowed: LearningPolicy) {
  const row = k.db
    .prepare<[string], { revision: number; policy: string }>(
      "SELECT revision,policy FROM bot_learning_settings WHERE scope=?",
    )
    .get(k.scope);

  const permissions = policy.parse(allowed);
  const saved = row && policy.parse(JSON.parse(row.policy));

  return {
    revision: row?.revision ?? 0,
    effective: learningDefaults(
      k.access.automaticLearning === true,
      permissions,
      saved,
    ),
  };
}

export function saveSettings(
  db: Database.Database,
  admin: MemoryAccess,
  allowed: LearningPolicy,
  expected: number,
  values: LearningPolicy,
) {
  requireMemory(
    admin.authority === "admin" && admin.scope.audienceKind === "owner",
  );

  return db
    .transaction(() => {
      const k = new Knowledge(db, admin);
      k.init();
      requireMemory(settings(k, allowed).revision === expected, stale);
      const requested = policy.parse(values);
      const effective = learningDefaults(false, allowed, requested);
      requireMemory(
        hash(requested) === hash(effective),
        "Learning is restricted for this assignment.",
      );
      db.prepare(`INSERT INTO bot_learning_settings VALUES (?,?,?,?)
      ON CONFLICT(scope) DO UPDATE SET revision=excluded.revision, policy=excluded.policy,actor=excluded.actor`).run(
        k.scope,
        expected + 1,
        JSON.stringify(effective),
        k.actor,
      );
      requireMemory(admin.current());

      return settings(k, allowed);
    })
    .immediate();
}

export function inTurn<T>(
  library: Library,
  turn: Turn,
  run: (k: Knowledge, controls: LearningPolicy) => T,
) {
  const { db } = library;

  const {
    access,
    requestId,
    threadId,
    turnId,
    origin,
    purpose,
    inputDigest,
    contextId,
  } = turn;

  requireMemory(access.authority === "reader");

  return db
    .transaction(() => {
      const k = new Knowledge(db, access);

      const fields = [
        turnId,
        k.scope,
        requestId,
        threadId,
        k.actor,
        origin,
        purpose,
        inputDigest,
      ];

      requireMemory([contextId, ...fields].every((s) => s.trim().length > 0));
      k.init();
      db.prepare(`INSERT INTO bot_turns(turn,scope,request,thread,actor,origin,purpose,inputs)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(turn) DO NOTHING`).run(...fields);
      requireMemory(
        db
          .prepare(`SELECT 1 FROM bot_turns WHERE turn=? AND scope=? AND request=?
      AND thread=? AND actor=? AND origin=? AND purpose=? AND inputs=?`)
          .get(...fields),
        stale,
      );
      const result = run(k, settings(k, turn.permitted).effective);
      requireMemory(access.current());

      return result;
    })
    .immediate();
}

export function explicitAccess(
  library: Library,
  owner: MemoryAccess,
  allowed: LearningPolicy,
): MemoryAccess {
  requireMemory(
    (owner.authority === "admin" || owner.authority === "owner") &&
      owner.scope.audienceKind === "owner",
  );

  return {
    ...owner,
    current: () =>
      owner.current() &&
      settings(new Knowledge(library.db, owner), allowed).effective.remember,
  };
}
