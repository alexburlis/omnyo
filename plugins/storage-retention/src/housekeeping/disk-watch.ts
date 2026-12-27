import fs from "node:fs/promises";
import path from "node:path";
import {
  isFsMissing,
  isWithinRoot,
  remainingMs,
  type NativeStageContext,
  type NativeStageOutcome,
} from "./types.js";

const DEFAULT_PER_ROOT_TIMEOUT_MS = 10_000;

const DEFAULT_MIN_FREE_BYTES = 80 * 1024 ** 3;

export interface DiskWatchMeasurement {
  path: string;
  bytes: number | null;
  timedOut: boolean;
  durationMs: number;
  error: string | null;
}

export interface DiskWatchOptions {
  mountPath?: string;
  roots?: readonly string[];
  perRootTimeoutMs?: number;
  minFreeBytes?: number;
  /** Optional prior per-root durations to schedule shortest-first. */
  previousDurationsMs?: Readonly<Record<string, number>>;
  /** Optional override for root measurement (primarily for tests). */
  measureRoot?: (
    rootPath: string,
    timeoutMs: number,
    signal: AbortSignal,
  ) => Promise<number | null>;
}

/**
 * Normalize and deduplicate parent+child subtrees so a parent (e.g. `~/scratch`)
 * and its descendant (e.g. `~/scratch/omnyo/<id>--managed-cleanup`) are never double-walked.
 */
export function deduplicateRoots(roots: readonly string[]): {
  kept: string[];
  deduplicated: string[];
} {
  const normalized = [...new Set(roots.map((root) => path.resolve(root)))].sort(
    (a, b) => a.length - b.length || a.localeCompare(b),
  );

  const kept: string[] = [];
  const deduplicated: string[] = [];

  for (const candidate of normalized) {
    if (kept.some((parent) => isWithinRoot(parent, candidate))) {
      deduplicated.push(candidate);
    } else {
      kept.push(candidate);
    }
  }

  return { kept, deduplicated };
}

const KNOWN_HEAVY_BASENAMES = new Set([
  "scratch",
  "worktrees",
  "projects",
  "Developer",
  "Application Support",
  "Containers",
]);

/**
 * Order roots shortest-first using previous durations when known, falling back
 * to putting fast/shallow roots ahead of heavy trees so heavy trees never starve fast checks.
 */
export function scheduleRoots(
  roots: readonly string[],
  previousDurationsMs: Readonly<Record<string, number>> = {},
): string[] {
  const weight = (root: string): number => {
    const known = previousDurationsMs[root];

    if (known !== undefined && Number.isFinite(known) && known >= 0) {
      return known;
    }

    const base = path.basename(root);

    return KNOWN_HEAVY_BASENAMES.has(base) ? 100_000 : 1_000;
  };

  const sorted = [...roots].sort(
    (a, b) => weight(a) - weight(b) || a.localeCompare(b),
  );

  const fast: string[] = [];
  const slow: string[] = [];

  for (const root of sorted) {
    if (weight(root) >= 10_000) slow.push(root);
    else fast.push(root);
  }

  const ordered: string[] = [...fast, ...slow];

  return ordered;
}

function defaultWatchRoots(ctx: NativeStageContext): string[] {
  const roots = [
    path.join(ctx.homeDir, ".omnyo"),
    path.join(ctx.homeDir, ".cache"),
    path.join(ctx.homeDir, ".colima"),
    path.join(ctx.homeDir, ".gradle"),
    path.join(ctx.homeDir, ".npm"),
    path.join(ctx.homeDir, "projects"),
    path.join(ctx.homeDir, "scratch"),
    path.join(ctx.homeDir, "worktrees"),
    ctx.tempDir,
  ];

  if (ctx.platform === "darwin") {
    roots.push(
      path.join(ctx.homeDir, "Library", "pnpm", "store"),
      path.join(ctx.homeDir, "Library", "Developer"),
      path.join(ctx.homeDir, "Library", "Android"),
    );
  } else if (ctx.platform === "linux") {
    roots.push(path.join(ctx.homeDir, ".local", "share", "pnpm", "store"));
  }

  return roots;
}

