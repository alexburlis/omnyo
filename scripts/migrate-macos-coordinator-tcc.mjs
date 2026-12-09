#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  copyFileSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_PLIST_PATH = join(
  homedir(),
  "Library",
  "LaunchAgents",
  "app.omnyo.private-coordinator.plist",
);

const DEFAULT_APP_EXECUTABLE = "/Applications/Omnyo.app/Contents/MacOS/Omnyo";

const DEFAULT_SUPERVISOR_PATH = join(
  homedir(),
  ".omnyo",
  "bin",
  "launchd-supervisor.mjs",
);

const DEFAULT_HEALTH_URL = "http://127.0.0.1:38886/health";

const LABEL_RE = /<key>Label<\/key>\s*<string>([\s\S]*?)<\/string>/u;

const PROGRAM_ARGS_RE =
  /([ \t]*)<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/u;

const ENV_SELF_CLOSING_RE =
  /([ \t]*)<key>EnvironmentVariables<\/key>\s*<dict\s*\/>/u;

const ENV_DICT_RE =
  /([ \t]*)<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/u;

const XML_STRING_RE = /<string>([\s\S]*?)<\/string>/gu;

const ELECTRON_ENV_KEY_RE =
  /(<key>ELECTRON_RUN_AS_NODE<\/key>\s*<string>)([\s\S]*?)(<\/string>)/u;

function escapeXml(value) {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&apos;");
}

