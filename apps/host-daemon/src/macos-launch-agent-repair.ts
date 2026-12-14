import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, copyFile, readFile, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type {
  MacosLaunchAgentRepairResult,
  MacosOpenPrivacySettingsResult,
  MacosPermissionKind,
} from "@omnyo/host-daemon-contract";
import { resolveHostPlatform } from "./host-platform.js";
import { writeAtomicFile } from "./lib/atomic-json.js";
import {
  defaultCanonicalPath,
  defaultIsExecutable,
  defaultReaddir,
  defaultReadFile,
  defaultReadPsOutput,
  findMatchingLaunchAgent,
  OMNYO_APP_EXECUTABLE_PATTERN,
  isMacosAppReplaced,
  parseAncestorCommands,
  resolveCandidateAppExecutable,
} from "./macos-permissions.js";
import {
  defaultDetachedProcessSpawner,
  type DetachedProcessSpawner,
} from "./server-move/service-manager.js";

const execFileAsync = promisify(execFile);

export const MACOS_PRIVACY_SETTINGS_URLS: Record<MacosPermissionKind, string> =
  {
    fullDiskAccess:
      "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
    filesAndFolders:
      "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
    accessibility:
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    screenRecording:
      "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    microphone:
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    automation:
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
  };

export const LAUNCHD_TCC_REPAIR_RESTART_SCRIPT = [
  'domain="$1"',
  'label="$2"',
  'plist="$3"',
  "sleep 1",
  'launchctl bootout "$domain/$label" >/dev/null 2>&1 || launchctl bootout "$domain" "$plist" >/dev/null 2>&1 || true',
  "wait_attempt=0",
  'while [ "$wait_attempt" -lt 60 ]; do',
  '  if ! launchctl print "$domain/$label" >/dev/null 2>&1; then break; fi',
  "  wait_attempt=$((wait_attempt + 1))",
  "  sleep 0.25",
  "done",
  "attempt=0",
  'while [ "$attempt" -lt 20 ]; do',
  '  if launchctl bootstrap "$domain" "$plist"; then exit 0; fi',
  "  attempt=$((attempt + 1))",
  "  sleep 1",
  "done",
  "exit 1",
].join("\n");

const FALLBACK_LAUNCHD_SUPERVISOR_SOURCE = [
  'import { spawn } from "node:child_process";',
  "const argv = process.argv.slice(2);",
  'const separatorIndex = argv.indexOf("--");',
  "if (separatorIndex === -1) {",
  '  process.stderr.write("launchd-supervisor requires `-- <command> [args...]` separator\\n");',
  "  process.exit(1);",
  "}",
  "let caffeinateOnAC = false;",
  "for (let index = 0; index < separatorIndex; index += 1) {",
  '  if (argv[index] === "--caffeinate-s") { caffeinateOnAC = true; continue; }',
  '  process.stderr.write(`Unknown launchd-supervisor option: ${argv[index] ?? ""}\\n`);',
  "  process.exit(1);",
  "}",
  "const commandArgs = argv.slice(separatorIndex + 1);",
  "const command = commandArgs[0];",
  'if (!command) { process.stderr.write("launchd-supervisor requires a target command after `--`\\n"); process.exit(1); }',
  "const childEnv = { ...process.env };",
  "delete childEnv.ELECTRON_RUN_AS_NODE;",
  'const caffeinateProcess = caffeinateOnAC && process.platform === "darwin" ? spawn("/usr/bin/caffeinate", ["-s", "-w", String(process.pid)], { env: childEnv, stdio: "ignore" }) : null;',
  'caffeinateProcess?.on("error", () => undefined);',
  'const child = spawn(command, commandArgs.slice(1), { env: childEnv, stdio: "inherit" });',
  'for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {',
  "  process.on(signal, () => {",
  "    try { child.kill(signal); } catch {}",
  "  });",
  "}",
  'child.once("error", (error) => {',
  '  try { caffeinateProcess?.kill("SIGTERM"); } catch {}',
  "  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\\n`);",
  "  process.exit(1);",
  "});",
  'child.once("exit", (code, signal) => {',
  '  try { caffeinateProcess?.kill("SIGTERM"); } catch {}',
  "  process.exit(code ?? (signal ? 128 : 1));",
  "});",
  "",
].join("\n");

const LABEL_PATTERN = /<key>Label<\/key>\s*<string>([\s\S]*?)<\/string>/u;

