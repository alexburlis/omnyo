import { matchesConnectorFilter } from "./bot-connector-filter.js";
import type { ExperimentalPluginRpcHandlerContext as Context } from "@omnyo/plugin-sdk";
import {
  connectorIds,
  connectorRoute,
  destination,
  type ConnectorRoute,
  type Destination,
  type SourceEvent,
} from "./bot-connector-contract.js";

export function owner(context: Context, now: number, admin = false) {
  const user = context.experimental_callerUser;
  const session = context.experimental_humanActionContext;

  if (
    context.experimental_caller.kind !== "client" ||
    context.callerSurface !== "app" ||
    context.experimental_signal.aborted ||
    user?.role !== "owner" ||
    !session?.ownerInteractive ||
    !session.ownerKey ||
    !(session.expiresAt > now) ||
    (admin && !session.ownerAdminInteractive)
  )
    throw new Error("Open a verified owner session.");

  return user.userId;
}

export type ConnectorSetup = {
  status:
    | "disconnected"
    | "verifying"
    | "ready"
    | "paused"
    | "reauthorize"
    | "unavailable";
  next:
    | "Install from catalog"
    | "Enable"
    | "Update"
    | "Connect"
    | "Reauthorize"
    | "Review access"
    | "Unsupported"
    | null;
  reviewId: string;
  organization: string;
  account: string;
  project: string;
  scopes: string[];
  actors: string[];
  filters: string[];
  action: string;
  output: "private" | "reviewed reply" | "intake only";
  expiresAt: number | null;
  gapSince: number | null;
};

type Grant = ConnectorRoute["intake"];

type Scope = Pick<
  ConnectorRoute,
  | "workspaceId"
  | "profileId"
  | "assignmentId"
  | "assignmentRevision"
  | "generation"
  | "audience"
  | "accountId"
  | "organizationId"
  | "rule"
>;

export interface StoredConnectorGrant {
  id: string;
  revision: number;
  expiresAt: number | null;
  state: string;
  duration: "once" | "rule" | "project";
  principal: string;
  issuer: string;
  artifact: string;
  contract: string;
  version: string;
  connectionRevision: string;
  request: {
    projectId: string;
    scope: Omit<Scope, "rule"> & {
      rule: Scope["rule"] | null;
      resourceId: string;
      operation: string;
    };
  };
}

export interface ResolvedRoute {
  status: ConnectorSetup["status"];
  validUntil: number;
  route: ConnectorRoute;
  installationId: string;
  connectionId: string;
  workspaceId: string;
  actors: readonly string[];
  kinds: readonly string[];
  conversation: string;
  objectRevision: string;
  execution: "read-only" | "unavailable";
  destination: Destination | null;
}

export interface ConnectorAccess {
  resolve(
    event: SourceEvent,
    reviewed: ConnectorRoute,
  ): readonly ResolvedRoute[];
  liveGrant(id: string): StoredConnectorGrant | undefined;
  canRead(
    route: ConnectorRoute,
    source: SourceEvent,
    context: Context,
  ): boolean;
}

export function granted(
  access: Pick<ConnectorAccess, "liveGrant">,
  route: ConnectorRoute,
  grant: Grant,
  event: Pick<SourceEvent, "connector">,
  operation: string,
  now: number,
) {
  const active = access.liveGrant(grant.id);

  if (
    !active ||
    active.state !== "active" ||
    active.duration !== "rule" ||
    active.issuer !== connectorIds[event.connector]
  )
    return false;

  return (
    active.revision === grant.revision &&
    (active.expiresAt === null || active.expiresAt > now) &&
    matchesGrant(active, route, grant, operation)
  );
}

function matchesGrant(
  active: StoredConnectorGrant,
  route: ConnectorRoute,
  grant: Grant,
  operation: string,
) {
  const { scope, projectId } = active.request;

  return (
    active.id === grant.id &&
    active.expiresAt === grant.expiresAt &&
    active.artifact === grant.artifact &&
    active.contract === grant.contract &&
    active.version === grant.version &&
    active.connectionRevision === route.connectionRevision &&
    active.principal === route.principalId &&
    projectId === route.projectId &&
    scope.workspaceId === route.workspaceId &&
    scope.profileId === route.profileId &&
    scope.assignmentId === route.assignmentId &&
    scope.assignmentRevision === route.assignmentRevision &&
    scope.generation === route.generation &&
    scope.audience === route.audience &&
    scope.accountId === route.accountId &&
    scope.organizationId === route.organizationId &&
    scope.rule?.id === route.rule.id &&
    scope.rule.revision === route.rule.revision &&
    scope.operation === operation &&
    grant.operation === operation &&
    grant.resourceId === scope.resourceId
  );
}

export function eligibleRoute(
  access: ConnectorAccess,
  event: SourceEvent,
  now: number,
  reviewed: ConnectorRoute,
) {
  const routes = access.resolve(event, reviewed);

  if (routes.length !== 1 || event.expiresAt <= now) return null;
  const current = routes[0]!;

  if (
    current.status !== "ready" ||
    !(current.validUntil > now) ||
    current.connectionId !== event.connectionId ||
    current.installationId !== event.installationId ||
    current.workspaceId !== event.workspaceId ||
    current.conversation !== event.conversation ||
    current.objectRevision !== event.revision ||
    !matchesConnectorFilter(
      current.actors,
      current.kinds,
      event.actorId,
      event.kind,
    )
  )
    return null;
  const route = connectorRoute.parse(current.route);

  if (
    route.actorId !== event.actorId ||
    !granted(
      access,
      route,
      route.intake,
      event,
      event.connector + ".events.receive",
      now,
    )
  )
    return null;
  const target = current.destination && destination.parse(current.destination);

  const send =
    event.connector === "slack" &&
    current.execution === "read-only" &&
    target &&
    target.accountId === route.accountId &&
    target.workspaceId === event.workspaceId &&
    target.organizationId === route.organizationId &&
    target.conversation === event.conversation &&
    target.grant.resourceId === target.conversation &&
    granted(access, route, target.grant, event, "slack.replies.send", now)
      ? target
      : null;

  return { route, send, execution: current.execution };
}
