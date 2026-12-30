import { createHash, type Hash } from "node:crypto";
import { constants } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import type { WrittenFile } from "./verified-file-transfer.js";

export type ManagedFetch = (
  path: string,
  init: RequestInit & { duplex?: "half" },
) => Promise<Response>;

export type ManagedSource = (
  offset: number,
  prefixSha256: string,
  signal?: AbortSignal,
) => Promise<AsyncIterable<Uint8Array>>;

export type TransferCheck = () => void;

export const offsetHeader = "x-omnyo-offset";

export const prefixHeader = "x-omnyo-prefix-sha256";

const blockBytes = 256 * 1024;

export function assertManagedFile(file: WrittenFile) {
  if (
    !Number.isSafeInteger(file.sizeBytes) ||
    file.sizeBytes < 1 ||
    !/^[0-9a-f]{64}$/.test(file.sha256)
  )
    throw new Error("Invalid managed attachment");
}

export function assertManagedId(id: string) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id))
    throw new Error("Invalid attachment identifier");
}

function fileRoute(id: string) {
  assertManagedId(id);

  return "/internal/managed-files/" + id;
}

export async function assertRevision(
  file: FileHandle,
  path: string,
  expected?: string,
) {
  const stat = await file.stat({ bigint: true });
  const disk = await fs.lstat(path, { bigint: true });

  const key = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(
    ":",
  );

  if (
    !stat.isFile() ||
    !disk.isFile() ||
    disk.dev !== stat.dev ||
    disk.ino !== stat.ino ||
    (expected !== undefined && key !== expected)
  )
    throw new Error("Attachment changed during transfer");

  return { revision: key, sizeBytes: Number(stat.size) };
}

export async function openRegularFile(path: string) {
  if (!(await fs.lstat(path)).isFile())
    throw new Error("Select a regular file");

  return fs.open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
}

async function readBlock(file: FileHandle, offset: number, remaining: number) {
  const block = Buffer.allocUnsafe(Math.min(remaining, blockBytes));
  const { bytesRead } = await file.read(block, 0, block.length, offset);

  if (!bytesRead) throw new Error("Attachment ended prematurely");

  return block.subarray(0, bytesRead);
}

export async function hashPrefix(
  file: FileHandle,
  size: number,
  check: TransferCheck,
) {
  const hash = createHash("sha256");

  for (let offset = 0; offset < size;) {
    check();
    const block = await readBlock(file, offset, size - offset);
    hash.update(block);
    offset += block.length;
  }

  return hash;
}

export async function describeManagedFile(path: string, signal?: AbortSignal) {
  const file = await openRegularFile(path);

  try {
    const meta = await assertRevision(file, path);

    if (!Number.isSafeInteger(meta.sizeBytes) || meta.sizeBytes < 1)
      throw new Error("Select a nonempty file");

    const sha256 = (
      await hashPrefix(file, meta.sizeBytes, () => signal?.throwIfAborted())
    ).digest("hex");

    await assertRevision(file, path, meta.revision);

    return { ...meta, sha256 };
  } finally {
    await file.close();
  }
}

export function streamManagedSource(
  args: WrittenFile & {
    file: FileHandle;
    path: string;
    revision: string;
    offset: number;
    hash: Hash;
    check: TransferCheck;
    onProgress?: (sentBytes: number) => void;
    onClose?: () => Promise<void>;
  },
) {
  let offset = args.offset;

  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      try {
        args.check();

        const block = await readBlock(
          args.file,
          offset,
          args.sizeBytes - offset,
        );

        args.hash.update(block);
        offset += block.length;

        if (offset === args.sizeBytes) {
          if (args.hash.digest("hex") !== args.sha256)
            throw new Error("Attachment content changed");
          await assertRevision(args.file, args.path, args.revision);
        }

        args.check();
        controller.enqueue(block);
        args.onProgress?.(offset);

        if (offset === args.sizeBytes) {
          controller.close();
          await args.onClose?.();
        }
      } catch (error) {
        await args.onClose?.();
        throw error;
      }
    },
    cancel: args.onClose,
  });
}

export async function uploadManagedFile(
  args: WrittenFile & {
    id: string;
    path: string;
    revision: string;
    fetch: ManagedFetch;
    signal?: AbortSignal;
    onProgress?: (sentBytes: number) => void;
  },
) {
  assertManagedFile(args);
  const route = fileRoute(args.id);
  const check = () => args.signal?.throwIfAborted();
  const file = await openRegularFile(args.path);

  try {
    check();
    const meta = await assertRevision(file, args.path, args.revision);

    if (meta.sizeBytes !== args.sizeBytes)
      throw new Error("Attachment changed");

    const status = await args.fetch(route, {
      method: "HEAD",
      signal: args.signal,
      redirect: "error",
    });

    if (!status.ok)
      throw new Error("Attachment status unavailable (" + status.status + ")");
    const offset = Number(status.headers.get(offsetHeader) ?? NaN);
    const prefix = status.headers.get(prefixHeader);

    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > args.sizeBytes ||
      !prefix
    )
      throw new Error("Invalid upload checkpoint");
    const hash = await hashPrefix(file, offset, check);

    if (hash.copy().digest("hex") !== prefix)
      throw new Error("Attachment differs from saved upload");
    args.onProgress?.(offset);

    if (offset === args.sizeBytes) {
      if (prefix !== args.sha256)
        throw new Error("Invalid published attachment");
      await assertRevision(file, args.path, args.revision);

      return;
    }

    const response = await args.fetch(route, {
      method: "PUT",
      duplex: "half",
      signal: args.signal,
      redirect: "error",
      headers: {
        [offsetHeader]: String(offset),
        [prefixHeader]: prefix,
        "content-type": "application/octet-stream",
        "content-length": String(args.sizeBytes - offset),
      },
      body: streamManagedSource({ ...args, offset, hash, file, check }),
    });

    await response.body?.cancel();

    if (!response.ok)
      throw new Error(
        "Attachment upload interrupted (" + response.status + ")",
      );
  } finally {
    await file.close();
  }
}

export async function* managedStreamBytes(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
) {
  const reader = body.getReader();

  const cancel = () => {
    void reader.cancel().catch(() => {});
  };

  signal?.addEventListener("abort", cancel, { once: true });

  try {
    for (;;) {
      signal?.throwIfAborted();
      const chunk = await reader.read();

      if (chunk.done) return;
      yield chunk.value;
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function managedDownloadSource(
  fetchFn: ManagedFetch,
  id: string,
  signal?: AbortSignal,
): ManagedSource {
  return async (offset, prefixSha256, attempt) => {
    const requestSignal =
      signal && attempt
        ? AbortSignal.any([signal, attempt])
        : (signal ?? attempt);

    const response = await fetchFn(fileRoute(id), {
      method: "GET",
      signal: requestSignal,
      redirect: "error",
      headers: { [offsetHeader]: String(offset), [prefixHeader]: prefixSha256 },
    });

    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(
        "Attachment download unavailable (" + response.status + ")",
      );
    }

    return managedStreamBytes(response.body, requestSignal);
  };
}
