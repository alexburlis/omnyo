import fs from "node:fs/promises";
import path from "node:path";
import {
  isEntryOlderThan,
  isFsMissing,
  isWithinRoot,
  measureEntryBytes,
  parseSummaryBytesFromHuman,
  remainingMs,
  type NativeStageContext,
  type NativeStageOutcome,
} from "./types.js";

const DEFAULT_MIN_AGE_MS = 7 * 24 * 60 * 60_000;

const DEFAULT_CLI_TIMEOUT_MS = 60_000;

export interface DevCachesOptions {
  minAgeMs?: number;
  /** Additional cache roots such as project `.next/cache` directories. */
  extraRoots?: readonly string[];
  /** Explicit pnpm store root override (contains `v10`, `v11`, etc.). */
  pnpmStoreRoot?: string;
  /** CLI invocation timeout in milliseconds. */
  cliTimeoutMs?: number;
}

function defaultPnpmStoreRoot(ctx: NativeStageContext): string {
  if (ctx.platform === "darwin")
    return path.join(ctx.homeDir, "Library", "pnpm", "store");

  if (ctx.platform === "win32")
    return path.join(ctx.homeDir, "AppData", "Local", "pnpm", "store");

  return path.join(ctx.homeDir, ".local", "share", "pnpm", "store");
}

function defaultCacheRoots(
  ctx: NativeStageContext,
  extraRoots: readonly string[],
): string[] {
  const npmRoot =
    ctx.platform === "win32"
      ? path.join(ctx.homeDir, "AppData", "Local", "npm-cache")
      : path.join(ctx.homeDir, ".npm");

  const roots = [
    path.join(npmRoot, "_cacache"),
    path.join(npmRoot, "_npx"),
    path.join(ctx.homeDir, ".gradle", "caches", "build-cache-1"),
    path.join(ctx.tempDir, "node-compile-cache"),
  ];

  if (ctx.uid !== null) {
    roots.push(path.join(ctx.tempDir, `tsx-${ctx.uid}`));
  }

  if (ctx.platform === "darwin") {
    roots.push(
      path.join(ctx.homeDir, "Library", "Developer", "Xcode", "DerivedData"),
    );
  }

  for (const extra of extraRoots) roots.push(extra);

  return [...new Set(roots)];
}

async function discoverGradleTransforms(homeDir: string): Promise<string[]> {
  const cachesDir = path.join(homeDir, ".gradle", "caches");
  let entries;

  try {
    entries = await fs.readdir(cachesDir, { withFileTypes: true });
  } catch (error) {
    if (isFsMissing(error)) return [];

    return [];
  }

  return entries
    .filter(
      (entry) => entry.isDirectory() && entry.name.startsWith("transforms-"),
    )
    .map((entry) => path.join(cachesDir, entry.name));
}

async function discoverPnpmStores(storeRoot: string): Promise<string[]> {
  const stores: string[] = [];
  const candidates = new Set<string>(["v10", "v11"]);

  try {
    const rootStat = await fs.lstat(storeRoot);

    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return [];

    const entries = await fs.readdir(storeRoot, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.isDirectory() && /^v\d+$/u.test(entry.name)) {
        candidates.add(entry.name);
      }
    }
  } catch (error) {
    if (!isFsMissing(error)) return [];
  }

  const ordered = [...candidates].sort();

  for (const version of ordered) {
    const storePath = path.join(storeRoot, version);

    try {
      const stat = await fs.lstat(storePath);

      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        stores.push(storePath);
      }
    } catch (error) {
      if (!isFsMissing(error)) continue;
    }
  }

  return stores;
}

