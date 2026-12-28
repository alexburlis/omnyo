import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import semver from "semver";
import {
  formatAppUpdateVersionsDir,
  isPublicServerUpdateConfigEnabledSync,
  type AppUpdateTarget,
  type NpmAppRevision,
  type PublicUpdateCheck,
  type PublicUpdateIncoming,
} from "@omnyo/config/app-update";
import {
  FEED_NAME,
  PUBLIC_MAC_APP_ID,
  PUBLIC_MAC_RELEASE_URL,
  PUBLIC_MAC_TEAM_ID,
} from "@omnyo/config/public-mac-release";
import { RELEASE_VERSION_PATTERN } from "@omnyo/config/release-version";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@omnyo/host-daemon-contract";
import {
  formatNpmRevisionInstallDir,
  formatNpmRevisionPackageRoot,
  isUsableNpmRevision,
  PUBLIC_RELEASE_MARKER_FILE_NAME,
  publicReleaseMarkerSchema,
  readNpmRevisionSourceCommit,
} from "./npm-revision.js";

const execFileAsync = promisify(execFile);

export { PUBLIC_MAC_APP_ID, PUBLIC_MAC_TEAM_ID };

const MAX_PUBLIC_FEED_BYTES = 32 * 1024;

const MAX_PUBLIC_ZIP_BYTES = 1024 * 1024 * 1024;

const SAFE_ZIP_FILE_NAME_PATTERN = /^[A-Za-z0-9._-]+\.zip$/u;

export type PublicAppUpdateTarget = Extract<
  AppUpdateTarget,
  { kind: "public" }
>;

export interface ParsedPublicMacFeed extends PublicUpdateIncoming {
  appId: string;
  runtimeVersion: string;
  teamId: string;
}

export function isPublicServerUpdateEnabled(args: {
  arch?: NodeJS.Architecture;
  dataDir: string;
  platform?: NodeJS.Platform;
}): boolean {
  const platform = args.platform ?? process.platform;
  const arch = args.arch ?? process.arch;

  return (
    platform === "darwin" &&
    arch === "arm64" &&
    isPublicServerUpdateConfigEnabledSync(args.dataDir)
  );
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();

  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }

  return trimmed;
}

function assertValidSha512Base64(value: string): string {
  const decoded = Buffer.from(value, "base64");

  if (decoded.length !== 64 || decoded.toString("base64") !== value) {
    throw new Error("Public release feed has an invalid SHA-512 digest.");
  }

  return value;
}

