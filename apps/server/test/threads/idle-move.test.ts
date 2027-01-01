import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as fileTransfer from "@omnyo/process-utils/file-transfer";
import { connectLan, requestLanFile } from "@omnyo/process-utils/lan-route";
import { registerLanListener } from "../../src/services/machines/lan-listener.js";
import {
  recordProjectAttachment,
  insertEvents,
  noopNotifier,
  createEventId,
  getEnvironment,
  getPreparingEnvironment,
  getLastStoredProviderThreadId,
  getThread,
  listEvents,
  listQueuedThreadMessages,
  LOCAL_OWNER_USER_ID,
  threadIdleMoves,
  getThreadPluginMetadata,
} from "@omnyo/db";
import type { PluginHookName } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-extension-bridge.js";
import { appendThreadEvent } from "../../src/services/threads/thread-events.js";
import {
  THREAD_CONTEXT_CLEAR_OPERATION,
  threadScope,
  turnScope,
  PERSONAL_PROJECT_ID,
  managedFileKey,
} from "@omnyo/domain";
import { expect, it, onTestFinished, vi } from "vitest";
import { validatePluginEnvironmentProviderDeclaration } from "@omnyo/plugin-sdk/internal/host-policy";
import {
  setPluginEnvironmentProviderBridge,
  type PluginEnvironmentProviderRecord,
} from "../../src/services/plugins/plugin-extension-bridge.js";
import { clearAllThreadProvisionSchedules } from "../../src/services/threads/thread-startup-store.js";
import {
  clearThreadPluginInstructionSnapshots,
  resolveThreadPluginInstructionContributions,
} from "../../src/services/threads/thread-runtime-config.js";
import { providerOperations } from "../helpers/provider-decisions.js";
import {
  moveIdleThread,
  listIdleMachines,
  recoverIdleMoves,
} from "../../src/services/threads/idle-move.js";
import { pendingIdleHistory } from "../../src/services/threads/idle-move-state.js";
import { installFakePersonalWorkspaceProvider } from "../helpers/environment-provider.js";
import {
  seedEnvironment,
  seedHostSession,
  seedPrimaryHost,
  seedQueuedMessage,
  seedThread,
  seedThreadIdentity,
  seedProjectWithSource,
  seedTurnStarted,
} from "../helpers/seed.js";
import {
  listQueuedCommands,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  buildTurnHeaderEvents,
  seedTimelineTurns,
} from "../helpers/timeline-scenario.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const ready = { agentReady: async () => true, modelOffered: async () => true };

const from = "host-origin";

const to = "host-target";

async function setup(h: TestAppHarness, history = true) {
  seedHostSession(h.deps, { id: from, name: "Origin" });
  seedHostSession(h.deps, { id: to, name: "Target" });
  installFakePersonalWorkspaceProvider(() => ({
    action: "ready",
    environment: { type: "host", hostId: to, path: "/tmp/idle-destination" },
  }));

  const environment = seedEnvironment(h.deps, {
    hostId: from,
    projectId: PERSONAL_PROJECT_ID,
    environmentProviderId: "personal-workspace",
  });

  const thread = seedThread(h.deps, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: environment.id,
    status: "idle",
  });

  if (history) {
    seedTimelineTurns(h.db, thread, {
      itemsPerTurn: [0],
      completeLastTurn: true,
    });
    seedThreadIdentity(h.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      providerThreadId: "source-session",
    });
    expect(getLastStoredProviderThreadId(h.db, thread.id)).toBe(
      "source-session",
    );
  }

  const owner = { threadId: thread.id, ownerUserId: LOCAL_OWNER_USER_ID };
  const listing = await listIdleMachines(h.deps, owner);
  expect(listing?.machines.find((m) => m.hostId === to)).toMatchObject({
    eligible: true,
  });

  const args = {
    ...owner,
    kind: "move" as const,
    moveId: randomUUID(),
    hostId: to,
    expectedHostId: from,
    expectedEnvironmentId: environment.id,
    expectedSequence: listing!.sequence,
    includeLocalEdits: false,
  };

  return { owner, environment, thread, args };
}

function send(h: TestAppHarness, id: string, expectedEnvironmentId: string) {
  return h.app.request("/api/v1/threads/" + id + "/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      input: textInput("What next?"),
      model: "gpt-5",
      expectedEnvironmentId,
      mode: "auto",
    }),
  });
}

