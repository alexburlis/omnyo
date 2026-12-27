import {
  execPortableFile,
  isPathWithinDirectory,
  resolveExecutable,
} from "@omnyo/process-utils";
import { constants as fsConstants } from "node:fs";
import { access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import semverCompare from "semver/functions/compare.js";
import semverValid from "semver/functions/valid.js";
import { z } from "zod";
import type {
  ProviderHealth,
  ProviderHealthResult,
  ProviderInstallationAction,
  ProviderInstallationCommand,
  ProviderInstallationRunResult,
  ProviderInstallationSource,
  ProviderInstallationStatus,
  ProviderInstallationVerification,
} from "../provider-maintenance.js";

export { isPathWithinDirectory };

const CLI_PROBE_TIMEOUT_MS = 5_000;

const INSTALLATION_CHECK_TIMEOUT_MS = 15_000;

const UNSAFE_INSTALLER_URL_CHAR_PATTERN = /[\u0000-\u0020\u007f'"`$;|&<>\\]/u;

function assertSafeInstallerHttpsUrl(rawUrl: string): string {
  if (UNSAFE_INSTALLER_URL_CHAR_PATTERN.test(rawUrl)) {
    throw new Error(`Invalid installer URL: ${rawUrl}`);
  }

  let parsed: URL;

  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid installer URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "https:" || parsed.hostname.length === 0) {
    throw new Error(`Installer URL must use https: ${rawUrl}`);
  }

  return parsed.toString();
}

export interface ResolveExecutablePathOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  fallbackPaths?: readonly string[];
}

export function resolveManagedNpmPrefix(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const dataDir = env.OMNYO_DATA_DIR?.trim();

  return dataDir ? path.join(dataDir, "tools", "npm") : null;
}

export function resolveManagedToolsBinDirs(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const dataDir = env.OMNYO_DATA_DIR?.trim();

  if (!dataDir) return [];

  const npmPrefix = path.join(dataDir, "tools", "npm");

  return [
    path.join(dataDir, "tools", "bin"),
    platform === "win32" ? npmPrefix : path.join(npmPrefix, "bin"),
  ];
}

export function providerCliFallbackPaths(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (
    command.length === 0 ||
    path.isAbsolute(command) ||
    command.includes("/") ||
    command.includes("\\")
  ) {
    return [];
  }

  const baseName = command.replace(/\.(?:exe|cmd|bat)$/iu, "");

  const home =
    platform === "win32"
      ? env.USERPROFILE?.trim() || os.homedir()
      : env.HOME?.trim() || os.homedir();

  const candidates: string[] = [];

  const pushUnique = (candidate: string) => {
    if (!candidates.includes(candidate)) candidates.push(candidate);
  };

  if (platform === "win32") {
    const names = [
      command,
      `${baseName}.cmd`,
      `${baseName}.exe`,
      baseName,
    ].filter((name, index, list) => list.indexOf(name) === index);

    const dataDir = env.OMNYO_DATA_DIR?.trim();

    if (dataDir) {
      for (const name of names) {
        pushUnique(path.join(dataDir, "tools", "bin", name));
        pushUnique(path.join(dataDir, "tools", "npm", name));
      }
    }

    const npmPrefix = env.NPM_CONFIG_PREFIX?.trim();

    if (npmPrefix) {
      for (const name of names) {
        pushUnique(path.join(npmPrefix, name));
      }
    }

    for (const name of names) {
      pushUnique(path.join(home, ".local", "bin", name));
    }

    const appData =
      env.APPDATA?.trim() || path.join(home, "AppData", "Roaming");

    for (const name of names) {
      pushUnique(path.join(appData, "npm", name));
    }

    return candidates;
  }

  const dataDir = env.OMNYO_DATA_DIR?.trim();

  if (dataDir) {
    pushUnique(path.join(dataDir, "tools", "bin", baseName));
    pushUnique(path.join(dataDir, "tools", "npm", "bin", baseName));
  }

  const npmPrefix = env.NPM_CONFIG_PREFIX?.trim();

  if (npmPrefix) {
    pushUnique(path.join(npmPrefix, "bin", baseName));
  }

  pushUnique(path.join(home, ".local", "bin", baseName));
  pushUnique(path.join("/opt/homebrew/bin", baseName));
  pushUnique(path.join("/usr/local/bin", baseName));
  pushUnique(path.join(home, ".npm-global", "bin", baseName));
  pushUnique(path.join(home, ".volta", "bin", baseName));
  pushUnique(path.join(home, ".bun", "bin", baseName));

  return candidates;
}

