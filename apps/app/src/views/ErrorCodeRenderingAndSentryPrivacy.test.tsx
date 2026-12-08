// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { captureException, getClient } from "@sentry/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InboxEntry, InboxSnapshot } from "@omnyo/domain";
import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";
import { NeedsYouHost } from "@/components/notifications/NeedsYouHost";
import { ThreadTitleMentionResourcesProvider } from "@/components/thread/ThreadTitleMentions";
import { ThreadTimelineRows } from "@/components/thread/timeline/ThreadTimelineRows";
import { SidebarProvider } from "@/components/ui/sidebar";
import { applyWebErrorReporting } from "@/lib/web-error-reporting";
import { resetNotificationStore } from "@/lib/notifications/notification-store";
import { resetPluginSlotStoreForTest } from "@/lib/plugin-slots";
import { systemRow } from "@/test/fixtures/thread-timeline-rows";
import { renderWithProviders } from "@/test/renderWithProviders";
import NeedsYouPage from "./NeedsYouPage";

const inboxState = vi.hoisted(() => ({
  snapshot: null as InboxSnapshot | null,
  refresh: vi.fn(),
}));

vi.mock("@/hooks/queries/use-inbox-snapshot", () => ({
  useInboxSnapshot: () => ({
    snapshot: inboxState.snapshot,
    refresh: inboxState.refresh,
    status: "ready",
  }),
}));

const WEB_REPORTING_TARGET = {
  dsn: "https://public@sentry.example.invalid/42",
  release: "0.46.300+regression.1",
};

function makeFailedEntry(args: {
  threadId: string;
  title: string;
  reason: string;
  errorCode: string;
  sortAt: number;
  causes: InboxEntry["card"] extends infer C
    ? C extends { causes: infer R }
      ? R
      : never
    : never;
}): InboxEntry {
  return {
    threadId: args.threadId,
    projectId: "proj_smoke",
    title: args.title,
    state: "failed",
    shelved: false,
    automationId: null,
    reason: {
      threadId: args.threadId,
      kind: "failure",
      text: `Failed: ${args.reason} [${args.errorCode}]`,
    },
    recap: null,
    archiveReady: false,
    optionalQuestion: null,
    pendingResults: 0,
    view: "inbox",
    card: {
      kind: "problem",
      causes: args.causes,
      primary: {
        kind: "resume",
        targetThreadId: args.threadId,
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
        threadId: args.threadId,
        reason: args.reason,
        errorCode: args.errorCode,
        queuedCount: 0,
        scheduledCount: 0,
      },
      since: args.sortAt,
    },
    waiting: null,
    running: null,
    runs: null,
    incident: null,
    sortAt: args.sortAt,
    latch: "displayed",
  };
}

function parseEnvelopeEvents(
  envelopeText: string,
): Array<Record<string, unknown>> {
  const parts = envelopeText.split("\n").filter((line) => line.length > 0);
  const events: Array<Record<string, unknown>> = [];

  for (let i = 1; i + 1 < parts.length; i += 2) {
    const header = JSON.parse(parts[i]!) as { type?: unknown };
    const payload = JSON.parse(parts[i + 1]!) as Record<string, unknown>;

    if (header.type === "event") events.push(payload);
  }

  return events;
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", undefined);
});

