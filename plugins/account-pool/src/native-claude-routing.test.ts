import { createFakePluginHost } from "./fixtures/owner-host.js";
import { expect, it, vi } from "vitest";
import { registerNativeClaudeRouting } from "./native-claude-routing.js";

const profileIds = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
];

it("routes around an exhausted profile and shares usage readings across launches", async () => {
  const usedPercent = new Map([
    [profileIds[0], 100],
    [profileIds[1], 40],
  ]);

  const usage = vi.fn(async ({ profileId }: { profileId: string }) => ({
    action: "usage",
    usage: {
      status: "ok",
      windows: [
        {
          label: "7D",
          usedPercent: usedPercent.get(profileId),
          resetsAt: null,
        },
      ],
    },
  }));

  const { api, harness } = createFakePluginHost({
    sdk: {
      system: { config: async () => ({ primaryHostId: "host_mac" }) },
      providers: {
        claudeProfiles: {
          usage,
          list: async () => ({
            action: "list",
            supported: true,
            defaultSelection: { kind: "automatic" },
            profiles: profileIds.map((id) => ({
              id,
              label: "fixture",
              status: "ready",
              loginExpiresAt: null,
            })),
          }),
        },
      },
    },
  });

  let now = 0;
  registerNativeClaudeRouting(
    api,
    () => 0.98,
    () => now,
  );

  const select = () =>
    harness.callRpc("experimental_nativeClaudeRouting.v1.select", {
      hostId: "host_mac",
      profileIds,
    });

  try {
    for (const principal of [
      null,
      { userId: "admin-a", role: "admin" },
      { userId: "user-a", role: "member" },
    ] as const)
      await expect(
        harness.callRpc(
          "experimental_nativeClaudeRouting.v1.select",
          { hostId: "host_mac", profileIds },
          { experimental_callerUser: principal },
        ),
      ).rejects.toThrow("owner");
    expect(usage).not.toHaveBeenCalled();
    await expect(
      harness.callRpc("experimental_nativeClaudeRouting.v1.select", {
        hostId: "host_mac",
        profileIds: ["00000000-0000-4000-8000-000000000099"],
      }),
    ).rejects.toThrow("eligible");
    expect(usage).not.toHaveBeenCalled();
    const expected = { kind: "selected", profileId: profileIds[1] };
    await expect(select()).resolves.toEqual(expected);
    await expect(select()).resolves.toEqual(expected);
    expect(usage).toHaveBeenCalledTimes(2);
    await expect(
      harness.callRpc("experimental_nativeClaudeRouting.v1.select", {
        hostId: "host_linux",
        profileIds,
      }),
    ).resolves.toEqual(expected);
    expect(usage).toHaveBeenCalledWith({
      hostId: "host_linux",
      profileId: profileIds[1],
    });
    usage.mockClear();
    await expect(select()).resolves.toEqual(expected);
    expect(usage).not.toHaveBeenCalled();

    usedPercent.set(profileIds[1], 100);
    now = 60_000;
    await expect(select()).resolves.toEqual({ kind: "exhausted" });

    now += 60_000;
    usedPercent.set(profileIds[0], 10);
    usage.mockClear();
    usage
      .mockRejectedValueOnce(new Error("usage unavailable"))
      .mockResolvedValueOnce({
        action: "usage",
        usage: { status: "error", windows: [] },
      })
      .mockResolvedValueOnce({
        action: "usage",
        usage: { status: "ok", windows: [] },
      });
    await expect(select()).resolves.toEqual({ kind: "usage-unavailable" });
    await expect(select()).resolves.toEqual({ kind: "usage-unavailable" });
    await expect(select()).resolves.toEqual({
      kind: "selected",
      profileId: profileIds[0],
    });
    expect(usage).toHaveBeenCalledTimes(5);
  } finally {
    await harness.lifecycle.dispose();
  }
});
