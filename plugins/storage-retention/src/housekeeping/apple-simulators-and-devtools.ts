import fs from "node:fs/promises";
import path from "node:path";
import {
  isEntryOlderThan,
  isFsMissing,
  isWithinRoot,
  measureEntryBytes,
  remainingMs,
  type NativeStageContext,
  type NativeStageOutcome,
} from "./types.js";

const DEFAULT_SIMULATOR_IDLE_HOURS = 48;

const DEFAULT_DEVTOOL_CACHE_MIN_AGE_MS = 7 * 24 * 60 * 60_000;

const SIMULATOR_UDID_PATTERN =
  /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/u;

export interface AppleSimulatorsOptions {
  simulatorIdleHours?: number;
  cacheMinAgeMs?: number;
  baselineNames?: ReadonlySet<string>;
  baselineUdids?: ReadonlySet<string>;
}

interface SimctlDevice {
  udid?: string;
  name?: string;
  state?: string;
  isAvailable?: boolean;
  lastBootedAt?: string;
}

interface SimctlListPayload {
  devices?: Record<string, SimctlDevice[]>;
}

/**
 * Clean non-baseline Shutdown iOS simulators idle >48h plus stale Android/Maestro caches.
 * Paired `iOS DeviceSupport`, `watchOS DeviceSupport`, and OS-retained `.dmg` assets are
 * intentionally excluded and never reported as `held`.
 */
