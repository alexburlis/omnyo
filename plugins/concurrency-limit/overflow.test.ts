import { describe, expect, it } from "vitest";
import type { MachineFacts } from "./contract.js";
import {
  isCheckoutSlotAvailable,
  normalizeCheckoutKey,
  resolveCheckoutConcurrencyLimit,
  resolveEffectiveHostLimit,
  resolveHostCapacity,
} from "./limits.js";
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

  it("scales host limits down on loadavg1m / availableParallelism", () => {
    expect(
      resolveEffectiveHostLimit(8, "normal", {
        loadavg1m: 4,
        availableParallelism: 8,
      }),
    ).toBe(8);
    expect(
      resolveEffectiveHostLimit(8, "normal", {
        loadavg1m: 8,
        availableParallelism: 8,
      }),
    ).toBe(4);
    expect(
      resolveEffectiveHostLimit(8, "warning", {
        loadavg1m: 8,
        availableParallelism: 8,
      }),
    ).toBe(2);
    expect(
      resolveEffectiveHostLimit(1, "normal", {
        loadavg1m: 8,
        availableParallelism: 8,
      }),
    ).toBe(1);
    expect(
      resolveEffectiveHostLimit(0, "normal", {
        loadavg1m: 8,
        availableParallelism: 8,
      }),
    ).toBe(0);
    expect(
      resolveEffectiveHostLimit(8, "normal", {
        loadavg1m: 12,
        availableParallelism: 8,
      }),
    ).toBe(0);
    expect(
      resolveEffectiveHostLimit(8, "normal", {
        loadavg1m: null,
        availableParallelism: 8,
      }),
    ).toBe(8);
    expect(
      resolveEffectiveHostLimit(8, "normal", {
        loadavg1m: 12,
        availableParallelism: 0,
      }),
    ).toBe(8);
  });

  it("separates configured pauses from temporary load and memory limits", () => {
    const load = { loadavg1m: 8, availableParallelism: 8 };

    expect(resolveHostCapacity(0, "critical", load)).toEqual({
      limit: 0,
      cause: null,
    });
    expect(resolveHostCapacity(8, "warning", load)).toEqual({
      limit: 2,
      cause: "both",
    });
    expect(resolveHostCapacity(1, "warning", load)).toEqual({
      limit: 1,
      cause: null,
    });
  });

  it("caps concurrent turns sharing the same project-checkout path", () => {
    expect(resolveCheckoutConcurrencyLimit(null)).toBe(2);
    expect(
      resolveCheckoutConcurrencyLimit({
        loadavg1m: 6,
        availableParallelism: 8,
      }),
    ).toBe(2);
    expect(
      resolveCheckoutConcurrencyLimit({
        loadavg1m: 6.4,
        availableParallelism: 8,
      }),
    ).toBe(1);

    const checkoutA = normalizeCheckoutKey("host-a", "/Users/alex/repo/");
    const checkoutB = normalizeCheckoutKey("host-b", "/Users/alex/repo");

    expect(checkoutA).toBe(normalizeCheckoutKey("host-a", "/Users/alex/repo"));
    expect(checkoutA).not.toBe(checkoutB);

    const oneRunning = [{ hostId: "host-a", checkoutKey: checkoutA }];

    const twoRunning = [
      { hostId: "host-a", checkoutKey: checkoutA },
      { hostId: "host-a", checkoutKey: checkoutA },
    ];

    expect(
      isCheckoutSlotAvailable({
        occupied: oneRunning,
        checkoutKey: checkoutA,
        load: { loadavg1m: 2, availableParallelism: 8 },
      }),
    ).toEqual({ allowed: true });

    expect(
      isCheckoutSlotAvailable({
        occupied: twoRunning,
        checkoutKey: checkoutA,
        load: { loadavg1m: 2, availableParallelism: 8 },
      }),
    ).toEqual({ allowed: false, limit: 2, used: 2 });

    expect(
      isCheckoutSlotAvailable({
        occupied: oneRunning,
        checkoutKey: checkoutA,
        load: { loadavg1m: 7, availableParallelism: 8 },
      }),
    ).toEqual({ allowed: false, limit: 1, used: 1 });

    expect(
      isCheckoutSlotAvailable({
        occupied: twoRunning,
        checkoutKey: null,
        load: { loadavg1m: 7, availableParallelism: 8 },
      }),
    ).toEqual({ allowed: true });
    expect(
      isCheckoutSlotAvailable({
        occupied: twoRunning,
        checkoutKey: checkoutB,
        load: { loadavg1m: 2, availableParallelism: 8 },
      }),
    ).toEqual({ allowed: true });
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

  it("prefers registered sources only among compatible trusted workers", () => {
    const local = { ...input, projectSourceHosts: new Set(["linux"]) };
    expect(chooseOverflowTarget(local)?.hostId).toBe("linux");
    expect(
      chooseOverflowTarget({
        ...local,
        freeSlots: (id) => (id === "linux" ? 0 : 1),
      })?.hostId,
    ).toBe("fast");
    expect(
      chooseOverflowTarget({ ...local, projectSourceHosts: new Set(["gone"]) })
        ?.hostId,
    ).toBe("fast");
    expect(
      chooseOverflowTarget({
        ...local,
        intent: executionIntent("Run on macOS"),
      })?.hostId,
    ).toBe("fast");
    expect(
      chooseOverflowTarget({
        ...local,
        intent: executionIntent("Run on this machine"),
      }),
    ).toBeNull();
    expect(
      chooseOverflowTarget({
        ...local,
        overflow: {
          ...input.overflow,
          hosts: [{ hostId: "linux", tags: [], takesOverflow: false }],
        },
      })?.hostId,
    ).toBe("fast");
    expect(
      chooseOverflowTarget({
        ...local,
        overflow: {
          ...input.overflow,
          origins: [
            { hostId: "home", enabled: true, destinationHostIds: ["arm"] },
          ],
        },
      })?.hostId,
    ).toBe("arm");
    expect(
      chooseOverflowTarget({
        ...local,
        projectSourceHosts: new Set(["linux", "arm", "fast"]),
      })?.hostId,
    ).toBe("fast");
  });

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
  it.each([
    "logged in in omnyo browser https://example.test/console",
    "I'm signed in on the browser now",
    "Use the signed-in browser tab",
    "Continue in my existing browser session",
    "The Omnyo browser is logged in",
    "Use the Omnyo browser",
    "Do not use the test server, but resume in my browser",
  ])("keeps a browser handoff on its owner for %s", (message) => {
    const intent = executionIntent(message);
    expect(intent.keepLocal).toBe(true);
    expect(chooseOverflowTarget({ ...input, intent })).toBeNull();
    expect(homeMachineWord(message)).not.toBeNull();
  });

  it.each([
    "Run the headless browser tests",
    "Review the Omnyo browser documentation",
    "Test the signed-in state in a new browser",
    "Do not use my browser. Run the tests on Linux",
  ])("does not infer a browser handoff from %s", (message) => {
    expect(executionIntent(message).keepLocal).toBe(false);
    expect(homeMachineWord(message)).toBeNull();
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
