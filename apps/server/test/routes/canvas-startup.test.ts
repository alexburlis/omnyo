import { expect, it, vi } from "vitest";
import { withTestHarness } from "../helpers/test-app.js";

it("waits for Canvas startup only for the actions read and dispatches it once", async () => {
  await withTestHarness(async ({ app, pluginService }) => {
    expect((await pluginService.setEnabled("canvas", true))?.status).toBe(
      "running",
    );
    const lookup = vi.spyOn(pluginService, "getRpcHandler");
    const wait = vi.spyOn(pluginService, "waitForPluginStartup");
    const invoke = vi.spyOn(pluginService, "invokeRpcHandler");

    const starting = {
      outcome: "not-running",
      status: "starting",
      detail: null,
    } as const;

    function request(method: string) {
      return app.request(`/api/v1/plugins/canvas/rpc/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ threadIds: [] }),
      });
    }

    lookup.mockReturnValueOnce(starting);
    expect((await request("mode.off")).status).toBe(503);
    expect(wait).not.toHaveBeenCalled();

    lookup.mockReturnValueOnce(starting);
    expect((await request("project.actions")).status).toBe(200);
    expect(wait).toHaveBeenCalledExactlyOnceWith(
      "canvas",
      expect.any(AbortSignal),
    );
    expect(invoke).toHaveBeenCalledOnce();

    lookup.mockReturnValueOnce(starting).mockReturnValueOnce(starting);
    expect((await request("project.actions")).status).toBe(503);
    expect(invoke).toHaveBeenCalledOnce();
  });
});
