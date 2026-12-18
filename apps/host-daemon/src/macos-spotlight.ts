import { execAbsoluteFileWithQos } from "./lib/exec-absolute-file.js";
import {
  SPOTLIGHT_VOLUME_CONFIGURATION_PLIST,
  isPathExcludedByList,
  parseSpotlightExclusions,
} from "@omnyo/config/macos-spotlight";
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { chmod, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type {
  MacosOpenSpotlightSettingsResult,
  MacosSpotlightApplyResult,
  MacosSpotlightBackupInfo,
  MacosSpotlightCandidateFolder,
  MacosSpotlightFolderCategory,
  MacosSpotlightIndexingState,
  MacosSpotlightRestoreResult,
  MacosSpotlightStatus,
} from "@omnyo/host-daemon-contract";
import { spotlightRecommendation, stripTrailingSlashes } from "@omnyo/domain";
import { resolveHostPlatform } from "./host-platform.js";
import { writeAtomicJson } from "./lib/atomic-json.js";
import {
  defaultCanonicalPath,
  defaultIsExecutable,
  defaultReaddir,
} from "./macos-permissions.js";

export { SPOTLIGHT_VOLUME_CONFIGURATION_PLIST, isPathExcludedByList };

export const MACOS_SPOTLIGHT_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.Spotlight-Settings.extension?privacy";

const SPOTLIGHT_BACKUPS_SUBDIR = join("backups", "spotlight");

const SPOTLIGHT_STATE_FILENAME = "state.json";

const BACKUP_FILE_PATTERN = /^VolumeConfiguration\..+\.plist$/u;

const USER_CANCELLED_PATTERN = /user cancel|error number -128|\(-128\)/iu;

interface CandidateSpec {
  relativeToHome?: string;
  absolutePath?: string;
  category: MacosSpotlightFolderCategory;
  reason: string;
}

const HOME_CANDIDATE_SPECS: readonly CandidateSpec[] = [
  {
    relativeToHome: "projects",
    category: "code",
    reason: "Code repositories, node_modules, and build outputs",
  },
  {
    relativeToHome: "Projects",
    category: "code",
    reason: "Code repositories, node_modules, and build outputs",
  },
  {
    relativeToHome: "code",
    category: "code",
    reason: "Code repositories, node_modules, and build outputs",
  },
  {
    relativeToHome: "Code",
    category: "code",
    reason: "Code repositories, node_modules, and build outputs",
  },
  {
    relativeToHome: "dev",
    category: "code",
    reason: "Development repositories and build outputs",
  },
  {
    relativeToHome: "Dev",
    category: "code",
    reason: "Development repositories and build outputs",
  },
  {
    relativeToHome: "Developer",
    category: "code",
    reason: "Development repositories and build outputs",
  },
  {
    relativeToHome: "src",
    category: "code",
    reason: "Source repositories and build outputs",
  },
  {
    relativeToHome: "workspace",
    category: "code",
    reason: "Code workspaces and dependencies",
  },
  {
    relativeToHome: "workspaces",
    category: "code",
    reason: "Code workspaces and dependencies",
  },
  {
    relativeToHome: "repos",
    category: "code",
    reason: "Git repositories and build outputs",
  },
  {
    relativeToHome: "Repos",
    category: "code",
    reason: "Git repositories and build outputs",
  },
  {
    relativeToHome: "git",
    category: "code",
    reason: "Git repositories and build outputs",
  },
  {
    relativeToHome: "GitHub",
    category: "code",
    reason: "GitHub repositories and dependencies",
  },
  {
    relativeToHome: "github",
    category: "code",
    reason: "GitHub repositories and dependencies",
  },
  {
    relativeToHome: "Sites",
    category: "code",
    reason: "Local web projects and build artifacts",
  },
  {
    relativeToHome: "go",
    category: "toolchains",
    reason: "Go module cache and compiled binaries",
  },

  {
    relativeToHome: "worktrees",
    category: "worktrees",
    reason: "Linked Git worktrees created for agents",
  },
  {
    relativeToHome: "scratch",
    category: "worktrees",
    reason: "Disposable build, test, and agent scratch files",
  },
  {
    relativeToHome: "tmp",
    category: "worktrees",
    reason: "Temporary working files",
  },
  {
    relativeToHome: "backups",
    category: "worktrees",
    reason: "Local backup archives and mirrors",
  },
  {
    relativeToHome: "bin",
    category: "toolchains",
    reason: "CLI wrappers and local executables",
  },
  {
    relativeToHome: "scripts",
    category: "toolchains",
    reason: "Local automation scripts",
  },
  {
    relativeToHome: "private",
    category: "caches",
    reason: "Temporary private workspace files",
  },
  {
    relativeToHome: "var",
    category: "caches",
    reason: "Temporary runtime cache folders",
  },

  {
    relativeToHome: ".omnyo",
    category: "omnyo",
    reason: "Omnyo SQLite databases, logs, and thread storage",
  },
  {
    relativeToHome: ".omnyo-dev",
    category: "omnyo",
    reason: "Omnyo development runtime data",
  },
  {
    relativeToHome: join("Library", "Application Support", "Omnyo"),
    category: "omnyo",
    reason: "Omnyo desktop application cache and state",
  },
  {
    relativeToHome: join("Library", "Application Support", "Omnyo Private"),
    category: "omnyo",
    reason: "Omnyo desktop application cache and state",
  },
  {
    relativeToHome: join(
      "Library",
      "Application Support",
      "omnyo-private-releases",
    ),
    category: "omnyo",
    reason: "Omnyo release artifacts",
  },
  {
    relativeToHome: join(
      "Library",
      "Application Support",
      "omnyo-project-actions",
    ),
    category: "omnyo",
    reason: "Omnyo project action state",
  },
  {
    relativeToHome: join("Library", "Application Support", "dev.omnyo.desktop"),
    category: "omnyo",
    reason: "Omnyo desktop runtime state",
  },

  {
    relativeToHome: ".agents",
    category: "agents",
    reason: "Agent instructions, skills, and tools",
  },
  {
    relativeToHome: ".claude",
    category: "agents",
    reason: "Claude Code transcripts, worktrees, and caches",
  },
  {
    relativeToHome: ".codex",
    category: "agents",
    reason: "Codex CLI sessions, worktrees, and caches",
  },
  {
    relativeToHome: ".gemini",
    category: "agents",
    reason: "Gemini and Antigravity sessions and artifacts",
  },
  {
    relativeToHome: ".cursor",
    category: "agents",
    reason: "Cursor editor extensions and index data",
  },
  {
    relativeToHome: ".vscode",
    category: "agents",
    reason: "VS Code extensions and tooling",
  },
  {
    relativeToHome: ".vscode-shared",
    category: "agents",
    reason: "Shared VS Code extension files",
  },
  {
    relativeToHome: ".opencode",
    category: "agents",
    reason: "OpenCode agent cache and state",
  },
  {
    relativeToHome: ".cline",
    category: "agents",
    reason: "Cline agent data",
  },
  {
    relativeToHome: ".copilot",
    category: "agents",
    reason: "GitHub Copilot agent state",
  },
  {
    relativeToHome: ".factory",
    category: "agents",
    reason: "Factory agent state",
  },
  {
    relativeToHome: ".agent-browser",
    category: "agents",
    reason: "Agent browser automation profiles",
  },
  {
    relativeToHome: ".mcp_agent_mail_git_mailbox_repo",
    category: "agents",
    reason: "Agent mail Git repository",
  },
  {
    relativeToHome: ".treg",
    category: "agents",
    reason: "Treg local state and caches",
  },
  {
    relativeToHome: ".peekaboo",
    category: "agents",
    reason: "Peekaboo captures and cache",
  },
  {
    relativeToHome: ".cua",
    category: "agents",
    reason: "Cua VM and browser automation data",
  },
  {
    relativeToHome: ".lume",
    category: "agents",
    reason: "Lume virtual machine images",
  },
  {
    relativeToHome: ".lima",
    category: "agents",
    reason: "Lima Linux VM disks",
  },
  {
    relativeToHome: ".colima",
    category: "agents",
    reason: "Colima container VM storage",
  },
  {
    relativeToHome: ".docker",
    category: "agents",
    reason: "Docker CLI state and buildx cache",
  },
  {
    relativeToHome: ".lmstudio",
    category: "agents",
    reason: "LM Studio local LLM model weights",
  },
  {
    relativeToHome: ".ollama",
    category: "agents",
    reason: "Ollama local LLM model weights",
  },
  {
    relativeToHome: ".venv-vllm-metal",
    category: "agents",
    reason: "Python virtual environment for local ML inference",
  },
  {
    relativeToHome: join("Documents", "Codex"),
    category: "agents",
    reason: "Codex workspace directories inside Documents",
  },
  {
    relativeToHome: join("Documents", "huggingface"),
    category: "agents",
    reason: "HuggingFace model weights inside Documents",
  },
  {
    relativeToHome: join("Library", "Application Support", "RunShelf"),
    category: "agents",
    reason: "RunShelf VM and simulator runtime state",
  },
  {
    relativeToHome: join(
      "Library",
      "Application Support",
      "com.trycua.spaces.macos",
    ),
    category: "agents",
    reason: "Cua Spaces VM runtime data",
  },
  {
    relativeToHome: join("Library", "Application Support", "CuaDriver"),
    category: "agents",
    reason: "Cua browser profiles and cache",
  },
  {
    relativeToHome: join("Library", "Application Support", "Claude"),
    category: "agents",
    reason: "Claude desktop cache and logs",
  },
  {
    relativeToHome: join("Library", "Application Support", "Codex"),
    category: "agents",
    reason: "Codex desktop cache and state",
  },
  {
    relativeToHome: join("Library", "Application Support", "Code"),
    category: "agents",
    reason: "VS Code cache and workspace storage",
  },
  {
    relativeToHome: join("Library", "Application Support", "Cursor"),
    category: "agents",
    reason: "Cursor cache and workspace storage",
  },
  {
    relativeToHome: join("Library", "Application Support", "antigravity"),
    category: "agents",
    reason: "Antigravity runtime cache and state",
  },

  {
    relativeToHome: ".cache",
    category: "caches",
    reason: "Shared developer tool and package caches",
  },
  {
    relativeToHome: ".cargo",
    category: "toolchains",
    reason: "Rust Cargo registry and crate source cache",
  },
  {
    relativeToHome: ".rustup",
    category: "toolchains",
    reason: "Rust toolchains and docs",
  },
  {
    relativeToHome: ".npm",
    category: "caches",
    reason: "npm package cache",
  },
  {
    relativeToHome: ".bun",
    category: "caches",
    reason: "Bun package cache and runtime",
  },
  {
    relativeToHome: ".nvm",
    category: "toolchains",
    reason: "Installed Node.js versions",
  },
  {
    relativeToHome: ".yarn",
    category: "caches",
    reason: "Yarn package cache",
  },
  {
    relativeToHome: ".pnpm-store",
    category: "caches",
    reason: "pnpm global content-addressable store",
  },
  {
    relativeToHome: ".gradle",
    category: "caches",
    reason: "Gradle dependency and build caches",
  },
  {
    relativeToHome: ".android",
    category: "toolchains",
    reason: "Android emulator images and build caches",
  },
  {
    relativeToHome: ".cocoapods",
    category: "caches",
    reason: "CocoaPods specs and repo cache",
  },
  {
    relativeToHome: ".swiftpm",
    category: "caches",
    reason: "Swift Package Manager cache",
  },
  {
    relativeToHome: ".dotnet",
    category: "toolchains",
    reason: ".NET SDK state",
  },
  {
    relativeToHome: ".nuget",
    category: "caches",
    reason: "NuGet package cache",
  },
  {
    relativeToHome: ".m2",
    category: "caches",
    reason: "Maven repository cache",
  },
  {
    relativeToHome: ".local",
    category: "toolchains",
    reason: "User-installed CLI tools and virtual environments",
  },
  {
    relativeToHome: ".tmp",
    category: "caches",
    reason: "Temporary developer files",
  },
  {
    relativeToHome: ".gem",
    category: "caches",
    reason: "Ruby gem cache",
  },
  {
    relativeToHome: ".bundle",
    category: "caches",
    reason: "Ruby Bundler cache",
  },
  {
    relativeToHome: ".deno",
    category: "caches",
    reason: "Deno dependency cache",
  },
  {
    relativeToHome: ".expo",
    category: "caches",
    reason: "Expo CLI cache",
  },
  {
    relativeToHome: ".pytest_cache",
    category: "caches",
    reason: "pytest cache",
  },
  {
    relativeToHome: ".pyenv",
    category: "toolchains",
    reason: "Installed Python versions",
  },
  {
    relativeToHome: ".rbenv",
    category: "toolchains",
    reason: "Installed Ruby versions",
  },
  {
    relativeToHome: ".asdf",
    category: "toolchains",
    reason: "asdf language runtimes",
  },
  {
    relativeToHome: ".mise",
    category: "toolchains",
    reason: "mise language runtimes",
  },
  {
    relativeToHome: ".volta",
    category: "toolchains",
    reason: "Volta Node.js toolchains",
  },
  {
    relativeToHome: join("Library", "Developer"),
    category: "toolchains",
    reason: "Xcode DerivedData, simulators, and toolchains",
  },
  {
    relativeToHome: join("Library", "Caches"),
    category: "caches",
    reason: "Application and build caches",
  },
  {
    relativeToHome: join("Library", "pnpm"),
    category: "caches",
    reason: "pnpm global store and shims",
  },
  {
    relativeToHome: join("Library", "Android"),
    category: "toolchains",
    reason: "Android SDK and NDK packages",
  },
  {
    relativeToHome: join("Library", "Logs"),
    category: "caches",
    reason: "Rotating application and system logs",
  },
  {
    absolutePath: "/opt/homebrew",
    category: "toolchains",
    reason: "Homebrew packages and Cellar",
  },
];

interface SpotlightStateSnapshot {
  updatedAt: string;
  backupPath: string | null;
  exclusions: string[];
}

export interface InspectMacosSpotlightOptions {
  onboarding?: boolean;
  dataDir: string;
  platform?: NodeJS.Platform;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  plistPath?: string;
  now?: () => Date;
  isDirectory?: (targetPath: string) => boolean;
  readdir?: (dirPath: string) => string[];
  statMtimeIso?: (targetPath: string) => string | null;
  canonicalPath?: (targetPath: string) => string;
  isExecutable?: (filePath: string) => boolean;
  readMdutilStatus?: () => Promise<string>;
  readPlistExclusions?: (plistPath: string) => Promise<string[] | null>;
  readStateSnapshot?: (
    statePath: string,
  ) => Promise<SpotlightStateSnapshot | null>;
}

export interface ApplyMacosSpotlightOptions {
  dataDir: string;
  paths?: readonly string[];
  enableIndexing?: boolean;
  rebuildIndex?: boolean;
  platform?: NodeJS.Platform;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  plistPath?: string;
  uid?: number;
  gid?: number;
  now?: () => Date;
  isDirectory?: (targetPath: string) => boolean;
  readdir?: (dirPath: string) => string[];
  canonicalPath?: (targetPath: string) => string;
  runAdminScript?: (shellCommand: string) => Promise<void>;
}

export interface RestoreMacosSpotlightOptions {
  dataDir: string;
  backupPath?: string;
  platform?: NodeJS.Platform;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  plistPath?: string;
  uid?: number;
  gid?: number;
  now?: () => Date;
  readdir?: (dirPath: string) => string[];
  statMtimeIso?: (targetPath: string) => string | null;
  canonicalPath?: (targetPath: string) => string;
  lintPlist?: (filePath: string) => Promise<void>;
  readPlistExclusions?: (plistPath: string) => Promise<string[] | null>;
  runAdminScript?: (shellCommand: string) => Promise<void>;
}

function defaultIsDirectory(targetPath: string): boolean {
  try {
    return statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function defaultStatMtimeIso(targetPath: string): string | null {
  try {
    return statSync(targetPath).mtime.toISOString();
  } catch {
    return null;
  }
}

function defaultNativeCanonicalPath(targetPath: string): string {
  try {
    return realpathSync.native(targetPath);
  } catch {
    return defaultCanonicalPath(targetPath);
  }
}

function defaultDirectoryIdentity(targetPath: string): string | null {
  try {
    const info = statSync(targetPath);

    return `${info.dev}:${info.ino}`;
  } catch {
    return null;
  }
}

function normalizePosixPath(targetPath: string): string {
  const trimmed = targetPath.trim();

  if (trimmed === "/") {
    return "/";
  }

  return stripTrailingSlashes(trimmed);
}

function protectedSpotlightRoots(homeDir: string): ReadonlySet<string> {
  const home = normalizePosixPath(homeDir);

  return new Set([
    "/",
    "/Applications",
    "/System",
    "/Users",
    "/Library",
    "/Volumes",
    home,
    join(home, "Applications"),
    join(home, "Desktop"),
    join(home, "Documents"),
    join(home, "Downloads"),
    join(home, "Library"),
    join(home, "Library", "Application Support"),
    join(home, "Library", "CloudStorage"),
    join(home, "Movies"),
    join(home, "Music"),
    join(home, "Pictures"),
  ]);
}

export function parseMdutilStatusOutput(
  output: string,
): MacosSpotlightIndexingState {
  if (/indexing\s+(?:and\s+searching\s+)?disabled/iu.test(output)) {
    return "disabled";
  }

  if (/indexing\s+enabled/iu.test(output)) {
    return "enabled";
  }

  return "unknown";
}

function formatCandidateLabel(targetPath: string, homeDir: string): string {
  const normalizedHome = normalizePosixPath(homeDir);

  if (targetPath === normalizedHome) {
    return "~";
  }

  if (targetPath.startsWith(`${normalizedHome}/`)) {
    return `~${targetPath.slice(normalizedHome.length)}`;
  }

  return targetPath;
}

export function discoverMacosSpotlightCandidates({
  homeDir,
  dataDir,
  onboarding = false,
  existingExclusions = [],
  isDirectory = defaultIsDirectory,
  readdir = defaultReaddir,
  canonicalPath = defaultNativeCanonicalPath,
  directoryIdentity = defaultDirectoryIdentity,
}: {
  homeDir: string;
  dataDir: string;
  onboarding?: boolean;
  existingExclusions?: readonly string[];
  isDirectory?: (targetPath: string) => boolean;
  readdir?: (dirPath: string) => string[];
  canonicalPath?: (targetPath: string) => string;
  directoryIdentity?: (targetPath: string) => string | null;
}): MacosSpotlightCandidateFolder[] {
  const normalizedHome = normalizePosixPath(homeDir);
  const canonicalHome = normalizePosixPath(canonicalPath(normalizedHome));
  const protectedRoots = protectedSpotlightRoots(normalizedHome);
  const protectedCanonicalRoots = protectedSpotlightRoots(canonicalHome);
  const seenCanonical = new Set<string>();
  const seenIdentities = new Set<string>();

  const rawCandidates: Array<{
    path: string;
    canonical: string;
    category: MacosSpotlightFolderCategory;
    reason: string;
  }> = [];

  const maybeAdd = (
    rawPath: string,
    category: MacosSpotlightFolderCategory,
    reason: string,
  ) => {
    const normalized = normalizePosixPath(rawPath);

    if (
      !normalized.startsWith("/") ||
      /[\r\n\0]/u.test(normalized) ||
      protectedRoots.has(normalized) ||
      (onboarding &&
        spotlightRecommendation(
          formatCandidateLabel(normalized, normalizedHome),
          category,
        ) === null) ||
      !isDirectory(normalized)
    ) {
      return;
    }

    const canonical = normalizePosixPath(canonicalPath(normalized));
    const identity = directoryIdentity(normalized);

    if (
      protectedRoots.has(canonical) ||
      protectedCanonicalRoots.has(canonical) ||
      seenCanonical.has(canonical) ||
      (identity !== null && seenIdentities.has(identity))
    ) {
      return;
    }

    seenCanonical.add(canonical);

    if (identity !== null) {
      seenIdentities.add(identity);
    }

    const displayPath = canonical.startsWith(`${canonicalHome}/`)
      ? `${normalizedHome}${canonical.slice(canonicalHome.length)}`
      : canonical;

    rawCandidates.push({
      path: displayPath,
      canonical,
      category,
      reason,
    });
  };

  maybeAdd(
    dataDir,
    "omnyo",
    "Omnyo SQLite databases, logs, and thread storage",
  );

  for (const spec of HOME_CANDIDATE_SPECS) {
    const candidatePath =
      spec.absolutePath ??
      (spec.relativeToHome !== undefined
        ? join(normalizedHome, spec.relativeToHome)
        : "");

    if (candidatePath.length > 0) {
      maybeAdd(candidatePath, spec.category, spec.reason);
    }
  }

  const documentsDir = join(normalizedHome, "Documents");

  if (onboarding) {
    maybeAdd(
      join(normalizedHome, "Library", "Developer", "Xcode", "DerivedData"),
      "caches",
      "Xcode build outputs",
    );
  } else if (isDirectory(documentsDir)) {
    for (const entry of readdir(documentsDir)) {
      if (entry.startsWith(".")) {
        continue;
      }

      const childPath = join(documentsDir, entry);

      if (isDirectory(join(childPath, ".git"))) {
        maybeAdd(childPath, "code", "Git repository inside Documents");
      }
    }
  }

  const allPaths = rawCandidates.map((candidate) => candidate.path);

  const pruned = rawCandidates.filter(
    (candidate) =>
      !allPaths.some(
        (other) =>
          other !== candidate.path && candidate.path.startsWith(`${other}/`),
      ),
  );

  return pruned.map((candidate) => ({
    path: candidate.path,
    label: formatCandidateLabel(candidate.path, normalizedHome),
    category: candidate.category,
    reason: candidate.reason,
    excluded: isPathExcludedByList(candidate.path, existingExclusions),
  }));
}

async function defaultReadMdutilStatus(): Promise<string> {
  try {
    const { stdout } = await execAbsoluteFileWithQos(
      "/usr/bin/mdutil",
      ["-s", "/"],
      {
        encoding: "utf8",
      },
    );

    return stdout;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "stdout" in error &&
      typeof error.stdout === "string"
    ) {
      return error.stdout;
    }

    return "";
  }
}

async function defaultReadPlistExclusions(
  plistPath: string,
): Promise<string[] | null> {
  try {
    const { stdout } = await execAbsoluteFileWithQos(
      "/usr/bin/plutil",
      ["-extract", "Exclusions", "json", "-o", "-", plistPath],
      { encoding: "utf8" },
    );

    return parseSpotlightExclusions(stdout);
  } catch {
    return null;
  }
}

async function defaultLintPlist(filePath: string): Promise<void> {
  await execAbsoluteFileWithQos("/usr/bin/plutil", ["-lint", filePath], {
    encoding: "utf8",
  });
}

async function defaultReadStateSnapshot(
  statePath: string,
): Promise<SpotlightStateSnapshot | null> {
  try {
    const raw = await readFile(statePath, "utf8");
    const parsed: unknown = JSON.parse(raw);

    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }

    const record = parsed as Record<string, unknown>;

    const updatedAt =
      typeof record.updatedAt === "string" ? record.updatedAt : null;

    const backupPath =
      typeof record.backupPath === "string" ? record.backupPath : null;

    const exclusions = Array.isArray(record.exclusions)
      ? record.exclusions.filter(
          (item): item is string => typeof item === "string",
        )
      : null;

    if (updatedAt === null || exclusions === null) {
      return null;
    }

    return { updatedAt, backupPath, exclusions };
  } catch {
    return null;
  }
}

function findLatestBackup({
  backupsDir,
  stateSnapshot,
  readdir,
  statMtimeIso,
}: {
  backupsDir: string;
  stateSnapshot: SpotlightStateSnapshot | null;
  readdir: (dirPath: string) => string[];
  statMtimeIso: (targetPath: string) => string | null;
}): MacosSpotlightBackupInfo | null {
  const entries = readdir(backupsDir)
    .filter((name) => BACKUP_FILE_PATTERN.test(name))
    .sort()
    .reverse();

  const newest = entries[0];

  if (newest === undefined) {
    return null;
  }

  const backupPath = join(backupsDir, newest);

  const createdAt =
    statMtimeIso(backupPath) ??
    stateSnapshot?.updatedAt ??
    new Date(0).toISOString();

  return {
    backupPath,
    createdAt,
    excludedCount: stateSnapshot?.exclusions.length ?? 0,
  };
}

export async function inspectMacosSpotlight(
  options: InspectMacosSpotlightOptions,
): Promise<MacosSpotlightStatus> {
  const platform = options.platform ?? process.platform;
  const hostPlatform = resolveHostPlatform(platform, options.env);
  const checkedAt = (options.now ?? (() => new Date()))().toISOString();

  if (hostPlatform !== "darwin") {
    return {
      platform: hostPlatform,
      checkedAt,
      indexingState: "unknown",
      exclusionsReadable: false,
      existingExclusions: [],
      recommendedFolders: [],
      pendingCount: 0,
      latestBackup: null,
      canApplyInApp: false,
    };
  }

  const homeDir = options.homeDir ?? homedir();
  const plistPath = options.plistPath ?? SPOTLIGHT_VOLUME_CONFIGURATION_PLIST;
  const backupsDir = join(options.dataDir, SPOTLIGHT_BACKUPS_SUBDIR);
  const statePath = join(backupsDir, SPOTLIGHT_STATE_FILENAME);
  const isDirectory = options.isDirectory ?? defaultIsDirectory;
  const readdir = options.readdir ?? defaultReaddir;
  const statMtimeIso = options.statMtimeIso ?? defaultStatMtimeIso;
  const canonicalPath = options.canonicalPath ?? defaultNativeCanonicalPath;
  const isExecutable = options.isExecutable ?? defaultIsExecutable;

  const [mdutilOutput, directExclusions, stateSnapshot] = await Promise.all([
    (options.readMdutilStatus ?? defaultReadMdutilStatus)(),
    (options.readPlistExclusions ?? defaultReadPlistExclusions)(plistPath),
    (options.readStateSnapshot ?? defaultReadStateSnapshot)(statePath),
  ]);

  const exclusionsReadable = directExclusions !== null;

  const existingExclusions =
    directExclusions ?? stateSnapshot?.exclusions ?? [];

  const recommendedFolders = discoverMacosSpotlightCandidates({
    onboarding: options.onboarding === true,
    homeDir,
    dataDir: options.dataDir,
    existingExclusions,
    isDirectory,
    readdir,
    canonicalPath,
  });

  const pendingCount = recommendedFolders.filter(
    (folder) => !folder.excluded,
  ).length;

  const latestBackup = findLatestBackup({
    backupsDir,
    stateSnapshot,
    readdir,
    statMtimeIso,
  });

  const canApplyInApp =
    isExecutable("/usr/bin/osascript") &&
    isExecutable("/usr/bin/plutil") &&
    isExecutable("/usr/bin/mdutil");

  return {
    platform: hostPlatform,
    checkedAt,
    indexingState: parseMdutilStatusOutput(mdutilOutput),
    exclusionsReadable,
    existingExclusions,
    recommendedFolders,
    pendingCount,
    latestBackup,
    canApplyInApp,
  };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/gu, "'\\''")}'`;
}

