import type { ThreadAttachmentsResponse } from "../api/thread-attachments.js";
import { continueThreadInOwnChatRequestSchema } from "../thread-continue.js";
import { z } from "zod";
import {
  publishThreadWorkSchema,
  type PendingInteraction,
  type ResolvedThreadExecutionOptions,
  type ChatRequestResponse,
  type ThreadAttentionResult,
  type ThreadAttentionSnapshot,
  type ThreadEventRow,
  type ThreadQueuedMessage,
  type ThreadWorkSummary,
} from "@omnyo/domain";
import {
  binaryResponse,
  defineRoute,
  deleteRoute,
  getRoute,
  jsonRequest,
  jsonResponse,
  optionalQueryRequest,
  patchRoute,
  postRoute,
  queryRequest,
} from "@omnyo/host-daemon-contract/hono-typed-routes";
import {
  attentionCommandSchema,
  linkedAnswerCommandSchema,
  type LinkedAnswerResult,
  chatRequestCommandSchema,
} from "../api/thread-attention.js";
import {
  createThreadGroupRequestSchema,
  deleteThreadGroupRequestSchema,
  threadGroupListQuerySchema,
  updateThreadGroupRequestSchema,
  type CreateThreadGroupResponse,
  type ThreadGroupMutationResponse,
  type ThreadGroupResponse,
} from "../api/thread-groups.js";
import {
  updateThreadTabsRequestSchema,
  type ThreadTabsWireResponse,
} from "../api/thread-tabs.js";
import { fileThumbnailQuerySchema } from "../api-types.js";
import {
  archiveReadyThreadRequestSchema,
  importNativeThreadRequestSchema,
  nativeSessionClaimsQuerySchema,
  threadContinueQuerySchema,
  threadCheckoutRecoveryRequestSchema,
  type ThreadCheckoutRecoveryResponse,
  type ImportNativeThreadAlreadyClaimedResponse,
  type ImportNativeThreadImportedResponse,
  type NativeSessionClaimsResponse,
} from "../api/threads.js";
import {
  commandProofLookupRequestSchema,
  createQueuedMessageRequestSchema,
  createThreadRequestSchema,
  createThreadSectionRequestSchema,
  deleteThreadRequestSchema,
  deleteThreadSectionRequestSchema,
  editMessageRequestSchema,
  forkThreadRequestSchema,
  pluginThreadMetadataListRequestSchema,
  promptHistoryQuerySchema,
  reorderPinnedThreadRequestSchema,
  reorderQueuedMessageRequestSchema,
  reorderShelvedThreadRequestSchema,
  resolvePendingInteractionRequestSchema,
  resolveThreadMentionsRequestSchema,
  respondPluginInteractionRequestSchema,
  retryTurnRequestSchema,
  sendMessageRequestSchema,
  sendQueuedMessageRequestSchema,
  setQueuedMessageGroupBoundaryRequestSchema,
  submitRequestSchema,
  threadAncestorsListRequestSchema,
  threadConversationOutlineQuerySchema,
  threadConversationQuerySchema,
  threadCountQuerySchema,
  threadDescendantsListRequestSchema,
  threadEventWaitQuerySchema,
  threadStatusWaitQuerySchema,
  threadEventsQuerySchema,
  threadGetQuerySchema,
  threadHostFileQuerySchema,
  threadListQuerySchema,
  threadMessageQuerySchema,
  threadOpenRequestSchema,
  threadPaneActionRequestSchema,
  threadPluginMetadataQuerySchema,
  threadSearchQuerySchema,
  idleMoveRequestSchema,
  type IdleMoveResult,
  type IdleMoveListing,
  type ThreadMachineMove,
  threadStartMachineRequestSchema,
  threadStartMachinesQuerySchema,
  threadStorageFilesQuerySchema,
  threadStoragePathsQuerySchema,
  threadTimelineQuerySchema,
  timelineTurnSummaryDetailsQuerySchema,
  updateQueuedMessageRequestSchema,
  updateThreadAutoCompactionRequestSchema,
  updateThreadPluginMetadataRequestSchema,
  updateThreadRequestSchema,
  updateThreadSectionRequestSchema,
  type CommandProofLookupResponse,
  type EditMessageResponse,
  type PluginThreadMetadataListResponse,
  type PromptHistoryResponse,
  type QueuedMessageEditHoldResponse,
  type ResolveThreadMentionsResponse,
  type RetryTurnResponse,
  type SendMessageResponse,
  type SendQueuedMessageResponse,
  type SubmissionContract,
  type SubmissionReceipt,
  type ThreadAncestorsListResponse,
  type ThreadArchiveAllResponse,
  type ThreadAutoCompactionSettingResponse,
  type ThreadChildSummaryResponse,
  type ThreadContextResponse,
  type ThreadContinuationsResponse,
  type ThreadContinueAllResponse,
  type ThreadContinueResponse,
  type ThreadContinueState,
  type ThreadConversationOutlineResponse,
  type ThreadConversationResponse,
  type ThreadCountResponse,
  type ThreadDescendantsListResponse,
  type ThreadListResponse,
  type ThreadMessageResponse,
  type ThreadOpenResponse,
  type ThreadPaneActionResponse,
  type ThreadPendingInteractionsResponse,
  type ThreadPluginMetadataResponse,
  type ThreadQueuedMessageListResponse,
  type ThreadResponse,
  type ThreadRunningResponse,
  type ThreadSearchResponse,
  type ThreadSectionMutationResponse,
  type ThreadSectionResponse,
  type ThreadStartMachineResponse,
  type ThreadStartMachinesResponse,
  type ThreadStorageFileListResponse,
  type ThreadStorageLocationResponse,
  type ThreadStoragePathListResponse,
  type ThreadTimelineResponse,
  type ThreadWithIncludesResponse,
  type TimelineTurnSummaryDetailsResponse,
  type UpdateThreadResponse,
} from "../api-types.js";
import type { ApiError } from "../errors.js";

