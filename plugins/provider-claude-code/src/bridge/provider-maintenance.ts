import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import {
  type ProviderHealthResult,
  type ProviderInstallationRunResult,
  type ProviderInstallationStatus,
  type ProviderUsageResult,
  providerUsageWindowSchema,
  experimental_buildHealthResult as buildHealthResult,
  experimental_buildInstallationStatus as buildInstallationStatus,
  experimental_commandOutput as commandOutput,
  experimental_createInstallationAction as createInstallationAction,
  experimental_downloadedInstallerCommand as downloadedInstallerCommand,
  experimental_formatCommand as formatCommand,
  experimental_isNewerVersionAvailable as isNewerVersionAvailable,
  experimental_killPortableProcess as killPortableProcess,
  experimental_npmCommand as npmCommand,
  experimental_npmGlobalInstallSource as npmGlobalInstallSource,
  experimental_probeNpmGlobalPackage as probeNpmGlobalPackage,
  experimental_readCliVersion as readCliVersion,
  experimental_resolveExecutablePath as resolveExecutablePath,
  experimental_resolveInstallationRun as resolveInstallationRun,
  experimental_spawnPortableProcess as spawnPortableProcess,
  experimental_versionFrom as versionFrom,
} from "@omnyo/plugin-sdk/provider-bridge";
import { z } from "zod";

const CLAUDE_NPM_PACKAGE = "@anthropic-ai/claude-code";

const CLAUDE_INSTALL_SCRIPT_URL = "https://claude.ai/install.sh";

const CLAUDE_POWERSHELL_INSTALL_SCRIPT_URL = "https://claude.ai/install.ps1";

const CLAUDE_RELEASES_BASE_URL =
  "https://downloads.claude.ai/claude-code-releases";

const CLAUDE_PROBE_ENV = { DISABLE_AUTOUPDATER: "1" } as const;

const ANSI_ESCAPE_PATTERN = /\u001b\[[0-9;]*[A-Za-z]/gu;

const claudeAuthStatusSchema = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string().nullish().catch(null),
  apiProvider: z.string().nullish().catch(null),
  email: z.email().nullish().catch(null),
  subscriptionType: z.string().trim().min(1).nullish().catch(null),
  loginExpiresAt: z.iso.datetime().nullish().catch(null),
});

type ClaudeAuthStatus = z.infer<typeof claudeAuthStatusSchema>;

const authStatusUnavailable = "Claude Code did not report its login status.";

const SUBSCRIPTION_USAGE_TIMEOUT_MS = 15_000;

async function claudeExecutable(): Promise<string> {
  const explicit = process.env.OMNYO_CLAUDE_CODE_EXECUTABLE?.trim();

  if (explicit) return explicit;

  if ((await resolveExecutablePath("claude")) !== null) {
    return "claude";
  }

  const home =
    process.platform === "win32"
      ? process.env.USERPROFILE?.trim() || os.homedir()
      : process.env.HOME?.trim() || os.homedir();

  const fallbacks =
    process.platform === "win32"
      ? [path.join(home, ".local", "bin", "claude.exe")]
      : [
          path.join(home, ".local", "bin", "claude"),
          "/opt/homebrew/bin/claude",
          "/usr/local/bin/claude",
        ];

  for (const candidate of fallbacks) {
    try {
      await fs.access(candidate);

      return candidate;
    } catch {
      continue;
    }
  }

  return "claude";
}

function claudeInstallerCommand() {
  return downloadedInstallerCommand(CLAUDE_INSTALL_SCRIPT_URL, {
    powershellUrl: CLAUDE_POWERSHELL_INSTALL_SCRIPT_URL,
  });
}

function claudeDistTags(value: string | null): {
  latest: string;
  stable: string | null;
} | null {
  if (value === null) return null;

  try {
    const distTagsSchema = z.object({
      latest: z.string().min(1),
      stable: z.string().min(1).optional(),
    });

    const parsed = z
      .union([
        distTagsSchema,
        z.tuple([distTagsSchema]).transform(([tags]) => tags),
      ])
      .safeParse(JSON.parse(value));

    if (!parsed.success) return null;
    const latest = versionFrom(parsed.data.latest);

    if (latest === null) return null;

    return {
      latest,
      stable:
        parsed.data.stable === undefined
          ? latest
          : versionFrom(parsed.data.stable),
    };
  } catch {
    return null;
  }
}

