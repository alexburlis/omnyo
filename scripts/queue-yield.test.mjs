import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { queueYield } from "./queue-yield.mjs";

const args = [
  "checks",
  "600",
  "--",
  "pnpm",
  "test",
  "--",
  "scripts/example.test.mjs",
];

function fixture(t, enabled = true) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "queue lane ")));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  mkdirSync(join(cwd, ".git"));

  const threadId = "thr_build";
  const id = "term_build";
  const session = { threadId, id, status: "running", createdAt: Date.now() };
  const key = "terminal-exit:" + id;

  const wait = {
    key,
    id: "w_build",
    status: "live",
    deadline: session.createdAt + 660000,
    conditions: [{ key: "event:" + key }],
  };

  const status = {
    threadId,
    explicit: { version: 1, enabled, current: null },
    waits: [],
  };

  const launches = [];
  const registrations = [];

  function run(argv) {
    if (argv[0] === "wait" && argv[1] === "list") return status;

    if (argv[0] === "terminal" && argv[1] === "show") {
      assert.equal(argv[2], id);

      return session;
    }

    if (argv[0] === "terminal" && argv[1] === "create") {
      launches.push(argv);

      return enabled
        ? { ...session, handle: { kind: "terminal", id } }
        : session;
    }

    if (argv[0] === "wait" && argv[1] === "--self") {
      registrations.push(argv);

      return { wait };
    }

    throw new Error("Unexpected command");
  }

  return {
    cwd,
    env: { OMNYO_THREAD_ID: threadId },
    run,
    status,
    launches,
    registrations,
    session,
    wait,
  };
}

test("forwards the queued stability command", async (t) => {
  const context = fixture(t);
  const command = ["pnpm", "run", "check:stability"];
  const result = await queueYield(["stable", "600", "--", ...command], context);
  assert.equal(result.action, "yieldUntil");
  assert.deepEqual(context.launches[0].slice(-3), command);
});

test("explicit waits return a terminal handle for the provider without registering a second wake", async (t) => {
  const context = fixture(t);
  const result = await queueYield(args, context);
  assert.equal(result.action, "yieldUntil");
  assert.deepEqual(result.input.handles, [
    { kind: "terminal", id: "term_build" },
  ]);
  assert.equal(result.input.mode, "all");
  assert.equal(result.input.deadline, context.session.createdAt + 660000);
  assert.match(result.input.nextStep, /terminal output term_build/u);
  assert.equal(context.registrations.length, 0);
  assert.equal(context.launches.length, 1);
  const [launch] = context.launches;
  assert.equal(launch[launch.indexOf("--thread") + 1], "thr_build");
  assert.deepEqual(launch.slice(-4), args.slice(-4));
  assert.deepEqual(await queueYield(args, context), result);
  await assert.rejects(
    queueYield([...args, "other.test.mjs"], context),
    /different command/u,
  );
  assert.equal(context.launches.length, 1);
});

test(
  "the bounded terminal runs one queued argv in the original worktree, preserving shell characters",
  { skip: process.platform === "win32" },
  async (t) => {
    const context = fixture(t);
    mkdirSync(join(context.cwd, "scripts"));
    writeFileSync(
      join(context.cwd, "scripts/build-queue.mjs"),
      "console.log(JSON.stringify([process.cwd(), process.env.OMNYO_THREAD_ID, ...process.argv.slice(2)]));",
    );
    const flags = ["--label", "two words", "--", "test", "$HOME", "; exit 7"];
    await queueYield(
      ["argv", "90", "--", "node", "scripts/build-queue.mjs", ...flags],
      context,
    );
    const [launch] = context.launches;
    const [program, ...command] = launch.slice(launch.indexOf("--") + 1);
    assert.equal(program, "timeout");
    assert.deepEqual(command.slice(0, 3), ["-k", "30", "90"]);

    writeFileSync(join(context.cwd, "node"), "#!/bin/sh\nexit 127\n", {
      mode: 0o755,
    });

    const output = execFileSync(program, command, {
      env: { ...process.env, PATH: context.cwd + delimiter + process.env.PATH },
      timeout: 5000,
      encoding: "utf8",
    });

    assert.deepEqual(JSON.parse(output), [context.cwd, "thr_build", ...flags]);
  },
);

test("a legacy chat repairs an unconfirmed wait without restarting or duplicating a registered wake", async (t) => {
  const context = fixture(t, false);
  const run = context.run;
  context.run = (argv) => {
    if (argv[0] === "wait" && argv[1] === "--self")
      throw new Error("Unconfirmed");

    return run(argv);
  };

  await assert.rejects(queueYield(args, context), /terminal-exit:term_build/u);
  context.run = run;
  const result = await queueYield(args, context);
  assert.deepEqual(result, {
    action: "wait",
    terminalId: "term_build",
    waitId: "w_build",
    deadline: context.wait.deadline,
  });
  const [registration] = context.registrations;
  assert.equal(
    registration[registration.indexOf("--event") + 1],
    context.wait.key,
  );
  assert.match(
    registration[registration.indexOf("--resume") + 1],
    /term_build/u,
  );
  assert.equal(registration[registration.indexOf("--by") + 1], "660s");
  context.status.waits.push(context.wait);
  assert.deepEqual(await queueYield(args, context), result);
  context.wait.status = "closed";
  await assert.rejects(queueYield(args, context), /No confirmed/u);
  assert.equal(context.registrations.length, 1);
  assert.equal(context.launches.length, 1);
});

test("protects the launch across concurrent requests and a missing acknowledgement", async (t) => {
  const context = fixture(t);
  const run = context.run;
  context.run = (argv) => {
    const response = run(argv);

    if (argv[0] === "terminal") throw new Error("Dropped response");

    return response;
  };

  const results = await Promise.allSettled([
    queueYield(args, context),
    queueYield(args, context),
  ]);

  assert.deepEqual(
    results.map((result) => result.status),
    ["rejected", "rejected"],
  );
  assert.equal(context.launches.length, 1);
});

test("a fast failure needs no wake and an uncertain terminal cannot justify yielding", async (t) => {
  const context = fixture(t, false);
  Object.assign(context.session, {
    status: "exited",
    exitCode: 7,
    closeReason: "process-exit",
  });
  assert.deepEqual(await queueYield(args, context), {
    action: "ready",
    terminalId: "term_build",
    exitCode: 7,
    closeReason: "process-exit",
  });
  context.session.status = "disconnected";
  await assert.rejects(queueYield(args, context), /uncertain/u);
  assert.equal(context.registrations.length, 0);
  assert.equal(context.launches.length, 1);
});

test("refuses unsupported callers, active suspensions and bare unqueued work before launch", async (t) => {
  const context = fixture(t);
  await assert.rejects(
    queueYield(["check", "60", "--", "pnpm", "install"], context),
  );
  await assert.rejects(queueYield(args, { ...context, env: {} }));
  context.status.explicit.current = { waitId: "w_other" };
  await assert.rejects(queueYield(args, context));
  delete context.status.explicit;
  await assert.rejects(queueYield(args, context));
  assert.equal(context.launches.length, 0);
});
