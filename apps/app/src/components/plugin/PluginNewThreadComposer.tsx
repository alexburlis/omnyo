import { useContext, useState, type KeyboardEventHandler } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  ExperimentalNewThreadPendingChat,
  NewThreadComposerProps as PluginComposerProps,
  NewThreadRequest,
} from "@omnyo/plugin-sdk";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  NewThreadComposer,
  type NewThreadComposerSeed,
  type NewThreadComposerState,
  type NewThreadComposerSubmission,
} from "@/components/promptbox/NewThreadComposer";
import { useComposerShortcutCapture } from "@/components/commands/composer-shortcut-capture";
import { PluginContext } from "@/components/plugin/plugin-context";
import {
  applyCreateThreadResult,
  beginCreateThreadTransaction,
  prefetchThreadQueuedMessages,
} from "@/hooks/cache-owners/thread-runtime-cache-owner";
import { useSendThreadMessage } from "@/hooks/mutations/thread-runtime-mutations";
import {
  threadDetailBootstrapQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import { prefetchThreadOpen } from "@/hooks/queries/thread-queries";
import { chatFileDropSurfaceProps } from "@/lib/chat-file-drop";
import { createPendingChat } from "@/lib/pending-chat-creations";
import { movePendingChatDraft } from "@/lib/pending-chat-draft-transfer";
import { sdk } from "@/lib/sdk";
import { takeNewChatStagedCallback } from "@/lib/send-outbox/new-chat-staging";
import { startTypeAheadCapture } from "@/lib/typed-ahead";
import { LazyThreadDetailView } from "@/views/thread-detail/LazyThreadDetailView";
import { PendingThreadChat } from "@/views/thread-detail/PendingThreadChat";
import { useNewThreadSurfaceOptions } from "@/views/new-chat/useNewThreadSurfaceOptions";
import { useOpenThreadInLayout } from "@/views/thread-detail/useOpenThreadInLayout";

async function preparePendingPluginChat(
  queryClient: QueryClient,
  threadId: string,
): Promise<void> {
  await Promise.all([
    prefetchThreadOpen(queryClient, threadId, true),
    LazyThreadDetailView.preload(),
  ]);

  if (
    queryClient.getQueryState(threadDetailBootstrapQueryKey(threadId))
      ?.status !== "success" ||
    queryClient.getQueryState(threadTimelineQueryKey(threadId))?.status !==
      "success"
  ) {
    throw new Error("The new chat could not load yet.");
  }
}

function submitPendingPluginChat({
  pendingChat,
  request,
  queryClient,
  openThread,
  sendMessage,
}: {
  pendingChat: ExperimentalNewThreadPendingChat;
  request: NewThreadComposerSubmission;
  queryClient: QueryClient;
  openThread: ReturnType<typeof useOpenThreadInLayout>;
  sendMessage: ReturnType<typeof useSendThreadMessage>;
}): Promise<void> {
  const onDurablyStaged = takeNewChatStagedCallback(request);

  const requestWithExplicitProvider: NewThreadComposerSubmission = {
    ...request,
    executionInputSources: {
      ...request.executionInputSources,
      providerId: "explicit",
    },
  };

  const pending = createPendingChat({
    request: requestWithExplicitProvider,
    ...(onDurablyStaged === undefined ? {} : { onDurablyStaged }),
    queueOwner: queryClient,
    create: async (preparedRequest) => {
      const {
        sectionId: _sectionId,
        pinned: _pinned,
        originKind: _originKind,
        sourceThreadId: _sourceThreadId,
        pluginSubmission: _pluginSubmission,
        ...pluginRequest
      } = preparedRequest;

      beginCreateThreadTransaction({ queryClient });

      const thread = await pendingChat.spawn(
        pluginRequest satisfies NewThreadRequest,
      );

      if (thread.queuedMessageCount > 0) {
        void prefetchThreadQueuedMessages({
          queryClient,
          threadId: thread.id,
          load: (signal) =>
            sdk.threads.queuedMessages.list({
              threadId: thread.id,
              signal,
            }),
        });
      }

      applyCreateThreadResult({
        queryClient,
        request: preparedRequest,
        thread,
      });

      return thread;
    },
    send: sendMessage.mutateAsync,
    renderer: PendingThreadChat,
    prepare: (threadId) => preparePendingPluginChat(queryClient, threadId),
  });

  startTypeAheadCapture();
  pendingChat.onOpen?.();
  openThread({ projectId: request.projectId, threadId: pending.id }, "replace");

  return pending.completion.then(
    () => undefined,
    (error: unknown) => {
      movePendingChatDraft(request.projectId, pending.id, {
        kind: "new-thread",
      });
      pendingChat.onError?.(error);
      throw error;
    },
  );
}

export function PluginNewThreadComposer(props: PluginComposerProps) {
  const {
    defaultProjectId,
    defaultProviderId,
    defaultModel,
    defaultReasoningLevel,
    defaultServiceTier,
    defaultPermissionMode,
    defaultEnvironment,
    initialPrompt,
    placeholder,
    layout = "contained",
    experimental_selectionLayout: selectionLayout,
    focusRequest,
    className,
    draftKey,
  } = props;

  const pluginId = useContext(PluginContext);
  const captureShortcut = useComposerShortcutCapture();
  const queryClient = useQueryClient();
  const openThread = useOpenThreadInLayout();
  const sendMessage = useSendThreadMessage();

  const [pickedProjectId, setPickedProjectId] = useState<string | null>(
    defaultProjectId ?? null,
  );

  const [seededDefaultProjectId, setSeededDefaultProjectId] =
    useState(defaultProjectId);

  if (seededDefaultProjectId !== defaultProjectId) {
    setSeededDefaultProjectId(defaultProjectId);
    setPickedProjectId(defaultProjectId ?? null);
  }

  const seed: NewThreadComposerSeed = {
    providerId: defaultProviderId,
    model: defaultModel,
    reasoningLevel: defaultReasoningLevel,
    serviceTier: defaultServiceTier,
    permissionMode: defaultPermissionMode,
    environment: defaultEnvironment,
    initialPrompt,
  };

  const composerKey = draftKey ?? pluginId ?? "default";
  const pendingChat = props.experimental_pendingChat;
  let handleSubmit: (request: NewThreadComposerSubmission) => Promise<void>;

  if (pendingChat !== undefined) {
    handleSubmit = (request: NewThreadComposerSubmission) =>
      submitPendingPluginChat({
        pendingChat,
        request,
        queryClient,
        openThread,
        sendMessage,
      });
  } else {
    const onSubmit = props.onSubmit;

    handleSubmit = async (request: NewThreadComposerSubmission) => {
      const {
        capturedUploads: _uploads,
        prepareInput,
        sendReservation: _reservation,
        expectedPluginWait: _expectedWait,
        ...fields
      } = request;

      const input =
        prepareInput === undefined ? fields.input : await prepareInput();

      await onSubmit({
        ...fields,
        input,
        executionInputSources: {
          ...request.executionInputSources,
          providerId: "explicit",
        },
      });
    };
  }

  return (
    <NewThreadComposer
      projectId={pickedProjectId}
      onProjectChange={setPickedProjectId}
      draftStorage={{ kind: "plugin-new-thread", key: composerKey }}
      failedDraftRestoreScope={
        pendingChat !== undefined ? { kind: "new-thread" } : undefined
      }
      selectionScope="component-local"
      seed={seed}
      resetKey={defaultProjectId ?? null}
      focusRequest={focusRequest}
      onSubmit={handleSubmit}
    >
      {(composer) => (
        <PluginComposerSurface
          composer={composer}
          layout={layout}
          selectionLayout={selectionLayout}
          placeholder={placeholder}
          className={className}
          onKeyDownCapture={captureShortcut}
        />
      )}
    </NewThreadComposer>
  );
}

/**
 * The plugin composer's surface, with the same provider CLI gate, project
 * creation and machine setup as the New chat launcher. Files dropped anywhere
 * on it attach to its prompt box, as they do anywhere in a chat.
 */
function PluginComposerSurface({
  composer,
  layout,
  selectionLayout,
  placeholder,
  className,
  onKeyDownCapture,
}: {
  composer: NewThreadComposerState;
  layout: NonNullable<PluginComposerProps["layout"]>;
  selectionLayout: PluginComposerProps["experimental_selectionLayout"];
  placeholder: string | undefined;
  className: string | undefined;
  onKeyDownCapture: KeyboardEventHandler<HTMLElement>;
}) {
  const { dialog, ...surfaceOptions } = useNewThreadSurfaceOptions(composer, {
    ownsProject: true,
  });

  return (
    <>
      <div
        {...chatFileDropSurfaceProps}
        onKeyDownCapture={onKeyDownCapture}
        className={cn(
          layout === "contained"
            ? "flex h-full min-h-0 flex-col justify-end"
            : "flex flex-col",
          className,
        )}
      >
        {composer.renderPromptBox({
          ...surfaceOptions,
          placeholder,
          allowNoProject: true,
          mentionMenuPlacement: layout === "contained" ? "top" : "bottom",
          selectionLayout,
        })}
      </div>
      {dialog}
    </>
  );
}
