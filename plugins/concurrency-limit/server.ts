import {
  defineRpcContract,
  PluginCliError,
  cliCommand,
  defineCli,
  type MessageDispatchHookContext,
  type PluginApi,
  type PluginHookHandler,
  type PluginThreadEventName,
} from "@omnyo/plugin-sdk";
import { isStandaloneBuiltinCompactCommand } from "@omnyo/plugin-sdk/provider-bridge";
import { z } from "zod";
import {
  concurrencyLimitHostContract,
  machineFactsSchema,
  type MachineFacts,
} from "./contract.js";
import {
  automaticHostLimit,
  DEFAULT_CHECKOUT_CONCURRENCY_LIMIT,
  isCheckoutSlotAvailable,
  MAX_LIMIT_VALUE,
  normalizeCheckoutKey,
  parseLimitValue,
  resolveCheckoutConcurrencyLimit,
  resolveEffectiveHostLimit,
  resolveHostCapacity,
  resolveHostLimit,
  type HostCapacity,
  type HostLoadInput,
  type MemoryPressureTier,
} from "./limits.js";
import {
  activeOrigin,
  chooseOverflowTarget,
  DEFAULT_OVERFLOW,
  declaredNeeds,
  executionIntent,
  formatNeed,
  homeMachineWord,
  hostSetting,
  NEED_TOKENS,
  needSchema,
  originSetting,
  OS_LOCKING_SOURCE_MARKERS,
  overflowConfigurationSchema,
  parseNeedToken,
  satisfiesNeed,
  tagSchema,
  type ExecutionIntent,
  type Need,
  type OverflowOrigin,
  type OverflowConfiguration,
} from "./overflow.js";

const CONFIGURATION_KEY = "configuration";

const CAPACITIES_KEY = "host-capacities";

const FACTS_KEY = "machine-facts";

const CONFIGURATION_CHANGED_CHANNEL = "configuration-changed";

const DISPATCH_READINESS_CHANGED_CHANNEL = "dispatch-readiness-changed";

const RETRY_MIN_MS = 1_000;

const RETRY_MAX_MS = 30_000;

const RESERVATION_MS = 2 * 60 * 1000;

const MOVE_COOLDOWN_MS = 30_000;

const NO_TARGET_BACKOFF_MAX_MS = 60_000;

const HEALTH_POLL_MS = 5_000;

const HEALTH_CACHE_TTL_MS = 2_000;

const MACHINE_STALE_MS = 15_000;

const MAX_MOVES_PER_CHAT = 3;

export const MAX_REASON_LENGTH = 200;

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

const limitSchema = z.number().int().min(0).max(MAX_LIMIT_VALUE);

const hostOverrideSchema = z
  .object({
    hostId: z.string().min(1).max(256),
    limit: limitSchema,
  })
  .strict();

const configurationShape = {
  globalLimit: limitSchema.nullable(),
  hostOverrides: z.array(hostOverrideSchema).max(256),
  overflow: overflowConfigurationSchema.default(DEFAULT_OVERFLOW),
};