function formatBackupTimestamp(now: Date): string {
  return now.toISOString().replace(/[:.]/gu, "-");
}

function isUserCancelledError(error: unknown): boolean {
  const parts: string[] = [];

  if (error instanceof Error) {
    parts.push(error.message);
  }

  if (typeof error === "object" && error !== null) {
    if ("stderr" in error && typeof error.stderr === "string") {
      parts.push(error.stderr);
    }

    if ("stdout" in error && typeof error.stdout === "string") {
      parts.push(error.stdout);
    }
  }

  return USER_CANCELLED_PATTERN.test(parts.join("\n"));
}

async function defaultRunAdminScript(shellCommand: string): Promise<void> {
  await execAbsoluteFileWithQos(
    "/usr/bin/osascript",
    [
      "-e",
      "on run argv",
      "-e",
      "  set cmd to item 1 of argv",
      "-e",
      "  do shell script cmd with administrator privileges",
      "-e",
      "end run",
      "--",
      shellCommand,
    ],
    { encoding: "utf8" },
  );
}

const MERGE_EXCLUSIONS_JXA = [
  'ObjC.import("Foundation");',
  "function readUtf8(filePath) {",
  "  const data = $.NSString.stringWithContentsOfFileEncodingError(filePath, $.NSUTF8StringEncoding, null);",
  '  return data.isNil() ? "" : ObjC.unwrap(data);',
  "}",
  "function writeUtf8(filePath, text) {",
  "  const str = $.NSString.stringWithString(text);",
  "  str.writeToFileAtomicallyEncodingError(filePath, true, $.NSUTF8StringEncoding, null);",
  "}",
  "function run(argv) {",
  "  const existingPath = argv[0];",
  "  const targetsPath = argv[1];",
  "  const mergedOutPath = argv[2];",
  "  const reportOutPath = argv[3];",
  "  let existing = [];",
  "  try {",
  "    const parsed = JSON.parse(readUtf8(existingPath));",
  "    if (Array.isArray(parsed)) {",
  '      existing = parsed.filter((v) => typeof v === "string" && v.length > 0);',
  "    }",
  "  } catch (_) {}",
  "  const targets = readUtf8(targetsPath)",
  '    .split("\\n")',
  "    .map((line) => line.trim())",
  "    .filter((line) => line.length > 0);",
  "  const normalizedSet = new Set(existing.map((p) => (p === '/' ? '/' : p.replace(/\\/+$/, ''))));",
  "  const merged = existing.slice();",
  "  const addedPaths = [];",
  "  const alreadyExcludedPaths = [];",
  "  for (const target of targets) {",
  "    const norm = target === '/' ? '/' : target.replace(/\\/+$/, '');",
  "    if (normalizedSet.has(norm)) {",
  "      alreadyExcludedPaths.push(norm);",
  "    } else {",
  "      normalizedSet.add(norm);",
  "      merged.push(norm);",
  "      addedPaths.push(norm);",
  "    }",
  "  }",
  "  writeUtf8(mergedOutPath, JSON.stringify(merged));",
  "  writeUtf8(reportOutPath, JSON.stringify({ addedPaths, alreadyExcludedPaths, exclusions: merged }));",
  "}",
  "",
].join("\n");

