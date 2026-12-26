import { describe, expect, it } from "vitest";
import type { MachineFacts } from "./contract.js";
import { resolveEffectiveHostLimit } from "./limits.js";
import {
  chooseOverflowTarget,
  executionIntent,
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
    "ios-simulator",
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

describe("explicit routes", () => {
  const destinations = ["linux", "intel", "arm", "fast"];

  const facts = new Map<string, MachineFacts>([
    ["home", studio],
    ["arm", studio],
    ["fast", studio],
    ["intel", { ...studio, arch: "x64" }],
    ["linux", { ...studio, os: "linux" as const, arch: "x64" }],
  ]);

  const input = {
    originHostId: "home",
    projectId: "p",
    candidates: destinations.map((hostId) => ({ hostId, name: hostId })),
    facts,
    overflow: {
      enabled: true,
      hosts: [],
      projectNeeds: [],
      origins: [
        { hostId: "home", enabled: true, destinationHostIds: destinations },
      ],
    },
    freeSlots: (hostId: string) =>
      hostId === "linux" ? 16 : hostId === "intel" ? 8 : 1,
    spareCpu: (hostId: string) => (hostId === "fast" ? 85 : 30),
  };

  it("orders by OS, architecture, spare resources and stable name", () => {
    expect(chooseOverflowTarget(input)?.hostId).toBe("fast");
    expect(chooseOverflowTarget({ ...input, spareCpu: () => 10 })?.hostId).toBe(
      "arm",
    );
    expect(
      chooseOverflowTarget({
        ...input,
        candidates: input.candidates.slice(0, 2),
      })?.hostId,
    ).toBe("intel");
    expect(
      chooseOverflowTarget({
        ...input,
        candidates: input.candidates.slice(0, 1),
      })?.hostId,
    ).toBe("linux");
  });
  it("requires the origin grant and receiver permission together", () => {
    for (const origins of [
      [],
      [{ hostId: "home", enabled: false, destinationHostIds: destinations }],
      [{ hostId: "other", enabled: true, destinationHostIds: destinations }],
    ]) {
      expect(
        chooseOverflowTarget({
          ...input,
          overflow: { ...input.overflow, origins },
        }),
      ).toBeNull();
    }

    const route = {
      hostId: "home",
      enabled: true,
      destinationHostIds: ["linux"],
    };

    expect(
      chooseOverflowTarget({
        ...input,
        overflow: {
          ...input.overflow,
          origins: [route],
          hosts: [{ hostId: "linux", tags: [], takesOverflow: false }],
        },
      }),
    ).toBeNull();
    expect(
      chooseOverflowTarget({
        ...input,
        overflow: {
          ...input.overflow,
          origins: [route],
          projectNeeds: [
            { projectId: "p", needs: [{ kind: "os", os: "macos" }] },
          ],
        },
      }),
    ).toBeNull();
  });
  it("distinguishes actual execution requests from mentions", () => {
    expect(
      executionIntent("Refactor Swift code and iOS simulator documentation")
        .needs,
    ).toEqual([]);
    expect(
      executionIntent("Review Windows support and macOS release notes").needs,
    ).toEqual([]);
    expect(executionIntent("Run the tests on Windows").needs).toEqual([
      { kind: "os", os: "windows" },
    ]);
    expect(
      executionIntent("Install the build on my iPhone 17 Pro").keepLocal,
    ).toBe(true);
    expect(executionIntent("Run the checks on this machine").keepLocal).toBe(
      true,
    );
    expect(
      executionIntent("I need access to the connected iPhone 14 here")
        .keepLocal,
    ).toBe(true);
    expect(executionIntent("Requires Windows to run").needs).toEqual([
      { kind: "os", os: "windows" },
    ]);
    const intent = executionIntent("Test the app on the iOS simulator");
    expect(executionIntent("Run an iOS simulator")).toEqual(intent);
    expect(executionIntent("We need to run iOS simulators")).toEqual(intent);
    expect(executionIntent("Test on the iPhone 14 simulator")).toEqual(intent);
    expect(executionIntent("This tool only runs on Windows").needs).toEqual([
      { kind: "os", os: "windows" },
    ]);
    expect(
      executionIntent("Don't deploy but test on the connected iPhone 14")
        .keepLocal,
    ).toBe(true);
    expect(
      executionIntent(
        "Use the iOS simulator and test on the attached iPhone 14",
      ).keepLocal,
    ).toBe(true);
    expect(executionIntent("Launch the iPhone 17 Pro simulator")).toEqual(
      intent,
    );
    expect(executionIntent("Install on Alex’s iPhone").keepLocal).toBe(true);
    expect(intent.keepLocal).toBe(false);
    expect(intent.needs).toEqual([{ kind: "tool", tool: "ios-simulator" }]);
    expect(chooseOverflowTarget({ ...input, intent })).toBeNull();
    const capable = new Map(facts);
    capable.set("arm", {
      ...studio,
      tools: { ...studio.tools, iosSimulator: true },
    });
    expect(
      chooseOverflowTarget({ ...input, facts: capable, intent })?.hostId,
    ).toBe("arm");
  });
});
