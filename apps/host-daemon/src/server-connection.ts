import { cancelSessionSearches } from "./command-handlers/content-search-client.js";
import { Buffer } from "node:buffer";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  buildHostDaemonWebSocketAuthorizationHeader,
  buildHostDaemonWebSocketProtocols,
  encodeDaemonWirePayload,
  isDaemonBulkPayload,
  type DaemonWirePayload,
  hostDaemonDaemonWsMessageSchema,
  hostDaemonRpcCommandTypeSchema,
  hostDaemonServerWsMessageSchema,
  type HostDaemonSessionCloseReason,
  type HostDaemonSessionOpenResponse,
  type HostDaemonDaemonWsMessage,
} from "@omnyo/host-daemon-contract";
import { z } from "zod";
import {
  DEFAULT_CONNECTION_TIMEOUT_MS,
  DEFAULT_MAX_RECONNECTION_DELAY,
  DEFAULT_MIN_RECONNECTION_DELAY,
  DEFAULT_RECONNECTION_DELAY_GROW_FACTOR,
  DEFAULT_STARTUP_TIMEOUT_MS,
  OPEN_READY_STATE,
  createDefaultReconnectingWebSocket,
  decodeWebSocketMessageData,
  type CreateReconnectingWebSocket,
  type ReconnectingWebSocketLike,
  type ServerConnectionOptions,
} from "./server-connection-support.js";
import { isLikelySystemSuspensionDelay } from "@omnyo/process-utils";
import { normalizeCaughtError, runtimeErrorLogFields } from "./error-utils.js";
import { ServerResponseError } from "./server-client.js";
import {
  SessionSendQueue,
  sessionSendStreamKey,
} from "./session-send-queue.js";
import { StreamSendWindow } from "./stream-send-window.js";

export type { CreateReconnectingWebSocket } from "./server-connection-support.js";

const invalidHostRpcRequestEnvelopeSchema = z
  .object({
    type: z.literal("host-rpc.request"),
    requestId: z.string().min(1),
    command: z.object({ type: hostDaemonRpcCommandTypeSchema }).passthrough(),
  })
  .passthrough();

export type ServerSessionInvalidationSource =
  | "callTool"
  | "fetchProjectAttachment"
  | "fetchSkillTree"
  | "fetchPluginHostArtifact"
  | "interruptInteractiveRequests"
  | "postEvents"
  | "registerInteractiveRequest";

export interface HandleServerSessionInvalidatedArgs {
  code: "inactive_session";
  observedSessionId: string;
  source: ServerSessionInvalidationSource;
}

type SessionCloseHandler = (
  reason: HostDaemonSessionCloseReason,
) => void | Promise<void>;

const BULK_SOCKET_HIGH_WATER_BYTES = 512 * 1024;

const REPLAY_FRAME_TARGET_BYTES = 96 * 1024;

const BULK_SOCKET_MAX_QUEUE_BYTES = 32 * 1024 * 1024;

interface PendingSocketPayload {
  bulk: boolean;
  bytes: number;
  frame: DaemonWirePayload;
  message: HostDaemonDaemonWsMessage;
  recoverableKey: string | null;
}

function recoverableMessageKey(
  message: HostDaemonDaemonWsMessage,
): string | null {
  switch (message.type) {
    case "connect-tunnel.identity":
      return "connect-tunnel.identity";
    case "environment-change":
      return `environment-change\u0000${message.environmentId}\u0000${message.change}`;
    case "environment-metadata-change":
      return `environment-metadata-change\u0000${message.environmentId}`;
    case "terminal.exited":
      return `terminal.exited\u0000${message.terminalId}`;
    case "host-rpc.response":
      if (message.commandType === "provider.antigravity_login") return null;

      return `host-rpc.response\u0000${message.requestId}`;
    default:
      return null;
  }
}

interface HeartbeatState {
  interval: ReturnType<typeof setInterval>;
  lastAcknowledgedAt: number;
  lastTickAt: number;
}

interface PendingStartSettle {
  resolve: (session: HostDaemonSessionOpenResponse) => void;
  reject: (error: Error) => void;
}

type ServerConnectionLifecycle =
  | { kind: "stopped" }
  | {
      kind: "connecting";
      generation: number;
      websocket: ReconnectingWebSocketLike | null;
      startupTimer: ReturnType<typeof setTimeout>;
      fatalConnectError: ServerResponseError | null;
      protocolMismatchObserved: boolean;
      privateUpdateInterval: ReturnType<typeof setInterval> | null;
      privateUpdateCheck: Promise<void> | null;
      settle: PendingStartSettle | null;
    }
  | {
      kind: "open";
      generation: number;
      websocket: ReconnectingWebSocketLike;
      session: HostDaemonSessionOpenResponse;
      heartbeat: HeartbeatState | null;
      privateUpdateInterval: ReturnType<typeof setInterval> | null;
      privateUpdateCheck: Promise<void> | null;
      invalidationInProgress: boolean;
      pendingStart: PendingStartSettle | null;
    }
  | {
      kind: "reconnecting";
      generation: number;
      websocket: ReconnectingWebSocketLike;
      fatalConnectError: ServerResponseError | null;
      protocolMismatchObserved: boolean;
      privateUpdateInterval: ReturnType<typeof setInterval> | null;
      privateUpdateCheck: Promise<void> | null;
      pendingStart: PendingStartSettle | null;
    };

