import {
  ComposerToolbar,
  ComposerControl,
  ComposerLane,
} from "./ComposerToolbar";
import { goalSkillMentions } from "./goal-skills";
import { PromptStopButton } from "./PromptStopButton";
import { shellHaptic } from "@/lib/native-shell/native-shell";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { useLatestRef } from "@/hooks/useLatestRef";
import { VoiceInputButton } from "./VoiceInputButton";
import {
  useVoiceActionTransition,
  type PromptVoiceConfig,
} from "./useVoiceActionTransition";
import { useComposerSuggestionController } from "./useComposerSuggestionController";
import {
  recordPastedTextHistory,
  UNCLEAR_IMAGE_MESSAGE,
  useAttachmentHistory,
} from "./useAttachmentHistory";
import {
  FIND_SKILLS_SUGGESTION_KEY,
  INERT_TYPEAHEAD_COMMAND_CONFIG,
  useComposerTypeaheadMenu,
  type DismissedTriggerRange,
  type TypeaheadCommandConfig,
  type TypeaheadConfig,
  type TypeaheadMentionConfig,
} from "./useComposerTypeaheadMenu";
import { registerPaneComposerFocus } from "@/lib/pane-composer-focus";
import {
  pendingImageAnchorPathFor,
  type PendingAttachmentUpload,
} from "./usePendingAttachmentUploads";
import {
  clearFileDropHighlight,
  isFileDrag,
  registerComposerFileDrop,
  showFileDropHighlight,
} from "@/lib/chat-file-drop";
import { registerThreadMentionDropTarget } from "@/lib/thread-mention-drop";
import {
  matchesAppShortcutKey,
  parseGoalPrompt,
  type PromptMentionCommandTrigger,
  type PromptMentionResource,
  type PromptTextMention,
} from "@omnyo/domain";
import type { ThreadResponse } from "@omnyo/server-contract";
import { QueryClientContext } from "@tanstack/react-query";
import { useThreadTitleMentionResources } from "@/components/thread/ThreadTitleMentions";
import { threadQueryKey } from "@/hooks/queries/query-keys";
import { sdk } from "@/lib/sdk";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import type { Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor, EditorOptions } from "@tiptap/react";
import { isComposerDraftEmpty } from "@omnyo/plugin-sdk/internal/composer-view";
import { usePersistentTipTapEditor } from "./editor/use-persistent-tiptap-editor";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import {
  commandPillDismissedRangeEnd,
  findActiveTrigger,
  type PromptMentionSuggestion,
  type ProviderCommandSuggestion,
  type TypeaheadTrigger,
} from "@omnyo/client-core";
import { AppCommandShortcutHint } from "@/components/commands/AppCommandShortcutHint";
import {
  useAppCommandKeyDispatch,
  useAppCommandShortcut,
} from "@/components/commands/AppCommandProvider";
import { voiceUnsupportedMessage } from "@/hooks/voice-input-support";
import { Button } from "@omnyo/shared-ui/button";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import {
  ComposerActionsSlot,
  ComposerStatusActionsSlot,
} from "@/components/plugin/PluginComposerActions";
import { useComposerThreadDetails } from "./ComposerThreadDetailsContext";
import { ComposerRailExtras } from "./ComposerRailExtras";
import { useResolvedComposerEditor } from "@/components/plugin/composer-slot-hooks";
import { PluginComposerPopup } from "@/components/plugin/PluginComposerPopup";
import { PluginComposerCommands } from "@/components/plugin/PluginComposerCommands";
import {
  APP_COMPOSER_SELECTOR,
  composerOwnsCommand,
  resolveComposerCommandScope,
} from "@/lib/composer-command-ownership";
import {
  ComposerCommand,
  ComposerCommandOwnerProvider,
} from "./composer-commands";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import { ComposerPopupHost } from "./ComposerPopupHost";
import {
  composerScopeIdentity,
  PluginComposerViewProvider,
  useOptionalPluginComposerView,
  usePluginComposerHost,
  usePluginComposerStaticViewModel,
  usePluginComposerViewModel,
} from "@/components/plugin/plugin-composer-host";
import type {
  PromptDraftController,
  PromptDraftStructuralSnapshot,
} from "@/hooks/usePromptDraftStorage";
import { useComposerInputLock } from "@/lib/plugin-sdk-hooks";
import { usePointerCoarse } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { blurActiveKeyboardInputWithin } from "@omnyo/shared-ui/overlay-trigger";
import {
  clearComposerEditorBridge,
  publishComposerEditorBridge,
  type ComposerEditorBridge,
  type ComposerEditorInsertValue,
} from "@/lib/composer-editor-registry";
import type { ComposerEditorState } from "@omnyo/plugin-sdk/internal/composer-handle";
import {
  arePromptDraftStatesEqual,
  emptyPromptDraftState,
  isPromptDraftEmpty,
  isPromptImageAnchorMention,
  resolvePromptImageAnchor,
  type PromptDraftAttachment,
  type PromptDraftState,
} from "@omnyo/client-core";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  promptBoxFrameClass,
  type PromptBoxSurface,
} from "./prompt-box-surface";
import { ComposerSuggestion } from "./ComposerSuggestion";
import { ComposerSuggestionCard } from "./ComposerSuggestionCard";
import {
  AttachmentPreview,
  isImageAttachment,
  resolveAttachmentPreviewSrc,
} from "./AttachmentPreview";
import {
  PromptImageAnchorContext,
  promptAttachmentKey,
  type PromptImageAnchorState,
} from "./attachment-anchor-focus";
import { useAttachmentOpener } from "@/components/secondary-panel/AttachmentOpenerContext";
import { isProjectAttachmentPath } from "@/lib/file-content-urls";
import { VoiceRecordingBar } from "./VoiceRecordingBar";
import { VoiceDraftChips } from "./VoiceDraftChips";
import {
  ComposerPlusMenuSlot,
  type PromptBoxAction,
  type PromptBoxChatMenu,
} from "./PromptBoxActionsMenu";
import type { PromptMentionLinkResolver } from "./editor/prompt-mention-link";
import {
  refreshPromptDecorations,
  type PromptDecorationSource,
  type PromptDraftObserver,
} from "./editor/prompt-decoration-extension";
import type { ComposerTextEffectSource } from "@/lib/composer-text-effects";
import { promptEditorExtensions } from "./editor/prompt-editor-extensions";
import { AttachmentHistory } from "./editor/attachment-history";
import {
  IMAGE_ANCHOR_DRAG_TYPE,
  isPendingImageAnchorPath,
  PromptImageAnchorSync,
} from "./editor/prompt-image-anchor";
import {
  cancelPromptThreadLinkPaste,
  createPromptThreadLinkPasteExtension,
  promptThreadLinkPasteKey,
} from "./editor/prompt-thread-link-paste";
import {
  promptCommandResourceFromSuggestion,
  promptEditorClipboardTextFromSlice,
  promptEditorContentFromValue,
  promptEditorCopiedSlice,
  promptEditorInlineContentFromValue,
  promptEditorValueFromDoc,
  promptEditorValueFromSlice,
  promptMentionResourceFromSuggestion,
  type PromptEditorValue,
} from "./editor/prompt-editor-serialization";
import {
  exitTrailingBlockquoteBreak,
  insertParagraphBeforeBlockquote,
  removeEmptyBlockquotes,
} from "./editor/prompt-editor-blockquote";
import { applyPromptParagraphNewline } from "./editor/prompt-editor-paragraph";
import {
  MentionMenu,
  typeaheadSuggestionKey,
  type TypeaheadSuggestion,
} from "./mentions/MentionMenu";
import { markRecentSkillSeen } from "./mentions/recent-skill-seen";
import { PENDING_SKILL_REVISION } from "./mentions/prompt-mention-display";
import { parsePromptMentionClipboardElement } from "./mentions/prompt-mention-clipboard";
import {
  readMessageClipboardHtml,
  readMessageClipboardImage,
} from "@/lib/message-clipboard";
import { appToast } from "@/components/ui/app-toast";
import { getLocalAttachmentPreviewSrc } from "@/lib/attachment-local-previews";
import {
  getNativeFileResolver,
  hasNativeFilePaths,
  partitionNativeFiles,
} from "@/lib/native-files";
import { observePastedFiles } from "@/lib/attachment-diagnostics";
import { appLinkOrigins } from "@/lib/canonical-app-origin";
import { findPastedThreadLinkCandidates } from "./mentions/pasted-thread-link-candidates";
import {
  blurPromptEditor,
  ComposerEditorSlot,
  type ComposerEditorLayout,
} from "./ComposerEditorSlot";
import { QueuedEditorTypeaheadLayoutContext } from "./queued-editor-typeahead-layout";
import {
  isModifierSubmitKeyEvent,
  modifierSubmitShortcutAria,
} from "./modifier-submit-shortcut";

import {
  ComposerSendMenu,
  type ComposerSendMenuAction,
} from "./ComposerSendMenu";
import { glidePromptBoxHeight } from "./prompt-box-height-glide";
import {
  COMPOSER_SEND_BUTTON_CLASS,
  COMPOSER_TOOL_BUTTON_CLASS,
} from "./composer-tool-button";

const NARROW_ACTION_ROW_RETEST_STEP_PX = 16;

function actionRowOverflow(leading: HTMLElement): number {
  let overflow = leading.scrollWidth - leading.clientWidth;

  for (const button of leading.querySelectorAll("button")) {
    overflow = Math.max(overflow, button.scrollWidth - button.clientWidth);
  }

  return overflow;
}

function useActionRowLayout(
  rowRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
) {
  const [latchedWidth, setLatchedWidth] = useState<number | null>(null);
  const awaitingResizeReportRef = useRef(false);

  useLayoutEffect(() => {
    const row = rowRef.current;

    if (!enabled || row === null) return;

    const leading = row.querySelector<HTMLElement>(
      ":scope > [data-promptbox-expanded-only]",
    );

    if (leading === null) return;

    let measuredWidth = 0;

    const measure = () => {
      const width = row.clientWidth;

      if (width === 0 || width === measuredWidth) return;
      measuredWidth = width;

      if (latchedWidth === null) {
        if (actionRowOverflow(leading) <= 1) return;
      } else if (width < latchedWidth + NARROW_ACTION_ROW_RETEST_STEP_PX) {
        return;
      }

      const next = latchedWidth === null ? width : null;

      awaitingResizeReportRef.current = next === null;
      setLatchedWidth(next);
    };

    if (typeof ResizeObserver === "undefined") {
      if (awaitingResizeReportRef.current) {
        awaitingResizeReportRef.current = false;
      } else {
        measure();
      }

      return;
    }

    awaitingResizeReportRef.current = false;

    const observer = new ResizeObserver(() => measure());

    observer.observe(row);

    return () => observer.disconnect();
  }, [enabled, latchedWidth, rowRef]);

  return enabled && latchedWidth !== null;
}

const PROMPTBOX_SELECTION_REVEAL_MARGIN = 12;

const COMPACT_PROMPT_ACTION_BUTTON_CLASS =
  "size-8 p-0 transition-[color,background-color,border-color,opacity,box-shadow,scale] [&_[data-icon-root]]:size-4 max-md:pointer-coarse:size-10";

const COMPACT_PROMPT_SEND_BUTTON_CLASS = `${COMPACT_PROMPT_ACTION_BUTTON_CLASS} rounded-full disabled:bg-surface-recessed disabled:text-subtle-foreground disabled:opacity-100`;

const RICH_PASTE_BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DIV",
  "DD",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "MAIN",
  "NAV",
  "P",
  "SECTION",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
]);

const RICH_PASTE_LIST_MARKER = "- ";

const RICH_PASTE_IGNORED_TAGS = new Set([
  "HEAD",
  "LINK",
  "META",
  "NOSCRIPT",
  "SCRIPT",
  "STYLE",
  "TITLE",
]);

function hasWhitespaceAfterPosition(
  doc: ProseMirrorNode,
  position: number,
): boolean {
  const nextNode = doc.resolve(position).nodeAfter;

  if (!nextNode) {
    return false;
  }

  if (nextNode.isText) {
    return /^\s/u.test(nextNode.text ?? "");
  }

  return nextNode.type.name === "hardBreak";
}

function mentionPillTrailingText(
  doc: ProseMirrorNode,
  position: number,
): string {
  return hasWhitespaceAfterPosition(doc, position) ? "" : " ";
}

const PROMPTBOX_HEIGHT_TRANSITION_MS = MOTION_DURATION_MS.slow;

const PASTED_TEXT_ATTACHMENT_MIN_LENGTH = 5_000;

export const DEFAULT_COMPOSER_SCOPE = {
  kind: "new-thread",
  projectId: null,
} as const;

export interface PromptSubmitOptions {
  sendNow?: true;
}

export interface PromptBoxSubmissionConfig {
  isSubmitting?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  label?: string;
  icon?: IconName;
  title?: string;
  isRunning?: boolean;
  onStop?: () => void;
  stopHint?: ReactNode;
  onModifierSubmit?: (options?: PromptSubmitOptions) => void;
  swapSubmitActions?: boolean;
  showModifierSubmitAction?: boolean;
  menuActions?: readonly ComposerSendMenuAction[];
}

function suppressTouchCompatibilityClick(ownerDocument: Document) {
  const clear = () => {
    window.clearTimeout(timeout);
    ownerDocument.removeEventListener("click", handleClick, true);
    ownerDocument.removeEventListener("pointerdown", clear, true);
    ownerDocument.removeEventListener("keydown", clear, true);
  };

  const handleClick = (event: MouseEvent) => {
    if (event.detail === 0) return;
    clear();
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const timeout = window.setTimeout(clear, 1000);
  ownerDocument.addEventListener("click", handleClick, true);
  ownerDocument.addEventListener("pointerdown", clear, true);
  ownerDocument.addEventListener("keydown", clear, true);
}

interface PromptSubmitButtonProps {
  canSubmit: boolean;
  className: string;
  disabledReason: string | undefined;
  icon: IconName | undefined;
  isBusy: boolean;
  isCompact: boolean;
  label: string | undefined;
  onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onTouchSubmit: () => void;
  title: string;
}

function PromptSubmitButton({
  canSubmit,
  className,
  disabledReason,
  icon,
  isBusy,
  isCompact,
  label,
  onClick,
  onPointerDown,
  onTouchSubmit,
  title,
}: PromptSubmitButtonProps) {
  const touchRef = useRef<{ pointerId: number; x: number; y: number } | null>(
    null,
  );

  const suppressTouchClickRef = useRef(false);

  const reasonId = useId();

  const button = (
    <Button
      aria-describedby={disabledReason ? reasonId : undefined}
      data-promptbox-submit-action=""
      type="submit"
      size={isCompact ? "icon" : "sm"}
      variant="default"
      aria-label={title}
      aria-busy={isBusy}
      disabled={!canSubmit}
      onPointerDown={(event) => {
        suppressTouchClickRef.current = false;
        touchRef.current =
          event.pointerType === "touch" && event.isPrimary && event.button === 0
            ? { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
            : null;
        onPointerDown(event);
      }}
      onPointerMove={(event) => {
        const touch = touchRef.current;

        if (
          touch &&
          touch.pointerId === event.pointerId &&
          Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > 10
        ) {
          touchRef.current = null;
          suppressTouchClickRef.current = true;
        }
      }}
      onPointerCancel={() => {
        if (touchRef.current) suppressTouchClickRef.current = true;
        touchRef.current = null;
      }}
      onPointerUp={(event) => {
        const touch = touchRef.current;
        touchRef.current = null;

        if (!touch || touch.pointerId !== event.pointerId) return;
        suppressTouchClickRef.current = true;

        if (!canSubmit) return;
        const bounds = event.currentTarget.getBoundingClientRect();

        if (
          Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > 10 ||
          event.clientX < bounds.left ||
          event.clientX >= bounds.right ||
          event.clientY < bounds.top ||
          event.clientY >= bounds.bottom
        ) {
          return;
        }

        suppressTouchCompatibilityClick(event.currentTarget.ownerDocument);
        onTouchSubmit();
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        if (suppressTouchClickRef.current && event.detail > 0) {
          event.preventDefault();

          return;
        }

        onClick(event);
      }}
      className={cn(
        className,
        label !== undefined &&
          !isCompact &&
          "size-auto h-7.5 gap-1.5 px-3 max-md:pointer-coarse:size-auto max-md:pointer-coarse:h-10",
      )}
    >
      {isBusy ? (
        <Icon name="Loading" className="size-4 animate-spin" />
      ) : (
        <>
          <Icon name={icon ?? "ArrowRight"} className="size-4" />
          {label !== undefined && !isCompact ? (
            <span data-promptbox-submit-label="">{label}</span>
          ) : null}
        </>
      )}
    </Button>
  );

  if (!disabledReason) return button;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-promptbox-submit-disabled-reason=""
          className="inline-flex shrink-0"
        >
          {button}
          <span id={reasonId} className="sr-only">
            {disabledReason}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{disabledReason}</TooltipContent>
    </Tooltip>
  );
}

export {
  INERT_TYPEAHEAD_COMMAND_CONFIG,
  type PromptVoiceConfig,
  type TypeaheadCommandConfig,
  type TypeaheadConfig,
  type TypeaheadMentionConfig,
};

export interface AttachmentsConfig {
  targetHostId?: string | null;
  items?: PromptDraftAttachment[];
  pendingUploads?: readonly PendingAttachmentUpload[];
  isAttaching?: boolean;
  acceptWhileUploading?: boolean;
  error?: string | null;
  onRemoveReference?: (item: PromptDraftAttachment) => void;
  onAttachFiles?: (files: File[]) => Promise<PromptDraftAttachment[]>;
  imagePreviews?: ReadonlyMap<string, string>;
  onUpdate?: (
    update: (attachments: PromptDraftAttachment[]) => PromptDraftAttachment[],
  ) => void;
  projectId?: string;
}

interface PromptBoxCompactConfig {
  isCompact: boolean;
  placeholder?: string;
}

export interface HistoryConfig {
  currentDraft: PromptDraftState;
  entries: readonly PromptDraftState[];
  onSelectEntry: (draft: PromptDraftState) => void;
  resetKey?: string | number;
}

/**
 * A prompt mode switched from an empty prompt. Typing `trigger` into an empty
 * prompt turns it on without inserting the character; Backspace in an empty
 * prompt turns it off again.
 */
export interface PromptBoxInputMode {
  trigger: string;
  active: boolean;
  onActiveChange: (active: boolean) => void;
}

export interface PromptBoxHandle {
  focusEnd: () => void;
  clearEditor: () => void;
  captureHeightForLayoutChange: () => void;
  insertTextAtCursor: (text: string) => void;
  insertTypedText: (text: string) => void;
  sendVoiceTranscript: (text: string) => void;
  getTextBeforeCursor: () => string | undefined;
  playVoiceCompletionTransition: () => Promise<void>;
  openAttachmentPicker: () => void;
  applyPromptAction: (action: PromptBoxAction) => void;
}

export type { PromptBoxAction } from "./PromptBoxActionsMenu";

export type MentionMenuPlacement = "top" | "bottom";

export type PromptBoxPlusMenu = "inline" | "attachments" | "none";

export type { PromptBoxSurface } from "./prompt-box-surface";

interface PromptBoxInternalProps {
  id?: string;
  value: string;
  mentionRanges: readonly PromptTextMention[];
  onChange: (value: string, mentionRanges: PromptTextMention[]) => void;
  draftController?: PromptDraftController;
  draftStructure?: PromptDraftStructuralSnapshot;
  onSubmit: (options?: PromptSubmitOptions) => void;
  /** The enclosing form owns submission. Plain Enter always writes a newline. */
  replyField?: { label: string; disabled: boolean };
  onEscape?: () => void;
  blurOnPointerSubmit?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  yieldsExistingFocus?: () => boolean;
  textEffects?: readonly ComposerTextEffectSource[];
  header?: ReactNode;
  modeHeader?: ReactNode;
  leading?: ReactNode;
  plusMenu?: PromptBoxPlusMenu;
  chatMenu?: PromptBoxChatMenu;
  footerStart?: ReactNode;
  machineAccessory?: ReactNode;
  submitAccessory?: ReactNode;
  contextIndicator?: ReactNode;
  submission?: PromptBoxSubmissionConfig;
  typeahead: TypeaheadConfig;
  mentionMenuPlacement: MentionMenuPlacement;
  attachments?: AttachmentsConfig;
  promptActions?: readonly PromptBoxAction[];
  suppressPluginComposerCustomizations?: boolean;
  suppressSuggestion?: boolean;
  onFocusCommand?: () => void;
  editorLayout?: ComposerEditorLayout;
  compact?: PromptBoxCompactConfig;
  surface?: PromptBoxSurface;
  heightAnimationKey?: string | number;
  history?: HistoryConfig;
  inputMode?: PromptBoxInputMode;
  voice?: PromptVoiceConfig;
  promptBoxRef?: Ref<PromptBoxHandle>;
  focusEndKey?: string | number;
}

interface PromptEditorValueKey {
  text: string;
  mentions: readonly PromptTextMention[];
}

interface ParsedRichClipboardValue {
  threadLinks: { text: string; literal: boolean }[];
  hasMentions: boolean;
  value: PromptEditorValue;
}

type PromptBoxMouseDownEvent = ReactMouseEvent<HTMLFormElement>;

interface PromptActionInsertionRange {
  from: number;
  to: number;
}

interface PromptActionCommand {
  serializedText: string;
  trailingText: string;
  trigger: PromptMentionCommandTrigger;
  suggestion: ProviderCommandSuggestion;
}

const PROMPTBOX_INTERACTIVE_TARGET_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "[contenteditable='true']",
  "[data-prompt-mention='true']",
  "[role='button']",
  "[role='link']",
  "[role='menuitem']",
  "[role='option']",
].join(",");

