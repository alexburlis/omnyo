import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";
import { RELEASES_REPOSITORY } from "../../packages/config/src/public-mac-release.mjs";
import { withBuildQueue } from "../build-queue.mjs";
import { runQueueCommand } from "./queue-command.mjs";
import { writeAtomicRecord } from "./release-record.mjs";
import { planReleaseChannels } from "../release-channel-plan.mjs";
import {
  DESKTOP_LOCKSTEP_CHANNEL_IDS,
  MOBILE_LOCKSTEP_CHANNEL_IDS,
} from "./release-version-parity.mjs";

export const repo = RELEASES_REPOSITORY;

export const origin = "https://github.com/" + repo + ".git";

export const sha = /^[a-f0-9]{40}$/u;

export const root = resolve(import.meta.dirname, "../..");

const execute = promisify(execFile);

export async function run(
  cwd,
  command,
  args,
  timeout = 30_000,
  env = process.env,
) {
  const { stdout } = await execute(command, args, {
    cwd,
    env,
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  });

  return stdout.trim();
}

export async function runManaged(
  cwd,
  command,
  args,
  timeout = 30_000,
  env = process.env,
  { group } = {},
) {
  let result;

  try {
    const executeCommand = (inheritedGroup) =>
      runQueueCommand(command, args, {
        cwd,
        env,
        stdio: "pipe",
        timeoutMs: timeout,
        group: inheritedGroup,
      });

    result =
      group === undefined && env?.OMNYO_BUILD_QUEUE_HELD?.trim()
        ? await withBuildQueue(
            { label: "release-managed", cwd },
            (_ticket, _signal, inherited) => executeCommand(inherited),
          )
        : await executeCommand(group);
  } catch (error) {
    if (!error.cmd) {
      error.cmd = [command, ...args].join(" ");
    }

    throw error;
  }

  if (result.signal || result.code !== 0) {
    const error = new Error(
      `Command failed (${result.signal || "exit " + result.code}): ${command}`,
    );

    error.cmd = [command, ...args].join(" ");
    error.code = result.code;
    error.signal = result.signal;
    error.stdout = result.stdout;
    error.stderr = result.stderr;
    throw error;
  }

  return result.stdout.trim();
}

export const gitAt =
  (cwd) =>
  (...args) =>
    run(cwd, "git", args);

export function digest(data) {
  return createHash("sha256")
    .update(
      JSON.stringify(data, (_, value) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, value[key]]),
            )
          : value,
      ),
    )
    .digest("hex");
}

export async function privateDirectory(path, create = false) {
  if (
    !isAbsolute(path) ||
    path !== resolve(path) ||
    path === root ||
    path.startsWith(root + "/")
  )
    throw new Error(
      "Use an absolute private release directory outside the checkout",
    );

  if (create) await mkdir(path, { mode: 0o700, recursive: true });
  const stat = await lstat(path);

  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid() ||
    (stat.mode & 0o077) !== 0 ||
    (await realpath(path)) !== path
  )
    throw new Error("Expected a direct owner-only release directory");
}

export async function readJson(path) {
  if ((await realpath(path)) !== path || !(await lstat(path)).isFile())
    throw new Error("Expected a direct evidence file");

  return JSON.parse(await readFile(path, "utf8"));
}

export async function writeJson(path, data, immutable = false) {
  try {
    await writeAtomicRecord(path, JSON.stringify(data, null, 2) + "\n", {
      exclusive: immutable,
    });
  } catch (error) {
    if (
      !immutable ||
      error.code !== "EEXIST" ||
      digest(await readJson(path)) !== digest(data)
    )
      throw error;
  }
}

export async function reviewedPlan(cwd, commit, platforms, destinations) {
  const git = gitAt(cwd);
  const includes = (id) => !destinations || destinations.includes(id);

  if (includes("omnyo-landing") || includes("omnyo-demo"))
    await git("fetch", "origin", "landing-release", "demo-release");

  const plan = await planReleaseChannels({
    sourceDirectory: cwd,
    platforms,
    relayBase: includes("omnyo-relay") ? undefined : commit,
    publicMacBase:
      includes("public-mac") || includes("public-hot") ? undefined : commit,
    head: commit,
  });

  const required = [
    ...DESKTOP_LOCKSTEP_CHANNEL_IDS,
    ...MOBILE_LOCKSTEP_CHANNEL_IDS,
    "public-hot",
    "omnyo-landing",
    "omnyo-demo",
    "omnyo-relay",
  ];

  if (
    plan.candidate !== commit ||
    !/^\d+\.\d+\.\d+$/u.test(plan.version) ||
    plan.channels.some(
      (c) => !required.includes(c.id) && c.status !== "opt-in-excluded",
    )
  )
    throw new Error("Unexpected release plan");

  const channels = required.map((id) => {
    const row = plan.channels.find((c) => c.id === id);

    if (!includes(id)) return { id, status: "deferred" };

    if (row?.status === "deferred" && row.optInOnly)
      return { id, status: "deferred" };

    if (
      !row ||
      !["required", "skip"].includes(row.status) ||
      row.candidate !== commit ||
      (id !== "public-hot" && !sha.test(row.baseline)) ||
      (id.startsWith("public-") && id !== "public-hot" && !row.liveVersion) ||
      (id === "internal-testflight-ios" && !row.liveVersion)
    )
      throw new Error("Unresolved release baseline for " + id);

    const {
      candidate: _candidate,
      command: _command,
      reason: _reason,
      name: _name,
      ...decision
    } = row;

    return decision;
  });

  return { version: plan.version, channels };
}
