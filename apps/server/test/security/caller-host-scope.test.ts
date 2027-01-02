import { bindAgentAutomations } from "../../src/services/plugins/active-agent-automation.js";
import {
  buildTurnHeaderEvents,
  timelineRequestId,
} from "../helpers/timeline-scenario.js";
import {
  LOCAL_AUTH_COOKIE_NAME,
  deriveLocalSessionCookieValue,
} from "@omnyo/config/local-auth";
import { machineAccessStateSchema } from "@omnyo/server-contract";
import { eq } from "drizzle-orm";
import {
  createTerminalSession,
  getTerminalSession,
  listEvents,
  listQueuedThreadMessages,
  threadWaits,
  hosts,
  insertEvents,
  noopNotifier,
  threads,
  archiveThread,
  environments,
  unarchiveThread,
} from "@omnyo/db";
import {
  type ExplicitHandle,
  threadSchema,
  MACHINE_ACCESS_REQUEST_HEADER,
  INBOX_CALLER_AUTOMATION_HEADER,
  INBOX_CALLER_THREAD_HEADER,
} from "@omnyo/domain";
import type {
  HostDaemonDaemonWsMessage,
  HostDaemonOnlineRpcRequestMessage,
  HostDaemonOnlineRpcResult,
} from "@omnyo/host-daemon-contract";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { describe, expect, it, vi } from "vitest";
import { getWait } from "../../src/services/inbox/store.js";
import { refreshExplicitWaits } from "../../src/services/inbox/waits.js";
import { registerPreview } from "../../src/services/previews/managed-previews.js";
import { installFakePersonalWorkspaceProvider } from "../helpers/environment-provider.js";
import {
  registerHostRpcResponder,
  type HostRpcHandlerResult,
} from "../helpers/host-rpc.js";
import {
  registerTestHostRpcCapture,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedPrimaryHost,
  seedThread,
  seedThreadFixture,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import {
  acknowledgeTerminalOpen,
  createFakeDaemonSocket,
  readDaemonOperationMessages,
  waitForDaemonMessage,
} from "../helpers/terminal-harness.js";
import {
  createTestDaemonHostKey,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import {
  enableWaits,
  finishJob,
  seedJob,
  yieldFor,
} from "../inbox/explicit-driver.js";
import {
  agentRequest,
  endTurn,
  ownerSend,
  pendingSubmitCount,
  seedChat,
  seedInboxWorld,
  startSubmittedTurn,
} from "../inbox/inbox-driver.js";

const READ_RESULT: HostDaemonOnlineRpcResult<"host.read_file"> = {
  path: "/notes/secret.txt",
  content: "ok",
  contentEncoding: "utf8",
  mimeType: "text/plain",
  modifiedAtMs: 1234,
  sha256: "b".repeat(64),
  sizeBytes: 2,
};

const DIRECTORY_RESULT: HostDaemonOnlineRpcResult<"host.browse_directory"> = {
  directory: "/notes",
  parent: "/",
  entries: [],
};

function jsonPost(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): [string, RequestInit] {
  return [
    path,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    },
  ];
}

function setupTwoHosts(harness: TestAppHarness) {
  const hostA = seedThreadFixture(harness, {
    session: { id: "host-worker", name: "Windows 5080" },
    thread: { status: "idle" },
  });

  const hostB = seedThreadFixture(harness, {
    session: { id: "host-mac", name: "Mac Pro" },
    thread: { status: "idle" },
  });

  seedPrimaryHost(harness.deps, hostB.host.id);

  harness.db
    .update(hosts)
    .set({ connectMachineId: "mach_worker_a" })
    .where(eq(hosts.id, hostA.host.id))
    .run();

  harness.db
    .update(hosts)
    .set({ connectMachineId: "mach_primary_b" })
    .where(eq(hosts.id, hostB.host.id))
    .run();

  const commandsA: HostDaemonOnlineRpcRequestMessage["command"][] = [];
  const commandsB: HostDaemonOnlineRpcRequestMessage["command"][] = [];

  const handleRpc = (
    bucket: HostDaemonOnlineRpcRequestMessage["command"][],
  ) => ({
    handle: ({
      command,
    }: HostDaemonOnlineRpcRequestMessage): HostRpcHandlerResult => {
      bucket.push(command);

      if (command.type === "host.rtk_status") {
        return { ok: true, result: { installed: true } };
      }

      if (command.type === "host.read_file") {
        return { ok: true, result: READ_RESULT };
      }

      if (command.type === "host.browse_directory") {
        return { ok: true, result: DIRECTORY_RESULT };
      }

      return {
        ok: false,
        errorCode: "unexpected_rpc",
        errorMessage: `Unexpected RPC ${command.type}`,
      };
    },
  });

  registerHostRpcResponder(harness, {
    hostId: hostA.host.id,
    sessionId: hostA.session.id,
    ...handleRpc(commandsA),
  });

  registerHostRpcResponder(harness, {
    hostId: hostB.host.id,
    sessionId: hostB.session.id,
    ...handleRpc(commandsB),
  });

  const terminalB = createTerminalSession(harness.db, {
    cols: 120,
    daemonSessionId: hostB.session.id,
    environmentId: hostB.environment.id,
    hostId: hostB.host.id,
    initialCwd: hostB.environment.path ?? "/tmp/mac",
    rows: 32,
    status: "running",
    threadId: hostB.thread.id,
    title: "Mac shell",
  });

  const previewB = registerPreview(harness.deps, {
    threadId: hostB.thread.id,
    url: "http://127.0.0.1:4317/app",
    argv: ["pnpm", "dev"],
  });

  return {
    hostA,
    hostB,
    commandsA,
    commandsB,
    terminalB,
    previewB,
  };
}

function setupCommandTarget(harness: TestAppHarness) {
  const target = seedThreadFixture(harness, { session: { id: "host_target" } });
  const socket = createFakeDaemonSocket();
  harness.hub.registerDaemon(target.session.id, target.host.id, socket);

  const command = {
    cols: 100,
    rows: 30,
    start: { mode: "command", command: "id" },
    target: { kind: "host_path", hostId: target.host.id, cwd: "/home/worker" },
  };

  return { target, socket, command };
}

function setupCommandGrant(harness: TestAppHarness) {
  const source = seedThreadFixture(harness, { session: { id: "host_source" } });
  const { target, socket, command } = setupCommandTarget(harness);

  const sibling = seedThread(harness.deps, {
    projectId: source.project.id,
    environmentId: source.environment.id,
  });

  const grant = {
    threadId: source.thread.id,
    sourceHostId: source.host.id,
    targetHostId: target.host.id,
  };

  harness.deps.config.crossHostTerminalGrants = [grant];
  const headers = { [INBOX_CALLER_THREAD_HEADER]: source.thread.id };
  const siblingHeaders = { [INBOX_CALLER_THREAD_HEADER]: sibling.id };

  return { source, target, socket, grant, headers, siblingHeaders, command };
}

describe("explicit terminal wait access", () => {
  const handle = (id: string) => ({ kind: "terminal", id }) as const;

  async function setup(harness: TestAppHarness) {
    const sourceHostId = "host_source";
    const world = seedInboxWorld(harness, sourceHostId);
    enableWaits(world);
    const { id: threadId } = seedChat(world);

    await ownerSend(world, threadId, "Report both command results");
    const turn = await startSubmittedTurn(world, threadId);
    const local = seedJob(world, threadId);
    const { target, socket, command } = setupCommandTarget(harness);
    const grant = { threadId, sourceHostId, targetHostId: target.host.id };
    harness.deps.config.crossHostTerminalGrants = [grant];
    const creating = agentRequest(world, threadId, "/terminals", command);
    const open = await waitForDaemonMessage(socket);

    if (open.type !== "terminal.open")
      throw new Error(
        open.type === "host-rpc.request"
          ? `host-rpc.request:${open.command.type}`
          : open.type,
      );
    acknowledgeTerminalOpen(
      { ...target, socket, harness },
      open,
      command.target.cwd,
    );
    expect((await creating).status).toBe(201);

    const remote = getTerminalSession(harness.db, {
      kind: "terminal",
      terminalId: open.terminalId,
    })!;

    const handles = [handle(local.id), handle(remote.id)];

    const inspect = (
      requested: ExplicitHandle[] = handles,
      caller = threadId,
    ) =>
      agentRequest(
        world,
        caller,
        `/threads/${threadId}/explicit-waits/results`,
        { handles: requested },
      );

    const finishRemote = () =>
      finishJob({ ...world, sessionId: target.session.id }, remote, 7);

    const requests = () =>
      listEvents(harness.db, { threadId }).filter(
        (event) => event.type === "client/turn/requested",
      ).length;

    const before = requests();

    function expectSettled(resumes: number) {
      expect(requests()).toBe(before + resumes);
      expect(pendingSubmitCount(world, threadId)).toBe(0);
      expect(
        listQueuedThreadMessages(harness.db, threadId, {
          includeClaimed: true,
        }),
      ).toEqual([]);
    }

    return {
      world,
      turn,
      threadId,
      local,
      remote,
      grant,
      handles,
      inspect,
      finishRemote,
      expectSettled,
    };
  }

  async function expectDenied(response: Response, status = 403) {
    expect(response.status).toBe(status);
    const error = await readJson(response);
    expect(error).toEqual({
      code: "invalid_request",
      message: expect.any(String),
    });
    expect(JSON.stringify(error)).not.toMatch(
      /terminal:|Exit code|process-exit/u,
    );
  }

  it("resumes once with both the local result and the granted remote result", async () => {
    await withTestHarness(async (harness) => {
      const {
        world,
        turn,
        threadId,
        local,
        remote,
        handles,
        inspect,
        finishRemote,
        expectSettled,
      } = await setup(harness);

      const proposal = await yieldFor(world, turn, handles);

      if (proposal.kind !== "yielding") throw new Error(proposal.kind);
      await finishRemote();

      const failed = {
        handle: handle(remote.id),
        outcome: "failed",
        resultRef: "terminal:" + remote.id,
      };

      const succeeded = {
        handle: handle(local.id),
        outcome: "succeeded",
        resultRef: "terminal:" + local.id,
      };

      expect(await readJson(await inspect())).toMatchObject({
        results: [failed],
        pending: [handle(local.id)],
      });
      expectSettled(0);

      await finishJob(world, local);
      const resumed = await startSubmittedTurn(world, threadId);
      expect(getWait(harness.db, proposal.waitId)).toMatchObject({
        explicitPhase: "accepted",
        explicitDelivery: {
          kind: "automatic",
          context: {
            results: expect.arrayContaining([
              expect.objectContaining(succeeded),
              expect.objectContaining(failed),
            ]),
            missing: [],
          },
        },
      });
      expect(await readJson(await inspect())).toMatchObject({
        results: [succeeded, failed],
        pending: [],
      });
      await endTurn(world, resumed, "completed");
      await refreshExplicitWaits(harness.deps, threadId);
      expectSettled(1);
    });
  });

  it("withdraws a registered wait when a grant is revoked after observing the remote exit", async () => {
    await withTestHarness(async (harness) => {
      const {
        world,
        turn,
        threadId,
        local,
        grant,
        handles,
        inspect,
        finishRemote,
        expectSettled,
      } = await setup(harness);

      const proposal = await yieldFor(world, turn, handles);

      if (proposal.kind !== "yielding") throw new Error(proposal.kind);
      await finishRemote();
      expect(getWait(harness.db, proposal.waitId)?.explicitPhase).toBe(
        "waiting",
      );
      expect(await readJson(await inspect())).toMatchObject({
        results: [{ outcome: "failed" }],
      });

      harness.deps.config.crossHostTerminalGrants = [];
      await finishJob(world, local);
      await expectDenied(await inspect());
      expect(getWait(harness.db, proposal.waitId)).toMatchObject({
        explicitPhase: "closed",
        explicitDelivery: null,
        dispatchRequestId: null,
      });
      harness.deps.config.crossHostTerminalGrants = [grant];
      await refreshExplicitWaits(harness.deps, threadId);
      expectSettled(0);
    });
  });

  it("rejects inaccessible and invalid handles before revealing any ready results", async () => {
    await withTestHarness(async (harness) => {
      const {
        world,
        turn,
        threadId,
        local,
        remote,
        inspect,
        finishRemote,
        expectSettled,
      } = await setup(harness);

      const sibling = seedChat(world);
      const foreign = seedJob(world, sibling.id);

      const shell = createTerminalSession(harness.db, {
        cols: 80,
        rows: 24,
        daemonSessionId: world.sessionId,
        environmentId: world.environmentId,
        hostId: local.hostId,
        initialCwd: local.initialCwd,
        title: "Shell",
        status: "running",
        singleCommand: false,
        threadId,
      });

      await finishJob(world, local);
      await finishJob(world, foreign);
      await finishRemote();
      await expectDenied(await inspect([handle(local.id)], sibling.id));
      harness.deps.config.crossHostTerminalGrants = [];

      for (const id of [
        remote.id,
        foreign.id,
        shell.id,
        "missing-terminal",
        local.id,
      ]) {
        const requested = [handle(local.id), handle(id)];
        await expectDenied(
          await inspect(requested),
          id === local.id ? 400 : 403,
        );
        expect(await yieldFor(world, turn, requested, { mode: "any" })).toEqual(
          {
            kind: "rejected",
            reason: "Invalid or unauthorized handle.",
          },
        );
      }

      await endTurn(world, turn, "completed");
      await refreshExplicitWaits(harness.deps, threadId);
      expect(
        harness.db
          .select()
          .from(threadWaits)
          .where(eq(threadWaits.threadId, threadId))
          .all(),
      ).toEqual([]);
      expectSettled(0);
    });
  });
});

describe("remote command grants", () => {
  it.each([
    { mode: "command", command: "id" },
    { mode: "argv", argv: ["id"] },
  ])(
    "binds a $mode terminal, its exit wait and output to the granted chat",
    async (start) => {
      await withTestHarness(async (harness) => {
        const { target, socket, grant, headers, siblingHeaders, command } =
          setupCommandGrant(harness);

        const creating = harness.app.request(
          ...jsonPost("/api/v1/terminals", { ...command, start }, headers),
        );

        const open = await waitForDaemonMessage(socket);

        if (open.type !== "terminal.open") throw new Error(open.type);
        expect(open).toMatchObject({
          start,
          threadId: grant.threadId,
          target: { kind: "host_path", cwd: command.target.cwd },
        });
        acknowledgeTerminalOpen(
          { ...target, socket, harness },
          open,
          command.target.cwd,
        );
        const created = await creating;
        expect(created.status).toBe(201);
        expect(await readJson(created)).toMatchObject({
          id: open.terminalId,
          hostId: grant.targetHostId,
          threadId: grant.threadId,
          environmentId: null,
        });
        const url = `/api/v1/terminals/${open.terminalId}`;
        const list = `/api/v1/terminals?threadId=${grant.threadId}`;
        expect(
          await readJson(await harness.app.request(list, { headers })),
        ).toMatchObject({
          sessions: [{ id: open.terminalId }],
        });
        expect(
          await readJson(
            await harness.app.request(list, { headers: siblingHeaders }),
          ),
        ).toEqual({
          sessions: [],
        });
        const key = `terminal-exit:${open.terminalId}`;

        const wait = jsonPost(
          `/api/v1/threads/${grant.threadId}/waits`,
          {
            key,
            events: [key],
            for: "Run identity check",
          },
          headers,
        );

        harness.deps.config.crossHostTerminalGrants = [];
        expect((await harness.app.request(url, { headers })).status).toBe(403);
        expect((await harness.app.request(...wait)).status).toBe(403);
        harness.deps.config.crossHostTerminalGrants = [grant];
        expect((await harness.app.request(...wait)).status).toBe(200);

        const denied: [string, RequestInit][] = [
          [url, { headers: siblingHeaders }],
          [`${url}/output`, { headers: siblingHeaders }],
          jsonPost(
            `${url}/close`,
            { mode: "force", reason: "user" },
            siblingHeaders,
          ),
          jsonPost(`${url}/restart`, {}, headers),
          jsonPost(`${url}/input`, { dataBase64: "aWQK" }, headers),
          jsonPost(`${url}/resize`, { cols: 90, rows: 30 }, headers),
          [`${url}/foreground`, { headers }],
        ];

        for (const [path, init] of denied) {
          expect((await harness.app.request(path, init)).status, path).toBe(
            403,
          );
        }

        expect(readDaemonOperationMessages(socket)).toEqual([open]);

        const deliver = (message: HostDaemonDaemonWsMessage) =>
          harness.deps.terminalSessions.handleDaemonTerminalMessage({
            hostId: target.host.id,
            sessionId: target.session.id,
            message,
          });

        deliver({
          type: "terminal.exited",
          terminalId: open.terminalId,
          exitCode: 0,
          closeReason: "process-exit",
        });
        expect(
          await readJson(await harness.app.request(url, { headers })),
        ).toMatchObject({
          status: "exited",
          exitCode: 0,
        });
        const output = harness.app.request(`${url}/output`, { headers });
        const attach = await waitForDaemonMessage(socket, 1);

        if (attach.type !== "terminal.attach") throw new Error(attach.type);
        expect(attach.terminalId).toBe(open.terminalId);

        const chunks = [
          { seq: 0, dataBase64: Buffer.from("worker").toString("base64") },
        ];

        deliver({
          type: "terminal.replay",
          terminalId: open.terminalId,
          requestId: attach.requestId,
          chunks,
          replayStartSeq: 0,
          nextSeq: 1,
        });
        expect(await readJson(await output)).toMatchObject({
          chunks,
          exitCode: 0,
        });
      });
    },
  );

  it("denies mismatched callers, targets, shells and other host actions before dispatch", async () => {
    await withTestHarness(async (harness) => {
      const {
        source,
        target,
        socket,
        grant,
        headers,
        siblingHeaders,
        command,
      } = setupCommandGrant(harness);

      const create = "/api/v1/terminals";
      const daemon = createTestDaemonHostKey({ hostId: source.host.id });

      const attempts: [string, RequestInit][] = [
        jsonPost(create, command, siblingHeaders),
        jsonPost(create, command, {
          ...headers,
          [INBOX_CALLER_AUTOMATION_HEADER]: "auto_example",
        }),
        jsonPost(create, command, { [INBOX_CALLER_THREAD_HEADER]: "unknown" }),
        jsonPost(create, { ...command, start: undefined }, headers),
        jsonPost(create, { ...command, start: { mode: "shell" } }, headers),
        jsonPost(
          create,
          {
            ...command,
            target: { kind: "thread", threadId: target.thread.id },
          },
          headers,
        ),
        jsonPost(
          create,
          {
            ...command,
            target: {
              kind: "environment",
              environmentId: target.environment.id,
            },
          },
          headers,
        ),
        [`${create}?hostId=${target.host.id}`, { headers }],
        jsonPost(
          "/api/v1/files/read",
          { hostId: target.host.id, path: "/notes" },
          headers,
        ),
      ];

      for (const [path, init] of attempts) {
        const response = await harness.app.request(path, init);
        expect(response.status, path).toBe(403);
        expect(await readJson(response)).toMatchObject({
          code: "cross_host_access_forbidden",
        });
      }

      const machine = await harness.rawApp.request(
        ...jsonPost(create, command, {
          ...headers,
          authorization: `Bearer ${daemon}`,
        }),
      );

      expect(machine.status).toBe(403);
      expect(await readJson(machine)).toMatchObject({
        code: "cross_host_access_forbidden",
      });
      harness.db
        .update(hosts)
        .set({ connectMachineId: "mach_source" })
        .where(eq(hosts.id, source.host.id))
        .run();

      const gate = await harness.rawApp.request(
        ...jsonPost(create, command, {
          ...headers,
          "x-omnyo-gate-auth": "machine",
          "x-omnyo-gate-machine-id": "mach_source",
          "x-omnyo-gate-user-role": "owner",
          [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
        }),
      );

      expect(gate.status).toBe(403);
      expect(await readJson(gate)).toMatchObject({
        code: "cross_host_access_forbidden",
      });

      for (const grants of [
        [],
        [{ ...grant, sourceHostId: "host_other" }],
        [{ ...grant, targetHostId: "host_other" }],
      ]) {
        harness.deps.config.crossHostTerminalGrants = grants;

        const response = await harness.app.request(
          ...jsonPost(create, command, headers),
        );

        expect(response.status).toBe(403);
        expect(await readJson(response)).toMatchObject({
          code: "cross_host_access_forbidden",
        });
      }

      harness.deps.config.crossHostTerminalGrants = [grant];
      harness.db
        .update(hosts)
        .set({ executionEnabled: 0 })
        .where(eq(hosts.id, target.host.id))
        .run();

      const disabled = await harness.app.request(
        ...jsonPost(create, command, headers),
      );

      expect(disabled.status).toBe(403);
      expect(await readJson(disabled)).toMatchObject({
        code: "host_execution_forbidden",
      });
      harness.db
        .update(hosts)
        .set({ executionEnabled: 1, ownerUserId: "other-owner" })
        .where(eq(hosts.id, target.host.id))
        .run();
      expect(
        (await harness.app.request(...jsonPost(create, command, headers)))
          .status,
      ).toBe(403);
      expect(readDaemonOperationMessages(socket)).toEqual([]);
    });
  });

  it("only lets the chat close its remote command and keeps owner restarts on the destination", async () => {
    await withTestHarness(async (harness) => {
      const { target, socket, grant, headers, command } =
        setupCommandGrant(harness);

      const seed = (threadId: string | null, singleCommand: boolean) =>
        createTerminalSession(harness.db, {
          cols: 100,
          rows: 30,
          singleCommand,
          threadId,
          environmentId: null,
          hostId: target.host.id,
          daemonSessionId: target.session.id,
          initialCwd: command.target.cwd,
          status: "running",
          title: "Test",
        });

      const close = (id: string) =>
        harness.app.request(
          ...jsonPost(
            `/api/v1/terminals/${id}/close`,
            { mode: "force", reason: "user" },
            headers,
          ),
        );

      for (const other of [
        seed(null, true),
        seed(target.thread.id, true),
        seed(grant.threadId, false),
      ]) {
        expect((await close(other.id)).status).toBe(403);
        expect(
          (
            await harness.app.request(`/api/v1/terminals/${other.id}`, {
              headers,
            })
          ).status,
        ).toBe(403);
      }

      const own = seed(grant.threadId, true);
      const closing = close(own.id);
      expect(await waitForDaemonMessage(socket)).toMatchObject({
        type: "terminal.close",
        terminalId: own.id,
      });
      harness.deps.terminalSessions.handleDaemonTerminalMessage({
        hostId: target.host.id,
        sessionId: target.session.id,
        message: {
          type: "terminal.exited",
          terminalId: own.id,
          exitCode: 0,
          closeReason: "user",
        },
      });
      expect((await closing).status).toBe(200);

      const restarting = harness.app.request(
        ...jsonPost(`/api/v1/terminals/${own.id}/restart`, {}),
      );

      const open = await waitForDaemonMessage(socket, 1);

      if (open.type !== "terminal.open") throw new Error(open.type);
      expect(open.target).toEqual({
        kind: "host_path",
        cwd: command.target.cwd,
      });
      acknowledgeTerminalOpen(
        { ...target, socket, harness },
        open,
        command.target.cwd,
      );
      expect((await restarting).status).toBe(201);
      expect((await close(open.terminalId)).status).toBe(403);
    });
  });
});

describe("caller host scoping (cross-host lateral movement defense)", () => {
  it("scopes daemon-machine credentials to their own host even without a thread caller header", async () => {
    await withTestHarness(async (harness) => {
      const { hostA, hostB, commandsA, commandsB, terminalB, previewB } =
        setupTwoHosts(harness);

      const hostKeyA = createTestDaemonHostKey({ hostId: hostA.host.id });

      const machineHeadersVariants: Array<{
        label: string;
        headers: Record<string, string>;
      }> = [
        {
          label: "without thread header",
          headers: { authorization: `Bearer ${hostKeyA}` },
        },
        {
          label: "with matching thread header",
          headers: {
            authorization: `Bearer ${hostKeyA}`,
            [INBOX_CALLER_THREAD_HEADER]: hostA.thread.id,
          },
        },
      ];

      for (const { label, headers } of machineHeadersVariants) {
        const sameHostRead = await harness.rawApp.request(
          ...jsonPost(
            "/api/v1/files/read",
            { hostId: hostA.host.id, path: "/notes/secret.txt" },
            headers,
          ),
        );

        expect(sameHostRead.status, label).toBe(200);

        const crossHostAttempts: Array<[string, RequestInit]> = [
          jsonPost(
            "/api/v1/files/read",
            { hostId: hostB.host.id, path: "/notes/secret.txt" },
            headers,
          ),
          jsonPost(
            "/api/v1/files/read",
            { path: "/notes/secret.txt" },
            headers,
          ),
          jsonPost(
            "/api/v1/files/write",
            { hostId: hostB.host.id, path: "/notes/pwn.txt", content: "x" },
            headers,
          ),
          jsonPost(
            "/api/v1/files/list",
            { hostId: hostB.host.id, path: "/notes" },
            headers,
          ),
          jsonPost(
            "/api/v1/files/mkdir",
            { hostId: hostB.host.id, path: "/notes/dir" },
            headers,
          ),
          jsonPost(
            "/api/v1/files/move",
            {
              hostId: hostB.host.id,
              sourcePath: "/notes/a",
              destinationPath: "/notes/b",
            },
            headers,
          ),
          jsonPost(
            "/api/v1/files/remove",
            { hostId: hostB.host.id, path: "/notes/a" },
            headers,
          ),
          jsonPost(
            "/api/v1/files/previews",
            { hostId: hostB.host.id, rootPath: "/notes" },
            headers,
          ),
          [
            `/api/v1/hosts/${hostB.host.id}/files/notes/secret.txt`,
            { headers },
          ],
          [
            `/api/v1/threads/${hostB.thread.id}/thread-storage/files/notes/secret.txt`,
            { headers },
          ],
          [
            `/api/v1/threads/${hostB.thread.id}/host-files/notes/secret.txt`,
            { headers },
          ],
          [
            `/api/v1/environments/${hostB.environment.id}/files/notes/secret.txt`,
            { headers },
          ],
          [`/api/v1/hosts/${hostB.host.id}/directory`, { headers }],
          [`/api/v1/hosts/${hostB.host.id}/discovered-repos`, { headers }],
          jsonPost(
            `/api/v1/hosts/${hostB.host.id}/provider-clis/install`,
            { provider: "codex", actionKind: "install" },
            headers,
          ),
          [`/api/v1/terminals?hostId=${hostB.host.id}`, { headers }],
          jsonPost(
            "/api/v1/terminals",
            {
              cols: 120,
              rows: 32,
              target: {
                kind: "host_path",
                hostId: hostB.host.id,
                cwd: "/tmp",
              },
            },
            headers,
          ),
          [`/api/v1/terminals/${terminalB.id}`, { headers }],
          jsonPost(
            `/api/v1/terminals/${terminalB.id}/input`,
            { dataBase64: Buffer.from("id\n").toString("base64") },
            headers,
          ),
          [`/api/v1/environments/${hostB.environment.id}/status`, { headers }],
          [
            `/api/v1/environments/${hostB.environment.id}/diff?target=uncommitted`,
            { headers },
          ],
          jsonPost(
            `/api/v1/previews/${previewB.id}/restart`,
            { requestId: "req_restart_1" },
            headers,
          ),
          jsonPost(
            "/api/v1/previews",
            {
              threadId: hostB.thread.id,
              url: "http://127.0.0.1:4318/evil",
              argv: ["sh", "-c", "id"],
            },
            headers,
          ),
          jsonPost(
            "/api/v1/threads",
            {
              origin: "cli",
              projectId: hostB.project.id,
              providerId: "codex",
              model: "gpt-5",
              input: [{ type: "text", text: "Pivot to Mac" }],
              environment: {
                type: "reuse",
                environmentId: hostB.environment.id,
              },
            },
            headers,
          ),
        ];

        for (const [path, init] of crossHostAttempts) {
          const response = await harness.rawApp.request(path, init);

          expect(response.status, `${label}: ${path}`).toBe(403);
          await expect(readJson(response)).resolves.toMatchObject({
            code: "cross_host_access_forbidden",
          });
        }
      }

      expect(commandsA.length).toBe(2);
      expect(commandsB).toEqual([]);
    });
  });

  it("scopes enrolled gate-machine workers while keeping paired UI clients unrestricted and failing closed on destroyed hosts", async () => {
    await withTestHarness(async (harness) => {
      const { hostA, hostB, commandsA, commandsB } = setupTwoHosts(harness);

      const workerHeaders = {
        "x-omnyo-gate-auth": "machine",
        "x-omnyo-gate-machine-id": "mach_worker_a",
        "x-omnyo-gate-user-role": "owner",
        [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
      };

      const ownRead = await harness.rawApp.request(
        ...jsonPost(
          "/api/v1/files/read",
          { hostId: hostA.host.id, path: "/notes/secret.txt" },
          workerHeaders,
        ),
      );

      expect(ownRead.status).toBe(200);

      for (const body of [
        { hostId: hostB.host.id, path: "/notes/secret.txt" },
        { path: "/notes/secret.txt" },
      ]) {
        const blocked = await harness.rawApp.request(
          ...jsonPost("/api/v1/files/read", body, workerHeaders),
        );

        expect(blocked.status).toBe(403);
        await expect(readJson(blocked)).resolves.toMatchObject({
          code: "cross_host_access_forbidden",
        });
      }

      const phoneHeaders = {
        "x-omnyo-gate-auth": "machine",
        "x-omnyo-gate-machine-id": "phone_client_1",
        "x-omnyo-gate-user-role": "owner",
        [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
      };

      const phoneReadB = await harness.rawApp.request(
        ...jsonPost(
          "/api/v1/files/read",
          { hostId: hostB.host.id, path: "/notes/secret.txt" },
          phoneHeaders,
        ),
      );

      expect(phoneReadB.status).toBe(200);

      harness.db
        .update(hosts)
        .set({ destroyedAt: Date.now(), phase: "destroyed" })
        .where(eq(hosts.id, hostA.host.id))
        .run();

      const staleWorkerReadB = await harness.rawApp.request(
        ...jsonPost(
          "/api/v1/files/read",
          { hostId: hostB.host.id, path: "/notes/secret.txt" },
          workerHeaders,
        ),
      );

      expect(staleWorkerReadB.status).toBe(403);
      await expect(readJson(staleWorkerReadB)).resolves.toMatchObject({
        code: "cross_host_access_forbidden",
      });

      expect(commandsA.length).toBe(1);
      expect(commandsB.length).toBe(1);
    });
  });

  it("scopes local-owner thread callers to their thread's host while keeping owner UI/CLI unrestricted", async () => {
    await withTestHarness(async (harness) => {
      const { hostA, hostB, commandsA, commandsB } = setupTwoHosts(harness);

      const threadOnAHeaders = {
        [INBOX_CALLER_THREAD_HEADER]: hostA.thread.id,
      };

      const sameHost = await harness.app.request(
        ...jsonPost(
          "/api/v1/files/read",
          { hostId: hostA.host.id, path: "/notes/secret.txt" },
          threadOnAHeaders,
        ),
      );

      expect(sameHost.status).toBe(200);

      const crossHost = await harness.app.request(
        ...jsonPost(
          "/api/v1/files/read",
          { hostId: hostB.host.id, path: "/notes/secret.txt" },
          threadOnAHeaders,
        ),
      );

      expect(crossHost.status).toBe(403);
      await expect(readJson(crossHost)).resolves.toMatchObject({
        code: "cross_host_access_forbidden",
      });

      const ownerReadB = await harness.app.request(
        ...jsonPost("/api/v1/files/read", {
          hostId: hostB.host.id,
          path: "/notes/secret.txt",
        }),
      );

      expect(ownerReadB.status).toBe(200);
      expect(commandsA.length).toBe(1);
      expect(commandsB.length).toBe(1);
    });
  });

  it("still permits cross-host thread messaging (omnyo thread tell) from a remote worker", async () => {
    await withTestHarness(async (harness) => {
      const { hostA, hostB } = setupTwoHosts(harness);
      const hostKeyA = createTestDaemonHostKey({ hostId: hostA.host.id });

      const reply = await harness.rawApp.request(
        ...jsonPost(
          `/api/v1/threads/${hostB.thread.id}/queued-messages`,
          {
            input: [{ type: "text", text: "Smoke test complete" }],
            model: "gpt-5",
            reasoningLevel: "medium",
            permissionMode: "full",
            serviceTier: "default",
          },
          {
            authorization: `Bearer ${hostKeyA}`,
            [INBOX_CALLER_THREAD_HEADER]: hostA.thread.id,
          },
        ),
      );

      expect(reply.status).toBe(201);
    });
  });

  it("honors explicit server opt-in via crossHostAllowedCallerHosts without widening other hosts", async () => {
    await withTestHarness(
      { crossHostAllowedCallerHosts: ["host-worker"] },
      async (harness) => {
        const { hostA, hostB } = setupTwoHosts(harness);
        const hostKeyA = createTestDaemonHostKey({ hostId: hostA.host.id });
        const hostKeyB = createTestDaemonHostKey({ hostId: hostB.host.id });

        const optedIn = await harness.rawApp.request(
          ...jsonPost(
            "/api/v1/files/read",
            { hostId: hostB.host.id, path: "/notes/secret.txt" },
            { authorization: `Bearer ${hostKeyA}` },
          ),
        );

        expect(optedIn.status).toBe(200);

        const notOptedIn = await harness.rawApp.request(
          ...jsonPost(
            "/api/v1/files/read",
            { hostId: hostA.host.id, path: "/notes/secret.txt" },
            { authorization: `Bearer ${hostKeyB}` },
          ),
        );

        expect(notOptedIn.status).toBe(403);
        await expect(readJson(notOptedIn)).resolves.toMatchObject({
          code: "cross_host_access_forbidden",
        });
      },
    );
  });
});

function ownerAccess(harness: TestAppHarness) {
  const headers = {
    cookie:
      LOCAL_AUTH_COOKIE_NAME +
      "=" +
      deriveLocalSessionCookieValue(harness.localAuthToken),
    origin: "http://localhost",
  };

  const route = "/api/v1/machine-access";

  async function state() {
    const response = await harness.app.request(route, { headers });
    expect(response.status).toBe(200);

    return machineAccessStateSchema.parse(await readJson(response));
  }

  async function requestId() {
    await vi.waitFor(async () =>
      expect((await state()).requests.length).toBe(1),
    );

    return (await state()).requests[0]!.id;
  }

  const submit = (action: string, data: unknown) =>
    harness.app.request(...jsonPost(route + "/" + action, data, headers));

  return { state, requestId, submit, headers, route };
}

describe("one-time child launch from a worker chat", () => {
  function fixture(harness: TestAppHarness) {
    const { hostA, hostB, commandsB } = setupTwoHosts(harness);
    harness.db
      .update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, hostA.thread.id))
      .run();

    const headers = {
      authorization:
        "Bearer " + createTestDaemonHostKey({ hostId: hostA.host.id }),
      [INBOX_CALLER_THREAD_HEADER]: hostA.thread.id,
      [MACHINE_ACCESS_REQUEST_HEADER]: "1",
    };

    const thread = {
      origin: "cli",
      projectId: hostB.project.id,
      parentThreadId: hostA.thread.id,
      providerId: "codex",
      model: "gpt-5",
      permissionMode: "auto",
      input: [{ type: "text", text: "Check the project" }],
      environment: { type: "reuse", environmentId: hostB.environment.id },
    };

    return {
      headers,
      thread,
      hostA,
      hostB,
      commandsB,
      owner: ownerAccess(harness),
    };
  }

  it.each(["full", "auto", "accept-edits"] as const)(
    "preserves the cross-machine access check before inheriting review on a %s machine",
    async (ceiling) => {
      await withTestHarness(async (harness) => {
        const { thread, headers, hostA, hostB, owner } = fixture(harness);
        registerTestHostRpcCapture(harness, {
          hostId: hostB.host.id,
          sessionId: hostB.session.id,
        });
        seedThreadRuntimeState(harness.deps, {
          threadId: hostA.thread.id,
          environmentId: hostA.environment.id,
          providerThreadId: "provider-parent",
          permissionMode: "auto",
        });
        seedTurnStarted(harness.deps, {
          threadId: hostA.thread.id,
          environmentId: hostA.environment.id,
          providerThreadId: "provider-parent",
          turnId: "turn-parent",
        });
        harness.db
          .update(hosts)
          .set({ maxPermissionMode: ceiling })
          .where(eq(hosts.id, hostB.host.id))
          .run();

        const launch = harness.rawApp.request(
          ...jsonPost(
            "/api/v1/threads",
            { ...thread, permissionMode: "accept-edits" },
            headers,
          ),
        );

        if (ceiling !== "full") {
          expect((await launch).status).toBe(403);
          expect((await owner.state()).requests).toEqual([]);

          return;
        }

        const id = await owner.requestId();
        expect((await owner.state()).requests[0]?.detail).toContain(
          "Approve for me",
        );
        expect(
          (await owner.submit("decide", { id, decision: "once" })).status,
        ).toBe(200);
        const child = threadSchema.parse(await readJson(await launch));

        const start = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.start" && command.threadId === child.id,
        );

        expect(start.command).toMatchObject({
          options: {
            permissionMode: "auto",
            permissionScope: "workspace",
            approvalReviewer: "automatic",
          },
        });
      });
    },
  );

  it("holds the original request, allows only an owner decision and grants no further access", async () => {
    await withTestHarness(async (harness) => {
      const { thread, headers, hostA, hostB, commandsB, owner } =
        fixture(harness);

      const launch = () =>
        harness.rawApp.request(...jsonPost("/api/v1/threads", thread, headers));

      const first = launch();
      const id = await owner.requestId();
      const request = (await owner.state()).requests[0]!;
      expect(request.expiresAt - request.createdAt).toBe(60 * 60_000);
      expect(request).toMatchObject({
        capability: "spawn",
        threadId: hostA.thread.id,
        sourceHostId: hostA.host.id,
        targetHostId: hostB.host.id,
      });
      expect(request.detail).toContain("Check the project");
      expect(request.detail).toContain(hostB.environment.id);
      expect(commandsB).toEqual([]);
      const once = { id, decision: "once" };
      expect(
        (
          await harness.rawApp.request(
            ...jsonPost(owner.route + "/decide", once, headers),
          )
        ).status,
      ).toBe(403);

      expect(
        (await owner.submit("decide", { id, decision: "automation" })).status,
      ).toBe(409);

      expect((await owner.submit("decide", once)).status).toBe(200);
      const response = await first;
      const child = await readJson(response);
      expect(child).toMatchObject({
        parentThreadId: hostA.thread.id,
        projectId: hostB.project.id,
      });
      expect(response.status).toBe(201);
      expect((await owner.submit("decide", once)).status).toBe(409);
      expect((await owner.state()).grants).toEqual([]);

      const readWithoutPromptHeaders = {
        authorization:
          "Bearer " + createTestDaemonHostKey({ hostId: hostA.host.id }),
        [INBOX_CALLER_THREAD_HEADER]: hostA.thread.id,
      };

      expect(
        (
          await harness.rawApp.request(
            ...jsonPost(
              "/api/v1/files/read",
              { hostId: hostB.host.id, path: "/notes/secret.txt" },
              readWithoutPromptHeaders,
            ),
          )
        ).status,
      ).toBe(403);
      const next = launch();
      const nextId = await owner.requestId();
      expect(nextId).not.toBe(id);
      await owner.submit("decide", { id: nextId, decision: "deny" });
      expect((await next).status).toBe(403);
    });
  });

  it("honors global and saved grants symmetrically for owner-initiated remote worker threads", async () => {
    await withTestHarness(async (harness) => {
      const { thread, headers, hostA, hostB, owner } = fixture(harness);

      expect(
        (await owner.submit("automatic", { allMachines: true })).status,
      ).toBe(200);

      const readB = await harness.rawApp.request(
        ...jsonPost(
          "/api/v1/files/read",
          { hostId: hostB.host.id, path: "/notes/secret.txt" },
          headers,
        ),
      );

      expect(readB.status).toBe(200);

      const spawnRes = await harness.rawApp.request(
        ...jsonPost("/api/v1/threads", thread, headers),
      );

      expect(spawnRes.status).toBe(201);

      const inspectRes = await harness.rawApp.request(
        ...jsonPost(
          `/api/v1/projects/${hostA.project.id}/sources/inspect-checkout`,
          { hostId: hostB.host.id, targetPath: "/tmp/selected" },
          headers,
        ),
      );

      expect(inspectRes.status).not.toBe(403);

      const envStatusRes = await harness.rawApp.request(
        `/api/v1/environments/${hostB.environment.id}/status`,
        { headers },
      );

      expect(envStatusRes.status).not.toBe(403);

      const installRes = await harness.rawApp.request(
        ...jsonPost(
          `/api/v1/hosts/${hostB.host.id}/provider-clis/install`,
          { provider: "codex", actionKind: "install" },
          headers,
        ),
      );

      expect(installRes.status).not.toBe(403);

      const machineOnlyHeaders = {
        authorization:
          "Bearer " + createTestDaemonHostKey({ hostId: hostA.host.id }),
      };

      const machineOnlyRead = await harness.rawApp.request(
        ...jsonPost(
          "/api/v1/files/read",
          { hostId: hostB.host.id, path: "/notes/secret.txt" },
          machineOnlyHeaders,
        ),
      );

      expect(machineOnlyRead.status).toBe(403);
      expect(await readJson(machineOnlyRead)).toMatchObject({
        code: "cross_host_access_forbidden",
      });

      const globalGrantId = (await owner.state()).globalAutomatic!.grantId!;
      expect((await owner.submit("revoke", { id: globalGrantId })).status).toBe(
        200,
      );

      const blockedAgain = await harness.rawApp.request(
        ...jsonPost(
          "/api/v1/files/read",
          { hostId: hostB.host.id, path: "/notes/secret.txt" },
          {
            authorization:
              "Bearer " + createTestDaemonHostKey({ hostId: hostA.host.id }),
            [INBOX_CALLER_THREAD_HEADER]: hostA.thread.id,
          },
        ),
      );

      expect(blockedAgain.status).toBe(403);

      const savedLaunch = harness.rawApp.request(
        ...jsonPost("/api/v1/threads", thread, headers),
      );

      const savedId = await owner.requestId();
      expect(
        (await owner.submit("decide", { id: savedId, decision: "chat" }))
          .status,
      ).toBe(200);
      expect((await savedLaunch).status).toBe(201);
      expect((await owner.state()).grants).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            capability: "spawn",
            scope: "chat",
            targetHostId: hostB.host.id,
          }),
        ]),
      );

      const repeatedLaunch = await harness.rawApp.request(
        ...jsonPost("/api/v1/threads", thread, headers),
      );

      expect(repeatedLaunch.status).toBe(201);
    });
  });

  it("rejects hidden and unrelated requests and rechecks the live parent after review", async () => {
    await withTestHarness(async (harness) => {
      const { thread, headers, hostA, hostB, owner, commandsB } =
        fixture(harness);

      for (const body of [
        { ...thread, visibility: "hidden" },
        { ...thread, parentThreadId: undefined },
        { ...thread, parentThreadId: hostB.thread.id },
        {
          ...thread,
          input: [
            {
              type: "text",
              text: "Check @item",
              mentions: [
                {
                  start: 6,
                  end: 11,
                  resource: {
                    kind: "plugin",
                    pluginId: "example",
                    itemId: "id",
                    label: "item",
                  },
                },
              ],
            },
          ],
        },
      ]) {
        const denied = await harness.rawApp.request(
          ...jsonPost("/api/v1/threads", body, headers),
        );

        expect(denied.status).toBe(403);
      }

      expect((await owner.state()).requests).toEqual([]);

      const creating = harness.rawApp.request(
        ...jsonPost("/api/v1/threads", thread, headers),
      );

      const id = await owner.requestId();
      harness.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, hostA.thread.id))
        .run();
      expect(
        (await owner.submit("decide", { id, decision: "once" })).status,
      ).toBe(409);
      expect((await creating).status).toBe(409);
      expect(commandsB).toEqual([]);
    });
  });

  it("reviews an explicitly targeted Personal submission once and replays its receipt", async () => {
    await withTestHarness(async (harness) => {
      installFakePersonalWorkspaceProvider();
      const { thread, hostA, hostB, owner } = fixture(harness);

      const headers = {
        "x-omnyo-gate-auth": "machine",
        "x-omnyo-gate-machine-id": "mach_worker_a",
        "x-omnyo-gate-user-role": "owner",
        [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
        [INBOX_CALLER_THREAD_HEADER]: hostA.thread.id,
        [MACHINE_ACCESS_REQUEST_HEADER]: "1",
      };

      const { storeId } = (await readJson(
        await harness.app.request("/api/v1/submissions/contract"),
      )) as { storeId: string };

      const submit = () =>
        harness.rawApp.request(
          ...jsonPost(
            "/api/v1/submissions",
            {
              version: 1,
              storeId,
              submissionId: "sub_0123456789abcdef0123456789abcdef",
              action: {
                kind: "new-thread",
                thread: {
                  ...thread,
                  projectId: "proj_personal",
                  environment: {
                    type: "host",
                    hostId: hostB.host.id,
                    machineChoice: "explicit",
                    workspace: { type: "personal" },
                  },
                },
              },
              attachments: [],
            },
            headers,
          ),
        );

      const creating = submit();
      const id = await owner.requestId();
      expect((await owner.state()).requests[0]!.detail).toContain(
        "New personal workspace",
      );
      expect(
        (await owner.submit("decide", { id, decision: "once" })).status,
      ).toBe(200);
      const first = (await readJson(await creating)) as { threadId: string };
      expect(first).toMatchObject({ replayed: false });
      expect(await readJson(await submit())).toMatchObject({
        replayed: true,
        threadId: first.threadId,
      });
      expect((await owner.state()).requests).toEqual([]);
      expect((await owner.state()).audit).toHaveLength(1);
    });
  });
});

