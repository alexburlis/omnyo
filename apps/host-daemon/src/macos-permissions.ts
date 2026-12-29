import { execAbsoluteFileWithQos } from "./lib/exec-absolute-file.js";
import { sanitizeInheritedChildProcessEnv } from "@omnyo/process-utils";
import {
  accessSync,
  closeSync,
  constants,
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
  MacosScreenRecordingStatus,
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
  refresh?: boolean;
  useCache?: boolean;
  probePath?: (targetPath: string) => FullDiskAccessPathProbeResult;
  probeScreenRecording?: () =>
    | MacosScreenRecordingStatus
    | Promise<MacosScreenRecordingStatus>;
  readPsOutput?: () => string | Promise<string>;
  isAppReplaced?: typeof isMacosAppReplaced;
  readdir?: (dirPath: string) => string[];
  readFile?: (filePath: string) => string;
  canonicalPath?: (targetPath: string) => string;
  isExecutable?: (filePath: string) => boolean;
}

const DEFAULT_MACOS_APP_BUNDLE = "/Applications/Omnyo.app";

export const standaloneBundle = "/Applications/OmnyoWorker.app";

const standaloneExecutable = join(standaloneBundle, "Contents/MacOS/Omnyo");

const SCREEN_RECORDING_PREFLIGHT_JXA = [
  'ObjC.import("CoreGraphics");',
  'ObjC.bindFunction("CGPreflightScreenCaptureAccess", ["bool", []]);',
  "$.CGPreflightScreenCaptureAccess();",
].join(" ");

const SCREEN_RECORDING_PROBE_TIMEOUT_MS = 1_500;

function hasAquaGuiSession(env: NodeJS.ProcessEnv): boolean {
  const xpc = env.XPC_SERVICE_NAME ?? "";

  if (xpc !== "" && xpc !== "0" && !xpc.includes("sshd")) {
    return true;
  }

  return Boolean(env.Apple_PubSub_Socket_Render);
}

export const OMNYO_APP_EXECUTABLE_PATTERN =
  /(?:^|\/)Omnyo[^/]*\.app\/Contents\/MacOS\/Omnyo(?:\s|$)/u;

export interface MatchedLaunchAgent {
  plistPath: string;
  label: string;
  programArguments: string[];
  standaloneWorker?: boolean;
}

