#!/usr/bin/env node
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isDeepStrictEqual,
  parseArgs as parseNodeArgs,
  promisify,
} from "node:util";
import {
  ANDROID_METADATA_NAME,
  ANDROID_RELEASE_TAG,
  FEED_NAME,
  LINUX_FEED_NAMES,
  LINUX_RELEASE_TAG,
  RELEASE_TAG,
  WINDOWS_FEED_NAMES,
  WINDOWS_RELEASE_TAG,
} from "../packages/config/src/public-mac-release.mjs";
import { parseReleaseVersion } from "../packages/config/src/release-version.mjs";
import {
  isReleaseNeutralManifestChange,
  isDeliveryScript,
  isUnpackagedInput,
} from "./lib/release-version-inputs.mjs";
import {
  createReleaseDependencyMatcher,
  desktopBuildRoots,
} from "./lib/pnpm-lock-scope.mjs";
import { filterMobileChangedPaths } from "./lib/mobile-inputs.mjs";
import {
  classifyHotInputs,
  desktopTargetsForDiff,
  isChimeSound,
} from "./lib/public-hot-inputs.mjs";
import { planPublicHot } from "./lib/public-hot-plan.mjs";
import {
  applyReleaseVersionParity,
  selectedPlatforms,
  DESKTOP_LOCKSTEP_CHANNEL_IDS,
} from "./lib/release-version-parity.mjs";

const RELEASES_REPO = "alexburlis/omnyo";

const execFileAsync = promisify(execFile);

async function runDiscoveryCommand(command, args, options) {
  const { stdout } = await execFileAsync(command, args, options);

  return stdout;
}

const CONTAINER_PACKAGED_TESTS = new Set([
  "apps/demo-server/test.mjs",
  "apps/demo-server/reviewer.test.mjs",
  "apps/landing/scripts/chibistack-test.mjs",
]);

const LANDING_DOMAIN_FILES = new Set([
  "packages/domain/package.json",
  "packages/domain/src/site-usage.ts",
  "packages/domain/src/site-usage-client.ts",
  "packages/domain/src/usage-telemetry.ts",
  "packages/domain/src/explore-catalog.ts",
  "packages/domain/src/workflow-catalog-release.ts",
]);

const DEFAULT_PRIVATE_PLAN_SCRIPT = join(
  homedir(),
  "Library/Application Support/omnyo-private-releases/publisher/scripts/private-delivery-plan.mjs",
);

const DEFAULT_COOLIFY_API = join(homedir(), "bin/coolify-api");

const WORKSPACE_CONTAINERS = new Set([
  "apps",
  "packages",
  "plugins",
  "standalone-plugins",
  "tests",
  "examples/plugins",
]);

const PUBLIC_MAC_BUILD_ROOTS = new Set(["apps/desktop", "packages/omnyo-app"]);

