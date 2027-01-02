import { Icon } from "@omnyo/shared-ui/icon";
import { QUEUED_MESSAGE_SAVE } from "../thread/embedded-chat/buildInlineDraftComposer";
import { ComposerPanel, ComposerPanelsProvider } from "./ComposerPanels";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import type {
  PermissionMode,
  PromptMentionResource,
  PromptTextMention,
  ThreadQueuedMessage,
  WorkspaceStatus,
} from "@omnyo/domain";
import { makeThreadQueuedMessage } from "@omnyo/test-helpers/domain-fixtures";
import { EMPTY_ORDERED_MENTION_SUGGESTIONS } from "@omnyo/client-core";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import type {
  SystemExecutionOptionsModelLoadError,
  ThreadContextWindowUsage,
} from "@omnyo/server-contract";
import {
  FollowUpPromptBox,
  type FollowUpSubmitMode,
} from "@/components/promptbox/FollowUpPromptBox";
import {
  getFollowUpPromptPlaceholder,
  getCompactFollowUpPromptPlaceholder,
} from "@/components/promptbox/follow-up-placeholder";
import {
  INERT_TYPEAHEAD_COMMAND_CONFIG,
  type AttachmentsConfig,
  type PromptBoxAction,
  type TypeaheadConfig,
} from "@/components/promptbox/PromptBoxInternal";
import { ThreadPromptContextBanner } from "@/components/promptbox/banner/ThreadPromptContextBanner";
import type {
  QueuedMessageEditRequest,
  QueuedMessageInlineEditor,
} from "@/components/promptbox/banner/LazyQueuedMessagesList";
import { QueuedMessagesList } from "@/components/promptbox/banner/QueuedMessagesList";
import type { CompactBeforeSendOffer } from "@/components/promptbox/CompactBeforeSendChip";
import type { PickerOption } from "@/components/pickers/OptionPicker";
import { selectWorkspaceChangedFilesSection } from "@/components/workspace/workspace-change-summary";
import { StoryCard, StoryRow } from "../../../.ladle/story-card";
import { ModelPickerStoryQueryProvider } from "../../../.ladle/model-picker-query-provider";
import {
  makeExecutionControlsProps,
  useInteractiveExecutionControls,
  STORY_PROVIDER_OPTIONS,
} from "../../../.ladle/story-fixtures";
import type {
  ExecutionControlsProps,
  ExecutionPermissionConfig,
} from "@/components/promptbox/ExecutionControls";
import { PageShell } from "@/components/ui/page-shell.js";
import { promptDraftToInput, type PromptDraftState } from "@omnyo/client-core";
import { queuedInputToDraft } from "@omnyo/client-core";

export default {
  title: "promptbox/Follow Up Prompt Box",
};

const noop = () => {};

const STORY_BRANCH_NAME = "omnyo/design-system-polish";

const baseExecution = makeExecutionControlsProps({
  provider: {
    options: STORY_PROVIDER_OPTIONS,
    selectedId: "codex",
    hasMultiple: true,
  },
});

const codexModelLoadError = {
  providerId: "codex",
  code: "failed",
  detail: "model list command_failed: codex exited before responding",
} satisfies SystemExecutionOptionsModelLoadError;

const permissionModeOptions: readonly PickerOption<PermissionMode>[] = [
  { value: "accept-edits", label: "Accept Edits" },
  { value: "auto", label: "Approve for me" },
  { value: "full", label: "Full Access", tone: "warning" },
];

const basePermission: ExecutionPermissionConfig = {
  value: "auto",
  options: permissionModeOptions,
  onChange: noop,
  supported: true,
};

const promptActions: readonly PromptBoxAction[] = [
  { kind: "skills", text: "/" },
  {
    kind: "plan",
    command: { trigger: "/", name: "plan", trailingText: " " },
    text: "/plan ",
  },
  {
    kind: "goal",
    command: { trigger: "/", name: "goal", trailingText: " " },
    text: "/goal ",
  },
];

