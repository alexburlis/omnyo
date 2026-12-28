import {
  useCallback,
  useEffect,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { PromptDraftAttachment } from "@omnyo/client-core";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { useComposerSuggestion } from "@/lib/composer-suggestions";
import { createCoreComposerActions } from "@/lib/plugin-composer-handle";
import type { PluginComposerHost } from "@/components/plugin/plugin-composer-host";
import { useLatestRef } from "@/hooks/useLatestRef";
import { COMPOSER_SUGGESTION_ACTION_SELECTOR } from "./ComposerSuggestion";
import type { PendingAttachmentUpload } from "./usePendingAttachmentUploads";

interface UseComposerSuggestionControllerArgs {
  suggestionKey: string | null;
  pluginComposerHost: PluginComposerHost | null;
  value: string;
  hasText?: boolean;
  attachments: readonly PromptDraftAttachment[];
  pendingUploads: readonly PendingAttachmentUpload[] | undefined;
  composerInputLocked: boolean;
  inputModeActive: boolean;
  showVoiceActionGroup: boolean;
  showCompactLayout: boolean;
  focusScopeKey: string | number | undefined;
  suppressSuggestion?: boolean;
}

export function useComposerSuggestionController({
  suggestionKey,
  pluginComposerHost,
  value,
  hasText,
  attachments,
  pendingUploads,
  composerInputLocked,
  inputModeActive,
  showVoiceActionGroup,
  showCompactLayout,
  focusScopeKey,
  suppressSuggestion = false,
}: UseComposerSuggestionControllerArgs) {
  const hasDraftText = hasText ?? value !== "";
  const suggestion = useComposerSuggestion(suggestionKey);
  const isCompactViewport = useIsCompactViewport();

  const suggestionCardMode =
    suggestion?.status !== "ready" && (isCompactViewport || showCompactLayout);

  const [suggestionEngagedKey, setSuggestionEngagedKey] = useState<
    string | null
  >(null);

  const suggestionEngagedKeyRef = useLatestRef(suggestionEngagedKey);

  const suggestionEngaged =
    suggestionKey !== null && suggestionEngagedKey === suggestionKey;

  const [sentSuggestion, setSentSuggestion] = useState<{
    key: string;
    text: string;
  } | null>(null);

  const suggestionSent =
    sentSuggestion !== null &&
    sentSuggestion.key === suggestionKey &&
    suggestion?.status === "ready" &&
    suggestion.text === sentSuggestion.text;

  if (sentSuggestion !== null && !suggestionSent) setSentSuggestion(null);

  const suggestionAvailable =
    suggestion !== null &&
    !suppressSuggestion &&
    !suggestionSent &&
    !hasDraftText &&
    attachments.length === 0 &&
    !pendingUploads?.length &&
    !composerInputLocked &&
    !inputModeActive &&
    !showVoiceActionGroup;

  const suggestionShown = suggestionAvailable && !suggestionEngaged;

  const readySuggestion =
    suggestionAvailable && suggestion.status === "ready" ? suggestion : null;

  const suggestionVisible = suggestionCardMode
    ? suggestionAvailable
    : suggestionShown || (suggestionEngaged && readySuggestion !== null);

  const suggestionOverlayShown = !suggestionCardMode && suggestionVisible;

  const [suggestionReveal, setSuggestionReveal] = useState({
    scopeKey: focusScopeKey,
    suggestionKey,
    shown: suggestionVisible,
    animate: false,
  });

  if (
    suggestionReveal.scopeKey !== focusScopeKey ||
    suggestionReveal.suggestionKey !== suggestionKey
  ) {
    setSuggestionReveal({
      scopeKey: focusScopeKey,
      suggestionKey,
      shown: suggestionVisible,
      animate: false,
    });
  } else if (suggestionReveal.shown !== suggestionVisible) {
    setSuggestionReveal({
      scopeKey: focusScopeKey,
      suggestionKey,
      shown: suggestionVisible,
      animate: suggestionVisible,
    });
  }

  const engageSuggestion = useCallback(() => {
    setSuggestionEngagedKey(suggestionKey);
  }, [suggestionKey]);

  useEffect(() => {
    if (hasDraftText && suggestionEngagedKeyRef.current !== suggestionKey)
      setSuggestionEngagedKey(suggestionKey);
  }, [hasDraftText, suggestionEngagedKeyRef, suggestionKey]);

  const handleEditorScrollPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (
        event.target instanceof Element &&
        event.target.closest(COMPOSER_SUGGESTION_ACTION_SELECTOR) !== null
      )
        return;
      engageSuggestion();
    },
    [engageSuggestion],
  );

  const insertSuggestion = useCallback(() => {
    if (readySuggestion === null || pluginComposerHost === null) return;
    engageSuggestion();
    const actions = createCoreComposerActions(pluginComposerHost);
    actions.replace({ text: readySuggestion.text, mentions: [] });
    actions.focus();
  }, [engageSuggestion, pluginComposerHost, readySuggestion]);

  return {
    suggestion,
    suggestionCardMode,
    suggestionKey,
    suggestionEngaged,
    engageSuggestion,
    setSuggestionEngagedKey,
    setSentSuggestion,
    suggestionAvailable,
    suggestionShown,
    readySuggestion,
    suggestionVisible,
    suggestionOverlayShown,
    suggestionReveal,
    handleEditorScrollPointerDown,
    insertSuggestion,
  };
}
