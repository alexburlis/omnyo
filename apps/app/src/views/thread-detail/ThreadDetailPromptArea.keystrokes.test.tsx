// @vitest-environment jsdom

import { ActionHistoryProvider } from "@/components/layout/ActionHistoryProvider";
import type {
  PendingInteraction,
  ThreadQueuedMessage,
  ThreadWithRuntime,
} from "@omnyo/domain";
import {
  makeThreadQueuedMessage,
  makeThreadWithRuntime,
} from "@omnyo/test-helpers/domain-fixtures";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  PluginComposerHostScopeProvider,
  usePluginComposerHost,
  usePluginComposerHostDraft,
} from "@/components/plugin/plugin-composer-host";
import { LazyFollowUpPromptBox } from "@/components/promptbox/LazyFollowUpPromptBox";
import { LazyQueuedMessagesList } from "@/components/promptbox/banner/LazyQueuedMessagesList";
import {
  getPromptDraftAccessor,
  usePromptDraftSnapshot,
  type PromptDraftController,
} from "@/hooks/usePromptDraftStorage";
import { ThreadDetailPromptArea } from "./ThreadDetailPromptArea";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("./PendingThreadChat", () => ({ PendingThreadChat: () => null }));

vi.mock("./LazyThreadDetailView", () => ({
  LazyThreadDetailView: { preload: vi.fn(async () => {}) },
}));

const mocks = vi.hoisted(() => ({
  executionInputSources: {},
  createThreadMutateAsync: vi.fn(),
  reserveMessageSend: () => ({
    run: <T,>(send: () => Promise<T>) => send(),
    cancel: () => {},
  }),
  promptAreaRenders: vi.fn(),
  sendMessageMutateAsync: vi.fn(),
  shellProbeRenders: vi.fn(),
  updateQueuedMessageMutateAsync: vi.fn(),
}));

vi.mock("@/components/thread/ThreadContinueControl", () => ({
  ThreadContinueControl: () => null,
}));

vi.mock("@/components/promptbox/FollowUpPromptBox", () => {
  function MockLiveComposerInput({
    controller,
    onChangeMessage,
  }: {
    controller: PromptDraftController;
    onChangeMessage: (message: string, mentions: []) => void;
  }) {
    const value = usePromptDraftSnapshot(controller).text;

    return (
      <input
        aria-label="Composer message"
        value={value}
        onChange={(event) => onChangeMessage(event.currentTarget.value, [])}
      />
    );
  }

  function MockComposerInput({
    composer,
  }: {
    composer: {
      draftController?: PromptDraftController;
      message: string;
      onChangeMessage: (message: string, mentions: []) => void;
    };
  }) {
    if (composer.draftController) {
      return (
        <MockLiveComposerInput
          controller={composer.draftController}
          onChangeMessage={composer.onChangeMessage}
        />
      );
    }

    return (
      <input
        aria-label="Composer message"
        value={composer.message}
        onChange={(event) =>
          composer.onChangeMessage(event.currentTarget.value, [])
        }
      />
    );
  }

  return {
    FollowUpPromptBox: ({
      composer,
      pendingInteraction = null,
      stack,
      queue = null,
    }: {
      composer: {
        draftController?: PromptDraftController;
        message: string;
        onChangeMessage: (message: string, mentions: []) => void;
        onSubmit: () => void;
      } | null;
      pendingInteraction?: ReactNode;
      stack: ReactNode;
      queue?: ReactNode;
    }) => (
      <div data-testid="follow-up-prompt-box">
        <div data-testid="prompt-stack">
          {stack}
          {queue}
          {pendingInteraction}
        </div>
        {composer ? (
          <div hidden={pendingInteraction !== null}>
            <MockComposerInput composer={composer} />
            <button type="button" onClick={composer.onSubmit}>
              Submit composer
            </button>
          </div>
        ) : null}
      </div>
    ),
  };
});

