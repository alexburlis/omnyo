import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  opendirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type {
  MacosFullDiskAccessStatus,
  MacosLaunchAgentAttributionStatus,
  MacosPermissionsOverallStatus,
  MacosPermissionsStatus,
} from "@omnyo/host-daemon-contract";
import { resolveHostPlatform } from "./host-platform.js";
import { parseLaunchdPlist } from "./server-move/service-definition.js";

export type FullDiskAccessPathProbeResult =
  | "granted"
  | "denied"
  | "missing"
  | "unknown";

export interface InspectMacosPermissionsOptions {
  platform?: NodeJS.Platform;
  pid?: number;
  homeDir?: string;
  dataDir: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  probePath?: (targetPath: string) => FullDiskAccessPathProbeResult;
  readPsOutput?: () => string | Promise<string>;
  readdir?: (dirPath: string) => string[];
  readFile?: (filePath: string) => string;
  canonicalPath?: (targetPath: string) => string;
  isExecutable?: (filePath: string) => boolean;
  fileExists?: (filePath: string) => boolean;
}

const DEFAULT_MACOS_APP_BUNDLE = "/Applications/Omnyo.app";

const execFileAsync = promisify(execFile);

const MIGRATION_SCRIPT_COMMAND =
  "node ~/.omnyo/bin/migrate-macos-coordinator-tcc.mjs --apply --allow-active-chats";

const OMNYO_APP_EXECUTABLE_PATTERN =
  /(?:^|\/)Omnyo[^/]*\.app\/Contents\/MacOS\/Omnyo(?:\s|$)/u;

interface MatchedLaunchAgent {
  plistPath: string;
  label: string;
  programArguments: string[];
}

function defaultCanonicalPath(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    return resolve(targetPath);
  }
}

function defaultProbePath(targetPath: string): FullDiskAccessPathProbeResult {
  try {
    const info = statSync(targetPath);

    if (info.isDirectory()) {
      const dir = opendirSync(targetPath);
      dir.closeSync();

      return "granted";
    }

    const fd = openSync(targetPath, constants.O_RDONLY);
    closeSync(fd);

    return "granted";
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? error.code
        : undefined;

    if (code === "EPERM" || code === "EACCES") {
      return "denied";
    }

    if (code === "ENOENT" || code === "ENOTDIR") {
      return "missing";
    }

    return "unknown";
  }
}

async function defaultReadPsOutput(): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      "ps",
      ["-axo", "pid=,ppid=,command="],
      {
        encoding: "utf8",
      },
    );

    return stdout;
  } catch {
    return "";
  }
}

function defaultReaddir(dirPath: string): string[] {
  try {
    return readdirSync(dirPath);
  } catch {
    return [];
  }
}

function defaultReadFile(filePath: string): string {
  return readFileSync(filePath, "utf8");
}

function defaultIsExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);

    return true;
  } catch {
    return false;
  }
}

function resolveFullDiskAccessStatus(
  homeDir: string,
  probePath: (targetPath: string) => FullDiskAccessPathProbeResult,
): MacosFullDiskAccessStatus {
  const probeTargets = [
    "/Library/Application Support/com.apple.TCC/TCC.db",
    join(homeDir, "Library", "Safari"),
    join(homeDir, "Library", "Mail"),
    join(homeDir, "Library", "Messages"),
  ];

  for (const target of probeTargets) {
    const outcome = probePath(target);

    if (outcome === "granted") {
      return "granted";
    }

    if (outcome === "denied") {
      return "denied";
    }
  }

  return "unknown";
}

