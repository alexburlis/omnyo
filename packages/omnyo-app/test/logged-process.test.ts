import { execFileSync, type ChildProcess } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  managedProcessQosClamp,
  resolveLoggedProcessLaunch,
  spawnLoggedProcess,
} from "../src/logged-process.js";

const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "omnyo-logged-process-"));
  scratchDirs.push(dir);

  return dir;
}

function waitForExit(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Child stalled while writing logs"));
    }, 5_000);

    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

describe("spawnLoggedProcess", () => {
  it.each(["server", "host-daemon"] as const)(
    "captures %s stdout and stderr bursts without a parent stream reader",
    async (logName) => {
      const logDir = join(scratchDir(), "logs");

      const child = spawnLoggedProcess({
        command: process.execPath,
        args: [
          "-e",
          `
            const { fstatSync } = require("node:fs");
            if (!fstatSync(1).isFile() || !fstatSync(2).isFile()) process.exit(2);
            console.log("o".repeat(2 * 1024 * 1024));
            console.error("e".repeat(2 * 1024 * 1024));
            setImmediate(() => console.log("event loop responsive"));
          `,
        ],
        env: process.env,
        logDir,
        logName,
      });

      expect(await waitForExit(child)).toBe(0);
      const logPath = join(logDir, `${logName}-stdio.log`);
      expect(readFileSync(logPath, "utf8")).toBe(
        `${"o".repeat(2 * 1024 * 1024)}\n${"e".repeat(2 * 1024 * 1024)}\nevent loop responsive\n`,
      );

      if (process.platform !== "win32")
        expect(statSync(logPath).mode & 0o777).toBe(0o600);
    },
  );

  it("preserves output across child restarts, including early failures", async () => {
    const logDir = scratchDir();

    for (const message of ["first startup", "second startup"]) {
      const child = spawnLoggedProcess({
        command: process.execPath,
        args: [
          "-e",
          `console.error(${JSON.stringify(message)}); process.exit(1);`,
        ],
        env: process.env,
        logDir,
        logName: "server",
      });

      expect(await waitForExit(child)).toBe(1);
    }

    expect(readFileSync(join(logDir, "server-stdio.log"), "utf8")).toBe(
      "first startup\nsecond startup\n",
    );
  });

  it("moves an oversized capture aside at spawn, keeping its last 10 MB", async () => {
    const logDir = scratchDir();
    const logPath = join(logDir, "host-daemon-stdio.log");
    const previousPath = join(logDir, "host-daemon-stdio.1.log");
    writeFileSync(previousPath, "older capture");
    writeFileSync(logPath, "oversized capture");
    truncateSync(logPath, 25 * 1024 * 1024);
    appendFileSync(logPath, "crash before restart\n");

    const child = spawnLoggedProcess({
      command: process.execPath,
      args: ["-e", `console.error("fresh startup"); process.exit(1);`],
      env: process.env,
      logDir,
      logName: "host-daemon",
    });

    expect(await waitForExit(child)).toBe(1);
    expect(readFileSync(logPath, "utf8")).toBe("fresh startup\n");
    expect(statSync(previousPath).size).toBe(10 * 1024 * 1024);
    expect(
      readFileSync(previousPath, "utf8").endsWith("crash before restart\n"),
    ).toBe(true);
  });

  it("trims an oversized previous capture left by an earlier run", async () => {
    const logDir = scratchDir();
    const previousPath = join(logDir, "server-stdio.1.log");
    mkdirSync(logDir, { recursive: true });
    writeFileSync(previousPath, "older capture");
    truncateSync(previousPath, 600 * 1024 * 1024);
    appendFileSync(previousPath, "last line\n");

    const child = spawnLoggedProcess({
      command: process.execPath,
      args: ["-e", "process.exit(0)"],
      env: process.env,
      logDir,
      logName: "server",
    });

    expect(await waitForExit(child)).toBe(0);
    expect(statSync(previousPath).size).toBe(10 * 1024 * 1024);
    expect(readFileSync(previousPath, "utf8").endsWith("last line\n")).toBe(
      true,
    );
  });

  it("fails instead of falling back to terminal output when logs cannot be opened", () => {
    const logDir = scratchDir();
    const blockedPath = join(logDir, "not-a-directory");
    writeFileSync(blockedPath, "occupied");
    expect(() =>
      spawnLoggedProcess({
        command: process.execPath,
        args: ["-e", "process.exit(0)"],
        env: process.env,
        logDir: blockedPath,
        logName: "server",
      }),
    ).toThrow();
  });

  it("reports executable spawn failures", async () => {
    const logDir = scratchDir();

    const child = spawnLoggedProcess({
      command: join(logDir, "missing-executable"),
      args: [],
      env: process.env,
      logDir,
      logName: "server",
    });

    await expect(waitForExit(child)).rejects.toThrow("ENOENT");
  });
});

