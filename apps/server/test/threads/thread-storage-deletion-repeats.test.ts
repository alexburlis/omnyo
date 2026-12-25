import {
  insertEvents,
  noopNotifier,
  archiveThread,
  protectedNativeSessions,
  unarchiveThread,
  updateHost,
  threads,
  deletedThreadNativeSessions,
  nativeCleanupHolds,
  events,
  nativeThreadImports,
  getProject,
  getThread,
  markThreadDeleted,
  markProjectDeleted,
  markThreadStorageDeleted,
} from "@omnyo/db";
import { completeThreadHandoff } from "../../src/services/threads/thread-create-helpers.js";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  advanceProjectDeletion,
  beginProjectDeletion,
} from "../../src/services/projects/project-deletion.js";
import { runThreadLifecycleSweep } from "../../src/services/system/periodic-sweeps.js";
import {
  finalizeStoppedThread,
  reconcileDaemonReportedThreads,
  requestThreadStorageDeletion,
} from "../../src/services/threads/thread-lifecycle.js";
import {
  listQueuedCommands,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  seedEnvironment,
  seedSession,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadIdentity,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withStorageDatabase } from "../helpers/storage-database.js";
import { type TestAppHarness, withTestHarness } from "../helpers/test-app.js";

function seedHostProject(harness: TestAppHarness) {
  const { host } = seedHostSession(harness.deps);

  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
  });

  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
  });

  return { environment, host, project };
}

function storageDeleteThreadIds(harness: TestAppHarness): string[] {
  return listQueuedCommands(harness, "thread.storage.delete")
    .map((command) =>
      command.type === "thread.storage.delete" ? command.threadId : null,
    )
    .filter((threadId) => threadId !== null)
    .sort();
}

function waitForStorageDelete(harness: TestAppHarness, threadId: string) {
  return waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "thread.storage.delete" && command.threadId === threadId,
  );
}

