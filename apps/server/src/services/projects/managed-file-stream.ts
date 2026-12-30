import fs from "node:fs/promises";
import path from "node:path";
import {
  assertManagedFile,
  assertRevision,
  cancelManagedFile,
  hashPrefix,
  managedCheckpoint,
  managedDirectory,
  managedStreamBytes,
  matchesManagedFile,
  offsetHeader,
  openRegularFile,
  prefixHeader,
  receiveManagedFile,
  streamManagedSource,
  type WrittenFile,
} from "@omnyo/process-utils/file-transfer";

interface ManagedFileAccess extends WrittenFile {
  id: string;
  root: string;
  authorized: () => boolean;
}

class TransferProblem extends Error {
  constructor(readonly status: number) {
    super("Attachment transfer unavailable");
  }
}

function reply(status: number, headers?: Record<string, string>) {
  return new Response(null, {
    status,
    headers: { "cache-control": "private, no-store", ...headers },
  });
}

function version(request: Request, sizeBytes: number) {
  const offsetText = request.headers.get(offsetHeader) ?? "0";
  const offset = Number(offsetText);
  const prefix = request.headers.get(prefixHeader);

  if (
    !Number.isSafeInteger(offset) ||
    String(offset) !== offsetText ||
    offset < 0 ||
    offset >= sizeBytes ||
    (offset > 0 && !prefix)
  )
    throw new TransferProblem(409);

  return { offset, prefix };
}

async function download(
  request: Request,
  args: ManagedFileAccess,
  original: string,
  check: () => void,
) {
  const { offset, prefix } = version(request, args.sizeBytes);
  const file = await openRegularFile(original);

  const close = async () => {
    request.signal.removeEventListener("abort", abort);
    await file.close();
  };

  const abort = () => {
    void close().catch(() => {});
  };

  try {
    check();
    const meta = await assertRevision(file, original);

    if (meta.sizeBytes !== args.sizeBytes) throw new TransferProblem(409);
    const hash = await hashPrefix(file, offset, check);

    if (prefix !== null && hash.copy().digest("hex") !== prefix)
      throw new TransferProblem(409);
    check();
    request.signal.addEventListener("abort", abort, { once: true });

    const body = streamManagedSource({
      ...args,
      ...meta,
      path: original,
      file,
      check,
      offset,
      hash,
      onClose: close,
    });

    return new Response(body, {
      status: 200,
      headers: {
        "cache-control": "private, no-store",
        "content-type": "application/octet-stream",
        "content-disposition": "attachment",
        "x-content-type-options": "nosniff",
        "content-length": String(args.sizeBytes - offset),
        [offsetHeader]: String(offset),
      },
    });
  } catch (err) {
    await close();
    throw err;
  }
}

// SAFETY: The LAN route verifies the scoped grant before supplying metadata. Never use a path from the request.
export async function createManagedFileResponse(
  request: Request,
  args: ManagedFileAccess,
): Promise<Response> {
  const check = () => {
    request.signal.throwIfAborted();

    if (!args.authorized()) throw new TransferProblem(403);
  };

  try {
    check();
    assertManagedFile(args);
    const directory = await managedDirectory(args.root, args.id);
    const original = path.join(directory, "original");
    const receiver = { ...args, directory, check, signal: request.signal };
    check();

    if (request.method === "GET")
      return await download(request, args, original, check);

    if (request.method === "DELETE") {
      await cancelManagedFile(directory);

      return reply(204);
    }

    if (request.method !== "HEAD" && request.method !== "PUT")
      return reply(405);

    const existing = await fs.lstat(original).catch((err: unknown) => {
      if (err instanceof Error && "code" in err && err.code === "ENOENT")
        return undefined;
      throw err;
    });

    if (existing) {
      if (
        !existing.isFile() ||
        !(await matchesManagedFile(original, args, check))
      )
        throw new TransferProblem(409);
      check();

      return reply(200, {
        [offsetHeader]: String(args.sizeBytes),
        [prefixHeader]: args.sha256,
      });
    }

    if (request.method === "HEAD") {
      const { offset, prefix } = await managedCheckpoint(receiver);
      check();

      return reply(200, {
        [offsetHeader]: String(offset),
        [prefixHeader]: prefix,
      });
    }

    const { offset, prefix } = version(request, args.sizeBytes);
    const length = request.headers.get("content-length");
    const body = request.body;

    if (
      !body ||
      (length !== null && Number(length) !== args.sizeBytes - offset)
    )
      return reply(400);
    await receiveManagedFile({
      ...receiver,
      destinationPath: original,
      openSource: async (saved, digest, signal) => {
        if (saved !== offset || (prefix !== null && prefix !== digest))
          throw new TransferProblem(409);

        return managedStreamBytes(body, signal);
      },
    });

    return reply(201);
  } catch (error) {
    if (error instanceof TransferProblem) return reply(error.status);

    if (error instanceof Error && "code" in error) {
      if (error.code === "ENOENT") return reply(404);

      if (error.code === "ENOSPC" || error.code === "EDQUOT") return reply(507);
    }

    return reply(409);
  }
}
