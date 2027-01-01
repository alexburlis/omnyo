// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExplicitWaitState,
  InboxEntry,
  InboxSnapshot,
  InboxWaitView,
} from "@omnyo/domain";
import { ComposerChromeProvider } from "@/components/promptbox/chrome/composer-chrome-registry";
import { ComposerUnifiedStrip } from "@/components/promptbox/chrome/ComposerUnifiedStrip";
import { ThreadInboxReason } from "./ThreadInboxReason";
import type { ComponentProps } from "react";

const mocks = vi.hoisted(() => ({
  snapshot: null as InboxSnapshot | null,
  ancestors: vi.fn(),
  waits: vi.fn(),
  actOnInbox: vi.fn(),
  explicitCancel: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/hooks/queries/use-inbox-snapshot", () => ({
  useInboxSnapshot: () => ({
    snapshot: mocks.snapshot,
    refresh: mocks.refresh,
  }),
}));

vi.mock("@/lib/sdk", () => ({
  sdk: {
    threads: { experimental_listAncestors: mocks.ancestors },
    experimental_inbox: {
      waits: mocks.waits,
      act: mocks.actOnInbox,
      explicitCancel: mocks.explicitCancel,
    },
  },
}));

vi.mock("@/components/ui/app-route-anchor", () => ({
  RouteAnchor: (props: ComponentProps<"a">) => <a {...props} />,
}));

vi.mock("./timeline/ConversationMessageMentions", () => ({
  PromptMentionPill: () => null,
}));

vi.mock("./ThreadTitleMentions", () => ({
  useRawThreadMentionResources: (ids: string[]) =>
    new Map(
      ids.map((id) => [
        id,
        {
          kind: "thread",
          threadId: id,
          projectId: "source-project",
          label: id === "thr_coordinator" ? "COORDINATOR PARASPEECH" : id,
        },
      ]),
    ),
  useThreadRoutePath: () => (threadId: string, projectId: string | undefined) =>
    `/projects/${projectId ?? "personal"}/threads/${threadId}`,
}));

function show(
  entry: InboxEntry | null,
  threadId = "root",
  parentThreadId: string | null = null,
  section: "all" | "waiting" = "all",
  client = new QueryClient(),
) {
  mocks.snapshot = {
    revision: "one",
    generatedAt: 0,
    inbox: entry ? [entry] : [],
    waiting: [],
    running: [],
    shelf: [],
    counts: {
      inbox: entry ? 1 : 0,
      questions: 0,
      needsYou: entry?.state === "needs-you" ? 1 : 0,
      running: 0,
      waiting: 0,
      onYou: [],
      nextBackAt: null,
    },
    lastMove: null,
  };

  return render(
    <QueryClientProvider client={client}>
      <ComposerChromeProvider enabled={section === "waiting"}>
        <ThreadInboxReason
          threadId={threadId}
          parentThreadId={parentThreadId}
          section={section}
        />
        {section === "waiting" ? (
          <ComposerUnifiedStrip showPanelsSlot={false} />
        ) : null}
      </ComposerChromeProvider>
    </QueryClientProvider>,
  );
}

function entry(overrides: Partial<InboxEntry> = {}): InboxEntry {
  return {
    threadId: "root",
    projectId: "project",
    title: "Root",
    automationId: null,
    shelved: false,
    view: "inbox",
    card: null,
    waiting: null,
    running: null,
    runs: null,
    incident: null,
    sortAt: 0,
    latch: "latch",
    state: "needs-you",
    reason: { kind: "ask", text: "Approve the change", threadId: "root" },
    recap: "The candidate is verified.",
    archiveReady: false,
    optionalQuestion: null,
    pendingResults: 1,
    ...overrides,
  };
}

function chatWait(
  id: string,
  forText: string,
  conditions: InboxWaitView["conditions"],
): InboxWaitView {
  return {
    id,
    key: id,
    generation: 1,
    kind: "chat",
    status: "live",
    forText,
    marker: "[wait]",
    deadline: null,
    nextCheckAt: null,
    checkCount: 0,
    createdBy: "agent",
    ownerAccepted: false,
    conditions,
  };
}

