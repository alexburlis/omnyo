import { getSessionById } from "@omnyo/db";
import {
  MACHINE_HISTORY_COUNT,
  MACHINE_HISTORY_MS,
  MACHINE_PING_MS,
  MACHINE_STALE_MS,
  type MachineMetrics,
} from "@omnyo/domain";
import { expect, it } from "vitest";
import { MachineHealthStore } from "../../src/services/machines/health.js";
import { internalAuthHeaders } from "../helpers/commands.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";
import { seedHostSession, seedProjectWithSource } from "../helpers/seed.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness } from "../helpers/test-app.js";

const idle: MachineMetrics = {
  cpuPercent: 2,
  gpuPercent: null,
  vramUsedBytes: null,
  vramTotalBytes: null,
  memoryUsedBytes: 10,
  memoryTotalBytes: 100,
  memoryPressurePercent: null,
  swapUsedBytes: null,
  swapTotalBytes: null,
  diskBusyPercent: null,
  diskLatencyMs: null,
  diskFreeBytes: null,
  diskTotalBytes: null,
};

it("keeps machine contact, worker activity and command outcomes independent", () => {
  const store = new MachineHealthStore();
  expect(store.read("pc", 0, 0).status).toBe("unknown");
  store.ping("pc", idle, 0);
  expect(store.read("pc", 0, 0).status).toBe("healthy");
  store.ping("pc", null, MACHINE_STALE_MS);
  expect(store.read("pc", 0, MACHINE_STALE_MS)).toMatchObject({
    status: "degraded",
    reason: "Machine alive, worker not responding",
    samples: [{ at: 0 }],
  });
  expect(store.read("pc", MACHINE_STALE_MS, MACHINE_STALE_MS).reason).toBe(
    "Metrics unavailable",
  );
  expect(store.read("pc", 0, 2 * MACHINE_STALE_MS).status).toBe("unreachable");
  store.command("pc", "timeout", 35_000);
  store.command("pc", "reply", 36_000);
  store.ping("pc", idle, 37_000);
  expect(store.read("pc", 37_000, 37_000)).toMatchObject({
    status: "degraded",
    lastCommandAt: 36_000,
    reason: "Recent command timeout",
  });
  store.ping("pc", idle, 65_000);
  expect(store.read("pc", 65_000, 65_000).status).toBe("healthy");
});

it.each([
  { gpuPercent: 100 },
  { vramUsedBytes: 95, vramTotalBytes: 100 },
  { diskFreeBytes: 512 * 1024 ** 2 },
  { memoryPressureLevel: "critical" as const },
])(
  "keeps loaded receivers out of automatic overflow without changing manual admission %o",
  (load) => {
    const store = new MachineHealthStore();
    store.ping("pc", { ...idle, ...load }, 0);
    expect(store.read("pc", 0, 0).status).toBe("busy");
    expect(store.read("pc", 0, 0).startPressure).toBeNull();
    expect(() => store.assertCanStart("pc", 0)).not.toThrow();
  },
);

it.each([
  { cpuPercent: 99 },
  { memoryPressurePercent: 96 },
  { diskBusyPercent: 100, diskLatencyMs: 100 },
])("guards only fresh sustained overload on the target machine %o", (load) => {
  const store = new MachineHealthStore();
  const saturated = { ...idle, ...load };
  store.ping("pc", saturated, 0);
  store.ping("pc", saturated, 5000);
  expect(() => store.assertCanStart("pc", 5000)).not.toThrow();
  store.ping("pc", saturated, 10000);
  expect(store.read("pc", 10000, 10000).status).toBe("busy");
  expect(store.read("pc", 10000, 10000).startPressure).toBe(
    store.startPressure("pc", 10000),
  );
  expect(store.read("pc", 26000, 26000).startPressure).toBeNull();
  expect(() => store.assertCanStart("pc", 10000)).toThrow(
    expect.objectContaining({
      status: 503,
      body: expect.objectContaining({ code: "machine_busy", retryable: true }),
    }),
  );
  expect(() => store.assertCanStart("other", 10000)).not.toThrow();
  expect(() => store.assertCanStart("pc", 26000)).not.toThrow();
  store.ping("pc", idle, 27000);
  expect(() => store.assertCanStart("pc", 27000)).not.toThrow();
});

it("times readings by their age at the source without accepting an older reading twice", () => {
  const store = new MachineHealthStore();
  store.ping("host", idle, 5000, 3500);
  store.ping("host", idle, 6000, 4800);
  expect(store.read("host", 6000, 6000)).toMatchObject({
    status: "healthy",
    lastPingAt: 6000,
    samples: [{ at: 1500 }],
  });
});

