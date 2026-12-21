import { useId, useLayoutEffect, useMemo, useRef } from "react";
import type { RefObject } from "react";
import { emptyPromptDraftState } from "@omnyo/client-core";
import type { ResolvedComposerPopup } from "@/lib/plugin-slot-resolvers";
import { PluginComposerPopup } from "@/components/plugin/PluginComposerPopup";
import {
  PluginComposerHostProvider,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import {
  clearComposerEditorBridge,
  publishComposerEditorBridge,
  type ComposerEditorBridge,
} from "@/lib/composer-editor-registry";
import { useLatestRef } from "@/hooks/useLatestRef";
import { ComposerPopupHost } from "./ComposerPopupHost";

type Props = {
  anchor: RefObject<HTMLElement | null>;
  contribution: ResolvedComposerPopup;
  projectId: string;
  threadId?: string;
  providerId?: string;
  query: string;
  onInsert(text: string): void;
  onClose(): void;
};

/** The skill picker can insert a reference but cannot read or send the room message. */
export function RoomSkillPicker({
  anchor,
  contribution,
  projectId,
  threadId,
  providerId,
  query,
  onInsert,
  onClose,
}: Props) {
  const key = useId();
  const popupRef = useRef<HTMLDivElement>(null);
  const actions = useLatestRef({ onInsert, onClose });

  const host = useMemo<PluginComposerHost>(() => {
    const draft = emptyPromptDraftState();
    const selection = threadId ? { providerId } : { providerId, projectId };

    return {
      scope: threadId
        ? { kind: "thread", threadId }
        : { kind: "new-thread", projectId },
      textEffectKey: key,
      getCurrent: () => draft,
      subscribeDraft: () => () => {},
      getSelection: () => selection,
      setDraft: (next) => actions.current.onInsert(next.text),
      isAvailable: () => anchor.current !== null,
      focus: () =>
        anchor.current
          ?.querySelector("textarea")
          ?.focus({ preventScroll: true }),
    };
  }, [actions, anchor, key, projectId, providerId, threadId]);

  useLayoutEffect(() => {
    const bridge: ComposerEditorBridge = {
      host,
      pluginCustomizable: false,
      state: {
        layout: "compact",
        isRunning: false,
        isSubmitting: false,
        isSubmittingBlocked: true,
        submittingBlockedReason: null,
        isAttaching: false,
        attachmentError: null,
      },
      insertAtCursor: ({ text }) => {
        actions.current.onInsert(text);

        return true;
      },
      openPopup: () => false,
      closePopup: (pluginId) => {
        if (pluginId !== contribution.pluginId) return false;
        actions.current.onClose();

        return true;
      },
      isPopupOpen: () => true,
    };

    publishComposerEditorBridge(key, bridge);

    return () => clearComposerEditorBridge(key, bridge);
  }, [actions, contribution.pluginId, host, key]);

  function close(restoreFocus: boolean) {
    onClose();

    if (restoreFocus) host.focus();
  }

  return (
    <PluginComposerHostProvider value={host}>
      <ComposerPopupHost
        open
        placement="top"
        label={contribution.popup.label}
        interactive
        popupKey={contribution.key}
        popupRef={popupRef}
        composerRef={anchor}
        reportLayout={null}
        onClose={close}
      >
        <div
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            event.stopPropagation();
            event.preventDefault();
            close(true);
          }}
        >
          <PluginComposerPopup
            contribution={contribution}
            initialSkillQuery={query.trim().slice(0, 256)}
            onClose={() => close(true)}
          />
        </div>
      </ComposerPopupHost>
    </PluginComposerHostProvider>
  );
}
