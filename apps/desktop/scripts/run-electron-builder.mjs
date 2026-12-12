import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  constants,
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  createDesktopReleaseConfig,
  desktopBuildSelection,
  desktopNativeVersion,
  resolveDesktopBuildPlatform,
  resolveDesktopReleaseChannel,
} from "./desktop-release-channel.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));

const desktopPackageRoot = resolve(scriptDirectory, "..");

const baseConfigPath = resolve(
  desktopPackageRoot,
  "electron-builder.config.json",
);

const generatedConfigPath = resolve(
  desktopPackageRoot,
  ".electron-builder.generated.json",
);

const electronBuilderCli = resolve(
  desktopPackageRoot,
  "node_modules",
  "electron-builder",
  "cli.js",
);

const codeSigningKeys = ["CSC_LINK", "CSC_KEY_PASSWORD"];

const notarizationKeys = [
  "APPLE_ID",
  "APPLE_APP_SPECIFIC_PASSWORD",
  "APPLE_TEAM_ID",
];

const requiredSigningEnvironmentKeys = [
  ...codeSigningKeys,
  ...notarizationKeys,
];

const printConfigFlag = "--print-config";

const execFileAsync = promisify(execFile);

const desktopRequire = createRequire(
  resolve(desktopPackageRoot, "package.json"),
);

async function resolveGitCommonDir(cwd) {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd, encoding: "utf8" },
    );

    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function findElectronCachedZip(cacheRoot, zipName) {
  try {
    const entries = await readdir(cacheRoot, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.isFile() && entry.name === zipName) {
        return join(cacheRoot, entry.name);
      }

      if (entry.isDirectory()) {
        const candidate = join(cacheRoot, entry.name, zipName);

        if (existsSync(candidate)) {
          return candidate;
        }
      }
    }
  } catch {
    return null;
  }

  return null;
}

async function prepareElectronDistCache(targetArch) {
  if (!targetArch) return null;

  let electronPackagePath;

  try {
    electronPackagePath = desktopRequire.resolve("electron/package.json");
  } catch {
    return null;
  }

  const electronPkg = JSON.parse(await readFile(electronPackagePath, "utf8"));
  const electronVersion = electronPkg.version;

  if (!electronVersion) return null;

  const commonDir = await resolveGitCommonDir(desktopPackageRoot);

  if (!commonDir) return null;

  const cacheDir = join(
    commonDir,
    "omnyo-cache",
    "electron-dist",
    `v${electronVersion}-darwin-${targetArch}`,
  );

  const markerPath = join(cacheDir, ".version");

  const defaultAppPath = (root) =>
    join(root, "Electron.app", "Contents", "Resources", "default_app.asar");

  try {
    if (
      existsSync(join(cacheDir, "Electron.app")) &&
      !existsSync(defaultAppPath(cacheDir)) &&
      (await readFile(markerPath, "utf8")).trim() === electronVersion
    ) {
      return cacheDir;
    }
  } catch {}

  await mkdir(dirname(cacheDir), { recursive: true });
  const stageDir = `${cacheDir}.staging-${process.pid}`;
  await rm(stageDir, { recursive: true, force: true });

  try {
    const installedDist = join(dirname(electronPackagePath), "dist");
    let populated = false;

    if (
      targetArch === process.arch &&
      existsSync(join(installedDist, "Electron.app"))
    ) {
      await cp(installedDist, stageDir, {
        recursive: true,
        mode: constants.COPYFILE_FICLONE,
        verbatimSymlinks: true,
      });
      populated = existsSync(join(stageDir, "Electron.app"));
    } else {
      const zipName = `electron-v${electronVersion}-darwin-${targetArch}.zip`;

      const zipPath = await findElectronCachedZip(
        join(homedir(), "Library", "Caches", "electron"),
        zipName,
      );

      if (zipPath) {
        await mkdir(stageDir, { recursive: true });
        await execFileAsync("/usr/bin/ditto", ["-x", "-k", zipPath, stageDir]);
        populated = existsSync(join(stageDir, "Electron.app"));
      }
    }

    if (!populated) {
      await rm(stageDir, { recursive: true, force: true });

      return null;
    }

    await rm(defaultAppPath(stageDir), { force: true });
    await writeFile(join(stageDir, ".version"), `${electronVersion}\n`, "utf8");
    await rm(cacheDir, { recursive: true, force: true });
    await rename(stageDir, cacheDir);

    return existsSync(join(cacheDir, "Electron.app")) &&
      !existsSync(defaultAppPath(cacheDir))
      ? cacheDir
      : null;
  } catch {
    await rm(stageDir, { recursive: true, force: true });

    try {
      return existsSync(join(cacheDir, "Electron.app")) &&
        !existsSync(defaultAppPath(cacheDir)) &&
        (await readFile(markerPath, "utf8")).trim() === electronVersion
        ? cacheDir
        : null;
    } catch {
      return null;
    }
  }
}

