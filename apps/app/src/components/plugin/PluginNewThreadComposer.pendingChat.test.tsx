// @vitest-environment jsdom

import { useRef, useState, type ReactNode } from "react";
import { defaultAppSettings } from "@omnyo/domain";
import type { ThreadResponse } from "@omnyo/server-contract";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeferredPromise } from "@omnyo/test-helpers";
import type { NewThreadRequest } from "@omnyo/plugin-sdk";
import type { PromptDraftAttachment } from "@omnyo/client-core";
import { Dialog, DialogContent, DialogTitle } from "@omnyo/shared-ui/dialog";
import { renderWithProviders } from "@/test/renderWithProviders";
import { makeProjectWithThreadsResponse } from "@/test/fixtures/projects";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import { useIsBrowserDimmingModalOpen } from "@/hooks/useBrowserDimmingModal";
import {
  threadDetailBootstrapQueryKey,
  threadQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import {
  getPromptDraftAccessor,
  usePromptDraftSnapshot,
} from "@/hooks/usePromptDraftStorage";
import {
  getPendingChatSnapshot,
  isPendingChatId,
  usePendingChats,
} from "@/lib/pending-chat-creations";
import { getThreadRoutePath } from "@/lib/route-paths";
import { DefaultPaneContextProvider } from "@/views/thread-detail/PaneContext";
import { PendingChatRoute } from "@/views/thread-detail/PendingChatRoute";
import { PluginNewThreadComposer } from "./PluginNewThreadComposer";

const mocks = vi.hoisted(() => ({
  promptBoxProps: [] as Array<Record<string, any>>,
  uploadAttachment: vi.fn(),
  prefetchThreadOpen: vi.fn(),
  preloadThreadDetail: vi.fn(async () => {}),
  queuedMessagesList: vi.fn(async () => []),
  copyAttachments: vi.fn(),
}));

vi.mock("@/hooks/useQuickCreateProject", () => ({
  useQuickCreateProjectConfig: () => ({
    onCreate: vi.fn(),
    disabled: true,
    isCreating: false,
  }),
}));

vi.mock("@/components/dialogs/ProjectMachineSetupDialog", () => ({
  ProjectMachineSetupDialog: () => null,
}));

vi.mock("@/components/promptbox/NewThreadPromptBox", () => {
  function MockLiveTextarea({ props }: { props: Record<string, any> }) {
    const value = usePromptDraftSnapshot(props.draftController).text;

    return (
      <textarea
        aria-label={props.placeholder ?? "Prompt"}
        value={value}
        onChange={(event) => props.onChange?.(event.target.value, [])}
      />
    );
  }

  function MockTextarea({ props }: { props: Record<string, any> }) {
    if (props.draftController) {
      return <MockLiveTextarea props={props} />;
    }

    return (
      <textarea
        aria-label={props.placeholder ?? "Prompt"}
        value={props.value ?? ""}
        onChange={(event) => props.onChange?.(event.target.value, [])}
      />
    );
  }

  return {
    NewThreadPromptBox: (props: Record<string, any>) => {
      mocks.promptBoxProps.push(props);

      const roleKey =
        props.placeholder === "What should change?"
          ? "customizer-composer"
          : "pending-composer";

      return (
        <form
          data-promptbox=""
          data-testid={roleKey}
          onSubmit={(event) => {
            event.preventDefault();
            props.onSubmit?.();
          }}
        >
          <MockTextarea props={props} />
          <button type="submit" disabled={Boolean(props.disabled)}>
            Send
          </button>
        </form>
      );
    },
  };
});

vi.mock("@/hooks/queries/environment-provider-queries", () => ({
  useSystemEnvironmentProviders: () => ({
    providers: [
      {
        id: "project-checkout",
        displayName: "Project checkout",
        icon: "Laptop",
        pluginId: "environment-project-checkout",
        machineProviderId: null,
        description: "Prepare a workspace for this thread.",
        logoUrl: null,
        acceptsEmptyInputs: true,
        machineAvailability: {},
        availability: null,
        requires: {
          projectCheckout: true,
          gitCheckout: false,
          gitRemote: false,
          projectless: false,
        },
        inputs: null,
      },
    ],
  }),
}));

vi.mock("@/hooks/queries/machine-provider-queries", () => ({
  useSystemMachineProviders: () => ({ providers: [] }),
}));

vi.mock("@/hooks/queries/plugin-settings-queries", () => ({
  usePluginList: () => ({ data: { plugins: [] } }),
}));

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => ({
    data: {
      sections: [],
      projects: [PROJECT],
      personalProject: makeProjectWithThreadsResponse({
        id: "personal",
        kind: "personal",
        name: "Personal",
        sources: [],
        threads: [],
      }),
    },
    isError: false,
    isLoading: false,
    isPending: false,
    isSuccess: true,
    isPlaceholderData: false,
  }),
}));

