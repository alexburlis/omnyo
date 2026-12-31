import { spawn, spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { basename, delimiter, join, posix } from "node:path";
import { createRequire } from "node:module";
import { verificationWorkers } from "./lib/verification-workers.mjs";
import { needsOverlayChecks } from "./lib/overlay-inputs.mjs";
import { fingerprint, sourceSnapshot } from "./lib/verification-inputs.mjs";
import {
  prerequisiteCache,
  recordTypecheck,
} from "./lib/typecheck-metrics.mjs";
import { resolveBuildQueueDir, runBuildQueueCli } from "./build-queue.mjs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { resolveGitCommonCacheDir, sha256Hex } from "./lib/build-cache.mjs";

const require = createRequire(import.meta.url);

const defaultRoot = fileURLToPath(new URL("../", import.meta.url));

const usage = `Usage: pnpm typecheck:dev [--base REF] [--dry-run]
Local development typecheck of changed packages and their dependents.
Compares with the merge base of HEAD and REF (default origin/main), including
staged, unstaged and unignored new files. Unknown coverage runs the full check.
Runs both overlay checks for possible overlay changes. Run selected behavior
tests separately with pnpm test:dev. Use pnpm typecheck for broad verification.
Native overlay checks require a display. On headless Linux, use xvfb-run -a.
Development admission waits up to 120 minutes.
--dry-run reports scope without running generators, checks or tests.`;

const workspaceSource =
  /^((?:apps|packages|plugins|standalone-plugins|tests|examples\/plugins)\/[\w.-]+)\/(?:src\/.+|tests?\/.+\.(?:test|spec))\.[cm]?tsx?$/u;

const pluginEntry =
  /^((?:plugins|standalone-plugins)\/[\w.-]+)\/app(?:\.test)?\.tsx?$/u;

const sharedInputs =
  /^packages\/(?:db|plugin-registry|plugin-sdk|shared-ui|tsconfig)\/|\/(?:generated|schema|schemas)\/|\.d\.[cm]?ts$/u;

const taskId = /^(?:(?:@[\w.-]+\/)?[\w.-]+|\/\/)#[\w:.-]+$/u;

const disabledCache = "--cache=local:,remote:";

const splitPaths = (output) => output.split("\0").filter(Boolean);

function runPrerequisites(program, args, cwd, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd,
      env,
      stdio: ["inherit", "pipe", "inherit"],
    });

    let tail = "";
    child.stdout.on("data", (chunk) => {
      tail = (tail + chunk.toString()).slice(-8192);
    });
    child.stdout.pipe(process.stdout, { end: false });
    child.on("error", reject);
    child.on("close", (status, signal) => {
      if (status === 0) resolve(tail);
      else reject(new Error(`${program} failed (${signal ?? status}).`));
    });
  });
}

function makeRunner(root) {
  return (
    program,
    args,
    { capture = false, allowed = [0], env, summarize = false } = {},
  ) => {
    const childEnv = { ...process.env, ...env, TURBO_TELEMETRY_DISABLED: "1" };

    if (summarize) return runPrerequisites(program, args, root, childEnv);

    const child = spawnSync(program, args, {
      cwd: root,
      env: childEnv,
      stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
      encoding: "utf8",
      timeout: capture ? 60_000 : undefined,
      maxBuffer: 64 * 1024 * 1024,
    });

    if (child.error) throw child.error;

    if (!allowed.includes(child.status))
      throw new Error(`${program} failed (${child.signal ?? child.status}).`);

    return child.stdout ?? "";
  };
}