const configurationSchema = z
  .object(configurationShape)
  .strict()
  .superRefine((configuration, context) => {
    const seen = new Set<string>();

    for (const override of configuration.hostOverrides) {
      if (seen.has(override.hostId)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate host override for ${override.hostId}`,
          path: ["hostOverrides"],
        });
      }

      seen.add(override.hostId);
    }
  });

const capacityRecordSchema = z
  .object({
    hostId: z.string().min(1).max(256),
    availableParallelism: z.number().int().positive(),
  })
  .strict();

const capacityRecordsSchema = z.array(capacityRecordSchema).max(256);

const factsRecordsSchema = z
  .array(
    z
      .object({ hostId: z.string().min(1).max(256), facts: machineFactsSchema })
      .strict(),
  )
  .max(256);

const hostConfigurationSchema = z
  .object({
    globalLimit: limitSchema.nullable(),
    hostOverrides: z.array(hostOverrideSchema),
    overflow: overflowConfigurationSchema,
    hosts: z.array(
      z
        .object({
          id: z.string().min(1),
          name: z.string(),
          status: z.enum(["connected", "disconnected"]),
          availability: z.enum(["available", "away"]).optional(),
          executionEnabled: z.boolean().optional(),
          overflowUnavailableReason: z.string().nullable().optional(),
          availableParallelism: z.number().int().positive().nullable(),
          automaticLimit: limitSchema,
          effectiveLimit: limitSchema,
          override: limitSchema.nullable(),
          facts: machineFactsSchema.nullable(),
          takesOverflow: z.boolean(),
          tags: z.array(tagSchema),
        })
        .strict(),
    ),
    projects: z.array(
      z
        .object({
          id: z.string().min(1),
          name: z.string(),
          needs: z.array(needSchema).nullable(),
        })
        .strict(),
    ),
  })
  .strict();

const dispatchReadinessInputSchema = z
  .object({
    thread: z
      .object({
        id: z.string(),
        status: z.enum([
          "pending",
          "idle",
          "starting",
          "active",
          "stopping",
          "error",
        ]),
      })
      .strict(),
    host: z.object({ id: z.string(), name: z.string() }).strict().nullable(),
  })
  .strict();

const dispatchReadinessSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("proceed") }).strict(),
  z
    .object({
      action: z.literal("wait"),
      reason: z.string().min(1).max(MAX_REASON_LENGTH),
    })
    .strict(),
]);

type DispatchReadiness = z.infer<typeof dispatchReadinessSchema>;

export const concurrencyLimitRpcContract = defineRpcContract({
  getDispatchReadiness: {
    experimental_dispatchReadiness: true,
    input: dispatchReadinessInputSchema,
    output: dispatchReadinessSchema,
  },
  getConfiguration: {
    input: z.null(),
    output: hostConfigurationSchema,
  },
  setConfiguration: {
    input: configurationSchema,
    output: hostConfigurationSchema,
  },
});

type Configuration = z.infer<typeof configurationSchema>;

type CapacityRecord = z.infer<typeof capacityRecordSchema>;

type RefreshOutcome = string[] | "retry-all";

type RunningThreads = Awaited<
  ReturnType<PluginApi["sdk"]["threads"]["listRunning"]>
>;

const DEFAULT_CONFIGURATION: Configuration = {
  globalLimit: null,
  hostOverrides: [],
  overflow: DEFAULT_OVERFLOW,
};

const CAPACITY_FREED_EVENTS = [
  "thread.idle",
  "thread.failed",
  "thread.archived",
  "thread.deleted",
] as const satisfies readonly PluginThreadEventName[];

function normalizeOverflow(
  overflow: OverflowConfiguration,
): OverflowConfiguration {
  return {
    enabled: overflow.enabled,
    ...(overflow.origins === undefined
      ? {}
      : {
          origins: overflow.origins
            .map((route) => ({
              ...route,
              destinationHostIds: [...route.destinationHostIds].sort(),
            }))
            .sort((a, b) => a.hostId.localeCompare(b.hostId)),
        }),
    hosts: [...overflow.hosts].sort((left, right) =>
      left.hostId.localeCompare(right.hostId),
    ),
    ...(overflow.preferProjectSources?.length
      ? {
          preferProjectSources: [
            ...new Set(overflow.preferProjectSources),
          ].sort(),
        }
      : {}),
    projectNeeds: [...overflow.projectNeeds].sort((left, right) =>
      left.projectId.localeCompare(right.projectId),
    ),
  };
}

function normalizeConfiguration(configuration: Configuration): Configuration {
  return {
    globalLimit: configuration.globalLimit,
    hostOverrides: [...configuration.hostOverrides].sort((left, right) =>
      left.hostId.localeCompare(right.hostId),
    ),
    overflow: normalizeOverflow(configuration.overflow),
  };
}

const capacityReasons = {
  load: "High load",
  memory: "High memory pressure",
  both: "High load and memory pressure",
};

function slotUsage(used: number): string {
  return `${used} ${used === 1 ? "slot" : "slots"} in use`;
}

function waitDecision(
  scope: string,
  used: number,
  { limit, cause }: HostCapacity,
  canOverflow = false,
): DispatchReadiness {
  const otherMachine = "Waiting for an eligible machine";

  if (cause !== null) {
    const detail =
      limit === 0
        ? "Retrying automatically"
        : `Limit reduced to ${limit} · ${slotUsage(used)}`;

    return waitReason(
      `${capacityReasons[cause]} on ${scope} · ${canOverflow ? otherMachine : detail}`,
    );
  }

  if (limit === 0) {
    return waitReason(
      `New turns paused on ${scope} · ${canOverflow ? otherMachine : "Limit set to 0"}`,
    );
  }

  if (canOverflow) return waitReason(otherMachine);

  return waitReason(`${slotUsage(used)} on ${scope} · Limit ${limit}`);
}

function waitReason(reason: string): DispatchReadiness {
  return {
    action: "wait",
    reason:
      reason.length <= MAX_REASON_LENGTH
        ? reason
        : `${reason.slice(0, MAX_REASON_LENGTH - 1)}…`,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseLimitArgument(
  raw: string,
  automaticKeyword: "auto" | "unlimited",
): number | null {
  if (raw === automaticKeyword) return null;
  const value = parseLimitValue(raw);

  if (value === null) {
    throw new PluginCliError(
      `Limit must be ${automaticKeyword} or a whole number from 0 to ${MAX_LIMIT_VALUE}`,
      { code: "invalid_limit" },
    );
  }

  return value;
}

function parseOnOff(raw: string, option: string): boolean {
  if (raw === "on") return true;

  if (raw === "off") return false;

  throw new PluginCliError(`${option} must be on or off`, {
    code: "invalid_option",
  });
}

function parseTags(raw: string): string[] {
  const tags = raw
    .split(",")
    .map((tag) => tag.trim().toLowerCase())
    .filter((tag) => tag !== "");

  for (const tag of tags) {
    if (!tagSchema.safeParse(tag).success) {
      throw new PluginCliError(
        `Tag "${tag}" must use lowercase letters, digits and hyphens`,
        { code: "invalid_tag" },
      );
    }
  }

  return [...new Set(tags)];
}

function parseNeeds(tokens: readonly string[], legacy: boolean): Need[] | null {
  if (tokens.length === 1 && tokens[0] === "auto") return null;

  if (!legacy && tokens.includes("same-os"))
    throw new PluginCliError("Use auto or name a required operating system.", {
      code: "invalid_need",
    });

  if (tokens.length === 1 && tokens[0] === "same-os") return null;

  if (
    tokens.length === 1 &&
    (tokens[0]?.toLowerCase() === "any-os" ||
      tokens[0]?.toLowerCase() === "any")
  )
    return [];

  const needs: Need[] = [];

  for (const token of tokens.flatMap((value) => value.split(","))) {
    if (token.trim() === "") continue;
    const need = parseNeedToken(token);

    if (need === null) {
      throw new PluginCliError(
        `Unknown need "${token}". Use ${NEED_TOKENS}, any-os, or auto.`,
        { code: "invalid_need" },
      );
    }

    needs.push(need);
  }

  return needs;
}

function setHostOverride(
  configuration: Configuration,
  hostId: string,
  limit: number | null,
): Configuration {
  const hostOverrides = configuration.hostOverrides.filter(
    (override) => override.hostId !== hostId,
  );

  if (limit !== null) hostOverrides.push({ hostId, limit });

  return normalizeConfiguration({ ...configuration, hostOverrides });
}

function setOverflowHost(
  configuration: Configuration,
  hostId: string,
  change: { takesOverflow?: boolean; tags?: string[] },
): Configuration {
  const current = hostSetting(configuration.overflow, hostId);

  const next = {
    hostId,
    takesOverflow: change.takesOverflow ?? current.takesOverflow,
    tags: change.tags ?? current.tags,
  };

  const hosts = configuration.overflow.hosts.filter(
    (host) => host.hostId !== hostId,
  );

  if (next.takesOverflow !== true || next.tags.length > 0) hosts.push(next);

  return normalizeConfiguration({
    ...configuration,
    overflow: { ...configuration.overflow, hosts },
  });
}

function setProjectNeeds(
  configuration: Configuration,
  projectId: string,
  needs: Need[] | null,
): Configuration {
  const projectNeeds = configuration.overflow.projectNeeds.filter(
    (entry) => entry.projectId !== projectId,
  );

  if (needs !== null) projectNeeds.push({ projectId, needs });

  return normalizeConfiguration({
    ...configuration,
    overflow: { ...configuration.overflow, projectNeeds },
  });
}

function describeFacts(facts: MachineFacts | null): string {
  if (facts === null) return "machine facts unknown";
  const parts: string[] = [facts.os, facts.arch];

  if (facts.tools.xcode) parts.push("Xcode");

  if (facts.tools.iosSimulator) parts.push("iOS Simulator");

  if (facts.tools.nvidiaGpu !== null) parts.push(facts.tools.nvidiaGpu);

  return parts.join(", ");
}

function formatHostLine(host: {
  name: string;
  status: "connected" | "disconnected";
  availableParallelism: number | null;
  effectiveLimit: number;
  override: number | null;
  facts: MachineFacts | null;
  takesOverflow: boolean;
  tags: readonly string[];
}): string {
  const source =
    host.override === null
      ? `auto, ${host.effectiveLimit}`
      : String(host.override);

  const processors =
    host.availableParallelism === null
      ? "processors unknown"
      : `${host.availableParallelism} processors`;

  const overflow = host.takesOverflow ? "takes overflow" : "no overflow";
  const tags = host.tags.length === 0 ? "" : `, tags ${host.tags.join(",")}`;

  return `${host.name}: ${source} (${processors}, ${host.status}; ${describeFacts(host.facts)}; ${overflow}${tags})`;
}

function formatOrigin(route: OverflowOrigin): string {
  return `Origin ${route.hostId} ${route.enabled ? "on" : "off"} · destinations ${route.destinationHostIds.join(", ") || "none"} · local edits ${route.includeLocalEdits ? "on" : "off"} · existing chats ${route.existingChats ?? "off"}`;
}

function formatNeeds(needs: readonly Need[] | null, legacy = false): string {
  return needs === null
    ? legacy
      ? "same OS as its machine"
      : "automatic"
    : needs.map(formatNeed).join(", ") || "any machine";
}

export default async function concurrencyLimitPlugin(
  api: PluginApi,
): Promise<void> {
  const hostClient = api.hosts.experimental_client({
    contract: concurrencyLimitHostContract,
  });

  const storedConfiguration = configurationSchema.safeParse(
    await api.storage.kv.get<unknown>(CONFIGURATION_KEY),
  );

  let configuration = storedConfiguration.success
    ? normalizeConfiguration(storedConfiguration.data)
    : DEFAULT_CONFIGURATION;

  const storedCapacities = capacityRecordsSchema.safeParse(
    await api.storage.kv.get<unknown>(CAPACITIES_KEY),
  );

  const capacities = new Map<string, number>(
    (storedCapacities.success ? storedCapacities.data : []).map((record) => [
      record.hostId,
      record.availableParallelism,
    ]),
  );

  const storedFacts = factsRecordsSchema.safeParse(
    await api.storage.kv.get<unknown>(FACTS_KEY),
  );

  const facts = new Map<string, MachineFacts>(
    (storedFacts.success ? storedFacts.data : []).map((record) => [
      record.hostId,
      record.facts,
    ]),
  );

  type Health = Awaited<
    ReturnType<typeof api.sdk.hosts.health>
  >["hosts"][number];

  const hostPressureByHostId = new Map<string, MemoryPressureTier>();

  const hostLoadByHostId = new Map<
    string,
    { loadavg1m: number; availableParallelism: number; at: number }
  >();

  const healthByHostId = new Map<string, Health>();
  const confirmedFacts = new Set<string>();

  function fresh(at: number | null | undefined, now: number): boolean {
    return at != null && at <= now && now - at < MACHINE_STALE_MS;
  }

  function loadFor(hostId: string, now = Date.now()): HostLoadInput | null {
    const sample = hostLoadByHostId.get(hostId);

    if (!sample || !fresh(sample.at, now)) return null;

    return {
      loadavg1m: sample.loadavg1m,
      availableParallelism: sample.availableParallelism,
    };
  }

  function resolveCheckoutKeyForEnvironment(
    hostId: string | null,
    environment:
      | {
          environmentProviderId?: string | null;
          path?: string | null;
          isWorktree?: boolean;
        }
      | null
      | undefined,
  ): string | null {
    if (
      !environment ||
      environment.environmentProviderId !== "project-checkout" ||
      environment.isWorktree === true
    ) {
      return null;
    }

    return normalizeCheckoutKey(hostId, environment.path ?? null);
  }

  function resolveProjectLocalPathForHost(
    project: {
      sources?: readonly {
        type?: string;
        hostId?: string;
        path?: string;
      }[];
    },
    hostId: string,
  ): string | null {
    const source = Array.isArray(project.sources)
      ? project.sources.find(
          (candidate) =>
            candidate.type === "local_path" &&
            candidate.hostId === hostId &&
            typeof candidate.path === "string" &&
            candidate.path.length > 0,
        )
      : undefined;

    return source?.path ?? null;
  }

  function resolveCheckoutKeyForDispatch(
    hostId: string | null,
    dispatch: MessageDispatchHookContext | false,
  ): string | null {
    if (!dispatch || hostId === null) return null;

    if (dispatch.environment !== null) {
      return resolveCheckoutKeyForEnvironment(hostId, dispatch.environment);
    }

    if (
      dispatch.environmentIntent?.kind === "provider" &&
      dispatch.environmentIntent.environmentProviderId === "project-checkout"
    ) {
      const projectWithSources = dispatch.project as {
        sources?: readonly {
          type?: string;
          hostId?: string;
          path?: string;
        }[];
      };

      return normalizeCheckoutKey(
        hostId,
        resolveProjectLocalPathForHost(projectWithSources, hostId),
      );
    }

    return null;
  }

  function receiverProblem(hostId: string, now = Date.now()): string | null {
    const health = healthByHostId.get(hostId);
    const last = health?.samples.at(-1);

    if (
      !health ||
      !last ||
      !fresh(last.at, now) ||
      !fresh(health.lastWorkerAt, now) ||
      !fresh(health.lastPingAt, now)
    )
      return "Waiting for recent machine health";

    if (health.status !== "healthy")
      return health.reason ?? "Machine unavailable";
    const pressure = hostPressureByHostId.get(hostId);

    if (last.cpuPercent == null || !pressure)
      return "Missing CPU or memory data";

    if (pressure !== "normal") return "High memory pressure";

    if (!confirmedFacts.has(hostId)) return "Waiting for machine capabilities";

    return null;
  }

  function classifyHealthSample(
    entry: {
      samples: readonly {
        at: number;
        memoryUsedBytes: number | null;
        memoryTotalBytes: number | null;
        memoryPressurePercent: number | null;
        memoryPressureLevel?: "normal" | "warning" | "critical" | null;
      }[];
    },
    now: number,
  ): MemoryPressureTier {
    const last = entry.samples.at(-1);

    if (!last || now - last.at >= MACHINE_STALE_MS) return null;

    if (
      last.memoryPressureLevel === "normal" ||
      last.memoryPressureLevel === "warning" ||
      last.memoryPressureLevel === "critical"
    ) {
      return last.memoryPressureLevel;
    }

    const usedPercent =
      last.memoryUsedBytes !== null &&
      last.memoryTotalBytes !== null &&
      last.memoryTotalBytes > 0
        ? Math.min(
            100,
            Math.max(0, (last.memoryUsedBytes / last.memoryTotalBytes) * 100),
          )
        : null;

    const effective =
      usedPercent !== null && last.memoryPressurePercent !== null
        ? Math.max(usedPercent, last.memoryPressurePercent)
        : (usedPercent ?? last.memoryPressurePercent);

    if (effective === null) return null;

    if (effective >= 88) return "critical";

    if (effective >= 75) return "warning";

    return "normal";
  }

  async function readConfiguration() {
    const [availableHosts, projects] = await Promise.all([
      api.sdk.hosts.list(),
      api.sdk.projects.list(),
      ensureFreshHealth(),
    ]);

    return {
      ...configuration,
      hosts: availableHosts.map(
        ({ id, name, status, availability, executionEnabled }) => {
          const availableParallelism = capacities.get(id) ?? null;

          const resolved = resolveHostLimit(
            configuration,
            id,
            availableParallelism,
          );

          const setting = hostSetting(configuration.overflow, id);

          return {
            id,
            name,
            status,
            availability,
            executionEnabled: executionEnabled === true,
            overflowUnavailableReason: receiverProblem(id),
            availableParallelism,
            automaticLimit: automaticHostLimit(availableParallelism),
            effectiveLimit: resolveEffectiveHostLimit(
              resolved.limit,
              hostPressureByHostId.get(id) ?? null,
              loadFor(id),
            ),
            override: resolved.mode === "override" ? resolved.limit : null,
            facts: facts.get(id) ?? null,
            takesOverflow: setting.takesOverflow,
            tags: setting.tags,
          };
        },
      ),
      projects: projects.map((project) => ({
        id: project.id,
        name: project.name,
        needs: declaredNeeds(configuration.overflow, project.id),
      })),
    };
  }

  async function saveConfiguration(next: Configuration): Promise<void> {
    const normalized = normalizeConfiguration(
      configurationSchema.parse(
        configuration.overflow.origins !== undefined &&
          next.overflow.origins === undefined
          ? {
              ...next,
              overflow: {
                ...next.overflow,
                origins: configuration.overflow.origins,
              },
            }
          : next,
      ),
    );

    await api.storage.kv.set(CONFIGURATION_KEY, normalized);
    configuration = normalized;
    cooldownUntil.clear();
    noTargetAttempts.clear();
    api.realtime.publish(CONFIGURATION_CHANGED_CHANNEL, {});
    api.realtime.publish(DISPATCH_READINESS_CHANGED_CHANNEL, {});
    await api.experimental_hooks.recheck("message.dispatch");

    if (configuration.overflow.enabled) attemptAllOverflow();
  }

  async function persistCapacities(): Promise<void> {
    const records: CapacityRecord[] = [...capacities]
      .map(([hostId, availableParallelism]) => ({
        hostId,
        availableParallelism,
      }))
      .sort((left, right) => left.hostId.localeCompare(right.hostId));

    await api.storage.kv.set(CAPACITIES_KEY, records);
  }

  async function persistFacts(): Promise<void> {
    await api.storage.kv.set(
      FACTS_KEY,
      [...facts]
        .map(([hostId, value]) => ({ hostId, facts: value }))
        .sort((left, right) => left.hostId.localeCompare(right.hostId)),
    );
  }

  api.rpc.register(concurrencyLimitRpcContract, {
    getDispatchReadiness: (context) => readDispatchReadiness(context, false),
    getConfiguration: readConfiguration,
    async setConfiguration(next) {
      await saveConfiguration(next);

      return readConfiguration();
    },
  });

  function unknownHost(hostId: string): PluginCliError {
    return new PluginCliError(`Unknown host: ${hostId}`, {
      code: "unknown_host",
      hint: "Run `omnyo machine list` for the enrolled host ids.",
    });
  }

  api.cli.register(
    defineCli({
      name: "concurrency-limit",
      summary: "Configure thread limits and overflow to other machines",
      description:
        "Auto allows up to one thread per available processor. High load or memory pressure can reduce any host limit or pause new turns. Overflow can move eligible chats to trusted machines.",
      commands: {
        status: cliCommand({
          summary: "Show effective limits, machine facts and overflow",
          options: { json: JSON_OPTION },
          async run(input) {
            const view = await readConfiguration();

            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(view)
                : [
                    `Overall: ${view.globalLimit === null ? "unlimited" : view.globalLimit}`,
                    "Automatic host limit: one thread per available processor",
                    `Overflow: ${view.overflow.enabled ? "on" : "off"}`,
                    ...(view.overflow.origins?.map(formatOrigin) ?? [
                      "Legacy routing",
                    ]),
                    ...view.hosts.map(formatHostLine),
                    ...view.projects
                      .filter((project) => project.needs !== null)
                      .map(
                        (project) =>
                          `Needs for ${project.name}: ${formatNeeds(project.needs)}`,
                      ),
                  ].join("\n"),
            };
          },
        }),
        global: cliCommand({
          summary: "Show or set the overall limit",
          positionals: [
            {
              name: "limit",
              description: `unlimited, or a whole number from 0 to ${MAX_LIMIT_VALUE} (0 holds every new turn); omit it to print the current limit`,
            },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const requested = input.positionals.limit;

            if (requested !== undefined) {
              await saveConfiguration({
                ...configuration,
                globalLimit: parseLimitArgument(requested, "unlimited"),
              });
            }

            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ globalLimit: configuration.globalLimit })
                : configuration.globalLimit === null
                  ? "Unlimited"
                  : String(configuration.globalLimit),
            };
          },
        }),
        host: cliCommand({
          summary: "Show or set one host's limit, overflow and tags",
          positionals: [
            {
              name: "host-id",
              description:
                "Enrolled host id, as `omnyo machine list` prints it",
              required: true,
            },
            {
              name: "limit",
              description: `auto, or a whole number from 0 to ${MAX_LIMIT_VALUE} (0 holds every new turn on that host); omit it to keep the current limit`,
            },
          ],
          options: {
            json: JSON_OPTION,
            overflow: {
              type: "string",
              description:
                "on or off: whether this host takes waiting chats from full machines",
            },
            tags: {
              type: "string",
              description:
                "Comma-separated tags that project needs can require, such as dia; an empty value clears them",
            },
          },
          async run(input) {
            const hostId = input.positionals["host-id"];
            const view = await readConfiguration();

            if (!view.hosts.some((candidate) => candidate.id === hostId)) {
              throw unknownHost(hostId);
            }

            let next = configuration;
            const requested = input.positionals.limit;

            if (requested !== undefined) {
              next = setHostOverride(
                next,
                hostId,
                parseLimitArgument(requested, "auto"),
              );
            }

            if (
              input.options.overflow !== undefined ||
              input.options.tags !== undefined
            ) {
              next = setOverflowHost(next, hostId, {
                ...(input.options.overflow === undefined
                  ? {}
                  : {
                      takesOverflow: parseOnOff(
                        input.options.overflow,
                        "--overflow",
                      ),
                    }),
                ...(input.options.tags === undefined
                  ? {}
                  : { tags: parseTags(input.options.tags) }),
              });
            }

            if (next !== configuration) await saveConfiguration(next);

            const updated = (await readConfiguration()).hosts.find(
              (candidate) => candidate.id === hostId,
            );

            if (updated === undefined) throw unknownHost(hostId);

            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(updated)
                : formatHostLine(updated),
            };
          },
        }),
        overflow: cliCommand({
          summary: "Show or switch overflow to other machines",
          positionals: [
            {
              name: "state",
              description: "on or off; omit it to print the current state",
            },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const requested = input.positionals.state;

            if (requested !== undefined) {
              await saveConfiguration({
                ...configuration,
                overflow: {
                  ...configuration.overflow,
                  enabled: parseOnOff(requested, "Overflow"),
                },
              });
            }

            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ enabled: configuration.overflow.enabled })
                : configuration.overflow.enabled
                  ? "On"
                  : "Off",
            };
          },
        }),
        origin: cliCommand({
          summary:
            "Show or set trusted destinations for waiting chats on one machine",
          description:
            "The first change replaces legacy routing with per-machine rules. Other origins stay off until configured. The global switch and receiver settings still apply.",
          positionals: [
            {
              name: "host-id",
              description: "Origin machine ID",
              required: true,
            },
            {
              name: "state",
              description: "on or off. Omit to keep the current setting.",
            },
          ],
          options: {
            json: JSON_OPTION,
            destinations: {
              type: "string",
              description:
                "Comma-separated destination IDs. An empty value clears all.",
            },
            "existing-chats": {
              type: "string",
              description:
                "off, automatic or include-older. Share conversation text with trusted machines for queued follow-ups and retries. Older chats may have no recorded machine choice.",
            },
            "local-edits": {
              type: "string",
              description:
                "on or off. Allow copying eligible local changes to these trusted machines.",
            },
          },
          async run(input) {
            const id = input.positionals["host-id"];
            const { hosts } = await readConfiguration();
            const known = new Set(hosts.map((host) => host.id));

            if (!known.has(id)) throw unknownHost(id);

            const current = originSetting(configuration.overflow, id) ?? {
              hostId: id,
              enabled: false,
              destinationHostIds: [],
              includeLocalEdits: false,
            };

            const { state } = input.positionals;
            const { destinations, "local-edits": localEdits } = input.options;
            const existing = input.options["existing-chats"];

            if (
              existing !== undefined &&
              existing !== "off" &&
              existing !== "automatic" &&
              existing !== "include-older"
            )
              throw new PluginCliError(
                "Choose off, automatic or include-older.",
                { code: "invalid_existing_chats" },
              );

            if (
              state !== undefined ||
              destinations !== undefined ||
              existing !== undefined ||
              localEdits !== undefined
            ) {
              const ids =
                destinations === undefined
                  ? current.destinationHostIds
                  : [
                      ...new Set(
                        destinations
                          .split(",")
                          .map((value) => value.trim())
                          .filter(Boolean),
                      ),
                    ];

              if (destinations !== undefined) {
                for (const target of ids) {
                  if (!known.has(target)) throw unknownHost(target);

                  if (target === id)
                    throw new PluginCliError(
                      "Choose a destination other than the origin.",
                      { code: "invalid_destination" },
                    );
                }
              }

              const origins = (configuration.overflow.origins ?? []).filter(
                (entry) => entry.hostId !== id,
              );

              origins.push({
                ...current,
                enabled:
                  state === undefined
                    ? current.enabled
                    : parseOnOff(state, "Origin"),
                destinationHostIds: ids,
                ...(existing === undefined ? {} : { existingChats: existing }),
                ...(localEdits === undefined
                  ? {}
                  : {
                      includeLocalEdits: parseOnOff(
                        localEdits,
                        "--local-edits",
                      ),
                    }),
              });
              await saveConfiguration({
                ...configuration,
                overflow: { ...configuration.overflow, origins },
              });
            }

            const result = originSetting(configuration.overflow, id) ?? current;
            const legacy = configuration.overflow.origins === undefined;

            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(legacy ? { legacy: true } : result)
                : legacy
                  ? "Legacy routing"
                  : formatOrigin(result),
            };
          },
        }),
        locality: cliCommand({
          summary: "Prefer eligible workers with a registered project source",
          description:
            "Only applies to trusted per-machine routes. Existing access and copy permissions still apply.",
          positionals: [
            { name: "project-id", description: "Project ID", required: true },
            { name: "state", description: "on or off. Omit to inspect." },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const projectId = input.positionals["project-id"];
            const requested = input.positionals.state;
            const projects = await api.sdk.projects.list();

            if (!projects.some((project) => project.id === projectId)) {
              throw new PluginCliError(`Unknown project: ${projectId}`, {
                code: "unknown_project",
              });
            }

            const preferred = new Set(
              configuration.overflow.preferProjectSources,
            );

            if (requested !== undefined) {
              if (parseOnOff(requested, "Locality")) {
                if (!configuration.overflow.origins)
                  throw new PluginCliError(
                    "Locality requires per-machine rules.",
                    { code: "requires_explicit_routes" },
                  );
                preferred.add(projectId);
              } else preferred.delete(projectId);
              await saveConfiguration({
                ...configuration,
                overflow: {
                  ...configuration.overflow,
                  preferProjectSources: [...preferred],
                },
              });
            }

            const enabled =
              configuration.overflow.preferProjectSources?.includes(
                projectId,
              ) ?? false;

            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ projectId, enabled })
                : enabled
                  ? "On"
                  : "Off",
            };
          },
        }),
        needs: cliCommand({
          summary: "Show or set what a project's chats need from a machine",
          positionals: [
            {
              name: "project-id",
              description: "Project id, as `omnyo project list` prints it",
              required: true,
            },
            {
              name: "needs",
              description: `${NEED_TOKENS}, comma-separated; auto restores the default; omit it to print the current needs`,
            },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const projectId = input.positionals["project-id"];
            const view = await readConfiguration();

            const project = view.projects.find(
              (entry) => entry.id === projectId,
            );

            if (project === undefined) {
              throw new PluginCliError(`Unknown project: ${projectId}`, {
                code: "unknown_project",
                hint: "Run `omnyo project list` for project ids.",
              });
            }

            const requested = input.positionals.needs;

            if (requested !== undefined) {
              await saveConfiguration(
                setProjectNeeds(
                  configuration,
                  projectId,
                  parseNeeds(
                    [requested],
                    configuration.overflow.origins === undefined,
                  ),
                ),
              );
            }

            const needs = declaredNeeds(configuration.overflow, projectId);

            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ projectId, needs })
                : `${project.name}: ${formatNeeds(needs, configuration.overflow.origins === undefined)}`,
            };
          },
        }),
      },
    }),
  );

  let refreshAllRequested = true;
  const requestedHostIds = new Set<string>();
  let wakeWaiter: (() => void) | null = null;

  function requestRefresh(hostId?: string): void {
    if (hostId === undefined) refreshAllRequested = true;
    else requestedHostIds.add(hostId);
    wakeWaiter?.();
  }

  async function detectHost(
    hostId: string,
    signal: AbortSignal,
  ): Promise<{ parallelism: number; facts: MachineFacts | null }> {
    try {
      const detected = await hostClient.call("getMachineFacts", null, {
        hostId,
        signal,
      });

      return { parallelism: detected.availableParallelism, facts: detected };
    } catch (factsError) {
      if (signal.aborted) throw factsError;
      api.log.warn(
        `Could not read machine facts for host ${hostId}; it takes no overflow until it can: ${errorMessage(factsError)}`,
      );

      const capacity = await hostClient.call("getCapacity", null, {
        hostId,
        signal,
      });

      return { parallelism: capacity.availableParallelism, facts: null };
    }
  }

  async function refreshCapacities(
    signal: AbortSignal,
    refreshAll: boolean,
    hostIds: ReadonlySet<string>,
  ): Promise<RefreshOutcome> {
    try {
      const availableHosts = await api.sdk.hosts.list({ signal });
      let changed = false;

      if (refreshAll) {
        const availableHostIds = new Set(availableHosts.map((host) => host.id));

        for (const hostId of capacities.keys()) {
          if (!availableHostIds.has(hostId)) {
            capacities.delete(hostId);
            facts.delete(hostId);
            confirmedFacts.delete(hostId);
            changed = true;
          }
        }
      }

      const connected = availableHosts.filter(
        (availableHost) =>
          availableHost.status === "connected" &&
          availableHost.executionEnabled !== false &&
          availableHost.availability === "available",
      );

      const targets = connected.filter(
        (host) => refreshAll || hostIds.has(host.id),
      );

      await Promise.all(
        targets.map(async (availableHost) => {
          try {
            const result = await detectHost(availableHost.id, signal);

            if (
              signal.aborted ||
              refreshAllRequested ||
              requestedHostIds.has(availableHost.id)
            )
              return;

            if (result.facts) confirmedFacts.add(availableHost.id);
            else confirmedFacts.delete(availableHost.id);

            if (capacities.get(availableHost.id) !== result.parallelism) {
              capacities.set(availableHost.id, result.parallelism);
              changed = true;
            }

            const known = facts.get(availableHost.id) ?? null;

            if (JSON.stringify(known) !== JSON.stringify(result.facts)) {
              if (result.facts === null) facts.delete(availableHost.id);
              else facts.set(availableHost.id, result.facts);
              changed = true;
            }
          } catch (error) {
            if (signal.aborted) return;
            confirmedFacts.delete(availableHost.id);
            api.log.warn(
              `Could not detect capacity for host ${availableHost.id}: ${errorMessage(error)}`,
            );
          }
        }),
      );

      if (changed) {
        await persistCapacities();
        await persistFacts();
        api.realtime.publish(CONFIGURATION_CHANGED_CHANNEL, {});
        api.realtime.publish(DISPATCH_READINESS_CHANGED_CHANNEL, {});
        await api.experimental_hooks.recheck("message.dispatch");
      }

      if (waiting.size > 0) attemptAllOverflow();

      return connected
        .filter((host) => !confirmedFacts.has(host.id))
        .map((host) => host.id);
    } catch (error) {
      if (!signal.aborted) {
        api.log.warn(
          `Could not load hosts for capacity detection: ${errorMessage(error)}`,
        );
      }

      return "retry-all";
    }
  }

  function waitForRefresh(
    signal: AbortSignal,
    retryDelayMs: number | null,
  ): Promise<"requested" | "retry" | "aborted"> {
    if (signal.aborted) return Promise.resolve("aborted");

    if (refreshAllRequested || requestedHostIds.size > 0) {
      return Promise.resolve("requested");
    }

    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let settled = false;

      const finish = (reason: "requested" | "retry" | "aborted"): void => {
        if (settled) return;
        settled = true;

        if (timer !== null) clearTimeout(timer);

        if (wakeWaiter === wake) wakeWaiter = null;
        signal.removeEventListener("abort", abort);
        resolve(reason);
      };

      const wake = (): void => finish("requested");
      const abort = (): void => finish("aborted");
      wakeWaiter = wake;
      signal.addEventListener("abort", abort, { once: true });

      if (retryDelayMs !== null) {
        timer = setTimeout(() => finish("retry"), retryDelayMs);
      }
    });
  }

  let healthCycle = 0;
  // INVARIANT: Settings reads share the health cache, but only the poll consumes dispatch rechecks.
  let healthRecheckPending = false;
  let lastHealthPollAt: number | null = null;
  let healthRefreshInFlight: Promise<void> | null = null;

  async function fetchHostHealth(signal?: AbortSignal): Promise<void> {
    if (typeof api.sdk.hosts.health !== "function") return;

    if (healthRefreshInFlight !== null) return healthRefreshInFlight;
    const cycle = ++healthCycle;

    const run = (async (): Promise<void> => {
      let entries: Health[] = [];
      let ok = false;

      try {
        entries = (await api.sdk.hosts.health(signal ? { signal } : undefined))
          .hosts;
        ok = true;
      } catch (error) {
        if (!signal?.aborted)
          api.log.warn(`Machine health unavailable: ${errorMessage(error)}`);
      }

      if (signal?.aborted || cycle !== healthCycle) return;
      const now = Date.now();
      lastHealthPollAt = ok ? now : null;
      const previous = new Map(healthByHostId);
      healthByHostId.clear();
      let changed = false;

      for (const entry of entries) {
        healthByHostId.set(entry.hostId, entry);
        const next = classifyHealthSample(entry, now);
        const prior = previous.get(entry.hostId);

        if (
          prior?.status !== entry.status ||
          (hostPressureByHostId.get(entry.hostId) ?? null) !== next ||
          fresh(prior?.samples.at(-1)?.at, now) !==
            fresh(entry.samples.at(-1)?.at, now)
        )
          changed = true;

        if (next === null) hostPressureByHostId.delete(entry.hostId);
        else hostPressureByHostId.set(entry.hostId, next);
        previous.delete(entry.hostId);
      }

      for (const id of previous.keys()) {
        hostPressureByHostId.delete(id);
        hostLoadByHostId.delete(id);
        changed = true;
      }

      const loadTargets = entries.filter(
        (entry) =>
          entry.status !== "unreachable" && fresh(entry.lastWorkerAt, now),
      );

      if (loadTargets.length > 0) {
        const previousLimits = new Map(
          loadTargets.map(({ hostId }) => [
            hostId,
            {
              host: capacityFor(hostId).limit,
              checkout: resolveCheckoutConcurrencyLimit(loadFor(hostId)),
            },
          ]),
        );

        await Promise.all(
          loadTargets.map(async (entry) => {
            try {
              const sample = await hostClient.call("getLoadAverage", null, {
                hostId: entry.hostId,
                ...(signal ? { signal } : {}),
              });

              if (signal?.aborted || cycle !== healthCycle) return;
              hostLoadByHostId.set(entry.hostId, {
                loadavg1m: sample.loadavg1m,
                availableParallelism: sample.availableParallelism,
                at: Date.now(),
              });
            } catch {
              if (signal?.aborted || cycle !== healthCycle) return;
              hostLoadByHostId.delete(entry.hostId);
            }
          }),
        );

        if (signal?.aborted || cycle !== healthCycle) return;

        for (const { hostId } of loadTargets) {
          const prior = previousLimits.get(hostId);

          if (
            !prior ||
            prior.host !== capacityFor(hostId).limit ||
            prior.checkout !== resolveCheckoutConcurrencyLimit(loadFor(hostId))
          ) {
            changed = true;
          }
        }
      }

      if (changed) {
        healthRecheckPending = true;
        api.realtime.publish(CONFIGURATION_CHANGED_CHANNEL, {});
        api.realtime.publish(DISPATCH_READINESS_CHANGED_CHANNEL, {});
      }
    })();

    healthRefreshInFlight = run;

    try {
      return await run;
    } finally {
      if (healthRefreshInFlight === run) healthRefreshInFlight = null;
    }
  }

  async function ensureFreshHealth(options?: {
    staleWhileRevalidate?: boolean;
  }): Promise<void> {
    if (typeof api.sdk.hosts.health !== "function") return;
    const now = Date.now();

    if (lastHealthPollAt !== null && now >= lastHealthPollAt) {
      const age = now - lastHealthPollAt;

      if (age < HEALTH_CACHE_TTL_MS) return;

      if (options?.staleWhileRevalidate && age < MACHINE_STALE_MS) {
        void fetchHostHealth();

        return;
      }
    }

    await fetchHostHealth();
  }

  async function pollHostHealth(
    signal: AbortSignal,
    wake = false,
  ): Promise<void> {
    await fetchHostHealth(signal);

    if (signal.aborted) return;

    const changed = healthRecheckPending;
    healthRecheckPending = false;

    if (changed) {
      cooldownUntil.clear();
      noTargetAttempts.clear();
    }

    if (
      changed ||
      (wake && configuration.overflow.enabled) ||
      waiting.size > 0
    ) {
      try {
        await api.experimental_hooks.recheck("message.dispatch");
        attemptAllOverflow();
      } catch (error) {
        if (!signal.aborted)
          api.log.warn(
            `Could not recheck waiting starts: ${errorMessage(error)}`,
          );
      }
    }
  }

  api.background.service("capacity-detector", {
    async start(signal) {
      const unsubscribeThreads = api.sdk.subscribe({
        event: "thread:changed",
        callback: (event) => {
          if (
            event.changes.some(
              (change) =>
                change === "status-changed" ||
                change === "thread-created" ||
                change === "thread-deleted" ||
                change === "archived-changed" ||
                change === "environment-changed",
            )
          )
            api.realtime.publish(DISPATCH_READINESS_CHANGED_CHANNEL, {});
        },
      });

      const unsubscribeHost = api.sdk.subscribe({
        event: "host:changed",
        callback: (event) => {
          const connected = event.changes.includes("host-connected");

          if (!connected && !event.changes.includes("host-disconnected"))
            return;
          const hostId = event.id;

          if (hostId === undefined) {
            confirmedFacts.clear();
            healthByHostId.clear();
            hostPressureByHostId.clear();
            hostLoadByHostId.clear();
          } else {
            confirmedFacts.delete(hostId);
            healthByHostId.delete(hostId);
            hostPressureByHostId.delete(hostId);
            hostLoadByHostId.delete(hostId);
          }

          healthCycle += 1;
          lastHealthPollAt = null;
          healthRefreshInFlight = null;

          api.realtime.publish(CONFIGURATION_CHANGED_CHANNEL, {});

          if (connected || hostId === undefined) {
            cooldownUntil.clear();
            noTargetAttempts.clear();
            requestRefresh(hostId);
            void pollHostHealth(signal, true);
          }
        },
      });

      const unsubscribeRealtime = api.sdk.subscribe({
        event: "realtime:connection",
        callback: (event) => {
          if (event.state === "connected" && event.reconnected)
            requestRefresh();
        },
      });

      let retryMs = RETRY_MIN_MS;
      void pollHostHealth(signal, true);

      const healthTimer = setInterval(() => {
        void pollHostHealth(signal);
      }, HEALTH_POLL_MS);

      healthTimer.unref?.();

      try {
        while (!signal.aborted) {
          const refreshAll = refreshAllRequested;
          const hostIds = new Set(requestedHostIds);
          refreshAllRequested = false;
          requestedHostIds.clear();
          const outcome = await refreshCapacities(signal, refreshAll, hostIds);

          if (signal.aborted) break;

          if (refreshAllRequested || requestedHostIds.size > 0) continue;

          const settled = outcome !== "retry-all" && outcome.length === 0;

          const wakeReason = await waitForRefresh(
            signal,
            settled ? null : retryMs,
          );

          if (wakeReason === "retry") {
            if (outcome === "retry-all") refreshAllRequested = true;
            else for (const id of outcome) requestedHostIds.add(id);

            retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
          } else if (settled) {
            retryMs = RETRY_MIN_MS;
          }
        }
      } finally {
        clearInterval(healthTimer);
        unsubscribeThreads();
        unsubscribeRealtime();
        unsubscribeHost();
        wakeWaiter?.();
        wakeWaiter = null;
      }
    },
  });

  type PendingRoute =
    | { kind: "legacy" }
    | { kind: "movable"; intent: ExecutionIntent; hostId: string | null }
    | { kind: "moved" }
    | { kind: "pinned" };

  const waiting = new Map<string, PendingRoute>();
  const reservations = new Map<string, { hostId: string; expiresAt: number }>();
  const cooldownUntil = new Map<string, number>();
  const noTargetAttempts = new Map<string, number>();
  const moveAttempts = new Map<string, number>();
  const movesInFlight = new Set<string>();
  const reportedNoTarget = new Set<string>();
  const heldHome = new Map<string, string>();
  const maintenanceThreadIds = new Set<string>();
  const checkoutKeyByThreadId = new Map<string, string | null>();
  const waitingCheckoutKeys = new Map<string, string>();
  const hydratingCheckoutThreads = new Set<string>();

  const fairWaiters = new Map<
    string,
    { userId: string; hostId: string | null }
  >();

  const starts = new Map<
    string,
    {
      userId: string | null;
      hostId: string | null;
      checkoutKey: string | null;
      claimed: { id: string; updatedAt: number } | null;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  function releaseStart(id: string) {
    clearTimeout(starts.get(id)?.timer);

    return starts.delete(id);
  }

  api.onDispose(() => {
    for (const id of starts.keys()) releaseStart(id);
  });
  const lastAdmission = new Map<string, number>();
  let admissionOrder = 0;

  function forgetThread(threadId: string): void {
    fairWaiters.delete(threadId);
    releaseStart(threadId);
    waiting.delete(threadId);
    waitingCheckoutKeys.delete(threadId);
    checkoutKeyByThreadId.delete(threadId);
    hydratingCheckoutThreads.delete(threadId);
    reservations.delete(threadId);
    cooldownUntil.delete(threadId);
    noTargetAttempts.delete(threadId);
    moveAttempts.delete(threadId);
    reportedNoTarget.delete(threadId);
    heldHome.delete(threadId);
    maintenanceThreadIds.delete(threadId);
  }

  async function listCountedRunning(): Promise<RunningThreads> {
    const running = await api.sdk.threads.listRunning();

    return running.filter((thread) => !maintenanceThreadIds.has(thread.id));
  }

  async function freeCapacity(threadId: string): Promise<void> {
    forgetThread(threadId);
    cooldownUntil.clear();
    noTargetAttempts.clear();
    await api.experimental_hooks.recheck("message.dispatch");
    attemptAllOverflow();
  }

  function occupiedSlots(running: RunningThreads, threadId: string) {
    const rows = new Map<
      string,
      {
        hostId: string | null;
        userId: string | null;
        checkoutKey: string | null;
      }
    >();

    const team =
      (api.experimental_team?.listMembers().length ?? 0) > 1
        ? api.experimental_team
        : undefined;

    const now = Date.now();

    for (const [id, reservation] of reservations) {
      if (reservation.expiresAt <= now && !movesInFlight.has(id))
        reservations.delete(id);
      else
        rows.set(id, {
          hostId: reservation.hostId,
          userId: team?.getThreadOwnerUserId(id) ?? null,
          checkoutKey: null,
        });
    }

    for (const [id, start] of starts) rows.set(id, start);

    for (const thread of running) {
      releaseStart(thread.id);
      reservations.delete(thread.id);
      rows.set(thread.id, {
        hostId: thread.hostId,
        userId: team?.getThreadOwnerUserId(thread.id) ?? null,
        checkoutKey: checkoutKeyByThreadId.get(thread.id) ?? null,
      });
    }

    rows.delete(threadId);

    return [...rows.values()];
  }

  async function hydrateCheckoutKeys(
    running: RunningThreads,
    hostId: string,
    excludeThreadId: string,
  ): Promise<void> {
    const missing = running.filter(
      (entry) =>
        entry.id !== excludeThreadId &&
        entry.hostId === hostId &&
        !checkoutKeyByThreadId.has(entry.id),
    );

    if (missing.length === 0) return;

    await Promise.all(
      missing.map(async (entry) => {
        hydratingCheckoutThreads.add(entry.id);

        try {
          const result = await api.sdk.threads.get({
            threadId: entry.id,
            include: "environment",
          });

          if (!hydratingCheckoutThreads.has(entry.id)) return;

          const environment =
            "environment" in result ? result.environment : null;

          checkoutKeyByThreadId.set(
            entry.id,
            resolveCheckoutKeyForEnvironment(entry.hostId, environment),
          );
        } catch {
          if (hydratingCheckoutThreads.has(entry.id)) {
            checkoutKeyByThreadId.set(entry.id, null);
          }
        } finally {
          hydratingCheckoutThreads.delete(entry.id);
        }
      }),
    );
  }

  function limitFor(hostId: string): number {
    return resolveHostLimit(
      configuration,
      hostId,
      capacities.get(hostId) ?? null,
    ).limit;
  }

  function capacityFor(hostId: string): HostCapacity {
    return resolveHostCapacity(
      limitFor(hostId),
      hostPressureByHostId.get(hostId) ?? null,
      loadFor(hostId),
    );
  }

  function placementProblem(
    hostId: string,
    projectId: string,
    intent: ExecutionIntent,
    moved: boolean,
  ): string | null {
    const health = healthByHostId.get(hostId);

    if (moved) {
      const problem = receiverProblem(hostId);

      if (problem) return problem;
    }

    const requirements = [
      ...(declaredNeeds(configuration.overflow, projectId) ?? []),
      ...intent.needs,
    ];

    const machine = facts.get(hostId);
    const tags = hostSetting(configuration.overflow, hostId).tags;

    const missing = requirements.find((need) =>
      need.kind === "tag"
        ? !tags.includes(need.tag)
        : !machine || !satisfiesNeed(need, machine, tags),
    );

    if (missing) return `requires ${formatNeed(missing)}`;

    if (
      (health?.status === "busy" || health?.status === "degraded") &&
      fresh(health.samples.at(-1)?.at, Date.now())
    )
      return health.reason ?? "high utilization";
    const pressure = hostPressureByHostId.get(hostId);

    if (pressure === "warning" || pressure === "critical")
      return "high memory pressure";

    return null;
  }

  async function detectProjectAnyOs(
    projectId: string,
    originHostId: string,
  ): Promise<boolean> {
    if (typeof api.sdk.hosts.pathsExist !== "function") return false;

    try {
      const projects = await api.sdk.projects.list();

      const project = projects.find((entry) => entry.id === projectId) as
        | {
            sources?: readonly {
              type?: string;
              hostId?: string;
              path?: string;
            }[];
          }
        | undefined;

      const source = Array.isArray(project?.sources)
        ? project.sources.find(
            (candidate) =>
              candidate.type === "local_path" &&
              candidate.hostId === originHostId &&
              typeof candidate.path === "string" &&
              candidate.path.length > 0,
          )
        : undefined;

      if (!source?.path) return false;
      const base = source.path.replace(/[\\/]+$/u, "");
      const sep = source.path.includes("\\") ? "\\" : "/";

      const paths = OS_LOCKING_SOURCE_MARKERS.map(
        (marker) => `${base}${sep}${marker}`,
      );

      const { existence } = await api.sdk.hosts.pathsExist({
        hostId: originHostId,
        paths,
      });

      return paths.every((path) => existence[path] === false);
    } catch {
      return false;
    }
  }

  type ComposerStart = Parameters<
    NonNullable<
      PluginHookHandler<"message.dispatch">["experimental_placeStart"]
    >
  >[0];

  async function attemptOverflow(
    threadId: string,
    start?: ComposerStart,
  ): Promise<void> {
    const policy = configuration;
    const { overflow } = policy;
    let route = waiting.get(threadId);

    if (start) {
      if (route || !overflow.enabled) return;

      if (overflow.origins === undefined) {
        if (homeMachineWord(start.text) !== null) return;
        route = { kind: "legacy" };
      } else {
        route = {
          kind: "movable",
          hostId: start.hostId,
          intent: executionIntent(start.text),
        };
      }
    }

    if (
      !route ||
      route.kind === "moved" ||
      route.kind === "pinned" ||
      !overflow.enabled ||
      starts.has(threadId) ||
      movesInFlight.has(threadId)
    )
      return;

    if (route.kind === "legacy") {
      if (
        overflow.origins !== undefined ||
        (moveAttempts.get(threadId) ?? 0) >= MAX_MOVES_PER_CHAT
      )
        return;
    } else if (
      route.intent.keepLocal ||
      (route.hostId && !activeOrigin(overflow, route.hostId))
    )
      return;

    if ((cooldownUntil.get(threadId) ?? 0) > Date.now()) return;

    const current = () =>
      (start
        ? !waiting.has(threadId) && start.isCurrent()
        : waiting.get(threadId) === route) &&
      configuration === policy &&
      !starts.has(threadId);

    const checkoutKey = start
      ? normalizeCheckoutKey(start.hostId, start.checkoutPath)
      : (waitingCheckoutKeys.get(threadId) ?? null);

    const intent = route.kind === "movable" ? route.intent : undefined;

    function checkOrigin(
      origin: string,
      projectId: string,
      occupied: ReturnType<typeof occupiedSlots>,
    ) {
      if (policy.globalLimit !== null && occupied.length >= policy.globalLimit)
        return null;

      const problem = intent
        ? placementProblem(origin, projectId, intent, false)
        : null;

      if (
        !problem &&
        admission(
          threadId,
          { id: origin, name: origin },
          occupied,
          false,
          checkoutKey,
        ).action === "proceed"
      )
        return null;

      if (problem) return { problem };

      const { limit, cause } = capacityFor(origin);

      const full =
        occupied.filter((row) => row.hostId === origin).length >= limit;

      return { problem: full && cause ? capacityReasons[cause] : null };
    }

    movesInFlight.add(threadId);

    try {
      if (start) {
        const [running] = await Promise.all([
          listCountedRunning(),
          ensureFreshHealth({ staleWhileRevalidate: true }),
        ]);

        if (checkoutKey !== null)
          await hydrateCheckoutKeys(running, start.hostId, threadId);

        if (
          !current() ||
          !checkOrigin(
            start.hostId,
            start.projectId,
            occupiedSlots(running, threadId),
          )
        )
          return;
      }

      const [listing, thread] = await Promise.all([
        api.sdk.threads.experimental_listStartMachines({ threadId }),
        api.sdk.threads.get({ threadId }),
      ]);

      if (!current()) return;
      const origin = listing.originHostId;

      if (start && start.hostId !== origin) return;

      if (origin === null) {
        waiting.delete(threadId);

        return;
      }

      if (
        route.kind === "movable" &&
        ((route.hostId !== null && route.hostId !== origin) ||
          !activeOrigin(overflow, origin))
      )
        return;

      let candidates = listing.machines.filter((machine) => machine.eligible);

      const preferSources =
        route.kind === "movable" &&
        candidates.length > 1 &&
        overflow.preferProjectSources?.includes(thread.projectId);

      const sourceHosts = preferSources
        ? api.sdk.projects
            .get({ projectId: thread.projectId })
            .then(
              (project) =>
                new Set(
                  project.sources
                    .filter(
                      (source) => source.type === "local_path" && source.path,
                    )
                    .map((source) => source.hostId),
                ),
            )
            .catch(() => undefined)
        : undefined;

      do {
        const [running, availableHosts, detectedAnyOs, projectSourceHosts] =
          await Promise.all([
            listCountedRunning(),
            api.sdk.hosts.list(),
            route.kind === "legacy" &&
            declaredNeeds(overflow, thread.projectId) === null
              ? detectProjectAnyOs(thread.projectId, origin)
              : false,
            sourceHosts,
            ensureFreshHealth(),
          ]);

        if (!current() || running.some((entry) => entry.id === threadId))
          return;
        const now = Date.now();
        const occupied = occupiedSlots(running, threadId);

        const originCheck = checkOrigin(origin, thread.projectId, occupied);

        if (!originCheck) return;
        const { problem } = originCheck;
        const hosts = new Map(availableHosts.map((host) => [host.id, host]));
        const originName = hosts.get(origin)?.name ?? origin;

        const free = (id: string) =>
          capacityFor(id).limit -
          occupied.filter((row) => row.hostId === id).length;

        const target = chooseOverflowTarget({
          originHostId: origin,
          projectId: thread.projectId,
          candidates,
          facts,
          overflow,
          freeSlots: (hostId) => {
            const host = hosts.get(hostId);

            if (
              !host ||
              host.status !== "connected" ||
              host.availability !== "available" ||
              host.executionEnabled !== true ||
              receiverProblem(hostId, now) !== null
            )
              return 0;

            return admission(threadId, host, occupied, false).action ===
              "proceed"
              ? free(hostId)
              : 0;
          },
          ...(intent
            ? {
                intent,
                spareCpu: (id: string) =>
                  100 -
                  (healthByHostId.get(id)?.samples.at(-1)?.cpuPercent ?? 100),
              }
            : {}),
          detectedAnyOs,
          projectSourceHosts,
        });

        if (target === null) {
          if (current()) {
            const attempts = noTargetAttempts.get(threadId) ?? 0;
            noTargetAttempts.set(threadId, attempts + 1);

            if (attempts >= 1) {
              const backoffMs = Math.min(
                NO_TARGET_BACKOFF_MAX_MS,
                MOVE_COOLDOWN_MS * 2 ** Math.min(attempts - 1, 1),
              );

              cooldownUntil.set(threadId, Date.now() + backoffMs);
            }
          }

          if (!reportedNoTarget.has(threadId)) {
            reportedNoTarget.add(threadId);

            const reasons = listing.machines
              .map(
                (machine) =>
                  `${machine.name}: ${machine.reason ?? "no free slot or a missing need"}`,
              )
              .join("; ");

            api.log.info(
              `No machine can take waiting thread ${threadId} yet. ${reasons || "No other machines."}`,
            );
          }

          return;
        }

        noTargetAttempts.delete(threadId);
        reservations.set(threadId, {
          hostId: target.hostId,
          expiresAt: now + RESERVATION_MS,
        });

        if (route.kind === "legacy")
          moveAttempts.set(threadId, (moveAttempts.get(threadId) ?? 0) + 1);

        const note = problem
          ? `Started on ${target.name} because ${originName} could not run this chat (${problem}).`
          : `Started on ${target.name} because ${originName} was full.`;

        const result = await api.sdk.threads.experimental_moveStart({
          threadId,
          hostId: target.hostId,
          expectedHostId: origin,
          note: note.slice(0, MAX_REASON_LENGTH),
        });

        if (result.kind === "moved") {
          if (current()) {
            cooldownUntil.delete(threadId);
            waiting.set(threadId, { kind: "moved" });
          }

          api.log.info(
            `Moved waiting thread ${threadId} from ${originName} to ${target.name}`,
          );
          api.realtime.publish(DISPATCH_READINESS_CHANGED_CHANNEL, {});

          return;
        }

        reservations.delete(threadId);

        if (current())
          cooldownUntil.set(
            threadId,
            Date.now() + (intent ? HEALTH_POLL_MS : MOVE_COOLDOWN_MS),
          );
        api.log.info(
          `Could not move waiting thread ${threadId} to ${target.name}: ${result.message}`,
        );

        if (result.code === "machine_changed" || result.code === "not_waiting")
          await api.experimental_hooks.recheck("message.dispatch");

        if (
          !current() ||
          (route.kind === "legacy" &&
            (moveAttempts.get(threadId) ?? 0) >= MAX_MOVES_PER_CHAT) ||
          ![
            "target_unavailable",
            "permission_ceiling",
            "agent_not_ready",
            "model_unavailable",
            "no_checkout",
            "placement_refused",
          ].includes(result.code)
        )
          return;

        candidates = candidates.filter(
          (machine) => machine.hostId !== target.hostId,
        );
      } while (candidates.length > 0);
    } catch (error) {
      reservations.delete(threadId);

      if (current())
        cooldownUntil.set(
          threadId,
          Date.now() +
            (route.kind === "legacy" ? MOVE_COOLDOWN_MS : HEALTH_POLL_MS),
        );
      api.log.warn(
        `Overflow check failed for thread ${threadId}: ${errorMessage(error)}`,
      );
    } finally {
      movesInFlight.delete(threadId);
    }
  }

  function attemptAllOverflow(): void {
    for (const id of waiting.keys()) void attemptOverflow(id);
  }

  function rememberWaiting(
    threadId: string,
    text: string,
    hostId: string | null,
  ) {
    const prior = waiting.get(threadId);

    if (prior?.kind === "moved" || prior?.kind === "pinned") return;

    if (configuration.overflow.origins !== undefined) {
      if (hostId === null && prior?.kind === "movable") return;
      const intent = executionIntent(text);

      if (
        prior?.kind !== "movable" ||
        prior.hostId !== hostId ||
        JSON.stringify(prior.intent) !== JSON.stringify(intent)
      )
        waiting.set(threadId, { kind: "movable", hostId, intent });

      return;
    }

    if (prior?.kind === "legacy" || heldHome.has(threadId)) return;
    const word = homeMachineWord(text);

    if (word !== null) {
      heldHome.set(threadId, word);
      api.log.info(
        `Keeping waiting thread ${threadId} on its machine: its first message mentions "${word}".`,
      );

      return;
    }

    waiting.set(threadId, { kind: "legacy" });
  }

  api.events.on("message.queued", async ({ entry }) => {
    const claimed = starts.get(entry.threadId)?.claimed;

    if (claimed?.id === entry.id && entry.updatedAt <= claimed.updatedAt)
      return;

    if (
      (entry.sendAt ?? 0) > Date.now() ||
      entry.waitingOn?.kind !== "plugin" ||
      entry.waitingOn.pluginId !== api.pluginId
    ) {
      const wasWaiting = fairWaiters.delete(entry.threadId);
      waiting.delete(entry.threadId);
      reservations.delete(entry.threadId);

      if (releaseStart(entry.threadId) || wasWaiting)
        await api.experimental_hooks.recheck("message.dispatch");

      return;
    }

    releaseStart(entry.threadId);

    if (!configuration.overflow.enabled) return;
    rememberWaiting(
      entry.threadId,
      entry.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n"),
      null,
    );
    void attemptOverflow(entry.threadId);
  });

  api.events.on("message.cancelled", ({ entry }) =>
    freeCapacity(entry.threadId),
  );

  api.events.on("message.dispatched", ({ entry }) => {
    fairWaiters.delete(entry.threadId);
    waiting.delete(entry.threadId);
  });

  api.events.on("thread.active", ({ thread }) => {
    forgetThread(thread.id);
  });

  for (const event of CAPACITY_FREED_EVENTS) {
    api.events.on(event, ({ thread }) => freeCapacity(thread.id));
  }

  try {
    api.events.on(
      "experimental_thread.maintenance",
      async ({ thread, phase }) => {
        if (phase === "started") {
          maintenanceThreadIds.add(thread.id);

          return;
        }

        await freeCapacity(thread.id);
      },
    );
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !error.message.startsWith(
        'unknown event "experimental_thread.maintenance"',
      )
    )
      throw error;

    api.log.info(
      "This Omnyo version has no maintenance events; automatic compactions are not tracked.",
    );
  }

  async function readDispatchReadiness(
    context: z.infer<typeof dispatchReadinessInputSchema>,
    dispatch: MessageDispatchHookContext | false,
  ): Promise<DispatchReadiness> {
    if (
      context.thread.status === "active" ||
      context.thread.status === "starting"
    ) {
      return { action: "proceed" };
    }

    const host = context.host;

    if (configuration.globalLimit === null && host === null) {
      return { action: "proceed" };
    }

    const placement = dispatch && dispatch.experimental_startPlacement;
    const moved = placement === "moved";

    if (
      host &&
      configuration.globalLimit !== 0 &&
      (moved ||
        (placement === "movable" &&
          activeOrigin(configuration.overflow, host.id)))
    )
      await ensureFreshHealth({ staleWhileRevalidate: true });

    const running = await listCountedRunning();
    const threadId = context.thread.id;

    const checkoutKey = resolveCheckoutKeyForDispatch(
      host?.id ?? null,
      dispatch,
    );

    if (checkoutKey !== null && host !== null) {
      await hydrateCheckoutKeys(running, host.id, threadId);
    }

    // INVARIANT: Count reservations and admit synchronously. An await here lets two starts take the same slot.
    const occupied = occupiedSlots(running, threadId);
    let canOverflow = false;

    if (
      dispatch &&
      host &&
      (configuration.globalLimit === null ||
        occupied.length < configuration.globalLimit)
    ) {
      const { overflow } = configuration;

      const movable =
        placement === "movable" && activeOrigin(overflow, host.id);

      if (moved || movable) {
        const intent = executionIntent(dispatch.input.text);
        canOverflow = movable && !intent.keepLocal;

        const problem = placementProblem(
          host.id,
          dispatch.project.id,
          intent,
          moved,
        );

        if (problem) {
          const next = canOverflow
            ? "Waiting for an eligible machine"
            : "Retrying automatically";

          return waitReason(
            `${host.name.trim() || host.id} · ${problem} · ${next}`,
          );
        }
      } else if (
        placement === "movable" &&
        overflow.enabled &&
        overflow.origins === undefined
      ) {
        canOverflow = homeMachineWord(dispatch.input.text) === null;
      }
    }

    return admission(
      threadId,
      host,
      occupied,
      dispatch && { canOverflow, entry: dispatch.queuedMessages[0] },
      checkoutKey,
    );
  }

  function admission(
    threadId: string,
    host: { id: string; name: string } | null,
    occupied: ReturnType<typeof occupiedSlots>,
    dispatch:
      | false
      | {
          canOverflow: boolean;
          entry:
            | MessageDispatchHookContext["queuedMessages"][number]
            | undefined;
        },
    checkoutKey: string | null = null,
  ): DispatchReadiness {
    const team = api.experimental_team;
    const members = team?.listMembers() ?? [];
    const hostId = host?.id ?? null;

    const userId =
      members.length > 1
        ? (team?.getThreadOwnerUserId(threadId) ?? null)
        : null;

    if (
      members.length > 1 &&
      !members.some((member) => member.userId === userId)
    )
      return { action: "wait", reason: "Thread owner unavailable" };

    function waiting(decision: DispatchReadiness): DispatchReadiness {
      if (dispatch && userId !== null)
        fairWaiters.set(threadId, { userId, hostId });

      return decision;
    }

    const globalLimit = configuration.globalLimit;

    if (globalLimit !== null && occupied.length >= globalLimit) {
      return waiting(
        waitDecision("all machines", occupied.length, {
          limit: globalLimit,
          cause: null,
        }),
      );
    }

    const canOverflow = dispatch && dispatch.canOverflow;
    const onHost = occupied.filter((entry) => entry.hostId === hostId);
    const capacity = host === null ? null : capacityFor(host.id);
    const hostLimit = capacity?.limit ?? null;

    if (host && capacity && onHost.length >= capacity.limit) {
      return waiting(
        waitDecision(
          host.name.trim() || host.id,
          onHost.length,
          capacity,
          canOverflow,
        ),
      );
    }

    const checkoutAvailability = isCheckoutSlotAvailable({
      occupied,
      checkoutKey,
      load: host === null ? null : loadFor(host.id),
    });

    if (!checkoutAvailability.allowed) {
      if (
        !canOverflow &&
        checkoutAvailability.limit < DEFAULT_CHECKOUT_CONCURRENCY_LIMIT
      ) {
        return waiting(
          waitReason(
            `High load on ${host?.name || "this machine"} · One turn at a time in this checkout`,
          ),
        );
      }

      return waiting(
        waitDecision(
          "this checkout",
          checkoutAvailability.used,
          { limit: checkoutAvailability.limit, cause: null },
          canOverflow,
        ),
      );
    }

    if (userId !== null) {
      const shareFull = (
        entries: typeof occupied,
        limit: number | null,
        actor: string,
      ) =>
        limit !== null &&
        entries.filter((entry) => entry.userId === actor).length >=
          Math.ceil(limit / members.length);

      if (
        shareFull(occupied, globalLimit, userId) ||
        shareFull(onHost, hostLimit, userId)
      ) {
        return waiting({
          action: "wait",
          reason: "Waiting for your share of concurrent runs",
        });
      }

      function hasAvailableShare(waiter: {
        userId: string;
        hostId: string | null;
      }) {
        if (globalLimit === null && waiter.hostId !== hostId) return false;

        if (shareFull(occupied, globalLimit, waiter.userId)) return false;

        if (waiter.hostId === null) return true;

        const peers = occupied.filter(
          (entry) => entry.hostId === waiter.hostId,
        );

        const peerLimit = capacityFor(waiter.hostId).limit;

        return (
          peers.length < peerLimit &&
          !shareFull(peers, peerLimit, waiter.userId)
        );
      }

      const previous = lastAdmission.get(userId) ?? 0;

      for (const waiter of fairWaiters.values()) {
        if (
          (lastAdmission.get(waiter.userId) ?? 0) < previous &&
          members.some((member) => member.userId === waiter.userId) &&
          hasAvailableShare(waiter)
        ) {
          return waiting({
            action: "wait",
            reason: "Another team member has the next available slot",
          });
        }
      }
    }

    if (dispatch) {
      fairWaiters.delete(threadId);
      reservations.delete(threadId);
      waitingCheckoutKeys.delete(threadId);

      if (checkoutKey !== null) {
        checkoutKeyByThreadId.set(threadId, checkoutKey);
      }

      const current = starts.get(threadId);
      const { entry } = dispatch;

      const claimed = entry
        ? { id: entry.id, updatedAt: entry.updatedAt }
        : null;

      if (
        current?.hostId !== hostId ||
        current?.checkoutKey !== checkoutKey ||
        current?.claimed?.id !== claimed?.id ||
        current?.claimed?.updatedAt !== claimed?.updatedAt
      ) {
        releaseStart(threadId);

        if (userId !== null) lastAdmission.set(userId, ++admissionOrder);

        const timer = setTimeout(() => {
          if (starts.get(threadId)?.timer !== timer) return;
          releaseStart(threadId);
          void api.experimental_hooks
            .recheck("message.dispatch")
            .catch((error: unknown) =>
              api.log.warn(
                `Unable to recheck dispatch after a start reservation expired: ${errorMessage(error)}`,
              ),
            );
        }, RESERVATION_MS);

        timer.unref();
        starts.set(threadId, { userId, hostId, checkoutKey, timer, claimed });
      }
    }

    return { action: "proceed" };
  }

  const dispatch: PluginHookHandler<"message.dispatch"> = async (context) => {
    if (
      context.attempt === "join-turn" ||
      (context.thread.status !== "pending" &&
        isStandaloneBuiltinCompactCommand(context.input.blocks))
    ) {
      return { action: "proceed" };
    }

    const decision = await readDispatchReadiness(context, context);
    const id = context.thread.id;

    if (decision.action === "proceed") {
      waiting.delete(id);
      waitingCheckoutKeys.delete(id);
    } else {
      const checkoutKey = resolveCheckoutKeyForDispatch(
        context.host?.id ?? null,
        context,
      );

      if (checkoutKey !== null) waitingCheckoutKeys.set(id, checkoutKey);
      else waitingCheckoutKeys.delete(id);
    }

    if (
      decision.action !== "proceed" &&
      (context.thread.status === "pending" ||
        context.experimental_startPlacement !== undefined)
    ) {
      if (context.experimental_startPlacement === "moved")
        waiting.set(id, { kind: "moved" });
      else if (
        context.experimental_startPlacement === "pinned" ||
        (configuration.overflow.origins !== undefined &&
          context.experimental_startPlacement !== "movable")
      ) {
        reservations.delete(id);
        releaseStart(id);
        waiting.set(id, { kind: "pinned" });
      } else if (configuration.overflow.enabled) {
        const returnedToOrigin =
          context.experimental_startPlacement === "movable" &&
          context.thread.status !== "pending" &&
          (waiting.get(id)?.kind === "moved" || reservations.has(id));

        if (returnedToOrigin) {
          waiting.delete(id);
          reservations.delete(id);
        }

        rememberWaiting(id, context.input.text, context.host?.id ?? null);
      }
    }

    return decision;
  };

  dispatch.experimental_placeStart = (start) =>
    attemptOverflow(start.threadId, start);
  api.experimental_hooks.on("message.dispatch", dispatch);
}
