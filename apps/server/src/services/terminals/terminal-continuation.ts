import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";
import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  activeNativeWriters,
  assertNativeTerminalScope,
  canonicalNativeId,
  compareNativeWriter,
  consumeNativeForkPreview,
  findNativeSessionClaim,
  getLatestThreadSequence,
  getLastStoredTurnRequestEvent,
  getNativeThreadImport,
  listNativeSessionClaims,
  getSessionById,
  insertConstructedThreadEventsInTransaction,
  nativeWriter,
  nextWriterOperation,
  queuedThreadMessages,
  releaseNativeWriter,
  type NativeWriter,
  type NativeWriterScope,
} from "@omnyo/db";
import type { VerifiedNativeTranscript } from "@omnyo/host-daemon-contract";
import {
  nativeHistoryTurnSchema,
  type TerminalContinuationRequest,
  type TerminalContinuationResponse,
} from "@omnyo/server-contract";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { audienceForUser } from "../../ws/audience.js";
import { callHostOnlineRpc } from "../hosts/online-rpc.js";
import {
  requirePublicThread,
  requireProject,
  requireReadyEnvironment,
} from "../lib/entity-lookup.js";
import { resolveBridgeLaunchForProviderId } from "../system/provider-bridge-launch.js";
import { assertHostAllowsExecutionForUser } from "../threads/thread-host-admission.js";
import {
  requireDispatchableProviderThreadId,
  parseStoredTurnRequestEvent,
} from "../threads/thread-events.js";
import { buildNativeImportHistoryRows } from "../threads/native-import-history.js";
import { assertNativeScope, writerBusy } from "./native-writer.js";

function unavailable(reason: string): TerminalContinuationResponse {
  return { phase: "unavailable", reason };
}

function denied(): never {
  throw new ApiError(
    404,
    "native_session_unavailable",
    "This session is unavailable.",
  );
}

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function scopeFor(deps: AppDeps, threadId: string, ownerUserId: string) {
  const thread = requirePublicThread(deps.db, threadId, ownerUserId);

  if (
    thread.ownerUserId !== ownerUserId ||
    thread.archivedAt !== null ||
    !thread.environmentId
  )
    denied();

  const env = requireReadyEnvironment(
    deps.db,
    thread.environmentId,
    ownerUserId,
  );

  requireProject(deps.db, env.projectId, ownerUserId);
  const hostId = env.hostId;
  assertHostAllowsExecutionForUser(deps, {
    hostId,
    ownerUserId,
    ownerOnly: true,
  });

  if (thread.providerId !== "codex" && thread.providerId !== "claude-code")
    denied();
  const providerId: "codex" | "claude-code" = thread.providerId;
  const source = requireDispatchableProviderThreadId(deps, threadId);

  if (!source || !z.uuid().safeParse(source).success) denied();
  const key = { hostId, providerId, sourceProviderThreadId: source };
  const imported = getNativeThreadImport(deps.db, threadId);

  try {
    const claim = imported
      ? findNativeSessionClaim(deps.db, key, ownerUserId, imported.sourcePath)
      : listNativeSessionClaims(deps.db, key, ownerUserId).find(
          (row) =>
            canonicalNativeId(row.sourceProviderThreadId) ===
            canonicalNativeId(source),
        );

    if (!claim || claim.threadId !== threadId) denied();
    assertNativeTerminalScope(deps.db, key, ownerUserId, env.path);
  } catch {
    denied();
  }

  const scope: NativeWriterScope = {
    ...key,
    sourceProviderThreadId: canonicalNativeId(source),
    threadId,
    ownerUserId,
    environmentId: env.id,
    cwd: env.path,
    profileId: thread.claudeProfileBinding?.profileId ?? null,
  };

  assertNativeScope(deps.db, scope);
  const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

  const session =
    sessionId === null ? null : getSessionById(deps.db, { sessionId });

  if (deps.providerRegistry.disabledProviderIds().has(providerId)) denied();
  const provider = deps.providerRegistry.get(providerId);

  return {
    scope,
    providerId,
    session,
    thread,
    provider,
    registryRevision: deps.providerRegistry.getRegistrationRevision(),
  };
}

type Context = ReturnType<typeof scopeFor>;

