import { createHash } from "node:crypto";
import type { Db } from "./data.js";
import type { Card } from "./bot-suggestion-contract.js";

const day = 86_400_000;

export const suggestionMigration = `
CREATE TABLE bot_suggestions (
  key TEXT PRIMARY KEY, digest TEXT NOT NULL, revision INTEGER NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE bot_suggestion_dismissals (
  key TEXT NOT NULL, digest TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY(key,digest)
);
`;

export function hash(...values: unknown[]) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

export function changed(): never {
  throw new Error("Evidence or access changed. Refresh suggestions.");
}

export function suggestionStore(db: Db) {
  const upsert = db.prepare<
    [string, string, number],
    { revision: number; expires: number }
  >(`
    INSERT INTO bot_suggestions(key,digest,revision,expires) VALUES (?,?,1,?)
    ON CONFLICT(key) DO UPDATE SET
      revision=revision+(digest<>excluded.digest),
      expires=CASE WHEN digest=excluded.digest THEN expires ELSE excluded.expires END,
      digest=excluded.digest RETURNING revision,expires`);

  const suppression = db.prepare<[string, string], { until: number }>(`
    SELECT until FROM bot_suggestion_dismissals WHERE key=? AND digest=?`);

  return {
    observe(key: string, digest: string, now: number) {
      const row = upsert.get(key, digest, now + 3 * day) ?? changed();
      const last = suppression.get(key, digest);

      if (last && last.until > now) return null;

      if (last && last.until >= row.expires) {
        db.prepare(
          "UPDATE bot_suggestions SET expires=?, revision=revision+1 WHERE key=?",
        ).run(now + 3 * day, key);
        row.expires = now + 3 * day;
        row.revision++;
      }

      if (row.expires <= now) return null;

      return row;
    },
    dismiss(pin: Card["pin"], now: number) {
      const result = db
        .prepare(`INSERT INTO bot_suggestion_dismissals(key,digest,until)
        SELECT key,digest,? FROM bot_suggestions WHERE key=? AND revision=? AND expires>?
        ON CONFLICT(key,digest) DO UPDATE SET until=excluded.until`)
        .run(now + 30 * day, pin.key, pin.revision, now);

      if (!result.changes) changed();
    },
    current(pin: Card["pin"], digest: string, now: number) {
      return (
        !!db
          .prepare(
            "SELECT 1 FROM bot_suggestions WHERE key=? AND revision=? AND digest=? AND expires>?",
          )
          .get(pin.key, pin.revision, digest, now) &&
        (suppression.get(pin.key, digest)?.until ?? 0) <= now
      );
    },
  };
}