const confirmed = {
  waitId: "explicit-build",
  generation: 3,
  phase: "waiting",
  deadline: 1800000000000,
  nextStep: "Review the build results",
  met: 2,
  total: 3,
} satisfies NonNullable<ExplicitWaitState["current"]>;

function explicit(current: ExplicitWaitState["current"]) {
  return { waits: [], explicit: { version: 1, enabled: true, current } };
}

beforeEach(() => {
  mocks.waits.mockResolvedValue({ waits: [] });
  mocks.ancestors.mockResolvedValue({
    threads: [{ threadId: "child", ancestorIds: ["parent", "root"] }],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ThreadInboxReason compact waits", () => {
  it.each([
    ["report", "Waiting on you"],
    ["chat", "Resumes automatically"],
    ["event", "Resumes automatically"],
    ["join", "Resumes automatically"],
    ["check", "Checks automatically", -60000],
    ["check", "Waiting on 1 item", 0],
    ["check", "Waiting on 1 item", 60000],
    ["date", "Waiting on 1 item"],
  ] as const)(
    "labels the %s wait before opening the drawer",
    async (kind, label, offset = 0) => {
      const wait = {
        ...chatWait("build", "Build result", []),
        kind,
        deadline: confirmed.deadline,
        nextCheckAt: kind === "check" ? confirmed.deadline + offset : null,
      };

      mocks.waits.mockResolvedValue({ waits: [wait] });
      show(
        entry({
          state: "waiting",
          reason: { kind: "wait", threadId: "root", text: wait.forText },
        }),
        "root",
        null,
        "waiting",
      );

      const toggle = await screen.findByRole("button", {
        name: `${label} · Build result`,
      });

      fireEvent.click(toggle);

      const cancel = screen.getByRole("button", {
        name: "Cancel wait: Build result",
      });

      expect(
        Boolean(
          screen.queryByRole("button", { name: "It happened: Build result" }),
        ),
      ).toBe(kind === "report");
      fireEvent.keyDown(cancel, { key: "Escape" });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
    },
  );

  it.each([
    ["waiting", "Resumes automatically"],
    ["claimed", "Resuming"],
    ["uncertain", "Resume unconfirmed"],
  ] as const)(
    "shows the %s delivery phase in the collapsed strip",
    async (phase, label) => {
      mocks.waits.mockResolvedValue(explicit({ ...confirmed, phase }));
      show(null, "root", null, "waiting");

      expect(
        await screen.findByRole("button", {
          name: `${label} · ${confirmed.nextStep}`,
        }),
      ).toBeTruthy();
    },
  );

  it("shows explicit wait deferral reasons in the strip and drawer while keeping uncertain and cancelled ahead", async () => {
    const reason = "High load on Mac Pro · Retrying automatically";

    const deferred = {
      ...confirmed,
      waitingOn: {
        kind: "plugin" as const,
        pluginId: "concurrency-limit",
        reason,
      },
    };

    mocks.waits.mockResolvedValue(explicit(deferred));
    show(null, "root", null, "waiting");

    const toggle = await screen.findByRole("button", {
      name: `Resume delayed · ${reason}`,
    });

    fireEvent.click(toggle);
    expect(screen.getByText(confirmed.nextStep)).toBeTruthy();
    expect(
      screen.getAllByText(/High load on Mac Pro · Retrying automatically/u),
    ).toHaveLength(2);

    cleanup();
    mocks.waits.mockResolvedValue(
      explicit({ ...deferred, phase: "uncertain" }),
    );
    show(null, "root", null, "waiting");
    expect(
      await screen.findByRole("button", {
        name: `Resume unconfirmed · ${confirmed.nextStep}`,
      }),
    ).toBeTruthy();

    cleanup();
    mocks.waits.mockResolvedValue(
      explicit({ ...deferred, phase: "uncertain", cancelled: true }),
    );
    show(null, "root", null, "waiting");
    expect(
      await screen.findByRole("button", {
        name: `Cancelled · delivery unconfirmed · ${confirmed.nextStep}`,
      }),
    ).toBeTruthy();
  });

  it("does not promise a resume when the chat needs an answer", async () => {
    mocks.waits.mockResolvedValue({
      waits: [chatWait("build", "Build result", [])],
    });
    show(entry(), "root", null, "waiting");

    expect(
      await screen.findByRole("button", {
        name: "Waiting on 1 item · Build result",
      }),
    ).toBeTruthy();
  });

  it("removes the cancel action when a mixed wait is cancelled during delivery", async () => {
    const client = new QueryClient();
    const waits = [chatWait("build", "Build result", [])];
    mocks.waits.mockResolvedValue({ ...explicit(confirmed), waits });
    show(null, "root", null, "waiting", client);

    fireEvent.click(
      await screen.findByRole("button", { name: /Waiting on 2 items/u }),
    );
    const name = `Cancel wait: ${confirmed.nextStep}`;
    expect(screen.getByRole("button", { name })).toBeTruthy();
    client.setQueriesData(
      {},
      {
        ...explicit({ ...confirmed, phase: "uncertain", cancelled: true }),
        waits,
      },
    );

    await waitFor(() => {
      expect(screen.queryByRole("button", { name })).toBeNull();
    });
    expect(screen.getByText(/Cancelled · delivery unconfirmed/u)).toBeTruthy();
  });

  it("keeps the count for a mix of automatic and manual waits", async () => {
    mocks.waits.mockResolvedValue({
      waits: [
        chatWait("build", "Build result", []),
        { ...chatWait("owner", "Review", []), kind: "report" },
      ],
    });
    show(null, "root", null, "waiting");

    expect(
      await screen.findByRole("button", { name: /Waiting on 2 items/u }),
    ).toBeTruthy();
  });

  it("shows a confirmed wait without an Inbox entry and cancels only its generation", async () => {
    mocks.waits
      .mockResolvedValueOnce(explicit(confirmed))
      .mockResolvedValue(explicit(null));
    mocks.explicitCancel.mockResolvedValue({ cancelled: true });
    show(null);

    const cancel = await screen.findByRole("button", {
      name: "Cancel wait: Review the build results",
    });

    const status = screen.getByRole("status");
    expect(status.textContent).toContain("2 of 3");
    expect(status.textContent).toContain("Deadline");
    expect(status.querySelector("time")?.dateTime).toBe(
      new Date(confirmed.deadline).toISOString(),
    );
    expect(screen.getAllByRole("button")).toEqual([cancel]);
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(mocks.explicitCancel).toHaveBeenCalledExactlyOnceWith({
      threadId: "root",
      waitId: "explicit-build",
      generation: 3,
    });
    expect(mocks.actOnInbox).not.toHaveBeenCalled();
  });

  it("ignores a wait on a child thread when the root chat is opened", async () => {
    const generation = 3;
    mocks.waits.mockImplementation(async ({ threadId }: { threadId: string }) =>
      explicit(
        threadId === "child"
          ? { ...confirmed, generation, met: generation - 1 }
          : null,
      ),
    );
    show(
      entry({
        state: "waiting",
        reason: { kind: "wait", threadId: "root", text: confirmed.nextStep },
        waiting: {
          group: "comes-back",
          kind: "event",
          reason: confirmed.nextStep,
          waitId: confirmed.waitId,
          waitThreadId: "child",
          returnAt: confirmed.deadline,
          checkAt: null,
          checkCount: 0,
          checking: false,
          guaranteed: true,
          behind: null,
          retry: null,
          questionId: null,
        },
      }),
    );

    await waitFor(() =>
      expect(mocks.waits).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: "root" }),
      ),
    );
    expect(mocks.waits).not.toHaveBeenCalledWith(
      expect.objectContaining({ threadId: "child" }),
    );
    expect(
      screen.queryByRole("button", {
        name: "Cancel wait: Review the build results",
      }),
    ).toBeNull();
    expect(mocks.explicitCancel).not.toHaveBeenCalled();
    expect(mocks.actOnInbox).not.toHaveBeenCalled();
  });

  it("shows a cancelled delivery awaiting confirmation without a second cancel action", async () => {
    mocks.waits.mockResolvedValue(
      explicit({ ...confirmed, phase: "uncertain", cancelled: true }),
    );
    show(null);
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("Cancelled · delivery unconfirmed");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the owner's action and legacy wait visible during an unconfirmed yield", async () => {
    mocks.waits.mockResolvedValue({
      ...explicit({ ...confirmed, phase: "yielding" }),
      waits: [chatWait("legacy", "Release build", [])],
    });
    show(entry());
    await screen.findByRole("button", { name: "Cancel wait: Release build" });
    expect(screen.getByText("Approve the change")).toBeTruthy();
    expect(screen.queryByText(confirmed.nextStep)).toBeNull();
  });

  it("renders each chat and loop wait once with one trailing cancel action", async () => {
    const release = chatWait("release", "Release build result", [
      { key: "chat:thr_release", kind: "chat", label: "Release", met: false },
    ]);

    const panel = chatWait("panel", "Question panel result", [
      {
        key: "chat:thr_panel",
        kind: "chat",
        label: "Question panel",
        met: false,
      },
    ]);

    const loop: InboxWaitView = {
      ...chatWait("loop", "Loop result", []),
      kind: "date",
      nextCheckAt: 1800000000000,
    };

    mocks.waits.mockResolvedValue({ waits: [release, panel, loop, release] });
    show(
      entry({
        state: "waiting",
        recap: null,
        reason: { kind: "wait", text: release.forText, threadId: "root" },
      }),
    );

    await screen.findByRole("link", { name: "Release" });
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(
      screen.getAllByRole("button", { name: /^Cancel wait:/u }),
    ).toHaveLength(3);

    for (const wait of [release, panel, loop]) {
      expect(screen.getAllByText(wait.forText)).toHaveLength(1);

      const cancel = screen.getAllByRole("button", {
        name: `Cancel wait: ${wait.forText}`,
      });

      expect(cancel).toHaveLength(1);
      expect(cancel[0]?.textContent).toBe("Cancel");
    }

    expect(
      screen.getByRole("link", { name: "Question panel" }).getAttribute("href"),
    ).toBe("/projects/source-project/threads/thr_panel");
    expect(
      screen
        .getByText("Loop result")
        .closest('[role="listitem"]')
        ?.querySelector("time")?.dateTime,
    ).toBe(new Date(1800000000000).toISOString());
    mocks.actOnInbox.mockResolvedValue({ moveId: "move", entry: null });
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel wait: Loop result" }),
    );
    await waitFor(() =>
      expect(mocks.actOnInbox).toHaveBeenCalledExactlyOnceWith({
        request: { action: "cancel-wait", threadId: "root", waitId: "loop" },
      }),
    );
  });

  it("shows what failed and the real error when cancelling a wait fails", async () => {
    const release = chatWait("release", "Release build result", [
      { key: "chat:thr_release", kind: "chat", label: "Release", met: false },
    ]);

    mocks.waits.mockResolvedValue({ waits: [release] });
    mocks.actOnInbox.mockRejectedValue(new Error("Wait already resolved"));
    show(
      entry({
        state: "waiting",
        recap: null,
        reason: { kind: "wait", text: release.forText, threadId: "root" },
      }),
    );

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Cancel wait: Release build result",
      }),
    );

    const alert = await screen.findByRole("alert");

    expect(alert.textContent).toContain("Couldn’t cancel this wait.");
    expect(alert.textContent).not.toContain("Try again");
    expect(alert.querySelector("[data-error-detail]")?.textContent).toContain(
      "Wait already resolved",
    );
  });
});
