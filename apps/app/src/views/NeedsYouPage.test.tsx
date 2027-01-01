// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { resetViewStateStoreForTest } from "@/lib/view-state/use-view-state-slot";
import { createStore } from "jotai";
import { useEffect, useMemo, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InboxEntry, InboxSnapshot } from "@omnyo/domain";
import type { ExperimentalNeedsYouItem } from "@omnyo/plugin-sdk";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { INBOX_SNAPSHOT_QUERY_KEY } from "@/hooks/cache-owners/inbox-snapshot-cache-owner";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { useLocation } from "react-router-dom";
import { NeedsYouHost } from "@/components/notifications/NeedsYouHost";
import { SidebarProvider } from "@/components/ui/sidebar";
import { appToast } from "@/components/ui/app-toast";
import type { SplitDragConfig } from "@/lib/split-drag";
import {
  countPanes,
  createPaneNode,
  findPane,
  findPaneByThread,
  findPaneByContent,
  getActiveContent,
  type SplitLayout,
} from "@/lib/split-layout";
import {
  splitLayoutAtom,
  splitWorkspaceWidthAtom,
} from "@/lib/split-layout/atoms";
import { PANE_LIMIT_TOAST_MESSAGE } from "@/lib/split-layout/openPaneContentInSplit";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  recordNotification,
  openNotificationCenter,
  getNotificationCenterState,
  resetNotificationStore,
} from "@/lib/notifications/notification-store";
import { sdk } from "@/lib/sdk";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { renderWithProviders } from "@/test/renderWithProviders";
import NeedsYouPage from "./NeedsYouPage";

const dragMocks = vi.hoisted(() => ({
  begin: vi.fn<(config: SplitDragConfig) => void>(),
}));

vi.mock("@/lib/split-drag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/split-drag")>()),
  beginSplitDrag: dragMocks.begin,
}));

const inbox: { snapshot: InboxSnapshot | null } = { snapshot: null };

function inboxClient() {
  const { queryClient } = createQueryClientTestHarness();
  queryClient.setQueryData(INBOX_SNAPSHOT_QUERY_KEY, inbox.snapshot);

  return queryClient;
}

function entry(
  id: string,
  title: string,
  state: InboxEntry["state"],
): InboxEntry {
  return {
    threadId: id,
    projectId: "proj_1",
    title,
    state,
    shelved: false,
    automationId: null,
    reason: { threadId: id, kind: "none", text: "Owner input required" },
    recap: null,
    archiveReady: false,
    optionalQuestion: null,
    pendingResults: 0,
    view: "inbox",
    card: null,
    waiting: null,
    running: null,
    runs: null,
    incident: null,
    sortAt: 100,
    latch: "displayed",
  };
}

function LocationProbe() {
  const location = useLocation();

  return (
    <output data-testid="route">
      {location.pathname}
      {location.search}
    </output>
  );
}

function renderPage(path = "/needs-you") {
  return renderWithProviders(
    <SidebarProvider>
      <NeedsYouHost enabled>
        <NeedsYouPage />
        <LocationProbe />
      </NeedsYouHost>
    </SidebarProvider>,
    {
      queryClient: inboxClient(),
      router: { initialEntries: [path] },
      tooltip: true,
    },
  );
}

function renderPageInMain({
  layout,
  workspaceWidth = null,
  path = "/needs-you",
}: {
  layout: SplitLayout | null;
  workspaceWidth?: number | null;
  path?: string;
}) {
  const store = createStore();
  store.set(splitLayoutAtom, layout);
  store.set(splitWorkspaceWidthAtom, workspaceWidth);

  renderWithProviders(
    <SidebarProvider>
      <NeedsYouHost enabled>
        <main>
          <NeedsYouPage />
        </main>
        <LocationProbe />
      </NeedsYouHost>
    </SidebarProvider>,
    {
      store,
      queryClient: inboxClient(),
      router: { initialEntries: [path] },
      tooltip: true,
    },
  );

  return { store };
}

function twoPaneLayout(focusedPaneId = "pane-2"): SplitLayout {
  return {
    version: 3,
    root: {
      type: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        createPaneNode("pane-1", {
          kind: "thread",
          projectId: "proj_1",
          threadId: "thr_existing_1",
        }),
        createPaneNode("pane-2", {
          kind: "thread",
          projectId: "proj_1",
          threadId: "thr_existing_2",
        }),
      ],
    },
    focusedPaneId,
  };
}

