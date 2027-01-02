// @vitest-environment jsdom

import { ActionHistoryProvider } from "@/components/layout/ActionHistoryProvider";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useLayoutEffect, type ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { LazyFollowUpPromptBox } from "@/components/promptbox/LazyFollowUpPromptBox";
import { LazyQueuedMessagesList } from "@/components/promptbox/banner/LazyQueuedMessagesList";
import type {
  FollowUpComposerProps,
  FollowUpPromptBoxProps,
} from "@/components/promptbox/FollowUpPromptBox";
import type { ThreadTimelineSurfaceProps } from "@/components/thread/timeline";
import type { PluginComposerHost } from "@/components/plugin/plugin-composer-host";
import {
  getPromptDraftAccessor,
  usePromptDraftSnapshot,
} from "@/hooks/usePromptDraftStorage";
import { makeProviderInfo } from "@omnyo/test-helpers/domain-fixtures";
import {
  pendingInteraction,
  commandApprovalInteraction,
} from "@/test/fixtures/pending-interactions";
import { EmbeddedThreadChat } from "./EmbeddedThreadChat";

const mocks = vi.hoisted(() => ({
  createQueuedMessageMutateAsync: vi.fn(),
  composerMutationPending: false,
  executionDefaultsLoading: false,
  onOpenLink: vi.fn(),
  onOpenLocalFileLink: vi.fn(),
  pendingInteractions: [] as
    | Array<{
        id: string;
        createdAt: number;
        payload: { kind: string };
      }>
    | undefined,
  pendingInteractionsIsError: false,
  pendingInteractionsIsFetching: false,
  pendingInteractionsIsLoading: false,
  queuedMessages: [] as Array<{ id: string }>,
  sendQueuedMessageMutateAsync: vi.fn(),
  sendThreadMessageMutateAsync: vi.fn(),
  threadRuntimeDisplayStatus: "idle" as string,
  timelineRows: [] as Array<{ text: string }>,
  timelineWorkingVisible: false,
  injectedTimelineProps: [] as Array<unknown>,
  timelinePanelProps: [] as Array<Record<string, unknown>>,
  timelineProjectIds: [] as Array<string | undefined>,
  resolveMentionLink: vi.fn(),
}));

const hostDraftMocks = vi.hoisted(() => ({
  latestHost: null as PluginComposerHost | null,
  textAtNotify: [] as string[],
  subscribed: false,
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({ localHostId: "local" }),
}));

vi.mock("@/hooks/queries/host-queries", () => ({
  useHosts: () => ({ data: [] }),
}));

vi.mock("@/components/machines/MachineAccessRequestCard", () => ({
  ThreadMachineAccess: ({ threadId }: { threadId: string }) => (
    <div data-testid="machine-review">{threadId}</div>
  ),
}));

