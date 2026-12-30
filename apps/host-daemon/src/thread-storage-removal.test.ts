import { beforeEach, expect, it, vi } from "vitest";
import { removeThreadStorage } from "./thread-storage-removal.js";

const fixture = vi.hoisted(() => ({
  receipt: false,
  lateReceipt: false,
  rootLink: false,
  targetLink: false,
  missing: false,
  unreadable: false,
  processState: "idle" as "idle" | "busy" | "unknown",
  processMessage: "process holding directory" as string | undefined,
  replaceDuringInspection: false,
  inode: 1,
  calls: [] as string[],
}));

vi.mock("./managed-files.js", () => ({
  removeThreadManagedCopies: vi.fn(async () => {
    fixture.calls.push("remove copies");
  }),
}));

vi.mock("node:fs/promises", () => ({
  default: {
    lstat: vi.fn(async (value: string) => {
      if (fixture.missing)
        throw Object.assign(new Error("missing"), { code: "ENOENT" });

      if (value.endsWith("storage-retention.json")) {
        fixture.calls.push("receipt");

        if (fixture.unreadable)
          throw Object.assign(new Error("unreadable"), { code: "EACCES" });

        if (!fixture.receipt)
          throw Object.assign(new Error("missing"), { code: "ENOENT" });
      }

      return {
        isSymbolicLink: () =>
          value.endsWith("thread-storage")
            ? fixture.rootLink
            : fixture.targetLink,
        isDirectory: () => true,
        dev: 1,
        ino: fixture.inode,
        ctimeMs: 1,
      };
    }),
    realpath: vi.fn(async (value: string) => value),
    rm: vi.fn(async () => {
      fixture.calls.push("remove");
    }),
  },
}));

vi.mock("@omnyo/process-utils", async (original) => ({
  ...(await original<typeof import("@omnyo/process-utils")>()),
  inspectDirectoryProcesses: vi.fn(async () => {
    fixture.calls.push("inspect");

    if (fixture.lateReceipt) fixture.receipt = true;

    if (fixture.replaceDuringInspection) fixture.inode++;

    return fixture.processState === "idle"
      ? { kind: "idle" as const }
      : {
          kind: fixture.processState,
          message: fixture.processMessage,
        };
  }),
  killProcessesWithCwdUnder: vi.fn(async () => {
    fixture.calls.push("kill");

    if (fixture.lateReceipt) fixture.receipt = true;
  }),
}));

beforeEach(() => {
  Object.assign(fixture, {
    receipt: false,
    lateReceipt: false,
    rootLink: false,
    targetLink: false,
    missing: false,
    unreadable: false,
    processState: "idle",
    processMessage: "process holding directory",
    replaceDuringInspection: false,
    inode: 1,
    calls: [],
  });
});

const args = { rootPath: "/fixture/thread-storage", threadId: "thr_fixture" };

it.each(["ignore", "error"] as const)(
  "checks receipt before and after idle inspection with %s missing behavior",
  async (missingDirectory) => {
    await removeThreadStorage({ ...args, missingDirectory });
    expect(fixture.calls).toEqual([
      "receipt",
      "inspect",
      "receipt",
      "remove",
      "remove copies",
    ]);
  },
);

it("shares a 2000ms DirectoryProcessInspectionSession across burst removals", async () => {
  const { inspectDirectoryProcesses } = await import("@omnyo/process-utils");
  const mock = vi.mocked(inspectDirectoryProcesses);
  mock.mockClear();

  await removeThreadStorage({ ...args, missingDirectory: "ignore" });
  await removeThreadStorage({ ...args, missingDirectory: "ignore" });

  expect(mock).toHaveBeenCalledTimes(2);
  const session1 = mock.mock.calls[0]?.[2]?.session;
  const session2 = mock.mock.calls[1]?.[2]?.session;
  expect(session1).toBeDefined();
  expect(session1?.ttlMs).toBe(2_000);
  expect(session2).toBe(session1);
});

