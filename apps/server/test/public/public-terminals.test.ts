import {
  CommandAdmission,
  eligibleCommands,
} from "../../src/services/terminals/command-admission.js";
import { randomUUID } from "node:crypto";
import { replaceMachineEnvironment } from "../../src/services/machines/environment-settings.js";
import * as gitCredentials from "../../src/services/machines/git-credentials.js";
import {
  createTerminalSession,
  getAppSettings,
  setProjectGitRemoteUrlIfMissing,
  getTerminalSession,
  listTerminalSessions,
  setAppSettings,
} from "@omnyo/db";
import {
  hostDaemonOnlineRpcResponseMessageSchema,
  type HostDaemonDaemonWsMessage,
} from "@omnyo/host-daemon-contract";
import {
  apiErrorSchema,
  terminalListResponseSchema,
  terminalOutputResponseSchema,
  terminalSessionSchema,
} from "@omnyo/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readJson } from "../helpers/json.js";
import {
  expireArchiveUndoGrace,
  seedHost,
  seedEnvironment,
  seedPrimaryHost,
  seedProjectWithSource,
  seedSession,
  seedThread,
} from "../helpers/seed.js";
import { runThreadLifecycleSweep } from "../../src/services/system/periodic-sweeps.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import {
  handleDaemonSocketClosed,
  handleHostSessionOpened,
} from "../../src/internal/session-owner-side-effects.js";
import { onDaemonSocketOpen } from "../../src/ws/daemon-protocol.js";
import {
  acknowledgeTerminalOpen,
  createFakeBrowserSocket,
  createFakeDaemonSocket,
  createTerminalRouteFixture,
  getTerminalSessionForThread,
  getThreadlessTerminalSessionForEnvironment,
  listTerminalSessionsByThread,
  markDaemonTerminalSessionsDisconnected,
  markEnvironmentTerminalSessionsExited,
  markTerminalSessionExited,
  markTerminalSessionUserInput,
  markThreadTerminalSessionsExited,
  readBrowserMessages,
  readDaemonOperationMessages,
  seedExitedTerminalSession,
  startPendingEnvironmentTerminalOpen,
  startPendingStandaloneTerminalOpen,
  startPendingTerminalOpen,
  waitForDaemonMessage,
} from "../helpers/terminal-harness.js";

