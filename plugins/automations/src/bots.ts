import { createHash } from "node:crypto";
import type { ProfileJob, ProfileList } from "./bot-profile-contract.js";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  formatScheduleRunTime,
  formatAutomationTrigger,
} from "../lib/format-schedule.js";
import type {
  AutomationOverview,
  AutomationReadProblem,
  AutomationResponse,
  BotListItem,
  BotSourceKind,
  BotSourceStatus,
  BotStatus,
  BotsListResponse,
} from "./rpc-types.js";
import type { AutomationService } from "./service.js";

export interface BotsReader {
  inventory(
    projectId: string | null,
  ): Promise<Pick<ProfileList, "jobs" | "sources">>;
  list(input: { projectId: string | null }): Promise<BotsListResponse>;
}

type ReadableAutomation =
  | AutomationOverview
  | AutomationResponse
  | AutomationReadProblem;

const stateMachineSummarySchema = z.object({
  machineId: z.string(),
  projectId: z.string(),
  name: z.string(),
  latestVersionId: z.string().nullable(),
  openAttentionCount: z.number(),
  instances: z.array(
    z.object({ lifecycle: z.string(), updatedAt: z.number().optional() }),
  ),
});

const stateMachineListEnvelopeSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: z.array(stateMachineSummarySchema) }),
  z.object({
    ok: z.literal(false),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);

const sentryStatusRpcSchema = z.object({
  routes: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      enabled: z.boolean(),
      projectId: z.string(),
    }),
  ),
  syncs: z.array(
    z.object({
      routeId: z.string(),
      state: z.object({
        error: z.string().nullable(),
        completedAt: z.string().nullable().optional(),
        retryAt: z.number().nullable().optional(),
      }),
    }),
  ),
});

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function mapAutomationBot(automation: ReadableAutomation): BotListItem {
  const openPath = `/plugins/automations/automations/${encodeURIComponent(automation.projectId)}/${encodeURIComponent(automation.id)}`;

  if ("problem" in automation && automation.problem === "invalid-stored-data") {
    return {
      id: `automation:${automation.id}`,
      source: "automation",
      name: automation.name,
      status: "needs-you",
      detail: "Invalid stored automation data",
      openPath,
    };
  }

  let status: BotStatus;
  let detail: string | null = null;

  if (automation.lastRunStatus === "failed") {
    status = "needs-you";
    detail = automation.lastError;
  } else if (automation.lastRunStatus === "running") {
    status = "running";
  } else if (automation.enabled) {
    status = "watching";
    detail =
      automation.nextRunAt !== null
        ? formatScheduleRunTime(automation.nextRunAt)
        : null;
  } else {
    status = "paused";
  }

  return {
    id: `automation:${automation.id}`,
    source: "automation",
    name: automation.name,
    status,
    detail,
    openPath,
  };
}

function mapStateMachineBot(
  machine: z.infer<typeof stateMachineSummarySchema>,
): BotListItem {
  let status: BotStatus;
  let detail: string | null = null;

  const hasRunningInstance = machine.instances.some(
    (instance) =>
      instance.lifecycle === "running" || instance.lifecycle === "stopping",
  );

  const allInstancesPaused =
    machine.instances.length > 0 &&
    machine.instances.every((instance) => instance.lifecycle === "paused");

  if (machine.openAttentionCount > 0) {
    status = "needs-you";
    detail =
      machine.openAttentionCount === 1
        ? "1 item needs attention"
        : `${String(machine.openAttentionCount)} items need attention`;
  } else if (hasRunningInstance) {
    status = "running";
  } else if (allInstancesPaused) {
    status = "paused";
  } else if (machine.latestVersionId !== null) {
    status = "watching";
  } else {
    status = "paused";
  }

  return {
    id: `state-machine:${machine.machineId}`,
    source: "state-machine",
    name: machine.name,
    status,
    detail,
    openPath: `/plugins/state-machines/machines/m/${encodeURIComponent(machine.machineId)}`,
  };
}

function mapSentryRouteBot(
  route: z.infer<typeof sentryStatusRpcSchema>["routes"][number],
  syncError: string | null,
): BotListItem {
  let status: BotStatus;
  let detail: string | null = null;

  if (syncError !== null && syncError.trim().length > 0) {
    status = "needs-you";
    detail = syncError;
  } else if (route.enabled) {
    status = "watching";
  } else {
    status = "paused";
  }

  return {
    id: `sentry:${route.id}`,
    source: "sentry",
    name: route.name,
    status,
    detail,
    openPath: "/plugins/sentry/sentry",
  };
}

async function readAutomationSource(
  service: AutomationService,
  projectId: string | null,
): Promise<{ bots: ProfileJob[]; source: BotSourceStatus }> {
  try {
    const items: ReadableAutomation[] =
      projectId === null
        ? (await service.overview()).automations.map(
            (entry) => entry.automation,
          )
        : service.list({ projectId });

    return {
      bots: items
        .filter((item) => projectId === null || item.projectId === projectId)
        .map((item) => {
          const readable = "problem" in item ? null : item;

          return {
            ...mapAutomationBot(item),
            projectId: item.projectId,
            sourceId: item.id,
            trigger: readable
              ? formatAutomationTrigger(readable.trigger)
              : "Invalid schedule",
            last: readable?.lastRunAt
              ? formatScheduleRunTime(readable.lastRunAt)
              : null,
            next: readable?.nextRunAt
              ? formatScheduleRunTime(readable.nextRunAt)
              : null,
            result: readable?.lastRunStatus ?? null,
            registration: "automations",
          };
        }),
      source: { source: "automation", state: "ok", message: null },
    };
  } catch (error) {
    return {
      bots: [],
      source: {
        source: "automation",
        state: "error",
        message: errorMessage(error),
      },
    };
  }
}