const usage: ThreadContextWindowUsage = {
  usedTokens: 32_400,
  modelContextWindow: 128_000,
  estimated: false,
};

const typeaheadBase: TypeaheadConfig = {
  mention: {
    results: EMPTY_ORDERED_MENTION_SUGGESTIONS,
    isLoading: false,
    isRefreshing: false,
    isError: false,
    onQueryChange: noop,
  },
  command: INERT_TYPEAHEAD_COMMAND_CONFIG,
};

const attachmentsBase: AttachmentsConfig = {
  items: [],
  projectId: "proj_demo",
  isAttaching: false,
  error: null,
  onAttachFiles: async () => [],
  onUpdate: noop,
};

const historyEntries = [
  { text: "review thread workspace", mentions: [], attachments: [] },
  {
    text: "investigate timeline pagination",
    mentions: [],
    attachments: [],
  },
];

interface StoryMentionSpec {
  token: string;
  resource: PromptMentionResource;
}

function storyMention(
  text: string,
  { token, resource }: StoryMentionSpec,
): PromptTextMention {
  const start = text.indexOf(token);

  if (start < 0) {
    throw new Error(`Missing story mention token: ${token}`);
  }

  return {
    start,
    end: start + token.length,
    resource,
  };
}

function buildStoryMentions(
  text: string,
  mentionSpecs: readonly StoryMentionSpec[],
): PromptTextMention[] {
  return mentionSpecs.map((spec) => storyMention(text, spec));
}

const stackedCardsWithPillsMessage = [
  "> Review @apps/app/src/components/promptbox/FollowUpPromptBox.tsx",
  "> with @thread:thr_prompt_pills, then run /github:gh-fix-ci.",
  "",
  "This paragraph should stay outside the collapsed one-line preview.",
].join("\n");

const stackedCardsWithPillsMentions = buildStoryMentions(
  stackedCardsWithPillsMessage,
  [
    {
      token: "@apps/app/src/components/promptbox/FollowUpPromptBox.tsx",
      resource: {
        kind: "path",
        source: "workspace",
        entryKind: "file",
        path: "apps/app/src/components/promptbox/FollowUpPromptBox.tsx",
        label: "FollowUpPromptBox.tsx",
      },
    },
    {
      token: "@thread:thr_prompt_pills",
      resource: {
        kind: "thread",
        projectId: "proj_promptbox",
        threadId: "thr_prompt_pills",
        label: "Prompt pills QA",
      },
    },
    {
      token: "/github:gh-fix-ci",
      resource: {
        kind: "command",
        trigger: "/",
        name: "github:gh-fix-ci",
        source: "skill",
        origin: "user",
        label: "github:gh-fix-ci",
        argumentHint: null,
      },
    },
  ],
);

const dirtyWorkspaceStatus: WorkspaceStatus = {
  workingTree: {
    state: "dirty_uncommitted",
    hasUncommittedChanges: true,
    files: [
      {
        path: "apps/app/src/components/promptbox/FollowUpPromptBox.tsx",
        status: "M",
        insertions: 42,
        deletions: 18,
      },
      {
        path: "apps/app/src/views/ThreadDetailPromptArea.tsx",
        status: "M",
        insertions: 12,
        deletions: 6,
      },
      {
        path: "apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx",
        status: "A",
        insertions: 74,
        deletions: 0,
      },
    ],
    insertions: 128,
    deletions: 24,
    lineStatsComplete: true,
    fileCount: 3,
  },
  branch: {
    currentBranch: STORY_BRANCH_NAME,
    defaultBranch: "main",
  },
  checkout: {
    kind: "branch",
    branchName: STORY_BRANCH_NAME,
    headSha: null,
  },
  mergeBase: null,
};

const dirtyContextBannerSection =
  selectWorkspaceChangedFilesSection(dirtyWorkspaceStatus);

const contextBannerElement: ReactNode = dirtyContextBannerSection ? (
  <ThreadPromptContextBanner
    archivedSection={null}
    environmentGoneSection={null}
    parentThreadSection={null}
    expandedSection={null}
    onToggleSection={noop}
  />
) : null;

