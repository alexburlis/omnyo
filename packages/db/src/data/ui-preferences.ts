import { and, eq } from "drizzle-orm";
import type { DbConnection, DbQueryConnection } from "../connection.js";
import { uiPreferenceDefaults, userUiPreferences } from "../schema.js";

export const DEFAULT_UI_PREFERENCES_USER_ID = "local-owner";

export interface StoredUiPreference {
  key: string;
  revision: number;
  valueJson: string;
}

export type ReplaceUiPreferenceResult =
  | { outcome: "updated"; revision: number }
  | { outcome: "conflict"; revision: number };

export function listStoredUiPreferences(
  db: DbConnection,
  userId = DEFAULT_UI_PREFERENCES_USER_ID,
): StoredUiPreference[] {
  return db
    .select({
      key: userUiPreferences.key,
      revision: userUiPreferences.revision,
      valueJson: userUiPreferences.valueJson,
    })
    .from(userUiPreferences)
    .where(eq(userUiPreferences.userId, userId))
    .all();
}

export function listStoredUiPreferenceDefaults(
  db: DbConnection,
): { key: string; valueJson: string }[] {
  return db.select().from(uiPreferenceDefaults).all();
}

export function getStoredUiPreferenceDefault(
  db: DbConnection,
  key: string,
): string | undefined {
  return db
    .select({ valueJson: uiPreferenceDefaults.valueJson })
    .from(uiPreferenceDefaults)
    .where(eq(uiPreferenceDefaults.key, key))
    .get()?.valueJson;
}

function upsertStoredUiPreference(
  db: DbQueryConnection,
  args: { userId: string; key: string; revision: number; valueJson: string },
): void {
  const updatedAt = Date.now();
  db.insert(userUiPreferences)
    .values({
      userId: args.userId,
      key: args.key,
      revision: args.revision,
      updatedAt,
      valueJson: args.valueJson,
    })
    .onConflictDoUpdate({
      target: [userUiPreferences.userId, userUiPreferences.key],
      set: { revision: args.revision, updatedAt, valueJson: args.valueJson },
    })
    .run();
}

export function replaceStoredUiPreference(
  db: DbConnection,
  args: {
    userId?: string;
    expectedRevision: number;
    key: string;
    valueJson: string;
  },
): ReplaceUiPreferenceResult {
  const userId = args.userId ?? DEFAULT_UI_PREFERENCES_USER_ID;

  return db.transaction((tx) => {
    const current = tx
      .select({ revision: userUiPreferences.revision })
      .from(userUiPreferences)
      .where(
        and(
          eq(userUiPreferences.userId, userId),
          eq(userUiPreferences.key, args.key),
        ),
      )
      .get();

    const currentRevision = current?.revision ?? 0;

    if (currentRevision !== args.expectedRevision) {
      return { outcome: "conflict", revision: currentRevision };
    }

    const revision = currentRevision + 1;
    upsertStoredUiPreference(tx, {
      userId,
      key: args.key,
      revision,
      valueJson: args.valueJson,
    });

    return { outcome: "updated", revision };
  });
}

export function overwriteStoredUiPreference(
  db: DbConnection,
  args: { userId?: string; key: string; valueJson: string },
): { revision: number } {
  const userId = args.userId ?? DEFAULT_UI_PREFERENCES_USER_ID;

  return db.transaction((tx) => {
    const current = tx
      .select({ revision: userUiPreferences.revision })
      .from(userUiPreferences)
      .where(
        and(
          eq(userUiPreferences.userId, userId),
          eq(userUiPreferences.key, args.key),
        ),
      )
      .get();

    const revision = (current?.revision ?? 0) + 1;
    upsertStoredUiPreference(tx, {
      userId,
      key: args.key,
      revision,
      valueJson: args.valueJson,
    });

    return { revision };
  });
}
