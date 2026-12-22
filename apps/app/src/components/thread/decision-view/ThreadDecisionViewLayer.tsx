import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { PendingInteraction } from "@omnyo/domain";
import { useChangedSinceMount } from "@omnyo/shared-ui/motion";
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

function findCoveredPaneElements(
  root: HTMLElement | null,
  bottomAnchorScrollElement: HTMLElement | null,
): {
  paneRoot: HTMLElement | null;
  scrollElement: HTMLElement | null;
  inertTargets: HTMLElement[];
} {
  const takeoverHost =
    root?.closest<HTMLElement>(
      "[data-pane-takeover], [data-scroll-takeover]",
    ) ?? null;

  const paneRoot = takeoverHost?.parentElement ?? null;

  const scrollElement =
    bottomAnchorScrollElement ??
    paneRoot?.querySelector<HTMLElement>("[data-page-scroll-viewport]") ??
    null;

  const inertTargets: HTMLElement[] = [];

  if (takeoverHost !== null && paneRoot !== null) {
    for (const child of Array.from(paneRoot.children)) {
      if (child instanceof HTMLElement && child !== takeoverHost) {
        inertTargets.push(child);
      }
    }
  } else if (scrollElement !== null) {
    inertTargets.push(scrollElement);
  }

  return { paneRoot, scrollElement, inertTargets };
}

export function ThreadDecisionViewLayer({
  threadId,
  threadTitle,
  providerName,
  pendingInteractions,
  proseAsk = null,
  enabled = true,
  deleted = false,
}: {
  threadId: string;
  threadTitle?: string;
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
        threadTitle={threadTitle}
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
  threadTitle,
  providerName,
  triage,
  arriving,
  minimize,
}: {
  request: DecisionRequest;
  threadId: string;
  threadTitle?: string;
  providerName: string;
  triage: NeedsYouTriageController | null;
  arriving: boolean;
  minimize: () => void;
}) {
  const bottomAnchor = useBottomAnchoredScrollActions();
  const rootRef = useRef<HTMLDivElement>(null);
  const isFocusedPane = useOptionalPaneContext()?.isFocused ?? true;

  useLayoutEffect(() => {
    const { inertTargets } = findCoveredPaneElements(
      rootRef.current,
      bottomAnchor?.getScrollElement() ?? null,
    );

    if (inertTargets.length === 0) return;

    const previous = inertTargets.map((target) => ({
      target,
      wasInert: target.inert,
    }));

    for (const { target } of previous) target.inert = true;

    return () => {
      for (const { target, wasInert } of previous) target.inert = wasInert;
    };
  }, [bottomAnchor]);

  const isFocusedPaneRef = useLatestRef(isFocusedPane);

  useLayoutEffect(() => {
    if (!isFocusedPaneRef.current) return;
    const active = document.activeElement;

    const typing =
      active instanceof HTMLElement &&
      active !== document.body &&
      !rootRef.current?.contains(active) &&
      isEditableKeyboardTarget(active);

    const { paneRoot } = findCoveredPaneElements(
      rootRef.current,
      bottomAnchor?.getScrollElement() ?? null,
    );

    const coveredComposer = typing && (paneRoot?.contains(active) ?? false);

    if (typing && !coveredComposer) return;

    const layer = rootRef.current;

    const form = coveredComposer
      ? null
      : layer?.querySelector<HTMLElement>("[data-question-form]");

    const target =
      form ?? layer?.querySelector<HTMLElement>("[data-decision-view]");

    target?.focus({ preventScroll: true });
  }, [bottomAnchor, isFocusedPaneRef]);

  const afterMinimize = useCallback(
    (action: (paneRoot: HTMLElement) => void) => {
      const { paneRoot, scrollElement } = findCoveredPaneElements(
        rootRef.current,
        bottomAnchor?.getScrollElement() ?? null,
      );

      const container = paneRoot ?? scrollElement;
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
      data-omnyo-portaled-overlay=""
      className="absolute inset-0"
    >
      <DecisionView
        request={request}
        threadId={threadId}
        threadTitle={threadTitle}
        providerName={providerName}
        context={context}
        triage={triage}
        onMinimize={handleMinimize}
        arriving={arriving}
      />
    </div>
  );
}