export class ServerConnection {
  private readonly createWebSocket: CreateReconnectingWebSocket;
  private readonly startupTimeoutMs: number;

  private lifecycle: ServerConnectionLifecycle = { kind: "stopped" };
  private lifecycleGeneration = 0;
  private pendingSession: HostDaemonSessionOpenResponse | null = null;
  private machineEnvironmentRevision = -1;
  private diagnosticsPolicyRevision = -1;
  private connectionGeneration = 0;
  private sessionCloseHandler: SessionCloseHandler | undefined;
  private readonly pendingSocketPayloads =
    new SessionSendQueue<PendingSocketPayload>();
  private readonly streamSendWindow = new StreamSendWindow();
  private readonly pendingRecoverableMessages = new Map<
    string,
    HostDaemonDaemonWsMessage
  >();

  constructor(private readonly options: ServerConnectionOptions) {
    this.createWebSocket =
      options.createWebSocket ?? createDefaultReconnectingWebSocket;
    options.onDiagnosticsPolicy?.(false);
    this.startupTimeoutMs =
      options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  }

  private get activeSession(): HostDaemonSessionOpenResponse | null {
    if (this.lifecycle.kind === "open") return this.lifecycle.session;

    return this.pendingSession;
  }

  private get currentWebsocket(): ReconnectingWebSocketLike | null {
    return this.lifecycle.kind === "stopped" ? null : this.lifecycle.websocket;
  }

  get sessionId(): string | null {
    return this.activeSession?.sessionId ?? null;
  }

  async start(): Promise<HostDaemonSessionOpenResponse> {
    if (this.lifecycle.kind !== "stopped") {
      await this.shutdown();
    }

    return this.connectWebSocket(null);
  }

  async shutdown(): Promise<void> {
    const previous = this.lifecycle;
    this.lifecycleGeneration += 1;
    this.lifecycle = { kind: "stopped" };

    if (previous.kind !== "stopped") {
      if (previous.privateUpdateInterval !== null) {
        clearInterval(previous.privateUpdateInterval);
      }

      if (previous.kind === "connecting") {
        clearTimeout(previous.startupTimer);
      }

      if (previous.kind === "open" && previous.heartbeat !== null) {
        clearInterval(previous.heartbeat.interval);
      }

      if (previous.websocket !== null) {
        previous.websocket.onopen = null;
        previous.websocket.onmessage = null;
        previous.websocket.onclose = null;
        previous.websocket.onerror = null;
        previous.websocket.close();
      }
    }

    this.clearSession(previous.kind === "open" ? previous.session : null);
    this.pendingRecoverableMessages.clear();

    const pendingStart =
      previous.kind === "connecting"
        ? previous.settle
        : previous.kind === "stopped"
          ? null
          : previous.pendingStart;

    if (previous.kind === "connecting") {
      previous.settle = null;
    } else if (previous.kind !== "stopped") {
      previous.pendingStart = null;
    }

    if (pendingStart !== null) {
      pendingStart.reject(new Error("Connection shut down"));
    }
  }

  sendMessage(message: HostDaemonDaemonWsMessage): boolean {
    const parsed =
      message.type === "terminal.output" || message.type === "terminal.replay"
        ? message
        : hostDaemonDaemonWsMessageSchema.parse(message);

    if (parsed.type !== "terminal.replay")
      return this.sendParsedMessage(parsed);

    let start = 0;
    let bytes = 0;

    for (const [index, chunk] of parsed.chunks.entries()) {
      const chunkBytes = chunk.dataBase64.length + 48;

      if (index > start && bytes + chunkBytes > REPLAY_FRAME_TARGET_BYTES) {
        if (
          !this.sendParsedMessage({
            ...parsed,
            chunks: parsed.chunks.slice(start, index),
            more: true,
          })
        )
          return false;
        start = index;
        bytes = 0;
      }

      bytes += chunkBytes;
    }

    return this.sendParsedMessage(
      start === 0 ? parsed : { ...parsed, chunks: parsed.chunks.slice(start) },
    );
  }

