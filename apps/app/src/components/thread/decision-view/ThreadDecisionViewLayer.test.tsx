// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { ReactNode } from "react";
import {
  defaultAppSettings,
  type InboxEntry,
  type InboxSnapshot,
  type PendingInteraction,
  type ThreadQuestion,
} from "@omnyo/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LazyTimelineFileDiffBlock } from "@/components/thread/timeline/LazyTimelineFileDiffBlock";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { SecondaryPanelLayout } from "@/components/secondary-panel/SecondaryPanelLayout";
import { BottomAnchoredScrollBody } from "@/components/ui/bottom-anchored-scroll-body";
import { threadAttentionQueryKey } from "@/hooks/cache-owners/thread-attention-cache-owner";
import {
  installControlledResizeObserver,
  stubMatchMedia,
} from "@/test/mocks/browser-apis";
import {
  conversationRow,
  fileChangeRow,
} from "@/test/fixtures/thread-timeline-rows";
import type { TimelineRow } from "@omnyo/server-contract";
import { resetCollapsedDecisionProseForTests } from "./decision-duplicate-prose";
import { pendingInteraction } from "@/test/fixtures/pending-interactions";
import {
  expandDecisionRequest,
  writeProseAskDraft,
  resetDecisionViewStoreForTests,
  useDecisionViewPresentation,
} from "./decision-view-store";
import { DecisionMinimizedBar } from "./DecisionMinimizedBar";
import { DecisionTimelineProvider } from "./DecisionTimelineContext";
import { ThreadDecisionViewLayer } from "./ThreadDecisionViewLayer";
import {
  useThreadDecisionSummary,
  type DecisionSelectionOptions,
} from "./useThreadDecisionRequest";

const mocks = vi.hoisted(() => ({
  decide: vi.fn().mockResolvedValue({ moveId: "move", entry: null }),
  resolve: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn().mockResolvedValue(undefined),
  sendMessage: vi.fn().mockResolvedValue(undefined),
  scrollIntoView: vi.fn(),
  inboxSnapshot: null as InboxSnapshot | null,
}));

vi.mock("@/lib/sdk", () => ({
  sdk: {
    experimental_inbox: { act: mocks.decide },
    experimental_attention: {
      command: vi.fn(),
      snapshot: () => new Promise(() => {}),
    },
    threads: { get: vi.fn() },
  },
}));

vi.mock("@/lib/ws", () => ({
  wsManager: {
    onChanged: () => () => {},
    onConnected: () => () => {},
    onResumed: () => () => {},
  },
}));

vi.mock("@/lib/team", () => ({ useTeamMe: () => ({ data: undefined }) }));

vi.mock("@/lib/sharing", () => ({
  useResourceVisibility: () => ({ data: undefined }),
}));

vi.mock("@/hooks/mutations/thread-interaction-mutations", () => ({
  useResolveThreadPendingInteraction: () => ({
    mutateAsync: mocks.resolve,
    isPending: false,
    error: null,
  }),
}));

vi.mock("@/hooks/mutations/thread-runtime-mutations", () => ({
  useStopThread: () => ({ mutateAsync: mocks.stop, isPending: false }),
  useSendThreadMessage: () => ({
    mutateAsync: mocks.sendMessage,
    isPending: false,
  }),
}));

vi.mock("@/hooks/queries/use-inbox-snapshot", () => ({
  useInboxSnapshot: () => ({
    snapshot: mocks.inboxSnapshot,
    refresh: vi.fn(),
    status: "ready",
  }),
}));

vi.mock("@/hooks/useVoiceInput", () => ({
  useVoiceInput: () => ({
    state: "idle",
    microphoneWarning: null,
    isSupported: false,
    unsupportedReason: null,
    stream: null,
    isRecording: false,
    isProcessing: false,
    isListening: false,
    start: async () => {},
    stop: () => {},
    stopToStoreJob: () => null,
    cancel: () => {},
  }),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: () => ({ data: [] }),
  useSystemConfig: () => ({
    data: {
      generalSettings: { ...defaultAppSettings },
      keybindings: [1, 2, 3, 4].map((digit) => ({
        command: `question.select.${digit}`,
        desktopOnly: false,
        shortcut: {
          key: String(digit),
          mod: false,
          meta: false,
          control: false,
          alt: false,
          shift: false,
        },
        when: { all: ["questionOpen"], none: [] },
      })),
    },
  }),
}));

