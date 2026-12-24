#!/usr/bin/env node
import { execFile } from "node:child_process";
import { availableParallelism, loadavg } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { checkMemoryPressure } from "../packages/environment-provider-host/src/storage-pressure.mjs";
import {
  readBuildQueueStatus,
  resolveElectronCacheDir,
  withBuildQueue,
} from "./build-queue.mjs";
import { checks, workerChecks, workerMinutes } from "./lib/release-checks.mjs";

const root = resolve(fileURLToPath(new URL("../", import.meta.url)));

const execute = promisify(execFile);

async function readProbe(command, args) {
  const { stdout } = await execute(command, args, {
    cwd: root,
    timeout: 10_000,
    maxBuffer: 64 * 1024,
  });

  return stdout.trimEnd();
}

async function assertSource(probe, sourceCommit) {
  const [directories, status] = await Promise.all([
    probe("git", [
      "rev-parse",
      "--show-toplevel",
      "--path-format=absolute",
      "--absolute-git-dir",
      "--git-common-dir",
    ]),
    probe("git", [
      "status",
      "--porcelain=v2",
      "--branch",
      "--untracked-files=normal",
      "--ignore-submodules=none",
    ]),
  ]);

  const [checkout, gitDir, common] = directories.split("\n");

  if (
    checkout !== root ||
    !gitDir ||
    !common ||
    gitDir === common ||
    status !== "# branch.oid " + sourceCommit + "\n# branch.head (detached)"
  )
    throw new Error(
      "Expected a clean detached worktree at the requested commit.",
    );
}

async function busyReason(queueStatus, probe) {
  const [status, pressure] = await Promise.all([
    queueStatus({ cwd: root }),
    probe("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]),
  ]);

  if (status.owner || status.waiting.length) return "queue";

  try {
    checkMemoryPressure(pressure);
  } catch (error) {
    if (error.code === "MEMORY_PRESSURE") return "memory";
    throw error;
  }

  return null;
}

class WorkerFailure extends Error {}

export async function runReleaseCheckWorker(
  argv,
  {
    platform = process.platform,
    env = process.env,
    now = Date.now,
    load = loadavg()[0],
    cores = availableParallelism(),
    probe = readProbe,
    queueStatus = readBuildQueueStatus,
    queue = withBuildQueue,
  } = {},
) {
  const [sourceCommit, group, nonce] = argv;

  if (
    argv.length !== 3 ||
    !/^[0-9a-f]{40}$/u.test(sourceCommit) ||
    !/^[0-9a-f]{32}$/u.test(nonce)
  )
    throw new WorkerFailure("Invalid release worker request.");
  const indices = workerChecks(group);

  if (
    platform !== "darwin" ||
    process.cwd() !== root ||
    ["DIR", "HELD", "BYPASS"].some(
      (key) => env["OMNYO_BUILD_QUEUE_" + key] !== undefined,
    )
  )
    throw new WorkerFailure("Invalid release worker environment.");

  const identity = { sourceCommit, group, nonce };
  const busy = (reason) => ({ ...identity, status: "busy", reason });
  const deadlineMs = now() + workerMinutes * 60_000;
  let stage = "source validation";

  try {
    await assertSource(probe, sourceCommit);
    stage = "admission";
    const reason = await busyReason(queueStatus, probe);

    if (reason) return busy(reason);

    if (
      !Number.isFinite(load) ||
      load < 0 ||
      !Number.isSafeInteger(cores) ||
      cores < 1
    )
      throw new Error("Unavailable CPU load.");

    if (load >= cores / 2) return busy("load");

    const timings = await queue(
      {
        cwd: root,
        label: "release-worker:" + group,
        taskClass: "verification",
        priority: "normal",
        supersedeScope: null,
        build: true,
        timeoutMs: 5000,
        deadlineMs,
      },
      async ({ ticketId, reentrant, runCommand }) => {
        stage = "source validation";

        if (!ticketId || reentrant)
          throw new Error("Expected a fresh queue ticket.");
        await assertSource(probe, sourceCommit);

        const childEnv = {
          HOME: env.HOME,
          PATH: env.PATH,
          USER: env.USER,
          TMPDIR: env.TMPDIR,
          LANG: env.LANG,
          CI: "true",
          GIT_TERMINAL_PROMPT: "0",
          ELECTRON_CACHE: resolveElectronCacheDir(root),
          OMNYO_BUILD_QUEUE_HELD: ticketId,
          TURBO_CACHE: "local:rw",
          TURBO_TELEMETRY_DISABLED: "1",
        };

        async function pnpm(args, limitMs) {
          const timeoutMs = Math.min(limitMs, deadlineMs - now() - 1000);

          if (timeoutMs <= 0) throw new Error("Worker deadline exceeded.");

          const { code, signal } = await runCommand("pnpm", args, {
            env: childEnv,
            stdio: "ignore",
            timeoutMs,
          });

          if (code !== 0 || signal) throw new Error("Command failed.");
        }

        stage = "frozen install";
        await pnpm(
          ["install", "--frozen-lockfile", "--prefer-offline"],
          15 * 60_000,
        );
        const completed = [];

        for (const index of indices) {
          stage = "check " + index;
          const start = now();
          await pnpm(checks[index], 30 * 60_000);
          completed.push({ index, ms: now() - start });
        }

        stage = "final source validation";
        await assertSource(probe, sourceCommit);
        stage = "queue cleanup";

        return completed;
      },
    );

    if (now() >= deadlineMs) throw new Error("Worker deadline exceeded.");

    return { ...identity, status: "passed", timings };
  } catch (error) {
    if (stage === "admission") {
      if (error.code === "MEMORY_PRESSURE") return busy("memory");

      if (
        error.code === "STORAGE_PRESSURE" ||
        /^Storage admission needs \d+ bytes but only \d+ bytes are available\./u.test(
          error.message,
        )
      )
        return busy("storage");

      if (
        /^Timed out after \d+ms waiting in Omnyo build queue /u.test(
          error.message,
        )
      ) {
        const reason = await busyReason(queueStatus, probe);

        if (reason) return busy(reason);
      }
    }

    throw new WorkerFailure("Release worker failed during " + stage + ".", {
      cause: error,
    });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const result = await runReleaseCheckWorker(process.argv.slice(2));
    process.stdout.write("OMNYO_CHECK_RESULT=" + JSON.stringify(result) + "\n");
  } catch (error) {
    process.stderr.write(
      (error instanceof WorkerFailure
        ? error.message
        : "Invalid release worker request.") + "\n",
    );
    process.exitCode = 1;
  }
}