function parseAncestorCommands(pid: number, psOutput: string): string[] {
  const rows = new Map<number, { ppid: number; command: string }>();

  for (const rawLine of psOutput.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(rawLine);

    if (!match) {
      continue;
    }

    const rowPid = Number.parseInt(match[1] ?? "", 10);
    const rowPpid = Number.parseInt(match[2] ?? "", 10);
    const command = (match[3] ?? "").trim();

    if (Number.isInteger(rowPid) && Number.isInteger(rowPpid) && command) {
      rows.set(rowPid, { ppid: rowPpid, command });
    }
  }

  const commands: string[] = [];
  const visited = new Set<number>();
  let cursor = pid;

  while (Number.isInteger(cursor) && cursor > 1 && !visited.has(cursor)) {
    const row = rows.get(cursor);

    if (!row) {
      break;
    }

    commands.push(row.command);
    visited.add(cursor);
    cursor = row.ppid;
  }

  return commands;
}

function extractMatchingAppExecutable(command: string): string | null {
  const match =
    /((?:\/[^\s]+)*\/Omnyo[^/\s]*\.app\/Contents\/MacOS\/Omnyo)(?:\s|$)/u.exec(
      command,
    );

  return match?.[1] ?? null;
}

function readDataDirFlag(programArguments: readonly string[]): string | null {
  for (let index = 0; index < programArguments.length; index += 1) {
    const argument = programArguments[index] ?? "";

    if (argument === "--data-dir") {
      return programArguments[index + 1] ?? null;
    }

    if (argument.startsWith("--data-dir=")) {
      return argument.slice("--data-dir=".length) || null;
    }
  }

  return null;
}

function findMatchingLaunchAgent({
  homeDir,
  dataDir,
  readdir,
  readFile,
  canonicalPath,
}: {
  homeDir: string;
  dataDir: string;
  readdir: (dirPath: string) => string[];
  readFile: (filePath: string) => string;
  canonicalPath: (targetPath: string) => string;
}): MatchedLaunchAgent | null {
  const launchAgentsDir = join(homeDir, "Library", "LaunchAgents");
  const expectedDataDir = canonicalPath(dataDir);

  const entries = readdir(launchAgentsDir).filter((name) =>
    name.endsWith(".plist"),
  );

  entries.sort((left, right) => {
    if (left === "app.omnyo.private-coordinator.plist") return -1;

    if (right === "app.omnyo.private-coordinator.plist") return 1;

    return left.localeCompare(right);
  });

  for (const entry of entries) {
    const plistPath = join(launchAgentsDir, entry);
    let content: string;

    try {
      content = readFile(plistPath);
    } catch {
      continue;
    }

    const parsed = parseLaunchdPlist(content);

    if (!parsed) {
      continue;
    }

    const plistDataDir =
      parsed.environment.OMNYO_DATA_DIR ??
      readDataDirFlag(parsed.programArguments);

    if (!plistDataDir || canonicalPath(plistDataDir) !== expectedDataDir) {
      continue;
    }

    return {
      plistPath,
      label: parsed.unitName,
      programArguments: parsed.programArguments,
    };
  }

  return null;
}

function resolveCandidateAppExecutable(env: NodeJS.ProcessEnv): string {
  const rawBundle = env.OMNYO_MACOS_APP_BUNDLE?.trim();
  const appBundleRoot = rawBundle || DEFAULT_MACOS_APP_BUNDLE;

  return appBundleRoot.endsWith("/Contents/MacOS/Omnyo")
    ? appBundleRoot
    : join(appBundleRoot, "Contents", "MacOS", "Omnyo");
}

function resolveOverallStatus({
  fullDiskAccessStatus,
  attributionStatus,
}: {
  fullDiskAccessStatus: MacosFullDiskAccessStatus;
  attributionStatus: MacosLaunchAgentAttributionStatus;
}): MacosPermissionsOverallStatus {
  if (
    fullDiskAccessStatus === "denied" ||
    attributionStatus === "standaloneNode"
  ) {
    return "needsAttention";
  }

  if (fullDiskAccessStatus === "granted") {
    return "ready";
  }

  return "unknown";
}

