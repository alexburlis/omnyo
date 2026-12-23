import type { DbConnection } from "@omnyo/db";
import {
  clientMessageSchema,
  PERSONAL_PROJECT_ID,
  type ChangedMessage,
  type PongMessage,
} from "@omnyo/domain";
import { isWorkspaceOwner, type RequestPrincipal } from "../request-context.js";
import {
  resourceAccessAllowed,
  type ResourceKind,
} from "../services/authz/index.js";
import { parseSocketMessage } from "./decode-payload.js";
import type { NotificationHub } from "./hub.js";
import type { WatchInterestCoordinator } from "./watch-interests.js";

const PONG_MESSAGE: PongMessage = { type: "pong" };

const COMMAND_CATALOG_CATCH_UP_MESSAGE: ChangedMessage = {
  type: "changed",
  entity: "system",
  changes: ["command-catalog-changed"],
};

interface ClientSocket {
  close(code?: number, reason?: string): void;
  send(data: string): void;
}

type ClientSubscribeTarget = Parameters<NotificationHub["subscribe"]>[1];

function isClientSubscriptionAuthorized(
  deps: { db?: DbConnection },
  principal: RequestPrincipal,
  target: ClientSubscribeTarget,
): boolean {
  switch (target.kind) {
    case "system":
    case "host-list":
    case "project-list":
    case "environment-list":
    case "thread-list":
      return true;
    case "host-detail":
      return canView("host", target.hostId);
    case "project-detail":
      return (
        target.projectId === PERSONAL_PROJECT_ID ||
        canView("project", target.projectId)
      );
    case "environment-detail":
      return canView("environment", target.environmentId);

    case "thread-detail":
      return canView("thread", target.threadId);
    default:
      return false;
  }

  function canView(kind: ResourceKind, id: string): boolean {
    return (
      deps.db !== undefined &&
      resourceAccessAllowed(deps.db, { principal, kind, id, action: "view" })
    );
  }
}

export function onClientSocketOpen(
  hub: NotificationHub,
  socket: ClientSocket,
  principal: RequestPrincipal,
): void {
  hub.registerClient(socket, principal);
}

export function onClientSocketMessage(
  deps: {
    db?: DbConnection;
    hub: NotificationHub;
    watchInterests: Pick<
      WatchInterestCoordinator,
      "subscribe" | "unsubscribe" | "releaseSocket"
    >;
  },
  socket: ClientSocket,
  raw: unknown,
  onActivity?: () => void,
): void {
  const parsed = parseSocketMessage(socket, raw, clientMessageSchema);

  if (parsed === null) {
    return;
  }

  const principal = deps.hub.getOptionalClientPrincipal(socket);

  if (!principal) {
    socket.close(1008, "authentication-required");

    return;
  }

  if (parsed.type !== "ping") {
    onActivity?.();
  }

  switch (parsed.type) {
    case "subscribe":
      if (!isClientSubscriptionAuthorized(deps, principal, parsed.target)) {
        break;
      }

      deps.hub.subscribe(socket, parsed.target);
      deps.watchInterests.subscribe(socket, parsed.target);

      if (parsed.target.kind === "system" && isWorkspaceOwner(principal)) {
        deps.hub.sendClientPayload(
          socket,
          JSON.stringify(COMMAND_CATALOG_CATCH_UP_MESSAGE),
        );
      }

      break;
    case "unsubscribe":
      deps.hub.unsubscribe(socket, parsed.target);
      deps.watchInterests.unsubscribe(socket, parsed.target);
      break;
    case "ping":
      deps.hub.sendClientPayload(socket, JSON.stringify(PONG_MESSAGE));
      break;
    default: {
      const _exhaustive: never = parsed;
      throw new Error(`Unhandled client message: ${_exhaustive}`);
    }
  }
}

export function onClientSocketClose(
  deps: {
    hub: NotificationHub;
    watchInterests: Pick<WatchInterestCoordinator, "releaseSocket">;
  },
  socket: ClientSocket,
): void {
  deps.watchInterests.releaseSocket(socket);
  deps.hub.unregisterClient(socket);
}
