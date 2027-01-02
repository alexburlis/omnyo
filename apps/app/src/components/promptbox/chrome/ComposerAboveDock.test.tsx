import { ThreadWorkErrorRegistrar } from "./ThreadWorkErrors";
import { makeThreadWorkSummary } from "@omnyo/test-helpers/domain-fixtures";
// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  FollowUpPromptBox,
  type FollowUpPromptBoxProps,
} from "../FollowUpPromptBox";
import { INERT_TYPEAHEAD_COMMAND_CONFIG } from "../useComposerTypeaheadMenu";
import { ComposerPanel, ComposerPanelsProvider } from "../ComposerPanels";
import { PromptStackCard } from "../banner/PromptStackCard";
import { MobileArchiveReadinessRow } from "../banner/MobileArchiveReadinessRow";
import { MobileTwoTapArchiveButton } from "./MobileTwoTapArchiveButton";
import { ThreadOwnerRecovery } from "@/components/thread/ThreadOwnerRecovery";
import { ThreadContinueControl } from "@/components/thread/ThreadContinueControl";
import { ThreadMachineStatusBanner } from "../banner/ThreadMachineStatus";
import { ThreadModelFallbackCard } from "../banner/ThreadModelFallbackCard";
import { ThreadPromptModeCard } from "../banner/ThreadPromptModeCard";
import { ThreadTodoCard } from "../banner/ThreadTodoCard";
import { ComposerSuggestionCard } from "../ComposerSuggestionCard";
import {
  MobileNeedsYouProvider,
  MobileNeedsYouRow,
  useMobileNeedsYouPresentation,
} from "@/components/thread/mobile-needs-you";
import { NativeThreadAttention } from "@/components/thread/user-questions/NativeThreadAttention";
import { PendingInteractionShell } from "@/components/thread/pending-interactions/PendingInteractionShell";
import { MobilePendingInteractionProvider } from "@/components/thread/pending-interactions/MobilePendingInteraction";

const viewportMocks = vi.hoisted(() => ({
  isCompactViewport: false,
  isPointerCoarse: false,
  continuationData: {
    available: true,
    canRetryNow: true,
    pending: false,
    action: "retry" as const,
    failureLabel: "Run failed",
    cause: "The provider did not start the turn within 5 minutes.",
    message: null as string | null,
    retryAt: null as number | null,
    retryAttempt: null as number | null,
    model: "gpt-test",
    permissionMode: null,
    checkout: null,
  },
  attentionState: {
    data: { questions: [], callbacks: [] } as {
      questions: unknown[];
      callbacks: Array<{
        id: string;
        threadId: string;
        sourceThreadId: string | null;
        sourceTitle: string;
        sourceState: "working";
        reason: string;
        createdAt: number;
      }>;
    },
    error: null as Error | null,
  },
}));

vi.mock("@omnyo/shared-ui/hooks/use-compact-viewport", () => ({
  useIsCompactViewport: () => viewportMocks.isCompactViewport,
}));

vi.mock("@omnyo/shared-ui/hooks/use-pointer-coarse", () => ({
  usePointerCoarse: () => viewportMocks.isPointerCoarse,
}));

vi.mock("@/components/ui/bottom-anchored-scroll-body.js", () => {
  const anchor = {
    isAtBottom: false,
    scrollToBottom: vi.fn(),
    scrollElementIntoView: vi.fn(),
    scrollElementIntoViewClampedToMaxScroll: vi.fn(),
    holdContentPosition: vi.fn(),
  };

  return {
    useBottomAnchoredScroll: () => anchor,
    useBottomAnchoredScrollActions: () => anchor,
  };
});

vi.mock("@/hooks/queries/thread-attention", () => ({
  useThreadAttention: () => viewportMocks.attentionState,
}));

vi.mock("@/hooks/queries/thread-continuation-queries", () => ({
  useThreadContinuation: () => ({
    isError: false,
    error: null,
    refetch: vi.fn(),
    data: viewportMocks.continuationData,
  }),
  useContinueThread: () => ({ isPending: false, mutate: vi.fn() }),
}));

vi.mock("@/components/promptbox/PromptBoxInternal", () => ({
  DEFAULT_COMPOSER_SCOPE: { kind: "new-thread" },
  PromptBoxInternal: () => <div data-testid="prompt-box" />,
}));

vi.mock("@/components/promptbox/usePromptVoice", () => ({
  usePromptVoice: () => ({ state: "idle" }),
}));

vi.mock("@/components/promptbox/usePromptModePermissionDisplay", () => ({
  usePromptModePermissionDisplay: () => ({
    permissionDisplayOverride: undefined,
    permissionPickerDisabledByPlanMode: false,
  }),
}));

vi.mock("@/components/promptbox/composer-terminal", () => ({
  COMPOSER_SHELL_PLACEHOLDER: "",
  COMPOSER_SHELL_TRIGGER: "/",
  ComposerShellModeHeader: () => null,
  ComposerTerminalCard: () => null,
  ComposerTerminalToggleButton: () => null,
  useComposerTerminal: () => null,
}));

vi.mock("@/components/promptbox/ExecutionControls", () => ({
  ExecutionControls: () => null,
}));

vi.mock("@/components/pickers/PermissionModePicker", () => ({
  PermissionModePicker: () => null,
}));

vi.mock("@/hooks/queries/system-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/queries/system-queries")>()),
  useSystemConfig: () => ({ data: { keybindings: [] } }),
}));

function render(ui: ReactElement) {
  const QueryWrapper = createQueryClientTestHarness().wrapper;

  return renderBase(ui, {
    wrapper: ({ children }) => (
      <MemoryRouter>
        <QueryWrapper>
          <TooltipProvider>{children}</TooltipProvider>
        </QueryWrapper>
      </MemoryRouter>
    ),
  });
}