vi.mock("@/components/promptbox/banner/QueuedMessagesList", () => ({
  QueuedMessagesList: ({
    inlineEditor,
    queuedMessages,
    onEdit,
  }: {
    inlineEditor?: { content: ReactNode; onDismiss: () => void };
    queuedMessages: readonly ThreadQueuedMessage[];
    onEdit: (request: {
      queuedMessageId: string;
      queuedMessageIndex: number;
    }) => void;
  }) => (
    <div data-testid="queued-message-list">
      {queuedMessages.map((message, index) => (
        <button
          key={message.id}
          type="button"
          onClick={() =>
            onEdit({ queuedMessageId: message.id, queuedMessageIndex: index })
          }
        >
          Edit queued message {index + 1}
        </button>
      ))}
      {inlineEditor ? (
        <div data-testid="inline-queued-message-editor">
          {inlineEditor.content}
          <button type="button" onClick={inlineEditor.onDismiss}>
            Cancel queued edit
          </button>
        </div>
      ) : null}
    </div>
  ),
}));

vi.mock("@/components/promptbox/banner/ThreadBackgroundCommandsCard", () => ({
  ThreadBackgroundCommandsCard: () => null,
}));

vi.mock("@/components/promptbox/banner/ThreadPromptContextBanner", () => ({
  ThreadPromptContextBanner: () => null,
}));

vi.mock("@/components/promptbox/banner/ThreadPromptModeCard", () => ({
  ThreadPromptModeCard: () => null,
}));

vi.mock("@/components/promptbox/banner/ThreadTodoCard", () => ({
  ThreadTodoCard: () => null,
}));

vi.mock("@/components/promptbox/banner/ThreadWorkflowCard", () => ({
  ThreadWorkflowCard: () => null,
}));

vi.mock(
  "@/components/thread/pending-interactions/ThreadPendingInteractionBanner",
  () => ({
    ThreadPendingInteractionBanners: () => (
      <div data-testid="pending-interaction" />
    ),
  }),
);

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { error: vi.fn() },
}));

vi.mock("@/hooks/useCommandSuggestions", () => ({
  useCommandSuggestions: () => ({
    hasMore: false,
    isError: false,
    isLoading: false,
    isLoadingMore: false,
    loadMore: vi.fn(),
    suggestions: [],
    triggers: [],
  }),
}));

vi.mock("@/hooks/usePromptMentions", () => ({
  usePromptMentions: () => ({
    isError: false,
    isLoading: false,
    setQuery: vi.fn(),
    suggestions: [],
  }),
}));

vi.mock("@/hooks/useThreadCreationOptions", () => ({
  useThreadCreationOptions: () => {
    mocks.promptAreaRenders();

    return {
      activeModel: null,
      executionInputSources: mocks.executionInputSources,
      hasMultipleProviders: false,
      isLoadingModels: false,
      modelLoadError: null,
      modelLoadFailed: false,
      modelOptions: [],
      catalogModelOptions: [],
      moreModelOptions: [],
      permissionMode: "auto",
      permissionModeOptions: [],
      providers: [],
      providerOptions: [],
      reasoningLevel: "medium",
      reasoningOptions: [],
      selectedModel: "gpt-5",
      selectedProviderComposerActions: [],
      selectedProviderDisplayName: "Codex",
      selectedProviderId: "codex",
      serviceTier: undefined,
      serviceTierSupportByProvider: {},
      setPermissionMode: vi.fn(),
      setReasoningLevel: vi.fn(),
      setSelectedModel: vi.fn(),
      setServiceTier: vi.fn(),
      supportsPermissionModeSelection: true,
      supportsServiceTier: false,
    };
  },
}));

vi.mock("@/hooks/mutations/project-mutations", () => ({
  useUploadPromptAttachment: () => ({
    isPending: false,
    mutateAsync: vi.fn(),
  }),
}));

