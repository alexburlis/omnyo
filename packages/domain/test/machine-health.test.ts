import { describe, expect, it } from "vitest";
import {
  classifyMemoryPressureLevel,
  effectiveMemoryPressurePercent,
  machineMetricsSchema,
} from "../src/machine-health.js";

describe("machine health memory pressure helpers", () => {
  it("computes effective memory pressure from RAM usage and reported pressure", () => {
    expect(
      effectiveMemoryPressurePercent({
        memoryUsedBytes: 80,
        memoryTotalBytes: 100,
        memoryPressurePercent: 2.5,
      }),
    ).toBe(80);
    expect(
      effectiveMemoryPressurePercent({
        memoryUsedBytes: 50,
        memoryTotalBytes: 100,
        memoryPressurePercent: 92,
      }),
    ).toBe(92);
    expect(
      effectiveMemoryPressurePercent({
        memoryUsedBytes: null,
        memoryTotalBytes: null,
        memoryPressurePercent: null,
      }),
    ).toBeNull();
  });

  it("classifies memory pressure levels and honors explicit kernel levels", () => {
    expect(
      classifyMemoryPressureLevel({
        memoryUsedBytes: 74,
        memoryTotalBytes: 100,
        memoryPressurePercent: null,
      }),
    ).toBe("normal");
    expect(
      classifyMemoryPressureLevel({
        memoryUsedBytes: 75,
        memoryTotalBytes: 100,
        memoryPressurePercent: null,
      }),
    ).toBe("warning");
    expect(
      classifyMemoryPressureLevel({
        memoryUsedBytes: 88,
        memoryTotalBytes: 100,
        memoryPressurePercent: null,
      }),
    ).toBe("critical");
    expect(
      classifyMemoryPressureLevel({
        memoryUsedBytes: 40,
        memoryTotalBytes: 100,
        memoryPressurePercent: 10,
        memoryPressureLevel: "critical",
      }),
    ).toBe("critical");
    expect(
      classifyMemoryPressureLevel({
        memoryUsedBytes: null,
        memoryTotalBytes: null,
        memoryPressurePercent: null,
      }),
    ).toBeNull();
  });

  it("accepts optional memoryPressureLevel in strict machineMetricsSchema", () => {
    const base = {
      cpuPercent: 10,
      gpuPercent: null,
      vramUsedBytes: null,
      vramTotalBytes: null,
      memoryUsedBytes: 50,
      memoryTotalBytes: 100,
      memoryPressurePercent: 50,
      swapUsedBytes: null,
      swapTotalBytes: null,
      diskBusyPercent: null,
      diskLatencyMs: null,
      diskFreeBytes: null,
      diskTotalBytes: null,
    };

    expect(machineMetricsSchema.parse(base)).toEqual(base);
    expect(
      machineMetricsSchema.parse({ ...base, memoryPressureLevel: "warning" })
        .memoryPressureLevel,
    ).toBe("warning");
  });
});
