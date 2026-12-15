import {
  environments,
  insertNativeThreadImportInTransaction,
  NativeThreadImportConflictError,
  NativeSessionUnavailableError,
  nativeSessionExclusions,
  compareNativeWriter,
  nextWriterOperation,
  nativeWriter,
  protectedNativeSessions,
  events,
  threads,
  getNativeThreadImport,
  getThread,
  listEvents,
  nativeThreadImports,
  threadOwnerInputs,
  threadReceipts,
} from "@omnyo/db";
import {
  importNativeThreadResponseSchema,
  nativeSessionClaimsResponseSchema,
  threadTimelineResponseSchema,
  type ImportNativeThreadRequest,
} from "@omnyo/server-contract";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertSharedCommandAdmission } from "../../src/services/threads/thread-host-admission.js";
import { applyLoggedThreadLifecycleEvent } from "../../src/services/threads/lifecycle-outcome.js";
import {
  reportNextEnvironmentAttachSuccess,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
  waitForQueuedCommandAfter,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadIdentity,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const CREATED_AT = Date.UTC(2026, 10, 10, 9, 0, 0);

const LAST_MESSAGE_AT = Date.UTC(2026, 10, 10, 9, 5, 0);

afterEach(() => vi.restoreAllMocks());

function seedImportTarget(harness: TestAppHarness, path: string) {
  const { host } = seedHostSession(harness.deps, { id: `host-${path}` });

  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path,
  });

  return { host, project };
}

function seedIdentityOwner(
  harness: TestAppHarness,
  args: { hostId: string; path: string; projectId: string; source: string },
) {
  const environment = seedEnvironment(harness.deps, {
    hostId: args.hostId,
    projectId: args.projectId,
    path: `${args.path}-owner`,
  });

  const owner = seedThread(harness.deps, {
    projectId: args.projectId,
    environmentId: environment.id,
  });

  seedThreadIdentity(harness.deps, {
    threadId: owner.id,
    environmentId: environment.id,
    providerThreadId: args.source,
  });

  return owner;
}

function importRequest(args: {
  cwd: string;
  hostId: string;
  projectId: string;
  sourceProviderThreadId: string;
}): Omit<ImportNativeThreadRequest, "origin"> & { origin: "sdk" } {
  return {
    projectId: args.projectId,
    hostId: args.hostId,
    providerId: "codex",
    sourceProviderThreadId: args.sourceProviderThreadId,
    sourcePath: `/home/test/.codex/sessions/rollout-${args.sourceProviderThreadId}.jsonl`,
    cwd: args.cwd,
    title: "Fix the relay reconnect",
    createdAt: CREATED_AT,
    lastMessageAt: LAST_MESSAGE_AT,
    origin: "sdk",
    turns: [
      {
        startedAt: CREATED_AT,
        completedAt: CREATED_AT + 60_000,
        status: "completed",
        userText: "Why does the relay drop after sleep?",
        items: [
          {
            type: "commandExecution",
            id: "call-1",
            command: "rg reconnect",
            cwd: null,
            output: "relay.ts: reconnect()",
            exitCode: 0,
            durationMs: 120,
          },
          {
            type: "agentMessage",
            id: "msg-1",
            text: "The socket is not re-armed after wake.",
          },
        ],
      },
      {
        startedAt: LAST_MESSAGE_AT - 30_000,
        completedAt: LAST_MESSAGE_AT,
        status: "completed",
        userText: "Patch it",
        items: [
          {
            type: "fileChange",
            id: "patch-1",
            changes: [
              {
                path: "relay.ts",
                kind: "update",
                diff: "@@ -1 +1 @@\n-old\n+new\n",
              },
            ],
          },
          { type: "agentMessage", id: "msg-2", text: "Patched the re-arm." },
        ],
      },
    ],
  };
}

