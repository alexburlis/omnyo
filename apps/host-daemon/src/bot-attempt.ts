import { mkdir, realpath, lstat } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import type { BotHostCommand, BotHostEvent } from "@omnyo/domain";

export type { BotHostCommand } from "@omnyo/domain";

export interface ProtectedProcess {
  stop(): void;
  exited: Promise<"completed" | "failed" | "stopped">;
}

export interface BotLaunchOwner {
  root: string;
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

  if (signal?.aborted) throw new BeforeLaunchStop();
  owner.verify(command, directory);
  const remaining = deadline - Date.now();

  if (remaining <= 0 || remaining > 600000)
    throw new Error("Protected deadline unavailable");
  const worker = owner.launch(command, { home, temp });
  let phase: "running" | "stopping" | "settled" = "running";

  function stop() {
    if (phase !== "running") return;
    phase = "stopping";
    worker.stop();
  }

  const timer = setTimeout(stop, remaining);

  const exited = worker.exited.finally(() => {
    clearTimeout(timer);
    phase = "settled";
  });

  return { stop, exited };
}

export function createBotHost(
  owner: BotLaunchOwner,
  report: (id: string, event: BotHostEvent) => void,
) {
  const attempts = new Map<string, () => void>();

  return {
    async receive(command: BotHostCommand) {
      const { id } = command;

      if (attempts.has(id))
        throw new Error("Protected command already pending");
      const pending = new AbortController();
      attempts.set(id, () => pending.abort());

      try {
        const worker = await launchBotAttempt(owner, command, pending.signal);
        attempts.set(id, worker.stop);

        if (pending.signal.aborted) worker.stop();

        try {
          report(id, "started");
        } finally {
          report(id, await worker.exited);
        }
      } catch (error) {
        if (error instanceof BeforeLaunchStop) report(id, "unstarted");
        else throw error;
      } finally {
        attempts.delete(id);
      }
    },
    stop(id: string) {
      attempts.get(id)?.();
    },
  };
}

class BeforeLaunchStop extends Error {}