const PROGRAM_ARGS_PATTERN =
  /([ \t]*)<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/u;

const ENV_SELF_CLOSING_PATTERN =
  /([ \t]*)<key>EnvironmentVariables<\/key>\s*<dict\s*\/>/u;

const ENV_DICT_PATTERN =
  /([ \t]*)<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/u;

const XML_STRING_PATTERN = /<string>([\s\S]*?)<\/string>/gu;

const ELECTRON_ENV_KEY_PATTERN =
  /(<key>ELECTRON_RUN_AS_NODE<\/key>\s*<string>)([\s\S]*?)(<\/string>)/u;

const ROOT_DICT_CLOSING_PATTERN = /([ \t]*)<\/dict>\s*<\/plist>/u;

export interface RewriteLaunchAgentPlistArgs {
  plistContent: string;
  appExecutable: string;
  supervisorPath: string;
  nativeBundleIdentifier?: string;
}

export interface RewrittenLaunchAgentPlist {
  changed: boolean;
  content: string;
  label: string;
  programArguments: string[];
}

export interface EnsureLaunchdSupervisorArgs {
  dataDir: string;
  homeDir: string;
  env: NodeJS.ProcessEnv;
  moduleDir?: string;
}

export interface OpenMacosPrivacySettingsOptions {
  permission: MacosPermissionKind;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  openUrl?: (url: string) => Promise<void>;
}

export interface RepairMacosLaunchAgentOptions {
  dataDir: string;
  restart?: boolean;
  platform?: NodeJS.Platform;
  pid?: number;
  uid?: number;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  readPsOutput?: () => string | Promise<string>;
  isAppReplaced?: typeof isMacosAppReplaced;
  readdir?: (dirPath: string) => string[];
  readFile?: (filePath: string) => string;
  canonicalPath?: (targetPath: string) => string;
  isExecutable?: (filePath: string) => boolean;
  ensureSupervisorScript?: () => Promise<string>;
  lintPlist?: (plistPath: string) => Promise<void>;
  copyBackup?: (sourcePath: string, destinationPath: string) => Promise<void>;
  writePlist?: (plistPath: string, content: string) => Promise<void>;
  spawnDetached?: DetachedProcessSpawner;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&apos;");
}

function unescapeXml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/giu, (_match, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);/gu, (_match, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&amp;/gu, "&");
}

function unwrapExistingProgramArguments(programArguments: readonly string[]): {
  caffeinateOnAC: boolean;
  innerArgs: string[];
} {
  if (
    OMNYO_APP_EXECUTABLE_PATTERN.test(programArguments[0] ?? "") &&
    (programArguments[1] ?? "").endsWith("launchd-supervisor.mjs")
  ) {
    const separatorIndex = programArguments.indexOf("--", 2);

    if (separatorIndex !== -1 && separatorIndex + 1 < programArguments.length) {
      const supervisorFlags = programArguments.slice(2, separatorIndex);

      return {
        caffeinateOnAC: supervisorFlags.includes("--caffeinate-s"),
        innerArgs: programArguments.slice(separatorIndex + 1),
      };
    }
  }

  if (
    programArguments[0] === "/usr/bin/caffeinate" &&
    programArguments[1] === "-s" &&
    programArguments.length > 2
  ) {
    return {
      caffeinateOnAC: true,
      innerArgs: programArguments.slice(2),
    };
  }

  return {
    caffeinateOnAC: false,
    innerArgs: [...programArguments],
  };
}

function formatProgramArgumentsBlock(
  indent: string,
  programArguments: readonly string[],
): string {
  const itemIndent = `${indent}\t`;

  const lines = programArguments.map(
    (argument) => `${itemIndent}<string>${escapeXml(argument)}</string>`,
  );

  return [
    `${indent}<key>ProgramArguments</key>`,
    `${indent}<array>`,
    ...lines,
    `${indent}</array>`,
  ].join("\n");
}