vi.mock("@/lib/omnyo-desktop", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/omnyo-desktop")>();

  return {
    ...actual,
    getOmnyoDesktopInfo: () => null,
  };
});

vi.mock("@/components/thread/timeline/ConversationMessageContent", () => ({
  ConversationMessageContent: ({ text }: { text: string }) => (
    <div data-testid="background-message">{text}</div>
  ),
}));

const THREAD_ID = "thr_main";

function nativeQuestion(
  overrides: Partial<ThreadQuestion["question"]> & { id?: string } = {},
): ThreadQuestion {
  const { id = "q_direction", ...question } = overrides;

  return {
    id,
    threadId: THREAD_ID,
    revision: 1,
    state: "open",
    answer: null,
    queuedMessageId: null,
    answeredBy: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    question: {
      key: null,
      prompt: "Which layout should the settings page use?",
      context: null,
      shortLabel: "Layout",
      mode: "required",
      multiSelect: false,
      allowFreeText: true,
      additiveNotes: true,
      delegable: false,
      options: [
        {
          value: "tabs",
          label: "Tabs",
          description: null,
          preview: null,
          recommended: false,
        },
        {
          value: "sidebar",
          label: "Sidebar",
          description: null,
          preview: null,
          recommended: false,
        },
      ],
      ...question,
    },
  };
}

const approval: PendingInteraction = {
  id: "pi_approval",
  threadId: THREAD_ID,
  turnId: "turn_1",
  providerId: "codex",
  providerThreadId: "provider-thread",
  providerRequestId: "provider-request",
  status: "pending",
  statusReason: null,
  createdAt: 900,
  resolvedAt: null,
  resolution: null,
  payload: {
    kind: "approval",
    subject: {
      kind: "command",
      itemId: "item_1",
      command: "git push",
      cwd: "/repo",
      actions: [],
      sessionGrant: null,
    },
    reason: null,
    availableDecisions: ["allow_once", "deny"],
  },
};

const planApproval: PendingInteraction = {
  id: "pi_plan",
  threadId: THREAD_ID,
  turnId: "turn_2",
  providerId: "codex",
  providerThreadId: "provider-thread",
  providerRequestId: "provider-request-plan",
  status: "pending",
  statusReason: null,
  createdAt: 950,
  resolvedAt: null,
  resolution: null,
  payload: {
    kind: "approval",
    subject: {
      kind: "plan",
      itemId: "item_plan",
      plan: "## Rollout plan\n1. Update header takeover.\n2. Run tests.",
      planFilePath: "docs/plan.md",
    },
    reason: "Ready to code?",
    availableDecisions: ["allow_once", "allow_for_session", "deny"],
  },
};

function makeInboxEntry(id: string, title: string, sortAt: number): InboxEntry {
  return {
    threadId: id,
    projectId: "proj_1",
    title,
    state: "needs-you",
    shelved: false,
    automationId: null,
    reason: { threadId: id, kind: "question", text: "Needs decision" },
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
    sortAt,
    latch: `latch_${id}`,
  };
}

let client: QueryClient;

function LocationProbe() {
  const location = useLocation();

  return (
    <output data-testid="decision-route">
      {location.pathname}
      {location.search}
    </output>
  );
}

function MinimizedBarFooter({
  pendingInteractions,
}: {
  pendingInteractions: readonly PendingInteraction[];
}) {
  const summary = useThreadDecisionSummary(THREAD_ID, {
    includeOptional: false,
    pendingInteractions,
  });

  const presentation = useDecisionViewPresentation(THREAD_ID, summary);

  if (summary === null || !presentation.hosted || presentation.expanded)
    return null;

  return (
    <DecisionMinimizedBar
      threadId={THREAD_ID}
      label={summary.label}
      prompt={summary.prompt}
      providerName="Codex"
      askedAt={summary.askedAt}
      onAnswer={presentation.expand}
    />
  );
}

