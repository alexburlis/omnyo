import {
  getEnvironment,
  getHost,
  getPluginKvValue,
  getThread,
  type TerminalSessionRow,
} from "@omnyo/db";
import {
  INBOX_CALLER_AUTOMATION_HEADER,
  INBOX_CALLER_AUTOMATION_RUN_HEADER,
} from "@omnyo/domain";
import { z } from "zod";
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
  isInteractiveCommandTargetEligible,
  resolveInteractiveCommandSubject,
} from "../hosts/machine-access.js";
import { activeAgentAutomation } from "../plugins/active-agent-automation.js";
import {
  TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
  verifyCopySource,
} from "../threads/automatic-overflow.js";

const TEMPORARY_COPY_PLUGIN_ID = "environment-temporary-copy";

const overflowInputsSchema = z.object({
  sourceHostId: z.string().min(1),
  sourcePath: z.string().min(1),
  folderSourceId: z.never().optional(),
  includeLocalEdits: z.boolean(),
});

const overflowCopyRecordSchema = z.object({
  threadId: z.string().min(1),
  sourceHostId: z.string().min(1),
  sourcePath: z.string().min(1),
  targetHostId: z.string().min(1),
  path: z.string().min(1),
  originCheckout: z.string().min(1),
  removalConfirmedAt: z.never().optional(),
});

function canReadOverflowCopyCommand(
  deps: Pick<AppDeps, "db" | "hub" | "config">,
  thread: {
    id: string;
    projectId: string;
    ownerUserId: string;
    visibility: string;
  },
  sourceHostId: string,
  session: TerminalSessionRow,
): boolean {
  if (
    !session.singleCommand ||
    session.environmentId !== null ||
    session.threadId !== thread.id ||
    typeof session.initialCwd !== "string"
  )
    return false;

  const freshThread = getThread(deps.db, thread.id);

  if (
    !freshThread ||
    freshThread.visibility !== "visible" ||
    freshThread.archivedAt !== null ||
    freshThread.deletedAt !== null ||
    freshThread.environmentId === null
  )
    return false;

  const environment = getEnvironment(deps.db, freshThread.environmentId);
  const selection = environment?.environmentProviderSelection;
  const inputs = overflowInputsSchema.safeParse(selection?.inputs).data;

  if (
    !environment ||
    !inputs ||
    selection?.machine.type !== "existing" ||
    selection.machine.hostId !== environment.hostId ||
    environment.status !== "ready" ||
    environment.teardownStatus !== null ||
    environment.retireAt !== null ||
    !environment.providerOwnsPath ||
    !environment.isGitRepo ||
    environment.hostId !== sourceHostId ||
    environment.projectId !== freshThread.projectId ||
    environment.environmentProviderId !==
      TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID ||
    environment.environmentProviderPluginId !== TEMPORARY_COPY_PLUGIN_ID ||
    inputs.sourceHostId !== session.hostId
  )
    return false;

  let stored: unknown;

  try {
    stored = JSON.parse(
      getPluginKvValue(
        deps.db,
        TEMPORARY_COPY_PLUGIN_ID,
        "copy:" + thread.id,
      ) ?? "null",
    );
  } catch {
    return false;
  }

  const record = overflowCopyRecordSchema.safeParse(stored).data;

  if (
    !record ||
    record.threadId !== freshThread.id ||
    record.sourceHostId !== session.hostId ||
    record.targetHostId !== sourceHostId ||
    record.sourcePath !== inputs.sourcePath ||
    record.path !== environment.path ||
    record.originCheckout !== session.initialCwd
  )
    return false;

  if (
    !isInteractiveCommandTargetEligible(
      deps,
      {
        ownerId: freshThread.ownerUserId,
        projectId: freshThread.projectId,
        sourceHostId,
        targetHostId: session.hostId,
      },
      freshThread.id,
    )
  )
    return false;

  try {
    verifyCopySource(deps, {
      projectId: freshThread.projectId,
      ownerUserId: freshThread.ownerUserId,
      hostId: sourceHostId,
      inputs: {
        sourceHostId: inputs.sourceHostId,
        sourcePath: inputs.sourcePath,
        includeLocalEdits: inputs.includeLocalEdits,
      },
      automaticOrigin: session.hostId,
    });
  } catch {
    return false;
  }

  return true;
}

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

  if (canReadOverflowCopyCommand(deps, thread, sourceHostId, session))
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
  if (!session.singleCommand || session.threadId === null) return false;

  if (
    session.environmentId === null &&
    session.threadId === remoteCommandThreadId(context, deps, session.hostId)
  )
    return true;

  if (canReadMachineCommand(context, deps, session)) return true;

  const interactive = resolveInteractiveCommandSubject(
    context,
    deps,
    session.hostId,
  );

  if (interactive?.threadId === session.threadId) {
    const thread = getThread(deps.db, session.threadId);

    if (
      thread &&
      canReadOverflowCopyCommand(
        deps,
        thread,
        interactive.sourceHostId,
        session,
      )
    )
      return true;
  }

  return false;
}
