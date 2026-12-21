import { eq } from "drizzle-orm";
import { createTerminalSession, hosts } from "@omnyo/db";
import {
  INBOX_CALLER_AUTOMATION_HEADER,
  INBOX_CALLER_THREAD_HEADER,
} from "@omnyo/domain";
import type {
  HostDaemonDaemonWsMessage,
  HostDaemonOnlineRpcRequestMessage,
  HostDaemonOnlineRpcResult,
} from "@omnyo/host-daemon-contract";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { describe, expect, it } from "vitest";
import { registerPreview } from "../../src/services/previews/managed-previews.js";
import {
  registerHostRpcResponder,
  type HostRpcHandlerResult,
} from "../helpers/host-rpc.js";
import { readJson } from "../helpers/json.js";
import {
  seedPrimaryHost,
  seedThread,
  seedThreadFixture,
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

function setupCommandGrant(harness: TestAppHarness) {
  const source = seedThreadFixture(harness, { session: { id: "host_source" } });
  const target = seedThreadFixture(harness, { session: { id: "host_target" } });
  const socket = createFakeDaemonSocket();
  harness.hub.registerDaemon(target.session.id, target.host.id, socket);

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

  const command = {
    cols: 100,
    rows: 30,
    start: { mode: "command", command: "id" },
    target: { kind: "host_path", hostId: target.host.id, cwd: "/home/worker" },
  };

  return { source, target, socket, grant, headers, siblingHeaders, command };
}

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
