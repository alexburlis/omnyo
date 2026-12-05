// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ContextType } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NativeMenuBridgeContext } from "@/components/ui/context-menu";
import { CompactViewportOverrideProvider } from "@/components/ui/hooks/use-compact-viewport";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getCollapsedChildActivity,
  NO_COLLAPSED_CHILD_ACTIVITY,
} from "../model/thread-activity.js";
import { makeSidebarThread, makeSidebarWork } from "../model/fixtures.js";
import type {
  PluginSidebarSplitLayout,
  PluginSidebarThreadRowStatus,
} from "@omnyo/plugin-sdk/app";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import {
  SIDEBAR_CONTROL_STATE_CLASS,
  SIDEBAR_GROUP_TEXT_CLASS,
} from "@/components/ui/sidebar-row-classes";

installTestPluginRuntime();

const { SidebarSectionRow } = await import("./SidebarSectionRow.js");

type SectionRowProps = Parameters<typeof SidebarSectionRow>[0];

function renderSectionRow(
  props: Partial<SectionRowProps>,
  options: {
    splitLayout?: PluginSidebarSplitLayout;
    rowStatuses?: Record<string, PluginSidebarThreadRowStatus>;
  } = {},
) {
  return renderSlot(
    { component: SidebarSectionRow },
    {
      name: "Nested work",
      label: "Nested work",
      depth: 1,
      activity: NO_COLLAPSED_CHILD_ACTIVITY,
      isCollapsed: false,
      onToggleCollapsed: vi.fn(),
      ...props,
    },
    {
      sidebarSplitLayout: options.splitLayout,
      sidebarRowStatuses: options.rowStatuses ?? {},
    },
  );
}

afterEach(() => {
  cleanup();
});

describe("SidebarSectionRow", () => {
  it("renders the section name before the disclosure without a sidebar icon", () => {
    const result = renderSectionRow({});

    const disclosure = screen.getByRole("button", {
      name: "Collapse Nested work section",
    });

    const icon = result.container.querySelector('[data-icon="ListView"]');
    const label = screen.getByText("Nested work");
    const row = label.parentElement?.parentElement as HTMLElement | null;

    expect(icon).toBeNull();
    expect(
      label.compareDocumentPosition(disclosure) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(row?.style.paddingLeft).toBe("28px");
    expect(row?.classList.contains(SIDEBAR_GROUP_TEXT_CLASS)).toBe(true);

    for (const token of SIDEBAR_CONTROL_STATE_CLASS.split(" ")) {
      expect(disclosure.classList.contains(token)).toBe(true);
    }

    expect(disclosure.classList.contains("hover:bg-sidebar-accent")).toBe(
      false,
    );
  });

  it("rolls hidden split threads up to the collapsed section row", () => {
    renderSectionRow(
      {
        name: "Build",
        label: "Work / Build",
        activity: getCollapsedChildActivity([
          makeSidebarThread({
            id: "thread-input",
            experimental_work: {
              ...makeSidebarWork("needs-you"),
              activity: [],
            },
          }),
          makeSidebarThread({
            id: "thread-one",
            experimental_work: makeSidebarWork("working"),
          }),
        ]),
        collapsedThreads: [{ id: "thread-one" }, { id: "thread-two" }],
        isCollapsed: true,
      },
      {
        splitLayout: {
          panes: [
            {
              paneId: "pane-first-thread",
              rect: { x: 0, y: 0, width: 0.34, height: 1 },
              threadId: "thread-one",
              isFocused: false,
            },
            {
              paneId: "pane-compose",
              rect: { x: 0.34, y: 0, width: 0.33, height: 1 },
              threadId: null,
              isFocused: false,
            },
            {
              paneId: "pane-second-thread",
              rect: { x: 0.67, y: 0, width: 0.33, height: 1 },
              threadId: "thread-two",
              isFocused: true,
            },
          ],
        },
      },
    );

    const splitMaps = screen.getAllByRole("img", {
      name: "Work / Build — contains a thread open in split",
    });

    const splitMap = splitMaps[0];

    if (!splitMap) {
      throw new Error("Expected a collapsed split mini-map");
    }

    const slots = splitMap.querySelectorAll("rect");

    expect(splitMap.classList.contains("animate-shine-icon")).toBe(true);
    expect(slots).toHaveLength(3);
    expect(slots[0]?.getAttribute("class")).toContain("fill-muted-foreground");
    expect(slots[1]?.getAttribute("class")).toContain("fill-none");
    expect(slots[2]?.getAttribute("class")).toContain("fill-primary");
    expect(document.querySelector("[data-thread-status-glyph]")).toBeNull();
  });

  it("rolls a hidden plugin status up to the collapsed section row", () => {
    renderSectionRow(
      {
        name: "Building",
        label: "Work / Building",
        collapsedThreads: [{ id: "thread-one" }],
        isCollapsed: true,
      },
      {
        rowStatuses: {
          "thread-one": {
            icon: "AiContentGenerator01",
            label: "Plugin improving draft",
            tone: "running",
          },
        },
      },
    );

    expect(
      document
        .querySelector("[data-thread-status-glyph]")
        ?.getAttribute("data-row-status"),
    ).toBe("Plugin improving draft");
  });

  it("does not roll a plugin status up while the section is expanded", () => {
    renderSectionRow(
      {
        name: "Building",
        label: "Work / Building",
        collapsedThreads: [{ id: "thread-one" }],
        isCollapsed: false,
      },
      {
        rowStatuses: {
          "thread-one": {
            icon: "AiContentGenerator01",
            label: "Plugin improving draft",
            tone: "running",
          },
        },
      },
    );

    expect(document.querySelector("[data-thread-status-glyph]")).toBeNull();
  });
});

it("collects actual section row context actions using the context surface", async () => {
  type Bridge = NonNullable<ContextType<typeof NativeMenuBridgeContext>>;

  const onRename = vi.fn();
  const reportError = vi.fn();

  const show = vi.fn<Bridge["show"]>(async ({ items }) => {
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "item", label: "Rename" }),
        expect.objectContaining({ type: "item", label: "Remove" }),
      ]),
    );

    return (
      items.find((item) => item.type === "item" && item.label === "Rename")
        ?.id ?? null
    );
  });

  renderSlot(
    {
      component: () => (
        <TooltipProvider>
          <NativeMenuBridgeContext.Provider
            value={{ show, reportError, navigate: vi.fn() }}
          >
            <CompactViewportOverrideProvider isCompactViewport={false}>
              <SidebarSectionRow
                name="Native section"
                label="Native section"
                depth={0}
                activity={NO_COLLAPSED_CHILD_ACTIVITY}
                isCollapsed={false}
                onToggleCollapsed={() => {}}
                onRename={onRename}
                onRemove={() => {}}
              />
            </CompactViewportOverrideProvider>
          </NativeMenuBridgeContext.Provider>
        </TooltipProvider>
      ),
    },
    {},
  );
  fireEvent.contextMenu(screen.getByText("Native section"));
  await waitFor(() => expect(onRename).toHaveBeenCalledOnce());
  expect(show).toHaveBeenCalledOnce();
  expect(reportError).not.toHaveBeenCalled();
  expect(screen.queryByRole("menu")).toBeNull();
});
