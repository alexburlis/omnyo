import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { isFsErrorWithCode } from "./fs-errors.js";
import {
  assertManagedFile,
  assertManagedId,
  assertRevision,
  hashPrefix,
  openRegularFile,
  type ManagedSource,
  type TransferCheck,
} from "./managed-source.js";
import type { WrittenFile } from "./verified-file-transfer.js";

const checkpointBytes = 8 * 1024 * 1024;

export async function managedDirectory(root: string, ...parts: string[]) {
  if (!path.isAbsolute(root)) throw new Error("Missing attachment root");
  await fs.mkdir(root, { recursive: true, mode: 0o700 });

  if (!(await fs.lstat(root)).isDirectory())
    throw new Error("Invalid attachment root");
  let dir = root;

  for (const part of parts) {
    assertManagedId(part);
    dir = path.join(dir, part);

    try {
      await fs.mkdir(dir, { mode: 0o700 });
    } catch (error) {
      if (!isFsErrorWithCode(error, "EEXIST")) throw error;
    }

    if (!(await fs.lstat(dir)).isDirectory())
      throw new Error("Invalid attachment directory");
  }

  return dir;
}

export async function guardDirectory(
  dir: string,
): Promise<() => Promise<void>> {
  const original = await fs.lstat(dir);
  const resolved = await fs.realpath(dir);

  if (!original.isDirectory()) throw new Error("Invalid attachment directory");

  return async () => {
    const now = await fs.lstat(dir);

    if (
      !now.isDirectory() ||
      original.ino !== now.ino ||
      original.dev !== now.dev ||
      resolved !== (await fs.realpath(dir))
    )
      throw new Error("Attachment directory changed");
  };
}

export async function matchesManagedFile(
  filePath: string,
  expected: WrittenFile,
  check: TransferCheck,
) {
  const file = await openRegularFile(filePath).catch((err: unknown) => {
    if (!isFsErrorWithCode(err, "ENOENT")) throw err;

    return undefined;
  });

  if (!file) return undefined;

  try {
    const meta = await assertRevision(file, filePath);

    if (meta.sizeBytes !== expected.sizeBytes) return false;
    const hash = await hashPrefix(file, expected.sizeBytes, check);
    await assertRevision(file, filePath, meta.revision);

    return hash.digest("hex") === expected.sha256;
  } finally {
    await file.close();
  }
}

interface Receiver extends WrittenFile {
  directory: string;
  signal?: AbortSignal;
  check: TransferCheck;
}

function discard(dir: string) {
  return Promise.all(
    ["partial", "checkpoint.json"].map((file) =>
      fs.rm(path.join(dir, file), { force: true }),
    ),
  );
}

async function resume(args: Receiver, file: FileHandle) {
  const record = path.join(args.directory, "checkpoint.json");
  const empty = () => ({ offset: 0, hash: createHash("sha256") });

  try {
    const stat = await fs.lstat(record);

    if (!stat.isFile() || stat.size > 1024) return empty();
    const saved: unknown = JSON.parse(await fs.readFile(record, "utf8"));

    if (
      !saved ||
      typeof saved !== "object" ||
      !("offset" in saved) ||
      typeof saved.offset !== "number" ||
      !Number.isSafeInteger(saved.offset) ||
      saved.offset <= 0 ||
      saved.offset >= args.sizeBytes ||
      !("sha256" in saved) ||
      saved.sha256 !== args.sha256 ||
      !("prefix" in saved) ||
      !("sizeBytes" in saved) ||
      saved.sizeBytes !== args.sizeBytes ||
      (await file.stat()).size < saved.offset
    )
      return empty();
    const hash = await hashPrefix(file, saved.offset, args.check);

    if (hash.copy().digest("hex") !== saved.prefix) return empty();

    return { offset: saved.offset, hash };
  } catch (err) {
    if (isFsErrorWithCode(err, "ENOENT") || err instanceof SyntaxError)
      return empty();
    throw err;
  }
}