function changedFiles(base, run) {
  const target = run(
    "git",
    ["rev-parse", "--verify", "--end-of-options", base + "^{commit}"],
    { capture: true },
  ).trim();

  const comparison = run("git", ["merge-base", "HEAD", target], {
    capture: true,
  }).trim();

  const tracked = run(
    "git",
    [
      "diff",
      "--no-ext-diff",
      "--no-renames",
      "--name-only",
      "-z",
      comparison,
      "--",
    ],
    { capture: true },
  );

  const untracked = run(
    "git",
    ["ls-files", "-z", "--others", "--exclude-standard"],
    { capture: true },
  );

  return {
    files: [...new Set(splitPaths(tracked + untracked))].sort(),
    comparison,
    untracked: new Set(splitPaths(untracked)),
  };
}

const workspaceDirectory =
  /^((?:apps|packages|plugins|standalone-plugins|tests|examples\/plugins)\/[\w.-]+)\//u;

function turboConsumers(source, files, root, run) {
  const ts = require("typescript");
  const { config, error } = ts.parseConfigFileTextToJson("turbo.json", source);

  if (error || !config?.tasks) return null;

  const names = new Set();
  const keys = Object.keys(config.tasks);

  const reachable = new Set(
    keys.filter((name) => /(?:^|#)typecheck$/u.test(name)),
  );

  if (!reachable.size) return null;

  // INVARIANT: Unqualified prerequisites can resolve to any workspace override.
  for (const name of reachable) {
    for (const dep of config.tasks[name]?.dependsOn ?? []) {
      if (typeof dep !== "string") return null;

      const target = dep.replace(/^\^/u, "");

      if (target.includes("#")) {
        reachable.add(target);
        reachable.add(target.split("#")[1]);
      } else {
        for (const key of keys) {
          if (key === target || key.endsWith("#" + target)) reachable.add(key);
        }
      }
    }
  }

  for (const [name, task] of Object.entries(config.tasks)) {
    if (!reachable.has(name)) continue;

    const touched = task.inputs?.some(
      (input) =>
        input.startsWith("$TURBO_ROOT$/") &&
        files.some((file) =>
          posix.matchesGlob(file, input.slice("$TURBO_ROOT$/".length)),
        ),
    );

    if (!touched) continue;

    if (!name.endsWith("#typecheck")) return null;

    names.add(name.split("#")[0]);
  }

  if (!names.size) return [];

  const manifests = run("git", ["ls-files", "-z", "--", "*/package.json"], {
    capture: true,
  });

  const consumers = [];

  for (const path of splitPaths(manifests)) {
    const dir = workspaceDirectory.exec(path)?.[1];

    if (!dir || path !== dir + "/package.json") continue;

    const manifest = join(root, path);

    if (realpathSync(manifest) !== manifest) return null;

    const { name } = JSON.parse(readFileSync(manifest, "utf8"));

    if (names.delete(name)) consumers.push(dir);

    if (!names.size) return consumers;
  }

  return null;
}

function referencesWorkspace(source, path, owner, references) {
  const relativeTarget = (specifier) =>
    posix.join(posix.dirname(path), specifier);

  const typed = /\.[cm]?tsx?$/u.test(path);

  if (
    references.some(({ fileName }) => {
      if (!fileName.startsWith(".")) return false;

      const target = relativeTarget(fileName);

      return (
        target === owner ||
        (target.startsWith(owner + "/") &&
          (typed ||
            /^(?:src\/|tests?\/|app(?:\.|$))/u.test(
              target.slice(owner.length + 1),
            )))
      );
    })
  )
    return "module";

  // INVARIANT: Scripts can read source files by path without importing them.
  if (
    typed &&
    !path.includes("/scripts/") &&
    !path.startsWith("scripts/") &&
    !/(?:^|\/)(?:check|generate|build)[.-]/u.test(path)
  )
    return null;

  const remaining = source.replace(
    /(["'\x60])((?:\.\.\/)+[^"'\x60\r\n]+?)\1/gu,
    (literal, _, value, offset) => {
      if (value.includes("$") || value.includes("\\")) return literal;

      if (
        references.some(
          (ref) =>
            ref.fileName === value &&
            (ref.pos === offset || ref.pos === offset + 1),
        )
      )
        return "";

      if (
        /(?:\/tests?\/|\.(?:spec|test)\.)/u.test(path) &&
        /\.(?:json|omnyoworkflow)$/u.test(value)
      )
        return "";

      return literal;
    },
  );

  const prefixes = [
    "../" + basename(owner),
    "../" + owner,
    "$TURBO_ROOT$/" + owner,
  ];

  return prefixes.some((prefix) =>
    ["/", '"', "'", "\x60"].some((suffix) =>
      remaining.includes(prefix + suffix),
    ),
  )
    ? "path"
    : null;
}

const boardFiles = new Set([
  "plugins/tasks/views/board/index.tsx",
  "plugins/tasks/views/board/board-drag.test.tsx",
  "plugins/tasks/views/board/drop-position.ts",
  "plugins/tasks/views/board/drop-position.test.ts",
  "plugins/tasks/views/work/board.tsx",
  "plugins/tasks/tests/board-stability.test.tsx",
  "plugins/tasks/tests/board-stability.ts",
  "plugins/tasks/tests/project-board.tsx",
  "plugins/tasks/tests/work-board.tsx",
]);

const ladleConfig = "apps/app/.ladle/config.mjs";

const reviewedLadleHash =
  "0923cd7f516992026081604d3833b1e98fa27d747a910a72a3424b3c7cc9b56f";

function hasReviewedLadleConfig(root) {
  const path = join(root, ladleConfig);

  try {
    return (
      realpathSync(path) === path &&
      sha256Hex(readFileSync(path)) === reviewedLadleHash
    );
  } catch {
    return false;
  }
}

export function selectedPackages(files, root, run = makeRunner(root)) {
  if (!files.length) return null;

  // INVARIANT: A computed story glob can disappear from git grep entirely.
  const boardOnly = files.every((file) => boardFiles.has(file));

  if (boardOnly && !hasReviewedLadleConfig(root)) return null;

  const packages = new Set();

  for (const file of files) {
    const owner = boardOnly
      ? "plugins/tasks"
      : (workspaceSource.exec(file)?.[1] ?? pluginEntry.exec(file)?.[1]);

    if (!owner || sharedInputs.test(file)) return null;

    try {
      if (realpathSync(join(root, file)) !== join(root, file)) return null;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }

    packages.add(owner);
  }

  const turbo = readFileSync(join(root, "turbo.json"), "utf8");

  const consumers = turboConsumers(turbo, files, root, run);

  if (!consumers) return null;

  const selected = new Set([...packages, ...consumers]);
  let pending = [...selected];
  const visited = new Set();

  while (pending.length) {
    for (const dir of pending) visited.add(dir);

    const next = sourceConsumers(pending, root, run, selected, boardOnly);

    if (next === null) return null;

    pending = [...next].filter((dir) => !visited.has(dir));
  }

  // INVARIANT: Ladle consumes Tasks stories even if source discovery misses the glob.
  if (boardOnly) selected.add("apps/app");

  return [...selected];
}

function sourceConsumers(packages, root, run, selected, boardOnly) {
  const ts = require("typescript");
  const propagate = new Set();

  const prefixes = packages.flatMap((owner) => [
    "../" + basename(owner),
    "../" + owner,
    "$TURBO_ROOT$/" + owner,
  ]);

  const mentions = run(
    "git",
    [
      "grep",
      "-l",
      "-z",
      "-F",

      "-e",
      "/./",
      "-e",
      "..//",
      ...prefixes.flatMap((prefix) =>
        ["/", '"', "'", "\x60"].flatMap((suffix) => ["-e", prefix + suffix]),
      ),
      "--",
      "*.ts",
      "*.tsx",
      "*.mts",
      "*.cts",
      "*.js",
      "*.jsx",
      "*.mjs",
      "*.cjs",
      "*tsconfig*.json",
      "*turbo.json",
    ],
    { capture: true, allowed: [0, 1] },
  );

  for (const file of splitPaths(mentions)) {
    if (file === "turbo.json" || /^scripts\/.*\.test\.mjs$/u.test(file))
      continue;

    const externalOwners = packages.filter(
      (owner) => !file.startsWith(owner + "/"),
    );

    if (!externalOwners.length) continue;

    if (realpathSync(join(root, file)) !== join(root, file)) return null;
    const source = readFileSync(join(root, file), "utf8");

    const external = ts.preProcessFile(source, true, true);
    const references = [...external.importedFiles, ...external.referencedFiles];

    const edges = externalOwners
      .map((owner) => referencesWorkspace(source, file, owner, references))
      .filter(Boolean);

    if (!edges.length) continue;

    const consumer = workspaceDirectory.exec(file)?.[1];

    const fixture =
      /(?:\/tests?\/|\.(?:spec|test)\.)/u.test(file) ||
      (boardOnly &&
        file === ladleConfig &&
        externalOwners.length === 1 &&
        externalOwners[0] === "plugins/tasks" &&
        sha256Hex(source) === reviewedLadleHash);

    if (
      !consumer ||
      (!fixture && edges.includes("path") && !file.endsWith(".json"))
    )
      return null;

    selected.add(consumer);

    if (!fixture) propagate.add(consumer);
  }

  return propagate;
}

function cacheArguments(root, run) {
  // INVARIANT: Share Turbo artifacts only across compatible worktrees and toolchains.
  const key = sha256Hex(
    JSON.stringify([
      process.platform,
      process.arch,
      process.version,
      run("git", ["rev-parse", "HEAD"], { capture: true }).trim(),
      run("pnpm", ["--version"], { capture: true }).trim(),
      ...[
        "package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        ".npmrc",
      ].map((file) => {
        try {
          return sha256Hex(readFileSync(join(root, file)));
        } catch (error) {
          if (file === ".npmrc" && error.code === "ENOENT") return null;
          throw error;
        }
      }),
    ]),
  );

  const cacheDir = resolveGitCommonCacheDir(root, join("dev-typecheck", key));

  return cacheDir
    ? ["--cache=local:rw", `--cache-dir=${cacheDir}`]
    : [disabledCache];
}

function parseTypecheckArgs(args) {
  return parseArgs({
    args,
    options: {
      base: { type: "string", default: "origin/main" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  }).values;
}

export async function typecheckDev(
  args,
  root = defaultRoot,
  run = makeRunner(root),
  record = recordTypecheck,
) {
  const values = parseTypecheckArgs(args);

  if (values.help) {
    console.log(usage);

    return;
  }

  root = realpathSync(root);
  const start = performance.now();
  let files;
  let packages;
  let overlays = true;

  try {
    const changes = changedFiles(values.base, run);
    files = changes.files;
    overlays = needsOverlayChecks(changes, root, run);
    packages = selectedPackages(files, root, run);
  } catch (error) {
    console.warn(`Cannot determine affected packages. ${error.message}`);
  }

  const path = [join(root, "node_modules/.bin"), process.env.PATH]
    .filter(Boolean)
    .join(delimiter);

  const turbo = join(root, "node_modules/turbo/bin/turbo");

  const runTurbo = (args, options) =>
    run(process.execPath, [turbo, "run", ...args], {
      env: { PATH: path },
      ...options,
    });

  const workers = verificationWorkers(6);

  const flags = [
    `--concurrency=${workers}`,
    "--no-update-notifier",
    "--env-mode=strict",
  ];

  let filters = (packages ?? []).map((dir) => `--filter=...{./${dir}}`);
  let checks;
  let prerequisites;

  if (filters.length) {
    try {
      const graph = JSON.parse(
        runTurbo(
          ["typecheck", ...flags, ...filters, "--dry=json", disabledCache],
          { capture: true },
        ),
      );

      const tasks = graph.tasks?.filter(
        (task) =>
          task.task === "typecheck" &&
          task.command &&
          task.command !== "<NONEXISTENT>",
      );

      if (
        !tasks ||
        packages.some((dir) => !tasks.some((task) => task.directory === dir))
      ) {
        filters = [];
      } else {
        checks = tasks.map((task) => task.taskId);
        prerequisites = [
          ...new Set(
            tasks.flatMap((task) => {
              if (!Array.isArray(task.dependencies))
                throw new Error("Missing Turbo prerequisites.");

              return task.dependencies;
            }),
          ),
        ];

        if (
          [...checks, ...prerequisites].some(
            (id) =>
              !taskId.test(id) ||
              !graph.tasks.some((task) => task.taskId === id),
          )
        )
          throw new Error("Invalid Turbo task graph.");
      }
    } catch (error) {
      console.warn(
        "Cannot verify affected Turbo graph. Running full typecheck.",
        error.message,
      );
      filters = [];
      checks = undefined;
      prerequisites = undefined;
    }
  }

  const scoped = filters.length > 0;

  console.log(
    JSON.stringify({
      mode: scoped ? "scoped" : "full",
      changedFiles: files?.length ?? null,
      packages: scoped ? packages : undefined,
      checks,
      prerequisites,
      overlays,
      dryRun: Boolean(values["dry-run"]),
    }),
  );

  if (values["dry-run"]) return;

  let cache = null;
  let outcome = "failed";

  try {
    if (prerequisites?.length) {
      const summary = await runTurbo(
        [...prerequisites, ...flags, ...cacheArguments(root, run)],
        { summarize: true },
      );

      cache = prerequisiteCache(summary);
    } else if (scoped) {
      cache = { hits: 0, total: 0 };
    }

    runTurbo([
      "typecheck",
      ...flags,
      ...filters,
      ...(scoped ? ["--only"] : []),
      disabledCache,
    ]);

    if (overlays) {
      run("pnpm", ["run", "check:overlays"]);
      run("pnpm", ["run", "check:overlays:native"]);
    }

    outcome = "passed";
  } finally {
    record(resolveBuildQueueDir(root), root, {
      files,
      mode: scoped ? "scoped" : "full",
      packages: checks?.map((id) => id.split("#")[0]).sort() ?? null,
      overlays,
      workers,
      cache,
      outcome,
      end: Date.now(),
      elapsedMs: Math.round(performance.now() - start),
    });
  }
}

function selectionIdentity(base, root) {
  try {
    const snapshot = sourceSnapshot(root, base);

    return snapshot
      ? "typecheck:dev:" + fingerprint(root, base, snapshot)
      : null;
  } catch {
    // INVARIANT: Unknown scope requires the existing full verification fallback.
    return null;
  }
}

export function typecheckQueueArgs(args, root = realpathSync(defaultRoot)) {
  const values = parseTypecheckArgs(args);

  const scope =
    values["dry-run"] || values.help
      ? null
      : selectionIdentity(values.base, root);

  return [
    "--label",
    "typecheck:dev",
    "--dev-wait",
    "--task-class",
    "typecheck",
    ...(scope ? ["--supersede", scope] : ["--no-supersede"]),
    "--",
    process.execPath,
    fileURLToPath(import.meta.url),
    ...(scope ? ["--check-selection", scope] : []),
    ...args,
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);

    if (
      args[0] === "--queue" &&
      !args.some((arg) => arg === "--help" || arg === "-h")
    )
      await runBuildQueueCli(typecheckQueueArgs(args.slice(1)));
    else if (args[0] === "--check-selection") {
      const flags = args.slice(2);
      const { base } = parseTypecheckArgs(flags);

      if (selectionIdentity(base, realpathSync(defaultRoot)) !== args[1])
        throw new Error(
          "Typecheck inputs changed while waiting. Submit again.",
        );
      await typecheckDev(flags);
    } else await typecheckDev(args[0] === "--queue" ? args.slice(1) : args);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
