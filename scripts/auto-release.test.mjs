import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  buildAutoReleasePath,
  buildLaunchAgentPlist,
  createAutoReleaseRunner,
  defaultAutoReleaseConfig,
  isBuildQueuePreemptionError,
  spawnInterruptible,
} from "./auto-release.mjs";
import { evaluateMainCi } from "./lib/auto-release-ci.mjs";
import {
  DEFAULT_DEBOUNCE_MS,
  createInitialModel,
  reduceAutoRelease,
} from "./lib/auto-release-machine.mjs";
import { isDeliveryScript } from "./lib/release-version-inputs.mjs";

const execFileAsync = promisify(execFile);

const SHA_A = "a".repeat(40);

const SHA_B = "b".repeat(40);

const SHA_C = "c".repeat(40);

test("60s debounce coalesces rapid main pushes and triggers only the latest SHA", () => {
  let model = createInitialModel({ lastHandledSha: "0".repeat(40) });
  let res;

  res = reduceAutoRelease(
    model,
    { type: "main_observed", sha: SHA_A, nowMs: 0 },
    { debounceMs: DEFAULT_DEBOUNCE_MS },
  );
  model = res.model;
  assert.equal(model.phase.kind, "debouncing");
  assert.equal(model.phase.targetSha, SHA_A);
  assert.equal(model.phase.deadlineMs, 60_000);
  assert.deepEqual(res.effects, []);

  res = reduceAutoRelease(
    model,
    { type: "main_observed", sha: SHA_B, nowMs: 20_000 },
    { debounceMs: DEFAULT_DEBOUNCE_MS },
  );
  model = res.model;
  assert.equal(model.phase.targetSha, SHA_B);
  assert.equal(model.phase.firstSeenAtMs, 0);
  assert.equal(model.phase.deadlineMs, 80_000);

  res = reduceAutoRelease(
    model,
    { type: "main_observed", sha: SHA_C, nowMs: 45_000 },
    { debounceMs: DEFAULT_DEBOUNCE_MS },
  );
  model = res.model;
  assert.equal(model.phase.targetSha, SHA_C);
  assert.equal(model.phase.deadlineMs, 105_000);

  res = reduceAutoRelease(
    model,
    { type: "main_observed", sha: SHA_C, nowMs: 60_000 },
    { debounceMs: DEFAULT_DEBOUNCE_MS },
  );
  model = res.model;
  assert.equal(model.phase.kind, "debouncing");
  assert.deepEqual(res.effects, []);

  res = reduceAutoRelease(
    model,
    { type: "main_observed", sha: SHA_C, nowMs: 105_000 },
    { debounceMs: DEFAULT_DEBOUNCE_MS },
  );
  model = res.model;
  assert.equal(model.phase.kind, "waiting_ci");
  assert.equal(model.phase.targetSha, SHA_C);
  assert.deepEqual(res.effects, [{ type: "check_ci", sha: SHA_C }]);
});

test("main accepts a fresh CodeQL baseline without a PR job and honors reported checks", async () => {
  const evaluate = (checkRuns, state = "none") =>
    evaluateMainCi({
      root: "/tmp",
      commit: SHA_A,
      invokeGithub: async (_, args) => {
        const endpoint = args.at(-1);

        if (endpoint.endsWith("/status"))
          return { sha: SHA_A, total_count: state === "none" ? 0 : 1, state };

        assert.ok(endpoint.includes("/check-runs?"));

        return [{ check_runs: checkRuns }];
      },
      checkCodeql: async () => ({ mode: "daily-baseline" }),
    });

  assert.deepEqual(await evaluate([]), {
    status: "green",
    codeqlMode: "daily-baseline",
  });
  assert.equal((await evaluate([], "pending")).status, "pending");
  assert.equal((await evaluate([], "failure")).status, "failed");

  const run = {
    head_sha: SHA_A,
    app: { slug: "github-actions" },
    name: "Windows enrollment",
    status: "in_progress",
    conclusion: null,
  };

  assert.equal((await evaluate([run])).status, "pending");
  assert.equal(
    (
      await evaluate(
        [{ ...run, status: "completed", conclusion: "success" }],
        "success",
      )
    ).status,
    "green",
  );

  for (const name of [run.name, "Analyze (javascript-typescript)"]) {
    const verdict = await evaluate([
      { ...run, name, status: "completed", conclusion: "failure" },
    ]);

    assert.equal(verdict.status, "failed");
    assert.ok(verdict.reason.includes(name));
  }
});

