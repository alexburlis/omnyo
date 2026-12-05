// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ContextType } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { NativeMenuBridgeContext } from "@/components/ui/context-menu";
import { CompactViewportOverrideProvider } from "@/components/ui/hooks/use-compact-viewport";
import { ProjectActionsContextMenu } from "./ProjectActionsMenu";

afterEach(cleanup);

it("routes the real project menu's asChild settings link through the bridge", async () => {
  type Bridge = NonNullable<ContextType<typeof NativeMenuBridgeContext>>;

  const navigate = vi.fn();
  const reportError = vi.fn();

  const show = vi.fn<Bridge["show"]>(async ({ items }) => {
    return (
      items.find(
        (item) => item.type === "item" && item.label === "Project settings",
      )?.id ?? null
    );
  });

  render(
    <NativeMenuBridgeContext.Provider value={{ show, navigate, reportError }}>
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ProjectActionsContextMenu
          project={{
            id: "project",
            name: "Project",
            href: "/projects/project",
            settingsHref: "/settings/projects/project",
            isPersonal: false,
            threads: [],
            shelvedThreads: [],
          }}
          onRename={() => {}}
          onRemove={() => {}}
        >
          <button type="button">Project row</button>
        </ProjectActionsContextMenu>
      </CompactViewportOverrideProvider>
    </NativeMenuBridgeContext.Provider>,
  );
  fireEvent.contextMenu(screen.getByRole("button", { name: "Project row" }));
  await waitFor(() =>
    expect(navigate).toHaveBeenCalledWith("/settings/projects/project"),
  );
  expect(show).toHaveBeenCalledOnce();
  expect(reportError).not.toHaveBeenCalled();
  expect(screen.queryByRole("menu")).toBeNull();
});
