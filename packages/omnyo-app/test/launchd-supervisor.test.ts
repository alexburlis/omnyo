import {
  chmodSync,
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
  createSupervisedChildEnv,
  parseLaunchdSupervisorArgs,
  runLaunchdSupervisor,
  type LaunchdSupervisorState,
} from "../src/launchd-supervisor.js";

const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function createScratchDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratchDirs.push(dir);

  return dir;
}

describe("parseLaunchdSupervisorArgs", () => {
  it("parses direct command and arguments after `--`", () => {
    expect(
      parseLaunchdSupervisorArgs([
        "--",
        "/usr/local/bin/node",
        "omnyo-app.js",
        "--server-port",
        "38886",
      ]),
    ).toEqual({
      caffeinateOnAC: false,
      command: "/usr/local/bin/node",
      args: ["omnyo-app.js", "--server-port", "38886"],
    });
  });

  it("parses `--caffeinate-s` before `--`", () => {
    expect(
      parseLaunchdSupervisorArgs([
        "--caffeinate-s",
        "--",
        "/usr/local/bin/node",
        "entry.js",
      ]),
    ).toEqual({
      caffeinateOnAC: true,
      command: "/usr/local/bin/node",
      args: ["entry.js"],
    });
  });

  it("rejects unknown flags, missing `--`, and missing command", () => {
    expect(() =>
      parseLaunchdSupervisorArgs(["--bad-flag", "--", "/bin/echo"]),
    ).toThrow(/Unknown launchd-supervisor option/u);

    expect(() => parseLaunchdSupervisorArgs(["/bin/echo"])).toThrow(
      /separator/u,
    );

    expect(() => parseLaunchdSupervisorArgs(["--"])).toThrow(/target command/u);
  });
});