const APPLY_SPOTLIGHT_BASH_SCRIPT = [
  "#!/bin/bash",
  "set -euo pipefail",
  'PLIST_PATH="$1"',
  'BACKUP_PATH="$2"',
  'TARGETS_FILE="$3"',
  'MERGE_JS="$4"',
  'REPORT_OUT="$5"',
  'ENABLE_INDEXING="$6"',
  'REBUILD_INDEX="$7"',
  'OWNER_UID="$8"',
  'OWNER_GID="$9"',
  "",
  "TMP_DIR=$(mktemp -d /tmp/omnyo-spotlight.XXXXXX)",
  'cleanup() { rm -rf "$TMP_DIR"; }',
  "trap cleanup EXIT",
  "",
  'MODE="applied"',
  'RESTARTED_MDS="0"',
  'BACKUP_CREATED="0"',
  "",
  'if cp -p "$PLIST_PATH" "$BACKUP_PATH" 2>/dev/null; then',
  '  BACKUP_CREATED="1"',
  'elif /usr/bin/mdutil -P / > "$BACKUP_PATH" 2>/dev/null && [ -s "$BACKUP_PATH" ]; then',
  '  BACKUP_CREATED="1"',
  "fi",
  "",
  'if [ "$BACKUP_CREATED" = "1" ]; then',
  '  chown "$OWNER_UID:$OWNER_GID" "$BACKUP_PATH"',
  '  chmod 600 "$BACKUP_PATH"',
  "fi",
  "",
  'EXISTING_JSON="$TMP_DIR/existing.json"',
  'MERGED_JSON="$TMP_DIR/merged.json"',
  'SOURCE_PLIST="$PLIST_PATH"',
  'if [ ! -r "$SOURCE_PLIST" ] && [ "$BACKUP_CREATED" = "1" ]; then',
  '  SOURCE_PLIST="$BACKUP_PATH"',
  "fi",
  'if ! /usr/bin/plutil -extract Exclusions json -o "$EXISTING_JSON" "$SOURCE_PLIST" >/dev/null 2>&1; then',
  '  printf "[]" > "$EXISTING_JSON"',
  "fi",
  "",
  '/usr/bin/osascript -l JavaScript "$MERGE_JS" "$EXISTING_JSON" "$TARGETS_FILE" "$MERGED_JSON" "$REPORT_OUT"',
  "",
  'if [ -f "$PLIST_PATH" ] && cp -p "$PLIST_PATH" "$TMP_DIR/probe.plist" 2>/dev/null; then',
  '  MERGED_CONTENT=$(cat "$MERGED_JSON")',
  '  if /usr/bin/plutil -replace Exclusions -json "$MERGED_CONTENT" "$PLIST_PATH" 2>/dev/null && /usr/bin/plutil -lint "$PLIST_PATH" >/dev/null 2>&1; then',
  "    if /bin/launchctl kickstart -k system/com.apple.metadata.mds >/dev/null 2>&1; then",
  '      RESTARTED_MDS="1"',
  "    else",
  "      /usr/bin/killall mds mds_stores >/dev/null 2>&1 || true",
  '      RESTARTED_MDS="1"',
  "    fi",
  "  else",
  '    cp -p "$TMP_DIR/probe.plist" "$PLIST_PATH" 2>/dev/null || true',
  '    MODE="requires_system_settings"',
  "  fi",
  "else",
  '  MODE="requires_system_settings"',
  "fi",
  "",
  'INDEXING_ENABLED="0"',
  'if [ "$ENABLE_INDEXING" = "1" ]; then',
  "  /usr/bin/mdutil -i on / >/dev/null 2>&1 || true",
  "  /usr/bin/mdutil -i on /System/Volumes/Data >/dev/null 2>&1 || true",
  '  if [ "$REBUILD_INDEX" = "1" ]; then',
  "    /usr/bin/mdutil -E / >/dev/null 2>&1 || true",
  "  fi",
  "fi",
  'if /usr/bin/mdutil -s / 2>/dev/null | grep -qi "Indexing enabled"; then',
  '  INDEXING_ENABLED="1"',
  "fi",
  "",
  'chown "$OWNER_UID:$OWNER_GID" "$REPORT_OUT"',
  'chmod 600 "$REPORT_OUT"',
  'META_OUT="${REPORT_OUT}.meta"',
  'printf "%s\\n%s\\n%s\\n%s\\n" "$INDEXING_ENABLED" "$RESTARTED_MDS" "$MODE" "$BACKUP_CREATED" > "$META_OUT"',
  'chown "$OWNER_UID:$OWNER_GID" "$META_OUT"',
  'chmod 600 "$META_OUT"',
  "",
].join("\n");

