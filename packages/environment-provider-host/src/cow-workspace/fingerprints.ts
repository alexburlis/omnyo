import { createHash } from "node:crypto";
import { runGit } from "../git.js";
import type { ImageSealMetadata, IncrementalSyncKind } from "./types.js";

const LOCKFILE_NAMES: ReadonlySet<string> = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "pnpm-workspace.yaml",
  "package.json",
  ".npmrc",
  ".pnpmfile.cjs",
  ".pnpmfile.mjs",
  ".node-version",
  ".nvmrc",
  ".tool-versions",
  ".yarnrc.yml",
]);

const SETUP_SCRIPT_CANDIDATES = [
  ".omnyo-env-setup.sh",
  ".bb-env-setup.sh",
] as const;

const GENERATED_INPUT_PREFIXES = [
  "packages/templates/src/templates/",
  "packages/templates/scripts/",
  "packages/plugin-build/scripts/",
  "packages/plugin-registry/r/",
  "packages/plugin-registry/flavors/",
  "packages/plugin-sdk/src/",
  "packages/shared-ui/src/",
  "packages/tsconfig/",
] as const;

const GENERATED_INPUT_FILES: ReadonlySet<string> = new Set([
  "plugins/omnyo-official.json",
  "turbo.json",
  "packages/domain/src/plugin-catalog-category.ts",
  "packages/domain/src/plugin-id.ts",
  "packages/domain/src/plugin-manifest.ts",
  "packages/plugin-build/src/runtime-shims.mjs",
  "packages/plugin-registry/registry.json",
  "packages/plugin-registry/scripts/build-registry.mjs",
  "packages/shared-ui/tsconfig.json",
  "apps/app/src/components/ui/theme.css",
  "apps/server/scripts/generate-omnyo-official-marketplace.ts",
  "apps/server/src/services/plugin-catalog/bundled-marketplace-paths.ts",
  "apps/server/src/services/plugins/builtin-registry.ts",
]);

export interface CommitFingerprints {
  lockfileFingerprint: string;
  setupFingerprint: string;
  generatedInputsFingerprint: string;
  setupScriptSha256: string | null;
}

export interface CommitDeltaClassification {
  changedFiles: string[];
  kind: IncrementalSyncKind;
  lockfileChanged: boolean;
  setupScriptChanged: boolean;
  generatedInputsChanged: boolean;
}

