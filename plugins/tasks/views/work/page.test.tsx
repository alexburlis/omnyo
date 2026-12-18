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
import type { WorkLedger, WorkSession } from "../../shared/work-contract";
import type { WorkRoute } from "../../shell/routes";
import { WORK_FOCUS_SCOPE_CLASS } from "./focus";
import { EMPTY_FILTERS, type PaneMode } from "./model";
import { WorkPage, type WorkViewSnapshot, type WorkViewState } from "./page";
import {
  defaultWorkViewPreference,
  type WorkViewPreference,
} from "./preferences";
import {
  STORY_MILESTONES,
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
  milestoneId: null,
  layout: "board",
  filters: EMPTY_FILTERS,
  itemKey: null,
};

const EVERY_STAGE: Partial<WorkViewPreference> = {
  stages: ["backlog", "todo", "in_progress", "in_review", "merged", "live"],
};

const noop = () => undefined;

const LEDGER: WorkLedger = { ...WORK_LEDGER, items: WORK_ITEMS };

function Harness({
  data,
  mode,
  route: initialRoute = ROUTE,
  now = STORY_NOW,
  search = "",
  display = {},
  session = WORK_SESSION,
}: {
  data: WorkLedger | undefined;
  mode: PaneMode;
  route?: WorkRoute;
  now?: number;
  search?: string;
  display?: Partial<WorkViewPreference>;
  /** Null while the session has not loaded. */
  session?: WorkSession | null;
}) {
  const [route, setRoute] = useState(initialRoute);
  const [newItemOpen, setNewItemOpen] = useState(false);

  const [preference, setPreference] = useState<WorkViewPreference>(() => ({
    ...defaultWorkViewPreference(initialRoute.view),
    ...display,
  }));

  return (
    <TooltipProvider>
      <WorkPage
        route={route}
        onRouteChange={(next) => setRoute(next)}
        session={session ?? undefined}
        display={{
          preference,
          change: setPreference,
          reset: () =>
            setPreference(defaultWorkViewPreference(initialRoute.view)),
        }}
        milestones={STORY_MILESTONES}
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
      screen.getByRole("tab", { name: "Deployed · 7 days, 14 items" }),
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

describe("Work page narrow lanes", () => {
  const LANE_CONTAINER = '[class~="@container/work-lane"]';

  it("lets a narrow lane drop a finished row's age and keeps its key", () => {
    render(<Harness data={LEDGER} mode="wide" />);
    const lane = screen.getByRole("region", { name: "Merged · 7 days" });
    const slip = within(lane).getByRole("button", { name: /^ATL-305, / });

    const [key, age, ...rest] = [
      ...(slip.querySelector("[data-work-slip-peek]")?.children ?? []),
    ];

    expect(lane.parentElement?.matches(LANE_CONTAINER)).toBe(true);
    expect(key?.textContent).toBe("ATL-305");
    expect(key?.className).not.toContain("hidden");
    expect(age?.textContent).toBe("4h");
    expect(age?.classList.contains("@max-[280px]/work-lane:hidden")).toBe(true);
    expect(rest).toEqual([]);
  });

  it("keeps a finished row's second line clear of the key that hover adds", () => {
    render(<Harness data={LEDGER} mode="wide" />);
    const lane = screen.getByRole("region", { name: "Merged · 7 days" });
    const facts = lane.querySelectorAll("[data-work-slip-fact]");

    expect(facts.length).toBeGreaterThan(0);

    for (const fact of facts) {
      const peek = fact
        .closest("[data-work-slip]")
        ?.querySelector("[data-work-slip-peek]");

      expect(peek?.previousElementSibling?.tagName).toBe("P");
      expect(peek?.parentElement?.contains(fact)).toBe(false);
    }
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

  it("measures every board lane from an unbordered, unpadded wrapper", () => {
    render(<Harness data={LEDGER} mode="wide" display={EVERY_STAGE} />);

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

    expect(lanes.some((lane) => lane.className.includes("border"))).toBe(false);
  });

  it("grounds lanes of cards and leaves finished work on the page", () => {
    render(<Harness data={LEDGER} mode="wide" display={EVERY_STAGE} />);

    expect(
      [...document.querySelectorAll("[data-work-lane-well]")].map((well) =>
        well.closest("[data-work-lane]")?.getAttribute("data-work-lane"),
      ),
    ).toEqual(["backlog", "todo", "in_progress", "in_review"]);
  });

  it("names the owner beside the failing checks only when that is someone else", () => {
    const [owner, other] = WORK_SESSION.members;

    const failing = WORK_ITEMS.find(
      (item) => item.pullRequest?.checks.state === "failing",
    );

    const review = WORK_ITEMS.find((item) => item.needsReview !== null);

    if (!owner || !other || !failing || !review)
      throw new Error("Missing fixtures");

    const items = [
      { ...failing, id: "theirs", key: "ATL-901", owner: other },
      { ...failing, id: "mine", key: "ATL-902", owner },
      { ...review, id: "review", key: "ATL-903", owner: other },
    ];

    const named = () =>
      [...document.querySelectorAll("[data-work-slip-owner]")].map((mark) =>
        mark
          .closest("[data-work-item-key]")
          ?.getAttribute("data-work-item-key"),
      );

    expect(WORK_SESSION.currentUser.userId).toBe(owner.userId);

    const view = render(
      <Harness data={{ ...WORK_LEDGER, items }} mode="wide" />,
    );

    expect(screen.getByRole("button", { name: /^ATL-903, / })).toBeTruthy();
    expect(named()).toEqual(["ATL-901"]);
    view.unmount();

    render(
      <Harness data={{ ...WORK_LEDGER, items }} mode="wide" session={null} />,
    );
    expect(screen.getByRole("button", { name: /^ATL-901, / })).toBeTruthy();
    expect(named()).toEqual([]);
  });

  it("fills the rail when one stage is on its own", () => {
    render(
      <Harness data={LEDGER} mode="wide" route={{ ...ROUTE, view: "live" }} />,
    );

    const columns =
      document.querySelector<HTMLElement>("[data-work-rail] > .grid")?.style
        .gridTemplateColumns ?? "";

    expect(columns).toContain("1fr)");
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

describe("Work page grouping", () => {
  const groupNames = () =>
    [...document.querySelectorAll("[data-work-group-header] h3")].map(
      (heading) => heading.textContent,
    );

  it("groups the board by milestone with no milestone last and hides the slip's own milestone", () => {
    render(
      <Harness data={LEDGER} mode="wide" display={{ grouping: "milestone" }} />,
    );

    expect(groupNames()).toEqual([
      "Beta",
      "Public launch",
      "Spring clean",
      "No milestone",
    ]);
    const beta = screen.getByRole("region", { name: "Beta" });
    expect(
      within(beta).getByRole("region", { name: "Beta, In review" }),
    ).toBeDefined();
    expect(
      within(beta).getByRole("button", { name: /^ATL-311, / }),
    ).toBeDefined();
    expect(document.querySelector("[data-work-milestone]")).toBeNull();
  });

  it("names the milestone on comfortable list rows only when nothing else does", () => {
    const list = { ...ROUTE, layout: "list" as const };
    const view = render(<Harness data={LEDGER} mode="wide" route={list} />);

    expect(
      screen
        .getByRole("button", { name: /^ATL-311, / })
        .querySelector("[data-work-milestone]")?.textContent,
    ).toContain("Beta");
    view.unmount();

    render(
      <Harness
        data={LEDGER}
        mode="wide"
        route={list}
        display={{ density: "compact" }}
      />,
    );
    expect(document.querySelector("[data-work-milestone]")).toBeNull();
  });

  it("moves focus down from a lane's last slip into the same stage of the next group", () => {
    render(
      <Harness data={LEDGER} mode="wide" display={{ grouping: "milestone" }} />,
    );

    const groups = [
      ...document.querySelectorAll<HTMLElement>("[data-work-group]"),
    ];

    const withReview = groups.filter(
      (group) =>
        group.querySelectorAll('[data-work-lane="in_review"] [data-work-slip]')
          .length > 0,
    );

    const [first, second] = withReview;

    if (!first || !second) throw new Error("Expected two groups in review");

    const slips = first.querySelectorAll<HTMLElement>(
      '[data-work-lane="in_review"] [data-work-slip]',
    );

    const last = slips[slips.length - 1];

    if (!last) throw new Error("Expected a slip");
    act(() => last.focus());
    fireEvent.keyDown(last, { key: "ArrowDown" });

    const focused = document.activeElement as HTMLElement | null;
    expect(focused?.closest("[data-work-group]")).toBe(second);
    expect(
      focused?.closest("[data-work-lane]")?.getAttribute("data-work-lane"),
    ).toBe("in_review");
  });

  it("groups the list by owner with no owner last", () => {
    const unowned = makeWorkItem("ATL-990", "Nobody's", "in_progress", {
      owner: null,
    });

    render(
      <Harness
        data={{ ...LEDGER, items: [unowned, ...WORK_ITEMS] }}
        mode="wide"
        route={{ ...ROUTE, layout: "list" }}
        display={{ grouping: "owner" }}
      />,
    );

    expect(groupNames().at(-1)).toBe("No owner");
    expect(
      within(screen.getByRole("region", { name: "No owner" })).getByRole(
        "button",
        { name: /^ATL-990, / },
      ),
    ).toBeDefined();
  });
});

describe("narrow search", () => {
  it("keeps the row and the cursor when a saved search is cleared", () => {
    render(<Harness data={LEDGER} mode="narrow" search="deploy" />);

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));

    const field = screen.getByRole<HTMLInputElement>("searchbox", {
      name: "Find work",
    });

    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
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

/** One history entry of a session: the route it shows and the position slot bound to it. */
interface Visit {
  route: WorkRoute;
  slot: WorkViewState;
}

/** Position slots as the host hands them out: one object per history entry, each reading and writing only its own entry. */
function entrySlots() {
  const saved = new Map<number, WorkViewSnapshot>();
  let entries = 0;

  const slot = (): WorkViewState => {
    const entry = entries;
    entries += 1;

    return {
      read: () => saved.get(entry) ?? null,
      readEntry: () => saved.get(entry) ?? null,
      write: (value) => {
        saved.set(entry, value);
      },
    };
  };

  return { saved, slot };
}

/** Work inside a history: a route change by the reader pushes an entry, and `history.back` returns to the one before. */
function HistoryHarness({
  mode,
  route,
  slots,
  history,
}: {
  mode: PaneMode;
  route: WorkRoute;
  slots: ReturnType<typeof entrySlots>;
  history: { back: () => void };
}) {
  const [visits, setVisits] = useState<readonly Visit[]>(() => [
    { route, slot: slots.slot() },
  ]);

  const [index, setIndex] = useState(0);
  const visit = visits[index]!;

  history.back = () => setIndex((current) => Math.max(0, current - 1));

  return (
    <TooltipProvider>
      <WorkPage
        route={visit.route}
        onRouteChange={(next) => {
          setVisits([
            ...visits.slice(0, index + 1),
            { route: next, slot: slots.slot() },
          ]);
          setIndex(index + 1);
        }}
        viewState={visit.slot}
        session={WORK_SESSION}
        display={{
          preference: defaultWorkViewPreference(route.view),
          change: noop,
          reset: noop,
        }}
        milestones={STORY_MILESTONES}
        ledger={{ data: LEDGER, error: null, refresh: noop }}
        scopeProject={null}
        now={STORY_NOW}
        initialSearch=""
        modeOverride={mode}
        actions={{
          onOpenTaskPage: noop,
          onMove: noop,
          onFollowEvidence: noop,
          onNewItem: noop,
          onConnectDeploySource: noop,
          onOpenDeploySource: noop,
        }}
        renderInspector={(close) => (
          <button type="button" onClick={close}>
            Close inspector
          </button>
        )}
      />
    </TooltipProvider>
  );
}

describe("Work page positions across history entries", () => {
  it("lets the reader's own scrolling win over a position still waiting for a read to finish", () => {
    const slots = entrySlots();
    const slot = slots.slot();

    slot.write({
      version: 1,
      search: "",
      left: 0,
      tops: { list: 40 },
      stage: null,
      shown: {},
      detail: 0,
    });

    const page = (isLoading: boolean) => (
      <TooltipProvider>
        <WorkPage
          route={{ ...ROUTE, layout: "list" }}
          onRouteChange={noop}
          viewState={slot}
          session={WORK_SESSION}
          display={{
            preference: defaultWorkViewPreference(ROUTE.view),
            change: noop,
            reset: noop,
          }}
          milestones={STORY_MILESTONES}
          ledger={{ data: LEDGER, error: null, refresh: noop, isLoading }}
          scopeProject={null}
          now={STORY_NOW}
          initialSearch=""
          modeOverride="wide"
          actions={{
            onOpenTaskPage: noop,
            onMove: noop,
            onFollowEvidence: noop,
            onNewItem: noop,
            onConnectDeploySource: noop,
            onOpenDeploySource: noop,
          }}
          renderInspector={() => null}
        />
      </TooltipProvider>
    );

    const view = render(page(true));
    const list = view.container.querySelector<HTMLElement>("[data-work-list]");

    if (!list) throw new Error("Missing list");
    expect(list.scrollTop).toBe(0);

    fireEvent.wheel(list);
    list.scrollTop = 300;
    fireEvent.scroll(list);
    view.rerender(page(false));

    expect(list.scrollTop).toBe(300);

    view.unmount();

    expect(slots.saved.get(0)?.tops).toEqual({ list: 300 });
  });

  it("saves the list offset the reader last scrolled to when an item covers the list, and Back returns to it", () => {
    const slots = entrySlots();
    const history = { back: noop };

    const view = render(
      <HistoryHarness
        mode="medium"
        route={{ ...ROUTE, layout: "list" }}
        slots={slots}
        history={history}
      />,
    );

    const list = view.container.querySelector<HTMLElement>("[data-work-list]");

    if (!list) throw new Error("Missing list");
    list.scrollTop = 300;
    fireEvent.scroll(list);

    const row = list.querySelector<HTMLElement>("[data-work-entry]");

    if (!row) throw new Error("Missing list row");
    fireEvent.click(row);
    screen.getByRole("button", { name: "Close inspector" });

    expect(slots.saved.get(0)?.tops).toEqual({ list: 300 });

    list.scrollTop = 0;
    fireEvent.scroll(list);
    act(() => history.back());

    expect(
      screen.queryByRole("button", { name: "Close inspector" }),
    ).toBeNull();
    expect(list.scrollTop).toBe(300);
  });

  it("saves the lane offset the reader last scrolled to when an item opens beside the board, and Back returns to it", () => {
    const slots = entrySlots();
    const history = { back: noop };

    render(
      <HistoryHarness
        mode="wide"
        route={ROUTE}
        slots={slots}
        history={history}
      />,
    );

    const lane = screen.getByRole("region", { name: "In progress" });

    const scroller = lane.querySelector<HTMLElement>(
      ":scope > .overflow-y-auto",
    );

    const slip = lane.querySelector<HTMLElement>("[data-work-slip]");

    if (!scroller || !slip) throw new Error("Missing In progress lane");
    scroller.scrollTop = 640;
    fireEvent.scroll(scroller);
    fireEvent.click(slip);
    screen.getByRole("button", { name: "Close inspector" });

    expect(slots.saved.get(0)?.tops).toMatchObject({ in_progress: 640 });

    scroller.scrollTop = 910;
    fireEvent.scroll(scroller);
    act(() => history.back());

    expect(scroller.scrollTop).toBe(640);
  });
});
