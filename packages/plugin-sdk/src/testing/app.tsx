import { QueryClient } from "@tanstack/react-query";
import { usePluginResourceQuery } from "../internal/plugin-resource.js";
import type { PluginResourceOptions } from "../app-contract.js";
import {
  parseMcpElicitation,
  validateMcpFormContent,
} from "../internal/mcp-elicitation.js";
import { matchesAppShortcutKey, threadIndicators } from "@omnyo/domain";
import * as React from "react";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactElement,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { act, render, type RenderResult } from "@testing-library/react";
import {
  type experimental_AppContext,
  type ExperimentalVisibleAppContext,
  type experimental_AppNavigate,
  type BranchesState,
  type ComposerAttachment,
  type ComposerDraftSnapshot,
  type ComposerMention,
  type ComposerSelection,
  type ComposerSubmitOptions,
  type ExperimentalQuestionFormHost,
  type PluginAppDefinition,
  type PluginAppSetup,
  type ExperimentalClipboardContent,
  type PluginCodeThemeState,
  type PluginContentScriptDisposer,
  type PluginComposerApi,
  type PluginComposerMention,
  type PluginComposerScope,
  type PluginComposerTextEffect,
  type ExperimentalComposerSuggestion,
  type PluginComposerThreadRowStatus,
  type ExperimentalThreadRowSubtitle,
  type PluginRealtimeConnectionState,
  type PluginRpcClient,
  type PluginSdkApp,
  type PluginSettingsState,
  type PluginSidebarPullRequest,
  type PluginSidebarThreadActions,
  type experimental_PluginBrowserSdk,
  type PluginEnvironmentProvidersState,
  type PluginSidebarSplitLayout,
  type ExperimentalWindowOpenItems,
  type PluginSidebarThreadDraftState,
  type PluginSidebarThreadPullRequestState,
  type PluginSidebarThreadRowStatus,
  type PluginSidebarThreadShortcut,
  type PluginSidebarThreadSplit,
  type PluginProvidersState,
  type PluginSidebarThreadsState,
  type PluginThreadGroupActions,
  type PluginThreadActionEntry,
  type PluginThreadActionRegistrationInfo,
  type PluginThreadActionsContextMenuProps,
  type PluginThreadActionsMenuProps,
  type PluginThreadStatusGlyphProps,
  type PluginThreadActionsOptions,
  type PluginThreadActionTarget,
  type PluginRpcContract,
  type PluginRpcResult,
  type StandardSchemaV1InferInput,
  type MarkdownProps,
  type UrlLinkProps,
  type ExperimentalFileLinkProps,
  type ExperimentalFileOpenOptions,
  type ExperimentalAppPanel,
  type ExperimentalPageBreadcrumb,
  type ExperimentalActionHistory,
  type ExperimentalActionHistoryEntry,
  type ExperimentalFixedTabTargetState,
  type ExperimentalViewStateSlot,
  type ExperimentalOpenFixedTabOptions,
  type ExperimentalPluginFixedTabReference,
  type NewThreadComposerProps,
  type NewThreadRequest,
  type BranchPickerProps,
  type CheckoutState,
  type ExperimentalThreadGit,
  type ExperimentalPaneContentDragOptions,
  type ExperimentalThreadInspectorState,
  type ExperimentalProjectScope,
  type ExperimentalThreadMergeBasePickerProps,
  type ExperimentalPermissionModePickerProps,
  type ExperimentalProviderModelPickerProps,
  type ExperimentalVoiceInputTextareaProps,
  type ThreadChatProps,
  type DiffProps,
  type SourceCodeProps,
  type JsonValue,
} from "@omnyo/plugin-sdk";
import {
  appendComposerDraft,
  createComposerHandleBinding,
  reconcileComposerMentions,
  type ComposerHandleTarget,
} from "../internal/composer-handle.js";
import {
  normalizePluginThreadRowStatus,
  normalizePluginThreadRowSubtitle,
} from "../internal/composer-customization-validation.js";
import { normalizeExperimentalFileOpenOptions } from "../internal/file-navigation-validation.js";
import { experimental_THREAD_ACTION_GROUPS } from "../thread-action-groups.js";
import { collectPluginAppRegistrations } from "../internal/plugin-app-collector.js";

/**
 * `@omnyo/plugin-sdk/testing/app` — the frontend plugin test harness. Tests a
 * plugin's `app.tsx` source directly under vitest + jsdom, without the Omnyo
 * host or the esbuild bundle:
 *
 * - {@link installTestPluginRuntime} fills `globalThis.__omnyoPluginRuntime.
 *   pluginSdkApp` with a test implementation of the `@omnyo/plugin-sdk/app`
 *   surface (the same seam `omnyo plugin build` shims to the real app). The
 *   `@omnyo/plugin-sdk/app` exports look the runtime up when they are called
 *   or rendered, so import order does not matter: install the runtime any time
 *   before the first hook runs ({@link loadPluginApp} and {@link renderSlot}
 *   install it for you).
 * - {@link loadPluginApp} runs the definition's setup against a validating
 *   collector (ported from the Omnyo app's interpreter, same error messages)
 *   and returns the typed slot registrations.
 * - {@link renderSlot} mounts one registration's component with mock hook
 *   backends: rpc as a method→handler map with a call log, realtime as a
 *   channel you can push events into, settings/context as plain values, and
 *   navigate/composer as recorders. Its `behavior`, `inspection`, and
 *   `lifecycle` views separate host inputs, assertions, and mount controls;
 *   the existing direct members remain aliases.
 *
 * Add `// @vitest-environment jsdom` to test files using renderSlot.
 */

// ---------------------------------------------------------------------------
// The test-side hook environment (one per renderSlot mount).
// ---------------------------------------------------------------------------

export interface RpcCall {
  method: string;
  input: unknown;
}

/** One recorded `useSdk()` call, as `"<area>.<method>"` plus its arguments. */
export interface SdkCall {
  method: string;
  args: unknown[];
}

type PluginSdkFakeTree<T> = {
  [Key in keyof T]?: T[Key] extends (...args: never[]) => unknown
    ? T[Key]
    : PluginSdkFakeTree<T[Key]>;
};

/**
 * Nested partial fakes for `useSdk()`, mirroring the client's areas and
 * sub-areas (`{ threads: { queuedMessages: { create } } }`). Provide only the
 * methods the slot calls; a call to anything else throws with the missing
 * dot-path so the test fails loudly instead of returning undefined.
 */
export type PluginSdkTestFakes =
  PluginSdkFakeTree<experimental_PluginBrowserSdk>;

export type NavigateCall =
  | {
      method: "experimental_openPaneBeside";
      options: ExperimentalPaneContentDragOptions;
    }
  | {
      method: "toThread";
      threadId: string;
      options?: Parameters<experimental_AppNavigate["toThread"]>[1];
    }
  | {
      method: "experimental_prefetchThreadOpen";
      threadId: string;
    }
  | { method: "toProject"; projectId: string }
  | { method: "experimental_openProjectCreator" }
  | {
      method: "toPluginPanel";
      path: string;
      options?: Parameters<experimental_AppNavigate["toPluginPanel"]>[1];
    }
  | {
      method: "experimental_navigateToPath";
      path: string;
      options?: Parameters<
        NonNullable<experimental_AppNavigate["experimental_navigateToPath"]>
      >[1];
    }
  | {
      method: "toCompose";
      options?: Parameters<experimental_AppNavigate["toCompose"]>[0];
    }
  | {
      method: "openThreadPanel";
      options: Parameters<experimental_AppNavigate["openThreadPanel"]>[0];
    }
  | { method: "openUrl"; url: string }
  | {
      method: "experimental_openFilePreview";
      options: ExperimentalFileOpenOptions;
    }
  | {
      method: "experimental_openFileExternally";
      options: ExperimentalFileOpenOptions;
    }
  | {
      method: "experimental_openTerminal";
      options: Parameters<
        experimental_AppNavigate["experimental_openTerminal"]
      >[0];
    };

export interface ExperimentalFixedTabOpenCall {
  surface: ExperimentalOpenFixedTabOptions<JsonValue>["surface"];
  panelId: string;
  tabId: string;
  target?: JsonValue;
}

export interface ComposerLog {
  /** Latest plain text in this isolated composer scope. */
  readonly text: string;
  /**
   * Latest text and mention pills, as `useComposer().draft` reports them.
   * The harness composer has no caret, so cursor inserts land at the end.
   */
  readonly draft: ComposerDraftSnapshot;
  /** The key `useComposer().key` reports for the current scope. */
  readonly key: string;
  /** Latest host-provided composer scope. */
  readonly scope: PluginComposerScope;
  /** Current picker snapshot, or null for a composer without pickers. */
  readonly selection: ComposerSelection | null;
  readonly attachmentCount: number;
  /** Latest host-rendered text effect requested by the plugin. */
  textEffect: PluginComposerTextEffect | null;
  textEffectCalls: Array<PluginComposerTextEffect | null>;
  /** Latest suggested next message the plugin asked the composer to show. */
  suggestion: ExperimentalComposerSuggestion | null;
  suggestionCalls: Array<ExperimentalComposerSuggestion | null>;
  /** Whether this plugin currently holds the composer input lock. */
  inputLocked: boolean;
  inputLockCalls: boolean[];
  quotes: string[];
  mentions: PluginComposerMention[];
  focusCount: number;
  /**
   * Every `submit` the plugin ran, in order. The harness composer has no
   * submit pipeline of its own, so it records the options and clears the
   * draft — enough to assert what a picker scheduled and that it tidied up.
   */
  submits: ComposerSubmitOptions[];
  /**
   * Every `setSelection` the harness composer accepted, in order. The
   * harness has no pickers of its own, so it merges accepted fields into
   * its current selection and returns that snapshot. A thread drops
   * project and environment because it has no pickers for them. The
   * queued-message scope rejects, as the app does.
   */
  selections: ComposerSelection[];
}

interface TestComposerStore {
  api: PluginComposerApi;
  apiList: readonly PluginComposerApi[];
  getAttachmentCount(): number;
  getLayout(): "expanded" | "compact";
  getRun(): { isRunning: boolean; isSubmitting: boolean };
  getScope(): PluginComposerScope;
  getText(): string;
  getVersionSnapshot(): number;
  subscribe(listener: () => void): () => void;
}

interface SlotEnv {
  resourceScope: object;
  threadBootstrapData: Readonly<
    Record<string, import("../app-contract.js").ExperimentalThreadBootstrapData>
  >;
  rpcClient: PluginRpcClient;
  rpcCalls: RpcCall[];
  realtimeHandlers: Map<string, Set<(payload: unknown) => void>>;
  realtimeConnection: TestRealtimeConnectionStore;
  settingsState: PluginSettingsState;
  appContext: experimental_AppContext;
  visibleAppContext: ExperimentalVisibleAppContext;
  pluginId: string;
  questionFormHost: ExperimentalQuestionFormHost;
  navigate: experimental_AppNavigate;
  navigateCalls: NavigateCall[];
  appPanel: ExperimentalAppPanel;
  actionHistory: TestActionHistoryStore;
  viewState: Map<string, JsonValue>;
  viewStateEntrySlots: Set<string>;
  experimental_fixedTabOpenCalls: ExperimentalFixedTabOpenCall[];
  fixedTabTarget: TestFixedTabTargetStore;
  composer: TestComposerStore;
  composerLog: ComposerLog;
  threadWork: Readonly<
    Record<string, ReturnType<PluginSdkApp["experimental_useThreadWork"]>>
  >;
  inboxSnapshot: ReturnType<PluginSdkApp["experimental_useInboxSnapshot"]>;
  windowOpenItems: ExperimentalWindowOpenItems;
  projectSidebarItems: readonly import("../app-contract.js").ExperimentalProjectSidebarGroup[];
  sidebarThreads: PluginSidebarThreadsState;
  chatSelection: TestChatSelectionStore;
  pageBreadcrumbWrites: (readonly ExperimentalPageBreadcrumb[] | null)[];
  threadGroupActionCalls: ThreadGroupActionCall[];
  sidebarActionCalls: SidebarActionCall[];
  environmentArchiveCalls: string[];
  threadActions: TestThreadActionsResolver;
  threadActionRegistrations: readonly PluginThreadActionRegistrationInfo[];
  sidebarPullRequests: ReadonlyMap<string, PluginSidebarPullRequest>;
  sidebarDraftThreadIds: ReadonlySet<string>;
  sidebarRowStatuses: ReadonlyMap<string, PluginSidebarThreadRowStatus>;
  sidebarShortcuts: ReadonlyMap<string, PluginSidebarThreadShortcut>;
  sidebarSplitLayout: PluginSidebarSplitLayout | null;
  environmentProviders: PluginEnvironmentProvidersState;
  sdk: experimental_PluginBrowserSdk;
  sdkCalls: SdkCall[];
  providers: PluginProvidersState;
  codeTheme: PluginCodeThemeState;
  branchesState: BranchesState;
  checkoutState: CheckoutState;
  threadGit: ExperimentalThreadGit | null;
  threadInspector: ExperimentalThreadInspectorState;
  projectScope: ExperimentalProjectScope;
}