  private sendParsedMessage(parsed: HostDaemonDaemonWsMessage): boolean {
    const recoverableKey = recoverableMessageKey(parsed);

    if (parsed.type === "terminal.exited" && recoverableKey !== null) {
      const firstExit = this.pendingRecoverableMessages.get(recoverableKey);

      parsed = firstExit ?? {
        ...parsed,
        exitedAt: parsed.exitedAt ?? Date.now(),
      };
      this.pendingRecoverableMessages.set(recoverableKey, parsed);

      if (
        parsed.type === "terminal.exited" &&
        parsed.treeTermination !== undefined &&
        !this.options.serverClient.acceptsManagedCommandExits?.()
      )
        return false;
    }

    const websocket = this.currentWebsocket;

    if (!websocket || websocket.readyState !== OPEN_READY_STATE) {
      if (recoverableKey !== null)
        this.pendingRecoverableMessages.set(recoverableKey, parsed);

      return false;
    }

    const frame = encodeDaemonWirePayload(parsed);

    const bytes =
      typeof frame === "string" ? Buffer.byteLength(frame) : frame.byteLength;

    const bulk = isDaemonBulkPayload(parsed, bytes);
    const stream = sessionSendStreamKey(parsed);
    const pending = { bulk, bytes, frame, message: parsed, recoverableKey };

    if (
      stream !== null &&
      (this.pendingSocketPayloads.hasStream(stream) ||
        (bulk &&
          (this.pendingSocketPayloads.bytes > 0 ||
            !this.canWriteBulk(websocket))))
    ) {
      if (
        this.pendingSocketPayloads.bytes + bytes >
        BULK_SOCKET_MAX_QUEUE_BYTES
      ) {
        this.retainRecoverablePayload(pending);
        this.options.logger.warn(
          {
            maxQueueBytes: BULK_SOCKET_MAX_QUEUE_BYTES,
            pendingBytes: this.pendingSocketPayloads.bytes,
          },
          "Daemon WebSocket bulk queue exceeded its limit",
        );
        this.clearSocketPayloads();
        websocket.reconnect(1013, "terminal-backpressure");

        return false;
      }

      this.pendingSocketPayloads.push(stream, pending);
      this.drainSocketPayloads(websocket);

      return true;
    }

    return this.writeSocketPayload(websocket, pending);
  }

  private canWriteBulk(websocket: ReconnectingWebSocketLike): boolean {
    return (
      this.streamSendWindow.open &&
      (websocket.bufferedAmount ?? 0) <= BULK_SOCKET_HIGH_WATER_BYTES
    );
  }

  private retainRecoverablePayload(pending: PendingSocketPayload): void {
    if (pending.recoverableKey !== null)
      this.pendingRecoverableMessages.set(
        pending.recoverableKey,
        pending.message,
      );
  }

  private writeSocketPayload(
    websocket: ReconnectingWebSocketLike,
    pending: PendingSocketPayload,
  ): boolean {
    const generation = this.connectionGeneration;

    const fail = (error: unknown) => {
      this.retainRecoverablePayload(pending);
      this.options.logger.warn(
        { ...runtimeErrorLogFields(error), type: pending.message.type },
        "Failed to send websocket message",
      );
      this.clearSocketPayloads();
      websocket.reconnect(1013, "send-failed");
    };

    if (pending.bulk)
      this.streamSendWindow.recordWrite(pending.bytes, performance.now());

    try {
      websocket.send(pending.frame, (error) => {
        if (
          this.currentWebsocket !== websocket ||
          generation !== this.connectionGeneration ||
          websocket.readyState !== OPEN_READY_STATE
        )
          return;

        if (error) fail(error);
        else this.drainSocketPayloads(websocket);
      });
    } catch (error) {
      fail(error);

      return false;
    }

    if (
      pending.recoverableKey !== null &&
      pending.message.type !== "terminal.exited"
    )
      this.pendingRecoverableMessages.delete(pending.recoverableKey);

    return true;
  }

  private drainSocketPayloads(websocket: ReconnectingWebSocketLike): void {
    while (
      websocket.readyState === OPEN_READY_STATE &&
      this.canWriteBulk(websocket)
    ) {
      const pending = this.pendingSocketPayloads.takeNextStreamPayload();

      if (pending === undefined || !this.writeSocketPayload(websocket, pending))
        return;
    }
  }

  private clearSocketPayloads(): void {
    for (const pending of this.pendingSocketPayloads.clear())
      this.retainRecoverablePayload(pending);
    this.streamSendWindow.reset();
  }

  setSessionCloseHandler(handler: SessionCloseHandler | undefined): void {
    this.sessionCloseHandler = handler;
  }

  handleSessionInvalidated(args: HandleServerSessionInvalidatedArgs): void {
    if (
      this.lifecycle.kind !== "open" ||
      this.lifecycle.invalidationInProgress
    ) {
      return;
    }

    const session = this.lifecycle.session;

    if (session.sessionId !== args.observedSessionId) {
      return;
    }

    this.lifecycle.invalidationInProgress = true;
    this.options.logger.info(
      {
        code: args.code,
        sessionId: args.observedSessionId,
        source: args.source,
      },
      "Server reported inactive daemon session; reconnecting",
    );
    const websocket = this.lifecycle.websocket;
    this.transitionToReconnecting();
    websocket.reconnect(1000, "inactive-session");
  }