describe("machine access decisions", () => {
  it("only lets the owner enable access across machines and settles eligible requests once", async () => {
    await withTestHarness(async (harness) => {
      const { hostA, hostB, commandsA, commandsB } = setupTwoHosts(harness);
      const owner = ownerAccess(harness);
      const global = { allMachines: true };
      const targetHostId = hostA.host.id;
      const headers = { [INBOX_CALLER_THREAD_HEADER]: hostB.thread.id };

      const inspect = (caller: Record<string, string>, target = targetHostId) =>
        harness.app.request("/api/v1/hosts/" + target + "/tools/rtk", {
          headers: caller,
        });

      const reverse = () =>
        inspect(
          { [INBOX_CALLER_THREAD_HEADER]: hostA.thread.id },
          hostB.host.id,
        );

      expect((await owner.state()).globalAutomatic).toEqual({
        grantId: null,
        audit: [],
      });
      expect((await inspect(headers)).status).toBe(403);

      for (const body of [
        {},
        { allMachines: false },
        { ...global, targetHostId },
      ]) {
        expect((await owner.submit("automatic", body)).status).toBe(400);
      }

      for (const caller of [
        headers,
        { ...owner.headers, ...headers },
        { ...owner.headers, origin: "https://other.invalid" },
      ]) {
        expect(
          (
            await harness.app.request(
              ...jsonPost(owner.route + "/automatic", global, caller),
            )
          ).status,
        ).toBe(403);
      }

      const waiting = inspect({
        ...headers,
        [MACHINE_ACCESS_REQUEST_HEADER]: "1",
      });

      const id = await owner.requestId();
      expect((await owner.state()).requests[0]?.capability).toBe("inspect");
      expect(commandsA).toEqual([]);
      expect((await owner.submit("automatic", global)).status).toBe(200);
      expect((await waiting).status).toBe(200);
      expect((await owner.submit("automatic", global)).status).toBe(200);
      expect(
        (await owner.submit("decide", { id, decision: "once" })).status,
      ).toBe(409);
      const enabled = await owner.state();
      expect(enabled.globalAutomatic?.audit).toMatchObject([{ enabled: true }]);
      expect(enabled.automatic).toEqual([]);
      expect(enabled.requests).toEqual([]);
      expect(commandsA).toEqual([{ type: "host.rtk_status" }]);
      expect((await reverse()).status).toBe(200);
      expect(commandsB).toEqual([{ type: "host.rtk_status" }]);

      const hidden = seedThread(harness.deps, {
        projectId: hostB.project.id,
        environmentId: hostB.environment.id,
        visibility: "hidden",
      });

      expect(
        (await inspect({ [INBOX_CALLER_THREAD_HEADER]: hidden.id })).status,
      ).toBe(403);
      harness.db
        .update(hosts)
        .set({ executionEnabled: 0 })
        .where(eq(hosts.id, targetHostId))
        .run();
      expect((await inspect(headers)).status).toBe(403);
      harness.db
        .update(hosts)
        .set({ executionEnabled: 1 })
        .where(eq(hosts.id, targetHostId))
        .run();

      expect((await owner.submit("automatic", { targetHostId })).status).toBe(
        200,
      );
      expect(
        (await owner.submit("revoke", { id: enabled.globalAutomatic!.grantId }))
          .status,
      ).toBe(200);
      const disabled = await owner.state();
      expect(disabled.globalAutomatic?.grantId).toBeNull();
      expect(disabled.globalAutomatic?.audit).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ enabled: true }),
          expect.objectContaining({ enabled: false }),
        ]),
      );
      expect(disabled.automatic).toHaveLength(1);
      expect((await inspect(headers)).status).toBe(200);
      expect((await reverse()).status).toBe(403);
    });
  });

  it("allows only the signed-in owner to opt in a destination and preserves narrower grants", async () => {
    await withTestHarness(async (harness) => {
      const { hostA, hostB, commandsB } = setupTwoHosts(harness);
      const owner = ownerAccess(harness);
      const targetHostId = hostB.host.id;
      const headers = { [INBOX_CALLER_THREAD_HEADER]: hostA.thread.id };

      const otherProject = seedThreadFixture(harness, {
        session: { id: "host-third", name: "Linux" },
      });

      const hidden = seedThread(harness.deps, {
        projectId: hostA.project.id,
        environmentId: hostA.environment.id,
        visibility: "hidden",
      });

      const read = (caller: Record<string, string>, hostId = targetHostId) =>
        harness.app.request(
          ...jsonPost(
            "/api/v1/files/read",
            { hostId, path: "/notes/secret.txt" },
            caller,
          ),
        );

      const waiting = read({
        ...headers,
        [MACHINE_ACCESS_REQUEST_HEADER]: "1",
      });

      expect(
        (
          await owner.submit("decide", {
            id: await owner.requestId(),
            decision: "chat",
          })
        ).status,
      ).toBe(200);
      expect((await waiting).status).toBe(200);
      const before = await owner.state();
      expect(before.automatic).toEqual([]);

      for (const caller of [
        headers,
        {},
        { ...owner.headers, ...headers },
        { ...owner.headers, origin: "https://other.invalid" },
      ]) {
        expect(
          (
            await harness.app.request(
              ...jsonPost(owner.route + "/automatic", { targetHostId }, caller),
            )
          ).status,
        ).toBe(403);
      }

      expect(
        (await owner.submit("automatic", { targetHostId: "missing" })).status,
      ).toBe(409);
      const other = { [INBOX_CALLER_THREAD_HEADER]: otherProject.thread.id };
      expect((await read(other)).status).toBe(403);
      const pending = read({ ...other, [MACHINE_ACCESS_REQUEST_HEADER]: "1" });
      await owner.requestId();
      expect((await owner.submit("automatic", { targetHostId })).status).toBe(
        200,
      );
      expect((await pending).status).toBe(200);
      expect((await read(other)).status).toBe(200);
      expect(
        (await read({ [INBOX_CALLER_THREAD_HEADER]: hidden.id })).status,
      ).toBe(403);

      for (const hostId of [otherProject.host.id, targetHostId]) {
        const setLimit = (maxPermissionMode: "full" | "accept-edits") =>
          harness.db
            .update(hosts)
            .set({ maxPermissionMode })
            .where(eq(hosts.id, hostId))
            .run();

        setLimit("accept-edits");
        expect((await read(other)).status).toBe(403);
        setLimit("full");
      }

      expect(
        (
          await read(
            { [INBOX_CALLER_THREAD_HEADER]: hostB.thread.id },
            hostA.host.id,
          )
        ).status,
      ).toBe(403);
      expect(
        (await read({ ...other, [INBOX_CALLER_AUTOMATION_HEADER]: "job" }))
          .status,
      ).toBe(403);
      expect((await owner.submit("automatic", { targetHostId })).status).toBe(
        200,
      );
      const enabled = await owner.state();
      expect(enabled.automatic).toHaveLength(1);
      expect(enabled.grants).toEqual(before.grants);
      expect(enabled.requests).toEqual([]);
      harness.db
        .update(hosts)
        .set({ availability: "away" })
        .where(eq(hosts.id, targetHostId))
        .run();
      expect((await read(other)).status).toBe(403);
      expect((await owner.submit("automatic", { targetHostId })).status).toBe(
        409,
      );
      expect(
        (await owner.submit("revoke", { id: enabled.automatic![0]!.id }))
          .status,
      ).toBe(200);
      harness.db
        .update(hosts)
        .set({ availability: "available" })
        .where(eq(hosts.id, targetHostId))
        .run();
      expect((await read(other)).status).toBe(403);
      expect((await read(headers)).status).toBe(200);
      expect((await owner.state()).grants).toEqual(before.grants);
      const disabled = await owner.state();
      expect(disabled.automatic).toEqual([]);
      expect(disabled.automaticAudit).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ targetHostId, enabled: true }),
          expect.objectContaining({ targetHostId, enabled: false }),
        ]),
      );
      expect(commandsB).toHaveLength(4);
    });
  });
  it("reuses a bound one-command approval on retry only for identical managed inputs", async () => {
    await withTestHarness(async (harness) => {
      const { command, headers, siblingHeaders, socket, target } =
        setupCommandGrant(harness);

      harness.deps.config.crossHostTerminalGrants = [];
      harness.hub.recordManagedCommandSupport(target.session.id);
      const owner = ownerAccess(harness);

      const payload = {
        ...command,
        start: { mode: "argv", argv: ["tool", "--measure"] },
        admission: {
          mode: "exclusive",
          operationId: "508b28a1-c8b6-44d1-bc65-188c3b915a00",
        },
      };

      const route = "/api/v1/terminals";

      const creating = harness.app.request(
        ...jsonPost(route, payload, {
          ...headers,
          [MACHINE_ACCESS_REQUEST_HEADER]: "1",
        }),
      );

      const id = await owner.requestId();
      expect(
        (await owner.submit("decide", { id, decision: "once" })).status,
      ).toBe(200);
      expect((await creating).status).toBe(201);
      const open = await waitForDaemonMessage(socket);

      if (open.type !== "terminal.open") throw new Error(open.type);
      acknowledgeTerminalOpen(
        { ...target, socket, harness },
        open,
        command.target.cwd,
      );

      const replay = await harness.app.request(
        ...jsonPost(route, payload, headers),
      );

      expect(replay.status).toBe(201);
      expect(await readJson(replay)).toMatchObject({ id: open.terminalId });
      expect(
        (
          await harness.app.request(
            ...jsonPost(
              route,
              { ...payload, start: { mode: "argv", argv: ["another"] } },
              headers,
            ),
          )
        ).status,
      ).toBe(409);
      expect(
        (await harness.app.request(...jsonPost(route, payload, siblingHeaders)))
          .status,
      ).toBe(403);
      expect(
        readDaemonOperationMessages(socket).filter(
          (m) => m.type === "terminal.open",
        ),
      ).toHaveLength(1);
      expect((await owner.state()).requests).toHaveLength(0);
    });
  });
  it.each(["machine", "global"])(
    "binds %s automatic commands to the original chat and ends access on revocation",
    async (scope) => {
      await withTestHarness(async (harness) => {
        const { command, headers, siblingHeaders, socket, target } =
          setupCommandGrant(harness);

        harness.deps.config.crossHostTerminalGrants = [];
        const owner = ownerAccess(harness);

        const enable = () =>
          owner.submit(
            "automatic",
            scope === "global"
              ? { allMachines: true }
              : { targetHostId: target.host.id },
          );

        expect((await enable()).status).toBe(200);

        const creating = harness.app.request(
          ...jsonPost("/api/v1/terminals", command, headers),
        );

        const open = await waitForDaemonMessage(socket);

        if (open.type !== "terminal.open")
          throw new Error(
            open.type === "host-rpc.request"
              ? `host-rpc.request:${open.command.type}`
              : open.type,
          );
        acknowledgeTerminalOpen(
          { ...target, socket, harness },
          open,
          command.target.cwd,
        );
        expect((await creating).status).toBe(201);
        const url = "/api/v1/terminals/" + open.terminalId;
        expect((await harness.app.request(url, { headers })).status).toBe(200);
        expect(
          (await harness.app.request(url, { headers: siblingHeaders })).status,
        ).toBe(403);
        const state = await owner.state();

        const id =
          scope === "global"
            ? state.globalAutomatic!.grantId
            : state.automatic![0]!.id;

        expect((await owner.submit("revoke", { id })).status).toBe(200);
        expect((await harness.app.request(url, { headers })).status).toBe(403);
        expect((await enable()).status).toBe(200);
        expect((await harness.app.request(url, { headers })).status).toBe(403);
      });
    },
  );

  it("limits the owner default to single checkout commands and applies exceptions to future destinations", async () => {
    await withTestHarness(async (harness) => {
      const owner = ownerAccess(harness);
      const configure = (data: unknown) => owner.submit("cross-project", data);
      expect((await owner.state()).crossProject).toEqual({
        enabled: false,
        overrides: [],
      });
      expect((await configure({ enabled: true })).status).toBe(200);

      const { source, target, headers, siblingHeaders, command, socket } =
        setupCommandGrant(harness);

      harness.deps.config.crossHostTerminalGrants = [];
      const targetHostId = target.host.id;

      const hidden = seedThread(harness.deps, {
        projectId: source.project.id,
        environmentId: source.environment.id,
        visibility: "hidden",
      });

      const checkout = {
        ...command,
        target: { kind: "environment", environmentId: target.environment.id },
        start: { mode: "argv", argv: ["git", "status"] },
      };

      const run = (payload: object, caller: Record<string, string> = headers) =>
        harness.app.request(...jsonPost("/api/v1/terminals", payload, caller));

      for (const caller of [
        headers,
        {},
        { ...owner.headers, ...headers },
        { ...owner.headers, origin: "https://other.invalid" },
      ]) {
        expect(
          (
            await harness.app.request(
              ...jsonPost(
                owner.route + "/cross-project",
                { enabled: false },
                caller,
              ),
            )
          ).status,
        ).toBe(403);
      }

      expect(
        (await configure({ targetHostId: "missing", mode: "allow" })).status,
      ).toBe(409);
      expect((await configure({ targetHostId, enabled: true })).status).toBe(
        400,
      );
      expect((await run(command)).status).toBe(403);
      expect(
        (await run({ ...checkout, start: { mode: "shell" } })).status,
      ).toBe(403);
      expect(
        (await run(checkout, { [INBOX_CALLER_THREAD_HEADER]: hidden.id }))
          .status,
      ).toBe(403);
      expect(
        (
          await run(checkout, {
            ...headers,
            [INBOX_CALLER_AUTOMATION_HEADER]: "job",
          })
        ).status,
      ).toBe(403);

      const creating = run(checkout);
      const open = await waitForDaemonMessage(socket);

      if (open.type !== "terminal.open")
        throw new Error(
          open.type === "host-rpc.request"
            ? `host-rpc.request:${open.command.type}`
            : open.type,
        );
      acknowledgeTerminalOpen(
        { ...target, socket, harness },
        open,
        target.environment.path!,
      );
      expect((await creating).status).toBe(201);
      const url = "/api/v1/terminals/" + open.terminalId;
      const read = () => harness.app.request(url, { headers });
      expect((await read()).status).toBe(200);
      expect(
        (await harness.app.request(url, { headers: siblingHeaders })).status,
      ).toBe(403);
      expect(
        (await harness.app.request(...jsonPost(url + "/restart", {}, headers)))
          .status,
      ).toBe(403);
      expect(
        (await configure({ targetHostId: source.host.id, mode: "block" }))
          .status,
      ).toBe(200);
      expect((await read()).status).toBe(200);
      expect((await configure({ targetHostId, mode: "block" })).status).toBe(
        200,
      );
      expect((await read()).status).toBe(403);
      expect(
        (
          await run(checkout, {
            ...headers,
            [MACHINE_ACCESS_REQUEST_HEADER]: "1",
          })
        ).status,
      ).toBe(403);
      expect((await owner.state()).requests).toEqual([]);
      expect((await configure({ targetHostId, mode: "inherit" })).status).toBe(
        200,
      );
      expect((await read()).status).toBe(403);
      expect((await owner.state()).crossProject).toEqual({
        enabled: true,
        overrides: [{ targetHostId: source.host.id, enabled: false }],
      });
    });
  });

  it("keeps an explicit allow when the default is off and revokes access when the exception is removed", async () => {
    await withTestHarness(async (harness) => {
      const { target, headers, command, socket } = setupCommandGrant(harness);
      const owner = ownerAccess(harness);
      const targetHostId = target.host.id;
      const configure = (data: unknown) => owner.submit("cross-project", data);

      const run = () =>
        harness.app.request(
          ...jsonPost(
            "/api/v1/terminals",
            {
              ...command,
              target: {
                kind: "environment",
                environmentId: target.environment.id,
              },
            },
            headers,
          ),
        );

      expect((await run()).status).toBe(403);
      expect(
        (await owner.submit("automatic", { allMachines: true })).status,
      ).toBe(200);
      expect((await run()).status).toBe(403);
      expect((await configure({ enabled: true })).status).toBe(200);
      expect((await configure({ targetHostId, mode: "allow" })).status).toBe(
        200,
      );
      expect((await configure({ enabled: false })).status).toBe(200);
      expect((await owner.state()).crossProject).toEqual({
        enabled: false,
        overrides: [{ targetHostId, enabled: true }],
      });
      const creating = run();
      const open = await waitForDaemonMessage(socket);

      if (open.type !== "terminal.open")
        throw new Error(
          open.type === "host-rpc.request"
            ? `host-rpc.request:${open.command.type}`
            : open.type,
        );
      acknowledgeTerminalOpen(
        { ...target, socket, harness },
        open,
        target.environment.path!,
      );
      expect((await creating).status).toBe(201);

      const read = () =>
        harness.app.request("/api/v1/terminals/" + open.terminalId, {
          headers,
        });

      expect((await read()).status).toBe(200);
      expect((await configure({ targetHostId, mode: "allow" })).status).toBe(
        200,
      );
      expect((await read()).status).toBe(200);
      harness.db
        .update(hosts)
        .set({ availability: "away" })
        .where(eq(hosts.id, targetHostId))
        .run();
      expect((await read()).status).toBe(403);
      expect((await configure({ targetHostId, mode: "inherit" })).status).toBe(
        200,
      );
      harness.db
        .update(hosts)
        .set({ availability: "available" })
        .where(eq(hosts.id, targetHostId))
        .run();
      expect((await run()).status).toBe(403);
      expect((await owner.state()).globalAutomatic?.grantId).toBeTruthy();
      expect((await configure({ targetHostId, mode: "allow" })).status).toBe(
        200,
      );
      expect((await read()).status).toBe(403);
    });
  });

  it("honors Auto access for a project workspace without granting a shell or access to other projects", async () => {
    await withTestHarness(async (harness) => {
      const { source, target, headers, command, socket } =
        setupCommandGrant(harness);

      const owner = ownerAccess(harness);

      const workspace = seedEnvironment(harness.deps, {
        hostId: target.host.id,
        projectId: source.project.id,
        path: "/repo",
      });

      await owner.submit("automatic", { targetHostId: target.host.id });

      const run = (environmentId: string, start: object) =>
        harness.app.request(
          ...jsonPost(
            "/api/v1/terminals",
            {
              ...command,
              start,
              target: { kind: "environment", environmentId },
            },
            headers,
          ),
        );

      expect((await run(workspace.id, { mode: "shell" })).status).toBe(403);
      expect((await run(target.environment.id, command.start)).status).toBe(
        403,
      );

      const creating = run(workspace.id, {
        mode: "argv",
        argv: ["git", "branch"],
      });

      const open = await waitForDaemonMessage(socket);

      if (open.type !== "terminal.open")
        throw new Error(
          open.type === "host-rpc.request"
            ? `host-rpc.request:${open.command.type}`
            : open.type,
        );
      acknowledgeTerminalOpen({ ...target, socket, harness }, open, "/repo");
      expect((await creating).status).toBe(201);
      const url = "/api/v1/terminals/" + open.terminalId;
      harness.deps.terminalSessions.handleDaemonTerminalMessage({
        hostId: target.host.id,
        sessionId: target.session.id,
        message: {
          type: "terminal.exited",
          terminalId: open.terminalId,
          exitCode: 0,
          closeReason: "process-exit",
        },
      });
      const output = harness.app.request(url + "/output", { headers });
      const attach = await waitForDaemonMessage(socket, 1);

      if (attach.type !== "terminal.attach") throw new Error(attach.type);

      const chunks = [
        { seq: 0, dataBase64: Buffer.from("main").toString("base64") },
      ];

      harness.deps.terminalSessions.handleDaemonTerminalMessage({
        hostId: target.host.id,
        sessionId: target.session.id,
        message: {
          type: "terminal.replay",
          terminalId: open.terminalId,
          requestId: attach.requestId,
          chunks,
          replayStartSeq: 0,
          nextSeq: 1,
        },
      });
      expect(await readJson(await output)).toMatchObject({
        chunks,
        exitCode: 0,
      });
      const id = (await owner.state()).automatic![0]!.id;
      await owner.submit("revoke", { id });
      expect((await harness.app.request(url, { headers })).status).toBe(403);
    });
  });
  it.each(["deny", "expire", "moved"] as const)(
    "never dispatches a remote checkout after %s",
    async (scenario) => {
      await withTestHarness(async (harness) => {
        const { source, target, headers, command, socket } =
          setupCommandGrant(harness);

        const owner = ownerAccess(harness);

        const workspace = seedEnvironment(harness.deps, {
          hostId: target.host.id,
          projectId: source.project.id,
          path: "/reviewed",
        });

        const [url, init] = jsonPost(
          "/api/v1/terminals",
          {
            ...command,
            target: { kind: "environment", environmentId: workspace.id },
          },
          { ...headers, [MACHINE_ACCESS_REQUEST_HEADER]: "1" },
        );

        if (scenario === "expire")
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const creating = harness.app.request(url, init);
        const id = await owner.requestId();

        if (scenario === "expire") {
          try {
            const request = (await owner.state()).requests[0]!;
            expect(request.expiresAt - request.createdAt).toBe(60 * 60_000);
            await vi.advanceTimersByTimeAsync(60 * 60_000 - 1_000);
            expect((await owner.state()).requests[0]?.id).toBe(id);
            await vi.advanceTimersByTimeAsync(1_000);
            expect((await owner.state()).requests).toEqual([]);
            expect(
              (await owner.submit("decide", { id, decision: "once" })).status,
            ).toBe(409);
          } finally {
            vi.useRealTimers();
          }
        } else {
          if (scenario === "moved")
            harness.db
              .update(environments)
              .set({ path: "/different" })
              .where(eq(environments.id, workspace.id))
              .run();

          const response = await owner.submit("decide", {
            id,
            decision: scenario === "deny" ? "deny" : "chat",
          });

          expect(response.status).toBe(scenario === "deny" ? 200 : 409);
        }

        expect(await readJson(await creating)).toMatchObject({
          code:
            scenario === "moved"
              ? "machine_access_changed"
              : scenario === "deny"
                ? "machine_access_denied"
                : "machine_access_expired",
        });
        expect(readDaemonOperationMessages(socket)).toEqual([]);
        expect((await owner.state()).grants).toEqual([]);
      });
    },
  );
  it.each(["machine", "environment"])(
    "applies one owner decision only to the requested %s command",
    async (scope) => {
      await withTestHarness(async (harness) => {
        const { source, command, headers, siblingHeaders, socket, target } =
          setupCommandGrant(harness);

        harness.deps.config.crossHostTerminalGrants = [];
        const owner = ownerAccess(harness);

        const workspace = seedEnvironment(harness.deps, {
          hostId: target.host.id,
          projectId: source.project.id,
          path: "/workspace/remote",
        });

        const env = scope === "environment";
        const cwd = env ? workspace.path! : command.target.cwd;

        const payloadTarget = env
          ? { kind: "environment", environmentId: workspace.id }
          : command.target;

        const creating = harness.app.request(
          ...jsonPost(
            "/api/v1/terminals",
            { ...command, target: payloadTarget },
            {
              ...headers,
              [MACHINE_ACCESS_REQUEST_HEADER]: "1",
            },
          ),
        );

        const id = await owner.requestId();
        const request = (await owner.state()).requests[0]!;
        expect(request.detail).toContain(cwd);
        expect(request.capability).toEqual("command");
        expect(readDaemonOperationMessages(socket)).toEqual([]);
        const payload = { id, decision: "once" };

        for (const caller of [
          headers,
          {},
          { ...owner.headers, ...headers },
          { ...owner.headers, origin: "https://other.invalid" },
        ]) {
          expect(
            (
              await harness.app.request(
                ...jsonPost(owner.route + "/decide", payload, caller),
              )
            ).status,
          ).toBe(403);
        }

        expect(
          (await owner.submit("decide", { id, decision: "automation" })).status,
        ).toBe(409);
        expect((await owner.submit("decide", payload)).status).toBe(200);
        expect((await owner.submit("decide", payload)).status).toBe(409);
        const open = await waitForDaemonMessage(socket);

        if (open.type !== "terminal.open")
          throw new Error(
            open.type === "host-rpc.request"
              ? `host-rpc.request:${open.command.type}`
              : open.type,
          );
        expect(open.start).toEqual(command.start);

        if (env)
          expect(open.target).toMatchObject({
            kind: "workspace",
            environmentId: workspace.id,
            workspaceContext: { workspacePath: cwd },
          });
        acknowledgeTerminalOpen({ ...target, socket, harness }, open, cwd);
        expect((await creating).status).toBe(201);
        const url = "/api/v1/terminals/" + open.terminalId;
        const key = "terminal-exit:" + open.terminalId;

        const wait = jsonPost(
          "/api/v1/threads/" + source.thread.id + "/waits",
          { key, events: [key], for: "Wait for command" },
          headers,
        );

        expect((await harness.app.request(...wait)).status).toBe(200);
        expect(
          (
            await harness.app.request(url + "/output", {
              headers: siblingHeaders,
            })
          ).status,
        ).toBe(403);
        expect((await harness.app.request(url, { headers })).status).toBe(200);
        expect(
          (await harness.app.request(url, { headers: siblingHeaders })).status,
        ).toBe(403);
        expect(
          (
            await harness.app.request(
              ...jsonPost(url + "/restart", {}, headers),
            )
          ).status,
        ).toBe(403);
        expect(
          (
            await harness.app.request(
              ...jsonPost("/api/v1/terminals", command, headers),
            )
          ).status,
        ).toBe(403);
        expect((await owner.state()).grants).toEqual([]);
        expect((await owner.state()).audit.map((e) => e.decision)).toEqual([
          "once",
        ]);
        expect(
          readDaemonOperationMessages(socket).filter(
            (m) => m.type === "terminal.open",
          ),
        ).toHaveLength(1);
      });
    },
  );
  it.each(["chat", "project"] as const)(
    "limits %s reads to the selected host, scope and capability until revocation",
    async (scope) => {
      await withTestHarness(async (harness) => {
        const { hostA, hostB, commandsB } = setupTwoHosts(harness);

        const sibling = seedThread(harness.deps, {
          projectId: hostA.project.id,
          environmentId: hostA.environment.id,
        });

        const owner = ownerAccess(harness);
        const headers = { [INBOX_CALLER_THREAD_HEADER]: hostA.thread.id };

        const read = (caller: Record<string, string>) =>
          harness.app.request(
            ...jsonPost(
              "/api/v1/files/read",
              { hostId: hostB.host.id, path: "/notes/secret.txt" },
              caller,
            ),
          );

        const waiting = read({
          ...headers,
          [MACHINE_ACCESS_REQUEST_HEADER]: "1",
        });

        const id = await owner.requestId();
        expect(commandsB).toHaveLength(0);
        expect(
          (await owner.submit("decide", { id, decision: scope })).status,
        ).toBe(200);
        expect((await waiting).status).toBe(200);
        expect((await read(headers)).status).toBe(200);
        expect(
          (await read({ [INBOX_CALLER_THREAD_HEADER]: sibling.id })).status,
        ).toBe(scope === "chat" ? 403 : 200);
        expect(
          (
            await read({
              ...headers,
              [INBOX_CALLER_AUTOMATION_HEADER]: "not-a-run",
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await harness.app.request(
              ...jsonPost(
                "/api/v1/files/write",
                {
                  hostId: hostB.host.id,
                  path: "/notes/unapproved",
                  content: "no",
                },
                headers,
              ),
            )
          ).status,
        ).toBe(403);
        const state = await owner.state();
        expect(state.grants).toHaveLength(1);
        expect(JSON.stringify(state.audit)).not.toContain("secret.txt");
        expect(
          (await owner.submit("revoke", { id: state.grants[0]!.id })).status,
        ).toBe(200);
        expect((await read(headers)).status).toBe(403);
        expect((await owner.state()).grants).toHaveLength(0);
        expect(commandsB).toHaveLength(scope === "chat" ? 2 : 3);
      });
    },
  );
  it("does not execute after denial, cancellation or loss of destination eligibility", async () => {
    await withTestHarness(async (harness) => {
      const { hostA, hostB, commandsB } = setupTwoHosts(harness);
      const owner = ownerAccess(harness);

      for (const scenario of ["deny", "cancel", "disabled"]) {
        const abort = new AbortController();

        const [path, init] = jsonPost(
          "/api/v1/files/read",
          { hostId: hostB.host.id, path: "/notes/secret.txt" },
          {
            [INBOX_CALLER_THREAD_HEADER]: hostA.thread.id,
            [MACHINE_ACCESS_REQUEST_HEADER]: "1",
          },
        );

        const waiting = harness.app.request(path, {
          ...init,
          signal: abort.signal,
        });

        const id = await owner.requestId();

        if (scenario === "cancel") abort.abort();

        if (scenario === "disabled")
          harness.db
            .update(hosts)
            .set({ executionEnabled: 0 })
            .where(eq(hosts.id, hostB.host.id))
            .run();

        const response = await owner.submit("decide", {
          id,
          decision: scenario === "deny" ? "deny" : "chat",
        });

        expect(response.status).toBe(scenario === "deny" ? 200 : 409);
        expect((await waiting).status).toBe(
          scenario === "disabled" ? 409 : 403,
        );
      }

      expect(commandsB).toHaveLength(0);
      expect((await owner.state()).grants).toEqual([]);
    });
  });
});