/**
 * The test stand-in for Omnyo's single undo history. `undo` and `redo` replay the
 * newest entry the way Cmd+Z and Cmd+Shift+Z do; the label lists are oldest
 * first.
 */
export interface ExperimentalTestActionHistory {
  readonly undoLabels: string[];
  readonly redoLabels: string[];
  undo(): Promise<void>;
  redo(): Promise<void>;
}

interface TestActionHistoryStore extends ExperimentalTestActionHistory {
  record(entry: ExperimentalActionHistoryEntry): void;
  subscribe(listener: () => void): () => void;
  getVersion(): number;
}

interface SubscribableStore<T> {
  getSnapshot(): T;
  setSnapshot(next: T): void;
  notify(): void;
  subscribe(listener: () => void): () => void;
}

function createSubscribableStore<T>(initial: T): SubscribableStore<T> {
  let snapshot = initial;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  return {
    getSnapshot: () => snapshot,
    setSnapshot(next) {
      snapshot = next;
      notify();
    },
    notify,
    subscribe(listener) {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };
}

function createTestActionHistory(): TestActionHistoryStore {
  let undoStack: ExperimentalActionHistoryEntry[] = [];
  let redoStack: ExperimentalActionHistoryEntry[] = [];
  const versionStore = createSubscribableStore(0);

  const changed = () => {
    versionStore.setSnapshot(versionStore.getSnapshot() + 1);
  };

  const replay = async (direction: "undo" | "redo") => {
    const entry = (direction === "undo" ? undoStack : redoStack).at(-1);

    if (entry === undefined) return;

    if (direction === "undo") undoStack = undoStack.slice(0, -1);
    else redoStack = redoStack.slice(0, -1);
    await act(async () => {
      changed();
      await entry[direction]();

      if (direction === "undo") redoStack = [...redoStack, entry];
      else undoStack = [...undoStack, entry];
      changed();
    });
  };

  return {
    get undoLabels() {
      return undoStack.map((entry) => entry.label);
    },
    get redoLabels() {
      return redoStack.map((entry) => entry.label);
    },
    record(entry) {
      undoStack = [...undoStack, entry];
      redoStack = [];
      changed();
    },
    undo: () => replay("undo"),
    redo: () => replay("redo"),
    subscribe: versionStore.subscribe,
    getVersion: versionStore.getSnapshot,
  };
}

interface TestFixedTabTargetStore {
  clear(sequence: number): void;
  getSnapshot(): {
    panelId: string;
    sequence: number;
    tabId: string;
    target: JsonValue;
  } | null;
  subscribe(listener: () => void): () => void;
}

/**
 * What `experimental_useThreadActions(thread)` returns in a test, in menu
 * order; the host's own actions are not emulated. `requestRename` is the
 * caller's rename editor (a no-op when it passed none), for entries whose
 * `run` renames. The fake applies `keys`. Omitted → an empty list. The fake
 * `experimental_ThreadActionsMenu` opens on a trigger click and the fake
 * context menu on right-click; each lists these entries and its `inline`
 * items as `menuitem` buttons, and closes after one runs (calling
 * `onOpenChange(false)` and `onCloseAutoFocus`).
 */
export type TestThreadActionsResolver = (
  thread: PluginThreadActionTarget,
  options: { requestRename(threadId: string): void },
) => readonly PluginThreadActionEntry[];

/** One recorded `experimental_useThreadGroupActions()` call. */
export type ThreadGroupActionCall =
  | { action: "group"; threadIds: readonly string[] }
  | { action: "rename"; groupId: string; name: string }
  | { action: "ungroup"; groupId: string }
  | { action: "move"; threadId: string; groupId: string | null };

interface TestChatSelectionStore {
  getSnapshot(): readonly string[];
  publish(threadIds: readonly string[]): void;
  replace(threadIds: readonly string[]): void;
  subscribe(listener: () => void): () => void;
}

function createChatSelectionStore(
  initial: readonly string[],
  writes: (readonly string[])[],
): TestChatSelectionStore {
  const store = createSubscribableStore<readonly string[]>([...initial]);

  const replace = (threadIds: readonly string[]) => {
    store.setSnapshot([...threadIds]);
  };

  return {
    getSnapshot: store.getSnapshot,
    publish(threadIds) {
      writes.push([...threadIds]);
      replace(threadIds);
    },
    replace,
    subscribe: store.subscribe,
  };
}

let activeChatSelection: TestChatSelectionStore | null = null;

/** @internal One recorded `experimental_useSidebarThreadActions()` call; kept for plugins built against older SDKs. */
export interface SidebarActionCall {
  method: keyof PluginSidebarThreadActions;
  threadId?: string;
  environmentId?: string;
  options?: Record<string, unknown>;
  title?: string;
  pinned?: boolean;
  read?: boolean;
}

function testComposerKey(scope: PluginComposerScope): string {
  switch (scope.kind) {
    case "thread":
      return `test-composer:thread:${scope.threadId}`;
    case "queued-message":
      return `test-composer:queued-message:${scope.threadId}:${scope.queuedMessageId}`;
    case "new-thread":
      return `test-composer:new-thread:${scope.projectId ?? ""}`;
  }
}

function testComposerMentionText(mention: ComposerMention): string {
  switch (mention.kind) {
    case "thread":
      return `@thread:${mention.threadId}`;
    case "project":
      return `@project:${mention.projectId}`;
    case "section":
      return `@section:${mention.sectionId}`;
    case "command":
      return `${mention.trigger}${mention.name}`;
    case "plugin":
    case "attachment":
      return `@${mention.label}`;
    case "path": {
      const path =
        mention.source === "thread-storage"
          ? `thread-storage:${mention.path}`
          : mention.path;

      return `@${path}${mention.entryKind === "directory" && !path.endsWith("/") ? "/" : ""}`;
    }
  }
}

function createSdkFakeNode(
  provided: unknown,
  path: string,
  calls: SdkCall[],
): unknown {
  const callable = function sdkFakeNode() {};

  return new Proxy(callable, {
    apply(_target, _thisArg, args: unknown[]) {
      calls.push({ method: path, args });

      if (typeof provided !== "function") {
        throw new Error(
          `no sdk fake for "${path}" — add it to renderSlot options.sdk`,
        );
      }

      return (provided as (...input: unknown[]) => unknown)(...args);
    },
    get(_target, key) {
      if (typeof key !== "string" || key === "then") return undefined;

      const next =
        provided !== null &&
        typeof provided === "object" &&
        !Array.isArray(provided)
          ? (provided as Record<string, unknown>)[key]
          : undefined;

      return createSdkFakeNode(
        next,
        path === "" ? key : `${path}.${key}`,
        calls,
      );
    },
  });
}

function createSdkFake(
  fakes: PluginSdkTestFakes,
  calls: SdkCall[],
): experimental_PluginBrowserSdk {
  return createSdkFakeNode(fakes, "", calls) as experimental_PluginBrowserSdk;
}

function TestThreadTitle({ threadId }: { threadId: string }) {
  const env = useSlotEnv("ThreadTitle");
  const thread = env.sidebarThreads.threads.find((row) => row.id === threadId);

  if (thread === undefined) return null;

  return <span data-thread-title={threadId}>{thread.displayTitle}</span>;
}

/**
 * `experimental_ThreadStatusGlyph` draws nothing for "none" without a row
 * status, and otherwise exposes what the row asked for as data attributes:
 * the indicator (or "archived"), the row status label and tone, the size,
 * and the subagent count.
 */
function TestThreadStatusGlyph({
  indicator,
  archived = false,
  rowStatus = null,
  hideIdleDraftLabel = false,
  size = "default",
  experimental_subagents,
}: PluginThreadStatusGlyphProps) {
  return (
    <span
      data-thread-status-glyph={archived ? "archived" : indicator}
      data-row-status={rowStatus?.label}
      data-row-status-tone={rowStatus?.tone}
      data-hide-idle-draft-label={hideIdleDraftLabel ? "" : undefined}
      data-size={size}
      data-subagents={experimental_subagents}
    />
  );
}

function SlotLifecycleGuard({
  children,
  onUnmount,
}: {
  children: ReactNode;
  onUnmount: () => void;
}) {
  useEffect(() => () => onUnmount(), [onUnmount]);

  return children;
}

interface TestRealtimeConnectionStore {
  getSnapshot(): PluginRealtimeConnectionState;
  subscribe(listener: () => void): () => void;
  setState(state: PluginRealtimeConnectionState): void;
}

const SlotEnvContext = createContext<SlotEnv | null>(null);

const NO_THREAD_ACTIONS: TestThreadActionsResolver = () => [];

const NO_THREAD_ACTION_REGISTRATIONS: readonly PluginThreadActionRegistrationInfo[] =
  [];

function noRenameEditor(): void {}

function useTestThreadActions(
  hook: string,
  thread: PluginThreadActionTarget,
  options?: PluginThreadActionsOptions,
): readonly PluginThreadActionEntry[] {
  const entries = useSlotEnv(hook).threadActions(thread, {
    requestRename: options?.requestRename ?? noRenameEditor,
  });

  const keys = options?.keys;

  if (keys === undefined) return entries;

  return keys.flatMap((key) => {
    const entry = entries.find((candidate) => candidate.key === key);

    return entry === undefined ? [] : [entry];
  });
}

function TestThreadActionsMenuItems({
  hook,
  thread,
  inline = [],
  requestRename,
  onClose,
}: {
  hook: string;
  thread: PluginThreadActionTarget;
  inline?: PluginThreadActionsMenuProps["inline"];
  requestRename?: (threadId: string) => void;
  onClose: () => void;
}) {
  const rename = requestRename ?? noRenameEditor;
  const entries = useTestThreadActions(hook, thread, { requestRename: rename });

  const rows = [
    ...entries.map((entry) => ({
      key: entry.key,
      action: entry.action,
      run: () => entry.action.run(),
    })),
    ...inline.map((item) => ({
      key: item.key,
      action: item.action,
      run: () => item.action.run({ requestRename: rename }),
    })),
  ];

  return (
    <div role="menu" aria-label="Thread actions">
      {rows.map((row) => (
        <button
          key={row.key}
          type="button"
          role="menuitem"
          data-thread-action={row.key}
          disabled={row.action.disabled}
          onClick={() => {
            void row.run();
            onClose();
          }}
        >
          {row.action.label}
        </button>
      ))}
    </div>
  );
}

function useTestMenuOpenState({
  onOpenChange,
  onCloseAutoFocus,
}: {
  onOpenChange?: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const [open, setOpen] = useState(false);

  return {
    open,
    show: () => {
      setOpen(true);
      onOpenChange?.(true);
    },
    close: () => {
      setOpen(false);
      onOpenChange?.(false);
      onCloseAutoFocus?.(new Event("focus", { cancelable: true }));
    },
  };
}

const TEST_TRIGGER_HOST_CLASS = "omnyo-test-thread-actions-trigger";

function TestThreadActionsMenu({
  thread,
  trigger,
  inline,
  requestRename,
  onOpenChange,
  onCloseAutoFocus,
}: PluginThreadActionsMenuProps) {
  const menu = useTestMenuOpenState({ onOpenChange, onCloseAutoFocus });
  const triggerElement = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const element = triggerElement.current;

    if (element?.getAttribute("aria-haspopup") !== "menu") {
      throw new Error(
        "experimental_ThreadActionsMenu: `trigger` must spread the props and ref it receives onto the button it renders, or the menu never opens",
      );
    }

    if (!element.classList.contains(TEST_TRIGGER_HOST_CLASS)) {
      throw new Error(
        "experimental_ThreadActionsMenu: `trigger` replaced the host's className; merge props.className into its own",
      );
    }
  });

  return (
    <span data-testid="omnyo-thread-actions-menu" data-thread-id={thread.id}>
      {trigger({
        ref: triggerElement,
        type: "button",
        className: TEST_TRIGGER_HOST_CLASS,
        "aria-haspopup": "menu",
        "aria-expanded": menu.open,
        onClick: menu.show,
      })}
      {menu.open ? (
        <TestThreadActionsMenuItems
          hook="experimental_ThreadActionsMenu"
          thread={thread}
          inline={inline}
          requestRename={requestRename}
          onClose={menu.close}
        />
      ) : null}
    </span>
  );
}

function TestThreadActionsContextMenu({
  thread,
  children,
  inline,
  requestRename,
  onOpenChange,
  onCloseAutoFocus,
  disabled,
  dragging,
}: PluginThreadActionsContextMenuProps) {
  const menu = useTestMenuOpenState({ onOpenChange, onCloseAutoFocus });

  return (
    <div
      data-testid="omnyo-thread-actions-context-menu"
      data-thread-id={thread.id}
      data-disabled={disabled === true ? "true" : "false"}
      data-dragging={dragging === true ? "true" : "false"}
      className="contents"
      onContextMenu={(event) => {
        if (disabled === true || dragging === true) return;
        event.preventDefault();
        menu.show();
      }}
    >
      {children}
      {menu.open ? (
        <TestThreadActionsMenuItems
          hook="experimental_ThreadActionsContextMenu"
          thread={thread}
          inline={inline}
          requestRename={requestRename}
          onClose={menu.close}
        />
      ) : null}
    </div>
  );
}

