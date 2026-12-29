// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { GitDiffToolbar } from "./GitDiffToolbar";

afterEach(cleanup);

function renderToolbar(
  isStatsLoading: boolean,
  onDisplayModeChange = (_mode: "unified" | "split") => {},
) {
  return render(
    <TooltipProvider delayDuration={0}>
      <GitDiffToolbar
        selectionValue="working-tree"
        selectionOptions={[{ value: "working-tree", label: "All changes" }]}
        onSelectionChange={() => undefined}
        isSelectorDisabled={isStatsLoading}
        stats={{ filesCount: 0, insertions: 0, deletions: 0 }}
        isStatsLoading={isStatsLoading}
        totalFilesCount={0}
        isTruncated={false}
        fileFilter={null}
        onFileFilterChange={() => undefined}
        areAllFilesCollapsed={false}
        isCollapseAllDisabled
        onToggleAllCollapsed={() => undefined}
        displayMode="unified"
        onDisplayModeChange={onDisplayModeChange}
        lineOverflowMode="scroll"
        onLineOverflowModeChange={() => undefined}
      />
    </TooltipProvider>,
  );
}

it("does not report no changes while the changed files are still loading", () => {
  renderToolbar(true);

  expect(screen.queryByText("No changes")).toBeNull();
  expect(screen.getByRole("status", { name: "Loading changes" })).toBeTruthy();
});

it("reports no changes once an empty file list has loaded", () => {
  renderToolbar(false);

  expect(screen.getByText("No changes")).toBeTruthy();
  expect(screen.queryByRole("status", { name: "Loading changes" })).toBeNull();
});

it("exposes accessible radio options and keyboard switching for the diff view", () => {
  const onChange = vi.fn();
  renderToolbar(false, onChange);
  const group = screen.getByRole("radiogroup", { name: "Diff view mode" });

  const stacked = within(group).getByRole("radio", {
    name: "Stacked diff view",
  });

  const split = within(group).getByRole("radio", { name: "Split diff view" });
  expect(stacked.getAttribute("aria-checked")).toBe("true");
  expect(group.hasAttribute("data-on-fill")).toBe(true);
  fireEvent.click(split);
  expect(onChange).toHaveBeenCalledWith("split");
  fireEvent.keyDown(stacked, { key: "ArrowRight" });
  expect(document.activeElement).toBe(split);
});

it("lets the summary take its own row in a narrow toolbar", () => {
  const { container } = renderToolbar(false);
  const details = screen.getByTestId("git-diff-toolbar-details");

  expect(
    container.firstElementChild?.classList.contains(
      "@container/git-diff-toolbar",
    ),
  ).toBe(true);
  expect(
    details.classList.contains("@max-[23rem]/git-diff-toolbar:flex-wrap"),
  ).toBe(true);
  expect(details.classList.contains("flex-wrap")).toBe(false);
  expect(
    screen
      .getByTestId("git-diff-toolbar-actions")
      .classList.contains("ml-auto"),
  ).toBe(true);
});

it("names each diff toolbar icon control in a hover tooltip", async () => {
  renderToolbar(false);

  for (const name of ["Filter files", "Wrap diff lines"]) {
    fireEvent.pointerMove(screen.getByRole("button", { name }), {
      pointerType: "mouse",
    });
    expect((await screen.findByRole("tooltip")).textContent).toBe(name);
    fireEvent.pointerLeave(screen.getByRole("button", { name }));
    fireEvent.pointerMove(document, {
      clientX: 500,
      clientY: 500,
      pointerType: "mouse",
    });
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  }

  expect(
    screen
      .getByRole("button", { name: "Collapse all files" })
      .getAttribute("data-state"),
  ).toBe("closed");
  expect(
    screen
      .getByRole("radio", { name: "Stacked diff view" })
      .getAttribute("title"),
  ).toBe("Stacked diff view");
  expect(
    screen
      .getByRole("radio", { name: "Split diff view" })
      .getAttribute("title"),
  ).toBe("Split diff view");
});

it("avoids observing toolbar width while the selector dropdown is closed", async () => {
  const observers: Array<{
    disconnect: ReturnType<typeof vi.fn>;
    observe: ReturnType<typeof vi.fn>;
  }> = [];

  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();

      constructor() {
        observers.push(this);
      }
    },
  );

  try {
    const { container } = renderToolbar(false);
    const toolbar = container.firstElementChild;

    const toolbarObservers = () =>
      observers.filter((observer) =>
        observer.observe.mock.calls.some(([target]) => target === toolbar),
      );

    expect(toolbarObservers()).toHaveLength(0);

    const trigger = screen.getByRole("button", { name: "All changes" });
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });

    await waitFor(() => {
      expect(toolbarObservers()).toHaveLength(1);
    });

    const [toolbarObserver] = toolbarObservers();
    expect(toolbarObserver?.observe).toHaveBeenCalledTimes(1);
    expect(toolbarObserver?.observe).toHaveBeenCalledWith(toolbar, {
      box: "content-box",
    });

    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => {
      expect(toolbarObserver?.disconnect).toHaveBeenCalledTimes(1);
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