it
  .runIf(process.platform === "darwin")
  .each(["download", "reuse", "corrupt", "cancel"])(
  "pre-stages only on selection and gates the move on both checks (%s)",
  async (scenario) => {
    await withTestHarness(async (h) => {
      const { owner, thread, args, environment } = await setup(h, false);
      const session = h.deps.hub.getDaemonSessionIdForHost(to)!;
      h.deps.hub.recordManagedFileSupport(session);
      seedPrimaryHost(h.deps, to);
      const body = Buffer.from("original recording");
      const sha256 = createHash("sha256").update(body).digest("hex");
      const id = randomUUID();

      const path = managedFileKey({
        threadId: thread.id,
        hostId: from,
        id,
        sha256,
        sizeBytes: body.length,
      });

      const projectId = thread.projectId;

      const directory = join(
        h.deps.config.dataDir,
        "attachments",
        ".managed-v1",
        id,
      );

      await mkdir(directory, { recursive: true });
      recordProjectAttachment(h.db, {
        projectId,
        storedPath: path,
        originalName: "recording.mov",
        sizeBytes: body.length,
        mimeType: null,
        createdAt: Date.now(),
        readyAt: Date.now(),
        ownerUserId: owner.ownerUserId,
      });
      const headers = buildTurnHeaderEvents({ turn: 1, turnId: "turn-1" });
      const first = headers[0]!;
      first.data = JSON.stringify({
        ...JSON.parse(first.data),
        input: [
          ...textInput("Original file"),
          {
            type: "localFile",
            name: "recording.mov",
            path,
            sourceProjectId: projectId,
            sizeBytes: body.length,
          },
        ],
      });
      insertEvents(h.db, noopNotifier, [
        ...headers.map((e, i) => ({
          ...e,
          threadId: thread.id,
          sequence: i + 1,
        })),
        {
          type: "turn/completed",
          threadId: thread.id,
          sequence: 4,
          scope: turnScope("turn-1"),
          providerThreadId: "provider-root",
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify({
            status: "completed",
            providerThreadId: "provider-root",
          }),
        },
      ]);
      const missing = await listIdleMachines(h.deps, owner);
      expect(missing?.machines.find((m) => m.hostId === to)).toMatchObject({
        eligible: false,
        reason: expect.stringContaining("recording.mov"),
      });
      expect(getThread(h.db, thread.id)?.environmentId).toBe(environment.id);
      await writeFile(join(directory, "original"), body);
      const listing = await listIdleMachines(h.deps, owner);
      expect(listing?.machines.find((m) => m.hostId === to)).toMatchObject({
        eligible: true,
        reason: expect.stringContaining("1 attached file"),
      });

      expect(listQueuedCommands(h, "host.stage_managed_file")).toHaveLength(0);
      expect(getPreparingEnvironment(h.db, thread.id)).toBeNull();

      // INVARIANT: Only local checks and workspace creation may proceed while verification is pending.
      let release!: () => void;

      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });

      let requested!: () => void;

      const requestSeen = new Promise<void>((resolve) => {
        requested = resolve;
      });

      const matches = fileTransfer.matchesManagedFile;

      const verifying = vi
        .spyOn(fileTransfer, "matchesManagedFile")
        .mockImplementationOnce(async (...params) => {
          await gate;

          return matches(...params);
        });

      const close = registerLanListener(
        h.deps,
        (request) => {
          if (request.method === "GET") requested();

          return h.rawApp.fetch(request);
        },
        { loopbackOnly: true },
      );

      const stage = async (index: number) => {
        const job = await waitForQueuedCommand(
          h,
          (q) => q.command.type === "host.stage_managed_file",
          5000,
        );

        if (job.command.type !== "host.stage_managed_file")
          throw Error("Missing transfer");
        expect(job.row.hostId).toBe(to);
        expect(job.command).toMatchObject({
          threadId: thread.id,
          id,
          sha256,
          sizeBytes: body.length,
        });

        if (!index) {
          expect(verifying).toHaveBeenCalledTimes(1);
          await vi.waitFor(() => {
            expect(getPreparingEnvironment(h.db, thread.id)?.status).toBe(
              "provisioning",
            );
          });
          expect(listQueuedCommands(h, "environment.attach")).toHaveLength(0);
        }

        if (!index && (scenario === "download" || scenario === "corrupt")) {
          const lan = await connectLan(job.command.endpoint);

          try {
            const response = requestLanFile(
              lan,
              "/internal/managed-files/" + id,
              {
                method: "GET",
                headers: { "x-omnyo-file-grant": job.command.grant },
              },
            );

            await requestSeen;

            if (scenario === "corrupt")
              await writeFile(
                join(directory, "original"),
                Buffer.alloc(body.length),
              );
            release();
            const received = await response;

            if (scenario === "corrupt") {
              expect(received.status).toBe(403);
              expect(await received.text()).toBe("");

              return;
            }

            expect(received.status).toBe(200);
            expect(Buffer.from(await received.arrayBuffer())).toEqual(body);
          } finally {
            lan.agent.destroy();
          }
        }

        await reportQueuedCommandSuccess(h, job, {
          path: "/target/verified-" + index + ".mov",
        });
      };

      try {
        const moving = moveIdleThread(
          h.deps,
          { ...args, expectedSequence: listing!.sequence },
          ready,
        );

        await stage(0);

        if (scenario === "reuse" || scenario === "cancel") {
          expect(listQueuedCommands(h, "environment.attach")).toHaveLength(0);

          if (scenario === "cancel")
            await moveIdleThread(h.deps, {
              ...owner,
              kind: "cancel",
              moveId: args.moveId,
            });
          release();
        }

        if (scenario === "corrupt" || scenario === "cancel") {
          expect(await moving).toMatchObject({
            kind: scenario === "cancel" ? "cancelled" : "failed",
          });
          expect(getThread(h.db, thread.id)?.environmentId).toBe(
            environment.id,
          );
          expect(listQueuedCommands(h, "environment.attach")).toHaveLength(0);
          expect(listQueuedCommands(h, "thread.start")).toHaveLength(0);

          return;
        }

        const attach = await waitForQueuedCommand(
          h,
          (q) => q.command.type === "environment.attach",
          4000,
        );

        if (attach.command.type !== "environment.attach")
          throw Error("Missing attach");
        expect(getThread(h.db, thread.id)?.environmentId).toBe(environment.id);
        await reportQueuedCommandSuccess(h, attach, {
          path: attach.command.path,
          isGitRepo: false,
          isWorktree: false,
          branchName: null,
          defaultBranch: null,
          transcript: [],
        });
        expect(await moving).toMatchObject({ kind: "moved" });
        const moved = getThread(h.db, thread.id)!;
        expect(moved.status).toBe("idle");
        expect(
          listEvents(h.db, { threadId: thread.id }).filter(
            (e) => e.type === "client/turn/requested",
          ),
        ).toHaveLength(1);
        const sending = send(h, thread.id, moved.environmentId!);
        await stage(1);
        expect((await sending).status).toBe(200);

        const start = await waitForQueuedCommand(
          h,
          (q) => q.command.type === "thread.start",
          4000,
        );

        expect(start.row.hostId).toBe(to);

        expect(JSON.stringify(start.command)).toContain(
          "/target/verified-1.mov",
        );
        expect(JSON.stringify(start.command)).not.toContain(
          "/target/verified-0.mov",
        );
        await reportQueuedCommandSuccess(h, start, {
          providerThreadId: "new-host",
        });
      } finally {
        release();
        verifying.mockRestore();
        await close();
      }
    });
  },
  25000,
);

