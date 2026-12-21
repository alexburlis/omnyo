import { useInterfaceOption } from "@/lib/interface-detail";
import { useComposerSuggestion } from "@/lib/composer-suggestions";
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
import type { FollowUpSubmitMode, PromptDraftState } from "@omnyo/client-core";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type FocusEvent as ReactFocusEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type {
  PromptTextMention,
  ThreadRuntimeDisplayStatus,
  ThreadTimelineActivePromptMode,
} from "@omnyo/domain";
import type { ComposerView, PluginComposerScope } from "@omnyo/plugin-sdk";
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
import { ComposerBannerBand, ComposerBannerStack } from "./ComposerBannerStack";
import type { ComposerWorkingState } from "./composer-activity";
import {
  ComposerStatusLine,
  ComposerStatusTray,
  ComposerStatusTrayToggle,
} from "./ComposerStatusTray";
import {
  PluginComposerHostProvider,
  PluginComposerViewProvider,
  type PluginComposerHost,
  usePluginComposerHostDraft,
  usePluginComposerViewModel,
} from "@/components/plugin/plugin-composer-host";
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
import { ThreadExecutionMachine } from "./ThreadExecutionMachine";

type PromptBoxWithScrollAnchorProps = ComponentProps<
  typeof PromptBoxInternal
> & {
  scrollToBottomOnSubmit?: boolean;
};

function PromptBoxWithScrollAnchor({
  onSubmit,
  scrollToBottomOnSubmit = true,
  submission,
  ...promptBoxProps
}: PromptBoxWithScrollAnchorProps) {
  const bottomAnchor = useBottomAnchoredScrollActions();

  const handleSubmit = (options?: PromptSubmitOptions) => {
    onSubmit(options);

    if (scrollToBottomOnSubmit) {
      bottomAnchor?.scrollToBottom();
    }
  };

  const handleModifierSubmit =
    submission?.onModifierSubmit === undefined
      ? undefined
      : (options?: PromptSubmitOptions) => {
          submission.onModifierSubmit?.(options);
          bottomAnchor?.scrollToBottom();
        };

  const anchoredSubmission =
    submission === undefined
      ? undefined
      : {
          ...submission,
          ...(handleModifierSubmit
            ? { onModifierSubmit: handleModifierSubmit }
            : {}),
        };

  return (
    <PromptBoxInternal
      {...promptBoxProps}
      onSubmit={handleSubmit}
      submission={anchoredSubmission}
    />
  );
}

const FOLLOW_UP_PROMPT_BOX_DEFAULT_MIN_HEIGHT = 40;

const FOLLOW_UP_PROMPT_BOX_PHONE_MIN_HEIGHT = 44;

const COMPOSER_CONTROL_SELECTOR = "button, [role='button'], [aria-haspopup]";

const COMPOSER_OVERLAY_SELECTOR =
  "[data-omnyo-portaled-overlay], [role='dialog'], [role='menu'], [role='listbox'], [data-radix-popper-content-wrapper]";

export type { FollowUpSubmitMode } from "@omnyo/client-core";

export interface FollowUpComposerProps {
  history: HistoryConfig;
  isFollowUpSubmitting: boolean;
  message: string;
  mentionRanges: readonly PromptTextMention[];
  onChangeMessage: (value: string, mentionRanges: PromptTextMention[]) => void;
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
  executionReadOnly?: boolean;
  permissionReadOnly?: boolean;
  typeahead: TypeaheadConfig;
  promptActions?: readonly PromptBoxAction[];
  suppressPluginComposerCustomizations?: boolean;
  suppressSuggestion?: boolean;
  composerLip?: ReactNode;
  backgroundActivity?: ReactNode;
  pluginComposerHost?: PluginComposerHost | null;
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

  const hostDraft = usePluginComposerHostDraft(pluginComposerHost ?? null);

  const composerView = usePluginComposerViewModel({
    scope: composerScope ?? DEFAULT_COMPOSER_SCOPE,
    layout: "expanded",
    text: hostDraft?.text ?? "",
    attachmentCount: hostDraft?.attachments.length ?? 0,
    isRunning: false,
    isSubmitting: false,
  });