function ensureElectronRunAsNodeEnv(content: string): {
  changed: boolean;
  content: string;
} {
  const dictMatch = ENV_DICT_PATTERN.exec(content);

  if (dictMatch) {
    const indent = dictMatch[1] ?? "";
    const body = dictMatch[2] ?? "";
    const existing = ELECTRON_ENV_KEY_PATTERN.exec(body);

    if (existing) {
      if (unescapeXml(existing[2] ?? "") === "1") {
        return { changed: false, content };
      }

      const updatedBody = body.replace(ELECTRON_ENV_KEY_PATTERN, "$11$3");

      return {
        changed: true,
        content: content.replace(
          ENV_DICT_PATTERN,
          () =>
            `${indent}<key>EnvironmentVariables</key>\n${indent}<dict>${updatedBody}</dict>`,
        ),
      };
    }

    const entryIndent = `${indent}\t`;
    const insertion = `\n${entryIndent}<key>ELECTRON_RUN_AS_NODE</key>\n${entryIndent}<string>1</string>`;
    const updatedDict = `${indent}<key>EnvironmentVariables</key>\n${indent}<dict>${insertion}${body}${body.includes("\n") ? "" : `\n${indent}`}</dict>`;

    return {
      changed: true,
      content: content.replace(ENV_DICT_PATTERN, () => updatedDict),
    };
  }

  const selfClosingMatch = ENV_SELF_CLOSING_PATTERN.exec(content);

  if (selfClosingMatch) {
    const indent = selfClosingMatch[1] ?? "";
    const entryIndent = `${indent}\t`;

    const replacement = [
      `${indent}<key>EnvironmentVariables</key>`,
      `${indent}<dict>`,
      `${entryIndent}<key>ELECTRON_RUN_AS_NODE</key>`,
      `${entryIndent}<string>1</string>`,
      `${indent}</dict>`,
    ].join("\n");

    return {
      changed: true,
      content: content.replace(ENV_SELF_CLOSING_PATTERN, () => replacement),
    };
  }

  const rootCloseMatch = ROOT_DICT_CLOSING_PATTERN.exec(content);

  if (rootCloseMatch) {
    const dictIndent = rootCloseMatch[1] ?? "";
    const keyIndent = `${dictIndent}\t`;
    const entryIndent = `${keyIndent}\t`;

    const replacement = [
      `${keyIndent}<key>EnvironmentVariables</key>`,
      `${keyIndent}<dict>`,
      `${entryIndent}<key>ELECTRON_RUN_AS_NODE</key>`,
      `${entryIndent}<string>1</string>`,
      `${keyIndent}</dict>`,
      `${dictIndent}</dict>\n</plist>`,
    ].join("\n");

    return {
      changed: true,
      content: content.replace(ROOT_DICT_CLOSING_PATTERN, () => replacement),
    };
  }

  throw new Error("LaunchAgent plist is missing root </plist>");
}

export function rewriteLaunchAgentPlistForOmnyoApp({
  plistContent,
  appExecutable,
  supervisorPath,
  nativeBundleIdentifier,
}: RewriteLaunchAgentPlistArgs): RewrittenLaunchAgentPlist {
  const labelMatch = LABEL_PATTERN.exec(plistContent);

  if (!labelMatch) {
    throw new Error("LaunchAgent plist is missing <key>Label</key>");
  }

  const label = unescapeXml(labelMatch[1] ?? "").trim();

  if (!label) {
    throw new Error("LaunchAgent plist <key>Label</key> is empty");
  }

  const programArgsMatch = PROGRAM_ARGS_PATTERN.exec(plistContent);

  if (!programArgsMatch) {
    throw new Error("LaunchAgent plist is missing <key>ProgramArguments</key>");
  }

  const indent = programArgsMatch[1] ?? "\t";

  const currentArgs = Array.from(
    (programArgsMatch[2] ?? "").matchAll(XML_STRING_PATTERN),
    (match) => unescapeXml(match[1] ?? ""),
  );

  if (currentArgs.length === 0) {
    throw new Error("LaunchAgent plist ProgramArguments array is empty");
  }

  let nextArgs: string[];
  let argsChanged: boolean;

  if (currentArgs[0] === appExecutable && currentArgs[1] === supervisorPath) {
    nextArgs = currentArgs;
    argsChanged = false;
  } else {
    const { caffeinateOnAC, innerArgs } =
      unwrapExistingProgramArguments(currentArgs);

    const wrapperArgs = [appExecutable, supervisorPath];

    if (caffeinateOnAC) {
      wrapperArgs.push("--caffeinate-s");
    }

    wrapperArgs.push("--", ...innerArgs);
    nextArgs = wrapperArgs;
    argsChanged = true;
  }

  let updatedContent = plistContent;

  if (argsChanged) {
    updatedContent = updatedContent.replace(PROGRAM_ARGS_PATTERN, () =>
      formatProgramArgumentsBlock(indent, nextArgs),
    );
  }

  if (nativeBundleIdentifier) {
    if (argsChanged) {
      if (/<key>\s*AssociatedBundleIdentifiers\s*<\/key>/u.test(plistContent))
        throw new Error("A different app already owns this LaunchAgent");
      updatedContent = updatedContent.replace(
        PROGRAM_ARGS_PATTERN,
        (args) =>
          `${args}\n${indent}<key>AssociatedBundleIdentifiers</key><string>${escapeXml(nativeBundleIdentifier)}</string>`,
      );
    }

    return {
      changed: argsChanged,
      content: updatedContent,
      label,
      programArguments: nextArgs,
    };
  }

  const envResult = ensureElectronRunAsNodeEnv(updatedContent);
  updatedContent = envResult.content;

  return {
    changed: argsChanged || envResult.changed,
    content: updatedContent,
    label,
    programArguments: nextArgs,
  };
}

