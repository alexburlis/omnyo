import { eq, and, isNull } from "drizzle-orm";
import { projectAttachments } from "@omnyo/db";
import { offsetHeader } from "@omnyo/process-utils/file-transfer";
import { isServerMachineHost } from "../hosts/primary-host.js";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  getProjectAttachment,
  getThread,
  getEnvironment,
  type DbConnection,
  type ProjectAttachmentRow,
} from "@omnyo/db";
import { parseManagedFileKey } from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import type { WorkSessionDeps } from "../../types.js";
import { callHostOnlineRpc } from "../hosts/online-rpc.js";
import { isServerMoveFrozen } from "../server-move/freeze-state.js";
import { assertHostAllowsExecutionForUser } from "../threads/thread-host-admission.js";
import { offerLanEndpoint, isLanRequest } from "../machines/lan-listener.js";
import { createManagedFileResponse } from "./managed-file-stream.js";

type Direction = "upload" | "download";

interface Grant {
  file: ProjectAttachmentRow;
  hostId: string;
  session: string;
  direction: Direction;
  originalReady?: Promise<void>;
  expiresAt: number;
}

const grants = new WeakMap<DbConnection, Map<string, Grant>>();

const lifetimeMs = 30 * 60_000;

export function assertManagedTarget(
  deps: WorkSessionDeps,
  threadId: string,
  projectId: string,
  hostId: string,
  ownerUserId: string,
  uploading: boolean,
) {
  const thread = getThread(deps.db, threadId);

  if (
    !thread ||
    thread.ownerUserId !== ownerUserId ||
    thread.projectId !== projectId ||
    thread.deletedAt !== null ||
    thread.archivedAt !== null ||
    !thread.environmentId ||
    isServerMoveFrozen(deps.db)
  )
    throw new ApiError(
      403,
      "forbidden",
      "This chat cannot receive a managed file.",
    );

  if (
    uploading &&
    getEnvironment(deps.db, thread.environmentId)?.hostId !== hostId
  )
    throw new ApiError(
      409,
      "placement_refused",
      "The execution machine changed. Reattach the file.",
    );
  assertHostAllowsExecutionForUser(deps, {
    hostId,
    ownerUserId,
    ownerOnly: true,
  });
  const session = deps.hub.getDaemonSessionIdForHost(hostId);

  if (!session)
    throw new ApiError(
      409,
      "placement_refused",
      "Reconnect the destination machine and retry.",
    );

  if (!deps.hub.supportsManagedFiles(session))
    throw new ApiError(
      409,
      "placement_refused",
      "Update the destination Mac to receive managed files.",
    );

  return session;
}

export function issueManagedGrant(
  deps: WorkSessionDeps,
  file: ProjectAttachmentRow,
  hostId: string,
  direction: Direction,
  originalReady?: Promise<void>,
) {
  const ref = parseManagedFileKey(file.storedPath);

  if (
    !ref ||
    (direction === "upload" &&
      (file.readyAt !== null || ref.hostId !== hostId)) ||
    (direction === "download" && file.readyAt === null) ||
    file.deletionClaimedAt !== null ||
    file.sizeBytes !== ref.sizeBytes
  )
    throw new ApiError(
      409,
      "placement_refused",
      "This attachment is unavailable.",
    );

  const session = assertManagedTarget(
    deps,
    ref.threadId,
    file.projectId,
    hostId,
    file.ownerUserId,
    direction === "upload",
  );

  let entries = grants.get(deps.db);

  if (!entries) {
    entries = new Map();
    grants.set(deps.db, entries);
  }

  const now = Date.now();

  for (const [key, g] of entries)
    if (
      g.expiresAt <= now ||
      (g.file.id === file.id &&
        g.direction === "upload" &&
        direction === "upload")
    )
      entries.delete(key);
  const token = randomBytes(32).toString("base64url");
  entries.set(token, {
    file,
    hostId,
    session,
    direction,
    ...(originalReady ? { originalReady } : {}),
    expiresAt: now + lifetimeMs,
  });

  return { token, session, ref };
}