const archivedContextBannerElement: ReactNode = (
  <ThreadPromptContextBanner
    archivedSection={{ archivedAt: 1_731_456_000_000 }}
    environmentGoneSection={null}
    parentThreadSection={null}
    expandedSection={null}
    onToggleSection={noop}
  />
);

const environmentGoneContextBannerElement: ReactNode = (
  <ThreadPromptContextBanner
    archivedSection={null}
    environmentGoneSection={{ status: "destroyed" }}
    parentThreadSection={null}
    expandedSection={null}
    onToggleSection={noop}
  />
);

function makeStoryQueuedMessage(id: string, text: string): ThreadQueuedMessage {
  return makeThreadQueuedMessage({
    id,
    threadId: "thr_prompt_pills",
    content: [{ type: "text", text, mentions: [] }],
  });
}

const queuedMessages: readonly ThreadQueuedMessage[] = [
  makeStoryQueuedMessage("q_1", "Also check the timeline error overlay."),
  makeStoryQueuedMessage(
    "q_2",
    "Confirm the environment summary renders without the branch button on unmanaged environments.",
  ),
  makeStoryQueuedMessage(
    "q_3",
    "Edit this queued prompt in the expanded workspace and keep the same real composer.",
  ),
  makeStoryQueuedMessage("q_4", "Compare the queue in light and dark themes."),
  makeStoryQueuedMessage("q_5", "Verify keyboard reordering from each grip."),
  makeStoryQueuedMessage("q_6", "Run the prompt-box typecheck."),
  makeStoryQueuedMessage("q_7", "Review the queue at a narrow width."),
  makeStoryQueuedMessage("q_8", "Capture the final interaction states."),
];

const STORY_NOW = Date.UTC(2026, 9, 8, 15, 0);

const queuedMessagesWithReasons: readonly ThreadQueuedMessage[] = [
  {
    ...makeStoryQueuedMessage("q_failed", "Summarize the diff for the team."),
    failureReason: "Workspace cleanup is pending. Try again shortly.",
    createdAt: STORY_NOW - 30 * 60_000,
  },
  {
    ...makeStoryQueuedMessage(
      "q_plain",
      "Also run the tests when you're done.",
    ),
    createdAt: STORY_NOW - 20 * 60_000,
  },
  {
    ...makeStoryQueuedMessage("q_scheduled", "Post the summary to the team."),
    waitingOn: { kind: "time" },
    sendAt: STORY_NOW + 2 * 60 * 60_000,
    createdAt: STORY_NOW - 10 * 60_000,
  },
  {
    ...makeStoryQueuedMessage("q_draft", "Draft: release notes outline."),
    waitingOn: { kind: "plugin", pluginId: "drafts", reason: "Draft" },
    createdAt: STORY_NOW - 5 * 60_000,
  },
];

type RowPermission = Parameters<typeof FollowUpPromptBox>[0]["permission"];

interface RowConfig {
  initialMessage?: string;
  initialMentions?: PromptTextMention[];
  submitMode: FollowUpSubmitMode;
  isFollowUpSubmitting?: boolean;
  threadRuntimeDisplayStatus?: FollowUpComposerRuntimeStatus;
  promptPlaceholder?: string;
  contextWindowUsage?: ThreadContextWindowUsage | null;
  compactBeforeSend?: CompactBeforeSendOffer | null;
  stack?: ReactNode | null;
  queuedMessages?: readonly ThreadQueuedMessage[];
  collapseResetKey?: string;
  hideComposer?: boolean;
  execution?: ExecutionControlsProps;
  permission?: RowPermission;
  activePromptMode?: Parameters<
    typeof FollowUpPromptBox
  >[0]["activePromptMode"];
  readOnly?: boolean;
}

type FollowUpComposerRuntimeStatus = NonNullable<
  Parameters<typeof FollowUpPromptBox>[0]["composer"]
>["threadRuntimeDisplayStatus"];

