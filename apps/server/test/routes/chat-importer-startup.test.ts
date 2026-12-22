import { expect, it, vi } from "vitest";
import { withTestHarness } from "../helpers/test-app.js";

const id = "omnyo--chat-importer";

it("waits for Chat Import startup before dispatching live reads once, but never queues imports", async () => {
  await withTestHarness(async ({ app, pluginService }) => {
    expect((await pluginService.setEnabled(id, true))?.status).toBe("running");
    const lookup = vi.spyOn(pluginService, "getRpcHandler");
    const wait = vi.spyOn(pluginService, "waitForPluginStartup");

    const invoke = vi
      .spyOn(pluginService, "invokeRpcHandler")
      .mockResolvedValue({
        ok: true,
        result: {},
      });

    function requestDuringStartup(method: string) {
      lookup.mockReturnValueOnce({
        outcome: "not-running",
        status: "starting",
        detail: null,
      });

      return app.request(`/api/v1/plugins/${id}/rpc/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "null",
      });
    }

    expect((await requestDuringStartup("importChat")).status).toBe(503);
    expect(wait).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();

    for (const method of ["live", "readLive"]) {
      expect((await requestDuringStartup(method)).status).toBe(200);
    }

    expect(wait).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls.map(([, method]) => method)).toEqual([
      "live",
      "readLive",
    ]);
  });
});