function sha256Hex(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function isLockfileInput(filePath: string): boolean {
  return (
    LOCKFILE_NAMES.has(filePath.slice(filePath.lastIndexOf("/") + 1)) ||
    filePath.startsWith("patches/")
  );
}

function isSetupScriptInput(filePath: string): boolean {
  return SETUP_SCRIPT_CANDIDATES.some((name) => name === filePath);
}

function isGeneratedInput(filePath: string): boolean {
  if (
    GENERATED_INPUT_FILES.has(filePath) ||
    /^(?:standalone-)?plugins\/[^/]+\/PLUGIN_OVERVIEW\.md$/u.test(filePath)
  ) {
    return true;
  }

  return GENERATED_INPUT_PREFIXES.some((prefix) => filePath.startsWith(prefix));
}

function parseLsTreeEntries(stdout: string) {
  const entries = new Map<string, { mode: string; oid: string }>();

  for (const record of stdout.split("\0")) {
    if (!record) continue;
    const tabIndex = record.indexOf("\t");

    if (tabIndex === -1) continue;
    const [mode, , oid] = record.slice(0, tabIndex).split(" ");
    const filePath = record.slice(tabIndex + 1);

    if (mode && oid) {
      entries.set(filePath, { mode, oid });
    }
  }

  return entries;
}

/**
 * Computes deterministic lockfile, setup, and generator fingerprints directly from Git objects.
 */
export async function computeCommitFingerprints(
  sourcePath: string,
  commit: string,
  options: {
    prepareDependencies: boolean;
    nodeVersion?: string;
    platform?: NodeJS.Platform;
    arch?: string;
    signal?: AbortSignal;
  },
): Promise<CommitFingerprints> {
  const result = await runGit(["ls-tree", "-r", "-z", commit], {
    cwd: sourcePath,
    signal: options.signal,
    maxOutputBytes: 64 * 1024 * 1024,
  });

  const tree = parseLsTreeEntries(result.stdout);
  const lockEntries: [string, string, string][] = [];
  const generatedEntries: [string, string, string][] = [];

  for (const [filePath, { mode, oid }] of tree) {
    if (isLockfileInput(filePath)) {
      lockEntries.push([filePath, mode, oid]);
    }

    if (isGeneratedInput(filePath)) {
      generatedEntries.push([filePath, mode, oid]);
    }
  }

  lockEntries.sort((a, b) => a[0].localeCompare(b[0]));
  generatedEntries.sort((a, b) => a[0].localeCompare(b[0]));

  const setupScripts = SETUP_SCRIPT_CANDIDATES.map((name) => tree.get(name));

  const setupScriptSha256 =
    setupScripts.find((script) => script !== undefined)?.oid ?? null;

  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;

  return {
    lockfileFingerprint: sha256Hex(lockEntries),
    generatedInputsFingerprint: sha256Hex(generatedEntries),
    setupScriptSha256,
    setupFingerprint: sha256Hex({
      setupScripts,
      nodeVersion,
      platform,
      arch,
      prepareDependencies: options.prepareDependencies,
    }),
  };
}

export function matchesPreparedInputs(
  base: ImageSealMetadata,
  target: CommitFingerprints,
): boolean {
  return (
    base.dependenciesPrepared &&
    (base.setupScriptSha256 === null || base.setupRanInBase) &&
    base.lockfileFingerprint === target.lockfileFingerprint &&
    base.setupFingerprint === target.setupFingerprint &&
    base.setupScriptSha256 === target.setupScriptSha256 &&
    base.generatedInputsFingerprint === target.generatedInputsFingerprint
  );
}

/**
 * Classifies tracked file changes between a sealed base commit and a requested target commit.
 */
export async function classifyCommitDelta(
  sourcePath: string,
  baseCommit: string,
  targetCommit: string,
  signal?: AbortSignal,
): Promise<CommitDeltaClassification> {
  if (baseCommit === targetCommit) {
    return {
      changedFiles: [],
      kind: "none",
      lockfileChanged: false,
      setupScriptChanged: false,
      generatedInputsChanged: false,
    };
  }

  const result = await runGit(
    [
      "diff-tree",
      "-r",
      "--no-commit-id",
      "--name-status",
      "-z",
      baseCommit,
      targetCommit,
    ],
    {
      cwd: sourcePath,
      signal,
      maxOutputBytes: 32 * 1024 * 1024,
    },
  );

  const tokens = result.stdout.split("\0").filter(Boolean);
  const changedFiles: string[] = [];

  for (let i = 0; i < tokens.length;) {
    const status = tokens[i]!;
    i += 1;

    if (status.startsWith("R") || status.startsWith("C")) {
      const oldPath = tokens[i];
      const newPath = tokens[i + 1];

      if (oldPath) changedFiles.push(oldPath);

      if (newPath) changedFiles.push(newPath);
      i += 2;
    } else {
      const filePath = tokens[i];

      if (filePath) changedFiles.push(filePath);
      i += 1;
    }
  }

  const uniqueFiles = [...new Set(changedFiles)].sort();
  const lockfileChanged = uniqueFiles.some(isLockfileInput);
  const setupScriptChanged = uniqueFiles.some(isSetupScriptInput);
  const generatedInputsChanged = uniqueFiles.some(isGeneratedInput);

  let kind: IncrementalSyncKind = "source-only";

  if (uniqueFiles.length === 0) {
    kind = "none";
  } else if (setupScriptChanged) {
    kind = "setup-script";
  } else if (lockfileChanged) {
    kind = "dependencies";
  } else if (generatedInputsChanged) {
    kind = "generated-inputs";
  }

  return {
    changedFiles: uniqueFiles,
    kind,
    lockfileChanged,
    setupScriptChanged,
    generatedInputsChanged,
  };
}