function unescapeXml(value) {
  return value
    .replace(/&#x([0-9a-f]+);/giu, (_m, hex) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);/gu, (_m, dec) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&amp;/gu, "&");
}

function stripLeadingCaffeinate(programArguments) {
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

function formatProgramArgumentsBlock(indent, programArguments) {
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

function ensureElectronRunAsNodeEnv(content) {
  const dictMatch = ENV_DICT_RE.exec(content);

  if (dictMatch) {
    const indent = dictMatch[1] ?? "";
    const body = dictMatch[2] ?? "";
    const existing = ELECTRON_ENV_KEY_RE.exec(body);

    if (existing) {
      if (unescapeXml(existing[2] ?? "") === "1") {
        return { changed: false, content };
      }

      const updatedBody = body.replace(ELECTRON_ENV_KEY_RE, "$11$3");

      return {
        changed: true,
        content: content.replace(
          ENV_DICT_RE,
          `${indent}<key>EnvironmentVariables</key>\n${indent}<dict>${updatedBody}</dict>`,
        ),
      };
    }

    const entryIndent = `${indent}\t`;
    const insertion = `\n${entryIndent}<key>ELECTRON_RUN_AS_NODE</key>\n${entryIndent}<string>1</string>`;
    const updatedDict = `${indent}<key>EnvironmentVariables</key>\n${indent}<dict>${insertion}${body}${body.includes("\n") ? "" : `\n${indent}`}</dict>`;

    return {
      changed: true,
      content: content.replace(ENV_DICT_RE, updatedDict),
    };
  }

  const selfClosingMatch = ENV_SELF_CLOSING_RE.exec(content);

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
      content: content.replace(ENV_SELF_CLOSING_RE, replacement),
    };
  }

  throw new Error(
    "Coordinator plist is missing <key>EnvironmentVariables</key>",
  );
}

function formatErrorDetail(error) {
  if (!(error instanceof Error)) {
    return String(error);
  }

  const stderr =
    "stderr" in error && error.stderr !== undefined && error.stderr !== null
      ? String(error.stderr)
      : "";

  return stderr ? `${error.message}\n${stderr}` : error.message;
}

function readPlistLabel(plistContent) {
  const labelMatch = LABEL_RE.exec(plistContent);

  if (!labelMatch) {
    throw new Error("Coordinator plist is missing <key>Label</key>");
  }

  const label = unescapeXml(labelMatch[1] ?? "").trim();

  if (!label) {
    throw new Error("Coordinator plist <key>Label</key> is empty");
  }

  return label;
}

export function assertNonRootMacosUid(uid) {
  if (uid === undefined) {
    throw new Error("Missing POSIX uid for launchctl domain");
  }

  if (uid === 0) {
    throw new Error(
      "Do not run this script with sudo (macOS LaunchAgents live in your user gui/<uid> domain, not gui/0). Re-run as your normal macOS user without sudo.",
    );
  }

  return uid;
}

export function rewriteCoordinatorPlistForOmnyoApp({
  plistContent,
  appExecutable = DEFAULT_APP_EXECUTABLE,
  supervisorPath = DEFAULT_SUPERVISOR_PATH,
}) {
  const label = readPlistLabel(plistContent);
  const programArgsMatch = PROGRAM_ARGS_RE.exec(plistContent);

  if (!programArgsMatch) {
    throw new Error("Coordinator plist is missing <key>ProgramArguments</key>");
  }

  const indent = programArgsMatch[1] ?? "\t";

  const currentArgs = Array.from(
    (programArgsMatch[2] ?? "").matchAll(XML_STRING_RE),
    (match) => unescapeXml(match[1] ?? ""),
  );

  if (currentArgs.length === 0) {
    throw new Error("Coordinator plist ProgramArguments array is empty");
  }

  let nextArgs;
  let argsChanged;

  if (currentArgs[0] === appExecutable && currentArgs[1] === supervisorPath) {
    nextArgs = currentArgs;
    argsChanged = false;
  } else {
    const { caffeinateOnAC, innerArgs } = stripLeadingCaffeinate(currentArgs);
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
    updatedContent = updatedContent.replace(
      PROGRAM_ARGS_RE,
      formatProgramArgumentsBlock(indent, nextArgs),
    );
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

export function parsePsRows(psOutput) {
  const rows = [];

  for (const rawLine of psOutput.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(rawLine);

    if (!match) {
      continue;
    }

    rows.push({
      pid: Number.parseInt(match[1], 10),
      ppid: Number.parseInt(match[2], 10),
      command: match[3] ?? "",
    });
  }

  return rows;
}

export function isPidInCoordinatorTree({
  currentPid,
  coordinatorPid,
  psOutput,
}) {
  if (!Number.isInteger(coordinatorPid) || coordinatorPid <= 1) {
    return false;
  }

  const parentByPid = new Map();

  for (const row of parsePsRows(psOutput)) {
    parentByPid.set(row.pid, row.ppid);
  }

  let cursor = currentPid;
  const visited = new Set();

  while (Number.isInteger(cursor) && cursor > 1 && !visited.has(cursor)) {
    if (cursor === coordinatorPid) {
      return true;
    }

    visited.add(cursor);
    cursor = parentByPid.get(cursor) ?? 0;
  }

  return false;
}

export function findActiveCoordinatorAgentPids({ coordinatorPid, psOutput }) {
  if (!Number.isInteger(coordinatorPid) || coordinatorPid <= 1) {
    return [];
  }

  const rows = parsePsRows(psOutput);
  const childrenByParent = new Map();

  for (const row of rows) {
    const existing = childrenByParent.get(row.ppid);

    if (existing) {
      existing.push(row);
    } else {
      childrenByParent.set(row.ppid, [row]);
    }
  }

  const matches = [];
  const queue = [coordinatorPid];
  const visited = new Set();

  while (queue.length > 0) {
    const parentPid = queue.shift();

    if (parentPid === undefined || visited.has(parentPid)) {
      continue;
    }

    visited.add(parentPid);

    for (const child of childrenByParent.get(parentPid) ?? []) {
      queue.push(child.pid);

      if (
        /(?:^|\s|\/)(?:agy acp|claude -p|codex(?:\s|$))/u.test(child.command)
      ) {
        matches.push(child);
      }
    }
  }

  return matches;
}

function readCoordinatorPidFromLaunchctl(domain, label) {
  try {
    const output = execFileSync("launchctl", ["print", `${domain}/${label}`], {
      encoding: "utf8",
    });

    const pidMatch = /^\s*pid = (\d+)/mu.exec(output);

    return pidMatch ? Number.parseInt(pidMatch[1], 10) : null;
  } catch {
    return null;
  }
}

function readLaunchctlProgram(domain, label) {
  const output = execFileSync("launchctl", ["print", `${domain}/${label}`], {
    encoding: "utf8",
  });

  const programMatch = /^\s*program = (.+)$/mu.exec(output);

  return programMatch ? programMatch[1].trim() : null;
}

async function waitForHealth(healthUrl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(healthUrl, {
        signal: AbortSignal.timeout(2000),
      });

      if (response.ok) {
        const bodyText = await response.text();

        if (!bodyText.trim()) {
          return;
        }

        try {
          const parsed = JSON.parse(bodyText);

          if (!parsed || typeof parsed !== "object" || !("ok" in parsed)) {
            return;
          }

          if (parsed.ok === true) {
            return;
          }
        } catch {
          return;
        }
      }
    } catch {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
      continue;
    }

    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  }

  throw new Error(
    `Coordinator health endpoint ${healthUrl} did not respond 200 within ${timeoutMs}ms`,
  );
}

function lintPlistXml(content) {
  execFileSync("plutil", ["-lint", "-s", "-"], {
    input: content,
    encoding: "utf8",
  });
}

function writeFileAtomicallySync(targetPath, content) {
  const tempPath = join(
    dirname(targetPath),
    `.${basename(targetPath)}.tmp-${process.pid}-${Date.now()}`,
  );

  writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o644 });
  renameSync(tempPath, targetPath);
}

