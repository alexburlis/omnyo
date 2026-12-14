import type { BotHostCommand, BotHostEvent } from "@omnyo/domain";
import {
  launchBotAttempt,
  type BotLaunchOwner,
  BeforeLaunchStop,
} from "@omnyo/process-utils/bot-attempt";

export { launchBotAttempt, type BotLaunchOwner, type BotHostCommand };

export type { ProtectedProcess } from "@omnyo/process-utils/bot-attempt";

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
