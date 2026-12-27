import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ensureLaunchdSupervisorScript,
  LAUNCHD_TCC_REPAIR_RESTART_SCRIPT,
  MACOS_PRIVACY_SETTINGS_URLS,
  openMacosPrivacySettings,
  repairMacosLaunchAgent,
  rewriteLaunchAgentPlistForOmnyoApp,
} from "./macos-launch-agent-repair.js";
import type { DetachedSpawnRequest } from "./server-move/service-manager.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "omnyo-macos-repair-test-"));
  tempDirs.push(dir);

  return dir;
}

const FIXED_NOW = () => new Date("2026-12-09T18:30:00.000Z");

describe("rewriteLaunchAgentPlistForOmnyoApp", () => {
  it("wraps caffeinate -s node with Omnyo.app and supervisor and injects ELECTRON_RUN_AS_NODE", () => {
    const input = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>app.omnyo.private-coordinator</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>/usr/bin/caffeinate</string>
\t\t<string>-s</string>
\t\t<string>/opt/homebrew/bin/node</string>
\t\t<string>/Users/alex/.omnyo/app.js</string>
\t\t<string>--data-dir</string>
\t\t<string>/Users/alex/.omnyo</string>
\t</array>
\t<key>EnvironmentVariables</key>
\t<dict/>
</dict>
</plist>`;

    const result = rewriteLaunchAgentPlistForOmnyoApp({
      plistContent: input,
      appExecutable: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      supervisorPath: "/Users/alex/.omnyo/bin/launchd-supervisor.mjs",
    });

    expect(result.changed).toBe(true);
    expect(result.label).toBe("app.omnyo.private-coordinator");
    expect(result.programArguments).toEqual([
      "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      "/Users/alex/.omnyo/bin/launchd-supervisor.mjs",
      "--caffeinate-s",
      "--",
      "/opt/homebrew/bin/node",
      "/Users/alex/.omnyo/app.js",
      "--data-dir",
      "/Users/alex/.omnyo",
    ]);
    expect(result.content).toContain("<key>ELECTRON_RUN_AS_NODE</key>");
    expect(result.content).toContain("<string>1</string>");
  });

  it("decodes each launch argument once before writing it back", () => {
    const result = rewriteLaunchAgentPlistForOmnyoApp({
      appExecutable: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      supervisorPath: "/bin/launchd-supervisor.mjs",
      plistContent:
        "<plist><dict><key>Label</key><string>test</string><key>ProgramArguments</key><array><string>/bin/node</string><string>&#38;lt;&#x26;gt;</string></array></dict></plist>",
    });

    expect(result.programArguments.at(-1)).toBe("&lt;&gt;");
    expect(result.content).toContain("<string>&amp;lt;&amp;gt;</string>");
  });

  it("injects EnvironmentVariables dict when missing from plist", () => {
    const input = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>app.omnyo.host-daemon.test</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>/opt/homebrew/bin/node</string>
\t\t<string>daemon.js</string>
\t</array>
</dict>
</plist>`;

    const result = rewriteLaunchAgentPlistForOmnyoApp({
      plistContent: input,
      appExecutable: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      supervisorPath: "/tmp/launchd-supervisor.mjs",
    });

    expect(result.changed).toBe(true);
    expect(result.content).toContain("<key>EnvironmentVariables</key>");
    expect(result.content).toContain("<key>ELECTRON_RUN_AS_NODE</key>");
  });

  it("is idempotent when ProgramArguments and ELECTRON_RUN_AS_NODE are already configured", () => {
    const input = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>app.omnyo.private-coordinator</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>/Applications/Omnyo.app/Contents/MacOS/Omnyo</string>
\t\t<string>/Users/alex/.omnyo/bin/launchd-supervisor.mjs</string>
\t\t<string>--</string>
\t\t<string>/opt/homebrew/bin/node</string>
\t\t<string>app.js</string>
\t</array>
\t<key>EnvironmentVariables</key>
\t<dict>
\t\t<key>ELECTRON_RUN_AS_NODE</key>
\t\t<string>1</string>
\t</dict>
</dict>
</plist>`;

    const result = rewriteLaunchAgentPlistForOmnyoApp({
      plistContent: input,
      appExecutable: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      supervisorPath: "/Users/alex/.omnyo/bin/launchd-supervisor.mjs",
    });

    expect(result.changed).toBe(false);
    expect(result.content).toBe(input);
  });
});

describe("repairMacosLaunchAgent", () => {
  it("writes plist and backup on disk and skips detached restart when restart is false", async () => {
    const tempRoot = createTempDir();
    const homeDir = tempRoot;
    const dataDir = join(tempRoot, "data");
    const launchAgentsDir = join(homeDir, "Library", "LaunchAgents");

    const plistPath = join(
      launchAgentsDir,
      "app.omnyo.private-coordinator.plist",
    );

    let spawnedCount = 0;

    const initialPlist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key><string>app.omnyo.private-coordinator</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>server.js</string>
    <string>--data-dir</string>
    <string>${dataDir}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict/>
</dict>
</plist>`;

    const files = new Map<string, string>([[plistPath, initialPlist]]);
    const lintedPaths: string[] = [];

    const result = await repairMacosLaunchAgent({
      platform: "darwin",
      uid: 501,
      pid: 4200,
      homeDir,
      dataDir,
      env: {},
      restart: false,
      now: FIXED_NOW,
      canonicalPath: (target) => target,
      isExecutable: (target) =>
        target === "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      readPsOutput: () => " 4200     1 /opt/homebrew/bin/node server.js",
      readdir: (dir) =>
        dir === launchAgentsDir ? ["app.omnyo.private-coordinator.plist"] : [],
      readFile: (path) => files.get(path) ?? "",
      ensureSupervisorScript: async () =>
        join(dataDir, "bin", "launchd-supervisor.mjs"),
      lintPlist: async (path) => {
        lintedPaths.push(path);
      },
      copyBackup: async (source, destination) => {
        files.set(destination, files.get(source) ?? "");
      },
      writePlist: async (path, content) => {
        files.set(path, content);
      },
      spawnDetached: async () => {
        spawnedCount += 1;

        return 9999;
      },
    });

    expect(result.status).toBe("plist_updated");
    expect(result.backupPath).toBe(`${plistPath}.bak-2026-12-09T18-30-00-000Z`);
    expect(spawnedCount).toBe(0);
    expect(lintedPaths.length).toBe(1);
    expect(files.get(plistPath)).toContain(
      "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
    );
    expect(files.get(plistPath)).toContain("<key>ELECTRON_RUN_AS_NODE</key>");
    expect(files.get(result.backupPath!)).toBe(initialPlist);
  });

  it("spawns detached launchctl reload when restart is true", async () => {
    const tempRoot = createTempDir();

    const plistPath = join(
      tempRoot,
      "Library/LaunchAgents/app.omnyo.host-daemon.test.plist",
    );

    const dataDir = join(tempRoot, "data");
    const supervisorPath = join(dataDir, "bin", "launchd-supervisor.mjs");

    writeFileSync(join(tempRoot, "dummy.txt"), "ok", "utf8");

    const files = new Map<string, string>([
      [
        plistPath,
        `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key><string>app.omnyo.host-daemon.test</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>daemon.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>OMNYO_DATA_DIR</key><string>${dataDir}</string>
  </dict>
</dict>
</plist>`,
      ],
    ]);

    const spawned: DetachedSpawnRequest[] = [];

    const result = await repairMacosLaunchAgent({
      platform: "darwin",
      uid: 501,
      pid: 7000,
      homeDir: tempRoot,
      dataDir,
      env: {},
      restart: true,
      now: FIXED_NOW,
      canonicalPath: (target) => target,
      isExecutable: () => true,
      readPsOutput: () => " 7000     1 /opt/homebrew/bin/node daemon.js",
      readdir: () => ["app.omnyo.host-daemon.test.plist"],
      readFile: (path) => files.get(path) ?? "",
      ensureSupervisorScript: async () => supervisorPath,
      lintPlist: async () => undefined,
      copyBackup: async (source, destination) => {
        files.set(destination, files.get(source) ?? "");
      },
      writePlist: async (path, content) => {
        files.set(path, content);
      },
      spawnDetached: async (request) => {
        spawned.push(request);

        return 8888;
      },
    });

    expect(result.status).toBe("restarting");
    expect(spawned).toEqual([
      {
        command: "/bin/sh",
        args: [
          "-c",
          LAUNCHD_TCC_REPAIR_RESTART_SCRIPT,
          "omnyo-macos-tcc-repair",
          "gui/501",
          "app.omnyo.host-daemon.test",
          plistPath,
        ],
        env: {},
        logPath: join(dataDir, "logs", "macos-tcc-repair.log"),
      },
    ]);
  });

  it.each([false, true])(
    "restarts a configured service only if the app was replaced (%s)",
    async (replaced) => {
      const tempRoot = createTempDir();
      const dataDir = join(tempRoot, "data");
      const supervisorPath = join(dataDir, "bin", "launchd-supervisor.mjs");

      const configuredPlist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key><string>app.omnyo.private-coordinator</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Applications/Omnyo.app/Contents/MacOS/Omnyo</string>
    <string>${supervisorPath}</string>
    <string>--</string>
    <string>/opt/homebrew/bin/node</string>
    <string>--data-dir</string>
    <string>${dataDir}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>ELECTRON_RUN_AS_NODE</key><string>1</string>
  </dict>
</dict>
</plist>`;

      let spawns = 0;

      const result = await repairMacosLaunchAgent({
        platform: "darwin",
        uid: 501,
        pid: 6109,
        isAppReplaced: async () => replaced,
        homeDir: tempRoot,
        dataDir,
        env: {},
        canonicalPath: (target) => target,
        isExecutable: () => true,
        readPsOutput: () =>
          " 6109     1 /Applications/Omnyo.app/Contents/MacOS/Omnyo app.js",
        readdir: () => ["app.omnyo.private-coordinator.plist"],
        readFile: () => configuredPlist,
        ensureSupervisorScript: async () => supervisorPath,
        spawnDetached: async () => {
          spawns++;

          return 1234;
        },
      });

      expect(result.status).toBe(
        replaced ? "restarting" : "already_configured",
      );
      expect(spawns).toBe(replaced ? 1 : 0);
      expect(result.backupPath).toBeNull();
    },
  );

  it("refuses root uid 0 and missing Omnyo.app bundle", async () => {
    await expect(
      repairMacosLaunchAgent({
        platform: "darwin",
        uid: 0,
        dataDir: "/tmp/omnyo",
        env: {},
      }),
    ).rejects.toThrow(/non-root user launchd domain/u);

    await expect(
      repairMacosLaunchAgent({
        platform: "darwin",
        uid: 501,
        dataDir: "/tmp/omnyo",
        env: {},
        isExecutable: () => false,
      }),
    ).rejects.toThrow(/\/Applications\/Omnyo\.app/u);
  });

  it("opens all six macOS System Settings privacy panes cleanly", async () => {
    const openedUrls: string[] = [];

    for (const permission of Object.keys(
      MACOS_PRIVACY_SETTINGS_URLS,
    ) as (keyof typeof MACOS_PRIVACY_SETTINGS_URLS)[]) {
      const result = await openMacosPrivacySettings({
        permission,
        platform: "darwin",
        env: {},
        openUrl: async (url) => {
          openedUrls.push(url);
        },
      });

      expect(result).toEqual({ opened: true });
    }

    expect(openedUrls).toEqual([
      "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
      "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
    ]);

    const linuxResult = await openMacosPrivacySettings({
      permission: "fullDiskAccess",
      platform: "linux",
      env: {},
    });

    expect(linuxResult).toEqual({ opened: false });
  });

  it("materializes a fallback supervisor script inside dataDir when none is bundled", async () => {
    const tempRoot = createTempDir();
    const dataDir = join(tempRoot, "data");
    const emptyModuleDir = join(tempRoot, "app", "src", "empty-module");

    mkdirSync(emptyModuleDir, { recursive: true });

    const supervisorPath = await ensureLaunchdSupervisorScript({
      dataDir,
      homeDir: join(tempRoot, "no-home"),
      env: {},
      moduleDir: emptyModuleDir,
    });

    expect(supervisorPath).toBe(join(dataDir, "bin", "launchd-supervisor.mjs"));
    expect(readFileSync(supervisorPath, "utf8")).toContain(
      "ELECTRON_RUN_AS_NODE",
    );
  });

  it("copies the exact bundled supervisor instead of the fallback", async () => {
    const root = createTempDir();
    const dist = join(root, "app", "dist");
    mkdirSync(dist, { recursive: true });
    const source = "export const bundled = true;\n";
    writeFileSync(join(dist, "launchd-supervisor.mjs"), source);

    const script = await ensureLaunchdSupervisorScript({
      homeDir: join(root, "home"),
      dataDir: join(root, "data"),
      env: {},
      moduleDir: join(root, "app", "src", "nested"),
    });

    expect(readFileSync(script, "utf8")).toBe(source);
  });

  it("writes plist updates with the installed supervisor path", async () => {
    const tempRoot = createTempDir();
    const dataDir = join(tempRoot, "data");
    const launchAgentsDir = join(tempRoot, "Library", "LaunchAgents");
    const plistPath = join(launchAgentsDir, "app.omnyo.host-daemon.test.plist");

    mkdirSync(launchAgentsDir, { recursive: true });

    const initialPlist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key><string>app.omnyo.host-daemon.test</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>daemon.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>OMNYO_DATA_DIR</key><string>${dataDir}</string>
  </dict>
</dict>
</plist>`;

    writeFileSync(plistPath, initialPlist, "utf8");

    const result = await repairMacosLaunchAgent({
      platform: "darwin",
      uid: 501,
      pid: 7000,
      homeDir: tempRoot,
      dataDir,
      env: {},
      restart: false,
      now: FIXED_NOW,
      canonicalPath: (target) => target,
      isExecutable: () => true,
      readPsOutput: () => " 7000     1 /opt/homebrew/bin/node daemon.js",
      readdir: () => ["app.omnyo.host-daemon.test.plist"],
      readFile: () => readFileSync(plistPath, "utf8"),
      lintPlist: async () => undefined,
      copyBackup: async (source, destination) => {
        writeFileSync(destination, readFileSync(source, "utf8"), "utf8");
      },
      writePlist: async (path, content) => {
        writeFileSync(path, content, "utf8");
      },
      spawnDetached: async () => 1,
    });

    expect(result.supervisorPath).toBe(
      join(dataDir, "bin", "launchd-supervisor.mjs"),
    );
    expect(readFileSync(result.supervisorPath, "utf8")).toContain(
      "ELECTRON_RUN_AS_NODE",
    );
    expect(readFileSync(plistPath, "utf8")).toContain(result.supervisorPath);
  });
});
