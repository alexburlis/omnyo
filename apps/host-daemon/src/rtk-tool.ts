import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  resolveExecutable,
  sanitizeInheritedChildProcessEnv,
} from "@omnyo/process-utils";

export interface RtkCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface RtkToolDeps {
  platform?: NodeJS.Platform;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  refreshEnv?: () => Promise<NodeJS.ProcessEnv>;
  runCommand?: (args: {
    command: string;
    argv: string[];
    env: NodeJS.ProcessEnv;
    cwd: string;
    timeoutMs: number;
  }) => Promise<RtkCommandResult>;
  pathExistsExecutable?: (candidate: string) => boolean;
}

export interface RtkStatusResult {
  installed: boolean;
  version: string | null;
  binaryPath: string | null;
}

export interface RtkInstallResult {
  installed: boolean;
  version: string | null;
  binaryPath: string | null;
  hooksConfigured: boolean;
  method: "homebrew" | "script" | "winget" | "existing";
  output: string;
  error?: string;
}

const MAX_OUTPUT_CHARS = 2_000;

function sanitizeOutput(raw: string): string {
  const cleaned = raw
    .replace(/\u001B\[[0-9;?]*[ -/]*[@-~]/gu, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, "")
    .trim();

  if (cleaned.length <= MAX_OUTPUT_CHARS) {
    return cleaned;
  }

  return cleaned.slice(cleaned.length - MAX_OUTPUT_CHARS);
}

function defaultIsExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);

    return true;
  } catch {
    return false;
  }
}

function defaultRunCommand(args: {
  command: string;
  argv: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  timeoutMs: number;
}): Promise<RtkCommandResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (result: RtkCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const child = spawn(args.command, args.argv, {
      cwd: args.cwd,
      env: args.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}

      finish({
        exitCode: null,
        stdout,
        stderr,
        error: `Command timed out after ${args.timeoutMs}ms.`,
      });
    }, args.timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");

      if (stdout.length > MAX_OUTPUT_CHARS * 4) {
        stdout = stdout.slice(stdout.length - MAX_OUTPUT_CHARS * 4);
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");

      if (stderr.length > MAX_OUTPUT_CHARS * 4) {
        stderr = stderr.slice(stderr.length - MAX_OUTPUT_CHARS * 4);
      }
    });
    child.once("error", (error) => {
      finish({
        exitCode: null,
        stdout,
        stderr,
        error: error.message,
      });
    });
    child.once("exit", (exitCode) => {
      finish({ exitCode, stdout, stderr });
    });
  });
}

function buildCleanEnv(sourceEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean = sanitizeInheritedChildProcessEnv({ env: sourceEnv });
  delete clean.ELECTRON_RUN_AS_NODE;

  return clean;
}

export function resolveRtkBinary(args: {
  platform: NodeJS.Platform;
  homeDir: string;
  env: NodeJS.ProcessEnv;
  isExecutable: (candidate: string) => boolean;
}): string | null {
  const fromPath = resolveExecutable("rtk", {
    cwd: args.homeDir,
    env: args.env,
  });

  if (fromPath) {
    return fromPath;
  }

  if (args.platform === "win32") {
    return null;
  }

  const fallbacks = [
    path.posix.join(args.homeDir, ".local", "bin", "rtk"),
    "/opt/homebrew/bin/rtk",
    "/usr/local/bin/rtk",
  ];

  for (const candidate of fallbacks) {
    if (args.isExecutable(candidate)) {
      return candidate;
    }
  }

  return null;
}

async function verifyRtkBinary(args: {
  binaryPath: string;
  homeDir: string;
  env: NodeJS.ProcessEnv;
  runCommand: NonNullable<RtkToolDeps["runCommand"]>;
}): Promise<{ ok: boolean; version: string | null }> {
  const versionRun = await args.runCommand({
    command: args.binaryPath,
    argv: ["--version"],
    cwd: args.homeDir,
    env: args.env,
    timeoutMs: 10_000,
  });

  if (versionRun.exitCode !== 0) {
    return { ok: false, version: null };
  }

  const gainRun = await args.runCommand({
    command: args.binaryPath,
    argv: ["gain"],
    cwd: args.homeDir,
    env: args.env,
    timeoutMs: 10_000,
  });

  if (gainRun.exitCode !== 0) {
    return { ok: false, version: null };
  }

  const versionLine = sanitizeOutput(versionRun.stdout || versionRun.stderr)
    .split(/\r?\n/u)[0]
    ?.trim();

  return {
    ok: true,
    version: versionLine && versionLine.length > 0 ? versionLine : null,
  };
}