export function arePromptEditorValuesEqual(
  left: PromptEditorValueKey | null,
  right: PromptEditorValueKey,
): boolean {
  if (left === null) return false;

  if (left.text !== right.text) return false;

  if (left.mentions === right.mentions) return true;

  if (left.mentions.length !== right.mentions.length) return false;

  for (let index = 0; index < left.mentions.length; index += 1) {
    const leftMention = left.mentions[index]!;
    const rightMention = right.mentions[index]!;

    if (leftMention === rightMention) continue;

    if (
      leftMention.start !== rightMention.start ||
      leftMention.end !== rightMention.end
    ) {
      return false;
    }

    if (
      leftMention.resource !== rightMention.resource &&
      JSON.stringify(leftMention.resource) !==
        JSON.stringify(rightMention.resource)
    ) {
      return false;
    }
  }

  return true;
}

function goalSubmitLabel(objective: string): string {
  switch (objective) {
    case "clear":
      return "Clear goal";
    case "pause":
      return "Pause goal";
    case "resume":
      return "Resume goal";
    default:
      return "Set goal";
  }
}

function normalizePastedPlainText(text: string): string {
  return text.replace(/\r\n?/gu, "\n");
}

function promptActionCommandMentionsFromText(
  text: string,
  actions: readonly PromptBoxAction[] | undefined,
): PromptTextMention[] {
  const mentions: PromptTextMention[] = [];

  for (const action of actions ?? []) {
    const commandAction = promptActionCommandFromAction(action);

    if (commandAction === null) {
      continue;
    }

    let searchStart = 0;

    while (searchStart < text.length) {
      const start = text.indexOf(commandAction.serializedText, searchStart);

      if (start === -1) {
        break;
      }

      const end = start + commandAction.serializedText.length;
      const before = start === 0 ? "" : text[start - 1]!;
      const after = end >= text.length ? "" : text[end]!;
      const hasTokenBoundaryBefore = before === "" || /\s/u.test(before);
      const hasTokenBoundaryAfter = after === "" || /\s/u.test(after);

      if (hasTokenBoundaryBefore && hasTokenBoundaryAfter) {
        mentions.push({
          start,
          end,
          resource: promptCommandResourceFromSuggestion({
            suggestion: commandAction.suggestion,
            trigger: commandAction.trigger,
          }),
        });
      }

      searchStart = end;
    }
  }

  return mentions.sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
}

function mergePromptTextMentions(
  baseMentions: readonly PromptTextMention[],
  additionalMentions: readonly PromptTextMention[],
): PromptTextMention[] {
  const merged = [...baseMentions].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );

  for (const additionalMention of additionalMentions) {
    const overlapsExisting = merged.some(
      (mention) =>
        additionalMention.start < mention.end &&
        additionalMention.end > mention.start,
    );

    if (!overlapsExisting) {
      merged.push(additionalMention);
    }
  }

  return merged.sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
}

function withPromptActionCommandMentions(
  value: PromptEditorValue,
  promptActions: readonly PromptBoxAction[] | undefined,
): PromptEditorValue {
  const promptActionMentions = promptActionCommandMentionsFromText(
    value.text,
    promptActions,
  );

  if (promptActionMentions.length === 0) {
    return value;
  }

  return {
    ...value,
    mentions: mergePromptTextMentions(value.mentions, promptActionMentions),
  };
}

function promptEditorValueFromPlainText(
  text: string,
  promptActions?: readonly PromptBoxAction[],
): PromptEditorValue {
  const normalizedText = normalizePastedPlainText(text);

  return withPromptActionCommandMentions(
    {
      text: normalizedText,
      mentions: [],
    },
    promptActions,
  );
}

function promptEditorSliceHasBlockquote(slice: Slice): boolean {
  let hasBlockquote = false;
  slice.content.descendants((node) => {
    if (node.type.name === "blockquote") {
      hasBlockquote = true;

      return false;
    }

    return true;
  });

  return hasBlockquote;
}

function plainTextHasQuoteLine(text: string): boolean {
  return normalizePastedPlainText(text)
    .split("\n")
    .some((line) => line === ">" || line.startsWith("> "));
}

function trimTrailingPromptNewlines(
  value: PromptEditorValue,
): PromptEditorValue {
  const text = value.text.replace(/\n+$/u, "");

  if (text.length === value.text.length) {
    return value;
  }

  return {
    text,
    mentions: value.mentions.filter((mention) => mention.end <= text.length),
  };
}

function promptEditorValueFromRichHtml(html: string): ParsedRichClipboardValue {
  const document = new DOMParser().parseFromString(html, "text/html");
  let text = "";
  let hasMentions = false;
  let listMarkerPending = false;
  const mentions: PromptTextMention[] = [];
  const literalRanges: { from: number; to: number }[] = [];

  const flushListMarker = () => {
    if (!listMarkerPending) {
      return;
    }

    listMarkerPending = false;
    text += RICH_PASTE_LIST_MARKER;
  };

  const appendText = (appendedText: string, literal = false) => {
    if (appendedText.length === 0) {
      return;
    }

    flushListMarker();

    if (literal)
      literalRanges.push({
        from: text.length,
        to: text.length + appendedText.length,
      });
    text += appendedText;
  };

  const appendNewline = () => {
    text = text.replace(/[ \t]+$/u, "");

    if (text.length > 0 && !text.endsWith("\n")) {
      text += "\n";
    }
  };

  const appendCollapsedText = (rawText: string, literal: boolean) => {
    const collapsedText = rawText.replace(/\s+/gu, " ");

    if (collapsedText.trim().length === 0) {
      if (listMarkerPending) {
        return;
      }

      if (text.length > 0 && !/[\s]$/u.test(text)) {
        appendText(" ");
      }

      return;
    }

    appendText(collapsedText, literal);
  };

  const appendClipboardMention = (element: Element): boolean => {
    const payload = parsePromptMentionClipboardElement({ element });

    if (!payload) {
      return false;
    }

    flushListMarker();
    const start = text.length;
    appendText(payload.serializedText);
    mentions.push({
      start,
      end: text.length,
      resource: payload.resource,
    });
    hasMentions = true;

    return true;
  };

  const visitChildren = (
    node: Node,
    preserveWhitespace: boolean,
    literal = false,
  ) => {
    for (const childNode of node.childNodes) {
      visitNode(childNode, preserveWhitespace, literal);
    }
  };

  const visitNode = (
    node: Node,
    preserveWhitespace: boolean,
    literal: boolean,
  ) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const rawText = node.textContent ?? "";

      if (preserveWhitespace) {
        appendText(normalizePastedPlainText(rawText), literal);

        return;
      }

      appendCollapsedText(rawText, literal);

      return;
    }

    if (!(node instanceof Element)) {
      visitChildren(node, preserveWhitespace, literal);

      return;
    }

    const tagName = node.tagName.toUpperCase();
    literal ||=
      tagName === "CODE" ||
      tagName === "BLOCKQUOTE" ||
      (tagName === "A" &&
        node.getAttribute("href") !== node.textContent?.trim());

    if (RICH_PASTE_IGNORED_TAGS.has(tagName)) {
      return;
    }

    if (appendClipboardMention(node)) {
      return;
    }

    if (tagName === "BR") {
      appendNewline();

      return;
    }

    if (tagName === "PRE") {
      appendNewline();
      appendText(normalizePastedPlainText(node.textContent ?? ""), true);
      appendNewline();

      return;
    }

    if (tagName === "LI") {
      appendNewline();
      listMarkerPending = true;
      visitChildren(node, preserveWhitespace, literal);
      listMarkerPending = false;
      appendNewline();

      return;
    }

    if (RICH_PASTE_BLOCK_TAGS.has(tagName)) {
      appendNewline();
      visitChildren(node, preserveWhitespace, literal);
      appendNewline();

      return;
    }

    visitChildren(node, preserveWhitespace, literal);
  };

  visitChildren(document.body, false);

  const threadLinks = findPastedThreadLinkCandidates({
    text,
    origins: appLinkOrigins(),
  }).map((link) => ({
    text: link.text,
    literal: literalRanges.some(
      (range) => range.from < link.to && range.to > link.from,
    ),
  }));

  if (hasMentions) {
    const trimmedText = text.replace(/\n+$/u, "");

    return {
      hasMentions,
      threadLinks,
      value: {
        text: trimmedText,
        mentions: mentions.filter(
          (mention) =>
            mention.start >= 0 &&
            mention.end > mention.start &&
            mention.end <= trimmedText.length,
        ),
      },
    };
  }

  return {
    hasMentions,
    threadLinks,
    value: {
      text: text
        .replace(/[ \t]+\n/gu, "\n")
        .replace(/\n{3,}/gu, "\n\n")
        .replace(/^\n+/u, "")
        .replace(/\n+$/u, ""),
      mentions: [],
    },
  };
}

function promptEditorValueFromClipboardPaste(
  clipboardData: DataTransfer | null,
  promptActions?: readonly PromptBoxAction[],
  richValue?: ParsedRichClipboardValue | null,
): PromptEditorValue | null {
  if (richValue?.hasMentions) {
    return withPromptActionCommandMentions(richValue.value, promptActions);
  }

  const plainText = clipboardData?.getData("text/plain") ?? "";

  if (plainText.length > 0) {
    return promptEditorValueFromPlainText(plainText, promptActions);
  }

  return richValue?.value ?? null;
}

function runAfterClipboardCut(callback: () => void): void {
  if (typeof queueMicrotask === "function") {
    queueMicrotask(callback);

    return;
  }

  setTimeout(callback, 0);
}

function revealPromptEditorSelection(
  editor: Editor,
  scrollContainer: HTMLElement,
): void {
  if (scrollContainer.scrollHeight <= scrollContainer.clientHeight) return;

  const scrollContainerRect = scrollContainer.getBoundingClientRect();

  if (scrollContainerRect.height <= 0) return;

  let selectionRect: ReturnType<Editor["view"]["coordsAtPos"]>;

  try {
    selectionRect = editor.view.coordsAtPos(editor.state.selection.head);
  } catch {
    return;
  }

  const topInset =
    parseFloat(getComputedStyle(scrollContainer).scrollPaddingTop) || 0;

  const topOverflow =
    selectionRect.top -
    scrollContainerRect.top -
    Math.max(PROMPTBOX_SELECTION_REVEAL_MARGIN, topInset);

  if (topOverflow < 0) {
    scrollContainer.scrollTop = Math.max(
      0,
      scrollContainer.scrollTop + topOverflow,
    );

    return;
  }

  const bottomOverflow =
    selectionRect.bottom -
    scrollContainerRect.bottom +
    PROMPTBOX_SELECTION_REVEAL_MARGIN;

  if (bottomOverflow > 0) {
    scrollContainer.scrollTop += bottomOverflow;
  }
}

function isPromptBoxChromeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;

  return target.closest(PROMPTBOX_INTERACTIVE_TARGET_SELECTOR) === null;
}

function promptActionTextImmediatelyBeforeCursor(
  editor: Editor,
  actionText: string,
): boolean {
  if (!editor.state.selection.empty) {
    return false;
  }

  const before = editor.state.doc.textBetween(
    0,
    editor.state.selection.from,
    "\n",
    "\n",
  );

  return before.endsWith(actionText);
}

function withLeadingCommand(
  value: { text: string; mentions: readonly PromptTextMention[] },
  command: PromptActionCommand,
): PromptEditorValue {
  const leadingCommand = value.mentions.find(
    (mention) =>
      mention.resource.kind === "command" &&
      mention.resource.source === "command" &&
      mention.start === 0,
  );

  const rest = value.text.slice(leadingCommand?.end ?? 0).trimStart();
  const prefix = `${command.serializedText}${command.trailingText}`;
  const shift = prefix.length - (value.text.length - rest.length);

  return {
    text: `${prefix}${rest}`,
    mentions: [
      {
        start: 0,
        end: command.serializedText.length,
        resource: promptCommandResourceFromSuggestion({
          suggestion: command.suggestion,
          trigger: command.trigger,
        }),
      },
      ...value.mentions
        .filter((mention) => mention !== leadingCommand)
        .map((mention) => ({
          ...mention,
          start: mention.start + shift,
          end: mention.end + shift,
        })),
    ],
  };
}

function skillsTriggerInsertionRange(
  editor: Editor,
  action: PromptBoxAction,
  triggers: readonly TypeaheadTrigger[],
): PromptActionInsertionRange | null {
  const selection = editor.state.selection;

  if (!selection.empty) {
    return { from: selection.from, to: selection.to };
  }

  if (promptActionTextImmediatelyBeforeCursor(editor, action.text)) {
    return null;
  }

  const activeTrigger = findActiveTrigger(editor, triggers);

  if (
    activeTrigger !== null &&
    activeTrigger.kind === "command" &&
    activeTrigger.char === action.text &&
    activeTrigger.to === selection.from
  ) {
    return null;
  }

  return { from: selection.from, to: selection.to };
}

function promptActionCommandFromAction(
  action: PromptBoxAction,
): PromptActionCommand | null {
  if (action.kind === "skills" || !action.command) {
    return null;
  }

  const { trigger, name, trailingText } = action.command;
  const serializedText = `${trigger}${name}`;

  return {
    serializedText,
    trailingText,
    trigger,
    suggestion: {
      kind: "command",
      name,
      source: "command",
      origin: "user",
      description: null,
      argumentHint: null,
    },
  };
}

export function suppressPromptEditorAnchorActivation(event: Event): boolean {
  if (!(event.target instanceof Element)) return false;

  if (event.target.closest("a[href]") === null) return false;

  event.preventDefault();
  event.stopPropagation();

  return true;
}

function focusEditorAtEnd(editor: Editor): void {
  const transaction = editor.state.tr
    .setSelection(TextSelection.atEnd(editor.state.doc))
    .scrollIntoView();

  editor.view.dispatch(transaction);
  editor.view.focus();
}

const SAFARI_POST_COMPOSITION_KEYDOWN_WINDOW_MS = 500;

function isIPadOSWebKit(): boolean {
  if (typeof navigator === "undefined") return false;

  const isAppleWebKit =
    /Apple Computer/u.test(navigator.vendor) &&
    /\bAppleWebKit\//u.test(navigator.userAgent);

  const isIPad =
    navigator.platform === "iPad" ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 2);

  return isAppleWebKit && isIPad;
}

function withSkippedEditorChange(
  skipRef: { current: boolean },
  fn: () => void,
): void {
  skipRef.current = true;

  try {
    fn();
  } finally {
    skipRef.current = false;
  }
}

function usePostCompositionKeyDownEvents(): WeakSet<KeyboardEvent> {
  const [events] = useState(() => new WeakSet<KeyboardEvent>());

  return events;
}

function isDirectKeyboardEdit(event: InputEvent): boolean {
  if (event.isComposing || event.defaultPrevented) return false;

  switch (event.inputType) {
    case "insertText":
      return event.data !== null && /^.$/u.test(event.data);
    case "deleteContentBackward":
    case "deleteContentForward":
    case "insertLineBreak":
    case "insertParagraph":
      return true;
    default:
      return false;
  }
}

function isIPadHardwareEnterCandidate(event: KeyboardEvent): boolean {
  return (
    event.key === "Enter" &&
    (event.code === "Enter" || event.code === "NumpadEnter")
  );
}

const noopDraftSubscribe = () => () => {};

const getNullDraft = (): PromptDraftState | null => null;

