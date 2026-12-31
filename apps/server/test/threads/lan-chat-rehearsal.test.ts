import { randomUUID, createHash } from "node:crypto";
import { hostname } from "node:os";
import { join, isAbsolute } from "node:path";
import { mkdtemp, rm, stat, statfs, access, writeFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import {
  heartbeatSession,
  getEnvironment,
  getThread,
  LOCAL_OWNER_USER_ID,
  listQueuedThreadMessages,
  getLatestThreadSequence,
} from "@omnyo/db";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import {
  deriveLocalSessionCookieValue,
  LOCAL_AUTH_COOKIE_NAME,
} from "@omnyo/config/local-auth";
import * as fileTransfer from "@omnyo/process-utils/file-transfer";
import * as moveFiles from "../../src/services/threads/idle-move-files.js";
import { isLanFileTarget } from "@omnyo/process-utils/lan-route";
import type { PluginHookName } from "@omnyo/plugin-sdk";
import { registerLanListener } from "../../src/services/machines/lan-listener.js";
import {
  moveIdleThread,
  listIdleMachines,
  recoverIdleMoves,
} from "../../src/services/threads/idle-move.js";
import { pendingIdleHistory } from "../../src/services/threads/idle-move-state.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-extension-bridge.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { installFakePersonalWorkspaceProvider } from "../helpers/environment-provider.js";
import {
  seedEnvironment,
  seedHostSession,
  seedPrimaryHost,
  seedThread,
  seedThreadIdentity,
  seedTurnStarted,
} from "../helpers/seed.js";
import {
  listQueuedCommands,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { textInput } from "../helpers/prompt-input.js";
import { startSubmittedTurn, endTurn } from "../inbox/inbox-driver.js";
import {
  localPeer,
  nativeParticipants,
  type Peer,
  type Role,
} from "./lan-rehearsal-peer.js";

const from = "host-origin";

const to = "host-target";

const projectId = PERSONAL_PROJECT_ID;

const ready = { agentReady: async () => true, modelOffered: async () => true };

const mode = process.env.OMNYO_LAN_REHEARSAL;

const physical = mode === "physical";

const sizeBytes = (physical ? 10240 : 320) * 1024 ** 2;

const transferTimeout = physical ? 30 * 60_000 : 25_000;

async function timed<T>(run: () => Promise<T>) {
  const started = performance.now();
  const value = await run();

  return { value, ms: Number((performance.now() - started).toFixed(3)) };
}

// INVARIANT: Subtract only nested coordinator spans. Peer clocks need not agree.
async function timeIdleMove(run: () => ReturnType<typeof moveIdleThread>) {
  const prepare = moveFiles.prepareIdleMoveFiles;
  const matches = fileTransfer.matchesManagedFile;
  let files = 0;
  let verifyOriginal = 0;

  const preparation = vi
    .spyOn(moveFiles, "prepareIdleMoveFiles")
    .mockImplementation(async (...args) => {
      const result = await timed(() => prepare(...args));
      files += result.ms;

      return result.value;
    });

  const verification = vi
    .spyOn(fileTransfer, "matchesManagedFile")
    .mockImplementation(async (...args) => {
      const result = await timed(() => matches(...args));
      verifyOriginal += result.ms;

      return result.value;
    });

  try {
    const { value, ms: total } = await timed(run);
    expect(preparation).toHaveBeenCalledTimes(1);
    expect(verification).toHaveBeenCalledTimes(1);
    expect(verifyOriginal).toBeGreaterThan(0);
    expect(files).toBeGreaterThan(verifyOriginal);
    expect(total).toBeGreaterThanOrEqual(files);

    return {
      outcome: value.kind,
      verifyOriginal,
      idleMove: { total, files, overhead: Number((total - files).toFixed(3)) },
    };
  } finally {
    verification.mockRestore();
    preparation.mockRestore();
  }
}

function dispatchGate() {
  let full = true;

  const hooks: { [K in PluginHookName]: PluginHookRegistration<K>[] } = {
    "message.dispatch": [
      {
        pluginId: "concurrency-limit",
        handler: (context) =>
          full && context.host?.id === to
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

  return () => {
    full = false;
  };
}

async function start(root: string, traffic: string[]) {
  const h = await createTestAppHarness({
    databaseSource: join(root, "isolated.sqlite"),
    dataDir: root,
  });

  const sessions = [from, to].map((id) => {
    const { session } = seedHostSession(h.deps, { id, name: id });
    h.hub.recordManagedFileSupport(session.id);

    return session;
  });

  seedPrimaryHost(h.deps, from);
  installFakePersonalWorkspaceProvider(({ host }) => ({
    action: "ready",
    environment: {
      type: "host",
      hostId: host.id,
      path: join(root, host.id, randomUUID()),
    },
  }));

  const close = registerLanListener(
    h.deps,
    async (request) => {
      if (!isLanFileTarget(request.method, new URL(request.url).pathname))
        return new Response(null, { status: 403 });
      traffic.push(request.method);

      return h.rawApp.fetch(request);
    },
    { loopbackOnly: mode === "smoke" },
  );

  recoverIdleMoves(h.deps);

  const heartbeats = setInterval(() => {
    for (const session of sessions) {
      heartbeatSession(h.db, session.id, Date.now() + session.leaseTimeoutMs);
    }
  }, 5000);

  heartbeats.unref();

  return {
    h,
    async stop() {
      clearInterval(heartbeats);
      setPluginHookProvider(undefined);
      await close();
      await h.cleanup();

      if (h.db.$client.open) h.db.$client.close();
    },
  };
}

function post(h: TestAppHarness, path: string, data: unknown) {
  return h.app.request("/api/v1/" + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie:
        LOCAL_AUTH_COOKIE_NAME +
        "=" +
        deriveLocalSessionCookieValue(h.localAuthToken),
    },
    body: JSON.stringify(data),
  });
}

async function stage(
  h: TestAppHarness,
  peer: Peer,
  host: string,
  test: "normal" | "unavailable" | "reuse" | "preserveEdited" = "normal",
) {
  const job = await waitForQueuedCommand(
    h,
    (q) => q.command.type === "host.stage_managed_file",
    transferTimeout,
  );

  if (job.command.type !== "host.stage_managed_file")
    throw new Error("Missing file request");
  expect(job.row.hostId).toBe(host);

  const receipt = await peer.receive({
    ...job.command,
    kind: test === "unavailable" || test === "reuse" ? test : "stage",
    preserveEdited: test === "preserveEdited",
  });

  if (test === "unavailable") {
    expect(receipt.unavailable).toBe(true);
    await reportQueuedCommandError(h, job, {
      errorCode: "attachment_unavailable",
      errorMessage: "Waiting for LAN",
    });
  } else {
    expect(receipt.sha256).toBe(job.command.sha256);
    expect(receipt.stagingMs).toBeGreaterThan(0);

    if (
      test === "reuse" ||
      (test === "preserveEdited" && receipt.calls?.length === 0)
    ) {
      expect(receipt.calls).toEqual([]);
      expect(receipt.lanBytes).toBe(0);
      expect(receipt.prepareMs).toBeUndefined();
      expect(receipt.headersMs).toBeUndefined();
      expect(receipt.transferMs).toBeUndefined();
    } else {
      expect(receipt.calls).toEqual(["GET"]);
      expect(receipt.lanBytes).toBe(sizeBytes);
      expect(receipt.prepareMs).toBeGreaterThanOrEqual(0);
      expect(receipt.transferMs).toBeGreaterThan(0);
      expect(receipt.headersMs).toBeGreaterThanOrEqual(0);
      expect(receipt.headersMs).toBeLessThanOrEqual(receipt.transferMs!);
    }

    if (!receipt.path) throw new Error("Missing staged path");
    await reportQueuedCommandSuccess(h, job, { path: receipt.path });
  }

  return receipt;
}

async function attach(h: TestAppHarness, host = to) {
  const job = await waitForQueuedCommand(
    h,
    (q) => q.command.type === "environment.attach",
    8000,
  );

  if (job.command.type !== "environment.attach")
    throw new Error("Missing attach");
  expect(job.row.hostId).toBe(host);
  await reportQueuedCommandSuccess(h, job, {
    path: job.command.path,
    isGitRepo: false,
    isWorktree: false,
    branchName: null,
    defaultBranch: null,
    transcript: [],
  });
}

function noStart(h: TestAppHarness) {
  for (const key of ["thread.start", "turn.submit"] as const)
    expect(listQueuedCommands(h, key).length).toBe(0);
}

it.runIf(mode !== undefined)(
  "rehearses an interrupted LAN attachment across an idle move and coordinator restart",
  async () => {
    expect(["smoke", "native-smoke", "physical"]).toContain(mode);
    const scratch = process.env.OMNYO_LAN_SCRATCH;
    const bundle = process.env.OMNYO_LAN_BUNDLE ?? "";

    if (!scratch || !isAbsolute(scratch) || !bundle || !isAbsolute(bundle))
      throw new Error("Managed scratch and peer bundle required");
    const space = await statfs(scratch);
    const reserve = 12 * 1024 ** 3;
    expect(space.bavail * space.bsize).toBeGreaterThanOrEqual(
      sizeBytes * (physical ? 2 : 5) + reserve,
    );
    const root = await mkdtemp(join(scratch, "lan-control-"));
    const traffic: string[] = [];
    const peers = new Set<Peer>();
    const machines = new Set<string>();
    const usage: Record<string, number> = {};
    let report: string;
    let server: Awaited<ReturnType<typeof start>> | undefined;

    let participants:
      | Awaited<ReturnType<typeof nativeParticipants>>
      | undefined;

    async function launch(role: Role) {
      const peer =
        participants && role !== "origin"
          ? participants.get(role)
          : localPeer(bundle, root, role, physical);

      peers.add(peer);
      const info = await peer.receive();
      expect(info.ready).toBe(true);
      expect(info.role).toBe(role);

      if (!info.machine) throw new Error("No machine identity");
      machines.add(info.machine);

      if (role === "origin")
        expect(info.machine).toBe(
          createHash("sha256").update(hostname()).digest("hex"),
        );

      return peer;
    }

    async function finish(peer: Peer) {
      peers.delete(peer);
      await peer.finish();
    }

    try {
      if (mode !== "smoke")
        participants = await nativeParticipants(root, bundle, physical);
      const sender = await launch("sender");
      const origin = await launch("origin");
      const target = await launch("target");
      expect(machines.size).toBe(physical ? 3 : 1);
      const started = performance.now();
      const file = await sender.receive({ kind: "generate" });
      expect(file.sizeBytes).toBe(sizeBytes);
      server = await start(root, traffic);
      const { h } = server;

      const env = seedEnvironment(h.deps, {
        hostId: from,
        projectId,
        environmentProviderId: "personal-workspace",
      });

      const thread = seedThread(h.deps, {
        projectId,
        environmentId: env.id,
        status: "idle",
      });

      seedThreadIdentity(h.deps, {
        threadId: thread.id,
        environmentId: env.id,
        providerThreadId: "source-session",
      });
      const threadId = thread.id;
      const owner = { threadId, ownerUserId: LOCAL_OWNER_USER_ID };
      const endpoint = "projects/" + projectId + "/managed-attachments";

      const upload = await post(h, endpoint, {
        action: "begin",
        threadId,
        hostId: from,
        name: "recording.bin",
        sha256: file.sha256,
        sizeBytes,
      });

      expect(upload.status).toBe(200);
      const data = await upload.json();
      const sent = await sender.receive({ ...data, kind: "upload" });
      usage.sender = sent.maxRSSKiB;
      expect(sent.offset).toBe(sizeBytes / 2);
      expect(sent.resentBytes).toBe(4 * 1024 ** 2);
      expect(sent.lanBytes).toBe(sizeBytes + 4 * 1024 ** 2);

      const original = join(
        root,
        "attachments",
        ".managed-v1",
        data.id,
        "original",
      );

      const uploaded = await timed(() =>
        fileTransfer.describeManagedFile(original),
      );

      expect(uploaded.value.sha256).toBe(file.sha256);

      const staging = post(h, endpoint, {
        action: "stage",
        threadId,
        hostId: from,
        path: data.path,
      });

      const first = await stage(h, origin, from);
      usage.origin = first.maxRSSKiB;
      const staged = await staging;
      expect(staged.status).toBe(200);
      const sendPath = "threads/" + threadId + "/send";

      const initial = await post(h, sendPath, {
        input: [...textInput("Original file"), await staged.json()],
        mode: "auto",
        model: "gpt-5",
        expectedEnvironmentId: env.id,
      });

      expect(initial.status).toBe(200);

      const world = {
        harness: h,
        environmentId: env.id,
        projectId,
        sessionId: h.hub.getDaemonSessionIdForHost(from)!,
        providerThreadIds: new Map([[threadId, "source-session"]]),
        turnCounter: { value: 0 },
      };

      await endTurn(
        world,
        await startSubmittedTurn(world, threadId),
        "completed",
      );
      await finish(sender);
      noStart(h);
      dispatchGate();

      async function prepareMove(hostId = to) {
        const current = getThread(h.db, threadId)!;
        const expectedEnvironmentId = current.environmentId!;

        const expectedHostId = getEnvironment(
          h.db,
          expectedEnvironmentId,
        )!.hostId;

        const listing = await listIdleMachines(h.deps, owner);
        const option = listing?.machines.find((m) => m.hostId === hostId);
        expect(option).toMatchObject({
          eligible: true,
          reason: expect.stringContaining("1 attached file"),
        });

        return () =>
          moveIdleThread(
            h.deps,
            {
              ...owner,
              kind: "move",
              moveId: randomUUID(),
              hostId,
              expectedHostId,
              expectedEnvironmentId,
              includeLocalEdits: false,
              expectedSequence: listing!.sequence,
            },
            ready,
          );
      }

      const blocked = timed(await prepareMove());
      await stage(h, target, to, "unavailable");
      const unavailable = await blocked;
      expect(unavailable.value.kind).toBe("failed");
      expect(getThread(h.db, threadId)?.environmentId).toBe(env.id);
      noStart(h);
      const moving = timeIdleMove(await prepareMove());
      const copy = await stage(h, target, to);
      await attach(h);
      const { outcome, idleMove, verifyOriginal } = await moving;
      expect(outcome).toBe("moved");
      const startsDuringMove = listQueuedCommands(h, "thread.start").length;
      noStart(h);
      expect(
        getEnvironment(h.db, getThread(h.db, threadId)!.environmentId!)?.hostId,
      ).toBe(to);

      async function returnTo(host: string, peer: Peer, path: string) {
        const pending = timeIdleMove(await prepareMove(host));
        const receipt = await stage(h, peer, host, "reuse");
        expect(receipt.path).toBe(path);
        await attach(h, host);
        const result = await pending;
        expect(result.outcome).toBe("moved");
        expect(
          getEnvironment(h.db, getThread(h.db, threadId)!.environmentId!)
            ?.hostId,
        ).toBe(host);
        noStart(h);

        return { receipt, result };
      }

      const back = await returnTo(from, origin, first.path!);

      const { receipt: reused, result: warm } = await returnTo(
        to,
        target,
        copy.path!,
      );

      const dest = getThread(h.db, threadId)!;
      expect(dest.status).toBe("idle");
      expect(getEnvironment(h.db, dest.environmentId!)?.hostId).toBe(to);
      expect(pendingIdleHistory(h.db, threadId)).not.toBeNull();
      const sequence = getLatestThreadSequence(h.db, { threadId });
      expect(sequence).toBeGreaterThan(0);

      const shutdown = await timed(server.stop);
      server = undefined;
      expect((await target.receive({ kind: "edit" })).edited).toBe(true);
      const startup = await timed(() => start(root, traffic));
      server = startup.value;
      const restarted = server.h;
      const release = dispatchGate();
      expect(getLatestThreadSequence(restarted.db, { threadId })).toBe(
        sequence,
      );
      expect(getThread(restarted.db, threadId)?.environmentId).toBe(
        dest.environmentId,
      );
      expect(pendingIdleHistory(restarted.db, threadId)).not.toBeNull();

      const send = (expectedEnvironmentId: string) =>
        post(restarted, sendPath, {
          input: textInput("What next?"),
          mode: "auto",
          model: "gpt-5",
          expectedEnvironmentId,
        });

      const staleStatus = (await send(env.id)).status;
      expect(staleStatus).toBe(409);
      expect(listQueuedThreadMessages(restarted.db, threadId)).toHaveLength(0);
      const submitted = await send(dest.environmentId!);
      expect(await submitted.json()).toMatchObject({ delivery: "queued" });
      expect(listQueuedThreadMessages(restarted.db, threadId)).toHaveLength(1);
      noStart(restarted);
      release();

      const drain = runQueuedMessageDispatch(restarted.deps, {
        kind: "plugin-recheck",
      });

      const refreshed = await stage(restarted, target, to, "preserveEdited");
      usage.target = refreshed.maxRSSKiB;
      expect(refreshed.path).not.toBe(copy.path);
      const localRecovery = refreshed.lanBytes === 0;

      const startJob = await waitForQueuedCommand(
        restarted,
        (q) => q.command.type === "thread.start",
        5000,
      );

      expect(startJob.row.hostId).toBe(to);

      const startsAfterRelease = listQueuedCommands(
        restarted,
        "thread.start",
      ).length;

      expect(startsAfterRelease).toBe(1);
      expect(JSON.stringify(startJob.command)).toContain(refreshed.path);
      await reportQueuedCommandSuccess(restarted, startJob, {
        providerThreadId: "mock-target",
      });
      seedTurnStarted(restarted.deps, {
        threadId,
        environmentId: dest.environmentId,
        turnId: "first-at-target",
        providerThreadId: "mock-target",
      });
      await drain;
      noStart(restarted);
      expect(listQueuedThreadMessages(restarted.db, threadId)).toHaveLength(0);
      expect(pendingIdleHistory(restarted.db, threadId)).toBeNull();
      expect(traffic).toEqual([
        "PUT",
        "HEAD",
        "PUT",
        "GET",
        "GET",
        ...(localRecovery ? [] : ["GET"]),
      ]);

      const verifiedOriginal = await timed(() =>
        fileTransfer.describeManagedFile(original),
      );

      expect(verifiedOriginal.value.sha256).toBe(file.sha256);

      const timingsMs = {
        transfer: {
          upload: sent.transferMs,
          origin: first.transferMs,
          move: copy.transferMs,
          rehydrate: refreshed.transferMs ?? null,
        },
        timeToHeaders: {
          origin: first.headersMs,
          move: copy.headersMs,
          rehydrate: refreshed.headersMs ?? null,
        },
        verification: {
          source: file.verificationMs,
          resumePrefix: sent.verificationMs,
          uploadedOriginal: uploaded.ms,
          origin: first.verificationMs,
          moveOriginal: verifyOriginal,
          warmOriginal: warm.verifyOriginal,
          warmTarget: reused.verificationMs,
          moved: copy.verificationMs,
          recovered: refreshed.verificationMs,
          finalOriginal: verifiedOriginal.ms,
        },
        prepareDownload: {
          origin: first.prepareMs,
          move: copy.prepareMs,
          rehydrate: refreshed.prepareMs ?? null,
        },
        targetStaging: {
          cold: copy.stagingMs,
          reuse: reused.stagingMs,
          rehydrate: refreshed.stagingMs,
        },
        idleMove,
        returnToOrigin: back.result.idleMove,
        warmMove: warm.idleMove,
        unavailableMove: unavailable.ms,
        restart: { shutdown: shutdown.ms, startup: startup.ms },
      };

      expect(timingsMs.transfer.upload).toBeGreaterThan(0);

      for (const duration of Object.values(timingsMs.verification))
        expect(duration).toBeGreaterThan(0);

      report = JSON.stringify({
        mode,
        machines: machines.size,
        sizeBytes,
        sha256: file.sha256,
        verifiedDigests: {
          original: verifiedOriginal.value.sha256,
          origin: first.sha256,
          moved: copy.sha256,
          recovered: refreshed.sha256,
        },
        outcome,
        startsDuringMove,
        startsAfterRelease,
        staleStatus,
        restartSequence: sequence,
        nativeAddresses: participants?.addressCount,
        interruptedAt: sent.interruptedAt,
        offset: sent.offset,
        resentBytes: sent.resentBytes,
        traffic,
        editRecovery: localRecovery ? "local" : "lan",
        lanBytes: {
          upload: sent.lanBytes,
          origin: first.lanBytes,
          move: copy.lanBytes,
          reuse: reused.lanBytes,
          returnToOrigin: back.receipt.lanBytes,
          rehydrate: refreshed.lanBytes,
        },
        allocatedFileBytes: {
          sender: sent.diskBytes,
          coordinator: (await stat(original)).blocks * 512,
          origin: first.diskBytes,
          target: refreshed.diskBytes,
        },
        elapsedMs: Math.round(performance.now() - started),
        timingsMs,
        maxRSSKiB: { ...usage, coordinator: process.resourceUsage().maxRSS },
      });
      console.log("LAN_REHEARSAL", report);
    } finally {
      const stopped = await Promise.allSettled([
        server?.stop(),
        ...[...peers].map(finish),
      ]);

      try {
        await participants?.stop();
      } finally {
        await rm(root, { recursive: true, force: true });
      }

      for (const item of stopped) expect(item.status).toBe("fulfilled");
      await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
      console.log("LAN_CLEANUP_CONFIRMED");
    }

    await writeFile(
      join(scratch, `lan-rehearsal-${mode}-${randomUUID()}.json`),
      report,
      { flag: "wx", mode: 0o600, flush: true },
    );
  },
  physical ? 90 * 60_000 : 120000,
);
