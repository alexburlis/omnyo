import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inspectMacosPermissions } from "./macos-permissions.js";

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
    });

    expect(result).toEqual({
      platform: "linux",
      checkedAt: "2026-12-09T15:00:00.000Z",
      overall: "notApplicable",
      fullDiskAccess: { status: "notApplicable" },
      launchAgentAttribution: {
        status: "notApplicable",
        plistPath: null,
        label: null,
        currentProgram: null,
        appBundlePath: null,
        appBundleInstalled: false,
        plistUpdatedPendingRestart: false,
        migrationCommand: null,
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
      fileExists: () => true,
      probePath: (target) =>
        target === "/Library/Application Support/com.apple.TCC/TCC.db"
          ? "granted"
          : "missing",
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
      launchAgentAttribution: {
        status: "appBundle",
        plistPath,
        label: "app.omnyo.private-coordinator",
        currentProgram: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
        appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
        appBundleInstalled: true,
        plistUpdatedPendingRestart: false,
        migrationCommand: null,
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
      fileExists: () => false,
      probePath: () => "denied",
      readPsOutput: () =>
        " 9001     1 /Applications/Omnyo.app/Contents/MacOS/Omnyo daemon.js",
      readdir: () => [],
    });

    expect(result.overall).toBe("needsAttention");
    expect(result.fullDiskAccess).toEqual({ status: "denied" });
    expect(result.launchAgentAttribution.status).toBe("appBundle");
  });

  it("flags standaloneNode when coordinator LaunchAgent matches --data-dir and offers migration command", async () => {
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
      fileExists: (path) =>
        path === join(homeDir, ".omnyo/bin/migrate-macos-coordinator-tcc.mjs"),
      probePath: () => "denied",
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
      migrationCommand:
        "node ~/.omnyo/bin/migrate-macos-coordinator-tcc.mjs --apply --allow-active-chats",
    });
  });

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
      fileExists: () => false,
      probePath: () => "granted",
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
      migrationCommand: null,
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
      fileExists: () => true,
      probePath: () => "granted",
      readPsOutput: () => " 5150     1 /opt/homebrew/bin/node dev-daemon.js",
      readdir: () => [],
    });

    expect(result.overall).toBe("ready");
    expect(result.fullDiskAccess).toEqual({ status: "granted" });
    expect(result.launchAgentAttribution).toEqual({
      status: "directProcess",
      plistPath: null,
      label: null,
      currentProgram: "/opt/homebrew/bin/node",
      appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      appBundleInstalled: true,
      plistUpdatedPendingRestart: false,
      migrationCommand: null,
    });
  });
});
