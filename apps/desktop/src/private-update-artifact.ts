import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as nodeFileSystem from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Open } from "unzipper";
import { z } from "zod";
import { macBundleVersion } from "@omnyo/config/release-version";
import {
  parseRuntimeIdentity,
  runtimeIdentityDigest,
  readRuntimeIdentity,
  verifyRuntimeIdentity,
} from "@omnyo/server-archive/runtime-identity";
import {
  collectRuntimeInventoryHashes,
  desktopPackageFromAsar,
  entryBytes,
  hashFile,
  inventoryPath,
  validateArchiveEntries,
  verifyExpectedFileDigest,
} from "./private-update-archive-common.js";
import {
  isNewerNativeVersion,
  nativeNumericVersion,
  PRIVATE_UPDATE_TEAM_ID,
  type PrivateReleaseInfo,
} from "./private-update-config.js";
import type { PrivateUpdateArtifact } from "./private-update-install.js";

export { desktopPackageFromAsar, entryBytes, hashFile, inventoryPath };

const fileSystem: typeof nodeFileSystem = process.versions.electron
  ? createRequire(process.execPath)("original-fs")
  : nodeFileSystem;

const { lstat, mkdtemp, readFile, readdir, readlink, rm, stat, writeFile } =
  fileSystem.promises;

const execute = promisify(execFile);

const plistSchema = z.object({
  CFBundleIdentifier: z.string(),
  CFBundleExecutable: z.string().regex(/^[A-Za-z0-9 ._-]+$/),
  CFBundleVersion: z.string(),
  CFBundleShortVersionString: z.string(),
});

const runtimePackageSchema = z.object({
  name: z.literal("omnyo-app"),
  version: z.string(),
});

function nativeIdentityMatchesRuntime(
  native: z.infer<typeof plistSchema>,
  runtimeVersion: string,
  protocolVersion: number,
): boolean {
  const version = nativeNumericVersion(runtimeVersion);

  return (
    native.CFBundleShortVersionString === version &&
    native.CFBundleVersion ===
      (protocolVersion >= 236 ? macBundleVersion(runtimeVersion) : version)
  );
}

async function desktopVersion(contents: string): Promise<string> {
  const resources = join(contents, "Resources");

  const archive = (await readdir(resources, { withFileTypes: true })).find(
    (entry) => entry.name === "app.asar",
  );

  if (archive !== undefined && !archive.isFile()) throw new Error();

  const bytes =
    archive === undefined
      ? await readFile(join(resources, "app", "package.json"))
      : desktopPackageFromAsar(join(resources, "app.asar"));

  if (bytes.length > 131072) throw new Error();

  return z
    .object({ version: z.string() })
    .parse(JSON.parse(bytes.toString("utf8"))).version;
}

export async function verifyPrivateUpdateArchiveMatchesApp(
  file: string,
  appRoot: string,
): Promise<void> {
  const archive = await Open.file(file);
  const root = appRoot.split("/").at(-1) + "/";
  const expected = new Set<string>();

  async function walk(directory: string, prefix: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix + entry.name;

      if (entry.isDirectory())
        await walk(join(directory, entry.name), path + "/");
      else expected.add(path);
    }
  }

  await walk(appRoot, "");
  const seen = new Set<string>();

  const pending: (typeof archive.files)[number][] = [];

  for (const entry of archive.files) {
    if (entry.path.startsWith("__MACOSX/")) continue;

    if (!entry.path.startsWith(root))
      throw new Error("Private ZIP bundle differs from verified app");
    const path = entry.path.slice(root.length);

    if (entry.type === "Directory") continue;

    if (
      !expected.has(path) ||
      seen.has(path) ||
      path.split("/").some((p) => p === ".." || p === ".") ||
      path.includes("\\")
    )
      throw new Error("Private ZIP bundle differs from verified app");
    seen.add(path);
    pending.push(entry);
  }

  for (let offset = 0; offset < pending.length; offset += 16) {
    await Promise.all(
      pending.slice(offset, offset + 16).map(async (entry) => {
        const path = entry.path.slice(root.length);
        const source = join(appRoot, path);
        const info = await lstat(source);
        const mode = Math.floor(entry.externalFileAttributes / 65536) % 65536;

        if (info.isSymbolicLink()) {
          if (
            Math.floor(mode / 4096) !== 10 ||
            (await entryBytes(entry, 131072)).toString("utf8") !==
              (await readlink(source))
          )
            throw new Error("Private ZIP bundle differs from verified app");

          return;
        }

        if (
          !info.isFile() ||
          Math.floor(mode / 4096) === 10 ||
          info.size !== entry.uncompressedSize
        )
          throw new Error("Private ZIP bundle differs from verified app");
        const hash = createHash("sha256");
        let size = 0;

        for await (const chunk of entry.stream()) {
          size += chunk.length;

          if (size > info.size) throw new Error();
          hash.update(chunk);
        }

        if (
          size !== info.size ||
          hash.digest("hex") !== (await hashFile(source, "sha256"))
        )
          throw new Error("Private ZIP bundle differs from verified app");
      }),
    );
  }

  if (seen.size !== expected.size)
    throw new Error("Private ZIP bundle differs from verified app");
}