vi.mock("@/hooks/queries/host-queries", () => ({
  useHosts: () => ({
    data: [{ id: "host_1", name: "Machine", status: "connected" }],
  }),
  selectHosts: <T,>(hosts: T[] | undefined) => hosts ?? [],
  selectPrimaryHost: (hosts: Array<{ id: string }> | undefined) =>
    hosts?.[0] ?? null,
}));

vi.mock("@/hooks/queries/system-queries", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/queries/system-queries")>();

  return {
    threadModelCatalogRouting: actual.threadModelCatalogRouting,
    systemConfigQueryOptions: () => ({
      queryKey: ["system-config"],
      queryFn: async () => ({ localHelperPorts: [] }),
    }),
    useSystemProviders: () => ({ data: undefined }),
    useSystemProviderStates: () => ({ data: undefined, isPending: false }),
    useKnownProviderModelCatalogScope: () => undefined,
    useHostProviderCliStatus: () => ({ data: undefined }),
    useSystemConfig: () => ({
      data: {
        primaryHostId: "host_1",
        generalSettings: defaultAppSettings,
        serverAccess: {
          providers: [],
          defaultProviderId: null,
          effectiveUrl: null,
          urlSource: null,
        },
      },
    }),
    useSystemExecutionOptions: () => ({
      data: {
        permissionCeiling: undefined,
        providers: [
          {
            id: "codex",
            displayName: "Codex",
            logoUrl: null,
            capabilities: {
              supportsServiceTier: false,
              permissionModes: ["auto", "accept-edits", "full"],
            },
            composerActions: [],
          },
        ],
        models: [
          {
            model: "gpt-5.6",
            displayName: "GPT-5.6",
            isDefault: true,
            supportedReasoningEfforts: [
              { reasoningEffort: "low" },
              { reasoningEffort: "medium" },
              { reasoningEffort: "high" },
            ],
          },
        ],
        selectedOnlyModels: [],
        modelLoadError: null,
      },
      isLoading: false,
      isError: false,
      isPlaceholderData: false,
    }),
  };
});

