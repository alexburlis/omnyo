import { useAtomValue } from "jotai";
import { PromptStopButton } from "./PromptStopButton";
import { ComposerControl } from "./ComposerToolbar";
import {
  useInterfaceOption,
  minimalistLiveActivityAtom,
} from "@/lib/interface-detail";
import {
  calculateContextWindowUsagePercent,
  CONTEXT_WARNING_PERCENT,
  formatCompactTokenCount,
} from "@/components/thread/timeline/thread-context-window-usage";
import { LiveDurationText } from "@/components/thread/timeline/LiveDurationText";
import {
  useAppCommandHandler,
  useDesktopMenuTitle,
} from "@/components/commands/AppCommandProvider";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { Button } from "@omnyo/shared-ui/button";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { DOCKED_PROMPT_SURFACE } from "./prompt-box-surface";
import type { FollowUpSubmitMode, PromptDraftState } from "@omnyo/client-core";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type FocusEvent as ReactFocusEvent,
  type ReactNode,
} from "react";
import type {
  PromptTextMention,
  ThreadRuntimeDisplayStatus,
  ThreadTimelineActivePromptMode,
} from "@omnyo/domain";
import type { PluginComposerScope } from "@omnyo/plugin-sdk";
import type { ComposerTextEffectSource } from "@/lib/composer-text-effects";
import { modifierSubmitShortcutLabel } from "./modifier-submit-shortcut";
import {
  COMPOSER_SHELL_PLACEHOLDER,
  COMPOSER_SHELL_TRIGGER,
  ComposerShellModeHeader,
  ComposerTerminalCard,
  ComposerTerminalToggleButton,
  useComposerTerminal,
} from "./composer-terminal";
import {
  APP_COMPOSER_SELECTOR,
  composerOwnsCommand,
  resolveComposerCommandScope,
} from "@/lib/composer-command-ownership";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import {
  MOTION_DURATION_MS,
  REVEALED_CONTENT_MOTION,
  useChangedSinceMount,
} from "@omnyo/shared-ui/motion";
import { glidePromptBoxHeight } from "./prompt-box-height-glide";
import { COMPOSER_TOOL_BUTTON_CLASS } from "./composer-tool-button";
import { ComposerBannersSlot } from "@/components/plugin/PluginComposerBanners";
import { MobilePendingInteractionProvider } from "@/components/thread/pending-interactions/MobilePendingInteraction";
import { useMobileNeedsYouReopen } from "@/components/thread/mobile-needs-you";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import {
  ComposerAboveDock,
  ComposerBannerStack,
  ComposerChromeProvider,
  ComposerErrorCard,
  ComposerLiveActivityRegistrar,
  ComposerStripButton,
  ComposerStripRow,
  ComposerUnifiedStrip,
  useRegisterComposerStripItem,
} from "./chrome";
import { ComposerLiveStatus } from "./ComposerLiveStatus";
import type { ComposerWorkingState } from "./composer-activity";
import {
  PluginComposerHostProvider,
  PluginComposerViewProvider,
  type PluginComposerHost,
  usePluginComposerStaticViewModel,
  usePluginComposerViewModel,
} from "@/components/plugin/plugin-composer-host";
import type {
  PromptDraftController,
  PromptDraftStructuralSnapshot,
} from "@/hooks/usePromptDraftStorage";
import {
  ComposerExtensionHost,
  useComposerExtensionController,
} from "@/components/plugin/ComposerExtensionHost";
import {
  DEFAULT_COMPOSER_SCOPE,
  PromptBoxInternal,
  type AttachmentsConfig,
  type HistoryConfig,
  type PromptBoxAction,
  type PromptBoxHandle,
  type PromptBoxInputMode,
  type PromptSubmitOptions,
  type TypeaheadConfig,
} from "@/components/promptbox/PromptBoxInternal";
import { usePromptModePermissionDisplay } from "@/components/promptbox/usePromptModePermissionDisplay";
import { usePromptVoice } from "@/components/promptbox/usePromptVoice";
import { PermissionModePicker } from "@/components/pickers/PermissionModePicker";
import {
  ExecutionControls,
  type ExecutionControlsProps,
  type ExecutionPermissionConfig,
} from "@/components/promptbox/ExecutionControls";
import { useBottomAnchoredScrollActions } from "@/components/ui/bottom-anchored-scroll-body.js";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { usePointerCoarse } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { ThreadTimelineScrollToBottomButton } from "@/views/thread-detail/ThreadTimelineScrollToBottomButton";
import { ThreadContextWindowIndicator } from "@/components/thread/timeline";
import type { PromptBoxChatMenu } from "@/components/promptbox/PromptBoxActionsMenu";
import {
  AutoCompactionChip,
  CompactBeforeSendChip,
  type AutoCompactionOffer,
  type CompactBeforeSendOffer,
} from "@/components/promptbox/CompactBeforeSendChip";
import { useComposerThreadDetails } from "./ComposerThreadDetailsContext";
import {
  ThreadExecutionMachine,
  WaitingExecutionMachine,
} from "./ThreadExecutionMachine";

type PromptBoxWithScrollAnchorProps = ComponentProps<
  typeof PromptBoxInternal
> & {
  scrollToBottomOnSubmit?: boolean;
};

