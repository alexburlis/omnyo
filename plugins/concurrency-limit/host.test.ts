import { arch, availableParallelism } from "node:os";
import { experimental_createHostEntryHarness } from "@omnyo/plugin-sdk/testing/host";
import { describe, expect, it } from "vitest";
import hostEntry, { hasIosRuntime } from "./host.js";

describe("Concurrency limit host entry", () => {
  it("reports the host's available parallelism", async () => {
    const harness = experimental_createHostEntryHarness(hostEntry);

    await expect(
      harness.experimental_call("getCapacity", null),
    ).resolves.toEqual({ availableParallelism: availableParallelism() });

    const loadSample = await harness.experimental_call("getLoadAverage", null);

    expect(loadSample.availableParallelism).toBe(availableParallelism());
    expect(Number.isFinite(loadSample.loadavg1m)).toBe(true);
    expect(loadSample.loadavg1m).toBeGreaterThanOrEqual(0);
    await harness.experimental_dispose();
  });

  it("reports this machine's system, architecture and detected tools", async () => {
    const harness = experimental_createHostEntryHarness(hostEntry);

    const facts = await harness.experimental_call("getMachineFacts", null);

    expect(facts).toMatchObject({
      availableParallelism: availableParallelism(),
      os:
        process.platform === "darwin"
          ? "macos"
          : process.platform === "win32"
            ? "windows"
            : "linux",
      arch: arch(),
    });
    expect(typeof facts.tools.xcode).toBe("boolean");
    await harness.experimental_dispose();
  });
});

describe("iOS runtime availability", () => {
  it("rejects older, unavailable, malformed and non-iOS runtime evidence", () => {
    for (const raw of [
      null,
      "bad",
      "{}",
      '{"runtimes":[{"identifier":"com.apple.CoreSimulator.SimRuntime.iOS-18-0","isAvailable":false}]}',
      '{"runtimes":[{"identifier":"com.apple.CoreSimulator.SimRuntime.tvOS-18-0","isAvailable":true}]}',
    ]) {
      expect(hasIosRuntime(raw)).toBe(false);
    }

    expect(
      hasIosRuntime(
        '{"runtimes":[{"identifier":"com.apple.CoreSimulator.SimRuntime.iOS-18-0","isAvailable":true}]}',
      ),
    ).toBe(true);
  });
});
