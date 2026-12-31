import { eq, sql } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { hasTurnBoundActivePendingInteractionForThread } from "../src/data/pending-interactions.js";
import { getLastStoredTurnRequestEvent } from "../src/data/events.js";
import { hasActiveHostUseGrant } from "../src/data/resource-grants.js";
import { getHost, getNonDestroyedHost } from "../src/data/hosts.js";
import {
  deletePluginKvValue,
  getPluginKvValue,
  listPluginKvKeys,
  listPluginKvRows,
  setPluginKvValue,
} from "../src/data/plugin-storage.js";
import {
  createThread,
  getPreparingThreadIdleMove,
  getThread,
  getThreadStartupContext,
  listActiveHostThreads,
  listRunningThreads,
  upsertThreadSearchSegments,
} from "../src/data/threads.js";
import { ensurePersonalProject, getProject } from "../src/data/projects.js";
import { createEnvironment, getEnvironment } from "../src/data/environments.js";
import { noopNotifier } from "../src/notifier.js";
import { describe, expect, it, vi } from "vitest";
import {
  createConnection,
  prepareCachedQueryVariant,
  STATEMENT_CACHE_SIZE,
} from "../src/connection.js";
import { hosts, threadSearchSegments, threads } from "../src/schema.js";
import { createMigratedConnection } from "./helpers/migrated-connection.js";

describe("connection statement cache", () => {
  it.each([
    ["without", undefined],
    ["with", { info: vi.fn() }],
  ])(
    "reuses one SQLite statement for repeated one-time queries %s a slow-query logger",
    (_label, slowQueryLogger) => {
      const db = createConnection(":memory:", { slowQueryLogger });

      try {
        const first = db.$client.prepare("SELECT 1 AS value");

        expect(db.$client.prepare("SELECT 1 AS value")).toBe(first);
        expect(db.get(sql.raw("SELECT 1 AS value"))).toEqual({ value: 1 });
      } finally {
        db.$client.close();
      }
    },
  );

  it("keeps object and array reads of the same SQL independent", () => {
    const db = createConnection(":memory:");
    const query = sql.raw("SELECT 1 AS value");

    try {
      const held = db.$client.prepare("SELECT 1 AS value");

      expect(db.values(query)).toEqual([[1]]);
      expect(held.all()).toEqual([{ value: 1 }]);
      expect(db.values(query)).toEqual([[1]]);
      expect(db.get(query)).toEqual({ value: 1 });
      expect(db.all(query)).toEqual([{ value: 1 }]);
    } finally {
      db.$client.close();
    }
  });

  it("prepares a separate statement while the cached one is iterating", () => {
    const db = createConnection(":memory:");
    const source = "SELECT value FROM numbers ORDER BY value";

    try {
      db.$client.exec(
        "CREATE TABLE numbers (value INTEGER); INSERT INTO numbers VALUES (1), (2)",
      );

      const iterating = db.$client.prepare<[], { value: number }>(source);
      const seen: number[] = [];

      for (const row of iterating.iterate()) {
        const nested = db.$client.prepare<[], { value: number }>(source);

        expect(nested).not.toBe(iterating);
        expect(nested.all()).toEqual([{ value: 1 }, { value: 2 }]);
        seen.push(row.value);
      }

      expect(seen).toEqual([1, 2]);
      expect(db.$client.prepare(source)).toBe(iterating);
    } finally {
      db.$client.close();
    }
  });

  it("prepares schema statements afresh so SQLite still checks them", () => {
    const db = createConnection(":memory:");
    const create = "CREATE TABLE numbers (value INTEGER)";

    try {
      db.$client.prepare(create).run();

      expect(() => db.$client.prepare(create)).toThrow(/already exists/);
    } finally {
      db.$client.close();
    }
  });

  it("evicts the least recently used statement beyond the cache size", () => {
    const db = createConnection(":memory:");

    try {
      const first = db.$client.prepare("SELECT 0 AS value");
      const kept = db.$client.prepare("SELECT 1 AS value");

      for (let index = 2; index <= STATEMENT_CACHE_SIZE; index += 1) {
        db.$client.prepare(`SELECT ${index} AS value`);

        if (index === 2) db.$client.prepare("SELECT 1 AS value");
      }

      expect(db.$client.prepare("SELECT 1 AS value")).toBe(kept);
      expect(db.$client.prepare("SELECT 0 AS value")).not.toBe(first);
    } finally {
      db.$client.close();
    }
  });
});