it.each([true, false])(
  "publishes an idle destination without an agent, with history %s",
  async (history) => {
    await withTestHarness(async (h) => {
      const { owner, thread, args, environment } = await setup(h, history);

      const listing = await h.app.request(
        "/api/v1/threads/" + thread.id + "/idle-machines",
      );

      expect(listing.status).toBe(200);

      const initial = listEvents(h.db, { threadId: thread.id }).filter(
        (e) => e.type === "client/turn/requested",
      ).length;

      const pending = moveIdleThread(h.deps, args, ready);

      const attach = await waitForQueuedCommand(
        h,
        (q) => q.command.type === "environment.attach",
        4000,
      );

      if (attach.command.type !== "environment.attach")
        throw Error("Missing attach");
      expect(attach.row.hostId).toBe(to);
      expect(getThread(h.db, thread.id)?.environmentId).toBe(environment.id);
      expect(await moveIdleThread(h.deps, args, ready)).toMatchObject({
        kind: "preparing",
      });
      expect((await send(h, thread.id, environment.id)).status).toBe(409);
      await reportQueuedCommandSuccess(h, attach, {
        path: attach.command.path,
        isGitRepo: false,
        isWorktree: false,
        branchName: null,
        defaultBranch: null,
        transcript: [],
      });
      expect(await pending).toMatchObject({ kind: "moved" });
      expect(await moveIdleThread(h.deps, args, ready)).toMatchObject({
        kind: "moved",
      });
      expect(
        await moveIdleThread(h.deps, {
          ...owner,
          kind: "cancel",
          moveId: args.moveId,
        }),
      ).toMatchObject({ kind: "moved" });
      await expect(
        moveIdleThread(h.deps, { ...args, hostId: "different" }, ready),
      ).rejects.toThrow("different request");
      const moved = getThread(h.db, thread.id)!;
      expect(moved.status).toBe("idle");

      const moves = await h.app.request(
        "/api/v1/threads/" + thread.id + "/machine-moves",
      );

      expect(await moves.json()).toEqual([
        {
          sequence: expect.any(Number),
          createdAt: expect.any(Number),
          message: "Moved from Origin to Target.",
        },
      ]);
      expect(getEnvironment(h.db, moved.environmentId!)?.hostId).toBe(to);
      expect(
        getThreadPluginMetadata(h.db, thread.id, "concurrency-limit").metadata
          .machinePinned,
      ).toBe(true);
      expect(listQueuedThreadMessages(h.db, thread.id)).toHaveLength(0);
      expect(
        listEvents(h.db, { threadId: thread.id }).filter(
          (e) => e.type === "client/turn/requested",
        ),
      ).toHaveLength(initial);
      expect(getLastStoredProviderThreadId(h.db, thread.id)).toBeNull();
      expect(pendingIdleHistory(h.db, thread.id)).not.toBeNull();
      expect((await send(h, thread.id, environment.id)).status).toBe(409);

      const unsafe = await h.app.request(
        "/api/v1/threads/" + thread.id + "/send",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "localFile", path: "/tmp/old.txt" }],
            expectedEnvironmentId: moved.environmentId,
            mode: "auto",
          }),
        },
      );

      expect(unsafe.status).toBe(409);
      expect(pendingIdleHistory(h.db, thread.id)).not.toBeNull();
      const response = await send(h, thread.id, moved.environmentId!);
      expect(response.status).toBe(200);

      const start = await waitForQueuedCommand(
        h,
        (q) => q.command.type === "thread.start",
        4000,
      );

      expect(start.row.hostId).toBe(to);

      if (history)
        expect(JSON.stringify(start.command)).toContain(environment.id);
      expect(start.command).toMatchObject({
        threadId: thread.id,
        input: [
          ...(history
            ? [{ text: expect.stringContaining("User message 1") }]
            : []),
          { text: "What next?" },
        ],
      });
      await reportQueuedCommandSuccess(h, start, {
        providerThreadId: "destination-session",
      });
      seedTurnStarted(h.deps, {
        threadId: thread.id,
        environmentId: moved.environmentId,
        turnId: "first-at-target",
        providerThreadId: "destination-session",
      });
      expect(pendingIdleHistory(h.db, thread.id)).toBeNull();
    });
  },
);