function Harness({
  pendingInteractions = [],
  timelineRows = [],
  proseAsk = null,
  compact = false,
  initialPath = `/projects/proj_1/threads/${THREAD_ID}`,
}: {
  pendingInteractions?: readonly PendingInteraction[];
  timelineRows?: readonly TimelineRow[];
  proseAsk?: DecisionSelectionOptions["proseAsk"];
  compact?: boolean;
  initialPath?: string;
}) {
  return (
    <MemoryRouter initialEntries={[initialPath]}>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <AppCommandProvider>
            <CompactViewportOverrideProvider isCompactViewport={compact}>
              <DecisionTimelineProvider value={{ timelineRows }}>
                <SecondaryPanelLayout
                  open={false}
                  onToggle={() => {}}
                  onClose={() => {}}
                  resetKey={THREAD_ID}
                  drawerLabel="Thread details"
                  drawerFallback={null}
                  mainPanelId="thread-detail-timeline-panel"
                  renderPanel={() => null}
                  mainHeader={
                    <header data-testid="pane-header">
                      Chat header chrome
                    </header>
                  }
                  main={
                    <BottomAnchoredScrollBody
                      maxWidthClassName="max-w-3xl"
                      footer={
                        <>
                          <ThreadDecisionViewLayer
                            threadId={THREAD_ID}
                            providerName="Codex"
                            pendingInteractions={pendingInteractions}
                            proseAsk={proseAsk}
                          />
                          <MinimizedBarFooter
                            pendingInteractions={pendingInteractions}
                          />
                          <textarea aria-label="Draft" />
                        </>
                      }
                    >
                      <div data-timeline-row-id="msg_before">
                        Transcript row
                      </div>
                    </BottomAnchoredScrollBody>
                  }
                />
                <LocationProbe />
              </DecisionTimelineProvider>
            </CompactViewportOverrideProvider>
          </AppCommandProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function setQuestions(questions: ThreadQuestion[]) {
  act(() => {
    client.setQueryData(threadAttentionQueryKey, { questions, callbacks: [] });

    vi.runOnlyPendingTimers();
  });
}

function renderLayer(
  questions: ThreadQuestion[],
  props: Parameters<typeof Harness>[0] = {},
): { rerender: (next: ReactNode) => void } {
  client.setQueryData(threadAttentionQueryKey, { questions, callbacks: [] });

  return render(<Harness {...props} />);
}

function decisionView(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-decision-view]");
}

function minimizedBar(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-decision-minibar]");
}

function isInert(element: HTMLElement): boolean {
  for (let node: HTMLElement | null = element; node; node = node.parentElement)
    if (node.inert) return true;

  return false;
}