async function postImport(
  harness: TestAppHarness,
  body: ImportNativeThreadRequest,
): Promise<Response> {
  return harness.app.request("/api/v1/threads/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function importOk(
  harness: TestAppHarness,
  body: ImportNativeThreadRequest,
): Promise<string> {
  const response = await postImport(harness, body);
  expect(response.status, await response.clone().text()).toBe(201);

  const result = importNativeThreadResponseSchema.parse(
    await readJson(response),
  );

  if (result.kind !== "imported") {
    throw new Error("Expected an imported thread");
  }

  return result.threadId;
}

async function settleImport(harness: TestAppHarness, threadId: string) {
  await reportNextEnvironmentAttachSuccess(harness, threadId);
  await waitForIdle(harness, threadId);
}

async function waitForIdle(harness: TestAppHarness, threadId: string) {
  await expect.poll(() => getThread(harness.db, threadId)?.status).toBe("idle");
}

async function sendText(
  harness: TestAppHarness,
  threadId: string,
  text: string,
): Promise<void> {
  const response = await harness.app.request(
    `/api/v1/threads/${threadId}/send`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: textInput(text), mode: "auto" }),
    },
  );

  expect(response.status, await response.clone().text()).toBe(200);
}

describe("POST /threads/import", () => {
  it.each([
    { via: "identity", marker: "hidden" },
    { via: "import", marker: "hidden" },
    { via: "identity", marker: "protected" },
    { via: "import", marker: "protected" },
  ] as const)(
    "keeps a $marker $via hidden through deletion",
    async ({ via, marker }) => {
      await withTestHarness(async (harness) => {
        const path = "/tmp/native-private";
        const { host, project } = seedImportTarget(harness, path);
        const source = "protected-" + via;

        const body = importRequest({
          cwd: path,
          hostId: host.id,
          projectId: project.id,
          sourceProviderThreadId: source,
        });

        const threadId =
          via === "identity"
            ? seedIdentityOwner(harness, {
                hostId: host.id,
                path,
                projectId: project.id,
                source,
              }).id
            : await importOk(harness, body);

        for (const patch of [
          marker === "protected"
            ? { protectionDigest: "protected" }
            : { visibility: "hidden" as const },
          { deletedAt: Date.now() },
          { storageDeletedAt: Date.now() },
        ]) {
          harness.db
            .update(threads)
            .set(patch)
            .where(eq(threads.id, threadId))
            .run();

          const listing = await harness.app.request(
            `/api/v1/threads/native-sessions?hostId=${host.id}&providerId=codex`,
          );

          expect(await readJson(listing)).toEqual({ claimed: [] });
          const response = await postImport(harness, body);
          expect(response.status).toBe(403);
          const error = await response.text();
          expect(error).not.toContain(source);
          expect(error).not.toContain(threadId);
        }

        const mismatch = await postImport(harness, {
          ...body,
          sourceProviderThreadId: "different",
        });

        expect(mismatch.status).toBe(403);

        if (marker === "protected") {
          harness.db.delete(threads).where(eq(threads.id, threadId)).run();
          expect((await postImport(harness, body)).status).toBe(403);
        }
      });
    },
  );
  it.each(["identity", "import"] as const)(
    "keeps %s private after UUID case changes, host replacement and hard deletion",
    async (via) => {
      await withTestHarness(async (h) => {
        const cwd = "/tmp/re-enrolled";
        const { host, project } = seedImportTarget(h, cwd);
        const source = "74fc589c-4043-4f82-ac53-dd879e984da7";
        const args = { hostId: host.id, projectId: project.id, cwd };

        const id =
          via === "identity"
            ? seedIdentityOwner(h, {
                ...args,
                path: cwd,
                source: source.toUpperCase(),
              }).id
            : await importOk(
                h,
                importRequest({
                  ...args,
                  sourceProviderThreadId: source.toUpperCase(),
                }),
              );

        const replacement = seedHostSession(h.deps, {
          id: "host-replacement",
        }).host;

        const replacementProject = seedProjectWithSource(h.deps, {
          hostId: replacement.id,
          path: cwd,
          name: "Re-enrolled",
        });

        const migrated = {
          cwd,
          hostId: replacement.id,
          projectId: replacementProject.project.id,
        };

        const body = importRequest({
          ...migrated,
          sourceProviderThreadId: source,
        });

        const mark =
          via === "identity"
            ? { protectionScopeJson: '{"access":"private"}' }
            : { protectionDigest: "protected" };

        h.db.update(threads).set(mark).where(eq(threads.id, id)).run();
        const reader = getThread(h.db, id)!.ownerUserId;

        const tombstones = h.db.select().from(protectedNativeSessions).all();
        expect(tombstones).toContainEqual({
          providerId: "codex",
          sessionId: source.toUpperCase(),
        });
        h.db.delete(protectedNativeSessions).run();
        expect(nativeSessionExclusions(h.db, replacement.id, reader).size).toBe(
          1,
        );
        expect((await postImport(h, body)).status).toBe(403);
        h.db.insert(protectedNativeSessions).values(tombstones).run();
        h.db.delete(threads).where(eq(threads.id, id)).run();

        for (const { hostId, projectId } of [args, migrated]) {
          const reply = await postImport(h, { ...body, hostId, projectId });
          expect(reply.status).toBe(403);
          expect(await reply.text()).not.toContain(source);
          expect(nativeSessionExclusions(h.db, hostId, reader).size).toBe(1);
        }

        expect(h.db.select().from(nativeThreadImports).all()).toEqual([]);
        expect(
          await importOk(
            h,
            importRequest({
              ...migrated,
              sourceProviderThreadId: "public-control",
            }),
          ),
        ).toBeTruthy();
      });
    },
  );
  it.each(["protected", "hidden"] as const)(
    "refuses an import when the source becomes %s before copying turns",
    async (cause) => {
      await withTestHarness(async (h) => {
        const cwd = "/tmp/native-stale";
        const { host, project } = seedImportTarget(h, cwd);

        const protect =
          cause === "hidden"
            ? "UPDATE threads SET visibility = 'hidden' WHERE id = NEW.thread_id;"
            : `INSERT INTO protected_native_sessions(provider_id,session_id)
          VALUES (NEW.provider_id, upper(NEW.source_provider_thread_id));`;

        h.db.$client
          .exec(`CREATE TEMP TRIGGER protect_during_import AFTER INSERT ON native_thread_imports
        BEGIN
          ${protect}
        END`);

        const body = importRequest({
          cwd,
          hostId: host.id,
          projectId: project.id,
          sourceProviderThreadId: "74fc589c-4043-4f82-ac53-dd879e984da7",
        });

        expect((await postImport(h, body)).status).toBe(403);
        expect(h.db.select().from(nativeThreadImports).all()).toHaveLength(0);
        expect(
          h.db
            .select()
            .from(events)
            .where(eq(events.type, "turn/started"))
            .all(),
        ).toHaveLength(0);
      });
    },
  );
  it("preserves a writer that appears between the source reservation and history transaction", async () => {
    await withTestHarness(async (h) => {
      const cwd = "/tmp/native-writer-after-reservation";
      const { host, project } = seedImportTarget(h, cwd);

      const environment = seedEnvironment(h.deps, {
        hostId: host.id,
        projectId: project.id,
        path: cwd + "-peer",
      });

      const peer = seedThread(h.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const source = "74fc589c-4043-4f82-ac53-dd879e984da7";

      const writer = {
        hostId: host.id,
        providerId: "codex",
        sourceProviderThreadId: source.toUpperCase(),
        ...nextWriterOperation(null),
        threadId: peer.id,
        environmentId: environment.id,
        ownerUserId: peer.ownerUserId,
        profileId: null,
        cwd: environment.path!,
        phase: "chat" as const,
        requestId: "concurrent",
        turnId: null,
      };

      const notify = h.hub.notifyThread.bind(h.hub);
      vi.spyOn(h.hub, "notifyThread").mockImplementation((...args) => {
        notify(...args);
        const [id, kinds] = args;

        if (
          !kinds.includes("thread-created") ||
          !getNativeThreadImport(h.db, id)
        )
          return;
        expect(compareNativeWriter(h.db, null, writer)).toBe(true);
      });

      const body = importRequest({
        cwd,
        hostId: host.id,
        projectId: project.id,
        sourceProviderThreadId: source,
      });

      expect((await postImport(h, body)).status).toBe(403);
      expect(
        nativeWriter(h.db, { ...writer, sourceProviderThreadId: source }),
      ).toEqual(writer);
      expect(h.db.select().from(nativeThreadImports).all()).toEqual([]);
      expect(
        h.db.select().from(events).where(eq(events.type, "turn/started")).all(),
      ).toHaveLength(0);
    });
  });
  it("rechecks active writers and concurrent imports by canonical UUID at the insert transaction", async () => {
    await withTestHarness(async (h) => {
      const cwd = "/tmp/native-claim";
      const { host, project } = seedImportTarget(h, cwd);

      const environment = seedEnvironment(h.deps, {
        hostId: host.id,
        projectId: project.id,
        path: cwd,
      });

      const seed = () =>
        seedThread(h.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });

      const first = seed();
      const second = seed();

      const source = (id: string) => ({
        hostId: host.id,
        providerId: "codex",
        sourceProviderThreadId: id,
        sourcePath: "/native/rollout-" + id + ".jsonl",
        importedAt: Date.now(),
      });

      const insert = (threadId: string, id: string) =>
        h.db.transaction((tx) =>
          insertNativeThreadImportInTransaction(tx, {
            threadId,
            source: source(id),
          }),
        );

      const id = "74fc589c-4043-4f82-ac53-dd879e984da7";
      const other = "74fc589c-4043-4f82-ac53-dd879e984da8";

      const writer = {
        ...source(id.toUpperCase()),
        ...nextWriterOperation(null),
        threadId: first.id,
        environmentId: environment.id,
        ownerUserId: first.ownerUserId,
        profileId: null,
        cwd,
        phase: "chat" as const,
        requestId: "req",
        turnId: null,
      };

      expect(compareNativeWriter(h.db, null, writer)).toBe(true);
      expect(() => insert(second.id, id)).toThrow(
        NativeSessionUnavailableError,
      );
      expect(nativeWriter(h.db, source(id))).toEqual(writer);
      insert(first.id, other.toUpperCase());
      expect(() => insert(second.id, other)).toThrow(
        NativeThreadImportConflictError,
      );
      expect(getNativeThreadImport(h.db, second.id)).toBeNull();
    });
  });
  it("creates an idle thread with original times, seeded history and no attention", async () => {
    await withTestHarness(async (harness) => {
      const path = "/tmp/native-import-idle";
      const { host, project } = seedImportTarget(harness, path);
      const importStartedAt = Date.now();

      const threadId = await importOk(
        harness,
        importRequest({
          cwd: path,
          hostId: host.id,
          projectId: project.id,
          sourceProviderThreadId: "codex-source-idle",
        }),
      );

      await settleImport(harness, threadId);

      const thread = getThread(harness.db, threadId);
      expect(thread).toMatchObject({
        createdAt: CREATED_AT,
        latestAttentionAt: LAST_MESSAGE_AT,
        lastReadAt: LAST_MESSAGE_AT,
        title: "Fix the relay reconnect",
      });
      expect(thread?.updatedAt).toBeGreaterThanOrEqual(importStartedAt);

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${threadId}/timeline`,
      );

      expect(timelineResponse.status).toBe(200);

      const timeline = threadTimelineResponseSchema.parse(
        await readJson(timelineResponse),
      );

      const conversation = timeline.rows.flatMap((row) =>
        row.kind === "conversation" ? [row.text] : [],
      );

      expect(conversation).toEqual([
        "Why does the relay drop after sleep?",
        "The socket is not re-armed after wake.",
        "Patch it",
        "Patched the re-arm.",
      ]);

      const events = listEvents(harness.db, { threadId });
      expect(events.some((event) => event.type === "thread/identity")).toBe(
        false,
      );
      expect(
        events
          .filter((event) => event.type === "client/turn/requested")
          .map((event) => event.createdAt),
      ).toEqual([CREATED_AT, LAST_MESSAGE_AT - 30_000]);

      expect(
        harness.db
          .select()
          .from(threadReceipts)
          .where(eq(threadReceipts.threadId, threadId))
          .all(),
      ).toEqual([]);
      expect(
        harness.db
          .select()
          .from(threadOwnerInputs)
          .where(eq(threadOwnerInputs.threadId, threadId))
          .all(),
      ).toEqual([]);
    });
  });

  it("reports a second import of the same source as already claimed", async () => {
    await withTestHarness(async (harness) => {
      const path = "/tmp/native-import-twice";
      const { host, project } = seedImportTarget(harness, path);

      const request = importRequest({
        cwd: path,
        hostId: host.id,
        projectId: project.id,
        sourceProviderThreadId: "codex-source-twice",
      });

      const threadId = await importOk(harness, request);
      const second = await postImport(harness, request);

      expect(second.status).toBe(200);
      expect(await readJson(second)).toEqual({
        kind: "already-claimed",
        threadId,
        via: "import",
      });
    });
  });

  it("refuses a source that another thread already owns through its identity", async () => {
    await withTestHarness(async (harness) => {
      const path = "/tmp/native-import-owned";
      const { host, project } = seedImportTarget(harness, path);

      const owner = seedIdentityOwner(harness, {
        hostId: host.id,
        path,
        projectId: project.id,
        source: "codex-source-owned",
      });

      const response = await postImport(
        harness,
        importRequest({
          cwd: path,
          hostId: host.id,
          projectId: project.id,
          sourceProviderThreadId: "codex-source-owned",
        }),
      );

      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({
        kind: "already-claimed",
        threadId: owner.id,
        via: "identity",
      });
      expect(harness.db.select().from(nativeThreadImports).all()).toEqual([]);
    });
  });

  it("lists import and identity claims for the host and provider", async () => {
    await withTestHarness(async (harness) => {
      const path = "/tmp/native-import-claims";
      const { host, project } = seedImportTarget(harness, path);

      const owner = seedIdentityOwner(harness, {
        hostId: host.id,
        path,
        projectId: project.id,
        source: "codex-identity-claim",
      });

      const importedId = await importOk(
        harness,
        importRequest({
          cwd: path,
          hostId: host.id,
          projectId: project.id,
          sourceProviderThreadId: "codex-import-claim",
        }),
      );

      const response = await harness.app.request(
        `/api/v1/threads/native-sessions?hostId=${host.id}&providerId=codex`,
      );

      expect(response.status).toBe(200);

      const body = nativeSessionClaimsResponseSchema.parse(
        await readJson(response),
      );

      expect(body.claimed).toEqual(
        expect.arrayContaining([
          {
            sourceProviderThreadId: "codex-import-claim",
            threadId: importedId,
            via: "import",
          },
          {
            sourceProviderThreadId: "codex-identity-claim",
            threadId: owner.id,
            via: "identity",
          },
        ]),
      );
      expect(body.claimed).toHaveLength(2);

      const otherProvider = await harness.app.request(
        `/api/v1/threads/native-sessions?hostId=${host.id}&providerId=claude-code`,
      );

      expect(await readJson(otherProvider)).toEqual({ claimed: [] });
    });
  });

  it("forks the source on the first send and resumes the fork afterwards", async () => {
    await withTestHarness(async (harness) => {
      const path = "/tmp/native-import-send";
      const { host, project } = seedImportTarget(harness, path);

      const threadId = await importOk(
        harness,
        importRequest({
          cwd: path,
          hostId: host.id,
          projectId: project.id,
          sourceProviderThreadId: "codex-source-send",
        }),
      );

      await settleImport(harness, threadId);

      await sendText(harness, threadId, "Continue from here");

      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === threadId,
      );

      if (start.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }

      expect(start.command.fork).toEqual({
        sourceProviderThreadId: "codex-source-send",
        restoreArchivedSource: false,
      });

      await reportQueuedCommandSuccess(harness, start, {
        providerThreadId: "codex-forked-session",
      });
      seedThreadIdentity(harness.deps, {
        threadId,
        environmentId: getThread(harness.db, threadId)?.environmentId ?? null,
        providerThreadId: "codex-forked-session",
      });
      applyLoggedThreadLifecycleEvent(harness.deps, {
        threadId,
        event: { type: "run.succeeded" },
      });
      await waitForIdle(harness, threadId);

      await sendText(harness, threadId, "And one more thing");

      const next = await waitForQueuedCommandAfter(
        harness,
        start.row.cursor,
        ({ command }) =>
          (command.type === "turn.submit" || command.type === "thread.start") &&
          command.threadId === threadId,
      );

      expect(next.command.type).toBe("turn.submit");

      for (const [command, sessionId] of [
        [start.command, "codex-source-send"],
        [next.command, "codex-forked-session"],
      ] as const) {
        const admit = () =>
          assertSharedCommandAdmission(
            harness.db,
            harness.hub,
            host.id,
            command,
          );

        expect(admit).not.toThrow();
        harness.db
          .insert(protectedNativeSessions)
          .values({ providerId: "codex", sessionId })
          .run();
        expect(admit).toThrow("Protected execution");
      }
    });
  });

  it("refuses to fork an imported chat that never sent, so the native session is never cloned", async () => {
    await withTestHarness(async (harness) => {
      const path = "/tmp/native-import-fork-copy";
      const { host, project } = seedImportTarget(harness, path);

      const threadId = await importOk(
        harness,
        importRequest({
          cwd: path,
          hostId: host.id,
          projectId: project.id,
          sourceProviderThreadId: "codex-source-fork-copy",
        }),
      );

      await settleImport(harness, threadId);

      const lastSeededCompletion = listEvents(harness.db, { threadId })
        .filter((event) => event.type === "turn/completed")
        .at(-1);

      if (lastSeededCompletion === undefined) {
        throw new Error("Expected the imported last turn completion");
      }

      for (const body of [
        { sourceThreadId: threadId },
        {
          sourceThreadId: threadId,
          sourceSeqEnd: lastSeededCompletion.sequence,
        },
      ]) {
        const response = await harness.app.request("/api/v1/threads/fork", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });

        expect(response.status).toBe(400);
        expect(await readJson(response)).toMatchObject({
          code: "fork_source_session_unavailable",
        });
      }
    });
  });

  it("starts fresh after the first imported message is edited, even when that start fails", async () => {
    await withTestHarness(async (harness) => {
      const path = "/tmp/native-import-edit";
      const { host, project } = seedImportTarget(harness, path);

      const threadId = await importOk(
        harness,
        importRequest({
          cwd: path,
          hostId: host.id,
          projectId: project.id,
          sourceProviderThreadId: "codex-source-edit",
        }),
      );

      await settleImport(harness, threadId);

      const firstRequest = listEvents(harness.db, { threadId }).find(
        (event) => event.type === "client/turn/requested",
      );

      if (firstRequest === undefined) {
        throw new Error("Expected the imported first turn request");
      }

      const edit = await harness.app.request(
        `/api/v1/threads/${threadId}/edit-message`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            operationId: "edit-op-native-import",
            expectedRequestSequence: firstRequest.sequence,
            input: textInput("Ask something else instead"),
          }),
        },
      );

      expect(edit.status, await edit.clone().text()).toBe(200);

      const editedStart = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === threadId,
      );

      if (editedStart.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }

      expect(editedStart.command.fork).toBeUndefined();

      applyLoggedThreadLifecycleEvent(harness.deps, {
        threadId,
        event: { type: "run.failed" },
      });
      await expect
        .poll(() => getThread(harness.db, threadId)?.status)
        .toBe("error");

      await sendText(harness, threadId, "Try again");

      const retry = await waitForQueuedCommandAfter(
        harness,
        editedStart.row.cursor,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === threadId,
      );

      if (retry.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }

      expect(retry.command.fork).toBeUndefined();
    });
  });

  it("forks the source when the first send reprovisions an errored environment", async () => {
    await withTestHarness(async (harness) => {
      const path = "/tmp/native-import-reprovision";
      const { host, project } = seedImportTarget(harness, path);

      const threadId = await importOk(
        harness,
        importRequest({
          cwd: path,
          hostId: host.id,
          projectId: project.id,
          sourceProviderThreadId: "codex-source-reprovision",
        }),
      );

      await settleImport(harness, threadId);

      const environmentId = getThread(harness.db, threadId)?.environmentId;

      if (environmentId === null || environmentId === undefined) {
        throw new Error("Expected the imported thread to have an environment");
      }

      harness.db
        .update(environments)
        .set({ status: "error" })
        .where(eq(environments.id, environmentId))
        .run();

      await sendText(harness, threadId, "Continue after the error");
      await reportNextEnvironmentAttachSuccess(harness, threadId);

      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === threadId,
      );

      if (start.command.type !== "thread.start") {
        throw new Error("Expected thread.start");
      }

      expect(start.command.fork).toEqual({
        sourceProviderThreadId: "codex-source-reprovision",
        restoreArchivedSource: false,
      });
    });
  });

  it("removes the import record when seeding fails so a retry imports", async () => {
    await withTestHarness(async (harness) => {
      const path = "/tmp/native-import-failure";
      const { host, project } = seedImportTarget(harness, path);

      const request = importRequest({
        cwd: path,
        hostId: host.id,
        projectId: project.id,
        sourceProviderThreadId: "codex-source-failure",
      });

      const notifyThread = harness.deps.hub.notifyThread.bind(harness.deps.hub);
      let failed = false;

      vi.spyOn(harness.deps.hub, "notifyThread").mockImplementation(
        (threadId, types, metadata) => {
          if (!failed && types.includes("events-appended")) {
            failed = true;
            throw new Error("Seeding notification failed");
          }

          notifyThread(threadId, types, metadata);
        },
      );

      const response = await postImport(harness, request);
      expect(response.status).toBe(500);
      expect(failed).toBe(true);
      expect(harness.db.select().from(nativeThreadImports).all()).toEqual([]);

      const retriedId = await importOk(harness, request);
      expect(getNativeThreadImport(harness.db, retriedId)).toMatchObject({
        sourceProviderThreadId: "codex-source-failure",
      });
    });
  });
});
