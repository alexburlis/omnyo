import { eq } from "drizzle-orm";
import { createTerminalSession, hosts } from "@omnyo/db";
import { INBOX_CALLER_THREAD_HEADER } from "@omnyo/domain";
import type { HostDaemonOnlineRpcRequestMessage } from "@omnyo/host-daemon-contract";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { describe, expect, it } from "vitest";
import { registerPreview } from "../../src/services/previews/managed-previews.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { readJson } from "../helpers/json.js";
import { seedPrimaryHost, seedThreadFixture } from "../helpers/seed.js";
import {
  createTestDaemonHostKey,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const READ_RESULT = {
  path: "/notes/secret.txt",
  content: "ok",
  contentEncoding: "utf8",
  mimeType: "text/plain",
  modifiedAtMs: 1234,
  sha256: "b".repeat(64),
  sizeBytes: 2,
} as const;

const DIRECTORY_RESULT = {
  directory: "/notes",
  parent: "/",
  entries: [],
} as const;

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

  // Make Host B the primary server machine so omitting hostId resolves to Host B.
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
    handle: ({ command }: HostDaemonOnlineRpcRequestMessage) => {
      bucket.push(command);

      if (command.type === "host.read_file") {
        return { ok: true as const, result: READ_RESULT };
      }

      if (command.type === "host.browse_directory") {
        return { ok: true as const, result: DIRECTORY_RESULT };
      }

      return { ok: true as const, result: { ok: true } };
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
        // Same-host read succeeds.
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
          // Omitting hostId defaults to primary Host B and must also be blocked.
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
            `/api/v1/threads/${hostB.thread.id}/files/notes/secret.txt`,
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
          [`/api/v1/environments/${hostB.environment.id}/diff`, { headers }],
          jsonPost(
            `/api/v1/previews/${previewB.id}/restart`,
            { requestId: "req_1" },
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

      // Enrolled worker can read its own host.
      const ownRead = await harness.rawApp.request(
        ...jsonPost(
          "/api/v1/files/read",
          { hostId: hostA.host.id, path: "/notes/secret.txt" },
          workerHeaders,
        ),
      );

      expect(ownRead.status).toBe(200);

      // Enrolled worker cannot read Host B (explicitly or by omitting hostId).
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

      // A paired mobile/desktop client (connectMachineId not in hosts table) can access any host.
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

      // Once a worker host is destroyed, its stale connectMachineId fails closed on all hosts.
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

      // Same-host read succeeds for a local-owner thread caller.
      const sameHost = await harness.app.request(
        ...jsonPost(
          "/api/v1/files/read",
          { hostId: hostA.host.id, path: "/notes/secret.txt" },
          threadOnAHeaders,
        ),
      );

      expect(sameHost.status).toBe(200);

      // Cross-host read is denied for a local-owner thread caller by default.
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

      // Local owner without a caller thread header (desktop UI / interactive CLI) can read both.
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

        // Host A is explicitly opted in and can read Host B.
        const optedIn = await harness.rawApp.request(
          ...jsonPost(
            "/api/v1/files/read",
            { hostId: hostB.host.id, path: "/notes/secret.txt" },
            { authorization: `Bearer ${hostKeyA}` },
          ),
        );

        expect(optedIn.status).toBe(200);

        // Host B is NOT opted in and remains blocked from reading Host A.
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
