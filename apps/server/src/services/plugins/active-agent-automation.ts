import {
  getActiveStoredTurnId,
  getEnvironment,
  getHost,
  getLastStoredTurnRequestEvent,
  getProject,
  getStoredTurnRequestEventForTurn,
  getThread,
  LOCAL_OWNER_USER_ID,
  type DbConnection,
} from "@omnyo/db";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { sql } from "drizzle-orm";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { resolvePrimaryHostId } from "../hosts/primary-host.js";
import { resolveDefaultExecutionHostIdForUser } from "../threads/thread-default-policy.js";
import { parseStoredTurnRequestEvent } from "../threads/thread-events.js";

type Directory = NonNullable<PluginApi["experimental_agentAutomations"]>;

type Reader = Parameters<Directory["register"]>[0];

type Definition = ReturnType<Reader["list"]>[number];

type PlacementDeps = Pick<AppDeps, "db"> &
  Partial<Pick<AppDeps, "hub" | "config">>;

const readers = new WeakMap<DbConnection, () => Reader | null>();

export function bindAgentAutomations(
  db: DbConnection,
  current: () => Reader | null,
) {
  readers.set(db, current);

  return () => {
    if (readers.get(db) === current) readers.delete(db);
  };
}

function hasPendingAutomation(db: DbConnection, threadId: string): boolean {
  return (
    db.get(sql`
    SELECT 1 FROM events
    WHERE thread_id = ${threadId} AND type = 'client/turn/requested'
      AND sequence > COALESCE((
        SELECT MAX(sequence) FROM events
        WHERE thread_id = ${threadId} AND type = 'turn/completed' AND parent_tool_call_id IS NULL
      ), -1)
      AND (
        json_extract(data, '$.systemMessageSubject.source.pluginId') = 'automations'
        OR (json_extract(data, '$.source') = 'spawn' AND EXISTS (
          SELECT 1 FROM threads WHERE id = ${threadId} AND origin_plugin_id = 'automations'
        ))
        OR instr(json_extract(data, '$.input[0].text'), '[omnyo automation due:') = 1
      )
    LIMIT 1
  `) !== undefined
  );
}

function ownerProject(db: DbConnection, projectId: string) {
  const project = getProject(db, projectId);

  return (
    project?.ownerUserId === LOCAL_OWNER_USER_ID && project.deletedAt === null
  );
}

export function activeAgentAutomation(
  { db }: Pick<AppDeps, "db">,
  threadId: string,
):
  | { automationId: string; runId: string; fingerprint: string; name: string }
  | "unavailable"
  | null {
  const run = readers.get(db)?.()?.active(threadId);

  if (run == null)
    return hasPendingAutomation(db, threadId) ? "unavailable" : null;

  if (run === "unavailable") return run;
  const thread = getThread(db, threadId);

  if (
    thread?.status !== "active" ||
    thread.ownerUserId !== LOCAL_OWNER_USER_ID ||
    thread.projectId !== run.projectId ||
    thread.deletedAt !== null ||
    thread.archivedAt !== null ||
    !ownerProject(db, thread.projectId)
  )
    return "unavailable";

  const turnId = getActiveStoredTurnId(db, threadId);

  if (!turnId) return "unavailable";
  const accepted = getStoredTurnRequestEventForTurn(db, { threadId, turnId });

  if (
    !accepted ||
    accepted.sequence !== getLastStoredTurnRequestEvent(db, threadId)?.sequence
  )
    return "unavailable";
  const request = parseStoredTurnRequestEvent(accepted);

  if ((request.retryOfRequestId ?? request.requestId) !== run.requestId)
    return "unavailable";
  const { automationId, runId, fingerprint, name } = run;

  return { automationId, runId, fingerprint, name };
}

function placementHost(
  { db, hub, config }: PlacementDeps,
  projectId: string,
  source: Definition["source"],
): string | null {
  switch (source.type) {
    case "host":
      return source.hostId;
    case "thread":
    case "reuse": {
      let environmentId: string | null;

      if (source.type === "thread") {
        const thread = getThread(db, source.threadId);

        if (
          thread?.ownerUserId !== LOCAL_OWNER_USER_ID ||
          thread.projectId !== projectId ||
          thread.deletedAt !== null ||
          thread.archivedAt !== null
        )
          return null;
        environmentId = thread.environmentId;
      } else {
        environmentId = source.environmentId;
      }

      const environment = environmentId && getEnvironment(db, environmentId);

      return environment && environment.projectId === projectId
        ? environment.hostId
        : null;
    }

    case "primary":
      return hub && config ? resolvePrimaryHostId({ db, hub, config }) : null;
    case "project-default":
      if (!hub || !config) return null;

      try {
        return resolveDefaultExecutionHostIdForUser(
          { db, hub, config },
          LOCAL_OWNER_USER_ID,
        );
      } catch (error) {
        if (error instanceof ApiError) return null;
        throw error;
      }
  }
}

export function listAgentAutomations(deps: PlacementDeps) {
  const definitions = readers.get(deps.db)?.()?.list() ?? [];

  return definitions.flatMap(({ source, ...definition }) => {
    if (!ownerProject(deps.db, definition.projectId)) return [];
    const sourceHostId = placementHost(deps, definition.projectId, source);

    if (!sourceHostId) return [];
    const host = getHost(deps.db, sourceHostId);

    return host?.ownerUserId === LOCAL_OWNER_USER_ID &&
      host.destroyedAt === null
      ? [{ ...definition, sourceHostId }]
      : [];
  });
}
