import {
  nativeTerminalReadable,
  observeTerminalExit,
  writerBusy,
} from "./native-writer.js";
import { emitPluginTerminalInput } from "../plugins/plugin-thread-events.js";
import { audienceForThread } from "../../ws/audience.js";
import { resolveHostEnvironment } from "../hosts/host-environment.js";
import { randomUUID } from "node:crypto";
import {
  activeNativeWriters,
  compareNativeWriter,
  releaseNativeWriter,
  sameWriterOperation,
  type NativeWriter,
  createTerminalSession,
  getHost,
  getSessionById,
  getTerminalSession,
  countTerminalSessions,
  listTerminalSessions,
  updateTerminalSession,
  updateTerminalSessions,
  type TerminalSessionMutation,
  type TerminalSessionRow,
} from "@omnyo/db";
import type { TerminalSessionCloseReason } from "@omnyo/domain";
import type {
  HostDaemonDaemonWsMessage,
  HostDaemonServerWsMessage,
} from "@omnyo/host-daemon-contract";
import {
  HOST_DAEMON_TERMINAL_EXIT_RETENTION_MS,
  HOST_DAEMON_TERMINAL_SCROLLBACK_MAX_BYTES,
  HOST_DAEMON_TERMINAL_SCROLLBACK_MAX_CHUNKS,
} from "@omnyo/host-daemon-contract/protocol";
import type {
  CloseTerminalRequest,
  CreateTerminalRequest,
  TerminalClientMessage,
  TerminalInputRequest,
  TerminalCreateTarget,
  TerminalListQuery,
  TerminalOutputChunk,
  TerminalOutputQuery,
  TerminalOutputResponse,
  TerminalResizeRequest,
  TerminalSession,
  UpdateTerminalRequest,
} from "@omnyo/server-contract";
import { ApiError } from "../../errors.js";
import type { AppDeps, ServerLogger } from "../../types.js";
import { assertUsableHostId } from "../hosts/primary-host.js";
import { assertHostAllowsExecutionForUser } from "../threads/thread-host-admission.js";
import {
  requireConnectedHostSession,
  requireEnvironment,
  requirePublicThread,
  requireReadyEnvironment,
} from "../lib/entity-lookup.js";
import {
  threadEnvironmentUnavailableDetails,
  throwThreadEnvironmentUnavailable,
} from "../lib/lifecycle-api-errors.js";
import { requireWorkspaceCommandTarget } from "../environments/workspace-command-target.js";
import {
  isServerMoveSnapshotFenced,
  serverMovingError,
} from "../server-move/freeze-state.js";
import {
  type PendingRpcKey,
  PendingRpcRegistry,
} from "./pending-rpc-registry.js";
import { TerminalOutputFlowControl } from "./terminal-output-flow-control.js";

const DEFAULT_TERMINAL_OPEN_TIMEOUT_MS = 10_000;

const DEFAULT_TERMINAL_CLOSE_TIMEOUT_MS = 5_000;

const DEFAULT_TERMINAL_START: NonNullable<CreateTerminalRequest["start"]> = {
  mode: "shell",
};

const HOST_HOME_INITIAL_CWD = "~";

const BROWSER_TERMINAL_REPLAY_MAX_BYTES = 512 * 1024;

const TERMINAL_EXIT_RETENTION_MINUTES = Math.round(
  HOST_DAEMON_TERMINAL_EXIT_RETENTION_MS / 60_000,
);

const TERMINAL_OUTPUT_NOT_RUNNING_MESSAGE =
  "Terminal output is unavailable because the session is not running";

const TERMINAL_OUTPUT_DISCARDED_MESSAGE = `The host no longer has the output of this exited terminal. Hosts keep terminal output for ${TERMINAL_EXIT_RETENTION_MINUTES} minutes after a terminal exits, so read it sooner or run the command again.`;

const TERMINAL_OUTPUT_HOST_GONE_MESSAGE = `The host session that ran this terminal is no longer connected, so its output is gone. Hosts keep terminal output for ${TERMINAL_EXIT_RETENTION_MINUTES} minutes after a terminal exits and lose it when the host daemon restarts.`;

const TERMINAL_ATTACH_CANCELLED = new Error("Terminal attach cancelled");

const DAEMON_OWNED_TERMINAL_STATUSES = ["starting", "running"] as const;

const NON_TERMINAL_SESSION_STATUSES = [
  ...DAEMON_OWNED_TERMINAL_STATUSES,
  "disconnected",
] as const;

type TerminalOpenedMessage = Extract<
  HostDaemonDaemonWsMessage,
  { type: "terminal.opened" }
>;

type TerminalReplayMessage = Extract<
  HostDaemonDaemonWsMessage,
  { type: "terminal.replay" }
>;

type TerminalOutputMessage = Extract<
  HostDaemonDaemonWsMessage,
  { type: "terminal.output" }
>;

type TerminalApiErrorStatus = ConstructorParameters<typeof ApiError>[0];

type RunningBrowserTerminalSession = TerminalSessionRow & {
  daemonSessionId: string;
  status: "running";
};

interface TerminalClientSocket {
  close(code?: number, reason?: string): void;
  send(data: string): void;
}

interface PendingTerminalRpcKey extends PendingRpcKey {
  daemonSessionId: string;
  requestId: string;
  terminalId: string;
}

interface PendingTerminalCloseKey extends PendingRpcKey {
  closeReason: TerminalSessionCloseReason;
  daemonSessionId: string;
  terminalId: string;
}

interface PendingTerminalReplayKey extends PendingTerminalRpcKey {
  partialReplay?: {
    chunks: TerminalReplayMessage["chunks"];
    bytes: number;
    start: number;
    end: number;
  };
}

interface PendingTerminalAttachKey extends PendingTerminalReplayKey {
  socket: TerminalClientSocket;
}

interface RejectPendingOpenForTerminalArgs {
  code: string;
  daemonSessionId: string;
  message: string;
  status: TerminalApiErrorStatus;
  terminalId: string;
}

interface RequestTerminalClosesArgs {
  closeReason: TerminalSessionCloseReason;
  sessions: readonly TerminalSessionRow[];
}

interface PublishLifecycleTerminalExitsArgs {
  code: string;
  message: string;
  previousSessionsById: ReadonlyMap<string, TerminalSessionRow>;
  sessions: readonly TerminalSessionRow[];
}

interface NotifyExitedTerminalSessionArgs {
  code: string;
  message: string;
  session: TerminalSessionRow;
}

interface TerminalDaemonCloseTarget {
  daemonSessionId: string;
  terminalId: string;
}

type TerminalDaemonOpenTarget = Extract<
  HostDaemonServerWsMessage,
  { type: "terminal.open" }
>["target"];

type TerminalLaunchTarget = Exclude<TerminalCreateTarget, { kind: "thread" }>;

interface ResolvedTerminalLaunchTarget {
  daemonTarget: TerminalDaemonOpenTarget;
  environmentId: string | null;
  hostId: string;
  initialCwd: string;
}

interface AttachBrowserTerminalArgs {
  outputAcks: boolean;
  socket: TerminalClientSocket;
  sinceSeq: number;
  terminalId: string;
}

interface DetachBrowserTerminalArgs {
  socket: TerminalClientSocket;
  terminalId: string;
}

interface HandleBrowserTerminalMessageArgs {
  message: TerminalClientMessage;
  socket: TerminalClientSocket;
  terminalId: string;
}

interface SendTerminalInputArgs {
  ownerUserId?: string;
  payload: TerminalInputRequest;
  terminalId: string;
}

interface ResizeTerminalArgs {
  ownerUserId?: string;
  payload: TerminalResizeRequest;
  terminalId: string;
}

interface ReadTerminalOutputArgs {
  ownerUserId?: string;
  query: TerminalOutputQuery;
  terminalId: string;
}

interface ReadRunningTerminalOutputArgs {
  query: TerminalOutputQuery;
  session: RunningBrowserTerminalSession;
}

interface ReadExitedTerminalOutputArgs {
  query: TerminalOutputQuery;
  session: TerminalSessionRow;
}

interface RequestTerminalOutputReplayArgs {
  daemonSessionId: string;
  query: TerminalOutputQuery;
  session: TerminalSessionRow;
}

interface GetRunningBrowserTerminalArgs {
  socket: TerminalClientSocket;
  terminalId: string;
}

interface GetBrowserTerminalSessionArgs {
  reportMissing?: boolean;
  socket: TerminalClientSocket;
  terminalId: string;
}

interface SendTerminalSocketErrorArgs {
  code: string;
  message: string;
  socket: TerminalClientSocket;
}

interface DisconnectDaemonSessionTerminalsArgs {
  daemonSessionId: string;
}

interface RejectPendingAttachesForTerminalArgs {
  code: string;
  message: string;
  terminalId: string;
}

interface CloseStaleOpenedTerminalArgs {
  daemonSessionId: string;
  terminalId: string;
}

interface PublishLifecycleTerminalExitsForSessionsArgs {
  currentSessions: TerminalSessionRow[];
  exitedSessions: TerminalSessionRow[];
  message: string;
}

interface TerminalSessionLifecycleOptions {
  attachTimeoutMs?: number;
  closeTimeoutMs?: number;
  config: AppDeps["config"];
  db: AppDeps["db"];
  hub: AppDeps["hub"];
  logger: ServerLogger;
  openTimeoutMs?: number;
  vault: AppDeps["vault"];
}

interface ListTerminalsArgs {
  ownerUserId?: string;
  query: TerminalListQuery;
}

type ReserveWriter = (args: {
  terminalId: string;
  daemonSessionId: string;
}) => Extract<NativeWriter, { terminalId: string }>;