async function plist(path: string) {
  const result = await execute(
    "/usr/bin/plutil",
    ["-convert", "json", "-o", "-", path],
    { timeout: 5000, maxBuffer: 131072 },
  );

  return plistSchema.parse(JSON.parse(result.stdout));
}

async function signedTeam(path: string) {
  const result = await execute(
    "/usr/bin/codesign",
    ["--display", "--verbose=4", path],
    { timeout: 5000, maxBuffer: 131072 },
  );

  const team = /^TeamIdentifier=([A-Z0-9]+)$/m.exec(result.stderr)?.[1];

  if (team !== PRIVATE_UPDATE_TEAM_ID) throw new Error();

  return team;
}

export async function inspectDownloadedPrivateUpdate(args: {
  file: string;
  release: PrivateReleaseInfo;
  currentVersion: string;
  expectedAppId: string;
  expectedProtocolVersion: number;
  preverifiedSha512?: {
    dev: bigint;
    ino: bigint;
    size: bigint;
    mtimeNs: bigint;
    ctimeNs: bigint;
    sha512: string;
  };
}): Promise<PrivateUpdateArtifact> {
  let scratch: string | null = null;
  let gate = "ZIP digest";

  try {
    const initialStat = await stat(args.file, { bigint: true });
    const preverified = args.preverifiedSha512;

    const expectedFile =
      preverified &&
      initialStat.isFile() &&
      initialStat.size <= BigInt(2 * 1024 ** 3) &&
      args.release.files[0] &&
      Number(initialStat.size) === args.release.files[0].size &&
      initialStat.dev === preverified.dev &&
      initialStat.ino === preverified.ino &&
      initialStat.size === preverified.size &&
      initialStat.mtimeNs === preverified.mtimeNs &&
      initialStat.ctimeNs === preverified.ctimeNs &&
      preverified.sha512 === args.release.files[0].sha512
        ? args.release.files[0]
        : await verifyExpectedFileDigest(
            args.file,
            args.release.files[0],
            2 * 1024 ** 3,
          );

    gate = "archive structure";
    const archive = await Open.file(args.file);
    const entries = validateArchiveEntries(archive);

    const plists = [...entries.keys()].filter((path) =>
      /^[^/]+\.app\/Contents\/Info\.plist$/.test(path),
    );

    const infoPath = plists[0];

    if (plists.length !== 1 || !infoPath) throw new Error();
    const contents = infoPath.slice(0, -"Info.plist".length);

    const runtimeRoot =
      contents + "Resources/app.asar.unpacked/node_modules/omnyo-app/";

    gate = "bundle identity";
    scratch = await mkdtemp(join(tmpdir(), "omnyo-update-metadata-"));
    const infoEntry = entries.get(infoPath);

    if (!infoEntry) throw new Error();
    const localPlist = join(scratch, "Info.plist");
    await writeFile(localPlist, await entryBytes(infoEntry, 131072));
    const native = await plist(localPlist);

    if (
      native.CFBundleIdentifier !== args.expectedAppId ||
      native.CFBundleIdentifier !== args.release.omnyoPrivate.appId ||
      native.CFBundleShortVersionString !== args.release.version ||
      !isNewerNativeVersion(
        native.CFBundleShortVersionString,
        args.currentVersion,
      )
    )
      throw new Error();

    const executableEntry = entries.get(
      contents + "MacOS/" + native.CFBundleExecutable,
    );

    if (!executableEntry) throw new Error();
    const executable = join(scratch, "signed-executable");
    await writeFile(
      executable,
      await entryBytes(executableEntry, 64 * 1024 ** 2),
      { mode: 0o600 },
    );
    gate = "signing team";
    const teamId = await signedTeam(executable);
    gate = "runtime identity";

    const identityEntry = entries.get(
      runtimeRoot + "dist/runtime-identity.json",
    );

    const packageEntry = entries.get(runtimeRoot + "package.json");

    if (!identityEntry || !packageEntry) throw new Error();

    const identity = parseRuntimeIdentity(
      JSON.parse(
        (await entryBytes(identityEntry, 16 * 1024 ** 2)).toString("utf8"),
      ),
    );

    const runtimePackage = runtimePackageSchema.parse(
      JSON.parse((await entryBytes(packageEntry, 131072)).toString("utf8")),
    );

    const desktopAsar = entries.get(contents + "Resources/app.asar");
    let logicalDesktopVersion: string;
    let desktopSha256: string | undefined;

    if (desktopAsar) {
      const asarPath = join(scratch, "desktop-package.bin");
      await writeFile(asarPath, await entryBytes(desktopAsar, 512 * 1024 ** 2));
      desktopSha256 = await hashFile(asarPath, "sha256");
      logicalDesktopVersion = z
        .object({ version: z.string() })
        .parse(
          JSON.parse(desktopPackageFromAsar(asarPath).toString("utf8")),
        ).version;
    } else {
      const packageEntry = entries.get(contents + "Resources/app/package.json");

      if (!packageEntry) throw new Error();
      logicalDesktopVersion = z
        .object({ version: z.string() })
        .parse(
          JSON.parse((await entryBytes(packageEntry, 131072)).toString("utf8")),
        ).version;
    }

    const executableSha256 = await hashFile(executable, "sha256");

    const files = await collectRuntimeInventoryHashes(
      archive.files,
      runtimeRoot,
    );

    if (
      runtimeIdentityDigest(files) !== identity.runtimeSha256 ||
      JSON.stringify(files) !== JSON.stringify(identity.files) ||
      logicalDesktopVersion !== identity.runtimeVersion ||
      runtimePackage.version !== identity.runtimeVersion ||
      identity.runtimeVersion !== args.release.omnyoPrivate.runtimeVersion ||
      !nativeIdentityMatchesRuntime(
        native,
        identity.runtimeVersion,
        identity.hostDaemonProtocolVersion,
      ) ||
      identity.hostDaemonProtocolVersion < args.expectedProtocolVersion ||
      identity.hostDaemonProtocolVersion !==
        args.release.omnyoPrivate.protocolVersion ||
      teamId !== args.release.omnyoPrivate.teamId ||
      (args.release.omnyoPrivate.desktopSha256 !== undefined &&
        args.release.omnyoPrivate.desktopSha256 !== desktopSha256) ||
      (args.release.omnyoPrivate.executableSha256 !== undefined &&
        args.release.omnyoPrivate.executableSha256 !== executableSha256) ||
      !(await (async () => {
        const finalStat = await stat(args.file, { bigint: true });

        if (
          finalStat.dev === initialStat.dev &&
          finalStat.ino === initialStat.ino &&
          finalStat.size === initialStat.size &&
          finalStat.mtimeNs === initialStat.mtimeNs &&
          finalStat.ctimeNs === initialStat.ctimeNs
        ) {
          return true;
        }

        return (await hashFile(args.file, "sha512")) === expectedFile.sha512;
      })())
    )
      throw new Error();

    return {
      version: native.CFBundleShortVersionString,
      runtimeVersion: identity.runtimeVersion,
      protocolVersion: identity.hostDaemonProtocolVersion,
      appId: native.CFBundleIdentifier,
      teamId,
      sha512: expectedFile.sha512,
      runtimeSha256: identity.runtimeSha256,
      executableSha256,
      ...(desktopSha256 === undefined ? {} : { desktopSha256 }),
    };
  } catch (error) {
    throw new Error(`Private update artifact is invalid (${gate})`, {
      cause: error,
    });
  } finally {
    if (scratch !== null) await rm(scratch, { recursive: true, force: true });
  }
}

