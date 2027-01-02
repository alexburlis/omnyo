// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { setComposerSuggestion } from "@/lib/composer-suggestions";
import { Provider } from "jotai";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderedMentionSuggestions } from "@omnyo/client-core";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  FollowUpPromptBox,
  type FollowUpSubmitMode,
} from "@/components/promptbox/FollowUpPromptBox";
import { ComposerPanel, ComposerPanelsProvider } from "./ComposerPanels";
import { ComposerThreadDetailsContext } from "./ComposerThreadDetailsContext";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { sdk } from "@/lib/sdk";
import type { PromptBoxChatMenu } from "@/components/promptbox/PromptBoxActionsMenu";
import { MOTION_DURATION_MS, MOTION_EASE } from "@omnyo/shared-ui/motion";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";

function render(ui: ReactElement) {
  const QueryWrapper = createQueryClientTestHarness().wrapper;

  return renderBase(ui, {
    wrapper: ({ children }) => (
      <QueryWrapper>
        <TooltipProvider>{children}</TooltipProvider>
      </QueryWrapper>
    ),
  });
}

const mocks = vi.hoisted(() => {
  const values = {
    captureHeight: vi.fn(),
    executionControls: vi.fn(),
    isCompactViewport: false,
    isPointerCoarse: false,
    voiceState: "idle",
    scrollToBottom: vi.fn(),
    permissionModePicker: vi.fn(),
  };

  return Object.assign(values, {});
});

const NO_MENTION_SUGGESTIONS: OrderedMentionSuggestions = {
  groups: [],
  suggestions: [],
};

let resizeObserverCallback: ResizeObserverCallback | null = null;

vi.mock("@/components/ui/bottom-anchored-scroll-body.js", () => {
  const anchor = {
    isAtBottom: false,
    scrollToBottom: mocks.scrollToBottom,
    scrollElementIntoView: vi.fn(),
    scrollElementIntoViewClampedToMaxScroll: vi.fn(),
    holdContentPosition: vi.fn(),
  };

  return {
    useBottomAnchoredScroll: () => anchor,
    useBottomAnchoredScrollActions: () => anchor,
  };
});

vi.mock("@omnyo/shared-ui/hooks/use-compact-viewport", () => ({
  useIsCompactViewport: () => mocks.isCompactViewport,
}));

vi.mock("@omnyo/shared-ui/hooks/use-pointer-coarse", () => ({
  usePointerCoarse: () => mocks.isPointerCoarse,
}));

vi.mock("@/hooks/queries/system-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/queries/system-queries")>()),
  useSystemConfig: () => ({
    data: {
      keybindings: [
        {
          command: "composer.focus",
          desktopOnly: false,
          shortcut: {
            key: "c",
            mod: false,
            meta: true,
            control: false,
            alt: false,
            shift: true,
          },
          when: {
            all: ["mainSurface", "promptAvailable"],
            none: [],
          },
        },
        {
          command: "composer.terminal.toggle",
          desktopOnly: false,
          shortcut: {
            key: "j",
            mod: false,
            meta: true,
            control: false,
            alt: false,
            shift: false,
          },
          when: {
            all: ["mainSurface", "promptAvailable"],
            none: ["modalOpen"],
          },
        },
      ],
    },
  }),
}));

vi.mock("@/components/promptbox/PromptBoxInternal", async () => {
  const { ComposerCommand, ComposerCommandOwnerProvider } =
    await import("@/components/promptbox/composer-commands");

  const { PromptBoxActionsMenu } =
    await import("@/components/promptbox/PromptBoxActionsMenu");

  return {
    DEFAULT_COMPOSER_SCOPE: { kind: "new-thread", projectId: null },
    PromptBoxInternal: ({
      surface,
      chatMenu,
      footerStart,
      modeHeader,
      compact,
      onSubmit,
      onEscape,
      blurOnPointerSubmit,
      promptBoxRef,
      submission,
      machineAccessory,
      submitAccessory,
      contextIndicator,
      suppressPluginComposerCustomizations,
      placeholder,
      onFocusCommand,
      inputMode,
      typeahead,
    }: {
      inputMode?: {
        trigger: string;
        active: boolean;
        onActiveChange: (active: boolean) => void;
      };
      typeahead?: { command: { triggers: readonly string[] } };
      surface?: "flat" | "raised";
      chatMenu?: PromptBoxChatMenu;
      footerStart?: ReactNode;
      modeHeader?: ReactNode;
      compact?: {
        isCompact: boolean;
      };
      onSubmit: () => void;
      onEscape?: () => void;
      blurOnPointerSubmit?: boolean;
      promptBoxRef?: {
        current: {
          captureHeightForLayoutChange: () => void;
          focusEnd: () => void;
        } | null;
      };
      submission?: {
        disabled?: boolean;
        onModifierSubmit?: () => void;
        onStop?: () => void;
        stopHint?: ReactNode;
        isRunning?: boolean;
        swapSubmitActions?: boolean;
        showModifierSubmitAction?: boolean;
        title?: string;
        icon?: string;
        label?: string;
      };
      machineAccessory?: ReactNode;
      submitAccessory?: ReactNode;
      contextIndicator?: ReactNode;
      suppressPluginComposerCustomizations?: boolean;
      placeholder?: string;
      onFocusCommand?: () => void;
    }) => (
      <>
        <ComposerCommandOwnerProvider value={() => true}>
          {onFocusCommand ? (
            <ComposerCommand command="composer.focus" run={onFocusCommand} />
          ) : null}
        </ComposerCommandOwnerProvider>
        <div
          data-testid="prompt-box"
          data-promptbox=""
          data-surface={surface}
          data-compact={compact?.isCompact}
          data-placeholder={placeholder}
          data-command-triggers={typeahead?.command.triggers.join("")}
          data-submit-icon={submission?.icon}
          data-submit-label={submission?.label}
          data-plugin-customizations-suppressed={
            suppressPluginComposerCustomizations ? "true" : "false"
          }
        >
          {modeHeader}
          {chatMenu ? (
            <PromptBoxActionsMenu onAction={() => {}} chat={chatMenu} />
          ) : null}
          {footerStart}
          <input
            aria-label="Follow-up prompt"
            ref={(node) => {
              if (!promptBoxRef) return;
              promptBoxRef.current = node
                ? {
                    captureHeightForLayoutChange: mocks.captureHeight,
                    focusEnd: () => {
                      node.focus();
                      node.setSelectionRange(
                        node.value.length,
                        node.value.length,
                      );
                    },
                  }
                : null;
            }}
          />
          <button
            type="button"
            disabled={submission?.disabled}
            onClick={(event) => {
              if (submission?.swapSubmitActions) {
                submission.onModifierSubmit?.();
              } else {
                onSubmit();
              }

              if (
                blurOnPointerSubmit &&
                event.detail > 0 &&
                document.activeElement instanceof HTMLElement
              ) {
                document.activeElement.blur();
              }
            }}
          >
            Submit
          </button>
          <button
            type="button"
            title={submission?.title}
            data-show-modifier-action={submission?.showModifierSubmitAction}
            onClick={
              submission?.swapSubmitActions
                ? onSubmit
                : submission?.onModifierSubmit
            }
          >
            Modifier submit
          </button>
          {submission?.isRunning && submission.onStop ? (
            <button
              type="button"
              aria-label="Stop run"
              onClick={submission.onStop}
            >
              Stop run{submission.stopHint}
            </button>
          ) : null}
          <div data-promptbox-action-row="">
            {machineAccessory}
            {submitAccessory}
          </div>
          {contextIndicator}
          {onEscape ? (
            <button type="button" onClick={onEscape}>
              Escape
            </button>
          ) : null}
          {inputMode ? (
            <button
              type="button"
              onClick={() => inputMode.onActiveChange(!inputMode.active)}
            >
              {inputMode.active
                ? "Backspace in empty prompt"
                : `Type ${inputMode.trigger} in empty prompt`}
            </button>
          ) : null}
        </div>
      </>
    ),
  };
});

vi.mock("@/components/promptbox/usePromptVoice", () => ({
  usePromptVoice: () => ({
    state: mocks.voiceState,
    isSupported: false,
    stream: null,
    start: vi.fn(),
    stop: vi.fn(),
    cancel: vi.fn(),
  }),
}));

vi.mock("@/components/promptbox/ExecutionControls", () => ({
  ExecutionControls: (props: { disabled?: boolean }) => {
    mocks.executionControls(props);

    return <span data-testid="execution-controls" />;
  },
}));

vi.mock("@/components/pickers/PermissionModePicker", () => ({
  PermissionModePicker: (props: {
    disabled?: boolean;
    presentation?: "label" | "icon";
  }) => {
    mocks.permissionModePicker(props);

    return (
      <button type="button" disabled={props.disabled}>
        Permission mode
      </button>
    );
  },
}));

vi.mock("@/components/secondary-panel/lazySecondaryPanelComponents", () => ({
  preloadThreadTerminal: vi.fn(),
  LazyThreadTerminalPanel: ({ terminalId }: { terminalId: string }) => (
    <div data-testid="composer-terminal-view" data-terminal-id={terminalId} />
  ),
}));

vi.mock("@/hooks/queries/host-queries", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePrimaryHost: () => ({ id: "host_test" }),
  useHosts: () => ({
    data: [
      { id: "host_test", name: "Studio Mac", status: "connected" },
      { id: "other", name: "5080", status: "connected" },
    ],
    isPending: false,
  }),
}));

vi.mock("@/views/thread-detail/ThreadTimelineScrollToBottomButton", () => ({
  ThreadTimelineScrollToBottomButton: () => null,
}));

vi.mock("@/components/thread/timeline", () => ({
  ThreadContextWindowIndicator: () => (
    <button type="button">Context window</button>
  ),
}));

const CONTEXT_WINDOW_USAGE = {
  usedTokens: 1000,
  modelContextWindow: 10000,
  estimated: false,
};