interface CreateTerminalArgs {
  reserveWriter?: ReserveWriter;
  ownerUserId?: string;
  payload: CreateTerminalRequest;
}

interface GetTerminalArgs {
  ownerUserId?: string;
  terminalId: string;
}

interface TerminalCreatePayload {
  cols: number;
  rows: number;
  start?: NonNullable<CreateTerminalRequest["start"]>;
  title?: string;
}

interface CreateTerminalForTargetArgs {
  reserveWriter?: ReserveWriter;
  ownerUserId?: string;
  payload: TerminalCreatePayload;
  target: TerminalLaunchTarget;
  threadId: string | null;
  title: string;
}

interface RenameTerminalArgs {
  ownerUserId?: string;
  payload: UpdateTerminalRequest;
  terminalId: string;
}

interface CloseTerminalArgs {
  ownerUserId?: string;
  payload: CloseTerminalRequest;
  terminalId: string;
}

interface RestartTerminalArgs {
  ownerUserId?: string;
  terminalId: string;
}

interface CloseTerminalSessionArgs {
  current: TerminalSessionRow;
  payload: CloseTerminalRequest;
}

interface CloseDeletedThreadTerminalsArgs {
  threadId: string;
}

interface CloseArchivedThreadTerminalsArgs {
  threadId: string;
}

interface CloseDestroyedEnvironmentTerminalsArgs {
  environmentId: string;
}

interface ReconcileDisconnectedHostTerminalsArgs {
  daemonSessionId: string;
  hostId: string;
}

interface HandleDaemonTerminalMessageArgs {
  hostId: string;
  message: HostDaemonDaemonWsMessage;
  sessionId: string;
}

interface RefuseDaemonTerminalOpenArgs {
  message: TerminalOpenedMessage;
  sessionId: string;
}

interface HandleDaemonSessionClosedArgs {
  sessionId: string;
}

function toTerminalOutputChunk(
  chunk: TerminalOutputMessage["chunk"],
): TerminalOutputChunk {
  return {
    seq: chunk.seq,
    dataBase64: chunk.dataBase64,
  };
}

function terminalRpcKey(
  daemonSessionId: string,
  terminalId: string,
  requestId: string,
): string {
  return `${daemonSessionId}\0${terminalId}\0${requestId}`;
}

function terminalResponseRpcKey(
  daemonSessionId: string,
  message: { requestId: string; terminalId: string },
): string {
  return terminalRpcKey(daemonSessionId, message.terminalId, message.requestId);
}

function terminalTimeoutError(code: string, message: string): () => ApiError {
  return () => new ApiError(504, code, message);
}

function titleFromCommand(command: string): string {
  const normalized = command.trim().replace(/\s+/g, " ");

  if (normalized.length <= 80) {
    return normalized;
  }

  return `${normalized.slice(0, 77)}...`;
}

function initialTitleForTerminal(
  payload: TerminalCreatePayload,
  existingSessionCount: number,
): string {
  if (payload.title !== undefined) {
    return payload.title;
  }

  if (payload.start?.mode === "command") {
    return titleFromCommand(payload.start.command);
  }

  if (payload.start?.mode === "argv") {
    return titleFromCommand(payload.start.argv.join(" "));
  }

  return `Terminal ${existingSessionCount + 1}`;
}

interface BoundedTerminalOutput {
  chunks: TerminalOutputChunk[];
  truncated: boolean;
}

function applyTerminalOutputBounds(args: {
  chunks: readonly TerminalOutputChunk[];
  query: TerminalOutputQuery;
  replayNextSeq: number;
  requestedSinceSeq: number;
}): BoundedTerminalOutput {
  const { chunks, query, replayNextSeq, requestedSinceSeq } = args;

  const limitedByChunks =
    query.limitChunks === undefined ? chunks : chunks.slice(-query.limitChunks);

  let truncated =
    limitedByChunks.length < chunks.length ||
    (chunks[0]?.seq ?? replayNextSeq) > requestedSinceSeq;

  if (query.tailBytes === undefined) {
    return { chunks: [...limitedByChunks], truncated };
  }

  const bounded: TerminalOutputChunk[] = [];
  let byteLength = 0;

  for (let index = limitedByChunks.length - 1; index >= 0; index -= 1) {
    const chunk = limitedByChunks[index];
    const chunkByteLength = Buffer.byteLength(chunk.dataBase64, "base64");

    if (bounded.length > 0 && byteLength + chunkByteLength > query.tailBytes) {
      truncated = true;
      break;
    }

    bounded.unshift(chunk);
    byteLength += chunkByteLength;

    if (byteLength >= query.tailBytes) {
      truncated = truncated || index > 0;
      break;
    }
  }

  if (bounded.length < limitedByChunks.length) {
    truncated = true;
  }

  return { chunks: bounded, truncated };
}

function retainedTerminalOutputError(error: unknown): ApiError | null {
  if (!(error instanceof ApiError)) {
    return null;
  }

  if (error.body.code === "terminal_not_found") {
    return new ApiError(
      409,
      "terminal_output_unavailable",
      TERMINAL_OUTPUT_DISCARDED_MESSAGE,
    );
  }

  if (error.body.code === "host_disconnected") {
    return new ApiError(
      409,
      "terminal_output_unavailable",
      TERMINAL_OUTPUT_HOST_GONE_MESSAGE,
    );
  }

  return null;
}

function isRunningBrowserTerminalSession(
  row: TerminalSessionRow,
): row is RunningBrowserTerminalSession {
  return row.status === "running" && row.daemonSessionId !== null;
}

function terminalRestartTarget(row: TerminalSessionRow): TerminalCreateTarget {
  if (row.threadId !== null) {
    return { kind: "thread", threadId: row.threadId };
  }

  if (row.environmentId !== null) {
    return { kind: "environment", environmentId: row.environmentId };
  }

  return {
    kind: "host_path",
    hostId: row.hostId,
    cwd: row.initialCwd === HOST_HOME_INITIAL_CWD ? null : row.initialCwd,
  };
}

function getTerminalDaemonCloseTarget(
  row: TerminalSessionRow,
): TerminalDaemonCloseTarget | null {
  if (row.daemonSessionId === null) {
    return null;
  }

  if (row.status !== "starting" && row.status !== "running") {
    return null;
  }

  return {
    daemonSessionId: row.daemonSessionId,
    terminalId: row.id,
  };
}

function toTerminalSession(row: TerminalSessionRow): TerminalSession {
  return {
    id: row.id,
    threadId: row.threadId,
    environmentId: row.environmentId,
    hostId: row.hostId,
    title: row.title,
    initialCwd: row.initialCwd,
    cols: row.cols,
    rows: row.rows,
    status: row.status,
    exitCode: row.exitCode,
    closeReason: row.closeReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastUserInputAt: row.lastUserInputAt,
  };
}

function getTerminalById(
  db: AppDeps["db"],
  terminalId: string,
): TerminalSessionRow | null {
  return getTerminalSession(db, { kind: "terminal", terminalId });
}

function updateTerminalById(
  db: AppDeps["db"],
  terminalId: string,
  update: TerminalSessionMutation,
): TerminalSessionRow | null {
  return updateTerminalSession(db, {
    scope: { kind: "terminal", terminalId },
    update,
  });
}

export class TerminalSessionLifecycle {
  private readonly pendingAttaches: PendingRpcRegistry<
    PendingTerminalAttachKey,
    TerminalReplayMessage
  >;
  private readonly pendingCloses: PendingRpcRegistry<
    PendingTerminalCloseKey,
    TerminalSessionRow
  >;
  private readonly pendingOutputReads: PendingRpcRegistry<
    PendingTerminalReplayKey,
    TerminalReplayMessage
  >;
  private readonly pendingOpens: PendingRpcRegistry<
    PendingTerminalRpcKey,
    TerminalOpenedMessage
  >;
  private readonly pendingRestarts: PendingRpcRegistry<
    PendingRpcKey,
    TerminalSession
  >;
  private readonly pendingCatchUps: PendingRpcRegistry<
    PendingTerminalReplayKey,
    TerminalReplayMessage
  >;
  private readonly catchingUpTerminalIds = new Set<string>();
  private readonly forwardedNextSeqByTerminalId = new Map<string, number>();
  private readonly outputAckSocketVisibility = new WeakMap<
    TerminalClientSocket,
    boolean
  >();
  private readonly outputFlow: TerminalOutputFlowControl;

