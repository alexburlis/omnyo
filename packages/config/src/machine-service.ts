import { readdir, readFile, realpath } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

export const MACHINE_INSTALLER_ENV_NAME = "OMNYO_MACHINE_INSTALLER";

export const HOST_DAEMON_RESTART_EXIT_CODE = 75;

export const HOST_DAEMON_SERVICE_INSTALL_EXIT_CODE = 76;

export const PENDING_RUNTIME_INSTALL_FILE_NAME =
  "host-daemon-pending-install.json";

export const PENDING_RUNTIME_INSTALL_TARBALL_NAME =
  "host-daemon-pending-install.tgz";

const LAUNCHD_SERVICE_PREFIX = "app.omnyo.host-daemon.";

const LAUNCHD_SERVICE_SUFFIX = ".plist";

const SYSTEMD_USER_UNIT_PREFIX = "omnyo-host-daemon-";

const SYSTEMD_SERVICE_SUFFIX = ".service";

const DATA_DIR_ENV_NAME = "OMNYO_DATA_DIR";

const XML_TEXT_ELEMENT_PATTERN = /<(key|string)>([^<]*)<\/\1>/gu;

const XML_WHITESPACE_PATTERN = /\s*/uy;

const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  quot: '"',
};

export type MachineServiceManager =
  | "launchd"
  | "systemd-user"
  | "systemd-system";

export interface ParsedMachineServiceDefinition {
  unitName: string;
  programArguments: string[];
  environment: Record<string, string>;
}

export interface MachineServiceDefinition extends ParsedMachineServiceDefinition {
  manager: MachineServiceManager;
  path: string;
  content: string;
}

export interface FindMachineServiceFileArgs {
  dataDir: string;
  homeDir: string;
  platform: NodeJS.Platform | "wsl";
}

interface ServiceDirectory {
  directory: string;
  manager: MachineServiceManager;
  matches(name: string): boolean;
}

