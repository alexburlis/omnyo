import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Editor } from "@tiptap/react";
import type { ComposerView } from "@omnyo/plugin-sdk";
import type { PromptMentionCommandTrigger } from "@omnyo/domain";
import {
  DEFAULT_PLUGIN_MENTION_TRIGGER,
  findActiveTrigger,
  orderCommandSuggestions,
  type ActiveTrigger,
  type CommandMenuState,
  type MentionMenuState,
  type OrderedMentionSuggestions,
  type PluginMentionTrigger,
  type ProviderCommandSuggestion,
  type TypeaheadMenuState,
  type TypeaheadTrigger,
} from "@omnyo/client-core";
import { canLoadMoreCommandResults } from "@/components/promptbox/mentions/mention-menu-scroll";
import { useResolvedComposerPopups } from "@/components/plugin/composer-slot-hooks";
import {
  withAttachmentMentionSuggestions,
  type AttachmentMentionSuggestion,
} from "@/hooks/promptMentionCandidates";
import { useLatestRef } from "@/hooks/useLatestRef";
import type { PromptDraftAttachment } from "@omnyo/client-core";
import { isImageAttachment } from "./AttachmentPreview";
import {
  typeaheadSuggestionKey,
  type TypeaheadSuggestion,
} from "./mentions/MentionMenu";
import { useTypeaheadMenuMaxHeight } from "./useTypeaheadMenuMaxHeight";
import type { PromptMentionLinkResolver } from "./editor/prompt-mention-link";

export const FIND_SKILLS_SUGGESTION_KEY = "find-curated-skills";

export type ComposerMenuState =
  | { kind: "suggestions"; trigger: ActiveTrigger; revealOnMatch: boolean }
  | { kind: "plugin"; key: string; open: boolean; initialSkillQuery?: string }
  | null;

export interface DismissedTriggerRange {
  start: number;
  end: number;
  hasLeftRange: boolean;
  reopenBeforeOffset: number | null;
}

export interface TypeaheadMentionConfig {
  triggers?: readonly PluginMentionTrigger[];
  results: OrderedMentionSuggestions;
  isLoading: boolean;
  isRefreshing: boolean;
  isError: boolean;
  onQueryChange: (
    query: string | null,
    trigger: PluginMentionTrigger | null,
  ) => void;
  resolveLink?: PromptMentionLinkResolver;
}

export interface TypeaheadCommandConfig {
  triggers: readonly PromptMentionCommandTrigger[];
  suggestions: readonly ProviderCommandSuggestion[];
  isLoading: boolean;
  isUpdating?: boolean;
  isError: boolean;
  errorMessage?: string | null;
  hasMore: boolean;
  isLoadingMore: boolean;
  loadMore: () => void;
  onQueryChange: (
    query: string | null,
    trigger: PromptMentionCommandTrigger | null,
  ) => void;
}

export interface TypeaheadConfig {
  mention: TypeaheadMentionConfig;
  command: TypeaheadCommandConfig;
}

export const INERT_TYPEAHEAD_COMMAND_CONFIG: TypeaheadCommandConfig = {
  triggers: [],
  suggestions: [],
  isLoading: false,
  isError: false,
  hasMore: false,
  isLoadingMore: false,
  loadMore: () => {},
  onQueryChange: () => {},
};

const DEFAULT_TYPEAHEAD_MENTION_TRIGGERS = [
  DEFAULT_PLUGIN_MENTION_TRIGGER,
] as const satisfies readonly PluginMentionTrigger[];

interface UseComposerTypeaheadMenuArgs {
  editorRef: RefObject<Editor | null>;
  typeahead: TypeaheadConfig;
  attachments: readonly PromptDraftAttachment[];
  suppressPluginComposerCustomizations: boolean;
  composerScopeKind: ComposerView["scope"]["kind"];
  showVoiceActionGroup: boolean;
  mentionMenuPlacement: "top" | "bottom" | undefined;
  typeaheadMenuRef: RefObject<HTMLDivElement | null>;
  reportQueuedEditorTypeaheadLayout:
    | ((layout: { height: number; isOpen: boolean }) => void)
    | null;
}

