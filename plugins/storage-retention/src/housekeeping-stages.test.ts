import fs from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDirectory } from "./managed-test-fixture.js";
import { defaultHousekeepingBudget } from "./housekeeping-contract.js";
import {
  createDefaultHasOpenFiles,
  createDefaultStageContext,
  deduplicateRoots,
  runAppleSimulatorsAndDevtoolsStage,
  runClosedLogsStage,
  runDevCachesStage,
  runDiskWatchStage,
  runDockerStage,
  runNativeHousekeepingStages,
  scheduleRoots,
  toHousekeepingStage,
  type CommandResult,
} from "./housekeeping/index.js";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function makeRoot(prefix: string) {
  const dir = await scratchDirectory(prefix);
  dirs.push(dir);

  return dir;
}

function okResult(stdout = "", stderr = ""): CommandResult {
  return { exitCode: 0, stdout, stderr, timedOut: false, notFound: false };
}

function notFoundResult(): CommandResult {
  return {
    exitCode: null,
    stdout: "",
    stderr: "",
    timedOut: false,
    notFound: true,
  };
}

const DAY_MS = 24 * 60 * 60_000;

describe("dev-caches stage", () => {
  it("cleans >7d caches per-path without global vetoes and prunes both pnpm v10 and v11 stores", async () => {
    const root = await makeRoot("hk-dev-caches-");
    const homeDir = path.join(root, "home");
    const tempDir = path.join(root, "tmp");
    const nextCache = path.join(root, "app", ".next", "cache");
    const pnpmRoot = path.join(homeDir, "Library", "pnpm", "store");

    const derivedData = path.join(
      homeDir,
      "Library",
      "Developer",
      "Xcode",
      "DerivedData",
    );

    const gradleTransforms = path.join(
      homeDir,
      ".gradle",
      "caches",
      "transforms-4",
    );

    const npmCache = path.join(homeDir, ".npm", "_cacache");
    const nodeCompile = path.join(tempDir, "node-compile-cache");
    const tsxTemp = path.join(tempDir, "tsx-501");

    const now = 100 * DAY_MS;
    const oldTime = new Date(now - 10 * DAY_MS);
    const youngTime = new Date(now - 2 * DAY_MS);

    for (const dir of [
      path.join(pnpmRoot, "v10"),
      path.join(pnpmRoot, "v11"),
      derivedData,
      gradleTransforms,
      npmCache,
      nodeCompile,
      tsxTemp,
      nextCache,
    ]) {
      await fs.mkdir(dir, { recursive: true });
    }

    const oldEntry = path.join(derivedData, "StaleApp-abc");
    const openEntry = path.join(derivedData, "ActiveApp-xyz");
    const youngEntry = path.join(npmCache, "young-entry");
    const oldNext = path.join(nextCache, "webpack-old");
    const oldGradle = path.join(gradleTransforms, "old-transform");
    const oldTsx = path.join(tsxTemp, "stale-tsx");

    for (const [p, mtime] of [
      [oldEntry, oldTime],
      [openEntry, oldTime],
      [youngEntry, youngTime],
      [oldNext, oldTime],
      [oldGradle, oldTime],
      [oldTsx, oldTime],
    ] as const) {
      await fs.writeFile(p, "x".repeat(256));
      await fs.utimes(p, mtime, mtime);
    }

    const calls: string[] = [];

    const ctx = createDefaultStageContext({
      mode: "apply",
      budget: { ...defaultHousekeepingBudget },
      now: () => now,
      homeDir,
      tempDir,
      platform: "darwin",
      uid: 501,
      hasOpenFiles: async (target) => target === openEntry,
      execCommand: async (cmd, args) => {
        calls.push(`${cmd} ${args.join(" ")}`);

        if (cmd === "pnpm" && args[1] === "path") {
          return okResult(`${args[3]}\n`);
        }

        if (cmd === "pnpm") return okResult("Removed 12 files\n");

        if (cmd === "brew")
          return okResult("Removing: old formula... (512 KiB)\n");

        if (cmd === "uv") return notFoundResult();

        return okResult();
      },
    });

    const outcome = await runDevCachesStage(ctx, {
      extraRoots: [nextCache],
      pnpmStoreRoot: pnpmRoot,
    });

    expect(outcome.status).toBe("complete");

    if (outcome.status === "complete") {
      expect(outcome.items).toBe(4);
      expect(outcome.bytes).toBeGreaterThan(0);
    }

    await expect(fs.lstat(oldEntry)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.lstat(oldNext)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.lstat(oldGradle)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.lstat(oldTsx)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.lstat(openEntry)).resolves.toBeDefined();
    await expect(fs.lstat(youngEntry)).resolves.toBeDefined();
    expect(calls).toContain(
      `pnpm store prune --store-dir ${path.join(pnpmRoot, "v10")}`,
    );
    expect(calls).toContain(
      `pnpm store prune --store-dir ${path.join(pnpmRoot, "v11")}`,
    );
    expect(calls).toContain("brew cleanup");
  });

  it("refuses to falsely prune v11 into v11/v10 when installed pnpm resolves a different store version", async () => {
    const root = await makeRoot("hk-dev-pnpm-mismatch-");
    const pnpmRoot = path.join(root, "Library", "pnpm", "store");
    await fs.mkdir(path.join(pnpmRoot, "v10"), { recursive: true });
    await fs.mkdir(path.join(pnpmRoot, "v11"), { recursive: true });
    const pruned: string[] = [];

    const ctx = createDefaultStageContext({
      mode: "apply",
      budget: { ...defaultHousekeepingBudget },
      homeDir: root,
      tempDir: path.join(root, "tmp"),
      platform: "linux",
      hasOpenFiles: async () => false,
      execCommand: async (cmd, args) => {
        if (cmd !== "pnpm") return notFoundResult();

        if (args[1] === "path") {
          const target = args[3]!;

          return okResult(
            target.endsWith("/v11") ? `${target}/v10\n` : `${target}\n`,
          );
        }

        pruned.push(args[3]!);

        return okResult();
      },
    });

    const outcome = await runDevCachesStage(ctx, { pnpmStoreRoot: pnpmRoot });
    expect(pruned).toEqual([path.join(pnpmRoot, "v10")]);
    expect(outcome).toMatchObject({
      status: "complete",
      reason: expect.stringContaining("pnpm-version-mismatch:v11"),
    });
  });

  it("keeps an old top-level cache directory when a nested file is fresh (<7d) and fails closed on pnpm store path errors", async () => {
    const root = await makeRoot("hk-dev-nested-fresh-");
    const homeDir = path.join(root, "home");
    const npmCache = path.join(homeDir, ".npm", "_cacache");
    const contentDir = path.join(npmCache, "content-v2");
    const pnpmRoot = path.join(homeDir, ".local", "share", "pnpm", "store");
    await fs.mkdir(contentDir, { recursive: true });
    await fs.mkdir(path.join(pnpmRoot, "v10"), { recursive: true });

    const now = 30 * DAY_MS;
    const oldTime = new Date(now - 10 * DAY_MS);
    const freshTime = new Date(now - 1 * DAY_MS);
    const freshLeaf = path.join(contentDir, "fresh-blob");
    await fs.writeFile(freshLeaf, "active-cache");
    await fs.utimes(freshLeaf, freshTime, freshTime);
    await fs.utimes(contentDir, oldTime, oldTime);

    const pruned: string[] = [];

    const ctx = createDefaultStageContext({
      mode: "apply",
      budget: { ...defaultHousekeepingBudget },
      now: () => now,
      homeDir,
      tempDir: path.join(root, "tmp"),
      platform: "linux",
      hasOpenFiles: async () => false,
      execCommand: async (cmd, args) => {
        if (cmd === "pnpm" && args[1] === "path") {
          return {
            exitCode: 1,
            stdout: "",
            stderr: "store path failed",
            timedOut: false,
            notFound: false,
          };
        }

        if (cmd === "pnpm") pruned.push(args.join(" "));

        return notFoundResult();
      },
    });

    const outcome = await runDevCachesStage(ctx, { pnpmStoreRoot: pnpmRoot });
    expect(outcome).toMatchObject({
      status: "skipped_not_due",
      reason: expect.stringContaining("pnpm-path-unavailable:v10"),
    });
    expect(pruned).toEqual([]);
    await expect(fs.lstat(freshLeaf)).resolves.toBeDefined();
  });

  it("fails closed in createDefaultHasOpenFiles on lsof errors, stderr, notFound, and timeout", async () => {
    const root = await makeRoot("hk-open-files-");
    const file = path.join(root, "sample.log");
    await fs.writeFile(file, "data");

    const cases: { name: string; result: CommandResult; expected: boolean }[] =
      [
        { name: "notFound", result: notFoundResult(), expected: true },
        {
          name: "timedOut",
          result: {
            exitCode: null,
            stdout: "",
            stderr: "",
            timedOut: true,
            notFound: false,
          },
          expected: true,
        },
        {
          name: "nonOneError",
          result: {
            exitCode: 2,
            stdout: "",
            stderr: "",
            timedOut: false,
            notFound: false,
          },
          expected: true,
        },
        {
          name: "stderrWarning",
          result: {
            exitCode: 1,
            stdout: "",
            stderr: "lsof: WARNING",
            timedOut: false,
            notFound: false,
          },
          expected: true,
        },
        {
          name: "cleanNoOpenFiles",
          result: {
            exitCode: 1,
            stdout: "",
            stderr: "",
            timedOut: false,
            notFound: false,
          },
          expected: false,
        },
      ];

    for (const c of cases) {
      const check = createDefaultHasOpenFiles(async () => c.result, "darwin");
      expect(await check(file), c.name).toBe(c.expected);
    }

    const winCheck = createDefaultHasOpenFiles(
      async () => notFoundResult(),
      "win32",
    );

    expect(await winCheck(file)).toBe(false);
  });

  it("returns skipped_not_due (mapped to complete) when only young entries exist", async () => {
    const root = await makeRoot("hk-dev-young-");
    const homeDir = path.join(root, "home");
    const npmCache = path.join(homeDir, ".npm", "_cacache");
    await fs.mkdir(npmCache, { recursive: true });
    const now = 20 * DAY_MS;
    const young = path.join(npmCache, "recent");
    await fs.writeFile(young, "data");
    await fs.utimes(young, new Date(now - DAY_MS), new Date(now - DAY_MS));

    const ctx = createDefaultStageContext({
      mode: "apply",
      budget: { ...defaultHousekeepingBudget },
      now: () => now,
      homeDir,
      tempDir: path.join(root, "tmp"),
      platform: "linux",
      execCommand: async () => notFoundResult(),
      hasOpenFiles: async () => false,
    });

    const outcome = await runDevCachesStage(ctx);
    expect(outcome.status).toBe("skipped_not_due");
    expect(toHousekeepingStage("dev-caches", outcome)).toMatchObject({
      name: "dev-caches",
      state: "complete",
      items: 0,
      bytes: 0,
      reason: expect.stringContaining("skipped_not_due"),
    });
  });
});