function resolveTargetArch(electronBuilderArgs, defaultArch = process.arch) {
  const wantsArm64 = electronBuilderArgs.includes("--arm64");
  const wantsX64 = electronBuilderArgs.includes("--x64");
  const wantsUniversal = electronBuilderArgs.includes("--universal");

  if (wantsUniversal || (wantsArm64 && wantsX64)) return null;

  if (wantsArm64) return "arm64";

  if (wantsX64) return "x64";

  return defaultArch === "x64" ? "x64" : "arm64";
}

function macFileExclusions(targetArch) {
  return [
    "!**/node_modules/better-sqlite3/deps/**",
    "!**/node_modules/better-sqlite3/prebuilds/linux-*",
    "!**/node_modules/better-sqlite3/prebuilds/linuxmusl-*",
    "!**/node_modules/better-sqlite3/prebuilds/win32-*",
    "!**/node_modules/better-sqlite3/prebuilds/android-*",
    ...(targetArch === "arm64"
      ? [
          "!**/node_modules/better-sqlite3/prebuilds/darwin-x64*",
          "!**/node_modules/better-sqlite3/prebuilds/darwin-x64/**",
          "!**/node_modules/@img/sharp-darwin-x64/**",
          "!**/node_modules/@img/sharp-libvips-darwin-x64/**",
        ]
      : targetArch === "x64"
        ? [
            "!**/node_modules/better-sqlite3/prebuilds/darwin-arm64*",
            "!**/node_modules/better-sqlite3/prebuilds/darwin-arm64/**",
            "!**/node_modules/@img/sharp-darwin-arm64/**",
            "!**/node_modules/@img/sharp-libvips-darwin-arm64/**",
          ]
        : []),
  ];
}

function winFileExclusions(targetArch) {
  const opposite = targetArch === "arm64" ? "x64" : "arm64";

  return [
    "!**/node_modules/better-sqlite3/deps/**",
    "!**/node_modules/better-sqlite3/prebuilds/darwin-*",
    "!**/node_modules/better-sqlite3/prebuilds/linux-*",
    "!**/node_modules/better-sqlite3/prebuilds/linuxmusl-*",
    "!**/node_modules/better-sqlite3/prebuilds/android-*",
    `!**/node_modules/better-sqlite3/prebuilds/win32-${opposite}*`,
    `!**/node_modules/better-sqlite3/prebuilds/win32-${opposite}/**`,
    "!**/node_modules/@img/sharp-darwin-*/**",
    "!**/node_modules/@img/sharp-libvips-darwin-*/**",
    "!**/node_modules/@img/sharp-linux*/**",
    "!**/node_modules/@img/sharp-libvips-linux*/**",
    `!**/node_modules/@img/sharp-win32-${opposite}/**`,
    "!**/node_modules/@parcel/watcher-darwin-*/**",
    "!**/node_modules/@parcel/watcher-linux-*/**",
    `!**/node_modules/@parcel/watcher-win32-${opposite}/**`,
  ];
}