function current(deps: AppDeps, context: Context) {
  const { scope } = context;
  const now = scopeFor(deps, scope.threadId, scope.ownerUserId);

  if (
    digest(now.scope) !== digest(scope) ||
    now.registryRevision !== context.registryRevision ||
    now.session?.id !== context.session?.id ||
    !now.session ||
    now.session.status !== "active" ||
    now.session.leaseExpiresAt <= Date.now() ||
    now.session.protocolVersion < 273
  )
    writerBusy();

  return now;
}

function checkActions(context: Context, version: string) {
  const declaration = context.provider?.bridgeOptions.terminalContinuations;

  const parsed = z
    .array(
      z
        .object({
          version: z.string(),
          actions: z.array(z.enum(["resume", "fork"])),
        })
        .strict(),
    )
    .safeParse(declaration);

  const actions = parsed.success
    ? (parsed.data.find((p) => p.version === version)?.actions ?? [])
    : [];

  return {
    canResume: actions.includes("resume"),
    canFork: context.providerId === "claude-code" && actions.includes("fork"),
  };
}

async function inspectContinuation(
  deps: AppDeps,
  context: Context,
  from: string | null,
  nativeId: string,
) {
  const { scope, session, providerId } = context;
  const bridge = resolveBridgeLaunchForProviderId(deps, providerId);

  if (!bridge || bridge.pluginId !== "provider-" + providerId || !session)
    return null;

  const result = await callHostOnlineRpc(deps, {
    hostId: scope.hostId,
    expectedSessionId: session.id,
    timeoutMs: 15000,
    command: {
      type: "host.native_transcript_v1",
      provider: providerId,
      bridgeLaunch: { ...bridge, providerOptions: {}, envPassthrough: [] },
      workspaceContext: { workspacePath: scope.cwd },
      sourceId: scope.sourceProviderThreadId,
      nativeId,
      from,
    },
  }).catch(() => null);

  current(deps, context);

  return result?.status === "verified" ? result : null;
}

function queued(deps: AppDeps, threadId: string) {
  return deps.db
    .select({
      id: queuedThreadMessages.id,
      content: queuedThreadMessages.content,
      updatedAt: queuedThreadMessages.updatedAt,
      model: queuedThreadMessages.model,
      order: queuedThreadMessages.sortKey,
      permissionMode: queuedThreadMessages.permissionMode,
    })
    .from(queuedThreadMessages)
    .where(eq(queuedThreadMessages.threadId, threadId))
    .orderBy(queuedThreadMessages.id)
    .all();
}

type TerminalWriter = Extract<NativeWriter, { terminalId: string }>;

function projection(
  deps: AppDeps,
  c: Context,
  writer: TerminalWriter,
): TerminalContinuationResponse {
  const { scope, providerId } = c;

  if (
    writer.providerId !== scope.providerId ||
    writer.environmentId !== scope.environmentId ||
    writer.cwd !== scope.cwd ||
    writer.profileId !== scope.profileId ||
    writer.sourceNativeId !== scope.sourceProviderThreadId ||
    writer.threadId !== scope.threadId ||
    writer.ownerUserId !== scope.ownerUserId ||
    writer.hostId !== scope.hostId
  )
    denied();

  const terminal = deps.terminalSessions.getTerminal({
    ownerUserId: scope.ownerUserId,
    terminalId: writer.terminalId,
  });

  const drafts = writer.action === "resume" ? queued(deps, scope.threadId) : [];

  const live =
    c.session?.id === writer.daemonSessionId &&
    terminal.status === "running" &&
    c.session?.status === "active" &&
    c.session.leaseExpiresAt > Date.now() &&
    c.session.protocolVersion >= 273 &&
    terminal.hostId === writer.hostId &&
    terminal.threadId === scope.threadId;

  return {
    phase:
      writer.phase === "terminal"
        ? live
          ? "live"
          : "uncertain"
        : writer.phase,
    provider: providerId,
    revision: digest([writer, drafts]),
    writer: writer.action === "fork" ? "Independent fork" : "Terminal",
    account: "Verified CLI account",
    cwd: writer.cwd,
    version: writer.version,
    bytes: Number(writer.boundary.split(":")[0]),
    canResume: false,
    canFork: false,
    queued: drafts.length,
    terminal,
  };
}

