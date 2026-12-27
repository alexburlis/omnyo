import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

export function cliEnvironment(provider) {
  return Object.fromEntries(
    [
      "PATH",
      "HOME",
      ...(provider === "codex" ? ["CODEX_HOME"] : []),
      "SystemRoot",
      "USERPROFILE",
      "TMPDIR",
    ]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  );
}

export async function exchangeWithCli(provider, args, options, exchange) {
  const { cwd, timeoutMs } = options;

  const signal = AbortSignal.any([
    AbortSignal.timeout(timeoutMs),
    ...(options.signal ? [options.signal] : []),
  ]);

  const child = spawn(provider, args, {
    cwd,
    env: cliEnvironment(provider),
    stdio: ["pipe", "pipe", "ignore"],
  });

  const stop = () => child.kill("SIGKILL");
  const closed = once(child, "close").catch(() => null);
  signal.addEventListener("abort", stop, { once: true });
  child.stdin.on("error", stop);

  const input = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();

  let sequence = 0;
  let stage = "start";

  const write = (msg) =>
    child.stdin.write(
      JSON.stringify(provider === "agy" ? { jsonrpc: "2.0", ...msg } : msg) +
        "\n",
    );

  async function read() {
    const { value, done } = await input.next();

    if (done || value.length > 8 * 1024 * 1024)
      throw new Error("Missing or oversized response");

    return JSON.parse(value);
  }

  async function request(method, params, receive) {
    stage = method;
    const id = ++sequence;
    write({ id, method, params });

    for (;;) {
      const r = await read();

      if (receive && r.method) {
        receive(r);
        continue;
      }

      if (r.id == null) continue;

      if (r.method || r.id !== id || r.error || !r.result)
        throw new Error("Invalid response");

      return r.result;
    }
  }

  try {
    signal.throwIfAborted();

    return await exchange({ read, write, request }, options);
  } catch (error) {
    const known = [
      "Unavailable permission",
      "Unexpected request",
      "Unexpected tool",
      "Wrong session",
      "Missing or oversized response",
      "Invalid response",
    ];

    if (known.includes(error.message))
      return {
        status: "invalid",
        reason: provider + "-" + stage + "-" + error.message,
      };

    return {
      status: "blocked",
      reason: signal.aborted ? "canceled-or-timed-out" : provider + "-" + stage,
    };
  } finally {
    signal.removeEventListener("abort", stop);
    child.stdin.end();
    const timer = setTimeout(stop, 2000);
    await closed;
    clearTimeout(timer);
  }
}