function linuxFileExclusions(targetArch) {
  const opposite = targetArch === "arm64" ? "x64" : "arm64";

  return [
    "!**/node_modules/better-sqlite3/deps/**",
    "!**/node_modules/better-sqlite3/prebuilds/darwin-*",
    "!**/node_modules/better-sqlite3/prebuilds/win32-*",
    "!**/node_modules/better-sqlite3/prebuilds/android-*",
    "!**/node_modules/better-sqlite3/prebuilds/linuxmusl-*",
    `!**/node_modules/better-sqlite3/prebuilds/linux-${opposite}*`,
    `!**/node_modules/better-sqlite3/prebuilds/linux-${opposite}/**`,
    "!**/node_modules/@img/sharp-darwin-*/**",
    "!**/node_modules/@img/sharp-libvips-darwin-*/**",
    "!**/node_modules/@img/sharp-win32-*/**",
    "!**/node_modules/@img/sharp-linuxmusl-*/**",
    `!**/node_modules/@img/sharp-linux-${opposite}/**`,
    `!**/node_modules/@img/sharp-libvips-linux-${opposite}/**`,
    "!**/node_modules/@parcel/watcher-darwin-*/**",
    "!**/node_modules/@parcel/watcher-win32-*/**",
    `!**/node_modules/@parcel/watcher-linux-${opposite}-*/**`,
  ];
}

