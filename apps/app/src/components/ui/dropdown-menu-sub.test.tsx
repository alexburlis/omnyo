// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@omnyo/shared-ui/dropdown-menu";

afterEach(cleanup);

function Menu({
  isCompact,
  onMove,
  onOpenChange,
}: {
  isCompact: boolean;
  onMove?: () => void;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <CompactViewportOverrideProvider isCompactViewport={isCompact}>
      <DropdownMenu open onOpenChange={onOpenChange}>
        <DropdownMenuContent mobileTitle="Actions">
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Move to project</DropdownMenuSubTrigger>
            <DropdownMenuSubContent aria-label="Projects">
              <DropdownMenuItem
                aria-label="omnyo"
                aria-current="true"
                onSelect={onMove}
              >
                Project icon
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>
    </CompactViewportOverrideProvider>
  );
}

it("opens a submenu in place on a phone and closes the sheet on a choice", async () => {
  const onMove = vi.fn();
  const onOpenChange = vi.fn();
  render(<Menu isCompact onMove={onMove} onOpenChange={onOpenChange} />);

  const trigger = await screen.findByRole("menuitem", {
    name: "Move to project",
  });

  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Project icon")).toBeNull();

  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(onOpenChange).not.toHaveBeenCalled();

  expect(screen.getByRole("group", { name: "Projects" })).toBeTruthy();
  const choice = screen.getByRole("menuitem", { name: "omnyo" });
  expect(choice.getAttribute("aria-current")).toBe("true");
  fireEvent.click(choice);
  expect(onMove).toHaveBeenCalledOnce();
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it("draws a desktop submenu outside its parent, which would clip it", async () => {
  render(<Menu isCompact={false} />);

  fireEvent.keyDown(
    await screen.findByRole("menuitem", { name: "Move to project" }),
    { key: "ArrowRight" },
  );

  const item = await screen.findByRole("menuitem", { name: "omnyo" });

  expect(
    item.closest('[role="menu"]')?.parentElement?.closest('[role="menu"]'),
  ).toBeNull();
});
