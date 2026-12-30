// @vitest-environment jsdom
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it } from "vitest";
import { ThreadBackgroundCommandsCard } from "@/components/promptbox/banner/ThreadBackgroundCommandsCard";
import {
  ChildThreadBannerContext,
  useComposerChildThreads,
} from "@/components/promptbox/child-thread-activity";
import { ComposerChromeProvider } from "@/components/promptbox/chrome/composer-chrome-registry";
import { ComposerUnifiedStrip } from "@/components/promptbox/chrome/ComposerUnifiedStrip";
import {
  removePluginSlotRegistrations,
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { backgroundCommandRow } from "@/test/fixtures/thread-timeline-rows";
import { ComposerBannersSlot } from "./PluginComposerBanners";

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

const scope = { kind: "thread", threadId: "parent" } as const;

const child = {
  id: "run",
  title: "Execute: Check changes",
  href: "/threads/run",
  hasPendingInteraction: false,
  displayStatus: "active",
} as const;

const run = {
  kind: "running",
  threadId: child.id,
  title: "Check changes",
  message: null,
  createdAt: "2026-01-01T00:00:00Z",
};

function Composer({ mixed = false }: { mixed?: boolean }) {
  const { childThreads, setBannerRows } = useComposerChildThreads(
    mixed
      ? [child, { ...child, id: "other", href: "/threads/other" }]
      : [child],
  );

  return (
    <MemoryRouter>
      <ChildThreadBannerContext.Provider value={setBannerRows}>
        <ComposerChromeProvider>
          <ComposerUnifiedStrip showPanelsSlot={false} />
          <ThreadBackgroundCommandsCard
            commands={
              mixed
                ? [
                    backgroundCommandRow({
                      description: "Run tests",
                      status: "pending",
                      taskStatus: "running",
                    }),
                  ]
                : []
            }
            childThreads={childThreads}
            isExpanded={false}
            onToggle={() => {}}
          />
          <ComposerBannersSlot
            placement="adjacent"
            view={{
              scope,
              layout: "expanded",
              draft: { text: "", isEmpty: true, attachmentCount: 0 },
              run: { isRunning: false, isSubmitting: false },
            }}
          />
        </ComposerChromeProvider>
      </ChildThreadBannerContext.Provider>
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
});

async function enablePursue() {
  const { composerCustomizations } = await loadPluginApp(loadRuns);
  act(() =>
    setPluginSlotRegistrations(
      "pursue",
      makePluginRegistrationSet({ composerCustomizations }),
    ),
  );
}

it("keeps Open run and restores the child summary when Pursue is disabled", async () => {
  const slot = renderSlot(
    { component: Composer },
    {},
    {
      composer: { scope },
      rpc: { pursue_plan_runs: () => ({ runs: [run] }) },
    },
  );

  const summary = /Running 1 child thread.*Execute: Check changes/;

  expect(screen.getByRole("button", { name: summary })).toBeTruthy();
  await enablePursue();
  fireEvent.click(await screen.findByText("Open run"));
  expect(slot.navigateCalls).toEqual([
    { method: "toThread", threadId: child.id },
  ]);
  expect(screen.queryByRole("button", { name: summary })).toBeNull();

  act(() => removePluginSlotRegistrations("pursue"));
  expect(screen.queryByText("Open run")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: summary }));
  expect(screen.getByRole("link").getAttribute("href")).toBe(child.href);
});

it("keeps same-title siblings and commands visible as the run list changes", async () => {
  await enablePursue();
  let runs = [run];

  const slot = renderSlot(
    { component: Composer },
    { mixed: true },
    {
      composer: { scope },
      rpc: { pursue_plan_runs: () => ({ runs }) },
    },
  );

  await screen.findByText("Open run");
  fireEvent.click(
    screen.getByRole("button", { name: /Running 1 child thread.*1 command/ }),
  );
  expect(screen.getByRole("link").getAttribute("href")).toBe("/threads/other");
  expect(screen.getByText("Run tests")).toBeTruthy();

  runs = [];
  await slot.emitRealtime("pursue-plan-runs-changed", {
    sourceThreadId: scope.threadId,
  });
  expect(screen.queryByText("Open run")).toBeNull();
  expect(
    screen.getByRole("button", { name: /Running 2 child threads.*1 command/ }),
  ).toBeTruthy();
});
