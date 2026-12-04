import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import { ApiError } from "../errors.js";
import { browserRequestProblem } from "../browser-request-guard.js";
import { getRequestPrincipal } from "../request-context.js";
import { callHostOnlineRpc } from "../services/hosts/online-rpc.js";
import type { AppDeps } from "../types.js";

const TERMINAL_FOREGROUND_TIMEOUT_MS = 5_000;

export function registerTerminalRoutes(app: Hono, deps: AppDeps): void {
  const { get, patch, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });

  const routes = publicApiRoutes.terminals;

  get(routes.list, (context, query) => {
    const sessions = deps.terminalSessions.listTerminals({
      ownerUserId: getRequestPrincipal(context).userId,
      query,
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

    const session = await deps.terminalSessions.createTerminal({
      ownerUserId: getRequestPrincipal(context).userId,
      payload,
    });

    return context.json(session, 201);
  });

  get(routes.get, (context) => {
    const session = deps.terminalSessions.getTerminal({
      ownerUserId: getRequestPrincipal(context).userId,
      terminalId: context.req.param("terminalId"),
    });

    return context.json(session);
  });

  patch(routes.update, (context, payload) => {
    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (problem !== null) {
      throw new ApiError(problem.status, "forbidden_origin", problem.error);
    }

    const session = deps.terminalSessions.renameTerminal({
      ownerUserId: getRequestPrincipal(context).userId,
      payload,
      terminalId: context.req.param("terminalId"),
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

    const session = await deps.terminalSessions.restartTerminal({
      ownerUserId: getRequestPrincipal(context).userId,
      terminalId: context.req.param("terminalId"),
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

    const session = await deps.terminalSessions.closeTerminal({
      ownerUserId: getRequestPrincipal(context).userId,
      payload,
      terminalId: context.req.param("terminalId"),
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

    const session = deps.terminalSessions.sendTerminalInput({
      ownerUserId: getRequestPrincipal(context).userId,
      payload,
      terminalId: context.req.param("terminalId"),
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

    const session = deps.terminalSessions.resizeTerminal({
      ownerUserId: getRequestPrincipal(context).userId,
      payload,
      terminalId: context.req.param("terminalId"),
    });

    return context.json(session);
  });

  get(routes.foreground, async (context) => {
    const session = deps.terminalSessions.getTerminal({
      ownerUserId: getRequestPrincipal(context).userId,
      terminalId: context.req.param("terminalId"),
    });

    if (session.status !== "running") return context.json({ state: "idle" });

    const foreground = await callHostOnlineRpc(deps, {
      hostId: session.hostId,
      timeoutMs: TERMINAL_FOREGROUND_TIMEOUT_MS,
      command: { type: "terminal.foreground", terminalId: session.id },
    });

    return context.json(foreground);
  });

  get(routes.output, async (context, query) => {
    const output = await deps.terminalSessions.readTerminalOutput({
      ownerUserId: getRequestPrincipal(context).userId,
      query,
      terminalId: context.req.param("terminalId"),
    });

    return context.json(output);
  });
}