export async function resolveExecutablePath(
  command: string,
  options?: ResolveExecutablePathOptions,
): Promise<string | null> {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const accessMode = platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK;

  if (path.isAbsolute(command)) {
    try {
      await access(command, accessMode);

      return command;
    } catch {
      return null;
    }
  }

  const resolved = resolveExecutable(command, {
    cwd: process.cwd(),
    env,
  });

  if (resolved !== undefined) {
    return resolved;
  }

  const fallbacks =
    options?.fallbackPaths ?? providerCliFallbackPaths(command, env, platform);

  for (const candidate of fallbacks) {
    try {
      await access(candidate, accessMode);

      return candidate;
    } catch {
      continue;
    }
  }

  return null;
}

export async function commandOutput(
  command: string,
  args: readonly string[],
  options?: { env?: NodeJS.ProcessEnv },
): Promise<string | null> {
  try {
    const { stdout, stderr } = await execPortableFile(command, [...args], {
      cwd: process.cwd(),
      env:
        options?.env === undefined
          ? process.env
          : { ...process.env, ...options.env },
      maxBuffer: 1024 * 1024,
      timeout: INSTALLATION_CHECK_TIMEOUT_MS,
    });

    return `${stdout}\n${stderr}`.trim();
  } catch {
    return null;
  }
}

export function versionFrom(value: string | null): string | null {
  const candidate = value?.match(/\bv?(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)/u)?.[1];

  return candidate !== undefined && semverValid(candidate) !== null
    ? candidate
    : null;
}

export async function readCliVersion(
  command: string,
  options?: { env?: NodeJS.ProcessEnv },
): Promise<string | null> {
  try {
    const { stdout, stderr } = await execPortableFile(command, ["--version"], {
      cwd: process.cwd(),
      env:
        options?.env === undefined
          ? process.env
          : { ...process.env, ...options.env },
      maxBuffer: 1024 * 1024,
      timeout: CLI_PROBE_TIMEOUT_MS,
    });

    return versionFrom(`${stdout}\n${stderr}`);
  } catch {
    return null;
  }
}

export function compareVersions(left: string, right: string): number {
  return semverCompare(left, right);
}

