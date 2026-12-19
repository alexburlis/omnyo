import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  confirmSetup,
  guideProtectedFolders,
  guideSpotlight,
  workerSpotlightScript,
} from "./macos-worker-guidance.js";
import {
  executable,
  installedApp,
  verifyWorkerApp,
} from "./macos-worker-app.js";

const run = vi.hoisted(() => vi.fn());

const currentAccess = vi.hoisted(() => vi.fn(async () => "denied"));

vi.mock("./macos-permissions.js", async (original) => ({
  ...(await original<typeof import("./macos-permissions.js")>()),
  resolveFullDiskAccessStatus: currentAccess,
  resolveFullDiskAccessStatusAsync: currentAccess,
}));

vi.mock("node:child_process", async (original) => {
  const { promisify } = await import("node:util");

  return {
    ...(await original<typeof import("node:child_process")>()),
    execFile: Object.assign(vi.fn(), { [promisify.custom]: run }),
  };
});

vi.mock("node:fs", async (original) => ({
  ...(await original<typeof import("node:fs")>()),
  statSync: () => ({ uid: process.getuid?.() }),
}));

vi.mock("./macos-worker-app.js", () => ({
  get bundle() {
    return process.env.OMNYO_MACOS_APP_BUNDLE ?? "/Applications/Omnyo.app";
  },
  bundleForMode: () => "/Applications/Omnyo.app",
  executable: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
  installedApp: vi.fn(),
  verifyWorkerApp: vi.fn(async () => "digest"),
}));

beforeEach(() => {
  run.mockReset();
  run.mockResolvedValueOnce({ stdout: "Open Settings" });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

it("opens Full Disk Access for Worker without launching a desktop panel", async () => {
  vi.stubEnv("OMNYO_MACOS_APP_BUNDLE", "/Applications/OmnyoWorker.app");
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "darwin" });

  try {
    const prompt = pendingProcess();
    run
      .mockResolvedValueOnce({ stdout: "" })
      .mockResolvedValueOnce({ stdout: "" })
      .mockReturnValueOnce(prompt.task)
      .mockResolvedValueOnce({ stdout: "accessible" });
    expect(await guideProtectedFolders()).toBe("accessible");
    expect(run.mock.calls.map(([file]) => file)).toEqual([
      "/usr/bin/osascript",
      process.execPath,
      "/usr/bin/open",
      "/usr/bin/osascript",
      process.execPath,
    ]);
    expect(prompt.kill).toHaveBeenCalledOnce();
    expect(run.mock.calls[2]?.[1][0]).toContain("Privacy_AllFiles");
    expect(run.mock.calls[3]?.[1].join(" ")).toContain(
      "/Applications/OmnyoWorker.app",
    );
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
  }
});

it.each([
  ["check", "accessible", "accessible"],
  ["check", "", "unverified"],
  ["skip", "", "skipped"],
])(
  "handles %s with child result %s as %s",
  async (action, access, expected) => {
    const watcher = pendingProcess();
    run
      .mockResolvedValueOnce({ stdout: "" })
      .mockResolvedValueOnce({ stdout: "1\n" })
      .mockResolvedValueOnce({
        stdout: `startup\nomnyo-worker-panel:${action}\n`,
      })
      .mockReturnValueOnce(watcher.task)
      .mockResolvedValueOnce({ stdout: access });
    expect(await guideProtectedFolders()).toBe(expected);
    expect(watcher.kill).toHaveBeenCalledOnce();
    expect(verifyWorkerApp).toHaveBeenCalledOnce();
    expect(run.mock.calls[2]?.[0]).toBe("/usr/bin/plutil");
    expect(run.mock.calls[3]?.[0]).toBe(executable);
    const [flag, profile] = run.mock.calls[3]![1] as [string, string];
    expect(flag).toBe("--omnyo-worker-full-disk-access");
    expect(profile).toMatch(/^--user-data-dir=.*omnyo-worker-panel-/u);
    expect(existsSync(profile.slice("--user-data-dir=".length))).toBe(false);
    expect(run.mock.calls[3]?.[2].env).not.toHaveProperty(
      "ELECTRON_RUN_AS_NODE",
    );
    expect(run.mock.calls[5]?.[0]).toBe(
      action === "check" ? process.execPath : undefined,
    );
    expect(run.mock.calls.some(([file]) => file === "/usr/bin/open")).toBe(
      false,
    );
  },
);

