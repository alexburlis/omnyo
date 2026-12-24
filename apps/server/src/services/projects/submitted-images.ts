import { randomBytes } from "node:crypto";
import { and, eq, isNull, isNotNull } from "drizzle-orm";
import {
  projectAttachments,
  projectAttachmentThreads,
  type DbConnection,
} from "@omnyo/db";
import { ApiError } from "../../errors.js";
import { requirePublicThreadEnvironment } from "../lib/entity-lookup.js";
import { readAttachmentMetadata, readAttachmentBytes } from "./attachments.js";

interface Grant {
  hostId: string;
  threadId: string;
  projectId: string;
  attachmentId: string;
  expires: number;
}

// SAFETY: Only resolve bounded coordinator-issued grants, never a client path or global digest.
const grants = new WeakMap<DbConnection, Map<string, Grant>>();

function linkedImage(
  db: DbConnection,
  threadId: string,
  projectId: string,
  filter: ReturnType<typeof eq>,
) {
  return db
    .select({
      id: projectAttachments.id,
      owner: projectAttachments.ownerUserId,
      path: projectAttachments.storedPath,
      size: projectAttachments.sizeBytes,
    })
    .from(projectAttachments)
    .innerJoin(
      projectAttachmentThreads,
      eq(projectAttachmentThreads.attachmentId, projectAttachments.id),
    )
    .where(
      and(
        eq(projectAttachmentThreads.threadId, threadId),
        eq(projectAttachments.projectId, projectId),
        isNotNull(projectAttachments.readyAt),
        isNull(projectAttachments.deletionClaimedAt),
        filter,
      ),
    )
    .get();
}

export function issueImageTicket(
  db: DbConnection,
  hostId: string,
  threadId: string,
  projectId: string,
  path: string,
): string | undefined {
  const attachment = linkedImage(
    db,
    threadId,
    projectId,
    eq(projectAttachments.storedPath, path),
  );

  if (!attachment) return;
  let index = grants.get(db);

  if (!index) {
    index = new Map();
    grants.set(db, index);
  }

  const now = Date.now();

  for (const [key, grant] of index) {
    if (grant.expires > now && index.size < 256) break;
    index.delete(key);
  }

  const ticket = randomBytes(16).toString("hex");
  index.set(ticket, {
    hostId,
    threadId,
    projectId,
    attachmentId: attachment.id,
    expires: now + 300_000,
  });

  return ticket;
}

interface ImageIdentity {
  hostId: string;
  actorUserId: string;
  sessionId: string | null;
}

export function submittedImageResolver(db: DbConnection, dataDir: string) {
  return async (
    identity: ImageIdentity,
    ticket: string,
    encodedLength: number,
  ): Promise<Uint8Array | null> => {
    const index = grants.get(db);
    const grant = index?.get(ticket);

    if (
      !grant ||
      identity.sessionId === null ||
      grant.expires <= Date.now() ||
      grant.hostId !== identity.hostId ||
      grant.threadId !== identity.sessionId
    )
      return null;

    const check = () => {
      const { thread, environment } = requirePublicThreadEnvironment(
        db,
        grant.threadId,
        identity.actorUserId,
      );

      if (
        thread.projectId !== grant.projectId ||
        environment.hostId !== grant.hostId
      )
        return null;

      const image = linkedImage(
        db,
        grant.threadId,
        grant.projectId,
        eq(projectAttachments.id, grant.attachmentId),
      );

      if (
        !image ||
        image.owner !== identity.actorUserId ||
        Math.ceil(image.size / 3) * 4 !== encodedLength
      )
        return null;

      return image;
    };

    try {
      const image = check();

      if (!image) return null;

      const metadata = await readAttachmentMetadata(
        dataDir,
        grant.projectId,
        image.path,
      );

      if (
        metadata.sizeBytes !== image.size ||
        !metadata.mimeType?.startsWith("image/")
      )
        return null;
      const content = await readAttachmentBytes(metadata);

      if (
        index?.get(ticket) !== grant ||
        grant.expires <= Date.now() ||
        content.length !== image.size ||
        check()?.path !== image.path
      )
        return null;

      return content;
    } catch (error) {
      if (
        error instanceof ApiError ||
        (error instanceof Error && "code" in error && error.code === "ENOENT")
      )
        return null;
      throw error;
    }
  };
}