function baseProps(): FollowUpPromptBoxProps {
  return {
    attachments: {
      items: [],
      projectId: "proj_test",
      isAttaching: false,
      error: null,
      onAttachFiles: vi.fn(),
      onUpdate: vi.fn(),
    },
    attention: null,
    stack: null,
    queuedMessageCount: 0,
    contextWindowUsage: null,
    execution: {
      catalog: { providers: [], verified: true, modelOptions: [] },
      provider: { selectedId: "codex", options: [], onChange: vi.fn() },
      model: {
        selected: "gpt-test",
        options: [],
        moreOptions: [],
        isLoading: false,
        loadFailed: false,
        onChange: vi.fn(),
      },
      reasoning: { value: "medium", options: [], onChange: vi.fn() },
      selection: { onChange: vi.fn() },
    },
    permission: {
      value: "auto",
      options: [],
      onChange: vi.fn(),
      supported: false,
    },
    typeahead: {
      command: INERT_TYPEAHEAD_COMMAND_CONFIG,
      mention: {
        triggers: [],
        results: { groups: [], suggestions: [] },
        isLoading: false,
        isRefreshing: false,
        isError: false,
        onQueryChange: vi.fn(),
      },
    },
    collapseResetKey: "thr_1",
    composer: {
      history: {
        currentDraft: { text: "", mentions: [], attachments: [] },
        entries: [],
        onSelectEntry: vi.fn(),
      },
      isFollowUpSubmitting: false,
      message: "",
      mentionRanges: [],
      onChangeMessage: vi.fn(),
      onModifierSubmit: vi.fn(),
      onSubmit: vi.fn(),
      compactPromptPlaceholder: "Send a follow-up",
      promptPlaceholder: "Send a follow-up",
      canModifierSubmit: false,
      steerActiveThreadOnEnter: false,
      submitMode: { kind: "ready" as const },
      threadRuntimeDisplayStatus: "idle" as const,
    },
  };
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  viewportMocks.isCompactViewport = false;
  viewportMocks.isPointerCoarse = false;
  viewportMocks.continuationData = {
    available: true,
    canRetryNow: true,
    pending: false,
    action: "retry",
    failureLabel: "Run failed",
    cause: "The provider did not start the turn within 5 minutes.",
    message: null,
    retryAt: null,
    retryAttempt: null,
    model: "gpt-test",
    permissionMode: null,
    checkout: null,
  };
  viewportMocks.attentionState = {
    data: { questions: [], callbacks: [] },
    error: null,
  };
});

