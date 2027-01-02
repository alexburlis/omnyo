import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { atomicWriteFile, mapLimit } from "./lib/build-cache.mjs";
import { compressAssetBuffers } from "./lib/precompress-worker.mjs";

const execFileAsync = promisify(execFile);

const HASH_VERSION = "omnyo-web-compatibility:1";

const WORKSPACE_CONTAINERS = [
  "apps",
  "packages",
  "plugins",
  "standalone-plugins",
  "tests",
  "examples/plugins",
];

const WEB_APP_DIRECTORY = "apps/app";

const BUNDLED_PLUGIN_ASSEMBLY = "packages/bundled-plugins";

const RUNTIME_ROOT_DIRECTORIES = [
  "apps/server",
  "apps/host-daemon",
  "apps/cli",
  BUNDLED_PLUGIN_ASSEMBLY,
  "packages/omnyo-app",
];

const ROOT_INPUT_DIRECTORIES = new Set(["scripts", "patches", "tools"]);

const WEB_APP_BUILD_ROOT_INPUTS = [
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "patches",
  "turbo.json",
  "packages/tsconfig",
  "assets/omnyo-logo.svg",
  ".env",
  ".env.production",
  ".env.production.local",
  "scripts/build-node-entry.mjs",
  "scripts/build-package.mjs",
  "scripts/build-utils.mjs",
  "scripts/public-beta-collection.mjs",
  "scripts/prepare-web-sourcemaps.mjs",
  "scripts/precompress-app-dist.mjs",
  "scripts/lib/build-cache.mjs",
  "scripts/lib/precompress-worker.mjs",
  "packages/plugin-build/src/zod-locale-stub.mjs",
];

const WEB_INPUT_HASH_VERSION = "omnyo-web-build-inputs:1";

const DEFAULT_RESTAMP_BROTLI_QUALITY = 9;

const DEFAULT_RESTAMP_GZIP_LEVEL = 6;

const MAX_FILE_BYTES = 32 * 1024 ** 2;

const MAX_TOTAL_BYTES = 256 * 1024 ** 2;

const MAX_FILES = 10_000;

const FILE_PATH = /^[A-Za-z0-9_.@+-]+(?:\/[A-Za-z0-9_.@+-]+)*$/u;

const SOURCE_MARKER =
  /<meta\s+name="omnyo-web-source"\s+content="([a-f0-9]{40})"\s*\/?\s*>/gu;

async function git(repoRoot, args, options = {}) {
  const { stdout } = await execFileAsync("git", args, {
    cwd: repoRoot,
    maxBuffer: 64 * 1024 ** 2,
    ...options,
  });

  return stdout;
}

function parseTreeLines(output) {
  return output
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const tab = line.indexOf("\t");
      const [mode, type, id] = line.slice(0, tab).split(" ");

      return { mode, type, id, path: line.slice(tab + 1) };
    });
}

async function readCommittedFiles(repoRoot, commit, paths) {
  if (paths.length === 0) return new Map();

  const child = execFile("git", ["cat-file", "--batch"], {
    cwd: repoRoot,
    encoding: "buffer",
    maxBuffer: 64 * 1024 ** 2,
  });

  const chunks = [];
  child.stdout.on("data", (chunk) => chunks.push(chunk));

  const exited = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`git cat-file exited with ${code}`)),
    );
  });

  child.stdin.end(paths.map((path) => `${commit}:${path}\n`).join(""));
  await exited;

  const output = Buffer.concat(chunks);
  const files = new Map();
  let offset = 0;

  for (const path of paths) {
    const headerEnd = output.indexOf(0x0a, offset);
    const header = output.subarray(offset, headerEnd).toString("utf8");
    const [, type, size] = header.split(" ");

    if (type !== "blob")
      throw new Error(`Missing committed file ${path} at ${commit}`);
    const start = headerEnd + 1;
    const end = start + Number(size);
    files.set(path, output.subarray(start, end).toString("utf8"));
    offset = end + 1;
  }

  return files;
}

function workspaceDependencyNames(manifest) {
  const names = new Set();

  for (const field of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
  ])
    for (const [name, range] of Object.entries(manifest[field] ?? {}))
      if (typeof range === "string" && range.startsWith("workspace:"))
        names.add(name);

  return names;
}

