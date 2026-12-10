// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  makeThreadListEntry,
  makeThreadWorkSummary,
} from "@omnyo/test-helpers/domain-fixtures";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import {
  Sidebar,
  SidebarInset,
  SidebarProvider,
} from "@/components/ui/sidebar";
import type { InboxEntry, InboxSnapshot } from "@omnyo/domain";
import type { ExperimentalNeedsYouItem } from "@omnyo/plugin-sdk";
import { NeedsYouHost } from "@/components/notifications/NeedsYouHost";
import { INBOX_SNAPSHOT_QUERY_KEY } from "@/hooks/cache-owners/inbox-snapshot-cache-owner";
import { sidebarNavigationQueryKey } from "@/hooks/queries/query-keys";
import { NEEDS_YOU_ROUTE_PATH } from "@/lib/needs-you-model";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { sdk } from "@/lib/sdk";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { AppPageHeader } from "./AppPageHeader";
import { WindowLeftColumnTopRow } from "./WindowTopRowControls";

type TestThread = ReturnType<typeof makeThreadListEntry>;

function makeAttentionThread({
  id,
  projectId,
  label,
}: {
  id: string;
  projectId: string;
  label: "needs-you" | "failed";
}): TestThread {
  return makeThreadListEntry({
    id,
    projectId,
    work: makeThreadWorkSummary({
      primary: { label, reason: { code: label, text: label } },
    }),
  });
}

function installNavigationData(
  queryClient: QueryClient,
  threadsByProject: { p1?: TestThread[]; p2?: TestThread[] },
) {
  const nav = makeSidebarBootstrapResponse({
    projects: [
      makeProjectWithThreadsResponse({
        id: "proj_1",
        name: "One",
        threads: threadsByProject.p1 ?? [],
      }),
      makeProjectWithThreadsResponse({
        id: "proj_2",
        name: "Two",
        threads: threadsByProject.p2 ?? [],
      }),
    ],
  });

  queryClient.setQueryData(sidebarNavigationQueryKey(), nav);
}

function PathProbe() {
  return <div data-testid="path">{useLocation().pathname}</div>;
}

function TopRowHarness({
  threadsByProject = {},
  initialOpen = true,
  ownsWindowTopLeft = true,
  inboxSnapshot = null,
}: {
  threadsByProject?: {
    p1?: TestThread[];
    p2?: TestThread[];
  };
  initialOpen?: boolean;
  ownsWindowTopLeft?: boolean;
  inboxSnapshot?: InboxSnapshot | null;
}) {
  const [open, setOpen] = useState(initialOpen);

  const [queryClient] = useState(() => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });

    installNavigationData(client, threadsByProject);

    if (inboxSnapshot !== null) {
      client.setQueryData(INBOX_SNAPSHOT_QUERY_KEY, inboxSnapshot);
    }

    return client;
  });

  const shell = (
    <SidebarProvider
      open={open}
      onOpenChange={setOpen}
      collapsedRailWidth="5.25rem"
      framed
    >
      <Sidebar>
        <WindowLeftColumnTopRow />
      </Sidebar>
      <SidebarInset>
        <AppPageHeader
          ownsWindowTopLeft={ownsWindowTopLeft}
          center={<span>Pane title</span>}
        />
        <PathProbe />
      </SidebarInset>
    </SidebarProvider>
  );

  return (
    <CompactViewportOverrideProvider isCompactViewport={false}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/proj_1/threads/thr_1"]}>
          <TooltipProvider delayDuration={0}>
            <AppCommandProvider>
              <RouteNavigationProvider>
                {inboxSnapshot !== null ? (
                  <NeedsYouHost enabled>{shell}</NeedsYouHost>
                ) : (
                  shell
                )}
              </RouteNavigationProvider>
            </AppCommandProvider>
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </CompactViewportOverrideProvider>
  );
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
});

