#!/usr/bin/env node
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { mapLimit, resolveGitCommonCacheDir } from "./lib/build-cache.mjs";

const execFileAsync = promisify(execFile);

const COMPANION_NATIVE_PACKAGES = Object.freeze([
  "@parcel/watcher-win32-x64",
  "@img/sharp-win32-x64",
  "@parcel/watcher-win32-arm64",
  "@img/sharp-win32-arm64",
  "@parcel/watcher-linux-x64-glibc",
  "@img/sharp-linux-x64",
  "@img/sharp-libvips-linux-x64",
  "@parcel/watcher-linux-arm64-glibc",
  "@img/sharp-linux-arm64",
  "@img/sharp-libvips-linux-arm64",
]);

const SHA_PATTERN = /^[0-9a-f]{40}$/u;

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

const MIN_FREE_HEADROOM_BYTES = 16 * 1024 ** 3;

function requireCondition(ok, message) {
  if (!ok) throw new Error(message);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Extract exact `{ spec, name, version, sha512 }` pins for win32/linux native companion packages from `pnpm-lock.yaml`.
 */
export function extractCompanionNativePins(
  lockText,
  packageNames = COMPANION_NATIVE_PACKAGES,
) {
  const pins = {};

  for (const name of packageNames) {
    const pattern = new RegExp(
      `^  '?(${escapeRegExp(name)}@([^':\\s]+))'?:\\r?\\n    resolution: \\{integrity: sha512-([^}\\s]+)\\}`,
      "mu",
    );

    const match = pattern.exec(lockText);
    requireCondition(
      match !== null,
      `Missing native integrity pin in pnpm-lock.yaml for ${name}`,
    );
    pins[match[1]] = {
      name,
      version: match[2],
      sha512: match[3],
    };
  }

  return pins;
}

export function companionTargetLayout(platform, arch, version) {
  const linux = platform === "linux";
  const suffix = arch === "arm64" ? "-arm64" : "";
  const target = linux && arch === "x64" ? "x86_64" : arch;
  const ext = linux ? ".AppImage" : ".exe";
  const name = `omnyo-${version}-${target}${ext}`;
  const alias = `Omnyo-${linux ? "Linux" : "Windows"}-${arch}${ext}`;
  const feed = `public-beta${linux ? "-linux" : ""}${suffix}.yml`;
  const appDir = `release/${linux ? "linux" : "win"}${suffix}-unpacked`;

  return { name, alias, feed, appDir };
}

export function parseCompanionPlatforms(raw = "windows,linux") {
  const values = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  requireCondition(
    values.length > 0 && values.every((p) => p === "windows" || p === "linux"),
    `Unsupported --platforms value "${raw}" (expected windows, linux, or windows,linux)`,
  );

  return [...new Set(values)];
}

async function digestFile(path) {
  const bytes = await readFile(path);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const sha512 = createHash("sha512").update(bytes).digest("base64");

  return { sha256, sha512, size: bytes.length };
}

async function writeAtomicJson(target, data) {
  const temp = `${target}.tmp.${process.pid}`;
  await writeFile(temp, JSON.stringify(data) + "\n", { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, target);
}

async function verifySource(repoRoot, commit, version) {
  const git = async (...args) =>
    (
      await execFileAsync("git", args, {
        cwd: repoRoot,
        timeout: 30_000,
      })
    ).stdout.trim();

  const [head, status] = await Promise.all([
    git("rev-parse", "HEAD"),
    git("status", "--porcelain"),
  ]);

  requireCondition(
    head === commit && !status,
    "Companion build requires a clean checkout at the exact commit SHA",
  );

  for (const rel of [
    "apps/desktop/package.json",
    "packages/omnyo-app/package.json",
  ]) {
    const manifest = JSON.parse(await readFile(join(repoRoot, rel), "utf8"));
    requireCondition(
      manifest.version === version,
      `Version mismatch in ${rel}: expected ${version}, found ${manifest.version}`,
    );
  }
}

async function fetchOrReuseNativeTarball(spec, pin, cacheDir) {
  const cacheKey = createHash("sha256").update(pin.sha512).digest("hex");
  const cachedPath = join(cacheDir, `${cacheKey}.tgz`);

  try {
    const raw = await readFile(cachedPath);
    const actual = createHash("sha512").update(raw).digest("base64");

    if (actual === pin.sha512) {
      return cachedPath;
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  const pkgLeaf = pin.name.split("/")[1];
  const url = `https://registry.npmjs.org/${pin.name}/-/${pkgLeaf}-${pin.version}.tgz`;

  const { stdout } = await execFileAsync(
    "/usr/bin/curl",
    [
      "-q",
      "--fail",
      "--silent",
      "--show-error",
      "--proto",
      "=https",
      "--max-time",
      "75",
      "--retry",
      "1",
      "--max-filesize",
      "33554432",
      url,
    ],
    { encoding: "buffer", maxBuffer: 34 * 1024 * 1024, timeout: 90_000 },
  );

  const actual = createHash("sha512").update(stdout).digest("base64");
  requireCondition(actual === pin.sha512, `Integrity mismatch for ${spec}`);
  await mkdir(cacheDir, { recursive: true });
  const temp = `${cachedPath}.tmp.${process.pid}`;
  await writeFile(temp, stdout, { mode: 0o600 });
  await rename(temp, cachedPath);

  return cachedPath;
}

async function extractNativePackage(spec, pin, tarballPath, outDir) {
  const match = /-(win32|linux)-(arm64|x64)(?:-glibc)?$/u.exec(pin.name);
  requireCondition(
    match !== null,
    `Unexpected native package name ${pin.name}`,
  );
  const dest = join(outDir, `${match[1]}-${match[2]}`, pin.name);
  await mkdir(dest, { recursive: true });
  await execFileAsync(
    "/usr/bin/tar",
    ["-xzf", tarballPath, "-C", dest, "--strip-components=1"],
    { timeout: 60_000 },
  );

  const manifest = JSON.parse(
    await readFile(join(dest, "package.json"), "utf8"),
  );

  requireCondition(
    manifest.name === pin.name && manifest.version === pin.version,
    `Manifest mismatch for ${spec}`,
  );
}

async function verifyFeed(outDir, platform, arch, version, commit) {
  const layout = companionTargetLayout(platform, arch, version);
  const filePath = join(outDir, layout.name);
  const feedPath = join(outDir, layout.feed);
  const { sha256, sha512, size } = await digestFile(filePath);
  const feedRaw = await readFile(feedPath, "utf8");
  const feedSha256 = createHash("sha256").update(feedRaw).digest("hex");

  const expected = {
    version,
    runtimeVersion: version,
    platform,
    appId: "dev.omnyo.beta",
    url: layout.name,
    sha512,
    size: String(size),
    omnyoSourceCommit: commit,
  };

  for (const [key, value] of Object.entries(expected)) {
    const pattern = new RegExp(`^[ \\t]*(?:- )?${key}: ([^\\r\\n]+)$`, "gmu");
    const matches = [...feedRaw.matchAll(pattern)].map((m) => m[1]);
    requireCondition(
      matches.length === 1 && matches[0] === value,
      `${layout.feed} mismatch for ${key}`,
    );
  }

  return {
    name: layout.name,
    alias: layout.alias,
    feed: layout.feed,
    sha256,
    feedSha256,
  };
}

async function buildTarget(repoRoot, outDir, platform, arch, version, env) {
  const desktopDir = join(repoRoot, "apps", "desktop");
  const layout = companionTargetLayout(platform, arch, version);
  const linux = platform === "linux";
  const nativeDir = join(outDir, `${linux ? "linux" : "win32"}-${arch}`);

  const builderArgs = [
    "node",
    "scripts/run-electron-builder.mjs",
    linux ? "--linux" : "--win",
    `--${arch}`,
  ];

  const file = join(desktopDir, "release", layout.name);

  const targetEnv = {
    ...env,
    OMNYO_TARGET_NATIVE_MODULES_DIR: nativeDir,
  };

  await execFileAsync(
    builderArgs[0],
    linux ? builderArgs.slice(1) : [...builderArgs.slice(1), "--dir"],
    {
      cwd: desktopDir,
      env: targetEnv,
      maxBuffer: 32 * 1024 * 1024,
      timeout: 600_000,
    },
  );

  if (!linux) {
    await execFileAsync(
      builderArgs[0],
      [...builderArgs.slice(1), "--prepackaged", layout.appDir],
      {
        cwd: desktopDir,
        env: targetEnv,
        maxBuffer: 32 * 1024 * 1024,
        timeout: 600_000,
      },
    );
  }

  await execFileAsync(
    "pnpm",
    [
      "exec",
      "tsx",
      "--conditions=source",
      "scripts/generate-public-update-feed.mts",
      "--platform",
      platform,
      "--arch",
      arch,
      "--channel",
      "public-beta",
      "--app",
      join(desktopDir, layout.appDir),
      "--file",
      file,
      "--output",
      join(outDir, layout.feed),
    ],
    { cwd: desktopDir, env, maxBuffer: 16 * 1024 * 1024, timeout: 120_000 },
  );

  const dest = join(outDir, layout.name);
  await copyFile(file, dest);
  const [srcInfo, dstInfo] = await Promise.all([stat(file), stat(dest)]);
  requireCondition(
    srcInfo.size === dstInfo.size,
    `Copy size mismatch for ${layout.name}`,
  );
}

export async function buildDesktopCompanions({
  repoRoot = process.cwd(),
  outDir,
  commit,
  version,
  platforms = ["windows", "linux"],
}) {
  const startedAt = Date.now();
  requireCondition(
    SHA_PATTERN.test(commit),
    "Expected full 40-char commit SHA",
  );
  requireCondition(
    VERSION_PATTERN.test(version),
    `Invalid version "${version}"`,
  );
  requireCondition(isAbsolute(outDir), "Expected absolute --out directory");
  requireCondition(
    Boolean(process.env.OMNYO_BUILD_QUEUE_HELD),
    "Run build-desktop-companions.mjs through scripts/build-queue.mjs",
  );

  const resolvedOut = resolve(outDir);
  await mkdir(resolvedOut, { recursive: true, mode: 0o700 });
  await verifySource(repoRoot, commit, version);

  const { stdout: dfOut } = await execFileAsync(
    "/bin/df",
    ["-k", resolvedOut],
    {
      timeout: 10_000,
    },
  );

  const freeKb = Number(dfOut.trim().split(/\r?\n/u).at(-1)?.split(/\s+/u)[3]);
  requireCondition(
    Number.isFinite(freeKb) && freeKb * 1024 >= MIN_FREE_HEADROOM_BYTES,
    "Insufficient free disk headroom (<16 GiB) for companion builds",
  );

  const distDir = join(repoRoot, "packages", "omnyo-app", "dist");

  const [descRaw, sigRaw, lockText] = await Promise.all([
    readFile(join(distDir, "host-artifact.json"), "utf8"),
    readFile(join(distDir, "host-artifact-signature.json"), "utf8"),
    readFile(join(repoRoot, "pnpm-lock.yaml"), "utf8"),
  ]);

  const desc = JSON.parse(descRaw);
  const sig = JSON.parse(sigRaw);

  const { sha256: tgzSha256 } = await digestFile(
    join(distDir, "host-artifact.tgz"),
  );

  requireCondition(
    desc.version === version &&
      desc.version === sig.version &&
      desc.protocolVersion === sig.protocolVersion &&
      desc.digest === sig.digest &&
      tgzSha256 === desc.digest,
    "Host descriptor/signature mismatch; build and sign runtime first",
  );
  const identityStat = await lstat(join(distDir, "runtime-identity.json"));
  requireCondition(identityStat.isFile(), "Missing runtime-identity.json");

  const pins = extractCompanionNativePins(
    lockText,
    COMPANION_NATIVE_PACKAGES.filter((name) =>
      platforms.some((platform) =>
        name.includes(platform === "windows" ? "-win32-" : "-linux-"),
      ),
    ),
  );

  const cacheDir = resolveGitCommonCacheDir(
    repoRoot,
    "companion-native",
    join(resolvedOut, ".native-cache"),
  );

  await mapLimit(Object.entries(pins), 4, async ([spec, pin]) => {
    const tarball = await fetchOrReuseNativeTarball(spec, pin, cacheDir);
    await extractNativePackage(spec, pin, tarball, resolvedOut);
  });

  await writeAtomicJson(join(resolvedOut, "native.json"), pins);

  const env = {
    ...process.env,
    OMNYO_DESKTOP_RELEASE_CHANNEL: "public-beta",
    OMNYO_RUNTIME_MAC_SIGNING_TEAM: "Z7T4C33A35",
  };

  delete env.OMNYO_TARGET_NATIVE_MODULES_DIR;

  await execFileAsync("pnpm", ["run", "build"], {
    cwd: join(repoRoot, "apps", "desktop"),
    env,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 600_000,
  });

  const packageEnv = { ...env, OMNYO_ALLOW_CROSS_PACKAGE: "1" };

  const targets = platforms.flatMap((platform) =>
    ["arm64", "x64"].map((arch) => [platform, arch]),
  );

  for (const [platform, arch] of targets) {
    await buildTarget(
      repoRoot,
      resolvedOut,
      platform,
      arch,
      version,
      packageEnv,
    );
  }

  await verifySource(repoRoot, commit, version);
  const receipts = {};

  for (const platform of platforms) {
    receipts[platform] = {
      version,
      sourceCommit: commit,
      artifacts: {
        x64: await verifyFeed(resolvedOut, platform, "x64", version, commit),
        arm64: await verifyFeed(
          resolvedOut,
          platform,
          "arm64",
          version,
          commit,
        ),
      },
    };
    await writeAtomicJson(
      join(resolvedOut, `${platform}.json`),
      receipts[platform],
    );
  }

  return {
    commit,
    version,
    platforms,
    elapsedMs: Date.now() - startedAt,
    receipts,
  };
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
        platforms: { type: "string" },
      },
    });

    if (!values.commit || !values.version || !values.out) {
      throw new Error(
        "Usage: node scripts/build-desktop-companions.mjs --commit FULL_SHA --version VERSION --out ABSOLUTE_DIR [--platforms windows,linux]",
      );
    }

    const result = await buildDesktopCompanions({
      repoRoot: resolve(import.meta.dirname, ".."),
      outDir: values.out,
      commit: values.commit,
      version: values.version,
      platforms: parseCompanionPlatforms(values.platforms),
    });

    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    process.stderr.write((error?.message ?? String(error)) + "\n");
    process.exitCode = 1;
  }
}
