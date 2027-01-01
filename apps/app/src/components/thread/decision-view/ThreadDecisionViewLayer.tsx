import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { PendingInteraction } from "@omnyo/domain";
import { useChangedSinceMount } from "@omnyo/shared-ui/motion";
import { useStickyFooterAvailableHeight } from "@/components/thread/user-questions/useStickyFooterAvailableHeight";
import { useBottomAnchoredScrollActions } from "@/components/ui/bottom-anchored-scroll-body";
import { revealTimelineRow } from "@/components/thread/timeline/reveal-timeline-row";
import { ThreadQuestionFormHost } from "@/components/thread/user-questions/ThreadQuestionFormHost";
import { isEditableKeyboardTarget } from "@/lib/app-keybindings";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import {
  findCurrentTurnPreDecisionAssistantId,
  markProseDecisionCollapsed,
} from "./decision-duplicate-prose";
import {
  setDecisionRequestError,
  useDecisionViewPresentation,
  useRegisterDecisionViewHost,
} from "./decision-view-store";
import { modifierSubmitShortcutLabel } from "@/components/promptbox/modifier-submit-shortcut";
import { DECISION_MINIBAR_ANSWER_SELECTOR } from "./DecisionMinimizedBar";
import { DecisionView } from "./DecisionView";
import {
  useNeedsYouTriage,
  type NeedsYouTriageController,
} from "./needs-you-triage";
import { useDecisionContextSource } from "./useDecisionContextSource";
import {
  useThreadDecisionRequest,
  type DecisionRequest,
  type DecisionSelectionOptions,
} from "./useThreadDecisionRequest";
import { useReadOnlyViewerPermission } from "./use-read-only-viewer-permission";

export function ThreadDecisionViewLayer({
  threadId,
  providerName,
  pendingInteractions,
  proseAsk = null,
  enabled = true,
  deleted = false,
}: {
  threadId: string;
  providerName: string;
  pendingInteractions: readonly PendingInteraction[] | undefined;
  proseAsk?: DecisionSelectionOptions["proseAsk"];
  enabled?: boolean;
  deleted?: boolean;
}) {
  const readOnlyViewer =
    useReadOnlyViewerPermission(threadId, deleted) !== null;

  const hostEnabled = enabled && !readOnlyViewer;
  useRegisterDecisionViewHost(threadId, hostEnabled);

  const triage = useNeedsYouTriage(threadId);
  const triageRef = useLatestRef(triage);

  const activeRequestKeyRef = useRef<string | null>(null);

  const handleResolved = useCallback(() => {
    if (activeRequestKeyRef.current !== null) {
      setDecisionRequestError(threadId, activeRequestKeyRef.current, false);
    }

    triageRef.current?.advanceAfterResolve();
  }, [threadId, triageRef]);

  const request = useThreadDecisionRequest(threadId, {
    includeOptional: true,
    pendingInteractions,
    proseAsk,
    enabled: hostEnabled,
    onResolved: handleResolved,
  });

  activeRequestKeyRef.current = request?.key ?? null;

  const presentation = useDecisionViewPresentation(
    threadId,
    request === null
      ? null
      : { key: request.key, optional: request.optional && triage === null },
  );

  const arriving = useChangedSinceMount(request?.key ?? null);

  if (request === null || !presentation.expanded) return null;

  return (
    <ThreadQuestionFormHost
      threadId={threadId}
      active
      submitHint={modifierSubmitShortcutLabel()}
    >
      <ExpandedDecisionView
        key={request.key}
        request={request}
        threadId={threadId}
        providerName={providerName}
        triage={triage}
        arriving={arriving}
        minimize={presentation.minimize}
      />
    </ThreadQuestionFormHost>
  );
}

