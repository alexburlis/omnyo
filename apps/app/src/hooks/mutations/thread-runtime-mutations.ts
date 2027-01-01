import { promptInputToDraft } from "@omnyo/client-core";
import { composerDraftFromPromptDraft } from "@/lib/plugin-composer-handle";
import { notifyComposerSubmitted } from "@/lib/composer-submissions";
import {
  reserveComposerSend,
  type ComposerSendSlot,
} from "@/lib/composer-send-queue";
import { useCallback, useMemo } from "react";
import {
  useMutation,
  useQueryClient,
  type MutationOptions,
  type QueryClient,
} from "@tanstack/react-query";
import {
  CLIENT_TURN_REQUEST_ID_ALPHABET,
  CLIENT_TURN_REQUEST_ID_SUFFIX_LENGTH,
  formatClientTurnRequestIdSuffix,
  type ClientTurnRequestId,
  type PromptInput,
  type ThreadQueuedMessage,
} from "@omnyo/domain";
import { customAlphabet } from "nanoid";
import type {
  CreateQueuedMessageRequest,
  CreateThreadRequest,
  SendQueuedMessageMode,
  SendQueuedMessageRequest,
  SendQueuedMessageResponse,
  ThreadQueuedMessageListResponse,
  ThreadResponse,
  UpdateQueuedMessageRequest,
} from "@omnyo/server-contract";
import type { AppCreateThreadRequest } from "@omnyo/client-core";
import {
  createThreadThroughOutbox,
  type NewChatOutboxContext,
} from "@/lib/send-outbox/send-outbox";
import type { OmnyoSdkAreas } from "@omnyo/sdk";
import { isQueuedMessageNotFoundError } from "@/lib/http-error";
import type { OptimisticVoiceMeta } from "@/lib/voice-transcription-store";
import { sdk } from "@/lib/sdk";
import { wsManager } from "@/lib/ws";
import type { QueuedMessageReorderRequest } from "@/lib/queued-message-reorder";
import type {
  EditMessageMutationRequest,
  SendThreadMessageMutationRequest,
} from "./mutation-request-types";
import {
  applyCreateThreadResult,
  applyEditMessageResult,
  applyPreparedCreateQueuedMessageInput,
  applyPreparedSendThreadMessageInput,
  applyQueuedMessageCreateResult,
  applyQueuedMessageDeleteResult,
  applyQueuedMessageRestoreResult,
  applyQueuedMessagesResult,
  applyQueuedMessageSendResult,
  applyQueuedMessageUpdateResult,
  applySendThreadMessageSuccess,
  applyThreadGoalClearResult,
  applyThreadPlanCancellationResult,
  beginCreateQueuedMessageTransaction,
  beginCreateThreadTransaction,
  beginEditMessageTransaction,
  beginRemoveQueuedMessageTransaction,
  beginReorderQueuedMessageTransaction,
  beginRestoreQueuedMessageTransaction,
  beginSetQueuedMessageGroupBoundaryTransaction,
  beginSendQueuedMessageTransaction,
  beginSendThreadMessageTransaction,
  beginStopThreadTransaction,
  beginThreadBannerCancellationTransaction,
  beginUpdateQueuedMessageTransaction,
  prefetchThreadQueuedMessages,
  rollbackCreateQueuedMessageTransaction,
  rollbackEditMessageTransaction,
  rollbackRemoveQueuedMessageTransaction,
  settleQueuedMessageAlreadySent,
  rollbackReorderQueuedMessageTransaction,
  rollbackRestoreQueuedMessageTransaction,
  rollbackSendThreadMessageTransaction,
  rollbackStopThreadTransaction,
  rollbackThreadBannerCancellationTransaction,
  rollbackUpdateQueuedMessageTransaction,
  settleStopThreadTransaction,
  type CreateQueuedMessageTransaction,
  type EditMessageTransaction,
  type RemoveQueuedMessageTransaction,
  type ReorderQueuedMessageTransaction,
  type RestoreQueuedMessageTransaction,
  type SendThreadMessageTransaction,
  type StopThreadTransaction,
  type ThreadBannerCancellationTransaction,
  type UpdateQueuedMessageTransaction,
} from "../cache-owners/thread-runtime-cache-owner";
import { expectedChatEnvironment } from "../cache-owners/thread-state-cache-owner";
import { resolvePendingProjectId } from "../cache-owners/project-cache-owner";
import {
  invalidateThreadBannerQueries,
  invalidateThreadHistoryRewriteQueries,
  invalidateThreadQueuedMessageSendQueries,
} from "../cache-owners/mutation-cache-effects";

