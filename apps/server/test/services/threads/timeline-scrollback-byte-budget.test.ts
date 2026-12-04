import { expect, it } from "vitest";
import type { TimelinePaginationCursor, TimelineRow } from "@omnyo/server-contract";
import { buildThreadTimelineWithProfile } from "../../../src/services/threads/timeline.js";
import { setupTimelineTestDb } from "../../helpers/timeline-scenario.js";

function rowChildren(row: TimelineRow): readonly TimelineRow[] | null {
  if (row.kind === "turn") return row.children;

  if (row.kind === "work" && row.workKind === "delegation") {
    return row.childRows;
  }

  return null;
}

it.each(["flat", "collapse"] as const)(
  "keeps diagnostic payload reads bounded in a %s timeline",
  async (completedTurnDisplay) => {
    const { db, thread } = setupTimelineTestDb();

    try {
      const insert = db.$client.prepare(`
        INSERT INTO events (id, thread_id, sequence, scope_kind, turn_id, type, data, created_at, provider_thread_id)
        VALUES (?, ?, ?, 'turn', 'turn-diagnostics', ?, ?, ?, 'provider-diagnostics')
      `);

      const timestamp = Date.now();

      const put = (sequence: number, type: string, data: unknown) =>
        insert.run(
          `event-${sequence}`,
          thread.id,
          sequence,
          type,
          JSON.stringify(data),
          timestamp,
        );

      const diagnosticCount = 700;
      const payload = "x".repeat(16 * 1024);
      db.$client.transaction(() => {
        put(1, "turn/started", {});

        for (let seq = 2; seq < diagnosticCount + 2; seq += 1) {
          put(seq, "provider/unhandled", {
            providerId: "codex",
            rawType: "fixture/diagnostic",
            rawEvent: {
              jsonrpc: "2.0",
              method: "fixture/diagnostic",
              params: { seq, payload },
            },
          });
        }

        put(diagnosticCount + 2, "item/completed", {
          item: { type: "agentMessage", id: "answer", text: "Finished" },
        });
        put(diagnosticCount + 3, "turn/completed", { status: "completed" });
      })();

      const allRows: TimelineRow[] = [];
      let cursor: TimelinePaginationCursor | null = null;
      let largestRead = 0;

      for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
        const result = buildThreadTimelineWithProfile(db, thread, {
          completedTurnDisplay,
          compactionOfferEnabled: false,
          deferContent: true,
          eventBudget: 1_500,
          includeClearedContextHistory: false,
          includeDiagnosticOperations: true,
          includeNestedRows: true,
          maxInlineOutputChars: 8_192,
          maxSeq: diagnosticCount + 3,
          page:
            cursor === null
              ? { kind: "latest", segmentLimit: 20 }
              : {
                  kind: "older",
                  beforeCursor: cursor,
                  segmentLimit: 20,
                },
        });

        largestRead = Math.max(largestRead, result.profile.eventDataBytes);
        allRows.unshift(...result.response.rows);
        cursor = result.response.timelinePage.olderCursor;

        if (cursor === null) break;
      }

      expect(cursor).toBeNull();

      const leaves = (rows: readonly TimelineRow[]): TimelineRow[] =>
        rows.flatMap((row) => {
          const children = rowChildren(row);

          return children === null ? [row] : leaves(children);
        });

      const diagnostics = leaves(allRows).filter(
        (row) =>
          row.kind === "system" &&
          row.systemKind === "operation" &&
          row.operationKind === "provider-unhandled",
      );

      expect(diagnostics.map((row) => row.sourceSeqStart)).toEqual(
        Array.from({ length: diagnosticCount }, (_, index) => index + 2),
      );

      for (const row of diagnostics) {
        expect(row).toMatchObject({ detail: expect.stringContaining(payload) });
      }

      expect(
        leaves(allRows).filter((row) => row.kind === "conversation"),
      ).toEqual([expect.objectContaining({ text: "Finished" })]);

      if (completedTurnDisplay === "collapse") {
        const summaries = allRows.filter((row) => row.kind === "turn");
        expect(summaries.length).toBeGreaterThan(0);
        expect(
          summaries.every((row) => row.summaryCount === diagnosticCount),
        ).toBe(true);
      }

      expect(largestRead).toBeLessThan(6 * 1024 * 1024);
    } finally {
      db.$client.close();
    }
  },
);
