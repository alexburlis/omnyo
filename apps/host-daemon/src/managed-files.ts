import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  assertManagedFile,
  assertManagedId,
  assertRevision,
  guardDirectory,
  managedDirectory,
  matchesManagedFile,
  openRegularFile,
  portableFilename,
  receiveManagedFile,
  type ManagedSource,
  type WrittenFile,
} from "@omnyo/process-utils/file-transfer";

interface ManagedStage extends WrittenFile {
  threadStorageRootPath: string;
  threadId: string;
  name: string;
  id: string;
  openSource: ManagedSource;
  signal?: AbortSignal;
}

function incomingScope(root: string, threadId: string) {
  return createHash("sha256")
    .update(root)
    .update("\0")
    .update(threadId)
    .digest("hex");
}

// INVARIANT: Force a clone so unsupported volumes never silently duplicate a large file.
const cloneFileScript = `
ObjC.import("Foundation");
ObjC.bindFunction("clonefile", ["int", ["char *", "char *", "int"]]);
function run(argv) {
  if ($.clonefile(argv[0], argv[1], 1) !== 0) throw Error("Clone unavailable");
}`;

const execute = promisify(execFile);

async function cloneToPrivateDirectory(source: string, target: string) {
  if (process.platform === "darwin") {
    await execute(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", cloneFileScript, source, target],
      {
        timeout: 5000,
        maxBuffer: 4096,
      },
    );
  } else {
    await fs.copyFile(
      source,
      target,
      constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE,
    );
  }
}

async function clonePrivateFile(source: string, target: string, mode: number) {
  if (process.platform !== "darwin" && process.platform !== "linux")
    return false;
  const input = await openRegularFile(source).catch(() => undefined);

  if (!input) return false;
  let created = false;

  try {
    const before = await assertRevision(input, source);

    if ((await input.stat()).nlink !== 1) return false;
    await cloneToPrivateDirectory(source, target);
    created = true;
    const copy = await openRegularFile(target);

    try {
      await assertRevision(input, source, before.revision);

      if ((await copy.stat()).nlink !== 1)
        throw new Error("Unexpected attachment link");
      await copy.chmod(mode);
      await copy.sync();
    } finally {
      await copy.close();
    }

    return true;
  } catch {
    if (created) await fs.unlink(target).catch(() => {});

    return false;
  } finally {
    await input.close();
  }
}

const publishScript = `
ObjC.import("Foundation");
ObjC.bindFunction("renamex_np", ["int", ["char *", "char *", "unsigned int"]]);
function run(argv) {
  const RENAME_EXCL = 0x00000004;
  const RENAME_NOFOLLOW_ANY = 0x00000010;
  if ($.renamex_np(argv[0], argv[1], RENAME_EXCL | RENAME_NOFOLLOW_ANY) !== 0)
    throw Error("Cannot publish managed attachment");
}`;

async function restoreManagedCopy(
  args: ManagedStage,
  original: string,
  file: string,
  unchanged: () => Promise<void>,
  check: () => void,
) {
  const candidate = path.join(
    path.dirname(original),
    "working-" + randomUUID(),
  );

  if (!(await clonePrivateFile(original, candidate, 0o600))) return false;
  let published = false;

  try {
    const handle = await openRegularFile(candidate);

    try {
      const before = await assertRevision(handle, candidate);

      if (!(await matchesManagedFile(candidate, args, check))) return false;

      const source = path.join(
        await fs.realpath(path.dirname(candidate)),
        path.basename(candidate),
      );

      const destination = path.join(
        await fs.realpath(path.dirname(file)),
        path.basename(file),
      );

      await unchanged();
      await assertRevision(handle, source, before.revision);
      check();

      try {
        if (process.platform === "darwin") {
          await execute(
            "/usr/bin/osascript",
            ["-l", "JavaScript", "-e", publishScript, source, destination],
            {
              timeout: 5000,
              maxBuffer: 4096,
            },
          );
          published = true;
        } else {
          await fs.copyFile(
            source,
            destination,
            constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE,
          );
        }
      } catch {
        if (await fs.lstat(file).catch(() => undefined))
          throw new Error("Attachment destination changed");

        return false;
      }

      return true;
    } finally {
      await handle.close();
    }
  } finally {
    if (!published) {
      await unchanged();
      await fs.unlink(candidate);
    }
  }
}