it("keeps the original and refuses a claimed or scheduled queue item", async () => {
  await withTestHarness(async (h) => {
    const { args, thread, environment } = await setup(h);
    seedQueuedMessage(h.deps, {
      threadId: thread.id,
      content: textInput("Later"),
      sendAt: Date.now() + 60000,
    });
    await expect(moveIdleThread(h.deps, args, ready)).rejects.toThrow("queue");
    expect(listQueuedThreadMessages(h.db, thread.id)).toHaveLength(1);
    expect(getThread(h.db, thread.id)?.environmentId).toBe(environment.id);
  });
});

it("returns only completed moves for this thread, newest first", async () => {
  await withTestHarness(async (h) => {
    const { thread } = await setup(h);
    const path = "/api/v1/threads/" + thread.id + "/machine-moves";

    expect(await (await h.app.request(path)).json()).toEqual([]);

    for (const [operation, status, message] of [
      ["idle_machine_move", "completed", "Idle on Origin."],
      ["machine_placement", "failed", "Failed."],
      [THREAD_CONTEXT_CLEAR_OPERATION, "completed", "Cleared."],
      [
        "machine_placement",
        "completed",
        "Started on Target because Origin was full.",
      ],
    ] as const) {
      appendThreadEvent(h.deps, {
        type: "system/operation",
        threadId: thread.id,
        environmentId: thread.environmentId,
        scope: threadScope(),
        data: { operation, operationId: createEventId(), status, message },
      });
    }

    expect(await (await h.app.request(path)).json()).toEqual([
      expect.objectContaining({
        message: "Started on Target because Origin was full.",
      }),
      expect.objectContaining({ message: "Idle on Origin." }),
    ]);
    expect(
      (await h.app.request("/api/v1/threads/missing/machine-moves")).status,
    ).toBe(404);
  });
});

it("rejects forged caller metadata, non-owners and stale listings", async () => {
  await withTestHarness(async (h) => {
    const { args, thread } = await setup(h);
    await expect(
      moveIdleThread(h.deps, { ...args, ownerUserId: "other" }, ready),
    ).rejects.toThrow();
    await expect(
      moveIdleThread(
        h.deps,
        { ...args, expectedSequence: args.expectedSequence + 1 },
        ready,
      ),
    ).rejects.toThrow("changed");

    const response = await h.app.request(
      "/api/v1/threads/" + thread.id + "/idle-move",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...args, initiator: { kind: "person" } }),
      },
    );

    expect(response.status).toBe(400);
  });
});

it("rejects a second choice, cancels and ignores late preparation", async () => {
  await withTestHarness(async (h) => {
    const { owner, args, thread, environment } = await setup(h);
    let unblock!: (ok: boolean) => void;

    const gate = new Promise<boolean>((resolve) => {
      unblock = resolve;
    });

    const move = moveIdleThread(h.deps, args, {
      ...ready,
      agentReady: () => gate,
    });

    await expect(
      moveIdleThread(h.deps, { ...args, moveId: randomUUID() }, ready),
    ).rejects.toThrow();
    await moveIdleThread(h.deps, {
      ...owner,
      kind: "cancel",
      moveId: args.moveId,
    });
    unblock(true);
    expect(await move).toMatchObject({ kind: "cancelled" });
    expect(getThread(h.db, thread.id)?.environmentId).toBe(environment.id);
  });
});