export async function inspectMacosPermissions(
  options: InspectMacosPermissionsOptions,
): Promise<MacosPermissionsStatus> {
  const env = options.env ?? process.env;
  const nodePlatform = options.platform ?? process.platform;
  const resolvedPlatform = resolveHostPlatform(nodePlatform, env);
  const now = options.now ?? (() => new Date());
  const checkedAt = now().toISOString();

  if (resolvedPlatform !== "darwin") {
    return {
      platform: resolvedPlatform,
      checkedAt,
      overall: "notApplicable",
      fullDiskAccess: { status: "notApplicable" },
      launchAgentAttribution: {
        status: "notApplicable",
        plistPath: null,
        label: null,
        currentProgram: null,
        appBundlePath: null,
        appBundleInstalled: false,
        plistUpdatedPendingRestart: false,
        migrationCommand: null,
      },
    };
  }

  const homeDir = options.homeDir ?? homedir();
  const pid = options.pid ?? process.pid;
  const probePath = options.probePath ?? defaultProbePath;
  const readPsOutput = options.readPsOutput ?? defaultReadPsOutput;
  const readdir = options.readdir ?? defaultReaddir;
  const readFile = options.readFile ?? defaultReadFile;
  const canonicalPath = options.canonicalPath ?? defaultCanonicalPath;
  const isExecutable = options.isExecutable ?? defaultIsExecutable;
  const fileExists = options.fileExists ?? existsSync;

  const fullDiskAccessStatus = resolveFullDiskAccessStatus(homeDir, probePath);
  const ancestorCommands = parseAncestorCommands(pid, await readPsOutput());

  const appAncestorCommand =
    ancestorCommands.find((command) =>
      OMNYO_APP_EXECUTABLE_PATTERN.test(command),
    ) ?? null;

  const hasAppBundleAncestor = appAncestorCommand !== null;

  const matchingLaunchAgent = findMatchingLaunchAgent({
    homeDir,
    dataDir: options.dataDir,
    readdir,
    readFile,
    canonicalPath,
  });

  const candidateAppExecutable = resolveCandidateAppExecutable(env);
  const appBundleInstalled = isExecutable(candidateAppExecutable);
  const appBundlePath = appBundleInstalled ? candidateAppExecutable : null;

  const migratorPath = join(
    homeDir,
    ".omnyo",
    "bin",
    "migrate-macos-coordinator-tcc.mjs",
  );

  let attributionStatus: MacosLaunchAgentAttributionStatus;
  let plistUpdatedPendingRestart = false;

  if (hasAppBundleAncestor) {
    attributionStatus = "appBundle";
  } else if (matchingLaunchAgent !== null) {
    attributionStatus = "standaloneNode";
    plistUpdatedPendingRestart = OMNYO_APP_EXECUTABLE_PATTERN.test(
      matchingLaunchAgent.programArguments[0] ?? "",
    );
  } else {
    attributionStatus = "directProcess";
  }

  const currentProgram =
    matchingLaunchAgent?.programArguments[0] ??
    (appAncestorCommand
      ? extractMatchingAppExecutable(appAncestorCommand)
      : null) ??
    ancestorCommands[0]?.split(/\s+/u)[0] ??
    null;

  const migrationCommand =
    attributionStatus === "standaloneNode" && fileExists(migratorPath)
      ? MIGRATION_SCRIPT_COMMAND
      : null;

  const overall = resolveOverallStatus({
    fullDiskAccessStatus,
    attributionStatus,
  });

  return {
    platform: resolvedPlatform,
    checkedAt,
    overall,
    fullDiskAccess: { status: fullDiskAccessStatus },
    launchAgentAttribution: {
      status: attributionStatus,
      plistPath: matchingLaunchAgent?.plistPath ?? null,
      label: matchingLaunchAgent?.label ?? null,
      currentProgram,
      appBundlePath,
      appBundleInstalled,
      plistUpdatedPendingRestart,
      migrationCommand,
    },
  };
}
