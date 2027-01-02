import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import { userInfo } from "node:os";
import {
  basename,
  delimiter,
  isAbsolute,
  join,
  resolve,
  win32,
} from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentRuntimeOptions } from "@omnyo/agent-runtime";
import { assignIfDefined } from "@omnyo/config/objects";
import { resolveWorkloadQosLaunchForAbsolutePath } from "@omnyo/process-utils";

interface ResolveLocalOmnyoExecutablePathOptions {
  cliExecutablePath?: string;
  cliRuntimePath?: string;
}

export const PRESERVED_SHELL_ENV_KEYS = [
  "NPM_CONFIG_PREFIX",
  "NVM_DIR",
  "FNM_DIR",
  "VOLTA_HOME",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "CARGO_HOME",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
] as const;

const PRESERVED_SHELL_ENV_KEY_SET: ReadonlySet<string> = new Set(
  PRESERVED_SHELL_ENV_KEYS,
);

interface PrepareRuntimeShellEnvOptions {
  cliExecutableDirectory: string;
  cliExecutablePath?: string;
  dataDir?: string;
  hostDaemonPort?: number;
  serverUrl: string;
  inheritedPath?: string;
  inheritedShellVars?: NodeJS.ProcessEnv;
  powershellExecutionPolicy?: string | null;
}

interface ResolveUserShellPathOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  spawnUserShellEnv?: SpawnUserShellEnv;
  accountShell?: string | null;
  timeoutMs?: number;
}

interface ResolvePowerShellExecutionPolicyOptions extends ResolveUserShellPathOptions {
  readTextFile?: (filePath: string) => Promise<string | null>;
}

export interface SpawnUserShellEnvArgs {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

export interface UserShellEnvSpawnResult {
  error?: Error;
  signal: NodeJS.Signals | null;
  status: number | null;
  stderr: string;
  stdout: string;
}

export type SpawnUserShellEnv = (
  args: SpawnUserShellEnvArgs,
) => Promise<UserShellEnvSpawnResult>;

const SHELL_ENV_START_MARKER = "__OMNYO_SHELL_ENV_START__";

const SHELL_ENV_END_MARKER = "__OMNYO_SHELL_ENV_END__";

const SHELL_ENV_COMMAND = [
  `printf '%s\\n' ${SHELL_ENV_START_MARKER}`,
  "/usr/bin/env",
  `printf '%s\\n' ${SHELL_ENV_END_MARKER}`,
].join("; ");

const USER_SHELL_ENV_TIMEOUT_MS = 10_000;

const POWERSHELL_EXECUTION_POLICY_VARIABLE = "PSExecutionPolicyPreference";

const WINDOWS_MACHINE_ENVIRONMENT_KEY =
  "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment";

const WINDOWS_USER_ENVIRONMENT_KEY = "HKCU\\Environment";

const WINDOWS_REGISTRY_VALUE_PATTERN = /^ {4}(.+?) {4}REG_[A-Z_]+ {4}(.*)$/gmu;

const WINDOWS_POWERSHELL_POLICY_KEYS = [
  "HKCU\\Software\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell",
  "HKLM\\SOFTWARE\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell",
];

const POWERSHELL_CONFIG_FILE_NAME = "powershell.config.json";

const POWERSHELL_CONFIG_POLICY_PATTERN = /ExecutionPolicy"\s*:/u;

const DEFAULT_POWERSHELL_EXECUTION_POLICY = "RemoteSigned";

const WINDOWS_ENVIRONMENT_REFERENCE_PATTERN = /%([^%;\\/]+)%/gu;

const USER_SHELL_ENV_FORCE_KILL_AFTER_MS = 1_000;

function getDefaultCliExecutablePath(): string {
  return fileURLToPath(new URL("../../cli/bin/omnyo", import.meta.url));
}

function getDefaultCliRuntimePath(): string {
  return fileURLToPath(new URL("../../cli/dist/index.js", import.meta.url));
}

function getErrorCode(error: unknown): string | undefined {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }

  return undefined;
}