// SAFETY: Only the authenticated coordinator can select a version. The worker owns all paths.
export async function stageManagedFile(args: ManagedStage): Promise<string> {
  assertManagedFile(args);
  assertManagedId(args.threadId);
  assertManagedId(args.id);
  const check = () => args.signal?.throwIfAborted();
  check();
  const root = args.threadStorageRootPath;

  const destination = await managedDirectory(
    root,
    args.threadId,
    "Attachments",
    args.id,
  );

  const unchanged = await guardDirectory(destination);

  for (let n = 0; n < 100; n++) {
    check();

    const filename = portableFilename(
      "file-" + path.posix.basename(args.name.replaceAll("\\", "/")),
      n ? "-" + n : "",
    );

    const file = path.join(destination, filename);

    const exists = await fs.lstat(file).catch((err: unknown) => {
      if (err instanceof Error && "code" in err && err.code === "ENOENT")
        return undefined;
      throw err;
    });

    if (exists) {
      if (await matchesManagedFile(file, args, check)) {
        await unchanged();
        check();

        return file;
      }

      continue;
    }

    // SAFETY: Never put unfinished downloads inside the orphan sweep or the agent's writable tree.
    const directory = await managedDirectory(
      path.dirname(root),
      "managed-incoming",
      incomingScope(root, args.threadId),
      args.id,
    );

    const verifyDirectory = await guardDirectory(directory);
    const original = path.join(directory, "original");

    const verifyPaths = async () => {
      await unchanged();
      await verifyDirectory();
    };

    await unchanged();

    if (!(await restoreManagedCopy(args, original, file, verifyPaths, check))) {
      await verifyPaths();
      check();
      await receiveManagedFile({
        ...args,
        check,
        directory,
        destinationPath: file,
        preserveVerified: async (partial) => {
          await clonePrivateFile(partial, original, 0o400);
        },
      });
    }

    await unchanged();
    check();

    return file;
  }

  throw new Error("Too many existing attachment versions");
}

async function removePrivateCopies(directory: string) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile()) continue;

    if (
      entry.name === "original" ||
      /^working-[a-f0-9-]{36}$/u.test(entry.name)
    )
      await fs.unlink(path.join(directory, entry.name));
  }
}

export async function removeThreadManagedCopies(
  rootPath: string,
  threadId: string,
) {
  const base = path.join(path.dirname(rootPath), "managed-incoming");
  const scope = path.join(base, incomingScope(rootPath, threadId));

  for (const item of [base, scope]) {
    const stat = await fs.lstat(item).catch((err: unknown) => {
      if (err instanceof Error && "code" in err && err.code === "ENOENT")
        return undefined;
      throw err;
    });

    if (!stat?.isDirectory()) return;
  }

  for (const entry of await fs.readdir(scope, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-zA-Z0-9_-]{1,128}$/u.test(entry.name))
      continue;
    await removePrivateCopies(path.join(scope, entry.name));
  }
}

// INVARIANT: Run before daemon admission when no worker download can be in flight.
export async function pruneManagedPartials(dataDir: string) {
  const root = path.join(dataDir, "managed-incoming");
  const staleBefore = Date.now() - 24 * 60 * 60 * 1000;

  if (!(await fs.lstat(root).catch(() => null))?.isDirectory()) return;

  for (const scope of await fs.readdir(root, { withFileTypes: true })) {
    if (!scope.isDirectory() || !/^[a-f0-9]{64}$/u.test(scope.name)) continue;
    const container = path.join(root, scope.name);

    for (const entry of await fs.readdir(container, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-zA-Z0-9_-]{1,128}$/u.test(entry.name))
        continue;
      const dir = path.join(container, entry.name);
      const stat = await fs.lstat(dir);

      if (!stat.isDirectory() || stat.mtimeMs >= staleBefore) continue;

      const partial = await fs
        .lstat(path.join(dir, "partial"))
        .catch(() => null);

      if (partial && (!partial.isFile() || partial.mtimeMs >= staleBefore))
        continue;

      await removePrivateCopies(dir);

      for (const owned of ["partial", "checkpoint.json"])
        await fs.rm(path.join(dir, owned), { force: true });
      await fs.rmdir(dir).catch(() => {});
    }

    await fs.rmdir(container).catch(() => {});
  }
}