async function fetchNativeClaudeDistTags(): Promise<{
  latest: string;
  stable: string | null;
} | null> {
  async function fetchChannel(channel: "latest" | "stable") {
    try {
      const response = await fetch(`${CLAUDE_RELEASES_BASE_URL}/${channel}`, {
        signal: AbortSignal.timeout(5_000),
      });

      if (!response.ok) return null;

      return versionFrom(await response.text());
    } catch {
      return null;
    }
  }

  const [latest, stable] = await Promise.all([
    fetchChannel("latest"),
    fetchChannel("stable"),
  ]);

  if (latest === null) return null;

  return {
    latest,
    stable: stable ?? latest,
  };
}

function claudeDoctor(value: string | null): {
  installMethod: "native" | "npm-global" | "package-manager" | "unknown" | null;
  updateChannel: "latest" | "stable" | null;
} {
  const cleaned =
    value === null ? null : value.replace(ANSI_ESCAPE_PATTERN, "");

  const running =
    cleaned === null
      ? null
      : (/^Running:\s+([^\s(]+)/mu.exec(cleaned)?.[1] ??
        /^Config install method:\s+([^\s(]+)/mu.exec(cleaned)?.[1]);

  const channel =
    cleaned === null
      ? null
      : /^Auto-update channel:\s+(latest|stable)\b/mu.exec(cleaned)?.[1];

  return {
    installMethod:
      running === "native" || running === "npm-global"
        ? running
        : running !== null && running !== undefined
          ? ["homebrew", "winget", "apt", "dnf", "apk"].includes(running)
            ? "package-manager"
            : "unknown"
          : null,
    updateChannel:
      channel === "latest" || channel === "stable" ? channel : null,
  };
}

function isDefaultNativeClaudePath(executablePath: string | null): boolean {
  if (executablePath === null) return false;
  const normalized = executablePath.replace(/\\/gu, "/");

  return (
    normalized.endsWith("/.local/bin/claude") ||
    (process.platform === "win32" &&
      normalized.endsWith("/.local/bin/claude.exe"))
  );
}

export async function getClaudeProviderInstallationStatus(
  checkUpdates = true,
): Promise<ProviderInstallationStatus> {
  const command = await claudeExecutable();

  const [
    resolvedExecutable,
    versionOutput,
    tagsOutput,
    npmGlobal,
    doctorOutput,
  ] = await Promise.all([
    resolveExecutablePath(command),
    commandOutput(command, ["--version"], { env: CLAUDE_PROBE_ENV }),
    checkUpdates
      ? commandOutput(npmCommand(), [
          "view",
          CLAUDE_NPM_PACKAGE,
          "dist-tags",
          "--json",
        ])
      : null,
    checkUpdates
      ? probeNpmGlobalPackage(CLAUDE_NPM_PACKAGE)
      : { npmBin: null, npmGlobalPackageVersion: null },
    checkUpdates
      ? commandOutput(command, ["doctor"], { env: CLAUDE_PROBE_ENV })
      : null,
  ]);

  const installed = resolvedExecutable !== null || versionOutput !== null;
  const currentVersion = versionFrom(versionOutput);
  const doctor = claudeDoctor(doctorOutput);

  const tags =
    tagsOutput !== null
      ? claudeDistTags(tagsOutput)
      : checkUpdates && installed
        ? await fetchNativeClaudeDistTags()
        : null;

  const latestVersion =
    doctor.updateChannel === null || tags === null
      ? null
      : tags[doctor.updateChannel];

  const definitelyNeedsUnknownChannelUpdate =
    installed &&
    currentVersion !== null &&
    tags?.stable !== null &&
    tags?.stable !== undefined &&
    isNewerVersionAvailable(tags.latest, currentVersion) &&
    isNewerVersionAvailable(tags.stable, currentVersion);

  const needsUpdate =
    installed && currentVersion !== null && latestVersion !== null
      ? isNewerVersionAvailable(latestVersion, currentVersion)
      : definitelyNeedsUnknownChannelUpdate;

  const installSource = npmGlobalInstallSource({
    installed,
    executablePath: resolvedExecutable,
    npmBin: npmGlobal.npmBin,
  });

  const nativeFallback =
    doctor.installMethod === null &&
    installSource === "external" &&
    isDefaultNativeClaudePath(resolvedExecutable);

  const canRunUpdate =
    doctor.installMethod === "native" ||
    nativeFallback ||
    (installSource === "npmGlobal" &&
      (doctor.installMethod === null || doctor.installMethod === "npm-global"));

  const actionKind = !installed
    ? "install"
    : needsUpdate && canRunUpdate
      ? "update"
      : null;

  const displayCommand =
    actionKind === "install"
      ? claudeInstallerCommand().displayCommand
      : formatCommand(command, ["update"]);

  return buildInstallationStatus({
    executableName: command,
    executablePath: resolvedExecutable,
    installed,
    installSource,
    currentVersion,
    latestVersion,
    minimumSupportedVersion: null,
    npmPackageName: CLAUDE_NPM_PACKAGE,
    npmGlobalPackageVersion: npmGlobal.npmGlobalPackageVersion,
    installAction: createInstallationAction(actionKind, displayCommand),
    needsUpdate,
    versionUnsupported: false,
  });
}

export async function getClaudeProviderInstallationRun(
  action: "install" | "update",
): Promise<ProviderInstallationRunResult> {
  const status = await getClaudeProviderInstallationStatus();

  return buildClaudeProviderInstallationRun(status, action);
}

function buildClaudeProviderInstallationRun(
  status: ProviderInstallationStatus,
  action: "install" | "update",
): ProviderInstallationRunResult {
  const command = status.executableName;

  return resolveInstallationRun({
    providerLabel: "Claude Code",
    action,
    status,
    command: () =>
      action === "install"
        ? claudeInstallerCommand()
        : {
            command: status.executablePath ?? command,
            args: ["update"],
            displayCommand: formatCommand(command, ["update"]),
          },
  });
}

async function claudeAuthStatus(
  command: string,
  env?: NodeJS.ProcessEnv,
): Promise<ClaudeAuthStatus | null> {
  const output = await new Promise<string | null>((resolve) => {
    const child = spawnPortableProcess({
      command,
      args: ["auth", "status"],
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, ...env, ...CLAUDE_PROBE_ENV },
    });

    const timeout = setTimeout(stop, 10_000);
    let stdout = "";

    function stop() {
      clearTimeout(timeout);
      child.stdout?.removeAllListeners("data");
      resolve(null);
      killPortableProcess(child, "SIGKILL");
    }

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;

      if (stdout.length > 64 * 1024) stop();
    });
    child.once("error", () => {
      clearTimeout(timeout);
      resolve(null);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      resolve(code === 0 || code === 1 ? stdout : null);
    });
  }).catch(() => null);

  if (output === null) return null;

  try {
    const parsed = claudeAuthStatusSchema.safeParse(JSON.parse(output));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function claudeAccountDetails(
  auth: ClaudeAuthStatus,
  subscription = auth.subscriptionType,
) {
  return {
    accountEmail: auth.email ?? null,
    planLabel: subscription
      ? subscription.charAt(0).toUpperCase() + subscription.slice(1)
      : null,
  };
}

function claudeLoginExpired(auth: ClaudeAuthStatus): boolean {
  return (
    auth.loginExpiresAt != null && Date.parse(auth.loginExpiresAt) <= Date.now()
  );
}

function healthResult(
  status: "ready" | "not_installed" | "unauthenticated" | "expired" | "unknown",
  args: {
    accountEmail?: string | null;
    planLabel?: string | null;
    installedVersion?: string | null;
    statusMessage?: string | null;
  } = {},
): ProviderHealthResult {
  return buildHealthResult({
    status,
    statusMessage: args.statusMessage ?? null,
    accountEmail: args.accountEmail ?? null,
    planLabel: args.planLabel ?? null,
    installedVersion: args.installedVersion ?? null,
    canInstall: true,
    canUpdate: status !== "not_installed",
    loginCommand: "claude auth login",
  });
}

export async function getClaudeProviderHealth(): Promise<ProviderHealthResult> {
  const command = await claudeExecutable();

  if ((await resolveExecutablePath(command)) === null) {
    return healthResult("not_installed");
  }

  const [installedVersion, auth] = await Promise.all([
    readCliVersion(command),
    claudeAuthStatus(command),
  ]);

  if (auth === null)
    return healthResult("unknown", {
      installedVersion,
      statusMessage: authStatusUnavailable,
    });

  const known = { installedVersion, ...claudeAccountDetails(auth) };

  if (!auth.loggedIn) return healthResult("unauthenticated", known);

  return healthResult(claudeLoginExpired(auth) ? "expired" : "ready", known);
}

async function readSubscriptionUsage(
  command: string,
  env: NodeJS.ProcessEnv,
  email: string,
) {
  const controller = new AbortController();

  const timeout = setTimeout(
    () => controller.abort(),
    SUBSCRIPTION_USAGE_TIMEOUT_MS,
  );

  const session = query({
    // oxlint-disable-next-line require-yield -- Keep the session open for usage without sending a prompt.
    prompt: (async function* () {
      if (!controller.signal.aborted)
        await new Promise<void>((resolve) =>
          controller.signal.addEventListener("abort", () => resolve(), {
            once: true,
          }),
        );
    })(),
    options: {
      abortController: controller,
      pathToClaudeCodeExecutable: command,
      env,
      persistSession: false,
      settingSources: [],
      tools: [],
      strictMcpConfig: true,
      mcpServers: {},
    },
  });

  try {
    const readExperimentalUsage: unknown = Reflect.get(
      session,
      "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET",
    );

    if (typeof readExperimentalUsage !== "function") {
      return null;
    }

    const [account, report] = await Promise.all([
      session.accountInfo(),
      session
        .usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
          skipBehaviors: true,
        })
        .catch(() => null),
    ]);

    if (report === null || account.email?.toLowerCase() !== email.toLowerCase())
      return null;

    const limits = report.rate_limits_available ? report.rate_limits : null;

    const windows =
      limits == null
        ? []
        : [
            {
              label: "5H",
              usedPercent: limits.five_hour?.utilization,
              resetsAt: limits.five_hour?.resets_at ?? null,
            },
            {
              label: "7D",
              usedPercent: limits.seven_day?.utilization,
              resetsAt: limits.seven_day?.resets_at ?? null,
            },
          ].flatMap((window) => {
            const parsed = providerUsageWindowSchema.safeParse(window);

            return parsed.success ? [parsed.data] : [];
          });

    return {
      subscription: claudeAuthStatusSchema.shape.subscriptionType.parse(
        report.subscription_type,
      ),
      windows,
    };
  } finally {
    clearTimeout(timeout);
    controller.abort();
    session.close();
  }
}