  private async openSession(
    generation: number,
    lifecycleGeneration: number,
  ): Promise<HostDaemonSessionOpenResponse> {
    if (
      this.lifecycle.kind === "connecting" ||
      this.lifecycle.kind === "reconnecting"
    ) {
      this.lifecycle.fatalConnectError = null;
    }

    try {
      const session = await this.options.serverClient.openSession({
        hostId: this.options.hostId,
        instanceId: this.options.instanceId,
        hostName: this.options.hostName,
        dataDir: this.options.dataDir,
        localApiPort: this.options.localApiPort,
        activeThreads: this.options.getActiveThreads?.() ?? [],
        openThreadWork: this.options.getOpenThreadWork?.() ?? [],
        undeliveredEventThreadIds:
          this.options.getUndeliveredEventThreadIds?.() ?? [],
        loadedEnvironments: this.options.getLoadedEnvironments?.() ?? [],
      });

      if (
        generation !== this.connectionGeneration ||
        lifecycleGeneration !== this.lifecycleGeneration ||
        this.lifecycle.kind === "stopped"
      ) {
        throw new Error("Discarded obsolete host session");
      }

      this.pendingSession = session;
      this.machineEnvironmentRevision = session.machineEnvironment.revision;
      this.options.onMachineEnvironment?.(session.machineEnvironment);

      return session;
    } catch (error) {
      if (
        error instanceof ServerResponseError &&
        error.serverMoved !== null &&
        this.options.onServerMoved !== undefined
      ) {
        const moved = error.serverMoved;
        this.options.logger.info(
          { serverUrl: moved.serverUrl, toHostName: moved.toHostName },
          "The Omnyo server moved; switching this daemon to the new address",
        );

        const switched = await this.options
          .onServerMoved({
            source: "session-open",
            serverUrl: moved.serverUrl,
            headers: moved.headers ?? null,
            toHostName: moved.toHostName,
            movedAt: moved.movedAt,
          })
          .then(
            () => true,
            (handlerError: unknown) => {
              this.options.logger.error(
                { ...runtimeErrorLogFields(handlerError) },
                "Failed to switch this daemon to the moved Omnyo server",
              );

              return false;
            },
          );

        if (switched) {
          throw error;
        }
      }

      if (
        error instanceof ServerResponseError &&
        error.code === "protocol_version_mismatch"
      ) {
        if (
          lifecycleGeneration === this.lifecycleGeneration &&
          (this.lifecycle.kind === "connecting" ||
            this.lifecycle.kind === "reconnecting")
        ) {
          this.lifecycle.protocolMismatchObserved = true;
        }

        const result =
          await this.options.protocolSelfUpdater?.handleProtocolMismatch({
            force: error.protocolUpdateRetryRequested,
          });

        if (
          result === "updated" &&
          lifecycleGeneration === this.lifecycleGeneration &&
          this.lifecycle.kind !== "stopped"
        ) {
          await this.options.onSelfUpdateInstalled?.();
        }
      }

      if (
        error instanceof ServerResponseError &&
        !error.retryable &&
        error.code !== "protocol_version_mismatch"
      ) {
        if (
          lifecycleGeneration === this.lifecycleGeneration &&
          (this.lifecycle.kind === "connecting" ||
            this.lifecycle.kind === "reconnecting")
        ) {
          this.lifecycle.fatalConnectError = error;
        }

        this.logFatalConnectError(error);
      }

      throw error;
    }
  }

  private logFatalConnectError(error: ServerResponseError): void {
    const base = {
      hostId: this.options.hostId,
      serverUrl: this.options.serverUrl,
      status: error.status,
      code: error.code,
      detail: error.bodyMessage,
    };

    if (error.status === 401 || error.status === 403) {
      this.options.logger.error(
        base,
        "Server rejected host credentials — this host is not registered with the server.",
      );

      return;
    }

    this.options.logger.error(
      { ...base, daemonProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION },
      "Server rejected the daemon session. This usually means the server is running an incompatible protocol version — restart it (e.g. `pnpm dev:restart`).",
    );
  }