  if (!attention && !stack && !inlineCompanion && !queue && !composerScope) {
    return null;
  }

  return (
    <PluginComposerViewProvider value={composerView}>
      <PluginComposerHostProvider value={pluginComposerHost ?? null}>
        <MobilePendingInteractionProvider>
          <div data-promptbox-shell="" className="space-y-2">
            {inlineCompanion}
            <ComposerBannerStack>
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
  queuedMessageCount,
  activePromptMode = null,
  composer,
  contextWindowUsage,
  compactBeforeSend = null,
  autoCompaction = null,
  execution,
  permission,
  sessionOptionsControl = null,
  machineId,
  executionReadOnly,
  permissionReadOnly,
  typeahead,
  promptActions,
  suppressPluginComposerCustomizations,
  suppressSuggestion = false,
  composerLip = null,
  backgroundActivity = null,
  pluginComposerHost,
  voiceDraft,
  pluginComposerScope,
  textEffects,
  collapseResetKey,
  arrivalHeight = null,
  takeArrivalText = null,
  focusEndKey,
  yieldsExistingFocus,
  isPrimaryComposer = true,
  showScrollToBottomButton = true,
  pendingInteraction = null,
  mobileActionRow = null,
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

  const shellCommand = isShellMode ? composer.message.trim() : null;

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

  const [composerLayout, setComposerLayout] =
    useState<ComposerView["layout"]>("expanded");

  const composerView = usePluginComposerViewModel({
    scope: composerScope ?? DEFAULT_COMPOSER_SCOPE,
    layout: composerLayout,
    text: composer.message,
    attachmentCount,
    isRunning: canStopRuntime || isStopping,
    isSubmitting: composer.isFollowUpSubmitting,
  });

  const promptBoxRef = useRef<PromptBoxHandle>(null);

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
  const composerSectionRef = useRef<HTMLDivElement>(null);
  const pressesControlRef = useRef(false);
  const sectionPressCleanupRef = useRef<(() => void) | null>(null);

  const foldComposer = !useInterfaceOption("composer");
  const showWorkingTime = useInterfaceOption("workingTime");
  const foldsWhenIdle = isCompactViewport || foldComposer;
  const focusOnOpen = useInterfaceOption("autoFocus");
  const showContextUsage = useInterfaceOption("contextUsage");
  const showMachineName = useInterfaceOption("machineName");
  const idleTerminal = useInterfaceOption("idleTerminal");
  const [autoFocus] = useState(focusOnOpen || isCompactViewport);
  const [composerActive, setComposerActive] = useState(false);
  const [statusTrayOpenState, setStatusTrayOpenState] = useState(false);
  const [composerStateKey, setComposerStateKey] = useState(collapseResetKey);

  if (composerStateKey !== collapseResetKey) {
    setComposerStateKey(collapseResetKey);
    setComposerActive(false);
    setStatusTrayOpenState(false);
    setReturnedFromTerminal(false);
  }

  useLayoutEffect(() => {
    const active = document.activeElement;

    if (!foldsWhenIdle) setComposerActive(false);
    else if (
      active instanceof HTMLElement &&
      active.isContentEditable &&
      composerInteractionRef.current?.contains(active)
    )
      setComposerActive(true);
  }, [foldsWhenIdle]);

  const isComposerEmpty =
    !isShellMode && composer.message.trim() === "" && attachmentCount === 0;

  const isComposerEmptyRef = useRef(isComposerEmpty);

  const isFollowUpSubmittingRef = useRef(composer.isFollowUpSubmitting);

  useLayoutEffect(() => {
    isComposerEmptyRef.current = isComposerEmpty;
    isFollowUpSubmittingRef.current = composer.isFollowUpSubmitting;
  }, [composer.isFollowUpSubmitting, isComposerEmpty]);

  const inlineSuggestion = useComposerSuggestion(
    foldComposer &&
      !isCompactViewport &&
      !suppressSuggestion &&
      voice.state === "idle"
      ? (pluginComposerHost?.textEffectKey ?? null)
      : null,
  );

  const isComposerCompact =
    inlineSuggestion === null &&
    foldsWhenIdle &&
    !composerActive &&
    isComposerEmpty &&
    !execution.handoff?.active &&
    !composer.isFollowUpSubmitting;

  const quietDesktop = foldComposer && !isCompactViewport && isComposerCompact;

  const compactConfig = useMemo(
    () =>
      foldsWhenIdle
        ? {
            isCompact: isComposerCompact,
            showDesktopControls: quietDesktop,
            placeholder: composer.compactPromptPlaceholder,
          }
        : undefined,
    [
      composer.compactPromptPlaceholder,
      isComposerCompact,
      foldsWhenIdle,
      quietDesktop,
    ],
  );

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

  const usesStatusTray =
    isCompactViewport && (!hasPendingInteraction || showsMobileActionRow);

  const statusTrayId = useId();
  const [statusTrayHasContent, setStatusTrayHasContent] = useState(false);

  const statusTrayOpen =
    usesStatusTray && statusTrayHasContent && statusTrayOpenState;

  const toggleStatusTray = useCallback(() => {
    setStatusTrayOpenState((current) => !current);
  }, []);

  const handleStatusTrayContentChange = useCallback((hasContent: boolean) => {
    setStatusTrayHasContent(hasContent);

    if (!hasContent) setStatusTrayOpenState(false);
  }, []);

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

  const cancelSectionPress = useCallback(() => {
    sectionPressCleanupRef.current?.();
    sectionPressCleanupRef.current = null;
    pressesControlRef.current = false;
  }, []);

  const handleSectionPointerDown = useCallback(
    (event: ReactPointerEvent) => {
      cancelSectionPress();
      const target = event.target;
      pressesControlRef.current =
        target instanceof Element &&
        composerInteractionRef.current?.contains(target) === true &&
        target.closest(COMPOSER_CONTROL_SELECTOR) !== null;

      if (!pressesControlRef.current) return;
      let releaseTimeout: number | null = null;

      const cleanup = () => {
        window.removeEventListener("pointerup", finishRelease, true);
        window.removeEventListener("pointercancel", finishRelease, true);

        if (releaseTimeout !== null) window.clearTimeout(releaseTimeout);
        pressesControlRef.current = false;
      };

      const finishRelease = () => {
        releaseTimeout = window.setTimeout(() => {
          cleanup();
          sectionPressCleanupRef.current = null;
        });
      };

      window.addEventListener("pointerup", finishRelease, {
        capture: true,
        once: true,
      });
      window.addEventListener("pointercancel", finishRelease, {
        capture: true,
        once: true,
      });
      sectionPressCleanupRef.current = cleanup;
    },
    [cancelSectionPress],
  );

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
          composer.onChangeMessage(`${composer.message}${arrivalText}`, [
            ...composer.mentionRanges,
          ]);
        }
      }

      if (
        pressesControlRef.current ||
        (event.target instanceof Element &&
          event.target.closest("button, [role=button]"))
      )
        return;

      if (foldsWhenIdle && !composerActive) {
        if (isComposerCompact)
          promptBoxRef.current?.captureHeightForLayoutChange();
        setComposerActive(true);
      }
    },
    [
      composer,
      foldsWhenIdle,
      isComposerCompact,
      composerActive,
      takeArrivalText,
    ],
  );

  useEffect(() => {
    const composerElement = composerInteractionRef.current;

    if (!foldsWhenIdle || !composerActive || !composerElement) return;
    let pointerDown = false;
    let settleTimeout: number | null = null;

    const isInSection = (node: EventTarget | null) =>
      node instanceof Node &&
      (composerSectionRef.current ?? composerElement).contains(node);

    const isInOverlay = (node: EventTarget | null) =>
      node instanceof Element &&
      node.closest(COMPOSER_OVERLAY_SELECTOR) !== null;

    const settle = () => {
      settleTimeout = null;
      const active = document.activeElement;

      if (pointerDown || isInSection(active) || isInOverlay(active)) return;

      if (isComposerEmptyRef.current && !isFollowUpSubmittingRef.current)
        promptBoxRef.current?.captureHeightForLayoutChange();
      setComposerActive(false);
    };

    const scheduleSettle = () => {
      if (settleTimeout !== null) window.clearTimeout(settleTimeout);
      settleTimeout = window.setTimeout(settle);
    };

    const handlePointerDown = () => {
      pointerDown = true;
    };

    const handlePointerEnd = (event: PointerEvent) => {
      pointerDown = false;

      if (
        event.type === "pointerup" &&
        !isInSection(event.target) &&
        !isInOverlay(event.target)
      )
        scheduleSettle();
    };

    const handleFocusOut = (event: FocusEvent) => {
      if (!isInSection(event.relatedTarget)) scheduleSettle();
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("pointerup", handlePointerEnd, true);
    document.addEventListener("pointercancel", handlePointerEnd, true);
    composerElement.addEventListener("focusout", handleFocusOut);

    return () => {
      if (settleTimeout !== null) window.clearTimeout(settleTimeout);
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("pointerup", handlePointerEnd, true);
      document.removeEventListener("pointercancel", handlePointerEnd, true);
      composerElement.removeEventListener("focusout", handleFocusOut);
    };
  }, [foldsWhenIdle, composerActive]);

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

  const extensionController = useComposerExtensionController({
    host: pluginComposerHost ?? null,
    view: composerView,
    collapseIfFocused,
    focusDefault,
  });

  useEffect(() => cancelSectionPress, [cancelSectionPress]);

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
    composerTerminal !== null,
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
    if (composerTerminal === null || !shellCommand) return;
    void composerTerminal
      .run(shellCommand)
      .then(() => {
        composerTerminal.setShellMode(false);
        changeComposerMessage("", []);
      })
      .catch(() => composerTerminal.hide());
  }, [changeComposerMessage, composerTerminal, shellCommand]);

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

  const executionControlsDisabled =
    (executionReadOnly ?? false) || hasPendingInteraction;

  const footerStart = useMemo(
    () => (
      <>
        <ExecutionControls
          {...execution}
          disabled={executionControlsDisabled}
        />
        {sessionOptionsControl}
      </>
    ),
    [execution, executionControlsDisabled, sessionOptionsControl],
  );

  const { permissionDisplayOverride, permissionPickerDisabledByPlanMode } =
    usePromptModePermissionDisplay({
      execution,
      value: composer.message,
      mentionRanges: composer.mentionRanges,
      activePromptMode,
    });

  const permissionReadOnlyResolved =
    (permissionReadOnly ?? false) || hasPendingInteraction;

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

  const composerMinHeight = isCompactViewport
    ? FOLLOW_UP_PROMPT_BOX_PHONE_MIN_HEIGHT
    : FOLLOW_UP_PROMPT_BOX_DEFAULT_MIN_HEIGHT;

  const showContext =
    contextWindowUsage &&
    (((!quietDesktop || showContextUsage) && !isCompactViewport) ||
      calculateContextWindowUsagePercent(contextWindowUsage) >=
        CONTEXT_WARNING_PERCENT);

  const details = useComposerThreadDetails(
    composerScope?.kind,
    quietDesktop,
    suppressPluginComposerCustomizations,
  );

  const showsPrompt =
    !hasPendingInteraction && !showsMobileActionRow && !isTerminalShown;

  const standaloneMachineId =
    showsPrompt && details?.machineId === machineId ? null : machineId;

  const showMachineInStatus =
    quietDesktop || isCompactViewport || hasPendingInteraction;

  const machineStatus =
    showMachineInStatus && standaloneMachineId ? (
      <ThreadExecutionMachine
        hostId={standaloneMachineId}
        nonDefaultOnly={!quietDesktop || !showMachineName}
      />
    ) : null;

  const composerElement = (
    <div
      ref={composerInteractionRef}
      className="relative z-20"
      data-follow-up-composer=""
      data-follow-up-composer-expanded={isComposerCompact ? undefined : ""}
      hidden={hasPendingInteraction || showsMobileActionRow}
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
        <PromptBoxWithScrollAnchor
          id={id}
          autoFocus={autoFocus}
          promptBoxRef={promptBoxRef}
          onFocusCommand={extensionController.focus}
          voice={voice}
          minHeight={composerMinHeight}
          value={composer.message}
          mentionRanges={composer.mentionRanges}
          onChange={changeComposerMessage}
          onSubmit={isShellMode ? runShellCommand : submitComposer}
          onEscape={composer.onEscape}
          blurOnPointerSubmit={isCompactViewport && isPointerCoarse}
          textEffects={textEffects}
          onComposerLayoutChange={setComposerLayout}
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
          containerCompactPlaceholder={
            isShellMode
              ? COMPOSER_SHELL_PLACEHOLDER
              : composer.compactPromptPlaceholder
          }
          heightAnimationKey={isComposerCompact ? "compact" : "expanded"}
          mentionMenuPlacement="top"
          submission={
            isShellMode
              ? {
                  label: "Run",
                  icon: "Terminal",
                  title: "Run in terminal (Enter)",
                  isSubmitting: composerTerminal?.isStarting ?? false,
                  disabled:
                    !shellCommand || (composerTerminal?.isStarting ?? false),
                  disabledReason: shellCommand ? undefined : "Type a command",
                  onModifierSubmit: chatCanSubmit
                    ? sendShellTextToChat
                    : undefined,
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
                  label:
                    readySendWouldQueue ||
                    (canQueueFollowUp && !steerOnPrimarySubmit)
                      ? "Queue message"
                      : composer.submitLabel,
                  icon:
                    readySendWouldQueue ||
                    (canQueueFollowUp && !steerOnPrimarySubmit)
                      ? "ListEnd"
                      : composer.submitIcon,
                  onStop: onStopRuntime,
                  stopHint:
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
                  isSubmitting: composer.isFollowUpSubmitting,
                  disabled:
                    !canSubmit ||
                    composer.isFollowUpSubmitting ||
                    (steerOnPrimarySubmit && !composer.canModifierSubmit),
                  disabledReason: composer.isFollowUpSubmitting
                    ? "Submitting..."
                    : isLoadingExecutionOptions
                      ? "Loading models..."
                      : isUnavailable
                        ? "Unavailable"
                        : undefined,
                  onModifierSubmit,
                  swapSubmitActions: steerOnPrimarySubmit,
                  showModifierSubmitAction: submitMode.kind === "queue",
                  title: composer.isFollowUpSubmitting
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
                                  : "Submit (Enter)",
                  isRunning: canStopRuntime,
                }
          }
          typeahead={isShellMode ? shellTypeahead : typeahead}
          attachments={attachments}
          promptActions={promptActions}
          chatMenu={chatMenu}
          contextIndicator={
            showContext ? (
              <ThreadContextWindowIndicator usage={contextWindowUsage} />
            ) : null
          }
          statusAccessory={showsPrompt ? machineStatus : null}
          submitAccessory={
            isCompactViewport ? null : (
              <>
                {!showMachineInStatus && standaloneMachineId ? (
                  <ThreadExecutionMachine hostId={standaloneMachineId} />
                ) : null}
                {compactBeforeSend ? (
                  <CompactBeforeSendChip {...compactBeforeSend} />
                ) : null}
                {compactBeforeSend === null && autoCompaction !== null ? (
                  <AutoCompactionChip {...autoCompaction} />
                ) : null}
                {(!quietDesktop || idleTerminal) &&
                composerTerminal?.session ? (
                  <span
                    data-promptbox-expanded-only={quietDesktop ? undefined : ""}
                    className="contents"
                  >
                    <ComposerTerminalToggleButton
                      onToggle={composerTerminal.toggle}
                    />
                  </span>
                ) : null}
                {quietDesktop ? (
                  <span className="flex max-w-[30cqi] min-w-0 items-center">
                    <ExecutionControls
                      {...execution}
                      favoriteChips={false}
                      disabled={executionControlsDisabled}
                    />
                  </span>
                ) : null}
                <span
                  data-promptbox-expanded-only={quietDesktop ? undefined : ""}
                  className="contents"
                >
                  {permissionControl}
                </span>
              </>
            )
          }
          suppressPluginComposerCustomizations={
            suppressPluginComposerCustomizations
          }
          suppressSuggestion={suppressSuggestion}
          compact={compactConfig}
          editorLayout="thread"
          modeHeader={
            execution.handoff?.active ? (
              <div className="flex min-h-7 items-center gap-1.5 text-xs text-subtle-foreground">
                <Icon
                  name="MessageSquarePlus"
                  className="size-3.5 shrink-0"
                  aria-hidden
                />
                <span>Handoff to new chat</span>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="ml-auto size-6 shrink-0 text-subtle-foreground"
                  onClick={execution.handoff.onExit}
                  disabled={executionControlsDisabled}
                  aria-label="Exit handoff"
                >
                  <Icon name="X" className="size-3" aria-hidden />
                </Button>
              </div>
            ) : isShellMode ? (
              <ComposerShellModeHeader />
            ) : null
          }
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
        <DefaultFollowUpComposer
          active={composer.threadRuntimeDisplayStatus === "active"}
          machineStatus={machineStatus}
          composerElement={composerElement}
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
          onSectionPointerDown={handleSectionPointerDown}
          sectionRef={composerSectionRef}
          pendingInteraction={visiblePendingInteraction}
          mobileActionRow={showsMobileActionRow ? mobileActionRow : null}
          working={working}
          showScrollToBottomButton={showScrollToBottomButton}
          attention={attention}
          stack={stack}
          inlineCompanion={inlineCompanion}
          queue={queue}
          statusTray={
            usesStatusTray
              ? {
                  id: statusTrayId,
                  open: statusTrayOpen,
                  hasContent: statusTrayHasContent,
                  queuedMessageCount,
                  resetKey: collapseResetKey,
                  onContentChange: handleStatusTrayContentChange,
                  onToggle: toggleStatusTray,
                }
              : null
          }
        />
      }
    />
  );
}

