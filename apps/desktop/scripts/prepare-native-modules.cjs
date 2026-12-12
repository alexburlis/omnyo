const { execFile, spawn } = require("node:child_process");

const { createHash } = require("node:crypto");

const {
  chmod,
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} = require("node:fs/promises");

const { createRequire } = require("node:module");

const path = require("node:path");

const { pathToFileURL } = require("node:url");

const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

const desktopPackageRoot = path.resolve(__dirname, "..");

const NODE_MODULES_DIRECTORY = "node_modules";

const NODE_PTY_PACKAGE_NAME = "node-pty";

const BETTER_SQLITE3_PACKAGE_NAME = "better-sqlite3";

const PARCEL_WATCHER_PACKAGE_NAME = "@parcel/watcher";

const PACKAGED_NATIVE_PACKAGE_NAMES = [
  NODE_PTY_PACKAGE_NAME,
  BETTER_SQLITE3_PACKAGE_NAME,
  PARCEL_WATCHER_PACKAGE_NAME,
];

const NODE_PTY_PREBUILD_PLATFORMS = ["darwin-arm64", "darwin-x64"];

const NODE_PTY_SPAWN_HELPER_RELATIVE_PATHS = [
  path.join("build", "Release", "spawn-helper"),
  ...NODE_PTY_PREBUILD_PLATFORMS.map((platform) =>
    path.join("prebuilds", platform, "spawn-helper"),
  ),
];

const NODE_PTY_ASAR_HELPER_PATH_REWRITE =
  "helperPath = helperPath.replace('app.asar', 'app.asar.unpacked');";

const NODE_PTY_IDEMPOTENT_ASAR_HELPER_PATH_REWRITE =
  "helperPath = helperPath.replace(/app\\.asar(?!\\.unpacked)/g, 'app.asar.unpacked');";

async function isDirectory(directoryPath) {
  try {
    const entry = await readdir(directoryPath, { withFileTypes: true });

    return Array.isArray(entry);
  } catch {
    return false;
  }
}

function packageNameForNodeModulesDirectory(directoryPath) {
  const parentDirectory = path.dirname(directoryPath);

  if (path.basename(parentDirectory) === NODE_MODULES_DIRECTORY) {
    return path.basename(directoryPath);
  }

  const nodeModulesDirectory = path.dirname(parentDirectory);

  if (
    path.basename(nodeModulesDirectory) === NODE_MODULES_DIRECTORY &&
    path.basename(parentDirectory).startsWith("@")
  ) {
    return `${path.basename(parentDirectory)}/${path.basename(directoryPath)}`;
  }

  return undefined;
}

const SKIPPED_NON_NODE_MODULES_DIRS = new Set([
  "app",
  "dist",
  "server",
  "host-daemon",
]);

function shouldSkipAssetSubtree(parentDirectory, entryName) {
  if (
    entryName === "Frameworks" ||
    entryName.endsWith(".framework") ||
    entryName.endsWith(".lproj")
  ) {
    return true;
  }

  return (
    path.basename(parentDirectory) === "omnyo-app" &&
    SKIPPED_NON_NODE_MODULES_DIRS.has(entryName)
  );
}

async function mapLimit(items, concurrency, fn) {
  if (items.length === 0) return [];
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array(items.length);
  let nextIndex = 0;

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await fn(items[index], index);
      }
    }),
  );

  return results;
}

async function findPackageDirectories(rootPath, packageNames) {
  const packageNameSet = new Set(packageNames);
  const matches = new Map(packageNames.map((packageName) => [packageName, []]));
  let frontier = [rootPath];

  while (frontier.length > 0) {
    const batchResults = await mapLimit(frontier, 32, async (directoryPath) => {
      let entries;

      try {
        entries = await readdir(directoryPath, { withFileTypes: true });
      } catch {
        return [];
      }

      const nextDirs = [];

      for (const entry of entries) {
        if (!entry.isDirectory()) {
          continue;
        }

        if (shouldSkipAssetSubtree(directoryPath, entry.name)) {
          continue;
        }

        const childPath = path.join(directoryPath, entry.name);
        const packageName = packageNameForNodeModulesDirectory(childPath);

        if (packageName !== undefined && packageNameSet.has(packageName)) {
          matches.get(packageName).push(childPath);
          continue;
        }

        nextDirs.push(childPath);
      }

      return nextDirs;
    });

    frontier = batchResults.flat();
  }

  return matches;
}