async function isReadableFile(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.R_OK);

    return true;
  } catch {
    return false;
  }
}

export async function ensureLaunchdSupervisorScript(
  args: EnsureLaunchdSupervisorArgs,
): Promise<string> {
  const explicitOverride = args.env.OMNYO_LAUNCHD_SUPERVISOR_PATH?.trim();

  if (explicitOverride && (await isReadableFile(explicitOverride))) {
    return explicitOverride;
  }

  const moduleDir = args.moduleDir ?? dirname(fileURLToPath(import.meta.url));

  const candidateSources = [
    resolve(moduleDir, "../../dist/launchd-supervisor.mjs"),
    resolve(
      moduleDir,
      "../../../packages/omnyo-app/dist/launchd-supervisor.mjs",
    ),
    resolve(moduleDir, "../dist/launchd-supervisor.mjs"),
    join(args.homeDir, ".omnyo", "bin", "launchd-supervisor.mjs"),
  ];

  let supervisorSource: string | null = null;

  for (const candidate of candidateSources) {
    try {
      const content = await readFile(candidate, "utf8");

      if (content.trim().length > 0) {
        supervisorSource = content;
        break;
      }
    } catch {
      continue;
    }
  }

  const targetPath = join(args.dataDir, "bin", "launchd-supervisor.mjs");
  const nextSource = supervisorSource ?? FALLBACK_LAUNCHD_SUPERVISOR_SOURCE;

  let existing: string | null = null;

  try {
    existing = await readFile(targetPath, "utf8");
  } catch {
    existing = null;
  }

  if (existing === nextSource) {
    return targetPath;
  }

  await writeAtomicFile(targetPath, nextSource, {
    ensureDir: true,
    mode: 0o755,
    sync: true,
  });

  return targetPath;
}

async function defaultLintPlist(plistPath: string): Promise<void> {
  await execFileAsync("plutil", ["-lint", "-s", plistPath], {
    encoding: "utf8",
    timeout: 10_000,
  });
}

async function defaultWritePlist(
  plistPath: string,
  content: string,
): Promise<void> {
  const mode = (await stat(plistPath)).mode & 0o777;

  await writeAtomicFile(plistPath, content, {
    ensureDir: true,
    mode,
    sync: true,
  });
}

async function defaultOpenUrl(url: string): Promise<void> {
  await execFileAsync("open", [url], {
    encoding: "utf8",
    timeout: 10_000,
  });
}

export async function openMacosPrivacySettings(
  options: OpenMacosPrivacySettingsOptions,
): Promise<MacosOpenPrivacySettingsResult> {
  const env = options.env ?? process.env;

  const resolvedPlatform = resolveHostPlatform(
    options.platform ?? process.platform,
    env,
  );

  if (resolvedPlatform !== "darwin") {
    return { opened: false };
  }

  const openUrl = options.openUrl ?? defaultOpenUrl;
  await openUrl(MACOS_PRIVACY_SETTINGS_URLS[options.permission]);

  return { opened: true };
}