it("refuses an existing receipt before idle inspection", async () => {
  fixture.receipt = true;
  await expect(
    removeThreadStorage({ ...args, missingDirectory: "ignore" }),
  ).rejects.toMatchObject({
    code: "command_failed",
    message: "Thread storage has a retention receipt",
  });
  expect(fixture.calls).toEqual(["receipt"]);
});

it("refuses a receipt created during inspection", async () => {
  fixture.lateReceipt = true;
  await expect(
    removeThreadStorage({ ...args, missingDirectory: "error" }),
  ).rejects.toMatchObject({ code: "command_failed" });
  expect(fixture.calls).toEqual(["receipt", "inspect", "receipt"]);
});

it.each(["rootLink", "targetLink"] as const)(
  "rejects %s before idle inspection",
  async (kind) => {
    fixture[kind] = true;
    await expect(
      removeThreadStorage({ ...args, missingDirectory: "ignore" }),
    ).rejects.toMatchObject({ code: "invalid_path" });
    expect(fixture.calls).toEqual([]);
  },
);

it.each(["..", ".", "../outside", "nested/thread"])(
  "rejects invalid directory identity %s",
  async (threadId) => {
    await expect(
      removeThreadStorage({ ...args, threadId, missingDirectory: "ignore" }),
    ).rejects.toMatchObject({ code: "invalid_path" });
    expect(fixture.calls).toEqual([]);
  },
);

it("preserves distinct missing directory contracts", async () => {
  fixture.missing = true;
  await expect(
    removeThreadStorage({ ...args, missingDirectory: "ignore" }),
  ).resolves.toBeUndefined();
  await expect(
    removeThreadStorage({ ...args, missingDirectory: "error" }),
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect(fixture.calls).toEqual(["remove copies"]);
});

it("propagates unreadable receipt errors without terminating processes", async () => {
  fixture.unreadable = true;
  await expect(
    removeThreadStorage({ ...args, missingDirectory: "ignore" }),
  ).rejects.toMatchObject({ code: "EACCES" });
  expect(fixture.calls).toEqual(["receipt"]);
});

const deferred = {
  ...args,
  missingDirectory: "ignore",
} as const;

it.each(["busy", "unknown"] as const)(
  "holds %s deferred storage without terminating a process",
  async (kind) => {
    fixture.processState = kind;
    fixture.processMessage = `${kind} detail`;
    await expect(removeThreadStorage(deferred)).rejects.toMatchObject({
      code: "command_failed",
      message: `Thread storage may still be in use (${kind}: ${kind} detail)`,
    });
    expect(fixture.calls).toEqual(["receipt", "inspect"]);
  },
);

it("checks for a late receipt after inspecting deferred storage", async () => {
  fixture.lateReceipt = true;
  await expect(removeThreadStorage(deferred)).rejects.toMatchObject({
    code: "command_failed",
    message: "Thread storage has a retention receipt",
  });
  expect(fixture.calls).toEqual(["receipt", "inspect", "receipt"]);
});

it("defers a target replaced during process inspection", async () => {
  fixture.replaceDuringInspection = true;
  await expect(removeThreadStorage(deferred)).rejects.toMatchObject({
    code: "command_failed",
    message: "Thread storage directory changed during cleanup",
  });
  expect(fixture.calls).toEqual(["receipt", "inspect", "receipt"]);
});

it("retries deferred storage after the target becomes idle", async () => {
  fixture.processState = "busy";
  await expect(removeThreadStorage(deferred)).rejects.toThrow(
    "still be in use",
  );
  fixture.processState = "idle";
  fixture.calls.length = 0;
  await expect(removeThreadStorage(deferred)).resolves.toBeUndefined();
  expect(fixture.calls).toEqual([
    "receipt",
    "inspect",
    "receipt",
    "remove",
    "remove copies",
  ]);
});