function useSlotEnv(hook: string): SlotEnv {
  const env = useContext(SlotEnvContext);

  if (!env) {
    throw new Error(
      `${hook}() needs the test slot environment — mount the component via renderSlot(...) from @omnyo/plugin-sdk/testing/app`,
    );
  }

  return env;
}

function useStoreSnapshot<T>(store: {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}): T {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}

function slotPropHook<K extends keyof SlotEnv>(
  hook: string,
  key: K,
): () => SlotEnv[K] {
  return () => useSlotEnv(hook)[key];
}

// ---------------------------------------------------------------------------
// The fake @omnyo/plugin-sdk/app runtime.
// ---------------------------------------------------------------------------

/** Same shape (and checks) as the Omnyo app's real definePluginApp. */
function definePluginApp(setup: PluginAppSetup): PluginAppDefinition {
  if (typeof setup !== "function") {
    throw new Error("definePluginApp expects a setup function");
  }

  return Object.freeze({ __omnyoPluginApp: true as const, setup });
}

function isPluginAppDefinition(value: unknown): value is PluginAppDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { __omnyoPluginApp?: unknown }).__omnyoPluginApp === true &&
    typeof (value as { setup?: unknown }).setup === "function"
  );
}

/**
 * Stand-in for the host-owned ThreadChat component: a recognizable stub that
 * records every public prop as a data attribute so plugin tests can assert
 * what their slot component passed without the real chat engine.
 * `leadingContent` renders inside the stub; each `messageActions` entry
 * renders as a button (`data-testid="Omnyo-thread-chat-action-<id>"`) that
 * invokes its `run` with a synthetic assistant message reference, so plugin
 * tests can drive the action without the real timeline.
 */
function TestThreadChat({
  threadId,
  variant = "full",
  layout = "contained",
  focusRequest,
  permissionPolicy = "inherit",
  className,
  leadingContent,
  messageActions,
}: ThreadChatProps) {
  return (
    <div
      data-testid="omnyo-thread-chat"
      data-thread-id={threadId}
      data-variant={variant}
      data-layout={layout}
      data-focus-request={focusRequest ?? 0}
      data-permission-policy={permissionPolicy}
      data-message-actions={(messageActions ?? [])
        .map((action) => action.id)
        .join(" ")}
      className={className}
    >
      {leadingContent === undefined ? null : (
        <div data-testid="omnyo-thread-chat-leading-content">
          {leadingContent}
        </div>
      )}
      ThreadChat stub ({threadId})
      {(messageActions ?? []).map((action) => (
        <button
          key={action.id}
          type="button"
          data-testid={`omnyo-thread-chat-action-${action.id}`}
          data-roles={action.roles === undefined ? "" : action.roles.join(" ")}
          onClick={() => {
            void action.run({
              id: "test-message",
              threadId,
              role: action.roles?.[0] ?? "assistant",
              text: "test message text",
              sourceSeqEnd: 1,
              experimental_messageSeq: 1,
            });
          }}
        >
          {action.title}
        </button>
      ))}
    </div>
  );
}

/**
 * Stand-in for the host-owned Markdown renderer: emits the raw source in a
 * recognizable wrapper so plugin tests can assert what content they passed
 * without the real renderer.
 */
function TestMarkdown({ content, className }: MarkdownProps) {
  return (
    <div data-testid="omnyo-markdown" className={className}>
      {content}
    </div>
  );
}

/** Anchor-faithful stand-in backed by the same navigation recorder as the hook. */
function TestUrlLink({
  href,
  onClick,
  rel,
  target,
  ...anchorProps
}: UrlLinkProps) {
  const navigate = useSlotEnv("UrlLink").navigate;
  const normalizedTarget = target?.toLowerCase();

  const opensNewBrowsingContext =
    normalizedTarget !== undefined &&
    normalizedTarget !== "" &&
    normalizedTarget !== "_self" &&
    normalizedTarget !== "_parent" &&
    normalizedTarget !== "_top" &&
    normalizedTarget !== "_unfencedtop";

  const relTokens = rel?.split(/\s+/u).filter(Boolean) ?? [];
  const normalizedRelTokens = relTokens.map((token) => token.toLowerCase());

  const resolvedRel =
    opensNewBrowsingContext && !normalizedRelTokens.includes("opener")
      ? [
          ...relTokens,
          ...(normalizedRelTokens.includes("noopener") ? [] : ["noopener"]),
          ...(normalizedRelTokens.includes("noreferrer") ? [] : ["noreferrer"]),
        ].join(" ")
      : rel;

  return (
    <a
      {...anchorProps}
      href={href}
      target={target}
      rel={resolvedRel}
      onClick={(event: ReactMouseEvent<HTMLAnchorElement>) => {
        onClick?.(event);

        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.currentTarget.hasAttribute("download") ||
          event.currentTarget.hasAttribute("target")
        ) {
          return;
        }

        if (navigate.openUrl(href)) event.preventDefault();
      }}
    />
  );
}

/** Anchor-faithful file-link stand-in backed by the navigation recorder. */
function TestFileLink({
  target,
  location = null,
  onClick,
  ...anchorProps
}: ExperimentalFileLinkProps) {
  const navigate = useSlotEnv("experimental_FileLink").navigate;
  const options = normalizeExperimentalFileOpenOptions({ target, location });

  const href =
    options === null
      ? undefined
      : `./${encodeURIComponent(options.target.path)}`;

  return (
    <a
      {...anchorProps}
      href={href}
      onClick={(event: ReactMouseEvent<HTMLAnchorElement>) => {
        onClick?.(event);

        if (
          options === null ||
          event.defaultPrevented ||
          event.button !== 0 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.currentTarget.hasAttribute("download")
        ) {
          return;
        }

        event.preventDefault();
        navigate.experimental_openFilePreview(options);
      }}
    />
  );
}

/**
 * Stand-in for the host-owned new chat composer: a textarea plus a submit
 * button that calls `onSubmit` with a fixed, obviously-synthetic request, so
 * plugin tests can drive the create path without the real compose surface.
 */
function TestNewThreadComposer(props: NewThreadComposerProps) {
  const {
    defaultProjectId,
    defaultProviderId,
    defaultModel,
    defaultReasoningLevel,
    defaultServiceTier,
    defaultPermissionMode,
    defaultEnvironment,
    initialPrompt,
    placeholder,
    layout = "contained",
    experimental_selectionLayout: selectionLayout = "footer",
    focusRequest,
    className,
    draftKey,
  } = props;

  const [text, setText] = useState(initialPrompt ?? "");

  return (
    <div
      data-testid="omnyo-new-thread-composer"
      data-default-project-id={defaultProjectId ?? ""}
      data-default-provider-id={defaultProviderId ?? ""}
      data-default-model={defaultModel ?? ""}
      data-default-reasoning-level={defaultReasoningLevel ?? ""}
      data-default-service-tier={defaultServiceTier ?? ""}
      data-default-permission-mode={defaultPermissionMode ?? ""}
      data-default-environment={
        defaultEnvironment === undefined
          ? ""
          : JSON.stringify(defaultEnvironment)
      }
      data-layout={layout}
      data-selection-layout={selectionLayout}
      data-focus-request={focusRequest ?? 0}
      data-draft-key={draftKey ?? ""}
      className={className}
    >
      <textarea
        data-testid="omnyo-new-thread-composer-input"
        placeholder={placeholder}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <button
        type="button"
        data-testid="omnyo-new-thread-composer-submit"
        onClick={() => {
          // Untouched submits echo the `default*` seeds back, mirroring the
          // real composer's round-trip guarantee so plugin tests can cover
          // the store-then-restore pattern.
          const request: NewThreadRequest = {
            projectId: defaultProjectId ?? "project-test",
            providerId: defaultProviderId ?? "codex",
            model: defaultModel ?? "gpt-5",
            reasoningLevel: defaultReasoningLevel ?? "medium",
            permissionMode: defaultPermissionMode ?? "auto",
            ...(defaultServiceTier !== undefined
              ? { serviceTier: defaultServiceTier }
              : {}),
            executionInputSources: {},
            environment: defaultEnvironment ?? { type: "project-default" },
            input: [{ type: "text", text, mentions: [] }],
          };

          if (props.experimental_pendingChat !== undefined) {
            const pendingChat = props.experimental_pendingChat;
            pendingChat.onOpen?.();
            void pendingChat.spawn(request).catch((error: unknown) => {
              pendingChat.onError?.(error);
            });
          } else {
            void props.onSubmit(request);
          }
        }}
      >
        Start thread
      </button>
    </div>
  );
}

function TestProviderModelPicker({
  value,
  onChange,
  routing,
  allowProviderChange = true,
  align = "start",
  disabled,
  className,
}: ExperimentalProviderModelPickerProps) {
  const [draft, setDraft] = useState(value);
  const { providerId, model, reasoningLevel, serviceTier } = value;
  useEffect(
    () =>
      setDraft({
        providerId,
        model,
        reasoningLevel,
        ...(serviceTier === undefined ? {} : { serviceTier }),
      }),
    [providerId, model, reasoningLevel, serviceTier],
  );

  const reasoningLevels = [
    "none",
    "low",
    "medium",
    "high",
    "xhigh",
    "ultracode",
    "max",
    "ultra",
  ] as const;

  return (
    <div
      data-testid="omnyo-provider-model-picker"
      data-routing-kind={routing?.kind ?? "primary"}
      data-routing-id={
        routing === undefined
          ? ""
          : routing.kind === "host"
            ? routing.hostId
            : routing.environmentId
      }
      data-disabled={disabled ? "true" : "false"}
      data-provider-change-allowed={allowProviderChange ? "true" : "false"}
      data-align={align}
      className={className}
    >
      <fieldset disabled={disabled} className="contents">
        <input
          aria-label="Provider ID"
          disabled={!allowProviderChange}
          value={draft.providerId}
          onChange={(event) =>
            setDraft((current) => ({
              ...current,
              providerId: event.target.value,
            }))
          }
        />
        <input
          aria-label="Model"
          value={draft.model}
          onChange={(event) =>
            setDraft((current) => ({ ...current, model: event.target.value }))
          }
        />
        <input
          aria-label="Reasoning level"
          value={draft.reasoningLevel}
          onChange={(event) => {
            const reasoningLevel = reasoningLevels.find(
              (candidate) => candidate === event.target.value,
            );

            if (reasoningLevel === undefined) return;
            setDraft((current) => ({ ...current, reasoningLevel }));
          }}
        />
        <select
          aria-label="Service tier"
          value={draft.serviceTier ?? ""}
          onChange={(event) =>
            setDraft((current) => {
              const serviceTier = event.target.value;

              if (serviceTier === "") {
                const next = { ...current };
                delete next.serviceTier;

                return next;
              }

              return { ...current, serviceTier };
            })
          }
        >
          <option value="">Unsupported</option>
          <option value="default">Default</option>
          <option value="fast">Fast</option>
        </select>
        <button type="button" onClick={() => onChange(draft)}>
          Apply execution selection
        </button>
      </fieldset>
    </div>
  );
}

function TestBranchPicker({
  hostId,
  projectId,
  value,
  onChange,
  label,
  placeholder,
  disabled,
}: BranchPickerProps) {
  const inert = hostId === null || projectId === null || disabled === true;

  return (
    <div
      data-testid="omnyo-branch-picker"
      data-host-id={hostId ?? ""}
      data-project-id={projectId ?? ""}
      data-disabled={inert ? "true" : "false"}
    >
      <input
        aria-label={label ?? "Branch"}
        placeholder={placeholder ?? "Select branch"}
        disabled={inert}
        value={value ?? ""}
        onChange={(event) => {
          const next = event.target.value;

          if (next.length === 0) {
            onChange(null);
          } else {
            onChange(next);
          }
        }}
      />
    </div>
  );
}

/**
 * Stand-in for the host-owned merge base picker: a recognizable button with
 * the requested alignment and no branch loading.
 */
function TestThreadMergeBasePicker({
  align = "end",
  className,
}: ExperimentalThreadMergeBasePickerProps) {
  return (
    <button
      type="button"
      data-testid="omnyo-thread-merge-base-picker"
      data-align={align}
      className={className}
    >
      Merge base
    </button>
  );
}

function TestPermissionModePicker({
  providerId,
  value,
  onChange,
  routing,
  align = "end",
  disabled,
  className,
}: ExperimentalPermissionModePickerProps) {
  return (
    <select
      aria-label="Permission mode"
      value={value}
      disabled={disabled}
      data-testid="omnyo-permission-mode-picker"
      data-provider-id={providerId}
      data-align={align}
      data-routing-kind={routing?.kind ?? "primary"}
      data-routing-id={
        routing === undefined
          ? ""
          : routing.kind === "host"
            ? routing.hostId
            : routing.environmentId
      }
      className={className}
      onChange={(event) => {
        const permissionMode = event.target.value;

        if (
          permissionMode === "accept-edits" ||
          permissionMode === "auto" ||
          permissionMode === "full"
        ) {
          onChange(permissionMode);
        }
      }}
    >
      <option value="accept-edits">Accept Edits</option>
      <option value="auto">Approve for me</option>
      <option value="full">Full Access</option>
    </select>
  );
}