export function npmCommand(): string {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

export function formatCommand(
  command: string,
  args: readonly string[],
): string {
  return [command, ...args]
    .map((part) =>
      /^[A-Za-z0-9_./:@+-]+$/u.test(part)
        ? part
        : `'${part.replace(/'/gu, "'\\''")}'`,
    )
    .join(" ");
}

export function npmGlobalInstallCommand(
  npmPackage: string,
  options?: { prefix?: string | null },
): ProviderInstallationCommand {
  const command = npmCommand();
  const prefix = options?.prefix?.trim();

  const args = [
    "install",
    "-g",
    ...(prefix ? ["--prefix", prefix] : []),
    `${npmPackage}@latest`,
  ];

  return { command, args, displayCommand: formatCommand(command, args) };
}

export async function npmLatestVersion(
  npmPackage: string,
  options?: { env?: NodeJS.ProcessEnv },
): Promise<string | null> {
  return versionFrom(
    await commandOutput(
      npmCommand(),
      ["view", npmPackage, "version"],
      options?.env === undefined ? undefined : { env: options.env },
    ),
  );
}

export interface NpmGlobalPackageProbe {
  npmBin: string | null;
  npmGlobalPackageVersion: string | null;
}

export async function probeNpmGlobalPackage(
  npmPackage: string,
  options?: { env?: NodeJS.ProcessEnv; prefix?: string | null },
): Promise<NpmGlobalPackageProbe> {
  const npm = npmCommand();
  const explicitPrefix = options?.prefix?.trim() || null;

  const envOptions =
    options?.env === undefined ? undefined : { env: options.env };

  const probePrefix = async (
    targetPrefix: string | null,
  ): Promise<NpmGlobalPackageProbe> => {
    const [prefixOutput, listOutput] = await Promise.all([
      targetPrefix !== null
        ? Promise.resolve(targetPrefix)
        : commandOutput(npm, ["prefix", "-g"], envOptions),
      commandOutput(
        npm,
        [
          "list",
          "-g",
          ...(targetPrefix !== null ? ["--prefix", targetPrefix] : []),
          npmPackage,
          "--depth=0",
          "--json",
        ],
        envOptions,
      ),
    ]);

    const npmPrefix = firstLine(prefixOutput);

    return {
      npmBin:
        npmPrefix === null
          ? null
          : process.platform === "win32"
            ? npmPrefix
            : path.join(npmPrefix, "bin"),
      npmGlobalPackageVersion: npmGlobalPackageVersion(listOutput, npmPackage),
    };
  };

  const primary = await probePrefix(explicitPrefix);

  if (explicitPrefix === null || primary.npmGlobalPackageVersion !== null) {
    return primary;
  }

  const fallback = await probePrefix(null);

  return fallback.npmGlobalPackageVersion !== null ? fallback : primary;
}

export function firstOutputLine(value: string | null): string | null {
  return (
    value
      ?.split(/\r?\n/u)
      .map((line) => line.trim())
      .find(Boolean) ?? null
  );
}

const firstLine = firstOutputLine;

function npmGlobalPackageVersion(
  value: string | null,
  npmPackage: string,
): string | null {
  if (value === null) return null;

  try {
    const parsed = z
      .object({
        dependencies: z
          .record(z.string(), z.object({ version: z.string().min(1) }))
          .default({}),
      })
      .safeParse(JSON.parse(value));

    return parsed.success
      ? (parsed.data.dependencies[npmPackage]?.version ?? null)
      : null;
  } catch {
    return null;
  }
}

export function npmGlobalInstallSource(args: {
  installed: boolean;
  executablePath: string | null;
  npmBin: string | null;
}): ProviderInstallationSource {
  return !args.installed
    ? "notInstalled"
    : args.executablePath !== null &&
        args.npmBin !== null &&
        isPathWithinDirectory(
          path.resolve(args.npmBin),
          path.resolve(args.executablePath),
        )
      ? "npmGlobal"
      : "external";
}

export function installationVerification(
  status: Pick<ProviderInstallationStatus, "currentVersion" | "latestVersion">,
  action: "install" | "update",
): ProviderInstallationVerification {
  return action === "install"
    ? { kind: "installed" }
    : status.latestVersion !== null
      ? { kind: "version_at_least", version: status.latestVersion }
      : {
          kind: "version_changed",
          previousVersion: status.currentVersion ?? "unknown",
        };
}

export function downloadedInstallerCommand(
  url: string,
  options: { platform?: NodeJS.Platform; powershellUrl?: string } = {},
): ProviderInstallationCommand {
  const safeUrl = assertSafeInstallerHttpsUrl(url);

  if (
    (options.platform ?? process.platform) === "win32" &&
    options.powershellUrl !== undefined
  ) {
    const safePowershellUrl = assertSafeInstallerHttpsUrl(
      options.powershellUrl,
    );

    const quotedPowershellUrl = `'${safePowershellUrl.replaceAll("'", "''")}'`;
    const powershellScript = `irm ${quotedPowershellUrl} | iex`;

    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        powershellScript,
      ],
      displayCommand: powershellScript,
    };
  }

  const script = [
    'tmp=$(mktemp "${TMPDIR:-/tmp}/provider-installation.XXXXXX")',
    "trap 'rm -f \"$tmp\"' EXIT",
    'curl -fsSL -o "$tmp" -- "$1"',
    'bash "$tmp"',
  ].join(" && ");

  const displayCommand = [
    'tmp=$(mktemp "${TMPDIR:-/tmp}/provider-installation.XXXXXX")',
    "trap 'rm -f \"$tmp\"' EXIT",
    `curl -fsSL -o "$tmp" -- ${formatCommand(safeUrl, [])}`,
    'bash "$tmp"',
  ].join(" && ");

  return {
    command: "sh",
    args: ["-c", script, "_", safeUrl],
    displayCommand,
  };
}