export function unescapeXml(value: string): string {
  return value.replace(
    /&(?:#x([0-9a-f]+)|#([0-9]+)|(lt|gt|quot|apos|amp));/giu,
    (match, hex?: string, decimal?: string, named?: string) => {
      if (hex !== undefined) {
        const codePoint = Number.parseInt(hex, 16);

        return codePoint >= 0 && codePoint <= 0x10_ffff
          ? String.fromCodePoint(codePoint)
          : match;
      }

      if (decimal !== undefined) {
        const codePoint = Number.parseInt(decimal, 10);

        return codePoint >= 0 && codePoint <= 0x10_ffff
          ? String.fromCodePoint(codePoint)
          : match;
      }

      return XML_ENTITIES[named?.toLowerCase() ?? ""] ?? match;
    },
  );
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&apos;");
}

function findLaunchdValue(
  content: string,
  name: string,
  tag: "string" | "array" | "dict",
): { start: number; end: number; body: string } | null {
  const key = `<key>${name}</key>`;
  const open = `<${tag}>`;
  const close = `</${tag}>`;

  for (
    let start = content.indexOf(key);
    start !== -1;
    start = content.indexOf(key, start + key.length)
  ) {
    XML_WHITESPACE_PATTERN.lastIndex = start + key.length;
    XML_WHITESPACE_PATTERN.exec(content);
    const valueStart = XML_WHITESPACE_PATTERN.lastIndex;

    if (!content.startsWith(open, valueStart)) continue;

    const bodyStart = valueStart + open.length;
    const bodyEnd = content.indexOf(close, bodyStart);

    if (bodyEnd === -1) return null;

    return {
      start,
      end: bodyEnd + close.length,
      body: content.slice(bodyStart, bodyEnd),
    };
  }

  return null;
}

function readLaunchdEnvironment(body: string): Record<string, string> {
  const environment: Record<string, string> = {};
  let key: { name: string; end: number } | null = null;

  for (const match of body.matchAll(XML_TEXT_ELEMENT_PATTERN)) {
    const [, tag, value] = match;

    if (tag === "key") {
      key = {
        name: unescapeXml(value ?? ""),
        end: match.index + match[0].length,
      };
    } else if (key !== null) {
      if (body.slice(key.end, match.index).trim() === "") {
        environment[key.name] = unescapeXml(value ?? "");
      }

      key = null;
    }
  }

  return environment;
}

function launchdEnvironmentBody(content: string): string | undefined {
  return findLaunchdValue(content, "EnvironmentVariables", "dict")?.body;
}

export function parseLaunchdPlist(
  content: string,
): ParsedMachineServiceDefinition | null {
  const label = findLaunchdValue(content, "Label", "string");
  const argumentsValue = findLaunchdValue(content, "ProgramArguments", "array");

  if (label === null || argumentsValue === null) return null;

  const programArguments: string[] = [];

  for (const match of argumentsValue.body.matchAll(XML_TEXT_ELEMENT_PATTERN)) {
    if (match[1] === "string")
      programArguments.push(unescapeXml(match[2] ?? ""));
  }

  return {
    unitName: unescapeXml(label.body),
    programArguments,
    environment: readLaunchdEnvironment(launchdEnvironmentBody(content) ?? ""),
  };
}

export function formatLaunchdPlist(
  content: string,
  programArguments: readonly string[],
): string {
  const argumentsValue = findLaunchdValue(content, "ProgramArguments", "array");

  if (argumentsValue === null) return content;

  const formattedArguments = programArguments
    .map((argument) => `    <string>${escapeXml(argument)}</string>\n`)
    .join("");

  const formatted = `<key>ProgramArguments</key>\n  <array>\n${formattedArguments}  </array>`;

  return (
    content.slice(0, argumentsValue.start) +
    formatted +
    content.slice(argumentsValue.end)
  );
}

export function splitSystemdWords(
  value: string,
  unescapeDollar: boolean,
): string[] {
  const words: string[] = [];
  let current = "";
  let inWord = false;
  let quote: '"' | "'" | null = null;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] ?? "";

    if (quote !== null) {
      if (character === "\\" && index + 1 < value.length) {
        index += 1;
        current += value[index] ?? "";
        continue;
      }

      if (character === quote) {
        quote = null;
        continue;
      }

      current += character;
      continue;
    }

    if (character === '"' || character === "'") {
      quote = character;
      inWord = true;
      continue;
    }

    if (/\s/u.test(character)) {
      if (inWord) {
        words.push(current);
        current = "";
        inWord = false;
      }

      continue;
    }

    if (character === "\\" && index + 1 < value.length) {
      index += 1;
      current += value[index] ?? "";
      inWord = true;
      continue;
    }

    current += character;
    inWord = true;
  }

  if (inWord) {
    words.push(current);
  }

  return words.map((word) => {
    const specifiersUnescaped = word.replace(/%%/gu, "%");

    return unescapeDollar
      ? specifiersUnescaped.replace(/\$\$/gu, "$")
      : specifiersUnescaped;
  });
}

export function formatSystemdWord(word: string): string {
  if (/[\u0000\r\n]/u.test(word)) {
    throw new Error(
      "A service argument contains a line break and cannot be written to a systemd unit",
    );
  }

  return `"${word
    .replace(/\\/gu, "\\\\")
    .replace(/"/gu, '\\"')
    .replace(/%/gu, "%%")
    .replace(/\$/gu, "$$$$")}"`;
}

function systemdDirective(line: string, name: string): string | null {
  const trimmed = line.trim();

  return trimmed.startsWith(`${name}=`) ? trimmed.slice(name.length + 1) : null;
}

function parseSystemdEnvironment(content: string): Record<string, string> {
  const environment: Record<string, string> = {};

  for (const line of content.split(/\r?\n/u)) {
    const environmentValue = systemdDirective(line, "Environment");

    if (environmentValue === null) {
      continue;
    }

    for (const assignment of splitSystemdWords(environmentValue, false)) {
      const separator = assignment.indexOf("=");

      if (separator <= 0) {
        continue;
      }

      environment[assignment.slice(0, separator)] = assignment.slice(
        separator + 1,
      );
    }
  }

  return environment;
}

export function parseSystemdUnit(
  content: string,
  unitName: string,
): ParsedMachineServiceDefinition | null {
  let programArguments: string[] | null = null;
  const environment: Record<string, string> = {};

  for (const line of content.split(/\r?\n/u)) {
    const execStart = systemdDirective(line, "ExecStart");

    if (execStart !== null) {
      programArguments = splitSystemdWords(execStart, true);
      continue;
    }

    const environmentValue = systemdDirective(line, "Environment");

    if (environmentValue === null) {
      continue;
    }

    for (const assignment of splitSystemdWords(environmentValue, false)) {
      const separator = assignment.indexOf("=");

      if (separator <= 0) {
        continue;
      }

      environment[assignment.slice(0, separator)] = assignment.slice(
        separator + 1,
      );
    }
  }

  if (programArguments === null) {
    return null;
  }

  return { unitName, programArguments, environment };
}