function createFollowUpPromptBoxProps(
  submitMode: FollowUpSubmitMode,
): Parameters<typeof FollowUpPromptBox>[0] {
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
    composer: {
      history: {
        currentDraft: { text: "Follow up", mentions: [], attachments: [] },
        entries: [],
        onSelectEntry: vi.fn(),
      },
      isFollowUpSubmitting: false,
      message: "Follow up",
      mentionRanges: [],
      onChangeMessage: vi.fn(),
      onModifierSubmit: vi.fn(),
      onSubmit: vi.fn(),
      compactPromptPlaceholder: "Ask a follow-up",
      promptPlaceholder: "Ask for a follow-up",
      canModifierSubmit: true,
      steerActiveThreadOnEnter: false,
      submitMode,
      threadRuntimeDisplayStatus:
        submitMode.kind === "queue" ? "active" : "idle",
    },
    contextWindowUsage: null,
    execution: {
      provider: {
        selectedId: "codex",
      },
      model: {
        selected: "gpt-5",
        options: [],
        moreOptions: [],
        isLoading: false,
        loadFailed: false,
        onChange: vi.fn(),
      },
      reasoning: {
        value: "medium",
        options: [],
        onChange: vi.fn(),
      },
      selection: { onChange: vi.fn() },
      catalog: { providers: [], verified: true, modelOptions: [] },
    },
    permission: {
      value: "accept-edits",
      options: [{ value: "accept-edits", label: "Accept Edits" }],
      onChange: vi.fn(),
      supported: true,
    },
    typeahead: {
      mention: {
        results: NO_MENTION_SUGGESTIONS,
        isLoading: false,
        isRefreshing: false,
        isError: false,
        onQueryChange: vi.fn(),
      },
      command: {
        triggers: [],
        suggestions: [],
        isLoading: false,
        isError: false,
        hasMore: false,
        isLoadingMore: false,
        loadMore: vi.fn(),
        onQueryChange: vi.fn(),
      },
    },
    collapseResetKey: "thr_test",
  };
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  mocks.isCompactViewport = false;
  mocks.isPointerCoarse = false;
  mocks.voiceState = "idle";
  resizeObserverCallback = null;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resizeObserverCallback = callback;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});

