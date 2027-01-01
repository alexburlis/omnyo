import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  constants as perfConstants,
  performance as nodePerformance,
} from "node:perf_hooks";
import {
  currentEventLoopWorkLabel,
  recordGcPauseForEventLoopWork,
  resetEventLoopWorkForTests,
  runEventLoopWork,
  runEventLoopWorkSync,
  takeEventLoopWorkWindowSnapshot,
} from "../../src/services/system/event-loop-work.js";

const EMPTY_WORK_SNAPSHOT = {
  inFlightWorkAtObservation: null,
  lastCompletedWork: null,
  lastCompletedWorkWallMs: null,
  longestSynchronousWork: null,
  longestSynchronousWorkWallMs: null,
  longestSynchronousWorkCpuMs: null,
};

describe("event loop work snapshots", () => {
  beforeEach(resetEventLoopWorkForTests);

  it.each([0, 650])(
    "keeps the first synchronous completion tied at %s ms and resets its window",
    (durationMs) => {
      const nowSpy = vi.spyOn(nodePerformance, "now");
      const cpuSpy = vi.spyOn(process, "threadCpuUsage");

      try {
        nowSpy
          .mockReturnValueOnce(0)
          .mockReturnValueOnce(durationMs)
          .mockReturnValueOnce(1_000)
          .mockReturnValueOnce(1_000 + durationMs);
        cpuSpy
          .mockReturnValueOnce({ user: 0, system: 0 })
          .mockReturnValueOnce({ user: 2_000, system: 0 })
          .mockReturnValueOnce({ user: 0, system: 0 })
          .mockReturnValueOnce({ user: 3_000, system: 0 });
        runEventLoopWorkSync("first", () => undefined);
        runEventLoopWorkSync("second", () => undefined);

        expect(takeEventLoopWorkWindowSnapshot()).toEqual({
          inFlightWorkAtObservation: null,
          lastCompletedWork: "second",
          lastCompletedWorkWallMs: durationMs,
          longestSynchronousWork: "first",
          longestSynchronousWorkWallMs: durationMs,
          longestSynchronousWorkCpuMs: 2,
        });
        expect(takeEventLoopWorkWindowSnapshot()).toEqual({
          ...EMPTY_WORK_SNAPSHOT,
          lastCompletedWork: "second",
          lastCompletedWorkWallMs: durationMs,
        });
      } finally {
        nowSpy.mockRestore();
        cpuSpy.mockRestore();
      }
    },
  );

  it.each([false, true])(
    "retains failed synchronous work after longer async completion (rejects=%s)",
    async (rejects) => {
      const nowSpy = vi.spyOn(nodePerformance, "now");
      const cpuSpy = vi.spyOn(process, "threadCpuUsage");
      const failure = new Error("work failed");

      try {
        let elapsed = 0;
        nowSpy.mockImplementation(() => elapsed);
        cpuSpy
          .mockReturnValueOnce({ user: 0, system: 0 })
          .mockReturnValueOnce({ user: 2_000, system: 1_000 });
        expect(() =>
          runEventLoopWorkSync("failed sync", () => {
            elapsed = 7;
            throw failure;
          }),
        ).toThrow(failure);

        elapsed = 10;

        const completion = runEventLoopWork("async", () =>
          rejects ? Promise.reject(failure) : Promise.resolve("finished"),
        );

        elapsed += 1_000;

        if (rejects) await expect(completion).rejects.toBe(failure);
        else await expect(completion).resolves.toBe("finished");

        expect(takeEventLoopWorkWindowSnapshot()).toEqual({
          inFlightWorkAtObservation: null,
          lastCompletedWork: "async",
          lastCompletedWorkWallMs: 1_000,
          longestSynchronousWork: "failed sync",
          longestSynchronousWorkWallMs: 7,
          longestSynchronousWorkCpuMs: 3,
        });
      } finally {
        nowSpy.mockRestore();
        cpuSpy.mockRestore();
      }
    },
  );

  it("measures blocking work before an async wait without charging the wait", async () => {
    let elapsed = 0;

    const clock = vi
      .spyOn(nodePerformance, "now")
      .mockImplementation(() => elapsed);

    const cpu = vi
      .spyOn(process, "threadCpuUsage")
      .mockReturnValueOnce({ user: 0, system: 0 })
      .mockReturnValueOnce({ user: 350_000, system: 10_000 });

    let resolve!: () => void;

    const promise = new Promise<void>((release) => {
      resolve = release;
    });

    try {
      const completion = runEventLoopWork("sweep:maintenance", () => {
        elapsed += 400;

        return promise;
      });

      elapsed += 5_000;
      const during = takeEventLoopWorkWindowSnapshot();
      resolve();
      await completion;
      expect(during).toMatchObject({
        inFlightWorkAtObservation: "sweep:maintenance",
        lastCompletedWork: null,
        longestSynchronousWork: "sweep:maintenance",
        longestSynchronousWorkWallMs: 400,
        longestSynchronousWorkCpuMs: 360,
      });
      expect(takeEventLoopWorkWindowSnapshot()).toMatchObject({
        lastCompletedWork: "sweep:maintenance",
        lastCompletedWorkWallMs: 5_400,
        longestSynchronousWork: null,
      });
    } finally {
      resolve();
      cpu.mockRestore();
      clock.mockRestore();
    }
  });

  it("names the work running on the current call stack", async () => {
    expect(currentEventLoopWorkLabel()).toBeNull();
    expect(
      runEventLoopWorkSync("sweep:retention", () =>
        runEventLoopWorkSync("plugin:storage delete", () =>
          currentEventLoopWorkLabel(),
        ),
      ),
    ).toBe("sweep:retention > plugin:storage delete");
    await expect(
      runEventLoopWork("GET /api/v1/threads/search", async () => {
        await Promise.resolve();

        return currentEventLoopWorkLabel();
      }),
    ).resolves.toBe("GET /api/v1/threads/search");
    expect(currentEventLoopWorkLabel()).toBeNull();
  });

  it("attributes major GC pauses over 50ms, ignores minor or short pauses for longestSynchronousWork, and accumulates total GC metrics across all kinds", () => {
    recordGcPauseForEventLoopWork(120, perfConstants.NODE_PERFORMANCE_GC_MINOR);
    recordGcPauseForEventLoopWork(
      30.25,
      perfConstants.NODE_PERFORMANCE_GC_INCREMENTAL,
    );
    recordGcPauseForEventLoopWork(
      4.5,
      perfConstants.NODE_PERFORMANCE_GC_WEAKCB,
    );
    recordGcPauseForEventLoopWork(50, perfConstants.NODE_PERFORMANCE_GC_MAJOR);
    expect(takeEventLoopWorkWindowSnapshot()).toEqual({
      ...EMPTY_WORK_SNAPSHOT,
      gcCount: 4,
      gcMaxMs: 120,
      gcTotalMs: 204.8,
    });

    recordGcPauseForEventLoopWork(
      74.5,
      perfConstants.NODE_PERFORMANCE_GC_MAJOR,
    );
    expect(takeEventLoopWorkWindowSnapshot()).toMatchObject({
      longestSynchronousWork: "gc:major",
      longestSynchronousWorkWallMs: 74.5,
      longestSynchronousWorkCpuMs: 74.5,
      gcCount: 1,
      gcMaxMs: 74.5,
      gcTotalMs: 74.5,
    });

    expect(takeEventLoopWorkWindowSnapshot()).toEqual({
      ...EMPTY_WORK_SNAPSHOT,
      lastCompletedWork: "gc:major",
      lastCompletedWorkWallMs: 74.5,
    });
  });

  it("excludes always-open waitForStatusChange long-poll RPCs from inFlightWorkAtObservation", async () => {
    const snapshotInsidePoll = await runEventLoopWork(
      "POST /api/v1/plugins/omnyo-account/rpc/omnyo-account.v1.waitForStatusChange",
      () =>
        runEventLoopWork(
          "plugin:omnyo-account rpc omnyo-account.v1.waitForStatusChange",
          () => takeEventLoopWorkWindowSnapshot(),
        ),
    );

    expect(snapshotInsidePoll.inFlightWorkAtObservation).toBeNull();
  });
});