  constructor(private readonly options: TerminalSessionLifecycleOptions) {
    this.outputFlow = new TerminalOutputFlowControl({
      sendDaemonMessage: (daemonSessionId, message) => {
        this.options.hub.sendDaemonSessionMessage(daemonSessionId, message);
      },
    });

    const attachTimeoutMs =
      options.attachTimeoutMs ?? DEFAULT_TERMINAL_OPEN_TIMEOUT_MS;

    const closeTimeoutMs =
      options.closeTimeoutMs ?? DEFAULT_TERMINAL_CLOSE_TIMEOUT_MS;

    const openTimeoutMs =
      options.openTimeoutMs ?? DEFAULT_TERMINAL_OPEN_TIMEOUT_MS;

    this.pendingAttaches = new PendingRpcRegistry<
      PendingTerminalAttachKey,
      TerminalReplayMessage
    >({
      onFail: (key, error) => this.failTerminalAttach(key, error),
      onSettle: (key, message) => this.completePendingAttach(key, message),
      timeoutMs: attachTimeoutMs,
      timeoutError: terminalTimeoutError(
        "terminal_attach_timeout",
        "Timed out attaching terminal session",
      ),
    });
    this.pendingCloses = new PendingRpcRegistry<
      PendingTerminalCloseKey,
      TerminalSessionRow
    >({
      onFail: (pending, error) =>
        this.finalizeTimedOutTerminalClose(pending, error),
      timeoutMs: closeTimeoutMs,
      timeoutError: terminalTimeoutError(
        "terminal_close_timeout",
        "Timed out waiting for terminal process to exit",
      ),
    });
    this.pendingOutputReads = new PendingRpcRegistry({
      timeoutMs: attachTimeoutMs,
      timeoutError: terminalTimeoutError(
        "terminal_output_timeout",
        "Timed out reading terminal output",
      ),
    });
    this.pendingOpens = new PendingRpcRegistry({
      timeoutMs: openTimeoutMs,
      timeoutError: terminalTimeoutError(
        "terminal_open_timeout",
        "Timed out opening terminal session",
      ),
    });
    this.pendingRestarts = new PendingRpcRegistry({
      timeoutMs: null,
    });
    this.pendingCatchUps = new PendingRpcRegistry<
      PendingTerminalReplayKey,
      TerminalReplayMessage
    >({
      onFail: (key) => this.catchingUpTerminalIds.delete(key.terminalId),
      onSettle: (key, message) => this.completeTerminalCatchUp(key, message),
      timeoutMs: attachTimeoutMs,
      timeoutError: terminalTimeoutError(
        "terminal_catch_up_timeout",
        "Timed out replaying terminal output after the host reconnected",
      ),
    });
  }

  listTerminals(args: ListTerminalsArgs): TerminalSession[] {
    const { query, ownerUserId } = args;

    if (query.threadId !== undefined) {
      requirePublicThread(this.options.db, query.threadId, ownerUserId);

      return listTerminalSessions(this.options.db, {
        scope: { kind: "thread", threadId: query.threadId },
        visible: true,
      })
        .filter((s) =>
          nativeTerminalReadable(this.options.db, s.id, ownerUserId),
        )
        .map(toTerminalSession);
    }

    if (query.environmentId !== undefined) {
      requireEnvironment(this.options.db, query.environmentId, ownerUserId);

      return listTerminalSessions(this.options.db, {
        scope: {
          environmentId: query.environmentId,
          kind: "threadless-environment",
        },
        visible: true,
      }).map(toTerminalSession);
    }

    const hostId = query.hostId;

    if (hostId === undefined) {
      return [];
    }

    assertUsableHostId(
      {
        config: this.options.config,
        db: this.options.db,
        hub: this.options.hub,
      },
      { hostId, ownerUserId },
    );

    return listTerminalSessions(this.options.db, {
      scope: { kind: "all" },
      visible: true,
    })
      .filter(
        (session) =>
          session.threadId === null &&
          session.environmentId === null &&
          session.hostId === hostId &&
          (query.cwd === undefined || session.initialCwd === query.cwd),
      )
      .map(toTerminalSession);
  }

  private requireOwnedTerminalSession(
    terminalId: string,
    ownerUserId?: string,
  ): TerminalSessionRow {
    const session = getTerminalById(this.options.db, terminalId);

    if (
      !session ||
      !nativeTerminalReadable(this.options.db, terminalId, ownerUserId) ||
      (ownerUserId !== undefined &&
        getHost(this.options.db, session.hostId)?.ownerUserId !== ownerUserId)
    ) {
      throw new ApiError(
        404,
        "terminal_not_found",
        "Terminal session not found",
      );
    }

    return session;
  }

  getTerminal(args: GetTerminalArgs): TerminalSession {
    return toTerminalSession(
      this.requireOwnedTerminalSession(args.terminalId, args.ownerUserId),
    );
  }

  async createTerminal(args: CreateTerminalArgs): Promise<TerminalSession> {
    const { target } = args.payload;

    const existingSessionCount = this.countExistingSessionsForTarget(
      target,
      args.ownerUserId,
    );

    const launchTarget =
      target.kind === "thread"
        ? this.resolveThreadTerminalCreateTarget(
            target.threadId,
            args.ownerUserId,
          )
        : target;

    return this.createTerminalForTarget({
      ownerUserId: args.ownerUserId,
      payload: args.payload,
      target: launchTarget,
      threadId: target.kind === "thread" ? target.threadId : null,
      title: initialTitleForTerminal(args.payload, existingSessionCount),
      reserveWriter: args.reserveWriter,
    });
  }

  private countExistingSessionsForTarget(
    target: TerminalCreateTarget,
    ownerUserId?: string,
  ): number {
    switch (target.kind) {
      case "thread": {
        const thread = requirePublicThread(
          this.options.db,
          target.threadId,
          ownerUserId,
        );

        return countTerminalSessions(this.options.db, {
          scope: { kind: "thread", threadId: thread.id },
          visible: false,
        });
      }

      case "environment":
        requireEnvironment(this.options.db, target.environmentId, ownerUserId);

        return countTerminalSessions(this.options.db, {
          scope: {
            environmentId: target.environmentId,
            kind: "threadless-environment",
          },
          visible: false,
        });
      case "host_path":
        assertUsableHostId(
          {
            config: this.options.config,
            db: this.options.db,
            hub: this.options.hub,
          },
          { hostId: target.hostId, ownerUserId },
        );

        return countTerminalSessions(this.options.db, {
          scope: { kind: "host-path", hostId: target.hostId, cwd: target.cwd },
          visible: true,
        });
    }
  }

  private resolveThreadTerminalCreateTarget(
    threadId: string,
    ownerUserId?: string,
  ): TerminalLaunchTarget {
    const thread = requirePublicThread(this.options.db, threadId, ownerUserId);

    if (!thread.environmentId) {
      throwThreadEnvironmentUnavailable(
        threadEnvironmentUnavailableDetails("never_attached", null),
      );
    }

    return { kind: "environment", environmentId: thread.environmentId };
  }

  private async createTerminalForTarget(
    args: CreateTerminalForTargetArgs,
  ): Promise<TerminalSession> {
    const launchTarget = this.resolveTerminalLaunchTarget(
      args.target,
      args.ownerUserId,
    );

    if (args.ownerUserId !== undefined) {
      assertHostAllowsExecutionForUser(this.options, {
        hostId: launchTarget.hostId,
        ownerUserId: args.ownerUserId,
        ownerOnly: true,
      });
    }

    const daemonSession = requireConnectedHostSession(
      this.options,
      launchTarget.hostId,
      args.ownerUserId,
    );

    const start = args.payload.start ?? DEFAULT_TERMINAL_START;

    const startingSession = createTerminalSession(this.options.db, {
      cols: args.payload.cols,
      daemonSessionId: daemonSession.id,
      environmentId: launchTarget.environmentId,
      hostId: launchTarget.hostId,
      initialCwd: launchTarget.initialCwd,
      rows: args.payload.rows,
      status: "starting",
      threadId: args.threadId,
      title: args.title,
    });

    const requestId = randomUUID();

    const openMessage: HostDaemonServerWsMessage = {
      type: "terminal.open",
      contributedEnv: args.reserveWriter
        ? []
        : await resolveHostEnvironment(this.options, {
            hostId: launchTarget.hostId,
            run: { actorUserId: args.ownerUserId ?? "" },
            projectId:
              launchTarget.environmentId === null
                ? null
                : requireEnvironment(
                    this.options.db,
                    launchTarget.environmentId,
                  ).projectId,
          }),
      requestId,
      terminalId: startingSession.id,
      ...(args.threadId !== null ? { threadId: args.threadId } : {}),
      target: launchTarget.daemonTarget,
      cols: args.payload.cols,
      rows: args.payload.rows,
      start,
    };

    let writer: Extract<NativeWriter, { terminalId: string }> | undefined;

    if (args.reserveWriter) {
      try {
        writer = args.reserveWriter({
          terminalId: startingSession.id,
          daemonSessionId: daemonSession.id,
        });
        openMessage.writer = {
          operationId: writer.operationId,
          generation: writer.generation,
        };
      } catch (error) {
        updateTerminalById(this.options.db, startingSession.id, {
          kind: "exit",
          closeReason: "open-timeout",
          exitCode: null,
        });
        throw error;
      }
    }

    const pendingOpenKey = terminalRpcKey(
      daemonSession.id,
      startingSession.id,
      requestId,
    );

    const pendingOpen = this.pendingOpens.claim({
      daemonSessionId: daemonSession.id,
      requestId,
      rpcKey: pendingOpenKey,
      terminalId: startingSession.id,
    }).promise;

    const sent = this.options.hub.sendDaemonSessionMessage(
      daemonSession.id,
      openMessage,
    );

    if (!sent) {
      this.pendingOpens.cancel(pendingOpenKey);

      if (writer) releaseNativeWriter(this.options.db, writer);

      const exited = updateTerminalById(this.options.db, startingSession.id, {
        closeReason: "daemon-disconnect",
        exitCode: null,
        kind: "exit",
      });

      if (exited) {
        this.notifyTerminalSessionChanged(exited);
      }

      throw new ApiError(
        502,
        "host_disconnected",
        `Host is not connected for terminal ${exited?.id ?? startingSession.id}`,
      );
    }

    let opened: TerminalOpenedMessage;

    try {
      opened = await pendingOpen;
    } catch (error) {
      const code = error instanceof ApiError ? error.body.code : null;
      const fenced = isServerMoveSnapshotFenced(this.options.db);

      if (code === "terminal_open_timeout" || code === "server_moving") {
        if (!fenced) {
          const exited = updateTerminalById(
            this.options.db,
            startingSession.id,
            {
              closeReason: "open-timeout",
              exitCode: null,
              kind: "exit",
            },
          );

          if (exited) {
            this.notifyTerminalSessionChanged(exited);
          }
        }

        this.options.hub.sendDaemonSessionMessage(daemonSession.id, {
          type: "terminal.close",
          terminalId: startingSession.id,
          reason: "open-timeout",
        });
      } else if (!fenced && code !== "host_disconnected") {
        const exited = updateTerminalById(this.options.db, startingSession.id, {
          closeReason: "process-exit",
          exitCode: null,
          kind: "exit",
        });

        if (exited) {
          this.notifyTerminalSessionChanged(exited);
        }
      }

      throw error;
    }

    const runningSession = updateTerminalSession(this.options.db, {
      scope: {
        daemonSessionId: daemonSession.id,
        kind: "daemon",
        statuses: ["starting"],
        terminalId: startingSession.id,
      },
      update: {
        cols: opened.cols,
        daemonSessionId: daemonSession.id,
        initialCwd: opened.initialCwd,
        kind: "running",
        rows: opened.rows,
        title: args.payload.title ?? opened.title,
      },
    });

    if (!runningSession) {
      const completedSession = getTerminalById(
        this.options.db,
        startingSession.id,
      );

      const originalDaemonSession = getSessionById(this.options.db, {
        sessionId: daemonSession.id,
      });

      if (
        completedSession?.status === "exited" &&
        completedSession.closeReason === "process-exit" &&
        completedSession.hostId === launchTarget.hostId &&
        originalDaemonSession?.status === "active" &&
        originalDaemonSession.hostId === launchTarget.hostId &&
        this.options.hub.getDaemonSessionIdForHost(launchTarget.hostId) ===
          daemonSession.id &&
        !isServerMoveSnapshotFenced(this.options.db)
      ) {
        return toTerminalSession(completedSession);
      }

      this.closeStaleOpenedTerminal({
        daemonSessionId: daemonSession.id,
        terminalId: startingSession.id,
      });
      throw new ApiError(
        409,
        "terminal_open_cancelled",
        "Terminal session was cancelled before it opened",
        {
          details: {
            terminalId: startingSession.id,
            hostId: launchTarget.hostId,
            daemonSessionId: daemonSession.id,
            requestId,
          },
        },
      );
    }

    this.notifyTerminalSessionChanged(runningSession);

    return toTerminalSession(runningSession);
  }

