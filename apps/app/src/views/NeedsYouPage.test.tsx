// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useMemo, useState } from "react";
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

  return <output data-testid="route">{location.pathname}</output>;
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

      function useWorkReviews(): readonly ExperimentalNeedsYouItem[] {
        const [archived, setArchived] = useState(false);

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
});
