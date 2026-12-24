import { describe, expect, it } from "vitest";
import { resolveEffectiveHostLimit } from "./limits.js";
import {
  formatNeed,
  homeMachineWord,
  parseNeedToken,
  resolveEffectiveProjectNeeds,
  satisfiesNeed,
} from "./overflow.js";

const studio = {
  availableParallelism: 14,
  os: "macos" as const,
  arch: "arm64",
  tools: { xcode: true, nvidiaGpu: null },
};

describe("needs", () => {
  it.each([
    "macos",
    "windows",
    "linux",
    "arm64",
    "x64",
    "xcode",
    "nvidia-gpu",
    "tag:dia",
  ])("round-trips %s", (token) => {
    const need = parseNeedToken(token);

    expect(need).not.toBeNull();
    expect(need === null ? null : formatNeed(need)).toBe(token);
  });

  it.each(["", "mac", "tag:", "tag:Has Space", "gpu"])(
    "rejects %j",
    (token) => {
      expect(parseNeedToken(token)).toBeNull();
    },
  );

  it("matches needs against detected facts and machine tags", () => {
    const need = (token: string) => {
      const parsed = parseNeedToken(token);

      if (parsed === null) throw new Error(`invalid ${token}`);

      return parsed;
    };

    expect(satisfiesNeed(need("macos"), studio, [])).toBe(true);
    expect(satisfiesNeed(need("windows"), studio, [])).toBe(false);
    expect(satisfiesNeed(need("xcode"), studio, [])).toBe(true);
    expect(satisfiesNeed(need("nvidia-gpu"), studio, [])).toBe(false);
    expect(satisfiesNeed(need("tag:dia"), studio, ["dia"])).toBe(true);
    expect(satisfiesNeed(need("tag:dia"), studio, [])).toBe(false);
  });

  it("throttles host limits by memory pressure tier", () => {
    expect(resolveEffectiveHostLimit(8, null)).toBe(8);
    expect(resolveEffectiveHostLimit(8, "normal")).toBe(8);
    expect(resolveEffectiveHostLimit(8, "warning")).toBe(4);
    expect(resolveEffectiveHostLimit(1, "warning")).toBe(1);
    expect(resolveEffectiveHostLimit(0, "warning")).toBe(0);
    expect(resolveEffectiveHostLimit(8, "critical")).toBe(0);
  });

  it("matches expanded macOS/Apple home-machine words and resolves effective project needs", () => {
    expect(
      homeMachineWord("run swift test and codesign the dmg"),
    ).not.toBeNull();
    expect(homeMachineWord("drive RunShelf with osascript")).not.toBeNull();
    expect(resolveEffectiveProjectNeeds(null, "macos", true)).toEqual([]);
    expect(resolveEffectiveProjectNeeds(null, "macos", false)).toEqual([
      { kind: "os", os: "macos" },
    ]);
    expect(
      resolveEffectiveProjectNeeds(
        [{ kind: "os", os: "macos" }],
        "linux",
        true,
      ),
    ).toEqual([{ kind: "os", os: "macos" }]);
  });
});
