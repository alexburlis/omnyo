import { turnScope } from "@omnyo/domain";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  copyStoredThreadEventsInTransaction,
  listStoredEventRows,
} from "../../src/data/events.js";
import type { InsertEventInput } from "../../src/data/events.js";
import { insertThreadEvents } from "../helpers/event-fixtures.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import {
  canHydrateRetainedEventOutputRowsWithinDataByteLimit,
  deleteArchivedRetainedEventOutputs,
  deleteExpiredRetainedEventOutputs,
  hydrateRetainedEventOutputRows,
  hydrateRetainedEventOutputRowsWithinDataByteLimit,
} from "../../src/data/retained-event-outputs.js";
import {
  ARCHIVED_EVENT_OUTPUT_RETENTION_MS,
  COMPLETED_EVENT_OUTPUT_RETAINED_HEAD_CHARS,
  COMPLETED_EVENT_OUTPUT_RETAINED_TAIL_CHARS,
  COMPLETED_EVENT_OUTPUT_RETENTION_MS,
  COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS,
} from "../../src/retained-event-output.js";
import { retainedEventOutputs, threads } from "../../src/schema.js";
import { createThread } from "../../src/data/threads.js";
import { noopNotifier } from "../../src/notifier.js";
import { createMigratedConnection } from "../helpers/migrated-connection.js";
import type {
  CreateConnectionOptions,
  SlowDbQueryLogFields,
} from "../../src/connection.js";

function setup(options: CreateConnectionOptions = {}) {
  const db = createMigratedConnection(options);

  const host = upsertHost(db, noopNotifier, {
    name: "retained-output-host",
  });

  const { project } = createProject(db, noopNotifier, {
    name: "retained-output-project",
    source: {
      type: "local_path",
      hostId: host.id,
      path: "/tmp/retained-output",
    },
  });

  const source = createThread(db, noopNotifier, {
    projectId: project.id,
    providerId: "codex",
  });

  const target = createThread(db, noopNotifier, {
    projectId: project.id,
    providerId: "codex",
  });

  return { db, source, target };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOutput(data: string, path: string): string {
  const parsed: unknown = JSON.parse(data);

  if (!isRecord(parsed) || !isRecord(parsed.item)) {
    throw new Error(`Expected string output at ${path}`);
  }

  const output = parsed.item[path];

  if (typeof output !== "string") {
    throw new Error(`Expected string output at ${path}`);
  }

  return output;
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);

      if (next < 0xdc00 || next > 0xdfff) {
        return true;
      }

      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }

  return false;
}

