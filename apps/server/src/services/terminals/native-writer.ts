import {
  activeNativeWriters,
  assertNativeSessionScope,
  assertNativeTerminalScope,
  canonicalNativeId,
  compareNativeWriter,
  getEnvironment,
  getThread,
  nativeWriter,
  nextWriterOperation,
  releaseNativeWriter,
  sameWriterOperation,
  type WriterOperation,
  type DbQueryConnection,
  type NativeWriter,
  type NativeWriterScope,
} from "@omnyo/db";
import type { HostDaemonRpcCommand } from "@omnyo/host-daemon-contract";
import { ApiError } from "../../errors.js";

export function writerBusy(): never {
  throw new ApiError(
    409,
    "native_writer_busy",
    "A chat or terminal still owns this session. Check the handoff before trying again.",
  );
}

export function assertNativeScope(
  db: DbQueryConnection,
  scope: NativeWriterScope,
) {
  const thread = getThread(db, scope.threadId);
  const env = getEnvironment(db, scope.environmentId);

  if (
    !thread ||
    !env ||
    thread.ownerUserId !== scope.ownerUserId ||
    thread.deletedAt !== null ||
    thread.providerId !== scope.providerId ||
    thread.environmentId !== scope.environmentId ||
    env.status !== "ready" ||
    env.hostId !== scope.hostId ||
    env.projectId !== thread.projectId ||
    env.path !== scope.cwd ||
    (thread.claudeProfileBinding?.profileId ?? null) !== scope.profileId
  )
    writerBusy();
}

export function nativeTerminalReadable(
  db: DbQueryConnection,
  terminalId: string,
  reader?: string,
) {
  const [writer] = activeNativeWriters(db, { terminalId });

  if (!writer) return true;

  if (
    !("terminalId" in writer) ||
    (reader !== undefined && writer.ownerUserId !== reader)
  )
    return false;

  try {
    assertNativeScope(db, writer);
    assertNativeTerminalScope(
      db,
      { ...writer, sourceProviderThreadId: writer.sourceNativeId },
      writer.ownerUserId,
      writer.cwd,
    );

    return true;
  } catch {
    return false;
  }
}

export function reserveChatWriter(
  db: DbQueryConnection,
  hostId: string,
  command: HostDaemonRpcCommand,
) {
  if (command.type !== "turn.submit" && command.type !== "thread.start") return;

  if (command.type === "thread.start") {
    const source = command.fork?.sourceProviderThreadId;

    const writer =
      source &&
      nativeWriter(db, {
        hostId,
        providerId: command.providerId,
        sourceProviderThreadId: source,
      });

    if (
      (writer && writer.phase !== "available") ||
      activeNativeWriters(db, { threadId: command.threadId }).length
    )
      writerBusy();

    return;
  }

  const context = command.resumeContext;

  if (context.providerId !== "codex" && context.providerId !== "claude-code")
    return;

  const key = {
    hostId,
    providerId: context.providerId,
    sourceProviderThreadId: canonicalNativeId(context.providerThreadId),
  };

  const existing = nativeWriter(db, key);
  const proofs = command.bridgeLaunch.providerOptions.terminalContinuations;

  if (!existing && (!Array.isArray(proofs) || proofs.length === 0)) {
    if (
      activeNativeWriters(db, { threadId: command.threadId }).some(
        (w) => !("action" in w) || w.action !== "fork",
      )
    )
      writerBusy();

    return;
  }

  const thread = getThread(db, command.threadId);

  if (!thread) writerBusy();

  const next: NativeWriter = {
    ...key,
    ...nextWriterOperation(existing),
    threadId: command.threadId,
    environmentId: command.environmentId,
    profileId: context.claudeProfileBinding?.profileId ?? null,
    cwd: context.workspaceContext.workspacePath,
    ownerUserId: thread.ownerUserId,
    phase: "chat",
    requestId: command.requestId,
    turnId: null,
  };

  assertNativeScope(db, next);

  try {
    assertNativeSessionScope(db, key, next.ownerUserId, next.cwd);
  } catch {
    writerBusy();
  }

  if (
    existing?.phase === "chat" &&
    existing.threadId === command.threadId &&
    existing.environmentId === next.environmentId &&
    existing.profileId === next.profileId &&
    existing.ownerUserId === next.ownerUserId &&
    command.target.mode === "steer" &&
    existing.turnId !== null &&
    existing.turnId === command.target.expectedTurnId
  )
    return;

  if (existing && existing.phase !== "available") writerBusy();

  if (!compareNativeWriter(db, existing, next)) writerBusy();
}

export function acceptChatWriter(
  db: DbQueryConnection,
  threadId: string,
  requestId: string,
  turnId: string,
) {
  for (const w of activeNativeWriters(db, { threadId })) {
    if (w.phase === "chat" && w.requestId === requestId && w.turnId === null)
      compareNativeWriter(db, w, { ...w, turnId });
  }
}

export function completeChatWriter(
  db: DbQueryConnection,
  threadId: string,
  turnId: string,
) {
  for (const w of activeNativeWriters(db, { threadId })) {
    if (w.phase === "chat" && w.turnId === turnId) releaseNativeWriter(db, w);
  }
}

export function observeTerminalExit(
  db: DbQueryConnection,
  hostId: string,
  terminalId: string,
  operation: WriterOperation,
) {
  const [w] = activeNativeWriters(db, { terminalId });

  if (
    w?.phase !== "terminal" ||
    w.hostId !== hostId ||
    !sameWriterOperation(w, operation)
  )
    return false;

  return compareNativeWriter(db, w, { ...w, phase: "synchronizing" });
}