export const attentionRoutes = {
  chatRequests: postRoute(
    "/threads/:id/chat-requests",
    jsonRequest(chatRequestCommandSchema),
    jsonResponse<ChatRequestResponse>(),
  ),
  thread: getRoute(
    "/threads/:id/attention",
    jsonResponse<ThreadAttentionSnapshot>(),
  ),
  snapshot: getRoute(
    "/thread-attention",
    jsonResponse<ThreadAttentionSnapshot>(),
  ),
  answerLinked: postRoute(
    "/threads/:id/attention/linked-answer",
    jsonRequest(linkedAnswerCommandSchema),
    jsonResponse<LinkedAnswerResult>(),
  ),
  command: postRoute(
    "/threads/:id/attention",
    jsonRequest(attentionCommandSchema),
    jsonResponse<ThreadAttentionResult>(),
  ),
  adopt: postRoute(
    "/thread-attention/adopt",
    jsonRequest(z.object({ pluginId: z.enum(["decisions", "needs-you"]) })),
    jsonResponse<{ imported: boolean }>(),
  ),
};

export const threadSectionsRoutes = {
  list: getRoute("/thread-sections", jsonResponse<ThreadSectionResponse[]>()),
  create: postRoute(
    "/thread-sections",
    jsonRequest(createThreadSectionRequestSchema),
    [
      jsonResponse<ThreadSectionResponse>({ status: 201 }),
      jsonResponse<ApiError>({ status: 409 }),
    ],
  ),
  update: patchRoute(
    "/thread-sections",
    jsonRequest(updateThreadSectionRequestSchema),
    [
      jsonResponse<ThreadSectionMutationResponse>(),
      jsonResponse<ApiError>({ status: 404 }),
      jsonResponse<ApiError>({ status: 409 }),
    ],
  ),
  delete: deleteRoute(
    "/thread-sections",
    jsonRequest(deleteThreadSectionRequestSchema),
    [
      jsonResponse<ThreadSectionMutationResponse>(),
      jsonResponse<ApiError>({ status: 404 }),
    ],
  ),
};

export const threadGroupsRoutes = {
  list: getRoute(
    "/thread-groups",
    queryRequest(threadGroupListQuerySchema),
    jsonResponse<ThreadGroupResponse[]>(),
  ),
  create: postRoute(
    "/thread-groups",
    jsonRequest(createThreadGroupRequestSchema),
    [
      jsonResponse<CreateThreadGroupResponse>({ status: 201 }),
      jsonResponse<ApiError>({ status: 404 }),
    ],
  ),
  update: patchRoute(
    "/thread-groups",
    jsonRequest(updateThreadGroupRequestSchema),
    [
      jsonResponse<ThreadGroupMutationResponse>(),
      jsonResponse<ApiError>({ status: 404 }),
    ],
  ),
  delete: deleteRoute(
    "/thread-groups",
    jsonRequest(deleteThreadGroupRequestSchema),
    [
      jsonResponse<ThreadGroupMutationResponse>(),
      jsonResponse<ApiError>({ status: 404 }),
    ],
  ),
};