  private resolveTerminalLaunchTarget(
    target: TerminalLaunchTarget,
    ownerUserId?: string,
  ): ResolvedTerminalLaunchTarget {
    switch (target.kind) {
      case "environment": {
        const environment = requireReadyEnvironment(
          this.options.db,
          target.environmentId,
          ownerUserId,
        );

        const workspaceTarget = requireWorkspaceCommandTarget(environment);

        return {
          daemonTarget: {
            kind: "workspace",
            environmentId: workspaceTarget.environmentId,
            workspaceContext: workspaceTarget.workspaceContext,
          },
          environmentId: environment.id,
          hostId: workspaceTarget.hostId,
          initialCwd: workspaceTarget.workspaceContext.workspacePath,
        };
      }

      case "host_path":
        assertUsableHostId(
          {
            config: this.options.config,
            db: this.options.db,
            hub: this.options.hub,
          },
          { hostId: target.hostId, ownerUserId },
        );

        return {
          daemonTarget: {
            kind: "host_path",
            cwd: target.cwd,
          },
          environmentId: null,
          hostId: target.hostId,
          initialCwd: target.cwd ?? HOST_HOME_INITIAL_CWD,
        };
    }
  }

  renameTerminal(args: RenameTerminalArgs): TerminalSession {
    this.requireOwnedTerminalSession(args.terminalId, args.ownerUserId);

    const renamed = updateTerminalById(this.options.db, args.terminalId, {
      kind: "title",
      title: args.payload.title,
    });

    if (!renamed) {
      throw new ApiError(
        404,
        "terminal_not_found",
        "Terminal session not found",
      );
    }

    this.notifyTerminalSessionChanged(renamed);
    const session = toTerminalSession(renamed);
    this.options.hub.sendTerminalClientMessage(renamed.id, {
      type: "session-updated",
      session,
    });

    return session;
  }

  async restartTerminal(args: RestartTerminalArgs): Promise<TerminalSession> {
    this.requireOwnedTerminalSession(args.terminalId, args.ownerUserId);

    if (
      activeNativeWriters(this.options.db, { terminalId: args.terminalId })
        .length
    )
      writerBusy();
    const pending = this.pendingRestarts.claim({ rpcKey: args.terminalId });

    if (pending.created) {
      void this.restartTerminalOnce(args.terminalId, args.ownerUserId).then(
        (session) => this.pendingRestarts.settle(args.terminalId, session),
        (error) =>
          this.pendingRestarts.fail(
            args.terminalId,
            error instanceof Error ? error : new Error(String(error)),
          ),
      );
    }

    return pending.promise;
  }

  private async restartTerminalOnce(
    terminalId: string,
    ownerUserId?: string,
  ): Promise<TerminalSession> {
    const current = this.requireOwnedTerminalSession(terminalId, ownerUserId);

    const replacement = await this.createTerminal({
      ownerUserId,
      payload: {
        cols: current.cols,
        rows: current.rows,
        start: { mode: "shell" },
        target: terminalRestartTarget(current),
        title: current.title,
      },
    });

    if (current.status === "exited") {
      return replacement;
    }

    try {
      await this.closeTerminalSession({
        current,
        payload: { mode: "force", reason: "user" },
      });
    } catch (error) {
      const replacementRow = getTerminalById(this.options.db, replacement.id);

      if (replacementRow) {
        void this.closeTerminalSession({
          current: replacementRow,
          payload: { mode: "force", reason: "user" },
        }).catch((cleanupError) => {
          this.options.logger.warn(
            {
              err:
                cleanupError instanceof Error
                  ? cleanupError
                  : new Error(String(cleanupError)),
              terminalId: replacement.id,
            },
            "Failed to clean up replacement terminal after restart failure",
          );
        });
      }

      throw error;
    }

    return replacement;
  }

  async closeTerminal(args: CloseTerminalArgs): Promise<TerminalSession> {
    const current = this.requireOwnedTerminalSession(
      args.terminalId,
      args.ownerUserId,
    );

    return this.closeTerminalSession({
      current,
      payload: args.payload,
    });
  }

  private async closeTerminalSession(
    args: CloseTerminalSessionArgs,
  ): Promise<TerminalSession> {
    const current = args.current;

    if (current.status === "exited") {
      return toTerminalSession(current);
    }

    if (args.payload.mode === "if-clean" && current.lastUserInputAt !== null) {
      return toTerminalSession(current);
    }

    if (
      current.daemonSessionId === null ||
      (current.status !== "starting" && current.status !== "running")
    ) {
      return this.finishTerminalCloseWithoutDaemon({
        current,
        reason: args.payload.reason,
      });
    }

    const pending = this.pendingCloses.claim({
      closeReason: args.payload.reason,
      daemonSessionId: current.daemonSessionId,
      rpcKey: terminalRpcKey(current.daemonSessionId, current.id, current.id),
      terminalId: current.id,
    });

    if (pending.created) {
      const sent = this.options.hub.sendDaemonSessionMessage(
        current.daemonSessionId,
        {
          type: "terminal.close",
          terminalId: current.id,
          reason: args.payload.reason,
        },
      );

      if (!sent) {
        this.disconnectDaemonSessionTerminals({
          daemonSessionId: current.daemonSessionId,
        });
        this.rejectPendingClose(
          current.id,
          new ApiError(502, "host_disconnected", "Host is not connected"),
        );
      }
    }

    try {
      return toTerminalSession(await pending.promise);
    } catch (error) {
      const finalized = getTerminalById(this.options.db, current.id);

      if (
        finalized?.status === "exited" &&
        finalized.closeReason === args.payload.reason
      ) {
        return toTerminalSession(finalized);
      }

      throw error;
    }
  }

  private finishTerminalCloseWithoutDaemon(args: {
    current: TerminalSessionRow;
    reason: TerminalSessionCloseReason;
  }): TerminalSession {
    const closed = updateTerminalById(this.options.db, args.current.id, {
      closeReason: args.reason,
      exitCode: args.current.exitCode,
      kind: "exit",
    });

    const session = closed ?? args.current;
    this.notifyExitedTerminalSession({
      session,
      code: "terminal_closed",
      message: "Terminal session closed",
    });

    return toTerminalSession(session);
  }

  private writerIsAttached(id: string, daemonSessionId: string): boolean {
    const [writer] = activeNativeWriters(this.options.db, { terminalId: id });

    return (
      writer === undefined ||
      (writer.phase === "terminal" &&
        writer.daemonSessionId === daemonSessionId)
    );
  }
  sendTerminalInput(args: SendTerminalInputArgs): TerminalSession {
    const current = this.requireOwnedTerminalSession(
      args.terminalId,
      args.ownerUserId,
    );

    if (!isRunningBrowserTerminalSession(current)) {
      throw new ApiError(
        409,
        "terminal_not_running",
        "Terminal session is not running",
      );
    }

    if (!this.writerIsAttached(current.id, current.daemonSessionId))
      writerBusy();

    const markedInput = updateTerminalById(this.options.db, current.id, {
      kind: "user-input",
    });

    const session = markedInput ?? current;

    if (markedInput) {
      this.notifyTerminalSessionChanged(markedInput);
      this.options.hub.sendTerminalClientMessage(markedInput.id, {
        type: "session-updated",
        session: toTerminalSession(markedInput),
      });
    }

    const sent = this.options.hub.sendDaemonSessionMessage(
      current.daemonSessionId,
      {
        type: "terminal.input",
        terminalId: current.id,
        dataBase64: args.payload.dataBase64,
      },
    );

    if (!sent) {
      this.disconnectDaemonSessionTerminals({
        daemonSessionId: current.daemonSessionId,
      });
      throw new ApiError(502, "host_disconnected", "Host is not connected");
    }

    if (args.payload.dataBase64.length > 0)
      emitPluginTerminalInput(toTerminalSession(session));

    return toTerminalSession(session);
  }

