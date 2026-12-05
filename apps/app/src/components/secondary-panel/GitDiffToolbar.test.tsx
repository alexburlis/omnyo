// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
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
    <TooltipProvider>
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
