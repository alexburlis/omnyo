import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  createEnvironment,
  createProject,
  createTerminalSession,
  createThread,
  hosts,
  LOCAL_OWNER_USER_ID,
} from "@omnyo/db";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { audienceForUser, OWNER_AUDIENCE } from "../src/ws/audience.js";
import { seedHost, seedPrimaryHost, seedSession } from "./helpers/seed.js";
import { startTestServer, withTestHarness } from "./helpers/test-app.js";

function memberHeaders(proof: string, userId: string): Record<string, string> {
  return {
    "x-omnyo-gate-auth": "session",
    "x-omnyo-gate-user-id": userId,
    "x-omnyo-gate-user-role": "member",
    [TUNNEL_PROOF_HEADER]: proof,
  };
}

function ownerHeaders(proof: string): Record<string, string> {
  return {
    "x-omnyo-gate-auth": "session",
    "x-omnyo-gate-user-id": "usr_relay_owner",
    "x-omnyo-gate-user-role": "owner",
    [TUNNEL_PROOF_HEADER]: proof,
  };
}

async function seedTestPlugin(args: {
  dataDir: string;
  id: string;
  multiUser: boolean;
}) {
  const rootDir = join(args.dataDir, "test-plugins", args.id);
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: args.id,
      version: "0.0.1",
      type: "module",
      omnyo: {
        name: args.id,
        description: "Isolation test plugin",
        branding: { icon: "Zap" },
        multiUser: args.multiUser,
        server: "./server.mjs",
        app: "./app.mjs",
      },
    }),
  );
  await writeFile(
    join(rootDir, "server.mjs"),
    `const schema = { "~standard": { version: 1, vendor: "test", validate(value) { return { value }; } } };
export default function plugin(api) {
  api.rpc.register(
    { ping: { input: schema, output: schema } },
    { ping: () => ({ ok: true }) },
  );
}`,
  );
  await writeFile(
    join(rootDir, "app.mjs"),
    `export default function plugin() {}`,
  );

  return rootDir;
}

async function openWs(
  url: string,
  headers?: Record<string, string>,
): Promise<WebSocket> {
  const ws = new WebSocket(url, headers ? { headers } : undefined);

  await new Promise<void>((resolvePromise, rejectPromise) => {
    if (new URL(url).pathname === "/ws") {
      ws.once("message", (raw) => {
        try {
          expect(JSON.parse(String(raw))).toMatchObject({
            type: "pong",
            realtimeSeq: expect.any(Number),
          });
          resolvePromise();
        } catch (error) {
          rejectPromise(error);
        }
      });
    } else {
      ws.once("open", () => resolvePromise());
    }

    ws.once("error", rejectPromise);
  });

  return ws;
}

