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
  "omnyo--chat-importer": ["preview", "importChat", "hosts", "setLive"],
  "chat-importer": ["preview", "importChat", "hosts", "setLive"],
  "skill-discovery": ["list", "install", "review", "marketplace"],
  "account-pool": ["status.get", "list"],
  "omnyo-account": ["status", "signIn", "signOut"],
  "omnyo--git": ["status", "cleanup"],
  "omnyo--storage-retention": ["status", "settings", "apply"],
};

const ONBOARDING_FIELD_PATTERN = /^[a-z0-9_.-]{1,64}$/iu;

function safeOnboardingField(value: unknown): string | undefined {
  return typeof value === "string" && ONBOARDING_FIELD_PATTERN.test(value)
    ? value
    : undefined;
}

const sharedPluginOperations = ["resource", "stylesheet", "render", "frontend"];

const rpcCodes = [
  "timeout",
  "body_read_failed",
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
  const onboarding = event.contexts?.onboarding;

  if (onboarding && scrubbed.contexts?.diagnostic?.operation === "onboarding") {
    const step = safeOnboardingField(onboarding.step) ?? "unknown";
    const action = safeOnboardingField(onboarding.action) ?? "unknown";
    const provider = safeOnboardingField(onboarding.provider);
    const failureCode = safeOnboardingField(onboarding.failureCode);

    return {
      ...scrubbed,
      contexts: {
        ...scrubbed.contexts,
        onboarding: {
          step,
          action,
          ...(provider ? { provider } : {}),
          ...(failureCode ? { failureCode } : {}),
        },
      },
      fingerprint: [
        ...(scrubbed.fingerprint ?? []),
        "onboarding",
        step,
        action,
        ...(failureCode ? [failureCode] : []),
      ],
    };
  }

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
