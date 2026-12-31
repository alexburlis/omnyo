#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  atomicWriteFile,
  resolveGitDirsSync,
  sha256Hex,
} from "./lib/build-cache.mjs";

const queued = new Set([
  "test",
  "test:dev",
  "test:full",
  "test:integration",
  "verify:change",
  "typecheck",
  "typecheck:dev",
  "build",
  "check:overlays",
  "check:overlays:native",
  "check:stability",
  "queue:run",
]);

function omnyo(args) {
  try {
    return JSON.parse(
      execFileSync("omnyo", args, {
        encoding: "utf8",
        timeout: 30_000,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  } catch {
    throw new Error("Cannot confirm omnyo " + args[0] + " " + args[1] + ".");
  }
}

export async function queueYield(
  [key, seconds, separator, ...command],
  { cwd = process.cwd(), env = process.env, run = omnyo } = {},
) {
  const thread = env.OMNYO_THREAD_ID?.trim();
  const git = resolveGitDirsSync(cwd);

  if (
    !thread ||
    !git ||
    env.OMNYO_AUTOMATION_ID ||
    env.OMNYO_BUILD_QUEUE_HELD ||
    env.OMNYO_BUILD_QUEUE_BYPASS === "1"
  )
    throw new Error("Run from an Omnyo chat outside an existing build ticket.");

  if (
    !key ||
    !/^[a-zA-Z0-9._-]{1,54}$/u.test(key) ||
    !/^[1-9]\d{0,6}$/u.test(seconds) ||
    Number(seconds) + 60 > 30 * 86400 ||
    separator !== "--" ||
    !(
      (command[0] === "pnpm" &&
        queued.has(command[1] === "run" ? command[2] : command[1])) ||
      (command[0] === "node" &&
        command[1] === "scripts/build-queue.mjs" &&
        command.includes("--"))
    )
  )
    throw new Error(
      "Usage: node scripts/queue-yield.mjs <job-key> <timeout-seconds> -- <queued command>.",
    );

  const status = run(["wait", "list", "--self", "--json"]);
  const capability = status.explicit;

  if (
    status.threadId !== thread ||
    !Array.isArray(status.waits) ||
    capability?.version !== 1 ||
    typeof capability.enabled !== "boolean" ||
    capability.current !== null
  )
    throw new Error(
      "Check existing waits and provider support before starting another build.",
    );

  const dir = join(git.gitDir, "omnyo-cache", "queue-yield");
  const receipt = join(dir, sha256Hex(JSON.stringify([thread, key])) + ".json");
  const input = sha256Hex(JSON.stringify([cwd, seconds, command]));
  const title = "Build " + key;
  let session;

  // INVARIANT: Claim before launch. A lost CLI response must never replay a command.
  await mkdir(dir, { recursive: true });

  const claimed = await writeFile(receipt, "", { flag: "wx" }).then(
    () => true,
    (error) => {
      if (error.code === "EEXIST") return false;
      throw error;
    },
  );

  if (claimed) {
    try {
      session = run([
        "terminal",
        "create",
        "--thread",
        thread,
        "--title",
        title,
        "--json",
        "--",
        "timeout",
        "-k",
        "30",
        seconds,
        "/bin/sh",
        "-c",
        'cd "$1" && export PATH="$2${PATH:+:$PATH}" && shift 2 && exec "$@"',
        "build",
        cwd,
        dirname(process.execPath),
        "env",
        "OMNYO_THREAD_ID=" + thread,
        ...command,
      ]);

      if (
        session.threadId !== thread ||
        !/^[A-Za-z0-9._-]{1,200}$/u.test(session.id ?? "") ||
        (capability.enabled &&
          (session.handle?.kind !== "terminal" ||
            session.handle.id !== session.id))
      )
        throw new Error("Invalid terminal response.");

      await atomicWriteFile(receipt, JSON.stringify({ input, id: session.id }));
    } catch {
      throw new Error(
        "Unconfirmed launch. Inspect the terminal named " +
          title +
          " in this chat. Do not restart.",
      );
    }
  } else {
    const saved = await readFile(receipt, "utf8");

    if (!saved)
      throw new Error(
        "Launch already attempted. Inspect the terminal named " +
          title +
          " before continuing.",
      );
    const prior = JSON.parse(saved);

    if (prior.input !== input)
      throw new Error("A different command already used this job key.");
    session = run(["terminal", "show", prior.id, "--json"]);

    if (session.id !== prior.id || session.threadId !== thread)
      throw new Error("Cannot verify the original build terminal.");
  }

  const { id, exitCode, closeReason } = session;
  const event = "terminal-exit:" + id;
  const existing = status.waits.find((wait) => wait.key === event);

  if (session.status === "exited" && !existing)
    return { action: "ready", terminalId: id, exitCode, closeReason };

  const resumeSeconds = Number(seconds) + 60;
  const deadline = session.createdAt + resumeSeconds * 1000;

  if (
    (session.status !== "running" && session.status !== "exited") ||
    !Number.isSafeInteger(deadline) ||
    deadline <= Date.now()
  )
    throw new Error(
      "Check terminal " +
        id +
        " before yielding. The build or deadline is uncertain.",
    );

  const nextStep =
    "Check the exit status and read omnyo terminal output " +
    id +
    ". Continue without replaying the build.";

  if (capability.enabled && existing)
    throw new Error(
      "Check the existing wait for " + event + " before yielding.",
    );

  if (capability.enabled)
    return {
      action: "yieldUntil",
      input: {
        handles: [{ kind: "terminal", id }],
        mode: "all",
        nextStep,
        deadline,
        requestKey: id,
      },
    };

  let wait = existing;

  if (!wait) {
    try {
      wait = run([
        "wait",
        "--self",
        "--event",
        event,
        "--for",
        title,
        "--resume",
        nextStep,
        "--by",
        resumeSeconds + "s",
        "--json",
      ]).wait;
    } catch {
      throw new Error(
        "Check omnyo wait list --self for " +
          event +
          ". Retry only the wait, never the command.",
      );
    }
  }

  if (
    !wait?.id ||
    wait.key !== event ||
    wait.status !== "live" ||
    wait.conditions?.length !== 1 ||
    wait.conditions[0].key !== "event:" + event ||
    !Number.isSafeInteger(wait.deadline) ||
    wait.deadline < deadline
  )
    throw new Error(
      "No confirmed live wait for " +
        event +
        ". Inspect the original terminal.",
    );

  return {
    action: "wait",
    terminalId: id,
    waitId: wait.id,
    deadline: wait.deadline,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await queueYield(process.argv.slice(2))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