export function formatSystemdUnit(
  content: string,
  programArguments: readonly string[],
): string {
  return content
    .split("\n")
    .map((line) =>
      systemdDirective(line, "ExecStart") === null
        ? line
        : `ExecStart=${programArguments.map(formatSystemdWord).join(" ")}`,
    )
    .join("\n");
}

function parseServiceDataDir(
  manager: MachineServiceManager,
  content: string,
): string | null {
  const environment =
    manager === "launchd"
      ? readLaunchdEnvironment(launchdEnvironmentBody(content) ?? content)
      : parseSystemdEnvironment(content);

  return environment[DATA_DIR_ENV_NAME] ?? null;
}

function serviceDirectories(
  args: FindMachineServiceFileArgs,
): ServiceDirectory[] {
  if (args.platform === "darwin") {
    return [
      {
        directory: join(args.homeDir, "Library", "LaunchAgents"),
        manager: "launchd",
        matches: (name) =>
          name.startsWith(LAUNCHD_SERVICE_PREFIX) &&
          name.endsWith(LAUNCHD_SERVICE_SUFFIX),
      },
    ];
  }

  if (args.platform === "linux" || args.platform === "wsl") {
    return [
      {
        directory: join(args.homeDir, ".config", "systemd", "user"),
        manager: "systemd-user",
        matches: (name) =>
          name.startsWith(SYSTEMD_USER_UNIT_PREFIX) &&
          name.endsWith(SYSTEMD_SERVICE_SUFFIX),
      },
      {
        directory: join(args.dataDir, "systemd"),
        manager: "systemd-system",
        matches: (name) => name.endsWith(SYSTEMD_SERVICE_SUFFIX),
      },
    ];
  }

  return [];
}

function isMissingPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (isMissingPathError(error)) {
      return resolve(path);
    }

    throw error;
  }
}

async function listServiceFiles(
  directory: ServiceDirectory,
): Promise<string[]> {
  let names: string[];

  try {
    names = await readdir(directory.directory);
  } catch (error) {
    if (isMissingPathError(error)) {
      return [];
    }

    throw error;
  }

  return names
    .filter((name) => directory.matches(name))
    .sort()
    .map((name) => join(directory.directory, name));
}

export async function findMachineServiceFile(
  args: FindMachineServiceFileArgs,
): Promise<string | null> {
  const expectedDataDir = await canonicalPath(args.dataDir);

  for (const directory of serviceDirectories(args)) {
    for (const path of await listServiceFiles(directory)) {
      let content: string;

      try {
        content = await readFile(path, "utf8");
      } catch (error) {
        if (isMissingPathError(error)) {
          continue;
        }

        throw error;
      }

      const serviceDataDir = parseServiceDataDir(directory.manager, content);

      if (
        serviceDataDir !== null &&
        (await canonicalPath(serviceDataDir)) === expectedDataDir
      ) {
        return path;
      }
    }
  }

  return null;
}

export async function findMachineServiceDefinition(
  args: FindMachineServiceFileArgs,
): Promise<MachineServiceDefinition | null> {
  const expectedDataDir = await canonicalPath(args.dataDir);

  for (const directory of serviceDirectories(args)) {
    for (const path of await listServiceFiles(directory)) {
      let content: string;

      try {
        content = await readFile(path, "utf8");
      } catch (error) {
        if (isMissingPathError(error)) {
          continue;
        }

        throw error;
      }

      const parsed =
        directory.manager === "launchd"
          ? parseLaunchdPlist(content)
          : parseSystemdUnit(content, basename(path));

      const serviceDataDir = parsed?.environment[DATA_DIR_ENV_NAME];

      if (
        parsed === null ||
        serviceDataDir === undefined ||
        (await canonicalPath(serviceDataDir)) !== expectedDataDir
      ) {
        continue;
      }

      return {
        manager: directory.manager,
        path,
        unitName: parsed.unitName,
        programArguments: parsed.programArguments,
        environment: parsed.environment,
        content,
      };
    }
  }

  return null;
}
