// @vitest-environment jsdom
import { Provider } from "jotai";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  act,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComposerToolbar, ComposerControl } from "./ComposerToolbar";
import { ComposerRailExtras } from "./ComposerRailExtras";
import { ThreadContextWindowIndicator } from "../thread/timeline/ThreadContextWindowIndicator";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.removeItem("omnyo.composer.unpinned");
  localStorage.removeItem("omnyo.contextPercentage");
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

it("runs the normal action on click and only customizes on context menu", () => {
  const click = renderToolbar();
  fireEvent.click(button("GPT"));
  expect(click).toHaveBeenCalledOnce();
  expect(screen.queryByText("Unpin Model")).toBeNull();
  fireEvent.contextMenu(button("GPT"));
  fireEvent.click(button("Unpin Model"));
  expect(screen.queryByText("GPT")).toBeNull();
  fireEvent.click(button("More composer controls"));
  expect(button("GPT")).toBeTruthy();
  fireEvent.click(button("Pin Model"));
  expect(button("GPT")).toBeTruthy();
});

it("changes the context ring into the percentage without opening usage", () => {
  renderToolbar();
  fireEvent.contextMenu(button("Context window 32% used"));
  fireEvent.click(button("Show percentage"));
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
  fireEvent.pointerUp(model, { pointerType: "touch", button: 0 });
  fireEvent.click(model);
  expect(button("Unpin Model")).toBeTruthy();
  expect(click).not.toHaveBeenCalled();
});
