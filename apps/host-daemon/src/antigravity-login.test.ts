import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { homedir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AntigravityLogin } from "./antigravity-login.js";

const { spawn, resolveExecutable, hasInteractiveWindowsSession } = vi.hoisted(
  () => ({
    hasInteractiveWindowsSession: vi.fn(async () => true),
    spawn: vi.fn(),
    resolveExecutable: vi.fn(),
  }),
);

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn,
}));

vi.mock("@omnyo/process-utils", async (original) => ({
  ...(await original<typeof import("@omnyo/process-utils")>()),
  hasInteractiveWindowsSession,
  resolveExecutable,
}));

const shellPath = join(homedir(), "worker-bin");

const executable = join(
  shellPath,
  process.platform === "win32" ? "agy.exe" : "agy",
);

const url =
  "https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture&state=state";

const attemptId = randomUUID();

const start = { action: "start", attemptId } as const;

const submit = { action: "submit", attemptId, code: "fixture-code" } as const;

function nextChild() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });

  child.kill.mockImplementation(() => child.emit("close", null));
  spawn.mockReturnValueOnce(child);

  return child;
}

let login: AntigravityLogin;

beforeEach(() => {
  login = new AntigravityLogin();
  spawn.mockReset();
  resolveExecutable.mockReset().mockReturnValue(executable);
});

afterEach(() => {
  login.dispose();
  vi.useRealTimers();
});

it("blocks the initial status check and login on a background worker", async () => {
  hasInteractiveWindowsSession.mockResolvedValueOnce(false);
  expect(await login.handle(start, shellPath)).toEqual({
    status: "interactive_session_required",
  });
  expect(spawn).not.toHaveBeenCalled();
});

it("does not start a cancelled attempt after session verification", async () => {
  const pending = login.handle(start, shellPath);
  login.cancel();
  expect(await pending).toEqual({ status: "cancelled" });
  expect(spawn).not.toHaveBeenCalled();
});

async function signedOut() {
  const status = nextChild();
  const child = nextChild();
  const result = login.handle(start, shellPath);
  await Promise.resolve();
  status.emit("close", 1);

  return { child, result };
}

it("reuses the worker's existing sign-in without opening a new login", async () => {
  const status = nextChild();
  const result = login.handle(start, shellPath);
  await Promise.resolve();
  status.stdout.write("Signed in as private@example.test\n");
  status.emit("close", 0);
  expect(await result).toEqual({ status: "ready" });
  expect(spawn).toHaveBeenCalledExactlyOnceWith(
    executable,
    ["login", "--status"],
    expect.objectContaining({
      cwd: homedir(),
      env: expect.objectContaining({ PATH: shellPath }),
      stdio: "pipe",
      windowsHide: true,
    }),
  );
});

it("accepts a split challenge, sends the code once by stdin and checks a fresh process", async () => {
  const { child, result } = await signedOut();
  child.stderr.write("Private diagnostic\r\n\u001b[1m" + url.slice(0, -6));
  expect(login.waiting).toBe(false);
  child.stderr.write(url.slice(-6) + "\u001b[0m\r\nEnter code: ");
  expect(await result).toEqual({ status: "challenge", url });
  expect(login.waiting).toBe(true);
  expect(await login.handle(start)).toEqual({ status: "busy" });
  expect(await login.handle({ ...submit, attemptId: randomUUID() })).toEqual({
    status: "expired",
  });
  expect(
    await login.handle({ action: "cancel", attemptId: randomUUID() }),
  ).toEqual({ status: "expired" });

  const verify = nextChild();
  const submitted = login.handle(submit);
  expect(await login.handle(submit)).toEqual({ status: "busy" });
  expect(child.stdin.read().toString()).toBe(submit.code + "\n");
  child.stdout.write("sensitive output " + submit.code);
  child.emit("close", 0);
  expect(spawn.mock.calls.map(([command, args]) => [command, args])).toEqual([
    [executable, ["login", "--status"]],
    [executable, ["login", "--no-browser"]],
    [executable, ["login", "--status"]],
  ]);
  verify.emit("close", 0);
  expect(await submitted).toEqual({ status: "ready" });
  expect(await login.handle(submit)).toEqual({ status: "expired" });
});

