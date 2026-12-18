import { execFileSync, fork, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  TASKPOLICY_PATH,
  execPortableFile,
  getDefaultWorkloadQosClamp,
  resolveWorkloadQosForkOptions,
  resolveWorkloadQosLaunch,
  resolveWorkloadQosLaunchForAbsolutePath,
  enableProcessLauncherWorker,
  setDefaultWorkloadQosClamp,
  spawnPortableOutputProcess,
} from "../src/index.js";
import { runInProcessLauncherWorker } from "../src/process-launcher.js";

const tempDirs: string[] = [];

afterEach(() => {
  setDefaultWorkloadQosClamp(undefined);

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();

    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("workload QoS launch wrapper", () => {
  it.each(["node", "./node", "../bin/node"])(
    "rejects %s for host launches before checking the utility clamp",
    (command) => {
      for (const qosClamp of [null, "utility"] as const) {
        expect(() =>
          resolveWorkloadQosLaunchForAbsolutePath(
            { command, args: [], qosClamp, hasTaskpolicy: () => true },
            "darwin",
          ),
        ).toThrow(/absolute path/u);
      }
    },
  );

  it("preserves the host executable and argument boundaries with and without taskpolicy", () => {
    const launch = {
      command: process.execPath,
      args: ["--", "two words", "a'b"],
      hasTaskpolicy: () => true,
    };

    setDefaultWorkloadQosClamp("utility");
    expect(resolveWorkloadQosLaunchForAbsolutePath(launch, "darwin")).toEqual({
      command: TASKPOLICY_PATH,
      args: ["-c", "utility", launch.command, ...launch.args],
    });
    expect(resolveWorkloadQosLaunchForAbsolutePath(launch, "linux")).toEqual({
      command: launch.command,
      args: launch.args,
    });
  });

  it("wraps existing executables with taskpolicy on darwin only and preserves ENOENT for missing binaries", async () => {
    const wrapped = resolveWorkloadQosLaunch(
      {
        command: process.execPath,
        args: ["-v"],
        qosClamp: "utility",
        hasTaskpolicy: () => true,
      },
      "darwin",
    );

    expect(wrapped).toEqual({
      command: TASKPOLICY_PATH,
      args: ["-c", "utility", process.execPath, "-v"],
    });

    expect(
      resolveWorkloadQosLaunch(
        {
          command: process.execPath,
          args: ["-v"],
          qosClamp: "utility",
          hasTaskpolicy: () => true,
        },
        "linux",
      ),
    ).toEqual({ command: process.execPath, args: ["-v"] });

    const missing = resolveWorkloadQosLaunch(
      {
        command: "omnyo-definitely-missing-binary-12345",
        args: [],
        qosClamp: "utility",
        hasTaskpolicy: () => true,
      },
      "darwin",
    );

    expect(missing).toEqual({
      command: "omnyo-definitely-missing-binary-12345",
      args: [],
    });

    setDefaultWorkloadQosClamp("utility");
    expect(getDefaultWorkloadQosClamp()).toBe("utility");

    await expect(
      new Promise((resolve, reject) => {
        const child = spawnPortableOutputProcess({
          command: "omnyo-definitely-missing-binary-12345",
          args: [],
        });

        child.once("error", reject);
        child.once("exit", (code) => resolve(code));
      }),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("checks cwd-relative executables against cwd and honors default clamp unless overridden with null", () => {
    const dir = mkdtempSync(join(tmpdir(), "omnyo-qos-rel-"));
    tempDirs.push(dir);

    const missingRel = resolveWorkloadQosLaunch(
      {
        command: "./missing-rel-script",
        args: ["--flag"],
        cwd: dir,
        qosClamp: "utility",
        hasTaskpolicy: () => true,
      },
      "darwin",
    );

    expect(missingRel).toEqual({
      command: "./missing-rel-script",
      args: ["--flag"],
    });

    setDefaultWorkloadQosClamp("utility");

    expect(
      resolveWorkloadQosLaunch(
        {
          command: process.execPath,
          args: ["-v"],
          qosClamp: null,
          hasTaskpolicy: () => true,
        },
        "darwin",
      ),
    ).toEqual({ command: process.execPath, args: ["-v"] });
  });

  it("preserves process.execArgv in fork options when execArgv is omitted", () => {
    const omitted = resolveWorkloadQosForkOptions(
      { stdio: ["ignore", "pipe", "pipe", "ipc"] },
      "utility",
      "darwin",
      () => true,
    );

    expect(omitted.execPath).toBe(TASKPOLICY_PATH);
    expect(omitted.execArgv).toEqual([
      "-c",
      "utility",
      process.execPath,
      ...process.execArgv,
    ]);

    const explicit = resolveWorkloadQosForkOptions(
      { execArgv: ["--no-warnings"], stdio: ["ignore", "pipe", "pipe", "ipc"] },
      "utility",
      "darwin",
      () => true,
    );

    expect(explicit.execArgv).toEqual([
      "-c",
      "utility",
      process.execPath,
      "--no-warnings",
    ]);
  });

  it.runIf(process.platform === "darwin")(
    "propagates utility QoS through worker-thread launcher and advanced IPC without changing child PID",
    async () => {
      setDefaultWorkloadQosClamp("utility");
      const stopLauncher = enableProcessLauncherWorker();

      try {
        const result = await runInProcessLauncherWorker(
          process.execPath,
          [
            "-e",
            `
              const { execFileSync } = require("node:child_process");
              process.stdout.write(execFileSync("/bin/ps", ["-o", "pri=", "-p", String(process.pid)], { encoding: "utf8" }).trim());
            `,
          ],
          { cwd: process.cwd(), env: process.env, maxBuffer: 65_536 },
        );

        expect(Number(result.stdout.trim())).toBeLessThanOrEqual(20);

        const portableResult = await execPortableFile(
          process.execPath,
          [
            "-e",
            `
              const { execFileSync } = require("node:child_process");
              process.stdout.write(execFileSync("/bin/ps", ["-o", "pri=", "-p", String(process.pid)], { encoding: "utf8" }).trim());
            `,
          ],
          {
            cwd: process.cwd(),
            env: process.env,
            maxBuffer: 65_536,
            qosClamp: "utility",
          },
        );

        expect(Number(portableResult.stdout.trim())).toBeLessThanOrEqual(20);
      } finally {
        await stopLauncher();
      }

      const message = await new Promise<{
        pid: number;
        pri: number;
        grandchildPri: number;
        bytes: number[];
      }>((resolve, reject) => {
        const script = `
          const { execFileSync } = require("node:child_process");
          const pri = Number(execFileSync("/bin/ps", ["-o", "pri=", "-p", String(process.pid)], { encoding: "utf8" }).trim());
          const grandchildPri = Number(execFileSync(process.execPath, ["-e", "const { execFileSync } = require('node:child_process'); console.log(execFileSync('/bin/ps', ['-o', 'pri=', '-p', String(process.pid)], { encoding: 'utf8' }).trim());"], { encoding: "utf8" }).trim());
          process.send({ pid: process.pid, pri, grandchildPri, payload: new Uint8Array([4, 5, 6]) });
          process.exit(0);
        `;

        const forkOpts = resolveWorkloadQosForkOptions(
          {
            execArgv: [],
            serialization: "advanced" as const,
            stdio: ["ignore", "pipe", "pipe", "ipc"] as const,
          },
          "utility",
          "darwin",
        );

        const child = spawn(
          forkOpts.execPath ?? process.execPath,
          [...(forkOpts.execArgv ?? []), "-e", script],
          {
            serialization: "advanced",
            stdio: ["ignore", "pipe", "pipe", "ipc"],
          },
        );

        let payload:
          | {
              pid: number;
              pri: number;
              grandchildPri: number;
              bytes: number[];
            }
          | undefined;

        child.once("error", reject);
        child.on(
          "message",
          (msg: {
            pid: number;
            pri: number;
            grandchildPri: number;
            payload: Uint8Array;
          }) => {
            expect(msg.pid).toBe(child.pid);
            expect(msg.payload).toBeInstanceOf(Uint8Array);
            payload = {
              pid: msg.pid,
              pri: msg.pri,
              grandchildPri: msg.grandchildPri,
              bytes: [...msg.payload],
            };
          },
        );
        child.once("exit", (code) => {
          if (code === 0 && payload !== undefined) resolve(payload);
          else reject(new Error(`Unexpected exit ${code}`));
        });
      });

      expect(message.bytes).toEqual([4, 5, 6]);
      expect(message.pri).toBeLessThanOrEqual(20);
      expect(message.grandchildPri).toBeLessThanOrEqual(20);
      expect(typeof fork).toBe("function");
      expect(typeof execFileSync).toBe("function");
    },
  );
});
