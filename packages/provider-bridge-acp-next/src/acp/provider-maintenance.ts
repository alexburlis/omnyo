import {
  nativeAntigravity,
  inspectAntigravityApprovals,
} from "./antigravity-approvals.js";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import type {
  ProviderHealthResult,
  ProviderInstallationRunResult,
  ProviderInstallationStatus,
  ProviderUsage,
  ProviderUsageResult,
  ProviderUsageWindow,
} from "@omnyo/provider-bridge-protocol";
import {
  buildHealthResult,
  buildInstallationStatus,
  clampPercent,
  createInstallationAction,
  downloadedInstallerCommand,
  readCliVersion,
  resolveExecutablePath,
  resolveInstallationRun,
} from "@omnyo/provider-bridge-protocol/bridge-kit";
import { z } from "zod";
import {
  ANTIGRAVITY_MINIMUM_SUPPORTED_VERSION,
  antigravityUnsupportedVersionMessage,
  isAntigravityVersionSupported,
  parseAntigravityVersion,
} from "../antigravity-catalog.js";
import {
  antigravityLoginStatus,
  readAntigravityUsage,
} from "./antigravity-usage.js";
import { readOpenCodeGoUsage } from "./opencode-usage.js";
import { antigravityLaunchBlock } from "./antigravity-context.js";

const execFileAsync = promisify(execFile);

const USAGE_FETCH_TIMEOUT_MS = 15_000;

const CURSOR_DASHBOARD_URL =
  "https://api2.cursor.sh/aiserver.v1.DashboardService";

const CURSOR_KEYCHAIN_ACCOUNT = "cursor-user";

const CURSOR_ACCESS_TOKEN_SERVICE = "cursor-access-token";

const CURSOR_INSTALL_SCRIPT_URL = "https://cursor.com/install";

const CURSOR_POWERSHELL_INSTALL_SCRIPT_URL =
  "https://cursor.com/install?win32=true";

function cursorAuthFilePath(): string {
  if (process.platform === "win32") {
    const appData =
      process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");

    return path.join(appData, "Cursor", "auth.json");
  }

  if (process.platform === "darwin") {
    return path.join(os.homedir(), ".cursor", "auth.json");
  }

  const configHome =
    process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config");

  return path.join(configHome, "cursor", "auth.json");
}

async function readKeychainAccessToken(): Promise<string | null> {
  if (process.platform !== "darwin") return null;

  try {
    const { stdout } = await execFileAsync(
      "security",
      [
        "find-generic-password",
        "-s",
        CURSOR_ACCESS_TOKEN_SERVICE,
        "-a",
        CURSOR_KEYCHAIN_ACCOUNT,
        "-w",
      ],
      { timeout: 10_000 },
    );

    return stdout.trim() || null;
  } catch {
    return null;
  }
}

const cursorFileCredentialsSchema = z.object({
  accessToken: z.string().min(1).nullish(),
});

async function readAccessToken(): Promise<string | null> {
  const keychain = await readKeychainAccessToken();

  if (keychain) return keychain;

  try {
    const parsed = cursorFileCredentialsSchema.safeParse(
      JSON.parse(await fs.readFile(cursorAuthFilePath(), "utf8")),
    );

    return parsed.success ? (parsed.data.accessToken ?? null) : null;
  } catch {
    return null;
  }
}

function cursorStateDatabasePath(): string {
  if (process.platform === "win32") {
    const appData =
      process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");

    return path.join(appData, "Cursor", "User", "globalStorage", "state.vscdb");
  }

  if (process.platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "Cursor",
      "User",
      "globalStorage",
      "state.vscdb",
    );
  }

  const configHome =
    process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config");

  return path.join(
    configHome,
    "Cursor",
    "User",
    "globalStorage",
    "state.vscdb",
  );
}

