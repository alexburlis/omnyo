// @vitest-environment jsdom
const nativeHost = vi.hoisted(() => ({ localHostId: "host-local" }));

// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock("@/hooks/useHostDaemon", () => ({ useHostDaemon: () => nativeHost }));

import { createStore } from "jotai";
import { interfaceDetailPreferenceAtom } from "@/lib/interface-detail";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import {
  projectCommandCatalogQueryKey,
  sidebarNavigationQueryKey,
  systemProvidersQueryKey,
  threadQueryKey,
} from "@/hooks/queries/query-keys";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { ThreadQuestionFormHost } from "@/components/thread/user-questions/ThreadQuestionFormHost";
import { QuestionForm } from "@omnyo/shared-ui/question-form";
import { ChatSuggestions } from "./ChatSuggestions";
import { VoiceInputTextarea } from "./VoiceInputTextarea";
import { PluginImageComposer } from "@/components/plugin/PluginImageComposer";
import type { ExperimentalImageComposerDraft } from "@omnyo/plugin-sdk";
import { buildMessageClipboardHtml } from "../../lib/message-clipboard";

import { MOTION_DURATION_MS, MOTION_EASE } from "@omnyo/shared-ui/motion";
import { renderWithProviders } from "@/test/renderWithProviders";
import {
  createCommandMention,
  createCommandSuggestion,
  createComposerHostMock,
  createVoiceConfigMock,
} from "@/test/mocks/composer";
import {
  installControlledResizeObserver,
  withFakeTimers,
  withIPadOSWebKit,
  withNavigatorIdentity,
  withPointerCoarse,
  withStubbedMatchMedia,
} from "@/test/mocks/browser-apis";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";
import { focusPaneComposer } from "@/lib/pane-composer-focus";
import {
  AttachmentOpenerContext,
  type OpenAttachmentRequest,
} from "@/components/secondary-panel/AttachmentOpenerContext";
import { registerComposerMenuPlugins } from "@/test/fixtures/composer-menu";
import type { DragEvent } from "react";
import { chatFileDropSurfaceProps } from "@/lib/chat-file-drop";
import { resolveThreadMentionDropTarget } from "@/lib/thread-mention-drop";
import { sdk } from "@/lib/sdk";
import type { PromptTextMention } from "@omnyo/domain";
import { createDeferredPromise } from "@omnyo/test-helpers";
import type { TiptapEditorHTMLElement } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { ComposerControl } from "./ComposerToolbar";
import { ComposerThreadDetailsContext } from "./ComposerThreadDetailsContext";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { Dialog, DialogContent, DialogTitle } from "@omnyo/shared-ui/dialog";
import { EditorView } from "@tiptap/pm/view";
import {
  createRef,
  Profiler,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ComponentProps,
  type RefObject,
} from "react";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { ThreadTitleMentionResourcesProvider } from "@/components/thread/ThreadTitleMentions";
import { ThreadContextWindowIndicator } from "@/components/thread/timeline/ThreadContextWindowIndicator";
import {
  EMPTY_ORDERED_MENTION_SUGGESTIONS,
  emptyPromptDraftState,
  promptDraftToInput,
  promptInputToDraft,
  type PromptDraftAttachment,
  type PromptDraftState,
  type PromptMentionSuggestion,
  type ProviderCommandSuggestion,
} from "@omnyo/client-core";
import { createCoreComposerActions } from "@/lib/plugin-composer-handle";
import {
  PaneContext,
  type PaneContextValue,
} from "@/views/thread-detail/PaneContext";
import { getComposerInputLock, useComposer } from "@/lib/plugin-sdk-hooks";
import {
  getComposerTextEffects,
  useComposerTextEffects,
} from "@/lib/composer-text-effects";
import {
  getPluginThreadRowStatus,
  resetPluginThreadRowStatusesForTest,
} from "@/lib/plugin-thread-row-status";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
  type PluginRegistrationSet,
} from "@/lib/plugin-slots";
import {
  PluginComposerHostProvider,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import { getComposerEditorBridge } from "@/lib/composer-editor-registry";
import { QueuedEditorTypeaheadLayoutContext } from "@/components/promptbox/queued-editor-typeahead-layout";
import {
  resetPluginLogoStoreForTest,
  setPluginLogoUrls,
} from "@/lib/plugin-logos";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  INERT_TYPEAHEAD_COMMAND_CONFIG,
  PromptBoxInternal,
  arePromptEditorValuesEqual,
  suppressPromptEditorAnchorActivation,
  type PromptBoxAction,
  type PromptBoxHandle,
  type TypeaheadConfig,
} from "./PromptBoxInternal";
import {
  recordUploadedAttachmentSource,
  usePendingAttachmentUploads,
} from "./usePendingAttachmentUploads";
import {
  promptMentionClipboardDataAttributes,
  serializedTextForPromptMentionResource,
} from "./mentions/prompt-mention-clipboard";
import { orderPromptMentionSuggestions } from "@/hooks/promptMentionCandidates";

const render = (
  ui: Parameters<typeof renderWithProviders>[0],
  options?: Parameters<typeof renderWithProviders>[1],
) => renderWithProviders(ui, { tooltip: true, ...options });

type PromptBoxProps = ComponentProps<typeof PromptBoxInternal>;

const voiceConfig = createVoiceConfigMock;

function pluginRegistrationSet(
  composerCustomizations: NonNullable<
    PluginRegistrationSet["composerCustomizations"]
  >,
): PluginRegistrationSet {
  return makePluginRegistrationSet({
    composerCustomizations,
  });
}

interface PromptChange {
  mentions: PromptTextMention[];
  value: string;
}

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

function createPromptBoxProps(
  overrides: Partial<PromptBoxProps> = {},
): PromptBoxProps {
  return {
    value: "",
    mentionRanges: [],
    onChange: vi.fn(),
    onSubmit: vi.fn(),
    mentionMenuPlacement: "bottom",
    typeahead: {
      mention: {
        results: EMPTY_ORDERED_MENTION_SUGGESTIONS,
        isLoading: false,
        isRefreshing: false,
        isError: false,
        onQueryChange: vi.fn(),
      },
      command: INERT_TYPEAHEAD_COMMAND_CONFIG,
    },
    ...overrides,
  };
}

function renderBox(overrides: Partial<PromptBoxProps> = {}) {
  return render(<PromptBoxInternal {...createPromptBoxProps(overrides)} />);
}

function rerenderBox(
  view: ReturnType<typeof render>,
  overrides: Partial<PromptBoxProps> = {},
) {
  view.rerender(<PromptBoxInternal {...createPromptBoxProps(overrides)} />);
}

function VoiceTranscriptHarness({
  disabled = false,
  onSubmit,
  promptBoxRef,
}: {
  disabled?: boolean;
  onSubmit: (value: string) => void;
  promptBoxRef: RefObject<PromptBoxHandle | null>;
}) {
  const [value, setValue] = useState("Existing prompt");

  const [state, setState] = useState<"transcribing" | "idle">("transcribing");

  return (
    <>
      <PromptBoxInternal
        {...createPromptBoxProps({
          value,
          onChange: (next) => setValue(next),
          onSubmit: () => onSubmit(value),
          submission: disabled ? { disabled: true } : undefined,
          voice: voiceConfig({ state }),
        })}
        promptBoxRef={promptBoxRef}
      />
      <button type="button" onClick={() => setState("idle")}>
        Finish transcription
      </button>
    </>
  );
}

interface MentionStatus {
  isLoading?: boolean;
  isRefreshing?: boolean;
  isError?: boolean;
}

function buildTypeaheadConfig({
  mentionTriggers,
  mentionSuggestions = [],
  onMentionQueryChange = () => {},
  mentionStatus,
  commandSuggestions = [],
  onCommandQueryChange = () => {},
}: {
  mentionTriggers?: TypeaheadConfig["mention"]["triggers"];
  mentionStatus?: MentionStatus;
  mentionSuggestions?: readonly PromptMentionSuggestion[];
  onMentionQueryChange?: TypeaheadConfig["mention"]["onQueryChange"];
  commandSuggestions?: TypeaheadConfig["command"]["suggestions"];
  onCommandQueryChange?: (query: string | null) => void;
} = {}): TypeaheadConfig {
  return {
    mention: {
      triggers: mentionTriggers,
      results: orderPromptMentionSuggestions({
        query: "",
        suggestions: mentionSuggestions,
      }),
      isLoading: mentionStatus?.isLoading ?? false,
      isRefreshing: mentionStatus?.isRefreshing ?? false,
      isError: mentionStatus?.isError ?? false,
      onQueryChange: onMentionQueryChange,
    },
    command: {
      triggers: ["/"],
      suggestions: commandSuggestions,
      isLoading: false,
      isError: false,
      hasMore: false,
      isLoadingMore: false,
      loadMore: () => {},
      onQueryChange: onCommandQueryChange,
    },
  };
}

function PromptBoxRaceHarness({
  onChange,
  value,
}: {
  onChange: PromptBoxProps["onChange"];
  value: string;
}) {
  const promptBoxRef = useRef<PromptBoxHandle | null>(null);
  const insertedForValueRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (value === "" || insertedForValueRef.current === value) return;

    insertedForValueRef.current = value;
    promptBoxRef.current?.focusEnd();
    promptBoxRef.current?.insertTextAtCursor("reply");
  }, [value]);

  return (
    <PromptBoxInternal
      {...createPromptBoxProps({
        onChange,
        value,
      })}
      promptBoxRef={promptBoxRef}
    />
  );
}

function PromptBoxFocusOnMountHarness() {
  const promptBoxRef = useRef<PromptBoxHandle | null>(null);

  useLayoutEffect(() => {
    promptBoxRef.current?.focusEnd();
  }, []);

  return (
    <PromptBoxInternal
      {...createPromptBoxProps()}
      promptBoxRef={promptBoxRef}
    />
  );
}

function PromptBoxHistoryAutoFocusHarness({
  historyResetKey,
}: {
  historyResetKey: string | number;
}) {
  return (
    <>
      <button type="button">Outside focus target</button>
      <PromptBoxInternal
        {...createPromptBoxProps({
          history: {
            currentDraft: emptyPromptDraftState(),
            entries: [],
            onSelectEntry: vi.fn(),
            resetKey: historyResetKey,
          },
        })}
      />
    </>
  );
}

function PromptBoxHistoryAutoFocusAfterLayoutStealHarness({
  historyResetKey,
}: {
  historyResetKey: string | number;
}) {
  const outsideTargetRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    outsideTargetRef.current?.focus();
  }, [historyResetKey]);

  return (
    <>
      <PromptBoxInternal
        {...createPromptBoxProps({
          history: {
            currentDraft: emptyPromptDraftState(),
            entries: [],
            onSelectEntry: vi.fn(),
            resetKey: historyResetKey,
          },
        })}
      />
      <button ref={outsideTargetRef} type="button">
        Late layout focus target
      </button>
    </>
  );
}

function PromptBoxHistoryNavigationHarness({
  entries,
}: {
  entries: PromptDraftState[];
}) {
  const [draft, setDraft] = useState(emptyPromptDraftState);

  return (
    <PromptBoxInternal
      {...createPromptBoxProps({
        value: draft.text,
        mentionRanges: draft.mentions,
        onChange: (text, mentions) =>
          setDraft((current) => ({ ...current, text, mentions })),
        attachments: { items: draft.attachments },
        history: {
          currentDraft: draft,
          entries,
          onSelectEntry: (entry) =>
            createCoreComposerActions({
              getCurrent: () => draft,
              setDraft,
              focus: () => {},
            }).restoreDraft(entry),
          resetKey: "history",
        },
      })}
    />
  );
}

function renderPromptBox(
  initialValue: string,
  options: {
    initialMentionRanges?: PromptTextMention[];
    mentionTriggers?: TypeaheadConfig["mention"]["triggers"];
    mentionSuggestions?: readonly PromptMentionSuggestion[];
    mentionSuggestionsFor?: (
      query: string | null,
    ) => readonly PromptMentionSuggestion[];
    mentionStatus?: (query: string | null) => MentionStatus;
    commandSuggestions?: TypeaheadConfig["command"]["suggestions"];
    onAttachFiles?: (files: File[]) => Promise<PromptDraftAttachment[]>;
    upload?: (files: File[]) => Promise<PromptDraftAttachment[]>;
    initialAttachments?: PromptDraftAttachment[];
    targetHostId?: string | null;
    openAttachment?: (request: OpenAttachmentRequest) => void;
    compact?: boolean;
    inDialog?: boolean;
    props?: Partial<PromptBoxProps>;
  } = {},
) {
  registerComposerMenuPlugins();
  const changes: PromptChange[] = [];
  const onMentionQueryChange = vi.fn();
  const onCommandQueryChange = vi.fn();
  const onSubmit = vi.fn();
  const promptBoxRef = createRef<PromptBoxHandle>();
  const attachmentState = { items: options.initialAttachments ?? [] };

  function PromptBoxHarness({
    targetHostId,
  }: {
    targetHostId: string | null | undefined;
  }) {
    const [value, setValue] = useState(initialValue);
    const [mentionQuery, setMentionQuery] = useState<string | null>(null);

    const [attachmentItems, setAttachmentItems] = useState(
      attachmentState.items,
    );

    useEffect(() => {
      attachmentState.items = attachmentItems;
    }, [attachmentItems]);
    const upload = options.upload;

    const [mentionRanges, setMentionRanges] = useState<PromptTextMention[]>(
      options.initialMentionRanges ?? [],
    );

    const draft = useMemo(
      () => ({ text: value, mentions: mentionRanges, attachments: [] }),
      [value, mentionRanges],
    );

    const host = useMemo<PluginComposerHost>(
      () => ({
        scope: { kind: "new-thread", projectId: null },
        textEffectKey: "prompt-action-composer",
        getCurrent: () => draft,
        subscribeDraft: () => () => {},
        setDraft: (next) => {
          changes.push({ value: next.text, mentions: next.mentions });
          setValue(next.text);
          setMentionRanges(next.mentions);
        },
        focus: () => getPromptEditorElement().focus(),
      }),
      [draft],
    );

    return (
      <PluginComposerHostProvider value={host}>
        <PromptBoxInternal
          value={value}
          mentionRanges={mentionRanges}
          onChange={(nextValue, nextMentions) => {
            changes.push({ mentions: nextMentions, value: nextValue });
            setValue(nextValue);
            setMentionRanges(nextMentions);
          }}
          onSubmit={onSubmit}
          typeahead={buildTypeaheadConfig({
            mentionTriggers: options.mentionTriggers,
            mentionSuggestions: options.mentionSuggestionsFor
              ? options.mentionSuggestionsFor(mentionQuery)
              : options.mentionSuggestions,
            mentionStatus: options.mentionStatus?.(mentionQuery),
            onMentionQueryChange: (query, char) => {
              onMentionQueryChange(query, char);
              setMentionQuery(query);
            },
            commandSuggestions: options.commandSuggestions,
            onCommandQueryChange,
          })}
          mentionMenuPlacement="bottom"
          attachments={
            upload
              ? {
                  items: attachmentItems,
                  targetHostId,
                  onAttachFiles: async (files) => {
                    const added = await upload(files);
                    setAttachmentItems((current) => [...current, ...added]);

                    return added;
                  },
                  onUpdate: (update) => setAttachmentItems(update),
                }
              : { onAttachFiles: options.onAttachFiles }
          }
          promptActions={promptActions}
          promptBoxRef={promptBoxRef}
          {...options.props}
        />
      </PluginComposerHostProvider>
    );
  }

  const composer = (
    <MemoryRouter>
      <AttachmentOpenerContext.Provider value={options.openAttachment ?? null}>
        <PromptBoxHarness targetHostId={options.targetHostId} />
      </AttachmentOpenerContext.Provider>
    </MemoryRouter>
  );

  const ui = options.inDialog ? (
    <Dialog open>
      <DialogContent className="overflow-visible" aria-describedby={undefined}>
        <DialogTitle>New chat</DialogTitle>
        {composer}
      </DialogContent>
    </Dialog>
  ) : (
    composer
  );

  const view = render(
    options.compact === undefined ? (
      ui
    ) : (
      <CompactViewportOverrideProvider isCompactViewport={options.compact}>
        {ui}
      </CompactViewportOverrideProvider>
    ),
  );

  return {
    view,
    changes,
    onMentionQueryChange,
    onCommandQueryChange,
    onSubmit,
    promptBoxRef,
    attachmentPaths: () => attachmentState.items.map((item) => item.path),
    attachmentItems: () => attachmentState.items,
    rerender: () =>
      view.rerender(
        <MemoryRouter>
          <AttachmentOpenerContext.Provider
            value={options.openAttachment ?? null}
          >
            <PromptBoxHarness targetHostId={options.targetHostId} />
          </AttachmentOpenerContext.Provider>
        </MemoryRouter>,
      ),
  };
}

function pressUndo({ redo = false }: { redo?: boolean } = {}) {
  fireEvent.keyDown(getPromptEditorElement(), {
    key: "z",
    ctrlKey: true,
    shiftKey: redo,
  });
}

function uploadedAs(files: File[]): PromptDraftAttachment[] {
  return files.map((file) => ({
    type: "localFile",
    path: `uploads/${file.name}`,
    name: file.name,
  }));
}

function dispatchThroughEditorTarget({
  eventName,
  target,
}: {
  eventName: "auxclick" | "click";
  target: HTMLElement;
}) {
  const editorRoot = document.createElement("div");
  editorRoot.append(target);
  document.body.append(editorRoot);

  let suppressed = false;
  editorRoot.addEventListener(eventName, (event) => {
    suppressed = suppressPromptEditorAnchorActivation(event);
  });

  const event = new MouseEvent(eventName, {
    bubbles: true,
    cancelable: true,
  });

  const defaultAllowed = target.dispatchEvent(event);

  editorRoot.remove();

  return { defaultAllowed, event, suppressed };
}

async function selectPromptAction(label: string) {
  await waitFor(() =>
    expect(document.activeElement).toBe(getPromptEditorElement()),
  );
  await act(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );
  const trigger = screen.getByRole("button", { name: "Prompt actions" });
  fireEvent.pointerDown(trigger, { button: 0 });
  fireEvent.pointerUp(trigger, { button: 0 });
  fireEvent.click(trigger);
  const menu = await screen.findByRole("menu", { name: "Prompt actions" });
  const menuItem = within(menu).getByRole("menuitem", { name: label });
  fireEvent.click(menuItem);
  await waitFor(() =>
    expect(screen.queryByRole("menu", { name: "Prompt actions" })).toBeNull(),
  );

  if (label !== "Attach files") {
    await waitFor(() =>
      expect(document.activeElement).toBe(getPromptEditorElement()),
    );
  }
}

async function selectCommandSuggestion(label: string) {
  const suggestion = await screen.findByRole("option", { name: label });
  fireEvent.mouseDown(suggestion, { button: 0 });
}

function getPromptEditorElement(): HTMLElement {
  const editorElement = document.querySelector(".ProseMirror");

  if (!(editorElement instanceof HTMLElement)) {
    throw new Error("Prompt editor element was not rendered");
  }

  return editorElement;
}

function latestValue(changes: readonly PromptChange[]): string | undefined {
  return changes[changes.length - 1]?.value;
}

function latestChange(
  changes: readonly PromptChange[],
): PromptChange | undefined {
  return changes[changes.length - 1];
}

async function waitForPromptFocus() {
  await waitFor(() =>
    expect(document.activeElement).toBe(getPromptEditorElement()),
  );
}

async function focusPromptEnd(promptBoxRef: RefObject<PromptBoxHandle | null>) {
  await waitFor(() => expect(promptBoxRef.current).not.toBeNull());
  await act(async () => {
    promptBoxRef.current?.focusEnd();
  });
}

function pastePlainText(text: string) {
  pasteClipboard({ plainText: text });
}

function pasteClipboard({
  files = [],
  html = "",
  plainText = "",
}: {
  files?: File[];
  html?: string;
  plainText?: string;
}) {
  fireEvent.paste(getPromptEditorElement(), {
    clipboardData: {
      items: files.map((file) => ({
        kind: "file",
        getAsFile: () => file,
      })),
      getData: (type: string) => {
        if (type === "text/html") return html;

        if (type === "text/plain") return plainText;

        return "";
      },
    },
  });
}

const TOUCH_POINTER = {
  button: 0,
  pointerType: "touch",
  pointerId: 1,
  isPrimary: true,
  clientX: 20,
  clientY: 20,
};

function requireElement<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);

  if (!el) throw new Error(`Missing element: ${selector}`);

  return el;
}

function withComposerTimers(run: () => void | Promise<void>) {
  return withFakeTimers(async () => {
    try {
      await run();
    } finally {
      cleanup();
      vi.advanceTimersByTime(17);
    }
  });
}

function nextAnimationFrame() {
  return act(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );
}

function mockSquareRect(el: Element, size = 40) {
  return vi
    .spyOn(el, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, size, size));
}

function tapTouch(el: Element, coords: Partial<typeof TOUCH_POINTER> = {}) {
  const pointer = { ...TOUCH_POINTER, ...coords };
  fireEvent.pointerDown(el, pointer);
  fireEvent.pointerUp(el, pointer);
  fireEvent.click(el, { detail: 1 });
}

afterEach(async () => {
  cleanup();
  fireEvent.pointerDown(document);
  await new Promise<void>((resolve) => setTimeout(resolve, 2));
  resetPluginLogoStoreForTest();
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
  resetPluginThreadRowStatusesForTest();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("suppressPromptEditorAnchorActivation", () => {
  it("restores the editor selection when pane navigation returns focus", async () => {
    renderBox({ value: "Retained draft" });
    const element = getPromptEditorElement() as TiptapEditorHTMLElement;
    const editor = element.editor;

    if (!editor) throw new Error("Editor was not mounted");
    act(() => {
      editor.commands.setTextSelection({ from: 3, to: 7 });
    });
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    act(() => {
      focusPaneComposer(element);
    });
    expect(document.activeElement).toBe(element);
    expect(editor.state.selection.from).toBe(3);
    expect(editor.state.selection.to).toBe(7);
    expect(window.getSelection()?.toString()).toBe("tain");
    expect(editor.getText()).toBe("Retained draft");
    outside.remove();
  });

  it.each([
    {
      label: "cancels anchor clicks",
      tag: "a",
      text: "https://example.com",
      eventName: "click" as const,
      expectedSuppressed: true,
    },
    {
      label: "cancels auxiliary anchor clicks",
      tag: "a",
      text: "https://example.com",
      eventName: "auxclick" as const,
      expectedSuppressed: true,
    },
    {
      label: "does not cancel ordinary prompt editor clicks",
      tag: "span",
      text: "plain prompt text",
      eventName: "click" as const,
      expectedSuppressed: false,
    },
  ])(
    "$label inside the prompt editor",
    ({ tag, text, eventName, expectedSuppressed }) => {
      const target = document.createElement(tag);

      if (target instanceof HTMLAnchorElement) {
        target.href = text;
      }

      target.textContent = text;
      const result = dispatchThroughEditorTarget({ eventName, target });
      expect(result.suppressed).toBe(expectedSuppressed);
      expect(result.event.defaultPrevented).toBe(expectedSuppressed);
      expect(result.defaultAllowed).toBe(!expectedSuppressed);
    },
  );
});

describe("PromptBoxInternal composer popups", () => {
  it.each(["pointer", "keyboard"] as const)(
    "selects an installed skill by %s inside New chat",
    async (method) => {
      const { changes, promptBoxRef, onSubmit } = renderPromptBox("Use ", {
        inDialog: true,
        commandSuggestions: [
          createCommandSuggestion("read", { source: "skill" }),
          createCommandSuggestion("review", { source: "skill" }),
        ],
      });

      await focusPromptEnd(promptBoxRef);
      await act(async () => promptBoxRef.current?.insertTextAtCursor("/re"));
      const skill = await screen.findByRole("option", { name: "review" });
      const editor = getPromptEditorElement();
      expect(document.activeElement).toBe(editor);

      if (method === "pointer") {
        expect(getComputedStyle(skill).pointerEvents).toBe("auto");
        fireEvent.pointerDown(skill);
        fireEvent.mouseDown(skill, { button: 0 });
      } else {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
        expect(skill.getAttribute("aria-selected")).toBe("true");
        fireEvent.keyDown(editor, { key: "Enter" });
      }

      await waitFor(() => expect(latestValue(changes)).toBe("Use /review "));
      expect(latestChange(changes)?.mentions).toEqual([
        createCommandMention("review", { start: 4, source: "skill" }),
      ]);
      const insertedPill = editor.querySelector(".prompt-mention-pill");
      expect(insertedPill?.getAttribute("data-prompt-mention-kind")).toBe(
        "skill",
      );
      expect(insertedPill?.className).toContain("prompt-mention-pill--skill");
      expect(insertedPill?.textContent).toBe("/reviewSkill");
      expect(onSubmit).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog", { name: "New chat" })).toBeTruthy();
    },
  );

  it.each(["keyboard", "pointer"] as const)(
    "opens Find skills from the slash menu by %s and carries the query",
    async (method) => {
      function FindSkills({
        initialSkillQuery,
      }: {
        initialSkillQuery?: string;
      }) {
        return (
          <input aria-label="Search skills" defaultValue={initialSkillQuery} />
        );
      }

      setPluginSlotRegistrations(
        "skill-discovery",
        pluginRegistrationSet([
          {
            id: "curated-skills",
            experimental_popups: [
              {
                id: "find-skills",
                label: "Find skills",
                component: FindSkills,
              },
            ],
          },
        ]),
      );
      const promptBoxRef = createRef<PromptBoxHandle>();
      const onSubmit = vi.fn();
      renderPromptBox("Keep this draft ", {
        props: {
          promptBoxRef,
          onSubmit,
          typeahead: buildTypeaheadConfig({
            commandSuggestions:
              method === "keyboard"
                ? [
                    {
                      kind: "command",
                      name: "review-existing",
                      source: "skill",
                      origin: "project",
                      description: null,
                      argumentHint: null,
                    },
                  ]
                : [],
          }),
        },
      });
      await focusPromptEnd(promptBoxRef);
      await act(async () =>
        promptBoxRef.current?.insertTextAtCursor("/review"),
      );
      const row = await screen.findByRole("button", { name: "Find skills" });
      const editor = getPromptEditorElement();

      if (method === "keyboard") {
        const installed = screen.getByRole("option", {
          name: /review-existing/,
        });

        expect(
          installed.compareDocumentPosition(row) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        fireEvent.keyDown(editor, { key: "ArrowDown" });
        fireEvent.keyDown(editor, { key: "Enter" });
      } else fireEvent.click(row);

      const search = await screen.findByRole("textbox", {
        name: "Search skills",
      });

      expect(search).toHaveProperty("value", "review");
      expect(editor.textContent).toBe("Keep this draft ");
      expect(onSubmit).not.toHaveBeenCalled();
    },
  );

  it("opens Find skills from the $ trigger and carries the query", async () => {
    function FindSkills({ initialSkillQuery }: { initialSkillQuery?: string }) {
      return (
        <input aria-label="Search skills" defaultValue={initialSkillQuery} />
      );
    }

    setPluginSlotRegistrations(
      "skill-discovery",
      pluginRegistrationSet([
        {
          id: "curated-skills",
          experimental_popups: [
            {
              id: "find-skills",
              label: "Find skills",
              component: FindSkills,
            },
          ],
        },
      ]),
    );
    const promptBoxRef = createRef<PromptBoxHandle>();
    const baseTypeahead = buildTypeaheadConfig({ commandSuggestions: [] });
    renderPromptBox("Use ", {
      props: {
        promptBoxRef,
        onSubmit: vi.fn(),
        typeahead: {
          ...baseTypeahead,
          command: {
            ...baseTypeahead.command,
            triggers: ["/", "$"],
          },
        },
      },
    });
    await focusPromptEnd(promptBoxRef);
    await act(async () => promptBoxRef.current?.insertTextAtCursor("$lint"));

    const row = await screen.findByRole("button", { name: "Find skills" });
    fireEvent.mouseDown(row, { button: 0 });

    const search = await screen.findByRole("textbox", {
      name: "Search skills",
    });

    expect(search).toHaveProperty("value", "lint");
  });

  it("remounts Find skills with updated initialSkillQuery on reopen", async () => {
    function FindSkills({ initialSkillQuery }: { initialSkillQuery?: string }) {
      return (
        <input aria-label="Search skills" defaultValue={initialSkillQuery} />
      );
    }

    setPluginSlotRegistrations(
      "skill-discovery",
      pluginRegistrationSet([
        {
          id: "curated-skills",
          experimental_popups: [
            {
              id: "find-skills",
              label: "Find skills",
              component: FindSkills,
            },
          ],
        },
      ]),
    );
    const promptBoxRef = createRef<PromptBoxHandle>();
    renderPromptBox("", {
      props: {
        promptBoxRef,
        onSubmit: vi.fn(),
        typeahead: buildTypeaheadConfig({
          commandSuggestions: [],
        }),
      },
    });
    await focusPromptEnd(promptBoxRef);
    await act(async () => promptBoxRef.current?.insertTextAtCursor("/alpha"));
    fireEvent.mouseDown(
      await screen.findByRole("button", { name: "Find skills" }),
      { button: 0 },
    );

    const first = await screen.findByRole("textbox", {
      name: "Search skills",
    });

    expect(first).toHaveProperty("value", "alpha");
    fireEvent.keyDown(first, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Find skills" })).toBeNull(),
    );

    await focusPromptEnd(promptBoxRef);
    await act(async () => promptBoxRef.current?.insertTextAtCursor("/beta"));
    fireEvent.mouseDown(
      await screen.findByRole("button", { name: "Find skills" }),
      { button: 0 },
    );

    const second = await screen.findByRole("textbox", {
      name: "Search skills",
    });

    expect(second).toHaveProperty("value", "beta");
  });

  it("defers Escape to popups opting into custom Escape and ignores portaled context-menu clicks", async () => {
    const customEscape = vi.fn();

    function CustomPopup() {
      return (
        <div
          data-composer-popup-escape="custom"
          onKeyDown={(event) => {
            if (event.key === "Escape") customEscape();
          }}
        >
          <input aria-label="Custom popup input" />
        </div>
      );
    }

    setPluginSlotRegistrations(
      "skill-discovery",
      pluginRegistrationSet([
        {
          id: "curated-skills",
          experimental_popups: [
            {
              id: "find-skills",
              label: "Find skills",
              component: CustomPopup,
            },
          ],
        },
      ]),
    );
    const promptBoxRef = createRef<PromptBoxHandle>();
    renderPromptBox("", {
      props: {
        promptBoxRef,
        onSubmit: vi.fn(),
        typeahead: buildTypeaheadConfig({
          commandSuggestions: [],
        }),
      },
    });
    await focusPromptEnd(promptBoxRef);
    await act(async () => promptBoxRef.current?.insertTextAtCursor("/x"));
    fireEvent.mouseDown(
      await screen.findByRole("button", { name: "Find skills" }),
      { button: 0 },
    );

    const input = await screen.findByRole("textbox", {
      name: "Custom popup input",
    });

    fireEvent.keyDown(input, { key: "Escape" });
    expect(customEscape).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "Find skills" })).toBeTruthy();

    const menu = document.createElement("div");
    menu.setAttribute("data-omnyo-context-menu", "");
    document.body.appendChild(menu);

    try {
      fireEvent.pointerDown(menu);
      expect(screen.getByRole("dialog", { name: "Find skills" })).toBeTruthy();
    } finally {
      menu.remove();
    }
  });

  async function checkDelayedSearchFocus(inDialog: boolean) {
    function AsyncPopup() {
      const [ready, setReady] = useState(false);
      useEffect(() => {
        const timer = setTimeout(() => setReady(true), 20);

        return () => clearTimeout(timer);
      }, []);

      return ready ? (
        <input aria-label="Delayed search" />
      ) : (
        <div>Loading…</div>
      );
    }

    setPluginSlotRegistrations(
      "skill-discovery",
      pluginRegistrationSet([
        {
          id: "curated-skills",
          experimental_popups: [
            {
              id: "find-skills",
              label: "Find skills",
              component: AsyncPopup,
            },
          ],
        },
      ]),
    );
    const promptBoxRef = createRef<PromptBoxHandle>();
    renderPromptBox("", {
      inDialog,
      props: {
        promptBoxRef,
        onSubmit: vi.fn(),
        typeahead: buildTypeaheadConfig({
          commandSuggestions: [],
        }),
      },
    });
    await focusPromptEnd(promptBoxRef);
    await act(async () => promptBoxRef.current?.insertTextAtCursor("/late"));
    fireEvent.mouseDown(
      await screen.findByRole("button", { name: "Find skills" }),
      { button: 0 },
    );

    const delayed = await screen.findByRole("textbox", {
      name: "Delayed search",
    });

    await waitFor(() => expect(document.activeElement).toBe(delayed));
  }

  it("focuses an interactive popup input mounted asynchronously after open", async () => {
    await checkDelayedSearchFocus(false);
  });

  it("keeps keyboard focus in Find skills inside New chat", async () => {
    await checkDelayedSearchFocus(true);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Delayed search" }), {
      key: "Escape",
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(getPromptEditorElement()),
    );
    expect(screen.getByRole("dialog", { name: "New chat" })).toBeTruthy();
  });

  function SavedPrompts() {
    const composer = useComposer();

    return (
      <div>
        <input aria-label="Search saved prompts" />
        <button
          type="button"
          onClick={() => {
            composer.insert("saved ");
            composer.experimental_closePopup();
          }}
        >
          Insert saved prompt
        </button>
        <button
          type="button"
          onClick={() => composer.experimental_openPopup("recent-files")}
        >
          Open recent files
        </button>
      </div>
    );
  }

  function RecentFiles() {
    const composer = useComposer();

    return (
      <div>
        <input aria-label="Search recent files" />
        <button
          type="button"
          onClick={() => composer.experimental_openPopup("saved-prompts")}
        >
          Open saved prompts
        </button>
      </div>
    );
  }

  function registerPopup(
    scopes?: readonly ("thread" | "new-thread")[],
    opener?: ComponentType,
  ) {
    setPluginSlotRegistrations(
      "saved-prompts",
      pluginRegistrationSet([
        {
          id: "library",
          scopes,
          experimental_popups: [
            {
              id: "saved-prompts",
              label: "Saved prompts",
              component: SavedPrompts,
            },
            {
              id: "recent-files",
              label: "Recent files",
              component: RecentFiles,
            },
          ],
          plusMenu: [
            {
              id: "open",
              label: "Saved prompts",
              run: ({ composer }) => {
                composer.experimental_openPopup("saved-prompts");
              },
            },
          ],
        },
        ...(opener
          ? [
              {
                id: "opener",
                actions: [{ id: "open-popup", component: opener }],
              },
            ]
          : []),
      ]),
    );
  }

  async function openPopupFromMenu() {
    fireEvent.click(screen.getByRole("button", { name: "Prompt actions" }));
    const menu = await screen.findByRole("menu", { name: "Prompt actions" });
    fireEvent.click(
      within(menu).getByRole("menuitem", { name: "Saved prompts" }),
    );
  }

  it.each(["top", "bottom"] as const)(
    "opens from a composer menu %s and inserts at the preserved cursor",
    async (placement) => {
      registerPopup();
      renderPromptBox("hello world", {
        props: { mentionMenuPlacement: placement },
      });
      await waitForPromptFocus();

      const editor = (getPromptEditorElement() as TiptapEditorHTMLElement)
        .editor;

      if (!editor) throw new Error("Composer editor is missing");
      act(() => editor.commands.setTextSelection(7));
      await openPopupFromMenu();

      const popup = await screen.findByRole("dialog", {
        name: "Saved prompts",
      });

      expect(popup.closest("[data-omnyo-portaled-overlay]")).toBe(popup);
      expect(getPromptEditorElement().closest("form")?.contains(popup)).toBe(
        false,
      );
      await waitFor(() =>
        expect(document.activeElement).toBe(within(popup).getByRole("textbox")),
      );
      fireEvent.click(
        within(popup).getByRole("button", { name: "Insert saved prompt" }),
      );
      await waitFor(() => expect(editor.getText()).toBe("hello saved world"));
      expect(
        screen.queryByRole("dialog", { name: "Saved prompts" }),
      ).toBeNull();
      await waitForPromptFocus();
    },
  );

  it("opens popups from plus-menu rows even when scoped customizations are suppressed", async () => {
    registerPopup();
    renderPromptBox("hello world", {
      props: { suppressPluginComposerCustomizations: true },
    });
    await waitForPromptFocus();

    await openPopupFromMenu();

    expect(
      await screen.findByRole("dialog", { name: "Saved prompts" }),
    ).toBeTruthy();
  });

  it("switches between popups in one customization by popup id", async () => {
    registerPopup();
    renderPromptBox("draft");
    await waitForPromptFocus();
    await openPopupFromMenu();
    const saved = await screen.findByRole("dialog", { name: "Saved prompts" });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(saved).getByRole("textbox")),
    );
    fireEvent.click(
      within(saved).getByRole("button", { name: "Open recent files" }),
    );
    const recent = await screen.findByRole("dialog", { name: "Recent files" });
    expect(screen.queryByRole("dialog", { name: "Saved prompts" })).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(within(recent).getByRole("textbox")),
    );
    fireEvent.click(
      within(recent).getByRole("button", { name: "Open saved prompts" }),
    );

    const reopened = await screen.findByRole("dialog", {
      name: "Saved prompts",
    });

    expect(screen.queryByRole("dialog", { name: "Recent files" })).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(reopened).getByRole("textbox"),
      ),
    );
  });

  it("replaces suggestions and keeps their trigger dismissed through popup focus transfer", async () => {
    registerPopup();
    renderPromptBox("@");
    await waitForPromptFocus();
    await screen.findByText("Type to search mentions");
    await openPopupFromMenu();

    const search = await screen.findByRole("textbox", {
      name: "Search saved prompts",
    });

    await waitFor(() => expect(document.activeElement).toBe(search));
    expect(screen.queryByText("Type to search mentions")).toBeNull();
    fireEvent.keyDown(search, { key: "Escape" });
    await waitForPromptFocus();
    expect(screen.queryByRole("dialog", { name: "Saved prompts" })).toBeNull();
    expect(screen.queryByText("Type to search mentions")).toBeNull();
    const editor = (getPromptEditorElement() as TiptapEditorHTMLElement).editor;

    if (!editor) throw new Error("Composer editor is missing");
    act(() => {
      editor.commands.setContent("next @");
      editor.commands.setTextSelection(7);
    });
    await screen.findByText("Type to search mentions");
    fireEvent.keyDown(editor.view.dom, { key: "Escape" });
    expect(
      document.querySelector("[data-promptbox-typeahead-menu]"),
    ).toBeNull();
    expect(
      screen
        .getByText("Type to search mentions")
        .closest("[aria-hidden][inert]")?.className,
    ).toContain("animate-out");
    await waitFor(() =>
      expect(screen.queryByText("Type to search mentions")).toBeNull(),
    );
  });

  it("honors scope, rejects another plugin's close, and closes on plugin removal", async () => {
    const openResult = vi.fn();

    function OpenScopedPopup() {
      const composer = useComposer();

      return (
        <button
          type="button"
          onClick={() =>
            openResult(composer.experimental_openPopup("saved-prompts"))
          }
        >
          Open scoped popup
        </button>
      );
    }

    registerPopup(["thread"], OpenScopedPopup);
    renderPromptBox("draft");
    await waitForPromptFocus();
    fireEvent.click(screen.getByRole("button", { name: "Open scoped popup" }));
    expect(openResult).toHaveBeenLastCalledWith(false);
    act(() => registerPopup(undefined, OpenScopedPopup));
    const foreignClose = vi.fn();

    function OtherPlugin() {
      const composer = useComposer();

      return (
        <button
          type="button"
          onClick={() => foreignClose(composer.experimental_closePopup())}
        >
          Other plugin close
        </button>
      );
    }

    act(() =>
      setPluginSlotRegistrations(
        "other-plugin",
        pluginRegistrationSet([
          {
            id: "tools",
            actions: [{ id: "close", component: OtherPlugin }],
          },
        ]),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open scoped popup" }));
    expect(openResult).toHaveBeenLastCalledWith(true);
    await screen.findByRole("dialog", { name: "Saved prompts" });
    fireEvent.click(screen.getByRole("button", { name: "Other plugin close" }));
    expect(foreignClose).toHaveBeenCalledWith(false);
    expect(screen.getByRole("dialog", { name: "Saved prompts" })).toBeTruthy();
    act(() => resetPluginSlotStoreForTest());
    expect(screen.queryByRole("dialog", { name: "Saved prompts" })).toBeNull();
  });

  it("defers compact content and retains it without making the app root inert", async () => {
    function OpenPopup() {
      const composer = useComposer();

      return (
        <button
          type="button"
          onClick={() => composer.experimental_openPopup("saved-prompts")}
        >
          Open popup
        </button>
      );
    }

    registerPopup(undefined, OpenPopup);
    const { view } = renderPromptBox("draft", { compact: true });
    await waitForPromptFocus();
    fireEvent.click(screen.getByRole("button", { name: "Open popup" }));
    expect(
      screen.queryByRole("textbox", { name: "Search saved prompts" }),
    ).toBeNull();
    expect(
      document.querySelector("[data-responsive-drawer-placeholder]"),
    ).not.toBeNull();

    const search = await screen.findByRole("textbox", {
      name: "Search saved prompts",
    });

    expect(view.container.hasAttribute("inert")).toBe(false);
    expect(view.container.hasAttribute("aria-hidden")).toBe(false);
    fireEvent.change(search, { target: { value: "keep this" } });
    fireEvent.keyDown(search, { key: "Escape" });
    await waitFor(() =>
      expect(
        document.querySelector(
          "[data-persistent-drawer-content][data-state='closed']",
        ),
      ).not.toBeNull(),
    );
    expect(document.contains(search)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Open popup" }));
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: "Search saved prompts" }),
      ).toBe(search),
    );
    expect(search).toHaveProperty("value", "keep this");
  });
});

