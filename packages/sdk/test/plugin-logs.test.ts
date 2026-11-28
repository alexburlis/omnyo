import { describe, expect, it, vi } from "vitest";
import { createOmnyoSdk } from "../src/core.js";
import { createHttpTransport } from "../src/transport-http.js";
import { OmnyoHttpError } from "../src/response.js";

describe("sdk.plugins.logs", () => {
  it("fetches plugin logs with optional tail query and shares the server area reference", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({ ok: true, lines: ["line 1", "line 2"] }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
    );

    const sdk = createOmnyoSdk({
      transport: createHttpTransport({
        baseUrl: "http://omnyo.test",
        runtime: "node",
        fetch: fetchMock,
      }),
    });

    expect(sdk.server).toBe(sdk.experimental_server);

    const defaultResult = await sdk.plugins.logs({ pluginId: "demo" });
    expect(defaultResult).toEqual({ ok: true, lines: ["line 1", "line 2"] });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://omnyo.test/api/v1/plugins/demo/logs",
    );

    const tailedResult = await sdk.plugins.logs({
      pluginId: "demo/scoped",
      tail: 25,
    });

    expect(tailedResult).toEqual({ ok: true, lines: ["line 1", "line 2"] });
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "http://omnyo.test/api/v1/plugins/demo%2Fscoped/logs?tail=25",
    );
  });

  it("throws OmnyoHttpError when the plugin is unknown", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ ok: false, error: "unknown plugin" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
    );

    const sdk = createOmnyoSdk({
      transport: createHttpTransport({
        baseUrl: "http://omnyo.test",
        runtime: "node",
        fetch: fetchMock,
      }),
    });

    await expect(
      sdk.plugins.logs({ pluginId: "missing", tail: 50 }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof OmnyoHttpError &&
        error.status === 404 &&
        typeof error.body === "object" &&
        error.body !== null &&
        (error.body as { error?: string }).error === "unknown plugin",
    );
  });
});