vi.mock("@/hooks/queries/thread-queries", () => ({
  prefetchThreadOpen: mocks.prefetchThreadOpen,
  useThreadStorageFiles: () => ({
    data: undefined,
    error: null,
    isLoading: false,
    refetch: vi.fn(),
  }),
  useThreadStorageFilePreview: () => ({
    data: undefined,
    error: null,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/queries/project-queries", () => ({
  stripProjectThreads: (project: unknown) => project,
  useProjectPromptHistory: () => ({ data: [] }),
  useProjectSourceBranches: () => ({
    data: {
      branches: ["main"],
      branchesTruncated: false,
      checkout: { kind: "branch", branchName: "main" },
      defaultBranch: "main",
      defaultBranchRelation: null,
      hasUncommittedChanges: false,
      operation: { kind: "none" },
      originDefaultBranch: null,
      remoteBranches: [],
      remoteBranchesTruncated: false,
      selectedBranch: null,
      defaultWorktreeBaseBranch: null,
    },
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/hooks/mutations/project-mutations", () => ({
  useUploadPromptAttachment: () => ({
    mutateAsync: mocks.uploadAttachment,
    isPending: false,
  }),
}));

vi.mock("@/hooks/usePromptMentions", () => ({
  usePromptMentions: () => ({
    triggers: [],
    suggestions: [],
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

vi.mock("@/views/thread-detail/LazyThreadDetailView", () => ({
  LazyThreadDetailView: { preload: mocks.preloadThreadDetail },
}));

vi.mock("@/lib/ws", () => ({
  wsManager: {
    getConnectionState: () => "connected",
    getConnectionStatus: () => ({
      state: "connected",
      reconnectAttempt: 0,
      lastError: null,
    }),
    onChanged: () => () => undefined,
    onConnected: () => () => undefined,
    onConnectionStateChange: () => () => undefined,
    onPluginSignal: () => () => undefined,
    onResumed: () => () => undefined,
    onThreadOpen: () => () => undefined,
    onThreadPaneAction: () => () => undefined,
  },
}));

vi.mock("@/lib/sdk", async () => {
  const { OmnyoHttpError } = await import("@omnyo/sdk/browser");

  return {
    OmnyoHttpError,
    sdk: {
      projects: { attachments: { copy: mocks.copyAttachments } },
      threads: {
        queuedMessages: { list: mocks.queuedMessagesList },
        send: vi.fn(),
      },
      terminals: { foreground: () => Promise.resolve({ state: "idle" }) },
      system: {
        experimental_recordTelemetryEvent: vi.fn().mockResolvedValue(undefined),
      },
    },
  };
});

const PROJECT = makeProjectWithThreadsResponse({
  id: "proj_1",
  name: "Project One",
  defaultExecutionOptions: {
    providerId: "codex",
    model: "gpt-5.6",
    serviceTier: "default",
    reasoningLevel: "medium",
    permissionMode: "auto",
  },
  sources: [
    {
      id: "src_1",
      projectId: "proj_1",
      type: "local_path",
      hostId: "host_1",
      path: "/repo",
      isDefault: true,
      createdAt: 0,
      updatedAt: 0,
    },
  ],
  threads: [
    makeThreadListEntry({
      id: "thr_existing_1",
      projectId: "proj_1",
      environmentId: "env_1",
      environmentHostId: "host_1",
      environmentName: "main",
      archivedAt: null,
    }),
  ],
});

function LocationProbe() {
  return <output data-testid="location-path">{useLocation().pathname}</output>;
}

function PendingChatsProbe() {
  const pending = usePendingChats();

  return (
    <output data-testid="pending-chats">
      {JSON.stringify(
        pending.map((chat) => ({
          id: chat.id,
          status: chat.status,
          realThreadId: chat.realThreadId,
          messages: chat.messages.map((message) => message.input),
        })),
      )}
    </output>
  );
}

function DimProbe() {
  return (
    <output data-testid="browser-dim">
      {useIsBrowserDimmingModalOpen() ? "dimmed" : "clear"}
    </output>
  );
}

function ThreadRouteView() {
  const { projectId = "", threadId = "" } = useParams();
  const navigate = useNavigate();

  if (isPendingChatId(threadId)) {
    return (
      <DefaultPaneContextProvider
        onRequestClose={null}
        navigateInPane={(destination, options) => {
          void navigate(getThreadRoutePath(destination), options);
        }}
      >
        <PendingChatRoute projectId={projectId} threadId={threadId} />
      </DefaultPaneContextProvider>
    );
  }

  return <div data-testid="real-thread-view">{threadId}</div>;
}

function CustomizerDialogHarness({
  spawn,
  onOpenSpy,
  onErrorSpy,
}: {
  spawn: (request: NewThreadRequest) => Promise<ThreadResponse>;
  onOpenSpy: () => void;
  onErrorSpy: (error: unknown) => void;
}) {
  const [phase, setPhase] = useState<"closed" | "open" | "sent">("closed");
  const phaseRef = useRef<"closed" | "open" | "sent">("closed");

  const updatePhase = (next: "closed" | "open" | "sent") => {
    phaseRef.current = next;
    setPhase(next);
  };

  return (
    <>
      <button
        type="button"
        data-testid="background-trigger"
        onClick={() => updatePhase("open")}
      >
        Open customizer
      </button>
      {phase !== "sent" && (
        <Dialog
          open={phase === "open"}
          onOpenChange={(next) => {
            if (!next && phase === "open") updatePhase("closed");
          }}
        >
          <DialogContent
            data-self-improvement-dialog=""
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => {
              if (phaseRef.current === "sent") event.preventDefault();
            }}
          >
            <DialogTitle>Change this part of Omnyo</DialogTitle>
            {phase === "open" && (
              <PluginNewThreadComposer
                draftKey="improve-session-1"
                layout="document"
                defaultProjectId="proj_1"
                defaultEnvironment={{ type: "reuse", environmentId: "env_1" }}
                defaultProviderId="codex"
                defaultModel="gpt-5.6"
                defaultReasoningLevel="medium"
                placeholder="What should change?"
                experimental_pendingChat={{
                  onOpen: () => {
                    const focused = document.activeElement;

                    if (
                      focused instanceof HTMLElement &&
                      focused.closest("[data-self-improvement-dialog]") !== null
                    ) {
                      focused.blur();
                    }

                    onOpenSpy();
                    updatePhase("sent");
                  },
                  spawn,
                  onError: onErrorSpy,
                }}
              />
            )}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function composerPropsFor(placeholder: string): Record<string, any> {
  const match = [...mocks.promptBoxProps]
    .reverse()
    .find((props) => props.placeholder === placeholder);

  expect(match).toBeDefined();

  return match as Record<string, any>;
}

function renderHarness(options?: {
  spawn?: (request: NewThreadRequest) => Promise<ThreadResponse>;
  onOpenSpy?: () => void;
  onErrorSpy?: (error: unknown) => void;
  extraContent?: ReactNode;
}) {
  const spawn =
    options?.spawn ??
    vi.fn(async () =>
      makeThreadResponse({ id: "thr_real_1", projectId: "proj_1" }),
    );

  const onOpenSpy = options?.onOpenSpy ?? vi.fn();
  const onErrorSpy = options?.onErrorSpy ?? vi.fn();

  const view = renderWithProviders(
    <>
      <LocationProbe />
      <PendingChatsProbe />
      <DimProbe />
      <Routes>
        <Route
          path="/"
          element={
            <CustomizerDialogHarness
              spawn={spawn}
              onOpenSpy={onOpenSpy}
              onErrorSpy={onErrorSpy}
            />
          }
        />
        <Route
          path="/projects/:projectId/threads/:threadId"
          element={<ThreadRouteView />}
        />
      </Routes>
      {options?.extraContent}
    </>,
    { router: { initialEntries: ["/"] } },
  );

  return { ...view, spawn, onOpenSpy, onErrorSpy };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.promptBoxProps.length = 0;
  window.localStorage.clear();
  window.sessionStorage.clear();

  mocks.prefetchThreadOpen.mockImplementation(
    async (queryClient, threadId: string) => {
      queryClient.setQueryData(threadDetailBootstrapQueryKey(threadId), {
        id: threadId,
      });
      queryClient.setQueryData(threadTimelineQueryKey(threadId), { items: [] });
    },
  );
});

afterEach(cleanup);

describe("PluginNewThreadComposer experimental_pendingChat", () => {
  it("unmounts the dialog and opens the pending chat synchronously on send, then hands off seamlessly", async () => {
    const deferredSpawn = createDeferredPromise<ThreadResponse>();
    const deferredPrepare = createDeferredPromise<void>();
    const events: string[] = [];

    mocks.prefetchThreadOpen.mockImplementation(
      async (queryClient, threadId: string) => {
        await deferredPrepare.promise;
        queryClient.setQueryData(threadDetailBootstrapQueryKey(threadId), {
          id: threadId,
        });
        queryClient.setQueryData(threadTimelineQueryKey(threadId), {
          items: [],
        });
      },
    );

    const { queryClient, onOpenSpy, spawn } = renderHarness({
      onOpenSpy: vi.fn(() => {
        events.push("onOpen");
      }),
      spawn: vi.fn(() => {
        events.push("spawn");

        return deferredSpawn.promise;
      }),
    });

    const trigger = screen.getByTestId("background-trigger");
    trigger.focus();
    fireEvent.click(trigger);

    await waitFor(() =>
      expect(screen.getByLabelText("What should change?")).toBeTruthy(),
    );

    const dialogTextarea = screen.getByLabelText("What should change?");
    dialogTextarea.focus();

    act(() => {
      composerPropsFor("What should change?").onChange(
        "Make the footer button smaller",
        [],
      );
    });

    await waitFor(() =>
      expect(composerPropsFor("What should change?").disabled).toBe(false),
    );

    const sendButton = screen.getByRole("button", { name: "Send" });

    act(() => {
      fireEvent.click(sendButton);
    });

    expect(onOpenSpy).toHaveBeenCalledOnce();
    expect(events).toEqual(["onOpen"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("browser-dim").textContent).toBe("clear");
    expect(document.querySelector('[data-aria-hidden="true"]')).toBeNull();

    const pathname = screen.getByTestId("location-path").textContent ?? "";
    expect(pathname).toMatch(/^\/projects\/proj_1\/threads\/pending_/);
    const pendingId = pathname.split("/").at(-1)!;

    expect(getPendingChatSnapshot(pendingId)).toMatchObject({
      id: pendingId,
      projectId: "proj_1",
      status: "creating",
    });

    const pendingChats = JSON.parse(
      screen.getByTestId("pending-chats").textContent ?? "[]",
    ) as Array<{ id: string; status: string; messages: unknown[] }>;

    expect(pendingChats).toContainEqual({
      id: pendingId,
      status: "creating",
      realThreadId: null,
      messages: [
        [
          {
            type: "text",
            text: "Make the footer button smaller",
            mentions: [],
          },
        ],
      ],
    });

    expect(screen.getByText("Make the footer button smaller")).toBeTruthy();
    expect(screen.getByText("Starting...")).toBeTruthy();

    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    });
    expect(document.activeElement).not.toBe(trigger);

    expect(spawn).toHaveBeenCalledOnce();
    expect(events).toEqual(["onOpen", "spawn"]);
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "proj_1",
        providerId: "codex",
        model: "gpt-5.6",
        executionInputSources: expect.objectContaining({
          providerId: "explicit",
        }),
        input: [
          {
            type: "text",
            text: "Make the footer button smaller",
            mentions: [],
          },
        ],
      }),
    );

    await act(async () => {
      deferredSpawn.resolve(
        makeThreadResponse({ id: "thr_real_1", projectId: "proj_1" }),
      );
      await Promise.resolve();
    });

    expect(
      queryClient.getQueryData(threadQueryKey("thr_real_1")),
    ).toMatchObject({
      id: "thr_real_1",
      projectId: "proj_1",
    });
    expect(getPendingChatSnapshot(pendingId)?.realThreadId).toBe("thr_real_1");
    expect(screen.getByText("Make the footer button smaller")).toBeTruthy();

    await act(async () => {
      deferredPrepare.resolve();
    });

    await waitFor(() =>
      expect(screen.getByTestId("location-path").textContent).toBe(
        "/projects/proj_1/threads/thr_real_1",
      ),
    );
    expect(screen.getByTestId("real-thread-view").textContent).toBe(
      "thr_real_1",
    );
  });

  it("resolves pending uploads in the background while pending chat is already open", async () => {
    const uploadDeferred = createDeferredPromise<PromptDraftAttachment>();
    const spawnDeferred = createDeferredPromise<ThreadResponse>();

    mocks.uploadAttachment.mockReturnValue(uploadDeferred.promise);

    const { spawn } = renderHarness({
      spawn: vi.fn(() => spawnDeferred.promise),
    });

    fireEvent.click(screen.getByTestId("background-trigger"));

    await waitFor(() =>
      expect(screen.getByLabelText("What should change?")).toBeTruthy(),
    );

    act(() => {
      composerPropsFor("What should change?").onChange("Fix this layout", []);
      composerPropsFor("What should change?").attachments.onAttachFiles([
        new File(["screenshot"], "shot.png", { type: "image/png" }),
      ]);
    });

    await waitFor(() =>
      expect(composerPropsFor("What should change?").disabled).toBe(false),
    );

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("location-path").textContent).toMatch(
      /^\/projects\/proj_1\/threads\/pending_/,
    );
    await act(async () => {});
    expect(spawn).not.toHaveBeenCalled();

    await act(async () => {
      uploadDeferred.resolve({
        type: "localFile",
        name: "shot.png",
        path: ".omnyo/uploads/shot.png",
        mimeType: "image/png",
        sizeBytes: 10,
        hostId: "host_1",
      });
    });

    await waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.arrayContaining([
          expect.objectContaining({ type: "text", text: "Fix this layout" }),
          expect.objectContaining({
            type: "localFile",
            path: ".omnyo/uploads/shot.png",
          }),
        ]),
      }),
    );

    await act(async () => {
      spawnDeferred.resolve(
        makeThreadResponse({ id: "thr_upload_1", projectId: "proj_1" }),
      );
    });

    await waitFor(() =>
      expect(screen.getByTestId("location-path").textContent).toBe(
        "/projects/proj_1/threads/thr_upload_1",
      ),
    );
  });

  it("marks pending chat failed, recovers initial and follow-up drafts to New chat, and invokes onError", async () => {
    const deferredSpawn = createDeferredPromise<ThreadResponse>();
    const onErrorSpy = vi.fn();

    renderHarness({
      spawn: vi.fn(() => deferredSpawn.promise),
      onErrorSpy,
    });

    fireEvent.click(screen.getByTestId("background-trigger"));

    await waitFor(() =>
      expect(screen.getByLabelText("What should change?")).toBeTruthy(),
    );

    act(() => {
      composerPropsFor("What should change?").onChange("Initial request", []);
    });

    await waitFor(() =>
      expect(composerPropsFor("What should change?").disabled).toBe(false),
    );

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });

    const pendingId =
      screen.getByTestId("location-path").textContent?.split("/").at(-1) ?? "";

    expect(pendingId).toMatch(/^pending_/);

    await waitFor(() =>
      expect(composerPropsFor("Send another message…")).toBeDefined(),
    );

    act(() => {
      getPromptDraftAccessor({
        kind: "thread",
        projectId: "proj_1",
        threadId: pendingId,
      }).setTextAndMentions("Follow-up while starting", []);
    });

    const failure = new Error("spawn failed");

    await act(async () => {
      deferredSpawn.reject(failure);
    });

    await waitFor(() => expect(onErrorSpy).toHaveBeenCalledWith(failure));
    expect(getPendingChatSnapshot(pendingId)?.status).toBe("failed");

    const recoveredDraft = getPromptDraftAccessor({
      kind: "new-thread",
    }).getCurrent();

    expect(recoveredDraft.text).toContain("Initial request");
    expect(recoveredDraft.text).toContain("Follow-up while starting");
    expect(
      getPromptDraftAccessor({
        kind: "thread",
        projectId: "proj_1",
        threadId: pendingId,
      }).getCurrent().text,
    ).toBe("");
  });
});
