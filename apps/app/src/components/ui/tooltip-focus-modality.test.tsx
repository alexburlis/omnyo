// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { HOVER_DELAY_MS } from "@omnyo/shared-ui/motion";
import { afterEach, describe, expect, it, vi } from "vitest";

function renderTooltip(onFocus?: () => void) {
  return render(
    <TooltipProvider delayDuration={0}>
      <Tooltip>
        <TooltipTrigger onFocus={onFocus}>Open usage</TooltipTrigger>
        <TooltipContent>Provider usage</TooltipContent>
      </Tooltip>
    </TooltipProvider>,
  );
}

function tooltipLabels(): string[] {
  return screen
    .queryAllByRole("tooltip", { hidden: true })
    .map((node) => node.textContent?.trim() ?? "");
}

afterEach(cleanup);

describe("tooltip focus modality", () => {
  it("hides the portaled tooltip when its trigger has no visible layout", async () => {
    renderTooltip();
    const trigger = screen.getByRole("button", { name: "Open usage" });

    fireEvent.keyDown(document.body, { key: "Tab" });
    fireEvent.focus(trigger);

    await waitFor(() => {
      const tooltip = screen.getByRole("tooltip", { hidden: true });
      expect(
        tooltip.closest<HTMLElement>("[data-radix-popper-content-wrapper]")
          ?.style.visibility,
      ).toBe("hidden");
    });
  });

  it("stays closed when focus arrives after pointer input", () => {
    renderTooltip();
    const trigger = screen.getByRole("button", { name: "Open usage" });

    fireEvent.pointerDown(trigger, { pointerType: "touch" });
    fireEvent.pointerUp(trigger, { pointerType: "touch" });
    fireEvent.focus(trigger);

    expect(tooltipLabels()).toEqual([]);
  });

  it("stays closed when an overlay restores focus after a pointer dismissal", () => {
    renderTooltip();
    const trigger = screen.getByRole("button", { name: "Open usage" });

    fireEvent.pointerDown(document.body, { pointerType: "touch" });
    fireEvent.pointerUp(document.body, { pointerType: "touch" });
    trigger.focus();
    fireEvent.focus(trigger);

    expect(tooltipLabels()).toEqual([]);
  });

  it("opens when focus arrives after keyboard input", () => {
    renderTooltip();
    const trigger = screen.getByRole("button", { name: "Open usage" });

    fireEvent.keyDown(document.body, { key: "Tab" });
    fireEvent.focus(trigger);

    expect(tooltipLabels()).toEqual(["Provider usage"]);
  });

  it("opens on pointer hover regardless of the last input modality", async () => {
    renderTooltip();
    const trigger = screen.getByRole("button", { name: "Open usage" });

    fireEvent.pointerDown(document.body, { pointerType: "mouse" });
    fireEvent.pointerMove(trigger, { pointerType: "mouse" });

    await waitFor(() => {
      expect(tooltipLabels()).toEqual(["Provider usage"]);
    });
  });

  it("still runs a caller-supplied focus handler", () => {
    const onFocus = vi.fn();
    renderTooltip(onFocus);
    const trigger = screen.getByRole("button", { name: "Open usage" });

    fireEvent.pointerDown(trigger, { pointerType: "touch" });
    fireEvent.pointerUp(trigger, { pointerType: "touch" });
    fireEvent.focus(trigger);

    expect(onFocus).toHaveBeenCalledOnce();
  });
});

it("waits for tooltip hover intent and skips the wait briefly after closing", () => {
  vi.useFakeTimers();

  try {
    render(
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger>First</TooltipTrigger>
          <TooltipContent>First details</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger>Second</TooltipTrigger>
          <TooltipContent>Second details</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );

    const first = screen.getByRole("button", { name: "First" });
    const second = screen.getByRole("button", { name: "Second" });

    fireEvent.pointerMove(first, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(HOVER_DELAY_MS.tooltip - 1));
    expect(first.getAttribute("data-state")).toBe("closed");
    act(() => vi.advanceTimersByTime(1));
    expect(first.getAttribute("data-state")).toBe("delayed-open");

    fireEvent.pointerLeave(first, { pointerType: "mouse" });
    fireEvent.pointerMove(document, {
      clientX: 500,
      clientY: 500,
      pointerType: "mouse",
    });
    act(() => vi.advanceTimersByTime(HOVER_DELAY_MS.tooltipSkip - 1));
    fireEvent.pointerMove(second, { pointerType: "mouse" });
    expect(second.getAttribute("data-state")).toBe("instant-open");

    fireEvent.pointerLeave(second, { pointerType: "mouse" });
    fireEvent.pointerMove(document, {
      clientX: 500,
      clientY: 500,
      pointerType: "mouse",
    });
    act(() => vi.advanceTimersByTime(HOVER_DELAY_MS.tooltipSkip));
    fireEvent.pointerMove(first, { pointerType: "mouse" });
    expect(first.getAttribute("data-state")).toBe("closed");
  } finally {
    vi.useRealTimers();
  }
});
