import type { Event, ErrorEvent } from "@sentry/core";

export type { Event as BrowserErrorEvent } from "@sentry/core";

import {
  scrubDiagnosticErrorEvent,
  type ErrorReportIdentity,
} from "./error-reporting-privacy.js";

export const SLOW_SHELF_MOVE_MESSAGE = "Slow Shelf move";

export const SHELF_TIMING_DEADLINE_MS = 10_000;

const pageReadMethods: Record<string, readonly string[]> = {
  "team-chat": [
    "bootstrap",
    "channels.join",
    "messages.list",
    "messages.getThread",
    "pins.list",
    "threads.listMine",
    "search.messages",
    "slackImport.getState",
    "Load Team roster",
  ],
  tasks: [
    "getWorkItem",
    "listProjects",
    "listWorkItems",
    "listMilestones",
    "workSession",
    "workSummary",
  ],
  canvas: [
    "access.get",
    "access.list",
    "access.viewer",
    "board.batch",
    "Load canvas section",
    "board.get",
    "mode.get",
    "project.get",
    "project.info",
    "project.link",
    "project.unseen",
    "workspace.get",
  ],
};

const sharedPluginOperations = ["resource", "stylesheet", "render", "frontend"];

const rpcCodes = [
  "timeout",
  "invalid_json",
  "invalid_input",
  "handler_error",
  "invalid_output",
  "non_json_result",
  "unknown_method",
];

export function scrubBrowserErrorEvent(
  event: Event,
  identity: ErrorReportIdentity,
): ErrorEvent {
  const scrubbed = scrubDiagnosticErrorEvent(event, identity);
  const request = event.contexts?.pluginRequest;

  if (request && scrubbed.contexts?.diagnostic?.operation === "plugin") {
    const plugin =
      typeof request.plugin === "string" &&
      Object.hasOwn(pageReadMethods, request.plugin)
        ? request.plugin
        : "other";

    const method =
      typeof request.method === "string" &&
      (sharedPluginOperations.includes(request.method) ||
        pageReadMethods[plugin]?.includes(request.method))
        ? request.method
        : "rpc";

    const code =
      typeof request.code === "string" && rpcCodes.includes(request.code)
        ? request.code
        : undefined;

    return {
      ...scrubbed,
      contexts: {
        ...scrubbed.contexts,
        pluginRequest: { plugin, method, ...(code ? { code } : {}) },
      },
      fingerprint: [
        ...(scrubbed.fingerprint ?? []),
        plugin,
        method,
        ...(code ? [code] : []),
      ],
    };
  }

  const timing = event.contexts?.shelfMove;

  if (event.message !== SLOW_SHELF_MOVE_MESSAGE || timing === undefined)
    return scrubbed;
  const outcome = timing.outcome;

  if (outcome !== "saved" && outcome !== "failed" && outcome !== "pending")
    return scrubbed;
  const shelfMove: Record<string, string | number> = { outcome };

  for (const field of [
    "beforeOptimisticMs",
    "optimisticCommitMs",
    "foregroundFrameMs",
    "requestMs",
    "coordinatorMs",
    "responseStartMs",
    "responseEndMs",
    "totalMs",
  ]) {
    const value: unknown = timing[field];

    if (typeof value === "number" && Number.isFinite(value) && value >= 0)
      shelfMove[field] = Math.round(Math.min(value, SHELF_TIMING_DEADLINE_MS));
  }

  return {
    ...scrubbed,
    message: SLOW_SHELF_MOVE_MESSAGE,
    level: "warning",
    fingerprint: ["slow-shelf-move"],
    contexts: { ...scrubbed.contexts, shelfMove },
  };
}