const composerTransports = new WeakMap<object, ComposerSendSlot>();

const createComposerRequestSuffix = customAlphabet(
  CLIENT_TURN_REQUEST_ID_ALPHABET,
  CLIENT_TURN_REQUEST_ID_SUFFIX_LENGTH,
);

const composerInputPreparations = new WeakMap<
  object,
  () => Promise<PromptInput[]>
>();

const composerSendTransactions = new WeakMap<
  object,
  SendThreadMessageTransaction
>();

const composerQueueTransactions = new WeakMap<
  object,
  CreateQueuedMessageTransaction
>();

function prepareComposerSend<T extends { id: string }>(
  queryClient: object,
  variables: T,
  reservation?: ComposerSendSlot,
  prepareInput?: () => Promise<PromptInput[]>,
): T {
  const request =
    "input" in variables && Array.isArray(variables.input)
      ? ({ ...variables, input: variables.input.slice() } as T)
      : ({ ...variables } as T);

  composerTransports.set(
    request,
    reservation ?? reserveComposerSend(queryClient, request.id),
  );

  if (prepareInput) composerInputPreparations.set(request, prepareInput);

  return request;
}

function runComposerSend<T>(
  request: object,
  send: (preparedInput?: PromptInput[]) => Promise<T>,
  onPreparedInput?: (input: PromptInput[]) => void,
): Promise<T> {
  const transport = composerTransports.get(request);

  if (transport === undefined)
    throw new Error("The message has no transport reservation.");

  const prepareInput = composerInputPreparations.get(request);
  composerInputPreparations.delete(request);

  return transport.run(() =>
    prepareInput
      ? prepareInput().then((prepared) => {
          onPreparedInput?.(prepared);

          return send(prepared);
        })
      : send(),
  );
}

function prepareComposerTurnSend<
  T extends { id: string; requestId?: ClientTurnRequestId },
>(
  queryClient: object,
  variables: T,
  reservation?: ComposerSendSlot,
  prepareInput?: () => Promise<PromptInput[]>,
): T & { requestId: ClientTurnRequestId } {
  return prepareComposerSend(
    queryClient,
    {
      ...variables,
      requestId:
        variables.requestId ??
        formatClientTurnRequestIdSuffix({
          suffix: createComposerRequestSuffix(),
        }),
    },
    reservation,
    prepareInput,
  );
}

function cleanupComposerTransport(variables: object): void {
  composerTransports.get(variables)?.cancel();
  composerTransports.delete(variables);
  composerInputPreparations.delete(variables);
  composerSendTransactions.delete(variables);
  composerQueueTransactions.delete(variables);
}

function prepareComposerTurnSendFromRequest<
  T extends {
    id: string;
    requestId?: ClientTurnRequestId;
    sendReservation?: ComposerSendSlot;
    prepareInput?: () => Promise<PromptInput[]>;
  },
>(queryClient: QueryClient, { sendReservation, prepareInput, ...request }: T) {
  return prepareComposerTurnSend(
    queryClient,
    request,
    sendReservation,
    prepareInput,
  );
}

function prepareComposerSendFromRequest<
  T extends {
    id: string;
    sendReservation?: ComposerSendSlot;
    prepareInput?: () => Promise<PromptInput[]>;
  },
>(queryClient: QueryClient, { sendReservation, prepareInput, ...request }: T) {
  return prepareComposerSend(
    queryClient,
    request,
    sendReservation,
    prepareInput,
  );
}

function usePreparedComposerMutation<
  TData,
  TVariables extends { id: string },
  TPreparedVariables extends { id: string },
  TContext,
