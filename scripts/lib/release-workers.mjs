import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { RELEASES_REPOSITORY } from "../../packages/config/src/public-mac-release.mjs";
import {
  workerChecks,
  workerGroups,
  workerMinutes,
} from "./release-checks.mjs";
import { writeAtomicRecord } from "./release-record.mjs";

const configPath = join(
  homedir(),
  "Library/Application Support/omnyo-private-releases/release-workers.json",
);

const execute = promisify(execFile);

const terminalMinutes = workerMinutes + 3;

export const MAC_PREPARE_STAGE_MINUTES = Object.freeze({
  runtime: 30,
  hostSigning: 2,
  desktop: 45,
  submit: 15,
  appleWait: 31,
  localChecksOverflow: 15,
  stapleRepackage: 40,
  extract: 15,
  finalizeVerify: 10,
  queueBuffer: 27,
});

export const DEFAULT_MAC_PREPARE_LOCAL_MINUTES = Object.values(
  MAC_PREPARE_STAGE_MINUTES,
).reduce((sum, minutes) => sum + minutes, 0);

export function macPrepareTimeoutMs(localMinutes, path = configPath) {
  const extraMinutes = existsSync(path) ? terminalMinutes + 4 : 0;

  return (localMinutes + extraMinutes) * 60_000;
}

async function cli(args, timeout = 30_000) {
  try {
    const { stdout } = await execute("omnyo", args, {
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });

    return JSON.parse(stdout);
  } catch (error) {
    const refusal =
      error.stdout?.trim().startsWith("{") && JSON.parse(error.stdout);

    if (
      args[1] === "create" &&
      [
        "cross_host_access_forbidden",
        "machine_access_denied",
        "machine_access_required",
        "machine_access_unavailable",
        "machine_access_changed",
      ].includes(refusal?.error?.code)
    )
      return { status: "forbidden" };
    throw new Error("Omnyo " + args.slice(0, 2).join(" ") + " failed");
  }
}

async function privateRecord(path) {
  const stat = await lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;

    return null;
  });

  if (!stat) return null;

  if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw new Error("Expected an owner-only file at " + path);
  const data = JSON.parse(await readFile(path, "utf8"));

  if (!data || typeof data !== "object")
    throw new Error("Invalid release worker file " + path);

  return data;
}

const available = (m) =>
  m.status === "connected" &&
  m.availability === "available" &&
  m.executionEnabled === true;

async function readyEnvironments(projectId, call) {
  const rows = [];
  const limit = 200;
  const deadline = Date.now() + 30_000;

  for (;;) {
    const remaining = deadline - Date.now();

    if (remaining <= 0) throw new Error("Environment discovery timed out");

    const page = await call(
      [
        "environment",
        "list",
        "--project",
        projectId,
        "--status",
        "ready",
        "--limit",
        String(limit),
        "--offset",
        String(rows.length),
        "--json",
      ],
      remaining,
    );

    rows.push(...page);

    if (page.length < limit) return rows;
  }
}

export async function discoverWorkers(config, call) {
  const { projectId, releaseHostId, workerHostIds } = config;

  if (
    !/^proj_[\w-]+$/u.test(projectId) ||
    !Array.isArray(workerHostIds) ||
    ![releaseHostId, ...workerHostIds].every((id) =>
      /^host_[\w-]+$/u.test(id),
    ) ||
    new Set([releaseHostId, ...workerHostIds]).size !== workerHostIds.length + 1
  )
    throw new Error("Invalid release worker configuration");

  const [context, machines, project, environments] = await Promise.all([
    call(["status", "--json"]),
    call(["machine", "list", "--json"]),
    call(["project", "show", projectId, "--json"]),
    readyEnvironments(projectId, call),
  ]);

  if (
    context.project?.id !== projectId ||
    context.thread?.environment?.hostId !== releaseHostId ||
    project.id !== projectId ||
    !machines.some((m) => m.id === releaseHostId && available(m))
  )
    return [];
  const targets = [];

  for (const hostId of workerHostIds) {
    const sources = project.sources.filter(
      (s) => s.hostId === hostId && s.projectId === projectId,
    );

    if (
      sources.length !== 1 ||
      !machines.some(
        (m) => m.id === hostId && available(m) && m.type === "persistent",
      )
    )
      continue;

    const matches = environments.filter(
      (e) =>
        e.hostId === hostId &&
        e.projectId === projectId &&
        e.status === "ready" &&
        e.isGitRepo &&
        !e.isWorktree &&
        e.path === sources[0].path &&
        isAbsolute(e.path) &&
        e.path.startsWith("/Users/"),
    );

    if (matches.length === 1) targets.push({ hostId, path: matches[0].path });
  }

  return targets.slice(0, 2);
}