  resizeTerminal(args: ResizeTerminalArgs): TerminalSession {
    const current = this.requireOwnedTerminalSession(
      args.terminalId,
      args.ownerUserId,
    );

    if (!isRunningBrowserTerminalSession(current)) {
      throw new ApiError(
        409,
        "terminal_not_running",
        "Terminal session is not running",
      );
    }

    const resized =
      current.cols === args.payload.cols && current.rows === args.payload.rows
        ? current
        : updateTerminalById(this.options.db, current.id, {
            cols: args.payload.cols,
            kind: "size",
            rows: args.payload.rows,
          });

    const session = resized ?? current;

    if (resized && resized !== current) {
      this.notifyTerminalSessionChanged(resized);
      this.options.hub.sendTerminalClientMessage(resized.id, {
        type: "session-updated",
        session: toTerminalSession(resized),
      });
    }

    const sent = this.options.hub.sendDaemonSessionMessage(
      current.daemonSessionId,
      {
        type: "terminal.resize",
        terminalId: current.id,
        cols: args.payload.cols,
        rows: args.payload.rows,
      },
    );

    if (!sent) {
      this.disconnectDaemonSessionTerminals({
        daemonSessionId: current.daemonSessionId,
      });
      throw new ApiError(502, "host_disconnected", "Host is not connected");
    }

    return toTerminalSession(session);
  }

  async readTerminalOutput(
    args: ReadTerminalOutputArgs,
  ): Promise<TerminalOutputResponse> {
    const current = this.requireOwnedTerminalSession(
      args.terminalId,
      args.ownerUserId,
    );

    if (isRunningBrowserTerminalSession(current)) {
      return this.readRunningTerminalOutput({
        query: args.query,
        session: current,
      });
    }

    if (current.status !== "exited") {
      throw new ApiError(
        409,
        "terminal_output_unavailable",
        TERMINAL_OUTPUT_NOT_RUNNING_MESSAGE,
      );
    }

    return this.readExitedTerminalOutput({
      query: args.query,
      session: current,
    });
  }

