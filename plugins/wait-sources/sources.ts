import type { CommandRun, PathFacts } from "./contract.js";

const TARGET_MAX = 400;

const MATCH_TEXT_MAX = 200;

const RESULT_MAX = 2000;

const HOST_ID = /^[A-Za-z0-9_-]{1,64}$/;

const WINDOWS_ABSOLUTE = /^[A-Za-z]:[\\/]/;

const COMMAND_NOT_RUNNABLE = new Map([
  [126, "the command is not executable (exit 126)"],
  [127, "the command was not found (exit 127)"],
]);

export interface HttpTarget {
  url: URL;
  text: string | null;
}

export interface HostTarget {
  hostId: string;
  value: string;
}

export interface GitContainsTarget {
  hostId: string;
  commit: string;
  ref: string;
  repoPath: string;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function failed<T>(error: string): Parsed<T> {
  return { ok: false, error };
}

function hasLineBreak(text: string): boolean {
  return /[\r\n]/.test(text);
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.goog",
  "metadata.google.internal",
  "instance-data",
]);

function parseIpv4Octets(
  value: string,
): [number, number, number, number] | null {
  const parts = value.split(".");

  if (parts.length !== 4) return null;
  const octets: number[] = [];

  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const number = Number(part);

    if (number > 255) return null;
    octets.push(number);
  }

  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function isBlockedIpv4Octets([a, b, c]: readonly [
  number,
  number,
  number,
  number,
]): boolean {
  if (a === 0 || a === 10 || a === 127) return true;

  if (a === 100 && b >= 64 && b <= 127) return true;

  if (a === 169 && b === 254) return true;

  if (a === 172 && b >= 16 && b <= 31) return true;

  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;

  if (a === 192 && b === 168) return true;

  if (a === 198 && (b === 18 || b === 19)) return true;

  if (a === 198 && b === 51 && c === 100) return true;

  if (a === 203 && b === 0 && c === 113) return true;

  return a >= 224;
}

function parseIpv6Groups(raw: string): number[] | null {
  let value = raw.toLowerCase();

  if (value.startsWith("[") && value.endsWith("]")) {
    value = value.slice(1, -1);
  }

  const zoneIndex = value.indexOf("%");

  if (zoneIndex !== -1) value = value.slice(0, zoneIndex);

  if (!value.includes(":")) return null;

  const halves = value.split("::");

  if (halves.length > 2) return null;

  const parseSide = (
    side: string,
    allowEmbeddedIpv4: boolean,
  ): number[] | null => {
    if (side === "") return [];
    const tokens = side.split(":");
    const groups: number[] = [];

    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]!;

      if (
        allowEmbeddedIpv4 &&
        index === tokens.length - 1 &&
        token.includes(".")
      ) {
        const ipv4 = parseIpv4Octets(token);

        if (ipv4 === null) return null;
        groups.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
        continue;
      }

      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      groups.push(Number.parseInt(token, 16));
    }

    return groups;
  };

  if (halves.length === 1) {
    const groups = parseSide(halves[0]!, true);

    return groups !== null && groups.length === 8 ? groups : null;
  }

  const left = parseSide(halves[0]!, false);
  const right = parseSide(halves[1]!, true);

  if (left === null || right === null) return null;
  const missing = 8 - left.length - right.length;

  if (missing < 1) return null;

  return [...left, ...Array<number>(missing).fill(0), ...right];
}