vi.mock("@/hooks/mutations/thread-runtime-mutations", () => {
  const idleMutation = () => ({
    isPending: false,
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    variables: null,
  });

  return {
    useCancelThreadPlan: idleMutation,
    useCreateThread: () => ({
      ...idleMutation(),
      mutateAsync: mocks.createThreadMutateAsync,
    }),
    useCreateThreadQueuedMessage: idleMutation,
    useDeleteThreadQueuedMessage: idleMutation,
    useRestoreThreadQueuedMessage: idleMutation,
    useReorderThreadQueuedMessage: idleMutation,
    useSetThreadQueuedMessageGroupBoundary: idleMutation,
    useSendThreadQueuedMessage: idleMutation,
    useStopThread: idleMutation,
    useUpdateThreadQueuedMessage: () => ({
      isPending: false,
      mutateAsync: mocks.updateQueuedMessageMutateAsync,
    }),
  };
});

vi.mock("@/hooks/mutations/thread-state-mutations", () => ({
  useSetThreadAutoCompaction: () => ({ isPending: false, mutate: vi.fn() }),
  useRestoreThreadEnvironment: () => ({
    isPending: false,
    mutate: vi.fn(),
    variables: null,
  }),
  useUnarchiveThread: () => ({
    isPending: false,
    mutate: vi.fn(),
    variables: null,
  }),
  useUpdateThread: () => ({ isPending: false, mutate: vi.fn() }),
}));

vi.mock("@/hooks/queries/thread-default-execution-options-query", () => ({
  useThreadDefaultExecutionOptions: () => ({
    data: {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    },
    isError: false,
  }),
}));

const queryMocks = vi.hoisted(() => ({
  queuedMessages: [] as ThreadQueuedMessage[],
}));

vi.mock("@/hooks/queries/thread-queries", () => ({
  prefetchThreadOpen: vi.fn(async () => {}),
  orderPendingInteractions: (
    interactions: readonly PendingInteraction[] | undefined,
  ) => interactions ?? [],
  useThreadPromptHistory: () => ({ data: [] }),
  useThreadQueuedMessages: () => ({ data: queryMocks.queuedMessages }),
}));

const PROJECT_ID = "proj_keystrokes";

function makeThread(id: string): ThreadWithRuntime {
  return makeThreadWithRuntime({
    environmentId: null,
    id,
    projectId: PROJECT_ID,
  });
}

function makeQueuedMessage(): ThreadQueuedMessage {
  return makeThreadQueuedMessage({
    id: "qmsg_1",
    threadId: "thr_keystrokes",
    content: [{ type: "text", text: "Already queued", mentions: [] }],
    model: "gpt-5",
    createdAt: 1,
    updatedAt: 1,
  });
}

function makePendingInteraction(threadId: string): PendingInteraction {
  return {
    id: `interaction-${threadId}`,
    threadId,
    turnId: "turn-1",
    providerId: "codex",
    providerThreadId: "provider-thread-1",
    providerRequestId: "provider-request-1",
    origin: {
      kind: "provider",
      providerId: "codex",
      providerThreadId: "provider-thread-1",
      providerRequestId: "provider-request-1",
    },
    payload: {
      kind: "user_question",
      questions: [
        {
          id: "question-1",
          prompt: "Continue?",
          multiSelect: false,
          allowFreeText: true,
        },
      ],
    },
    resolution: null,
    status: "pending",
    statusReason: null,
    createdAt: 1,
    resolvedAt: null,
  };
}

function ShellProbe() {
  mocks.shellProbeRenders(usePluginComposerHost());

  return null;
}

function PublishedHostDraftProbe() {
  const host = usePluginComposerHost();
  const draft = usePluginComposerHostDraft(host);

  return <div data-testid="published-host-draft">{draft?.text ?? ""}</div>;
}

function observedShellHosts(): readonly unknown[] {
  return mocks.shellProbeRenders.mock.calls.map((call) => call[0]);
}

function shellRenderCount(): number {
  return mocks.shellProbeRenders.mock.calls.length;
}

interface RenderPromptAreaArgs {
  thread: ThreadWithRuntime;
  pendingInteractions?: readonly PendingInteraction[];
}

