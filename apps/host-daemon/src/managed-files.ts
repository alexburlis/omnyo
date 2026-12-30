import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  assertManagedFile,
  assertManagedId,
  guardDirectory,
  managedDirectory,
  matchesManagedFile,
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
    const scope = createHash("sha256")
      .update(root)
      .update("\0")
      .update(args.threadId)
      .digest("hex");

    const directory = await managedDirectory(
      path.dirname(root),
      "managed-incoming",
      scope,
      args.id,
    );

    await unchanged();
    await receiveManagedFile({
      ...args,
      check,
      directory,
      destinationPath: file,
    });
    await unchanged();
    check();

    return file;
  }

  throw new Error("Too many existing attachment versions");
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

      for (const owned of ["partial", "checkpoint.json"])
        await fs.rm(path.join(dir, owned), { force: true });
      await fs.rmdir(dir).catch(() => {});
    }

    await fs.rmdir(container).catch(() => {});
  }
}