describe("multi-user server workspace isolation (Milestone B)", () => {
  it("enforces host enrollment ownership, coordinator exclusion, and cloud provider gates", async () => {
    await withTestHarness(async (harness) => {
      const coordinator = seedHost(harness.deps, {
        id: "hst_coord",
        name: "Coordinator",
      });

      seedPrimaryHost(harness.deps, coordinator.id);
      seedSession(harness.deps, coordinator.id);

      const aliceHeaders = memberHeaders(harness.tunnelProofToken, "usr_alice");
      const bobHeaders = memberHeaders(harness.tunnelProofToken, "usr_bob");

      const bobCreateNoHost = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: { ...bobHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          projectId: PERSONAL_PROJECT_ID,
          origin: "app",
          environment: { type: "project-default" },
          input: [{ type: "text", text: "Hello", mentions: [] }],
        }),
      });

      expect(bobCreateNoHost.status).toBe(409);
      await expect(bobCreateNoHost.json()).resolves.toMatchObject({
        code: "no_eligible_host",
      });

      const contractRes = await harness.app.request(
        "/api/v1/submissions/contract",
        { headers: bobHeaders },
      );

      expect(contractRes.status).toBe(200);

      const contract = (await contractRes.json()) as {
        version: number;
        storeId: string;
      };

      const bobSubmitNoHost = await harness.app.request("/api/v1/submissions", {
        method: "POST",
        headers: { ...bobHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          version: contract.version,
          storeId: contract.storeId,
          submissionId: "sub_00000000000000000000000000000001",
          attachments: [],
          action: {
            kind: "new-thread",
            thread: {
              projectId: PERSONAL_PROJECT_ID,
              origin: "app",
              environment: { type: "project-default" },
              input: [{ type: "text", text: "Hello", mentions: [] }],
            },
          },
        }),
      });

      expect(bobSubmitNoHost.status).toBe(409);
      await expect(bobSubmitNoHost.json()).resolves.toMatchObject({
        code: "no_eligible_host",
      });

      const aliceCloudCreate = await harness.app.request("/api/v1/hosts", {
        method: "POST",
        headers: { ...aliceHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          machineProviderId: "aws-ec2",
          inputs: {},
        }),
      });

      expect(aliceCloudCreate.status).toBe(403);
      await expect(aliceCloudCreate.json()).resolves.toMatchObject({
        code: "owner_required",
      });

      const aliceManualCreate = await harness.app.request("/api/v1/hosts", {
        method: "POST",
        headers: { ...aliceHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          machineProviderId: "manual",
          key: "shared-launch-key-1",
          inputs: null,
        }),
      });

      expect(aliceManualCreate.status).toBe(201);

      const createdHost = (await aliceManualCreate.json()) as {
        id: string;
        ownerUserId?: unknown;
      };

      expect(createdHost.ownerUserId).toBeUndefined();

      const storedHost = harness.db
        .select()
        .from(hosts)
        .where(eq(hosts.id, createdHost.id))
        .get();

      expect(storedHost?.ownerUserId).toBe("usr_alice");

      const bobCollision = await harness.app.request("/api/v1/hosts", {
        method: "POST",
        headers: { ...bobHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          machineProviderId: "manual",
          key: "shared-launch-key-1",
          inputs: null,
        }),
      });

      expect(bobCollision.status).toBe(409);
      await expect(bobCollision.json()).resolves.toMatchObject({
        code: "machine_launch_key_conflict",
      });

      const aliceJoinCode = await harness.app.request(
        "/api/v1/hosts/join-codes",
        {
          method: "POST",
          headers: { ...aliceHeaders, "content-type": "application/json" },
          body: JSON.stringify({}),
        },
      );

      expect(aliceJoinCode.status).toBe(201);

      const joinCodeBody = (await aliceJoinCode.json()) as {
        joinCode: string;
        hostId: string;
        expiresAt: number;
      };

      const aliceEnrollOwnJoinCode = await harness.app.request(
        "/internal/hosts/enroll",
        {
          method: "POST",
          headers: {
            ...aliceHeaders,
            "x-omnyo-gate-auth": "machine",
            "x-omnyo-gate-machine-id": "mach_alice_desktop",
            authorization: `Bearer ${joinCodeBody.joinCode}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            hostId: joinCodeBody.hostId,
            hostName: "Alice Desktop",
          }),
        },
      );

      expect(aliceEnrollOwnJoinCode.status).toBe(201);

      const joinHostRow = harness.db
        .select()
        .from(hosts)
        .where(eq(hosts.id, joinCodeBody.hostId))
        .get();

      expect(joinHostRow?.ownerUserId).toBe("usr_alice");

      const aliceIssued = await harness.deps.machineAuth.issueHostEnrollKey({
        hostId: createdHost.id,
        ownerUserId: "usr_alice",
        enrollSource: "loopback",
      });

      const bobEnrollAliceKey = await harness.app.request(
        "/internal/hosts/enroll",
        {
          method: "POST",
          headers: {
            ...bobHeaders,
            "x-omnyo-gate-auth": "machine",
            "x-omnyo-gate-machine-id": "mach_bob",
            authorization: `Bearer ${aliceIssued.key}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            hostId: createdHost.id,
            hostName: "Bob Takeover",
          }),
        },
      );

      expect(bobEnrollAliceKey.status).toBe(403);
      await expect(bobEnrollAliceKey.json()).resolves.toMatchObject({
        code: "host_ownership_mismatch",
      });

      const aliceTargetCoordinator = await harness.app.request(
        "/api/v1/threads",
        {
          method: "POST",
          headers: { ...aliceHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            projectId: PERSONAL_PROJECT_ID,
            origin: "app",
            environment: {
              type: "host",
              hostId: coordinator.id,
              workspace: { type: "personal" },
            },
            input: [{ type: "text", text: "Run on coordinator", mentions: [] }],
          }),
        },
      );

      expect([403, 404]).toContain(aliceTargetCoordinator.status);

      const ownerTargetAliceHost = await harness.app.request(
        "/api/v1/threads",
        {
          method: "POST",
          headers: {
            ...ownerHeaders(harness.tunnelProofToken),
            "content-type": "application/json",
          },
          body: JSON.stringify({
            projectId: PERSONAL_PROJECT_ID,
            origin: "app",
            environment: {
              type: "host",
              hostId: createdHost.id,
              workspace: { type: "personal" },
            },
            input: [{ type: "text", text: "Run on Alice", mentions: [] }],
          }),
        },
      );

      expect([403, 404]).toContain(ownerTargetAliceHost.status);
    });
  });

  it("isolates hosts, projects, threads, personal project, sections, search, inbox, files, previews, terminals, and WS per user", async () => {
    const server = await startTestServer();
    const sockets: WebSocket[] = [];

    try {
      const ownerPluginDir = await seedTestPlugin({
        dataDir: server.config.dataDir,
        id: "owner-only-isolation",
        multiUser: false,
      });

      await server.pluginService.install(ownerPluginDir, { kind: "root" });

      const coordinator = seedHost(server.deps, {
        id: "hst_coord",
        name: "Coordinator",
      });

      seedPrimaryHost(server.deps, coordinator.id);
      seedSession(server.deps, coordinator.id);
      server.db
        .update(hosts)
        .set({ availability: "away", executionEnabled: 0 })
        .where(eq(hosts.id, coordinator.id))
        .run();

      const aliceHost = seedHost(server.deps, {
        id: "hst_alice",
        name: "Alice Mac",
      });

      server.db
        .update(hosts)
        .set({ ownerUserId: "usr_alice" })
        .where(eq(hosts.id, aliceHost.id))
        .run();
      seedSession(server.deps, aliceHost.id);

      const bobHost = seedHost(server.deps, {
        id: "hst_bob",
        name: "Bob Mac",
      });

      server.db
        .update(hosts)
        .set({ ownerUserId: "usr_bob" })
        .where(eq(hosts.id, bobHost.id))
        .run();
      const bobSession = seedSession(server.deps, bobHost.id);

      const aliceProjCreated = createProject(server.deps.db, server.hub, {
        name: "Alice Repo",
        ownerUserId: "usr_alice",
        source: {
          type: "local_path",
          hostId: aliceHost.id,
          path: "/tmp/alice-repo",
        },
      });

      const bobProjCreated = createProject(server.deps.db, server.hub, {
        name: "Bob Repo",
        ownerUserId: "usr_bob",
        source: {
          type: "local_path",
          hostId: bobHost.id,
          path: "/tmp/bob-repo",
        },
      });

      const aliceEnv = createEnvironment(server.deps.db, server.hub, {
        projectId: aliceProjCreated.project.id,
        hostId: aliceHost.id,
        path: "/tmp/alice-repo",
        status: "ready",
        isGitRepo: true,
        providerOwnsPath: false,
      });

      const bobEnv = createEnvironment(server.deps.db, server.hub, {
        projectId: bobProjCreated.project.id,
        hostId: bobHost.id,
        path: "/tmp/bob-repo",
        status: "ready",
        isGitRepo: true,
        providerOwnsPath: false,
      });

      const ownerPersonalThread = createThread(server.deps.db, server.hub, {
        projectId: PERSONAL_PROJECT_ID,
        ownerUserId: LOCAL_OWNER_USER_ID,
        title: "Owner Personal Secret",
        titleFallback: "Owner Personal Secret",
        providerId: "codex",
        status: "idle",
        visibility: "visible",
      });

      const alicePersonalThread = createThread(server.deps.db, server.hub, {
        projectId: PERSONAL_PROJECT_ID,
        ownerUserId: "usr_alice",
        environmentId: aliceEnv.id,
        title: "Alice Personal Secret",
        titleFallback: "Alice Personal Secret",
        providerId: "codex",
        status: "idle",
        visibility: "visible",
      });

      const bobProjectThread = createThread(server.deps.db, server.hub, {
        projectId: bobProjCreated.project.id,
        ownerUserId: "usr_bob",
        environmentId: bobEnv.id,
        title: "Bob Secret Project Thread",
        titleFallback: "Bob Secret Project Thread",
        providerId: "codex",
        status: "idle",
        visibility: "visible",
      });

      const aliceHeaders = memberHeaders(server.tunnelProofToken, "usr_alice");
      const bobHeaders = memberHeaders(server.tunnelProofToken, "usr_bob");

      const aliceHosts = (await (
        await server.app.request("/api/v1/hosts", { headers: aliceHeaders })
      ).json()) as { id: string; ownerUserId?: unknown }[];

      expect(aliceHosts.map((h) => h.id)).toEqual([aliceHost.id]);
      expect(aliceHosts[0]?.ownerUserId).toBeUndefined();

      const aliceProjects = (await (
        await server.app.request("/api/v1/projects", { headers: aliceHeaders })
      ).json()) as { id: string; ownerUserId?: unknown }[];

      expect(aliceProjects.map((p) => p.id)).not.toContain(
        bobProjCreated.project.id,
      );
      expect(aliceProjects.map((p) => p.id)).toContain(
        aliceProjCreated.project.id,
      );
      expect(aliceProjects.every((p) => p.ownerUserId === undefined)).toBe(
        true,
      );

      const aliceEnvs = (await (
        await server.app.request("/api/v1/environments", {
          headers: aliceHeaders,
        })
      ).json()) as { id: string }[];

      expect(aliceEnvs.map((e) => e.id)).toEqual([aliceEnv.id]);

      const aliceThreads = (await (
        await server.app.request("/api/v1/threads", { headers: aliceHeaders })
      ).json()) as { id: string; ownerUserId?: unknown }[];

      expect(aliceThreads.map((t) => t.id)).toEqual([alicePersonalThread.id]);
      expect(aliceThreads[0]?.ownerUserId).toBeUndefined();

      const ownerPersonalThreads = (await (
        await server.app.request(
          `/api/v1/threads?projectId=${encodeURIComponent(PERSONAL_PROJECT_ID)}`,
        )
      ).json()) as { id: string }[];

      expect(ownerPersonalThreads.map((t) => t.id)).toEqual([
        ownerPersonalThread.id,
      ]);

      const aliceSearch = (await (
        await server.app.request("/api/v1/threads/search?query=Secret", {
          headers: aliceHeaders,
        })
      ).json()) as {
        active: { results: { thread: { id: string } }[] };
        archived: { results: { thread: { id: string } }[] };
      };

      expect(aliceSearch.active.results.map((r) => r.thread.id)).toEqual([
        alicePersonalThread.id,
      ]);
      expect(aliceSearch.archived.results).toEqual([]);

      const aliceMentions = (await (
        await server.app.request("/api/v1/threads/resolve-mentions", {
          method: "POST",
          headers: { ...aliceHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            threadIds: [alicePersonalThread.id, bobProjectThread.id],
          }),
        })
      ).json()) as { threadId: string }[];

      expect(aliceMentions.map((m) => m.threadId)).toEqual([
        alicePersonalThread.id,
      ]);

      expect(
        (
          await server.app.request(`/api/v1/threads/${bobProjectThread.id}`, {
            headers: aliceHeaders,
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await server.app.request(`/api/v1/threads/${bobProjectThread.id}`, {
            method: "PATCH",
            headers: { ...aliceHeaders, "content-type": "application/json" },
            body: JSON.stringify({ title: "Tampered" }),
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await server.app.request(`/api/v1/threads/${bobProjectThread.id}`, {
            method: "DELETE",
            headers: { ...aliceHeaders, "content-type": "application/json" },
            body: JSON.stringify({ childThreadsConfirmed: false }),
          })
        ).status,
      ).toBe(404);

      const aliceSectionRes = await server.app.request(
        "/api/v1/thread-sections",
        {
          method: "POST",
          headers: { ...aliceHeaders, "content-type": "application/json" },
          body: JSON.stringify({ name: "Sprint" }),
        },
      );

      expect(aliceSectionRes.status).toBe(201);

      const bobSectionRes = await server.app.request(
        "/api/v1/thread-sections",
        {
          method: "POST",
          headers: { ...bobHeaders, "content-type": "application/json" },
          body: JSON.stringify({ name: "Sprint" }),
        },
      );

      expect(bobSectionRes.status).toBe(201);

      const aliceInbox = (await (
        await server.app.request("/api/v1/inbox", { headers: aliceHeaders })
      ).json()) as { inbox: { threadId: string }[] };

      expect(
        aliceInbox.inbox.some((e) => e.threadId === bobProjectThread.id),
      ).toBe(false);

      expect(
        (
          await server.app.request("/api/v1/inbox/act", {
            method: "POST",
            headers: { ...aliceHeaders, "content-type": "application/json" },
            body: JSON.stringify({
              action: "archive",
              threadId: bobProjectThread.id,
              displayedReceiptIds: [],
            }),
          })
        ).status,
      ).toBe(404);

      expect(
        (
          await server.app.request("/api/v1/files/list", {
            method: "POST",
            headers: { ...aliceHeaders, "content-type": "application/json" },
            body: JSON.stringify({ hostId: bobHost.id, path: "/tmp" }),
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await server.app.request("/api/v1/previews", {
            method: "POST",
            headers: { ...aliceHeaders, "content-type": "application/json" },
            body: JSON.stringify({
              threadId: bobProjectThread.id,
              url: "http://127.0.0.1:3000",
              argv: ["node", "server.js"],
            }),
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await server.app.request("/api/v1/terminals", {
            method: "POST",
            headers: { ...aliceHeaders, "content-type": "application/json" },
            body: JSON.stringify({
              cols: 80,
              rows: 24,
              target: { kind: "environment", environmentId: bobEnv.id },
            }),
          })
        ).status,
      ).toBe(404);

      const bobTerminal = createTerminalSession(server.db, {
        cols: 80,
        daemonSessionId: bobSession.id,
        environmentId: bobEnv.id,
        hostId: bobHost.id,
        initialCwd: "/tmp/bob-repo",
        rows: 24,
        status: "running",
        threadId: bobProjectThread.id,
        title: "Bob Shell",
      });

      const aliceTerminalsRes = await server.app.request(
        `/api/v1/terminals?hostId=${aliceHost.id}`,
        { headers: aliceHeaders },
      );

      expect(aliceTerminalsRes.status).toBe(200);
      await expect(aliceTerminalsRes.json()).resolves.toEqual({ sessions: [] });
      expect(
        (
          await server.app.request(`/api/v1/terminals?hostId=${bobHost.id}`, {
            headers: aliceHeaders,
          })
        ).status,
      ).toBe(404);
      await expect(
        openWs(
          `${server.baseUrl.replace(/^http/u, "ws")}/ws/terminals/${bobTerminal.id}`,
          aliceHeaders,
        ),
      ).rejects.toThrow("404");

      const wsBase = server.baseUrl.replace(/^http/u, "ws");
      const aliceWs = await openWs(`${wsBase}/ws`, aliceHeaders);
      const bobWs = await openWs(`${wsBase}/ws`, bobHeaders);
      sockets.push(aliceWs, bobWs);

      const aliceEvents: unknown[] = [];
      const bobEvents: unknown[] = [];
      aliceWs.on("message", (raw) => aliceEvents.push(JSON.parse(String(raw))));
      bobWs.on("message", (raw) => bobEvents.push(JSON.parse(String(raw))));

      aliceWs.send(
        JSON.stringify({
          type: "subscribe",
          target: { kind: "thread-detail", threadId: bobProjectThread.id },
        }),
      );
      aliceWs.send(
        JSON.stringify({
          type: "subscribe",
          target: { kind: "thread-detail", threadId: alicePersonalThread.id },
        }),
      );
      aliceWs.send(
        JSON.stringify({ type: "subscribe", target: { kind: "host-list" } }),
      );
      bobWs.send(
        JSON.stringify({
          type: "subscribe",
          target: { kind: "thread-detail", threadId: bobProjectThread.id },
        }),
      );
      await new Promise((r) => setTimeout(r, 40));

      server.hub.notifyThread(
        bobProjectThread.id,
        ["events-appended"],
        audienceForUser("usr_bob"),
      );
      server.hub.notifyThread(
        alicePersonalThread.id,
        ["events-appended"],
        audienceForUser("usr_alice"),
      );
      server.hub.notifyHost(coordinator.id, ["host-connected"], OWNER_AUDIENCE);
      server.hub.notifyHost(
        aliceHost.id,
        ["host-connected"],
        audienceForUser("usr_alice"),
      );
      await new Promise((r) => setTimeout(r, 60));

      expect(aliceEvents).toEqual([
        {
          type: "changed",
          entity: "thread",
          id: alicePersonalThread.id,
          changes: ["events-appended"],
        },
        {
          type: "changed",
          entity: "host",
          id: aliceHost.id,
          changes: ["host-connected"],
        },
      ]);
      expect(bobEvents).toEqual([
        {
          type: "changed",
          entity: "thread",
          id: bobProjectThread.id,
          changes: ["events-appended"],
        },
      ]);

      for (const [method, path, body] of [
        ["GET", "/api/v1/server/move", undefined],
        ["PUT", "/api/v1/settings/general", {}],
        ["POST", "/api/v1/team/invites", {}],
        ["POST", `/api/v1/hosts/${aliceHost.id}/direct-access`, {}],
        ["POST", "/api/v1/thread-attention/adopt", {}],
        ["GET", "/api/v1/inbox/events/sources", undefined],
        ["POST", "/api/v1/plugins/owner-only-isolation/rpc/ping", {}],
      ] as const) {
        const res = await server.app.request(path, {
          method,
          headers: {
            ...aliceHeaders,
            ...(body !== undefined
              ? { "content-type": "application/json" }
              : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });

        expect(res.status, `${method} ${path}`).toBe(403);
      }

      const memberTeamMe = (await (
        await server.app.request("/api/v1/team/me", { headers: aliceHeaders })
      ).json()) as { hasExecutionHost: boolean };

      expect(memberTeamMe.hasExecutionHost).toBe(true);

      const bobTeamMe = (await (
        await server.app.request("/api/v1/team/me", { headers: bobHeaders })
      ).json()) as { hasExecutionHost: boolean };

      expect(bobTeamMe.hasExecutionHost).toBe(true);

      server.db
        .update(hosts)
        .set({ destroyedAt: Date.now() })
        .where(and(eq(hosts.id, bobHost.id), eq(hosts.ownerUserId, "usr_bob")))
        .run();

      const bobTeamMeAfterDelete = (await (
        await server.app.request("/api/v1/team/me", { headers: bobHeaders })
      ).json()) as { hasExecutionHost: boolean };

      expect(bobTeamMeAfterDelete.hasExecutionHost).toBe(false);
    } finally {
      for (const socket of sockets) {
        try {
          socket.terminate();
        } catch {}
      }

      await server.close();
    }
  });
});