test("a failed check does not trip the release circuit breaker", () => {
  let model = {
    ...createInitialModel(),
    phase: {
      kind: "waiting_ci",
      targetSha: SHA_A,
      startedAtMs: 0,
      lastStatus: "checking",
    },
  };

  ({ model } = reduceAutoRelease(model, {
    type: "ci_checked",
    sha: SHA_A,
    status: "failed",
    reason: "CI (Node 22) concluded failure",
    nowMs: 1000,
  }));
  assert.equal(model.phase.kind, "idle");
  assert.equal(model.lastFailedSha, SHA_A);
  assert.equal(model.consecutiveFailures, 0);

  ({ model } = reduceAutoRelease(model, {
    type: "main_observed",
    sha: SHA_B,
    nowMs: 2000,
  }));
  assert.equal(model.phase.kind, "debouncing");
  assert.equal(model.phase.targetSha, SHA_B);
});

test("spawnInterruptible terminates child AND grandchild process group on abort", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omnyo-auto-release-kill-"));
  const pidFile = join(dir, "grandchild.pid");

  try {
    const controller = new AbortController();

    const promise = spawnInterruptible({
      command: process.execPath,
      args: [
        "-e",
        `const { spawn } = require("node:child_process"); const fs = require("node:fs"); const g = spawn("sleep", ["60"], { stdio: "ignore" }); fs.writeFileSync(${JSON.stringify(pidFile)}, String(g.pid)); setTimeout(() => {}, 60000);`,
      ],
      cwd: dir,
      signal: controller.signal,
      killGraceMs: 1000,
    });

    let grandchildPid = null;

    for (let i = 0; i < 40; i += 1) {
      try {
        const raw = (await readFile(pidFile, "utf8")).trim();

        if (/^\d+$/u.test(raw)) {
          grandchildPid = Number(raw);
          break;
        }
      } catch {}

      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(grandchildPid, "Expected grandchild sleep process to start");

    const startedAbort = Date.now();
    controller.abort(new Error("Superseded by newer main"));

    await assert.rejects(promise, (error) => error.code === "ABORT_ERR");
    assert.ok(
      Date.now() - startedAbort < 2000,
      "Expected abort termination in <2s",
    );

    await new Promise((r) => setTimeout(r, 150));

    let alive = true;

    try {
      process.kill(grandchildPid, 0);
    } catch (error) {
      if (error?.code === "ESRCH") alive = false;
    }

    assert.equal(alive, false, `Grandchild PID ${grandchildPid} still alive`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runner interrupts in-flight prepare cleanly without queuing and skips stale publish channels", async () => {
  let currentMain = SHA_A;
  let currentNow = 0;
  let model = createInitialModel();
  const cleaned = [];
  const published = [];
  let prepareAborted = false;
  let releasePrepareA;
  let prepareASignal;

  let prepareAEntered;

  const prepareAEnteredPromise = new Promise((r) => {
    prepareAEntered = r;
  });

  const runner = createAutoReleaseRunner({
    config: { ...defaultAutoReleaseConfig(), debounceMs: 1000, pollMs: 50 },
    log: () => {},
    effects: {
      now: () => currentNow,
      fetchRemoteMainSha: async () => currentMain,
      checkCi: async () => ({ status: "green", codeqlMode: "daily-baseline" }),
      loadModel: async () => model,
      saveModel: async (next) => {
        model = next;
      },
      cleanupRunDir: async (sha) => {
        cleaned.push(sha);
      },
      prepareForCommit: async (sha, signal) => {
        if (sha === SHA_A) {
          prepareASignal = signal;
          prepareAEntered();
          await new Promise((_, reject) => {
            releasePrepareA = reject;
            signal.addEventListener("abort", () => {
              prepareAborted = true;
              const err = new Error("superseded");
              err.name = "AbortError";
              err.code = "ABORT_ERR";
              reject(err);
            });
          });
        }

        return {
          noop: false,
          channels: [{ id: "public-hot" }, { id: "omnyo-landing" }],
        };
      },
      publishChannel: async (sha, channel) => {
        published.push(`${sha.slice(0, 4)}:${channel.id}`);

        if (sha === SHA_B && channel.id === "public-hot") {
          currentMain = SHA_C;
          await runner.tick();
        }

        return { relayAssetsUploaded: false };
      },
    },
  });

  await runner.init();

  await runner.tick();
  assert.equal(runner.getModel().phase.kind, "debouncing");

  currentNow = 1500;
  await runner.tick();
  await prepareAEnteredPromise;
  assert.equal(runner.getModel().phase.kind, "preparing");
  assert.equal(runner.isPreparing(), true);

  currentMain = SHA_B;
  currentNow = 2000;
  await runner.tick();
  assert.equal(prepareASignal.aborted, true);
  assert.equal(prepareAborted, true);
  assert.ok(cleaned.includes(SHA_A));
  assert.equal(runner.getModel().phase.kind, "debouncing");
  assert.equal(runner.getModel().phase.targetSha, SHA_B);
  void releasePrepareA;

  currentNow = 3500;
  await runner.tick();
  await runner.waitForIdleWork();

  assert.deepEqual(published, [`${SHA_B.slice(0, 4)}:public-hot`]);
  assert.equal(runner.getModel().phase.kind, "debouncing");
  assert.equal(runner.getModel().phase.targetSha, SHA_C);
  assert.notEqual(runner.getModel().lastHandledSha, SHA_B);
});

test("circuit breaker trips after 3 consecutive failures and pause/resume controls state", () => {
  let model = createInitialModel();

  for (let i = 1; i <= 3; i += 1) {
    model = {
      ...model,
      phase: {
        kind: "publishing",
        targetSha: SHA_A,
        startedAtMs: i * 1000,
        activeChannel: { id: "omnyo-landing" },
        completedChannels: [],
        pendingChannels: [],
        supersededBySha: null,
      },
    };
    ({ model } = reduceAutoRelease(model, {
      type: "publish_channel_failed",
      sha: SHA_A,
      channel: { id: "omnyo-landing" },
      reason: `boom ${i}`,
      nowMs: i * 1000 + 10,
    }));
  }

  assert.equal(model.phase.kind, "paused");
  assert.equal(model.consecutiveFailures, 3);

  let res = reduceAutoRelease(model, {
    type: "main_observed",
    sha: SHA_B,
    nowMs: 99_999,
  });

  assert.equal(res.model.phase.kind, "paused");
  assert.deepEqual(res.effects, []);

  res = reduceAutoRelease(res.model, { type: "resume", nowMs: 100_000 });
  assert.equal(res.model.phase.kind, "idle");
  assert.equal(res.model.consecutiveFailures, 0);
  assert.equal(res.model.pausedByOwner, false);

  const preparing = {
    ...res.model,
    phase: {
      kind: "preparing",
      targetSha: SHA_B,
      startedAtMs: 100_500,
      step: "planning",
    },
  };

  const paused = reduceAutoRelease(preparing, {
    type: "pause",
    reason: "Manual hold",
    nowMs: 101_000,
  });

  assert.equal(paused.model.phase.kind, "paused");
  assert.equal(paused.effects[0].type, "abort_prepare");
  assert.equal(paused.effects[1].type, "cleanup_run");
});

test("automatic hot preparation asks for a verified baseline without dispatching CodeQL", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "omnyo-auto-release-hot-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let prepareArgs;
  let now = 0;

  const runner = createAutoReleaseRunner({
    config: {
      ...defaultAutoReleaseConfig(),
      stateDir: dir,
      laneDir: dir,
      debounceMs: 100,
    },
    log: () => {},
    effects: {
      now: () => now,
      fetchRemoteMainSha: async () => SHA_B,
      checkCi: async () => ({ status: "green", codeqlMode: "daily-baseline" }),
      loadModel: async () => createInitialModel(),
      saveModel: async () => {},
      syncLane: async () => {},
      releaseLaneLease: async () => {},
      runCommand: async ({ args }) => {
        if (args[0].endsWith("release-channel-plan.mjs"))
          return {
            stdout: JSON.stringify({
              channels: [
                {
                  id: "public-hot",
                  status: "required",
                  compiledBaseline: SHA_A,
                },
              ],
            }),
          };

        assert.equal(args[0], join(dir, "scripts", "public-hot.mjs"));
        prepareArgs = args;

        return { stdout: JSON.stringify({ approval: "test" }) };
      },
      publishChannel: async () => ({ relayAssetsUploaded: false }),
    },
  });

  await runner.init();
  await runner.tick();
  now = 150;
  await runner.tick();
  await runner.waitForIdleWork();
  assert.equal(runner.getModel().lastHandledSha, SHA_B);
  assert.ok(prepareArgs.includes("--prepare"));
  assert.ok(prepareArgs.includes("--use-codeql-baseline"));
});

test("relay upload-public-assets tracks lastRelayAssetsSha and skips non-overlapping commits", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omnyo-auto-release-relay-"));
  const commands = [];
  let relayCheck;

  try {
    let model = {
      ...createInitialModel({ lastRelayAssetsSha: SHA_A }),
      phase: { kind: "idle" },
    };

    const overlapMap = new Map([
      [SHA_B, false],
      [SHA_C, true],
    ]);

    const runner = createAutoReleaseRunner({
      config: {
        ...defaultAutoReleaseConfig(),
        stateDir: dir,
        laneDir: dir,
        debounceMs: 100,
      },
      log: () => {},
      effects: {
        now: (() => {
          let t = 0;

          return () => (t += 150);
        })(),
        fetchRemoteMainSha: async () => currentSha,
        checkCi: async () => ({
          status: "green",
          codeqlMode: "daily-baseline",
        }),
        loadModel: async () => model,
        saveModel: async (next) => {
          model = next;
        },
        syncLane: async () => {},
        releaseLaneLease: async () => {},
        diffOverlaps: async (base, head) => {
          assert.equal(base, SHA_A);

          return overlapMap.get(head) ?? true;
        },
        runCommand: async ({ args, timeoutMs }) => {
          if (args.includes("auto-release-relay-test"))
            relayCheck = { args, timeoutMs };
          commands.push(args.join(" "));

          if (args[0]?.endsWith("release-channel-plan.mjs")) {
            return {
              stdout: JSON.stringify({
                version: "1.0.391",
                channels: [
                  {
                    id: "omnyo-relay",
                    route:
                      currentSha === SHA_A
                        ? "coolify-deploy"
                        : "upload-public-assets",
                    status: "required",
                    changedPaths: ["apps/app/src/index.ts"],
                  },
                ],
              }),
              stderr: "",
            };
          }

          return { stdout: "{}", stderr: "" };
        },
        publishChannel: async (sha, channel) => ({
          relayAssetsUploaded:
            channel.id === "omnyo-relay" &&
            channel.route === "upload-public-assets",
        }),
      },
    });

    let currentSha = SHA_B;
    await runner.init();
    await runner.tick();
    await runner.tick();
    await runner.waitForIdleWork();
    assert.equal(runner.getModel().lastHandledSha, SHA_B);
    assert.equal(runner.getModel().lastRelayAssetsSha, SHA_A);
    assert.equal(
      commands.some((cmd) => cmd.includes("auto-release-relay-web")),
      false,
    );

    currentSha = SHA_C;
    await runner.tick();
    await runner.tick();
    await runner.waitForIdleWork();
    assert.equal(runner.getModel().lastHandledSha, SHA_C);
    assert.equal(runner.getModel().lastRelayAssetsSha, SHA_C);
    assert.equal(
      commands.some((cmd) => cmd.includes("auto-release-relay-web")),
      true,
    );
    currentSha = SHA_A;
    await runner.tick();
    await runner.tick();
    await runner.waitForIdleWork();
    const { args, timeoutMs } = relayCheck;
    const execution = Number(args[args.indexOf("--execution-timeout-ms") + 1]);
    assert.equal(execution, 15 * 60_000);
    assert.ok(timeoutMs > 30 * 60_000 + execution);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("LaunchAgent plist passes plutil -lint and contains Connect env without secrets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omnyo-auto-release-plist-"));
  const plistPath = join(dir, "app.omnyo.auto-release.plist");

  try {
    const config = defaultAutoReleaseConfig();
    const xml = buildLaunchAgentPlist(config);
    assert.match(xml, /<key>OP_SHIM_FORCE_AGENT<\/key>\s*<string>1<\/string>/u);
    assert.match(xml, /OP_SHIM_STATE_DIR/u);
    assert.ok(
      xml.includes(
        `<string>${join(config.home, "bin")}:${join(config.home, ".local", "bin")}:`,
      ),
    );

    const mergedPath = buildAutoReleasePath(
      config,
      `${join(config.home, "bin")}:/custom/bin:${join(config.home, ".local", "bin")}:/usr/bin`,
    );

    const parts = mergedPath.split(":");
    assert.equal(parts[0], join(config.home, "bin"));
    assert.equal(parts[1], join(config.home, ".local", "bin"));
    assert.ok(parts.includes("/custom/bin"));
    assert.equal(new Set(parts).size, parts.length);
    assert.doesNotMatch(xml, /op:\/\//u);
    assert.doesNotMatch(xml, /PUBLIC_ASSET_UPLOAD_TOKEN/u);
    assert.doesNotMatch(xml, /OMNYO_HOST_ARTIFACT_SIGNING_KEY/u);

    if (process.platform === "darwin") {
      await writeFile(plistPath, xml, "utf8");
      await execFileAsync("/usr/bin/plutil", ["-lint", plistPath]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("isBuildQueuePreemptionError detects queue preemption and ignores aborts, timeouts, and test failures", () => {
  const sigterm = Object.assign(new Error("node exited with signal SIGTERM"), {
    exitSignal: "SIGTERM",
    exitCode: null,
  });

  assert.equal(isBuildQueuePreemptionError(sigterm), true);

  const code143 = Object.assign(new Error("node exited with code 143"), {
    exitCode: 143,
  });

  assert.equal(isBuildQueuePreemptionError(code143), true);

  const superseded = new Error(
    '[omnyo-build-queue] aborted "candidate-preflight": superseded by "release:checks"',
  );

  assert.equal(isBuildQueuePreemptionError(superseded), true);

  const cancelledQueued = new Error("command failed");

  cancelledQueued.stderr =
    '[omnyo-build-queue] cancelled queued "candidate-preflight": superseded by "public:mac-release"';
  assert.equal(isBuildQueuePreemptionError(cancelledQueued), true);

  const byCode = Object.assign(new Error("preempted"), {
    code: "BUILD_QUEUE_PREEMPTED",
  });

  assert.equal(isBuildQueuePreemptionError(byCode), true);

  const byName = new Error("superseded");
  byName.name = "BuildQueueSupersededError";
  assert.equal(isBuildQueuePreemptionError(byName), true);

  const abortErr = new Error("aborted");
  abortErr.name = "AbortError";
  abortErr.code = "ABORT_ERR";
  assert.equal(isBuildQueuePreemptionError(abortErr), false);

  const testFailure = Object.assign(new Error("vitest exited with code 1"), {
    exitCode: 1,
    exitSignal: null,
  });

  assert.equal(isBuildQueuePreemptionError(testFailure), false);
  assert.equal(
    isBuildQueuePreemptionError(new Error("node timed out after 1500000ms")),
    false,
  );
});

test("prepare_preempted retries via debouncing, respects pause, resets on new SHA, and escalates after max retries", () => {
  let model = {
    ...createInitialModel(),
    phase: {
      kind: "preparing",
      targetSha: SHA_A,
      startedAtMs: 1_000,
      step: "planning",
    },
  };

  let res = reduceAutoRelease(
    model,
    {
      type: "prepare_preempted",
      sha: SHA_A,
      reason: "superseded by release",
      nowMs: 2_000,
    },
    { preemptRetryDelayMs: 5_000, maxPreemptRetries: 2 },
  );

  model = res.model;
  assert.equal(model.phase.kind, "debouncing");
  assert.equal(model.phase.targetSha, SHA_A);
  assert.equal(model.phase.deadlineMs, 7_000);
  assert.equal(model.preemptRetries, 1);
  assert.equal(model.consecutiveFailures, 0);
  assert.equal(model.lastFailedSha, null);
  assert.equal(model.history.at(-1).outcome, "prepare_preempted");
  assert.equal(model.history.at(-1).attempt, 1);
  assert.deepEqual(res.effects, [
    { type: "cleanup_run", sha: SHA_A, reason: "prepare_preempted" },
  ]);

  res = reduceAutoRelease(
    model,
    { type: "main_observed", sha: SHA_B, nowMs: 3_000 },
    { debounceMs: 5_000 },
  );
  assert.equal(res.model.preemptRetries, 0);

  model = {
    ...res.model,
    preemptRetries: 2,
    phase: {
      kind: "preparing",
      targetSha: SHA_B,
      startedAtMs: 10_000,
      step: "planning",
    },
  };

  res = reduceAutoRelease(
    model,
    {
      type: "prepare_preempted",
      sha: SHA_B,
      reason: "superseded again",
      nowMs: 11_000,
    },
    { preemptRetryDelayMs: 5_000, maxPreemptRetries: 2 },
  );
  assert.equal(res.model.phase.kind, "idle");
  assert.equal(res.model.preemptRetries, 0);
  assert.equal(res.model.consecutiveFailures, 1);
  assert.equal(res.model.lastFailedSha, SHA_B);
  assert.equal(res.model.history.at(-1).outcome, "prepare_failed");
  assert.match(res.model.history.at(-1).reason, /Preempted 3 times/u);

  const pausedPrepare = {
    ...createInitialModel(),
    pausedByOwner: true,
    pausedReason: "Owner paused",
    preemptRetries: 1,
    phase: {
      kind: "preparing",
      targetSha: SHA_A,
      startedAtMs: 20_000,
      step: "planning",
    },
  };

  res = reduceAutoRelease(pausedPrepare, {
    type: "prepare_preempted",
    sha: SHA_A,
    reason: "superseded",
    nowMs: 21_000,
  });
  assert.equal(res.model.phase.kind, "paused");
  assert.equal(res.model.preemptRetries, 0);
  assert.equal(res.model.history.at(-1).outcome, "paused_preparing");
  assert.deepEqual(res.effects, [
    { type: "cleanup_run", sha: SHA_A, reason: "paused" },
  ]);
});

test("runner retries same SHA after prepare preemption and publishes with zero failures", async () => {
  let currentNow = 0;
  let model = createInitialModel();
  let prepareAttempts = 0;
  const cleaned = [];
  const published = [];

  const runner = createAutoReleaseRunner({
    config: {
      ...defaultAutoReleaseConfig(),
      debounceMs: 100,
      preemptRetryDelayMs: 100,
    },
    log: () => {},
    effects: {
      now: () => currentNow,
      fetchRemoteMainSha: async () => SHA_A,
      checkCi: async () => ({ status: "green", codeqlMode: "daily-baseline" }),
      loadModel: async () => model,
      saveModel: async (next) => {
        model = next;
      },
      cleanupRunDir: async (sha) => {
        cleaned.push(sha);
      },
      prepareForCommit: async () => {
        prepareAttempts += 1;

        if (prepareAttempts === 1) {
          throw Object.assign(new Error("node exited with signal SIGTERM"), {
            exitSignal: "SIGTERM",
            exitCode: null,
          });
        }

        return { noop: false, channels: [{ id: "omnyo-demo" }] };
      },
      publishChannel: async (sha, channel) => {
        published.push(`${sha.slice(0, 4)}:${channel.id}`);

        return { relayAssetsUploaded: false };
      },
    },
  });

  await runner.init();
  await runner.tick();
  currentNow = 150;
  await runner.tick();
  await runner.waitForIdleWork();

  assert.equal(prepareAttempts, 1);
  assert.deepEqual(cleaned, [SHA_A]);
  assert.equal(runner.getModel().phase.kind, "debouncing");
  assert.equal(runner.getModel().phase.targetSha, SHA_A);
  assert.equal(runner.getModel().lastFailedSha, null);
  assert.equal(runner.getModel().consecutiveFailures, 0);
  assert.equal(runner.getModel().preemptRetries, 1);

  currentNow = 300;
  await runner.tick();
  await runner.waitForIdleWork();

  assert.equal(prepareAttempts, 2);
  assert.deepEqual(published, [`${SHA_A.slice(0, 4)}:omnyo-demo`]);
  assert.equal(runner.getModel().phase.kind, "idle");
  assert.equal(runner.getModel().lastHandledSha, SHA_A);
  assert.equal(runner.getModel().consecutiveFailures, 0);
  assert.equal(runner.getModel().preemptRetries, 0);
});

test("runner syncs external resume clearing lastFailedSha while idle", async () => {
  let currentNow = 0;

  let persisted = {
    ...createInitialModel(),
    observedMainSha: SHA_A,
    lastFailedSha: SHA_A,
    lastFailureReason: "prior failure",
    consecutiveFailures: 1,
    phase: { kind: "idle" },
  };

  const runner = createAutoReleaseRunner({
    config: { ...defaultAutoReleaseConfig(), debounceMs: 100 },
    log: () => {},
    effects: {
      now: () => currentNow,
      fetchRemoteMainSha: async () => SHA_A,
      checkCi: async () => ({ status: "green", codeqlMode: "daily-baseline" }),
      loadModel: async () => persisted,
      saveModel: async (next) => {
        persisted = next;
      },
    },
  });

  await runner.init();
  await runner.tick();
  assert.equal(runner.getModel().phase.kind, "idle");
  assert.equal(runner.getModel().lastFailedSha, SHA_A);

  persisted = reduceAutoRelease(persisted, {
    type: "resume",
    nowMs: 50,
  }).model;
  currentNow = 100;
  await runner.tick();

  assert.equal(runner.getModel().lastFailedSha, null);
  assert.equal(runner.getModel().consecutiveFailures, 0);
  assert.equal(runner.getModel().phase.kind, "debouncing");
  assert.equal(runner.getModel().phase.targetSha, SHA_A);
});

test("a running daemon honors a resume for its own automatic pause", async () => {
  const { model: paused } = reduceAutoRelease(
    {
      ...createInitialModel(),
      phase: { kind: "preparing", targetSha: SHA_A, startedAtMs: 1 },
      consecutiveFailures: 2,
    },
    { type: "prepare_failed", sha: SHA_A, nowMs: 10 },
  );

  for (const scenario of ["missing", "stale", "before", "during"]) {
    let persisted = paused;

    const resume = () => {
      persisted = reduceAutoRelease(persisted, {
        type: "resume",
        nowMs: 20,
      }).model;
    };

    const runner = createAutoReleaseRunner({
      log: () => {},
      effects: {
        loadModel: async () => persisted,
        saveModel: async (next) => {
          persisted = next;
        },
        fetchRemoteMainSha: async () => {
          if (scenario === "during") resume();

          return SHA_B;
        },
      },
    });

    await runner.init();

    if (scenario === "missing") persisted = createInitialModel();

    if (scenario === "stale") {
      resume();
      persisted = {
        ...persisted,
        history: [{ ...paused.history.at(-1), finishedAtMs: 5 }],
      };
    }

    if (scenario === "before") resume();
    await runner.tick();

    if (scenario === "before" || scenario === "during") {
      assert.equal(persisted.phase.kind, "debouncing", scenario);
      assert.equal(persisted.phase.targetSha, SHA_B);
      assert.equal(persisted.consecutiveFailures, 0);
      assert.equal(persisted.lastFailedSha, null);
    } else {
      assert.equal(persisted.phase.kind, "paused", scenario);
      assert.equal(persisted.lastFailedSha, SHA_A);
    }
  }
});

test("auto-release modules are classified as delivery scripts", () => {
  assert.equal(isDeliveryScript("scripts/auto-release.mjs"), true);
  assert.equal(isDeliveryScript("scripts/lib/auto-release-ci.mjs"), true);
  assert.equal(isDeliveryScript("scripts/lib/auto-release-machine.mjs"), true);
});
