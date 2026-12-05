// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ContextType } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import { NativeMenuBridgeContext } from "@/components/ui/context-menu";
import { CompactViewportOverrideProvider } from "@/components/ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarRenameProvider } from "../rows/SidebarInlineRename";
import { NO_COLLAPSED_CHILD_ACTIVITY } from "../model/thread-activity";
import { ChatGroupRow } from "./ChatGroupRow";

installTestPluginRuntime();

afterEach(cleanup);

it("collects the actual chat-group row and ungroups its chats", async () => {
  type Bridge = NonNullable<ContextType<typeof NativeMenuBridgeContext>>;

  const reportError = vi.fn();

  const show = vi.fn<Bridge["show"]>(async ({ items }) => {
    expect(items).toEqual([
      expect.objectContaining({ type: "item", label: "Rename" }),
      expect.objectContaining({ type: "item", label: "Ungroup" }),
    ]);

    return (
      items.find((item) => item.type === "item" && item.label === "Ungroup")
        ?.id ?? null
    );
  });

  const slot = renderSlot(
    {
      component: () => (
        <TooltipProvider>
          <NativeMenuBridgeContext.Provider
            value={{ show, reportError, navigate: vi.fn() }}
          >
            <CompactViewportOverrideProvider isCompactViewport={false}>
              <SidebarRenameProvider>
                <ChatGroupRow
                  group={{
                    id: "group_native",
                    projectId: "proj_test",
                    name: "Native group",
                    items: [],
                    memberCount: 2,
                    activity: NO_COLLAPSED_CHILD_ACTIVITY,
                  }}
                  depth={0}
                  isCollapsed={false}
                  onToggleCollapsed={() => {}}
                />
              </SidebarRenameProvider>
            </CompactViewportOverrideProvider>
          </NativeMenuBridgeContext.Provider>
        </TooltipProvider>
      ),
    },
    {},
  );

  fireEvent.contextMenu(screen.getByText("Native group"));
  await waitFor(() =>
    expect(slot.experimental_threadGroupActionCalls).toContainEqual({
      action: "ungroup",
      groupId: "group_native",
    }),
  );
  expect(show).toHaveBeenCalledOnce();
  expect(reportError).not.toHaveBeenCalled();
  expect(screen.queryByRole("menu")).toBeNull();
});