it("reconciles an interrupted attempt without creating another workspace", async () => {
  await withTestHarness(async (h) => {
    const { owner, args, thread } = await setup(h);
    h.db
      .insert(threadIdleMoves)
      .values({
        threadId: thread.id,
        moveId: args.moveId,
        targetHostId: to,
        status: "preparing",
        request: "[]",
        createdAt: Date.now(),
      })
      .run();
    recoverIdleMoves(h.deps);

    const result = await moveIdleThread(h.deps, {
      ...owner,
      kind: "status",
      moveId: args.moveId,
    });

    expect(result.kind).toBe("failed");
    expect(getThread(h.db, thread.id)?.environmentId).toBe(
      thread.environmentId,
    );
  });
});

it("refuses incompatible models and preserves the original preference", async () => {
  await withTestHarness(async (h) => {
    const { args, thread, environment } = await setup(h);

    const reply = await moveIdleThread(h.deps, args, {
      ...ready,
      modelOffered: async () => false,
    });

    expect(reply).toMatchObject({
      kind: "failed",
      message: expect.stringMatching(/model/),
    });
    expect(getThread(h.db, thread.id)?.environmentId).toBe(environment.id);
    expect(
      getThreadPluginMetadata(h.db, thread.id, "concurrency-limit").metadata
        .machinePinned,
    ).toBeUndefined();
    expect(pendingIdleHistory(h.db, thread.id)).toBeNull();
  });
});

it("rechecks the queue at publication if an independent writer admitted work", async () => {
  await withTestHarness(async (h) => {
    const { args, thread, environment } = await setup(h);
    const pending = moveIdleThread(h.deps, args, ready);

    const attach = await waitForQueuedCommand(
      h,
      (q) => q.command.type === "environment.attach",
      4000,
    );

    if (attach.command.type !== "environment.attach")
      throw Error("Missing attach");
    seedQueuedMessage(h.deps, {
      threadId: thread.id,
      content: textInput("Unrelated work"),
      sendAt: Date.now() + 60000,
    });
    await reportQueuedCommandSuccess(h, attach, {
      path: attach.command.path,
      isGitRepo: false,
      isWorktree: false,
      branchName: null,
      defaultBranch: null,
      transcript: [],
    });
    expect(await pending).toMatchObject({ kind: "failed" });
    expect(getThread(h.db, thread.id)?.environmentId).toBe(environment.id);
    expect(listQueuedThreadMessages(h.db, thread.id)).toHaveLength(1);
    expect(pendingIdleHistory(h.db, thread.id)).toBeNull();
  });
});

async function finishWorkspace(h: TestAppHarness) {
  const attach = await waitForQueuedCommand(
    h,
    (q) => q.command.type === "environment.attach",
    4000,
  );

  if (attach.command.type !== "environment.attach")
    throw Error("Missing attach");
  expect(attach.command.initiator).toBeNull();
  await reportQueuedCommandSuccess(h, attach, {
    path: attach.command.path,
    isGitRepo: false,
    isWorktree: false,
    branchName: null,
    defaultBranch: null,
    transcript: [],
  });
}

it("does not reserve a slot and keeps a subsequent wait on the chosen host", async () => {
  await withTestHarness(async (h) => {
    const { args, thread } = await setup(h, false);

    const hooks: { [K in PluginHookName]: PluginHookRegistration<K>[] } = {
      "message.dispatch": [
        {
          pluginId: "concurrency-limit",
          handler: (context) =>
            context.host?.id === to
              ? { action: "wait", reason: "Machine is full" }
              : { action: "proceed" },
        },
      ],
    };

    setPluginHookProvider({
      listHooks: (hook) => hooks[hook],
      invokeHook: (_id, _label, run) => invokePluginInline(run),
      decisionTimeoutMs: 10000,
    });

    try {
      const move = moveIdleThread(h.deps, args, ready);
      await finishWorkspace(h);
      expect(await move).toMatchObject({ kind: "moved" });
      const current = getThread(h.db, thread.id)!;
      expect(current.status).toBe("idle");
      expect(listQueuedThreadMessages(h.db, thread.id)).toHaveLength(0);
      const waiting = await send(h, thread.id, current.environmentId!);
      expect(await waiting.json()).toMatchObject({ delivery: "queued" });
      expect(listQueuedThreadMessages(h.db, thread.id)).toHaveLength(1);
      expect(pendingIdleHistory(h.db, thread.id)).not.toBeNull();
      expect(getThread(h.db, thread.id)?.environmentId).toBe(
        current.environmentId,
      );
    } finally {
      setPluginHookProvider(undefined);
    }
  });
});