  private async connectWebSocket(
    initialSessionId: string | null,
  ): Promise<HostDaemonSessionOpenResponse> {
    let nextSessionId: string | null = initialSessionId;
    const lifecycleGeneration = ++this.lifecycleGeneration;

    const startupTimer = setTimeout(() => {
      if (
        lifecycleGeneration !== this.lifecycleGeneration ||
        this.lifecycle.kind !== "connecting"
      ) {
        return;
      }

      if (this.lifecycle.protocolMismatchObserved) {
        return;
      }

      if (this.lifecycle.websocket === null) {
        const settle = this.lifecycle.settle;
        this.lifecycle.settle = null;
        void this.shutdown();
        settle?.reject(
          new Error(
            `Server connection timed out after ${this.startupTimeoutMs}ms`,
          ),
        );

        return;
      }

      failStartup(
        new Error(
          `Server connection timed out after ${this.startupTimeoutMs}ms`,
        ),
      );
    }, this.startupTimeoutMs);

    const privateUpdateInterval =
      this.createPrivateUpdateInterval(lifecycleGeneration);

    let isCurrent = () => false;

    const failStartup = (error: unknown) => {
      if (!isCurrent()) {
        return;
      }

      const settle =
        this.lifecycle.kind === "connecting"
          ? this.lifecycle.settle
          : this.lifecycle.kind === "reconnecting"
            ? this.lifecycle.pendingStart
            : null;

      if (this.lifecycle.kind === "connecting") {
        this.lifecycle.settle = null;
      } else if (this.lifecycle.kind === "reconnecting") {
        this.lifecycle.pendingStart = null;
      } else {
        return;
      }

      if (settle === null && this.lifecycle.kind !== "connecting") {
        return;
      }

      void this.shutdown();
      settle?.reject(normalizeCaughtError(error));
    };

    return new Promise<HostDaemonSessionOpenResponse>((resolve, reject) => {
      this.lifecycle = {
        kind: "connecting",
        generation: lifecycleGeneration,
        websocket: null,
        startupTimer,
        fatalConnectError: null,
        protocolMismatchObserved: false,
        privateUpdateInterval,
        privateUpdateCheck: null,
        settle: { resolve, reject },
      };

      const websocket = this.createWebSocket(
        async () => {
          if (
            lifecycleGeneration !== this.lifecycleGeneration ||
            this.lifecycle.kind === "stopped"
          ) {
            throw new Error("Discarded obsolete host session");
          }

          if (this.lifecycle.kind === "open") {
            this.transitionToReconnecting();
          } else {
            this.clearSession();
          }

          const generation = this.connectionGeneration;

          if (!nextSessionId) {
            nextSessionId = (
              await this.openSession(generation, lifecycleGeneration)
            ).sessionId;
          }

          const sessionId = nextSessionId;
          nextSessionId = null;

          return this.buildWebSocketUrl(sessionId);
        },
        {
          minReconnectionDelay: DEFAULT_MIN_RECONNECTION_DELAY,
          maxReconnectionDelay: DEFAULT_MAX_RECONNECTION_DELAY,
          reconnectionDelayGrowFactor: DEFAULT_RECONNECTION_DELAY_GROW_FACTOR,
          connectionTimeout: DEFAULT_CONNECTION_TIMEOUT_MS,
          headers: {
            authorization: buildHostDaemonWebSocketAuthorizationHeader(
              this.options.hostKey,
            ),
            ...this.options.serverHeaders,
          },
          headersForAddress: (address, headers) => {
            const target = new URL(address);
            target.protocol = target.protocol === "wss:" ? "https:" : "http:";

            if (target.origin === new URL(this.options.serverUrl).origin)
              return headers;
            const direct = this.options.serverClient.routes?.direct;

            return target.origin === direct?.target.origin
              ? direct.serverHeaders
              : undefined;
          },
          maxRetries: Number.POSITIVE_INFINITY,
          protocols: buildHostDaemonWebSocketProtocols(),
        },
      );

      if (
        this.lifecycle.kind !== "connecting" ||
        this.lifecycle.generation !== lifecycleGeneration
      ) {
        websocket.onopen = null;
        websocket.onmessage = null;
        websocket.onclose = null;
        websocket.onerror = null;
        websocket.close();

        return;
      }

      this.lifecycle.websocket = websocket;

      isCurrent = () =>
        lifecycleGeneration === this.lifecycleGeneration &&
        this.lifecycle.kind !== "stopped" &&
        this.lifecycle.websocket === websocket;

      const handleClose = (event: { code: number; reason: string }) => {
        if (!isCurrent()) return;

        if (this.lifecycle.kind === "open") {
          this.transitionToReconnecting();
          this.options.logger.info(
            { code: event.code, reason: event.reason },
            "Disconnected from server",
          );

          return;
        }

        this.clearSession();
        this.options.logger.warn(
          { code: event.code, reason: event.reason },
          "Waiting for server connection...",
        );
      };

      const handleError = (error: unknown) => {
        if (!isCurrent()) return;

        if (this.lifecycle.kind === "open") {
          this.options.logger.warn({ err: error }, "WebSocket error");

          return;
        }

        if (this.lifecycle.kind === "stopped") return;

        if (this.lifecycle.fatalConnectError) {
          if (
            this.lifecycle.kind === "connecting" ||
            (this.lifecycle.kind === "reconnecting" &&
              this.lifecycle.pendingStart !== null)
          ) {
            failStartup(this.lifecycle.fatalConnectError);
          }

          return;
        }

        this.options.logger.info(
          { serverUrl: this.options.serverUrl },
          "Waiting for server...",
        );
      };

      websocket.onopen = () => {
        if (!isCurrent()) return;
        const generation = this.connectionGeneration;
        websocket.onclose = (event) => {
          if (isCurrent() && generation === this.connectionGeneration)
            handleClose(event);
        };

        websocket.onerror = (event) => {
          if (isCurrent() && generation === this.connectionGeneration)
            handleError(event);
        };

        websocket.onmessage = (event) => {
          if (isCurrent() && generation === this.connectionGeneration) {
            this.handleWebSocketMessage(event.data);
          }
        };

        const session = this.pendingSession;

        if (!session) {
          failStartup(
            new Error("WebSocket opened before session was available"),
          );

          return;
        }

        const previous = this.lifecycle;

        if (previous.kind === "stopped") return;

        const pendingStart =
          previous.kind === "connecting"
            ? previous.settle
            : previous.kind === "reconnecting"
              ? previous.pendingStart
              : null;

        if (previous.kind === "connecting") {
          clearTimeout(previous.startupTimer);
          previous.settle = null;
        } else if (previous.kind === "reconnecting") {
          previous.pendingStart = null;
        }

        this.pendingSession = null;
        this.lifecycle = {
          kind: "open",
          generation: lifecycleGeneration,
          websocket,
          session,
          heartbeat: null,
          privateUpdateInterval: previous.privateUpdateInterval,
          privateUpdateCheck: previous.privateUpdateCheck,
          invalidationInProgress: false,
          pendingStart,
        };

        const handleOpen = async () => {
          this.resetHeartbeat();
          this.options.setSession?.(session);
          this.options.logger.info(
            { sessionId: session.sessionId },
            "Connected to server",
          );
          await this.options.onSessionOpened?.(session);

          if (!isCurrent() || generation !== this.connectionGeneration) return;
          this.flushPendingRecoverableMessages();

          const settle =
            this.lifecycle.kind === "open" ? this.lifecycle.pendingStart : null;

          if (this.lifecycle.kind === "open") {
            this.lifecycle.pendingStart = null;
          }

          settle?.resolve(session);
        };

        void handleOpen().catch((error) => {
          if (!isCurrent() || generation !== this.connectionGeneration) return;

          const settle =
            this.lifecycle.kind === "open" ? this.lifecycle.pendingStart : null;

          if (this.lifecycle.kind === "open") {
            this.lifecycle.pendingStart = null;
          }

          if (settle !== null) {
            void this.shutdown();
            settle.reject(normalizeCaughtError(error));

            return;
          }

          this.options.logger.error(
            { err: error, sessionId: session.sessionId },
            "Failed to finish websocket open handling",
          );
        });
      };

      websocket.onclose = handleClose;
      websocket.onerror = handleError;
    });
  }

