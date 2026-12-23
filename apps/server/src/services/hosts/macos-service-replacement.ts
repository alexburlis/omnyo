import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, posix } from "node:path";
import type { HostDaemonOnlineRpcCommand } from "@omnyo/host-daemon-contract";
import { execPortableFile } from "@omnyo/process-utils";
import { z } from "zod";
import type { ServerAppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  maintenanceAdmissionReserved,
  reserveMaintenanceAdmission,
} from "../maintenance/admission.js";
import {
  isServerMoveFrozen,
  setMaintenanceFrozen,
} from "../server-move/freeze-state.js";
import {
  isHostUpdateDraining,
  isServerRestartDraining,
  reserveServerUpdateDrain,
} from "../system/server-update-drain.js";
import { countRunningThreadsForAppUpdate } from "../threads/thread-runtime-display.js";
import { isMacosLaunchAgentRepairPending } from "./macos-permission-catcher.js";
import { resolvePrimaryHostId } from "./primary-host.js";

const bundle = "/Applications/Omnyo.app";

const executable = bundle + "/Contents/MacOS/Omnyo";

const label = "app.omnyo.private-coordinator";

const requirement =
  'anchor apple generic and identifier "dev.omnyo.beta" and certificate leaf[subject.OU] = "Z7T4C33A35"';

const definition = z.object({
  Label: z.literal(label),
  KeepAlive: z.literal(true),
  Program: z.never().optional(),
  ProgramArguments: z.array(z.string().min(1)),
  EnvironmentVariables: z
    .object({ ELECTRON_RUN_AS_NODE: z.literal("1") })
    .strict(),
});

export function matchesCoordinatorJob({
  print,
  plistPath,
  dataDir,
  argv,
  pid,
}: {
  print: string;
  plistPath: string;
  dataDir: string;
  argv: string[];
  pid: number;
}): boolean {
  const fields = new Set(print.split("\n"));
  const separator = argv[2] === "--caffeinate-s" ? 3 : 2;
  const data = argv.indexOf("--data-dir");

  return (
    Number.isSafeInteger(pid) &&
    pid > 1 &&
    fields.has("\tpath = " + plistPath) &&
    fields.has("\ttype = LaunchAgent") &&
    fields.has("\tstate = running") &&
    fields.has("\tpid = " + String(pid)) &&
    fields.has("\tprogram = " + executable) &&
    fields.has("\t\tELECTRON_RUN_AS_NODE => 1") &&
    /^\tproperties = keepalive(?: \||$)/mu.test(print) &&
    argv[0] === executable &&
    argv[1] === posix.join(dataDir, "bin", "launchd-supervisor.mjs") &&
    argv[separator] === "--" &&
    posix.isAbsolute(argv[separator + 1] ?? "") &&
    posix.isAbsolute(argv[separator + 2] ?? "") &&
    argv[separator + 1]?.endsWith("/node") === true &&
    argv[separator + 2]?.endsWith("/omnyo-app.js") === true &&
    data === separator + 3 &&
    argv
      .slice(data + 2)
      .every((arg, index) =>
        index % 2 === 0
          ? [
              "--server-bind-host",
              "--server-port",
              "--host-daemon-port",
            ].includes(arg)
          : !arg.startsWith("--"),
      ) &&
    (argv.length - data) % 2 === 0 &&
    argv[data + 1] === dataDir &&
    argv.filter((arg) => arg === "--data-dir" || arg.startsWith("--data-dir="))
      .length === 1 &&
    !argv.some((arg) => /[\r\n]/u.test(arg)) &&
    print.includes("\n\targuments = {\n\t\t" + argv.join("\n\t\t") + "\n\t}\n")
  );
}