/**
 * Stand-in for the host-owned voice input textarea: a plain controlled
 * textarea with no microphone, matching a host where voice input is
 * unavailable.
 */
function TestVoiceInputTextarea({
  onValueChange,
  onVoiceInputActiveChange: _onVoiceInputActiveChange,
  ...props
}: ExperimentalVoiceInputTextareaProps) {
  return (
    <textarea
      {...props}
      onChange={(event) => onValueChange(event.target.value)}
    />
  );
}

/**
 * Stand-in for the host-owned source viewer: emits the raw source in a
 * recognizable wrapper carrying the resolved presentation, so plugin tests can
 * assert what they asked the host to render without the real highlighter.
 */
function TestSourceCode({
  content,
  path,
  overflow = "scroll",
  highlightedLines = null,
  className,
}: SourceCodeProps) {
  return (
    <pre
      data-testid="omnyo-source-code"
      data-path={path}
      data-overflow={overflow}
      data-highlighted-lines={
        highlightedLines === null
          ? ""
          : `${highlightedLines.start}-${highlightedLines.end}`
      }
      className={className}
    >
      {content}
    </pre>
  );
}

/**
 * Stand-in for the host-owned diff viewer: emits the raw patch in a
 * recognizable wrapper carrying the resolved presentation.
 */
function TestDiff({
  patch,
  path,
  view = "unified",
  overflow = "scroll",
  showLineNumbers = true,
  experimental_fullFileContents,
  className,
}: DiffProps) {
  return (
    <pre
      data-testid="omnyo-diff"
      data-path={path}
      data-view={view}
      data-overflow={overflow}
      data-show-line-numbers={showLineNumbers ? "true" : "false"}
      data-has-full-file-contents={
        experimental_fullFileContents === undefined ? "false" : "true"
      }
      className={className}
    >
      {patch}
    </pre>
  );
}

type TestClipboard = (
  content: ExperimentalClipboardContent,
) => Promise<boolean>;

let activeClipboard: TestClipboard | null = null;

function captureClipboardWrites(
  result: TestClipboard | undefined,
): ExperimentalClipboardContent[] {
  const writes: ExperimentalClipboardContent[] = [];
  activeClipboard = (content) => {
    writes.push({ ...content });

    return result?.(content) ?? Promise.resolve(true);
  };

  return writes;
}

interface TestResourceScope {
  consumers: number;
  client: QueryClient | null;
}

const resourceScopes = new WeakMap<object, TestResourceScope>();

function retainResourceScope(key: object): () => void {
  const scope = resourceScopes.get(key) ?? { consumers: 0, client: null };
  scope.consumers += 1;
  resourceScopes.set(key, scope);
  let released = false;

  return () => {
    if (released) return;
    released = true;
    scope.consumers -= 1;

    if (scope.consumers > 0) return;
    resourceScopes.delete(key);
    const client = scope.client;
    // Child query observers unsubscribe after the parent unmount guard.

    if (client) queueMicrotask(() => client.clear());
  };
}

const testPluginSdkApp = {
  experimental_useErrorReporter: function useErrorReporter() {
    const { pluginId } = useSlotEnv("experimental_useErrorReporter");

    return useCallback(
      (operation: string, cause: unknown) => {
        const original =
          cause instanceof Error ? cause : new Error(String(cause));

        const errorId = crypto.randomUUID().replaceAll("-", "");

        return Object.assign(
          new Error(`${original.message} · Error ID ${errorId}`, { cause }),
          {
            errorId,
            operation,
            pluginId,
            status: null,
            stage: "resource" as const,
          },
        );
      },
      [pluginId],
    );
  },
  usePluginResource<T>(options: PluginResourceOptions<T>) {
    const env = useSlotEnv("usePluginResource");
    const scope = resourceScopes.get(env.resourceScope);

    if (!scope) throw new Error("Plugin resource scope is not mounted");
    const client = scope.client ?? new QueryClient();
    scope.client = client;

    return usePluginResourceQuery(options, [env.pluginId], client);
  },
  experimental_useProjectSidebarItems: slotPropHook(
    "experimental_useProjectSidebarItems",
    "projectSidebarItems",
  ),
  experimental_useInitialLoadPending: function useInitialLoadPending() {
    useSlotEnv("experimental_useInitialLoadPending");
  },
  experimental_usePageBreadcrumbs: function usePageBreadcrumbs(breadcrumbs) {
    const writes = useSlotEnv(
      "experimental_usePageBreadcrumbs",
    ).pageBreadcrumbWrites;

    const key = JSON.stringify(breadcrumbs);

    useEffect(() => {
      writes.push(
        JSON.parse(key) as readonly ExperimentalPageBreadcrumb[] | null,
      );
    }, [key, writes]);
  },
  definePluginApp,
  useRpc<
    Contract extends PluginRpcContract = PluginRpcContract,
  >(): PluginRpcClient<Contract> {
    return useSlotEnv("useRpc").rpcClient as PluginRpcClient<Contract>;
  },
  experimental_useThreadBootstrapData: function useThreadBootstrapData(
    threadId: string,
    method: string,
  ) {
    return (
      useSlotEnv("experimental_useThreadBootstrapData").threadBootstrapData[
        `${threadId}:${method}`
      ] ?? { status: "unavailable" as const }
    );
  },
  useRealtime(channel: string, handler: (payload: unknown) => void): void {
    const env = useSlotEnv("useRealtime");
    // Latest handler without resubscribing per render, like the host hook.
    const handlerRef = useRef(handler);
    useEffect(() => {
      handlerRef.current = handler;
    });
    useEffect(() => {
      const listener = (payload: unknown) => handlerRef.current(payload);
      let listeners = env.realtimeHandlers.get(channel);

      if (!listeners) {
        listeners = new Set();
        env.realtimeHandlers.set(channel, listeners);
      }

      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    }, [env, channel]);
  },
  useRealtimeConnectionState(): PluginRealtimeConnectionState {
    return useStoreSnapshot(
      useSlotEnv("useRealtimeConnectionState").realtimeConnection,
    );
  },
  useSettings: slotPropHook("useSettings", "settingsState"),
  experimental_useVisibleAppContext: slotPropHook(
    "experimental_useVisibleAppContext",
    "visibleAppContext",
  ),
  experimental_useAppContext: slotPropHook(
    "experimental_useAppContext",
    "appContext",
  ),
  experimental_useInboxSnapshot: slotPropHook(
    "experimental_useInboxSnapshot",
    "inboxSnapshot",
  ),
  experimental_useWindowOpenItems: slotPropHook(
    "experimental_useWindowOpenItems",
    "windowOpenItems",
  ),
  experimental_useThreadWork: function useThreadWork(threadId) {
    const work = useSlotEnv("experimental_useThreadWork").threadWork;

    return threadId === null ? null : (work[threadId] ?? null);
  },
  experimental_usePluginId: slotPropHook(
    "experimental_usePluginId",
    "pluginId",
  ),
  experimental_useQuestionFormHost: slotPropHook(
    "experimental_useQuestionFormHost",
    "questionFormHost",
  ),
  experimental_useAppNavigate: slotPropHook(
    "experimental_useAppNavigate",
    "navigate",
  ),
  experimental_useAppPanel: slotPropHook(
    "experimental_useAppPanel",
    "appPanel",
  ),
  experimental_useActionHistory:
    function useActionHistory(): ExperimentalActionHistory {
      const store = useSlotEnv("experimental_useActionHistory").actionHistory;
      useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
      const canUndo = store.undoLabels.length > 0;
      const canRedo = store.redoLabels.length > 0;

      return useMemo(
        () => ({
          record: (entry) => store.record(entry),
          undo: () => store.undo(),
          redo: () => store.redo(),
          canUndo,
          canRedo,
        }),
        [store, canUndo, canRedo],
      );
    },
  experimental_useViewStateSlot: function useViewStateSlot<
    Value extends JsonValue,
  >(
    slotId: string,
    validate: (value: JsonValue) => value is Value,
  ): ExperimentalViewStateSlot<Value> {
    const { viewState: snapshots, viewStateEntrySlots: entrySlots } =
      useSlotEnv("experimental_useViewStateSlot");

    // Latest guard without a new slot object per render, like the host hook.
    const validateRef = useRef(validate);
    useEffect(() => {
      validateRef.current = validate;
    });

    return useMemo(
      () => ({
        read: () => {
          const value = snapshots.get(slotId);

          return value !== undefined && validateRef.current(value)
            ? value
            : null;
        },
        readEntry: () => {
          const value = entrySlots.has(slotId)
            ? snapshots.get(slotId)
            : undefined;

          return value !== undefined && validateRef.current(value)
            ? value
            : null;
        },
        write: (value) => {
          const serialized = JSON.stringify(value);

          if (serialized.length > 262_144) {
            throw new RangeError(
              `View state is ${serialized.length} characters; the limit is 262144`,
            );
          }

          snapshots.set(slotId, JSON.parse(serialized) as JsonValue);
          entrySlots.add(slotId);
        },
      }),
      [entrySlots, slotId, snapshots],
    );
  },
  experimental_useFixedTabTarget: function useFixedTabTarget<
    Target extends JsonValue,
  >(
    tab: ExperimentalPluginFixedTabReference<Target>,
  ): ExperimentalFixedTabTargetState<Target> | null {
    const store = useSlotEnv("experimental_useFixedTabTarget").fixedTabTarget;
    const state = useStoreSnapshot(store);

    if (
      state === null ||
      state.panelId !== tab.panelId ||
      state.tabId !== tab.id ||
      tab.experimental_target === undefined
    ) {
      return null;
    }

    try {
      if (!tab.experimental_target.validate(state.target)) return null;
    } catch {
      return null;
    }

    return {
      clear: () => store.clear(state.sequence),
      sequence: state.sequence,
      target: state.target,
    };
  },
  useComposer(): PluginComposerApi {
    const composer = useSlotEnv("useComposer").composer;
    useSyncExternalStore(
      composer.subscribe,
      composer.getVersionSnapshot,
      composer.getVersionSnapshot,
    );

    return composer.api;
  },
  useComposers(): readonly PluginComposerApi[] {
    const composer = useSlotEnv("useComposers").composer;
    useSyncExternalStore(
      composer.subscribe,
      composer.getVersionSnapshot,
      composer.getVersionSnapshot,
    );

    return composer.apiList;
  },
  ThreadChat: TestThreadChat,
  experimental_ResponsiveDrawerShell: ({
    open,
    children,
    srLabel,
    labelledBy,
    describedBy,
    contentClassName,
    onOpenChange,
    onEscapeKeyDown,
  }) => (
    <div
      role="dialog"
      aria-label={srLabel}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className={contentClassName}
      hidden={!open}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        onEscapeKeyDown?.(event.nativeEvent);

        if (!event.nativeEvent.defaultPrevented) onOpenChange(false);
      }}
    >
      {children}
    </div>
  ),
  Markdown: TestMarkdown,
  experimental_ImagePreview: ({ src, alt, className }) => (
    <img src={src} alt={alt} className={className} loading="lazy" />
  ),
  experimental_FileLink: TestFileLink,
  experimental_Icon: ({ name, fallback, ...props }) => (
    <span {...props} data-icon={name} data-icon-fallback={fallback} />
  ),
  experimental_ProjectIcon: ({ projectId, ...props }) => (
    <span {...props} aria-hidden="true" data-project-icon={projectId} />
  ),
  experimental_ProviderIcon: ({
    providerKind,
    provider,
    fallback,
    ...props
  }) => (
    <span
      {...props}
      data-provider-kind={providerKind}
      data-provider-id={provider.id}
      data-provider-logo={provider.logoUrl ?? undefined}
      data-provider-glyph={
        (typeof provider.icon === "string"
          ? provider.icon
          : provider.icon?.glyph) ?? undefined
      }
      data-provider-tint={
        provider.strings?.iconTint == null
          ? undefined
          : JSON.stringify(provider.strings.iconTint)
      }
      data-provider-fallback={fallback}
    />
  ),
  UrlLink: TestUrlLink,
  experimental_NewThreadComposer: TestNewThreadComposer,
  experimental_VoiceInputTextarea: TestVoiceInputTextarea,
  experimental_ProviderModelPicker: TestProviderModelPicker,
  experimental_PermissionModePicker: TestPermissionModePicker,
  experimental_BranchPicker: TestBranchPicker,
  experimental_useBranches: slotPropHook(
    "experimental_useBranches",
    "branchesState",
  ),
  experimental_useCheckoutState: slotPropHook(
    "experimental_useCheckoutState",
    "checkoutState",
  ),
  experimental_usePaneContentDrag: function usePaneContentDrag(options) {
    const { navigateCalls } = useSlotEnv("experimental_usePaneContentDrag");

    return {
      canOpenBeside: true,
      openBesideLabel: "Open beside",
      onPointerDown: () => {},
      openBeside: () =>
        navigateCalls.push({ method: "experimental_openPaneBeside", options }),
    };
  },
  experimental_useThreadGit: slotPropHook(
    "experimental_useThreadGit",
    "threadGit",
  ),
  experimental_useThreadInspector: slotPropHook(
    "experimental_useThreadInspector",
    "threadInspector",
  ),
  experimental_useScope: slotPropHook("experimental_useScope", "projectScope"),
  experimental_ThreadMergeBasePicker: TestThreadMergeBasePicker,
  experimental_SourceCode: TestSourceCode,
  experimental_Diff: TestDiff,
  experimental_useSidebarThreads: slotPropHook(
    "experimental_useSidebarThreads",
    "sidebarThreads",
  ),
  experimental_useChatSelection:
    function useChatSelection(): readonly string[] {
      return useStoreSnapshot(
        useSlotEnv("experimental_useChatSelection").chatSelection,
      );
    },
  experimental_setChatSelection(threadIds: readonly string[]): void {
    activeChatSelection?.publish(threadIds);
  },
  experimental_useThreadGroupActions:
    function useThreadGroupActions(): PluginThreadGroupActions {
      const { chatSelection, threadGroupActionCalls } = useSlotEnv(
        "experimental_useThreadGroupActions",
      );

      return useMemo(
        () => ({
          async group(threadIds: readonly string[]) {
            threadGroupActionCalls.push({
              action: "group",
              threadIds: [...threadIds],
            });
            chatSelection.replace([]);

            return threadIds.length > 0
              ? `grp_test_${threadGroupActionCalls.length}`
              : null;
          },
          async rename(groupId: string, name: string) {
            threadGroupActionCalls.push({ action: "rename", groupId, name });
          },
          async ungroup(groupId: string) {
            threadGroupActionCalls.push({ action: "ungroup", groupId });
          },
          async move(threadId: string, groupId: string | null) {
            threadGroupActionCalls.push({ action: "move", threadId, groupId });
          },
        }),
        [chatSelection, threadGroupActionCalls],
      );
    },
  experimental_useProviders: slotPropHook(
    "experimental_useProviders",
    "providers",
  ),
  experimental_useCodeTheme: slotPropHook(
    "experimental_useCodeTheme",
    "codeTheme",
  ),
  experimental_copyToClipboard(
    content: ExperimentalClipboardContent,
  ): Promise<boolean> {
    return activeClipboard?.(content) ?? Promise.resolve(true);
  },
  experimental_matchesShortcutKey: matchesAppShortcutKey,
  experimental_getNativeFileResolver() {
    return null;
  },
  experimental_useThreadActions: function useThreadActions(
    thread: PluginThreadActionTarget,
    options?: PluginThreadActionsOptions,
  ): readonly PluginThreadActionEntry[] {
    return useTestThreadActions(
      "experimental_useThreadActions",
      thread,
      options,
    );
  },
  experimental_useArchiveEnvironmentThreads:
    function useArchiveEnvironmentThreads(): (
      environmentId: string,
    ) => Promise<void> {
      const calls = useSlotEnv(
        "experimental_useArchiveEnvironmentThreads",
      ).environmentArchiveCalls;

      return useCallback(
        async (environmentId: string) => {
          calls.push(environmentId);
        },
        [calls],
      );
    },
  experimental_useThreadActionRegistrations: slotPropHook(
    "experimental_useThreadActionRegistrations",
    "threadActionRegistrations",
  ),
  experimental_ThreadActionsMenu: TestThreadActionsMenu,
  experimental_ThreadActionsContextMenu: TestThreadActionsContextMenu,
  experimental_THREAD_ACTION_GROUPS,
  experimental_useSidebarThreadSplit: function useSidebarThreadSplit(
    threadId,
  ): PluginSidebarThreadSplit {
    const env = useSlotEnv("experimental_useSidebarThreadSplit");

    return useMemo(() => {
      const panes =
        env.sidebarSplitLayout?.panes.map((pane) => ({
          paneId: pane.paneId,
          rect: pane.rect,
          isMe: pane.threadId === threadId,
          isFocused: pane.isFocused,
        })) ?? [];

      return {
        splitProps: {
          onPointerDown: () => {
            env.sidebarActionCalls.push({ method: "open", threadId });
          },
        },
        isAvailable: true,
        layout: panes.some((pane) => pane.isMe) ? { panes } : null,
      };
    }, [env, threadId]);
  },
  useSidebarThreadDraft(threadId): PluginSidebarThreadDraftState {
    const env = useSlotEnv("useSidebarThreadDraft");

    return useMemo(
      () => ({ hasUnsubmittedDraft: env.sidebarDraftThreadIds.has(threadId) }),
      [env, threadId],
    );
  },
  useSidebarThreadDraftIds: slotPropHook(
    "useSidebarThreadDraftIds",
    "sidebarDraftThreadIds",
  ),
  useSidebarThreadRowStatus(threadId): PluginSidebarThreadRowStatus | null {
    return (
      useSlotEnv("useSidebarThreadRowStatus").sidebarRowStatuses.get(
        threadId,
      ) ?? null
    );
  },
  useSidebarThreadRowStatuses: slotPropHook(
    "useSidebarThreadRowStatuses",
    "sidebarRowStatuses",
  ),
  useSidebarSplitLayout: slotPropHook(
    "useSidebarSplitLayout",
    "sidebarSplitLayout",
  ),
  useSidebarThreadShortcut(threadId): PluginSidebarThreadShortcut | null {
    return (
      useSlotEnv("useSidebarThreadShortcut").sidebarShortcuts.get(threadId) ??
      null
    );
  },
  ThreadTitle: TestThreadTitle,
  experimental_ThreadStatusGlyph: TestThreadStatusGlyph,
  experimental_threadIndicators: threadIndicators,
  experimental_ThreadAttention: ({ threadId }) => (
    <div data-native-thread-attention={threadId} />
  ),
  experimental_parseMcpElicitation: parseMcpElicitation,
  experimental_validateMcpFormContent: validateMcpFormContent,
  useEnvironmentProviders: slotPropHook(
    "useEnvironmentProviders",
    "environmentProviders",
  ),
  useSdk: slotPropHook("useSdk", "sdk"),
  experimental_useSidebarThreadPullRequest:
    function useSidebarThreadPullRequest(
      threadId,
    ): PluginSidebarThreadPullRequestState {
      const env = useSlotEnv("experimental_useSidebarThreadPullRequest");

      return useMemo(
        () => ({
          isLoading: false,
          pullRequest: env.sidebarPullRequests.get(threadId) ?? null,
        }),
        [env, threadId],
      );
    },
} satisfies PluginSdkApp;

