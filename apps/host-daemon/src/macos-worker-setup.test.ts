import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@omnyo/host-daemon-contract";
import { parseWorkerMacRelease, executable } from "./macos-worker-app.js";
import { createServerSpotlightOffer } from "./macos-server-spotlight.js";
import { workerSetup } from "./macos-worker-setup.js";
import {
  workerChoiceScript,
  workerSpotlightScript,
} from "./macos-worker-guidance.js";
import {
  prepareWorkerSwitch,
  workerDigest,
  workerRestartScript,
} from "./macos-worker-service.js";
import { findMatchingLaunchAgent } from "./macos-permissions.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mac-setup-"));
  await writeFile(join(dir, "host-daemon-port"), "42123\n");
  await writeFile(join(dir, "host-id"), "host_air\n");
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

function fixture() {
  const profile = {
    dataDir: dir,
    uid: process.getuid?.() ?? 0,
    hostId: "host_air",
    serverUrl: "https://work.example",
    port: 42123,
  };

  const prefix = join(dir, "npm");
  const label = "app.omnyo.host-daemon.work-example-host_air";

  const args = [
    "/opt/node",
    join(prefix, "bin/omnyo-app"),
    "host-daemon",
    "--auto-update",
    "--host-daemon-port",
    "42123",
    "--server-url",
    profile.serverUrl,
  ];

  const before = `<plist><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>${args.map((a) => " <string>" + a + "</string>").join("")}</array>
  <key>EnvironmentVariables</key><dict>
  <key>OMNYO_DATA_DIR</key><string>${dir}</string>
  <key>OMNYO_APP_NPM_PREFIX</key><string>${prefix}</string>
  </dict><key>RunAtLoad</key><true/></dict></plist>`;

  const after = prepareWorkerSwitch(profile, before, prefix, args[0]!).content;

  const plan = {
    path: join(dir, "worker.plist"),
    label,
    before,
    after,
    executable,
    pid: "456",
    active: false,
  };

  const deps = {
    serverMove: {
      tryAcquireRuntimeUpdateHold: vi.fn(() => true),
      releaseRuntimeUpdateHold: vi.fn(),
      restoreRuntimeUpdateHold: vi.fn(() => true),
    },
    connected: () => true,
    warn: vi.fn(),
  };

  const effects = {
    consoleActive: vi.fn(() => true),
    installedApp: vi.fn(async () => true),
    installWorkerApp: vi.fn(async () => {}),
    confirmSetup: vi.fn(
      async (): Promise<"worker" | "desktop" | null> => "desktop",
    ),
    guideProtectedFolders: vi.fn(async () => "skipped" as const),
    guideSpotlight: vi.fn(async () => "skipped" as const),
    showSetupProblem: vi.fn(async () => {}),
    showSetupResult: vi.fn(async () => {}),
    verifyWorkerChild: vi.fn(async () => {}),
    inspectWorkerService: vi.fn(async () => plan),
    startWorkerSwitch: vi.fn(
      async (_profile: typeof profile, _plan: typeof plan, path: string) => {
        await mkdir(path);
      },
    ),
  };

  return { profile, plan, args, prefix, deps, effects };
}

