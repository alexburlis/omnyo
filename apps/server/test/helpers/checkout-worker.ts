import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
  mkdir,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  forgetQueuedCommand,
  registerTestHostRpcCapture,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  type QueuedCommand,
} from "./commands.js";
import type { TestAppHarness } from "./test-app.js";

import { fileURLToPath } from "node:url";

const workerModule = fileURLToPath(
  new URL(
    "../../../host-daemon/src/command-handlers/project.ts",
    import.meta.url,
  ),
);

export async function checkoutWorker(
  harness: TestAppHarness,
  hostId: string,
  sessionId: string,
  managed = false,
  dropFirst = true,
) {
  const host = await import(/* @vite-ignore */ workerModule);

  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "omnyo-recovery-")),
  );

  const targetPath = path.join(root, "work");
  const remoteUrl = path.join(root, "remote.git");
  const trace = path.join(root, "git-trace");
  const source = path.join(root, "source");

  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();

  await mkdir(source);
  git(source, "init", "-b", "main");
  const count = Number(process.env.OMNYO_TEST_CHECKOUT_FILES ?? 1);

  for (let i = 0; i < count; i++)
    await writeFile(path.join(source, "file-" + i), "fixture " + i + "\n");
  git(source, "add", ".");
  git(
    source,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=user@example.test",
    "commit",
    "-m",
    "fixture",
  );
  git(root, "clone", "--bare", source, remoteUrl);

  const stats = {
    occupied: 0,
    commands: 0,
    inspections: 0,
    attachments: 0,
    starts: 0,
  };

  let dropped: QueuedCommand | undefined;
  const failures: unknown[] = [];

  async function receive(q: QueuedCommand) {
    const cmd = q.command;

    if (cmd.type === "environment.attach") stats.attachments++;

    if (cmd.type === "thread.start") stats.starts++;

    if (cmd.type === "project.clone") {
      stats.commands++;
      const env = { GIT_TRACE2_EVENT: trace };

      try {
        const result = await host.cloneProject({
          dataDir: root,
          env,
          ...(managed
            ? cmd
            : {
                projectSlug: cmd.projectSlug,
                remoteUrl: cmd.remoteUrl,
                targetPath: cmd.targetPath,
              }),
        });

        if (dropFirst && !dropped) {
          dropped = q;
          forgetQueuedCommand(q);
          harness.hub.unregisterDaemon(sessionId);
          harness.hub.recordDaemonSessionPlatform(
            sessionId,
            process.platform === "win32" ? "win32" : "darwin",
          );
          harness.hub.registerDaemon(sessionId, hostId, socket);
        } else await reportQueuedCommandSuccess(harness, q, result);
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            error.code === "target_not_empty"
          )
        )
          throw error;
        stats.occupied++;
        await reportQueuedCommandError(harness, q, {
          errorCode: "target_not_empty",
          errorMessage: "Clone target occupied",
        });
      }
    } else if (cmd.type === "project.inspect_checkout") {
      stats.inspections++;
      await reportQueuedCommandSuccess(
        harness,
        q,
        await host.inspectCheckout(cmd, root),
      );
    } else if (cmd.type === "project.checkout_claim") {
      const reply = await host.checkoutClaim(cmd, root);

      if (!managed && cmd.action === "reserve" && reply.ok) {
        const released = await host.checkoutClaim(
          { ...cmd, action: "release" },
          root,
        );

        if (!released.ok) throw new Error("Cannot reset legacy fixture");
      }

      await reportQueuedCommandSuccess(harness, q, reply);
    }
  }

  const socket = registerTestHostRpcCapture(harness.deps, {
    hostId,
    sessionId,
    onQueued(q) {
      void receive(q).catch(async (error) => {
        failures.push(error);
        await reportQueuedCommandError(harness, q, {
          errorCode: "fixture_failure",
          errorMessage: "Fixture failed",
        });
      });
    },
  });

  return {
    root,
    remoteUrl,
    targetPath,
    stats,
    check() {
      if (failures.length) throw failures[0];
    },
    async late() {
      if (dropped)
        await reportQueuedCommandSuccess(harness, dropped, {
          path: targetPath,
          gitRemoteUrl: remoteUrl,
        });
    },
    async processes() {
      return (await readFile(trace, "utf8"))
        .split("\n")
        .filter(
          (line) =>
            line.includes('"event":"cmd_name"') &&
            line.includes('"name":"clone"'),
        ).length;
    },
    async snapshot() {
      return {
        branch: git(targetPath, "branch", "--show-current"),
        head: git(targetPath, "rev-parse", "HEAD"),
        hash: createHash("sha256")
          .update(await readFile(path.join(targetPath, "file-0")))
          .update(await readFile(path.join(targetPath, ".git", "index")))
          .digest("hex"),
      };
    },
    dispose: () => rm(root, { recursive: true, force: true }),
  };
}

/** For legacy route tests that have synthetic paths. Real recovery proofs use checkoutWorker. */
export function scriptedCheckout(
  harness: TestAppHarness,
  hostId: string,
  sessionId: string,
  defaultPath: string,
  options: { respondToDefault?: boolean } = {},
) {
  let receipt: string | undefined;
  let ready = false;
  let inspections = 0;
  registerTestHostRpcCapture(harness.deps, {
    hostId,
    sessionId,
    onQueued(q) {
      const cmd = q.command;

      if (
        cmd.type === "project.clone_default_path" &&
        options.respondToDefault !== false
      ) {
        void reportQueuedCommandSuccess(harness, q, { path: defaultPath });
      }

      if (cmd.type === "project.clone") receipt = cmd.operationId;

      if (cmd.type === "project.inspect_checkout") {
        inspections++;

        const fields = {
          path: cmd.path,
          generation: cmd.generation,
          fingerprint: (ready ? "b" : "a").repeat(64),
        };

        void reportQueuedCommandSuccess(
          harness,
          q,
          ready
            ? {
                ...fields,
                state: "ready",
                head: "b".repeat(40),
                branch: "main",
                directoryIdentity: "1:2",
                staged: 0,
                unstaged: 0,
                untracked: 0,
                ...(receipt ? { receipt } : {}),
              }
            : { ...fields, state: "missing" },
        );
      }

      if (cmd.type === "project.checkout_claim") {
        if (cmd.action === "consume") receipt = undefined;
        void reportQueuedCommandSuccess(harness, q, { ok: true });
      }
    },
  });

  return {
    complete() {
      ready = true;
    },
    inspections: () => inspections,
  };
}