const RESTORE_SPOTLIGHT_BASH_SCRIPT = [
  "#!/bin/bash",
  "set -euo pipefail",
  'PLIST_PATH="$1"',
  'BACKUP_PATH="$2"',
  'META_OUT="$3"',
  'OWNER_UID="$4"',
  'OWNER_GID="$5"',
  "",
  'if [ ! -f "$BACKUP_PATH" ]; then',
  '  echo "Spotlight backup file not found: $BACKUP_PATH" >&2',
  "  exit 1",
  "fi",
  "",
  '/usr/bin/plutil -lint "$BACKUP_PATH" >/dev/null',
  'cp "$BACKUP_PATH" "$PLIST_PATH"',
  'chown root:_mds_stores "$PLIST_PATH" 2>/dev/null || chown root:wheel "$PLIST_PATH"',
  'chmod 644 "$PLIST_PATH"',
  "",
  'RESTARTED_MDS="0"',
  "if /bin/launchctl kickstart -k system/com.apple.metadata.mds >/dev/null 2>&1; then",
  '  RESTARTED_MDS="1"',
  "else",
  "  /usr/bin/killall mds mds_stores >/dev/null 2>&1 || true",
  '  RESTARTED_MDS="1"',
  "fi",
  "",
  'printf "%s\\n" "$RESTARTED_MDS" > "$META_OUT"',
  'chown "$OWNER_UID:$OWNER_GID" "$META_OUT"',
  'chmod 600 "$META_OUT"',
  "",
].join("\n");

