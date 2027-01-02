import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { getGitCommonDir, runGit, WorkspaceError } from "../git.js";
import type { CowWorkspaceEngine } from "./engine.js";
import { atomicWriteJson, hashRepoIdentity, readJsonFile } from "./store.js";
import type { BaseImageManifest } from "./types.js";

export interface AutomaticBaseRequest {
  sourcePath: string;
  targetCommit: string;
  allowPreparation: boolean;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
}

const setupNames = [".omnyo-env-setup.sh", ".bb-env-setup.sh"];

const projectFiles = ["package.json", "pnpm-lock.yaml"];

const demand = z
  .object({
    phase: z.enum(["observed", "preparing"]),
    time: z.number().int().nonnegative(),
  })
  .strict();

const repeatWindow = 7 * 24 * 60 * 60 * 1000;

const preparationWindow = 30 * 60 * 1000;

function isInstallOnly(source: string) {
  const commands = source
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));

  if (commands[0] === "set -euo pipefail") commands.shift();

  return (
    commands.length === 1 && commands[0] === "pnpm install --frozen-lockfile"
  );
}

async function entry(file: string) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
}

export async function validateAutomaticCheckout(
  dir: string,
  runSetup: boolean,
) {
  const [pkg, lock, canonical, legacy, include] = await Promise.all(
    [...projectFiles, ...setupNames, ".worktreeinclude"].map((name) =>
      entry(path.join(dir, name)),
    ),
  );

  const script = canonical ?? legacy;

  if (
    !pkg?.isFile() ||
    !lock?.isFile() ||
    include ||
    Boolean(script) !== runSetup ||
    (canonical && legacy) ||
    (script &&
      (!script.isFile() ||
        script.size > 4096 ||
        !isInstallOnly(
          await fs.readFile(
            path.join(
              dir,
              canonical ? ".omnyo-env-setup.sh" : ".bb-env-setup.sh",
            ),
            "utf8",
          ),
        )))
  ) {
    throw new WorkspaceError(
      "cow_setup_changed",
      "The checkout is no longer eligible for automatic image preparation.",
    );
  }
}

async function installMode({
  sourcePath,
  targetCommit,
  signal,
}: AutomaticBaseRequest) {
  const options = { cwd: sourcePath, signal };

  const [files, include, configured] = await Promise.all([
    runGit(
      [
        "ls-tree",
        "-z",
        targetCommit,
        "--",
        ...projectFiles,
        ...setupNames,
        ".worktreeinclude",
      ],
      options,
    ),
    entry(path.join(sourcePath, ".worktreeinclude")),
    runGit(
      [
        "config",
        "--local",
        "--no-includes",
        "--get",
        "omnyo.preparePnpmWorktrees",
      ],
      { ...options, allowFailure: true },
    ),
  ]);

  if (
    include ||
    files.stdout.includes("\t.worktreeinclude\0") ||
    (configured.exitCode === 0 && configured.stdout.trim() !== "true") ||
    configured.exitCode > 1
  )
    return null;
  const names = new Set<string>();

  for (const record of files.stdout.split("\0")) {
    if (!record) continue;

    if (!/^100(?:644|755) blob /u.test(record)) return null;
    names.add(record.split("\t")[1]!);
  }

  if (!projectFiles.every((name) => names.has(name))) return null;
  const scripts = setupNames.filter((name) => names.has(name));

  if (!scripts.length) return configured.exitCode === 0 ? "pnpm" : null;

  if (scripts.length !== 1) return null;
  const object = targetCommit + ":" + scripts[0];
  const size = await runGit(["cat-file", "-s", object], options);

  if (Number(size.stdout) > 4096) return null;
  const hook = await runGit(["cat-file", "blob", object], options);

  return isInstallOnly(hook.stdout) ? "hook" : null;
}

async function reservePreparation(
  engine: CowWorkspaceEngine,
  request: AutomaticBaseRequest,
) {
  const { sourcePath, signal } = request;

  const common = await fs.realpath(
    await getGitCommonDir(sourcePath, { signal }),
  );

  const repoHash = hashRepoIdentity(common);
  const marker = path.join(engine.store.cowRoot, "auto-" + repoHash + ".json");

  return engine.store.withAdvisoryLock(
    "auto:" + repoHash,
    async () => {
      const [prior, list] = await Promise.all([
        readJsonFile(marker, demand),
        engine.store.listBases(repoHash),
      ]);

      if (
        list.corruptManifests.length ||
        list.bases.some((b) => b.phase !== "retired" && b.phase !== "failed")
      )
        return false;
      const time = Date.now();

      if (prior.status === "ok") {
        const age = time - prior.value.time;

        if (
          prior.value.phase === "preparing" &&
          age >= 0 &&
          age < preparationWindow
        )
          return false;

        if (
          prior.value.phase === "observed" &&
          age >= 0 &&
          age < repeatWindow
        ) {
          await atomicWriteJson(marker, { phase: "preparing", time });

          return true;
        }
      }

      await atomicWriteJson(marker, { phase: "observed", time });

      return false;
    },
    signal,
  );
}

export async function resolveAutomaticBase(
  engine: CowWorkspaceEngine,
  request: AutomaticBaseRequest,
): Promise<BaseImageManifest | null> {
  const { sourcePath, targetCommit, allowPreparation, signal, onProgress } =
    request;

  signal?.throwIfAborted();

  let canPrepare = false;

  const lookup = () =>
    engine.findCompatibleBase({
      sourcePath,
      targetCommit,
      prepareDependencies: "auto",
      requirePreparedBase: true,
      onBackend: (kind) => {
        canPrepare = kind === "macos-asif" || kind === "macos-sparseimage";
      },
      signal,
    });

  const ready = await lookup();

  if (ready) {
    if (
      ready.automaticallyPrepared &&
      (await entry(path.join(sourcePath, ".worktreeinclude")))
    )
      return null;

    return ready;
  }

  if (
    !allowPreparation ||
    !canPrepare ||
    !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u.test(targetCommit)
  )
    return null;
  const mode = await installMode(request);

  if (!mode || !(await reservePreparation(engine, request))) return null;
  signal?.throwIfAborted();
  onProgress?.("Preparing a reusable Mac worktree image for this project.");
  await engine.prepareBaseImage({
    sourcePath,
    ref: targetCommit,
    prepareDependencies: "auto",
    automatic: true,
    runSetupInBase: mode === "hook",
    signal,
  });

  return lookup();
}