>(
  createOptions: (
    queryClient: QueryClient,
  ) => MutationOptions<TData, Error, TPreparedVariables, TContext>,
  prepare: (
    queryClient: QueryClient,
    variables: TVariables,
  ) => TPreparedVariables,
) {
  const queryClient = useQueryClient();
  const mutation = useMutation(createOptions(queryClient));
  const sendAsync = mutation.mutateAsync;
  const send = mutation.mutate;

  const mutateAsync = useCallback(
    (variables: TVariables, options?: Parameters<typeof sendAsync>[1]) =>
      sendAsync(prepare(queryClient, variables), options),
    [prepare, queryClient, sendAsync],
  );

  const mutate = useCallback(
    (variables: TVariables, options?: Parameters<typeof send>[1]) =>
      send(prepare(queryClient, variables), options),
    [prepare, queryClient, send],
  );

  const reserve = useCallback(
    (threadId: string) => reserveComposerSend(queryClient, threadId),
    [queryClient],
  );

  return { ...mutation, mutate, mutateAsync, reserve };
}

interface CreateThreadQueuedMessageMutationRequest extends CreateQueuedMessageRequest {
  id: string;
  sendReservation?: ComposerSendSlot;
  prepareInput?: () => Promise<PromptInput[]>;
  pendingVoice?: OptimisticVoiceMeta;
}

interface EditThreadMessageMutationRequest extends EditMessageMutationRequest {
  messageId: string;
}

interface UpdateThreadQueuedMessageMutationRequest extends UpdateQueuedMessageRequest {
  id: string;
  queuedMessageId: string;
}

interface SendThreadQueuedMessageMutationRequest extends SendQueuedMessageRequest {
  id: string;
  mode: SendQueuedMessageMode;
  queuedMessageId: string;
}

interface DeleteThreadQueuedMessageMutationRequest {
  id: string;
  queuedMessageId: string;
}

interface RestoreThreadQueuedMessageMutationRequest extends DeleteThreadQueuedMessageMutationRequest {
  optimisticIndex?: number;
  optimisticMessage?: ThreadQueuedMessage;
}

interface ReorderThreadQueuedMessageMutationRequest extends QueuedMessageReorderRequest {
  id: string;
}

interface SetThreadQueuedMessageGroupBoundaryMutationRequest {
  expectedGroupedPrefixQueuedMessageIds: string[];
  groupBoundaryQueuedMessageId: string;
  id: string;
}

async function deleteThreadQueuedMessageOrConfirmMissing({
  id,
  queuedMessageId,
}: DeleteThreadQueuedMessageMutationRequest): Promise<"deleted" | "missing"> {
  try {
    await sdk.threads.queuedMessages.delete({ threadId: id, queuedMessageId });

    return "deleted";
  } catch (error) {
    if (isQueuedMessageNotFoundError(error)) {
      return "missing";
    }

    throw error;
  }
}

export function applyCreatedThread({
  queryClient,
  request,
  thread,
}: {
  queryClient: QueryClient;
  request: AppCreateThreadRequest;
  thread: ThreadResponse;
}): Promise<void> {
  applyCreateThreadResult({ queryClient, request, thread });

  if (thread.queuedMessageCount > 0) {
    return prefetchThreadQueuedMessages({
      queryClient,
      threadId: thread.id,
      load: (signal) =>
        sdk.threads.queuedMessages.list({
          threadId: thread.id,
          signal,
        }),
    });
  }

  return Promise.resolve();
}

export function useCreateThread(options?: { showErrorToast?: boolean }) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["createThread"],
    meta: {
      errorMessage: "Failed to create thread.",
      lifecycleOperation: "create_thread",
      ...(options?.showErrorToast === false ? { showErrorToast: false } : {}),
    },
    mutationFn: async ({
      outbox,
      ...request
    }: AppCreateThreadRequest & { outbox?: NewChatOutboxContext }) => {
      const projectId = await resolvePendingProjectId(request.projectId);

      const thread: CreateThreadRequest = {
        ...request,
        projectId,
        origin: "app",
        originKind: request.originKind ?? null,
        startedOnBehalfOf: request.startedOnBehalfOf ?? null,
      };

      if (
        outbox !== undefined &&
        (thread.originKind === "handoff" ||
          (thread.originKind === null &&
            thread.sourceThreadId === undefined)) &&
        thread.pluginSubmission === undefined
      ) {
        const accepted = await createThreadThroughOutbox({
          onStaged: outbox.onStaged,
          pendingChatId: outbox.pendingChatId,
          thread,
        });

        // INVARIANT: A failed detail read cannot undo a durable send receipt.
        if (accepted !== null)
          return {
            id: accepted.threadId,
            pendingDetails: { ...request, input: accepted.input },
          };
      }

      return sdk.threads.spawn(thread);
    },
    onMutate: () => beginCreateThreadTransaction({ queryClient }),
    onSuccess: (thread, variables) => {
      notifyComposerSubmitted(
        {
          kind: "new-thread",
          projectId: variables.projectId,
        },
        composerDraftFromPromptDraft(promptInputToDraft(variables.input)),
      );

      if (!("pendingDetails" in thread))
        void applyCreatedThread({ queryClient, request: variables, thread });
    },
  });
}