async function checkpoint(args: Receiver, offset: number, prefix: string) {
  const temporary = path.join(args.directory, randomUUID());

  try {
    await fs.writeFile(
      temporary,
      JSON.stringify({
        offset,
        prefix,
        sizeBytes: args.sizeBytes,
        sha256: args.sha256,
      }),
      { flag: "wx", flush: true, mode: 0o600 },
    );
    await fs.rename(temporary, path.join(args.directory, "checkpoint.json"));
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export async function managedCheckpoint(args: Receiver) {
  assertManagedFile(args);

  const file = await openRegularFile(
    path.join(args.directory, "partial"),
  ).catch((err: unknown) => {
    if (!isFsErrorWithCode(err, "ENOENT")) throw err;

    return undefined;
  });

  try {
    const { offset, hash } = file
      ? await resume(args, file)
      : { offset: 0, hash: createHash("sha256") };

    return { offset, prefix: hash.digest("hex") };
  } finally {
    await file?.close();
  }
}

const active = new Map<
  string,
  { controller: AbortController; done: Promise<void> }
>();

export async function cancelManagedFile(directory: string) {
  const transfer = active.get(directory);

  if (transfer) {
    transfer.controller.abort();
    await transfer.done;
  } else {
    await discard(directory);
  }
}

export async function receiveManagedFile(
  args: Receiver & {
    destinationPath: string;
    openSource: ManagedSource;
    preserveVerified?: (partial: string) => Promise<void>;
  },
) {
  assertManagedFile(args);

  if (active.has(args.directory))
    throw new Error("Attachment already transferring");
  const controller = new AbortController();

  const signal = args.signal
    ? AbortSignal.any([args.signal, controller.signal])
    : controller.signal;

  const check = () => {
    signal.throwIfAborted();
    args.check();
  };

  let finish!: () => void;

  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });

  active.set(args.directory, { controller, done });
  const partial = path.join(args.directory, "partial");
  let file: FileHandle | undefined;
  let remove = false;

  try {
    check();
    const verifyDirectory = await guardDirectory(args.directory);

    const verifyDestination = await guardDirectory(
      path.dirname(args.destinationPath),
    );

    file = await fs.open(
      partial,
      constants.O_CREAT |
        constants.O_RDWR |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
      0o600,
    );
    const stat = await file.stat();

    if (!stat.isFile() || stat.nlink !== 1)
      throw new Error("Invalid partial attachment");
    const state = await resume({ ...args, check }, file);

    let offset = state.offset,
      last = offset;

    await file.truncate(offset);
    check();

    const source = await args.openSource(
      offset,
      state.hash.copy().digest("hex"),
      signal,
    );

    for await (const block of source) {
      check();

      if (block.length > args.sizeBytes - offset)
        throw new Error("Attachment exceeds expected size");

      for (let pos = 0; pos < block.length;) {
        const { bytesWritten } = await file.write(
          block,
          pos,
          Math.min(block.length - pos, checkpointBytes - (offset - last)),
          offset,
        );

        if (!bytesWritten) throw new Error("Attachment write stalled");
        state.hash.update(block.subarray(pos, pos + bytesWritten));
        pos += bytesWritten;
        offset += bytesWritten;

        if (offset - last === checkpointBytes && offset < args.sizeBytes) {
          await file.sync();
          await verifyDirectory();
          check();
          await checkpoint(args, offset, state.hash.copy().digest("hex"));
          last = offset;
        }
      }
    }

    check();

    if (offset !== args.sizeBytes) throw new Error("Attachment incomplete");

    if (state.hash.digest("hex") !== args.sha256) {
      remove = true;
      throw new Error("Attachment verification failed");
    }

    await file.sync();
    await verifyDirectory();
    await verifyDestination();
    const meta = await assertRevision(file, partial);

    if (meta.sizeBytes !== offset) throw new Error("Attachment changed");
    check();

    // SAFETY: Capture a verified private copy before the working path can be edited.
    if (args.preserveVerified) {
      await args.preserveVerified(partial);
      await verifyDirectory();
      await verifyDestination();
      await assertRevision(file, partial, meta.revision);
      check();
    }

    // SAFETY: Atomic create-only publication of fresh downloaded bytes. Never link to the original.
    await fs.link(partial, args.destinationPath);
    remove = true;
  } finally {
    try {
      await file?.close();

      if (remove || controller.signal.aborted) await discard(args.directory);
    } finally {
      active.delete(args.directory);
      finish();
    }
  }
}