it("refuses a new chat before dispatch on a saturated host", async () => {
  await withTestHarness(async (harness) => {
    const { host } = seedHostSession(harness.deps);
    const path = "/tmp/health-admission";

    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
      path,
    });

    const now = Date.now();

    for (const delta of [10000, 5000, 0])
      harness.hub.machineHealth.ping(
        host.id,
        { ...idle, cpuPercent: 100 },
        now - delta,
      );
    await expect(
      createThreadFromRequest(harness.deps, {
        environment: {
          type: "host",
          hostId: host.id,
          workspace: { type: "unmanaged", path },
        },
        input: textInput("Busy host"),
        origin: "app",
        projectId: project.id,
        providerId: "codex",
        startedOnBehalfOf: null,
      }),
    ).rejects.toMatchObject({
      status: 503,
      body: { code: "machine_busy", retryable: true },
    });
  });
});

it("does not carry admission pressure into a new daemon instance", () => {
  const store = new MachineHealthStore();

  for (const at of [0, 5000, 10000])
    store.ping("host", { ...idle, cpuPercent: 100 }, at);
  store.replaced("host", 10001);
  expect(() => store.assertCanStart("host", 10001)).not.toThrow();
  expect(store.read("host", 10001, 10001)).toMatchObject({
    status: "unknown",
    lastPingAt: null,
  });
  expect(store.read("host", 10001, 10001).samples).toHaveLength(3);
});

it("retains raw peaks and expires history without treating a fully utilized GPU alone as admission pressure", () => {
  const store = new MachineHealthStore();

  for (let i = 0; i <= MACHINE_HISTORY_COUNT; i++)
    store.ping(
      "pc",
      { ...idle, gpuPercent: 100, cpuPercent: i === 2 ? 100 : 10 },
      i * MACHINE_PING_MS,
    );
  const row = store.read("pc", MACHINE_HISTORY_MS, MACHINE_HISTORY_MS);
  expect(row.samples).toHaveLength(MACHINE_HISTORY_COUNT);
  expect(row.samples[1]?.cpuPercent).toBe(100);
  expect(row.status).toBe("busy");
  expect(() => store.assertCanStart("pc", MACHINE_HISTORY_MS)).not.toThrow();
  expect(store.read("pc", null, 2 * MACHINE_HISTORY_MS).samples).toEqual([]);
});

it("marks a host busy on a critical kernel memory pressure level without bypassing the 95% breaker", () => {
  const store = new MachineHealthStore();
  store.ping("mac", { ...idle, memoryPressureLevel: "critical" }, 0);
  expect(store.read("mac", 0, 0)).toMatchObject({
    status: "busy",
    reason: "High memory pressure",
  });
  expect(() => store.assertCanStart("mac", 0)).not.toThrow();
});

it("authenticates the reporting instance without extending the worker lease or refreshing its last activity", async () => {
  await withTestHarness(async (harness) => {
    const { host, session } = seedHostSession(harness.deps);
    harness.hub.registerDaemon(session.id, host.id, createMockHubSocket());
    const workerAt = harness.hub.getDaemonLastHeardAt(session.id);

    const post = (
      body: unknown,
      headers: HeadersInit = internalAuthHeaders(harness, { hostId: host.id }),
    ) =>
      harness.app.request("/internal/machine-health", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });

    const payload = { instanceId: session.instanceId, metrics: idle };
    expect((await post(payload, {})).status).toBe(401);
    expect((await post({ ...payload, instanceId: "other" })).status).toBe(409);
    expect(
      (await post({ ...payload, metrics: { ...idle, cpuPercent: 101 } }))
        .status,
    ).toBe(400);
    expect((await post({ ...payload, hostId: "other" })).status).toBe(400);
    expect(harness.hub.machineHealth.read(host.id, null).lastPingAt).toBeNull();
    expect((await post(payload)).status).toBe(204);
    expect(harness.hub.getDaemonLastHeardAt(session.id)).toBe(workerAt);
    harness.hub.unregisterDaemon(session.id);
    expect((await post({ ...payload, metrics: null })).status).toBe(204);
    const disconnected = await harness.app.request("/api/v1/hosts/health");
    expect(await disconnected.json()).toMatchObject({
      hosts: [{ hostId: host.id, status: "degraded", lastWorkerAt: workerAt }],
    });
    harness.hub.registerDaemon(session.id, host.id, createMockHubSocket());
    const reconnectedAt = harness.hub.getDaemonLastHeardAt(session.id);
    expect(
      getSessionById(harness.db, { sessionId: session.id })?.leaseExpiresAt,
    ).toBe(session.leaseExpiresAt);
    const response = await harness.app.request("/api/v1/hosts/health");
    expect(response.status).toBe(200);

    const denied = await harness.app.request("/api/v1/hosts/health", {
      headers: {
        "x-omnyo-tunnel-proof": harness.tunnelProofToken,
        "x-omnyo-gate-user-role": "owner",
        "x-omnyo-gate-auth": "machine",
      },
    });

    expect(denied.status).toBe(403);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toMatchObject({
      hosts: [
        {
          hostId: host.id,
          status: "healthy",
          lastWorkerAt: reconnectedAt,
          samples: [idle],
        },
      ],
    });
  });
});