type ThreadSendTransport = OmnyoSdkAreas["threads"]["send"];

type ThreadQueuedMessageCreateTransport =
  OmnyoSdkAreas["threads"]["queuedMessages"]["create"];

type ThreadSendResult = Awaited<ReturnType<ThreadSendTransport>>;

type ThreadMessageSendMutationOptions = MutationOptions<
  ThreadSendResult,
  Error,
  SendThreadMessageMutationRequest,
  SendThreadMessageTransaction
>;

type ThreadQueuedMessageCreateMutationOptions = MutationOptions<
  ThreadQueuedMessage,
  Error,
  CreateThreadQueuedMessageMutationRequest,
  CreateQueuedMessageTransaction
>;

interface ThreadMessageMutationSource<Transport> {
  queryClient: QueryClient;
  transport: Transport;
  notifiesComposer: boolean;
}

function runWithPreparedComposerInput<
  TVariables extends { input: PromptInput[] },
  TResult,
>(
  variables: TVariables,
  buildRequest: (input: PromptInput[]) => Promise<TResult>,
  onPreparedInput?: (input: PromptInput[]) => void,
): Promise<TResult> {
  return runComposerSend(
    variables,
    (preparedInput) => {
      if (preparedInput !== undefined) variables.input = preparedInput;

      return buildRequest(variables.input);
    },
    onPreparedInput,
  );
}

function threadMessageSendMutation({
  notifiesComposer,
  queryClient,
  transport,
}: ThreadMessageMutationSource<ThreadSendTransport>): ThreadMessageSendMutationOptions {
  return {
    meta: {
      errorMessage: "Failed to send message.",
      lifecycleOperation: "send_message",
      showErrorToast: false,
    },
    mutationFn: (variables) => {
      const {
        id,
        input,
        model,
        serviceTier,
        reasoningLevel,
        permissionMode,
        mode,
        sendAt,
        sendNow,
        senderThreadId,
        messageSource,
        pluginSubmission,
        executionInputSources,
        compactFirst,
        requestId,
      } = variables;

      const request = {
        requestId,
        threadId: id,
        ...expectedChatEnvironment(queryClient, id),
        input,
        model,
        serviceTier,
        reasoningLevel,
        permissionMode,
        ...(sendAt === undefined ? {} : { sendAt }),
        ...(sendNow === undefined ? {} : { sendNow }),
        ...(pluginSubmission === undefined ? {} : { pluginSubmission }),
        ...(compactFirst === undefined ? {} : { compactFirst }),
        executionInputSources,
        mode,
        ...(senderThreadId !== undefined ? { senderThreadId } : {}),
        ...(messageSource === undefined ? {} : { messageSource }),
      };

      return runWithPreparedComposerInput(
        variables,
        (resolvedInput) => transport({ ...request, input: resolvedInput }),
        (resolvedInput) => {
          applyPreparedSendThreadMessageInput({
            queryClient,
            threadId: variables.id,
            input: resolvedInput,
            transaction: composerSendTransactions.get(variables),
          });
        },
      );
    },
    onMutate: (variables) => {
      const transaction = beginSendThreadMessageTransaction({
        queryClient,
        request: variables,
      });

      composerSendTransactions.set(variables, transaction);

      return transaction;
    },
    onError: (_error, variables, context) => {
      cleanupComposerTransport(variables);
      rollbackSendThreadMessageTransaction({
        queryClient,
        request: variables,
        transaction: context,
      });
    },
    onSuccess: (data, variables, context) => {
      composerTransports.delete(variables);
      composerSendTransactions.delete(variables);

      if (notifiesComposer)
        notifyComposerSubmitted(
          { kind: "thread", threadId: variables.id },
          composerDraftFromPromptDraft(promptInputToDraft(variables.input)),
        );
      applySendThreadMessageSuccess({
        queryClient,
        realtimeConnected: wsManager.getConnectionState() === "connected",
        request: variables,
        result: data,
        transaction: context,
      });
    },
  };
}

