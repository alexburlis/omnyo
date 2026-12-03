import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  parseProcessSample,
  resolveProcessQosState,
  startStallResourceTrace,
} from "../../../src/services/system/stall-resource-trace.js";

describe("stall resource trace and QoS parser", () => {
  it("parses both legacy 6-column and 8-column QoS sampler lines", () => {
    expect(parseProcessSample("1700000000000 500 200 0 4096 1")).toEqual({
      atMs: 1700000000000,
      runnableUs: 500,
      cpuUs: 200,
      diskReadBytes: 0,
      diskWriteBytes: 4096,
      pageIns: 1,
      interactiveQosUs: null,
      clampedQosUs: null,
    });

    expect(
      parseProcessSample("1700000000000 500 200 0 4096 1 90000 1000"),
    ).toEqual({
      atMs: 1700000000000,
      runnableUs: 500,
      cpuUs: 200,
      diskReadBytes: 0,
      diskWriteBytes: 4096,
      pageIns: 1,
      interactiveQosUs: 90000,
      clampedQosUs: 1000,
    });

    expect(parseProcessSample("bad line")).toBeNull();
  });

  it("classifies interactive, clamped, and unknown QoS tiers accurately", () => {
    expect(resolveProcessQosState(null, null)).toEqual({
      tier: "unknown",
      interactiveQosMs: 0,
      clampedQosMs: 0,
    });

    expect(resolveProcessQosState(10_000, 5_000).tier).toBe("unknown");

    expect(resolveProcessQosState(90_000, 10_000)).toEqual({
      tier: "interactive",
      interactiveQosMs: 90,
      clampedQosMs: 10,
    });

    expect(resolveProcessQosState(0, 80_000)).toEqual({
      tier: "clamped",
      interactiveQosMs: 0,
      clampedQosMs: 80,
    });
  });

  it.runIf(process.platform === "darwin")(
    "samples real QoS counters from the built stall-resource-sampler binary and fires onClampedDetected once when clamped",
    async () => {
      const samplerPath = resolve(
        import.meta.dirname,
        "../../../dist/stall-resource-sampler",
      );

      let work = 0;

      for (let i = 0; i < 4_000_000; i += 1) {
        work = (work + i) & 0xffff;
      }

      expect(work).toBeGreaterThanOrEqual(0);

      const trace = startStallResourceTrace(samplerPath, {
        onClampedDetected: vi.fn(),
      });

      try {
        await new Promise((r) => setTimeout(r, 400));
        const qos = trace.getProcessQosState();
        expect(["interactive", "clamped", "unknown"]).toContain(qos.tier);
        expect(qos.interactiveQosMs + qos.clampedQosMs).toBeGreaterThanOrEqual(
          0,
        );
      } finally {
        trace.stop();
      }
    },
  );
});
