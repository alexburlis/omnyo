import { execFile } from "node:child_process";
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

const ALWAYS_COMPILED_ROOTS = new Set([
  "apps/desktop",
  "packages/desktop-contract",
  "plugins/omnyo-official.json",
]);

const HOT_RUNTIME_ROOTS = new Set([
  "apps/server",
  "apps/host-daemon",
  "apps/cli",
  "packages/db",
  "packages/domain",
  "packages/config",
  "packages/server-contract",
  "packages/host-daemon-contract",
  "packages/process-utils",
  "packages/sdk",
  "packages/provider-bridge-protocol",
  "packages/omnyo-app",
  "packages/templates/src/templates",
  "packages/plugin-registry",
  "packages/plugin-sdk",
  "packages/plugin-build",
  "packages/bundled-plugins",
]);

const HOT_RUNTIME_FILE =
  /\.(?:[cm]?[jt]sx?|sql|css|html|json|md|txt|svg|png|jpe?g|gif|webp|ico|webmanifest|woff2?|ttf|wav|mp3|ogg)$/iu;

const NATIVE_SOURCE_OR_BINARY =
  /\.(?:c|cc|cpp|cxx|h|hpp|m|mm|swift|rs|go|gyp|gypi|node|dylib|so|dll|exe|framework|xcframework)$/iu;

const RUNTIME_MANIFEST_OR_CONFIG =
  /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|[^/]+\.config\.[^/]+|binding\.gyp|Cargo\.toml)$/u;

const HOT_RUNTIME_CONSUMER_PATH =
  "packages/omnyo-app/src/app-update/public-hot-runtime.ts";

function isHotRuntimeFile(path, regular) {
  if (!regular) return false;

  if (NATIVE_SOURCE_OR_BINARY.test(path)) return false;

  if (RUNTIME_MANIFEST_OR_CONFIG.test(path)) return false;

  if (/(?:^|\/)(?:native|node_modules|\.bundled-runtime)(?:\/|$)/u.test(path)) {
    return false;
  }

  return HOT_RUNTIME_FILE.test(path);
}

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

export async function classifyHotInputs({
  repoRoot,
  baseCommit,
  commit,
  allowHotRuntime = false,
}) {
  const files = (await committedDiff(repoRoot, baseCommit, commit)).flatMap(
    ({ path, regular }) => {
      const root = path.split("/").slice(0, 2).join("/");
      const pluginRoot = BUNDLED_ROOTS.has(root) ? root : null;

      return isDocsOrTests(path, pluginRoot)
        ? []
        : [{ path, regular, pluginRoot }];
    },
  );

  if (files.length === 0) {
    return {
      compiled: false,
      runtime: false,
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
  let compiled = false;
  let runtime = false;
  let web = false;

  for (const file of files) {
    const { path, regular, pluginRoot } = file;

    if (
      inRoots(ALWAYS_COMPILED_ROOTS, path) ||
      inRoots(rootInputs, path) ||
      containsPath("packages/tsconfig", path) ||
      path === HOT_RUNTIME_CONSUMER_PATH
    ) {
      compiled = true;
    } else if (allowHotRuntime && inRoots(HOT_RUNTIME_ROOTS, path)) {
      if (isHotRuntimeFile(path, regular)) {
        runtime = true;
      } else {
        compiled = true;
      }
    } else if (
      inRoots(nativePackages, path) ||
      inRoots(HOT_RUNTIME_ROOTS, path)
    ) {
      compiled = true;
    } else if (pluginRoot) {
      const changes = pluginChanges.get(pluginRoot) ?? [];
      changes.push(file);
      pluginChanges.set(pluginRoot, changes);
    } else if (inRoots(packaged, path)) {
      compiled = true;
    } else if (regular && isHotWebFile(path, webPackages)) {
      web = true;
    } else if (
      path === "assets/omnyo-logo.svg" ||
      containsPath("apps/app", path) ||
      inRoots(webPackages, path)
    ) {
      compiled = true;
    } else {
      continue;
    }

    changedPaths.push(path);
  }

  const plugins = [];

  if (!compiled && pluginChanges.size > 0) {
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
      else compiled = true;
    }
  }

  return {
    compiled,
    runtime: !compiled && runtime,
    web,
    plugins: plugins.sort(),
    changedPaths: changedPaths.sort(),
    reason: compiled
      ? "Compiled desktop, runtime, or plugin compatibility inputs changed."
      : runtime
        ? "Compatible pure-JS runtime, web, or bundled plugin inputs changed."
        : changedPaths.length > 0
          ? "Compatible web or bundled plugin inputs changed."
          : "No public desktop or hot-update inputs changed.",
  };
}
