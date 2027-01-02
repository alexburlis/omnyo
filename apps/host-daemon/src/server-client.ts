import pRetry, { AbortError } from "p-retry";
import { z } from "zod";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  MACHINE_ROUTE_PROBE,
  SERVER_MOVED_ERROR_CODE,
  serverMovedErrorDetailsSchema,
  hostDaemonEventBatchResponseSchema,
  hostDaemonInteractiveInterruptResponseSchema,
  hostDaemonInteractiveRequestResponseSchema,
  hostDaemonSessionOpenResponseSchema,
  hostDaemonSkillTreeSchema,
  hostDaemonToolCallResponseSchema,
  type HostDaemonInteractiveInterruptResponse,
  type HostDaemonInteractiveRequestResponse,
  type HostDaemonActiveThread,
  type HostDaemonOpenThreadWork,
  type HostDaemonEventBatchRequest,
  groupHostDaemonEvents,
  type HostDaemonInteractiveInterruptRequest,
  type HostDaemonInteractiveRequest,
  type HostDaemonLoadedEnvironment,
  type HostDaemonProjectAttachmentContentQuery,
  type HostDaemonSessionOpenRequest,
  type HostDaemonIsolationReport,
  type HostDaemonSessionOpenResponse,
  type HostDaemonToolCallRequest,
  type HostDaemonToolCallResponse,
  type HostDaemonSkillTree,
} from "@omnyo/host-daemon-contract";
import { HOST_ARTIFACT_MAX_BYTES } from "@omnyo/host-daemon-contract/protocol";
import {
  YIELD_UNTIL_TOOL_NAME,
  type PendingInteractionCreate,
  type ToolCallRequest,
} from "@omnyo/domain";
import { MachineRoutes } from "./machine-routes.js";
import {
  LAN_CAPABILITY,
  LAN_SESSION_HEADER,
  type LanEndpoint,
} from "@omnyo/process-utils/lan-route";
import type { HostDaemonLogger } from "./logger.js";
import type { EventPostBatch, EventPostResult } from "./event-sink.js";
import { runtimeErrorLogFields } from "./error-utils.js";
import {
  managedCommandBootId,
  resolveHostPlatform,
  supportsManagedCommands,
} from "./host-platform.js";
import type {
  FetchedProjectAttachment,
  FetchProjectAttachmentArgs,
} from "./project-attachments.js";

interface JsonRecord {
  readonly [key: string]: unknown;
}

const serverMovedResponseDetailsSchema = z.object({
  serverUrl: serverMovedErrorDetailsSchema.shape.serverUrl,
  toHostName: serverMovedErrorDetailsSchema.shape.toHostName,
  movedAt: serverMovedErrorDetailsSchema.shape.movedAt,
  headers: z.record(z.string(), z.string()).optional(),
});

export type ServerMovedResponseDetails = z.infer<
  typeof serverMovedResponseDetailsSchema
>;

interface ApiErrorResponseBody {
  code: string;
  message: string;
  protocolUpdateRetryRequested: boolean;
  retryable?: boolean;
  serverMoved: ServerMovedResponseDetails | null;
}

interface ServerResponseErrorArgs {
  action: string;
  bodyMessage: string | null;
  code: string | null;
  protocolUpdateRetryRequested?: boolean;
  retryable: boolean;
  serverMoved?: ServerMovedResponseDetails | null;
  status: number;
  statusText: string;
}

export class ServerResponseError extends Error {
  readonly action: string;
  readonly bodyMessage: string | null;
  readonly code: string | null;
  readonly protocolUpdateRetryRequested: boolean;
  readonly retryable: boolean;
  readonly serverMoved: ServerMovedResponseDetails | null;
  readonly status: number;
  readonly statusText: string;

  constructor(args: ServerResponseErrorArgs) {
    const detail = args.bodyMessage ? ` - ${args.bodyMessage}` : "";
    super(
      `Failed to ${args.action}: ${args.status} ${args.statusText}${detail}`,
    );
    this.name = "ServerResponseError";
    this.action = args.action;
    this.bodyMessage = args.bodyMessage;
    this.code = args.code;
    this.protocolUpdateRetryRequested =
      args.protocolUpdateRetryRequested ?? false;
    this.retryable = args.retryable;
    this.serverMoved = args.serverMoved ?? null;
    this.status = args.status;
    this.statusText = args.statusText;
  }
}

function isJsonRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toJsonRecord(value: unknown): JsonRecord | null {
  return isJsonRecord(value) ? value : null;
}

