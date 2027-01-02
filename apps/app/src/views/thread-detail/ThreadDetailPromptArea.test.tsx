// @vitest-environment jsdom

import { ActionHistoryProvider } from "@/components/layout/ActionHistoryProvider";
import { DEFAULT_SOLO_TEAM_ME, teamMeQueryKey } from "@/lib/team";
import { threadQuestionSchema } from "@omnyo/domain";
import {
  MobileNeedsYouProvider,
  MobileNeedsYouHeaderButton,
} from "@/components/thread/mobile-needs-you";
import type { QueryClient } from "@tanstack/react-query";
import { systemAppUpdateQueryKey } from "@/hooks/queries/query-keys";
import { threadAttentionQueryKey } from "@/hooks/cache-owners/thread-attention-cache-owner";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { renderWithProviders } from "@/test/renderWithProviders";

vi.mock("./PendingThreadChat", () => ({ PendingThreadChat: () => null }));

vi.mock("./LazyThreadDetailView", () => ({
  LazyThreadDetailView: { preload: vi.fn(async () => {}) },
}));

import type {
  PendingInteraction,
  PermissionMode,
  PromptTextMention,
  ResolvedThreadExecutionOptions,
  ThreadQueuedMessage,
  ThreadTimelineActivePromptMode,
  ThreadTimelineModelFallback,
  ThreadWithRuntime,
  ThreadAttentionSnapshot,
} from "@omnyo/domain";
import {
  cleanup,
  fireEvent,
  act,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  ExistingThreadExecutionInputSources,
  TimelineWorkflowWorkRow,
  ThreadTimelineSessionOption,
  SystemAppUpdateStatus,
} from "@omnyo/server-contract";
import { createDeferredPromise } from "@omnyo/test-helpers";
import {
  makeThreadQueuedMessage as makeThreadQueuedMessageFixture,
  makeThreadWithRuntime as makeThreadWithRuntimeFixture,
  makeThreadWorkSummary,
} from "@omnyo/test-helpers/domain-fixtures";
import { useState, type ComponentProps, type ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { LazyFollowUpPromptBox } from "@/components/promptbox/LazyFollowUpPromptBox";
import { LazyQueuedMessagesList } from "@/components/promptbox/banner/LazyQueuedMessagesList";
import type { ComposerWorkingState } from "@/components/promptbox/composer-activity";
import { workflowRow } from "@/test/fixtures/thread-timeline-rows";
import type { PromptDraftAttachment } from "@omnyo/client-core";
import { OmnyoHttpError } from "@/lib/sdk";
import type { TypeaheadConfig } from "@/components/promptbox/PromptBoxInternal";
import type { PluginComposerHost } from "@/components/plugin/plugin-composer-host";
import type { ExperimentalComposerSelection } from "@omnyo/plugin-sdk";
import { setComposerTextEffect } from "@/lib/composer-text-effects";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import type { ChildThreadPendingAttention } from "@/hooks/queries/child-thread-pending-interactions";
import {
  ThreadDetailPromptArea,
  type SentMessageEditExecutionOverrides,
  type ThreadDetailSentMessageEdit,
} from "./ThreadDetailPromptArea";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  resetDecisionViewStoreForTests,
  useDecisionViewPresentation,
  useRegisterDecisionViewHost,
} from "@/components/thread/decision-view/decision-view-store";

const mocks = vi.hoisted(() => ({
  compactViewport: false,
  pendingInteractionBanners: vi.fn(),
  cancelThreadPlanMutate: vi.fn(),
  createQueuedMessageMutateAsync: vi.fn(),
  createThreadMutateAsync: vi.fn(),
  defaultExecutionOptions: null as
    | ResolvedThreadExecutionOptions
    | null
    | undefined,
  executionInputSources: {} as ExistingThreadExecutionInputSources,
  deleteQueuedMessageMutateAsync: vi.fn(),
  restoreQueuedMessageMutateAsync: vi.fn(),
  navigate: vi.fn(),
  pluginComposerHost: null as PluginComposerHost | null,
  promptDraft: {
    addAttachment: vi.fn(),
    attachments: [] as PromptDraftAttachment[],
    clearIfCurrentMatches: vi.fn(),
    getCurrent: vi.fn(),
    getExternalRevision: vi.fn(() => 0),
    mentions: [] as PromptTextMention[],
    updateAttachments: vi.fn(),
    restoreIfEmpty: vi.fn(),
    setDraft: vi.fn(),
    setTextAndMentions: vi.fn(),
    syncEditorTextAndMentions: vi.fn(),
    storageKey: "omnyo.promptbox.contents-proj_1-thr_1-3",
    subscribe: vi.fn(() => () => {}),
    text: "",
  },
  queuedMessages: [] as ThreadQueuedMessage[] | undefined,
  reorderQueuedMessageMutateAsync: vi.fn(),
  sendMessageMutateAsync: vi.fn(),
  sendQueuedMessageMutateAsync: vi.fn(),
  setQueuedMessageGroupBoundaryMutateAsync: vi.fn(),
  stopThreadMutate: vi.fn(),
  serviceTier: undefined as "default" | "fast" | undefined,
  setPermissionMode: vi.fn(),
  setReasoningLevel: vi.fn(),
  setServiceTier: vi.fn(),
  supportsServiceTier: false,
  toastError: vi.fn(),
  restoreThreadEnvironmentMutate: vi.fn(),
  unarchiveThreadMutate: vi.fn(),
  updateThreadMutate: vi.fn(),
  uploadPromptAttachmentMutateAsync: vi.fn(),
  updateQueuedMessageMutateAsync: vi.fn(),
  useThreadDefaultExecutionOptions: vi.fn(),
  useThreadCreationOptions: vi.fn(),
  useThreadPromptHistory: vi.fn(),
  useThreadQueuedMessages: vi.fn(),
}));

vi.mock(
  "@omnyo/shared-ui/hooks/use-compact-viewport",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@omnyo/shared-ui/hooks/use-compact-viewport")
    >()),
    useIsCompactViewport: () => mocks.compactViewport,
  }),
);

vi.mock("@/components/approvals/AutomationApprovals", () => ({
  AutomationApprovals: ({
    surface,
    threadId,
  }: {
    surface: string;
    threadId: string;
  }) => (
    <div data-testid="automation-approvals">
      {surface}/{threadId}
    </div>
  ),
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();

  return {
    ...actual,
    useNavigate: () => mocks.navigate,
  };
});

vi.mock("@/components/ui/app-route-anchor", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/ui/app-route-anchor")>();

  return {
    ...actual,
    useImmediateRouteNavigate: () => mocks.navigate,
  };
});

vi.mock("@/components/promptbox/FollowUpPromptBox", async () => {
  const { ComposerBannersSlot } = await vi.importActual<
    typeof import("@/components/plugin/PluginComposerBanners")
  >("@/components/plugin/PluginComposerBanners");

  const { usePromptDraftSnapshot } =
    await import("@/hooks/usePromptDraftStorage");

  function MockLiveComposerInput({
    controller,
    onChangeMessage,
  }: {
    controller: import("@/hooks/usePromptDraftStorage").PromptDraftController;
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
      draftController?: import("@/hooks/usePromptDraftStorage").PromptDraftController;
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
      activePromptMode,
      typeahead,
      attachments,
      composer,
      execution,
      executionReadOnly,
      pendingInteraction,
      mobileActionRow,
      permission,
      permissionReadOnly,
      pluginComposerHost,
      sessionOptionsControl,
      showScrollToBottomButton,
      attention,
      backgroundActivity,
      stack,
      queue = null,
      suppressPluginComposerCustomizations,
      textEffects,
    }: {
      activePromptMode?: ThreadTimelineActivePromptMode | null;
      typeahead: TypeaheadConfig;
      attachments: {
        items: readonly unknown[];
        onAttachFiles: (files: File[]) => void | Promise<void>;
      };
      composer: {
        canModifierSubmit: boolean;
        draftController?: import("@/hooks/usePromptDraftStorage").PromptDraftController;
        isFollowUpSubmitting: boolean;
        message: string;
        onChangeMessage: (message: string, mentions: []) => void;
        onEscape?: () => void;
        onModifierSubmit: () => void;
        onSubmit: () => void;
        submitLabel?: string;
        submitIcon?: string;
        submitTitle?: string;
        submitMode: { kind: string; reason?: string };
      } | null;
      execution: {
        providerRouting: { environmentId?: string; hostId?: string };
        model: {
          active?: { model: string } | null;
          onChange?: (value: string) => void;
        };
        provider: {
          selectedId: string;
          onChange?: (value: string) => void;
        };
        selection?: {
          onChange: (selection: {
            providerId: string;
            model: string;
            reasoningLevel: "medium";
          }) => void;
        };
        favoriteChips?: boolean;
        handoff?: {
          active: boolean;
          onStart: () => void;
          onExit: () => void;
        };
        reasoning: { value: string; onChange?: (value: string) => void };
        serviceTier?: { value?: string; onChange?: (value: string) => void };
        agentOptions?: {
          sections: readonly {
            id: string;
            label: string;
            selectedLabel: string;
            appliesOnNextTurn: boolean;
          }[];
          onChange: (optionId: string, value: string | boolean) => void;
        };
      };
      executionReadOnly?: boolean;
      pendingInteraction?: ReactNode;
      mobileActionRow?: ReactNode;
      permission: { value?: string; onChange?: (value: string) => void };
      permissionReadOnly?: boolean;
      pluginComposerHost?: PluginComposerHost | null;
      sessionOptionsControl?: ReactNode;
      showScrollToBottomButton?: boolean;
      attention: ReactNode;
      backgroundActivity?: ReactNode;
      stack: ReactNode;
      queue?: ReactNode;
      suppressPluginComposerCustomizations?: boolean;
      textEffects?: readonly {
        effect: { className: string };
      }[];
    }) => (
      <div data-testid="follow-up-prompt-box">
        {mobileActionRow}
        <div data-testid="prompt-stack">
          {pluginComposerHost ? (
            <ComposerBannersSlot
              view={{
                scope: pluginComposerHost.scope,
                layout: "expanded",
                draft: { text: "", isEmpty: true, attachmentCount: 0 },
                run: { isRunning: false, isSubmitting: false },
              }}
              attachedToComposer={queue}
            >
              {attention}
              {stack}
            </ComposerBannersSlot>
          ) : (
            <>
              {attention}
              {stack}
              {queue}
            </>
          )}
          {pendingInteraction}
        </div>
        <div data-testid="composer-boundary">{backgroundActivity}</div>
        <div data-testid="composer-hidden">
          {composer === null || pendingInteraction ? "true" : "false"}
        </div>
        <div data-testid="submit-mode">
          {composer?.submitMode.kind}:{composer?.submitMode.reason ?? ""}
        </div>
        <div data-testid="submit-title">
          {composer?.submitTitle ?? "Submit"}
        </div>
        <div data-testid="submit-label">{composer?.submitLabel ?? ""}</div>
        <div data-testid="follow-up-submitting">
          {composer?.isFollowUpSubmitting ? "true" : "false"}
        </div>
        <div data-testid="submit-icon">{composer?.submitIcon ?? ""}</div>
        <div data-testid="plugin-customizations-suppressed">
          {suppressPluginComposerCustomizations ? "true" : "false"}
        </div>
        <div data-testid="active-permission-mode">{activePromptMode?.mode}</div>
        <div data-testid="selected-provider">
          {execution.provider.selectedId}
        </div>
        <div data-testid="preview-environment">
          {execution.providerRouting.environmentId}
        </div>
        <div data-testid="command-suggestions">
          {typeahead.command?.suggestions
            .map((command) => command.name)
            .join(",")}
        </div>
        <div data-testid="selected-model">{execution.model.active?.model}</div>
        <div data-testid="selected-reasoning">{execution.reasoning.value}</div>
        <div data-testid="selected-service-tier">
          {execution.serviceTier?.value}
        </div>
        <div data-testid="selected-permission">{permission.value}</div>
        <div data-testid="favorite-chips">
          {execution.favoriteChips ? "true" : "false"}
        </div>
        <div data-testid="session-options-control">{sessionOptionsControl}</div>
        <div data-testid="picker-agent-options">
          {(execution.agentOptions?.sections ?? []).map((section) => (
            <button
              key={section.id}
              type="button"
              onClick={() => execution.agentOptions?.onChange(section.id, true)}
            >
              {`${section.label}: ${section.selectedLabel}${section.appliesOnNextTurn ? " (next turn)" : ""}`}
            </button>
          ))}
        </div>
        <div data-testid="execution-read-only">
          {executionReadOnly ? "true" : "false"}
        </div>
        <div data-testid="permission-read-only">
          {permissionReadOnly ? "true" : "false"}
        </div>
        <div data-testid="attachment-count">{attachments.items.length}</div>
        <div data-testid="composer-text-effect">
          {textEffects && textEffects.length > 0
            ? textEffects.map(({ effect }) => effect.className).join(",")
            : "none"}
        </div>
        <div data-testid="composer-location">
          {showScrollToBottomButton === false ? "inline" : "bottom"}
        </div>
        <div data-testid="plugin-composer-scope">
          {pluginComposerHost
            ? `${pluginComposerHost.scope.kind}:${
                pluginComposerHost.scope.kind === "queued-message"
                  ? pluginComposerHost.scope.queuedMessageId
                  : pluginComposerHost.scope.kind === "thread"
                    ? pluginComposerHost.scope.threadId
                    : (pluginComposerHost.scope.projectId ?? "null")
              }`
            : "route"}
        </div>
        {pluginComposerHost ? (
          <>
            <button
              type="button"
              onClick={() =>
                pluginComposerHost.setDraft({
                  ...pluginComposerHost.getCurrent(),
                  text: "Plugin-enhanced queued message",
                })
              }
            >
              Simulate plugin replacement
            </button>
            <button
              type="button"
              onClick={() => {
                pluginComposerHost.setDraft({
                  ...pluginComposerHost.getCurrent(),
                  text: "First plugin update",
                });
                const current = pluginComposerHost.getCurrent();
                pluginComposerHost.setDraft({
                  ...current,
                  text: `${current.text} + second plugin update`,
                });
              }}
            >
              Simulate chained plugin updates
            </button>
            <button
              type="button"
              onClick={() => {
                mocks.pluginComposerHost = pluginComposerHost;
              }}
            >
              Capture plugin host
            </button>
          </>
        ) : null}
        {composer ? (
          <>
            <MockComposerInput composer={composer} />
            <button type="button" onClick={composer.onSubmit}>
              Submit composer
            </button>
            {composer.canModifierSubmit ? (
              <button type="button" onClick={composer.onModifierSubmit}>
                Modifier submit
              </button>
            ) : null}
            {composer.onEscape ? (
              <button type="button" onClick={composer.onEscape}>
                Escape composer
              </button>
            ) : null}
            <button
              type="button"
              onClick={() =>
                void attachments.onAttachFiles([
                  new File(["queued"], "queued.txt", { type: "text/plain" }),
                ])
              }
            >
              Attach file
            </button>
          </>
        ) : null}
        {execution.selection ? (
          <button
            type="button"
            onClick={() =>
              execution.selection?.onChange({
                providerId: "codex",
                model: "gpt-5-mini",
                reasoningLevel: "medium",
              })
            }
          >
            Select same provider model
          </button>
        ) : null}
        {!executionReadOnly && execution.model.onChange ? (
          <button
            type="button"
            onClick={() => execution.model.onChange?.("gpt-5-mini")}
          >
            Select model gpt-5-mini
          </button>
        ) : null}
        {!executionReadOnly && execution.reasoning.onChange ? (
          <button
            type="button"
            onClick={() => execution.reasoning.onChange?.("high")}
          >
            Change reasoning to high
          </button>
        ) : null}
        {!executionReadOnly && execution.serviceTier?.onChange ? (
          <button
            type="button"
            onClick={() => execution.serviceTier?.onChange?.("fast")}
          >
            Change service tier to fast
          </button>
        ) : null}
        {!permissionReadOnly && permission.onChange ? (
          <button type="button" onClick={() => permission.onChange?.("full")}>
            Change permission to full
          </button>
        ) : null}
        {execution.provider.onChange ? (
          <>
            <button
              type="button"
              onClick={() => execution.provider.onChange?.("claude-code")}
            >
              Switch provider
            </button>
            <button
              type="button"
              onClick={() => execution.provider.onChange?.("codex")}
            >
              Switch provider back
            </button>
            <button
              type="button"
              onClick={() =>
                execution.selection?.onChange({
                  providerId: "claude-code",
                  model: "claude-opus-5",
                  reasoningLevel: "medium",
                })
              }
            >
              Select other provider model
            </button>
          </>
        ) : null}
        {execution.handoff ? (
          <>
            {execution.handoff.active ? (
              <button type="button" onClick={execution.handoff.onExit}>
                Exit handoff
              </button>
            ) : null}
            <button type="button" onClick={execution.handoff.onStart}>
              Start handoff
            </button>
          </>
        ) : null}
      </div>
    ),
  };
});

