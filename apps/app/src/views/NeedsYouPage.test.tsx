// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InboxEntry, InboxSnapshot } from "@omnyo/domain";
import type { ExperimentalNeedsYouItem } from "@omnyo/plugin-sdk";
import { useLocation } from "react-router-dom";
import { NeedsYouHost } from "@/components/notifications/NeedsYouHost";
import { SidebarProvider } from "@/components/ui/sidebar";
import { appToast } from "@/components/ui/app-toast";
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

const inbox = vi.hoisted(() => ({
  snapshot: null as InboxSnapshot | null,
  refresh: vi.fn(),
}));

vi.mock("@/hooks/queries/use-inbox-snapshot", () => ({
  useInboxSnapshot: () => ({
    snapshot: inbox.snapshot,
    refresh: inbox.refresh,
    status: "ready",
  }),
}));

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
    { router: { initialEntries: [path] }, tooltip: true },
  );
}

beforeEach(() => {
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
      badge: false,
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
      badge: false,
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

  it("includes blocked and working root-question inbox entries under Agents waiting and routes each appropriately", async () => {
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

    inbox.snapshot = {
      revision: "rev_unified",
      generatedAt: Date.now(),
      inbox: [workingAsk, blocked],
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

    renderPage();

    const waitingSection = await screen.findByRole("region", {
      name: "Agents waiting",
    });

    expect(screen.getByRole("button", { name: "All, 2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Agents, 2" })).toBeTruthy();

    const workingRow = within(waitingSection)
      .getByText("Confirm deploy window")
      .closest("li");

    const blockedRow = within(waitingSection)
      .getByText("Approve external prerequisite")
      .closest("li");

    if (!workingRow || !blockedRow) throw new Error("Missing expected rows");

    fireEvent.click(within(workingRow).getByRole("button", { name: "Open" }));
    expect(screen.getByTestId("route").textContent).toBe(
      "/projects/proj_1/threads/thr_working_ask?triage=needs-you",
    );

    fireEvent.click(within(blockedRow).getByRole("button", { name: "Open" }));
    expect(screen.getByTestId("route").textContent).toBe(
      "/projects/proj_1/threads/thr_blocked",
    );
  });
});