describe("ComposerAboveDock combinations", () => {
  it.each([false, true])(
    "keeps error recovery opaque inside in-flow upper chrome above Glance and Latest below it (compact=%s)",
    (compact) => {
      viewportMocks.isCompactViewport = compact;

      const { container } = render(
        <ComposerPanelsProvider>
          <ComposerPanel title="Glance" icon={null}>
            <div>Card</div>
          </ComposerPanel>
          <FollowUpPromptBox
            {...baseProps()}
            attention={<ThreadContinueControl threadId="thr_1" errored />}
          />
        </ComposerPanelsProvider>,
      );

      const recoveryCard = screen
        .getByTestId("thread-continue-control")
        .closest("[data-composer-card]");

      const upperChrome = container.querySelector(
        "[data-composer-upper-chrome]",
      );

      const clip = upperChrome?.querySelector(
        "[data-composer-upper-chrome-clip]",
      );

      const content = clip?.querySelector(
        "[data-composer-upper-chrome-content]",
      );

      const latest = container.querySelector("[data-scroll-to-bottom-host]");
      const composer = container.querySelector("[data-app-composer]");

      const anchor = container.querySelector(
        "[data-follow-up-composer-anchor]",
      );

      const band = anchor?.querySelector("[data-composer-banner-band]");

      expect(recoveryCard?.getAttribute("data-composer-card-tone")).toBe(
        "error",
      );
      expect(recoveryCard?.className).not.toContain("bg-destructive/[0.04]");
      expect(content?.contains(recoveryCard ?? null)).toBe(true);
      expect(upperChrome?.nextElementSibling).toBe(anchor);
      expect(latest?.nextElementSibling).toBe(composer);
      expect(
        band?.contains(screen.getByRole("button", { name: "Glance" })),
      ).toBe(true);
    },
  );

  it("routes owner recovery into the error card and native waits into the unified strip drawer", () => {
    const { container, rerender } = render(
      <FollowUpPromptBox
        {...baseProps()}
        attention={
          <>
            <ThreadOwnerRecovery
              recovery={{
                kind: "failed",
                href: "/threads/thr_owner",
                title: "Parent",
              }}
            />
            <NativeThreadAttention threadId="thr_1" />
          </>
        }
      />,
    );

    const errorCard = container
      .querySelector("[data-composer-error-card]")
      ?.closest("[data-composer-card]");

    expect(errorCard?.getAttribute("data-composer-card-tone")).toBe("warning");
    expect(
      container.querySelectorAll("[data-composer-error-card]"),
    ).toHaveLength(1);

    viewportMocks.attentionState = {
      data: {
        questions: [],
        callbacks: [
          {
            id: "cb_1",
            threadId: "thr_1",
            sourceThreadId: null,
            sourceTitle: "Worker",
            sourceState: "working",
            reason: "Waiting for build",
            createdAt: Date.now(),
          },
          {
            id: "cb_2",
            threadId: "thr_waiter",
            sourceThreadId: "thr_1",
            sourceTitle: "Main",
            sourceState: "working",
            reason: "Needs result",
            createdAt: Date.now(),
          },
        ],
      },
      error: null,
    };

    rerender(
      <FollowUpPromptBox
        {...baseProps()}
        attention={<NativeThreadAttention threadId="thr_1" />}
      />,
    );

    expect(container.querySelector("[data-composer-error-card]")).toBeNull();
    const strip = container.querySelector("[data-composer-strip]");
    expect(strip).not.toBeNull();
    fireEvent.click(strip!.querySelector("button")!);
    expect(
      container.querySelector('[data-composer-strip-drawer="waits"]'),
    ).not.toBeNull();
    expect(
      container.querySelector("[data-native-callback='thr_1']"),
    ).not.toBeNull();
    expect(screen.getByText("Waiting on this chat")).not.toBeNull();
  });

  it("folds multiple detached errors into one card with inline expansion", () => {
    viewportMocks.attentionState = {
      data: { questions: [], callbacks: [] },
      error: new Error("boom"),
    };

    const { container } = render(
      <FollowUpPromptBox
        {...baseProps()}
        attention={
          <>
            <ThreadContinueControl threadId="thr_1" errored />
            <ThreadMachineStatusBanner
              host={
                {
                  id: "host_1",
                  name: "Dev box",
                  machineProviderId: "prov_1",
                  lifecycle: { phase: "suspended" },
                } as never
              }
              provider={undefined}
              phase="suspended"
              error="Resume timed out"
              onResume={vi.fn()}
            />
            <ThreadOwnerRecovery
              recovery={{
                kind: "failed",
                href: "/threads/thr_owner",
                title: "Parent",
              }}
            />
            <NativeThreadAttention threadId="thr_1" />
          </>
        }
      />,
    );

    expect(
      container.querySelectorAll("[data-composer-error-card]"),
    ).toHaveLength(1);
    expect(
      container
        .querySelector("[data-composer-error-card]")
        ?.contains(screen.getByTestId("thread-continue-control")),
    ).toBe(true);

    const more = container.querySelector<HTMLButtonElement>(
      "[data-composer-error-more]",
    );

    expect(more?.textContent).toContain("+3 more");
    fireEvent.click(more!);
    expect(
      container.querySelectorAll("[data-composer-error-row]"),
    ).toHaveLength(3);
  });

  it("routes auto-retrying onto the Tier 2 strip instead of the detached error card", () => {
    viewportMocks.continuationData = {
      ...viewportMocks.continuationData,
      pending: true,
      retryAt: Date.now() + 30_000,
      retryAttempt: 2,
      canRetryNow: true,
    };

    const { container } = render(
      <FollowUpPromptBox
        {...baseProps()}
        attention={<ThreadContinueControl threadId="thr_1" errored />}
      />,
    );

    expect(container.querySelector("[data-composer-error-card]")).toBeNull();
    const strip = container.querySelector("[data-composer-strip]");
    expect(
      strip?.contains(screen.getByRole("button", { name: "Retry now" })),
    ).toBe(true);
  });

  it("shares one unified strip row between live steps and Glance with a shared upward drawer", () => {
    const { container } = render(
      <ComposerPanelsProvider>
        <ComposerPanel title="Glance" icon={null}>
          <div>Glance body</div>
        </ComposerPanel>
        <FollowUpPromptBox
          {...baseProps()}
          working={{
            kind: "detail",
            label: "Verifying",
            detail: "Running checks",
            startedAt: Date.now(),
            pendingTodos: {
              sourceSeq: 1,
              updatedAt: Date.now(),
              items: [
                { id: "1", text: "One", status: "completed" },
                { id: "2", text: "Two", status: "completed" },
                { id: "3", text: "Three", status: "completed" },
                { id: "4", text: "Four", status: "completed" },
              ],
            },
          }}
        />
      </ComposerPanelsProvider>,
    );

    const band = container.querySelector("[data-composer-banner-band]");
    const strip = band?.querySelector("[data-composer-strip]");
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain("4/4 steps");
    expect(
      strip?.contains(screen.getByRole("button", { name: "Glance" })),
    ).toBe(true);
    fireEvent.click(strip!.querySelector('[role="status"]')!);
    expect(
      strip?.querySelector('[data-composer-strip-drawer="live"]'),
    ).not.toBeNull();
  });

  it("keeps native attention errors in an error-toned card", () => {
    viewportMocks.attentionState = {
      data: { questions: [], callbacks: [] },
      error: new Error("boom"),
    };

    render(<NativeThreadAttention threadId="thr_1" />);
    const card = screen.getByRole("alert").closest("[data-composer-card]");
    expect(card?.getAttribute("data-composer-card-tone")).toBe("error");
  });

  it("orders Glance, composerLip, backgroundActivity, and adjacent plugin banners inside the crown", () => {
    setPluginSlotRegistrations(
      "adjacent-fixture",
      makePluginRegistrationSet({
        composerCustomizations: [
          {
            id: "adj",
            scopes: ["thread"],
            banners: [
              {
                id: "bar",
                chrome: "bare",
                experimental_placement: "adjacent-to-composer",
                component: () => <div data-testid="adj-banner">Adjacent</div>,
              },
            ],
          },
        ],
      }),
    );

    const { container } = render(
      <ComposerPanelsProvider>
        <ComposerPanel title="Glance" icon={null}>
          <div>Glance body</div>
        </ComposerPanel>
        <FollowUpPromptBox
          {...baseProps()}
          pluginComposerScope={{ kind: "thread", threadId: "thr_1" }}
          composerLip={<div data-testid="lip">Lip</div>}
          backgroundActivity={<div data-testid="bg">Background</div>}
        />
      </ComposerPanelsProvider>,
    );

    const bandContent = container.querySelector(
      "[data-composer-banner-band-content]",
    );

    expect(
      [
        ...(bandContent?.querySelectorAll(
          '[data-panel-toggle="Glance"], [data-testid="lip"], [data-testid="bg"], [data-testid="adj-banner"]',
        ) ?? []),
      ].map(
        (node) =>
          node.getAttribute("data-testid") ??
          node.getAttribute("data-panel-toggle"),
      ),
    ).toEqual(["Glance", "lip", "bg", "adj-banner"]);
  });

  it("places inlineCompanion before the desktop banner stack so an attached queue stays last", () => {
    const { container } = render(
      <FollowUpPromptBox
        {...baseProps()}
        inlineCompanion={<div data-testid="companion">Companion</div>}
        queue={
          <PromptStackCard attachedToComposer ariaLabel="Queued messages">
            <div data-testid="queued">Queued</div>
          </PromptStackCard>
        }
        queuedMessageCount={1}
      />,
    );

    const content = container.querySelector(
      "[data-composer-upper-chrome-content]",
    );

    expect(content?.firstElementChild?.getAttribute("data-testid")).toBe(
      "companion",
    );
    expect(
      content?.lastElementChild?.hasAttribute("data-composer-banner-stack"),
    ).toBe(true);
  });

  it("keeps mobile working detail on the unified strip with an upward drawer above the flush queue", () => {
    viewportMocks.isCompactViewport = true;

    const { container } = render(
      <FollowUpPromptBox
        {...baseProps()}
        working={{
          kind: "detail",
          label: "Running",
          detail: "Running verification",
          startedAt: Date.now(),
        }}
        queue={
          <section data-composer-queue-section="" aria-label="Queued messages">
            Queued
          </section>
        }
        queuedMessageCount={1}
      />,
    );

    expect(container.querySelector("[data-composer-status-tray]")).toBeNull();
    const band = container.querySelector("[data-composer-banner-band]");
    const strip = band?.querySelector("[data-composer-strip]");
    const workingStatus = strip?.querySelector('[role="status"]');
    expect(workingStatus).not.toBeNull();
    fireEvent.click(workingStatus!);
    expect(
      strip?.querySelector('[data-composer-strip-drawer="live"]')?.textContent,
    ).toContain("Running verification");
    expect(band?.querySelector("[data-composer-queue-section]")).not.toBeNull();
  });

  it.each(["archive", "needs-you"] as const)(
    "pairs mobileActionRow (%s) with error recovery and adjacent plugin banner",
    (kind) => {
      viewportMocks.isCompactViewport = true;
      setPluginSlotRegistrations(
        "mobile-adj-fixture",
        makePluginRegistrationSet({
          composerCustomizations: [
            {
              id: "adj",
              scopes: ["thread"],
              banners: [
                {
                  id: "bar",
                  chrome: "bare",
                  experimental_placement: "adjacent-to-composer",
                  component: () => <div data-testid="adj-banner">Adjacent</div>,
                },
              ],
            },
          ],
        }),
      );

      const { container } = render(
        <FollowUpPromptBox
          {...baseProps()}
          pluginComposerScope={{ kind: "thread", threadId: "thr_1" }}
          attention={<ThreadContinueControl threadId="thr_1" errored />}
          mobileActionRow={
            kind === "archive" ? (
              <MobileArchiveReadinessRow
                onNotReady={vi.fn()}
                onArchive={vi.fn()}
              />
            ) : (
              <MobileNeedsYouRow
                text="Answer"
                onReply={vi.fn()}
                onDismiss={vi.fn()}
              />
            )
          }
        />,
      );

      const anchor = container.querySelector(
        "[data-follow-up-composer-anchor]",
      );

      expect(anchor?.hasAttribute("data-composer-mobile-action")).toBe(true);
      expect(
        anchor?.querySelector(
          "[data-composer-banner-band] [data-testid='adj-banner']",
        ),
      ).not.toBeNull();
      expect(
        container
          .querySelector("[data-composer-upper-chrome-content]")
          ?.contains(screen.getByTestId("thread-continue-control")),
      ).toBe(true);
    },
  );

  it("renders the mobile pending interaction trigger on an opaque raised card", () => {
    viewportMocks.isCompactViewport = true;

    render(
      <MobilePendingInteractionProvider>
        <PendingInteractionShell
          label="Approval needed"
          expandedByDefault={false}
          testId="mobile-pending"
        >
          {() => <div>Details</div>}
        </PendingInteractionShell>
      </MobilePendingInteractionProvider>,
    );

    const card = screen.getByTestId("mobile-pending");
    expect(card.className).toContain("bg-surface-raised-solid");
    expect(card.className).not.toContain("bg-surface-recessed");
    fireEvent.click(screen.getByRole("button", { name: "Approval needed" }));
    expect(
      screen.getByRole("dialog", { name: "Approval needed" }),
    ).toBeTruthy();
  });

  it("pins mobile two-tap Archive at the trailing edge of the unified strip in idle and active states", () => {
    const onArchive = vi.fn();
    viewportMocks.isCompactViewport = false;

    const { container, rerender } = render(
      <ComposerPanelsProvider>
        <ComposerPanel title="Glance" icon={null}>
          <div>Glance body</div>
        </ComposerPanel>
        <FollowUpPromptBox
          {...baseProps()}
          mobileArchiveAction={
            <MobileTwoTapArchiveButton threadId="thr_1" onArchive={onArchive} />
          }
        />
      </ComposerPanelsProvider>,
    );

    expect(container.querySelector("[data-mobile-archive-button]")).toBeNull();

    viewportMocks.isCompactViewport = true;
    rerender(
      <ComposerPanelsProvider>
        <ComposerPanel title="Glance" icon={null}>
          <div>Glance body</div>
        </ComposerPanel>
        <FollowUpPromptBox
          {...baseProps()}
          mobileArchiveAction={
            <MobileTwoTapArchiveButton threadId="thr_1" onArchive={onArchive} />
          }
        />
      </ComposerPanelsProvider>,
    );

    const idleStrip = container.querySelector("[data-composer-strip-idle]");

    const idleArchive = idleStrip?.querySelector<HTMLButtonElement>(
      "[data-composer-strip-trailing] [data-mobile-archive-button]",
    );

    expect(idleArchive).not.toBeNull();
    expect(idleStrip?.hasAttribute("data-has-trailing")).toBe(true);

    rerender(
      <ComposerPanelsProvider>
        <ComposerPanel title="Glance" icon={null}>
          <div>Glance body</div>
        </ComposerPanel>
        <FollowUpPromptBox
          {...baseProps()}
          working={{
            kind: "detail",
            label: "Verifying",
            detail: "Running checks",
            startedAt: Date.now(),
            pendingTodos: {
              sourceSeq: 1,
              updatedAt: Date.now(),
              items: [{ id: "1", text: "One", status: "in_progress" }],
            },
          }}
          mobileArchiveAction={
            <MobileTwoTapArchiveButton threadId="thr_1" onArchive={onArchive} />
          }
        />
      </ComposerPanelsProvider>,
    );

    const activeStrip = container.querySelector("[data-composer-strip]");

    const activeTrailing = activeStrip?.querySelector(
      "[data-composer-strip-trailing]",
    );

    const activeArchive = activeTrailing?.querySelector<HTMLButtonElement>(
      "[data-mobile-archive-button]",
    );

    expect(activeStrip?.hasAttribute("data-composer-strip-idle")).toBe(false);
    expect(activeArchive).not.toBeNull();
    expect(activeStrip?.lastElementChild).toBe(activeTrailing);

    fireEvent.click(activeArchive!);
    expect(onArchive).not.toHaveBeenCalled();
    expect(activeArchive?.getAttribute("data-mobile-archive-button")).toBe(
      "armed",
    );
    fireEvent.click(activeArchive!);
    expect(onArchive).toHaveBeenCalledTimes(1);

    rerender(
      <ComposerPanelsProvider>
        <ComposerPanel title="Glance" icon={null}>
          <div>Glance body</div>
        </ComposerPanel>
        <FollowUpPromptBox
          {...baseProps()}
          mobileActionRow={
            <MobileArchiveReadinessRow
              onNotReady={vi.fn()}
              onArchive={vi.fn()}
            />
          }
          mobileArchiveAction={
            <MobileTwoTapArchiveButton threadId="thr_1" onArchive={onArchive} />
          }
        />
      </ComposerPanelsProvider>,
    );

    expect(container.querySelector("[data-mobile-archive-button]")).toBeNull();
  });

  it("keeps the saved request visible as cleanup stalls and removes the notice on release", () => {
    const view = (title: string, blocked = false, retryAt?: number) => {
      const work = makeThreadWorkSummary({
        primary: {
          label: blocked ? "blocked" : "waiting",
          reason: {
            code: blocked ? "workspace-cleanup" : "external-wait",
            text: title,
          },
        },
        notices: [
          {
            id: "retry",
            sourceId: "thr_1",
            code: "workspace-cleanup",
            severity: blocked ? "warning" : "info",
            title,
            text: "Your message is saved.",
            ...(retryAt !== undefined && { retryAt }),
          },
        ],
      });

      return (
        <FollowUpPromptBox
          {...baseProps()}
          attention={
            <ThreadWorkErrorRegistrar
              threadId="thr_1"
              work={title ? work : null}
            />
          }
        />
      );
    };

    const { rerender } = render(view("Cleaning up on Worker"));

    const trigger = screen.getByRole("button", {
      name: /Cleaning up on Worker/,
    });

    fireEvent.click(trigger);
    expect(screen.getByText(/Your message is saved/)).toBeTruthy();
    const next = Date.now() + 60_000;
    rerender(view("Cleanup on Worker failed", false, next));

    const time = new Date(next).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });

    expect(trigger.textContent).toContain("Next attempt at " + time);
    rerender(view("Cleanup needs attention", true));
    expect(trigger.textContent).not.toContain("Next attempt");
    expect(screen.queryByText("Blocked")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Cleanup needs attention/ }),
    ).toBe(trigger);
    expect(screen.getByText(/Your message is saved/)).toBeTruthy();
    rerender(view("Origin is full"));
    expect(screen.getByRole("button", { name: /Origin is full/ })).toBe(
      trigger,
    );
    rerender(view(""));
    expect(screen.queryByText(/Origin is full/)).toBeNull();
  });

  it("closes an open strip drawer when Escape is pressed on the strip trigger", () => {
    const { container } = render(
      <FollowUpPromptBox
        {...baseProps()}
        working={{
          kind: "detail",
          label: "Running",
          detail: "Running verification",
          startedAt: Date.now(),
        }}
      />,
    );

    const strip = container.querySelector("[data-composer-strip]");
    const trigger = strip?.querySelector<HTMLButtonElement>('[role="status"]')!;
    fireEvent.click(trigger);
    expect(
      strip?.querySelector('[data-composer-strip-drawer="live"]'),
    ).not.toBeNull();

    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(
      strip?.querySelector('[data-composer-strip-drawer="live"]'),
    ).toBeNull();
  });

  it("collapses an open strip drawer and error expansion when collapseResetKey changes", () => {
    const { container, rerender } = render(
      <ComposerPanelsProvider>
        <FollowUpPromptBox
          {...baseProps()}
          collapseResetKey="thr_a"
          attention={
            <>
              <ThreadContinueControl threadId="thr_a" errored />
              <ThreadOwnerRecovery
                recovery={{
                  kind: "failed",
                  href: "/threads/thr_owner",
                  title: "Parent",
                }}
              />
            </>
          }
          working={{
            kind: "detail",
            label: "Running",
            detail: "Running verification",
            startedAt: Date.now(),
          }}
        />
      </ComposerPanelsProvider>,
    );

    fireEvent.click(
      container.querySelector<HTMLButtonElement>("[data-composer-error-more]")!,
    );
    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        '[data-composer-strip] [role="status"]',
      )!,
    );
    expect(
      container.querySelector("[data-composer-error-more-list]"),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-composer-strip-drawer="live"]'),
    ).not.toBeNull();

    rerender(
      <ComposerPanelsProvider>
        <FollowUpPromptBox
          {...baseProps()}
          collapseResetKey="thr_b"
          attention={
            <>
              <ThreadContinueControl threadId="thr_b" errored />
              <ThreadOwnerRecovery
                recovery={{
                  kind: "failed",
                  href: "/threads/thr_owner",
                  title: "Parent",
                }}
              />
            </>
          }
          working={{
            kind: "detail",
            label: "Running",
            detail: "Running verification",
            startedAt: Date.now(),
          }}
        />
      </ComposerPanelsProvider>,
    );

    expect(
      container.querySelector("[data-composer-error-more-list]"),
    ).toBeNull();
    expect(
      container.querySelector('[data-composer-strip-drawer="live"]'),
    ).toBeNull();
  });

  it("omits the strip overflow divider when no panels or overflow items are mounted", () => {
    const { container } = render(
      <FollowUpPromptBox
        {...baseProps()}
        working={{
          kind: "detail",
          label: "Running",
          detail: "Running verification",
          startedAt: Date.now(),
        }}
      />,
    );

    const strip = container.querySelector("[data-composer-strip]");
    expect(
      strip?.querySelector("[data-composer-strip-overflow-wrap]"),
    ).toBeNull();
    expect(strip?.querySelector("span.w-px")).toBeNull();
  });

  it("shows a warning-tinted +1 overflow and drawer entry when Plan mode precedes a model fallback", () => {
    const { container } = render(
      <FollowUpPromptBox
        {...baseProps()}
        stack={
          <>
            <ThreadPromptModeCard
              activePromptMode={{
                mode: "plan",
                providerId: "codex",
                prompt: "Audit composer chrome",
              }}
              isExpanded={false}
              onToggle={vi.fn()}
            />
            <ThreadModelFallbackCard
              threadId="thr_1"
              fallback={{
                sourceSeq: 1,
                detectedAt: Date.now(),
                originalModel: "claude-opus-4-6",
                fallbackModel: "claude-sonnet-4-6",
                reason: "provider",
                message: "Fell back after capacity limit",
              }}
            />
          </>
        }
      />,
    );

    const strip = container.querySelector("[data-composer-strip]");

    const overflow = strip?.querySelector<HTMLButtonElement>(
      "[data-composer-strip-overflow]",
    );

    expect(overflow?.textContent).toContain("+1");
    expect(overflow?.className).toContain("text-warning-text");

    fireEvent.click(overflow!);
    expect(
      strip?.querySelector('[data-composer-strip-drawer="notices"]')
        ?.textContent,
    ).toContain("Model fallback");
  });

  it("fills the idle strip with Glance summary and keeps Glance anchored left when active", () => {
    const { container, rerender } = render(
      <ComposerPanelsProvider>
        <ComposerPanel
          title="Glance"
          icon={null}
          status={<span data-testid="glance-dot" />}
          summary="Working · Running checks"
        >
          <div>Glance body</div>
        </ComposerPanel>
        <FollowUpPromptBox {...baseProps()} />
      </ComposerPanelsProvider>,
    );

    const idleStrip = container.querySelector<HTMLElement>(
      "[data-composer-strip]",
    )!;

    expect(idleStrip.hasAttribute("data-composer-strip-idle")).toBe(true);
    expect(idleStrip.getAttribute("data-composer-strip-panel-count")).toBe("1");
    expect(idleStrip.style.getPropertyValue("--composer-strip-columns")).toBe(
      "minmax(0, 1fr)",
    );
    expect(idleStrip.querySelector("[data-panel-summary]")?.textContent).toBe(
      "Working · Running checks",
    );
    expect(
      idleStrip
        .querySelector("[data-composer-panels]")
        ?.hasAttribute("data-composer-panels-compact"),
    ).toBe(false);

    rerender(
      <ComposerPanelsProvider>
        <ComposerPanel
          title="Glance"
          icon={null}
          status={<span data-testid="glance-dot" />}
          summary="Working · Running checks"
        >
          <div>Glance body</div>
        </ComposerPanel>
        <FollowUpPromptBox
          {...baseProps()}
          stack={
            <ThreadPromptModeCard
              activePromptMode={{
                mode: "plan",
                providerId: "codex",
                prompt: "Design predictable strip",
              }}
              isExpanded={false}
              onToggle={vi.fn()}
            />
          }
        />
      </ComposerPanelsProvider>,
    );

    const activeStrip = container.querySelector<HTMLElement>(
      "[data-composer-strip]",
    )!;

    expect(activeStrip.hasAttribute("data-composer-strip-idle")).toBe(false);
    expect(activeStrip.style.getPropertyValue("--composer-strip-columns")).toBe(
      "minmax(0, 1fr) fit-content(65%)",
    );
    expect(
      activeStrip
        .querySelector("[data-composer-panels]")
        ?.getAttribute("data-composer-panels-compact"),
    ).toBe("true");
    expect(activeStrip.className).not.toContain("var(--timeline-accent)");
    expect(
      activeStrip.querySelector("[data-composer-strip-main]")?.className,
    ).toContain("var(--timeline-accent)");
  });

  it("allocates two equal idle columns for Glance and Goal", () => {
    const { container } = render(
      <ComposerPanelsProvider>
        <ComposerPanel
          title="Codex goal"
          panelKey="goal"
          icon={null}
          summary="Ship strip"
        >
          <div>Goal body</div>
        </ComposerPanel>
        <ComposerPanel title="Glance" icon={null} summary="Done · Ready">
          <div>Glance body</div>
        </ComposerPanel>
        <FollowUpPromptBox {...baseProps()} />
      </ComposerPanelsProvider>,
    );

    const strip = container.querySelector<HTMLElement>(
      "[data-composer-strip]",
    )!;

    expect(strip.getAttribute("data-composer-strip-panel-count")).toBe("2");
    expect(strip.style.getPropertyValue("--composer-strip-columns")).toBe(
      "minmax(0, 1fr) minmax(0, 1fr)",
    );
  });

  it.each([0, 40])(
    "keeps Archive available without activity or panels on phones (reserved height %i)",
    (reservedHeight) => {
      viewportMocks.isCompactViewport = true;
      const onArchive = vi.fn();

      const { container } = render(
        <ComposerPanelsProvider reservedHeight={reservedHeight}>
          <FollowUpPromptBox
            {...baseProps()}
            mobileArchiveAction={
              <MobileTwoTapArchiveButton
                threadId="thr_1"
                onArchive={onArchive}
              />
            }
          />
        </ComposerPanelsProvider>,
      );

      const archive = screen.getByRole("button", { name: "Archive chat" });

      const strip = container.querySelector<HTMLElement>(
        "[data-composer-strip-idle]",
      );

      expect(strip?.contains(archive)).toBe(true);
      expect(strip?.style.getPropertyValue("--composer-strip-columns")).toBe(
        "minmax(0, 1fr)",
      );
      fireEvent.click(archive);
      expect(onArchive).not.toHaveBeenCalled();
      fireEvent.click(
        screen.getByRole("button", { name: "Tap again to archive chat" }),
      );
      expect(onArchive).toHaveBeenCalledOnce();
    },
  );

  it("collapses the empty strip on desktop even when passed a mobile action", () => {
    viewportMocks.isCompactViewport = false;

    const { container } = render(
      <ComposerPanelsProvider>
        <FollowUpPromptBox
          {...baseProps()}
          mobileArchiveAction={
            <MobileTwoTapArchiveButton threadId="thr_1" onArchive={vi.fn()} />
          }
        />
      </ComposerPanelsProvider>,
    );

    expect(container.querySelector("[data-composer-strip]")).toBeNull();
  });

  it("keeps the active to-do visible beside the goal when a question interrupts Glance", () => {
    const screenFor = (blocking: boolean) => (
      <ComposerPanelsProvider blocking={blocking}>
        <ComposerPanel title="Glance" icon={null} summary="Working">
          Run summary
        </ComposerPanel>
        <ComposerPanel
          title="Goal"
          icon={null}
          panelKey="goal"
          summary="Ship the update"
        >
          Objective
        </ComposerPanel>
        <FollowUpPromptBox
          {...baseProps()}
          stack={
            <ThreadTodoCard
              pendingTodos={{
                sourceSeq: 1,
                updatedAt: 1,
                items: [
                  { id: "t1", text: "Audit strip", status: "completed" },
                  { id: "t2", text: "Release", status: "pending" },
                  { id: "t3", text: "Fix layout", status: "in_progress" },
                ],
              }}
            />
          }
        />
      </ComposerPanelsProvider>
    );

    const { container, rerender } = render(screenFor(false));
    const strip = container.querySelector("[data-composer-strip]")!;
    expect(strip.getAttribute("data-composer-strip-panel-count")).toBe("3");

    const button = screen.getByRole("button", {
      name: "To-do list: 1 of 3 items complete. Fix layout",
    });

    expect(button.querySelector("[data-panel-summary]")?.textContent).toBe(
      "Fix layout",
    );
    expect(button.querySelector("[data-panel-status]")?.textContent).toBe(
      "1/3",
    );
    rerender(screenFor(true));
    expect(strip.getAttribute("data-composer-strip-panel-count")).toBe("2");
    expect(strip.querySelector('[data-panel-toggle="Glance"]')).toBeNull();
    expect(strip.contains(button)).toBe(true);
    fireEvent.click(button);
    const list = screen.getByRole("region", { name: "To-dos" });
    expect(
      [...list.querySelectorAll("li")].map((row) => row.textContent),
    ).toEqual([
      "In progress: Fix layout",
      "Pending: Release",
      "Completed: Audit strip",
    ]);
    fireEvent.keyDown(list, { key: "Escape" });
    expect(document.activeElement).toBe(button);
    rerender(screenFor(false));
    expect(strip.getAttribute("data-composer-strip-panel-count")).toBe("3");
    expect(document.activeElement).toBe(button);
  });

  it("keeps single-line strip layout for suggestion loading, failed, and none states", () => {
    const { container, rerender } = render(
      <FollowUpPromptBox
        {...baseProps()}
        stack={
          <ComposerSuggestionCard
            suggestion={{ status: "loading", onDismiss: vi.fn() }}
            animate={false}
          />
        }
      />,
    );

    expect(
      container.querySelector('[data-composer-suggestion-card="loading"]')
        ?.className,
    ).toContain("flex-1");
    expect(
      screen.getByText("Suggesting a reply…").closest('[role="status"]')
        ?.className,
    ).toContain("flex-1");

    rerender(
      <FollowUpPromptBox
        {...baseProps()}
        stack={
          <ComposerSuggestionCard
            suggestion={{
              status: "failed",
              message: "Network timeout",
              onRetry: vi.fn(),
              onDismiss: vi.fn(),
            }}
            animate={false}
          />
        }
      />,
    );

    expect(screen.getByRole("alert").textContent).toBe("Network timeout");
    expect(screen.getByRole("alert").className).toContain("truncate");

    rerender(
      <FollowUpPromptBox
        {...baseProps()}
        stack={
          <ComposerSuggestionCard
            suggestion={{
              status: "none",
              reason: "Waiting on CI",
              onRequest: vi.fn(),
              onDismiss: vi.fn(),
            }}
            animate={false}
          />
        }
      />,
    );

    expect(screen.getByText("Waiting on CI").className).toContain("truncate");
  });

  it("keeps suggestion details and actions available beside Glance and Archive", () => {
    viewportMocks.isCompactViewport = true;
    const onRequest = vi.fn();
    const onDismiss = vi.fn();
    const onArchive = vi.fn();
    const reason = "The release is waiting for checks to finish.".repeat(8);

    render(
      <ComposerPanelsProvider>
        <ComposerPanel title="Glance" icon={null}>
          Chat progress
        </ComposerPanel>
        <FollowUpPromptBox
          {...baseProps()}
          stack={
            <ComposerSuggestionCard
              suggestion={{ status: "none", reason, onRequest, onDismiss }}
              animate={false}
            />
          }
          mobileArchiveAction={
            <MobileTwoTapArchiveButton threadId="thr_1" onArchive={onArchive} />
          }
        />
      </ComposerPanelsProvider>,
    );

    const heading = screen.getByRole("button", { name: "No suggested reply" });
    fireEvent.click(screen.getByRole("button", { name: "Glance" }));
    expect(screen.getByText("Chat progress")).toBeTruthy();
    fireEvent.click(heading);
    expect(screen.queryByText("Chat progress")).toBeNull();

    const drawer = screen.getByRole("region", { name: "Notices" });
    expect(drawer.textContent).toContain(reason);

    const request = screen.getByRole("button", {
      name: "Suggest a reply anyway",
    });

    expect(drawer.contains(request)).toBe(true);
    fireEvent.click(request);
    expect(onRequest).toHaveBeenCalledOnce();
    request.focus();
    fireEvent.keyDown(request, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Notices" })).toBeNull();
    expect(document.activeElement).toBe(heading);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss suggestion" }));
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(onArchive).not.toHaveBeenCalled();
  });

  it("surfaces dismissed mobile Needs you across the full strip without a trailing ghost button", () => {
    viewportMocks.isCompactViewport = true;

    function PendingStateHarness() {
      const mobileNeedsYou = useMobileNeedsYouPresentation("thr_1", "req_1");

      return (
        <FollowUpPromptBox
          {...baseProps()}
          pluginComposerScope={{ kind: "thread", threadId: "thr_1" }}
          mobileActionRow={
            mobileNeedsYou.presentation !== "chat" ? (
              <MobileNeedsYouRow
                text="Approve deploy"
                onReply={mobileNeedsYou.reply}
                onDismiss={mobileNeedsYou.dismiss}
              />
            ) : null
          }
        />
      );
    }

    const { container } = render(
      <MobileNeedsYouProvider>
        <PendingStateHarness />
      </MobileNeedsYouProvider>,
    );

    expect(
      screen.getByRole("button", {
        name: "Dismiss request and return to chat",
      }),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Dismiss request and return to chat",
      }),
    );

    const strip = container.querySelector("[data-composer-strip]");
    expect(strip?.getAttribute("data-composer-strip-tone")).toBe("warning");
    expect(strip?.querySelector("[data-composer-strip-trailing]")).toBeNull();
    expect(
      strip?.contains(
        screen.getByRole("button", {
          name: "Needs you: reopen pending request",
        }),
      ),
    ).toBe(true);
  });

  it("surfaces secondary live activity in +1 overflow even when detail equals label", () => {
    const { container } = render(
      <FollowUpPromptBox
        {...baseProps()}
        stack={
          <ThreadPromptModeCard
            activePromptMode={{
              mode: "plan",
              providerId: "codex",
              prompt: "Check overflow",
            }}
            isExpanded={false}
            onToggle={vi.fn()}
          />
        }
        working={{
          kind: "detail",
          label: "Running checks",
          detail: "Running checks",
          startedAt: Date.now(),
        }}
      />,
    );

    const strip = container.querySelector("[data-composer-strip]");

    const overflow = strip?.querySelector<HTMLButtonElement>(
      "[data-composer-strip-overflow]",
    );

    expect(overflow?.textContent).toContain("+1");
    fireEvent.click(overflow!);
    expect(
      strip?.querySelector('[data-composer-strip-drawer="live"]')?.textContent,
    ).toContain("Running checks");
  });

  it("removes empty contents wrappers for registered native callbacks and gives error card a container query", () => {
    viewportMocks.attentionState = {
      data: {
        questions: [],
        callbacks: [
          {
            id: "cb_1",
            threadId: "thr_1",
            sourceThreadId: null,
            sourceTitle: "Worker",
            sourceState: "working",
            reason: "Waiting for build",
            createdAt: Date.now(),
          },
        ],
      },
      error: null,
    };

    const { container } = render(
      <FollowUpPromptBox
        {...baseProps()}
        attention={
          <>
            <ThreadContinueControl threadId="thr_1" errored />
            <NativeThreadAttention threadId="thr_1" />
          </>
        }
      />,
    );

    const stack = container.querySelector("[data-composer-banner-stack]");
    expect(stack?.querySelector(".contents")).toBeNull();
    expect(
      container.querySelector("[data-composer-error-card]")?.className,
    ).toContain("@container/thread-recovery");
  });
});
