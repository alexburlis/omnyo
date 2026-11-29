#!/usr/bin/env node
import { execFile } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { SHIMMED_TYPE_PACKAGES } from "../packages/plugin-build/src/runtime-shims.mjs";
import { affectedPluginForks } from "./lib/ci-plugin-forks.mjs";
import {
  forkPluginPackageJson,
  forkPluginTsconfig,
  registryAliasImports,
  registryItemsForImports,
  registryPackages,
} from "./lib/plugin-fork.mjs";
import {
  computePluginForkCacheKey,
  hashDirectoryTree,
  hashSharedForkInputs,
  readPluginForkCache,
  resolveForkCacheDir,
  sortPreparedPluginsHeaviestFirst,
  writePluginForkCache,
} from "./lib/plugin-fork-cache.mjs";

const run = promisify(execFile);

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const USAGE =
  "Usage: node scripts/check-plugin-forks.mjs [plugins/<name> ...] [--keep] [--no-cache] [--skip-tests] [--installer=pnpm|npm] [--concurrency=<n>] [--changed-from=<sha>] [--shard=<index>/<count>] [--list]\n\n" +
  "Copies each forkable built-in plugin (scripts/forkable-plugins.json) out of\n" +
  "the monorepo the way a fork would: the component registry items its @/\n" +
  "imports name are written into the copy, and it installs published packages\n" +
  "plus a packed @omnyo/plugin-sdk. Then it runs the copy's typecheck and\n" +
  "`omnyo plugin build` in parallel before its tests. Plugins run\n" +
  "--concurrency at a time (default: up to 4), and every failure is reported at\n" +
  "the end. Unchanged plugins are served from a content-hash cache unless\n" +
  "passed. --skip-tests skips `npm test` inside forked copies. --installer\n" +
  "selects npm (default) or pnpm. --changed-from selects affected plugins when\n" +
  "changes are isolated; shared inputs run all plugins. --shard partitions the\n" +
  "selection across runners (one-based index). --list prints the selection.";

const COPY_EXCLUDED = new Set([
  "node_modules",
  "dist",
  ".bundled-runtime",
  ".turbo",
]);

const VALID_INSTALLERS = new Set(["pnpm", "npm"]);

const args = process.argv.slice(2).filter((arg) => arg !== "--");

if (args.includes("--help")) {
  console.log(USAGE);
  process.exit(0);
}

const keep = args.includes("--keep");

const noCache = args.includes("--no-cache");

const skipTests = args.includes("--skip-tests");

for (const arg of args) {
  if (
    arg.startsWith("--") &&
    !["--keep", "--list", "--no-cache", "--skip-tests"].includes(arg) &&
    !arg.startsWith("--concurrency=") &&
    !arg.startsWith("--changed-from=") &&
    !arg.startsWith("--shard=") &&
    !arg.startsWith("--installer=")
  ) {
    throw new Error(`Unknown argument: ${arg}`);
  }
}

const installerArg = args.find((arg) => arg.startsWith("--installer="));

const installer =
  installerArg === undefined
    ? "npm"
    : installerArg.slice("--installer=".length);

if (!VALID_INSTALLERS.has(installer)) {
  console.error(
    `Invalid --installer value: ${installer} (expected pnpm or npm)\n\n${USAGE}`,
  );
  process.exit(1);
}

const concurrencyArg = args.find((arg) => arg.startsWith("--concurrency="));

const concurrency =
  concurrencyArg === undefined
    ? Math.min(4, availableParallelism())
    : Number(concurrencyArg.slice("--concurrency=".length));

if (!Number.isInteger(concurrency) || concurrency < 1) {
  console.error(`${concurrencyArg} is not a positive integer\n\n${USAGE}`);
  process.exit(1);
}

const forkable = JSON.parse(
  await readFile(join(repoRoot, "scripts", "forkable-plugins.json"), "utf8"),
).plugins;

const requested = args.filter((arg) => !arg.startsWith("--"));

const changedFrom = args
  .find((arg) => arg.startsWith("--changed-from="))
  ?.slice("--changed-from=".length);

if (changedFrom !== undefined && requested.length > 0) {
  throw new Error("Use plugin directories or --changed-from, not both.");
}

const selectedPluginDirs =
  requested.length > 0
    ? requested
    : affectedPluginForks(repoRoot, changedFrom, forkable);

const shardArg = args.find((arg) => arg.startsWith("--shard="));

let pluginDirs = selectedPluginDirs;

if (shardArg !== undefined) {
  const match = /^--shard=([1-9]\d*)\/([1-9]\d*)$/u.exec(shardArg);
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);

  if (
    !Number.isSafeInteger(index) ||
    !Number.isSafeInteger(count) ||
    index > count
  ) {
    throw new Error("--shard requires an index/count with 1 <= index <= count");
  }

  pluginDirs = selectedPluginDirs.filter(
    (_, position) => position % count === index - 1,
  );
}

