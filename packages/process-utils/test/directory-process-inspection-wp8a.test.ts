import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

const childProcessMock = vi.hoisted(() => ({
  spawn: vi.fn(),
}));

const fsPromisesMock = vi.hoisted(() => ({
  readdir: vi.fn(),
  stat: vi.fn(),
  readlink: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  spawn: childProcessMock.spawn,
}));

vi.mock("node:fs/promises", () => ({
  default: fsPromisesMock,
}));

import {
  createDirectoryProcessInspectionSession,
  inspectDirectoryProcesses,
} from "../src/directory-process-inspection.js";

const originalPlatform = process.platform;

function setPlatform(platform: NodeJS.Platform) {
  Object.defineProperty(process, "platform", {
    value: platform,
    configurable: true,
  });
}

function errnoError(code: string): NodeJS.ErrnoException {
  const error = new Error(code) as NodeJS.ErrnoException;
  error.code = code;

  return error;
}

function makeFakeLsofChild(args: {
  stdout: Buffer | string;
  stderr?: string;
  exitCode: number | null;
}) {
  const child = new EventEmitter() as EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
    kill: ReturnType<typeof vi.fn>;
  };

  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = vi.fn();

  queueMicrotask(() => {
    if (args.stderr) child.stderr.write(args.stderr);
    child.stderr.end();

    if (Buffer.isBuffer(args.stdout)) child.stdout.write(args.stdout);
    else if (args.stdout.length > 0) child.stdout.write(args.stdout);
    child.stdout.end();
    child.emit("close", args.exitCode);
  });

  return child;
}

function validLsofOutput(
  entries: Array<{ pid: number; path: string }>,
): Buffer {
  const chunks = entries.flatMap(({ pid, path }) => [
    `p${pid}\0\n`,
    `f3\0n${path}\0\n`,
  ]);

  return Buffer.from(chunks.join(""), "utf8");
}

afterEach(() => {
  setPlatform(originalPlatform);
  vi.clearAllMocks();
});

describe("Linux /proc inspection (WP-8A)", () => {
  it("skips EACCES/EPERM on non-dumpable same-uid processes instead of aborting the scan", async () => {
    setPlatform("linux");
    const uid = process.getuid?.() ?? 1000;

    fsPromisesMock.readdir.mockImplementation(async (target: string) => {
      if (target === "/proc") return ["101", "102", "103"];

      if (target === "/proc/101/fd") throw errnoError("EACCES");

      if (target === "/proc/102/fd") throw errnoError("EPERM");

      if (target === "/proc/103/fd") return ["3", "4"];
      throw errnoError("ENOENT");
    });
    fsPromisesMock.stat.mockResolvedValue({ uid });
    fsPromisesMock.readlink.mockImplementation(async (target: string) => {
      if (target === "/proc/101/cwd") throw errnoError("EACCES");

      if (target === "/proc/102/cwd") throw errnoError("EPERM");

      if (target === "/proc/103/fd/3") throw errnoError("EACCES");

      return "/tmp/unrelated";
    });

    expect(await inspectDirectoryProcesses("/tmp/target-dir")).toEqual({
      kind: "idle",
    });
  });

  it("still detects a busy process after skipping an EACCES non-dumpable process", async () => {
    setPlatform("linux");
    const uid = process.getuid?.() ?? 1000;

    fsPromisesMock.readdir.mockImplementation(async (target: string) => {
      if (target === "/proc") return ["101", "202"];

      if (target === "/proc/101/fd") throw errnoError("EACCES");

      if (target === "/proc/202/fd") return ["5"];
      throw errnoError("ENOENT");
    });
    fsPromisesMock.stat.mockResolvedValue({ uid });
    fsPromisesMock.readlink.mockImplementation(async (target: string) => {
      if (target === "/proc/202/fd/5") return "/tmp/target-dir/open.lock";

      return "/tmp/unrelated";
    });

    expect(await inspectDirectoryProcesses("/tmp/target-dir")).toEqual({
      kind: "busy",
      message: "A current-user process is using this allocation (202).",
    });
  });

  it("reuses options.session cache across multiple Linux inspections within TTL", async () => {
    setPlatform("linux");
    const uid = process.getuid?.() ?? 1000;
    let procReads = 0;

    fsPromisesMock.readdir.mockImplementation(async (target: string) => {
      if (target === "/proc") {
        procReads += 1;

        return ["303"];
      }

      if (target === "/proc/303/fd") return ["3"];
      throw errnoError("ENOENT");
    });
    fsPromisesMock.stat.mockResolvedValue({ uid });
    fsPromisesMock.readlink.mockImplementation(async (target: string) =>
      target === "/proc/303/fd/3" ? "/tmp/busy-dir/file" : "/tmp/other",
    );

    const session = createDirectoryProcessInspectionSession(5_000);
    expect(
      await inspectDirectoryProcesses("/tmp/busy-dir", undefined, { session }),
    ).toMatchObject({ kind: "busy" });
    expect(
      await inspectDirectoryProcesses("/tmp/idle-dir", undefined, { session }),
    ).toEqual({ kind: "idle" });
    expect(procReads).toBe(1);
  });
});

describe("macOS lsof stderr warning tolerance (WP-8A)", () => {
  it("tolerates FUSE/CloudDocs stderr warnings when exit code is 0 and stdout parses cleanly", async () => {
    setPlatform("darwin");
    childProcessMock.spawn.mockReturnValue(
      makeFakeLsofChild({
        stdout: validLsofOutput([{ pid: 42, path: "/tmp/unrelated" }]),
        stderr:
          "lsof: WARNING: can't stat() fuse file system /Volumes/OrbStack\n",
        exitCode: 0,
      }),
    );

    expect(await inspectDirectoryProcesses("/tmp/target")).toEqual({
      kind: "idle",
    });
  });

  it("tolerates stderr warnings with exit code 1 when stdout parses cleanly and still flags busy matches", async () => {
    setPlatform("darwin");
    childProcessMock.spawn.mockReturnValue(
      makeFakeLsofChild({
        stdout: validLsofOutput([{ pid: 77, path: "/tmp/target/held.db" }]),
        stderr: "lsof: WARNING: can't stat() CloudDocs\n",
        exitCode: 1,
      }),
    );

    expect(await inspectDirectoryProcesses("/tmp/target")).toEqual({
      kind: "busy",
      message: "A current-user process is using this allocation (77).",
    });
  });

  it("fails closed on exit code 2, truncated stdout, or empty stdout", async () => {
    setPlatform("darwin");

    childProcessMock.spawn.mockReturnValueOnce(
      makeFakeLsofChild({
        stdout: validLsofOutput([{ pid: 42, path: "/tmp/unrelated" }]),
        exitCode: 2,
      }),
    );
    expect(await inspectDirectoryProcesses("/tmp/target")).toMatchObject({
      kind: "unknown",
    });

    childProcessMock.spawn.mockReturnValueOnce(
      makeFakeLsofChild({
        stdout: Buffer.from("p42\0\nf3\0n/tmp/unrelated", "utf8"),
        exitCode: 0,
      }),
    );
    expect(await inspectDirectoryProcesses("/tmp/target")).toMatchObject({
      kind: "unknown",
    });

    childProcessMock.spawn.mockReturnValueOnce(
      makeFakeLsofChild({
        stdout: Buffer.alloc(0),
        stderr: "lsof: failed\n",
        exitCode: 1,
      }),
    );
    expect(await inspectDirectoryProcesses("/tmp/target")).toMatchObject({
      kind: "unknown",
    });
  });
});
