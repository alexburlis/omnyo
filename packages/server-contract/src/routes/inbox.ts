import {
  explicitCancelSchema,
  explicitWaitQuerySchema,
  explicitSubscribeSchema,
  type ExplicitInspection,
  type ExplicitHandle,
  type ExplicitWaitState,
  inboxActRequestSchema,
  inboxEventCheckRequestSchema,
  inboxEventReportRequestSchema,
  inboxFailureAcknowledgeRequestSchema,
  inboxPendingEventsQuerySchema,
  inboxProducerSettleRequestSchema,
  inboxProducerStartRequestSchema,
  inboxRetryDeclineRequestSchema,
  inboxUndoRequestSchema,
  inboxWaitMetRequestSchema,
  inboxWaitRegisterRequestSchema,
  type InboxActResult,
  type InboxEventCheckResponse,
  type InboxEventReportResponse,
  type InboxEventSourcesResponse,
  type InboxFailureAcknowledgeResponse,
  type InboxFailureListResponse,
  type InboxPendingEventsResponse,
  type InboxProducerResponse,
  type InboxRetryDeclineResponse,
  type InboxSnapshot,
  type InboxWaitActionResponse,
  type InboxWaitDetailResponse,
  type InboxWaitListResponse,
  type InboxWaitRegisterResponse,
} from "@omnyo/domain";
import {
  getRoute,
  jsonRequest,
  jsonResponse,
  optionalQueryRequest,
  postRoute,
  queryRequest,
} from "@omnyo/host-daemon-contract/hono-typed-routes";
import {
  queuedMessageListQuerySchema,
  type ThreadQueuedMessageListResponse,
} from "../api-types.js";

export const inboxRoutes = {
  snapshot: getRoute("/inbox", jsonResponse<InboxSnapshot>()),
  act: postRoute(
    "/inbox/act",
    jsonRequest(inboxActRequestSchema),
    jsonResponse<InboxActResult>(),
  ),
  pendingEvents: getRoute(
    "/inbox/events",
    queryRequest(inboxPendingEventsQuerySchema),
    jsonResponse<InboxPendingEventsResponse>(),
  ),
  reportEvent: postRoute(
    "/inbox/events",
    jsonRequest(inboxEventReportRequestSchema),
    jsonResponse<InboxEventReportResponse>(),
  ),
  eventSources: getRoute(
    "/inbox/events/sources",
    jsonResponse<InboxEventSourcesResponse>(),
  ),
  checkEvent: postRoute(
    "/inbox/events/check",
    jsonRequest(inboxEventCheckRequestSchema),
    jsonResponse<InboxEventCheckResponse>(),
  ),
  undo: postRoute(
    "/inbox/undo",
    jsonRequest(inboxUndoRequestSchema),
    jsonResponse<InboxActResult>(),
  ),
  failures: getRoute(
    "/threads/:id/failures",
    jsonResponse<InboxFailureListResponse>(),
  ),
  acknowledgeFailure: postRoute(
    "/threads/:id/failures/:failureId/acknowledge",
    jsonRequest(inboxFailureAcknowledgeRequestSchema),
    jsonResponse<InboxFailureAcknowledgeResponse>(),
  ),
  waits: getRoute("/threads/:id/waits", jsonResponse<InboxWaitListResponse>()),
  explicitCapability: getRoute(
    "/threads/:id/explicit-waits",
    jsonResponse<ExplicitWaitState>(),
  ),
  explicitResults: postRoute(
    "/threads/:id/explicit-waits/results",
    jsonRequest(explicitWaitQuerySchema),
    jsonResponse<ExplicitInspection>(),
  ),
  explicitSubscribe: postRoute(
    "/threads/:id/explicit-waits/subscribe",
    jsonRequest(explicitSubscribeSchema),
    jsonResponse<{ handle: ExplicitHandle }>(),
  ),
  explicitCancel: postRoute(
    "/threads/:id/explicit-waits/:waitId/cancel",
    jsonRequest(explicitCancelSchema),
    jsonResponse<{ cancelled: boolean }>(),
  ),
  registerWait: postRoute(
    "/threads/:id/waits",
    jsonRequest(inboxWaitRegisterRequestSchema),
    jsonResponse<InboxWaitRegisterResponse>(),
  ),
  rearmWait: postRoute(
    "/threads/:id/waits/:waitId/rearm",
    jsonResponse<InboxWaitActionResponse>(),
  ),
  metWait: postRoute(
    "/threads/:id/waits/:waitId/met",
    jsonRequest(inboxWaitMetRequestSchema),
    jsonResponse<InboxWaitActionResponse>(),
  ),
  doneWait: postRoute(
    "/threads/:id/waits/:waitId/done",
    jsonResponse<InboxWaitActionResponse>(),
  ),
  cancelWait: postRoute(
    "/threads/:id/waits/:waitId/cancel",
    jsonResponse<InboxWaitActionResponse>(),
  ),
  wait: getRoute(
    "/threads/:id/waits/:waitId",
    jsonResponse<InboxWaitDetailResponse>(),
  ),
  startProducer: postRoute(
    "/threads/:id/producers",
    jsonRequest(inboxProducerStartRequestSchema),
    jsonResponse<InboxProducerResponse>(),
  ),
  declineRetry: postRoute(
    "/threads/:id/retry/decline",
    jsonRequest(inboxRetryDeclineRequestSchema),
    jsonResponse<InboxRetryDeclineResponse>(),
  ),
  settleProducer: postRoute(
    "/threads/:id/producers/:producerId/settle",
    jsonRequest(inboxProducerSettleRequestSchema),
    jsonResponse<InboxProducerResponse>(),
  ),
};

export const queueRoutes = {
  list: getRoute(
    "/queued-messages",
    optionalQueryRequest(queuedMessageListQuerySchema),
    jsonResponse<ThreadQueuedMessageListResponse>(),
  ),
};