export async function managedStreamResponse(
  deps: WorkSessionDeps,
  request: Request,
  id: string,
): Promise<Response> {
  const token = request.headers.get("x-omnyo-file-grant");
  const entries = grants.get(deps.db);
  const grant = token && entries?.get(token);
  const denied = () => new Response(null, { status: 403 });

  if (!grant || !token || !isLanRequest(request)) return denied();
  const { file, session, hostId, direction } = grant;
  const ref = parseManagedFileKey(file.storedPath);
  const upload = direction === "upload";

  if (
    !ref ||
    ref.id !== id ||
    !(upload ? ["PUT", "HEAD", "DELETE"] : ["GET"]).includes(request.method)
  )
    return denied();

  const authorized = () => {
    if (entries?.get(token) !== grant || grant.expiresAt <= Date.now())
      return false;

    try {
      const current = getProjectAttachment(
        deps.db,
        file.projectId,
        file.storedPath,
      );

      return (
        current?.id === file.id &&
        current.ownerUserId === file.ownerUserId &&
        current.deletionClaimedAt === null &&
        current.readyAt === file.readyAt &&
        assertManagedTarget(
          deps,
          ref.threadId,
          file.projectId,
          hostId,
          file.ownerUserId,
          upload,
        ) === session
      );
    } catch {
      return false;
    }
  };

  if (!authorized()) return denied();

  // SAFETY: The worker may verify its copy now, but no download until the original passes.
  if (grant.originalReady) {
    try {
      await grant.originalReady;
    } catch {
      return denied();
    }

    if (request.signal.aborted || !authorized()) return denied();
  }

  const response = await createManagedFileResponse(request, {
    id,
    sizeBytes: ref.sizeBytes,
    sha256: ref.sha256,
    root: join(deps.config.dataDir, "attachments", ".managed-v1"),
    authorized,
  });

  if (
    upload &&
    response.ok &&
    (request.method === "PUT" ||
      (request.method === "HEAD" &&
        response.headers.get(offsetHeader) === String(file.sizeBytes)))
  ) {
    if (!authorized()) return denied();
    deps.db
      .update(projectAttachments)
      .set({ readyAt: Date.now() })
      .where(
        and(
          eq(projectAttachments.id, file.id),
          isNull(projectAttachments.deletionClaimedAt),
          isNull(projectAttachments.readyAt),
        ),
      )
      .run();
    entries?.delete(token);
  }

  if (request.method === "DELETE") entries?.delete(token);

  return response;
}

export async function stageOnMachine(
  deps: WorkSessionDeps,
  file: ProjectAttachmentRow,
  hostId: string,
  signal?: AbortSignal,
  originalReady?: Promise<void>,
) {
  signal?.throwIfAborted();

  const endpoint = await offerLanEndpoint(
    deps,
    isServerMachineHost(deps, hostId),
  );

  signal?.throwIfAborted();

  if (!endpoint)
    throw new ApiError(
      409,
      "placement_refused",
      "Waiting for LAN. Reconnect and retry.",
    );

  const { ref, session, token } = issueManagedGrant(
    deps,
    file,
    hostId,
    "download",
    originalReady,
  );

  try {
    const result = await callHostOnlineRpc(deps, {
      hostId,
      expectedSessionId: session,
      timeoutMs: lifetimeMs,
      signal,
      command: {
        type: "host.stage_managed_file",
        id: ref.id,
        threadId: ref.threadId,
        name: file.originalName,
        sizeBytes: file.sizeBytes,
        sha256: ref.sha256,
        grant: token,
        endpoint,
      },
    });

    if (
      assertManagedTarget(
        deps,
        ref.threadId,
        file.projectId,
        hostId,
        file.ownerUserId,
        false,
      ) !== session
    )
      throw new ApiError(
        409,
        "placement_refused",
        "The destination disconnected. Retry this transfer.",
      );

    return result.path;
  } finally {
    grants.get(deps.db)?.delete(token);
  }
}
