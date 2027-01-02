import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  experimental_inspectDirectoryProcesses,
  experimental_sanitizeInheritedChildProcessEnv,
  type ExperimentalDirectoryProcessInspector,
} from "@omnyo/plugin-sdk/host";
import {
  assertSafeGitRefArgument,
  findWorktreeEntry,
  getGitCommonDir,
  hasRef,
  listGitWorktrees,
  runGit,
  WorkspaceError,
} from "../git.js";
import { withWorktreeMetadataLock } from "../locks.js";
import { removeTree } from "../remove-tree.js";
import {
  findUnreportedChanges,
  WORKTREE_INDEX_LISTING_MAX_BYTES,
  WORKTREE_OPERATION_MARKERS,
  WORKTREE_PRIVATE_REF_NAMESPACES,
} from "../worktree-local-state.js";
import {
  checkBackingStorageAdmission,
  inspectVolumeSpace,
} from "./accounting.js";
import { validateAutomaticCheckout } from "./automatic.js";
import {
  selectCowBackend,
  type BackendSelectionOptions,
  type CowStorageBackend,
} from "./backends/index.js";
import {
  classifyCommitDelta,
  computeCommitFingerprints,
  matchesPreparedInputs,
  type CommitFingerprints,
} from "./fingerprints.js";
import { hasUnpreservedIgnoredFiles, snapshotIgnoredFiles } from "./ignored.js";
import {
  auditBaseImageForSecrets,
  findNonRelocatableReferences,
  relocateWorkspaceDependencies,
} from "./relocate.js";
import {
  transitionBaseImageState,
  transitionCowWorkspaceState,
} from "./state-machine.js";
import {
  atomicWriteJson,
  CowWorkspaceStore,
  hashRepoIdentity,
  readJsonFile,
} from "./store.js";
import {
  COW_IMAGE_METADATA_FILE,
  COW_INSTANCE_METADATA_FILE,
  COW_SCHEMA_VERSION,
  COW_SETUP_SATISFIED_FILE,
  COW_TREE_STAGING_DIR,
  imageSealMetadataSchema,
  instanceMountMetadataSchema,
  setupSatisfactionReceiptSchema,
  type BaseImageManifest,
  type CowBackendKind,
  type CowEngineStatus,
  type CowWorkspaceInstance,
  type ImageSealMetadata,
  type IncrementalSyncSummary,
  type InstanceMountMetadata,
  type RecoverCowWorkspacesResult,
  type RelocationSummary,
  type SetupSatisfactionReceipt,
  type VerifyCowWorkspaceResult,
  type WorkspaceOwnership,
} from "./types.js";

const execFileAsync = promisify(execFile);

const DEFAULT_VIRTUAL_SIZE_BYTES = 64 * 1024 * 1024 * 1024;

const DEFAULT_BASE_ESTIMATED_BYTES = 512 * 1024 * 1024;

const DEFAULT_CLONE_ESTIMATED_BYTES = 64 * 1024 * 1024;

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function nowIso(): string {
  return new Date().toISOString();
}

function parseNonIgnoredEntries(porcelain: string): string[] {
  const entries: string[] = [];

  for (const record of porcelain.split("\0")) {
    if (!record || record.startsWith("!! ")) continue;
    entries.push(record);
  }

  return entries;
}

function sanitizedCommandEnv(): NodeJS.ProcessEnv {
  return experimental_sanitizeInheritedChildProcessEnv({
    env: process.env,
  });
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);

    return true;
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return false;
    throw error;
  }
}

async function unregisterWorktree(
  commonDir: string,
  worktreePath: string,
  gitDir?: string | null,
) {
  await withWorktreeMetadataLock(commonDir, async () => {
    const root = path.join(commonDir, "worktrees");

    if (!(await fileExists(root))) return;

    if ((await fs.realpath(root)) !== root)
      throw new WorkspaceError(
        "cow_ownership_invalid",
        "Worktree metadata root was redirected.",
      );

    const physical = await fs.realpath(worktreePath).catch((error: unknown) => {
      if (isNodeError(error, "ENOENT")) return worktreePath;
      throw error;
    });

    const candidates = gitDir
      ? [gitDir]
      : (await fs.readdir(root)).map((name) => path.join(root, name));

    for (const dir of candidates) {
      if (path.dirname(dir) !== root || !(await fileExists(dir))) continue;

      if (!(await fs.lstat(dir)).isDirectory()) continue;
      const link = path.join(dir, "gitdir");

      if (!(await fileExists(link))) continue;

      const target = path.resolve(
        dir,
        (await fs.readFile(link, "utf8")).trimEnd(),
      );

      if (
        target !== path.join(physical, ".git") &&
        target !== path.join(worktreePath, ".git")
      )
        continue;

      if (await fileExists(path.join(dir, "locked")))
        throw new WorkspaceError(
          "worktree_locked",
          "The image worktree is locked.",
        );
      await removeTree(dir);

      return;
    }

    if (gitDir && (await fileExists(gitDir)))
      throw new WorkspaceError(
        "cow_ownership_invalid",
        "The image's Git registration has changed.",
      );
  });
}

async function resolveCommitSha(
  sourcePath: string,
  ref: string,
  signal?: AbortSignal,
): Promise<string> {
  const result = await runGit(
    ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
    { cwd: sourcePath, signal },
  );

  return result.stdout.trim();
}

async function writeVolumeSuppressionMarkers(
  mountPoint: string,
): Promise<void> {
  await fs
    .writeFile(path.join(mountPoint, ".metadata_never_index"), "", {
      flag: "a",
    })
    .catch(() => undefined);

  const fseventsDir = path.join(mountPoint, ".fseventsd");
  await fs.mkdir(fseventsDir, { recursive: true }).catch(() => undefined);
  await fs
    .writeFile(path.join(fseventsDir, "no_log"), "", { flag: "a" })
    .catch(() => undefined);
}

async function captureOwnership(
  worktreePath: string,
  imagePath: string,
  head: string,
): Promise<WorkspaceOwnership> {
  const [dirStat, imageStat] = await Promise.all([
    fs.lstat(worktreePath, { bigint: true }),
    fs.lstat(imagePath, { bigint: true }).catch(() => null),
  ]);

  if (!dirStat.isDirectory()) {
    throw new WorkspaceError(
      "cow_ownership_invalid",
      `Expected directory at ${worktreePath}`,
    );
  }

  return {
    dev: String(dirStat.dev),
    ino: String(dirStat.ino),
    birthtimeNs: String(dirStat.birthtimeNs),
    head,
    imageDev: imageStat ? String(imageStat.dev) : null,
    imageIno: imageStat ? String(imageStat.ino) : null,
  };
}