vi.mock("@/components/promptbox/FollowUpPromptBox", async () => {
  const { usePluginComposerHostDraft } =
    await import("@/components/plugin/plugin-composer-host");

  function BottomHostDraftProbe({ host }: { host: PluginComposerHost | null }) {
    useLayoutEffect(() => {
      hostDraftMocks.latestHost = host;
    }, [host]);
    useEffect(() => {
      if (hostDraftMocks.subscribed || !host) return;
      hostDraftMocks.subscribed = true;
      host.subscribeDraft(() => {
        hostDraftMocks.textAtNotify.push(
          hostDraftMocks.latestHost?.getCurrent().text ?? "",
        );
      });
    }, [host]);
    const draft = usePluginComposerHostDraft(host);

    return <div data-testid="embedded-host-draft">{draft?.text ?? ""}</div>;
  }

  function MockLiveComposerInput({
    controller,
    composer,
    pendingInteraction,
    working,
  }: {
    controller: NonNullable<FollowUpComposerProps["draftController"]>;
    composer: Pick<FollowUpComposerProps, "onChangeMessage" | "submitMode">;
    pendingInteraction?: ReactNode;
    working?: FollowUpPromptBoxProps["working"];
  }) {
    const value = usePromptDraftSnapshot(controller).text;

    return (
      <input
        data-testid="embedded-chat-composer"
        data-timeline-working={working === "timeline" ? "" : undefined}
        data-submit-mode={composer.submitMode.kind}
        data-submit-reason={
          composer.submitMode.kind === "blocked"
            ? composer.submitMode.reason
            : undefined
        }
        hidden={pendingInteraction !== undefined && pendingInteraction !== null}
        value={value}
        onChange={(event) => composer.onChangeMessage(event.target.value, [])}
      />
    );
  }

  function MockComposerInput({
    composer,
    pendingInteraction,
    working,
  }: {
    composer: Pick<
      FollowUpComposerProps,
      "draftController" | "message" | "onChangeMessage" | "submitMode"
    >;
    pendingInteraction?: ReactNode;
    working?: FollowUpPromptBoxProps["working"];
  }) {
    if (composer.draftController) {
      return (
        <MockLiveComposerInput
          controller={composer.draftController}
          composer={composer}
          pendingInteraction={pendingInteraction}
          working={working}
        />
      );
    }

    return (
      <input
        data-testid="embedded-chat-composer"
        data-timeline-working={working === "timeline" ? "" : undefined}
        data-submit-mode={composer.submitMode.kind}
        data-submit-reason={
          composer.submitMode.kind === "blocked"
            ? composer.submitMode.reason
            : undefined
        }
        hidden={pendingInteraction !== undefined && pendingInteraction !== null}
        value={composer.message}
        onChange={(event) => composer.onChangeMessage(event.target.value, [])}
      />
    );
  }

  return {
    FollowUpPromptBox: ({
      composer,
      pendingInteraction,
      stack,
      queue = null,
      pluginComposerHost,
      working,
    }: {
      composer: Pick<
        FollowUpComposerProps,
        | "draftController"
        | "message"
        | "onChangeMessage"
        | "onSubmit"
        | "onModifierSubmit"
        | "submitMode"
      >;
      pendingInteraction?: ReactNode;
      stack: ReactNode;
      queue?: ReactNode;
      pluginComposerHost?: PluginComposerHost | null;
      working?: FollowUpPromptBoxProps["working"];
    }) => (
      <div>
        {stack}
        {queue}
        {pendingInteraction}
        <MockComposerInput
          composer={composer}
          pendingInteraction={pendingInteraction}
          working={working}
        />
        <button type="button" onClick={() => composer.onSubmit()}>
          Send
        </button>
        <button
          type="button"
          onClick={() => composer.onSubmit({ sendNow: true })}
        >
          Force primary
        </button>
        <button
          type="button"
          onClick={() => composer.onModifierSubmit({ sendNow: true })}
        >
          Force modifier
        </button>
        <BottomHostDraftProbe host={pluginComposerHost ?? null} />
      </div>
    ),
  };
});

vi.mock("@/components/promptbox/banner/QueuedMessagesList", () => ({
  QueuedMessagesList: ({
    attachedToComposer,
    onSend,
    queuedMessages,
    sendAction,
    sendDisabled,
  }: {
    attachedToComposer: boolean;
    onSend: (queuedMessageId: string) => void;
    queuedMessages: readonly unknown[];
    sendAction: "send-now" | "steer-when-ready";
    sendDisabled: boolean;
  }) => (
    <div
      data-testid="embedded-chat-queued-messages"
      data-attached-to-composer={String(attachedToComposer)}
      data-send-action={sendAction}
      data-send-disabled={sendDisabled ? "" : undefined}
    >
      <span data-testid="queued-count">{queuedMessages.length}</span>
      <button type="button" onClick={() => onSend("q1")}>
        Send queued message
      </button>
    </div>
  ),
}));

vi.mock("@/components/ui/bottom-anchored-scroll-body", () => ({
  BottomAnchoredScrollBody: ({
    children,
    footer,
    scrollAreaClassName,
  }: {
    children: ReactNode;
    footer: ReactNode;
    scrollAreaClassName: string;
  }) => (
    <div
      data-testid="embedded-chat-scroll-area"
      className={scrollAreaClassName}
    >
      {children}
      {footer}
    </div>
  ),
}));

vi.mock("@/components/ui/overflow-fade", () => ({
  OverflowFade: ({ tone }: { tone: string }) => (
    <div data-testid="embedded-chat-overflow-fade" data-tone={tone} />
  ),
}));