type Roster = {
  installedIds: ReadonlySet<string> | null;
  disabled?: Set<string>;
  registrations?: Map<string, string>;
  error: string | null;
};

async function readPluginRoster(api: PluginApi): Promise<Roster> {
  try {
    const { plugins } = await api.sdk.plugins.list();

    return {
      disabled: new Set(plugins.filter((p) => !p.enabled).map((p) => p.id)),
      registrations: new Map(
        plugins
          .filter((p) => p.enabled && p.status === "running")
          .map((p) => [
            p.id,
            createHash("sha256")
              .update(
                JSON.stringify([p.rootDir, p.version, p.app?.bundle?.hash]),
              )
              .digest("hex"),
          ]),
      ),
      installedIds: new Set(
        plugins.filter((plugin) => plugin.enabled).map((plugin) => plugin.id),
      ),
      error: null,
    };
  } catch (error) {
    return { installedIds: null, error: errorMessage(error) };
  }
}

async function readStateMachineSource(
  api: PluginApi,
  projectId: string | null,
  roster: Roster,
): Promise<{ bots: ProfileJob[]; source: BotSourceStatus }> {
  const source: BotSourceKind = "state-machine";

  if (roster.error !== null) {
    return {
      bots: [],
      source: { source, state: "error", message: roster.error },
    };
  }

  if (!roster.installedIds?.has("state-machines")) {
    return { bots: [], source: { source, state: "absent", message: null } };
  }

  try {
    const result = await api.sdk.plugins.callRpc({
      pluginId: "state-machines",
      method: "sm_machine_list",
      input: { projectId },
      outputSchema: stateMachineListEnvelopeSchema,
    });

    if (!result.ok) {
      return {
        bots: [],
        source: { source, state: "error", message: result.error.message },
      };
    }

    return {
      bots: result.value
        .filter((m) => projectId === null || m.projectId === projectId)
        .map((m) => ({
          ...mapStateMachineBot(m),
          projectId: m.projectId,
          sourceId: m.machineId,
          trigger: "State transition",
          last: m.instances[0]?.updatedAt
            ? formatScheduleRunTime(m.instances[0].updatedAt)
            : null,
          next: null,
          result: m.instances[0]?.lifecycle ?? null,
          registration: roster.registrations?.get("state-machines") ?? "",
        })),
      source: { source, state: "ok", message: null },
    };
  } catch (error) {
    return {
      bots: [],
      source: { source, state: "error", message: errorMessage(error) },
    };
  }
}

async function readSentrySource(
  api: PluginApi,
  projectId: string | null,
  roster: Roster,
): Promise<{ bots: ProfileJob[]; source: BotSourceStatus }> {
  const source: BotSourceKind = "sentry";

  if (roster.error !== null) {
    return {
      bots: [],
      source: { source, state: "error", message: roster.error },
    };
  }

  if (!roster.installedIds?.has("sentry")) {
    return { bots: [], source: { source, state: "absent", message: null } };
  }

  try {
    const status = await api.sdk.plugins.callRpc({
      pluginId: "sentry",
      method: "status",
      input: null,
      outputSchema: sentryStatusRpcSchema,
    });

    const syncByRoute = new Map(
      status.syncs.map((entry) => [entry.routeId, entry.state]),
    );

    const routes =
      projectId === null
        ? status.routes
        : status.routes.filter((route) => route.projectId === projectId);

    return {
      bots: routes.map((route) => {
        const sync = syncByRoute.get(route.id);

        return {
          ...mapSentryRouteBot(route, syncByRoute.get(route.id)?.error ?? null),
          projectId: route.projectId,
          sourceId: route.id,
          trigger: "Sentry event",
          last: sync?.completedAt ?? null,
          next: sync?.retryAt ? formatScheduleRunTime(sync.retryAt) : null,
          result: sync?.error ?? (sync?.completedAt ? "Sync completed" : null),
          registration: roster.registrations?.get("sentry") ?? "",
        };
      }),
      source: { source, state: "ok", message: null },
    };
  } catch (error) {
    return {
      bots: [],
      source: { source, state: "error", message: errorMessage(error) },
    };
  }
}

export function createBotsReader({
  api,
  service,
}: {
  api: PluginApi;
  service: AutomationService;
}): BotsReader {
  async function read(projectId: string | null) {
    const [automations, roster] = await Promise.all([
      readAutomationSource(service, projectId),
      readPluginRoster(api),
    ]);

    const [stateMachines, sentry] = await Promise.all([
      readStateMachineSource(api, projectId, roster),
      readSentrySource(api, projectId, roster),
    ]);

    return {
      roster,
      bots: [...automations.bots, ...stateMachines.bots, ...sentry.bots],
      sources: [automations.source, stateMachines.source, sentry.source],
    };
  }

  return {
    async list({ projectId }) {
      const { bots, sources } = await read(projectId);

      return {
        bots: bots.map(({ id, source, name, status, detail, openPath }) => ({
          id,
          source,
          name,
          status,
          detail,
          openPath,
        })),
        sources,
      };
    },
    async inventory(projectId) {
      const { bots, roster, sources } = await read(projectId);

      return {
        jobs: bots.filter((job) => job.registration !== ""),
        sources: sources.map(({ source, state }) => {
          const plugin = source === "state-machine" ? "state-machines" : source;

          if (source !== "automation") {
            if (roster.disabled?.has(plugin))
              return { source, state: "disabled" as const };

            if (state === "ok" && !roster.registrations?.has(plugin))
              return { source, state: "error" as const };
          }

          return { source, state };
        }),
      };
    },
  };
}
