import { randomUUID } from "node:crypto";
import type { Target, Launch, Owned, Boot, Device } from "./device-contract";
import type { Lease, DeviceStore } from "./device-store";
import {
  CRITICAL_DEVICE_MIN_GRACE_MS,
  DEFAULT_DEVICE_MIN_GRACE_MS,
  decideDevice,
} from "./device-policy";

export interface Runtime {
  off?: (target: Launch) => Promise<boolean>;
  start: (target: Launch) => Promise<Boot>;
  check: (target: Owned) => Promise<string | null>;
  stop: (target: Owned) => Promise<"stopped" | "uncertain">;
}

type Settings = {
  autoStop: boolean;
  deviceAutoStop: boolean;
  deviceAndroid: boolean;
  deviceApple: boolean;
  deviceIdleMinutes: number;
};

type HostMemoryPressure = "normal" | "warning" | "critical" | null;

interface Options {
  runtime: Runtime;
  store: DeviceStore;
  settings: () => Promise<Settings>;
  now: () => number;
  settled: (thread: string, host: string) => Promise<boolean>;
  retired?: (thread: string, host: string) => Promise<boolean>;
  pressureLevel?: (hostId: string) => Promise<HostMemoryPressure>;
  noticeUntil: number;
}

function effectiveDeviceTiming(s: Settings, pressure: HostMemoryPressure) {
  const configured = s.deviceIdleMinutes * 60000;

  if (pressure === "critical") {
    return {
      grace: Math.min(configured, 3 * 60000),
      minGraceMs: CRITICAL_DEVICE_MIN_GRACE_MS,
    };
  }

  if (pressure === "warning") {
    return {
      grace: Math.min(configured, 10 * 60000),
      minGraceMs: DEFAULT_DEVICE_MIN_GRACE_MS,
    };
  }

  return { grace: configured, minGraceMs: DEFAULT_DEVICE_MIN_GRACE_MS };
}

function enabled(s: Settings, l: Lease) {
  return (
    s.autoStop && s.deviceAutoStop && (l.backend === "android" ? s.deviceAndroid : s.deviceApple)
  );
}

const reset = { idleSince: null, lastCheck: null, nextStopAt: null };

function exact(l: Lease): Owned {
  if (!l.boot) throw Error("No verified boot");

  return { id: l.id, hostId: l.hostId, backend: l.backend, deviceId: l.deviceId, boot: l.boot };
}

