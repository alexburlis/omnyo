import {
  getEnvironment,
  getHost,
  hosts,
  hostDaemonSessions,
  getSessionById,
  getStoredProviderModelCatalog,
  getThread,
  listStoredTurnCompletedKeys,
  replaceStoredProviderModelCatalog,
  updateHost,
} from "@omnyo/db";
import {
  createHostJoinCodeResponseSchema,
  publicApiRoutes,
  type CreateHostJoinCodeResponse,
} from "@omnyo/server-contract";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  hostDaemonSessionOpenResponseSchema,
} from "@omnyo/host-daemon-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { setPluginMachineProviderBridge } from "../../src/services/plugins/plugin-machine-provider-registry.js";
import { setServerAccessBridge } from "../../src/services/plugins/plugin-server-access-registry.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHost,
  seedPrimaryHost,
  seedProjectWithSource,
  seedSession,
  seedThread,
  seedTurnStarted,
} from "../helpers/seed.js";
import { installMachineProvider } from "../helpers/machine-provider.js";
import {
  createTestSdk,
  requestRaw,
  withTestHarness,
} from "../helpers/test-app.js";

const API = "/api/v1";

afterEach(() => {
  setPluginMachineProviderBridge(undefined);
  setServerAccessBridge(undefined);
});

async function createJoinCode(
  app: Parameters<typeof requestJoinCode>[0],
): Promise<CreateHostJoinCodeResponse> {
  const response = await requestJoinCode(app);
  expect(response.status).toBe(201);

  return createHostJoinCodeResponseSchema.parse(await readJson(response));
}

function requestJoinCode(
  app: Parameters<typeof requestRaw>[0],
): Promise<Response> {
  return requestRaw(app, `${API}/hosts/join-codes`, { body: {} });
}