describe("PromptBoxInternal controlled value sync", () => {
  it("uses the initial document once and still applies external draft changes", () => {
    const dispatch = vi.spyOn(EditorView.prototype, "dispatch");

    try {
      const view = renderBox({ value: "Initial draft" });
      const element = getPromptEditorElement() as TiptapEditorHTMLElement;
      const changes = () => dispatch.mock.calls.filter(([tr]) => tr.docChanged);

      expect(element.editor?.getText()).toBe("Initial draft");
      expect(element.editor?.state.selection.from).toBe(
        "Initial draft".length + 1,
      );
      expect(changes()).toHaveLength(0);
      rerenderBox(view, { value: "Restored draft" });
      expect(element.editor?.getText()).toBe("Restored draft");
      expect(changes()).toHaveLength(1);
      rerenderBox(view, { value: "Initial draft" });
      expect(element.editor?.getText()).toBe("Initial draft");
      expect(changes()).toHaveLength(2);
    } finally {
      dispatch.mockRestore();
    }
  });

  it("compares cloned mention values without serializing the prompt text", () => {
    const resource = {
      kind: "path" as const,
      source: "workspace" as const,
      entryKind: "file" as const,
      path: "src/a.ts",
      label: "a.ts",
    };

    const mention: PromptTextMention = {
      start: 4,
      end: 10,
      resource,
    };

    const left = { text: "see @a.ts", mentions: [mention] };

    expect(
      arePromptEditorValuesEqual(left, {
        text: left.text,
        mentions: [{ ...mention, resource: { ...resource } }],
      }),
    ).toBe(true);
    expect(
      arePromptEditorValuesEqual(left, {
        text: left.text,
        mentions: [
          {
            ...mention,
            resource: { ...resource, path: "src/b.ts" },
          },
        ],
      }),
    ).toBe(false);
  });

  it("suppresses and restores plugin customizations without remounting the editor, keeping plus-menu rows", () => {
    setPluginSlotRegistrations(
      "pending-test",
      pluginRegistrationSet([
        {
          id: "tools",
          actions: [
            { id: "action", component: () => <button>Plugin action</button> },
          ],
          plusMenu: [
            {
              id: "menu",
              label: "Plugin menu item",
              run: () => {},
            },
          ],
        },
      ]),
    );
    const props = createPromptBoxProps({ value: "Retained draft" });
    const view = render(<PromptBoxInternal {...props} />);
    const editor = getPromptEditorElement();

    expect(screen.getByRole("button", { name: "Plugin action" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Prompt actions" })).toBeTruthy();

    view.rerender(
      <PromptBoxInternal {...props} suppressPluginComposerCustomizations />,
    );

    expect(screen.queryByRole("button", { name: "Plugin action" })).toBeNull();
    expect(screen.getByRole("button", { name: "Prompt actions" })).toBeTruthy();
    expect(getPromptEditorElement()).toBe(editor);

    view.rerender(
      <PromptBoxInternal
        {...props}
        suppressPluginComposerCustomizations={false}
      />,
    );

    expect(screen.getByRole("button", { name: "Plugin action" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Prompt actions" })).toBeTruthy();
    expect(getPromptEditorElement()).toBe(editor);
  });

  it("decorates only draft text and removes the effect when cleared", async () => {
    const props = createPromptBoxProps({ value: "Keep this draft readable" });

    const view = render(
      <PromptBoxInternal
        {...props}
        textEffects={[
          {
            pluginId: "test",
            effect: { className: "test-text-effect" },
            order: 0,
          },
        ]}
      />,
    );

    await waitFor(() => {
      expect(
        view.container.querySelector(".test-text-effect")?.textContent,
      ).toBe("Keep this draft readable");
    });
    expect(
      view.container
        .querySelector("[data-promptbox]")
        ?.classList.contains("test-text-effect"),
    ).toBe(false);

    view.rerender(<PromptBoxInternal {...props} textEffects={[]} />);
    await waitFor(() => {
      expect(view.container.querySelector(".test-text-effect")).toBeNull();
    });
  });

  it("paints simultaneous imperative plugin effects and removes owners independently", async () => {
    const props = createPromptBoxProps({ value: "Overlapping effects" });

    const alpha = {
      pluginId: "alpha",
      effect: { className: "alpha-effect" },
      order: 1,
    } as const;

    const zeta = {
      pluginId: "zeta",
      effect: { className: "zeta-effect" },
      order: 2,
    } as const;

    const view = render(
      <PromptBoxInternal {...props} textEffects={[alpha, zeta]} />,
    );

    await waitFor(() => {
      expect(view.container.querySelector(".alpha-effect")?.textContent).toBe(
        "Overlapping effects",
      );
      expect(view.container.querySelector(".zeta-effect")?.textContent).toBe(
        "Overlapping effects",
      );
    });
    view.rerender(<PromptBoxInternal {...props} textEffects={[zeta]} />);
    await waitFor(() => {
      expect(view.container.querySelector(".alpha-effect")).toBeNull();
      expect(view.container.querySelector(".zeta-effect")?.textContent).toBe(
        "Overlapping effects",
      );
    });

    view.rerender(<PromptBoxInternal {...props} textEffects={[]} />);
    await waitFor(() => {
      expect(view.container.querySelector(".zeta-effect")).toBeNull();
    });
  });

  it("wires scoped plugin rich-text rules and draft observers without rebuilding the editor", async () => {
    const onDraftChange = vi.fn();
    setPluginSlotRegistrations(
      "rich-text",
      pluginRegistrationSet([
        {
          id: "active",
          scopes: ["new-thread"],
          richText: {
            effects: [
              {
                id: "paint",
                className: "plugin-draft-paint",
                match: (text) => [{ from: 0, to: text.length }],
              },
            ],
            onDraftChange,
          },
        },
        {
          id: "wrong-scope",
          scopes: ["thread"],
          richText: {
            effects: [
              {
                id: "hidden",
                className: "wrong-scope-paint",
                match: (text) => [{ from: 0, to: text.length }],
              },
            ],
          },
        },
      ]),
    );
    const props = createPromptBoxProps({ value: "Decorate this draft" });
    const view = render(<PromptBoxInternal {...props} />);
    const editor = getPromptEditorElement();

    await waitFor(() => {
      expect(
        view.container.querySelector(".plugin-draft-paint")?.textContent,
      ).toBe("Decorate this draft");
    });
    expect(view.container.querySelector(".wrong-scope-paint")).toBeNull();
    await waitFor(() => {
      expect(onDraftChange).toHaveBeenCalledWith(
        { text: "Decorate this draft", mentions: [] },
        expect.objectContaining({
          scope: { kind: "new-thread", projectId: null },
          draft: expect.objectContaining({ text: "Decorate this draft" }),
        }),
      );
    });

    act(() => {
      setPluginSlotRegistrations(
        "rich-text",
        pluginRegistrationSet([
          {
            id: "replacement",
            richText: {
              effects: [
                {
                  id: "paint-next",
                  className: "plugin-draft-paint-next",
                  match: (text) => [{ from: 0, to: text.length }],
                },
              ],
            },
          },
        ]),
      );
    });
    await waitFor(() => {
      expect(view.container.querySelector(".plugin-draft-paint")).toBeNull();
      expect(
        view.container.querySelector(".plugin-draft-paint-next")?.textContent,
      ).toBe("Decorate this draft");
    });
    expect(getPromptEditorElement()).toBe(editor);

    view.rerender(
      <PromptBoxInternal {...props} suppressPluginComposerCustomizations />,
    );
    await waitFor(() => {
      expect(
        view.container.querySelector(".plugin-draft-paint-next"),
      ).toBeNull();
    });
    expect(getPromptEditorElement()).toBe(editor);
  });

  it("unregisters the previous composer when the prompt box switches drafts", () => {
    const host = (queuedMessageId: string) =>
      createComposerHostMock({
        kind: "queued-message",
        threadId: "thread-1",
        queuedMessageId,
      });

    const props = createPromptBoxProps({ value: "" });

    const rendered = render(
      <PluginComposerHostProvider value={host("message-1")}>
        <PromptBoxInternal {...props} />
      </PluginComposerHostProvider>,
    );

    expect(getComposerEditorBridge("queued-message:message-1")).not.toBeNull();

    rendered.rerender(
      <PluginComposerHostProvider value={host("message-2")}>
        <PromptBoxInternal {...props} />
      </PluginComposerHostProvider>,
    );
    expect(getComposerEditorBridge("queued-message:message-1")).toBeNull();
    expect(getComposerEditorBridge("queued-message:message-2")).not.toBeNull();

    rendered.unmount();
    expect(getComposerEditorBridge("queued-message:message-2")).toBeNull();
  });

  it("refreshes draft observers when the composer scope identity changes", async () => {
    const onDraftChange = vi.fn();
    setPluginSlotRegistrations(
      "scope-observer",
      pluginRegistrationSet([
        {
          id: "queued-message-observer",
          scopes: ["queued-message"],
          richText: { onDraftChange },
        },
      ]),
    );

    const draft = {
      ...emptyPromptDraftState(),
      text: "Unchanged draft",
    };

    const host = (queuedMessageId: string) =>
      createComposerHostMock(
        { kind: "queued-message", threadId: "thread-1", queuedMessageId },
        { getCurrent: () => draft },
      );

    const props = createPromptBoxProps({ value: draft.text });

    const rendered = render(
      <PluginComposerHostProvider value={host("message-1")}>
        <PromptBoxInternal {...props} />
      </PluginComposerHostProvider>,
    );

    await waitFor(() => {
      expect(onDraftChange).toHaveBeenCalledWith(
        { text: draft.text, mentions: [] },
        expect.objectContaining({
          scope: expect.objectContaining({ queuedMessageId: "message-1" }),
        }),
      );
    });
    onDraftChange.mockClear();

    rendered.rerender(
      <PluginComposerHostProvider value={host("message-2")}>
        <PromptBoxInternal {...props} />
      </PluginComposerHostProvider>,
    );

    await waitFor(() => {
      expect(onDraftChange).toHaveBeenCalledWith(
        { text: draft.text, mentions: [] },
        expect.objectContaining({
          scope: expect.objectContaining({ queuedMessageId: "message-2" }),
        }),
      );
    });
  });

  it.each([
    {
      label: "plain text",
      clipboard: { plainText: " — café\nnext" },
      expectedValue: "ask Alice — café\nnext",
    },
    {
      label: "structured blockquote",
      clipboard: {
        html: "<blockquote><p>quoted café</p></blockquote><p>after paste</p>",
        plainText: "> quoted café\n\nafter paste",
      },
      expectedValue: "ask Alice\n> quoted café\n\nafter paste",
    },
  ])(
    "preserves decorated serialization, mentions, and history through a real $label paste",
    async ({ clipboard, expectedValue }) => {
      setPluginSlotRegistrations(
        "clipboard-decoration",
        pluginRegistrationSet([
          {
            id: "paint",
            richText: {
              effects: [
                {
                  id: "whole-draft",
                  className: "clipboard-paste-decoration",
                  match: (text) => [{ from: 0, to: text.length }],
                },
              ],
            },
          },
        ]),
      );
      const initialValue = "ask Alice";

      const initialMentions: PromptTextMention[] = [
        {
          start: 4,
          end: 9,
          resource: {
            kind: "plugin",
            pluginId: "sample",
            icon: null,
            itemId: "people:alice",
            label: "Alice",
          },
        },
      ];

      const { changes, promptBoxRef } = renderPromptBox(initialValue, {
        initialMentionRanges: initialMentions,
      });

      await focusPromptEnd(promptBoxRef);
      await waitFor(() =>
        expect(
          document.querySelector(".clipboard-paste-decoration"),
        ).not.toBeNull(),
      );
      pasteClipboard(clipboard);

      await waitFor(() => expect(latestValue(changes)).toBe(expectedValue));
      expect(latestChange(changes)?.mentions).toEqual(initialMentions);
      expect(
        document.querySelector(".clipboard-paste-decoration"),
      ).not.toBeNull();

      fireEvent.keyDown(getPromptEditorElement(), {
        key: "z",
        code: "KeyZ",
        ctrlKey: true,
      });
      await waitFor(() => expect(latestValue(changes)).toBe(initialValue));
      expect(latestChange(changes)?.mentions).toEqual(initialMentions);
      expect(
        document.querySelector(".clipboard-paste-decoration"),
      ).not.toBeNull();

      fireEvent.keyDown(getPromptEditorElement(), {
        key: "z",
        code: "KeyZ",
        ctrlKey: true,
        shiftKey: true,
      });
      await waitFor(() => expect(latestValue(changes)).toBe(expectedValue));
      expect(latestChange(changes)?.mentions).toEqual(initialMentions);
      expect(
        document.querySelector(".clipboard-paste-decoration"),
      ).not.toBeNull();
    },
  );

  it("honors early focusEnd requests once the editor is ready", () =>
    withPointerCoarse(false, async () => {
      render(<PromptBoxFocusOnMountHarness />);
      await waitForPromptFocus();
    }));

  it("keeps iOS feedback to one pulse per software keyboard edit", () =>
    withPointerCoarse(true, () => {
      const shell = installNativeShellForTest();

      try {
        renderBox();
        const editor = getPromptEditorElement();
        act(() => editor.focus());

        const edit = (inputType: string, data = "", isComposing = false) => {
          const options = { bubbles: true, inputType, data, isComposing };

          const before = new InputEvent("beforeinput", {
            ...options,
            cancelable: true,
          });

          expect(fireEvent(editor, before)).toBe(true);
          fireEvent(editor, new InputEvent("input", options));
        };

        edit("insertText", "a");
        document.body.dataset.softwareKeyboard = "composer";
        edit("insertFromPaste", "b");
        edit("insertReplacementText", "c");
        edit("insertText", "dictated words");
        edit("insertText", "d", true);
        expect(shell.messages()).toEqual([]);

        const text = "typing quickly";

        for (const key of text) edit("insertText", key);
        edit("deleteContentBackward");
        edit("insertParagraph");
        expect(shell.messages()).toEqual(
          Array(text.length + 2).fill({ type: "haptic", kind: "selection" }),
        );
      } finally {
        document.body.removeAttribute("data-software-keyboard");
        removeNativeShellForTest();
      }
    }));

  it("skips passive autofocus on coarse pointers", () =>
    withPointerCoarse(true, async () => {
      renderBox();
      await waitFor(() =>
        expect(getPromptEditorElement()).toBeInstanceOf(HTMLElement),
      );
      expect(document.activeElement).not.toBe(getPromptEditorElement());
    }));

  it.each([
    { keyboard: true, keepsRowFocus: true },
    { keyboard: false, keepsRowFocus: false },
  ])(
    "keeps a keyboard-focused sidebar chat focused when composer autofocus starts (keyboard: $keyboard)",
    ({ keyboard, keepsRowFocus }) =>
      withPointerCoarse(false, async () => {
        const row = document.createElement("a");
        row.href = "#";
        row.setAttribute("data-sidebar-thread-id", "thr_next");
        const matches = row.matches.bind(row);
        Object.defineProperty(row, "matches", {
          value: (selector: string) =>
            selector.includes(":focus-visible")
              ? keyboard && matches(selector.replace(":focus-visible", ""))
              : matches(selector),
        });
        document.body.append(row);

        try {
          const props = createPromptBoxProps({ autoFocus: false });
          const view = render(<PromptBoxInternal {...props} />);
          await waitFor(() =>
            expect(getPromptEditorElement()).toBeInstanceOf(HTMLElement),
          );
          row.focus();
          view.rerender(<PromptBoxInternal {...props} autoFocus />);
          await nextAnimationFrame();
          expect(document.activeElement === row).toBe(keepsRowFocus);
        } finally {
          row.remove();
        }
      }),
  );

  it("leaves the caret alone when it mounts in an unfocused split pane", () =>
    withPointerCoarse(false, async () => {
      const pane = (isFocused: boolean): PaneContextValue => ({
        paneId: "pane-2",
        isFocused,
        isSplitPane: true,
        onRequestClose: null,
        isMaximized: false,
        onToggleMaximize: null,
        isBoundedPane: true,
        isTopRow: true,
        ownsWindowTopLeft: false,
        navigateInPane: () => undefined,
      });

      const props = createPromptBoxProps();

      const view = render(
        <PaneContext.Provider value={pane(false)}>
          <PromptBoxInternal {...props} />
        </PaneContext.Provider>,
      );

      await waitFor(() =>
        expect(getPromptEditorElement()).toBeInstanceOf(HTMLElement),
      );
      await nextAnimationFrame();
      expect(document.activeElement).not.toBe(getPromptEditorElement());

      view.rerender(
        <PaneContext.Provider value={pane(true)}>
          <PromptBoxInternal {...props} />
        </PaneContext.Provider>,
      );
      await nextAnimationFrame();
      expect(document.activeElement).not.toBe(getPromptEditorElement());
    }));

  it.each(["dialog", "trigger"])(
    "preserves focus in an open popover (%s) during deferred composer autofocus",
    (target) =>
      withPointerCoarse(false, async () => {
        const props = createPromptBoxProps({ autoFocus: false });
        const view = render(<PromptBoxInternal {...props} />);
        await waitFor(() =>
          expect(getPromptEditorElement()).toBeInstanceOf(HTMLElement),
        );
        const popover = document.createElement("div");
        const button = document.createElement("button");

        if (target === "dialog") {
          popover.setAttribute("role", "dialog");
        } else {
          button.setAttribute("aria-haspopup", "dialog");
          button.setAttribute("aria-expanded", "true");
        }

        popover.append(button);
        document.body.append(popover);

        try {
          button.focus();
          view.rerender(<PromptBoxInternal {...props} autoFocus />);
          await nextAnimationFrame();
          expect(document.activeElement).toBe(button);
        } finally {
          popover.remove();
        }
      }),
  );

  it.each(["rename", "answer", "comment"])(
    "preserves a focused %s field when composer autofocus starts",
    (kind) =>
      withPointerCoarse(false, async () => {
        const rename = document.createElement("span");

        if (kind === "rename")
          rename.setAttribute("data-sidebar-rename-editor", "");

        const input = document.createElement(
          kind === "comment" ? "textarea" : "input",
        );

        rename.append(input);
        document.body.append(rename);

        try {
          const props = createPromptBoxProps({ autoFocus: false });
          const view = render(<PromptBoxInternal {...props} />);
          await waitFor(() =>
            expect(getPromptEditorElement()).toBeInstanceOf(HTMLElement),
          );
          input.focus();
          view.rerender(<PromptBoxInternal {...props} autoFocus />);
          await nextAnimationFrame();
          expect(document.activeElement).toBe(input);
        } finally {
          rename.remove();
        }
      }),
  );

  it.each([
    { elsewhereFocused: true, takesFocus: false },
    { elsewhereFocused: false, takesFocus: true },
  ])(
    "yields autofocus to focus held elsewhere only when asked (elsewhere focused: $elsewhereFocused)",
    ({ elsewhereFocused, takesFocus }) =>
      withPointerCoarse(false, async () => {
        const launcherEditor = document.createElement("textarea");
        document.body.append(launcherEditor);
        const yieldsExistingFocus = vi.fn(() => true);

        try {
          const props = createPromptBoxProps({
            autoFocus: false,
            yieldsExistingFocus,
          });

          const view = render(<PromptBoxInternal {...props} />);
          await waitFor(() =>
            expect(getPromptEditorElement()).toBeInstanceOf(HTMLElement),
          );

          if (elsewhereFocused) launcherEditor.focus();
          view.rerender(<PromptBoxInternal {...props} autoFocus />);
          await nextAnimationFrame();

          expect(yieldsExistingFocus).toHaveBeenCalledOnce();
          expect(document.activeElement === getPromptEditorElement()).toBe(
            takesFocus,
          );
          expect(document.activeElement === launcherEditor).toBe(!takesFocus);
        } finally {
          launcherEditor.remove();
        }
      }),
  );

  it("releases passive editor focus when autofocus becomes blocked", () =>
    withPointerCoarse(false, async () => {
      const baseProps = createPromptBoxProps();
      const view = render(<PromptBoxInternal {...baseProps} />);
      await waitForPromptFocus();
      view.rerender(<PromptBoxInternal {...baseProps} autoFocus={false} />);
      await waitFor(() =>
        expect(document.activeElement).not.toBe(getPromptEditorElement()),
      );
    }));

  it("honors an explicit New chat focus request on a touch device", () =>
    withPointerCoarse(true, async () => {
      const promptBoxRef = createRef<PromptBoxHandle>();
      renderBox({ autoFocus: false, promptBoxRef });
      await waitFor(() => expect(promptBoxRef.current).not.toBeNull());
      act(() => promptBoxRef.current?.focusEnd({ allowTouch: true }));
      await waitForPromptFocus();
    }));

  it("does not honor focus-end requests on coarse pointers", () =>
    withPointerCoarse(true, async () => {
      const promptBoxRef = createRef<PromptBoxHandle>();

      const baseProps = createPromptBoxProps({
        focusEndKey: 0,
        promptBoxRef,
      });

      const view = render(<PromptBoxInternal {...baseProps} />);
      await waitFor(() => expect(promptBoxRef.current).not.toBeNull());
      const outsideTarget = document.createElement("button");
      document.body.append(outsideTarget);
      outsideTarget.focus();

      view.rerender(<PromptBoxInternal {...baseProps} focusEndKey={1} />);
      promptBoxRef.current?.focusEnd();
      expect(document.activeElement).toBe(outsideTarget);
      outsideTarget.remove();
    }));

  it("inserts text without reopening the editor on coarse pointers", () =>
    withPointerCoarse(true, async () => {
      const onChange = vi.fn();
      const promptBoxRef = createRef<PromptBoxHandle>();
      renderBox({ onChange, promptBoxRef });

      await waitFor(() => expect(promptBoxRef.current).not.toBeNull());
      const outsideTarget = document.createElement("button");
      document.body.append(outsideTarget);
      outsideTarget.focus();

      act(() => promptBoxRef.current?.insertTextAtCursor("transcript"));
      expect(onChange).toHaveBeenLastCalledWith("transcript", []);
      expect(document.activeElement).toBe(outsideTarget);
      outsideTarget.remove();
    }));

  it("blurs the editor before starting voice input on coarse pointers", () =>
    withPointerCoarse(true, async () => {
      const start = vi.fn();
      const promptBoxRef = createRef<PromptBoxHandle>();
      renderBox({
        promptBoxRef,
        voice: voiceConfig({ state: "idle", start }),
      });

      await waitFor(() => expect(promptBoxRef.current).not.toBeNull());
      const editor = getPromptEditorElement();
      editor.focus();
      expect(document.activeElement).toBe(editor);

      fireEvent.click(
        screen.getByRole("button", { name: "Start voice input" }),
      );
      expect(start).toHaveBeenCalledOnce();
      expect(document.activeElement).not.toBe(editor);
    }));

  it("refocuses when the history reset key changes on fine pointers", () =>
    withPointerCoarse(false, async () => {
      const view = render(
        <PromptBoxHistoryAutoFocusHarness historyResetKey={0} />,
      );

      await waitForPromptFocus();

      const outsideTarget = screen.getByRole("button", {
        name: "Outside focus target",
      });

      outsideTarget.focus();
      expect(document.activeElement).toBe(outsideTarget);
      view.rerender(<PromptBoxHistoryAutoFocusHarness historyResetKey={1} />);
      await waitForPromptFocus();
    }));

  it("refocuses after another layout effect steals focus", () =>
    withPointerCoarse(false, async () => {
      const view = render(
        <PromptBoxHistoryAutoFocusAfterLayoutStealHarness
          historyResetKey={0}
        />,
      );

      await waitForPromptFocus();
      view.rerender(
        <PromptBoxHistoryAutoFocusAfterLayoutStealHarness
          historyResetKey={1}
        />,
      );
      await waitForPromptFocus();
    }));

  it("does not refocus for history reset key changes on coarse pointers", () =>
    withPointerCoarse(true, async () => {
      const view = render(
        <PromptBoxHistoryAutoFocusHarness historyResetKey={0} />,
      );

      await waitFor(() =>
        expect(getPromptEditorElement()).toBeInstanceOf(HTMLElement),
      );

      const outsideTarget = screen.getByRole("button", {
        name: "Outside focus target",
      });

      outsideTarget.focus();
      expect(document.activeElement).toBe(outsideTarget);
      view.rerender(<PromptBoxHistoryAutoFocusHarness historyResetKey={1} />);
      expect(document.activeElement).toBe(outsideTarget);
    }));

  it("keeps cycling history past entries with attachments and mentions", async () => {
    const newest = promptInputToDraft([
      {
        type: "text",
        text: "@Fix search with a screenshot",
        mentions: [
          {
            start: 0,
            end: 11,
            resource: {
              kind: "thread",
              threadId: "thr_1",
              projectId: "proj_1",
              label: "Fix search",
            },
          },
        ],
      },
      {
        type: "localImage",
        path: "attachments/screenshot.png",
        sourceProjectId: "proj_1",
      },
      {
        type: "localFile",
        path: "attachments/spec.txt",
        sourceProjectId: "proj_1",
        name: "spec.txt",
        sizeBytes: 12,
        mimeType: "text/plain",
      },
    ]);

    const older = promptInputToDraft([
      { type: "text", text: "older prompt", mentions: [] },
    ]);

    render(<PromptBoxHistoryNavigationHarness entries={[newest, older]} />);
    await waitForPromptFocus();

    fireEvent.keyDown(getPromptEditorElement(), { key: "ArrowUp" });
    await waitFor(() =>
      expect(getPromptEditorElement().textContent).toContain(
        "with a screenshot",
      ),
    );
    await act(
      () =>
        new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
    );

    fireEvent.keyDown(getPromptEditorElement(), { key: "ArrowUp" });
    await waitFor(() =>
      expect(getPromptEditorElement().textContent).toBe("older prompt"),
    );
  });

  it("applies an added quote before focus-end insertion can edit the old document", () => {
    const onChange = vi.fn();
    const view = render(<PromptBoxRaceHarness onChange={onChange} value="" />);

    view.rerender(
      <PromptBoxRaceHarness onChange={onChange} value={"> selected text\n"} />,
    );

    expect(onChange).toHaveBeenLastCalledWith("> selected text\n\nreply", []);
  });

  it("places focus-end insertion below an added quote", async () => {
    const onChange = vi.fn();
    const promptBoxRef = createRef<PromptBoxHandle>();

    const baseProps = createPromptBoxProps({
      onChange,
      promptBoxRef,
      value: "",
      focusEndKey: 0,
    });

    const view = render(<PromptBoxInternal {...baseProps} />);

    view.rerender(
      <PromptBoxInternal
        {...baseProps}
        value={"> selected text\n"}
        focusEndKey={1}
      />,
    );

    await waitForPromptFocus();
    await act(async () => {
      promptBoxRef.current?.insertTextAtCursor("reply");
    });

    expect(onChange).toHaveBeenLastCalledWith("> selected text\n\nreply", []);
  });
});

describe("PromptBoxInternal submit shortcuts", () => {
  it("accepts a file-only draft while uploads prepare its immutable send", () => {
    const onSubmit = vi.fn();
    renderBox({
      onSubmit,
      attachments: {
        isAttaching: true,
        acceptWhileUploading: true,
        pendingUploads: [
          { id: "pending", file: new File(["pending"], "pending.txt") },
        ],
      },
    });
    const submit = screen.getByRole("button", { name: "Submit (Enter)" });
    expect(submit.hasAttribute("disabled")).toBe(false);
    fireEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledOnce();
  });
  it("exposes the disabled submit reason as its label and hover tooltip", async () => {
    const reason = "Loading models from the selected machine...";
    renderBox({
      value: "Investigate this",
      submission: { disabled: true, disabledReason: reason },
    });

    const submit = screen.getByRole("button", { name: reason });
    expect(submit.hasAttribute("disabled")).toBe(true);

    const tooltipTrigger = submit.closest(
      "[data-promptbox-submit-disabled-reason]",
    );

    expect(tooltipTrigger).not.toBeNull();
    fireEvent.pointerMove(tooltipTrigger!, { pointerType: "mouse" });

    await waitFor(() => {
      expect(screen.getByRole("tooltip").textContent).toBe(reason);
    });
  });

  it("continues to submit unmodified Enter on a fine-pointer device", () =>
    withPointerCoarse(false, () => {
      const onSubmit = vi.fn();
      renderBox({ value: "Run this", onSubmit });

      const wasNotCanceled = fireEvent.keyDown(getPromptEditorElement(), {
        key: "Enter",
      });

      expect(wasNotCanceled).toBe(false);
      expect(onSubmit).toHaveBeenCalledOnce();
    }));

  it("inserts a newline on Option/Alt+Enter instead of submitting", async () =>
    withPointerCoarse(false, async () => {
      const onChange = vi.fn();
      const onSubmit = vi.fn();
      renderBox({ value: "First line", onChange, onSubmit });

      const editor = getPromptEditorElement();

      const wasNotCanceled = fireEvent.keyDown(editor, {
        key: "Enter",
        code: "Enter",
        altKey: true,
      });

      expect(wasNotCanceled).toBe(false);
      expect(onSubmit).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(onChange).toHaveBeenLastCalledWith("First line\n", []),
      );
    }));

  it("submits a Magic Keyboard Enter on coarse-pointer iPadOS WebKit", () =>
    withPointerCoarse(true, () =>
      withIPadOSWebKit(() => {
        const onChange = vi.fn();
        const onSubmit = vi.fn();
        renderBox({
          value: "Run this",
          onChange,
          onSubmit,
          blurOnPointerSubmit: true,
        });

        const editor = getPromptEditorElement();
        act(() => editor.focus());

        const wasNotCanceled = fireEvent.keyDown(editor, {
          key: "Enter",
          code: "Enter",
        });

        expect(wasNotCanceled).toBe(false);
        expect(editor.getAttribute("enterkeyhint")).toBe("enter");
        expect(onSubmit).toHaveBeenCalledOnce();
        expect(onChange).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(editor);
      }),
    ));

  it.each([
    {
      label: "an Android coarse pointer",
      identity: {
        userAgent:
          "Mozilla/5.0 (Linux; Android 15; Pixel Tablet) " +
          "AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36",
        vendor: "Google Inc.",
        platform: "Linux armv8l",
        maxTouchPoints: 5,
      },
      shiftKey: false,
    },
    {
      label: "a non-iPad coarse-pointer hybrid",
      identity: {
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
          "AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36",
        vendor: "Google Inc.",
        platform: "Win32",
        maxTouchPoints: 10,
      },
      shiftKey: false,
    },
    {
      label: "coarse-pointer iPadOS WebKit with Shift+Enter",
      identity: null,
      shiftKey: true,
    },
  ])("keeps code=Enter as a newline on $label", ({ identity, shiftKey }) =>
    withPointerCoarse(true, () => {
      const run = async () => {
        const onChange = vi.fn();
        const onSubmit = vi.fn();
        renderBox({ value: "First line", onChange, onSubmit });

        fireEvent.keyDown(getPromptEditorElement(), {
          key: "Enter",
          code: "Enter",
          shiftKey,
        });

        expect(onSubmit).not.toHaveBeenCalled();
        await waitFor(() =>
          expect(onChange).toHaveBeenLastCalledWith("First line\n", []),
        );
      };

      return identity
        ? withNavigatorIdentity(identity, run)
        : withIPadOSWebKit(run);
    }),
  );

  describe.each([false, true])(
    "swapped submit actions: %s",
    (swapSubmitActions) => {
      it.each(["", "Follow up"])(
        "sends with the same action and queues only draft input (%j)",
        (value) => {
          const onSubmit = vi.fn();
          const onModifierSubmit = vi.fn();
          const onStop = vi.fn();
          renderBox({
            value,
            onSubmit,
            submission: {
              onModifierSubmit,
              swapSubmitActions,
              isRunning: true,
              onStop,
            },
          });

          const editor = getPromptEditorElement();
          fireEvent.keyDown(editor, {
            key: "Enter",
            metaKey: !swapSubmitActions,
          });
          expect(onModifierSubmit).toHaveBeenCalledOnce();
          expect(onModifierSubmit).toHaveBeenCalledWith(
            ...(swapSubmitActions ? [] : [{ sendNow: true }]),
          );
          expect(onSubmit).not.toHaveBeenCalled();

          fireEvent.keyDown(editor, {
            key: "Enter",
            metaKey: swapSubmitActions,
          });
          expect(onSubmit).toHaveBeenCalledTimes(value ? 1 : 0);

          if (value) {
            expect(onSubmit).toHaveBeenCalledWith(
              ...(swapSubmitActions ? [{ sendNow: true }] : []),
            );
          }

          expect(onModifierSubmit).toHaveBeenCalledOnce();

          if (!value) {
            fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
            expect(onStop).toHaveBeenCalledOnce();
          }
        },
      );
    },
  );

  it.each([
    { swapSubmitActions: false, touch: true },
    { swapSubmitActions: true, touch: true },
    { swapSubmitActions: false, touch: false },
    { swapSubmitActions: true, touch: false },
  ])(
    "offers alternate send actions and existing draft/scheduling registrations (Enter steers: $swapSubmitActions, touch: $touch)",
    ({ swapSubmitActions, touch: isTouch }) =>
      withPointerCoarse(isTouch, () =>
        withComposerTimers(() => {
          const onSubmit = vi.fn();
          const onModifierSubmit = vi.fn();
          const schedule = vi.fn();
          const saveDraft = vi.fn();
          setPluginSlotRegistrations(
            "scheduled-send",
            pluginRegistrationSet([
              {
                id: "send-later",
                plusMenu: [
                  { id: "other", label: "Other action", run: vi.fn() },
                ],
                sendMenu: [
                  { id: "send-later", label: "Send later", run: schedule },
                ],
              },
            ]),
          );
          setPluginSlotRegistrations(
            "drafts",
            pluginRegistrationSet([
              {
                id: "drafts",
                sendMenu: [
                  { id: "drafts", label: "Save draft", run: saveDraft },
                ],
              },
            ]),
          );
          const draft = { ...emptyPromptDraftState(), text: "Follow up" };

          const host = createComposerHostMock(
            { kind: "thread", threadId: "thread-1" },
            { textEffectKey: "send-menu-test", getCurrent: () => draft },
          );

          const renderComposer = (value: string, disabled = false) => (
            <PluginComposerHostProvider value={host}>
              <PromptBoxInternal
                {...createPromptBoxProps({
                  value,
                  onSubmit,
                  submission: {
                    onModifierSubmit,
                    swapSubmitActions,
                    disabled,
                    showModifierSubmitAction: true,
                  },
                  compact: { isCompact: true, placeholder: "Ask a follow-up" },
                })}
              />
            </PluginComposerHostProvider>
          );

          const { rerender } = render(renderComposer("Follow up"), {
            router: true,
          });

          const openMenu = () => {
            if (!isTouch) {
              fireEvent.pointerDown(
                screen.getByRole("button", { name: "Send options" }),
                { button: 0, ctrlKey: false, pointerType: "mouse" },
              );

              return;
            }

            const submit = screen.getByRole("button", {
              name: "Submit (Enter)",
            });

            mockSquareRect(submit);
            fireEvent.pointerDown(submit, TOUCH_POINTER);
            act(() => vi.advanceTimersByTime(700));
            act(() => vi.advanceTimersByTime(500));
            fireEvent.pointerUp(submit, TOUCH_POINTER);
            fireEvent.click(submit, { detail: 1 });
          };

          openMenu();
          expect(onSubmit).not.toHaveBeenCalled();
          expect(onModifierSubmit).not.toHaveBeenCalled();
          expect(
            screen.getAllByRole("menuitem").map((item) => item.textContent),
          ).toEqual([
            swapSubmitActions ? "Queue" : "Steer",
            "Save draft",
            "Send later",
          ]);

          const alternateAction = screen.getByRole("menuitem", {
            name: swapSubmitActions ? "Queue" : "Steer",
          });

          expect(
            alternateAction.querySelector(
              `[data-icon="${swapSubmitActions ? "ListEnd" : "CornerDownRight"}"]`,
            ),
          ).not.toBeNull();
          expect(getPromptEditorElement().textContent).toBe("Follow up");
          fireEvent.click(alternateAction);
          expect(onSubmit).toHaveBeenCalledTimes(swapSubmitActions ? 1 : 0);
          expect(onModifierSubmit).toHaveBeenCalledTimes(
            swapSubmitActions ? 0 : 1,
          );

          openMenu();
          fireEvent.click(screen.getByRole("menuitem", { name: "Save draft" }));
          expect(saveDraft).toHaveBeenCalledOnce();
          expect(saveDraft.mock.calls[0]?.[0].composer.draft.text).toBe(
            "Follow up",
          );

          openMenu();
          fireEvent.click(screen.getByRole("menuitem", { name: "Send later" }));
          expect(schedule).toHaveBeenCalledOnce();
          expect(schedule.mock.calls[0]?.[0].composer.draft.text).toBe(
            "Follow up",
          );
          expect(onSubmit).toHaveBeenCalledTimes(swapSubmitActions ? 1 : 0);
          expect(onModifierSubmit).toHaveBeenCalledTimes(
            swapSubmitActions ? 0 : 1,
          );

          openMenu();
          rerender(renderComposer(""));
          act(() => vi.advanceTimersByTime(500));
          expect(screen.queryByRole("menuitem")).toBeNull();
          expect(
            screen
              .getByRole("button", { name: "Submit (Enter)" })
              .hasAttribute("disabled"),
          ).toBe(true);
          expect(
            screen.queryByRole("button", { name: "Send options" }),
          ).toBeNull();

          if (isTouch) {
            openMenu();
            expect(screen.queryByRole("menuitem")).toBeNull();
          }

          rerender(renderComposer("Follow up", true));
          openMenu();
          expect(screen.queryByRole("menuitem")).toBeNull();

          rerender(renderComposer("Follow up"));
          expect(screen.queryByRole("menuitem")).toBeNull();
          openMenu();
          expect(screen.getAllByRole("menuitem")).toHaveLength(3);
        }),
      ),
  );

  it.each([false, true])(
    "keeps save shortcuts without advertising steering in an editor (touch: %s)",
    (isTouch) =>
      withPointerCoarse(isTouch, () =>
        withComposerTimers(() => {
          const save = vi.fn();
          renderBox({
            value: "Edit the queued message",
            onSubmit: save,
            submission: { onModifierSubmit: save },
            compact: { isCompact: true, placeholder: "Edit message" },
          });
          expect(
            screen.queryByRole("button", { name: "Send options" }),
          ).toBeNull();
          const submit = screen.getByRole("button", { name: "Submit (Enter)" });
          mockSquareRect(submit);
          fireEvent.pointerDown(submit, TOUCH_POINTER);
          act(() => vi.advanceTimersByTime(700));
          act(() => vi.advanceTimersByTime(500));
          expect(screen.queryByRole("menuitem")).toBeNull();
          expect(save).not.toHaveBeenCalled();

          if (!isTouch) {
            fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });
            fireEvent.keyDown(getPromptEditorElement(), {
              key: "Enter",
              metaKey: true,
            });
            expect(save).toHaveBeenCalledTimes(2);
          }
        }),
      ),
  );

  it("blocks both swapped actions while disabled", () => {
    const onSubmit = vi.fn();
    const onModifierSubmit = vi.fn();
    renderBox({
      value: "Follow up",
      onSubmit,
      submission: {
        onModifierSubmit,
        swapSubmitActions: true,
        disabled: true,
      },
    });

    const editor = getPromptEditorElement();
    fireEvent.keyDown(editor, { key: "Enter" });
    fireEvent.keyDown(editor, { key: "Enter", metaKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onModifierSubmit).not.toHaveBeenCalled();
  });

  it("routes Magic Keyboard Command+Enter to modifier submit on coarse-pointer iPadOS WebKit", () =>
    withPointerCoarse(true, () =>
      withIPadOSWebKit(() => {
        const onModifierSubmit = vi.fn();
        const onSubmit = vi.fn();
        renderBox({
          value: "Follow up",
          onSubmit,
          submission: { onModifierSubmit },
          blurOnPointerSubmit: true,
        });

        const editor = getPromptEditorElement();
        act(() => editor.focus());
        fireEvent.keyDown(editor, {
          key: "Enter",
          code: "Enter",
          metaKey: true,
        });

        expect(onModifierSubmit).toHaveBeenCalledOnce();
        expect(onSubmit).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(editor);
      }),
    ));

  it("routes Control+Enter to modifier submit and labels the shortcut for the platform", () => {
    const platformMock = vi
      .spyOn(navigator, "platform", "get")
      .mockReturnValue("Linux x86_64");

    try {
      const onModifierSubmit = vi.fn();
      const onSubmit = vi.fn();
      renderBox({
        value: "Follow up",
        onSubmit,
        submission: { onModifierSubmit },
      });

      const editor = getPromptEditorElement();
      expect(editor.getAttribute("aria-keyshortcuts")).toBe("Control+Enter");
      act(() => editor.focus());
      fireEvent.keyDown(editor, {
        key: "Enter",
        code: "Enter",
        ctrlKey: true,
      });

      expect(onModifierSubmit).toHaveBeenCalledOnce();
      expect(onSubmit).not.toHaveBeenCalled();
    } finally {
      platformMock.mockRestore();
    }
  });

  it("labels the modifier submit shortcut with Meta on Mac", () => {
    const platformMock = vi
      .spyOn(navigator, "platform", "get")
      .mockReturnValue("MacIntel");

    try {
      renderBox({
        value: "Follow up",
        submission: { onModifierSubmit: vi.fn() },
      });
      expect(getPromptEditorElement().getAttribute("aria-keyshortcuts")).toBe(
        "Meta+Enter",
      );
    } finally {
      platformMock.mockRestore();
    }
  });

  it.each([
    {
      label: "a hardware Enter that is committing IME composition",
      value: "Composing",
      beforeKeyDown: () => {},
      keyInit: { key: "Enter", code: "Enter", isComposing: true },
      expectedCalls: 0,
    },
    {
      label: "the Enter keydown immediately following compositionend",
      value: "Composed candidate",
      beforeKeyDown: (editor: HTMLElement) => {
        fireEvent.compositionStart(editor, { data: "候補" });
        fireEvent.compositionEnd(editor, { data: "候補" });
      },
      keyInit: { key: "Enter", code: "Enter", keyCode: 13 },
      expectedCalls: 0,
    },
    {
      label: "still submits after a compositionend outside a composition",
      value: "Run this",
      beforeKeyDown: (editor: HTMLElement) => {
        fireEvent.compositionEnd(editor, { data: "候補" });
      },
      keyInit: { key: "Enter", code: "Enter", keyCode: 13 },
      expectedCalls: 1,
    },
  ])(
    "handles IME composition for $label",
    ({ value, beforeKeyDown, keyInit, expectedCalls }) =>
      withPointerCoarse(true, () =>
        withIPadOSWebKit(() => {
          const onSubmit = vi.fn();
          renderBox({ value, onSubmit });
          const editor = getPromptEditorElement();
          beforeKeyDown(editor);
          fireEvent.keyDown(editor, keyInit);
          expect(onSubmit).toHaveBeenCalledTimes(expectedCalls);
        }),
      ),
  );
});

describe("PromptBoxInternal escape", () => {
  it("blurs the editor when no host Escape action is provided", async () => {
    const promptBoxRef = createRef<PromptBoxHandle>();
    render(
      <PromptBoxInternal
        {...createPromptBoxProps({ value: "Follow-up message" })}
        promptBoxRef={promptBoxRef}
      />,
    );
    await focusPromptEnd(promptBoxRef);
    const editor = getPromptEditorElement();

    const wasNotCanceled = fireEvent.keyDown(editor, { key: "Escape" });

    expect(wasNotCanceled).toBe(false);
    expect(document.activeElement).not.toBe(editor);
  });

  it("routes Escape to onEscape instead of blurring the editor", async () => {
    const onEscape = vi.fn();
    const promptBoxRef = createRef<PromptBoxHandle>();
    render(
      <PromptBoxInternal
        {...createPromptBoxProps({ onEscape, value: "Edited message" })}
        promptBoxRef={promptBoxRef}
      />,
    );
    await focusPromptEnd(promptBoxRef);

    const wasNotCanceled = fireEvent.keyDown(getPromptEditorElement(), {
      key: "Escape",
    });

    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(wasNotCanceled).toBe(false);
    expect(document.activeElement).toBe(getPromptEditorElement());
  });

  it("dismisses an open typeahead before Escape reaches onEscape", async () => {
    const onEscape = vi.fn();
    const promptBoxRef = createRef<PromptBoxHandle>();
    render(
      <PromptBoxInternal
        {...createPromptBoxProps({
          onEscape,
          value: "/re",
          typeahead: buildTypeaheadConfig({
            commandSuggestions: [
              {
                kind: "command",
                name: "review",
                source: "command",
                origin: "user",
                description: null,
                argumentHint: null,
              },
            ],
          }),
        })}
        promptBoxRef={promptBoxRef}
      />,
    );
    await focusPromptEnd(promptBoxRef);
    await screen.findByRole("option", { name: "review" });

    fireEvent.keyDown(getPromptEditorElement(), { key: "Escape" });

    expect(onEscape).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByRole("option", { name: "review" })).toBeNull(),
    );

    fireEvent.keyDown(getPromptEditorElement(), { key: "Escape" });
    expect(onEscape).toHaveBeenCalledTimes(1);
  });
});

describe("PromptBoxInternal input mode", () => {
  async function renderInputModeBox(value: string, active: boolean) {
    const onActiveChange = vi.fn();
    const promptBoxRef = createRef<PromptBoxHandle>();
    render(
      <PromptBoxInternal
        {...createPromptBoxProps({
          value,
          inputMode: { trigger: "!", active, onActiveChange },
        })}
        promptBoxRef={promptBoxRef}
      />,
    );
    await focusPromptEnd(promptBoxRef);
    const editor = (getPromptEditorElement() as TiptapEditorHTMLElement).editor;

    if (!editor) throw new Error("Composer editor is missing");

    const typeText = (text: string) => {
      const { view } = editor;
      const { from, to } = view.state.selection;
      const insert = () => view.state.tr.insertText(text, from, to);
      let handled = false;
      act(() => {
        handled =
          view.someProp("handleTextInput", (handler) =>
            handler(view, from, to, text, insert),
          ) === true;

        if (!handled) view.dispatch(insert());
      });

      return handled;
    };

    return { editor, onActiveChange, typeText };
  }

  it("turns the mode on when its trigger is typed into an empty prompt", async () => {
    const { editor, onActiveChange, typeText } = await renderInputModeBox(
      "",
      false,
    );

    expect(typeText("!")).toBe(true);
    expect(onActiveChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(editor.getText()).toBe("");
  });

  it("types the trigger as text after other text", async () => {
    const { editor, onActiveChange, typeText } = await renderInputModeBox(
      "Hello",
      false,
    );

    expect(typeText("!")).toBe(false);
    expect(onActiveChange).not.toHaveBeenCalled();
    expect(editor.getText()).toBe("Hello!");
  });

  it("types the trigger as text once the mode is on", async () => {
    const { editor, onActiveChange, typeText } = await renderInputModeBox(
      "",
      true,
    );

    expect(typeText("!")).toBe(false);
    expect(onActiveChange).not.toHaveBeenCalled();
    expect(editor.getText()).toBe("!");
  });

  it("turns the mode off with Backspace in an empty prompt", async () => {
    const { onActiveChange } = await renderInputModeBox("", true);

    fireEvent.keyDown(getPromptEditorElement(), {
      key: "Backspace",
      repeat: true,
    });
    expect(onActiveChange).not.toHaveBeenCalled();

    const wasNotCanceled = fireEvent.keyDown(getPromptEditorElement(), {
      key: "Backspace",
    });

    expect(wasNotCanceled).toBe(false);
    expect(onActiveChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("keeps the mode while Backspace still has text to delete", async () => {
    const { onActiveChange } = await renderInputModeBox("ls", true);

    fireEvent.keyDown(getPromptEditorElement(), { key: "Backspace" });

    expect(onActiveChange).not.toHaveBeenCalled();
  });
});

describe("PromptBoxInternal size controls", () => {
  it("fades the top of a scrolled thread draft only while text is hidden above", () => {
    const props = { editorLayout: "thread" as const, autoFocus: false };
    const view = renderBox({ ...props, value: "A long draft".repeat(100) });

    const scroller = document.querySelector<HTMLElement>(
      "[data-promptbox-editor-scroll]",
    )!;

    expect(scroller.hasAttribute("data-scrolled-above")).toBe(false);

    for (const scrollTop of [14, 0, -3, 10]) {
      fireEvent.scroll(scroller, { target: { scrollTop } });
      expect(scroller.hasAttribute("data-scrolled-above")).toBe(scrollTop > 0);
    }

    rerenderBox(view, props);
    expect(scroller.hasAttribute("data-scrolled-above")).toBe(false);
  });

  it.each([
    { editorLayout: "thread", phone: false },
    { editorLayout: "root-compose", phone: false },
    { editorLayout: "thread", phone: true },
    { editorLayout: "root-compose", phone: true },
  ] as const)(
    "keeps the $editorLayout editor minimum through the first and last character (phone=$phone)",
    ({ editorLayout, phone }) => {
      const props = createPromptBoxProps({ editorLayout, autoFocus: false });

      const box = (value: string) => (
        <CompactViewportOverrideProvider isCompactViewport={phone}>
          <PromptBoxInternal {...props} value={value} />
        </CompactViewportOverrideProvider>
      );

      const view = render(box(""));

      const scroller = document.querySelector<HTMLElement>(
        "[data-promptbox-editor-scroll]",
      );

      if (!scroller) throw new Error("Missing editor");
      const minimum = phone ? "44px" : "40px";
      expect(scroller.style.minHeight).toBe(minimum);

      for (const value of ["a", ""]) {
        view.rerender(box(value));
        expect(scroller.isConnected).toBe(true);
        expect(scroller.style.minHeight).toBe(minimum);
      }
    },
  );

  it.each([
    [
      "thread",
      "min(calc(var(--omnyo-shell-height, 100dvh) * 0.5 - 3rem), var(--composer-editor-available-height, 100dvh))",
    ],
    [
      "root-compose",
      "min(min(max(20rem, calc(var(--omnyo-shell-height, 100dvh) * 0.25)), calc(var(--omnyo-shell-height, 100dvh) * 0.6 - 8rem)), var(--composer-editor-available-height, 100dvh))",
    ],
  ] as const)(
    "limits the %s composer to 20% until the edge is clicked, then resets on clear",
    async (layout, expandedHeight) => {
      const onSubmit = vi.fn();
      const props = { editorLayout: layout, onSubmit, autoFocus: false };
      const view = renderBox(props);

      const scroller = document.querySelector<HTMLElement>(
        "[data-promptbox-editor-scroll]",
      );

      if (!scroller) throw new Error("Missing editor");

      const defaultHeight =
        "min(calc(var(--omnyo-shell-height, 100dvh) * 0.2 - var(--composer-chrome-height, 3rem)), var(--composer-editor-available-height, 100dvh))";

      expect(scroller.style.maxHeight).toBe(defaultHeight);
      expect(
        screen.queryByRole("button", { name: "Expand editor" }),
      ).toBeNull();

      Object.defineProperties(scroller, {
        clientHeight: { value: 100 },
        offsetHeight: { value: 100 },
        scrollHeight: { value: 400 },
      });
      Object.defineProperty(scroller.closest("form"), "offsetHeight", {
        value: 146,
      });
      const draft = { ...props, value: "A long draft".repeat(100) };
      rerenderBox(view, draft);
      await nextAnimationFrame();
      expect(scroller.style.getPropertyValue("--composer-chrome-height")).toBe(
        "46px",
      );
      const edge = screen.getByRole("button", { name: "Expand editor" });
      expect(edge.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(edge);
      expect(scroller.style.maxHeight).toBe(expandedHeight);
      expect(edge.getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: "Collapse editor" }));
      expect(scroller.style.maxHeight).toBe(defaultHeight);
      expect(onSubmit).not.toHaveBeenCalled();

      fireEvent.click(edge);
      rerenderBox(view, props);
      expect(scroller.isConnected).toBe(true);
      expect(scroller.style.maxHeight).toBe(defaultHeight);
      expect(edge.isConnected).toBe(false);
    },
  );
});

describe("PromptBoxInternal plugin composer actions", () => {
  it("mounts scope-matched actions in deterministic order before voice", () => {
    setPluginSlotRegistrations(
      "zeta",
      pluginRegistrationSet([
        {
          id: "tools",
          actions: [
            { id: "zeta", component: () => <button>Zeta action</button> },
          ],
        },
      ]),
    );
    setPluginSlotRegistrations(
      "alpha",
      pluginRegistrationSet([
        {
          id: "tools",
          scopes: ["new-thread"],
          actions: [
            { id: "first", component: () => <button>Alpha first</button> },
            { id: "second", component: () => <button>Alpha second</button> },
          ],
        },
        {
          id: "thread-only",
          scopes: ["thread"],
          actions: [
            { id: "hidden", component: () => <button>Hidden action</button> },
          ],
        },
      ]),
    );

    renderBox({
      voice: voiceConfig({ state: "idle" }),
    });

    expect(
      Array.from(
        document.querySelectorAll("[data-plugin-composer-action] button"),
        (element) => element.textContent,
      ),
    ).toEqual(["Alpha first", "Alpha second", "Zeta action"]);
    expect(screen.queryByRole("button", { name: "Hidden action" })).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Zeta action" })
        .compareDocumentPosition(
          screen.getByRole("button", { name: "Start voice input" }),
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it.each([false, true])(
    "keeps plugin composer actions inline outside the collapsing rail (compactViewport=%s)",
    (compactViewport) => {
      setPluginSlotRegistrations(
        "composer-predictions",
        pluginRegistrationSet([
          {
            id: "predictions",
            scopes: ["thread"],
            actions: [
              {
                id: "suggest-reply",
                component: () => <button type="button">Suggest a reply</button>,
              },
            ],
          },
        ]),
      );

      const host = createComposerHostMock(
        { kind: "thread", threadId: "thread-1" },
        { textEffectKey: "promptbox-suggest-inline" },
      );

      render(
        <CompactViewportOverrideProvider isCompactViewport={compactViewport}>
          <PluginComposerHostProvider value={host}>
            <PromptBoxInternal
              {...createPromptBoxProps({
                footerStart: <button type="button">Model</button>,
                attachments: { items: [], onAttachFiles: vi.fn() },
              })}
            />
          </PluginComposerHostProvider>
        </CompactViewportOverrideProvider>,
        { router: true },
      );

      const action = screen.getByRole("button", { name: "Suggest a reply" });
      expect(action.closest("[data-promptbox-action-row]")).not.toBeNull();
      expect(action.closest("[data-composer-rail-extras]")).toBeNull();
    },
  );

  it("releases composer visual state acquired by an action that crashes before passive effects", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    function Crashes(): never {
      const composer = useComposer();
      composer.setInputLock(true);
      composer.setTextEffect({ className: "crashed-action-effect" });
      throw new Error("action crashed");
    }

    setPluginSlotRegistrations(
      "actions",
      pluginRegistrationSet([
        {
          id: "tools",
          actions: [
            { id: "broken", component: Crashes },
            { id: "fine", component: () => <button>Still available</button> },
          ],
        },
      ]),
    );

    const host = createComposerHostMock(
      { kind: "thread", threadId: "crashing-action-thread" },
      { textEffectKey: "crashing-action-composer" },
    );

    function Harness() {
      const textEffects = useComposerTextEffects(host.textEffectKey);

      return (
        <PluginComposerHostProvider value={host}>
          <PromptBoxInternal
            {...createPromptBoxProps({ value: "Native draft" })}
            textEffects={textEffects}
          />
        </PluginComposerHostProvider>
      );
    }

    render(<Harness />, { router: true });

    expect(
      screen.getByRole("button", { name: "Still available" }),
    ).toBeTruthy();
    expect(screen.queryByText(/plugin actions crashed/u)).toBeNull();
    expect(screen.getByRole("button", { name: "Submit (Enter)" })).toBeTruthy();
    await waitFor(() => {
      expect(getPromptEditorElement().getAttribute("contenteditable")).toBe(
        "true",
      );
      expect(
        document
          .querySelector("[data-promptbox-editor-scroll]")
          ?.hasAttribute("aria-busy"),
      ).toBe(false);
    });
    expect(document.querySelector(".crashed-action-effect")).toBeNull();
    expect(getComposerInputLock(host.textEffectKey)).toBe(false);
    expect(getComposerTextEffects(host.textEffectKey)).toEqual([]);
    expect(getPluginThreadRowStatus("crashing-action-thread")).toBeNull();
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it.each([
    { detail: "minimalist", phone: false },
    { detail: "detailed", phone: false },
    { detail: "minimalist", phone: true },
  ] as const)(
    "keeps file changes and chat details together ($detail, phone=$phone)",
    ({ detail, phone }) => {
      setPluginSlotRegistrations(
        "changes",
        pluginRegistrationSet([
          {
            id: "changes",
            scopes: ["thread"],
            actions: [
              {
                id: "files",
                experimental_placement: "status",
                component: () => <button type="button">3 files</button>,
              },
            ],
          },
        ]),
      );

      const host = createComposerHostMock(
        { kind: "thread", threadId: "thread-1" },
        { textEffectKey: "promptbox-status" },
      );

      const store = createStore();
      store.set(interfaceDetailPreferenceAtom, detail);

      render(
        <CompactViewportOverrideProvider isCompactViewport={phone}>
          <PluginComposerHostProvider value={host}>
            <ComposerThreadDetailsContext.Provider
              value={{
                content: <button type="button">Chat details</button>,
                machineId: null,
              }}
            >
              <PromptBoxInternal
                {...createPromptBoxProps({
                  machineAccessory: <button type="button">5080</button>,
                  attachments: { items: [], onAttachFiles: vi.fn() },
                })}
              />
            </ComposerThreadDetailsContext.Provider>
          </PluginComposerHostProvider>
        </CompactViewportOverrideProvider>,
        { router: true, store },
      );
      const changes = screen.getByRole("button", { name: "3 files" });

      const row = changes.closest("[data-promptbox-action-row]");
      const machine = screen.getByRole("button", { name: "5080" });
      const details = screen.getByRole("button", { name: "Chat details" });
      const editor = getPromptEditorElement();

      const checkToolbar = () => {
        expect(machine.closest("[data-composer-machine]")).toBeTruthy();
        expect(row?.contains(machine)).toBe(true);
        expect(row?.contains(details)).toBe(true);
        expect(row?.contains(changes)).toBe(true);
        expect(
          editor.compareDocumentPosition(machine) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      };

      checkToolbar();
      act(() => editor.focus());
      checkToolbar();
      act(() => editor.blur());
      checkToolbar();
    },
  );

  it("keeps the machine shown by chat details out of the overflow menu", () => {
    const host = createComposerHostMock(
      { kind: "thread", threadId: "thread-1" },
      { textEffectKey: "promptbox-machine" },
    );

    render(
      <PluginComposerHostProvider value={host}>
        <ComposerThreadDetailsContext.Provider
          value={{
            content: <button type="button">5080, chat details</button>,
            machineId: "other",
          }}
        >
          <PromptBoxInternal {...createPromptBoxProps()} />
        </ComposerThreadDetailsContext.Provider>
      </PluginComposerHostProvider>,
      { router: true },
    );
    const machine = screen.getByRole("button", { name: "5080, chat details" });
    expect(machine.closest("[data-promptbox-action-row]")).toBeTruthy();
    expect(machine.closest("[data-composer-rail-extras]")).toBeNull();
  });

  it("shows machine status without plugins or a file count", () => {
    renderBox({
      suppressPluginComposerCustomizations: true,
      machineAccessory: (
        <button type="button">Build machine with a long name</button>
      ),
    });
    const machine = screen.getByRole("button", { name: /Build machine/ });
    expect(
      machine
        .closest("[data-promptbox-action-row]")
        ?.closest("[data-promptbox]"),
    ).toBeTruthy();
  });

  it("makes the editor read-only while locked and restores it on unlock", async () => {
    function LockAction() {
      const composer = useComposer();
      const [locked, setLocked] = useState(false);

      return (
        <button
          type="button"
          onClick={() => {
            composer.setInputLock(!locked);
            setLocked(!locked);
          }}
        >
          Toggle lock ({composer.scope.kind})
        </button>
      );
    }

    setPluginSlotRegistrations(
      "locker",
      pluginRegistrationSet([
        {
          id: "tools",
          scopes: ["thread"],
          actions: [{ id: "lock", component: LockAction }],
          plusMenu: [
            { id: "thread-menu", label: "Thread tool", run: () => {} },
          ],
          richText: {
            effects: [
              {
                id: "thread-rule",
                className: "thread-rule",
                match: (text) => [{ from: 0, to: text.length }],
              },
            ],
          },
        },
      ]),
    );

    const host = createComposerHostMock(
      { kind: "thread", threadId: "thread-1" },
      { textEffectKey: "promptbox-lock-test" },
    );

    render(
      <PluginComposerHostProvider value={host}>
        <PromptBoxInternal
          {...createPromptBoxProps({ value: "Thread draft" })}
        />
      </PluginComposerHostProvider>,
      { router: true },
    );
    const editor = getPromptEditorElement();
    expect(editor.getAttribute("contenteditable")).toBe("true");

    expect(
      screen.getByRole("button", { name: "Toggle lock (thread)" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Prompt actions" })).toBeTruthy();
    await waitFor(() => {
      expect(document.querySelector(".thread-rule")?.textContent).toBe(
        "Thread draft",
      );
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Toggle lock (thread)" }),
    );
    await waitFor(() => {
      expect(editor.getAttribute("contenteditable")).toBe("false");
      expect(
        document
          .querySelector("[data-promptbox-editor-scroll]")
          ?.getAttribute("aria-busy"),
      ).toBe("true");
    });
    expect(screen.getByRole("button", { name: "Submit (Enter)" })).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Toggle lock (thread)" }),
    );
    await waitFor(() => {
      expect(editor.getAttribute("contenteditable")).toBe("true");
      expect(
        document
          .querySelector("[data-promptbox-editor-scroll]")
          ?.hasAttribute("aria-busy"),
      ).toBe(false);
    });
  });

  it("remounts scoped actions and releases owned state when scope identity changes", () => {
    const mounted = vi.fn();
    const cleaned = vi.fn();
    const staleWrite = vi.fn();
    const completions: Array<() => void> = [];

    function ScopedAction() {
      const composer = useComposer();
      useLayoutEffect(() => {
        mounted(composer.scope);
        composer.setInputLock(true);
        composer.setTextEffect({ className: "scoped-effect" });
        let active = true;
        completions.push(() => {
          if (active) staleWrite();
        });

        return () => {
          active = false;
          cleaned(composer.scope);
        };
      }, [composer, composer.scope]);

      return <button>{composer.scope.kind}</button>;
    }

    setPluginSlotRegistrations(
      "scope-action",
      pluginRegistrationSet([
        {
          id: "scope",
          actions: [{ id: "probe", component: ScopedAction }],
        },
      ]),
    );

    const host = (threadId: string) =>
      createComposerHostMock(
        { kind: "thread", threadId },
        { textEffectKey: `scope-action:${threadId}` },
      );

    const firstHost = host("one");
    const secondHost = host("two");
    const props = createPromptBoxProps({ value: "Scoped draft" });

    const rendered = render(
      <PluginComposerHostProvider value={firstHost}>
        <PromptBoxInternal {...props} />
      </PluginComposerHostProvider>,
      { router: true },
    );

    expect(mounted).toHaveBeenCalledTimes(1);
    expect(getComposerInputLock(firstHost.textEffectKey)).toBe(true);
    expect(getComposerTextEffects(firstHost.textEffectKey)).toHaveLength(1);

    rendered.rerender(
      <PluginComposerHostProvider value={secondHost}>
        <PromptBoxInternal {...props} />
      </PluginComposerHostProvider>,
    );
    expect(cleaned).toHaveBeenCalledTimes(1);
    expect(mounted).toHaveBeenCalledTimes(2);
    expect(getComposerInputLock(firstHost.textEffectKey)).toBe(false);
    expect(getComposerTextEffects(firstHost.textEffectKey)).toEqual([]);
    expect(getComposerInputLock(secondHost.textEffectKey)).toBe(true);

    completions[0]?.();
    expect(staleWrite).not.toHaveBeenCalled();
  });

  it("does not mount plugin actions in compact layout", () => {
    setPluginSlotRegistrations(
      "compact",
      pluginRegistrationSet([
        {
          id: "tools",
          actions: [
            { id: "hidden", component: () => <button>Plugin action</button> },
          ],
        },
      ]),
    );
    renderBox({ compact: { isCompact: true } });

    expect(screen.queryByRole("button", { name: "Plugin action" })).toBeNull();
    expect(screen.getByRole("button", { name: "Submit (Enter)" })).toBeTruthy();
  });
});

describe("PromptBoxInternal compact layout", () => {
  it("shows only an attachment count when compact and removal controls when expanded", () => {
    const items: NonNullable<
      NonNullable<PromptBoxProps["attachments"]>["items"]
    > = [
      {
        type: "localImage",
        name: "photo.png",
        path: "photo.png",
        sizeBytes: 1,
      },
      { type: "localFile", name: "notes.txt", path: "notes.txt", sizeBytes: 1 },
    ];

    const props = createPromptBoxProps({
      attachments: { items, onUpdate: vi.fn() },
      compact: { isCompact: true },
    });

    const { rerender } = render(<PromptBoxInternal {...props} />);
    expect(screen.getByRole("img", { name: "2 attachments" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Remove / })).toBeNull();
    expect(
      document.querySelector("[data-promptbox-attachments] button"),
    ).toBeNull();
    rerender(<PromptBoxInternal {...props} compact={{ isCompact: false }} />);
    expect(
      screen.getByRole("button", { name: "Remove photo.png" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Remove notes.txt" }),
    ).toBeTruthy();
    rerender(
      <PromptBoxInternal
        {...props}
        attachments={{ ...props.attachments, items: items.slice(1) }}
      />,
    );
    expect(screen.getByRole("img", { name: "1 attachment" })).toBeTruthy();
    rerender(
      <PromptBoxInternal
        {...props}
        attachments={{ ...props.attachments, items: [] }}
      />,
    );
    expect(document.querySelector("[data-promptbox-attachments]")).toBeNull();
  });

  it("shows attachment upload progress on the submit button", () =>
    withPointerCoarse(true, () => {
      renderBox({
        attachments: { isAttaching: true },
        compact: {
          isCompact: true,
          placeholder: "Ask a follow-up",
        },
        voice: voiceConfig({ state: "idle" }),
      });

      const submit = screen.getByRole("button", {
        name: "Uploading attachments...",
      });

      expect(submit.hasAttribute("disabled")).toBe(true);
      expect(submit.querySelector('[data-icon="Loading"]')).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Start voice input" }),
      ).toBeTruthy();
    }));

  it.each([
    {
      trigger: "the compact layout",
      before: { compact: { isCompact: true, placeholder: "Ask a follow-up" } },
      after: { compact: { isCompact: false, placeholder: "Ask a follow-up" } },
    },
    {
      trigger: "an external animation key",
      before: { heightAnimationKey: "compact" },
      after: { heightAnimationKey: "expanded" },
    },
  ])(
    "animates a height change driven by $trigger",
    async ({ before, after }) => {
      const promptBoxRef = createRef<PromptBoxHandle>();
      const baseProps = createPromptBoxProps({ promptBoxRef });
      const view = render(<PromptBoxInternal {...baseProps} {...before} />);
      const form = requireElement<HTMLFormElement>("[data-promptbox]");

      vi.spyOn(form, "getBoundingClientRect")
        .mockReturnValueOnce(new DOMRect(0, 0, 320, 48))
        .mockReturnValueOnce(new DOMRect(0, 0, 320, 144))
        .mockReturnValue(new DOMRect(0, 0, 320, 144));

      act(() => promptBoxRef.current?.captureHeightForLayoutChange());
      view.rerender(<PromptBoxInternal {...baseProps} {...after} />);

      await waitFor(() => {
        expect(form.style.transition).toContain(
          `height ${MOTION_DURATION_MS.slow}ms ${MOTION_EASE.smooth}`,
        );
        expect(form.style.height).toBe("144px");
        expect(form.style.overflow).toBe("hidden");
      });
      fireEvent.transitionEnd(form, { propertyName: "height" });
      expect(form.style.overflow).toBe("");
    },
  );

  it("skips an external layout animation when the height did not change", () => {
    const promptBoxRef = createRef<PromptBoxHandle>();
    const baseProps = createPromptBoxProps({ promptBoxRef });

    const view = render(
      <PromptBoxInternal {...baseProps} heightAnimationKey="compact" />,
    );

    const form = requireElement<HTMLFormElement>("[data-promptbox]");

    vi.spyOn(form, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 320, 144),
    );

    act(() => promptBoxRef.current?.captureHeightForLayoutChange());
    view.rerender(
      <PromptBoxInternal {...baseProps} heightAnimationKey="expanded" />,
    );

    expect(form.style.transition).toBe("");
    expect(form.style.height).toBe("");
  });

  it("keeps prompt actions and execution controls reachable together on desktop", () => {
    renderBox({
      promptActions,
      submitAccessory: <button type="button">Model selector</button>,
    });

    expect(screen.getByRole("button", { name: "Prompt actions" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Model selector" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Submit (Enter)" })).toBeTruthy();
  });

  it("keeps the one-line editor, voice input, and submit action", () => {
    renderBox({
      value:
        "A compact follow-up that is much wider than the available mobile space\nA hidden second line",
      attachments: { onAttachFiles: vi.fn() },
      footerStart: <button type="button">Model selector</button>,
      compact: {
        isCompact: true,
        placeholder: "Ask a follow-up",
      },
      promptActions,
      voice: voiceConfig(),
    });

    const form = document.querySelector("[data-promptbox]");
    expect(form?.getAttribute("data-promptbox-compact")).toBe("");
    expect(screen.getByRole("button", { name: "Submit (Enter)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Prompt actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Model selector" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Start voice input" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Collapse prompt box" }),
    ).toBeNull();
    expect(getPromptEditorElement().getAttribute("data-placeholder")).toBe(
      "Ask a follow-up",
    );
    expect(
      document.querySelector("[data-promptbox-compact-content]"),
    ).toBeTruthy();
  });

  it("uses voice as the primary action for an empty coarse-pointer prompt", () =>
    withPointerCoarse(true, () => {
      const start = vi.fn();
      renderBox({
        compact: {
          isCompact: true,
          placeholder: "Ask a follow-up",
        },
        voice: voiceConfig({ state: "idle", start }),
      });

      const voiceButton = screen.getByRole("button", {
        name: "Start voice input",
      });

      const submitGroup = document.querySelector(
        "[data-promptbox-submit-group]",
      );

      expect(submitGroup?.contains(voiceButton)).toBe(true);
      expect(
        screen.queryByRole("button", { name: "Submit (Enter)" }),
      ).toBeNull();

      expect(
        fireEvent.pointerDown(voiceButton, {
          button: 0,
          pointerType: "touch",
        }),
      ).toBe(false);
      fireEvent.click(voiceButton);
      expect(start).toHaveBeenCalledOnce();
    }));

  it.each(["", "Follow up"])(
    "keeps activity on Stop with draft %j",
    async (value) => {
      const stopHint = " · Running pnpm test";
      renderBox({
        value,
        submission: { isRunning: true, onStop: vi.fn(), stopHint },
      });
      const stop = screen.getByRole("button", { name: "Stop run" });
      fireEvent.pointerMove(stop, { pointerType: "mouse" });
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        "Stop run" + stopHint,
      );
      fireEvent.keyDown(stop, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    },
  );

  it.each([false, true])(
    "keeps voice input available beside stop while running (compact: %s)",
    (isCompact) =>
      withPointerCoarse(true, () => {
        const start = vi.fn();
        const onStop = vi.fn();
        renderBox({
          submission: { isRunning: true, onStop },
          compact: { isCompact, placeholder: "Ask a follow-up" },
          voice: voiceConfig({ state: "idle", start }),
        });

        const voiceButton = screen.getByRole("button", {
          name: "Start voice input",
        });

        const stopButton = screen.getByRole("button", { name: "Stop run" });
        expect(voiceButton.hasAttribute("disabled")).toBe(false);
        fireEvent.pointerDown(voiceButton, {
          button: 0,
          pointerType: "touch",
        });
        fireEvent.click(voiceButton, { detail: 1 });
        expect(start).toHaveBeenCalledOnce();
        expect(onStop).not.toHaveBeenCalled();

        fireEvent.pointerDown(stopButton, {
          button: 0,
          pointerType: "touch",
        });
        fireEvent.click(stopButton, { detail: 1 });
        expect(onStop).toHaveBeenCalledOnce();
      }),
  );

  it.each([false, true])(
    "dictates into a compact draft without submitting (running: %s)",
    (isRunning) =>
      withPointerCoarse(true, () => {
        const start = vi.fn();
        const onSubmit = vi.fn();
        renderBox({
          value: "Please also check the mobile layout.",
          onSubmit,
          submission: { isRunning, onStop: vi.fn() },
          compact: { isCompact: true, placeholder: "Ask a follow-up" },
          voice: voiceConfig({ state: "idle", start }),
        });

        const voiceButton = screen.getByRole("button", {
          name: "Start voice input",
        });

        expect(
          screen.getByRole("button", { name: "Submit (Enter)" }),
        ).toBeTruthy();
        fireEvent.pointerDown(voiceButton, {
          button: 0,
          pointerType: "touch",
        });
        fireEvent.click(voiceButton, { detail: 1 });
        expect(start).toHaveBeenCalledOnce();
        expect(onSubmit).not.toHaveBeenCalled();
        expect(getPromptEditorElement().textContent).toBe(
          "Please also check the mobile layout.",
        );
      }),
  );

  it("does not start voice input from the trailing click of a touch submit", () =>
    withPointerCoarse(true, () => {
      const start = vi.fn();
      const voice = voiceConfig({ start });
      const onSubmit = vi.fn();

      const view = renderBox({
        value: "Send this",
        onSubmit,
        voice,
        compact: { isCompact: true, placeholder: "Ask a follow-up" },
      });

      const submit = screen.getByRole("button", { name: "Submit (Enter)" });
      mockSquareRect(submit);

      fireEvent.pointerDown(submit, TOUCH_POINTER);
      fireEvent.pointerUp(submit, TOUCH_POINTER);
      expect(onSubmit).toHaveBeenCalledOnce();

      rerenderBox(view, {
        value: "",
        onSubmit,
        voice,
        compact: { isCompact: true, placeholder: "Ask a follow-up" },
      });

      const replacement = screen.getByRole("button", {
        name: "Start voice input",
      });

      expect(replacement).not.toBe(submit);
      fireEvent.click(replacement, { detail: 1 });
      expect(start).not.toHaveBeenCalled();
      expect(onSubmit).toHaveBeenCalledOnce();
    }));

  it.each([false, true])(
    "does not stop from the trailing click of a touch submit (already running: %s)",
    (isRunning) =>
      withPointerCoarse(true, () => {
        const onSubmit = vi.fn();
        const onStop = vi.fn();

        const props = createPromptBoxProps({
          value: "Send this follow-up",
          onSubmit,
          submission: { isRunning, onStop },
          compact: { isCompact: true, placeholder: "Ask a follow-up" },
        });

        const { rerender } = render(<PromptBoxInternal {...props} />);
        const submit = screen.getByRole("button", { name: "Submit (Enter)" });
        mockSquareRect(submit);

        fireEvent.pointerDown(submit, TOUCH_POINTER);
        fireEvent.pointerUp(submit, TOUCH_POINTER);
        expect(onSubmit).toHaveBeenCalledOnce();

        rerender(
          <PromptBoxInternal
            {...props}
            value=""
            submission={{ isRunning: true, onStop }}
          />,
        );
        const stop = screen.getByRole("button", { name: "Stop run" });
        expect(stop).not.toBe(submit);
        fireEvent.click(stop, { detail: 1 });
        expect(onStop).not.toHaveBeenCalled();
        expect(onSubmit).toHaveBeenCalledOnce();

        tapTouch(stop);
        expect(onStop).toHaveBeenCalledOnce();
      }),
  );

  it.each(["mouse", "touch", "keyboard"])(
    "stops a run for deliberate %s activation",
    (input) => {
      const onStop = vi.fn();
      renderBox({
        submission: { isRunning: true, onStop },
      });
      const stop = screen.getByRole("button", { name: "Stop run" });

      if (input !== "keyboard") {
        fireEvent.pointerDown(stop, { button: 0, pointerType: input });
        fireEvent.pointerUp(stop, { button: 0, pointerType: input });
      }

      fireEvent.click(stop, { detail: input === "keyboard" ? 0 : 1 });
      expect(onStop).toHaveBeenCalledOnce();
    },
  );

  it.each(["touch", "keyboard"] as const)(
    "starts voice input for %s activation",
    (mode) =>
      withPointerCoarse(true, () => {
        const start = vi.fn();
        renderBox({
          compact: { isCompact: true, placeholder: "Ask a follow-up" },
          voice: voiceConfig({ state: "idle", start }),
        });

        const voiceButton = screen.getByRole("button", {
          name: "Start voice input",
        });

        if (mode === "touch") tapTouch(voiceButton);
        else fireEvent.click(voiceButton, { detail: 0 });
        expect(start).toHaveBeenCalledOnce();
      }),
  );

  it("keeps an unfocused compact submit stable on coarse pointers", () =>
    withPointerCoarse(true, () => {
      const onSubmit = vi.fn();
      renderBox({
        value: "Transcript ready to send",
        onSubmit,
        compact: {
          isCompact: true,
          placeholder: "Ask a follow-up",
        },
      });

      expect(document.activeElement).not.toBe(getPromptEditorElement());
      const submit = screen.getByRole("button", { name: "Submit (Enter)" });
      expect(
        fireEvent.pointerDown(submit, {
          button: 0,
          pointerType: "touch",
        }),
      ).toBe(false);
      fireEvent.click(submit, { detail: 1 });
      expect(onSubmit).toHaveBeenCalledOnce();
    }));

  it("sends before dismissing the keyboard when a touch synthesizes mousedown", () =>
    withPointerCoarse(true, () => {
      const onSubmit = vi.fn(() => {
        expect(document.activeElement).toBe(getPromptEditorElement());
      });

      renderBox({
        value: "Send with the keyboard open",
        onSubmit,
        blurOnPointerSubmit: true,
      });

      const editor = getPromptEditorElement();
      act(() => editor.focus());
      const submit = screen.getByRole("button", { name: "Submit (Enter)" });
      fireEvent.pointerDown(submit, { button: 0, pointerType: "touch" });
      fireEvent.pointerUp(submit, { button: 0, pointerType: "touch" });

      const allowsFocusChange = fireEvent.mouseDown(submit, { button: 0 });

      if (allowsFocusChange) act(() => editor.blur());
      expect(allowsFocusChange).toBe(false);
      fireEvent.mouseUp(submit, { button: 0 });
      fireEvent.click(submit, { detail: 1 });

      expect(onSubmit).toHaveBeenCalledOnce();
      expect(document.activeElement).not.toBe(editor);
    }));

  it("submits on touch release without waiting for or duplicating the click", () => {
    const onSubmit = vi.fn();
    renderBox({
      value: "Send immediately",
      onSubmit,
      blurOnPointerSubmit: true,
    });
    const editor = getPromptEditorElement();
    act(() => editor.focus());
    const submit = screen.getByRole("button", { name: "Submit (Enter)" });
    mockSquareRect(submit);

    fireEvent.pointerDown(submit, TOUCH_POINTER);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(editor);
    fireEvent.pointerUp(submit, TOUCH_POINTER);
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(document.activeElement).not.toBe(editor);
    fireEvent.click(submit, { detail: 1 });
    expect(onSubmit).toHaveBeenCalledOnce();

    fireEvent.click(submit, { detail: 0 });
    expect(onSubmit).toHaveBeenCalledTimes(2);
    fireEvent.pointerDown(submit, TOUCH_POINTER);
    fireEvent.pointerUp(submit, TOUCH_POINTER);
    expect(onSubmit).toHaveBeenCalledTimes(3);
  });

  it("does not open context usage when a submit touch's click lands on the donut", () =>
    withPointerCoarse(true, () => {
      const onSubmit = vi.fn();

      function Harness() {
        const [value, setValue] = useState("Send this follow-up");

        return (
          <CompactViewportOverrideProvider isCompactViewport>
            <PromptBoxInternal
              {...createPromptBoxProps({
                value,
                contextIndicator: (
                  <ThreadContextWindowIndicator
                    usage={{
                      usedTokens: 9500,
                      modelContextWindow: 10000,
                      estimated: false,
                    }}
                  />
                ),
                blurOnPointerSubmit: true,
                onSubmit: () => {
                  onSubmit();
                  setValue("");
                },
              })}
            />
          </CompactViewportOverrideProvider>
        );
      }

      render(<Harness />);
      act(() => getPromptEditorElement().focus());
      const submit = screen.getByRole("button", { name: "Submit (Enter)" });
      mockSquareRect(submit);

      fireEvent.pointerDown(submit, TOUCH_POINTER);
      fireEvent.pointerUp(submit, TOUCH_POINTER);
      expect(onSubmit).toHaveBeenCalledOnce();
      expect(document.activeElement).not.toBe(getPromptEditorElement());

      const donut = screen.getByRole("button", {
        name: "Context window 95% used",
      });

      expect(donut.closest("[data-promptbox-action-row]")).toBeTruthy();
      expect(donut.closest("[data-composer-rail-extras]")).toBeNull();
      fireEvent.click(donut, { detail: 1 });
      expect(
        screen.queryByRole("dialog", { name: "Context window" }),
      ).toBeNull();
      expect(donut.getAttribute("aria-expanded")).toBe("false");

      tapTouch(donut);
      expect(donut.getAttribute("aria-expanded")).toBe("true");
    }));

  it.each(["cancel", "drag", "outside"])(
    "does not send after a touch %s",
    (gesture) => {
      const onSubmit = vi.fn();
      renderBox({ value: "Keep this draft", onSubmit });
      const submit = screen.getByRole("button", { name: "Submit (Enter)" });
      mockSquareRect(submit);
      const touch = { ...TOUCH_POINTER, clientX: 38 };
      fireEvent.pointerDown(submit, touch);

      if (gesture === "cancel") fireEvent.pointerCancel(submit, touch);

      if (gesture === "drag") {
        fireEvent.pointerMove(submit, { ...touch, clientX: 60 });
      }

      fireEvent.pointerUp(submit, {
        ...touch,
        clientX: gesture === "outside" ? 42 : touch.clientX,
      });
      fireEvent.click(submit, { detail: 1 });
      expect(onSubmit).not.toHaveBeenCalled();
    },
  );

  it("keeps the editor focused through a pointer submit", async () => {
    const onSubmit = vi.fn();
    renderBox({
      value: "Send this follow-up",
      onSubmit,
      compact: {
        isCompact: true,
        placeholder: "Ask a follow-up",
      },
    });

    await waitForPromptFocus();
    const editor = getPromptEditorElement();
    const submit = screen.getByRole("button", { name: "Submit (Enter)" });

    expect(
      fireEvent.pointerDown(submit, { button: 0, pointerType: "touch" }),
    ).toBe(false);
    expect(document.activeElement).toBe(editor);

    fireEvent.click(submit, { detail: 1 });
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(editor);
  });

  it("keeps DOM focus through submit when TipTap focus state is stale", async () => {
    renderBox({ value: "Send this follow-up" });

    await waitForPromptFocus();
    const editor = getPromptEditorElement();
    const submit = screen.getByRole("button", { name: "Submit (Enter)" });

    editor.dispatchEvent(new FocusEvent("blur"));
    expect(document.activeElement).toBe(editor);

    expect(
      fireEvent.pointerDown(submit, { button: 0, pointerType: "touch" }),
    ).toBe(false);
    expect(document.activeElement).toBe(editor);
  });

  it("blurs the editor after a pointer submit when requested", async () => {
    const onSubmit = vi.fn();
    renderBox({
      value: "Send this follow-up",
      onSubmit,
      blurOnPointerSubmit: true,
      compact: {
        isCompact: true,
        placeholder: "Ask a follow-up",
      },
    });

    await waitForPromptFocus();
    const editor = getPromptEditorElement();
    const submit = screen.getByRole("button", { name: "Submit (Enter)" });

    expect(
      fireEvent.pointerDown(submit, { button: 0, pointerType: "touch" }),
    ).toBe(false);
    expect(document.activeElement).toBe(editor);

    fireEvent.click(submit, { detail: 1 });

    expect(onSubmit).toHaveBeenCalledOnce();
    expect(document.activeElement).not.toBe(editor);
  });

  it("keeps all Markdown and mention text in the navigable preview", async () => {
    const mentionToken =
      "@apps/app/src/components/promptbox/PromptBoxInternal.tsx";

    const value = [
      `> Review ${mentionToken} with the rest of this long quoted request`,
      "> Then verify the hidden continuation",
      "A hidden paragraph after the quote",
    ].join("\n");

    const mentionStart = value.indexOf(mentionToken);

    renderBox({
      value,
      mentionRanges: [
        {
          start: mentionStart,
          end: mentionStart + mentionToken.length,
          resource: {
            kind: "path",
            source: "workspace",
            entryKind: "file",
            path: "apps/app/src/components/promptbox/PromptBoxInternal.tsx",
            label: "PromptBoxInternal.tsx",
          },
        },
      ],
      compact: {
        isCompact: true,
        placeholder: "Ask a follow-up",
      },
    });

    const compactContent = document.querySelector(
      "[data-promptbox-compact-content]",
    );

    const editor = getPromptEditorElement();
    expect(compactContent?.contains(editor)).toBe(true);
    expect(editor.firstElementChild?.tagName).toBe("BLOCKQUOTE");
    await waitFor(() =>
      expect(editor.querySelector(".prompt-mention-pill")).toBeTruthy(),
    );
    expect(editor.querySelector("br")).toBeTruthy();
    expect(editor.children.length).toBeGreaterThan(1);
    expect(editor.textContent).toContain("A hidden paragraph after the quote");
  });

  it("anchors only the primary action during a container-driven reveal", () => {
    renderBox({
      voice: voiceConfig({ state: "idle" }),
    });

    const submitGroup = document.querySelector("[data-promptbox-submit-group]");
    const submit = screen.getByRole("button", { name: "Submit (Enter)" });
    const voice = screen.getByRole("button", { name: "Start voice input" });

    expect(submitGroup?.contains(submit)).toBe(true);
    expect(submitGroup?.contains(voice)).toBe(false);
  });

  it("keeps the existing prompt content when voice recording activates", () => {
    const onChange = vi.fn();

    const view = renderBox({
      value: "Keep this prompt visible while I dictate",
      onChange,
      voice: voiceConfig(),
    });

    const editor = getPromptEditorElement();
    expect(editor.textContent).toBe("Keep this prompt visible while I dictate");

    rerenderBox(view, {
      value: "Keep this prompt visible while I dictate",
      onChange,
      voice: voiceConfig({ state: "recording" }),
    });

    expect(getPromptEditorElement()).toBe(editor);
    expect(editor.textContent).toBe("Keep this prompt visible while I dictate");
    expect(
      onChange.mock.calls.every(
        ([nextValue]) =>
          nextValue === "Keep this prompt visible while I dictate",
      ),
    ).toBe(true);
  });

  it.each(["recording", "transcribing"] as const)(
    "keeps the visible draft keyboard-read-only and standard controls inert while %s",
    async (state) => {
      const onChange = vi.fn();
      renderBox({
        value: "Keep this prompt unchanged",
        onChange,
        voice: voiceConfig({ state }),
      });

      const editor = getPromptEditorElement();
      await waitFor(() =>
        expect(editor.getAttribute("contenteditable")).toBe("false"),
      );
      expect(editor.getAttribute("tabindex")).toBe("-1");
      expect(editor.getAttribute("aria-readonly")).toBe("true");
      expect(screen.getByRole("textbox")).toBe(editor);
      onChange.mockClear();
      editor.focus();
      fireEvent.keyDown(editor, { key: "x", code: "KeyX" });

      expect(editor.textContent).toBe("Keep this prompt unchanged");
      expect(onChange).not.toHaveBeenCalled();
      expect(
        document
          .querySelector("[data-promptbox-input-region]")
          ?.hasAttribute("inert"),
      ).toBe(false);

      for (const controls of document.querySelectorAll(
        "[data-promptbox-standard-actions]",
      )) {
        expect(controls.hasAttribute("inert")).toBe(true);
      }

      expect(
        document
          .querySelector("[data-promptbox-voice-controls]")
          ?.hasAttribute("inert"),
      ).toBe(false);
    },
  );

  it("sends the complete updated draft through the primary submit action once after voice completion", async () => {
    const promptBoxRef = createRef<PromptBoxHandle>();
    const onSubmit = vi.fn();
    render(
      <VoiceTranscriptHarness
        onSubmit={onSubmit}
        promptBoxRef={promptBoxRef}
      />,
    );
    act(() => promptBoxRef.current?.sendVoiceTranscript("more words"));
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Finish transcription" }),
    );
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
        "Existing prompt more words",
      ),
    );
  });

  it("keeps the transcribed draft without submitting when primary submission is unavailable", async () => {
    const promptBoxRef = createRef<PromptBoxHandle>();
    const onSubmit = vi.fn();
    render(
      <VoiceTranscriptHarness
        disabled
        onSubmit={onSubmit}
        promptBoxRef={promptBoxRef}
      />,
    );
    act(() => promptBoxRef.current?.sendVoiceTranscript("more words"));
    fireEvent.click(
      screen.getByRole("button", { name: "Finish transcription" }),
    );
    await waitFor(() =>
      expect(getPromptEditorElement().textContent).toBe(
        "Existing prompt more words",
      ),
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each(["recording", "transcribing"] as const)(
    "keeps empty compact drafts compact while %s and reveals existing draft content",
    (state) => {
      const props = createPromptBoxProps({
        compact: { isCompact: true, placeholder: "Ask a follow-up" },
        voice: voiceConfig({ state }),
      });

      const view = render(<PromptBoxInternal {...props} />);
      const form = document.querySelector("[data-promptbox]");
      expect(form?.hasAttribute("data-promptbox-compact")).toBe(true);
      expect(screen.getByRole("status").textContent).toBe(
        state === "recording" ? "Recording" : "Transcribing…",
      );
      expect(
        screen.getByRole("button", {
          name:
            state === "recording" ? "Cancel recording" : "Cancel transcription",
        }),
      ).toBeTruthy();
      expect(screen.queryByRole("textbox")).toBeNull();

      view.rerender(<PromptBoxInternal {...props} value="Existing draft" />);
      expect(form?.hasAttribute("data-promptbox-compact")).toBe(false);
      expect(screen.getByRole("textbox").textContent).toBe("Existing draft");

      view.rerender(
        <PromptBoxInternal
          {...props}
          attachments={{
            items: [
              {
                type: "localFile",
                name: "notes.txt",
                path: "notes.txt",
                sizeBytes: 1,
              },
            ],
          }}
        />,
      );
      expect(form?.hasAttribute("data-promptbox-compact")).toBe(false);
      expect(screen.getByText("notes.txt")).toBeTruthy();
    },
  );

  it("keeps the prompt editor visible while the waveform occupies the action row", () => {
    const stop = vi.fn();
    const send = vi.fn();
    const cancel = vi.fn();
    renderBox({
      value: "Keep this prompt visible while I dictate",
      voice: voiceConfig({ state: "recording", stop, send, cancel }),
    });

    const main = document.querySelector("[data-promptbox-main]");

    const layout = document.querySelector<HTMLElement>(
      "[data-promptbox-layout]",
    );

    const actionRow = document.querySelector("[data-promptbox-action-row]");
    const waveform = document.querySelector("canvas[aria-hidden]");

    expect(main?.classList.contains("opacity-0")).toBe(false);
    expect(main?.classList.contains("pointer-events-none")).toBe(true);
    expect(layout?.style.gridTemplateRows).toBe("1fr");
    expect(getPromptEditorElement().textContent).toBe(
      "Keep this prompt visible while I dictate",
    );
    expect(waveform).toBeTruthy();
    expect(actionRow?.contains(waveform)).toBe(true);

    const confirm = screen.getByRole("button", {
      name: "Stop and add to draft",
    });

    const cancelButton = screen.getByRole("button", {
      name: "Cancel recording",
    });

    const sendButton = screen.getByRole("button", { name: "Send voice input" });

    const voiceControls = document.querySelector(
      "[data-promptbox-voice-controls]",
    );

    expect(voiceControls?.classList.contains("pointer-events-auto")).toBe(true);
    expect(voiceControls?.contains(confirm)).toBe(true);
    expect(voiceControls?.contains(cancelButton)).toBe(true);
    expect(voiceControls?.contains(sendButton)).toBe(true);
    fireEvent.click(confirm);
    fireEvent.click(sendButton);
    fireEvent.click(cancelButton);
    expect(stop).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("keeps newly mounted voice controls entering until the reveal frame", () => {
    let nextFrameId = 1;
    const pendingFrames = new Map<number, FrameRequestCallback>();

    const requestFrame = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        const frameId = nextFrameId++;
        pendingFrames.set(frameId, callback);

        return frameId;
      });

    const cancelFrame = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation((frameId) => {
        pendingFrames.delete(frameId);
      });

    try {
      const idleVoice = voiceConfig();
      const view = renderBox({ voice: idleVoice });

      rerenderBox(view, {
        voice: { ...idleVoice, state: "recording" },
      });

      const voiceControls = document.querySelector<HTMLElement>(
        "[data-promptbox-voice-controls]",
      );

      expect(voiceControls?.dataset.voiceTransition).toBe("entering");
      expect(voiceControls?.hasAttribute("inert")).toBe(true);

      act(() => {
        const callbacks = Array.from(pendingFrames.values());
        pendingFrames.clear();

        for (const callback of callbacks) callback(0);
      });

      expect(voiceControls?.dataset.voiceTransition).toBe("active");
      expect(voiceControls?.hasAttribute("inert")).toBe(false);
    } finally {
      requestFrame.mockRestore();
      cancelFrame.mockRestore();
    }
  });

  it("finishes the voice exit transition before a ready transcript can be inserted", () =>
    withComposerTimers(async () => {
      const promptBoxRef = createRef<PromptBoxHandle>();
      renderBox({
        promptBoxRef,
        value: "Existing draft",
        voice: voiceConfig({ state: "transcribing" }),
      });

      let transitionFinished = false;
      let transition: Promise<void> | undefined;
      act(() => {
        transition = promptBoxRef.current?.playVoiceCompletionTransition();
        void transition?.then(() => {
          transitionFinished = true;
        });
      });

      expect(
        document
          .querySelector("[data-promptbox-voice-controls]")
          ?.getAttribute("data-voice-transition"),
      ).toBe("exiting");

      const voiceControls = document.querySelector<HTMLElement>(
        "[data-promptbox-voice-controls]",
      );

      expect(voiceControls?.hasAttribute("inert")).toBe(true);
      expect(voiceControls?.getAttribute("aria-hidden")).toBe("true");
      expect(
        voiceControls?.querySelector('[aria-label="Cancel transcription"]'),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Cancel transcription" }),
      ).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOTION_DURATION_MS.fast - 1);
      });
      expect(transitionFinished).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
        await transition;
      });
      expect(transitionFinished).toBe(true);
    }));

  it("cancels immediately while retaining the voice bar for its exit transition", () =>
    withComposerTimers(async () => {
      const cancel = vi.fn();
      const recordingVoice = voiceConfig({ state: "recording", cancel });
      const view = renderBox({ voice: recordingVoice });

      fireEvent.click(screen.getByRole("button", { name: "Cancel recording" }));
      expect(cancel).toHaveBeenCalledOnce();

      rerenderBox(view, {
        voice: { ...recordingVoice, state: "idle" },
      });
      expect(
        document
          .querySelector("[data-promptbox-voice-controls]")
          ?.getAttribute("data-voice-transition"),
      ).toBe("exiting");

      const voiceControls = document.querySelector<HTMLElement>(
        "[data-promptbox-voice-controls]",
      );

      expect(voiceControls?.hasAttribute("inert")).toBe(true);
      expect(voiceControls?.getAttribute("aria-hidden")).toBe("true");
      expect(
        voiceControls?.querySelector('[aria-label="Cancel recording"]'),
      ).toBeTruthy();
      expect(
        voiceControls?.querySelector('[aria-label="Cancel transcription"]'),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Cancel recording" }),
      ).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOTION_DURATION_MS.fast);
      });
      expect(
        document.querySelector("[data-promptbox-voice-controls]"),
      ).toBeNull();
    }));

  it("does not delay transcript insertion while the document is hidden", async () => {
    const originalVisibilityState = Object.getOwnPropertyDescriptor(
      document,
      "visibilityState",
    );

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });

    try {
      const promptBoxRef = createRef<PromptBoxHandle>();
      renderBox({
        promptBoxRef,
        voice: voiceConfig({ state: "transcribing" }),
      });

      await expect(
        promptBoxRef.current?.playVoiceCompletionTransition(),
      ).resolves.toBeUndefined();
    } finally {
      if (originalVisibilityState) {
        Object.defineProperty(
          document,
          "visibilityState",
          originalVisibilityState,
        );
      } else {
        Reflect.deleteProperty(document, "visibilityState");
      }
    }
  });

  it("does not delay transcript insertion for reduced motion", () =>
    withStubbedMatchMedia(
      (query) => query === "(prefers-reduced-motion: reduce)",
      async () => {
        const promptBoxRef = createRef<PromptBoxHandle>();
        renderBox({
          promptBoxRef,
          voice: voiceConfig({ state: "transcribing" }),
        });

        await expect(
          promptBoxRef.current?.playVoiceCompletionTransition(),
        ).resolves.toBeUndefined();
      },
    ));

  it("keeps prompt actions in the full mobile layout", () => {
    renderBox({
      attachments: { onAttachFiles: vi.fn() },
      compact: { isCompact: false },
      promptActions,
    });

    expect(screen.getByRole("button", { name: "Prompt actions" })).toBeTruthy();
  });
});

describe("PromptBoxInternal mention triggers", () => {
  const githubIssueSuggestion: PromptMentionSuggestion = {
    kind: "plugin",
    pluginId: "github",
    providerId: "issue",
    itemId: "issue:owner/repo#42",
    providerLabel: "GitHub issues",
    title: "#42 Fix login bug",
    subtitle: "owner/repo",
    icon: null,
    replacement: "#42 Fix login bug",
  };

  it("selects a new chat project without searching files or inserting a mention", async () => {
    const onChange = vi.fn();
    const onQueryChange = vi.fn();

    const { changes, onSubmit, promptBoxRef } = renderPromptBox("Review @", {
      upload: async (files) => uploadedAs(files),
      initialAttachments: [
        { type: "localFile", name: "Beta.txt", path: "uploads/Beta.txt" },
      ],
      props: {
        typeahead: {
          ...buildTypeaheadConfig({
            onMentionQueryChange: onQueryChange,
            mentionSuggestions: [githubIssueSuggestion],
          }),
          projectPicker: {
            projects: [
              { id: "proj_a", name: "Alpha" },
              { id: "proj_b", name: "Beta App" },
            ],
            onChange,
          },
        },
      },
    });

    await focusPromptEnd(promptBoxRef);
    expect(await screen.findAllByRole("option")).toHaveLength(2);
    await act(async () => promptBoxRef.current?.insertTypedText("beta"));
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option", { name: /Beta App/u })).toBeTruthy();
    expect(onQueryChange.mock.calls.every(([query]) => query === null)).toBe(
      true,
    );
    fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith("proj_b");
    expect(latestValue(changes)).toBe("Review ");
    expect(latestChange(changes)?.mentions).toEqual([]);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(typeaheadMenu()).toBeNull();

    await act(async () => promptBoxRef.current?.insertTypedText("@"));
    fireEvent.mouseDown(await screen.findByRole("option", { name: /Alpha/u }), {
      button: 0,
    });
    expect(onChange).toHaveBeenLastCalledWith("proj_a");
    expect(latestValue(changes)).toBe("Review ");
  });

  it("applies the first result with Enter for a multiword mention query", async () => {
    const { changes, onMentionQueryChange, onSubmit, promptBoxRef } =
      renderPromptBox("Ask @fix login", {
        mentionSuggestions: [githubIssueSuggestion],
      });

    await focusPromptEnd(promptBoxRef);
    await waitFor(() =>
      expect(onMentionQueryChange).toHaveBeenCalledWith("fix login", "@"),
    );
    await screen.findByRole("option", { name: /Fix login bug/u });

    fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });

    await waitFor(() =>
      expect(latestValue(changes)).toBe("Ask @#42 Fix login bug "),
    );
    expect(latestChange(changes)?.mentions).toHaveLength(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("ends an unmatched multiword mention occurrence without changing prose", async () => {
    const text = "Notes @unlisted topic";

    const { changes, onMentionQueryChange, promptBoxRef } =
      renderPromptBox(text);

    await focusPromptEnd(promptBoxRef);
    await waitFor(() =>
      expect(onMentionQueryChange).toHaveBeenLastCalledWith(null, null),
    );
    expect(screen.queryByText("No matching mentions")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Close suggestions" }),
    ).toBeNull();
    expect(getPromptEditorElement().textContent).toBe(text);

    onMentionQueryChange.mockClear();
    await act(async () =>
      promptBoxRef.current?.insertTextAtCursor(" continues"),
    );

    await waitFor(() => expect(latestValue(changes)).toBe(`${text} continues`));
    expect(
      onMentionQueryChange.mock.calls.every(([query]) => query === null),
    ).toBe(true);
    expect(
      screen.queryByRole("button", { name: "Close suggestions" }),
    ).toBeNull();
    expect(latestChange(changes)?.mentions).toEqual([]);
  });

  it("keeps unmatched single-word mention queries open", async () => {
    const { onMentionQueryChange, promptBoxRef } =
      renderPromptBox("Notes @unlisted");

    await focusPromptEnd(promptBoxRef);

    expect(await screen.findByText("No matching mentions")).not.toBeNull();
    expect(onMentionQueryChange).toHaveBeenLastCalledWith("unlisted", "@");
  });

  it.each(["loading", "refreshing", "error"] as const)(
    "does not end a multiword mention while search is %s",
    async (state) => {
      let settled = false;

      const { onMentionQueryChange, promptBoxRef } = renderPromptBox(
        "Notes @fix login",
        {
          mentionSuggestionsFor: (query) =>
            settled && query?.startsWith("fix login bug")
              ? [githubIssueSuggestion]
              : [],
          mentionStatus: () => ({
            isLoading: !settled && state === "loading",
            isRefreshing: !settled && state === "refreshing",
            isError: !settled && state === "error",
          }),
        },
      );

      await focusPromptEnd(promptBoxRef);
      expect(onMentionQueryChange).toHaveBeenLastCalledWith("fix login", "@");
      expect(typeaheadMenu()).not.toBeNull();

      settled = true;
      await act(async () => promptBoxRef.current?.insertTextAtCursor(" bug"));

      expect(
        await screen.findByRole("option", { name: /Fix login bug/u }),
      ).not.toBeNull();
      expect(onMentionQueryChange).toHaveBeenLastCalledWith(
        "fix login bug",
        "@",
      );
    },
  );

  it("keeps a multiword attachment match when remote mention results are empty", async () => {
    const { promptBoxRef } = renderPromptBox("Read @Design notes", {
      upload: async (files) => uploadedAs(files),
      initialAttachments: [
        {
          type: "localFile",
          path: "uploads/Design notes.txt",
          name: "Design notes.txt",
        },
      ],
    });

    await focusPromptEnd(promptBoxRef);

    expect(
      await screen.findByTitle("Attachment: Design notes.txt"),
    ).not.toBeNull();
  });

  const fixLoginPrefixSuggestions = (query: string | null) =>
    query !== null && "fix login bug".startsWith(query.trim().toLowerCase())
      ? [githubIssueSuggestion]
      : [];

  function deleteBeforeCaret(count: number) {
    const editor = (getPromptEditorElement() as TiptapEditorHTMLElement).editor;

    if (!editor) throw new Error("Composer editor is missing");
    const caret = editor.state.selection.from;
    act(() => {
      editor.commands.deleteRange({ from: caret - count, to: caret });
    });
  }

  function typeaheadMenu() {
    return document.querySelector("[data-promptbox-typeahead-menu]");
  }

  it("reopens an unmatched multiword mention when deleting back to a match", async () => {
    const { onMentionQueryChange, promptBoxRef } = renderPromptBox(
      "Notes @fix login now",
      { mentionSuggestionsFor: fixLoginPrefixSuggestions },
    );

    await focusPromptEnd(promptBoxRef);
    await waitFor(() =>
      expect(onMentionQueryChange).toHaveBeenLastCalledWith(null, null),
    );
    expect(typeaheadMenu()).toBeNull();

    deleteBeforeCaret(4);

    expect(
      await screen.findByRole("option", { name: /Fix login bug/u }),
    ).not.toBeNull();
    expect(onMentionQueryChange).toHaveBeenLastCalledWith("fix login", "@");
  });

  it("keeps a reopened mention hidden while its search is pending or empty", async () => {
    let pending = false;

    const { onMentionQueryChange, promptBoxRef } = renderPromptBox(
      "Notes @fix login now please",
      {
        mentionSuggestionsFor: (query) =>
          pending ? [] : fixLoginPrefixSuggestions(query),
        mentionStatus: () => ({ isLoading: pending }),
      },
    );

    await focusPromptEnd(promptBoxRef);
    await waitFor(() =>
      expect(onMentionQueryChange).toHaveBeenLastCalledWith(null, null),
    );

    pending = true;
    deleteBeforeCaret(1);
    expect(onMentionQueryChange).toHaveBeenLastCalledWith(
      "fix login now pleas",
      "@",
    );
    expect(typeaheadMenu()).toBeNull();

    pending = false;
    deleteBeforeCaret(1);
    await waitFor(() =>
      expect(onMentionQueryChange).toHaveBeenLastCalledWith(null, null),
    );
    expect(typeaheadMenu()).toBeNull();
    expect(screen.queryByText("No matching mentions")).toBeNull();
  });

  it("keeps an escaped mention closed when deleting back through its query", async () => {
    const { onMentionQueryChange, promptBoxRef } = renderPromptBox(
      "Notes @fix login",
      { mentionSuggestions: [githubIssueSuggestion] },
    );

    await focusPromptEnd(promptBoxRef);
    await screen.findByRole("option", { name: /Fix login bug/u });

    fireEvent.keyDown(getPromptEditorElement(), { key: "Escape" });
    deleteBeforeCaret(3);

    expect(onMentionQueryChange).toHaveBeenLastCalledWith(null, null);
    expect(typeaheadMenu()).toBeNull();
  });

  it("offers the draft's file attachments on a bare @ and mentions the picked one", async () => {
    const { changes, promptBoxRef } = renderPromptBox("Read @", {
      upload: async (files) => uploadedAs(files),
      initialAttachments: [
        {
          type: "localFile",
          path: "uploads/Pasted text.txt",
          name: "Pasted text.txt",
        },
        {
          type: "localImage",
          path: "uploads/photo.png",
          name: "photo.png",
          mimeType: "image/png",
        },
      ],
    });

    await focusPromptEnd(promptBoxRef);
    await screen.findByTitle("Attachment: Pasted text.txt");
    expect(screen.queryByTitle("Attachment: photo.png")).toBeNull();

    fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });

    await waitFor(() =>
      expect(latestValue(changes)).toBe("Read @Pasted text.txt "),
    );
    expect(latestChange(changes)?.mentions).toEqual([
      {
        start: 5,
        end: 21,
        resource: {
          kind: "attachment",
          path: "uploads/Pasted text.txt",
          label: "Pasted text.txt",
        },
      },
    ]);
  });

  it("opens an attachment mention from the attachment's source project", async () => {
    const openAttachment = vi.fn();
    renderPromptBox("Read @spec.txt", {
      upload: async (files) => uploadedAs(files),
      initialAttachments: [
        {
          type: "localFile",
          path: "uploads/spec.txt",
          name: "spec.txt",
          sourceProjectId: "proj_source",
        },
      ],
      initialMentionRanges: [
        {
          start: 5,
          end: 14,
          resource: {
            kind: "attachment",
            path: "uploads/spec.txt",
            label: "spec.txt",
          },
        },
      ],
      openAttachment,
    });

    fireEvent.click(
      await screen.findByRole("button", { name: /^Open .*spec\.txt/u }),
    );

    expect(openAttachment).toHaveBeenCalledWith({
      name: "spec.txt",
      path: "uploads/spec.txt",
      projectId: "proj_source",
    });
  });

  it("keeps a dismissed multiword occurrence closed as its query extends", async () => {
    const { changes, promptBoxRef } = renderPromptBox("@asdf qwe", {
      mentionSuggestions: [githubIssueSuggestion],
    });

    await focusPromptEnd(promptBoxRef);
    await screen.findByRole("option", { name: /Fix login bug/u });

    fireEvent.keyDown(getPromptEditorElement(), { key: "Escape" });
    await act(async () => promptBoxRef.current?.insertTextAtCursor("rt"));

    await waitFor(() => expect(latestValue(changes)).toBe("@asdf qwe rt"));
    expect(screen.queryByRole("option", { name: /Fix login bug/u })).toBeNull();
  });

  it("dismisses a coarse-pointer occurrence from a 44px close target", () =>
    withPointerCoarse(true, async () => {
      const { onMentionQueryChange } = renderPromptBox("@fix", {
        mentionSuggestions: [githubIssueSuggestion],
      });

      const closeButton = await screen.findByRole("button", {
        name: "Close suggestions",
      });

      expect(closeButton.classList).toContain("size-11");
      expect(closeButton.parentElement?.classList).toContain("h-11");
      expect(closeButton.parentElement?.classList).not.toContain("absolute");

      fireEvent.click(closeButton);

      await waitFor(() =>
        expect(
          screen.queryByRole("option", { name: /Fix login bug/u }),
        ).toBeNull(),
      );
      expect(getPromptEditorElement().textContent).toBe("@fix");
      expect(onMentionQueryChange).toHaveBeenLastCalledWith(null, null);
    }));

  it("reopens after a touch-dismissed occurrence is removed and retyped", () =>
    withPointerCoarse(true, async () => {
      const promptBoxRef = createRef<PromptBoxHandle>();

      function RetriggerHarness() {
        const [value, setValue] = useState("@fix");

        return (
          <>
            <button type="button" onClick={() => setValue("")}>
              Remove occurrence
            </button>
            <button type="button" onClick={() => setValue("@fix")}>
              Retype occurrence
            </button>
            <PromptBoxInternal
              {...createPromptBoxProps({
                value,
                onChange: (nextValue) => setValue(nextValue),
                typeahead: buildTypeaheadConfig({
                  mentionSuggestions: [githubIssueSuggestion],
                }),
              })}
              promptBoxRef={promptBoxRef}
            />
          </>
        );
      }

      render(<RetriggerHarness />);
      await screen.findByRole("option", { name: /Fix login bug/u });
      fireEvent.click(
        screen.getByRole("button", { name: "Close suggestions" }),
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Remove occurrence" }),
      );
      await waitFor(() =>
        expect(getPromptEditorElement().textContent).toBe(""),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Retype occurrence" }),
      );

      await screen.findByRole("option", { name: /Fix login bug/u });
    }));

  it("reports the queued editor typeahead's open state and measured height", async () => {
    const layouts: Array<{ height: number; isOpen: boolean }> = [];

    const nativeGetBoundingClientRect =
      HTMLElement.prototype.getBoundingClientRect;

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.hasAttribute("data-promptbox-typeahead-menu")) {
          return new DOMRect(0, 0, 600, 144);
        }

        return nativeGetBoundingClientRect.call(this);
      });

    const promptBoxRef = createRef<PromptBoxHandle>();

    render(
      <QueuedEditorTypeaheadLayoutContext.Provider
        value={(layout) => layouts.push(layout)}
      >
        <PromptBoxInternal
          {...createPromptBoxProps({
            value: "@fix",
            typeahead: buildTypeaheadConfig({
              mentionSuggestions: [githubIssueSuggestion],
            }),
          })}
          promptBoxRef={promptBoxRef}
        />
      </QueuedEditorTypeaheadLayoutContext.Provider>,
    );

    await focusPromptEnd(promptBoxRef);
    await waitFor(() =>
      expect(layouts).toContainEqual({ height: 144, isOpen: true }),
    );

    fireEvent.keyDown(getPromptEditorElement(), { key: "Escape" });
    await waitFor(() =>
      expect(layouts.at(-1)).toEqual({ height: 0, isOpen: false }),
    );
    rectSpy.mockRestore();
  });

  it("resolves title mentions inside an existing thread chip without changing its target", async () => {
    const value = "Continue from @thread:thr_handoff";
    render(
      <ThreadTitleMentionResourcesProvider
        sectionNamesById={new Map()}
        projectNamesById={new Map()}
        threadById={
          new Map([
            [
              "thr_source",
              {
                id: "thr_source",
                projectId: "proj_test",
                title: "test",
                titleFallback: null,
              },
            ],
          ])
        }
      >
        <PromptBoxInternal
          {...createPromptBoxProps({
            value,
            mentionRanges: [
              {
                start: "Continue from ".length,
                end: value.length,
                resource: {
                  kind: "thread",
                  projectId: "proj_test",
                  threadId: "thr_handoff",
                  label: "Continue from @thread:thr_source",
                },
              },
            ],
          })}
        />
      </ThreadTitleMentionResourcesProvider>,
    );

    await waitFor(() => {
      const chip = getPromptEditorElement().querySelector(
        '[data-prompt-mention-serialized-text="@thread:thr_handoff"]',
      );

      expect(chip?.textContent).toBe("Continue from test");
    });
  });

  it("keeps a plugin mention's named icon ahead of branding in the menu row and the inserted pill", async () => {
    setPluginLogoUrls(
      new Map([
        [
          "github",
          {
            displayName: "GitHub",
            icon: "Check",
            compactIconUrl: "/github.svg",
            logoUrl: null,
            logoDarkUrl: null,
            icons: new Map(),
          },
        ],
      ]),
    );
    const suggestion = { ...githubIssueSuggestion, icon: "FileText" };

    const { promptBoxRef } = renderPromptBox("@fix", {
      mentionSuggestions: [suggestion],
    });

    await focusPromptEnd(promptBoxRef);
    const row = await screen.findByRole("option", { name: /Fix login bug/u });
    expect(row.querySelector('[data-icon="FileText"]')).not.toBeNull();
    fireEvent.mouseDown(row, { button: 0 });

    await waitFor(() =>
      expect(
        getPromptEditorElement().querySelector('[data-icon="FileText"]'),
      ).not.toBeNull(),
    );
  });

  it("reports hash mention queries with the active trigger", async () => {
    const { onMentionQueryChange, promptBoxRef } = renderPromptBox("#42", {
      mentionTriggers: ["@", "#"],
    });

    await focusPromptEnd(promptBoxRef);

    await waitFor(() =>
      expect(onMentionQueryChange).toHaveBeenCalledWith("42", "#"),
    );
  });

  it("does not open the menu for a bare non-at mention trigger", async () => {
    const { onMentionQueryChange, promptBoxRef } = renderPromptBox("#", {
      mentionTriggers: ["@", "#"],
      mentionSuggestions: [githubIssueSuggestion],
    });

    await focusPromptEnd(promptBoxRef);

    await waitFor(() =>
      expect(onMentionQueryChange).toHaveBeenCalledWith("", "#"),
    );
    expect(screen.queryByText("GitHub issues")).toBeNull();
  });

  it("inserts hash-triggered plugin mentions without duplicating the prefix", async () => {
    setPluginLogoUrls(
      new Map([
        [
          "github",
          {
            displayName: "GitHub",
            icon: null,
            compactIconUrl: null,
            logoUrl: "/api/v1/plugins/github/assets/logo?h=abc",
            logoDarkUrl: null,
            icons: new Map(),
          },
        ],
      ]),
    );

    const { changes, promptBoxRef } = renderPromptBox("#42", {
      mentionTriggers: ["@", "#"],
      mentionSuggestions: [githubIssueSuggestion],
    });

    await focusPromptEnd(promptBoxRef);

    const suggestion = await screen.findByRole("option", {
      name: /#42 Fix login bug/u,
    });

    fireEvent.mouseDown(suggestion, { button: 0 });

    await waitFor(() =>
      expect(latestValue(changes)).toBe("#42 Fix login bug "),
    );
    expect(latestChange(changes)?.mentions).toEqual([
      {
        start: 0,
        end: "#42 Fix login bug".length,
        resource: {
          kind: "plugin",
          pluginId: "github",
          icon: null,
          itemId: "issue:owner/repo#42",
          label: "#42 Fix login bug",
        },
      },
    ]);
    const promptEditor = getPromptEditorElement();
    expect(promptEditor.querySelector('[data-icon="Zap"]')).toBeTruthy();
    expect(
      promptEditor.querySelector('[data-prompt-mention="true"] img'),
    ).toBeNull();
  });

  it("labels thread mention rows with their relation to the current thread", async () => {
    const suggestions: PromptMentionSuggestion[] = [
      {
        kind: "thread",
        path: "thread:thr_parent",
        replacement: "thread:thr_parent",
        projectId: "proj_app",
        threadId: "thr_parent",
        title: "Shared context",
        relation: "parent",
      },
      {
        kind: "thread",
        path: "thread:thr_roommate",
        replacement: "thread:thr_roommate",
        projectId: "proj_app",
        threadId: "thr_roommate",
        title: "Shared context",
        relation: "same-environment",
      },
      {
        kind: "thread",
        path: "thread:thr_unrelated",
        replacement: "thread:thr_unrelated",
        projectId: "proj_app",
        threadId: "thr_unrelated",
        title: "Shared context",
        relation: null,
      },
      {
        kind: "thread",
        path: "thread:thr_child",
        replacement: "thread:thr_child",
        projectId: "proj_app",
        threadId: "thr_child",
        title: "Shared context",
        relation: "child",
      },
    ];

    const { promptBoxRef } = renderPromptBox("@shared", {
      mentionSuggestions: suggestions,
    });

    await focusPromptEnd(promptBoxRef);
    const threadsLabel = await screen.findByText("Threads");
    const menu = threadsLabel.closest(".overflow-hidden");

    if (!(menu instanceof HTMLElement)) {
      throw new Error("Expected mention menu");
    }

    expect(
      within(menu)
        .getAllByRole("option")
        .map((button) => button.getAttribute("title")),
    ).toEqual([
      "Shared context · parent",
      "Shared context · same environment",
      "Shared context",
      "Shared context · child thread",
    ]);
    expect(within(menu).getByText("parent")).toBeTruthy();
    expect(within(menu).getByText("child thread")).toBeTruthy();
    expect(within(menu).getByText("same environment")).toBeTruthy();
    expect(within(menu).getByText("same env").className).toContain("hidden");
  });

  it("keeps path-first mention results in keyboard navigation order", async () => {
    const pathSuggestion: PromptMentionSuggestion = {
      kind: "path",
      source: "workspace",
      entryKind: "file",
      path: "src/app.ts",
      name: "app.ts",
      replacement: "src/app.ts",
    };

    const threadSuggestion: PromptMentionSuggestion = {
      kind: "thread",
      path: "thread:thr_app",
      replacement: "thread:thr_app",
      projectId: "proj_app",
      projectName: "App",
      threadId: "thr_app",
      title: "App thread",
      relation: null,
    };

    const { promptBoxRef } = renderPromptBox("@src/", {
      mentionSuggestions: [pathSuggestion, threadSuggestion],
    });

    await focusPromptEnd(promptBoxRef);
    const workspaceLabel = await screen.findByText("Workspace");
    const menu = workspaceLabel.closest(".overflow-hidden");

    if (!(menu instanceof HTMLElement)) {
      throw new Error("Expected mention menu");
    }

    const [pathButton, threadButton] = within(menu).getAllByRole("option");
    expect(pathButton.textContent).toContain("app.ts");
    expect(threadButton.textContent).toContain("App thread");
    expect(pathButton.getAttribute("aria-selected")).toBe("true");
    expect(pathButton.className).toContain("bg-(--system-accent)");

    fireEvent.keyDown(getPromptEditorElement(), { key: "ArrowDown" });

    await waitFor(() => {
      expect(threadButton.getAttribute("aria-selected")).toBe("true");
      expect(threadButton.className).toContain("bg-(--system-accent)");
    });
  });

  it("keeps the keyboard-selected mention when a stronger delayed result arrives", async () => {
    const threadSuggestion: PromptMentionSuggestion = {
      kind: "thread",
      path: "thread:thr_atlas",
      replacement: "Atlas launch notes",
      projectId: "proj_atlas",
      projectName: "Atlas",
      threadId: "thr_atlas",
      title: "Atlas launch notes",
      relation: null,
    };

    const sectionSuggestion: PromptMentionSuggestion = {
      kind: "section",
      path: "section:sec_atlas_planning",
      replacement: "Atlas planning",
      sectionId: "sec_atlas_planning",
      name: "Atlas planning",
    };

    const delayedExactSuggestion: PromptMentionSuggestion = {
      kind: "plugin",
      pluginId: "installed",
      providerId: "plugins",
      itemId: "plugins:atlas",
      providerLabel: "Installed",
      title: "Atlas",
      subtitle: null,
      icon: null,
      replacement: "Atlas",
    };

    const changes: PromptChange[] = [];
    const promptBoxRef = createRef<PromptBoxHandle>();

    function Harness({
      mentionSuggestions,
    }: {
      mentionSuggestions: readonly PromptMentionSuggestion[];
    }) {
      const [value, setValue] = useState("@atlas");

      const [mentionRanges, setMentionRanges] = useState<PromptTextMention[]>(
        [],
      );

      return (
        <PromptBoxInternal
          value={value}
          mentionRanges={mentionRanges}
          onChange={(nextValue, nextMentions) => {
            changes.push({ mentions: nextMentions, value: nextValue });
            setValue(nextValue);
            setMentionRanges(nextMentions);
          }}
          onSubmit={vi.fn()}
          typeahead={{
            mention: {
              results: orderPromptMentionSuggestions({
                query: "atlas",
                suggestions: mentionSuggestions,
              }),
              isLoading: false,
              isRefreshing: false,
              isError: false,
              onQueryChange: vi.fn(),
            },
            command: INERT_TYPEAHEAD_COMMAND_CONFIG,
          }}
          mentionMenuPlacement="bottom"
          promptBoxRef={promptBoxRef}
        />
      );
    }

    const initialSuggestions = [threadSuggestion, sectionSuggestion];
    const view = render(<Harness mentionSuggestions={initialSuggestions} />);
    await focusPromptEnd(promptBoxRef);

    const sectionButton = await screen.findByRole("option", {
      name: "Atlas planning",
    });

    fireEvent.keyDown(getPromptEditorElement(), { key: "ArrowDown" });
    await waitFor(() => {
      expect(sectionButton.getAttribute("aria-selected")).toBe("true");
      expect(sectionButton.className).toContain("bg-(--system-accent)");
    });

    view.rerender(
      <Harness
        mentionSuggestions={[...initialSuggestions, delayedExactSuggestion]}
      />,
    );
    await screen.findByRole("option", { name: "Atlas" });
    await waitFor(() => {
      expect(sectionButton.getAttribute("aria-selected")).toBe("true");
      expect(sectionButton.className).toContain("bg-(--system-accent)");
    });

    fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });

    await waitFor(() => expect(latestValue(changes)).toBe("@Atlas planning "));
    expect(latestChange(changes)?.mentions[0]?.resource).toMatchObject({
      kind: "section",
      sectionId: "sec_atlas_planning",
    });
  });
});