function buildPromptArea({
  thread,
  pendingInteractions = [],
}: RenderPromptAreaArgs) {
  return (
    <QueryClientProvider client={testQueryClient}>
      <ActionHistoryProvider>
        <PluginComposerHostScopeProvider>
          <ShellProbe />
          <PublishedHostDraftProbe />
          <ThreadDetailPromptArea
            activeBackgroundAgentCount={0}
            activeBackgroundCommands={[]}
            activePromptMode={null}
            activeWorkflows={[]}
            childPendingInteractions={[]}
            childThreads={[]}
            composerFocusRequestNonce={0}
            canRestoreEnvironment={false}
            environmentGoneStatus={null}
            providerCommands={null}
            sessionOptions={null}
            modelFallback={null}
            parentThreadSection={null}
            pendingInteractions={pendingInteractions}
            queuedMessageCount={0}
            pendingTodos={null}
            projectId={PROJECT_ID}
            resolveMentionLink={() => null}
            sendMessage={{
              isPending: false,
              reserve: mocks.reserveMessageSend,
              mutateAsync: mocks.sendMessageMutateAsync,
            }}
            steerActiveThreadOnEnter={false}
            thread={thread}
            working={null}
          />
        </PluginComposerHostScopeProvider>
      </ActionHistoryProvider>
    </QueryClientProvider>
  );
}

function renderPromptArea(args: RenderPromptAreaArgs) {
  return render(buildPromptArea(args));
}

function getBottomComposerInput(): HTMLInputElement {
  return screen.getByRole("textbox", {
    name: "Composer message",
  }) as HTMLInputElement;
}

let threadCounter = 0;

let threadId = "";

let testQueryClient: QueryClient;

beforeAll(async () => {
  await Promise.all([
    LazyQueuedMessagesList.preload(),
    LazyFollowUpPromptBox.preload(),
  ]);
});