const PromptBoxWithScrollAnchor = memo(function PromptBoxWithScrollAnchor({
  onSubmit,
  scrollToBottomOnSubmit = true,
  submission,
  ...promptBoxProps
}: PromptBoxWithScrollAnchorProps) {
  const bottomAnchor = useBottomAnchoredScrollActions();
  const scrollFrameRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (
        scrollFrameRef.current !== null &&
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(scrollFrameRef.current);
        scrollFrameRef.current = null;
      }
    },
    [],
  );

  const scheduleScrollToBottom = useCallback(() => {
    if (!bottomAnchor) return;

    if (
      typeof window === "undefined" ||
      typeof window.requestAnimationFrame !== "function"
    ) {
      bottomAnchor.scrollToBottom();

      return;
    }

    if (scrollFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollFrameRef.current);
    }

    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      bottomAnchor.scrollToBottom();
    });
  }, [bottomAnchor]);

  const handleSubmit = useCallback(
    (options?: PromptSubmitOptions) => {
      onSubmit(options);

      if (scrollToBottomOnSubmit) {
        scheduleScrollToBottom();
      }
    },
    [onSubmit, scheduleScrollToBottom, scrollToBottomOnSubmit],
  );

  const onModifierSubmit = submission?.onModifierSubmit;

  const handleModifierSubmit = useMemo(
    () =>
      onModifierSubmit === undefined
        ? undefined
        : (options?: PromptSubmitOptions) => {
            onModifierSubmit(options);
            scheduleScrollToBottom();
          },
    [onModifierSubmit, scheduleScrollToBottom],
  );

  const anchoredSubmission = useMemo(
    () =>
      submission === undefined
        ? undefined
        : {
            ...submission,
            ...(handleModifierSubmit
              ? { onModifierSubmit: handleModifierSubmit }
              : {}),
          },
    [handleModifierSubmit, submission],
  );

  return (
    <PromptBoxInternal
      {...promptBoxProps}
      onSubmit={handleSubmit}
      submission={anchoredSubmission}
    />
  );
});

export type { FollowUpSubmitMode } from "@omnyo/client-core";

export interface FollowUpComposerProps {
  history: HistoryConfig;
  isFollowUpSubmitting: boolean;
  message: string;
  mentionRanges: readonly PromptTextMention[];
  onChangeMessage: (value: string, mentionRanges: PromptTextMention[]) => void;
  draftController?: PromptDraftController;
  draftStructure?: PromptDraftStructuralSnapshot;
  onModifierSubmit: (options?: PromptSubmitOptions) => void;
  onSubmit: (options?: PromptSubmitOptions) => void;
  onEscape?: () => void;
  submitLabel?: string;
  submitIcon?: IconName;
  submitTitle?: string;
  compactPromptPlaceholder: string;
  promptPlaceholder: string;
  canModifierSubmit: boolean;
  steerActiveThreadOnEnter: boolean;
  submitMode: FollowUpSubmitMode;
  sendWouldQueue?: boolean;
  threadRuntimeDisplayStatus: ThreadRuntimeDisplayStatus;
}

type ContextWindowUsage = ComponentProps<
  typeof ThreadContextWindowIndicator
>["usage"];

export interface FollowUpPromptBoxProps {
  id?: string;
  attachments: AttachmentsConfig;
  attention: ReactNode | null;
  stack: ReactNode | null;
  inlineCompanion?: ReactNode;
  queue?: ReactNode | null;
  editingQueue?: boolean;
  queuedMessageCount: number;
  activePromptMode?: ThreadTimelineActivePromptMode | null;
  composer: FollowUpComposerProps | null;
  contextWindowUsage: ContextWindowUsage | null;
  compactBeforeSend?: CompactBeforeSendOffer | null;
  autoCompaction?: AutoCompactionOffer | null;
  execution: ExecutionControlsProps;
  permission: ExecutionPermissionConfig;
  sessionOptionsControl?: ReactNode;
  machineId?: string;
  waitingMachineThreadId?: string;
  executionReadOnly?: boolean;
  permissionReadOnly?: boolean;
  typeahead: TypeaheadConfig;
  promptActions?: readonly PromptBoxAction[];
  suppressPluginComposerCustomizations?: boolean;
  suppressSuggestion?: boolean;
  composerLip?: ReactNode;
  backgroundActivity?: ReactNode;
  pluginComposerHost?: PluginComposerHost | null;
  clearEditorRef?: { current: (() => void) | null };
  voiceDraft?: {
    getCurrent: () => PromptDraftState;
    setDraft: (draft: PromptDraftState) => void;
  };
  pluginComposerScope?: PluginComposerScope | null;
  textEffects?: readonly ComposerTextEffectSource[];
  collapseResetKey: string | number;
  arrivalHeight?: number | null;
  takeArrivalText?: (() => string) | null;
  focusEndKey?: string | number;
  yieldsExistingFocus?: () => boolean;
  isPrimaryComposer?: boolean;
  showScrollToBottomButton?: boolean;
  pendingInteraction?: ReactNode;
  mobileActionRow?: ReactNode;
  mobileArchiveAction?: ReactNode;
  working?: ComposerWorkingState | null;
}

type FollowUpPromptBoxWithComposerProps = Omit<
  FollowUpPromptBoxProps,
  "composer"
> & {
  composer: FollowUpComposerProps;
};

function FollowUpPromptBoxStackOnly({
  attention,
  stack,
  inlineCompanion = null,
  queue = null,
  pluginComposerHost,
  pluginComposerScope,
}: Pick<
  FollowUpPromptBoxProps,
  | "attention"
  | "stack"
  | "inlineCompanion"
  | "queue"
  | "pluginComposerHost"
  | "pluginComposerScope"
>) {
  const composerScope =
    pluginComposerScope ?? pluginComposerHost?.scope ?? null;

  const composerStaticView = usePluginComposerStaticViewModel({
    scope: composerScope ?? DEFAULT_COMPOSER_SCOPE,
    layout: "expanded",
    isRunning: false,
    isSubmitting: false,
  });

  const emptyComposerView = usePluginComposerViewModel({
    scope: composerScope ?? DEFAULT_COMPOSER_SCOPE,
    layout: "expanded",
    text: "",
    attachmentCount: 0,
    isRunning: false,
    isSubmitting: false,
  });

  if (!attention && !stack && !inlineCompanion && !queue && !composerScope) {
    return null;
  }

  const content = (
    <PluginComposerHostProvider value={pluginComposerHost ?? null}>
      <MobilePendingInteractionProvider>
        <div data-promptbox-shell="" className="space-y-2">
          {inlineCompanion}
          <ComposerBannerStack className="max-h-none overflow-visible">
            <ComposerBannersSlot
              enabled={composerScope !== null}
              attachedToComposer={queue}
            >
              {attention}
              {stack}
            </ComposerBannersSlot>
          </ComposerBannerStack>
        </div>
      </MobilePendingInteractionProvider>
    </PluginComposerHostProvider>
  );

  return pluginComposerHost ? (
    <PluginComposerViewProvider staticView={composerStaticView}>
      {content}
    </PluginComposerViewProvider>
  ) : (
    <PluginComposerViewProvider value={emptyComposerView}>
      {content}
    </PluginComposerViewProvider>
  );
}