vi.mock("@/components/thread/timeline", () => ({
  isRunningThreadRuntimeDisplayStatus: (status: string) => status === "active",
  ThreadTimelinePanelContent: (
    props: Record<string, unknown> &
      Pick<ThreadTimelineSurfaceProps, "onWorkingVisibilityChange">,
  ) => {
    mocks.timelinePanelProps.push(props);
    mocks.injectedTimelineProps.push(props.timeline);
    mocks.timelineProjectIds.push(props.projectId as string | undefined);

    useLayoutEffect(() => {
      props.onWorkingVisibilityChange?.(mocks.timelineWorkingVisible);
    });

    return (
      <div>
        {mocks.timelineRows.map((row, index) => (
          <div key={index} data-testid="embedded-chat-timeline-row">
            {row.text}
          </div>
        ))}
      </div>
    );
  },
  ThreadTimelineSurface: () => <div data-testid="draft-mode-surface" />,
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { error: vi.fn() },
}));

vi.mock("@/hooks/useThreadCreationOptions", () => ({
  useThreadCreationOptions: () => ({
    executionInputSources: {},
    executionOptionsRouting: undefined,
    selectedProviderId: "provider-1",
    providerOptions: [],
    hasMultipleProviders: false,
    selectedProviderDisplayName: "Provider",
    selectedProviderComposerActions: [],
    selectedModel: "gpt-5",
    setSelectedModel: vi.fn(),
    serviceTier: undefined,
    setServiceTier: vi.fn(),
    reasoningLevel: "medium",
    setReasoningLevel: vi.fn(),
    permissionMode: "auto",
    setPermissionMode: vi.fn(),
    activeModel: { model: "gpt-5" },
    providers: [
      makeProviderInfo({ id: "provider-1", displayName: "Example Provider" }),
    ],
    modelOptions: [],
    moreModelOptions: [],
    modelLoadFailed: false,
    modelLoadError: null,
    reasoningOptions: [],
    permissionModeOptions: [],
    supportsPermissionModeSelection: true,
    supportsServiceTier: false,
    serviceTierSupportByProvider: {},
    isLoadingModels: false,
  }),
}));

vi.mock("@/hooks/usePromptMentions", () => ({
  usePromptMentions: () => ({
    triggers: [],
    results: { groups: [], suggestions: [] },
    isLoading: false,
    isError: false,
    setQuery: vi.fn(),
  }),
}));

vi.mock("@/hooks/useCommandSuggestions", () => ({
  useCommandSuggestions: () => ({
    triggers: [],
    suggestions: [],
    isLoading: false,
    isError: false,
    hasMore: false,
    isLoadingMore: false,
    loadMore: vi.fn(),
  }),
}));

vi.mock("@/hooks/queries/thread-queries", () => ({
  useThread: (threadId: string) => ({
    data:
      threadId.length > 0
        ? {
            id: threadId,
            status: "active",
            runtime: { displayStatus: mocks.threadRuntimeDisplayStatus },
            environmentId: null,
            latestAttentionAt: 1,
          }
        : undefined,
  }),
  useThreadQueuedMessages: () => ({ data: mocks.queuedMessages }),
  useThreadPendingInteractions: () => ({
    data: mocks.pendingInteractions,
    isError: mocks.pendingInteractionsIsError,
    isFetching: mocks.pendingInteractionsIsFetching,
    isLoading: mocks.pendingInteractionsIsLoading,
  }),
  orderPendingInteractions: (
    interactions: readonly { createdAt: number }[] | undefined,
  ) => interactions ?? [],
}));

vi.mock(
  "@/components/thread/pending-interactions/ThreadPendingInteractionBanner",
  () => ({
    ThreadPendingInteractionBanners: ({
      threadId,
      providerName,
    }: {
      threadId: string;
      providerName?: string;
    }) => (
      <div
        data-testid="pending-interaction-banner"
        data-provider-name={providerName}
      >
        {threadId}
      </div>
    ),
  }),
);

vi.mock("@/hooks/queries/thread-default-execution-options-query", () => ({
  useThreadDefaultExecutionOptions: () => ({
    data: mocks.executionDefaultsLoading
      ? undefined
      : {
          model: "gpt-5",
          permissionMode: "auto",
          reasoningLevel: "medium",
          serviceTier: undefined,
        },
    isLoading: mocks.executionDefaultsLoading,
  }),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      generalSettings: {
        steerActiveThreadOnEnter: false,
      },
    },
  }),
}));

