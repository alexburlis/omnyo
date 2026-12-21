import { createHash } from "node:crypto";
import { runGit } from "../git.js";
import type { IncrementalSyncKind } from "./types.js";

const LOCKFILE_NAMES: ReadonlySet<string> = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "pnpm-workspace.yaml",
  "package.json",
]);

const SETUP_SCRIPT_CANDIDATES = [
  ".omnyo-env-setup.sh",
  ".bb-env-setup.sh",
] as const;

const GENERATED_INPUT_PREFIXES = [
  "packages/templates/src/templates/",
  "packages/plugin-build/scripts/",
  "packages/plugin-registry/r/",
  "packages/plugin-registry/flavors/",
  "plugins/omnyo-official.json",
] as const;

const GENERATED_INPUT_FILES: ReadonlySet<string> = new Set([
  "plugins/omnyo-official.json",
  "packages/templates/scripts/generate-templates.mjs",
  "packages/templates/scripts/generate-plugin-scaffold.mjs",
  "packages/plugin-build/src/runtime-shims.mjs",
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
  return LOCKFILE_NAMES.has(filePath) || filePath.startsWith("patches/");
}

function isSetupScriptInput(filePath: string): boolean {
  return SETUP_SCRIPT_CANDIDATES.some((name) => name === filePath);
}

function isGeneratedInput(filePath: string): boolean {
  if (GENERATED_INPUT_FILES.has(filePath)) {
    return true;
  }

  return GENERATED_INPUT_PREFIXES.some((prefix) => filePath.startsWith(prefix));
}

function parseLsTreeEntries(stdout: string): Map<string, string> {
  const entries = new Map<string, string>();

  for (const record of stdout.split("\0")) {
    if (!record) continue;
    const tabIndex = record.indexOf("\t");

    if (tabIndex === -1) continue;
    const meta = record.slice(0, tabIndex).split(" ");
    const filePath = record.slice(tabIndex + 1);
    const oid = meta[2];

    if (oid) {
      entries.set(filePath, oid);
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
  const lockEntries: [string, string][] = [];
  const generatedEntries: [string, string][] = [];

  for (const [filePath, oid] of tree) {
    if (isLockfileInput(filePath)) {
      lockEntries.push([filePath, oid]);
    }

    if (isGeneratedInput(filePath)) {
      generatedEntries.push([filePath, oid]);
    }
  }

  lockEntries.sort((a, b) => a[0].localeCompare(b[0]));
  generatedEntries.sort((a, b) => a[0].localeCompare(b[0]));

  const setupScriptSha256 =
    SETUP_SCRIPT_CANDIDATES.map((name) => tree.get(name)).find(
      (oid): oid is string => oid !== undefined,
    ) ?? null;

  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const nodeMajorMinor = nodeVersion.split(".").slice(0, 2).join(".");
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;

  return {
    lockfileFingerprint: sha256Hex(lockEntries),
    generatedInputsFingerprint: sha256Hex(generatedEntries),
    setupScriptSha256,
    setupFingerprint: sha256Hex({
      setupScriptSha256,
      nodeMajorMinor,
      platform,
      arch,
      prepareDependencies: options.prepareDependencies,
    }),
  };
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