it("switches the paired Mac to the native Worker without Electron or losing automatic updates", async () => {
  const { profile, plan, args, prefix } = fixture();
  const worker = "/Applications/OmnyoWorker.app";

  const before = plan.before.replace(
    "<key>OMNYO_DATA_DIR</key>",
    `<key>OMNYO_MACOS_APP_BUNDLE</key><string>${worker}</string><key>OMNYO_DATA_DIR</key>`,
  );

  vi.stubEnv("OMNYO_MACOS_APP_BUNDLE", worker);
  vi.resetModules();

  try {
    const { prepareWorkerSwitch: prepare } =
      await import("./macos-worker-service.js");

    const apply = (content: string) =>
      prepare(profile, content, prefix, args[0]!);

    const next = apply(before);
    expect(next.programArguments).toEqual([
      `${worker}/Contents/MacOS/Omnyo`,
      join(prefix, "lib/node_modules/omnyo-app/dist/launchd-supervisor.mjs"),
      "--",
      ...args,
    ]);
    expect(next.content).toContain(
      "<key>AssociatedBundleIdentifiers</key><string>dev.omnyo.worker</string>",
    );
    expect(next.content).not.toContain("ELECTRON_RUN_AS_NODE");
    expect(apply(next.content).changed).toBe(false);
    expect(() =>
      apply(before.replace(worker, "/Applications/Other.app")),
    ).toThrow();
    expect(() => apply(before.replace("--auto-update", "--other"))).toThrow();
    expect(() => apply(plan.before)).toThrow();
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});

it("wraps exactly one existing worker, retaining every pairing argument and refusing another owner", () => {
  const { profile, plan, args, prefix } = fixture();
  const next = prepareWorkerSwitch(profile, plan.after, prefix, args[0]!);
  expect(next.changed).toBe(false);
  expect(next.programArguments).toEqual([
    executable,
    join(prefix, "lib/node_modules/omnyo-app/dist/launchd-supervisor.mjs"),
    "--",
    ...args,
  ]);

  for (const changed of [
    { hostId: "host_other" },
    { port: 40000 },
    { dataDir: "/another" },
    { serverUrl: "https://other.example" },
  ])
    expect(() =>
      prepareWorkerSwitch(
        { ...profile, ...changed },
        plan.before,
        prefix,
        args[0]!,
      ),
    ).toThrow();
  expect(() =>
    findMatchingLaunchAgent({
      homeDir: dir,
      dataDir: dir,
      canonicalPath: (p) => p,
      readdir: () => ["one.plist", "two.plist"],
      readFile: () => plan.before,
      requireUnique: true,
    }),
  ).toThrow(/More than one/);
});

it("consumes a local handoff once, respects dismissal and ignores a different pairing", async () => {
  const { profile, deps, effects } = fixture();
  const request = join(dir, "macos-setup-request.json");
  await writeFile(
    request,
    JSON.stringify({ hostId: profile.hostId, serverUrl: profile.serverUrl }),
    { mode: 0o600 },
  );
  effects.confirmSetup.mockResolvedValue(null);
  const worker = await workerSetup(profile, deps, effects);
  worker.connected();
  worker.connected();
  await vi.waitFor(() => expect(worker.phase()).toBe("limited"));
  expect(effects.confirmSetup).toHaveBeenCalledOnce();
  expect(effects.installedApp).not.toHaveBeenCalled();
  expect(effects.installWorkerApp).not.toHaveBeenCalled();
  expect(effects.startWorkerSwitch).not.toHaveBeenCalled();
  await expect(readFile(request)).rejects.toMatchObject({ code: "ENOENT" });
  expect(
    (
      await workerSetup({ ...profile, hostId: "host_b" }, deps, effects)
    ).phase(),
  ).toBe("available");
  expect((await workerSetup(profile, deps, effects)).phase()).toBe("limited");
});

it("waits through busy and re-checks idle admission, then confirms the same worker after restart", async () => {
  const { profile, plan, deps, effects } = fixture();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  effects.installedApp.mockResolvedValue(false);
  deps.serverMove.tryAcquireRuntimeUpdateHold
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true)
    .mockReturnValueOnce(false);
  const worker = await workerSetup(profile, deps, effects);
  worker.request();
  worker.request();
  await vi.waitFor(() => expect(worker.phase()).toBe("waitingForIdle"));
  expect(effects.installWorkerApp).toHaveBeenCalledWith("desktop");
  expect(effects.inspectWorkerService).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(() =>
    expect(deps.serverMove.releaseRuntimeUpdateHold).toHaveBeenCalledOnce(),
  );
  expect(effects.startWorkerSwitch).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(() =>
    expect(effects.startWorkerSwitch).toHaveBeenCalledOnce(),
  );
  expect(
    (
      await workerSetup({ ...profile, hostId: "host_pro" }, deps, effects)
    ).phase(),
  ).toBe("available");
  expect(deps.serverMove.restoreRuntimeUpdateHold).not.toHaveBeenCalled();

  const switched = await workerSetup(profile, deps, effects);
  expect(switched.phase()).toBe("switching");
  effects.inspectWorkerService.mockResolvedValue({
    ...plan,
    before: plan.after,
    active: true,
  });
  effects.guideSpotlight.mockRejectedValueOnce(
    new Error("Optional dialog unavailable"),
  );
  switched.connected();
  await vi.waitFor(() => expect(switched.phase()).toBe("complete"));
  expect(effects.showSetupResult).toHaveBeenCalledWith(
    "skipped",
    "unverified",
    profile.hostId,
  );
  expect(effects.confirmSetup).toHaveBeenCalledOnce();
  expect(effects.verifyWorkerChild).toHaveBeenCalledOnce();
  expect(effects.guideProtectedFolders).toHaveBeenCalledOnce();
  expect(effects.guideSpotlight).toHaveBeenCalledOnce();
  expect(effects.startWorkerSwitch).toHaveBeenCalledOnce();
  expect(deps.serverMove.restoreRuntimeUpdateHold).toHaveBeenCalledOnce();
});

