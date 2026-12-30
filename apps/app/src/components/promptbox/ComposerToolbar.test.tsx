// @vitest-environment jsdom
import { Provider } from "jotai";
import { arrangement } from "./composer-layout";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  act,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ComposerToolbar,
  ComposerControl,
  ComposerLane,
} from "./ComposerToolbar";
import { ComposerRailExtras } from "./ComposerRailExtras";
import { ThreadContextWindowIndicator } from "../thread/timeline/ThreadContextWindowIndicator";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.removeItem("omnyo.composer.unpinned");
  localStorage.removeItem("omnyo.contextPercentage");
  localStorage.removeItem("omnyo.composer.layout");
});

it("defaults secondary controls to More without changing a saved toolbar", () => {
  const tools = [
    "Terminal",
    "Fast mode",
    "Compaction",
    "Dev servers",
    "Model",
    "Permissions",
  ].map((name) => ({ name, id: name, fold: true, overflow: false }));

  const detailed = arrangement(tools, null, []);
  const compact = arrangement(tools, null, [], true);
  expect(compact.more.sort()).toEqual([
    "Compaction",
    "Dev servers",
    "Fast mode",
    "Terminal",
  ]);
  expect(compact.left).toEqual(["Model"]);
  expect(compact.right).toEqual(["Permissions"]);
  expect(arrangement(tools, detailed, [], true)).toEqual(detailed);
});

function renderToolbar(narrow = false) {
  const onClick = vi.fn();
  render(
    <Provider>
      <ComposerToolbar enabled narrow={narrow}>
        <ComposerControl name="Model">
          <button onClick={onClick} type="button">
            GPT
          </button>
        </ComposerControl>
        <ComposerControl name="Machine" fold>
          <button type="button">Computer</button>
        </ComposerControl>
        <ComposerControl name="Context" fold>
          <ThreadContextWindowIndicator
            usage={{
              usedTokens: 3200,
              modelContextWindow: 10000,
              estimated: false,
            }}
          />
        </ComposerControl>
        <ComposerRailExtras>{null}</ComposerRailExtras>
      </ComposerToolbar>
    </Provider>,
  );

  return onClick;
}

const button = (name: string) => screen.getByRole("button", { name });

it("keeps the model visible and moves machine and context into More", () => {
  renderToolbar(true);
  expect(button("GPT")).toBeTruthy();
  expect(screen.queryByText("Computer")).toBeNull();
  fireEvent.click(button("More composer controls"));
  expect(button("Computer")).toBeTruthy();
  expect(button("Context window 32% used")).toBeTruthy();
});

it("keeps a folded control mounted while its context menu is in use", () => {
  renderToolbar(true);
  fireEvent.click(button("More composer controls"));
  fireEvent.contextMenu(button("Computer"));
  const item = screen.getByRole("menuitem", { name: "Unpin Machine" });
  fireEvent.pointerDown(item, { button: 0 });
  act(() => item.focus());
  expect(button("Computer")).toBeTruthy();
  fireEvent.click(item);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(button("Pin Machine")).toBeTruthy();
});

