import { expect, it, vi } from "vitest";
import { createFakePluginHost } from "./fixtures/owner-host.js";
import { registerVoice } from "./voice-service.js";
import { connectVoice, VoiceLimitError } from "./voice-client.js";
import type { AccountPoolHub } from "./hub.js";

vi.mock("./voice-client.js", () => ({
  connectVoice: vi.fn(),
  VoiceLimitError: class extends Error {},
}));

const caller = {
  experimental_caller: { kind: "plugin", pluginId: "voice-mode" },
} as const;

const id = crypto.randomUUID();

const input = { id, offer: "v=0" };

const start = "experimental_voice.v1.start";

const heartbeat = "experimental_voice.v1.heartbeat";

const stop = "experimental_voice.v1.stop";

function setup() {
  const { api, harness } = createFakePluginHost({ pluginId: "account-pool" });
  const enabled = vi.fn().mockResolvedValue(true);

  const startVoice = vi.fn<AccountPoolHub["startVoice"]>(
    async (_signal, connect) => {
      const open = () =>
        connect({ accountId: "fixture", accessToken: "fixture" });

      return (await open()) ?? (await open());
    },
  );

  registerVoice(api, { startVoice }, { isProviderEnabled: enabled });

  return { harness, startVoice, enabled };
}

it("rejects callers outside the owner Voice Mode plugin", async () => {
  const { harness, startVoice } = setup();
  await expect(harness.callRpc(start, input)).rejects.toThrow("not authorized");
  await expect(
    harness.callRpc(start, input, { ...caller, experimental_callerUser: null }),
  ).rejects.toThrow("owner");
  expect(startVoice).not.toHaveBeenCalled();
});

it("routes natively when Codex routing is off", async () => {
  const { harness, enabled, startVoice } = setup();
  enabled.mockResolvedValue(false);
  await expect(harness.callRpc(start, input, caller)).resolves.toBeNull();
  expect(startVoice).not.toHaveBeenCalled();
});

it("retries a quota error and binds stop and heartbeat to the same call", async () => {
  const { harness } = setup();
  const close = vi.fn().mockResolvedValue(undefined);
  vi.mocked(connectVoice)
    .mockRejectedValueOnce(new VoiceLimitError())
    .mockResolvedValueOnce({ sdp: "v=0 answer", close });
  expect(await harness.callRpc(start, input, caller)).toBe("v=0 answer");
  await harness.callRpc(stop, { id: crypto.randomUUID() }, caller);
  expect(await harness.callRpc(heartbeat, { id }, caller)).toBe(true);
  await harness.callRpc(stop, { id }, caller);
  expect(close).toHaveBeenCalledOnce();
  expect(await harness.callRpc(heartbeat, { id }, caller)).toBe(false);
});