it("refuses a live machine-local history attachment, then allows a cleared chat", async () => {
  await withTestHarness(async (h) => {
    const { owner, thread } = await setup(h, false);
    const turnId = "turn-1";
    const headers = buildTurnHeaderEvents({ turn: 1, turnId });
    const first = headers[0]!;
    first.data = JSON.stringify({
      ...JSON.parse(first.data),
      input: [
        ...textInput("Original file"),
        { type: "localFile", path: "/Users/me/video.mov" },
      ],
    });
    insertEvents(h.db, noopNotifier, [
      ...headers.map((e, i) => ({
        ...e,
        threadId: thread.id,
        sequence: i + 1,
      })),
      {
        type: "turn/completed",
        threadId: thread.id,
        sequence: 4,
        scope: turnScope(turnId),
        providerThreadId: "provider-root",
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({
          status: "completed",
          providerThreadId: "provider-root",
        }),
      },
    ]);
    await expect(listIdleMachines(h.deps, owner)).rejects.toThrow(
      "file on the original machine",
    );
    appendThreadEvent(h.deps, {
      type: "system/operation",
      threadId: thread.id,
      environmentId: thread.environmentId,
      scope: threadScope(),
      data: {
        operation: THREAD_CONTEXT_CLEAR_OPERATION,
        operationId: createEventId(),
        status: "completed",
        message: "Cleared.",
      },
    });
    expect((await listIdleMachines(h.deps, owner))?.machines).toContainEqual(
      expect.objectContaining({ hostId: to, eligible: true }),
    );
  });
});

it("prepares a non-Git placeholder once, returns to Origin, and removes the temporary copy", async () => {
  await withTestHarness(async (h) => {
    const third = "host-third";
    seedHostSession(h.deps, { id: from, name: "Origin" });
    seedHostSession(h.deps, { id: to, name: "Target" });
    seedHostSession(h.deps, { id: third, name: "Third" });
    const { project, source } = seedProjectWithSource(h.deps, { hostId: from });

    const environment = seedEnvironment(h.deps, {
      hostId: from,
      projectId: project.id,
      path: source.path,
      isGitRepo: false,
      environmentProviderId: "project-checkout",
      environmentProviderPluginId: "environment-project-checkout",
    });

    const thread = seedThread(h.deps, {
      projectId: project.id,
      environmentId: environment.id,
      status: "idle",
    });

    const owner = { threadId: thread.id, ownerUserId: LOCAL_OWNER_USER_ID };
    const copyContexts: unknown[] = [];
    const removeCopy = vi.fn();

    const copyRecord: PluginEnvironmentProviderRecord = {
      pluginId: "environment-temporary-copy",
      provider: validatePluginEnvironmentProviderDeclaration({
        id: "temporary-copy",
        displayName: "Copy",
        description: "Prepare a temporary copy.",
        icon: "Copy",
        requires: {
          projectCheckout: false,
          gitCheckout: false,
          gitRemote: false,
          projectless: false,
        },
        inputs: z.object({}).passthrough(),
        ...providerOperations((context) => {
          copyContexts.push(context);

          return {
            action: "ready",
            environment: {
              type: "host",
              hostId: to,
              path: "/tmp/agent-workspace",
              ownsPath: true,
            },
          };
        }),
        remove: async () => {
          removeCopy();

          return { status: "removed" as const };
        },
      }),
    };

    const checkoutRecord: PluginEnvironmentProviderRecord = {
      pluginId: "environment-project-checkout",
      provider: validatePluginEnvironmentProviderDeclaration({
        id: "project-checkout",
        displayName: "Project checkout",
        description: "Use the original checkout.",
        icon: "Folder",
        requires: { projectCheckout: true },
        inputs: z.object({}).passthrough(),
        ...providerOperations(() => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: from,
            path: source.path,
            ownsPath: false,
          },
        })),
      }),
    };

    const records = [copyRecord, checkoutRecord];
    setPluginEnvironmentProviderBridge({
      listEnvironmentProviders: () => records,
      getEnvironmentProvider: (id) =>
        records.find((record) => record.provider.id === id),
      invokeProvider: (_pluginId, _label, run) => invokePluginInline(run),
      decisionTimeoutMs: 10_000,
    });
    onTestFinished(() => {
      clearAllThreadProvisionSchedules();
      setPluginEnvironmentProviderBridge(undefined);
    });

    const listing = await listIdleMachines(h.deps, owner);
    expect(listing?.notice).toContain("Project files stay here");
    expect(copyContexts).toHaveLength(0);

    const move = moveIdleThread(
      h.deps,
      {
        ...owner,
        kind: "move",
        moveId: randomUUID(),
        hostId: to,
        expectedHostId: from,
        expectedEnvironmentId: environment.id,
        expectedSequence: listing!.sequence,
        includeLocalEdits: false,
      },
      ready,
    );

    await vi.waitFor(() => {
      expect(copyContexts.length).toBeGreaterThan(0);
    });
    expect(copyContexts[0]).toMatchObject({
      host: { id: to },
      inputs: { sourceHostId: from, folderSourceId: source.id },
    });
    await finishWorkspace(h);
    expect(await move).toMatchObject({ kind: "moved" });

    const onCopy = getThread(h.db, thread.id)!;
    const returnListing = await listIdleMachines(h.deps, owner);
    expect(returnListing?.notice).toContain(
      "Return to the original folder on Origin.",
    );
    expect(
      returnListing?.machines.find((machine) => machine.hostId === from),
    ).toMatchObject({
      eligible: true,
      environmentProviderId: "project-checkout",
    });
    expect(
      returnListing?.machines.find((machine) => machine.hostId === third),
    ).toMatchObject({
      eligible: false,
      reason: expect.stringContaining(
        "Temporary copies can only return to Origin.",
      ),
    });

    const returnMove = moveIdleThread(
      h.deps,
      {
        ...owner,
        kind: "move",
        moveId: randomUUID(),
        hostId: from,
        expectedHostId: to,
        expectedEnvironmentId: onCopy.environmentId!,
        expectedSequence: returnListing!.sequence,
        includeLocalEdits: false,
      },
      ready,
    );

    expect(await returnMove).toMatchObject({ kind: "moved" });
    expect(getThread(h.db, thread.id)?.environmentId).toBe(environment.id);
    expect(
      getThreadPluginMetadata(h.db, thread.id, "concurrency-limit").metadata
        .machinePinned,
    ).toBe(true);
    expect(removeCopy).toHaveBeenCalledTimes(1);
  });
});