function threadQueuedMessageCreateMutation({
  notifiesComposer,
  queryClient,
  transport,
}: ThreadMessageMutationSource<ThreadQueuedMessageCreateTransport>): ThreadQueuedMessageCreateMutationOptions {
  return {
    meta: {
      errorMessage: "Failed to queue message.",
      lifecycleOperation: "queue_message",
      showErrorToast: false,
    },
    mutationFn: (variables) => {
      const {
        id,
        input,
        model,
        serviceTier,
        reasoningLevel,
        permissionMode,
        senderThreadId,
        messageSource,
        executionInputSources,
      } = variables;

      const request = {
        threadId: id,
        ...expectedChatEnvironment(queryClient, id),
        input,
        model,
        serviceTier,
        reasoningLevel,
        permissionMode,
        executionInputSources,
        ...(senderThreadId !== undefined ? { senderThreadId } : {}),
        ...(messageSource === undefined ? {} : { messageSource }),
      };

      return runWithPreparedComposerInput(
        variables,
        (resolvedInput) => transport({ ...request, input: resolvedInput }),
        (resolvedInput) => {
          applyPreparedCreateQueuedMessageInput({
            queryClient,
            threadId: variables.id,
            input: resolvedInput,
            transaction: composerQueueTransactions.get(variables),
          });
        },
      );
    },
    onMutate: (variables) => {
      const transaction = beginCreateQueuedMessageTransaction({
        queryClient,
        request: variables,
      });

      composerQueueTransactions.set(variables, transaction);

      return transaction;
    },
    onError: (_error, variables, context) => {
      cleanupComposerTransport(variables);
      rollbackCreateQueuedMessageTransaction({
        queryClient,
        request: variables,
        transaction: context,
      });
    },
    onSuccess: (queuedMessage, variables, context) => {
      composerTransports.delete(variables);
      composerQueueTransactions.delete(variables);

      if (notifiesComposer)
        notifyComposerSubmitted(
          { kind: "thread", threadId: variables.id },
          composerDraftFromPromptDraft(promptInputToDraft(variables.input)),
        );
      applyQueuedMessageCreateResult({
        queryClient,
        queuedMessage,
        threadId: variables.id,
        transaction: context,
      });
    },
  };
}

function executeMutation<Data, Variables, Context>(
  queryClient: QueryClient,
  options: MutationOptions<Data, Error, Variables, Context>,
  variables: Variables,
): Promise<Data> {
  return queryClient
    .getMutationCache()
    .build(queryClient, options)
    .execute(variables);
}

export function runThreadMessageSend({
  queryClient,
  request,
  transport,
}: {
  queryClient: QueryClient;
  request: SendThreadMessageMutationRequest;
  transport: ThreadSendTransport;
}): Promise<ThreadSendResult> {
  const { sendReservation, prepareInput, ...variables } = request;

  return executeMutation(
    queryClient,
    threadMessageSendMutation({
      notifiesComposer: false,
      queryClient,
      transport,
    }),
    prepareComposerTurnSend(
      queryClient,
      variables,
      sendReservation,
      prepareInput,
    ),
  );
}

export function runThreadQueuedMessageCreate({
  queryClient,
  request,
  transport,
}: {
  queryClient: QueryClient;
  request: CreateThreadQueuedMessageMutationRequest;
  transport: ThreadQueuedMessageCreateTransport;
}): Promise<ThreadQueuedMessage> {
  const { sendReservation, prepareInput, ...variables } = request;

  return executeMutation(
    queryClient,
    threadQueuedMessageCreateMutation({
      notifiesComposer: false,
      queryClient,
      transport,
    }),
    prepareComposerSend(queryClient, variables, sendReservation, prepareInput),
  );
}

