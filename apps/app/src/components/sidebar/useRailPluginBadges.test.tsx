// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useContext, useEffect, useState } from "react";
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

it("keeps stateful hooks inside experimental_useBadge working across re-renders with the same panel", async () => {
  let latestCalls = 0;

  function useStatefulBadge() {
    latestCalls++;
    const [count, setCount] = useState(1);

    useEffect(() => {
      setCount(2);
    }, [count]);

    return { count, label: `count:${count}` };
  }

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
          experimental_useBadge: useStatefulBadge,
        },
      ],
    }),
  );

  const panel = getPluginSlotSnapshot().navPanels[0];

  const chrome = {
    pluginId: panel.pluginId,
    id: panel.id,
    path: panel.path,
    title: panel.title,
    icon: panel.icon,
  };

  function ReRenderHarness({
    entries,
    tick,
  }: {
    entries: Parameters<typeof useRailPluginBadges>[0];
    tick: number;
  }) {
    const { badges, observers } = useRailPluginBadges(entries);

    return (
      <>
        {observers}
        <output>
          {tick}:{badges.get("tool/page")?.label ?? "none"}
        </output>
      </>
    );
  }

  const { rerender } = render(
    <ReRenderHarness entries={[{ panel, chrome }]} tick={0} />,
  );

  await screen.findByText("0:count:2");
  const callsAfterMount = latestCalls;

  rerender(<ReRenderHarness entries={[{ panel, chrome }]} tick={1} />);
  await screen.findByText("1:count:2");

  rerender(<ReRenderHarness entries={[{ panel, chrome }]} tick={2} />);
  await screen.findByText("2:count:2");

  expect(latestCalls).toBeGreaterThan(callsAfterMount);
});
