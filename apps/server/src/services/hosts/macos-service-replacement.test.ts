import { ApiError } from "../../errors.js";
import { eq } from "drizzle-orm";
import { threads } from "@omnyo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  seedPrimaryHost,
  seedSession,
  seedThreadFixture,
} from "../../../test/helpers/seed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../../test/helpers/test-app.js";
import {
  reserveMaintenanceAdmission,
  maintenanceAdmissionReserved,
} from "../maintenance/admission.js";
import {
  scheduleMacosLaunchAgentRepairWhenIdle,
  stopMacosLaunchAgentRepairs,
} from "./macos-launch-agent-repair.js";
import { isServerRestartDraining } from "../system/server-update-drain.js";
import {
  isMaintenanceFrozen,
  setServerMoveFrozen,
} from "../server-move/freeze-state.js";
import {
  createMacosServiceRepair,
  matchesCoordinatorJob,
  mappedServiceImage,
  availableLaunchTargets,
} from "./macos-service-replacement.js";

const executable = "/Applications/Omnyo.app/Contents/MacOS/Omnyo";

const dataDir = "/Users/test/.omnyo";

const supervisor = dataDir + "/bin/launchd-supervisor.mjs";

const args = [
  executable,
  supervisor,
  "--caffeinate-s",
  "--",
  "/bin/node",
  "/app/omnyo-app.js",
  "--data-dir",
  dataDir,
  "--server-bind-host",
  "127.0.0.1",
  "--server-port",
  "1234",
  "--host-daemon-port",
  "5678",
];

const label = "app.omnyo.private-coordinator";

const plistPath = "/Users/test/Library/LaunchAgents/" + label + ".plist";

const job = [
  "\tpath = " + plistPath,
  "\ttype = LaunchAgent",
  "\tstate = running",
  "\tprogram = " + executable,
  "\targuments = {",
  ...args.map((arg) => "\t\t" + arg),
  "\t}",
  "\t\tELECTRON_RUN_AS_NODE => 1",
  "\tpid = 42",
  "\tproperties = keepalive | runatload | inferred program",
].join("\n");

const loaded =
  "p42\nftxt\nD0x10\ni799\nn/private/var/folders/ab/cd/T/dev.omnyo.beta.ShipIt.XyZ00123/Omnyo.app/Contents/MacOS/Omnyo\n";

describe("macOS coordinator ownership", () => {
  it("only accepts the running, supervised KeepAlive job for this profile", () => {
    const matches = (print: string, argv = args) =>
      matchesCoordinatorJob({ print, plistPath, dataDir, argv, pid: 42 });

    expect(matches(job)).toBe(true);

    for (const bad of [
      job.replace("pid = 42", "pid = 41"),
      job.replace("keepalive", "runatload"),
      job.replace(plistPath, "/wrong.plist"),
      job.replace(executable, "/wrong"),
      job.replace("=> 1", "=> 0"),
    ])
      expect(matches(bad)).toBe(false);

    for (const bad of [
      args.slice(1),
      [...args, "--extra"],
      args.map((v) => (v === supervisor ? "/tmp/launchd-supervisor.mjs" : v)),
      args.map((v) => (v === dataDir ? "/different" : v)),
    ])
      expect(
        matches(job.replace(args.join("\n\t\t"), bad.join("\n\t\t")), bad),
      ).toBe(false);
  });

  it("requires both scripts and an executable node before handing off", async () => {
    const valid = [
      executable,
      import.meta.filename,
      "--",
      process.execPath,
      import.meta.filename,
    ];

    expect(await availableLaunchTargets(valid)).toBe(true);

    for (const index of [1, 3, 4]) {
      const bad = [...valid];
      bad[index] = "/absent/service-target";
      expect(await availableLaunchTargets(bad)).toBe(false);
      bad[index] = import.meta.dirname;
      expect(await availableLaunchTargets(bad)).toBe(false);
    }
  });

  it("requires a different mapped inode from the public updater for the exact pid", () => {
    const installed = { dev: 16n, ino: 800n };
    expect(mappedServiceImage(loaded, 42, installed)).toBe("replaced");
    expect(
      mappedServiceImage(
        "p42\nftxt\nD0x10\ni800\nn" + executable + "\n",
        42,
        installed,
      ),
    ).toBe("current");
    expect(mappedServiceImage(loaded, 42, { ...installed, ino: 799n })).toBe(
      "unknown",
    );

    for (const bad of [
      "",
      loaded.replace("p42", "p41"),
      loaded + loaded,
      loaded.replace("beta", "private"),
      loaded.replace("Omnyo.app", "OmnyoWorker.app"),
      loaded.replace("i799", "i???"),
    ])
      expect(mappedServiceImage(bad, 42, installed)).toBe("unknown");
  });
});

let harness: TestAppHarness | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.cleanup();
  harness = undefined;
});

function deferred() {
  let resolve = () => {};

  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });

  return { promise, resolve };
}