function mockScrollableEditor(scrollContainer: HTMLElement) {
  Object.defineProperties(scrollContainer, {
    clientHeight: { value: 100, configurable: true },
    scrollHeight: { value: 800, configurable: true },
  });

  return vi
    .spyOn(scrollContainer, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 320, 100));
}

describe("PromptBoxInternal selection reveal", () => {
  async function nextAnimationFrame() {
    await act(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
  }

  it("reserves caret space on both sides of adjacent pills without inserting text", async () => {
    renderBox({
      value: "/plan[Img1]",
      mentionRanges: [
        createCommandMention("plan"),
        {
          start: 5,
          end: 11,
          resource: {
            kind: "attachment",
            path: "uploads/photo.png",
            label: "Img1",
          },
        },
      ],
    });

    const editor = getPromptEditorElement() as TiptapEditorHTMLElement;
    await waitFor(() =>
      expect(editor.querySelector("[data-image-anchor]")).toBeTruthy(),
    );
    const atoms = editor.querySelectorAll<HTMLElement>("p > .node-mention");
    expect(atoms).toHaveLength(2);
    expect(editor.editor?.state.doc.firstChild?.content.size).toBe(2);

    for (const atom of atoms) {
      expect(atom.contentEditable).toBe("false");
      expect(atom.querySelector(".prompt-mention-pill")).toBeTruthy();
      expect(Array.from(atom.classList)).toEqual(
        expect.arrayContaining(["inline-flex", "max-w-full", "px-1"]),
      );
    }
  });

  it("reveals the moving selection head, not the anchor, when a selection extends upward", async () => {
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index}`);
    const { promptBoxRef } = renderPromptBox(lines.join("\n"));

    const scrollContainer = document.querySelector(
      "[data-promptbox-editor-scroll]",
    );

    if (!(scrollContainer instanceof HTMLElement)) {
      throw new Error("Prompt editor scroll container was not rendered");
    }

    let scrollTop = 500;
    Object.defineProperty(scrollContainer, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (next: number) => {
        scrollTop = next;
      },
    });

    const scrollRectSpy = mockScrollableEditor(scrollContainer);

    let view: EditorView | null = null;

    const coordsAtPosSpy = vi
      .spyOn(EditorView.prototype, "coordsAtPos")
      .mockImplementation(function (this: EditorView, pos: number) {
        view = this;
        const { selection } = this.state;

        if (pos === selection.head && selection.head !== selection.anchor) {
          return { left: 0, right: 0, top: -30, bottom: -14 };
        }

        return { left: 0, right: 0, top: 160, bottom: 176 };
      });

    try {
      await focusPromptEnd(promptBoxRef);
      await nextAnimationFrame();

      expect(view).not.toBeNull();

      if (view === null) {
        throw new Error("Expected focus reveal to capture the editor view");
      }

      const liveView: EditorView = view;
      const { doc } = liveView.state;
      scrollTop = 500;
      await act(async () => {
        liveView.dispatch(
          liveView.state.tr.setSelection(
            TextSelection.create(doc, doc.content.size - 1, 1),
          ),
        );
      });
      await nextAnimationFrame();

      expect(scrollTop).toBeLessThan(500);
    } finally {
      coordsAtPosSpy.mockRestore();
      scrollRectSpy.mockRestore();
    }
  });
});

function useLocalPreviewUrl() {
  const preview = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:local-image");

  return () => {
    preview.mockRestore();
  };
}

describe("PromptBoxInternal inline image anchors", () => {
  beforeEach(useLocalPreviewUrl);

  function uploadedImages(files: File[]): PromptDraftAttachment[] {
    return files.map((file) => {
      const attachment: PromptDraftAttachment = {
        type: "localImage",
        path: `uploads/${file.name}`,
        name: file.name,
      };

      recordUploadedAttachmentSource(attachment, file);

      return attachment;
    });
  }

  async function pasteImage(
    promptBoxRef: RefObject<PromptBoxHandle | null>,
    name: string,
  ) {
    await focusPromptEnd(promptBoxRef);
    pasteClipboard({
      files: [new File(["image"], name, { type: "image/png" })],
    });
  }

  it("inserts a short label at the caret and binds it to the uploaded image", async () => {
    const { attachmentItems, changes, promptBoxRef } = renderPromptBox(
      "Look ",
      { upload: async (files) => uploadedImages(files) },
    );

    await pasteImage(promptBoxRef, "photo.png");

    await waitFor(() =>
      expect(latestChange(changes)?.mentions).toEqual([
        {
          start: 5,
          end: 11,
          resource: {
            kind: "attachment",
            path: "uploads/photo.png",
            label: "Img1",
          },
        },
      ]),
    );
    expect(latestValue(changes)).toBe("Look [Img1]");
    expect(attachmentItems()).toEqual([
      {
        type: "localImage",
        path: "uploads/photo.png",
        name: "photo.png",
        alias: "Img1",
      },
    ]);
    expect(
      screen.getByRole("button", { name: "Image 1, photo.png" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Img1, photo.png" }),
    ).toBeNull();
    expect(getPromptEditorElement().querySelector("img")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Remove Img1" })
        .closest(".ProseMirror"),
    ).toBeTruthy();
  });

  it("keeps image uploads inline while a batch settles and lets the user cancel in place", async () => {
    const key = crypto.randomUUID();
    const first = createDeferredPromise<PromptDraftAttachment>();
    const second = createDeferredPromise<PromptDraftAttachment>();
    const trayRenders: Element[] = [];
    const promptBoxRef = createRef<PromptBoxHandle>();
    const original = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:pending");
    URL.revokeObjectURL = vi.fn();

    function UploadComposer() {
      const [draft, setDraft] = useState(emptyPromptDraftState);
      const { pendingUploads, startUploads } = usePendingAttachmentUploads(key);

      return (
        <PromptBoxInternal
          {...createPromptBoxProps()}
          value={draft.text}
          mentionRanges={draft.mentions}
          onChange={(text, mentions) =>
            setDraft((current) => ({ ...current, text, mentions }))
          }
          promptBoxRef={promptBoxRef}
          attachments={{
            items: draft.attachments,
            pendingUploads,
            onUpdate: (update) =>
              setDraft((current) => ({
                ...current,
                attachments: update(current.attachments),
              })),
            onAttachFiles: (files) =>
              startUploads(files, {
                upload: (file) =>
                  file === files[0] ? first.promise : second.promise,
                onUploaded: (attachment) =>
                  setDraft((current) => ({
                    ...current,
                    attachments: [...current.attachments, attachment],
                  })),
                rejectionReason: () => null,
              }),
          }}
        />
      );
    }

    try {
      render(
        <MemoryRouter>
          <Profiler
            id="image-uploads"
            onRender={() => {
              const tray = document.querySelector(
                "[data-promptbox-attachments]",
              );

              if (tray) trayRenders.push(tray);
            }}
          >
            <UploadComposer />
          </Profiler>
        </MemoryRouter>,
      );
      await focusPromptEnd(promptBoxRef);
      pasteClipboard({
        files: ["first.png", "second.png"].map(
          (name) => new File(["image"], name, { type: "image/png" }),
        ),
      });
      const editor = getPromptEditorElement();

      const cancel = await within(editor).findByRole("button", {
        name: "Cancel upload of second.png",
      });

      await act(async () =>
        first.resolve({
          type: "localImage",
          path: "uploads/a",
          name: "first.png",
        }),
      );
      expect(screen.getByLabelText("Image 1, uploading")).toBeTruthy();

      fireEvent.click(cancel);
      await act(async () =>
        second.resolve({
          type: "localImage",
          path: "uploads/b",
          name: "second.png",
        }),
      );
      expect(
        await screen.findByRole("button", { name: "Image 1, first.png" }),
      ).toBeTruthy();
      expect(editor.querySelectorAll("[data-image-anchor]")).toHaveLength(1);
      expect(trayRenders).toEqual([]);
    } finally {
      URL.createObjectURL = original;
      URL.revokeObjectURL = revoke;
    }
  });

  it("moves only the dragged image to the drop caret in one undoable edit", async () => {
    const { attachmentPaths, changes, promptBoxRef } = renderPromptBox(
      "abcd ",
      {
        upload: async (files) => uploadedImages(files),
      },
    );

    await pasteImage(promptBoxRef, "move.png");

    const chip = await screen.findByRole("button", {
      name: "Image 1, move.png",
    });

    expect(chip.draggable).toBe(true);
    const element = getPromptEditorElement() as TiptapEditorHTMLElement;
    const editor = element.editor;

    if (!editor) throw new Error("Editor was not mounted");
    const data = new Map<string, string>();

    const dataTransfer = {
      files: [],
      types: [],
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
    };

    const position = vi.spyOn(editor.view, "posAtCoords");

    const move = (target: number) => {
      position.mockReturnValue({ pos: target, inside: 0 });
      const source = screen.getByRole("button", { name: "Image 1, move.png" });
      fireEvent.dragStart(source, { dataTransfer });
      fireEvent.drop(element, { dataTransfer });
      fireEvent.dragEnd(source, { dataTransfer });
    };

    try {
      move(3);
      await waitFor(() => expect(latestValue(changes)).toBe("ab [Img1] cd "));
      expect(latestChange(changes)?.mentions).toMatchObject([
        {
          start: 3,
          end: 9,
          resource: { label: "Img1", path: "uploads/move.png" },
        },
      ]);
      expect(editor.state.doc.nodeAt(3)?.type.name).toBe("mention");
      expect(editor.state.doc.textContent).toBe("abcd ");
      expect(editor.state.selection.from).toBe(4);
      expect(attachmentPaths()).toEqual(["uploads/move.png"]);
      move(4);
      move(7);
      await waitFor(() => expect(latestValue(changes)).toBe("abcd [Img1]"));
      expect(editor.state.selection.from).toBe(7);
      pressUndo();
      await waitFor(() => expect(latestValue(changes)).toBe("ab [Img1] cd "));
      pressUndo();
      await waitFor(() => expect(latestValue(changes)).toBe("abcd [Img1]"));
      expect(attachmentPaths()).toEqual(["uploads/move.png"]);
    } finally {
      position.mockRestore();
    }
  });

  it("removes the image with its last label and undo restores both", async () => {
    const { attachmentPaths, changes, promptBoxRef } = renderPromptBox(
      "Look ",
      { upload: async (files) => uploadedImages(files) },
    );

    await pasteImage(promptBoxRef, "photo.png");
    await waitFor(() =>
      expect(latestChange(changes)?.mentions[0]?.resource).toMatchObject({
        path: "uploads/photo.png",
      }),
    );

    fireEvent.keyDown(getPromptEditorElement(), { key: "Backspace" });
    await waitFor(() => expect(attachmentPaths()).toEqual([]));
    expect(latestValue(changes)).toBe("Look ");

    pressUndo();
    await waitFor(() =>
      expect(attachmentPaths()).toEqual(["uploads/photo.png"]),
    );
    expect(latestValue(changes)).toBe("Look [Img1]");
  });

  it("drops an image whose label was deleted during upload and undo brings both back", async () => {
    const pending = createDeferredPromise<PromptDraftAttachment[]>();
    let uploadedFiles: File[] = [];

    const { attachmentPaths, changes, promptBoxRef } = renderPromptBox(
      "Look ",
      {
        upload: (files) => {
          uploadedFiles = files;

          return pending.promise;
        },
      },
    );

    await pasteImage(promptBoxRef, "photo.png");
    await waitFor(() => expect(latestValue(changes)).toBe("Look [Img1]"));
    fireEvent.keyDown(getPromptEditorElement(), { key: "Backspace" });
    await waitFor(() => expect(latestValue(changes)).toBe("Look "));

    await act(async () => pending.resolve(uploadedImages(uploadedFiles)));
    await waitFor(() => expect(attachmentPaths()).toEqual([]));

    pressUndo();
    await waitFor(() =>
      expect(attachmentPaths()).toEqual(["uploads/photo.png"]),
    );
    await waitFor(() => expect(latestValue(changes)).toBe("Look [Img1]"));
    expect(latestChange(changes)?.mentions[0]?.resource).toMatchObject({
      path: "uploads/photo.png",
    });
  });

  it("does not guess which upload a label belongs to", async () => {
    const { attachmentItems, changes, promptBoxRef } = renderPromptBox(
      "Look ",
      {
        upload: async (files) =>
          files.map((file) => ({
            type: "localImage" as const,
            path: `uploads/renamed-${file.name}`,
            name: `renamed-${file.name}`,
          })),
      },
    );

    await pasteImage(promptBoxRef, "photo.png");
    await waitFor(() =>
      expect(attachmentItems().map((item) => item.path)).toEqual([
        "uploads/renamed-photo.png",
      ]),
    );
    await waitFor(() => expect(latestValue(changes)).toBe("Look "));
    expect(attachmentItems()[0]?.alias).toBeUndefined();
  });

  it("keeps a pending label when the composer remounts before its upload finishes", async () => {
    const pending = createDeferredPromise<PromptDraftAttachment[]>();
    let uploadedFiles: File[] = [];
    const promptBoxRef = createRef<PromptBoxHandle>();

    const latest = {
      value: "",
      mentions: [] as PromptTextMention[],
      attachments: [] as PromptDraftAttachment[],
    };

    function RemountHarness({ generation }: { generation: number }) {
      const [value, setValue] = useState("");
      const [mentions, setMentions] = useState<PromptTextMention[]>([]);

      const [attachments, setAttachments] = useState<PromptDraftAttachment[]>(
        [],
      );

      latest.value = value;
      latest.mentions = mentions;
      latest.attachments = attachments;

      return (
        <PromptBoxInternal
          key={generation}
          value={value}
          mentionRanges={mentions}
          onChange={(nextValue, nextMentions) => {
            setValue(nextValue);
            setMentions(nextMentions);
          }}
          onSubmit={() => {}}
          typeahead={buildTypeaheadConfig()}
          mentionMenuPlacement="bottom"
          attachments={{
            items: attachments,
            onAttachFiles: async (files) => {
              uploadedFiles = files;
              const added = await pending.promise;
              setAttachments((current) => [...current, ...added]);

              return added;
            },
            onUpdate: (update) => setAttachments(update),
          }}
          promptBoxRef={promptBoxRef}
        />
      );
    }

    const view = render(
      <MemoryRouter>
        <RemountHarness generation={0} />
      </MemoryRouter>,
    );

    await pasteImage(promptBoxRef, "photo.png");
    await waitFor(() => expect(latest.value).toBe("[Img1]"));

    view.rerender(
      <MemoryRouter>
        <RemountHarness generation={1} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(promptBoxRef.current).not.toBeNull());
    await act(async () => {
      await Promise.resolve();
    });
    expect(latest.value).toBe("[Img1]");

    await act(async () => pending.resolve(uploadedImages(uploadedFiles)));
    await waitFor(() =>
      expect(latest.mentions[0]?.resource).toMatchObject({
        path: "uploads/photo.png",
        label: "Img1",
      }),
    );
    expect(latest.value).toBe("[Img1]");
    expect(latest.attachments).toEqual([
      expect.objectContaining({ path: "uploads/photo.png", alias: "Img1" }),
    ]);
  });

  it("continues after the stored draft's label high-water mark", async () => {
    const { attachmentItems, changes, promptBoxRef } = renderPromptBox("", {
      upload: async (files) => uploadedImages(files),
      props: {
        history: {
          currentDraft: {
            text: "",
            mentions: [],
            attachments: [],
            imageAliasHighWater: 4,
          },
          entries: [],
          onSelectEntry: () => {},
        },
      },
    });

    await pasteImage(promptBoxRef, "photo.png");
    await waitFor(() => expect(attachmentItems()[0]?.alias).toBe("Img5"));
    await waitFor(() => expect(latestValue(changes)).toBe("[Img5]"));
  });

  it("removes every label of a removed inline image and never reuses its name", async () => {
    const { attachmentItems, changes, promptBoxRef } = renderPromptBox(
      "Look ",
      { upload: async (files) => uploadedImages(files) },
    );

    await pasteImage(promptBoxRef, "first.png");
    await waitFor(() => expect(attachmentItems()[0]?.alias).toBe("Img1"));

    fireEvent.click(screen.getByRole("button", { name: "Remove Img1" }));
    await waitFor(() => expect(attachmentItems()).toEqual([]));
    expect(latestValue(changes)).toBe("Look ");

    await pasteImage(promptBoxRef, "second.png");
    await waitFor(() =>
      expect(attachmentItems()).toEqual([
        expect.objectContaining({
          path: "uploads/second.png",
          alias: "Img2",
        }),
      ]),
    );
    await waitFor(() => expect(latestValue(changes)).toBe("Look [Img2]"));
  });
});

describe("PromptBoxInternal prompt actions", () => {
  beforeEach(useLocalPreviewUrl);
  it("keeps the action row out of text selection while the editor stays selectable", () => {
    renderPromptBox("");

    const actionRow = document.querySelector("[data-promptbox-action-row]");
    expect(actionRow?.classList.contains("select-none")).toBe(true);
    expect(getPromptEditorElement().closest(".select-none")).toBeNull();
  });

  it("never wraps the action row or gives either lane basis-full at narrow widths", () => {
    const resize = installControlledResizeObserver();

    const widthOf = (element: Element, scroll: boolean) => {
      if (element.hasAttribute("data-promptbox-action-row")) return 200;

      if (element.hasAttribute("data-promptbox-expanded-only")) {
        return scroll ? 240 : 60;
      }

      if (
        element.tagName === "BUTTON" &&
        element.closest("[data-promptbox-expanded-only]") !== null
      ) {
        return scroll ? 68 : 28;
      }

      return 0;
    };

    const clientWidth = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return widthOf(this, false);
      });

    const scrollWidth = vi
      .spyOn(HTMLElement.prototype, "scrollWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return widthOf(this, true);
      });

    try {
      renderPromptBox("", {
        props: { footerStart: <button type="button">Model</button> },
      });
      act(() => resize.triggerObserved());
      const actionRow = document.querySelector("[data-promptbox-action-row]");

      const [start, end] = document.querySelectorAll(
        "[data-promptbox-action-row] > [data-promptbox-standard-actions]",
      );

      expect(actionRow?.classList.contains("flex-wrap")).toBe(false);
      expect(actionRow?.classList.contains("flex-nowrap")).toBe(true);
      expect(start?.classList.contains("basis-full")).toBe(false);
      expect(start?.classList.contains("flex-1")).toBe(true);
      expect(start?.classList.contains("overflow-x-auto")).toBe(true);
      expect(end?.classList.contains("basis-full")).toBe(false);
    } finally {
      resize.restore();
      clientWidth.mockRestore();
      scrollWidth.mockRestore();
    }
  });

  function installToolbarWidthMocks(
    getRowWidth: () => number,
    widths: Readonly<Record<string, number>>,
    getChevronWidth: () => number,
  ) {
    const widthOf = (element: Element): number => {
      if (element.hasAttribute("data-promptbox-action-row")) {
        return getRowWidth();
      }

      if (
        element.getAttribute("aria-label") === "Send options" &&
        element.closest("[data-promptbox-send-menu]") !== null
      ) {
        return getChevronWidth();
      }

      const id = element.getAttribute("data-tool-id");

      if (id === "Send") return (widths.Send ?? 32) + getChevronWidth();

      return id ? (widths[id] ?? 0) : 0;
    };

    const clientWidth = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return widthOf(this);
      });

    const offsetWidth = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return widthOf(this);
      });

    const scrollWidth = vi
      .spyOn(HTMLElement.prototype, "scrollWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return widthOf(this);
      });

    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return new DOMRect(0, 0, widthOf(this), 28);
      });

    return () => {
      clientWidth.mockRestore();
      offsetWidth.mockRestore();
      scrollWidth.mockRestore();
      rect.mockRestore();
    };
  }

  it("progressively folds secondary controls into More on narrow rows while keeping essentials inline and restores them on widen", () => {
    let rowWidth = 500;
    const resize = installControlledResizeObserver();

    const restoreWidths = installToolbarWidthMocks(
      () => rowWidth,
      {
        Add: 28,
        "Fast mode": 28,
        Model: 80,
        Machine: 60,
        "Dev servers": 60,
        Permissions: 28,
        Voice: 28,
        More: 28,
        Send: 32,
      },
      () => 0,
    );

    const toolbarProps = {
      attachments: {
        items: [],
        pendingUploads: [],
        isAttaching: false,
        onAttachFiles: vi.fn(),
      },
      voice: createVoiceConfigMock(),
      machineAccessory: <button type="button">Machine</button>,
      footerStart: (
        <>
          <ComposerControl name="Fast mode">
            <button type="button">Fast mode</button>
          </ComposerControl>
          <ComposerControl name="Model" shrinkable>
            <button type="button">Model</button>
          </ComposerControl>
        </>
      ),
      submitAccessory: (
        <>
          <ComposerControl name="Dev servers">
            <button type="button">Dev servers</button>
          </ComposerControl>
          <ComposerControl name="Permissions">
            <button type="button">Permissions</button>
          </ComposerControl>
        </>
      ),
    };

    try {
      const store = createStore();
      store.set(interfaceDetailPreferenceAtom, "detailed");
      renderWithProviders(
        <PromptBoxInternal {...createPromptBoxProps(toolbarProps)} />,
        { router: true, store },
      );
      act(() => resize.triggerObserved());

      const actionRow = document.querySelector("[data-promptbox-action-row]");
      expect(actionRow?.classList.contains("flex-wrap")).toBe(false);
      expect(
        screen.getByRole("button", { name: "Prompt actions" }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Fast mode" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Model" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Machine" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Dev servers" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Permissions" })).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Start voice input" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "More composer controls" }),
      ).toBeTruthy();
      expect(
        actionRow?.querySelector("[data-promptbox-submit-action]"),
      ).toBeTruthy();

      rowWidth = 210;
      act(() => resize.triggerObserved());

      expect(actionRow?.classList.contains("flex-wrap")).toBe(false);
      expect(
        screen.getByRole("button", { name: "Prompt actions" }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Model" })).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "More composer controls" }),
      ).toBeTruthy();
      expect(
        actionRow?.querySelector("[data-promptbox-submit-action]"),
      ).toBeTruthy();

      for (const name of [
        "Fast mode",
        "Machine",
        "Dev servers",
        "Permissions",
        "Start voice input",
      ]) {
        expect(screen.queryByRole("button", { name })).toBeNull();
      }

      fireEvent.click(
        screen.getByRole("button", { name: "More composer controls" }),
      );

      for (const name of [
        "Fast mode",
        "Machine",
        "Dev servers",
        "Permissions",
        "Start voice input",
      ]) {
        expect(
          screen.getByRole("button", { name }).closest('[role="dialog"]'),
        ).toBeTruthy();
      }

      fireEvent.keyDown(document, { key: "Escape" });

      rowWidth = 500;
      act(() => resize.triggerObserved());

      for (const name of [
        "Fast mode",
        "Machine",
        "Dev servers",
        "Permissions",
        "Start voice input",
      ]) {
        expect(screen.getByRole("button", { name })).toBeTruthy();
      }
    } finally {
      resize.restore();
      restoreWidths();
      localStorage.removeItem("omnyo.composer.layout");
      localStorage.removeItem("omnyo.interfaceDetail");
    }
  });

  it("dismisses More when a folded Voice control starts recording", async () => {
    const resize = installControlledResizeObserver();

    const restore = installToolbarWidthMocks(
      () => 150,
      { Add: 28, Model: 80, Voice: 28, More: 28, Send: 32 },
      () => 0,
    );

    const start = vi.fn();
    const voice = createVoiceConfigMock({ start });

    const props = createPromptBoxProps({
      value: "A draft",
      footerStart: (
        <ComposerControl name="Model">
          <button type="button">Model</button>
        </ComposerControl>
      ),
      voice,
    });

    try {
      const view = renderWithProviders(<PromptBoxInternal {...props} />, {
        router: true,
      });

      act(() => resize.triggerObserved());
      fireEvent.click(
        screen.getByRole("button", { name: "More composer controls" }),
      );
      const mic = screen.getByRole("button", { name: "Start voice input" });
      expect(mic.closest('[role="dialog"]')).toBeTruthy();
      fireEvent.click(mic);
      expect(start).toHaveBeenCalledOnce();
      view.rerender(
        <PromptBoxInternal
          {...props}
          voice={{ ...voice, state: "recording" }}
        />,
      );
      expect(
        screen.queryByRole("dialog", { name: "Composer controls" }),
      ).toBeNull();
      expect(
        await screen.findByRole("button", { name: "Cancel recording" }),
      ).toBeTruthy();
    } finally {
      resize.restore();
      restore();
    }
  });

  it("reserves split-send chevron width so typing the first character does not jump the toolbar", () => {
    let hasInput = false;
    const resize = installControlledResizeObserver();

    const restoreWidths = installToolbarWidthMocks(
      () => 256,
      {
        Add: 28,
        Model: 80,
        Permissions: 28,
        Voice: 28,
        More: 28,
        Send: 32,
      },
      () => (hasInput ? 24 : 0),
    );

    const toolbarProps = {
      attachments: {
        items: [],
        pendingUploads: [],
        isAttaching: false,
        onAttachFiles: vi.fn(),
      },
      voice: createVoiceConfigMock(),
      submission: {
        onModifierSubmit: vi.fn(),
        showModifierSubmitAction: true,
      },
      footerStart: (
        <ComposerControl name="Model" shrinkable>
          <button type="button">Model</button>
        </ComposerControl>
      ),
      submitAccessory: (
        <ComposerControl name="Permissions">
          <button type="button">Permissions</button>
        </ComposerControl>
      ),
    };

    try {
      const store = createStore();
      store.set(interfaceDetailPreferenceAtom, "detailed");

      const rendered = renderWithProviders(
        <PromptBoxInternal {...createPromptBoxProps(toolbarProps)} />,
        { router: true, store },
      );

      act(() => resize.triggerObserved());

      expect(screen.queryByRole("button", { name: "Permissions" })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Start voice input" }),
      ).toBeTruthy();

      hasInput = true;
      rendered.rerender(
        <PromptBoxInternal
          {...createPromptBoxProps({
            ...toolbarProps,
            value: "Hello",
          })}
        />,
      );
      act(() => resize.triggerObserved());

      expect(screen.queryByRole("button", { name: "Permissions" })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Start voice input" }),
      ).toBeTruthy();
    } finally {
      resize.restore();
      restoreWidths();
      localStorage.removeItem("omnyo.composer.layout");
      localStorage.removeItem("omnyo.interfaceDetail");
    }
  });

  it("constrains promptbox grid and editor scroll container against horizontal overflow", () => {
    renderPromptBox("");

    const layout = document.querySelector("[data-promptbox-layout]");

    const editorScroll = document.querySelector(
      "[data-promptbox-editor-scroll]",
    );

    const editorContent = document.querySelector(
      "[data-promptbox-editor-content]",
    );

    expect(layout?.classList.contains("grid-cols-[minmax(0,1fr)]")).toBe(true);
    expect(layout?.classList.contains("min-w-0")).toBe(true);
    expect(editorScroll?.classList.contains("grid-cols-[minmax(0,1fr)]")).toBe(
      true,
    );
    expect(editorScroll?.classList.contains("overflow-x-hidden")).toBe(true);
    expect(editorContent?.classList.contains("min-w-0")).toBe(true);
  });

  it("keeps the custom caret reveal for composer-handled text pastes", async () => {
    const { changes, promptBoxRef } = renderPromptBox("");

    await focusPromptEnd(promptBoxRef);
    await act(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );

    const scrollContainer = document.querySelector(
      "[data-promptbox-editor-scroll]",
    );

    if (!(scrollContainer instanceof HTMLElement)) {
      throw new Error("Prompt editor scroll container was not rendered");
    }

    const scrollRectSpy = mockScrollableEditor(scrollContainer);

    const coordsAtPosSpy = vi
      .spyOn(EditorView.prototype, "coordsAtPos")
      .mockReturnValue({
        left: 0,
        right: 0,
        top: 120,
        bottom: 136,
      });

    try {
      pastePlainText("first line\nsecond line");

      await waitFor(() =>
        expect(latestValue(changes)).toBe("first line\nsecond line"),
      );
      await act(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          ),
      );

      expect(coordsAtPosSpy).toHaveBeenCalled();
    } finally {
      coordsAtPosSpy.mockRestore();
      scrollRectSpy.mockRestore();
    }
  });

  function createReplyHarness() {
    const { queryClient } = createQueryClientTestHarness();
    const threadId = "thr_question";
    const environmentId = "env_question";
    const projectId = "proj_question";
    const providerId = "codex";

    const other = makeThreadListEntry({
      id: "thr_other",
      projectId,
      title: "Release planning",
    });

    queryClient.setQueryData(threadQueryKey(threadId), {
      id: threadId,
      projectId,
      environmentId,
      providerId,
    });
    queryClient.setQueryData(systemProvidersQueryKey({ environmentId }), [
      { id: providerId, composerActions: [{ kind: "skills", trigger: "/" }] },
    ]);
    queryClient.setQueryData(
      projectCommandCatalogQueryKey(projectId, providerId, environmentId, null),
      {
        commands: [
          {
            name: "safe-cleanup",
            source: "skill",
            origin: "project",
            description: null,
            argumentHint: null,
          },
        ],
      },
    );
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarBootstrapResponse({
        projects: [
          makeProjectWithThreadsResponse({ id: projectId, threads: [other] }),
        ],
      }),
    );

    return { queryClient, threadId };
  }

  it("offers the same skills and chat references to room message pickers", async () => {
    const { queryClient, threadId } = createReplyHarness();
    const onResults = vi.fn();

    function Picker({ token }: { token: string }) {
      return (
        <MemoryRouter
          initialEntries={["/projects/proj_question/threads/" + threadId]}
        >
          <ChatSuggestions
            token={token}
            onResults={onResults}
            anchor={createRef()}
            onInsert={vi.fn()}
          />
        </MemoryRouter>
      );
    }

    const view = render(<Picker token="/safe" />, { queryClient });
    await waitFor(() =>
      expect(onResults).toHaveBeenCalledWith({
        token: "/safe",
        items: [
          expect.objectContaining({ kind: "skill", token: "/safe-cleanup" }),
        ],
      }),
    );
    view.rerender(<Picker token="@Release" />);
    await waitFor(() =>
      expect(onResults).toHaveBeenCalledWith({
        token: "@Release",
        items: [
          expect.objectContaining({
            kind: "thread",
            token: "@thread:thr_other",
          }),
        ],
      }),
    );
  });

  async function renderAnswer() {
    const { queryClient, threadId } = createReplyHarness();
    const submit = vi.fn();

    const save = vi.fn(
      async () =>
        "![screen.png](</storage/answer-images/12345678-1234-1234-1234-123456789012-screen.png>)",
    );

    render(
      <ThreadQuestionFormHost threadId={threadId}>
        <QuestionForm
          questions={[
            {
              id: "answer",
              shortLabel: "Cleanup",
              prompt: "Which action?",
              multiSelect: false,
              allowFreeText: true,
              options: [],
            },
          ]}
          disabled={false}
          cancelDisabled={false}
          onSubmit={submit}
          onCancel={() => {}}
          saveNoteImage={save}
        />
      </ThreadQuestionFormHost>,
      { queryClient, router: true },
    );

    const editor = (await screen.findByRole(
      "textbox",
      { name: "Cleanup answer" },
      { timeout: 10000 },
    )) as TiptapEditorHTMLElement;

    return { editor, submit, save };
  }

  function registerSkillSearch() {
    function Find({ initialSkillQuery }: { initialSkillQuery?: string }) {
      const composer = useComposer();

      return (
        <button
          type="button"
          onClick={() => {
            composer.insert("/safe-cleanup ");
            composer.experimental_closePopup();
          }}
        >
          Insert {initialSkillQuery}
        </button>
      );
    }

    setPluginSlotRegistrations(
      "skill-discovery",
      pluginRegistrationSet([
        {
          id: "curated-skills",
          experimental_popups: [
            { id: "find-skills", label: "Find skills", component: Find },
          ],
        },
      ]),
    );
  }

  it("opens Find skills for a room message and inserts only into that message", async () => {
    registerSkillSearch();
    const { queryClient, threadId } = createReplyHarness();
    const onChange = vi.fn();
    const results = vi.fn();
    render(
      <MemoryRouter
        initialEntries={["/projects/proj_question/threads/" + threadId]}
      >
        <VoiceInputTextarea
          value="please run /safe"
          onValueChange={onChange}
          chatSuggestions={{ token: "/safe", onResults: results }}
        />
      </MemoryRouter>,
      { queryClient },
    );

    await waitFor(
      () =>
        expect(results).toHaveBeenCalledWith(
          expect.objectContaining({
            token: "/safe",
            findSkills: expect.any(Function),
          }),
        ),
      { timeout: 10000 },
    );
    act(() => results.mock.calls.at(-1)?.[0].findSkills());
    fireEvent.click(await screen.findByRole("button", { name: "Insert safe" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(
      "please run /safe-cleanup ",
    );
    expect(screen.queryByRole("button", { name: "Insert safe" })).toBeNull();
  });

  it("targets Find skills at the answer and carries the search query", async () => {
    registerSkillSearch();
    const { editor, submit } = await renderAnswer();
    act(() => {
      editor.focus();
      editor.editor?.commands.insertContent("please run /safe");
    });
    fireEvent.click(await screen.findByRole("button", { name: "Find skills" }));
    fireEvent.click(await screen.findByRole("button", { name: "Insert safe" }));
    await waitFor(() =>
      expect(editor.textContent).toContain("please run /safe-cleanup"),
    );
    expect(submit).not.toHaveBeenCalled();
  });

  it("composes an answer with a provider skill, chat link and removable thread image", async () => {
    const { editor, submit, save } = await renderAnswer();
    act(() => {
      editor.focus();
      editor.editor?.commands.insertContent("please run /safe");
    });
    await screen.findByRole("option", { name: /safe-cleanup/ });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(submit).not.toHaveBeenCalled();
    await nextAnimationFrame();
    act(() => {
      editor.editor?.commands.insertContent("@Release");
    });
    fireEvent.click(
      await screen.findByRole("option", { name: /Release planning/ }),
    );
    await nextAnimationFrame();
    expect(editor.querySelectorAll("[data-prompt-mention]")).toHaveLength(2);
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(submit).not.toHaveBeenCalled();
    const file = new File(["photo"], "screen.png", { type: "image/png" });
    pasteClipboard({ files: [file] });
    fireEvent.click(await screen.findByRole("button", { name: "Remove Img1" }));
    expect(screen.queryByRole("button", { name: "Remove Img1" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Attach files"), {
      target: { files: [file] },
    });
    await screen.findByRole("button", { name: "Remove Img1" });
    expect(save).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit).toHaveBeenCalledWith({
      answer: {
        selected: [],
        freeText: expect.stringMatching(
          /please run \/safe-cleanup\s+@thread:thr_other\s+!\[screen.png\]/u,
        ),
      },
    });
  });

  it("keeps local images inline in the reduced plugin composer through paste, undo and the file picker", async () => {
    const onSubmit = vi.fn();
    const changes: ExperimentalImageComposerDraft[] = [];

    function ControlledEditor() {
      const [value, setValue] = useState<ExperimentalImageComposerDraft>({
        text: "Look",
        mentions: [],
        images: [],
      });

      useEffect(() => {
        changes.push(value);
      }, [value]);

      return (
        <PluginImageComposer
          value={value}
          onChange={setValue}
          onSubmit={onSubmit}
          submitTitle="Send changes"
          placeholder="What should change?"
          controls={<button type="button">Model</button>}
        />
      );
    }

    const original = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:local-test");
    URL.revokeObjectURL = vi.fn();

    try {
      const ui = render(
        <MemoryRouter>
          <ControlledEditor />
        </MemoryRouter>,
      );

      await waitForPromptFocus();
      const image = new File(["image"], "photo.png", { type: "image/png" });
      pasteClipboard({ files: [image] });
      await waitFor(() => expect(changes.at(-1)?.text).toBe("Look [Img1]"));
      expect(changes.at(-1)?.images[0]?.source).toBe(image);
      expect(changes.at(-1)?.mentions[0]?.resource).toMatchObject({
        kind: "attachment",
        label: "Img1",
        path: changes.at(-1)?.images[0]?.path,
      });
      expect(
        screen.queryByRole("button", { name: "Start voice input" }),
      ).toBeNull();
      pressUndo();
      await waitFor(() => expect(changes.at(-1)?.images).toHaveLength(0));
      pressUndo({ redo: true });
      await waitFor(() =>
        expect(changes.at(-1)?.images[0]?.source).toBe(image),
      );
      const input = screen.getByLabelText("Attach files");
      const open = vi.spyOn(input, "click");
      fireEvent.click(screen.getByRole("button", { name: "Add screenshots" }));
      expect(open).toHaveBeenCalledOnce();
      fireEvent.change(input, { target: { files: [image] } });
      await waitFor(() => expect(changes.at(-1)?.images).toHaveLength(2));
      fireEvent.click(screen.getByRole("button", { name: "Remove Img1" }));
      await waitFor(() => expect(changes.at(-1)?.images).toHaveLength(1));
      expect(changes.at(-1)?.text).not.toContain("[Img1]");
      fireEvent.click(screen.getByRole("button", { name: "Send changes" }));
      expect(onSubmit).toHaveBeenCalledOnce();
      ui.unmount();
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:local-test");
    } finally {
      URL.createObjectURL = original;
      URL.revokeObjectURL = revoke;
    }
  });

  it("pastes clipboard text and attaches the clipboard image", async () => {
    const onAttachFiles = vi.fn().mockResolvedValue([]);

    const { changes, promptBoxRef } = renderPromptBox("Before ", {
      onAttachFiles,
    });

    const image = new File(["image"], "photo.png", { type: "image/png" });

    await focusPromptEnd(promptBoxRef);
    pasteClipboard({ files: [image], plainText: "A photo" });

    await waitFor(() => expect(latestValue(changes)).toBe("Before A photo"));
    expect(onAttachFiles).toHaveBeenCalledWith([image]);
  });

  it("attaches pasted text of 5,000 characters as a file and keeps the draft", async () => {
    const onAttachFiles = vi.fn().mockResolvedValue([]);

    const { changes, promptBoxRef } = renderPromptBox("Before ", {
      onAttachFiles,
    });

    const text = `${"log line\r\n".repeat(499)}\t    tail\n`;
    expect(text).toHaveLength(5_000);

    await focusPromptEnd(promptBoxRef);
    pastePlainText(text);

    await waitFor(() => expect(onAttachFiles).toHaveBeenCalledTimes(1));
    const [file] = onAttachFiles.mock.calls[0]![0] as File[];
    expect(file!.name).toBe("Pasted text.txt");
    expect(await file!.text()).toBe(text);
    expect(latestValue(changes) ?? "Before ").toBe("Before ");
  });

  it("undoes and redoes a pasted file without uploading it again", async () => {
    const upload = vi.fn(async (files: File[]) => uploadedAs(files));
    const { attachmentPaths, promptBoxRef } = renderPromptBox("", { upload });
    const image = new File(["image"], "photo.png", { type: "image/png" });

    await focusPromptEnd(promptBoxRef);
    pasteClipboard({ files: [image] });
    await waitFor(() =>
      expect(attachmentPaths()).toEqual(["uploads/photo.png"]),
    );

    pressUndo();
    await waitFor(() => expect(attachmentPaths()).toEqual([]));
    pressUndo({ redo: true });
    await waitFor(() =>
      expect(attachmentPaths()).toEqual(["uploads/photo.png"]),
    );
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("undoes a large paste into its text, then to before the paste", async () => {
    const upload = vi.fn(async (files: File[]) => uploadedAs(files));

    const { attachmentPaths, changes, promptBoxRef } = renderPromptBox(
      "Before ",
      { upload },
    );

    const text = "log line\n".repeat(600).trimEnd();

    await focusPromptEnd(promptBoxRef);
    pastePlainText(text);
    await waitFor(() =>
      expect(attachmentPaths()).toEqual(["uploads/Pasted text.txt"]),
    );
    expect(latestValue(changes) ?? "Before ").toBe("Before ");

    pressUndo();
    await waitFor(() => expect(latestValue(changes)).toBe(`Before ${text}`));
    expect(attachmentPaths()).toEqual([]);

    pressUndo();
    await waitFor(() => expect(latestValue(changes)).toBe("Before "));
    expect(attachmentPaths()).toEqual([]);

    pressUndo({ redo: true });
    await waitFor(() => expect(latestValue(changes)).toBe(`Before ${text}`));
    pressUndo({ redo: true });
    await waitFor(() => expect(latestValue(changes)).toBe("Before "));
    expect(attachmentPaths()).toEqual(["uploads/Pasted text.txt"]);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("restores a removed attachment to its original position", async () => {
    const { attachmentPaths, promptBoxRef } = renderPromptBox("", {
      upload: async (files) => uploadedAs(files),
      initialAttachments: uploadedAs([
        new File(["a"], "a.txt"),
        new File(["b"], "b.txt"),
        new File(["c"], "c.txt"),
      ]),
    });

    await focusPromptEnd(promptBoxRef);
    fireEvent.click(screen.getByRole("button", { name: "Remove b.txt" }));
    await waitFor(() =>
      expect(attachmentPaths()).toEqual(["uploads/a.txt", "uploads/c.txt"]),
    );

    pressUndo();
    await waitFor(() =>
      expect(attachmentPaths()).toEqual([
        "uploads/a.txt",
        "uploads/b.txt",
        "uploads/c.txt",
      ]),
    );
  });

  it("keeps a file undone during its upload out of the draft until redo", async () => {
    const pending = createDeferredPromise<PromptDraftAttachment[]>();

    const { attachmentPaths, promptBoxRef } = renderPromptBox("", {
      upload: () => pending.promise,
    });

    const file = new File(["log"], "server.log");

    await focusPromptEnd(promptBoxRef);
    pasteClipboard({ files: [file] });
    pressUndo();
    await act(async () => pending.resolve(uploadedAs([file])));
    await waitFor(() => expect(attachmentPaths()).toEqual([]));

    pressUndo({ redo: true });
    await waitFor(() =>
      expect(attachmentPaths()).toEqual(["uploads/server.log"]),
    );
  });

  it("names pasted text after the attached and uploading pastes", async () => {
    const onAttachFiles = vi.fn().mockResolvedValue([]);

    const { promptBoxRef } = renderPromptBox("", {
      props: {
        attachments: {
          onAttachFiles,
          items: [
            {
              type: "localFile",
              path: "Pasted-text-1.txt",
              name: "Pasted text.txt",
            },
          ],
          pendingUploads: [
            { id: "upload", file: new File(["x"], "Pasted text 2.txt") },
          ],
        },
      },
    });

    await focusPromptEnd(promptBoxRef);
    pastePlainText("x".repeat(5_000));

    await waitFor(() => expect(onAttachFiles).toHaveBeenCalledTimes(1));
    const [file] = onAttachFiles.mock.calls[0]![0] as File[];
    expect(file!.name).toBe("Pasted text 3.txt");
  });

  it("gives every attached file a name unique within the draft", async () => {
    const onAttachFiles = vi.fn().mockResolvedValue([]);

    const { promptBoxRef } = renderPromptBox("", {
      props: {
        attachments: {
          onAttachFiles,
          items: [
            { type: "localFile", path: "notes-1.txt", name: "notes.txt" },
          ],
        },
      },
    });

    await focusPromptEnd(promptBoxRef);
    pasteClipboard({
      files: [
        new File(["a"], "notes.txt", { type: "text/plain" }),
        new File(["b"], "notes.txt", { type: "text/plain" }),
        new File(["c"], "README", { type: "text/plain" }),
      ],
    });

    await waitFor(() => expect(onAttachFiles).toHaveBeenCalledTimes(1));
    const files = onAttachFiles.mock.calls[0]![0] as File[];
    expect(files.map((file) => file.name)).toEqual([
      "notes 2.txt",
      "notes 3.txt",
      "README",
    ]);
    expect(await files[1]!.text()).toBe("b");
  });

  it.each([
    ["shorter pasted text", "x".repeat(4_999), []],
    [
      "large pasted text beside a clipboard image",
      "x".repeat(5_000),
      [new File(["image"], "sheet.png", { type: "image/png" })],
    ],
  ])("keeps %s inline", async (_label, text, files) => {
    const onAttachFiles = vi.fn().mockResolvedValue([]);

    const { changes, promptBoxRef } = renderPromptBox("Before ", {
      onAttachFiles,
    });

    await focusPromptEnd(promptBoxRef);
    pasteClipboard({ files, plainText: text });

    await waitFor(() => expect(latestValue(changes)).toBe(`Before ${text}`));
    expect(onAttachFiles.mock.calls).toEqual(files.length ? [[files]] : []);
  });

  it.each(["available", "unavailable", "removed editor"])(
    "preserves marked HTML text while the image is %s",
    async (state) => {
      const onAttachFiles = vi.fn().mockResolvedValue([]);
      let resolveImage: (response: Response) => void = () => {};

      const fetchImage = vi.fn().mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            resolveImage = resolve;
          }),
      );

      const originalFetch = globalThis.fetch;
      globalThis.fetch = fetchImage;

      try {
        const { changes, promptBoxRef, view } = renderPromptBox("Before ", {
          onAttachFiles,
        });

        await focusPromptEnd(promptBoxRef);

        const imageUrl = new URL("/attachments/photo.png", window.location.href)
          .href;

        pasteClipboard({
          plainText: 'A <photo> & "caption"\nNext',
          html: buildMessageClipboardHtml(
            'A <photo> & "caption"\nNext',
            imageUrl,
          ),
        });
        await waitFor(() =>
          expect(latestValue(changes)).toBe(
            'Before A <photo> & "caption"\nNext',
          ),
        );
        expect(fetchImage).toHaveBeenCalledOnce();

        if (state === "removed editor") view.unmount();
        await act(async () => {
          resolveImage(
            new Response(
              state === "unavailable"
                ? "Not found"
                : new Uint8Array([137, 80, 78, 71]),
              {
                status: state === "unavailable" ? 404 : 200,
                headers: {
                  "content-type":
                    state === "unavailable" ? "text/plain" : "image/png",
                },
              },
            ),
          );
        });

        if (state === "available") {
          await waitFor(() =>
            expect(onAttachFiles).toHaveBeenCalledWith([
              expect.objectContaining({
                name: "photo.png",
                type: "image/png",
                size: 4,
              }),
            ]),
          );
        } else {
          expect(onAttachFiles).not.toHaveBeenCalled();
        }
      } finally {
        globalThis.fetch = originalFetch;
      }
    },
  );

  it.each([
    {
      label: "drops the quote from part of a quoted line",
      selection: { from: 1, to: 6 },
      copiedText: "ello ",
      value: "> hello world\n\nafterello ",
      blockquotes: 1,
    },
    {
      label: "keeps the quote on a whole quoted line",
      selection: { from: 0, to: 11 },
      copiedText: "> hello world",
      value: "> hello world\n\nafter\n> hello world",
      blockquotes: 2,
    },
  ])(
    "$label when copying and pasting",
    async ({ selection, copiedText, value, blockquotes }) => {
      const { changes, promptBoxRef } = renderPromptBox(
        "> hello world\n\nafter",
      );

      await focusPromptEnd(promptBoxRef);

      const editor = (getPromptEditorElement() as TiptapEditorHTMLElement)
        .editor;

      if (!editor) {
        throw new Error("Prompt editor was not mounted");
      }

      const quoteTextStart = 2;
      act(() => {
        editor.view.dispatch(
          editor.state.tr.setSelection(
            TextSelection.create(
              editor.state.doc,
              quoteTextStart + selection.from,
              quoteTextStart + selection.to,
            ),
          ),
        );
      });
      const copied = new Map<string, string>();
      fireEvent.copy(getPromptEditorElement(), {
        clipboardData: {
          clearData: () => copied.clear(),
          setData: (type: string, data: string) => copied.set(type, data),
        },
      });
      expect(copied.get("text/plain")).toBe(copiedText);

      await focusPromptEnd(promptBoxRef);
      pasteClipboard({
        html: copied.get("text/html") ?? "",
        plainText: copied.get("text/plain") ?? "",
      });

      await waitFor(() => expect(latestValue(changes)).toBe(value));
      expect(
        getPromptEditorElement().querySelectorAll("blockquote"),
      ).toHaveLength(blockquotes);
    },
  );

  it("inserts a dropped sidebar thread as a serialized mention pill", async () => {
    const { changes, promptBoxRef } = renderPromptBox("Review ");
    await focusPromptEnd(promptBoxRef);
    const editorElement = getPromptEditorElement();
    const previous = document.elementsFromPoint;
    document.elementsFromPoint = () => [editorElement];

    const position = vi
      .spyOn(EditorView.prototype, "posAtCoords")
      .mockReturnValue(null);

    try {
      const target = resolveThreadMentionDropTarget(100, 100, {
        threadId: "thr_dropped",
        label: "Dropped thread",
      });

      expect(target).not.toBeNull();
      act(() => target?.drop());
      await waitFor(() =>
        expect(latestValue(changes)).toBe("Review @thread:thr_dropped "),
      );
      expect(latestChange(changes)?.mentions[0]?.resource).toEqual({
        kind: "thread",
        threadId: "thr_dropped",
        label: "Dropped thread",
      });
      expect(editorElement.textContent).toContain("Dropped thread");
    } finally {
      document.elementsFromPoint = previous;
      position.mockRestore();
    }
  });

  it("keeps list markers attached to their item text when pasting mentioned list html", async () => {
    const { changes, promptBoxRef } = renderPromptBox("");

    const resource = {
      kind: "thread" as const,
      threadId: "thr_office",
      label: "Agent office visualization",
    };

    const serializedText = serializedTextForPromptMentionResource(resource);
    const pill = document.createElement("span");

    for (const [name, value] of Object.entries(
      promptMentionClipboardDataAttributes({ resource, serializedText }),
    )) {
      pill.setAttribute(name, value);
    }

    pill.textContent = resource.label;

    await focusPromptEnd(promptBoxRef);
    pasteClipboard({
      html: `<p>Findings:</p><ul><li><p>Reproduced on ${pill.outerHTML} today</p></li><li><p>Second finding</p></li></ul>`,
      plainText:
        "Findings:\n\nReproduced on Agent office visualization today\nSecond finding",
    });

    await waitFor(() =>
      expect(latestValue(changes)).toBe(
        `Findings:\n- Reproduced on ${serializedText} today\n- Second finding`,
      ),
    );
    const mention = latestChange(changes)?.mentions.at(0);
    expect(latestValue(changes)?.slice(mention?.start, mention?.end)).toBe(
      serializedText,
    );
  });

  it("keeps multiple pasted plugin references as distinct pills", async () => {
    const { changes, promptBoxRef } = renderPromptBox("");

    const reference = (id: string, label: string) => {
      const resource = {
        kind: "plugin" as const,
        pluginId: "plugin-api-docs",
        icon: null,
        itemId: `surface:${id}`,
        label,
      };

      const serializedText = serializedTextForPromptMentionResource(resource);
      const pill = document.createElement("span");

      for (const [name, value] of Object.entries(
        promptMentionClipboardDataAttributes({ resource, serializedText }),
      )) {
        pill.setAttribute(name, value);
      }

      pill.textContent = serializedText;

      return {
        text: `Build a plugin capability like ${serializedText} using Omnyo's Plugin Guide. `,
        html: `Build a plugin capability like ${pill.outerHTML} using Omnyo's Plugin Guide. `,
      };
    };

    await focusPromptEnd(promptBoxRef);
    const actions = reference("composer-actions", "Inline actions");
    pasteClipboard({ html: actions.html, plainText: actions.text });
    await waitFor(() =>
      expect(latestChange(changes)?.mentions).toHaveLength(1),
    );

    const panels = reference("thread-panel", "Thread side-panel tabs");
    pasteClipboard({ html: panels.html, plainText: panels.text });

    await waitFor(() =>
      expect(latestChange(changes)?.mentions).toHaveLength(2),
    );
    expect(
      latestChange(changes)?.mentions.map((mention) => mention.resource),
    ).toEqual([
      expect.objectContaining({ itemId: "surface:composer-actions" }),
      expect.objectContaining({ itemId: "surface:thread-panel" }),
    ]);
    expect(
      getPromptEditorElement().querySelectorAll(".prompt-mention-pill"),
    ).toHaveLength(2);
    expect(latestValue(changes)).toBe(
      "Build a plugin capability like @Inline actions using Omnyo's Plugin Guide. " +
        "Build a plugin capability like @Thread side-panel tabs using Omnyo's Plugin Guide. ",
    );
  });

  it("opens the file picker from the prompt actions menu", async () => {
    const onAttachFiles = vi.fn();
    renderBox({
      attachments: { onAttachFiles },
      promptActions,
    });

    const attachmentInput = document.querySelector('input[type="file"]');

    if (!(attachmentInput instanceof HTMLInputElement)) {
      throw new Error("Attachment input was not rendered");
    }

    const clickFileInput = vi
      .spyOn(attachmentInput, "click")
      .mockImplementation(() => {});

    await selectPromptAction("Attach files");

    expect(clickFileInput).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(screen.queryByRole("menu", { name: "Prompt actions" })).toBeNull(),
    );
  });

  it("inserts the skills trigger with no trailing space", async () => {
    const { changes, onCommandQueryChange } = renderPromptBox("");

    await selectPromptAction("Skills");

    await waitFor(() => expect(latestValue(changes)).toBe("/"));
    await waitFor(() =>
      expect(document.activeElement).toBe(getPromptEditorElement()),
    );
    expect(onCommandQueryChange).toHaveBeenCalledWith("", "/");
  });

  it.each([
    ["Help", "Help /"],
    ["Read docs/", "Read docs/ /"],
    ["Help (", "Help (/"],
    ["Help ", "Help /"],
  ])(
    "opens Skills after %j without changing the existing text",
    async (draft, expected) => {
      const { changes, promptBoxRef } = renderPromptBox(draft, {
        commandSuggestions: [
          createCommandSuggestion("review", { source: "skill" }),
        ],
      });

      await focusPromptEnd(promptBoxRef);
      await selectPromptAction("Skills");
      expect(latestValue(changes)).toBe(expected);
      await selectCommandSuggestion("review");
      await waitFor(() =>
        expect(latestValue(changes)).toBe(expected + "review "),
      );
      expect(latestChange(changes)?.mentions).toEqual([
        createCommandMention("review", {
          start: expected.length - 1,
          source: "skill",
        }),
      ]);
    },
  );

  it("reopens a dismissed skill query without inserting a second trigger", async () => {
    const { changes, promptBoxRef } = renderPromptBox("Help /re", {
      commandSuggestions: [
        createCommandSuggestion("review", { source: "skill" }),
      ],
    });

    await focusPromptEnd(promptBoxRef);
    await screen.findByRole("option", { name: "review" });
    fireEvent.keyDown(getPromptEditorElement(), { key: "Escape" });
    expect(screen.queryByRole("option", { name: "review" })).toBeNull();
    await selectPromptAction("Skills");
    await selectCommandSuggestion("review");
    await waitFor(() => expect(latestValue(changes)).toBe("Help /review "));
  });

  it("does not duplicate the skills trigger when it is already active", async () => {
    const { changes } = renderPromptBox("/");

    await selectPromptAction("Skills");

    expect(changes).toHaveLength(0);
  });

  it("enters Goal mode from the actions menu", async () => {
    const { changes, promptBoxRef } = renderPromptBox("");

    await focusPromptEnd(promptBoxRef);
    await selectPromptAction("Goal");

    await waitFor(() => expect(latestValue(changes)).toBe("/goal "));
    await waitFor(() =>
      expect(document.querySelector('[data-icon="Target"]')).not.toBeNull(),
    );
    expect(latestChange(changes)?.mentions).toEqual([
      createCommandMention("goal"),
    ]);
  });

  it("starts the draft with the automation prompt", async () => {
    const { changes, promptBoxRef } = renderPromptBox("");

    await focusPromptEnd(promptBoxRef);
    await selectPromptAction("Automation");

    await waitFor(() =>
      expect(latestValue(changes)).toBe("Create a new Omnyo automation to "),
    );
    expect(latestChange(changes)?.mentions).toEqual([]);
  });

  it("puts plan before existing text and keeps later pills on their text", async () => {
    const project = {
      kind: "project",
      projectId: "proj_1",
      label: "Omnyo",
    } as const;

    const { changes, promptBoxRef } = renderPromptBox("fix @omnyo", {
      initialMentionRanges: [{ start: 4, end: 10, resource: project }],
    });

    await focusPromptEnd(promptBoxRef);
    await selectPromptAction("Plan");

    await waitFor(() => expect(latestValue(changes)).toBe("/plan fix @omnyo"));
    expect(latestChange(changes)?.mentions).toEqual([
      createCommandMention("plan"),
      {
        start: "/plan fix ".length,
        end: "/plan fix @omnyo".length,
        resource: project,
      },
    ]);
  });

  it("replaces a leading command with the plugin prompt once", async () => {
    const { changes, promptBoxRef } = renderPromptBox("");

    await focusPromptEnd(promptBoxRef);
    await selectPromptAction("Plan");
    await waitFor(() => expect(latestValue(changes)).toBe("/plan "));
    await waitForPromptFocus();
    await act(async () => {
      promptBoxRef.current?.insertTextAtCursor("wraps CI");
    });
    await waitFor(() => expect(latestValue(changes)).toBe("/plan wraps CI"));

    await selectPromptAction("Plugin");
    await waitFor(() =>
      expect(latestValue(changes)).toBe(
        "Create a new Omnyo plugin that wraps CI",
      ),
    );
    expect(latestChange(changes)?.mentions).toEqual([]);

    await selectPromptAction("Plugin");

    expect(latestValue(changes)).toBe(
      "Create a new Omnyo plugin that wraps CI",
    );
  });

  it("pastes prompt action command tokens as plan and goal pills", async () => {
    const { changes, promptBoxRef } = renderPromptBox("");
    const text = "/plan inspect first\n/goal finish the change";

    await focusPromptEnd(promptBoxRef);
    pastePlainText(text);

    await waitFor(() => expect(latestValue(changes)).toBe(text));
    expect(latestChange(changes)?.mentions).toEqual([
      createCommandMention("plan"),
      createCommandMention("goal", { start: "/plan inspect first\n".length }),
    ]);
  });

  it("selects a slash typeahead command as a command pill", async () => {
    const { changes, promptBoxRef } = renderPromptBox("/re", {
      commandSuggestions: [createCommandSuggestion("review")],
    });

    await focusPromptEnd(promptBoxRef);
    await selectCommandSuggestion("review");

    await waitFor(() => expect(latestValue(changes)).toBe("/review "));
    expect(latestChange(changes)?.mentions).toEqual([
      createCommandMention("review"),
    ]);
  });

  it("keeps typed content when another command replaces the leading one", async () => {
    const { changes, promptBoxRef } = renderPromptBox("");

    await focusPromptEnd(promptBoxRef);
    await selectPromptAction("Plan");
    await waitFor(() => expect(latestValue(changes)).toBe("/plan "));
    await waitForPromptFocus();

    await act(async () => {
      promptBoxRef.current?.insertTextAtCursor("clean up");
    });
    await waitFor(() => expect(latestValue(changes)).toBe("/plan clean up"));

    await selectPromptAction("Goal");

    await waitFor(() => expect(latestValue(changes)).toBe("/goal clean up"));
    expect(latestChange(changes)?.mentions).toEqual([
      createCommandMention("goal"),
    ]);
  });
});

