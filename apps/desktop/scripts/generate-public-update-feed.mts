import { createDesktopReleaseConfig } from "./desktop-release-channel.mjs";
import { readPublicFeedSourceCommit } from "./public-update-feed-source.mjs";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { stringify } from "yaml";
import {
  FEED_NAME,
  LINUX_FEED_NAMES,
  WINDOWS_FEED_NAMES,
} from "@omnyo/config/public-mac-release";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@omnyo/host-daemon-contract";
import {
  inspectDownloadedPrivateLinuxUpdate,
  inspectInstalledPrivateLinuxUpdate,
} from "../src/private-linux-update-artifact.js";
import {
  inspectDownloadedPrivateUpdate,
  inspectInstalledPrivateUpdate,
  verifyPrivateUpdateArchiveMatchesApp,
} from "../src/private-update-artifact.js";
import {
  PRIVATE_UPDATE_TEAM_ID,
  type PrivateReleaseInfo,
} from "../src/private-update-config.js";
import {
  inspectDownloadedPrivateWindowsUpdate,
  inspectInstalledPrivateWindowsUpdate,
} from "../src/private-windows-update-artifact.js";

const args = process.argv.slice(2);

let gate = "arguments";

function optionalArgument(name: string): string | null {
  const position = args.indexOf(name);

  if (position < 0) return null;
  const value = args[position + 1];

  if (value === undefined)
    throw new Error(`Missing value for required argument ${name}`);

  return value;
}

function argument(name: string): string {
  const value = optionalArgument(name);

  if (value === null)
    throw new Error("Required public feed producer argument is missing");

  return value;
}

async function computeSha512(file: string) {
  const beforeStat = await stat(file, { bigint: true });
  const hash = createHash("sha512");

  for await (const chunk of createReadStream(file)) hash.update(chunk);

  const sha512 = hash.digest("base64");
  const afterStat = await stat(file, { bigint: true });

  const preverifiedSha512 =
    beforeStat.dev === afterStat.dev &&
    beforeStat.ino === afterStat.ino &&
    beforeStat.size === afterStat.size &&
    beforeStat.mtimeNs === afterStat.mtimeNs &&
    beforeStat.ctimeNs === afterStat.ctimeNs
      ? {
          dev: afterStat.dev,
          ino: afterStat.ino,
          size: afterStat.size,
          mtimeNs: afterStat.mtimeNs,
          ctimeNs: afterStat.ctimeNs,
          sha512,
        }
      : undefined;

  return { sha512, size: Number(afterStat.size), preverifiedSha512 };
}