export function defaultCanonicalPath(targetPath: string): string {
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

export function parseScreenRecordingPreflightOutput(
  stdout: string,
): MacosScreenRecordingStatus {
  const trimmed = stdout.trim();

  if (trimmed === "true") {
    return "granted";
  }

  if (trimmed === "false") {
    return "denied";
  }

  return "unknown";
}

export async function defaultProbeScreenRecording(
  env: NodeJS.ProcessEnv = process.env,
): Promise<MacosScreenRecordingStatus> {
  if (env.SSH_CONNECTION && !hasAquaGuiSession(env)) {
    return "unknown";
  }

  try {
    const { stdout } = await execAbsoluteFileWithQos(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", SCREEN_RECORDING_PREFLIGHT_JXA],
      {
        encoding: "utf8",
        timeout: SCREEN_RECORDING_PROBE_TIMEOUT_MS,
      },
    );

    return parseScreenRecordingPreflightOutput(stdout);
  } catch {
    return "unknown";
  }
}

export async function defaultReadPsOutput(): Promise<string> {
  try {
    const { stdout } = await execAbsoluteFileWithQos(
      "/bin/ps",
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

export function defaultReaddir(dirPath: string): string[] {
  try {
    return readdirSync(dirPath);
  } catch {
    return [];
  }
}

export function defaultReadFile(filePath: string): string {
  return readFileSync(filePath, "utf8");
}

export function defaultIsExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);

    return true;
  } catch {
    return false;
  }
}

const FDA_PROBE_TIMEOUT_MS = 1_500;

const FDA_FRESH_CHILD_SCRIPT = `
const fs = require("node:fs");
const targets = JSON.parse(process.argv[1]);
let sawDenied = false;
for (const target of targets) {
  try {
    const info = fs.statSync(target);
    if (info.isDirectory()) {
      const dir = fs.opendirSync(target);
      dir.closeSync();
    } else {
      const fd = fs.openSync(target, fs.constants.O_RDONLY);
      fs.closeSync(fd);
    }
    process.stdout.write("granted");
    process.exit(0);
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : undefined;
    if (code === "EPERM" || code === "EACCES") {
      sawDenied = true;
    }
  }
}
process.stdout.write(sawDenied ? "denied" : "unknown");
`;

async function probeFullDiskAccessTargetsAsync(
  targets: readonly string[],
): Promise<MacosFullDiskAccessStatus> {
  if (process.platform !== "darwin") {
    return "unknown";
  }

  try {
    const env = sanitizeInheritedChildProcessEnv({ env: process.env });
    env.ELECTRON_RUN_AS_NODE = "1";

    const { stdout } = await execAbsoluteFileWithQos(
      process.execPath,
      ["-e", FDA_FRESH_CHILD_SCRIPT, JSON.stringify(targets)],
      {
        encoding: "utf8",
        env,
        timeout: FDA_PROBE_TIMEOUT_MS,
      },
    );

    const output = stdout.trim();

    if (output === "granted" || output === "denied" || output === "unknown") {
      return output;
    }
  } catch {}

  let sawDenied = false;

  for (const target of targets) {
    const outcome = defaultProbePath(target);

    if (outcome === "granted") return "granted";

    if (outcome === "denied") sawDenied = true;
  }

  return sawDenied ? "denied" : "unknown";
}

function fullDiskAccessProbeTargets(homeDir: string): string[] {
  return [
    join(homeDir, "Library", "Mail"),
    join(homeDir, "Library", "Messages"),
    join(homeDir, "Library", "Safari"),
    join(homeDir, "Library", "Application Support", "com.apple.TCC"),
    "/Library/Application Support/com.apple.TCC/TCC.db",
  ];
}

export async function resolveFullDiskAccessStatusAsync(
  homeDir = homedir(),
  probePath?: (targetPath: string) => FullDiskAccessPathProbeResult,
): Promise<MacosFullDiskAccessStatus> {
  if (probePath !== undefined) {
    return resolveFullDiskAccessStatus(homeDir, probePath);
  }

  return probeFullDiskAccessTargetsAsync(fullDiskAccessProbeTargets(homeDir));
}

export function resolveFullDiskAccessStatus(
  homeDir = homedir(),
  probePath?: (targetPath: string) => FullDiskAccessPathProbeResult,
): MacosFullDiskAccessStatus {
  const probeTargets = fullDiskAccessProbeTargets(homeDir);
  const probe = probePath ?? defaultProbePath;

  let sawDenied = false;

  for (const target of probeTargets) {
    const outcome = probe(target);

    if (outcome === "granted") {
      return "granted";
    }

    if (outcome === "denied") {
      sawDenied = true;
    }
  }

  return sawDenied ? "denied" : "unknown";
}

export function parseAncestorCommands(pid: number, psOutput: string) {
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

  const commands: { pid: number; command: string }[] = [];
  const visited = new Set<number>();
  let cursor = pid;

  while (Number.isInteger(cursor) && cursor > 1 && !visited.has(cursor)) {
    const row = rows.get(cursor);

    if (!row) {
      break;
    }

    commands.push({ pid: cursor, command: row.command });
    visited.add(cursor);
    cursor = row.ppid;
  }

  return commands;
}

export function loadedAppWasReplaced(
  output: string,
  installed: { dev: bigint; ino: bigint },
): boolean {
  for (const record of output.split(/^ftxt$/mu)) {
    if (!/^n.*\/Contents\/MacOS\/Omnyo$/mu.test(record)) continue;
    const device = /^D(0x[\da-f]+)$/imu.exec(record)?.[1];
    const inode = /^i(\d+)$/mu.exec(record)?.[1];

    if (device && inode)
      return (
        BigInt(device) !== installed.dev || BigInt(inode) !== installed.ino
      );
  }

  throw new Error("Could not identify the running Omnyo app.");
}

const MACOS_PERMISSIONS_CACHE_TTL_MS = 5 * 60_000;

const MACOS_PERMISSIONS_CACHE_MAX_ENTRIES = 64;

const APP_REPLACED_CACHE_MAX_ENTRIES = 64;

interface MacosPermissionsCacheEntry {
  expiresAt: number;
  value: MacosPermissionsStatus;
}

interface AppReplacedCacheEntry {
  dev: bigint;
  ino: bigint;
  mtimeMs: bigint;
  replaced: boolean;
}

const macosPermissionsCache = new Map<string, MacosPermissionsCacheEntry>();

const macosPermissionsInFlight = new Map<
  string,
  Promise<MacosPermissionsStatus>
>();

const appReplacedCache = new Map<string, AppReplacedCacheEntry>();

function setBoundedMapEntry<T>(
  map: Map<string, T>,
  key: string,
  value: T,
  maxEntries: number,
): void {
  map.delete(key);

  while (map.size >= maxEntries) {
    const oldest = map.keys().next();

    if (oldest.done) break;
    map.delete(oldest.value);
  }

  map.set(key, value);
}

export function resetMacosPermissionsCacheForTest(): void {
  macosPermissionsCache.clear();
  macosPermissionsInFlight.clear();
  appReplacedCache.clear();
}

export async function isMacosAppReplaced(
  pid: number,
  executable: string,
): Promise<boolean> {
  const installed = statSync(executable, { bigint: true });
  const cacheKey = `${pid}\0${executable}`;
  const cached = appReplacedCache.get(cacheKey);

  if (
    cached !== undefined &&
    cached.dev === installed.dev &&
    cached.ino === installed.ino &&
    cached.mtimeMs === installed.mtimeMs
  ) {
    return cached.replaced;
  }

  const { stdout } = await execAbsoluteFileWithQos(
    "/usr/sbin/lsof",
    ["-nP", "-a", "-p", String(pid), "-d", "txt", "-F", "Dfin"],
    { encoding: "utf8", timeout: 5000 },
  );

  const replaced = loadedAppWasReplaced(stdout, installed);
  setBoundedMapEntry(
    appReplacedCache,
    cacheKey,
    {
      dev: installed.dev,
      ino: installed.ino,
      mtimeMs: installed.mtimeMs,
      replaced,
    },
    APP_REPLACED_CACHE_MAX_ENTRIES,
  );

  return replaced;
}

function extractMatchingAppExecutable(command: string): string | null {
  const match =
    /(?:^|\s)[^\s/]*(\/(?:[^/\s]*\/)*Omnyo[^/\s]*\.app\/Contents\/MacOS\/Omnyo)(?=\s|$)/u.exec(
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

export function findMatchingLaunchAgent({
  homeDir,
  dataDir,
  readdir,
  readFile,
  canonicalPath,
  requireUnique = false,
}: {
  requireUnique?: boolean;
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

  let match: MatchedLaunchAgent | null = null;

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

    if (match) throw new Error("More than one login item owns this profile");
    match = {
      plistPath,
      label: parsed.unitName,
      programArguments: parsed.programArguments,
      standaloneWorker:
        parsed.environment.OMNYO_MACOS_APP_BUNDLE === standaloneBundle ||
        parsed.programArguments[0] === standaloneExecutable,
    };

    if (!requireUnique) return match;
  }

  return match;
}

export function resolveCandidateAppExecutable(env: NodeJS.ProcessEnv): string {
  const rawBundle = env.OMNYO_MACOS_APP_BUNDLE?.trim();
  const appBundleRoot = rawBundle || DEFAULT_MACOS_APP_BUNDLE;

  return appBundleRoot.endsWith("/Contents/MacOS/Omnyo")
    ? appBundleRoot
    : join(appBundleRoot, "Contents", "MacOS", "Omnyo");
}

function resolveOverallStatus({
  fullDiskAccessStatus,
  attributionStatus,
  plistUpdatedPendingRestart,
}: {
  fullDiskAccessStatus: MacosFullDiskAccessStatus;
  attributionStatus: MacosLaunchAgentAttributionStatus;
  plistUpdatedPendingRestart: boolean;
}): MacosPermissionsOverallStatus {
  if (
    plistUpdatedPendingRestart ||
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
  const nowDate = now();
  const checkedAt = nowDate.toISOString();

  if (resolvedPlatform !== "darwin") {
    return {
      platform: resolvedPlatform,
      checkedAt,
      overall: "notApplicable",
      fullDiskAccess: { status: "notApplicable" },
      screenRecording: { status: "notApplicable" },
      launchAgentAttribution: {
        status: "notApplicable",
        plistPath: null,
        label: null,
        currentProgram: null,
        appBundlePath: null,
        appBundleInstalled: false,
        plistUpdatedPendingRestart: false,
        canRepairInApp: false,
      },
    };
  }

  const homeDir = options.homeDir ?? homedir();
  const pid = options.pid ?? process.pid;

  const hasCustomProbes =
    options.probePath !== undefined ||
    options.probeScreenRecording !== undefined ||
    options.readPsOutput !== undefined ||
    options.isAppReplaced !== undefined ||
    options.readdir !== undefined ||
    options.readFile !== undefined ||
    options.canonicalPath !== undefined ||
    options.isExecutable !== undefined;

  const useCache = options.useCache ?? !hasCustomProbes;
  const nowMs = nowDate.getTime();
  const bundleEnv = env.OMNYO_MACOS_APP_BUNDLE?.trim() ?? "";

  const cacheKey = `${resolvedPlatform}\0${homeDir}\0${pid}\0${options.dataDir}\0${bundleEnv}`;

  if (useCache && !options.refresh) {
    const cached = macosPermissionsCache.get(cacheKey);

    if (cached !== undefined && nowMs < cached.expiresAt) {
      return cached.value;
    }

    const inFlight = macosPermissionsInFlight.get(cacheKey);

    if (inFlight !== undefined) {
      return inFlight;
    }
  }

  const runInspection = async (): Promise<MacosPermissionsStatus> => {
    const probePath = options.probePath ?? defaultProbePath;

    const probeScreenRecording =
      options.probeScreenRecording ?? (() => defaultProbeScreenRecording(env));

    const readPsOutput = options.readPsOutput ?? defaultReadPsOutput;
    const readdir = options.readdir ?? defaultReaddir;
    const readFile = options.readFile ?? defaultReadFile;
    const canonicalPath = options.canonicalPath ?? defaultCanonicalPath;
    const isExecutable = options.isExecutable ?? defaultIsExecutable;

    const [fullDiskAccessStatus, psOutput, screenRecordingStatus] =
      await Promise.all([
        options.probePath !== undefined
          ? resolveFullDiskAccessStatus(homeDir, probePath)
          : resolveFullDiskAccessStatusAsync(homeDir),
        readPsOutput(),
        probeScreenRecording(),
      ]);

    const ancestorCommands = parseAncestorCommands(pid, psOutput);

    const appAncestor = ancestorCommands.find(({ command }) =>
      OMNYO_APP_EXECUTABLE_PATTERN.test(command),
    );

    const matchingLaunchAgent = findMatchingLaunchAgent({
      homeDir,
      dataDir: options.dataDir,
      readdir,
      readFile,
      canonicalPath,
    });

    const candidateAppExecutable = matchingLaunchAgent?.standaloneWorker
      ? standaloneExecutable
      : resolveCandidateAppExecutable(env);

    const appBundleInstalled = isExecutable(candidateAppExecutable);
    const appBundlePath = appBundleInstalled ? candidateAppExecutable : null;

    let attributionStatus: MacosLaunchAgentAttributionStatus;
    let plistUpdatedPendingRestart = false;

    if (appAncestor) {
      attributionStatus = "appBundle";

      // INVARIANT: A successful disk probe cannot prove the loaded app is current.
      if (
        appBundlePath !== null &&
        matchingLaunchAgent?.programArguments[0] === appBundlePath &&
        appAncestor.command.startsWith(appBundlePath + " ")
      ) {
        plistUpdatedPendingRestart = await (
          options.isAppReplaced ?? isMacosAppReplaced
        )(appAncestor.pid, appBundlePath);
      }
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
      (appAncestor
        ? extractMatchingAppExecutable(appAncestor.command)
        : null) ??
      ancestorCommands[0]?.command.split(/\s+/u)[0] ??
      null;

    const canRepairInApp =
      (attributionStatus === "standaloneNode" || plistUpdatedPendingRestart) &&
      appBundleInstalled &&
      matchingLaunchAgent !== null;

    const overall = resolveOverallStatus({
      fullDiskAccessStatus,
      attributionStatus,
      plistUpdatedPendingRestart,
    });

    const status: MacosPermissionsStatus = {
      platform: resolvedPlatform,
      checkedAt,
      overall,
      fullDiskAccess: { status: fullDiskAccessStatus },
      screenRecording: { status: screenRecordingStatus },
      launchAgentAttribution: {
        status: attributionStatus,
        plistPath: matchingLaunchAgent?.plistPath ?? null,
        label: matchingLaunchAgent?.label ?? null,
        currentProgram,
        appBundlePath,
        appBundleInstalled,
        plistUpdatedPendingRestart,
        canRepairInApp,
      },
    };

    if (useCache) {
      setBoundedMapEntry(
        macosPermissionsCache,
        cacheKey,
        {
          expiresAt: now().getTime() + MACOS_PERMISSIONS_CACHE_TTL_MS,
          value: status,
        },
        MACOS_PERMISSIONS_CACHE_MAX_ENTRIES,
      );
    }

    return status;
  };

  if (!useCache) {
    return runInspection();
  }

  const inspection = runInspection();
  macosPermissionsInFlight.set(cacheKey, inspection);

  try {
    return await inspection;
  } finally {
    if (macosPermissionsInFlight.get(cacheKey) === inspection) {
      macosPermissionsInFlight.delete(cacheKey);
    }
  }
}