export async function inspectInstalledPrivateUpdate(
  appRoot: string,
): Promise<PrivateUpdateArtifact> {
  let gate = "bundle identity";

  try {
    const contents = join(appRoot, "Contents");
    const native = await plist(join(contents, "Info.plist"));
    gate = "full bundle signature";
    await execute(
      "/usr/bin/codesign",
      ["--verify", "--deep", "--strict", appRoot],
      { timeout: 120000, maxBuffer: 131072 },
    );

    gate = "signing team";

    const teamId = await signedTeam(
      join(contents, "MacOS", native.CFBundleExecutable),
    );

    const runtimeRoot = join(
      contents,
      "Resources",
      "app.asar.unpacked",
      "node_modules",
      "omnyo-app",
    );

    gate = "runtime identity";
    const identity = await readRuntimeIdentity(runtimeRoot);
    await verifyRuntimeIdentity(runtimeRoot, identity);

    const runtimePackage = runtimePackageSchema.parse(
      JSON.parse(await readFile(join(runtimeRoot, "package.json"), "utf8")),
    );

    gate = "logical version agreement";

    if (
      (await desktopVersion(contents)) !== identity.runtimeVersion ||
      runtimePackage.version !== identity.runtimeVersion ||
      !nativeIdentityMatchesRuntime(
        native,
        identity.runtimeVersion,
        identity.hostDaemonProtocolVersion,
      )
    )
      throw new Error();

    const desktopArchive = join(contents, "Resources", "app.asar");

    const desktopInfo = await lstat(desktopArchive).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    });

    if (
      desktopInfo !== null &&
      (!desktopInfo.isFile() || desktopInfo.isSymbolicLink())
    )
      throw new Error();

    const desktopSha256 =
      desktopInfo === null
        ? undefined
        : await hashFile(desktopArchive, "sha256");

    return {
      version: native.CFBundleShortVersionString,
      runtimeVersion: identity.runtimeVersion,
      protocolVersion: identity.hostDaemonProtocolVersion,
      appId: native.CFBundleIdentifier,
      teamId,
      sha512: "",
      runtimeSha256: identity.runtimeSha256,
      executableSha256: await hashFile(
        join(contents, "MacOS", native.CFBundleExecutable),
        "sha256",
      ),
      ...(desktopSha256 === undefined ? {} : { desktopSha256 }),
    };
  } catch (error) {
    throw new Error(`Private installed update identity is invalid at ${gate}`, {
      cause: error,
    });
  }
}
