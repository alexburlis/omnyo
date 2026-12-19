import {
  isPureReleaseVersionBump,
  isDeliveryScript,
  isUnpackagedCheck,
} from "./release-version-inputs.mjs";
import { execFile, execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { BUNDLED_PLUGINS } from "../../apps/server/src/services/plugins/builtin-registry.ts";
import { runtimeInputPaths } from "../web-build-manifest.mjs";

const execFileAsync = promisify(execFile);

const COMMIT = /^[a-f0-9]{40}$/u;

const BUNDLED_REGISTRY = "apps/server/src/services/plugins/builtin-registry.ts";

const BUNDLED_REGISTRY_SOURCE = new URL(
  "../../apps/server/src/services/plugins/builtin-registry.ts",
  import.meta.url,
);

const BUNDLED_ROOTS = new Set(
  BUNDLED_PLUGINS.map(({ repoDir = "plugins", name }) => repoDir + "/" + name),
);

const COMPILED_ROOTS = new Set([
  "apps/desktop",
  "apps/server",
  "apps/host-daemon",
  "apps/cli",
  "packages/bundled-plugins",
  "packages/desktop-contract",
  "packages/host-daemon-contract",
  "packages/omnyo-app",
  "packages/plugin-build",
  "packages/plugin-registry",
  "packages/plugin-sdk",
  "packages/provider-bridge-protocol",
  "packages/sdk",
  "packages/server-contract",
  "packages/tsconfig",
  "packages/templates/src/templates",
  "plugins/omnyo-official.json",
]);

const HOT_FILE =
  /\.(?:[cm]?[jt]sx?|css|html|json|svg|png|jpe?g|gif|webp|ico|webmanifest|woff2?|ttf|wav|mp3|ogg)$/iu;

const PLUGIN_BUILD_PATH =
  /(?:^|\/)(?:bin|dist|helper|host|native|node_modules|scripts|vendor|\.bundled-runtime)(?:\/|[.-]|$)|(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|[^/]+\.config\.[^/]+)$/u;

function containsPath(root, path) {
  return path === root || path.startsWith(root + "/");
}

function inRoots(roots, path) {
  for (const root of roots) {
    if (containsPath(root, path)) return true;
  }

  return false;
}

function isPackagedMarkdown(path, pluginRoot) {
  return (
    containsPath("packages/templates/src/templates", path) ||
    (pluginRoot && containsPath(pluginRoot + "/skills", path))
  );
}

function isDocsOrTests(path, pluginRoot) {
  if (
    isUnpackagedCheck(path) ||
    /^(?:docs|examples|tests)\//u.test(path) ||
    /(?:^|\/)(?:test|tests|testing|e2e|__tests__|__fixtures__|__snapshots__|\.ladle)\//u.test(
      path,
    ) ||
    /\.(?:test|spec|stories|e2e)\.[cm]?[jt]sx?$/u.test(path) ||
    /(?:^|\/)(?:vitest|playwright)\.[^/]+$/u.test(path)
  ) {
    return true;
  }

  return (
    path.endsWith(".md") &&
    !isPackagedMarkdown(path, pluginRoot) &&
    (!pluginRoot || path !== pluginRoot + "/PLUGIN_OVERVIEW.md")
  );
}

async function git(repoRoot, args) {
  return (
    await execFileAsync("git", args, {
      cwd: repoRoot,
      maxBuffer: 64 * 1024 ** 2,
      timeout: 60_000,
    })
  ).stdout;
}

async function committedDiff(repoRoot, baseCommit, commit) {
  if (!COMMIT.test(baseCommit) || !COMMIT.test(commit)) {
    throw new Error(
      "Public hot-update input comparison requires exact Git commits.",
    );
  }

  const raw = await git(repoRoot, [
    "diff",
    "--raw",
    "--no-renames",
    "--no-ext-diff",
    "-z",
    baseCommit + "^{commit}",
    commit + "^{commit}",
    "--",
  ]);

  const records = raw.split("\0");
  const files = [];

  for (let index = 0; index < records.length - 1; index += 2) {
    const header = /^:(\d{6}) (\d{6}) /u.exec(records[index]);
    const path = records[index + 1];

    if (!header || !path) {
      throw new Error(
        "Unrecognized Git diff record in public hot-update input comparison.",
      );
    }

    const regular = header
      .slice(1)
      .every((mode) => mode === "100644" || mode === "000000");

    files.push({ path, regular });
  }

  return files;
}

async function verifyBundledRegistry(repoRoot, commit) {
  const [committed, loaded] = await Promise.all([
    git(repoRoot, ["show", commit + ":" + BUNDLED_REGISTRY]),
    readFile(BUNDLED_REGISTRY_SOURCE, "utf8"),
  ]);

  if (committed !== loaded) {
    throw new Error(
      "The release planner does not match the candidate's committed bundled plugin registry.",
    );
  }
}

function packageDirectories(before, after, key) {
  return new Set(
    [...before[key], ...after[key]].map(({ directory }) => directory),
  );
}