async function chmodIfPresent(filePath, mode) {
  try {
    await chmod(filePath, mode);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return;
    }

    throw error;
  }
}

async function patchNodePtyHelperPath(packageDirectory) {
  const unixTerminalPath = path.join(
    packageDirectory,
    "lib",
    "unixTerminal.js",
  );

  const source = await readFile(unixTerminalPath, "utf8");

  if (source.includes(NODE_PTY_IDEMPOTENT_ASAR_HELPER_PATH_REWRITE)) {
    return;
  }

  if (!source.includes(NODE_PTY_ASAR_HELPER_PATH_REWRITE)) {
    throw new Error(
      `Unable to patch ${NODE_PTY_PACKAGE_NAME} helper path rewrite in ${unixTerminalPath}`,
    );
  }

  await writeFile(
    unixTerminalPath,
    source.replace(
      NODE_PTY_ASAR_HELPER_PATH_REWRITE,
      NODE_PTY_IDEMPOTENT_ASAR_HELPER_PATH_REWRITE,
    ),
  );
}

async function prepareNodePtyPackageDirectory(packageDirectory) {
  await patchNodePtyHelperPath(packageDirectory);

  await Promise.all(
    NODE_PTY_SPAWN_HELPER_RELATIVE_PATHS.map((relativePath) =>
      chmodIfPresent(path.join(packageDirectory, relativePath), 0o755),
    ),
  );
}

function resolveBetterSqlite3PrebuildArguments({
  electronVersion,
  arch,
  platform,
}) {
  return [
    "--runtime=electron",
    `--target=${electronVersion}`,
    `--arch=${arch}`,
    `--platform=${platform}`,
  ];
}

async function runPrebuildInstall(packageDirectory, prebuildArguments) {
  const requireFromPackage = createRequire(
    path.join(packageDirectory, "package.json"),
  );

  const prebuildInstallBinPath = requireFromPackage.resolve(
    "prebuild-install/bin.js",
  );

  const exitCode = await new Promise((resolveExitCode) => {
    const child = spawn(
      process.execPath,
      [prebuildInstallBinPath, ...prebuildArguments],
      {
        cwd: packageDirectory,
        stdio: "inherit",
      },
    );

    child.on("error", () => resolveExitCode(1));
    child.on("close", resolveExitCode);
  });

  if (exitCode !== 0) {
    throw new Error(
      `prebuild-install for ${BETTER_SQLITE3_PACKAGE_NAME} exited with code ${
        exitCode ?? "null"
      } (arguments: ${prebuildArguments.join(" ")}). The packaged app needs the ` +
        "Electron-ABI binary; refusing to ship a mismatched build.",
    );
  }
}