function ExpandedDecisionView({
  request,
  threadId,
  providerName,
  triage,
  arriving,
  minimize,
}: {
  request: DecisionRequest;
  threadId: string;
  providerName: string;
  triage: NeedsYouTriageController | null;
  arriving: boolean;
  minimize: () => void;
}) {
  const bottomAnchor = useBottomAnchoredScrollActions();
  const rootRef = useRef<HTMLDivElement>(null);
  const isFocusedPane = useOptionalPaneContext()?.isFocused ?? true;

  const availableHeight = useStickyFooterAvailableHeight(rootRef);

  const isFocusedPaneRef = useLatestRef(isFocusedPane);

  useLayoutEffect(() => {
    if (!isFocusedPaneRef.current) return;
    const active = document.activeElement;

    const typing =
      active instanceof HTMLElement &&
      active !== document.body &&
      !rootRef.current?.contains(active) &&
      isEditableKeyboardTarget(active);

    if (typing) return;

    const layer = rootRef.current;
    const form = layer?.querySelector<HTMLElement>("[data-question-form]");

    const target =
      form ?? layer?.querySelector<HTMLElement>("[data-decision-view]");

    target?.focus({ preventScroll: true });
  }, [bottomAnchor, isFocusedPaneRef]);

  const afterMinimize = useCallback(
    (action: (paneRoot: HTMLElement) => void) => {
      const container =
        bottomAnchor?.getScrollElement() ??
        rootRef.current?.closest<HTMLElement>("[data-scroll-footer]") ??
        null;

      minimize();

      if (container === null) return;
      window.requestAnimationFrame(() => action(container));
    },
    [bottomAnchor, minimize],
  );

  const handleMinimize = useCallback(
    () =>
      afterMinimize((container) =>
        container
          .querySelector<HTMLElement>(DECISION_MINIBAR_ANSWER_SELECTOR)
          ?.focus({ preventScroll: true }),
      ),
    [afterMinimize],
  );

  const handleOpenInChat = useCallback(
    (rowId: string) =>
      afterMinimize((container) => {
        const row = container.querySelector<HTMLElement>(
          `[data-timeline-row-id="${CSS.escape(rowId)}"]`,
        );

        if (row !== null) revealTimelineRow(row, bottomAnchor);
      }),
    [afterMinimize, bottomAnchor],
  );

  // INVARIANT: The keyboard may resize the viewport after the composer receives focus.
  useEffect(() => {
    const footer = rootRef.current?.closest<HTMLElement>(
      "[data-scroll-footer]",
    );

    if (!footer) return;
    const viewport = window.visualViewport;

    const foldForKeyboard = () => {
      const active = document.activeElement;

      if (
        (viewport?.height ?? window.innerHeight) <= 550 &&
        active instanceof HTMLElement &&
        footer.contains(active) &&
        !rootRef.current?.contains(active) &&
        isEditableKeyboardTarget(active)
      ) {
        minimize();
      }
    };

    footer.addEventListener("focusin", foldForKeyboard);
    viewport?.addEventListener("resize", foldForKeyboard);
    window.addEventListener("resize", foldForKeyboard);

    return () => {
      footer.removeEventListener("focusin", foldForKeyboard);
      viewport?.removeEventListener("resize", foldForKeyboard);
      window.removeEventListener("resize", foldForKeyboard);
    };
  }, [minimize]);

  const context = useDecisionContextSource(request, handleOpenInChat);

  const preDecisionAssistantId = findCurrentTurnPreDecisionAssistantId(
    context.timeline?.timelineRows,
    request.askedAt,
  );

  useEffect(() => {
    setDecisionRequestError(threadId, request.key, request.error !== null);
  }, [request.error, request.key, threadId]);

  useEffect(() => {
    if (preDecisionAssistantId !== null && request.kind !== "proposal") {
      markProseDecisionCollapsed(
        threadId,
        preDecisionAssistantId,
        request.kind,
      );
    }
  }, [preDecisionAssistantId, request.kind, threadId]);

  return (
    <div
      ref={rootRef}
      data-decision-layer={threadId}
      className="thread-decision-dock"
      style={
        availableHeight === null
          ? undefined
          : {
              // INVARIANT: Leave the most recent exchange visible when the keyboard or split changes.
              maxHeight: Math.max(110, Math.floor(availableHeight * 0.72)),
            }
      }
    >
      <DecisionView
        request={request}
        threadId={threadId}
        providerName={providerName}
        context={context}
        triage={triage}
        onMinimize={handleMinimize}
        arriving={arriving}
      />
    </div>
  );
}
