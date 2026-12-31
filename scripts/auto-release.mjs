#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, rm, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import {
  AUTO_RELEASE_CHANNELS,
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_POLL_MS,
  createInitialModel,
  reduceAutoRelease,
} from "./lib/auto-release-machine.mjs";
import { evaluateMainCi } from "./lib/auto-release-ci.mjs";
import { writeAtomicRecord } from "./lib/release-record.mjs";
import {
  prepareReleaseLane,
  releaseReleaseLaneLease,
} from "./release-lane.mjs";
import { readWebSourceCommit } from "./web-build-manifest.mjs";

const execFileAsync = promisify(execFile);

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));

const SHA_PATTERN = /^[a-f0-9]{40}$/u;

const LAUNCHD_LABEL = "app.omnyo.auto-release";

const PUBLISH_ORDER = new Map([
  ["public-hot", 0],
  ["omnyo-relay", 1],
  ["omnyo-landing", 2],
  ["omnyo-demo", 3],
]);

export function defaultAutoReleaseConfig(env = process.env, home = homedir()) {
  const privateReleases = join(
    home,
    "Library",
    "Application Support",
    "omnyo-private-releases",
  );

  return {
    repoRoot: REPO_ROOT,
    home,
    stateDir:
      env.OMNYO_AUTO_RELEASE_STATE_DIR?.trim() ||
      join(privateReleases, "auto-release"),
    laneDir:
      env.OMNYO_AUTO_RELEASE_LANE_DIR?.trim() ||
      join(home, "worktrees", "omnyo", "auto-release-lane"),
    logPath:
      env.OMNYO_AUTO_RELEASE_LOG_PATH?.trim() ||
      join(home, ".omnyo", "logs", "auto-release.log"),
    launchdLabel: LAUNCHD_LABEL,
    launchdPlistPath: join(
      home,
      "Library",
      "LaunchAgents",
      `${LAUNCHD_LABEL}.plist`,
    ),
    debounceMs: DEFAULT_DEBOUNCE_MS,
    pollMs: DEFAULT_POLL_MS,
    nodePath: process.execPath,
    opPath: env.OMNYO_OP_PATH?.trim() || join(home, "bin", "op"),
    hostSigningOverlay:
      env.OMNYO_HOST_SIGNING_OVERLAY?.trim() ||
      join(
        privateReleases,
        "publisher",
        "scripts",
        "private-ship-signing.env.1p",
      ),
    relayAssetOverlay:
      env.OMNYO_RELAY_ASSET_OVERLAY?.trim() ||
      join(home, ".config", "omnyo-relay", "public-assets.1p"),
    chibistackMcpUrl:
      env.OMNYO_CHIBISTACK_MCP_URL?.trim() ||
      "https://chibistack.tail1770c3.ts.net:9443/mcp",
    relayAppUuid:
      env.OMNYO_RELAY_APP_UUID?.trim() || "1ahkd9nfu4kvxtmg1ocvfrcy",
    relayKumaGroup: env.OMNYO_RELAY_KUMA_GROUP?.trim() || "31",
  };
}

function createAbortError(message = "Operation aborted") {
  const error = new Error(message);
  error.name = "AbortError";
  error.code = "ABORT_ERR";

  return error;
}

function isAbortError(error) {
  return error?.name === "AbortError" || error?.code === "ABORT_ERR";
}

export function isBuildQueuePreemptionError(error) {
  if (!error || isAbortError(error)) return false;

  if (
    error.code === "BUILD_QUEUE_PREEMPTED" ||
    error.name === "BuildQueueSupersededError"
  ) {
    return true;
  }

  const output = [error.stderr, error.stdout, error.message]
    .filter((part) => typeof part === "string" && part.length > 0)
    .join("\n");

  if (
    /\[omnyo-build-queue\]\s+(?:aborted|cancelled queued)\s+"[^"]+":\s+superseded by\b/u.test(
      output,
    )
  ) {
    return true;
  }

  return error.exitSignal === "SIGTERM" || error.exitCode === 143;
}

function killProcessGroup(pid, signalName) {
  if (!Number.isInteger(pid) || pid <= 0) return;

  try {
    process.kill(-pid, signalName);
  } catch (error) {
    if (error?.code === "ESRCH") return;

    try {
      process.kill(pid, signalName);
    } catch {}
  }
}