function insertTurnStartedEvents(
  db: ReturnType<typeof setup>["db"],
  args: { count: number; createdAt: number; threadId: string },
): void {
  insertThreadEvents(
    db,
    Array.from({ length: args.count }, (_, index) => ({
      createdAt: args.createdAt,
      data: JSON.stringify({ text: `message ${index}` }),
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      scope: turnScope("turn-small"),
      sequence: index + 1,
      threadId: args.threadId,
      type: "turn/started" as const,
    })),
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("retained completed-event outputs", () => {
  it("stores new image generation results in the authoritative sidecar", () => {
    const now = 1_800_000_000_000;
    const { db, source } = setup();
    const result = "encoded-image-" + "i".repeat(4 * 1024 * 1024);
    insertThreadEvents(db, [
      {
        createdAt: now,
        data: JSON.stringify({
          item: {
            error: null,
            id: "generated-image-1",
            path: "/tmp/generated.png",
            prompt: "Draw a blue circle",
            result,
            status: "completed",
            transparentBackground: false,
            type: "imageGeneration",
          },
        }),
        itemId: "generated-image-1",
        itemKind: "imageGeneration",
        parentToolCallId: null,
        scope: turnScope("turn-image-generation"),
        sequence: 1,
        threadId: source.id,
        type: "item/completed",
      },
    ]);

    const [stored] = listStoredEventRows(db, { threadId: source.id });

    if (!stored) {
      throw new Error("Expected stored image generation event");
    }

    expect(stored.data.length).toBeLessThan(10_000);
    expect(readOutput(stored.data, "result")).not.toBe(result);
    const [hydrated] = hydrateRetainedEventOutputRows(db, [stored], now);
    expect(hydrated && readOutput(hydrated.data, "result")).toBe(result);
    db.$client.close();
  });

  it("stores a bounded preview and hydrates the full output until expiry", () => {
    const now = 1_800_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const { db, source } = setup();

    const output =
      "head-" +
      "x".repeat(COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS) +
      "-tail";

    insertThreadEvents(db, [
      {
        createdAt: now,
        data: JSON.stringify({
          item: {
            aggregatedOutput: output,
            approvalStatus: null,
            command: "cat large",
            cwd: "/tmp/retained-output",
            exitCode: 0,
            id: "command-1",
            status: "completed",
            type: "commandExecution",
          },
        }),
        itemId: "command-1",
        itemKind: "commandExecution",
        parentToolCallId: null,
        scope: turnScope("turn-1"),
        sequence: 1,
        threadId: source.id,
        type: "item/completed",
      },
    ]);

    const [stored] = listStoredEventRows(db, { threadId: source.id });

    if (!stored) {
      throw new Error("Expected stored event");
    }

    const preview = readOutput(stored.data, "aggregatedOutput");
    expect(preview).not.toBe(output);
    expect(
      preview.startsWith(
        output.slice(0, COMPLETED_EVENT_OUTPUT_RETAINED_HEAD_CHARS),
      ),
    ).toBe(true);
    expect(
      preview.endsWith(
        output.slice(-COMPLETED_EVENT_OUTPUT_RETAINED_TAIL_CHARS),
      ),
    ).toBe(true);
    expect(preview.length).toBe(
      COMPLETED_EVENT_OUTPUT_RETAINED_HEAD_CHARS +
        COMPLETED_EVENT_OUTPUT_RETAINED_TAIL_CHARS +
        77,
    );

    const [hydrated] = hydrateRetainedEventOutputRows(db, [stored], now);
    expect(hydrated && readOutput(hydrated.data, "aggregatedOutput")).toBe(
      output,
    );
    expect(JSON.parse(hydrated?.data ?? "{}").item.truncation).toBeUndefined();

    const [expired] = hydrateRetainedEventOutputRows(
      db,
      [stored],
      now + COMPLETED_EVENT_OUTPUT_RETENTION_MS,
    );

    expect(expired?.data).toBe(stored.data);
    db.$client.close();
  });

  it("keeps both preview boundaries on complete Unicode characters", () => {
    const now = 1_800_000_000_000;
    const { db, source } = setup();

    const headBoundaryOutput =
      "h".repeat(COMPLETED_EVENT_OUTPUT_RETAINED_HEAD_CHARS - 1) +
      "😀" +
      "m".repeat(COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS);

    const tailBoundaryOutput =
      "m".repeat(COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS) +
      "😀" +
      "t".repeat(COMPLETED_EVENT_OUTPUT_RETAINED_TAIL_CHARS - 1);

    insertThreadEvents(
      db,
      [headBoundaryOutput, tailBoundaryOutput].map((output, index) => ({
        createdAt: now,
        data: JSON.stringify({
          item: {
            aggregatedOutput: output,
            id: `unicode-command-${index}`,
            type: "commandExecution" as const,
          },
        }),
        itemId: `unicode-command-${index}`,
        itemKind: "commandExecution" as const,
        parentToolCallId: null,
        scope: turnScope("turn-unicode"),
        sequence: index + 1,
        threadId: source.id,
        type: "item/completed" as const,
      })),
    );

    const storedRows = listStoredEventRows(db, { threadId: source.id });

    const previews = storedRows.map((row) =>
      readOutput(row.data, "aggregatedOutput"),
    );

    expect(previews).toHaveLength(2);

    for (const preview of previews) {
      expect(hasUnpairedSurrogate(preview)).toBe(false);
      expect(Buffer.from(preview).toString()).not.toContain("�");
    }

    expect(
      storedRows.map(
        (row) =>
          JSON.parse(row.data).item.truncation.aggregatedOutput
            .retainedHeadLength,
      ),
    ).toEqual([
      COMPLETED_EVENT_OUTPUT_RETAINED_HEAD_CHARS - 1,
      COMPLETED_EVENT_OUTPUT_RETAINED_HEAD_CHARS,
    ]);
    expect(
      storedRows.map(
        (row) =>
          JSON.parse(row.data).item.truncation.aggregatedOutput
            .retainedTailLength,
      ),
    ).toEqual([
      COMPLETED_EVENT_OUTPUT_RETAINED_TAIL_CHARS,
      COMPLETED_EVENT_OUTPUT_RETAINED_TAIL_CHARS - 1,
    ]);
    db.$client.close();
  });

  it("preserves lone high and low surrogates in retained values", () => {
    const now = 1_800_000_000_000;
    const { db, source } = setup();

    const output =
      "head-\ud800-middle-\udc00-" +
      "x".repeat(COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS);

    insertThreadEvents(db, [
      {
        createdAt: now,
        data: JSON.stringify({
          item: {
            aggregatedOutput: output,
            id: "surrogate-command",
            type: "commandExecution",
          },
        }),
        itemId: "surrogate-command",
        itemKind: "commandExecution",
        parentToolCallId: null,
        scope: turnScope("turn-surrogate"),
        sequence: 1,
        threadId: source.id,
        type: "item/completed",
      },
    ]);

    const stored = listStoredEventRows(db, { threadId: source.id });
    const [hydrated] = hydrateRetainedEventOutputRows(db, stored, now);
    expect(hydrated && readOutput(hydrated.data, "aggregatedOutput")).toBe(
      output,
    );
    db.$client.close();
  });

  it("hydrates retained outputs only when they fit the data byte budget", () => {
    const now = 1_800_000_000_000;
    const { db, source } = setup();
    const output = "bounded-" + "b".repeat(5 * 1024 * 1024);
    insertThreadEvents(db, [
      {
        createdAt: now,
        data: JSON.stringify({
          item: {
            aggregatedOutput: output,
            id: "bounded-command",
            type: "commandExecution",
          },
        }),
        itemId: "bounded-command",
        itemKind: "commandExecution",
        parentToolCallId: null,
        scope: turnScope("turn-bounded"),
        sequence: 1,
        threadId: source.id,
        type: "item/completed",
      },
    ]);
    const stored = listStoredEventRows(db, { threadId: source.id });

    expect(
      hydrateRetainedEventOutputRowsWithinDataByteLimit(
        db,
        stored,
        4 * 1024 * 1024,
        now,
      ),
    ).toEqual(stored);

    const [hydrated] = hydrateRetainedEventOutputRowsWithinDataByteLimit(
      db,
      stored,
      8 * 1024 * 1024,
      now,
    );

    expect(hydrated && readOutput(hydrated.data, "aggregatedOutput")).toBe(
      output,
    );

    const exactHydratedRows = hydrateRetainedEventOutputRows(db, stored, now);

    const exactHydratedBytes = exactHydratedRows.reduce(
      (total, row) => total + Buffer.byteLength(row.data),
      0,
    );

    expect(
      hydrateRetainedEventOutputRowsWithinDataByteLimit(
        db,
        stored,
        exactHydratedBytes,
        now,
      ),
    ).toEqual(exactHydratedRows);
    expect(
      hydrateRetainedEventOutputRowsWithinDataByteLimit(
        db,
        stored,
        exactHydratedBytes - 1,
        now,
      ),
    ).toEqual(stored);
    db.$client.close();
  });

  it("rolls back the event when its retained output cannot be inserted", () => {
    const now = 1_800_000_000_000;
    const { db, source } = setup();
    const output = "atomic-" + "a".repeat(50_000);
    db.$client.exec(`
      CREATE TRIGGER fail_retained_output_insert
      BEFORE INSERT ON retained_event_outputs
      BEGIN
        SELECT RAISE(ABORT, 'forced retained output failure');
      END
    `);

    expect(() =>
      insertThreadEvents(db, [
        {
          createdAt: now,
          data: JSON.stringify({
            item: {
              aggregatedOutput: output,
              id: "atomic-command",
              type: "commandExecution",
            },
          }),
          itemId: "atomic-command",
          itemKind: "commandExecution",
          parentToolCallId: null,
          scope: turnScope("turn-atomic"),
          sequence: 1,
          threadId: source.id,
          type: "item/completed",
        },
      ]),
    ).toThrow("forced retained output failure");
    expect(listStoredEventRows(db, { threadId: source.id })).toEqual([]);
    db.$client.close();
  });

  it("copies many retained outputs without selecting their full values", () => {
    const now = 1_800_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const queries: SlowDbQueryLogFields[] = [];

    const { db, source, target } = setup({
      slowQueryLogger: {
        info(fields) {
          queries.push(fields);
        },
      },
      slowQueryThresholdMs: 0,
    });

    const outputs = Array.from(
      { length: 6 },
      (_, index) => `copy-${index}-` + "y".repeat(2 * 1024 * 1024),
    );

    insertThreadEvents(
      db,
      outputs.map((output, index) => ({
        createdAt: now,
        data: JSON.stringify({
          item: {
            id: `tool-${index}`,
            result: output,
            status: "completed",
            tool: "read_many",
            type: "toolCall",
          },
        }),
        itemId: `tool-${index}`,
        itemKind: "toolCall",
        parentToolCallId: null,
        scope: turnScope("turn-1"),
        sequence: index + 1,
        threadId: source.id,
        type: "item/completed",
      })),
    );
    const sourceRows = listStoredEventRows(db, { threadId: source.id });
    queries.length = 0;

    db.transaction(
      (tx) =>
        copyStoredThreadEventsInTransaction(tx, {
          rows: sourceRows,
          targetEnvironmentId: null,
          targetThreadId: target.id,
        }),
      { behavior: "immediate" },
    );

    expect(
      queries.some(
        (query) =>
          query.operation !== "run" &&
          query.sql.includes("retained_event_outputs") &&
          query.sql.includes("value"),
      ),
    ).toBe(false);
    const targetRows = listStoredEventRows(db, { threadId: target.id });
    expect(targetRows).toHaveLength(outputs.length);
    expect(targetRows.every((row) => row.data.length < 10_000)).toBe(true);
    const hydratedTargets = hydrateRetainedEventOutputRows(db, targetRows, now);
    expect(
      hydratedTargets.map((row) => readOutput(row.data, "result")),
    ).toEqual(outputs);
    expect(
      targetRows.every(
        (row, index) => !row.data.includes(outputs[index] ?? ""),
      ),
    ).toBe(true);
    db.$client.close();
  });

  it("deletes a bounded number of expired sidecars without deleting previews", () => {
    const now = 1_800_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const { db, source } = setup();
    const output = "zé".repeat(25_000);

    const eventInputs: InsertEventInput[] = [1, 2].map((sequence) => ({
      createdAt: now,
      data: JSON.stringify({
        item: {
          aggregatedOutput: output,
          id: `command-${sequence}`,
          type: "commandExecution",
        },
      }),
      itemId: `command-${sequence}`,
      itemKind: "commandExecution",
      parentToolCallId: null,
      scope: turnScope("turn-1"),
      sequence,
      threadId: source.id,
      type: "item/completed",
    }));

    insertThreadEvents(db, eventInputs);
    const previews = listStoredEventRows(db, { threadId: source.id });

    const expired = deleteExpiredRetainedEventOutputs(db, {
      expiredAtOrBefore: now + COMPLETED_EVENT_OUTPUT_RETENTION_MS,
      limit: 1,
    });

    expect(expired.deleted).toBe(1);
    expect(expired.deletedBytes).toBeGreaterThan(0);
    expect(expired.deletedBytes).toBeLessThan(output.length);
    expect(expired.threadIds).toEqual([source.id]);
    expect(listStoredEventRows(db, { threadId: source.id })).toEqual(previews);
    const hydrated = hydrateRetainedEventOutputRows(db, previews, now);
    expect(
      hydrated.filter(
        (row) => readOutput(row.data, "aggregatedOutput") === output,
      ),
    ).toHaveLength(1);
    db.$client.close();
  });

  it("looks up retained outputs for a thousand rows in one query", () => {
    const now = 1_800_000_000_000;
    let queries = 0;

    const { db, source } = setup({
      slowQueryLogger: {
        info() {
          queries += 1;
        },
      },
      slowQueryThresholdMs: 0,
    });

    const output = `head-${"x".repeat(COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS)}-tail`;
    insertTurnStartedEvents(db, {
      count: 1_000,
      createdAt: now,
      threadId: source.id,
    });
    insertThreadEvents(db, [
      {
        createdAt: now,
        data: JSON.stringify({
          item: {
            aggregatedOutput: output,
            id: "command-1",
            type: "commandExecution",
          },
        }),
        itemId: "command-1",
        itemKind: "commandExecution",
        parentToolCallId: null,
        scope: turnScope("turn-1"),
        sequence: 1_001,
        threadId: source.id,
        type: "item/completed",
      },
    ]);
    const rows = listStoredEventRows(db, { threadId: source.id });
    const stored = rows.find((row) => row.itemKind === "commandExecution");

    if (!stored) throw new Error("Expected stored command event");
    expect(readOutput(stored.data, "aggregatedOutput")).not.toBe(output);

    queries = 0;
    const hydrated = hydrateRetainedEventOutputRows(db, rows, now);
    expect(queries).toBe(1);
    expect(
      readOutput(
        hydrated[rows.indexOf(stored)]?.data ?? "",
        "aggregatedOutput",
      ),
    ).toBe(output);

    queries = 0;
    expect(
      hydrateRetainedEventOutputRowsWithinDataByteLimit(
        db,
        rows,
        4 * 1024 * 1024,
        now,
      ),
    ).toEqual(hydrated);
    expect(queries).toBe(2);

    expect(
      hydrateRetainedEventOutputRows(
        db,
        rows,
        now + COMPLETED_EVENT_OUTPUT_RETENTION_MS + 1,
      ),
    ).toEqual(rows);
    db.$client.close();
  });

  it("refuses an over-budget read before looking up retained outputs", () => {
    const now = 1_800_000_000_000;
    let queries = 0;

    const { db, source } = setup({
      slowQueryLogger: {
        info() {
          queries += 1;
        },
      },
      slowQueryThresholdMs: 0,
    });

    insertTurnStartedEvents(db, {
      count: 3,
      createdAt: now,
      threadId: source.id,
    });
    const rows = listStoredEventRows(db, { threadId: source.id });

    const storedBytes = rows.reduce(
      (total, row) => total + Buffer.byteLength(row.data),
      0,
    );

    expect(
      canHydrateRetainedEventOutputRowsWithinDataByteLimit(
        db,
        rows,
        storedBytes,
        now,
      ),
    ).toBe(true);

    queries = 0;
    expect(
      hydrateRetainedEventOutputRowsWithinDataByteLimit(
        db,
        rows,
        storedBytes - 1,
        now,
      ),
    ).toEqual(rows);
    expect(queries).toBe(0);
    db.$client.close();
  });

  it("zstd-compresses large retained outputs, keeps legacy uncompressed reads, and deletes archived outputs", () => {
    const now = 1_800_000_000_000;
    const { db, source } = setup();
    const output = "line of repeated command log output\n".repeat(400);
    insertThreadEvents(db, [
      {
        createdAt: now,
        data: JSON.stringify({
          item: {
            aggregatedOutput: output,
            id: "cmd-zstd",
            type: "commandExecution",
          },
        }),
        itemId: "cmd-zstd",
        itemKind: "commandExecution",
        parentToolCallId: null,
        scope: turnScope("turn-zstd"),
        sequence: 1,
        threadId: source.id,
        type: "item/completed",
      },
    ]);

    const [stored] = listStoredEventRows(db, { threadId: source.id });

    if (!stored) throw new Error("Expected stored event");

    const rawRow = db
      .select()
      .from(retainedEventOutputs)
      .where(eq(retainedEventOutputs.eventId, stored.id))
      .get();

    expect(rawRow).toBeDefined();
    expect(JSON.parse(rawRow!.value).__omnyoEncoding).toBe("zstd-b64");
    expect(rawRow!.value.length).toBeLessThan(output.length / 2);

    const [hydrated] = hydrateRetainedEventOutputRows(db, [stored], now);
    expect(readOutput(hydrated!.data, "aggregatedOutput")).toBe(output);

    expect(
      canHydrateRetainedEventOutputRowsWithinDataByteLimit(
        db,
        [stored],
        JSON.stringify(output).length - 1,
        now,
      ),
    ).toBe(false);

    db.update(retainedEventOutputs)
      .set({ value: JSON.stringify("legacy-uncompressed-value") })
      .where(eq(retainedEventOutputs.eventId, stored.id))
      .run();

    const [legacyHydrated] = hydrateRetainedEventOutputRows(db, [stored], now);
    expect(readOutput(legacyHydrated!.data, "aggregatedOutput")).toBe(
      "legacy-uncompressed-value",
    );

    db.update(threads)
      .set({ archivedAt: now - ARCHIVED_EVENT_OUTPUT_RETENTION_MS })
      .where(eq(threads.id, source.id))
      .run();

    const deletedArchived = deleteArchivedRetainedEventOutputs(db, {
      archivedBefore: now - ARCHIVED_EVENT_OUTPUT_RETENTION_MS,
      limit: 10,
    });

    expect(deletedArchived.deleted).toBe(1);
    expect(deletedArchived.threadIds).toEqual([source.id]);
    expect(db.select().from(retainedEventOutputs).all()).toEqual([]);
    db.$client.close();
  });
});