function readAccountEmail(): string | null {
  const databasePath = cursorStateDatabasePath();

  if (!existsSync(databasePath)) return null;
  let database: DatabaseSync | null = null;

  try {
    database = new DatabaseSync(databasePath);
    database.exec("PRAGMA query_only = true");

    const row = database
      .prepare("SELECT value FROM ItemTable WHERE key = ?")
      .get("cursorAuth/cachedEmail");

    const parsed = z.object({ value: z.string().email() }).safeParse(row);

    return parsed.success ? parsed.data.value : null;
  } catch {
    return null;
  } finally {
    database?.close();
  }
}

export interface AcpMaintenanceDialect {
  loginCommand: string;
  installer(): { command: string; args: string[]; displayCommand: string };
  readAccount(): Promise<{ email: string | null } | null>;
  readUsage(): Promise<ProviderUsageResult>;
}

function installerFor(args: {
  command: string | null;
  dialectId?: string;
  maintenance: AcpMaintenanceDialect | undefined;
}) {
  if (nativeAntigravity(args))
    return downloadedInstallerCommand(
      "https://antigravity.google/cli/install.sh",
      { powershellUrl: "https://antigravity.google/cli/install.ps1" },
    );

  return args.maintenance?.installer() ?? null;
}

function healthResult(args: {
  maintenance: AcpMaintenanceDialect | undefined;
  status:
    | "ready"
    | "not_installed"
    | "unauthenticated"
    | "unsupported_version"
    | "unknown";
  accountEmail?: string | null;
  installedVersion?: string | null;
  minimumSupportedVersion?: string | null;
  statusMessage?: string | null;
}): ProviderHealthResult {
  const maintained = args.maintenance !== undefined;

  return buildHealthResult({
    status: args.status,
    statusMessage: args.statusMessage ?? null,
    accountEmail: args.accountEmail ?? null,
    installedVersion: args.installedVersion ?? null,
    minimumSupportedVersion: args.minimumSupportedVersion ?? null,
    canInstall: maintained,
    canUpdate: maintained && args.status !== "not_installed",
    loginCommand: args.maintenance?.loginCommand ?? null,
  });
}

async function resolveAcpCommandPath(
  command: string | null,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  if (command === null) return null;

  return resolveExecutablePath(command, { env });
}