async function prepareBetterSqlite3PackageDirectory(packageDirectory, options) {
  const packageJson = JSON.parse(
    await readFile(path.join(packageDirectory, "package.json"), "utf8"),
  );

  const supportsLegacyPrebuild =
    typeof packageJson.dependencies?.["prebuild-install"] === "string";

  const canVerify =
    options.platform === process.platform &&
    options.arch === process.arch &&
    options.electronVersion === resolveElectronVersion();

  const electron = createRequire(path.join(desktopPackageRoot, "package.json"))(
    "electron",
  );

  const verify = () =>
    execFileAsync(
      electron,
      [
        "-e",
        "const Database = require(process.argv[1]); const db = new Database(':memory:'); if (db.prepare('SELECT 1 AS value').get().value !== 1) throw new Error('SQLite verification failed'); db.close();",
        packageDirectory,
      ],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        timeout: 30_000,
      },
    );

  if (canVerify) {
    try {
      await verify();

      return;
    } catch (error) {
      if (!supportsLegacyPrebuild) throw error;
    }
  } else if (!supportsLegacyPrebuild) {
    const prebuildPath = path.join(
      packageDirectory,
      "prebuilds",
      `${options.platform}-${options.arch}.node`,
    );

    if (!require("node:fs").existsSync(prebuildPath)) {
      throw new Error(
        `Missing ${BETTER_SQLITE3_PACKAGE_NAME} prebuild for ${options.platform}-${options.arch}: ${prebuildPath}`,
      );
    }

    return;
  }

  await runPrebuildInstall(
    packageDirectory,
    resolveBetterSqlite3PrebuildArguments(options),
  );

  if (canVerify) await verify();
}

function parcelWatcherPlatformPackageName({ arch, platform }) {
  return platform === "linux"
    ? `${PARCEL_WATCHER_PACKAGE_NAME}-linux-${arch}-glibc`
    : `${PARCEL_WATCHER_PACKAGE_NAME}-${platform}-${arch}`;
}

function resolveTargetNativePackageDirectory(
  packageName,
  fallbackFromDirectory,
) {
  const overrideRoot = process.env.OMNYO_TARGET_NATIVE_MODULES_DIR?.trim();

  if (overrideRoot) {
    const candidate = path.join(overrideRoot, ...packageName.split("/"));

    if (require("node:fs").existsSync(path.join(candidate, "package.json"))) {
      return candidate;
    }
  }

  return path.dirname(
    createRequire(path.join(fallbackFromDirectory, "package.json")).resolve(
      packageName,
    ),
  );
}

async function stageSharpPlatformPackages(runtimeRoot, { arch, platform }) {
  const overrideRoot = process.env.OMNYO_TARGET_NATIVE_MODULES_DIR?.trim();

  if (!overrideRoot) return false;

  const mediaCodecDir = path.join(
    runtimeRoot,
    "server",
    "dist",
    "builtin-plugins",
    "canvas",
    "dist",
    "media-codec",
  );

  const sharpDir = path.join(mediaCodecDir, NODE_MODULES_DIRECTORY, "sharp");

  if (!(await isDirectory(sharpDir))) return false;

  const requiredPackages =
    platform === "linux"
      ? [`@img/sharp-linux-${arch}`, `@img/sharp-libvips-linux-${arch}`]
      : platform === "win32"
        ? [`@img/sharp-win32-${arch}`]
        : [`@img/sharp-darwin-${arch}`, `@img/sharp-libvips-darwin-${arch}`];

  const expectedBaseNames = new Set([
    "colour",
    ...requiredPackages.map((name) => path.basename(name)),
  ]);

  const imgScopeDir = path.join(mediaCodecDir, NODE_MODULES_DIRECTORY, "@img");
  await mkdir(imgScopeDir, { recursive: true });

  const existing = await readdir(imgScopeDir).catch(() => []);

  for (const entry of existing) {
    if (entry.startsWith("sharp-") && !expectedBaseNames.has(entry)) {
      await rm(path.join(imgScopeDir, entry), {
        force: true,
        recursive: true,
      });
    }
  }

  for (const pkgName of requiredPackages) {
    const targetDir = path.join(imgScopeDir, path.basename(pkgName));

    if (!(await isDirectory(targetDir))) {
      const sourceDir = resolveTargetNativePackageDirectory(
        pkgName,
        path.join(desktopPackageRoot, NODE_MODULES_DIRECTORY, "omnyo-app"),
      );

      await cp(sourceDir, targetDir, { dereference: true, recursive: true });
    }
  }

  await writeFile(
    path.join(mediaCodecDir, "platform.json"),
    JSON.stringify({ platform, arch }) + "\n",
  );

  return true;
}