  private flushPendingRecoverableMessages(onlyTerminalExits = false): void {
    for (const message of Array.from(
      this.pendingRecoverableMessages.values(),
    )) {
      if (onlyTerminalExits && message.type !== "terminal.exited") continue;

      if (
        message.type === "terminal.exited" &&
        message.treeTermination !== undefined &&
        !this.options.serverClient.acceptsManagedCommandExits?.()
      )
        continue;

      const stream = sessionSendStreamKey(message);

      if (stream !== null && this.pendingSocketPayloads.hasStream(stream))
        continue;

      if (!this.sendMessage(message)) {
        return;
      }
    }
  }

  private handleWebSocketMessage(data: unknown): void {
    const text = decodeWebSocketMessageData(data);
    let decoded: unknown;

    try {
      decoded = JSON.parse(text);
    } catch {
      this.handleInvalidServerMessage(text.length, "invalid_json");

      return;
    }

    const message = hostDaemonServerWsMessageSchema.safeParse(decoded);

    if (!message.success) {
      const invalidRpcRequest =
        invalidHostRpcRequestEnvelopeSchema.safeParse(decoded);

      if (invalidRpcRequest.success) {
        this.options.logger.warn(
          {
            commandType: invalidRpcRequest.data.command.type,
            issueCode: message.error.issues[0]?.code,
            requestId: invalidRpcRequest.data.requestId,
          },
          "Rejected invalid host RPC command",
        );
        this.sendMessage({
          type: "host-rpc.response",
          requestId: invalidRpcRequest.data.requestId,
          commandType: invalidRpcRequest.data.command.type,
          ok: false,
          errorCode: "invalid_command",
          errorMessage: "Invalid host RPC command",
        });

        return;
      }

      this.handleInvalidServerMessage(text.length, "invalid_message");

      return;
    }

    if (message.data.type === "session-close") {
      this.handleSessionCloseMessage(message.data.reason);

      return;
    }

    if (message.data.type === "interactive-requests.end") {
      this.options.onInteractiveRequestsEnded?.({
        reason: message.data.reason,
        requests: message.data.requests,
      });

      return;
    }

    if (message.data.type === "machine.shutdown") {
      void Promise.resolve(this.options.onMachineShutdown?.()).catch(
        (error) => {
          this.options.logger.error(
            { ...runtimeErrorLogFields(error) },
            "Machine shutdown failed",
          );
        },
      );

      return;
    }

    if (message.data.type === "server.moved") {
      if (this.lifecycle.kind === "open") {
        this.transitionToReconnecting();
      } else {
        this.clearSession();
      }

      const move = message.data;
      void Promise.resolve(
        this.options.onServerMoved?.({
          serverUrl: move.serverUrl,
          headers: move.headers,
          source: "message",
        }),
      ).catch((error) => {
        this.options.logger.error(
          { ...runtimeErrorLogFields(error), serverUrl: move.serverUrl },
          "Failed to switch this daemon to the moved Omnyo server",
        );
      });

      return;
    }

    if (message.data.type === "diagnostics-policy.replace") {
      if (message.data.policy.revision > this.diagnosticsPolicyRevision) {
        this.diagnosticsPolicyRevision = message.data.policy.revision;
        this.options.onDiagnosticsPolicy?.(
          message.data.policy.crashReportsEnabled,
        );
      }

      return;
    }

    if (message.data.type === "machine-environment.replace") {
      if (message.data.environment.revision > this.machineEnvironmentRevision) {
        this.machineEnvironmentRevision = message.data.environment.revision;
        this.options.onMachineEnvironment?.(message.data.environment);
      }

      return;
    }

    if (message.data.type === "terminal.exit-ack") {
      const key = `terminal.exited\u0000${message.data.terminalId}`;
      const pending = this.pendingRecoverableMessages.get(key);
      this.pendingRecoverableMessages.delete(key);

      if (
        pending?.type === "terminal.exited" &&
        pending.treeTermination !== undefined
      )
        this.options.onManagedCommandExitAck?.(pending.terminalId);

      return;
    }

    if (message.data.type === "heartbeat-ack") {
      if (this.lifecycle.kind === "open" && this.lifecycle.heartbeat !== null) {
        this.lifecycle.heartbeat.lastAcknowledgedAt = Date.now();
      }

      return;
    }

    if (message.data.type === "host-rpc.request") {
      const rpcRequest = message.data;
      void Promise.resolve(this.options.onHostRpcRequest?.(rpcRequest)).catch(
        (error) => {
          this.options.logger.warn(
            {
              commandType: rpcRequest.command.type,
              ...runtimeErrorLogFields(error),
            },
            "Online host RPC handler failed",
          );
        },
      );

      return;
    }

    if (message.data.type === "transport.bulk-ack") {
      const websocket = this.currentWebsocket;

      if (websocket === null) return;

      if (
        this.streamSendWindow.acknowledge(message.data.bytes, performance.now())
      ) {
        this.drainSocketPayloads(websocket);
      } else {
        websocket.reconnect(1013, "invalid-bulk-ack");
      }

      return;
    }

    if (message.data.type === "command-catalog-retain") {
      void this.options
        .onCatalogRetain?.(message.data.scopes)
        .catch((error: unknown) => {
          this.options.logger.warn(
            runtimeErrorLogFields(error),
            "Command catalog watch release failed",
          );
        });

      return;
    }

    if (message.data.type === "terminal.retain") {
      this.options.onTerminalRetain?.(message.data.terminalIds);

      return;
    }

    if (message.data.type === "watch-set.replace") {
      const watchSetMessage = message.data;
      void Promise.resolve(
        this.options.onWatchSetReplace?.(watchSetMessage),
      ).catch((error) => {
        this.options.logger.warn(
          {
            generation: watchSetMessage.generation,
            ...runtimeErrorLogFields(error),
          },
          "Watch set handler failed",
        );
      });

      return;
    }

    if (message.data.type === "connect-shares.replace") {
      const sharesMessage = message.data;
      void Promise.resolve(
        this.options.onConnectSharesReplace?.(sharesMessage),
      ).catch((error) => {
        this.options.logger.warn(
          {
            generation: sharesMessage.generation,
            ...runtimeErrorLogFields(error),
          },
          "Connect shares handler failed",
        );
      });

      return;
    }

    const terminalMessage = message.data;

    void Promise.resolve()
      .then(() => this.options.onTerminalMessage?.(terminalMessage))
      .catch((error) => {
        this.options.logger.warn(
          {
            type: terminalMessage.type,
            ...runtimeErrorLogFields(error),
          },
          "Terminal websocket message handler failed",
        );
      });
  }

