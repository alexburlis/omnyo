import {
  chmodSync,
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
});