it("runs the normal action on click and only customizes on context menu", () => {
  const click = renderToolbar();
  fireEvent.click(button("GPT"));
  expect(click).toHaveBeenCalledOnce();
  expect(screen.queryByText("Unpin Model")).toBeNull();
  fireEvent.contextMenu(button("GPT"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Unpin Model" }));
  expect(screen.queryByText("GPT")).toBeNull();
  fireEvent.click(button("More composer controls"));
  expect(button("GPT")).toBeTruthy();
  fireEvent.click(button("Pin Model"));
  expect(button("GPT")).toBeTruthy();
});

it("changes the context ring into the percentage without opening usage", () => {
  renderToolbar();
  fireEvent.contextMenu(button("Context window 32% used"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Show percentage" }));
  expect(button("Context window 32% used").textContent).toBe("32%");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("distinguishes a long touch from a tap", () => {
  vi.useFakeTimers();
  const click = renderToolbar();
  const model = button("GPT");
  const touch = new MouseEvent("pointerdown", { bubbles: true, button: 0 });
  Object.defineProperty(touch, "pointerType", { value: "touch" });
  fireEvent(model, touch);
  act(() => vi.advanceTimersByTime(550));
  expect(fireEvent.contextMenu(model)).toBe(false);
  fireEvent.pointerUp(model, { pointerType: "touch", button: 0 });
  fireEvent.click(model);
  expect(screen.getByRole("menuitem", { name: "Unpin Model" })).toBeTruthy();
  expect(click).not.toHaveBeenCalled();
});

function arranged() {
  return render(
    <Provider>
      <ComposerToolbar enabled arranged narrow={false}>
        <div data-promptbox-action-row="">
          <div data-composer-side="left">
            <ComposerLane side="left" />
          </div>
          <div data-composer-side="right">
            <ComposerLane side="right" />
          </div>
          <ComposerControl name="Add">
            <button type="button">Attach</button>
          </ComposerControl>
          <ComposerControl name="Model">
            <button type="button">Choose model</button>
          </ComposerControl>
          <ComposerControl name="Machine">
            <button type="button">Computer</button>
          </ComposerControl>
          <ComposerRailExtras>{null}</ComposerRailExtras>
        </div>
      </ComposerToolbar>
    </Provider>,
  );
}

it("moves controls between sides, hides them from More and restores them", () => {
  const view = arranged();
  fireEvent.contextMenu(button("Computer"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Move left" }));
  expect(
    button("Computer").closest('[data-composer-side="left"]'),
  ).toBeTruthy();
  fireEvent.contextMenu(button("Attach"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Hide Add" }));
  expect(screen.queryByText("Attach")).toBeNull();
  view.unmount();
  arranged();
  expect(
    button("Computer").closest('[data-composer-side="left"]'),
  ).toBeTruthy();
  fireEvent.click(button("More composer controls"));
  expect(screen.queryByText("Attach")).toBeNull();
  fireEvent.click(button("Customize toolbar…"));
  fireEvent.change(screen.getByLabelText("Placement for Add"), {
    target: { value: "more" },
  });
  fireEvent.click(button("Done"));
  fireEvent.click(button("More composer controls"));
  expect(button("Attach").closest('[role="dialog"]')).toBeTruthy();
});

it("drags before the target in DOM order and cancels on Escape", () => {
  arranged();
  const row = button("Attach").closest("[data-promptbox-action-row]")!;
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 500, 40),
  );

  for (const [name, x] of [
    ["Attach", 0],
    ["Choose model", 50],
    ["Computer", 350],
  ] as const) {
    const node = button(name).closest<HTMLElement>("[data-tool-id]")!;
    vi.spyOn(node, "getBoundingClientRect").mockReturnValue(
      new DOMRect(x, 0, 40, 40),
    );
    Object.defineProperty(node, "offsetWidth", { value: 40 });
  }

  const pointer = (type: string, x: number) =>
    fireEvent(
      button("Computer"),
      new MouseEvent(type, {
        bubbles: true,
        clientX: x,
        clientY: 20,
        button: 0,
      }),
    );

  pointer("pointerdown", 360);
  pointer("pointermove", 55);
  fireEvent.keyDown(document, { key: "Escape" });
  pointer("pointerup", 55);
  expect(
    button("Computer").closest('[data-composer-side="right"]'),
  ).toBeTruthy();
  pointer("pointerdown", 360);
  pointer("pointermove", 55);
  pointer("pointerup", 55);
  expect(row.querySelector('[data-composer-side="left"]')?.textContent).toBe(
    "AttachComputerChoose model",
  );
});

it("opens the sidebar customization panel from a control and recovers after reset", () => {
  arranged();
  fireEvent.contextMenu(button("Computer"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Customize toolbar…" }));
  const select = screen.getByLabelText("Placement for Machine");
  fireEvent.change(select, { target: { value: "hidden" } });
  expect(screen.queryByText("Computer")).toBeNull();
  fireEvent.click(button("Reset toolbar"));
  fireEvent.click(button("Done"));
  expect(
    button("Computer").closest('[data-composer-side="right"]'),
  ).toBeTruthy();
});

it("reorders in the same lane from the keyboard without losing focus", () => {
  arranged();
  const attach = button("Attach");
  attach.focus();
  fireEvent.keyDown(attach, {
    key: "ArrowRight",
    altKey: true,
    shiftKey: true,
  });
  expect(attach.closest('[data-composer-side="left"]')?.textContent).toBe(
    "Choose modelAttach",
  );
  expect(document.activeElement).toBe(attach);
});
