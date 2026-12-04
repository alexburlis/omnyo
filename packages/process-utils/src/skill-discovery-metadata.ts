import fs from "node:fs/promises";
import path from "node:path";

const AUTHOR_KEYS = [
  "author",
  "authors",
  "creator",
  "publisher",
  "maintainer",
  "owner",
] as const;

const URL_AUTHOR_KEYS = ["source", "repository", "homepage"] as const;

const RESERVED_GITHUB_OWNERS = new Set([
  "orgs",
  "topics",
  "sponsors",
  "marketplace",
  "features",
  "settings",
  "explore",
  "apps",
  "about",
  "pricing",
  "enterprise",
  "login",
  "join",
]);

const GITHUB_REPO_PATTERN =
  /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/[^/\s]+/iu;

const LICENSE_FILE_NAMES = ["LICENSE.md", "LICENSE", "LICENSE.txt"] as const;

const COPYRIGHT_SYMBOL_PATTERN =
  /^[ \t]*Copyright[ \t]+(?:\([cC]\)|©)[ \t]*(?:\d{4}(?:[ \t]*[-–,][ \t]*\d{4})*[ \t]+)?([^\r\n]+)$/gmu;

const COPYRIGHT_YEAR_PATTERN =
  /^[ \t]*Copyright[ \t]+\d{4}(?:[ \t]*[-–,][ \t]*\d{4})*[ \t]+([^\r\n]+)$/gmu;

const PLACEHOLDER_HOLDER_PATTERN = /\[yyyy\]|\[name|<year|<name|<owner/iu;

const BOILERPLATE_HOLDER_PATTERN =
  /permission is hereby|owner or entity|copyright holder|authors or copyright|the software|this license|without warranty|notice/iu;

const MAX_AUTHORS = 6;

const MAX_AUTHOR_LENGTH = 120;

const MAX_LICENSE_HOLDERS = 4;

const MAX_LICENSE_HOLDER_LENGTH = 100;

const LICENSE_READ_BYTES = 2048;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeAuthorString(value: string): string | null {
  let normalized = value.trim();

  if (/^@[^\s]+$/u.test(normalized)) {
    normalized = normalized.slice(1).trim();
  }

  if (normalized.length === 0 || normalized.length > MAX_AUTHOR_LENGTH) {
    return null;
  }

  return normalized;
}

function appendUniqueAuthor(
  target: string[],
  seenLower: Set<string>,
  candidate: string | null,
  limit = MAX_AUTHORS,
): void {
  if (candidate === null || target.length >= limit) {
    return;
  }

  const trimmed = candidate.trim();

  if (trimmed.length === 0 || trimmed.length > MAX_AUTHOR_LENGTH) {
    return;
  }

  const key = trimmed.toLowerCase();

  if (seenLower.has(key)) {
    return;
  }

  seenLower.add(key);
  target.push(trimmed);
}

function extractAuthorsFromValue(
  value: unknown,
  target: string[],
  seenLower: Set<string>,
): void {
  if (typeof value === "string") {
    appendUniqueAuthor(target, seenLower, normalizeAuthorString(value));

    return;
  }

  if (Array.isArray(value)) {
    for (const entry of value) {
      if (target.length >= MAX_AUTHORS) {
        return;
      }

      if (typeof entry === "string") {
        appendUniqueAuthor(target, seenLower, normalizeAuthorString(entry));
        continue;
      }

      if (isPlainRecord(entry) && typeof entry.name === "string") {
        appendUniqueAuthor(
          target,
          seenLower,
          normalizeAuthorString(entry.name),
        );
      }
    }

    return;
  }

  if (isPlainRecord(value) && typeof value.name === "string") {
    appendUniqueAuthor(target, seenLower, normalizeAuthorString(value.name));
  }
}

function extractGitHubOwnerFromUrlValue(value: unknown): string | null {
  const rawUrl =
    typeof value === "string"
      ? value.trim()
      : isPlainRecord(value) && typeof value.url === "string"
        ? value.url.trim()
        : null;

  if (rawUrl === null) {
    return null;
  }

  const normalizedUrl = rawUrl.startsWith("git+") ? rawUrl.slice(4) : rawUrl;
  const match = GITHUB_REPO_PATTERN.exec(normalizedUrl);
  const owner = match?.[1];

  if (owner === undefined) {
    return null;
  }

  if (RESERVED_GITHUB_OWNERS.has(owner.toLowerCase())) {
    return null;
  }

  return owner;
}

export function extractFrontmatterAuthors(
  data: Record<string, unknown>,
): string[] {
  const authors: string[] = [];
  const seenLower = new Set<string>();
  const containers: Record<string, unknown>[] = [data];

  if (isPlainRecord(data.metadata)) {
    containers.push(data.metadata);
  }

  for (const container of containers) {
    for (const key of AUTHOR_KEYS) {
      extractAuthorsFromValue(container[key], authors, seenLower);
    }
  }

  for (const container of containers) {
    for (const key of URL_AUTHOR_KEYS) {
      appendUniqueAuthor(
        authors,
        seenLower,
        extractGitHubOwnerFromUrlValue(container[key]),
      );
    }
  }

  return authors;
}

function cleanCopyrightHolder(rawHolder: string): string | null {
  let holder = rawHolder.trim();
  let previous = "";

  while (holder !== previous) {
    previous = holder;
    holder = holder
      .replace(/[ \t]+all rights reserved\.?$/iu, "")
      .replace(/[ \t]*<[^>\s]+@[^>\s]+>$/u, "")
      .replace(/[ \t]*\(https?:\/\/[^)\s]+\)$/iu, "")
      .replace(/[.,;:\s]+$/u, "")
      .trim();
  }

  if (
    holder.length === 0 ||
    holder.length > MAX_LICENSE_HOLDER_LENGTH ||
    PLACEHOLDER_HOLDER_PATTERN.test(holder) ||
    BOILERPLATE_HOLDER_PATTERN.test(holder) ||
    !/\p{L}/u.test(holder)
  ) {
    return null;
  }

  return holder;
}