for (const pluginDir of selectedPluginDirs) {
  if (!forkable.includes(pluginDir)) {
    console.error(
      `${pluginDir} is not listed in scripts/forkable-plugins.json\n\n${USAGE}`,
    );
    process.exit(1);
  }
}

if (args.includes("--list")) {
  console.log(JSON.stringify(pluginDirs));
  process.exit(0);
}

if (pluginDirs.length === 0) {
  console.log("No changed forkable plugins.");
  process.exit(0);
}

function createSemaphore(limit) {
  let active = 0;
  const waiters = [];

  return async (fn) => {
    if (active >= limit) {
      await new Promise((resolve) => waiters.push(resolve));
    }

    active += 1;

    try {
      return await fn();
    } finally {
      active -= 1;
      waiters.shift()?.();
    }
  };
}

const runTestSlot = createSemaphore(Math.min(concurrency, 2));

async function step(log, label, command, commandArgs, options = {}) {
  const startedAt = Date.now();

  try {
    const result = await run(command, commandArgs, {
      maxBuffer: 64 * 1024 * 1024,
      ...options,
    });

    log.push(
      `  ${label} … ok (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`,
    );

    return result.stdout;
  } catch (error) {
    log.push(`  ${label} … failed`);
    throw new Error(
      `${label} failed: ${command} ${commandArgs.join(" ")}\n${error.stdout ?? ""}${error.stderr ?? ""}`,
    );
  }
}

function cliEnv(dataDir) {
  const env = { ...process.env, OMNYO_DATA_DIR: dataDir };
  delete env.OMNYO_CLI;

  return env;
}

async function workspaceBinsFor(pluginDir, manifest) {
  const bins = new Map();

  for (const [name, specifier] of Object.entries(
    manifest.devDependencies ?? {},
  )) {
    if (typeof specifier !== "string" || !specifier.startsWith("workspace:")) {
      continue;
    }

    const dependencyManifest = JSON.parse(
      await readFile(
        join(repoRoot, pluginDir, "node_modules", name, "package.json"),
        "utf8",
      ),
    );

    const bin = dependencyManifest.bin;
    bins.set(
      name,
      typeof bin === "string" ? [basename(name)] : Object.keys(bin ?? {}),
    );
  }

  return bins;
}

async function readRegistryItems() {
  const registryDir = join(repoRoot, "packages", "plugin-registry", "r");

  const names = (await readdir(registryDir)).filter(
    (name) => name.endsWith(".json") && name !== "index.json",
  );

  return Promise.all(
    names.map(async (name) =>
      JSON.parse(await readFile(join(registryDir, name), "utf8")),
    ),
  );
}

async function readSharedMetadata() {
  const [allRegistryItems, registryManifest, appManifest] = await Promise.all([
    readRegistryItems(),
    readFile(
      join(repoRoot, "packages", "plugin-registry", "package.json"),
      "utf8",
    ).then(JSON.parse),
    readFile(join(repoRoot, "apps", "app", "package.json"), "utf8").then(
      JSON.parse,
    ),
  ]);

  return {
    allRegistryItems,
    shimmedPackages: new Set(SHIMMED_TYPE_PACKAGES),
    versions: {
      ...registryManifest.devDependencies,
      ...appManifest.devDependencies,
      ...appManifest.dependencies,
    },
  };
}

async function sourceFiles(dir) {
  const files = [];

  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (COPY_EXCLUDED.has(entry.name)) continue;
    const path = join(dir, entry.name);

    if (entry.isDirectory()) files.push(...(await sourceFiles(path)));
    else if (/\.(?:tsx?|mts|cts)$/u.test(entry.name)) files.push(path);
  }

  return files;
}

async function resolveRegistryForPlugin(sourceDir, sharedMetadata) {
  const specifiers = new Set();
  const files = await sourceFiles(sourceDir);

  const fileContents = await Promise.all(
    files.map(async (file) => readFile(file, "utf8")),
  );

  for (const content of fileContents) {
    for (const specifier of registryAliasImports(content)) {
      specifiers.add(specifier);
    }
  }

  const items = registryItemsForImports(
    specifiers,
    sharedMetadata.allRegistryItems,
  );

  return {
    items,
    sourceFileCount: files.length,
    packages: registryPackages(items, {
      shimmedPackages: sharedMetadata.shimmedPackages,
      versions: sharedMetadata.versions,
    }),
  };
}