export function useComposerTypeaheadMenu({
  editorRef,
  typeahead,
  attachments,
  suppressPluginComposerCustomizations,
  composerScopeKind,
  showVoiceActionGroup,
  mentionMenuPlacement,
  typeaheadMenuRef,
  reportQueuedEditorTypeaheadLayout,
}: UseComposerTypeaheadMenuArgs) {
  const {
    triggers: mentionTriggerChars = DEFAULT_TYPEAHEAD_MENTION_TRIGGERS,
    results: mentionResults,
    isLoading: mentionLoading,
    isRefreshing: mentionRefreshing,
    isError: mentionError,
    onQueryChange: onMentionQueryChange,
  } = typeahead.mention;

  const {
    triggers: commandTriggerChars,
    suggestions: commandSuggestions,
    isLoading: commandLoading,
    isUpdating: commandUpdating = false,
    isError: commandError,
    errorMessage: commandErrorMessage,
    hasMore: commandHasMore,
    isLoadingMore: commandIsLoadingMore,
    loadMore: loadMoreCommands,
    onQueryChange: onCommandQueryChange,
  } = typeahead.command;

  const triggerKeyRef = useRef("");
  const dismissedTriggerRef = useRef<DismissedTriggerRange | null>(null);
  const isRestoringAppliedMentionRef = useRef(false);

  const [composerMenu, setComposerMenuState] =
    useState<ComposerMenuState>(null);

  const composerMenuRef = useRef<ComposerMenuState>(null);

  const setComposerMenu = useCallback((next: ComposerMenuState) => {
    composerMenuRef.current = next;
    setComposerMenuState(next);
  }, []);

  const activeTrigger =
    composerMenu?.kind === "suggestions" ? composerMenu.trigger : null;

  const [selectedSuggestionKey, setSelectedSuggestionKey] = useState<
    string | null
  >(null);

  const triggers = useMemo<TypeaheadTrigger[]>(() => {
    const mentionTriggers = mentionTriggerChars.map((char) => ({
      char,
      kind: "mention" as const,
    }));

    if (commandTriggerChars.length === 0) {
      return mentionTriggers;
    }

    return [
      ...mentionTriggers,
      ...commandTriggerChars.map((char) => ({
        char,
        kind: "command" as const,
      })),
    ];
  }, [commandTriggerChars, mentionTriggerChars]);

  const dispatchTriggerQuery = useCallback(
    (active: ActiveTrigger | null) => {
      if (active?.kind === "mention") {
        onMentionQueryChange(active.query, active.char);
        onCommandQueryChange(null, null);

        return;
      }

      if (active?.kind === "command") {
        onCommandQueryChange(active.query, active.char);
        onMentionQueryChange(null, null);

        return;
      }

      onMentionQueryChange(null, null);
      onCommandQueryChange(null, null);
    },
    [onCommandQueryChange, onMentionQueryChange],
  );

  const dismissComposerMenu = useCallback(
    (restoreFocus = false) => {
      const current = composerMenuRef.current;
      triggerKeyRef.current = "";

      if (current?.kind === "suggestions") {
        dismissedTriggerRef.current = {
          start: current.trigger.from,
          end: current.trigger.to,
          hasLeftRange: false,
          reopenBeforeOffset: null,
        };
      }

      setComposerMenu(
        current?.kind === "plugin" ? { ...current, open: false } : null,
      );
      dispatchTriggerQuery(null);
      const currentEditor = editorRef.current;

      if (
        restoreFocus &&
        currentEditor &&
        !currentEditor.isDestroyed &&
        !currentEditor.isFocused
      )
        currentEditor.commands.focus();
    },
    [dispatchTriggerQuery, editorRef, setComposerMenu],
  );

  const dismissUnmatchedMention = useCallback(() => {
    const current = composerMenuRef.current;

    if (current?.kind !== "suggestions") return;
    triggerKeyRef.current = "";
    dismissedTriggerRef.current = {
      start: current.trigger.from,
      end: current.trigger.to,
      hasLeftRange: false,
      reopenBeforeOffset: current.trigger.to - current.trigger.from,
    };
    setComposerMenu(null);
    dispatchTriggerQuery(null);
  }, [dispatchTriggerQuery, setComposerMenu]);

  const syncTriggerState = useCallback(
    (editor: Editor) => {
      if (
        composerMenuRef.current?.kind === "plugin" &&
        composerMenuRef.current.open
      )
        return;
      const caretPosition = editor.state.selection.from;
      let dismissedTrigger = dismissedTriggerRef.current;

      const isRestoringAppliedMention =
        isRestoringAppliedMentionRef.current && dismissedTrigger !== null;

      const detectedTrigger = findActiveTrigger(editor, triggers);

      const reopensUnmatchedTrigger =
        dismissedTrigger !== null &&
        !isRestoringAppliedMention &&
        !dismissedTrigger.hasLeftRange &&
        dismissedTrigger.reopenBeforeOffset !== null &&
        detectedTrigger?.from === dismissedTrigger.start &&
        caretPosition - dismissedTrigger.start <
          dismissedTrigger.reopenBeforeOffset;

      if (reopensUnmatchedTrigger) {
        dismissedTrigger = null;
        dismissedTriggerRef.current = null;
      }

      if (dismissedTrigger && !isRestoringAppliedMention) {
        if (
          !dismissedTrigger.hasLeftRange &&
          detectedTrigger?.from === dismissedTrigger.start
        ) {
          dismissedTrigger = {
            ...dismissedTrigger,
            end: Math.max(dismissedTrigger.end, caretPosition),
          };
          dismissedTriggerRef.current = dismissedTrigger;
        }

        const isWithinDismissedRange =
          caretPosition >= dismissedTrigger.start &&
          caretPosition <= dismissedTrigger.end;

        if (!isWithinDismissedRange) {
          dismissedTriggerRef.current = {
            ...dismissedTrigger,
            hasLeftRange: true,
          };
        } else if (dismissedTrigger.hasLeftRange) {
          dismissedTriggerRef.current = null;
        }
      }

      const shouldSuppressTrigger = Boolean(
        dismissedTriggerRef.current &&
        !dismissedTriggerRef.current.hasLeftRange &&
        (isRestoringAppliedMention ||
          (caretPosition >= dismissedTriggerRef.current.start &&
            caretPosition <= dismissedTriggerRef.current.end)),
      );

      const nextTrigger = shouldSuppressTrigger ? null : detectedTrigger;

      const nextKey = nextTrigger
        ? `${nextTrigger.kind}:${nextTrigger.from}:${nextTrigger.to}:${nextTrigger.query}`
        : "";

      if (nextKey !== triggerKeyRef.current) {
        triggerKeyRef.current = nextKey;
        setSelectedSuggestionKey(null);
      }

      const previousMenu = composerMenuRef.current;

      setComposerMenu(
        nextTrigger
          ? {
              kind: "suggestions",
              trigger: nextTrigger,
              revealOnMatch:
                reopensUnmatchedTrigger ||
                (previousMenu?.kind === "suggestions" &&
                  previousMenu.revealOnMatch &&
                  previousMenu.trigger.from === nextTrigger.from),
            }
          : previousMenu?.kind === "plugin"
            ? previousMenu
            : null,
      );

      dispatchTriggerQuery(nextTrigger);
    },
    [dispatchTriggerQuery, setComposerMenu, triggers],
  );

  const syncTriggerStateRef = useLatestRef(syncTriggerState);

  const activeTriggerKind = activeTrigger?.kind ?? null;

  const canLoadMoreCommands =
    activeTriggerKind === "command" &&
    canLoadMoreCommandResults({
      hasMore: commandHasMore,
      isError: commandError,
      isLoadingMore: commandIsLoadingMore,
    });

  const activeCommandQuery =
    activeTrigger?.kind === "command" ? activeTrigger.query : "";

  const orderedCommandSuggestions = useMemo(
    () => orderCommandSuggestions(commandSuggestions, activeCommandQuery),
    [activeCommandQuery, commandSuggestions],
  );

  const activeMentionQuery =
    activeTrigger?.kind === "mention" ? activeTrigger.query.trim() : "";

  const isDefaultMentionTrigger =
    activeTrigger?.kind === "mention" &&
    activeTrigger.char === DEFAULT_PLUGIN_MENTION_TRIGGER;

  const attachmentMentionSuggestions = useMemo(
    () =>
      attachments
        .filter((attachment) => !isImageAttachment(attachment))
        .map((attachment): AttachmentMentionSuggestion => ({
          kind: "attachment",
          path: attachment.path,
          name: attachment.name,
          replacement: `@${attachment.name}`,
        })),
    [attachments],
  );

  const composerMentionResults = useMemo(
    () =>
      isDefaultMentionTrigger
        ? withAttachmentMentionSuggestions({
            attachments: attachmentMentionSuggestions,
            query: activeMentionQuery,
            results: mentionResults,
          })
        : mentionResults,
    [
      activeMentionQuery,
      attachmentMentionSuggestions,
      isDefaultMentionTrigger,
      mentionResults,
    ],
  );

  const activeSuggestions = useMemo<readonly TypeaheadSuggestion[]>(
    () =>
      activeTriggerKind === "command"
        ? orderedCommandSuggestions
        : activeTriggerKind === "mention"
          ? composerMentionResults.suggestions
          : [],
    [
      activeTriggerKind,
      composerMentionResults.suggestions,
      orderedCommandSuggestions,
    ],
  );

  const selectedSuggestionIndex = useMemo(() => {
    if (selectedSuggestionKey === null) return -1;

    return activeSuggestions.findIndex(
      (suggestion) =>
        typeaheadSuggestionKey(suggestion) === selectedSuggestionKey,
    );
  }, [activeSuggestions, selectedSuggestionKey]);

  const selectedIndex = Math.max(0, selectedSuggestionIndex);

  const popups = useResolvedComposerPopups(
    suppressPluginComposerCustomizations ? null : composerScopeKind,
  );

  const skillSearchPopup = popups.find(
    ({ pluginId, popup }) =>
      pluginId === "skill-discovery" && popup.id === "find-skills",
  );

  const canFindSkills =
    activeTrigger?.kind === "command" &&
    activeTrigger.char === "/" &&
    skillSearchPopup !== undefined;

  const isFindSkillsSelected =
    canFindSkills &&
    (selectedSuggestionKey === FIND_SKILLS_SUGGESTION_KEY ||
      (activeSuggestions.length === 0 && activeTrigger.query.length === 0));

  const mentionMenuState: MentionMenuState =
    composerMentionResults !== mentionResults
      ? {
          kind: "results",
          results: composerMentionResults,
          refreshing: mentionRefreshing,
        }
      : activeMentionQuery.length === 0
        ? { kind: "hint" }
        : mentionLoading
          ? { kind: "loading" }
          : mentionError
            ? { kind: "error" }
            : {
                kind: "results",
                results: mentionResults,
                refreshing: mentionRefreshing,
              };

  const commandMenuState: CommandMenuState = commandLoading
    ? { kind: "loading" }
    : commandError
      ? { kind: "error" }
      : {
          kind: "results",
          suggestions: orderedCommandSuggestions,
          isUpdating: commandUpdating,
        };

  const isCommandTriggerLiteral =
    activeTriggerKind === "command" &&
    !canFindSkills &&
    !commandLoading &&
    !commandUpdating &&
    !commandError &&
    commandSuggestions.length === 0;

  const isBareNonDefaultMentionTrigger =
    activeTrigger?.kind === "mention" &&
    activeTrigger.char !== DEFAULT_PLUGIN_MENTION_TRIGGER &&
    activeMentionQuery.length === 0;

  const isUnmatchedMultiwordMention =
    activeTriggerKind === "mention" &&
    activeMentionQuery.includes(" ") &&
    !mentionLoading &&
    !mentionError &&
    !mentionRefreshing &&
    activeSuggestions.length === 0;

  useEffect(() => {
    if (isUnmatchedMultiwordMention) dismissUnmatchedMention();
  }, [dismissUnmatchedMention, isUnmatchedMultiwordMention]);

  const isHiddenUntilMatch =
    composerMenu?.kind === "suggestions" &&
    composerMenu.revealOnMatch &&
    !canFindSkills &&
    activeSuggestions.length === 0;

  const showTypeaheadMenu =
    !showVoiceActionGroup &&
    activeTrigger !== null &&
    !isCommandTriggerLiteral &&
    !isUnmatchedMultiwordMention &&
    !isHiddenUntilMatch &&
    !isBareNonDefaultMentionTrigger;

  useTypeaheadMenuMaxHeight(
    typeaheadMenuRef,
    showTypeaheadMenu && mentionMenuPlacement === "top",
  );

  const popupContribution =
    composerMenu?.kind === "plugin"
      ? (popups.find((popup) => popup.key === composerMenu.key) ?? null)
      : null;

  const popupOpen =
    composerMenu?.kind === "plugin" &&
    composerMenu.open &&
    popupContribution !== null;

  const composerMenuOpen = popupOpen || showTypeaheadMenu;

  const typeaheadMenuState: TypeaheadMenuState =
    activeTriggerKind === "command"
      ? { trigger: "command", state: commandMenuState }
      : { trigger: "mention", state: mentionMenuState };

  useLayoutEffect(() => {
    if (reportQueuedEditorTypeaheadLayout === null) return;
    const menu = typeaheadMenuRef.current;

    if (!composerMenuOpen || menu === null) {
      reportQueuedEditorTypeaheadLayout({ height: 0, isOpen: false });

      return;
    }

    const reportOpenLayout = () => {
      reportQueuedEditorTypeaheadLayout({
        height: menu.getBoundingClientRect().height,
        isOpen: true,
      });
    };

    reportOpenLayout();

    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(reportOpenLayout);

    resizeObserver?.observe(menu);

    return () => {
      resizeObserver?.disconnect();
      reportQueuedEditorTypeaheadLayout({ height: 0, isOpen: false });
    };
  }, [reportQueuedEditorTypeaheadLayout, composerMenuOpen, typeaheadMenuRef]);

  useEffect(() => {
    if (
      selectedSuggestionKey !== null &&
      selectedSuggestionIndex === -1 &&
      !(canFindSkills && selectedSuggestionKey === FIND_SKILLS_SUGGESTION_KEY)
    ) {
      setSelectedSuggestionKey(null);
    }
  }, [canFindSkills, selectedSuggestionIndex, selectedSuggestionKey]);

  useEffect(() => {
    if (
      activeTriggerKind !== "command" ||
      !canLoadMoreCommands ||
      activeSuggestions.length === 0
    ) {
      return;
    }

    const prefetchIndex = Math.max(0, activeSuggestions.length - 3);

    if (selectedIndex >= prefetchIndex) {
      loadMoreCommands();
    }
  }, [
    activeSuggestions.length,
    activeTriggerKind,
    canLoadMoreCommands,
    loadMoreCommands,
    selectedIndex,
  ]);

  return {
    triggerKeyRef,
    dismissedTriggerRef,
    isRestoringAppliedMentionRef,
    composerMenu,
    composerMenuRef,
    setComposerMenu,
    activeTrigger,
    selectedSuggestionKey,
    setSelectedSuggestionKey,
    triggers,
    dispatchTriggerQuery,
    dismissComposerMenu,
    dismissUnmatchedMention,
    syncTriggerState,
    syncTriggerStateRef,
    activeTriggerKind,
    activeCommandQuery,
    orderedCommandSuggestions,
    activeSuggestions,
    selectedSuggestionIndex,
    selectedIndex,
    popups,
    skillSearchPopup,
    canFindSkills,
    isFindSkillsSelected,
    commandLoading,
    commandUpdating,
    commandError,
    commandErrorMessage,
    commandHasMore,
    commandIsLoadingMore,
    canLoadMoreCommands,
    loadMoreCommands,
    showTypeaheadMenu,
    popupContribution,
    popupOpen,
    composerMenuOpen,
    typeaheadMenuState,
  };
}