vi.mock(
  "@/components/promptbox/banner/QueuedMessagesList",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/promptbox/banner/QueuedMessagesList")
    >()),
    QueuedMessagesList: ({
      inlineEditor,
      queuedMessages,
      onEdit,
      onSend,
      sendAction,
      sendDisabled,
      attachedToComposer,
    }: {
      attachedToComposer?: boolean;
      inlineEditor?: { content: ReactNode; onDismiss: () => void };
      queuedMessages: readonly ThreadQueuedMessage[];
      onEdit: (request: {
        queuedMessageId: string;
        queuedMessageIndex: number;
      }) => void;
      onSend: (queuedMessageId: string) => void;
      sendAction: "send-now" | "steer-when-ready";
      sendDisabled: boolean;
    }) => (
      <div
        data-testid="queued-message-list"
        data-attached-to-composer={attachedToComposer ? "" : undefined}
        data-send-action={sendAction}
        data-send-disabled={sendDisabled ? "" : undefined}
      >
        <div data-testid="queued-message-count">{queuedMessages.length}</div>
        {queuedMessages.map((message, index) => (
          <div key={message.id} data-queue-wait-kind={message.waitingOn?.kind}>
            <button type="button" onClick={() => onSend(message.id)}>
              {sendAction === "steer-when-ready"
                ? `Steer queued message ${index + 1} when ready`
                : `Send queued message ${index + 1} now`}
            </button>
            <button
              type="button"
              onClick={() =>
                onEdit({
                  queuedMessageId: message.id,
                  queuedMessageIndex: index,
                })
              }
            >
              Edit queued message {index + 1}
            </button>
          </div>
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
  }),
);

vi.mock("@/components/promptbox/banner/ThreadPromptModeCard", () => ({
  ThreadPromptModeCard: ({
    activePromptMode,
    onExitPlanMode,
  }: {
    activePromptMode: ThreadTimelineActivePromptMode | null;
    onExitPlanMode?: () => void;
  }) =>
    activePromptMode ? (
      <div data-testid="composer-stack-item">
        Plan banner
        {onExitPlanMode ? (
          <button
            type="button"
            aria-label="Exit plan mode"
            onClick={onExitPlanMode}
          />
        ) : null}
      </div>
    ) : null,
}));

vi.mock("@/components/promptbox/banner/ThreadTodoCard", () => ({
  ThreadTodoCard: () => null,
}));

vi.mock("@/components/promptbox/banner/ThreadWorkflowCard", () => {
  const MockWorkflowCard = ({
    workflow,
    isExpanded,
    onToggle,
  }: {
    workflow: TimelineWorkflowWorkRow;
    isExpanded: boolean;
    onToggle: () => void;
  }) => (
    <button
      type="button"
      data-testid="workflow-card"
      data-expanded={isExpanded}
      onClick={onToggle}
    >
      {workflow.workflowName}
    </button>
  );

  return {
    ThreadWorkflowCard: MockWorkflowCard,
    ThreadWorkflowSummary: ({
      workflow,
    }: {
      workflow: TimelineWorkflowWorkRow;
    }) => <span data-testid="workflow-summary">{workflow.workflowName}</span>,
  };
});

vi.mock(
  "@/components/thread/pending-interactions/ThreadPendingInteractionBanner",
  () => ({
    ThreadPendingInteractionBanners: (props: {
      interactions: readonly PendingInteraction[];
      providerName?: string;
    }) => {
      mocks.pendingInteractionBanners(props);

      return <div data-testid="composer-stack-item">Pending interaction</div>;
    },
  }),
);

vi.mock("@/components/ui/app-toast", async () =>
  (await import("@/test/mocks/toast")).createAppToastMock({
    error: mocks.toastError,
  }),
);

vi.mock("@/hooks/useCommandSuggestions", () => ({
  useCommandSuggestions: ({
    providerId,
    commandScope,
  }: {
    providerId: string;
    commandScope: string;
  }) => ({
    hasMore: false,
    isError: false,
    isLoading: false,
    isLoadingMore: false,
    loadMore: vi.fn(),
    suggestions: [{ name: `${providerId}:${commandScope}` }],
    triggers: [],
  }),
}));

vi.mock("@/hooks/usePromptDraftStorage", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/usePromptDraftStorage")>();

  const { useMemo } = await import("react");

  return {
    ...actual,
    usePromptDraftController: () => mocks.promptDraft,
    usePromptDraftSnapshot: () => {
      const { text, mentions, attachments } = mocks.promptDraft;

      return useMemo(
        () => ({ text, mentions, attachments }),
        [text, mentions, attachments],
      );
    },
    usePromptDraftStructuralSnapshot: () => {
      const { text, mentions, attachments } = mocks.promptDraft;

      return useMemo(
        () =>
          actual.buildPromptDraftStructuralSnapshot(
            { text, mentions, attachments },
            0,
          ),
        [text, mentions, attachments],
      );
    },
  };
});

vi.mock("@/hooks/usePromptMentions", () => ({
  usePromptMentions: () => ({
    isError: false,
    isLoading: false,
    setQuery: vi.fn(),
    suggestions: [],
  }),
}));

vi.mock("@/hooks/useThreadCreationOptions", async () => {
  const { useState } = await import("react");

  return {
    useThreadCreationOptions: (options: {
      initialProviderId: string;
      initialPermissionMode?: PermissionMode;
    }) => {
      mocks.useThreadCreationOptions(options);

      const [selectedProviderId, setSelectedProviderId] = useState(
        options.initialProviderId,
      );

      const [explicitModel, setExplicitModel] = useState<string | null>(null);
      const isClaude = selectedProviderId === "claude-code";

      return {
        activeModel: null,
        catalogModelOptions: [],
        executionInputSources: mocks.executionInputSources,
        executionOptionsRouting: { hostId: "host_1" },
        providers: [{ id: "codex", displayName: "Codex" }],
        hasMultipleProviders: true,
        isLoadingModels: false,
        modelCatalogIsSettled: true,
        modelLoadError: null,
        modelLoadFailed: false,
        modelOptions: [],
        moreModelOptions: [],
        permissionMode: options.initialPermissionMode ?? "auto",
        permissionModeOptions: [],
        providerOptions: [
          { value: "codex", label: "Codex" },
          { value: "claude-code", label: "Claude Code" },
        ],
        reasoningLevel: "medium",
        reasoningOptions: [],
        selectedModel: explicitModel ?? (isClaude ? "claude-opus-5" : "gpt-5"),
        selectedProviderComposerActions: [],
        selectedProviderDisplayName: isClaude ? "Claude Code" : "Codex",
        selectedProviderId,
        serviceTier: mocks.serviceTier,
        serviceTierSupportByProvider: {},
        setPermissionMode: mocks.setPermissionMode,
        setReasoningLevel: mocks.setReasoningLevel,
        setProviderModelReasoning: ({
          providerId,
          model,
        }: {
          providerId: string;
          model: string;
        }) => {
          setSelectedProviderId(providerId);
          setExplicitModel(model);
        },
        setSelectedModel: setExplicitModel,
        setSelectedProviderId: (providerId: string) => {
          setSelectedProviderId(providerId);
          setExplicitModel(null);
        },
        setServiceTier: mocks.setServiceTier,
        supportsPermissionModeSelection: true,
        supportsServiceTier: mocks.supportsServiceTier,
      };
    },
  };
});

vi.mock("@/hooks/mutations/project-mutations", () => ({
  useUploadPromptAttachment: () => ({
    isPending: false,
    mutateAsync: mocks.uploadPromptAttachmentMutateAsync,
  }),
}));

vi.mock("@/hooks/mutations/thread-runtime-mutations", () => ({
  useCancelThreadPlan: () => ({
    isPending: false,
    mutate: mocks.cancelThreadPlanMutate,
  }),
  useCreateThread: () => ({
    isPending: false,
    mutateAsync: mocks.createThreadMutateAsync,
  }),
  useCreateThreadQueuedMessage: () => ({
    isPending: false,
    mutateAsync: mocks.createQueuedMessageMutateAsync,
  }),
  useDeleteThreadQueuedMessage: () => ({
    isPending: false,
    mutateAsync: mocks.deleteQueuedMessageMutateAsync,
  }),
  useRestoreThreadQueuedMessage: () => ({
    isPending: false,
    mutateAsync: mocks.restoreQueuedMessageMutateAsync,
  }),
  useReorderThreadQueuedMessage: () => ({
    isPending: false,
    mutateAsync: mocks.reorderQueuedMessageMutateAsync,
  }),
  useSetThreadQueuedMessageGroupBoundary: () => ({
    isPending: false,
    mutateAsync: mocks.setQueuedMessageGroupBoundaryMutateAsync,
  }),
  useSendThreadQueuedMessage: () => ({
    isPending: false,
    mutateAsync: mocks.sendQueuedMessageMutateAsync,
  }),
  useStopThread: () => ({
    isPending: false,
    mutate: mocks.stopThreadMutate,
    variables: null,
  }),
  useUpdateThreadQueuedMessage: () => ({
    isPending: false,
    mutateAsync: mocks.updateQueuedMessageMutateAsync,
  }),
}));

vi.mock("@/hooks/mutations/thread-state-mutations", () => ({
  useSetThreadAutoCompaction: () => ({ isPending: false, mutate: vi.fn() }),
  useRestoreThreadEnvironment: () => ({
    isPending: false,
    mutate: mocks.restoreThreadEnvironmentMutate,
    variables: null,
  }),
  useUnarchiveThread: () => ({
    isPending: false,
    mutate: mocks.unarchiveThreadMutate,
    variables: null,
  }),
  useUpdateThread: () => ({
    isPending: false,
    mutate: mocks.updateThreadMutate,
  }),
}));