async function prepareParcelWatcherPackageDirectory(packageDirectory, options) {
  const platformPackageName = parcelWatcherPlatformPackageName(options);

  if (platformPackageName === undefined) {
    return;
  }

  const parcelScopeDir = path.dirname(packageDirectory);
  const expectedBaseName = path.basename(platformPackageName);
  const packagedPlatformDirectory = path.join(parcelScopeDir, expectedBaseName);

  if (process.env.OMNYO_TARGET_NATIVE_MODULES_DIR?.trim()) {
    const existing = await readdir(parcelScopeDir).catch(() => []);

    for (const entry of existing) {
      if (entry.startsWith("watcher-") && entry !== expectedBaseName) {
        await rm(path.join(parcelScopeDir, entry), {
          force: true,
          recursive: true,
        });
      }
    }
  }

  if (!(await isDirectory(packagedPlatformDirectory))) {
    const workspaceWatcherDirectory = resolveTargetNativePackageDirectory(
      PARCEL_WATCHER_PACKAGE_NAME,
      path.join(desktopPackageRoot, NODE_MODULES_DIRECTORY, "omnyo-app"),
    );

    await cp(
      resolveTargetNativePackageDirectory(
        platformPackageName,
        workspaceWatcherDirectory,
      ),
      packagedPlatformDirectory,
      { dereference: true, recursive: true },
    );
  }

  if (
    options.platform !== process.platform ||
    options.arch !== process.arch ||
    options.electronVersion !== resolveElectronVersion()
  ) {
    return;
  }

  const electron = createRequire(path.join(desktopPackageRoot, "package.json"))(
    "electron",
  );

  await execFileAsync(
    electron,
    ["-e", "require(process.argv[1]);", packagedPlatformDirectory],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      timeout: 30_000,
    },
  );
}

async function preparePackagedNativeModules(appOutDir, options = {}) {
  if (!(await isDirectory(appOutDir))) {
    throw new Error(`Packaged app output does not exist: ${appOutDir}`);
  }

  const packageDirectories = await findPackageDirectories(
    appOutDir,
    PACKAGED_NATIVE_PACKAGE_NAMES,
  );

  const nodePtyDirectories = packageDirectories.get(NODE_PTY_PACKAGE_NAME);

  if (nodePtyDirectories.length === 0) {
    throw new Error(
      `Unable to find ${NODE_PTY_PACKAGE_NAME} under ${appOutDir}`,
    );
  }

  if (options.electronVersion === undefined) {
    await Promise.all(nodePtyDirectories.map(prepareNodePtyPackageDirectory));

    return { betterSqlite3Directories: [], nodePtyDirectories };
  }

  const betterSqlite3Directories = packageDirectories.get(
    BETTER_SQLITE3_PACKAGE_NAME,
  );

  if (betterSqlite3Directories.length === 0) {
    throw new Error(
      `Unable to find ${BETTER_SQLITE3_PACKAGE_NAME} under ${appOutDir}`,
    );
  }

  const parcelWatcherDirectories = packageDirectories.get(
    PARCEL_WATCHER_PACKAGE_NAME,
  );

  if (parcelWatcherDirectories.length === 0) {
    throw new Error(
      `Unable to find ${PARCEL_WATCHER_PACKAGE_NAME} under ${appOutDir}`,
    );
  }

  await Promise.all([
    ...nodePtyDirectories.map(prepareNodePtyPackageDirectory),
    ...betterSqlite3Directories.map((packageDirectory) =>
      prepareBetterSqlite3PackageDirectory(packageDirectory, {
        arch: options.arch,
        electronVersion: options.electronVersion,
        platform: options.platform,
      }),
    ),
    ...parcelWatcherDirectories.map((packageDirectory) =>
      prepareParcelWatcherPackageDirectory(packageDirectory, {
        arch: options.arch,
        electronVersion: options.electronVersion,
        platform: options.platform,
      }),
    ),
  ]);

  return { betterSqlite3Directories, nodePtyDirectories };
}