async function writeVendoredRegistryItems(target, items) {
  for (const item of items) {
    for (const file of item.files) {
      await mkdir(dirname(join(target, file.target)), { recursive: true });
      await writeFile(join(target, file.target), file.content);
    }
  }
}

async function preparePlugin(pluginDir, sharedMetadata, sharedHash) {
  const source = join(repoRoot, pluginDir);

  const [registry, rawTsconfig, rawManifest, pluginTreeHash] =
    await Promise.all([
      resolveRegistryForPlugin(source, sharedMetadata),
      readFile(join(source, "tsconfig.json"), "utf8"),
      readFile(join(source, "package.json"), "utf8"),
      hashDirectoryTree(source, COPY_EXCLUDED),
    ]);

  const tsconfig = JSON.parse(rawTsconfig);
  const manifest = JSON.parse(rawManifest);
  const forkedTsconfig = forkPluginTsconfig(tsconfig);
  const workspaceBins = await workspaceBinsFor(pluginDir, manifest);

  const forkedForHash = forkPluginPackageJson(manifest, {
    sdkSpecifier: "file:omnyo-plugin-sdk",
    workspaceBinsByPackage: workspaceBins,
    registryDependencies: registry.packages,
  });

  const cacheKey = computePluginForkCacheKey({
    sharedHash,
    pluginDir,
    pluginTreeHash,
    registryItems: registry.items,
    forkedManifest: forkedForHash.manifest,
    forkedTsconfig,
    installer,
  });

  return {
    pluginDir,
    source,
    registry,
    sourceFileCount: registry.sourceFileCount,
    manifest,
    forkedTsconfig,
    workspaceBins,
    forkedForHash,
    cacheKey,
  };
}

function installCommandArgs(selectedInstaller) {
  if (selectedInstaller === "pnpm") {
    return [
      "pnpm",
      [
        "install",
        "--prefer-offline",
        "--ignore-workspace",
        "--no-lockfile",
        "--config.node-linker=hoisted",
        "--config.auto-install-peers=true",
        "--config.strict-peer-dependencies=false",
        "--config.dangerouslyAllowAllBuilds=true",
      ],
    ];
  }

  return [
    "npm",
    [
      "install",
      "--prefer-offline",
      "--no-audit",
      "--no-fund",
      "--legacy-peer-deps",
    ],
  ];
}

async function checkPlugin(prepared, workDir, sdkTarball, cacheDir, log) {
  const {
    pluginDir,
    source,
    registry,
    manifest,
    forkedTsconfig,
    workspaceBins,
    cacheKey,
  } = prepared;

  const target = join(workDir, basename(pluginDir));
  const dataDir = join(workDir, "omnyo-data", basename(pluginDir));

  try {
    await cp(source, target, {
      recursive: true,
      filter: (path) =>
        !relative(source, path)
          .split(/[\\/]/u)
          .some((segment) => COPY_EXCLUDED.has(segment)),
    });

    await writeVendoredRegistryItems(target, registry.items);
    log.push(
      `  registry items: ${registry.items.map((item) => item.name).join(", ")}`,
    );

    await writeFile(
      join(target, "tsconfig.json"),
      `${JSON.stringify(forkedTsconfig, null, 2)}\n`,
    );

    const forked = forkPluginPackageJson(manifest, {
      sdkSpecifier: `file:${sdkTarball}`,
      workspaceBinsByPackage: workspaceBins,
      registryDependencies: registry.packages,
    });

    await writeFile(
      join(target, "package.json"),
      `${JSON.stringify(forked.manifest, null, 2)}\n`,
    );
    log.push(
      `  package.json: @omnyo/plugin-sdk from the packed SDK, registry packages in place of @omnyo/shared-ui${
        forked.droppedDevDependencies.length > 0
          ? `; dropped workspace tooling ${forked.droppedDevDependencies.join(", ")}`
          : ""
      }${
        forked.droppedScripts.length > 0
          ? ` and scripts ${forked.droppedScripts.join(", ")}`
          : ""
      }`,
    );

    const [installCmd, installArgs] = installCommandArgs(installer);
    await step(log, `${installCmd} install`, installCmd, installArgs, {
      cwd: target,
    });

    const typecheckLog = [];
    const testLog = [];
    const buildLog = [];

    try {
      await Promise.all([
        step(typecheckLog, "typecheck", "npm", ["run", "typecheck"], {
          cwd: target,
        }),
        step(
          buildLog,
          "omnyo plugin build",
          process.execPath,
          [
            join(repoRoot, "apps", "cli", "dist", "index.js"),
            "plugin",
            "build",
            target,
          ],
          {
            cwd: target,
            env: cliEnv(dataDir),
          },
        ),
      ]);

      if (!skipTests) {
        await runTestSlot(async () =>
          step(testLog, "test", "npm", ["test"], { cwd: target }),
        );
      }
    } finally {
      log.push(...typecheckLog, ...testLog, ...buildLog);
    }

    for (const artifact of manifest.omnyo?.app === undefined
      ? ["server.js"]
      : ["server.js", "app.js", "app.css"]) {
      await stat(join(target, "dist", artifact));
    }

    await writePluginForkCache(cacheDir, pluginDir, cacheKey, {
      testsPassed: !skipTests,
    });
  } finally {
    if (!keep) {
      await Promise.all([
        rm(target, { recursive: true, force: true }).catch(() => {}),
        rm(dataDir, { recursive: true, force: true }).catch(() => {}),
      ]);
    }
  }
}