export async function repairMacosLaunchAgent(
  options: RepairMacosLaunchAgentOptions,
): Promise<MacosLaunchAgentRepairResult> {
  const env = options.env ?? process.env;

  const resolvedPlatform = resolveHostPlatform(
    options.platform ?? process.platform,
    env,
  );

  if (resolvedPlatform !== "darwin") {
    throw new Error("macOS LaunchAgent repair is only supported on macOS");
  }

  const uid = options.uid ?? process.getuid?.();

  if (uid === undefined || !Number.isInteger(uid) || uid <= 0) {
    throw new Error(
      "Cannot repair macOS LaunchAgent without a non-root user launchd domain",
    );
  }

  const homeDir = options.homeDir ?? homedir();
  const pid = options.pid ?? process.pid;
  const restart = options.restart ?? true;
  const readPsOutput = options.readPsOutput ?? defaultReadPsOutput;
  const readdir = options.readdir ?? defaultReaddir;
  const readFileSyncFn = options.readFile ?? defaultReadFile;
  const canonicalPath = options.canonicalPath ?? defaultCanonicalPath;
  const isExecutable = options.isExecutable ?? defaultIsExecutable;
  const lintPlist = options.lintPlist ?? defaultLintPlist;
  const copyBackup = options.copyBackup ?? copyFile;
  const writePlist = options.writePlist ?? defaultWritePlist;
  const spawnDetached = options.spawnDetached ?? defaultDetachedProcessSpawner;
  const now = options.now ?? (() => new Date());

  const appBundlePath = resolveCandidateAppExecutable(env);

  if (!isExecutable(appBundlePath)) {
    throw new Error(
      "Install Omnyo in /Applications/Omnyo.app first, then retry.",
    );
  }

  const matchingLaunchAgent = findMatchingLaunchAgent({
    homeDir,
    dataDir: options.dataDir,
    readdir,
    readFile: readFileSyncFn,
    canonicalPath,
  });

  if (matchingLaunchAgent === null) {
    throw new Error(
      "No matching macOS LaunchAgent plist was found for this machine.",
    );
  }

  const supervisorPath = options.ensureSupervisorScript
    ? await options.ensureSupervisorScript()
    : await ensureLaunchdSupervisorScript({
        dataDir: options.dataDir,
        homeDir,
        env,
      });

  const currentContent = readFileSyncFn(matchingLaunchAgent.plistPath);

  const rewritten = rewriteLaunchAgentPlistForOmnyoApp({
    plistContent: currentContent,
    appExecutable: appBundlePath,
    supervisorPath,
  });

  const ancestorCommands = parseAncestorCommands(pid, await readPsOutput());

  const appAncestor = ancestorCommands.find(({ command }) =>
    OMNYO_APP_EXECUTABLE_PATTERN.test(command),
  );

  if (
    appAncestor &&
    !rewritten.changed &&
    (!appAncestor.command.startsWith(appBundlePath + " ") ||
      !(await (options.isAppReplaced ?? isMacosAppReplaced)(
        appAncestor.pid,
        appBundlePath,
      )))
  ) {
    return {
      status: "already_configured",
      plistPath: matchingLaunchAgent.plistPath,
      label: rewritten.label,
      appBundlePath,
      supervisorPath,
      backupPath: null,
    };
  }

  let backupPath: string | null = null;

  if (rewritten.changed) {
    const tempLintPath = `${matchingLaunchAgent.plistPath}.lint-${pid}-${now().getTime()}`;

    await writeAtomicFile(tempLintPath, rewritten.content, {
      ensureDir: true,
      mode: 0o644,
      sync: true,
    });

    try {
      await lintPlist(tempLintPath);
    } finally {
      await unlink(tempLintPath).catch(() => undefined);
    }

    const stamp = now().toISOString().replace(/[:.]/gu, "-");
    backupPath = `${matchingLaunchAgent.plistPath}.bak-${stamp}`;
    await copyBackup(matchingLaunchAgent.plistPath, backupPath);
    await writePlist(matchingLaunchAgent.plistPath, rewritten.content);
  }

  if (!restart) {
    return {
      status: "plist_updated",
      plistPath: matchingLaunchAgent.plistPath,
      label: rewritten.label,
      appBundlePath,
      supervisorPath,
      backupPath,
    };
  }

  await spawnDetached({
    command: "/bin/sh",
    args: [
      "-c",
      LAUNCHD_TCC_REPAIR_RESTART_SCRIPT,
      "omnyo-macos-tcc-repair",
      `gui/${uid}`,
      rewritten.label,
      matchingLaunchAgent.plistPath,
    ],
    env,
    logPath: join(options.dataDir, "logs", "macos-tcc-repair.log"),
  });

  return {
    status: "restarting",
    plistPath: matchingLaunchAgent.plistPath,
    label: rewritten.label,
    appBundlePath,
    supervisorPath,
    backupPath,
  };
}