it("asks before using Finder with an older installed app and does not start the desktop", async () => {
  run
    .mockResolvedValueOnce({ stdout: "" })
    .mockRejectedValueOnce(new Error("Missing panel marker"))
    .mockResolvedValueOnce({ stdout: "Skip" });
  expect(await guideProtectedFolders()).toBe("skipped");
  expect(run.mock.calls.map(([file]) => file)).toEqual([
    "/usr/bin/osascript",
    process.execPath,
    "/usr/bin/plutil",
    "/usr/bin/osascript",
  ]);
  expect(run.mock.calls[3]?.[1]).toContain("Show in Finder");
});

it("asks before using Finder if the panel exits without a clear choice", async () => {
  const watcher = pendingProcess();
  run
    .mockResolvedValueOnce({ stdout: "" })
    .mockResolvedValueOnce({ stdout: "1" })
    .mockResolvedValueOnce({
      stdout: "omnyo-worker-panel:check\nomnyo-worker-panel:skip\n",
    })
    .mockReturnValueOnce(watcher.task)
    .mockResolvedValueOnce({ stdout: "Skip" });
  expect(await guideProtectedFolders()).toBe("skipped");
  expect(run.mock.calls[5]?.[1]).toContain("Show in Finder");
  expect(run).toHaveBeenCalledTimes(6);
});

it("does not launch a replaced app or prompt to add it through Finder", async () => {
  vi.mocked(verifyWorkerApp).mockRejectedValueOnce(
    new Error("Wrong signature"),
  );
  await expect(guideProtectedFolders()).rejects.toThrow("Wrong signature");
  expect(run).toHaveBeenCalledTimes(1);
});

it.each([
  ["Worker only", "worker"],
  ["Full Desktop", "desktop"],
  ["skip", null],
  ["", null],
] as const)(
  "maps only an explicit installation choice (%s)",
  async (choice, mode) => {
    run.mockReset().mockResolvedValueOnce({ stdout: choice + "\n" });
    expect(await confirmSetup("https://work.example", "arm64")).toBe(mode);
    expect(installedApp).not.toHaveBeenCalled();
    expect(run.mock.calls[0]?.[1].slice(-2)).toEqual([
      "Worker only",
      "Full Desktop",
    ]);
  },
);

it.each([
  ["Worker only", "worker"],
  ["Skip", null],
  ["skip", null],
] as const)(
  "offers only Worker or Skip on Intel without Desktop (%s)",
  async (choice, mode) => {
    vi.mocked(installedApp).mockResolvedValueOnce(false);
    run.mockReset().mockResolvedValueOnce({ stdout: choice + "\n" });
    expect(await confirmSetup("https://work.example", "x64")).toBe(mode);
    expect(installedApp).toHaveBeenCalledWith("/Applications/Omnyo.app");
    expect(run.mock.calls[0]?.[1].slice(-2)).toEqual(["Skip", "Worker only"]);
  },
);

it("keeps an existing Desktop installation selectable on Intel", async () => {
  vi.mocked(installedApp).mockResolvedValueOnce(true);
  run.mockReset().mockResolvedValueOnce({ stdout: "Full Desktop\n" });
  expect(await confirmSetup("https://work.example", "x64")).toBe("desktop");
  expect(run.mock.calls[0]?.[1].slice(-2)).toEqual([
    "Worker only",
    "Full Desktop",
  ]);
});

function pendingProcess() {
  let resolve!: (value: { stdout: string }) => void;
  let reject!: (error: Error) => void;

  const promise = new Promise<{ stdout: string }>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });

  const kill = vi.fn(() => {
    reject(new Error("stopped"));

    return true;
  });

  return { task: Object.assign(promise, { child: { kill } }), resolve, kill };
}

it("advances without a click and closes only the isolated panel on a background grant", async () => {
  const panel = pendingProcess();
  const watcher = pendingProcess();
  run
    .mockResolvedValueOnce({ stdout: "" })
    .mockResolvedValueOnce({ stdout: "1" })
    .mockReturnValueOnce(panel.task)
    .mockReturnValueOnce(watcher.task);
  const result = guideProtectedFolders();
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(5));
  expect(run.mock.calls[3]?.[1]).toContain("--omnyo-watch-full-disk-access");
  expect(panel.kill).not.toHaveBeenCalled();
  watcher.resolve({ stdout: "accessible" });
  expect(await result).toBe("accessible");
  expect(panel.kill).toHaveBeenCalledOnce();
  expect(watcher.kill).not.toHaveBeenCalled();
});

it("resumes without asking again if both the service and its child have access", async () => {
  currentAccess.mockResolvedValueOnce("granted");
  run.mockReset().mockResolvedValueOnce({ stdout: "accessible" });
  expect(await guideProtectedFolders()).toBe("accessible");
  expect(run.mock.calls.map(([file]) => file)).toEqual([process.execPath]);
});

