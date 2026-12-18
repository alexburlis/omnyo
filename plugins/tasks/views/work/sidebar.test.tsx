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
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_WORK_ROUTE, type WorkRoute } from "../../shell/routes";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  WORK_SIDEBAR_EXPANDED_KEY,
  WorkSidebar,
  type WorkSidebarMilestoneActions,
} from "./sidebar";
import {
  MEMBER_SESSION,
  STORY_MILESTONES,
  STORY_NOW,
  STORY_PROJECTS,
  WORK_SESSION,
  WORK_SUMMARY,
} from "./story-fixtures";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const ATLAS = STORY_PROJECTS.find(({ prefix }) => prefix === "ATL");

const DELTA = STORY_PROJECTS.find(({ prefix }) => prefix === "DLT");

const [BETA, , SPRING] = STORY_MILESTONES;

if (!ATLAS || !DELTA || !BETA || !SPRING)
  throw new Error("Missing milestone fixtures");

function actions(
  overrides: Partial<WorkSidebarMilestoneActions> = {},
): WorkSidebarMilestoneActions {
  return {
    create: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    load: vi.fn(async () => ({
      name: BETA?.name ?? "",
      description: "First cut",
      targetDate: BETA?.targetDate ?? null,
    })),
    ...overrides,
  };
}

function setup({
  route = DEFAULT_WORK_ROUTE,
  session = WORK_SESSION,
  milestoneActions = actions(),
}: {
  route?: WorkRoute;
  session?: typeof WORK_SESSION;
  milestoneActions?: WorkSidebarMilestoneActions;
} = {}) {
  const onNavigate = vi.fn();
  render(
    <TooltipProvider>
      <WorkSidebar
        route={route}
        summary={WORK_SUMMARY}
        session={session}
        isLoading={false}
        onNavigate={onNavigate}
        milestoneActions={milestoneActions}
        now={STORY_NOW}
      />
    </TooltipProvider>,
  );

  return { onNavigate, milestoneActions };
}

const openMenu = (trigger: HTMLElement) =>
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });

describe("Work sidebar milestones", () => {
  it("expands the routed project by itself and remembers a toggle on this device", () => {
    setup({ route: { ...DEFAULT_WORK_ROUTE, projectId: ATLAS.projectId } });

    expect(
      screen
        .getByRole("button", { name: "Hide Atlas milestones" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      screen.getByRole("list", { name: "Atlas milestones" }),
    ).toBeDefined();
    expect(screen.queryByRole("list", { name: "Delta milestones" })).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: `Show ${DELTA.name} milestones` }),
    );
    expect(
      screen.getByRole("list", { name: `${DELTA.name} milestones` }),
    ).toBeDefined();
    expect(
      JSON.parse(localStorage.getItem(WORK_SIDEBAR_EXPANDED_KEY) ?? "{}"),
    ).toEqual({ [DELTA.projectId]: true });
  });

  it("names progress and an overdue date, and opens the milestone's All items view", () => {
    localStorage.setItem(
      WORK_SIDEBAR_EXPANDED_KEY,
      JSON.stringify({ [DELTA.projectId]: true }),
    );
    const { onNavigate } = setup();

    const spring = screen.getByRole("button", {
      name: new RegExp(
        `^${SPRING.name}, ${SPRING.done} of ${SPRING.total} done, .+, overdue$`,
      ),
    });

    fireEvent.click(spring);
    expect(onNavigate).toHaveBeenCalledWith({
      ...DEFAULT_WORK_ROUTE,
      view: "everything",
      projectId: DELTA.projectId,
      milestoneId: SPRING.id,
    });
  });

  it("marks the routed milestone as the current page", () => {
    setup({
      route: {
        ...DEFAULT_WORK_ROUTE,
        view: "everything",
        projectId: ATLAS.projectId,
        milestoneId: BETA.id,
      },
    });
    const list = screen.getByRole("list", { name: "Atlas milestones" });

    expect(
      within(list)
        .getByRole("button", { name: /^Beta, / })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      screen
        .getByRole("button", { name: /^ATL · Atlas / })
        .getAttribute("aria-current"),
    ).toBeNull();
  });

  it("creates a milestone and keeps the dialog open with the server's error", async () => {
    const create = vi
      .fn<WorkSidebarMilestoneActions["create"]>()
      .mockRejectedValueOnce(new Error("A milestone with that name exists."))
      .mockResolvedValueOnce(undefined);

    setup({ milestoneActions: actions({ create }) });
    fireEvent.click(
      screen.getByRole("button", { name: "New milestone in Atlas" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "New milestone" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: "  Beta  " },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Create milestone" }),
    );

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "A milestone with that name exists.",
    );
    expect(create).toHaveBeenCalledWith(ATLAS.projectId, {
      name: "Beta",
      description: "",
      targetDate: null,
    });

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Create milestone" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("opens immediately and ignores a late milestone response after cancellation", async () => {
    let finish!: () => void;

    const loading = new Promise<void>((resolve) => {
      finish = resolve;
    });

    const milestoneActions = actions({
      load: async () => {
        await loading;

        return { name: "Beta", description: "First cut", targetDate: null };
      },
    });

    setup({
      route: { ...DEFAULT_WORK_ROUTE, projectId: ATLAS.projectId },
      milestoneActions,
    });
    openMenu(screen.getByRole("button", { name: "Beta actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
    const dialog = screen.getByRole("dialog", { name: "Edit milestone" });
    expect(within(dialog).getByRole("status").textContent).toMatch(/Loading/);
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await act(async () => finish());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("edits with the saved description and deletes after confirming", async () => {
    const milestoneActions = actions();

    const { onNavigate } = setup({
      route: {
        ...DEFAULT_WORK_ROUTE,
        view: "everything",
        projectId: ATLAS.projectId,
        milestoneId: BETA.id,
      },
      milestoneActions,
    });

    openMenu(screen.getByRole("button", { name: "Beta actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Edit milestone",
    });

    expect(
      within(dialog)
        .getByRole("textbox", { name: /^Description/ })
        .getAttribute("value") ??
        (
          within(dialog).getByRole("textbox", {
            name: /^Description/,
          }) as HTMLTextAreaElement
        ).value,
    ).toBe("First cut");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(milestoneActions.update).toHaveBeenCalledWith(BETA.id, {
        name: "Beta",
        description: "First cut",
        targetDate: BETA.targetDate,
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    openMenu(screen.getByRole("button", { name: "Beta actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));

    const confirm = await screen.findByRole("dialog", {
      name: "Delete “Beta”?",
    });

    expect(confirm.textContent).toContain(
      "Its items stay and lose only their milestone.",
    );
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Delete milestone" }),
    );
    await waitFor(() =>
      expect(milestoneActions.remove).toHaveBeenCalledWith(BETA.id),
    );
    await waitFor(() =>
      expect(onNavigate).toHaveBeenCalledWith({
        ...DEFAULT_WORK_ROUTE,
        view: "everything",
        projectId: ATLAS.projectId,
      }),
    );
  });

  it("offers no milestone actions to members", () => {
    setup({
      session: MEMBER_SESSION,
      route: { ...DEFAULT_WORK_ROUTE, projectId: ATLAS.projectId },
    });

    expect(screen.queryByRole("button", { name: /^New milestone/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /actions$/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Beta, / })).toBeDefined();
  });
});

describe("Work rail reads", () => {
  it("keeps links and loaded projects usable while reporting independent read errors", () => {
    const retrySummary = vi.fn();
    const retrySession = vi.fn();
    const navigate = vi.fn();
    render(
      <TooltipProvider>
        <WorkSidebar
          route={DEFAULT_WORK_ROUTE}
          summary={WORK_SUMMARY}
          session={WORK_SESSION}
          isLoading={false}
          onNavigate={navigate}
          summaryRead={{
            error: "Summary failed [summary-123]",
            isLoading: false,
            refresh: retrySummary,
          }}
          sessionRead={{
            error: "Account failed [account-123]",
            isLoading: false,
            refresh: retrySession,
          }}
        />
      </TooltipProvider>,
    );
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(2);
    const [summaryAlert, sessionAlert] = alerts;

    if (!summaryAlert || !sessionAlert) throw new Error("Missing rail error");
    fireEvent.click(
      within(summaryAlert).getByRole("button", { name: "Try again" }),
    );
    fireEvent.click(
      within(sessionAlert).getByRole("button", { name: "Try again" }),
    );
    expect(retrySummary).toHaveBeenCalledOnce();
    expect(retrySession).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: /^All items/ }));
    expect(navigate).toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: new RegExp(`ATL · ${ATLAS?.name}`) }),
    ).toBeDefined();
  });

  it("shows immediate scoped placeholders and keeps view links available", () => {
    const navigate = vi.fn();
    render(
      <TooltipProvider>
        <WorkSidebar
          route={DEFAULT_WORK_ROUTE}
          summary={undefined}
          session={undefined}
          isLoading
          onNavigate={navigate}
          sessionRead={{ error: null, isLoading: true, refresh: vi.fn() }}
        />
      </TooltipProvider>,
    );
    expect(
      screen.getByRole("status", { name: "Loading Work account" }),
    ).toBeDefined();
    expect(
      screen.getByRole("status", { name: "Loading Work projects" }),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "All items" }));
    expect(navigate).toHaveBeenCalled();
  });
});