function FollowUpPromptBoxWithComposer({
  id,
  attachments,
  attention,
  stack,
  inlineCompanion = null,
  queue = null,
  queuedMessageCount: _queuedMessageCount,
  activePromptMode = null,
  composer,
  contextWindowUsage,
  compactBeforeSend = null,
  autoCompaction = null,
  execution,
  permission,
  sessionOptionsControl = null,
  machineId,
  waitingMachineThreadId,
  executionReadOnly,
  permissionReadOnly,
  typeahead,
  promptActions,
  suppressPluginComposerCustomizations,
  suppressSuggestion = false,
  composerLip = null,
  backgroundActivity = null,
  pluginComposerHost,
  clearEditorRef,
  voiceDraft,
  pluginComposerScope,
  textEffects,
  collapseResetKey,
  arrivalHeight = null,
  takeArrivalText = null,
  focusEndKey,
  yieldsExistingFocus,
  editingQueue = false,
  isPrimaryComposer = true,
  showScrollToBottomButton = true,
  pendingInteraction = null,
  mobileActionRow = null,
  mobileArchiveAction = null,
  working = null,
}: FollowUpPromptBoxWithComposerProps) {
  const submitMode = composer.submitMode;

  const hasPendingInteraction =
    pendingInteraction !== null && pendingInteraction !== undefined;

  const isStopping = submitMode.kind === "queue-while-stopping";
  const canQueueFollowUp = submitMode.kind === "queue" || isStopping;
  const canSubmit = submitMode.kind === "ready" || canQueueFollowUp;

  const readySendWouldQueue =
    submitMode.kind === "ready" && composer.sendWouldQueue;

  const isLoadingExecutionOptions =
    submitMode.kind === "blocked" &&
    submitMode.reason === "loading-execution-options";

  const isUnavailable =
    submitMode.kind === "blocked" && submitMode.reason === "unavailable";

  const onStopRuntime =
    submitMode.kind === "queue" ||
    (submitMode.kind === "blocked" &&
      submitMode.reason === "pending-interaction")
      ? submitMode.onStop
      : undefined;

  const canStopRuntime = onStopRuntime !== undefined;
  const attachmentCount = attachments.items?.length ?? 0;

  const composerScope =
    pluginComposerScope ?? pluginComposerHost?.scope ?? null;

  const composerTerminal = useComposerTerminal(
    isPrimaryComposer && composerScope?.kind === "thread"
      ? composerScope.threadId
      : null,
    machineId,
  );

  const isShellMode =
    composerTerminal?.shellMode === true && attachmentCount === 0;

  const hasShellCommand = composer.draftStructure
    ? composer.draftStructure.hasNonWhitespaceText
    : /\S/u.test(composer.message);

  const shellCommandReady = isShellMode && hasShellCommand;

  const setShellMode = composerTerminal?.setShellMode ?? null;

  const shellInputMode = useMemo<PromptBoxInputMode | undefined>(
    () =>
      setShellMode === null || attachmentCount > 0
        ? undefined
        : {
            trigger: COMPOSER_SHELL_TRIGGER,
            active: isShellMode,
            onActiveChange: setShellMode,
          },
    [attachmentCount, isShellMode, setShellMode],
  );

  const shellTypeahead = useMemo<TypeaheadConfig>(
    () => ({ ...typeahead, command: { ...typeahead.command, triggers: [] } }),
    [typeahead],
  );

  const isTerminalShown = composerTerminal?.isShown ?? false;

  const [terminalWasShown, setTerminalWasShown] = useState(isTerminalShown);
  const [returnedFromTerminal, setReturnedFromTerminal] = useState(false);

  if (isTerminalShown !== terminalWasShown) {
    setTerminalWasShown(isTerminalShown);
    setReturnedFromTerminal(!isTerminalShown);
  }

  const composerStaticView = usePluginComposerStaticViewModel({
    scope: composerScope ?? DEFAULT_COMPOSER_SCOPE,
    layout: "expanded",
    isRunning: canStopRuntime || isStopping,
    isSubmitting: composer.isFollowUpSubmitting,
  });

  const composerView = usePluginComposerViewModel({
    scope: composerScope ?? DEFAULT_COMPOSER_SCOPE,
    layout: "expanded",
    text: composer.message,
    attachmentCount,
    isRunning: canStopRuntime || isStopping,
    isSubmitting: composer.isFollowUpSubmitting,
  });

  const promptBoxRef = useRef<PromptBoxHandle>(null);

  useLayoutEffect(() => {
    if (!clearEditorRef) return;

    clearEditorRef.current = () => {
      promptBoxRef.current?.clearEditor();
    };

    return () => {
      clearEditorRef.current = null;
    };
  }, [clearEditorRef]);

  const voiceTarget = useMemo(
    () =>
      voiceDraft
        ? {
            ...voiceDraft,
            scope: pluginComposerHost?.scope,
            draftScope: pluginComposerHost?.draftScope,
            submit: pluginComposerHost?.submit,
            submitDraft: pluginComposerHost?.submitDraft,
            submitVoiceDraft: pluginComposerHost?.submitVoiceDraft,
            captureVoiceTranscriptions:
              pluginComposerHost?.captureVoiceTranscriptions,
            reserveSubmission: pluginComposerHost?.reserveSubmission,
            captureAttachments: pluginComposerHost?.captureAttachments,
          }
        : (pluginComposerHost ?? undefined),
    [pluginComposerHost, voiceDraft],
  );

  const voice = usePromptVoice(promptBoxRef, voiceTarget);

  const isCompactViewport = useIsCompactViewport();
  const isPointerCoarse = usePointerCoarse();
  const composerInteractionRef = useRef<HTMLDivElement>(null);

  const showWorkingTime = useInterfaceOption("workingTime");
  const focusOnOpen = useInterfaceOption("autoFocus");
  const showContextUsage = useInterfaceOption("contextUsage");
  const [autoFocus] = useState(focusOnOpen || isCompactViewport);
  const [composerStateKey, setComposerStateKey] = useState(collapseResetKey);

  if (composerStateKey !== collapseResetKey) {
    setComposerStateKey(collapseResetKey);
    setReturnedFromTerminal(false);
  }

  const showsMobileActionRow =
    isCompactViewport &&
    mobileActionRow !== null &&
    mobileActionRow !== undefined &&
    !isTerminalShown &&
    voice.state === "idle" &&
    !composer.isFollowUpSubmitting;

  const visiblePendingInteraction = showsMobileActionRow
    ? null
    : pendingInteraction;

  const hasDockSurface =
    (!hasPendingInteraction && !showsMobileActionRow && !isTerminalShown) ||
    showsMobileActionRow;

  const [arrivalFromHeight] = useState(arrivalHeight);

  useLayoutEffect(() => {
    const form =
      composerInteractionRef.current?.querySelector<HTMLElement>(
        "[data-promptbox]",
      );

    if (arrivalFromHeight === null || !form) return;

    return glidePromptBoxHeight(form, arrivalFromHeight, {
      durationMs: MOTION_DURATION_MS.base,
    });
  }, [arrivalFromHeight]);

  const focusDefault = useCallback(() => {
    promptBoxRef.current?.focusEnd();

    return promptBoxRef.current !== null;
  }, []);

  const handleComposerFocus = useCallback(
    (event: ReactFocusEvent) => {
      if (!event.currentTarget.contains(event.target)) return;

      if (
        takeArrivalText !== null &&
        event.target instanceof HTMLElement &&
        event.target.getAttribute("contenteditable") === "true"
      ) {
        const arrivalText = takeArrivalText();

        if (arrivalText !== "") {
          const currentDraft = composer.draftController
            ? composer.draftController.getCurrent()
            : { text: composer.message, mentions: composer.mentionRanges };

          composer.onChangeMessage(`${currentDraft.text}${arrivalText}`, [
            ...currentDraft.mentions,
          ]);
        }
      }
    },
    [composer, takeArrivalText],
  );

  const collapseIfFocused = useCallback(() => {
    const activeElement = document.activeElement;

    if (
      !(activeElement instanceof HTMLElement) ||
      !composerInteractionRef.current?.contains(activeElement)
    ) {
      return false;
    }

    activeElement.blur();

    return true;
  }, []);

  const extensionController = useComposerExtensionController(
    composer.draftController !== undefined
      ? {
          host: pluginComposerHost ?? null,
          staticView: composerStaticView,
          collapseIfFocused,
          focusDefault,
        }
      : {
          host: pluginComposerHost ?? null,
          view: composerView,
          collapseIfFocused,
          focusDefault,
        },
  );

  const steerOnPrimarySubmit =
    submitMode.kind === "queue" && composer.steerActiveThreadOnEnter;

  const isSteeringWhenReady =
    steerOnPrimarySubmit &&
    (composer.threadRuntimeDisplayStatus === "provisioning" ||
      composer.threadRuntimeDisplayStatus === "starting");

  const {
    onChangeMessage: changeComposerMessage,
    onModifierSubmit: modifierSubmitComposer,
    onSubmit: submitComposer,
  } = composer;

  const isFocusedPane = useOptionalPaneContext()?.isFocused ?? true;

  const ownsComposerTerminalCommand = useCallback(
    ({ target }: { target: EventTarget | null }) =>
      composerOwnsCommand(
        resolveComposerCommandScope({
          composer:
            composerInteractionRef.current?.closest(APP_COMPOSER_SELECTOR) ??
            null,
          target,
          isFocusedPane,
        }),
      ),
    [isFocusedPane],
  );

  useDesktopMenuTitle(
    "composer.terminal.toggle",
    composerTerminal?.isShown
      ? "Hide Composer Terminal"
      : "Show Composer Terminal",
    isFocusedPane,
  );

  const showChat = useCallback(() => {
    composerTerminal?.hide();
    requestAnimationFrame(() => promptBoxRef.current?.focusEnd());
  }, [composerTerminal]);

  useAppCommandHandler(
    "composer.terminal.toggle",
    () => {
      if (composerTerminal === null) return false;

      if (composerTerminal.isShown) {
        showChat();
      } else {
        composerTerminal.toggle();
      }

      return true;
    },
    0,
    composerTerminal !== null && !editingQueue,
    ownsComposerTerminalCommand,
  );

  const chatCanSubmit =
    canSubmit &&
    !composer.isFollowUpSubmitting &&
    !(steerOnPrimarySubmit && !composer.canModifierSubmit);

  const sendShellTextToChat = useCallback(() => {
    setShellMode?.(false);

    if (steerOnPrimarySubmit) {
      modifierSubmitComposer();

      return;
    }

    submitComposer();
  }, [
    modifierSubmitComposer,
    setShellMode,
    steerOnPrimarySubmit,
    submitComposer,
  ]);

  const runShellCommand = useCallback(() => {
    if (composerTerminal === null || !isShellMode) return;

    const command = (
      composer.draftController
        ? composer.draftController.getCurrent().text
        : composer.message
    ).trim();

    if (!command) return;
    void composerTerminal
      .run(command)
      .then(() => {
        composerTerminal.setShellMode(false);
        changeComposerMessage("", []);
      })
      .catch(() => composerTerminal.hide());
  }, [
    changeComposerMessage,
    composer.draftController,
    composer.message,
    composerTerminal,
    isShellMode,
  ]);

  const handleTerminalSelectionAddToChat = useCallback(
    (text: string) => {
      showChat();
      requestAnimationFrame(() =>
        promptBoxRef.current?.insertTextAtCursor(text),
      );
    },
    [showChat],
  );

  const onModifierSubmit = composer.canModifierSubmit
    ? modifierSubmitComposer
    : undefined;

  const modifierSubmitHint = (action: "queue" | "steer"): string =>
    onModifierSubmit ? `, ${modifierSubmitShortcutLabel()} to ${action}` : "";

  // INVARIANT: A hosted decision locks execution and permissions even when the editor stays visible.
  const interactionLocksControls =
    hasPendingInteraction ||
    (submitMode.kind === "blocked" &&
      submitMode.reason === "pending-interaction");

  const executionControlsDisabled =
    (executionReadOnly ?? false) || interactionLocksControls;

  const missingModels =
    isPrimaryComposer &&
    execution.model.isLoading &&
    !execution.model.loadFailed &&
    execution.model.options.length === 0 &&
    execution.model.moreOptions.length === 0;

  const [hasShownControls, setHasShownControls] = useState(!missingModels);

  if (!hasShownControls && !missingModels) setHasShownControls(true);
  const loadingControls = !hasShownControls && missingModels;

  const footerStart = useMemo(
    () =>
      loadingControls ? (
        <span
          role="status"
          aria-label="Loading model controls"
          data-loading-model-controls=""
          className="h-7 w-36 min-w-0 shrink rounded-lg bg-muted"
        />
      ) : (
        <>
          <ExecutionControls
            {...execution}
            disabled={executionControlsDisabled}
          />
          <ComposerControl name="Session options" fold>
            {sessionOptionsControl}
          </ComposerControl>
        </>
      ),
    [
      execution,
      executionControlsDisabled,
      loadingControls,
      sessionOptionsControl,
    ],
  );

  const { permissionDisplayOverride, permissionPickerDisabledByPlanMode } =
    usePromptModePermissionDisplay({
      execution,
      value: composer.message,
      mentionRanges: composer.mentionRanges,
      hasPlanCommandMention: composer.draftStructure?.hasPlanCommandMention,
      activePromptMode,
    });

  const permissionReadOnlyResolved =
    (permissionReadOnly ?? false) || interactionLocksControls;

  const permissionPickerDisabled =
    permissionReadOnlyResolved || permissionPickerDisabledByPlanMode;

  const permissionControl = useMemo(
    () => (
      <PermissionModePicker
        value={permission.value}
        options={permission.options}
        onChange={permission.onChange}
        supported={permission.supported}
        disabled={permissionPickerDisabled}
        displayOverride={permissionDisplayOverride}
        presentation="icon"
        className={COMPOSER_TOOL_BUTTON_CLASS}
      />
    ),
    [
      permission.onChange,
      permission.options,
      permission.supported,
      permission.value,
      permissionDisplayOverride,
      permissionPickerDisabled,
    ],
  );

  const showTerminal = composerTerminal?.session
    ? composerTerminal.toggle
    : null;

  const chatMenu = useMemo((): PromptBoxChatMenu | undefined => {
    if (!isCompactViewport) return undefined;
    const permissionValue = permission.value;

    return {
      approvals:
        permission.supported &&
        permissionValue !== undefined &&
        permission.options.length > 1 &&
        !permissionPickerDisabled
          ? {
              value: permissionValue,
              options: permission.options,
              onChange: permission.onChange,
            }
          : null,
      compactBeforeSend,
      autoCompaction,
      onShowTerminal: showTerminal,
    };
  }, [
    autoCompaction,
    compactBeforeSend,
    isCompactViewport,
    permission.onChange,
    permission.options,
    permission.supported,
    permission.value,
    permissionPickerDisabled,
    showTerminal,
  ]);

  const showContext =
    contextWindowUsage &&
    (showContextUsage ||
      calculateContextWindowUsagePercent(contextWindowUsage) >=
        CONTEXT_WARNING_PERCENT);

  const details = useComposerThreadDetails(
    composerScope?.kind,
    suppressPluginComposerCustomizations,
  );

  const showsPrompt =
    !hasPendingInteraction && !showsMobileActionRow && !isTerminalShown;

  const standaloneMachineId =
    showsPrompt && details?.machineId === machineId ? null : machineId;

  const machineStatus = standaloneMachineId ? (
    <ThreadExecutionMachine
      hostId={standaloneMachineId}
      threadId={
        composerScope?.kind === "thread" ? composerScope.threadId : undefined
      }
      nonDefaultOnly={hasPendingInteraction}
    />
  ) : waitingMachineThreadId ? (
    <WaitingExecutionMachine threadId={waitingMachineThreadId} />
  ) : null;

  const stopHint = useMemo(
    () =>
      working && working !== "timeline" ? (
        <>
          {showWorkingTime && working.startedAt !== null ? (
            <span className="ml-1 tabular-nums empty:hidden">
              <LiveDurationText startedAt={working.startedAt} />
            </span>
          ) : null}
          {working.kind === "detail" ? (
            <span className="block">{working.detail}</span>
          ) : null}
        </>
      ) : null,
    [showWorkingTime, working],
  );

  const isTerminalStarting = composerTerminal?.isStarting ?? false;

  const submitLabel =
    readySendWouldQueue || (canQueueFollowUp && !steerOnPrimarySubmit)
      ? "Queue message"
      : composer.submitLabel;

  const submitIcon =
    readySendWouldQueue || (canQueueFollowUp && !steerOnPrimarySubmit)
      ? "ListEnd"
      : composer.submitIcon;

  const submitDisabled =
    !canSubmit ||
    composer.isFollowUpSubmitting ||
    (steerOnPrimarySubmit && !composer.canModifierSubmit);

  const submitDisabledReason = composer.isFollowUpSubmitting
    ? "Submitting..."
    : isLoadingExecutionOptions
      ? "Loading models..."
      : isUnavailable
        ? "Unavailable"
        : undefined;

  const submitTitle = composer.isFollowUpSubmitting
    ? "Submitting..."
    : canSubmit && compactBeforeSend?.compactFirst
      ? `Compact ${formatCompactTokenCount(compactBeforeSend.tokens)} tokens, then send (Enter)`
      : canSubmit && composer.submitTitle !== undefined
        ? composer.submitTitle
        : readySendWouldQueue
          ? "Queue message (Enter)"
          : isStopping
            ? "Queue for after the stop (Enter)"
            : canQueueFollowUp
              ? steerOnPrimarySubmit
                ? isSteeringWhenReady
                  ? `Steer when ready (Enter)${modifierSubmitHint("queue")}`
                  : `Steer current run (Enter)${modifierSubmitHint("queue")}`
                : `Queue follow-up (Enter)${modifierSubmitHint("steer")}`
              : isLoadingExecutionOptions
                ? "Loading models..."
                : isUnavailable
                  ? "Unavailable"
                  : "Submit (Enter)";

  const showModifierSubmitAction = submitMode.kind === "queue";

  const submission = useMemo<PromptBoxWithScrollAnchorProps["submission"]>(
    () =>
      isShellMode
        ? {
            label: "Run",
            icon: "Terminal",
            title: "Run in terminal (Enter)",
            isSubmitting: isTerminalStarting,
            disabled: !shellCommandReady || isTerminalStarting,
            disabledReason: shellCommandReady ? undefined : "Type a command",
            onModifierSubmit: chatCanSubmit ? sendShellTextToChat : undefined,
            menuActions: chatCanSubmit
              ? [
                  {
                    key: "send-to-chat",
                    label: "Send to chat",
                    icon: "MessageSquare",
                    shortcutLabel: modifierSubmitShortcutLabel(),
                    onSelect: sendShellTextToChat,
                  },
                ]
              : undefined,
          }
        : {
            label: submitLabel,
            icon: submitIcon,
            onStop: onStopRuntime,
            stopHint,
            isSubmitting: composer.isFollowUpSubmitting,
            disabled: submitDisabled,
            disabledReason: submitDisabledReason,
            onModifierSubmit,
            swapSubmitActions: steerOnPrimarySubmit,
            showModifierSubmitAction,
            title: submitTitle,
            isRunning: canStopRuntime,
          },
    [
      canStopRuntime,
      chatCanSubmit,
      composer.isFollowUpSubmitting,
      isShellMode,
      isTerminalStarting,
      onModifierSubmit,
      onStopRuntime,
      sendShellTextToChat,
      shellCommandReady,
      showModifierSubmitAction,
      steerOnPrimarySubmit,
      stopHint,
      submitDisabled,
      submitDisabledReason,
      submitIcon,
      submitLabel,
      submitTitle,
    ],
  );

  const composerElement = (
    <div
      ref={composerInteractionRef}
      className="relative z-20"
      data-follow-up-composer=""
      hidden={hasPendingInteraction || showsMobileActionRow || editingQueue}
      onFocusCapture={handleComposerFocus}
    >
      <div
        className={
          isTerminalShown
            ? "hidden"
            : cn("contents", returnedFromTerminal && "*:animate-in *:fade-in-0")
        }
        onAnimationEnd={
          returnedFromTerminal
            ? (event) => {
                if (
                  event.target instanceof Element &&
                  event.target.parentElement === event.currentTarget
                ) {
                  setReturnedFromTerminal(false);
                }
              }
            : undefined
        }
      >
        {isStopping && (
          <div
            role="status"
            className="flex items-center gap-1.5 px-4 pt-2 text-xs text-muted-foreground"
          >
            <Icon
              name="Spinner"
              className="size-3.5 motion-safe:animate-spin"
              aria-hidden
            />
            Stopping…
          </div>
        )}
        <PromptBoxWithScrollAnchor
          surface={DOCKED_PROMPT_SURFACE}
          id={id}
          autoFocus={autoFocus && !editingQueue}
          promptBoxRef={promptBoxRef}
          onFocusCommand={editingQueue ? undefined : extensionController.focus}
          voice={voice}
          value={composer.message}
          mentionRanges={composer.mentionRanges}
          onChange={changeComposerMessage}
          draftController={composer.draftController}
          draftStructure={composer.draftStructure}
          onSubmit={isShellMode ? runShellCommand : submitComposer}
          onEscape={composer.onEscape}
          blurOnPointerSubmit={isCompactViewport && isPointerCoarse}
          textEffects={textEffects}
          scrollToBottomOnSubmit={submitMode.kind !== "queue"}
          history={composer.history}
          inputMode={shellInputMode}
          focusEndKey={focusEndKey}
          yieldsExistingFocus={yieldsExistingFocus}
          placeholder={
            isShellMode
              ? COMPOSER_SHELL_PLACEHOLDER
              : isCompactViewport
                ? composer.compactPromptPlaceholder
                : composer.promptPlaceholder
          }
          mentionMenuPlacement="top"
          submission={submission}
          typeahead={isShellMode ? shellTypeahead : typeahead}
          attachments={attachments}
          promptActions={promptActions}
          chatMenu={chatMenu}
          contextIndicator={
            showContext ? (
              <ThreadContextWindowIndicator usage={contextWindowUsage} />
            ) : null
          }
          machineAccessory={showsPrompt ? machineStatus : null}
          submitAccessory={
            isCompactViewport ? null : (
              <>
                <ComposerControl name="Compaction" fold>
                  {compactBeforeSend ? (
                    <CompactBeforeSendChip {...compactBeforeSend} />
                  ) : autoCompaction !== null ? (
                    <AutoCompactionChip {...autoCompaction} />
                  ) : null}
                </ComposerControl>
                {composerTerminal?.session ? (
                  <span data-promptbox-expanded-only="" className="contents">
                    <ComposerControl name="Terminal">
                      <ComposerTerminalToggleButton
                        onToggle={composerTerminal.toggle}
                      />
                    </ComposerControl>
                  </span>
                ) : null}
                <span data-promptbox-expanded-only="" className="contents">
                  <ComposerControl name="Permissions">
                    {permissionControl}
                  </ComposerControl>
                </span>
              </>
            )
          }
          suppressPluginComposerCustomizations={
            suppressPluginComposerCustomizations
          }
          suppressSuggestion={suppressSuggestion}
          editorLayout="thread"
          modeHeader={null}
          footerStart={footerStart}
        />
      </div>
      {composerTerminal !== null && isTerminalShown ? (
        <ComposerTerminalCard
          terminal={composerTerminal}
          onSelectionAddToChat={handleTerminalSelectionAddToChat}
          onShowChat={showChat}
        />
      ) : null}
    </div>
  );

  return (
    <ComposerExtensionHost
      controller={extensionController}
      defaultRenderer={
        <ComposerChromeProvider
          enabled={hasDockSurface && !hasPendingInteraction}
        >
          <DefaultFollowUpComposer
            threadId={
              composerScope?.kind === "thread" ? composerScope.threadId : null
            }
            resetKey={collapseResetKey}
            active={composer.threadRuntimeDisplayStatus === "active"}
            machineStatus={
              hasPendingInteraction && !showsMobileActionRow
                ? machineStatus
                : null
            }
            composerElement={
              <>
                {composerElement}
                {editingQueue && onStopRuntime && !hasPendingInteraction && (
                  <div className="flex items-center justify-end gap-2 px-3 py-1.5 text-xs text-muted-foreground">
                    Current run
                    <PromptStopButton
                      className="size-8 rounded-full"
                      onStop={onStopRuntime}
                      hint={stopHint}
                    />
                  </div>
                )}
              </>
            }
            composerLip={composerLip}
            backgroundActivity={backgroundActivity}
            showsPrompt={showsPrompt}
            hasPluginComposerScope={
              composerScope !== null &&
              !suppressPluginComposerCustomizations &&
              !hasPendingInteraction &&
              !(
                submitMode.kind === "blocked" &&
                submitMode.reason === "pending-interaction"
              )
            }
            isPrimaryComposer={isPrimaryComposer}
            pendingInteraction={visiblePendingInteraction}
            mobileActionRow={showsMobileActionRow ? mobileActionRow : null}
            mobileArchiveAction={mobileArchiveAction}
            working={working}
            showWorkingTime={showWorkingTime}
            isShellMode={isShellMode}
            onExitShellMode={
              setShellMode ? () => setShellMode(false) : undefined
            }
            handoff={execution.handoff ?? null}
            executionControlsDisabled={executionControlsDisabled}
            showScrollToBottomButton={showScrollToBottomButton}
            attention={attention}
            stack={stack}
            inlineCompanion={inlineCompanion}
            queue={queue}
          />
        </ComposerChromeProvider>
      }
    />
  );
}

