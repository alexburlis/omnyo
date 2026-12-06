// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkLedger } from "../../shared/work-contract";
import type { WorkRoute } from "../../shell/routes";
import { WORK_FOCUS_SCOPE_CLASS } from "./focus";
import { slipEvidence, type PaneMode } from "./model";
import { WorkPage } from "./page";
import {
  STORY_NOW,
  WORK_ITEMS,
  WORK_LEDGER,
  WORK_SESSION,
  makeWorkItem,
} from "./story-fixtures";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";

const ROUTE: WorkRoute = {
  kind: "work",
  view: "all",
  who: "everyone",
  projectId: null,
  layout: "board",
  earlier: false,
  itemKey: null,
};

const noop = () => undefined;

const LEDGER: WorkLedger = { ...WORK_LEDGER, items: WORK_ITEMS };

function Harness({
  data,
  mode,
  route: initialRoute = ROUTE,
  now = STORY_NOW,
  search = "",
}: {
  data: WorkLedger | undefined;
  mode: PaneMode;
  route?: WorkRoute;
  now?: number;
  search?: string;
}) {
  const [route, setRoute] = useState(initialRoute);
  const [newItemOpen, setNewItemOpen] = useState(false);

  return (
    <TooltipProvider>
      <WorkPage
        route={route}
        onRouteChange={setRoute}
        session={WORK_SESSION}
        ledger={{ data, error: null, refresh: noop }}
        scopeProject={null}
        now={now}
        initialSearch={search}
        modeOverride={mode}
        actions={{
          onOpenTaskPage: noop,
          onMove: noop,
          onFollowEvidence: noop,
          onNewItem: () => setNewItemOpen(true),
          onConnectDeploySource: noop,
          onOpenDeploySource: noop,
        }}
        renderInspector={(close) => (
          <button type="button" onClick={close}>
            Close inspector
          </button>
        )}
      />
      <Dialog open={newItemOpen} onOpenChange={setNewItemOpen}>
        <DialogContent>
          <DialogTitle>New task</DialogTitle>
          <DialogDescription>Name the task.</DialogDescription>
          <input aria-label="Task title" />
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  );
}

const selectedTab = () =>
  screen
    .getAllByRole("tab")
    .find((tab) => tab.getAttribute("aria-selected") === "true");

const slipKey = () =>
  (document.activeElement as HTMLElement | null)?.dataset.workItemKey;

afterEach(cleanup);

describe("Work page on a narrow pane", () => {
  it("opens on the first non-empty lane once the ledger arrives", () => {
    const view = render(<Harness data={undefined} mode="narrow" />);

    expect(selectedTab()?.textContent).toContain("In progress");

    const withoutInProgress: WorkLedger = {
      ...LEDGER,
      items: WORK_ITEMS.filter((item) => item.stage !== "in_progress"),
    };

    view.rerender(<Harness data={withoutInProgress} mode="narrow" />);

    expect(selectedTab()?.getAttribute("aria-label")).toBe(
      "In review, 6 items",
    );
    expect(
      screen.getByRole("tabpanel").querySelector("[data-work-slip]"),
    ).not.toBeNull();
  });

  it("names the Merged and Live tabs and their panel with the 7-day window", () => {
    render(<Harness data={LEDGER} mode="narrow" />);

    const merged = screen.getByRole("tab", {
      name: "Merged · 7 days, 9 items",
    });

    expect(
      screen.getByRole("tab", { name: "Live · 7 days, 14 items" }),
    ).toBeDefined();
    expect(merged.textContent).not.toContain("7 days");

    fireEvent.pointerDown(merged);
    fireEvent.click(merged);
    expect(
      screen.getByRole("tabpanel", { name: "Merged · 7 days, 9 items" }),
    ).toBeDefined();
  });

  it("leaves focus alone after another tab hides the focused slip", () => {
    const view = render(<Harness data={LEDGER} mode="narrow" />);
    const slip = screen.getAllByRole("button", { name: /^DLT-88, / })[0];

    if (!slip) throw new Error("Expected the DLT-88 slip");
    act(() => slip.focus());
    expect(slipKey()).toBe("DLT-88");

    const review = screen.getByRole("tab", { name: "In review, 6 items" });
    fireEvent.pointerDown(review);
    fireEvent.click(review);
    act(() => review.focus());
    expect(selectedTab()).toBe(review);

    const panel = screen.getByRole("tabpanel");
    fireEvent.pointerDown(panel);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(document.activeElement).toBe(document.body);

    view.rerender(
      <Harness data={LEDGER} mode="narrow" now={STORY_NOW + 60_000} />,
    );

    expect(document.activeElement).toBe(document.body);
  });
});

