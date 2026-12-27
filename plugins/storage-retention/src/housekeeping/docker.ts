import fs from "node:fs/promises";
import path from "node:path";
import {
  isFsMissing,
  parseBytesFromHuman,
  remainingMs,
  type NativeStageContext,
  type NativeStageOutcome,
} from "./types.js";

const DEFAULT_BUILD_CACHE_HOURS = 48;

const DEFAULT_IMAGE_HOURS = 168;

const DEFAULT_PROBE_TIMEOUT_MS = 5_000;

const DEFAULT_PRUNE_TIMEOUT_MS = 60_000;

export interface DockerStageOptions {
  dockerBinary?: string;
  dockerHost?: string;
  socketPaths?: readonly string[];
  buildCacheHours?: number;
  imageHours?: number;
  probeTimeoutMs?: number;
  pruneTimeoutMs?: number;
}

async function resolveDockerBinary(
  ctx: NativeStageContext,
  explicit?: string,
): Promise<string | null> {
  const candidates = explicit
    ? [explicit]
    : ctx.platform === "darwin"
      ? ["/opt/homebrew/opt/docker/bin/docker", "docker"]
      : ["docker"];

  for (const candidate of candidates) {
    if (!candidate.includes(path.sep)) return candidate;

    try {
      const stat = await fs.lstat(candidate);

      if (stat.isFile() || stat.isSymbolicLink()) return candidate;
    } catch (error) {
      if (!isFsMissing(error)) continue;
    }
  }

  return explicit?.includes(path.sep) ? null : "docker";
}

async function findActiveSocket(
  ctx: NativeStageContext,
  explicit?: readonly string[],
): Promise<string | null> {
  const candidates = explicit ?? [
    path.join(ctx.homeDir, ".colima", "default", "docker.sock"),
    "/var/run/docker.sock",
  ];

  for (const sock of candidates) {
    try {
      await fs.lstat(sock);

      return sock;
    } catch (error) {
      if (!isFsMissing(error)) continue;
    }
  }

  return null;
}

function parseReclaimedBytes(output: string): number | null {
  const match = /Total reclaimed space:\s*([^\r\n]+)/iu.exec(output);

  if (!match) return null;

  return parseBytesFromHuman(match[1]!);
}

function parseSystemDfReclaimable(output: string): number | null {
  let total = 0;
  let sawAny = false;

  for (const line of output.split(/\r?\n/u)) {
    const trimmed = line.trim();

    if (!trimmed) continue;

    try {
      const row = JSON.parse(trimmed) as {
        Type?: string;
        Reclaimable?: string;
      };

      if (row.Type === "Local Volumes" || row.Type === "Containers") continue;

      if (typeof row.Reclaimable === "string") {
        const parsed = parseBytesFromHuman(row.Reclaimable);

        if (parsed !== null) {
          total += parsed;
          sawAny = true;
        }
      }
    } catch {
      continue;
    }
  }

  return sawAny ? total : null;
}