vi.mock("@/hooks/queries/thread-default-execution-options-query", () => ({
  useThreadDefaultExecutionOptions: (threadId: string, options: unknown) => {
    mocks.useThreadDefaultExecutionOptions(threadId, options);

    return {
      data: mocks.defaultExecutionOptions,
      isError: false,
    };
  },
}));

vi.mock("@/hooks/queries/thread-queries", () => ({
  prefetchThreadOpen: vi.fn(async () => {}),
  orderPendingInteractions: (
    interactions: readonly PendingInteraction[] | undefined,
  ) => interactions ?? [],
  useThreadPromptHistory: (threadId: string, options: unknown) => {
    mocks.useThreadPromptHistory(threadId, options);

    return { data: [] };
  },
  useThreadQueuedMessages: (threadId: string, options: unknown) => {
    mocks.useThreadQueuedMessages(threadId, options);

    return { data: mocks.queuedMessages };
  },
}));

function makeQueuedMessage(
  overrides: Partial<ThreadQueuedMessage> = {},
): ThreadQueuedMessage {
  return makeThreadQueuedMessageFixture({
    id: "qmsg_1",
    threadId: "thr_1",
    content: [{ type: "text", text: "Already queued", mentions: [] }],
    model: "gpt-5",
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  });
}

function makeThread(
  overrides: Partial<ThreadWithRuntime> = {},
): ThreadWithRuntime {
  return makeThreadWithRuntimeFixture({
    environmentId: null,
    id: "thr_1",
    projectId: "proj_1",
    ...overrides,
  });
}

const activePlan = {
  mode: "plan",
  providerId: "codex",
  prompt: "Plan the work",
} satisfies ThreadTimelineActivePromptMode;

function makePendingInteraction(): PendingInteraction {
  return {
    id: "interaction-1",
    threadId: "thr_1",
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

interface RenderPromptAreaOptions {
  activePromptMode?: ThreadTimelineActivePromptMode | null;
  activeWorkflows?: TimelineWorkflowWorkRow[];
  modelFallback?: ThreadTimelineModelFallback | null;
  pendingInteractions?: readonly PendingInteraction[];
  childThreads?: ComponentProps<typeof ThreadDetailPromptArea>["childThreads"];
  childPendingInteractions?: readonly ChildThreadPendingAttention[];
  environmentGoneStatus?: ComponentProps<
    typeof ThreadDetailPromptArea
  >["environmentGoneStatus"];
  queuedMessageCount?: number;
  sendMessagePending?: boolean;
  sentMessageEdit?: ThreadDetailSentMessageEdit;
  sessionOptions?: readonly ThreadTimelineSessionOption[] | null;
  thread?: ComponentProps<typeof ThreadDetailPromptArea>["thread"];
  working?: ComposerWorkingState | null;
}

let testQueryClient: QueryClient;

function buildPromptAreaElement({
  activePromptMode = null,
  activeWorkflows = [],
  modelFallback = null,
  pendingInteractions = [],
  childThreads = [],
  childPendingInteractions = [],
  environmentGoneStatus = null,
  queuedMessageCount = 0,
  sendMessagePending = false,
  sentMessageEdit,
  sessionOptions = null,
  thread = makeThread(),
  working = null,
}: RenderPromptAreaOptions = {}) {
  return (
    <ActionHistoryProvider>
      <ThreadDetailPromptArea
        activeBackgroundAgentCount={0}
        activeBackgroundCommands={[]}
        activePromptMode={activePromptMode}
        activeWorkflows={activeWorkflows}
        childPendingInteractions={childPendingInteractions}
        childThreads={childThreads}
        composerFocusRequestNonce={0}
        canRestoreEnvironment={false}
        environmentGoneStatus={environmentGoneStatus}
        providerCommands={null}
        sessionOptions={sessionOptions}
        modelFallback={modelFallback}
        parentThreadSection={null}
        pendingInteractions={pendingInteractions}
        queuedMessageCount={queuedMessageCount}
        pendingTodos={null}
        projectId="proj_1"
        resolveMentionLink={() => null}
        sendMessage={{
          isPending: sendMessagePending,
          reserve: () => ({ run: (send) => send(), cancel: () => {} }),
          mutateAsync: mocks.sendMessageMutateAsync,
        }}
        sentMessageEdit={sentMessageEdit}
        steerActiveThreadOnEnter={false}
        thread={thread}
        working={working}
      />
    </ActionHistoryProvider>
  );
}

function renderPromptArea(options: RenderPromptAreaOptions = {}) {
  return renderWithProviders(buildPromptAreaElement(options), {
    queryClient: testQueryClient,
  });
}

beforeAll(async () => {
  await Promise.all([
    LazyQueuedMessagesList.preload(),
    LazyFollowUpPromptBox.preload(),
  ]);
});

beforeEach(() => {
  mocks.compactViewport = false;
  testQueryClient = createQueryClientTestHarness().queryClient;
  mocks.defaultExecutionOptions = null;
  mocks.executionInputSources = {};
  mocks.pluginComposerHost = null;
  mocks.promptDraft.text = "";
  mocks.promptDraft.mentions = [];
  mocks.promptDraft.attachments = [];
  mocks.promptDraft.getCurrent.mockImplementation(() => ({
    attachments: mocks.promptDraft.attachments,
    mentions: mocks.promptDraft.mentions,
    text: mocks.promptDraft.text,
  }));
  mocks.promptDraft.setDraft.mockImplementation(
    (draft: {
      attachments: PromptDraftAttachment[];
      mentions: PromptTextMention[];
      text: string;
    }) => {
      mocks.promptDraft.attachments = draft.attachments;
      mocks.promptDraft.mentions = draft.mentions;
      mocks.promptDraft.text = draft.text;
    },
  );
  mocks.queuedMessages = [];
  mocks.serviceTier = undefined;
  mocks.supportsServiceTier = false;
  mocks.updateQueuedMessageMutateAsync.mockImplementation(
    async ({
      input,
      queuedMessageId,
    }: {
      input: ThreadQueuedMessage["content"];
      queuedMessageId: string;
    }) =>
      makeQueuedMessage({ content: input, id: queuedMessageId, updatedAt: 2 }),
  );
  mocks.useThreadCreationOptions.mockClear();
  mocks.useThreadDefaultExecutionOptions.mockClear();
  mocks.useThreadPromptHistory.mockClear();
  mocks.useThreadQueuedMessages.mockClear();
});

afterEach(() => {
  cleanup();
  document
    .querySelectorAll("[data-sent-message-editor-test-host]")
    .forEach((element) => element.remove());
  resetPluginSlotStoreForTest();
  resetDecisionViewStoreForTests();
  vi.clearAllMocks();
});

function DecisionViewHost({
  threadId,
  interactionId,
}: {
  threadId: string;
  interactionId: string;
}) {
  useRegisterDecisionViewHost(threadId, true);

  const { minimize } = useDecisionViewPresentation(threadId, {
    key: "pi:" + interactionId,
    optional: false,
  });

  return (
    <button type="button" onClick={minimize}>
      Minimize probe
    </button>
  );
}

function renderHostedPromptArea(options: RenderPromptAreaOptions) {
  renderWithProviders(
    <>
      <DecisionViewHost
        threadId={options.thread?.id ?? "thr_1"}
        interactionId={options.pendingInteractions![0]!.id}
      />
      {buildPromptAreaElement(options)}
    </>,
    { queryClient: testQueryClient },
  );
  expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
  expect(screen.getByTestId("composer-hidden").textContent).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Minimize probe" }));
}

describe("mobile Needs you", () => {
  it("keeps provider sends blocked after dismissal and reopens the existing action", () => {
    mocks.compactViewport = true;
    renderWithProviders(
      <MobileNeedsYouProvider>
        <MobileNeedsYouHeaderButton threadId="thr_1" />
        {buildPromptAreaElement({
          pendingInteractions: [makePendingInteraction()],
        })}
      </MobileNeedsYouProvider>,
      { queryClient: testQueryClient },
    );

    expect(screen.getByText("Needs you")).toBeTruthy();
    expect(screen.queryByText("Pending interaction")).toBeNull();
    expect(screen.getByTestId("submit-mode").textContent).toContain("blocked");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Dismiss request and return to chat",
      }),
    );
    expect(screen.getByTestId("composer-hidden").textContent).toBe("false");
    expect(screen.getByTestId("submit-mode").textContent).toContain("blocked");
    expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Needs you: reopen pending request" }),
    );
    expect(mocks.pendingInteractionBanners).toHaveBeenLastCalledWith(
      expect.objectContaining({ expandFirstOnMobile: true }),
    );
  });

  it.each(["required", "optional"] as const)(
    "preserves %s native question send semantics after dismissal",
    async (mode) => {
      mocks.compactViewport = true;
      testQueryClient.setQueryData(threadAttentionQueryKey, {
        questions: [
          threadQuestionSchema.parse({
            id: "q_mobile",
            threadId: "thr_1",
            revision: 1,
            question: { prompt: "Choose a destination", mode },
            state: "open",
            answer: null,
            queuedMessageId: null,
            createdAt: 1,
            updatedAt: 1,
          }),
        ],
        callbacks: [],
      });
      renderPromptArea();
      fireEvent.click(screen.getByRole("button", { name: "Reply" }));

      const drawer = await screen.findByRole("dialog", {
        name: "Needs your answer",
      });

      expect(
        await within(drawer).findByText("Choose a destination"),
      ).toBeTruthy();
      fireEvent.click(within(drawer).getByRole("button", { name: "Minimize" }));
      expect(screen.getByTestId("composer-hidden").textContent).toBe("false");
      expect(
        screen.getByTestId("submit-mode").textContent?.startsWith("blocked"),
      ).toBe(mode === "required");
      expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
    },
  );
});

describe("Decision view hosting", () => {
  it("keeps one minimized line in the composer when the Decision view owns a blocking question", () => {
    renderHostedPromptArea({ pendingInteractions: [makePendingInteraction()] });

    const bar = screen.getByRole("region", { name: "Needs your answer" });

    expect(within(bar).getByText("Continue?")).toBeTruthy();
    expect(bar.textContent).toContain("Codex is waiting");
    expect(within(bar).getByRole("button", { name: "Review" })).toBeTruthy();
    expect(screen.queryByText("Pending interaction")).toBeNull();
    expect(screen.getByTestId("composer-hidden").textContent).toBe("false");
  });

  it("keeps one minimized line in the composer when the Decision view owns a blocking approval ahead of a question", () => {
    const approval: PendingInteraction = {
      id: "interaction-approval",
      threadId: "thr_1",
      turnId: "turn-1",
      providerId: "codex",
      providerThreadId: "provider-thread-1",
      providerRequestId: "provider-request-approval",
      status: "pending",
      statusReason: null,
      createdAt: 1,
      resolvedAt: null,
      resolution: null,
      payload: {
        kind: "approval",
        subject: {
          kind: "command",
          itemId: "item-1",
          command: "git push",
          cwd: "/repo",
          actions: [],
          sessionGrant: null,
        },
        reason: null,
        availableDecisions: ["allow_once", "deny"],
      },
    };

    renderHostedPromptArea({
      pendingInteractions: [
        approval,
        { ...makePendingInteraction(), createdAt: 2 },
      ],
    });

    const bar = screen.getByRole("region", { name: "Approval needed" });

    expect(within(bar).getByText("git push")).toBeTruthy();
    expect(bar.textContent).toContain("Codex is waiting");
    expect(within(bar).getByRole("button", { name: "Review" })).toBeTruthy();
    expect(screen.queryByText("Pending interaction")).toBeNull();
    expect(screen.getByTestId("composer-hidden").textContent).toBe("false");
  });

  it("reopens the compact inline request without replacing the composer with a drawer", () => {
    mocks.compactViewport = true;

    const approval: PendingInteraction = {
      id: "interaction-plan",
      threadId: "thr_1",
      turnId: "turn-1",
      providerId: "claude-code",
      providerThreadId: "provider-thread-1",
      providerRequestId: "provider-request-plan",
      status: "pending",
      statusReason: null,
      createdAt: 1,
      resolvedAt: null,
      resolution: null,
      payload: {
        kind: "approval",
        subject: {
          kind: "plan",
          itemId: "item-plan-1",
          plan: "# Plan",
          planFilePath: "docs/plan.md",
        },
        reason: "Review the plan before editing",
        availableDecisions: ["allow_once", "deny"],
      },
    };

    function HostedProbe() {
      useRegisterDecisionViewHost("thr_1", true);

      const presentation = useDecisionViewPresentation("thr_1", {
        key: "pi:interaction-plan",
        optional: false,
      });

      return (
        <div>
          <span data-testid="decision-expanded">
            {String(presentation.expanded)}
          </span>
          <button type="button" onClick={presentation.minimize}>
            Minimize probe
          </button>
        </div>
      );
    }

    renderWithProviders(
      <MobileNeedsYouProvider>
        <HostedProbe />
        <MobileNeedsYouHeaderButton threadId="thr_1" />
        {buildPromptAreaElement({ pendingInteractions: [approval] })}
      </MobileNeedsYouProvider>,
      { queryClient: testQueryClient },
    );

    expect(screen.getByTestId("decision-expanded").textContent).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Minimize probe" }));
    expect(screen.getByTestId("decision-expanded").textContent).toBe("false");
    expect(screen.getByText(/Review the plan before editing/u)).toBeTruthy();
    expect(screen.getByTestId("composer-hidden").textContent).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(screen.getByTestId("decision-expanded").textContent).toBe("true");
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
    expect(mocks.pendingInteractionBanners).not.toHaveBeenCalled();
  });
});