function resolveElectronVersion() {
  const requireFromDesktop = createRequire(
    path.join(desktopPackageRoot, "package.json"),
  );

  return requireFromDesktop("electron/package.json").version;
}

function resolveArchName(context) {
  try {
    const { Arch } = require("electron-builder");
    const archName = Arch[context.arch];

    if (typeof archName === "string") {
      return archName;
    }
  } catch {}

  return process.arch;
}

async function restorePackagedRuntimeDependencyManifests(
  runtimeRoot,
  sourceRoot,
  runtimeIdentity,
  options = {},
) {
  const skipForeignSharp = options.skipForeignSharp === true;

  const manifestFiles = runtimeIdentity.files.filter(
    (file) =>
      file.path.endsWith("/package.json") &&
      file.path.includes(`/${NODE_MODULES_DIRECTORY}/`) &&
      (!skipForeignSharp ||
        !file.path.includes("/media-codec/node_modules/@img/sharp-")),
  );

  await mapLimit(manifestFiles, 32, async (file) => {
    const bytes = await readFile(
      path.join(sourceRoot, ...file.path.split("/")),
    );

    if (createHash("sha256").update(bytes).digest("hex") !== file.sha256)
      throw new Error(
        `Runtime dependency manifest differs from its identity: ${file.path}`,
      );

    await writeFile(path.join(runtimeRoot, ...file.path.split("/")), bytes);
  });
}

async function afterPack(context) {
  const arch = resolveArchName(context);
  const platform = context.electronPlatformName ?? process.platform;

  const isCrossHost = platform !== process.platform || arch !== process.arch;

  if (isCrossHost && process.env.OMNYO_ALLOW_CROSS_PACKAGE !== "1") {
    throw new Error("Packaged npm verification requires a native target host");
  }

  await preparePackagedNativeModules(context.appOutDir, {
    arch,
    electronVersion: resolveElectronVersion(),
    platform,
  });
  const { smokePackagedNpm } = await import("./smoke-packaged-npm.mjs");
  const productName = context.packager.appInfo.productFilename;

  const appBinary =
    platform === "darwin"
      ? path.join(
          context.appOutDir,
          `${productName}.app`,
          "Contents",
          "MacOS",
          productName,
        )
      : path.join(
          context.appOutDir,
          platform === "win32"
            ? `${productName}.exe`
            : context.packager.executableName,
        );

  if (!isCrossHost) {
    await smokePackagedNpm(appBinary);
  }

  const binaryStat = await require("node:fs/promises").stat(appBinary, {
    bigint: true,
  });

  const resourcesPath =
    platform === "darwin"
      ? path.join(
          context.appOutDir,
          `${productName}.app`,
          "Contents",
          "Resources",
        )
      : path.join(context.appOutDir, "resources");

  const runtimeRoot = path.join(
    resourcesPath,
    "app.asar.unpacked",
    "node_modules",
    "omnyo-app",
  );

  const stagedMediaCodec = await stageSharpPlatformPackages(runtimeRoot, {
    arch,
    platform,
  });

  const { createRuntimeIdentity, readRuntimeIdentity, verifyRuntimeIdentity } =
    await import(
      pathToFileURL(
        path.join(runtimeRoot, "dist", "runtime-identity-verifier.js"),
      ).href
    );

  let runtimeIdentity = await readRuntimeIdentity(runtimeRoot);
  await restorePackagedRuntimeDependencyManifests(
    runtimeRoot,
    path.join(desktopPackageRoot, NODE_MODULES_DIRECTORY, "omnyo-app"),
    runtimeIdentity,
    { skipForeignSharp: stagedMediaCodec },
  );

  if (stagedMediaCodec) {
    runtimeIdentity = await createRuntimeIdentity(runtimeRoot, {
      runtimeVersion: runtimeIdentity.runtimeVersion,
      hostDaemonProtocolVersion: runtimeIdentity.hostDaemonProtocolVersion,
    });

    await writeFile(
      path.join(runtimeRoot, "dist", "runtime-identity.json"),
      JSON.stringify(runtimeIdentity) + "\n",
    );
  }

  await verifyRuntimeIdentity(runtimeRoot, runtimeIdentity);

  await writeFile(
    path.join(
      path.dirname(context.appOutDir),
      `.smoke-npm-receipt-${path.basename(context.appOutDir)}.json`,
    ),
    JSON.stringify({
      binarySignature: `${binaryStat.dev}:${binaryStat.ino}:${binaryStat.size}:${binaryStat.mtimeNs}`,
      runtimeSha256: runtimeIdentity.runtimeSha256,
    }) + "\n",
    { mode: 0o600 },
  );

  const desktopPackage = JSON.parse(
    await readFile(path.join(desktopPackageRoot, "package.json"), "utf8"),
  );

  if (
    desktopPackage.version !== runtimeIdentity.runtimeVersion ||
    context.packager.appInfo.version !==
      require("semver").clean(runtimeIdentity.runtimeVersion)
  )
    throw new Error("Private desktop and runtime versions differ");

  const { writePrivateUpdateCacheMetadata } =
    await import("./private-update-cache.mjs");

  await writePrivateUpdateCacheMetadata(
    resourcesPath,
    context.packager.appInfo.id,
    platform,
  );

  if (platform === "win32" || platform === "linux") {
    const { createHash } = require("node:crypto");
    const executable = path.basename(appBinary);
    await writeFile(
      path.join(resourcesPath, "private-update-identity.json"),
      JSON.stringify({
        schema: 1,
        appId: context.packager.appInfo.id,
        version: context.packager.appInfo.version.split("+")[0],
        runtimeVersion: runtimeIdentity.runtimeVersion,
        protocolVersion: runtimeIdentity.hostDaemonProtocolVersion,
        runtimeSha256: runtimeIdentity.runtimeSha256,
        executable,
        executableSha256: createHash("sha256")
          .update(await readFile(appBinary))
          .digest("hex"),
        desktopSha256: createHash("sha256")
          .update(await readFile(path.join(resourcesPath, "app.asar")))
          .digest("hex"),
      }) + "\n",
      { mode: 0o644 },
    );
  }
}

