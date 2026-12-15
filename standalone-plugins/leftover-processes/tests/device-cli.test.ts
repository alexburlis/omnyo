import { it, expect, vi } from "vitest";
import { deviceCli } from "../device-cli";
import { createDeviceService } from "../device-service";
import type { Lease } from "../device-store";

function setup() {
  const records = new Map<string, Lease>();

  const store = {
    list: () => [...records.values()],
    save: (l: Lease) => {
      records.set(l.id, l);
    },
  };

  const start = vi.fn(async () => ({ pid: 42, startedAt: "start", generation: "g", port: 5554 }));
  const check = vi.fn(async () => null);

  const runtime = {
    start,
    check,
    stop: vi.fn(async () => "stopped" as const),
    off: vi.fn(async () => true),
  };

  const opts = {
    store,
    now: () => 1,
    runtime,
    noticeUntil: 0,
    settled: async () => true,
    settings: async () => ({
      deviceIdleMinutes: 30,
      deviceAutoStop: true,
      autoStop: true,
      deviceAndroid: true,
      deviceApple: true,
    }),
  };

  const service = createDeviceService(opts);

  return {
    opts,
    service,
    runtime,
    run: (argv: string[], id = "a", host = "mac") =>
      deviceCli(service, argv, { threadId: id }, async () => host),
  };
}

it("rejects a caller without a chat, a wrong host, invalid targets and impersonation", async () => {
  const { run, runtime, service } = setup();

  for (const args of [
    ["start", "apple", "../other"],
    ["start", "android", "medium_phone"],
    ["start", "android", "Omnyo_test", "--thread", "other"],
  ])
    expect((await run(args)).exitCode).toBe(1);
  expect((await run(["start", "android", "Omnyo_test"], "")).exitCode).toBe(1);
  expect(runtime.start).not.toHaveBeenCalled();
  expect((await run(["start", "android", "Omnyo_test"])).exitCode).toBe(0);
  const id = service.list()[0]!.id;
  expect((await run(["acquire", id], "b", "other")).exitCode).toBe(1);
  expect((await run(["keep", id], "b")).exitCode).toBe(1);
});

it("recovers a failed launch only on confirmed off", async () => {
  const { run, runtime, service } = setup();
  runtime.start.mockRejectedValueOnce(Error("offline"));
  await run(["start", "android", "Omnyo_test"]);
  const id = service.list()[0]!.id;
  expect(service.get(id).state).toBe("reconcile-required");
  await run(["reconcile", id]);
  expect(service.get(id).state).toBe("stopped");
  expect(runtime.stop).not.toHaveBeenCalled();
});

it("never retries a dispatch interrupted by restart", async () => {
  const { opts, service, runtime, run } = setup();
  await run(["start", "android", "Omnyo_test"]);
  const row = service.list()[0]!;
  opts.store.save({ ...row, state: "dispatch" });
  const resumed = createDeviceService(opts);
  await resumed.sweep();
  expect(resumed.get(row.id).state).toBe("reconcile-required");
  expect(runtime.stop).not.toHaveBeenCalled();
});