describe("repeated thread storage deletion", () => {
  it("holds the whole project and lifecycle tree when a private child is acquired after preview", async () => {
    await withTestHarness(async (h) => {
      const { project, environment } = seedHostProject(h);
      const args = { projectId: project.id, environmentId: environment.id };
      const root = seedThread(h.deps, args);

      const child = seedThread(h.deps, {
        ...args,
        lifecycleOwnerThreadId: root.id,
      });

      h.db
        .update(threads)
        .set({ archivedAt: 1 })
        .where(eq(threads.projectId, project.id))
        .run();
      h.db.$client
        .prepare(
          "UPDATE threads SET protection_scope_json=?, protection_digest=? WHERE id=?",
        )
        .run('{"audience":"private"}', "scope", child.id);

      for (const extra of [{}, { archivedBefore: Date.now() }]) {
        const reply = await h.app.request("/api/v1/threads/" + root.id, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ childThreadsConfirmed: true, ...extra }),
        });

        expect(reply.status).toBe(409);
        expect(await reply.text()).toContain("retention_changed");
      }

      expect(() => beginProjectDeletion(h.deps, args)).toThrow("private");
      expect(getProject(h.db, project.id)?.deletedAt).toBeNull();
      markProjectDeleted(h.db, h.hub, args);
      await expect(advanceProjectDeletion(h.deps, args)).rejects.toThrow(
        "private",
      );

      for (const member of [root, child])
        expect(getThread(h.db, member.id)?.deletedAt).toBeNull();
      markThreadDeleted(h.db, h.hub, { threadId: child.id });
      await runThreadLifecycleSweep(h.deps);
      expect(getThread(h.db, child.id)?.storageDeletedAt).toBeNull();
      expect(storageDeleteThreadIds(h)).toEqual([]);
    });
  });
  it.each(["manual", "expiry"])(
    "binds %s deletion to the reviewed Codex, Claude and Antigravity handoffs",
    async (mode) => {
      await withTestHarness(async (h) => {
        const { project, environment } = seedHostProject(h);
        const args = { projectId: project.id, environmentId: environment.id };
        const root = seedThread(h.deps, args);

        const link = (sourceThreadId: string, providerId: string) => {
          const member = seedThread(h.deps, {
            ...args,
            sourceThreadId,
            originKind: "handoff",
            providerId,
          });

          completeThreadHandoff(h.deps, member);

          return member;
        };

        const next = link(root.id, "claude-code");

        const fork = seedThread(h.deps, {
          ...args,
          sourceThreadId: root.id,
          originKind: "fork",
        });

        const path =
          "/api/v1/threads/" + (mode === "manual" ? next.id : root.id);

        const preview = async () => {
          const response = await h.app.request(path + "/child-summary");
          expect(response.status).toBe(200);

          const body = (await response.json()) as {
            handoffDeletion: {
              token: string;
              expiryToken: string;
              memberIds: string[];
            };
          };

          expect(body.handoffDeletion).toBeDefined();

          return body.handoffDeletion;
        };

        const remove = (handoffToken?: string) =>
          h.app.request(path, {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              childThreadsConfirmed: true,
              handoffToken,
              ...(mode === "expiry" && { archivedBefore: 100 }),
            }),
          });

        const token = async () => {
          const p = await preview();

          return mode === "expiry" ? p.expiryToken : p.token;
        };

        const old = await token();
        const last = link(next.id, "acp-antigravity");
        expect((await remove()).status).toBe(409);
        expect((await remove(old)).status).toBe(409);
        expect((await preview()).memberIds).toEqual(
          [root.id, next.id, last.id].sort(),
        );

        if (mode === "expiry") {
          h.db
            .update(threads)
            .set({ archivedAt: 1 })
            .where(eq(threads.id, root.id))
            .run();
          expect((await remove(await token())).status).toBe(409);
          h.db
            .update(threads)
            .set({ archivedAt: 1 })
            .where(eq(threads.projectId, project.id))
            .run();
        }

        const wrong = await preview();
        expect(
          (await remove(mode === "manual" ? wrong.expiryToken : wrong.token))
            .status,
        ).toBe(409);
        const beforeIdentity = await token();
        seedThreadIdentity(h.deps, {
          threadId: root.id,
          environmentId: environment.id,
          providerThreadId: "550e8400-e29b-41d4-a716-446655440000",
        });
        expect((await remove(beforeIdentity)).status).toBe(409);
        h.db
          .update(threads)
          .set({ status: "active" })
          .where(eq(threads.id, last.id))
          .run();
        expect((await remove(await token())).status).toBe(409);
        expect(storageDeleteThreadIds(h)).toEqual([]);
        h.db
          .update(threads)
          .set({ status: "idle" })
          .where(eq(threads.id, last.id))
          .run();
        expect((await remove(await token())).status).toBe(200);
        expect(storageDeleteThreadIds(h)).toEqual(
          [root.id, next.id, last.id].sort(),
        );
        expect(getThread(h.db, fork.id)?.deletedAt).toBeNull();
      });
    },
  );
  it("requires a launch receipt for exclusive Antigravity cleanup", async () => {
    await withTestHarness(async (harness) => {
      const { project, environment, host } = seedHostProject(harness);

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      harness.db
        .update(threads)
        .set({ providerId: "acp-antigravity" })
        .where(eq(threads.id, thread.id))
        .run();
      seedThreadIdentity(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "550e8400-e29b-41d4-a716-446655440000",
      });
      markThreadDeleted(harness.db, harness.hub, { threadId: thread.id });
      expect(
        deletedThreadNativeSessions(harness.db, thread.id, host.id),
      ).toEqual({
        providerId: "acp-antigravity",
        sessionIds: ["550e8400-e29b-41d4-a716-446655440000"],
        requireLaunchReceipt: true,
      });
    });
  });
  it("keeps only an unresolved native obligation after an unsupported provider chat is purged", async () => {
    await withTestHarness(async (h) => {
      const { project, environment, host } = seedHostProject(h);

      const thread = seedThread(h.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      h.db
        .update(threads)
        .set({ providerId: "acp-antigravity" })
        .where(eq(threads.id, thread.id))
        .run();
      const sessionId = "550e8400-e29b-41d4-a716-4466554400aa";
      seedThreadRuntimeState(h.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: sessionId,
        inputText: "secret marker",
      });
      markThreadDeleted(h.db, h.hub, { threadId: thread.id });

      const holds = () =>
        h.db
          .select()
          .from(nativeCleanupHolds)
          .where(eq(nativeCleanupHolds.threadId, thread.id))
          .all();

      expect(holds()).toMatchObject([
        { hostId: host.id, sessionId, reason: "pending" },
      ]);
      await runThreadLifecycleSweep(h.deps);
      const request = await waitForStorageDelete(h, thread.id);
      expect(request.command).toMatchObject({
        nativeSessions: { requireLaunchReceipt: true, sessionIds: [sessionId] },
      });
      await reportQueuedCommandSuccess(h, request, {
        providerCheckpointId: null,
        nativeSessionCleanup: {
          preserved: 1,
          preservedSessionIds: [sessionId],
          antigravityHolds: [{ sessionId, reason: "unsupported-provider" }],
        },
      });
      expect(getThread(h.db, thread.id)).toBeNull();
      expect(
        h.db.select().from(events).where(eq(events.threadId, thread.id)).all(),
      ).toEqual([]);
      expect(holds()).toMatchObject([
        { sessionId, reason: "unsupported-provider" },
      ]);
      expect(JSON.stringify(holds())).not.toContain("secret marker");
    });
  });
  it.each(["confirmed", "absent", "wrong", "duplicate"])(
    "settles only exact Antigravity removals (%s)",
    async (proof) => {
      await withTestHarness(async (h) => {
        const { project, environment } = seedHostProject(h);

        const thread = seedThread(h.deps, {
          projectId: project.id,
          environmentId: environment.id,
          providerId: "acp-antigravity",
        });

        const id = "550e8400-e29b-41d4-a716-446655440000";
        seedThreadIdentity(h.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId: id,
        });
        markThreadDeleted(h.db, h.hub, { threadId: thread.id });
        await runThreadLifecycleSweep(h.deps);
        const request = await waitForStorageDelete(h, thread.id);

        const ids =
          proof === "duplicate"
            ? [id, id]
            : proof === "wrong"
              ? ["550e8400-e29b-41d4-a716-446655440001"]
              : proof === "confirmed"
                ? [id]
                : [];

        await reportQueuedCommandSuccess(h, request, {
          providerCheckpointId: null,
          nativeSessionCleanup: {
            preserved: 0,
            antigravityRemovedSessionIds: ids,
          },
        });
        expect(
          h.db
            .select({ reason: nativeCleanupHolds.reason })
            .from(nativeCleanupHolds)
            .all(),
        ).toEqual(proof === "confirmed" ? [] : [{ reason: "unconfirmed" }]);
      });
    },
  );
  it.each([
    { target: "destroyed host", reason: "host-destroyed" },
    { target: "detached environment", reason: "unverified-location" },
    { target: "detached stop result", reason: "unverified-location" },
  ] as const)(
    "retains unresolved native holds after finalizing storage for a $target",
    async ({ target, reason }) => {
      await withTestHarness(async (h) => {
        const { project, environment, host } = seedHostProject(h);

        const thread = seedThread(h.deps, {
          projectId: project.id,
          environmentId: environment.id,
          status: "idle",
        });

        const sessionId = "550e8400-e29b-41d4-a716-4466554400ab";
        const unlocated = "550e8400-e29b-41d4-a716-4466554400ac";

        seedThreadIdentity(h.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId: sessionId,
        });
        seedThreadIdentity(h.deps, {
          threadId: thread.id,
          environmentId: null,
          providerThreadId: unlocated,
        });
        markThreadDeleted(h.db, h.hub, { threadId: thread.id });

        const holds = () =>
          h.db
            .select({
              hostId: nativeCleanupHolds.hostId,
              sessionId: nativeCleanupHolds.sessionId,
              reason: nativeCleanupHolds.reason,
            })
            .from(nativeCleanupHolds)
            .where(eq(nativeCleanupHolds.threadId, thread.id))
            .orderBy(nativeCleanupHolds.sessionId)
            .all();

        const unknown = {
          hostId: "",
          sessionId: unlocated,
          reason: "unverified-location",
        };

        expect(holds()).toEqual([
          { hostId: host.id, sessionId, reason: "pending" },
          unknown,
        ]);

        if (target === "destroyed host") {
          updateHost(h.db, h.hub, host.id, {
            phase: "destroyed",
            destroyedAt: Date.now(),
          });
        } else {
          h.db
            .update(threads)
            .set({ environmentId: null })
            .where(eq(threads.id, thread.id))
            .run();
        }

        if (target === "detached stop result") {
          finalizeStoppedThread(h.deps, { threadId: thread.id });
        } else {
          await runThreadLifecycleSweep(h.deps);
        }

        expect(getThread(h.db, thread.id)).toBeNull();
        await runThreadLifecycleSweep(h.deps);
        expect(storageDeleteThreadIds(h)).toEqual([]);
        expect(holds()).toEqual([
          { hostId: host.id, sessionId, reason },
          unknown,
        ]);
      });
    },
  );
  it.each(["owner", "profile", "import", "location"] as const)(
    "preserves pre-0189 %s evidence after a storage-acknowledged owner is purged",
    async (difference) => {
      await withTestHarness(async (h) => {
        const { project, environment, host } = seedHostProject(h);
        const providerId = difference === "profile" ? "claude-code" : "codex";

        const args = {
          projectId: project.id,
          environmentId: environment.id,
          providerId,
        } as const;

        const prior = seedThread(h.deps, args);
        const last = seedThread(h.deps, args);
        const id = "550e8400-e29b-41d4-a716-446655440000";

        for (const t of [prior, last])
          seedThreadIdentity(h.deps, {
            threadId: t.id,
            environmentId:
              difference === "location" && t === prior ? null : environment.id,
            providerThreadId: id,
          });

        if (difference === "import")
          h.db
            .insert(nativeThreadImports)
            .values({
              threadId: prior.id,
              hostId: host.id,
              sourceProviderThreadId: id,
              providerId: "codex",
              sourcePath: "import.jsonl",
              importedAt: 1,
            })
            .run();
        h.db
          .update(threads)
          .set({
            deletedAt: 2,
            storageDeletedAt: 3,
            ...(difference === "owner" && { ownerUserId: "prior-owner" }),
            ...(difference === "profile" && {
              claudeProfileBinding: {
                hostId: host.id,
                profileId: "550e8400-e29b-41d4-a716-446655440001",
              },
            }),
          })
          .where(eq(threads.id, prior.id))
          .run();
        h.db
          .update(threads)
          .set({ deletedAt: 4 })
          .where(eq(threads.id, last.id))
          .run();
        expect(h.db.select().from(nativeCleanupHolds).all()).toEqual([]);
        finalizeStoppedThread(h.deps, { threadId: prior.id });
        expect(getThread(h.db, prior.id)).toBeNull();
        await runThreadLifecycleSweep(h.deps);
        const queued = await waitForStorageDelete(h, last.id);
        expect(queued.command).not.toHaveProperty("nativeSessions");
        await reportQueuedCommandSuccess(h, queued, {
          providerCheckpointId: null,
        });
        expect(h.db.select().from(nativeCleanupHolds).all()).toContainEqual(
          expect.objectContaining({
            threadId: prior.id,
            sessionId: id,
            reason:
              difference === "location"
                ? "unverified-location"
                : difference === "import"
                  ? "preserved"
                  : "not-exclusive",
          }),
        );
      });
    },
  );

  it.each([false, true])(
    "serializes pre-0189 owners across restart until final cleanup (first already acknowledged: %s)",
    async (acknowledged) => {
      const directory = await mkdtemp(join(tmpdir(), "omnyo-native-upgrade-"));
      const databaseSource = join(directory, "app.db");
      const id = "550e8400-e29b-41d4-a716-446655440000";

      try {
        const { hostId, owners } = await withStorageDatabase(
          databaseSource,
          async (h) => {
            const { project, environment, host } = seedHostProject(h);

            const owners: string[] = [];

            for (const deletedAt of [1, 2]) {
              const { id: threadId } = seedThread(h.deps, {
                projectId: project.id,
                environmentId: environment.id,
                lifecycleOwnerThreadId: owners[0] ?? null,
              });

              seedThreadIdentity(h.deps, {
                threadId,
                environmentId: environment.id,
                providerThreadId: id,
                sequence: 1,
              });
              insertEvents(
                h.db,
                noopNotifier,
                Array.from(
                  { length: acknowledged && deletedAt === 1 ? 202 : 102 },
                  (_, index) => ({
                    threadId,
                    sequence: index + 2,
                    scope: { kind: "turn", turnId: "turn" },
                    type: "turn/diff/updated",
                    itemId: null,
                    itemKind: null,
                    parentToolCallId: null,
                    data: '{"diff":"unused"}',
                    createdAt: 1,
                  }),
                ),
              );
              owners.push(threadId);
            }

            for (const [index, threadId] of owners.entries()) {
              h.db
                .update(threads)
                .set({
                  deletedAt: index + 1,
                  storageDeletedAt: acknowledged && index === 0 ? 3 : null,
                })
                .where(eq(threads.id, threadId))
                .run();
            }

            h.db.$client.exec("DROP TABLE native_cleanup_holds");
            h.db.$client.exec(
              await readFile(
                new URL(
                  "../../../../packages/db/drizzle/0189_native_cleanup_holds.sql",
                  import.meta.url,
                ),
                "utf8",
              ),
            );

            return { hostId: host.id, owners };
          },
        );

        const remaining = await withStorageDatabase(
          databaseSource,
          async (h) => {
            seedSession(h.deps, hostId);
            expect(h.db.select().from(nativeCleanupHolds).all()).toEqual([]);
            await runThreadLifecycleSweep(h.deps);

            if (acknowledged) {
              expect(storageDeleteThreadIds(h)).toEqual([]);
              const last = owners[1];

              if (!last) throw new Error("Missing final owner");
              expect(getThread(h.db, last)?.storageDeletedAt).toBeNull();

              return last;
            }

            const initial = await waitForQueuedCommand(
              h,
              ({ command }) => command.type === "thread.storage.delete",
            );

            if (initial.command.type !== "thread.storage.delete")
              throw new Error("Missing storage command");
            const first = initial.command.threadId;
            expect(initial.command).not.toHaveProperty("nativeSessions");
            expect(storageDeleteThreadIds(h)).toEqual([first]);
            await reportQueuedCommandSuccess(h, initial, {
              providerCheckpointId: null,
            });
            expect(getThread(h.db, first)?.storageDeletedAt).toEqual(
              expect.any(Number),
            );
            expect(
              h.db
                .select()
                .from(events)
                .where(eq(events.threadId, first))
                .all()
                .some((e) => e.sequence === 1),
            ).toBe(true);
            const other = owners.find((t) => t !== first);

            if (!other) throw new Error("Missing other owner");
            expect(getThread(h.db, other)?.storageDeletedAt).toBeNull();

            return other;
          },
        );

        await withStorageDatabase(databaseSource, async (h) => {
          seedSession(h.deps, hostId);

          for (let i = 0; i < 4 && !storageDeleteThreadIds(h).length; i++)
            await runThreadLifecycleSweep(h.deps);
          const final = await waitForStorageDelete(h, remaining);
          expect(storageDeleteThreadIds(h)).toEqual([remaining]);
          expect(final.command).toMatchObject({
            nativeSessions: { providerId: "codex", sessionIds: [id] },
          });
          await reportQueuedCommandSuccess(h, final, {
            providerCheckpointId: null,
            nativeSessionCleanup: { preserved: 0 },
          });

          for (let i = 0; i < 4; i++) await runThreadLifecycleSweep(h.deps);
          expect(storageDeleteThreadIds(h)).toEqual([]);
          expect(owners.map((t) => getThread(h.db, t))).toEqual([null, null]);
          expect(h.db.select().from(nativeCleanupHolds).all()).toEqual([]);
        });
      } finally {
        await rm(directory, { recursive: true });
      }
    },
    60_000,
  );

  it("serializes concurrent deletion of a shared session and lets only the final owner request erasure", async () => {
    await withTestHarness(async (h) => {
      const { project, environment } = seedHostProject(h);
      const args = { projectId: project.id, environmentId: environment.id };
      const first = seedThread(h.deps, args);
      const last = seedThread(h.deps, args);
      const id = "550e8400-e29b-41d4-a716-446655440000";

      for (const t of [first, last])
        seedThreadIdentity(h.deps, {
          threadId: t.id,
          environmentId: environment.id,
          providerThreadId: id,
        });
      markThreadDeleted(h.db, h.hub, { threadId: first.id });
      markThreadDeleted(h.db, h.hub, { threadId: last.id });
      await runThreadLifecycleSweep(h.deps);
      const initial = await waitForStorageDelete(h, first.id);
      expect(initial.command).not.toHaveProperty("nativeSessions");
      expect(storageDeleteThreadIds(h)).toEqual([first.id]);
      await reportQueuedCommandSuccess(h, initial, {
        providerCheckpointId: null,
      });
      await runThreadLifecycleSweep(h.deps);
      const final = await waitForStorageDelete(h, last.id);
      expect(final.command).toMatchObject({
        nativeSessions: { providerId: "codex", sessionIds: [id] },
      });
      await reportQueuedCommandSuccess(h, final, {
        providerCheckpointId: null,
        nativeSessionCleanup: { preserved: 0 },
      });
      expect(h.db.select().from(nativeCleanupHolds).all()).toEqual([]);
    });
  });
  it("keeps retained sessions and case-aliased identities out of native cleanup", async () => {
    await withTestHarness(async (h) => {
      const { project, environment, host } = seedHostProject(h);
      const args = { projectId: project.id, environmentId: environment.id };
      const root = seedThread(h.deps, args);
      const alias = seedThread(h.deps, args);
      const retained = "550e8400-e29b-41d4-a716-446655440000";
      const shared = "550e8400-e29b-41d4-a716-446655440001";
      const owned = "550e8400-e29b-41d4-a716-446655440002";

      for (const providerThreadId of [retained, shared, owned])
        seedThreadIdentity(h.deps, {
          threadId: root.id,
          environmentId: environment.id,
          providerThreadId,
        });
      seedThreadIdentity(h.deps, {
        threadId: alias.id,
        environmentId: environment.id,
        providerThreadId: shared.toUpperCase(),
      });
      h.db
        .insert(protectedNativeSessions)
        .values({ providerId: "codex", sessionId: retained.toUpperCase() })
        .run();
      markThreadDeleted(h.db, h.hub, { threadId: root.id });
      expect(
        deletedThreadNativeSessions(h.db, root.id, host.id)?.sessionIds,
      ).toEqual([owned]);
    });
  });
  it("keeps every uncertain target when an older worker reports only a mixed preservation count", async () => {
    await withTestHarness(async (h) => {
      const { project, environment } = seedHostProject(h);

      const thread = seedThread(h.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const ids = [
        "550e8400-e29b-41d4-a716-446655440010",
        "550e8400-e29b-41d4-a716-446655440011",
      ];

      for (const providerThreadId of ids)
        seedThreadIdentity(h.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId,
        });
      markThreadDeleted(h.db, h.hub, { threadId: thread.id });
      await runThreadLifecycleSweep(h.deps);
      const request = await waitForStorageDelete(h, thread.id);
      expect(request.command).toMatchObject({
        nativeSessions: { sessionIds: expect.arrayContaining(ids) },
      });
      await reportQueuedCommandSuccess(h, request, {
        providerCheckpointId: null,
        nativeSessionCleanup: { preserved: 1 },
      });
      expect(getThread(h.db, thread.id)).toBeNull();

      const holds = h.db
        .select()
        .from(nativeCleanupHolds)
        .where(eq(nativeCleanupHolds.threadId, thread.id))
        .all();

      expect(holds.map((row) => row.sessionId).sort()).toEqual(ids);
      expect(holds.map((row) => row.reason)).toEqual([
        "unconfirmed",
        "unconfirmed",
      ]);
    });
  });
  it("only sends exclusive, positively owned identities after deletion and waits for acknowledgment", async () => {
    await withTestHarness(async (harness) => {
      const { project, environment, host } = seedHostProject(harness);
      const args = { projectId: project.id, environmentId: environment.id };
      const thread = seedThread(harness.deps, args);
      const sibling = seedThread(harness.deps, args);
      const id = "550e8400-e29b-41d4-a716-446655440000";
      const other = "550e8400-e29b-41d4-a716-446655440001";
      const imported = "550e8400-e29b-41d4-a716-446655440002";
      const shared = "550e8400-e29b-41d4-a716-446655440003";

      for (const providerThreadId of [
        id,
        id,
        other,
        imported,
        shared,
        "../invalid",
      ]) {
        seedThreadIdentity(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId,
        });
      }

      seedThreadIdentity(harness.deps, {
        threadId: sibling.id,
        environmentId: environment.id,
        providerThreadId: shared,
      });
      harness.db
        .insert(nativeThreadImports)
        .values({
          threadId: thread.id,
          hostId: host.id,
          sourceProviderThreadId: imported,
          providerId: "codex",
          sourcePath: "import.jsonl",
          importedAt: Date.now(),
        })
        .run();
      expect(
        deletedThreadNativeSessions(harness.db, thread.id, host.id),
      ).toBeUndefined();
      markThreadDeleted(harness.db, harness.hub, { threadId: thread.id });
      expect(
        deletedThreadNativeSessions(harness.db, thread.id, "other-host"),
      ).toBeUndefined();
      await runThreadLifecycleSweep(harness.deps);
      const first = await waitForStorageDelete(harness, thread.id);
      expect(first.command).toMatchObject({
        nativeSessions: {
          providerId: "codex",
          sessionIds: expect.arrayContaining([id, other]),
        },
      });
      expect(
        deletedThreadNativeSessions(harness.db, thread.id, host.id)?.sessionIds,
      ).toHaveLength(2);
      await reportQueuedCommandSuccess(harness, first, {
        providerCheckpointId: null,
      });
      expect(getThread(harness.db, thread.id)?.storageDeletedAt).toBeNull();
      await runThreadLifecycleSweep(harness.deps);
      const retry = await waitForStorageDelete(harness, thread.id);
      await reportQueuedCommandSuccess(harness, retry, {
        providerCheckpointId: null,
        nativeSessionCleanup: { preserved: 1, preservedSessionIds: [other] },
      });
      expect(getThread(harness.db, thread.id)).toBeNull();
      expect(getThread(harness.db, sibling.id)?.deletedAt).toBeNull();

      const holds = harness.db
        .select()
        .from(nativeCleanupHolds)
        .where(eq(nativeCleanupHolds.threadId, thread.id))
        .all();

      expect(holds.map((row) => row.sessionId).sort()).toEqual(
        [other, imported, shared].sort(),
      );
      expect(holds.find((row) => row.sessionId === other)?.reason).toBe(
        "preserved",
      );
    });
  });
  it("starts cleanup immediately for a fully expired chat", async () => {
    await withTestHarness(async (harness) => {
      const { project, environment } = seedHostProject(harness);

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      archiveThread(harness.db, harness.hub, thread.id);

      const result = await harness.app.request("/api/v1/threads/" + thread.id, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          childThreadsConfirmed: true,
          archivedBefore: Date.now() + 1,
        }),
      });

      expect(result.status).toBe(200);
      const queued = await waitForStorageDelete(harness, thread.id);
      expect(queued.command).toMatchObject({ processPolicy: "wait-for-idle" });
      await reportQueuedCommandSuccess(harness, queued, {
        providerCheckpointId: null,
      });
      expect(getThread(harness.db, thread.id)).toBeNull();
    });
  });
  it("checks the live archive timestamp of every dependent when deleting", async () => {
    await withTestHarness(async (harness) => {
      const { project, environment } = seedHostProject(harness);
      const args = { projectId: project.id, environmentId: environment.id };
      const root = seedThread(harness.deps, args);

      const remove = (archivedBefore?: number) =>
        harness.app.request(`/api/v1/threads/${root.id}`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ childThreadsConfirmed: true, archivedBefore }),
        });

      const child = seedThread(harness.deps, {
        ...args,
        lifecycleOwnerThreadId: root.id,
      });

      expect((await remove(Date.now())).status).toBe(409);
      archiveThread(harness.db, harness.hub, root.id);
      expect((await remove(1)).status).toBe(409);
      unarchiveThread(harness.db, harness.hub, root.id);
      expect((await remove(Date.now() + 1)).status).toBe(409);
      archiveThread(harness.db, harness.hub, root.id);
      harness.db
        .update(threads)
        .set({ archivedAt: null })
        .where(eq(threads.id, child.id))
        .run();
      expect((await remove(Date.now() + 1)).status).toBe(409);
      expect(getThread(harness.db, root.id)?.deletedAt).toBeNull();
      expect(getThread(harness.db, child.id)?.deletedAt).toBeNull();
      expect(storageDeleteThreadIds(harness)).toEqual([]);
      expect((await remove()).status).toBe(200);
      expect(getThread(harness.db, root.id)?.deletedAt).toEqual(
        expect.any(Number),
      );
    });
  });

  it.each(["idle", "error", "active", "starting", "stopping"] as const)(
    "does not repeat a finished storage deletion on reconnect for %s threads",
    async (status) => {
      await withTestHarness(async (harness) => {
        const { environment, host, project } = seedHostProject(harness);

        const finished = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          status,
        });

        const pending = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          status: "idle",
        });

        for (const thread of [finished, pending]) {
          markThreadDeleted(harness.db, harness.hub, { threadId: thread.id });
        }

        markThreadStorageDeleted(harness.db, { threadId: finished.id });

        await reconcileDaemonReportedThreads(harness.deps, {
          hostId: host.id,
          activeThreadIds: [],
          undeliveredEventThreadIds: [],
          sameDaemonInstance: false,
        });

        const retry = await waitForStorageDelete(harness, pending.id);
        const sent = storageDeleteThreadIds(harness);

        await reportQueuedCommandSuccess(harness, retry, {
          providerCheckpointId: null,
        });

        expect(sent).toEqual([pending.id]);
        expect(getThread(harness.db, finished.id)).toMatchObject({
          storageDeletedAt: expect.any(Number),
        });
      });
    },
  );

  it("rechecks private markers before claiming delayed host storage slots", async () => {
    await withTestHarness(async (harness) => {
      const { environment, host, project } = seedHostProject(harness);

      const deleted = Array.from({ length: 5 }, () =>
        seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          status: "idle",
        }),
      );

      for (const thread of deleted)
        markThreadDeleted(harness.db, harness.hub, { threadId: thread.id });
      await reconcileDaemonReportedThreads(harness.deps, {
        hostId: host.id,
        activeThreadIds: [],
        undeliveredEventThreadIds: [],
        sameDaemonInstance: false,
      });
      await expect.poll(() => storageDeleteThreadIds(harness).length).toBe(4);
      const sent = storageDeleteThreadIds(harness);

      const pending = deleted.filter((t) => !sent.includes(t.id));
      expect(pending).toHaveLength(1);
      const guarded = pending[0]!;
      harness.db
        .update(threads)
        .set({ protectionScopeJson: '{"scope":"private"}' })
        .where(eq(threads.id, guarded.id))
        .run();

      for (const id of sent) {
        const command = await waitForStorageDelete(harness, id);
        await reportQueuedCommandSuccess(harness, command, {
          providerCheckpointId: null,
        });
      }

      await expect.poll(() => storageDeleteThreadIds(harness)).toEqual([]);

      expect(getThread(harness.db, guarded.id)?.storageDeletedAt).toBeNull();
    });
  });
  it("sends at most four storage deletions to a host at once", async () => {
    await withTestHarness(async (harness) => {
      const { environment, host, project } = seedHostProject(harness);

      const deleted = Array.from({ length: 6 }, () =>
        seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          status: "idle",
        }),
      );

      for (const thread of deleted) {
        markThreadDeleted(harness.db, harness.hub, { threadId: thread.id });
      }

      await reconcileDaemonReportedThreads(harness.deps, {
        hostId: host.id,
        activeThreadIds: [],
        undeliveredEventThreadIds: [],
        sameDaemonInstance: false,
      });

      for (let remaining = deleted.length; remaining > 0; remaining -= 1) {
        await expect
          .poll(() => storageDeleteThreadIds(harness).length)
          .toBe(Math.min(4, remaining));

        const queued = await waitForQueuedCommand(
          harness,
          ({ command }) => command.type === "thread.storage.delete",
        );

        await reportQueuedCommandSuccess(harness, queued, {
          providerCheckpointId: null,
        });
      }

      await expect
        .poll(() =>
          deleted.filter((thread) => getThread(harness.db, thread.id) !== null),
        )
        .toEqual([]);
    });
  });

  it("drains deleted chat content while native cleanup waits, then retries the same identity", async () => {
    await withTestHarness(async (h) => {
      const { project, environment, host } = seedHostProject(h);

      const thread = seedThread(h.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status: "idle",
      });

      const nativeId = "550e8400-e29b-41d4-a716-446655440088";
      seedThreadRuntimeState(h.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: nativeId,
        inputText: "pending native cleanup",
      });

      const remaining = () =>
        h.db.$client
          .prepare(
            "SELECT count(*) FROM events WHERE thread_id=? AND type!='thread/identity'",
          )
          .pluck()
          .get(thread.id);

      expect(remaining()).toBeGreaterThan(0);
      markThreadDeleted(h.db, h.hub, { threadId: thread.id });
      await runThreadLifecycleSweep(h.deps);
      const first = await waitForStorageDelete(h, thread.id);
      await reportQueuedCommandError(h, first, {
        errorCode: "native_cleanup_pending",
        errorMessage: "Native session may still be in use",
      });
      await runThreadLifecycleSweep(h.deps);
      expect(remaining()).toBe(0);
      expect(storageDeleteThreadIds(h)).toEqual([]);
      expect(getThread(h.db, thread.id)?.storageDeletedAt).toBeNull();
      expect(
        deletedThreadNativeSessions(h.db, thread.id, host.id)?.sessionIds,
      ).toEqual([nativeId]);

      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61_000);

      try {
        await runThreadLifecycleSweep(h.deps);
        const retry = await waitForStorageDelete(h, thread.id);
        expect(retry.command).toMatchObject({
          nativeSessions: { sessionIds: [nativeId] },
        });
        await reportQueuedCommandSuccess(h, retry, {
          providerCheckpointId: null,
          nativeSessionCleanup: { preserved: 0 },
        });
        expect(getThread(h.db, thread.id)).toBeNull();
      } finally {
        clock.mockRestore();
      }
    });
  });

  it("retries only unfinished storage deletions while a project deletion is pending", async () => {
    await withTestHarness(async (harness) => {
      const { environment, project } = seedHostProject(harness);

      const [storageGone, succeeds, fails] = Array.from({ length: 3 }, () =>
        seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          status: "idle",
        }),
      );

      markThreadDeleted(harness.db, harness.hub, { threadId: storageGone.id });
      markThreadStorageDeleted(harness.db, { threadId: storageGone.id });

      beginProjectDeletion(harness.deps, { projectId: project.id });

      const succeedsCommand = await waitForStorageDelete(harness, succeeds.id);
      const failsCommand = await waitForStorageDelete(harness, fails.id);

      expect(storageDeleteThreadIds(harness)).toEqual(
        [succeeds.id, fails.id].sort(),
      );

      await reportQueuedCommandSuccess(harness, succeedsCommand, {
        providerCheckpointId: null,
      });

      await reportQueuedCommandError(harness, failsCommand, {
        errorCode: "command_failed",
        errorMessage: "Thread storage could not be removed",
      });

      await expect(
        advanceProjectDeletion(harness.deps, { projectId: project.id }),
      ).resolves.toBe(false);

      const retry = await waitForStorageDelete(harness, fails.id);

      expect(storageDeleteThreadIds(harness)).toEqual([fails.id]);

      await reportQueuedCommandSuccess(harness, retry, {
        providerCheckpointId: null,
      });

      await expect.poll(() => getThread(harness.db, fails.id)).toBeNull();
      expect(getThread(harness.db, succeeds.id)).toBeNull();
      expect(getThread(harness.db, storageGone.id)).toMatchObject({
        storageDeletedAt: expect.any(Number),
      });

      await runThreadLifecycleSweep(harness.deps);

      expect(getThread(harness.db, storageGone.id)).toBeNull();
      expect(storageDeleteThreadIds(harness)).toEqual([]);

      await expect(
        advanceProjectDeletion(harness.deps, { projectId: project.id }),
      ).resolves.toBe(true);
      expect(getProject(harness.db, project.id)).toBeNull();
    });
  });

  it("backs off exponentially for repeated busy thread storage deletion failures", async () => {
    await withTestHarness(async (harness) => {
      const { environment, host, project } = seedHostProject(harness);

      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
      });

      markThreadDeleted(harness.db, harness.hub, { threadId: thread.id });

      const baseNow = Date.now();
      let now = baseNow;
      const dateSpy = vi.spyOn(Date, "now").mockImplementation(() => now);

      try {
        requestThreadStorageDeletion(harness.deps, thread, {
          hostId: host.id,
          id: environment.id,
        });

        const firstCommand = await waitForStorageDelete(harness, thread.id);

        await reportQueuedCommandError(harness, firstCommand, {
          errorCode: "command_failed",
          errorMessage: "Thread storage may still be in use",
        });

        now = baseNow + 59_000;
        requestThreadStorageDeletion(harness.deps, thread, {
          hostId: host.id,
          id: environment.id,
        });
        expect(storageDeleteThreadIds(harness)).toEqual([]);

        now = baseNow + 61_000;
        requestThreadStorageDeletion(harness.deps, thread, {
          hostId: host.id,
          id: environment.id,
        });

        const secondCommand = await waitForStorageDelete(harness, thread.id);

        await reportQueuedCommandError(harness, secondCommand, {
          errorCode: "command_failed",
          errorMessage: "Thread storage may still be in use",
        });

        now = baseNow + 61_000 + 119_000;
        requestThreadStorageDeletion(harness.deps, thread, {
          hostId: host.id,
          id: environment.id,
        });
        expect(storageDeleteThreadIds(harness)).toEqual([]);

        now = baseNow + 61_000 + 121_000;
        requestThreadStorageDeletion(harness.deps, thread, {
          hostId: host.id,
          id: environment.id,
        });

        const thirdCommand = await waitForStorageDelete(harness, thread.id);

        await reportQueuedCommandSuccess(harness, thirdCommand, {
          providerCheckpointId: null,
        });

        await expect.poll(() => getThread(harness.db, thread.id)).toBeNull();
      } finally {
        dateSpy.mockRestore();
      }
    });
  });
});