describe("Work page inspector", () => {
  it("focuses the board's tabbable slip when the opener is not on the board", async () => {
    render(
      <Harness
        data={LEDGER}
        mode="wide"
        search="DLT"
        route={{ ...ROUTE, itemKey: "ATL-311" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Close inspector" }));

    await waitFor(() => expect(slipKey()).toBe("DLT-88"));
  });
});

describe("Work page lanes narrower than 240 px", () => {
  const LANE_CONTAINER = '[class~="@container/work-lane"]';
  const KEY_HIDDEN_IN_NARROW_LANE = "@max-[240px]/work-lane:hidden";

  const keyPart = (slip: HTMLElement) =>
    slip.querySelector<HTMLElement>("[data-work-slip-key]");

  it("lets a board lane drop the slip key with its separator and keeps the key in the name", () => {
    render(<Harness data={LEDGER} mode="wide" />);
    const lane = screen.getByRole("region", { name: "Merged · 7 days" });
    const slip = within(lane).getByRole("button", { name: /^ATL-305, / });
    const part = keyPart(slip);

    expect(lane.parentElement?.matches(LANE_CONTAINER)).toBe(true);
    expect(part?.classList.contains(KEY_HIDDEN_IN_NARROW_LANE)).toBe(true);
    expect(part?.textContent).toBe("ATL-305 · ");
    expect(
      slip
        .querySelector("[data-work-slip-meta]")
        ?.textContent?.slice("ATL-305 · ".length),
    ).toMatch(/^not released yet · /);
  });

  it("hides the rail's window note in a narrow cell and keeps it in the cell's name", () => {
    render(<Harness data={LEDGER} mode="wide" />);

    const cell = screen.getByRole("group", {
      name: "Merged · 7 days, 9 items",
    });

    expect(
      cell
        .querySelector("[data-work-window-note]")
        ?.classList.contains("@max-[240px]/work-rail-cell:hidden"),
    ).toBe(true);
    expect(
      cell.parentElement?.matches('[class~="@container/work-rail-cell"]'),
    ).toBe(true);
  });

  it("leaves no dangling separator after a key with nothing behind it", () => {
    const parked = makeWorkItem("ATL-901", "Parked idea", "todo");

    expect(slipEvidence(parked, STORY_NOW, null)).toEqual([]);
    render(
      <Harness
        data={{ ...WORK_LEDGER, items: [parked] }}
        mode="wide"
        route={{ ...ROUTE, earlier: true }}
      />,
    );
    const slip = screen.getByRole("button", { name: /^ATL-901, / });

    expect(keyPart(slip)?.textContent).toBe("ATL-901");
    expect(slip.querySelector("[data-work-slip-meta]")?.textContent).toBe(
      "ATL-901",
    );
  });

  it("measures every board lane from an unbordered, unpadded wrapper", () => {
    render(
      <Harness data={LEDGER} mode="wide" route={{ ...ROUTE, earlier: true }} />,
    );

    const lanes = screen
      .getAllByRole("region")
      .filter((region) => region.hasAttribute("data-work-lane"));

    expect(lanes).toHaveLength(6);

    for (const lane of lanes) {
      const wrapper = lane.parentElement;

      expect(lane.matches(LANE_CONTAINER)).toBe(false);
      expect(wrapper?.matches(LANE_CONTAINER)).toBe(true);
      expect(wrapper?.className).not.toMatch(/(^|\s)(border|p[xytrbl]?-)/);
    }

    expect(lanes.some((lane) => lane.className.includes("border-l"))).toBe(
      true,
    );
  });

  it("treats the narrow stage panel, which has no seam or padding, as a lane", () => {
    render(<Harness data={LEDGER} mode="narrow" />);

    const panel = screen.getByRole("tabpanel");

    expect(panel.matches(LANE_CONTAINER)).toBe(true);
    expect(panel.className).not.toMatch(/(^|\s)(border|p[xytrbl]?-)/);
  });

  it("never sets the lane container around the single-stage grid", () => {
    render(
      <Harness data={LEDGER} mode="wide" route={{ ...ROUTE, view: "live" }} />,
    );

    expect(document.querySelector("[data-work-slip]")).not.toBeNull();
    expect(document.querySelector(LANE_CONTAINER)).toBeNull();
  });
});

describe("Work page focus scope", () => {
  const hasScope = (element: Element | null) =>
    WORK_FOCUS_SCOPE_CLASS.split(" ").every((token) =>
      element?.classList.contains(token),
    );

  const openPopover = async (button: RegExp, name: string) => {
    fireEvent.click(screen.getByRole("button", { name: button }));

    return waitFor(() => {
      const popover = document.querySelector(`[data-work-popover="${name}"]`);

      if (!popover) throw new Error(`Expected the ${name} popover`);

      return popover;
    });
  };

  it("sets the scope on the pane root, where the layout switch and search live", () => {
    render(<Harness data={LEDGER} mode="wide" />);

    const root = document.querySelector("[data-work-page]");

    expect(hasScope(root)).toBe(true);
    expect(
      root?.querySelectorAll("[role=radiogroup] > [role=radio]").length,
    ).toBeGreaterThan(0);
    expect(
      screen
        .getByRole("searchbox", { name: "Find work" })
        .matches("[role=radiogroup] > [role=radio], button[role=checkbox]"),
    ).toBe(false);
  });

  it("sets the scope on the Filters popover, whose checkboxes it reaches", async () => {
    render(<Harness data={LEDGER} mode="wide" />);

    const popover = await openPopover(/^Filters/, "filters");

    expect(hasScope(popover)).toBe(true);
    expect(
      popover.querySelectorAll("button[role=checkbox]").length,
    ).toBeGreaterThan(0);
  });

  it("sets the scope on the Display popover, whose segments it reaches", async () => {
    render(<Harness data={LEDGER} mode="wide" />);

    const popover = await openPopover(/^Display/, "display");

    expect(hasScope(popover)).toBe(true);
    expect(
      popover.querySelectorAll("[role=radiogroup] > [role=radio]").length,
    ).toBeGreaterThan(0);
  });
});

describe("Work page shortcuts", () => {
  it("keeps body-level shortcuts after a dialog Work opened closes", async () => {
    render(<Harness data={LEDGER} mode="wide" />);
    fireEvent.pointerDown(screen.getByRole("group", { name: "Work board" }));
    fireEvent.keyDown(document.body, { key: "c", code: "KeyC" });

    const dialog = await screen.findByRole("dialog", { name: "New task" });
    const title = screen.getByRole("textbox", { name: "Task title" });
    fireEvent.pointerDown(title);
    act(() => title.focus());
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(document.activeElement).toBe(document.body);

    fireEvent.keyDown(document.body, { key: "/", code: "Slash" });

    expect(document.activeElement).toBe(
      screen.getByRole("searchbox", { name: "Find work" }),
    );
  });
});
