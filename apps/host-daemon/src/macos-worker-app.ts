import { execAbsoluteFileWithQos } from "./lib/exec-absolute-file.js";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, open, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { release } from "node:os";
import { parse } from "yaml";
import { readRuntimeIdentity } from "@omnyo/server-archive";
import { z } from "zod";
import {
  FEED_NAME,
  PUBLIC_MAC_APP_ID,
  PUBLIC_MAC_RELEASE_URL,
  PUBLIC_MAC_TEAM_ID,
} from "@omnyo/config/public-mac-release";
import { parseReleaseVersion } from "@omnyo/config/release-version";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@omnyo/host-daemon-contract";

import { standaloneBundle } from "./macos-permissions.js";

export const standaloneIdentifier = "dev.omnyo.worker";

const desktopBundle = "/Applications/Omnyo.app";

export const bundle =
  process.env.OMNYO_MACOS_APP_BUNDLE === standaloneBundle
    ? standaloneBundle
    : desktopBundle;

export type MacInstallMode = "worker" | "desktop";

export const currentMode: MacInstallMode =
  bundle === standaloneBundle ? "worker" : "desktop";

export const bundleForMode = (mode: MacInstallMode) =>
  mode === "worker" ? standaloneBundle : desktopBundle;

export const executableForMode = (mode: MacInstallMode) =>
  join(bundleForMode(mode), "Contents/MacOS/Omnyo");

export const executable = executableForMode(currentMode);

const team = PUBLIC_MAC_TEAM_ID;

const identifier = PUBLIC_MAC_APP_ID;

const standaloneRelease = {
  url: "https://github.com/alexburlis/omnyo/releases/download/macos-worker-v1.0.0/OmnyoWorker-1.0.0-macOS-universal.zip",
  version: "1.0.0",
  size: 243_163,
  sha512:
    "HGW8s/9LB825FYHAzEu5A6P2401QbQVPAaxYqyfeo2GaCyr/q1KLHUUqS6yoMjBilwUNZOi8ftO6Q8o17wZi0g==",
};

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

export async function installedApp(destination = bundle) {
  const entry = await lstat(destination).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );

  if (entry && !entry.isDirectory())
    throw new Error("Unexpected app destination");

  return entry !== null;
}

export async function verifyWorkerApp(path = bundle, expectedVersion?: string) {
  const standalone = basename(path) === basename(standaloneBundle);
  const requirement = `anchor apple generic and identifier "${standalone ? standaloneIdentifier : identifier}" and certificate leaf[subject.OU] = "${team}"`;
  const binary = join(path, "Contents/MacOS/Omnyo");
  const options = { timeout: 60_000 };

  if (!(await lstat(path)).isDirectory() || !(await lstat(binary)).isFile())
    throw new Error("Missing Omnyo executable");
  await execAbsoluteFileWithQos(
    "/usr/bin/codesign",
    ["--verify", "--deep", "--strict", "-R=" + requirement, path],
    options,
  );
  await execAbsoluteFileWithQos(
    "/usr/sbin/spctl",
    ["--assess", "--type", "execute", path],
    options,
  );

  const { stdout } = await execAbsoluteFileWithQos(
    "/usr/bin/file",
    ["-b", binary],
    options,
  );

  if (!stdout.includes(process.arch === "arm64" ? "arm64" : "x86_64"))
    throw new Error("Unsupported Omnyo architecture");

  const version = await execAbsoluteFileWithQos(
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

  if (expectedVersion && version.stdout.trim() !== expectedVersion)
    throw new Error("Incompatible Omnyo version");

  if (standalone) return { kind: "native" } as const;

  const runtime = await readRuntimeIdentity(
    join(path, "Contents/Resources/app.asar.unpacked/node_modules/omnyo-app"),
  );

  if (
    runtime.hostDaemonProtocolVersion !== HOST_DAEMON_PROTOCOL_VERSION ||
    parseReleaseVersion(runtime.runtimeVersion)?.numeric !==
      version.stdout.trim()
  )
    throw new Error("Incompatible Omnyo version");

  const supervisor = runtime.files.find(
    (entry) => entry.path === "dist/launchd-supervisor.mjs",
  );

  if (!supervisor) throw new Error("Missing signed supervisor");

  return { kind: "electron", sha256: supervisor.sha256 } as const;
}

export async function installStandaloneWorker(
  applications = dirname(standaloneBundle),
) {
  const destination = join(applications, basename(standaloneBundle));

  if (process.platform !== "darwin" || Number.parseInt(release(), 10) < 22)
    throw new Error("Omnyo Worker requires macOS 13 or later");

  if (!process.execPath.endsWith("/bin/node"))
    throw new Error("Use the official Node.js distribution");
  await execAbsoluteFileWithQos(
    "/usr/bin/codesign",
    [
      "--verify",
      '-R=anchor apple generic and identifier "node" and certificate leaf[subject.OU] = "HX7739G8FX"',
      process.execPath,
    ],
    { timeout: 30_000 },
  );

  if (await installedApp(destination)) {
    await verifyWorkerApp(destination);

    return;
  }

  await installRelease(destination, standaloneRelease);
}

export async function installWorkerApp(mode: MacInstallMode) {
  if (mode === "worker") return installStandaloneWorker();

  if (process.arch !== "arm64" || (await installedApp(desktopBundle)))
    throw new Error("Cannot install Omnyo here");

  const feed = await fetch(PUBLIC_MAC_RELEASE_URL + FEED_NAME, {
    signal: AbortSignal.timeout(30_000),
  });

  if (!feed.ok) throw new Error("No public release available");
  const file = parseWorkerMacRelease(await feed.text());
  await installRelease(desktopBundle, {
    ...file,
    url: PUBLIC_MAC_RELEASE_URL + file.url,
  });
}

async function installRelease(
  destination: string,
  file: typeof standaloneRelease,
) {
  const stage = await mkdtemp(join(dirname(destination), ".omnyo-install-"));

  try {
    const response = await fetch(file.url, {
      signal: AbortSignal.timeout(
        file === standaloneRelease ? 60_000 : 600_000,
      ),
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
    await execAbsoluteFileWithQos(
      "/usr/bin/ditto",
      ["-x", "-k", archive, stage],
      {
        timeout: 180_000,
      },
    );
    const extracted = join(stage, basename(destination));
    await verifyWorkerApp(extracted, file.version);

    if (await installedApp(destination))
      throw new Error("Omnyo already exists");
    await rename(extracted, destination);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