it("does not treat access in the parent alone as a verified grant", async () => {
  currentAccess.mockResolvedValueOnce("granted");
  run
    .mockReset()
    .mockResolvedValueOnce({ stdout: "" })
    .mockResolvedValueOnce({ stdout: "Skip" });
  expect(await guideProtectedFolders()).toBe("skipped");
  expect(run.mock.calls.map(([file]) => file)).toEqual([
    process.execPath,
    "/usr/bin/osascript",
  ]);
});

it("does not reopen Settings for a grant made during the initial question", async () => {
  run.mockResolvedValueOnce({ stdout: "accessible" });
  expect(await guideProtectedFolders()).toBe("accessible");
  expect(run.mock.calls.map(([file]) => file)).toEqual([
    "/usr/bin/osascript",
    process.execPath,
  ]);
});

it("ends the prompt without claiming a grant on timeout", async () => {
  const panel = pendingProcess();
  run
    .mockResolvedValueOnce({ stdout: "" })
    .mockResolvedValueOnce({ stdout: "1" })
    .mockReturnValueOnce(panel.task)
    .mockResolvedValueOnce({ stdout: "" });
  expect(await guideProtectedFolders()).toBe("unverified");
  expect(panel.kill).toHaveBeenCalledOnce();
});

it("respects skipping before a protected folder probe starts", async () => {
  run.mockReset().mockResolvedValueOnce({ stdout: "Skip" });
  expect(await guideProtectedFolders()).toBe("skipped");
  expect(run).toHaveBeenCalledOnce();
});

it("continues from Finder on a grant when the app lacks a drag panel", async () => {
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "darwin" });
  const prompt = pendingProcess();

  try {
    run
      .mockResolvedValueOnce({ stdout: "" })
      .mockResolvedValueOnce({ stdout: "0" })
      .mockResolvedValueOnce({ stdout: "Show in Finder" })
      .mockResolvedValueOnce({ stdout: "" })
      .mockResolvedValueOnce({ stdout: "" })
      .mockReturnValueOnce(prompt.task)
      .mockResolvedValueOnce({ stdout: "accessible" });
    expect(await guideProtectedFolders()).toBe("accessible");
    expect(prompt.kill).toHaveBeenCalledOnce();
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
  }
});

it.runIf(process.platform === "darwin")(
  "detects newly accessible folders and reaps the actual prompt process",
  async () => {
    const { execFile } =
      await vi.importActual<typeof import("node:child_process")>(
        "node:child_process",
      );

    const exec = promisify(execFile);
    const home = await mkdtemp(join(tmpdir(), "worker-access-"));

    const prompt = exec(process.execPath, ["-e", "setTimeout(()=>{},12000)"], {
      timeout: 15000,
    });

    let notify!: () => void;

    const firstScan = new Promise<void>((resolve) => {
      notify = resolve;
    });

    try {
      run
        .mockResolvedValueOnce({ stdout: "" })
        .mockResolvedValueOnce({ stdout: "1" })
        .mockReturnValueOnce(prompt)
        .mockImplementationOnce((file: string, args: string[]) => {
          const [flag, script, ...rest] = args;

          const watcher = exec(
            file,
            [
              flag!,
              script + '\nprocess.stderr.write("scan finished")',
              ...rest,
            ],
            { env: { HOME: home }, timeout: 10000 },
          );

          watcher.child.stderr?.once("data", notify);

          return watcher;
        });
      const result = guideProtectedFolders();
      await firstScan;
      expect(prompt.child.exitCode).toBeNull();
      await mkdir(join(home, "Library", "Mail"), { recursive: true });
      expect(await result).toBe("accessible");

      expect(prompt.child.signalCode).toBe("SIGTERM");
    } finally {
      prompt.child.kill();
      await Promise.allSettled([prompt]);
      await rm(home, { recursive: true, force: true });
    }
  },
  20000,
);

const { inspect, openPrivacy } = vi.hoisted(() => ({
  inspect: vi.fn(),
  openPrivacy: vi.fn(),
}));

vi.mock("./macos-spotlight.js", () => ({
  inspectMacosSpotlight: inspect,
  openMacosSpotlightSettings: openPrivacy,
}));

const workerFolder = "~/.omnyo-machines/server";

function spotlightSnapshot(excluded = false) {
  return {
    exclusionsReadable: true,
    indexingState: "enabled",
    recommendedFolders: [
      { category: "code", label: "~/projects" },
      { category: "omnyo", label: "~/Documents" },
      { category: "caches", label: "~/.npm" },
      { category: "omnyo", label: workerFolder },
    ].map((row) => ({
      ...row,
      excluded,
      path: row.label.replace("~", "/Users/test"),
    })),
  };
}