it("blocks returning a dirty Git temporary copy, then reuses the original checkout and clears stale instructions when clean", async () => {
  await withTestHarness(async (h) => {
    seedHostSession(h.deps, { id: from, name: "Origin" });
    seedHostSession(h.deps, { id: to, name: "Target" });
    const { project, source } = seedProjectWithSource(h.deps, { hostId: from });

    const originEnvironment = seedEnvironment(h.deps, {
      hostId: from,
      projectId: project.id,
      path: source.path,
      isGitRepo: true,
      environmentProviderId: "project-checkout",
      environmentProviderPluginId: "environment-project-checkout",
    });

    const copyEnvironment = seedEnvironment(h.deps, {
      hostId: to,
      projectId: project.id,
      path: "/tmp/git-copy",
      isGitRepo: true,
      providerOwnsPath: true,
      environmentProviderId: "temporary-copy",
      environmentProviderPluginId: "environment-temporary-copy",
      environmentProviderSelection: {
        machine: { type: "existing", hostId: to },
        inputs: {
          sourceHostId: from,
          sourcePath: source.path,
          includeLocalEdits: false,
          worktree: { branch: { kind: "named", name: "HEAD" } },
        },
      },
    });

    const thread = seedThread(h.deps, {
      projectId: project.id,
      environmentId: copyEnvironment.id,
      status: "idle",
    });

    const owner = { threadId: thread.id, ownerUserId: LOCAL_OWNER_USER_ID };
    const removeCopy = vi.fn();

    const copyRecord: PluginEnvironmentProviderRecord = {
      pluginId: "environment-temporary-copy",
      provider: validatePluginEnvironmentProviderDeclaration({
        id: "temporary-copy",
        displayName: "Copy",
        description: "Prepare a temporary copy.",
        icon: "Copy",
        requires: {
          projectCheckout: false,
          gitCheckout: false,
          gitRemote: false,
          projectless: false,
        },
        inputs: z.object({}).passthrough(),
        ...providerOperations(() => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: to,
            path: "/tmp/git-copy",
            ownsPath: true,
          },
        })),
        remove: async () => {
          removeCopy();

          return { status: "removed" as const };
        },
      }),
    };

    const checkoutRecord: PluginEnvironmentProviderRecord = {
      pluginId: "environment-project-checkout",
      provider: validatePluginEnvironmentProviderDeclaration({
        id: "project-checkout",
        displayName: "Project checkout",
        description: "Use the original checkout.",
        icon: "Folder",
        requires: { projectCheckout: true },
        inputs: z.object({}).passthrough(),
        ...providerOperations(() => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: from,
            path: source.path,
            ownsPath: false,
          },
        })),
      }),
    };

    const records = [copyRecord, checkoutRecord];
    setPluginEnvironmentProviderBridge({
      listEnvironmentProviders: () => records,
      getEnvironmentProvider: (id) =>
        records.find((record) => record.provider.id === id),
      invokeProvider: (_pluginId, _label, run) => invokePluginInline(run),
      decisionTimeoutMs: 10_000,
    });
    onTestFinished(() => {
      clearAllThreadProvisionSchedules();
      clearThreadPluginInstructionSnapshots();
      setPluginEnvironmentProviderBridge(undefined);
    });

    const instructionProviders = [
      {
        pluginId: "environment-temporary-copy",
        provider: () => "This chat runs in a temporary copy.",
      },
      {
        pluginId: "connect",
        provider: () => "Use managed previews.",
      },
    ];

    expect(
      resolveThreadPluginInstructionContributions({
        threadId: thread.id,
        projectId: project.id,
        environmentProviderPluginId: "environment-temporary-copy",
        logger: h.deps.logger,
        providers: instructionProviders,
      }).map((entry) => entry.pluginId),
    ).toEqual(["environment-temporary-copy", "connect"]);

    const listing = await listIdleMachines(h.deps, owner);
    expect(listing?.notice).toContain(
      "Return to the original checkout on Origin. Commits copy back.",
    );

    const respondWorkspaceStatus = async (dirty: boolean) => {
      const status = await waitForQueuedCommand(
        h,
        (q) => q.command.type === "workspace.status",
        4000,
      );

      await reportQueuedCommandSuccess(h, status, {
        outcome: "available",
        workspaceStatus: {
          workingTree: {
            insertions: 0,
            deletions: 0,
            lineStatsComplete: true,
            fileCount: 0,
            files: [],
            hasUncommittedChanges: dirty,
            state: dirty ? "dirty_uncommitted" : "clean",
          },
          branch: { currentBranch: "main", defaultBranch: "main" },
          checkout: { kind: "branch", branchName: "main", headSha: null },
          mergeBase: null,
        },
      });
    };

    const dirtyMove = moveIdleThread(
      h.deps,
      {
        ...owner,
        kind: "move",
        moveId: randomUUID(),
        hostId: from,
        expectedHostId: to,
        expectedEnvironmentId: copyEnvironment.id,
        expectedSequence: listing!.sequence,
        includeLocalEdits: false,
      },
      ready,
    );

    await respondWorkspaceStatus(true);
    expect(await dirtyMove).toMatchObject({
      kind: "failed",
      message:
        "Commit or discard local edits in the temporary copy before returning.",
    });
    expect(getThread(h.db, thread.id)?.environmentId).toBe(copyEnvironment.id);
    expect(removeCopy).not.toHaveBeenCalled();

    const cleanMove = moveIdleThread(
      h.deps,
      {
        ...owner,
        kind: "move",
        moveId: randomUUID(),
        hostId: from,
        expectedHostId: to,
        expectedEnvironmentId: copyEnvironment.id,
        expectedSequence: listing!.sequence,
        includeLocalEdits: false,
      },
      ready,
    );

    await respondWorkspaceStatus(false);
    await respondWorkspaceStatus(false);
    expect(await cleanMove).toMatchObject({ kind: "moved" });
    expect(getThread(h.db, thread.id)?.environmentId).toBe(
      originEnvironment.id,
    );
    expect(
      getThreadPluginMetadata(h.db, thread.id, "concurrency-limit").metadata
        .machinePinned,
    ).toBe(true);
    expect(removeCopy).toHaveBeenCalledTimes(1);

    expect(
      resolveThreadPluginInstructionContributions({
        threadId: thread.id,
        projectId: project.id,
        environmentProviderPluginId: "environment-project-checkout",
        logger: h.deps.logger,
        providers: instructionProviders,
      }).map((entry) => entry.pluginId),
    ).toEqual(["connect"]);
  });
});