function isHotWebFile(path, webPackages) {
  if (path === "apps/app/index.html" || path === "assets/omnyo-logo.svg")
    return true;

  const packageRoot = path.split("/").slice(0, 2).join("/");

  if (packageRoot !== "apps/app" && !webPackages.has(packageRoot)) return false;

  const relativePath = path.slice(packageRoot.length + 1);

  return (
    (/^src\//u.test(relativePath) ||
      (packageRoot === "apps/app" && /^public\//u.test(relativePath))) &&
    HOT_FILE.test(relativePath) &&
    !PLUGIN_BUILD_PATH.test(relativePath)
  );
}

async function classifyBundledPlugin(repoRoot, commit, root, files) {
  if (
    files.some(({ path, regular }) => {
      const relativePath = path.slice(root.length + 1);

      return (
        !regular ||
        PLUGIN_BUILD_PATH.test(relativePath) ||
        (!HOT_FILE.test(relativePath) && !isPackagedMarkdown(path, root))
      );
    })
  ) {
    return false;
  }

  const manifest = JSON.parse(
    await git(repoRoot, ["show", commit + ":" + root + "/package.json"]),
  );

  return manifest.omnyo != null && manifest.omnyo.host === undefined;
}

export function desktopOnlyChannel(path) {
  if (!path.startsWith("apps/desktop/")) return null;

  if (
    path.startsWith("apps/desktop/build/Omnyo.icon/") ||
    path.startsWith("apps/desktop/workflow-installer/") ||
    /^apps\/desktop\/build\/entitlements\.mac(?:\.inherit)?\.plist$/u.test(
      path,
    ) ||
    /^apps\/desktop\/assets\/[^/]+\.icns$/u.test(path)
  )
    return "public-mac";

  if (/\/(?:macos-|mac-app-icon\.|macos\/)|\.darwin\./u.test(path))
    return "public-mac";

  if (/\/(?:private-windows-|windows\/)|\.win32\./u.test(path))
    return "public-windows";

  if (/\/(?:(?:desktop|private)-linux-|linux\/)|\.linux\./u.test(path))
    return "public-linux";

  return null;
}

export async function classifyHotInputs({ repoRoot, baseCommit, commit }) {
  const files = (await committedDiff(repoRoot, baseCommit, commit)).flatMap(
    ({ path, regular }) => {
      const root = path.split("/").slice(0, 2).join("/");
      const pluginRoot = BUNDLED_ROOTS.has(root) ? root : null;

      const target = desktopOnlyChannel(path);

      return (regular && target !== null && target !== "public-mac") ||
        isDocsOrTests(path, pluginRoot) ||
        (regular && isDeliveryScript(path)) ||
        (regular &&
          isPureReleaseVersionBump(
            path,
            (rev, file) =>
              execFileSync("git", ["show", rev + ":" + file], {
                cwd: repoRoot,
                encoding: "utf8",
                stdio: ["ignore", "pipe", "ignore"],
              }),
            baseCommit,
            commit,
          ))
        ? []
        : [{ path, regular, pluginRoot }];
    },
  );

  if (files.length === 0) {
    return {
      compiled: false,
      web: false,
      plugins: [],
      changedPaths: [],
      reason: "No public desktop or hot-update inputs changed.",
    };
  }

  const [before, after] = await Promise.all(
    [baseCommit, commit].map((revision) =>
      runtimeInputPaths({
        repoRoot,
        commit: revision,
        includeNativePackages: true,
      }),
    ),
  );

  const nativePackages = packageDirectories(before, after, "nativePackages");
  const webPackages = packageDirectories(before, after, "webPackages");
  const packaged = packageDirectories(before, after, "packages");

  const rootInputs = new Set(
    [...before.rootInputs, ...after.rootInputs].map(({ path }) => path),
  );

  const changedPaths = [];
  const pluginChanges = new Map();
  const compiledPaths = [];
  let web = false;

  for (const file of files) {
    const { path, regular, pluginRoot } = file;

    if (
      inRoots(COMPILED_ROOTS, path) ||
      inRoots(rootInputs, path) ||
      inRoots(nativePackages, path)
    ) {
      compiledPaths.push(path);
    } else if (pluginRoot) {
      const changes = pluginChanges.get(pluginRoot) ?? [];
      changes.push(file);
      pluginChanges.set(pluginRoot, changes);
    } else if (inRoots(packaged, path)) {
      compiledPaths.push(path);
    } else if (regular && isHotWebFile(path, webPackages)) {
      web = true;
    } else if (
      path === "assets/omnyo-logo.svg" ||
      containsPath("apps/app", path) ||
      inRoots(webPackages, path)
    ) {
      compiledPaths.push(path);
    } else {
      continue;
    }

    changedPaths.push(path);
  }

  const plugins = [];

  if (
    pluginChanges.size > 0 &&
    compiledPaths.every((path) => desktopOnlyChannel(path) !== null)
  ) {
    await verifyBundledRegistry(repoRoot, commit);

    const eligibility = await Promise.all(
      [...pluginChanges].map(async ([root, changes]) => ({
        root,
        eligible:
          packaged.has(root) &&
          (await classifyBundledPlugin(repoRoot, commit, root, changes)),
      })),
    );

    for (const { root, eligible } of eligibility) {
      if (eligible) plugins.push(root);
      else
        compiledPaths.push(...pluginChanges.get(root).map((file) => file.path));
    }
  }

  const compiled = compiledPaths.length > 0;

  return {
    compiled,
    ...(compiled ? { compiledPaths: compiledPaths.sort() } : {}),
    web,
    plugins: plugins.sort(),
    changedPaths: changedPaths.sort(),
    reason: compiled
      ? "Compiled desktop, runtime, or plugin compatibility inputs changed."
      : changedPaths.length > 0
        ? "Compatible web or bundled plugin inputs changed."
        : "No public desktop or hot-update inputs changed.",
  };
}