async function resolveCliEntryPath(cliExecutablePath: string): Promise<string> {
  const cliEntryPath = resolve(cliExecutablePath);

  try {
    const stats = await fs.stat(cliEntryPath);

    if (!stats.isFile()) {
      throw new Error(
        `Resolved Omnyo CLI entry is not a file: ${cliEntryPath}`,
      );
    }

    if (process.platform !== "win32") {
      try {
        await fs.access(cliEntryPath, fsConstants.X_OK);
      } catch (error) {
        if (getErrorCode(error) === "EACCES") {
          throw new Error(
            `Resolved Omnyo CLI entry is not executable: ${cliEntryPath}. Build @omnyo/cli before starting the host daemon.`,
          );
        }

        throw error;
      }
    }
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") {
      throw new Error(
        `Missing built Omnyo CLI entry at ${cliEntryPath}. Build @omnyo/cli before starting the host daemon.`,
      );
    }

    throw error;
  }

  return cliEntryPath;
}

async function requireCliRuntimePath(cliRuntimePath: string): Promise<void> {
  const resolvedCliRuntimePath = resolve(cliRuntimePath);

  try {
    const stats = await fs.stat(resolvedCliRuntimePath);

    if (!stats.isFile()) {
      throw new Error(
        `Resolved Omnyo CLI runtime is not a file: ${resolvedCliRuntimePath}`,
      );
    }
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") {
      throw new Error(
        `Missing built Omnyo CLI runtime at ${resolvedCliRuntimePath}. Build @omnyo/cli before starting the host daemon.`,
      );
    }

    throw error;
  }
}

function prependPathEntries(
  prefixEntries: readonly string[],
  inheritedPath?: string,
): string {
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const rawEntry of [
    ...prefixEntries,
    ...(inheritedPath ? inheritedPath.split(delimiter) : []),
  ]) {
    const entry = rawEntry.trim();

    if (entry.length === 0 || seen.has(entry)) continue;
    seen.add(entry);
    ordered.push(entry);
  }

  return ordered.join(delimiter);
}

function defaultSpawnUserShellEnv(
  args: SpawnUserShellEnvArgs,
): Promise<UserShellEnvSpawnResult> {
  return new Promise<UserShellEnvSpawnResult>((resolveSpawn) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let forceKillTimeout: ReturnType<typeof setTimeout> | undefined;
    let child: ReturnType<typeof spawn>;

    function clearTimeouts(args?: { keepForceKillTimeout?: boolean }): void {
      if (timeout) {
        clearTimeout(timeout);
        timeout = undefined;
      }

      if (!args?.keepForceKillTimeout && forceKillTimeout) {
        clearTimeout(forceKillTimeout);
        forceKillTimeout = undefined;
      }
    }

    function settle(
      result: UserShellEnvSpawnResult,
      args?: { keepForceKillTimeout?: boolean },
    ): void {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeouts(args);
      resolveSpawn(result);
    }

    function forceKillChildAfterDelay(): void {
      if (forceKillTimeout) {
        return;
      }

      forceKillTimeout = setTimeout(() => {
        child.kill("SIGKILL");
      }, USER_SHELL_ENV_FORCE_KILL_AFTER_MS);
      forceKillTimeout.unref();
    }

    function terminateChild(): void {
      child.kill("SIGTERM");
      forceKillChildAfterDelay();
    }

    try {
      const launch = resolveWorkloadQosLaunchForAbsolutePath({
        command: args.command,
        args: args.args,
      });

      child = spawn(launch.command, launch.args, {
        detached: process.platform !== "win32",
        env: args.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      settle({
        error: error instanceof Error ? error : new Error(String(error)),
        signal: null,
        status: null,
        stderr,
        stdout,
      });

      return;
    }

    timeout = setTimeout(() => {
      terminateChild();
      settle(
        {
          error: new Error(
            `Shell env probe timed out after ${args.timeoutMs}ms`,
          ),
          signal: "SIGTERM",
          status: null,
          stderr,
          stdout,
        },
        { keepForceKillTimeout: true },
      );
    }, args.timeoutMs);
    timeout.unref();

    if (!child.stdout || !child.stderr) {
      terminateChild();
      settle(
        {
          error: new Error("Shell env probe did not attach stdout and stderr"),
          signal: null,
          status: null,
          stderr,
          stdout,
        },
        { keepForceKillTimeout: true },
      );

      return;
    }

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      if (settled) {
        clearTimeouts();

        return;
      }

      settle({
        error,
        signal: null,
        status: null,
        stderr,
        stdout,
      });
    });
    child.on("close", (status, signal) => {
      if (settled) {
        clearTimeouts();

        return;
      }

      settle({
        signal,
        status,
        stderr,
        stdout,
      });
    });
  });
}

function readAccountShell(): string | null {
  try {
    return userInfo().shell;
  } catch (error) {
    if (getErrorCode(error) !== "ERR_SYSTEM_ERROR") throw error;

    return null;
  }
}

