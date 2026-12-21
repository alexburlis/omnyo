import assert from "node:assert/strict";
import { test } from "node:test";
import { checks } from "./lib/release-checks.mjs";
import { runReleaseCheckWorker } from "./release-check-worker.mjs";

const sourceCommit = "a".repeat(40);

const nonce = "1".repeat(32);

const clean = "# branch.oid " + sourceCommit + "\n# branch.head (detached)";

const argv = [sourceCommit, "packages", nonce];

function fixture() {
  const commands = [];
  const tickets = [];
  let clock = 0;

  const worker = {
    platform: "darwin",
    env: { HOME: "/home", PATH: "/bin", UNRELATED: "discard" },
    now: () => clock,
    load: 1,
    cores: 8,
    probe: async (bin, [subcommand]) => {
      if (bin === "/usr/sbin/sysctl") return "1";

      if (bin !== "git") throw new Error("Unexpected probe");

      if (subcommand === "status") return clean;

      if (subcommand === "rev-parse")
        return process.cwd() + "\n/common/worktrees/release\n/common";
      throw new Error("Unexpected Git command");
    },
    queueStatus: async () => ({ owner: null, waiting: [] }),
    queue: async (options, run) => {
      tickets.push(options);

      return run({
        ticketId: "worker-ticket",
        reentrant: false,
        runCommand: async (command, args, settings) => {
          commands.push({ command, args, settings });
          clock += 17;

          return { code: 0, signal: null };
        },
      });
    },
  };

  return { worker, commands, tickets };
}

test("one normal ticket runs frozen install then only the assigned unsigned checks", async () => {
  for (const [group, indices] of [
    ["packages", [3, 2, 1]],
    ["tests", [0, 5, 6, 7]],
    ["all", [3, 2, 1, 0, 5, 6, 7]],
  ]) {
    const { worker, commands, tickets } = fixture();

    const result = await runReleaseCheckWorker(
      [sourceCommit, group, nonce],
      worker,
    );

    assert.deepEqual(result, {
      sourceCommit,
      group,
      nonce,
      status: "passed",
      timings: indices.map((index) => ({ index, ms: 17 })),
    });
    assert.equal(tickets.length, 1);
    const [ticket] = tickets;
    assert.equal(ticket.priority, "normal");
    assert.equal(ticket.supersedeScope, null);
    assert.equal(ticket.build, true);
    assert.ok(ticket.deadlineMs > 0 && ticket.deadlineMs < 40 * 60_000);
    assert.ok(ticket.timeoutMs > 0 && ticket.timeoutMs <= 5000);
    assert.deepEqual(
      commands.map(({ args }) => args),
      [
        ["install", "--frozen-lockfile", "--prefer-offline"],
        ...indices.map((index) => checks[index]),
      ],
    );

    for (const { command, settings } of commands) {
      assert.equal(command, "pnpm");
      assert.ok(
        settings.timeoutMs > 0 && settings.timeoutMs <= ticket.deadlineMs,
      );
      assert.equal(settings.stdio, "ignore");
      assert.equal(settings.env.OMNYO_BUILD_QUEUE_HELD, "worker-ticket");
      assert.equal(settings.env.UNRELATED, undefined);
      assert.equal(settings.env.TURBO_CACHE, "local:rw");
    }
  }
});

test("bad requests, platform or inherited queue overrides never take a ticket", async () => {
  const { worker, tickets } = fixture();

  for (const args of [
    [sourceCommit.slice(1), "tests", nonce],
    [sourceCommit, "constructor", nonce],
    [sourceCommit, "tests", "x".repeat(32)],
    [...argv, "--extra"],
  ])
    await assert.rejects(runReleaseCheckWorker(args, worker));

  await assert.rejects(
    runReleaseCheckWorker(argv, { ...worker, platform: "linux" }),
  );

  for (const key of ["HELD", "DIR", "BYPASS"]) {
    const env = { ["OMNYO_BUILD_QUEUE_" + key]: "1" };
    await assert.rejects(runReleaseCheckWorker(argv, { ...worker, env }));
  }

  assert.equal(tickets.length, 0);
});