function git(repository, args) {
  return execFileSync("git", args, {
    cwd: repository,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function tryCommit(repository, revision) {
  if (typeof revision !== "string" || !revision || revision.startsWith("-")) {
    return null;
  }

  try {
    const resolved = git(repository, [
      "rev-parse",
      "--verify",
      "--quiet",
      `${revision}^{commit}`,
    ]).trim();

    return /^[a-f0-9]{40}$/u.test(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

function tryReadGitFile(repository, revision, path) {
  try {
    return git(repository, ["show", `${revision}:${path}`]);
  } catch {
    return null;
  }
}

function changedFilesBetween(repository, baseCommit, headCommit) {
  if (!baseCommit || !headCommit || baseCommit === headCommit) return [];

  const raw = git(repository, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    baseCommit,
    headCommit,
  ]);

  return raw ? raw.split("\0").filter(Boolean) : [];
}

function isPackagedTemplate(path) {
  return path.startsWith("packages/templates/src/templates/");
}

function isIgnoredDocOrTest(path) {
  if (CONTAINER_PACKAGED_TESTS.has(path) || isPackagedTemplate(path))
    return false;

  return (
    isUnpackagedInput(path) ||
    /\.md$/u.test(path) ||
    /^(?:docs|tests|examples)\//u.test(path) ||
    /(?:^|\/)(?:README(?:\.(?:txt|rst))?|AGENTS\.md|DESIGN\.md|LICENSE|NOTICE)$/u.test(
      path,
    ) ||
    /(?:\.(?:test|spec|stories|e2e)\.[cm]?[jt]sx?$|(?:^|\/)(?:test|tests|testing|e2e|__tests__|__snapshots__|\.ladle)\/|(?:^|\/)(?:vitest|playwright)\.[^/]+$)/u.test(
      path,
    )
  );
}

function loadWorkspaceGraph(repository, revision) {
  const packagesByName = new Map();
  const manifests = new Map();

  const listed = git(repository, [
    "ls-tree",
    "-r",
    "-z",
    revision,
    "--",
    ...WORKSPACE_CONTAINERS,
  ]);

  const inputs = [];

  for (const entry of listed.split("\0")) {
    const tab = entry.indexOf("\t");
    const path = entry.slice(tab + 1);

    if (
      basename(path) !== "package.json" ||
      !WORKSPACE_CONTAINERS.has(dirname(dirname(path)))
    )
      continue;

    if (basename(dirname(path)).startsWith(".bundled-stage-")) continue;
    const [mode, type, oid] = entry.slice(0, tab).split(" ");

    if (type !== "blob" || !mode.startsWith("100"))
      throw new Error("Indirect workspace manifest " + path);
    inputs.push({ path, oid });
  }

  const batch = execFileSync("git", ["cat-file", "--batch"], {
    cwd: repository,
    timeout: 60_000,
    maxBuffer: 32 * 1024 * 1024,
    input: inputs.map(({ oid }) => oid + "\n").join(""),
  });

  let offset = 0;

  for (const { path: manifestPath, oid } of inputs) {
    const dir = dirname(manifestPath);
    const headerEnd = batch.indexOf(10, offset);

    const [hash, type, size] = batch
      .toString("ascii", offset, headerEnd)
      .split(" ");

    const end = headerEnd + 1 + Number(size);

    if (
      hash !== oid ||
      type !== "blob" ||
      !Number.isSafeInteger(end) ||
      batch[end] !== 10
    )
      throw new Error("Incomplete workspace manifest " + manifestPath);
    let manifest;

    try {
      manifest = JSON.parse(batch.toString("utf8", headerEnd + 1, end));
      offset = end + 1;
    } catch (error) {
      throw new Error(
        `Cannot read workspace manifest ${manifestPath} at ${revision}.`,
        {
          cause: error,
        },
      );
    }

    if (typeof manifest?.name !== "string" || !manifest.name) {
      throw new Error(`Missing workspace package name in ${manifestPath}.`);
    }

    const existing = packagesByName.get(manifest.name);

    if (existing) {
      throw new Error(
        `Duplicate workspace package ${manifest.name} in ${existing} and ${dir}.`,
      );
    }

    packagesByName.set(manifest.name, dir);
    manifests.set(dir, manifest);
  }

  return { packagesByName, manifests };
}

function resolveWorkspaceClosure(graph, rootDirs, buildRoots = new Set()) {
  const visited = new Set(rootDirs);

  for (const dir of visited) {
    const manifest = graph.manifests.get(dir);

    if (!manifest) {
      throw new Error(`Missing workspace manifest ${dir}/package.json.`);
    }

    const deps = {
      ...(buildRoots.has(dir) ? manifest.devDependencies : {}),
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
    };

    for (const [depName, spec] of Object.entries(deps)) {
      if (typeof spec !== "string" || !spec.startsWith("workspace:")) continue;
      const depDir = graph.packagesByName.get(depName);

      if (!depDir) {
        throw new Error(
          `Missing workspace dependency ${depName} in ${dir}/package.json.`,
        );
      }

      visited.add(depDir);
    }
  }

  return visited;
}

function startsWithAny(path, roots) {
  return [...roots].some(
    (root) => path === root || path.startsWith(`${root}/`),
  );
}

function isBuildInfra(path) {
  return /^(?:patches\/|pnpm-lock\.yaml$)/u.test(path);
}

const mobileTargets = new Map([
  ["plugins/with-private-ios.js", "ios"],
  ["plugins/with-webkit-cookie-warmup.js", "ios"],
  ["plugins/with-push-consent.js", "android"],
  ["plugins/with-selection-accent.js", "android"],
  ["src/theme/android-overrides.css", "android"],
  ["scripts/build-android-local.sh", "android"],
  ["scripts/build-android-dev.sh", "dev"],
  ["scripts/publish-android-apk.mjs", "distribution"],
  ["scripts/testflight-distribute.mjs", "distribution"],
  ["assets/android-icon-foreground-dev.png", "dev"],
  ["assets/icon-dev.png", "dev"],
  ["assets/favicon-dev.png", "web"],
  ["assets/favicon.png", "web"],
]);

function mobileTarget(path) {
  const suffix = /\.(android|ios)\.[cm]?[jt]sx?$/u.exec(path);

  if (suffix) return suffix[1];

  if (!path.startsWith("apps/mobile/")) return null;
  const relative = path.slice("apps/mobile/".length);

  if (relative.startsWith("plugins/ios-identity-handoff/")) return "ios";

  if (relative.startsWith("script/ios-performance-acceptance/")) return "test";

  return (
    mobileTargets.get(relative) ??
    /^(?:assets\/|plugins\/with-)?(android|ios)(?:-|\/)/u.exec(relative)?.[1] ??
    null
  );
}

const expoPluginFields = new Map([
  ["expo-build-properties", { ios: ["ios"], android: ["android"] }],
  [
    "expo-splash-screen",
    { ios: ["ios", "enableFullScreenImage_legacy"], android: ["android"] },
  ],
  [
    "expo-notifications",
    {
      ios: ["mode", "enableBackgroundRemoteNotifications"],
      android: ["icon", "color", "defaultChannel"],
    },
  ],
  [
    "expo-camera",
    {
      ios: ["cameraPermission", "microphonePermission"],
      android: ["recordAudioAndroid"],
    },
  ],
  [
    "expo-secure-store",
    { ios: ["faceIDPermission"], android: ["configureAndroidBackup"] },
  ],
  ["expo-image", { ios: ["disableLibdav1d"] }],
  [
    "expo-quick-actions",
    { ios: ["iosIcons", "iosActions"], android: ["androidIcons"] },
  ],
  ["expo-router", { ios: ["headOrigin"] }],
]);

const isOptions = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function nativePlugins(plugins, other) {
  const result = [];

  for (const entry of plugins) {
    const [name, options] = Array.isArray(entry) ? entry : [entry];

    if (typeof name !== "string") throw new Error("Invalid Expo plugin");

    if (name.startsWith("./plugins/")) {
      const path = "apps/mobile/" + name.slice(2);

      if (mobileTarget(path.endsWith(".js") ? path : path + ".js") === other)
        continue;
    }

    const fields = expoPluginFields.get(name);

    if (
      !fields ||
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      !isOptions(options)
    ) {
      result.push(entry);
      continue;
    }

    for (const key of fields[other] ?? []) delete options[key];

    if (name === "expo-router" && isOptions(options.asyncRoutes)) {
      delete options.asyncRoutes[other];
      delete options.asyncRoutes.web;

      if (!Object.keys(options.asyncRoutes).length) delete options.asyncRoutes;
    }

    result.push(Object.keys(options).length ? entry : name);
  }

  return result;
}

function mobileInputsFor(platform, paths, repository, baseline, head) {
  return paths?.filter((path) => {
    if (isUnpackagedInput(path)) return false;

    if (path !== "apps/mobile/app.json")
      return (mobileTarget(path) ?? platform) === platform;

    const other = platform === "ios" ? "android" : "ios";

    try {
      const manifests = [baseline, head].map((revision) => {
        const manifest = JSON.parse(tryReadGitFile(repository, revision, path));
        const expo = manifest?.expo;

        if (
          !isOptions(expo) ||
          (expo.plugins !== undefined && !Array.isArray(expo.plugins))
        )
          return null;
        delete expo[other];
        delete expo.web;
        expo.plugins = nativePlugins(expo.plugins ?? [], other);

        return manifest;
      });

      return manifests.includes(null) || !isDeepStrictEqual(...manifests);
    } catch {
      return true;
    }
  });
}

function matchesPublicMac(path, macDepDirs) {
  if (path === "LICENSE" || isPackagedTemplate(path)) return true;

  if (isIgnoredDocOrTest(path)) return false;

  if (isDeliveryScript(path)) return false;

  if (path === "apps/mobile/scripts/testflight-distribute.mjs") return false;

  if (
    path.startsWith("plugins/") ||
    (path.startsWith("standalone-plugins/") &&
      !path.startsWith("standalone-plugins/test-harness/")) ||
    path === "plugins/omnyo-official.json" ||
    path.startsWith("scripts/") ||
    path === "pnpm-workspace.yaml" ||
    path === "turbo.json" ||
    path === "package.json" ||
    isBuildInfra(path)
  ) {
    return true;
  }

  return startsWithAny(path, macDepDirs);
}

function matchesLanding(path) {
  if (isIgnoredDocOrTest(path)) return false;

  if (
    [
      "scripts/lib/hosted-bundle.mjs",
      "packages/host-daemon-contract/src/host-artifact-signature.ts",
      "apps/demo-server/source-revision",
    ].includes(path)
  )
    return true;

  return (
    path.startsWith("apps/web/") ||
    path.startsWith("apps/landing/") ||
    path.startsWith("packages/shared-ui/src/") ||
    path === "packages/shared-ui/package.json" ||
    path.startsWith("packages/config/src/") ||
    path === "packages/config/package.json" ||
    path.startsWith("packages/process-utils/src/") ||
    path === "packages/process-utils/package.json" ||
    path.startsWith("packages/tsconfig/") ||
    path.startsWith("plugins/plugin-api-docs/") ||
    /^plugins\/[^/]+\/(?:package\.json|(?:icons\/)?[^/]+\.svg)$/u.test(path) ||
    path === "assets/omnyo-logo.svg" ||
    LANDING_DOMAIN_FILES.has(path) ||
    isBuildInfra(path)
  );
}

function matchesDemo(path, appDepDirs) {
  if (isIgnoredDocOrTest(path)) return false;

  if (
    [
      "scripts/lib/hosted-bundle.mjs",
      "packages/host-daemon-contract/src/host-artifact-signature.ts",
      "apps/demo-server/source-revision",
    ].includes(path)
  )
    return true;

  if (
    path.startsWith("apps/demo-server/") ||
    path.startsWith("apps/app/") ||
    path.startsWith("standalone-plugins/chat-topics/") ||
    path.startsWith("packages/plugin-sdk/") ||
    path.startsWith("packages/plugin-build/") ||
    isBuildInfra(path)
  ) {
    return true;
  }

  return startsWithAny(path, appDepDirs);
}

function matchesRelayCode(path, relayDepDirs) {
  if (isIgnoredDocOrTest(path)) return false;

  if (
    path.startsWith("apps/relay/") ||
    path === "scripts/build-node-entry.mjs" ||
    path === "scripts/write-public-asset-manifest.mjs" ||
    isBuildInfra(path)
  ) {
    return true;
  }

  return startsWithAny(path, relayDepDirs);
}

function matchesRelayPublicAssets(path, appDepDirs) {
  if (isIgnoredDocOrTest(path)) return false;

  if (
    path.startsWith("apps/app/") ||
    path.startsWith("packages/plugin-registry/") ||
    path === "assets/omnyo-logo.svg"
  ) {
    return true;
  }

  return startsWithAny(path, appDepDirs);
}

function resolveCommitForReleaseVersion(repository, version) {
  if (!version) return null;

  try {
    const sha = git(repository, [
      "log",
      `--grep=^Release Omnyo ${version}$`,
      "--format=%H",
      "-n",
      "1",
      "origin/main",
    ]).trim();

    if (!/^[a-f0-9]{40}$/u.test(sha)) return null;

    const pkgRaw = tryReadGitFile(
      repository,
      sha,
      "packages/omnyo-app/package.json",
    );

    if (!pkgRaw) return null;

    const pkg = JSON.parse(pkgRaw);

    return pkg?.version === version ? sha : null;
  } catch {
    return null;
  }
}

function readPackageVersionAtCommit(repository, commit) {
  if (!commit) return null;

  const pkgRaw = tryReadGitFile(
    repository,
    commit,
    "packages/omnyo-app/package.json",
  );

  if (!pkgRaw) return null;

  try {
    const pkg = JSON.parse(pkgRaw);

    return typeof pkg?.version === "string" && pkg.version.length > 0
      ? pkg.version
      : null;
  } catch {
    return null;
  }
}

function downloadReleaseAsset(repository, tag, assetName, execCommand) {
  return execCommand(
    "gh",
    [
      "release",
      "download",
      tag,
      "-R",
      RELEASES_REPO,
      "-p",
      assetName,
      "-O",
      "-",
    ],
    { cwd: repository, encoding: "utf8", timeout: 30_000 },
  );
}

async function discoverYamlFeedsBaseline(
  tag,
  feedNames,
  { repository, downloadAsset, resolveReleaseCommit },
) {
  try {
    const versions = [];
    const sources = new Set();

    for (const feedName of feedNames) {
      const yaml = await downloadAsset(tag, feedName);
      const versionMatch = /^version:\s*([^\s#]+)\s*$/mu.exec(yaml);
      const version = versionMatch?.[1]?.trim() ?? null;

      if (!version) return { commit: null, version: null };
      versions.push(version);

      const sourceLines = yaml
        .split(/\r?\n/u)
        .filter((line) => line.startsWith("omnyoSourceCommit:"));

      if (sourceLines.length > 1) return { commit: null, version };
      const value = sourceLines[0]?.slice("omnyoSourceCommit:".length).trim();
      sources.add(value?.replace(/^(['"])([0-9a-f]{40})\1$/u, "$2") ?? null);
    }

    const unique = [...new Set(versions)];

    if (unique.length !== 1) {
      return { commit: null, version: unique.join("/") };
    }

    const [version] = unique;

    if (sources.size !== 1) return { commit: null, version };
    const [source] = sources;

    if (source !== null) {
      const valid =
        /^[a-f0-9]{40}$/u.test(source) &&
        readPackageVersionAtCommit(repository, source) === version;

      return { commit: valid ? source : null, version, stamped: valid };
    }

    const legacy = resolveReleaseCommit(version);

    if (
      legacy &&
      git(repository, [
        "ls-tree",
        "--name-only",
        legacy,
        "--",
        "apps/server/src/services/system/public-hot-update.ts",
      ]).trim() !== ""
    )
      return { commit: null, version };

    return { commit: legacy, version };
  } catch {
    return { commit: null, version: null };
  }
}

async function discoverPublicAndroidBaseline({
  repository,
  downloadAsset,
  resolveReleaseCommit,
}) {
  try {
    const raw = await downloadAsset(ANDROID_RELEASE_TAG, ANDROID_METADATA_NAME);

    const meta = JSON.parse(raw);

    const version =
      typeof meta?.version === "string" && meta.version.trim().length > 0
        ? meta.version.trim()
        : null;

    if (!version) return { commit: null, version: null };

    if (meta.sourceCommit !== undefined) {
      const source = meta.sourceCommit;

      const verified =
        typeof source === "string" &&
        /^[a-f0-9]{40}$/u.test(source) &&
        readPackageVersionAtCommit(repository, source) === version;

      return { commit: verified ? source : null, version };
    }

    return {
      commit: resolveReleaseCommit(version),
      version,
    };
  } catch {
    return { commit: null, version: null };
  }
}

async function discoverRelayBaseline(repository, execCommand) {
  if (!existsSync(DEFAULT_COOLIFY_API)) return null;

  try {
    const raw = await execCommand(DEFAULT_COOLIFY_API, ["apps"], {
      cwd: repository,
      encoding: "utf8",
      timeout: 30_000,
    });

    const apps = JSON.parse(raw);

    const relay = Array.isArray(apps)
      ? apps.find((entry) => entry?.name === "omnyo-relay")
      : null;

    return tryCommit(repository, relay?.git_commit_sha);
  } catch {
    return null;
  }
}

function readPrivateIosComparison(
  repository,
  headCommit,
  privatePlan,
  changesSince,
  mobileChangesSince,
) {
  const gaps = privatePlan?.unresolved;

  const toolingOnly =
    privatePlan?.status === "blocked" &&
    Array.isArray(gaps) &&
    gaps.length > 0 &&
    gaps.every(
      (path) =>
        typeof path === "string" &&
        (isDeliveryScript(path) || isUnpackagedInput(path)),
    );

  if (
    privatePlan?.schema !== 1 ||
    (!toolingOnly && privatePlan.status !== "ready") ||
    privatePlan.sourceCommit !== headCommit ||
    !Array.isArray(privatePlan.unresolved) ||
    (!toolingOnly && privatePlan.unresolved.length !== 0) ||
    !Array.isArray(privatePlan.nativeImpact) ||
    privatePlan.nativeImpact.some(
      (entry) => !["macos", "windows", "ios"].includes(entry?.platform),
    )
  ) {
    return null;
  }

  const evidence = privatePlan.nativeBaselines?.ios;
  const baseline = tryCommit(repository, evidence?.sourceCommit);

  if (
    evidence?.status !== "current" ||
    !baseline ||
    baseline !== evidence.sourceCommit
  ) {
    return null;
  }

  const impacts = privatePlan.nativeImpact.filter(
    (entry) => entry.platform === "ios",
  );

  const checked = (paths) => {
    if (!toolingOnly && !changesSince(baseline).some(isBuildInfra))
      return { baseline, paths };

    const combined = new Set(paths.filter((path) => !isBuildInfra(path)));

    for (const path of mobileChangesSince(baseline)) {
      if (toolingOnly || isBuildInfra(path)) combined.add(path);
    }

    return { baseline, paths: [...combined] };
  };

  if (impacts.length === 0) return checked([]);

  if (impacts.length !== 1) return null;

  const [impact] = impacts;

  if (
    impact.baseline !== baseline ||
    !Array.isArray(impact.paths) ||
    !impact.paths.length
  ) {
    return null;
  }

  const changedPaths = new Set(changesSince(baseline));

  if (impact.paths.some((path) => !changedPaths.has(path))) return null;

  return checked(impact.paths);
}

async function loadPrivatePlan(repository, explicitPath, offline, execCommand) {
  if (explicitPath) {
    try {
      return JSON.parse(readFileSync(resolve(explicitPath), "utf8"));
    } catch {
      return null;
    }
  }

  if (offline || !existsSync(DEFAULT_PRIVATE_PLAN_SCRIPT)) return null;

  try {
    const out = await execCommand(
      process.execPath,
      [DEFAULT_PRIVATE_PLAN_SCRIPT, "--source-directory", repository],
      { cwd: repository, encoding: "utf8", timeout: 60_000 },
    );

    return JSON.parse(out);
  } catch (error) {
    if (error.code === 1 && error.stdout) {
      try {
        const plan = JSON.parse(error.stdout);

        if (plan.status === "blocked") return plan;
      } catch {
        return null;
      }
    }

    return null;
  }
}

/** Parse CLI arguments for release channel planning. */
export function parseArgs(argv) {
  const { values } = parseNodeArgs({
    args: argv,
    options: {
      "source-directory": { type: "string" },
      head: { type: "string" },
      platforms: { type: "string" },
      "public-mac-base": { type: "string" },
      "public-windows-base": { type: "string" },
      "public-linux-base": { type: "string" },
      "public-android-base": { type: "string" },
      "landing-base": { type: "string" },
      "demo-base": { type: "string" },
      "relay-base": { type: "string" },
      "ios-base": { type: "string" },
      "private-plan": { type: "string" },
      "allow-external-testflight": { type: "boolean", default: false },
      "allow-public-app-store": { type: "boolean", default: false },
      offline: { type: "boolean", default: false },
      summary: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
    strict: true,
  });

  return {
    sourceDirectory: values["source-directory"] ?? process.cwd(),
    head: values.head ?? "HEAD",
    platforms: values.platforms,
    publicMacBase: values["public-mac-base"],
    publicWindowsBase: values["public-windows-base"],
    publicLinuxBase: values["public-linux-base"],
    publicAndroidBase: values["public-android-base"],
    landingBase: values["landing-base"],
    demoBase: values["demo-base"],
    relayBase: values["relay-base"],
    iosBase: values["ios-base"],
    privatePlanPath: values["private-plan"],
    allowExternalTestflight: Boolean(values["allow-external-testflight"]),
    allowPublicAppStore: Boolean(values["allow-public-app-store"]),
    offline: Boolean(values.offline),
    summary: Boolean(values.summary),
    json: Boolean(values.json),
    help: Boolean(values.help),
  };
}

/**
 * Compute required and opt-in channel decisions between explicit baselines and `head`.
 */
export function classifyPublicChannels({
  repository,
  head = "HEAD",
  baselines = {},
  liveVersions = {},
  privatePlan = null,
  publicHot = null,
  peerInputs = new Map(),
  platforms,
  allowExternalTestflight = false,
  allowPublicAppStore = false,
}) {
  const headCommit = tryCommit(repository, head);

  if (!headCommit) {
    throw new Error(`Unable to resolve candidate commit '${head}'.`);
  }

  const graph = loadWorkspaceGraph(repository, headCommit);
  const changedPathsByBaseline = new Map();
  const versionsByBaseline = new Map();

  const dependency = createReleaseDependencyMatcher((revision) =>
    tryReadGitFile(repository, revision, "pnpm-lock.yaml"),
  );

  const changesSince = (baseline) => {
    if (!changedPathsByBaseline.has(baseline)) {
      changedPathsByBaseline.set(
        baseline,
        changedFilesBetween(repository, baseline, headCommit).filter(
          (path) =>
            !isReleaseNeutralManifestChange(
              path,
              (rev, file) => tryReadGitFile(repository, rev, file),
              baseline,
              headCommit,
            ),
        ),
      );
    }

    return changedPathsByBaseline.get(baseline);
  };

  const versionAt = (baseline) => {
    if (!versionsByBaseline.has(baseline)) {
      versionsByBaseline.set(
        baseline,
        readPackageVersionAtCommit(repository, baseline),
      );
    }

    return versionsByBaseline.get(baseline);
  };

  const headVersion =
    graph.manifests.get("packages/omnyo-app")?.version ?? null;

  const appDepDirs = resolveWorkspaceClosure(graph, ["apps/app"]);

  const macDepDirs = resolveWorkspaceClosure(
    graph,
    desktopBuildRoots,
    PUBLIC_MAC_BUILD_ROOTS,
  );

  const relayDepDirs = resolveWorkspaceClosure(graph, ["apps/relay"]);
  const mobileChangesByBaseline = new Map();

  const mobileChangesSince = (baseline) => {
    if (!baseline) return undefined;

    if (!mobileChangesByBaseline.has(baseline)) {
      mobileChangesByBaseline.set(
        baseline,
        filterMobileChangedPaths({
          repository,
          baseline,
          headCommit,
          changedPaths: changesSince(baseline),
          headGraph: graph,
          loadGraph: (revision) => loadWorkspaceGraph(repository, revision),
          isIgnoredDocOrTest,
        }),
      );
    }

    return mobileChangesByBaseline.get(baseline);
  };

  const buildStandardChannel = ({
    id,
    name,
    baseline,
    liveVersion = null,
    command,
    matcher,
    baselineHint,
    changedPaths,
  }) => {
    const resolvedLiveVersion = liveVersion ?? versionAt(baseline);

    if (!baseline) {
      return {
        id,
        name,
        defaultScope: "required",
        optInOnly: false,
        status: "baseline-unknown",
        baseline: null,
        liveVersion: resolvedLiveVersion,
        candidate: headCommit,
        changedPaths: [],
        command: null,
        reason: baselineHint,
      };
    }

    const scope = DESKTOP_LOCKSTEP_CHANNEL_IDS.includes(id) ? "desktop" : id;

    const changed =
      changedPaths ??
      changesSince(baseline).filter(
        (path) =>
          matcher(path) && dependency(path, baseline, headCommit, scope),
      );

    return {
      id,
      name,
      defaultScope: "required",
      optInOnly: false,
      status: changed.length > 0 ? "required" : "skip",
      baseline,
      liveVersion: resolvedLiveVersion,
      candidate: headCommit,
      changedPaths: changed,
      command: changed.length > 0 ? command : null,
      reason:
        changed.length > 0
          ? `${changed.length} relevant input(s) changed since ${baseline.slice(0, 10)}.`
          : `No relevant inputs changed since ${baseline.slice(0, 10)}.`,
    };
  };

  const versionToken = headVersion ?? "<X.Y.Z>";

  const hasExplicitIosBase = baselines.ios != null;

  const privateIosComparison = hasExplicitIosBase
    ? null
    : readPrivateIosComparison(
        repository,
        headCommit,
        privatePlan,
        changesSince,
        mobileChangesSince,
      );

  const iosBase = hasExplicitIosBase
    ? tryCommit(repository, baselines.ios)
    : (privateIosComparison?.baseline ?? null);

  const androidBase = baselines.publicAndroid
    ? tryCommit(repository, baselines.publicAndroid)
    : null;

  const iosCommand =
    "pnpm release:candidate refresh --commit " +
    headCommit +
    ' --inputs "$IOS_INPUTS" --out "$IOS_OUTPUT" --approve-prepare';

  const macCommand = `pnpm release:prepare --commit ${headCommit} --version "${versionToken}" --output-dir "$OUTPUT" --credential-overlay "$NOTARY_OVERLAY" --host-signing-overlay "$HOST_OVERLAY"`;

  const dailyCommand = (platform) =>
    "node scripts/daily-native.mjs --platform " +
    platform +
    " --commit " +
    headCommit +
    ' --receipt "$RECEIPT" -- "$BUILDER"';

  const windowsCommand = dailyCommand("windows");

  const linuxCommand = dailyCommand("linux");

  const iosPaths = new Set(
    privateIosComparison?.paths ?? mobileChangesSince(iosBase),
  );

  if (iosBase) {
    for (const path of changesSince(iosBase)) {
      if (isChimeSound(path)) iosPaths.add(path);
    }
  }

  const internalIosChannel = buildStandardChannel({
    id: "internal-testflight-ios",
    name: "Internal TestFlight iOS (owner-only)",
    baseline: iosBase,
    liveVersion:
      liveVersions.ios ??
      (typeof privatePlan?.nativeBaselines?.ios?.version === "string"
        ? privatePlan.nativeBaselines.ios.version
        : null),
    command: iosCommand,
    changedPaths: mobileInputsFor(
      "ios",
      [...iosPaths],
      repository,
      iosBase,
      headCommit,
    ),
    baselineHint: hasExplicitIosBase
      ? "The explicit internal TestFlight iOS baseline did not resolve to a commit."
      : "No verified internal TestFlight iOS comparison for this candidate (pass --ios-base or a matching --private-plan).",
  });

  const publicAndroidChannel = buildStandardChannel({
    id: "public-android",
    name: "Public Android (android / Omnyo-Android.apk)",
    baseline: androidBase,
    liveVersion: liveVersions.publicAndroid ?? null,
    command: dailyCommand("android"),
    changedPaths: mobileInputsFor(
      "android",
      mobileChangesSince(androidBase),
      repository,
      androidBase,
      headCommit,
    ),
    baselineHint:
      "Public Android baseline unavailable (pass --public-android-base or run online).",
  });

  const targetsByBaseline = new Map();
  const macSelected = selectedPlatforms(platforms).has("public-mac");

  const buildDesktopChannel = (details) => {
    if (!targetsByBaseline.has(details.baseline)) {
      targetsByBaseline.set(
        details.baseline,
        desktopTargetsForDiff(repository, details.baseline, headCommit),
      );
    }

    const targetsFor = targetsByBaseline.get(details.baseline);
    const applies = (path) => targetsFor(path)?.has(details.id) ?? true;

    const channel = buildStandardChannel({
      ...details,
      matcher: (path) => applies(path) && matchesPublicMac(path, macDepDirs),
    });

    if (!details.baseline) return channel;

    const comparison =
      details.id === "public-mac" ||
      (macSelected && details.baseline === baselines.publicMac)
        ? publicHot
        : peerInputs.get(details.baseline);

    if (!comparison || comparison.kind === "unavailable") return channel;

    if (comparison.kind === "unknown")
      return {
        ...channel,
        status: "baseline-unknown",
        command: null,
        reason: comparison.reason,
      };

    const native = channel.changedPaths.filter(
      (path) => targetsFor(path) !== null,
    );

    const compiled =
      comparison.kind === "compiled"
        ? (comparison.compiledPaths ?? comparison.changedPaths ?? []).filter(
            applies,
          )
        : [];

    const changedPaths = [...new Set([...native, ...compiled])].sort();

    return {
      ...channel,
      status: changedPaths.length ? "required" : "skip",
      changedPaths,
      command: changedPaths.length ? details.command : null,
      reason: changedPaths.length
        ? "Native inputs changed for " + details.id + "."
        : "No compiled inputs changed for " + details.id + ".",
    };
  };

  const publicMacChannel = buildDesktopChannel({
    id: "public-mac",
    name: "Public Mac (macos / public-beta)",
    baseline: baselines.publicMac ?? null,
    liveVersion: liveVersions.publicMac ?? null,
    command: macCommand,
    baselineHint:
      "Public Mac baseline unavailable (pass --public-mac-base or run online).",
  });

  const publicWindowsChannel = buildDesktopChannel({
    id: "public-windows",
    name: "Public Windows (windows / x64+arm64)",
    baseline: baselines.publicWindows ?? null,
    liveVersion: liveVersions.publicWindows ?? null,
    command: windowsCommand,
    baselineHint:
      "Public Windows baseline unavailable (pass --public-windows-base or run online).",
  });

  const publicLinuxChannel = buildDesktopChannel({
    id: "public-linux",
    name: "Public Linux (linux / x64+arm64 AppImage)",
    baseline: baselines.publicLinux ?? null,
    liveVersion: liveVersions.publicLinux ?? null,
    command: linuxCommand,
    baselineHint:
      "Public Linux baseline unavailable (pass --public-linux-base or run online).",
  });

  const landingChannel = buildStandardChannel({
    id: "omnyo-landing",
    name: "Website omnyohq.com (omnyo-landing)",
    baseline: baselines.landing ?? null,
    command: `node scripts/deploy-hosted-release.mjs --landing --prepare --commit ${headCommit} --version "${versionToken}" --out "$OUTPUT"`,
    matcher: matchesLanding,
    baselineHint:
      "Landing baseline unavailable (fetch origin/landing-release or pass --landing-base).",
  });

  const demoChannel = buildStandardChannel({
    id: "omnyo-demo",
    name: "Public Demo demo.omnyohq.com (omnyo-demo)",
    baseline: baselines.demo ?? null,
    command: `node scripts/deploy-hosted-release.mjs --demo --prepare --commit ${headCommit} --version "${versionToken}" --out "$OUTPUT"`,
    matcher: (path) => matchesDemo(path, appDepDirs),
    baselineHint:
      "Demo baseline unavailable (fetch origin/demo-release or pass --demo-base).",
  });

  let relayChannel;
  const relayBase = baselines.relay ?? null;

  if (!relayBase) {
    relayChannel = {
      id: "omnyo-relay",
      name: "Relay *.omnyo.link (omnyo-relay)",
      defaultScope: "required",
      optInOnly: false,
      route: "unknown",
      status: "baseline-unknown",
      baseline: null,
      candidate: headCommit,
      changedPaths: [],
      command: null,
      reason:
        "Relay baseline unavailable (Coolify CLI offline; pass --relay-base).",
    };
  } else {
    const relayDiff = changesSince(relayBase);

    const codeChanges = relayDiff.filter(
      (path) =>
        matchesRelayCode(path, relayDepDirs) &&
        dependency(path, relayBase, headCommit, "omnyo-relay"),
    );

    const assetChanges = relayDiff.filter(
      (path) =>
        matchesRelayPublicAssets(path, appDepDirs) ||
        (isBuildInfra(path) &&
          dependency(path, relayBase, headCommit, "relay-assets")),
    );

    if (codeChanges.length > 0) {
      relayChannel = {
        id: "omnyo-relay",
        name: "Relay *.omnyo.link (omnyo-relay)",
        defaultScope: "required",
        optInOnly: false,
        route: "coolify-deploy",
        status: "required",
        baseline: relayBase,
        candidate: headCommit,
        changedPaths: codeChanges,
        command: null,
        reason: `${codeChanges.length} relay server/dep input(s) changed since ${relayBase.slice(0, 10)}.`,
      };
    } else if (assetChanges.length > 0) {
      relayChannel = {
        id: "omnyo-relay",
        name: "Relay *.omnyo.link (omnyo-relay)",
        defaultScope: "required",
        optInOnly: false,
        route: "upload-public-assets",
        status: "required",
        baseline: relayBase,
        candidate: headCommit,
        changedPaths: assetChanges,
        command: "pnpm relay:upload-public-assets --dist apps/app/dist",
        reason: `${assetChanges.length} shared web asset input(s) changed since ${relayBase.slice(0, 10)}; container deploy unnecessary.`,
      };
    } else {
      relayChannel = {
        id: "omnyo-relay",
        name: "Relay *.omnyo.link (omnyo-relay)",
        defaultScope: "required",
        optInOnly: false,
        route: "none",
        status: "skip",
        baseline: relayBase,
        candidate: headCommit,
        changedPaths: [],
        command: null,
        reason: `No relay or public-asset inputs changed since ${relayBase.slice(0, 10)}.`,
      };
    }
  }

  const externalTestflightChannel = {
    id: "external-testflight-ios",
    name: "External TestFlight iOS",
    defaultScope: "excluded",
    optInOnly: true,
    status: allowExternalTestflight ? "opt-in-requested" : "opt-in-excluded",
    baseline: iosBase ?? null,
    candidate: headCommit,
    skipAscComplianceValidation: !allowExternalTestflight,
    command: allowExternalTestflight
      ? `node apps/mobile/scripts/testflight-distribute.mjs --version ${versionToken} --build <build-number> --group "<group-name>" --allow-external`
      : null,
    reason: allowExternalTestflight
      ? "Explicitly opted in via --allow-external-testflight (reuse internal APP_STORE_ELIGIBLE build)."
      : "Excluded by default; requires explicit --allow-external-testflight in the same request.",
  };

  const publicAppStoreChannel = {
    id: "public-app-store-ios",
    name: "Public iOS App Store",
    defaultScope: "excluded",
    optInOnly: true,
    status: allowPublicAppStore ? "opt-in-requested" : "opt-in-excluded",
    baseline: null,
    candidate: headCommit,
    skipAscComplianceValidation: !allowPublicAppStore,
    command: allowPublicAppStore
      ? "asc-rork --read-only validate --app 6831971255 (reuse APP_STORE_ELIGIBLE TestFlight IPA)"
      : null,
    reason: allowPublicAppStore
      ? "Explicitly opted in via --allow-public-app-store (reuse internal APP_STORE_ELIGIBLE IPA; complete App Store compliance first)."
      : "Excluded by default; requires explicit --allow-public-app-store in the same request (do not run asc validate or App Store metadata checks).",
  };

  const rawChannels = [
    internalIosChannel,
    publicAndroidChannel,
    publicMacChannel,
    publicWindowsChannel,
    publicLinuxChannel,
    landingChannel,
    demoChannel,
    relayChannel,
    externalTestflightChannel,
    publicAppStoreChannel,
  ];

  const { channels, parity } = applyReleaseVersionParity({
    channels: rawChannels,
    candidateVersion: headVersion,
    nativePlatforms: platforms,
  });

  const android = channels.find(({ id }) => id === "public-android");

  if (android.command) {
    android.command =
      "OMNYO_MOBILE_VARIANT=public OMNYO_PUBLIC_MOBILE_VERSION=" +
      versionToken +
      " OMNYO_PUBLIC_ANDROID_VERSION_CODE=" +
      (parity.mobile.androidVersionCode ?? "<VERSION_CODE>") +
      " OMNYO_ANDROID_REQUIRE_RELEASE_SIGNING=1 " +
      android.command;
  }

  const mac = channels.find(({ id }) => id === "public-mac");

  if (mac.command) {
    const relay = channels.find(({ id }) => id === "omnyo-relay");

    if (relay.route === "upload-public-assets") {
      mac.command += " --relay-assets";
      relay.command = null;
      relay.reason +=
        " The Mac publisher syncs the verified assets before replacing the feed.";
    }
  }

  if (publicHot) {
    const requiresHotUpdate = publicHot.kind === "hot";

    const baselineUnknown = ["unknown", "unavailable"].includes(publicHot.kind);

    const hotChannel = {
      id: "public-hot",
      name: "Public web and bundled plugins",
      defaultScope: "required",
      optInOnly: false,
      status: requiresHotUpdate
        ? "required"
        : baselineUnknown
          ? "baseline-unknown"
          : "skip",
      route: requiresHotUpdate ? "public-hot-update" : null,
      baseline: publicHot.sourceCommit ?? publicHot.baseCommit ?? null,
      compiledBaseline: publicHot.baseCommit ?? null,
      liveVersion: publicMacChannel.liveVersion,
      candidate: headCommit,
      changedPaths: publicHot.changedPaths ?? [],
      web: publicHot.web ?? false,
      plugins: publicHot.plugins ?? [],
      command: requiresHotUpdate
        ? `pnpm release:hot --prepare --base ${publicHot.baseCommit} --commit ${headCommit} --out "$OUTPUT"`
        : null,
      reason: publicHot.reason,
    };

    const lastDesktopIndex = channels.findIndex(
      (channel) => channel.id === DESKTOP_LOCKSTEP_CHANNEL_IDS.at(-1),
    );

    channels.splice(lastDesktopIndex + 1, 0, hotChannel);
  }

  return {
    schema: 1,
    candidate: headCommit,
    version: headVersion,
    parity,
    channels,
  };
}

function createDiscovery(repository, execCommand) {
  const commitsByVersion = new Map();

  return {
    repository,
    downloadAsset: (tag, name) =>
      downloadReleaseAsset(repository, tag, name, execCommand),
    resolveReleaseCommit(version) {
      if (!commitsByVersion.has(version)) {
        commitsByVersion.set(
          version,
          resolveCommitForReleaseVersion(repository, version),
        );
      }

      return commitsByVersion.get(version);
    },
  };
}

const desktopFeeds = {
  publicMac: [RELEASE_TAG, [FEED_NAME]],
  publicWindows: [
    WINDOWS_RELEASE_TAG,
    [WINDOWS_FEED_NAMES.x64, WINDOWS_FEED_NAMES.arm64],
  ],
  publicLinux: [
    LINUX_RELEASE_TAG,
    [LINUX_FEED_NAMES.x64, LINUX_FEED_NAMES.arm64],
  ],
};

export async function requirePublicHotDesktopBaseline(
  repository,
  baseCommit,
  execCommand = runDiscoveryCommand,
) {
  const version = readPackageVersionAtCommit(repository, baseCommit);
  const parsed = parseReleaseVersion(version);

  if (!parsed || parsed.revision !== null)
    throw new Error("Invalid public desktop version");

  const discovery = createDiscovery(repository, execCommand);

  const live = await discoverYamlFeedsBaseline(
    ...desktopFeeds.publicMac,
    discovery,
  );

  if (!live.stamped || live.commit !== baseCommit || live.version !== version)
    throw new Error("Public coordinator feed does not match the hot baseline");
}

async function resolvePublicHotPlan({
  repository,
  headCommit,
  baselines,
  liveVersions,
  offline,
  planHot,
}) {
  const baseCommit = baselines.publicMac;
  const baseVersion = readPackageVersionAtCommit(repository, baseCommit);
  const parsedVersion = parseReleaseVersion(baseVersion);

  if (
    !baseCommit ||
    !parsedVersion ||
    parsedVersion.revision !== null ||
    (liveVersions.publicMac ?? baseVersion) !== baseVersion
  )
    return {
      kind: "unavailable",
      reason: "The public coordinator needs a verified Mac runtime baseline.",
    };

  if (baseCommit === headCommit) {
    return {
      kind: "current",
      baseCommit,
      reason: "The candidate is the compiled desktop baseline.",
    };
  }

  const plan = await planHot({
    repoRoot: repository,
    baseCommit,
    commit: headCommit,
    offline,
  });

  if (plan.baseCommit !== baseCommit || plan.commit !== headCommit) {
    throw new Error(
      "Public hot-update plan did not match the candidate and compiled baseline.",
    );
  }

  return plan;
}

/**
 * Resolve baselines (live unless `--offline`) and classify all release channels.
 */
export async function planReleaseChannels(
  options,
  execCommand = runDiscoveryCommand,
  planHot = planPublicHot,
) {
  const repository = resolve(options.sourceDirectory ?? process.cwd());
  const selected = selectedPlatforms(options.platforms);
  const discovery = createDiscovery(repository, execCommand);

  const unknown = { commit: null, version: null };

  const [macLive, windowsLive, linuxLive, androidLive, relayLive, privatePlan] =
    await Promise.all([
      options.publicMacBase || options.offline
        ? unknown
        : discoverYamlFeedsBaseline(...desktopFeeds.publicMac, discovery),
      !selected.has("public-windows") ||
      options.publicWindowsBase ||
      options.offline
        ? unknown
        : discoverYamlFeedsBaseline(...desktopFeeds.publicWindows, discovery),
      !selected.has("public-linux") ||
      options.publicLinuxBase ||
      options.offline
        ? unknown
        : discoverYamlFeedsBaseline(...desktopFeeds.publicLinux, discovery),
      !selected.has("public-android") ||
      options.publicAndroidBase ||
      options.offline
        ? unknown
        : discoverPublicAndroidBaseline(discovery),
      options.relayBase || options.offline
        ? null
        : discoverRelayBaseline(repository, execCommand),
      selected.has("internal-testflight-ios") && options.iosBase == null
        ? loadPrivatePlan(
            repository,
            options.privatePlanPath,
            options.offline,
            execCommand,
          )
        : null,
    ]);

  const baselines = {
    publicMac: options.publicMacBase
      ? tryCommit(repository, options.publicMacBase)
      : macLive.commit,
    publicWindows: options.publicWindowsBase
      ? tryCommit(repository, options.publicWindowsBase)
      : windowsLive.commit,
    publicLinux: options.publicLinuxBase
      ? tryCommit(repository, options.publicLinuxBase)
      : linuxLive.commit,
    publicAndroid: options.publicAndroidBase
      ? tryCommit(repository, options.publicAndroidBase)
      : androidLive.commit,
    landing: Object.hasOwn(options, "landingBase")
      ? options.landingBase
        ? tryCommit(repository, options.landingBase)
        : null
      : tryCommit(repository, "origin/landing-release"),
    demo: Object.hasOwn(options, "demoBase")
      ? options.demoBase
        ? tryCommit(repository, options.demoBase)
        : null
      : tryCommit(repository, "origin/demo-release"),
    relay: options.relayBase
      ? tryCommit(repository, options.relayBase)
      : relayLive,
    ios: options.iosBase,
  };

  const liveVersions = {
    publicMac: macLive.version,
    publicWindows: windowsLive.version,
    publicLinux: linuxLive.version,
    publicAndroid: androidLive.version,
  };

  const head = options.head ?? "HEAD";
  const headCommit = tryCommit(repository, head);

  if (!headCommit) {
    throw new Error(`Unable to resolve candidate commit '${head}'.`);
  }

  const peers = new Set(
    [
      selected.has("public-windows") && baselines.publicWindows,
      selected.has("public-linux") && baselines.publicLinux,
    ].filter(
      (base) =>
        base && (!selected.has("public-mac") || base !== baselines.publicMac),
    ),
  );

  const [publicHot, peerPlans] = await Promise.all([
    resolvePublicHotPlan({
      repository,
      headCommit,
      baselines,
      liveVersions,
      offline: Boolean(options.offline),
      planHot,
    }),
    Promise.all(
      [...peers].map(async (baseCommit) => {
        const inputs = await classifyHotInputs({
          repoRoot: repository,
          baseCommit,
          commit: headCommit,
        });

        return [
          baseCommit,
          { ...inputs, kind: inputs.compiled ? "compiled" : "current" },
        ];
      }),
    ),
  ]);

  return classifyPublicChannels({
    peerInputs: new Map(peerPlans),
    repository,
    head: headCommit,
    platforms: options.platforms,
    baselines,
    liveVersions,
    privatePlan,
    publicHot,
    allowExternalTestflight: Boolean(options.allowExternalTestflight),
    allowPublicAppStore: Boolean(options.allowPublicAppStore),
  });
}

/** Format a release channel plan as a compact Markdown summary table. */
export function formatSummaryTable(plan) {
  const parityLines = plan.parity
    ? [
        `Version policy: \`${plan.parity.policy}\``,
        `- Desktop (\`${plan.parity.desktop.status}\`): ${plan.parity.desktop.reason}`,
        `- Mobile (\`${plan.parity.mobile.status}\`): ${plan.parity.mobile.reason}`,
        "",
      ]
    : [];

  const header = [
    `Candidate: \`${plan.candidate}\`${plan.version ? ` (version \`${plan.version}\`)` : ""}`,
    ...parityLines,
    "| Channel | Default | Status | Baseline | Live | Route / Action | Reason |",
    "|---|---|---|---|---|---|---|",
  ];

  const rows = plan.channels.map((channel) => {
    const baseline = channel.baseline
      ? `\`${channel.baseline.slice(0, 10)}\``
      : "`none`";

    const live = channel.liveVersion ? `\`${channel.liveVersion}\`` : "`—`";

    const action = channel.route
      ? `\`${channel.route}\`${channel.command ? ` — \`${channel.command}\`` : ""}`
      : channel.command
        ? `\`${channel.command}\``
        : "`—`";

    return `| ${channel.name} (\`${channel.id}\`) | ${channel.defaultScope} | **${channel.status}** | ${baseline} | ${live} | ${action} | ${channel.reason} |`;
  });

  return [...header, ...rows].join("\n");
}

function usage() {
  return [
    "Usage: pnpm release:plan [options]",
    "",
    "Options:",
    "  --source-directory <path>        Repository root (default: cwd)",
    "  --head <rev>                     Candidate commit (default: HEAD)",
    "  --platforms <list>               Native selection (default mac,ios). Use any subset of mac,ios,windows,linux,android or all/none",
    "  --public-mac-base <rev>          Override Public Mac baseline commit",
    "  --public-windows-base <rev>      Override Public Windows baseline commit",
    "  --public-linux-base <rev>        Override Public Linux baseline commit",
    "  --public-android-base <rev>      Override Public Android baseline commit",
    "  --landing-base <rev>             Override landing-release baseline commit",
    "  --demo-base <rev>                Override demo-release baseline commit",
    "  --relay-base <rev>               Override omnyo-relay baseline commit",
    "  --ios-base <rev>                 Override internal TestFlight iOS baseline commit",
    "  --private-plan <path>            Read JSON output saved from private-delivery-plan.mjs",
    "  --allow-external-testflight      Include opt-in external TestFlight distribution",
    "  --allow-public-app-store         Include opt-in Public App Store submission checks",
    "  --offline                        Skip live release feed, hot-update, and deployment lookups",
    "  --summary                        Render Markdown summary table instead of JSON",
    "  --json                           Write JSON to stdout and any summary to stderr",
    "  --help                           Show this help text",
  ].join("\n");
}

const isDirectRun =
  process.argv[1] &&
  process.argv[1] !== "-" &&
  realpathSync(resolve(process.argv[1])) ===
    realpathSync(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    const options = parseArgs(process.argv.slice(2));

    if (options.help) {
      process.stdout.write(`${usage()}\n`);
    } else {
      const plan = await planReleaseChannels(options);

      if (options.summary) {
        const output = options.json ? process.stderr : process.stdout;
        output.write(`${formatSummaryTable(plan)}\n`);
      }

      if (!options.summary || options.json) {
        process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
      }
    }
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
