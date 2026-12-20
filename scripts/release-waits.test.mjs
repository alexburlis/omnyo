import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { resolveWaitTimeoutMs } from "./build-queue.mjs";

const halfHour = 30 * 60_000;

async function isolatedDriver(path, expose) {
  const entry = new URL(path + "?waits", import.meta.url).href;

  const review = new URL("./lib/release-review.mjs?waits", import.meta.url)
    .href;

  const fake = { url: import.meta.url, shortCircuit: true };

  let intercepted = false;

  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === entry) {
        if (specifier.endsWith("/build-queue.mjs")) {
          intercepted = true;

          return fake;
        }

        if (specifier === "./lib/release-review.mjs")
          return { url: review, shortCircuit: true };
      }

      if (context.parentURL === review && specifier === "node:child_process") {
        intercepted = true;

        return fake;
      }

      return next(specifier, context);
    },
    load(url, context, next) {
      const loaded = next(url, context);

      if (url !== entry || !expose) return loaded;

      return {
        ...loaded,
        source:
          Buffer.from(loaded.source).toString() +
          "\nexport { " +
          expose +
          " };",
      };
    },
  });

  try {
    const driver = await import(entry);
    assert.ok(intercepted, "Real release operations must stay disconnected");

    return driver;
  } finally {
    hooks.deregister();
  }
}

export function withBuildQueue(options) {
  throw Object.assign(new Error("Stopped before release work"), { options });
}

test("hot prepare, protected publication, candidate preflight and release retain 30-minute waits", async () => {
  const hot = await isolatedDriver("./public-hot.mjs", "main");

  const candidate = await isolatedDriver(
    "./lib/release-candidate-channels.mjs",
    "production",
  );

  const mac = await isolatedDriver("./public-mac-release.mjs");
  const requests = [];

  async function capture(call) {
    await assert.rejects(
      async () => call(),
      ({ options }) => {
        assert.equal(resolveWaitTimeoutMs(options), halfHour);
        requests.push([
          options.label,
          options.priority ?? "normal",
          options.build,
          options.preemptible ?? true,
        ]);

        return true;
      },
    );
  }

  const original = process.argv;

  try {
    const argv = [
      ...original.slice(0, 2),
      "--commit",
      "a".repeat(40),
      "--base",
      "b".repeat(40),
      "--out",
      tmpdir(),
    ];

    process.argv = [...argv, "--prepare"];
    await capture(hot.main);
    process.argv = [
      ...argv,
      "--publish",
      "--approve",
      "fixture",
      "--host-signing-overlay",
      "unused",
    ];
    await capture(hot.main);
  } finally {
    process.argv = original;
  }

  await capture(() => candidate.production.queue(tmpdir(), assert.fail));
  await capture(() =>
    mac.withReleaseQueue(tmpdir(), "release:checks", assert.fail),
  );
  assert.deepEqual(requests, [
    ["public-hot", "normal", true, true],
    ["public-hot", "normal", false, false],
    ["candidate-preflight", "normal", true, true],
    ["release:checks", "release", false, false],
  ]);
});

const commands = [];

const durations = [];

const timeoutError = new Error("Fake command timed out");

export function execFile(command, args, { timeout }, done) {
  if (command === "git") {
    assert.ok(["worktree", "status"].includes(args[0]));
  } else {
    assert.equal(command, "node");
    commands.push({ args, timeout });

    if (durations.shift() >= timeout) return done(timeoutError);
  }

  done(null, { stdout: "" });
}

test("batch install and merge each have a separate 30-minute outer watchdog", async () => {
  const { production } = await isolatedDriver(
    "./release-batch.mjs",
    "production",
  );

  const prefix = [
    "scripts/build-queue.mjs",
    "--label",
    "batch-merge",
    "--",
    "pnpm",
  ];

  const expected = [
    { args: [...prefix, "install", "--frozen-lockfile"], timeout: halfHour },
    { args: [...prefix, "check:merge", "204"], timeout: halfHour },
  ];

  for (const elapsed of [
    [halfHour],
    [halfHour - 1, halfHour],
    [halfHour - 1, halfHour - 1],
  ]) {
    durations.push(...elapsed);
    const run = production.checkMerge(204, "a".repeat(40));

    if (elapsed.includes(halfHour))
      await assert.rejects(run, (error) => error === timeoutError);
    else await run;

    assert.deepEqual(commands.splice(0), expected.slice(0, elapsed.length));
    assert.deepEqual(durations, []);
  }
});