describe("connection prepared queries", () => {
  it.each([getHost, getThread, getProject, getEnvironment])(
    "does not rebuild SQL for warm %s lookups",
    (lookup) => {
      const db = createMigratedConnection();
      const compile = vi.spyOn(SQLiteSyncDialect.prototype, "sqlToQuery");

      try {
        expect(lookup(db, "missing-first")).toBeNull();
        expect(compile).toHaveBeenCalledOnce();
        compile.mockClear();

        for (let i = 0; i < 10; i++) {
          expect(lookup(db, `missing-${i}`)).toBeNull();
        }

        expect(compile).not.toHaveBeenCalled();
      } finally {
        compile.mockRestore();
        db.$client.close();
      }
    },
  );

  it("does not rebuild SQL for warm plugin storage, host, running-thread and turn-request reads", () => {
    const db = createMigratedConnection();

    const calls = [
      () => setPluginKvValue(db, "plugin", "key-1", "value"),
      () => getPluginKvValue(db, "plugin", "key-1"),
      () => listPluginKvKeys(db, "plugin"),
      () => listPluginKvKeys(db, "plugin", "key-"),
      () => listPluginKvRows(db, "plugin"),
      () => deletePluginKvValue(db, "plugin", "missing"),
      () => getNonDestroyedHost(db, "missing"),
      () => hasActiveHostUseGrant(db, "missing"),
      () => getThreadStartupContext(db, "missing"),
      () => listActiveHostThreads(db, { hostId: "missing" }),
      () => listRunningThreads(db),
      () => getLastStoredTurnRequestEvent(db, "missing"),
      () => hasTurnBoundActivePendingInteractionForThread(db, "missing"),
      () => getPreparingThreadIdleMove(db, "missing"),
    ];

    for (const call of calls) call();

    const compile = vi.spyOn(SQLiteSyncDialect.prototype, "sqlToQuery");
    const prepare = vi.spyOn(db.$client, "prepare");

    try {
      for (const call of calls) call();

      expect(compile).not.toHaveBeenCalled();
      expect(prepare).not.toHaveBeenCalled();
      expect(getPluginKvValue(db, "plugin", "key-1")).toBe("value");
      setPluginKvValue(db, "plugin", "key-1", "changed");
      expect(listPluginKvRows(db, "plugin")).toEqual([
        expect.objectContaining({ key: "key-1", value: "changed" }),
      ]);
      expect(listPluginKvKeys(db, "plugin", "key_")).toEqual([]);
      expect(deletePluginKvValue(db, "plugin", "key-1")).toBe(true);
      expect(listPluginKvKeys(db, "plugin")).toEqual([]);
    } finally {
      prepare.mockRestore();
      compile.mockRestore();
      db.$client.close();
    }
  });

  it.each([false, true])(
    "reuses search indexing SQL across writes (transactional: %s)",
    (transactional) => {
      const db = createMigratedConnection();

      try {
        const project = ensurePersonalProject(db);

        const thread = createThread(db, noopNotifier, {
          projectId: project.id,
          providerId: "codex",
        });

        const write = (index: number) => {
          const operation = (
            connection: Parameters<typeof upsertThreadSearchSegments>[0],
          ) => {
            for (const text of [
              ` original ${index} `,
              ` revised ${index} `,
              "  ",
            ]) {
              upsertThreadSearchSegments(connection, {
                updatedAt: 100 + index,
                segments: [
                  {
                    threadId: thread.id,
                    sourceKind: "user_message",
                    sourceKey: `message-${index}`,
                    sourceSeq: index === 0 ? null : index,
                    text,
                  },
                ],
              });
            }

            upsertThreadSearchSegments(connection, {
              updatedAt: 200 + index,
              segments: [
                {
                  threadId: thread.id,
                  sourceKind: "user_message",
                  sourceKey: "retained",
                  sourceSeq: index === 0 ? null : index,
                  text: ` retained ${index} `,
                },
              ],
            });
          };

          if (transactional) db.transaction(operation);
          else operation(db);
        };

        write(0);
        const compile = vi.spyOn(SQLiteSyncDialect.prototype, "sqlToQuery");
        const prepare = vi.spyOn(db.$client, "prepare");

        try {
          for (let index = 1; index <= 3; index += 1) write(index);
          expect(compile).not.toHaveBeenCalled();
          expect(prepare).not.toHaveBeenCalled();
        } finally {
          prepare.mockRestore();
          compile.mockRestore();
        }

        expect(() =>
          db.transaction((tx) => {
            upsertThreadSearchSegments(tx, {
              segments: [
                {
                  threadId: thread.id,
                  sourceKind: "user_message",
                  sourceKey: "retained",
                  sourceSeq: null,
                  text: "rolled back",
                },
              ],
            });
            throw new Error("rollback");
          }),
        ).toThrow("rollback");

        expect(
          db
            .select()
            .from(threadSearchSegments)
            .where(eq(threadSearchSegments.threadId, thread.id))
            .all(),
        ).toEqual([
          expect.objectContaining({
            sourceKey: "retained",
            sourceSeq: 3,
            text: "retained 3",
            createdAt: 200,
            updatedAt: 203,
          }),
        ]);
      } finally {
        db.$client.close();
      }
    },
  );

  it("keeps cached lifecycle lookups parameterized and observes database changes", () => {
    const db = createMigratedConnection();
    const other = createMigratedConnection();

    try {
      const project = ensurePersonalProject(db);
      db.insert(hosts)
        .values(
          ["first", "second"].map((id) => ({
            id,
            name: id,
            type: "persistent" as const,
            createdAt: 1,
            updatedAt: 1,
          })),
        )
        .run();

      const environment = createEnvironment(db, noopNotifier, {
        projectId: project.id,
        hostId: "first",
        providerOwnsPath: false,
      });

      const startupContext = JSON.stringify({ kind: "pending" });

      const thread = createThread(db, noopNotifier, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "active",
        startupContext,
      });

      expect(getThreadStartupContext(db, thread.id)).toBe(startupContext);
      expect(getThreadStartupContext(db, "missing")).toBeNull();
      expect(getThreadStartupContext(other, thread.id)).toBeNull();
      expect(getNonDestroyedHost(db, "first")?.id).toBe("first");
      expect(getNonDestroyedHost(db, "second")?.id).toBe("second");
      expect(listActiveHostThreads(db, { hostId: "first" })).toEqual([thread]);
      expect(listActiveHostThreads(db, { hostId: "second" })).toEqual([]);
      expect(getNonDestroyedHost(other, "first")).toBeNull();
      expect(listActiveHostThreads(other, { hostId: "first" })).toEqual([]);

      db.update(hosts)
        .set({ destroyedAt: 2 })
        .where(eq(hosts.id, "first"))
        .run();
      db.update(threads)
        .set({ deletedAt: 2 })
        .where(eq(threads.id, thread.id))
        .run();
      expect(getNonDestroyedHost(db, "first")).toBeNull();
      expect(listActiveHostThreads(db, { hostId: "first" })).toEqual([]);
      db.update(threads)
        .set({ status: "idle", deletedAt: null, startupContext: null })
        .where(eq(threads.id, thread.id))
        .run();
      expect(getThreadStartupContext(db, thread.id)).toBeNull();
      expect(listActiveHostThreads(db, { hostId: "first" })).toEqual([]);
    } finally {
      other.$client.close();
      db.$client.close();
    }
  });

  it("reuses compiled lookups across transactions while seeing writes and rollbacks", () => {
    const db = createMigratedConnection();
    const other = createMigratedConnection();

    try {
      db.insert(hosts)
        .values({
          id: "host",
          name: "original",
          type: "persistent",
          createdAt: 1,
          updatedAt: 1,
        })
        .run();
      expect(getHost(db, "host")?.name).toBe("original");
      expect(getHost(other, "host")).toBeNull();
      const compile = vi.spyOn(SQLiteSyncDialect.prototype, "sqlToQuery");

      try {
        for (let i = 0; i < 3; i++) {
          expect(() =>
            db.transaction((tx) => {
              db.$client
                .prepare("UPDATE hosts SET name = ? WHERE id = ?")
                .run(`changed-${i}`, "host");
              expect(getHost(tx, "host")?.name).toBe(`changed-${i}`);
              throw new Error("rollback");
            }),
          ).toThrow("rollback");
          expect(getHost(db, "host")?.name).toBe("original");
        }

        expect(compile).not.toHaveBeenCalled();
      } finally {
        compile.mockRestore();
      }
    } finally {
      other.$client.close();
      db.$client.close();
    }
  });

  it("caches query variants by key per connection and shares across transactions", () => {
    const db = createMigratedConnection();
    const other = createMigratedConnection();

    try {
      db.insert(hosts)
        .values([
          {
            id: "h1",
            name: "alpha",
            type: "persistent",
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: "h2",
            name: "beta",
            type: "persistent",
            createdAt: 2,
            updatedAt: 2,
          },
        ])
        .run();

      const lookupByVariant = (
        connection: Parameters<typeof prepareCachedQueryVariant>[0],
        variant: "byId" | "byName",
        value: string,
      ) =>
        prepareCachedQueryVariant(
          connection,
          `test.hostLookup:${variant}`,
          (conn) =>
            conn
              .select({ id: hosts.id, name: hosts.name })
              .from(hosts)
              .where(
                variant === "byId"
                  ? sql`${hosts.id} = ${sql.placeholder("value")}`
                  : sql`${hosts.name} = ${sql.placeholder("value")}`,
              )
              .prepare(),
        ).get({ value }) ?? null;

      expect(lookupByVariant(db, "byId", "h1")).toEqual({
        id: "h1",
        name: "alpha",
      });
      expect(lookupByVariant(db, "byName", "beta")).toEqual({
        id: "h2",
        name: "beta",
      });
      expect(lookupByVariant(other, "byId", "h1")).toBeNull();

      const compile = vi.spyOn(SQLiteSyncDialect.prototype, "sqlToQuery");
      const prepare = vi.spyOn(db.$client, "prepare");

      try {
        expect(lookupByVariant(db, "byId", "h2")).toEqual({
          id: "h2",
          name: "beta",
        });
        expect(lookupByVariant(db, "byName", "alpha")).toEqual({
          id: "h1",
          name: "alpha",
        });
        db.transaction((tx) => {
          expect(lookupByVariant(tx, "byId", "h1")).toEqual({
            id: "h1",
            name: "alpha",
          });
        });
        expect(compile).not.toHaveBeenCalled();
        expect(prepare).not.toHaveBeenCalled();
      } finally {
        prepare.mockRestore();
        compile.mockRestore();
      }
    } finally {
      other.$client.close();
      db.$client.close();
    }
  });
});
