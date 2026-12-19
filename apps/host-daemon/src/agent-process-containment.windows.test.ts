import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { startWindowsHostJob } from "@omnyo/process-utils";
import { expect, it, onTestFinished, vi } from "vitest";
import { createAgentProcessContainment } from "./agent-process-containment.js";

const spawn = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn,
}));

function mockHelper(ready = true) {
  const commands: string[] = [];

  const helper = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });

  const reply = (message: object) => {
    helper.stdout.write(`${JSON.stringify(message)}\n`);
  };

  helper.stdin.on("data", (chunk: Buffer) =>
    commands.push(chunk.toString().trim()),
  );
  helper.kill.mockImplementation(() => helper.emit("close", null, "SIGTERM"));
  spawn.mockImplementationOnce(() => {
    if (ready) queueMicrotask(() => reply({ type: "ready" }));

    return helper;
  });
  onTestFinished(() => {
    helper.emit("close", 0, null);
    vi.useRealTimers();
  });

  return { helper, commands, reply };
}

const options = { memoryLimitBytes: 512 * 1024 * 1024, requestTimeoutMs: 100 };

it("keeps the existing Windows job through an adoption timeout and drains the late reply before reuse", async () => {
  const { helper, commands, reply } = mockHelper();
  const job = await startWindowsHostJob(options);
  const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const startJob = vi.fn(async () => job);

  const containment = createAgentProcessContainment({
    env: {},
    logger,
    platform: "win32",
    startJob,
  });

  if (!containment) throw new Error("Missing Windows containment");
  vi.useFakeTimers();

  const observedAt = Date.now();
  const first = containment.contain(101);
  vi.setSystemTime(observedAt + 5);
  await vi.advanceTimersByTimeAsync(0);
  expect(commands).toEqual([
    `adopt 101 ${observedAt} ${Date.now() + options.requestTimeoutMs}`,
  ]);
  reply({ type: "adopted", pid: 101 });
  await first;

  const timeout = { code: "windows_job_timeout" };

  const timedOut = expect(containment.contain(202)).rejects.toMatchObject(
    timeout,
  );

  const queued = expect(containment.contain(303)).rejects.toMatchObject(
    timeout,
  );

  await vi.advanceTimersByTimeAsync(options.requestTimeoutMs);
  await Promise.all([timedOut, queued]);

  expect(helper.kill).not.toHaveBeenCalled();
  expect(helper.stdin.writableEnded).toBe(false);
  await expect(containment.contain(404)).rejects.toMatchObject(timeout);
  expect(commands).toHaveLength(2);
  expect(logger.error).toHaveBeenCalledWith(
    expect.objectContaining({ pid: 202, err: expect.any(Error) }),
    expect.any(String),
  );

  reply({ type: "adopted", pid: 202 });
  const resumed = containment.contain(505);
  await vi.advanceTimersByTimeAsync(0);
  expect(commands.at(-1)).toMatch(/^adopt 505\b/);
  reply({ type: "adopted", pid: 505 });
  await resumed;

  expect(startJob).toHaveBeenCalledTimes(1);
  expect(helper.kill).not.toHaveBeenCalled();
  containment.dispose();
  await vi.advanceTimersByTimeAsync(0);
  expect(helper.stdin.writableEnded).toBe(true);
});

it("rejects a reply that arrives after the deadline before the timer callback runs", async () => {
  const { helper, reply } = mockHelper();
  const job = await startWindowsHostJob(options);
  vi.useFakeTimers();
  const adoption = job.adopt(101);
  await vi.advanceTimersByTimeAsync(0);
  vi.setSystemTime(Date.now() + options.requestTimeoutMs + 1);
  reply({ type: "adopted", pid: 101 });
  await expect(adoption).rejects.toMatchObject({ code: "windows_job_timeout" });

  const next = job.adopt(202);
  await vi.advanceTimersByTimeAsync(0);
  reply({ type: "adopted", pid: 202 });
  await next;
  expect(helper.kill).not.toHaveBeenCalled();
});

it("reports native adoption expiry separately from a recycled PID", async () => {
  const { helper, reply } = mockHelper();
  const job = await startWindowsHostJob(options);
  vi.useFakeTimers();

  const expired = job.adopt(101);
  await vi.advanceTimersByTimeAsync(0);
  reply({ type: "error", pid: 101, code: -4 });
  await expect(expired).rejects.toMatchObject({ code: "windows_job_timeout" });

  const recycled = job.adopt(202);
  await vi.advanceTimersByTimeAsync(0);
  reply({ type: "error", pid: 202, code: -3 });
  await expect(recycled).rejects.toThrow(/reused PID/);
  expect(helper.kill).not.toHaveBeenCalled();
});

it("bounds explicit shutdown even if the helper stays stalled", async () => {
  const { helper } = mockHelper();
  const job = await startWindowsHostJob(options);
  vi.useFakeTimers();
  const stalled = expect(job.status()).rejects.toThrow(/did not respond/);
  await vi.advanceTimersByTimeAsync(options.requestTimeoutMs);
  await stalled;
  expect(helper.kill).not.toHaveBeenCalled();

  job.close();
  await vi.advanceTimersByTimeAsync(options.requestTimeoutMs);
  await job.closed;
  expect(helper.kill).toHaveBeenCalledTimes(1);
  await expect(job.adopt(202)).rejects.toThrow(/closed/);
});

it("still kills an uninitialized helper on startup timeout", async () => {
  const { helper } = mockHelper(false);
  await expect(
    startWindowsHostJob({ ...options, readyTimeoutMs: 1 }),
  ).rejects.toMatchObject({ code: "windows_job_timeout" });
  expect(helper.kill).toHaveBeenCalledTimes(1);
});
