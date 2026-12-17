// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  NavBadgeMark,
  NavStrip,
  NavStripItem,
} from "@omnyo/shared-ui/nav-strip";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";

afterEach(cleanup);

const APPS = ["Chats", "Bots", "Work"];

function Strip({
  initial = "Chats",
  onSelect,
}: {
  initial?: string | null;
  onSelect?: (app: string) => void;
}) {
  const [selected, setSelected] = useState(initial);

  return (
    <TooltipProvider>
      <NavStrip label="Apps">
        {APPS.map((app) => (
          <NavStripItem
            key={app}
            icon={null}
            label={app}
            selected={app === selected}
            onClick={() => {
              setSelected(app);
              onSelect?.(app);
            }}
          />
        ))}
      </NavStrip>
    </TooltipProvider>
  );
}

function tab(name: string) {
  return screen.getByRole("tab", { name });
}

it("moves focus with the arrow keys without opening what it passes", () => {
  const onSelect = vi.fn();
  render(<Strip onSelect={onSelect} />);
  tab("Chats").focus();

  fireEvent.keyDown(tab("Chats"), { key: "ArrowRight" });
  expect(document.activeElement).toBe(tab("Bots"));
  fireEvent.keyDown(tab("Bots"), { key: "End" });
  expect(document.activeElement).toBe(tab("Work"));
  fireEvent.keyDown(tab("Work"), { key: "ArrowRight" });
  expect(document.activeElement).toBe(tab("Chats"));
  expect(onSelect).not.toHaveBeenCalled();
});

it("raises only the selected place and makes it the one tab stop", () => {
  const { container } = render(<Strip />);
  fireEvent.click(tab("Work"));

  expect(
    container.querySelectorAll('[data-slot="nav-strip-thumb"]'),
  ).toHaveLength(1);
  expect(tab("Work").getAttribute("aria-selected")).toBe("true");
  expect(APPS.map((app) => tab(app).tabIndex)).toEqual([-1, -1, 0]);
});

it("stays reachable by keyboard while nothing is selected", () => {
  render(<Strip initial={null} />);

  expect(APPS.map((app) => tab(app).tabIndex)).toEqual([0, 0, 0]);
});

it("keeps keyboard focus on a place when it opens", () => {
  render(<Strip />);
  tab("Work").focus();
  fireEvent.click(tab("Work"));

  expect(tab("Work").getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(tab("Work"));
});

it("caps a badge's count and colors it by tone", () => {
  render(
    <>
      <NavBadgeMark badge={{ count: 120 }} />
      <NavBadgeMark badge={{ count: 3, tone: "failed" }} />
      <NavBadgeMark badge={{ count: 5, tone: "neutral" }} />
    </>,
  );

  expect(screen.getByText("99+").className).toContain("bg-attention");
  expect(screen.getByText("3").className).toContain("bg-destructive");
  expect(screen.getByText("5").className).toContain("bg-(--chrome-foreground)");
});