// INVARIANT: The old executable may be unlinked. Only the public updater’s moved image qualifies.
export function mappedServiceImage(
  output: string,
  pid: number,
  installed: { dev: bigint; ino: bigint },
) {
  if (
    !output.startsWith("p" + String(pid) + "\n") ||
    output.match(/^p\d+$/gmu)?.length !== 1
  )
    return "unknown";

  const files = output
    .split(/^ftxt$/mu)
    .slice(1)
    .filter((record) => /^n.*\.app\/Contents\/MacOS\/Omnyo$/mu.test(record));

  const file = files[0];

  if (files.length !== 1 || !file) return "unknown";

  const device = /^D(0x[\da-f]+)$/imu.exec(file)?.[1];
  const inode = /^i(\d+)$/mu.exec(file)?.[1];
  const path = /^n(.+)$/mu.exec(file)?.[1];

  if (!device || !inode || !path || BigInt(device) !== installed.dev)
    return "unknown";

  if (BigInt(inode) === installed.ino)
    return path === executable ? "current" : "unknown";

  return /^\/private\/var\/folders\/[^/\n]+\/[^/\n]+\/T\/dev\.omnyo\.beta\.ShipIt\.[a-zA-Z0-9]+\/Omnyo\.app\/Contents\/MacOS\/Omnyo$/u.test(
    path,
  )
    ? "replaced"
    : "unknown";
}

export async function availableLaunchTargets(argv: string[]) {
  const offset = argv[2] === "--caffeinate-s" ? 4 : 3;
  const paths = [argv[1], argv[offset], argv[offset + 1]];

  const results = await Promise.all(
    paths.map(async (path, index) => {
      if (!path || !isAbsolute(path)) return false;

      try {
        const [file] = await Promise.all([
          stat(path),
          access(path, index === 1 ? constants.X_OK : constants.R_OK),
        ]);

        return file.isFile();
      } catch {
        return false;
      }
    }),
  );

  return results.every(Boolean);
}

async function run(
  command: string,
  args: string[],
  signal: AbortSignal,
  timeout = 5_000,
) {
  const { stdout } = await execPortableFile(command, args, {
    cwd: "/",
    env: {},
    maxBuffer: 4 * 1024 * 1024,
    timeout,
    signal,
  });

  return stdout;
}

function missing(error: NodeJS.ErrnoException) {
  if (error.code === "ENOENT") return null;
  throw error;
}

async function installed() {
  const file = await lstat(executable, { bigint: true }).catch(missing);

  return file?.isFile() ? String(file.dev) + ":" + String(file.ino) : null;
}

async function inspect(
  dataDir: string,
  signal: AbortSignal,
): Promise<number | "current" | null> {
  const uid = process.getuid?.();

  if (!uid) return null;
  const path = posix.join(homedir(), "Library/LaunchAgents", label + ".plist");
  const info = await lstat(path).catch(missing);

  if (!info?.isFile() || info.uid !== uid || (info.mode & 0o022) !== 0)
    return null;

  const [output, print, table, canonical] = await Promise.all([
    run("/usr/bin/plutil", ["-convert", "json", "-o", "-", path], signal),
    run(
      "/bin/launchctl",
      ["print", "gui/" + String(uid) + "/" + label],
      signal,
    ),
    run("/bin/ps", ["-axo", "pid=,ppid="], signal),
    realpath(executable),
    access(executable, constants.X_OK),
  ]);

  const plist = definition.safeParse(JSON.parse(output));
  const pid = Number(/^\tpid = (\d+)$/mu.exec(print)?.[1]);

  if (
    canonical !== executable ||
    !plist.success ||
    !matchesCoordinatorJob({
      print,
      plistPath: path,
      dataDir,
      argv: plist.data.ProgramArguments,
      pid,
    })
  )
    return null;

  const parents = new Map<number, number>();

  for (const row of table.matchAll(/^[ \t]*(\d+)[ \t]+(\d+)[ \t]*$/gmu))
    parents.set(Number(row[1]), Number(row[2]));
  let cursor = process.pid;

  for (let depth = 0; cursor !== pid && depth < 32; depth++)
    cursor = parents.get(cursor) ?? 0;

  if (cursor !== pid || parents.get(pid) !== 1) return null;

  const [mapped, file] = await Promise.all([
    run(
      "/usr/sbin/lsof",
      ["-nP", "-a", "-p", String(pid), "-d", "txt", "-F", "Dfin"],
      signal,
    ),
    lstat(executable, { bigint: true }),
  ]);

  const image = mappedServiceImage(mapped, pid, file);

  if (image === "current") return "current";

  if (
    image !== "replaced" ||
    !(await availableLaunchTargets(plist.data.ProgramArguments))
  )
    return null;

  return pid;
}