vi.mock("@/hooks/mutations/thread-runtime-mutations", () => ({
  useCreateThreadQueuedMessage: () => ({
    mutateAsync: mocks.createQueuedMessageMutateAsync,
    mutate: vi.fn(),
    isPending: mocks.composerMutationPending,
  }),
  useSendThreadMessage: () => ({
    reserve: () => ({
      run: (send: () => Promise<unknown>) => send(),
      cancel: () => {},
    }),
    mutateAsync: mocks.sendThreadMessageMutateAsync,
    isPending: mocks.composerMutationPending,
  }),
  useStopThread: () => ({
    mutate: vi.fn(),
    isPending: false,
    variables: undefined,
  }),
  useDeleteThreadQueuedMessage: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useRestoreThreadQueuedMessage: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useReorderThreadQueuedMessage: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useSendThreadQueuedMessage: () => ({
    mutateAsync: mocks.sendQueuedMessageMutateAsync,
    isPending: false,
  }),
  useSetThreadQueuedMessageGroupBoundary: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useUpdateThreadQueuedMessage: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("@/hooks/mutations/thread-state-mutations", () => {
  const mutate = vi.fn();

  const mutateAsync = vi.fn();

  return {
    useMarkThreadRead: () => ({ mutate }),
    useUpdateThread: () => ({ mutateAsync }),
  };
});

vi.mock("@/hooks/useThreadReadTracking", () => ({
  useThreadReadTracking: () => {},
}));

vi.mock("@/hooks/mutations/project-mutations", () => ({
  useUploadPromptAttachment: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

function buildEmbeddedChat({
  threadId = "thr_child",
  surfaceTone = "background",
  pluginComposerBottomScope,
}: {
  threadId?: string;
  surfaceTone?: "background" | "sidebar";
  pluginComposerBottomScope?: PluginComposerHost["scope"];
} = {}) {
  return (
    <ActionHistoryProvider>
      <EmbeddedThreadChat
        variant="compact"
        surfaceTone={surfaceTone}
        threadId={threadId}
        projectId="proj-1"
        providerId="provider-1"
        promptContextEnvironmentId={null}
        onOpenLink={mocks.onOpenLink}
        onOpenLocalFileLink={mocks.onOpenLocalFileLink}
        resolveMentionLink={mocks.resolveMentionLink}
        workspaceRootPath="/workspace"
        composer={{
          draftScope: {
            kind: "thread",
            projectId: "proj-1",
            threadId,
          },
          executionDefaultsThreadId: threadId,
          executionResetKey: "thr_parent",
          permissionPolicy: "snapshot",
          ...(pluginComposerBottomScope ? { pluginComposerBottomScope } : {}),
        }}
      />
    </ActionHistoryProvider>
  );
}

function renderEmbeddedChat(
  options: Parameters<typeof buildEmbeddedChat>[0] = {},
) {
  return render(buildEmbeddedChat(options));
}

describe("EmbeddedThreadChat", () => {
  beforeAll(async () => {
    await Promise.all([
      LazyQueuedMessagesList.preload(),
      LazyFollowUpPromptBox.preload(),
    ]);
  });

  beforeEach(() => {
    window.localStorage.clear();
    mocks.createQueuedMessageMutateAsync.mockReset().mockResolvedValue({});
    mocks.executionDefaultsLoading = false;
    mocks.sendThreadMessageMutateAsync.mockReset().mockResolvedValue({});
    mocks.onOpenLink.mockReset();
    mocks.onOpenLocalFileLink.mockReset();
    mocks.pendingInteractions = [];
    mocks.pendingInteractionsIsError = false;
    mocks.pendingInteractionsIsFetching = false;
    mocks.pendingInteractionsIsLoading = false;
    mocks.queuedMessages = [];
    mocks.sendQueuedMessageMutateAsync.mockReset().mockResolvedValue({});
    mocks.threadRuntimeDisplayStatus = "idle";
    mocks.timelineRows = [];
    mocks.timelineWorkingVisible = false;
    mocks.injectedTimelineProps = [];
    mocks.timelinePanelProps = [];
    mocks.timelineProjectIds = [];
    mocks.resolveMentionLink.mockReset();
    hostDraftMocks.latestHost = null;
    hostDraftMocks.textAtNotify = [];
    hostDraftMocks.subscribed = false;
  });

  it("keeps the machine review above the embedded composer when its banners collapse", () => {
    renderEmbeddedChat({ threadId: "thr_child" });
    const review = screen.getByTestId("machine-review");
    expect(review.textContent).toBe("thr_child");
    expect(
      review.compareDocumentPosition(
        screen.getByTestId("embedded-chat-composer"),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("applies the requested surface tone to the timeline and footer", () => {
    renderEmbeddedChat({ surfaceTone: "sidebar" });

    expect(
      document.querySelector(
        '[data-thread-window][data-surface-tone="sidebar"]',
      ),
    ).not.toBeNull();
    expect(screen.getByTestId("embedded-chat-overflow-fade").dataset.tone).toBe(
      "sidebar",
    );
    expect(
      screen.getByTestId("embedded-chat-composer").closest(".bg-sidebar"),
    ).not.toBeNull();
  });
  afterEach(() => {
    cleanup();
  });

  it("pulses the existing composer only while the timeline indicator is visible", () => {
    const { rerender } = renderEmbeddedChat();
    const composer = screen.getByTestId("embedded-chat-composer");
    expect(composer.hasAttribute("data-timeline-working")).toBe(false);

    mocks.timelineWorkingVisible = true;
    rerender(buildEmbeddedChat());
    expect(screen.getByTestId("embedded-chat-composer")).toBe(composer);
    expect(composer.hasAttribute("data-timeline-working")).toBe(true);

    mocks.timelineWorkingVisible = false;
    rerender(buildEmbeddedChat());
    expect(screen.getByTestId("embedded-chat-composer")).toBe(composer);
    expect(composer.hasAttribute("data-timeline-working")).toBe(false);
  });

  it("forwards the project to the timeline so attachment images resolve to API URLs", () => {
    renderEmbeddedChat();
    expect(mocks.timelineProjectIds.at(-1)).toBe("proj-1");
  });

  it("forwards host navigation to the embedded timeline", () => {
    renderEmbeddedChat();

    expect(mocks.timelinePanelProps.at(-1)).toEqual(
      expect.objectContaining({
        onOpenLink: mocks.onOpenLink,
        onOpenLocalFileLink: mocks.onOpenLocalFileLink,
        resolveMentionLink: mocks.resolveMentionLink,
        workspaceRootPath: "/workspace",
      }),
    );
  });

  it("keeps add-to-chat callbacks stable while the composer draft changes", () => {
    renderEmbeddedChat();
    const initialTimelineProps = mocks.timelinePanelProps.at(-1);

    fireEvent.change(screen.getByTestId("embedded-chat-composer"), {
      target: { value: "Typing must not invalidate timeline rows" },
    });

    expect(mocks.timelinePanelProps.at(-1)).toEqual(
      expect.objectContaining({
        onMessageAddToChat: initialTimelineProps?.onMessageAddToChat,
        onSelectionAddToChat: initialTimelineProps?.onSelectionAddToChat,
      }),
    );
  });

  it("restores the draft and a stream that advanced while unmounted on remount", () => {
    mocks.threadRuntimeDisplayStatus = "active";
    mocks.timelineRows = [{ text: "First reply" }];
    const first = renderEmbeddedChat();
    fireEvent.change(screen.getByTestId("embedded-chat-composer"), {
      target: { value: "A reply in progress" },
    });
    expect(screen.getAllByTestId("embedded-chat-timeline-row")).toHaveLength(1);
    first.unmount();

    mocks.timelineRows = [{ text: "First reply" }, { text: "Streamed later" }];
    renderEmbeddedChat();
    expect(
      screen.getByTestId<HTMLInputElement>("embedded-chat-composer").value,
    ).toBe("A reply in progress");
    const rows = screen.getAllByTestId("embedded-chat-timeline-row");
    expect(rows).toHaveLength(2);
    expect(rows[1]?.textContent).toBe("Streamed later");
    expect(mocks.injectedTimelineProps.at(-1)).toBeUndefined();
  });

  it.each(["idle", "active"])(
    "accepts a second %s draft before the first request settles",
    async (status) => {
      mocks.threadRuntimeDisplayStatus = status;
      mocks.composerMutationPending = true;

      let finish: (value: { delivery: "queued" }) => void = () => {};

      const pending = new Promise<{ delivery: "queued" }>((resolve) => {
        finish = resolve;
      });

      const mutation =
        status === "active"
          ? mocks.createQueuedMessageMutateAsync
          : mocks.sendThreadMessageMutateAsync;

      mutation.mockReturnValue(pending);

      try {
        renderEmbeddedChat();

        for (const text of ["First draft", "Second draft"]) {
          fireEvent.change(screen.getByTestId("embedded-chat-composer"), {
            target: { value: text },
          });
          fireEvent.click(screen.getByText("Send"));
        }

        await vi.waitFor(() => expect(mutation).toHaveBeenCalledTimes(2));
        expect(
          mutation.mock.calls.map(([request]) => request.input[0].text),
        ).toEqual(["First draft", "Second draft"]);
      } finally {
        mocks.composerMutationPending = false;
        finish({ delivery: "queued" });
      }
    },
  );

  it("queues the submitted draft itself while the thread runtime is active", async () => {
    mocks.threadRuntimeDisplayStatus = "active";
    renderEmbeddedChat();
    fireEvent.change(screen.getByTestId("embedded-chat-composer"), {
      target: { value: "Queue me" },
    });
    fireEvent.click(screen.getByText("Send"));
    await vi.waitFor(() => {
      expect(mocks.createQueuedMessageMutateAsync).toHaveBeenCalledTimes(1);
    });
    expect(mocks.createQueuedMessageMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "thr_child",
        input: [{ type: "text", text: "Queue me", mentions: [] }],
        model: "gpt-5",
        permissionMode: "auto",
      }),
    );
    expect(mocks.sendThreadMessageMutateAsync).not.toHaveBeenCalled();
    expect(
      screen.getByTestId<HTMLInputElement>("embedded-chat-composer").value,
    ).toBe("");
  });

  it("sends immediately with inherited defaults while thread options are loading", async () => {
    mocks.executionDefaultsLoading = true;
    mocks.threadRuntimeDisplayStatus = "idle";
    renderEmbeddedChat();
    fireEvent.change(screen.getByTestId("embedded-chat-composer"), {
      target: { value: "Send me" },
    });
    fireEvent.click(screen.getByText("Send"));
    await vi.waitFor(() => {
      expect(mocks.sendThreadMessageMutateAsync).toHaveBeenCalledTimes(1);
    });
    expect(mocks.sendThreadMessageMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "thr_child",
        mode: "queue-if-active",
        executionInputSources: {},
        input: [{ type: "text", text: "Send me", mentions: [] }],
      }),
    );
    expect(
      mocks.sendThreadMessageMutateAsync.mock.calls[0]?.[0],
    ).not.toHaveProperty("sendNow");
  });

  it.each(["Force primary", "Force modifier"])(
    "forwards explicit immediate-send intent from %s for an idle draft",
    async (action) => {
      mocks.threadRuntimeDisplayStatus = "idle";
      renderEmbeddedChat();
      fireEvent.change(screen.getByTestId("embedded-chat-composer"), {
        target: { value: "Run now" },
      });
      fireEvent.click(screen.getByText(action));
      await vi.waitFor(() => {
        expect(mocks.sendThreadMessageMutateAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            id: "thr_child",
            sendNow: true,
            input: [{ type: "text", text: "Run now", mentions: [] }],
          }),
        );
      });
      expect(mocks.createQueuedMessageMutateAsync).not.toHaveBeenCalled();
    },
  );

  it("accepts another draft before the previous send finishes and recovers a failure after leaving", async () => {
    let rejectFirst: (error: Error) => void = () => {};

    mocks.sendThreadMessageMutateAsync.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );
    const view = renderEmbeddedChat();
    fireEvent.change(screen.getByTestId("embedded-chat-composer"), {
      target: { value: "First message" },
    });
    fireEvent.click(screen.getByText("Send"));
    fireEvent.change(screen.getByTestId("embedded-chat-composer"), {
      target: { value: "Second message" },
    });
    fireEvent.click(screen.getByText("Send"));

    expect(mocks.sendThreadMessageMutateAsync).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByTestId("embedded-chat-composer"), {
      target: { value: "Newer draft" },
    });
    view.unmount();
    rejectFirst(new Error("offline"));

    await vi.waitFor(() =>
      expect(
        getPromptDraftAccessor({
          kind: "thread",
          projectId: "proj-1",
          threadId: "thr_child",
        }).getCurrent().text,
      ).toBe("Newer draft\n\nFirst message"),
    );
  });

  it("keeps queued messages adjacent to the composer", () => {
    mocks.queuedMessages = [{ id: "q1" }, { id: "q2" }];
    renderEmbeddedChat();

    const queue = screen.getByTestId("embedded-chat-queued-messages");
    const composer = screen.getByTestId("embedded-chat-composer");
    expect(queue.nextElementSibling).toBe(composer);
    expect(screen.getByTestId("queued-count").textContent).toBe("2");
  });

  it("steers a queued row once provisioning is ready", async () => {
    mocks.threadRuntimeDisplayStatus = "provisioning";
    mocks.queuedMessages = [{ id: "q1" }];
    renderEmbeddedChat();

    const queue = screen.getByTestId("embedded-chat-queued-messages");
    expect(queue.dataset.sendAction).toBe("steer-when-ready");
    expect(queue.dataset.sendDisabled).toBeUndefined();
    fireEvent.click(
      screen.getByRole("button", { name: "Send queued message" }),
    );

    await vi.waitFor(() => {
      expect(mocks.sendQueuedMessageMutateAsync).toHaveBeenCalledWith({
        id: "thr_child",
        mode: "steer",
        queuedMessageId: "q1",
      });
    });
  });

  it("shows a pending approval in place of the composer", () => {
    mocks.pendingInteractions = [commandApprovalInteraction()];

    renderEmbeddedChat({ threadId: "thr_side_chat" });

    const banner = screen.getByTestId("pending-interaction-banner");

    expect(banner.textContent).toBe("thr_side_chat");
    expect(screen.getByTestId("embedded-chat-composer").hidden).toBe(true);
    expect(banner.dataset.providerName).toBe("Example Provider");
    expect(screen.queryByText(/is waiting for you/u)).toBeNull();
    expect(
      mocks.timelinePanelProps.at(-1)?.displayedPendingInteractions,
    ).toEqual(mocks.pendingInteractions);
  });

  it("hides held messages while a pending side-chat question is answered", () => {
    mocks.pendingInteractions = [pendingInteraction()];
    mocks.queuedMessages = [{ id: "q1" }];

    renderEmbeddedChat({ threadId: "thr_side_chat" });

    expect(
      screen.getByTestId("pending-interaction-banner").dataset.providerName,
    ).toBe("Example Provider");
    expect(screen.queryByTestId("embedded-chat-queued-messages")).toBeNull();
    expect(screen.getByTestId("embedded-chat-composer").hidden).toBe(true);
    expect(
      mocks.timelinePanelProps.at(-1)?.displayedPendingInteractions,
    ).toEqual(mocks.pendingInteractions);
  });

  it("keeps the composer for a plugin-owned interaction", () => {
    mocks.pendingInteractions = [
      { id: "int_2", createdAt: 1, payload: { kind: "plugin" } },
    ];

    renderEmbeddedChat({ threadId: "thr_side_chat" });

    expect(screen.queryByTestId("pending-interaction-banner")).toBeNull();
    expect(screen.getByTestId("embedded-chat-composer")).toBeTruthy();
  });

  it("keeps queued messages attached for a plugin-owned interaction", () => {
    mocks.pendingInteractions = [
      { id: "int_2", createdAt: 1, payload: { kind: "plugin" } },
    ];
    mocks.queuedMessages = [{ id: "q1" }];

    renderEmbeddedChat({ threadId: "thr_side_chat" });

    expect(
      screen
        .getByTestId("embedded-chat-queued-messages")
        .getAttribute("data-attached-to-composer"),
    ).toBe("true");
  });

  it("keeps sending available while the first interaction check is pending", async () => {
    mocks.pendingInteractions = undefined;
    mocks.pendingInteractionsIsFetching = true;
    mocks.pendingInteractionsIsLoading = true;

    renderEmbeddedChat({ threadId: "thr_side_chat" });

    const composer = screen.getByTestId("embedded-chat-composer");
    expect(composer.hidden).toBe(false);
    expect(composer.dataset.submitMode).toBe("ready");
    fireEvent.change(composer, { target: { value: "Keep this draft" } });
    expect(screen.getByDisplayValue("Keep this draft")).toBe(composer);
    fireEvent.click(screen.getByText("Send"));
    await vi.waitFor(() => {
      expect(mocks.sendThreadMessageMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "thr_side_chat",
          input: [{ type: "text", text: "Keep this draft", mentions: [] }],
        }),
      );
    });
  });

  it("preserves the editor and queued messages through an interaction refresh", () => {
    mocks.queuedMessages = [{ id: "q1" }];
    const view = renderEmbeddedChat({ threadId: "thr_side_chat" });
    const composer = screen.getByTestId("embedded-chat-composer");
    const queue = screen.getByTestId("embedded-chat-queued-messages");
    expect(queue.dataset.sendDisabled).toBeUndefined();
    fireEvent.change(composer, { target: { value: "Keep this draft" } });

    mocks.pendingInteractionsIsFetching = true;
    view.rerender(buildEmbeddedChat({ threadId: "thr_side_chat" }));

    expect(composer.hidden).toBe(false);
    expect(composer.dataset.submitMode).toBe("ready");
    expect(screen.getByTestId("embedded-chat-queued-messages")).toBeTruthy();
    expect(queue.dataset.sendDisabled).toBeUndefined();
    expect(screen.getByDisplayValue("Keep this draft")).toBe(composer);

    mocks.pendingInteractionsIsFetching = false;
    view.rerender(buildEmbeddedChat({ threadId: "thr_side_chat" }));

    expect(composer.dataset.submitMode).toBe("ready");
    expect(queue.dataset.sendDisabled).toBeUndefined();
    expect(screen.getByDisplayValue("Keep this draft")).toBe(composer);
  });

  it("keeps the composer available after an interaction check fails, like a normal thread", () => {
    mocks.pendingInteractions = undefined;
    mocks.pendingInteractionsIsError = true;
    mocks.queuedMessages = [{ id: "q1" }];

    renderEmbeddedChat({ threadId: "thr_side_chat" });

    const composer = screen.getByTestId("embedded-chat-composer");
    expect(composer.hidden).toBe(false);
    expect(composer.dataset.submitMode).toBe("ready");
    expect(screen.getByTestId("embedded-chat-queued-messages")).toBeTruthy();
  });

  it("keeps the composer key across a remount and writes after unmount to the thread draft", () => {
    const scope = { kind: "thread", threadId: "thr_key" } as const;

    const draftKey = getPromptDraftAccessor({
      kind: "thread",
      projectId: "proj-1",
      threadId: "thr_key",
    }).storageKey;

    const first = render(
      buildEmbeddedChat({
        threadId: "thr_key",
        pluginComposerBottomScope: scope,
      }),
    );

    const firstHost = hostDraftMocks.latestHost!;
    expect(firstHost.textEffectKey).toBe(draftKey);
    expect(firstHost.getSelection?.()).toEqual({
      providerId: "provider-1",
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "auto",
    });
    first.unmount();

    firstHost.setDraft({ text: "late result", mentions: [], attachments: [] });

    render(
      buildEmbeddedChat({
        threadId: "thr_key",
        pluginComposerBottomScope: scope,
      }),
    );
    const secondHost = hostDraftMocks.latestHost!;
    expect(secondHost.textEffectKey).toBe(draftKey);
    expect(screen.getByTestId("embedded-host-draft").textContent).toBe(
      "late result",
    );
  });

  it("delivers the new thread's draft to host subscribers immediately on a thread switch", () => {
    getPromptDraftAccessor({
      kind: "thread",
      projectId: "proj-1",
      threadId: "thr_switch_a",
    }).setDraft({ text: "alpha draft", mentions: [], attachments: [] });
    getPromptDraftAccessor({
      kind: "thread",
      projectId: "proj-1",
      threadId: "thr_switch_b",
    }).setDraft({ text: "beta draft", mentions: [], attachments: [] });

    const scopeFor = (threadId: string) =>
      ({ kind: "thread", threadId }) as const;

    const view = render(
      buildEmbeddedChat({
        threadId: "thr_switch_a",
        pluginComposerBottomScope: scopeFor("thr_switch_a"),
      }),
    );

    expect(screen.getByTestId("embedded-host-draft").textContent).toBe(
      "alpha draft",
    );

    view.rerender(
      buildEmbeddedChat({
        threadId: "thr_switch_b",
        pluginComposerBottomScope: scopeFor("thr_switch_b"),
      }),
    );
    expect(screen.getByTestId("embedded-host-draft").textContent).toBe(
      "beta draft",
    );
    expect(hostDraftMocks.textAtNotify).toEqual(["beta draft"]);

    view.rerender(
      buildEmbeddedChat({
        threadId: "thr_switch_a",
        pluginComposerBottomScope: scopeFor("thr_switch_a"),
      }),
    );
    expect(screen.getByTestId("embedded-host-draft").textContent).toBe(
      "alpha draft",
    );
    expect(hostDraftMocks.textAtNotify).toEqual(["beta draft", "alpha draft"]);
  });
});