describe("docker stage", () => {
  it("returns skipped_not_due (complete) when daemon socket is absent", async () => {
    const root = await makeRoot("hk-docker-stopped-");

    const ctx = createDefaultStageContext({
      mode: "apply",
      budget: { ...defaultHousekeepingBudget },
      homeDir: root,
      tempDir: root,
      execCommand: async () => {
        throw new Error("should not invoke docker when socket is absent");
      },
    });

    const outcome = await runDockerStage(ctx, {
      socketPaths: [path.join(root, "missing.sock")],
    });

    expect(outcome).toEqual({
      status: "skipped_not_due",
      reason: "local-daemon-stopped",
    });
    expect(toHousekeepingStage("docker", outcome).state).toBe("complete");
  });

  it("prunes buildx and images only (never volumes/containers) when daemon is running", async () => {
    const root = await makeRoot("hk-docker-live-");
    const sock = path.join(root, "docker.sock");
    await fs.writeFile(sock, "");
    const cmds: string[] = [];

    const ctx = createDefaultStageContext({
      mode: "apply",
      budget: { ...defaultHousekeepingBudget },
      homeDir: root,
      tempDir: root,
      execCommand: async (_cmd, args) => {
        cmds.push(args.join(" "));

        if (args[0] === "info") return okResult("27.3.1\n");

        if (args[0] === "builder")
          return okResult("Total reclaimed space: 1.5GB\n");

        if (args[0] === "image")
          return okResult("Total reclaimed space: 500MB\n");

        return okResult();
      },
    });

    const outcome = await runDockerStage(ctx, {
      dockerBinary: "docker",
      socketPaths: [sock],
    });

    expect(outcome).toMatchObject({
      status: "complete",
      items: null,
      bytes: 2_000_000_000,
    });
    expect(cmds).toEqual([
      "info --format {{.ServerVersion}}",
      "builder prune -f --filter until=48h",
      "image prune -f --filter until=168h",
    ]);
  });
});

