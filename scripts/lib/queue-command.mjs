import { execFile, spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const graceMs = 1500;

const windows = process.platform === "win32";

const gateScript = fileURLToPath(new URL("./queue-gate.sh", import.meta.url));

export function groupAlive(pid) {
  if (windows || !Number.isSafeInteger(pid) || pid <= 1) return false;

  try {
    process.kill(-pid, 0);

    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;

    if (error.code === "EPERM") return true;
    throw error;
  }
}

export async function inheritedGroup(claim) {
  const pid = claim?.group;

  if (windows || !pid) return null;

  const { stdout } = await promisify(execFile)(
    "/bin/ps",
    ["-p", String(process.pid), "-o", "pgid="],
    { timeout: 5000 },
  );

  if (Number(stdout.trim()) !== pid || !groupAlive(pid))
    throw new Error("Cannot verify nested build queue process group.");

  return pid;
}

function descriptors(stdio) {
  if (Array.isArray(stdio)) return stdio;

  return Array(3).fill(stdio);
}

export async function runQueueCommand(
  command,
  args,
  {
    cwd,
    env = process.env,
    stdio = "inherit",
    timeoutMs,
    deadlineMs,
    signal,
    group,
    register,
  },
) {
  if (
    timeoutMs !== undefined &&
    (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647)
  )
    throw new Error("No execution time remaining.");
  signal?.throwIfAborted();

  const ownGroup = !windows && !group;

  const child = ownGroup
    ? spawn(gateScript, [command, ...args], {
        cwd,
        env,
        detached: true,
        stdio: [...descriptors(stdio), "pipe"],
      })
    : spawn(command, args, { cwd, env, stdio });

  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr?.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  let failure;
  let escalation;
  let drain;
  let deadline;

  function send(sig) {
    if (!child.pid) return;

    try {
      if (windows)
        spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
        }).on("error", (error) => {
          failure = error;
        });
      else if (ownGroup) process.kill(-child.pid, sig);
      else if (!child.signalCode && child.exitCode === null) child.kill(sig);
    } catch (error) {
      if (error.code !== "ESRCH") {
        failure = error;
        process.stderr.write(
          "[omnyo-build-queue] cleanup uncertain: " + error.message + "\n",
        );
      }
    }
  }

  function stop(error) {
    if (escalation) return;
    failure = error;
    send("SIGTERM");
    escalation = setTimeout(() => send("SIGKILL"), graceMs);
  }

  const abort = () => stop(signal.reason);

  const closed = new Promise((resolve) => {
    child.once("error", (error) => {
      failure = error;
    });
    child.once("exit", (code) => {
      if (!ownGroup || escalation || !groupAlive(child.pid)) return;

      // INVARIANT: A successful Turbo cache restore can finish just before its

      const overdue = () => {
        if (groupAlive(child.pid))
          stop(new Error("Command exited with live descendants."));
      };

      if (code === 0) drain = setTimeout(overdue, graceMs);
      else overdue();
    });
    child.once("close", (code, exitSignal) =>
      resolve({ code, signal: exitSignal }),
    );
  });

  signal?.addEventListener("abort", abort, { once: true });

  try {
    const gate = child.stdio[3];
    gate?.on("error", stop);

    try {
      if (child.pid && !group) await register?.(child.pid);
      signal?.throwIfAborted();

      if (deadlineMs !== undefined) {
        const remaining = deadlineMs - Date.now();

        if (remaining <= 0 || timeoutMs > remaining)
          throw new Error(
            "Overall deadline leaves insufficient execution time.",
          );
        timeoutMs ??= remaining;
      }

      if (timeoutMs !== undefined)
        deadline = setTimeout(() => {
          stop(
            Object.assign(
              new Error("Execution timed out after " + timeoutMs + "ms."),
              { timedOut: true },
            ),
          );

          if (group && groupAlive(group)) {
            try {
              process.kill(-group, "SIGTERM");
            } catch (error) {
              if (error.code !== "ESRCH") failure = error;
            }
          }
        }, timeoutMs);
      gate?.end("run\n");
    } catch (error) {
      gate?.destroy();
      stop(error);
    }

    const result = await closed;

    if (ownGroup && groupAlive(child.pid)) {
      if (!drain) stop(new Error("Command left live descendants."));
      const warnAt = Date.now() + graceMs + 2000;
      let warned = false;

      while (groupAlive(child.pid)) {
        if (!warned && Date.now() > warnAt) {
          process.stderr.write(
            "[omnyo-build-queue] cleanup uncertain, holding queue until group exits\n",
          );
          warned = true;
        }

        await sleep(warned ? 500 : 25);
      }
    }

    // INVARIANT: Abort reasons belong to the caller. AbortError.code is read-only.
    if (signal?.aborted && failure === signal.reason) throw failure;

    if (failure) {
      throw Object.assign(failure, {
        stdout,
        stderr,
        code: result.code,
        signal: result.signal,
      });
    }

    return { ...result, stdout, stderr };
  } finally {
    clearTimeout(drain);
    clearTimeout(deadline);
    clearTimeout(escalation);
    signal?.removeEventListener("abort", abort);
  }
}
