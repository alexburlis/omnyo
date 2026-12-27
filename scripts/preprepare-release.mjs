#!/usr/bin/env node
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { runManaged } from "./lib/release-review.mjs";
import {
  DEFAULT_MAC_PREPARE_LOCAL_MINUTES,
  macPrepareTimeoutMs,
} from "./lib/release-workers.mjs";
import { pruneReleaseStagingDir } from "./lib/release-retention.mjs";
import {
  prepareReleaseLane,
  releaseReleaseLaneLease,
} from "./release-lane.mjs";

const execFileAsync = promisify(execFile);

/**
 * Prepare only the Mac candidate from `origin/main` ahead of ship approval.
 * Never publishes or mutates external release feeds.
 */
export async function preprepareRelease(
  { commit, version, outDir, credentialOverlay, hostSigningOverlay, laneDir },
  io = { prepareReleaseLane, releaseReleaseLaneLease, runManaged },
) {
  if (!outDir || !isAbsolute(outDir)) {
    throw new Error("Expected absolute --out directory");
  }

  if (!credentialOverlay || !hostSigningOverlay) {
    throw new Error(
      "Both --credential-overlay and --host-signing-overlay are required",
    );
  }

  const startedAt = Date.now();
  const leaseOwner = "preprepare-release";
  const generationId = randomUUID();

  const lane = await io.prepareReleaseLane({
    commit,
    laneDir,
    leaseOwner,
    generationId,
    acquireLease: true,
  });

  let handoff = null;
  let primaryError = null;

  try {
    const shortSha = lane.commit.slice(0, 10);
    const publicDir = join(resolve(outDir), `${version}-${shortSha}-public`);

    await mkdir(publicDir, { recursive: true, mode: 0o700 });

    const prepareArgs = [
      "release:prepare",
      "--commit",
      lane.commit,
      "--version",
      version,
      "--output-dir",
      publicDir,
      "--credential-overlay",
      credentialOverlay,
      "--host-signing-overlay",
      hostSigningOverlay,
    ];

    const timeoutMs = macPrepareTimeoutMs(DEFAULT_MAC_PREPARE_LOCAL_MINUTES);

    if (io.execFileAsync && io.execFileAsync !== execFileAsync) {
      await io.execFileAsync("pnpm", prepareArgs, {
        cwd: lane.laneDir,
        maxBuffer: 32 * 1024 * 1024,
        timeout: timeoutMs,
      });
    } else {
      await (io.runManaged ?? runManaged)(
        lane.laneDir,
        "pnpm",
        prepareArgs,
        timeoutMs,
      );
    }

    handoff = {
      schema: 1,
      version,
      sourceCommit: lane.commit,
      publicDir,
      laneDir: lane.laneDir,
      preparedAt: new Date().toISOString(),
      elapsedMs: Date.now() - startedAt,
      published: false,
    };

    await writeFile(
      join(publicDir, "preprepare-handoff.json"),
      JSON.stringify(handoff, null, 2) + "\n",
      { mode: 0o600 },
    );
    await (io.pruneReleaseStagingDir ?? pruneReleaseStagingDir)(
      resolve(outDir),
      { protectPaths: [publicDir] },
    ).catch(() => null);
  } catch (error) {
    primaryError = error;
  }

  if (lane?.lease?.leaseId && io.releaseReleaseLaneLease) {
    try {
      await io.releaseReleaseLaneLease({
        laneDir: lane.laneDir,
        owner: leaseOwner,
        generationId,
        leaseId: lane.lease.leaseId,
      });
    } catch (releaseError) {
      if (primaryError === null) {
        throw releaseError;
      }

      if (typeof primaryError === "object") {
        primaryError.leaseReleaseError = releaseError;
      }
    }
  }

  if (primaryError !== null) {
    throw primaryError;
  }

  return handoff;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const { values } = parseArgs({
      options: {
        commit: { type: "string" },
        version: { type: "string" },
        out: { type: "string" },
        "lane-dir": { type: "string" },
        "credential-overlay": { type: "string" },
        "host-signing-overlay": { type: "string" },
      },
    });

    if (!values.version || !values.out) {
      throw new Error(
        "Usage: node scripts/preprepare-release.mjs --version VERSION --out ABSOLUTE_DIR --credential-overlay PATH --host-signing-overlay PATH [--commit FULL_SHA] [--lane-dir PATH]",
      );
    }

    const result = await preprepareRelease({
      commit: values.commit,
      version: values.version,
      outDir: values.out,
      laneDir: values["lane-dir"],
      credentialOverlay: values["credential-overlay"],
      hostSigningOverlay: values["host-signing-overlay"],
    });

    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    process.stderr.write((error?.message ?? String(error)) + "\n");
    process.exitCode = 1;
  }
}