function synchronize(
  deps: AppDeps,
  c: Context,
  w: TerminalWriter,
  result: VerifiedNativeTranscript,
) {
  const { scope } = c;

  if (
    w.version !== result.version ||
    result.accountDigest !== w.accountDigest ||
    (result.turns.length > 0 && result.boundary === w.boundary) ||
    new Set(result.turns.map((t) => t.id)).size !== result.turns.length
  )
    writerBusy();
  const rows: import("@omnyo/db").ConstructedThreadEventInput[] = [];

  if (w.action === "resume" && result.turns.length) {
    const last = getLastStoredTurnRequestEvent(deps.db, scope.threadId);

    if (!last) writerBusy();
    const request = parseStoredTurnRequestEvent(last);

    if (!request.execution) writerBusy();

    const turns = result.turns.map((t) =>
      nativeHistoryTurnSchema.parse({
        userText: t.userText,
        startedAt: t.startedAt,
        completedAt: t.completedAt,
        status: "completed",
        items: [
          { type: "agentMessage", id: "term-" + t.id, text: t.assistantText },
        ],
      }),
    );

    rows.push(
      ...buildNativeImportHistoryRows({
        cwd: scope.cwd,
        execution: request.execution,
        sourceProviderThreadId: scope.sourceProviderThreadId,
        threadId: scope.threadId,
        turns,
        turnPrefix: "term-" + w.operationId,
      }),
    );
  }

  const review = { ...w, phase: "review" as const, boundary: result.boundary };
  deps.db.transaction(
    (tx) => {
      current(deps, c);

      if (!compareNativeWriter(tx, w, review)) writerBusy();

      if (rows.length)
        insertConstructedThreadEventsInTransaction(tx, {
          rows,
          targetEnvironmentId: scope.environmentId,
          targetThreadId: scope.threadId,
        });
    },
    { behavior: "immediate" },
  );

  if (rows.length)
    deps.hub.notifyThread(
      scope.threadId,
      ["events-appended"],
      audienceForUser(scope.ownerUserId),
      {
        timelineSequence: getLatestThreadSequence(deps.db, {
          threadId: scope.threadId,
        }),
        eventTypes: [...new Set(rows.map((r) => r.type))],
      },
    );

  return projection(deps, c, review);
}