  private handleSessionCloseMessage(
    reason: HostDaemonSessionCloseReason,
  ): void {
    if (reason === "expired") {
      this.options.logger.info(
        { sessionId: this.sessionId },
        "Server expired host daemon session; reconnecting",
      );
      const websocket = this.currentWebsocket;

      if (this.lifecycle.kind === "open") {
        this.transitionToReconnecting();
      } else {
        this.clearSession();
      }

      websocket?.reconnect(1000, "expired");

      return;
    }

    void Promise.resolve(this.sessionCloseHandler?.(reason)).catch(
      () => undefined,
    );
    this.shutdownAfterServerMessage(
      "Failed to close server-requested websocket connection",
    );
  }

  private handleInvalidServerMessage(
    payloadLength: number,
    reason: "invalid_json" | "invalid_message",
  ): void {
    // SAFETY: Malformed frames and parser errors can contain private login codes.
    this.options.logger.error(
      { reason, payloadLength },
      "Invalid server websocket message; closing connection",
    );

    void Promise.resolve(this.sessionCloseHandler?.("daemon-disconnect")).catch(
      (error) => {
        this.options.logger.error(
          { err: error },
          "Failed to handle invalid server message shutdown",
        );
      },
    );
    this.shutdownAfterServerMessage(
      "Failed to close invalid server websocket connection",
    );
  }

  private shutdownAfterServerMessage(logMessage: string): void {
    void this.shutdown().catch((error) => {
      this.options.logger.error({ err: error }, logMessage);
    });
  }

  private transitionToReconnecting(): void {
    if (this.lifecycle.kind !== "open") return;
    const previous = this.lifecycle;

    if (previous.heartbeat !== null) {
      clearInterval(previous.heartbeat.interval);
    }

    this.lifecycle = {
      kind: "reconnecting",
      generation: previous.generation,
      websocket: previous.websocket,
      fatalConnectError: null,
      protocolMismatchObserved: false,
      privateUpdateInterval: previous.privateUpdateInterval,
      privateUpdateCheck: previous.privateUpdateCheck,
      pendingStart: previous.pendingStart,
    };
    this.clearSession(previous.session);
  }