const operations = {
  installed,
  inspect,
  verify: async (signal: AbortSignal) => {
    await run(
      "/usr/bin/codesign",
      ["--verify", "--deep", "--strict", "-R=" + requirement, bundle],
      signal,
      60_000,
    );
  },
  terminate: (pid: number) => {
    process.kill(pid, "SIGTERM");
  },
};

type AdmissionCommand = Extract<
  HostDaemonOnlineRpcCommand,
  {
    type: "runtime_update.acquire" | "runtime_update.release";
  }
>;

const pendingWorkerRelease = new WeakMap<
  ServerAppDeps["db"],
  { ownerId: string; hostId: string; warned?: boolean }
>();

type RepairPhase =
  | { kind: "idle" }
  | { kind: "checking"; promise: Promise<void>; stopRequested: boolean }
  | {
      kind: "awaiting-exit";
      timer: ReturnType<typeof setTimeout>;
      releaseHolds: () => Promise<void>;
    }
  | { kind: "releasing"; promise: Promise<void> }
  | { kind: "stopped" };

export function createMacosServiceRepair(
  deps: Pick<ServerAppDeps, "db" | "hub" | "config" | "logger" | "appUpdate">,
  hostId: string,
  admission: (command: AdmissionCommand) => Promise<void>,
  serverIdle: () => boolean,
  effects = operations,
) {
  const { db, hub, logger } = deps;
  const lifetime = new AbortController();

  let last: { key: string; state: "current" | "retry" | "exhausted" } | null =
    null;

  let uncertain: { key: string; retryAt: number } | undefined;
  let phase: RepairPhase = { kind: "idle" };

  function idle(sessionId: string) {
    return (
      !lifetime.signal.aborted &&
      !isServerMoveFrozen(db) &&
      !isHostUpdateDraining(deps, hostId) &&
      !isMacosLaunchAgentRepairPending(db, hostId) &&
      resolvePrimaryHostId(deps) === hostId &&
      hub.getDaemonSessionIdForHost(hostId) === sessionId &&
      hub.getDaemonPlatformForHost(hostId) === "darwin" &&
      serverIdle() &&
      countRunningThreadsForAppUpdate(deps) === 0
    );
  }

  async function releaseWorker() {
    const hold = pendingWorkerRelease.get(db);

    if (!hold || hold.hostId !== hostId) return;

    try {
      await admission({
        type: "runtime_update.release",
        ownerId: hold.ownerId,
      });
    } catch (error) {
      if (
        !(
          error instanceof ApiError &&
          error.body.code === "runtime_update_owner_mismatch"
        )
      ) {
        if (!hold.warned)
          logger.warn(
            "Waiting to release the macOS worker hold after reconnect",
          );
        hold.warned = true;

        return;
      }
    }

    if (pendingWorkerRelease.get(db) === hold) pendingWorkerRelease.delete(db);
  }

  function startReleasing(
    releaseHolds: () => Promise<void>,
    after: "idle" | "stopped",
  ): Promise<void> {
    const promise = releaseHolds().finally(() => {
      if (phase.kind === "releasing" && phase.promise === promise) {
        phase = { kind: after };
      }
    });

    phase = { kind: "releasing", promise };

    return promise;
  }

  async function check(now: number) {
    if (pendingWorkerRelease.has(db)) {
      if (hub.hasDaemonForHost(hostId)) await releaseWorker();

      return;
    }

    const key = await effects.installed();

    if (
      !key ||
      (uncertain?.key === key && now < uncertain.retryAt) ||
      (last?.key === key && last.state !== "retry") ||
      lifetime.signal.aborted
    )
      return;
    const sessionId = hub.getDaemonSessionIdForHost(hostId);

    if (
      !sessionId ||
      maintenanceAdmissionReserved(db) ||
      !idle(sessionId) ||
      isServerRestartDraining(db)
    )
      return;

    uncertain = { key, retryAt: now + 15 * 60_000 };
    const pid = await effects.inspect(deps.config.dataDir, lifetime.signal);

    if (pid === null) return;

    if (pid === "current") {
      uncertain = undefined;
      last = { key, state: "current" };

      return;
    }

    await effects.verify(lifetime.signal);
    uncertain = undefined;

    if (!idle(sessionId) || maintenanceAdmissionReserved(db)) return;
    const reservation = await deps.appUpdate.tryReserveServiceRestart();

    if (reservation.kind !== "reserved") return;

    const releases = [reservation.release];
    let releasePromise: Promise<void> | undefined;

    const releaseHolds = () => {
      releasePromise ??= (async () => {
        try {
          await releaseWorker();
        } finally {
          for (const release of releases.reverse()) release();
        }
      })();

      return releasePromise;
    };

    let awaitingExit = false;

    try {
      if (
        !idle(sessionId) ||
        isServerRestartDraining(db) ||
        maintenanceAdmissionReserved(db)
      )
        return;

      const ownerId = randomUUID();
      releases.push(
        reserveMaintenanceAdmission(db),
        reserveServerUpdateDrain(db, "macos-service-repair"),
      );
      pendingWorkerRelease.set(db, { ownerId, hostId });

      try {
        await admission({
          type: "runtime_update.acquire",
          ownerId,
          closePluginLeases: [],
        });
      } catch (error) {
        // INVARIANT: A lost response can leave the worker holding this owner's reservation.
        if (
          error instanceof ApiError &&
          ["runtime_update_busy", "runtime_update_held"].includes(
            error.body.code,
          )
        ) {
          pendingWorkerRelease.delete(db);

          return;
        }

        throw error;
      }

      const supervisor = await effects.inspect(
        deps.config.dataDir,
        lifetime.signal,
      );

      if (
        supervisor !== pid ||
        (await effects.installed()) !== key ||
        !idle(sessionId)
      )
        return;

      // INVARIANT: KeepAlive relaunches this job after graceful shutdown without rewriting or unloading its plist.
      setMaintenanceFrozen(db, true);
      releases.push(() => setMaintenanceFrozen(db, false));
      last = { key, state: last?.key === key ? "exhausted" : "retry" };
      effects.terminate(pid);

      const timer = setTimeout(() => {
        if (phase.kind !== "awaiting-exit" || phase.timer !== timer) return;
        logger.warn(
          "The macOS supervisor did not exit after an idle restart request",
        );
        void startReleasing(releaseHolds, "idle");
      }, 60_000);

      timer.unref();
      phase = { kind: "awaiting-exit", timer, releaseHolds };
      awaitingExit = true;
    } finally {
      if (!awaitingExit) await releaseHolds();
    }
  }

  return {
    maybeRun(now = Date.now()) {
      if (phase.kind === "checking") return phase.promise;

      if (phase.kind !== "idle" || lifetime.signal.aborted) return;

      const promise = check(now)
        .catch(() => {
          if (!lifetime.signal.aborted)
            logger.warn(
              "Could not verify or restart the updated macOS service",
            );
        })
        .finally(() => {
          if (phase.kind === "checking" && phase.promise === promise) {
            phase = phase.stopRequested
              ? { kind: "stopped" }
              : { kind: "idle" };
          }
        });

      phase = { kind: "checking", promise, stopRequested: false };

      return promise;
    },
    async stop() {
      lifetime.abort();

      if (phase.kind === "checking") {
        phase.stopRequested = true;
        await phase.promise;
      }

      if (phase.kind === "awaiting-exit") {
        clearTimeout(phase.timer);
        await startReleasing(phase.releaseHolds, "stopped");

        return;
      }

      if (phase.kind === "releasing") {
        await phase.promise;
      }

      phase = { kind: "stopped" };
    },
  };
}