export async function inspectRtkStatus(
  deps: RtkToolDeps = {},
): Promise<RtkStatusResult> {
  const platform = deps.platform ?? process.platform;
  const homeDir = deps.homeDir ?? homedir();
  const env = buildCleanEnv(deps.env ?? process.env);
  const runCommand = deps.runCommand ?? defaultRunCommand;
  const isExecutable = deps.pathExistsExecutable ?? defaultIsExecutable;

  const binaryPath = resolveRtkBinary({
    platform,
    homeDir,
    env,
    isExecutable,
  });

  if (!binaryPath) {
    return { installed: false, version: null, binaryPath: null };
  }

  const verified = await verifyRtkBinary({
    binaryPath,
    homeDir,
    env,
    runCommand,
  });

  if (!verified.ok) {
    return { installed: false, version: null, binaryPath: null };
  }

  return {
    installed: true,
    version: verified.version,
    binaryPath,
  };
}

async function tryConfigureRtkHooks(args: {
  binaryPath: string;
  homeDir: string;
  env: NodeJS.ProcessEnv;
  runCommand: NonNullable<RtkToolDeps["runCommand"]>;
}): Promise<boolean> {
  const result = await args.runCommand({
    command: args.binaryPath,
    argv: ["init", "-g"],
    cwd: args.homeDir,
    env: args.env,
    timeoutMs: 15_000,
  });

  return result.exitCode === 0;
}

export async function installRtkTool(
  options: { configureHooks?: boolean } = {},
  deps: RtkToolDeps = {},
): Promise<RtkInstallResult> {
  const platform = deps.platform ?? process.platform;
  const homeDir = deps.homeDir ?? homedir();
  const initialEnv = buildCleanEnv(deps.env ?? process.env);
  const runCommand = deps.runCommand ?? defaultRunCommand;
  const isExecutable = deps.pathExistsExecutable ?? defaultIsExecutable;
  const configureHooks = options.configureHooks !== false;

  const existing = await inspectRtkStatus({
    platform,
    homeDir,
    env: initialEnv,
    runCommand,
    pathExistsExecutable: isExecutable,
  });

  if (existing.installed && existing.binaryPath) {
    const hooksConfigured = configureHooks
      ? await tryConfigureRtkHooks({
          binaryPath: existing.binaryPath,
          homeDir,
          env: initialEnv,
          runCommand,
        })
      : false;

    return {
      installed: true,
      version: existing.version,
      binaryPath: existing.binaryPath,
      hooksConfigured,
      method: "existing",
      output: existing.version ?? "RTK is already installed.",
    };
  }

  let method: RtkInstallResult["method"];
  let installResult: RtkCommandResult;

  if (platform === "win32") {
    method = "winget";
    installResult = await runCommand({
      command: "winget",
      argv: [
        "install",
        "--id",
        "rtk-ai.rtk",
        "--exact",
        "--accept-source-agreements",
        "--accept-package-agreements",
      ],
      cwd: homeDir,
      env: initialEnv,
      timeoutMs: 120_000,
    });
  } else {
    const brewPath = resolveExecutable("brew", {
      cwd: homeDir,
      env: initialEnv,
    });

    if (brewPath) {
      method = "homebrew";
      installResult = await runCommand({
        command: brewPath,
        argv: ["install", "rtk"],
        cwd: homeDir,
        env: initialEnv,
        timeoutMs: 120_000,
      });
    } else {
      method = "script";
      installResult = await runCommand({
        command: "/bin/sh",
        argv: [
          "-c",
          'tmp=$(mktemp) && trap \'rm -f "$tmp"\' EXIT && curl -fsSL -o "$tmp" -- https://raw.githubusercontent.com/rtk-ai/rtk/refs/heads/master/install.sh && sh "$tmp"',
        ],
        cwd: homeDir,
        env: initialEnv,
        timeoutMs: 120_000,
      });
    }
  }

  const combinedOutput = sanitizeOutput(
    [installResult.stdout, installResult.stderr, installResult.error]
      .filter((part): part is string => Boolean(part))
      .join("\n"),
  );

  if (installResult.exitCode !== 0) {
    return {
      installed: false,
      version: null,
      binaryPath: null,
      hooksConfigured: false,
      method,
      output: combinedOutput,
      error:
        installResult.error ??
        (combinedOutput.length > 0
          ? combinedOutput
          : `RTK installer exited with code ${String(installResult.exitCode)}.`),
    };
  }

  const refreshedEnv = buildCleanEnv(
    deps.refreshEnv ? await deps.refreshEnv() : initialEnv,
  );

  const afterInstall = await inspectRtkStatus({
    platform,
    homeDir,
    env: refreshedEnv,
    runCommand,
    pathExistsExecutable: isExecutable,
  });

  if (!afterInstall.installed || !afterInstall.binaryPath) {
    return {
      installed: false,
      version: null,
      binaryPath: null,
      hooksConfigured: false,
      method,
      output: combinedOutput,
      error:
        "RTK finished installing, but `rtk --version` and `rtk gain` could not be verified.",
    };
  }

  const hooksConfigured = configureHooks
    ? await tryConfigureRtkHooks({
        binaryPath: afterInstall.binaryPath,
        homeDir,
        env: refreshedEnv,
        runCommand,
      })
    : false;

  return {
    installed: true,
    version: afterInstall.version,
    binaryPath: afterInstall.binaryPath,
    hooksConfigured,
    method,
    output: combinedOutput || afterInstall.version || "RTK installed.",
  };
}