export async function terminalContinuation(
  deps: AppDeps,
  threadId: string,
  ownerUserId: string,
  request: TerminalContinuationRequest,
): Promise<TerminalContinuationResponse> {
  const c = scopeFor(deps, threadId, ownerUserId);
  const { scope, session, providerId } = c;

  const active = activeNativeWriters(deps.db, { threadId }).find(
    (w): w is TerminalWriter => "terminalId" in w,
  );

  if (active) {
    const show = projection(deps, c, active);

    if (
      request.action === "preview" &&
      show.phase === "uncertain" &&
      session?.status === "active" &&
      session.protocolVersion >= 273
    ) {
      try {
        await deps.terminalSessions.verifyNativeWriter({
          ownerUserId,
          terminalId: active.terminalId,
          daemonSessionId: session.id,
        });
      } catch {
        current(deps, c);

        return show;
      }

      current(deps, c);
      const reconciled = nativeWriter(deps.db, active);

      if (
        !reconciled ||
        !("terminalId" in reconciled) ||
        reconciled.operationId !== active.operationId
      )
        writerBusy();

      return projection(deps, c, reconciled);
    }

    if (request.action === "preview") return show;

    if (show.phase === "unavailable" || show.revision !== request.revision)
      writerBusy();
    current(deps, c);

    if (request.action === "return" && active.phase === "review") {
      if (show.queued && !request.reviewed) writerBusy();

      const check = await inspectContinuation(
        deps,
        c,
        active.boundary,
        active.sourceProviderThreadId,
      );

      if (
        !check ||
        check.turns.length ||
        check.boundary !== active.boundary ||
        check.accountDigest !== active.accountDigest ||
        check.version !== active.version
      )
        writerBusy();

      if (
        digest([
          active,
          active.action === "resume" ? queued(deps, scope.threadId) : [],
        ]) !== show.revision ||
        !releaseNativeWriter(deps.db, active)
      )
        writerBusy();

      if (show.queued)
        requestQueuedMessageDispatch(deps, { kind: "thread-ready", threadId });

      return unavailable(
        show.queued
          ? "Chat has control. Reviewed messages can send."
          : "Chat has control. No message was sent.",
      );
    }

    if (request.action !== "synchronize" || active.phase !== "synchronizing")
      writerBusy();

    const result = await inspectContinuation(
      deps,
      c,
      active.boundary,
      active.sourceProviderThreadId,
    );

    if (!result) writerBusy();

    return synchronize(deps, c, active, result);
  }

  if (
    scope.profileId ||
    !session ||
    session.protocolVersion < 273 ||
    session.status !== "active"
  )
    return unavailable(
      "Use a connected machine with a verified default account and terminal support.",
    );

  if (
    !Array.isArray(c.provider?.bridgeOptions.terminalContinuations) ||
    !c.provider.bridgeOptions.terminalContinuations.length
  )
    return unavailable(
      "No installed version has passed the continuation check. Chat keeps control.",
    );

  const observed = await inspectContinuation(
    deps,
    c,
    null,
    scope.sourceProviderThreadId,
  );

  if (!observed)
    return unavailable(
      "Could not verify the account, directory and transcript.",
    );
  const policy = checkActions(c, observed.version);
  const existing = nativeWriter(deps.db, scope);
  const fresh = current(deps, c);

  const ready =
    fresh.thread.status === "idle" &&
    (!existing || existing.phase === "available");

  const revision = digest([
    scope,
    existing,
    observed,
    session.id,
    c.registryRevision,
  ]);

  if (request.action === "preview") {
    return {
      ...policy,
      revision,
      phase: ready ? "ready" : "waiting",
      provider: providerId,
      writer: "Chat",
      account: "Verified CLI account",
      cwd: scope.cwd,
      version: observed.version,
      bytes: Number(observed.boundary.split(":")[0]),
      queued: queued(deps, threadId).length,
      terminal: null,
    };
  }

  if (!ready || request.revision !== revision) writerBusy();
  const action = request.action;

  if (
    (action !== "resume" && action !== "fork") ||
    !(action === "resume" ? policy.canResume : policy.canFork)
  )
    writerBusy();

  const target =
    action === "resume"
      ? scope
      : { ...scope, sourceProviderThreadId: randomUUID() };

  const argv =
    providerId === "codex"
      ? ["codex", "resume", scope.sourceProviderThreadId]
      : [
          "claude",
          "--resume",
          scope.sourceProviderThreadId,
          ...(action === "fork"
            ? ["--fork-session", "--session-id", target.sourceProviderThreadId]
            : []),
        ];

  const sessionResult = await deps.terminalSessions.createTerminal({
    ownerUserId,
    payload: {
      target: { kind: "thread", threadId },
      title:
        "Native session · " +
        (action === "fork" ? "Independent fork" : "Terminal writer"),
      cols: 100,
      rows: 30,
      start: { mode: "argv", argv },
    },
    reserveWriter: ({ terminalId, daemonSessionId }) =>
      deps.db.transaction(
        (tx) => {
          const live = current(deps, c);

          if (
            live.thread.status !== "idle" ||
            session.id !== daemonSessionId ||
            activeNativeWriters(tx, { threadId }).some(
              (w) => "terminalId" in w,
            ) ||
            digest(nativeWriter(tx, scope)) !== digest(existing)
          )
            writerBusy();

          if (
            action === "fork" &&
            !consumeNativeForkPreview(tx, scope, existing)
          )
            writerBusy();
          const prior = action === "resume" ? existing : null;

          const writer: TerminalWriter = {
            ...target,
            sourceNativeId: scope.sourceProviderThreadId,
            ...nextWriterOperation(prior),
            phase: "terminal",
            action,
            terminalId,
            daemonSessionId,
            version: observed.version,
            accountDigest: observed.accountDigest,
            boundary: observed.boundary,
          };

          if (!compareNativeWriter(tx, prior, writer)) writerBusy();

          return writer;
        },
        { behavior: "immediate" },
      ),
  });

  const writer = nativeWriter(deps.db, target);

  if (
    !writer ||
    !("terminalId" in writer) ||
    writer.terminalId !== sessionResult.id
  )
    writerBusy();

  return projection(deps, c, writer);
}