it("does not start login on missing CLI, spawn failure, abnormal exit or timeout", async () => {
  vi.useFakeTimers();
  resolveExecutable.mockReturnValueOnce(undefined);
  expect(await login.handle(start)).toEqual({ status: "unavailable" });
  expect(spawn).not.toHaveBeenCalled();
  spawn.mockImplementationOnce(() => {
    throw new Error("private diagnostic");
  });
  expect(await login.handle(start)).toEqual({ status: "unavailable" });
  const status = nextChild();
  const result = login.handle(start);
  await Promise.resolve();
  status.emit("close", 2);
  expect(await result).toEqual({ status: "unavailable" });

  const stalled = nextChild();
  const timeout = login.handle(start);
  await Promise.resolve();
  vi.advanceTimersByTime(10_000);
  expect(await timeout).toEqual({ status: "unavailable" });
  expect(stalled.kill).toHaveBeenCalledOnce();
  expect(spawn).toHaveBeenCalledTimes(3);
});

it.each([
  "https://accounts.google.com.evil.example/o/oauth2/auth?a=b\nEnter code: ",
  "a".repeat(33_000),
])("fails closed on an untrusted URL or oversized output", async (output) => {
  const { child, result } = await signedOut();
  child.stdout.write(output);
  expect(await result).toEqual({ status: "unavailable" });
  expect(child.kill).toHaveBeenCalledOnce();
});

it("expires, cancels and disposes only its current child", async () => {
  vi.useFakeTimers();
  const first = await signedOut();
  first.child.stdout.write(url + "\nEnter code: ");
  await first.result;
  vi.advanceTimersByTime(300_000);
  expect(first.child.kill).toHaveBeenCalledOnce();
  expect(await login.handle(submit)).toEqual({ status: "expired" });
  const second = await signedOut();
  expect(await login.handle({ action: "cancel", attemptId })).toEqual({
    status: "cancelled",
  });
  expect(await second.result).toEqual({ status: "cancelled" });
  expect(second.child.kill).toHaveBeenCalledOnce();
  const third = await signedOut();
  login.dispose();
  expect(await third.result).toEqual({ status: "cancelled" });
  expect(third.child.kill).toHaveBeenCalledOnce();
  expect(await login.handle(start)).toEqual({ status: "unavailable" });
});

it("expires the old challenge on disconnect and allows a new attempt", async () => {
  const prior = await signedOut();
  const boundary = url.indexOf("&");
  prior.child.stdout.write(url.slice(0, boundary) + "\r\n");
  expect(login.waiting).toBe(false);
  prior.child.stdout.write("  " + url.slice(boundary) + "\nEnter code: ");
  expect(await prior.result).toEqual({ status: "challenge", url });
  login.cancel();
  expect(await login.handle(submit)).toEqual({ status: "expired" });
  expect(prior.child.kill).toHaveBeenCalledOnce();
  const status = nextChild();
  const result = login.handle({ ...start, attemptId: randomUUID() });
  await Promise.resolve();
  status.emit("close", 0);
  expect(await result).toEqual({ status: "ready" });
});

it("returns a fixed failure without forwarding a rejected code or raw errors", async () => {
  const { child, result } = await signedOut();
  child.stdout.write(url + "\n");
  child.stderr.write("Enter code: ");
  expect(await result).toEqual({ status: "challenge", url });
  const submitted = login.handle(submit);
  child.stderr.write("rejected " + submit.code);
  child.emit("close", 1);
  expect(await submitted).toEqual({ status: "failed" });
  expect(await login.handle(submit)).toEqual({ status: "expired" });
});