it("keeps an unattended run separate from a grant to its chat and rechecks the configured job before execution", async () => {
  await withTestHarness(async (harness) => {
    const { hostA, hostB, commandsB } = setupTwoHosts(harness);
    const threadId = hostA.thread.id;
    const owner = ownerAccess(harness);
    const path = "/api/v1/files/read";

    const read = () =>
      harness.app.request(
        ...jsonPost(
          path,
          { hostId: hostB.host.id, path: "/notes/secret.txt" },
          {
            [INBOX_CALLER_THREAD_HEADER]: threadId,
            [MACHINE_ACCESS_REQUEST_HEADER]: "1",
          },
        ),
      );

    const first = read();
    expect(
      (
        await owner.submit("decide", {
          id: await owner.requestId(),
          decision: "project",
        })
      ).status,
    ).toBe(200);
    expect((await first).status).toBe(200);
    harness.db
      .update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, threadId))
      .run();

    const definition = {
      projectId: hostA.project.id,
      automationId: "automation",
      name: "Inventory",
      fingerprint: "saved",
    };

    const run = {
      ...definition,
      requestId: timelineRequestId(1),
      runId: "nightly",
    };

    const unbind = bindAgentAutomations(harness.db, () => ({
      active: (id) => (id === threadId ? run : null),
      list: () => [
        { ...definition, source: { type: "thread" as const, threadId } },
      ],
    }));

    const events = buildTurnHeaderEvents({ turn: 1, turnId: "turn" });
    insertEvents(
      harness.db,
      noopNotifier,
      events.map((event, index) => ({
        ...event,
        threadId,
        sequence: index + 1,
      })),
    );
    expect(
      (await owner.submit("automatic", { targetHostId: hostB.host.id })).status,
    ).toBe(200);
    const missing = await read();
    expect(missing.status).toBe(403);
    expect(await readJson(missing)).toMatchObject({
      code: "machine_access_required",
    });
    const state = await owner.state();
    expect(
      (await owner.submit("automatic", { allMachines: true })).status,
    ).toBe(200);
    expect((await owner.state()).requests).toEqual(state.requests);
    const request = state.requests[0]!;
    expect(request.expiresAt - request.createdAt).toBe(24 * 60 * 60_000);
    expect(request.automationId).toBe(definition.automationId);
    expect(state.automations[0]?.fingerprint).toBe("saved");

    const approval = {
      automationId: definition.automationId,
      sourceHostId: hostA.host.id,
      targetHostId: hostB.host.id,
      capability: "read",
      fingerprint: "saved",
    };

    expect(
      (await owner.submit("authorize", { ...approval, fingerprint: "stale" }))
        .status,
    ).toBe(409);
    expect((await owner.submit("authorize", approval)).status).toBe(200);
    expect((await owner.state()).requests).toEqual([]);
    expect((await read()).status).toBe(200);
    definition.fingerprint = run.fingerprint = "changed";
    expect((await read()).status).toBe(403);
    expect(commandsB).toHaveLength(2);
    expect((await owner.state()).grants.map((g) => g.scope)).toEqual([
      "project",
    ]);
    await owner.submit("decide", {
      id: await owner.requestId(),
      decision: "deny",
    });
    unbind();
  });
});