let workDir;

if (keep) {
  workDir = await mkdtemp(join(tmpdir(), "omnyo-plugin-fork-"));
}

let failed = false;

try {
  const printLog = { push: (line) => console.log(line) };
  await step(
    printLog,
    "Build @omnyo/plugin-sdk and the omnyo CLI",
    "pnpm",
    [
      "exec",
      "turbo",
      "run",
      "build",
      "build:types",
      "--filter=@omnyo/plugin-sdk",
      "--filter=@omnyo/cli",
      "--output-logs=errors-only",
    ],
    { cwd: repoRoot },
  );

  const cacheDir = resolveForkCacheDir(repoRoot);

  const [sharedMetadata, sharedHash] = await Promise.all([
    readSharedMetadata(),
    hashSharedForkInputs(repoRoot),
  ]);

  const preparedPlugins = await Promise.all(
    pluginDirs.map(async (pluginDir) =>
      preparePlugin(pluginDir, sharedMetadata, sharedHash),
    ),
  );

  const cached = [];
  const pending = [];

  if (!noCache && !keep) {
    const cacheChecks = await Promise.all(
      preparedPlugins.map(async (prepared) => ({
        prepared,
        status: await readPluginForkCache(
          cacheDir,
          prepared.pluginDir,
          prepared.cacheKey,
          { skipTests },
        ),
      })),
    );

    for (const { prepared, status } of cacheChecks) {
      if (status.hit) cached.push(prepared);
      else pending.push(prepared);
    }
  } else {
    pending.push(...preparedPlugins);
  }

  for (const entry of cached) {
    console.log(`${entry.pluginDir} … cached`);
  }

  if (pending.length === 0) {
    console.log(
      `\n${pluginDirs.length} forkable plugin(s) passed (${cached.length} cached).`,
    );
    process.exit(0);
  }

  if (workDir === undefined) {
    workDir = await mkdtemp(join(tmpdir(), "omnyo-plugin-fork-"));
  }

  if (!relative(repoRoot, workDir).startsWith("..")) {
    console.error(`${workDir} is inside the repository; set TMPDIR elsewhere`);
    process.exit(1);
  }

  console.log(`Work directory: ${workDir}`);

  const packed = JSON.parse(
    await step(
      printLog,
      "Pack @omnyo/plugin-sdk",
      "npm",
      ["pack", "--json", "--ignore-scripts", "--pack-destination", workDir],
      { cwd: join(repoRoot, "packages", "plugin-sdk") },
    ),
  );

  const sdkTarball = join(workDir, packed[0].filename);
  const queue = sortPreparedPluginsHeaviestFirst(pending);
  const failures = [];

  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      for (
        let prepared = queue.shift();
        prepared !== undefined;
        prepared = queue.shift()
      ) {
        const log = [];
        console.log(`Checking ${prepared.pluginDir} …`);

        try {
          await checkPlugin(prepared, workDir, sdkTarball, cacheDir, log);
        } catch (error) {
          failures.push({ pluginDir: prepared.pluginDir, error });
        }

        console.log(`\n${prepared.pluginDir}\n${log.join("\n")}`);
      }
    }),
  );

  if (failures.length > 0) {
    failed = true;

    for (const { pluginDir, error } of failures) {
      console.error(
        `\n${pluginDir}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    console.error(
      `\n${failures.length} of ${pluginDirs.length} forkable plugin(s) failed: ${failures.map(({ pluginDir }) => pluginDir).join(", ")}`,
    );
  } else {
    const cacheNote = cached.length > 0 ? ` (${cached.length} cached)` : "";
    console.log(
      `\n${pluginDirs.length} forkable plugin(s) passed${cacheNote}.`,
    );
  }
} catch (error) {
  failed = true;
  console.error(`\n${error instanceof Error ? error.message : String(error)}`);
} finally {
  if (workDir !== undefined) {
    if (keep) {
      console.log(`Kept ${workDir}`);
    } else {
      await rm(workDir, { recursive: true, force: true });
    }
  }
}

process.exit(failed ? 1 : 0);