export function parsePublicMacFeedYaml(raw: string): ParsedPublicMacFeed {
  if (raw.length === 0 || raw.length > MAX_PUBLIC_FEED_BYTES) {
    throw new Error("Public release feed is empty or oversized.");
  }

  const top = new Map<string, string>();
  const file = new Map<string, string>();
  const meta = new Map<string, string>();
  let section: "root" | "files" | "omnyoPrivate" | "other" = "root";
  let fileEntrySeen = false;
  let ignoreExtraFiles = false;

  for (const rawLine of raw.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();

    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;

    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0) {
      const colon = trimmed.indexOf(":");

      if (colon <= 0) {
        throw new Error(
          "Public release feed contains a malformed top-level line.",
        );
      }

      const key = trimmed.slice(0, colon).trim();
      const rest = trimmed.slice(colon + 1).trim();

      if (key === "files" && rest.length === 0) {
        section = "files";
      } else if (key === "omnyoPrivate" && rest.length === 0) {
        section = "omnyoPrivate";
      } else if (rest.length === 0) {
        section = "other";
      } else {
        section = "root";
        top.set(key, unquoteYamlScalar(rest));
      }

      continue;
    }

    if (section === "files") {
      if (trimmed.startsWith("- ")) {
        if (fileEntrySeen) {
          ignoreExtraFiles = true;
          continue;
        }

        fileEntrySeen = true;
        const entry = trimmed.slice(2).trim();
        const colon = entry.indexOf(":");

        if (colon > 0) {
          file.set(
            entry.slice(0, colon).trim(),
            unquoteYamlScalar(entry.slice(colon + 1)),
          );
        }
      } else if (!ignoreExtraFiles) {
        const colon = trimmed.indexOf(":");

        if (colon > 0) {
          file.set(
            trimmed.slice(0, colon).trim(),
            unquoteYamlScalar(trimmed.slice(colon + 1)),
          );
        }
      }

      continue;
    }

    if (section === "omnyoPrivate") {
      const colon = trimmed.indexOf(":");

      if (colon > 0) {
        meta.set(
          trimmed.slice(0, colon).trim(),
          unquoteYamlScalar(trimmed.slice(colon + 1)),
        );
      }
    }
  }

  const version = top.get("version") ?? "";

  if (
    !RELEASE_VERSION_PATTERN.test(version) ||
    semver.valid(version) === null
  ) {
    throw new Error("Public release feed has an invalid version.");
  }

  const url = file.get("url") ?? "";

  if (!SAFE_ZIP_FILE_NAME_PATTERN.test(url)) {
    throw new Error("Public release feed artifact filename is invalid.");
  }

  const sha512 = assertValidSha512Base64(file.get("sha512") ?? "");
  const size = Number(file.get("size"));

  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_PUBLIC_ZIP_BYTES) {
    throw new Error("Public release feed artifact size is invalid.");
  }

  const appId = meta.get("appId") ?? "";

  if (appId !== PUBLIC_MAC_APP_ID) {
    throw new Error(`Public release appId "${appId}" is not trusted.`);
  }

  const teamId = meta.get("teamId") ?? "";

  if (teamId !== PUBLIC_MAC_TEAM_ID) {
    throw new Error(`Public release teamId "${teamId}" is not trusted.`);
  }

  const runtimeVersion = meta.get("runtimeVersion") ?? "";

  if (runtimeVersion !== version) {
    throw new Error(
      `Public release runtimeVersion "${runtimeVersion}" does not match version "${version}".`,
    );
  }

  const protocolVersion = Number(meta.get("protocolVersion"));

  if (!Number.isSafeInteger(protocolVersion) || protocolVersion <= 0) {
    throw new Error("Public release protocolVersion is invalid.");
  }

  const releaseDate = top.get("releaseDate") ?? null;

  return {
    appId,
    protocolVersion,
    releaseDate: releaseDate && releaseDate.length > 0 ? releaseDate : null,
    runtimeVersion,
    sha512,
    size,
    teamId,
    url,
    version,
  };
}

export const PUBLIC_FEED_FETCH_TIMEOUT_MS = 8_000;

export const PUBLIC_FEED_FETCH_RETRY_DELAY_MS = 250;

function composeFetchSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);

  return callerSignal === undefined
    ? timeoutSignal
    : AbortSignal.any([callerSignal, timeoutSignal]);
}

function isRetryableFeedStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