describe("FollowUpPromptBox", () => {
  it("keeps the editor mounted while the first model controls resolve or fail", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    const model = { ...props.execution.model, selected: "", isLoading: true };
    const pending = { ...props.execution, model };

    const view = render(<FollowUpPromptBox {...props} execution={pending} />);
    const editor = screen.getByRole("textbox", { name: "Follow-up prompt" });
    expect(
      screen.getByRole("status", { name: "Loading model controls" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("execution-controls")).toBeNull();

    view.rerender(
      <FollowUpPromptBox
        {...props}
        execution={{ ...pending, model: { ...model, loadFailed: true } }}
      />,
    );
    expect(screen.getByTestId("execution-controls")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Follow-up prompt" })).toBe(
      editor,
    );

    view.rerender(<FollowUpPromptBox {...props} execution={pending} />);
    expect(screen.getByTestId("execution-controls")).toBeTruthy();
    expect(
      screen.queryByRole("status", { name: "Loading model controls" }),
    ).toBeNull();
  });

  it("keeps the empty composer one height while stack cards come and go", () => {
    render(
      <FollowUpPromptBox
        {...createFollowUpPromptBoxProps({ kind: "ready" })}
        stack={<div data-testid="measured-stack">Stack</div>}
      />,
    );
    const promptBox = screen.getByTestId("prompt-box");
    const stackElement = screen.getByTestId("measured-stack").parentElement;

    if (!stackElement) throw new Error("Expected measured composer stack");
    const layout = promptBox.getAttribute("style");

    for (const height of [64, 35, 0]) {
      act(() => {
        resizeObserverCallback?.(
          [
            {
              target: stackElement,
              borderBoxSize: [{ blockSize: height }],
              contentRect: { height },
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver,
        );
      });
      expect(screen.getByTestId("prompt-box")).toBe(promptBox);
      expect(promptBox.getAttribute("style")).toBe(layout);
      expect(mocks.captureHeight).not.toHaveBeenCalled();
    }
  });

  it("keeps collapsed and expanded panels inside the editor frame", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    render(
      <Provider>
        <ComposerPanelsProvider>
          <ComposerPanel title="Glance" icon={null}>
            Progress
          </ComposerPanel>
          <FollowUpPromptBox {...props} composerLip={<span>Needs you</span>} />
        </ComposerPanelsProvider>
      </Provider>,
    );
    const editor = screen.getByLabelText("Follow-up prompt");
    const frame = editor.closest("[data-follow-up-composer-anchor]");
    const toggle = screen.getByRole("button", { name: "Glance" });

    const band = screen
      .getByText("Needs you")
      .closest("[data-composer-banner-band-content]");

    expect(frame?.contains(toggle)).toBe(true);
    expect(band?.contains(toggle)).toBe(true);
    fireEvent.click(toggle);
    expect(band?.contains(screen.getByText("Progress"))).toBe(true);
    fireEvent.keyDown(toggle, { key: "Escape" });
    expect(screen.queryByText("Progress")).toBeNull();
    expect(screen.getByLabelText("Follow-up prompt")).toBe(editor);
  });

  it("keeps the Minimalist editor expanded when a suggestion appears and is dismissed", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });

    if (props.composer === null) throw new Error("Missing composer");
    props.composer.message = "";
    const draft = { text: "", mentions: [], attachments: [] };
    const key = "thread:thr_test";

    const publish = (shown: boolean) =>
      act(() =>
        setComposerSuggestion(
          key,
          "predictions",
          shown
            ? { status: "ready", text: "Check the changes", onDismiss: vi.fn() }
            : null,
          "test",
          0,
        ),
      );

    localStorage.setItem("omnyo.interfaceDetail", "minimalist");

    try {
      render(
        <Provider>
          <FollowUpPromptBox
            {...props}
            pluginComposerHost={{
              scope: { kind: "thread", threadId: "thr_test" },
              textEffectKey: key,
              getCurrent: () => draft,
              subscribeDraft: () => () => {},
              setDraft: vi.fn(),
              focus: vi.fn(),
            }}
          />
        </Provider>,
      );
      const prompt = screen.getByTestId("prompt-box");
      expect(prompt.dataset.compact).not.toBe("true");
      publish(true);
      expect(prompt.dataset.compact).not.toBe("true");
      publish(false);
      expect(prompt.dataset.compact).not.toBe("true");
    } finally {
      publish(false);
      localStorage.removeItem("omnyo.interfaceDetail");
    }
  });

  it("returns to the breathing border without a visible status row after recovery", ({
    onTestFinished,
  }) => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");
    onTestFinished(() => localStorage.removeItem("omnyo.interfaceDetail"));

    const props = createFollowUpPromptBoxProps({
      kind: "queue",
      onStop: vi.fn(),
    });

    const working = {
      label: "Running tests",
      detail: "Tests",
      kind: "detail" as const,
      startedAt: Date.now(),
      hostLastSeenAt: Date.now(),
      lastActivityAt: Date.now() - 600000,
    };

    const view = render(
      <FollowUpPromptBox
        {...props}
        working={{ ...working, reconnecting: true }}
      />,
    );

    const editor = screen.getByLabelText("Follow-up prompt");
    const rim = () => view.container.querySelector("[data-composer-working]");
    expect(screen.getByText("Reconnecting…")).toBeTruthy();
    expect(screen.getByText(/Host seen .* · Last activity /)).toBeTruthy();
    expect(screen.queryByText("Running tests")).toBeNull();
    view.rerender(<FollowUpPromptBox {...props} working={working} />);
    expect(screen.queryByText("Reconnecting…")).toBeNull();
    expect(
      screen.getByText("Running tests").classList.contains("sr-only"),
    ).toBe(true);
    expect(screen.queryByText(/Host seen|Last activity/)).toBeNull();
    const border = rim();
    expect(border).toBeTruthy();
    view.rerender(
      <FollowUpPromptBox
        {...props}
        working={{
          ...working,
          kind: "generic",
          label: "Working",
          detail: "Working",
        }}
      />,
    );
    expect(screen.getByText("Working").classList.contains("sr-only")).toBe(
      true,
    );
    expect(rim()).toBe(border);
    view.rerender(<FollowUpPromptBox {...props} />);
    expect(rim()).toBeNull();
    expect(screen.queryByText("Working")).toBeNull();
    expect(screen.queryByText("Running tests")).toBeNull();
    expect(screen.getByLabelText("Follow-up prompt")).toBe(editor);
  });

  it("keeps the expanded Minimalist toolbar and queue in place across focus and blur", async () => {
    const props = createFollowUpPromptBoxProps({
      kind: "queue",
      onStop: vi.fn(),
    });

    if (props.composer === null) throw new Error("Missing composer");
    props.composer.message = "";
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");
    localStorage.setItem(
      "omnyo.interfaceOptions",
      JSON.stringify({ composer: false }),
    );

    try {
      render(
        <Provider>
          <FollowUpPromptBox
            {...props}
            queue={<div>2 queued messages</div>}
            queuedMessageCount={2}
            machineId="other"
            contextWindowUsage={{ ...CONTEXT_WINDOW_USAGE, usedTokens: 7400 }}
          />
        </Provider>,
      );

      const prompt = screen.getByTestId("prompt-box");
      const input = screen.getByRole("textbox", { name: "Follow-up prompt" });

      const machine = screen.getByRole("button", {
        name: "Execution machine: 5080",
      });

      const checkLayout = () => {
        expect(prompt.dataset.compact).not.toBe("true");
        expect(prompt.dataset.placeholder).toBe("Ask for a follow-up");
        expect(screen.getByText("2 queued messages")).toBeTruthy();
        expect(prompt.contains(machine)).toBe(true);
        expect(machine.closest("[data-promptbox-action-row]")).toBeTruthy();
        expect(screen.queryByText("Context window")).toBeNull();
        expect(
          screen.getAllByRole("button", { name: "Permission mode" }),
        ).toHaveLength(1);
      };

      checkLayout();
      act(() => input.focus());
      checkLayout();
      act(() => input.blur());
      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve));
      });
      checkLayout();
      expect(mocks.captureHeight).not.toHaveBeenCalled();
    } finally {
      localStorage.removeItem("omnyo.interfaceOptions");
      localStorage.removeItem("omnyo.interfaceDetail");
    }
  });

  it("respects a hidden context meter until the warning threshold, even on focus", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    localStorage.setItem(
      "omnyo.interfaceOptions",
      JSON.stringify({ contextUsage: false }),
    );

    const box = (usedTokens: number) => (
      <Provider>
        <FollowUpPromptBox
          {...props}
          contextWindowUsage={{ ...CONTEXT_WINDOW_USAGE, usedTokens }}
        />
      </Provider>
    );

    try {
      const view = render(box(7400));
      expect(screen.queryByText("Context window")).toBeNull();
      act(() =>
        screen.getByRole("textbox", { name: "Follow-up prompt" }).focus(),
      );
      expect(screen.queryByText("Context window")).toBeNull();
      view.rerender(box(7500));
      expect(screen.getByText("Context window")).toBeTruthy();
    } finally {
      localStorage.removeItem("omnyo.interfaceOptions");
    }
  });

  it.each([false, true])(
    "keeps context warnings inside the prompt (compact viewport: %s)",
    (compact) => {
      mocks.isCompactViewport = compact;
      const props = createFollowUpPromptBoxProps({ kind: "ready" });

      const box = (percent: number) => (
        <FollowUpPromptBox
          {...props}
          contextWindowUsage={{
            ...CONTEXT_WINDOW_USAGE,
            usedTokens: percent * 100,
          }}
        />
      );

      const view = render(box(74));
      const prompt = screen.getByTestId("prompt-box");

      for (const percent of [74, 75, 95, 10]) {
        view.rerender(box(percent));

        expect(prompt.contains(screen.getByText("Context window"))).toBe(true);
      }
    },
  );

  it("keeps the two-tap archive control above the phone prompt in Minimalist", () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");
    mocks.isCompactViewport = true;

    try {
      render(
        <Provider>
          <FollowUpPromptBox
            {...createFollowUpPromptBoxProps({ kind: "ready" })}
            mobileArchiveAction={<button type="button">Phone archive</button>}
          />
        </Provider>,
      );
      const archive = screen.getByRole("button", { name: "Phone archive" });
      expect(archive.closest("[data-composer-strip-trailing]")).toBeTruthy();
      expect(archive.closest("[data-composer-strip-action-only]")).toBeTruthy();
      expect(archive.closest("[data-promptbox-action-row]")).toBeNull();
    } finally {
      localStorage.removeItem("omnyo.interfaceDetail");
    }
  });

  it("keeps the phone machine inside the prompt even without plugin status", async () => {
    mocks.isCompactViewport = true;
    const props = createFollowUpPromptBoxProps({ kind: "ready" });

    if (props.composer === null) throw new Error("Missing composer");
    props.composer.message = "";
    render(
      <FollowUpPromptBox
        {...props}
        machineId="other"
        suppressPluginComposerCustomizations
      />,
    );

    const machine = screen.getByRole("button", {
      name: "Execution machine: 5080",
    });

    expect(machine.closest("[data-promptbox]")).toBe(
      screen.getByTestId("prompt-box"),
    );
    fireEvent.click(machine);
    expect(await screen.findByText(/Connected · Current machine/)).toBeTruthy();
    expect(screen.getByTestId("prompt-box").dataset.compact).not.toBe("true");
  });

  it("keeps the empty phone editor expanded after an outside click", async () => {
    mocks.isCompactViewport = true;
    const props = createFollowUpPromptBoxProps({ kind: "ready" });

    if (props.composer === null) throw new Error("Missing composer");
    props.composer.message = "";
    render(<FollowUpPromptBox {...props} />);
    const prompt = screen.getByTestId("prompt-box");
    const input = screen.getByRole("textbox", { name: "Follow-up prompt" });

    const checkLayout = () => {
      expect(prompt.dataset.compact).not.toBe("true");
      expect(prompt.dataset.placeholder).toBe("Ask a follow-up");
      expect(prompt.contains(input)).toBe(true);
    };

    checkLayout();
    act(() => input.focus());
    checkLayout();
    fireEvent.pointerDown(document.body);
    act(() => input.blur());
    fireEvent.pointerUp(document.body);
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve));
    });
    checkLayout();
    expect(mocks.captureHeight).not.toHaveBeenCalled();
  });

  it("keeps a phone composer with text at full size", () => {
    mocks.isCompactViewport = true;
    render(
      <FollowUpPromptBox
        {...createFollowUpPromptBoxProps({ kind: "ready" })}
      />,
    );

    expect(screen.getByTestId("prompt-box").dataset.compact).not.toBe("true");
  });

  it("keeps phone status cards and attention visible without a legacy status tray", () => {
    mocks.isCompactViewport = true;

    const { container } = render(
      <FollowUpPromptBox
        {...createFollowUpPromptBoxProps({ kind: "ready" })}
        attention={<div>Needs attention</div>}
        stack={<div data-testid="status-card">Workflow running</div>}
      />,
    );

    expect(container.querySelector("[data-composer-status-tray]")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Show chat status" }),
    ).toBeNull();
    expect(screen.getByText("Needs attention")).toBeTruthy();
    expect(
      screen.getByTestId("status-card").closest("[data-composer-banner-stack]"),
    ).toBeTruthy();
  });

  it("renders queued messages directly in the dock band on phones without a status toggle", () => {
    mocks.isCompactViewport = true;
    const props = createFollowUpPromptBoxProps({ kind: "ready" });

    const { container } = render(
      <FollowUpPromptBox
        {...props}
        queuedMessageCount={2}
        queue={
          <section data-composer-queue-section="" aria-label="Queued messages">
            First queued message
          </section>
        }
      />,
    );

    expect(
      screen.queryByRole("button", { name: /Show chat status/ }),
    ).toBeNull();
    expect(
      container
        .querySelector("[data-composer-banner-band]")
        ?.querySelector("[data-composer-queue-section]")?.textContent,
    ).toContain("First queued message");
  });

  it("keeps the phone companion in upper chrome and routes live detail onto the unified strip", () => {
    mocks.isCompactViewport = true;

    const { container } = render(
      <FollowUpPromptBox
        {...createFollowUpPromptBoxProps({ kind: "ready" })}
        stack={null}
        working={{
          label: "Inspecting",
          detail: "Inspecting files",
          kind: "detail",
          startedAt: null,
        }}
        inlineCompanion={
          <button data-testid="glance-inline-bar">
            Implementing header controls
          </button>
        }
      />,
    );

    const bar = screen.getByTestId("glance-inline-bar");
    expect(bar.closest("[data-composer-status-tray]")).toBeNull();
    expect(bar.closest("[data-composer-upper-chrome-content]")).toBeTruthy();
    expect(
      container.querySelector("[data-composer-strip] [role=status]")
        ?.textContent,
    ).toContain("Inspecting");
    expect(container.querySelector("[data-composer-working]")).toBeTruthy();
  });

  it.each([true, false])(
    "keeps the phone compaction choice in the chat menu without a duplicate notice (compactFirst: %s)",
    async (compactFirst) => {
      mocks.isCompactViewport = true;
      const onCompactFirstChange = vi.fn();
      const props = createFollowUpPromptBoxProps({ kind: "ready" });

      if (props.composer === null) throw new Error("Missing composer");
      props.composer.message = "";
      render(
        <FollowUpPromptBox
          {...props}
          compactBeforeSend={{
            compactFirst,
            tokens: 120_000,
            onCompactFirstChange,
          }}
        />,
      );

      expect(screen.queryByRole("button", { name: /tokens/ })).toBeNull();

      expect(
        screen.queryByRole("region", {
          name: "Compact before sending",
        }),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Prompt actions" }));
      fireEvent.click(
        await screen.findByRole("switch", { name: /Compact before sending/ }),
      );
      expect(onCompactFirstChange).toHaveBeenCalledExactlyOnceWith(
        !compactFirst,
      );
    },
  );

  it("keeps the phone row to writing controls and labels this chat's settings in the + sheet", async () => {
    mocks.isCompactViewport = true;
    const onPermissionChange = vi.fn();
    const onCompactFirstChange = vi.fn();
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    render(
      <FollowUpPromptBox
        {...props}
        machineId="host_test"
        permission={{
          value: "accept-edits",
          options: [
            { value: "accept-edits", label: "Accept Edits" },
            { value: "auto", label: "Approve for me" },
          ],
          onChange: onPermissionChange,
          supported: true,
        }}
        compactBeforeSend={{
          compactFirst: false,
          tokens: 182_000,
          onCompactFirstChange,
        }}
      />,
    );
    const promptBox = screen.getByTestId("prompt-box");

    expect(
      within(promptBox).getByRole("button", { name: /Execution machine/ }),
    ).toBeTruthy();

    for (const name of [
      "Permission mode",
      /chat status/,
      /tokens/,
      "More composer controls",
    ]) {
      expect(within(promptBox).queryByRole("button", { name })).toBeNull();
    }

    fireEvent.click(screen.getByRole("button", { name: "Prompt actions" }));
    fireEvent.click(
      await screen.findByRole("switch", { name: /Compact before sending/ }),
    );
    expect(onCompactFirstChange).toHaveBeenCalledExactlyOnceWith(true);
    fireEvent.click(
      screen.getByRole("menuitemradio", { name: "Approve for me" }),
    );
    expect(onPermissionChange).toHaveBeenCalledExactlyOnceWith("auto");
  });

  it.each([
    { detailsMachine: "host_test", suppressed: false, standalone: false },
    { detailsMachine: "host_test", suppressed: true, standalone: true },
    { detailsMachine: "host_other", suppressed: false, standalone: true },
    { detailsMachine: null, suppressed: false, standalone: true },
  ])(
    "shows a separate execution button only when needed ($detailsMachine, suppressed=$suppressed)",
    ({ detailsMachine, suppressed, standalone }) => {
      render(
        <ComposerThreadDetailsContext.Provider
          value={{
            content: <button type="button">Chat details</button>,
            machineId: detailsMachine,
          }}
        >
          <FollowUpPromptBox
            {...createFollowUpPromptBoxProps({ kind: "ready" })}
            machineId="host_test"
            pluginComposerScope={{ kind: "thread", threadId: "thr_test" }}
            suppressPluginComposerCustomizations={suppressed}
          />
        </ComposerThreadDetailsContext.Provider>,
      );
      expect(
        screen.queryAllByRole("button", {
          name: "Execution machine: Studio Mac",
        }),
      ).toHaveLength(standalone ? 1 : 0);
    },
  );

  it("keeps desktop chat controls in the composer row", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    render(
      <FollowUpPromptBox
        {...props}
        machineId="host_test"
        compactBeforeSend={{
          compactFirst: true,
          tokens: 120_000,
          onCompactFirstChange: vi.fn(),
        }}
      />,
    );
    const promptBox = screen.getByTestId("prompt-box");

    expect(
      within(promptBox).getByRole("button", { name: /Execution machine/ }),
    ).toBeTruthy();
    expect(
      within(promptBox).getByRole("button", {
        name: "Compact 120k tokens before sending",
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("region", { name: "Compact before sending" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Prompt actions" })).toBeNull();
  });

  it("keeps the phone editor expanded when switching chats", () => {
    mocks.isCompactViewport = true;
    const props = createFollowUpPromptBoxProps({ kind: "ready" });

    if (props.composer === null) throw new Error("Missing composer");
    props.composer.message = "";

    const { rerender } = render(
      <FollowUpPromptBox {...props} collapseResetKey="thr_a" />,
    );

    act(() => {
      screen.getByRole("textbox", { name: "Follow-up prompt" }).focus();
    });
    expect(screen.getByTestId("prompt-box").dataset.compact).not.toBe("true");
    rerender(<FollowUpPromptBox {...props} collapseResetKey="thr_b" />);
    expect(screen.getByTestId("prompt-box").dataset.compact).not.toBe("true");
    rerender(<FollowUpPromptBox {...props} collapseResetKey="thr_a" />);
    expect(screen.getByTestId("prompt-box").dataset.compact).not.toBe("true");
  });

  it("does not capture a height when focus keeps a drafted phone composer open", () => {
    mocks.isCompactViewport = true;
    render(
      <FollowUpPromptBox
        {...createFollowUpPromptBoxProps({ kind: "ready" })}
      />,
    );

    act(() => {
      screen.getByRole("textbox", { name: "Follow-up prompt" }).focus();
    });
    expect(mocks.captureHeight).not.toHaveBeenCalled();
  });

  it("shows status cards in place on wide screens", () => {
    render(
      <FollowUpPromptBox
        {...createFollowUpPromptBoxProps({ kind: "ready" })}
        attention={<div>Needs attention</div>}
        stack={<div data-testid="status-card">Workflow running</div>}
      />,
    );

    expect(
      screen.getByTestId("status-card").closest("[data-composer-status-tray]"),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Show chat status" }),
    ).toBeNull();
  });

  it("renders plugin banners above native stack content", () => {
    setPluginSlotRegistrations(
      "ordered-banner",
      makePluginRegistrationSet({
        composerCustomizations: [
          {
            id: "ordered",
            banners: [
              {
                id: "header",
                component: () => <div data-testid="plugin-header">Header</div>,
              },
            ],
          },
        ],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );
    const draft = { text: "Follow up", mentions: [], attachments: [] };
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    render(
      <FollowUpPromptBox
        {...props}
        stack={<div data-testid="queued-messages">Queued messages</div>}
        pluginComposerHost={{
          scope: { kind: "thread", threadId: "thr_test" },
          textEffectKey: "thread:thr_test",
          getCurrent: () => draft,
          subscribeDraft: () => () => {},
          setDraft: vi.fn(),
          focus: vi.fn(),
        }}
        pluginComposerScope={{ kind: "thread", threadId: "thr_test" }}
      />,
    );

    const pluginHeaderRoot = screen
      .getByTestId("plugin-header")
      .closest("[data-omnyo-plugin-root]");

    const queuedMessages = screen.getByTestId("queued-messages");
    expect(queuedMessages.previousElementSibling).toBe(pluginHeaderRoot);
  });

  it("lays the banner stack on an explicit single-column track", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    render(
      <FollowUpPromptBox
        {...props}
        stack={<div data-testid="queued-messages">Queued messages</div>}
      />,
    );

    const stack = screen.getByTestId("queued-messages").parentElement;
    expect(stack?.className).toContain("grid-cols-[minmax(0,1fr)]");
  });

  it("does not mount plugin banners for a retained inactive composer without a real scope", () => {
    setPluginSlotRegistrations(
      "inactive-banner",
      makePluginRegistrationSet({
        composerCustomizations: [
          {
            id: "inactive",
            banners: [
              {
                id: "banner",
                component: () => (
                  <div data-testid="inactive-plugin-banner">Plugin banner</div>
                ),
              },
            ],
          },
        ],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    render(
      <FollowUpPromptBox
        {...createFollowUpPromptBoxProps({ kind: "ready" })}
        stack={<div data-testid="retained-native-stack">Queued messages</div>}
        pluginComposerHost={null}
        pluginComposerScope={null}
        suppressPluginComposerCustomizations
      />,
    );

    expect(screen.getByTestId("retained-native-stack")).toBeTruthy();
    expect(screen.queryByTestId("inactive-plugin-banner")).toBeNull();
  });

  it("keeps the bottom composer mounted when its stack changes", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });

    const { container, rerender } = render(<FollowUpPromptBox {...props} />);
    const promptBox = screen.getByTestId("prompt-box");
    const input = screen.getByLabelText<HTMLInputElement>("Follow-up prompt");
    input.value = "Uncommitted editor state";
    input.focus();
    input.setSelectionRange(0, 0);

    expect(
      container
        .querySelector("[data-follow-up-composer-anchor]")
        ?.querySelector('[data-testid="prompt-box"]'),
    ).toBe(promptBox);

    rerender(
      <FollowUpPromptBox
        {...props}
        stack={<div data-testid="new-stack-item">Queue</div>}
      />,
    );

    expect(screen.getByTestId("new-stack-item")).toBeTruthy();
    expect(screen.getAllByTestId("prompt-box")).toHaveLength(1);
    expect(screen.getByLabelText("Follow-up prompt")).toBe(input);
    expect(input.value).toBe("Uncommitted editor state");
    fireEvent.click(screen.getByText("Submit"));
    expect(props.composer?.onSubmit).toHaveBeenCalledOnce();
  });

  it("keeps the editor mounted and hidden while a pending interaction takes its place", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    const { container, rerender } = render(<FollowUpPromptBox {...props} />);
    const promptBox = screen.getByTestId("prompt-box");
    const input = screen.getByLabelText<HTMLInputElement>("Follow-up prompt");
    input.value = "Draft typed before the approval";

    const composerShell = container.querySelector<HTMLElement>(
      "[data-follow-up-composer]",
    );

    expect(composerShell?.hidden).toBe(false);

    rerender(
      <FollowUpPromptBox
        {...props}
        composer={{
          ...props.composer!,
          submitMode: { kind: "blocked", reason: "pending-interaction" },
        }}
        machineId="other"
        stack={<div data-testid="pending-stack">Plan mode</div>}
        pendingInteraction={
          <div data-testid="pending-interaction">Allow file write?</div>
        }
      />,
    );

    expect(screen.getByTestId("prompt-box")).toBe(promptBox);
    expect(screen.getByLabelText("Follow-up prompt")).toBe(input);
    expect(input.value).toBe("Draft typed before the approval");
    expect(composerShell?.hidden).toBe(true);
    expect(
      screen.getByRole("button", { name: "Execution machine: 5080" }),
    ).toBeTruthy();
    expect(screen.getAllByLabelText("Execution machine: 5080")).toHaveLength(1);
    const interaction = screen.getByTestId("pending-interaction");
    const stackItem = screen.getByTestId("pending-stack");
    expect(
      stackItem.compareDocumentPosition(interaction) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      interaction.compareDocumentPosition(promptBox) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    rerender(<FollowUpPromptBox {...props} />);

    expect(screen.getByTestId("prompt-box")).toBe(promptBox);
    expect(screen.getByLabelText("Follow-up prompt")).toBe(input);
    expect(composerShell?.hidden).toBe(false);
    expect(screen.queryByTestId("pending-interaction")).toBeNull();
  });

  it("replaces the compact composer with the action row while preserving its draft", () => {
    mocks.isCompactViewport = true;
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    const { container, rerender } = render(<FollowUpPromptBox {...props} />);
    const input = screen.getByLabelText<HTMLInputElement>("Follow-up prompt");
    input.value = "Keep this draft";
    rerender(
      <FollowUpPromptBox
        {...props}
        mobileActionRow={<button>Needs you</button>}
        composerLip={<div>Suggested reply</div>}
        working={{
          label: "Working",
          detail: "Checking source",
          kind: "detail",
          startedAt: null,
        }}
      />,
    );
    expect(screen.getByRole("button", { name: "Needs you" })).toBeTruthy();
    expect(
      container.querySelector<HTMLElement>("[data-follow-up-composer]")?.hidden,
    ).toBe(true);
    expect(screen.queryByText("Suggested reply")).toBeNull();
    expect(container.querySelector("[data-composer-working]")).toBeNull();
    expect(container.querySelector("[data-composer-strip]")).toBeNull();
    expect(screen.getByLabelText("Follow-up prompt")).toBe(input);
    rerender(<FollowUpPromptBox {...props} />);
    expect(input.value).toBe("Keep this draft");
    expect(
      container.querySelector<HTMLElement>("[data-follow-up-composer]")?.hidden,
    ).toBe(false);
  });

  it.each(["recording", "transcribing"])(
    "keeps the composer available during %s",
    (state) => {
      mocks.isCompactViewport = true;
      mocks.voiceState = state;

      const { container } = render(
        <FollowUpPromptBox
          {...createFollowUpPromptBoxProps({ kind: "ready" })}
          mobileActionRow={<button>Needs you</button>}
        />,
      );

      expect(screen.queryByRole("button", { name: "Needs you" })).toBeNull();
      expect(
        container.querySelector<HTMLElement>("[data-follow-up-composer]")
          ?.hidden,
      ).toBe(false);
    },
  );

  it("retains queue access beside a compact action row and keeps required sends blocked", () => {
    mocks.isCompactViewport = true;

    const props = createFollowUpPromptBoxProps({
      kind: "blocked",
      reason: "pending-interaction",
    });

    const { container } = render(
      <FollowUpPromptBox
        {...props}
        mobileActionRow={<button>Needs you</button>}
        queuedMessageCount={2}
        queue={<button data-testid="queued-action">Edit queued message</button>}
        pendingInteraction={<div>Original question</div>}
      />,
    );

    expect(screen.queryByText("Original question")).toBeNull();
    const queuedAction = screen.getByTestId("queued-action");
    expect(queuedAction.closest("[data-composer-banner-stack]")).toBeTruthy();
    expect(
      container.querySelector<HTMLElement>("[data-follow-up-composer]")?.hidden,
    ).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Submit", hidden: true })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("ignores the mobile action row on desktop", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });

    const { container } = render(
      <FollowUpPromptBox
        {...props}
        mobileActionRow={<button>Needs you</button>}
      />,
    );

    expect(screen.queryByRole("button", { name: "Needs you" })).toBeNull();
    expect(
      container.querySelector<HTMLElement>("[data-follow-up-composer]")?.hidden,
    ).toBe(false);
  });

  it("hides the floating machine icon and inline companion tray content during a mobile action row", () => {
    mocks.isCompactViewport = true;
    const props = createFollowUpPromptBoxProps({ kind: "ready" });

    const { container, rerender } = render(
      <FollowUpPromptBox
        {...props}
        machineId="host_test"
        mobileActionRow={<button>Ready to archive</button>}
        inlineCompanion={<button data-testid="glance-inline-bar">Done</button>}
      />,
    );

    expect(
      container
        .querySelector("[data-promptbox-shell]")
        ?.getAttribute("data-has-dock-surface"),
    ).toBe("true");
    expect(
      container
        .querySelector("[data-promptbox-shell]")
        ?.getAttribute("data-has-prompt"),
    ).toBe("false");
    expect(
      container
        .querySelector("[data-follow-up-composer-anchor]")
        ?.hasAttribute("data-composer-mobile-action"),
    ).toBe(true);
    expect(
      screen.queryByRole("button", { name: /Execution machine/ }),
    ).toBeNull();
    expect(screen.queryByTestId("glance-inline-bar")).toBeNull();
    expect(
      container.querySelector("[data-composer-status-tray-toggle]"),
    ).toBeNull();

    rerender(
      <FollowUpPromptBox
        {...props}
        machineId="host_test"
        inlineCompanion={<button data-testid="glance-inline-bar">Done</button>}
      />,
    );

    const bar = screen.getByTestId("glance-inline-bar");
    expect(bar.closest("[data-composer-upper-chrome-content]")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Execution machine/ }),
    ).toBeTruthy();
  });

  it.each([false, true])(
    "shows generic work only on the border and keeps the editor mounted (compact %s)",
    (compact) => {
      mocks.isCompactViewport = compact;

      const props = createFollowUpPromptBoxProps({
        kind: "queue",
        onStop: vi.fn(),
      });

      const { container, rerender } = render(<FollowUpPromptBox {...props} />);
      const editor = screen.getByLabelText("Follow-up prompt");
      const frame = editor.closest("[data-follow-up-composer-anchor]");

      const sweep = () =>
        frame?.querySelector(":scope > [data-composer-working]");

      expect(sweep()).toBeNull();

      rerender(
        <FollowUpPromptBox
          {...props}
          working={{
            kind: "generic",
            label: "Working",
            detail: "Working",
            startedAt: 1000,
          }}
        />,
      );
      expect(sweep()?.getAttribute("aria-hidden")).toBe("true");
      expect(sweep()?.classList.contains("animate-in")).toBe(false);
      expect(screen.getByText("Working").className).toContain("sr-only");
      expect(
        container.querySelector("[data-composer-strip] [role=status]"),
      ).toBeNull();

      const border = sweep();
      rerender(
        <FollowUpPromptBox
          {...props}
          working="timeline"
          queue={<div data-testid="queued" />}
          queuedMessageCount={1}
        />,
      );
      expect(sweep()).toBe(border);
      expect(
        screen.getByTestId("queued").closest("[data-composer-queue]")
          ?.className,
      ).toBe("contents");
      expect(screen.queryByText("Working")).toBeNull();

      rerender(<FollowUpPromptBox {...props} />);
      expect(sweep()).toBeNull();
      expect(screen.getByLabelText("Follow-up prompt")).toBe(editor);
    },
  );

  it.each([false, true])(
    "places child activity inside the editor frame only once (compact %s)",
    (compact) => {
      mocks.isCompactViewport = compact;
      const props = createFollowUpPromptBoxProps({ kind: "ready" });

      const { rerender } = render(
        <FollowUpPromptBox
          {...props}
          backgroundActivity={<button>Running 1 child thread</button>}
        />,
      );

      const editor = screen.getByLabelText("Follow-up prompt");

      const toggle = screen.getByRole("button", {
        name: "Running 1 child thread",
      });

      expect(
        editor.closest("[data-follow-up-composer-anchor]")?.contains(toggle),
      ).toBe(true);
      expect(
        toggle.closest(
          "[data-composer-banner-stack], [data-composer-status-tray]",
        ),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Stop run" })).toBeNull();
      rerender(<FollowUpPromptBox {...props} />);
      expect(screen.queryByText("Running 1 child thread")).toBeNull();
      expect(screen.getByLabelText("Follow-up prompt")).toBe(editor);
    },
  );

  it("leaves a parent command in the combined activity row without a second compact summary", () => {
    mocks.isCompactViewport = true;

    const { container } = render(
      <FollowUpPromptBox
        {...createFollowUpPromptBoxProps({ kind: "queue", onStop: vi.fn() })}
        backgroundActivity={<button>Running tests · 1 child thread</button>}
        working={{
          kind: "detail",
          label: "Running tests",
          detail: "Running tests for the app",
          startedAt: null,
        }}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Running tests · 1 child thread" }),
    ).toBeTruthy();
    expect(
      container.querySelector("[data-composer-strip] [role=status]"),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Stop run" }).textContent,
    ).toContain("Running tests for the app");
  });

  it("shows detail work on the unified strip and keeps the full command on Stop", () => {
    const props = createFollowUpPromptBoxProps({
      kind: "queue",
      onStop: vi.fn(),
    });

    const detail = "Running pnpm exec turbo run typecheck --filter=@omnyo/app";

    const { container } = render(
      <FollowUpPromptBox
        {...props}
        working={{
          kind: "detail",
          label: "Running pnpm exec",
          detail,
          startedAt: null,
        }}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Stop run" }).textContent,
    ).toContain(detail);
    expect(
      container.querySelector("[data-composer-strip] [role=status]")
        ?.textContent,
    ).toContain("Running pnpm exec");
  });

  it("keeps the compact composer sweep without repeating timeline activity", () => {
    mocks.isCompactViewport = true;

    const { container } = render(
      <FollowUpPromptBox
        {...createFollowUpPromptBoxProps({ kind: "ready" })}
        working="timeline"
      />,
    );

    expect(
      container.querySelector(
        "[data-composer-prompt-visible] > [data-composer-working]",
      ),
    ).toBeTruthy();
    expect(
      container.querySelector('[data-composer-strip] [role="status"]'),
    ).toBeNull();
  });

  it("shows live work on the unified strip and expands its detail in the upward drawer", () => {
    mocks.isCompactViewport = true;

    const { container } = render(
      <FollowUpPromptBox
        {...createFollowUpPromptBoxProps({ kind: "ready" })}
        stack={<div data-testid="status-card">Plugin action</div>}
        working={{
          label: "Inspecting source",
          detail: "Inspecting source and preserving the draft",
          kind: "detail",
          startedAt: null,
        }}
      />,
    );

    const status = container.querySelector<HTMLButtonElement>(
      '[data-composer-strip] [role="status"]',
    );

    expect(status?.textContent).toContain("Inspecting source");
    expect(container.querySelector("[data-composer-working]")).toBeTruthy();
    expect(screen.getByText("Plugin action")).toBeTruthy();
    fireEvent.click(status!);
    expect(
      container.querySelector('[data-composer-strip-drawer="live"]')
        ?.textContent,
    ).toContain("Inspecting source and preserving the draft");
    fireEvent.click(status!);
    expect(
      container.querySelector('[data-composer-strip-drawer="live"]'),
    ).toBeNull();
  });

  it("keeps Stop wired in submitMode when blocked by an active pending interaction", () => {
    const onStop = vi.fn();

    const props = createFollowUpPromptBoxProps({
      kind: "blocked",
      reason: "pending-interaction",
      onStop,
    });

    render(
      <FollowUpPromptBox
        {...props}
        pendingInteraction={
          <div data-testid="pending-interaction">Allow auth?</div>
        }
      />,
    );

    const stopButton = screen.getByRole("button", {
      name: "Stop run",
      hidden: true,
    });

    fireEvent.click(stopButton);
    expect(onStop).toHaveBeenCalledOnce();
  });

  function registerGitBanners() {
    setPluginSlotRegistrations(
      "git",
      makePluginRegistrationSet({
        composerCustomizations: [
          {
            id: "changes",
            scopes: ["thread"],
            banners: [
              {
                id: "tray",
                chrome: "bare",
                experimental_placement: "adjacent-to-composer",
                component: () => (
                  <div data-testid="changes-tray">View changes</div>
                ),
              },
              {
                id: "notice",
                component: () => (
                  <div data-testid="stack-banner">Branch is behind</div>
                ),
              },
            ],
          },
        ],
      }),
    );
  }

  it("keeps plugin banners away while a blocking ask holds the composer", () => {
    registerGitBanners();

    const props = createFollowUpPromptBoxProps({ kind: "ready" });

    render(
      <FollowUpPromptBox
        {...props}
        pluginComposerScope={{ kind: "thread", threadId: "thr_test" }}
        queue={<div data-testid="queue">Message queued</div>}
        pendingInteraction={
          <div data-testid="pending-ask">Which files should I keep?</div>
        }
      />,
    );

    expect(screen.getByTestId("queue")).toBeTruthy();
    expect(screen.getByTestId("pending-ask")).toBeTruthy();
    expect(screen.queryByTestId("changes-tray")).toBeNull();
    expect(screen.queryByTestId("stack-banner")).toBeNull();
  });

  it("keeps both plugin placements clear of a compact blocking action", () => {
    mocks.isCompactViewport = true;
    registerGitBanners();
    render(
      <FollowUpPromptBox
        {...createFollowUpPromptBoxProps({
          kind: "blocked",
          reason: "pending-interaction",
        })}
        pluginComposerScope={{ kind: "thread", threadId: "thr_test" }}
        mobileActionRow={<button>Needs you</button>}
      />,
    );

    expect(screen.getByRole("button", { name: "Needs you" })).toBeTruthy();
    expect(screen.queryByTestId("changes-tray")).toBeNull();
    expect(screen.queryByTestId("stack-banner")).toBeNull();
  });

  it("joins the Needs You and plugin banners to the same persistent editor frame", () => {
    registerGitBanners();

    const props = {
      ...createFollowUpPromptBoxProps({ kind: "ready" }),
      pluginComposerScope: { kind: "thread", threadId: "thr_test" } as const,
      queue: <div data-testid="queue">Message queued</div>,
    };

    const { container, rerender } = render(
      <FollowUpPromptBox
        {...props}
        composerLip={<div data-testid="needs-you">Suggested reply</div>}
      />,
    );

    const order = [
      ...container.querySelectorAll(
        '[data-testid="queue"], [data-testid="needs-you"], [data-testid="changes-tray"], [data-testid="prompt-box"]',
      ),
    ].map((row) => row.getAttribute("data-testid"));

    const promptBox = screen.getByTestId("prompt-box");
    const frame = promptBox.closest("[data-follow-up-composer-anchor]");

    const band = screen
      .getByTestId("needs-you")
      .closest("[data-composer-banner-band]");

    const upperChrome = container.querySelector("[data-composer-upper-chrome]");

    expect(order).toEqual(["needs-you", "changes-tray", "queue", "prompt-box"]);
    expect(promptBox.getAttribute("data-surface")).toBe("flat");
    expect(frame?.hasAttribute("data-composer-prompt-visible")).toBe(true);
    expect(upperChrome?.nextElementSibling).toBe(frame);
    expect(band?.parentElement).toBe(frame);
    expect(band?.contains(screen.getByTestId("changes-tray"))).toBe(true);
    expect(band?.contains(screen.getByTestId("queue"))).toBe(true);

    const input = screen.getByLabelText<HTMLInputElement>("Follow-up prompt");
    input.value = "Keep typing";
    input.focus();
    rerender(<FollowUpPromptBox {...props} />);

    expect(screen.queryByTestId("needs-you")).toBeNull();
    expect(band?.contains(screen.getByTestId("changes-tray"))).toBe(true);
    expect(screen.getByTestId("prompt-box")).toBe(promptBox);
    expect(input.value).toBe("Keep typing");
    expect(document.activeElement).toBe(input);
  });

  it.each([
    ["main-thread", true],
    ["side-chat", false],
  ] as const)(
    "renders queued-message banners before the %s inline composer",
    (_kind, isPrimaryComposer) => {
      setPluginSlotRegistrations(
        "queued-tools",
        makePluginRegistrationSet({
          composerCustomizations: [
            {
              id: "queued-banner",
              scopes: ["queued-message"],
              banners: [
                {
                  id: "status",
                  chrome: "bare",
                  component: () => (
                    <div data-testid="queued-plugin-banner">Queued status</div>
                  ),
                },
              ],
            },
          ],
          pendingInteractions: [],
          sidebarFooterActions: [],
          fileOpeners: [],
        }),
      );
      const draft = { text: "Queued draft", mentions: [], attachments: [] };

      const scope = {
        kind: "queued-message" as const,
        threadId: "thr_test",
        queuedMessageId: "queued_1",
      };

      const props = createFollowUpPromptBoxProps({ kind: "ready" });
      render(
        <FollowUpPromptBox
          {...props}
          isPrimaryComposer={isPrimaryComposer}
          pluginComposerHost={{
            scope,
            textEffectKey: "queued:queued_1",
            getCurrent: () => draft,
            subscribeDraft: () => () => {},
            setDraft: vi.fn(),
            focus: vi.fn(),
          }}
          pluginComposerScope={scope}
        />,
      );

      const banner = screen.getByTestId("queued-plugin-banner");
      const promptBox = screen.getByTestId("prompt-box");
      expect(
        banner.compareDocumentPosition(promptBox) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
      expect(screen.getAllByTestId("queued-plugin-banner")).toHaveLength(1);
    },
  );

  it("forwards customization suppression changes without remounting the composer", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });

    const { rerender } = render(
      <FollowUpPromptBox {...props} suppressPluginComposerCustomizations />,
    );

    const promptBox = screen.getByTestId("prompt-box");
    const input = screen.getByLabelText("Follow-up prompt");

    expect(promptBox.dataset.pluginCustomizationsSuppressed).toBe("true");

    rerender(
      <FollowUpPromptBox
        {...props}
        suppressPluginComposerCustomizations={false}
      />,
    );

    expect(screen.getByTestId("prompt-box")).toBe(promptBox);
    expect(screen.getByLabelText("Follow-up prompt")).toBe(input);
    expect(promptBox.dataset.pluginCustomizationsSuppressed).toBe("false");
  });

  it("scrolls to the bottom on the next frame after submitting a ready follow-up", () => {
    const frames: FrameRequestCallback[] = [];

    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        frames.push(callback);

        return frames.length;
      });

    try {
      const props = createFollowUpPromptBoxProps({ kind: "ready" });
      render(<FollowUpPromptBox {...props} />);

      fireEvent.click(screen.getByText("Submit"));

      expect(props.composer?.onSubmit).toHaveBeenCalledOnce();
      expect(mocks.scrollToBottom).not.toHaveBeenCalled();

      act(() => {
        for (const frame of frames.splice(0)) frame(0);
      });

      expect(mocks.scrollToBottom).toHaveBeenCalledOnce();
    } finally {
      rafSpy.mockRestore();
    }
  });

  it.each([false, true])(
    "keeps exit handoff available without replacing the editor (compact viewport: %s)",
    (isCompactViewport) => {
      mocks.isCompactViewport = isCompactViewport;
      const props = createFollowUpPromptBoxProps({ kind: "ready" });

      const handoff = {
        sourceProviderId: "codex",
        active: false,
        onStart: vi.fn(),
        onExit: vi.fn(),
        onSelect: vi.fn(),
      };

      props.execution.handoff = handoff;
      const { rerender } = render(<FollowUpPromptBox {...props} />);
      const editor = screen.getByLabelText("Follow-up prompt");
      expect(screen.queryByRole("button", { name: "Exit handoff" })).toBeNull();

      rerender(
        <FollowUpPromptBox
          {...props}
          execution={{
            ...props.execution,
            handoff: { ...handoff, active: true },
          }}
        />,
      );
      expect(screen.getByLabelText("Follow-up prompt")).toBe(editor);
      expect(screen.getByText("Handoff to new chat")).not.toBeNull();
      const exit = screen.getByRole("button", { name: "Exit handoff" });
      expect(exit.textContent).toBe("");
      fireEvent.click(exit);
      expect(handoff.onExit).toHaveBeenCalledOnce();

      rerender(<FollowUpPromptBox {...props} />);
      expect(screen.queryByRole("button", { name: "Exit handoff" })).toBeNull();
      expect(screen.getByLabelText("Follow-up prompt")).toBe(editor);
    },
  );

  it("forwards the composer's host Escape action", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    const onEscape = vi.fn();

    if (!props.composer) throw new Error("Expected follow-up composer props");
    props.composer.onEscape = onEscape;

    render(<FollowUpPromptBox {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Escape" }));

    expect(onEscape).toHaveBeenCalledOnce();
  });

  it.each([
    {
      setting: false,
      primaryAction: "queue",
      modifierAction: "steer",
    },
    {
      setting: true,
      primaryAction: "steer",
      modifierAction: "queue",
    },
  ] as const)(
    "routes Enter/click to $primaryAction and Command+Enter to $modifierAction when steer-on-Enter is $setting",
    async ({ setting, primaryAction, modifierAction }) => {
      const props = createFollowUpPromptBoxProps({
        kind: "queue",
        onStop: vi.fn(),
      });

      if (!props.composer) {
        throw new Error("Expected follow-up composer props");
      }

      props.composer.steerActiveThreadOnEnter = setting;
      render(<FollowUpPromptBox {...props} />);

      fireEvent.click(screen.getByText("Submit"));

      const expectedPrimary =
        primaryAction === "queue"
          ? props.composer.onSubmit
          : props.composer.onModifierSubmit;

      const expectedModifier =
        modifierAction === "queue"
          ? props.composer.onSubmit
          : props.composer.onModifierSubmit;

      expect(expectedPrimary).toHaveBeenCalledOnce();
      expect(expectedModifier).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(mocks.scrollToBottom).toHaveBeenCalledTimes(
          primaryAction === "steer" ? 1 : 0,
        );
      });

      fireEvent.click(screen.getByText("Modifier submit"));
      expect(expectedModifier).toHaveBeenCalledOnce();
      await waitFor(() => {
        expect(mocks.scrollToBottom).toHaveBeenCalledOnce();
      });
      expect(
        screen
          .getByText("Modifier submit")
          .getAttribute("data-show-modifier-action"),
      ).toBe("true");
    },
  );

  it.each([
    { setting: false, icon: "ListEnd" },
    { setting: true, icon: undefined },
  ])(
    "shows the queue icon only when Enter queues (steer-on-Enter $setting)",
    ({ setting, icon }) => {
      const props = createFollowUpPromptBoxProps({
        kind: "queue",
        onStop: vi.fn(),
      });

      if (!props.composer) {
        throw new Error("Expected follow-up composer props");
      }

      props.composer.steerActiveThreadOnEnter = setting;
      props.composer.sendWouldQueue = true;
      render(<FollowUpPromptBox {...props} />);

      expect(screen.queryByRole("status", { name: /Mac Pro/ })).toBeNull();
      expect(screen.getByTestId("prompt-box").dataset.submitIcon).toBe(icon);
      expect(
        screen.getByText("Modifier submit").getAttribute("title"),
      ).not.toBe("Queue message (Enter)");
    },
  );

  it("labels the ready send button when this message would queue", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });

    if (!props.composer) throw new Error("Missing composer");
    props.composer.sendWouldQueue = true;
    render(<FollowUpPromptBox {...props} />);
    expect(screen.getByTestId("prompt-box").dataset.submitIcon).toBe("ListEnd");
    expect(screen.getByText("Modifier submit").getAttribute("title")).toBe(
      "Queue message (Enter)",
    );
  });

  it("keeps save shortcuts without offering an alternate send action in a ready editor", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    render(<FollowUpPromptBox {...props} />);
    const modifier = screen.getByText("Modifier submit");
    expect(modifier.getAttribute("data-show-modifier-action")).toBe("false");
    fireEvent.click(modifier);
    expect(props.composer?.onModifierSubmit).toHaveBeenCalledOnce();
  });

  it.each([
    { setting: false, title: "Queue follow-up (Enter), Ctrl + Enter to steer" },
    {
      setting: true,
      title: "Steer current run (Enter), Ctrl + Enter to queue",
    },
  ])(
    "shows the platform modifier shortcut in the submit title when steer-on-Enter is $setting",
    ({ setting, title }) => {
      const platformMock = vi
        .spyOn(navigator, "platform", "get")
        .mockReturnValue("Win32");

      try {
        const props = createFollowUpPromptBoxProps({
          kind: "queue",
          onStop: vi.fn(),
        });

        if (!props.composer) {
          throw new Error("Expected follow-up composer props");
        }

        props.composer.steerActiveThreadOnEnter = setting;
        render(<FollowUpPromptBox {...props} />);

        expect(screen.getByText("Modifier submit").getAttribute("title")).toBe(
          title,
        );
      } finally {
        platformMock.mockRestore();
      }
    },
  );

  it("disables the permission picker while plan mode is active", () => {
    const props = createFollowUpPromptBoxProps({
      kind: "queue",
      onStop: vi.fn(),
    });

    render(
      <FollowUpPromptBox
        {...props}
        activePromptMode={{
          mode: "plan",
          providerId: "codex",
          prompt: "inspect the failing test",
        }}
      />,
    );

    expect(mocks.permissionModePicker).toHaveBeenCalledWith(
      expect.objectContaining({
        disabled: true,
        presentation: "icon",
      }),
    );
  });

  it("shows desktop context usage alongside compaction and approvals", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    render(
      <FollowUpPromptBox
        {...props}
        contextWindowUsage={CONTEXT_WINDOW_USAGE}
        compactBeforeSend={{
          compactFirst: true,
          tokens: 120_000,
          onCompactFirstChange: vi.fn(),
        }}
      />,
    );

    const accessoryOrder = screen
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent)
      .filter(
        (label) =>
          label?.startsWith("Compact ") ||
          label === "Context window" ||
          label === "Permission mode",
      );

    expect(accessoryOrder).toEqual([
      expect.stringMatching(/^Compact .+ tokens before sending$/),
      "Permission mode",
      "Context window",
    ]);

    expect(screen.getByRole("button", { name: "Context window" })).toBeTruthy();
    expect(screen.queryByText("Compact 120k")).toBeNull();

    for (const name of ["Permission mode"]) {
      expect(
        screen
          .getByRole("button", { name })
          .closest("[data-promptbox-expanded-only]"),
      ).not.toBeNull();
    }
  });

  it("puts the session mode control right after the model picker", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    render(
      <FollowUpPromptBox
        {...props}
        sessionOptionsControl={<button type="button">Session options</button>}
      />,
    );

    expect(screen.getByTestId("execution-controls").nextElementSibling).toBe(
      screen.getByRole("button", { name: "Session options" }),
    );
  });

  it("locks execution and permissions without hiding the draft during a hosted decision", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    const { rerender } = render(<FollowUpPromptBox {...props} />);
    const input = screen.getByLabelText<HTMLInputElement>("Follow-up prompt");
    input.value = "Keep this draft";
    rerender(
      <FollowUpPromptBox
        {...props}
        pendingInteraction={null}
        composer={{
          ...props.composer!,
          submitMode: { kind: "blocked", reason: "pending-interaction" },
        }}
      />,
    );

    expect(screen.getByRole("textbox", { name: "Follow-up prompt" })).toBe(
      input,
    );
    expect(input.value).toBe("Keep this draft");
    expect(mocks.executionControls).toHaveBeenLastCalledWith(
      expect.objectContaining({ disabled: true }),
    );
    expect(mocks.permissionModePicker).toHaveBeenLastCalledWith(
      expect.objectContaining({ disabled: true }),
    );
    rerender(<FollowUpPromptBox {...props} />);
    expect(mocks.executionControls).toHaveBeenLastCalledWith(
      expect.objectContaining({ disabled: false }),
    );
    expect(mocks.permissionModePicker).toHaveBeenLastCalledWith(
      expect.objectContaining({ disabled: false }),
    );
  });

  it("can lock permission without disabling execution controls", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });

    render(<FollowUpPromptBox {...props} permissionReadOnly />);

    expect(mocks.executionControls).toHaveBeenCalledWith(
      expect.objectContaining({
        disabled: false,
      }),
    );
    expect(mocks.permissionModePicker).toHaveBeenCalledWith(
      expect.objectContaining({
        disabled: true,
      }),
    );
  });

  it.each([false, true])(
    "keeps controls steady before focus and through blur and submit (compact viewport: %s)",
    (isCompactViewport) => {
      mocks.isCompactViewport = isCompactViewport;
      mocks.isPointerCoarse = isCompactViewport;
      const props = createFollowUpPromptBoxProps({ kind: "ready" });

      if (props.composer === null) throw new Error("composer required");
      props.composer = { ...props.composer, message: "" };
      props.contextWindowUsage = CONTEXT_WINDOW_USAGE;
      render(<FollowUpPromptBox {...props} />);
      const input = screen.getByRole("textbox", { name: "Follow-up prompt" });

      const controls = () => {
        expect(
          screen.queryByRole("button", { name: "Permission mode" }) !== null,
        ).toBe(!isCompactViewport);
        expect(screen.getAllByTestId("execution-controls")).toHaveLength(1);
        expect(screen.getByTestId("prompt-box").dataset.compact).not.toBe(
          "true",
        );
      };

      controls();
      act(() => input.focus());
      controls();
      act(() => input.blur());
      controls();
      fireEvent.click(screen.getByRole("button", { name: "Submit" }));
      controls();
    },
  );

  it("keeps the desktop composer available without a collapse control", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    render(<FollowUpPromptBox {...props} />);
    expect(
      screen.queryByRole("button", { name: "Collapse prompt box" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Permission mode" }),
    ).toBeTruthy();
    expect(screen.getByTestId("prompt-box").getAttribute("data-compact")).toBe(
      null,
    );
  });

  describe("arriving from a starting chat", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    function renderArrival(arrivalHeight: number | null) {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
        height: 149,
      } as DOMRect);
      const styleChanges = new MutationObserver(() => {});
      styleChanges.observe(document.body, {
        subtree: true,
        attributeFilter: ["style"],
        attributeOldValue: true,
      });
      const props = createFollowUpPromptBoxProps({ kind: "ready" });
      render(<FollowUpPromptBox {...props} arrivalHeight={arrivalHeight} />);
      const promptBox = screen.getByTestId("prompt-box");

      const heights = styleChanges
        .takeRecords()
        .filter((record) => record.target === promptBox)
        .map((record) => record.oldValue ?? "");

      styleChanges.disconnect();

      return { heights: [...heights, promptBox.style.cssText], promptBox };
    }

    function endHeightTransition(element: HTMLElement) {
      const event = new Event("transitionend");
      Object.defineProperty(event, "propertyName", { value: "height" });
      element.dispatchEvent(event);
    }

    it("glides from the starting chat's composer height to its own, then lets go", () => {
      const { heights, promptBox } = renderArrival(126);

      expect(heights.some((style) => style.includes("height: 126px"))).toBe(
        true,
      );
      expect(promptBox.style.height).toBe("149px");
      expect(promptBox.style.transition).toContain(
        `height ${MOTION_DURATION_MS.base}ms ${MOTION_EASE.smooth}`,
      );

      endHeightTransition(promptBox);

      expect(promptBox.style.height).toBe("");
      expect(promptBox.style.transition).toBe("");
      expect(promptBox.style.overflow).toBe("");
    });

    it("stays still under reduced motion", () => {
      vi.stubGlobal(
        "matchMedia",
        vi.fn((query: string) => ({
          matches: query === "(prefers-reduced-motion: reduce)",
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        })),
      );

      expect(renderArrival(126).heights.join("")).not.toContain("height");
    });

    it("stays still for an ordinary open", () => {
      expect(renderArrival(null).heights.join("")).not.toContain("height");
    });
  });

  it("toggles composer focus without collapsing the desktop layout", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    render(
      <AppCommandProvider>
        <FollowUpPromptBox {...props} />
      </AppCommandProvider>,
    );
    const input = screen.getByRole("textbox", { name: "Follow-up prompt" });

    act(() => input.focus());
    fireEvent.keyDown(input, { key: "c", metaKey: true, shiftKey: true });

    expect(document.activeElement).not.toBe(input);
    expect(screen.getByTestId("prompt-box").getAttribute("data-compact")).toBe(
      null,
    );
    expect(
      screen.getByRole("button", { name: "Permission mode" }),
    ).toBeTruthy();

    fireEvent.keyDown(window, { key: "c", metaKey: true, shiftKey: true });

    expect(document.activeElement).toBe(input);
    expect(screen.getByTestId("prompt-box").getAttribute("data-compact")).toBe(
      null,
    );
    expect(
      screen.getByRole("button", { name: "Permission mode" }),
    ).toBeTruthy();
  });

  it("keeps the composer mounted across compact breakpoint changes", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    const { rerender } = render(<FollowUpPromptBox {...props} />);
    const initialPromptBox = screen.getByTestId("prompt-box");

    mocks.isCompactViewport = true;
    rerender(<FollowUpPromptBox {...props} focusEndKey="mobile" />);

    expect(screen.getByTestId("prompt-box")).toBe(initialPromptBox);
  });

  it("keeps the original draft mounted and Stop accessible during a queue edit", () => {
    const onStop = vi.fn();
    const props = createFollowUpPromptBoxProps({ kind: "queue", onStop });
    const { rerender } = render(<FollowUpPromptBox {...props} />);
    const draft = screen.getByTestId("prompt-box");
    rerender(<FollowUpPromptBox {...props} editingQueue />);
    expect(draft.closest("[hidden]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
    expect(onStop).toHaveBeenCalledOnce();
    rerender(<FollowUpPromptBox {...props} />);
    expect(screen.getByTestId("prompt-box")).toBe(draft);
    expect(draft.closest("[hidden]")).toBeNull();
  });

  it("uses the caller-specific compact placeholder", () => {
    const props = createFollowUpPromptBoxProps({
      kind: "queue-while-stopping",
    });

    if (props.composer === null) throw new Error("Missing composer");
    props.composer.message = "";
    props.composer.compactPromptPlaceholder = "Stopping side chat...";
    props.composer.promptPlaceholder = "Stopping side chat on desktop...";
    mocks.isCompactViewport = true;
    render(<FollowUpPromptBox {...props} />);

    expect(screen.getByTestId("prompt-box").dataset.placeholder).toBe(
      "Stopping side chat...",
    );
    expect(screen.getByText("Stopping…")).toBeTruthy();
  });
  describe("shell commands", () => {
    const session = {
      id: "term_composer",
      threadId: "thr_test",
      environmentId: null,
      hostId: "host_test",
      title: "Chat terminal",
      initialCwd: "/work",
      cols: 100,
      rows: 30,
      status: "running" as const,
      exitCode: null,
      closeReason: null,
      createdAt: 1,
      updatedAt: 1,
      lastUserInputAt: null,
    };

    const promptOutput = {
      chunks: [{ seq: 0, dataBase64: btoa("% ") }],
      nextSeq: 1,
      truncated: false,
      status: "running" as const,
      exitCode: null,
      closeReason: null,
    };

    function renderShellComposer(message: string) {
      const props = createFollowUpPromptBoxProps({ kind: "ready" });

      if (props.composer === null) throw new Error("Missing composer");
      props.composer.message = message;
      props.composer.promptPlaceholder = "Ask for follow-up changes";
      props.typeahead.command.triggers = ["/"];

      props.composer.sendWouldQueue = true;

      const create = vi
        .spyOn(sdk.terminals, "create")
        .mockResolvedValue(session);

      const output = vi
        .spyOn(sdk.terminals, "output")
        .mockResolvedValue(promptOutput);

      const input = vi.spyOn(sdk.terminals, "input").mockResolvedValue(session);
      vi.spyOn(sdk.terminals, "list").mockResolvedValue({
        sessions: [session],
      });
      render(
        <AppCommandProvider>
          <FollowUpPromptBox
            {...props}
            pluginComposerScope={{ kind: "thread", threadId: "thr_test" }}
          />
        </AppCommandProvider>,
      );

      return { composer: props.composer, create, input, output };
    }

    function enterTerminalMode() {
      fireEvent.click(
        screen.getByRole("button", { name: "Type ! in empty prompt" }),
      );
    }

    afterEach(() => {
      localStorage.clear();
      vi.restoreAllMocks();
    });

    it("runs the prompt in the chat terminal after ! switches modes", async () => {
      const { composer, create, input } = renderShellComposer(
        "python3 fix.py ~/a.ts",
      );

      expect(screen.queryByText("Runs in terminal")).toBeNull();
      enterTerminalMode();

      expect(screen.getByText("Runs in terminal")).toBeTruthy();
      expect(screen.queryByRole("status", { name: /Mac Pro/ })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Submit" }));

      expect(await screen.findByTestId("composer-terminal-view")).toBeTruthy();
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: { kind: "thread", threadId: "thr_test" },
          start: { mode: "shell" },
        }),
      );
      expect(input).toHaveBeenCalledWith({
        terminalId: "term_composer",
        dataBase64: btoa("python3 fix.py ~/a.ts\r"),
      });
      expect(composer.onSubmit).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(composer.onChangeMessage).toHaveBeenCalledWith("", []),
      );
      expect(screen.getByTestId("prompt-box").parentElement?.className).toBe(
        "hidden",
      );
      expect(screen.queryByText("Runs in terminal")).toBeNull();
    });

    it("sends a command without polling remote scrollback", async () => {
      const { input, output } = renderShellComposer("ls");
      enterTerminalMode();
      fireEvent.click(screen.getByRole("button", { name: "Submit" }));
      await waitFor(() =>
        expect(input).toHaveBeenCalledWith({
          terminalId: "term_composer",
          dataBase64: btoa("ls\r"),
        }),
      );
      expect(output).not.toHaveBeenCalled();
    });

    it("hides immediately, resumes the same shell and lets the user recall first-use tips", async () => {
      const { create } = renderShellComposer("");

      const close = vi
        .spyOn(sdk.terminals, "close")
        .mockResolvedValue({ ...session, status: "exited" });

      const foreground = vi
        .spyOn(sdk.terminals, "foreground")
        .mockResolvedValue({ state: "idle" });

      fireEvent.keyDown(window, { key: "j", metaKey: true });
      const view = await screen.findByTestId("composer-terminal-view");
      expect(
        screen
          .getByRole("group", { name: "Terminal tips" })
          .querySelectorAll("kbd"),
      ).toHaveLength(3);
      fireEvent.keyDown(view, { key: "c", ctrlKey: true });
      fireEvent.keyDown(view, { key: "c", ctrlKey: true });
      fireEvent.click(screen.getByRole("button", { name: "Hide terminal" }));
      expect(screen.queryByTestId("composer-terminal-view")).toBeNull();
      expect(foreground).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      fireEvent.keyDown(window, { key: "j", metaKey: true });
      const resumed = await screen.findByTestId("composer-terminal-view");
      expect(create).toHaveBeenCalledOnce();
      expect(screen.queryByRole("group", { name: "Terminal tips" })).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Terminal shortcuts" }),
      );
      expect(screen.getByText("Hide and resume")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Got it" }));
      fireEvent.keyDown(resumed, {
        key: "Backspace",
        ctrlKey: true,
        shiftKey: true,
      });
      await waitFor(() =>
        expect(close).toHaveBeenCalledExactlyOnceWith({
          mode: "force",
          terminalId: session.id,
        }),
      );
      expect(foreground).toHaveBeenCalledOnce();
    });

    it("shows a command prompt without chat commands in terminal mode", () => {
      renderShellComposer("");

      const promptBox = screen.getByTestId("prompt-box");
      expect(promptBox.dataset.placeholder).toBe("Ask for follow-up changes");
      expect(promptBox.dataset.commandTriggers).toBe("/");

      enterTerminalMode();
      expect(promptBox.dataset.placeholder).toBe("Type a command");
      expect(promptBox.dataset.commandTriggers).toBe("");

      fireEvent.click(
        screen.getByRole("button", { name: "Backspace in empty prompt" }),
      );
      expect(screen.queryByText("Runs in terminal")).toBeNull();
      expect(promptBox.dataset.placeholder).toBe("Ask for follow-up changes");
      expect(promptBox.dataset.commandTriggers).toBe("/");
    });

    it("sends the command text to the chat with the modifier action", () => {
      const { composer, create } = renderShellComposer("not a command");

      enterTerminalMode();
      fireEvent.click(screen.getByRole("button", { name: "Modifier submit" }));

      expect(composer.onSubmit).toHaveBeenCalledOnce();
      expect(create).not.toHaveBeenCalled();
      expect(screen.queryByText("Runs in terminal")).toBeNull();
    });

    it("keeps a message that starts with ! as chat text", () => {
      const { composer, create } = renderShellComposer("! not a command");

      expect(screen.queryByText("Runs in terminal")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Submit" }));

      expect(composer.onSubmit).toHaveBeenCalledOnce();
      expect(create).not.toHaveBeenCalled();
    });

    it("switches between chat and terminal with the toggle shortcut", async () => {
      renderShellComposer("");

      fireEvent.keyDown(window, { key: "j", metaKey: true });
      expect(await screen.findByTestId("composer-terminal-view")).toBeTruthy();

      fireEvent.keyDown(window, { key: "j", metaKey: true });
      expect(screen.queryByTestId("composer-terminal-view")).toBeNull();
      expect(screen.getByTestId("prompt-box").parentElement?.className).toBe(
        "contents *:animate-in *:fade-in-0",
      );

      fireEvent.keyDown(window, { key: "j", metaKey: true });
      expect(await screen.findByTestId("composer-terminal-view")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
      expect(screen.queryByTestId("composer-terminal-view")).toBeNull();
    });
  });

  it("does not subscribe FollowUpPromptBoxStackOnly to host draft changes", () => {
    const props = createFollowUpPromptBoxProps({ kind: "ready" });
    const listeners = new Set<() => void>();

    const subscribeDraft = vi.fn((listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    });

    const getCurrent = vi.fn(() => ({
      text: "initial",
      mentions: [],
      attachments: [],
    }));

    const pluginComposerHost = {
      scope: { kind: "thread" as const, threadId: "thr_stack" },
      textEffectKey: "thr_stack",
      getCurrent,
      subscribeDraft,
      setDraft: vi.fn(),
      focus: vi.fn(),
    };

    render(
      <FollowUpPromptBox
        {...props}
        composer={null}
        stack={<div>Banner content</div>}
        pluginComposerHost={pluginComposerHost}
      />,
    );

    expect(screen.getByText("Banner content")).toBeTruthy();
    expect(subscribeDraft).not.toHaveBeenCalled();
  });
});