export function clampPercent(value: number): number {
  return Math.min(
    100,
    Math.max(0, Math.round(Number.isFinite(value) ? value : 0)),
  );
}

export function buildHealthResult(
  health: Partial<ProviderHealth> & { status: ProviderHealth["status"] },
): ProviderHealthResult {
  return {
    supported: true,
    health: {
      statusMessage: null,
      accountEmail: null,
      planLabel: null,
      installedVersion: null,
      minimumSupportedVersion: null,
      canInstall: false,
      canUpdate: false,
      loginCommand: null,
      ...health,
    },
  };
}

export function buildInstallationStatus(args: {
  executableName: string;
  executablePath: string | null;
  installed: boolean;
  installSource: ProviderInstallationSource;
  currentVersion: string | null;
  latestVersion: string | null;
  minimumSupportedVersion: string | null;
  npmPackageName: string | null;
  npmGlobalPackageVersion: string | null;
  installAction: ProviderInstallationAction | null;
  needsUpdate: boolean;
  versionUnsupported: boolean;
}): ProviderInstallationStatus {
  return {
    executableName: args.executableName,
    executablePath: args.executablePath,
    installed: args.installed,
    installSource: args.installSource,
    currentVersion: args.currentVersion,
    latestVersion: args.latestVersion,
    minimumSupportedVersion: args.minimumSupportedVersion,
    npmPackageName: args.npmPackageName,
    npmGlobalPackageVersion: args.npmGlobalPackageVersion,
    installAction: args.installAction,
    needsUpdate: args.needsUpdate,
    versionUnsupported: args.versionUnsupported,
  };
}

export function isNewerVersionAvailable(
  latestVersion: string | null,
  currentVersion: string | null,
): boolean {
  return (
    currentVersion !== null &&
    latestVersion !== null &&
    compareVersions(latestVersion, currentVersion) > 0
  );
}

export function createInstallationAction(
  kind: "install" | "update" | null,
  command: string | null,
): ProviderInstallationAction | null {
  return kind === null || command === null
    ? null
    : {
        kind,
        label: kind === "install" ? "Install" : "Update",
        command,
      };
}

export function resolveInstallationRun(args: {
  providerLabel: string;
  action: "install" | "update";
  status: ProviderInstallationStatus;
  command: () => ProviderInstallationCommand | null;
  unavailableReason?: "not" | "no_longer";
  verification?: ProviderInstallationVerification;
}): ProviderInstallationRunResult {
  if (args.status.installAction?.kind !== args.action) {
    const qualifier = args.unavailableReason === "not" ? "not" : "no longer";

    return {
      available: false,
      message: `${args.providerLabel} ${args.action} is ${qualifier} available on this host.`,
    };
  }

  const command = args.command();

  if (command === null) {
    return {
      available: false,
      message: `${args.providerLabel} ${args.action} is not available on this host.`,
    };
  }

  return buildInstallationRun({
    action: args.action,
    status: args.status,
    command,
    ...(args.verification === undefined
      ? {}
      : { verification: args.verification }),
  });
}

export function buildInstallationRun(args: {
  action: "install" | "update";
  status: ProviderInstallationStatus;
  command: ProviderInstallationCommand;
  verification?: ProviderInstallationVerification;
}): ProviderInstallationRunResult {
  return {
    available: true,
    command: args.command,
    verification:
      args.verification ?? installationVerification(args.status, args.action),
  };
}
