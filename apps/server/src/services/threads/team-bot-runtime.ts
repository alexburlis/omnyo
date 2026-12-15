import { getTeamMember, getThread, getEnvironment } from "@omnyo/db";
import type { TeamBotGrant } from "@omnyo/plugin-sdk";
import {
  createTeamBotAccess,
  type TeamBotDependencies,
} from "./team-bot-access.js";
import { stopThreadForCurrentState } from "./thread-lifecycle.js";

type Stops = Parameters<typeof stopThreadForCurrentState>[0];

interface DirectJobs {
  fence(
    grant: TeamBotGrant,
    operationId: string,
  ): { state: "stopped" | "unknown" };
}

interface TeamBotJobs {
  fence(
    grant: TeamBotGrant,
    operationId: string,
  ):
    | { state: "stopped" | "unknown" }
    | { state: "claimed"; threads: readonly string[] };
  current(threadId: string, grant: TeamBotGrant, operationId: string): boolean;
  settle(
    operationId: string,
    threadId: string,
    outcome: "stopped" | "unknown",
  ): void;
  outcome(operationId: string): "stopped" | "unknown";
}

export function createTeamBotRuntime(
  deps: Stops,
  services: Omit<
    TeamBotDependencies,
    "member" | "suspend" | "reconciliationFailed"
  >,
  jobs: TeamBotJobs | DirectJobs | undefined,
) {
  async function stop(
    threads: TeamBotJobs,
    threadId: string,
    grant: TeamBotGrant,
    operationId: string,
  ) {
    const thread = getThread(deps.db, threadId);

    const environment = thread?.environmentId
      ? getEnvironment(deps.db, thread.environmentId)
      : null;

    if (
      !thread ||
      !environment ||
      !threads.current(threadId, grant, operationId)
    )
      return threads.settle(operationId, threadId, "unknown");

    try {
      await stopThreadForCurrentState(deps, thread, environment, {
        requireStopped: "confirmed",
      });
    } catch {
      return threads.settle(operationId, threadId, "unknown");
    }

    threads.settle(operationId, threadId, "stopped");
  }

  return createTeamBotAccess({
    ...services,
    reconciliationFailed(error) {
      deps.logger.warn({ error }, "Team bot stop reconciliation failed");
    },
    member: (userId) => getTeamMember(deps.db, userId),
    suspend(grant, operationId) {
      if (!jobs) return "unknown";

      if (!("current" in jobs)) return jobs.fence(grant, operationId).state;
      const result = jobs.fence(grant, operationId);

      if (result.state !== "claimed") return result.state;

      return Promise.all(
        result.threads.map((id) => stop(jobs, id, grant, operationId)),
      ).then(() => jobs.outcome(operationId));
    },
  });
}