function flushFrame() {
  act(() => {
    vi.advanceTimersToNextFrame();
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "setTimeout"] });
  installControlledResizeObserver();
  stubMatchMedia();

  vi.stubGlobal("CSS", {
    escape: (value: string) => value.replaceAll('"', '\\"'),
  });
  Element.prototype.scrollIntoView = mocks.scrollIntoView;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  cleanup();
  resetDecisionViewStoreForTests();
  resetCollapsedDecisionProseForTests();
  mocks.inboxSnapshot = null;
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ThreadDecisionViewLayer", () => {
  it("uses Later to minimize a provider question without stopping or losing the draft", () => {
    const ask = pendingInteraction({
      threadId: THREAD_ID,
      payload: {
        kind: "user_question",
        questions: [
          {
            id: "layout",
            prompt: "Choose the layout",
            multiSelect: false,
            allowFreeText: false,
            options: [
              { value: "grid", label: "Grid" },
              { value: "list", label: "List" },
            ],
          },
        ],
      },
    });

    renderLayer([], { pendingInteractions: [ask] });
    fireEvent.click(screen.getByRole("radio", { name: /Grid/u }));
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(decisionView()).toBeNull();
    expect(mocks.stop).not.toHaveBeenCalled();
    expect(mocks.resolve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Answer/u }));
    expect(
      screen.getByRole("radio", { name: /Grid/u }).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("keeps the transcript and header interactive above a single decision in the footer", () => {
    renderLayer([nativeQuestion()]);

    const view = decisionView();

    expect(view).not.toBeNull();
    expect(view?.closest("[data-scroll-footer]")).not.toBeNull();
    expect(view?.dataset.decisionLayout).toBe("single");
    expect(document.querySelectorAll("[data-question-form]")).toHaveLength(1);
    expect(document.activeElement).toBe(
      view?.querySelector("[data-question-form]"),
    );
    expect(
      screen.queryByRole("region", { name: "What this question refers to" }),
    ).toBeNull();
    expect(isInert(screen.getByTestId("pane-header"))).toBe(false);
    expect(isInert(screen.getByText("Transcript row"))).toBe(false);
    expect(view?.querySelectorAll("[data-thread-waiting-status]")).toHaveLength(
      1,
    );
  });

  it("selects with number keys, minimizes with Esc and expands from the one-line bar", () => {
    renderLayer([nativeQuestion()]);

    fireEvent.keyDown(document.body, { key: "2" });
    expect(
      screen
        .getByRole("radio", { name: /Sidebar/u })
        .getAttribute("aria-checked"),
    ).toBe("true");

    const form = document.querySelector<HTMLElement>("[data-question-form]");
    fireEvent.keyDown(form!, { key: "Escape" });

    expect(decisionView()).toBeNull();
    expect(isInert(screen.getByText("Transcript row"))).toBe(false);

    const bar = minimizedBar();

    expect(bar?.textContent).toContain(
      "Which layout should the settings page use?",
    );
    expect(bar?.textContent).toContain("Codex is waiting");

    flushFrame();
    expect(document.activeElement?.textContent).toContain("Answer");

    fireEvent.click(screen.getByRole("button", { name: /^Answer/u }));

    expect(decisionView()).not.toBeNull();
    expect(
      screen
        .getByRole("radio", { name: /Sidebar/u })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("does not steal focus or submit an existing draft when a decision arrives", () => {
    renderLayer([]);

    const draft = screen.getByRole("textbox", {
      name: "Draft",
    }) as HTMLTextAreaElement;

    draft.focus();
    fireEvent.change(draft, { target: { value: "Keep typing" } });
    setQuestions([nativeQuestion()]);
    expect(decisionView()).not.toBeNull();
    expect(document.activeElement).toBe(draft);
    expect(draft.value).toBe("Keep typing");
    expect(minimizedBar()).toBeNull();
    setQuestions([]);
    expect(document.activeElement).toBe(draft);
    expect(draft.value).toBe("Keep typing");
  });

  it("expands again for a new question set after the previous one was minimized", () => {
    renderLayer([nativeQuestion()]);

    fireEvent.keyDown(
      document.querySelector<HTMLElement>("[data-question-form]")!,
      { key: "Escape" },
    );
    expect(decisionView()).toBeNull();

    setQuestions([nativeQuestion({ id: "q_next", prompt: "Ship it today?" })]);

    expect(decisionView()?.textContent).toContain("Ship it today?");
  });

  it("keeps an optional set inline until it is expanded", () => {
    renderLayer([nativeQuestion({ mode: "optional" })]);

    expect(decisionView()).toBeNull();
    expect(minimizedBar()).toBeNull();
  });

  it.each([
    ["Approve", "accept-proposal"],
    ["Deny", "deny-proposal"],
  ] as const)(
    "shows an inline proposal and sends %s without a text reply",
    async (label, action) => {
      const shown = {
        threadId: THREAD_ID,
        waitId: "watch-1",
        latch: "latch",
        displayedReceiptIds: ["receipt-1"],
      };

      const proposal = {
        label: "Watch the logs?",
        explanation: "Run these checks",
        checks: ["command:machine:read logs", "command:machine:read events"],
        approve: { ...shown, action: "accept-proposal" as const },
        deny: { ...shown, action: "deny-proposal" as const },
      };

      renderLayer([], {
        compact: label === "Deny",
        proseAsk: {
          askedAt: 1200,
          needsYou: {
            latch: "latch",
            text: proposal.label,
            targetThreadId: THREAD_ID,
            targetProjectId: "proj_1",
            action: { kind: "proposal", label: "Review", proposal },
          },
        },
      });
      expect(decisionView()?.dataset.decisionKind).toBe("proposal");
      expect(isInert(screen.getByTestId("pane-header"))).toBe(false);

      for (const check of proposal.checks)
        expect(screen.getByText(check)).toBeTruthy();
      expect(
        decisionView()?.querySelector("textarea, [contenteditable=true]"),
      ).toBeNull();
      expect(screen.getByRole("textbox", { name: "Draft" })).toBeTruthy();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: label }));
      });
      expect(mocks.decide).toHaveBeenCalledExactlyOnceWith({
        request: { ...shown, action },
      });
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    },
  );

  it("auto-opens a blocking command approval ahead of a question in the Decision Screen", () => {
    renderLayer([nativeQuestion()], { pendingInteractions: [approval] });

    const view = decisionView();

    expect(view).not.toBeNull();
    expect(view?.dataset.decisionKind).toBe("approval");
    expect(view?.dataset.decisionLayout).toBe("single");
    expect(view?.textContent).toContain("git push");
    expect(view?.textContent).toContain("/repo");
    expect(isInert(screen.getByTestId("pane-header"))).toBe(false);
  });

  it("auto-opens a blocking plan review in the Decision Screen and resolves with approval", async () => {
    renderLayer([], { pendingInteractions: [planApproval] });

    const view = decisionView();

    expect(view).not.toBeNull();
    expect(view?.dataset.decisionKind).toBe("plan_review");
    expect(view?.dataset.decisionLayout).toBe("single");
    expect(view?.textContent).toContain("Rollout plan");
    expect(view?.textContent).toContain("docs/plan.md");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Approve/u }));
    });

    expect(mocks.resolve).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: THREAD_ID,
        interactionId: "pi_plan",
      }),
    );
  });

  it("renders file-change approval diffs in the Decision Screen", async () => {
    const fileApproval: PendingInteraction = {
      ...approval,
      id: "pi_file",
      payload: {
        kind: "approval",
        reason: "Update header layout",
        availableDecisions: ["allow_once", "deny"],
        subject: {
          kind: "file_change",
          itemId: "item_file_1",
          writeScope: "/repo",
          sessionGrant: null,
        },
      },
    };

    renderLayer([], {
      pendingInteractions: [fileApproval],
      timelineRows: [
        fileChangeRow({
          id: "fc_1",
          callId: "item_file_1",
          approvalStatus: "waiting_for_approval",
          path: "src/header.tsx",
          kind: "update",
          diff: "@@ -1,2 +1,2 @@\n-old\n+new\n",
        }),
      ],
    });

    const view = decisionView();

    expect(view?.dataset.decisionKind).toBe("approval");
    await act(() => LazyTimelineFileDiffBlock.preload());
    expect(view?.textContent).toContain("src/header.tsx");
  });

  it("docks decisions in the compact viewport footer", () => {
    renderLayer([nativeQuestion()], { compact: true });

    const view = decisionView();

    expect(view).not.toBeNull();
    expect(view?.closest("[data-scroll-footer]")).not.toBeNull();
  });

  it("opens a collapsed prose ask and sends the saved chat link and image instead of the quick action", () => {
    const proseAsk = {
      needsYou: {
        latch: "latch_prose",
        text: "Approve publishing the release notes",
        targetThreadId: THREAD_ID,
        targetProjectId: "proj_1",
        action: {
          kind: "approve" as const,
          label: "Approve" as const,
          exactReply: "Approved: publishing the release notes.",
        },
      },
      askedAt: 1_200,
    };

    renderLayer([], {
      proseAsk,
      timelineRows: [
        conversationRow({
          id: "msg_prose",
          createdAt: 1_000,
          role: "assistant",
          text: "Release notes draft is ready for your sign-off.",
        }),
      ],
    });

    expect(decisionView()).toBeNull();

    const key = `prose:${THREAD_ID}:latch_prose`;
    const text = "@thread:thr_release";

    const mentions = [
      {
        start: 0,
        end: text.length,
        resource: {
          kind: "thread" as const,
          threadId: "thr_release",
          projectId: "proj_1",
          label: "Release",
        },
      },
    ];

    writeProseAskDraft(key, {
      reply: {
        text,
        mentions,
        attachments: [
          {
            type: "localImage",
            path: "attachments/screen.png",
            name: "screen.png",
          },
        ],
      },
      useQuickAction: false,
    });
    act(() => {
      expandDecisionRequest(THREAD_ID, {
        key,
        optional: true,
      });
    });

    const view = decisionView();

    expect(view).not.toBeNull();
    expect(view?.dataset.decisionKind).toBe("prose_ask");
    expect(view?.dataset.decisionLayout).toBe("single");
    expect(view?.textContent).toContain("Approve publishing the release notes");
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
    expect(mocks.sendMessage).toHaveBeenCalledWith({
      id: THREAD_ID,
      mode: "queue-if-active",
      input: [
        { type: "text", text, mentions },
        expect.objectContaining({
          type: "localImage",
          path: "attachments/screen.png",
        }),
      ],
    });
  });

  it.each([
    [`/projects/proj_1/threads/${THREAD_ID}`, true],
    [`/threads/${THREAD_ID}`, true],
    ["/projects/proj_1/threads/thr_second", false],
    ["/threads/thr_second", false],
  ] as const)(
    "limits optional question expansion to the triaged thread at %s",
    (path, expanded) => {
      renderLayer([nativeQuestion({ mode: "optional" })], {
        initialPath: `${path}?triage=needs-you`,
      });
      expect(decisionView() !== null).toBe(expanded);
    },
  );

  it("shows 1 of N triage navigation and auto-advances only in Needs You triage mode", async () => {
    mocks.inboxSnapshot = {
      revision: "rev_triage",
      generatedAt: 2_000,
      inbox: [
        makeInboxEntry(THREAD_ID, "First waiting task", 300),
        makeInboxEntry("thr_second", "Second waiting task", 200),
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

    renderLayer([], {
      pendingInteractions: [approval],
      initialPath: `/projects/proj_1/threads/${THREAD_ID}?triage=needs-you`,
    });

    const triageNav = screen.getByRole("navigation", {
      name: "Needs you triage",
    });

    expect(triageNav.textContent).toContain("1 of 2");

    fireEvent.click(screen.getByRole("radio", { name: /^Allow once/u }));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Allow/u }));
    });

    expect(screen.getByTestId("decision-route").textContent).toBe(
      "/projects/proj_1/threads/thr_second?triage=needs-you",
    );
  });

  it("does not auto-advance outside Needs You triage mode", async () => {
    mocks.inboxSnapshot = {
      revision: "rev_normal",
      generatedAt: 2_000,
      inbox: [
        makeInboxEntry(THREAD_ID, "First waiting task", 300),
        makeInboxEntry("thr_second", "Second waiting task", 200),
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

    renderLayer([], {
      pendingInteractions: [approval],
      initialPath: `/projects/proj_1/threads/${THREAD_ID}`,
    });

    expect(
      screen.queryByRole("navigation", { name: "Needs you triage" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: /^Allow once/u }));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Allow/u }));
    });

    expect(screen.getByTestId("decision-route").textContent).toBe(
      `/projects/proj_1/threads/${THREAD_ID}`,
    );
  });

  it("opens prose asks directly inside explicit Needs You triage mode with 1 of N navigation", () => {
    mocks.inboxSnapshot = {
      revision: "rev_triage_prose",
      generatedAt: 1_000,
      inbox: [
        makeInboxEntry(THREAD_ID, "Prose waiting task", 300),
        makeInboxEntry("thr_second", "Second waiting task", 200),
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

    renderLayer([], {
      initialPath: `/projects/proj_1/threads/${THREAD_ID}?triage=needs-you`,
      proseAsk: {
        askedAt: 600,
        needsYou: {
          latch: "latch_triage_prose",
          text: "Approve pushing branch?",
          targetThreadId: THREAD_ID,
          targetProjectId: "proj_1",
          action: {
            kind: "approve",
            label: "Approve",
            exactReply: "Approved: pushing branch.",
          },
        },
      },
    });

    expect(decisionView()?.dataset.decisionKind).toBe("prose_ask");
    expect(
      screen.getByRole("navigation", { name: "Needs you triage" }).textContent,
    ).toContain("1 of 2");
  });

  it("shows what the agent said before asking and opens it in the chat", () => {
    renderLayer([nativeQuestion()], {
      timelineRows: [
        conversationRow({
          id: "msg_before",
          createdAt: 500,
          role: "assistant",
          text: "Tabs keep each section short; a sidebar scales further.",
        }),
      ],
    });

    expect(decisionView()?.dataset.decisionLayout).toBe("single");
    fireEvent.click(screen.getByText("Show context"));
    expect(screen.getByText("What Codex said before asking")).toBeTruthy();
    expect(screen.getByTestId("background-message").textContent).toContain(
      "a sidebar scales further",
    );

    fireEvent.click(screen.getByRole("button", { name: /Open in chat/u }));

    expect(decisionView()).toBeNull();
    flushFrame();

    const row = screen.getByText("Transcript row");

    expect(mocks.scrollIntoView.mock.contexts).toContain(row);
    expect(row.classList.contains("omnyo-search-flash")).toBe(true);
  });

  it.each([false, true])(
    "keeps the prompt, brief and one set of choices in reading order (compact=%s)",
    (compact) => {
      const ask = nativeQuestion({
        prompt: "Where should `Search` go?",
        context: "**Constraint**\n\n- Keep every section reachable.",
      });

      ask.question.options[0]!.description = "Use **tabs** for `Search`.";
      renderLayer([ask], { compact });
      const view = decisionView()!;
      const title = screen.getByRole("heading", { name: /Where should/u });

      const context = screen.getByRole("region", {
        name: "What this question refers to",
      });

      const choices = screen.getByRole("radiogroup");
      expect(view.dataset.decisionLayout).toBe("single");
      expect(title.querySelector("code")?.textContent).toBe("Search");
      expect(context.querySelector("strong")?.textContent).toBe("Constraint");
      expect(context.querySelector("li")?.textContent).toContain("reachable");
      expect(choices.querySelector("strong")?.textContent).toBe("tabs");
      expect(choices.querySelector("code")?.textContent).toBe("Search");
      expect(
        title.compareDocumentPosition(context) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        context.compareDocumentPosition(choices) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
    },
  );

  it("keeps background visible and makes previews the only set of choices", () => {
    const withPreviews = nativeQuestion();
    withPreviews.question.options[0]!.preview = "Tabs preview";
    withPreviews.question.options[1]!.description = "Room for **search**";

    renderLayer([withPreviews], {
      timelineRows: [
        conversationRow({
          id: "msg_before",
          createdAt: 500,
          role: "assistant",
          text: "Here are both layouts.",
        }),
      ],
    });

    expect(screen.getByText("Here are both layouts.")).toBeTruthy();
    expect(screen.getByText("Tabs preview")).toBeTruthy();
    expect(screen.getByText("search").tagName).toBe("STRONG");
    expect(screen.queryByText("No preview")).toBeNull();
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    const tabs = screen.getByRole("radio", { name: "Tabs" });
    const sidebar = screen.getByRole("radio", { name: "Sidebar" });
    fireEvent.click(tabs);
    expect(tabs.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(tabs, { key: "ArrowRight" });
    expect(sidebar.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(sidebar);
    expect(
      screen
        .getByRole("button", { name: "Submit answer" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("advances from a preview answer once and restores the choice on Back", () => {
    const first = nativeQuestion({
      id: "preview-nav",
      context: "Choose a navigation pattern.",
    });

    first.question.options[0]!.preview = "Preview tabs";

    const second = nativeQuestion({
      id: "search",
      shortLabel: "Search",
      prompt: "Where should search go?",
    });

    renderLayer([first, second]);

    const tabs = screen.getByRole("radio", { name: "Tabs" });

    expect(document.activeElement).toBe(tabs.closest("[data-question-form]"));
    tabs.focus();
    fireEvent.keyDown(tabs, { key: "Enter" });
    act(() => vi.advanceTimersByTime(200));
    expect(
      screen.getByRole("heading", { name: "Where should search go?" }),
    ).toBeTruthy();
    expect(screen.queryByText("Choose a navigation pattern.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen.getByRole("radio", { name: "Tabs" }).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("puts the agent's own context ahead of the transcript", () => {
    renderLayer(
      [
        nativeQuestion({
          context: "**Constraint:** keep the page under 600px.",
        }),
      ],
      {
        timelineRows: [
          conversationRow({
            id: "msg_before",
            createdAt: 500,
            role: "assistant",
            text: "Transcript background",
          }),
        ],
      },
    );

    expect(
      screen.getByRole("region", { name: "What this question refers to" }),
    ).toBeTruthy();
    expect(screen.getByText(/keep the page under 600px/u)).toBeTruthy();
    expect(screen.queryByTestId("background-message")).toBeNull();
  });
});