export const threadsRoutes = {
  continueInOwnChat: postRoute(
    "/threads/:id/continue-in-my-own-chat",
    jsonRequest(continueThreadInOwnChatRequestSchema),
    jsonResponse<ThreadResponse>({ status: 201 }),
  ),
  list: getRoute(
    "/threads",
    optionalQueryRequest(threadListQuerySchema),
    jsonResponse<ThreadListResponse>(),
  ),
  count: getRoute(
    "/threads/count",
    optionalQueryRequest(threadCountQuerySchema),
    jsonResponse<ThreadCountResponse>(),
  ),
  running: getRoute("/threads/running", jsonResponse<ThreadRunningResponse>()),
  search: getRoute(
    "/threads/search",
    queryRequest(threadSearchQuerySchema),
    jsonResponse<ThreadSearchResponse>(),
  ),
  resolveMentions: postRoute(
    "/threads/resolve-mentions",
    jsonRequest(resolveThreadMentionsRequestSchema),
    jsonResponse<ResolveThreadMentionsResponse>(),
  ),
  create: postRoute(
    "/threads",
    jsonRequest(createThreadRequestSchema),
    jsonResponse<ThreadResponse>({ status: 201 }),
  ),
  fork: postRoute(
    "/threads/fork",
    jsonRequest(forkThreadRequestSchema),
    jsonResponse<ThreadResponse>({ status: 201 }),
  ),
  importNative: postRoute(
    "/threads/import",
    jsonRequest(importNativeThreadRequestSchema),
    [
      jsonResponse<ImportNativeThreadImportedResponse>({ status: 201 }),
      jsonResponse<ImportNativeThreadAlreadyClaimedResponse>(),
    ],
  ),
  nativeSessions: getRoute(
    "/threads/native-sessions",
    queryRequest(nativeSessionClaimsQuerySchema),
    jsonResponse<NativeSessionClaimsResponse>(),
  ),
  get: getRoute(
    "/threads/:id",
    optionalQueryRequest(threadGetQuerySchema),
    jsonResponse<ThreadResponse | ThreadWithIncludesResponse>(),
  ),
  update: patchRoute(
    "/threads/:id",
    jsonRequest(updateThreadRequestSchema),
    jsonResponse<UpdateThreadResponse>(),
  ),
  ancestors: postRoute(
    "/threads/ancestors",
    jsonRequest(threadAncestorsListRequestSchema),
    jsonResponse<ThreadAncestorsListResponse>(),
  ),
  descendants: postRoute(
    "/threads/descendants",
    jsonRequest(threadDescendantsListRequestSchema),
    jsonResponse<ThreadDescendantsListResponse>(),
  ),
  work: getRoute("/threads/:id/work", jsonResponse<ThreadWorkSummary>()),
  publishWork: postRoute(
    "/threads/:id/work",
    jsonRequest(publishThreadWorkSchema),
    jsonResponse<ThreadWorkSummary>(),
  ),
  archiveReady: postRoute(
    "/threads/:id/archive-ready",
    jsonRequest(archiveReadyThreadRequestSchema),
    jsonResponse<ThreadArchiveAllResponse>(),
  ),
  pluginMetadata: {
    list: postRoute(
      "/threads/plugin-metadata",
      jsonRequest(pluginThreadMetadataListRequestSchema),
      jsonResponse<PluginThreadMetadataListResponse>(),
    ),
    get: getRoute(
      "/threads/:id/plugin-metadata",
      queryRequest(threadPluginMetadataQuerySchema),
      jsonResponse<ThreadPluginMetadataResponse>(),
    ),
    update: patchRoute(
      "/threads/:id/plugin-metadata",
      jsonRequest(updateThreadPluginMetadataRequestSchema),
      jsonResponse<ThreadPluginMetadataResponse>(),
    ),
  },
  delete: deleteRoute(
    "/threads/:id",
    jsonRequest(deleteThreadRequestSchema),
    jsonResponse<{ ok: true }>(),
  ),
  childSummary: getRoute(
    "/threads/:id/child-summary",
    jsonResponse<ThreadChildSummaryResponse>(),
  ),
  send: postRoute(
    "/threads/:id/send",
    jsonRequest(sendMessageRequestSchema),
    jsonResponse<SendMessageResponse>(),
  ),
  editMessage: postRoute(
    "/threads/:id/edit-message",
    jsonRequest(editMessageRequestSchema),
    jsonResponse<EditMessageResponse>(),
  ),
  retry: postRoute(
    "/threads/:id/retry",
    jsonRequest(retryTurnRequestSchema),
    jsonResponse<RetryTurnResponse>(),
  ),
  recoverCheckout: postRoute(
    "/threads/:id/recover-checkout",
    jsonRequest(threadCheckoutRecoveryRequestSchema),
    jsonResponse<ThreadCheckoutRecoveryResponse>(),
  ),
  continuationState: getRoute(
    "/threads/:id/continue",
    jsonResponse<ThreadContinueState>(),
  ),
  continue: postRoute(
    "/threads/:id/continue",
    optionalQueryRequest(threadContinueQuerySchema),
    jsonResponse<ThreadContinueResponse>(),
  ),
  continuations: getRoute(
    "/threads/continuations/eligible",
    jsonResponse<ThreadContinuationsResponse>(),
  ),
  continueAll: postRoute(
    "/threads/continue-all",
    jsonResponse<ThreadContinueAllResponse>(),
  ),
  queuedMessages: getRoute(
    "/threads/:id/queued-messages",
    jsonResponse<ThreadQueuedMessageListResponse>(),
  ),
  submissionContract: getRoute(
    "/submissions/contract",
    optionalQueryRequest(z.object({ review: z.literal("1").optional() })),
    jsonResponse<SubmissionContract>(),
  ),
  submit: postRoute(
    "/submissions",
    jsonRequest(submitRequestSchema),
    jsonResponse<SubmissionReceipt>(),
  ),
  createQueuedMessage: postRoute(
    "/threads/:id/queued-messages",
    jsonRequest(createQueuedMessageRequestSchema),
    jsonResponse<ThreadQueuedMessage>({ status: 201 }),
  ),
  updateQueuedMessage: patchRoute(
    "/threads/:id/queued-messages/:queuedMessageId",
    jsonRequest(updateQueuedMessageRequestSchema),
    jsonResponse<ThreadQueuedMessage>(),
  ),
  sendQueuedMessage: postRoute(
    "/threads/:id/queued-messages/:queuedMessageId/send",
    jsonRequest(sendQueuedMessageRequestSchema),
    jsonResponse<SendQueuedMessageResponse>(),
  ),
  holdQueuedMessageForEdit: postRoute(
    "/threads/:id/queued-messages/:queuedMessageId/edit-hold",
    jsonResponse<QueuedMessageEditHoldResponse>(),
  ),
  releaseQueuedMessageEditHold: deleteRoute(
    "/threads/:id/queued-messages/:queuedMessageId/edit-hold",
    jsonResponse<{ ok: true }>(),
  ),
  reorderQueuedMessage: patchRoute(
    "/threads/:id/queued-messages/:queuedMessageId/order",
    jsonRequest(reorderQueuedMessageRequestSchema),
    jsonResponse<ThreadQueuedMessageListResponse>(),
  ),
  setQueuedMessageGroupBoundary: patchRoute(
    "/threads/:id/queued-messages/group-boundary",
    jsonRequest(setQueuedMessageGroupBoundaryRequestSchema),
    jsonResponse<ThreadQueuedMessageListResponse>(),
  ),
  promptHistory: getRoute(
    "/threads/:id/prompt-history",
    optionalQueryRequest(promptHistoryQuerySchema),
    jsonResponse<PromptHistoryResponse>(),
  ),
  deleteQueuedMessage: deleteRoute(
    "/threads/:id/queued-messages/:queuedMessageId",
    jsonResponse<{ ok: true }>(),
  ),
  restoreQueuedMessage: postRoute(
    "/threads/:id/queued-messages/:queuedMessageId/restore",
    jsonResponse<ThreadQueuedMessage>(),
  ),
  stop: postRoute("/threads/:id/stop", jsonResponse<{ ok: true }>()),
  compact: postRoute("/threads/:id/compact", jsonResponse<{ ok: true }>()),
  clearContext: postRoute(
    "/threads/:id/context/clear",
    jsonResponse<{ ok: true }>(),
  ),
  updateAutoCompaction: defineRoute({
    path: "/threads/:id/auto-compaction",
    method: "put",
    request: jsonRequest(updateThreadAutoCompactionRequestSchema),
    response: jsonResponse<ThreadAutoCompactionSettingResponse>(),
  }),
  cancelPlan: postRoute(
    "/threads/:id/plan/cancel",
    jsonResponse<{ ok: true }>(),
  ),
  clearGoal: postRoute("/threads/:id/goal/clear", jsonResponse<{ ok: true }>()),
  open: postRoute(
    "/threads/:id/open",
    jsonRequest(threadOpenRequestSchema),
    jsonResponse<ThreadOpenResponse>(),
  ),
  paneAction: postRoute(
    "/threads/:id/pane-action",
    jsonRequest(threadPaneActionRequestSchema),
    jsonResponse<ThreadPaneActionResponse>(),
  ),
  tabs: getRoute("/threads/:id/tabs", jsonResponse<ThreadTabsWireResponse>()),
  updateTabs: defineRoute({
    path: "/threads/:id/tabs",
    method: "put",
    request: jsonRequest(updateThreadTabsRequestSchema),
    response: [
      jsonResponse<ThreadTabsWireResponse>(),
      jsonResponse<ApiError>({ status: 409 }),
    ],
  }),
  pin: postRoute("/threads/:id/pin", jsonResponse<ThreadResponse>()),
  unpin: postRoute("/threads/:id/unpin", jsonResponse<ThreadResponse>()),
  pinOrder: patchRoute(
    "/threads/:id/pin-order",
    jsonRequest(reorderPinnedThreadRequestSchema),
    jsonResponse<ThreadListResponse>(),
  ),
  shelve: postRoute("/threads/:id/shelve", jsonResponse<ThreadResponse>()),
  shelfOrder: patchRoute(
    "/threads/:id/shelf-order",
    jsonRequest(reorderShelvedThreadRequestSchema),
    jsonResponse<ThreadListResponse>(),
  ),
  unshelve: postRoute("/threads/:id/unshelve", jsonResponse<ThreadResponse>()),
  interactions: getRoute(
    "/threads/:id/interactions",
    jsonResponse<ThreadPendingInteractionsResponse>(),
  ),
  interaction: getRoute(
    "/threads/:id/interactions/:interactionId",
    jsonResponse<PendingInteraction>(),
  ),
  resolveInteraction: postRoute(
    "/threads/:id/interactions/:interactionId/resolve",
    jsonRequest(resolvePendingInteractionRequestSchema),
    jsonResponse<PendingInteraction>(),
  ),
  respondToInteraction: postRoute(
    "/threads/:id/interactions/:interactionId/respond",
    jsonRequest(respondPluginInteractionRequestSchema),
    jsonResponse<PendingInteraction>(),
  ),
  cancelInteraction: postRoute(
    "/threads/:id/interactions/:interactionId/cancel",
    jsonResponse<PendingInteraction>(),
  ),
  archiveAll: postRoute(
    "/threads/:id/archive-all",
    jsonResponse<ThreadArchiveAllResponse>(),
  ),
  unarchive: postRoute("/threads/:id/unarchive", jsonResponse<{ ok: true }>()),
  restoreEnvironment: postRoute(
    "/threads/:id/restore-environment",
    jsonResponse<ThreadResponse>(),
  ),
  machineMoves: getRoute(
    "/threads/:id/machine-moves",
    jsonResponse<ThreadMachineMove[]>(),
  ),
  idleMachines: getRoute(
    "/threads/:id/idle-machines",
    jsonResponse<IdleMoveListing | null>(),
  ),
  idleMove: postRoute(
    "/threads/:id/idle-move",
    jsonRequest(idleMoveRequestSchema),
    jsonResponse<IdleMoveResult>(),
  ),
  startMachines: getRoute(
    "/threads/:id/start-machines",
    queryRequest(threadStartMachinesQuerySchema),
    jsonResponse<ThreadStartMachinesResponse>(),
  ),
  startMachine: postRoute(
    "/threads/:id/start-machine",
    jsonRequest(threadStartMachineRequestSchema),
    jsonResponse<ThreadStartMachineResponse>(),
  ),
  read: postRoute("/threads/:id/read", jsonResponse<ThreadResponse>()),
  unread: postRoute("/threads/:id/unread", jsonResponse<ThreadResponse>()),
  timeline: getRoute(
    "/threads/:id/timeline",
    optionalQueryRequest(threadTimelineQuerySchema),
    jsonResponse<ThreadTimelineResponse>(),
  ),
  context: getRoute(
    "/threads/:id/context",
    jsonResponse<ThreadContextResponse>(),
  ),
  conversation: getRoute(
    "/threads/:id/conversation",
    optionalQueryRequest(threadConversationQuerySchema),
    jsonResponse<ThreadConversationResponse>(),
  ),
  conversationOutline: getRoute(
    "/threads/:id/conversation-outline",
    queryRequest(threadConversationOutlineQuerySchema),
    jsonResponse<ThreadConversationOutlineResponse>(),
  ),
  timelineTurnSummaryDetails: getRoute(
    "/threads/:id/timeline/turn-summary-details",
    queryRequest(timelineTurnSummaryDetailsQuerySchema),
    jsonResponse<TimelineTurnSummaryDetailsResponse>(),
  ),
  output: getRoute(
    "/threads/:id/output",
    optionalQueryRequest(
      z.object({ includeTurnRequestSequence: z.literal("1").optional() }),
    ),
    jsonResponse<{
      output: string | null;
      turnRequestSequence?: number | null;
    }>(),
  ),
  releaseWorkspace: postRoute(
    "/threads/:id/release-workspace",
    jsonRequest(
      z
        .object({
          environmentId: z.string().min(1),
          turnRequestSequence: z
            .number()
            .int()
            .positive()
            .max(Number.MAX_SAFE_INTEGER),
        })
        .strict(),
    ),
    jsonResponse<"released" | "already-released" | "busy" | "stale">(),
  ),
  commandProofs: postRoute(
    "/threads/:id/command-proofs",
    jsonRequest(commandProofLookupRequestSchema),
    jsonResponse<CommandProofLookupResponse>(),
  ),
  events: getRoute(
    "/threads/:id/events",
    optionalQueryRequest(threadEventsQuerySchema),
    jsonResponse<ThreadEventRow[]>(),
  ),
  message: getRoute(
    "/threads/:id/messages/:seq",
    optionalQueryRequest(threadMessageQuerySchema),
    jsonResponse<ThreadMessageResponse>(),
  ),
  eventWait: getRoute(
    "/threads/:id/events/wait",
    queryRequest(threadEventWaitQuerySchema),
    jsonResponse<ThreadEventRow | null>(),
  ),
  /**
   * Long-polls for a change that can end a status wait: answers with the
   * thread as soon as its status is not `notStatus` or its queued messages
   * change, and with 204 when `waitMs` (at most 60000) passes first.
   */
  statusWait: getRoute(
    "/threads/:id/status/wait",
    queryRequest(threadStatusWaitQuerySchema),
    jsonResponse<ThreadResponse | null>(),
  ),
  defaultExecutionOptions: getRoute(
    "/threads/:id/default-execution-options",
    jsonResponse<ResolvedThreadExecutionOptions | null>(),
  ),
  storageFiles: getRoute(
    "/threads/:id/thread-storage/files",
    optionalQueryRequest(threadStorageFilesQuerySchema),
    jsonResponse<ThreadStorageFileListResponse>(),
  ),
  storageLocation: getRoute(
    "/threads/:id/thread-storage/location",
    jsonResponse<ThreadStorageLocationResponse>(),
  ),
  attachments: getRoute(
    "/threads/:id/attachments",
    jsonResponse<ThreadAttachmentsResponse>(),
  ),
  storageFile: getRoute(
    "/threads/:id/thread-storage/files/:filePath{.+}",
    optionalQueryRequest(fileThumbnailQuerySchema),
    binaryResponse<Uint8Array>(),
  ),
  hostFile: getRoute(
    "/threads/:id/host-files/:filePath{.+}",
    optionalQueryRequest(threadHostFileQuerySchema),
    binaryResponse<Uint8Array>(),
  ),
  storagePaths: getRoute(
    "/threads/:id/thread-storage/paths",
    queryRequest(threadStoragePathsQuerySchema),
    jsonResponse<ThreadStoragePathListResponse>(),
  ),
};