try {
  const platform = optionalArgument("--platform") ?? "macos";

  if (platform !== "macos" && platform !== "windows" && platform !== "linux")
    throw new Error(`Unsupported platform ${platform}`);

  const arch =
    optionalArgument("--arch") ?? (platform === "macos" ? "arm64" : "x64");

  if (arch !== "arm64" && arch !== "x64")
    throw new Error(`Unsupported arch ${arch}`);

  const appRoot = resolve(argument("--app"));
  const file = resolve(optionalArgument("--file") ?? argument("--zip"));
  const output = resolve(argument("--output"));

  const expectedOutputName =
    platform === "macos"
      ? FEED_NAME
      : platform === "windows"
        ? WINDOWS_FEED_NAMES[arch]
        : LINUX_FEED_NAMES[arch];

  if (
    argument("--channel") !== "public-beta" ||
    output === file ||
    output.startsWith(appRoot + "/") ||
    basename(output) !== expectedOutputName
  )
    throw new Error();

  const expectedAppId = createDesktopReleaseConfig(
    "public-beta",
    platform,
  ).appId;

  let release: PrivateReleaseInfo;
  let runtimeSha256: string;

  if (platform === "macos") {
    gate = "installed identity";

    const installed = await inspectInstalledPrivateUpdate(appRoot);

    if (
      installed.appId !== expectedAppId ||
      installed.teamId !== PRIVATE_UPDATE_TEAM_ID ||
      installed.protocolVersion !== HOST_DAEMON_PROTOCOL_VERSION ||
      !installed.runtimeSha256
    )
      throw new Error();
    runtimeSha256 = installed.runtimeSha256;
    gate = "archive binding";

    await verifyPrivateUpdateArchiveMatchesApp(file, appRoot);
    const { sha512, size, preverifiedSha512 } = await computeSha512(file);

    release = {
      version: installed.version,
      releaseDate: new Date().toISOString(),
      files: [
        {
          url: basename(file),
          sha512,
          size,
        },
      ],
      omnyoPrivate: {
        appId: installed.appId,
        teamId: PRIVATE_UPDATE_TEAM_ID,
        runtimeVersion: installed.runtimeVersion,
        protocolVersion: installed.protocolVersion,
      },
    };

    await inspectDownloadedPrivateUpdate({
      file,
      release,
      currentVersion: "0.0.0",
      expectedAppId,
      expectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      preverifiedSha512,
    });
  } else if (platform === "windows") {
    gate = "installed identity";

    const installed = await inspectInstalledPrivateWindowsUpdate(appRoot);

    if (
      installed.appId !== expectedAppId ||
      installed.protocolVersion !== HOST_DAEMON_PROTOCOL_VERSION ||
      !installed.runtimeSha256 ||
      !installed.desktopSha256 ||
      !installed.executableSha256
    )
      throw new Error();

    runtimeSha256 = installed.runtimeSha256;
    gate = "archive binding";
    const { sha512, size } = await computeSha512(file);

    release = {
      version: installed.version,
      releaseDate: new Date().toISOString(),
      files: [
        {
          url: basename(file),
          sha512,
          size,
        },
      ],
      omnyoPrivate: {
        appId: installed.appId,
        teamId: "",
        platform: "windows",
        runtimeSha256: installed.runtimeSha256,
        desktopSha256: installed.desktopSha256,
        executableSha256: installed.executableSha256,
        runtimeVersion: installed.runtimeVersion,
        protocolVersion: installed.protocolVersion,
      },
    };

    await inspectDownloadedPrivateWindowsUpdate({
      file,
      release,
      currentVersion: "0.0.0",
      expectedAppId,
      expectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      verifyAuthenticodeSignature: async () => {},
    });
  } else {
    gate = "installed identity";

    const installed = await inspectInstalledPrivateLinuxUpdate(appRoot);

    if (
      installed.appId !== expectedAppId ||
      installed.protocolVersion !== HOST_DAEMON_PROTOCOL_VERSION ||
      !installed.runtimeSha256 ||
      !installed.desktopSha256 ||
      !installed.executableSha256
    )
      throw new Error("Linux installed identity does not match release policy");

    runtimeSha256 = installed.runtimeSha256;
    gate = "archive binding";
    const { sha512, size } = await computeSha512(file);

    release = {
      version: installed.version,
      releaseDate: new Date().toISOString(),
      files: [
        {
          url: basename(file),
          sha512,
          size,
        },
      ],
      omnyoPrivate: {
        appId: installed.appId,
        teamId: "",
        platform: "linux",
        runtimeSha256: installed.runtimeSha256,
        desktopSha256: installed.desktopSha256,
        executableSha256: installed.executableSha256,
        runtimeVersion: installed.runtimeVersion,
        protocolVersion: installed.protocolVersion,
      },
    };

    await inspectDownloadedPrivateLinuxUpdate({
      file,
      release,
      currentVersion: "0.0.0",
      expectedAppId,
      expectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
    });
  }

  gate = "packaged web source";

  const omnyoSourceCommit = await readPublicFeedSourceCommit({
    appRoot,
    platform,
    runtimeSha256,
  });

  gate = "output creation";
  await writeFile(
    output,
    stringify({ ...release, omnyoSourceCommit }, { schema: "yaml-1.1" }),
    { flag: "wx", mode: 0o644 },
  );
  process.stdout.write(
    "Verified public feed metadata written locally; publication remains disabled.\n",
  );
} catch (error) {
  const cause = error instanceof Error ? (error.cause ?? error) : error;

  const detail =
    cause instanceof Error
      ? cause.message || cause.stack?.split("\n")[1]?.trim() || cause.name
      : String(cause);

  process.stderr.write(
    `Public feed production failed at ${gate}; no release was published.\n`,
  );
  process.stderr.write(`Cause: ${detail}\n`);
  process.exitCode = 1;
}