async function setup() {
  harness = await createTestAppHarness();
  const { deps } = harness;

  const { host, thread } = seedThreadFixture(harness, {
    session: { platform: "darwin" },
    thread: { status: "idle" },
  });

  seedPrimaryHost(deps, host.id);

  const admission = vi.fn(
    async (_command: { type: string; ownerId: string }) => {},
  );

  const check = {
    installed: vi.fn(async () => "16:800"),
    inspect: vi.fn(async (): Promise<number | "current" | null> => 42),
    verify: vi.fn(async () => {}),
    terminate: vi.fn(),
  };

  const serverIdle = vi.fn(
    () =>
      !deps.db
        .select({ id: threads.id })
        .from(threads)
        .where(eq(threads.status, "active"))
        .get(),
  );

  const repair = createMacosServiceRepair(
    deps,
    host.id,
    admission,
    serverIdle,
    check,
  );

  const setStatus = (status: "active" | "idle") =>
    deps.db
      .update(threads)
      .set({ status })
      .where(eq(threads.id, thread.id))
      .run();

  return { deps, repair, check, setStatus, admission, serverIdle, host };
}

describe("automatic coordinator repair", () => {
  it("defers while chats, moves, updates, or worker activity block idle repair", async () => {
    const { deps, repair, check, setStatus, admission } = await setup();
    const release = reserveMaintenanceAdmission(deps.db);
    await repair.maybeRun();
    release();
    setStatus("active");
    await repair.maybeRun();
    setStatus("idle");
    setServerMoveFrozen(deps.db, true);
    await repair.maybeRun();
    setServerMoveFrozen(deps.db, false);
    vi.spyOn(deps.appUpdate, "tryReserveServiceRestart").mockResolvedValueOnce({
      kind: "updating",
    });
    await repair.maybeRun();
    expect(admission).not.toHaveBeenCalled();
    admission.mockRejectedValueOnce(
      new ApiError(409, "runtime_update_busy", "worker busy"),
    );
    await repair.maybeRun();
    expect(check.terminate).not.toHaveBeenCalled();
    expect(isServerRestartDraining(deps.db)).toBe(false);
    expect(admission).toHaveBeenCalledTimes(1);
    await repair.maybeRun();
    expect(check.terminate).toHaveBeenCalledExactlyOnceWith(42);
    expect(isServerRestartDraining(deps.db)).toBe(true);
    expect(maintenanceAdmissionReserved(deps.db)).toBe(true);
    expect(isMaintenanceFrozen(deps.db)).toBe(true);
    await repair.maybeRun();
    expect(check.terminate).toHaveBeenCalledTimes(1);
    await repair.stop();
  });

  it("yields to pending operator repair and to a busy maintenance sample", async () => {
    const { deps, repair, check, host, serverIdle } = await setup();
    scheduleMacosLaunchAgentRepairWhenIdle(deps, host.id);

    try {
      await repair.maybeRun();
      expect(check.inspect).not.toHaveBeenCalled();
    } finally {
      stopMacosLaunchAgentRepairs(deps.db);
    }

    serverIdle.mockReturnValueOnce(false);
    await repair.maybeRun();
    expect(check.inspect).not.toHaveBeenCalled();
    await repair.stop();
  });

  it("does not restart a current or unverified app and detects a later swap", async () => {
    const { repair, check, admission } = await setup();
    check.inspect.mockResolvedValueOnce("current");
    await repair.maybeRun();
    await repair.maybeRun();
    expect(check.inspect).toHaveBeenCalledTimes(1);
    check.installed.mockResolvedValue("16:801");
    check.verify.mockRejectedValueOnce(new Error("signature mismatch"));
    await repair.maybeRun();
    expect(admission).not.toHaveBeenCalled();
    check.installed.mockResolvedValue("16:802");
    await repair.maybeRun();
    expect(check.terminate).toHaveBeenCalledExactlyOnceWith(42);
    await repair.stop();
  });

  it("backs off on missing identity but rechecks the same app after uncertainty", async () => {
    const { repair, check } = await setup();
    check.inspect.mockResolvedValueOnce(null);
    await repair.maybeRun(0);
    await repair.maybeRun(60_000);
    expect(check.inspect).toHaveBeenCalledTimes(1);
    expect(check.terminate).not.toHaveBeenCalled();
    await repair.maybeRun(15 * 60_000);
    expect(check.terminate).toHaveBeenCalledExactlyOnceWith(42);
    await repair.stop();
  });

  it("releases the original hold after a worker reconnect before inspecting again", async () => {
    const { repair, check, deps, host, admission } = await setup();
    admission
      .mockImplementationOnce(async () => {
        seedSession(deps, host.id, {
          instanceId: "changed",
          platform: "darwin",
        });
      })
      .mockRejectedValueOnce(
        new ApiError(409, "runtime_update_busy", "offline"),
      );
    await repair.maybeRun();
    expect(check.terminate).not.toHaveBeenCalled();
    const previous = check.inspect.mock.calls.length;
    await repair.maybeRun();
    expect(check.inspect).toHaveBeenCalledTimes(previous);
    expect(admission.mock.calls.map(([cmd]) => cmd.type)).toEqual([
      "runtime_update.acquire",
      "runtime_update.release",
      "runtime_update.release",
    ]);
    expect(new Set(admission.mock.calls.map(([cmd]) => cmd.ownerId)).size).toBe(
      1,
    );
    await repair.maybeRun();
    expect(check.terminate).toHaveBeenCalledExactlyOnceWith(42);
    await repair.stop();
  });

  it("rechecks after acquiring the worker hold and releases only its own hold", async () => {
    const { deps, repair, check, setStatus, admission } = await setup();
    admission.mockImplementationOnce(async () => {
      setStatus("active");
    });
    await Promise.all([repair.maybeRun(), repair.maybeRun()]);
    expect(check.terminate).not.toHaveBeenCalled();
    expect(isServerRestartDraining(deps.db)).toBe(false);
    expect(admission.mock.calls.map(([cmd]) => cmd.type)).toEqual([
      "runtime_update.acquire",
      "runtime_update.release",
    ]);
    expect(admission.mock.calls[0]?.[0].ownerId).toBe(
      admission.mock.calls[1]?.[0].ownerId,
    );
    await repair.stop();
  });

  it("rejects a supervisor or bundle changed during verification", async () => {
    const { repair, check } = await setup();
    check.inspect.mockResolvedValueOnce(42).mockResolvedValueOnce(43);
    await repair.maybeRun();
    check.installed
      .mockResolvedValueOnce("16:800")
      .mockResolvedValueOnce("16:801");
    await repair.maybeRun();
    expect(check.inspect).toHaveBeenCalledTimes(4);
    expect(check.terminate).not.toHaveBeenCalled();
    await repair.stop();
  });

  it("does not retain admission after a refused shutdown", async () => {
    const { deps, repair, check } = await setup();
    const duringSignal = vi.fn();
    check.terminate.mockImplementationOnce(() => {
      duringSignal(isMaintenanceFrozen(deps.db));
      throw new Error("signal refused");
    });
    await repair.maybeRun();
    expect(duringSignal).toHaveBeenCalledWith(true);
    expect(maintenanceAdmissionReserved(deps.db)).toBe(false);
    expect(isMaintenanceFrozen(deps.db)).toBe(false);
    expect(isServerRestartDraining(deps.db)).toBe(false);
    await repair.maybeRun();
    expect(check.terminate).toHaveBeenCalledTimes(2);
    await repair.stop();
  });

  it("releases a stalled handoff and bounds retries for one replacement", async () => {
    const { deps, repair, check } = await setup();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        await repair.maybeRun();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(maintenanceAdmissionReserved(deps.db)).toBe(false);
        expect(isMaintenanceFrozen(deps.db)).toBe(false);
        expect(isServerRestartDraining(deps.db)).toBe(false);
      }

      expect(check.terminate).toHaveBeenCalledTimes(2);
      check.installed.mockResolvedValue("16:801");
      await repair.maybeRun();
      expect(check.terminate).toHaveBeenCalledTimes(3);
    } finally {
      await repair.stop();
      vi.useRealTimers();
    }
  });

  it("does not signal a supervisor after background work has stopped", async () => {
    const { repair, check } = await setup();
    const waiting = deferred();
    const resumed = deferred();
    check.verify.mockImplementationOnce(async () => {
      waiting.resolve();
      await resumed.promise;
    });
    const checkDone = repair.maybeRun();
    await waiting.promise;
    const stopped = repair.stop();
    resumed.resolve();
    await Promise.all([stopped, checkDone]);
    expect(check.terminate).not.toHaveBeenCalled();
  });

  it("keeps holds frozen when stopped while awaiting supervisor exit and clears uncertain on current", async () => {
    const { deps, repair, check, admission } = await setup();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      await repair.maybeRun();
      expect(check.terminate).toHaveBeenCalledOnce();
      expect(maintenanceAdmissionReserved(deps.db)).toBe(true);
      expect(isMaintenanceFrozen(deps.db)).toBe(true);
      expect(isServerRestartDraining(deps.db)).toBe(true);

      await repair.stop();
      expect(maintenanceAdmissionReserved(deps.db)).toBe(true);
      expect(isMaintenanceFrozen(deps.db)).toBe(true);
      expect(isServerRestartDraining(deps.db)).toBe(true);
      expect(admission).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "runtime_update.release" }),
      );

      await vi.advanceTimersByTimeAsync(60_000);
      expect(maintenanceAdmissionReserved(deps.db)).toBe(true);
    } finally {
      vi.useRealTimers();
    }

    const second = await setup();
    second.check.inspect.mockResolvedValueOnce("current");
    await second.repair.maybeRun(0);
    second.check.installed.mockResolvedValue("16:801");
    await second.repair.maybeRun(1_000);
    expect(second.check.terminate).toHaveBeenCalledOnce();
    await second.repair.stop();
  });
});