function parseStandaloneArguments(argv) {
  const options = {};
  let appOutDir;

  for (const argument of argv) {
    const electronVersionMatch = argument.match(/^--electron-version=(.+)$/);

    if (electronVersionMatch) {
      options.electronVersion = electronVersionMatch[1];
      continue;
    }

    const archMatch = argument.match(/^--arch=(.+)$/);

    if (archMatch) {
      options.arch = archMatch[1];
      continue;
    }

    const platformMatch = argument.match(/^--platform=(.+)$/);

    if (platformMatch) {
      options.platform = platformMatch[1];
      continue;
    }

    appOutDir = argument;
  }

  if (options.arch === undefined) {
    options.arch = process.arch;
  }

  if (options.platform === undefined) {
    options.platform = process.platform;
  }

  return { appOutDir, options };
}

async function main() {
  const { appOutDir, options } = parseStandaloneArguments(
    process.argv.slice(2),
  );

  if (appOutDir === undefined || appOutDir.length === 0) {
    throw new Error(
      "Usage: node apps/desktop/scripts/prepare-native-modules.cjs <appOutDir> " +
        "[--electron-version=<version>] [--arch=<arch>] [--platform=<platform>]",
    );
  }

  await preparePackagedNativeModules(path.resolve(appOutDir), options);
}

module.exports = afterPack;

module.exports.parseStandaloneArguments = parseStandaloneArguments;

module.exports.restorePackagedRuntimeDependencyManifests =
  restorePackagedRuntimeDependencyManifests;

module.exports.resolveBetterSqlite3PrebuildArguments =
  resolveBetterSqlite3PrebuildArguments;

if (require.main === module) {
  main().catch((error) => {
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error);

    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