export function createDeviceService({
  runtime,
  store,
  now,
  settings,
  settled,
  retired,
  pressureLevel,
  noticeUntil,
}: Options) {
  const restarted = new Set<string>();
  const seen = new Set<string>();

  for (const row of store.list()) {
    if (row.state === "launching" || row.state === "dispatch") {
      store.save({
        ...row,
        ...reset,
        state: "reconcile-required",
        reason: "interrupted",
        revision: row.revision + 1,
        updatedAt: now(),
      });
    } else if (row.state === "active") restarted.add(row.id);
  }

  function get(id: string) {
    const row = store.list().find((l) => l.id === id);

    if (!row) throw Error("Unknown device lease");

    return row;
  }

  function save(l: Lease, change: Partial<Lease>) {
    const row = { ...l, ...change, revision: l.revision + 1, updatedAt: now() };
    store.save(row);

    return row;
  }

  function active(id: string) {
    const row = get(id);

    if (row.state !== "active") throw Error("Device is not available");

    return row;
  }

  async function start(target: Target, thread: string, keep = false) {
    if (
      store
        .list()
        .some(
          (r) =>
            r.state !== "stopped" &&
            r.hostId === target.hostId &&
            r.backend === target.backend &&
            r.deviceId === target.deviceId,
        )
    )
      throw Error("Device already reserved");
    const request = { ...target, id: randomUUID() };

    const row: Lease = {
      ...request,
      ...reset,
      revision: 1,
      boot: null,
      state: "launching",
      reason: "launching",
      updatedAt: now(),
      owner: thread,
      keep,
      participants: [thread],
      consumers: [{ id: randomUUID(), thread }],
    };

    store.save(row);

    try {
      const boot = await runtime.start(request);

      return save(row, { boot, state: "active", reason: "consumer-active" });
    } catch {
      save(row, { state: "reconcile-required", reason: "launch-unconfirmed" });
      throw Error("Device launch unconfirmed. Reconcile before reuse.");
    }
  }

  function acquire(id: string, thread: string) {
    const row = active(id);
    const consumer = { id: randomUUID(), thread };
    save(row, {
      ...reset,
      participants: [...new Set([...row.participants, thread])],
      consumers: [...row.consumers, consumer],
      reason: "consumer-active",
    });

    return consumer;
  }

  function release(id: string, thread: string, claim: string) {
    const row = get(id);
    const held = row.consumers.find((c) => c.id === claim);

    if (!held) return;

    if (held.thread !== thread || row.state !== "active")
      throw Error("Not an active claim of this chat");
    save(row, {
      ...reset,
      consumers: row.consumers.filter((c) => c.id !== claim),
      reason: "released",
    });
  }

  function keep(id: string, thread: string, value: boolean) {
    const row = active(id);

    if (row.owner !== thread) throw Error("Owner only");
    save(row, { ...reset, keep: value, reason: value ? "kept" : "released" });
  }

  async function hold(l: Lease): Promise<string | null> {
    if (l.keep) return "kept";

    // Never infer that a claim ended just because a client went quiet.
    // Recheck every claimant at dispatch, including an archived chat that was reopened.
    for (const c of l.consumers)
      if (!retired || !(await retired(c.thread, l.hostId))) return "consumer-active";

    if (now() < noticeUntil) return "notice-period";

    for (const t of l.participants)
      if (!(await settled(t, l.hostId))) return "chat-busy-or-unknown";

    return runtime.check(exact(l));
  }

  async function inspect(l: Lease) {
    if (l.state !== "active" || seen.has(l.id)) return;
    seen.add(l.id);

    try {
      const s = await settings();
      const pressure = pressureLevel ? await pressureLevel(l.hostId) : null;
      const timingPolicy = effectiveDeviceTiming(s, pressure);
      const gap = restarted.delete(l.id);
      const reason = await hold(l);

      if (get(l.id).revision !== l.revision) return;

      if (reason === "gone") {
        save(l, { ...reset, state: "stopped", reason: "already-off" });

        return;
      }

      const time = now();

      const decision = decideDevice(
        {
          ...l,
          lastCheck: gap ? null : l.lastCheck,
          hold: reason,
          grace: timingPolicy.grace,
          minGraceMs: timingPolicy.minGraceMs,
        },
        time,
      );

      const { eligible, ...timing } = decision;

      const row = save(l, {
        ...timing,
        lastCheck: time,
        reason: eligible && !enabled(s, l) ? "would-stop" : timing.reason,
      });

      if (!eligible || !enabled(s, l)) return;
      const recheck = await hold(row);
      const final = await settings();
      const finalPressure = pressureLevel ? await pressureLevel(row.hostId) : null;
      const finalTiming = effectiveDeviceTiming(final, finalPressure);

      if (get(row.id).revision !== row.revision) return;

      if (
        recheck !== null ||
        !enabled(final, row) ||
        final.deviceIdleMinutes !== s.deviceIdleMinutes ||
        finalTiming.grace !== timingPolicy.grace ||
        finalTiming.minGraceMs !== timingPolicy.minGraceMs ||
        now() - time > 60000 ||
        now() < time
      ) {
        save(row, { ...reset, reason: recheck ?? "policy-changed" });

        return;
      }

      const pending = save(row, { state: "dispatch", reason: "stopping", ...reset });
      const result = await runtime.stop(exact(pending)).catch(() => "uncertain");
      save(
        pending,
        result === "stopped"
          ? { state: "stopped", consumers: [], reason: "verified-off" }
          : { state: "reconcile-required", reason: "stop-unconfirmed" },
      );
    } catch {
      const current = get(l.id);

      if (current.state === "active") save(current, { ...reset, reason: "incomplete" });
      else if (current.state === "dispatch")
        save(current, { ...reset, state: "reconcile-required", reason: "stop-unconfirmed" });
    } finally {
      seen.delete(l.id);
    }
  }

  async function reconcile(id: string, thread: string) {
    const l = get(id);

    if (l.owner !== thread || l.state !== "reconcile-required")
      throw Error("No uncertain operation for this owner");

    if (!l.boot) {
      if (
        await runtime.off?.({
          id: l.id,
          hostId: l.hostId,
          backend: l.backend,
          deviceId: l.deviceId,
        })
      )
        return save(l, { state: "stopped", reason: "confirmed-off" });

      return l;
    }

    if ((await runtime.check(exact(l))) === "gone")
      return save(l, { state: "stopped", reason: "confirmed-off" });

    return l;
  }

  function describe(hostId: string, device: Device) {
    const row = store
      .list()
      .find(
        (l) =>
          l.hostId === hostId &&
          l.state !== "stopped" &&
          l.boot?.pid === device.pid &&
          l.boot.startedAt === device.startedAt &&
          l.backend === device.backend,
      );

    return row
      ? { ...device, owner: row.owner, reason: row.reason, nextStopAt: row.nextStopAt }
      : device;
  }

  return {
    start,
    acquire,
    release,
    keep,
    reconcile,
    describe,
    list: store.list,
    get,
    async sweep() {
      for (const l of store.list()) await inspect(l);
    },
  };
}

export type DeviceService = ReturnType<typeof createDeviceService>;