function parseApiErrorResponseBody(text: string): ApiErrorResponseBody | null {
  if (text.trim() === "") {
    return null;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }

  const record = toJsonRecord(parsed);

  if (
    !record ||
    typeof record.code !== "string" ||
    typeof record.message !== "string"
  ) {
    return null;
  }

  const details = toJsonRecord(record.details);
  const protocolUpdateRetryRequested = details?.retryUpdate === true;

  const serverMoved =
    record.code === SERVER_MOVED_ERROR_CODE
      ? (serverMovedResponseDetailsSchema.safeParse(details).data ?? null)
      : null;

  if (typeof record.retryable === "boolean") {
    return {
      code: record.code,
      message: record.message,
      protocolUpdateRetryRequested,
      retryable: record.retryable,
      serverMoved,
    };
  }

  return {
    code: record.code,
    message: record.message,
    protocolUpdateRetryRequested,
    serverMoved,
  };
}

async function readApiErrorResponseBody(
  response: Response,
): Promise<ApiErrorResponseBody | null> {
  try {
    return parseApiErrorResponseBody(await response.text());
  } catch {
    return null;
  }
}

function defaultRetryableForStatus(status: number): boolean {
  return status < 400 || status >= 500;
}

function toRetryControlError(error: ServerResponseError): Error {
  return error.retryable ? error : new AbortError(error);
}

export type FetchFn = (
  ...args: Parameters<typeof fetch>
) => ReturnType<typeof fetch>;

interface CreateServerClientOptions {
  routes?: MachineRoutes;
  isolationReport?: () => HostDaemonIsolationReport | undefined;
  serverUrl: string;
  hostKey: string;
  logger: HostDaemonLogger;
  serverHeaders?: Record<string, string>;
  getSessionId: () => string;
  fetchFn?: FetchFn;
  runtimeUpdate?: () => {
    runtimeVersion: string | null;
    automaticUpdates: boolean;
  };
}

export interface CallToolOptions {
  eventsThrough: number;
  daemonInstanceId?: string;
  catalogRevision?: string;
  signal?: AbortSignal;
}

interface OpenSessionArgs {
  hostId: string;
  hostName: string;
  dataDir: string;
  instanceId: string;
  localApiPort: number | null;
  activeThreads: HostDaemonActiveThread[] | Promise<HostDaemonActiveThread[]>;
  openThreadWork: HostDaemonOpenThreadWork[];
  undeliveredEventThreadIds: string[];
  loadedEnvironments:
    | HostDaemonLoadedEnvironment[]
    | Promise<HostDaemonLoadedEnvironment[]>;
}

export interface ServerClient {
  acceptsManagedCommandExits?: () => boolean;
  readonly routes?: MachineRoutes;
  openSession(args: OpenSessionArgs): Promise<HostDaemonSessionOpenResponse>;
  fetchProjectAttachment(
    args: FetchProjectAttachmentArgs,
  ): Promise<FetchedProjectAttachment>;
  fetchSkillTree(treeHash: string): Promise<HostDaemonSkillTree>;
  fetchPluginHostArtifact(args: {
    pluginId: string;
    digest: string;
    expectedByteLength: number;
  }): Promise<Uint8Array>;
  postEvents(
    batch: EventPostBatch,
    signal?: AbortSignal,
  ): Promise<EventPostResult>;
  callTool(
    request: ToolCallRequest,
    options: CallToolOptions,
  ): Promise<HostDaemonToolCallResponse>;
  registerInteractiveRequest(
    request: PendingInteractionCreate,
    eventsThrough: number,
  ): Promise<HostDaemonInteractiveRequestResponse>;
  interruptInteractiveRequests(
    args: {
      providerId: string;
      reason: string;
      threadIds: readonly string[];
      requests?: HostDaemonInteractiveInterruptRequest["requests"];
    },
    signal?: AbortSignal,
  ): Promise<HostDaemonInteractiveInterruptResponse>;
}

const INTERACTIVE_REQUEST_REGISTRATION_RETRIES = 5;

export function usesSecureInternalFetchTransport(serverUrl: string): boolean {
  let parsed: URL;

  try {
    parsed = new URL(serverUrl);
  } catch {
    return false;
  }

  if (parsed.protocol === "https:") {
    return true;
  }

  return (
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "localhost" ||
    parsed.hostname === "::1"
  );
}

function parseContentLength(value: string | null): number | null {
  if (!value) {
    return null;
  }

  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return null;
  }

  return parsed;
}