describe("apple-simulators-and-devtools stage", () => {
  it("deletes only non-baseline Shutdown simulators >48h idle and never reports paired DeviceSupport or .dmg assets as held", async () => {
    const root = await makeRoot("hk-sims-");
    const homeDir = path.join(root, "home");

    const simDevices = path.join(
      homeDir,
      "Library",
      "Developer",
      "CoreSimulator",
      "Devices",
    );

    const deviceSupport = path.join(
      homeDir,
      "Library",
      "Developer",
      "Xcode",
      "iOS DeviceSupport",
      "18.2 (22C150)",
    );

    const maestroTests = path.join(homeDir, ".maestro", "tests");

    const now = 100 * DAY_MS;
    const oldSimTime = new Date(now - 72 * 3_600_000);
    const recentSimTime = new Date(now - 12 * 3_600_000);
    const oldCacheTime = new Date(now - 10 * DAY_MS);

    const simStale = "11111111-1111-4111-8111-111111111111";
    const simBaseline = "22222222-2222-4222-8222-222222222222";
    const simBooted = "33333333-3333-4333-8333-333333333333";
    const simRecent = "44444444-4444-4444-8444-444444444444";

    for (const dir of [
      path.join(simDevices, simStale),
      path.join(simDevices, simBaseline),
      path.join(simDevices, simBooted),
      path.join(simDevices, simRecent),
      deviceSupport,
      maestroTests,
    ]) {
      await fs.mkdir(dir, { recursive: true });
    }

    await fs.utimes(path.join(simDevices, simStale), oldSimTime, oldSimTime);
    await fs.utimes(path.join(simDevices, simBaseline), oldSimTime, oldSimTime);
    await fs.utimes(
      path.join(simDevices, simRecent),
      recentSimTime,
      recentSimTime,
    );
    const staleMaestro = path.join(maestroTests, "run-old");
    const retainedDmg = path.join(maestroTests, "runtime.dmg");
    await fs.writeFile(staleMaestro, "m".repeat(128));
    await fs.writeFile(retainedDmg, "dmg");
    await fs.utimes(staleMaestro, oldCacheTime, oldCacheTime);
    await fs.utimes(retainedDmg, oldCacheTime, oldCacheTime);

    const deletedUdids: string[] = [];

    const ctx = createDefaultStageContext({
      mode: "apply",
      budget: { ...defaultHousekeepingBudget },
      now: () => now,
      homeDir,
      tempDir: path.join(root, "tmp"),
      platform: "darwin",
      hasOpenFiles: async () => false,
      execCommand: async (_cmd, args) => {
        if (args[1] === "list") {
          return okResult(
            JSON.stringify({
              devices: {
                "com.apple.CoreSimulator.SimRuntime.iOS-18-2": [
                  { udid: simStale, name: "Worker Sim", state: "Shutdown" },
                  {
                    udid: simBaseline,
                    name: "iPhone 16 Pro",
                    state: "Shutdown",
                  },
                  { udid: simBooted, name: "Active Sim", state: "Booted" },
                  { udid: simRecent, name: "Recent Sim", state: "Shutdown" },
                  {
                    udid: "../escape",
                    name: "Malicious Sim",
                    state: "Shutdown",
                  },
                ],
              },
            }),
          );
        }

        if (args[1] === "delete") {
          deletedUdids.push(args[2]!);

          return okResult();
        }

        return notFoundResult();
      },
    });

    const outcome = await runAppleSimulatorsAndDevtoolsStage(ctx, {
      baselineNames: new Set(["iPhone 16 Pro"]),
    });

    expect(outcome.status).toBe("complete");
    expect(deletedUdids).toEqual([simStale]);
    await expect(fs.lstat(staleMaestro)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(fs.lstat(deviceSupport)).resolves.toBeDefined();
    await expect(fs.lstat(retainedDmg)).resolves.toBeDefined();
  });

  it("reports complete with skipped_not_due when only paired DeviceSupport exists", async () => {
    const root = await makeRoot("hk-sims-paired-");
    const homeDir = path.join(root, "home");

    const deviceSupport = path.join(
      homeDir,
      "Library",
      "Developer",
      "Xcode",
      "iOS DeviceSupport",
      "18.2",
    );

    await fs.mkdir(deviceSupport, { recursive: true });

    const ctx = createDefaultStageContext({
      mode: "apply",
      budget: { ...defaultHousekeepingBudget },
      homeDir,
      tempDir: path.join(root, "tmp"),
      platform: "darwin",
      hasOpenFiles: async () => false,
      execCommand: async () => okResult(JSON.stringify({ devices: {} })),
    });

    const outcome = await runAppleSimulatorsAndDevtoolsStage(ctx);
    expect(outcome.status).toBe("skipped_not_due");
    expect(
      toHousekeepingStage("apple-simulators-and-devtools", outcome).state,
    ).toBe("complete");
  });
});

describe("closed-logs stage", () => {
  it("returns skipped_not_due (complete) for logs younger than 7d", async () => {
    const root = await makeRoot("hk-logs-young-");
    const now = 20 * DAY_MS;
    const youngLog = path.join(root, "server-stdio.1.log");
    await fs.writeFile(youngLog, "hello\n".repeat(100));
    await fs.utimes(
      youngLog,
      new Date(now - 3 * DAY_MS),
      new Date(now - 3 * DAY_MS),
    );

    const ctx = createDefaultStageContext({
      mode: "apply",
      budget: { ...defaultHousekeepingBudget },
      now: () => now,
      homeDir: root,
      tempDir: root,
      hasOpenFiles: async () => false,
    });

    const outcome = await runClosedLogsStage(ctx, { logsDir: root });
    expect(outcome.status).toBe("skipped_not_due");
    expect(toHousekeepingStage("closed-logs", outcome).state).toBe("complete");
    await expect(fs.lstat(youngLog)).resolves.toBeDefined();
  });

  it("gzips rotated *-stdio.[1-9]*.log older than 7d and skips active/open/existing", async () => {
    const root = await makeRoot("hk-logs-old-");
    const now = 30 * DAY_MS;
    const oldTime = new Date(now - 10 * DAY_MS);

    const oldLog = path.join(root, "app-stdio.1.log");
    const activeLog = path.join(root, "app-stdio.log");
    const openLog = path.join(root, "worker-stdio.2.log");
    const payload = "log line payload for gzip compression\n".repeat(80);

    for (const file of [oldLog, activeLog, openLog]) {
      await fs.writeFile(file, payload);
      await fs.utimes(file, oldTime, oldTime);
    }

    const ctx = createDefaultStageContext({
      mode: "apply",
      budget: { ...defaultHousekeepingBudget },
      now: () => now,
      homeDir: root,
      tempDir: root,
      hasOpenFiles: async (p) => p === openLog,
    });

    const outcome = await runClosedLogsStage(ctx, { logsDir: root });
    expect(outcome.status).toBe("complete");

    if (outcome.status === "complete") {
      expect(outcome.items).toBe(1);
      expect(outcome.bytes).toBeGreaterThan(0);
    }

    await expect(fs.lstat(oldLog)).rejects.toMatchObject({ code: "ENOENT" });
    const compressed = await fs.readFile(`${oldLog}.gz`);
    expect(gunzipSync(compressed).toString("utf8")).toBe(payload);
    await expect(fs.lstat(activeLog)).resolves.toBeDefined();
    await expect(fs.lstat(openLog)).resolves.toBeDefined();
  });
});

describe("disk-watch stage", () => {
  it("deduplicates parent+child subtrees and schedules shortest/fast roots ahead of heavy trees", () => {
    const { kept, deduplicated } = deduplicateRoots([
      "/tmp/example-home/scratch/omnyo/example--managed-cleanup",
      "/tmp/example-home/scratch",
      "/tmp/example-home/.npm",
      "/tmp/example-home/.npm",
      "/tmp/example-home/.cache",
    ]);

    expect(kept).toEqual([
      "/tmp/example-home/.npm",
      "/tmp/example-home/.cache",
      "/tmp/example-home/scratch",
    ]);
    expect(deduplicated).toEqual([
      "/tmp/example-home/scratch/omnyo/example--managed-cleanup",
    ]);

    const ordered = scheduleRoots(kept, {
      "/tmp/example-home/.cache": 50,
      "/tmp/example-home/.npm": 200,
      "/tmp/example-home/scratch": 90_000,
    });

    expect(ordered).toEqual([
      "/tmp/example-home/.cache",
      "/tmp/example-home/.npm",
      "/tmp/example-home/scratch",
    ]);
  });

  it("isolates per-root timeouts so slow trees never block fast measurements", async () => {
    const root = await makeRoot("hk-disk-watch-");
    const fast = path.join(root, "fast-cache");
    const slow = path.join(root, "scratch");
    const slowChild = path.join(slow, "omnyo", "example--managed-cleanup");
    await fs.mkdir(fast, { recursive: true });
    await fs.mkdir(slowChild, { recursive: true });

    const ctx = createDefaultStageContext({
      mode: "preview",
      budget: { ...defaultHousekeepingBudget, budgetSeconds: 30 },
      homeDir: root,
      tempDir: root,
    });

    const result = await runDiskWatchStage(ctx, {
      mountPath: root,
      roots: [slowChild, slow, fast],
      perRootTimeoutMs: 40,
      measureRoot: async (target, _timeout, signal) => {
        if (target === slow) {
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          });
        }

        return 4096;
      },
    });

    expect(result.deduplicated).toEqual([slowChild]);
    expect(result.freeBytes).not.toBeNull();
    expect(result.measurements).toHaveLength(2);
    expect(result.measurements.find((m) => m.path === fast)).toMatchObject({
      bytes: 4096,
      timedOut: false,
    });
    expect(result.measurements.find((m) => m.path === slow)).toMatchObject({
      bytes: null,
      timedOut: true,
    });
    expect(result.outcome.status).toBe("complete");
    expect(result.outcome.reason).toContain("timed_out=1");
    expect(result.outcome.reason).toContain("deduplicated=1");
  });
});

it("runs all 5 native stages through the orchestrator with zero false holds", async () => {
  const root = await makeRoot("hk-native-all-");

  const stages = await runNativeHousekeepingStages({
    mode: "preview",
    budget: { ...defaultHousekeepingBudget },
    context: {
      homeDir: root,
      tempDir: path.join(root, "tmp"),
      platform: "linux",
      execCommand: async () => notFoundResult(),
      hasOpenFiles: async () => false,
    },
    diskWatch: {
      mountPath: root,
      roots: [root],
      measureRoot: async () => 1024,
    },
  });

  expect(stages.map((s) => s.name)).toEqual([
    "dev-caches",
    "docker",
    "apple-simulators-and-devtools",
    "closed-logs",
    "disk-watch",
  ]);
  expect(stages.every((s) => s.state === "complete")).toBe(true);
});
