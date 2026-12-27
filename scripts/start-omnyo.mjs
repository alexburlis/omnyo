import { withBuildQueue } from "./build-queue.mjs";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  stopProcessGroupLeaderFirst,
  supportsProcessGroups,
} from "../packages/process-utils/src/index.ts";

const scriptDir = dirname(fileURLToPath(import.meta.url));

const repoRoot = resolve(scriptDir, "..");

const requireFromRoot = createRequire(resolve(repoRoot, "package.json"));

const WORKTREE_RUNTIME_POLICY_ARG = "--worktree-runtime-policy";

const BUILD_TERMINATION_TIMEOUT_MS = 5_000;

const BUILD_KILL_GRACE_MS = 1_000;

function waitForProcess(child) {
  return new Promise((resolvePromise, rejectPromise) => {
    child.once("error", rejectPromise);
    child.once("exit", (code, signal) => {
      resolvePromise({ code, signal });
    });
  });
}

export async function runBuildProcess(request) {
  let child;
  let stopPromise;
  let requestedSignal;

  const stopChild = (signal) => {
    requestedSignal ??= signal;
    stopPromise ??= stopProcessGroupLeaderFirst({
      child,
      timeoutMs: BUILD_TERMINATION_TIMEOUT_MS,
      killGraceMs: BUILD_KILL_GRACE_MS,
    });
  };

  process.on("SIGINT", stopChild);
  process.on("SIGTERM", stopChild);

  try {
    child = spawn(request.command, request.args, {
      cwd: request.cwd,
      detached: supportsProcessGroups(),
      env: request.env,
      stdio: "inherit",
    });
    const result = await waitForProcess(child);
    const stopped = await stopPromise;

    if (stopped?.treeTermination === "unverified")
      throw new Error("Could not verify build process cleanup");

    return requestedSignal ? { code: null, signal: requestedSignal } : result;
  } finally {
    process.off("SIGINT", stopChild);
    process.off("SIGTERM", stopChild);
  }
}

async function buildRuntimeArtifacts() {
  const turboEntrypoint = requireFromRoot.resolve("turbo/bin/turbo");

  const result = await runBuildProcess({
    args: [
      turboEntrypoint,
      "run",
      "build",
      "--filter=@omnyo/bundled-plugins",
      "--filter=@omnyo/plugin-sdk",
      "--filter=@omnyo/app",
      "--filter=@omnyo/server",
      "--filter=@omnyo/host-daemon",
      "--concurrency=4",
      "--output-logs=none",
      "--log-prefix=none",
      "--summarize=false",
      "--no-update-notifier",
    ],
    command: process.execPath,
    cwd: repoRoot,
    env: process.env,
  });

  checkResult("Runtime build", result);
}

function checkResult(label, { code, signal }) {
  if (signal !== null) throw new Error(label + " stopped by " + signal);

  if (code !== 0)
    throw new Error(label + " failed with exit code " + (code ?? 1));
}

export async function runNativeModulePreflight({
  checkOnly = false,
  cwd = repoRoot,
  env = process.env,
  nodePath = process.execPath,
  scriptPath = resolve(repoRoot, "scripts/ensure-native-modules.mjs"),
} = {}) {
  const result = await runBuildProcess({
    args: [scriptPath, ...(checkOnly ? ["--check"] : [])],
    command: nodePath,
    cwd,
    env,
  });

  checkResult("Native module preflight", result);
}

export function parseStartOmnyoArgs(args) {
  if (args[0] !== WORKTREE_RUNTIME_POLICY_ARG) {
    return { cliArgs: args, useWorktreeRuntimePolicy: false };
  }

  return {
    cliArgs: args.slice(1),
    useWorktreeRuntimePolicy: true,
  };
}

export async function prepareRuntime() {
  await withBuildQueue(
    { label: "source-runtime", cwd: repoRoot, build: true },
    async () => {
      await runNativeModulePreflight();
      await buildRuntimeArtifacts();
    },
  );
}

export async function main(args = process.argv.slice(2)) {
  const dryRun = args.includes("--dryrun");

  const parsedArgs = parseStartOmnyoArgs(
    args.filter((arg) => arg !== "--dryrun"),
  );

  await prepareRuntime();

  if (
    parsedArgs.cliArgs.includes("--help") ||
    parsedArgs.cliArgs.includes("-h")
  ) {
    process.stdout.write(
      "Source startup: --dryrun prepares artifacts and prints resolved paths/ports without starting services. It writes build outputs and may repair native modules.\n\n",
    );
  }

  const {
    resolveWorktreeRuntimePolicy,
    runApp: runOmnyoApp,
    runSourceAppUpdateShim,
    shouldRunSourceAppUpdateShim,
  } = await import("../packages/omnyo-app/src/launcher.ts");

  const worktreePolicy = parsedArgs.useWorktreeRuntimePolicy
    ? resolveWorktreeRuntimePolicy({
        env: process.env,
        homeDir: homedir(),
      })
    : null;

  if (
    dryRun ||
    worktreePolicy !== null ||
    !shouldRunSourceAppUpdateShim(parsedArgs.cliArgs)
  ) {
    await runOmnyoApp(parsedArgs.cliArgs, {
      dryRun,
      beforeServerStart: () => runNativeModulePreflight({ checkOnly: true }),
      worktreePolicy,
    });

    return;
  }

  process.exitCode = await runSourceAppUpdateShim({
    cliArgs: parsedArgs.cliArgs,
    launcherArgs: [
      "--conditions=source",
      "--import",
      "tsx",
      resolve(scriptDir, "start-omnyo-launcher.mjs"),
      ...parsedArgs.cliArgs,
    ],
    prepareRuntime,
    repoRoot,
  });
}

const isMainModule =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  await main();
}
