import { copyFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import {
  getWorkspaceGitOperation,
  runGit,
} from "omnyo-environment-provider-host/git";
import type { WorkspaceSnapshot } from "../contract.js";

const LIFECYCLE = /^\.(?:omnyo|bb)-env-(setup|teardown)\.sh$/iu;

const PRIVATE_BASE_PATH =
  /(?:^|\/)(?:\.env(?:\.(?!(?:example|sample|template)$).*)?|\.git-credentials|\.netrc|\.pypirc|id_(?:rsa|dsa|ecdsa|ed25519)|\.aws\/credentials|\.docker\/config\.json)$/iu;

const PRIVATE_PATH =
  /(?:^|\/)(?:\.env(?:\.(?!(?:example|sample|template)$).*)?|\.ssh|\.aws|\.gnupg|\.docker|\.kube|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.yarnrc(?:\.yml)?|credentials?(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]+\.(?:pem|key|p8|p12|pfx|jks|keystore|mobileprovision))(?:\/|$)/iu;

const CREDENTIAL =
  /-----BEGIN [^-]*PRIVATE KEY-----|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:github_pat_|gh[pousr]_|sk-|xox[baprs]-)[\w-]{16,}|(?:password|passwd|secret|access[_-]?key|api[_-]?key|auth[_-]?token|token)\s*["']?\s*[:=]\s*["']?[\w+./=-]{8,}|\bhttps?:\/\/[^\s/:]+:[^\s/@]+@/iu;

const gitOptions = [
  "--no-optional-locks",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
];

const snapshotEnv = { GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1" };

async function inspect(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv = snapshotEnv,
) {
  const result = await runGit([...gitOptions, ...args], {
    cwd,
    env,
    timeoutMs: 120_000,
  });

  return result.stdout.trimEnd();
}

export async function assertStableGitState(cwd: string) {
  const [operation, entries] = await Promise.all([
    getWorkspaceGitOperation(cwd, { timeoutMs: 30_000 }),
    inspect(cwd, ["ls-files", "-v", "--stage", "-z"]),
  ]);

  if (operation.kind !== "none") {
    throw new Error(
      "Finish the Git operation or resolve conflicts before copying this workspace.",
    );
  }

  if (
    entries
      .split("\0")
      .some(
        (entry) =>
          entry !== "" &&
          !/^H (?:100644|100755|120000) [a-f0-9]+ 0\t/u.test(entry),
      )
  ) {
    throw new Error(
      "Cannot safely copy nested repositories, sparse, skipped or unmerged index entries.",
    );
  }
}

async function captureTrees(
  cwd: string,
  commit: string,
  env: NodeJS.ProcessEnv,
) {
  const [head, indexPath, untracked, visible, actual] = await Promise.all([
    inspect(cwd, ["rev-parse", "HEAD"]),
    inspect(cwd, ["rev-parse", "--git-path", "index"]),
    inspect(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]),
    inspect(cwd, [
      "diff",
      "--cached",
      "--name-only",
      "-z",
      "--ita-visible-in-index",
    ]),
    inspect(cwd, [
      "diff",
      "--cached",
      "--name-only",
      "-z",
      "--ita-invisible-in-index",
    ]),
    assertStableGitState(cwd),
  ]);

  if (visible !== actual)
    throw new Error(
      "Cannot preserve Git intent-to-add entries in a temporary copy.",
    );
  const nested = untracked.split("\0").find((path) => path.endsWith("/"));

  if (nested !== undefined) {
    throw new Error(
      `Cannot preserve nested repositories in a temporary copy: ${nested}`,
    );
  }

  if (!env.GIT_INDEX_FILE) throw new Error("Missing isolated Git index.");
  await copyFile(resolve(cwd, indexPath), env.GIT_INDEX_FILE);
  const indexTree = await inspect(cwd, ["write-tree"], env);
  await inspect(cwd, ["add", "-A", "--"], env);
  const workTree = await inspect(cwd, ["write-tree"], env);

  if (head !== commit) {
    const current = await inspect(cwd, ["rev-parse", head + "^{tree}"]);

    if (indexTree !== current || workTree !== current) {
      throw new Error(
        "Local edits belong to a different commit than the selected base. Select the current checkout or use committed files only.",
      );
    }

    const selected = await inspect(cwd, ["rev-parse", commit + "^{tree}"]);

    return { indexTree: selected, workTree: selected };
  }

  return { indexTree, workTree };
}

export async function withWorkspace<T>(
  args: {
    sourcePath: string;
    commit: string;
    includeLocalEdits: boolean;

    isolateIn?: string;
  },
  callback: (
    trees: Pick<WorkspaceSnapshot, "indexTree" | "workTree">,
    env: NodeJS.ProcessEnv,
  ) => Promise<T>,
): Promise<T> {
  const cwd = args.sourcePath;

  const [root, top, objectPath] = await Promise.all([
    realpath(cwd),
    inspect(cwd, ["rev-parse", "--show-toplevel"]).then((path) =>
      realpath(path),
    ),
    inspect(cwd, ["rev-parse", "--git-path", "objects"]),
  ]);

  if (root !== top)
    throw new Error("Temporary copies require the exact Git checkout root.");
  const objects = resolve(cwd, objectPath);
  const scratch = args.isolateIn ?? dirname(objects);
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, "snapshot-"));

  try {
    const env: NodeJS.ProcessEnv = {
      ...snapshotEnv,
      GIT_INDEX_FILE: join(dir, "index"),
    };

    if (args.isolateIn !== undefined) {
      if (objects.includes(delimiter))
        throw new Error("Unsupported Git object directory.");
      env.GIT_OBJECT_DIRECTORY = join(dir, "objects");
      env.GIT_ALTERNATE_OBJECT_DIRECTORIES = objects;
      await mkdir(env.GIT_OBJECT_DIRECTORY);
    }

    if (args.includeLocalEdits) {
      return await callback(await captureTrees(cwd, args.commit, env), env);
    }

    const tree = await inspect(
      cwd,
      ["rev-parse", args.commit + "^{tree}"],
      env,
    );

    return await callback({ indexTree: tree, workTree: tree }, env);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

export function requireMatchingTrees(
  actual: Pick<WorkspaceSnapshot, "indexTree" | "workTree">,
  expected: WorkspaceSnapshot,
) {
  if (
    actual.indexTree !== expected.indexTree ||
    actual.workTree !== expected.workTree
  ) {
    throw new Error(
      "The workspace changed or could not be reproduced exactly. Retry from a stable checkout.",
    );
  }
}

export async function snapshotObjects(
  cwd: string,
  commit: string,
  trees: Pick<WorkspaceSnapshot, "indexTree" | "workTree">,
  env: NodeJS.ProcessEnv,
) {
  const base = await inspect(cwd, ["rev-parse", commit + "^{tree}"], env);
  const objects = new Set([commit]);
  const files = new Map<string, string>();
  const hooks = new Set<string>();
  const checked = new Set<string>();

  for (const tree of new Set([base, trees.indexTree, trees.workTree])) {
    objects.add(tree);

    const listing = await inspect(
      cwd,
      ["ls-tree", "-r", "-t", "-z", tree],
      env,
    );

    const seen = new Set<string>();

    for (const entry of listing.split("\0")) {
      if (entry === "") continue;
      const split = entry.indexOf("\t");
      const [mode, type, sha] = entry.slice(0, split).split(" ");
      const path = entry.slice(split + 1);
      const key = path.normalize("NFC").toLowerCase();

      if (
        split < 0 ||
        !sha ||
        seen.has(key) ||
        /[\u0000-\u001f\ufffd\\:]|(?:^|\/)\.git(?:\/|$)/iu.test(path)
      ) {
        throw new Error("Unsafe or ambiguous Git paths cannot be transferred.");
      }

      seen.add(key);

      if (mode === "120000" || type === "commit") {
        throw new Error(
          "Symlinks and nested repositories cannot be transferred automatically.",
        );
      }

      objects.add(sha);

      if (type !== "blob") continue;

      if (tree === base) {
        if (PRIVATE_BASE_PATH.test(path))
          throw new Error("Cannot copy a committed credential file.");
        files.set(path, entry);

        if (LIFECYCLE.test(path)) hooks.add(path);
        continue;
      }

      if (files.get(path) === entry) continue;

      if (LIFECYCLE.test(path))
        throw new Error(
          "Commit local lifecycle hook changes before using a temporary copy.",
        );

      if (PRIVATE_PATH.test(path))
        throw new Error(
          "Refusing to transfer a potentially sensitive local file.",
        );

      if (!checked.has(sha)) {
        const contents = await inspect(cwd, ["cat-file", "blob", sha], env);

        if (CREDENTIAL.test(contents))
          throw new Error(
            "Refusing to transfer local changes containing a possible credential.",
          );
        checked.add(sha);
      }
    }

    for (const hook of hooks) {
      if (!seen.has(hook.toLowerCase()))
        throw new Error(
          "Commit local lifecycle hook changes before using a temporary copy.",
        );
    }
  }

  const setup = [...hooks].filter((path) => path.endsWith("-setup.sh")).length;

  if (setup > 1 || hooks.size - setup > 1)
    throw new Error("Keep only one setup and teardown hook before copying.");

  return { objects, workspace: { ...trees, setup: setup === 1 } };
}

export async function checkWorkspacePrerequisites(args: {
  sourcePath: string;
  commit: string;
  includeLocalEdits: boolean;
}): Promise<{ ok: boolean; hasSetupHook: boolean; issues: string[] }> {
  const issues: string[] = [];
  let hasSetupHook = false;
  const cwd = args.sourcePath;

  const [root, top] = await Promise.all([
    realpath(cwd),
    inspect(cwd, ["rev-parse", "--show-toplevel"]).then((path) =>
      realpath(path),
    ),
  ]);

  if (root !== top) {
    return {
      ok: false,
      hasSetupHook: false,
      issues: [
        "Temporary copies require the exact Git checkout root. Select the repository root directory and retry.",
      ],
    };
  }

  if (args.includeLocalEdits) {
    try {
      await assertStableGitState(cwd);
    } catch (error) {
      issues.push(
        error instanceof Error
          ? error.message
          : "Git workspace state is not stable enough for a temporary copy.",
      );
    }
  }

  const listing = await inspect(cwd, [
    "ls-tree",
    "-r",
    "-t",
    "-z",
    `${args.commit}^{tree}`,
  ]);

  const setupHooks: string[] = [];
  const teardownHooks: string[] = [];
  let symlinkFound: string | null = null;
  let nestedRepoFound: string | null = null;
  let privateFileFound: string | null = null;

  for (const entry of listing.split("\0")) {
    if (entry === "") continue;
    const split = entry.indexOf("\t");

    if (split < 0) continue;
    const [mode, type] = entry.slice(0, split).split(" ");
    const path = entry.slice(split + 1);

    if (mode === "120000" && symlinkFound === null) {
      symlinkFound = path;
    } else if (type === "commit" && nestedRepoFound === null) {
      nestedRepoFound = path;
    }

    if (type !== "blob") continue;

    if (PRIVATE_BASE_PATH.test(path) && privateFileFound === null) {
      privateFileFound = path;
    }

    if (LIFECYCLE.test(path)) {
      if (path.toLowerCase().endsWith("-setup.sh")) {
        setupHooks.push(path);
      } else {
        teardownHooks.push(path);
      }
    }
  }

  if (symlinkFound !== null) {
    issues.push(
      `Symlinks cannot be transferred automatically in a temporary copy (found: ${symlinkFound}). Replace or remove symlinks, or run on the original machine.`,
    );
  }

  if (nestedRepoFound !== null) {
    issues.push(
      `Nested repositories cannot be transferred automatically in a temporary copy (found: ${nestedRepoFound}). Run on the original machine instead.`,
    );
  }

  if (privateFileFound !== null) {
    issues.push(
      `Committed credential or env file cannot be copied automatically (found: ${privateFileFound}). Remove it from git or run on the original machine.`,
    );
  }

  if (setupHooks.length > 1 || teardownHooks.length > 1) {
    issues.push(
      "Keep only one setup and teardown hook (.omnyo-env-*.sh or .bb-env-*.sh) before creating a temporary copy.",
    );
  }

  hasSetupHook = setupHooks.length === 1;

  return {
    ok: issues.length === 0,
    hasSetupHook,
    issues,
  };
}
