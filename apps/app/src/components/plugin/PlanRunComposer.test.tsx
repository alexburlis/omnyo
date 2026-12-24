// @vitest-environment jsdom
import { loadPluginApp } from "@omnyo/plugin-sdk/testing/app";
import { expect, it } from "vitest";

const [loadRuns] = Object.values(
  import.meta.glob<{ default: unknown }>(
    "../../../../../standalone-plugins/pursue/app.tsx",
  ),
);

it("registers the saved plan banner without a second goal card or dialog", async () => {
  const app = await loadPluginApp(loadRuns);

  const banners = app.composerCustomizations.flatMap(
    (entry) => entry.banners ?? [],
  );

  expect(banners.map((entry) => entry.id)).toEqual(["plan-runs"]);
  expect(banners[0]?.experimental_placement).toBe("adjacent-to-composer");
  expect(app.appOverlays).toHaveLength(0);
});