async function runSetupOrPnpm(args: {
  cwd: string;
  mode: "setup-script" | "pnpm-install" | "prepare";
  signal?: AbortSignal;
}): Promise<void> {
  const env = sanitizedCommandEnv();

  if (args.mode === "setup-script") {
    const setupPath = path.join(args.cwd, ".omnyo-env-setup.sh");
    const legacyPath = path.join(args.cwd, ".bb-env-setup.sh");
    const script = (await fileExists(setupPath)) ? setupPath : legacyPath;
    await execFileAsync("env", ["bash", script], {
      cwd: args.cwd,
      env,
      signal: args.signal,
      timeout: 15 * 60_000,
      maxBuffer: 32 * 1024 * 1024,
    });

    return;
  }

  if (args.mode === "pnpm-install") {
    await execFileAsync(
      "pnpm",
      ["install", "--frozen-lockfile", "--prefer-offline"],
      {
        cwd: args.cwd,
        env,
        signal: args.signal,
        timeout: 15 * 60_000,
        maxBuffer: 32 * 1024 * 1024,
      },
    );

    return;
  }

  await execFileAsync("pnpm", ["run", "prepare"], {
    cwd: args.cwd,
    env,
    signal: args.signal,
    timeout: 5 * 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
}

async function hasPackageJsonPrepareScript(
  workspacePath: string,
): Promise<boolean> {
  try {
    const parsed = JSON.parse(
      await fs.readFile(path.join(workspacePath, "package.json"), "utf8"),
    ) as { scripts?: Record<string, unknown> };

    return (
      typeof parsed.scripts?.prepare === "string" &&
      parsed.scripts.prepare.trim().length > 0
    );
  } catch {
    return false;
  }
}

function gitHookDisabledArgs(disableGitHooks: boolean): string[] {
  if (!disableGitHooks) return [];
  const devNull = process.platform === "win32" ? "NUL" : "/dev/null";

  return ["-c", `core.hooksPath=${devNull}`];
}

export interface CowWorkspaceEngineOptions {
  cowRoot: string;
  backendOptions?: BackendSelectionOptions;
  homeDir?: string;
  inspectProcesses?: ExperimentalDirectoryProcessInspector;
  onProgress?: (message: string) => void;
  setupRunner?: (args: {
    cwd: string;
    mode: "setup-script" | "pnpm-install" | "prepare";
    signal?: AbortSignal;
  }) => Promise<void>;
  storageGuardBypassForTests?: boolean;
}

export interface PrepareBaseImageArgs {
  sourcePath: string;
  ref?: string;
  automatic?: boolean;
  prepareDependencies?: "auto" | "always" | "never";
  runSetupInBase?: boolean;
  virtualSizeBytes?: number;
  signal?: AbortSignal;
}

interface FindCompatibleBaseArgs {
  onBackend?: (kind: CowBackendKind) => void;
  sourcePath: string;
  targetCommit: string;
  prepareDependencies: "auto" | "always" | "never";
  requirePreparedBase?: boolean;
  signal?: AbortSignal;
}

export interface ForkWorkspaceArgs {
  sourcePath: string;
  targetPath: string;
  branchName: string;
  baseRef?: string;
  branchMode?: "create" | "reset" | "reuse-existing" | "detach";
  basePolicy?: "require-existing" | "prepare-if-missing";
  /** Accept only an already prepared base with no setup or generator changes. */
  requirePreparedBase?: boolean;
  prepareDependencies?: "auto" | "always" | "never";
  allowIncrementalSetup?: boolean;
  disableGitHooks?: boolean;
  disableFilters?: boolean;
  virtualSizeBytes?: number;
  signal?: AbortSignal;
}

export interface RetireWorkspaceArgs {
  targetOrId: string;
  force?: boolean;
  stopWorkspaceProcesses?: () => Promise<void>;
  signal?: AbortSignal;
}

/**
 * Owns the lifecycle of copy-on-write disk image base snapshots and writable linked Git worktrees.
 */
export class CowWorkspaceEngine {
  readonly store: CowWorkspaceStore;
  private readonly backendOptions: BackendSelectionOptions;
  private readonly homeDir?: string;
  private readonly inspectProcesses: ExperimentalDirectoryProcessInspector;
  private readonly setupRunner: NonNullable<
    CowWorkspaceEngineOptions["setupRunner"]
  >;
  private readonly onProgress?: (message: string) => void;
  private readonly storageGuardBypassForTests: boolean;

  constructor(options: CowWorkspaceEngineOptions) {
    this.store = new CowWorkspaceStore(options.cowRoot);
    this.backendOptions = options.backendOptions ?? {};
    this.homeDir = options.homeDir;
    this.inspectProcesses =
      options.inspectProcesses ?? experimental_inspectDirectoryProcesses;
    this.setupRunner = options.setupRunner ?? runSetupOrPnpm;
    this.onProgress = options.onProgress;
    this.storageGuardBypassForTests =
      options.storageGuardBypassForTests ?? false;
  }

  private async selectBackend(signal?: AbortSignal) {
    await this.store.ensureLayout();

    return selectCowBackend(this.store.cowRoot, this.backendOptions, signal);
  }

  private async getBackendByKind(
    kind: CowBackendKind,
    signal?: AbortSignal,
  ): Promise<CowStorageBackend> {
    const selection = await this.selectBackend(signal);
    const backend = selection.backendsByKind.get(kind);

    if (!backend) {
      throw new WorkspaceError(
        "cow_backend_unsupported",
        `Unknown CoW storage backend: ${kind}`,
      );
    }

    return backend;
  }

  async status(signal?: AbortSignal): Promise<CowEngineStatus> {
    const selection = await this.selectBackend(signal);

    const [bases, instances, backingVolumeSpace] = await Promise.all([
      this.store.listBases(),
      this.store.listInstances(),
      inspectVolumeSpace(this.store.cowRoot),
    ]);

    return {
      cowRoot: this.store.cowRoot,
      selectedBackend: selection.selectedProbe,
      backends: selection.probes,
      basesCount: bases.bases.filter((base) => base.phase === "sealed").length,
      instancesCount: instances.instances.filter(
        (instance) => instance.phase !== "retired",
      ).length,
      corruptManifests: [
        ...bases.corruptManifests,
        ...instances.corruptManifests,
      ],
      backingVolumeSpace,
    };
  }

  async listBases(sourcePath?: string, signal?: AbortSignal) {
    await this.store.ensureLayout();
    let repoHash: string | undefined;

    if (sourcePath) {
      const commonDir = await fs.realpath(
        await getGitCommonDir(sourcePath, { signal }),
      );

      repoHash = hashRepoIdentity(commonDir);
    }

    return this.store.listBases(repoHash);
  }

  async findInstanceByWorktreePath(
    worktreePath: string,
  ): Promise<CowWorkspaceInstance | null> {
    return this.store.findInstanceByWorktreePath(worktreePath);
  }

  async findCompatibleBase(
    args: FindCompatibleBaseArgs,
  ): Promise<BaseImageManifest | null> {
    const selection = await this.selectBackend(args.signal);
    args.onBackend?.(selection.selected.kind);

    if (selection.selected.kind === "conventional") {
      return null;
    }

    const commonDir = await fs.realpath(
      await getGitCommonDir(args.sourcePath, { signal: args.signal }),
    );

    const match = await this.selectBase(
      args,
      commonDir,
      selection.selected.kind,
    );

    return match?.base ?? null;
  }

  private async selectBase(
    args: FindCompatibleBaseArgs,
    commonDir: string,
    backendKind: CowBackendKind,
  ): Promise<{
    base: BaseImageManifest;
    fingerprints: CommitFingerprints;
  } | null> {
    const repoHash = hashRepoIdentity(commonDir);
    const { bases } = await this.store.listBases(repoHash);

    const sealedBases = bases.filter(
      (base) =>
        base.phase === "sealed" &&
        base.repoHash === repoHash &&
        base.commonDir === commonDir &&
        base.backendKind === backendKind &&
        base.platform === process.platform &&
        base.arch === process.arch &&
        base.nodeVersion.split(".")[0] === process.versions.node.split(".")[0],
    );

    if (sealedBases.length === 0) {
      return null;
    }

    const wantDeps = args.prepareDependencies !== "never";

    const fingerprints = await computeCommitFingerprints(
      args.sourcePath,
      args.targetCommit,
      {
        prepareDependencies: wantDeps,
        signal: args.signal,
      },
    );

    if (args.requirePreparedBase) {
      const prepared = sealedBases.filter(
        (base) =>
          (!base.automaticallyPrepared ||
            base.sealedCommit === args.targetCommit) &&
          base.nodeVersion === process.versions.node &&
          matchesPreparedInputs(base, fingerprints),
      );

      prepared.sort(
        (a, b) =>
          Number(b.sealedCommit === args.targetCommit) -
          Number(a.sealedCommit === args.targetCommit),
      );

      for (const base of prepared) {
        if (await fileExists(base.imagePath)) return { base, fingerprints };
      }

      return null;
    }

    const exact = sealedBases.find(
      (base) =>
        base.lockfileFingerprint === fingerprints.lockfileFingerprint &&
        base.setupScriptSha256 === fingerprints.setupScriptSha256 &&
        base.generatedInputsFingerprint ===
          fingerprints.generatedInputsFingerprint &&
        (!wantDeps ||
          base.dependenciesPrepared ||
          args.prepareDependencies === "auto"),
    );

    if (exact && (await fileExists(exact.imagePath))) {
      return { base: exact, fingerprints };
    }

    const lockMatch = sealedBases.find(
      (base) =>
        base.lockfileFingerprint === fingerprints.lockfileFingerprint &&
        base.setupScriptSha256 === fingerprints.setupScriptSha256,
    );

    if (lockMatch && (await fileExists(lockMatch.imagePath))) {
      return { base: lockMatch, fingerprints };
    }

    const currentPointer = await this.store.readCurrentBasePointer(repoHash);

    if (currentPointer) {
      const pointed = sealedBases.find(
        (base) => base.baseId === currentPointer.baseId,
      );

      if (pointed && (await fileExists(pointed.imagePath))) {
        return { base: pointed, fingerprints };
      }
    }

    for (const candidate of sealedBases) {
      if (await fileExists(candidate.imagePath)) {
        return { base: candidate, fingerprints };
      }
    }

    return null;
  }

  async prepareBaseImage(
    args: PrepareBaseImageArgs,
  ): Promise<BaseImageManifest> {
    const selection = await this.selectBackend(args.signal);

    if (selection.selected.kind === "conventional") {
      throw new WorkspaceError(
        "cow_backend_unsupported",
        selection.selectedProbe.reason,
      );
    }

    const backend = selection.selected;
    const sourcePath = await fs.realpath(args.sourcePath);

    const commonDir = await fs.realpath(
      await getGitCommonDir(sourcePath, { signal: args.signal }),
    );

    const repoHash = hashRepoIdentity(commonDir);
    const repoDirName = path.basename(sourcePath);

    return this.store.withAdvisoryLock(
      `base:${repoHash}`,
      async () => {
        if (!this.storageGuardBypassForTests) {
          await checkBackingStorageAdmission({
            backingDir: this.store.cowRoot,
            requiredBytes: DEFAULT_BASE_ESTIMATED_BYTES,
            homeDir: this.homeDir,
          });
        }

        const baseCommit = await resolveCommitSha(
          sourcePath,
          args.ref ?? "HEAD",
          args.signal,
        );

        const generation = await this.store.nextBaseGeneration(repoHash);
        const baseId = `base-${repoHash.slice(0, 8)}-g${generation}-${randomUUID().slice(0, 8)}`;
        const repoBaseDir = this.store.repoBasesDir(repoHash);
        await fs.mkdir(repoBaseDir, { recursive: true, mode: 0o700 });

        const stagingImagePath = path.join(
          repoBaseDir,
          `${generation}.staging${backend.imageExtension}`,
        );

        const finalImagePath = path.join(
          repoBaseDir,
          `${generation}${backend.imageExtension}`,
        );

        const indexPath = this.store.baseIndexPath(repoHash, generation);

        const stagingMountPoint = path.join(
          this.store.stagingDir,
          `${repoHash}-g${generation}-${randomUUID().slice(0, 6)}`,
        );

        const stagingWorktreePath = path.join(stagingMountPoint, repoDirName);
        const depMode = args.prepareDependencies ?? "auto";
        const willCheckDeps = depMode !== "never";

        const fingerprints = await computeCommitFingerprints(
          sourcePath,
          baseCommit,
          {
            prepareDependencies: willCheckDeps,
            signal: args.signal,
          },
        );

        const virtualSizeBytes =
          args.virtualSizeBytes ?? DEFAULT_VIRTUAL_SIZE_BYTES;

        let manifest: BaseImageManifest = {
          schemaVersion: COW_SCHEMA_VERSION,
          baseId,
          repoHash,
          sourcePath,
          commonDir,
          generation,
          backendKind: backend.kind,
          phase: "preparing",
          imagePath: stagingImagePath,
          indexPath: null,
          repoDirName,
          sealedCommit: baseCommit,
          lockfileFingerprint: fingerprints.lockfileFingerprint,
          setupFingerprint: fingerprints.setupFingerprint,
          generatedInputsFingerprint: fingerprints.generatedInputsFingerprint,
          setupScriptSha256: fingerprints.setupScriptSha256,
          automaticallyPrepared: args.automatic,
          setupRanInBase: false,
          dependenciesPrepared: false,
          presealedIgnoredPaths: [],
          relocation: null,
          virtualSizeBytes,
          physicalBytes: 0,
          nodeVersion: process.versions.node,
          platform: process.platform,
          arch: process.arch,
          stagingMountPoint,
          stagingDevicePath: null,
          stagingWorktreePath,
          error: null,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        };

        await this.store.saveBaseManifest(manifest);

        let attached = false;
        let stagingRegistered = false;

        try {
          this.onProgress?.(
            `Creating base image (${backend.kind}) for ${repoDirName}`,
          );
          await backend.createBlankImage({
            imagePath: stagingImagePath,
            virtualSizeBytes,
            volumeName: `omnyo-base-${generation}`,
            signal: args.signal,
          });

          const mountInfo = await backend.mountImage({
            imagePath: stagingImagePath,
            mountPoint: stagingMountPoint,
            signal: args.signal,
          });

          attached = true;
          const activeMount = mountInfo.mountPoint ?? stagingMountPoint;
          const activeWorktree = path.join(activeMount, repoDirName);
          manifest = {
            ...manifest,
            stagingMountPoint: activeMount,
            stagingDevicePath: mountInfo.devicePath,
            stagingWorktreePath: activeWorktree,
            updatedAt: nowIso(),
          };
          await this.store.saveBaseManifest(manifest);

          if (backend.usesDiskImageMount) {
            await writeVolumeSuppressionMarkers(activeMount);
          }

          await withWorktreeMetadataLock(
            commonDir,
            () =>
              runGit(
                [
                  ...gitHookDisabledArgs(args.automatic === true),
                  "worktree",
                  "add",
                  "--detach",
                  "--",
                  activeWorktree,
                  baseCommit,
                ],
                { cwd: sourcePath, signal: args.signal },
              ),
            args.signal,
          );
          stagingRegistered = true;

          const runSetup = args.runSetupInBase ?? !args.automatic;

          if (args.automatic) {
            await validateAutomaticCheckout(activeWorktree, runSetup);
          }

          const [hasSetupScript, hasLegacyScript, hasPnpmLock] =
            await Promise.all([
              fileExists(path.join(activeWorktree, ".omnyo-env-setup.sh")),
              fileExists(path.join(activeWorktree, ".bb-env-setup.sh")),
              fileExists(path.join(activeWorktree, "pnpm-lock.yaml")),
            ]);

          let setupRanInBase = false;
          let dependenciesPrepared = false;

          if (depMode === "always" || depMode === "auto") {
            if ((hasSetupScript || hasLegacyScript) && runSetup) {
              this.onProgress?.("Running base setup script inside image");
              await this.setupRunner({
                cwd: activeWorktree,
                mode: "setup-script",
                signal: args.signal,
              });
              setupRanInBase = true;
              dependenciesPrepared = true;
            } else if (hasPnpmLock) {
              this.onProgress?.(
                "Installing pnpm dependencies inside base image",
              );
              await this.setupRunner({
                cwd: activeWorktree,
                mode: "pnpm-install",
                signal: args.signal,
              });
              dependenciesPrepared = true;
            }
          }

          let relocation: RelocationSummary | null = null;

          const hasNodeModules = await fileExists(
            path.join(activeWorktree, "node_modules"),
          );

          if (hasNodeModules) {
            this.onProgress?.("Making workspace dependencies relocatable");
            relocation = await relocateWorkspaceDependencies(
              activeWorktree,
              args.signal,
            );
          }

          await auditBaseImageForSecrets(activeWorktree, args.signal);

          const statusResult = await runGit(
            [
              "status",
              "--porcelain=v1",
              "--untracked-files=all",
              "--ignored=matching",
              "-z",
            ],
            { cwd: activeWorktree, signal: args.signal },
          );

          if (
            args.automatic &&
            (parseNonIgnoredEntries(statusResult.stdout).length > 0 ||
              (await resolveCommitSha(activeWorktree, "HEAD", args.signal)) !==
                baseCommit)
          ) {
            throw new WorkspaceError(
              "cow_base_dirty",
              "Automatic setup changed the checked-out revision or left non-ignored changes.",
            );
          }

          const ignored = await snapshotIgnoredFiles(
            activeWorktree,
            statusResult.stdout,
            args.signal,
          );

          manifest = {
            ...manifest,
            phase: transitionBaseImageState(manifest.phase, {
              type: "begin-sealing",
            }),
            setupRanInBase,
            dependenciesPrepared,
            ...ignored,
            relocation,
            updatedAt: nowIso(),
          };
          await this.store.saveBaseManifest(manifest);

          const stagingGitDir = (
            await runGit(["rev-parse", "--absolute-git-dir"], {
              cwd: activeWorktree,
              signal: args.signal,
            })
          ).stdout.trim();

          const stagingIndexPath = path.join(stagingGitDir, "index");

          if (await fileExists(stagingIndexPath)) {
            await fs.copyFile(stagingIndexPath, indexPath);
            await fs.chmod(indexPath, 0o600);
          }

          await fs.rm(path.join(activeWorktree, ".git"), { force: true });
          await unregisterWorktree(commonDir, activeWorktree, stagingGitDir);
          stagingRegistered = false;

          const sealMetadata: ImageSealMetadata = {
            schemaVersion: COW_SCHEMA_VERSION,
            baseId,
            repoHash,
            generation,
            repoDirName,
            sealedCommit: baseCommit,
            lockfileFingerprint: fingerprints.lockfileFingerprint,
            setupFingerprint: fingerprints.setupFingerprint,
            generatedInputsFingerprint: fingerprints.generatedInputsFingerprint,
            setupScriptSha256: fingerprints.setupScriptSha256,
            setupRanInBase,
            dependenciesPrepared,
            ...ignored,
            relocation,
            createdAt: manifest.createdAt,
          };

          await atomicWriteJson(
            path.join(activeMount, COW_IMAGE_METADATA_FILE),
            sealMetadata,
          );

          await backend.unmountImage({
            mountPoint: activeMount,
            devicePath: mountInfo.devicePath,
            imagePath: stagingImagePath,
            signal: args.signal,
          });
          attached = false;

          if (backend.sealBaseImage) {
            await backend.sealBaseImage(stagingImagePath, args.signal);
          }

          await fs.rename(stagingImagePath, finalImagePath);

          if (backend.sealBaseImage) {
            await backend.sealBaseImage(finalImagePath, args.signal);
          }

          const storage = await backend.measureImageStorage(
            finalImagePath,
            args.signal,
          );

          manifest = {
            ...manifest,
            phase: transitionBaseImageState(manifest.phase, {
              type: "seal-complete",
            }),
            imagePath: finalImagePath,
            indexPath: (await fileExists(indexPath)) ? indexPath : null,
            physicalBytes: storage.privateBytes,
            stagingMountPoint: null,
            stagingDevicePath: null,
            stagingWorktreePath: null,
            updatedAt: nowIso(),
          };
          await this.store.saveBaseManifest(manifest);
          await this.store.saveCurrentBasePointer(repoHash, {
            schemaVersion: COW_SCHEMA_VERSION,
            baseId,
            generation,
            updatedAt: nowIso(),
          });

          this.onProgress?.(
            `Sealed base image ${baseId} (${Math.round(storage.privateBytes / (1024 * 1024))} MiB)`,
          );

          return manifest;
        } catch (error) {
          if (stagingRegistered && manifest.stagingWorktreePath) {
            await fs
              .rm(path.join(manifest.stagingWorktreePath, ".git"), {
                force: true,
              })
              .catch(() => undefined);
            await unregisterWorktree(
              commonDir,
              manifest.stagingWorktreePath,
            ).catch(() => undefined);
          }

          if (attached && manifest.stagingMountPoint) {
            await backend
              .unmountImage({
                mountPoint: manifest.stagingMountPoint,
                devicePath: manifest.stagingDevicePath,
                imagePath: stagingImagePath,
              })
              .catch(() => undefined);
          }

          await backend.removeImage(stagingImagePath).catch(() => undefined);
          await fs.rm(indexPath, { force: true }).catch(() => undefined);
          await fs
            .rmdir(manifest.stagingMountPoint ?? stagingMountPoint)
            .catch(() => undefined);

          manifest = {
            ...manifest,
            phase: transitionBaseImageState(manifest.phase, { type: "fail" }),
            error: error instanceof Error ? error.message : String(error),
            stagingMountPoint: null,
            stagingDevicePath: null,
            stagingWorktreePath: null,
            updatedAt: nowIso(),
          };
          await this.store.saveBaseManifest(manifest).catch(() => undefined);
          throw error;
        }
      },
      args.signal,
    );
  }

  async pruneBases(args: {
    sourcePath?: string;
    keepCount?: number;
    signal?: AbortSignal;
  }): Promise<{ removed: string[]; kept: string[]; skippedInUse: string[] }> {
    const keepCount = Math.max(0, args.keepCount ?? 2);
    const { bases } = await this.listBases(args.sourcePath, args.signal);
    const { instances } = await this.store.listInstances();

    const activeBaseIds = new Set(
      instances
        .filter((instance) => instance.phase !== "retired")
        .map((instance) => instance.baseId),
    );

    const byRepo = new Map<string, BaseImageManifest[]>();

    for (const base of bases) {
      const list = byRepo.get(base.repoHash) ?? [];
      list.push(base);
      byRepo.set(base.repoHash, list);
    }

    const removed: string[] = [];
    const kept: string[] = [];
    const skippedInUse: string[] = [];

    for (const [repoHash, repoBases] of byRepo) {
      const sealed = repoBases.filter((base) => base.phase === "sealed");
      const current = await this.store.readCurrentBasePointer(repoHash);
      let retainedSealed = 0;

      for (const base of repoBases) {
        if (base.phase === "retired") {
          continue;
        }

        if (base.phase === "sealed") {
          const isCurrent = current?.baseId === base.baseId;

          if (isCurrent || retainedSealed < keepCount) {
            kept.push(base.baseId);
            retainedSealed += 1;
            continue;
          }
        }

        if (activeBaseIds.has(base.baseId)) {
          skippedInUse.push(base.baseId);
          continue;
        }

        if (base.phase === "sealed" || base.phase === "failed") {
          const backend = await this.getBackendByKind(
            base.backendKind,
            args.signal,
          );

          await backend
            .removeImage(base.imagePath, args.signal)
            .catch(() => undefined);

          if (base.indexPath) {
            await fs.rm(base.indexPath, { force: true }).catch(() => undefined);
          }

          await this.store.removeBaseManifest(base.repoHash, base.generation);
          removed.push(base.baseId);
        } else {
          skippedInUse.push(base.baseId);
        }
      }

      if (sealed.length === 0) {
        await fs
          .rm(this.store.currentBasePointerPath(repoHash), { force: true })
          .catch(() => undefined);
      }
    }

    return { removed, kept, skippedInUse };
  }

  async forkWorkspace(args: ForkWorkspaceArgs): Promise<CowWorkspaceInstance> {
    const selection = await this.selectBackend(args.signal);

    if (selection.selected.kind === "conventional") {
      throw new WorkspaceError(
        "cow_backend_unsupported",
        selection.selectedProbe.reason,
      );
    }

    const sourcePath = await fs.realpath(args.sourcePath);

    const commonDir = await fs.realpath(
      await getGitCommonDir(sourcePath, { signal: args.signal }),
    );

    const repoHash = hashRepoIdentity(commonDir);
    const targetPath = path.resolve(args.targetPath);
    const mountPoint = path.dirname(targetPath);
    const targetRepoDirName = path.basename(targetPath);

    const existingMountPoint = await fs
      .lstat(mountPoint, { bigint: true })
      .catch((error: unknown) => {
        if (isNodeError(error, "ENOENT")) return null;
        throw error;
      });

    if (existingMountPoint !== null) {
      if (!existingMountPoint.isDirectory()) {
        throw new WorkspaceError(
          "cow_mountpoint_occupied",
          `Mount point ${mountPoint} must be an empty directory or absent.`,
        );
      }

      const parentStat = await fs
        .lstat(path.dirname(mountPoint), { bigint: true })
        .catch(() => null);

      if (parentStat !== null && existingMountPoint.dev !== parentStat.dev) {
        throw new WorkspaceError(
          "cow_mountpoint_occupied",
          `Mount point ${mountPoint} is already a mounted filesystem.`,
        );
      }

      const entries = await fs.readdir(mountPoint);

      if (entries.length > 0) {
        throw new WorkspaceError(
          "cow_mountpoint_occupied",
          `Mount point ${mountPoint} is not empty (${entries.slice(0, 5).join(", ")}).`,
        );
      }
    }

    const branchMode = args.branchMode ?? "reset";
    const depMode = args.prepareDependencies ?? "auto";

    let targetCommit: string;

    if (branchMode === "reuse-existing") {
      targetCommit = await resolveCommitSha(
        sourcePath,
        `refs/heads/${args.branchName}`,
        args.signal,
      );
    } else {
      targetCommit = await resolveCommitSha(
        sourcePath,
        args.baseRef ?? "HEAD",
        args.signal,
      );
    }

    const match = await this.selectBase(
      {
        sourcePath,
        targetCommit,
        prepareDependencies: depMode,
        requirePreparedBase: args.requirePreparedBase,
        signal: args.signal,
      },
      commonDir,
      selection.selected.kind,
    );

    let base = match?.base;

    if (!base) {
      if (args.basePolicy === "prepare-if-missing") {
        base = await this.prepareBaseImage({
          sourcePath,
          ref: targetCommit,
          prepareDependencies: depMode,
          virtualSizeBytes: args.virtualSizeBytes,
          signal: args.signal,
        });
      } else {
        throw new WorkspaceError(
          "cow_base_missing",
          `No compatible sealed CoW base image exists for ${sourcePath}. Prepare one with \`pnpm worktree base prepare\`.`,
        );
      }
    }

    const backend = selection.selected;
    const targetFingerprints = match?.fingerprints ?? base;

    const delta = await classifyCommitDelta(
      sourcePath,
      base.sealedCommit,
      targetCommit,
      args.signal,
    );

    const setupSatisfied =
      (delta.kind === "none" || delta.kind === "source-only") &&
      matchesPreparedInputs(base, targetFingerprints);

    if (args.requirePreparedBase && !setupSatisfied) {
      throw new WorkspaceError(
        "cow_base_missing",
        "The base image does not satisfy the requested commit's setup.",
      );
    }

    if (!this.storageGuardBypassForTests) {
      await checkBackingStorageAdmission({
        backingDir: this.store.cowRoot,
        requiredBytes: DEFAULT_CLONE_ESTIMATED_BYTES,
        homeDir: this.homeDir,
      });
    }

    const instanceId = `ws-${repoHash.slice(0, 8)}-${randomUUID().slice(0, 12)}`;

    const imagePath = path.join(
      this.store.instancesDir,
      `${instanceId}${backend.imageExtension}`,
    );

    let instance: CowWorkspaceInstance = {
      schemaVersion: COW_SCHEMA_VERSION,
      instanceId,
      baseId: base.baseId,
      repoHash,
      sourcePath,
      commonDir,
      backendKind: backend.kind,
      phase: "cloning",
      imagePath,
      mountPoint,
      worktreePath: targetPath,
      repoDirName: targetRepoDirName,
      branchName: branchMode === "detach" ? null : args.branchName,
      baseCommit: base.sealedCommit,
      targetCommit,
      devicePath: null,
      volumeDevicePath: null,
      volumeUuid: null,
      gitDir: null,
      presealedIgnoredPaths: base.presealedIgnoredPaths,
      presealedIgnoredDigest: base.presealedIgnoredDigest,
      setupSatisfied: false,
      sync: null,
      ownership: null,
      error: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };

    await this.store.saveInstance(instance);

    let mounted = false;
    let gitRegistered = false;

    try {
      this.onProgress?.(`Cloning CoW workspace image from ${base.baseId}`);
      await backend.cloneImage({
        sourceImagePath: base.imagePath,
        targetImagePath: imagePath,
        signal: args.signal,
      });

      instance = {
        ...instance,
        phase: transitionCowWorkspaceState(instance.phase, {
          type: "clone-complete",
        }),
        updatedAt: nowIso(),
      };
      await this.store.saveInstance(instance);

      const mountInfo = await backend.mountImage({
        imagePath,
        mountPoint,
        signal: args.signal,
      });

      mounted = true;

      const resolvedMount = mountInfo.mountPoint ?? mountPoint;

      const resolvedTargetPath = path.join(
        path.dirname(targetPath) === mountPoint ? resolvedMount : mountPoint,
        targetRepoDirName,
      );

      const sealRead = await readJsonFile(
        path.join(resolvedMount, COW_IMAGE_METADATA_FILE),
        imageSealMetadataSchema,
      );

      if (
        sealRead.status !== "ok" ||
        sealRead.value.baseId !== base.baseId ||
        sealRead.value.repoHash !== repoHash ||
        sealRead.value.generation !== base.generation ||
        sealRead.value.sealedCommit !== base.sealedCommit ||
        sealRead.value.repoDirName !== base.repoDirName ||
        sealRead.value.presealedIgnoredDigest !== base.presealedIgnoredDigest ||
        JSON.stringify(sealRead.value.presealedIgnoredPaths) !==
          JSON.stringify(base.presealedIgnoredPaths) ||
        (setupSatisfied &&
          !matchesPreparedInputs(sealRead.value, targetFingerprints))
      ) {
        throw new WorkspaceError(
          "cow_image_identity_mismatch",
          `Mounted image metadata does not match expected base ${base.baseId}.`,
        );
      }

      instance = {
        ...instance,
        phase: transitionCowWorkspaceState(instance.phase, {
          type: "mount-complete",
        }),
        mountPoint: resolvedMount,
        worktreePath: resolvedTargetPath,
        devicePath: mountInfo.devicePath,
        volumeDevicePath: mountInfo.volumeDevicePath,
        volumeUuid: mountInfo.volumeUuid,
        updatedAt: nowIso(),
      };
      await this.store.saveInstance(instance);

      const hookArgs = gitHookDisabledArgs(args.disableGitHooks ?? false);
      const baseTreePath = path.join(resolvedMount, base.repoDirName);
      const stagingTreePath = path.join(resolvedMount, COW_TREE_STAGING_DIR);

      if (await fileExists(stagingTreePath)) {
        throw new WorkspaceError(
          "cow_staging_collision",
          `Unexpected staging directory already present at ${stagingTreePath}`,
        );
      }

      const gitDir = await withWorktreeMetadataLock(
        commonDir,
        async () => {
          await fs.rename(baseTreePath, stagingTreePath);

          let worktreeAddArgs: string[];

          if (branchMode === "detach") {
            worktreeAddArgs = [
              ...hookArgs,
              "worktree",
              "add",
              "--no-checkout",
              "--detach",
              "--",
              resolvedTargetPath,
              base.sealedCommit,
            ];
          } else if (
            branchMode === "reuse-existing" &&
            (await hasRef(sourcePath, `refs/heads/${args.branchName}`))
          ) {
            const safeBranch = assertSafeGitRefArgument(
              args.branchName,
              "worktree branch name",
            );

            worktreeAddArgs = [
              ...hookArgs,
              "worktree",
              "add",
              "--no-checkout",
              "--",
              resolvedTargetPath,
              safeBranch,
            ];
          } else {
            const safeBranch = assertSafeGitRefArgument(
              args.branchName,
              "worktree branch name",
            );

            worktreeAddArgs = [
              ...hookArgs,
              "worktree",
              "add",
              "--no-checkout",
              "--no-track",
              branchMode === "create" ? "-b" : "-B",
              safeBranch,
              "--",
              resolvedTargetPath,
              branchMode === "create" ? targetCommit : base.sealedCommit,
            ];
          }

          await runGit(worktreeAddArgs, {
            cwd: sourcePath,
            signal: args.signal,
          });
          gitRegistered = true;

          await fs.rename(
            path.join(resolvedTargetPath, ".git"),
            path.join(stagingTreePath, ".git"),
          );
          await fs.rmdir(resolvedTargetPath);
          await fs.rename(stagingTreePath, resolvedTargetPath);

          return (
            await runGit(["rev-parse", "--absolute-git-dir"], {
              cwd: resolvedTargetPath,
              signal: args.signal,
            })
          ).stdout.trim();
        },
        args.signal,
      );

      if (base.indexPath && (await fileExists(base.indexPath))) {
        await fs.copyFile(base.indexPath, path.join(gitDir, "index"));
      } else {
        await runGit(["read-tree", base.sealedCommit], {
          cwd: resolvedTargetPath,
          signal: args.signal,
        });
      }

      let ranDependencySync = false;
      let ranGenerate = false;
      let appliedCommitDelta = false;

      await runGit(["update-index", "-q", "--refresh"], {
        cwd: resolvedTargetPath,
        signal: args.signal,
        allowFailure: true,
      });

      if (base.sealedCommit !== targetCommit) {
        await runGit(
          ["read-tree", "-m", "-u", base.sealedCommit, targetCommit],
          { cwd: resolvedTargetPath, signal: args.signal },
        );

        if (branchMode === "detach") {
          await runGit(["update-ref", "--no-deref", "HEAD", targetCommit], {
            cwd: resolvedTargetPath,
            signal: args.signal,
          });
        } else if (branchMode === "reset") {
          await runGit(
            ["update-ref", `refs/heads/${args.branchName}`, targetCommit],
            { cwd: resolvedTargetPath, signal: args.signal },
          );
        }

        appliedCommitDelta = true;

        if (args.allowIncrementalSetup !== false) {
          if (
            delta.lockfileChanged &&
            (await fileExists(path.join(resolvedTargetPath, "pnpm-lock.yaml")))
          ) {
            await this.setupRunner({
              cwd: resolvedTargetPath,
              mode: "pnpm-install",
              signal: args.signal,
            });
            await relocateWorkspaceDependencies(
              resolvedTargetPath,
              args.signal,
            );
            ranDependencySync = true;
          } else if (
            delta.generatedInputsChanged &&
            (await hasPackageJsonPrepareScript(resolvedTargetPath))
          ) {
            await this.setupRunner({
              cwd: resolvedTargetPath,
              mode: "prepare",
              signal: args.signal,
            });
            ranGenerate = true;
          }
        }
      }

      const canSkipSetup =
        setupSatisfied &&
        !(
          args.requirePreparedBase &&
          (await fileExists(path.join(sourcePath, ".worktreeinclude")))
        );

      if (canSkipSetup) {
        const receipt: SetupSatisfactionReceipt = {
          schemaVersion: COW_SCHEMA_VERSION,
          worktreePath: await fs.realpath(resolvedTargetPath),
          head: targetCommit,
          setupScriptSha256: targetFingerprints.setupScriptSha256,
          lockfileFingerprint: targetFingerprints.lockfileFingerprint,
          setupFingerprint: targetFingerprints.setupFingerprint,
          generatedInputsFingerprint:
            targetFingerprints.generatedInputsFingerprint,
          baseId: base.baseId,
          verifiedAt: nowIso(),
        };

        await atomicWriteJson(
          path.join(resolvedMount, COW_SETUP_SATISFIED_FILE),
          receipt,
        );
      }

      const instanceMeta: InstanceMountMetadata = {
        schemaVersion: COW_SCHEMA_VERSION,
        instanceId,
        baseId: base.baseId,
        cowRoot: this.store.cowRoot,
        imagePath,
        backendKind: backend.kind,
        worktreePath: resolvedTargetPath,
        createdAt: instance.createdAt,
      };

      await atomicWriteJson(
        path.join(resolvedMount, COW_INSTANCE_METADATA_FILE),
        instanceMeta,
      );

      const sync: IncrementalSyncSummary = {
        kind: delta.kind,
        changedFilesCount: delta.changedFiles.length,
        appliedCommitDelta,
        ranDependencySync,
        ranGenerate,
      };

      const ownership = await captureOwnership(
        resolvedTargetPath,
        imagePath,
        targetCommit,
      );

      instance = {
        ...instance,
        phase: transitionCowWorkspaceState(instance.phase, {
          type: "register-complete",
        }),
        gitDir,
        setupSatisfied: canSkipSetup,
        sync,
        ownership,
        updatedAt: nowIso(),
      };
      await this.store.saveInstance(instance);

      return instance;
    } catch (error) {
      if (gitRegistered) {
        await fs
          .rm(path.join(instance.worktreePath, ".git"), { force: true })
          .catch(() => undefined);
        await unregisterWorktree(commonDir, instance.worktreePath).catch(
          () => undefined,
        );
      }

      if (mounted) {
        await backend
          .unmountImage({
            mountPoint: instance.mountPoint,
            devicePath: instance.devicePath,
            imagePath,
          })
          .catch(() => undefined);
      }

      await backend.removeImage(imagePath).catch(() => undefined);
      await fs.rmdir(instance.mountPoint).catch(() => undefined);
      await this.store
        .removeInstanceManifest(instanceId)
        .catch(() => undefined);
      throw error;
    }
  }

  private async resolveInstance(
    targetOrId: string,
  ): Promise<CowWorkspaceInstance | null> {
    const byId = await this.store.readInstance(targetOrId);

    if (byId) return byId;

    return this.store.findInstanceByWorktreePath(targetOrId);
  }

  async ensureMounted(
    targetOrId: string,
    signal?: AbortSignal,
  ): Promise<CowWorkspaceInstance> {
    const instance = await this.resolveInstance(targetOrId);

    if (!instance) {
      throw new WorkspaceError(
        "cow_instance_missing",
        `No CoW workspace instance found for ${targetOrId}`,
      );
    }

    if (instance.phase === "retired") {
      throw new WorkspaceError(
        "cow_instance_retired",
        `CoW workspace ${instance.instanceId} is already retired.`,
      );
    }

    const backend = await this.getBackendByKind(instance.backendKind, signal);

    const mountState = await backend.inspectMount({
      mountPoint: instance.mountPoint,
      imagePath: instance.imagePath,
      devicePath: instance.devicePath,
      signal,
    });

    if (mountState.mounted) {
      if (instance.phase === "unmounted") {
        const updated: CowWorkspaceInstance = {
          ...instance,
          phase: transitionCowWorkspaceState(instance.phase, {
            type: "remount-complete",
          }),
          devicePath: mountState.devicePath ?? instance.devicePath,
          volumeDevicePath:
            mountState.volumeDevicePath ?? instance.volumeDevicePath,
          volumeUuid: mountState.volumeUuid ?? instance.volumeUuid,
          updatedAt: nowIso(),
        };

        await this.store.saveInstance(updated);

        return updated;
      }

      return instance;
    }

    if (!(await fileExists(instance.imagePath))) {
      throw new WorkspaceError(
        "cow_image_missing",
        `Backing disk image is missing for ${instance.instanceId}: ${instance.imagePath}`,
      );
    }

    const mounted = await backend.mountImage({
      imagePath: instance.imagePath,
      mountPoint: instance.mountPoint,
      signal,
    });

    const activeMount = mounted.mountPoint ?? instance.mountPoint;

    const sealRead = await readJsonFile(
      path.join(activeMount, COW_IMAGE_METADATA_FILE),
      imageSealMetadataSchema,
    );

    if (sealRead.status !== "ok" || sealRead.value.baseId !== instance.baseId) {
      await backend
        .unmountImage({
          mountPoint: activeMount,
          devicePath: mounted.devicePath,
          imagePath: instance.imagePath,
          signal,
        })
        .catch(() => undefined);
      throw new WorkspaceError(
        "cow_image_identity_mismatch",
        `Remounted image does not match base ${instance.baseId}`,
      );
    }

    const nextPhase =
      instance.phase === "unmounted"
        ? transitionCowWorkspaceState(instance.phase, {
            type: "remount-complete",
          })
        : instance.phase;

    const updated: CowWorkspaceInstance = {
      ...instance,
      phase: nextPhase,
      mountPoint: activeMount,
      devicePath: mounted.devicePath,
      volumeDevicePath: mounted.volumeDevicePath,
      volumeUuid: mounted.volumeUuid,
      updatedAt: nowIso(),
    };

    await this.store.saveInstance(updated);

    return updated;
  }

  async verifyWorkspace(
    targetOrId: string,
    signal?: AbortSignal,
  ): Promise<VerifyCowWorkspaceResult> {
    const instance = await this.resolveInstance(targetOrId);

    if (!instance) {
      throw new WorkspaceError(
        "cow_instance_missing",
        `No CoW workspace instance found for ${targetOrId}`,
      );
    }

    const backend = await this.getBackendByKind(instance.backendKind, signal);
    const base = await this.store.findBaseById(instance.baseId);
    const issues: string[] = [];

    const [mountInfo, imageStorage, backingVolumeSpace] = await Promise.all([
      backend.inspectMount({
        mountPoint: instance.mountPoint,
        imagePath: instance.imagePath,
        devicePath: instance.devicePath,
        signal,
      }),
      backend.measureImageStorage(instance.imagePath, signal),
      inspectVolumeSpace(this.store.cowRoot),
    ]);

    let head: string | null = null;
    let gitRegistered = false;
    let relocationClean = true;
    let mountedVolumeSpace = null;

    if (!mountInfo.mounted) {
      issues.push("Workspace disk image is not mounted.");
    } else {
      mountedVolumeSpace = await inspectVolumeSpace(instance.mountPoint).catch(
        () => null,
      );

      const [mountReal, worktreeStat, mountStat] = await Promise.all([
        fs.realpath(instance.worktreePath).catch(() => null),
        fs.lstat(instance.worktreePath).catch(() => null),
        fs.lstat(instance.mountPoint).catch(() => null),
      ]);

      if (mountReal !== instance.worktreePath) {
        issues.push("Worktree realpath does not match recorded path.");
      }

      if (!worktreeStat?.isDirectory() || !mountStat?.isDirectory()) {
        issues.push("Worktree or mount point is missing or not a directory.");
      } else if (worktreeStat.dev !== mountStat.dev) {
        issues.push("Worktree and mount point are on different devices.");
      }

      const entries = await listGitWorktrees(instance.sourcePath, {
        signal,
      }).catch(() => []);

      gitRegistered =
        findWorktreeEntry(entries, instance.worktreePath) !== null;

      if (!gitRegistered) {
        issues.push("Git worktree registration is missing.");
      }

      const headResult = await runGit(["rev-parse", "HEAD"], {
        cwd: instance.worktreePath,
        signal,
        allowFailure: true,
      });

      if (headResult.exitCode === 0) {
        head = headResult.stdout.trim();
      } else {
        issues.push("Could not read Git HEAD inside worktree.");
      }

      const offending = await findNonRelocatableReferences(
        instance.worktreePath,
        signal,
      ).catch(() => []);

      if (offending.length > 0) {
        relocationClean = false;
        issues.push(
          `Found ${offending.length} non-relocatable dependency reference(s): ${offending.slice(0, 5).join(", ")}`,
        );
      }
    }

    return {
      ok: issues.length === 0,
      instanceId: instance.instanceId,
      worktreePath: instance.worktreePath,
      mountPoint: instance.mountPoint,
      backendKind: instance.backendKind,
      baseId: instance.baseId,
      head,
      mounted: mountInfo.mounted,
      gitRegistered,
      relocationClean,
      basePhysicalBytes: base?.physicalBytes ?? 0,
      imageStorage,
      backingVolumeSpace,
      mountedVolumeSpace,
      issues,
    };
  }

  private async assertSafeToRetire(
    instance: CowWorkspaceInstance,
    signal?: AbortSignal,
  ): Promise<void> {
    const consumers = await this.inspectProcesses(
      instance.worktreePath,
      signal,
    );

    if (consumers.kind !== "idle") {
      throw new WorkspaceError(
        "worktree_consumer",
        `Cannot remove ${instance.worktreePath}: ${consumers.message}`,
      );
    }

    const options = { cwd: instance.worktreePath, signal };

    const localRefs = await runGit(
      [
        "for-each-ref",
        "--format=%(refname)",
        ...WORKTREE_PRIVATE_REF_NAMESPACES,
      ],
      options,
    );

    if (localRefs.stdout.trim()) {
      throw new WorkspaceError(
        "worktree_local_refs",
        `Cannot remove ${instance.worktreePath}: preserve or delete its worktree-local Git refs first.`,
      );
    }

    const gitDir = (
      await runGit(["rev-parse", "--absolute-git-dir"], options)
    ).stdout.trim();

    const entries = new Set(await fs.readdir(gitDir));

    const operation = WORKTREE_OPERATION_MARKERS.find((entry) =>
      entries.has(entry),
    );

    if (operation) {
      throw new WorkspaceError(
        "worktree_git_operation",
        `Cannot remove ${instance.worktreePath}: finish or abort the Git operation (${operation}) first.`,
      );
    }

    const unreported = await findUnreportedChanges(
      instance.worktreePath,
      async (args) =>
        (
          await runGit(args, {
            ...options,
            maxOutputBytes: WORKTREE_INDEX_LISTING_MAX_BYTES,
          })
        ).stdout,
      () => signal?.throwIfAborted(),
    );

    if (unreported.submodules.length > 0 || unreported.hidden.length > 0) {
      throw new WorkspaceError(
        "worktree_hidden_changes",
        `Cannot remove ${instance.worktreePath}: preserve hidden or submodule changes first.`,
      );
    }

    const status = await runGit(
      [
        "status",
        "--porcelain=v1",
        "--untracked-files=all",
        "--ignored=matching",
        "-z",
      ],
      options,
    );

    const dirtyEntries = parseNonIgnoredEntries(status.stdout);

    if (dirtyEntries.length > 0) {
      throw new WorkspaceError(
        "worktree_unpreserved_files",
        `Cannot remove ${instance.worktreePath}: preserve uncommitted or untracked files first (${dirtyEntries.slice(0, 5).join(", ")}).`,
      );
    }

    if (
      await hasUnpreservedIgnoredFiles(
        instance.worktreePath,
        status.stdout,
        instance,
        signal,
      )
    ) {
      throw new WorkspaceError(
        "worktree_unpreserved_files",
        `Cannot remove ${instance.worktreePath}: preserve new, changed or unverified ignored files first.`,
      );
    }

    const head = (await runGit(["rev-parse", "HEAD"], options)).stdout.trim();

    const refs = await runGit(
      [
        "for-each-ref",
        "--contains",
        head,
        "--format=%(refname)",
        "refs/heads/",
        "refs/tags/",
        "refs/remotes/",
      ],
      options,
    );

    if (!refs.stdout.trim()) {
      throw new WorkspaceError(
        "worktree_source_preservation",
        `Cannot remove ${instance.worktreePath}: retain its tip in a named branch or tag first.`,
      );
    }
  }

  async retireWorkspace(args: RetireWorkspaceArgs): Promise<void> {
    const initial = await this.resolveInstance(args.targetOrId);

    if (!initial) {
      throw new WorkspaceError(
        "cow_instance_missing",
        `No CoW workspace instance found for ${args.targetOrId}`,
      );
    }

    if (initial.phase === "retired") {
      return;
    }

    const backend = await this.getBackendByKind(
      initial.backendKind,
      args.signal,
    );

    let instance = initial;

    if (
      !args.force &&
      (instance.phase === "ready" || instance.phase === "unmounted")
    ) {
      instance = await this.ensureMounted(instance.instanceId, args.signal);
      await this.assertSafeToRetire(instance, args.signal);
    }

    if (args.stopWorkspaceProcesses) {
      await args.stopWorkspaceProcesses();
    }

    const canRollback = instance.phase === "ready";

    if (instance.phase !== "retiring") {
      instance = {
        ...instance,
        phase: transitionCowWorkspaceState(instance.phase, {
          type: "begin-retire",
        }),
        updatedAt: nowIso(),
      };
      await this.store.saveInstance(instance);
    }

    try {
      await backend.unmountImage({
        mountPoint: instance.mountPoint,
        devicePath: instance.devicePath,
        imagePath: instance.imagePath,
        signal: args.signal,
      });
    } catch (error) {
      if (canRollback) {
        instance = {
          ...instance,
          phase: transitionCowWorkspaceState(instance.phase, {
            type: "retire-rollback",
          }),
          updatedAt: nowIso(),
        };
        await this.store.saveInstance(instance);
      }

      throw error;
    }

    if (
      backend.usesDiskImageMount &&
      (await fileExists(instance.worktreePath))
    ) {
      throw new WorkspaceError(
        "cow_ownership_invalid",
        "The worktree path is still present after unmount.",
      );
    }

    await unregisterWorktree(
      instance.commonDir,
      backend.kind === "linux-btrfs"
        ? path.join(instance.imagePath, instance.repoDirName)
        : instance.worktreePath,
      instance.gitDir,
    );

    if (await fileExists(instance.imagePath))
      await backend.removeImage(instance.imagePath, args.signal);
    await fs.rmdir(instance.mountPoint).catch(() => undefined);

    instance = {
      ...instance,
      phase: transitionCowWorkspaceState(instance.phase, {
        type: "retire-complete",
      }),
      updatedAt: nowIso(),
    };
    await this.store.removeInstanceManifest(instance.instanceId);
  }

  async reconcileAll(
    signal?: AbortSignal,
  ): Promise<RecoverCowWorkspacesResult> {
    await this.store.ensureLayout();
    const { instances, corruptManifests } = await this.store.listInstances();

    const result: RecoverCowWorkspacesResult = {
      remounted: [],
      cleaned: [],
      retired: [],
      held: [],
      corruptManifests,
    };

    for (const instance of instances) {
      signal?.throwIfAborted();

      if (instance.phase === "retired") {
        continue;
      }

      try {
        const backend = await this.getBackendByKind(
          instance.backendKind,
          signal,
        );

        if (instance.phase === "ready" || instance.phase === "unmounted") {
          const mountState = await backend.inspectMount({
            mountPoint: instance.mountPoint,
            imagePath: instance.imagePath,
            devicePath: instance.devicePath,
            signal,
          });

          if (!mountState.mounted) {
            if (await fileExists(instance.imagePath)) {
              await this.ensureMounted(instance.instanceId, signal);
              result.remounted.push(instance.instanceId);
            } else {
              result.held.push({
                instanceId: instance.instanceId,
                phase: instance.phase,
                reason: "Backing image file is missing.",
              });
            }
          }

          continue;
        }

        if (instance.phase === "retiring") {
          await this.retireWorkspace({
            targetOrId: instance.instanceId,
            force: true,
            signal,
          });
          result.retired.push(instance.instanceId);
          continue;
        }

        if (
          instance.phase === "cloning" ||
          instance.phase === "mounting" ||
          instance.phase === "registering"
        ) {
          const mountState = await backend.inspectMount({
            mountPoint: instance.mountPoint,
            imagePath: instance.imagePath,
            devicePath: instance.devicePath,
            signal,
          });

          if (mountState.mounted && (await fileExists(instance.worktreePath))) {
            await this.assertSafeToRetire(instance, signal);
          } else if (instance.phase === "registering") {
            result.held.push({
              instanceId: instance.instanceId,
              phase: instance.phase,
              reason:
                "The partially registered checkout could not be inspected.",
            });
            continue;
          }

          await this.retireWorkspace({
            targetOrId: instance.instanceId,
            force: true,
            signal,
          });
          result.cleaned.push(instance.instanceId);
          continue;
        }

        result.held.push({
          instanceId: instance.instanceId,
          phase: instance.phase,
          reason: instance.error ?? "Workspace is in failed state.",
        });
      } catch (error) {
        result.held.push({
          instanceId: instance.instanceId,
          phase: instance.phase,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return result;
  }
}

/**
 * Reads CoW instance mount metadata sitting beside a worktree directory, if present.
 */
export async function readInstanceMountMetadataForWorktree(
  worktreePath: string,
): Promise<InstanceMountMetadata | null> {
  const metadataPath = path.join(
    path.dirname(path.resolve(worktreePath)),
    COW_INSTANCE_METADATA_FILE,
  );

  const read = await readJsonFile(metadataPath, instanceMountMetadataSchema);

  return read.status === "ok" ? read.value : null;
}

/**
 * Reads a CoW setup satisfaction receipt sitting beside a worktree directory, if present.
 */
export async function readSetupSatisfactionReceipt(
  worktreePath: string,
): Promise<SetupSatisfactionReceipt | null> {
  const receiptPath = path.join(
    path.dirname(path.resolve(worktreePath)),
    COW_SETUP_SATISFIED_FILE,
  );

  const read = await readJsonFile(receiptPath, setupSatisfactionReceiptSchema);

  return read.status === "ok" ? read.value : null;
}

/**
 * Reconciles CoW workspaces under all supplied roots without throwing on missing roots.
 */
export async function reconcileCowWorkspacesOnStartup(
  cowRoots: readonly string[],
  options?: {
    signal?: AbortSignal;
    backendOptions?: BackendSelectionOptions;
  },
): Promise<RecoverCowWorkspacesResult[]> {
  const results: RecoverCowWorkspacesResult[] = [];

  for (const cowRoot of cowRoots) {
    const exists = await fileExists(cowRoot);

    if (!exists) continue;

    const engine = new CowWorkspaceEngine({
      cowRoot,
      backendOptions: options?.backendOptions,
    });

    results.push(await engine.reconcileAll(options?.signal));
  }

  return results;
}