export async function getClaudeProviderUsage(
  profileEnv?: Record<string, string>,
): Promise<ProviderUsageResult> {
  const profileCommand = profileEnv?.OMNYO_CLAUDE_CODE_EXECUTABLE;
  const command = profileCommand ?? (await claudeExecutable());

  const env =
    profileCommand === undefined
      ? undefined
      : { ...process.env, ...profileEnv };

  const scope = env === undefined ? {} : { profileScoped: true as const };

  if ((await resolveExecutablePath(command)) === null)
    return { supported: true, ...scope, usage: { status: "not_installed" } };

  const auth = await claudeAuthStatus(command, env);

  if (auth === null)
    return {
      supported: true,
      ...scope,
      usage: {
        status: "error",
        message: authStatusUnavailable,
        planLabel: null,
        accountEmail: null,
      },
    };

  if (
    !auth.loggedIn ||
    (env !== undefined &&
      (auth.authMethod !== "claude.ai" || auth.apiProvider !== "firstParty"))
  )
    return { supported: true, ...scope, usage: { status: "unauthenticated" } };

  if (claudeLoginExpired(auth))
    return { supported: true, ...scope, usage: { status: "expired" } };

  if (env !== undefined) {
    const reading =
      auth.email == null
        ? null
        : await readSubscriptionUsage(command, env, auth.email).catch(
            () => null,
          );

    const subscription = reading?.subscription ?? auth.subscriptionType;
    const free = subscription?.toLowerCase() === "free";
    const windows = free ? [] : (reading?.windows ?? []);

    return {
      supported: true,
      profileScoped: true,
      usage:
        !free && windows.length === 0
          ? {
              status: "error",
              message:
                "Claude Code did not report usage limits. Check your plan in Claude.",
              ...claudeAccountDetails(auth, null),
            }
          : {
              status: "ok",
              windows,
              ...claudeAccountDetails(auth, free ? "free" : subscription),
            },
    };
  }

  return {
    supported: true,
    usage: {
      status: "error",
      message: "Run /usage in Claude Code to see your current limits.",
      ...claudeAccountDetails(auth),
    },
  };
}

export const __testing = {
  buildProviderInstallationRun: buildClaudeProviderInstallationRun,
};
