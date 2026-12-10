// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  makeThreadListEntry,
  makeThreadWorkSummary,
} from "@omnyo/test-helpers/domain-fixtures";
import type { PaneTab } from "@/lib/split-layout";
import { PaneContext, type PaneContextValue } from "./PaneContext";
import {
  PaneTabStrip,
  partitionPaneTabsForWidth,
  resolveMostUrgentTabTone,
} from "./PaneTabStrip";

import type { ThreadListEntry } from "@omnyo/domain";

const threadsState = vi.hoisted(() => ({
  threads: [] as ThreadListEntry[],
}));

threadsState.threads = [
  makeThreadListEntry({
    id: "thr-active",
    title: "Active chat",
    titleFallback: "Active chat",
  }),
  makeThreadListEntry({
    id: "thr-running",
    title: "Background run",
    titleFallback: "Background run",
    work: makeThreadWorkSummary({
      primary: { ...makeThreadWorkSummary().primary, label: "working" },
    }),
  }),
  makeThreadListEntry({
    id: "thr-needs",
    title: "Needs input",
    titleFallback: "Needs input",
    work: makeThreadWorkSummary({
      primary: { ...makeThreadWorkSummary().primary, label: "needs-you" },
    }),
  }),
  makeThreadListEntry({
    id: "thr-failed",
    title: "Failed build",
    titleFallback: "Failed build",
    work: makeThreadWorkSummary({
      primary: { ...makeThreadWorkSummary().primary, label: "failed" },
    }),
  }),
];

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigationThreadSelection: (
    select: (threads: typeof threadsState.threads) => unknown,
  ) => ({
    data: select(threadsState.threads),
  }),
}));

vi.mock("@/lib/plugin-nav-panel-chrome", () => ({
  usePluginNavPanelChrome: () => [],
}));

vi.mock("@/components/thread/ThreadTitleMentions", () => ({
  useResolveThreadTitle: () => (title: string) => title,
}));

vi.mock("@/lib/omnyo-desktop", () => ({
  MACOS_APP_REGION_NO_DRAG_CLASS: "[app-region:no-drag]",
}));

afterEach(() => {
  cleanup();
});

function makeThreadTab(tabId: string, threadId: string): PaneTab {
  return {
    tabId,
    content: { kind: "thread", projectId: "proj-1", threadId },
  };
}

function renderStrip(
  tabs: readonly PaneTab[],
  activeTabId: string,
  measuredWidthOverride: number,
  overrides: Partial<PaneContextValue> = {},
) {
  const value: PaneContextValue = {
    paneId: "pane-1",
    tabs,
    activeTabId,
    paneCount: 1,
    isLastPane: true,
    isFocused: true,
    isSplitPane: false,
    isMaximized: false,
    isRightPanelOpen: false,
    onToggleRightPanel: null,
    secondaryPanelHost: null,
    reservesWindowPanelToggle: false,
    onRequestClose: null,
    onToggleMaximize: undefined,
    onMoveToSide: undefined,
    onSelectTab: vi.fn(),
    onCloseTab: vi.fn(),
    onCloseOtherTabs: vi.fn(),
    onNewTab: vi.fn(),
    onSplitRight: vi.fn(),
    canSplitRight: true,
    isBoundedPane: false,
    isTopRow: true,
    ownsWindowTopLeft: true,
    navigateInPane: vi.fn(),
    ...overrides,
  };

  return {
    value,
    ...render(
      <PaneContext.Provider value={value}>
        <PaneTabStrip measuredWidthOverride={measuredWidthOverride} />
      </PaneContext.Provider>,
    ),
  };
}

describe("PaneTabStrip", () => {
  it("folds trailing inactive tabs into +N overflow while keeping the active tab natural width", () => {
    const tabs: PaneTab[] = [
      makeThreadTab("tab-1", "thr-active"),
      makeThreadTab("tab-2", "thr-running"),
      makeThreadTab("tab-3", "thr-needs"),
      makeThreadTab("tab-4", "thr-failed"),
    ];

    const partitioned = partitionPaneTabsForWidth({
      tabs,
      activeTabId: "tab-3",
      containerWidth: 270,
      activeNaturalWidth: 110,
    });

    expect(partitioned.visibleTabs.map((t) => t.tabId)).toEqual([
      "tab-1",
      "tab-3",
    ]);
    expect(partitioned.hiddenTabs.map((t) => t.tabId)).toEqual([
      "tab-2",
      "tab-4",
    ]);
  });

  it("prioritizes overflow urgency dot severity as failed > needs > running", () => {
    expect(resolveMostUrgentTabTone(["running", "needs", "failed"])).toBe(
      "failed",
    );
    expect(resolveMostUrgentTabTone(["running", "needs"])).toBe("needs");
    expect(resolveMostUrgentTabTone(["running", null])).toBe("running");
    expect(resolveMostUrgentTabTone([null])).toBeNull();
  });

  it("renders overflow chip with highest hidden urgency dot and opens hidden tabs menu", () => {
    const tabs: PaneTab[] = [
      makeThreadTab("tab-1", "thr-active"),
      makeThreadTab("tab-2", "thr-running"),
      makeThreadTab("tab-3", "thr-needs"),
      makeThreadTab("tab-4", "thr-failed"),
    ];

    const { value } = renderStrip(tabs, "tab-1", 290);
    const chip = screen.getByTestId("pane-tab-overflow-chip");
    expect(chip.textContent).toContain("+2");
    expect(chip.getAttribute("data-urgent-dot")).toBe("failed");

    fireEvent.click(chip);

    const failedMenuItem = screen.getByRole("menuitem", {
      name: /Failed build/,
    });

    fireEvent.click(failedMenuItem);
    expect(value.onSelectTab).toHaveBeenCalledWith("tab-4");
  });

  it("closes tabs on middle click without selecting them", () => {
    const tabs: PaneTab[] = [
      makeThreadTab("tab-1", "thr-active"),
      makeThreadTab("tab-2", "thr-running"),
    ];

    const { value } = renderStrip(tabs, "tab-1", 500);
    const secondTab = screen.getByRole("tab", { name: /Background run/ });
    fireEvent.mouseDown(secondTab, { button: 1 });
    fireEvent(
      secondTab.parentElement!,
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    expect(value.onCloseTab).toHaveBeenCalledWith("tab-2");
    expect(value.onSelectTab).not.toHaveBeenCalled();
  });
});