async function defaultMeasureRoot(
  ctx: NativeStageContext,
  rootPath: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<{ bytes: number | null; timedOut: boolean; error: string | null }> {
  try {
    await fs.lstat(rootPath);
  } catch (error) {
    if (isFsMissing(error)) {
      return { bytes: 0, timedOut: false, error: null };
    }

    return { bytes: null, timedOut: false, error: (error as Error).message };
  }

  if (ctx.platform === "win32") {
    return { bytes: null, timedOut: false, error: null };
  }

  const result = await ctx.execCommand("du", ["-sk", "--", rootPath], {
    timeoutMs,
    signal,
  });

  if (result.timedOut) {
    return { bytes: null, timedOut: true, error: "timeout" };
  }

  const firstLine = result.stdout.trim().split(/\r?\n/u)[0] ?? "";
  const match = /^(\d+)\s+/u.exec(firstLine);

  if (match) {
    return {
      bytes: Number(match[1]) * 1024,
      timedOut: false,
      error: null,
    };
  }

  return {
    bytes: null,
    timedOut: false,
    error:
      result.exitCode === 0
        ? "unparsed-du-output"
        : `du-exit-${result.exitCode ?? "unknown"}`,
  };
}

export async function runDiskWatchStage(
  ctx: NativeStageContext,
  options: DiskWatchOptions = {},
): Promise<{
  outcome: NativeStageOutcome;
  measurements: DiskWatchMeasurement[];
  deduplicated: string[];
  freeBytes: number | null;
  totalBytes: number | null;
}> {
  const mountPath = options.mountPath ?? ctx.homeDir;

  const perRootTimeoutMs =
    options.perRootTimeoutMs ?? DEFAULT_PER_ROOT_TIMEOUT_MS;

  const minFreeBytes = options.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES;

  let freeBytes: number | null = null;
  let totalBytes: number | null = null;

  try {
    const stats = await fs.statfs(mountPath);
    freeBytes = Number(stats.bavail) * Number(stats.bsize);
    totalBytes = Number(stats.blocks) * Number(stats.bsize);
  } catch (error) {
    return {
      outcome: {
        status: "failed",
        reason: `statfs failed for ${mountPath}: ${(error as Error).message}`,
        items: 0,
        bytes: 0,
      },
      measurements: [],
      deduplicated: [],
      freeBytes: null,
      totalBytes: null,
    };
  }

  const { kept, deduplicated } = deduplicateRoots(
    options.roots ?? defaultWatchRoots(ctx),
  );

  const scheduled = scheduleRoots(kept, options.previousDurationsMs);

  const measurements: DiskWatchMeasurement[] = [];

  for (const root of scheduled) {
    const budgetLeft = remainingMs(ctx);

    if (budgetLeft <= 0) break;

    const rootTimeoutMs = Math.min(perRootTimeoutMs, budgetLeft);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), rootTimeoutMs);
    const started = ctx.now();

    try {
      if (options.measureRoot) {
        const probe = options
          .measureRoot(root, rootTimeoutMs, controller.signal)
          .catch((error: unknown) => {
            if (controller.signal.aborted) return null;

            throw error;
          });

        const result = await Promise.race([
          probe,
          new Promise<never>((_resolve, reject) => {
            controller.signal.addEventListener(
              "abort",
              () => reject(new Error("timeout")),
              { once: true },
            );
          }),
        ]);

        measurements.push({
          path: root,
          bytes: result,
          timedOut: false,
          durationMs: Math.max(0, ctx.now() - started),
          error: null,
        });
      } else {
        const result = await defaultMeasureRoot(
          ctx,
          root,
          rootTimeoutMs,
          controller.signal,
        );

        measurements.push({
          path: root,
          bytes: result.bytes,
          timedOut: result.timedOut,
          durationMs: Math.max(0, ctx.now() - started),
          error: result.error,
        });
      }
    } catch (error) {
      const timedOut =
        controller.signal.aborted ||
        (error instanceof Error && error.message === "timeout");

      measurements.push({
        path: root,
        bytes: null,
        timedOut,
        durationMs: Math.max(0, ctx.now() - started),
        error: timedOut ? "timeout" : (error as Error).message,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  const timedOutCount = measurements.filter((m) => m.timedOut).length;
  const freeGiB = (freeBytes / 1024 ** 3).toFixed(1);
  const lowSpace = freeBytes < minFreeBytes;

  const summary = [
    `free=${freeGiB}GiB`,
    `measured=${measurements.length}/${scheduled.length}`,
    ...(deduplicated.length > 0 ? [`deduplicated=${deduplicated.length}`] : []),
    ...(timedOutCount > 0 ? [`timed_out=${timedOutCount}`] : []),
    ...(lowSpace ? [`low_space=true`] : []),
  ].join(" ");

  return {
    outcome: {
      status: "complete",
      items: 0,
      bytes: 0,
      reason: summary,
    },
    measurements,
    deduplicated,
    freeBytes,
    totalBytes,
  };
}
