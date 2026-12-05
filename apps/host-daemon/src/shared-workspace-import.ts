import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import path from "node:path";
import {
  execPortableFile,
  withoutPortableProcessSandbox,
} from "@omnyo/process-utils";

const IMPORT_MAX_BYTES = 256 * 1024 * 1024;

const IMPORT_MAX_FILES = 50_000;

async function regularFile(file: string): Promise<string> {
  const metadata = await lstat(file);

  if (
    !metadata.isFile() ||
    metadata.size > 8 * 1024 * 1024 ||
    (await realpath(file)) !== file
  )
    throw new Error(
      "Shared source metadata must be bounded regular files without symlinked ancestors",
    );

  return readFile(file, "utf8");
}

async function objectStore(
  source: string,
): Promise<{ directory: string; head: string }> {
  const dotGit = path.join(source, ".git");
  const metadata = await lstat(dotGit);
  let gitDir = dotGit;

  if (metadata.isFile()) {
    const pointer = await regularFile(dotGit);
    const match = /^gitdir: ([^\r\n]+)\n?$/u.exec(pointer);

    if (!match?.[1]) throw new Error("Invalid source Git directory");
    gitDir = path.resolve(source, match[1]);
  } else if (!metadata.isDirectory())
    throw new Error("Shared source Git directory cannot be a symlink");
  gitDir = await realpath(gitDir);
  let common = gitDir;

  try {
    const commonPointer = (
      await regularFile(path.join(gitDir, "commondir"))
    ).trim();

    if (
      !metadata.isFile() ||
      commonPointer !== "../.." ||
      path.basename(path.dirname(gitDir)) !== "worktrees"
    )
      throw new Error("Unsupported source common directory geometry");
    common = await realpath(path.resolve(gitDir, commonPointer));
    const backPointer = (await regularFile(path.join(gitDir, "gitdir"))).trim();

    if (
      !path.isAbsolute(backPointer) ||
      common !== path.dirname(path.dirname(gitDir)) ||
      (await realpath(backPointer)) !== dotGit
    )
      throw new Error(
        "Source Git directory does not point back to the assigned workspace",
      );
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;

    if (metadata.isFile())
      throw new Error("Linked source has no verified common directory");
  }

  const directory = path.join(common, "objects");

  if (!(await lstat(directory)).isDirectory())
    throw new Error("Shared object storage must be a real directory");
  let files = 0;

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink())
      throw new Error("Shared object storage cannot follow symlinks");

    if (!entry.isDirectory()) continue;
    const subdirectory = path.join(directory, entry.name);

    for (const item of await readdir(subdirectory, { withFileTypes: true })) {
      if (
        ++files > IMPORT_MAX_FILES ||
        item.isSymbolicLink() ||
        item.isDirectory() ||
        (entry.name === "info" && item.name === "alternates")
      )
        throw new Error(
          "Shared object storage contains unsupported indirection",
        );
    }
  }

  const headValue = (await regularFile(path.join(gitDir, "HEAD"))).trim();

  if (/^[a-f\d]{40}$/u.test(headValue)) return { directory, head: headValue };
  const ref = /^ref: (refs\/heads\/[a-zA-Z0-9_./-]+)$/u.exec(headValue)?.[1];

  if (
    !ref ||
    ref.split("/").some((part) => part === ".." || part === "." || part === "")
  )
    throw new Error("Unsupported source Git ref");
  let head: string;

  try {
    head = (await regularFile(path.join(common, ref))).trim();
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
    head =
      (await regularFile(path.join(common, "packed-refs")))
        .split("\n")
        .find((line) => line.split(" ")[1] === ref)
        ?.split(" ")[0] ?? "";
  }

  if (!/^[a-f\d]{40}$/u.test(head))
    throw new Error("Shared source HEAD is not an immutable object");

  return { directory, head };
}

/** Reads tracked source objects without loading source config or executing its hooks. */
export async function importSharedWorkspace(args: {
  sourcePath: string;
  workspacePath: string;
  scratchPath: string;
}): Promise<void> {
  return withoutPortableProcessSandbox(async () => {
    const sourcePath = await realpath(args.sourcePath);
    const source = await objectStore(sourcePath);
    await mkdir(args.workspacePath, { mode: 0o700 });
    await mkdir(args.scratchPath, { mode: 0o700 });
    const emptyTemplate = path.join(args.scratchPath, "template");
    await mkdir(emptyTemplate);

    const env: NodeJS.ProcessEnv = {
      PATH: "/usr/bin:/bin",
      HOME: args.scratchPath,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_ATTR_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_TEMPLATE_DIR: emptyTemplate,
    };

    const git = (
      argv: string[],
      extra: NodeJS.ProcessEnv = {},
      input?: string,
    ) =>
      execPortableFile(
        "/usr/bin/git",
        [
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "core.fsmonitor=false",
          "-c",
          "core.attributesFile=/dev/null",
          ...argv,
        ],
        {
          cwd: args.workspacePath,
          env: { ...env, ...extra },
          maxBuffer: 32 * 1024 * 1024,
          timeout: 30_000,
          ...(input === undefined ? {} : { input }),
        },
      );

    try {
      await git(["init", "--quiet"]);

      const sourceEnv = {
        GIT_OBJECT_DIRECTORY: source.directory,
        GIT_INDEX_FILE: path.join(args.scratchPath, "index"),
      };

      await git(["read-tree", source.head], sourceEnv);

      const { stdout: tree } = await git(
        ["ls-files", "--stage", "-z"],
        sourceEnv,
      );

      const objects: string[] = [];

      for (const entry of tree.split("\0").filter(Boolean)) {
        const match = /^(100644|100755) ([a-f\d]{40}) 0\t(.+)$/su.exec(entry);
        const name = match?.[3];

        if (
          !match?.[2] ||
          !name ||
          name
            .split("/")
            .some(
              (part) => !part || part === ".." || part.toLowerCase() === ".git",
            ) ||
          path.isAbsolute(name) ||
          objects.length >= IMPORT_MAX_FILES
        )
          throw new Error(
            "Shared source contains unsupported paths, links or submodules",
          );
        objects.push(match[2]);
      }

      let bytes = 0;

      if (objects.length > 0) {
        const { stdout: sizes } = await git(
          ["cat-file", "--batch-check=%(objectsize)"],
          sourceEnv,
          `${objects.join("\n")}\n`,
        );

        for (const size of sizes.trim().split("\n")) {
          if (!/^\d+$/u.test(size))
            throw new Error("Shared source object is unavailable");
          bytes += Number(size);
        }
      }

      if (bytes > IMPORT_MAX_BYTES)
        throw new Error("Shared source exceeds the import size limit");
      await git(["checkout-index", "--all", "--force"], sourceEnv);
      await git(["add", "--force", "--all"]);
      await git([
        "-c",
        "user.name=Omnyo",
        "-c",
        "user.email=agent@users.invalid",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "Imported shared workspace",
      ]);
    } catch (error) {
      await rm(args.workspacePath, { recursive: true, force: true });
      throw error;
    } finally {
      await rm(args.scratchPath, { recursive: true, force: true });
    }

    if (!(await stat(args.workspacePath)).isDirectory())
      throw new Error("Shared source did not produce a workspace");
  });
}
