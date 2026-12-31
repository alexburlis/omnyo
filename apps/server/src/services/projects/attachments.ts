import { and, eq, isNull } from "drizzle-orm";
import {
  getProjectAttachment,
  acquireProjectAttachmentReferences,
  recordProjectAttachment,
  projectAttachments,
  projectAttachmentBackfills,
  attachmentUnavailable,
  type DbConnection,
  type ProjectAttachmentRow,
} from "@omnyo/db";
import {
  canonicalProjectAttachmentPath,
  parseManagedFileKey,
  MANAGED_FILE_PREFIX,
  pathLooksRuntimeReadable,
  PERSONAL_PROJECT_ID,
  PROMPT_ATTACHMENT_MAX_BYTES,
} from "@omnyo/domain";
// oxlint-disable-next-line no-restricted-imports
import {
  mkdir,
  open,
  opendir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { Readable } from "node:stream";
import { basename, dirname, join, resolve } from "node:path";
import { resolveContainedPath } from "@omnyo/process-utils";
import { portableFilename } from "@omnyo/process-utils/file-transfer";
import type { PromptInput } from "@omnyo/domain";
import type { UploadedPromptAttachment } from "@omnyo/server-contract";
import mimeTypes from "mime-types";
import { ApiError } from "../../errors.js";
import {
  requirePublicProject,
  requirePublicThread,
} from "../lib/entity-lookup.js";
import { prewarmAttachmentThumbnails } from "../lib/lossless-thumbnails.js";
import { LOCAL_OWNER_USER_ID } from "../../request-context.js";

const HEIF_IMAGE_MIME_TYPES = new Set([
  "image/heic",
  "image/heic-sequence",
  "image/heif",
  "image/heif-sequence",
]);

interface ResolvePromptAttachmentReferencesArgs {
  db: DbConnection;
  dataDir: string;
  input: PromptInput[];
  projectId: string;
  hostId: string | null;
  threadId?: string;
  ownerUserId?: string;
}

function buildStoredFilename(originalName: string): string {
  return portableFilename(
    originalName,
    `-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
}

function projectAttachmentDir(dataDir: string, projectId: string): string {
  return join(dataDir, "attachments", projectId);
}

function resolveAttachmentPath(
  attachmentDir: string,
  relativePath: string,
): string {
  let normalizedRelativePath: string;

  try {
    normalizedRelativePath = canonicalProjectAttachmentPath(relativePath);
  } catch (error) {
    throw new ApiError(
      400,
      "invalid_request",
      error instanceof Error ? error.message : "Invalid attachment path",
    );
  }

  const resolvedAttachmentDir = resolve(attachmentDir);

  const resolvedCandidatePath = resolve(
    resolvedAttachmentDir,
    normalizedRelativePath,
  );

  if (resolvedCandidatePath === resolvedAttachmentDir) {
    throw new ApiError(
      400,
      "invalid_request",
      "Attachment path must refer to a file inside the project directory",
    );
  }

  const resolvedPath = resolveContainedPath({
    rootPath: resolvedAttachmentDir,
    candidatePath: resolvedCandidatePath,
  });

  if (resolvedPath) {
    return resolvedPath;
  }

  throw new ApiError(
    400,
    "invalid_request",
    "Attachment path escapes project directory",
  );
}

function missingAttachmentReferenceError(attachmentPath: string): ApiError {
  return new ApiError(
    400,
    "invalid_request",
    `Attachment ${attachmentPath} was not uploaded for this project. Upload files with POST /api/v1/projects/:id/attachments and use the returned path in localFile/localImage prompt input; relative workspace file paths are not valid attachment references.`,
  );
}

export async function ensureAttachmentReferenceExists(
  db: DbConnection,
  dataDir: string,
  projectId: string,
  attachmentPath: string,
  ownerUserId?: string,
): Promise<void> {
  const dir = projectAttachmentDir(dataDir, projectId);
  const resolved = resolveAttachmentPath(dir, attachmentPath);
  const storedPath = canonicalProjectAttachmentPath(attachmentPath);
  const existing = getProjectAttachment(db, projectId, storedPath);

  if (
    existing &&
    (existing.deletionClaimedAt !== null ||
      existing.readyAt === null ||
      (ownerUserId !== undefined && existing.ownerUserId !== ownerUserId))
  )
    throw attachmentUnavailable(storedPath);

  if (
    !existing &&
    projectId === PERSONAL_PROJECT_ID &&
    ownerUserId !== undefined &&
    ownerUserId !== LOCAL_OWNER_USER_ID
  ) {
    throw attachmentUnavailable(storedPath);
  }

  if (storedPath.startsWith(MANAGED_FILE_PREFIX)) {
    const ref = parseManagedFileKey(storedPath);

    if (
      !existing ||
      !ref ||
      existing.ownerUserId !== ownerUserId ||
      ref.sizeBytes !== existing.sizeBytes
    )
      throw attachmentUnavailable(storedPath);

    const original = await stat(
      join(dataDir, "attachments", ".managed-v1", ref.id, "original"),
    ).catch(() => null);

    if (!original?.isFile() || original.size !== ref.sizeBytes)
      throw attachmentUnavailable(storedPath);

    return;
  }

  if (!existing) {
    const backfill = db
      .select()
      .from(projectAttachmentBackfills)
      .where(eq(projectAttachmentBackfills.projectId, projectId))
      .get();

    if (backfill?.phase === "done")
      throw missingAttachmentReferenceError(storedPath);
  }

  const fileStat = await stat(resolved).catch(() => null);

  if (!fileStat || !fileStat.isFile())
    throw missingAttachmentReferenceError(attachmentPath);

  if (
    !existing &&
    projectId === PERSONAL_PROJECT_ID &&
    ownerUserId !== undefined &&
    ownerUserId !== LOCAL_OWNER_USER_ID
  ) {
    throw attachmentUnavailable(storedPath);
  }

  if (!existing) {
    recordProjectAttachment(db, {
      projectId,
      storedPath,
      originalName: basename(storedPath),
      mimeType: mimeTypes.lookup(storedPath) || null,
      sizeBytes: fileStat.size,
      createdAt: Math.floor(fileStat.mtimeMs),
      readyAt: Date.now(),
    });
  }
}

export async function retainProjectAttachments(
  db: DbConnection,
  dataDir: string,
  projectId: string,
  threadId: string,
  paths: readonly string[],
  ownerUserId?: string,
): Promise<void> {
  requirePublicProject(db, projectId, ownerUserId);
  requirePublicThread(db, threadId, ownerUserId);

  const references = paths.map((path) => ({
    projectId,
    path: canonicalProjectAttachmentPath(path),
  }));

  for (const reference of references)
    await ensureAttachmentReferenceExists(
      db,
      dataDir,
      reference.projectId,
      reference.path,
      ownerUserId,
    );

  acquireProjectAttachmentReferences(db, threadId, references);
}

export async function inventoryAttachmentReference(
  db: DbConnection,
  dataDir: string,
  projectId: string,
  attachmentPath: string,
): Promise<void> {
  const storedPath = canonicalProjectAttachmentPath(attachmentPath);

  if (getProjectAttachment(db, projectId, storedPath)) return;

  const resolved = resolveAttachmentPath(
    projectAttachmentDir(dataDir, projectId),
    storedPath,
  );

  const fileStat = await stat(resolved).catch(() => null);

  if (!fileStat || !fileStat.isFile()) return;
  recordProjectAttachment(db, {
    projectId,
    storedPath,
    originalName: basename(storedPath),
    mimeType: mimeTypes.lookup(storedPath) || null,
    sizeBytes: fileStat.size,
    createdAt: Math.floor(fileStat.mtimeMs),
    readyAt: Date.now(),
  });
}

export async function inventoryAttachmentReferences(
  db: DbConnection,
  dataDir: string,
  projectId: string,
  paths: readonly string[],
): Promise<void> {
  for (const storedPath of paths) {
    await inventoryAttachmentReference(db, dataDir, projectId, storedPath);
  }
}

export async function resolvePromptAttachmentReferences(
  args: ResolvePromptAttachmentReferencesArgs,
): Promise<PromptInput[]> {
  const resolved: PromptInput[] = [];
  const copies = new Map<string, Set<string>>();

  for (const input of args.input) {
    if (input.type !== "localFile" && input.type !== "localImage") {
      resolved.push(input);
      continue;
    }

    if (pathLooksRuntimeReadable(input.path)) {
      if (input.sourceProjectId !== undefined) {
        throw new ApiError(
          400,
          "invalid_request",
          "A source project can only be specified for an uploaded attachment",
        );
      }

      const { hostId, ...attachment } = input;

      if (
        hostId !== undefined &&
        args.hostId !== null &&
        hostId !== args.hostId
      ) {
        throw new ApiError(
          400,
          "invalid_request",
          `${input.path} is on another machine; upload the file to use it here`,
        );
      }

      resolved.push(attachment);
      continue;
    }

    if (input.hostId !== undefined) {
      throw new ApiError(
        400,
        "invalid_request",
        "A machine can only be specified for an absolute file path",
      );
    }

    const { sourceProjectId = args.projectId, ...attachment } = input;

    const key = canonicalProjectAttachmentPath(input.path);

    if (key.startsWith(MANAGED_FILE_PREFIX)) {
      const ref = parseManagedFileKey(key);

      if (
        !ref ||
        input.path !== key ||
        input.type !== "localFile" ||
        ref.threadId !== args.threadId ||
        ref.hostId !== args.hostId ||
        sourceProjectId !== args.projectId
      )
        throw new ApiError(
          409,
          "placement_refused",
          "The attachment belongs to another chat or machine. Attach the file again.",
        );
    }

    requirePublicProject(args.db, sourceProjectId, args.ownerUserId);
    await ensureAttachmentReferenceExists(
      args.db,
      args.dataDir,
      sourceProjectId,
      input.path,
      args.ownerUserId,
    );

    if (sourceProjectId !== args.projectId) {
      const paths = copies.get(sourceProjectId) ?? new Set<string>();
      paths.add(input.path);
      copies.set(sourceProjectId, paths);
    }

    if (
      key.startsWith(MANAGED_FILE_PREFIX) &&
      attachment.type === "localFile"
    ) {
      const file = getProjectAttachment(args.db, sourceProjectId, key);

      if (!file) throw attachmentUnavailable(key);
      resolved.push({
        ...attachment,
        name: file.originalName,
        sizeBytes: file.sizeBytes,
      });
    } else resolved.push(attachment);
  }

  for (const [sourceProjectId, paths] of copies) {
    await copyProjectAttachments(
      args.db,
      args.dataDir,
      sourceProjectId,
      args.projectId,
      [...paths],
      args.ownerUserId,
    );
  }

  return resolved;
}

function formatMegabytes(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);

  return Number.isInteger(megabytes) ? String(megabytes) : megabytes.toFixed(1);
}

function isHeifImageUpload(file: File): boolean {
  const mimeType = (file.type.split(";")[0] ?? "").trim().toLowerCase();

  return HEIF_IMAGE_MIME_TYPES.has(mimeType);
}

export async function storeAttachment(
  db: DbConnection,
  dataDir: string,
  projectId: string,
  file: File,
  ownerUserId?: string,
): Promise<UploadedPromptAttachment> {
  if (isHeifImageUpload(file)) {
    throw new ApiError(
      400,
      "invalid_request",
      "HEIC images are not supported. Convert the image to JPEG or PNG before attaching it.",
    );
  }

  const isImage = (file.type || "").startsWith("image/");

  if (file.size > PROMPT_ATTACHMENT_MAX_BYTES) {
    throw new ApiError(
      400,
      "invalid_request",
      `${file.name} is ${formatMegabytes(file.size)}MB, over the ${formatMegabytes(
        PROMPT_ATTACHMENT_MAX_BYTES,
      )}MB attachment limit`,
    );
  }

  const dir = projectAttachmentDir(dataDir, projectId);
  await mkdir(dir, { recursive: true });

  const storedName = buildStoredFilename(file.name);
  const bytes = Buffer.from(await file.arrayBuffer());
  await writeInventoriedAttachment(
    db,
    dataDir,
    projectId,
    storedName,
    bytes,
    file.name,
    file.type || null,
    ownerUserId,
  );

  if (isImage) {
    void readAttachmentMetadata(dataDir, projectId, storedName)
      .then((metadata) =>
        prewarmAttachmentThumbnails({
          bytes,
          metadata,
          cacheDir: join(dataDir, "cache", "thumbnails"),
        }),
      )
      .catch(() => undefined);
  }

  return {
    type: isImage ? "localImage" : "localFile",
    sourceProjectId: projectId,
    path: storedName,
    name: file.name,
    mimeType: file.type || undefined,
    sizeBytes: file.size,
  };
}

interface StoredAttachmentContent {
  content: Buffer;
  etag: string;
  mimeType?: string;
}

export interface AttachmentMetadata {
  sizeBytes: number;
  absolutePath: string;
  etag: string;
  mimeType?: string;
}

export async function readAttachmentMetadata(
  dataDir: string,
  projectId: string,
  relativePath: string,
): Promise<AttachmentMetadata> {
  const dir = projectAttachmentDir(dataDir, projectId);
  const resolved = resolveAttachmentPath(dir, relativePath);
  const fileStat = await stat(resolved).catch(() => null);

  if (!fileStat || !fileStat.isFile()) {
    throw new ApiError(404, "invalid_request", "Attachment not found");
  }

  return {
    absolutePath: resolved,
    sizeBytes: fileStat.size,
    etag: `"${fileStat.size.toString(16)}-${Math.floor(fileStat.mtimeMs).toString(16)}"`,
    mimeType: mimeTypes.lookup(resolved) || undefined,
  };
}

export async function streamAttachmentBytes(
  metadata: AttachmentMetadata,
  range: { start: number; end: number } | undefined,
  signal: AbortSignal,
) {
  const file = await open(metadata.absolutePath, "r");

  return Readable.toWeb(file.createReadStream({ ...range, signal }), {
    strategy: { highWaterMark: 1 },
  }) as ReadableStream<Uint8Array>;
}

export async function readAttachmentBytes(
  metadata: AttachmentMetadata,
): Promise<Buffer> {
  return readFile(metadata.absolutePath);
}

export async function readAttachment(
  dataDir: string,
  projectId: string,
  relativePath: string,
): Promise<StoredAttachmentContent> {
  const metadata = await readAttachmentMetadata(
    dataDir,
    projectId,
    relativePath,
  );

  return {
    content: await readAttachmentBytes(metadata),
    etag: metadata.etag,
    mimeType: metadata.mimeType,
  };
}

export async function readTextAttachmentPrefix(
  dataDir: string,
  projectId: string,
  relativePath: string,
  maxBytes: number,
): Promise<string | null> {
  const path = resolveAttachmentPath(
    projectAttachmentDir(dataDir, projectId),
    relativePath,
  );

  if (!(mimeTypes.lookup(path) || "").startsWith("text/")) return null;
  const handle = await open(path, "r").catch(() => null);

  if (handle === null) return null;

  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);

    return new TextDecoder().decode(buffer.subarray(0, bytesRead), {
      stream: true,
    });
  } finally {
    await handle.close();
  }
}

export async function copyProjectAttachments(
  db: DbConnection,
  dataDir: string,
  sourceProjectId: string,
  targetProjectId: string,
  attachmentPaths: readonly string[],
  ownerUserId?: string,
): Promise<void> {
  if (sourceProjectId === targetProjectId || attachmentPaths.length === 0) {
    return;
  }

  if (
    attachmentPaths.some((path) =>
      canonicalProjectAttachmentPath(path).startsWith(MANAGED_FILE_PREFIX),
    )
  )
    throw new ApiError(
      400,
      "invalid_request",
      "Reattach the file to the destination chat.",
    );

  const uniquePaths = [
    ...new Set(attachmentPaths.map(canonicalProjectAttachmentPath)),
  ];

  const attachments = [];

  for (const path of uniquePaths) {
    const source = getProjectAttachment(db, sourceProjectId, path);

    if (
      ownerUserId !== undefined &&
      source !== undefined &&
      source.ownerUserId !== ownerUserId
    ) {
      throw attachmentUnavailable(path);
    }

    const { content } = await readAttachment(dataDir, sourceProjectId, path);
    attachments.push({
      path,
      content,
      originalName: source?.originalName ?? basename(path),
      mimeType: source ? source.mimeType : mimeTypes.lookup(path) || null,
    });
  }

  for (const { path, content, originalName, mimeType } of attachments) {
    await writeInventoriedAttachment(
      db,
      dataDir,
      targetProjectId,
      path,
      content,
      originalName,
      mimeType,
      ownerUserId,
    );
  }
}

export async function deleteProjectAttachments(
  dataDir: string,
  projectId: string,
): Promise<void> {
  await rm(projectAttachmentDir(dataDir, projectId), {
    force: true,
    recursive: true,
  });
}

export function pendingAttachmentPath(
  dataDir: string,
  projectId: string,
  id: string,
): string {
  return join(projectAttachmentDir(dataDir, projectId), ".pending", id);
}

async function writeInventoriedAttachment(
  db: DbConnection,
  dataDir: string,
  projectId: string,
  storedPath: string,
  content: Buffer,
  originalName: string,
  mimeType: string | null,
  ownerUserId?: string,
): Promise<void> {
  const existing = getProjectAttachment(db, projectId, storedPath);

  if (existing) {
    await ensureAttachmentReferenceExists(
      db,
      dataDir,
      projectId,
      storedPath,
      ownerUserId,
    );

    return;
  }

  const now = Date.now();

  const row = recordProjectAttachment(db, {
    projectId,
    storedPath,
    originalName,
    mimeType,
    sizeBytes: content.length,
    createdAt: now,
    readyAt: null,
    ...(ownerUserId === undefined ? {} : { ownerUserId }),
  });

  const pendingPath = pendingAttachmentPath(dataDir, projectId, row.id);

  const outputPath = resolveAttachmentPath(
    projectAttachmentDir(dataDir, projectId),
    storedPath,
  );

  let moved = false;

  try {
    await mkdir(dirname(pendingPath), { recursive: true });
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(pendingPath, content, { flag: "wx" });
    await rename(pendingPath, outputPath);
    moved = true;
    db.transaction(
      (tx) => {
        const current = getProjectAttachment(tx, projectId, storedPath);

        if (
          !current ||
          current.id !== row.id ||
          current.deletionClaimedAt !== null ||
          current.readyAt !== null
        )
          throw attachmentUnavailable(storedPath);
        tx.update(projectAttachments)
          .set({ readyAt: Date.now() })
          .where(eq(projectAttachments.id, row.id))
          .run();
      },
      { behavior: "immediate" },
    );
  } catch (error) {
    if (moved) {
      await rm(outputPath, { force: true }).catch(() => undefined);
    }

    await rm(pendingPath, { force: true }).catch(() => undefined);
    db.update(projectAttachments)
      .set({ deletionClaimedAt: Date.now() })
      .where(
        and(
          eq(projectAttachments.id, row.id),
          isNull(projectAttachments.readyAt),
        ),
      )
      .run();
    throw error;
  }
}

async function* walkFiles(root: string, prefix = ""): AsyncGenerator<string> {
  const dir = await opendir(join(root, prefix)).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  });

  if (!dir) return;

  for await (const entry of dir) {
    if (prefix === "" && entry.name === ".pending") continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;

    if (entry.isDirectory()) yield* walkFiles(root, path);
    else if (entry.isFile()) yield path;
    else throw new Error(`Attachment inventory cannot inspect ${path}`);
  }
}

export function walkProjectAttachmentFiles(
  dataDir: string,
  projectId: string,
): AsyncGenerator<string> {
  return walkFiles(projectAttachmentDir(dataDir, projectId));
}

export async function deleteInventoriedAttachmentFiles(
  dataDir: string,
  attachment: ProjectAttachmentRow,
): Promise<void> {
  const managed = parseManagedFileKey(attachment.storedPath);

  if (managed) {
    await rm(join(dataDir, "attachments", ".managed-v1", managed.id), {
      recursive: true,
      force: true,
    });

    return;
  }

  await rm(
    resolveAttachmentPath(
      projectAttachmentDir(dataDir, attachment.projectId),
      attachment.storedPath,
    ),
    { force: true },
  );
  await rm(
    pendingAttachmentPath(dataDir, attachment.projectId, attachment.id),
    { force: true },
  );
}