function isLaunchctlNotLoadedError(error) {
  const status =
    error && typeof error === "object" && "status" in error
      ? error.status
      : undefined;

  return (
    status === 3 ||
    /No such process|Could not find specified service/iu.test(
      formatErrorDetail(error),
    )
  );
}

function isTransientBootstrapError(error) {
  const status =
    error && typeof error === "object" && "status" in error
      ? error.status
      : undefined;

  return (
    status === 5 ||
    status === 36 ||
    /Input\/output error|already in progress|status 5|status 36/iu.test(
      formatErrorDetail(error),
    )
  );
}

export async function reloadLaunchAgent({
  domain,
  label,
  plistPath,
  runLaunchctl = (args) =>
    execFileSync("launchctl", args, { encoding: "utf8" }),
  sleep = (ms) =>
    new Promise((resolvePromise) => setTimeout(resolvePromise, ms)),
  bootoutTimeoutMs = 15_000,
  bootstrapAttempts = 3,
}) {
  try {
    runLaunchctl(["bootout", `${domain}/${label}`]);
  } catch (error) {
    if (!isLaunchctlNotLoadedError(error)) {
      throw error;
    }
  }

  let unloaded = false;
  const deadline = Date.now() + bootoutTimeoutMs;

  while (true) {
    try {
      runLaunchctl(["print", `${domain}/${label}`]);
    } catch {
      unloaded = true;
      break;
    }

    if (Date.now() >= deadline) {
      break;
    }

    await sleep(250);
  }

  if (!unloaded) {
    throw new Error(
      `Timed out waiting ${bootoutTimeoutMs}ms for ${domain}/${label} to unload`,
    );
  }

  for (let attempt = 1; attempt <= bootstrapAttempts; attempt += 1) {
    try {
      runLaunchctl(["bootstrap", domain, plistPath]);

      return;
    } catch (error) {
      if (attempt >= bootstrapAttempts || !isTransientBootstrapError(error)) {
        throw error;
      }

      await sleep(500);
    }
  }
}