it("rechecks the recorded pairing before a deferred switch", async () => {
  const { profile, deps, effects } = fixture();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  deps.serverMove.tryAcquireRuntimeUpdateHold.mockReturnValueOnce(false);
  const worker = await workerSetup(profile, deps, effects);
  worker.request();
  await vi.waitFor(() => expect(worker.phase()).toBe("waitingForIdle"));
  await writeFile(join(dir, "host-id"), "host_replaced\n");
  const resumed = await workerSetup(profile, deps, effects);
  resumed.connected();
  await vi.waitFor(() => expect(resumed.phase()).toBe("repairNeeded"));
  expect(effects.startWorkerSwitch).not.toHaveBeenCalled();
  expect(await readFile(join(dir, "host-id"), "utf8")).toBe("host_replaced\n");
});

it("does not grant access or rewrite the service on verification failure", async () => {
  const { profile, deps, effects } = fixture();
  effects.inspectWorkerService.mockRejectedValue(
    new Error("Wrong signing team"),
  );
  const worker = await workerSetup(profile, deps, effects);
  worker.request();
  await vi.waitFor(() => expect(worker.phase()).toBe("repairNeeded"));
  expect(effects.guideProtectedFolders).not.toHaveBeenCalled();
  expect(effects.startWorkerSwitch).not.toHaveBeenCalled();
  expect(deps.serverMove.releaseRuntimeUpdateHold).toHaveBeenCalledOnce();
});

it.runIf(process.platform === "darwin")(
  "compiles both native setup dialogs without showing UI",
  () => {
    for (const [i, script] of [
      workerChoiceScript,
      workerSpotlightScript,
    ].entries())
      execFileSync(
        "/usr/bin/osacompile",
        ["-o", join(dir, `prompt-${i}.scpt`), "-e", script],
        { timeout: 5000 },
      );
  },
);

it("leaves an unattended Mac alone", async () => {
  const { profile, deps, effects } = fixture();
  effects.consoleActive.mockReturnValue(false);
  const worker = await workerSetup(profile, deps, effects);
  expect(worker.request()).toBe(false);
  expect(effects.confirmSetup).not.toHaveBeenCalled();
});

it("accepts only the compatible public arm64 feed and a fixed release filename", () => {
  const file = {
    url: "omnyo-1.0.356-arm64.zip",
    size: 123,
    sha512: Buffer.alloc(64).toString("base64"),
  };

  const feed = {
    version: "1.0.356",
    files: [file],
    omnyoPrivate: {
      appId: "dev.omnyo.beta",
      teamId: "Z7T4C33A35",
      runtimeVersion: "1.0.356",
      protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
    },
  };

  expect(parseWorkerMacRelease(JSON.stringify(feed)).url).toBe(file.url);

  for (const altered of [
    { files: [{ ...file, url: "https://other.invalid/app.zip" }] },
    { omnyoPrivate: { ...feed.omnyoPrivate, teamId: "other" } },
    { omnyoPrivate: { ...feed.omnyoPrivate, protocolVersion: 0 } },
  ])
    expect(() =>
      parseWorkerMacRelease(JSON.stringify({ ...feed, ...altered })),
    ).toThrow();
});

it
  .runIf(process.platform !== "win32")
  .each(["accepted", "rollback", "changed"])(
  "runs the detached switch against simulated launchd (%s)",
  async (mode) => {
    const { plan } = fixture();
    await Promise.all([
      writeFile(join(dir, "original"), plan.before),
      writeFile(join(dir, "next"), plan.after),
      writeFile(plan.path, plan.before),
    ]);

    const fake = String.raw`
sleep() { :; }
launchctl() {
  case "$1" in
    print) printf '\tpid = 456\n\tprogram = /Applications/Omnyo.app/Contents/MacOS/Omnyo\n' ;;
    bootout) : ;;
    bootstrap)
      if [ "$mode" = accepted ]; then mkdir "$dir/decision"; fi
      if [ "$mode" = changed ]; then echo foreign > "$plist"; fi
      ;;
    *) exit 20 ;;
  esac
}
`;

    const run = () =>
      execFileSync(
        "/bin/sh",
        [
          "-c",
          `mode=${mode}\n` + fake + workerRestartScript,
          "test",
          "gui/501",
          plan.label,
          plan.path,
          dir,
          workerDigest(plan.before),
          workerDigest(plan.after),
          plan.pid,
          executable,
        ],
        { stdio: "pipe", timeout: 5000 },
      );

    if (mode === "changed") expect(run).toThrow();
    else run();
    expect(await readFile(plan.path, "utf8")).toBe(
      mode === "changed"
        ? "foreign\n"
        : mode === "accepted"
          ? plan.after
          : plan.before,
    );
    expect(await readFile(join(dir, "original"), "utf8")).toBe(plan.before);
  },
);

