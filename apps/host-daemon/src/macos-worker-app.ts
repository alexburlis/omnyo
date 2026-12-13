import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { parse } from "yaml";
import { readRuntimeIdentity } from "@omnyo/server-archive";
import { z } from "zod";
import {
  PUBLIC_MAC_RELEASE_URL,
  FEED_NAME,
} from "@omnyo/config/public-mac-release";
import { parseReleaseVersion } from "@omnyo/config/release-version";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@omnyo/host-daemon-contract";

const run = promisify(execFile);

export const bundle = "/Applications/Omnyo.app";

export const executable = join(bundle, "Contents/MacOS/Omnyo");

const team = "Z7T4C33A35";

const identifier = "dev.omnyo.beta";

const requirement = `anchor apple generic and identifier "${identifier}" and certificate leaf[subject.OU] = "${team}"`;

export function parseWorkerMacRelease(text: string) {
  const feed = z
    .object({
      version: z.string().regex(/^\d+\.\d+\.\d+$/),
      files: z.tuple([
        z.object({
          url: z.string(),
          sha512: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
          size: z.number().int().positive().max(2_000_000_000),
        }),
      ]),
      omnyoPrivate: z.object({
        appId: z.literal(identifier),
        teamId: z.literal(team),
        runtimeVersion: z.string(),
        protocolVersion: z.literal(HOST_DAEMON_PROTOCOL_VERSION),
      }),
    })
    .parse(parse(text, { maxAliasCount: 0 }));

  const file = feed.files[0];

  if (
    parseReleaseVersion(feed.omnyoPrivate.runtimeVersion)?.numeric !==
      feed.version ||
    file.url !== `omnyo-${feed.version}-arm64.zip`
  )
    throw new Error("Incompatible Omnyo release");

  return { ...file, version: feed.version };
}

export async function installedApp() {
  const entry = await lstat(bundle).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

  if (entry && !entry.isDirectory())
    throw new Error("Unexpected app destination");

  return entry !== null;
}

export async function verifyWorkerApp(path = bundle, expectedVersion?: string) {
  const binary = join(path, "Contents/MacOS/Omnyo");
  const options = { timeout: 60_000 };

  if (!(await lstat(path)).isDirectory() || !(await lstat(binary)).isFile())
    throw new Error("Missing Omnyo executable");
  await run(
    "/usr/bin/codesign",
    ["--verify", "--deep", "--strict", "-R=" + requirement, path],
    options,
  );
  await run(
    "/usr/sbin/spctl",
    ["--assess", "--type", "execute", path],
    options,
  );
  const { stdout } = await run("/usr/bin/file", ["-b", binary], options);

  if (!stdout.includes(process.arch === "arm64" ? "arm64" : "x86_64"))
    throw new Error("Unsupported Omnyo architecture");

  const version = await run(
    "/usr/bin/plutil",
    [
      "-extract",
      "CFBundleShortVersionString",
      "raw",
      "-o",
      "-",
      join(path, "Contents/Info.plist"),
    ],
    options,
  );

  const runtime = await readRuntimeIdentity(
    join(path, "Contents/Resources/app.asar.unpacked/node_modules/omnyo-app"),
  );

  if (
    runtime.hostDaemonProtocolVersion !== HOST_DAEMON_PROTOCOL_VERSION ||
    parseReleaseVersion(runtime.runtimeVersion)?.numeric !==
      version.stdout.trim() ||
    (expectedVersion && version.stdout.trim() !== expectedVersion)
  )
    throw new Error("Incompatible Omnyo version");

  const supervisor = runtime.files.find(
    (entry) => entry.path === "dist/launchd-supervisor.mjs",
  );

  if (!supervisor) throw new Error("Missing signed supervisor");

  return supervisor.sha256;
}

export async function installWorkerApp() {
  if (process.arch !== "arm64" || (await installedApp()))
    throw new Error("Cannot install Omnyo here");

  const feed = await fetch(PUBLIC_MAC_RELEASE_URL + FEED_NAME, {
    signal: AbortSignal.timeout(30_000),
  });

  if (!feed.ok) throw new Error("No public release available");
  const file = parseWorkerMacRelease(await feed.text());
  const stage = await mkdtemp("/Applications/.omnyo-install-");

  try {
    const response = await fetch(PUBLIC_MAC_RELEASE_URL + file.url, {
      signal: AbortSignal.timeout(600_000),
    });

    if (!response.ok || !response.body) throw new Error("Download unavailable");
    const archive = join(stage, "release.zip");
    const output = await open(archive, "wx", 0o600);
    const digest = createHash("sha512");
    let bytes = 0;

    try {
      for await (const chunk of response.body) {
        bytes += chunk.length;

        if (bytes > file.size) throw new Error("Download too large");
        digest.update(chunk);
        await output.writeFile(chunk);
      }
    } finally {
      await output.close();
    }

    if (bytes !== file.size || digest.digest("base64") !== file.sha512)
      throw new Error("Download mismatch");
    await run("/usr/bin/ditto", ["-x", "-k", archive, stage], {
      timeout: 180_000,
    });
    const extracted = join(stage, "Omnyo.app");
    await verifyWorkerApp(extracted, file.version);

    if (await installedApp()) throw new Error("Omnyo already exists");
    await rename(extracted, bundle);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
