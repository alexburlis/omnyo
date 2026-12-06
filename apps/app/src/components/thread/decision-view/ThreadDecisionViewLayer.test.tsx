// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import {
  defaultAppSettings,
  type PendingInteraction,
  type ThreadQuestion,
} from "@omnyo/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { BottomAnchoredScrollBody } from "@/components/ui/bottom-anchored-scroll-body";
import { threadAttentionQueryKey } from "@/hooks/cache-owners/thread-attention-cache-owner";
import {
  installControlledResizeObserver,
  stubMatchMedia,
} from "@/test/mocks/browser-apis";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import type { TimelineRow } from "@omnyo/server-contract";
import {
  resetDecisionViewStoreForTests,
  useDecisionViewPresentation,
} from "./decision-view-store";
import { DecisionMinimizedBar } from "./DecisionMinimizedBar";
import { DecisionTimelineProvider } from "./DecisionTimelineContext";
import { ThreadDecisionViewLayer } from "./ThreadDecisionViewLayer";
import { useThreadDecisionSummary } from "./useThreadDecisionRequest";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  stop: vi.fn(),
  scrollIntoView: vi.fn(),
}));

vi.mock("@/lib/sdk", () => ({
  sdk: {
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
    cancel: () => {},
  }),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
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

vi.mock("@/lib/omnyo-desktop", () => ({ getOmnyoDesktopInfo: () => null }));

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

let client: QueryClient;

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

  if (summary === null || !presentation.hosted) return null;

  return (
    <DecisionMinimizedBar
      threadId={THREAD_ID}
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
  compact = false,
}: {
  pendingInteractions?: readonly PendingInteraction[];
  timelineRows?: readonly TimelineRow[];
  compact?: boolean;
}) {
  return (
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <AppCommandProvider>
            <CompactViewportOverrideProvider isCompactViewport={compact}>
              <DecisionTimelineProvider value={{ timelineRows }}>
                <BottomAnchoredScrollBody
                  maxWidthClassName="max-w-3xl"
                  footer={
                    <MinimizedBarFooter
                      pendingInteractions={pendingInteractions}
                    />
                  }
                  takeover={
                    <ThreadDecisionViewLayer
                      threadId={THREAD_ID}
                      providerName="Codex"
                      pendingInteractions={pendingInteractions}
                    />
                  }
                >
                  <div data-timeline-row-id="msg_before">Transcript row</div>
                </BottomAnchoredScrollBody>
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
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ThreadDecisionViewLayer", () => {
  it("takes over the transcript with one question form and no context column when the agent gave none", () => {
    renderLayer([nativeQuestion()]);

    const view = decisionView();

    expect(view).not.toBeNull();
    expect(view?.closest("[data-scroll-takeover]")).not.toBeNull();
    expect(view?.dataset.decisionLayout).toBe("single");
    expect(document.querySelectorAll("[data-question-form]")).toHaveLength(1);
    expect(
      screen.queryByRole("region", { name: "What this question refers to" }),
    ).toBeNull();
    expect(isInert(screen.getByText("Transcript row"))).toBe(true);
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

  it("leaves an approval inline when it blocks before the question", () => {
    renderLayer([nativeQuestion()], { pendingInteractions: [approval] });

    expect(decisionView()).toBeNull();
    expect(minimizedBar()).toBeNull();
  });

  it("keeps the inline drawer on compact viewports", () => {
    renderLayer([nativeQuestion()], { compact: true });

    expect(decisionView()).toBeNull();
    expect(minimizedBar()).toBeNull();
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

    expect(decisionView()?.dataset.decisionLayout).not.toBe("single");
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

  it("offers Background and Compare options when previews and a background both exist", () => {
    const withPreviews = nativeQuestion();

    withPreviews.question.options = withPreviews.question.options.map(
      (option) => ({ ...option, preview: `${option.label} preview` }),
    );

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

    const context = screen.getByRole("radiogroup", { name: "Context" });

    expect(context.textContent).toContain("Background");
    expect(context.textContent).toContain("Compare options");
    expect(screen.getByText("Tabs preview")).toBeTruthy();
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

    expect(screen.getByText("Context from Codex")).toBeTruthy();
    expect(screen.getByText(/keep the page under 600px/u)).toBeTruthy();
    expect(screen.queryByTestId("background-message")).toBeNull();
  });
});