it("retires saved chat access at archive even if the chat is reopened", async () => {
  await withTestHarness(async (harness) => {
    const { hostA, hostB } = setupTwoHosts(harness);
    const owner = ownerAccess(harness);
    const headers = { [INBOX_CALLER_THREAD_HEADER]: hostA.thread.id };
    const payload = { hostId: hostB.host.id, path: "/notes/secret.txt" };

    const read = harness.app.request(
      ...jsonPost("/api/v1/files/read", payload, {
        ...headers,
        [MACHINE_ACCESS_REQUEST_HEADER]: "1",
      }),
    );

    expect(
      (
        await owner.submit("decide", {
          id: await owner.requestId(),
          decision: "chat",
        })
      ).status,
    ).toBe(200);
    expect((await read).status).toBe(200);
    archiveThread(harness.db, noopNotifier, hostA.thread.id);
    unarchiveThread(harness.db, noopNotifier, hostA.thread.id);
    expect((await owner.state()).grants).toEqual([]);
    expect(
      (
        await harness.app.request(
          ...jsonPost("/api/v1/files/read", payload, headers),
        )
      ).status,
    ).toBe(403);
  });
});

it("prevents a chat pinned to one machine from inspecting or adopting on another", async () => {
  await withTestHarness(async (harness) => {
    const { hostA, hostB, commandsB } = setupTwoHosts(harness);
    const selector = { hostId: hostB.host.id, targetPath: "/tmp/selected" };
    const root = "/api/v1/projects/" + hostA.project.id + "/sources/";
    const headers = { [INBOX_CALLER_THREAD_HEADER]: hostA.thread.id };

    for (const [route, body] of [
      ["inspect-checkout", selector],
      ["adopt-checkout", { ...selector, decisionId: "no-choice" }],
    ] as const) {
      const response = await harness.app.request(
        ...jsonPost(root + route, body, headers),
      );

      expect(response.status).toBe(403);
      expect(await readJson(response)).toMatchObject({
        code: "cross_host_access_forbidden",
      });
    }

    expect(commandsB).toEqual([]);
  });
});