export const PromptBoxInternal = memo(function PromptBoxInternal({
  id,
  value: draftText,
  mentionRanges: draftMentions,
  onChange: changeDraft,
  draftController,
  draftStructure,
  onSubmit: onDefaultSubmit,
  replyField,
  onEscape,
  blurOnPointerSubmit = false,
  placeholder = "Ask anything. @ to mention files, folders, or sections",
  autoFocus = true,
  yieldsExistingFocus,
  textEffects,
  header,
  modeHeader,
  leading,
  plusMenu = "inline",
  chatMenu,
  footerStart,
  machineAccessory = null,
  submitAccessory,
  contextIndicator,
  submission = {},
  typeahead,
  mentionMenuPlacement,
  attachments: attachmentConfig = {},
  promptActions,
  suppressPluginComposerCustomizations = false,
  suppressSuggestion = false,
  onFocusCommand,
  editorLayout = "thread",
  compact,
  surface = "raised",
  heightAnimationKey,
  history,
  inputMode,
  voice,
  promptBoxRef,
  focusEndKey,
}: PromptBoxInternalProps) {
  const focusComposerShortcut = useAppCommandShortcut("composer.focus");

  const subscribeGoalDraft =
    !replyField &&
    draftController !== undefined &&
    draftStructure?.isGoalDraft === true;

  const liveGoalDraft = useSyncExternalStore(
    subscribeGoalDraft ? draftController.subscribe : noopDraftSubscribe,
    subscribeGoalDraft ? draftController.getCurrent : getNullDraft,
    getNullDraft,
  );

  const rawDraftText = liveGoalDraft ? liveGoalDraft.text : draftText;

  const rawDraftMentions = liveGoalDraft
    ? liveGoalDraft.mentions
    : draftMentions;

  const goal = replyField
    ? null
    : parseGoalPrompt(rawDraftText, rawDraftMentions);

  const goalMode =
    goal !== null && (goal.leading !== undefined || /\s$/u.test(goal.prefix));

  const activeDraftController = goalMode ? undefined : draftController;
  const prefix = goalMode ? goal.prefix : "";
  const value = rawDraftText.slice(prefix.length);
  const catalog = typeahead.skillCatalog ?? typeahead.command.suggestions;

  const mentionRanges = useMemo(() => {
    if (!prefix) return rawDraftMentions;

    const body = rawDraftMentions
      .filter((item) => item.start >= prefix.length)
      .map((item) => ({
        ...item,
        start: item.start - prefix.length,
        end: item.end - prefix.length,
      }));

    return mergePromptTextMentions(
      body,
      goalSkillMentions(value, catalog).filter(
        (item) => item.end < value.length,
      ),
    );
  }, [rawDraftMentions, prefix, value, catalog]);

  function onChange(text: string, mentions: PromptTextMention[]) {
    if (!prefix) {
      changeDraft(text, mentions);

      return;
    }

    const leading = goal?.leading;
    const storedPrefix = /\s$/u.test(prefix) ? prefix : prefix + " ";
    changeDraft(storedPrefix + text, [
      ...(leading ? [leading] : []),
      ...mentions.map((item) => ({
        ...item,
        start: item.start + storedPrefix.length,
        end: item.end + storedPrefix.length,
      })),
    ]);
  }

  const goalLabel = goalMode ? goalSubmitLabel(goal.objective) : undefined;

  const {
    isSubmitting = false,
    disabled: submissionDisabled = false,
    disabledReason: submissionDisabledReason,
    label: submitLabel,
    icon: submitIcon,
    title: submitTitle = "Submit (Enter)",
    isRunning = false,
    onStop,
    stopHint,
    onModifierSubmit: onDefaultModifierSubmit,
    swapSubmitActions = false,
    showModifierSubmitAction = false,
    menuActions,
  } = submission;

  const draftSubmitAction = { onSubmit: onDefaultSubmit, requiresInput: true };

  const immediateSubmitAction = {
    onSubmit: onDefaultModifierSubmit,
    requiresInput: false,
  };

  const [primarySubmitAction, modifierSubmitAction] = swapSubmitActions
    ? [immediateSubmitAction, draftSubmitAction]
    : [draftSubmitAction, immediateSubmitAction];

  const { onSubmit } = primarySubmitAction;
  const { onSubmit: onModifierSubmit } = modifierSubmitAction;

  const {
    errorMessage: mentionErrorMessage,
    onQueryChange: onMentionQueryChange,
    resolveLink: mentionResolveLink,
  } = typeahead.mention;

  const {
    errorMessage: commandErrorMessage,
    onQueryChange: onCommandQueryChange,
  } = typeahead.command;

  const {
    items: attachments = [],
    pendingUploads,
    isAttaching = false,
    acceptWhileUploading = false,
    error: attachmentError = null,
    onAttachFiles: uploadFiles,
    imagePreviews,
    onUpdate: onUpdateAttachments,
    projectId: attachmentProjectId,
    targetHostId: attachmentTargetHostId = null,
  } = attachmentConfig;

  const onAttachFiles = replyField?.disabled
    ? undefined
    : (uploadFiles ?? (imagePreviews ? "local-images" : undefined));

  const { localHostId } = useHostDaemon();
  const openAttachment = useAttachmentOpener();

  const resolveEditorMentionLink = useCallback<PromptMentionLinkResolver>(
    (resource) => {
      if (resource.kind !== "attachment") {
        return mentionResolveLink?.(resource) ?? null;
      }

      const attachment = attachments.find(
        (item) => item.path === resource.path,
      );

      const projectId = attachment?.sourceProjectId ?? attachmentProjectId;

      if (
        !attachment ||
        !openAttachment ||
        !projectId ||
        !isProjectAttachmentPath(attachment)
      ) {
        return null;
      }

      return () =>
        openAttachment({
          name: attachment.name,
          path: attachment.path,
          projectId,
        });
    },
    [attachmentProjectId, attachments, mentionResolveLink, openAttachment],
  );

  const isPointerCoarse = usePointerCoarse();
  const isIPadOSWebKitDevice = useMemo(() => isIPadOSWebKit(), []);
  const editorEnterKeyHint = isPointerCoarse || replyField ? "enter" : "send";
  const formRef = useRef<HTMLFormElement>(null);
  const typeaheadMenuRef = useRef<HTMLDivElement>(null);

  const reportQueuedEditorTypeaheadLayout = useContext(
    QueuedEditorTypeaheadLayoutContext,
  );

  const blurAfterPointerSubmitRef = useRef(false);
  const heightAnimationFromRef = useRef<number | null>(null);

  const capturePromptBoxHeight = useCallback(() => {
    const formElement = formRef.current;
    heightAnimationFromRef.current =
      formElement?.getBoundingClientRect().height ?? null;
  }, []);

  const editorRef = useRef<Editor | null>(null);

  const nativePasteFormattingRef = useRef(
    new WeakMap<ClipboardEvent, boolean>(),
  );

  const nativeFilesPendingRef = useRef(false);
  const pasteWithoutFormattingRef = useRef(false);
  const threadTitleResources = useThreadTitleMentionResources();
  const queryClient = useContext(QueryClientContext);

  const threadLinkCacheRef = useLatestRef({
    threadTitleResources,
    queryClient,
  });

  const editorScrollContainerRef = useRef<HTMLDivElement>(null);
  const revealSelectionFrameRef = useRef<number | null>(null);
  const promptActionFocusFrameRef = useRef<number | null>(null);
  const pendingFocusEndRef = useRef(false);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const valueRef = useLatestRef(value);
  const mentionRangesRef = useLatestRef(mentionRanges);
  const onChangeRef = useLatestRef(onChange);
  const draftControllerRef = useLatestRef(activeDraftController);

  const onEditorSyncRef = useLatestRef(
    activeDraftController?.syncEditorTextAndMentions,
  );

  const historyRef = useLatestRef(history);
  const attachmentsRef = useLatestRef(attachments);
  const editorSyncTokenRef = useRef<symbol | null>(null);

  if (editorSyncTokenRef.current === null) {
    editorSyncTokenRef.current = Symbol("prompt-editor-sync");
  }

  const getCurrentDraft = useCallback((): PromptEditorValueKey => {
    const controller = draftControllerRef.current;

    if (controller !== undefined) {
      const current = controller.getCurrent();

      return { text: current.text, mentions: current.mentions };
    }

    return { text: valueRef.current, mentions: mentionRangesRef.current };
  }, [draftControllerRef, mentionRangesRef, valueRef]);

  const getCurrentFullDraft = useCallback((): PromptDraftState => {
    const controller = draftControllerRef.current;

    if (controller !== undefined) {
      return controller.getCurrent();
    }

    return (
      historyRef.current?.currentDraft ?? {
        ...emptyPromptDraftState(),
        text: valueRef.current,
        mentions: [...mentionRangesRef.current],
        attachments: attachmentsRef.current,
      }
    );
  }, [
    attachmentsRef,
    draftControllerRef,
    historyRef,
    mentionRangesRef,
    valueRef,
  ]);

  const inputModeRef = useLatestRef(inputMode);
  const skipEditorChangeRef = useRef(false);
  const lastSyncedEditorValueRef = useRef<PromptEditorValueKey | null>(null);
  const lastSyncedEditorRef = useRef<Editor | null>(null);

  const handleEditorKeyDownRef = useRef<
    (event: KeyboardEvent, isOriginalIPadHardwareEnter?: boolean) => boolean
  >(() => false);

  const compositionEndedAtRef = useRef(Number.NEGATIVE_INFINITY);
  const postCompositionKeyDownEvents = usePostCompositionKeyDownEvents();
  const dispatchAppCommandKey = useAppCommandKeyDispatch();
  const [activeImageKey, setActiveImageKey] = useState<string | null>(null);

  const [expandedImageIndex, setExpandedImageIndex] = useState<number | null>(
    null,
  );

  const [activeHistoryIndex, setActiveHistoryIndex] = useState<number | null>(
    null,
  );

  const [temporaryHistoryDraft, setTemporaryHistoryDraft] =
    useState<PromptDraftState | null>(null);

  const [recalledHistoryDraft, setRecalledHistoryDraft] =
    useState<PromptDraftState | null>(null);

  const hasActiveHistorySessionRef = useRef(false);

  const {
    showVoiceActionGroup,
    renderedVoiceActionState,
    isVoiceActionPresent,
    isVoiceActionVisible,
    voiceActionTransition,
    exitVoiceAction,
    playVoiceCompletionTransition,
  } = useVoiceActionTransition(voice);

  const hasAnyText =
    !goalMode && draftStructure ? draftStructure.hasAnyText : value.length > 0;

  const hasNonWhitespaceText =
    !goalMode && draftStructure
      ? draftStructure.hasNonWhitespaceText
      : /\S/u.test(value);

  const hasAnyMention =
    !goalMode && draftStructure
      ? draftStructure.hasAnyMention
      : mentionRanges.length > 0;

  const inputEmpty = attachments.length === 0 && !hasNonWhitespaceText;

  const compactRequested =
    !goalMode &&
    compact?.isCompact === true &&
    (!showVoiceActionGroup || (inputEmpty && !pendingUploads?.length));

  const effectivePlaceholder = goalMode
    ? "What should the agent accomplish?"
    : compactRequested
      ? (compact.placeholder ?? placeholder)
      : placeholder;

  const editorLabel = replyField?.label ?? effectivePlaceholder;
  const isCompactViewport = useIsCompactViewport();
  const minHeight = isCompactViewport ? 44 : 40;

  const actionRowRef = useRef<HTMLDivElement>(null);

  const pluginComposerHost = usePluginComposerHost();

  const pluginInputLocked = useComposerInputLock(
    pluginComposerHost?.textEffectKey ?? null,
  );

  const composerInputLocked =
    pluginInputLocked || replyField?.disabled === true;

  const focusScopeKey = history?.resetKey;

  const {
    suggestion,
    suggestionCardMode,
    suggestionEngaged,
    engageSuggestion,
    setSuggestionEngagedKey,
    setSentSuggestion,
    suggestionAvailable,
    readySuggestion,
    suggestionVisible,
    suggestionOverlayShown,
    suggestionReveal,
    handleEditorScrollPointerDown,
    insertSuggestion,
  } = useComposerSuggestionController({
    suggestionKey: pluginComposerHost?.textEffectKey ?? null,
    pluginComposerHost,
    value,
    hasText: hasAnyText,
    attachments,
    pendingUploads,
    composerInputLocked,
    inputModeActive: inputMode?.active === true,
    showVoiceActionGroup,
    showCompactLayout: compactRequested,
    focusScopeKey,
    suppressSuggestion:
      goalMode ||
      suppressSuggestion ||
      Boolean(voice?.pendingTranscriptions?.length),
  });

  const showCompactLayout = compactRequested && readySuggestion === null;

  const narrowActionRow = useActionRowLayout(
    actionRowRef,
    !showCompactLayout && !isCompactViewport && plusMenu !== "attachments",
  );

  const editorPlaceholder = suggestionOverlayShown ? "" : effectivePlaceholder;
  const placeholderRef = useLatestRef(editorPlaceholder);

  const composerLayout = showCompactLayout ? "compact" : "expanded";

  const localComposerStaticView = usePluginComposerStaticViewModel({
    scope: pluginComposerHost?.scope ?? DEFAULT_COMPOSER_SCOPE,
    layout: composerLayout,
    isRunning,
    isSubmitting,
  });

  const localComposerView = usePluginComposerViewModel({
    scope: pluginComposerHost?.scope ?? DEFAULT_COMPOSER_SCOPE,
    layout: composerLayout,
    text: value,
    attachmentCount: attachments.length,
    isRunning,
    isSubmitting,
  });

  const inheritedView = useOptionalPluginComposerView({
    subscribeHostDraft: activeDraftController === undefined,
  });

  const composerView = suppressPluginComposerCustomizations
    ? localComposerView
    : (inheritedView ?? localComposerView);

  const composerStaticView = useMemo(
    () =>
      suppressPluginComposerCustomizations || inheritedView === undefined
        ? localComposerStaticView
        : {
            scope: inheritedView.scope,
            layout: inheritedView.layout,
            run: inheritedView.run,
          },
    [
      inheritedView,
      localComposerStaticView,
      suppressPluginComposerCustomizations,
    ],
  );

  const composerViewRef = useLatestRef(composerView);
  const composerStaticViewRef = useLatestRef(composerStaticView);
  const composerScopeKey = composerScopeIdentity(composerStaticView.scope);

  const resolvedComposerEditor = useResolvedComposerEditor(
    suppressPluginComposerCustomizations ? null : composerStaticView.scope.kind,
  );

  const pluginRichTextContributions = useMemo(() => {
    const sources: PromptDecorationSource[] = [];
    const observers: PromptDraftObserver[] = [];

    for (const contribution of resolvedComposerEditor.effects) {
      sources.push({
        id: `${contribution.pluginId}/${contribution.customizationId}`,
        generation: contribution.generation,
        pluginId: contribution.pluginId,
        effects: contribution.effects,
      });
    }

    for (const contribution of resolvedComposerEditor.observers) {
      observers.push({
        id: `${contribution.pluginId}/${contribution.customizationId}`,
        getView: () => {
          const controller = draftControllerRef.current;

          if (controller === undefined) return composerViewRef.current;

          const currentDraft = controller.getCurrent();
          const attachmentCount = currentDraft.attachments.length;

          return {
            ...composerStaticViewRef.current,
            draft: {
              text: currentDraft.text,
              isEmpty: isComposerDraftEmpty(currentDraft.text, attachmentCount),
              attachmentCount,
            },
          };
        },
        onDraftChange: contribution.onDraftChange,
      });
    }

    for (const effectSource of textEffects ?? []) {
      const className = effectSource.effect.className;

      if (className.length === 0) continue;
      sources.push({
        id: `plugin-imperative:${effectSource.pluginId}:${effectSource.order}`,
        generation: effectSource.order,
        pluginId: effectSource.pluginId,
        effects: [
          {
            id: "whole-draft",
            className,
            match: (text) =>
              text.length === 0 ? [] : [{ from: 0, to: text.length }],
          },
        ],
      });
    }

    return { sources, observers };
  }, [
    composerStaticViewRef,
    composerViewRef,
    draftControllerRef,
    resolvedComposerEditor,
    textEffects,
  ]);

  const pluginDecorationSourcesRef = useLatestRef(
    pluginRichTextContributions.sources,
  );

  const pluginDraftObserversRef = useLatestRef(
    pluginRichTextContributions.observers,
  );

  const getImageAliasHighWater = useCallback(
    () =>
      draftControllerRef.current?.getCurrent().imageAliasHighWater ??
      historyRef.current?.currentDraft.imageAliasHighWater ??
      0,
    [draftControllerRef, historyRef],
  );

  const {
    nativeFilePathsRef,
    attachmentTargetHostIdRef,
    attachmentDraftKeyRef,
    onAttachFilesRef,
    setAttachmentPresenceRef,
    attachFilesWithHistory,
    attachFilesWithHistoryRef,
    removeAttachment,
    imageAnchorHandlersRef,
    insertImageAnchorAtPointRef,
  } = useAttachmentHistory({
    editorRef,
    skipEditorChangeRef,
    attachments,
    pendingUploads,
    attachmentTargetHostId,
    localHostId,
    draftKey: pluginComposerHost?.textEffectKey ?? null,
    getHighWater: getImageAliasHighWater,
    onAttachFiles,
    onUpdateAttachments,
  });

  const {
    skillPicker,
    triggerKeyRef,
    dismissedTriggerRef,
    isRestoringAppliedMentionRef,
    composerMenu,
    composerMenuRef,
    setComposerMenu,
    activeTrigger,
    projectPicker,
    setSelectedSuggestionKey,
    triggers,
    dismissComposerMenu,
    syncTriggerState,
    syncTriggerStateRef,
    activeTriggerKind,
    activeCommandQuery,
    activeSuggestions,
    selectedIndex,
    hasExplicitSelection,
    popups,
    skillSearchPopup,
    canFindSkills,
    isFindSkillsSelected,
    commandError,
    commandHasMore,
    commandIsLoadingMore,
    canLoadMoreCommands,
    loadMoreCommands,
    showTypeaheadMenu,
    popupContribution,
    popupOpen,
    composerMenuOpen,
    typeaheadMenuState,
  } = useComposerTypeaheadMenu({
    editorRef,
    typeahead,
    attachments,
    composerScopeKind: composerStaticView.scope.kind,
    goalMode,
    showVoiceActionGroup,
  });

  const resetHistorySessionRef = useRef<() => void>(() => {});
  const voiceSubmitBaselineRef = useRef<string | null>(null);
  const submitPromptRef = useRef<() => void>(() => {});
  const canSubmitRef = useRef(false);
  const showVoiceActionGroupRef = useLatestRef(showVoiceActionGroup);
  const [, setVoiceSubmitBaselineVersion] = useState(0);

  const syncEditorValue = useCallback(
    (nextValue: PromptEditorValue) => {
      lastSyncedEditorValueRef.current = nextValue;
      const syncEditor = onEditorSyncRef.current;

      if (syncEditor !== undefined) {
        syncEditor(
          nextValue.text,
          nextValue.mentions,
          editorSyncTokenRef.current ?? undefined,
        );

        const baseline = voiceSubmitBaselineRef.current;

        if (
          baseline !== null &&
          !showVoiceActionGroupRef.current &&
          nextValue.text !== baseline &&
          canSubmitRef.current
        ) {
          voiceSubmitBaselineRef.current = null;
          setVoiceSubmitBaselineVersion((v) => v + 1);
          submitPromptRef.current();
        }
      } else {
        onChangeRef.current(nextValue.text, nextValue.mentions);
      }
    },
    [onChangeRef, onEditorSyncRef, showVoiceActionGroupRef],
  );

  const resolveNativeEditorFiles = ({
    nativeResolver,
    files,
    editor: targetEditor,
    doc,
    selection,
    isFocused,
    staleMessage,
    errorMessage,
    onResolved,
  }: {
    nativeResolver: NonNullable<ReturnType<typeof getNativeFileResolver>>;
    files: File[];
    editor: Editor | null;
    doc: ProseMirrorNode;
    selection: Editor["state"]["selection"];
    isFocused: (targetEditor: Editor) => boolean;
    staleMessage: string;
    errorMessage: string;
    onResolved: (
      resolved: ReturnType<typeof partitionNativeFiles>,
      targetEditor: Editor,
    ) => void;
  }) => {
    nativeFilesPendingRef.current = true;
    const href = window.location.href;
    const draftKey = attachmentDraftKeyRef.current;
    const targetHostId = attachmentTargetHostIdRef.current;

    void nativeResolver
      .resolve(files)
      .then((classifications) => {
        if (
          targetEditor === null ||
          targetEditor.isDestroyed ||
          editorRef.current !== targetEditor ||
          !targetEditor.state.doc.eq(doc) ||
          !targetEditor.state.selection.eq(selection) ||
          !isFocused(targetEditor) ||
          window.location.href !== href ||
          attachmentDraftKeyRef.current !== draftKey ||
          attachmentTargetHostIdRef.current !== targetHostId
        ) {
          appToast.error(staleMessage);

          return;
        }

        const resolved = partitionNativeFiles(files, classifications);

        for (const file of resolved.files) {
          nativeFilePathsRef.current.set(
            file,
            resolved.paths.get(file) ?? null,
          );
        }

        onResolved(resolved, targetEditor);
      })
      .catch(() => appToast.error(errorMessage))
      .finally(() => {
        nativeFilesPendingRef.current = false;
      });
  };

  const revealEditorSelection = useCallback(() => {
    const currentEditor = editorRef.current;
    const scrollContainer = editorScrollContainerRef.current;

    if (
      !currentEditor ||
      currentEditor.isDestroyed ||
      !scrollContainer ||
      scrollContainer.scrollHeight <= scrollContainer.clientHeight
    ) {
      return;
    }

    revealPromptEditorSelection(currentEditor, scrollContainer);
  }, []);

  const scheduleRevealEditorSelection = useCallback(() => {
    if (!editorScrollContainerRef.current) return;

    if (typeof requestAnimationFrame !== "function") {
      revealEditorSelection();

      return;
    }

    if (revealSelectionFrameRef.current !== null) return;

    revealSelectionFrameRef.current = requestAnimationFrame(() => {
      revealSelectionFrameRef.current = null;
      revealEditorSelection();
    });
  }, [revealEditorSelection]);

  useEffect(() => {
    return () => {
      if (revealSelectionFrameRef.current === null) return;
      cancelAnimationFrame(revealSelectionFrameRef.current);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (promptActionFocusFrameRef.current === null) return;
      cancelAnimationFrame(promptActionFocusFrameRef.current);
    };
  }, []);

  const editorExtensions = useMemo(
    () => [
      ...promptEditorExtensions({
        getPlaceholder: () => placeholderRef.current,
        getDecorationSources: () => pluginDecorationSourcesRef.current,
        getDraftObservers: () => pluginDraftObserversRef.current,
      }),
      createPromptThreadLinkPasteExtension({
        getOrigins: () => appLinkOrigins(),
        getCachedThread: (threadId) => {
          const cache = threadLinkCacheRef.current;

          const thread =
            cache.threadTitleResources.threadById.get(threadId) ??
            cache.queryClient?.getQueryData<ThreadResponse>(
              threadQueryKey(threadId),
            );

          return thread
            ? {
                threadId,
                projectId: thread.projectId,
                label: getThreadDisplayTitle(thread),
              }
            : null;
        },
        resolveThreads: (threadIds, signal) =>
          sdk.threads.resolveMentions({ threadIds, signal }),
      }),
      AttachmentHistory.configure({
        onChange: (id, present) =>
          setAttachmentPresenceRef.current(id, present),
      }),
      PromptImageAnchorSync.configure({
        handlers: {
          resolvePending: (path) => {
            const handlers = imageAnchorHandlersRef.current;

            return handlers.resolvePending(path);
          },
          onAnchorsRemoved: (anchors) => {
            const handlers = imageAnchorHandlersRef.current;

            return handlers.onAnchorsRemoved(anchors);
          },
          onAnchorsAdded: (anchors) => {
            const handlers = imageAnchorHandlersRef.current;

            return handlers.onAnchorsAdded(anchors);
          },
        },
      }),
    ],
    [
      imageAnchorHandlersRef,
      placeholderRef,
      pluginDecorationSourcesRef,
      pluginDraftObserversRef,
      setAttachmentPresenceRef,
      threadLinkCacheRef,
    ],
  );

  const [initialDraft] = useState(() => {
    const current =
      activeDraftController !== undefined
        ? activeDraftController.getCurrent()
        : { text: value, mentions: mentionRanges };

    const draft = { text: current.text, mentions: current.mentions };

    return { draft, content: promptEditorContentFromValue(draft) };
  });

  const editorOptions: Partial<EditorOptions> = {
    extensions: editorExtensions,
    content: initialDraft.content,
    editorProps: {
      attributes: {
        "aria-label": editorLabel,
        "data-placeholder": editorPlaceholder,
        ...(onModifierSubmit
          ? { "aria-keyshortcuts": modifierSubmitShortcutAria() }
          : {}),
        autocomplete: "off",
        class: cn(
          "min-h-full whitespace-pre-wrap break-words outline-none",
          "placeholder:select-none placeholder:text-subtle-foreground",
        ),
        enterkeyhint: editorEnterKeyHint,
        ...(id ? { id } : {}),
        role: "textbox",
      },
      transformCopied: (slice, view) =>
        promptEditorCopiedSlice(slice, view.state.selection),
      clipboardTextSerializer: (slice, view) =>
        promptEditorClipboardTextFromSlice(slice, view.state.schema),
      handleDOMEvents: {
        auxclick: (_view, event) => suppressPromptEditorAnchorActivation(event),
        beforeinput: (view, event) => {
          if (
            isPointerCoarse &&
            view.editable &&
            !view.composing &&
            isDirectKeyboardEdit(event) &&
            view.dom.ownerDocument.body.hasAttribute(
              "data-software-keyboard",
            ) &&
            view.hasFocus()
          ) {
            shellHaptic("selection");
          }

          return false;
        },
        focus: () => {
          if (composerMenuRef.current?.kind === "plugin") dismissComposerMenu();

          return false;
        },
        blur: () => {
          pasteWithoutFormattingRef.current = false;

          if (getCurrentDraft().text === "") setSuggestionEngagedKey(null);

          if (composerMenuRef.current?.kind === "suggestions")
            dismissComposerMenu();

          if (dismissedTriggerRef.current) {
            dismissedTriggerRef.current = {
              ...dismissedTriggerRef.current,
              hasLeftRange: true,
            };
          }

          return false;
        },
        cut: () => {
          runAfterClipboardCut(() => {
            const currentEditor = editorRef.current;

            if (!currentEditor || currentEditor.isDestroyed) return;
            removeEmptyBlockquotes(currentEditor);
          });

          return false;
        },
        compositionend: (_view, event) => {
          if (!_view.composing) return false;
          compositionEndedAtRef.current = event.timeStamp;

          return false;
        },
        keydown: (_view, event) => {
          pasteWithoutFormattingRef.current =
            (event.metaKey || event.ctrlKey) &&
            event.shiftKey &&
            matchesAppShortcutKey(event, "v");

          if (
            !_view.editable ||
            !isIPadOSWebKitDevice ||
            !isIPadHardwareEnterCandidate(event) ||
            _view.composing ||
            event.isComposing ||
            event.keyCode === 229
          ) {
            return false;
          }

          if (
            Math.abs(event.timeStamp - compositionEndedAtRef.current) <
            SAFARI_POST_COMPOSITION_KEYDOWN_WINDOW_MS
          ) {
            compositionEndedAtRef.current = Number.NEGATIVE_INFINITY;
            postCompositionKeyDownEvents.add(event);

            return false;
          }

          return handleEditorKeyDownRef.current(event, true);
        },
        keyup: () => {
          pasteWithoutFormattingRef.current = false;

          return false;
        },
        click: (_view, event) => suppressPromptEditorAnchorActivation(event),
      },
      handleClick: () => {
        const currentEditor = editorRef.current;

        if (currentEditor) syncTriggerStateRef.current(currentEditor);

        return false;
      },
      handleKeyDown: (_view, event) => handleEditorKeyDownRef.current(event),
      handleTextInput: (_view, _from, _to, text) => {
        const mode = inputModeRef.current;

        if (
          goalMode ||
          mode === undefined ||
          mode.active ||
          text !== mode.trigger ||
          editorRef.current?.isEmpty !== true
        ) {
          return false;
        }

        mode.onActiveChange(true);

        return true;
      },
      handleDrop: (_view, event) => {
        const key = event.dataTransfer?.getData(IMAGE_ANCHOR_DRAG_TYPE);

        if (!key) return false;
        event.preventDefault();
        insertImageAnchorAtPointRef.current(key, event.clientX, event.clientY);

        return true;
      },
      handlePaste: (view, event, slice) => {
        const skipThreadLinks =
          nativePasteFormattingRef.current.get(event) ??
          pasteWithoutFormattingRef.current;

        pasteWithoutFormattingRef.current = false;
        const html = event.clipboardData?.getData("text/html") ?? "";

        let richClipboardCache:
          | ReturnType<typeof promptEditorValueFromRichHtml>
          | null
          | undefined;

        const getRichClipboard = () => {
          if (richClipboardCache === undefined) {
            richClipboardCache = html.trim()
              ? promptEditorValueFromRichHtml(html)
              : null;
          }

          return richClipboardCache;
        };

        const threadLinkMetadata = (pastedValue: PromptEditorValue) => {
          const links = getRichClipboard()?.threadLinks ?? [];

          if (!links.some((link) => link.literal))
            return { skip: skipThreadLinks };

          const pastedLinks = findPastedThreadLinkCandidates({
            text: pastedValue.text,
            origins: appLinkOrigins(),
          });

          if (
            pastedLinks.length !== links.length ||
            pastedLinks.some((link, index) => link.text !== links[index]?.text)
          )
            return { skip: true };

          return {
            skip: skipThreadLinks,
            literalLinkIndexes: links.flatMap((link, index) =>
              link.literal ? [index] : [],
            ),
          };
        };

        const attachFiles = onAttachFilesRef.current;
        const clipboardItems = Array.from(event.clipboardData?.items ?? []);

        const itemFiles = clipboardItems
          .filter((item) => item.kind === "file")
          .map((item) => item.getAsFile())
          .filter((file): file is File => file !== null);

        const pastedFiles = itemFiles.length
          ? itemFiles
          : Array.from(event.clipboardData?.files ?? []);

        const nativeResolver = getNativeFileResolver();

        if (pastedFiles.length > 0)
          observePastedFiles(pastedFiles, {
            clipboardTypes: Array.from(event.clipboardData?.types ?? []),
            nativeResolver: nativeResolver !== null,
            replayed: nativePasteFormattingRef.current.has(event),
          });

        if (
          attachFiles !== "local-images" &&
          nativeResolver !== null &&
          pastedFiles.length > 0 &&
          !nativePasteFormattingRef.current.has(event) &&
          hasNativeFilePaths(pastedFiles)
        ) {
          event.preventDefault();

          if (nativeFilesPendingRef.current) {
            appToast.error("Wait a moment, then paste the files again.");

            return true;
          }

          const targetEditor = editorRef.current;

          const data = new Map(
            Array.from(event.clipboardData?.types ?? [])
              .filter((type) => type !== "Files")
              .map((type) => [type, event.clipboardData?.getData(type) ?? ""]),
          );

          resolveNativeEditorFiles({
            nativeResolver,
            files: pastedFiles,
            editor: targetEditor,
            doc: view.state.doc,
            selection: view.state.selection,
            isFocused: (current) => current.view.hasFocus(),
            staleMessage: "The draft changed. Paste the files again.",
            errorMessage:
              "The files could not be resolved. Copy them and paste again.",
            onResolved: (resolved, current) => {
              const clipboardData = new DataTransfer();
              resolved.files.forEach((file) => clipboardData.items.add(file));

              if (resolved.directories.length > 0)
                clipboardData.setData(
                  "text/plain",
                  resolved.directories.join("\n"),
                );
              else
                data.forEach((value, type) =>
                  clipboardData.setData(type, value),
                );

              const replay = new ClipboardEvent("paste", {
                clipboardData,
                bubbles: true,
                cancelable: true,
              });

              nativePasteFormattingRef.current.set(replay, skipThreadLinks);
              current.view.dom.dispatchEvent(replay);
            },
          });

          return true;
        }

        const copiedMessage = skipThreadLinks
          ? null
          : readMessageClipboardHtml(html);

        if (copiedMessage) {
          event.preventDefault();
          editorRef.current
            ?.chain()
            .focus()
            .insertContent(
              promptEditorInlineContentFromValue({
                text: copiedMessage.text,
                mentions: [],
              }),
            )
            .setMeta("uiEvent", "paste")
            .setMeta(promptThreadLinkPasteKey, { skip: skipThreadLinks })
            .run();

          if (attachFiles) {
            if (pastedFiles.length > 0) {
              attachFilesWithHistoryRef.current(pastedFiles);
            } else {
              const editor = editorRef.current;
              const href = window.location.href;
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 30000);
              void readMessageClipboardImage(
                copiedMessage.imageUrl,
                controller.signal,
              )
                .then((file) => {
                  if (
                    editor &&
                    !editor.isDestroyed &&
                    editorRef.current === editor &&
                    window.location.href === href
                  )
                    attachFilesWithHistoryRef.current([file]);
                })
                .catch(() => {
                  if (
                    editor &&
                    !editor.isDestroyed &&
                    editorRef.current === editor &&
                    window.location.href === href
                  )
                    appToast.error("The copied image could not be attached");
                })
                .finally(() => clearTimeout(timer));
            }
          }

          return true;
        }

        const plainText = event.clipboardData?.getData("text/plain") ?? "";

        if (attachFiles && pastedFiles.length > 0) {
          event.preventDefault();
          attachFilesWithHistoryRef.current(pastedFiles);

          if (
            plainText.length === 0 &&
            pastedFiles.every((file) => file.type.startsWith("image/"))
          ) {
            return true;
          }
        } else if (
          attachFiles &&
          attachFiles !== "local-images" &&
          !replyField &&
          plainText.length >= PASTED_TEXT_ATTACHMENT_MIN_LENGTH &&
          !goalMode &&
          !(valueRef.current.trim() === "" && parseGoalPrompt(plainText, []))
        ) {
          event.preventDefault();

          const file = new File([plainText], "Pasted text.txt", {
            type: "text/plain",
          });

          attachFilesWithHistoryRef.current([file], (id, currentEditor) => {
            const previousDoc = currentEditor.state.doc;
            recordPastedTextHistory(
              currentEditor,
              id,
              promptEditorValueFromPlainText(plainText, promptActions),
            );

            if (currentEditor.state.doc.eq(previousDoc)) return;

            syncEditorValue(
              trimTrailingPromptNewlines(
                promptEditorValueFromDoc(currentEditor.state.doc),
              ),
            );
          });
          view.focus();

          return true;
        }

        const sliceHasBlockquote = promptEditorSliceHasBlockquote(slice);

        if (sliceHasBlockquote || plainTextHasQuoteLine(plainText)) {
          event.preventDefault();

          const pastedValue = trimTrailingPromptNewlines(
            sliceHasBlockquote
              ? promptEditorValueFromSlice(slice, view.state.schema)
              : promptEditorValueFromPlainText(plainText, promptActions),
          );

          if (pastedValue.text.length === 0) return true;

          const currentEditor = editorRef.current;

          const pastedContent =
            promptEditorContentFromValue(pastedValue).content ?? [];

          const previousSynced = lastSyncedEditorValueRef.current;

          currentEditor
            ?.chain()
            .focus()
            .insertContent(pastedContent)
            .setMeta("uiEvent", "paste")
            .setMeta(promptThreadLinkPasteKey, threadLinkMetadata(pastedValue))
            .run();

          if (currentEditor && !currentEditor.isDestroyed) {
            const nextSynced = lastSyncedEditorValueRef.current;

            const updatedDuringRun =
              nextSynced !== null && nextSynced !== previousSynced;

            if (!updatedDuringRun) {
              syncEditorValue(
                trimTrailingPromptNewlines(
                  promptEditorValueFromDoc(currentEditor.state.doc),
                ),
              );
            } else if (nextSynced.text.endsWith("\n")) {
              syncEditorValue(
                trimTrailingPromptNewlines({
                  text: nextSynced.text,
                  mentions: [...nextSynced.mentions],
                }),
              );
            }
          }

          return true;
        }

        const pastedValue = promptEditorValueFromClipboardPaste(
          event.clipboardData ?? null,
          promptActions,
          getRichClipboard(),
        );

        if (pastedValue === null) {
          return attachFiles !== undefined && pastedFiles.length > 0;
        }

        event.preventDefault();

        if (pastedValue.text.length === 0) return true;

        editorRef.current
          ?.chain()
          .focus()
          .insertContent(promptEditorInlineContentFromValue(pastedValue))
          .setMeta("uiEvent", "paste")
          .setMeta(promptThreadLinkPasteKey, threadLinkMetadata(pastedValue))
          .run();

        return true;
      },
    },
    onCreate({ editor: createdEditor }) {
      editorRef.current = createdEditor;
    },
    onSelectionUpdate({ editor: updatedEditor, transaction }) {
      if (transaction.docChanged) return;
      syncTriggerStateRef.current(updatedEditor);
      scheduleRevealEditorSelection();
    },
    onUpdate({ editor: updatedEditor, transaction }) {
      if (skipEditorChangeRef.current) return;
      const dismissedTrigger = dismissedTriggerRef.current;

      if (
        dismissedTrigger !== null &&
        transaction.docChanged &&
        !isRestoringAppliedMentionRef.current
      ) {
        const mappedStart = transaction.mapping.mapResult(
          dismissedTrigger.start,
          1,
        );

        dismissedTriggerRef.current = mappedStart.deleted
          ? null
          : {
              ...dismissedTrigger,
              start: mappedStart.pos,
              end: transaction.mapping.map(dismissedTrigger.end, -1),
            };
      }

      const nextValue = promptEditorValueFromDoc(updatedEditor.state.doc);

      if (hasActiveHistorySessionRef.current && !skipEditorChangeRef.current) {
        resetHistorySessionRef.current();
      }

      if (
        transaction.getMeta("uiEvent") === "paste" &&
        !replyField &&
        (goalMode || parseGoalPrompt(nextValue.text, nextValue.mentions))
      ) {
        const mentions = mergePromptTextMentions(
          nextValue.mentions,
          goalSkillMentions(nextValue.text, catalog),
        );

        lastSyncedEditorValueRef.current = nextValue;
        onChangeRef.current(nextValue.text, mentions);
      } else {
        syncEditorValue(nextValue);
      }

      syncTriggerStateRef.current(updatedEditor);

      if (transaction.getMeta("uiEvent") !== undefined) {
        scheduleRevealEditorSelection();
      }
    },
  };

  const editor = usePersistentTipTapEditor(editorOptions, {
    bindings: {
      getPlaceholder: () => placeholderRef.current,
      getDecorationSources: () => pluginDecorationSourcesRef.current,
      getDraftObservers: () => pluginDraftObserversRef.current,
      getOrigins: () => appLinkOrigins(),
      getCachedThread: (threadId) => {
        const cache = threadLinkCacheRef.current;

        const thread =
          cache.threadTitleResources.threadById.get(threadId) ??
          cache.queryClient?.getQueryData<ThreadResponse>(
            threadQueryKey(threadId),
          );

        return thread
          ? {
              threadId,
              projectId: thread.projectId,
              label: getThreadDisplayTitle(thread),
            }
          : null;
      },
      resolveThreads: (threadIds, signal) =>
        sdk.threads.resolveMentions({ threadIds, signal }),
      onAttachmentHistoryChange: (id, present) =>
        setAttachmentPresenceRef.current(id, present),
      imageAnchorHandlers: {
        resolvePending: (path) =>
          imageAnchorHandlersRef.current.resolvePending(path),
        onAnchorsRemoved: (anchors) =>
          imageAnchorHandlersRef.current.onAnchorsRemoved(anchors),
        onAnchorsAdded: (anchors) =>
          imageAnchorHandlersRef.current.onAnchorsAdded(anchors),
      },
      editorOptions,
    },
    initialContent: initialDraft.content,
  });

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const editable = !composerInputLocked && !showVoiceActionGroup;

    if (editor.isEditable !== editable) editor.setEditable(editable);
    const nextTabIndex = editable ? 0 : -1;

    if (editor.view.dom.getAttribute("tabindex") !== String(nextTabIndex)) {
      editor.view.dom.tabIndex = nextTabIndex;
    }

    if (editable) {
      if (editor.view.dom.hasAttribute("aria-readonly")) {
        editor.view.dom.removeAttribute("aria-readonly");
      }
    } else if (editor.view.dom.getAttribute("aria-readonly") !== "true") {
      editor.view.dom.setAttribute("aria-readonly", "true");
    }
  }, [composerInputLocked, editor, showVoiceActionGroup]);

  useEffect(() => {
    editorRef.current = editor?.isDestroyed ? null : editor;

    return () => {
      editorRef.current = null;
    };
  }, [editor]);

  useLayoutEffect(() => {
    if (editor && !editor.isDestroyed) cancelPromptThreadLinkPaste(editor);
  }, [
    editor,
    composerScopeKey,
    pluginComposerHost?.textEffectKey,
    focusScopeKey,
  ]);

  useLayoutEffect(() => {
    if (
      editor &&
      !editor.isDestroyed &&
      (isSubmitting || composerInputLocked)
    ) {
      cancelPromptThreadLinkPaste(editor);
    }
  }, [editor, isSubmitting, composerInputLocked]);

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;

    return registerPaneComposerFocus(editor.view.dom, () => {
      if (!editor.isDestroyed && editor.isEditable) editor.view.focus();
    });
  }, [editor]);

  const lastDecorationsRefreshRef = useRef<{
    editor: Editor;
    scopeKey: string | undefined;
    contributions: typeof pluginRichTextContributions;
  } | null>(null);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const previous = lastDecorationsRefreshRef.current;

    if (
      previous !== null &&
      previous.editor === editor &&
      previous.scopeKey === composerScopeKey &&
      previous.contributions === pluginRichTextContributions
    ) {
      return;
    }

    lastDecorationsRefreshRef.current = {
      editor,
      scopeKey: composerScopeKey,
      contributions: pluginRichTextContributions,
    };
    refreshPromptDecorations(editor);
  }, [composerScopeKey, editor, pluginRichTextContributions]);

  useLayoutEffect(() => {
    if (!pendingFocusEndRef.current) return;

    if (isPointerCoarse) {
      pendingFocusEndRef.current = false;

      return;
    }

    if (!editor || editor.isDestroyed) return;
    pendingFocusEndRef.current = false;
    focusEditorAtEnd(editor);
    scheduleRevealEditorSelection();
  }, [editor, isPointerCoarse, scheduleRevealEditorSelection]);

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;

    const dom = editor.view.dom;

    const nextKeyShortcuts = onModifierSubmit
      ? modifierSubmitShortcutAria()
      : null;

    const nextId = id ?? null;
    let shouldDispatch = false;

    if (dom.getAttribute("aria-label") !== editorLabel) {
      dom.setAttribute("aria-label", editorLabel);
      shouldDispatch = true;
    }

    if (dom.getAttribute("data-placeholder") !== editorPlaceholder) {
      dom.setAttribute("data-placeholder", editorPlaceholder);
      /** TipTap paints a separate decoration on the empty paragraph. */
      shouldDispatch = true;
    }

    if (dom.getAttribute("enterkeyhint") !== editorEnterKeyHint) {
      dom.setAttribute("enterkeyhint", editorEnterKeyHint);
    }

    if (nextKeyShortcuts === null) {
      if (dom.hasAttribute("aria-keyshortcuts")) {
        dom.removeAttribute("aria-keyshortcuts");
      }
    } else if (dom.getAttribute("aria-keyshortcuts") !== nextKeyShortcuts) {
      dom.setAttribute("aria-keyshortcuts", nextKeyShortcuts);
    }

    if (nextId === null) {
      if (dom.hasAttribute("id")) {
        dom.removeAttribute("id");
      }
    } else if (dom.getAttribute("id") !== nextId) {
      dom.setAttribute("id", nextId);
    }

    if (shouldDispatch) {
      editor.view.dispatch(editor.state.tr);
    }
  }, [
    editor,
    editorEnterKeyHint,
    editorLabel,
    editorPlaceholder,
    id,
    onModifierSubmit,
  ]);

  const isFocusedPane = useOptionalPaneContext()?.isFocused ?? true;
  const [mountedInFocusedPane] = useState(isFocusedPane);
  const resolvedAutoFocus = mountedInFocusedPane ? autoFocus : false;

  const yieldsExistingFocusRef = useLatestRef(yieldsExistingFocus);

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;

    if (!resolvedAutoFocus) {
      if (editor.view.dom.contains(document.activeElement)) {
        blurPromptEditor(editor);
      }

      return;
    }

    if (isPointerCoarse) return;

    const focusEditor = () => {
      if (editor.isDestroyed) return;
      const yieldsFocus = yieldsExistingFocusRef.current?.() === true;
      const active = document.activeElement;

      if (yieldsFocus && active !== null && active !== document.body) return;

      if (
        active?.closest("input, textarea, select, [data-sidebar-rename-editor]")
      )
        return;

      const dialog = active?.closest('[role="dialog"]');

      if (
        (dialog && !dialog.contains(editor.view.dom)) ||
        active?.matches('[aria-haspopup="dialog"][aria-expanded="true"]')
      )
        return;

      if (active?.matches("[data-sidebar-thread-id]:focus-visible")) return;
      focusEditorAtEnd(editor);
      scheduleRevealEditorSelection();
    };

    if (typeof window.requestAnimationFrame !== "function") {
      focusEditor();

      return;
    }

    const handle = window.requestAnimationFrame(focusEditor);

    return () => window.cancelAnimationFrame(handle);
  }, [
    resolvedAutoFocus,
    editor,
    focusScopeKey,
    scheduleRevealEditorSelection,
    isPointerCoarse,
    yieldsExistingFocusRef,
  ]);

  const externalRevision = draftStructure?.externalRevision;
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;

    const current =
      activeDraftController !== undefined
        ? activeDraftController.getCurrent()
        : { text: value, mentions: mentionRanges };

    const nextValue = {
      text: current.text,
      mentions: current.mentions,
    };

    const sameEditor = lastSyncedEditorRef.current === editor;

    const changed = !arePromptEditorValuesEqual(
      sameEditor ? lastSyncedEditorValueRef.current : initialDraft.draft,
      nextValue,
    );

    if (sameEditor && !changed) return;

    dismissedTriggerRef.current = null;
    triggerKeyRef.current = "";

    if (changed) {
      const nextIsEmpty =
        nextValue.text === "" && nextValue.mentions.length === 0;

      if (!nextIsEmpty || !editor.isEmpty) {
        withSkippedEditorChange(skipEditorChangeRef, () => {
          cancelPromptThreadLinkPaste(editor);
          editor.commands.setContent(promptEditorContentFromValue(nextValue));
        });
      }
    } else {
      const end = TextSelection.atEnd(editor.state.doc);

      if (!editor.state.selection.eq(end)) {
        editor.view.dispatch(editor.state.tr.setSelection(end));
      }
    }

    lastSyncedEditorValueRef.current = nextValue;
    lastSyncedEditorRef.current = editor;
    syncTriggerState(editor);
    scheduleRevealEditorSelection();
  }, [
    dismissedTriggerRef,
    activeDraftController,
    editor,
    externalRevision,
    initialDraft,
    mentionRanges,
    scheduleRevealEditorSelection,
    syncTriggerState,
    triggerKeyRef,
    value,
  ]);

  const lastFocusEndKeyRef = useRef(focusEndKey);
  useLayoutEffect(() => {
    if (focusEndKey === undefined) return;

    if (focusEndKey === lastFocusEndKeyRef.current) return;

    if (isPointerCoarse) {
      lastFocusEndKeyRef.current = focusEndKey;

      return;
    }

    if (!editor || editor.isDestroyed) return;
    lastFocusEndKeyRef.current = focusEndKey;
    focusEditorAtEnd(editor);
    scheduleRevealEditorSelection();
  }, [editor, focusEndKey, isPointerCoarse, scheduleRevealEditorSelection]);

  useLayoutEffect(() => {
    scheduleRevealEditorSelection();
  }, [minHeight, scheduleRevealEditorSelection]);

  const resetHistorySession = useCallback(() => {
    if (!hasActiveHistorySessionRef.current) return;
    hasActiveHistorySessionRef.current = false;
    setActiveHistoryIndex(null);
    setTemporaryHistoryDraft(null);
    setRecalledHistoryDraft(null);
  }, []);

  resetHistorySessionRef.current = resetHistorySession;

  useEffect(() => {
    if (!history) {
      resetHistorySession();

      return;
    }

    if (history.entries.length === 0) {
      resetHistorySession();

      return;
    }

    if (
      activeHistoryIndex !== null &&
      activeHistoryIndex >= history.entries.length
    ) {
      resetHistorySession();
    }
  }, [activeHistoryIndex, history, resetHistorySession]);

  useEffect(() => {
    resetHistorySession();
  }, [history?.resetKey, resetHistorySession]);

  useEffect(() => {
    if (!history || activeHistoryIndex === null || !recalledHistoryDraft) {
      return;
    }

    const activeHistoryEntry = history.entries[activeHistoryIndex];

    if (
      !activeHistoryEntry ||
      !arePromptDraftStatesEqual(activeHistoryEntry, recalledHistoryDraft)
    ) {
      resetHistorySession();

      return;
    }

    if (
      arePromptDraftStatesEqual(getCurrentFullDraft(), recalledHistoryDraft)
    ) {
      return;
    }

    resetHistorySession();
  }, [
    activeHistoryIndex,
    getCurrentFullDraft,
    history,
    recalledHistoryDraft,
    resetHistorySession,
  ]);

  useLayoutEffect(() => {
    const fromHeight = heightAnimationFromRef.current;
    const formElement = formRef.current;

    if (fromHeight === null || !formElement) return;
    heightAnimationFromRef.current = null;

    return glidePromptBoxHeight(formElement, fromHeight, {
      durationMs: PROMPTBOX_HEIGHT_TRANSITION_MS,
    });
  }, [heightAnimationKey, showCompactLayout]);

  const hasActivePendingVoiceTranscription =
    voice?.canPromoteOnSubmit === true &&
    (voice.pendingTranscriptions?.some(
      (job) =>
        job.phase.kind === "capturing" || job.phase.kind === "transcribing",
    ) ??
      false);

  const hasSubmittableInput =
    !inputEmpty ||
    (acceptWhileUploading && (pendingUploads?.length ?? 0) > 0) ||
    hasActivePendingVoiceTranscription;

  const onRemoveAttachment = onUpdateAttachments
    ? removeAttachment
    : attachmentConfig.onRemoveReference;

  const imageAnchorLayoutRef = useRef<{
    signature: string;
    attachments: readonly PromptDraftAttachment[];
    imagePreviews: typeof imagePreviews;
    pendingUploads: readonly PendingAttachmentUpload[] | undefined;
    result: {
      orderedAttachments: PromptDraftAttachment[];
      inlineImages: Set<PromptDraftAttachment> | undefined;
      inlineUploads: Map<string, PendingAttachmentUpload> | undefined;
      trayUploads: readonly PendingAttachmentUpload[] | undefined;
      hasUnclearImages: boolean;
    };
  } | null>(null);

  const structuralImageAnchorSignature = draftStructure?.imageAnchorSignature;

  const {
    orderedAttachments,
    inlineImages,
    inlineUploads,
    trayUploads,
    hasUnclearImages,
  } = useMemo(() => {
    if (
      (!attachments.length && !pendingUploads?.length) ||
      !hasAnyMention ||
      structuralImageAnchorSignature === ""
    ) {
      const prev = imageAnchorLayoutRef.current;

      if (
        prev !== null &&
        prev.signature === "" &&
        prev.attachments === attachments &&
        prev.imagePreviews === imagePreviews &&
        prev.pendingUploads === pendingUploads
      ) {
        return prev.result;
      }

      const result = {
        orderedAttachments: attachments,
        inlineImages: undefined,
        inlineUploads: undefined,
        trayUploads: pendingUploads,
        hasUnclearImages: false,
      };

      imageAnchorLayoutRef.current = {
        signature: "",
        attachments,
        imagePreviews,
        pendingUploads,
        result,
      };

      return result;
    }

    if (structuralImageAnchorSignature !== undefined) {
      const prev = imageAnchorLayoutRef.current;

      if (
        prev !== null &&
        prev.signature === structuralImageAnchorSignature &&
        prev.attachments === attachments &&
        prev.imagePreviews === imagePreviews &&
        prev.pendingUploads === pendingUploads
      ) {
        return prev.result;
      }
    }

    const activeDraft =
      structuralImageAnchorSignature !== undefined
        ? getCurrentDraft()
        : { text: value, mentions: mentionRanges };

    const imageAnchorMentions: Array<{
      start: number;
      resource: { kind: "attachment"; path: string; label: string };
    }> = [];

    for (const mention of activeDraft.mentions) {
      if (
        mention.resource.kind !== "attachment" ||
        !isPromptImageAnchorMention(mention, activeDraft.text)
      )
        continue;

      imageAnchorMentions.push({
        start: mention.start,
        resource: {
          kind: "attachment",
          path: mention.resource.path,
          label: mention.resource.label ?? "",
        },
      });
    }

    imageAnchorMentions.sort((left, right) => left.start - right.start);

    const signature =
      structuralImageAnchorSignature ??
      imageAnchorMentions
        .map((mention) => `${mention.resource.label}\0${mention.resource.path}`)
        .join("\n");

    const prev = imageAnchorLayoutRef.current;

    if (
      prev !== null &&
      prev.signature === signature &&
      prev.attachments === attachments &&
      prev.imagePreviews === imagePreviews &&
      prev.pendingUploads === pendingUploads
    ) {
      return prev.result;
    }

    const pendingPaths = new Set<string>();
    let hasUnclearImages = false;
    const firstAnchor = new Map<PromptDraftAttachment, number>();

    for (const mention of imageAnchorMentions) {
      if (isPendingImageAnchorPath(mention.resource.path)) {
        pendingPaths.add(mention.resource.path);
        continue;
      }

      const binding = resolvePromptImageAnchor(attachments, mention.resource);

      if (binding.status === "ambiguous") hasUnclearImages = true;

      if (binding.status !== "bound") continue;
      const known = firstAnchor.get(binding.attachment);

      if (known === undefined || mention.start < known)
        firstAnchor.set(binding.attachment, mention.start);
    }

    const orderedAttachments =
      firstAnchor.size === 0
        ? attachments
        : [...attachments].sort(
            (left, right) =>
              (firstAnchor.get(left) ?? Number.POSITIVE_INFINITY) -
              (firstAnchor.get(right) ?? Number.POSITIVE_INFINITY),
          );

    const inlineImages = new Set(
      [...firstAnchor.keys()].filter(
        (item) => !imagePreviews || imagePreviews.get(item.path),
      ),
    );

    let result: {
      orderedAttachments: PromptDraftAttachment[];
      inlineImages: Set<PromptDraftAttachment> | undefined;
      inlineUploads: Map<string, PendingAttachmentUpload> | undefined;
      trayUploads: readonly PendingAttachmentUpload[] | undefined;
      hasUnclearImages: boolean;
    };

    if (pendingPaths.size === 0) {
      result = {
        orderedAttachments,
        inlineImages,
        inlineUploads: undefined,
        trayUploads: pendingUploads,
        hasUnclearImages,
      };
    } else {
      for (const item of attachments) {
        const path = pendingImageAnchorPathFor(item);

        if (item.type === "localImage" && path && pendingPaths.has(path))
          inlineImages.add(item);
      }

      const inlineUploads = new Map<string, PendingAttachmentUpload>();
      const trayUploads: PendingAttachmentUpload[] = [];

      for (const upload of pendingUploads ?? []) {
        const path = pendingImageAnchorPathFor(upload.file);

        if (path && pendingPaths.has(path) && upload.status !== "failed")
          inlineUploads.set(path, upload);
        else trayUploads.push(upload);
      }

      result = {
        orderedAttachments,
        inlineImages,
        inlineUploads,
        trayUploads,
        hasUnclearImages,
      };
    }

    imageAnchorLayoutRef.current = {
      signature,
      attachments,
      imagePreviews,
      pendingUploads,
      result,
    };

    return result;
  }, [
    attachments,
    getCurrentDraft,
    hasAnyMention,
    imagePreviews,
    mentionRanges,
    pendingUploads,
    structuralImageAnchorSignature,
    value,
  ]);

  const imageAnchorContext = useMemo<PromptImageAnchorState>(
    () => ({
      onRemove: onRemoveAttachment,
      onView: (attachment) => {
        const index = orderedAttachments
          .filter(isImageAttachment)
          .indexOf(attachment);

        if (index >= 0) setExpandedImageIndex(index);
      },
      activeKey: activeImageKey,
      setActiveKey: setActiveImageKey,
      resolve: (anchor) => {
        if (isPendingImageAnchorPath(anchor.path))
          return {
            status: "pending",
            upload: inlineUploads?.get(anchor.path),
            previewSrc: getLocalAttachmentPreviewSrc(anchor.path) ?? undefined,
          };
        const binding = resolvePromptImageAnchor(attachments, anchor);

        if (binding.status !== "bound") return binding;

        const previewSrc = imagePreviews
          ? imagePreviews.get(binding.attachment.path)
          : resolveAttachmentPreviewSrc(
              binding.attachment.path,
              binding.attachment.sourceProjectId ?? attachmentProjectId,
            );

        if (!previewSrc) return { status: "pending" };

        return {
          status: "bound",
          attachment: binding.attachment,
          key: promptAttachmentKey(binding.attachment),
          previewSrc,
        };
      },
    }),
    [
      activeImageKey,
      attachmentProjectId,
      attachments,
      imagePreviews,
      inlineUploads,
      onRemoveAttachment,
      orderedAttachments,
    ],
  );

  const revealEditorSelectionAfterSync = useCallback(
    (targetEditor: Editor, focusMode: "current" | "end" | "atEnd") => {
      if (focusMode === "atEnd") focusEditorAtEnd(targetEditor);
      else targetEditor.commands.focus(focusMode === "end" ? "end" : undefined);
      syncTriggerState(targetEditor);
      scheduleRevealEditorSelection();
    },
    [scheduleRevealEditorSelection, syncTriggerState],
  );

  const finishApply = useCallback(
    (appliedEditor: Editor) => {
      syncEditorValue(promptEditorValueFromDoc(appliedEditor.state.doc));

      requestAnimationFrame(() => {
        const nextEditor = editorRef.current;

        if (nextEditor && !nextEditor.isDestroyed) {
          revealEditorSelectionAfterSync(nextEditor, "current");
        }

        isRestoringAppliedMentionRef.current = false;
      });
    },
    [
      isRestoringAppliedMentionRef,
      revealEditorSelectionAfterSync,
      syncEditorValue,
    ],
  );

  const insertPromptMentionPill = useCallback(
    ({
      editor: targetEditor,
      range,
      resource,
      serializedText,
      trailingText,
      dismissedTrigger,
      clearQuery,
    }: {
      editor: Editor;
      range: { from: number; to: number };
      resource: PromptMentionResource;
      serializedText: string;
      trailingText: string;
      dismissedTrigger: DismissedTriggerRange | null;
      clearQuery: () => void;
    }) => {
      triggerKeyRef.current = "";
      dismissedTriggerRef.current = dismissedTrigger;
      isRestoringAppliedMentionRef.current = true;
      setComposerMenu(null);
      setSelectedSuggestionKey(null);
      clearQuery();

      withSkippedEditorChange(skipEditorChangeRef, () => {
        targetEditor
          .chain()
          .focus()
          .deleteRange(range)
          .insertContent([
            {
              type: "mention",
              attrs: {
                resource,
                serializedText,
              },
            },
            ...(trailingText ? [{ type: "text", text: trailingText }] : []),
          ])
          .run();
      });

      finishApply(targetEditor);
    },
    [
      dismissedTriggerRef,
      finishApply,
      isRestoringAppliedMentionRef,
      setComposerMenu,
      setSelectedSuggestionKey,
      triggerKeyRef,
    ],
  );

  /**
   * Places dropped files and folders at the drop point, or at the cursor when
   * they were dropped elsewhere in the chat.
   */
  const dropFiles = (
    files: File[],
    point: { left: number; top: number } | null,
  ) => {
    const nativeResolver = getNativeFileResolver();

    if (nativeResolver === null || onAttachFiles === "local-images") {
      attachFilesWithHistory(
        files,
        undefined,
        point === null
          ? undefined
          : editorRef.current?.view.posAtCoords(point)?.pos,
      );

      return;
    }

    if (nativeFilesPendingRef.current) {
      appToast.error("Wait a moment, then drop the files again.");

      return;
    }

    const currentEditor = editorRef.current;

    if (currentEditor === null || currentEditor.isDestroyed) return;
    const activeElement = document.activeElement;

    const position =
      (point === null
        ? currentEditor.state.selection.to
        : currentEditor.view.posAtCoords(point)?.pos) ??
      currentEditor.state.doc.content.size;

    resolveNativeEditorFiles({
      nativeResolver,
      files,
      editor: currentEditor,
      doc: currentEditor.state.doc,
      selection: currentEditor.state.selection,
      isFocused: () => document.activeElement === activeElement,
      staleMessage: "The draft changed. Drop the files again.",
      errorMessage: "The files could not be resolved. Drop them again.",
      onResolved: (resolved, targetEditor) => {
        if (resolved.directories.length > 0) {
          targetEditor
            .chain()
            .focus()
            .setTextSelection(position)
            .insertContent(
              promptEditorInlineContentFromValue({
                text: resolved.directories.join("\n"),
                mentions: [],
              }),
            )
            .setMeta("uiEvent", "paste")
            .run();
        }

        attachFilesWithHistoryRef.current(
          resolved.files,
          undefined,
          resolved.directories.length > 0 ? undefined : position,
        );
      },
    });
  };

  const dropFilesRef = useLatestRef(dropFiles);
  const acceptsFileDrops = onAttachFiles !== undefined;

  useEffect(() => {
    const element = formRef.current;

    if (!element || !acceptsFileDrops) return;

    return registerComposerFileDrop(element, (files) =>
      dropFilesRef.current(files, null),
    );
  }, [acceptsFileDrops, dropFilesRef]);

  useEffect(() => {
    const element = formRef.current;

    if (!element || !editor || editor.isDestroyed) return;

    return registerThreadMentionDropTarget(element, {
      accepts: () => editor.isEditable && !editor.isDestroyed,
      insert: (thread, x, y) => {
        const position =
          editor.view.posAtCoords({ left: x, top: y })?.pos ??
          editor.state.selection.to;

        insertPromptMentionPill({
          editor,
          range: { from: position, to: position },
          resource: {
            kind: "thread",
            threadId: thread.threadId,
            label: thread.label,
          },
          serializedText: `@thread:${thread.threadId}`,
          trailingText: mentionPillTrailingText(editor.state.doc, position),
          dismissedTrigger: null,
          clearQuery: () => onMentionQueryChange(null, null),
        });
      },
    });
  }, [editor, insertPromptMentionPill, onMentionQueryChange]);

  const applyMentionSuggestion = useCallback(
    (item: PromptMentionSuggestion) => {
      const currentEditor = editorRef.current;

      if (!currentEditor || activeTrigger?.kind !== "mention") return;

      if (projectPicker && item.kind === "project") {
        if (projectPicker.disabled || projectPicker.isLoading) return;

        currentEditor
          .chain()
          .focus()
          .deleteRange({
            from: activeTrigger.from,
            to: activeTrigger.to,
          })
          .run();
        void projectPicker.onChange(item.projectId);

        return;
      }

      const replacement = item.replacement.trim();
      insertPromptMentionPill({
        editor: currentEditor,
        range: { from: activeTrigger.from, to: activeTrigger.to },
        resource: promptMentionResourceFromSuggestion(item),
        serializedText: replacement.startsWith(activeTrigger.char)
          ? replacement
          : `${activeTrigger.char}${replacement}`,
        trailingText: mentionPillTrailingText(
          currentEditor.state.doc,
          activeTrigger.to,
        ),
        dismissedTrigger: {
          start: activeTrigger.from,
          end: activeTrigger.from + 2,
          hasLeftRange: false,
          reopenBeforeOffset: null,
        },
        clearQuery: () => onMentionQueryChange(null, null),
      });
    },
    [
      activeTrigger,
      insertPromptMentionPill,
      onMentionQueryChange,
      projectPicker,
    ],
  );

  const applyCommandSuggestion = useCallback(
    (item: ProviderCommandSuggestion) => {
      markRecentSkillSeen(item);
      const currentEditor = editorRef.current;

      if (!currentEditor || activeTrigger === null) return;

      if (activeTrigger.kind !== "command") return;

      const trailingText = mentionPillTrailingText(
        currentEditor.state.doc,
        activeTrigger.to,
      );

      insertPromptMentionPill({
        editor: currentEditor,
        range: { from: activeTrigger.from, to: activeTrigger.to },
        resource: promptCommandResourceFromSuggestion({
          suggestion: item,
          trigger: activeTrigger.char,
        }),
        serializedText: `${activeTrigger.char}${item.name}`,
        trailingText,
        dismissedTrigger: {
          start: activeTrigger.from,
          end: commandPillDismissedRangeEnd({
            triggerPosition: activeTrigger.from,
            trailingText,
          }),
          hasLeftRange: false,
          reopenBeforeOffset: null,
        },
        clearQuery: () => onCommandQueryChange(null, null),
      });
    },
    [activeTrigger, insertPromptMentionPill, onCommandQueryChange],
  );

  const applyTrigger = useCallback(
    (item: TypeaheadSuggestion) => {
      if (item.kind === "command") {
        skillPicker.apply(item, applyCommandSuggestion);

        return;
      }

      applyMentionSuggestion(item);
    },
    [applyCommandSuggestion, applyMentionSuggestion, skillPicker],
  );

  const handleComposerMenuKeyDown = useCallback(
    (event: KeyboardEvent): boolean => {
      if (!composerMenuOpen || event.defaultPrevented) return false;

      if (event.key === "Escape") {
        if (
          popupOpen &&
          event.target instanceof Element &&
          event.target.closest("[data-composer-popup-escape='custom']") !== null
        ) {
          return false;
        }

        event.preventDefault();
        event.stopPropagation();

        if (skillPicker.active) skillPicker.back();
        else dismissComposerMenu(true);

        return true;
      }

      if (
        popupOpen &&
        event.key === "Enter" &&
        event.target instanceof HTMLInputElement
      ) {
        event.preventDefault();

        return true;
      }

      return false;
    },
    [composerMenuOpen, dismissComposerMenu, popupOpen, skillPicker],
  );

  const ownsCommandTarget = useCallback(
    (target: EventTarget | null) =>
      composerOwnsCommand(
        resolveComposerCommandScope({
          composer: formRef.current?.closest(APP_COMPOSER_SELECTOR) ?? null,
          target,
          isFocusedPane,
        }),
      ),
    [isFocusedPane],
  );

  const popupOpenSeqRef = useRef(0);

  const openPopupForPlugin = useCallback(
    (pluginId: string, popupId: string, initialSkillQuery?: string) => {
      const contribution = popups.find(
        (popup) => popup.pluginId === pluginId && popup.popup.id === popupId,
      );

      if (!contribution) return false;
      dismissComposerMenu();
      setComposerMenu({
        kind: "plugin",
        key: contribution.key,
        open: true,
        openSeq: ++popupOpenSeqRef.current,
        ...(initialSkillQuery === undefined ? {} : { initialSkillQuery }),
      });

      return true;
    },
    [dismissComposerMenu, popups, setComposerMenu],
  );

  const openFindSkills = useCallback(() => {
    const currentEditor = editorRef.current;
    const currentMenu = composerMenuRef.current;

    if (
      !skillSearchPopup ||
      !currentEditor ||
      currentEditor.isDestroyed ||
      !currentEditor.isEditable ||
      currentMenu?.kind !== "suggestions" ||
      currentMenu.trigger.kind !== "command" ||
      (currentMenu.trigger.char !== "/" && currentMenu.trigger.char !== "$")
    )
      return;

    const { from, to, query } = currentMenu.trigger;

    if (
      openPopupForPlugin(
        skillSearchPopup.pluginId,
        skillSearchPopup.popup.id,
        query.trim().slice(0, 256),
      )
    ) {
      dismissedTriggerRef.current = null;
      currentEditor.commands.deleteRange({ from, to });
    }
  }, [
    composerMenuRef,
    dismissedTriggerRef,
    openPopupForPlugin,
    skillSearchPopup,
  ]);

  const closePopupForPlugin = useCallback(
    (pluginId: string) => {
      const current = composerMenuRef.current;

      if (
        current?.kind !== "plugin" ||
        !current.open ||
        !popups.some(
          (popup) => popup.key === current.key && popup.pluginId === pluginId,
        )
      )
        return false;
      dismissComposerMenu(true);

      return true;
    },
    [composerMenuRef, dismissComposerMenu, popups],
  );

  const focusEnd = useCallback(() => {
    if (isPointerCoarse) {
      pendingFocusEndRef.current = false;

      return;
    }

    const currentEditor = editorRef.current;

    if (!currentEditor || currentEditor.isDestroyed) {
      pendingFocusEndRef.current = true;

      return;
    }

    pendingFocusEndRef.current = false;
    focusEditorAtEnd(currentEditor);
    scheduleRevealEditorSelection();
  }, [isPointerCoarse, scheduleRevealEditorSelection]);

  const insertTextAtCursor = useCallback(
    (rawText: string) => {
      const normalizedText = rawText.replace(/\s+/g, " ").trim();

      if (normalizedText.length === 0) return;

      const currentEditor = editorRef.current;
      const currentDraft = getCurrentDraft();
      const currentValue = currentDraft.text;

      if (!currentEditor) {
        const nextValue =
          currentValue.length === 0 || /\s$/.test(currentValue)
            ? `${currentValue}${normalizedText}`
            : `${currentValue} ${normalizedText}`;

        onChangeRef.current(nextValue, [...currentDraft.mentions]);

        return;
      }

      const selection = currentEditor.state.selection;

      const before = currentEditor.state.doc.textBetween(
        0,
        selection.from,
        "\n",
        "\n",
      );

      const after = currentEditor.state.doc.textBetween(
        selection.to,
        currentEditor.state.doc.content.size,
        "\n",
        "\n",
      );

      const needsLeadingWhitespace = before.length > 0 && !/\s$/.test(before);
      const needsTrailingWhitespace = after.length > 0 && !/^\s/.test(after);
      const insertedText = `${needsLeadingWhitespace ? " " : ""}${normalizedText}${needsTrailingWhitespace ? " " : ""}`;

      const insertion = currentEditor.chain();

      if (!isPointerCoarse) insertion.focus();
      insertion.insertContent(insertedText).run();

      if (!isPointerCoarse) scheduleRevealEditorSelection();
    },
    [
      getCurrentDraft,
      isPointerCoarse,
      onChangeRef,
      scheduleRevealEditorSelection,
    ],
  );

  const insertTypedText = useCallback(
    (text: string) => {
      if (text.length === 0) return;

      const currentEditor = editorRef.current;

      if (!currentEditor) {
        const currentDraft = getCurrentDraft();
        onChangeRef.current(`${currentDraft.text}${text}`, [
          ...currentDraft.mentions,
        ]);

        return;
      }

      currentEditor.chain().insertContent(text).run();

      if (!isPointerCoarse) scheduleRevealEditorSelection();
    },
    [
      getCurrentDraft,
      isPointerCoarse,
      onChangeRef,
      scheduleRevealEditorSelection,
    ],
  );

  const focusAfterPromptAction = useCallback(
    (currentEditor: Editor, position?: "end") => {
      const focusEditor = () => {
        promptActionFocusFrameRef.current = null;

        if (currentEditor.isDestroyed) return;
        revealEditorSelectionAfterSync(currentEditor, position ?? "current");
      };

      if (typeof requestAnimationFrame !== "function") {
        focusEditor();

        return;
      }

      if (promptActionFocusFrameRef.current !== null) {
        cancelAnimationFrame(promptActionFocusFrameRef.current);
      }

      promptActionFocusFrameRef.current = requestAnimationFrame(focusEditor);
    },
    [revealEditorSelectionAfterSync],
  );

  const applyPromptAction = useCallback(
    (action: PromptBoxAction) => {
      if (action.text.length === 0) return;
      const currentEditor = editorRef.current;
      const commandAction = promptActionCommandFromAction(action);

      if (commandAction) {
        const next = withLeadingCommand(getCurrentDraft(), commandAction);

        changeDraft(next.text, next.mentions);

        if (currentEditor && !currentEditor.isDestroyed) {
          focusAfterPromptAction(currentEditor, "end");
        }

        return;
      }

      if (!currentEditor || currentEditor.isDestroyed) {
        const currentDraft = getCurrentDraft();
        const currentValue = currentDraft.text;

        if (currentValue.endsWith(action.text)) return;
        onChangeRef.current(`${currentValue}${action.text}`, [
          ...currentDraft.mentions,
        ]);

        return;
      }

      const insertionRange = skillsTriggerInsertionRange(
        currentEditor,
        action,
        triggers,
      );

      if (insertionRange === null) {
        focusAfterPromptAction(currentEditor);

        return;
      }

      triggerKeyRef.current = "";
      dismissedTriggerRef.current = null;
      setSelectedSuggestionKey(null);
      currentEditor
        .chain()
        .focus()
        .deleteRange({ from: insertionRange.from, to: insertionRange.to })
        .insertContent(action.text)
        .run();
      finishApply(currentEditor);
    },
    [
      dismissedTriggerRef,
      finishApply,
      focusAfterPromptAction,
      changeDraft,
      getCurrentDraft,
      onChangeRef,
      setSelectedSuggestionKey,
      triggerKeyRef,
      triggers,
    ],
  );

  const getTextBeforeCursor = useCallback((): string | undefined => {
    const currentValue = getCurrentDraft().text;
    const currentEditor = editorRef.current;

    if (!currentEditor) {
      const trimmed = currentValue.trim();

      return trimmed.length > 0 ? trimmed : undefined;
    }

    const beforeCursor = currentEditor.state.doc
      .textBetween(0, currentEditor.state.selection.from, "\n", "\n")
      .trim();

    return beforeCursor.length > 0 ? beforeCursor : undefined;
  }, [getCurrentDraft]);

  const sendVoiceTranscript = useCallback(
    (text: string) => {
      voiceSubmitBaselineRef.current = getCurrentDraft().text;
      setVoiceSubmitBaselineVersion((v) => v + 1);
      insertTextAtCursor(text);
    },
    [getCurrentDraft, insertTextAtCursor],
  );

  const clearEditor = useCallback(() => {
    const activeEditor = editorRef.current;

    if (!activeEditor || activeEditor.isDestroyed) return;

    const emptyValue: PromptEditorValue = { text: "", mentions: [] };

    if (
      activeEditor.isEmpty &&
      arePromptEditorValuesEqual(lastSyncedEditorValueRef.current, emptyValue)
    ) {
      return;
    }

    dismissedTriggerRef.current = null;
    triggerKeyRef.current = "";
    withSkippedEditorChange(skipEditorChangeRef, () => {
      cancelPromptThreadLinkPaste(activeEditor);
      activeEditor.commands.clearContent(false);
    });
    lastSyncedEditorValueRef.current = emptyValue;
    syncTriggerState(activeEditor);
  }, [dismissedTriggerRef, syncTriggerState, triggerKeyRef]);

  useImperativeHandle(
    promptBoxRef,
    () => ({
      captureHeightForLayoutChange: capturePromptBoxHeight,
      clearEditor,
      focusEnd,
      insertTextAtCursor,
      insertTypedText,
      sendVoiceTranscript,
      getTextBeforeCursor,
      playVoiceCompletionTransition,
      openAttachmentPicker: () => {
        if (onAttachFiles) attachmentInputRef.current?.click();
      },
      applyPromptAction,
    }),
    [
      applyPromptAction,
      capturePromptBoxHeight,
      clearEditor,
      focusEnd,
      getTextBeforeCursor,
      insertTextAtCursor,
      insertTypedText,
      onAttachFiles,
      sendVoiceTranscript,
      playVoiceCompletionTransition,
    ],
  );

  const conflict = goal?.conflict;

  const goalHasFiles =
    goal !== null &&
    (attachments.length > 0 || (pendingUploads?.length ?? 0) > 0);

  const goalError = goalHasFiles
    ? "Remove attachments and send them after setting the goal."
    : conflict
      ? conflict.resource.kind === "command"
        ? `Remove ${conflict.resource.trigger}${conflict.resource.name} to set this goal.`
        : "Remove mentions and send them after setting the goal."
      : typeahead.providerId === "claude-code" &&
          (goal?.objective === "pause" || goal?.objective === "resume")
        ? "Claude Code can set or clear goals. It cannot pause or resume them."
        : undefined;

  const submitDisabled =
    submissionDisabled ||
    goalError !== undefined ||
    (goalMode && !goal.objective);

  const submitDisabledReason = goalError ?? submissionDisabledReason;
  const uploadsBlockSubmission = isAttaching && !acceptWhileUploading;

  const canSubmitAction = (action: typeof immediateSubmitAction) =>
    action.onSubmit !== undefined &&
    (!action.requiresInput || hasSubmittableInput) &&
    !uploadsBlockSubmission &&
    !hasUnclearImages &&
    !isSubmitting &&
    !submitDisabled &&
    !showVoiceActionGroup;

  const canPrimarySubmit = canSubmitAction(primarySubmitAction);
  const canSubmit = hasSubmittableInput && canPrimarySubmit;
  canSubmitRef.current = canSubmit;

  const suggestionSendBlockedReason = uploadsBlockSubmission
    ? "Uploading attachments..."
    : isSubmitting
      ? "Submitting..."
      : submitDisabled
        ? (submitDisabledReason ?? "This composer can't submit right now.")
        : null;

  const canSendSuggestion =
    readySuggestion !== null &&
    pluginComposerHost?.submitDraft !== undefined &&
    suggestionSendBlockedReason === null;

  const canModifierSubmit = canSubmitAction(modifierSubmitAction);

  const composerEditorKey = pluginComposerHost?.textEffectKey ?? null;

  const submittingBlockedReason = canSubmit
    ? null
    : uploadsBlockSubmission
      ? "Uploading attachments..."
      : hasUnclearImages
        ? UNCLEAR_IMAGE_MESSAGE
        : (submitDisabledReason ??
          (showVoiceActionGroup
            ? "Finish voice input first."
            : isSubmitting
              ? "Submitting..."
              : hasSubmittableInput
                ? "This composer can't submit right now."
                : "Type a message first."));

  const composerEditorState = useMemo<ComposerEditorState>(
    () => ({
      layout: composerLayout,
      isRunning,
      isSubmitting,
      isSubmittingBlocked: !canSubmit,
      submittingBlockedReason,
      isAttaching,
      attachmentError,
    }),
    [
      attachmentError,
      canSubmit,
      composerLayout,
      isAttaching,
      isRunning,
      isSubmitting,
      submittingBlockedReason,
    ],
  );

  const insertAtCursorForPlugin = useCallback(
    (value: ComposerEditorInsertValue, block: boolean) => {
      const currentEditor = editorRef.current;

      if (!currentEditor || currentEditor.isDestroyed) return false;
      const insertion = currentEditor.chain();

      if (!isPointerCoarse) insertion.focus();
      insertion
        .insertContent(
          block
            ? promptEditorContentFromValue(value)
            : promptEditorInlineContentFromValue(value),
        )
        .run();

      if (!isPointerCoarse) scheduleRevealEditorSelection();

      return true;
    },
    [isPointerCoarse, scheduleRevealEditorSelection],
  );

  const composerEditorBridge = useMemo<ComposerEditorBridge | null>(
    () =>
      pluginComposerHost === null
        ? null
        : {
            host: pluginComposerHost,
            pluginCustomizable: !suppressPluginComposerCustomizations,
            state: composerEditorState,
            insertAtCursor: insertAtCursorForPlugin,
            openPopup: openPopupForPlugin,
            closePopup: closePopupForPlugin,
            isPopupOpen: () => {
              const current = composerMenuRef.current;

              return (
                current?.kind === "plugin" &&
                current.open &&
                popups.some((popup) => popup.key === current.key)
              );
            },
          },
    [
      composerEditorState,
      composerMenuRef,
      insertAtCursorForPlugin,
      openPopupForPlugin,
      closePopupForPlugin,
      popups,
      pluginComposerHost,
      suppressPluginComposerCustomizations,
    ],
  );

  const publishedComposerEditorBridgeRef = useRef<{
    key: string;
    bridge: ComposerEditorBridge;
  } | null>(null);

  useLayoutEffect(() => {
    const previous = publishedComposerEditorBridgeRef.current;

    if (previous !== null && previous.key !== composerEditorKey) {
      clearComposerEditorBridge(previous.key, previous.bridge);
    }

    if (composerEditorKey === null || composerEditorBridge === null) {
      publishedComposerEditorBridgeRef.current = null;

      return;
    }

    publishComposerEditorBridge(composerEditorKey, composerEditorBridge);
    publishedComposerEditorBridgeRef.current = {
      key: composerEditorKey,
      bridge: composerEditorBridge,
    };
  }, [composerEditorBridge, composerEditorKey]);
  useEffect(
    () => () => {
      const published = publishedComposerEditorBridgeRef.current;

      if (published !== null) {
        clearComposerEditorBridge(published.key, published.bridge);
      }
    },
    [],
  );

  const typeaheadListboxId = useId();
  const typeaheadOptionIdPrefix = useId();

  const stopRun =
    isRunning && !isAttaching && !showVoiceActionGroup ? onStop : undefined;

  const showStop = !canSubmit && !canSendSuggestion && stopRun !== undefined;

  const canStartVoiceInput =
    voice !== undefined && voice.isSupported && !isSubmitting;

  const showVoiceAsPrimaryAction =
    !replyField &&
    isPointerCoarse &&
    !isAttaching &&
    !hasSubmittableInput &&
    readySuggestion === null &&
    canStartVoiceInput;

  const showCompactVoiceAction =
    showCompactLayout &&
    canStartVoiceInput &&
    (!showVoiceAsPrimaryAction || showStop);

  const handleVoicePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (!isPointerCoarse || event.button !== 0) return;

      event.preventDefault();
    },
    [isPointerCoarse],
  );

  const startVoiceInput = useCallback(() => {
    if (isPointerCoarse) {
      const currentEditor = editorRef.current;

      if (currentEditor && !currentEditor.isDestroyed) {
        blurActiveKeyboardInputWithin(currentEditor.view.dom);
      }
    }

    void voice?.start();
  }, [isPointerCoarse, voice]);

  const cancelVoiceInput = useCallback(() => {
    exitVoiceAction();
    voice?.cancel();
  }, [exitVoiceAction, voice]);

  const attachmentUploadTitle = "Uploading attachments...";

  const effectiveSubmitTitle = uploadsBlockSubmission
    ? attachmentUploadTitle
    : !canSubmit && submitDisabledReason
      ? submitDisabledReason
      : (goalLabel ?? submitTitle);

  const sendSuggestion = useCallback(() => {
    const host = pluginComposerHost;

    if (
      !canSendSuggestion ||
      readySuggestion === null ||
      host?.submitDraft === undefined
    )
      return;
    const reservation = host.reserveSubmission?.();
    const sent = { key: host.textEffectKey, text: readySuggestion.text };
    shellHaptic("impact-light");
    setSentSuggestion(sent);

    void host
      .submitDraft(
        { ...emptyPromptDraftState(), text: sent.text },
        { experimental_data: null },
        undefined,
        reservation,
      )
      .catch((error: unknown) => {
        setSentSuggestion((current) => (current === sent ? null : current));
        appToast.error(
          error instanceof Error
            ? error.message
            : "Couldn't send the suggestion.",
        );
      })
      .finally(() => reservation?.cancel());
  }, [
    pluginComposerHost,
    readySuggestion,
    setSentSuggestion,
    canSendSuggestion,
  ]);

  const resolver = typeahead.command.resolver;
  const liveResolver = useRef(resolver);
  liveResolver.current = resolver;
  const verifyingSelection = useRef(false);
  const { pendingSkills } = skillPicker;

  const [pendingSkillSubmit, setPendingSkillSubmit] = useState<{
    draft: PromptDraftState;
    route: string;
    modifier: boolean;
  } | null>(null);

  const withVerifiedSkills = useCallback(
    (send: () => void, modifier = false) => {
      if (verifyingSelection.current) return;
      const draft = getCurrentFullDraft();

      const bound = draft.mentions.flatMap(({ resource }, index) =>
        resource.kind === "command" && resource.skillSelection
          ? [
              {
                name: resource.name,
                choice: resource.skillSelection,
                index,
                resource,
              },
            ]
          : [],
      );

      if (!bound.length) {
        send();

        return;
      }

      const current = liveResolver.current;

      const stale = () =>
        appToast.error(
          "Skill unavailable or changed. Reconnect its source or choose it again.",
        );

      if (!current) {
        stale();

        return;
      }

      const pending = bound.filter(
        ({ choice }) => choice.revision === PENDING_SKILL_REVISION,
      );

      if (pending.length) {
        const bindings = pending.map(({ choice }) =>
          pendingSkills.current.get(choice.id),
        );

        if (bindings.includes(undefined)) {
          stale();

          return;
        }

        verifyingSelection.current = true;
        void Promise.all(bindings).then((selections) => {
          verifyingSelection.current = false;
          const mentions = [...draft.mentions];

          for (const [i, selection] of selections.entries()) {
            if (!selection) return;
            const { index, resource } = pending[i]!;
            mentions[index] = {
              ...mentions[index]!,
              resource: { ...resource, skillSelection: selection },
            };
          }

          setPendingSkillSubmit({
            draft: { ...draft, mentions },
            route: current.key,
            modifier,
          });
        });

        return;
      }

      verifyingSelection.current = true;
      const checks = new Map<string, ReturnType<typeof current.verify>>();

      const unchanged = () =>
        editorRef.current &&
        !editorRef.current.isDestroyed &&
        current.key === liveResolver.current?.key &&
        arePromptDraftStatesEqual(draft, getCurrentFullDraft());

      void Promise.all(
        bound.map(async ({ name, choice }) => {
          const check = checks.get(name) ?? current.verify(name, choice.id);
          checks.set(name, check);

          return (await check).some(
            (item) =>
              item.skillSelection?.id === choice.id &&
              item.skillSelection.revision === choice.revision,
          );
        }),
      )
        .then(
          (valid) => {
            if (!unchanged()) return;

            if (
              valid.every(Boolean) &&
              checks.size === new Set(bound.map((b) => b.choice.id)).size
            )
              send();
            else stale();
          },
          () => {
            if (unchanged()) stale();
          },
        )
        .finally(() => {
          verifyingSelection.current = false;
        });
    },
    [getCurrentFullDraft, pendingSkills],
  );

  const submitPrompt = useCallback(() => {
    const shouldBlurAfterSubmit = blurAfterPointerSubmitRef.current;
    blurAfterPointerSubmitRef.current = false;

    if (!canPrimarySubmit) return;
    setSuggestionEngagedKey(null);

    if (editorRef.current) cancelPromptThreadLinkPaste(editorRef.current);
    withVerifiedSkills(() => {
      onSubmit?.();
      shellHaptic("impact-light");

      if (shouldBlurAfterSubmit) {
        blurPromptEditor(editorRef.current);
      }
    });
  }, [canPrimarySubmit, onSubmit, setSuggestionEngagedKey, withVerifiedSkills]);

  submitPromptRef.current = submitPrompt;

  const voiceSubmitBaseline = voiceSubmitBaselineRef.current;

  useEffect(() => {
    if (voiceSubmitBaseline === null || showVoiceActionGroup) return;

    const currentText =
      activeDraftController !== undefined
        ? activeDraftController.getCurrent().text
        : value;

    if (currentText === voiceSubmitBaseline) return;
    voiceSubmitBaselineRef.current = null;
    setVoiceSubmitBaselineVersion((v) => v + 1);

    if (canSubmit) submitPrompt();
  }, [
    voiceSubmitBaseline,
    showVoiceActionGroup,
    activeDraftController,
    value,
    canSubmit,
    submitPrompt,
  ]);

  const handleSubmitClick = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      blurAfterPointerSubmitRef.current =
        blurOnPointerSubmit && event.detail > 0;
    },
    [blurOnPointerSubmit],
  );

  const handleTouchSubmit = useCallback(() => {
    if (canSendSuggestion) {
      sendSuggestion();

      return;
    }

    blurAfterPointerSubmitRef.current = blurOnPointerSubmit;
    submitPrompt();
  }, [blurOnPointerSubmit, canSendSuggestion, sendSuggestion, submitPrompt]);

  const handleSubmitPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return;

      if (isPointerCoarse) {
        event.preventDefault();

        return;
      }

      const currentEditor = editorRef.current;
      const editorElement = currentEditor?.view.dom;
      const activeElement = editorElement?.ownerDocument.activeElement;

      if (
        !currentEditor ||
        currentEditor.isDestroyed ||
        !editorElement?.contains(activeElement ?? null)
      ) {
        return;
      }

      event.preventDefault();
    },
    [isPointerCoarse],
  );

  const [pendingCommandSubmit, setPendingCommandSubmit] = useState(false);
  useEffect(() => {
    if (!pendingCommandSubmit) return;
    setPendingCommandSubmit(false);
    submitPrompt();
  }, [pendingCommandSubmit, submitPrompt]);

  const submitModifierPrompt = useCallback(() => {
    if (!canModifierSubmit || !onModifierSubmit) return;

    if (editorRef.current) cancelPromptThreadLinkPaste(editorRef.current);
    withVerifiedSkills(() => {
      onModifierSubmit({ sendNow: true });
      shellHaptic("impact-light");
    }, true);
  }, [canModifierSubmit, onModifierSubmit, withVerifiedSkills]);

  useEffect(() => {
    if (!pendingSkillSubmit) return;
    setPendingSkillSubmit(null);
    const { draft, route, modifier } = pendingSkillSubmit;

    if (
      route !== resolver?.key ||
      !arePromptDraftStatesEqual(draft, getCurrentFullDraft())
    )
      return;

    if (modifier) submitModifierPrompt();
    else submitPrompt();
  }, [
    getCurrentFullDraft,
    pendingSkillSubmit,
    resolver?.key,
    submitModifierPrompt,
    submitPrompt,
  ]);

  const applyHistoryDraft = useCallback(
    (draft: PromptDraftState) => {
      if (!history) {
        return;
      }

      history.onSelectEntry(draft);
      requestAnimationFrame(() => {
        const currentEditor = editorRef.current;

        if (!currentEditor || currentEditor.isDestroyed) {
          return;
        }

        revealEditorSelectionAfterSync(currentEditor, "atEnd");
      });
    },
    [history, revealEditorSelectionAfterSync],
  );

  const handleAttachmentInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const fileList = event.target.files;

      if (!fileList || fileList.length === 0) return;
      attachFilesWithHistory(Array.from(fileList));
      event.target.value = "";
    },
    [attachFilesWithHistory],
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (replyField) return;

    if (canSendSuggestion) {
      sendSuggestion();

      return;
    }

    submitPrompt();
  };

  const handlePromptBoxMouseDown = useCallback(
    (event: PromptBoxMouseDownEvent) => {
      if (!isPromptBoxChromeTarget(event.target)) return;

      const currentEditor = editorRef.current;

      if (!currentEditor || currentEditor.isDestroyed) return;

      event.preventDefault();
      engageSuggestion();
      focusEditorAtEnd(currentEditor);
      scheduleRevealEditorSelection();
    },
    [engageSuggestion, scheduleRevealEditorSelection],
  );

  const handleEditorKeyDown = useCallback(
    (event: KeyboardEvent, isOriginalIPadHardwareEnter = false): boolean => {
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        postCompositionKeyDownEvents.has(event)
      ) {
        return false;
      }

      if (dispatchAppCommandKey(event) || handleComposerMenuKeyDown(event)) {
        return true;
      }

      if (
        event.key === "Backspace" &&
        !event.repeat &&
        (goalMode || inputMode?.active === true) &&
        editorRef.current?.isEmpty === true
      ) {
        event.preventDefault();

        if (goalMode) changeDraft("", []);
        else inputMode?.onActiveChange(false);

        return true;
      }

      if (
        suggestion !== null &&
        suggestionAvailable &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        if (event.key === "Tab" && readySuggestion !== null) {
          event.preventDefault();
          insertSuggestion();

          return true;
        }

        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          suggestion.onDismiss();

          return true;
        }
      }

      const canSubmitWithEnterKey =
        replyField === undefined &&
        (!isPointerCoarse || isOriginalIPadHardwareEnter);

      const currentEditor = editorRef.current;
      const selection = currentEditor?.state.selection;
      const hasCollapsedSelection = Boolean(selection?.empty);

      const hasArrowNavigationModifier =
        event.shiftKey || event.altKey || event.metaKey || event.ctrlKey;

      const hasCursorAtEnd =
        hasCollapsedSelection &&
        currentEditor !== null &&
        currentEditor !== undefined &&
        selection !== undefined &&
        selection.from >= currentEditor.state.doc.content.size - 1;

      const activeHistoryEntry =
        history && activeHistoryIndex !== null
          ? history.entries[activeHistoryIndex]
          : null;

      const currentHistoryDraft =
        history !== undefined ? getCurrentFullDraft() : null;

      const hasSelectedHistoryEntry = Boolean(
        history &&
        currentHistoryDraft !== null &&
        activeHistoryEntry !== null &&
        activeHistoryEntry !== undefined &&
        arePromptDraftStatesEqual(currentHistoryDraft, activeHistoryEntry),
      );

      const canNavigateHistory =
        history !== undefined &&
        currentHistoryDraft !== null &&
        inputMode?.active !== true &&
        !hasArrowNavigationModifier &&
        hasCursorAtEnd &&
        (isPromptDraftEmpty(currentHistoryDraft) || hasSelectedHistoryEntry);

      const canNavigateTypeahead =
        showTypeaheadMenu && !hasArrowNavigationModifier && !canNavigateHistory;

      if (showTypeaheadMenu) {
        if (
          skillPicker.active &&
          !activeSuggestions.length &&
          (event.key === "Enter" || event.key === "Tab")
        ) {
          event.preventDefault();

          return true;
        }

        if (
          (event.key === "ArrowDown" || event.key === "ArrowUp") &&
          canNavigateTypeahead &&
          (activeSuggestions.length > 0 || canFindSkills)
        ) {
          event.preventDefault();
          const forward = event.key === "ArrowDown";

          if (
            forward &&
            activeTriggerKind === "command" &&
            !isFindSkillsSelected &&
            activeSuggestions.length > 0 &&
            !commandError &&
            selectedIndex >= activeSuggestions.length - 1 &&
            (commandHasMore || commandIsLoadingMore)
          ) {
            if (canLoadMoreCommands) {
              loadMoreCommands();
            }

            return true;
          }

          const count = activeSuggestions.length + (canFindSkills ? 1 : 0);

          const currentIndex = isFindSkillsSelected
            ? activeSuggestions.length
            : selectedIndex;

          const nextIndex = (currentIndex + (forward ? 1 : -1) + count) % count;
          const nextSuggestion = activeSuggestions[nextIndex];

          setSelectedSuggestionKey(
            nextSuggestion
              ? typeaheadSuggestionKey(nextSuggestion)
              : FIND_SKILLS_SUGGESTION_KEY,
          );

          return true;
        }

        if (
          (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey)) &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          isFindSkillsSelected
        ) {
          event.preventDefault();
          openFindSkills();

          return true;
        }

        if (
          (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey)) &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          activeSuggestions.length > 0
        ) {
          event.preventDefault();

          const selected =
            activeSuggestions[selectedIndex] ?? activeSuggestions[0];

          if (selected) {
            applyTrigger(selected);

            if (
              event.key === "Enter" &&
              selected.kind === "command" &&
              !replyField &&
              selected.origin === "builtin" &&
              selected.source === "command" &&
              !goalMode &&
              !(selected.name === "goal" && activeTrigger?.char === "/")
            ) {
              setPendingCommandSubmit(true);
            }
          }

          return true;
        }
      }

      if (event.key === "Escape") {
        if (event.defaultPrevented) return true;

        if (onEscape) {
          onEscape();

          return true;
        }

        blurPromptEditor(currentEditor);

        return true;
      }

      if (history) {
        if (
          event.key === "ArrowUp" &&
          canNavigateHistory &&
          history.entries.length > 0
        ) {
          event.preventDefault();

          const nextHistoryIndex =
            activeHistoryIndex === null
              ? 0
              : Math.min(activeHistoryIndex + 1, history.entries.length - 1);

          hasActiveHistorySessionRef.current = true;

          if (activeHistoryIndex === null && currentHistoryDraft !== null) {
            setTemporaryHistoryDraft(currentHistoryDraft);
          }

          setActiveHistoryIndex(nextHistoryIndex);
          const nextDraft = history.entries[nextHistoryIndex];
          setRecalledHistoryDraft(nextDraft);
          applyHistoryDraft(nextDraft);

          return true;
        }

        if (
          event.key === "ArrowDown" &&
          canNavigateHistory &&
          activeHistoryIndex !== null
        ) {
          event.preventDefault();

          if (activeHistoryIndex === 0) {
            if (temporaryHistoryDraft) {
              applyHistoryDraft(temporaryHistoryDraft);
            }

            resetHistorySession();

            return true;
          }

          const nextHistoryIndex = activeHistoryIndex - 1;
          setActiveHistoryIndex(nextHistoryIndex);
          const nextDraft = history.entries[nextHistoryIndex];
          setRecalledHistoryDraft(nextDraft);
          applyHistoryDraft(nextDraft);

          return true;
        }
      }

      if (isModifierSubmitKeyEvent(event) && onModifierSubmit) {
        event.preventDefault();
        submitModifierPrompt();

        return true;
      }

      const isBlockquoteExitKey =
        event.key === "Enter" &&
        event.shiftKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.ctrlKey;

      if (
        isBlockquoteExitKey &&
        currentEditor &&
        (insertParagraphBeforeBlockquote(currentEditor) ||
          exitTrailingBlockquoteBreak(currentEditor))
      ) {
        event.preventDefault();

        return true;
      }

      const isPromptNewlineKey =
        event.key === "Enter" &&
        !event.metaKey &&
        !event.ctrlKey &&
        (event.shiftKey || event.altKey || !canSubmitWithEnterKey);

      if (
        isPromptNewlineKey &&
        currentEditor &&
        applyPromptParagraphNewline(currentEditor)
      ) {
        event.preventDefault();

        return true;
      }

      if (!canSubmitWithEnterKey) return false;

      const isSubmitKey =
        event.key === "Enter" &&
        !event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey;

      if (!isSubmitKey) return false;
      event.preventDefault();

      if (canSendSuggestion) sendSuggestion();
      else submitPrompt();

      return true;
    },
    [
      activeHistoryIndex,
      canSendSuggestion,
      sendSuggestion,
      activeSuggestions,
      activeTrigger,
      goalMode,
      changeDraft,
      activeTriggerKind,
      applyHistoryDraft,
      applyTrigger,
      canFindSkills,
      canLoadMoreCommands,
      commandError,
      commandHasMore,
      commandIsLoadingMore,
      dispatchAppCommandKey,
      getCurrentFullDraft,
      skillPicker,
      handleComposerMenuKeyDown,
      history,
      inputMode,
      insertSuggestion,
      isFindSkillsSelected,
      isPointerCoarse,
      loadMoreCommands,
      onEscape,
      onModifierSubmit,
      openFindSkills,
      postCompositionKeyDownEvents,
      resetHistorySession,
      selectedIndex,
      setSelectedSuggestionKey,
      readySuggestion,
      replyField,
      setPendingCommandSubmit,
      showTypeaheadMenu,
      submitModifierPrompt,
      submitPrompt,
      suggestion,
      suggestionAvailable,
      temporaryHistoryDraft,
    ],
  );

  useLayoutEffect(() => {
    handleEditorKeyDownRef.current = handleEditorKeyDown;
  }, [handleEditorKeyDown]);

  useEffect(() => {
    if (!showVoiceActionGroup || !voice) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancelVoiceInput();
    };

    window.addEventListener("keydown", handleKeyDown, true);

    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [cancelVoiceInput, showVoiceActionGroup, voice]);

  /**
   * A surrounding Radix layer (dialog, sheet) dismisses itself on Escape from
   * a document capture listener, before the editor's bubbling key handlers
   * run. Window capture runs first, so an open composer menu or a visible
   * suggestion takes this Escape and the layer takes the next one.
   */
  const suggestionTakesEscape = suggestion !== null && suggestionVisible;
  const voiceTakesEscape = showVoiceActionGroup && voice !== undefined;

  useEffect(() => {
    if (voiceTakesEscape || (!composerMenuOpen && !suggestionTakesEscape)) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        !(event.target instanceof Node)
      ) {
        return;
      }

      if (composerMenuOpen) {
        if (
          !formRef.current?.contains(event.target) &&
          !typeaheadMenuRef.current?.contains(event.target)
        )
          return;

        if (
          popupOpen &&
          event.target instanceof Element &&
          event.target.closest("[data-composer-popup-escape='custom']") !== null
        ) {
          return;
        }

        event.preventDefault();
        event.stopPropagation();

        if (skillPicker.active) skillPicker.back();
        else dismissComposerMenu(true);

        return;
      }

      if (
        suggestion === null ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        !editorRef.current?.view.dom.contains(event.target)
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      suggestion.onDismiss();
    };

    window.addEventListener("keydown", handleKeyDown, true);

    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [
    composerMenuOpen,
    dismissComposerMenu,
    popupOpen,
    suggestion,
    suggestionTakesEscape,
    skillPicker,
    voiceTakesEscape,
  ]);

  const hasResultsTypeahead =
    showTypeaheadMenu && typeaheadMenuState.state.kind === "results";

  const activeOptionId =
    hasResultsTypeahead &&
    !isFindSkillsSelected &&
    selectedIndex >= 0 &&
    selectedIndex < activeSuggestions.length
      ? `${typeaheadOptionIdPrefix}-${selectedIndex}`
      : null;

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;

    const dom = editor.view.dom;

    if (showTypeaheadMenu) {
      dom.setAttribute("role", "combobox");
      dom.setAttribute("aria-haspopup", "listbox");
      dom.setAttribute("aria-expanded", "true");

      if (hasResultsTypeahead) {
        dom.setAttribute("aria-controls", typeaheadListboxId);
      } else {
        dom.removeAttribute("aria-controls");
      }

      if (activeOptionId !== null) {
        dom.setAttribute("aria-activedescendant", activeOptionId);
      } else {
        dom.removeAttribute("aria-activedescendant");
      }
    } else {
      dom.setAttribute("role", "textbox");
      dom.removeAttribute("aria-haspopup");
      dom.removeAttribute("aria-expanded");
      dom.removeAttribute("aria-controls");
      dom.removeAttribute("aria-activedescendant");
    }
  }, [
    activeOptionId,
    editor,
    hasResultsTypeahead,
    showTypeaheadMenu,
    typeaheadListboxId,
  ]);

  const plusButton =
    plusMenu === "inline" ? (
      <ComposerPlusMenuSlot
        actions={promptActions}
        chat={chatMenu}
        onAttach={
          onAttachFiles ? () => attachmentInputRef.current?.click() : undefined
        }
        onAction={applyPromptAction}
      />
    ) : null;

  const threadDetails = useComposerThreadDetails(
    composerStaticView.scope.kind,
    suppressPluginComposerCustomizations,
  );

  const machineInDetails =
    machineAccessory === null && threadDetails?.machineId != null;

  const machine = machineInDetails ? threadDetails.content : machineAccessory;

  const statusActions = suppressPluginComposerCustomizations ? null : (
    <>
      {!machineInDetails && threadDetails ? (
        <ComposerControl name="Chat details" fold>
          {threadDetails.content}
        </ComposerControl>
      ) : null}
      <ComposerStatusActionsSlot panelTrigger={false} />
    </>
  );

  const suggestionCard =
    suggestionCardMode &&
    suggestionVisible &&
    suggestion !== null &&
    suggestion.status !== "ready" ? (
      <ComposerSuggestionCard
        suggestion={suggestion}
        animate={suggestionReveal.animate}
      />
    ) : null;

  const editorSlot = (
    <ComposerEditorSlot
      editor={editor}
      scrollContainerRef={editorScrollContainerRef}
      hasDraft={hasAnyText}
      onResizeEditor={scheduleRevealEditorSelection}
      inputLocked={composerInputLocked}
      isCompactLayout={showCompactLayout}
      minHeight={minHeight}
      layout={editorLayout}
      resolveMentionLink={resolveEditorMentionLink}
      leadingInset={leading !== undefined}
      suggestion={
        suggestionOverlayShown && suggestion !== null ? (
          <ComposerSuggestion
            suggestion={suggestion}
            engaged={suggestionEngaged}
            touch={isPointerCoarse}
            onInsert={insertSuggestion}
          />
        ) : null
      }
      suggestionTitle={
        suggestionOverlayShown && suggestion
          ? suggestion.status === "ready"
            ? suggestion.text
            : suggestion.status === "failed"
              ? suggestion.message
              : suggestion.status === "none"
                ? suggestion.reason
                : undefined
          : undefined
      }
      animateSuggestion={suggestionReveal.animate}
      onPointerDown={handleEditorScrollPointerDown}
    />
  );

  return (
    <PromptImageAnchorContext.Provider value={imageAnchorContext}>
      {suggestionCard}
      <form
        ref={formRef}
        data-promptbox=""
        data-web-interface-refresh-blocked={
          hasAnyText ||
          hasAnyMention ||
          attachments.length > 0 ||
          isAttaching ||
          isSubmitting
            ? ""
            : undefined
        }
        data-promptbox-compact={showCompactLayout ? "" : undefined}
        data-promptbox-voice-active={showVoiceActionGroup ? "" : undefined}
        onSubmit={handleSubmit}
        onKeyDown={(event) => handleComposerMenuKeyDown(event.nativeEvent)}
        onMouseDown={handlePromptBoxMouseDown}
        onDragOver={(event) => {
          if (!onAttachFiles) return;
          event.preventDefault();

          if (isFileDrag(event.dataTransfer))
            showFileDropHighlight(event.currentTarget);
        }}
        onDrop={(event) => {
          if (!onAttachFiles) return;
          event.preventDefault();
          clearFileDropHighlight();

          if (
            !event.dataTransfer?.files ||
            event.dataTransfer.files.length === 0
          )
            return;
          dropFiles(Array.from(event.dataTransfer.files), {
            left: event.clientX,
            top: event.clientY,
          });
        }}
        className={promptBoxFrameClass(surface, showCompactLayout)}
      >
        <input
          ref={attachmentInputRef}
          type="file"
          aria-label="Attach files"
          accept={
            imagePreviews
              ? "image/png,image/jpeg,image/webp,image/gif"
              : undefined
          }
          multiple
          className="hidden"
          onChange={handleAttachmentInputChange}
        />
        {goalMode && !showVoiceActionGroup ? (
          <div className="flex items-center px-3 pt-2">
            <button
              type="button"
              aria-label="Exit goal mode"
              className="inline-flex items-center gap-1.5 rounded-md bg-surface-recessed px-2 py-1 text-xs font-medium text-foreground hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-ring"
              onClick={() => {
                changeDraft(value, [...mentionRanges]);

                if (editor) focusAfterPromptAction(editor, "end");
              }}
            >
              <Icon
                name="Target"
                className="size-3.5 text-timeline-accent"
                aria-hidden
              />
              Goal
              <Icon
                name="X"
                className="size-3.5 text-muted-foreground"
                aria-hidden
              />
            </button>
          </div>
        ) : null}
        {modeHeader ? (
          <div
            inert={showVoiceActionGroup ? true : undefined}
            className="px-3 pt-1.5"
          >
            {modeHeader}
          </div>
        ) : null}
        <div
          data-promptbox-layout=""
          className={cn(
            "grid min-w-0 grid-cols-[minmax(0,1fr)]",
            showCompactLayout && "relative",
          )}
          style={{ gridTemplateRows: "1fr" }}
        >
          <div
            data-promptbox-main=""
            className={cn(
              "min-h-0 overflow-hidden",
              showCompactLayout && "relative flex h-12 items-center",
              showVoiceActionGroup && "pointer-events-none",
            )}
          >
            {header && !showCompactLayout ? (
              <div
                data-promptbox-expanded-only=""
                inert={showVoiceActionGroup ? true : undefined}
                className="pl-4 pr-14 pt-3"
              >
                {header}
              </div>
            ) : null}
            {showCompactLayout ? (
              <AttachmentPreview
                compact
                attachments={orderedAttachments}
                imagePreviews={imagePreviews}
                pendingUploads={pendingUploads}
                attachmentProjectId={attachmentProjectId}
                expandedImageIndex={expandedImageIndex}
                onExpandedImageIndexChange={setExpandedImageIndex}
                onRemoveAttachment={onRemoveAttachment}
              />
            ) : null}
            <div
              data-promptbox-input-region=""
              aria-hidden={
                showCompactLayout && showVoiceActionGroup ? true : undefined
              }
              className={cn(
                "relative",
                showCompactLayout && "min-w-0 flex-1",
                showCompactLayout && showVoiceActionGroup && "invisible",
              )}
            >
              {!showCompactLayout && !replyField ? (
                <div data-promptbox-expanded-only="">
                  <AppCommandShortcutHint
                    shortcut={focusComposerShortcut}
                    className="absolute right-2 top-2 z-20 group-focus-within/promptbox:hidden"
                  />
                </div>
              ) : null}
              {leading === undefined ? (
                editorSlot
              ) : (
                <div className="flex min-w-0 items-start">
                  <div
                    data-promptbox-leading=""
                    className="mt-3 flex h-7 shrink-0 items-center pl-4"
                  >
                    {leading}
                  </div>
                  <div className="min-w-0 flex-1">{editorSlot}</div>
                </div>
              )}
            </div>

            <PluginComposerViewProvider
              {...(activeDraftController !== undefined
                ? { staticView: composerStaticView }
                : { value: composerView })}
            >
              <ComposerCommandOwnerProvider value={ownsCommandTarget}>
                {onFocusCommand !== undefined ? (
                  <ComposerCommand
                    command="composer.focus"
                    run={onFocusCommand}
                  />
                ) : null}
                {pluginComposerHost !== null &&
                !suppressPluginComposerCustomizations ? (
                  <PluginComposerCommands />
                ) : null}
              </ComposerCommandOwnerProvider>
              <ComposerPopupHost
                open={composerMenuOpen}
                placement={mentionMenuPlacement}
                label={popupContribution?.popup.label ?? "Suggestions"}
                interactive={popupContribution !== null}
                popupKey={popupContribution?.key ?? null}
                reportLayout={reportQueuedEditorTypeaheadLayout}
                popupRef={typeaheadMenuRef}
                composerRef={formRef}
                onClose={dismissComposerMenu}
              >
                {popupContribution !== null ? (
                  <PluginComposerPopup
                    key={
                      composerMenu?.kind === "plugin" &&
                      composerMenu.initialSkillQuery !== undefined
                        ? `${popupContribution.key}:${composerMenu.openSeq}`
                        : popupContribution.key
                    }
                    contribution={popupContribution}
                    initialSkillQuery={
                      composerMenu?.kind === "plugin"
                        ? composerMenu.initialSkillQuery
                        : undefined
                    }
                    onClose={() => dismissComposerMenu(true)}
                  />
                ) : (
                  <MentionMenu
                    state={typeaheadMenuState}
                    listboxId={typeaheadListboxId}
                    optionIdPrefix={typeaheadOptionIdPrefix}
                    commandQuery={activeCommandQuery}
                    commandErrorMessage={commandErrorMessage}
                    skillNotice={
                      skillPicker.active?.message ??
                      typeahead.command.resolver?.notice
                    }
                    onSkillBack={
                      skillPicker.active ? skillPicker.back : undefined
                    }
                    onSkillRetry={
                      !skillPicker.active &&
                      typeahead.command.resolver?.notice &&
                      !typeahead.command.resolver.offline.length
                        ? () => {
                            void typeahead.command.resolver
                              ?.retry()
                              .catch(() =>
                                appToast.error("Couldn’t refresh skills."),
                              );
                          }
                        : undefined
                    }
                    pickingProject={projectPicker !== undefined}
                    mentionErrorMessage={
                      projectPicker ? null : mentionErrorMessage
                    }
                    selectedIndex={isFindSkillsSelected ? -1 : selectedIndex}
                    hasExplicitSelection={hasExplicitSelection}
                    findSkills={
                      canFindSkills
                        ? {
                            selected: isFindSkillsSelected,
                            open: openFindSkills,
                            onSelect: () =>
                              setSelectedSuggestionKey(
                                FIND_SKILLS_SUGGESTION_KEY,
                              ),
                          }
                        : undefined
                    }
                    onSelect={(item) =>
                      setSelectedSuggestionKey(typeaheadSuggestionKey(item))
                    }
                    onApply={applyTrigger}
                    onDismiss={
                      isPointerCoarse ? dismissComposerMenu : undefined
                    }
                    onCommandLoadMore={
                      canLoadMoreCommands ? loadMoreCommands : undefined
                    }
                  />
                )}
              </ComposerPopupHost>
            </PluginComposerViewProvider>

            {!showCompactLayout ? (
              <div
                data-promptbox-expanded-only=""
                inert={showVoiceActionGroup ? true : undefined}
              >
                <AttachmentPreview
                  inlineImages={inlineImages}
                  attachments={orderedAttachments}
                  imagePreviews={imagePreviews}
                  pendingUploads={trayUploads}
                  attachmentProjectId={attachmentProjectId}
                  expandedImageIndex={expandedImageIndex}
                  onExpandedImageIndexChange={setExpandedImageIndex}
                  onRemoveAttachment={onRemoveAttachment}
                />
              </div>
            ) : null}
            {goalError && !showVoiceActionGroup ? (
              <div
                role="alert"
                className="mx-3 mb-1 wrap-anywhere text-xs text-destructive-text"
              >
                {goalError}
              </div>
            ) : null}
            {attachmentError || hasUnclearImages ? (
              <div
                role="alert"
                className="mx-3 mb-1 mt-1 text-xs text-destructive-text"
              >
                {attachmentError ?? UNCLEAR_IMAGE_MESSAGE}
              </div>
            ) : null}

            <VoiceDraftChips
              jobs={voice?.pendingTranscriptions}
              compact={showCompactLayout}
            />

            <PluginComposerViewProvider
              {...(activeDraftController !== undefined
                ? { staticView: composerStaticView }
                : { value: composerView })}
            >
              <ComposerToolbar
                rowRef={actionRowRef}
                arranged
                enabled={
                  !showCompactLayout && !replyField && plusMenu === "inline"
                }
                narrow={
                  footerStart != null && (isCompactViewport || narrowActionRow)
                }
              >
                <div
                  ref={actionRowRef}
                  data-promptbox-action-row=""
                  className={cn(
                    "relative flex min-w-0 shrink-0 select-none flex-row flex-nowrap items-center gap-1 pb-2 pl-3.5 pr-3.25 pt-1.5",
                    !showCompactLayout &&
                      "min-h-11.5 max-md:min-h-9 max-md:flex-nowrap max-md:gap-1 max-md:px-1.5 max-md:pb-1 max-md:pt-0 max-md:pointer-coarse:min-h-11",
                    narrowActionRow && "flex-wrap",
                    showCompactLayout && "flex-nowrap gap-0 p-0 pr-2",
                    showCompactLayout &&
                      showVoiceActionGroup &&
                      "absolute inset-0",
                  )}
                >
                  {voice && isVoiceActionPresent ? (
                    <div
                      data-promptbox-voice-controls=""
                      data-voice-transition={voiceActionTransition}
                      inert={isVoiceActionVisible ? undefined : true}
                      aria-hidden={isVoiceActionVisible ? undefined : true}
                      className={cn(
                        "absolute inset-0 z-10 min-w-0 origin-center transition-[opacity,translate,scale] motion-reduce:transition-none",
                        isVoiceActionVisible
                          ? "pointer-events-auto translate-y-0 scale-100 opacity-100 duration-(--motion-duration-base)"
                          : "pointer-events-none translate-y-1 scale-[0.985] opacity-0 duration-(--motion-duration-fast)",
                      )}
                    >
                      <VoiceRecordingBar
                        isCompact={showCompactLayout}
                        state={renderedVoiceActionState}
                        stream={voice.stream}
                        microphoneWarning={voice.microphoneWarning}
                        submitIcon={submitIcon ?? "ArrowRight"}
                        onConfirm={voice.stop}
                        onSend={
                          replyField || voice.canSend === false
                            ? undefined
                            : voice.send
                        }
                        onCancel={cancelVoiceInput}
                      />
                    </div>
                  ) : null}
                  {!showCompactLayout ? (
                    <div
                      data-promptbox-expanded-only=""
                      data-composer-side="left"
                      data-promptbox-standard-actions=""
                      className={cn(
                        "flex min-w-0 flex-row flex-nowrap items-center gap-1 transition-[opacity,translate] motion-reduce:transition-none",
                        "overflow-x-auto overscroll-x-contain [scrollbar-width:none]",
                        narrowActionRow
                          ? "basis-full empty:hidden"
                          : plusMenu === "attachments"
                            ? "flex-1"
                            : "flex-1 md:flex-initial",
                        showVoiceActionGroup
                          ? "pointer-events-none translate-y-1 opacity-0 duration-(--motion-duration-fast)"
                          : "translate-y-0 opacity-100 duration-(--motion-duration-base)",
                      )}
                      inert={showVoiceActionGroup ? true : undefined}
                    >
                      {plusMenu === "attachments" && onAttachFiles && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className={COMPOSER_TOOL_BUTTON_CLASS}
                          disabled={replyField?.disabled}
                          aria-label={
                            replyField ? "Add image" : "Add screenshots"
                          }
                          onClick={() => attachmentInputRef.current?.click()}
                        >
                          <Icon name="Plus" className="size-4" aria-hidden />
                        </Button>
                      )}
                      <ComposerLane side="left" />
                      {plusButton && (
                        <ComposerControl name="Add">
                          {plusButton}
                        </ComposerControl>
                      )}
                      {footerStart}
                    </div>
                  ) : null}
                  <div
                    data-composer-side="right"
                    data-promptbox-standard-actions=""
                    className={cn(
                      "ml-auto flex shrink-0 flex-row flex-nowrap items-center justify-end gap-1 transition-[opacity,translate] motion-reduce:transition-none max-md:flex-nowrap max-md:gap-0",
                      showCompactLayout
                        ? "max-w-full flex-none"
                        : narrowActionRow
                          ? "min-w-0 shrink basis-full"
                          : "md:flex-auto",
                      !showCompactLayout &&
                        "min-w-0 overflow-x-auto [scrollbar-width:none] justify-end-safe",
                      !showCompactLayout &&
                        isCompactViewport &&
                        threadDetails &&
                        "min-w-0 max-w-[65%]",
                      showVoiceActionGroup
                        ? "pointer-events-none translate-y-1 opacity-0 duration-(--motion-duration-fast)"
                        : "translate-y-0 opacity-100 duration-(--motion-duration-base)",
                    )}
                    inert={showVoiceActionGroup ? true : undefined}
                  >
                    <ComposerLane side="right" />
                    {machine ? (
                      <ComposerControl name="Machine" fold>
                        <div
                          data-composer-machine=""
                          className="flex max-w-[clamp(2rem,20cqi,9rem)] min-w-0 shrink-0 items-center empty:hidden [&>button]:max-w-full"
                        >
                          {machine}
                        </div>
                      </ComposerControl>
                    ) : null}
                    {!showCompactLayout &&
                      !suppressPluginComposerCustomizations && (
                        <ComposerStatusActionsSlot panelTrigger />
                      )}
                    {showCompactLayout ? (
                      submitAccessory
                    ) : (
                      <>
                        <ComposerRailExtras
                          fillsRow={narrowActionRow}
                          pinned={statusActions}
                        >
                          {submitAccessory}
                        </ComposerRailExtras>
                        <ComposerActionsSlot
                          includePluginContributions={
                            !suppressPluginComposerCustomizations
                          }
                          includeStatusActions={false}
                        />
                      </>
                    )}
                    {contextIndicator && (
                      <ComposerControl name="Context" fold>
                        {contextIndicator}
                      </ComposerControl>
                    )}
                    {(!showCompactLayout || showCompactVoiceAction) &&
                    voice &&
                    !showVoiceActionGroup &&
                    (!showVoiceAsPrimaryAction || showStop) ? (
                      <ComposerControl name="Voice">
                        <VoiceInputButton
                          warning={voice?.microphoneWarning ?? null}
                          data-promptbox-expanded-only={
                            showCompactLayout ? undefined : ""
                          }
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label={
                            !voice.isSupported
                              ? voiceUnsupportedMessage(
                                  voice.unsupportedReason ?? null,
                                )
                              : "Start voice input"
                          }
                          disabled={!canStartVoiceInput}
                          onPointerDown={handleVoicePointerDown}
                          onClick={startVoiceInput}
                          className={
                            showCompactLayout
                              ? COMPACT_PROMPT_ACTION_BUTTON_CLASS
                              : COMPOSER_TOOL_BUTTON_CLASS
                          }
                        >
                          <Icon name="Mic" className="size-4" />
                        </VoiceInputButton>
                      </ComposerControl>
                    ) : null}
                    {!replyField && (
                      <ComposerControl
                        name="Send"
                        required={Boolean(stopRun || showStop)}
                      >
                        <div
                          data-promptbox-submit-group=""
                          className="flex shrink-0 flex-row items-center"
                        >
                          {showStop ? (
                            <PromptStopButton
                              onStop={stopRun}
                              hint={stopHint}
                              className={
                                showCompactLayout
                                  ? COMPACT_PROMPT_SEND_BUTTON_CLASS
                                  : cn("ml-1", COMPOSER_SEND_BUTTON_CLASS)
                              }
                            />
                          ) : showVoiceAsPrimaryAction ? (
                            <VoiceInputButton
                              warning={voice?.microphoneWarning ?? null}
                              data-promptbox-submit-action=""
                              type="button"
                              size={showCompactLayout ? "icon" : "sm"}
                              variant="default"
                              aria-label="Start voice input"
                              onPointerDown={handleVoicePointerDown}
                              onClick={startVoiceInput}
                              className={cn(
                                showCompactLayout
                                  ? COMPACT_PROMPT_SEND_BUTTON_CLASS
                                  : ["ml-1", COMPOSER_SEND_BUTTON_CLASS],
                              )}
                            >
                              <Icon name="Mic" className="size-4" />
                            </VoiceInputButton>
                          ) : (
                            <>
                              {stopRun ? (
                                <PromptStopButton
                                  inline
                                  onStop={stopRun}
                                  hint={stopHint}
                                  className={
                                    showCompactLayout
                                      ? COMPACT_PROMPT_ACTION_BUTTON_CLASS
                                      : COMPOSER_TOOL_BUTTON_CLASS
                                  }
                                />
                              ) : null}
                              <ComposerSendMenu
                                actions={canSubmit ? menuActions : undefined}
                                isPointerCoarse={isPointerCoarse}
                                includePluginContributions={
                                  !suppressPluginComposerCustomizations
                                }
                                queue={swapSubmitActions}
                                hasInput={hasSubmittableInput}
                                canSubmit={canSubmit}
                                canSend={canSubmit || canSendSuggestion}
                                onSubmit={
                                  showModifierSubmitAction && onModifierSubmit
                                    ? submitModifierPrompt
                                    : undefined
                                }
                              >
                                <PromptSubmitButton
                                  canSubmit={canSubmit || canSendSuggestion}
                                  icon={submitIcon}
                                  label={
                                    canSendSuggestion
                                      ? undefined
                                      : (goalLabel ?? submitLabel)
                                  }
                                  className={cn(
                                    showCompactLayout
                                      ? COMPACT_PROMPT_SEND_BUTTON_CLASS
                                      : ["ml-1", COMPOSER_SEND_BUTTON_CLASS],
                                  )}
                                  disabledReason={
                                    !canSubmit && !canSendSuggestion
                                      ? uploadsBlockSubmission
                                        ? attachmentUploadTitle
                                        : submitDisabledReason
                                      : undefined
                                  }
                                  isBusy={
                                    isSubmitting || uploadsBlockSubmission
                                  }
                                  isCompact={showCompactLayout}
                                  onPointerDown={handleSubmitPointerDown}
                                  onClick={handleSubmitClick}
                                  onTouchSubmit={handleTouchSubmit}
                                  title={
                                    readySuggestion !== null
                                      ? "Send suggestion"
                                      : effectiveSubmitTitle
                                  }
                                />
                              </ComposerSendMenu>
                            </>
                          )}
                        </div>
                      </ComposerControl>
                    )}
                  </div>
                </div>
              </ComposerToolbar>
            </PluginComposerViewProvider>
          </div>
        </div>
      </form>
    </PromptImageAnchorContext.Provider>
  );
});