afterEach(() => {
  applyWebErrorReporting(null);
  cleanup();
  resetPluginSlotStoreForTest();
  resetNotificationStore();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Error code rendering and web Sentry privacy regression", () => {
  it("renders error-code chips in Needs You and deduplicates rewritten Failed receipts", async () => {
    inboxState.snapshot = {
      revision: "rev_smoke_needs_you",
      generatedAt: 1_000,
      inbox: [
        makeFailedEntry({
          threadId: "thr_provider_422",
          title: "Provider 422 Failure",
          reason: "Provider rejected request (HTTP 422)",
          errorCode: "provider_bad_request_422",
          sortAt: 300,
          causes: [
            {
              receiptId: "rcpt_422_1",
              cause: "problem",
              threadId: "thr_provider_422",
              fromTitle: null,
              summary:
                "Failed: Provider rejected request (HTTP 422) [provider_bad_request_422]",
              at: 300,
            },
          ],
        }),
        makeFailedEntry({
          threadId: "thr_interrupted_live",
          title: "Host Daemon Restarted Live",
          reason: "Turn interrupted because the host daemon restarted.",
          errorCode: "host_daemon_restarted",
          sortAt: 200,
          causes: [
            {
              receiptId: "rcpt_int_1",
              cause: "problem",
              threadId: "thr_interrupted_live",
              fromTitle: null,
              summary:
                "Failed: Turn interrupted because the host daemon restarted. [host_daemon_restarted]",
              at: 200,
            },
          ],
        }),
        makeFailedEntry({
          threadId: "thr_legacy_stale",
          title: "Legacy Stale Generic Row",
          reason: "Turn interrupted because the host daemon restarted.",
          errorCode: "host_daemon_restarted",
          sortAt: 100,
          causes: [
            {
              receiptId: "rcpt_leg_dup_1",
              cause: "problem",
              threadId: "thr_legacy_stale",
              fromTitle: null,
              summary:
                "Failed: Turn interrupted because the host daemon restarted. [host_daemon_restarted]",
              at: 100,
            },
            {
              receiptId: "rcpt_leg_dup_2",
              cause: "problem",
              threadId: "thr_legacy_stale",
              fromTitle: null,
              summary:
                "Failed: Turn interrupted because the host daemon restarted.",
              at: 101,
            },
            {
              receiptId: "rcpt_leg_retry",
              cause: "result",
              threadId: "thr_legacy_stale",
              fromTitle: null,
              summary: "Retry limit reached",
              at: 102,
            },
          ],
        }),
      ],
      waiting: [],
      running: [],
      shelf: [],
      counts: {
        needsYou: 3,
        inbox: 3,
        questions: 0,
        running: 0,
        waiting: 0,
        onYou: [],
        nextBackAt: null,
      },
      lastMove: null,
    };

    renderWithProviders(
      <SidebarProvider>
        <NeedsYouHost enabled>
          <NeedsYouPage />
        </NeedsYouHost>
      </SidebarProvider>,
      { router: { initialEntries: ["/needs-you"] }, tooltip: true },
    );

    const failedSection = await screen.findByRole("region", { name: "Failed" });
    expect(
      within(failedSection).getByText("Provider 422 Failure"),
    ).toBeTruthy();
    expect(
      within(failedSection).getByText("Provider rejected request (HTTP 422)"),
    ).toBeTruthy();
    expect(
      within(failedSection).getByText("provider_bad_request_422").tagName,
    ).toBe("CODE");

    const interruptedChips = within(failedSection).getAllByText(
      "host_daemon_restarted",
    );

    expect(interruptedChips).toHaveLength(2);

    for (const chip of interruptedChips) {
      expect(chip.tagName).toBe("CODE");
    }

    expect(within(failedSection).getByText("Retry limit reached")).toBeTruthy();
    expect(within(failedSection).queryByText("The turn failed.")).toBeNull();
    expect(within(failedSection).queryByText(/\bFailed:\s/)).toBeNull();
  });

  it("renders static and collapsible detail error codes in Timeline", () => {
    vi.useFakeTimers();

    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ThreadTitleMentionResourcesProvider
            sectionNamesById={new Map()}
            projectNamesById={new Map()}
            threadById={new Map()}
          >
            <ThreadTimelineRows
              timelineRows={[
                systemRow({
                  id: "err-static-interrupted",
                  systemKind: "error",
                  title: "Turn interrupted because the host daemon restarted.",
                  status: "error",
                  detail: null,
                  errorCode: "host_daemon_restarted",
                }),
                systemRow({
                  id: "err-expandable-422",
                  systemKind: "error",
                  title: "Provider rejected request",
                  status: "error",
                  detail: "PRIVATE-UPSTREAM-BETA: invalid schema",
                  errorCode: "private-vendor-code-beta_422",
                }),
              ]}
              threadRuntimeDisplayStatus="idle"
              workspaceRootPath={undefined}
            />
          </ThreadTitleMentionResourcesProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(
      screen.getByText("Turn interrupted because the host daemon restarted."),
    ).toBeTruthy();
    expect(screen.getByText("host_daemon_restarted").tagName).toBe("CODE");

    const disclosure = screen.getByRole("button", {
      name: /Provider rejected request/,
    });

    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Error code")).toBeTruthy();
    expect(screen.getByText("private-vendor-code-beta_422").tagName).toBe(
      "CODE",
    );
    expect(
      screen.getByText("PRIVATE-UPSTREAM-BETA: invalid schema"),
    ).toBeTruthy();

    fireEvent.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    act(() => {
      vi.advanceTimersByTime(MOTION_DURATION_MS.base);
    });
    expect(screen.queryByText("Error code")).toBeNull();

    fireEvent.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("private-vendor-code-beta_422").tagName).toBe(
      "CODE",
    );
  });

  it("relays classified and unclassified TypeErrors to /api/v1/system/web-errors with zero PII", async () => {
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        new Response(null, { status: 204 }),
    );

    vi.stubGlobal("fetch", fetchMock);

    applyWebErrorReporting(WEB_REPORTING_TARGET);
    const client = getClient();
    expect(client).toBeDefined();

    captureException(
      new TypeError(
        "Cannot read properties of undefined (reading 'PRIVATE-WEB-SECRET-1')",
      ),
    );
    captureException(new TypeError("PRIVATE-WEB-UNCLASSIFIED-2"));
    await client?.flush(1_000);

    expect(fetchMock).toHaveBeenCalledTimes(2);

    const emittedEvents: Array<Record<string, unknown>> = [];

    for (const call of fetchMock.mock.calls) {
      expect(call[0]).toBe("/api/v1/system/web-errors");
      const rawBody = JSON.parse(String(call[1]?.body)) as { envelope: string };
      emittedEvents.push(...parseEnvelopeEvents(rawBody.envelope));
    }

    expect(emittedEvents).toHaveLength(2);
    expect(emittedEvents[0]).toMatchObject({
      tags: { service: "web", failure_code: "web_null_dereference" },
      contexts: {
        diagnostic: {
          operation: "web-runtime",
          failureCode: "web_null_dereference",
        },
      },
      exception: {
        values: [
          {
            type: "TypeError",
            value: "Web runtime error: internal [web_null_dereference]",
          },
        ],
      },
    });

    expect(emittedEvents[1]).toMatchObject({
      tags: { service: "web" },
      exception: {
        values: [
          {
            type: "TypeError",
            value: "TypeError",
          },
        ],
      },
    });
    expect(
      (emittedEvents[1]!.tags as Record<string, unknown>).failure_code,
    ).toBeUndefined();

    for (const event of emittedEvents) {
      expect(event).not.toHaveProperty("request");
      expect(event).not.toHaveProperty("user");
      expect(event).not.toHaveProperty("breadcrumbs");
      expect(event).not.toHaveProperty("extra");
      const serialized = JSON.stringify(event);
      expect(serialized).not.toContain("PRIVATE-WEB-SECRET-1");
      expect(serialized).not.toContain("PRIVATE-WEB-UNCLASSIFIED-2");
    }
  });
});