function resolveUserShellCommand(
  platform: NodeJS.Platform,
  accountShell: string | null,
): string | null {
  const configuredShell = accountShell?.trim();

  if (configuredShell) {
    return isAbsolute(configuredShell) ? configuredShell : null;
  }

  return platform === "darwin" ? "/bin/zsh" : "/bin/sh";
}

function userShellEnvArgSets(shell: string): string[][] {
  const shellName = basename(shell);

  if (shellName === "sh" || shellName === "dash") {
    return [["-lc", SHELL_ENV_COMMAND]];
  }

  return [
    ["-ilc", SHELL_ENV_COMMAND],
    ["-lc", SHELL_ENV_COMMAND],
  ];
}

export interface ParsedUserShellEnv {
  path: string | null;
  vars: Record<string, string>;
}

export function parseUserShellEnv(stdout: string): ParsedUserShellEnv {
  const lines = stdout.split(/\r?\n/u);

  const startIndex = lines.findIndex(
    (line) => line.trim() === SHELL_ENV_START_MARKER,
  );

  if (startIndex === -1) {
    return { path: null, vars: {} };
  }

  const endIndex = lines.findIndex(
    (line, index) => index > startIndex && line.trim() === SHELL_ENV_END_MARKER,
  );

  if (endIndex === -1) {
    return { path: null, vars: {} };
  }

  let pathValue: string | null = null;
  const vars: Record<string, string> = {};

  for (const line of lines.slice(startIndex + 1, endIndex)) {
    const separator = line.indexOf("=");

    if (separator <= 0) continue;
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1).trim();

    if (value.length === 0) continue;

    if (key === "PATH") {
      pathValue = value;
    } else if (PRESERVED_SHELL_ENV_KEY_SET.has(key)) {
      vars[key] = value;
    }
  }

  return { path: pathValue, vars };
}

function windowsEnvironmentValue(
  env: NodeJS.ProcessEnv,
  name: string,
): string | undefined {
  const key = Object.keys(env).find(
    (candidate) => candidate.toUpperCase() === name.toUpperCase(),
  );

  return key === undefined ? undefined : env[key];
}

function expandWindowsEnvironmentReferences(
  value: string,
  env: NodeJS.ProcessEnv,
): string {
  return value.replace(
    WINDOWS_ENVIRONMENT_REFERENCE_PATTERN,
    (reference, name: string) =>
      windowsEnvironmentValue(env, name) ?? reference,
  );
}

function splitWindowsPath(
  value: string | undefined,
  env: NodeJS.ProcessEnv,
): string[] {
  return (value ?? "")
    .split(";")
    .map((entry) => expandWindowsEnvironmentReferences(entry.trim(), env))
    .filter((entry) => entry.length > 0);
}

const WINDOWS_ROOTS = Array.from(
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  (drive) => drive + ":\\Windows",
);

function windowsRegistryCommand(env: NodeJS.ProcessEnv): string | null {
  const configured =
    windowsEnvironmentValue(env, "SystemRoot") ?? "C:\\Windows";

  const root = WINDOWS_ROOTS.find(
    (path) => path.toLowerCase() === configured.toLowerCase(),
  );

  return root === undefined ? null : win32.join(root, "System32", "reg.exe");
}

async function readWindowsRegistryEnvironment(
  options: ResolveUserShellPathOptions,
  env: NodeJS.ProcessEnv,
  key: string,
): Promise<Map<string, string> | null> {
  const command = windowsRegistryCommand(env);

  if (command === null) return null;

  const spawnUserShellEnv =
    options.spawnUserShellEnv ?? defaultSpawnUserShellEnv;

  const result = await spawnUserShellEnv({
    command,
    args: ["query", key],
    env,
    timeoutMs: options.timeoutMs ?? USER_SHELL_ENV_TIMEOUT_MS,
  });

  if (
    result.error !== undefined ||
    result.signal !== null ||
    result.status !== 0
  ) {
    return null;
  }

  const values = new Map<string, string>();

  for (const match of result.stdout.matchAll(WINDOWS_REGISTRY_VALUE_PATTERN)) {
    const name = match[1]?.trim();

    if (name !== undefined && name.length > 0) {
      values.set(name, (match[2] ?? "").trim());
    }
  }

  return values;
}

function takeWindowsRegistryPath(values: Map<string, string>): string {
  for (const [name, value] of values) {
    if (name.toUpperCase() === "PATH") {
      values.delete(name);

      return value;
    }
  }

  return "";
}