async function waitBeforeRetry(
  delayMs: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (delayMs <= 0 || signal?.aborted) return;

  await new Promise<void>((resolvePromise) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolvePromise();
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolvePromise();
    }, delayMs);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function checkPublicMacRelease(args: {
  currentVersion: string;
  feedUrl?: string;
  fetchImpl?: typeof fetch;
  minProtocolVersion?: number;
  retryDelayMs?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<PublicUpdateCheck> {
  const fetchImpl = args.fetchImpl ?? globalThis.fetch;
  const feedUrl = args.feedUrl ?? `${PUBLIC_MAC_RELEASE_URL}${FEED_NAME}`;
  const timeoutMs = args.timeoutMs ?? PUBLIC_FEED_FETCH_TIMEOUT_MS;
  const retryDelayMs = args.retryDelayMs ?? PUBLIC_FEED_FETCH_RETRY_DELAY_MS;

  const minProtocolVersion =
    args.minProtocolVersion ?? HOST_DAEMON_PROTOCOL_VERSION;

  let response: Response | null = null;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const candidate = await fetchImpl(feedUrl, {
        headers: { Accept: "text/yaml, text/plain, */*" },
        signal: composeFetchSignal(args.signal, timeoutMs),
      });

      if (
        !candidate.ok &&
        isRetryableFeedStatus(candidate.status) &&
        attempt === 0 &&
        !args.signal?.aborted
      ) {
        await waitBeforeRetry(retryDelayMs, args.signal);
        continue;
      }

      response = candidate;
      lastError = null;
      break;
    } catch (error) {
      lastError = error;

      if (attempt === 0 && !args.signal?.aborted) {
        await waitBeforeRetry(retryDelayMs, args.signal);
        continue;
      }

      break;
    }
  }

  if (response === null) {
    return {
      blocked: {
        message: `Could not fetch public release feed: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
        reason: "fetch-failed",
      },
      currentVersion: args.currentVersion,
      incoming: null,
    };
  }

  if (!response.ok) {
    return {
      blocked: {
        message: `Public release feed returned HTTP ${String(response.status)}.`,
        reason: "fetch-failed",
      },
      currentVersion: args.currentVersion,
      incoming: null,
    };
  }

  let parsed: ParsedPublicMacFeed;

  try {
    parsed = parsePublicMacFeedYaml(await response.text());
  } catch (error) {
    return {
      blocked: {
        message: error instanceof Error ? error.message : String(error),
        reason: "update-unreadable",
      },
      currentVersion: args.currentVersion,
      incoming: null,
    };
  }

  if (semver.valid(args.currentVersion) === null) {
    return {
      blocked: {
        message: `Current version "${args.currentVersion}" is not valid semver.`,
        reason: "update-unreadable",
      },
      currentVersion: args.currentVersion,
      incoming: null,
    };
  }

  if (!semver.gt(parsed.version, args.currentVersion)) {
    return {
      blocked: null,
      currentVersion: args.currentVersion,
      incoming: null,
    };
  }

  if (parsed.protocolVersion < minProtocolVersion) {
    return {
      blocked: {
        message: `Public release ${parsed.version} protocol ${String(parsed.protocolVersion)} is older than current protocol ${String(minProtocolVersion)}.`,
        reason: "update-unreadable",
      },
      currentVersion: args.currentVersion,
      incoming: null,
    };
  }

  return {
    blocked: null,
    currentVersion: args.currentVersion,
    incoming: {
      protocolVersion: parsed.protocolVersion,
      releaseDate: parsed.releaseDate,
      sha512: parsed.sha512,
      size: parsed.size,
      url: parsed.url,
      version: parsed.version,
    },
  };
}

async function verifySignedPublicMacApp(
  appPath: string,
  expectedVersion: string,
  signal?: AbortSignal,
): Promise<void> {
  const execOptions = signal === undefined ? {} : { signal };
  const info = await lstat(appPath);

  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error("Extracted public Omnyo.app is missing or invalid.");
  }

  const plistPath = join(appPath, "Contents", "Info.plist");

  const { stdout: bundleIdOut } = await execFileAsync(
    "/usr/libexec/PlistBuddy",
    ["-c", "Print :CFBundleIdentifier", plistPath],
    execOptions,
  );

  if (bundleIdOut.trim() !== PUBLIC_MAC_APP_ID) {
    throw new Error(
      `Extracted app bundle identifier "${bundleIdOut.trim()}" does not match ${PUBLIC_MAC_APP_ID}.`,
    );
  }

  const { stdout: versionOut } = await execFileAsync(
    "/usr/libexec/PlistBuddy",
    ["-c", "Print :CFBundleShortVersionString", plistPath],
    execOptions,
  );

  if (versionOut.trim() !== expectedVersion) {
    throw new Error(
      `Extracted app version "${versionOut.trim()}" does not match ${expectedVersion}.`,
    );
  }

  await execFileAsync(
    "/usr/bin/codesign",
    ["--verify", "--deep", "--strict", appPath],
    execOptions,
  );

  const { stderr: codesignInfo } = await execFileAsync(
    "/usr/bin/codesign",
    ["-dvv", appPath],
    execOptions,
  );

  if (!codesignInfo.includes(`TeamIdentifier=${PUBLIC_MAC_TEAM_ID}`)) {
    throw new Error(
      `Extracted Omnyo.app is not signed by team ${PUBLIC_MAC_TEAM_ID}.`,
    );
  }
}

async function defaultExtractZip(
  zipPath: string,
  destinationDir: string,
  signal?: AbortSignal,
): Promise<void> {
  await mkdir(destinationDir, { recursive: true, mode: 0o700 });
  await execFileAsync(
    "/usr/bin/ditto",
    ["-x", "-k", zipPath, destinationDir],
    signal === undefined ? {} : { signal },
  );
}

async function hasMatchingPublicMarker(
  installDir: string,
  version: string,
  sha512: string,
): Promise<boolean> {
  try {
    const raw = await readFile(
      join(installDir, PUBLIC_RELEASE_MARKER_FILE_NAME),
      "utf8",
    );

    const parsed = publicReleaseMarkerSchema.safeParse(JSON.parse(raw));

    return (
      parsed.success &&
      parsed.data.version === version &&
      parsed.data.sha512 === sha512
    );
  } catch {
    return false;
  }
}

export async function stagePublicMacRevision(args: {
  dataDir: string;
  extractZip?: (
    zipPath: string,
    destinationDir: string,
    signal?: AbortSignal,
  ) => Promise<void>;
  fetchImpl?: typeof fetch;
  minProtocolVersion?: number;
  now?: () => Date;
  releaseBaseUrl?: string;
  setStep?: (step: string) => void;
  signal?: AbortSignal;
  target: PublicAppUpdateTarget;
  verifyApp?: (
    appPath: string,
    expectedVersion: string,
    signal?: AbortSignal,
  ) => Promise<void>;
}): Promise<NpmAppRevision> {
  const { target } = args;

  if (!SAFE_ZIP_FILE_NAME_PATTERN.test(target.url)) {
    throw new Error("Public release artifact filename is invalid.");
  }

  if (!RELEASE_VERSION_PATTERN.test(target.version)) {
    throw new Error("Public release version is invalid.");
  }

  assertValidSha512Base64(target.sha512);

  if (
    !Number.isSafeInteger(target.size) ||
    target.size <= 0 ||
    target.size > MAX_PUBLIC_ZIP_BYTES
  ) {
    throw new Error("Public release artifact size is invalid.");
  }

  const minProtocolVersion =
    args.minProtocolVersion ?? HOST_DAEMON_PROTOCOL_VERSION;

  if (target.protocolVersion < minProtocolVersion) {
    throw new Error(
      `Public release ${target.version} protocol ${String(target.protocolVersion)} is older than current protocol ${String(minProtocolVersion)}.`,
    );
  }

  const installDir = formatNpmRevisionInstallDir(args.dataDir, target.version);

  const packageRoot = formatNpmRevisionPackageRoot(
    args.dataDir,
    target.version,
  );

  const existingRevision: NpmAppRevision = {
    kind: "npm",
    packageRoot,
    version: target.version,
  };

  if (
    (await hasMatchingPublicMarker(
      installDir,
      target.version,
      target.sha512,
    )) &&
    isUsableNpmRevision(existingRevision)
  ) {
    const commit = readNpmRevisionSourceCommit(packageRoot);

    return commit === null ? existingRevision : { ...existingRevision, commit };
  }

  const versionsDir = formatAppUpdateVersionsDir(args.dataDir);
  await mkdir(versionsDir, { recursive: true });
  const stageDir = join(versionsDir, `.public-stage-${randomUUID()}`);
  await mkdir(stageDir, { recursive: true, mode: 0o700 });

  const fetchImpl = args.fetchImpl ?? globalThis.fetch;
  const releaseBaseUrl = args.releaseBaseUrl ?? PUBLIC_MAC_RELEASE_URL;
  const extractZip = args.extractZip ?? defaultExtractZip;
  const verifyApp = args.verifyApp ?? verifySignedPublicMacApp;
  const now = args.now ?? (() => new Date());

  try {
    args.setStep?.("Downloading public release");
    const artifactUrl = new URL(target.url, releaseBaseUrl).toString();

    const response = await fetchImpl(artifactUrl, {
      ...(args.signal === undefined ? {} : { signal: args.signal }),
    });

    if (!response.ok || response.body === null) {
      throw new Error(
        `Could not download public release ${target.version} (HTTP ${String(response.status)}).`,
      );
    }

    const zipPath = join(stageDir, "release.zip");
    const hash = createHash("sha512");
    const fileStream = createWriteStream(zipPath, { mode: 0o600 });
    let totalBytes = 0;

    try {
      const reader = response.body.getReader();

      try {
        while (true) {
          const chunk = await reader.read();

          if (chunk.done) break;
          totalBytes += chunk.value.byteLength;

          if (totalBytes > target.size) {
            throw new Error(
              `Downloaded public release ${target.version} exceeded expected size.`,
            );
          }

          hash.update(chunk.value);

          if (!fileStream.write(chunk.value)) {
            await new Promise<void>((resolveDrain, rejectDrain) => {
              const onDrain = (): void => {
                fileStream.off("error", onError);
                resolveDrain();
              };

              const onError = (streamError: Error): void => {
                fileStream.off("drain", onDrain);
                rejectDrain(streamError);
              };

              fileStream.once("drain", onDrain);
              fileStream.once("error", onError);
            });
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }

      await new Promise<void>((resolveEnd, rejectEnd) => {
        fileStream.once("error", rejectEnd);
        fileStream.end(() => resolveEnd());
      });
    } catch (error) {
      fileStream.destroy();
      throw error;
    }

    if (totalBytes !== target.size) {
      throw new Error(
        `Downloaded public release ${target.version} size ${String(totalBytes)} does not match expected ${String(target.size)}.`,
      );
    }

    const actualSha512 = hash.digest("base64");

    if (actualSha512 !== target.sha512) {
      throw new Error(
        `Downloaded public release ${target.version} SHA-512 does not match the feed.`,
      );
    }

    args.setStep?.("Verifying public release");
    const extractedDir = join(stageDir, "extracted");
    await extractZip(zipPath, extractedDir, args.signal);

    const appPath = join(extractedDir, "Omnyo.app");
    await verifyApp(appPath, target.version, args.signal);

    const unpackedNodeModules = join(
      appPath,
      "Contents",
      "Resources",
      "app.asar.unpacked",
      "node_modules",
    );

    const stagedCandidateRoot = join(unpackedNodeModules, "omnyo-app");

    if (
      !isUsableNpmRevision({
        kind: "npm",
        packageRoot: stagedCandidateRoot,
        version: target.version,
      })
    ) {
      throw new Error(
        `Extracted public release ${target.version} does not contain a usable omnyo-app runtime.`,
      );
    }

    args.setStep?.("Installing public runtime");
    const stagedInstallDir = join(stageDir, "install");
    await mkdir(stagedInstallDir, { recursive: true, mode: 0o755 });
    await rename(unpackedNodeModules, join(stagedInstallDir, "node_modules"));
    await writeFile(
      join(stagedInstallDir, PUBLIC_RELEASE_MARKER_FILE_NAME),
      `${JSON.stringify({
        schema: 1,
        channel: "public-beta",
        version: target.version,
        sha512: target.sha512,
        stagedAt: now().toISOString(),
      })}\n`,
      { mode: 0o600 },
    );

    const replacedDir = join(stageDir, "replaced");
    let movedPrevious = false;

    try {
      await rename(installDir, replacedDir);
      movedPrevious = true;
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      ) {
        throw error;
      }
    }

    try {
      await rename(stagedInstallDir, installDir);
    } catch (error) {
      if (movedPrevious) {
        await rename(replacedDir, installDir).catch(() => undefined);
      }

      throw error;
    }

    const commit = readNpmRevisionSourceCommit(packageRoot);

    return commit === null ? existingRevision : { ...existingRevision, commit };
  } finally {
    await rm(stageDir, { force: true, recursive: true }).catch(() => undefined);
  }
}
