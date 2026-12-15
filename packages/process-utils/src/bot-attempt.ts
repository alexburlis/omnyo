import { mkdir, realpath, lstat, rmdir } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import type { BotHostCommand } from "@omnyo/domain";

export type { BotHostCommand } from "@omnyo/domain";

export interface ProtectedProcess {
  stop(): void;
  exited: Promise<"completed" | "failed" | "stopped">;
}

export interface BotLaunchOwner {
  root: string;
  ephemeral?: true;
  hostId: string;
  hostIdentity: string;
  verify(command: BotHostCommand, root: string): void;
  launch(
    command: BotHostCommand,
    paths: { home: string; temp: string },
  ): ProtectedProcess;
}

export async function launchBotAttempt(
  owner: BotLaunchOwner,
  input: BotHostCommand,
  signal?: AbortSignal,
) {
  const command = structuredClone(input);
  const { id, deadline, intent } = command;

  if (
    !isAbsolute(owner.root) ||
    !/^[a-zA-Z0-9_-]{1,100}$/u.test(id) ||
    owner.hostId !== intent.route.hostId ||
    owner.hostIdentity !== intent.route.hostIdentity ||
    !Number.isSafeInteger(deadline) ||
    deadline <= Date.now()
  )
    throw new Error("Protected host or deadline changed");
  const root = await realpath(owner.root);
  const reserved = join(root, ".omnyo-protected");
  await mkdir(reserved, { recursive: true, mode: 0o700 });

  if (
    (await realpath(reserved)) !== reserved ||
    !(await lstat(reserved)).isDirectory()
  )
    throw new Error("Protected storage unavailable");
  const directory = join(reserved, id);
  await mkdir(directory, { mode: 0o700 });
  const home = join(directory, "home");
  const temp = join(directory, "tmp");
  await Promise.all([
    mkdir(home, { mode: 0o700 }),
    mkdir(temp, { mode: 0o700 }),
  ]);

  async function cleanup() {
    if (!owner.ephemeral) return;
    await Promise.all([rmdir(home), rmdir(temp)]);
    await rmdir(directory);
    await rmdir(reserved);
  }

  let worker: ProtectedProcess;
  const remaining = deadline - Date.now();

  try {
    if (signal?.aborted) throw new BeforeLaunchStop();
    owner.verify(command, directory);

    if (remaining <= 0 || remaining > 600000)
      throw new Error("Protected deadline unavailable");
    worker = owner.launch(command, { home, temp });
  } catch (error) {
    await cleanup();
    throw error;
  }

  let phase: "running" | "stopping" | "settled" = "running";

  function stop() {
    if (phase !== "running") return;
    phase = "stopping";
    worker.stop();
  }

  const timer = setTimeout(stop, remaining);

  const exited = worker.exited.finally(async () => {
    clearTimeout(timer);
    phase = "settled";
    await cleanup();
  });

  return { stop, exited };
}

export class BeforeLaunchStop extends Error {}
