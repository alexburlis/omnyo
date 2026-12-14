import { existsSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  confirmSetup,
  guideProtectedFolders,
} from "./macos-worker-guidance.js";
import { executable, verifyWorkerApp } from "./macos-worker-app.js";

const run = vi.hoisted(() => vi.fn());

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
  executable: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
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
    run
      .mockResolvedValueOnce({ stdout: "" })
      .mockResolvedValueOnce({ stdout: "Check access" })
      .mockResolvedValueOnce({ stdout: "accessible" });
    expect(await guideProtectedFolders()).toBe("accessible");
    expect(run.mock.calls.map(([file]) => file)).toEqual([
      "/usr/bin/osascript",
      "open",
      "/usr/bin/osascript",
      process.execPath,
    ]);
    expect(run.mock.calls[1]?.[1][0]).toContain("Privacy_AllFiles");
    expect(run.mock.calls[2]?.[1].join(" ")).toContain(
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
    run
      .mockResolvedValueOnce({ stdout: "1\n" })
      .mockResolvedValueOnce({
        stdout: `startup\nomnyo-worker-panel:${action}\n`,
      })
      .mockResolvedValueOnce({ stdout: access });
    expect(await guideProtectedFolders()).toBe(expected);
    expect(verifyWorkerApp).toHaveBeenCalledOnce();
    expect(run.mock.calls[1]?.[0]).toBe("/usr/bin/plutil");
    expect(run.mock.calls[2]?.[0]).toBe(executable);
    const [flag, profile] = run.mock.calls[2]![1] as [string, string];
    expect(flag).toBe("--omnyo-worker-full-disk-access");
    expect(profile).toMatch(/^--user-data-dir=.*omnyo-worker-panel-/u);
    expect(existsSync(profile.slice("--user-data-dir=".length))).toBe(false);
    expect(run.mock.calls[2]?.[2].env).not.toHaveProperty(
      "ELECTRON_RUN_AS_NODE",
    );
    expect(run.mock.calls[3]?.[0]).toBe(
      action === "check" ? process.execPath : undefined,
    );
    expect(run.mock.calls.some(([file]) => file === "/usr/bin/open")).toBe(
      false,
    );
  },
);

it("asks before using Finder with an older installed app and does not start the desktop", async () => {
  run
    .mockRejectedValueOnce(new Error("Missing panel marker"))
    .mockResolvedValueOnce({ stdout: "Skip" });
  expect(await guideProtectedFolders()).toBe("skipped");
  expect(run.mock.calls.map(([file]) => file)).toEqual([
    "/usr/bin/osascript",
    "/usr/bin/plutil",
    "/usr/bin/osascript",
  ]);
  expect(run.mock.calls[2]?.[1]).toContain("Show in Finder");
});

it("asks before using Finder if the panel exits without a clear choice", async () => {
  run
    .mockResolvedValueOnce({ stdout: "1" })
    .mockResolvedValueOnce({
      stdout: "omnyo-worker-panel:check\nomnyo-worker-panel:skip\n",
    })
    .mockResolvedValueOnce({ stdout: "Skip" });
  expect(await guideProtectedFolders()).toBe("skipped");
  expect(run.mock.calls[3]?.[1]).toContain("Show in Finder");
  expect(run).toHaveBeenCalledTimes(4);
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
    expect(await confirmSetup("https://work.example")).toBe(mode);
    expect(run.mock.calls[0]?.[1].slice(-2)).toEqual([
      "Worker only",
      "Full Desktop",
    ]);
  },
);
