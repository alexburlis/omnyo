import { it, expect, vi } from "vitest";
import { createDeviceService, type Runtime } from "../device-service";
import { type Lease } from "../device-store";

const target = { hostId: "mac", backend: "android" as const, deviceId: "Omnyo_test" };

const boot = { pid: 123, startedAt: "start", generation: "boot", port: 5554 };

const minute = 60000;

function setup(
  retired?: (id: string, host: string) => Promise<boolean>,
  pressureLevel?: (hostId: string) => Promise<"normal" | "warning" | "critical" | null>,
) {
  let now = 0;
  const data = new Map<string, Lease>();

  const store = {
    list: () => [...data.values()],
    save: (l: Lease) => {
      if ((data.get(l.id)?.revision ?? 0) !== l.revision - 1) throw Error("conflict");
      data.set(l.id, l);
    },
  };

  const runtime: Runtime = {
    start: vi.fn(async () => boot),
    check: vi.fn(async () => null),
    stop: vi.fn(async () => "stopped" as const),
  };

  const settings = {
    autoStop: true,
    deviceAutoStop: true,
    deviceIdleMinutes: 30,
    deviceAndroid: true,
    deviceApple: false,
  };

  const service = createDeviceService({
    store,
    runtime,
    now: () => now,
    settings: async () => settings,
    settled: async () => true,
    retired,
    pressureLevel,
    noticeUntil: 0,
  });

  async function advance(n: number) {
    for (let i = 0; i < n; i++) {
      now += 5 * minute;
      await service.sweep();
    }
  }

  return { service, runtime, settings, advance, store };
}

it("rejects foreign releases and holds a reused device until the last consumer exits", async () => {
  const { service, runtime, advance } = setup();
  const l = await service.start(target, "a");
  await expect(service.start(target, "b")).rejects.toThrow();
  const c = service.acquire(l.id, "b");
  expect(() => service.release(l.id, "b", l.consumers[0]!.id)).toThrow();
  service.release(l.id, "a", l.consumers[0]!.id);
  await advance(8);
  expect(runtime.stop).not.toHaveBeenCalled();
  service.release(l.id, "b", c.id);
  service.release(l.id, "b", c.id);
  await advance(6);
  expect(runtime.stop).not.toHaveBeenCalled();
  await advance(2);
  expect(runtime.stop).toHaveBeenCalledTimes(1);
});

it("never retries an uncertain dispatch", async () => {
  const { service, runtime, advance, store } = setup();
  const l = await service.start(target, "a");
  service.release(l.id, "a", l.consumers[0]!.id);
  vi.mocked(runtime.stop).mockRejectedValueOnce(Error("offline"));
  await advance(10);
  expect(runtime.stop).toHaveBeenCalledTimes(1);
  expect(store.list()[0]?.state).toBe("reconcile-required");
});

it("rechecks the master switch and late claims before stopping", async () => {
  const { service, runtime, advance, settings } = setup();
  const l = await service.start(target, "a");
  service.release(l.id, "a", l.consumers[0]!.id);
  settings.autoStop = false;
  await advance(8);
  expect(runtime.stop).not.toHaveBeenCalled();
  settings.autoStop = true;
  vi.mocked(runtime.check).mockImplementationOnce(async () => {
    service.acquire(l.id, "b");

    return null;
  });
  await advance(8);
  expect(runtime.stop).not.toHaveBeenCalled();
});

it("recovers a forgotten claim only for a settled archived chat and an idle boot", async () => {
  const { service, runtime, advance } = setup(async (id) => id === "a");
  const row = await service.start(target, "a");
  const extra = service.acquire(row.id, "b");
  await advance(9);
  expect(runtime.stop).not.toHaveBeenCalled();
  service.release(row.id, "b", extra.id);
  vi.mocked(runtime.check).mockResolvedValueOnce("viewer");
  await advance(1);
  expect(service.get(row.id).consumers).toHaveLength(1);
  await advance(7);
  expect(runtime.stop).toHaveBeenCalledTimes(1);
});

it("never expires a live owner's forgotten release by age alone", async () => {
  const { service, runtime, advance } = setup(async () => false);
  await service.start(target, "a");
  await advance(12);
  expect(runtime.stop).not.toHaveBeenCalled();
});

it("tightens idle device grace to 3 minutes under critical pressure while honoring keeps", async () => {
  let pressure: "normal" | "warning" | "critical" = "critical";
  const { service, runtime, advance } = setup(undefined, async () => pressure);
  const kept = await service.start({ ...target, deviceId: "Omnyo_kept" }, "a", true);
  service.release(kept.id, "a", kept.consumers[0]!.id);
  const free = await service.start({ ...target, deviceId: "Omnyo_free" }, "a");
  service.release(free.id, "a", free.consumers[0]!.id);
  await advance(2);
  expect(runtime.stop).toHaveBeenCalledTimes(1);
  expect(vi.mocked(runtime.stop).mock.calls[0]?.[0].deviceId).toBe("Omnyo_free");
  pressure = "normal";
});