export async function getAcpProviderHealth(args: {
  providerId?: string;
  maintenance: AcpMaintenanceDialect | undefined;
  command: string | null;
  dialectId?: string;
  env?: NodeJS.ProcessEnv;
  checkAuthStatus?: (args: {
    command: string;
    env: NodeJS.ProcessEnv;
    version: string | null;
  }) => Promise<"ready" | "unauthenticated" | "unknown" | null>;
}): Promise<ProviderHealthResult> {
  const maintenance = args.maintenance;

  if (args.command === null) {
    return healthResult({
      maintenance,
      status: "unknown",
      statusMessage: "The ACP provider has no launch command.",
    });
  }

  const resolvedCommand = await resolveAcpCommandPath(args.command, args.env);

  const block = await antigravityLaunchBlock(
    args.command,
    args.dialectId,
    args.providerId,
  );

  if (block) {
    return buildHealthResult({
      status: resolvedCommand === null ? "not_installed" : "unknown",
      statusMessage: block,
    });
  }

  if (resolvedCommand === null) {
    const result = healthResult({
      maintenance,
      status: "not_installed",
      minimumSupportedVersion:
        args.dialectId === "antigravity"
          ? ANTIGRAVITY_MINIMUM_SUPPORTED_VERSION
          : null,
    });

    if (args.dialectId === "antigravity" && result.supported) {
      return {
        supported: true,
        health: {
          ...result.health,
          canInstall: nativeAntigravity(args),
          loginCommand: "agy acp --login",
        },
      };
    }

    return result;
  }

  const version = await readCliVersion(resolvedCommand);

  if (maintenance === undefined) {
    const isAntigravity = args.dialectId === "antigravity";

    const versionUnsupported =
      isAntigravity &&
      version !== null &&
      parseAntigravityVersion(version) !== null &&
      !isAntigravityVersionSupported(version);

    if (isAntigravity) {
      const result = healthResult({
        maintenance,
        status: versionUnsupported ? "unsupported_version" : "ready",
        installedVersion: version,
        minimumSupportedVersion: ANTIGRAVITY_MINIMUM_SUPPORTED_VERSION,
        statusMessage: versionUnsupported
          ? antigravityUnsupportedVersionMessage(version)
          : null,
      });

      if (result.supported) {
        const [status, permissionNotice] =
          versionUnsupported || !nativeAntigravity(args)
            ? [null, null]
            : await Promise.all([
                antigravityLoginStatus(
                  resolvedCommand,
                  args.env ?? process.env,
                  version,
                ),
                inspectAntigravityApprovals(),
              ]);

        return {
          supported: true,
          health: {
            ...result.health,
            status: status ?? result.health.status,
            ...(status === "ready" ? { signedIn: true } : {}),
            statusMessage:
              status && status !== "ready"
                ? result.health.statusMessage
                : (result.health.statusMessage ?? permissionNotice),
            loginCommand: "agy acp --login",
          },
        };
      }

      return result;
    }

    if (args.checkAuthStatus !== undefined) {
      try {
        const authStatus = await args.checkAuthStatus({
          command: resolvedCommand,
          env: args.env ?? process.env,
          version,
        });

        if (authStatus !== null) {
          return healthResult({
            maintenance,
            status: authStatus,
            installedVersion: version,
            statusMessage:
              authStatus === "unauthenticated"
                ? "Sign in is required for this ACP provider."
                : null,
          });
        }
      } catch (error) {
        return healthResult({
          maintenance,
          status: "unknown",
          installedVersion: version,
          statusMessage: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return healthResult({
      maintenance,
      status: "unknown",
      installedVersion: version,
      statusMessage:
        "Provider binary is installed, but authentication status cannot be verified for this ACP provider.",
    });
  }

  try {
    const account = await maintenance.readAccount();

    return healthResult({
      maintenance,
      status: account === null ? "unauthenticated" : "ready",
      accountEmail: account?.email ?? null,
      installedVersion: version,
    });
  } catch (error) {
    return healthResult({
      maintenance,
      status: "unknown",
      installedVersion: version,
      statusMessage: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function getAcpProviderInstallationStatus(args: {
  providerId?: string;
  maintenance: AcpMaintenanceDialect | undefined;
  command: string | null;
  dialectId?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<ProviderInstallationStatus> {
  const executableName = args.command ?? "";

  const resolvedExecutable = await resolveAcpCommandPath(
    args.command,
    args.env,
  );

  const installed = resolvedExecutable !== null;

  const block = await antigravityLaunchBlock(
    args.command,
    args.dialectId,
    args.providerId,
  );

  const currentVersion =
    !block && resolvedExecutable !== null
      ? await readCliVersion(resolvedExecutable)
      : null;

  const isAntigravity = args.dialectId === "antigravity";

  const minimumSupportedVersion = isAntigravity
    ? ANTIGRAVITY_MINIMUM_SUPPORTED_VERSION
    : null;

  const versionUnsupported =
    isAntigravity &&
    installed &&
    currentVersion !== null &&
    parseAntigravityVersion(currentVersion) !== null &&
    !isAntigravityVersionSupported(currentVersion);

  const actionKind = !installed
    ? "install"
    : versionUnsupported
      ? "update"
      : null;

  const installer = block || actionKind === null ? null : installerFor(args);

  return buildInstallationStatus({
    executableName,
    executablePath: resolvedExecutable,
    installed,
    installSource: installed ? "external" : "notInstalled",
    currentVersion,
    latestVersion: null,
    minimumSupportedVersion,
    npmPackageName: null,
    npmGlobalPackageVersion: null,
    installAction:
      actionKind !== null && installer !== null
        ? createInstallationAction(actionKind, installer.displayCommand)
        : null,
    needsUpdate: versionUnsupported,
    versionUnsupported,
  });
}

export async function getAcpProviderInstallationRun(args: {
  providerId?: string;
  env?: NodeJS.ProcessEnv;
  dialectId?: string;
  maintenance: AcpMaintenanceDialect | undefined;
  command: string | null;
  action: "install" | "update";
}): Promise<ProviderInstallationRunResult> {
  const block = await antigravityLaunchBlock(
    args.command,
    args.dialectId,
    args.providerId,
  );

  if (block) return { available: false, message: block };

  const status = await getAcpProviderInstallationStatus(args);

  return buildAcpProviderInstallationRun(status, args);
}

function buildAcpProviderInstallationRun(
  status: ProviderInstallationStatus,
  args: {
    dialectId?: string;
    maintenance: AcpMaintenanceDialect | undefined;
    command: string | null;
    action: "install" | "update";
  },
): ProviderInstallationRunResult {
  return resolveInstallationRun({
    providerLabel: args.command ?? "This ACP agent",
    action: args.action,
    status,
    unavailableReason: "not",
    command: () => installerFor(args),
    verification: { kind: "installed" },
  });
}

const cursorNonNegativeIntegerSchema = z
  .union([
    z.number().int().nonnegative(),
    z.string().regex(/^\d+$/u).transform(Number),
  ])
  .refine(Number.isSafeInteger);

const cursorUsageResponseSchema = z
  .object({
    billingCycleEnd: cursorNonNegativeIntegerSchema.nullish(),
    planUsage: z
      .object({ totalPercentUsed: z.number().nonnegative().default(0) })
      .nullish(),
    spendLimitUsage: z
      .object({
        overallLimit: cursorNonNegativeIntegerSchema.nullish(),
        overallUsed: cursorNonNegativeIntegerSchema.nullish(),
        individualLimit: cursorNonNegativeIntegerSchema.nullish(),
        individualUsed: cursorNonNegativeIntegerSchema.nullish(),
        pooledLimit: cursorNonNegativeIntegerSchema.nullish(),
        pooledUsed: cursorNonNegativeIntegerSchema.nullish(),
      })
      .nullish(),
  })
  .passthrough();

const cursorPlanResponseSchema = z
  .object({
    planInfo: z.object({ planName: z.string().min(1) }).nullish(),
  })
  .passthrough();

function normalizeUsage(
  rawUsage: unknown,
  rawPlan: unknown,
  accountEmail: string | null = null,
): ProviderUsage {
  const usage = cursorUsageResponseSchema.safeParse(rawUsage);

  if (!usage.success) {
    return {
      status: "error",
      message: "Cursor usage response was malformed.",
      planLabel: null,
      accountEmail,
    };
  }

  const plan = cursorPlanResponseSchema.safeParse(rawPlan);

  const resetsAt =
    usage.data.billingCycleEnd == null
      ? null
      : new Date(usage.data.billingCycleEnd).toISOString();

  const windows: ProviderUsageWindow[] = [];

  if (usage.data.planUsage?.totalPercentUsed != null) {
    windows.push({
      label: "Plan usage",
      usedPercent: clampPercent(usage.data.planUsage.totalPercentUsed),
      resetsAt,
    });
  }

  const spend = usage.data.spendLimitUsage;

  const pair =
    spend?.overallLimit != null
      ? { limit: spend.overallLimit, used: spend.overallUsed ?? 0 }
      : spend?.individualLimit != null
        ? { limit: spend.individualLimit, used: spend.individualUsed ?? 0 }
        : spend?.pooledLimit != null
          ? { limit: spend.pooledLimit, used: spend.pooledUsed ?? 0 }
          : null;

  if (pair && pair.limit > 0) {
    windows.push({
      label: "On-demand spend",
      usedPercent: clampPercent((pair.used / pair.limit) * 100),
      resetsAt,
      cost: { usedUsdCents: pair.used, limitUsdCents: pair.limit },
    });
  }

  return {
    status: "ok",
    accountEmail,
    planLabel: plan.success ? (plan.data.planInfo?.planName ?? null) : null,
    windows,
  };
}

function fetchDashboard(
  method: string,
  accessToken: string,
): Promise<Response> {
  return fetch(`${CURSOR_DASHBOARD_URL}/${method}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
      "x-cursor-client-type": "cli",
      "x-cursor-client-version": "cli-omnyo-provider-acp",
    },
    body: "{}",
    signal: AbortSignal.timeout(USAGE_FETCH_TIMEOUT_MS),
  });
}

export async function getAcpProviderUsage(args: {
  providerId?: string;
  maintenance: AcpMaintenanceDialect | undefined;
  command: string | null;
  dialectId: string;
  env: NodeJS.ProcessEnv;
}): Promise<ProviderUsageResult> {
  const block = await antigravityLaunchBlock(
    args.command,
    args.dialectId,
    args.providerId,
  );

  if (block) {
    return {
      supported: true,
      usage: {
        status: "error",
        reason: "interactive_session_required",
        message: block,
        accountEmail: null,
        planLabel: null,
      },
    };
  }

  const resolvedExecutable = await resolveAcpCommandPath(
    args.command,
    args.env,
  );

  if (args.dialectId === "antigravity") {
    if (!nativeAntigravity(args)) return { supported: false };

    if (resolvedExecutable === null)
      return { supported: true, usage: { status: "not_installed" } };

    return readAntigravityUsage(resolvedExecutable, args.env);
  }

  const readUsage =
    args.dialectId === "opencode"
      ? () => readOpenCodeGoUsage(args.env)
      : args.maintenance?.readUsage;

  if (readUsage === undefined) return { supported: false };

  if (args.command === null || resolvedExecutable === null) {
    return { supported: true, usage: { status: "not_installed" } };
  }

  return readUsage();
}

export const CURSOR_ACP_MAINTENANCE: AcpMaintenanceDialect = {
  loginCommand: "cursor-agent login",
  installer: () =>
    downloadedInstallerCommand(CURSOR_INSTALL_SCRIPT_URL, {
      powershellUrl: CURSOR_POWERSHELL_INSTALL_SCRIPT_URL,
    }),
  readAccount: async () => {
    const accessToken = await readAccessToken();

    return accessToken === null ? null : { email: readAccountEmail() };
  },
  readUsage: readCursorUsage,
};

async function readCursorUsage(): Promise<ProviderUsageResult> {
  const accessToken = await readAccessToken();

  if (!accessToken) {
    return { supported: true, usage: { status: "unauthenticated" } };
  }

  try {
    const [usageResponse, planResponse] = await Promise.all([
      fetchDashboard("GetCurrentPeriodUsage", accessToken),
      fetchDashboard("GetPlanInfo", accessToken),
    ]);

    if (usageResponse.status === 401 || planResponse.status === 401) {
      return { supported: true, usage: { status: "expired" } };
    }

    if (!usageResponse.ok) {
      return {
        supported: true,
        usage: {
          status: "error",
          message: `Cursor usage request failed (HTTP ${usageResponse.status}).`,
          planLabel: null,
          accountEmail: readAccountEmail(),
        },
      };
    }

    return {
      supported: true,
      usage: normalizeUsage(
        await usageResponse.json(),
        planResponse.ok ? await planResponse.json() : {},
        readAccountEmail(),
      ),
    };
  } catch (error) {
    return {
      supported: true,
      usage: {
        status: "error",
        message: error instanceof Error ? error.message : String(error),
        planLabel: null,
        accountEmail: readAccountEmail(),
      },
    };
  }
}

export const __testing = {
  buildProviderInstallationRun: buildAcpProviderInstallationRun,
  normalizeUsage,
};