test("busy requires a positive pre-launch signal, failed probes are errors", async () => {
  const { worker, commands } = fixture();

  const memory = (level) => async (bin, args) =>
    bin === "git" ? worker.probe(bin, args) : level;

  for (const [reason, overrides] of [
    ["queue", { queueStatus: async () => ({ owner: {}, waiting: [] }) }],
    ["queue", { queueStatus: async () => ({ owner: null, waiting: [{}] }) }],
    ["memory", { probe: memory("2") }],
    ["memory", { probe: memory("4") }],
    ["load", { load: 8 }],
    [
      "storage",
      {
        queue: async () => {
          throw Object.assign(new Error(), { code: "STORAGE_PRESSURE" });
        },
      },
    ],
  ]) {
    assert.deepEqual(
      await runReleaseCheckWorker(argv, { ...worker, ...overrides }),
      {
        sourceCommit,
        group: "packages",
        nonce,
        status: "busy",
        reason,
      },
    );
  }

  for (const overrides of [
    { load: NaN },
    { probe: memory("?") },
    {
      queue: async () => {
        throw new Error("probe failed");
      },
    },
  ])
    await assert.rejects(
      runReleaseCheckWorker(argv, { ...worker, ...overrides }),
    );

  assert.equal(commands.length, 0);
});

test("queue races only decline on confirmed contention", async () => {
  const { worker, commands } = fixture();
  let active = null;
  const queueStatus = async () => ({ owner: active, waiting: [] });

  const timeout = async () => {
    throw new Error(
      "Timed out after 5000ms waiting in Omnyo build queue for worker",
    );
  };

  await assert.rejects(
    runReleaseCheckWorker(argv, { ...worker, queueStatus, queue: timeout }),
  );

  const result = await runReleaseCheckWorker(argv, {
    ...worker,
    queueStatus,
    queue: () => {
      active = { ticketId: "foreign" };

      return timeout();
    },
  });

  assert.equal(result.status, "busy");
  assert.equal(result.reason, "queue");
  assert.equal(commands.length, 0);
});

test("the worktree must stay detached, clean and pinned through the last test", async () => {
  for (const status of [
    clean.replace(sourceCommit, "b".repeat(40)),
    clean.replace("(detached)", "main"),
    clean + "\n? untracked",
  ]) {
    for (const after of [false, true]) {
      const { worker, commands } = fixture();

      const probe = (bin, args) =>
        args[0] === "status" && (!after || commands.length === 4)
          ? status
          : worker.probe(bin, args);

      await assert.rejects(runReleaseCheckWorker(argv, { ...worker, probe }));
      assert.equal(commands.length, after ? 4 : 0);
    }
  }
});

test("install, command, timeout and cleanup failures never return passed or busy", async () => {
  for (const failure of [
    "install",
    "exit",
    "signal",
    "deadline",
    "pressure",
    "cleanup",
  ]) {
    const { worker, commands } = fixture();
    let elapsed = 0;

    const queue = (options, work) =>
      worker.queue(options, async (ticket) => {
        const result = await work({
          ...ticket,
          runCommand: async (...args) => {
            const success = await ticket.runCommand(...args);

            if (failure === "install") return { code: 1 };

            if (commands.length !== 2) return success;

            if (failure === "exit") return { code: 1 };

            if (failure === "signal") return { code: null, signal: "SIGTERM" };

            if (failure === "deadline") elapsed = options.deadlineMs;

            if (failure === "pressure")
              throw Object.assign(new Error(), { code: "STORAGE_PRESSURE" });

            return success;
          },
        });

        if (failure === "cleanup") throw new Error("unable to release ticket");

        return result;
      });

    await assert.rejects(
      runReleaseCheckWorker(argv, { ...worker, queue, now: () => elapsed }),
    );
    assert.equal(
      commands.length,
      failure === "install" ? 1 : failure === "cleanup" ? 4 : 2,
    );
  }
});