async function resolveWindowsRegistryPath(
  options: ResolveUserShellPathOptions,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const machineValues = await readWindowsRegistryEnvironment(
    options,
    env,
    WINDOWS_MACHINE_ENVIRONMENT_KEY,
  );

  if (machineValues === null) {
    return null;
  }

  const userValues =
    (await readWindowsRegistryEnvironment(
      options,
      env,
      WINDOWS_USER_ENVIRONMENT_KEY,
    )) ?? new Map<string, string>();

  const machinePath = takeWindowsRegistryPath(machineValues);
  const userPath = takeWindowsRegistryPath(userValues);
  const refreshedEnv: NodeJS.ProcessEnv = { ...env };

  for (const [name, value] of [...machineValues, ...userValues]) {
    const existingName = Object.keys(refreshedEnv).find(
      (candidate) => candidate.toUpperCase() === name.toUpperCase(),
    );

    refreshedEnv[existingName ?? name] = expandWindowsEnvironmentReferences(
      value,
      refreshedEnv,
    );
  }

  const seen = new Set<string>();
  const entries: string[] = [];

  for (const entry of [
    ...splitWindowsPath(machinePath, refreshedEnv),
    ...splitWindowsPath(userPath, refreshedEnv),
    ...splitWindowsPath(windowsEnvironmentValue(env, "PATH"), env),
  ]) {
    const key = entry.replace(/[\\/]+$/u, "").toLowerCase();

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    entries.push(entry);
  }

  return entries.length === 0 ? null : entries.join(";");
}

async function readOptionalTextFile(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

function powershellConfigPaths(env: NodeJS.ProcessEnv): string[] {
  const paths: string[] = [];
  const userProfile = windowsEnvironmentValue(env, "USERPROFILE");

  if (userProfile !== undefined && userProfile.length > 0) {
    paths.push(
      win32.join(
        userProfile,
        "Documents",
        "PowerShell",
        POWERSHELL_CONFIG_FILE_NAME,
      ),
    );
  }

  for (const directory of (windowsEnvironmentValue(env, "PATH") ?? "").split(
    ";",
  )) {
    if (/[\\/]PowerShell[\\/]\d+[^\\/]*[\\/]?$/iu.test(directory.trim())) {
      paths.push(win32.join(directory.trim(), POWERSHELL_CONFIG_FILE_NAME));
    }
  }

  return paths;
}

export async function resolvePowerShellExecutionPolicyDefault(
  options: ResolvePowerShellExecutionPolicyOptions = {},
): Promise<string | null> {
  const env = options.env ?? process.env;

  if ((options.platform ?? process.platform) !== "win32") {
    return null;
  }

  if (
    windowsEnvironmentValue(env, POWERSHELL_EXECUTION_POLICY_VARIABLE) !==
    undefined
  ) {
    return null;
  }

  const command = windowsRegistryCommand(env);

  if (command === null) return null;

  const spawnUserShellEnv =
    options.spawnUserShellEnv ?? defaultSpawnUserShellEnv;

  for (const key of WINDOWS_POWERSHELL_POLICY_KEYS) {
    const result = await spawnUserShellEnv({
      command,
      args: ["query", key, "/v", "ExecutionPolicy"],
      env,
      timeoutMs: options.timeoutMs ?? USER_SHELL_ENV_TIMEOUT_MS,
    });

    if (result.error !== undefined || result.signal !== null) {
      return null;
    }

    if (result.status === 0) {
      return null;
    }
  }

  const readTextFile = options.readTextFile ?? readOptionalTextFile;

  for (const configPath of powershellConfigPaths(env)) {
    const config = await readTextFile(configPath);

    if (config !== null && POWERSHELL_CONFIG_POLICY_PATTERN.test(config)) {
      return null;
    }
  }

  return DEFAULT_POWERSHELL_EXECUTION_POLICY;
}

interface ShellProbe {
  env: ParsedUserShellEnv;
  loginOnly: boolean;
}

async function resolveUserShellEnvWithPrevious(
  options: ResolveUserShellPathOptions,
  previous: ShellProbe,
): Promise<ShellProbe> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;

  if (platform === "win32") {
    const path =
      (await resolveWindowsRegistryPath(options, env)) ?? previous.env.path;

    return { env: { path, vars: { ...previous.env.vars } }, loginOnly: false };
  }

  const accountShell =
    options.accountShell === undefined
      ? readAccountShell()
      : options.accountShell;

  const shell = resolveUserShellCommand(platform, accountShell);

  if (!shell) {
    return previous;
  }

  const spawnUserShellEnv =
    options.spawnUserShellEnv ?? defaultSpawnUserShellEnv;

  const shellArgSets = userShellEnvArgSets(shell);

  const probes = previous.loginOnly ? shellArgSets.slice(-1) : shellArgSets;

  for (const shellArgs of probes) {
    const result = await spawnUserShellEnv({
      command: shell,
      args: shellArgs,
      env,
      timeoutMs: options.timeoutMs ?? USER_SHELL_ENV_TIMEOUT_MS,
    });

    if (
      result.error !== undefined ||
      result.signal !== null ||
      result.status !== 0
    ) {
      if (previous.env.path !== null) return previous;

      continue;
    }

    const parsed = parseUserShellEnv(result.stdout);

    if (parsed.path !== null) {
      return { env: parsed, loginOnly: shellArgs[0] === "-lc" };
    }

    if (previous.env.path !== null) return previous;
  }

  return previous;
}