function validateTargetPaths({
  rawPaths,
  homeDir,
  isDirectory,
}: {
  rawPaths: readonly string[];
  homeDir: string;
  isDirectory: (targetPath: string) => boolean;
}): string[] {
  const protectedRoots = protectedSpotlightRoots(homeDir);
  const validated: string[] = [];
  const seen = new Set<string>();

  for (const rawPath of rawPaths) {
    const normalized = normalizePosixPath(rawPath);

    if (!normalized.startsWith("/") || /[\r\n\0]/u.test(normalized)) {
      throw new Error(`Invalid Spotlight exclusion path: ${rawPath}`);
    }

    if (protectedRoots.has(normalized)) {
      throw new Error(
        `Refusing to exclude protected macOS root folder: ${normalized}`,
      );
    }

    if (!isDirectory(normalized)) {
      continue;
    }

    if (!seen.has(normalized)) {
      seen.add(normalized);
      validated.push(normalized);
    }
  }

  return validated;
}

export async function applyMacosSpotlightExclusions(
  options: ApplyMacosSpotlightOptions,
): Promise<MacosSpotlightApplyResult> {
  const platform = options.platform ?? process.platform;
  const hostPlatform = resolveHostPlatform(platform, options.env);

  if (hostPlatform !== "darwin") {
    throw new Error("Spotlight exclusions are only supported on macOS.");
  }

  const homeDir = options.homeDir ?? homedir();
  const isDirectory = options.isDirectory ?? defaultIsDirectory;
  const readdir = options.readdir ?? defaultReaddir;
  const canonicalPath = options.canonicalPath ?? defaultNativeCanonicalPath;
  const plistPath = options.plistPath ?? SPOTLIGHT_VOLUME_CONFIGURATION_PLIST;
  const enableIndexing = options.enableIndexing ?? true;
  const rebuildIndex = options.rebuildIndex ?? false;
  const now = (options.now ?? (() => new Date()))();
  const uid = options.uid ?? process.getuid?.() ?? 501;
  const gid = options.gid ?? process.getgid?.() ?? 20;

  const targetPaths =
    options.paths !== undefined
      ? validateTargetPaths({
          rawPaths: options.paths,
          homeDir,
          isDirectory,
        })
      : discoverMacosSpotlightCandidates({
          homeDir,
          dataDir: options.dataDir,
          isDirectory,
          readdir,
          canonicalPath,
        }).map((folder) => folder.path);

  if (targetPaths.length === 0 && !enableIndexing) {
    return {
      status: "already_configured",
      indexingEnabled: true,
      addedPaths: [],
      alreadyExcludedPaths: [],
      totalExclusions: 0,
      backupPath: null,
      restartedMds: false,
    };
  }

  const backupsDir = join(options.dataDir, SPOTLIGHT_BACKUPS_SUBDIR);
  await mkdir(backupsDir, { recursive: true, mode: 0o700 });

  const runId = randomUUID().slice(0, 8);

  const backupPath = join(
    backupsDir,
    `VolumeConfiguration.${formatBackupTimestamp(now)}.plist`,
  );

  const scriptPath = join(backupsDir, `.apply-${runId}.sh`);
  const mergeJsPath = join(backupsDir, `.merge-${runId}.js`);
  const targetsPath = join(backupsDir, `.targets-${runId}.txt`);
  const reportPath = join(backupsDir, `.report-${runId}.json`);
  const metaPath = `${reportPath}.meta`;

  await Promise.all([
    writeFile(scriptPath, APPLY_SPOTLIGHT_BASH_SCRIPT, { mode: 0o700 }),
    writeFile(mergeJsPath, MERGE_EXCLUSIONS_JXA, { mode: 0o600 }),
    writeFile(targetsPath, `${targetPaths.join("\n")}\n`, { mode: 0o600 }),
  ]);

  await chmod(scriptPath, 0o700);

  const shellCommand = [
    "/bin/bash",
    shellQuote(scriptPath),
    shellQuote(plistPath),
    shellQuote(backupPath),
    shellQuote(targetsPath),
    shellQuote(mergeJsPath),
    shellQuote(reportPath),
    enableIndexing ? "1" : "0",
    rebuildIndex ? "1" : "0",
    String(uid),
    String(gid),
  ].join(" ");

  try {
    try {
      await (options.runAdminScript ?? defaultRunAdminScript)(shellCommand);
    } catch (error) {
      if (isUserCancelledError(error)) {
        return {
          status: "cancelled",
          indexingEnabled: false,
          addedPaths: [],
          alreadyExcludedPaths: [],
          totalExclusions: 0,
          backupPath: null,
          restartedMds: false,
        };
      }

      throw error;
    }

    const [reportRaw, metaRaw] = await Promise.all([
      readFile(reportPath, "utf8"),
      readFile(metaPath, "utf8"),
    ]);

    const report = JSON.parse(reportRaw) as {
      addedPaths: string[];
      alreadyExcludedPaths: string[];
      exclusions: string[];
    };

    const metaLines = metaRaw.trim().split(/\r?\n/u);
    const indexingEnabled = metaLines[0] === "1";
    const restartedMds = metaLines[1] === "1";
    const mode = metaLines[2] ?? "applied";
    const backupCreated = metaLines[3] !== "0";
    const resolvedBackupPath = backupCreated ? backupPath : null;

    const effectiveExclusions =
      mode === "requires_system_settings"
        ? report.alreadyExcludedPaths
        : report.exclusions;

    const statePath = join(backupsDir, SPOTLIGHT_STATE_FILENAME);
    await writeAtomicJson(statePath, {
      updatedAt: now.toISOString(),
      backupPath: resolvedBackupPath,
      exclusions: effectiveExclusions,
    } satisfies SpotlightStateSnapshot);

    const status: MacosSpotlightApplyResult["status"] =
      mode === "requires_system_settings"
        ? report.addedPaths.length === 0
          ? "already_configured"
          : "requires_system_settings"
        : report.addedPaths.length === 0 && !rebuildIndex
          ? "already_configured"
          : "applied";

    return {
      status,
      indexingEnabled,
      addedPaths: report.addedPaths,
      alreadyExcludedPaths: report.alreadyExcludedPaths,
      totalExclusions: effectiveExclusions.length,
      backupPath: resolvedBackupPath,
      restartedMds,
    };
  } finally {
    await Promise.allSettled([
      unlink(scriptPath),
      unlink(mergeJsPath),
      unlink(targetsPath),
      unlink(reportPath),
      unlink(metaPath),
    ]);
  }
}

