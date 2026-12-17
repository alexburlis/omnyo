// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { preloadPluginsRouteModules } from "@/lib/route-intent-preload";
import { LazyPluginDetailPaneView } from "./ToolsViewSplits";

const loads = vi.hoisted(() => ({ details: vi.fn(), settings: vi.fn() }));

vi.mock("@/components/tools/PluginDetail", async (original) => {
  loads.details();

  return original();
});

vi.mock("@/components/plugin/PluginSettings", async (original) => {
  loads.settings();

  return original();
});

it("loads plugin details and configuration only on detail intent", async () => {
  await preloadPluginsRouteModules();
  expect(loads.details).not.toHaveBeenCalled();
  expect(loads.settings).not.toHaveBeenCalled();

  await LazyPluginDetailPaneView.preload();
  expect(loads.details).toHaveBeenCalledOnce();
  expect(loads.settings).toHaveBeenCalledOnce();
});
