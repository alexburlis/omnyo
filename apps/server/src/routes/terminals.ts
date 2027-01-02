import { inboxActorFromHeaders } from "../services/inbox/actor.js";
import { canYield } from "../services/inbox/yield-boundary.js";
import { getEnvironment, getThread } from "@omnyo/db";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import {
  requireReadyEnvironment,
  requirePublicThread,
} from "../services/lib/entity-lookup.js";
import { ApiError } from "../errors.js";
import { browserRequestProblem } from "../browser-request-guard.js";
import {
  assertHostAllowedForCaller,
  getCallerHostScope,
  getLaunchingThreadId,
  getRequestPrincipal,
} from "../request-context.js";
import {
  requestMachineAccess,
  bindMachineCommand,
} from "../services/hosts/machine-access.js";
import { callHostOnlineRpc } from "../services/hosts/online-rpc.js";
import {
  hasRemoteCommandAccess,
  remoteCommandThreadId,
} from "../services/terminals/remote-command-grant.js";
import type { AppDeps } from "../types.js";

const TERMINAL_FOREGROUND_TIMEOUT_MS = 5_000;

export function registerTerminalRoutes(app: Hono, deps: AppDeps): void {
  const { get, patch, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });

  const routes = publicApiRoutes.terminals;

  const resolveHostIdForThread = (threadId: string): string | null => {
    const thread = getThread(deps.db, threadId);

    if (!thread?.environmentId) return null;

    return getEnvironment(deps.db, thread.environmentId)?.hostId ?? null;
  };

  const assertTerminalHostAllowed = (
    context: Parameters<typeof hasRemoteCommandAccess>[0],
    ownerUserId: string,
    terminalId: string,
    action: string,
    access: "host" | "command" = "host",
  ) =>
    deps.terminalSessions.getTerminal({
      ownerUserId,
      terminalId,
      assertAccess: (session) => {
        if (
          access === "command" &&
          hasRemoteCommandAccess(context, deps, session)
        )
          return;
        assertHostAllowedForCaller(context, session.hostId, action);
      },
    });

  get(routes.list, (context, query) => {
    const targetHostId =
      query.hostId ??
      (query.environmentId !== undefined
        ? (getEnvironment(deps.db, query.environmentId)?.hostId ?? null)
        : query.threadId !== undefined
          ? resolveHostIdForThread(query.threadId)
          : null);

    if (targetHostId !== null) {
      assertHostAllowedForCaller(context, targetHostId, "list terminals");
    }

    const scope = getCallerHostScope(context);

    const sessions = deps.terminalSessions.listTerminals({
      ownerUserId: getRequestPrincipal(context).userId,
      query,
      canViewThreadSession: (session) =>
        !scope ||
        scope.allowedHostIds.has(session.hostId) ||
        hasRemoteCommandAccess(context, deps, session),
    });

    return context.json({ sessions });
  });

  post(routes.create, async (context, payload) => {
    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (problem !== null) {
      throw new ApiError(problem.status, "forbidden_origin", problem.error);
    }

    if (
      payload.target.kind === "thread" &&
      payload.start &&
      payload.start.mode !== "shell"
    ) {
      const actor = inboxActorFromHeaders((name) => context.req.header(name));

      if (
        actor.kind === "thread" &&
        actor.threadId === payload.target.threadId
      ) {
        const caller = getThread(deps.db, actor.threadId);

        if (
          caller &&
          canYield(deps.db, caller.providerId) !==
            (payload.explicitWaitVersion === 1)
        ) {
          throw new ApiError(
            409,
            "invalid_request",
            "Wait capability changed. Update the CLI and check wait status before starting the command.",
          );
        }
      }
    }

    const ownerUserId = getRequestPrincipal(context).userId;
    const { target, start } = payload;

    const workspace =
      target.kind === "environment"
        ? requireReadyEnvironment(deps.db, target.environmentId, ownerUserId)
        : undefined;

    const targetHostId =
      target.kind === "host_path"
        ? target.hostId
        : target.kind === "thread"
          ? resolveHostIdForThread(target.threadId)
          : workspace?.hostId;

    const singleCommand =
      target.kind !== "thread" &&
      (start?.mode === "command" || start?.mode === "argv");

    const legacyThreadId =
      singleCommand && target.kind === "host_path"
        ? remoteCommandThreadId(context, deps, target.hostId)
        : null;

    const previous =
      singleCommand && payload.admission
        ? deps.terminalSessions.existingManagedCommand(
            ownerUserId,
            payload.admission.operationId,
          )
        : null;

    const boundThreadId =
      previous &&
      previous.hostId === targetHostId &&
      hasRemoteCommandAccess(context, deps, previous)
        ? previous.threadId
        : null;

    let approved = null;

    if (singleCommand && targetHostId && !legacyThreadId && !boundThreadId) {
      const command =
        start.mode === "argv" ? JSON.stringify(start.argv) : start.command;

      const cwd = target.kind === "host_path" ? target.cwd : workspace?.path;
      approved = await requestMachineAccess(
        context,
        deps,
        targetHostId,
        "command",
        `Working directory: ${cwd ? JSON.stringify(cwd) : "default"}\n${command}`,
        workspace,
      );
    }

    const commandThreadId =
      legacyThreadId ?? boundThreadId ?? approved?.threadId ?? null;

    if (targetHostId != null && commandThreadId === null) {
      assertHostAllowedForCaller(context, targetHostId, "create terminals");
    }

    const initiator = payload.admission ? getLaunchingThreadId(context) : null;

    if (initiator) {
      requirePublicThread(deps.db, initiator, ownerUserId);

      if (
        (commandThreadId && initiator !== commandThreadId) ||
        (target.kind === "thread" && target.threadId !== initiator)
      )
        throw new ApiError(
          403,
          "command_owner_mismatch",
          "Managed commands must belong to their initiating chat.",
        );
    }

    const session = await deps.terminalSessions.createTerminal({
      ownerUserId,
      payload,
      remoteCommandThreadId: commandThreadId ?? initiator,
      ...(payload.admission
        ? {
            bind: approved
              ? (id: string) => bindMachineCommand(deps, id, approved)
              : undefined,
            check: (row) => {
              if (initiator)
                requirePublicThread(deps.db, initiator, ownerUserId);

              if (commandThreadId !== null) {
                if (!hasRemoteCommandAccess(context, deps, row))
                  throw new ApiError(
                    403,
                    "command_access_revoked",
                    "Command access is no longer available.",
                  );
              } else
                assertHostAllowedForCaller(
                  context,
                  row.hostId,
                  "create terminals",
                );
            },
          }
        : {}),
    });

    if (approved && !payload.admission)
      bindMachineCommand(deps, session.id, approved);

    return context.json(session, 201);
  });

  get(routes.get, (context) => {
    const session = assertTerminalHostAllowed(
      context,
      getRequestPrincipal(context).userId,
      context.req.param("terminalId"),
      "read terminals",
      "command",
    );

    return context.json(session);
  });

  patch(routes.update, (context, payload) => {
    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (problem !== null) {
      throw new ApiError(problem.status, "forbidden_origin", problem.error);
    }

    const ownerUserId = getRequestPrincipal(context).userId;
    const terminalId = context.req.param("terminalId");
    assertTerminalHostAllowed(
      context,
      ownerUserId,
      terminalId,
      "update terminals",
    );

    const session = deps.terminalSessions.renameTerminal({
      ownerUserId,
      payload,
      terminalId,
    });

    return context.json(session);
  });

  post(routes.restart, async (context) => {
    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (problem !== null) {
      throw new ApiError(problem.status, "forbidden_origin", problem.error);
    }

    const ownerUserId = getRequestPrincipal(context).userId;
    const terminalId = context.req.param("terminalId");
    assertTerminalHostAllowed(
      context,
      ownerUserId,
      terminalId,
      "restart terminals",
    );

    const session = await deps.terminalSessions.restartTerminal({
      ownerUserId,
      terminalId,
    });

    return context.json(session, 201);
  });

  post(routes.close, async (context, payload) => {
    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (problem !== null) {
      throw new ApiError(problem.status, "forbidden_origin", problem.error);
    }

    const ownerUserId = getRequestPrincipal(context).userId;
    const terminalId = context.req.param("terminalId");
    assertTerminalHostAllowed(
      context,
      ownerUserId,
      terminalId,
      "close terminals",
      "command",
    );

    const session = await deps.terminalSessions.closeTerminal({
      ownerUserId,
      payload,
      terminalId,
    });

    return context.json(session);
  });

  post(routes.input, (context, payload) => {
    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (problem !== null) {
      throw new ApiError(problem.status, "forbidden_origin", problem.error);
    }

    const ownerUserId = getRequestPrincipal(context).userId;
    const terminalId = context.req.param("terminalId");
    assertTerminalHostAllowed(
      context,
      ownerUserId,
      terminalId,
      "send terminal input",
    );

    const session = deps.terminalSessions.sendTerminalInput({
      ownerUserId,
      payload,
      terminalId,
    });

    return context.json(session);
  });

  post(routes.resize, (context, payload) => {
    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (problem !== null) {
      throw new ApiError(problem.status, "forbidden_origin", problem.error);
    }

    const ownerUserId = getRequestPrincipal(context).userId;
    const terminalId = context.req.param("terminalId");
    assertTerminalHostAllowed(
      context,
      ownerUserId,
      terminalId,
      "resize terminals",
    );

    const session = deps.terminalSessions.resizeTerminal({
      ownerUserId,
      payload,
      terminalId,
    });

    return context.json(session);
  });

  get(routes.foreground, async (context) => {
    const session = assertTerminalHostAllowed(
      context,
      getRequestPrincipal(context).userId,
      context.req.param("terminalId"),
      "inspect terminals",
    );

    if (session.status !== "running") return context.json({ state: "idle" });

    const foreground = await callHostOnlineRpc(deps, {
      hostId: session.hostId,
      timeoutMs: TERMINAL_FOREGROUND_TIMEOUT_MS,
      command: { type: "terminal.foreground", terminalId: session.id },
    });

    return context.json(foreground);
  });

  get(routes.output, async (context, query) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const terminalId = context.req.param("terminalId");
    assertTerminalHostAllowed(
      context,
      ownerUserId,
      terminalId,
      "read terminal output",
      "command",
    );

    const output = await deps.terminalSessions.readTerminalOutput({
      ownerUserId,
      query,
      terminalId,
    });

    return context.json(output);
  });
}