interface PluginRuntimeHost {
  __omnyoPluginRuntime?: { pluginSdkApp?: unknown; react?: unknown };
}

/**
 * Install the test runtime at `globalThis.__omnyoPluginRuntime.pluginSdkApp`,
 * plus the React the `@omnyo/plugin-sdk/app` components render through.
 * Idempotent per module instance. Call it before the first SDK hook runs or
 * SDK component renders; when the plugin's modules are imported does not
 * matter.
 */
export function installTestPluginRuntime(): void {
  const host = globalThis as PluginRuntimeHost;
  host.__omnyoPluginRuntime = {
    ...host.__omnyoPluginRuntime,
    react: host.__omnyoPluginRuntime?.react ?? React,
    pluginSdkApp: testPluginSdkApp,
  };
}

/** Install just the real resource hook for standalone component/browser fixtures. */
export function installTestPluginResourceRuntime(): { dispose(): void } {
  const host = globalThis as PluginRuntimeHost;
  const previous = host.__omnyoPluginRuntime;
  const queryClient = new QueryClient();

  const runtime = {
    ...previous,
    react: previous?.react ?? React,
    pluginSdkApp: {
      ...testPluginSdkApp,
      usePluginResource<T>(options: PluginResourceOptions<T>) {
        return usePluginResourceQuery(
          options,
          ["standalone-test"],
          queryClient,
        );
      },
    },
  };

  host.__omnyoPluginRuntime = runtime;

  return {
    dispose() {
      queryClient.clear();

      if (host.__omnyoPluginRuntime === runtime) {
        host.__omnyoPluginRuntime = previous;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// loadPluginApp — run setup, capture typed slot registrations.
// ---------------------------------------------------------------------------

export type CapturedPluginApp = ReturnType<
  typeof collectPluginAppRegistrations
>;

type PluginAppModule = { default: unknown };

export type PluginAppSource =
  | PluginAppDefinition
  | PluginAppModule
  | (() => Promise<PluginAppDefinition | PluginAppModule>);

/**
 * Install the test runtime, resolve the plugin app definition, and capture
 * its slot registrations. Pass the imported module, its default export, or a
 * thunk (`() => import("../app.tsx")`).
 */
export async function loadPluginApp(
  source: PluginAppSource,
): Promise<CapturedPluginApp> {
  installTestPluginRuntime();
  const resolved = typeof source === "function" ? await source() : source;

  const definition = isPluginAppDefinition(resolved)
    ? resolved
    : (resolved as PluginAppModule).default;

  if (!isPluginAppDefinition(definition)) {
    throw new Error(
      "the bundle's default export is not definePluginApp(...) from @omnyo/plugin-sdk/app",
    );
  }

  return collectPluginAppRegistrations(definition);
}

export interface ContentScriptTestMountOptions {
  pluginId: string;
  /** Defaults to 1. Pass the host generation you want the plugin to observe. */
  generation?: number;
  /**
   * Simulate an older compatible host that predates the optional experimental
   * thread-row status API. Current-host behavior is enabled by default.
   */
  omitExperimentalThreadRowStatus?: boolean;
  /** Simulate a host that predates sidebar subtitles. */
  omitExperimentalThreadRowSubtitle?: boolean;
  /**
   * Host result for `experimental_copyToClipboard()` writes, which are
   * recorded in `inspection.experimental_clipboardWrites` until another
   * mount or `renderSlot` takes the clipboard. Omitted → every write
   * succeeds.
   */
  experimental_copyToClipboard?: TestClipboard;
}

export interface ContentScriptThreadRowStatusCall {
  threadId: string;
  status: PluginComposerThreadRowStatus | null;
}

export interface MountedPluginContentScripts {
  inspection: {
    readonly mountedIds: readonly string[];
    readonly signal: AbortSignal;
    readonly disposed: boolean;
    readonly threadRowStatusCalls: readonly ContentScriptThreadRowStatusCall[];
    getThreadRowStatus(threadId: string): PluginComposerThreadRowStatus | null;
    readonly experimental_threadRowSubtitleCalls: readonly {
      threadId: string;
      subtitle: ExperimentalThreadRowSubtitle | null;
    }[];
    experimental_getThreadRowSubtitle(
      threadId: string,
    ): ExperimentalThreadRowSubtitle | null;
    /** Every `experimental_copyToClipboard()` write, in order. */
    readonly experimental_clipboardWrites: readonly ExperimentalClipboardContent[];
  };
  lifecycle: {
    /** Abort, then run returned cleanup functions once in reverse order. */
    dispose(): Promise<void>;
  };
}

/**
 * Mount captured content scripts with host-faithful ordering and rollback.
 * Call this once per simulated app window; each result owns an independent
 * AbortSignal and cleanup lifecycle.
 */
export async function mountPluginContentScripts(
  app: CapturedPluginApp,
  options: ContentScriptTestMountOptions,
): Promise<MountedPluginContentScripts> {
  const controller = new AbortController();
  const generation = options.generation ?? 1;

  const mounted: Array<{
    id: string;
    dispose: PluginContentScriptDisposer | null;
  }> = [];

  const threadRowStatuses = new Map<string, PluginComposerThreadRowStatus>();
  const threadRowStatusCalls: ContentScriptThreadRowStatusCall[] = [];
  const threadRowSubtitles = new Map<string, ExperimentalThreadRowSubtitle>();

  const threadRowSubtitleCalls: {
    threadId: string;
    subtitle: ExperimentalThreadRowSubtitle | null;
  }[] = [];

  const experimental_clipboardWrites = captureClipboardWrites(
    options.experimental_copyToClipboard,
  );

  let disposed = false;

  const setThreadRowStatus = (threadId: unknown, status: unknown): void => {
    if (controller.signal.aborted) return;

    if (typeof threadId !== "string" || threadId.trim().length === 0) {
      console.warn(
        `omnyo plugin "${options.pluginId}": contentScript.experimental_setThreadRowStatus: "threadId" must be a non-empty string`,
      );

      return;
    }

    const normalizedThreadId = threadId.trim();

    const normalizedStatus = normalizePluginThreadRowStatus(status, (reason) =>
      console.warn(`omnyo plugin "${options.pluginId}": ${reason}`),
    );

    if (normalizedStatus === undefined) return;

    const recordedStatus =
      normalizedStatus === null ? null : { ...normalizedStatus };

    threadRowStatusCalls.push({
      threadId: normalizedThreadId,
      status: recordedStatus,
    });

    if (recordedStatus === null) {
      threadRowStatuses.delete(normalizedThreadId);
    } else {
      threadRowStatuses.set(normalizedThreadId, recordedStatus);
    }
  };

  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    controller.abort();

    for (const script of [...mounted].reverse()) {
      if (script.dispose === null) continue;

      try {
        await script.dispose();
      } catch (error) {
        console.warn(
          `[plugin:${options.pluginId}] content script "${script.id}" cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    threadRowStatuses.clear();
    threadRowSubtitles.clear();
  };

  try {
    for (const registration of app.contentScripts) {
      const result = await registration.mount({
        pluginId: options.pluginId,
        generation,
        signal: controller.signal,
        ...(!options.omitExperimentalThreadRowStatus
          ? { experimental_setThreadRowStatus: setThreadRowStatus }
          : {}),
        ...(!options.omitExperimentalThreadRowSubtitle
          ? {
              experimental_setThreadRowSubtitle: (
                threadId: unknown,
                subtitle: unknown,
              ) => {
                if (controller.signal.aborted) return;

                if (
                  typeof threadId !== "string" ||
                  threadId.trim().length === 0
                ) {
                  console.warn(
                    `omnyo plugin "${options.pluginId}": contentScript.experimental_setThreadRowSubtitle: "threadId" must be a non-empty string`,
                  );

                  return;
                }

                const normalized = normalizePluginThreadRowSubtitle(
                  subtitle,
                  (reason) =>
                    console.warn(
                      `omnyo plugin "${options.pluginId}": ${reason}`,
                    ),
                );

                if (normalized === undefined) return;
                const id = threadId.trim();
                threadRowSubtitleCalls.push({
                  threadId: id,
                  subtitle: normalized,
                });

                if (normalized === null) threadRowSubtitles.delete(id);
                else threadRowSubtitles.set(id, normalized);
              },
            }
          : {}),
      });

      if (result !== undefined && typeof result !== "function") {
        throw new Error(
          `content script "${registration.id}" mount must return a cleanup function, a promise of one, or nothing`,
        );
      }

      mounted.push({ id: registration.id, dispose: result ?? null });
    }
  } catch (error) {
    await dispose();
    throw error;
  }

  return {
    inspection: {
      get mountedIds() {
        return mounted.map(({ id }) => id);
      },
      signal: controller.signal,
      get disposed() {
        return disposed;
      },
      get threadRowStatusCalls() {
        return threadRowStatusCalls.map(({ threadId, status }) => ({
          threadId,
          status: status === null ? null : { ...status },
        }));
      },
      getThreadRowStatus(threadId) {
        const status = threadRowStatuses.get(threadId);

        return status === undefined ? null : { ...status };
      },
      get experimental_threadRowSubtitleCalls() {
        return threadRowSubtitleCalls.map(({ threadId, subtitle }) => ({
          threadId,
          subtitle: subtitle === null ? null : { ...subtitle },
        }));
      },
      experimental_getThreadRowSubtitle(threadId) {
        const subtitle = threadRowSubtitles.get(threadId);

        return subtitle === undefined ? null : { ...subtitle };
      },
      experimental_clipboardWrites,
    },
    lifecycle: { dispose },
  };
}

// ---------------------------------------------------------------------------
// renderSlot — mount one registration's component with mock hook backends.
// ---------------------------------------------------------------------------

export type PluginRpcTestHandlers<Contract extends PluginRpcContract> = {
  [Method in keyof Contract]: (
    input: StandardSchemaV1InferInput<Contract[Method]["input"]>,
  ) =>
    | PluginRpcResult<Contract[Method]>
    | Promise<PluginRpcResult<Contract[Method]>>;
};

export interface RenderSlotOptions<
  Contract extends PluginRpcContract = PluginRpcContract,
> {
  /** Pass the same object to slots that share a host session and resource cache. */
  resourceScope?: object;
  /**
   * Backing handlers for `useRpc().call`: method name → implementation.
   * Inputs and results are JSON-round-tripped like the wire; a method
   * without a handler rejects, and a throwing handler rejects with its
   * message (what the real rpc client surfaces).
   */
  rpc?: PluginRpcTestHandlers<Contract>;
  /** Thread and method keys use `${threadId}:${method}`. Values come from the conversation bootstrap. */
  threadBootstrapData?: Readonly<
    Record<string, import("../app-contract.js").ExperimentalThreadBootstrapData>
  >;
  /** `useSettings()` values; omitted → `{ values: undefined, isLoading: false }`. */
  settings?: Record<string, string | number | boolean>;
  /** `experimental_useAppContext()` selection; both default to null. */
  context?: { projectId?: string | null; threadId?: string | null };
  visibleContext?: ExperimentalVisibleAppContext;
  /** `experimental_usePluginId()` value; defaults to `test-plugin`. */
  pluginId?: string;
  /** Initial `useRealtimeConnectionState()` value; defaults to `connected`. */
  realtimeConnectionState?: PluginRealtimeConnectionState;
  /** Initial state for this render's isolated composer scope and view. */
  composer?: {
    text?: string;
    /** Mention pills already in `text`, with ranges into it. */
    mentions?: readonly ComposerMention[];
    scope?: PluginComposerScope;
    attachmentCount?: number;
    attachments?: readonly ComposerAttachment[];
    layout?: "expanded" | "compact";
    isRunning?: boolean;
    isSubmitting?: boolean;
    selection?: ComposerSelection;
    /**
     * What `submittingBlockedReason` reports, and what `submit` rejects
     * with. Omitted → "Type a message first." while the draft is empty,
     * "Submitting..." while `isSubmitting`, otherwise null.
     */
    submittingBlockedReason?: string | null;
  };
  /**
   * Threads and projects `experimental_useSidebarThreads()` reports. Omitted →
   * a ready, empty list. Pass `{ status: "loading" }` to test that branch.
   */
  inboxSnapshot?: Partial<
    ReturnType<PluginSdkApp["experimental_useInboxSnapshot"]>
  >;
  windowOpenItems?: Partial<ExperimentalWindowOpenItems>;
  projectSidebarItems?: readonly import("../app-contract.js").ExperimentalProjectSidebarGroup[];
  sidebarThreads?: Partial<PluginSidebarThreadsState>;
  /** The chats `experimental_useChatSelection()` starts with. Omitted → none. */
  experimental_chatSelection?: readonly string[];
  experimental_threadWork?: Readonly<
    Record<string, ReturnType<PluginSdkApp["experimental_useThreadWork"]>>
  >;
  /**
   * The provider directory `experimental_useProviders()` reports. Omitted →
   * a ready, empty list. Pass `{ status: "loading" }` to test that branch.
   */
  providers?: Partial<PluginProvidersState>;
  /**
   * The code theme `experimental_useCodeTheme()` reports. Omitted → a light
   * mode with no resolved document, the state a plugin sees on first paint.
   */
  codeTheme?: Partial<PluginCodeThemeState>;
  /**
   * Host result for `experimental_copyToClipboard()` writes, which are
   * recorded in `inspection.experimental_clipboardWrites` either way. The
   * clipboard is not slot-scoped: writes from anywhere (components, command
   * callbacks) go to the most recently rendered slot or mounted content
   * scripts. Omitted → every write succeeds.
   */
  experimental_copyToClipboard?: TestClipboard;
  branchesState?: Partial<BranchesState>;
  /** Checkout facts `experimental_useCheckoutState()` reports. */
  checkoutState?: Partial<CheckoutState>;
  /**
   * What `experimental_useThreadGit()` reports. Omitted → null, a thread
   * without a git workspace. The fake `experimental_ThreadMergeBasePicker`
   * renders a button with `data-testid="Omnyo-thread-merge-base-picker"`.
   */
  threadGit?: ExperimentalThreadGit | null;
  /** Inspector state reported to the plugin in this slot. */
  threadInspector?: ExperimentalThreadInspectorState;
  /** What the shared rail currently scopes to for this slot. */
  projectScope?: ExperimentalProjectScope;
  /**
   * Pull requests `experimental_useSidebarThreadPullRequest()` reports, keyed
   * by thread id. Omitted → every thread reports none.
   */
  sidebarPullRequests?: Record<string, PluginSidebarPullRequest>;
  /**
   * Thread ids `useSidebarThreadDraft()` and `useSidebarThreadDraftIds()`
   * report as holding an unsent draft. Omitted → none.
   */
  sidebarDraftThreadIds?: readonly string[];
  /**
   * Row statuses `useSidebarThreadRowStatus()` reports, keyed by thread id.
   * Omitted → every thread reports null.
   */
  sidebarRowStatuses?: Record<string, PluginSidebarThreadRowStatus>;
  /**
   * Shortcuts `useSidebarThreadShortcut()` reports, keyed by thread id, as
   * if the app command modifier were held. Omitted → every thread reports
   * null.
   */
  sidebarShortcuts?: Record<string, PluginSidebarThreadShortcut>;
  /**
   * The split layout `useSidebarSplitLayout()` reports, and the source of each
   * thread's `experimental_useSidebarThreadSplit().layout`. Omitted → null.
   */
  sidebarSplitLayout?: PluginSidebarSplitLayout;
  /**
   * What `experimental_useThreadActions()` reports for a thread, in menu
   * order. Omitted → an empty list.
   */
  threadActions?: TestThreadActionsResolver;
  /**
   * What `experimental_useThreadActionRegistrations()` reports. Omitted → an
   * empty list.
   */
  threadActionRegistrations?: readonly PluginThreadActionRegistrationInfo[];
  /**
   * The environment provider catalog `useEnvironmentProviders()` reports.
   * Omitted → a ready, empty list. Pass `{ status: "loading" }` to test that
   * branch.
   */
  environmentProviders?: Partial<PluginEnvironmentProvidersState>;
  /**
   * Fakes for `useSdk()`, one partial object per area. Calls are recorded
   * in `inspection.sdkCalls`; a call to a method you did not provide throws.
   */
  sdk?: PluginSdkTestFakes;
  /** Host acceptance for `experimental_useAppNavigate().openThreadPanel`. */
  openThreadPanel?: (
    options: Parameters<experimental_AppNavigate["openThreadPanel"]>[0],
  ) => boolean;
  /** Host acceptance for the add-project picker. */
  openProjectCreator?: NonNullable<
    experimental_AppNavigate["experimental_openProjectCreator"]
  >;
  /** Host acceptance for URL intents from the hook or `UrlLink`. */
  openUrl?: (url: string) => boolean;
  /** Host acceptance for preview intents from the hook or file link. */
  openFilePreview?: (options: ExperimentalFileOpenOptions) => boolean;
  /** Host acceptance for preferred-external file intents. */
  openFileExternally?: (options: ExperimentalFileOpenOptions) => boolean;
  /** Host acceptance for `experimental_useAppNavigate().experimental_openTerminal`. */
  openTerminal?: (
    options: Parameters<
      experimental_AppNavigate["experimental_openTerminal"]
    >[0],
  ) => boolean;
  /** Host acceptance for an owner-scoped fixed-tab selection. */
  experimental_openFixedTab?: (call: ExperimentalFixedTabOpenCall) => boolean;
  /**
   * Snapshots `experimental_useViewStateSlot(slotId)` reads, by slot id, as if
   * saved for the current history entry.
   */
  experimental_viewState?: Readonly<Record<string, JsonValue>>;
  /**
   * Slot ids whose seeded snapshot was saved for the same URL on another
   * history entry: `read()` returns it and `readEntry()` returns null, as on a
   * new visit to a page seen before.
   */
  experimental_viewStateFromUrl?: readonly string[];
  /** Initial session target visible to `experimental_useFixedTabTarget`. */
  experimental_fixedTabTarget?: {
    panelId: string;
    tabId: string;
    target: JsonValue;
  };
}

/** Host-originated inputs a slot test can drive deterministically. */
export interface RenderedSlotBehaviorDrivers {
  /**
   * Push a realtime event to `useRealtime(channel, …)` subscribers, wrapped
   * in act. The payload is JSON-round-tripped like `api.realtime.publish`.
   */
  emitRealtime(channel: string, payload: unknown): Promise<void>;
  /** Drive the lifecycle of the same connection used by realtime events. */
  setRealtimeConnectionState(
    state: PluginRealtimeConnectionState,
  ): Promise<void>;
  /** Replace composer text as a host-originated edit, wrapped in act. */
  setComposerText(text: string): Promise<void>;
  /** Replace the scope snapshots returned by composer hooks, wrapped in act. */
  setComposerScope(scope: PluginComposerScope): Promise<void>;
}

/** Read-only call/write logs produced while the slot is mounted. */
export interface RenderedSlotInspectionState {
  /** Every `useRpc().call`, in order. */
  readonly rpcCalls: RpcCall[];
  /** Every `experimental_useAppNavigate()` call, in order. */
  readonly navigateCalls: NavigateCall[];
  /** Every validated `experimental_useAppPanel().openFixedTab` call. */
  readonly experimental_fixedTabOpenCalls: ExperimentalFixedTabOpenCall[];
  /** Entries recorded through `experimental_useActionHistory()`, with Cmd+Z / Cmd+Shift+Z drivers. */
  readonly experimental_actionHistory: ExperimentalTestActionHistory;
  /** The snapshot each `experimental_useViewStateSlot(slotId)` last wrote, by slot id. */
  readonly experimental_viewState: ReadonlyMap<string, JsonValue>;
  /** @internal Every `experimental_useSidebarThreadActions()` call, in order; kept for plugins built against older SDKs. */
  readonly sidebarActionCalls: SidebarActionCall[];
  /** Every `experimental_setChatSelection()` write, in order. */
  readonly experimental_chatSelectionWrites: (readonly string[])[];
  /** Every distinct `experimental_usePageBreadcrumbs()` path, in order. */
  readonly experimental_pageBreadcrumbWrites: (
    | readonly ExperimentalPageBreadcrumb[]
    | null
  )[];
  /** Every `experimental_useThreadGroupActions()` call, in order. */
  readonly experimental_threadGroupActionCalls: ThreadGroupActionCall[];
  /**
   * The environment id of every `experimental_useArchiveEnvironmentThreads()`
   * call, in order.
   */
  readonly experimental_environmentArchiveCalls: string[];
  /** Every `useSdk()` call, in order, as `"<area>.<method>"`. */
  readonly sdkCalls: SdkCall[];
  /** Every `experimental_copyToClipboard()` write, in order. */
  readonly experimental_clipboardWrites: ExperimentalClipboardContent[];
  /** Everything written through `useComposer()`. */
  readonly composer: ComposerLog;
}

/** Explicit mount controls, separate from behavior inputs and call logs. */
export interface RenderedSlotLifecycleControls {
  rerender(ui: ReactNode): void;
  unmount(): void;
}

/**
 * Testing Library result plus Omnyo-specific helpers. Direct members are
 * retained for compatibility; named views make intent explicit in new tests.
 */
export interface RenderedSlot
  extends
    RenderResult,
    RenderedSlotBehaviorDrivers,
    RenderedSlotInspectionState {
  readonly behavior: RenderedSlotBehaviorDrivers;
  readonly inspection: RenderedSlotInspectionState;
  readonly lifecycle: RenderedSlotLifecycleControls;
}

function strictJsonRoundTrip(value: unknown, label: string): JsonValue {
  const ancestors = new Set<object>();

  function visit(current: unknown, path: string): void {
    if (
      current === null ||
      typeof current === "string" ||
      typeof current === "boolean"
    ) {
      return;
    }

    if (typeof current === "number") {
      if (!Number.isFinite(current)) {
        throw new Error(`${label} at ${path} contains a non-finite number`);
      }

      return;
    }

    if (typeof current !== "object") {
      throw new Error(`${label} at ${path} is not a JSON value`);
    }

    if (ancestors.has(current)) {
      throw new Error(`${label} at ${path} is cyclic`);
    }

    ancestors.add(current);

    try {
      if (Array.isArray(current)) {
        current.forEach((item, index) => visit(item, `${path}[${index}]`));

        return;
      }

      const prototype = Object.getPrototypeOf(current) as object | null;

      if (prototype !== Object.prototype && prototype !== null) {
        throw new Error(`${label} at ${path} must be a plain JSON object`);
      }

      if (Reflect.ownKeys(current).some((key) => typeof key === "symbol")) {
        throw new Error(`${label} at ${path} contains a symbol key`);
      }

      for (const [key, child] of Object.entries(current)) {
        visit(child, `${path}.${key}`);
      }
    } finally {
      ancestors.delete(current);
    }
  }

  visit(value, "$");

  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

export function renderSlot<
  Props extends object,
  Contract extends PluginRpcContract = PluginRpcContract,
>(
  registration: { component: ComponentType<Props> },
  props: Props,
  options: RenderSlotOptions<Contract> = {},
): RenderedSlot {
  installTestPluginRuntime();
  const rpcCalls: RpcCall[] = [];

  const rpcHandlers = (options.rpc ?? {}) as Record<
    string,
    (input: unknown) => unknown
  >;

  const rpcClient: PluginRpcClient = {
    async call(method, input) {
      const normalizedInput =
        input === undefined
          ? null
          : strictJsonRoundTrip(input, `rpc "${method}" input`);

      rpcCalls.push({ method, input: normalizedInput });
      const handler = rpcHandlers[method];

      if (!handler) {
        throw new Error(
          `no rpc handler for "${method}" — add it to renderSlot options.rpc`,
        );
      }

      const result = await handler(normalizedInput);

      return strictJsonRoundTrip(result, `rpc "${method}" result`);
    },
  };

  const realtimeHandlers = new Map<string, Set<(payload: unknown) => void>>();

  const realtimeConnectionStore = createSubscribableStore(
    options.realtimeConnectionState ?? ("connected" as const),
  );

  const realtimeConnection: TestRealtimeConnectionStore = {
    getSnapshot: realtimeConnectionStore.getSnapshot,
    subscribe: realtimeConnectionStore.subscribe,
    setState(state) {
      if (state !== realtimeConnectionStore.getSnapshot()) {
        realtimeConnectionStore.setSnapshot(state);
      }
    },
  };

  const navigateCalls: NavigateCall[] = [];
  const experimental_fixedTabOpenCalls: ExperimentalFixedTabOpenCall[] = [];
  const actionHistory = createTestActionHistory();

  const viewState = new Map<string, JsonValue>(
    Object.entries(options.experimental_viewState ?? {}),
  );

  const viewStateFromUrl = new Set(options.experimental_viewStateFromUrl ?? []);

  const viewStateEntrySlots = new Set(
    [...viewState.keys()].filter((slotId) => !viewStateFromUrl.has(slotId)),
  );

  const fixedTabTargetStore = createSubscribableStore<{
    panelId: string;
    sequence: number;
    tabId: string;
    target: JsonValue;
  } | null>(
    options.experimental_fixedTabTarget === undefined
      ? null
      : {
          panelId: options.experimental_fixedTabTarget.panelId,
          sequence: 1,
          tabId: options.experimental_fixedTabTarget.tabId,
          target: strictJsonRoundTrip(
            options.experimental_fixedTabTarget.target,
            "fixed tab target",
          ),
        },
  );

  const fixedTabTarget: TestFixedTabTargetStore = {
    getSnapshot: fixedTabTargetStore.getSnapshot,
    subscribe: fixedTabTargetStore.subscribe,
    clear(sequence) {
      if (fixedTabTargetStore.getSnapshot()?.sequence !== sequence) return;
      fixedTabTargetStore.setSnapshot(null);
    },
  };

  const appPanel: ExperimentalAppPanel = {
    openFixedTab(panelOptions) {
      let target: JsonValue | undefined;

      if (panelOptions.target !== undefined) {
        try {
          target = strictJsonRoundTrip(
            panelOptions.target,
            "fixed tab open target",
          );
        } catch {
          return false;
        }

        if (panelOptions.tab.experimental_target === undefined) return false;

        try {
          if (!panelOptions.tab.experimental_target.validate(target)) {
            return false;
          }
        } catch {
          return false;
        }
      }

      const call: ExperimentalFixedTabOpenCall = {
        surface: panelOptions.surface,
        panelId: panelOptions.tab.panelId,
        tabId: panelOptions.tab.id,
        ...(target === undefined ? {} : { target }),
      };

      experimental_fixedTabOpenCalls.push(call);
      const accepted = options.experimental_openFixedTab?.(call) ?? false;

      if (accepted && target !== undefined) {
        fixedTabTargetStore.setSnapshot({
          panelId: panelOptions.tab.panelId,
          sequence: (fixedTabTargetStore.getSnapshot()?.sequence ?? 0) + 1,
          tabId: panelOptions.tab.id,
          target,
        });
      }

      return accepted;
    },
  };

  const sidebarActionCalls: SidebarActionCall[] = [];
  const environmentArchiveCalls: string[] = [];

  const sidebarPullRequests = new Map(
    Object.entries(options.sidebarPullRequests ?? {}),
  );

  const sidebarDraftThreadIds: ReadonlySet<string> = new Set(
    options.sidebarDraftThreadIds ?? [],
  );

  const sidebarRowStatuses = new Map(
    Object.entries(options.sidebarRowStatuses ?? {}),
  );

  const sidebarShortcuts = new Map(
    Object.entries(options.sidebarShortcuts ?? {}),
  );

  const sidebarThreads: PluginSidebarThreadsState = {
    experimental_archived:
      options.sidebarThreads?.experimental_archived ?? null,
    experimental_shelved: options.sidebarThreads?.experimental_shelved ?? null,
    status: options.sidebarThreads?.status ?? "ready",
    threads: options.sidebarThreads?.threads ?? [],
    experimental_hosts: options.sidebarThreads?.experimental_hosts ?? [],
    projects: options.sidebarThreads?.projects ?? [],
    sections: options.sidebarThreads?.sections ?? [],
    experimental_groups: options.sidebarThreads?.experimental_groups ?? [],
  };

  const experimental_chatSelectionWrites: (readonly string[])[] = [];

  const experimental_pageBreadcrumbWrites: (
    | readonly ExperimentalPageBreadcrumb[]
    | null
  )[] = [];

  const threadGroupActionCalls: ThreadGroupActionCall[] = [];

  const chatSelection = createChatSelectionStore(
    options.experimental_chatSelection ?? [],
    experimental_chatSelectionWrites,
  );

  activeChatSelection = chatSelection;

  const providers: PluginProvidersState = {
    status: options.providers?.status ?? "ready",
    providers: options.providers?.providers ?? [],
  };

  const environmentProviders: PluginEnvironmentProvidersState = {
    status: options.environmentProviders?.status ?? "ready",
    providers: options.environmentProviders?.providers ?? [],
  };

  const sdkCalls: SdkCall[] = [];
  const sdk = createSdkFake(options.sdk ?? {}, sdkCalls);

  const codeTheme: PluginCodeThemeState = {
    mode: options.codeTheme?.mode ?? "light",
    name: options.codeTheme?.name ?? "pierre-light",
    theme: options.codeTheme?.theme ?? null,
  };

  const experimental_clipboardWrites = captureClipboardWrites(
    options.experimental_copyToClipboard,
  );

  const recordNav = <T extends NavigateCall>(entry: T): T => {
    navigateCalls.push(entry);

    return entry;
  };

  const navigate: experimental_AppNavigate = {
    toThread(threadId, threadOptions) {
      recordNav({
        method: "toThread",
        threadId,
        ...(threadOptions !== undefined ? { options: threadOptions } : {}),
      });
    },
    experimental_prefetchThreadOpen(threadId) {
      recordNav({ method: "experimental_prefetchThreadOpen", threadId });
    },
    toProject(projectId) {
      recordNav({ method: "toProject", projectId });
    },
    experimental_openProjectCreator(onCreated) {
      recordNav({ method: "experimental_openProjectCreator" });

      return options.openProjectCreator?.(onCreated) ?? false;
    },
    toPluginPanel(path, panelOptions) {
      recordNav({
        method: "toPluginPanel",
        path,
        ...(panelOptions !== undefined ? { options: panelOptions } : {}),
      });
    },
    experimental_navigateToPath(path, navOptions) {
      recordNav({
        method: "experimental_navigateToPath",
        path,
        ...(navOptions !== undefined ? { options: navOptions } : {}),
      });
    },
    toCompose(composeOptions) {
      recordNav({
        method: "toCompose",
        ...(composeOptions !== undefined ? { options: composeOptions } : {}),
      });
    },
    openThreadPanel(panelOptions) {
      recordNav({ method: "openThreadPanel", options: panelOptions });

      return options.openThreadPanel?.(panelOptions) ?? false;
    },
    openUrl(url) {
      recordNav({ method: "openUrl", url });

      return options.openUrl?.(url) ?? false;
    },
    experimental_openFilePreview(fileOptions) {
      recordNav({
        method: "experimental_openFilePreview",
        options: fileOptions,
      });

      return options.openFilePreview?.(fileOptions) ?? false;
    },
    experimental_openFileExternally(fileOptions) {
      recordNav({
        method: "experimental_openFileExternally",
        options: fileOptions,
      });

      return options.openFileExternally?.(fileOptions) ?? false;
    },
    async experimental_openTerminal(terminalOptions) {
      recordNav({
        method: "experimental_openTerminal",
        options: terminalOptions,
      });

      return options.openTerminal?.(terminalOptions) ?? false;
    },
  };

  const projectId = options.context?.projectId ?? null;
  const threadId = options.context?.threadId ?? null;

  let composerScope: PluginComposerScope =
    options.composer?.scope ??
    (threadId !== null
      ? { kind: "thread", threadId }
      : { kind: "new-thread", projectId });

  let composerSelection: ComposerSelection | null =
    composerScope.kind === "queued-message"
      ? null
      : {
          ...(composerScope.kind === "new-thread" && projectId !== null
            ? { projectId }
            : {}),
          ...options.composer?.selection,
        };

  let composerText = options.composer?.text ?? "";

  let composerMentions: ComposerMention[] = [
    ...(options.composer?.mentions ?? []),
  ];

  let composerAttachments = [...(options.composer?.attachments ?? [])];

  let composerAttachmentCount =
    options.composer?.attachmentCount ?? composerAttachments.length;

  const composerLayout = options.composer?.layout ?? "expanded";
  const composerIsRunning = options.composer?.isRunning ?? false;
  const composerIsSubmitting = options.composer?.isSubmitting ?? false;
  const composerPluginId = options.pluginId ?? "test-plugin";
  let composerVersion = 0;
  const composerListeners = new Set<() => void>();

  const notifyComposerListeners = () => {
    composerVersion += 1;

    for (const listener of composerListeners) listener();
  };

  const commitComposerDraft = (
    nextText: string,
    nextMentions: ComposerMention[],
  ) => {
    if (nextText === composerText && nextMentions === composerMentions) return;
    composerText = nextText;
    composerMentions = nextMentions;
    notifyComposerListeners();
  };

  const commitComposerText = (next: string) => {
    if (next === composerText) return;
    commitComposerDraft(
      next,
      reconcileComposerMentions(composerText, next, composerMentions),
    );
  };

  const composerBlockedReason = (): string | null => {
    if (options.composer?.submittingBlockedReason !== undefined) {
      return options.composer.submittingBlockedReason;
    }

    if (composerIsSubmitting) return "Submitting...";

    return composerText.trim() === "" && composerAttachmentCount === 0
      ? "Type a message first."
      : null;
  };

  let composerDraftCache: {
    version: number;
    draft: ComposerDraftSnapshot;
  } | null = null;

  const composerDraft = (): ComposerDraftSnapshot => {
    if (composerDraftCache?.version !== composerVersion) {
      composerDraftCache = {
        version: composerVersion,
        draft: {
          text: composerText,
          mentions: composerMentions,
          attachments: composerAttachments,
        },
      };
    }

    return composerDraftCache.draft;
  };

  const composerLog: ComposerLog = {
    get text() {
      return composerText;
    },
    get draft() {
      return composerHandle.draft;
    },
    get key() {
      return testComposerKey(composerScope);
    },
    get scope() {
      return composerScope;
    },
    get selection() {
      return composerSelection;
    },
    get attachmentCount() {
      return composerAttachmentCount;
    },
    textEffect: null,
    textEffectCalls: [],
    suggestion: null,
    suggestionCalls: [],
    inputLocked: false,
    inputLockCalls: [],
    quotes: [],
    mentions: [],
    focusCount: 0,
    submits: [],
    selections: [],
  };

  const composerOwnership = { active: true };

  const composerIsAvailable = () =>
    composerOwnership.active || composerScope.kind !== "queued-message";

  const submissionListeners = new Set<
    (draft?: ComposerDraftSnapshot) => void
  >();

  const composerTarget: ComposerHandleTarget = {
    get key() {
      return testComposerKey(composerScope);
    },
    get scope() {
      return composerScope;
    },
    getDraft: composerDraft,
    getAttachmentCount: () => composerAttachmentCount,
    getSelection: () => composerSelection,
    setDraft: (next) => {
      if (next.attachments !== undefined) {
        composerAttachments = [...next.attachments];
        composerAttachmentCount = composerAttachments.length;
      }

      commitComposerDraft(next.text, [...next.mentions]);
    },
    addQuote(text) {
      const trimmed = text.replace(/\r\n|\r/gu, "\n").trim();

      if (trimmed === "") return;

      const block = trimmed
        .split("\n")
        .map((line) => (line.length > 0 ? `> ${line}` : ">"))
        .join("\n");

      commitComposerText(
        composerText === "" ? `${block}\n` : `${composerText}\n${block}\n`,
      );
      composerLog.quotes.push(text);
    },
    getEditorState: () => {
      const reason = composerBlockedReason();

      return {
        layout: composerLayout,
        isRunning: composerIsRunning,
        isSubmitting: composerIsSubmitting,
        isSubmittingBlocked: reason !== null,
        submittingBlockedReason: reason,
        isAttaching: false,
        attachmentError: null,
      };
    },
    subscribeEditorState: () => () => {},
    insertAtCursor(value, block) {
      composerTarget.setDraft(
        appendComposerDraft(composerDraft(), value, block),
      );

      return true;
    },
    isAvailable: composerIsAvailable,
    focus() {
      composerLog.focusCount += 1;
    },
    async submit(submitOptions) {
      composerLog.submits.push(submitOptions);
      const accepted = structuredClone(composerTarget.getDraft());
      commitComposerDraft("", []);

      for (const listener of submissionListeners) listener(accepted);
    },
    async setSelection(selection) {
      if (composerScope.kind === "queued-message") {
        throw new Error("This composer has no pickers to set.");
      }

      const {
        projectId: _projectId,
        environment: _environment,
        ...rest
      } = selection;

      const accepted: ComposerSelection =
        composerScope.kind === "thread" ? rest : { ...selection };

      composerLog.selections.push(accepted);
      composerSelection = { ...composerSelection, ...accepted };
      notifyComposerListeners();

      return composerSelection;
    },
  };

  const composerHandle = createComposerHandleBinding(
    testComposerKey(composerScope),
    {
      pluginId: composerPluginId,
      target: composerTarget,
      mentionText: testComposerMentionText,
      setTextEffect(effect) {
        if (!composerOwnership.active) return;
        composerLog.textEffect = effect;
        composerLog.textEffectCalls.push(effect);
      },
      setInputLock(locked) {
        if (!composerOwnership.active) return;
        composerLog.inputLocked = locked;
        composerLog.inputLockCalls.push(locked);
      },
      setSuggestion(suggestion) {
        if (!composerOwnership.active) return;
        composerLog.suggestion = suggestion;
        composerLog.suggestionCalls.push(suggestion);
      },
      onSubmitted(listener) {
        submissionListeners.add(listener);

        return () => {
          submissionListeners.delete(listener);
        };
      },
    },
  ).handle;

  const forgetLoggedMention = ({
    provider,
    id,
  }: {
    provider: string;
    id: string;
  }) => {
    for (let index = composerLog.mentions.length - 1; index >= 0; index -= 1) {
      const mention = composerLog.mentions[index];

      if (mention?.provider === provider && mention.id === id) {
        composerLog.mentions.splice(index, 1);
      }
    }
  };

  const { insertMention, removeMention, experimental_removeMention } =
    composerHandle;

  Object.assign(composerHandle, {
    insertMention(mention: PluginComposerMention) {
      insertMention(mention);
      composerLog.mentions.push(mention);
    },
    removeMention(mention: { provider: string; id: string }) {
      removeMention(mention);
      forgetLoggedMention(mention);
    },
    experimental_removeMention(mention: { provider: string; id: string }) {
      experimental_removeMention(mention);
      forgetLoggedMention(mention);
    },
  });

  const composer: TestComposerStore = {
    api: composerHandle,
    apiList: [composerHandle],
    getAttachmentCount: () => composerAttachmentCount,
    getLayout: () => composerLayout,
    getRun: () => ({
      isRunning: composerIsRunning,
      isSubmitting: composerIsSubmitting,
    }),
    getScope: () => composerScope,
    getText: () => composerText,
    getVersionSnapshot: () => composerVersion,
    subscribe(listener) {
      composerListeners.add(listener);

      return () => composerListeners.delete(listener);
    },
  };

  const env: SlotEnv = {
    resourceScope: options.resourceScope ?? {},
    threadBootstrapData: options.threadBootstrapData ?? {},
    rpcClient,
    rpcCalls,
    realtimeHandlers,
    realtimeConnection,
    settingsState: { values: options.settings, isLoading: false },
    appContext: { projectId, threadId },
    visibleAppContext: options.visibleContext ?? {
      view: threadId === null ? "compose" : "thread",
      projectId,
      threadId,
      panel: null,
    },
    pluginId: options.pluginId ?? "test-plugin",
    questionFormHost: {
      shortcuts: new Map(),
      registerChoiceHandler: () => () => {},
    },
    navigate,
    navigateCalls,
    appPanel,
    actionHistory,
    viewState,
    viewStateEntrySlots,
    experimental_fixedTabOpenCalls,
    fixedTabTarget,
    composer,
    composerLog,
    threadWork: options.experimental_threadWork ?? {},
    inboxSnapshot: {
      snapshot: options.inboxSnapshot?.snapshot ?? null,
      status:
        options.inboxSnapshot?.status ??
        (options.inboxSnapshot?.snapshot ? "ready" : "loading"),
      stale: options.inboxSnapshot?.stale ?? false,
      refresh: options.inboxSnapshot?.refresh ?? (() => {}),
    },
    windowOpenItems: {
      focusedThreadId: options.windowOpenItems?.focusedThreadId ?? null,
      openThreadIds:
        options.windowOpenItems?.openThreadIds ?? new Set<string>(),
    },
    projectSidebarItems: options.projectSidebarItems ?? [],
    sidebarThreads,
    chatSelection,
    pageBreadcrumbWrites: experimental_pageBreadcrumbWrites,
    threadGroupActionCalls,
    sidebarActionCalls,
    environmentArchiveCalls,
    threadActions: options.threadActions ?? NO_THREAD_ACTIONS,
    threadActionRegistrations:
      options.threadActionRegistrations ?? NO_THREAD_ACTION_REGISTRATIONS,
    sidebarPullRequests,
    sidebarDraftThreadIds,
    sidebarRowStatuses,
    sidebarShortcuts,
    sidebarSplitLayout: options.sidebarSplitLayout ?? null,
    environmentProviders,
    sdk,
    sdkCalls,
    providers,
    codeTheme,
    branchesState: {
      branches: options.branchesState?.branches ?? [],
      remoteBranches: options.branchesState?.remoteBranches ?? [],
      isLoading: options.branchesState?.isLoading ?? false,
      refresh: options.branchesState?.refresh ?? (() => Promise.resolve()),
    },
    checkoutState: {
      isGit: true,
      unborn: false,
      detached: false,
      dirty: false,
      currentBranch: "main",
      operation: { kind: "none" },
      ...options.checkoutState,
    },
    threadGit: options.threadGit ?? null,
    threadInspector: options.threadInspector ?? {
      open: false,
      activeTab: null,
    },
    projectScope: options.projectScope ?? { projectId: null },
  };

  const releaseComposerOwnership = (): void => {
    if (!composerOwnership.active) return;
    composerOwnership.active = false;
    composerLog.textEffect = null;
    composerLog.inputLocked = false;
    composerLog.suggestion = null;
  };

  const releaseResourceScope = retainResourceScope(env.resourceScope);

  const releaseSlotOwnership = (): void => {
    releaseComposerOwnership();
    releaseResourceScope();
  };

  const renderSlotTree = (ui: ReactNode): ReactElement => (
    <SlotEnvContext.Provider value={env}>
      <SlotLifecycleGuard onUnmount={releaseSlotOwnership}>
        {ui}
      </SlotLifecycleGuard>
    </SlotEnvContext.Provider>
  );

  const Component = registration.component;
  const element = renderSlotTree(<Component {...props} />);
  let result: RenderResult;

  try {
    result = render(element);
  } catch (error) {
    releaseSlotOwnership();
    throw error;
  }

  const rerenderSlot = (ui: ReactNode): void => {
    result.rerender(renderSlotTree(ui));
  };

  const emitRealtime = async (
    channel: string,
    payload: unknown,
  ): Promise<void> => {
    const normalized =
      payload === undefined
        ? null
        : strictJsonRoundTrip(payload, `realtime "${channel}" payload`);

    const listeners = realtimeHandlers.get(channel);
    await act(async () => {
      for (const listener of [...(listeners ?? [])]) {
        listener(normalized);
      }
    });
  };

  const setRealtimeConnectionState = async (
    state: PluginRealtimeConnectionState,
  ): Promise<void> => {
    await act(async () => realtimeConnection.setState(state));
  };

  const setComposerText = async (text: string): Promise<void> => {
    await act(async () => commitComposerText(text));
  };

  const setComposerScope = async (
    scope: PluginComposerScope,
  ): Promise<void> => {
    await act(async () => {
      composerScope = scope;
      notifyComposerListeners();
    });
  };

  const unmountSlot = (): void => {
    if (!composerOwnership.active) return;

    try {
      result.unmount();
    } finally {
      releaseSlotOwnership();
    }
  };

  const behavior: RenderedSlotBehaviorDrivers = {
    emitRealtime,
    setRealtimeConnectionState,
    setComposerText,
    setComposerScope,
  };

  const inspection: RenderedSlotInspectionState = {
    rpcCalls,
    navigateCalls,
    experimental_fixedTabOpenCalls,
    experimental_actionHistory: actionHistory,
    experimental_viewState: viewState,
    sidebarActionCalls,
    experimental_chatSelectionWrites,
    experimental_pageBreadcrumbWrites,
    experimental_threadGroupActionCalls: threadGroupActionCalls,
    experimental_environmentArchiveCalls: environmentArchiveCalls,
    sdkCalls,
    experimental_clipboardWrites,
    composer: composerLog,
  };

  return {
    ...result,
    rerender: rerenderSlot,
    unmount: unmountSlot,
    ...behavior,
    ...inspection,
    behavior,
    inspection,
    lifecycle: { rerender: rerenderSlot, unmount: unmountSlot },
  };
}