describe("public terminal routes", () => {
  let harnesses: TestAppHarness[] = [];

  beforeEach(() => {
    harnesses = [];
  });

  type TerminalFixture = Awaited<ReturnType<typeof createTerminalRouteFixture>>;

  async function newFixture(
    options?: Parameters<typeof createTerminalRouteFixture>[0],
  ) {
    const fixture = await createTerminalRouteFixture(options);

    harnesses.push(fixture.harness);

    return fixture;
  }

  function seedStoredTerminal(
    fixture: TerminalFixture,
    overrides: Partial<Parameters<typeof createTerminalSession>[1]> = {},
  ) {
    return createTerminalSession(fixture.harness.db, {
      cols: 120,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: fixture.environment.path ?? "/tmp/terminal-workspace",
      rows: 32,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
      ...overrides,
    });
  }

  function sendDaemonMsg(
    fixture: TerminalFixture,
    message: HostDaemonDaemonWsMessage,
    sessionId = fixture.session.id,
  ) {
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId,
      message,
    });
  }

  function jsonReq(
    fixture: TerminalFixture,
    path: string,
    method: "POST" | "PATCH" | "DELETE",
    body?: Record<string, unknown>,
  ) {
    return fixture.harness.app.request(path, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
  }

  function sendBrowserMsg(
    fixture: TerminalFixture,
    terminalId: string,
    socket: ReturnType<typeof createFakeBrowserSocket>,
    message: Parameters<
      TestAppHarness["deps"]["terminalSessions"]["handleBrowserTerminalMessage"]
    >[0]["message"],
  ) {
    fixture.harness.deps.terminalSessions.handleBrowserTerminalMessage({
      terminalId,
      socket,
      message,
    });
  }

  function connectReplacementDaemon(
    fixture: TerminalFixture,
    instanceId?: string,
  ) {
    const replacementSession = seedSession(
      fixture.harness.deps,
      fixture.host.id,
      instanceId === undefined ? undefined : { instanceId },
    );

    const replacementSocket = createFakeDaemonSocket();
    onDaemonSocketOpen(fixture.harness.deps, {
      hostId: fixture.host.id,
      sessionId: replacementSession.id,
      socket: replacementSocket,
    });

    return { replacementSession, replacementSocket };
  }

  function recordHostRpcResponse(
    fixture: TerminalFixture,
    message: Record<string, unknown>,
  ) {
    fixture.harness.hub.recordHostOnlineRpcResponse({
      message: hostDaemonOnlineRpcResponseMessageSchema.parse(message),
      sessionId: fixture.session.id,
    });
  }

  afterEach(async () => {
    for (const harness of harnesses) {
      await harness.cleanup();
    }
  });

  function admit(
    fixture: TerminalFixture,
    mode: "shared" | "exclusive",
    operationId = randomUUID(),
    threadId = fixture.thread.id,
  ) {
    return jsonReq(fixture, "/api/v1/terminals", "POST", {
      cols: 100,
      rows: 30,
      target: { kind: "thread", threadId },
      admission: { mode, operationId },
      start: { mode: "argv", argv: ["tool", "private-argument"] },
    });
  }

  async function submit(
    fixture: TerminalFixture,
    mode: "shared" | "exclusive",
    operationId = randomUUID(),
    threadId = fixture.thread.id,
  ) {
    const response = await admit(fixture, mode, operationId, threadId);
    expect(response.status).toBe(201);

    return terminalSessionSchema.parse(await readJson(response));
  }

  async function opening(fixture: TerminalFixture, index: number, id: string) {
    const m = await waitForDaemonMessage(fixture.socket, index);

    if (m.type !== "terminal.open") throw new Error("Missing command");
    expect(m.terminalId).toBe(id);
    expect(m.start).toMatchObject({ mode: "argv", timeoutMs: 1_800_000 });
    acknowledgeTerminalOpen(fixture, m);

    return m;
  }

  function exitManaged(
    fixture: TerminalFixture,
    terminalId: string,
    exitCode = 0,
    treeTermination: "confirmed" | "unverified" = "confirmed",
  ) {
    sendDaemonMsg(fixture, {
      type: "terminal.exited",
      terminalId,
      exitCode,
      treeTermination,
      daemonInstanceId: fixture.session.instanceId,
      closeReason: "process-exit",
    });
  }

  it("drains both earlier builds across chats before the controlled launch, including a failed build retry", async () => {
    const f = await newFixture();
    f.harness.hub.recordManagedCommandSupport(f.session.id);

    const another = () =>
      seedThread(f.harness.deps, {
        environmentId: f.environment.id,
        projectId: f.thread.projectId,
        status: "idle",
      }).id;

    const one = await submit(f, "shared");
    const two = await submit(f, "shared", randomUUID(), another());
    await opening(f, 0, one.id);
    await opening(f, 1, two.id);
    const guarded = await submit(f, "exclusive", randomUUID(), another());
    expect(guarded.title).not.toContain("private-argument");
    exitManaged(f, two.id, 1);
    const retry = await submit(f, "shared");
    expect(readDaemonOperationMessages(f.socket)).toHaveLength(2);
    expect(
      await f.harness.deps.terminalSessions.readTerminalOutput({
        terminalId: retry.id,
        query: {},
      }),
    ).toMatchObject({ chunks: [], status: "starting" });
    exitManaged(f, one.id);
    await opening(f, 2, guarded.id);
    expect(readDaemonOperationMessages(f.socket)).toHaveLength(3);
    exitManaged(f, guarded.id, 1);
    await opening(f, 3, retry.id);
    exitManaged(f, retry.id);
  });

  it("deduplicates before and after acknowledgement and rejects reuse for another operation", async () => {
    const f = await newFixture();
    f.harness.hub.recordManagedCommandSupport(f.session.id);
    const id = randomUUID();

    const [one, two] = await Promise.all([
      submit(f, "exclusive", id),
      submit(f, "exclusive", id),
    ]);

    expect(two.id).toBe(one.id);
    await opening(f, 0, one.id);
    expect((await admit(f, "shared", id)).status).toBe(409);
    exitManaged(f, one.id);
    expect(await submit(f, "exclusive", id)).toMatchObject({
      id: one.id,
      status: "exited",
      exitCode: 0,
    });
    expect(readDaemonOperationMessages(f.socket)).toHaveLength(1);
  });

  it("keeps a cancelled waiter from ever opening and requires ownership proof on exit", async () => {
    const f = await newFixture();
    f.harness.hub.recordManagedCommandSupport(f.session.id);
    const one = await submit(f, "exclusive");
    await opening(f, 0, one.id);
    const queued = await submit(f, "shared");

    const cancelled = await f.harness.deps.terminalSessions.closeTerminal({
      terminalId: queued.id,
      payload: { mode: "force", reason: "user" },
    });

    expect(cancelled.status).toBe("exited");
    sendDaemonMsg(f, {
      type: "terminal.exited",
      terminalId: one.id,
      exitCode: 0,
      daemonInstanceId: "stale",
      treeTermination: "confirmed",
      closeReason: "process-exit",
    });
    expect(
      f.harness.deps.terminalSessions.getTerminal({ terminalId: one.id })
        .status,
    ).toBe("running");
    exitManaged(f, one.id, 0, "unverified");
    expect((await admit(f, "shared")).status).toBe(409);
    exitManaged(f, one.id);
    const next = await submit(f, "shared");
    await opening(f, 1, next.id);
    exitManaged(f, next.id);
  });

  it("reconciles coordinator loss before dispatch and a lost exit acknowledgement without replay", async () => {
    const f = await newFixture();
    f.harness.hub.recordManagedCommandSupport(f.session.id);
    const activeId = randomUUID();
    const first = await submit(f, "shared", activeId);
    await opening(f, 0, first.id);
    const waitingId = randomUUID();
    const waiting = await submit(f, "exclusive", waitingId);
    const exits: string[] = [];

    const restarted = new CommandAdmission(
      f.harness.db,
      (row) => exits.push(row.id),
      () => {
        throw new Error("unexpected launch");
      },
    );

    restarted.recoverUnsent();
    restarted.recoverUnsent();
    expect(exits).toEqual([waiting.id]);
    expect(await submit(f, "exclusive", waitingId)).toMatchObject({
      id: waiting.id,
      status: "exited",
      exitCode: null,
    });
    expect((await submit(f, "shared", activeId)).id).toBe(first.id);
    restarted.recover(f.host.id, "another-instance", null);
    expect((await admit(f, "exclusive")).status).toBe(409);
    exitManaged(f, first.id);
    exitManaged(f, first.id);
    const next = await submit(f, "exclusive");
    await opening(f, 1, next.id);
    exitManaged(f, next.id);
    expect(readDaemonOperationMessages(f.socket)).toHaveLength(2);
  });

  it("releases an unconfirmed command only with evidence of a different boot", async () => {
    const f = await newFixture();
    const boot = randomUUID();
    f.harness.hub.recordManagedCommandSupport(f.session.id, boot);
    const first = await submit(f, "exclusive");
    await opening(f, 0, first.id);
    exitManaged(f, first.id, 0, "unverified");
    const restarted = new CommandAdmission(f.harness.db, vi.fn(), vi.fn());
    restarted.recover(f.host.id, "new-daemon", null);
    expect((await admit(f, "shared")).status).toBe(409);
    restarted.recover(f.host.id, "new-daemon", boot);
    expect((await admit(f, "shared")).status).toBe(409);
    restarted.recover(f.host.id, "new-daemon", randomUUID());
    const next = await submit(f, "shared");
    await opening(f, 1, next.id);
    exitManaged(f, next.id);
  });

  it("stops a chat's active and queued commands without starting the waiter", async () => {
    const f = await newFixture();
    f.harness.hub.recordManagedCommandSupport(f.session.id);
    const first = await submit(f, "exclusive");
    await opening(f, 0, first.id);
    const second = await submit(f, "shared");
    f.harness.deps.terminalSessions.stopManagedCommands(f.thread.id);
    expect(
      f.harness.deps.terminalSessions.getTerminal({ terminalId: second.id })
        .status,
    ).toBe("exited");
    const close = await waitForDaemonMessage(f.socket, 1);
    expect(close).toMatchObject({
      type: "terminal.close",
      terminalId: first.id,
    });
    exitManaged(f, first.id, 1);
    expect(readDaemonOperationMessages(f.socket)).toHaveLength(2);
  });

  it("admits only a shared prefix or one exclusive for every short arrival sequence", () => {
    for (let depth = 1; depth <= 7; depth++) {
      for (let bits = 0; bits < 2 ** depth; bits++) {
        const rows = Array.from({ length: depth }, (_, i) => ({
          terminalId: String(i),
          mode: (bits >> i) & 1 ? ("exclusive" as const) : ("shared" as const),
          phase: "queued" as const,
        }));

        const running = eligibleCommands(rows);
        expect(running).toContain("0");

        for (const [index, row] of rows.entries()) {
          const blocked =
            index !== 0 &&
            (row.mode === "exclusive" ||
              rows.slice(0, index).some((r) => r.mode === "exclusive"));

          expect(running.includes(row.terminalId)).toBe(!blocked);
        }
      }
    }
  });

  it("reserves the actual machine across projects and leaves another machine and ordinary terminals free", async () => {
    const f = await newFixture();
    const { harness } = f;
    harness.hub.recordManagedCommandSupport(f.session.id);
    const one = await submit(f, "exclusive");
    await opening(f, 0, one.id);

    const { project } = seedProjectWithSource(harness.deps, {
      hostId: f.host.id,
      path: "/tmp/independent-project",
    });

    const other = seedEnvironment(harness.deps, {
      hostId: f.host.id,
      path: "/tmp/independent-copy",
      projectId: project.id,
      status: "ready",
    });

    const owner = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: other.id,
      status: "idle",
    });

    const queued = await submit(f, "shared", randomUUID(), owner.id);
    const second = seedHost(harness.deps, { id: "independent-machine" });
    const session = seedSession(harness.deps, second.id);
    const socket = createFakeDaemonSocket();
    harness.hub.registerDaemon(session.id, second.id, socket);
    harness.hub.recordManagedCommandSupport(session.id);

    const response = await jsonReq(f, "/api/v1/terminals", "POST", {
      cols: 100,
      rows: 30,
      target: {
        kind: "host_path",
        hostId: second.id,
        cwd: "/tmp/other-machine",
      },
      start: { mode: "argv", argv: ["build"] },
      admission: { mode: "shared", operationId: randomUUID() },
    });

    expect(response.status).toBe(201);
    const next = terminalSessionSchema.parse(await readJson(response));
    const onOtherMachine = { ...f, host: second, session, socket };
    await opening(onOtherMachine, 0, next.id);
    exitManaged(onOtherMachine, next.id);

    const ordinary = jsonReq(f, "/api/v1/terminals", "POST", {
      cols: 100,
      rows: 30,
      target: { kind: "thread", threadId: f.thread.id },
      start: { mode: "argv", argv: ["read"] },
    });

    const m = await waitForDaemonMessage(f.socket, 1);

    if (m.type !== "terminal.open")
      throw new Error("Ordinary command did not start");
    expect(m.start).toEqual({ mode: "argv", argv: ["read"] });
    acknowledgeTerminalOpen(f, m);
    expect((await ordinary).status).toBe(201);
    exitManaged(f, one.id);
    await opening(f, 2, queued.id);
    exitManaged(f, queued.id);
  });

  it("refuses unsupported execution before creating an owned command", async () => {
    const f = await newFixture();
    expect((await admit(f, "exclusive")).status).toBe(409);
    expect(readDaemonOperationMessages(f.socket)).toHaveLength(0);
  });

  it("opens owner terminals on both hosts without automatic GitHub tokens", async () => {
    const resolve = vi
      .spyOn(gitCredentials, "resolveGitCredentials")
      .mockResolvedValue([
        {
          name: "GH_TOKEN",
          value: "terminal-secret",
          source: { core: "machine-git" },
          reason: "Read-only fixture",
        },
      ]);

    try {
      for (const primary of [true, false]) {
        const fixture = await createTerminalRouteFixture();
        harnesses.push(fixture.harness);
        setProjectGitRemoteUrlIfMissing(
          fixture.harness.db,
          fixture.harness.hub,
          fixture.thread.projectId,
          "https://github.com/example/repo.git",
        );
        setAppSettings(fixture.harness.db, {
          ...getAppSettings(fixture.harness.db),
          machineGitCredentialsEnabled: true,
        });

        if (primary) seedPrimaryHost(fixture.harness.deps, fixture.host.id);
        else {
          const primaryHost = seedHost(fixture.harness.deps, {
            id: `primary-${fixture.host.id}`,
          });

          seedPrimaryHost(fixture.harness.deps, primaryHost.id);
        }

        await replaceMachineEnvironment(
          fixture.harness.db,
          fixture.harness.deps.vault,
          {
            variables: [
              { name: "CUSTOM_TERMINAL", value: "terminal-value", note: null },
            ],
          },
        );
        const pending = await startPendingTerminalOpen(fixture);
        expect(pending.openMessage.contributedEnv).toEqual([
          expect.objectContaining({
            name: "CUSTOM_TERMINAL",
            value: "terminal-value",
          }),
        ]);

        expect(resolve).not.toHaveBeenCalled();
        acknowledgeTerminalOpen(fixture, pending.openMessage);
        expect((await pending.responsePromise).status).toBe(201);
        expect(
          JSON.stringify(
            listTerminalSessions(fixture.harness.db, {
              scope: { threadId: fixture.thread.id, kind: "thread" },
              visible: true,
            }),
          ),
        ).not.toContain("terminal-secret");
      }
    } finally {
      resolve.mockRestore();
    }
  });

  it("lists terminal sessions for a thread", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture);
    const exited = seedStoredTerminal(fixture, { title: "Terminal 2" });

    markTerminalSessionExited(fixture.harness.db, {
      terminalId: exited.id,
      exitCode: 0,
      closeReason: "user",
    });

    const response = await fixture.harness.app.request(
      `/api/v1/terminals?threadId=${encodeURIComponent(fixture.thread.id)}`,
    );

    expect(response.status).toBe(200);
    const body = terminalListResponseSchema.parse(await readJson(response));
    expect(body.sessions).toEqual([
      expect.objectContaining({
        id: stored.id,
        status: "running",
        title: "Terminal 1",
      }),
    ]);
  });

  it("gets and renames a terminal by ID without a redundant scope", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, { cols: 100, rows: 30 });

    const getResponse = await fixture.harness.app.request(
      `/api/v1/terminals/${stored.id}`,
    );

    expect(getResponse.status).toBe(200);
    expect(
      terminalSessionSchema.parse(await readJson(getResponse)),
    ).toMatchObject({
      id: stored.id,
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });

    const renameResponse = await jsonReq(
      fixture,
      `/api/v1/terminals/${stored.id}`,
      "PATCH",
      { title: "Dev server" },
    );

    expect(renameResponse.status).toBe(200);
    expect(
      terminalSessionSchema.parse(await readJson(renameResponse)),
    ).toMatchObject({
      id: stored.id,
      title: "Dev server",
    });
  });

  it.each([
    ["no scope", "/api/v1/terminals"],
    ["dual scope", "/api/v1/terminals?threadId=thr_one&environmentId=env_two"],
    ["cwd outside host scope", "/api/v1/terminals?threadId=thr_one&cwd=%2Ftmp"],
  ])("rejects terminal list requests with %s", async (_label, path) => {
    const harness = await createTestAppHarness();
    harnesses.push(harness);

    const response = await harness.app.request(path);

    expect(response.status).toBe(400);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "invalid_request",
    });
  });

  it("rejects an unknown explicit terminal host instead of falling back", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const response = await fixture.harness.app.request(
      "/api/v1/terminals?hostId=host_wrong",
    );

    expect(response.status).toBe(404);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "host_not_found",
    });
  });

  it("creates and lists threadless terminal sessions for an environment", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const pending = await startPendingEnvironmentTerminalOpen(fixture);

    expect(pending.openMessage).not.toHaveProperty("threadId");
    expect(pending.openMessage.target).toMatchObject({
      kind: "workspace",
      environmentId: fixture.environment.id,
      workspaceContext: {
        workspacePath: "/tmp/terminal-workspace",
      },
    });
    acknowledgeTerminalOpen(fixture, pending.openMessage);
    const response = await pending.responsePromise;

    expect(response.status).toBe(201);
    const created = terminalSessionSchema.parse(await readJson(response));
    expect(created).toMatchObject({
      environmentId: fixture.environment.id,
      threadId: null,
      status: "running",
      title: "zsh",
    });

    const environmentListResponse = await fixture.harness.app.request(
      `/api/v1/terminals?environmentId=${encodeURIComponent(
        fixture.environment.id,
      )}`,
    );

    expect(environmentListResponse.status).toBe(200);

    const environmentList = terminalListResponseSchema.parse(
      await readJson(environmentListResponse),
    );

    expect(environmentList.sessions).toEqual([
      expect.objectContaining({
        id: created.id,
        threadId: null,
      }),
    ]);

    const threadListResponse = await fixture.harness.app.request(
      `/api/v1/terminals?threadId=${encodeURIComponent(fixture.thread.id)}`,
    );

    const threadList = terminalListResponseSchema.parse(
      await readJson(threadListResponse),
    );

    expect(threadList.sessions).toEqual([]);
  });

  it("creates and lists terminal sessions for a host path without an environment", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const pending = await startPendingStandaloneTerminalOpen(fixture);

    expect(pending.openMessage).not.toHaveProperty("threadId");
    expect(pending.openMessage.target).toEqual({
      kind: "host_path",
      cwd: "/tmp/standalone-terminal",
    });
    acknowledgeTerminalOpen(
      fixture,
      pending.openMessage,
      "/tmp/standalone-terminal",
    );
    const response = await pending.responsePromise;

    expect(response.status).toBe(201);
    const created = terminalSessionSchema.parse(await readJson(response));
    expect(created).toMatchObject({
      environmentId: null,
      hostId: fixture.host.id,
      initialCwd: "/tmp/standalone-terminal",
      threadId: null,
      status: "running",
    });

    const listResponse = await fixture.harness.app.request(
      `/api/v1/terminals?hostId=${encodeURIComponent(
        fixture.host.id,
      )}&cwd=${encodeURIComponent("/tmp/standalone-terminal")}`,
    );

    expect(listResponse.status).toBe(200);
    const list = terminalListResponseSchema.parse(await readJson(listResponse));
    expect(list.sessions).toEqual([
      expect.objectContaining({
        id: created.id,
        environmentId: null,
        threadId: null,
      }),
    ]);
  });

  it("creates a host terminal without an environment or cwd", async () => {
    const fixture = await newFixture();

    const responsePromise = Promise.resolve(
      jsonReq(fixture, "/api/v1/terminals", "POST", {
        cols: 100,
        rows: 30,
        target: {
          kind: "host_path",
          hostId: fixture.host.id,
          cwd: null,
        },
      }),
    );

    const openMessage = await waitForDaemonMessage(fixture.socket);

    if (openMessage.type !== "terminal.open") {
      throw new Error(`Expected terminal.open, received ${openMessage.type}`);
    }

    expect(openMessage).not.toHaveProperty("threadId");
    expect(openMessage.target).toEqual({
      kind: "host_path",
      cwd: null,
    });
    acknowledgeTerminalOpen(fixture, openMessage, "/home/omnyo");

    const response = await responsePromise;
    expect(response.status).toBe(201);
    expect(terminalSessionSchema.parse(await readJson(response))).toMatchObject(
      {
        environmentId: null,
        hostId: fixture.host.id,
        initialCwd: "/home/omnyo",
        threadId: null,
        status: "running",
      },
    );
  });

  it.each([
    { code: "runtime_update_held", status: 409, retryable: true },
    { code: "direct_access_held", status: 409, retryable: true },
    { code: "terminal_open_failed", status: 502, retryable: undefined },
  ])(
    "classifies terminal admission response $code",
    async ({ code, status, retryable }) => {
      const fixture = await newFixture();
      const errorLog = vi.spyOn(fixture.harness.deps.logger, "error");
      const pending = await startPendingTerminalOpen(fixture);
      sendDaemonMsg(fixture, {
        type: "terminal.error",
        requestId: pending.openMessage.requestId,
        terminalId: pending.openMessage.terminalId,
        code,
        message: "Worker admission status",
      });
      const response = await pending.responsePromise;
      expect(response.status).toBe(status);
      const error = apiErrorSchema.parse(await readJson(response));
      expect(error.code).toBe(code);
      expect(error.retryable).toBe(retryable);

      if (status === 409) expect(errorLog).not.toHaveBeenCalled();
      else expect(errorLog).toHaveBeenCalledOnce();
    },
  );

  it("keeps a non-empty cwd for a host home terminal disconnected before open", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const responsePromise = Promise.resolve(
      fixture.harness.app.request("/api/v1/terminals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cols: 100,
          rows: 30,
          target: {
            kind: "host_path",
            hostId: fixture.host.id,
            cwd: null,
          },
        }),
      }),
    );

    const openMessage = await waitForDaemonMessage(fixture.socket);

    if (openMessage.type !== "terminal.open") {
      throw new Error(`Expected terminal.open, received ${openMessage.type}`);
    }

    fixture.harness.deps.terminalSessions.handleDaemonSessionClosed({
      sessionId: fixture.session.id,
    });

    const response = await responsePromise;
    expect(response.status).toBe(502);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "host_disconnected",
    });

    const listResponse = await fixture.harness.app.request(
      `/api/v1/terminals?hostId=${encodeURIComponent(fixture.host.id)}`,
    );

    expect(listResponse.status).toBe(200);
    const list = terminalListResponseSchema.parse(await readJson(listResponse));
    expect(list.sessions).toEqual([
      expect.objectContaining({
        id: openMessage.terminalId,
        environmentId: null,
        initialCwd: "~",
        status: "disconnected",
        threadId: null,
      }),
    ]);
  });

  it("attaches browser sockets to threadless terminal sessions", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, { threadId: null });

    const browserSocket = createFakeBrowserSocket();

    fixture.harness.deps.terminalSessions.attachBrowserTerminal({
      outputAcks: false,
      socket: browserSocket,
      sinceSeq: 0,
      terminalId: stored.id,
    });
    const attachMessage = await waitForDaemonMessage(fixture.socket);
    expect(attachMessage).toMatchObject({
      type: "terminal.attach",
      terminalId: stored.id,
      sinceSeq: 0,
      tailBytes: 512 * 1024,
    });

    if (attachMessage.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${attachMessage.type}`,
      );
    }

    sendDaemonMsg(fixture, {
      type: "terminal.replay",
      requestId: attachMessage.requestId,
      terminalId: stored.id,
      chunks: [],
      replayStartSeq: 0,
      nextSeq: 0,
    });
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "attached",
        session: expect.objectContaining({
          id: stored.id,
          threadId: null,
        }),
      }),
    );

    sendBrowserMsg(fixture, stored.id, browserSocket, {
      type: "input",
      dataBase64: Buffer.from("pwd\n").toString("base64"),
    });
    const inputMessage = await waitForDaemonMessage(fixture.socket, 1);
    expect(inputMessage).toMatchObject({
      type: "terminal.input",
      terminalId: stored.id,
    });
    expect(
      getThreadlessTerminalSessionForEnvironment(fixture.harness.db, {
        environmentId: fixture.environment.id,
        terminalId: stored.id,
      }),
    ).toMatchObject({
      lastUserInputAt: expect.any(Number),
    });
  });

  it("rejects terminal creation when the thread has no environment", async () => {
    const harness = await createTestAppHarness();
    harnesses.push(harness);
    const host = seedHost(harness.deps, { id: "terminal-no-env-host" });

    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
      path: "/tmp/terminal-no-env-project",
    });

    const thread = seedThread(harness.deps, {
      environmentId: null,
      projectId: project.id,
      status: "idle",
    });

    const response = await harness.app.request("/api/v1/terminals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cols: 80,
        rows: 24,
        target: { kind: "thread", threadId: thread.id },
      }),
    });

    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "thread_environment_unavailable",
      details: {
        reason: "never_attached",
        environmentStatus: null,
      },
    });
  });

  it("opens a terminal after the daemon acknowledges the PTY", async () => {
    const fixture = await newFixture();

    const responsePromise = jsonReq(fixture, "/api/v1/terminals", "POST", {
      cols: 100,
      rows: 30,
      target: { kind: "thread", threadId: fixture.thread.id },
    });

    const openMessage = await waitForDaemonMessage(fixture.socket);

    if (openMessage.type !== "terminal.open") {
      throw new Error(`Expected terminal.open, received ${openMessage.type}`);
    }

    expect(openMessage).toMatchObject({
      cols: 100,
      rows: 30,
      threadId: fixture.thread.id,
      target: {
        kind: "workspace",
        environmentId: fixture.environment.id,
        workspaceContext: {
          workspacePath: "/tmp/terminal-workspace",
        },
      },
    });

    sendDaemonMsg(fixture, {
      type: "terminal.opened",
      requestId: openMessage.requestId,
      terminalId: openMessage.terminalId,
      shell: "/bin/zsh",
      title: "zsh",
      initialCwd: "/tmp/terminal-workspace",
      cols: 100,
      rows: 30,
    });

    const response = await responsePromise;
    expect(response.status).toBe(201);
    const body = terminalSessionSchema.parse(await readJson(response));
    expect(body).toMatchObject({
      hostId: fixture.environment.hostId,
      threadId: fixture.thread.id,
      initialCwd: "/tmp/terminal-workspace",
      status: "running",
      title: "zsh",
    });
  });

  it.each([
    { exitCode: 0, order: "opened-first" },
    { exitCode: 7, order: "opened-first" },
    { exitCode: 0, order: "exited-first" },
    { exitCode: 7, order: "exited-first" },
  ])(
    "returns a naturally completed terminal ($order, exit $exitCode)",
    async ({ exitCode, order }) => {
      const fixture = await newFixture();

      const { openMessage, responsePromise } =
        await startPendingStandaloneTerminalOpen(fixture);

      if (order === "opened-first") {
        acknowledgeTerminalOpen(
          fixture,
          openMessage,
          "/tmp/standalone-terminal",
        );
      }

      sendDaemonMsg(fixture, {
        type: "terminal.exited",
        terminalId: openMessage.terminalId,
        exitCode,
        closeReason: "process-exit",
      });

      if (order === "exited-first") {
        acknowledgeTerminalOpen(
          fixture,
          openMessage,
          "/tmp/standalone-terminal",
        );
      }

      const response = await responsePromise;
      expect(response.status).toBe(201);
      expect(
        terminalSessionSchema.parse(await readJson(response)),
      ).toMatchObject({
        id: openMessage.terminalId,
        hostId: fixture.host.id,
        status: "exited",
        exitCode,
        closeReason: "process-exit",
      });
      expect(
        getTerminalSession(fixture.harness.db, {
          kind: "terminal",
          terminalId: openMessage.terminalId,
        }),
      ).toMatchObject({ status: "exited", exitCode, daemonSessionId: null });
      expect(
        readDaemonOperationMessages(fixture.socket).filter(
          (message) => message.type === "terminal.close",
        ),
      ).toEqual([]);
    },
  );

  it("rejects a naturally completed open from a replaced daemon and retains its identity", async () => {
    const fixture = await newFixture();

    const { openMessage, responsePromise } =
      await startPendingStandaloneTerminalOpen(fixture);

    sendDaemonMsg(fixture, {
      type: "terminal.exited",
      terminalId: openMessage.terminalId,
      exitCode: 0,
      closeReason: "process-exit",
    });

    connectReplacementDaemon(
      fixture,
      "instance-replaced-before-create-response",
    );
    acknowledgeTerminalOpen(fixture, openMessage, "/tmp/standalone-terminal");

    const response = await responsePromise;
    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_open_cancelled",
      details: {
        terminalId: openMessage.terminalId,
        hostId: fixture.host.id,
        daemonSessionId: fixture.session.id,
        requestId: openMessage.requestId,
      },
    });
    expect(
      getTerminalSession(fixture.harness.db, {
        kind: "terminal",
        terminalId: openMessage.terminalId,
      }),
    ).toMatchObject({ status: "exited", exitCode: 0, daemonSessionId: null });
  });

  it("opens a command terminal with thread context for the daemon", async () => {
    const fixture = await newFixture();

    const responsePromise = jsonReq(fixture, "/api/v1/terminals", "POST", {
      cols: 100,
      rows: 30,
      start: { mode: "command", command: "pnpm dev" },
      target: { kind: "thread", threadId: fixture.thread.id },
    });

    const openMessage = await waitForDaemonMessage(fixture.socket);

    if (openMessage.type !== "terminal.open") {
      throw new Error(`Expected terminal.open, received ${openMessage.type}`);
    }

    expect(openMessage).toMatchObject({
      threadId: fixture.thread.id,
      start: { mode: "command", command: "pnpm dev" },
      target: {
        kind: "workspace",
        environmentId: fixture.environment.id,
        workspaceContext: {
          workspacePath: "/tmp/terminal-workspace",
        },
      },
    });

    acknowledgeTerminalOpen(fixture, openMessage);
    const response = await responsePromise;
    expect(response.status).toBe(201);
    expect(
      getTerminalSession(fixture.harness.db, {
        kind: "terminal",
        terminalId: openMessage.terminalId,
      }),
    ).toMatchObject({ singleCommand: true, exitedAt: null });
  });

  it("sends input to a running terminal over the daemon session", async () => {
    const fixture = await newFixture();

    const session = seedStoredTerminal(fixture);

    const notify = vi.spyOn(
      fixture.harness.pluginService.events,
      "emitTerminalInput",
    );

    const response = await jsonReq(
      fixture,
      `/api/v1/terminals/${session.id}/input`,
      "POST",
      { dataBase64: Buffer.from("echo hi\n", "utf8").toString("base64") },
    );

    expect(response.status).toBe(200);
    expect(notify).toHaveBeenCalledOnce();
    expect(notify.mock.calls[0]?.[0]).toMatchObject({
      id: session.id,
      hostId: fixture.host.id,
    });
    expect(notify.mock.calls[0]?.[0]).not.toHaveProperty("dataBase64");
    const inputMessage = await waitForDaemonMessage(fixture.socket);
    expect(inputMessage).toMatchObject({
      type: "terminal.input",
      terminalId: session.id,
      dataBase64: Buffer.from("echo hi\n", "utf8").toString("base64"),
    });
    expect(
      getTerminalSessionForThread(fixture.harness.db, {
        threadId: fixture.thread.id,
        terminalId: session.id,
      })?.lastUserInputAt,
    ).not.toBeNull();
  });

  it("resizes a running terminal over the daemon session", async () => {
    const fixture = await newFixture();

    const session = seedStoredTerminal(fixture);

    const response = await jsonReq(
      fixture,
      `/api/v1/terminals/${session.id}/resize`,
      "POST",
      { cols: 140, rows: 40 },
    );

    expect(response.status).toBe(200);
    expect(terminalSessionSchema.parse(await readJson(response))).toEqual(
      expect.objectContaining({
        id: session.id,
        cols: 140,
        rows: 40,
      }),
    );
    const resizeMessage = await waitForDaemonMessage(fixture.socket);
    expect(resizeMessage).toMatchObject({
      type: "terminal.resize",
      terminalId: session.id,
      cols: 140,
      rows: 40,
    });
  });

  it.each([
    "complete",
    "sequence gap",
    "wrong bounds",
    "byte limit",
    "chunk limit",
    "disconnect",
  ] as const)(
    "reads fragmented output by requesting daemon replay (%s)",
    async (outcome) => {
      const fixture = await newFixture();

      const session =
        outcome === "disconnect"
          ? seedExitedTerminalSession(fixture, {
              daemonSessionId: fixture.session.id,
            })
          : seedStoredTerminal(fixture);

      const responsePromise = fixture.harness.app.request(
        `/api/v1/terminals/${session.id}/output?sinceSeq=2&limitChunks=1&tailBytes=3`,
      );

      const attachMessage = await waitForDaemonMessage(fixture.socket);

      if (attachMessage.type !== "terminal.attach") {
        throw new Error(
          `Expected terminal.attach, received ${attachMessage.type}`,
        );
      }

      expect(attachMessage).toMatchObject({
        terminalId: session.id,
        sinceSeq: 2,
        limitChunks: 1,
        tailBytes: 3,
      });

      const remaining =
        outcome === "byte limit" ? 64 : outcome === "chunk limit" ? 10_000 : 1;

      const result =
        outcome === "byte limit"
          ? Buffer.alloc(65_536).toString("base64")
          : Buffer.from("new").toString("base64");

      const replay = {
        type: "terminal.replay" as const,
        requestId: attachMessage.requestId,
        terminalId: session.id,
        replayStartSeq: 2,
        nextSeq: 3 + remaining,
      };

      const send = (
        message: Extract<
          HostDaemonDaemonWsMessage,
          { type: "terminal.replay" }
        >,
      ) =>
        fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
          hostId: fixture.host.id,
          sessionId: fixture.session.id,
          message,
        });

      send({
        ...replay,
        more: true,
        chunks: [{ seq: 2, dataBase64: Buffer.from("old").toString("base64") }],
      });

      if (outcome === "disconnect")
        fixture.harness.deps.terminalSessions.handleDaemonSessionClosed({
          sessionId: fixture.session.id,
        });
      send({
        ...replay,
        nextSeq: outcome === "wrong bounds" ? 5 : replay.nextSeq,
        chunks: Array.from({ length: remaining }, (_, index) => ({
          seq: (outcome === "sequence gap" ? 4 : 3) + index,
          dataBase64: result,
        })),
      });
      const response = await responsePromise;

      if (outcome !== "complete") {
        expect(response.status).toBe(outcome === "disconnect" ? 409 : 502);
        expect(await readJson(response)).toMatchObject({
          code:
            outcome === "disconnect"
              ? "terminal_output_unavailable"
              : "invalid_terminal_replay",
        });

        return;
      }

      expect(response.status).toBe(200);
      expect(
        terminalOutputResponseSchema.parse(await readJson(response)),
      ).toEqual({
        chunks: [
          {
            seq: 3,
            dataBase64: Buffer.from("new", "utf8").toString("base64"),
          },
        ],
        nextSeq: 4,
        truncated: true,
        status: "running",
        exitCode: null,
        closeReason: null,
      });
    },
  );

  it("reads retained output for an exited terminal", async () => {
    const fixture = await newFixture();

    const session = seedExitedTerminalSession(fixture, {
      daemonSessionId: fixture.session.id,
    });

    const responsePromise = fixture.harness.app.request(
      `/api/v1/terminals/${session.id}/output`,
    );

    const attachMessage = await waitForDaemonMessage(fixture.socket);

    if (attachMessage.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${attachMessage.type}`,
      );
    }

    sendDaemonMsg(fixture, {
      type: "terminal.replay",
      requestId: attachMessage.requestId,
      terminalId: session.id,
      chunks: [
        {
          seq: 0,
          dataBase64: Buffer.from("build failed\n", "utf8").toString("base64"),
        },
      ],
      replayStartSeq: 0,
      nextSeq: 1,
    });

    const response = await responsePromise;
    expect(response.status).toBe(200);
    expect(
      terminalOutputResponseSchema.parse(await readJson(response)),
    ).toEqual({
      chunks: [
        {
          seq: 0,
          dataBase64: Buffer.from("build failed\n", "utf8").toString("base64"),
        },
      ],
      nextSeq: 1,
      truncated: false,
      status: "exited",
      exitCode: 1,
      closeReason: "process-exit",
    });
  });

  it("falls back to retained output when a terminal exits during the read", async () => {
    const fixture = await newFixture();

    const session = seedStoredTerminal(fixture);

    const responsePromise = fixture.harness.app.request(
      `/api/v1/terminals/${session.id}/output`,
    );

    await waitForDaemonMessage(fixture.socket);
    sendDaemonMsg(fixture, {
      type: "terminal.exited",
      terminalId: session.id,
      exitCode: 2,
      closeReason: "process-exit",
    });
    const retryMessage = await waitForDaemonMessage(fixture.socket, 1);

    if (retryMessage.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${retryMessage.type}`,
      );
    }

    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.replay",
        requestId: retryMessage.requestId,
        terminalId: session.id,
        chunks: [
          {
            seq: 0,
            dataBase64: Buffer.from("build failed\n", "utf8").toString(
              "base64",
            ),
          },
        ],
        replayStartSeq: 0,
        nextSeq: 1,
      },
    });

    const response = await responsePromise;
    expect(response.status).toBe(200);
    expect(
      terminalOutputResponseSchema.parse(await readJson(response)),
    ).toEqual({
      chunks: [
        {
          seq: 0,
          dataBase64: Buffer.from("build failed\n", "utf8").toString("base64"),
        },
      ],
      nextSeq: 1,
      truncated: false,
      status: "exited",
      exitCode: 2,
      closeReason: "process-exit",
    });
  });

  it("explains that the host no longer has output for an exited terminal", async () => {
    const fixture = await newFixture();

    const session = seedExitedTerminalSession(fixture, {
      daemonSessionId: fixture.session.id,
    });

    const responsePromise = fixture.harness.app.request(
      `/api/v1/terminals/${session.id}/output`,
    );

    const attachMessage = await waitForDaemonMessage(fixture.socket);

    if (attachMessage.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${attachMessage.type}`,
      );
    }

    sendDaemonMsg(fixture, {
      type: "terminal.error",
      requestId: attachMessage.requestId,
      terminalId: session.id,
      code: "terminal_not_found",
      message: "Terminal session is not open",
    });

    const response = await responsePromise;
    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_output_unavailable",
      message: expect.stringContaining("30 minutes"),
    });
  });

  it("explains that the host that ran an exited terminal is gone", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const session = seedExitedTerminalSession(fixture, {
      daemonSessionId: fixture.session.id,
    });

    handleDaemonSocketClosed(fixture.harness.deps, {
      sessionId: fixture.session.id,
    });

    const response = await fixture.harness.app.request(
      `/api/v1/terminals/${session.id}/output`,
    );

    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_output_unavailable",
      message: expect.stringContaining("no longer connected"),
    });
    expect(readDaemonOperationMessages(fixture.socket)).toEqual([]);
  });

  it("rejects output reads for terminals that are not running", async () => {
    const fixture = await newFixture();

    const session = seedStoredTerminal(fixture);

    markDaemonTerminalSessionsDisconnected(fixture.harness.db, {
      daemonSessionId: fixture.session.id,
    });

    const response = await fixture.harness.app.request(
      `/api/v1/terminals/${session.id}/output`,
    );

    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_output_unavailable",
      message:
        "Terminal output is unavailable because the session is not running",
    });
    expect(readDaemonOperationMessages(fixture.socket)).toEqual([]);
  });

  it("does not resurrect a pending terminal after thread deletion", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const { openMessage, responsePromise } =
      await startPendingTerminalOpen(fixture);

    markThreadTerminalSessionsExited(fixture.harness.db, {
      threadId: fixture.thread.id,
      closeReason: "thread-deleted",
    });
    acknowledgeTerminalOpen(fixture, openMessage);

    const response = await responsePromise;
    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_open_cancelled",
    });
    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        id: openMessage.terminalId,
        closeReason: "thread-deleted",
        daemonSessionId: null,
        status: "exited",
      }),
    ]);
    const closeMessage = await waitForDaemonMessage(fixture.socket, 1);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: openMessage.terminalId,
      reason: "thread-deleted",
    });
  });

  it("does not resurrect a pending terminal after environment destruction", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const { openMessage, responsePromise } =
      await startPendingTerminalOpen(fixture);

    markEnvironmentTerminalSessionsExited(fixture.harness.db, {
      environmentId: fixture.environment.id,
      closeReason: "environment-destroyed",
    });
    acknowledgeTerminalOpen(fixture, openMessage);

    const response = await responsePromise;
    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_open_cancelled",
    });
    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        id: openMessage.terminalId,
        closeReason: "environment-destroyed",
        daemonSessionId: null,
        status: "exited",
      }),
    ]);
    const closeMessage = await waitForDaemonMessage(fixture.socket, 1);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: openMessage.terminalId,
      reason: "environment-destroyed",
    });
  });

  it("does not resurrect a pending terminal after daemon disconnect", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const { openMessage, responsePromise } =
      await startPendingTerminalOpen(fixture);

    markDaemonTerminalSessionsDisconnected(fixture.harness.db, {
      daemonSessionId: fixture.session.id,
    });
    acknowledgeTerminalOpen(fixture, openMessage);

    const response = await responsePromise;
    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_open_cancelled",
    });
    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        id: openMessage.terminalId,
        daemonSessionId: null,
        status: "disconnected",
      }),
    ]);
    const closeMessage = await waitForDaemonMessage(fixture.socket, 1);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: openMessage.terminalId,
      reason: "daemon-disconnect",
    });
  });

  it("marks timed-out terminal opens exited", async () => {
    const fixture = await newFixture({ terminalOpenTimeoutMs: 50 });

    const response = await jsonReq(fixture, "/api/v1/terminals", "POST", {
      cols: 80,
      rows: 24,
      target: { kind: "thread", threadId: fixture.thread.id },
    });

    expect(response.status).toBe(504);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_open_timeout",
    });

    const sessions = listTerminalSessionsByThread(
      fixture.harness.db,
      fixture.thread.id,
    );

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      closeReason: "open-timeout",
      status: "exited",
    });
    const closeMessage = readDaemonOperationMessages(fixture.socket)[1];
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      reason: "open-timeout",
    });
  });

  it("reattaches disconnected terminals when the same daemon instance reconnects and replays the output browsers missed", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
    });

    const browserSocket = createFakeBrowserSocket();
    fixture.harness.hub.registerTerminalClient(stored.id, browserSocket);

    const chunk = (seq: number) => ({
      seq,
      dataBase64: Buffer.from(`chunk-${seq}`).toString("base64"),
    });

    const sendOutput = (sessionId: string, seq: number) =>
      sendDaemonMsg(
        fixture,
        {
          type: "terminal.output",
          terminalId: stored.id,
          chunk: chunk(seq),
        },
        sessionId,
      );

    const browserOutputSeqs = () =>
      readBrowserMessages(browserSocket).flatMap((message) =>
        message.type === "output" ? [message.chunk.seq] : [],
      );

    sendOutput(fixture.session.id, 0);
    handleDaemonSocketClosed(fixture.harness.deps, {
      sessionId: fixture.session.id,
    });

    const { replacementSession, replacementSocket } =
      connectReplacementDaemon(fixture);

    expect(
      getTerminalSessionForThread(fixture.harness.db, {
        terminalId: stored.id,
        threadId: fixture.thread.id,
      }),
    ).toMatchObject({
      daemonSessionId: replacementSession.id,
      status: "running",
    });
    expect(readBrowserMessages(browserSocket).at(-1)).toMatchObject({
      type: "session-updated",
      session: { id: stored.id, status: "running" },
    });

    const attach = readDaemonOperationMessages(replacementSocket).find(
      (message) => message.type === "terminal.attach",
    );

    if (attach?.type !== "terminal.attach") {
      throw new Error("Expected a catch-up terminal.attach");
    }

    expect(attach).toMatchObject({ terminalId: stored.id, sinceSeq: 1 });
    expect(
      readDaemonOperationMessages(replacementSocket).some(
        (message) => message.type === "terminal.close",
      ),
    ).toBe(false);

    sendOutput(replacementSession.id, 3);
    expect(browserOutputSeqs()).toEqual([0]);

    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: replacementSession.id,
      message: {
        type: "terminal.replay",
        requestId: attach.requestId,
        terminalId: stored.id,
        chunks: [chunk(1), chunk(2), chunk(3)],
        replayStartSeq: 1,
        nextSeq: 4,
      },
    });
    sendOutput(replacementSession.id, 4);

    expect(browserOutputSeqs()).toEqual([0, 1, 2, 3, 4]);
  });

  it.each([
    { name: "whose terminal is already disconnected", closeSession: true },
    { name: "before its daemon has re-registered", closeSession: false },
  ])(
    "keeps a browser that attaches $name and catches it up when the terminal reattaches",
    async ({ closeSession }) => {
      const fixture = await newFixture();

      const stored = seedStoredTerminal(fixture, {
        cols: 80,
        initialCwd: "/tmp/terminal-workspace",
        rows: 24,
      });

      if (closeSession) {
        handleDaemonSocketClosed(fixture.harness.deps, {
          sessionId: fixture.session.id,
        });
      } else {
        fixture.harness.hub.unregisterDaemon(fixture.session.id);
      }

      const browserSocket = createFakeBrowserSocket();
      fixture.harness.deps.terminalSessions.attachBrowserTerminal({
        outputAcks: false,
        socket: browserSocket,
        sinceSeq: 5,
        terminalId: stored.id,
      });

      sendBrowserMsg(fixture, stored.id, browserSocket, {
        type: "resize",
        cols: 100,
        rows: 30,
      });
      sendBrowserMsg(fixture, stored.id, browserSocket, {
        type: "input",
        dataBase64: btoa("ls\n"),
      });
      expect(
        readBrowserMessages(browserSocket).filter(
          (message) => message.type === "error",
        ),
      ).toEqual([]);
      expect(
        getTerminalSessionForThread(fixture.harness.db, {
          terminalId: stored.id,
          threadId: fixture.thread.id,
        }),
      ).toMatchObject({ status: "disconnected" });

      const { replacementSocket } = connectReplacementDaemon(fixture);

      expect(readBrowserMessages(browserSocket).at(-1)).toMatchObject({
        type: "session-updated",
        session: { id: stored.id, status: "running" },
      });
      expect(
        readDaemonOperationMessages(replacementSocket).find(
          (message) => message.type === "terminal.attach",
        ),
      ).toMatchObject({ terminalId: stored.id, sinceSeq: 5 });
    },
  );

  it("expires disconnected terminals when a restarted daemon instance reconnects", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
    });

    const browserSocket = createFakeBrowserSocket();
    fixture.harness.hub.registerTerminalClient(stored.id, browserSocket);

    handleDaemonSocketClosed(fixture.harness.deps, {
      sessionId: fixture.session.id,
    });

    const { replacementSocket } = connectReplacementDaemon(
      fixture,
      "instance-restarted",
    );

    expect(await waitForDaemonMessage(replacementSocket)).toEqual({
      type: "connect-shares.replace",
      generation: 0,
      ports: [],
    });
    const closeMessage = await waitForDaemonMessage(replacementSocket, 1);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "daemon-disconnect",
    });
    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        id: stored.id,
        closeReason: "daemon-disconnect",
        daemonSessionId: null,
        status: "exited",
      }),
    ]);
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "exited",
        session: expect.objectContaining({
          id: stored.id,
          closeReason: "daemon-disconnect",
          status: "exited",
        }),
      }),
    );
  });

  it("expires terminals when a replacement daemon session opens before the old socket closes", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
    });

    const browserSocket = createFakeBrowserSocket();
    fixture.harness.hub.registerTerminalClient(stored.id, browserSocket);

    const replacementSession = seedSession(
      fixture.harness.deps,
      fixture.host.id,
      { instanceId: "instance-restarted" },
    );

    await handleHostSessionOpened(fixture.harness.deps, {
      activeThreads: [],
      openThreadWork: null,
      undeliveredEventThreadIds: [],
      hostId: fixture.host.id,
      openedSession: replacementSession,
      previousSession: fixture.session,
    });

    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        id: stored.id,
        daemonSessionId: fixture.session.id,
        status: "disconnected",
      }),
    ]);

    const replacementSocket = createFakeDaemonSocket();
    onDaemonSocketOpen(fixture.harness.deps, {
      hostId: fixture.host.id,
      sessionId: replacementSession.id,
      socket: replacementSocket,
    });

    expect(await waitForDaemonMessage(replacementSocket)).toEqual({
      type: "connect-shares.replace",
      generation: 0,
      ports: [],
    });
    const closeMessage = await waitForDaemonMessage(replacementSocket, 1);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "daemon-disconnect",
    });
    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        id: stored.id,
        closeReason: "daemon-disconnect",
        daemonSessionId: null,
        status: "exited",
      }),
    ]);
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "exited",
        session: expect.objectContaining({
          id: stored.id,
          closeReason: "daemon-disconnect",
          status: "exited",
        }),
      }),
    );
  });

  it("marks running terminals disconnected when their daemon socket closes, keeping the owning session", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
    });

    const browserSocket = createFakeBrowserSocket();
    fixture.harness.hub.registerTerminalClient(stored.id, browserSocket);

    handleDaemonSocketClosed(fixture.harness.deps, {
      sessionId: fixture.session.id,
    });

    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        daemonSessionId: fixture.session.id,
        id: stored.id,
        status: "disconnected",
      }),
    ]);
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "session-updated",
        session: expect.objectContaining({
          id: stored.id,
          status: "disconnected",
        }),
      }),
    );
  });

  it("closes terminal sessions when the owning thread is deleted", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
    });

    const browserSocket = createFakeBrowserSocket();
    fixture.harness.hub.registerTerminalClient(stored.id, browserSocket);

    const response = await jsonReq(
      fixture,
      `/api/v1/threads/${fixture.thread.id}`,
      "DELETE",
      { childThreadsConfirmed: false },
    );

    expect(response.status).toBe(200);
    const closeMessage = await waitForDaemonMessage(fixture.socket);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "thread-deleted",
    });
    const storageDeleteRequest = await waitForDaemonMessage(fixture.socket, 1);
    expect(storageDeleteRequest).toMatchObject({
      type: "host-rpc.request",
      command: {
        type: "thread.storage.delete",
        threadId: fixture.thread.id,
      },
    });

    if (storageDeleteRequest.type !== "host-rpc.request") {
      throw new Error("Expected thread storage deletion request");
    }

    recordHostRpcResponse(fixture, {
      type: "host-rpc.response",
      requestId: storageDeleteRequest.requestId,
      commandType: "thread.storage.delete",
      ok: true,
      result: { providerCheckpointId: null },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([]);
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "exited",
        session: expect.objectContaining({
          id: stored.id,
          closeReason: "thread-deleted",
          status: "exited",
        }),
      }),
    );
  });

  it("closes terminal sessions once the archived thread's undo grace expires", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
    });

    const browserSocket = createFakeBrowserSocket();
    fixture.harness.hub.registerTerminalClient(stored.id, browserSocket);

    const response = await jsonReq(
      fixture,
      `/api/v1/threads/${fixture.thread.id}/archive-all`,
      "POST",
    );

    expect(response.status).toBe(200);
    expect(
      getTerminalSession(fixture.harness.db, {
        kind: "terminal",
        terminalId: stored.id,
      }),
    ).toMatchObject({ closeReason: null, status: "running" });

    expireArchiveUndoGrace(fixture.harness.deps, fixture.thread.id);
    await runThreadLifecycleSweep(fixture.harness.deps);

    const closeMessage = await waitForDaemonMessage(fixture.socket);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "thread-archived",
    });
    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        id: stored.id,
        closeReason: "thread-archived",
        daemonSessionId: null,
        status: "exited",
      }),
    ]);
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "exited",
        session: expect.objectContaining({
          id: stored.id,
          closeReason: "thread-archived",
          status: "exited",
        }),
      }),
    );
  });

  it("serializes concurrent restarts and keeps the old terminal until replacement opens", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 100,
      initialCwd: "/tmp/terminal-workspace",
      rows: 30,
    });

    const restartRequest = () =>
      jsonReq(fixture, `/api/v1/terminals/${stored.id}/restart`, "POST", {});

    const firstResponsePromise = restartRequest();
    const secondResponsePromise = restartRequest();
    const openMessage = await waitForDaemonMessage(fixture.socket);

    if (openMessage.type !== "terminal.open") {
      throw new Error(`Expected terminal.open, received ${openMessage.type}`);
    }

    expect(
      getTerminalSession(fixture.harness.db, {
        kind: "terminal",
        terminalId: stored.id,
      }),
    ).toMatchObject({ status: "running" });
    acknowledgeTerminalOpen(fixture, openMessage);

    const closeMessage = await waitForDaemonMessage(fixture.socket, 1);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "user",
    });
    sendDaemonMsg(fixture, {
      type: "terminal.exited",
      terminalId: stored.id,
      exitCode: 0,
      closeReason: "user",
    });

    const [firstResponse, secondResponse] = await Promise.all([
      firstResponsePromise,
      secondResponsePromise,
    ]);

    expect(firstResponse.status).toBe(201);
    expect(secondResponse.status).toBe(201);

    const firstReplacement = terminalSessionSchema.parse(
      await readJson(firstResponse),
    );

    const secondReplacement = terminalSessionSchema.parse(
      await readJson(secondResponse),
    );

    expect(firstReplacement.id).toBe(openMessage.terminalId);
    expect(secondReplacement.id).toBe(openMessage.terminalId);
    expect(
      readDaemonOperationMessages(fixture.socket).filter(
        (message) => message.type === "terminal.open",
      ),
    ).toHaveLength(1);
  });

  it("preserves the old terminal when restart cannot open a replacement", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 100,
      initialCwd: "/tmp/terminal-workspace",
      rows: 30,
    });

    const responsePromise = jsonReq(
      fixture,
      `/api/v1/terminals/${stored.id}/restart`,
      "POST",
      {},
    );

    const openMessage = await waitForDaemonMessage(fixture.socket);

    if (openMessage.type !== "terminal.open") {
      throw new Error(`Expected terminal.open, received ${openMessage.type}`);
    }

    sendDaemonMsg(fixture, {
      type: "terminal.error",
      requestId: openMessage.requestId,
      terminalId: openMessage.terminalId,
      code: "terminal_open_failed",
      message: "spawn failed",
    });

    const response = await responsePromise;
    expect(response.status).toBe(502);
    expect(
      getTerminalSession(fixture.harness.db, {
        kind: "terminal",
        terminalId: stored.id,
      }),
    ).toMatchObject({ status: "running" });
    expect(
      readDaemonOperationMessages(fixture.socket).filter(
        (message) => message.type === "terminal.close",
      ),
    ).toEqual([]);
  });

  it("closes a clean terminal through the public route when if-clean mode is requested", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
    });

    const responsePromise = jsonReq(
      fixture,
      `/api/v1/terminals/${stored.id}/close`,
      "POST",
      { mode: "if-clean", reason: "user" },
    );

    const closeMessage = await waitForDaemonMessage(fixture.socket);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "user",
    });
    sendDaemonMsg(fixture, {
      type: "terminal.exited",
      terminalId: stored.id,
      exitCode: 0,
      closeReason: "user",
    });

    const response = await responsePromise;
    expect(response.status).toBe(200);
    expect(terminalSessionSchema.parse(await readJson(response))).toMatchObject(
      {
        id: stored.id,
        closeReason: "user",
        status: "exited",
      },
    );
  });

  it("completes a terminal close when its daemon acknowledgement times out", async () => {
    const fixture = await newFixture({ terminalCloseTimeoutMs: 50 });

    const stored = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      title: "zsh",
    });

    const responsePromise = jsonReq(
      fixture,
      `/api/v1/terminals/${stored.id}/close`,
      "POST",
      { mode: "force", reason: "user" },
    );

    await expect(waitForDaemonMessage(fixture.socket)).resolves.toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "user",
    });
    const response = await responsePromise;

    expect(response.status).toBe(200);
    expect(terminalSessionSchema.parse(await readJson(response))).toMatchObject(
      {
        id: stored.id,
        closeReason: "user",
        exitCode: null,
        status: "exited",
      },
    );
    expect(
      getTerminalSessionForThread(fixture.harness.db, {
        terminalId: stored.id,
        threadId: fixture.thread.id,
      }),
    ).toMatchObject({
      closeReason: "user",
      daemonSessionId: null,
      exitCode: null,
      status: "exited",
    });
  });

  it("keeps an undeliverable terminal close available for reconnect cleanup", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      title: "zsh",
    });

    fixture.harness.hub.unregisterDaemon(fixture.session.id);

    const response = await jsonReq(
      fixture,
      `/api/v1/terminals/${stored.id}/close`,
      "POST",
      { mode: "force", reason: "user" },
    );

    expect(response.status).toBe(502);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "host_disconnected",
    });
    expect(
      getTerminalSessionForThread(fixture.harness.db, {
        terminalId: stored.id,
        threadId: fixture.thread.id,
      }),
    ).toMatchObject({
      closeReason: null,
      daemonSessionId: fixture.session.id,
      status: "disconnected",
    });

    const { replacementSocket } = connectReplacementDaemon(
      fixture,
      "instance-restarted",
    );

    expect(await waitForDaemonMessage(replacementSocket)).toEqual({
      type: "connect-shares.replace",
      generation: 0,
      ports: [],
    });
    await expect(
      waitForDaemonMessage(replacementSocket, 1),
    ).resolves.toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "daemon-disconnect",
    });
    expect(
      getTerminalSessionForThread(fixture.harness.db, {
        terminalId: stored.id,
        threadId: fixture.thread.id,
      }),
    ).toMatchObject({
      closeReason: "daemon-disconnect",
      daemonSessionId: null,
      status: "exited",
    });
  });

  it("does not close a dirty terminal unless force mode is requested", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
    });

    markTerminalSessionUserInput(fixture.harness.db, {
      terminalId: stored.id,
      threadId: fixture.thread.id,
      now: 10,
    });

    const response = await jsonReq(
      fixture,
      `/api/v1/terminals/${stored.id}/close`,
      "POST",
      { mode: "if-clean", reason: "user" },
    );

    expect(response.status).toBe(200);
    expect(terminalSessionSchema.parse(await readJson(response))).toMatchObject(
      {
        id: stored.id,
        lastUserInputAt: 10,
        status: "running",
      },
    );
    expect(readDaemonOperationMessages(fixture.socket)).toEqual([]);

    const forceResponsePromise = jsonReq(
      fixture,
      `/api/v1/terminals/${stored.id}/close`,
      "POST",
      { mode: "force", reason: "user" },
    );

    const closeMessage = await waitForDaemonMessage(fixture.socket);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "user",
    });
    sendDaemonMsg(fixture, {
      type: "terminal.exited",
      terminalId: stored.id,
      exitCode: 0,
      closeReason: "user",
    });

    const forceResponse = await forceResponsePromise;
    expect(forceResponse.status).toBe(200);
    expect(
      terminalSessionSchema.parse(await readJson(forceResponse)),
    ).toMatchObject({
      id: stored.id,
      closeReason: "user",
      lastUserInputAt: 10,
      status: "exited",
    });
  });

  it("restores resize ownership when a newer browser attach fails", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
    });

    const firstSocket = createFakeBrowserSocket();
    const secondSocket = createFakeBrowserSocket();

    fixture.harness.deps.terminalSessions.attachBrowserTerminal({
      outputAcks: false,
      terminalId: stored.id,
      socket: firstSocket,
      sinceSeq: 0,
    });
    const firstAttach = await waitForDaemonMessage(fixture.socket, 0);

    if (firstAttach.type !== "terminal.attach") {
      throw new Error(`Expected terminal.attach, received ${firstAttach.type}`);
    }

    sendDaemonMsg(fixture, {
      type: "terminal.replay",
      requestId: firstAttach.requestId,
      terminalId: stored.id,
      chunks: [],
      replayStartSeq: 0,
      nextSeq: 0,
    });

    fixture.harness.deps.terminalSessions.attachBrowserTerminal({
      outputAcks: false,
      terminalId: stored.id,
      socket: secondSocket,
      sinceSeq: 0,
    });
    const secondAttach = await waitForDaemonMessage(fixture.socket, 1);

    if (secondAttach.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${secondAttach.type}`,
      );
    }

    sendDaemonMsg(fixture, {
      type: "terminal.error",
      requestId: secondAttach.requestId,
      terminalId: stored.id,
      code: "terminal_attach_failed",
      message: "attach failed",
    });

    sendBrowserMsg(fixture, stored.id, firstSocket, {
      type: "resize",
      cols: 120,
      rows: 40,
    });

    expect(await waitForDaemonMessage(fixture.socket, 2)).toMatchObject({
      type: "terminal.resize",
      terminalId: stored.id,
      cols: 120,
      rows: 40,
    });
  });

  it("paces the daemon by the output an acknowledging browser has parsed", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
    });

    const browserSocket = createFakeBrowserSocket();

    const sendOutput = (seq: number) =>
      sendDaemonMsg(fixture, {
        type: "terminal.output",
        terminalId: stored.id,
        chunk: {
          seq,
          dataBase64: Buffer.from(`line ${seq}\n`, "utf8").toString("base64"),
        },
      });

    fixture.harness.deps.terminalSessions.attachBrowserTerminal({
      outputAcks: true,
      terminalId: stored.id,
      socket: browserSocket,
      sinceSeq: 0,
    });
    const attachMessage = await waitForDaemonMessage(fixture.socket);

    if (attachMessage.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${attachMessage.type}`,
      );
    }

    sendDaemonMsg(fixture, {
      type: "terminal.replay",
      requestId: attachMessage.requestId,
      terminalId: stored.id,
      chunks: [],
      replayStartSeq: 0,
      nextSeq: 0,
    });

    sendOutput(0);
    sendOutput(1);
    sendOutput(2);
    sendBrowserMsg(fixture, stored.id, browserSocket, {
      type: "ack",
      nextSeq: 3,
    });
    fixture.harness.deps.terminalSessions.detachBrowserTerminal({
      terminalId: stored.id,
      socket: browserSocket,
    });

    expect(readDaemonOperationMessages(fixture.socket, true)).toEqual([
      { type: "terminal.stream", terminalId: stored.id, enabled: true },
      attachMessage,
      { type: "terminal.ack", terminalId: stored.id, nextSeq: 3 },
      { type: "terminal.stream", terminalId: stored.id, enabled: false },
    ]);
  });

  it("streams terminal traffic between browser sockets and the owning daemon", async () => {
    const fixture = await newFixture();

    const stored = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
    });

    const browserSocket = createFakeBrowserSocket();

    fixture.harness.deps.terminalSessions.attachBrowserTerminal({
      outputAcks: false,
      terminalId: stored.id,
      socket: browserSocket,
      sinceSeq: 0,
    });
    const attachMessage = await waitForDaemonMessage(fixture.socket);

    if (attachMessage.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${attachMessage.type}`,
      );
    }

    expect(attachMessage).toMatchObject({
      terminalId: stored.id,
      sinceSeq: 0,
      tailBytes: 512 * 1024,
    });

    const replayChunk = {
      seq: 0,
      dataBase64: Buffer.from("hello\n", "utf8").toString("base64"),
    };

    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.output",
        terminalId: stored.id,
        chunk: replayChunk,
      },
    });
    expect(readBrowserMessages(browserSocket)).toEqual([]);

    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.replay",
        requestId: attachMessage.requestId,
        terminalId: stored.id,
        chunks: [replayChunk],
        replayStartSeq: 0,
        nextSeq: 1,
      },
    });
    expect(readBrowserMessages(browserSocket)).toEqual([
      expect.objectContaining({
        type: "attached",
        replayStartSeq: 0,
        nextSeq: 1,
        session: expect.objectContaining({ id: stored.id }),
      }),
      { type: "output", chunk: replayChunk },
    ]);

    const liveChunk = {
      seq: 1,
      dataBase64: Buffer.from("world\n", "utf8").toString("base64"),
    };

    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.output",
        terminalId: stored.id,
        chunk: liveChunk,
      },
    });
    expect(readBrowserMessages(browserSocket)).toContainEqual({
      type: "output",
      chunk: liveChunk,
    });

    sendBrowserMsg(fixture, stored.id, browserSocket, {
      type: "input",
      dataBase64: Buffer.from("pwd\n", "utf8").toString("base64"),
    });
    const inputMessage = await waitForDaemonMessage(fixture.socket, 1);
    expect(inputMessage).toMatchObject({
      type: "terminal.input",
      terminalId: stored.id,
      dataBase64: Buffer.from("pwd\n", "utf8").toString("base64"),
    });
    expect(
      getTerminalSessionForThread(fixture.harness.db, {
        terminalId: stored.id,
        threadId: fixture.thread.id,
      })?.lastUserInputAt,
    ).toBeTypeOf("number");
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "session-updated",
        session: expect.objectContaining({
          id: stored.id,
          lastUserInputAt: expect.any(Number),
        }),
      }),
    );

    sendBrowserMsg(fixture, stored.id, browserSocket, {
      type: "resize",
      cols: 120,
      rows: 40,
    });
    const resizeMessage = await waitForDaemonMessage(fixture.socket, 2);
    expect(resizeMessage).toMatchObject({
      type: "terminal.resize",
      terminalId: stored.id,
      cols: 120,
      rows: 40,
    });
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "session-updated",
        session: expect.objectContaining({
          id: stored.id,
          cols: 120,
          rows: 40,
        }),
      }),
    );

    const closeResponsePromise = jsonReq(
      fixture,
      `/api/v1/terminals/${stored.id}/close`,
      "POST",
      { mode: "force", reason: "user" },
    );

    const closeMessage = await waitForDaemonMessage(fixture.socket, 3);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "user",
    });

    const finalChunk = {
      seq: 2,
      dataBase64: Buffer.from("final output\n", "utf8").toString("base64"),
    };

    sendDaemonMsg(fixture, {
      type: "terminal.output",
      terminalId: stored.id,
      chunk: finalChunk,
    });
    sendDaemonMsg(fixture, {
      type: "terminal.exited",
      terminalId: stored.id,
      exitCode: 0,
      closeReason: "user",
    });
    expect((await closeResponsePromise).status).toBe(200);
    const closingMessages = readBrowserMessages(browserSocket).slice(-2);
    expect(closingMessages).toEqual([
      { type: "output", chunk: finalChunk },
      expect.objectContaining({
        type: "exited",
        session: expect.objectContaining({
          id: stored.id,
          closeReason: "user",
          status: "exited",
        }),
      }),
    ]);

    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.output",
        terminalId: stored.id,
        chunk: {
          seq: 3,
          dataBase64: Buffer.from("stale", "utf8").toString("base64"),
        },
      },
    });
    expect(readBrowserMessages(browserSocket).slice(-2)).toEqual(
      closingMessages,
    );
  });

  it("asks the terminal's computer what runs in its foreground", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const running = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });

    const pending = fixture.harness.app.request(
      `/api/v1/terminals/${running.id}/foreground`,
    );

    const request = await waitForDaemonMessage(fixture.socket);

    if (request.type !== "host-rpc.request") {
      throw new Error("Expected a terminal foreground request");
    }

    expect(request.command).toEqual({
      type: "terminal.foreground",
      terminalId: running.id,
    });
    recordHostRpcResponse(fixture, {
      type: "host-rpc.response",
      requestId: request.requestId,
      commandType: "terminal.foreground",
      ok: true,
      result: { state: "busy", command: "npm run dev" },
    });
    const response = await pending;

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      state: "busy",
      command: "npm run dev",
    });
  });

  it("reports an exited terminal as idle without asking its computer", async () => {
    const fixture = await newFixture();

    const exited = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "exited",
    });

    const response = await fixture.harness.app.request(
      `/api/v1/terminals/${exited.id}/foreground`,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: "idle" });
    expect(readDaemonOperationMessages(fixture.socket)).toEqual([]);
  });

  it("reports a failed foreground check from a host that predates it", async () => {
    const fixture = await newFixture();

    const running = seedStoredTerminal(fixture, {
      cols: 80,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
    });

    const pending = fixture.harness.app.request(
      `/api/v1/terminals/${running.id}/foreground`,
    );

    const request = await waitForDaemonMessage(fixture.socket);

    if (request.type !== "host-rpc.request") {
      throw new Error("Expected a terminal foreground request");
    }

    recordHostRpcResponse(fixture, {
      type: "host-rpc.response",
      requestId: request.requestId,
      commandType: "terminal.foreground",
      ok: false,
      errorCode: "invalid_command",
      errorMessage: "Invalid host RPC command",
    });

    expect((await pending).status).toBe(502);
  });
});
