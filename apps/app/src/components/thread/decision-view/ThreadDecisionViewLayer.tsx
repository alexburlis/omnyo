import { useCallback, useLayoutEffect, useRef } from "react";
import type { PendingInteraction } from "@omnyo/domain";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { useChangedSinceMount } from "@omnyo/shared-ui/motion";
import { useBottomAnchoredScroll } from "@/components/ui/bottom-anchored-scroll-body";
import { revealTimelineRow } from "@/components/thread/timeline/reveal-timeline-row";
import { ThreadQuestionFormHost } from "@/components/thread/user-questions/ThreadQuestionFormHost";
import { isEditableKeyboardTarget } from "@/lib/app-keybindings";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import {
  useDecisionViewPresentation,
  useRegisterDecisionViewHost,
} from "./decision-view-store";
import { DECISION_MINIBAR_ANSWER_SELECTOR } from "./DecisionMinimizedBar";
import { DecisionView } from "./DecisionView";
import { useDecisionContextSource } from "./useDecisionContextSource";
import {
  useThreadDecisionRequest,
  type DecisionRequest,
} from "./useThreadDecisionRequest";
import { useReadOnlyViewerPermission } from "./use-read-only-viewer-permission";

export function ThreadDecisionViewLayer({
  threadId,
  providerName,
  pendingInteractions,
  enabled = true,
  deleted = false,
}: {
  threadId: string;
  providerName: string;
  pendingInteractions: readonly PendingInteraction[] | undefined;
  enabled?: boolean;
  deleted?: boolean;
}) {
  const isCompactViewport = useIsCompactViewport();
  useRegisterDecisionViewHost(threadId, !isCompactViewport);

  const readOnlyViewer =
    useReadOnlyViewerPermission(threadId, deleted) !== null;

  const request = useThreadDecisionRequest(threadId, {
    includeOptional: true,
    pendingInteractions,
    enabled: enabled && !readOnlyViewer,
  });

  const presentation = useDecisionViewPresentation(
    threadId,
    request === null ? null : { key: request.key, optional: request.optional },
  );

  const arriving = useChangedSinceMount(request?.key ?? null);

  if (request === null || !presentation.expanded) return null;

  return (
    <ThreadQuestionFormHost active submitHint="⌘↩">
      <ExpandedDecisionView
        key={request.key}
        request={request}
        threadId={threadId}
        providerName={providerName}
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
  arriving,
  minimize,
}: {
  request: DecisionRequest;
  threadId: string;
  providerName: string;
  arriving: boolean;
  minimize: () => void;
}) {
  const bottomAnchor = useBottomAnchoredScroll();
  const rootRef = useRef<HTMLDivElement>(null);
  const isFocusedPane = useOptionalPaneContext()?.isFocused ?? true;

  useLayoutEffect(() => {
    const scrollElement = bottomAnchor?.getScrollElement() ?? null;

    if (scrollElement === null) return;
    scrollElement.inert = true;

    return () => {
      scrollElement.inert = false;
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

    const coveredComposer =
      typing && (bottomAnchor?.getScrollElement()?.contains(active) ?? false);

    if (typing && !coveredComposer) return;

    rootRef.current
      ?.querySelector<HTMLElement>(
        coveredComposer ? "[data-decision-view]" : "[data-question-form]",
      )
      ?.focus({ preventScroll: true });
  }, [bottomAnchor, isFocusedPaneRef]);

  const afterMinimize = useCallback(
    (action: (scrollElement: HTMLElement) => void) => {
      minimize();
      window.requestAnimationFrame(() => {
        const scrollElement = bottomAnchor?.getScrollElement() ?? null;

        if (scrollElement !== null) action(scrollElement);
      });
    },
    [bottomAnchor, minimize],
  );

  const handleMinimize = useCallback(
    () =>
      afterMinimize((scrollElement) =>
        scrollElement
          .querySelector<HTMLElement>(DECISION_MINIBAR_ANSWER_SELECTOR)
          ?.focus({ preventScroll: true }),
      ),
    [afterMinimize],
  );

  const handleOpenInChat = useCallback(
    (rowId: string) =>
      afterMinimize((scrollElement) => {
        const row = scrollElement.querySelector<HTMLElement>(
          `[data-timeline-row-id="${CSS.escape(rowId)}"]`,
        );

        if (row !== null) revealTimelineRow(row, bottomAnchor);
      }),
    [afterMinimize, bottomAnchor],
  );

  const context = useDecisionContextSource(request, handleOpenInChat);

  return (
    <div ref={rootRef} data-decision-layer={threadId}>
      <DecisionView
        request={request}
        threadId={threadId}
        providerName={providerName}
        context={context}
        onMinimize={handleMinimize}
        arriving={arriving}
      />
    </div>
  );
}