export async function restoreMacosSpotlightBackup(
  options: RestoreMacosSpotlightOptions,
): Promise<MacosSpotlightRestoreResult> {
  const platform = options.platform ?? process.platform;
  const hostPlatform = resolveHostPlatform(platform, options.env);

  if (hostPlatform !== "darwin") {
    throw new Error("Spotlight restore is only supported on macOS.");
  }

  const backupsDir = join(options.dataDir, SPOTLIGHT_BACKUPS_SUBDIR);
  const readdir = options.readdir ?? defaultReaddir;
  const statMtimeIso = options.statMtimeIso ?? defaultStatMtimeIso;
  const canonicalPath = options.canonicalPath ?? defaultCanonicalPath;
  const plistPath = options.plistPath ?? SPOTLIGHT_VOLUME_CONFIGURATION_PLIST;
  const now = (options.now ?? (() => new Date()))();
  const uid = options.uid ?? process.getuid?.() ?? 501;
  const gid = options.gid ?? process.getgid?.() ?? 20;

  const resolvedBackupPath =
    options.backupPath ??
    findLatestBackup({
      backupsDir,
      stateSnapshot: null,
      readdir,
      statMtimeIso,
    })?.backupPath;

  if (resolvedBackupPath === undefined) {
    throw new Error("No Spotlight backup found to restore.");
  }

  const canonicalBackupsDir = normalizePosixPath(canonicalPath(backupsDir));
  const canonicalBackup = normalizePosixPath(canonicalPath(resolvedBackupPath));

  if (
    dirname(canonicalBackup) !== canonicalBackupsDir ||
    !BACKUP_FILE_PATTERN.test(basename(canonicalBackup))
  ) {
    throw new Error(
      "Spotlight backup path must be inside Omnyo's Spotlight backups folder.",
    );
  }

  await (options.lintPlist ?? defaultLintPlist)(canonicalBackup);

  const runId = randomUUID().slice(0, 8);
  const scriptPath = join(backupsDir, `.restore-${runId}.sh`);
  const metaPath = join(backupsDir, `.restore-meta-${runId}.txt`);

  await writeFile(scriptPath, RESTORE_SPOTLIGHT_BASH_SCRIPT, { mode: 0o700 });
  await chmod(scriptPath, 0o700);

  const shellCommand = [
    "/bin/bash",
    shellQuote(scriptPath),
    shellQuote(plistPath),
    shellQuote(canonicalBackup),
    shellQuote(metaPath),
    String(uid),
    String(gid),
  ].join(" ");

  try {
    try {
      await (options.runAdminScript ?? defaultRunAdminScript)(shellCommand);
    } catch (error) {
      if (isUserCancelledError(error)) {
        return {
          status: "cancelled",
          restoredFromBackupPath: canonicalBackup,
          restartedMds: false,
        };
      }

      throw error;
    }

    const metaRaw = await readFile(metaPath, "utf8");
    const restartedMds = metaRaw.trim() === "1";

    const restoredExclusions =
      (await (options.readPlistExclusions ?? defaultReadPlistExclusions)(
        canonicalBackup,
      )) ?? [];

    const statePath = join(backupsDir, SPOTLIGHT_STATE_FILENAME);
    await writeAtomicJson(statePath, {
      updatedAt: now.toISOString(),
      backupPath: canonicalBackup,
      exclusions: restoredExclusions,
    } satisfies SpotlightStateSnapshot);

    return {
      status: "restored",
      restoredFromBackupPath: canonicalBackup,
      restartedMds,
    };
  } finally {
    await Promise.allSettled([unlink(scriptPath), unlink(metaPath)]);
  }
}

export async function openMacosSpotlightSettings(
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    openUrl?: (url: string) => Promise<void>;
  } = {},
): Promise<MacosOpenSpotlightSettingsResult> {
  const platform = options.platform ?? process.platform;
  const hostPlatform = resolveHostPlatform(platform, options.env);

  if (hostPlatform !== "darwin") {
    return { opened: false };
  }

  const openUrl =
    options.openUrl ??
    (async (url: string) => {
      await execAbsoluteFileWithQos("/usr/bin/open", [url], {
        encoding: "utf8",
      });
    });

  await openUrl(MACOS_SPOTLIGHT_SETTINGS_URL);

  return { opened: true };
}