function MobileNeedsYouReopenRegistrar({
  threadId,
  enabled,
}: {
  threadId: string | null;
  enabled: boolean;
}) {
  const reopen = useMobileNeedsYouReopen(enabled ? threadId : null);

  useRegisterComposerStripItem(
    reopen === null
      ? null
      : {
          id: "mobile-needs-you-reopen",
          category: "action",
          priority: 19,
          tone: "warning",
          version: threadId ?? "",
          renderStrip: () => (
            <ComposerStripButton
              aria-label="Needs you: reopen pending request"
              onClick={reopen}
            >
              <StatusDot tone="warning" />
              <span className="shrink-0 font-medium text-foreground">
                Needs you
              </span>
              <span className="min-w-0 truncate text-muted-foreground">
                · Tap to reopen
              </span>
            </ComposerStripButton>
          ),
        },
  );

  return null;
}

function ComposerModeRegistrars({
  isShellMode,
  handoff,
  executionControlsDisabled,
  onExitShellMode,
}: {
  isShellMode: boolean;
  handoff: ExecutionControlsProps["handoff"] | null;
  executionControlsDisabled: boolean;
  onExitShellMode?: () => void;
}) {
  useRegisterComposerStripItem(
    isShellMode
      ? {
          id: "shell-mode",
          category: "mode",
          priority: 10,
          tone: "mode",
          version: "shell-mode",
          renderStrip: () => (
            <ComposerStripRow>
              <div className="min-w-0 flex-1">
                <ComposerShellModeHeader />
              </div>
              {onExitShellMode ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label="Exit shell mode"
                  onClick={onExitShellMode}
                >
                  Esc
                </Button>
              ) : null}
            </ComposerStripRow>
          ),
        }
      : handoff?.active
        ? {
            id: "handoff-mode",
            category: "mode",
            priority: 12,
            drawerGroup: "notices",
            tone: "mode",
            version: `handoff:${executionControlsDisabled}`,
            renderStrip: () => (
              <ComposerStripRow className="text-muted-foreground">
                <Icon
                  name="MessageSquarePlus"
                  className="size-3.5 shrink-0 text-timeline-accent"
                  aria-hidden
                />
                <span
                  data-handoff-label=""
                  className="min-w-0 truncate font-medium text-foreground"
                >
                  Handoff to new chat
                </span>
                <span
                  data-handoff-short=""
                  className="hidden min-w-0 truncate font-medium text-foreground"
                >
                  Handoff
                </span>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  className="ml-auto size-7 shrink-0 rounded-full text-subtle-foreground max-md:size-8"
                  onClick={handoff.onExit}
                  disabled={executionControlsDisabled}
                  aria-label="Exit handoff"
                >
                  <Icon name="X" className="size-3" aria-hidden />
                </Button>
              </ComposerStripRow>
            ),
            renderDrawerSection: () => (
              <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <Icon
                  name="MessageSquarePlus"
                  className="size-3.5 shrink-0 text-timeline-accent"
                  aria-hidden
                />
                <span className="min-w-0 flex-1 font-medium text-foreground">
                  Handoff to new chat
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={handoff.onExit}
                  disabled={executionControlsDisabled}
                  aria-label="Exit handoff"
                >
                  Exit
                </Button>
              </div>
            ),
          }
        : null,
  );

  return null;
}