export function spawnInterruptible({
  command,
  args = [],
  cwd,
  env = process.env,
  signal,
  timeoutMs = 30 * 60_000,
  killGraceMs = 5_000,
  maxOutputBytes = 8 * 1024 * 1024,
}) {
  if (signal?.aborted) {
    return Promise.reject(
      createAbortError(signal.reason?.message ?? "Operation aborted"),
    );
  }

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let terminationReason = null;
    let killTimer = null;
    let timeoutTimer = null;

    const append = (current, chunk) => {
      const next = current + chunk.toString("utf8");

      return next.length > maxOutputBytes
        ? next.slice(next.length - maxOutputBytes)
        : next;
    };

    child.stdout?.on("data", (chunk) => {
      stdout = append(stdout, chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = append(stderr, chunk);
    });

    const initiateStop = (reason) => {
      if (terminationReason) return;
      terminationReason = reason;
      killProcessGroup(child.pid, "SIGTERM");
      killTimer = setTimeout(() => {
        killProcessGroup(child.pid, "SIGKILL");
      }, killGraceMs);
      killTimer.unref?.();
    };

    const onAbort = () => {
      initiateStop(
        createAbortError(
          signal?.reason?.message ?? "Interrupted by newer main commit",
        ),
      );
    };

    const cleanup = () => {
      if (killTimer) clearTimeout(killTimer);

      if (timeoutTimer) clearTimeout(timeoutTimer);
      signal?.removeEventListener("abort", onAbort);
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        initiateStop(new Error(`${command} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timeoutTimer.unref?.();
    }

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(error);
    });

    child.on("close", (code, exitSignal) => {
      if (settled) return;
      settled = true;
      cleanup();

      if (terminationReason) {
        rejectPromise(terminationReason);

        return;
      }

      if (exitSignal || code !== 0) {
        if (exitSignal) {
          killProcessGroup(child.pid, "SIGTERM");
        }

        const detail = stderr.trim() || stdout.trim();

        const error = new Error(
          `${command} exited with ${exitSignal ? `signal ${exitSignal}` : `code ${code}`}${detail ? `: ${detail.slice(-600)}` : ""}`,
        );

        error.stdout = stdout;
        error.stderr = stderr;
        error.exitCode = code;
        error.exitSignal = exitSignal;
        rejectPromise(error);

        return;
      }

      resolvePromise({ stdout, stderr });
    });
  });
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildAutoReleasePath(config, existingPath = "") {
  const baseEntries = [
    join(config.home, "bin"),
    join(config.home, ".local", "bin"),
    dirname(config.nodePath),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];

  const extraEntries = existingPath
    ? existingPath.split(":").filter(Boolean)
    : [];

  return Array.from(new Set([...baseEntries, ...extraEntries])).join(":");
}

export function buildLaunchAgentPlist(config) {
  const pathValue = buildAutoReleasePath(config);

  const programArgs = [
    config.nodePath,
    join(config.repoRoot, "scripts", "auto-release.mjs"),
    "daemon",
    "--debounce-ms",
    String(config.debounceMs),
    "--poll-ms",
    String(config.pollMs),
  ];

  const envEntries = {
    PATH: pathValue,
    OP_SHIM_FORCE_AGENT: "1",
    OP_SHIM_STATE_DIR: join(config.home, ".config", "op-shim"),
    OMNYO_CHIBISTACK_MCP_URL: config.chibistackMcpUrl,
    OMNYO_RELAY_APP_UUID: config.relayAppUuid,
    OMNYO_RELAY_KUMA_GROUP: config.relayKumaGroup,
    OMNYO_HOST_SIGNING_OVERLAY: config.hostSigningOverlay,
    OMNYO_RELAY_ASSET_OVERLAY: config.relayAssetOverlay,
    OMNYO_AUTO_RELEASE_STATE_DIR: config.stateDir,
    OMNYO_AUTO_RELEASE_LANE_DIR: config.laneDir,
    OMNYO_AUTO_RELEASE_LOG_PATH: config.logPath,
  };

  const argsXml = programArgs
    .map((item) => `\t\t<string>${escapeXml(item)}</string>`)
    .join("\n");

  const envXml = Object.entries(envEntries)
    .map(
      ([key, value]) =>
        `\t\t<key>${escapeXml(key)}</key>\n\t\t<string>${escapeXml(value)}</string>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${escapeXml(config.launchdLabel)}</string>
\t<key>ProgramArguments</key>
\t<array>
${argsXml}
\t</array>
\t<key>WorkingDirectory</key>
\t<string>${escapeXml(config.repoRoot)}</string>
\t<key>EnvironmentVariables</key>
\t<dict>
${envXml}
\t</dict>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>KeepAlive</key>
\t<true/>
\t<key>ThrottleInterval</key>
\t<integer>10</integer>
\t<key>StandardOutPath</key>
\t<string>${escapeXml(config.logPath)}</string>
\t<key>StandardErrorPath</key>
\t<string>${escapeXml(config.logPath)}</string>
</dict>
</plist>
`;
}

function parseJsonTail(raw, label) {
  const trimmed = raw.trim();

  if (!trimmed) {
    throw new Error(`Missing JSON output from ${label}`);
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.lastIndexOf("\n{");

    if (start !== -1) {
      return JSON.parse(trimmed.slice(start + 1));
    }

    const first = trimmed.indexOf("{");

    if (first !== -1) {
      return JSON.parse(trimmed.slice(first));
    }

    throw new Error(`Invalid JSON output from ${label}`);
  }
}

async function readProcessStart(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;

  try {
    const { stdout } = await execFileAsync(
      "/bin/ps",
      ["-p", String(pid), "-o", "lstart="],
      {
        env: { ...process.env, LC_ALL: "C" },
        encoding: "utf8",
        timeout: 5_000,
      },
    );

    const trimmed = stdout.trim();

    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;

  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

async function isLockOwnerAlive(lock) {
  if (!lock || !isPidAlive(lock.pid)) return false;

  if (typeof lock.processStart === "string" && lock.processStart.length > 0) {
    const currentStart = await readProcessStart(lock.pid);

    if (currentStart !== null && currentStart !== lock.processStart) {
      return false;
    }
  }

  return true;
}

async function readJsonFile(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

function stateFilePath(stateDir) {
  return join(stateDir, "state.json");
}

function daemonLockPath(stateDir) {
  return join(stateDir, "daemon.pid.json");
}

async function loadState(stateDir) {
  const existing = await readJsonFile(stateFilePath(stateDir));

  if (!existing || existing.schema !== 1 || !existing.phase?.kind) {
    return createInitialModel();
  }

  return existing;
}

async function saveState(stateDir, model) {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await writeAtomicRecord(
    stateFilePath(stateDir),
    JSON.stringify(model, null, 2) + "\n",
  );
}

async function acquireDaemonLock(stateDir) {
  const lockPath = daemonLockPath(stateDir);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const processStart = await readProcessStart(process.pid);
  const token = randomUUID();

  const payload = JSON.stringify(
    { token, pid: process.pid, processStart, startedAtMs: Date.now() },
    null,
    2,
  );

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await writeAtomicRecord(lockPath, payload + "\n", { exclusive: true });

      return async () => {
        const current = await readJsonFile(lockPath).catch(() => null);

        if (current?.token === token) {
          await unlink(lockPath).catch(() => undefined);
        }
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const existing = await readJsonFile(lockPath).catch(() => null);

      if (await isLockOwnerAlive(existing)) {
        throw new Error(
          `Another auto-release daemon is already running (pid ${existing.pid})`,
        );
      }

      await unlink(lockPath).catch(() => undefined);
    }
  }

  throw new Error(`Failed to acquire daemon lock at ${lockPath}`);
}

async function defaultFetchRemoteMainSha(repoRoot) {
  const { stdout } = await execFileAsync(
    "git",
    ["ls-remote", "origin", "refs/heads/main"],
    { cwd: repoRoot, timeout: 30_000, maxBuffer: 1024 * 1024 },
  );

  const sha = stdout.trim().split(/\s+/u)[0] ?? "";

  if (!SHA_PATTERN.test(sha)) {
    throw new Error(`Unexpected origin/main response: ${stdout.trim()}`);
  }

  return sha;
}

async function assertSafeLaneDir(laneDir, repoRoot, home) {
  const worktreesRoot = resolve(home, "worktrees", "omnyo");
  const resolvedLane = resolve(laneDir);
  const resolvedRepo = await realpath(repoRoot);

  const relToWorktrees = relative(worktreesRoot, resolvedLane);

  if (
    !relToWorktrees ||
    relToWorktrees.startsWith("..") ||
    isAbsolute(relToWorktrees)
  ) {
    throw new Error(
      `Refusing to use auto-release lane outside ${worktreesRoot}: ${resolvedLane}`,
    );
  }

  if (resolvedLane === resolvedRepo) {
    throw new Error("Auto-release lane cannot be the main repository checkout");
  }

  if (existsSync(resolvedLane)) {
    const actualLane = await realpath(resolvedLane);

    if (actualLane === resolvedRepo) {
      throw new Error(
        "Auto-release lane resolves to the main repository checkout",
      );
    }
  }
}

async function tryReadWebSourceCommit(distDir) {
  try {
    return await readWebSourceCommit(distDir);
  } catch {
    return null;
  }
}

export function createAutoReleaseRunner({
  config = defaultAutoReleaseConfig(),
  effects = {},
  log = (message) =>
    process.stdout.write(`[${new Date().toISOString()}] ${message}\n`),
}) {
  const fetchRemoteMainSha =
    effects.fetchRemoteMainSha ??
    (() => defaultFetchRemoteMainSha(config.repoRoot));

  const checkCi =
    effects.checkCi ??
    ((sha) => evaluateMainCi({ root: config.repoRoot, commit: sha }));

  const now = effects.now ?? Date.now;
  const runCommand = effects.runCommand ?? spawnInterruptible;

  const loadPersistedModel =
    effects.loadModel ?? (() => loadState(config.stateDir));

  const savePersistedModel =
    effects.saveModel ?? ((next) => saveState(config.stateDir, next));

  const cleanupRunDir =
    effects.cleanupRunDir ??
    (async (sha) => {
      const dir = runDirs.get(sha);

      if (!dir) return;
      runDirs.delete(sha);
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    });

  const runDirs = new Map();
  const activeLeases = new Map();
  let model = createInitialModel();
  let activePrepare = null;
  let activePublish = null;
  let ciCheckInFlight = false;
  let chain = Promise.resolve();

  const childEnv = (extra = {}) => ({
    ...process.env,
    PATH: buildAutoReleasePath(config, process.env.PATH ?? ""),
    OP_SHIM_FORCE_AGENT: "1",
    OP_SHIM_STATE_DIR: join(config.home, ".config", "op-shim"),
    OMNYO_CHIBISTACK_MCP_URL: config.chibistackMcpUrl,
    OMNYO_RELAY_APP_UUID: config.relayAppUuid,
    OMNYO_RELAY_KUMA_GROUP: config.relayKumaGroup,
    ...extra,
  });

  async function releaseLaneLeaseQuietly(sha) {
    const lease = activeLeases.get(sha);

    if (!lease) return;
    activeLeases.delete(sha);

    if (effects.releaseLaneLease) {
      await effects.releaseLaneLease(lease).catch(() => undefined);

      return;
    }

    await releaseReleaseLaneLease({
      laneDir: config.laneDir,
      sourceRepo: config.repoRoot,
      owner: lease.owner,
      generationId: lease.generationId,
      leaseId: lease.leaseId,
    }).catch(() => undefined);
  }

  async function defaultSyncLane(sha, signal) {
    await assertSafeLaneDir(config.laneDir, config.repoRoot, config.home);

    if (existsSync(config.laneDir)) {
      await runCommand({
        command: "git",
        args: ["reset", "--hard"],
        cwd: config.laneDir,
        signal,
        timeoutMs: 60_000,
      });
      await runCommand({
        command: "git",
        args: ["clean", "-fd"],
        cwd: config.laneDir,
        signal,
        timeoutMs: 60_000,
      });
    }

    const generationId = randomUUID();

    const prepared = await prepareReleaseLane({
      sourceRepo: config.repoRoot,
      laneDir: config.laneDir,
      commit: sha,
      leaseOwner: "auto-release",
      generationId,
      acquireLease: true,
      pid: process.pid,
    });

    if (prepared.lease) {
      activeLeases.set(sha, prepared.lease);
    }

    if (signal?.aborted) {
      await releaseLaneLeaseQuietly(sha);
      throw createAbortError("Interrupted after lane sync");
    }
  }

  async function defaultDiffOverlaps(baseSha, headSha, paths) {
    if (!baseSha || !paths.length) return true;

    const { stdout } = await execFileAsync(
      "git",
      ["diff", "--name-only", baseSha, headSha],
      { cwd: config.laneDir, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 },
    );

    const changed = new Set(
      stdout
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean),
    );

    return paths.some((path) => changed.has(path));
  }

  const syncLane = effects.syncLane ?? defaultSyncLane;
  const diffOverlaps = effects.diffOverlaps ?? defaultDiffOverlaps;

  async function defaultPrepare(sha, signal) {
    await syncLane(sha, signal);

    const planResult = await runCommand({
      command: config.nodePath,
      args: [
        join(config.laneDir, "scripts", "release-channel-plan.mjs"),
        "--platforms",
        "none",
        "--json",
      ],
      cwd: config.laneDir,
      env: childEnv(),
      signal,
      timeoutMs: 120_000,
    });

    const plan = parseJsonTail(planResult.stdout, "release-channel-plan");

    const allowed = new Set(AUTO_RELEASE_CHANNELS);

    const requiredChannels = (plan.channels ?? []).filter(
      (channel) => allowed.has(channel.id) && channel.status === "required",
    );

    if (requiredChannels.length === 0) {
      return { noop: true, reason: "no changed auto-release channels" };
    }

    const runsRoot = join(config.stateDir, "runs");
    await mkdir(runsRoot, { recursive: true, mode: 0o700 });
    const runDir = join(runsRoot, `${sha.slice(0, 10)}-${randomUUID()}`);
    await mkdir(runDir, { recursive: true, mode: 0o700 });
    runDirs.set(sha, runDir);

    const prepared = [];
    let builtAppAtCommit = false;

    for (const channel of requiredChannels) {
      if (signal.aborted) throw createAbortError("Interrupted during prepare");

      if (channel.id === "public-hot") {
        const hotOut = join(runDir, "hot");
        await mkdir(hotOut, { recursive: true, mode: 0o700 });

        const res = await runCommand({
          command: config.nodePath,
          args: [
            join(config.laneDir, "scripts", "public-hot.mjs"),
            "--prepare",
            "--use-codeql-baseline",
            "--base",
            channel.compiledBaseline,
            "--commit",
            sha,
            "--out",
            hotOut,
          ],
          cwd: config.laneDir,
          env: childEnv(),
          signal,
          timeoutMs: 25 * 60_000,
        });

        const parsed = parseJsonTail(res.stdout, "public-hot --prepare");

        if (
          (await tryReadWebSourceCommit(
            join(config.laneDir, "apps", "app", "dist"),
          )) === sha
        ) {
          builtAppAtCommit = true;
        }

        prepared.push({
          id: "public-hot",
          base: channel.compiledBaseline,
          out: hotOut,
          approval: parsed.approval,
        });
      } else if (
        channel.id === "omnyo-landing" ||
        channel.id === "omnyo-demo"
      ) {
        const flag = channel.id === "omnyo-landing" ? "--landing" : "--demo";

        const out = join(
          runDir,
          channel.id === "omnyo-landing" ? "landing" : "demo",
        );

        await mkdir(out, { recursive: true, mode: 0o700 });

        const res = await runCommand({
          command: config.nodePath,
          args: [
            join(config.laneDir, "scripts", "deploy-hosted-release.mjs"),
            flag,
            "--prepare",
            "--commit",
            sha,
            "--version",
            plan.version,
            "--out",
            out,
          ],
          cwd: config.laneDir,
          env: childEnv(),
          signal,
          timeoutMs: 25 * 60_000,
        });

        const parsed = parseJsonTail(
          res.stdout,
          `deploy-hosted-release ${flag} --prepare`,
        );

        prepared.push({
          id: channel.id,
          flag,
          version: plan.version,
          out,
          digest: parsed.digest,
        });
      } else if (channel.id === "omnyo-relay") {
        if (channel.route === "upload-public-assets") {
          const overlaps = await diffOverlaps(
            model.lastRelayAssetsSha,
            sha,
            channel.changedPaths ?? [],
          );

          if (!overlaps) {
            log(
              `Skipping omnyo-relay upload-public-assets for ${sha.slice(0, 10)}: already covered by ${model.lastRelayAssetsSha?.slice(0, 10)}`,
            );
            continue;
          }

          const distDir = join(config.laneDir, "apps", "app", "dist");

          const hasDist =
            builtAppAtCommit || (await tryReadWebSourceCommit(distDir)) === sha;

          if (!hasDist) {
            await runCommand({
              command: config.nodePath,
              args: [
                join(config.laneDir, "scripts", "build-queue.mjs"),
                "--label",
                "auto-release-relay-web",
                "--build",
                "--",
                "sh",
                "-lc",
                "pnpm exec turbo run topo --filter=@omnyo/app && pnpm --filter @omnyo/app run build",
              ],
              cwd: config.laneDir,
              env: childEnv({ OMNYO_WEB_SOURCE_REVISION: sha }),
              signal,
              timeoutMs: 25 * 60_000,
            });
            builtAppAtCommit = true;
          }

          prepared.push({
            id: "omnyo-relay",
            route: "upload-public-assets",
            distDir,
          });
        } else {
          await runCommand({
            command: config.nodePath,
            args: [
              join(config.laneDir, "scripts", "build-queue.mjs"),
              "--label",
              "auto-release-relay-test",
              "--execution-timeout-ms",
              String(15 * 60_000),
              "--",
              "pnpm",
              "--filter",
              "@omnyo/relay",
              "test",
            ],
            cwd: config.laneDir,
            env: childEnv(),
            signal,

            timeoutMs: 46 * 60_000,
          });

          prepared.push({
            id: "omnyo-relay",
            route: "coolify-deploy",
            version: plan.version,
          });
        }
      }
    }

    if (prepared.length === 0) {
      return {
        noop: true,
        reason: "all changed auto-release channels already covered",
      };
    }

    prepared.sort(
      (a, b) =>
        (PUBLISH_ORDER.get(a.id) ?? 99) - (PUBLISH_ORDER.get(b.id) ?? 99),
    );

    return { noop: false, channels: prepared };
  }

  async function defaultPublish(sha, channel) {
    if (channel.id === "public-hot") {
      if (!existsSync(config.hostSigningOverlay)) {
        throw new Error(
          `Missing host signing overlay: ${config.hostSigningOverlay}`,
        );
      }

      await runCommand({
        command: config.nodePath,
        args: [
          join(config.laneDir, "scripts", "public-hot.mjs"),
          "--publish",
          "--base",
          channel.base,
          "--commit",
          sha,
          "--out",
          channel.out,
          "--approve",
          channel.approval,
          "--host-signing-overlay",
          config.hostSigningOverlay,
        ],
        cwd: config.laneDir,
        env: childEnv(),
        timeoutMs: 25 * 60_000,
      });

      return { relayAssetsUploaded: false };
    }

    if (channel.id === "omnyo-landing" || channel.id === "omnyo-demo") {
      if (!existsSync(config.hostSigningOverlay)) {
        throw new Error(
          `Missing host signing overlay: ${config.hostSigningOverlay}`,
        );
      }

      await runCommand({
        command: config.nodePath,
        args: [
          join(config.laneDir, "scripts", "deploy-hosted-release.mjs"),
          channel.flag,
          "--deploy",
          "--commit",
          sha,
          "--version",
          channel.version,
          "--out",
          channel.out,
          "--expect",
          channel.digest,
          "--host-signing-overlay",
          config.hostSigningOverlay,
        ],
        cwd: config.laneDir,
        env: childEnv(),
        timeoutMs: 30 * 60_000,
      });

      return { relayAssetsUploaded: false };
    }

    if (channel.id === "omnyo-relay") {
      if (channel.route === "upload-public-assets") {
        if (!existsSync(config.relayAssetOverlay)) {
          throw new Error(
            `Missing relay asset upload overlay: ${config.relayAssetOverlay}`,
          );
        }

        await runCommand({
          command: config.opPath,
          args: [
            "run",
            "--env-file",
            config.relayAssetOverlay,
            "--",
            config.nodePath,
            join(config.laneDir, "scripts", "upload-relay-public-assets.mjs"),
            "--dist",
            channel.distDir,
          ],
          cwd: config.laneDir,
          env: childEnv(),
          timeoutMs: 15 * 60_000,
        });

        return { relayAssetsUploaded: true };
      }

      await runCommand({
        command: config.nodePath,
        args: [
          join(config.laneDir, "scripts", "deploy-hosted-release.mjs"),
          "--relay",
          "--deploy",
          "--commit",
          sha,
          "--version",
          channel.version,
        ],
        cwd: config.laneDir,
        env: childEnv(),
        timeoutMs: 25 * 60_000,
      });

      return { relayAssetsUploaded: false };
    }

    throw new Error(`Unsupported auto-release channel: ${channel.id}`);
  }

  const prepareForCommit = effects.prepareForCommit ?? defaultPrepare;
  const publishChannel = effects.publishChannel ?? defaultPublish;

  const machineConfig = {
    debounceMs: config.debounceMs,
    maxConsecutiveFailures: config.maxConsecutiveFailures,
    preemptRetryDelayMs: config.preemptRetryDelayMs,
    maxPreemptRetries: config.maxPreemptRetries,
  };

  async function applyEffects(nextEffects) {
    for (const effect of nextEffects) {
      if (effect.type === "abort_prepare") {
        if (activePrepare && activePrepare.sha === effect.sha) {
          log(
            `Interrupting prepare for ${effect.sha.slice(0, 10)}${effect.supersededBySha ? ` (superseded by ${effect.supersededBySha.slice(0, 10)})` : ""}`,
          );
          activePrepare.controller.abort(
            createAbortError("Superseded by newer main commit"),
          );
        }
      } else if (effect.type === "cleanup_run") {
        await cleanupRunDir(effect.sha);
        await releaseLaneLeaseQuietly(effect.sha);
      } else if (effect.type === "check_ci") {
        startCiCheck(effect.sha);
      } else if (effect.type === "start_prepare") {
        startPrepare(effect.sha);
      } else if (effect.type === "start_publish_channel") {
        startPublish(effect.sha, effect.channel);
      }
    }
  }

  function dispatch(event) {
    chain = chain
      .then(async () => {
        const result = reduceAutoRelease(model, event, machineConfig);
        model = result.model;
        await savePersistedModel(model);
        await applyEffects(result.effects);
      })
      .catch((error) => {
        log(`State transition error: ${error?.message ?? String(error)}`);
      });

    return chain;
  }

  function startCiCheck(sha) {
    if (ciCheckInFlight) return;
    ciCheckInFlight = true;

    void Promise.resolve()
      .then(() => checkCi(sha))
      .then((verdict) =>
        dispatch({
          type: "ci_checked",
          sha,
          status: verdict.status,
          reason: verdict.reason ?? verdict.codeqlMode ?? null,
          nowMs: now(),
        }),
      )
      .catch((error) =>
        dispatch({
          type: "ci_checked",
          sha,
          status: "pending",
          reason: `CI check transient error: ${error?.message ?? String(error)}`,
          nowMs: now(),
        }),
      )
      .finally(() => {
        ciCheckInFlight = false;
      });
  }

  function startPrepare(sha) {
    const controller = new AbortController();
    const run = { sha, controller, promise: null };
    activePrepare = run;
    log(`Preparing auto-release channels for ${sha.slice(0, 10)}`);

    run.promise = Promise.resolve()
      .then(() => prepareForCommit(sha, controller.signal))
      .then(async (outcome) => {
        if (controller.signal.aborted) return;

        if (outcome.noop) {
          log(
            `No auto-release channels needed for ${sha.slice(0, 10)}: ${outcome.reason}`,
          );
          await dispatch({
            type: "prepare_noop",
            sha,
            reason: outcome.reason,
            nowMs: now(),
          });

          return;
        }

        await dispatch({
          type: "prepare_succeeded",
          sha,
          channels: outcome.channels,
          nowMs: now(),
        });
      })
      .catch(async (error) => {
        if (controller.signal.aborted || isAbortError(error)) {
          log(`Prepare aborted cleanly for ${sha.slice(0, 10)}`);

          return;
        }

        const reason = error instanceof Error ? error.message : String(error);

        if (isBuildQueuePreemptionError(error)) {
          log(
            `Prepare preempted for ${sha.slice(0, 10)}; scheduling retry: ${reason}`,
          );
          await dispatch({
            type: "prepare_preempted",
            sha,
            reason,
            nowMs: now(),
          });

          return;
        }

        log(`Prepare failed for ${sha.slice(0, 10)}: ${reason}`);
        await dispatch({
          type: "prepare_failed",
          sha,
          reason,
          nowMs: now(),
        });
      })
      .finally(async () => {
        if (activePrepare === run) {
          activePrepare = null;
        }
      });
  }

  function startPublish(sha, channel) {
    const run = { sha, channelId: channel.id, promise: null };
    activePublish = run;

    run.promise = Promise.resolve()
      .then(async () => {
        const latestMain = await fetchRemoteMainSha();

        if (latestMain !== sha) {
          log(
            `Skipping publish of ${channel.id} for ${sha.slice(0, 10)} (main moved to ${latestMain.slice(0, 10)})`,
          );
          await dispatch({
            type: "main_observed",
            sha: latestMain,
            nowMs: now(),
          });
          await dispatch({
            type: "publish_channel_succeeded",
            sha,
            channel,
            relayAssetsUploaded: false,
            nowMs: now(),
          });

          return;
        }

        log(`Publishing ${channel.id} for ${sha.slice(0, 10)}`);
        const outcome = await publishChannel(sha, channel);
        log(`Published ${channel.id} for ${sha.slice(0, 10)}`);
        await dispatch({
          type: "publish_channel_succeeded",
          sha,
          channel,
          relayAssetsUploaded: Boolean(outcome?.relayAssetsUploaded),
          nowMs: now(),
        });
      })
      .catch(async (error) => {
        const reason = error instanceof Error ? error.message : String(error);
        log(
          `Publish failed for ${channel.id} (${sha.slice(0, 10)}): ${reason}`,
        );
        await dispatch({
          type: "publish_channel_failed",
          sha,
          channel,
          reason,
          nowMs: now(),
        });
      })
      .finally(() => {
        if (activePublish === run) {
          activePublish = null;
        }
      });
  }

  async function init({ seedCurrentMain = false } = {}) {
    model = await loadPersistedModel();

    if (model.phase.kind === "preparing" || model.phase.kind === "publishing") {
      log(
        `Recovering interrupted phase "${model.phase.kind}" for ${model.phase.targetSha.slice(0, 10)} back to idle`,
      );
      model = { ...model, phase: { kind: "idle" } };
      await savePersistedModel(model);
    }

    if (seedCurrentMain && !model.lastHandledSha) {
      const sha = await fetchRemoteMainSha();
      model = { ...model, lastHandledSha: sha, observedMainSha: sha };
      await savePersistedModel(model);
      log(`Seeded lastHandledSha to ${sha.slice(0, 10)}`);
    }
  }

  async function syncExternalPauseFlag() {
    const persisted = await loadPersistedModel();

    // SAFETY: Only a resume for this failed run may clear the automatic pause.
    const failure = persisted.history?.at(-1);

    const resumedAfterPause =
      model.phase.kind === "paused" &&
      persisted.phase.kind === "idle" &&
      failure?.sha === model.lastFailedSha &&
      failure?.finishedAtMs === model.phase.pausedAtMs;

    if (persisted.pausedByOwner && !model.pausedByOwner) {
      await dispatch({
        type: "pause",
        reason: persisted.pausedReason ?? "Paused by owner",
        nowMs: now(),
      });
    } else if (
      !persisted.pausedByOwner &&
      (model.pausedByOwner ||
        ((model.phase.kind === "idle" || resumedAfterPause) &&
          persisted.lastFailedSha === null &&
          model.lastFailedSha !== null))
    ) {
      await dispatch({ type: "resume", nowMs: now() });
    }
  }

  async function tick() {
    await syncExternalPauseFlag();
    const sha = await fetchRemoteMainSha();

    // INVARIANT: Preserve a resume that arrived while fetching main.
    if (model.phase.kind === "paused") await syncExternalPauseFlag();

    await dispatch({ type: "main_observed", sha, nowMs: now() });
  }

  async function waitForIdleWork() {
    await chain;

    while (activePrepare || activePublish || ciCheckInFlight) {
      await Promise.allSettled(
        [activePrepare?.promise, activePublish?.promise].filter(Boolean),
      );
      await chain;

      if (ciCheckInFlight) {
        await new Promise((r) => setTimeout(r, 10));
      }
    }
  }

  return {
    init,
    tick,
    dispatch,
    waitForIdleWork,
    getModel: () => model,
    isPreparing: () => activePrepare !== null,
    isPublishing: () => activePublish !== null,
  };
}

async function runDryRun(config, explicitCommit) {
  const commit =
    explicitCommit ?? (await defaultFetchRemoteMainSha(config.repoRoot));

  const [ciVerdict, planResult] = await Promise.all([
    evaluateMainCi({
      root: config.repoRoot,
      commit,
    }),
    execFileAsync(
      config.nodePath,
      [
        join(config.repoRoot, "scripts", "release-channel-plan.mjs"),
        "--platforms",
        "none",
        "--json",
      ],
      {
        cwd: config.repoRoot,
        timeout: 120_000,
        maxBuffer: 16 * 1024 * 1024,
      },
    ),
  ]);

  const plan = parseJsonTail(planResult.stdout, "release-channel-plan");
  const allowed = new Set(AUTO_RELEASE_CHANNELS);

  const selected = (plan.channels ?? [])
    .filter((ch) => allowed.has(ch.id) && ch.status === "required")
    .map((ch) => ({
      id: ch.id,
      route: ch.route ?? null,
      baseline: ch.baseline ?? null,
      reason: ch.reason,
    }));

  const skipped = (plan.channels ?? [])
    .filter((ch) => allowed.has(ch.id) && ch.status !== "required")
    .map((ch) => ({
      id: ch.id,
      status: ch.status,
      reason: ch.reason,
    }));

  return {
    commit,
    version: plan.version,
    ci: ciVerdict,
    wouldShip: selected,
    skipped,
    overlaysPresent: {
      hostSigningOverlay: existsSync(config.hostSigningOverlay),
      relayAssetOverlay: existsSync(config.relayAssetOverlay),
    },
  };
}

async function installLaunchd(config, { seed = true } = {}) {
  await mkdir(dirname(config.launchdPlistPath), { recursive: true });
  await mkdir(dirname(config.logPath), { recursive: true });
  await mkdir(config.stateDir, { recursive: true, mode: 0o700 });

  if (seed) {
    const model = await loadState(config.stateDir);

    if (!model.lastHandledSha) {
      const sha = await defaultFetchRemoteMainSha(config.repoRoot);
      await saveState(config.stateDir, {
        ...model,
        lastHandledSha: sha,
        observedMainSha: sha,
      });
    }
  }

  const plist = buildLaunchAgentPlist(config);
  await writeAtomicRecord(config.launchdPlistPath, plist);
  await execFileAsync("/usr/bin/plutil", ["-lint", config.launchdPlistPath]);

  const uid = process.getuid();
  const domain = `gui/${uid}`;

  await execFileAsync("/bin/launchctl", [
    "bootout",
    `${domain}/${config.launchdLabel}`,
  ]).catch(() => undefined);
  await execFileAsync("/bin/launchctl", [
    "bootstrap",
    domain,
    config.launchdPlistPath,
  ]);

  return {
    installed: true,
    label: config.launchdLabel,
    plistPath: config.launchdPlistPath,
    logPath: config.logPath,
    stateDir: config.stateDir,
    laneDir: config.laneDir,
  };
}

async function uninstallLaunchd(config) {
  const uid = process.getuid();
  await execFileAsync("/bin/launchctl", [
    "bootout",
    `gui/${uid}/${config.launchdLabel}`,
  ]).catch(() => undefined);
  await rm(config.launchdPlistPath, { force: true });

  return { uninstalled: true, label: config.launchdLabel };
}

function parsePositiveInt(raw, flagName) {
  const num = Number(raw);

  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new Error(`Expected positive integer for ${flagName}`);
  }

  return num;
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      commit: { type: "string" },
      reason: { type: "string" },
      "debounce-ms": { type: "string" },
      "poll-ms": { type: "string" },
      "seed-current-main": { type: "boolean" },
      "no-seed": { type: "boolean" },
    },
  });

  const command = positionals[0] ?? "status";
  const config = defaultAutoReleaseConfig();

  if (values["debounce-ms"] !== undefined) {
    config.debounceMs = parsePositiveInt(
      values["debounce-ms"],
      "--debounce-ms",
    );
  }

  if (values["poll-ms"] !== undefined) {
    config.pollMs = parsePositiveInt(values["poll-ms"], "--poll-ms");
  }

  if (command === "status") {
    const model = await loadState(config.stateDir);
    const lock = await readJsonFile(daemonLockPath(config.stateDir));
    const alive = await isLockOwnerAlive(lock);

    const output = {
      daemonRunning: alive,
      pid: alive ? lock.pid : null,
      model,
    };

    process.stdout.write(JSON.stringify(output, null, 2) + "\n");

    return;
  }

  if (command === "dry-run") {
    const result = await runDryRun(config, values.commit);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");

    return;
  }

  if (command === "pause") {
    const current = await loadState(config.stateDir);

    const { model } = reduceAutoRelease(current, {
      type: "pause",
      reason: values.reason ?? "Paused by owner",
      nowMs: Date.now(),
    });

    await saveState(config.stateDir, model);
    process.stdout.write(JSON.stringify(model, null, 2) + "\n");

    return;
  }

  if (command === "resume") {
    const current = await loadState(config.stateDir);

    const { model } = reduceAutoRelease(current, {
      type: "resume",
      nowMs: Date.now(),
    });

    await saveState(config.stateDir, model);
    process.stdout.write(JSON.stringify(model, null, 2) + "\n");

    return;
  }

  if (command === "install-launchd") {
    const result = await installLaunchd(config, { seed: !values["no-seed"] });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");

    return;
  }

  if (command === "uninstall-launchd") {
    const result = await uninstallLaunchd(config);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");

    return;
  }

  if (command === "daemon") {
    const releaseLock = await acquireDaemonLock(config.stateDir);
    const runner = createAutoReleaseRunner({ config });
    let stopping = false;

    const shutdown = () => {
      stopping = true;
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

    try {
      await runner.init({
        seedCurrentMain: Boolean(values["seed-current-main"]),
      });

      while (!stopping) {
        try {
          await runner.tick();
        } catch (error) {
          process.stderr.write(
            `[${new Date().toISOString()}] Tick failed: ${error?.message ?? String(error)}\n`,
          );
        }

        if (stopping) break;
        await new Promise((r) => setTimeout(r, config.pollMs));
      }

      await runner.waitForIdleWork();
    } finally {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      await releaseLock();
    }

    return;
  }

  throw new Error(
    `Unknown command "${command}". Use: daemon | dry-run | status | pause | resume | install-launchd | uninstall-launchd`,
  );
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  main().catch((error) => {
    process.stderr.write(`${error?.message ?? String(error)}\n`);
    process.exitCode = 1;
  });
}
