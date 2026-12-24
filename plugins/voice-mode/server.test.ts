import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import voiceMode from "./server";

const owner = {
  callerSurface: "app",
  experimental_callerUser: { userId: "local-owner", role: "owner" },
} as const;

const id = crypto.randomUUID();

const input = { id, offer: "v=0" };

function setup() {
  const rpc = vi
    .fn()
    .mockResolvedValueOnce("v=0 answer")
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(null);

  const { api, harness } = createFakePluginHost({
    pluginId: "voice-mode",
    sdk: {
      plugins: {
        list: () => ({ plugins: [{ id: "account-pool", enabled: true }] }),
        callRpc: rpc,
      },
    },
  });

  voiceMode(api);

  return { rpc, harness };
}

it("keeps the call on Account Pooler through stop", async () => {
  const { rpc, harness } = setup();
  await harness.callRpc("start", input, owner);
  await harness.callRpc("heartbeat", { id }, owner);
  await harness.callRpc("stop", { id }, owner);
  expect(
    rpc.mock.calls.map(([args]) => [args.pluginId, args.method, args.input]),
  ).toEqual([
    ["account-pool", "experimental_voice.v1.start", input],
    ["account-pool", "experimental_voice.v1.heartbeat", { id }],
    ["account-pool", "experimental_voice.v1.stop", { id }],
  ]);
});

it("does not switch to the machine login after a pool error", async () => {
  const { rpc, harness } = setup();
  rpc.mockReset().mockRejectedValue(new Error("pool unavailable"));
  await expect(harness.callRpc("start", input, owner)).rejects.toThrow(
    "pool unavailable",
  );
  expect(rpc).toHaveBeenCalledTimes(1);
});

it("keeps other plugins out of the owner call", async () => {
  const { rpc, harness } = setup();
  await expect(
    harness.callRpc("start", input, {
      ...owner,
      experimental_caller: { kind: "plugin", pluginId: "other" },
    }),
  ).rejects.toThrow("workspace owner");
  expect(rpc).not.toHaveBeenCalled();
});