beforeEach(() => {
  testQueryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  threadCounter += 1;
  threadId = `thr_keystrokes_${threadCounter}`;
  queryMocks.queuedMessages = [];
  mocks.sendMessageMutateAsync.mockResolvedValue(undefined);
  mocks.updateQueuedMessageMutateAsync.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  testQueryClient.clear();
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe("ThreadDetailPromptArea published composer host", () => {
  it("keeps the published host referentially stable while keystrokes reach draft consumers", () => {
    renderPromptArea({ thread: makeThread(threadId) });
    const input = getBottomComposerInput();
    const rendersAfterMount = shellRenderCount();
    const hostAfterMount = observedShellHosts().at(-1);
    expect(hostAfterMount).not.toBe(null);

    const typed = "abcdefghijklmnopqrstu";

    const ownerRendersBeforeTyping = mocks.promptAreaRenders.mock.calls.length;
    fireEvent.change(input, { target: { value: typed[0] } });
    const ownerRendersAfterFirstKey = mocks.promptAreaRenders.mock.calls.length;
    expect(ownerRendersAfterFirstKey).toBeGreaterThan(ownerRendersBeforeTyping);

    for (let index = 2; index <= typed.length; index += 1) {
      fireEvent.change(input, { target: { value: typed.slice(0, index) } });
    }

    expect(input.value).toBe(typed);
    expect(screen.getByTestId("published-host-draft").textContent).toBe(typed);
    expect(mocks.promptAreaRenders).toHaveBeenCalledTimes(
      ownerRendersAfterFirstKey,
    );
    expect(shellRenderCount()).toBe(rendersAfterMount);
    expect(observedShellHosts().at(-1)).toBe(hostAfterMount);
  });

  it("submits the draft as typed, read imperatively at event time", async () => {
    renderPromptArea({ thread: makeThread(threadId) });
    const input = getBottomComposerInput();

    for (const index of Array.from({ length: 7 }, (_, i) => i + 1)) {
      fireEvent.change(input, { target: { value: "Ship it".slice(0, index) } });
    }

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));
    });

    expect(mocks.sendMessageMutateAsync).toHaveBeenCalledTimes(1);
    expect(mocks.sendMessageMutateAsync.mock.calls[0]?.[0]).toMatchObject({
      input: [{ type: "text", text: "Ship it", mentions: [] }],
    });
    expect(
      getPromptDraftAccessor({
        kind: "thread",
        projectId: PROJECT_ID,
        threadId,
      }).getCurrent().text,
    ).toBe("");
  });

  it("delivers external draft writes to consumers without re-rendering the shell, even while a pending interaction hides the composer", () => {
    const accessor = getPromptDraftAccessor({
      kind: "thread",
      projectId: PROJECT_ID,
      threadId,
    });

    renderPromptArea({
      thread: makeThread(threadId),
      pendingInteractions: [makePendingInteraction(threadId)],
    });
    expect(screen.getByTestId("pending-interaction")).toBeTruthy();
    expect(screen.getByTestId("published-host-draft").textContent).toBe("");
    const rendersAfterMount = shellRenderCount();

    act(() => {
      accessor.setDraft({
        text: "typed elsewhere",
        mentions: [],
        attachments: [],
      });
    });
    expect(screen.getByTestId("published-host-draft").textContent).toBe(
      "typed elsewhere",
    );

    act(() => {
      accessor.setDraft({
        text: "typed elsewhere again",
        mentions: [],
        attachments: [],
      });
    });
    expect(screen.getByTestId("published-host-draft").textContent).toBe(
      "typed elsewhere again",
    );
    expect(shellRenderCount()).toBe(rendersAfterMount);
  });

  it("saves the latest edit through the host published at the start of the session", async () => {
    const queued = { ...makeQueuedMessage(), threadId };
    queryMocks.queuedMessages = [queued];
    mocks.updateQueuedMessageMutateAsync.mockResolvedValueOnce({
      ...queued,
      updatedAt: 2,
    });
    renderPromptArea({ thread: makeThread(threadId) });
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    const host = observedShellHosts().at(-1) as ReturnType<
      typeof usePluginComposerHost
    >;

    const input = within(
      screen.getByTestId("inline-queued-message-editor"),
    ).getByRole("textbox", { name: "Composer message" });

    fireEvent.change(input, { target: { value: "Updated text" } });
    await act(async () => {
      await host?.submit?.({ experimental_data: null }, undefined);
    });

    expect(mocks.updateQueuedMessageMutateAsync).toHaveBeenCalledTimes(1);
    expect(
      mocks.updateQueuedMessageMutateAsync.mock.calls[0]?.[0],
    ).toMatchObject({
      queuedMessageId: queued.id,
      input: [{ type: "text", text: "Updated text", mentions: [] }],
    });
  });

  it("swaps to a per-session stable host for inline queued-message edits and streams the inline draft", () => {
    queryMocks.queuedMessages = [makeQueuedMessage()];
    renderPromptArea({ thread: makeThread(threadId) });
    const rendersAfterMount = shellRenderCount();
    const threadHost = observedShellHosts().at(-1);

    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    expect(shellRenderCount()).toBe(rendersAfterMount + 1);
    expect(observedShellHosts().at(-1)).not.toBe(threadHost);
    expect(screen.getByTestId("published-host-draft").textContent).toBe(
      "Already queued",
    );

    const inlineInput = within(
      screen.getByTestId("inline-queued-message-editor"),
    ).getByRole("textbox", { name: "Composer message" }) as HTMLInputElement;

    const typed = "Already queued and refined";

    for (
      let index = "Already queued".length + 1;
      index <= typed.length;
      index += 1
    ) {
      fireEvent.change(inlineInput, {
        target: { value: typed.slice(0, index) },
      });
    }

    expect(inlineInput.value).toBe(typed);
    expect(screen.getByTestId("published-host-draft").textContent).toBe(typed);
    expect(shellRenderCount()).toBe(rendersAfterMount + 1);

    fireEvent.click(screen.getByRole("button", { name: "Cancel queued edit" }));
    expect(shellRenderCount()).toBe(rendersAfterMount + 2);
    expect(observedShellHosts().at(-1)).toBe(threadHost);
    expect(screen.getByTestId("published-host-draft").textContent).toBe("");
  });
});