interface DefaultFollowUpComposerProps {
  threadId: string | null;
  resetKey?: string | number;
  active: boolean;
  machineStatus: ReactNode;
  composerElement: ReactNode;
  composerLip?: ReactNode;
  backgroundActivity?: ReactNode;
  showsPrompt: boolean;
  hasPluginComposerScope: boolean;
  isPrimaryComposer: boolean;
  pendingInteraction?: ReactNode;
  mobileActionRow: ReactNode;
  mobileArchiveAction: ReactNode;
  working: ComposerWorkingState | null;
  showWorkingTime: boolean;
  isShellMode: boolean;
  onExitShellMode?: () => void;
  handoff: ExecutionControlsProps["handoff"] | null;
  executionControlsDisabled: boolean;
  showScrollToBottomButton: boolean;
  attention: ReactNode | null;
  stack: ReactNode | null;
  inlineCompanion: ReactNode;
  queue: ReactNode | null;
}

const DefaultFollowUpComposer = memo(function DefaultFollowUpComposer({
  threadId,
  resetKey,
  active,
  machineStatus,
  composerElement,
  composerLip = null,
  backgroundActivity = null,
  showsPrompt,
  hasPluginComposerScope,
  isPrimaryComposer,
  pendingInteraction = null,
  mobileActionRow,
  mobileArchiveAction,
  working: activity,
  showWorkingTime,
  isShellMode,
  onExitShellMode,
  handoff,
  executionControlsDisabled,
  showScrollToBottomButton,
  attention,
  stack,
  inlineCompanion,
  queue,
}: DefaultFollowUpComposerProps) {
  const isCompactViewport = useIsCompactViewport();

  const timelineActivity = useAtomValue(minimalistLiveActivityAtom);

  const workingActivity =
    !timelineActivity && activity && activity !== "timeline" ? activity : null;

  const workStarted = useChangedSinceMount(Boolean(activity));

  const hasDockSurface = showsPrompt || mobileActionRow !== null;

  const hasRichWorkingDetail =
    workingActivity !== null &&
    ((workingActivity.pendingTodos?.items.length ?? 0) > 0 ||
      Boolean(workingActivity.thinkingDetails));

  const workingIsOnStrip =
    showsPrompt &&
    hasDockSurface &&
    workingActivity !== null &&
    !(workingActivity.kind === "generic" && !hasRichWorkingDetail) &&
    !(backgroundActivity !== null && !hasRichWorkingDetail);

  const announceActivity = workingActivity !== null && !workingIsOnStrip;

  const statusContent = (
    <ComposerBannersSlot
      enabled={hasPluginComposerScope}
      placement="stack"
      attachedToComposer={
        showsPrompt ? null : (
          <div data-composer-queue="" className="contents">
            {queue}
          </div>
        )
      }
    >
      {attention}
      {showsPrompt ? null : backgroundActivity}
      {stack}
    </ComposerBannersSlot>
  );

  const trailingAction =
    isCompactViewport && showsPrompt ? mobileArchiveAction : null;

  return (
    <MobilePendingInteractionProvider>
      <ComposerLiveActivityRegistrar
        activity={showsPrompt ? workingActivity : null}
        showWorkingTime={showWorkingTime}
        hasBackgroundActivity={backgroundActivity !== null}
      />
      <MobileNeedsYouReopenRegistrar
        threadId={threadId}
        enabled={isCompactViewport && showsPrompt}
      />
      <ComposerModeRegistrars
        isShellMode={isShellMode}
        handoff={handoff}
        executionControlsDisabled={executionControlsDisabled}
        onExitShellMode={onExitShellMode}
      />
      <ComposerAboveDock
        scrollToBottom={
          showScrollToBottomButton ? (
            <ThreadTimelineScrollToBottomButton active={active} />
          ) : null
        }
        isPrimaryComposer={isPrimaryComposer}
        showsPrompt={showsPrompt}
        hasDockSurface={hasDockSurface}
        hasMobileActionRow={mobileActionRow !== null}
        upperChrome={
          <>
            {!showsPrompt && machineStatus ? (
              <div
                data-composer-machine-status=""
                className="flex min-w-0 empty:hidden"
              >
                {machineStatus}
              </div>
            ) : null}
            {pendingInteraction === null && mobileActionRow === null
              ? inlineCompanion
              : null}
            <ComposerErrorCard resetKey={resetKey} />
            <ComposerBannerStack className="gap-(--composer-gap) empty:hidden md:after:content-['']">
              {statusContent}
              {pendingInteraction}
            </ComposerBannerStack>
          </>
        }
        crown={
          <>
            {hasDockSurface ? (
              <ComposerUnifiedStrip
                showPanelsSlot={showsPrompt && isPrimaryComposer}
                trailingAction={trailingAction}
                resetKey={resetKey}
              />
            ) : null}
            {showsPrompt ? composerLip : null}
            {showsPrompt ? backgroundActivity : null}
            {hasPluginComposerScope ? (
              <ComposerBannersSlot placement="adjacent" />
            ) : null}
            {showsPrompt && queue ? (
              <div data-composer-queue="" className="contents">
                {queue}
              </div>
            ) : null}
            {showsPrompt &&
            timelineActivity &&
            activity &&
            activity !== "timeline" ? (
              <ComposerLiveStatus
                activity={activity}
                showWorkingTime={showWorkingTime}
              />
            ) : null}
          </>
        }
        anchorContent={
          <>
            {mobileActionRow === null ? null : (
              <div
                data-mobile-composer-action-row=""
                className="flex min-w-0 items-center gap-1"
              >
                <div className="min-w-0 flex-1">{mobileActionRow}</div>
              </div>
            )}
            {composerElement}
            {showsPrompt && activity ? (
              <span
                aria-hidden="true"
                data-composer-working=""
                className={cn(
                  "omnyo-swell-colors",
                  workStarted && REVEALED_CONTENT_MOTION,
                  "motion-reduce:animate-none",
                )}
              />
            ) : null}
            {showsPrompt && announceActivity && workingActivity ? (
              <span role="status" className="sr-only">
                {workingActivity.label}
              </span>
            ) : null}
          </>
        }
      />
    </MobilePendingInteractionProvider>
  );
});

export const FollowUpPromptBox = memo(function FollowUpPromptBox(
  props: FollowUpPromptBoxProps,
) {
  if (props.composer === null) {
    return (
      <FollowUpPromptBoxStackOnly
        attention={props.attention}
        stack={props.stack}
        inlineCompanion={props.inlineCompanion}
        queue={props.queue}
        pluginComposerHost={props.pluginComposerHost}
        pluginComposerScope={props.pluginComposerScope}
      />
    );
  }

  return <FollowUpPromptBoxWithComposer {...props} composer={props.composer} />;
});