  private resetHeartbeat(): void {
    this.clearHeartbeat();

    if (this.lifecycle.kind !== "open") {
      return;
    }

    const openState = this.lifecycle;
    const session = openState.session;
    const startedAt = Date.now();

    const heartbeat: HeartbeatState = {
      interval: setInterval(() => {
        if (this.lifecycle !== openState || openState.heartbeat !== heartbeat) {
          return;
        }

        const now = Date.now();
        const gapMs = now - heartbeat.lastTickAt;
        const thresholdMs = session.leaseTimeoutMs / 2;

        if (gapMs > session.leaseTimeoutMs) {
          heartbeat.lastAcknowledgedAt = now;
        }

        const resumedAfterSuspension = isLikelySystemSuspensionDelay({
          gapMs,
          intervalMs: session.heartbeatIntervalMs,
        });

        if (resumedAfterSuspension) {
          this.options.logger.info(
            {
              gapMs,
              heartbeatIntervalMs: session.heartbeatIntervalMs,
              leaseTimeoutMs: session.leaseTimeoutMs,
              sessionId: session.sessionId,
              websocketReadyState: openState.websocket.readyState,
            },
            "Host daemon resumed after likely system suspension",
          );
        } else if (gapMs > thresholdMs) {
          this.options.logger.warn(
            {
              gapMs,
              heartbeatIntervalMs: session.heartbeatIntervalMs,
              leaseTimeoutMs: session.leaseTimeoutMs,
              sessionId: session.sessionId,
              websocketReadyState: openState.websocket.readyState,
            },
            "Host daemon heartbeat timer delayed",
          );
        }

        heartbeat.lastTickAt = now;

        if (openState.websocket.readyState !== OPEN_READY_STATE) {
          return;
        }

        if (now - heartbeat.lastAcknowledgedAt > session.leaseTimeoutMs) {
          this.options.logger.warn(
            {
              lastAcknowledgedAt: heartbeat.lastAcknowledgedAt,
              leaseTimeoutMs: session.leaseTimeoutMs,
              sessionId: session.sessionId,
            },
            "Server heartbeat acknowledgements stopped; reconnecting",
          );
          this.clearHeartbeat();
          openState.websocket.reconnect(1013, "heartbeat-ack-timeout");

          return;
        }

        this.sendMessage({ type: "heartbeat" });
        this.flushPendingRecoverableMessages(true);
      }, session.heartbeatIntervalMs),
      lastAcknowledgedAt: startedAt,
      lastTickAt: startedAt,
    };

    openState.heartbeat = heartbeat;
  }

  private createPrivateUpdateInterval(
    lifecycleGeneration: number,
  ): ReturnType<typeof setInterval> | null {
    if (!this.options.protocolSelfUpdater?.checkForUpdates) return null;

    return setInterval(
      () => {
        const updater = this.options.protocolSelfUpdater;

        if (
          lifecycleGeneration !== this.lifecycleGeneration ||
          this.lifecycle.kind === "stopped" ||
          this.lifecycle.privateUpdateCheck !== null ||
          !updater?.checkForUpdates
        )
          return;

        const check = updater
          .checkForUpdates()
          .then(async (result) => {
            if (
              result === "updated" &&
              lifecycleGeneration === this.lifecycleGeneration &&
              this.lifecycle.kind !== "stopped"
            )
              await this.options.onSelfUpdateInstalled?.();
          })
          .catch((error) => {
            this.options.logger.error(
              { err: error },
              "Private worker update check failed",
            );
          })
          .finally(() => {
            if (
              lifecycleGeneration === this.lifecycleGeneration &&
              this.lifecycle.kind !== "stopped" &&
              this.lifecycle.privateUpdateCheck === check
            ) {
              this.lifecycle.privateUpdateCheck = null;
            }
          });

        this.lifecycle.privateUpdateCheck = check;
      },
      5 * 60 * 1000,
    );
  }

  private clearHeartbeat(): void {
    if (this.lifecycle.kind === "open" && this.lifecycle.heartbeat !== null) {
      clearInterval(this.lifecycle.heartbeat.interval);
      this.lifecycle.heartbeat = null;
    }
  }

  private clearSession(
    activeSession: HostDaemonSessionOpenResponse | null = null,
  ): void {
    this.options.serverClient.routes?.disconnect();
    this.connectionGeneration += 1;
    this.diagnosticsPolicyRevision = -1;
    this.options.onDiagnosticsPolicy?.(false);
    this.clearSocketPayloads();

    const session = activeSession ?? this.pendingSession;
    this.pendingSession = null;

    if (!session) {
      return;
    }

    cancelSessionSearches(session.sessionId);
    this.options.setSession?.(null);
  }

  private buildWebSocketUrl(sessionId: string): string {
    const serverUrl = new URL(
      this.options.serverClient.routes?.direct?.target ??
        this.options.serverUrl,
    );

    serverUrl.protocol = serverUrl.protocol === "https:" ? "wss:" : "ws:";
    serverUrl.pathname = "/internal/ws";
    serverUrl.searchParams.set("sessionId", sessionId);

    return serverUrl.toString();
  }
}