function PromptStage({ children }: { children: ReactNode }) {
  return (
    <div className="w-full min-w-0 bg-background">
      <PageShell
        shellClassName="!mx-0 !mb-0 !mt-0 !h-auto !min-h-0 !flex-none md:!mx-0 md:!mb-0 md:!mt-0"
        scrollAreaClassName="hidden"
        footerClassName="chat-prompt-box"
        footer={children}
      >
        <span aria-hidden="true" />
      </PageShell>
    </div>
  );
}

function Row({
  initialMessage = "",
  initialMentions = [],
  submitMode,
  isFollowUpSubmitting = false,
  threadRuntimeDisplayStatus = "idle",
  promptPlaceholder,
  contextWindowUsage = null,
  compactBeforeSend = null,
  stack = null,
  queuedMessages: initialQueuedMessages,
  collapseResetKey = "thr_demo",
  hideComposer = false,
  execution = baseExecution,
  permission = basePermission,
  activePromptMode = null,
  readOnly = false,
}: RowConfig) {
  const [message, setMessage] = useState(initialMessage);
  const [queueExpanded, setQueueExpanded] = useState(true);

  const [mentionRanges, setMentionRanges] =
    useState<PromptTextMention[]>(initialMentions);

  const [storyQueuedMessages, setStoryQueuedMessages] = useState(
    initialQueuedMessages ?? [],
  );

  const [inlineEditingQueuedMessage, setInlineEditingQueuedMessage] = useState<{
    draft: PromptDraftState;
    queuedMessageId: string;
    queuedMessageIndex: number;
  } | null>(null);

  const resolvedPlaceholder =
    promptPlaceholder ??
    getFollowUpPromptPlaceholder(threadRuntimeDisplayStatus);

  const resolvedCompactPlaceholder =
    promptPlaceholder ??
    getCompactFollowUpPromptPlaceholder(threadRuntimeDisplayStatus);

  const handleChangeMessage = (
    nextMessage: string,
    nextMentions: PromptTextMention[],
  ) => {
    setMessage(nextMessage);
    setMentionRanges(nextMentions);
  };

  const handleChangeInlineMessage = useCallback(
    (nextMessage: string, nextMentions: PromptTextMention[]) => {
      setInlineEditingQueuedMessage((current) =>
        current
          ? {
              ...current,
              draft: {
                ...current.draft,
                mentions: nextMentions,
                text: nextMessage,
              },
            }
          : current,
      );
    },
    [],
  );

  const dismissInlineEditor = useCallback(() => {
    setInlineEditingQueuedMessage(null);
  }, []);

  const handleEditQueuedMessage = useCallback(
    ({ queuedMessageId, queuedMessageIndex }: QueuedMessageEditRequest) => {
      const queuedMessage = storyQueuedMessages.find(
        (candidate) => candidate.id === queuedMessageId,
      );

      if (!queuedMessage) return;
      setInlineEditingQueuedMessage({
        draft: queuedInputToDraft(queuedMessage.content),
        queuedMessageId,
        queuedMessageIndex,
      });
    },
    [storyQueuedMessages],
  );

  const handleSubmit = useCallback(() => {
    if (!inlineEditingQueuedMessage) return;
    const input = promptDraftToInput(inlineEditingQueuedMessage.draft);

    if (input.length === 0) return;
    setStoryQueuedMessages((current) =>
      current.map((queuedMessage) =>
        queuedMessage.id === inlineEditingQueuedMessage.queuedMessageId
          ? { ...queuedMessage, content: input, updatedAt: Date.now() }
          : queuedMessage,
      ),
    );
    dismissInlineEditor();
  }, [dismissInlineEditor, inlineEditingQueuedMessage]);

  const inlineEditor = useMemo<QueuedMessageInlineEditor | undefined>(
    () =>
      inlineEditingQueuedMessage
        ? {
            queuedMessageId: inlineEditingQueuedMessage.queuedMessageId,
            queuedMessageIndex: inlineEditingQueuedMessage.queuedMessageIndex,
            content: (
              <FollowUpPromptBox
                attachments={attachmentsBase}
                attention={null}
                stack={null}
                queuedMessageCount={0}
                composer={{
                  history: {
                    currentDraft: inlineEditingQueuedMessage.draft,
                    entries: [],
                    onSelectEntry: noop,
                  },
                  isFollowUpSubmitting: false,
                  message: inlineEditingQueuedMessage.draft.text,
                  mentionRanges: inlineEditingQueuedMessage.draft.mentions,
                  onChangeMessage: handleChangeInlineMessage,
                  onModifierSubmit: handleSubmit,
                  onSubmit: handleSubmit,
                  onEscape: dismissInlineEditor,
                  ...QUEUED_MESSAGE_SAVE,
                  compactPromptPlaceholder: resolvedCompactPlaceholder,
                  promptPlaceholder: resolvedPlaceholder,
                  canModifierSubmit: true,
                  steerActiveThreadOnEnter: false,
                  submitMode: { kind: "ready" },
                  threadRuntimeDisplayStatus,
                }}
                contextWindowUsage={null}
                execution={execution}
                permission={permission}
                promptActions={promptActions}
                typeahead={typeaheadBase}
                collapseResetKey={`${collapseResetKey}:queued-message`}
                isPrimaryComposer={false}
                showScrollToBottomButton={false}
              />
            ),
            onDismiss: dismissInlineEditor,
          }
        : undefined,
    [
      dismissInlineEditor,
      execution,
      handleChangeInlineMessage,
      handleSubmit,
      inlineEditingQueuedMessage,
      permission,
      resolvedCompactPlaceholder,
      resolvedPlaceholder,
      threadRuntimeDisplayStatus,
      collapseResetKey,
    ],
  );

  const queueElement =
    initialQueuedMessages === undefined ? null : (
      <QueuedMessagesList
        attachedToComposer={!hideComposer}
        queuedMessages={storyQueuedMessages}
        inlineEditor={inlineEditor}
        sendAction="send-now"
        sendDisabled={false}
        actionDisabled={false}
        processingMessageId={null}
        processingAction={null}
        onSend={(id) =>
          setStoryQueuedMessages((current) =>
            current.filter((message) => message.id !== id),
          )
        }
        onReorder={noop}
        onSetGroupBoundary={noop}
        onEdit={handleEditQueuedMessage}
        expanded={queueExpanded}
        onExpandedChange={setQueueExpanded}
        onDelete={(id) =>
          setStoryQueuedMessages((current) =>
            current.filter((message) => message.id !== id),
          )
        }
      />
    );

  return (
    <PromptStage>
      <FollowUpPromptBox
        attachments={attachmentsBase}
        attention={null}
        stack={stack}
        working={threadRuntimeDisplayStatus === "active" ? "timeline" : null}
        queue={queueElement}
        editingQueue={Boolean(inlineEditor)}
        queuedMessageCount={storyQueuedMessages.length}
        composer={
          hideComposer
            ? null
            : {
                history: {
                  currentDraft: {
                    text: message,
                    mentions: mentionRanges,
                    attachments: [],
                  },
                  entries: historyEntries,
                  onSelectEntry: noop,
                },
                isFollowUpSubmitting,
                message,
                mentionRanges,
                onChangeMessage: handleChangeMessage,
                onModifierSubmit: noop,
                onSubmit: noop,
                compactPromptPlaceholder: resolvedCompactPlaceholder,
                promptPlaceholder: resolvedPlaceholder,
                canModifierSubmit: submitMode.kind === "queue",
                steerActiveThreadOnEnter: false,
                submitMode,
                threadRuntimeDisplayStatus,
              }
        }
        contextWindowUsage={contextWindowUsage}
        compactBeforeSend={compactBeforeSend}
        execution={execution}
        permission={permission}
        activePromptMode={activePromptMode}
        promptActions={promptActions}
        executionReadOnly={readOnly}
        permissionReadOnly={readOnly}
        typeahead={typeaheadBase}
        collapseResetKey={collapseResetKey}
      />
    </PromptStage>
  );
}

