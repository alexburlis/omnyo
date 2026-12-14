import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  HOST_ID_FILE_NAME,
  type MacosWorkerSetupPhase,
} from "@omnyo/host-daemon-contract";
import { writeAtomicJson } from "./lib/atomic-json.js";
import {
  currentMode,
  bundleForMode,
  installedApp,
  installWorkerApp,
} from "./macos-worker-app.js";
import {
  consoleActive,
  confirmSetup,
  guideProtectedFolders,
  guideSpotlight,
  showSetupProblem,
  showSetupResult,
  verifyWorkerChild,
} from "./macos-worker-guidance.js";
import {
  inspectWorkerService,
  startWorkerSwitch,
  workerDigest,
  type WorkerProfile,
} from "./macos-worker-service.js";
import type { ServerMoveService } from "./server-move/service.js";

const mode = z.enum(["worker", "desktop"]).default(currentMode);

const recordSchema = z.object({
  binding: z.string(),
  step: z.discriminatedUnion("phase", [
    z.object({
      phase: z.enum([
        "available",
        "confirm",
        "installing",
        "permissions",
        "limited",
        "repairNeeded",
      ]),
    }),
    z.object({ phase: z.literal("waitingForIdle"), mode, expires: z.number() }),
    z.object({
      phase: z.literal("switching"),
      mode,
      id: z.uuid(),
      digest: z.string(),
      expires: z.number(),
    }),
    z.object({ phase: z.literal("spotlight"), folders: z.string() }),
    z.object({
      phase: z.literal("complete"),
      folders: z.string(),
      spotlight: z.string(),
    }),
  ]),
});

type Step = z.infer<typeof recordSchema>["step"];

export interface MacosWorkerSetup {
  phase(): MacosWorkerSetupPhase;
  request(): boolean;
  connected(): void;
}

interface SetupDependencies {
  serverMove: Pick<
    ServerMoveService,
    | "tryAcquireRuntimeUpdateHold"
    | "releaseRuntimeUpdateHold"
    | "restoreRuntimeUpdateHold"
  >;
  connected: () => boolean;
  warn: (message: string) => void;
}

const actions = {
  consoleActive,
  installedApp,
  installWorkerApp,
  confirmSetup,
  guideProtectedFolders,
  guideSpotlight,
  showSetupProblem,
  showSetupResult,
  verifyWorkerChild,
  inspectWorkerService,
  startWorkerSwitch,
};

export async function createMacosWorkerSetup(
  args: Omit<WorkerProfile, "port" | "uid"> &
    SetupDependencies & { port: number | undefined },
) {
  const uid = process.getuid?.();
  const prefix = process.env.OMNYO_APP_NPM_PREFIX;

  if (process.platform !== "darwin" || !uid || !args.port || !prefix)
    return undefined;

  try {
    if (prefix !== join(await realpath(args.dataDir), "npm")) return undefined;

    return await workerSetup(
      {
        dataDir: args.dataDir,
        hostId: args.hostId,
        serverUrl: args.serverUrl,
        uid,
        port: args.port,
      },
      args,
    );
  } catch {
    args.warn("Could not load guided Mac setup for this installation.");

    return undefined;
  }
}

async function optionalFile(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
}