/** Workspace package directories at `commit`, keyed by package name. */
async function readWorkspacePackages(repoRoot, commit) {
  const entries = parseTreeLines(
    await git(repoRoot, [
      "ls-tree",
      commit,
      "--",
      ...WORKSPACE_CONTAINERS.map((container) => `${container}/`),
    ]),
  ).filter(
    (entry) => entry.type === "tree" && !entry.path.includes(".bundled-stage-"),
  );

  const manifestPaths = parseTreeLines(
    await git(repoRoot, [
      "ls-tree",
      commit,
      "--",
      ...entries.map((entry) => `${entry.path}/package.json`),
    ]),
  )
    .filter((entry) => entry.type === "blob")
    .map((entry) => entry.path);

  const manifests = await readCommittedFiles(repoRoot, commit, manifestPaths);
  const trees = new Map(entries.map((entry) => [entry.path, entry.id]));
  const byName = new Map();
  const byDirectory = new Map();

  for (const [manifestPath, text] of manifests) {
    const directory = manifestPath.slice(0, -"/package.json".length);
    const manifest = JSON.parse(text);

    const workspacePackage = {
      directory,
      tree: trees.get(directory),
      dependencies: workspaceDependencyNames(manifest),
    };

    byDirectory.set(directory, workspacePackage);

    if (typeof manifest.name === "string")
      byName.set(manifest.name, workspacePackage);
  }

  return { byName, byDirectory };
}

function dependencyClosure(workspace, rootDirectories, excludedDirectory) {
  const closure = new Map();
  const pending = [...rootDirectories];

  while (pending.length > 0) {
    const directory = pending.pop();

    if (
      directory === WEB_APP_DIRECTORY ||
      directory === excludedDirectory ||
      closure.has(directory)
    )
      continue;
    const workspacePackage = workspace.byDirectory.get(directory);

    if (workspacePackage === undefined)
      throw new Error(`Workspace package ${directory} is missing`);
    closure.set(directory, workspacePackage);

    for (const name of workspacePackage.dependencies) {
      const dependency = workspace.byName.get(name);

      if (dependency !== undefined) pending.push(dependency.directory);
    }
  }

  return closure;
}

function webWorkspace(workspace) {
  const webApp = workspace.byDirectory.get(WEB_APP_DIRECTORY);

  if (webApp === undefined)
    throw new Error(`Workspace package ${WEB_APP_DIRECTORY} is missing`);

  const webRoots = [...webApp.dependencies]
    .map((name) => workspace.byName.get(name)?.directory)
    .filter((directory) => directory !== undefined);

  return { webApp, webRoots };
}

async function readRootInputs(repoRoot, commit) {
  return parseTreeLines(await git(repoRoot, ["ls-tree", commit])).filter(
    (entry) =>
      (entry.type === "blob" && !entry.path.endsWith(".md")) ||
      (entry.type === "tree" && ROOT_INPUT_DIRECTORIES.has(entry.path)),
  );
}

/** Repository paths whose committed content decides the runtime compatibility hash. */
export async function runtimeInputPaths({
  repoRoot,
  commit,
  includeNativePackages = false,
}) {
  const [workspace, rootInputs] = await Promise.all([
    readWorkspacePackages(repoRoot, commit),
    readRootInputs(repoRoot, commit),
  ]);

  const closure = dependencyClosure(workspace, RUNTIME_ROOT_DIRECTORIES);
  const { webRoots } = webWorkspace(workspace);

  const inputs = {
    packages: [...closure.values()],
    rootInputs,
    webPackages: [...dependencyClosure(workspace, webRoots).values()],
  };

  if (includeNativePackages) {
    const nativeRoots = ["apps/desktop", ...RUNTIME_ROOT_DIRECTORIES].filter(
      (directory) => workspace.byDirectory.has(directory),
    );

    inputs.nativePackages = [
      ...dependencyClosure(
        workspace,
        nativeRoots,
        BUNDLED_PLUGIN_ASSEMBLY,
      ).values(),
    ];
  }

  return inputs;
}