describe("createSupervisedChildEnv", () => {
  it("strips ELECTRON_RUN_AS_NODE while preserving all other env keys", () => {
    const childEnv = createSupervisedChildEnv({
      ELECTRON_RUN_AS_NODE: "1",
      HOME: "/Users/tester",
      OMNYO_DATA_DIR: "/Users/tester/.omnyo",
    });

    expect(childEnv.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect("ELECTRON_RUN_AS_NODE" in childEnv).toBe(false);
    expect(childEnv.HOME).toBe("/Users/tester");
    expect(childEnv.OMNYO_DATA_DIR).toBe("/Users/tester/.omnyo");
  });
});

describe("runLaunchdSupervisor", () => {
  it("strips ELECTRON_RUN_AS_NODE for the supervised child and returns exit codes", async () => {
    const scratchDir = createScratchDir("omnyo-launchd-env-");
    const outputFile = join(scratchDir, "env.json");
    const states: LaunchdSupervisorState["phase"][] = [];

    const okResult = await runLaunchdSupervisor({
      argv: [
        "--",
        process.execPath,
        "-e",
        `const fs = require("node:fs"); fs.writeFileSync(process.argv[1], JSON.stringify({ hasKey: "ELECTRON_RUN_AS_NODE" in process.env, val: process.env.ELECTRON_RUN_AS_NODE ?? null }));`,
        outputFile,
      ],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      onStateChange: (state) => {
        states.push(state.phase);
      },
    });

    expect(okResult).toEqual({ exitCode: 0, signal: null });
    expect(states).toEqual(["starting", "running", "exited"]);
    expect(JSON.parse(readFileSync(outputFile, "utf8"))).toEqual({
      hasKey: false,
      val: null,
    });

    const failingResult = await runLaunchdSupervisor({
      argv: ["--", process.execPath, "-e", "process.exit(42);"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });

    expect(failingResult).toEqual({ exitCode: 42, signal: null });
  });

  it("forwards SIGTERM to the running child and exits cleanly", async () => {
    const scratchDir = createScratchDir("omnyo-launchd-sig-");
    const readyFile = join(scratchDir, "ready");
    const states: LaunchdSupervisorState["phase"][] = [];

    const supervisorPromise = runLaunchdSupervisor({
      argv: [
        "--",
        process.execPath,
        "-e",
        `const fs = require("node:fs"); process.on("SIGTERM", () => process.exit(0)); fs.writeFileSync(process.argv[1], "ready"); setInterval(() => {}, 1000);`,
        readyFile,
      ],
      onStateChange: (state) => {
        states.push(state.phase);
      },
    });

    const deadline = Date.now() + 5000;

    while (Date.now() < deadline) {
      try {
        if (readFileSync(readyFile, "utf8") === "ready") {
          break;
        }
      } catch {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
      }
    }

    process.emit("SIGTERM", "SIGTERM");
    const result = await supervisorPromise;

    expect(result).toEqual({ exitCode: 0, signal: null });
    expect(states).toContain("stopping");
    expect(states.at(-1)).toBe("exited");
  });

  it("spawns and stops the darwin caffeinate companion with `-s -w <pid>`", async () => {
    const scratchDir = createScratchDir("omnyo-launchd-caff-");
    const argvFile = join(scratchDir, "caff-argv.json");
    const stoppedFile = join(scratchDir, "caff-stopped");
    const stubCaffeinate = join(scratchDir, "stub-caffeinate");

    writeFileSync(
      stubCaffeinate,
      [
        "#!/usr/bin/env node",
        'const fs = require("node:fs");',
        'const path = require("node:path");',
        'fs.writeFileSync(path.join(__dirname, "caff-argv.json"), JSON.stringify(process.argv.slice(2)));',
        'process.on("SIGTERM", () => { fs.writeFileSync(path.join(__dirname, "caff-stopped"), "stopped"); process.exit(0); });',
        "setInterval(() => {}, 1000);",
      ].join("\n"),
      "utf8",
    );
    chmodSync(stubCaffeinate, 0o755);

    const result = await runLaunchdSupervisor({
      argv: [
        "--caffeinate-s",
        "--",
        process.execPath,
        "-e",
        'const fs = require("node:fs"); const p = process.argv[1]; const deadline = Date.now() + 5000; const t = setInterval(() => { if (fs.existsSync(p) || Date.now() > deadline) { clearInterval(t); process.exit(fs.existsSync(p) ? 0 : 1); } }, 20);',
        "--",
        argvFile,
      ],
      caffeinateBinary: stubCaffeinate,
      pid: 98765,
      platform: "darwin",
    });

    expect(result).toEqual({ exitCode: 0, signal: null });
    expect(JSON.parse(readFileSync(argvFile, "utf8"))).toEqual([
      "-s",
      "-w",
      "98765",
    ]);
    expect(readFileSync(stoppedFile, "utf8")).toBe("stopped");
  });

  it("launches the selected coordinator revision directly and reloads on exit code 75", async () => {
    const dataDir = createScratchDir("omnyo-launchd-coord-");
    const binDir = createScratchDir("omnyo-launchd-node-");
    const nodeStub = join(binDir, "node");
    const logPath = join(dataDir, "launches.jsonl");
    const flagPath = join(dataDir, "reloaded");

    const v1Root = join(
      dataDir,
      "app-versions",
      "1.0.10",
      "node_modules",
      "omnyo-app",
    );

    const v2Root = join(
      dataDir,
      "app-versions",
      "1.0.11",
      "node_modules",
      "omnyo-app",
    );

    for (const [root, version] of [
      [v1Root, "1.0.10"],
      [v2Root, "1.0.11"],
    ] as const) {
      mkdirSync(join(root, "dist"), { recursive: true });
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ version }),
        "utf8",
      );
      writeFileSync(
        join(root, "dist", "omnyo-app.js"),
        [
          'const fs = require("node:fs");',
          'const path = require("node:path");',
          `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ version: ${JSON.stringify(version)}, execArgv: process.execArgv, mode: process.env.OMNYO_APP_UPDATE_MODE, proto: process.env.OMNYO_APP_UPDATE_SHIM_PROTOCOL, bootstrap: process.env.OMNYO_APP_UPDATE_BOOTSTRAP_ENTRY }) + "\\n");`,
          ...(version === "1.0.10"
            ? [
                `if (!fs.existsSync(${JSON.stringify(flagPath)})) {`,
                `  fs.writeFileSync(${JSON.stringify(flagPath)}, "1");`,
                `  fs.writeFileSync(${JSON.stringify(join(dataDir, "omnyo-app-update.json"))}, JSON.stringify({ schemaVersion: 1, current: { kind: "npm", version: "1.0.11", packageRoot: ${JSON.stringify(v2Root)}, nodeAbi: "137" }, pending: null, lastResult: null }));`,
                "  process.exit(75);",
                "}",
              ]
            : []),
          "process.exit(0);",
        ].join("\n"),
        "utf8",
      );
    }

    mkdirSync(join(dataDir, "private-server-update"), { recursive: true });
    writeFileSync(
      join(dataDir, "omnyo-app-update.json"),
      JSON.stringify({
        schemaVersion: 1,
        current: {
          kind: "npm",
          version: "1.0.10",
          packageRoot: v1Root,
          nodeAbi: "137",
        },
        pending: null,
        lastResult: null,
      }),
      "utf8",
    );

    writeFileSync(
      nodeStub,
      `#!/bin/sh\nexec "${process.execPath}" "$@"\n`,
      "utf8",
    );
    chmodSync(nodeStub, 0o755);

    const bootstrapEntry = join(v1Root, "dist", "omnyo-app.js");

    const result = await runLaunchdSupervisor({
      argv: ["--", nodeStub, bootstrapEntry, "--data-dir", dataDir],
      env: { ...process.env, NODE_OPTIONS: "" },
      isUsable: () => true,
      probeNodeAbi: () => "137",
    });

    expect(result).toEqual({ exitCode: 0, signal: null });

    const launches = readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

    expect(launches).toHaveLength(2);
    expect(launches[0]).toMatchObject({
      version: "1.0.10",
      mode: "private",
      proto: "1",
      bootstrap: bootstrapEntry,
    });
    expect(launches[0].execArgv).toContain("--max-old-space-size=96");
    expect(launches[1]).toMatchObject({
      version: "1.0.11",
      mode: "private",
      proto: "1",
      bootstrap: bootstrapEntry,
    });
    expect(launches[1].execArgv).toContain("--max-old-space-size=96");
  });
});