describe("PromptBoxInternal command typeahead submit", () => {
  const compactSuggestion = createCommandSuggestion("compact", {
    origin: "builtin",
    description: "Compact context",
  });

  const userSkillSuggestion = createCommandSuggestion("review", {
    source: "skill",
    description: "Review a PR",
  });

  function renderCommandPromptBox(
    suggestion: ProviderCommandSuggestion,
    resolver?: TypeaheadConfig["command"]["resolver"],
  ) {
    const onSubmit = vi.fn();
    const changes: PromptChange[] = [];
    const promptBoxRef = createRef<PromptBoxHandle>();

    function Harness() {
      const [value, setValue] = useState("");

      const [mentionRanges, setMentionRanges] = useState<PromptTextMention[]>(
        [],
      );

      return (
        <PromptBoxInternal
          {...createPromptBoxProps({
            value,
            mentionRanges,
            onChange: (nextValue, nextMentions) => {
              changes.push({ mentions: nextMentions, value: nextValue });
              setValue(nextValue);
              setMentionRanges(nextMentions);
            },
            onSubmit,
            typeahead: {
              ...buildTypeaheadConfig(),
              command: {
                ...buildTypeaheadConfig({ commandSuggestions: [suggestion] })
                  .command,
                resolver,
              },
            },
            promptBoxRef,
          })}
        />
      );
    }

    render(<Harness />);

    return { changes, onSubmit, promptBoxRef };
  }

  async function openCommandMenu(
    promptBoxRef: RefObject<PromptBoxHandle | null>,
    token: string,
    name: string,
  ) {
    await focusPromptEnd(promptBoxRef);
    await act(async () => {
      promptBoxRef.current?.insertTextAtCursor(token);
    });
    await act(async () => {});
    await waitFor(() => expect(screen.queryByText(name)).not.toBeNull());
  }

  function skillSources(labels: string[]) {
    const choices = labels.map((label, index) => ({
      label,
      kind: "device" as const,
      id: String(index + 1).repeat(64),
      description: "Check files",
    }));

    const suggestion = { ...userSkillSuggestion, skillChoices: choices };

    const verified = choices.map(({ id, label }, index) => ({
      ...suggestion,
      skillSelection: {
        label,
        id,
        revision: (index ? "b" : "a").repeat(64),
        version: 1 as const,
        environmentId: "env",
      },
    }));

    const pending = createDeferredPromise<ProviderCommandSuggestion[]>();
    const verify = vi.fn().mockReturnValue(pending.promise);

    const box = renderCommandPromptBox(suggestion, {
      key: "target",
      verify,
      notice: null,
      offline: [],
      retry: vi.fn(),
    });

    return { ...box, verified, verify, pending };
  }

  function pressCommandKey(key: string) {
    fireEvent.keyDown(getPromptEditorElement(), { key });
  }

  it("inserts a single skill source on Enter before verification and preserves typing", async () => {
    const { changes, onSubmit, promptBoxRef, verified, verify, pending } =
      skillSources(["Mac Pro"]);

    await openCommandMenu(promptBoxRef, "/rev", "review");
    expect(verify).not.toHaveBeenCalled();
    pressCommandKey("Enter");
    expect(latestValue(changes)).toBe("/review ");
    expect(screen.queryByText("Checking review…")).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => promptBoxRef.current?.insertTypedText("these files"));
    expect(latestValue(changes)).toBe("/review these files");
    await act(async () => pending.resolve(verified));
    expect(latestValue(changes)).toBe("/review these files");
    expect(latestChange(changes)?.mentions).toMatchObject([
      { resource: { skillSelection: verified[0]!.skillSelection } },
    ]);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("lets Enter choose a skill source while versions are still loading", async () => {
    const { changes, onSubmit, promptBoxRef, verified, verify, pending } =
      skillSources(["Global", "Mac Pro"]);

    await openCommandMenu(promptBoxRef, "/rev", "review");
    pressCommandKey("Enter");
    expect(screen.getByText("Mac Pro")).toBeTruthy();
    pressCommandKey("ArrowDown");
    pressCommandKey("Enter");
    expect(latestValue(changes)).toBe("/review ");
    await act(async () => pending.resolve(verified));
    expect(latestChange(changes)?.mentions).toMatchObject([
      { resource: { skillSelection: verified[1]!.skillSelection } },
    ]);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("does not switch to another skill when the highlighted source goes offline", async () => {
    const { changes, onSubmit, promptBoxRef, verified, pending } = skillSources(
      ["Global", "Mac Pro"],
    );

    await openCommandMenu(promptBoxRef, "/rev", "review");
    pressCommandKey("Enter");
    pressCommandKey("ArrowDown");
    await act(async () => pending.resolve([verified[0]!]));
    pressCommandKey("Enter");
    expect(latestValue(changes)).toBe("/rev");
    expect(latestChange(changes)?.mentions).toEqual([]);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps the highlighted skill when another source disappears", async () => {
    const { changes, onSubmit, promptBoxRef, verified, pending } = skillSources(
      ["Global", "Mac Pro", "Linux"],
    );

    await openCommandMenu(promptBoxRef, "/rev", "review");
    pressCommandKey("Enter");
    pressCommandKey("ArrowDown");

    const rows = verified.slice(0, 2).map((row) => ({
      ...row,
      skillChoices: row.skillChoices.slice(0, 2),
    }));

    await act(async () => pending.resolve(rows));
    pressCommandKey("Enter");
    expect(latestChange(changes)?.mentions).toMatchObject([
      { resource: { skillSelection: verified[1]!.skillSelection } },
    ]);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("does not restore a deleted mention when skill verification completes", async () => {
    const { changes, promptBoxRef, verified, pending } = skillSources([
      "Mac Pro",
    ]);

    await openCommandMenu(promptBoxRef, "/rev", "review");
    pressCommandKey("Enter");
    expect(latestValue(changes)).toBe("/review ");
    const editor = (getPromptEditorElement() as TiptapEditorHTMLElement).editor;

    if (!editor) throw new Error("Composer editor is missing");
    act(() => {
      editor.commands.clearContent();
    });
    const afterDelete = latestChange(changes);
    expect(afterDelete?.mentions).toEqual([]);
    await act(async () => pending.resolve(verified));
    expect(latestChange(changes)).toEqual(afterDelete);
  });

  it.each([false, true])(
    "waits for skill verification on a fast send and cancels if edited: %s",
    async (edit) => {
      const { changes, onSubmit, promptBoxRef, verified, verify, pending } =
        skillSources(["Mac Pro"]);

      await openCommandMenu(promptBoxRef, "/rev", "review");
      pressCommandKey("Enter");
      pressCommandKey("Enter");
      expect(onSubmit).not.toHaveBeenCalled();
      expect(verify).toHaveBeenCalledTimes(1);

      if (edit)
        await act(async () => promptBoxRef.current?.insertTypedText("more"));
      await act(async () => pending.resolve(verified));
      expect(latestChange(changes)?.mentions).toMatchObject([
        { resource: { skillSelection: verified[0]!.skillSelection } },
      ]);
      expect(onSubmit).toHaveBeenCalledTimes(edit ? 0 : 1);
    },
  );

  it.each([false, true])(
    "keeps the highlighted skill source when revisions arrive during navigation (equivalent %s)",
    async (equivalent) => {
      const { changes, promptBoxRef, verified, pending, onSubmit } =
        skillSources(["Global", "Mac Pro"]);

      const choice = verified[1]!;

      if (equivalent)
        choice.skillSelection.revision = verified[0]!.skillSelection.revision;
      await openCommandMenu(promptBoxRef, "/rev", "review");
      pressCommandKey("Enter");
      pressCommandKey("ArrowDown");
      await act(async () =>
        pending.resolve([verified[0]!, { ...choice, equivalent }]),
      );
      expect(latestValue(changes)).toBe("/rev");
      pressCommandKey("Enter");
      expect(latestChange(changes)?.mentions).toMatchObject([
        { resource: { skillSelection: choice.skillSelection } },
      ]);
      expect(onSubmit).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "collapses equivalent skill sources unless dismissed (dismissed %s)",
    async (dismiss) => {
      const { changes, promptBoxRef, verified, pending } = skillSources([
        "Global",
        "Mac Pro",
      ]);

      verified[1]!.skillSelection.revision =
        verified[0]!.skillSelection.revision;
      await openCommandMenu(promptBoxRef, "/rev", "review");
      pressCommandKey("Enter");

      if (dismiss) pressCommandKey("Escape");
      await act(async () =>
        pending.resolve([verified[0]!, { ...verified[1]!, equivalent: true }]),
      );
      expect(latestValue(changes)).toBe(dismiss ? "/rev" : "/review ");
      expect(latestChange(changes)?.mentions).toMatchObject(
        dismiss
          ? []
          : [{ resource: { skillSelection: verified[0]!.skillSelection } }],
      );
    },
  );

  it("keeps the draft and blocks fast send when skill verification fails", async () => {
    const { changes, onSubmit, promptBoxRef, pending } = skillSources([
      "Mac Pro",
    ]);

    await openCommandMenu(promptBoxRef, "/rev", "review");
    pressCommandKey("Enter");
    pressCommandKey("Enter");
    await act(async () => pending.reject(new Error("Device offline")));
    expect(latestValue(changes)).toBe("/review ");
    expect(onSubmit).not.toHaveBeenCalled();
    pressCommandKey("Enter");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("never submits a different skill source when a selected source disappears", async () => {
    const { changes, onSubmit, promptBoxRef, verified, pending } = skillSources(
      ["Mac Pro"],
    );

    await openCommandMenu(promptBoxRef, "/rev", "review");
    pressCommandKey("Enter");
    expect(latestValue(changes)).toBe("/review ");
    const other = { ...verified[0]!.skillSelection, id: "f".repeat(64) };
    await act(async () =>
      pending.resolve([{ ...verified[0]!, skillSelection: other }]),
    );
    await act(async () => pressCommandKey("Enter"));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(latestChange(changes)?.mentions[0]?.resource).toMatchObject({
      skillSelection: { id: verified[0]!.skillSelection.id },
    });
  });

  it("compares skill versions in place, goes back and keeps an offline selection in the draft", async () => {
    const { changes, onSubmit, promptBoxRef, verified, verify, pending } =
      skillSources(["Global", "Mac Pro"]);

    pending.resolve(verified);

    const key = async (key: string) => {
      await act(async () => {
        fireEvent.keyDown(getPromptEditorElement(), { key });
      });
    };

    await openCommandMenu(promptBoxRef, "/rev", "review");
    expect(screen.getByText("2 sources ›")).toBeTruthy();
    await key("Enter");
    expect(screen.getByText("Mac Pro")).toBeTruthy();
    expect(latestValue(changes)).toBe("/rev");
    await key("Escape");
    expect(screen.getByText("review")).toBeTruthy();
    await key("Enter");
    await key("ArrowDown");
    await key("Enter");
    expect(latestValue(changes)).toBe("/review ");
    expect(latestChange(changes)?.mentions[0]?.resource).toMatchObject({
      skillSelection: verified[1]!.skillSelection,
    });
    verify.mockResolvedValueOnce([verified[0]]);
    await key("Enter");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(latestValue(changes)).toBe("/review ");
    await key("Enter");
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("waits for the objective after accepting a built-in /goal with Enter", async () => {
    const { changes, onSubmit, promptBoxRef } = renderCommandPromptBox(
      createCommandSuggestion("goal", { origin: "builtin" }),
    );

    await openCommandMenu(promptBoxRef, "/go", "goal");
    await act(async () => {
      fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(latestValue(changes)).toBe("/goal ");
    await act(async () => {
      promptBoxRef.current?.insertTypedText("Fix the build");
    });
    expect(latestValue(changes)).toBe("/goal Fix the build");
    fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("keeps a separator after a pasted goal token even without a trailing space", async () => {
    const { changes, promptBoxRef } = renderPromptBox("");
    await focusPromptEnd(promptBoxRef);
    pastePlainText("/goal");
    expect(screen.getByRole("button", { name: "Exit goal mode" })).toBeTruthy();
    await act(async () => {
      promptBoxRef.current?.insertTypedText("Improve the harness");
    });
    expect(latestValue(changes)).toBe("/goal Improve the harness");
  });

  it("lets Backspace exit empty Goal mode without submitting", async () => {
    const { changes, onSubmit, promptBoxRef } = renderPromptBox("/goal ");
    await focusPromptEnd(promptBoxRef);
    fireEvent.keyDown(getPromptEditorElement(), { key: "Backspace" });
    expect(latestValue(changes)).toBe("");
    expect(screen.queryByRole("button", { name: "Exit goal mode" })).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps a long pasted objective inline after the goal pill", async () => {
    const onAttachFiles = vi.fn().mockResolvedValue([]);

    const { changes, promptBoxRef } = renderPromptBox("/goal ", {
      initialMentionRanges: [createCommandMention("goal")],
      onAttachFiles,
    });

    await focusPromptEnd(promptBoxRef);
    const objective = "check ".repeat(900) + "everything";
    pastePlainText(objective);
    expect(onAttachFiles).not.toHaveBeenCalled();
    expect(latestValue(changes)).toBe("/goal " + objective);
  });

  it("leaves Goal mode without losing the objective or its skill", async () => {
    const value = "/goal Improve output using /review";

    const { changes, onSubmit, promptBoxRef } = renderPromptBox(value, {
      initialMentionRanges: [
        createCommandMention("goal"),
        createCommandMention("review", {
          start: value.indexOf("/review"),
          source: "skill",
        }),
      ],
    });

    await focusPromptEnd(promptBoxRef);
    expect(screen.getByRole("button", { name: "Set goal" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Exit goal mode" }));
    const body = value.slice(6);

    expect(latestChange(changes)).toEqual({
      value: body,
      mentions: [
        createCommandMention("review", {
          start: body.indexOf("/review"),
          source: "skill",
        }),
      ],
    });
    expect(onSubmit).not.toHaveBeenCalled();
    await waitForPromptFocus();
  });

  it("submits all text typed after the provider's goal suggestion", async () => {
    const { changes, onSubmit, promptBoxRef } = renderPromptBox("", {
      commandSuggestions: [createCommandSuggestion("goal")],
    });

    await openCommandMenu(promptBoxRef, "/goal", "goal");
    await act(async () => {
      fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });
    });
    expect(screen.getByRole("button", { name: "Exit goal mode" })).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => {
      promptBoxRef.current?.insertTypedText("Improve output");
    });
    pastePlainText("\nKeep all sections.");
    const draft = latestChange(changes)!;

    expect(
      promptDraftToInput({
        text: draft.value,
        mentions: draft.mentions,
        attachments: [],
      }),
    ).toEqual([
      {
        type: "text",
        text: "/goal Improve output\nKeep all sections.",
        mentions: [createCommandMention("goal")],
      },
    ]);
    fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("selects a skill inside the goal and submits both once", async () => {
    const { changes, onSubmit, promptBoxRef } = renderPromptBox("/goal Use ", {
      initialMentionRanges: [createCommandMention("goal")],
      commandSuggestions: [
        createCommandSuggestion("review", { source: "skill" }),
      ],
    });

    await openCommandMenu(promptBoxRef, "/rev", "review");
    await act(async () => {
      fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(latestChange(changes)).toEqual({
      value: "/goal Use /review ",
      mentions: [
        createCommandMention("goal"),
        createCommandMention("review", { source: "skill", start: 10 }),
      ],
    });
    expect(
      getPromptEditorElement().querySelector(".prompt-mention-pill--skill"),
    ).toBeTruthy();
    fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("pastes a whole goal with multiple skills and preserves the exact text", async () => {
    const { changes, onSubmit, promptBoxRef } = renderPromptBox("", {
      commandSuggestions: ["review", "check"].map((name) =>
        createCommandSuggestion(name, { source: "skill" }),
      ),
    });

    await focusPromptEnd(promptBoxRef);
    const value = "/goal Use /review and $check. Keep /unknown literal.";
    pastePlainText(value);
    await waitFor(() =>
      expect(
        getPromptEditorElement().querySelectorAll(
          ".prompt-mention-pill--skill",
        ),
      ).toHaveLength(2),
    );
    expect(latestChange(changes)).toEqual({
      value,
      mentions: [
        createCommandMention("goal"),
        createCommandMention("review", { start: 10, source: "skill" }),
        createCommandMention("check", {
          start: value.indexOf("$check"),
          source: "skill",
          trigger: "$",
        }),
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Set goal" }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it.each([
    ["/goal clear", "Clear goal"],
    ["/goal resume", "Resume goal"],
    ["/goal pause", "Pause goal"],
  ])("labels %s before the user sends it", (value, label) => {
    const { onSubmit } = renderPromptBox(value, {
      initialMentionRanges: [createCommandMention("goal")],
    });

    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("explains why Claude Code cannot pause a goal", () => {
    const { onSubmit } = renderPromptBox("/goal pause", {
      props: {
        typeahead: { ...buildTypeaheadConfig(), providerId: "claude-code" },
      },
    });

    expect(screen.getByRole("alert").textContent).toContain("cannot pause");
    fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("blocks attachments on a goal without clearing the draft", async () => {
    const { changes, onSubmit, promptBoxRef } = renderPromptBox(
      "/goal Verify",
      {
        props: {
          attachments: {
            items: uploadedAs([new File(["notes"], "notes.txt")]),
          },
        },
      },
    );

    await focusPromptEnd(promptBoxRef);
    expect(screen.getByRole("alert").textContent).toContain(
      "Remove attachments",
    );
    fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(changes).toHaveLength(0);
  });

  it("submits when a built-in command is selected with Enter", async () => {
    const { changes, onSubmit, promptBoxRef } =
      renderCommandPromptBox(compactSuggestion);

    await openCommandMenu(promptBoxRef, "/compact", "compact");

    await act(async () => {
      fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });
    });
    await act(async () => {});

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(latestChange(changes)?.mentions).toEqual([
      createCommandMention("compact", { origin: "builtin" }),
    ]);
  });

  it("does not submit when a non-built-in command is selected with Enter", async () => {
    const { changes, onSubmit, promptBoxRef } =
      renderCommandPromptBox(userSkillSuggestion);

    await openCommandMenu(promptBoxRef, "/review", "review");

    await act(async () => {
      fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });
    });
    await act(async () => {});

    expect(onSubmit).not.toHaveBeenCalled();
    expect(latestChange(changes)?.mentions?.[0]?.resource).toMatchObject({
      name: "review",
      origin: "user",
    });
  });

  it("does not submit when a built-in command is selected with Tab", async () => {
    const { onSubmit, promptBoxRef } =
      renderCommandPromptBox(compactSuggestion);

    await openCommandMenu(promptBoxRef, "/compact", "compact");

    await act(async () => {
      fireEvent.keyDown(getPromptEditorElement(), { key: "Tab" });
    });
    await act(async () => {});

    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("PromptBoxInternal command typeahead navigation", () => {
  it.each(["/", "$"])(
    "keeps a preparing %s command query visible until the catalog is ready",
    async (trigger) => {
      const typeahead = buildTypeaheadConfig();
      typeahead.command.triggers = ["/", "$"];
      typeahead.command.isUpdating = true;

      const { promptBoxRef } = renderPromptBox(`${trigger}review`, {
        props: { typeahead },
      });

      await focusPromptEnd(promptBoxRef);

      expect(
        await screen.findByText("Some commands are not ready yet."),
      ).not.toBeNull();
      expect(screen.queryByText("Searching commands…")).toBeNull();
    },
  );

  it("recognizes an already typed skill when the provider finishes loading", async () => {
    const promptBoxRef = createRef<PromptBoxHandle>();
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    const props = { promptBoxRef, onChange, onSubmit, value: "$re" };
    const view = renderBox(props);
    await focusPromptEnd(promptBoxRef);
    expect(screen.queryByRole("option")).toBeNull();

    const typeahead = buildTypeaheadConfig({
      commandSuggestions: [
        createCommandSuggestion("read", { source: "skill" }),
        createCommandSuggestion("review", { source: "skill" }),
      ],
    });

    typeahead.command.triggers = ["/", "$"];
    rerenderBox(view, { ...props, typeahead });
    const row = await screen.findByRole("option", { name: "review" });
    fireEvent.keyDown(getPromptEditorElement(), { key: "ArrowDown" });
    expect(row.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("$review ", [
      createCommandMention("review", { trigger: "$", source: "skill" }),
    ]);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("uses the rendered section order for Arrow keys and Enter", async () => {
    const { changes, promptBoxRef } = renderPromptBox("/", {
      commandSuggestions: [
        createCommandSuggestion("plan"),
        createCommandSuggestion("review", { source: "skill" }),
        createCommandSuggestion("compact", { origin: "builtin" }),
        createCommandSuggestion("interview"),
        createCommandSuggestion("deploy", { origin: "project" }),
      ],
    });

    await focusPromptEnd(promptBoxRef);
    const sectionLabel = await screen.findByText("Commands");
    const menu = sectionLabel.closest(".overflow-hidden");

    if (!(menu instanceof HTMLElement)) {
      throw new Error("Expected command menu");
    }

    const buttons = within(menu).getAllByRole("option");
    expect(buttons.map((button) => button.textContent)).toEqual([
      "compact",
      "review",
      "deploy",
      "plan",
      "interview",
    ]);

    const editor = getPromptEditorElement();

    for (const name of ["compact", "review", "deploy", "plan", "interview"]) {
      const button = within(menu).getByRole("option", { name });
      await waitFor(() => {
        expect(button.getAttribute("aria-selected")).toBe("true");
        expect(button.className).toContain("bg-(--system-accent)");
      });

      if (name !== "interview") {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
      }
    }

    fireEvent.keyDown(editor, { key: "Enter" });

    await waitFor(() => expect(latestValue(changes)).toBe("/interview "));
    expect(latestChange(changes)?.mentions[0]?.resource).toMatchObject({
      kind: "command",
      name: "interview",
    });
  });

  it("hoists an exactly-named user command above the skills section", async () => {
    const { changes, promptBoxRef } = renderPromptBox("/plan", {
      commandSuggestions: [
        createCommandSuggestion("plugin:plan", { source: "skill" }),
        createCommandSuggestion("planner", { source: "skill" }),
        createCommandSuggestion("planning-doc", { source: "skill" }),
        createCommandSuggestion("plan"),
        createCommandSuggestion("plan-b"),
      ],
    });

    await focusPromptEnd(promptBoxRef);
    const sectionLabel = await screen.findByText("User commands");
    const menu = sectionLabel.closest(".overflow-hidden");

    if (!(menu instanceof HTMLElement)) {
      throw new Error("Expected command menu");
    }

    expect(
      within(menu)
        .getAllByRole("option")
        .map((button) => button.textContent),
    ).toEqual(["plan", "plan-b", "plugin:plan", "planner", "planning-doc"]);
    expect(
      within(menu)
        .getAllByText(/^(User commands|Skills)$/)
        .map((label) => label.textContent),
    ).toEqual(["User commands", "Skills"]);

    await waitFor(() => {
      const planOption = within(menu).getByRole("option", { name: "plan" });
      expect(planOption.getAttribute("aria-selected")).toBe("true");
      expect(planOption.className).toContain("bg-(--system-accent)");
    });

    fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });

    await waitFor(() => expect(latestValue(changes)).toBe("/plan "));
    expect(latestChange(changes)?.mentions[0]?.resource).toMatchObject({
      kind: "command",
      name: "plan",
      source: "command",
    });

    const insertedPill = getPromptEditorElement().querySelector(
      ".prompt-mention-pill",
    );

    expect(insertedPill?.getAttribute("data-prompt-mention-kind")).toBe(
      "command",
    );
    expect(insertedPill?.className).toContain("prompt-mention-pill--command");
    expect(insertedPill?.textContent).toBe("/planCommand");
  });

  it("moves command selection on mouse pointerMove so Enter inserts the hovered item", async () => {
    const { changes, promptBoxRef } = renderPromptBox("/", {
      commandSuggestions: [
        createCommandSuggestion("compact", { origin: "builtin" }),
        createCommandSuggestion("review", { source: "skill" }),
      ],
    });

    await focusPromptEnd(promptBoxRef);

    const reviewOption = await screen.findByRole("option", { name: "review" });

    fireEvent.pointerMove(reviewOption, { pointerType: "mouse" });

    await waitFor(() => {
      expect(reviewOption.getAttribute("aria-selected")).toBe("true");
      expect(reviewOption.className).toContain("bg-(--system-accent)");
    });

    fireEvent.keyDown(getPromptEditorElement(), { key: "Enter" });

    await waitFor(() => expect(latestValue(changes)).toBe("/review "));
    expect(latestChange(changes)?.mentions[0]?.resource).toMatchObject({
      kind: "command",
      name: "review",
      source: "skill",
    });
  });
});

describe("voice recording escape", () => {
  function pressEscape(): KeyboardEvent {
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });

    act(() => {
      document.body.dispatchEvent(event);
    });

    return event;
  }

  it.each([
    { state: "recording" as const, expectedCanceled: true, checkDismiss: true },
    {
      state: "transcribing" as const,
      expectedCanceled: true,
      checkDismiss: false,
    },
    { state: "idle" as const, expectedCanceled: false, checkDismiss: false },
  ])(
    "handles Escape while voice state is $state",
    ({ state, expectedCanceled, checkDismiss }) => {
      const cancel = vi.fn();
      renderBox({ voice: voiceConfig({ state, cancel }) });
      const dismiss = vi.fn();

      const onWindowEscape = (event: Event) => {
        if ((event as KeyboardEvent).key === "Escape") dismiss();
      };

      if (checkDismiss) window.addEventListener("keydown", onWindowEscape);
      const event = pressEscape();

      if (checkDismiss) window.removeEventListener("keydown", onWindowEscape);

      expect(event.defaultPrevented).toBe(expectedCanceled);
      expect(cancel).toHaveBeenCalledTimes(expectedCanceled ? 1 : 0);

      if (checkDismiss) {
        expect(dismiss).not.toHaveBeenCalled();
      }
    },
  );
});

describe("thread URL clipboard paste", () => {
  const threadId = "thr_86mb5jjzi9";
  const projectId = "proj_khiw2za95v";
  const url = `${window.location.origin}/projects/${projectId}/threads/${threadId}`;

  const resolved = {
    threadId,
    projectId,
    label: "Composer paste improvements",
  };

  it("keeps HTML code and authored links literal while converting repeated URLs in prose", async () => {
    const lookup = vi
      .spyOn(sdk.threads, "resolveMentions")
      .mockResolvedValue([resolved]);

    try {
      const { changes, promptBoxRef } = renderPromptBox("");
      await focusPromptEnd(promptBoxRef);
      pasteClipboard({
        plainText: `${url}\n${url}\n${url}\n${url}`,
        html: `<p>${url}</p><pre><code>${url}</code></pre><p><a href="https://example.com">${url}</a></p><p><a href="${url}">${url}</a></p>`,
      });
      await waitFor(() =>
        expect(latestChange(changes)?.mentions).toHaveLength(2),
      );
      expect(latestValue(changes)).toBe(
        `@thread:${threadId}\n${url}\n${url}\n@thread:${threadId}`,
      );
    } finally {
      lookup.mockRestore();
    }
  });

  it.each([
    { modifier: "ctrlKey", key: "V" },
    { modifier: "metaKey", key: "V" },
    { modifier: "ctrlKey", key: "\u041c" },
  ])(
    "keeps $modifier+Shift+V ($key) literal and converts the next normal clipboard paste through the SDK",
    async ({ modifier, key }) => {
      const lookup = vi
        .spyOn(sdk.threads, "resolveMentions")
        .mockResolvedValue([resolved]);

      try {
        const { changes, promptBoxRef } = renderPromptBox("");
        await focusPromptEnd(promptBoxRef);
        fireEvent.keyDown(getPromptEditorElement(), {
          key,
          code: "KeyV",
          shiftKey: true,
          [modifier]: true,
        });
        pastePlainText(url);
        fireEvent.keyUp(getPromptEditorElement(), {
          key,
          code: "KeyV",
        });
        await act(async () => {
          await Promise.resolve();
        });
        expect(latestChange(changes)).toEqual({ value: url, mentions: [] });
        expect(lookup).not.toHaveBeenCalled();

        pastePlainText(` ${url}`);
        await waitFor(() =>
          expect(latestValue(changes)).toBe(`${url} @thread:${threadId}`),
        );
        expect(latestChange(changes)?.mentions).toEqual([
          {
            start: url.length + 1,
            end: url.length + 1 + `@thread:${threadId}`.length,
            resource: { kind: "thread", ...resolved },
          },
        ]);
        expect(
          getPromptEditorElement().querySelector(
            `[data-prompt-mention-serialized-text="@thread:${threadId}"]`,
          )?.textContent,
        ).toBe(resolved.label);
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(lookup.mock.calls[0]?.[0].threadIds).toEqual([threadId]);
      } finally {
        lookup.mockRestore();
      }
    },
  );

  it.each(["submit", "replace draft"])(
    "does not apply a delayed resolution after the real %s handler",
    async (action) => {
      let finishLookup!: (
        result: Awaited<ReturnType<typeof sdk.threads.resolveMentions>>,
      ) => void;

      const lookup = vi
        .spyOn(sdk.threads, "resolveMentions")
        .mockImplementation(
          () =>
            new Promise((resolve) => {
              finishLookup = resolve;
            }),
        );

      const changes: PromptChange[] = [];
      const submitted = vi.fn();
      const promptBoxRef = createRef<PromptBoxHandle>();

      const props = createPromptBoxProps({
        onChange: (value, mentions) => changes.push({ value, mentions }),
        onSubmit: submitted,
      });

      const content = (value: string) => (
        <MemoryRouter>
          <PromptBoxInternal
            {...props}
            value={value}
            promptBoxRef={promptBoxRef}
          />
        </MemoryRouter>
      );

      try {
        const view = render(content(""));
        await focusPromptEnd(promptBoxRef);
        pastePlainText(url);
        await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
        expect(latestChange(changes)).toEqual({ value: url, mentions: [] });
        view.rerender(content(url));

        if (action === "submit")
          fireEvent.click(
            screen.getByRole("button", { name: "Submit (Enter)" }),
          );
        else view.rerender(content("Replacement draft"));
        const expected = action === "submit" ? url : "Replacement draft";
        expect(lookup.mock.calls[0]?.[0].signal?.aborted).toBe(true);

        if (action === "submit") {
          expect(submitted).toHaveBeenCalledOnce();
        }

        const countBeforeResolution = changes.length;
        await act(async () => {
          finishLookup([resolved]);
          await Promise.resolve();
        });
        expect(getPromptEditorElement().textContent).toBe(expected);
        expect(changes).toHaveLength(countBeforeResolution);
        expect(
          getPromptEditorElement().querySelector("[data-prompt-mention]"),
        ).toBeNull();
      } finally {
        lookup.mockRestore();
      }
    },
  );
});

describe("native composer file ownership", () => {
  it("adds a folder dropped elsewhere in the chat to the composer", async () => {
    vi.stubGlobal("omnyoDesktop", {
      platform: "macos",
      resolveNativeFiles: async () => [
        { kind: "directory", path: "/Users/me/projects/example" },
      ],
    });
    const upload = vi.fn(async (files: File[]) => uploadedAs(files));

    const view = renderPromptBox("Look at ", {
      upload,
      targetHostId: "host-local",
    });

    await focusPromptEnd(view.promptBoxRef);
    const preventDefault = vi.fn();
    chatFileDropSurfaceProps.onDrop({
      currentTarget: document.body,
      defaultPrevented: false,
      dataTransfer: {
        types: ["Files"],
        files: [new File([""], "example")],
      },
      preventDefault,
    } as unknown as DragEvent<HTMLElement>);

    expect(preventDefault).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(getPromptEditorElement().textContent).toBe(
        "Look at /Users/me/projects/example",
      ),
    );
    expect(upload).not.toHaveBeenCalled();
  });

  it("keeps same-host large files local with distinct paths and undo history", async () => {
    vi.stubGlobal("omnyoDesktop", {
      platform: "macos",
      resolveNativeFiles: async () => [
        { kind: "file", path: "/owned/first/video.mp4" },
        { kind: "file", path: "/owned/second/video.mp4" },
      ],
    });
    const upload = vi.fn(async (files: File[]) => uploadedAs(files));
    const first = new File(["first"], "video.mp4", { type: "video/mp4" });
    const second = new File(["second"], "video.mp4", { type: "video/mp4" });
    Object.defineProperty(first, "size", { value: 1737935253 });
    Object.defineProperty(second, "size", { value: 1149298456 });

    const view = renderPromptBox("Keep this draft", {
      upload,
      targetHostId: "host-local",
    });

    await focusPromptEnd(view.promptBoxRef);
    fireEvent.drop(document.querySelector("[data-promptbox]")!, {
      dataTransfer: { files: [first, second] },
    });
    await waitFor(() =>
      expect(view.attachmentPaths()).toEqual([
        "/owned/first/video.mp4",
        "/owned/second/video.mp4",
      ]),
    );
    expect(view.attachmentItems()).toMatchObject([
      { hostId: "host-local", name: "video.mp4", sizeBytes: 1737935253 },
      { hostId: "host-local", name: "video 2.mp4", sizeBytes: 1149298456 },
    ]);
    expect(upload).not.toHaveBeenCalled();
    expect(latestValue(view.changes) ?? "Keep this draft").toBe(
      "Keep this draft",
    );
    pressUndo();
    await waitFor(() => expect(view.attachmentPaths()).toEqual([]));
    pressUndo({ redo: true });
    await waitFor(() => expect(view.attachmentPaths()).toHaveLength(2));
    expect(upload).not.toHaveBeenCalled();
  });

  it.each(["host-remote", null])(
    "uploads rather than interpreting a Mac path for target %s",
    async (targetHostId) => {
      vi.stubGlobal("omnyoDesktop", {
        platform: "macos",
        resolveNativeFiles: async () => [
          { kind: "file", path: "/owned/video.mp4" },
        ],
      });
      const upload = vi.fn(async (files: File[]) => uploadedAs(files));
      const view = renderPromptBox("", { upload, targetHostId });
      await focusPromptEnd(view.promptBoxRef);
      fireEvent.drop(document.querySelector("[data-promptbox]")!, {
        dataTransfer: { files: [new File(["real bytes"], "video.mp4")] },
      });
      await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(view.attachmentPaths()).toEqual(["uploads/video.mp4"]),
      );
    },
  );

  it("does not attach a resolved path after the selected host changes", async () => {
    const resolution =
      createDeferredPromise<readonly { kind: "file"; path: string }[]>();

    vi.stubGlobal("omnyoDesktop", {
      platform: "macos",
      resolveNativeFiles: () => resolution.promise,
    });
    const upload = vi.fn(async (files: File[]) => uploadedAs(files));
    const options = { upload, targetHostId: "host-local" };
    const view = renderPromptBox("", options);
    await focusPromptEnd(view.promptBoxRef);
    fireEvent.drop(document.querySelector("[data-promptbox]")!, {
      dataTransfer: { files: [new File(["x"], "video.mp4")] },
    });
    options.targetHostId = "host-remote";
    view.rerender();
    await act(async () =>
      resolution.resolve([{ kind: "file", path: "/owned/video.mp4" }]),
    );
    expect(view.attachmentPaths()).toEqual([]);
    expect(upload).not.toHaveBeenCalled();
  });
});

describe("PromptBoxInternal launcher slots", () => {
  function renderWithCommandMenuInDialog() {
    const onEscape = vi.fn();
    const promptBoxRef = createRef<PromptBoxHandle>();

    function DialogHarness() {
      const [open, setOpen] = useState(true);

      return (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent onOpenAutoFocus={(event) => event.preventDefault()}>
            <DialogTitle>Change this part of Omnyo</DialogTitle>
            <PromptBoxInternal
              {...createPromptBoxProps({
                onEscape,
                value: "/re",
                typeahead: buildTypeaheadConfig({
                  commandSuggestions: [
                    {
                      kind: "command",
                      name: "review",
                      source: "command",
                      origin: "user",
                      description: null,
                      argumentHint: null,
                    },
                  ],
                }),
              })}
              promptBoxRef={promptBoxRef}
            />
          </DialogContent>
        </Dialog>
      );
    }

    render(<DialogHarness />);

    return { onEscape, promptBoxRef };
  }

  it("closes an open menu on Escape inside a dialog, then lets the next Escape close the dialog", async () => {
    const { onEscape, promptBoxRef } = renderWithCommandMenuInDialog();

    const dialog = () =>
      screen.queryByRole("dialog", { name: "Change this part of Omnyo" });

    await focusPromptEnd(promptBoxRef);
    await screen.findByRole("option", { name: "review" });

    fireEvent.keyDown(getPromptEditorElement(), { key: "Escape" });

    await waitFor(() =>
      expect(screen.queryByRole("option", { name: "review" })).toBeNull(),
    );
    expect(dialog()).not.toBeNull();
    expect(document.activeElement).toBe(getPromptEditorElement());

    fireEvent.keyDown(getPromptEditorElement(), { key: "Escape" });

    await waitFor(() => expect(dialog()).toBeNull());
    expect(onEscape).not.toHaveBeenCalled();
  });

  it("renders the leading slot before the editor and can hide the inline plus menu", () => {
    renderBox({
      leading: <span data-testid="project-icon" />,
      plusMenu: "none",
      promptActions: [{ kind: "plan", text: "/plan" }],
    });

    expect(
      screen.getByTestId("project-icon").closest("[data-promptbox-leading]"),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Prompt actions" })).toBeNull();
  });

  it("keeps the inline plus menu by default", () => {
    renderBox({
      promptActions: [{ kind: "plan", text: "/plan" }],
    });

    expect(
      screen.getByRole("button", { name: "Prompt actions" }),
    ).not.toBeNull();
  });

  it("opens the file chooser through the handle", () => {
    const promptBoxRef = createRef<PromptBoxHandle>();

    const click = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(() => {});

    try {
      render(
        <PromptBoxInternal
          {...createPromptBoxProps({
            attachments: { onAttachFiles: vi.fn(async () => []) },
          })}
          promptBoxRef={promptBoxRef}
        />,
      );

      act(() => promptBoxRef.current?.openAttachmentPicker());

      const input = click.mock.contexts[0];

      expect(click).toHaveBeenCalledOnce();
      expect(input instanceof HTMLInputElement && input.type).toBe("file");
    } finally {
      click.mockRestore();
    }
  });
});

describe("ComposerBox pill word boundaries", () => {
  const restoredText = "I am lost. /poteto-mode";

  const skillMention: PromptTextMention = {
    start: "I am lost. ".length,
    end: restoredText.length,
    resource: {
      kind: "command",
      trigger: "/",
      name: "poteto-mode",
      source: "skill",
      origin: "user",
      label: "poteto-mode",
      argumentHint: null,
    },
  };

  it("separates text typed right after a restored trailing pill", async () => {
    const { changes, promptBoxRef } = renderPromptBox(restoredText, {
      initialMentionRanges: [skillMention],
    });

    await focusPromptEnd(promptBoxRef);
    const editor = (getPromptEditorElement() as TiptapEditorHTMLElement).editor;

    if (!editor) throw new Error("Composer editor is missing");

    await act(async () => {
      editor.view.dispatch(editor.state.tr.insertText("Also testing"));
    });

    expect(changes.at(-1)).toEqual({
      value: "I am lost. /poteto-mode Also testing",
      mentions: [skillMention],
    });
  });
});

describe("ComposerBox voice draft chips and send affordances", () => {
  it("renders inline VoiceDraftChips with cancel/retry and enables submit when canPromoteOnSubmit is true", () => {
    const cancel = vi.fn();
    const retry = vi.fn();

    render(
      <PromptBoxInternal
        {...createPromptBoxProps({
          voice: createVoiceConfigMock({
            canPromoteOnSubmit: true,
            pendingTranscriptions: [
              {
                id: "chip-1",
                targetKey: "draft:chip",
                mode: "draft",
                durationMs: 3_000,
                createdAtMs: 1,
                phase: { kind: "transcribing", attempt: 1 },
                hasAudio: true,
                cancel,
                retry,
                download: vi.fn(),
                dismiss: vi.fn(),
              },
              {
                id: "chip-2",
                targetKey: "draft:chip",
                mode: "draft",
                durationMs: 2_000,
                createdAtMs: 2,
                phase: { kind: "failed", reason: "Timeout", retryable: true },
                hasAudio: true,
                cancel: vi.fn(),
                retry,
                download: vi.fn(),
                dismiss: vi.fn(),
              },
            ],
          }),
        })}
      />,
    );

    expect(screen.getByText(/Transcribing · 0:03/)).toBeTruthy();
    expect(screen.getByText("Timeout")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel transcription" }),
    );
    expect(cancel).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(
      screen
        .getByRole("button", { name: "Submit (Enter)" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("hides the Send button inside VoiceRecordingBar when canSend is false", () => {
    render(
      <PromptBoxInternal
        {...createPromptBoxProps({
          voice: createVoiceConfigMock({
            state: "recording",
            canSend: false,
          }),
        })}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Send voice message" }),
    ).toBeNull();
  });
});