export function createUserShellEnvResolver(
  options: ResolveUserShellPathOptions = {},
): () => Promise<ParsedUserShellEnv> {
  let previous: ShellProbe = {
    env: { path: null, vars: {} },
    loginOnly: false,
  };

  return async () => {
    const resolved = await resolveUserShellEnvWithPrevious(options, previous);

    if (resolved.env.path !== null) previous = resolved;

    return resolved.env;
  };
}

export function createUserShellPathResolver(
  options: ResolveUserShellPathOptions = {},
): () => Promise<string | null> {
  const resolveEnv = createUserShellEnvResolver(options);

  return async () => (await resolveEnv()).path;
}

export async function resolveLocalOmnyoExecutablePath(
  options: ResolveLocalOmnyoExecutablePathOptions = {},
): Promise<string> {
  const resolvedCliExecutablePath =
    options.cliExecutablePath ?? getDefaultCliExecutablePath();

  const cliEntryPath = await resolveCliEntryPath(resolvedCliExecutablePath);

  const cliRuntimePath =
    options.cliRuntimePath ??
    (options.cliExecutablePath === undefined
      ? getDefaultCliRuntimePath()
      : undefined);

  if (cliRuntimePath !== undefined) {
    await requireCliRuntimePath(cliRuntimePath);
  }

  return cliEntryPath;
}

export function resolveOmnyoExecutablePathInDirectory(
  omnyoExecutableDirectory: string,
): string {
  return resolve(omnyoExecutableDirectory, "omnyo");
}

export function prepareRuntimeShellEnv(
  options: PrepareRuntimeShellEnvOptions,
): NonNullable<AgentRuntimeOptions["shellEnv"]> {
  const omnyoExecutablePath =
    options.cliExecutablePath ??
    resolveOmnyoExecutablePathInDirectory(options.cliExecutableDirectory);

  const managedToolBins = options.dataDir
    ? [
        join(options.dataDir, "tools", "bin"),
        process.platform === "win32"
          ? join(options.dataDir, "tools", "npm")
          : join(options.dataDir, "tools", "npm", "bin"),
      ]
    : [];

  const shellEnv: NonNullable<AgentRuntimeOptions["shellEnv"]> = {
    PATH: prependPathEntries(
      [options.cliExecutableDirectory, ...managedToolBins],
      options.inheritedPath ?? process.env.PATH,
    ),
    OMNYO_CLI: omnyoExecutablePath,
    OMNYO_SERVER_URL: options.serverUrl,
  };

  if (options.inheritedShellVars !== undefined) {
    for (const key of PRESERVED_SHELL_ENV_KEYS) {
      const value = options.inheritedShellVars[key];

      if (typeof value === "string" && value.length > 0) {
        shellEnv[key] = value;
      }
    }
  }

  assignIfDefined({
    key: "OMNYO_DATA_DIR",
    target: shellEnv,
    value: options.dataDir,
  });

  assignIfDefined({
    key: "OMNYO_HOST_DAEMON_PORT",
    target: shellEnv,
    value:
      options.hostDaemonPort === undefined
        ? undefined
        : String(options.hostDaemonPort),
  });

  if (
    options.powershellExecutionPolicy !== undefined &&
    options.powershellExecutionPolicy !== null
  ) {
    shellEnv[POWERSHELL_EXECUTION_POLICY_VARIABLE] =
      options.powershellExecutionPolicy;
  }

  return shellEnv;
}
