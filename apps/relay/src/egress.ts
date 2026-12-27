import type Database from "better-sqlite3";
import { z } from "zod";
import type {
  EgressCounter,
  EgressUsage,
  TrafficBreakdown,
} from "./contracts.js";

export const EGRESS_FLUSH_INTERVAL_MS = 60_000;

const storedRowSchema = z.object({
  user_id: z.string(),
  bytes: z.number().int().nonnegative(),
  breakdown: z
    .string()
    .transform((value) =>
      z
        .record(z.string(), z.number().int().nonnegative())
        .parse(JSON.parse(value)),
    ),
});

export function utcMonth(at: number): string {
  const date = new Date(at);

  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function nextUtcMonthStart(at: number): Date {
  const date = new Date(at);

  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}

export interface EgressCounterOptions {
  sqlite: Database.Database;
  capBytes: number;
  adminUserId?: string | null;
  now?: () => number;
}

export function createEgressCounter(
  options: EgressCounterOptions,
): EgressCounter {
  const { sqlite, capBytes } = options;
  const now = options.now ?? Date.now;

  if (!Number.isInteger(capBytes) || capBytes <= 0) {
    throw new Error("The egress cap must be a positive whole number of bytes");
  }

  const select = sqlite.prepare(
    "SELECT user_id, bytes, breakdown FROM relay_egress_month WHERE month = ?",
  );

  const upsert = sqlite.prepare(
    "INSERT INTO relay_egress_month (user_id, month, bytes, breakdown) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM user WHERE id = ?) ON CONFLICT (user_id, month) DO UPDATE SET bytes = excluded.bytes, breakdown = excluded.breakdown",
  );

  type Total = { bytes: number; breakdown: TrafficBreakdown };

  function load(month: string): Map<string, Total> {
    const rows = z.array(storedRowSchema).parse(select.all(month));

    return new Map(
      rows.map(({ user_id, bytes, breakdown }) => {
        const missing =
          bytes - Object.values(breakdown).reduce((a, b) => a + b, 0);

        if (missing > 0) breakdown.unknown = (breakdown.unknown ?? 0) + missing;

        return [user_id, { bytes, breakdown }];
      }),
    );
  }

  let month = utcMonth(now());
  let totals = load(month);
  let dirty = new Set<string>();

  const writeDirty = sqlite.transaction(
    (targetMonth: string, users: readonly string[]) => {
      for (const userId of users) {
        const total = totals.get(userId);

        if (total)
          upsert.run(
            userId,
            targetMonth,
            total.bytes,
            JSON.stringify(total.breakdown),
            userId,
          );
      }
    },
  );

  function flush(): void {
    if (dirty.size === 0) return;
    const users = [...dirty];
    writeDirty(month, users);
    dirty = new Set();
  }

  function current(): number {
    const at = now();
    const next = utcMonth(at);

    if (next !== month) {
      flush();
      totals = load(next);
      month = next;
    }

    return at;
  }

  function limitFor(userId: string): number {
    return userId === options.adminUserId ? 1_000_000_000_000 : capBytes;
  }

  function usage(userId: string): EgressUsage {
    const at = current();
    const total = totals.get(userId);

    return {
      userId,
      month,
      bytes: total?.bytes ?? 0,
      breakdown: { ...total?.breakdown },
      capBytes: limitFor(userId),
      resetsAt: nextUtcMonthStart(at),
    };
  }

  return {
    add(userId, bytes, bucket = "unknown") {
      if (!Number.isInteger(bytes) || bytes < 0) {
        throw new Error("Egress byte counts must be non-negative integers");
      }

      if (bytes === 0) return;
      current();

      const total: Total = totals.get(userId) ?? { bytes: 0, breakdown: {} };

      total.bytes += bytes;
      total.breakdown[bucket] = (total.breakdown[bucket] ?? 0) + bytes;
      totals.set(userId, total);
      dirty.add(userId);
    },
    isOverCap(userId) {
      current();

      return (totals.get(userId)?.bytes ?? 0) > limitFor(userId);
    },
    usage,
    flush() {
      current();
      flush();
    },
  };
}