beforeEach(() => {
  sessionStorage.removeItem("omnyo.viewState");
  resetViewStateStoreForTest();
  dragMocks.begin.mockClear();
  /** Hold the refresh so these assertions can only pass on a local prediction. */
  vi.spyOn(sdk.experimental_inbox, "snapshot").mockReturnValue(
    createDeferredPromise<InboxSnapshot>().promise,
  );
  inbox.snapshot = {
    revision: "rev1",
    generatedAt: Date.now(),
    inbox: [
      entry("thr_wait", "Approve the outline", "needs-you"),
      entry("thr_problem", "Recover failed run", "failed"),
    ],
    waiting: [],
    running: [],
    shelf: [],
    counts: {
      needsYou: 2,
      inbox: 2,
      questions: 1,
      running: 0,
      waiting: 0,
      onYou: [],
      nextBackAt: null,
    },
    lastMove: null,
  };
});

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  resetNotificationStore();
  vi.restoreAllMocks();
});

describe("Needs you", () => {
  it("keeps Items and Recent without empty filters in Minimalist", async () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");

    try {
      inbox.snapshot = {
        ...inbox.snapshot!,
        inbox: [],
        counts: {
          ...inbox.snapshot!.counts,
          needsYou: 0,
          inbox: 0,
          questions: 0,
        },
      };
      renderPage();
      expect(await screen.findByText("You’re caught up")).toBeTruthy();
      expect(
        screen.queryByRole("group", { name: "Filter by space" }),
      ).toBeNull();
      expect(screen.getByText("Recent")).toBeTruthy();
    } finally {
      localStorage.removeItem("omnyo.interfaceDetail");
    }
  });

  it("keeps the primary recovery action visible and discloses secondary actions", async () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");

    try {
      renderPage();

      const row = (await screen.findByText("Recover failed run")).closest(
        "li",
      )!;

      const item = within(row);
      expect(item.queryByText("Archive")).toBeNull();
      expect(item.getByText("Retry")).toBeTruthy();
      fireEvent.click(item.getByText("Details"));
      expect(item.getByText("Archive")).toBeTruthy();
      expect(item.getByText("Open")).toBeTruthy();
    } finally {
      localStorage.removeItem("omnyo.interfaceDetail");
    }
  });
  it("drags a chat row into the main view but not its buttons", async () => {
    renderPageInMain({ layout: null });

    const row = (await screen.findByText("Approve the outline")).closest("li");

    if (row === null) throw new Error("Missing chat row");
    fireEvent.pointerDown(within(row).getByRole("button", { name: "Open" }), {
      button: 0,
    });
    expect(dragMocks.begin).not.toHaveBeenCalled();
    fireEvent.pointerDown(row, { button: 0, clientX: 400, clientY: 100 });
    expect(dragMocks.begin).toHaveBeenCalledTimes(1);

    const config = dragMocks.begin.mock.calls[0]?.[0];

    if (config === undefined) throw new Error("Expected split drag config");

    expect(config.ghostLabel).toBe("Approve the outline");
    expect(config.renderGhost).toBe(true);
    expect(config.cancelSidebarReorderOnEngage).toBe(false);
    expect(config.shouldEngage(408, 100)).toBe(false);
    expect(config.shouldEngage(400, 120)).toBe(true);
    expect(config.fallback).toEqual({
      paneId: "__needs-you-main__",
      container: screen.getByRole("main"),
    });
    expect(config.decide("__needs-you-main__", "right")).toEqual({
      zone: "right",
      label: "Split right",
    });

    act(() => {
      config.onDrop({ paneId: "__needs-you-main__", zone: "right" });
    });
    expect(screen.getByTestId("route").textContent).toBe(
      "/projects/proj_1/threads/thr_wait",
    );
  });

  it("splits focusedPaneId when a 2-pane layout is stored and zero DOM panes exist", async () => {
    const { store } = renderPageInMain({ layout: twoPaneLayout("pane-2") });

    expect(document.querySelectorAll("[data-split-pane-id]")).toHaveLength(0);

    const row = (await screen.findByText("Approve the outline")).closest("li");

    if (row === null) throw new Error("Missing chat row");
    fireEvent.pointerDown(row, { button: 0, clientX: 400, clientY: 100 });

    const config = dragMocks.begin.mock.calls[0]?.[0];

    if (config === undefined) throw new Error("Expected split drag config");

    expect(config.fallback).toEqual({
      paneId: "pane-2",
      container: screen.getByRole("main"),
    });
    expect(config.decide("pane-2", "right")).toEqual({
      zone: "right",
      label: "Split right",
    });

    act(() => {
      config.onDrop({ paneId: "pane-2", zone: "right" });
    });

    const next = store.get(splitLayoutAtom)!;
    expect(countPanes(next.root)).toBe(3);
    expect(findPaneByThread(next.root, "proj_1", "thr_wait")?.paneId).toBe(
      next.focusedPaneId,
    );
    expect(screen.getByTestId("route").textContent).toBe(
      "/projects/proj_1/threads/thr_wait",
    );
  });

  it("replaces, focuses existing, and respects width limits on 2-pane Needs-you fallback drops", async () => {
    const toastSpy = vi
      .spyOn(appToast, "message")
      .mockImplementation(() => "toast-id");

    const { store } = renderPageInMain({
      layout: twoPaneLayout("pane-2"),
      workspaceWidth: 700,
    });

    const row = (await screen.findByText("Approve the outline")).closest("li");

    if (row === null) throw new Error("Missing chat row");
    fireEvent.pointerDown(row, { button: 0, clientX: 400, clientY: 100 });
    const config = dragMocks.begin.mock.calls[0]?.[0];

    if (config === undefined) throw new Error("Expected split drag config");

    act(() => {
      config.onDrop({ paneId: "__needs-you-main__", zone: "right" });
    });

    const replacedLayout = store.get(splitLayoutAtom)!;
    expect(countPanes(replacedLayout.root)).toBe(2);
    expect(
      findPaneByContent(replacedLayout.root, {
        kind: "thread",
        projectId: "proj_1",
        threadId: "thr_wait",
      }),
    ).not.toBeNull();
    expect(toastSpy).toHaveBeenCalledWith(PANE_LIMIT_TOAST_MESSAGE);

    cleanup();
    dragMocks.begin.mockClear();

    const { store: centerStore } = renderPageInMain({
      layout: twoPaneLayout("pane-2"),
    });

    const failRow = (await screen.findByText("Recover failed run")).closest(
      "li",
    );

    if (failRow === null) throw new Error("Missing failed row");
    fireEvent.pointerDown(failRow, { button: 0, clientX: 400, clientY: 100 });
    const failConfig = dragMocks.begin.mock.calls[0]?.[0];

    if (failConfig === undefined) throw new Error("Expected split drag config");

    expect(failConfig.decide("pane-2", "center")).toEqual({
      zone: "center",
      label: "Replace this chat",
    });

    act(() => {
      failConfig.onDrop({ paneId: "__needs-you-main__", zone: "center" });
    });

    const replaced = centerStore.get(splitLayoutAtom)!;
    expect(countPanes(replaced.root)).toBe(2);
    expect(getActiveContent(findPane(replaced.root, "pane-2")!)).toEqual({
      kind: "thread",
      projectId: "proj_1",
      threadId: "thr_problem",
    });

    cleanup();
    dragMocks.begin.mockClear();

    inbox.snapshot = {
      ...inbox.snapshot!,
      inbox: [entry("thr_existing_1", "Already open task", "needs-you")],
    };

    const { store: focusStore } = renderPageInMain({
      layout: twoPaneLayout("pane-2"),
    });

    const openRow = (await screen.findByText("Already open task")).closest(
      "li",
    );

    if (openRow === null) throw new Error("Missing open task row");
    fireEvent.pointerDown(openRow, { button: 0, clientX: 400, clientY: 100 });
    const focusConfig = dragMocks.begin.mock.calls[0]?.[0];

    if (focusConfig === undefined)
      throw new Error("Expected split drag config");

    expect(focusConfig.decide("pane-2", "right")).toEqual({
      zone: "center",
      label: "Already open — focus pane",
    });

    act(() => {
      focusConfig.onDrop({ paneId: "pane-2", zone: "center" });
    });

    const focused = focusStore.get(splitLayoutAtom)!;
    expect(countPanes(focused.root)).toBe(2);
    expect(focused.focusedPaneId).toBe("pane-1");
    expect(screen.getByTestId("route").textContent).toBe(
      "/projects/proj_1/threads/thr_existing_1",
    );
  });

  it("does not drag plugin rows that are not chats", async () => {
    setPluginSlotRegistrations(
      "team-chat",
      makePluginRegistrationSet({
        needsYouSources: [
          {
            id: "mentions",
            useItems: () => [
              {
                id: "mention",
                space: "team",
                kind: "mention",
                title: "Mention in Engineering",
                projectId: "proj_1",
                open: vi.fn(),
                dismiss: async () => () => {},
              },
            ],
          },
        ],
      }),
    );
    renderPage();

    const row = (await screen.findByText("Mention in Engineering")).closest(
      "li",
    );

    if (row === null) throw new Error("Missing mention row");
    fireEvent.pointerDown(row, { button: 0, clientX: 400, clientY: 100 });
    expect(dragMocks.begin).not.toHaveBeenCalled();
  });

  it.each(["github", "work"] as const)(
    "keeps Work ownership through Archive and Undo when %s arrives first",
    async (firstSource) => {
      const openWork = vi.fn();
      const openGithub = vi.fn();
      const dismissGithub = vi.fn(async () => () => {});

      const message = vi
        .spyOn(appToast, "message")
        .mockReturnValue("toast-review");

      const github: readonly ExperimentalNeedsYouItem[] = [
        {
          id: "github-original-id",
          space: "tools",
          kind: "review",
          title: "GitHub review",
          experimental_review: {
            repository: "Example/Work",
            number: 418,
            reviewer: "OctoCat",
            source: "github",
          },
          open: openGithub,
          dismiss: dismissGithub,
        },
      ];

      let publishArchive!: (archived: boolean) => void;

      function useWorkReviews(): readonly ExperimentalNeedsYouItem[] {
        const [archived, setArchived] = useState(false);
        useEffect(() => {
          publishArchive = setArchived;
        }, []);

        return useMemo<readonly ExperimentalNeedsYouItem[]>(
          () => [
            {
              id: "work-original-id",
              space: "work",
              kind: "review",
              title: "Work review",
              experimental_review: {
                repository: "example/work",
                number: 418,
                reviewer: "octocat",
                source: "work",
                archived,
              },
              open: openWork,
              dismiss: async () => {
                setArchived(true);

                return () => setArchived(false);
              },
            },
          ],
          [archived],
        );
      }

      const registrations = {
        work: () =>
          setPluginSlotRegistrations(
            "tasks",
            makePluginRegistrationSet({
              needsYouSources: [{ id: "reviews", useItems: useWorkReviews }],
            }),
          ),
        github: () =>
          setPluginSlotRegistrations(
            "workspace-github",
            makePluginRegistrationSet({
              needsYouSources: [{ id: "reviews", useItems: () => github }],
            }),
          ),
      };

      registrations[firstSource]();
      renderPage();
      await screen.findByText(
        firstSource === "work" ? "Work review" : "GitHub review",
      );
      await act(async () =>
        registrations[firstSource === "work" ? "github" : "work"](),
      );
      await screen.findByText("Work review");
      await act(async () => publishArchive(true));
      await waitFor(() => expect(screen.queryByText("Work review")).toBeNull());
      expect(screen.queryByText("GitHub review")).toBeNull();
      await act(async () => publishArchive(false));
      const title = await screen.findByText("Work review");
      expect(screen.queryByText("GitHub review")).toBeNull();
      expect(screen.getByRole("button", { name: "All, 3" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Work, 1" })).toBeTruthy();
      const row = title.closest("li");

      if (row === null) throw new Error("Missing Work review row");
      expect(row.getAttribute("data-needs-you-item")).toBe("work-original-id");
      fireEvent.click(within(row).getByRole("button", { name: "Open" }));
      expect(openWork).toHaveBeenCalledOnce();
      expect(openGithub).not.toHaveBeenCalled();
      fireEvent.click(within(row).getByRole("button", { name: "Archive" }));
      await waitFor(() => expect(screen.queryByText("Work review")).toBeNull());
      expect(screen.queryByText("GitHub review")).toBeNull();
      expect(screen.getByRole("button", { name: "All, 2" })).toBeTruthy();
      expect(dismissGithub).not.toHaveBeenCalled();
      await act(async () => message.mock.calls[0]?.[1]?.undo?.());
      await screen.findByText("Work review");
      expect(screen.queryByText("GitHub review")).toBeNull();
      expect(screen.getByRole("button", { name: "All, 3" })).toBeTruthy();
    },
  );

  it("keeps a GitHub review archived when Work arrives and restores Work on Undo", async () => {
    const message = vi
      .spyOn(appToast, "message")
      .mockReturnValue("toast-review");

    const shared = {
      repository: "example/work",
      number: 418,
      reviewer: "octocat",
    };

    function useGithubReviews({
      includeArchivedReviewClaims = false,
    }: {
      includeArchivedReviewClaims?: boolean;
    } = {}): readonly ExperimentalNeedsYouItem[] {
      const [archived, setArchived] = useState(false);

      return archived && !includeArchivedReviewClaims
        ? []
        : [
            {
              id: "github-review",
              space: "tools",
              kind: "review",
              title: "GitHub review",
              since: 20,
              experimental_review: { ...shared, source: "github", archived },
              open: vi.fn(),
              dismiss: async () => {
                setArchived(true);

                return () => setArchived(false);
              },
            },
          ];
    }

    setPluginSlotRegistrations(
      "workspace-github",
      makePluginRegistrationSet({
        needsYouSources: [{ id: "reviews", useItems: useGithubReviews }],
      }),
    );
    renderPage();

    const row = (await screen.findByText("GitHub review")).closest("li");

    if (row === null) throw new Error("Missing GitHub review row");
    fireEvent.click(within(row).getByRole("button", { name: "Archive" }));
    await waitFor(() => {
      expect(screen.queryByText("GitHub review")).toBeNull();
      expect(message).toHaveBeenCalledOnce();
    });

    await act(async () => {
      setPluginSlotRegistrations(
        "tasks",
        makePluginRegistrationSet({
          needsYouSources: [
            {
              id: "reviews",
              useItems: () => [
                {
                  id: "work-review",
                  space: "work",
                  kind: "review",
                  title: "Work review",
                  since: 10,
                  experimental_review: { ...shared, source: "work" },
                  open: vi.fn(),
                  dismiss: async () => () => {},
                },
              ],
            },
          ],
        }),
      );
    });
    expect(screen.queryByText("Work review")).toBeNull();
    expect(screen.getByRole("button", { name: "All, 2" })).toBeTruthy();

    await act(async () => message.mock.calls[0]?.[1]?.undo?.());
    await screen.findByText("Work review");
    expect(screen.queryByText("GitHub review")).toBeNull();
  });

  it("combines inbox and plugin items and filters by space", async () => {
    const team: readonly ExperimentalNeedsYouItem[] = [
      {
        id: "mention",
        space: "team",
        kind: "mention",
        title: "Mention in Engineering",
        open: vi.fn(),
        dismiss: async () => () => {},
      },
    ];

    const actions: readonly ExperimentalNeedsYouItem[] = [
      {
        id: "permission",
        space: "tools",
        kind: "action",
        title: "Review deployment proposal",
        open: vi.fn(),
        dismiss: async () => () => {},
      },
    ];

    setPluginSlotRegistrations(
      "team-chat",
      makePluginRegistrationSet({
        needsYouSources: [{ id: "mentions", useItems: () => team }],
      }),
    );
    setPluginSlotRegistrations(
      "workdesk",
      makePluginRegistrationSet({
        needsYouSources: [{ id: "actions", useItems: () => actions }],
      }),
    );
    renderPage();

    await screen.findByText("Review deployment proposal");
    expect(screen.getByRole("region", { name: "Agents waiting" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Failed" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "All, 4" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Team, 1" }));
    expect(screen.queryByText("Approve the outline")).toBeNull();
    expect(screen.queryByText("Review deployment proposal")).toBeNull();
    const row = screen.getByText("Mention in Engineering").closest("li");

    if (row === null) throw new Error("Missing mention row");
    fireEvent.keyDown(row, { key: "Enter" });
    expect(team[0]?.open).toHaveBeenCalledOnce();
  });

  it.each(["failed", "changed"])(
    "removes a waiting row and its count immediately, then restores it on %s archive",
    async (outcome) => {
      const request =
        createDeferredPromise<
          Awaited<ReturnType<typeof sdk.experimental_inbox.act>>
        >();

      vi.spyOn(sdk.experimental_inbox, "act").mockReturnValue(request.promise);
      const error = vi.spyOn(appToast, "error").mockReturnValue("failure");
      renderPage();

      const section = screen.getByRole("region", { name: "Agents waiting" });
      fireEvent.click(within(section).getByRole("button", { name: "Archive" }));
      expect(screen.queryByText("Approve the outline")).toBeNull();
      expect(screen.getByRole("button", { name: "All, 1" })).toBeTruthy();
      await act(async () => {
        if (outcome === "failed") request.reject(new Error("offline"));
        else request.resolve({ entry: null, moveId: null });
      });
      expect(error).toHaveBeenCalledOnce();
      expect(screen.getByText("Approve the outline")).toBeTruthy();
      expect(screen.getByRole("button", { name: "All, 2" })).toBeTruthy();
    },
  );

  it("hides plugin items while archiving and restores just the failed item", async () => {
    const dismiss = createDeferredPromise<() => void>();

    const team = ["Engineering", "Support"].map(
      (title) =>
        ({
          id: title,
          space: "team",
          kind: "mention",
          title,
          open: vi.fn(),
          dismiss: () => dismiss.promise,
        }) as const,
    );

    setPluginSlotRegistrations(
      "team-chat",
      makePluginRegistrationSet({
        needsYouSources: [{ id: "mentions", useItems: () => team }],
      }),
    );
    vi.spyOn(appToast, "error").mockReturnValue("failure");
    renderPage();
    const row = (await screen.findByText("Engineering")).closest("li");

    if (!row) throw new Error("Missing mention row");
    fireEvent.click(within(row).getByRole("button", { name: "Archive" }));
    expect(screen.queryByText("Engineering")).toBeNull();
    expect(screen.getByText("Support")).toBeTruthy();
    await act(async () => dismiss.reject(new Error("offline")));
    expect(screen.getByText("Engineering")).toBeTruthy();
  });

  it("restores plugin items during Undo without hiding a newer mention if Undo fails", async () => {
    const undo = createDeferredPromise<void>();
    const message = vi.spyOn(appToast, "message").mockReturnValue("archived");
    const error = vi.spyOn(appToast, "error").mockReturnValue("failure");

    const publish = (since: number) => {
      const items: readonly ExperimentalNeedsYouItem[] = [
        {
          id: "engineering",
          space: "team",
          kind: "mention",
          since,
          title: `Mention ${since}`,
          open: vi.fn(),
          dismiss: async () => () => undo.promise,
        },
      ];

      setPluginSlotRegistrations(
        "team-chat",
        makePluginRegistrationSet({
          needsYouSources: [{ id: "mentions", useItems: () => items }],
        }),
      );
    };

    publish(1);
    renderPage();
    const row = (await screen.findByText("Mention 1")).closest("li");

    if (!row) throw new Error("Missing mention row");
    fireEvent.click(within(row).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(message).toHaveBeenCalledOnce());
    expect(screen.queryByText("Mention 1")).toBeNull();
    act(() => message.mock.calls[0]?.[1]?.undo?.());
    expect(screen.getByText("Mention 1")).toBeTruthy();
    act(() => publish(2));
    await screen.findByText("Mention 2");
    await act(async () => undo.reject(new Error("offline")));
    expect(error).toHaveBeenCalledOnce();
    expect(screen.getByText("Mention 2")).toBeTruthy();
    expect(screen.queryByText("Mention 1")).toBeNull();
  });

  it("archives through the exact inbox action and restores it with Undo", async () => {
    const act = vi.spyOn(sdk.experimental_inbox, "act").mockResolvedValue({
      moveId: "move_1",
      entry: null,
    });

    const undo = vi.spyOn(sdk.experimental_inbox, "undo").mockResolvedValue({
      moveId: null,
      entry: null,
    });

    const message = vi.spyOn(appToast, "message").mockReturnValue("toast_1");
    renderPage();

    const section = screen.getByRole("region", { name: "Agents waiting" });
    fireEvent.click(within(section).getByRole("button", { name: "Archive" }));
    await waitFor(() =>
      expect(screen.queryByText("Approve the outline")).toBeNull(),
    );
    expect(act).toHaveBeenCalledWith({
      request: {
        action: "archive",
        threadId: "thr_wait",
        latch: "displayed",
        displayedReceiptIds: [],
        stopRunning: false,
      },
    });

    await waitFor(() => expect(message).toHaveBeenCalledOnce());
    message.mock.calls[0]?.[1]?.undo?.();
    await screen.findByText("Approve the outline");
    expect(undo).toHaveBeenCalledWith({ moveId: "move_1" });
  });

  it("opens a toast's details in Recent without consuming notification history", async () => {
    const notificationId = recordNotification({
      title: "A previously recorded warning",
      tone: "warning",
      description: null,
      createdAt: Date.now(),
      actions: [],
      persistent: false,
      toastId: null,
    });

    openNotificationCenter(notificationId);
    renderPage();

    const notification = await screen.findByText(
      "A previously recorded warning",
    );

    expect(notification.closest("li")?.getAttribute("data-focused")).toBe(
      "true",
    );
    expect(getNotificationCenterState().open).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Items" }));
    expect(screen.getByText("Approve the outline")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Recent" }));
    expect(screen.getByText("A previously recorded warning")).toBeTruthy();
  });

  it("shows toast history in Recent and clears it there", () => {
    recordNotification({
      title: "A previous error",
      tone: "error",
      description: null,
      createdAt: Date.now(),
      actions: [],
      persistent: false,
      toastId: null,
    });
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Recent" }));
    expect(screen.getByText("A previous error")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(screen.queryByText("A previous error")).toBeNull();
  });

  it("sorts items within each section newest-to-oldest", async () => {
    inbox.snapshot = {
      revision: "rev_order",
      generatedAt: Date.now(),
      inbox: [
        {
          ...entry("thr_old", "Older inbox question", "needs-you"),
          sortAt: 100,
        },
        {
          ...entry("thr_new", "Newer inbox question", "needs-you"),
          sortAt: 300,
        },
      ],
      waiting: [],
      running: [],
      shelf: [],
      counts: {
        needsYou: 2,
        inbox: 2,
        questions: 2,
        running: 0,
        waiting: 0,
        onYou: [],
        nextBackAt: null,
      },
      lastMove: null,
    };

    const pluginItems: readonly ExperimentalNeedsYouItem[] = [
      {
        id: "plug_mid",
        space: "tools",
        kind: "waiting",
        title: "Middle plugin item",
        since: 200,
        open: vi.fn(),
        dismiss: async () => () => {},
      },
      {
        id: "plug_newest",
        space: "tools",
        kind: "waiting",
        title: "Newest plugin item",
        since: 400,
        open: vi.fn(),
        dismiss: async () => () => {},
      },
    ];

    setPluginSlotRegistrations(
      "workdesk",
      makePluginRegistrationSet({
        needsYouSources: [{ id: "actions", useItems: () => pluginItems }],
      }),
    );

    renderPage();

    const section = await screen.findByRole("region", {
      name: "Agents waiting",
    });

    const titles = within(section)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);

    expect(titles).toEqual([
      "Newest plugin item",
      "Newer inbox question",
      "Middle plugin item",
      "Older inbox question",
    ]);
  });

  it("retries all failed items from the Failed section header", async () => {
    const continueAll = vi
      .spyOn(sdk.threads, "experimental_continueAll")
      .mockResolvedValue({
        results: [
          {
            threadId: "thr_problem",
            outcome: "sent",
            queuedMessageId: null,
            message: null,
          },
        ],
      });

    renderPage();

    const failedSection = await screen.findByRole("region", { name: "Failed" });
    fireEvent.click(
      within(failedSection).getByRole("button", { name: "Retry all" }),
    );
    await waitFor(() => expect(continueAll).toHaveBeenCalledOnce());
  });

  it("displays failure errorCode badge and deduplicates identical Failed causes", async () => {
    inbox.snapshot = {
      revision: "rev_failed",
      generatedAt: Date.now(),
      inbox: [
        {
          ...entry("thr_coded_fail", "Failing task", "failed"),
          reason: {
            threadId: "thr_coded_fail",
            kind: "failure",
            text: "Failed: Upstream request timed out [provider_timeout]",
          },
          card: {
            kind: "problem",
            causes: [
              {
                receiptId: "rcpt_dup_1",
                cause: "problem",
                threadId: "thr_coded_fail",
                fromTitle: null,
                summary: "Failed: Upstream request timed out",
                at: 100,
              },
              {
                receiptId: "rcpt_dup_2",
                cause: "problem",
                threadId: "thr_coded_fail",
                fromTitle: null,
                summary: "Upstream request timed out [provider_timeout]",
                at: 100,
              },
              {
                receiptId: "rcpt_unique",
                cause: "result",
                threadId: "thr_coded_fail",
                fromTitle: null,
                summary: "Retry limit reached",
                at: 100,
              },
            ],
            primary: {
              kind: "resume",
              targetThreadId: "thr_coded_fail",
              targetTitle: null,
            },
            actions: ["archive", "reply"],
            questionIds: [],
            questionMode: null,
            questionFrom: null,
            snoozedQuestionUntil: null,
            stillOnYou: null,
            notAssessed: null,
            failure: {
              threadId: "thr_coded_fail",
              reason: "Upstream request timed out",
              errorCode: "provider_timeout",
              queuedCount: 0,
              scheduledCount: 0,
            },
            since: 100,
          },
        },
      ],
      waiting: [],
      running: [],
      shelf: [],
      counts: {
        needsYou: 1,
        inbox: 1,
        questions: 0,
        running: 0,
        waiting: 0,
        onYou: [],
        nextBackAt: null,
      },
      lastMove: null,
    };

    renderPage();

    const failedSection = await screen.findByRole("region", { name: "Failed" });
    expect(within(failedSection).getByText("Failing task")).toBeTruthy();
    expect(
      within(failedSection).getByText("Upstream request timed out"),
    ).toBeTruthy();
    expect(within(failedSection).getByText("provider_timeout").tagName).toBe(
      "CODE",
    );
    expect(
      within(failedSection).queryByText("Failed: Upstream request timed out"),
    ).toBeNull();
    expect(within(failedSection).getByText("Retry limit reached")).toBeTruthy();
  });

  it("starts Needs You triage mode for waiting items while failed items open normal thread URLs", async () => {
    renderPage();

    const waitingSection = await screen.findByRole("region", {
      name: "Agents waiting",
    });

    fireEvent.click(
      within(waitingSection).getByRole("button", { name: /Start triage/u }),
    );
    expect(screen.getByTestId("route").textContent).toBe(
      "/projects/proj_1/threads/thr_wait?triage=needs-you",
    );

    const failedSection = screen.getByRole("region", { name: "Failed" });
    fireEvent.click(
      within(failedSection).getByRole("button", { name: "Open" }),
    );
    expect(screen.getByTestId("route").textContent).toBe(
      "/projects/proj_1/threads/thr_problem",
    );
  });

  it("offers both watch decisions and a working choice while excluding reply-only blockers", async () => {
    const workingAsk: InboxEntry = {
      ...entry("thr_working_ask", "Confirm deploy window", "working"),
      sortAt: 300,
      card: {
        kind: "question",
        causes: [],
        primary: { kind: "answer" },
        actions: ["archive", "wait", "reply", "shelf"],
        questionIds: ["q_opt"],
        questionMode: "optional",
        questionFrom: null,
        snoozedQuestionUntil: null,
        stillOnYou: null,
        notAssessed: null,
        failure: null,
        since: 300,
      },
    };

    const blocked: InboxEntry = {
      ...entry("thr_blocked", "Approve external prerequisite", "blocked"),
      sortAt: 200,
      card: {
        kind: "problem",
        causes: [],
        primary: { kind: "reply", waiterTitles: [] },
        actions: ["archive", "reply", "shelf"],
        questionIds: [],
        questionMode: null,
        questionFrom: null,
        snoozedQuestionUntil: null,
        stillOnYou: null,
        notAssessed: null,
        failure: null,
        since: 200,
      },
    };

    const watch: InboxEntry = {
      ...entry("thr_watch", "Monitor logs", "needs-you"),
      reason: { threadId: "thr_watch", kind: "decision", text: "Watch logs?" },
      card: {
        ...blocked.card!,
        kind: "result",
        primary: {
          kind: "accept-proposal",
          proposalKind: "watch",
          label: "Watch logs?",
          waitId: "watch-1",
          checks: ["command:machine:read Logs", "command:machine:read logs"],
        },
      },
    };

    inbox.snapshot = {
      revision: "rev_unified",
      generatedAt: Date.now(),
      inbox: [workingAsk, blocked, watch],
      waiting: [],
      running: [],
      shelf: [],
      counts: {
        needsYou: 2,
        inbox: 3,
        questions: 1,
        running: 0,
        waiting: 0,
        onYou: [],
        nextBackAt: null,
      },
      lastMove: null,
    };

    renderPage();

    const waitingSection = await screen.findByRole("region", {
      name: "Agents waiting",
    });

    expect(screen.getByRole("button", { name: "All, 2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Agents, 2" })).toBeTruthy();

    const workingRow = within(waitingSection)
      .getByText("Confirm deploy window")
      .closest("li");

    expect(
      within(waitingSection).queryByText("Approve external prerequisite"),
    ).toBeNull();

    const watchRow = within(waitingSection)
      .getByText("Monitor logs")
      .closest("li");

    if (!workingRow || !watchRow) throw new Error("Missing expected rows");

    for (const name of ["Approve", "Deny"])
      expect(within(watchRow).getByRole("button", { name })).toBeTruthy();

    for (const check of [
      "command:machine:read Logs",
      "command:machine:read logs",
    ])
      expect(within(watchRow).getByText(check)).toBeTruthy();

    fireEvent.click(within(workingRow).getByRole("button", { name: "Open" }));
    expect(screen.getByTestId("route").textContent).toBe(
      "/projects/proj_1/threads/thr_working_ask?triage=needs-you",
    );

    fireEvent.click(within(watchRow).getByRole("button", { name: "Open" }));
    expect(screen.getByTestId("route").textContent).toBe(
      "/projects/proj_1/threads/thr_watch?triage=needs-you",
    );
  });
});