it("moves the old Desktop service to Worker only and back without changing its enrollment", () => {
  const { profile, plan, args, prefix } = fixture();

  const supervisor = join(
    prefix,
    "lib/node_modules/omnyo-app/dist/launchd-supervisor.mjs",
  );

  const legacy = plan.after.replace(
    supervisor,
    join(dir, "bin/launchd-supervisor.mjs"),
  );

  const worker = prepareWorkerSwitch(
    profile,
    legacy,
    prefix,
    args[0]!,
    "worker",
  );

  expect(worker.programArguments).toEqual([
    "/Applications/OmnyoWorker.app/Contents/MacOS/Omnyo",
    supervisor,
    "--",
    ...args,
  ]);
  expect(worker.content).not.toContain("ELECTRON_RUN_AS_NODE");
  expect(worker.content).toContain("dev.omnyo.worker");

  const desktop = prepareWorkerSwitch(
    profile,
    worker.content,
    prefix,
    args[0]!,
    "desktop",
  );

  expect(desktop.programArguments).toEqual([
    executable,
    supervisor,
    "--",
    ...args,
  ]);
  expect(desktop.content).not.toContain("dev.omnyo.worker");
  expect(desktop.content).toContain("ELECTRON_RUN_AS_NODE");
  expect(() =>
    prepareWorkerSwitch(
      profile,
      legacy.replace(dir + "/bin/", "/other/bin/"),
      prefix,
      args[0]!,
      "worker",
    ),
  ).toThrow();
  expect(() =>
    prepareWorkerSwitch(
      profile,
      worker.content.replace("dev.omnyo.worker", "other"),
      prefix,
      args[0]!,
      "desktop",
    ),
  ).toThrow();
});

it("retains the Worker only choice across a busy restart", async () => {
  const { profile, deps, effects } = fixture();
  effects.confirmSetup.mockResolvedValue("worker");
  effects.installedApp.mockResolvedValue(false);
  deps.serverMove.tryAcquireRuntimeUpdateHold.mockReturnValueOnce(false);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const setup = await workerSetup(profile, deps, effects);
  setup.request();
  await vi.waitFor(() => expect(setup.phase()).toBe("waitingForIdle"));
  expect(effects.installWorkerApp).toHaveBeenCalledWith("worker");
  vi.clearAllTimers();
  const resumed = await workerSetup(profile, deps, effects);
  resumed.connected();
  await vi.waitFor(() =>
    expect(effects.startWorkerSwitch).toHaveBeenCalledOnce(),
  );
  await effects.startWorkerSwitch.mock.results[0]?.value;
  expect(effects.inspectWorkerService).toHaveBeenCalledWith(profile, "worker");
  expect(effects.confirmSetup).toHaveBeenCalledOnce();
});

it.runIf(!!process.getuid?.())(
  "defers a server offer until local login and remembers Skip across restarts",
  async () => {
    vi.useFakeTimers();

    try {
      const { profile, effects, deps } = fixture();
      const args = { ...profile, ...deps, fresh: true, remote: true };
      const offer = createServerSpotlightOffer(args, effects);
      await offer();
      expect(effects.guideSpotlight).not.toHaveBeenCalled();
      effects.consoleActive.mockReturnValue(false);
      await offer();
      expect(effects.guideSpotlight).not.toHaveBeenCalled();
      effects.consoleActive.mockReturnValue(true);
      await Promise.all([offer(), offer()]);
      expect(effects.guideSpotlight).toHaveBeenCalledExactlyOnceWith(dir);
      await createServerSpotlightOffer(
        { ...args, fresh: false, remote: false },
        effects,
      )();
      expect(effects.guideSpotlight).toHaveBeenCalledOnce();
      expect(deps.warn).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  },
);

it.runIf(!!process.getuid?.())(
  "resumes a pending standalone offer after restart but never prompts existing installations on upgrade",
  async () => {
    const { profile, effects, deps } = fixture();
    const args = { ...profile, ...deps, fresh: false, remote: false };
    await createServerSpotlightOffer(args, effects)();
    expect(effects.guideSpotlight).not.toHaveBeenCalled();
    effects.consoleActive.mockReturnValue(false);
    vi.useFakeTimers();

    try {
      await createServerSpotlightOffer({ ...args, fresh: true }, effects)();
      expect(effects.guideSpotlight).not.toHaveBeenCalled();
      effects.consoleActive.mockReturnValue(true);
      await createServerSpotlightOffer({ ...args, hostId: "other" }, effects)();
      expect(effects.guideSpotlight).not.toHaveBeenCalled();
      await createServerSpotlightOffer(args, effects)();
      expect(effects.guideSpotlight).toHaveBeenCalledExactlyOnceWith(dir);
    } finally {
      vi.useRealTimers();
    }
  },
);
