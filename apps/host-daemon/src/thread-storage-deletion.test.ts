import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
  makeDispatchOptions,
  noopEventSink,
} from "../test/command/dispatch-helpers.js";
import {
  dispatchCommand,
  dispatchOnlineRpcCommand,
} from "./command-dispatch.js";
import { RuntimeManager } from "./runtime-manager.js";
import { CommandRouter } from "./command-router.js";
import { IsolatedFilesystemMutator } from "./workspace-read-client.js";

it("reports native cleanup as pending only after the chat directory is gone", async () => {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-pending-")),
  );

  const threadStorageRootPath = path.join(root, "thread-storage");
  const threadId = "thr_pending";
  const storage = path.join(threadStorageRootPath, threadId);
  const runtimeManager = new RuntimeManager();

  const shell = vi
    .spyOn(runtimeManager, "getShellEnv")
    .mockReturnValue({ CODEX_HOME: root });

  try {
    await fs.mkdir(storage, { recursive: true });

    const options = makeDispatchOptions({
      dataDir: root,
      runtimeManager,
      threadStorageRootPath,
    });

    const command = {
      type: "thread.storage.delete" as const,
      threadId,
      environmentId: "env_pending",
      processPolicy: "wait-for-idle" as const,
      nativeSessions: {
        providerId: "codex" as const,
        sessionIds: ["702f3c6b-09b5-48ac-bde9-36e5fe721b09"],
      },
    };

    const receipt = path.join(storage, "storage-retention.json");
    await fs.writeFile(receipt, "{}");
    await expect(dispatchCommand(command, options)).rejects.toMatchObject({
      code: "command_failed",
    });
    await fs.unlink(receipt);
    await expect(dispatchCommand(command, options)).rejects.toMatchObject({
      code: "native_cleanup_pending",
      message: "Missing Codex session index",
    });
    await expect(fs.stat(storage)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    shell.mockRestore();
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("completes Omnyo storage deletion while retaining an Antigravity ID without a local launch receipt", async () => {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-agy-hold-")),
  );

  const threadStorageRootPath = path.join(root, "thread-storage");
  const threadId = "thr_no_receipt";
  const storage = path.join(threadStorageRootPath, threadId);
  const sessionId = "702f3c6b-09b5-48ac-bde9-36e5fe721b09";

  try {
    await fs.mkdir(storage, { recursive: true });

    const options = makeDispatchOptions({
      dataDir: root,
      runtimeManager: new RuntimeManager(),
      threadStorageRootPath,
    });

    const result = await dispatchCommand(
      {
        type: "thread.storage.delete",
        threadId,
        environmentId: "env_no_receipt",
        processPolicy: "wait-for-idle",
        nativeSessions: {
          providerId: "acp-antigravity",
          requireLaunchReceipt: true,
          sessionIds: [sessionId],
        },
      },
      options,
    );

    expect(result).toMatchObject({
      nativeSessionCleanup: {
        preserved: 1,
        preservedSessionIds: [sessionId],
        antigravityHolds: [{ sessionId, reason: "unverified-location" }],
        antigravityRemovedSessionIds: [],
      },
    });
    await expect(fs.stat(storage)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it.for(["thread deletion", "orphan removal"] as const)(
  "%s protects busy nested storage and leaves neighboring processes running",
  async (cleanup, { skip }) => {
    skip(
      process.platform === "win32",
      "killProcessesWithCwdUnder does not enumerate process working directories on Windows",
    );

    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "omnyo-storage-delete-"),
    );

    const storageRoot = path.join(root, "thread-storage");
    const storagePath = path.join(storageRoot, "thr_busy");
    const checkout = path.join(storagePath, "checkout", "app");
    const neighbor = path.join(storageRoot, "thr_busy-other");
    const receipt = path.join(root, "terminated.json");
    await fs.mkdir(checkout, { recursive: true });
    await fs.mkdir(neighbor, { recursive: true });

    const child = spawn(
      process.execPath,
      [
        "-e",
        `const fs = require('node:fs');
        process.on('SIGTERM', () => {
          fs.writeFileSync(process.argv[1], JSON.stringify(fs.existsSync(process.cwd())));
          process.exit(0);
        });
        process.on("message", () => process.exit(0));
        process.send('ready');`,
        receipt,
      ],
      {
        cwd: checkout,
        detached: true,
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      },
    );

    const sibling = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000); process.send('ready');"],
      {
        cwd: neighbor,
        detached: true,
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      },
    );

    const childReady = once(child, "message");
    const siblingReady = once(sibling, "message");
    const dataDir = root;
    const filesystemMutator = new IsolatedFilesystemMutator({ dataDir });

    try {
      await Promise.all([childReady, siblingReady]);

      const options = makeDispatchOptions({
        dataDir,
        filesystemMutator,
        runtimeManager: new RuntimeManager(),
        threadStorageRootPath: storageRoot,
      });

      const remove = () =>
        cleanup === "thread deletion"
          ? dispatchCommand(
              {
                type: "thread.storage.delete",
                threadId: "thr_busy",
                environmentId: "env_busy",
              },
              options,
            )
          : dispatchOnlineRpcCommand(
              {
                type: "host.delete_thread_storage",
                threadId: "thr_busy",
              },
              options,
            );

      await expect(remove()).rejects.toThrow(
        "Thread storage may still be in use",
      );
      expect(child.signalCode).toBeNull();
      expect(child.exitCode).toBeNull();
      await expect(fs.stat(checkout)).resolves.toMatchObject({});
      const exited = once(child, "exit");
      child.send("exit");
      await expect(exited).resolves.toEqual([0, null]);
      await remove();
      await expect(fs.stat(storagePath)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(child.exitCode).toBe(0);
      await expect(fs.stat(receipt)).rejects.toMatchObject({ code: "ENOENT" });
      expect(sibling.exitCode).toBeNull();
      expect(sibling.signalCode).toBeNull();
      await expect(fs.stat(neighbor)).resolves.toMatchObject({});
    } finally {
      await filesystemMutator.dispose();
      await Promise.all(
        [child, sibling].map(async (running) => {
          if (running.exitCode !== null || running.signalCode !== null) return;
          const exited = once(running, "exit");
          running.kill("SIGKILL");
          await exited;
        }),
      );
      await fs.rm(root, { recursive: true, force: true });
    }
  },
);

it.for(
  ["valid", "malformed", "dangling link"].flatMap((receiptKind) =>
    ["normal", "orphan"].map((adapter) => ({ receiptKind, adapter })),
  ),
)(
  "preserves a $receiptKind retention receipt via $adapter",
  async ({ receiptKind, adapter }) => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-retained-delete-")),
    );

    const storageRoot = path.join(root, "thread-storage");
    const owner = path.join(storageRoot, "thr_kept");
    await fs.mkdir(owner, { recursive: true });
    const receipt = path.join(owner, "storage-retention.json");

    if (receiptKind === "dangling link")
      await fs.symlink(path.join(root, "missing"), receipt);
    else
      await fs.writeFile(
        receipt,
        receiptKind === "valid"
          ? JSON.stringify({ keepers: ["evidence"] })
          : "malformed",
      );
    await fs.writeFile(path.join(owner, "evidence"), "unique work");
    const logger = { debug: vi.fn(), warn: vi.fn() };

    const router = new CommandRouter({
      ...makeDispatchOptions({
        dataDir: root,
        runtimeManager: new RuntimeManager(),
        threadStorageRootPath: storageRoot,
      }),
      eventSink: noopEventSink,
      logger,
    });

    try {
      for (const requestId of ["first-refusal", "later-refusal"]) {
        await expect(
          router.handleOnlineRpcRequest({
            type: "host-rpc.request",
            requestId,
            command:
              adapter === "normal"
                ? {
                    type: "thread.storage.delete",
                    threadId: "thr_kept",
                    environmentId: "env_kept",
                  }
                : { type: "host.delete_thread_storage", threadId: "thr_kept" },
          }),
        ).resolves.toMatchObject({
          ok: false,
          errorCode: "command_failed",
          errorMessage: "Thread storage has a retention receipt",
        });
      }

      expect(logger.warn).not.toHaveBeenCalled();
      await expect(
        fs.readFile(path.join(owner, "evidence"), "utf8"),
      ).resolves.toBe("unique work");
      await expect(fs.lstat(receipt)).resolves.toBeDefined();
    } finally {
      await router.shutdownFilesystemMutations();
      await fs.rm(root, { recursive: true, force: true });
    }
  },
);

it.for(["working directory", "open file"] as const)(
  "holds deletion while a process has a %s in storage, then retries after normal exit",
  { timeout: 15_000 },
  async (use, { skip }) => {
    skip(
      process.platform !== "darwin" && process.platform !== "linux",
      "Fixture requires native working-directory and handle inspection",
    );

    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-deferred-delete-")),
    );

    const storageRoot = path.join(root, "thread-storage");
    const storagePath = path.join(storageRoot, "thr_busy");
    const kept = path.join(storagePath, "owned-output");
    await fs.mkdir(storagePath, { recursive: true });
    await fs.writeFile(kept, "retry after normal exit");

    const child = spawn(
      process.execPath,
      [
        "-e",
        [
          "const fs = require('node:fs');",
          "const file = process.argv[1] && fs.openSync(process.argv[1], 'r');",
          "process.on('message', () => { if (file) fs.closeSync(file); process.exit(0); });",
          "process.send('ready');",
        ].join("\n"),
        use === "open file" ? kept : "",
      ],
      {
        cwd: use === "working directory" ? storagePath : root,
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      },
    );

    try {
      await once(child, "message");

      const options = makeDispatchOptions({
        dataDir: root,
        runtimeManager: new RuntimeManager(),
        threadStorageRootPath: storageRoot,
      });

      const command = {
        type: "thread.storage.delete",
        threadId: "thr_busy",
        environmentId: "env_busy",
        processPolicy: "wait-for-idle",
      } as const;

      await expect(dispatchCommand(command, options)).rejects.toMatchObject({
        code: "command_failed",
        message: "Thread storage may still be in use",
      });
      expect(child.exitCode).toBeNull();
      expect(child.signalCode).toBeNull();
      await expect(fs.readFile(kept, "utf8")).resolves.toBe(
        "retry after normal exit",
      );

      const exited = once(child, "exit");
      child.send("exit");
      await expect(exited).resolves.toEqual([0, null]);

      await dispatchCommand(command, options);
      await expect(fs.stat(storagePath)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill("SIGKILL");
        await exited;
      }

      await fs.rm(root, { recursive: true, force: true });
    }
  },
);