function validateProjectAttachmentPartialByteLength(
  args: FetchProjectAttachmentArgs,
  byteLength: number,
): void {
  if (
    args.expectedSizeBytes !== undefined &&
    byteLength > args.expectedSizeBytes
  ) {
    throw new Error(
      `Project attachment size mismatch: expected ${args.expectedSizeBytes} bytes, received more than ${args.expectedSizeBytes}`,
    );
  }

  if (byteLength > args.maxBytes) {
    throw new Error(
      `Project attachment exceeds ${args.maxBytes} byte limit: received ${byteLength}`,
    );
  }
}

function validateProjectAttachmentFinalByteLength(
  args: FetchProjectAttachmentArgs,
  byteLength: number,
): void {
  if (
    args.expectedSizeBytes !== undefined &&
    byteLength !== args.expectedSizeBytes
  ) {
    throw new Error(
      `Project attachment size mismatch: expected ${args.expectedSizeBytes} bytes, received ${byteLength}`,
    );
  }

  validateProjectAttachmentPartialByteLength(args, byteLength);
}

async function readProjectAttachmentBytes(
  response: Response,
  args: FetchProjectAttachmentArgs,
): Promise<Uint8Array> {
  if (!response.body) {
    validateProjectAttachmentFinalByteLength(args, 0);

    return new Uint8Array();
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const result = await reader.read();

    if (result.done) {
      break;
    }

    totalBytes += result.value.byteLength;
    validateProjectAttachmentPartialByteLength(args, totalBytes);
    chunks.push(result.value);
  }

  validateProjectAttachmentFinalByteLength(args, totalBytes);
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

function validateHostArtifactPartialByteLength(
  expectedByteLength: number,
  byteLength: number,
  maxBytes: number,
): void {
  if (byteLength > maxBytes) {
    throw new Error(`Host artifact exceeds the ${maxBytes} byte limit`);
  }

  if (byteLength > expectedByteLength) {
    throw new Error(
      `Host artifact length mismatch: expected ${expectedByteLength}, received more than ${expectedByteLength}`,
    );
  }
}

function assertHostArtifactContentLength(
  response: Response,
  expectedByteLength: number,
): void {
  const contentLength = parseContentLength(
    response.headers.get("content-length"),
  );

  if (contentLength === null) {
    return;
  }

  if (contentLength > HOST_ARTIFACT_MAX_BYTES) {
    throw new Error(
      `Host artifact exceeds the ${HOST_ARTIFACT_MAX_BYTES} byte limit`,
    );
  }

  if (contentLength !== expectedByteLength) {
    throw new Error(
      `Host artifact length mismatch: expected ${expectedByteLength}, received ${contentLength}`,
    );
  }
}

export async function readHostArtifactBytes(
  response: Response,
  expectedByteLength: number,
  maxBytes = HOST_ARTIFACT_MAX_BYTES,
): Promise<Uint8Array> {
  if (!response.body) {
    throw new Error(
      `Host artifact length mismatch: expected ${expectedByteLength}, received 0`,
    );
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const result = await reader.read();

      if (result.done) break;
      totalBytes += result.value.byteLength;
      validateHostArtifactPartialByteLength(
        expectedByteLength,
        totalBytes,
        maxBytes,
      );
      chunks.push(result.value);
    }
  } catch (error) {
    await reader.cancel(error).catch(() => undefined);
    throw error;
  }

  if (totalBytes !== expectedByteLength) {
    throw new Error(
      `Host artifact length mismatch: expected ${expectedByteLength}, received ${totalBytes}`,
    );
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

const OPTIONAL_SESSION_OPEN_FIELDS = [
  "openThreadWork",
  "contentSearchVersion",
  "supportsCatalogRevision",
  "supportsAntigravityLogin",
  "supportsForcedUpdateStop",
  "supportsManagedCommands",
  "managedCommandBootId",
] as const;

type OptionalSessionOpenField = (typeof OPTIONAL_SESSION_OPEN_FIELDS)[number];

function isOptionalSessionOpenField(
  key: string | undefined,
): key is OptionalSessionOpenField {
  return OPTIONAL_SESSION_OPEN_FIELDS.some((field) => field === key);
}

function readUnsupportedOptionalSessionOpenFields(
  error: ServerResponseError,
): OptionalSessionOpenField[] {
  if (
    error.status !== 400 ||
    error.code !== "invalid_request" ||
    error.bodyMessage === null
  ) {
    return [];
  }

  const keyList = /^Unrecognized keys?: (.+)$/.exec(error.bodyMessage)?.[1];

  if (keyList === undefined) {
    return [];
  }

  const keys = [...keyList.matchAll(/"([^"]+)"/g)].map((match) => match[1]);

  return keys.length > 0 && keys.every(isOptionalSessionOpenField) ? keys : [];
}

export function createServerClient(
  options: CreateServerClientOptions,
): ServerClient {
  const send = options.fetchFn ?? fetch;
  let acceptsManagedCommandExits = false;
  let bootId: Promise<string | undefined> | undefined;
  const routes = options.routes ?? new MachineRoutes();

  async function fetchFn(url: string, init: RequestInit): Promise<Response> {
    const direct = routes.direct;

    if (!direct) return send(url, init);

    const destination = new URL(url);
    destination.hostname = direct.target.hostname;
    destination.port = direct.target.port;

    try {
      return await send(destination.toString(), {
        ...init,
        headers: {
          ...direct.serverHeaders,
          "content-type": "application/json",
        },
        redirect: "error",
      });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      direct.failed();

      if (init.method !== "GET") throw error;

      return send(url, init);
    }
  }

  function requireSessionId(): string {
    const sessionId = options.getSessionId();

    if (!sessionId) {
      throw new Error("Server session is not open");
    }

    return sessionId;
  }

  function headers(): Record<string, string> {
    return {
      authorization: `Bearer ${options.hostKey}`,
      "content-type": "application/json",
      ...options.serverHeaders,
    };
  }

  function buildInternalUrl(
    pathname: string,
    query?: Record<string, string | undefined>,
  ): string {
    const url = new URL(`/internal${pathname}`, options.serverUrl);

    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) {
          url.searchParams.set(key, value);
        }
      }
    }

    return url.toString();
  }

  async function createResponseError(
    action: string,
    response: Response,
  ): Promise<ServerResponseError> {
    const body = await readApiErrorResponseBody(response);

    return new ServerResponseError({
      action,
      bodyMessage: body?.message ?? null,
      code: body?.code ?? null,
      protocolUpdateRetryRequested: body?.protocolUpdateRetryRequested ?? false,
      retryable: body?.retryable ?? defaultRetryableForStatus(response.status),
      serverMoved: body?.serverMoved ?? null,
      status: response.status,
      statusText: response.statusText,
    });
  }

  return {
    routes,
    acceptsManagedCommandExits: () => acceptsManagedCommandExits,
    async openSession(
      args: OpenSessionArgs,
    ): Promise<HostDaemonSessionOpenResponse> {
      const probe = routes.beginSession(options, send);
      const generation = routes.sessionGeneration;

      const lan =
        usesSecureInternalFetchTransport(options.serverUrl) &&
        process.env.OMNYO_DISABLE_LAN !== "1";

      const managed = supportsManagedCommands();

      if (managed)
        bootId ??= managedCommandBootId().catch(() => {
          options.logger.warn(
            {},
            "Boot identity unavailable. Managed commands require exit confirmation across host restarts.",
          );

          return undefined;
        });

      const payload: HostDaemonSessionOpenRequest = {
        ...(options.isolationReport?.() === undefined
          ? {}
          : { isolationReport: options.isolationReport?.() }),
        hostId: args.hostId,
        instanceId: args.instanceId,
        hostName: args.hostName,
        hasMachineCredential: Boolean(
          options.serverHeaders?.["x-omnyo-connect-machine"]?.trim(),
        ),
        platform: resolveHostPlatform(),
        dataDir: args.dataDir,
        localApiPort: args.localApiPort,
        protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
        activeThreads: await args.activeThreads,
        contentSearchVersion: 1,
        supportsCatalogRevision: true,
        supportsAntigravityLogin: true,
        supportsForcedUpdateStop: true,
        ...(managed
          ? {
              supportsManagedCommands: true,
              managedCommandBootId: await bootId,
            }
          : {}),
        openThreadWork: args.openThreadWork,
        undeliveredEventThreadIds: args.undeliveredEventThreadIds,
        loadedEnvironments: await args.loadedEnvironments,
        ...(options.runtimeUpdate?.() ?? {
          runtimeVersion: null,
          automaticUpdates: false,
        }),
      };

      const postSessionOpen = (body: HostDaemonSessionOpenRequest) =>
        send(buildInternalUrl("/session/open"), {
          method: "POST",
          ...(probe ? { redirect: "error" } : {}),
          headers: {
            ...headers(),
            ...(probe ? { [MACHINE_ROUTE_PROBE]: "1" } : {}),
            ...(lan
              ? {
                  [LAN_CAPABILITY]: "1",
                  ...(process.platform === "darwin"
                    ? { "x-omnyo-managed-files": "1" }
                    : {}),
                }
              : {}),
          },
          body: JSON.stringify(body),
        });

      let accepted = managed;
      let response = await postSessionOpen(payload);

      if (response.status !== 201) {
        const error = await createResponseError("open session", response);

        const unsupportedFields =
          readUnsupportedOptionalSessionOpenFields(error);

        if (unsupportedFields.length === 0) {
          throw error;
        }

        options.logger.warn(
          {
            detail: error.bodyMessage,
            status: error.status,
            unsupportedFields,
          },
          "Server predates optional session-open fields; opening the session without them",
        );

        const supportedPayload = { ...payload };

        for (const field of unsupportedFields) {
          supportedPayload[field] = undefined;

          if (field === "supportsManagedCommands") accepted = false;
        }

        response = await postSessionOpen(supportedPayload);

        if (response.status !== 201) {
          throw await createResponseError("open session", response);
        }
      }

      const session = hostDaemonSessionOpenResponseSchema.parse(
        await response.json(),
      );

      acceptsManagedCommandExits = accepted;

      await probe?.(response.headers);

      if (lan && response.headers.get(LAN_CAPABILITY) === "1") {
        routes.enableLan(generation, {
          sessionId: session.sessionId,
          hostKey: options.hostKey,
          offer: async () => {
            const result = await send(buildInternalUrl("/session/lan"), {
              method: "GET",
              redirect: "error",
              signal: AbortSignal.timeout(2000),
              headers: {
                ...headers(),
                [LAN_SESSION_HEADER]: session.sessionId,
              },
            });

            if (!result.ok) {
              await result.body?.cancel();

              return null;
            }

            return (await result.json()) as LanEndpoint | null;
          },
        });
      }

      return session;
    },

    async fetchProjectAttachment(
      args: FetchProjectAttachmentArgs,
    ): Promise<FetchedProjectAttachment> {
      if (!usesSecureInternalFetchTransport(options.serverUrl)) {
        throw new AbortError(
          `Refusing to fetch project attachment over insecure server URL: ${options.serverUrl}`,
        );
      }

      const query: HostDaemonProjectAttachmentContentQuery = {
        sessionId: requireSessionId(),
        threadId: args.threadId,
        projectId: args.projectId,
        path: args.path,
      };

      const response = await fetchFn(
        buildInternalUrl("/session/project-attachment-content", query),
        {
          method: "GET",
          headers: headers(),
        },
      );

      if (!response.ok) {
        throw await createResponseError("fetch project attachment", response);
      }

      const contentLength = parseContentLength(
        response.headers.get("content-length"),
      );

      if (contentLength !== null) {
        validateProjectAttachmentFinalByteLength(args, contentLength);
      }

      const bytes = await readProjectAttachmentBytes(response, args);
      const ticket = response.headers.get("x-omnyo-image-ticket");

      return {
        bytes,
        ...(ticket && /^[a-f0-9]{32}$/u.test(ticket)
          ? { imageTicket: ticket }
          : {}),
      };
    },

    async fetchSkillTree(treeHash: string): Promise<HostDaemonSkillTree> {
      const response = await fetchFn(
        buildInternalUrl(`/skills/tree/${encodeURIComponent(treeHash)}`),
        { method: "GET", headers: headers() },
      );

      if (!response.ok) {
        throw await createResponseError("fetch skill tree", response);
      }

      return hostDaemonSkillTreeSchema.parse(await response.json());
    },

    async fetchPluginHostArtifact(args): Promise<Uint8Array> {
      if (args.expectedByteLength > HOST_ARTIFACT_MAX_BYTES) {
        throw new Error(
          `Host artifact exceeds the ${HOST_ARTIFACT_MAX_BYTES} byte limit`,
        );
      }

      const response = await fetchFn(
        buildInternalUrl(
          `/plugins/${encodeURIComponent(args.pluginId)}/host/${encodeURIComponent(args.digest)}`,
        ),
        { method: "GET", headers: headers() },
      );

      if (!response.ok) {
        throw await createResponseError("fetch plugin host artifact", response);
      }

      assertHostArtifactContentLength(response, args.expectedByteLength);

      return readHostArtifactBytes(response, args.expectedByteLength);
    },

    async postEvents(
      batch: EventPostBatch,
      signal?: AbortSignal,
    ): Promise<EventPostResult> {
      const payload: HostDaemonEventBatchRequest = {
        sessionId: requireSessionId(),
        eventGroups: groupHostDaemonEvents(batch.events),
        firstEventIndex: batch.firstEventIndex,
        ...(batch.sourceInstanceId === undefined
          ? {}
          : { sourceInstanceId: batch.sourceInstanceId }),
      };

      const response = await fetchFn(buildInternalUrl("/session/events"), {
        signal:
          signal === undefined
            ? AbortSignal.timeout(30_000)
            : AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        method: "POST",
        headers: headers(),
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw await createResponseError("post events", response);
      }

      const json = await response.json();
      const parsed = hostDaemonEventBatchResponseSchema.parse(json);
      const serverTiming = response.headers.get("Server-Timing");

      return {
        acceptedEvents: parsed.acceptedEvents,
        rejectedEvents: parsed.rejectedEvents,
        ...(serverTiming === null ? {} : { serverTiming }),
        ...(parsed.duplicateEvents === undefined
          ? {}
          : { duplicateEvents: parsed.duplicateEvents }),
      };
    },

    async callTool(
      request: ToolCallRequest,
      callOptions: CallToolOptions,
    ): Promise<HostDaemonToolCallResponse> {
      const catalogRevision =
        request.catalogRevision ?? callOptions.catalogRevision;

      const payload: HostDaemonToolCallRequest = {
        threadId: request.threadId,
        providerThreadId: request.providerThreadId,
        turnId: request.turnId,
        callId: request.callId,
        tool: request.tool,
        ...(catalogRevision !== undefined ? { catalogRevision } : {}),
        ...(request.tool === YIELD_UNTIL_TOOL_NAME
          ? {
              yieldOrigin: request.yieldOrigin,
              daemonInstanceId: callOptions.daemonInstanceId,
            }
          : {}),
        ...(request.arguments !== undefined
          ? { arguments: request.arguments }
          : {}),
        sessionId: requireSessionId(),
        eventsThrough: callOptions.eventsThrough,
      };

      const response = await fetchFn(buildInternalUrl("/session/tool-call"), {
        signal: callOptions.signal,
        method: "POST",
        headers: headers(),
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw await createResponseError("call tool", response);
      }

      return hostDaemonToolCallResponseSchema.parse(await response.json());
    },

    async registerInteractiveRequest(
      request: PendingInteractionCreate,
      eventsThrough: number,
    ): Promise<HostDaemonInteractiveRequestResponse> {
      return pRetry(
        async () => {
          const payload: HostDaemonInteractiveRequest = {
            sessionId: requireSessionId(),
            interaction: request,
            eventsThrough,
          };

          const response = await fetchFn(
            buildInternalUrl("/session/interactive-request"),
            {
              method: "POST",
              headers: headers(),
              body: JSON.stringify(payload),
            },
          );

          if (!response.ok) {
            throw toRetryControlError(
              await createResponseError(
                "register interactive request",
                response,
              ),
            );
          }

          return hostDaemonInteractiveRequestResponseSchema.parse(
            await response.json(),
          );
        },
        {
          retries: INTERACTIVE_REQUEST_REGISTRATION_RETRIES,
          minTimeout: 100,
          maxTimeout: 2_000,
          randomize: true,
          onFailedAttempt(context): void {
            options.logger.warn(
              {
                attempt: context.attemptNumber,
                retriesLeft: context.retriesLeft,
                ...runtimeErrorLogFields(context),
              },
              "interactive request registration failed, retrying",
            );
          },
        },
      );
    },

    async interruptInteractiveRequests(
      args,
      signal,
    ): Promise<HostDaemonInteractiveInterruptResponse> {
      const payload: HostDaemonInteractiveInterruptRequest = {
        sessionId: requireSessionId(),
        providerId: args.providerId,
        threadIds: [...args.threadIds],
        reason: args.reason,
        ...(args.requests === undefined ? {} : { requests: args.requests }),
      };

      const response = await fetchFn(
        buildInternalUrl("/session/interactive-request/interrupt"),
        {
          signal:
            signal === undefined
              ? AbortSignal.timeout(30_000)
              : AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
          method: "POST",
          headers: headers(),
          body: JSON.stringify(payload),
        },
      );

      if (!response.ok) {
        throw await createResponseError(
          "interrupt interactive requests",
          response,
        );
      }

      return hostDaemonInteractiveInterruptResponseSchema.parse(
        await response.json(),
      );
    },
  };
}