export async function runAppleSimulatorsAndDevtoolsStage(
  ctx: NativeStageContext,
  options: AppleSimulatorsOptions = {},
): Promise<NativeStageOutcome> {
  if (ctx.platform !== "darwin") {
    return { status: "skipped_not_due", reason: "platform-not-darwin" };
  }

  const idleMs =
    (options.simulatorIdleHours ?? DEFAULT_SIMULATOR_IDLE_HOURS) * 3_600_000;

  const cacheMinAgeMs =
    options.cacheMinAgeMs ?? DEFAULT_DEVTOOL_CACHE_MIN_AGE_MS;

  const now = ctx.now();
  const simCutoffMs = now - idleMs;
  const cacheCutoffMs = now - cacheMinAgeMs;
  const baselineNames = options.baselineNames ?? new Set<string>();
  const baselineUdids = options.baselineUdids ?? new Set<string>();

  let items = 0;
  let bytes = 0;
  let skippedActive = 0;
  let skippedRecent = 0;
  let skippedOpen = 0;
  const notes: string[] = [];
  const errors: string[] = [];

  const simRoot = path.join(
    ctx.homeDir,
    "Library",
    "Developer",
    "CoreSimulator",
    "Devices",
  );

  const realSimRoot = await fs
    .lstat(simRoot)
    .then((info) =>
      info.isDirectory() && !info.isSymbolicLink()
        ? fs.realpath(simRoot)
        : null,
    )
    .catch(() => null);

  const simList = await ctx.execCommand(
    "xcrun",
    ["simctl", "list", "devices", "--json"],
    { timeoutMs: Math.min(15_000, Math.max(1_000, remainingMs(ctx))) },
  );

  if (
    realSimRoot !== null &&
    !simList.notFound &&
    !simList.timedOut &&
    simList.exitCode === 0
  ) {
    let payload: SimctlListPayload = {};

    try {
      payload = JSON.parse(simList.stdout) as SimctlListPayload;
    } catch {
      notes.push("simctl-json-unreadable");
    }

    const devices = Object.values(payload.devices ?? {}).flat();

    for (const device of devices) {
      if (remainingMs(ctx) <= 0 || items >= ctx.budget.maxItems) break;

      if (!device.udid || !device.name) continue;

      if (!SIMULATOR_UDID_PATTERN.test(device.udid)) {
        errors.push("invalid-simulator-udid");
        continue;
      }

      if (baselineUdids.has(device.udid) || baselineNames.has(device.name)) {
        continue;
      }

      if (device.state !== "Shutdown") {
        skippedActive++;
        continue;
      }

      if (device.lastBootedAt) {
        const bootedAt = Date.parse(device.lastBootedAt);

        if (Number.isFinite(bootedAt) && bootedAt > simCutoffMs) {
          skippedRecent++;
          continue;
        }
      }

      const deviceDir = path.join(realSimRoot, device.udid);

      let stat;

      try {
        stat = await fs.lstat(deviceDir);
      } catch (error) {
        if (isFsMissing(error)) continue;
        continue;
      }

      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;

      let realDeviceDir: string;

      try {
        realDeviceDir = await fs.realpath(deviceDir);
      } catch {
        continue;
      }

      if (!isWithinRoot(realSimRoot, realDeviceDir)) continue;

      if (
        stat.mtimeMs > simCutoffMs ||
        !(await isEntryOlderThan(
          realDeviceDir,
          simCutoffMs,
          ctx.deadlineMs,
          ctx.now,
        ))
      ) {
        skippedRecent++;
        continue;
      }

      let open = false;

      try {
        open = await ctx.hasOpenFiles(realDeviceDir);
      } catch {
        open = true;
      }

      if (open) {
        skippedOpen++;
        continue;
      }

      const size = await measureEntryBytes(realDeviceDir).catch(() => 0);

      if (bytes + size > ctx.budget.maxBytes && items > 0) break;

      if (ctx.mode === "apply") {
        const del = await ctx.execCommand(
          "xcrun",
          ["simctl", "delete", device.udid],
          { timeoutMs: Math.min(30_000, Math.max(1_000, remainingMs(ctx))) },
        );

        if (del.exitCode !== 0 || del.timedOut) {
          errors.push(`simctl-delete-failed:${device.udid.slice(0, 8)}`);
          continue;
        }
      }

      items++;
      bytes += size;
    }
  } else if (simList.notFound) {
    notes.push("simctl-absent");
  }

  // INVARIANT: Paired DeviceSupport and OS-retained .dmg assets are excluded and never held.
  const devtoolRoots = [
    path.join(ctx.homeDir, ".maestro", "tests"),
    path.join(ctx.homeDir, ".android", "cache"),
    path.join(ctx.homeDir, ".android", "build-cache"),
  ];

  for (const root of devtoolRoots) {
    if (remainingMs(ctx) <= 0 || items >= ctx.budget.maxItems) break;

    let realRoot: string;

    try {
      const rootStat = await fs.lstat(root);

      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) continue;
      realRoot = await fs.realpath(root);
    } catch (error) {
      if (isFsMissing(error)) continue;
      continue;
    }

    let entries;

    try {
      entries = await fs.readdir(realRoot, { withFileTypes: true });
    } catch (error) {
      if (isFsMissing(error)) continue;
      continue;
    }

    for (const entry of entries) {
      if (remainingMs(ctx) <= 0 || items >= ctx.budget.maxItems) break;
      const entryPath = path.join(realRoot, entry.name);

      // INVARIANT: Never touch or hold OS-retained .dmg assets.
      if (entry.name.toLowerCase().endsWith(".dmg")) continue;

      let stat;

      try {
        stat = await fs.lstat(entryPath);
      } catch (error) {
        if (isFsMissing(error)) continue;
        continue;
      }

      if (stat.isSymbolicLink()) continue;

      if (
        stat.mtimeMs > cacheCutoffMs ||
        (stat.isDirectory() &&
          !(await isEntryOlderThan(
            entryPath,
            cacheCutoffMs,
            ctx.deadlineMs,
            ctx.now,
          )))
      ) {
        skippedRecent++;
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

      const size = await measureEntryBytes(realEntry).catch(() => 0);

      if (bytes + size > ctx.budget.maxBytes && items > 0) break;

      if (ctx.mode === "apply") {
        try {
          await fs.rm(realEntry, { recursive: true, force: true });
        } catch (error) {
          if (!isFsMissing(error)) {
            errors.push(`rm-failed:${entry.name}`);
            continue;
          }
        }
      }

      items++;
      bytes += size;
    }
  }

  if (items === 0) {
    if (errors.length > 0) {
      return {
        status: "failed",
        reason: errors.slice(0, 4).join("; "),
        items: 0,
        bytes: 0,
      };
    }

    const reasons: string[] = [];

    if (skippedRecent > 0) reasons.push(`${skippedRecent}-recent`);

    if (skippedActive > 0) reasons.push(`${skippedActive}-booted-or-active`);

    if (skippedOpen > 0) reasons.push(`${skippedOpen}-open`);
    reasons.push(...notes);

    return {
      status: "skipped_not_due",
      reason:
        reasons.length > 0 ? reasons.join(",") : "no-stale-simulators-or-tools",
    };
  }

  const summary = [...notes];

  if (skippedActive > 0) summary.push(`${skippedActive} active skipped`);

  if (skippedOpen > 0) summary.push(`${skippedOpen} open skipped`);

  if (errors.length > 0)
    summary.push(`errors: ${errors.slice(0, 2).join("; ")}`);

  return {
    status: "complete",
    items,
    bytes,
    reason: summary.length > 0 ? summary.join("; ") : null,
  };
}
