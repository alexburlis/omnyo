// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useContext } from "react";
import { afterEach, expect, it } from "vitest";
import { PluginContext } from "@/components/plugin/plugin-context";
import {
  getPluginSlotSnapshot,
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { useRailPluginBadges } from "./useRailPluginBadges";

let calls = 0;

function useBadge() {
  calls++;

  return {
    count: 3,
    tone: "attention" as const,
    label: useContext(PluginContext) ?? "Missing owner",
  };
}

function Harness({ enabled }: { enabled: boolean }) {
  const entries = enabled
    ? getPluginSlotSnapshot().navPanels.map((panel) => ({
        panel,
        chrome: {
          pluginId: panel.pluginId,
          id: panel.id,
          path: panel.path,
          title: panel.title,
          icon: panel.icon,
        },
      }))
    : [];

  const { badges, observers } = useRailPluginBadges(entries);

  return (
    <>
      {observers}
      <output>{badges.get("tool/page")?.label ?? "none"}</output>
    </>
  );
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  calls = 0;
});

it("reads a destination panel under its plugin owner once and settles fresh equal objects", async () => {
  setPluginSlotRegistrations(
    "tool",
    makePluginRegistrationSet({
      navPanels: [
        {
          id: "page",
          title: "Tool",
          path: "page",
          icon: "Wrench",
          component: () => null,
          experimental_useBadge: useBadge,
        },
      ],
    }),
  );
  const { rerender } = render(<Harness enabled />);
  await screen.findByText("tool");
  expect(calls).toBeLessThan(6);
  rerender(<Harness enabled={false} />);
  await waitFor(() => expect(screen.getByText("none")).toBeTruthy());
});