function parseCliArgs(argv) {
  const parsed = {
    mode: "dry-run",
    rollbackPath: "",
    plistPath: DEFAULT_PLIST_PATH,
    appExecutable: DEFAULT_APP_EXECUTABLE,
    supervisorPath: DEFAULT_SUPERVISOR_PATH,
    healthUrl: DEFAULT_HEALTH_URL,
    allowActiveChats: false,
    allowInTree: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";

    if (arg === "--dry-run") {
      parsed.mode = "dry-run";
    } else if (arg === "--apply") {
      parsed.mode = "apply";
    } else if (arg === "--rollback") {
      parsed.mode = "rollback";
      parsed.rollbackPath = argv[index + 1] ?? "";
      index += 1;
    } else if (arg === "--plist") {
      parsed.plistPath = argv[index + 1] ?? "";
      index += 1;
    } else if (arg === "--app-executable") {
      parsed.appExecutable = argv[index + 1] ?? "";
      index += 1;
    } else if (arg === "--supervisor") {
      parsed.supervisorPath = argv[index + 1] ?? "";
      index += 1;
    } else if (arg === "--health-url") {
      parsed.healthUrl = argv[index + 1] ?? "";
      index += 1;
    } else if (arg === "--allow-active-chats") {
      parsed.allowActiveChats = true;
    } else if (arg === "--allow-in-tree") {
      parsed.allowInTree = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return parsed;
}

async function runCli(argv) {
  const options = parseCliArgs(argv);

  if (options.mode === "rollback") {
    if (process.platform !== "darwin") {
      throw new Error("Coordinator TCC migration requires macOS");
    }

    const uid = assertNonRootMacosUid(process.getuid?.());

    if (!options.rollbackPath) {
      throw new Error("--rollback requires a backup plist path");
    }

    const backupContent = readFileSync(options.rollbackPath, "utf8");
    const label = readPlistLabel(backupContent);
    lintPlistXml(backupContent);
    const domain = `gui/${uid}`;
    writeFileAtomicallySync(options.plistPath, backupContent);
    await reloadLaunchAgent({ domain, label, plistPath: options.plistPath });
    await waitForHealth(options.healthUrl, 45_000);
    process.stdout.write(
      `Rolled back ${options.plistPath} from ${options.rollbackPath} and verified health.\n`,
    );

    return;
  }

  if (options.mode === "apply") {
    if (process.platform !== "darwin") {
      throw new Error("Coordinator TCC migration requires macOS");
    }

    const uid = assertNonRootMacosUid(process.getuid?.());
    const currentContent = readFileSync(options.plistPath, "utf8");

    const rewritten = rewriteCoordinatorPlistForOmnyoApp({
      plistContent: currentContent,
      appExecutable: options.appExecutable,
      supervisorPath: options.supervisorPath,
    });

    accessSync(options.appExecutable, constants.X_OK);
    accessSync(options.supervisorPath, constants.R_OK);
    lintPlistXml(rewritten.content);

    const domain = `gui/${uid}`;

    const coordinatorPid = readCoordinatorPidFromLaunchctl(
      domain,
      rewritten.label,
    );

    const psOutput = execFileSync("ps", ["-axo", "pid=,ppid=,command="], {
      encoding: "utf8",
    });

    if (
      !options.allowInTree &&
      coordinatorPid !== null &&
      isPidInCoordinatorTree({
        currentPid: process.pid,
        coordinatorPid,
        psOutput,
      })
    ) {
      throw new Error(
        `Refusing to restart coordinator PID ${coordinatorPid} from inside its own process tree; run this script from an external terminal.`,
      );
    }

    if (!options.allowActiveChats && coordinatorPid !== null) {
      const activeAgents = findActiveCoordinatorAgentPids({
        coordinatorPid,
        psOutput,
      });

      if (activeAgents.length > 0) {
        throw new Error(
          `Refusing to restart coordinator while ${activeAgents.length} active agent/ACP process(es) are running; wait for chats to go idle or re-run WITHOUT sudo using: node ~/.omnyo/bin/migrate-macos-coordinator-tcc.mjs --apply --allow-active-chats`,
        );
      }
    }

    const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
    const backupPath = `${options.plistPath}.bak-${stamp}`;
    copyFileSync(options.plistPath, backupPath);

    try {
      writeFileAtomicallySync(options.plistPath, rewritten.content);
      execFileSync("plutil", ["-lint", "-s", options.plistPath], {
        encoding: "utf8",
      });
      await reloadLaunchAgent({
        domain,
        label: rewritten.label,
        plistPath: options.plistPath,
      });
      await waitForHealth(options.healthUrl, 45_000);
      const activeProgram = readLaunchctlProgram(domain, rewritten.label);

      if (activeProgram !== options.appExecutable) {
        throw new Error(
          `Expected launchd program ${options.appExecutable}, observed ${activeProgram}`,
        );
      }

      process.stdout.write(
        JSON.stringify(
          {
            applied: true,
            backupPath,
            healthUrl: options.healthUrl,
            label: rewritten.label,
            plistPath: options.plistPath,
            program: activeProgram,
          },
          null,
          2,
        ) + "\n",
      );
    } catch (error) {
      const rollbackContent = readFileSync(backupPath, "utf8");
      writeFileAtomicallySync(options.plistPath, rollbackContent);
      await reloadLaunchAgent({
        domain,
        label: rewritten.label,
        plistPath: options.plistPath,
      });
      throw error;
    }

    return;
  }

  const currentContent = readFileSync(options.plistPath, "utf8");

  const rewritten = rewriteCoordinatorPlistForOmnyoApp({
    plistContent: currentContent,
    appExecutable: options.appExecutable,
    supervisorPath: options.supervisorPath,
  });

  lintPlistXml(rewritten.content);
  process.stdout.write(
    JSON.stringify(
      {
        changed: rewritten.changed,
        label: rewritten.label,
        plistPath: options.plistPath,
        programArguments: rewritten.programArguments,
      },
      null,
      2,
    ) + "\n",
  );
  process.stdout.write(rewritten.content);
}

function resolveRealPathOrSelf(filePath) {
  try {
    return realpathSync(filePath);
  } catch {
    return resolve(filePath);
  }
}

if (
  process.argv[1] &&
  resolveRealPathOrSelf(fileURLToPath(import.meta.url)) ===
    resolveRealPathOrSelf(process.argv[1])
) {
  runCli(process.argv.slice(2)).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