const bootstrap = `set -eu
umask 077
source_path=$1
origin=$2
commit=$3
group=$4
nonce=$5
test "$(uname -s)" = Darwin
test "$(pwd -P)" = "$source_path"
test "$(git rev-parse --show-toplevel)" = "$source_path"
test "$(git -c http.lowSpeedLimit=1024 -c http.lowSpeedTime=45 ls-remote --exit-code "$origin" refs/heads/main)" = "$(printf '%s\\trefs/heads/main' "$commit")"
if ! git cat-file -e "$commit^{commit}" 2>/dev/null; then
  git -c http.lowSpeedLimit=1024 -c http.lowSpeedTime=45 fetch --quiet --no-tags --no-write-fetch-head "$origin" "$commit"
fi
worktree="$HOME/worktrees/omnyo/$nonce--release-checks"
test ! -e "$worktree"
git worktree add --quiet --detach "$worktree" "$commit"
cleanup() {
  git worktree remove "$worktree" && test ! -e "$worktree"
}
trap 'cleanup || exit 1' EXIT
result=$(cd "$worktree" && node scripts/release-check-worker.mjs "$commit" "$group" "$nonce")
trap - EXIT
cleanup || exit 1
printf '%s\\n' "$result"`;

export function workerCommand({ path, sourceCommit, group, nonce }) {
  return [
    "/bin/sh",
    "-c",
    'exec /usr/bin/env -i HOME="$HOME" PATH="/opt/homebrew/opt/node@22/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH" GIT_TERMINAL_PROMPT=0 CI=1 /bin/sh "$@"',
    "omnyo-release",
    "-c",
    bootstrap,
    "omnyo-checks",
    path,
    "https://github.com/" + RELEASES_REPOSITORY + ".git",
    sourceCommit,
    group,
    nonce,
  ];
}

function verifyResult(job, result) {
  if (
    result?.sourceCommit !== job.sourceCommit ||
    result.nonce !== job.nonce ||
    result.group !== job.group
  )
    throw new Error("Worker result does not match release");

  if (
    result.status === "busy" &&
    ["load", "memory", "storage", "queue"].includes(result.reason)
  )
    return result;
  const expected = workerChecks(job.group);

  if (
    result.status !== "passed" ||
    !Array.isArray(result.timings) ||
    result.timings.length !== expected.length ||
    !result.timings.every(
      (t, i) =>
        t.index === expected[i] && Number.isSafeInteger(t.ms) && t.ms >= 0,
    )
  )
    throw new Error("Incomplete release worker checks");

  return result;
}

async function readResult(job, call) {
  const id = job.terminalId;

  const exit = await call(
    [
      "terminal",
      "wait",
      id,
      "--exit",
      "--timeout",
      terminalMinutes + "m",
      "--poll-interval",
      "2s",
      "--json",
    ],
    (terminalMinutes + 1) * 60_000,
  );

  if (exit.terminalId !== id || exit.matched !== "exit")
    throw new Error("Unknown worker exit " + id);

  if (Number.isInteger(exit.exitCode) && exit.exitCode !== 0)
    return { status: "failed" };
  const output = await call(["terminal", "output", id, "--json"]);

  if (
    exit.exitCode !== 0 ||
    output.status !== "exited" ||
    output.exitCode !== 0 ||
    output.truncated
  )
    throw new Error("Unverified terminal output " + id);

  const text = Buffer.concat(
    output.chunks.map((c) => Buffer.from(c.dataBase64, "base64")),
  ).toString("utf8");

  const lines = text
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("OMNYO_CHECK_RESULT="));

  if (lines.length !== 1)
    throw new Error("Missing or duplicate worker result " + id);

  return verifyResult(
    job,
    JSON.parse(lines[0].slice("OMNYO_CHECK_RESULT=".length)),
  );
}

