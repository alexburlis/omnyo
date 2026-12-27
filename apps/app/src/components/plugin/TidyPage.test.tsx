// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { expect, it, vi } from "vitest";
import { setPluginErrorReporter } from "../../lib/plugin-request-error";
import { callPluginRpc } from "../../lib/plugin-sdk-hooks";

const [loadTidy] = Object.values(
  import.meta.glob<{ default: unknown }>(
    "../../../../../standalone-plugins/tidy/app.tsx",
  ),
);

it("shows a disconnected Tidy refresh locally without reporting a terminal failure", async () => {
  const app = await loadPluginApp(loadTidy);
  const Page = app.navPanels[0]!.component;
  const report = vi.fn();

  const fetchQueue = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        result: { entries: [], omitted: 0, error: null },
      }),
    )
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce(Response.json({ ok: false }, { status: 503 }));

  function Probe() {
    const rpc = useRpc();
    useLayoutEffect(() => {
      const spy = vi
        .spyOn(rpc, "call")
        .mockImplementation(callPluginRpc.bind(null, fetchQueue, "tidy"));

      return () => spy.mockRestore();
    }, [rpc]);

    return <Page subPath="" />;
  }

  const slot = renderSlot({ component: Probe }, {});
  setPluginErrorReporter(report);

  try {
    await slot.findByText("Nothing to tidy");
    await slot.emitRealtime("tidy-changed", { revision: 2 });
    expect((await slot.findByRole("alert")).textContent).toContain(
      "Could not reach the server",
    );
    expect(slot.getByText("Nothing to tidy")).toBeTruthy();
    expect(report).not.toHaveBeenCalled();

    await slot.emitRealtime("tidy-changed", { revision: 3 });
    await slot.findByText(/HTTP 503/);
    expect(report).toHaveBeenCalledOnce();
  } finally {
    setPluginErrorReporter(undefined);
    slot.unmount();
  }
});
