import { spawn } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { CommandReceipt } from "../contracts/host.js";
import { atomicWrite, readSpec } from "./journal.js";
import { SupervisorMachine } from "./supervisor-machine.js";

export async function runSupervisor(directory: string): Promise<void> {
  const spec = await readSpec(directory);
  const output = openSync(join(directory, "output.log"), "a", 0o600);
  let bytes = 0;

  const base: CommandReceipt = {
    attemptId: spec.attemptId,
    specHash: spec.specHash,
    status: "running",
    pid: process.pid,
    startedAt: Date.now(),
    finishedAt: null,
    exitCode: null,
    reason: null,
    quiescent: false,
    bytes: 0,
  };

  const machine = new SupervisorMachine({
    writeReceipt: (payload) =>
      atomicWrite(
        join(directory, "receipt.json"),
        JSON.stringify({
          ...base,
          status: payload.status,
          exitCode: payload.exitCode,
          reason: payload.detail,
          finishedAt: payload.finishedAt,
          bytes: payload.bytes,
        }),
      ),
    scheduleFinalKill: () =>
      setTimeout(() => {
        try {
          process.kill(-process.pid, "SIGKILL");
        } catch {}
      }, 1000),
    cancelTimer: (timer) => clearTimeout(timer),
    sendGroupSigterm: () => {
      try {
        process.kill(-process.pid, "SIGTERM");
      } catch {}
    },
    getBytes: () => bytes,
  });

  process.on("SIGTERM", () => {
    void machine.requestStop("cancelled", "Command cancelled");
  });
  process.on("disconnect", () => {
    void machine.requestStop("cancelled", "Host worker disconnected");
  });
  process.on("message", (value) => {
    if (value === "cancel") void machine.requestStop("cancelled", "Command cancelled");
  });

  const canStart = await machine.writeInitial();

  if (!canStart) {
    await machine.flush();
    closeSync(output);
    process.exit(0);
  }

  const program = spec.argv[0];

  if (!program) throw new Error("Missing executable");

  const child = spawn(program, spec.argv.slice(1), {
    cwd: spec.cwd,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LANG: process.env.LANG,
      TMPDIR: process.env.TMPDIR,
    },
  });

  const deadlineTimer = setTimeout(
    () => {
      void machine.requestStop("timed-out", "Command deadline exceeded");
    },
    Math.max(1, spec.deadlineAt - Date.now()),
  );

  if (!machine.markRunning(child, deadlineTimer)) {
    try {
      child.kill("SIGKILL");
    } catch {}

    await machine.flush();
    closeSync(output);
    process.exit(0);
  }

  function accept(chunk: Buffer) {
    if (machine.current.kind !== "running") return;

    const available = Math.max(0, spec.outputBytes - bytes);
    const portion = chunk.subarray(0, available);

    if (portion.length) writeSync(output, portion);
    bytes += portion.length;

    if (chunk.length > available) void machine.requestStop("failed", "OUTPUT_LIMIT");
  }

  child.stdout?.on("data", accept);
  child.stderr?.on("data", accept);
  child.once("error", () => {
    void machine.requestStop("failed", "Unable to start executable");
  });
  child.once("close", (code) => {
    void machine.handleClose(code).then((settled) => {
      if (!settled) return;

      closeSync(output);

      try {
        process.kill(-process.pid, "SIGTERM");
      } catch {}

      setTimeout(() => {
        try {
          process.kill(-process.pid, "SIGKILL");
        } catch {}
      }, 100);
    });
  });
}