describe("macOS QoS clamp", () => {
  it("leaves both server and host daemon unclamped at Interactive priority", () => {
    expect(managedProcessQosClamp("daemon")).toBeUndefined();
    expect(managedProcessQosClamp("server")).toBeUndefined();
  });

  it("wraps the command in taskpolicy only on macOS", () => {
    const launch = { command: "/bin/node", args: ["daemon.js", "--x"] };

    expect(
      resolveLoggedProcessLaunch({ ...launch, qosClamp: "utility" }, "darwin"),
    ).toEqual({
      command: "/usr/sbin/taskpolicy",
      args: ["-c", "utility", "/bin/node", "daemon.js", "--x"],
    });

    for (const platform of ["linux", "win32"] as const)
      expect(
        resolveLoggedProcessLaunch(
          { ...launch, qosClamp: "utility" },
          platform,
        ),
      ).toEqual(launch);

    expect(resolveLoggedProcessLaunch(launch, "darwin")).toEqual(launch);
  });

  it.runIf(process.platform === "darwin")(
    "keeps the PID and IPC channel and caps descendants at the utility tier, whatever the runner's own tier",
    async () => {
      const logDir = scratchDir();

      const priority = (pid: number) =>
        Number(
          execFileSync("/bin/ps", ["-o", "pri=", "-p", String(pid)], {
            encoding: "utf8",
          }).trim(),
        );

      const report = (qosClamp?: "utility") => {
        const child = spawnLoggedProcess({
          command: process.execPath,
          args: [
            "-e",
            `
              const { spawn } = require("node:child_process");
              const grandchild = spawn("/bin/sleep", ["5"]);
              process.on("message", () => {
                process.send({ pid: process.pid, grandchild: grandchild.pid });
              });
              process.on("disconnect", () => {
                grandchild.kill();
                process.exit(0);
              });
            `,
          ],
          env: process.env,
          ipc: true,
          logDir,
          logName: "host-daemon",
          ...(qosClamp ? { qosClamp } : {}),
        });

        return new Promise<{
          child: ChildProcess;
          pid: number;
          grandchild: number;
        }>((resolve, reject) => {
          child.once("error", reject);
          child.once("message", (message) =>
            resolve({
              child,
              ...(message as { pid: number; grandchild: number }),
            }),
          );
          child.send("report");
        });
      };

      const [clamped, plain] = await Promise.all([report("utility"), report()]);

      try {
        expect(clamped.pid).toBe(clamped.child.pid);

        const clampedPriority = priority(clamped.pid);
        expect(clampedPriority).toBeLessThanOrEqual(20);
        expect(clampedPriority).toBeLessThanOrEqual(priority(plain.pid));
        expect(priority(clamped.grandchild)).toBeLessThanOrEqual(20);
      } finally {
        for (const run of [clamped, plain]) {
          const exited = waitForExit(run.child);
          run.child.disconnect();
          expect(await exited).toBe(0);
        }
      }
    },
  );
});
