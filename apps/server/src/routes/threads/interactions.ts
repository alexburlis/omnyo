import {
  INBOX_CALLER_THREAD_HEADER,
  PLUGIN_INTERACTION_MAX_PAYLOAD_BYTES,
} from "@omnyo/domain";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import { z } from "zod";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  getRequestPrincipal,
  getVerifiedCallerThreadId,
} from "../../request-context.js";
import { requirePublicThread } from "../../services/lib/entity-lookup.js";

const pendingInteractionIdSchema = z
  .string()
  .regex(/^pint_[23456789abcdefghijkmnpqrstuvwxyz]{10}$/);

function parsePendingInteractionId(rawInteractionId: string): string {
  const parsedInteractionId =
    pendingInteractionIdSchema.safeParse(rawInteractionId);

  if (!parsedInteractionId.success) {
    throw new ApiError(
      400,
      "invalid_request",
      "Invalid pending interaction id",
    );
  }

  return parsedInteractionId.data;
}

function resolveInteractionCallerThreadId(
  context: Parameters<typeof getVerifiedCallerThreadId>[0],
): string | null {
  const rawCallerThreadId = getVerifiedCallerThreadId(context) ?? null;

  if (rawCallerThreadId === null) {
    return null;
  }

  const trimmed = rawCallerThreadId.trim();

  if (trimmed.length === 0) {
    throw new ApiError(
      400,
      "invalid_request",
      `${INBOX_CALLER_THREAD_HEADER} must not be empty`,
    );
  }

  return trimmed;
}

export function registerThreadInteractionRoutes(
  app: Hono,
  deps: AppDeps,
): void {
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });

  const routes = publicApiRoutes.threads;

  get(routes.interactions, (context) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    return context.json(
      deps.pendingInteractions.listPendingThreadInteractions(thread.id),
    );
  });

  get(routes.interaction, (context) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    return context.json(
      deps.pendingInteractions.getThreadInteraction({
        threadId: thread.id,
        interactionId: parsePendingInteractionId(
          context.req.param("interactionId"),
        ),
      }),
    );
  });

  post(routes.resolveInteraction, (context, payload) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    return context.json(
      deps.pendingInteractions.resolvePendingInteraction({
        callerThreadId: resolveInteractionCallerThreadId(context),
        threadId: thread.id,
        interactionId: parsePendingInteractionId(
          context.req.param("interactionId"),
        ),
        resolution: payload,
      }),
    );
  });

  post(routes.respondToInteraction, async (context, payload) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    if (
      Buffer.byteLength(JSON.stringify(payload.value), "utf8") >
      PLUGIN_INTERACTION_MAX_PAYLOAD_BYTES
    ) {
      throw new ApiError(
        413,
        "invalid_request",
        "Interaction response exceeds 64 KiB",
      );
    }

    return context.json(
      await deps.pendingInteractions.respondToInteraction({
        callerThreadId: resolveInteractionCallerThreadId(context),
        threadId: thread.id,
        interactionId: parsePendingInteractionId(
          context.req.param("interactionId"),
        ),
        value: payload.value,
      }),
    );
  });

  post(routes.cancelInteraction, (context) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    return context.json(
      deps.pendingInteractions.cancelPluginInteraction({
        callerThreadId: resolveInteractionCallerThreadId(context),
        threadId: thread.id,
        interactionId: parsePendingInteractionId(
          context.req.param("interactionId"),
        ),
        reason: "user",
      }),
    );
  });
}