describe("WindowTopRowControls & NeedsYouPill (M3)", () => {
  it("renders toggle, Back, Forward and Needs-you pill summing across all projects, and hides segments/pill at 0", () => {
    const view = render(
      <TopRowHarness
        threadsByProject={{
          p1: [
            makeAttentionThread({
              id: "t_need_1",
              projectId: "proj_1",
              label: "needs-you",
            }),
          ],
          p2: [
            makeAttentionThread({
              id: "t_need_2",
              projectId: "proj_2",
              label: "needs-you",
            }),
            makeAttentionThread({
              id: "t_fail_1",
              projectId: "proj_2",
              label: "failed",
            }),
          ],
        }}
      />,
    );

    const topRow = screen.getByTestId("window-left-top-row");
    const toggle = within(topRow).getByRole("button", { name: "Hide sidebar" });
    const back = within(topRow).getByRole("button", { name: "Back" });
    const forward = within(topRow).getByRole("button", { name: "Forward" });
    const pill = within(topRow).getByTestId("needs-you-pill");

    expect(
      toggle.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      back.compareDocumentPosition(forward) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      forward.compareDocumentPosition(pill) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(pill.getAttribute("aria-label")).toBe("Needs you: 2. Failed: 1.");
    expect(pill.querySelector("[data-needs-you-count]")?.textContent).toBe("2");
    expect(pill.querySelector("[data-failed-count]")?.textContent).toBe("1");

    view.unmount();

    render(<TopRowHarness threadsByProject={{}} />);
    const emptyPill = screen.getByTestId("needs-you-pill");
    expect(emptyPill.getAttribute("aria-label")).toBe("Needs you");
    expect(emptyPill.querySelector("[data-needs-you-count]")).toBeNull();
    expect(emptyPill.querySelector("[data-failed-count]")).toBeNull();
  });

  it("hides only the 0 segment when either needs or failed is non-zero", () => {
    render(
      <TopRowHarness
        threadsByProject={{
          p1: [
            makeAttentionThread({
              id: "t_fail_1",
              projectId: "proj_1",
              label: "failed",
            }),
          ],
        }}
      />,
    );

    const pill = screen.getByTestId("needs-you-pill");
    expect(pill.getAttribute("aria-label")).toBe("Needs you: 0. Failed: 1.");
    expect(pill.querySelector("[data-needs-you-count]")).toBeNull();
    expect(pill.querySelector("[data-failed-count]")?.textContent).toBe("1");
  });

  it("moves toggle, Back, Forward and Pill into leftmost pane header when sidebar list is hidden", async () => {
    render(
      <TopRowHarness
        threadsByProject={{
          p1: [
            makeAttentionThread({
              id: "t_need_1",
              projectId: "proj_1",
              label: "needs-you",
            }),
          ],
        }}
      />,
    );

    const headerRow = screen.getByTestId("app-page-header-content-row");
    expect(
      within(headerRow).queryByTestId("window-top-row-controls"),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));

    const topRow = screen.getByTestId("window-left-top-row");
    expect(within(topRow).queryByTestId("window-top-row-controls")).toBeNull();

    const controls = within(headerRow).getByTestId("window-top-row-controls");
    const show = within(controls).getByRole("button", { name: "Show sidebar" });
    const back = within(controls).getByRole("button", { name: "Back" });
    const forward = within(controls).getByRole("button", { name: "Forward" });
    const pill = within(controls).getByTestId("needs-you-pill");

    expect(
      show.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      back.compareDocumentPosition(forward) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      forward.compareDocumentPosition(pill) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(pill);
    await waitFor(() =>
      expect(screen.getByTestId("path").textContent).toBe(NEEDS_YOU_ROUTE_PATH),
    );
  });

  it("counts blocked and working-question inbox entries and clarifies non-agent plugin counts in the tooltip", async () => {
    const makeEntry = (
      id: string,
      state: InboxEntry["state"],
      card: InboxEntry["card"] = null,
    ): InboxEntry => ({
      threadId: id,
      projectId: "proj_1",
      title: id,
      state,
      shelved: false,
      automationId: null,
      reason: { threadId: id, kind: "question", text: "Need input" },
      recap: null,
      archiveReady: false,
      optionalQuestion: null,
      pendingResults: 0,
      view: "inbox",
      card,
      waiting: null,
      running: null,
      runs: null,
      incident: null,
      sortAt: 100,
      latch: `latch_${id}`,
    });

    const snapshot: InboxSnapshot = {
      revision: "rev_pill",
      generatedAt: 100,
      inbox: [
        makeEntry("thr_blocked", "blocked"),
        makeEntry("thr_working_ask", "working", {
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
          since: 100,
        }),
        makeEntry("thr_failed", "failed"),
      ],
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

    vi.spyOn(sdk.experimental_inbox, "snapshot").mockResolvedValue(snapshot);

    const teamItems: readonly ExperimentalNeedsYouItem[] = [
      {
        id: "dm_1",
        space: "team",
        kind: "mention",
        title: "DM from teammate",
        open: vi.fn(),
        dismiss: async () => () => {},
      },
    ];

    setPluginSlotRegistrations(
      "team-chat",
      makePluginRegistrationSet({
        needsYouSources: [{ id: "mentions", useItems: () => teamItems }],
      }),
    );

    render(<TopRowHarness inboxSnapshot={snapshot} />);

    const pill = await screen.findByTestId("needs-you-pill");
    await waitFor(() =>
      expect(pill.getAttribute("aria-label")).toBe("Needs you: 3. Failed: 1."),
    );
    expect(pill.querySelector("[data-needs-you-count]")?.textContent).toBe("3");
    expect(pill.querySelector("[data-failed-count]")?.textContent).toBe("1");

    fireEvent.pointerMove(pill, { pointerType: "mouse" });
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toContain("Needs you: 3. Failed: 1.");
    expect(tooltip.textContent).toContain("Agents: 3 · Team: 1");
  });
});