function envValueIsSet(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function missingEnvironmentKeys(keys, env) {
  return keys.filter((key) => !envValueIsSet(env[key]));
}

function presentEnvironmentKeys(keys, env) {
  return keys.filter((key) => envValueIsSet(env[key]));
}

function formatEnvironmentKeyList(keys) {
  if (keys.length === 0) {
    return "none";
  }

  return keys.join(", ");
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function logWarning(message) {
  if (process.env.GITHUB_ACTIONS === "true") {
    console.warn(`::warning::${message}`);

    return;
  }

  console.warn(message);
}

function logSigningPlan(signingPlan) {
  if (signingPlan.mode === "environment") {
    if (signingPlan.identityName) {
      console.log(
        `macOS code signing enabled with CSC_NAME identity "${signingPlan.identityName}".`,
      );
    } else {
      console.log(
        "macOS code signing enabled; electron-builder will derive the identity from CSC_LINK.",
      );
    }
  } else if (signingPlan.mode === "keychain") {
    console.log(
      "macOS code signing via keychain auto-discovery; artifacts stay unsigned if no identity is installed. Notarization skipped.",
    );
  } else {
    logWarning(
      "macOS signing skipped: CSC_IDENTITY_AUTO_DISCOVERY=false and no signing secrets found. Artifacts will be unsigned.",
    );
  }

  if (signingPlan.notarizationEnabled) {
    console.log("macOS notarization enabled.");
  }
}

function autoDiscoveryExplicitlyDisabled(env) {
  return (
    envValueIsSet(env.CSC_IDENTITY_AUTO_DISCOVERY) &&
    env.CSC_IDENTITY_AUTO_DISCOVERY.trim() === "false"
  );
}

function createSigningPlan(env) {
  const presentSigningKeys = presentEnvironmentKeys(
    requiredSigningEnvironmentKeys,
    env,
  );

  const missingSigningKeys = missingEnvironmentKeys(
    requiredSigningEnvironmentKeys,
    env,
  );

  const hasAnySigningKeys = presentSigningKeys.length > 0;
  const hasAllSigningKeys = missingSigningKeys.length === 0;

  if (hasAnySigningKeys && !hasAllSigningKeys) {
    throw new Error(
      `Incomplete macOS signing/notarization environment. Present: ${formatEnvironmentKeyList(
        presentSigningKeys,
      )}. Missing: ${formatEnvironmentKeyList(
        missingSigningKeys,
      )}. Set all required keys or unset all of them for a keychain-signed local build.`,
    );
  }

  if (hasAllSigningKeys) {
    return {
      mode: "environment",
      identityName: envValueIsSet(env.CSC_NAME)
        ? env.CSC_NAME.trim()
        : undefined,
      notarizationEnabled: true,
    };
  }

  return {
    mode: autoDiscoveryExplicitlyDisabled(env) ? "disabled" : "keychain",
    identityName: undefined,
    notarizationEnabled: false,
  };
}

function resolveElectronBuilderConfig(
  baseConfig,
  env,
  electronBuilderArgs,
  version,
) {
  const releaseChannel = resolveDesktopReleaseChannel(env);

  const nativeVersion = desktopNativeVersion(version);
  const signingPlan = createSigningPlan(env);

  if (releaseChannel === "public-beta" && signingPlan.notarizationEnabled)
    throw new Error(
      "Local beta preparation forbids notarization; remove provider signing environment",
    );

  const selectedPlatforms = [
    ["--mac", "macos"],
    ["--win", "windows"],
    ["--linux", "linux"],
  ].filter(([flag]) => electronBuilderArgs.includes(flag));

  if (selectedPlatforms.length > 1)
    throw new Error("Private packaging requires one exact native platform");

  const buildPlatform =
    selectedPlatforms[0]?.[1] ?? resolveDesktopBuildPlatform(process.platform);

  const releaseConfig = createDesktopReleaseConfig(
    releaseChannel,
    buildPlatform,
  );

  const config = cloneJson(baseConfig);

  const mac = {
    ...config.mac,
    icon: releaseConfig.macIconPath,
    notarize: signingPlan.notarizationEnabled,
    bundleShortVersion: nativeVersion.shortVersion,
    bundleVersion: nativeVersion.bundleVersion,
  };

  if (signingPlan.mode === "disabled") {
    mac.identity = null;
  } else if (signingPlan.identityName) {
    mac.identity = signingPlan.identityName;
  } else {
    delete mac.identity;
  }

  config.mac = mac;
  config.linux = {
    ...config.linux,
    executableName: releaseConfig.linuxExecutableName,
    icon: "assets/" + releaseConfig.iconFileName,
  };
  config.win = {
    ...config.win,
    icon: "assets/" + releaseConfig.iconFileName,
  };

  if (electronBuilderArgs.includes("--win")) {
    const winArch = resolveTargetArch(electronBuilderArgs, "x64");

    if (winArch !== null) {
      config.win = {
        ...config.win,
        target: [{ target: "nsis", arch: [winArch] }],
      };
    }

    if (releaseChannel === "public-beta" && !envValueIsSet(env.WIN_CSC_LINK)) {
      config.win = {
        ...config.win,
        signExecutable: false,
      };
    }

    config.extraMetadata = {
      ...config.extraMetadata,
      name: releaseConfig.windowsInstallName,
    };

    if (releaseConfig.windowsInstallGuid !== null)
      config.nsis = { ...config.nsis, guid: releaseConfig.windowsInstallGuid };
  }

  if (electronBuilderArgs.includes("--linux")) {
    const linuxArch = resolveTargetArch(electronBuilderArgs, "x64");

    if (linuxArch !== null) {
      config.linux = {
        ...config.linux,
        target: [{ target: "AppImage", arch: [linuxArch] }],
      };
    }
  }

  if (buildPlatform === "macos") {
    config.extraMetadata = {
      ...config.extraMetadata,
      productName: releaseConfig.applicationName,
    };
  }

  if (releaseChannel === "public-beta") {
    const selection = desktopBuildSelection(releaseChannel);
    config.asarUnpack = config.asarUnpack.filter(
      (entry) => entry !== "dist/omnyo-app-bridge.mjs",
    );
    config.asarUnpack.push(selection.outputDirectory + "/omnyo-app-bridge.mjs");
    config.files = config.files.filter(
      (entry) => entry !== "dist/**" && entry !== "node_modules/**",
    );
    config.files.push({ from: "../..", to: ".", filter: ["LICENSE"] });
    config.files.push({
      from: selection.outputDirectory,
      to: "dist",
      filter: [
        "**/*",
        ...selection.excludedArtifacts.map((file) => "!" + file),
      ],
    });
  }

  config.appId = releaseConfig.appId;
  config.artifactName = releaseConfig.artifactName.replace(
    "${version}",
    nativeVersion.shortVersion,
  );
  config.buildNumber = nativeVersion.buildNumber;
  config.buildVersion = nativeVersion.buildVersion;
  config.productName = releaseConfig.applicationName;
  config.publish = [];

  return {
    config,
    profileName: releaseConfig.profileName,
    releaseChannel,
    signingPlan,
  };
}

function createElectronBuilderEnv(signingPlan, releaseChannel) {
  const childEnv = {
    ...process.env,
  };

  childEnv.CSC_IDENTITY_AUTO_DISCOVERY =
    signingPlan.mode !== "disabled" && !signingPlan.identityName
      ? "true"
      : "false";
  childEnv.OMNYO_SKIP_MAC_BLOCKMAP ??= "1";
  childEnv.ELECTRON_BUILDER_COMPRESSION_LEVEL ??=
    releaseChannel === "public-beta" ? "1" : "3";

  return childEnv;
}

async function readBaseConfig() {
  const configText = await readFile(baseConfigPath, "utf8");

  return JSON.parse(configText);
}

async function writeGeneratedConfig(config) {
  await writeFile(generatedConfigPath, `${JSON.stringify(config, null, 2)}\n`);
}

async function removeGeneratedConfig() {
  await rm(generatedConfigPath, { force: true });
}

async function runElectronBuilder(args, signingPlan, releaseChannel) {
  const child = spawn(
    process.execPath,
    [electronBuilderCli, "--config", generatedConfigPath, ...args],
    {
      cwd: desktopPackageRoot,
      env: createElectronBuilderEnv(signingPlan, releaseChannel),
      stdio: "inherit",
    },
  );

  const exitCode = await new Promise((resolveExitCode) => {
    child.on("error", () => {
      resolveExitCode(1);
    });
    child.on("close", resolveExitCode);
  });

  if (typeof exitCode === "number") {
    process.exitCode = exitCode;

    return;
  }

  process.exitCode = 1;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.some((arg) => arg === "--publish" || arg.startsWith("--publish="))) {
    throw new Error(
      "Private fork publication is disabled. Build locally and review upstream update PRs.",
    );
  }

  const printConfig = args.includes(printConfigFlag);

  const electronBuilderArgs = args.filter((arg) => arg !== printConfigFlag);

  const baseConfig = await readBaseConfig();

  const metadata = JSON.parse(
    await readFile(resolve(desktopPackageRoot, "package.json"), "utf8"),
  );

  const { config, releaseChannel, signingPlan } = resolveElectronBuilderConfig(
    baseConfig,
    process.env,
    electronBuilderArgs,
    metadata.version,
  );

  if (printConfig) {
    console.log(JSON.stringify(config, null, 2));

    return;
  }

  const buildsMac =
    electronBuilderArgs.includes("--mac") ||
    (!electronBuilderArgs.includes("--linux") &&
      !electronBuilderArgs.includes("--win") &&
      process.platform === "darwin");

  const buildsWin =
    electronBuilderArgs.includes("--win") ||
    (!electronBuilderArgs.includes("--mac") &&
      !electronBuilderArgs.includes("--linux") &&
      process.platform === "win32");

  const buildsLinux =
    electronBuilderArgs.includes("--linux") ||
    (!electronBuilderArgs.includes("--mac") &&
      !electronBuilderArgs.includes("--win") &&
      process.platform === "linux");

  if (buildsMac) {
    const targetArch = resolveTargetArch(electronBuilderArgs);
    config.files = [...(config.files ?? []), ...macFileExclusions(targetArch)];
    const cachedElectronDist = await prepareElectronDistCache(targetArch);

    if (cachedElectronDist) {
      config.electronDist = cachedElectronDist;
    }
  } else if (buildsWin) {
    const targetArch = resolveTargetArch(electronBuilderArgs, "x64");

    if (targetArch !== null) {
      config.files = [
        ...(config.files ?? []),
        ...winFileExclusions(targetArch),
      ];
    }
  } else if (buildsLinux) {
    const targetArch = resolveTargetArch(electronBuilderArgs, "x64");

    if (targetArch !== null) {
      config.files = [
        ...(config.files ?? []),
        ...linuxFileExclusions(targetArch),
      ];
    }
  }

  if (
    (electronBuilderArgs.includes("--linux") ||
      electronBuilderArgs.includes("--win")) &&
    !electronBuilderArgs.includes("--mac")
  ) {
    console.log("macOS signing is not applicable for this build.");
  } else {
    logSigningPlan(signingPlan);
  }

  await mkdir(dirname(generatedConfigPath), { recursive: true });
  await writeGeneratedConfig(config);

  try {
    await runElectronBuilder(electronBuilderArgs, signingPlan, releaseChannel);
  } finally {
    await removeGeneratedConfig();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    if (error instanceof Error) {
      console.error(error.message);
    } else {
      console.error(String(error));
    }

    process.exitCode = 1;
  });
}