it("refuses moving a git-worktree or a temporary copy whose origin checkout changed", async () => {
  await withTestHarness(async (h) => {
    seedHostSession(h.deps, { id: from, name: "Origin" });
    seedHostSession(h.deps, { id: to, name: "Target" });
    const { project, source } = seedProjectWithSource(h.deps, { hostId: from });

    const worktreeEnv = seedEnvironment(h.deps, {
      hostId: from,
      projectId: project.id,
      path: "/tmp/worktree",
      isGitRepo: true,
      environmentProviderId: "git-worktree",
      environmentProviderPluginId: "environment-git-worktree",
    });

    const worktreeThread = seedThread(h.deps, {
      projectId: project.id,
      environmentId: worktreeEnv.id,
      status: "idle",
    });

    await expect(
      listIdleMachines(h.deps, {
        threadId: worktreeThread.id,
        ownerUserId: LOCAL_OWNER_USER_ID,
      }),
    ).rejects.toThrow("This workspace cannot move to another machine.");

    const staleCopyEnv = seedEnvironment(h.deps, {
      hostId: to,
      projectId: project.id,
      path: "/tmp/stale-copy",
      isGitRepo: true,
      providerOwnsPath: true,
      environmentProviderId: "temporary-copy",
      environmentProviderPluginId: "environment-temporary-copy",
      environmentProviderSelection: {
        machine: { type: "existing", hostId: to },
        inputs: {
          sourceHostId: from,
          sourcePath: `${source.path}-changed`,
          includeLocalEdits: false,
          worktree: { branch: { kind: "named", name: "HEAD" } },
        },
      },
    });

    const staleCopyThread = seedThread(h.deps, {
      projectId: project.id,
      environmentId: staleCopyEnv.id,
      status: "idle",
    });

    await expect(
      listIdleMachines(h.deps, {
        threadId: staleCopyThread.id,
        ownerUserId: LOCAL_OWNER_USER_ID,
      }),
    ).rejects.toThrow(
      "The original checkout changed, so this temporary copy cannot return.",
    );
  });
});
