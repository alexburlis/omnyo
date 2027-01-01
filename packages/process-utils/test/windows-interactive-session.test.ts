import { afterEach, expect, it, vi } from "vitest";

const probe = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async () => {
  const { promisify } = await import("node:util");

  return {
    execFile: Object.assign(vi.fn(), { [promisify.custom]: probe }),
  };
});

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;

afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  vi.unstubAllEnvs();
  vi.resetModules();
  probe.mockReset();
});

async function detector(os = "win32") {
  const { hasInteractiveWindowsSession } =
    await import("../src/windows-interactive-session.mjs");

  Object.defineProperty(process, "platform", { ...platform, value: os });
  vi.stubEnv("SystemRoot", "C:\\Windows");
  vi.stubEnv("SESSIONNAME", "Console");

  return hasInteractiveWindowsSession;
}

it.each(["interactive", "background"])(
  "shares a verified %s logon across concurrent calls",
  async (output) => {
    const check = await detector();
    probe.mockResolvedValue({ stdout: output });
    const allowed = output === "interactive";
    expect(await Promise.all([check(), check()])).toEqual([allowed, allowed]);
    expect(await check()).toBe(allowed);
    expect(probe).toHaveBeenCalledExactlyOnceWith(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      expect.arrayContaining([
        "-NonInteractive",
        "-NoProfile",
        expect.stringContaining("S-1-5-4"),
      ]),
      expect.objectContaining({
        windowsHide: true,
        timeout: 5000,
        env: { SystemRoot: "C:\\Windows", WINDIR: "C:\\Windows" },
      }),
    );
  },
);

it("refuses failed and malformed evidence without caching transient helper failures", async () => {
  const check = await detector();
  probe
    .mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValueOnce({ stdout: "interactive\nunexpected" })
    .mockResolvedValueOnce({ stdout: "interactive" });
  expect(await check()).toBe(false);
  expect(await check()).toBe(false);
  expect(await check()).toBe(true);
});

it("never falls back to PATH for a missing system directory", async () => {
  const check = await detector();
  vi.stubEnv("SystemRoot", undefined);
  expect(await check()).toBe(false);
  expect(probe).not.toHaveBeenCalled();
});

it("leaves other platforms alone", async () => {
  const check = await detector("linux");
  expect(await check()).toBe(true);
  expect(probe).not.toHaveBeenCalled();
});