export function useSendThreadMessage() {
  return usePreparedComposerMutation(
    (queryClient) =>
      threadMessageSendMutation({
        notifiesComposer: true,
        queryClient,
        transport: (args) => sdk.threads.send(args),
      }),
    prepareComposerTurnSendFromRequest<SendThreadMessageMutationRequest>,
  );
}

export function useSendThreadMessageActions() {
  const queryClient = useQueryClient();

  const mutateAsync = useCallback(
    (request: SendThreadMessageMutationRequest) => {
      const { sendReservation, prepareInput, ...variables } = request;

      return executeMutation(
        queryClient,
        threadMessageSendMutation({
          notifiesComposer: true,
          queryClient,
          transport: (args) => sdk.threads.send(args),
        }),
        prepareComposerTurnSend(
          queryClient,
          variables,
          sendReservation,
          prepareInput,
        ),
      );
    },
    [queryClient],
  );

  const reserve = useCallback(
    (threadId: string) => reserveComposerSend(queryClient, threadId),
    [queryClient],
  );

  return useMemo(
    () => ({ isPending: false as const, mutateAsync, reserve }),
    [mutateAsync, reserve],
  );
}

export function useEditThreadMessage() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to edit the message.",
      lifecycleOperation: "edit_message",
      showErrorToast: false,
    },
    mutationFn: ({
      id,
      messageId: _messageId,
      ...request
    }: EditThreadMessageMutationRequest) =>
      sdk.threads.editMessage({ threadId: id, ...request }),
    onMutate: (variables): EditMessageTransaction =>
      beginEditMessageTransaction({ queryClient, request: variables }),
    onError: (_error, variables, context) => {
      rollbackEditMessageTransaction({
        queryClient,
        threadId: variables.id,
        transaction: context,
      });
    },
    onSuccess: (_result, variables, context) => {
      applyEditMessageResult({
        queryClient,
        threadId: variables.id,
        transaction: context,
      });

      if (wsManager.getConnectionState() === "connected") {
        return;
      }

      invalidateThreadHistoryRewriteQueries({
        queryClient,
        threadId: variables.id,
      });
    },
  });
}

export function useCreateThreadQueuedMessage() {
  return usePreparedComposerMutation(
    (queryClient) =>
      threadQueuedMessageCreateMutation({
        notifiesComposer: true,
        queryClient,
        transport: (args) => sdk.threads.queuedMessages.create(args),
      }),
    prepareComposerSendFromRequest<CreateThreadQueuedMessageMutationRequest>,
  );
}

export function useUpdateThreadQueuedMessage() {
  const queryClient = useQueryClient();

  return useMutation({
    scope: { id: "thread-queue" },
    meta: {
      errorMessage: "Failed to update queued message.",
      lifecycleOperation: "update_queued_message",
      showErrorToast: false,
    },
    mutationFn: ({
      id,
      ...request
    }: UpdateThreadQueuedMessageMutationRequest): Promise<ThreadQueuedMessage> =>
      sdk.threads.queuedMessages.update({ ...request, threadId: id }),
    onMutate: (variables): UpdateQueuedMessageTransaction =>
      beginUpdateQueuedMessageTransaction({
        queryClient,
        request: variables,
      }),
    onError: (_error, variables, context) => {
      rollbackUpdateQueuedMessageTransaction({
        queryClient,
        request: variables,
        transaction: context,
      });
    },
    onSuccess: (queuedMessage, variables) => {
      applyQueuedMessageUpdateResult({
        queryClient,
        queuedMessage,
        threadId: variables.id,
      });
    },
  });
}

