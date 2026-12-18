import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createMobileBrowserSdk, OmnyoHttpError } from "../src/mobile.js";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("createMobileBrowserSdk", () => {
  it("fetches normalized system config requests with optional abort signals", async () => {
    const controller = new AbortController();

    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(200, { version: "1.0.372" }));

    const sdk = createMobileBrowserSdk({
      baseUrl: "https://omnyo.example.test///",
      fetch: fetchImpl,
    });

    await expect(
      sdk.system.config({ signal: controller.signal }),
    ).resolves.toEqual({
      version: "1.0.372",
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://omnyo.example.test/api/v1/system/config",
      { signal: controller.signal },
    );
  });

  it("invokes plugin RPC endpoints and validates the unwrapped result", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(200, { ok: true, result: { count: 3 } }));

    const sdk = createMobileBrowserSdk({
      baseUrl: "https://omnyo.example.test/",
      fetch: fetchImpl,
    });

    const result = await sdk.plugins.callRpc({
      pluginId: "push-notifications",
      method: "list",
      outputSchema: z.object({ count: z.number() }),
    });

    expect(result).toEqual({ count: 3 });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://omnyo.example.test/api/v1/plugins/push-notifications/rpc/list",
      expect.objectContaining({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "null",
      }),
    );
  });

  it("throws OmnyoHttpError on failed HTTP responses", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse(503, { ok: false, error: "plugin offline" }),
      );

    const sdk = createMobileBrowserSdk({
      baseUrl: "https://omnyo.example.test",
      fetch: fetchImpl,
    });

    await expect(
      sdk.plugins.callRpc({
        pluginId: "push-notifications",
        method: "list",
        outputSchema: z.object({ count: z.number() }),
      }),
    ).rejects.toThrow(OmnyoHttpError);
  });
});