function StackedCardsWithPillsRow() {
  return (
    <Row
      submitMode={{ kind: "queue", onStop: noop }}
      threadRuntimeDisplayStatus="active"
      initialMessage={stackedCardsWithPillsMessage}
      initialMentions={stackedCardsWithPillsMentions}
      stack={contextBannerElement}
      queuedMessages={queuedMessages}
      contextWindowUsage={usage}
    />
  );
}

const expiredCacheUsage: ThreadContextWindowUsage = {
  usedTokens: 331_000,
  modelContextWindow: 1_000_000,
  estimated: false,
};

function CompactBeforeSendRow() {
  const [compactFirst, setCompactFirst] = useState(true);

  return (
    <Row
      submitMode={{ kind: "ready" }}
      contextWindowUsage={expiredCacheUsage}
      compactBeforeSend={{
        compactFirst,
        tokens: expiredCacheUsage.usedTokens,
        onCompactFirstChange: setCompactFirst,
      }}
    />
  );
}

function InteractiveRow() {
  const execution = useInteractiveExecutionControls(baseExecution);

  return (
    <ModelPickerStoryQueryProvider>
      <Row submitMode={{ kind: "ready" }} execution={execution} />
    </ModelPickerStoryQueryProvider>
  );
}

export function Overview() {
  return (
    <StoryCard>
      <StoryRow
        label="ready"
        hint="interactive provider, model, reasoning, and fast mode"
      >
        <InteractiveRow />
      </StoryRow>
      <StoryRow
        label="loading models"
        hint="locked provider while execution options load"
      >
        <Row
          submitMode={{ kind: "ready" }}
          execution={{
            ...baseExecution,
            model: {
              ...baseExecution.model,
              active: null,
              selected: "",
              options: [],
              isLoading: true,
              loadFailed: false,
            },
          }}
        />
      </StoryRow>
      <StoryRow
        label="model load failed"
        hint="locked provider with structured modelLoadError"
      >
        <Row
          submitMode={{ kind: "ready" }}
          execution={{
            ...baseExecution,
            model: {
              ...baseExecution.model,
              active: null,
              selected: "",
              options: [],
              isLoading: false,
              loadFailed: true,
              loadError: codexModelLoadError,
            },
          }}
        />
      </StoryRow>
      <StoryRow label="no models" hint="locked provider with empty catalog">
        <Row
          submitMode={{ kind: "ready" }}
          execution={{
            ...baseExecution,
            model: {
              ...baseExecution.model,
              active: null,
              selected: "",
              options: [],
              isLoading: false,
              loadFailed: false,
              loadError: null,
            },
          }}
        />
      </StoryRow>
      <StoryRow
        label="prompt cache expired"
        hint="click the chip to switch between compacting first and keeping the full history"
      >
        <CompactBeforeSendRow />
      </StoryRow>
      <StoryRow label="with promptbox context banner">
        <Row submitMode={{ kind: "ready" }} stack={contextBannerElement} />
      </StoryRow>
      <StoryRow
        label="archived: composer hidden"
        hint="read-only banner remains; prompt input and footer controls are collapsed"
      >
        <Row
          submitMode={{ kind: "blocked", reason: "pending-interaction" }}
          stack={archivedContextBannerElement}
          hideComposer
        />
      </StoryRow>
      <StoryRow
        label="environment gone: composer hidden"
        hint="destroyed environment uses the prompt context banner path"
      >
        <Row
          submitMode={{ kind: "blocked", reason: "pending-interaction" }}
          stack={environmentGoneContextBannerElement}
          hideComposer
        />
      </StoryRow>
      <StoryRow
        label="fitted queue above the composer"
        hint="toggle the full Queue header in either direction, or collapse below the messages; hover the bottom row to inspect the composer corners"
      >
        <Row
          submitMode={{ kind: "queue", onStop: noop }}
          threadRuntimeDisplayStatus="active"
          queuedMessages={queuedMessages.slice(0, 2)}
        />
      </StoryRow>
      <StoryRow
        label="queue with reasons"
        hint="collapse the queue: the header names the failed send, which outranks the newer draft; delete it to see the newest reason (the draft). Open it to check the caret row and the gap above it; the count pill sits on the composer caret's axis"
      >
        <Row
          submitMode={{ kind: "queue", onStop: noop }}
          threadRuntimeDisplayStatus="active"
          queuedMessages={queuedMessagesWithReasons}
        />
      </StoryRow>
      <StoryRow
        label="stacked cards with Markdown + pills"
        hint="scroll the overflowing queue and toggle its header; edit a message to open the inline composer, or collapse the main composer on mobile"
      >
        <StackedCardsWithPillsRow />
      </StoryRow>
      <StoryRow
        label="provisioning"
        hint="runtime loading icon + lifecycle label"
      >
        <Row
          submitMode={{ kind: "queue", onStop: noop }}
          threadRuntimeDisplayStatus="starting"
        />
      </StoryRow>
    </StoryCard>
  );
}