export function useSendThreadQueuedMessage() {
  const { reserve: _reserve, ...mutation } = usePreparedComposerMutation(
    (
      queryClient,
    ): MutationOptions<
      SendQueuedMessageResponse,
      Error,
      SendThreadQueuedMessageMutationRequest & {
        requestId: ClientTurnRequestId;
      },
      RemoveQueuedMessageTransaction
    > => ({
      meta: {
        errorMessage: "Failed to send queued message.",
        lifecycleOperation: "send_queued_message",
        showErrorToast: false,
      },
      mutationFn: (variables) => {
        const { id, mode, queuedMessageId, requestId } = variables;

        return runComposerSend(variables, () =>
          sdk.threads.queuedMessages.send({
            threadId: id,
            queuedMessageId,
            mode,
            requestId,
          }),
        );
      },
      onMutate: (variables) =>
        beginSendQueuedMessageTransaction({
          queryClient,
          request: variables,
        }),
      onError: (error, variables, context) => {
        cleanupComposerTransport(variables);
        rollbackRemoveQueuedMessageTransaction({
          queryClient,
          request: variables,
          transaction: context,
        });

        if (isQueuedMessageNotFoundError(error)) {
          invalidateThreadQueuedMessageSendQueries({
            queryClient,
            threadId: variables.id,
          });
        }
      },
      onSuccess: (data, variables, transaction) => {
        composerTransports.delete(variables);

        if (data.delivery === "already-sent") {
          settleQueuedMessageAlreadySent({
            queryClient,
            request: variables,
            transaction,
          });

          return;
        }

        applyQueuedMessageSendResult({
          queryClient,
          request: variables,
          result: data,
          transaction,
        });
      },
    }),
    prepareComposerTurnSend<SendThreadQueuedMessageMutationRequest>,
  );

  return mutation;
}

export function useReorderThreadQueuedMessage() {
  const queryClient = useQueryClient();

  return useMutation({
    scope: { id: "thread-queue" },
    meta: {
      errorMessage: "Failed to reorder queued message.",
      lifecycleOperation: "reorder_queued_message",
      showErrorToast: false,
    },
    mutationFn: ({
      id,
      nextQueuedMessageId,
      previousQueuedMessageId,
      groupBoundaryQueuedMessageId,
      queuedMessageId,
    }: ReorderThreadQueuedMessageMutationRequest): Promise<ThreadQueuedMessageListResponse> =>
      sdk.threads.queuedMessages.reorder({
        threadId: id,
        queuedMessageId,
        previousQueuedMessageId,
        nextQueuedMessageId,
        groupBoundaryQueuedMessageId,
      }),
    onMutate: (variables): ReorderQueuedMessageTransaction =>
      beginReorderQueuedMessageTransaction({
        queryClient,
        request: variables,
      }),
    onError: (_error, variables, context) => {
      rollbackReorderQueuedMessageTransaction({
        queryClient,
        request: variables,
        transaction: context,
      });
    },
    onSuccess: (queuedMessages, variables) => {
      applyQueuedMessagesResult({
        queryClient,
        queuedMessages,
        request: variables,
      });
    },
  });
}

export function useSetThreadQueuedMessageGroupBoundary() {
  const queryClient = useQueryClient();

  return useMutation({
    scope: { id: "thread-queue" },
    meta: {
      errorMessage: "Failed to group queued messages.",
      lifecycleOperation: "set_queued_message_group_boundary",
      showErrorToast: false,
    },
    mutationFn: ({
      expectedGroupedPrefixQueuedMessageIds,
      groupBoundaryQueuedMessageId,
      id,
    }: SetThreadQueuedMessageGroupBoundaryMutationRequest): Promise<ThreadQueuedMessageListResponse> =>
      sdk.threads.queuedMessages.setGroupBoundary({
        threadId: id,
        expectedGroupedPrefixQueuedMessageIds,
        groupBoundaryQueuedMessageId,
      }),
    onMutate: (variables): ReorderQueuedMessageTransaction =>
      beginSetQueuedMessageGroupBoundaryTransaction({
        queryClient,
        request: variables,
      }),
    onError: (_error, variables, context) => {
      rollbackReorderQueuedMessageTransaction({
        queryClient,
        request: {
          ...variables,
          queuedMessageId: variables.groupBoundaryQueuedMessageId,
          previousQueuedMessageId: null,
          nextQueuedMessageId: null,
        },
        transaction: context,
      });
    },
    onSuccess: (queuedMessages, variables) => {
      applyQueuedMessagesResult({
        queryClient,
        queuedMessages,
        request: variables,
      });
    },
  });
}

