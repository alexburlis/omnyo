import { lstat, readFile, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { isNewerSemver } from "../packages/config/src/release-version.mjs";
import { withBuildQueue } from "./build-queue.mjs";
import { planReleaseChannels } from "./release-channel-plan.mjs";
import { verifyCompanions } from "./lib/release-candidate-inputs.mjs";
import { writeAtomicRecord } from "./lib/release-record.mjs";
import { readReleaseIdentity } from "./public-mac-release.mjs";
import { verifyHostArtifactDist } from "./public-runtime-checkpoint.mjs";
import {
  gitAt,
  origin,
  privateDirectory,
  readJson,
  root,
  run,
  sha,
  writeJson,
} from "./lib/release-review.mjs";

export const DAILY_QUEUE_OPTIONS = Object.freeze({
  label: "daily-native",
  build: true,
  preemptible: false,
});

export const DEFAULT_MIN_FREE_HEADROOM_BYTES = 16 * 1024 ** 3;

const ledger = join(
  homedir(),
  "Library/Application Support/omnyo-private-releases/daily-native",
);

const calendar = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const platforms = ["windows", "linux", "android"];

async function inspect({ commit, platform }) {
  if (process.platform !== "darwin")
    throw new Error("Run daily builds from the release Mac");
  const git = gitAt(root);

  const [main, head, dirty, remote] = await Promise.all([
    git("ls-remote", "--exit-code", "origin", "refs/heads/main"),
    git("rev-parse", "HEAD"),
    git("status", "--porcelain"),
    git("remote", "get-url", "origin"),
  ]);

  if (
    remote !== origin ||
    main.split(/\s/u)[0] !== commit ||
    head !== commit ||
    dirty
  )
    throw new Error("Expected clean current main");

  const plan = await planReleaseChannels({
    sourceDirectory: root,
    head: commit,
    platforms: platform,
    relayBase: commit,
    publicMacBase: commit,
  });

  return {
    version: plan.version,
    ...plan.channels.find((c) => c.id === "public-" + platform),
  };
}

async function existingParent(path) {
  let current = resolve(path);

  for (;;) {
    try {
      await lstat(current);

      return current;
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw error;
      }

      const parent = dirname(current);

      if (parent === current) {
        return current;
      }

      current = parent;
    }
  }
}

export async function preflightDailyBuild({
  platform,
  version,
  receipt,
  repoRoot = root,
  minFreeHeadroomBytes = DEFAULT_MIN_FREE_HEADROOM_BYTES,
  publicKeys,
}) {
  const probeDir = await existingParent(dirname(receipt));
  const stats = await statfs(probeDir, { bigint: true });
  const freeBytes = stats.bavail * stats.bsize;

  if (freeBytes < BigInt(minFreeHeadroomBytes)) {
    throw new Error(
      `Insufficient free disk headroom (${freeBytes} bytes < ${minFreeHeadroomBytes} bytes) for daily ${platform} build`,
    );
  }

  if (platform === "windows" || platform === "linux") {
    const identity = await readReleaseIdentity({
      root: repoRoot,
      effects: { readText: (path) => readFile(path, "utf8") },
    });

    if (identity.version !== version) {
      throw new Error(
        `Release identity version mismatch (${identity.version} !== ${version})`,
      );
    }

    const distDir = join(repoRoot, "packages", "omnyo-app", "dist");

    await verifyHostArtifactDist({
      distDir,
      identity,
      ...(publicKeys ? { publicKeys } : {}),
      requireRuntimeIdentity: true,
    });
  }
}

const production = {
  ledger,
  now: Date.now,
  inspect,
  preflight: preflightDailyBuild,
  verifyCompanions,
  env: process.env,
  build: ([command, ...args], slot) =>
    run(root, command, args, 2 * 60 * 60 * 1000, {
      ...process.env,
      OMNYO_DAILY_NATIVE_CLAIM: slot,
    }),
};