export function CompactStatusTray() {
  return (
    <CompactViewportOverrideProvider isCompactViewport>
      <div className="mx-auto flex min-h-[28rem] w-full max-w-[390px] flex-col justify-end p-3">
        <Row
          submitMode={{ kind: "queue", onStop: noop }}
          threadRuntimeDisplayStatus="active"
          stack={contextBannerElement}
          queuedMessages={queuedMessages.slice(0, 2)}
        />
      </div>
    </CompactViewportOverrideProvider>
  );
}

const tasks = [
  "Review the keyboard shortcuts",
  "Check the narrow layout",
  "Verify the final draft",
];

export function Interactive({ scene = "Handoff" }: { scene?: string }) {
  const combined = scene === "Combined";
  const [handoff, setHandoff] = useState(scene === "Handoff" || combined);
  const [stopped, setStopped] = useState(false);

  const running =
    !stopped && (combined || scene === "Queue" || scene === "Running");

  const execution = useInteractiveExecutionControls(baseExecution);
  const failed = scene === "Model error";
  const loading = scene === "Loading";

  const long = Array.from({ length: 12 }, (_, i) =>
    tasks.map((task, j) => String(i * 3 + j + 1) + ". " + task).join("\n"),
  ).join("\n");

  return (
    <ComposerPanelsProvider>
      {(combined || scene === "Handoff") && (
        <ComposerPanel
          title="Tasks"
          panelKey="todos"
          icon={<Icon name="ListTodo" className="size-4 shrink-0" />}
          summary={tasks[1]}
          status={<span>1/3</span>}
        >
          <ol className="space-y-2 px-4 py-3 text-xs">
            {tasks.map((task, i) => (
              <li
                className={
                  i === 1 ? "text-foreground" : "text-muted-foreground"
                }
                key={task}
              >
                {i === 0 ? "✓" : i + 1}　{task}
              </li>
            ))}
          </ol>
        </ComposerPanel>
      )}
      <Row
        execution={{
          ...execution,
          ...(loading || failed
            ? {
                model: {
                  ...execution.model,
                  active: null,
                  selected: "",
                  options: [],
                  moreOptions: [],
                  isLoading: loading,
                  loadFailed: failed,
                  loadError: failed ? codexModelLoadError : null,
                },
              }
            : {}),
          handoff: {
            active: handoff,
            sourceProviderId: "codex",
            onStart: () => setHandoff(true),
            onExit: () => setHandoff(false),
          },
        }}
        initialMessage={
          scene === "Long draft"
            ? long
            : combined || scene === "Queue"
              ? "Keep the current draft while I edit the queue."
              : ""
        }
        queuedMessages={
          combined
            ? queuedMessagesWithReasons
            : scene === "Queue"
              ? queuedMessages
              : undefined
        }
        submitMode={
          running
            ? { kind: "queue", onStop: () => setStopped(true) }
            : scene === "Stopping"
              ? { kind: "queue-while-stopping" }
              : { kind: "ready" }
        }
        threadRuntimeDisplayStatus={running ? "active" : "idle"}
      />
    </ComposerPanelsProvider>
  );
}
