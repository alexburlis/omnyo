import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import {
  isFsMissing,
  isWithinRoot,
  remainingMs,
  type NativeStageContext,
  type NativeStageOutcome,
} from "./types.js";

const DEFAULT_LOG_AGE_MS = 7 * 24 * 60 * 60_000;

const ROTATED_STDIO_LOG_PATTERN = /^.*-stdio\.[1-9]\d*\.log$/u;

export interface ClosedLogsOptions {
  logsDir?: string;
  minAgeMs?: number;
}

export async function runClosedLogsStage(
  ctx: NativeStageContext,
  options: ClosedLogsOptions = {},
): Promise<NativeStageOutcome> {
  const logsDir = options.logsDir ?? path.join(ctx.homeDir, ".omnyo", "logs");
  const minAgeMs = options.minAgeMs ?? DEFAULT_LOG_AGE_MS;
  const cutoffMs = ctx.now() - minAgeMs;

  let realDir: string;

  try {
    const dirStat = await fs.lstat(logsDir);

    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      return { status: "skipped_not_due", reason: "logs-directory-absent" };
    }

    realDir = await fs.realpath(logsDir);
  } catch (error) {
    if (isFsMissing(error)) {
      return { status: "skipped_not_due", reason: "logs-directory-absent" };
    }

    return {
      status: "failed",
      reason: `Could not inspect logs directory: ${(error as Error).message}`,
      items: 0,
      bytes: 0,
    };
  }

  let entries;

  try {
    entries = await fs.readdir(realDir, { withFileTypes: true });
  } catch (error) {
    return {
      status: "failed",
      reason: `Could not read logs directory: ${(error as Error).message}`,
      items: 0,
      bytes: 0,
    };
  }

  let items = 0;
  let savedBytes = 0;
  let eligibleBytes = 0;
  let skippedYoung = 0;
  let skippedOpen = 0;
  let skippedExisting = 0;
  const errors: string[] = [];

  for (const entry of entries) {
    if (remainingMs(ctx) <= 0 || items >= ctx.budget.maxItems) break;

    if (!ROTATED_STDIO_LOG_PATTERN.test(entry.name)) continue;

    const logPath = path.join(realDir, entry.name);

    let stat;

    try {
      stat = await fs.lstat(logPath);
    } catch (error) {
      if (isFsMissing(error)) continue;
      continue;
    }

    if (!stat.isFile() || stat.isSymbolicLink()) continue;

    if (stat.mtimeMs > cutoffMs) {
      skippedYoung++;
      continue;
    }

    let realLog: string;

    try {
      realLog = await fs.realpath(logPath);
    } catch (error) {
      if (isFsMissing(error)) continue;
      continue;
    }

    if (!isWithinRoot(realDir, realLog)) continue;

    const gzPath = `${realLog}.gz`;

    const gzExists = await fs
      .lstat(gzPath)
      .then(() => true)
      .catch((error: unknown) => {
        if (isFsMissing(error)) return false;

        return true;
      });

    if (gzExists) {
      skippedExisting++;
      continue;
    }

    let open = false;

    try {
      open = await ctx.hasOpenFiles(realLog);
    } catch {
      open = true;
    }

    if (open) {
      skippedOpen++;
      continue;
    }

    if (ctx.mode === "preview") {
      items++;
      eligibleBytes += stat.size;
      continue;
    }

    const tmpPath = `${gzPath}.tmp-${randomUUID()}`;

    try {
      await pipeline(
        createReadStream(realLog),
        createGzip({ level: 6 }),
        createWriteStream(tmpPath, { flags: "wx" }),
      );
      await fs.utimes(tmpPath, stat.atime, stat.mtime);
      const gzStat = await fs.lstat(tmpPath);
      await fs.rename(tmpPath, gzPath);
      const afterStat = await fs.lstat(realLog).catch(() => null);

      const unchanged =
        afterStat !== null &&
        !afterStat.isSymbolicLink() &&
        afterStat.isFile() &&
        afterStat.dev === stat.dev &&
        afterStat.ino === stat.ino &&
        afterStat.size === stat.size &&
        afterStat.mtimeMs === stat.mtimeMs;

      if (!unchanged || (await ctx.hasOpenFiles(realLog).catch(() => true))) {
        skippedOpen++;
        continue;
      }

      await fs.unlink(realLog);
      items++;
      savedBytes += Math.max(0, stat.size - gzStat.size);
    } catch (error) {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      errors.push(`${entry.name}: ${(error as Error).message}`);
    }
  }

  if (items === 0) {
    if (errors.length > 0) {
      return {
        status: "failed",
        reason: errors.slice(0, 3).join("; "),
        items: 0,
        bytes: 0,
      };
    }

    const reasons: string[] = [];

    if (skippedYoung > 0) reasons.push(`${skippedYoung}-young-under-7d`);

    if (skippedOpen > 0) reasons.push(`${skippedOpen}-open-files`);

    if (skippedExisting > 0) reasons.push(`${skippedExisting}-already-gzipped`);

    return {
      status: "skipped_not_due",
      reason: reasons.length > 0 ? reasons.join(",") : "no-logs-older-than-7d",
    };
  }

  const notes: string[] = [];

  if (skippedYoung > 0) notes.push(`${skippedYoung} young logs kept`);

  if (skippedOpen > 0) notes.push(`${skippedOpen} open logs skipped`);

  if (errors.length > 0) notes.push(`errors: ${errors.slice(0, 2).join("; ")}`);

  return {
    status: "complete",
    items,
    bytes: ctx.mode === "preview" ? eligibleBytes : savedBytes,
    reason: notes.length > 0 ? notes.join("; ") : null,
  };
}