interface DefaultFollowUpComposerProps {
  active: boolean;
  machineStatus: ReactNode;
  composerElement: ReactNode;
  composerLip?: ReactNode;
  backgroundActivity?: ReactNode;
  showsPrompt: boolean;
  hasPluginComposerScope: boolean;
  isPrimaryComposer: boolean;
  onSectionPointerDown: (event: ReactPointerEvent) => void;
  sectionRef: RefObject<HTMLDivElement | null>;
  pendingInteraction?: ReactNode;
  mobileActionRow: ReactNode;
  working: ComposerWorkingState | null;
  showScrollToBottomButton: boolean;
  attention: ReactNode | null;
  stack: ReactNode | null;
  inlineCompanion: ReactNode;
  queue: ReactNode | null;
  statusTray: {
    id: string;
    open: boolean;
    hasContent: boolean;
    queuedMessageCount: number;
    resetKey: string | number;
    onContentChange: (hasContent: boolean) => void;
    onToggle: () => void;
  } | null;
}

function DefaultFollowUpComposer({
  active,
  machineStatus,
  composerElement,
  composerLip = null,
  backgroundActivity = null,
  showsPrompt,
  hasPluginComposerScope,
  isPrimaryComposer,
  onSectionPointerDown,
  sectionRef,
  pendingInteraction = null,
  mobileActionRow,
  working: activity,
  showScrollToBottomButton,
  attention,
  stack,
  inlineCompanion,
  queue,
  statusTray,
}: DefaultFollowUpComposerProps) {
  const hideWorkingTime = !useInterfaceOption("workingTime");

  const working =
    !backgroundActivity &&
    activity &&
    activity !== "timeline" &&
    activity.kind === "detail"
      ? activity
      : null;

  const workStarted = useChangedSinceMount(Boolean(activity));
  const activityChanged = useChangedSinceMount(working?.label);

  const announceActivity =
    activity && activity !== "timeline" && (!statusTray || !working);

  const statusContent = (
    <ComposerBannersSlot
      enabled={hasPluginComposerScope}
      placement="stack"
      attachedToComposer={
        <div data-composer-queue="" className="contents">
          {queue}
        </div>
      }
    >
      {statusTray === null ? attention : null}
      {showsPrompt ? null : backgroundActivity}
      {stack}
    </ComposerBannersSlot>
  );

  const trayToggle = statusTray?.hasContent ? (
    <ComposerStatusTrayToggle
      controlsId={statusTray.id}
      open={statusTray.open}
      queuedMessageCount={statusTray.queuedMessageCount}
      onToggle={statusTray.onToggle}
    />
  ) : null;

  return (
    <MobilePendingInteractionProvider>
      <div ref={sectionRef} onPointerDownCapture={onSectionPointerDown}>
        {showScrollToBottomButton ? (
          <ThreadTimelineScrollToBottomButton active={active} />
        ) : null}
        <div
          data-app-composer=""
          data-app-composer-role={isPrimaryComposer ? "primary" : "secondary"}
          data-promptbox-shell=""
          data-has-prompt={showsPrompt}
          className={cn(
            "flex flex-col gap-(--composer-gap)",
            statusTray === null
              ? "[--composer-gap:0.5rem] md:gap-0"
              : "relative [--composer-gap:0.375rem]",
          )}
        >
          {!showsPrompt && machineStatus ? (
            <div className="flex min-w-0 empty:hidden">{machineStatus}</div>
          ) : null}
          {statusTray === null ? (
            <ComposerBannerStack className="gap-(--composer-gap) empty:hidden md:after:content-['']">
              {statusContent}
              {pendingInteraction}
            </ComposerBannerStack>
          ) : (
            <>
              <ComposerBannerStack className="empty:hidden">
                {attention}
                {pendingInteraction}
              </ComposerBannerStack>
              {mobileActionRow === null ? (
                <ComposerStatusLine
                  companion={inlineCompanion}
                  toggle={trayToggle}
                  summary={
                    working === null || statusTray.open ? null : (
                      <span
                        role="status"
                        title={working.detail}
                        className="flex min-w-0 flex-1 items-center gap-1.5 px-2 text-xs text-muted-foreground"
                      >
                        <span
                          key={working.label}
                          className={cn(
                            "min-w-0 truncate",
                            activityChanged && REVEALED_CONTENT_MOTION,
                            "motion-reduce:animate-none",
                          )}
                        >
                          {working.label}
                        </span>
                        {hideWorkingTime ||
                        working.startedAt === null ? null : (
                          <span
                            aria-hidden="true"
                            className="shrink-0 tabular-nums"
                          >
                            <LiveDurationText startedAt={working.startedAt} />
                          </span>
                        )}
                      </span>
                    )
                  }
                />
              ) : null}
              <ComposerStatusTray
                id={statusTray.id}
                open={statusTray.open}
                resetKey={statusTray.resetKey}
                onContentChange={statusTray.onContentChange}
              >
                {working === null ? null : (
                  <p
                    role="status"
                    className="flex min-w-0 items-start gap-1.5 px-2 text-xs text-muted-foreground"
                  >
                    <span
                      key={working.detail}
                      className={cn(
                        "min-w-0 wrap-anywhere",
                        activityChanged && REVEALED_CONTENT_MOTION,
                        "motion-reduce:animate-none",
                      )}
                    >
                      {working.detail}
                    </span>
                    {statusTray.open && working.startedAt !== null ? (
                      <span
                        aria-hidden="true"
                        className="shrink-0 tabular-nums"
                      >
                        <LiveDurationText startedAt={working.startedAt} />
                      </span>
                    ) : null}
                  </p>
                )}
                {statusContent}
                {mobileActionRow === null ? null : inlineCompanion}
              </ComposerStatusTray>
            </>
          )}
          {statusTray === null && pendingInteraction === null
            ? inlineCompanion
            : null}
          <div
            data-follow-up-composer-anchor=""
            data-composer-prompt-visible={showsPrompt ? "" : undefined}
          >
            <ComposerBannerBand>
              {showsPrompt ? composerLip : null}
              {showsPrompt ? backgroundActivity : null}
              {hasPluginComposerScope ? (
                <ComposerBannersSlot placement="adjacent" />
              ) : null}
            </ComposerBannerBand>
            {mobileActionRow === null ? null : (
              <div
                data-mobile-composer-action-row=""
                className="flex min-w-0 items-center gap-1"
              >
                <div className="min-w-0 flex-1">{mobileActionRow}</div>
                {trayToggle}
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
            {showsPrompt && announceActivity ? (
              <span role="status" className="sr-only">
                {activity.label}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </MobilePendingInteractionProvider>
  );
}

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