async function computeWebBuildInputSignature({ repoRoot, commit }) {
  const [workspace, rootEntriesOutput] = await Promise.all([
    readWorkspacePackages(repoRoot, commit),
    git(repoRoot, [
      "ls-tree",
      "-r",
      commit,
      "--",
      ...WEB_APP_BUILD_ROOT_INPUTS,
    ]),
  ]);

  const { webApp, webRoots } = webWorkspace(workspace);

  const webClosure = [
    webApp,
    ...dependencyClosure(workspace, webRoots).values(),
  ];

  const lines = [
    ...webClosure.map(
      (workspacePackage) =>
        `tree ${workspacePackage.tree} ${workspacePackage.directory}`,
    ),
    ...parseTreeLines(rootEntriesOutput).map(
      (entry) => `${entry.type} ${entry.id} ${entry.path}`,
    ),
  ].sort();

  return createHash("sha256")
    .update(`${WEB_INPUT_HASH_VERSION}\n${lines.join("\n")}\n`)
    .digest("hex");
}

async function fileExistsRegular(filePath) {
  try {
    if (!(await lstat(filePath)).isFile())
      throw new Error("Expected regular compressed asset at " + filePath);

    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Updates `omnyo-web-source` (and precompressed `index.html.{br,gz}` sidecars)
 * when Turbo reused a `@omnyo/app#build` artifact from another commit whose
 * committed web build inputs are identical to `targetCommit`.
 */
export async function restampPackagedWebSourceCommit({
  repoRoot,
  distDirectory,
  targetCommit,
}) {
  if (!/^[a-f0-9]{40}$/u.test(targetCommit))
    throw new Error(`Invalid target commit: ${targetCommit}`);

  const currentCommit = await readWebSourceCommit(distDirectory);

  if (currentCommit === targetCommit) {
    return { restamped: false, sourceCommit: currentCommit };
  }

  const [sourceSignature, targetSignature] = await Promise.all([
    computeWebBuildInputSignature({ repoRoot, commit: currentCommit }),
    computeWebBuildInputSignature({ repoRoot, commit: targetCommit }),
  ]);

  if (sourceSignature !== targetSignature) {
    throw new Error(
      `Packaged web dist was built from ${currentCommit}, whose web inputs differ from ${targetCommit}; rebuild @omnyo/app with --force`,
    );
  }

  const htmlPath = join(distDirectory, "index.html");
  const html = await readFile(htmlPath, "utf8");

  const nextHtml = html.replace(SOURCE_MARKER, (full, commitValue) =>
    full.replace(commitValue, targetCommit),
  );

  const nextHtmlBytes = Buffer.from(nextHtml, "utf8");

  const [hasBrotli, hasGzip] = await Promise.all([
    fileExistsRegular(`${htmlPath}.br`),
    fileExistsRegular(`${htmlPath}.gz`),
  ]);

  if (hasBrotli || hasGzip) {
    const { brotli, gzip } = await compressAssetBuffers({
      body: nextHtmlBytes,
      filePath: htmlPath,
      brotliQuality: DEFAULT_RESTAMP_BROTLI_QUALITY,
      gzipLevel: DEFAULT_RESTAMP_GZIP_LEVEL,
    });

    await Promise.all([
      hasBrotli
        ? brotli !== null
          ? atomicWriteFile(`${htmlPath}.br`, brotli)
          : rm(`${htmlPath}.br`, { force: true })
        : Promise.resolve(),
      hasGzip
        ? gzip !== null
          ? atomicWriteFile(`${htmlPath}.gz`, gzip)
          : rm(`${htmlPath}.gz`, { force: true })
        : Promise.resolve(),
    ]);
  }

  await atomicWriteFile(htmlPath, nextHtmlBytes);

  return {
    restamped: true,
    previousCommit: currentCommit,
    sourceCommit: targetCommit,
  };
}

export async function computeWebCompatibilityHash({
  repoRoot,
  commit,
  runtimeInputs,
}) {
  const { packages, rootInputs } =
    runtimeInputs ?? (await runtimeInputPaths({ repoRoot, commit }));

  const lines = [
    ...packages.map(
      (workspacePackage) =>
        `tree ${workspacePackage.tree} ${workspacePackage.directory}`,
    ),
    ...rootInputs.map((entry) => `${entry.type} ${entry.id} ${entry.path}`),
  ].sort();

  return createHash("sha256")
    .update(`${HASH_VERSION}\n${lines.join("\n")}\n`)
    .digest("hex");
}

/**
 * Paths with uncommitted changes that would make a build differ from its
 * stamped commit: the web app, everything it bundles, and the runtime inputs.
 */
export async function uncommittedBuildInputs({
  repoRoot,
  commit,
  runtimeInputs,
}) {
  let head;

  try {
    head = (await git(repoRoot, ["rev-parse", "HEAD"])).trim();
  } catch {
    return [`${repoRoot} is not a Git checkout`];
  }

  if (head !== commit) return [`HEAD is ${head}, not ${commit}`];

  const { packages, rootInputs, webPackages } =
    runtimeInputs ?? (await runtimeInputPaths({ repoRoot, commit }));

  const pathspecs = [
    WEB_APP_DIRECTORY,
    ...WEB_APP_BUILD_ROOT_INPUTS,
    ...packages.map((workspacePackage) => workspacePackage.directory),
    ...webPackages.map((workspacePackage) => workspacePackage.directory),
    ...rootInputs.map((entry) => entry.path),
  ];

  return (
    await git(repoRoot, [
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--",
      ...new Set(pathspecs),
    ])
  )
    .split("\n")
    .filter((line) => line.length > 0);
}

export async function readWebSourceCommit(distDirectory) {
  const html = await readFile(join(distDirectory, "index.html"), "utf8");
  const markers = [...html.matchAll(SOURCE_MARKER)];

  if (markers.length !== 1)
    throw new Error(
      "The web build has no single omnyo-web-source marker in index.html",
    );

  return markers[0][1];
}

async function listDistFiles(distDirectory) {
  const candidates = [];

  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });

    await Promise.all(
      entries.map(async (entry) => {
        const path = join(directory, entry.name);

        const relativePath = relative(distDirectory, path).split(sep).join("/");

        if (entry.isDirectory()) {
          await walk(path);

          return;
        }

        if (relativePath === "web-build.json" || relativePath.endsWith(".map"))
          return;

        candidates.push({ path, relativePath });
      }),
    );
  }

  await walk(distDirectory);

  const files = await mapLimit(
    candidates,
    32,
    async ({ path, relativePath }) => {
      const stats = await lstat(path);

      if (!stats.isFile())
        throw new Error(`Web builds require regular files: ${relativePath}`);

      if (!FILE_PATH.test(relativePath))
        throw new Error(`Unsupported web build file name: ${relativePath}`);

      if (stats.size > MAX_FILE_BYTES)
        throw new Error(`Web build file is too large: ${relativePath}`);

      const bytes = await readFile(path);

      return {
        path: relativePath,
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    },
  );

  files.sort((left, right) => left.path.localeCompare(right.path));

  if (files.length === 0 || files.length > MAX_FILES)
    throw new Error(`Web build has ${files.length} files`);

  if (files.reduce((total, file) => total + file.size, 0) > MAX_TOTAL_BYTES)
    throw new Error("Web build is larger than 256 MiB");

  if (!files.some((file) => file.path === "index.html"))
    throw new Error("Web build has no index.html");

  return files;
}

/** Writes `<distDirectory>/web-build.json` and returns its contents. */
export async function writeWebBuildManifest({
  repoRoot,
  distDirectory,
  runtimeInputs,
  compatibilityHash: precomputedCompatibilityHash,
  compatibilityHashCommit,
}) {
  const sourceCommit = await readWebSourceCommit(distDirectory);

  const reusableCompatibilityHash =
    precomputedCompatibilityHash && compatibilityHashCommit === sourceCommit
      ? precomputedCompatibilityHash
      : undefined;

  const [compatibilityHash, files] = await Promise.all([
    reusableCompatibilityHash ??
      computeWebCompatibilityHash({
        repoRoot,
        commit: sourceCommit,
        runtimeInputs,
      }),
    listDistFiles(distDirectory),
  ]);

  const build = { schema: 1, sourceCommit, compatibilityHash, files };

  await writeFile(
    join(distDirectory, "web-build.json"),
    JSON.stringify(build) + "\n",
  );

  return build;
}