describe("public host management", () => {
  it("reads machine paths after an offline session without requiring threads", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_paths" });
      const response = await harness.app.request(`${API}/hosts/${host.id}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        threadStorageRootPath: null,
      });
      const session = seedSession(harness.deps, host.id);
      harness.hub.unregisterDaemon(session.id);
      harness.db
        .update(hostDaemonSessions)
        .set({ status: "closed", updatedAt: 1, createdAt: 1 })
        .where(eq(hostDaemonSessions.id, session.id))
        .run();

      const latest = seedSession(harness.deps, host.id, {
        instanceId: "instance-2",
      });

      harness.hub.unregisterDaemon(latest.id);
      harness.db
        .update(hostDaemonSessions)
        .set({ status: "closed", dataDir: "/tmp/new-machine-data" })
        .where(eq(hostDaemonSessions.id, latest.id))
        .run();

      const sdk = createTestSdk(harness);

      await expect(sdk.hosts.get({ hostId: host.id })).resolves.toMatchObject({
        threadStorageRootPath: "/tmp/new-machine-data/thread-storage",
      });
    });
  });

  it("refuses to reconnect the server's own machine or a machine that is not active", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);
      const suspended = seedHost(harness.deps, { id: "host_suspended" });
      harness.db
        .update(hosts)
        .set({ phase: "suspended", suspendedAt: Date.now() })
        .where(eq(hosts.id, suspended.id))
        .run();

      for (const hostId of [primary.id, suspended.id]) {
        const response = await harness.app.request(
          `${API}/hosts/${hostId}/reconnect-commands`,
          { method: "POST" },
        );

        expect(response.status).toBe(409);
        expect(await readJson(response)).toMatchObject({
          code: "machine_reconnect_unavailable",
        });
      }
    });
  });

  it("enrolls a host from a public join code", async () => {
    await withTestHarness(async (harness) => {
      const issued = await createJoinCode(harness.app);

      const response = await harness.app.request("/internal/hosts/enroll", {
        method: "POST",
        headers: {
          authorization: `Bearer ${issued.joinCode}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          hostId: issued.hostId,
          hostName: "Modal abc1",
        }),
      });

      expect(response.status).toBe(201);
      expect(getHost(harness.db, issued.hostId)).toMatchObject({
        name: "Modal abc1",
      });
      const hostsResponse = await harness.app.request("/api/v1/hosts");
      expect(hostsResponse.status).toBe(200);
      expect(await readJson(hostsResponse)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: issued.hostId }),
        ]),
      );
    });
  });

  it("preserves a renamed host across a daemon reconnect", async () => {
    await withTestHarness(async (harness) => {
      const issued = await createJoinCode(harness.app);
      expect(issued.joinCode).toMatch(/^omnyode_/u);
      expect(issued.expiresAt).toBeGreaterThan(Date.now());
      expect(issued.expiresAt).toBeLessThanOrEqual(Date.now() + 15 * 60 * 1000);
      expect(getHost(harness.db, issued.hostId)).toBeNull();

      const enrollResponse = await harness.app.request(
        "/internal/hosts/enroll",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${issued.joinCode}`,
            "content-type": "application/json",
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            "x-omnyo-gate-machine-id": "machine-cloud-1",
            "x-omnyo-tunnel-proof": harness.tunnelProofToken,
          },
          body: JSON.stringify({
            hostId: issued.hostId,
            hostName: "Build Machine",
          }),
        },
      );

      expect(enrollResponse.status).toBe(201);
      const enrolled = (await readJson(enrollResponse)) as { hostKey: string };
      expect(getHost(harness.db, issued.hostId)).toMatchObject({
        connectMachineId: "machine-cloud-1",
        name: "Build Machine",
      });

      const renameResponse = await harness.app.request(
        `${API}/hosts/${issued.hostId}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "My Build Box" }),
        },
      );

      expect(renameResponse.status).toBe(200);
      expect(await readJson(renameResponse)).toMatchObject({
        id: issued.hostId,
        name: "My Build Box",
      });

      const sessionResponse = await harness.app.request(
        "/internal/session/open",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${enrolled.hostKey}`,
            "content-type": "application/json",
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            "x-omnyo-gate-machine-id": "machine-cloud-2",
            "x-omnyo-tunnel-proof": harness.tunnelProofToken,
          },
          body: JSON.stringify({
            activeThreads: [],
            dataDir: "/tmp/remote-omnyo",
            hasMachineCredential: true,
            hostId: issued.hostId,
            hostName: "Build Machine",
            instanceId: "instance-cloud-2",
            loadedEnvironments: [],
            localApiPort: 38_888,
            platform: "linux",
            protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          }),
        },
      );

      expect(sessionResponse.status).toBe(201);

      const openedSession = hostDaemonSessionOpenResponseSchema.parse(
        await readJson(sessionResponse),
      );

      expect(getHost(harness.db, issued.hostId)).toMatchObject({
        connectMachineId: "machine-cloud-2",
        name: "My Build Box",
      });
      expect(
        getSessionById(harness.db, { sessionId: openedSession.sessionId }),
      ).toMatchObject({ hostName: "Build Machine" });

      const publicHostResponse = await harness.app.request(
        `${API}/hosts/${issued.hostId}`,
      );

      expect(publicHostResponse.status).toBe(200);
      expect(await readJson(publicHostResponse)).toMatchObject({
        id: issued.hostId,
        name: "My Build Box",
      });
    });
  });

  it("rejects a forged connect machine id at enrollment", async () => {
    await withTestHarness(async (harness) => {
      const issued = await createJoinCode(harness.app);

      const response = await harness.app.request("/internal/hosts/enroll", {
        method: "POST",
        headers: {
          authorization: `Bearer ${issued.joinCode}`,
          "content-type": "application/json",
          "x-omnyo-gate-user-role": "owner",
          "x-omnyo-gate-auth": "machine",
          "x-omnyo-gate-machine-id": "machine-authenticated",
          "x-omnyo-tunnel-proof": harness.tunnelProofToken,
        },
        body: JSON.stringify({
          connectMachineId: "machine-forged",
          hostId: issued.hostId,
          hostName: "Forged Machine",
        }),
      });

      expect(response.status).toBe(400);
      expect(await readJson(response)).toMatchObject({
        code: "invalid_request",
      });
      expect(getHost(harness.db, issued.hostId)).toBeNull();
    });
  });

  it("rejects machine-gated host-management mutations", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_machine_forbidden" });

      const proof = { "x-omnyo-tunnel-proof": harness.tunnelProofToken };

      const requests = [
        harness.app.request(`${API}/hosts/join-codes`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            ...proof,
          },
          body: JSON.stringify({}),
        }),
        harness.app.request(`${API}/hosts/${host.id}`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            ...proof,
          },
          body: JSON.stringify({ name: "forbidden" }),
        }),
        harness.app.request(`${API}/hosts/${host.id}`, {
          method: "DELETE",
          headers: {
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            ...proof,
          },
        }),
        harness.app.request(`${API}/hosts/${host.id}/retry-update`, {
          method: "POST",
          headers: {
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            ...proof,
          },
        }),
        harness.app.request(`${API}/hosts/${host.id}/reconnect-commands`, {
          method: "POST",
          headers: {
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            ...proof,
          },
        }),
        harness.app.request(`${API}/hosts/${host.id}/suspend`, {
          method: "POST",
          headers: {
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            ...proof,
          },
        }),
        harness.app.request(`${API}/hosts/${host.id}/resume`, {
          method: "POST",
          headers: {
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            ...proof,
          },
        }),
        harness.app.request(`${API}/hosts/${host.id}/retry-cleanup`, {
          method: "POST",
          headers: {
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            ...proof,
          },
        }),
        harness.app.request(`${API}/hosts/${host.id}/permission-ceiling`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            ...proof,
          },
          body: JSON.stringify({ maxPermissionMode: "full" }),
        }),
      ];

      for (const response of await Promise.all(requests)) {
        expect(response.status).toBe(403);
        expect(await readJson(response)).toMatchObject({
          code: "machine_host_management_forbidden",
        });
      }

      expect(getHost(harness.db, host.id)).toMatchObject({
        destroyedAt: null,
        maxPermissionMode: "full",
        name: host.name,
      });
    });
  });

  it("filters the host list by type and rejects unknown types", async () => {
    await withTestHarness(async (harness) => {
      const persistent = seedHost(harness.deps, { id: "host_persistent" });
      const ephemeral = seedHost(harness.deps, { id: "host_ephemeral" });
      updateHost(harness.db, harness.hub, ephemeral.id, { type: "ephemeral" });

      const listIds = async (query: string) => {
        const response = await harness.app.request(`${API}/hosts${query}`);
        expect(response.status).toBe(200);

        return z
          .array(z.object({ id: z.string() }))
          .parse(await readJson(response))
          .map((host) => host.id);
      };

      expect(await listIds("")).toEqual([persistent.id, ephemeral.id]);
      expect(await listIds("?type=persistent")).toEqual([persistent.id]);
      expect(await listIds("?type=ephemeral")).toEqual([ephemeral.id]);
      expect(
        (await harness.app.request(`${API}/hosts?type=sandbox`)).status,
      ).toBe(400);
    });
  });

  it("reports each connected worker's runtime version and none once it disconnects", async () => {
    await withTestHarness(async (harness) => {
      const worker = seedHost(harness.deps, { id: "host_worker" });
      const offline = seedHost(harness.deps, { id: "host_offline" });
      const session = seedSession(harness.deps, worker.id);
      harness.hub.recordDaemonSessionRuntimeUpdate(session.id, {
        runtimeVersion: "1.0.0+private.1",
        automaticUpdates: true,
      });

      const versions = async () => {
        const response = await harness.app.request(`${API}/hosts`);
        expect(response.status).toBe(200);

        return Object.fromEntries(
          z
            .array(
              z.object({
                id: z.string(),
                status: z.string(),
                runtimeVersion: z.string().nullable(),
              }),
            )
            .parse(await readJson(response))
            .map((host) => [host.id, [host.status, host.runtimeVersion]]),
        );
      };

      expect(await versions()).toEqual({
        [worker.id]: ["connected", "1.0.0+private.1"],
        [offline.id]: ["disconnected", null],
      });

      harness.hub.unregisterDaemon(session.id);

      expect(await versions()).toEqual({
        [worker.id]: ["disconnected", null],
        [offline.id]: ["disconnected", null],
      });
    });
  });

  it("stores a permission ceiling for a session-gated request", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_ceiling" });
      expect(getHost(harness.db, host.id)?.maxPermissionMode).toBe("full");

      const response = await harness.app.request(
        `${API}/hosts/${host.id}/permission-ceiling`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "session",
            "x-omnyo-tunnel-proof": harness.tunnelProofToken,
          },
          body: JSON.stringify({ maxPermissionMode: "accept-edits" }),
        },
      );

      expect(response.status).toBe(200);
      expect(await readJson(response)).toMatchObject({
        id: host.id,
        maxPermissionMode: "accept-edits",
      });
      expect(getHost(harness.db, host.id)?.maxPermissionMode).toBe(
        "accept-edits",
      );
    });
  });

  it("renames a host, broadcasts it, and rejects unknown or destroyed hosts", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_rename" });
      const notifyHost = vi.spyOn(harness.hub, "notifyHost");

      const response = await harness.app.request(`${API}/hosts/${host.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "  Renamed Machine  " }),
      });

      expect(response.status).toBe(200);
      expect(await readJson(response)).toMatchObject({
        id: host.id,
        name: "Renamed Machine",
      });
      expect(getHost(harness.db, host.id)?.name).toBe("Renamed Machine");
      expect(notifyHost).toHaveBeenCalledWith(host.id, ["host-connected"], {
        kind: "resource",
        resourceKind: "host",
        resourceId: host.id,
      });

      const unknownResponse = await harness.app.request(
        `${API}/hosts/host_unknown`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Unknown" }),
        },
      );

      expect(unknownResponse.status).toBe(404);

      updateHost(harness.db, harness.hub, host.id, {
        destroyedAt: Date.now(),
      });

      const destroyedResponse = await harness.app.request(
        `${API}/hosts/${host.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Too Late" }),
        },
      );

      expect(destroyedResponse.status).toBe(404);
    });
  });

  it("queues a retry only for an older daemon awaiting an update", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_retry_update" });

      const notNeeded = await harness.app.request(
        `${API}/hosts/${host.id}/retry-update`,
        { method: "POST" },
      );

      expect(notNeeded.status).toBe(409);

      updateHost(harness.db, harness.hub, host.id, {
        lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
      });

      const response = await harness.app.request(
        `${API}/hosts/${host.id}/retry-update`,
        { method: "POST" },
      );

      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({ ok: true });
      expect(harness.hub.takeHostProtocolUpdateRetry(host.id)).toBe(true);
      expect(harness.hub.takeHostProtocolUpdateRetry(host.id)).toBe(false);

      updateHost(harness.db, harness.hub, host.id, {
        lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION + 1,
      });

      const newerDaemon = await harness.app.request(
        `${API}/hosts/${host.id}/retry-update`,
        { method: "POST" },
      );

      expect(newerDaemon.status).toBe(409);
      expect(await readJson(newerDaemon)).toMatchObject({
        code: "host_cannot_self_update",
      });
    });
  });

  it("revokes host credentials, closes its live session, tombstones it, and preserves environments", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);
      const host = seedHost(harness.deps, { id: "host_remove" });
      const session = seedSession(harness.deps, host.id);

      const socket = {
        close: vi.fn(),
        send: vi.fn(),
      };

      harness.hub.registerDaemon(session.id, host.id, socket);

      const project = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      }).project;

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      const activeThread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status: "active",
      });

      const hostKey = await harness.deps.machineAuth.issueDaemonHostKey({
        hostId: host.id,
      });

      const enrollKey = await harness.deps.machineAuth.issueHostEnrollKey({
        enrollSource: "loopback",
        hostId: host.id,
      });

      const response = await harness.app.request(`${API}/hosts/${host.id}`, {
        method: "DELETE",
      });

      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({ ok: true });
      await expect(
        harness.deps.machineAuth.verifyDaemonHostKey(hostKey),
      ).resolves.toBeNull();
      expect(harness.hub.hasDaemonForHost(host.id)).toBe(false);
      expect(socket.send).toHaveBeenCalledWith(
        JSON.stringify({ type: "session-close", reason: "expired" }),
      );
      expect(socket.close).toHaveBeenCalledWith(1000, "expired");
      expect(
        getSessionById(harness.db, { sessionId: session.id }),
      ).toMatchObject({
        status: "closed",
        closeReason: "expired",
      });
      expect(getHost(harness.db, host.id)?.destroyedAt).not.toBeNull();
      expect(getEnvironment(harness.db, environment.id)).toMatchObject({
        id: environment.id,
        hostId: host.id,
      });
      expect(getThread(harness.db, activeThread.id)?.status).toBe("idle");

      const environmentRead = await harness.app.request(
        `${API}/environments/${environment.id}`,
      );

      expect(await readJson(environmentRead)).toMatchObject({
        hostLifecycle: "removed",
      });

      const staleEnrollResponse = await harness.app.request(
        "/internal/hosts/enroll",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${enrollKey.key}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            hostId: host.id,
            hostName: host.name,
          }),
        },
      );

      expect(staleEnrollResponse.status).toBe(401);

      const secondDelete = await harness.app.request(
        `${API}/hosts/${host.id}`,
        { method: "DELETE" },
      );

      expect(secondDelete.status).toBe(404);
    });
  });

  it.each([
    { type: "ephemeral", status: "idle" },
    { type: "ephemeral", status: "active" },
    { type: "ephemeral", status: "stopping" },
    { type: "persistent", status: "idle" },
    { type: "persistent", status: "active" },
    { type: "persistent", status: "stopping" },
  ] as const)(
    "removes a $type machine retaining its $status thread",
    async ({ type, status }) => {
      await withTestHarness(async (harness) => {
        const remove = vi.fn(async () => ({ status: "removed" as const }));
        installMachineProvider({ ephemeral: type === "ephemeral", remove });
        const primary = seedHost(harness.deps, { id: "host_primary" });
        seedPrimaryHost(harness.deps, primary.id);
        const host = seedHost(harness.deps, { id: "host_sandbox" });
        seedSession(harness.deps, host.id);
        updateHost(harness.db, harness.hub, host.id, {
          machineProviderId: "test-machine",
          phase: "active",
          resource: { allocation: "sandbox" },
          type,
        });

        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });

        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
        });

        const thread = seedThread(harness.deps, {
          environmentId: environment.id,
          projectId: project.id,
          status,
          title: "Hidden workflow worker",
          visibility: "hidden",
        });

        if (status !== "idle") {
          seedTurnStarted(harness.deps, {
            environmentId: environment.id,
            threadId: thread.id,
            turnId: "turn_removal",
          });
        }

        const removed = await harness.app.request(`${API}/hosts/${host.id}`, {
          method: "DELETE",
        });

        expect(removed.status).toBe(200);
        expect(await readJson(removed)).toEqual({ ok: true });
        expect(remove).toHaveBeenCalledOnce();
        expect(getHost(harness.db, host.id)?.phase).toBe("destroyed");
        expect(getEnvironment(harness.db, environment.id)?.status).toBe(
          "destroyed",
        );

        const environmentRead = await harness.app.request(
          `${API}/environments/${environment.id}`,
        );

        expect(await readJson(environmentRead)).toMatchObject({
          hostLifecycle: "removed",
        });
        expect(getThread(harness.db, thread.id)).toMatchObject({
          archivedAt: null,
          status: "idle",
        });

        if (status !== "idle") {
          expect(
            listStoredTurnCompletedKeys(harness.db, {
              keys: [{ threadId: thread.id, turnId: "turn_removal" }],
            }),
          ).toEqual([{ threadId: thread.id, turnId: "turn_removal" }]);
        }
      });
    },
  );

  it("deletes a removed host's stored provider model catalogs", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);
      const host = seedHost(harness.deps, { id: "host_remove_catalogs" });
      const key = { hostId: host.id, providerId: "codex", scopeKey: "" };
      replaceStoredProviderModelCatalog(harness.db, {
        row: {
          ...key,
          fingerprint: "fingerprint",
          modelsJson: "[]",
          selectedOnlyModelsJson: "[]",
          fetchedAt: 1,
        },
        pruneWorkspaceRowsFetchedBefore: null,
      });

      const response = await harness.app.request(`${API}/hosts/${host.id}`, {
        method: "DELETE",
      });

      expect(response.status).toBe(200);
      expect(getStoredProviderModelCatalog(harness.db, key)).toBeNull();
    });
  });

  it("announces a removed host to plugins", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);
      const host = seedHost(harness.deps, { id: "host_remove_announced" });

      const announced = vi.spyOn(
        harness.pluginService.events,
        "emitHostDeleted",
      );

      const response = await harness.app.request(`${API}/hosts/${host.id}`, {
        method: "DELETE",
      });

      expect(response.status).toBe(200);
      expect(announced).toHaveBeenCalledOnce();
      expect(announced.mock.calls[0]?.[0]).toMatchObject({
        id: host.id,
        destroyedAt: expect.any(Number),
      });
    });
  });

  it("refuses to remove the primary host", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);

      const response = await harness.app.request(`${API}/hosts/${primary.id}`, {
        method: "DELETE",
      });

      expect(response.status).toBe(400);
      expect(await readJson(response)).toMatchObject({
        code: "primary_host_removal_refused",
      });
      expect(getHost(harness.db, primary.id)?.destroyedAt).toBeNull();
    });
  });

  it("asks the connect plugin to revoke the removed host's cloud machine", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);

      const host = seedHost(harness.deps, {
        connectMachineId: "machine-cloud-remove",
        id: "host_cloud_remove",
      });

      const connectPlugin = await harness.pluginService.install(
        "builtin:connect",
        { kind: "root" },
      );

      expect(connectPlugin).toMatchObject({
        source: "builtin:connect",
        status: "running",
      });
      const revokeHandler = vi.fn(async () => ({ ok: true }));

      const revokeRecord = {
        threadBootstrap: false,
        dispatchReadiness: false,
        publication: null,
        inputSchema: z.object({ machineId: z.string() }),
        outputSchema: z.object({ ok: z.literal(true) }),
        handler: revokeHandler,
      };

      const live = harness.pluginService.getRpcHandler(
        connectPlugin.id,
        "revokeMachine",
      );

      if (live.outcome !== "found") {
        throw new Error("connect plugin registers no revokeMachine handler");
      }

      vi.spyOn(harness.pluginService, "getRpcHandler").mockReturnValue({
        outcome: "found",
        value: revokeRecord,
        owner: live.owner,
      });

      const invoke = vi
        .spyOn(harness.pluginService, "invokeRpcHandler")
        .mockResolvedValue({ ok: true, result: { ok: true } });

      const response = await harness.app.request(`${API}/hosts/${host.id}`, {
        method: "DELETE",
      });

      expect(response.status).toBe(200);
      expect(invoke).toHaveBeenCalledWith(
        live.owner,
        "revokeMachine",
        revokeRecord,
        { machineId: "machine-cloud-remove" },
        { kind: "client" },
        null,
        null,
      );
    });
  }, 30_000);

  it("blocks tunneled session, machine, and anonymous access to loopback-only internal routes", async () => {
    await withTestHarness(async (harness) => {
      for (const path of [
        "/internal/hosts/enroll-key",
        "/%69nternal/hosts/enroll-key",
        "/internal/hosts/enroll",
        "/internal/server-move/pending",
      ]) {
        const method = path.includes("server-move") ? "GET" : "POST";

        const response = await harness.app.request(path, {
          method,
          headers: {
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "session",
            "x-omnyo-tunnel-proof": harness.tunnelProofToken,
            ...(method === "POST"
              ? { "content-type": "application/json" }
              : {}),
          },
          ...(method === "POST" ? { body: JSON.stringify({}) } : {}),
        });

        expect(response.status, `session ${method} ${path}`).toBe(403);
      }

      const machineEnrollKey = await harness.app.request(
        "/internal/hosts/enroll-key",
        {
          method: "POST",
          headers: {
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            "x-omnyo-tunnel-proof": harness.tunnelProofToken,
            "content-type": "application/json",
          },
          body: JSON.stringify({}),
        },
      );

      expect(machineEnrollKey.status).toBe(403);
      expect(await readJson(machineEnrollKey)).toMatchObject({
        code: "machine_host_management_forbidden",
      });

      const machineServerMove = await harness.app.request(
        "/internal/server-move/pending",
        {
          headers: {
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            "x-omnyo-tunnel-proof": harness.tunnelProofToken,
          },
        },
      );

      expect(machineServerMove.status).toBe(403);
      expect(await readJson(machineServerMove)).toMatchObject({
        code: "loopback_only",
      });

      for (const [method, path] of [
        ["POST", "/internal/hosts/enroll-key"],
        ["GET", "/internal/server-move/pending"],
      ] as const) {
        const anonymous = await harness.app.request(path, {
          method,
          headers: {
            "x-omnyo-gate-auth": "anonymous",
            "x-omnyo-tunnel-proof": harness.tunnelProofToken,
            ...(method === "POST"
              ? { "content-type": "application/json" }
              : {}),
          },
          ...(method === "POST" ? { body: JSON.stringify({}) } : {}),
        });

        expect([403, 404], `anonymous ${method} ${path}`).toContain(
          anonymous.status,
        );
      }
    });
  });

  it("blocks machine-gated plugin, catalog, browser, settings, and privileged RPC mutations while preserving mobile/desktop RPCs", async () => {
    await withTestHarness(async (harness) => {
      const machineHeaders = {
        "x-omnyo-gate-user-role": "owner",
        "x-omnyo-gate-auth": "machine",
        "x-omnyo-tunnel-proof": harness.tunnelProofToken,
        "content-type": "application/json",
      };

      const blockedRequests: Array<readonly [string, string, unknown?]> = [
        ["POST", `${API}/plugins/install`, { source: "npm:example" }],
        ["POST", `${API}/plugins/test/update`, {}],
        ["POST", `${API}/plugins/relocate`, { from: "/a", to: "/b" }],
        ["POST", `${API}/plugins/reload`],
        ["PUT", `${API}/plugins/safe-mode`, { enabled: true }],
        ["POST", `${API}/plugins/test/enable`],
        ["POST", `${API}/plugins/test/disable`],
        ["PUT", `${API}/plugins/test/settings`, { values: {} }],
        ["DELETE", `${API}/plugins/test`],
        ["POST", `${API}/plugins/cache/prune`, { dryRun: true }],
        ["POST", `${API}/plugins/test/cli`, { argv: ["status"] }],
        ["POST", `${API}/plugins/test/token`, {}],
        ["POST", `${API}/plugin-catalog/install`, { entryId: "notes" }],
        [
          "POST",
          `${API}/marketplaces`,
          { source: "https://example.test/m.json" },
        ],
        ["POST", `${API}/marketplaces/refresh`, {}],
        ["DELETE", `${API}/marketplaces/official`],
        ["PUT", `${API}${publicApiRoutes.system.generalSettings.path}`, {}],
        ...Object.values(publicApiRoutes.desktopBrowsers).map(
          (route) => [route.method, `${API}${route.path}`, {}] as const,
        ),
        ["POST", `${API}/plugins/connect/rpc/createDesktopSession`, null],
        ["POST", `${API}/plugins/connect/rpc/createMachineCode`, null],
        [
          "POST",
          `${API}/plugins/connect/rpc/revokeMachine`,
          { machineId: "m1" },
        ],
        ["POST", `${API}/plugins/connect/rpc/expose`, { port: 8000 }],
        ["POST", `${API}/plugins/connect/rpc/unexpose`, { port: 8000 }],
        ["POST", `${API}/plugins/connect/rpc/unexposeAll`, null],
        [
          "POST",
          `${API}/plugins/connect/rpc/setRemoteAccess`,
          { enabled: true },
        ],
        ["POST", `${API}/plugins/account-pool/rpc/config.set`, {}],
        ["POST", `${API}/plugins/account-pool/rpc/account.add`, {}],
        ["POST", `${API}/plugins/omnyo-account/rpc/login.start`, {}],
        ["POST", `${API}/plugins/omnyo-account/rpc/redeemCode`, {}],
        ["POST", `${API}/plugins/omnyo-account/rpc/signOut`, null],
        ["POST", `${API}/plugins/omnyo-account/rpc/omnyo-account.v1.fetch`, {}],
        ["POST", `${API}/plugins/memory/rpc/updateMemory`, {}],
        ["POST", `${API}/plugins/memory/rpc/deleteMemory`, {}],
        ["POST", `${API}/plugins/monaco-editor/rpc/write`, {}],
      ];

      for (const [method, path, body] of blockedRequests) {
        const response = await harness.app.request(path, {
          method,
          headers: machineHeaders,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });

        expect(response.status, `${method} ${path}`).toBe(403);
        expect(await readJson(response), `${method} ${path}`).toMatchObject({
          code: "machine_host_management_forbidden",
        });
      }

      const connectPlugin = await harness.pluginService.install(
        "builtin:connect",
        { kind: "root" },
      );

      expect(connectPlugin.status).toBe("running");

      const connectStatus = await harness.app.request(
        `${API}/plugins/connect/rpc/status`,
        {
          method: "POST",
          headers: machineHeaders,
          body: JSON.stringify(null),
        },
      );

      expect(connectStatus.status).toBe(200);

      for (const [pluginId, method] of [
        ["push-notifications", "status"],
        ["side-chat", "list"],
        ["provider-usage", "status"],
        ["tasks", "list"],
        ["thread-list", "list"],
        ["ask-user-question", "list"],
        ["account-usage", "status"],
        ["memory", "listMemories"],
      ] as const) {
        const response = await harness.app.request(
          `${API}/plugins/${pluginId}/rpc/${method}`,
          {
            method: "POST",
            headers: machineHeaders,
            body: JSON.stringify({}),
          },
        );

        expect([404, 503], `${pluginId}/${method}`).toContain(response.status);
      }
    });
  }, 30_000);
});