async function dispatch(ctx, target) {
  const { directory, sourceCommit, call, log } = ctx;
  const { hostId, group, path } = target;
  const file = join(directory, "worker-" + group + ".json");

  const save = (job, exclusive = false) =>
    writeAtomicRecord(file, JSON.stringify(job) + "\n", { exclusive });

  let job = await privateRecord(file);

  if (!job) {
    if (target.resuming) {
      const current = await discoverWorkers(
        await privateRecord(ctx.configPath ?? configPath),
        call,
      );

      if (!current.some((t) => t.hostId === hostId && t.path === path)) {
        log("Worker no longer available. Running " + group + " locally.");

        return false;
      }
    }

    job = {
      ...target,
      sourceCommit,
      nonce: randomBytes(16).toString("hex"),
      phase: "dispatching",
    };
    await save(job, true);

    const session = await call(
      [
        "terminal",
        "create",
        "--machine",
        hostId,
        "--cwd",
        path,
        "--title",
        "Omnyo unsigned checks " + job.nonce,
        "--json",
        "--",
        ...workerCommand(job),
      ],
      150_000,
    );

    if (session.status === "forbidden") {
      job = { ...job, phase: "declined" };
    } else {
      if (
        !session.id ||
        session.hostId !== hostId ||
        session.initialCwd !== path
      )
        throw new Error("Unconfirmed worker terminal. Inspect " + file);
      job = { ...job, phase: "running", terminalId: session.id };
    }

    await save(job);
  }

  if (
    job.sourceCommit !== sourceCommit ||
    job.group !== group ||
    job.hostId !== hostId ||
    job.path !== path ||
    !/^[a-f0-9]{32}$/u.test(job.nonce)
  )
    throw new Error("Mismatched release worker record " + file);

  if (job.phase === "declined") {
    log(
      "Command access denied for " +
        hostId +
        ". Running " +
        group +
        " locally.",
    );

    return false;
  }

  if (job.phase === "running" && job.terminalId) {
    log(
      "Waiting for " + group + " checks on " + hostId + " in " + job.terminalId,
    );
    const result = await readResult(job, call);

    if (result.status === "failed") {
      await rename(file, file + "." + job.nonce + ".failed");
      throw new Error(
        "Release checks failed on " + hostId + " in " + job.terminalId,
      );
    }

    job = { ...job, phase: "finished", result };
    await save(job);
  }

  if (job.phase !== "finished")
    throw new Error("Unresolved worker dispatch. Inspect " + file);
  const result = verifyResult(job, job.result);

  if (result.status === "busy") {
    log(
      "Worker " +
        hostId +
        " declined (" +
        result.reason +
        "). Running " +
        group +
        " locally.",
    );

    return false;
  }

  for (const entry of result.timings) ctx.recordWorker(entry, hostId);
  log("Verified " + group + " checks on " + hostId);

  return true;
}

async function assignments(ctx) {
  const { directory, sourceCommit, call, log } = ctx;
  const file = join(directory, "worker-plan.json");
  const prior = await privateRecord(file);
  const config = await privateRecord(ctx.configPath ?? configPath);

  if (prior) {
    if (
      prior.sourceCommit !== sourceCommit ||
      !Array.isArray(prior.targets) ||
      prior.projectId !== config?.projectId ||
      prior.releaseHostId !== config?.releaseHostId ||
      new Set(prior.targets.map((t) => t.hostId)).size !==
        prior.targets.length ||
      !prior.targets.every((t) => config?.workerHostIds.includes(t.hostId))
    )
      throw new Error("Release worker plan changed. Inspect " + file);

    return prior.targets.map((target) => ({ ...target, resuming: true }));
  }

  if (!config) return [];
  let workers;

  try {
    workers = await discoverWorkers(config, call);
  } catch (error) {
    log(
      "Worker discovery unavailable (" +
        error.message +
        "). Running checks locally.",
    );

    return [];
  }

  if (!workers.length) {
    log("No eligible Mac worker. Running checks locally.");

    return [];
  }

  const targets = workers.map((worker, i) => ({
    ...worker,
    group: workers.length === 1 ? "all" : Object.keys(workerGroups)[i],
  }));

  await writeAtomicRecord(
    file,
    JSON.stringify({
      sourceCommit,
      targets,
      projectId: config.projectId,
      releaseHostId: config.releaseHostId,
    }) + "\n",
    { exclusive: true },
  );

  return targets;
}

async function settle(work) {
  const results = await Promise.allSettled(work);

  const failures = results
    .filter((r) => r.status === "rejected")
    .map((r) => r.reason);

  if (failures.length)
    throw new AggregateError(
      failures,
      failures.map((e) => e.message).join("; "),
    );
}

export async function runReleaseChecks(options) {
  const ctx = { call: cli, ...options };

  const runLane = async (indices) => {
    for (const index of indices) await ctx.runOne(index);
  };

  const unsigned = async () => {
    const targets = await assignments(ctx);
    const runLocal = () => settle(Object.values(workerGroups).map(runLane));

    if (!targets.length) return runLocal();
    const groups = targets.length === 1 ? ["all"] : Object.keys(workerGroups);

    if (
      targets.length !== groups.length ||
      !targets.every((t, i) => t.group === groups[i])
    )
      throw new Error("Invalid release worker assignments");
    await settle(
      targets.map(async (target) => {
        if (await dispatch(ctx, target)) return;

        if (target.group === "all") await runLocal();
        else await runLane(workerChecks(target.group));
      }),
    );
  };

  await settle([runLane([4]), unsigned()]);
}