export function isBlockedIpAddress(address: string): boolean {
  const ipv4 = parseIpv4Octets(address);

  if (ipv4 !== null) return isBlockedIpv4Octets(ipv4);

  const groups = parseIpv6Groups(address);

  if (groups === null) return false;

  if (groups.every((group) => group === 0)) return true;

  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1)
    return true;

  const g0 = groups[0]!;
  const g1 = groups[1]!;

  if ((g0 & 0xfe00) === 0xfc00) return true;

  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true;

  if ((g0 & 0xff00) === 0xff00) return true;

  if (g0 === 0x0100 && g1 === 0 && groups[2] === 0 && groups[3] === 0)
    return true;

  if (g0 === 0x2001 && g1 === 0x0db8) return true;

  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    (groups[5] === 0xffff || groups[5] === 0)
  ) {
    return isBlockedIpv4Octets([
      groups[6]! >> 8,
      groups[6]! & 0xff,
      groups[7]! >> 8,
      groups[7]! & 0xff,
    ]);
  }

  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0xffff &&
    groups[5] === 0
  ) {
    return isBlockedIpv4Octets([
      groups[6]! >> 8,
      groups[6]! & 0xff,
      groups[7]! >> 8,
      groups[7]! & 0xff,
    ]);
  }

  if (
    g0 === 0x0064 &&
    g1 === 0xff9b &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0
  ) {
    return isBlockedIpv4Octets([
      groups[6]! >> 8,
      groups[6]! & 0xff,
      groups[7]! >> 8,
      groups[7]! & 0xff,
    ]);
  }

  if (g0 === 0x0064 && g1 === 0xff9b && groups[2] === 1) return true;

  return false;
}

export function isBlockedHttpHost(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/g, "");

  if (normalized === "") return true;

  if (
    BLOCKED_HOSTNAMES.has(normalized) ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal")
  )
    return true;

  return isBlockedIpAddress(normalized);
}

export function parseHttpTarget(target: string): Parsed<HttpTarget> {
  if (target.length > TARGET_MAX || hasLineBreak(target))
    return failed(`expected one line of at most ${TARGET_MAX} characters`);

  const hash = target.indexOf("#");
  const address = hash === -1 ? target : target.slice(0, hash);
  const text = hash === -1 ? null : target.slice(hash + 1);

  if (text !== null && (text === "" || text.length > MATCH_TEXT_MAX))
    return failed(`the text after # must be 1 to ${MATCH_TEXT_MAX} characters`);

  if (!URL.canParse(address)) return failed("expected an http or https URL");

  const url = new URL(address);

  if (url.protocol !== "http:" && url.protocol !== "https:")
    return failed("expected an http or https URL");

  if (url.username !== "" || url.password !== "")
    return failed("keep credentials out of the URL");

  if (isBlockedHttpHost(url.hostname))
    return failed(
      "private, loopback, link-local, and metadata URLs are not allowed",
    );

  return { ok: true, value: { url, text } };
}

export function parseHostTarget(
  target: string,
  what: string,
): Parsed<HostTarget> {
  if (target.length > TARGET_MAX || hasLineBreak(target))
    return failed(`expected one line of at most ${TARGET_MAX} characters`);

  const colon = target.indexOf(":");
  const hostId = colon === -1 ? "" : target.slice(0, colon);
  const value = colon === -1 ? "" : target.slice(colon + 1);

  if (!HOST_ID.test(hostId)) return failed(`expected <hostId>:<${what}>`);

  if (value.trim() === "") return failed(`expected <hostId>:<${what}>`);

  return { ok: true, value: { hostId, value } };
}

export function parseCapacityTarget(
  target: string,
): Parsed<HostTarget & { percent: number }> {
  const parsed = parseHostTarget(target, "capacity");

  if (!parsed.ok) return parsed;
  const { hostId, value } = parsed.value;
  const match = /^([1-9][0-9]?):(\/.*)$/u.exec(value);

  if (!match || !match[2] || value.includes("\0"))
    return failed("expected <hostId>:<1-99>:</absolute/path>");

  return {
    ok: true,
    value: { hostId, percent: Number(match[1]), value: match[2] },
  };
}

export function parseFileTarget(target: string): Parsed<HostTarget> {
  const parsed = parseHostTarget(target, "path");

  if (!parsed.ok) return parsed;

  return parsed.value.value.startsWith("/") ||
    WINDOWS_ABSOLUTE.test(parsed.value.value)
    ? parsed
    : failed("the path must be absolute");
}

