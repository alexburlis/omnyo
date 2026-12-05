// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@omnyo/shared-ui/dropdown-menu";

afterEach(cleanup);

describe("DropdownMenuRadioGroup on compact viewports (ENG-09)", () => {
  it("renders accessible menuitemradio buttons, reflects the selected value, and handles selection", async () => {
    const onValueChange = vi.fn();
    const onSelectAsk = vi.fn();
    const onSelectFull = vi.fn((event: Event) => event.preventDefault());
    const onOpenChange = vi.fn();

    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <DropdownMenu open onOpenChange={onOpenChange}>
          <DropdownMenuContent mobileTitle="Approval policy">
            <DropdownMenuRadioGroup value="auto" onValueChange={onValueChange}>
              <DropdownMenuRadioItem value="ask" onSelect={onSelectAsk}>
                Ask every time
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="auto">
                Auto-approve safe tools
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="full" onSelect={onSelectFull}>
                Full access
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="locked" disabled>
                Locked option
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </CompactViewportOverrideProvider>,
    );

    const radios = await screen.findAllByRole("menuitemradio");
    expect(radios).toHaveLength(4);

    const ask = screen.getByRole("menuitemradio", { name: "Ask every time" });

    const auto = screen.getByRole("menuitemradio", {
      name: "Auto-approve safe tools",
    });

    const full = screen.getByRole("menuitemradio", { name: "Full access" });
    const locked = screen.getByRole("menuitemradio", { name: "Locked option" });

    expect(auto.getAttribute("aria-checked")).toBe("true");
    expect(ask.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(locked);
    expect(onValueChange).not.toHaveBeenCalled();

    fireEvent.click(full);
    expect(onSelectFull).toHaveBeenCalledOnce();
    expect(onValueChange).toHaveBeenCalledWith("full");
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.click(ask);
    expect(onSelectAsk).toHaveBeenCalledOnce();
    expect(onValueChange).toHaveBeenCalledWith("ask");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
