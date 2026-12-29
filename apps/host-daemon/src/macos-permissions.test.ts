import { join } from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  inspectMacosPermissions,
  isMacosAppReplaced,
  loadedAppWasReplaced,
  parseScreenRecordingPreflightOutput,
  resetMacosPermissionsCacheForTest,
} from "./macos-permissions.js";

function coordinatorPlist(programArgs: string[]): string {
  const argsXml = programArgs
    .map((arg) => `    <string>${arg}</string>`)
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key><string>app.omnyo.private-coordinator</string>
  <key>ProgramArguments</key>
  <array>
${argsXml}
  </array>
  <key>EnvironmentVariables</key>
  <dict/>
</dict>
</plist>`;
}

function hostDaemonPlist(dataDir: string, programArgs: string[]): string {
  const argsXml = programArgs
    .map((arg) => `    <string>${arg}</string>`)
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key><string>app.omnyo.host-daemon.example</string>
  <key>ProgramArguments</key>
  <array>
${argsXml}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>OMNYO_DATA_DIR</key><string>${dataDir}</string>
  </dict>
</dict>
</plist>`;
}

const FIXED_NOW = () => new Date("2026-12-09T15:00:00.000Z");

describe("inspectMacosPermissions", () => {
  it("returns notApplicable immediately on non-darwin platforms", async () => {
    const result = await inspectMacosPermissions({
      platform: "linux",
      dataDir: "/home/me/.omnyo",
      homeDir: "/home/me",
      env: {},
      now: FIXED_NOW,
      probePath: () => {
        throw new Error("should not probe non-macOS hosts");
      },
      probeScreenRecording: () => {
        throw new Error("should not probe Screen Recording on non-macOS hosts");
      },
    });

    expect(result).toEqual({
      platform: "linux",
      checkedAt: "2026-12-09T15:00:00.000Z",
      overall: "notApplicable",
      fullDiskAccess: { status: "notApplicable" },
      screenRecording: { status: "notApplicable" },
      launchAgentAttribution: {
        status: "notApplicable",
        plistPath: null,
        label: null,
        currentProgram: null,
        appBundlePath: null,
        appBundleInstalled: false,
        plistUpdatedPendingRestart: false,
        canRepairInApp: false,
      },
    });
  });

  it("reports ready when running under Omnyo.app ancestor with Full Disk Access granted", async () => {
    const homeDir = "/Users/alex";
    const dataDir = "/Users/alex/.omnyo";

    const plistPath = join(
      homeDir,
      "Library/LaunchAgents/app.omnyo.private-coordinator.plist",
    );

    const result = await inspectMacosPermissions({
      platform: "darwin",
      pid: 6109,
      homeDir,
      dataDir,
      env: {},
      now: FIXED_NOW,
      canonicalPath: (target) => target,
      isExecutable: (path) =>
        path === "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      probePath: (target) =>
        target === "/Library/Application Support/com.apple.TCC/TCC.db"
          ? "granted"
          : "missing",
      probeScreenRecording: () => "granted",
      isAppReplaced: async () => false,
      readPsOutput: () =>
        [
          " 6100     1 /Applications/Omnyo.app/Contents/MacOS/Omnyo /Users/alex/.omnyo/bin/launchd-supervisor.mjs",
          " 6109  6100 /Users/alex/.nvm/versions/node/v24.22.1/bin/node /Users/alex/.omnyo/omnyo-app.js --data-dir /Users/alex/.omnyo",
        ].join("\n"),
      readdir: (dir) =>
        dir === join(homeDir, "Library/LaunchAgents")
          ? ["app.omnyo.private-coordinator.plist"]
          : [],
      readFile: (path) =>
        path === plistPath
          ? coordinatorPlist([
              "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
              "/Users/alex/.omnyo/bin/launchd-supervisor.mjs",
              "--",
              "/Users/alex/.nvm/versions/node/v24.22.1/bin/node",
              "--data-dir",
              "/Users/alex/.omnyo",
            ])
          : "",
    });

    expect(result).toEqual({
      platform: "darwin",
      checkedAt: "2026-12-09T15:00:00.000Z",
      overall: "ready",
      fullDiskAccess: { status: "granted" },
      screenRecording: { status: "granted" },
      launchAgentAttribution: {
        status: "appBundle",
        plistPath,
        label: "app.omnyo.private-coordinator",
        currentProgram: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
        appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
        appBundleInstalled: true,
        plistUpdatedPendingRestart: false,
        canRepairInApp: false,
      },
    });
  });

  it("flags Full Disk Access denied when all probed paths fail EPERM even under Omnyo.app", async () => {
    const result = await inspectMacosPermissions({
      platform: "darwin",
      pid: 9001,
      homeDir: "/Users/alex",
      dataDir: "/Users/alex/.omnyo",
      env: {},
      now: FIXED_NOW,
      canonicalPath: (target) => target,
      isExecutable: () => true,
      probePath: () => "denied",
      probeScreenRecording: () => "denied",
      readPsOutput: () =>
        " 9001     1 /Applications/Omnyo.app/Contents/MacOS/Omnyo daemon.js",
      readdir: () => [],
    });

    expect(result.overall).toBe("needsAttention");
    expect(result.fullDiskAccess).toEqual({ status: "denied" });
    expect(result.screenRecording).toEqual({ status: "denied" });
    expect(result.launchAgentAttribution.status).toBe("appBundle");
  });

  it("distinguishes a replaced service executable from the current signed app", () => {
    const installed = { dev: 16n, ino: 800n };

    const loaded =
      "p503\nftxt\nD0x10\ni799\nn/Old/Omnyo.old.app/Contents/MacOS/Omnyo\n";

    expect(loadedAppWasReplaced(loaded, { ...installed, ino: 799n })).toBe(
      false,
    );
    expect(loadedAppWasReplaced(loaded, installed)).toBe(true);

    const backupBundle =
      "p503\nftxt\nD0x10\ni798\nn/Applications/.Omnyo-1.0.392-backup.78344/Contents/MacOS/Omnyo\n";

    expect(loadedAppWasReplaced(backupBundle, installed)).toBe(true);
    expect(() => loadedAppWasReplaced("p503\n", installed)).toThrow(
      /identify/u,
    );
  });

  it.each(["granted", "denied", "unknown"] as const)(
    "reports a replaced service even when the disk access probe returns %s",
    async (access) => {
      const executable = "/Applications/Omnyo.app/Contents/MacOS/Omnyo";
      const dataDir = "/Users/test/.omnyo";

      const result = await inspectMacosPermissions({
        platform: "darwin",
        pid: 504,
        homeDir: "/Users/test",
        dataDir,
        env: {},
        canonicalPath: (target) => target,
        isExecutable: () => true,
        probePath: () => access,
        probeScreenRecording: () => "unknown",
        readPsOutput: () =>
          "503 1 " + executable + " supervisor.mjs\n504 503 node daemon.js",
        readdir: () => ["app.omnyo.private-coordinator.plist"],
        readFile: () =>
          coordinatorPlist([
            executable,
            "supervisor.mjs",
            "--",
            "node",
            "--data-dir",
            dataDir,
          ]),
        isAppReplaced: async (pid, path) => {
          expect([pid, path]).toEqual([503, executable]);

          return true;
        },
      });

      expect(result.fullDiskAccess.status).toBe(access);
      expect(result.overall).toBe("needsAttention");
      expect(result.launchAgentAttribution).toMatchObject({
        status: "appBundle",
        plistUpdatedPendingRestart: true,
        canRepairInApp: true,
      });
    },
  );

  it("flags standaloneNode when coordinator LaunchAgent matches --data-dir and enables in-app repair", async () => {
    const homeDir = "/Users/alex";
    const dataDir = "/Users/alex/.omnyo";

    const plistPath = join(
      homeDir,
      "Library/LaunchAgents/app.omnyo.private-coordinator.plist",
    );

    const result = await inspectMacosPermissions({
      platform: "darwin",
      pid: 6109,
      homeDir,
      dataDir,
      env: {},
      now: FIXED_NOW,
      canonicalPath: (target) => target,
      isExecutable: (path) =>
        path === "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      probePath: () => "denied",
      probeScreenRecording: () => "denied",
      readPsOutput: () =>
        " 6109     1 /Users/alex/.nvm/versions/node/v24.22.1/bin/node omnyo-app.js",
      readdir: () => ["app.omnyo.private-coordinator.plist"],
      readFile: (path) =>
        path === plistPath
          ? coordinatorPlist([
              "/usr/bin/caffeinate",
              "-s",
              "/Users/alex/.nvm/versions/node/v24.22.1/bin/node",
              "/Users/alex/.omnyo/app.js",
              "--data-dir",
              "/Users/alex/.omnyo",
            ])
          : "",
    });

    expect(result.overall).toBe("needsAttention");
    expect(result.launchAgentAttribution).toEqual({
      status: "standaloneNode",
      plistPath,
      label: "app.omnyo.private-coordinator",
      currentProgram: "/usr/bin/caffeinate",
      appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      appBundleInstalled: true,
      plistUpdatedPendingRestart: false,
      canRepairInApp: true,
    });
  });

  it.each([false, true])(
    "uses the paired Worker identity even when the shell omits the service environment (attached %s)",
    async (attached) => {
      const dataDir = "/Users/test/.omnyo-machines/server";
      const app = "/Applications/OmnyoWorker.app/Contents/MacOS/Omnyo";
      const node = "/opt/bin/node";

      const plist = attached
        ? hostDaemonPlist(dataDir, [app, "supervisor", "--", node])
        : hostDaemonPlist(dataDir, [node]).replace(
            "<key>OMNYO_DATA_DIR</key>",
            "<key>OMNYO_MACOS_APP_BUNDLE</key><string>/Applications/OmnyoWorker.app</string><key>OMNYO_DATA_DIR</key>",
          );

      const result = await inspectMacosPermissions({
        platform: "darwin",
        pid: 6109,
        homeDir: "/Users/test",
        dataDir,
        env: {},
        canonicalPath: (path) => path,
        isExecutable: (path) => path === app,
        probePath: () => "granted",
        probeScreenRecording: () => "granted",
        isAppReplaced: async () => false,
        readPsOutput: () =>
          attached
            ? ` 6100 1 ${app} supervisor -- ${node}\n 6109 6100 ${node} daemon.js`
            : ` 6109 1 ${node} daemon.js`,
        readdir: () => ["app.omnyo.host-daemon.example.plist"],
        readFile: () => plist,
      });

      expect(result.launchAgentAttribution).toMatchObject({
        status: attached ? "appBundle" : "standaloneNode",
        appBundlePath: app,
        appBundleInstalled: true,
      });
    },
  );

  it("detects OMNYO_DATA_DIR LaunchAgents and plistUpdatedPendingRestart when plist was already rewritten", async () => {
    const homeDir = "/Users/alex";
    const dataDir = "/Users/alex/.omnyo-machines/main";

    const plistPath = join(
      homeDir,
      "Library/LaunchAgents/app.omnyo.host-daemon.example.plist",
    );

    const result = await inspectMacosPermissions({
      platform: "darwin",
      pid: 7777,
      homeDir,
      dataDir,
      env: {},
      now: FIXED_NOW,
      canonicalPath: (target) => target,
      isExecutable: () => true,
      probePath: () => "granted",
      probeScreenRecording: () => "unknown",
      readPsOutput: () => " 7777     1 /opt/homebrew/bin/node daemon.js",
      readdir: () => ["app.omnyo.host-daemon.example.plist"],
      readFile: () =>
        hostDaemonPlist(dataDir, [
          "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
          "/Users/alex/.omnyo/launchd-supervisor.mjs",
          "--",
          "/opt/homebrew/bin/node",
          "daemon.js",
        ]),
    });

    expect(result.overall).toBe("needsAttention");
    expect(result.launchAgentAttribution).toEqual({
      status: "standaloneNode",
      plistPath,
      label: "app.omnyo.host-daemon.example",
      currentProgram: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      appBundleInstalled: true,
      plistUpdatedPendingRestart: true,
      canRepairInApp: true,
    });
  });

  it("reports directProcess when running ad-hoc outside LaunchAgents and Omnyo.app", async () => {
    const result = await inspectMacosPermissions({
      platform: "darwin",
      pid: 5150,
      homeDir: "/Users/alex",
      dataDir: "/tmp/omnyo-dev",
      env: {},
      now: FIXED_NOW,
      canonicalPath: (target) => target,
      isExecutable: () => true,
      probePath: () => "granted",
      probeScreenRecording: () => "denied",
      readPsOutput: () => " 5150     1 /opt/homebrew/bin/node dev-daemon.js",
      readdir: () => [],
    });

    expect(result.overall).toBe("ready");
    expect(result.fullDiskAccess).toEqual({ status: "granted" });
    expect(result.screenRecording).toEqual({ status: "denied" });
    expect(result.launchAgentAttribution).toEqual({
      status: "directProcess",
      plistPath: null,
      label: null,
      currentProgram: "/opt/homebrew/bin/node",
      appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      appBundleInstalled: true,
      plistUpdatedPendingRestart: false,
      canRepairInApp: false,
    });
  });

  it("parses CGPreflightScreenCaptureAccess JXA output accurately", () => {
    expect(parseScreenRecordingPreflightOutput("true\n")).toBe("granted");
    expect(parseScreenRecordingPreflightOutput("false\n")).toBe("denied");
    expect(parseScreenRecordingPreflightOutput("  true  ")).toBe("granted");
    expect(parseScreenRecordingPreflightOutput("")).toBe("unknown");
    expect(parseScreenRecordingPreflightOutput("execution error")).toBe(
      "unknown",
    );
  });

  afterEach(() => {
    resetMacosPermissionsCacheForTest();
    vi.doUnmock("./lib/exec-absolute-file.js");
    vi.restoreAllMocks();
  });

  it("caches inspection results for 5 minutes unless refreshed", async () => {
    let nowMs = Date.parse("2026-12-09T15:00:00.000Z");
    const probePath = vi.fn(() => "granted" as const);
    const probeScreenRecording = vi.fn(() => "granted" as const);

    const readPsOutput = vi.fn(
      () => " 5150     1 /opt/homebrew/bin/node dev-daemon.js",
    );

    const base = {
      platform: "darwin" as const,
      pid: 5150,
      homeDir: "/Users/alex",
      dataDir: "/tmp/omnyo-cache-test",
      env: {},
      now: () => new Date(nowMs),
      useCache: true,
      canonicalPath: (target: string) => target,
      isExecutable: () => true,
      probePath,
      probeScreenRecording,
      readPsOutput,
      readdir: () => [],
    };

    const first = await inspectMacosPermissions(base);
    expect(probePath).toHaveBeenCalledTimes(1);

    nowMs += 4 * 60_000 + 59_000;
    const cached = await inspectMacosPermissions(base);
    expect(cached).toBe(first);
    expect(probePath).toHaveBeenCalledTimes(1);
    expect(probeScreenRecording).toHaveBeenCalledTimes(1);
    expect(readPsOutput).toHaveBeenCalledTimes(1);

    nowMs += 1_000;
    await inspectMacosPermissions(base);
    expect(probePath).toHaveBeenCalledTimes(2);

    await inspectMacosPermissions({ ...base, refresh: true });
    expect(probePath).toHaveBeenCalledTimes(3);
  });

  it("caches isMacosAppReplaced keyed by executable stat identity", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omnyo-lsof-cache-"));
    const macosDir = join(dir, "Contents", "MacOS");
    mkdirSync(macosDir, { recursive: true });
    const executable = join(macosDir, "Omnyo");
    writeFileSync(executable, "bin");

    const execMock = vi.fn(async () => ({
      stdout: "p503\nftxt\nD0x0\ni0\nn/Other\n",
    }));

    try {
      vi.resetModules();
      vi.doMock("./lib/exec-absolute-file.js", () => ({
        execAbsoluteFileWithQos: execMock,
      }));
      const mod = await import("./macos-permissions.js");
      const { statSync } = await import("node:fs");
      const info = statSync(executable, { bigint: true });

      execMock.mockResolvedValue({
        stdout: `p503\nftxt\nD0x${info.dev.toString(16)}\ni${info.ino.toString()}\nn${executable}\n`,
      });

      expect(await mod.isMacosAppReplaced(503, executable)).toBe(false);
      expect(await mod.isMacosAppReplaced(503, executable)).toBe(false);
      expect(execMock).toHaveBeenCalledTimes(1);
      expect(isMacosAppReplaced).toBeDefined();
    } finally {
      vi.doUnmock("./lib/exec-absolute-file.js");
      vi.resetModules();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("skips osascript Screen Recording probe over SSH without an Aqua GUI session", async () => {
    const execMock = vi.fn(async () => ({ stdout: "true\n" }));

    try {
      vi.resetModules();
      vi.doMock("./lib/exec-absolute-file.js", () => ({
        execAbsoluteFileWithQos: execMock,
      }));
      const mod = await import("./macos-permissions.js");

      expect(
        await mod.defaultProbeScreenRecording({
          SSH_CONNECTION: "10.0.0.1 12345 10.0.0.2 22",
        }),
      ).toBe("unknown");
      expect(execMock).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock("./lib/exec-absolute-file.js");
      vi.resetModules();
    }
  });
});
