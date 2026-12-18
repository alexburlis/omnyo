import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { resolveGitCommonCacheDir, sha256Hex } from "./lib/build-cache.mjs";

const defaultRoot = fileURLToPath(new URL("../", import.meta.url));

const usage = `Usage: pnpm typecheck:dev [--base REF] [--dry-run]
Local development typecheck of changed packages and their dependents.
Compares with the merge base of HEAD and REF (default origin/main), including
staged, unstaged and unignored new files. Unknown coverage runs the full check.
Runs both overlay checks for possible overlay changes. Run selected behavior
tests separately with pnpm test:dev. Use pnpm typecheck for broad verification.
Keep the queue ticket while waiting. The default admission deadline is 30 minutes.
--dry-run reports scope without running generators, checks or tests.`;

const workspaceSource =
  /^((?:apps|packages|plugins|standalone-plugins|tests|examples\/plugins)\/[\w.-]+)\/src\/.+\.[cm]?tsx?$/u;

const sharedInputs =
  /^packages\/(?:db|plugin-registry|plugin-sdk|shared-ui|tsconfig)\/|\/(?:generated|schema|schemas)\/|\.d\.[cm]?ts$/u;

const overlayInputs =
  /^(?:DESIGN\.md$|apps\/(?:app|desktop|mobile|web)\/|packages\/(?:plugin-registry|shared-ui)\/|(?:scripts|apps)\/.*overlay)|\/(?:components|ui)\/|\/app\.[cm]?[jt]s$|\.(?:[cm]?[jt]sx|s?css|html?|swift|kt|java|astro|vue|svelte)$/u;

const taskId = /^(?:(?:@[\w.-]+\/)?[\w.-]+|\/\/)#[\w:.-]+$/u;

const disabledCache = "--cache=local:,remote:";

const splitPaths = (output) => output.split("\0").filter(Boolean);

function makeRunner(root) {
  return (program, args, { capture = false, allowed = [0] } = {}) => {
    const child = spawnSync(program, args, {
      cwd: root,
      env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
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

  return [...new Set(splitPaths(tracked + untracked))].sort();
}

function selectedPackages(files, root, run) {
  if (!files.length) return null;

  const packages = new Set();

  for (const file of files) {
    const owner = workspaceSource.exec(file)?.[1];

    if (!owner || sharedInputs.test(file)) return null;

    try {
      if (realpathSync(join(root, file)) !== join(root, file)) return null;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }

    packages.add(owner);
  }

  for (const owner of packages) {
    // INVARIANT: Relative imports and generator inputs can bypass the package graph.
    const prefixes = [
      `../${basename(owner)}`,
      `../${owner}`,
      `$TURBO_ROOT$/${owner}`,
    ];

    const patterns = prefixes.flatMap((prefix) =>
      ["/", '"', "'"].flatMap((suffix) => ["-e", prefix + suffix]),
    );

    const mentions = run(
      "git",
      [
        "grep",
        "-l",
        "-z",
        "-F",
        ...patterns,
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

    if (splitPaths(mentions).some((file) => !file.startsWith(owner + "/")))
      return null;
  }

  return [...packages];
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

export function typecheckDev(args, root = defaultRoot, run = makeRunner(root)) {
  const { values } = parseArgs({
    args,
    options: {
      base: { type: "string", default: "origin/main" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    console.log(usage);

    return;
  }

  root = realpathSync(root);
  let files;
  let packages;

  try {
    files = changedFiles(values.base, run);
    packages = selectedPackages(files, root, run);
  } catch (error) {
    console.warn(`Cannot determine affected packages. ${error.message}`);
  }

  const turbo = ["exec", "turbo", "run"];

  const flags = [
    "--concurrency=6",
    "--no-update-notifier",
    "--env-mode=strict",
  ];

  let filters = (packages ?? []).map((dir) => `--filter=...{./${dir}}`);
  let checks;
  let prerequisites;

  if (filters.length) {
    const graph = JSON.parse(
      run(
        "pnpm",
        [
          ...turbo,
          "typecheck",
          ...flags,
          ...filters,
          "--dry=json",
          disabledCache,
        ],
        {
          capture: true,
        },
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
            !taskId.test(id) || !graph.tasks.some((task) => task.taskId === id),
        )
      )
        throw new Error("Invalid Turbo task graph.");
    }
  }

  const scoped = filters.length > 0;
  const overlays = !files || files.some((file) => overlayInputs.test(file));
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

  if (prerequisites?.length)
    run("pnpm", [
      ...turbo,
      ...prerequisites,
      ...flags,
      ...cacheArguments(root, run),
    ]);

  run("pnpm", [
    ...turbo,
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
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    typecheckDev(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