export async function runDevCachesStage(
  ctx: NativeStageContext,
  options: DevCachesOptions = {},
): Promise<NativeStageOutcome> {
  const minAgeMs = options.minAgeMs ?? DEFAULT_MIN_AGE_MS;
  const cliTimeoutMs = options.cliTimeoutMs ?? DEFAULT_CLI_TIMEOUT_MS;
  const cutoffMs = ctx.now() - minAgeMs;

  const gradleTransforms = await discoverGradleTransforms(ctx.homeDir);

  const roots = [
    ...defaultCacheRoots(ctx, options.extraRoots ?? []),
    ...gradleTransforms,
  ];

  let items = 0;
  let bytes = 0;
  let skippedOpen = 0;
  let skippedYoung = 0;
  const cliNotes: string[] = [];
  const errors: string[] = [];

  for (const root of roots) {
    if (remainingMs(ctx) <= 0 || items >= ctx.budget.maxItems) break;

    let realRoot: string;

    try {
      const rootStat = await fs.lstat(root);

      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) continue;
      realRoot = await fs.realpath(root);
    } catch (error) {
      if (isFsMissing(error)) continue;
      errors.push(`${path.basename(root)}: ${(error as Error).message}`);
      continue;
    }

    let entries;

    try {
      entries = await fs.readdir(realRoot, { withFileTypes: true });
    } catch (error) {
      if (isFsMissing(error)) continue;
      errors.push(`${path.basename(root)}: ${(error as Error).message}`);
      continue;
    }

    for (const entry of entries) {
      if (remainingMs(ctx) <= 0 || items >= ctx.budget.maxItems) break;
      const entryPath = path.join(realRoot, entry.name);

      let stat;

      try {
        stat = await fs.lstat(entryPath);
      } catch (error) {
        if (isFsMissing(error)) continue;
        continue;
      }

      if (stat.isSymbolicLink()) continue;

      if (stat.mtimeMs > cutoffMs) {
        skippedYoung++;
        continue;
      }

      if (
        stat.isDirectory() &&
        !(await isEntryOlderThan(entryPath, cutoffMs, ctx.deadlineMs, ctx.now))
      ) {
        skippedYoung++;
        continue;
      }

      let realEntry: string;

      try {
        realEntry = await fs.realpath(entryPath);
      } catch (error) {
        if (isFsMissing(error)) continue;
        continue;
      }

      if (!isWithinRoot(realRoot, realEntry)) continue;

      let open = false;

      try {
        open = await ctx.hasOpenFiles(realEntry);
      } catch {
        open = true;
      }

      if (open) {
        skippedOpen++;
        continue;
      }

      const entryBytes = await measureEntryBytes(realEntry).catch(() => 0);

      if (bytes + entryBytes > ctx.budget.maxBytes && items > 0) break;

      if (ctx.mode === "apply") {
        try {
          await fs.rm(realEntry, { recursive: true, force: true });
        } catch (error) {
          if (!isFsMissing(error)) {
            errors.push(`${entry.name}: ${(error as Error).message}`);
            continue;
          }
        }
      }

      items++;
      bytes += entryBytes;
    }
  }

  // INVARIANT: Prune pnpm stores explicitly covering both v10 and v11 (and any vN present).
  const pnpmStoreRoot = options.pnpmStoreRoot ?? defaultPnpmStoreRoot(ctx);
  const pnpmStores = await discoverPnpmStores(pnpmStoreRoot);

  for (const storeDir of pnpmStores) {
    if (remainingMs(ctx) <= 0) break;
    const version = path.basename(storeDir);

    if (ctx.mode === "preview") {
      cliNotes.push(`pnpm-store-present:${version}`);
      continue;
    }

    const timeoutMs = Math.min(cliTimeoutMs, Math.max(1_000, remainingMs(ctx)));

    // SAFETY: Verify pnpm resolves this exact store version (pnpm 10 turns `.../v11` into `.../v11/v10`).
    const pathCheck = await ctx.execCommand(
      "pnpm",
      ["store", "path", "--store-dir", storeDir],
      { timeoutMs: Math.min(10_000, timeoutMs) },
    );

    if (pathCheck.notFound) {
      cliNotes.push("pnpm-unavailable");
      break;
    }

    const resolvedStore = pathCheck.stdout.trim();

    if (
      pathCheck.timedOut ||
      pathCheck.exitCode !== 0 ||
      resolvedStore.length === 0
    ) {
      cliNotes.push(`pnpm-path-unavailable:${version}`);
      continue;
    }

    if (path.resolve(resolvedStore) !== path.resolve(storeDir)) {
      cliNotes.push(`pnpm-version-mismatch:${version}`);
      continue;
    }

    const result = await ctx.execCommand(
      "pnpm",
      ["store", "prune", "--store-dir", storeDir],
      { timeoutMs },
    );

    if (result.notFound) {
      cliNotes.push("pnpm-unavailable");
      break;
    }

    if (result.timedOut) {
      cliNotes.push(`pnpm-timeout:${version}`);
      continue;
    }

    if (result.exitCode === 0) {
      cliNotes.push(`pnpm-pruned:${version}`);
    } else {
      errors.push(`pnpm ${version} exited ${result.exitCode ?? "unknown"}`);
    }
  }

  if (ctx.platform === "darwin" && remainingMs(ctx) > 0) {
    const brewArgs = ctx.mode === "preview" ? ["cleanup", "-n"] : ["cleanup"];

    const result = await ctx.execCommand("brew", brewArgs, {
      timeoutMs: Math.min(cliTimeoutMs, Math.max(1_000, remainingMs(ctx))),
    });

    if (!result.notFound) {
      if (result.timedOut) {
        cliNotes.push("brew-timeout");
      } else if (result.exitCode === 0) {
        const freed = parseSummaryBytesFromHuman(result.stdout);

        if (freed !== null && freed > 0) bytes += freed;
        cliNotes.push(ctx.mode === "preview" ? "brew-checked" : "brew-cleaned");
      } else {
        cliNotes.push(`brew-exit-${result.exitCode ?? "unknown"}`);
      }
    }
  }

  if (ctx.mode === "apply" && remainingMs(ctx) > 0) {
    const result = await ctx.execCommand("uv", ["cache", "prune"], {
      timeoutMs: Math.min(cliTimeoutMs, Math.max(1_000, remainingMs(ctx))),
    });

    if (!result.notFound) {
      if (result.timedOut) {
        cliNotes.push("uv-timeout");
      } else if (result.exitCode === 0) {
        const freed = parseSummaryBytesFromHuman(
          result.stdout + "\n" + result.stderr,
        );

        if (freed !== null && freed > 0) bytes += freed;
        cliNotes.push("uv-pruned");
      } else {
        cliNotes.push(`uv-exit-${result.exitCode ?? "unknown"}`);
      }
    }
  }

  if (
    errors.length > 0 &&
    items === 0 &&
    !cliNotes.some(
      (n) =>
        n.startsWith("pnpm-pruned:") ||
        n === "brew-cleaned" ||
        n === "uv-pruned",
    )
  ) {
    return {
      status: "failed",
      reason: errors.slice(0, 4).join("; "),
      items: 0,
      bytes: 0,
    };
  }

  const prunedCli = cliNotes.some(
    (note) =>
      note.startsWith("pnpm-pruned:") ||
      note === "brew-cleaned" ||
      note === "uv-pruned",
  );

  if (items === 0 && !prunedCli) {
    const reasons: string[] = [];

    if (skippedYoung > 0) reasons.push(`${skippedYoung}-young-under-7d`);

    if (skippedOpen > 0) reasons.push(`${skippedOpen}-open-files`);
    reasons.push(...cliNotes);

    return {
      status: "skipped_not_due",
      reason: reasons.length > 0 ? reasons.join(",") : "no-stale-dev-caches",
    };
  }

  const details: string[] = [];

  if (skippedOpen > 0) details.push(`${skippedOpen} open entries skipped`);

  if (skippedYoung > 0) details.push(`${skippedYoung} young entries kept`);
  details.push(...cliNotes);

  if (errors.length > 0)
    details.push(`warnings: ${errors.slice(0, 2).join("; ")}`);

  return {
    status: "complete",
    items,
    bytes,
    reason: details.length > 0 ? details.join("; ") : null,
  };
}
