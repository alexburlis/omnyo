import { getHost, type TerminalSessionRow } from "@omnyo/db";
import {
  INBOX_CALLER_AUTOMATION_HEADER,
  INBOX_CALLER_AUTOMATION_RUN_HEADER,
} from "@omnyo/domain";
import {
  getCallerHostScope,
  getRequestAuthSource,
  getRequestPrincipal,
  getVerifiedCallerThreadId,
} from "../../request-context.js";
import type { Context } from "hono";
import type { AppDeps } from "../../types.js";
import { requirePublicThreadEnvironment } from "../lib/entity-lookup.js";
import {
  canReadMachineCommand,
  canReadInteractiveCommand,
} from "../hosts/machine-access.js";
import { activeAgentAutomation } from "../plugins/active-agent-automation.js";

type TerminalCaller = Pick<Context<{}>, "get" | "req">;

export function remoteCommandThreadId(
  context: TerminalCaller,
  deps: AppDeps,
  targetHostId: string,
): string | null {
  const grants = deps.config.crossHostTerminalGrants;
  const scope = getCallerHostScope(context);

  if (
    !grants?.length ||
    scope?.source !== "thread" ||
    scope.allowedHostIds.has(targetHostId) ||
    getRequestAuthSource(context) !== "local-owner" ||
    context.req.header(INBOX_CALLER_AUTOMATION_HEADER) ||
    context.req.header(INBOX_CALLER_AUTOMATION_RUN_HEADER)
  )
    return null;

  const threadId = getVerifiedCallerThreadId(context)?.trim();

  const grant = grants.find(
    (entry) =>
      entry.threadId === threadId &&
      entry.targetHostId === targetHostId &&
      scope.allowedHostIds.has(entry.sourceHostId),
  );

  if (!grant || activeAgentAutomation(deps, grant.threadId) !== null)
    return null;

  const owner = getRequestPrincipal(context).userId;

  const { thread, environment } = requirePublicThreadEnvironment(
    deps.db,
    grant.threadId,
    owner,
  );

  const source = getHost(deps.db, grant.sourceHostId);
  const target = getHost(deps.db, targetHostId);

  if (
    thread.archivedAt !== null ||
    environment.hostId !== grant.sourceHostId ||
    environment.status !== "ready" ||
    source?.ownerUserId !== owner ||
    source.phase !== "active" ||
    source.destroyedAt !== null ||
    source.executionEnabled !== 1 ||
    target?.ownerUserId !== owner ||
    target.destroyedAt !== null ||
    target.phase !== "active"
  )
    return null;

  return grant.threadId;
}

export function canReadBoundCommand(
  deps: Pick<AppDeps, "db" | "hub" | "config">,
  thread: {
    id: string;
    projectId: string;
    ownerUserId: string;
    visibility: string;
  },
  sourceHostId: string,
  session: TerminalSessionRow,
) {
  if (session.threadId !== thread.id || !session.singleCommand) return false;

  if (canReadInteractiveCommand(deps, session, thread, sourceHostId))
    return true;

  if (session.environmentId !== null) return false;
  const source = getHost(deps.db, sourceHostId);
  const target = getHost(deps.db, session.hostId);

  return (
    !!deps.config.crossHostTerminalGrants?.some(
      (g) =>
        g.threadId === thread.id &&
        g.sourceHostId === sourceHostId &&
        g.targetHostId === session.hostId,
    ) &&
    activeAgentAutomation(deps, thread.id) === null &&
    source?.ownerUserId === thread.ownerUserId &&
    target?.ownerUserId === thread.ownerUserId &&
    source.phase === "active" &&
    source.destroyedAt === null &&
    source.executionEnabled === 1 &&
    target.phase === "active" &&
    target.destroyedAt === null
  );
}

export function hasRemoteCommandAccess(
  context: TerminalCaller,
  deps: AppDeps,
  session: TerminalSessionRow,
): boolean {
  return (
    session.singleCommand &&
    session.threadId !== null &&
    ((session.environmentId === null &&
      session.threadId ===
        remoteCommandThreadId(context, deps, session.hostId)) ||
      canReadMachineCommand(context, deps, session))
  );
}
