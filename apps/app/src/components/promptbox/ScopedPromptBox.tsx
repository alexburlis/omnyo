import { useCallback, useId, useMemo, type ComponentProps } from "react";
import { useNavigate } from "react-router-dom";
import { useComposerTarget, type ComposerTarget } from "./useComposerTarget";
import type { PromptDraftState } from "@omnyo/client-core";
import type { ComposerSelection } from "@omnyo/plugin-sdk";
import {
  PluginComposerHostProvider,
  useComposerHostDraftNotifier,
  useComposerHostSelection,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import { useComposerTypeahead } from "@/components/thread/embedded-chat/useComposerTypeahead";
import { useLatestRef } from "@/hooks/useLatestRef";
import {
  getProjectComposeRoutePath,
  getThreadRoutePath,
} from "@/lib/route-paths";
import { PromptBoxInternal, type PromptBoxHandle } from "./PromptBoxInternal";
import type { PromptMentionLinkResolver } from "./editor/prompt-mention-link";

type Props = Pick<
  ComponentProps<typeof PromptBoxInternal>,
  | "onSubmit"
  | "submission"
  | "placeholder"
  | "footerStart"
  | "attachments"
  | "replyField"
  | "voice"
> & {
  target: ComposerTarget;
  editorRef: React.RefObject<PromptBoxHandle | null>;
  draft: PromptDraftState;
  onChange: (text: string, mentions: PromptDraftState["mentions"]) => void;
};

/** A separate host keeps skill popups from editing the chat behind a decision. */
export function ScopedPromptBox({
  target,
  draft,
  onChange,
  editorRef,
  ...props
}: Props) {
  const { threadId, projectId, environmentId, providerId, provider } =
    useComposerTarget(target);

  const navigate = useNavigate();

  const resolveMentionLink = useCallback<PromptMentionLinkResolver>(
    (resource) => {
      if (resource.kind === "thread")
        return () =>
          navigate(
            getThreadRoutePath({
              projectId: resource.projectId ?? projectId,
              threadId: resource.threadId,
            }),
          );

      if (resource.kind === "project")
        return () => navigate(getProjectComposeRoutePath(resource.projectId));

      return null;
    },
    [navigate, projectId],
  );

  const { typeaheadConfig, promptActions } = useComposerTypeahead({
    projectId,
    providerId: providerId ?? "",
    commandScope: threadId ? "thread" : "new-thread",
    environmentId,
    currentThreadId: threadId,
    selectedProviderComposerActions: provider?.composerActions,
    resolveMentionLink,
  });

  const key = useId();
  const latest = useLatestRef({ draft, onChange });
  const subscribeDraft = useComposerHostDraftNotifier(draft);

  const selection = useMemo<ComposerSelection>(
    () => ({
      providerId,
      ...(threadId
        ? {}
        : {
            projectId,
            ...(environmentId
              ? { environment: { type: "reuse" as const, environmentId } }
              : {}),
          }),
    }),
    [environmentId, projectId, providerId, threadId],
  );

  const selectionStore = useComposerHostSelection(key, selection);

  const host = useMemo<PluginComposerHost>(
    () => ({
      scope: threadId
        ? { kind: "thread", threadId }
        : { kind: "new-thread", projectId },
      textEffectKey: key,
      getCurrent: () => latest.current.draft,
      subscribeDraft,
      getSelection: selectionStore.getSelection,
      subscribeSelection: selectionStore.subscribeSelection,
      setDraft: (next) => latest.current.onChange(next.text, next.mentions),
      isAvailable: () => editorRef.current !== null,
      focus: () => editorRef.current?.focusEnd(),
    }),
    [
      editorRef,
      key,
      latest,
      projectId,
      selectionStore,
      subscribeDraft,
      threadId,
    ],
  );

  return (
    <PluginComposerHostProvider value={host}>
      <PromptBoxInternal
        {...props}
        promptBoxRef={editorRef}
        autoFocus={!props.replyField}
        value={draft.text}
        mentionRanges={draft.mentions}
        onChange={onChange}
        typeahead={typeaheadConfig}
        promptActions={promptActions}
        mentionMenuPlacement="top"
        plusMenu="attachments"
        suppressPluginComposerCustomizations
        suppressSuggestion
      />
    </PluginComposerHostProvider>
  );
}