it("offers the linked question above the sender composer without blocking its own messages", () => {
  testQueryClient.setQueryData(threadAttentionQueryKey, {
    questions: [
      threadQuestionSchema.parse({
        id: "linked",
        threadId: "thr_destination",
        revision: 1,
        question: { prompt: "Choose a folder", mode: "required" },
        state: "open",
        answer: null,
        queuedMessageId: null,
        createdAt: 1,
        updatedAt: 1,
      }),
    ],
    callbacks: [],
    linkedQuestions: [
      {
        sourceThreadId: "thr_1",
        threadId: "thr_destination",
        title: "Other chat",
        projectId: "proj_1",
        requestId: "request",
        kind: "native",
        questionId: "linked",
        revision: 1,
      },
    ],
  } satisfies ThreadAttentionSnapshot);
  renderPromptArea();
  const card = screen.getByTestId("linked-native-question");
  expect(within(card).getByText("Choose a folder")).toBeTruthy();
  expect(within(card).queryByRole("button", { name: /Stop/u })).toBeNull();
  expect(screen.getByTestId("composer-hidden").textContent).toBe("false");
  expect(screen.getByTestId("submit-mode").textContent).not.toContain(
    "pending-interaction",
  );
});

it("shows incoming waiting chats without a question or outgoing wait", () => {
  const attention: ThreadAttentionSnapshot = {
    questions: [],
    callbacks: [
      {
        id: "wait_delivery",
        threadId: "thr_delivery",
        sourceThreadId: "thr_1",
        sourceTitle: "Review changes",
        reason: "Finish delivery after this review progresses",
        createdAt: 1,
        afterSeq: 1,
        matchText: "review-finished",
        sourceState: "working",
      },
    ],
  };

  testQueryClient.setQueryData(threadAttentionQueryKey, attention);

  renderPromptArea();

  const waiting = screen.getByRole("region", {
    name: "Waiting on this chat",
  });

  expect(
    within(waiting).getByText("Finish delivery after this review progresses"),
  ).toBeTruthy();
  expect(
    within(waiting).getByRole("button", { name: "Open waiting chat" }),
  ).toBeTruthy();
  expect(screen.getByTestId("composer-hidden").textContent).toBe("false");
});

it.each(["removed", "removing", "cleanup-failed"] as const)(
  "hides execution for a %s machine even when the environment still exists",
  (status) => {
    renderPromptArea({
      environmentGoneStatus: status,
      thread: makeThread({ environmentId: "env_retained" }),
    });
    expect(screen.getByTestId("composer-hidden").textContent).toBe("true");
  },
);