  private async readRunningTerminalOutput(
    args: ReadRunningTerminalOutputArgs,
  ): Promise<TerminalOutputResponse> {
    try {
      return await this.requestTerminalOutputReplay({
        daemonSessionId: args.session.daemonSessionId,
        query: args.query,
        session: args.session,
      });
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        error.body.code !== "terminal_exited"
      ) {
        throw error;
      }

      const exited = getTerminalById(this.options.db, args.session.id);

      if (exited?.status !== "exited") {
        throw error;
      }

      return this.readExitedTerminalOutput({
        query: args.query,
        session: exited,
      });
    }
  }

  private async readExitedTerminalOutput(
    args: ReadExitedTerminalOutputArgs,
  ): Promise<TerminalOutputResponse> {
    const daemonSessionId = this.options.hub.getDaemonSessionIdForHost(
      args.session.hostId,
    );

    if (daemonSessionId === null) {
      throw new ApiError(
        409,
        "terminal_output_unavailable",
        TERMINAL_OUTPUT_HOST_GONE_MESSAGE,
      );
    }

    try {
      return await this.requestTerminalOutputReplay({
        daemonSessionId,
        query: args.query,
        session: args.session,
      });
    } catch (error) {
      throw retainedTerminalOutputError(error) ?? error;
    }
  }

  private async requestTerminalOutputReplay(
    args: RequestTerminalOutputReplayArgs,
  ): Promise<TerminalOutputResponse> {
    const requestId = randomUUID();

    const pendingReplayKey = terminalRpcKey(
      args.daemonSessionId,
      args.session.id,
      requestId,
    );

    const pendingReplay = this.pendingOutputReads.claim({
      daemonSessionId: args.daemonSessionId,
      requestId,
      rpcKey: pendingReplayKey,
      terminalId: args.session.id,
    }).promise;

    const sent = this.options.hub.sendDaemonSessionMessage(
      args.daemonSessionId,
      {
        type: "terminal.attach",
        requestId,
        terminalId: args.session.id,
        sinceSeq: args.query.sinceSeq ?? 0,
        tailBytes:
          args.query.tailBytes ?? HOST_DAEMON_TERMINAL_SCROLLBACK_MAX_BYTES,
      },
    );

    if (!sent) {
      this.pendingOutputReads.cancel(pendingReplayKey);
      this.disconnectDaemonSessionTerminals({
        daemonSessionId: args.daemonSessionId,
      });
      throw new ApiError(502, "host_disconnected", "Host is not connected");
    }

    const requestedSinceSeq = args.query.sinceSeq ?? 0;
    const replay = await pendingReplay;

    const bounded = applyTerminalOutputBounds({
      chunks: replay.chunks.map(toTerminalOutputChunk),
      query: args.query,
      replayNextSeq: replay.nextSeq,
      requestedSinceSeq,
    });

    return {
      chunks: bounded.chunks,
      nextSeq: replay.nextSeq,
      truncated: bounded.truncated,
      status: args.session.status,
      exitCode: args.session.exitCode,
      closeReason: args.session.closeReason,
    };
  }

  closeDeletedThreadTerminals(args: CloseDeletedThreadTerminalsArgs): void {
    this.closeTerminalsForLifecycle({
      listScope: { kind: "thread", threadId: args.threadId },
      updateScope: {
        kind: "thread",
        statuses: NON_TERMINAL_SESSION_STATUSES,
        threadId: args.threadId,
      },
      closeReason: "thread-deleted",
      message: "Terminal session closed because the thread was deleted",
    });
  }

  closeArchivedThreadTerminals(args: CloseArchivedThreadTerminalsArgs): void {
    this.closeTerminalsForLifecycle({
      listScope: { kind: "thread", threadId: args.threadId },
      updateScope: {
        kind: "thread",
        statuses: NON_TERMINAL_SESSION_STATUSES,
        threadId: args.threadId,
      },
      closeReason: "thread-archived",
      message: "Terminal session closed because the thread was archived",
    });
  }

  closeDestroyedEnvironmentTerminals(
    args: CloseDestroyedEnvironmentTerminalsArgs,
  ): void {
    this.closeTerminalsForLifecycle({
      listScope: { environmentId: args.environmentId, kind: "environment" },
      updateScope: {
        environmentId: args.environmentId,
        kind: "environment",
        statuses: NON_TERMINAL_SESSION_STATUSES,
      },
      closeReason: "environment-destroyed",
      message: "Terminal session closed because the environment was destroyed",
    });
  }

  reconcileDisconnectedHostTerminals(
    args: ReconcileDisconnectedHostTerminalsArgs,
  ): void {
    const openedInstanceId =
      getSessionById(this.options.db, { sessionId: args.daemonSessionId })
        ?.instanceId ?? null;

    const disconnected = listTerminalSessions(this.options.db, {
      scope: { hostId: args.hostId, kind: "host", statuses: ["disconnected"] },
      visible: false,
    });

    for (const session of disconnected) {
      const ownerInstanceId =
        session.daemonSessionId === null
          ? null
          : (getSessionById(this.options.db, {
              sessionId: session.daemonSessionId,
            })?.instanceId ?? null);

      if (openedInstanceId === null || ownerInstanceId !== openedInstanceId) {
        continue;
      }

      const reconnected = updateTerminalSession(this.options.db, {
        scope: {
          kind: "terminal",
          statuses: ["disconnected"],
          terminalId: session.id,
        },
        update: { daemonSessionId: args.daemonSessionId, kind: "reconnect" },
      });

      if (!reconnected) {
        continue;
      }

      this.options.logger.info(
        { terminalId: reconnected.id, sessionId: args.daemonSessionId },
        "Terminal session reattached to reconnected daemon",
      );
      this.notifyTerminalSessionChanged(reconnected);
      this.options.hub.sendTerminalClientMessage(reconnected.id, {
        type: "session-updated",
        session: toTerminalSession(reconnected),
      });
      this.requestTerminalCatchUp({
        daemonSessionId: args.daemonSessionId,
        terminalId: reconnected.id,
      });
    }

    const exitedSessions = updateTerminalSessions(this.options.db, {
      scope: {
        hostId: args.hostId,
        kind: "host",
        statuses: ["disconnected"],
      },
      update: { closeReason: "daemon-disconnect", kind: "exit" },
    });

    for (const session of exitedSessions) {
      this.options.hub.sendDaemonSessionMessage(args.daemonSessionId, {
        type: "terminal.close",
        terminalId: session.id,
        reason: "daemon-disconnect",
      });
      this.notifyExitedTerminalSession({
        session,
        code: "host_disconnected",
        message: "Host disconnected from terminal session",
      });
    }
  }

  attachBrowserTerminal(args: AttachBrowserTerminalArgs): void {
    if (args.outputAcks) {
      this.outputAckSocketVisibility.set(args.socket, true);
    }

    const current = this.getBrowserTerminalSession({
      ...args,
      reportMissing: false,
    });

    if (!current) {
      throw new ApiError(
        404,
        "terminal_not_found",
        "Terminal session not found",
      );
    }

    const session = toTerminalSession(current);

    if (current.status === "disconnected") {
      this.holdBrowserTerminalForReattach({
        session,
        sinceSeq: args.sinceSeq,
        socket: args.socket,
      });

      return;
    }

    if (current.status !== "running" || current.daemonSessionId === null) {
      this.options.hub.sendTerminalSocketMessage(args.socket, {
        type: "attached",
        session,
        replayStartSeq: 0,
        nextSeq: 0,
      });

      if (current.status === "exited") {
        this.options.hub.sendTerminalSocketMessage(args.socket, {
          type: "exited",
          session,
        });
      } else {
        this.sendTerminalSocketError({
          socket: args.socket,
          code: "terminal_not_running",
          message: "Terminal session is not running",
        });
      }

      return;
    }

    this.options.hub.claimTerminalResizeOwnership(current.id, args.socket);
    this.outputFlow.subscribe(current.id, args.socket, current.daemonSessionId);
    const requestId = randomUUID();

    const pendingAttach: PendingTerminalAttachKey = {
      daemonSessionId: current.daemonSessionId,
      requestId,
      rpcKey: terminalRpcKey(current.daemonSessionId, current.id, requestId),
      socket: args.socket,
      terminalId: current.id,
    };

    void this.pendingAttaches
      .claim(pendingAttach)
      .promise.catch(() => undefined);

    const sent = this.options.hub.sendDaemonSessionMessage(
      current.daemonSessionId,
      {
        type: "terminal.attach",
        requestId,
        terminalId: current.id,
        sinceSeq: args.sinceSeq,
        tailBytes: BROWSER_TERMINAL_REPLAY_MAX_BYTES,
      },
    );

    if (!sent) {
      this.pendingAttaches.cancel(pendingAttach.rpcKey);
      this.holdBrowserTerminalForReattach({
        session,
        sinceSeq: args.sinceSeq,
        socket: args.socket,
      });
      this.disconnectDaemonSessionTerminals({
        daemonSessionId: current.daemonSessionId,
      });
    }
  }

  private holdBrowserTerminalForReattach(args: {
    session: TerminalSession;
    sinceSeq: number;
    socket: TerminalClientSocket;
  }): void {
    this.options.hub.registerTerminalClient(args.session.id, args.socket);
    this.outputFlow.subscribe(args.session.id, args.socket, null);
    this.setOutputFlowClientState(args.session.id, args.socket, args.sinceSeq);
    this.forwardedNextSeqByTerminalId.set(
      args.session.id,
      Math.max(
        this.forwardedNextSeqByTerminalId.get(args.session.id) ?? 0,
        args.sinceSeq,
      ),
    );
    this.options.hub.sendTerminalSocketMessage(args.socket, {
      type: "attached",
      session: args.session,
      replayStartSeq: args.sinceSeq,
      nextSeq: args.sinceSeq,
    });
  }

  detachBrowserTerminal(args: DetachBrowserTerminalArgs): void {
    this.options.hub.unregisterTerminalClient(args.terminalId, args.socket);
    this.outputFlow.removeClient(args.terminalId, args.socket);
    this.pendingAttaches.failAllMatching(
      (pending) =>
        pending.terminalId === args.terminalId &&
        pending.socket === args.socket,
      TERMINAL_ATTACH_CANCELLED,
    );
  }

  handleBrowserTerminalMessage(args: HandleBrowserTerminalMessageArgs): void {
    switch (args.message.type) {
      case "ping":
        this.options.hub.sendTerminalSocketMessage(args.socket, {
          type: "pong",
        });

        return;
      case "input":
        this.forwardBrowserTerminalInput(args);

        return;
      case "resize":
        this.resizeBrowserTerminal(args);

        return;
      case "ack":
        this.outputFlow.acknowledge(
          args.terminalId,
          args.socket,
          args.message.nextSeq,
        );

        return;
      case "visibility":
        if (this.outputAckSocketVisibility.has(args.socket)) {
          this.outputAckSocketVisibility.set(args.socket, args.message.visible);
        }

        this.outputFlow.setVisible(
          args.terminalId,
          args.socket,
          args.message.visible,
        );

        return;
    }
  }

  refuseDaemonTerminalOpen(args: RefuseDaemonTerminalOpenArgs): void {
    this.pendingOpens.fail(
      terminalResponseRpcKey(args.sessionId, args.message),
      serverMovingError(),
    );
  }

  handleDaemonTerminalMessage(args: HandleDaemonTerminalMessageArgs): void {
    switch (args.message.type) {
      case "heartbeat":
        return;
      case "terminal.opened":
        this.pendingOpens.settle(
          terminalResponseRpcKey(args.sessionId, args.message),
          args.message,
        );

        return;
      case "terminal.error":
        if (args.message.launchRejected) {
          const [writer] = activeNativeWriters(this.options.db, {
            terminalId: args.message.terminalId,
          });

          const target = getTerminalById(
            this.options.db,
            args.message.terminalId,
          );

          const daemon = getSessionById(this.options.db, {
            sessionId: args.sessionId,
          });

          if (
            writer?.phase === "terminal" &&
            writer.hostId === args.hostId &&
            (target?.status === "starting" ||
              target?.closeReason === "open-timeout") &&
            daemon?.status === "active" &&
            daemon.protocolVersion >= 273 &&
            daemon.hostId === args.hostId &&
            writer.daemonSessionId === args.sessionId &&
            sameWriterOperation(writer, args.message.launchRejected)
          )
            releaseNativeWriter(this.options.db, writer);
        }

        const rpcKey = terminalResponseRpcKey(args.sessionId, args.message);

        const admissionHeld =
          args.message.code === "runtime_update_held" ||
          args.message.code === "direct_access_held";

        const status = admissionHeld ? 409 : 502;
        const errorOptions = admissionHeld ? { retryable: true } : undefined;
        this.pendingOpens.fail(
          rpcKey,
          new ApiError(
            status,
            args.message.code,
            `Terminal failed to open: ${args.message.message}`,
            errorOptions,
          ),
        );
        this.pendingAttaches.fail(
          rpcKey,
          new ApiError(
            status,
            args.message.code,
            args.message.message,
            errorOptions,
          ),
        );
        this.pendingOutputReads.fail(
          rpcKey,
          new ApiError(
            status,
            args.message.code,
            `Terminal output read failed: ${args.message.message}`,
            errorOptions,
          ),
        );

        return;
      case "terminal.exited":
        if (args.message.observedExit && args.message.exitCode !== null) {
          const session = getSessionById(this.options.db, {
            sessionId: args.sessionId,
          });

          if (
            session?.status === "active" &&
            session.protocolVersion >= 273 &&
            session.hostId === args.hostId &&
            session.leaseExpiresAt > Date.now() &&
            this.options.hub.getDaemonSessionIdForHost(session.hostId) ===
              args.sessionId
          )
            observeTerminalExit(
              this.options.db,
              session.hostId,
              args.message.terminalId,
              args.message.observedExit,
            );
        }

        const exited = updateTerminalSession(this.options.db, {
          scope: {
            daemonSessionId: args.sessionId,
            kind: "daemon",
            terminalId: args.message.terminalId,
          },
          update: {
            closeReason: args.message.closeReason,
            exitCode: args.message.exitCode,
            kind: "exit",
          },
        });

        if (exited) {
          this.forwardedNextSeqByTerminalId.delete(exited.id);
          this.outputFlow.forgetTerminal(exited.id);
          this.pendingCloses.settle(
            terminalRpcKey(args.sessionId, exited.id, exited.id),
            exited,
          );
          this.notifyTerminalSessionChanged(exited);
          const session = toTerminalSession(exited);
          this.options.hub.sendTerminalClientMessage(exited.id, {
            type: "exited",
            session,
          });
          this.rejectPendingReadersForTerminal({
            terminalId: exited.id,
            code: "terminal_exited",
            message: "Terminal session exited",
          });
        }

        return;
      case "terminal.output": {
        this.outputFlow.recordOutput(
          args.message.terminalId,
          args.sessionId,
          args.message.chunk.seq,
        );

        const current = getTerminalById(
          this.options.db,
          args.message.terminalId,
        );

        if (
          current?.status !== "running" ||
          current.daemonSessionId !== args.sessionId ||
          this.catchingUpTerminalIds.has(current.id)
        ) {
          return;
        }

        this.forwardTerminalOutput(current.id, args.message.chunk);

        return;
      }

      case "terminal.replay": {
        const rpcKey = terminalResponseRpcKey(args.sessionId, args.message);

        const registry = [
          this.pendingAttaches,
          this.pendingOutputReads,
          this.pendingCatchUps,
        ].find((candidate) => candidate.key(rpcKey));

        const key = registry?.key(rpcKey);

        if (!registry || !key) return;
        const message = args.message;

        const recordReceipt = () =>
          this.reconcileWriterReceipt(args.sessionId, message);

        if (!message.more && key.partialReplay === undefined) {
          recordReceipt();
          registry.settle(rpcKey, message);

          return;
        }

        const partial = key.partialReplay ?? {
          chunks: [],
          bytes: 0,
          start: message.replayStartSeq,
          end: message.nextSeq,
        };

        const start = partial.start + partial.chunks.length;
        const end = start + message.chunks.length;

        const bytes = message.chunks.reduce(
          (sum, chunk) => sum + Buffer.byteLength(chunk.dataBase64, "base64"),
          partial.bytes,
        );

        if (
          message.replayStartSeq !== partial.start ||
          message.nextSeq !== partial.end ||
          message.chunks.length === 0 ||
          end - partial.start > HOST_DAEMON_TERMINAL_SCROLLBACK_MAX_CHUNKS ||
          bytes > HOST_DAEMON_TERMINAL_SCROLLBACK_MAX_BYTES ||
          (message.more ? end >= partial.end : end !== partial.end) ||
          message.chunks.some((chunk, index) => chunk.seq !== start + index)
        ) {
          registry.fail(
            rpcKey,
            new ApiError(
              502,
              "invalid_terminal_replay",
              "Host returned an incomplete or oversized terminal replay",
            ),
          );

          return;
        }

        partial.chunks.push(...message.chunks);
        partial.bytes = bytes;

        if (message.more) key.partialReplay = partial;
        else {
          recordReceipt();
          registry.settle(rpcKey, { ...message, chunks: partial.chunks });
        }

        return;
      }
    }
  }

  private reconcileWriterReceipt(
    daemonSessionId: string,
    message: TerminalReplayMessage,
  ) {
    if (!message.observedExit && !message.liveWriter) return;

    const daemon = getSessionById(this.options.db, {
      sessionId: daemonSessionId,
    });

    const [writer] = activeNativeWriters(this.options.db, {
      terminalId: message.terminalId,
    });

    if (
      !writer ||
      writer.phase !== "terminal" ||
      daemon?.status !== "active" ||
      daemon.hostId !== writer.hostId ||
      daemon.protocolVersion < 273 ||
      daemon.leaseExpiresAt <= Date.now() ||
      this.options.hub.getDaemonSessionIdForHost(daemon.hostId) !==
        daemonSessionId
    )
      return;

    if (message.observedExit) {
      if (!message.liveWriter)
        observeTerminalExit(
          this.options.db,
          daemon.hostId,
          message.terminalId,
          message.observedExit,
        );

      return;
    }

    if (!message.liveWriter || !sameWriterOperation(writer, message.liveWriter))
      return;
    const row = getTerminalById(this.options.db, writer.terminalId);

    if (
      !row ||
      row.hostId !== writer.hostId ||
      row.threadId !== writer.threadId ||
      row.environmentId !== writer.environmentId
    )
      return;

    if (
      !compareNativeWriter(this.options.db, writer, {
        ...writer,
        daemonSessionId,
      })
    )
      return;

    if (row.status === "running" && row.daemonSessionId === daemonSessionId)
      return;

    const attached = updateTerminalById(this.options.db, row.id, {
      kind: "running",
      daemonSessionId,
      title: row.title,
      cols: row.cols,
      rows: row.rows,
      initialCwd: row.initialCwd,
    });

    if (attached) this.notifyTerminalSessionChanged(attached);
  }
  async verifyNativeWriter(args: {
    terminalId: string;
    ownerUserId: string;
    daemonSessionId: string;
  }): Promise<void> {
    const session = this.requireOwnedTerminalSession(
      args.terminalId,
      args.ownerUserId,
    );

    if (
      this.options.hub.getDaemonSessionIdForHost(session.hostId) !==
      args.daemonSessionId
    )
      writerBusy();
    await this.requestTerminalOutputReplay({
      daemonSessionId: args.daemonSessionId,
      query: { tailBytes: 1, limitChunks: 1 },
      session,
    });
  }
  handleDaemonSessionClosed(args: HandleDaemonSessionClosedArgs): void {
    this.disconnectDaemonSessionTerminals({ daemonSessionId: args.sessionId });
  }

  private closeTerminalsForLifecycle(args: {
    listScope: Parameters<typeof listTerminalSessions>[1]["scope"];
    updateScope: Parameters<typeof updateTerminalSessions>[1]["scope"];
    closeReason: TerminalSessionCloseReason;
    message: string;
  }): void {
    const currentSessions = listTerminalSessions(this.options.db, {
      scope: args.listScope,
      visible: false,
    });

    this.requestTerminalCloses({
      closeReason: args.closeReason,
      sessions: currentSessions,
    });

    const exitedSessions = updateTerminalSessions(this.options.db, {
      scope: args.updateScope,
      update: { closeReason: args.closeReason, kind: "exit" },
    });

    this.publishLifecycleTerminalExitsForSessions({
      currentSessions,
      exitedSessions,
      message: args.message,
    });
  }

  private publishLifecycleTerminalExitsForSessions(
    args: PublishLifecycleTerminalExitsForSessionsArgs,
  ): void {
    this.publishLifecycleTerminalExits({
      code: "terminal_closed",
      message: args.message,
      previousSessionsById: new Map(
        args.currentSessions.map((session) => [session.id, session]),
      ),
      sessions: args.exitedSessions,
    });
  }

  private requestTerminalCloses(args: RequestTerminalClosesArgs): void {
    for (const session of args.sessions) {
      const target = getTerminalDaemonCloseTarget(session);

      if (!target) {
        continue;
      }

      this.options.hub.sendDaemonSessionMessage(target.daemonSessionId, {
        type: "terminal.close",
        terminalId: target.terminalId,
        reason: args.closeReason,
      });
    }
  }

  private closeStaleOpenedTerminal(args: CloseStaleOpenedTerminalArgs): void {
    const current = getTerminalById(this.options.db, args.terminalId);
    this.options.hub.sendDaemonSessionMessage(args.daemonSessionId, {
      type: "terminal.close",
      terminalId: args.terminalId,
      reason: current?.closeReason ?? "daemon-disconnect",
    });
  }

  private publishLifecycleTerminalExits(
    args: PublishLifecycleTerminalExitsArgs,
  ): void {
    for (const session of args.sessions) {
      const previousSession = args.previousSessionsById.get(session.id);

      if (previousSession?.daemonSessionId) {
        this.rejectPendingOpenForTerminal({
          daemonSessionId: previousSession.daemonSessionId,
          terminalId: session.id,
          status: 409,
          code: args.code,
          message: args.message,
        });
      }

      this.notifyExitedTerminalSession({
        session,
        code: args.code,
        message: args.message,
      });
    }
  }

  private notifyExitedTerminalSession(
    args: NotifyExitedTerminalSessionArgs,
  ): void {
    this.forwardedNextSeqByTerminalId.delete(args.session.id);
    this.outputFlow.forgetTerminal(args.session.id);
    this.notifyTerminalSessionChanged(args.session);
    this.options.hub.sendTerminalClientMessage(args.session.id, {
      type: "exited",
      session: toTerminalSession(args.session),
    });
    this.rejectPendingReadersForTerminal({
      terminalId: args.session.id,
      code: args.code,
      message: args.message,
    });
  }

  private forwardBrowserTerminalInput(
    args: HandleBrowserTerminalMessageArgs,
  ): void {
    if (args.message.type !== "input") {
      return;
    }

    const current = this.getRunningBrowserTerminal(args);

    if (
      current &&
      !this.writerIsAttached(current.id, current.daemonSessionId)
    ) {
      this.sendTerminalSocketError({
        socket: args.socket,
        code: "terminal_not_running",
        message: "Reattach the verified terminal before entering input.",
      });

      return;
    }

    if (!current) {
      return;
    }

    const markedInput = updateTerminalById(this.options.db, current.id, {
      kind: "user-input",
    });

    if (markedInput) {
      const session = toTerminalSession(markedInput);
      this.notifyTerminalSessionChanged(markedInput);
      this.options.hub.sendTerminalClientMessage(markedInput.id, {
        type: "session-updated",
        session,
      });
    }

    const sent = this.options.hub.sendDaemonSessionMessage(
      current.daemonSessionId,
      {
        type: "terminal.input",
        terminalId: current.id,
        dataBase64: args.message.dataBase64,
      },
    );

    if (!sent) {
      this.sendTerminalSocketError({
        socket: args.socket,
        code: "host_disconnected",
        message: "Host is not connected",
      });
      this.disconnectDaemonSessionTerminals({
        daemonSessionId: current.daemonSessionId,
      });
    } else if (args.message.dataBase64.length > 0) {
      emitPluginTerminalInput(toTerminalSession(markedInput ?? current));
    }
  }

  private resizeBrowserTerminal(args: HandleBrowserTerminalMessageArgs): void {
    if (
      args.message.type !== "resize" ||
      !this.options.hub.isTerminalResizeOwner(args.terminalId, args.socket)
    ) {
      return;
    }

    const current = this.getRunningBrowserTerminal(args);

    if (!current) {
      return;
    }

    if (
      current.cols !== args.message.cols ||
      current.rows !== args.message.rows
    ) {
      const resized = updateTerminalById(this.options.db, current.id, {
        cols: args.message.cols,
        kind: "size",
        rows: args.message.rows,
      });

      if (resized) {
        const session = toTerminalSession(resized);
        this.notifyTerminalSessionChanged(resized);
        this.options.hub.sendTerminalClientMessage(resized.id, {
          type: "session-updated",
          session,
        });
      }
    }

    const sent = this.options.hub.sendDaemonSessionMessage(
      current.daemonSessionId,
      {
        type: "terminal.resize",
        terminalId: current.id,
        cols: args.message.cols,
        rows: args.message.rows,
      },
    );

    if (!sent) {
      this.sendTerminalSocketError({
        socket: args.socket,
        code: "host_disconnected",
        message: "Host is not connected",
      });
      this.disconnectDaemonSessionTerminals({
        daemonSessionId: current.daemonSessionId,
      });
    }
  }

  private getRunningBrowserTerminal(
    args: GetRunningBrowserTerminalArgs,
  ): RunningBrowserTerminalSession | null {
    const current = this.getBrowserTerminalSession(args);

    if (!current) {
      return null;
    }

    if (!isRunningBrowserTerminalSession(current)) {
      if (current.status !== "disconnected") {
        this.sendTerminalSocketError({
          socket: args.socket,
          code: "terminal_not_running",
          message: "Terminal session is not running",
        });
      }

      return null;
    }

    return current;
  }

  private getBrowserTerminalSession(
    args: GetBrowserTerminalSessionArgs,
  ): TerminalSessionRow | null {
    const current = getTerminalById(this.options.db, args.terminalId);

    if (!current || !nativeTerminalReadable(this.options.db, current.id)) {
      if (args.reportMissing !== false) {
        this.sendTerminalSocketError({
          socket: args.socket,
          code: "terminal_not_found",
          message: "Terminal session not found",
        });
      }

      return null;
    }

    return current;
  }

  private disconnectDaemonSessionTerminals(
    args: DisconnectDaemonSessionTerminalsArgs,
  ): void {
    const disconnected = [
      ...updateTerminalSessions(this.options.db, {
        scope: {
          daemonSessionId: args.daemonSessionId,
          kind: "daemon",
          statuses: ["running"],
        },
        update: { kind: "disconnect", retainDaemonSession: true },
      }),
      ...updateTerminalSessions(this.options.db, {
        scope: {
          daemonSessionId: args.daemonSessionId,
          kind: "daemon",
          statuses: ["starting"],
        },
        update: { kind: "disconnect", retainDaemonSession: false },
      }),
    ];

    this.pendingCatchUps.failAllMatching(
      (pending) => pending.daemonSessionId === args.daemonSessionId,
      new ApiError(502, "host_disconnected", "Host is not connected"),
    );

    for (const pending of [this.pendingAttaches, this.pendingOutputReads]) {
      pending.failAllMatching(
        (key) => key.daemonSessionId === args.daemonSessionId,
        new ApiError(
          409,
          "host_disconnected",
          "Host disconnected from terminal session",
        ),
      );
    }

    for (const session of disconnected) {
      this.rejectPendingClose(
        session.id,
        new ApiError(
          502,
          "host_disconnected",
          "Host disconnected while closing terminal session",
        ),
      );
      this.rejectPendingOpenForTerminal({
        daemonSessionId: args.daemonSessionId,
        terminalId: session.id,
        status: 502,
        code: "host_disconnected",
        message: "Host disconnected while opening terminal session",
      });
      this.options.logger.info(
        { terminalId: session.id, sessionId: args.daemonSessionId },
        "Terminal session disconnected with daemon session",
      );
      this.notifyTerminalSessionChanged(session);
      this.options.hub.sendTerminalClientMessage(session.id, {
        type: "session-updated",
        session: toTerminalSession(session),
      });
    }
  }

  private finalizeTimedOutTerminalClose(
    pending: PendingTerminalCloseKey,
    error: Error,
  ): void {
    if (
      !(error instanceof ApiError) ||
      error.body.code !== "terminal_close_timeout"
    ) {
      return;
    }

    const exited = updateTerminalSession(this.options.db, {
      scope: {
        daemonSessionId: pending.daemonSessionId,
        kind: "daemon",
        statuses: DAEMON_OWNED_TERMINAL_STATUSES,
        terminalId: pending.terminalId,
      },
      update: {
        closeReason: pending.closeReason,
        exitCode: null,
        kind: "exit",
      },
    });

    if (!exited) {
      return;
    }

    this.options.logger.warn(
      {
        err: error,
        sessionId: pending.daemonSessionId,
        terminalId: pending.terminalId,
      },
      "Finalized terminal after close acknowledgement timed out",
    );
    this.notifyExitedTerminalSession({
      code: error.body.code,
      message: error.body.message,
      session: exited,
    });
  }

  private rejectPendingClose(terminalId: string, error: Error): void {
    this.pendingCloses.failAllMatching(
      (pending) => pending.terminalId === terminalId,
      error,
    );
  }

  private requestTerminalCatchUp(args: {
    daemonSessionId: string;
    terminalId: string;
  }): void {
    const sinceSeq = this.forwardedNextSeqByTerminalId.get(args.terminalId);

    if (
      sinceSeq === undefined ||
      !this.options.hub.hasTerminalClients(args.terminalId)
    ) {
      return;
    }

    const requestId = randomUUID();

    const pending: PendingTerminalReplayKey = {
      daemonSessionId: args.daemonSessionId,
      requestId,
      rpcKey: terminalRpcKey(args.daemonSessionId, args.terminalId, requestId),
      terminalId: args.terminalId,
    };

    this.outputFlow.bindDaemonSession(args.terminalId, args.daemonSessionId);
    this.catchingUpTerminalIds.add(args.terminalId);
    void this.pendingCatchUps.claim(pending).promise.catch(() => undefined);

    const sent = this.options.hub.sendDaemonSessionMessage(
      args.daemonSessionId,
      {
        type: "terminal.attach",
        requestId,
        terminalId: args.terminalId,
        sinceSeq,
        tailBytes: BROWSER_TERMINAL_REPLAY_MAX_BYTES,
      },
    );

    if (!sent) {
      this.pendingCatchUps.fail(
        pending.rpcKey,
        new ApiError(502, "host_disconnected", "Host is not connected"),
      );
    }
  }

  private completeTerminalCatchUp(
    pending: PendingTerminalRpcKey,
    message: TerminalReplayMessage,
  ): void {
    this.catchingUpTerminalIds.delete(pending.terminalId);

    for (const chunk of message.chunks) {
      this.forwardTerminalOutput(pending.terminalId, chunk);
    }
  }

  private forwardTerminalOutput(
    terminalId: string,
    chunk: TerminalOutputMessage["chunk"],
  ): void {
    const nextSeq = this.forwardedNextSeqByTerminalId.get(terminalId) ?? 0;

    if (chunk.seq < nextSeq) {
      return;
    }

    this.forwardedNextSeqByTerminalId.set(terminalId, chunk.seq + 1);
    this.options.hub.sendTerminalClientMessage(terminalId, {
      type: "output",
      chunk: toTerminalOutputChunk(chunk),
    });
  }

  private completePendingAttach(
    pending: PendingTerminalAttachKey,
    message: TerminalReplayMessage,
  ): void {
    const current = getTerminalById(this.options.db, pending.terminalId);

    if (!current) {
      this.outputFlow.removeClient(pending.terminalId, pending.socket);
      this.options.hub.unregisterTerminalClient(
        pending.terminalId,
        pending.socket,
      );
      this.sendTerminalSocketError({
        socket: pending.socket,
        code: "terminal_not_found",
        message: "Terminal session not found",
      });

      return;
    }

    this.options.hub.registerTerminalClient(current.id, pending.socket);
    this.setOutputFlowClientState(current.id, pending.socket, message.nextSeq);
    this.forwardedNextSeqByTerminalId.set(
      current.id,
      Math.max(
        this.forwardedNextSeqByTerminalId.get(current.id) ?? 0,
        message.nextSeq,
      ),
    );
    this.options.hub.sendTerminalSocketMessage(pending.socket, {
      type: "attached",
      session: toTerminalSession(current),
      replayStartSeq: message.replayStartSeq,
      nextSeq: message.nextSeq,
    });

    for (const chunk of message.chunks) {
      this.options.hub.sendTerminalSocketMessage(pending.socket, {
        type: "output",
        chunk: toTerminalOutputChunk(chunk),
      });
    }
  }

  private setOutputFlowClientState(
    terminalId: string,
    socket: TerminalClientSocket,
    nextSeq: number,
  ): void {
    const visible = this.outputAckSocketVisibility.get(socket);

    this.outputFlow.setClientState(terminalId, socket, {
      acknowledgesOutput: visible !== undefined,
      nextSeq,
      visible: visible ?? false,
    });
  }

  private rejectPendingOpenForTerminal(
    args: RejectPendingOpenForTerminalArgs,
  ): void {
    this.pendingOpens.failAllMatching(
      (pending) =>
        pending.daemonSessionId === args.daemonSessionId &&
        pending.terminalId === args.terminalId,
      new ApiError(args.status, args.code, args.message),
    );
  }

  private rejectPendingReadersForTerminal(
    args: RejectPendingAttachesForTerminalArgs,
  ): void {
    const error = new ApiError(409, args.code, args.message);

    for (const pending of [this.pendingAttaches, this.pendingOutputReads]) {
      pending.failAllMatching(
        (entry) => entry.terminalId === args.terminalId,
        error,
      );
    }
  }

  private failTerminalAttach(
    pending: PendingTerminalAttachKey,
    error: Error,
  ): void {
    if (error === TERMINAL_ATTACH_CANCELLED) {
      return;
    }

    this.outputFlow.removeClient(pending.terminalId, pending.socket);
    this.options.hub.unregisterTerminalClient(
      pending.terminalId,
      pending.socket,
    );
    this.sendTerminalSocketError({
      socket: pending.socket,
      code:
        error instanceof ApiError ? error.body.code : "terminal_attach_failed",
      message: error instanceof ApiError ? error.body.message : error.message,
    });
  }

  private sendTerminalSocketError(args: SendTerminalSocketErrorArgs): void {
    this.options.hub.sendTerminalSocketMessage(args.socket, {
      type: "error",
      code: args.code,
      message: args.message,
    });
  }

  private notifyTerminalSessionChanged(
    session: Pick<TerminalSessionRow, "threadId">,
  ): void {
    if (session.threadId !== null) {
      this.options.hub.notifyThread(
        session.threadId,
        ["terminals-changed"],
        audienceForThread(this.options.db, session.threadId),
      );
    }
  }
}