export async function requireDailyClaim(
  { platform, commit, version, receipt },
  dir = ledger,
  env = process.env,
) {
  const slot = env.OMNYO_DAILY_NATIVE_CLAIM;
  const ticket = env.OMNYO_BUILD_QUEUE_HELD;

  if (!ticket || !slot || dirname(slot) !== dir)
    throw new Error("Run the builder through scripts/daily-native.mjs");

  const claim = await readJson(slot);

  if (
    claim.ticket !== ticket ||
    claim.platform !== platform ||
    claim.commit !== commit ||
    claim.version !== version ||
    claim.receipt !== receipt ||
    slot !== join(dir, platform + "-" + claim.day + ".json")
  )
    throw new Error("Builder does not match the daily claim");
}

export async function buildDaily(input, io = production) {
  const { commit, platform, receipt, command } = input;

  if (
    !platforms.includes(platform) ||
    !sha.test(commit) ||
    !command?.[0] ||
    !receipt
  )
    throw new Error(
      "Expected --platform windows|linux|android --commit SHA --receipt PATH -- BUILDER [ARGS...]",
    );
  const { status, version, liveVersion } = await io.inspect(input);

  if (status === "skip") return { status: "unchanged", platform };

  if (status !== "required" || !isNewerSemver(version, liveVersion))
    throw new Error("Require a verified baseline and newer release version");
  await privateDirectory(io.ledger, true);
  await privateDirectory(dirname(receipt));
  let day = calendar.format(io.now());
  let slot = join(io.ledger, platform + "-" + day + ".json");
  const ticket = io.env.OMNYO_BUILD_QUEUE_HELD;

  if (!ticket) throw new Error("Daily builds require the build queue");

  try {
    await lstat(receipt);
    throw new Error("Expected a fresh receipt path");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  try {
    await lstat(slot);

    return { status: "deferred", platform, day };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  if (typeof io.preflight === "function") {
    await io.preflight(
      { platform, commit, version, receipt },
      { version, liveVersion },
    );
  }

  const claimDay = calendar.format(io.now());

  if (claimDay !== day) {
    day = claimDay;
    slot = join(io.ledger, platform + "-" + day + ".json");

    try {
      await lstat(slot);

      return { status: "deferred", platform, day };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  const claim = { day, platform, commit, version };

  try {
    await writeAtomicRecord(
      slot,
      JSON.stringify({ ...claim, ticket, receipt }),
      {
        exclusive: true,
      },
    );
  } catch (error) {
    if (error.code === "EEXIST") return { status: "deferred", platform, day };
    throw error;
  }

  await io.build(command, slot);

  const [group] = await io.verifyCompanions({
    commit,
    version,
    companionsDir: dirname(receipt),
    [platform + "Receipt"]: receipt,
  });

  if (group.tag !== platform || !/^[a-f0-9]{64}$/u.test(group.receiptSha256))
    throw new Error("Invalid daily build receipt");
  const proof = { ...claim, receiptSha256: group.receiptSha256 };
  await writeJson(join(io.ledger, group.receiptSha256 + ".json"), proof, true);

  return { ...proof, status: "verified" };
}

export async function requireDailyProof(
  { commit, version },
  groups,
  dir = ledger,
) {
  await privateDirectory(dir);

  for (const { tag, receiptSha256 } of groups) {
    if (!platforms.includes(tag) || !/^[a-f0-9]{64}$/u.test(receiptSha256))
      throw new Error("Invalid daily identity");
    const proof = await readJson(join(dir, receiptSha256 + ".json"));

    if (
      !/^\d{4}-\d{2}-\d{2}$/u.test(proof.day) ||
      proof.receiptSha256 !== receiptSha256
    )
      throw new Error("Invalid daily proof");
    const claim = await readJson(join(dir, tag + "-" + proof.day + ".json"));

    for (const entry of [claim, proof])
      if (
        entry.platform !== tag ||
        entry.day !== proof.day ||
        entry.commit !== commit ||
        entry.version !== version
      )
        throw new Error("Daily build identity changed");
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const string = { type: "string" };

  const { values, positionals } = parseArgs({
    options: { platform: string, commit: string, receipt: string },
    allowPositionals: true,
  });

  try {
    const result = await withBuildQueue(
      { ...DAILY_QUEUE_OPTIONS, cwd: root },
      () => buildDaily({ ...values, command: positionals }),
    );

    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(
      error.cmd
        ? "Daily command failed. Inspect build evidence before proceeding."
        : error.message,
    );
    process.exitCode = 1;
  }
}