const GIT_SHA40 = /^[0-9a-f]{40}$/u;

export function parseGitContainsTarget(
  target: string,
): Parsed<GitContainsTarget> {
  if (hasLineBreak(target) || target.length > TARGET_MAX)
    return failed(`expected one line of at most ${TARGET_MAX} characters`);

  const colon = target.indexOf(":");
  const hostId = colon === -1 ? "" : target.slice(0, colon);
  const rest = colon === -1 ? "" : target.slice(colon + 1);

  if (!HOST_ID.test(hostId))
    return failed("expected <hostId>:<40-char-sha>@<ref>:<absolute-repo-path>");

  const at = rest.indexOf("@");

  if (at === -1)
    return failed("expected <hostId>:<40-char-sha>@<ref>:<absolute-repo-path>");

  const commit = rest.slice(0, at);

  if (!GIT_SHA40.test(commit))
    return failed("expected a 40-character lowercase git commit SHA before @");

  const refAndPath = rest.slice(at + 1);
  const pathColon = refAndPath.indexOf(":");

  if (pathColon === -1)
    return failed("expected <hostId>:<40-char-sha>@<ref>:<absolute-repo-path>");

  const ref = refAndPath.slice(0, pathColon);
  const repoPath = refAndPath.slice(pathColon + 1);

  if (
    ref === "" ||
    ref.startsWith("-") ||
    /\s/.test(ref) ||
    ref.includes("..") ||
    ref.includes("~") ||
    ref.includes("^") ||
    ref.endsWith(".lock")
  )
    return failed(`invalid git ref "${ref}"`);

  if (!repoPath.startsWith("/") && !WINDOWS_ABSOLUTE.test(repoPath))
    return failed("the repository path must be absolute");

  return { ok: true, value: { hostId, commit, ref, repoPath } };
}

export function describeHttp(target: HttpTarget): string {
  const where = `${target.url.host}${target.url.pathname === "/" ? "" : target.url.pathname}`;

  return target.text === null
    ? `${where} answers`
    : `${where} shows "${target.text}"`;
}

export function httpResult(
  target: HttpTarget,
  status: number,
  body: string,
): string | null {
  if (status < 200 || status > 299) return null;

  if (target.text !== null && !body.includes(target.text)) return null;

  return target.text === null
    ? `${target.url.href} answered ${status}.`
    : `${target.url.href} answered ${status} and contains "${target.text}".`;
}

export function fileResult(
  target: HostTarget,
  facts: PathFacts,
): string | null {
  if (!facts.exists) return null;

  const detail = [
    facts.kind ?? "other",
    ...(facts.size === null || facts.kind !== "file"
      ? []
      : [`${facts.size} bytes`]),
    ...(facts.modifiedAt === null
      ? []
      : [`modified ${new Date(facts.modifiedAt).toISOString()}`]),
  ];

  return `${target.value} exists on ${target.hostId} (${detail.join(", ")}).`;
}

export type CommandOutcome =
  | { kind: "fired"; result: string }
  | { kind: "problem"; problem: string }
  | { kind: "waiting" };

export function commandOutcome(
  target: HostTarget,
  run: CommandRun,
): CommandOutcome {
  if (run.timedOut)
    return { kind: "problem", problem: "the command timed out" };

  const unrunnable =
    run.exitCode === null ? undefined : COMMAND_NOT_RUNNABLE.get(run.exitCode);

  if (unrunnable !== undefined) return { kind: "problem", problem: unrunnable };

  if (run.exitCode !== 0) return { kind: "waiting" };

  const output = run.stdout.trim();
  const head = `\`${target.value}\` succeeded on ${target.hostId}.`;

  return {
    kind: "fired",
    result: clip(output === "" ? head : `${head}\n${output}`, RESULT_MAX),
  };
}