describe("agent session options", () => {
  const modeOption: ThreadTimelineSessionOption = {
    type: "select",
    id: "mode",
    label: "Mode",
    description: null,
    category: "mode",
    value: "agent",
    pendingValue: null,
    values: [
      { id: "agent", label: "Agent", description: null, group: null },
      { id: "plan", label: "Plan", description: null, group: null },
    ],
  };

  it("offers no agent options menu for a thread whose agent reports none", () => {
    renderPromptArea();

    expect(screen.queryByRole("button", { name: "Agent options" })).toBeNull();
  });

  it("saves a choice on the thread and shows it at once, then returns to the agent's value if the save fails", async () => {
    renderPromptArea({ sessionOptions: [modeOption] });
    const trigger = () => screen.getByRole("button", { name: "Agent options" });
    expect(trigger().textContent).toContain("Agent");

    fireEvent.keyDown(trigger(), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Plan" }));

    expect(mocks.updateThreadMutate).toHaveBeenCalledWith(
      { id: "thr_1", sessionOptions: { mode: "plan" } },
      expect.objectContaining({ onError: expect.any(Function) }),
    );
    await waitFor(() => expect(trigger().textContent).toContain("Plan"));

    const [, callbacks] = mocks.updateThreadMutate.mock.calls.at(-1) as [
      unknown,
      { onError: () => void },
    ];

    act(() => callbacks.onError());
    await waitFor(() => expect(trigger().textContent).toContain("Agent"));
  });

  it("keeps the mode in the footer and moves every other option into the model picker", async () => {
    renderPromptArea({
      sessionOptions: [
        modeOption,
        {
          type: "boolean",
          id: "web",
          label: "Web search",
          description: null,
          category: null,
          value: false,
          pendingValue: null,
        },
      ],
    });

    fireEvent.keyDown(screen.getByRole("button", { name: "Agent options" }), {
      key: "Enter",
    });
    await screen.findByRole("menuitem", { name: "Plan" });
    expect(screen.queryByRole("menuitem", { name: "On" })).toBeNull();

    const pickerOption = () =>
      within(screen.getByTestId("picker-agent-options")).getByRole("button", {
        hidden: true,
      });

    expect(pickerOption().textContent).toBe("Web search: Off");
    fireEvent.click(pickerOption());

    expect(mocks.updateThreadMutate).toHaveBeenCalledWith(
      { id: "thr_1", sessionOptions: { web: true } },
      expect.objectContaining({ onError: expect.any(Function) }),
    );
    await waitFor(() =>
      expect(pickerOption().textContent).toBe("Web search: On (next turn)"),
    );
  });

  it("shows no footer menu when the agent reports only picker options", () => {
    renderPromptArea({
      sessionOptions: [
        {
          type: "boolean",
          id: "web",
          label: "Web search",
          description: null,
          category: null,
          value: true,
          pendingValue: null,
        },
      ],
    });

    expect(screen.queryByRole("button", { name: "Agent options" })).toBeNull();
    expect(screen.getByTestId("picker-agent-options").textContent).toBe(
      "Web search: On",
    );
  });
});

describe("ThreadDetailPromptArea", () => {
  it.each([false, true])(
    "keeps a machine request reachable above the editable composer (compact %s)",
    async (compact) => {
      mocks.compactViewport = compact;
      testQueryClient.setQueryData(teamMeQueryKey(), DEFAULT_SOLO_TEAM_ME);
      const originalFetch = globalThis.fetch;

      vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).includes("/api/v1/machine-access")
          ? Promise.resolve(
              Response.json({
                requests: [
                  {
                    id: "request_1",
                    sourceHostId: "host_a",
                    sourceName: "Laptop",
                    targetHostId: "host_b",
                    targetName: "Builder",
                    threadId: "thr_1",
                    threadTitle: "Check status",
                    projectId: "proj_1",
                    projectName: "Build",
                    automationId: null,
                    capability: "read",
                    detail: "/build/status.txt",
                    createdAt: Date.now(),
                    expiresAt: Date.now() + 120_000,
                  },
                ],
                grants: [],
                audit: [],
                automations: [],
              }),
            )
          : originalFetch(input, init),
      );
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      renderPromptArea();

      const request = await screen.findByRole("region", {
        name: "Machine access requested",
      });

      expect(screen.getByTestId("prompt-stack").contains(request)).toBe(false);
      expect(within(request).getByText("/build/status.txt")).toBeDefined();
      expect(
        within(request).getByRole("button", { name: "Deny" }),
      ).toBeDefined();
      expect(
        screen.getAllByRole("button", { name: "Allow this chat" }),
      ).toHaveLength(1);
      expect(screen.getByTestId("composer-hidden").textContent).toBe("false");
    },
  );

  it("preserves plugin submission data through a follow-up composer", async () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.promptDraft.text = "Keep this follow-up queued";
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );

    const pluginSubmission = {
      pluginId: "drafts",
      data: { kind: "draft" } as const,
    };

    await act(async () => {
      await mocks.pluginComposerHost?.submit?.(
        { experimental_data: pluginSubmission.data },
        pluginSubmission,
      );
    });

    expect(mocks.sendMessageMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        executionInputSources: {},
        id: "thr_1",
        pluginSubmission,
      }),
    );
  });

  it("tells the send that a plugin expects to hold its submission", async () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.promptDraft.text = "Save this as a draft";
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );

    const pluginSubmission = {
      pluginId: "drafts",
      data: { kind: "draft" } as const,
    };

    await act(async () => {
      await mocks.pluginComposerHost?.submit?.(
        {
          experimental_data: pluginSubmission.data,
          experimental_expectHeld: { reason: "Draft" },
        },
        pluginSubmission,
      );
    });

    expect(mocks.sendMessageMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginSubmission,
        expectedPluginWait: {
          kind: "plugin",
          pluginId: "drafts",
          reason: "Draft",
        },
      }),
    );
  });

  it("refuses a held hint without plugin data before sending anything", async () => {
    mocks.promptDraft.text = "Save this as a draft";
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );

    await expect(
      mocks.pluginComposerHost?.submit?.(
        {
          sendAt: Date.now() + 60_000,
          experimental_expectHeld: { reason: "Draft" },
        },
        undefined,
      ),
    ).rejects.toThrow("experimental_expectHeld needs experimental_data");
    expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
  });

  it("accepts the next message while the previous send is still in flight", () => {
    renderPromptArea({ sendMessagePending: true });

    expect(screen.getByTestId("follow-up-submitting").textContent).toBe(
      "false",
    );
  });

  it("keeps a paused send flush in the dock until the inline queue editor opens", async () => {
    const outbox =
      await import("@/components/promptbox/banner/WaitingToSendCard");

    const waiting = vi
      .spyOn(outbox, "useWaitingToSendEntries")
      .mockReturnValue([
        {
          schema: 1,
          storeId: "store-test",
          submissionId: "sub_00000000000000000000000000000001",
          sequence: 1,
          createdAt: 1,
          action: {
            kind: "thread-message",
            projectId: "proj_1",
            target: { threadId: "thr_1" },
            message: {
              input: [{ type: "text", text: "Follow up", mentions: [] }],
            },
          },
          attachments: [],
          state: {
            kind: "paused",
            code: "thread_not_found",
            message: "Thread unavailable",
          },
        },
      ]);

    try {
      const { rerender } = renderPromptArea();

      const card = screen.getByRole("region", {
        name: "Messages waiting to send",
      });

      expect(card.hasAttribute("data-composer-queue-section")).toBe(true);
      mocks.queuedMessages = [makeQueuedMessage()];
      rerender(buildPromptAreaElement({ queuedMessageCount: 1 }));
      expect(card.hasAttribute("data-composer-queue-section")).toBe(true);
      fireEvent.click(
        screen.getByRole("button", { name: "Edit queued message 1" }),
      );
      expect(screen.getByTestId("inline-queued-message-editor")).toBeTruthy();
      expect(
        screen.getByRole("region", { name: "Messages waiting to send" }),
      ).toBe(card);
      expect(card.hasAttribute("data-composer-queue-section")).toBe(false);
    } finally {
      waiting.mockRestore();
    }
  });

  it("shows queued work while its message details are loading", () => {
    mocks.queuedMessages = undefined;

    renderPromptArea({ queuedMessageCount: 3 });

    screen.getByRole("status", { name: "Loading queued messages" });
    expect(screen.getByLabelText("Queued messages").textContent).toBe("+2");
  });

  it("keeps sent-message edit submission out of the normal send path", async () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.promptDraft.text = "Untouched follow-up draft";
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    const updateDraft = vi.fn();
    const hostElement = document.createElement("div");
    hostElement.dataset.sentMessageEditorTestHost = "";
    document.body.append(hostElement);

    renderPromptArea({
      sentMessageEdit: {
        draft: {
          text: "Edited request",
          mentions: [],
          attachments: [],
        },
        hostElement,
        isSubmitting: false,
        operationId: "edit-operation-1",
        onCancel,
        onSubmit,
        updateDraft,
      },
    });

    const inlineEditor = within(hostElement);
    const editingLabel = inlineEditor.getByText("Editing message");

    const editingFrame = editingLabel.closest(
      '[data-inline-message-editor-frame="cap"]',
    );

    expect(editingFrame).not.toBeNull();
    expect((await inlineEditor.findByTestId("submit-title")).textContent).toBe(
      "Submit edit (Enter)",
    );
    expect(
      inlineEditor.getByTestId("plugin-customizations-suppressed").textContent,
    ).toBe("true");
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Capture plugin host" }),
    );
    expect(mocks.pluginComposerHost?.getSelection?.()).toEqual({
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "auto",
    });
    expect(
      (
        inlineEditor.getByRole("textbox", {
          name: "Composer message",
        }) as HTMLInputElement
      ).value,
    ).toBe("Edited request");

    const bottomComposer = screen
      .getAllByTestId("follow-up-prompt-box")
      .find((element) => !hostElement.contains(element));

    expect(bottomComposer).toBeDefined();
    expect(
      (
        within(bottomComposer!).getByRole("textbox", {
          name: "Composer message",
        }) as HTMLInputElement
      ).value,
    ).toBe("Untouched follow-up draft");
    fireEvent.click(
      inlineEditor.getByRole("button", {
        name: "Simulate plugin replacement",
      }),
    );
    expect(updateDraft).toHaveBeenCalledTimes(1);
    expect(mocks.promptDraft.setDraft).not.toHaveBeenCalled();

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );

    expect(onSubmit).toHaveBeenCalledWith({
      execution: {
        model: "gpt-5",
        permissionMode: "auto",
        reasoningLevel: "medium",
        serviceTier: undefined,
        supportsServiceTier: false,
        executionInputSources: {},
      },
      input: [{ type: "text", text: "Edited request", mentions: [] }],
    });
    expect(mocks.promptDraft.clearIfCurrentMatches).not.toHaveBeenCalled();
    expect(mocks.createQueuedMessageMutateAsync).not.toHaveBeenCalled();

    fireEvent.click(
      inlineEditor.getByRole("button", {
        name: "Stop editing sent message",
      }),
    );
    expect(onCancel).toHaveBeenCalledTimes(1);

    expect(
      within(bottomComposer!).queryByRole("button", {
        name: "Escape composer",
      }),
    ).toBeNull();
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Escape composer" }),
    );
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("allows a staged sent-message edit while another message is queued", () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.queuedMessages = [makeQueuedMessage()];
    const hostElement = document.createElement("div");
    hostElement.dataset.sentMessageEditorTestHost = "";
    document.body.append(hostElement);
    const onSubmit = vi.fn();

    renderPromptArea({
      sentMessageEdit: {
        draft: { text: "Edited request", mentions: [], attachments: [] },
        hostElement,
        isSubmitting: false,
        operationId: "edit-operation-1",
        onCancel: vi.fn(),
        onSubmit,
        updateDraft: vi.fn(),
      },
    });

    const inlineEditor = within(hostElement);
    expect(inlineEditor.getByTestId("submit-mode").textContent).toBe("ready:");
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it.each(["active", "stopping"] as const)(
    "submits a sent-message edit while the thread is %s",
    (status) => {
      const hostElement = document.createElement("div");
      hostElement.dataset.sentMessageEditorTestHost = "";
      document.body.append(hostElement);
      const onSubmit = vi.fn();

      renderPromptArea({
        thread: makeThread({
          runtime: { displayStatus: status },
          status,
        }),
        sentMessageEdit: {
          draft: { text: "Edited request", mentions: [], attachments: [] },
          hostElement,
          isSubmitting: false,
          operationId: "edit-operation-1",
          onCancel: vi.fn(),
          onSubmit,
          updateDraft: vi.fn(),
        },
      });

      fireEvent.click(
        within(hostElement).getByRole("button", { name: "Submit composer" }),
      );

      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          input: [{ type: "text", text: "Edited request", mentions: [] }],
        }),
      );
      expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
    },
  );

  it("allows changing thinking effort, model, speed, and permission during a sent-message edit without mutating the bottom composer", () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.supportsServiceTier = true;
    mocks.serviceTier = "default";

    const hostElement = document.createElement("div");
    hostElement.dataset.sentMessageEditorTestHost = "";
    document.body.append(hostElement);

    const onSubmit = vi.fn();
    const onCancel = vi.fn();

    function StatefulSentMessageEditHarness() {
      const [execution, setExecution] =
        useState<SentMessageEditExecutionOverrides>({});

      return buildPromptAreaElement({
        sentMessageEdit: {
          draft: { text: "Edited request", mentions: [], attachments: [] },
          execution,
          hostElement,
          isSubmitting: false,
          operationId: "edit-operation-effort",
          onCancel,
          onSubmit,
          updateDraft: vi.fn(),
          updateExecution: (update) => setExecution(update),
        },
      });
    }

    renderWithProviders(<StatefulSentMessageEditHarness />, {
      queryClient: testQueryClient,
    });

    const inlineEditor = within(hostElement);

    const bottomComposer = within(
      screen
        .getAllByTestId("follow-up-prompt-box")
        .find((element) => !hostElement.contains(element))!,
    );

    expect(inlineEditor.getByTestId("execution-read-only").textContent).toBe(
      "false",
    );
    expect(inlineEditor.getByTestId("permission-read-only").textContent).toBe(
      "false",
    );

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Change reasoning to high" }),
    );
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Select model gpt-5-mini" }),
    );
    fireEvent.click(
      inlineEditor.getByRole("button", {
        name: "Change service tier to fast",
      }),
    );
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Change permission to full" }),
    );

    expect(inlineEditor.getByTestId("selected-model").textContent).toBe(
      "gpt-5-mini",
    );
    expect(inlineEditor.getByTestId("selected-reasoning").textContent).toBe(
      "high",
    );
    expect(inlineEditor.getByTestId("selected-service-tier").textContent).toBe(
      "fast",
    );
    expect(inlineEditor.getByTestId("selected-permission").textContent).toBe(
      "full",
    );

    expect(bottomComposer.getByTestId("selected-model").textContent).toBe(
      "gpt-5",
    );
    expect(bottomComposer.getByTestId("selected-reasoning").textContent).toBe(
      "medium",
    );
    expect(
      bottomComposer.getByTestId("selected-service-tier").textContent,
    ).toBe("default");
    expect(bottomComposer.getByTestId("selected-permission").textContent).toBe(
      "auto",
    );

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Capture plugin host" }),
    );
    expect(mocks.pluginComposerHost?.getSelection?.()).toEqual({
      providerId: "codex",
      model: "gpt-5-mini",
      reasoningLevel: "high",
      serviceTier: "fast",
      permissionMode: "full",
    });

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );
    expect(onSubmit).toHaveBeenCalledWith({
      execution: {
        model: "gpt-5-mini",
        permissionMode: "full",
        reasoningLevel: "high",
        serviceTier: "fast",
        supportsServiceTier: true,
        executionInputSources: {
          model: "explicit",
          reasoningLevel: "explicit",
          permissionMode: "explicit",
          serviceTier: "explicit",
        },
      },
      input: [{ type: "text", text: "Edited request", mentions: [] }],
    });

    fireEvent.click(
      inlineEditor.getByRole("button", {
        name: "Stop editing sent message",
      }),
    );
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(mocks.setReasoningLevel).not.toHaveBeenCalled();
    expect(mocks.setServiceTier).not.toHaveBeenCalled();
    expect(mocks.setPermissionMode).not.toHaveBeenCalled();
  });

  it("allows changing thinking effort on a non-handoff queued-message inline edit and saves it", async () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.queuedMessages = [
      makeQueuedMessage({
        model: "gpt-5",
        permissionMode: "auto",
        reasoningLevel: "medium",
        serviceTier: "default",
      }),
    ];

    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    const inlineHost = screen.getByTestId("inline-queued-message-editor");
    const inlineEditor = within(inlineHost);

    expect(inlineEditor.getByTestId("execution-read-only").textContent).toBe(
      "false",
    );
    expect(inlineEditor.getByTestId("permission-read-only").textContent).toBe(
      "false",
    );

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Change reasoning to high" }),
    );
    expect(inlineEditor.getByTestId("selected-reasoning").textContent).toBe(
      "high",
    );
    expect(
      screen
        .getAllByTestId("selected-reasoning")
        .filter((element) => !inlineHost.contains(element))
        .map((element) => element.textContent),
    ).toEqual(["medium"]);

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );
    await waitFor(() =>
      expect(mocks.updateQueuedMessageMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "thr_1",
          queuedMessageId: "qmsg_1",
          model: "gpt-5",
          permissionMode: "auto",
          reasoningLevel: "high",
          serviceTier: "default",
        }),
      ),
    );
    expect(mocks.setReasoningLevel).not.toHaveBeenCalled();
  });

  it("keeps the queued drawer adjacent to the bottom composer", () => {
    mocks.queuedMessages = [makeQueuedMessage()];

    renderPromptArea();

    const stack = screen.getByTestId("prompt-stack");
    const queue = screen.getByTestId("queued-message-list");
    const composer = screen.getByTestId("composer-boundary");
    expect(stack.lastElementChild?.contains(queue)).toBe(true);
    expect(queue.nextElementSibling).toBeNull();
    expect(stack.nextElementSibling).toBe(composer);
    expect(queue.dataset.attachedToComposer).toBe("");
  });

  it("sends a fresh owner message directly to an idle interactive-only chat after Stop", async () => {
    const staging = await import("@/lib/send-outbox/stage-timeline-follow-up");

    const stage = vi
      .spyOn(staging, "stageTimelineFollowUp")
      .mockResolvedValue(true);

    try {
      mocks.defaultExecutionOptions = {
        model: "gpt-5",
        permissionMode: "auto",
        reasoningLevel: "medium",
        serviceTier: "default",
        source: "client/turn/requested",
      };
      mocks.promptDraft.text = "continue";
      mocks.promptDraft.clearIfCurrentMatches.mockReturnValueOnce(true);
      renderPromptArea({
        thread: {
          ...makeThread({ status: "idle", runtime: { displayStatus: "idle" } }),
          work: makeThreadWorkSummary({ interactiveOnly: true }),
        },
      });
      fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));
      await waitFor(() =>
        expect(mocks.sendMessageMutateAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            id: "thr_1",
            input: [expect.objectContaining({ text: "continue" })],
          }),
        ),
      );
      expect(stage).not.toHaveBeenCalled();
    } finally {
      stage.mockRestore();
    }
  });

  it("shows Send now for the saved follow-up hidden by an idle manual stop", async () => {
    mocks.queuedMessages = [
      makeQueuedMessage({
        waitingOn: { kind: "thread-busy" },
        content: [
          {
            type: "text",
            text: "Finish the plan",
            mentions: [],
            submissionId: "sub_follow_up",
          },
        ],
      }),
    ];
    renderPromptArea({
      queuedMessageCount: 1,
      thread: {
        ...makeThread({ status: "idle", runtime: { displayStatus: "idle" } }),
        work: makeThreadWorkSummary({
          primary: {
            label: "blocked",
            reason: { code: "queue-paused", text: "Queue paused after Stop." },
          },
        }),
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Send queued message 1 now" }),
    );
    await waitFor(() =>
      expect(mocks.sendQueuedMessageMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ id: "thr_1", queuedMessageId: "qmsg_1" }),
      ),
    );
  });

  it("sends the next queued message with the modifier shortcut after a stopped thread becomes idle", async () => {
    mocks.queuedMessages = [makeQueuedMessage()];

    renderPromptArea({
      thread: makeThread({
        runtime: {
          displayStatus: "idle",
        },
        status: "idle",
      }),
    });

    expect(screen.getByTestId("submit-mode").textContent).toBe("ready:");
    fireEvent.click(screen.getByRole("button", { name: "Modifier submit" }));

    await waitFor(() => {
      expect(mocks.sendQueuedMessageMutateAsync).toHaveBeenCalledWith({
        id: "thr_1",
        mode: "steer",
        queuedMessageId: "qmsg_1",
      });
    });
  });

  it("steers a queued row once a provisioning thread is ready", async () => {
    mocks.queuedMessages = [
      makeQueuedMessage({ waitingOn: { kind: "provisioning" } }),
    ];

    renderPromptArea({
      thread: makeThread({
        runtime: {
          displayStatus: "provisioning",
        },
        status: "starting",
      }),
    });

    const queue = screen.getByTestId("queued-message-list");
    expect(queue.dataset.sendAction).toBe("steer-when-ready");
    expect(queue.dataset.sendDisabled).toBeUndefined();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Steer queued message 1 when ready",
      }),
    );

    await waitFor(() => {
      expect(mocks.sendQueuedMessageMutateAsync).toHaveBeenCalledWith({
        id: "thr_1",
        mode: "steer",
        queuedMessageId: "qmsg_1",
      });
    });
  });

  it("projects live update admission without replacing the stored plugin hold", async () => {
    const consoleError = vi.spyOn(console, "error");
    onTestFinished(() => consoleError.mockRestore());

    const held = makeQueuedMessage({
      waitingOn: { kind: "plugin", pluginId: "drafts", reason: "Draft" },
    });

    const updateStatus: SystemAppUpdateStatus = {
      activity: { phase: "idle" },
      available: null,
      blocked: null,
      current: { commit: null, version: "0.0.1" },
      installsWhenIdle: false,
      lastResult: null,
      newTurnsPausedForUpdate: false,
      runningThreadCount: 0,
      support: { kind: "supported", mode: "source" },
    };

    mocks.queuedMessages = [held];
    testQueryClient.setQueryData(systemAppUpdateQueryKey(), updateStatus);

    const { container } = renderPromptArea({
      thread: makeThread({
        status: "idle",
        runtime: { displayStatus: "idle" },
      }),
    });

    expect(
      container.querySelector('[data-queue-wait-kind="plugin"]'),
    ).not.toBeNull();
    act(() =>
      testQueryClient.setQueryData(systemAppUpdateQueryKey(), {
        ...updateStatus,
        newTurnsPausedForUpdate: true,
      }),
    );
    await waitFor(() =>
      expect(
        container.querySelector('[data-queue-wait-kind="server-update"]'),
      ).not.toBeNull(),
    );
    expect(held.waitingOn).toEqual({
      kind: "plugin",
      pluginId: "drafts",
      reason: "Draft",
    });
    act(() =>
      testQueryClient.setQueryData(systemAppUpdateQueryKey(), updateStatus),
    );
    await waitFor(() =>
      expect(
        container.querySelector('[data-queue-wait-kind="plugin"]'),
      ).not.toBeNull(),
    );
    expect(consoleError).not.toHaveBeenCalledWith(
      expect.stringContaining("No queryFn was passed"),
    );
  });

  it("uses the real thread cache keys immediately", () => {
    mocks.queuedMessages = [makeQueuedMessage()];

    renderPromptArea();

    expect(mocks.useThreadDefaultExecutionOptions).toHaveBeenCalledWith(
      "thr_1",
      expect.objectContaining({ enabled: true }),
    );
    expect(mocks.useThreadPromptHistory).toHaveBeenCalledWith(
      "thr_1",
      expect.objectContaining({ enabled: true }),
    );
    expect(mocks.useThreadQueuedMessages).toHaveBeenCalledWith(
      "thr_1",
      expect.objectContaining({ enabled: true }),
    );
    expect(mocks.useThreadCreationOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: true,
        environmentId: undefined,
        scope: "component-local",
      }),
    );
    expect(screen.getByTestId("queued-message-count").textContent).toBe("1");
  });

  it("binds the normal plugin composer host to the rendered pane thread", () => {
    renderPromptArea({ thread: makeThread({ id: "thr_nonfocused" }) });

    expect(screen.getByTestId("plugin-composer-scope").textContent).toBe(
      "thread:thr_nonfocused",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Simulate plugin replacement" }),
    );
    expect(mocks.promptDraft.setDraft).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Plugin-enhanced queued message" }),
    );
  });

  it("updates an inline-edited queue item without touching the bottom draft", async () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.promptDraft.text = "Keep this bottom draft";
    mocks.queuedMessages = [makeQueuedMessage()];

    renderPromptArea();
    expect(screen.getByTestId("composer-location").textContent).toBe("bottom");
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    const inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );

    expect(screen.getByTestId("queued-message-count").textContent).toBe("1");
    expect(
      (
        inlineEditor.getByRole("textbox", {
          name: "Composer message",
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("Already queued");

    const bottomComposer = screen
      .getAllByRole("textbox", { name: "Composer message" })
      .find(
        (element) =>
          element.closest('[data-testid="inline-queued-message-editor"]') ===
          null,
      ) as HTMLInputElement;

    expect(bottomComposer.value).toBe("Keep this bottom draft");
    fireEvent.change(bottomComposer, {
      target: { value: "Still-usable bottom draft" },
    });
    expect(mocks.promptDraft.setTextAndMentions).toHaveBeenCalledWith(
      "Still-usable bottom draft",
      [],
    );
    fireEvent.change(
      inlineEditor.getByRole("textbox", { name: "Composer message" }),
      { target: { value: "Edited queued message" } },
    );
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );

    await waitFor(() => {
      expect(mocks.updateQueuedMessageMutateAsync).toHaveBeenCalledWith({
        expectedUpdatedAt: 1,
        id: "thr_1",
        input: [{ type: "text", text: "Edited queued message", mentions: [] }],
        queuedMessageId: "qmsg_1",
      });
    });
    expect(mocks.deleteQueuedMessageMutateAsync).not.toHaveBeenCalled();
    expect(mocks.promptDraft.setDraft).not.toHaveBeenCalled();
    expect(mocks.promptDraft.text).toBe("Keep this bottom draft");
    await waitFor(() => {
      expect(
        (
          screen.getByRole("textbox", {
            name: "Composer message",
          }) as HTMLTextAreaElement
        ).value,
      ).toBe("Keep this bottom draft");
    });
    expect(screen.getByTestId("composer-location").textContent).toBe("bottom");
  });

  it("exposes the inline queued draft to plugins without dropping attachments", async () => {
    mocks.queuedMessages = [
      makeQueuedMessage({
        content: [
          { type: "text", text: "Already queued", mentions: [] },
          {
            type: "localFile",
            path: "uploads/queued-spec.md",
            name: "queued-spec.md",
            sizeBytes: 42,
          },
        ],
      }),
    ];

    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    const inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );

    expect(inlineEditor.getByTestId("plugin-composer-scope").textContent).toBe(
      "queued-message:qmsg_1",
    );
    expect(inlineEditor.getByTestId("attachment-count").textContent).toBe("1");

    fireEvent.click(
      inlineEditor.getByRole("button", {
        name: "Simulate plugin replacement",
      }),
    );
    expect(
      (
        inlineEditor.getByRole("textbox", {
          name: "Composer message",
        }) as HTMLInputElement
      ).value,
    ).toBe("Plugin-enhanced queued message");
    expect(inlineEditor.getByTestId("attachment-count").textContent).toBe("1");

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );
    await waitFor(() => {
      expect(mocks.updateQueuedMessageMutateAsync).toHaveBeenCalledWith({
        expectedUpdatedAt: 1,
        id: "thr_1",
        input: [
          {
            mentions: [],
            text: "Plugin-enhanced queued message",
            type: "text",
          },
          {
            name: "queued-spec.md",
            path: "uploads/queued-spec.md",
            sizeBytes: 42,
            type: "localFile",
          },
        ],
        queuedMessageId: "qmsg_1",
      });
    });
  });

  it("keeps back-to-back plugin updates in the active queued draft", () => {
    mocks.queuedMessages = [makeQueuedMessage()];

    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    const inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );

    fireEvent.click(
      inlineEditor.getByRole("button", {
        name: "Simulate chained plugin updates",
      }),
    );

    expect(
      (
        inlineEditor.getByRole("textbox", {
          name: "Composer message",
        }) as HTMLInputElement
      ).value,
    ).toBe("First plugin update + second plugin update");
  });

  it("renders text effects only for the active queued edit session", () => {
    mocks.queuedMessages = [
      makeQueuedMessage({ id: "qmsg_1" }),
      makeQueuedMessage({ id: "qmsg_2" }),
    ];

    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    let inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Capture plugin host" }),
    );
    const firstHost = mocks.pluginComposerHost!;
    act(() => {
      setComposerTextEffect(firstHost.textEffectKey, "composer-effect-test", {
        className: "queued-test-effect",
      });
    });
    expect(inlineEditor.getByTestId("composer-text-effect").textContent).toBe(
      "queued-test-effect",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 2" }),
    );
    inlineEditor = within(screen.getByTestId("inline-queued-message-editor"));
    expect(inlineEditor.getByTestId("composer-text-effect").textContent).toBe(
      "none",
    );
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Capture plugin host" }),
    );
    const secondHost = mocks.pluginComposerHost!;
    expect(secondHost.textEffectKey).not.toBe(firstHost.textEffectKey);

    act(() => {
      setComposerTextEffect(firstHost.textEffectKey, "composer-effect-test", {
        className: "stale-queued-test-effect",
      });
    });
    expect(inlineEditor.getByTestId("composer-text-effect").textContent).toBe(
      "none",
    );
    act(() => {
      setComposerTextEffect(secondHost.textEffectKey, "composer-effect-test", {
        className: "queued-test-effect",
      });
    });
    expect(inlineEditor.getByTestId("composer-text-effect").textContent).toBe(
      "queued-test-effect",
    );

    act(() => {
      setComposerTextEffect(
        firstHost.textEffectKey,
        "composer-effect-test",
        null,
      );
      setComposerTextEffect(
        secondHost.textEffectKey,
        "composer-effect-test",
        null,
      );
    });
  });

  it("ignores a stale plugin write after the queued edit changes", () => {
    mocks.queuedMessages = [
      makeQueuedMessage({
        id: "qmsg_1",
        content: [{ type: "text", text: "First queued draft", mentions: [] }],
      }),
      makeQueuedMessage({
        id: "qmsg_2",
        content: [{ type: "text", text: "Second queued draft", mentions: [] }],
      }),
    ];

    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    let inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Capture plugin host" }),
    );
    const staleHost = mocks.pluginComposerHost;
    expect(staleHost?.scope).toMatchObject({
      kind: "queued-message",
      queuedMessageId: "qmsg_1",
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 2" }),
    );
    inlineEditor = within(screen.getByTestId("inline-queued-message-editor"));
    expect(inlineEditor.getByTestId("plugin-composer-scope").textContent).toBe(
      "queued-message:qmsg_2",
    );

    act(() => {
      staleHost?.setDraft({
        ...staleHost.getCurrent(),
        text: "Late plugin replacement",
      });
    });
    expect(
      (
        inlineEditor.getByRole("textbox", {
          name: "Composer message",
        }) as HTMLInputElement
      ).value,
    ).toBe("Second queued draft");
  });

  it("keeps queued execution and commands source-locked during a bottom handoff", () => {
    mocks.defaultExecutionOptions = {
      model: "bottom-model",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.queuedMessages = [
      makeQueuedMessage({
        model: "queued-model",
        permissionMode: "full",
        reasoningLevel: "high",
        serviceTier: "fast",
      }),
    ];

    renderPromptArea();
    fireEvent.click(screen.getByRole("button", { name: "Switch provider" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    const inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );

    expect(inlineEditor.getByTestId("selected-provider").textContent).toBe(
      "codex",
    );
    expect(inlineEditor.getByTestId("command-suggestions").textContent).toBe(
      "codex:thread",
    );
    const inlineHost = screen.getByTestId("inline-queued-message-editor");

    for (const name of ["Switch provider", "Select other provider model"]) {
      expect(inlineEditor.queryByRole("button", { name })).toBeNull();
      expect(screen.getByRole("button", { name })).not.toBeNull();
    }

    expect(
      screen
        .getAllByTestId("selected-provider")
        .filter((element) => !inlineHost.contains(element))
        .map((element) => element.textContent),
    ).toEqual(["claude-code"]);
    expect(
      screen
        .getAllByTestId("command-suggestions")
        .filter((element) => !inlineHost.contains(element))
        .map((element) => element.textContent),
    ).toEqual(["claude-code:new-thread"]);
    expect(inlineEditor.getByTestId("selected-model").textContent).toBe(
      "queued-model",
    );
    expect(inlineEditor.getByTestId("selected-reasoning").textContent).toBe(
      "high",
    );
    expect(inlineEditor.getByTestId("selected-service-tier").textContent).toBe(
      "fast",
    );
    expect(inlineEditor.getByTestId("selected-permission").textContent).toBe(
      "full",
    );
    expect(inlineEditor.getByTestId("execution-read-only").textContent).toBe(
      "true",
    );
    expect(inlineEditor.getByTestId("permission-read-only").textContent).toBe(
      "true",
    );
    expect(inlineEditor.getByTestId("favorite-chips").textContent).toBe(
      "false",
    );
    expect(
      screen
        .getAllByTestId("favorite-chips")
        .filter((element) => !inlineHost.contains(element))
        .map((element) => element.textContent),
    ).toEqual(["true"]);
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Capture plugin host" }),
    );
    expect(mocks.pluginComposerHost?.getSelection?.()).toEqual({
      providerId: "codex",
      model: "queued-model",
      reasoningLevel: "high",
      permissionMode: "full",
    });
  });

  it("dismisses an inline edit when its thread changes or its live row disappears", async () => {
    mocks.promptDraft.text = "Untouched bottom draft";
    mocks.queuedMessages = [makeQueuedMessage()];
    const view = renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    view.rerender(
      buildPromptAreaElement({ thread: makeThread({ id: "thr_2" }) }),
    );
    await waitFor(() =>
      expect(
        (
          screen.getByRole("textbox", {
            name: "Composer message",
          }) as HTMLInputElement
        ).value,
      ).toBe("Untouched bottom draft"),
    );

    view.rerender(buildPromptAreaElement());
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    mocks.queuedMessages = [];
    view.rerender(buildPromptAreaElement());
    await waitFor(() =>
      expect(
        (
          screen.getByRole("textbox", {
            name: "Composer message",
          }) as HTMLInputElement
        ).value,
      ).toBe("Untouched bottom draft"),
    );
    expect(mocks.promptDraft.setDraft).not.toHaveBeenCalled();
  });

  it("does not attach a delayed queued upload to a later edit or the bottom draft", async () => {
    const upload = createDeferredPromise<{
      mimeType: string;
      name: string;
      path: string;
      sizeBytes: number;
      type: "localFile";
    }>();

    mocks.uploadPromptAttachmentMutateAsync.mockReturnValueOnce(upload.promise);
    mocks.queuedMessages = [makeQueuedMessage({ id: "qmsg_1" })];
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    let inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );

    fireEvent.click(inlineEditor.getByRole("button", { name: "Attach file" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel queued edit" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    inlineEditor = within(screen.getByTestId("inline-queued-message-editor"));

    upload.resolve({
      mimeType: "text/plain",
      name: "queued.txt",
      path: "thread-storage/uploads/queued.txt",
      sizeBytes: 6,
      type: "localFile",
    });

    await waitFor(() =>
      expect(mocks.uploadPromptAttachmentMutateAsync).toHaveBeenCalledTimes(1),
    );
    expect(inlineEditor.getByTestId("attachment-count").textContent).toBe("0");
    expect(mocks.promptDraft.addAttachment).not.toHaveBeenCalled();
  });

  it("keeps a delayed bottom upload owned by the bottom draft", async () => {
    const upload = createDeferredPromise<{
      mimeType: string;
      name: string;
      path: string;
      sizeBytes: number;
      type: "localFile";
    }>();

    const uploaded = {
      mimeType: "text/plain",
      name: "queued.txt",
      path: "thread-storage/uploads/queued.txt",
      sizeBytes: 6,
      type: "localFile" as const,
    };

    mocks.uploadPromptAttachmentMutateAsync.mockReturnValueOnce(upload.promise);
    mocks.queuedMessages = [makeQueuedMessage()];
    renderPromptArea();
    fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    upload.resolve(uploaded);

    await waitFor(() =>
      expect(mocks.promptDraft.addAttachment).toHaveBeenCalledWith(uploaded),
    );
    expect(
      within(screen.getByTestId("inline-queued-message-editor")).getByTestId(
        "attachment-count",
      ).textContent,
    ).toBe("0");
  });

  it("closes the inline queued message editor immediately and toasts when saving fails", async () => {
    mocks.queuedMessages = [makeQueuedMessage()];
    mocks.updateQueuedMessageMutateAsync.mockRejectedValueOnce(
      new OmnyoHttpError({
        body: null,
        code: "invalid_request",
        status: 409,
        message: "Queued message changed",
      }),
    );
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    const inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Cancel queued edit" }),
      ).toBeNull(),
    );
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Failed to update queued message",
        {
          description: "Queued message changed",
        },
      ),
    );
  });

  it("auto-collapses concurrently running workflows into a stack that expands to independently expandable cards", () => {
    renderPromptArea({
      activeWorkflows: [
        workflowRow({
          id: "row-wf-late",
          status: "pending",
          taskStatus: "running",
          workflowName: "rfn-visual-identity",
        }),
        workflowRow({
          id: "row-wf-early",
          status: "pending",
          taskStatus: "running",
          workflowName: "rfn-pass-a-balance",
        }),
      ],
    });

    const stack = screen.getByRole("button", {
      name: "2 workflows running. Show all",
    });

    expect(stack.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("workflow-summary").textContent).toBe(
      "rfn-visual-identity",
    );
    expect(screen.queryAllByTestId("workflow-card")).toHaveLength(0);

    fireEvent.click(stack);

    const collapse = screen.getByRole("button", {
      name: "Collapse 2 workflows",
    });

    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(collapse);
    const cards = screen.getAllByTestId("workflow-card");
    expect(cards.map((card) => card.textContent)).toEqual([
      "rfn-visual-identity",
      "rfn-pass-a-balance",
    ]);

    fireEvent.click(cards[1]!);
    expect(
      screen
        .getAllByTestId("workflow-card")
        .map((card) => card.getAttribute("data-expanded")),
    ).toEqual(["false", "true"]);

    fireEvent.click(
      screen.getByRole("button", { name: "Collapse 2 workflows" }),
    );
    expect(screen.queryAllByTestId("workflow-card")).toHaveLength(0);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "2 workflows running. Show all" }),
    );
  });

  it("re-collapses the workflow stack after the running count drops below two", () => {
    const first = workflowRow({
      id: "row-wf-a",
      status: "pending",
      taskStatus: "running",
      workflowName: "wf-a",
    });

    const second = workflowRow({
      id: "row-wf-b",
      status: "pending",
      taskStatus: "running",
      workflowName: "wf-b",
    });

    const { rerender } = renderPromptArea({ activeWorkflows: [first, second] });

    fireEvent.click(
      screen.getByRole("button", { name: "2 workflows running. Show all" }),
    );
    expect(
      screen.getByRole("button", { name: "Collapse 2 workflows" }),
    ).toBeTruthy();

    rerender(buildPromptAreaElement({ activeWorkflows: [first] }));
    rerender(buildPromptAreaElement({ activeWorkflows: [first, second] }));

    expect(
      screen.getByRole("button", { name: "2 workflows running. Show all" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Collapse 2 workflows" }),
    ).toBeNull();
  });

  it("routes live children to the composer and leaves no child card in the stack", () => {
    const childThreads = [
      {
        id: "thr_child",
        title: "Check changes",
        href: "/threads/thr_child",
        hasPendingInteraction: false,
        displayStatus: "active",
      },
    ] as const;

    const { rerender } = renderWithProviders(
      buildPromptAreaElement({ childThreads }),
      { queryClient: testQueryClient, router: true },
    );

    const editor = screen.getByTestId("composer-boundary");
    expect(
      within(editor).getByRole("button", {
        name: "Running 1 child thread",
        expanded: false,
      }),
    ).toBeTruthy();
    expect(
      within(editor)
        .getByRole("link", { name: "Check changes" })
        .getAttribute("href"),
    ).toBe(childThreads[0].href);
    expect(screen.getByTestId("prompt-stack").textContent).not.toContain(
      "Check changes",
    );
    rerender(
      buildPromptAreaElement({
        childThreads,
        working: {
          kind: "detail",
          label: "Running pnpm test",
          detail: "Running pnpm test --filter app",
          startedAt: null,
        },
      }),
    );

    const toggle = within(editor).getByRole("button", {
      name: /Running pnpm test.*1 child thread/,
    });

    fireEvent.click(toggle);
    expect(
      within(editor).getByText("Running pnpm test --filter app"),
    ).toBeTruthy();
    expect(
      within(editor).getByRole("link", { name: "Check changes" }),
    ).toBeTruthy();
    rerender(
      buildPromptAreaElement({
        childThreads,
        environmentGoneStatus: "destroyed",
      }),
    );
    expect(screen.queryByText("Check changes")).toBeNull();
    expect(screen.getByText("Environment unavailable")).toBeTruthy();
  });

  it("shows a child permission prompt on the parent composer", () => {
    renderPromptArea({
      childPendingInteractions: [
        {
          childThreadId: "thr_child",
          childTitle: "Install workspace tools",
          href: "/threads/thr_child",
          interactions: [makePendingInteraction()],
        },
      ],
    });

    expect(screen.getByText("Pending interaction")).toBeTruthy();
    expect(screen.queryByText(/is waiting for you/u)).toBeNull();
  });

  it("suspends plugin editor regions and gives the waiting status to the pending request", () => {
    setPluginSlotRegistrations(
      "pending-plugin",
      makePluginRegistrationSet({
        composerCustomizations: [
          {
            id: "pending",
            scopes: ["thread"],
            actions: [
              { id: "action", component: () => <button>Editor action</button> },
            ],
            plusMenu: [{ id: "menu", label: "Editor menu", run: () => {} }],
            banners: [
              {
                id: "banner",
                component: () => <div>Persistent plugin banner</div>,
              },
            ],
            richText: {
              effects: [
                {
                  id: "rule",
                  className: "pending-rule",
                  match: (text) => [{ from: 0, to: text.length }],
                },
              ],
            },
          },
        ],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderPromptArea({ pendingInteractions: [makePendingInteraction()] });

    expect(mocks.pendingInteractionBanners).toHaveBeenLastCalledWith(
      expect.objectContaining({ providerName: "Codex" }),
    );
    expect(screen.queryByText(/is waiting for you/u)).toBeNull();
    expect(screen.queryByRole("button", { name: "Editor action" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Prompt actions" })).toBeNull();
    expect(document.querySelector(".pending-rule")).toBeNull();
    expect(screen.getByTestId("composer-hidden").textContent).toBe("true");
    expect(screen.getByTestId("submit-mode").textContent).toBe(
      "blocked:pending-interaction",
    );
    expect(screen.queryByTestId("queued-message-list")).toBeNull();
  });

  it("pins a plugin request without a turn above a usable composer and queue", () => {
    mocks.queuedMessages = [makeQueuedMessage()];

    renderPromptArea({
      pendingInteractions: [
        {
          id: "interaction-plugin",
          threadId: "thr_1",
          turnId: null,
          origin: { kind: "plugin", pluginId: "tidy", rendererId: "archive" },
          payload: { kind: "plugin", title: "Archive this chat?", data: {} },
          resolution: null,
          status: "pending",
          statusReason: null,
          createdAt: 1,
          expiresAt: null,
          resolvedAt: null,
        },
      ],
    });

    expect(screen.getByText("Pending interaction")).toBeTruthy();
    expect(screen.getByTestId("composer-hidden").textContent).toBe("false");
    expect(screen.getByTestId("submit-mode").textContent).toBe("ready:");
    expect(screen.getByTestId("queued-message-list")).toBeTruthy();
  });

  it("wires the Plan exit action to the current thread", () => {
    renderPromptArea({
      activePromptMode: activePlan,
      thread: makeThread({ id: "thr_plan" }),
    });

    fireEvent.click(screen.getByRole("button", { name: "Exit plan mode" }));

    expect(mocks.cancelThreadPlanMutate).toHaveBeenCalledWith("thr_plan");
  });

  it.each([true, false])(
    "shows thread approvals without blocking the composer (compact %s)",
    (compact) => {
      mocks.compactViewport = compact;
      const thread = makeThread({ id: "thr_approval" });
      const { rerender } = renderPromptArea({ thread });
      expect(
        within(screen.getByTestId("prompt-stack")).getByTestId(
          "automation-approvals",
        ).textContent,
      ).toBe("chat/thr_approval");
      expect(screen.getByTestId("composer-hidden").textContent).toBe("false");
      rerender(
        buildPromptAreaElement({ thread: { ...thread, archivedAt: 1 } }),
      );
      expect(screen.queryByTestId("automation-approvals")).toBeNull();
    },
  );

  it("keeps Plan above a pending interaction without a Goal card in the prompt stack", () => {
    renderPromptArea({
      activePromptMode: activePlan,
      pendingInteractions: [makePendingInteraction()],
    });

    expect(
      screen
        .getAllByTestId("composer-stack-item")
        .map((item) => item.textContent),
    ).toEqual(["Plan banner", "Pending interaction"]);
  });

  it("keeps the requested model for the next turn after a provider fallback", async () => {
    mocks.defaultExecutionOptions = {
      model: "claude-opus-5",
      permissionMode: "full",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.promptDraft.text = "Keep going";
    mocks.promptDraft.clearIfCurrentMatches.mockReturnValueOnce(true);

    renderPromptArea({
      thread: makeThread({ providerId: "claude-code", status: "idle" }),
      modelFallback: {
        sourceSeq: 42,
        detectedAt: 123,
        originalModel: "claude-opus-5",
        fallbackModel: "claude-opus-4-8",
        reason: "refusal",
        message: "Switched to Opus.",
      },
    });

    expect(mocks.useThreadCreationOptions).toHaveBeenCalledWith(
      expect.objectContaining({ initialModel: "claude-opus-5" }),
    );
    expect(screen.getByTestId("selected-model").textContent).toBe(
      "claude-opus-5",
    );
    expect(screen.getByText("Model fallback")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));
    await waitFor(() =>
      expect(mocks.sendMessageMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ model: "claude-opus-5" }),
      ),
    );
  });

  async function settledSelection(
    promise: Promise<ExperimentalComposerSelection>,
  ): Promise<ExperimentalComposerSelection> {
    let result: ExperimentalComposerSelection | null = null;
    let failure: unknown = null;
    void promise.then(
      (value) => {
        result = value;
      },
      (error: unknown) => {
        failure = error;
      },
    );
    await waitFor(() => {
      expect(result !== null || failure !== null).toBe(true);
    });

    if (failure !== null) throw failure;

    return result as unknown as ExperimentalComposerSelection;
  }

  it("starts a handoff when a plugin sets another provider, and drops the fields a thread has no picker for", async () => {
    mocks.promptDraft.text = "Keep going";
    mocks.createThreadMutateAsync.mockResolvedValue({
      id: "thr_new",
      projectId: "proj_1",
    });
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );
    const host = mocks.pluginComposerHost;
    expect(host?.setSelection).toBeDefined();

    const result = await settledSelection(
      host!.setSelection!({
        projectId: "proj_other",
        environment: { type: "project-default" },
        providerId: "claude-code",
        model: "claude-opus-5",
        serviceTier: "fast",
      }),
    );

    expect(result).toEqual({
      providerId: "claude-code",
      model: "claude-opus-5",
      reasoningLevel: "medium",
      permissionMode: "auto",
    });
    expect(host!.getSelection?.()).toEqual(result);
    expect(screen.getByTestId("submit-label").textContent).toBe("New chat");
    expect(screen.getByTestId("command-suggestions").textContent).toBe(
      "claude-code:new-thread",
    );
    expect(screen.getByTestId("selected-model").textContent).toBe(
      "claude-opus-5",
    );
    expect(mocks.promptDraft.text).not.toBe("Keep going");
    expect(mocks.promptDraft.text.endsWith("Keep going")).toBe(true);
    expect(mocks.setServiceTier).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));
    await waitFor(() =>
      expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: "claude-code",
          model: "claude-opus-5",
        }),
      ),
    );
    expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
  });

  it("sets a same-provider model in place without starting a handoff", async () => {
    mocks.defaultExecutionOptions = undefined;
    mocks.executionInputSources = { model: "explicit" };
    mocks.promptDraft.clearIfCurrentMatches.mockReturnValueOnce(true);
    mocks.promptDraft.text = "Keep going";
    mocks.supportsServiceTier = true;
    renderPromptArea({
      thread: makeThread({
        status: "idle",
        runtime: { displayStatus: "idle" },
      }),
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );

    const result = await settledSelection(
      mocks.pluginComposerHost!.setSelection!({
        model: "gpt-5-mini",
        reasoningLevel: "high",
        serviceTier: "fast",
        permissionMode: "full",
      }),
    );

    expect(result).toEqual({
      providerId: "codex",
      model: "gpt-5-mini",
      reasoningLevel: "medium",
      permissionMode: "auto",
    });
    expect(screen.getByTestId("selected-model").textContent).toBe("gpt-5-mini");
    expect(screen.getByTestId("submit-label").textContent).toBe("");
    expect(screen.getByTestId("command-suggestions").textContent).toBe(
      "codex:thread",
    );
    expect(mocks.promptDraft.text).toBe("Keep going");
    expect(mocks.setReasoningLevel).toHaveBeenCalledWith("high");
    expect(mocks.setServiceTier).toHaveBeenCalledWith("fast");
    expect(mocks.setPermissionMode).toHaveBeenCalledWith("full");
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));
    await waitFor(() =>
      expect(mocks.sendMessageMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "gpt-5-mini",
          executionInputSources: { model: "explicit" },
        }),
      ),
    );
  });

  const sourceFallback = {
    sourceSeq: 42,
    detectedAt: 123,
    originalModel: "claude-fable-5",
    fallbackModel: "claude-opus-4-8",
    reason: "refusal",
    message: "Switched to Opus.",
  } satisfies ThreadTimelineModelFallback;

  it("commits a same-provider picker selection in place after a model fallback", async () => {
    mocks.promptDraft.clearIfCurrentMatches.mockReturnValueOnce(true);
    mocks.promptDraft.text = "Keep going";
    renderPromptArea({
      modelFallback: sourceFallback,
      thread: makeThread({
        status: "idle",
        runtime: { displayStatus: "idle" },
      }),
    });
    expect(screen.getByTestId("selected-model").textContent).toBe("gpt-5");

    fireEvent.click(
      screen.getByRole("button", { name: "Select same provider model" }),
    );

    expect(screen.getByTestId("selected-model").textContent).toBe("gpt-5-mini");
    expect(screen.getByTestId("submit-label").textContent).toBe("");
    expect(screen.getByTestId("command-suggestions").textContent).toBe(
      "codex:thread",
    );
    expect(mocks.promptDraft.text).toBe("Keep going");
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));
    await waitFor(() =>
      expect(mocks.sendMessageMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ model: "gpt-5-mini" }),
      ),
    );
    expect(mocks.createThreadMutateAsync).not.toHaveBeenCalled();
  });

  it("routes a full plugin tuple through the picker commit path", async () => {
    renderPromptArea({ modelFallback: sourceFallback });
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );
    const host = mocks.pluginComposerHost;
    expect(host?.setSelection).toBeDefined();

    const inPlace = await settledSelection(
      host!.setSelection!({
        providerId: "codex",
        model: "gpt-5-mini",
        reasoningLevel: "high",
      }),
    );

    expect(inPlace).toMatchObject({ providerId: "codex", model: "gpt-5-mini" });
    expect(screen.getByTestId("submit-label").textContent).toBe("");

    const handedOff = await settledSelection(
      host!.setSelection!({
        providerId: "claude-code",
        model: "claude-opus-5",
        reasoningLevel: "high",
      }),
    );

    expect(handedOff).toMatchObject({
      providerId: "claude-code",
      model: "claude-opus-5",
    });
    expect(screen.getByTestId("submit-label").textContent).toBe("New chat");
    expect(mocks.setReasoningLevel).not.toHaveBeenCalled();
  });

  it("gives the queued-message editor no pickers to set", () => {
    mocks.queuedMessages = [makeQueuedMessage()];
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    const inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Capture plugin host" }),
    );

    expect(mocks.pluginComposerHost?.scope.kind).toBe("queued-message");
    expect(mocks.pluginComposerHost?.setSelection).toBeUndefined();
  });

  it("updates an active handoff with a same-provider model and creates the thread with it", async () => {
    mocks.promptDraft.text = "Keep going";
    mocks.createThreadMutateAsync.mockResolvedValue({
      id: "thr_new",
      projectId: "proj_1",
    });
    renderPromptArea();
    fireEvent.click(screen.getByRole("button", { name: "Start handoff" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Select same provider model" }),
    );
    expect(screen.getByTestId("selected-model").textContent).toBe("gpt-5-mini");
    expect(screen.getByTestId("submit-label").textContent).toBe("New chat");
    expect(screen.getByTestId("command-suggestions").textContent).toBe(
      "codex:new-thread",
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));
    await waitFor(() =>
      expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: "codex",
          model: "gpt-5-mini",
          executionInputSources: {
            providerId: "explicit",
            model: "explicit",
            reasoningLevel: "explicit",
            permissionMode: "explicit",
          },
        }),
      ),
    );
    expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
    expect(mocks.createQueuedMessageMutateAsync).not.toHaveBeenCalled();
  });

  it("creates a same-provider handoff with unchanged execution marked explicit", async () => {
    mocks.promptDraft.text = "Keep going";
    mocks.createThreadMutateAsync.mockResolvedValue({
      id: "thr_new",
      projectId: "proj_1",
    });
    renderPromptArea();
    fireEvent.click(screen.getByRole("button", { name: "Start handoff" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));

    await waitFor(() =>
      expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: "codex",
          model: "gpt-5",
          executionInputSources: {
            providerId: "explicit",
            model: "explicit",
            reasoningLevel: "explicit",
            permissionMode: "explicit",
          },
        }),
      ),
    );
    expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
    expect(mocks.createQueuedMessageMutateAsync).not.toHaveBeenCalled();
  });

  it("marks a supported handoff service tier explicit", async () => {
    mocks.promptDraft.text = "Keep going";
    mocks.serviceTier = "fast";
    mocks.supportsServiceTier = true;
    mocks.createThreadMutateAsync.mockResolvedValue({
      id: "thr_new",
      projectId: "proj_1",
    });
    renderPromptArea();
    fireEvent.click(screen.getByRole("button", { name: "Start handoff" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));

    await waitFor(() =>
      expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          serviceTier: "fast",
          executionInputSources: expect.objectContaining({
            serviceTier: "explicit",
          }),
        }),
      ),
    );
  });

  it("blocks an in-progress handoff until the pending interaction clears", () => {
    mocks.promptDraft.text = "Keep going";
    const { rerender } = renderPromptArea();
    fireEvent.click(screen.getByRole("button", { name: "Start handoff" }));
    expect(screen.getByTestId("submit-label").textContent).toBe("New chat");

    const handoffDraft = mocks.promptDraft.getCurrent().text;
    expect(handoffDraft).toBe("Continue from @thread:thr_1\n\nKeep going");
    rerender(
      buildPromptAreaElement({
        pendingInteractions: [makePendingInteraction()],
      }),
    );
    expect(screen.getByTestId("submit-mode").textContent).toBe(
      "blocked:pending-interaction",
    );
    rerender(buildPromptAreaElement());
    expect(screen.getByTestId("submit-mode").textContent).toBe("ready:");
    expect(screen.getByTestId("submit-label").textContent).toBe("New chat");
    expect(mocks.promptDraft.getCurrent().text).toBe(handoffDraft);
  });

  it("exits a same-provider handoff and preserves draft edits", () => {
    mocks.promptDraft.text = "Keep going";
    renderPromptArea();
    fireEvent.click(screen.getByRole("button", { name: "Start handoff" }));
    expect(screen.getByTestId("submit-label").textContent).toBe("New chat");
    fireEvent.click(
      screen.getByRole("button", { name: "Select same provider model" }),
    );
    expect(screen.getByTestId("selected-model").textContent).toBe("gpt-5-mini");
    mocks.promptDraft.text += " with tests";
    fireEvent.click(screen.getByRole("button", { name: "Exit handoff" }));
    expect(mocks.promptDraft.getCurrent().text).toBe("Keep going with tests");
    expect(screen.getByTestId("selected-model").textContent).toBe("gpt-5");
    expect(screen.getByTestId("submit-label").textContent).toBe("");
    expect(screen.getByTestId("command-suggestions").textContent).toBe(
      "codex:thread",
    );
  });

  it.each(["Switch provider", "Select other provider model"])(
    "%s prepares a handoff and restores the draft on return",
    (entryAction) => {
      mocks.promptDraft.text = "Keep going";
      renderPromptArea();
      expect(screen.getByTestId("submit-title").textContent).toBe("Submit");
      expect(screen.getByTestId("submit-label").textContent).toBe("");

      fireEvent.click(screen.getByRole("button", { name: entryAction }));

      expect(screen.getByTestId("submit-label").textContent).toBe("New chat");
      expect(screen.getByTestId("submit-icon").textContent).toBe(
        "MessageSquarePlus",
      );
      expect(screen.getByTestId("submit-title").textContent).toBe(
        "Create new chat (Enter)",
      );
      expect(screen.getByTestId("selected-model").textContent).toBe(
        "claude-opus-5",
      );
      expect(screen.getByTestId("submit-mode").textContent).toBe("ready:");
      expect(mocks.promptDraft.setDraft).toHaveBeenLastCalledWith(
        expect.objectContaining({
          text: "Continue from @thread:thr_1\n\nKeep going",
        }),
      );

      fireEvent.click(screen.getByRole("button", { name: "Exit handoff" }));

      expect(mocks.promptDraft.setDraft).toHaveBeenLastCalledWith({
        attachments: [],
        mentions: [],
        text: "Keep going",
      });
      expect(screen.getByTestId("submit-label").textContent).toBe("");
      expect(screen.getByTestId("submit-icon").textContent).toBe("");
      expect(screen.getByTestId("submit-title").textContent).toBe("Submit");
    },
  );

  it("shows destination permissions instead of the source active Plan mode", async () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "full",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.createThreadMutateAsync.mockResolvedValue({
      id: "thr_new",
      projectId: "proj_1",
    });
    renderPromptArea({ activePromptMode: activePlan });
    expect(screen.getByTestId("active-permission-mode").textContent).toBe(
      "plan",
    );
    fireEvent.click(screen.getByRole("button", { name: "Switch provider" }));
    expect(screen.getByTestId("active-permission-mode").textContent).toBe("");
    expect(screen.getByTestId("selected-permission").textContent).toBe("full");
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));
    await waitFor(() =>
      expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: "claude-code",
          permissionMode: "full",
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Exit handoff" }));
    expect(screen.getByTestId("active-permission-mode").textContent).toBe(
      "plan",
    );
  });

  it.each([false, true])(
    "keeps the destination model after a source fallback (scheduled: %s)",
    async (scheduled) => {
      const thread = makeThread({
        providerId: "claude-code",
        environmentId: "env_1",
      });

      mocks.createThreadMutateAsync.mockResolvedValue({
        id: "thr_new",
        projectId: "proj_1",
      });
      const { rerender } = renderPromptArea({ thread });
      fireEvent.click(
        screen.getByRole("button", { name: "Switch provider back" }),
      );
      rerender(
        buildPromptAreaElement({
          thread,
          modelFallback: {
            sourceSeq: 43,
            detectedAt: 123,
            originalModel: "claude-fable-5",
            fallbackModel: "claude-opus-4-8",
            reason: "refusal",
            message: "Switched to Opus.",
          },
        }),
      );
      expect(screen.getByTestId("selected-model").textContent).toBe("gpt-5");
      expect(screen.getByTestId("preview-environment").textContent).toBe(
        "env_1",
      );

      if (scheduled) {
        fireEvent.click(
          screen.getByRole("button", { name: "Capture plugin host" }),
        );
        await act(async () => {
          await mocks.pluginComposerHost?.submit?.(
            { sendAt: 1234567890 },
            undefined,
          );
        });
      } else {
        fireEvent.click(
          screen.getByRole("button", { name: "Submit composer" }),
        );
      }

      await waitFor(() =>
        expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            providerId: "codex",
            model: "gpt-5",
            ...(scheduled ? { sendAt: 1234567890 } : {}),
          }),
        ),
      );
    },
  );

  it("opens a handoff destination before creation finishes and preserves the typed draft", async () => {
    mocks.promptDraft.text = "Refactor the tests";
    const created = createDeferredPromise<{ id: string; projectId: string }>();
    mocks.createThreadMutateAsync.mockReturnValue(created.promise);

    const createdThread = {
      id: "thr_new",
      projectId: "proj_source",
    };

    renderPromptArea({
      thread: makeThread({
        environmentId: "env_1",
        id: "thr_source",
        projectId: "proj_source",
        runtime: { displayStatus: "active" },
        status: "active",
        title: "Source thread",
        titleFallback: null,
      }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Switch provider" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));

    expect(mocks.navigate).toHaveBeenCalledWith(
      expect.stringMatching(/^\/projects\/proj_source\/threads\/pending_/),
    );
    await act(async () => created.resolve(createdThread));
    await waitFor(() =>
      expect(mocks.createThreadMutateAsync).toHaveBeenCalled(),
    );
    expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        environment: { type: "reuse", environmentId: "env_1" },
        input: [
          expect.objectContaining({
            type: "text",
            text: "Continue from @thread:thr_source\n\nRefactor the tests",
            mentions: [
              expect.objectContaining({
                start: 14,
                end: 32,
                resource: expect.objectContaining({ threadId: "thr_source" }),
              }),
            ],
          }),
        ],
        model: "claude-opus-5",
        projectId: "proj_source",
        providerId: "claude-code",
        executionInputSources: {
          providerId: "explicit",
          model: "explicit",
          reasoningLevel: "explicit",
          permissionMode: "explicit",
        },
      }),
    );
    expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
    expect(mocks.createQueuedMessageMutateAsync).not.toHaveBeenCalled();
    expect(mocks.promptDraft.clearIfCurrentMatches).toHaveBeenCalledTimes(1);
  });

  it("hides internal retry rows from QueuedMessagesList while keeping user queued messages", () => {
    mocks.queuedMessages = [
      makeQueuedMessage({
        id: "qmsg_retry",
        payload: {
          kind: "retry",
          retryOfTurnRequestId: "req_1",
          attempt: 2,
          reason: "Rate limited",
        },
        sendAt: Date.now() + 30_000,
      }),
      makeQueuedMessage({
        id: "qmsg_user",
        content: [{ type: "text", text: "Follow up", mentions: [] }],
        payload: { kind: "inline" },
      }),
    ];

    renderPromptArea();

    expect(screen.getByTestId("queued-message-count").textContent).toBe("1");
    expect(
      screen.getByRole("button", { name: "Send queued message 1 now" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /queued message 2/i }),
    ).toBeNull();
  });
});