it("preselects only the worker profile and honors Skip before opening Settings", async () => {
  run.mockReset().mockResolvedValueOnce({ stdout: "" });
  inspect.mockResolvedValue(spotlightSnapshot());
  expect(await guideSpotlight("dir")).toBe("skipped");
  expect(run).toHaveBeenCalledExactlyOnceWith(
    "/usr/bin/osascript",
    ["-e", workerSpotlightScript, "1", workerFolder, "~/.npm"],
    expect.anything(),
  );
  expect(openPrivacy).not.toHaveBeenCalled();
});

it("offers Check list in fallback mode on an unreadable Mac without requiring approval", async () => {
  inspect.mockResolvedValue({
    ...spotlightSnapshot(),
    exclusionsReadable: false,
  });
  run
    .mockReset()
    .mockResolvedValueOnce({ stdout: workerFolder })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ stdout: "Done" });
  expect(await guideSpotlight("dir")).toBe("unverified");
  expect(run).toHaveBeenCalledTimes(3);
  expect(run.mock.calls.at(-1)?.[1]).toContain("Check list");
});

it("uses the native Electron Spotlight panel when installed and falls back when the marker is missing", async () => {
  vi.mocked(installedApp).mockResolvedValueOnce(true);
  inspect.mockResolvedValueOnce(spotlightSnapshot());
  run
    .mockReset()
    .mockResolvedValueOnce({ stdout: "1\n" })
    .mockImplementationOnce(async (_file: string, args: string[]) => {
      const profile = args
        .find((entry) => entry.startsWith("--user-data-dir="))!
        .slice("--user-data-dir=".length);

      expect(existsSync(join(profile, "input.json"))).toBe(true);

      return { stdout: "omnyo-spotlight-panel:skip\n" };
    });

  expect(await guideSpotlight("dir")).toBe("skipped");
  expect(openPrivacy).not.toHaveBeenCalled();

  const [, panelArgs] = run.mock.calls[1]!;

  const profileDir = (panelArgs as string[])
    .find((entry) => entry.startsWith("--user-data-dir="))!
    .slice("--user-data-dir=".length);

  expect(existsSync(profileDir)).toBe(false);

  vi.mocked(installedApp).mockResolvedValueOnce(true);
  inspect
    .mockResolvedValueOnce({
      ...spotlightSnapshot(),
      exclusionsReadable: false,
    })
    .mockResolvedValueOnce({
      ...spotlightSnapshot(true),
      exclusionsReadable: true,
    });
  run
    .mockReset()
    .mockResolvedValueOnce({ stdout: "1\n" })
    .mockImplementationOnce(async (_file: string, args: string[]) => {
      const profile = args
        .find((entry) => entry.startsWith("--user-data-dir="))!
        .slice("--user-data-dir=".length);

      await writeFile(
        join(profile, "selected.json"),
        JSON.stringify(["/Users/test/.omnyo-machines/server"]),
      );

      return { stdout: "omnyo-spotlight-panel:done\n" };
    });

  expect(await guideSpotlight("dir")).toBe("verified");
  expect(openPrivacy).not.toHaveBeenCalled();

  vi.mocked(installedApp).mockResolvedValueOnce(true);
  inspect.mockResolvedValueOnce(spotlightSnapshot());
  run
    .mockReset()
    .mockRejectedValueOnce(new Error("Missing spotlight panel marker"))
    .mockResolvedValueOnce({ stdout: "" });

  expect(await guideSpotlight("dir")).toBe("skipped");
  expect(run.mock.calls[1]?.[0]).toBe("/usr/bin/osascript");
});

it("only reveals chosen folders and verifies a live exclusion automatically in fallback mode", async () => {
  vi.useFakeTimers();

  try {
    inspect
      .mockResolvedValueOnce(spotlightSnapshot())
      .mockResolvedValueOnce(spotlightSnapshot(true));
    let finish!: () => void;

    const prompt = new Promise((resolve) => {
      finish = () => resolve({ stdout: "Skip" });
    });

    run
      .mockReset()
      .mockResolvedValueOnce({ stdout: workerFolder })
      .mockResolvedValueOnce({})
      .mockReturnValueOnce(Object.assign(prompt, { child: { kill: finish } }));
    const review = guideSpotlight("dir");
    await vi.advanceTimersByTimeAsync(3100);
    expect(await review).toBe("verified");
    expect(run).toHaveBeenCalledWith("/usr/bin/open", [
      "-R",
      "/Users/test/.omnyo-machines/server",
    ]);
    expect(openPrivacy).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