export async function workerSetup(
  profile: WorkerProfile,
  deps: SetupDependencies,
  effects = actions,
): Promise<MacosWorkerSetup> {
  const { dataDir, hostId, serverUrl, uid } = profile;
  const portFile = await lstat(join(dataDir, "host-daemon-port"));

  if (!portFile.isFile() || portFile.uid !== uid)
    throw new Error("Unowned worker profile");

  const binding = workerDigest(
    JSON.stringify([
      uid,
      dataDir,
      hostId,
      new URL(serverUrl).href,
      profile.port,
      portFile.ino,
      portFile.birthtimeMs,
    ]),
  );

  const owner = "mac-setup:" + binding;
  const file = join(dataDir, "macos-worker-setup.json");
  const request = join(dataDir, "macos-setup-request.json");
  const directory = (id: string) => join(dataDir, "macos-service-" + id);
  let step: Step = { phase: "available" };
  let active = false;
  let timer: NodeJS.Timeout | undefined;
  const previous = await optionalFile(file);

  if (previous !== null) {
    try {
      const record = recordSchema.parse(JSON.parse(previous));

      if (record.binding === binding) step = record.step;
    } catch {
      step = { phase: "repairNeeded" };
    }
  }

  if (step.phase === "installing") step = { phase: "confirm" };
  const handoff = await optionalFile(request);

  if (handoff !== null) {
    const info = await lstat(request);

    if (info.uid === uid && info.isFile() && (info.mode & 0o077) === 0) {
      await unlink(request);

      const parsed = z
        .object({ hostId: z.literal(hostId), serverUrl: z.string().url() })
        .strict()
        .safeParse(JSON.parse(handoff));

      if (
        step.phase === "available" &&
        parsed.success &&
        new URL(parsed.data.serverUrl).href === new URL(serverUrl).href &&
        info.mtimeMs >= portFile.mtimeMs &&
        Date.now() - info.mtimeMs < 10 * 60_000
      )
        step = { phase: "confirm" };
    }
  }

  let held = false;
  let launchedHere = false;

  if (step.phase === "switching") {
    const decided = await lstat(join(directory(step.id), "decision")).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      },
    );

    if (
      decided ||
      step.expires <= Date.now() ||
      !deps.serverMove.restoreRuntimeUpdateHold(owner)
    )
      step = { phase: "repairNeeded" };
    else {
      held = true;
      schedule(step.expires - Date.now() + 100);
    }
  }

  function release() {
    if (!held) return;
    deps.serverMove.releaseRuntimeUpdateHold(owner);
    held = false;
  }

  async function save(next: Step) {
    await writeAtomicJson(file, { binding, step: next }, { sync: true });
    step = next;
  }

  function schedule(milliseconds: number) {
    clearTimeout(timer);
    timer = setTimeout(resume, milliseconds);
    timer.unref();
  }

  async function advance(current: Step): Promise<void> {
    switch (current.phase) {
      case "confirm": {
        const choice = await effects.confirmSetup(serverUrl);

        if (!choice) return save({ phase: "limited" });

        if (
          choice === "worker" ||
          !(await effects.installedApp(bundleForMode(choice)))
        ) {
          await save({ phase: "installing" });
          await effects.installWorkerApp(choice);
        }

        await save({
          phase: "waitingForIdle",
          mode: choice,
          expires: Date.now() + 24 * 60 * 60_000,
        });

        return advance(step);
      }

      case "waitingForIdle": {
        if (Date.now() >= current.expires)
          return save({ phase: "repairNeeded" });

        if (!deps.connected()) return;

        if (!deps.serverMove.tryAcquireRuntimeUpdateHold(0, owner)) {
          schedule(5000);

          return;
        }

        held = true;
        const plan = await effects.inspectWorkerService(profile, current.mode);

        const [installed, recordedHost, recordedPort] = await Promise.all([
          lstat(join(dataDir, "host-daemon-port")),
          readFile(join(dataDir, HOST_ID_FILE_NAME), "utf8"),
          readFile(join(dataDir, "host-daemon-port"), "utf8"),
        ]);

        if (
          recordedHost.trim() !== hostId ||
          recordedPort.trim() !== String(profile.port) ||
          installed.ino !== portFile.ino ||
          installed.birthtimeMs !== portFile.birthtimeMs
        )
          throw new Error("Worker installation changed");

        if (
          !deps.connected() ||
          !deps.serverMove.tryAcquireRuntimeUpdateHold(0, owner)
        ) {
          release();
          schedule(5000);

          return;
        }

        if (!plan.active) {
          const id = randomUUID();
          await save({
            phase: "switching",
            mode: current.mode,
            id,
            digest: workerDigest(plan.after),
            expires: Date.now() + 120_000,
          });
          await effects.startWorkerSwitch(profile, plan, directory(id));
          launchedHere = true;

          schedule(125_000);

          return;
        }

        await effects.verifyWorkerChild(dataDir);
        release();
        await save({ phase: "permissions" });

        return advance(step);
      }

      case "switching": {
        if (Date.now() >= current.expires)
          throw new Error("Service switch timed out");

        if (launchedHere) return;
        const plan = await effects.inspectWorkerService(profile, current.mode);

        if (
          !plan.active ||
          !deps.connected() ||
          workerDigest(plan.before) !== current.digest
        )
          throw new Error("Service switch was not confirmed");
        await effects.verifyWorkerChild(dataDir);

        if (!deps.connected() || Date.now() >= current.expires)
          throw new Error("Confirmation expired");
        await mkdir(join(directory(current.id), "decision"), { mode: 0o700 });
        clearTimeout(timer);
        release();
        await save({ phase: "permissions" });

        return advance(step);
      }

      case "permissions":
        await save({
          phase: "spotlight",
          folders: await effects.guideProtectedFolders(),
        });

        return advance(step);
      case "spotlight": {
        const spotlight = await effects.guideSpotlight(dataDir).catch(() => {
          deps.warn(
            "Could not finish optional Spotlight setup. Review exclusions in System Settings.",
          );

          return "unverified";
        });

        await save({ phase: "complete", folders: current.folders, spotlight });
        void effects
          .showSetupResult(current.folders, spotlight, hostId)
          .catch(() => deps.warn("Could not display the Mac setup summary."));

        return;
      }

      case "installing":
      case "complete":
      case "available":
      case "limited":
      case "repairNeeded":
        return;
    }
  }

  function resume() {
    if (active || (!deps.connected() && step.phase !== "switching")) return;
    active = true;
    void advance(step)
      .catch(async () => {
        const failed = step.phase;
        deps.warn("Guided Mac setup stopped during " + failed);

        if (
          step.phase === "switching" &&
          step.expires > Date.now() &&
          timer !== undefined
        ) {
          schedule(step.expires - Date.now() + 100);

          return;
        }

        release();
        await save({ phase: "repairNeeded" });

        if (failed !== "switching")
          await effects.showSetupProblem(
            failed === "installing"
              ? "Omnyo couldn’t install the public Mac app. Install the current signed release in Applications, then retry."
              : "Omnyo couldn’t finish this step. Check that the signed app is in Applications and background items are allowed in System Settings.",
          );
      })
      .catch(() => {
        step = { phase: "repairNeeded" };
        deps.warn("Mac setup requires local attention.");
      })
      .finally(() => {
        active = false;
      });
  }

  return {
    phase: () =>
      step.phase === "complete" && step.folders === "unverified"
        ? "unverified"
        : step.phase,
    connected: resume,
    request: () => {
      if (!deps.connected() || !effects.consoleActive()) return false;

      if (
        !active &&
        ["available", "limited", "complete", "repairNeeded"].includes(
          step.phase,
        )
      ) {
        clearTimeout(timer);
        timer = undefined;
        launchedHere = false;
        step = { phase: "confirm" };
        resume();
      }

      return true;
    },
  };
}