export async function runDockerStage(
  ctx: NativeStageContext,
  options: DockerStageOptions = {},
): Promise<NativeStageOutcome> {
  const buildCacheHours = options.buildCacheHours ?? DEFAULT_BUILD_CACHE_HOURS;
  const imageHours = options.imageHours ?? DEFAULT_IMAGE_HOURS;
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const pruneTimeoutMs = options.pruneTimeoutMs ?? DEFAULT_PRUNE_TIMEOUT_MS;

  const socketPath = await findActiveSocket(ctx, options.socketPaths);
  const configuredHost = options.dockerHost;

  if (socketPath === null && !configuredHost) {
    return { status: "skipped_not_due", reason: "local-daemon-stopped" };
  }

  const docker = await resolveDockerBinary(ctx, options.dockerBinary);

  if (docker === null) {
    return { status: "skipped_not_due", reason: "docker-cli-absent" };
  }

  const env: NodeJS.ProcessEnv = configuredHost
    ? { ...process.env, DOCKER_HOST: configuredHost }
    : socketPath !== null
      ? { ...process.env, DOCKER_HOST: `unix://${socketPath}` }
      : process.env;

  const probe = await ctx.execCommand(
    docker,
    ["info", "--format", "{{.ServerVersion}}"],
    {
      timeoutMs: Math.min(probeTimeoutMs, Math.max(1_000, remainingMs(ctx))),
      env,
    },
  );

  if (probe.notFound) {
    return { status: "skipped_not_due", reason: "docker-cli-absent" };
  }

  if (
    probe.timedOut ||
    probe.exitCode !== 0 ||
    probe.stdout.trim().length === 0
  ) {
    return { status: "skipped_not_due", reason: "local-daemon-stopped" };
  }

  if (ctx.mode === "preview") {
    const df = await ctx.execCommand(
      docker,
      ["system", "df", "--format", "{{json .}}"],
      {
        timeoutMs: Math.min(pruneTimeoutMs, Math.max(1_000, remainingMs(ctx))),
        env,
      },
    );

    if (df.exitCode !== 0 || df.timedOut) {
      return {
        status: "skipped_not_due",
        reason: "docker-df-unavailable",
      };
    }

    const reclaimable = parseSystemDfReclaimable(df.stdout);

    if (reclaimable === null || reclaimable === 0) {
      return {
        status: "skipped_not_due",
        reason: "no-reclaimable-docker-cache",
      };
    }

    return {
      status: "complete",
      items: null,
      bytes: reclaimable,
      reason: `buildx/image reclaimable estimate (volumes/containers kept)`,
    };
  }

  let reclaimedTotal = 0;
  let allMeasured = true;
  let attempted = 0;
  let succeeded = 0;
  const notes: string[] = [];

  attempted++;

  const builderResult = await ctx.execCommand(
    docker,
    ["builder", "prune", "-f", "--filter", `until=${buildCacheHours}h`],
    {
      timeoutMs: Math.min(pruneTimeoutMs, Math.max(1_000, remainingMs(ctx))),
      env,
    },
  );

  if (builderResult.exitCode === 0 && !builderResult.timedOut) {
    succeeded++;

    const bytes = parseReclaimedBytes(
      builderResult.stdout + "\n" + builderResult.stderr,
    );

    if (bytes === null) allMeasured = false;
    else reclaimedTotal += bytes;
    notes.push("buildx-pruned");
  } else if (builderResult.timedOut) {
    notes.push("buildx-timeout");
    allMeasured = false;
  } else {
    notes.push(`buildx-exit-${builderResult.exitCode ?? "unknown"}`);
    allMeasured = false;
  }

  if (remainingMs(ctx) > 0) {
    attempted++;

    const imageResult = await ctx.execCommand(
      docker,
      ["image", "prune", "-f", "--filter", `until=${imageHours}h`],
      {
        timeoutMs: Math.min(pruneTimeoutMs, Math.max(1_000, remainingMs(ctx))),
        env,
      },
    );

    if (imageResult.exitCode === 0 && !imageResult.timedOut) {
      succeeded++;

      const bytes = parseReclaimedBytes(
        imageResult.stdout + "\n" + imageResult.stderr,
      );

      if (bytes === null) allMeasured = false;
      else reclaimedTotal += bytes;
      notes.push("images-pruned");
    } else if (imageResult.timedOut) {
      notes.push("images-timeout");
      allMeasured = false;
    } else {
      notes.push(`images-exit-${imageResult.exitCode ?? "unknown"}`);
      allMeasured = false;
    }
  }

  if (attempted > 0 && succeeded === 0) {
    return {
      status: "failed",
      reason: notes.join("; "),
      items: null,
      bytes: null,
    };
  }

  if (allMeasured && reclaimedTotal === 0) {
    return {
      status: "skipped_not_due",
      reason: "no-reclaimable-docker-cache",
    };
  }

  return {
    status: "complete",
    items: null,
    bytes: allMeasured ? reclaimedTotal : null,
    reason: notes.join("; "),
  };
}
