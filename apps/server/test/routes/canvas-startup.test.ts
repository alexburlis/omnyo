import { createDeferredPromise } from "@omnyo/test-helpers";
import { expect, it, vi } from "vitest";
import * as manifest from "../../src/services/plugins/manifest.js";
import { withTestHarness } from "../helpers/test-app.js";

it("waits for Canvas to restart after viewer resolution and dispatches the actions read once", async () => {
  await withTestHarness(async ({ app, pluginService }) => {
    function request(method: string) {
      return app.request(`/api/v1/plugins/canvas/rpc/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          method === "project.actions" ? { threadIds: ["thread"] } : {},
        ),
      });
    }

    await pluginService.setEnabled("canvas", true);
    expect(await (await request("access.viewer")).json()).toMatchObject({
      ok: true,
      result: { userId: "local-owner" },
    });
    await pluginService.setEnabled("canvas", false);

    const resume = createDeferredPromise<void>();
    const readManifest = manifest.readPluginManifest;

    const read = vi
      .spyOn(manifest, "readPluginManifest")
      .mockImplementationOnce(async (root) => {
        await resume.promise;

        return readManifest(root);
      });

    const wait = vi.spyOn(pluginService, "waitForPluginStartup");
    const invoke = vi.spyOn(pluginService, "invokeRpcHandler");
    const starting = pluginService.setEnabled("canvas", true);

    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalled());
      expect((await request("mode.off")).status).toBe(503);
      expect(wait).not.toHaveBeenCalled();

      expect((await request("project.actions")).status).toBe(503);
      expect(wait.mock.calls[0]?.[1].aborted).toBe(true);
      expect(invoke).not.toHaveBeenCalled();

      const actions = request("project.actions");
      await vi.waitFor(() =>
        expect(wait).toHaveBeenNthCalledWith(
          2,
          "canvas",
          expect.any(AbortSignal),
        ),
      );
      expect(invoke).not.toHaveBeenCalled();
      resume.resolve();

      const response = await actions;
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, result: [] });
      expect(invoke).toHaveBeenCalledOnce();
    } finally {
      resume.resolve();
      read.mockRestore();
      await starting;
    }
  });
});
