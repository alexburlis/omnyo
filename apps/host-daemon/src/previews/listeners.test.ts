import type { execPortableFile } from "@omnyo/process-utils";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { describe, expect, it, vi } from "vitest";
import {
  createDarwinListenerInspector,
  listenersBelongToPreview,
} from "./listeners.js";

const NETSTAT = "/usr/sbin/netstat";

const PS = "/bin/ps";

function netstatRows(...rows: Array<[number, string]>): string {
  return [
    "Proto Recv-Q Send-Q Local Address Foreign Address (state) pid",
    ...rows.map(
      ([port, pid]) => `tcp4 0 0 127.0.0.1.${port} *.* LISTEN ${pid}`,
    ),
  ].join("\n");
}

describe("Darwin preview listener inspections", () => {
  it("reuses one OS snapshot within the TTL and refreshes after it expires", async () => {
    let clock = 1_000;
    let netstatOutput = netstatRows([3211, "101"], [3212, "201"]);

    const execute = vi.fn<typeof execPortableFile>(async (command) => ({
      stdout:
        command === NETSTAT
          ? netstatOutput
          : "100 1\n101 100\n200 1\n201 200\n",
      stderr: "",
    }));

    const inspect = createDarwinListenerInspector(execute, {
      now: () => clock,
      ttlMs: 1_500,
    });

    const [first, second, missing] = await Promise.all([
      inspect(3211),
      inspect(3212),
      inspect(3213),
    ]);

    expect(execute.mock.calls.map(([command]) => command)).toEqual([
      NETSTAT,
      PS,
    ]);
    expect(first.listenerPids).toEqual([101]);
    expect(second.listenerPids).toEqual([201]);
    expect(missing.listenerPids).toEqual([]);
    expect(listenersBelongToPreview(100, first)).toBe(true);
    expect(listenersBelongToPreview(100, second)).toBe(false);
    expect(listenersBelongToPreview(100, missing)).toBe(false);

    netstatOutput = netstatRows([3211, "201"]);
    clock += 1_499;

    const cached = await inspect(3211);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(cached.listenerPids).toEqual([101]);

    clock += 1;
    const after = await inspect(3211);

    expect(execute.mock.calls.map(([command]) => command)).toEqual([
      NETSTAT,
      PS,
      NETSTAT,
      PS,
    ]);
    expect(after.listenerPids).toEqual([201]);
    expect(listenersBelongToPreview(100, after)).toBe(false);
  });

  it("coalesces checks arriving during an in-flight inspection", async () => {
    const firstStarted = createDeferredPromise<void>();
    const resumeFirst = createDeferredPromise<void>();
    let netstatRuns = 0;

    const execute = vi.fn<typeof execPortableFile>(async (command) => {
      if (command === PS) return { stdout: "101 100\n201 200", stderr: "" };

      netstatRuns += 1;

      if (netstatRuns === 1) {
        firstStarted.resolve();
        await resumeFirst.promise;

        return { stdout: netstatRows([3211, "101"]), stderr: "" };
      }

      return { stdout: netstatRows([3211, "201"]), stderr: "" };
    });

    const inspect = createDarwinListenerInspector(execute, { ttlMs: 1_500 });
    const first = inspect(3211);

    try {
      await firstStarted.promise;

      const concurrent = inspect(3212);
      resumeFirst.resolve();

      await expect(first).resolves.toMatchObject({ listenerPids: [101] });
      await expect(concurrent).resolves.toMatchObject({ listenerPids: [] });
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      resumeFirst.resolve();
    }
  });

  it("reports a shared command failure and resumes with a fresh snapshot", async () => {
    let netstatRuns = 0;

    const execute = vi.fn<typeof execPortableFile>(async (command) => {
      if (command === PS) return { stdout: "101 100", stderr: "" };

      netstatRuns += 1;

      if (netstatRuns === 1) {
        throw Object.assign(new Error("netstat timeout"), {
          code: "ETIMEDOUT",
        });
      }

      return { stdout: netstatRows([3211, "101"]), stderr: "" };
    });

    const inspect = createDarwinListenerInspector(execute);

    const failed = await Promise.allSettled([inspect(3211), inspect(3212)]);

    for (const result of failed) {
      expect(result).toMatchObject({
        status: "rejected",
        reason: { phase: "netstat", failure: "timeout", exitCode: null },
      });
    }

    expect(execute).toHaveBeenCalledTimes(2);
    await expect(inspect(3211)).resolves.toMatchObject({ listenerPids: [101] });
    expect(execute).toHaveBeenCalledTimes(4);
  });

  it("rejects an invalid PID only for the matching port", async () => {
    const execute = vi.fn<typeof execPortableFile>(async (command) => ({
      stdout:
        command === NETSTAT
          ? netstatRows([3211, "-"], [3212, "201"])
          : "201 200",
      stderr: "",
    }));

    const inspect = createDarwinListenerInspector(execute);

    const [broken, valid] = await Promise.allSettled([
      inspect(3211),
      inspect(3212),
    ]);

    expect(execute).toHaveBeenCalledTimes(2);
    expect(broken).toMatchObject({
      status: "rejected",
      reason: { phase: "parse", failure: "parse", elapsedMs: 0 },
    });
    expect(valid).toMatchObject({
      status: "fulfilled",
      value: { listenerPids: [201] },
    });
  });
});