export function useDeleteThreadQueuedMessage() {
  const queryClient = useQueryClient();

  return useMutation({
    scope: { id: "thread-queue" },
    meta: {
      errorMessage: "Failed to delete queued message.",
      showErrorToast: false,
    },
    mutationFn: deleteThreadQueuedMessageOrConfirmMissing,
    onMutate: (variables): RemoveQueuedMessageTransaction =>
      beginRemoveQueuedMessageTransaction({
        queryClient,
        request: variables,
      }),
    onError: (_error, variables, context) => {
      rollbackRemoveQueuedMessageTransaction({
        queryClient,
        request: variables,
        transaction: context,
      });
    },
    onSuccess: (_data, variables) => {
      applyQueuedMessageDeleteResult({
        queryClient,
        threadId: variables.id,
      });
    },
  });
}

export function useRestoreThreadQueuedMessage() {
  const queryClient = useQueryClient();

  return useMutation<
    ThreadQueuedMessage,
    Error,
    RestoreThreadQueuedMessageMutationRequest,
    RestoreQueuedMessageTransaction | undefined
  >({
    scope: { id: "thread-queue" },
    meta: {
      errorMessage: "Failed to restore queued message.",
      showErrorToast: false,
    },
    mutationFn: ({
      id,
      queuedMessageId,
    }: RestoreThreadQueuedMessageMutationRequest): Promise<ThreadQueuedMessage> =>
      sdk.threads.queuedMessages.experimental_restore({
        threadId: id,
        queuedMessageId,
      }),
    onMutate: ({ id, optimisticIndex, optimisticMessage, queuedMessageId }) =>
      beginRestoreQueuedMessageTransaction({
        optimisticIndex,
        optimisticMessage,
        queryClient,
        queuedMessageId,
        threadId: id,
      }),
    onError: (_error, variables, transaction) => {
      rollbackRestoreQueuedMessageTransaction({
        queryClient,
        queuedMessageId: variables.queuedMessageId,
        threadId: variables.id,
        transaction,
      });
    },
    onSuccess: (queuedMessage, variables) => {
      applyQueuedMessageRestoreResult({
        queryClient,
        queuedMessage,
        threadId: variables.id,
      });
    },
  });
}

export function useStopThread() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to stop thread.",
      lifecycleOperation: "stop_thread",
    },
    mutationFn: async (threadId: string) => {
      await sdk.threads.stop({ threadId });
    },
    onMutate: (threadId): StopThreadTransaction =>
      beginStopThreadTransaction({
        queryClient,
        threadId,
      }),
    onError: (_error, threadId, context) => {
      rollbackStopThreadTransaction({
        queryClient,
        threadId,
        transaction: context,
      });
    },
    onSettled: (_data, _error, threadId, context) => {
      settleStopThreadTransaction({
        queryClient,
        threadId,
        transaction: context,
      });
    },
  });
}

function useThreadBannerClearMutation(
  kind: "plan" | "goal",
  applyResult: (args: { queryClient: QueryClient; threadId: string }) => void,
  errorMessage: string,
  request: (threadId: string) => Promise<unknown>,
) {
  const queryClient = useQueryClient();

  return useMutation<void, Error, string, ThreadBannerCancellationTransaction>({
    meta: { errorMessage },
    mutationFn: async (threadId: string) => {
      await request(threadId);
    },
    onMutate: (threadId) =>
      beginThreadBannerCancellationTransaction({
        kind,
        queryClient,
        threadId,
      }),
    onError: (_error, _threadId, transaction) => {
      rollbackThreadBannerCancellationTransaction({
        queryClient,
        transaction,
      });
    },
    onSuccess: (_data, threadId) => {
      applyResult({ queryClient, threadId });
      invalidateThreadBannerQueries({ queryClient, threadId });
    },
  });
}

export function useCancelThreadPlan() {
  return useThreadBannerClearMutation(
    "plan",
    applyThreadPlanCancellationResult,
    "Failed to exit Plan mode.",
    (threadId) => sdk.threads.cancelPlan({ threadId }),
  );
}

export function useClearThreadGoal() {
  return useThreadBannerClearMutation(
    "goal",
    applyThreadGoalClearResult,
    "Failed to clear Goal.",
    (threadId) => sdk.threads.clearGoal({ threadId }),
  );
}
