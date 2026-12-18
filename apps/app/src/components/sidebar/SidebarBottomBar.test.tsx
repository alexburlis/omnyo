// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SidebarBottomActions, SidebarBottomBar } from "./SidebarBottomBar";

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  dispatch: vi.fn(),
}));

vi.mock("@/components/commands/AppCommandProvider", () => ({
  useAppCommandRunner: () => ({ dispatch: mocks.dispatch }),
}));

vi.mock("@/components/ui/sidebar.js", () => ({
  useCloseMobileSidebar: () => mocks.close,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SidebarBottomBar", () => {
  it("puts what to do next above where to go", () => {
    render(
      <SidebarBottomBar actions={<button type="button">Action</button>}>
        <nav aria-label="Tabs" />
      </SidebarBottomBar>,
    );

    expect(
      screen
        .getByRole("button", { name: "Action" })
        .compareDocumentPosition(
          screen.getByRole("navigation", { name: "Tabs" }),
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("closes the drawer and opens search, and starts a chat", () => {
    const onNewChat = vi.fn();
    render(<SidebarBottomActions onNewChat={onNewChat} />);

    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.dispatch).toHaveBeenCalledWith("thread.search", null);

    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(onNewChat).toHaveBeenCalledOnce();
  });

  it("gives Search the whole row where no chat can start", () => {
    render(<SidebarBottomActions />);

    expect(screen.getByRole("button").textContent).toBe("Search");
    expect(screen.queryByRole("button", { name: "New chat" })).toBeNull();
  });
});
