import type { MessageBoxOptions } from "electron";
import { attachBotOwnerDialog } from "../src/bot-owner-dialog.js";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createOmnyoAppProcessLaunch,
  createOmnyoAppProcessEnv,
  resolveOmnyoAppProcessRuntime,
  startOmnyoAppProcess,
  type OmnyoAppProcess,
} from "../src/app-process.js";

interface TempScript {
  path: string;
  root: string;
}

interface WaitForLogArgs {
  process: OmnyoAppProcess;
  text: string;
}

interface CreateTempScriptArgs {
  contents: string;
}

interface LinuxProcessStat {
  processGroupId: number;
  state: string;
}

const tempScripts: TempScript[] = [];

const processes: OmnyoAppProcess[] = [];

const execFileAsync = promisify(execFile);

const posixIt = process.platform === "win32" ? it.skip : it;

async function readLinuxProcessStat(pid: number): Promise<LinuxProcessStat> {
  const stat = await readFile(`/proc/${String(pid)}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");

  return {
    processGroupId: Number(fields[2]),
    state: fields[0] ?? "",
  };
}

async function createTempScript(
  args: CreateTempScriptArgs,
): Promise<TempScript> {
  const root = await mkdtemp(join(tmpdir(), "omnyo-desktop-process-"));
  const path = join(root, "child.mjs");
  await writeFile(path, args.contents, "utf8");
  const script = { path, root };
  tempScripts.push(script);

  return script;
}

function waitForLog(args: WaitForLogArgs): Promise<void> {
  if (args.process.logs.text().includes(args.text)) {
    return Promise.resolve();
  }

  return new Promise<void>((resolvePromise, rejectPromise) => {
    let settled = false;

    const finish = (error?: Error): void => {
      if (settled) {
        return;
      }

      settled = true;
      args.process.childProcess.stdout?.off("data", handleData);
      args.process.childProcess.stderr?.off("data", handleData);
      args.process.childProcess.off("exit", handleExit);

      if (error === undefined) {
        resolvePromise();
      } else {
        rejectPromise(error);
      }
    };

    const handleData = (): void => {
      if (args.process.logs.text().includes(args.text)) {
        finish();
      }
    };

    const handleExit = (): void => {
      finish(
        new Error(
          `Process exited before log line: ${args.text}\n${args.process.logs.text()}`,
        ),
      );
    };

    args.process.childProcess.stdout?.on("data", handleData);
    args.process.childProcess.stderr?.on("data", handleData);
    args.process.childProcess.once("exit", handleExit);
    handleData();

    if (
      args.process.childProcess.exitCode !== null ||
      args.process.childProcess.signalCode !== null
    ) {
      handleExit();
    }
  });
}

afterEach(async () => {
  for (const processEntry of processes.splice(0)) {
    if (
      processEntry.childProcess.exitCode === null &&
      processEntry.childProcess.signalCode === null
    ) {
      await processEntry.stop({
        killSignal: "SIGKILL",
        killTimeoutMs: 1_000,
        signal: "SIGTERM",
        timeoutMs: 5_000,
      });
    }
  }

  while (tempScripts.length > 0) {
    const script = tempScripts.pop();

    if (script !== undefined) {
      await rm(script.root, { force: true, recursive: true });
    }
  }
});

describe("Omnyo app process", () => {
  it("only accepts the current native decision across both child process hops", async () => {
    const app = startOmnyoAppProcess({
      bridgePath: join(__dirname, "fixtures", "bot-owner-bridge.mjs"),
      cwd: __dirname,
      env: { ...process.env, OMNYO_APP_SURFACE: "desktop" },
      logLineLimit: 20,
      runtime: {
        executablePath: process.execPath,
        kind: "direct",
        mode: "node",
      },
    });

    processes.push(app);
    let firstNonce: string | null = null;
    app.childProcess.on("message", (message: { nonce: string }) => {
      firstNonce ??= message.nonce;
    });

    const aborted = vi.fn();

    const decisions = vi
      .fn<(options: MessageBoxOptions) => Promise<number>>(async () => 1)
      .mockImplementationOnce(async () => 1)
      .mockImplementationOnce(async () => {
        app.childProcess.send({
          channel: "omnyo-bot-owner/decision",
          nonce: firstNonce,
          allowed: true,
        });

        return 0;
      })
      .mockImplementationOnce(
        async ({ signal }) =>
          new Promise((resolve) => {
            signal?.addEventListener("abort", () => {
              aborted();
              resolve(1);
            });
          }),
      );

    attachBotOwnerDialog(app.childProcess, decisions);
    expect((await app.exit).code).toBe(0);
    expect(app.logs.text().split("\n")).toEqual([
      "allowed",
      "denied",
      "denied",
      "allowed",
    ]);
    expect(aborted).toHaveBeenCalledOnce();
    expect(decisions).toHaveBeenCalledTimes(4);
    expect(decisions).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({
        buttons: ["Cancel", "Allow & start"],
        defaultId: 0,
        cancelId: 0,
        detail: expect.stringMatching(
          /retry123[\s\S]+only to the matching automation/u,
        ),
      }),
    );
    expect(decisions).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        buttons: ["Decline", "Allow bot administration"],
        defaultId: 0,
        cancelId: 0,
        message: expect.stringContaining("Local browser"),
        detail: expect.stringMatching(
          /Alex[\s\S]+This Mac[\s\S]+abcdef12[\s\S]+seven days/u,
        ),
      }),
    );
    expect(app.logs.text()).not.toContain(firstNonce);
  });

  it("uses the dev Node executable without Electron node mode", () => {
    const env = createOmnyoAppProcessEnv({
      env: {
        ELECTRON_RUN_AS_NODE: "1",
      },
      runtimeMode: "node",
    });

    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it("uses Electron node mode for packaged runtimes", () => {
    const runtime = resolveOmnyoAppProcessRuntime({
      env: {},
      isPackaged: true,
      platform: "darwin",
      processExecPath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
    });

    expect(runtime).toEqual({
      executablePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      kind: "direct",
      mode: "electron-node",
    });
    expect(
      createOmnyoAppProcessEnv({
        env: {},
        runtimeMode: runtime.mode,
      }).ELECTRON_RUN_AS_NODE,
    ).toBe("1");
  });

  it("gives a packaged Linux bridge its own AppImage mount", () => {
    expect(
      resolveOmnyoAppProcessRuntime({
        env: {
          APPIMAGE: "/home/user/Apps/omnyo-x86_64.AppImage",
          APPDIR: "/tmp/.mount_omnyo",
        },
        isPackaged: true,
        platform: "linux",
        processExecPath: "/tmp/.mount_omnyo/omnyo",
      }),
    ).toEqual({
      appDirPath: "/tmp/.mount_omnyo",
      executablePath: "/home/user/Apps/omnyo-x86_64.AppImage",
      kind: "appimage",
      mode: "electron-node",
    });
  });

  posixIt("imports the bridge from the child AppImage mount", async () => {
    const desktopMountScript = await createTempScript({
      contents: 'process.stdout.write("desktop mount\\n");\n',
    });

    const childMountScript = await createTempScript({
      contents: 'process.stdout.write("child mount\\n");\n',
    });

    const launch = createOmnyoAppProcessLaunch({
      bridgePath: desktopMountScript.path,
      env: process.env,
      runtime: {
        appDirPath: desktopMountScript.root,
        executablePath: process.execPath,
        kind: "appimage",
        mode: "electron-node",
      },
    });

    expect(launch.args.slice(-3)).toEqual([
      "--",
      desktopMountScript.path,
      "--no-sandbox",
    ]);

    if (process.platform !== "linux") {
      return;
    }

    const result = await execFileAsync(launch.executablePath, launch.args, {
      env: {
        ...launch.env,
        APPDIR: childMountScript.root,
      },
    });

    expect(result.stdout).toBe("child mount\n");
  });

  it.skipIf(process.platform !== "linux")(
    "anchors the process group while supervising descendants after the bridge exits",
    async () => {
      const script = await createTempScript({
        contents: `
import { spawn } from "node:child_process";
const grandchild = spawn(
  process.execPath,
  ["--eval", "setInterval(() => undefined, 1000)"],
  { stdio: "inherit" },
);
process.stdout.write(\`grandchild=\${grandchild.pid}\\n\`);
`,
      });

      const processEntry = startOmnyoAppProcess({
        bridgePath: script.path,
        cwd: script.root,
        env: {
          ...process.env,
          APPDIR: script.root,
        },
        logLineLimit: 20,
        runtime: {
          appDirPath: script.root,
          executablePath: process.execPath,
          kind: "appimage",
          mode: "electron-node",
        },
      });

      processes.push(processEntry);
      await waitForLog({
        process: processEntry,
        text: "grandchild=",
      });

      const grandchildPid = Number(
        processEntry.logs.text().match(/grandchild=(\d+)/u)?.[1],
      );

      expect(grandchildPid).toBeGreaterThan(0);
      const supervisorStat = await readLinuxProcessStat(processEntry.pid);
      const grandchildStat = await readLinuxProcessStat(grandchildPid);
      expect(supervisorStat.processGroupId).toBe(processEntry.pid);
      expect(supervisorStat.state).not.toBe("Z");
      expect(grandchildStat.processGroupId).toBe(processEntry.pid);
      expect(grandchildStat.state).not.toBe("Z");
      await new Promise<void>((resolvePromise) => {
        setTimeout(resolvePromise, 50);
      });
      expect(processEntry.childProcess.exitCode).toBeNull();

      await processEntry.stop({
        killSignal: "SIGKILL",
        killTimeoutMs: 1_000,
        signal: "SIGTERM",
        timeoutMs: 5_000,
      });

      const stoppedGrandchild = await readLinuxProcessStat(grandchildPid).catch(
        (error: unknown) => {
          if (
            error instanceof Error &&
            "code" in error &&
            (error.code === "ENOENT" || error.code === "ESRCH")
          ) {
            return null;
          }

          throw error;
        },
      );

      expect(
        stoppedGrandchild === null || stoppedGrandchild.state === "Z",
      ).toBe(true);
    },
  );

  it("uses the inner executable for an unpacked Linux build", () => {
    expect(
      resolveOmnyoAppProcessRuntime({
        env: {},
        isPackaged: true,
        platform: "linux",
        processExecPath: "/opt/omnyo/omnyo",
      }),
    ).toEqual({
      executablePath: "/opt/omnyo/omnyo",
      kind: "direct",
      mode: "electron-node",
    });
  });

  it("requires the host Node executable in desktop dev mode", () => {
    expect(() =>
      resolveOmnyoAppProcessRuntime({
        env: {},
        isPackaged: false,
        platform: "linux",
        processExecPath: "/path/to/electron",
      }),
    ).toThrow("OMNYO_DESKTOP_NODE_EXEC_PATH is required");

    expect(
      resolveOmnyoAppProcessRuntime({
        env: {
          OMNYO_DESKTOP_NODE_EXEC_PATH: "/usr/local/bin/node",
        },
        isPackaged: false,
        platform: "linux",
        processExecPath: "/path/to/electron",
      }),
    ).toEqual({
      executablePath: "/usr/local/bin/node",
      kind: "direct",
      mode: "node",
    });
  });

  posixIt("escalates to SIGKILL when the bridge ignores SIGTERM", async () => {
    const script = await createTempScript({
      contents: `
process.on("SIGTERM", () => {
  process.stdout.write("ignored SIGTERM\\n");
});
process.stdout.write("ready\\n");
setInterval(() => undefined, 1000);
`,
    });

    const processEntry = startOmnyoAppProcess({
      bridgePath: script.path,
      cwd: script.root,
      env: process.env,
      logLineLimit: 20,
      runtime: {
        executablePath: process.execPath,
        kind: "direct",
        mode: "node",
      },
    });

    processes.push(processEntry);
    await waitForLog({
      process: processEntry,
      text: "ready",
    });
    processEntry.childProcess.kill("SIGTERM");
    await waitForLog({
      process: processEntry,
      text: "ignored SIGTERM",
    });
    const killSpy = vi.spyOn(processEntry.childProcess, "kill");

    await processEntry.stop({
      killSignal: "SIGKILL",
      killTimeoutMs: 1_000,
      signal: "SIGTERM",
      timeoutMs: 50,
    });

    const exit = await processEntry.exit;
    expect(killSpy).toHaveBeenNthCalledWith(1, "SIGTERM");
    expect(killSpy).toHaveBeenNthCalledWith(2, "SIGKILL");
    expect(exit.signal).toBe("SIGKILL");
  });

  posixIt(
    "retains an unconfirmed identity shutdown without escalation or a second signal",
    async () => {
      const script = await createTempScript({
        contents: `
import {existsSync} from 'node:fs';
process.on('SIGTERM',()=>process.stdout.write('held idle stop observed\\n'));
process.stdout.write('ready\\n');
setInterval(()=>{if(existsSync(new URL('./release',import.meta.url)))process.exit(0)},10);
`,
      });

      const entry = startOmnyoAppProcess({
        bridgePath: script.path,
        cwd: script.root,
        env: { PATH: process.env.PATH },
        logLineLimit: 20,
        runtime: {
          executablePath: process.execPath,
          kind: "direct",
          mode: "node",
        },
      });

      processes.push(entry);
      await waitForLog({ process: entry, text: "ready" });
      const signal = vi.spyOn(entry.childProcess, "kill");
      await expect(
        entry.stop({ mode: "graceful-only", signal: "SIGTERM", timeoutMs: 50 }),
      ).rejects.toThrow("without replay or escalation");
      await expect(
        entry.stop({ mode: "graceful-only", signal: "SIGTERM", timeoutMs: 50 }),
      ).rejects.toThrow("without replay or escalation");
      expect(signal).toHaveBeenCalledTimes(1);
      expect(signal).toHaveBeenCalledWith("SIGTERM");
      expect(() => process.kill(entry.pid, 0)).not.toThrow();
      await writeFile(join(script.root, "release"), "release owned fixture");
      expect(await entry.exit).toMatchObject({ code: 0, signal: null });
    },
  );
});