export function extractCopyrightHolders(licenseText: string): string[] {
  const holders: string[] = [];
  const seenLower = new Set<string>();

  for (const pattern of [COPYRIGHT_SYMBOL_PATTERN, COPYRIGHT_YEAR_PATTERN]) {
    pattern.lastIndex = 0;

    for (const match of licenseText.matchAll(pattern)) {
      const rawHolder = match[1];

      if (rawHolder === undefined) {
        continue;
      }

      appendUniqueAuthor(
        holders,
        seenLower,
        cleanCopyrightHolder(rawHolder),
        MAX_LICENSE_HOLDERS,
      );

      if (holders.length >= MAX_LICENSE_HOLDERS) {
        return holders;
      }
    }
  }

  return holders;
}

export async function readLicenseAuthors(
  skillDirPath: string,
  observePath?: (target: string) => Promise<void>,
): Promise<{ authors: string[]; licenseStamp: string }> {
  for (const fileName of LICENSE_FILE_NAMES) {
    const licensePath = path.join(skillDirPath, fileName);

    let stat;

    try {
      stat = await fs.lstat(licensePath);
    } catch {
      continue;
    }

    if (!stat.isFile() || stat.isSymbolicLink()) {
      continue;
    }

    await observePath?.(licensePath);

    try {
      const handle = await fs.open(licensePath, "r");

      try {
        const buffer = Buffer.alloc(LICENSE_READ_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const text = buffer.subarray(0, bytesRead).toString("utf8");

        return {
          authors: extractCopyrightHolders(text),
          licenseStamp: `${fileName}:${stat.size}:${stat.mtimeMs}`,
        };
      } finally {
        await handle.close();
      }
    } catch {
      return { authors: [], licenseStamp: "none" };
    }
  }

  return { authors: [], licenseStamp: "none" };
}

export function mergeSkillAuthors(
  ...groups: readonly (readonly string[])[]
): string[] {
  const merged: string[] = [];
  const seenLower = new Set<string>();

  for (const group of groups) {
    for (const entry of group) {
      appendUniqueAuthor(merged, seenLower, entry);
    }
  }

  return merged;
}

function validTimestampMs(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : undefined;
}

export function readSkillInstalledAtMs(
  dirStat: { birthtimeMs: number; mtimeMs: number },
  fileStat?: { birthtimeMs: number; mtimeMs: number },
): number | undefined {
  return (
    validTimestampMs(dirStat.birthtimeMs) ??
    validTimestampMs(fileStat?.birthtimeMs) ??
    validTimestampMs(fileStat?.mtimeMs) ??
    validTimestampMs(dirStat.mtimeMs)
  );
}
