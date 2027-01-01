import {
  reasoningEffortsForLevels,
  type AvailableModel,
  type PermissionMode,
  type PromptMode,
  type ThreadSessionOption,
} from "@omnyo/domain";
import { execPortableFile } from "@omnyo/process-utils";
import { checkAcpLaunch } from "../acp/antigravity-context.js";
import { z } from "zod";
import {
  antigravityUnsupportedVersionMessage,
  buildAntigravityModelCatalog,
  isAntigravityVersionSupported,
} from "../antigravity-catalog.js";
import {
  ACP_DEFAULT_MODEL_ID,
  type AcpBridgeNativeReasoning,
  type AcpBridgePermissionCli,
  type AcpBridgeReasoningCli,
} from "../bridge-protocol.js";
import type { AcpAgentCapabilities } from "../client/capabilities.js";
import { resolveAcpDialect, type AcpModelCatalogSettle } from "../dialect.js";
import type {
  AcpAgentCommandParam,
  AcpSessionParams,
} from "../session-params.js";
import { isJsonObject } from "../session/decode.js";
import { createAcpSessionModel } from "../session/session-model.js";
import { toThreadSessionOptionsState } from "../session/thread-state.js";
import {
  acpConfigStateResultSchema,
  acpSessionNewResultSchema,
  acpSessionNotificationParamsSchema,
  type AcpConfigOption,
  type AcpConfigStateResult,
} from "../wire.js";
import {
  createAcpAgentConnection,
  requestAcpInitialize,
  type AcpAgentConnection,
} from "./agent-connection.js";
import { buildBridgeChildEnv } from "@omnyo/provider-bridge-protocol/bridge-kit";
import {
  AcpModelListAuthRequiredError,
  authenticateAcpAgent,
  isAuthRequiredModelListError,
  isMissingExecutableError,
  withAcpSignInGuidance,
} from "./auth-recovery.js";
import {
  buildAgentModelCatalog,
  buildAcpNativeReasoningSupport,
  buildModelCatalogFromConfigOptions,
  buildModelCatalogFromSessionModels,
  findAcpFastConfigOption,
  findAcpModelConfigOption,
  findAcpThoughtLevelConfigOption,
  parseAgentModelLines,
  type AcpNativeModelSupport,
  type AgentModelCatalog,
} from "./model-catalog.js";
import { resolveHintReasoningValue } from "./native-config.js";

const MODEL_LIST_TIMEOUT_MS = 30_000;

const ACP_NATIVE_REASONING_DISCOVERY_TIMEOUT_MS = 5_000;

const ACP_DISCOVERY_SESSION_RESTORE_TIMEOUT_MS = 10_000;

const SESSION_MODEL_DISCOVERY_TTL_MS = 600_000;

function discoveryLaunchArgs(
  agentArgs: readonly string[],
  dialectId: string,
): string[] {
  if (
    dialectId === "antigravity" &&
    !agentArgs.some(
      (arg) =>
        arg === "--include-default-customizations" ||
        arg.startsWith("--include-default-customizations="),
    )
  ) {
    return [...agentArgs, "--include-default-customizations=false"];
  }

  return [...agentArgs];
}

export const ACP_DEFAULT_MODEL: AvailableModel = {
  id: ACP_DEFAULT_MODEL_ID,
  model: ACP_DEFAULT_MODEL_ID,
  displayName: "Agent default",
  description: "Model selection is managed by the connected ACP agent.",
  reasoningDiscovery: "unknown",
  supportedReasoningEfforts: [],
  supportedServiceTiers: [],
  defaultReasoningEffort: "medium",
  isDefault: true,
};

export interface SessionDiscoveredModelCatalog {
  models: AvailableModel[];
  selectedOnlyModels: AvailableModel[];
}

let cachedModelCatalog: { key: string; catalog: AgentModelCatalog } | null =
  null;

let cachedSessionDiscoveredModels: {
  key: string;
  catalog: SessionDiscoveredModelCatalog;
  fetchedAt: number;
} | null = null;

let cachedDeclaredSessionOptions: {
  key: string;
  options: ThreadSessionOption[];
  fetchedAt: number;
} | null = null;

let sessionModelDiscoveryQueue = Promise.resolve();

export function assertSupportedAcpAgentVersion(
  dialectId: string,
  capabilities: AcpAgentCapabilities,
): void {
  if (
    dialectId === "antigravity" &&
    capabilities.agentInfo?.version !== undefined &&
    !isAntigravityVersionSupported(capabilities.agentInfo.version)
  ) {
    throw new Error(
      antigravityUnsupportedVersionMessage(capabilities.agentInfo.version),
    );
  }
}

function reasoningSupportFromCli(
  reasoningCli:
    | Pick<AcpBridgeReasoningCli, "supportedLevels" | "defaultLevel">
    | undefined,
):
  | Pick<AvailableModel, "supportedReasoningEfforts" | "defaultReasoningEffort">
  | undefined {
  if (reasoningCli === undefined) {
    return undefined;
  }

  const supportedLevels = reasoningCli.supportedLevels;

  const defaultReasoningEffort =
    reasoningCli.defaultLevel !== undefined &&
    supportedLevels.includes(reasoningCli.defaultLevel)
      ? reasoningCli.defaultLevel
      : supportedLevels.includes("medium")
        ? "medium"
        : supportedLevels[0];

  return {
    supportedReasoningEfforts: reasoningEffortsForLevels(supportedLevels),
    defaultReasoningEffort,
  };
}

function applyReasoningCliToModel(
  model: AvailableModel,
  reasoningCli: AcpBridgeReasoningCli | undefined,
): AvailableModel {
  const reasoningSupport = reasoningSupportFromCli(reasoningCli);

  return reasoningSupport === undefined
    ? model
    : {
        ...model,
        ...reasoningSupport,
        reasoningDiscovery: "known",
      };
}

function modelHasNoAdvertisedReasoning(model: AvailableModel): boolean {
  return (
    model.reasoningDiscovery !== "known" &&
    model.supportedReasoningEfforts.length === 0
  );
}

function applyNativeReasoningHintToModel(
  model: AvailableModel,
  nativeReasoning: AcpBridgeNativeReasoning | undefined,
): AvailableModel {
  const reasoningSupport = reasoningSupportFromCli(nativeReasoning);

  return reasoningSupport === undefined || !modelHasNoAdvertisedReasoning(model)
    ? model
    : {
        ...model,
        ...reasoningSupport,
        reasoningDiscovery: "known",
      };
}

export function applyConfiguredReasoningToModel(
  model: AvailableModel,
  args: {
    reasoningCli: AcpBridgeReasoningCli | undefined;
    nativeReasoning: AcpBridgeNativeReasoning | undefined;
  },
): AvailableModel {
  return args.reasoningCli !== undefined
    ? applyReasoningCliToModel(model, args.reasoningCli)
    : applyNativeReasoningHintToModel(model, args.nativeReasoning);
}

export function applyConfiguredReasoningToModels(
  models: readonly AvailableModel[],
  args: {
    reasoningCli: AcpBridgeReasoningCli | undefined;
    nativeReasoning: AcpBridgeNativeReasoning | undefined;
  },
): AvailableModel[] {
  return models.map((model) => applyConfiguredReasoningToModel(model, args));
}

export function permissionCliArgsForMode(
  permissionCli: AcpBridgePermissionCli | undefined,
  permissionMode: PermissionMode,
  promptMode?: PromptMode | undefined,
): string[] {
  if (permissionCli === undefined || promptMode === "plan") {
    return [];
  }

  switch (permissionMode) {
    case "full":
      return permissionCli.full ?? [];
    case "accept-edits":
    case "auto":
      return permissionCli.workspaceWrite ?? [];
  }
}

export function applyPermissionCliArgs(
  agentArgs: readonly string[],
  permissionCli: AcpBridgePermissionCli | undefined,
  permissionMode: PermissionMode,
  promptMode?: PromptMode | undefined,
): string[] {
  const permissionArgs = permissionCliArgsForMode(
    permissionCli,
    permissionMode,
    promptMode,
  );

  if (permissionArgs.length === 0) {
    return [...agentArgs];
  }

  const insertAfterArgs = Math.min(
    permissionCli?.insertAfterArgs ?? 0,
    agentArgs.length,
  );

  return [
    ...agentArgs.slice(0, insertAfterArgs),
    ...permissionArgs,
    ...agentArgs.slice(insertAfterArgs),
  ];
}

export async function loadAgentModelCatalog(
  listCommand: AcpAgentCommandParam,
): Promise<AgentModelCatalog | null> {
  await checkAcpLaunch(listCommand.command);

  const stdout = await execPortableFile(listCommand.command, listCommand.args, {
    cwd: listCommand.cwd ?? process.cwd(),
    env: buildBridgeChildEnv({
      envVars: listCommand.envVars,
      blockProcessControl: true,
    }),
    maxBuffer: 1024 * 1024,
    timeout: MODEL_LIST_TIMEOUT_MS,
  }).then(
    ({ stdout }) => stdout,
    (error: unknown) => {
      if (isMissingExecutableError(error)) throw error;

      const output = z
        .object({ stdout: z.string(), stderr: z.string() })
        .safeParse(error);

      if (
        isAuthRequiredModelListError(
          error,
          output.success ? output.data.stdout : "",
          output.success ? output.data.stderr : "",
        )
      ) {
        throw new AcpModelListAuthRequiredError();
      }

      return null;
    },
  );

  const key = JSON.stringify(listCommand);

  if (stdout === null) {
    process.stderr.write(
      `acp bridge: model list command "${listCommand.command}" failed\n`,
    );

    return cachedModelCatalog?.key === key ? cachedModelCatalog.catalog : null;
  }

  const catalog = buildAgentModelCatalog(parseAgentModelLines(stdout));

  if (!catalog) {
    process.stderr.write(
      `acp bridge: model list command "${listCommand.command}" printed no models\n`,
    );

    return cachedModelCatalog?.key === key ? cachedModelCatalog.catalog : null;
  }

  cachedModelCatalog = { key, catalog };

  return catalog;
}

function declaredSessionOptionsKey(
  agent: AcpAgentCommandParam,
  parameterizedModelPicker: boolean,
  dialectId: string,
): string {
  return JSON.stringify({ agent, parameterizedModelPicker, dialectId });
}

function rememberDeclaredSessionOptions(
  key: string,
  sessionSetup: unknown,
  dialectId: string,
): void {
  const model = createAcpSessionModel({ generation: 1 });

  if (isJsonObject(sessionSetup)) {
    model.applySessionSetup(sessionSetup);
  }

  cachedDeclaredSessionOptions = {
    key,
    options: toThreadSessionOptionsState(model.snapshot().configOptions, {
      excludeMode: dialectId === "antigravity",
    }).options,
    fetchedAt: Date.now(),
  };
}

function freshDeclaredSessionOptions(
  key: string,
): ThreadSessionOption[] | null {
  return cachedDeclaredSessionOptions?.key === key &&
    Date.now() - cachedDeclaredSessionOptions.fetchedAt <
      SESSION_MODEL_DISCOVERY_TTL_MS
    ? cachedDeclaredSessionOptions.options
    : null;
}

function settleDeclaredSessionOptions(key: string): ThreadSessionOption[] {
  const discovered = freshDeclaredSessionOptions(key);

  if (discovered !== null) {
    return discovered;
  }

  cachedDeclaredSessionOptions = { key, options: [], fetchedAt: Date.now() };

  return [];
}

export async function loadDeclaredSessionOptions(
  agent: AcpAgentCommandParam,
  parameterizedModelPicker: boolean,
  dialectId: string | undefined,
): Promise<ThreadSessionOption[]> {
  const effectiveDialectId = resolveAcpDialect({
    dialectId,
    command: agent.command,
  }).id;

  const key = declaredSessionOptionsKey(
    agent,
    parameterizedModelPicker,
    effectiveDialectId,
  );

  const cached = freshDeclaredSessionOptions(key);

  if (cached !== null) {
    return cached;
  }

  const childEnv = buildBridgeChildEnv({
    envVars: agent.envVars,
    blockProcessControl: true,
  });

  const connection = createAcpAgentConnection({
    command: agent.command,
    args: discoveryLaunchArgs(agent.args, effectiveDialectId),
    cwd: agent.cwd ?? process.cwd(),
    env: childEnv,
    recordThreadId: null,
    onResponse: (method, result) => {
      if (method === "session/new") {
        rememberDeclaredSessionOptions(key, result, effectiveDialectId);
      }
    },
    onNotification: () => {},
    onRequest: (_method, _params, responder) => {
      responder.error(-32601, "ACP option discovery does not support requests");
    },
    onExit: () => {},
  });

  let timeout: ReturnType<typeof setTimeout> | undefined;

  const timeoutReached = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      connection.kill();
      reject(
        new Error(
          `ACP option discovery timed out after ${MODEL_LIST_TIMEOUT_MS}ms`,
        ),
      );
    }, MODEL_LIST_TIMEOUT_MS);
  });

  try {
    await Promise.race([
      (async () => {
        const capabilities = await requestAcpInitialize(connection, {
          parameterizedModelPicker,
          fsAccess: false,
        });

        assertSupportedAcpAgentVersion(effectiveDialectId, capabilities);
        await authenticateAcpAgent({
          dialectId: effectiveDialectId,
          connection,
          env: childEnv,
          capabilities,
        });
        await connection.request({
          method: "session/new",
          params: { cwd: agent.cwd ?? process.cwd(), mcpServers: [] },
          resultSchema: z.unknown(),
        });
      })(),
      timeoutReached,
    ]);
  } catch (error) {
    process.stderr.write(
      `acp bridge: ACP option discovery for "${agent.command}" failed: ${
        error instanceof Error ? error.message : String(error)
      }\n`,
    );
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }

    await connection.kill();
  }

  return settleDeclaredSessionOptions(key);
}

export async function loadSessionDiscoveredModels(
  agent: AcpAgentCommandParam,
  parameterizedModelPicker: boolean,
  selectedModel: string | undefined,
  dialectId: string | undefined,
): Promise<SessionDiscoveredModelCatalog | null> {
  const discovery = sessionModelDiscoveryQueue.then(() =>
    loadSessionDiscoveredModelsSerial(
      agent,
      parameterizedModelPicker,
      selectedModel,
      dialectId,
    ),
  );

  sessionModelDiscoveryQueue = discovery.then(
    () => {},
    () => {},
  );

  return await discovery;
}

interface DiscoveryConfigUpdates {
  record(method: string, params: unknown): void;
  latest(sessionId: string): readonly AcpConfigOption[] | undefined;
  settle(sessionId: string, settle: AcpModelCatalogSettle): Promise<void>;
}

function watchDiscoveryConfigUpdates(): DiscoveryConfigUpdates {
  const latestBySession = new Map<
    string,
    { configOptions: readonly AcpConfigOption[]; receivedAt: number }
  >();

  return {
    record(method, params) {
      if (method !== "session/update") {
        return;
      }

      const notification = acpSessionNotificationParamsSchema.safeParse(params);

      if (
        !notification.success ||
        notification.data.update.sessionUpdate !== "config_option_update"
      ) {
        return;
      }

      const state = acpConfigStateResultSchema.safeParse(
        notification.data.update,
      );

      if (state.success && state.data.configOptions) {
        latestBySession.set(notification.data.sessionId, {
          configOptions: state.data.configOptions,
          receivedAt: Date.now(),
        });
      }
    },
    latest(sessionId) {
      return latestBySession.get(sessionId)?.configOptions;
    },
    async settle(sessionId, { quietMs, maxMs }) {
      const startedAt = Date.now();
      const deadline = startedAt + maxMs;

      for (;;) {
        const lastUpdateAt = Math.max(
          startedAt,
          latestBySession.get(sessionId)?.receivedAt ?? startedAt,
        );

        const wakeAt = Math.min(deadline, lastUpdateAt + quietMs);
        const remainingMs = wakeAt - Date.now();

        if (remainingMs <= 0) {
          return;
        }

        await new Promise((resolve) => setTimeout(resolve, remainingMs));
      }
    },
  };
}

async function loadSessionDiscoveredModelsSerial(
  agent: AcpAgentCommandParam,
  parameterizedModelPicker: boolean,
  selectedModel: string | undefined,
  dialectId: string | undefined,
): Promise<SessionDiscoveredModelCatalog | null> {
  const dialect = resolveAcpDialect({
    dialectId,
    command: agent.command,
  });

  const effectiveDialectId = dialect.id;

  const key = JSON.stringify({
    agent,
    parameterizedModelPicker,
    dialectId: effectiveDialectId,
  });

  if (
    (selectedModel === undefined || effectiveDialectId === "antigravity") &&
    cachedSessionDiscoveredModels?.key === key &&
    Date.now() - cachedSessionDiscoveredModels.fetchedAt <
      SESSION_MODEL_DISCOVERY_TTL_MS
  ) {
    return cachedSessionDiscoveredModels.catalog;
  }

  const configUpdates = watchDiscoveryConfigUpdates();

  const childEnv = buildBridgeChildEnv({
    envVars: agent.envVars,
    blockProcessControl: true,
  });

  const connection = createAcpAgentConnection({
    command: agent.command,
    args: discoveryLaunchArgs(agent.args, effectiveDialectId),
    cwd: agent.cwd ?? process.cwd(),
    env: childEnv,
    recordThreadId: null,
    onResponse: (method, result) => {
      if (method === "session/new") {
        rememberDeclaredSessionOptions(
          declaredSessionOptionsKey(
            agent,
            parameterizedModelPicker,
            effectiveDialectId,
          ),
          result,
          effectiveDialectId,
        );
      }
    },
    onNotification: (method, params) => configUpdates.record(method, params),
    onRequest: (_method, _params, responder) => {
      responder.error(-32601, "ACP model discovery does not support requests");
    },
    onExit: () => {},
  });

  let timeout: ReturnType<typeof setTimeout> | undefined;

  const timeoutReached = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      connection.kill();
      reject(
        new Error(
          `The agent did not answer within ${MODEL_LIST_TIMEOUT_MS / 1000} seconds while Omnyo asked it for its models`,
        ),
      );
    }, MODEL_LIST_TIMEOUT_MS);
  });

  let discoveredCapabilities: AcpAgentCapabilities | null = null;

  try {
    const newSession = await Promise.race([
      (async () => {
        const capabilities = await requestAcpInitialize(connection, {
          parameterizedModelPicker,
          fsAccess: false,
        });

        discoveredCapabilities = capabilities;
        assertSupportedAcpAgentVersion(effectiveDialectId, capabilities);
        await authenticateAcpAgent({
          dialectId: effectiveDialectId,
          connection,
          env: childEnv,
          capabilities,
        });

        return await connection.request({
          method: "session/new",
          params: { cwd: agent.cwd ?? process.cwd(), mcpServers: [] },
          resultSchema: acpSessionNewResultSchema,
        });
      })(),
      timeoutReached,
    ]);

    if (timeout !== undefined) {
      clearTimeout(timeout);
      timeout = undefined;
    }

    if (dialect.modelCatalogSettle !== undefined) {
      await configUpdates.settle(
        newSession.sessionId,
        dialect.modelCatalogSettle,
      );
    }

    const configOptions =
      configUpdates.latest(newSession.sessionId) ?? newSession.configOptions;

    const modelOption = findAcpModelConfigOption(configOptions);

    if (effectiveDialectId === "antigravity") {
      const builtAntigravity = buildAntigravityModelCatalog({
        configOptions,
        sessionModels: newSession.models,
      });

      if (builtAntigravity) {
        const catalog: SessionDiscoveredModelCatalog = {
          models: builtAntigravity.models,
          selectedOnlyModels: builtAntigravity.selectedOnlyModels,
        };

        cachedSessionDiscoveredModels = {
          key,
          catalog,
          fetchedAt: Date.now(),
        };

        return catalog;
      }
    }

    const configOptionModels = buildModelCatalogFromConfigOptions(modelOption);
    const sessionModels = buildModelCatalogFromSessionModels(newSession.models);

    if (configOptionModels.length === 0 && sessionModels.length === 0) {
      return null;
    }

    if (configOptionModels.length === 0) {
      const catalog: SessionDiscoveredModelCatalog = {
        models: sessionModels,
        selectedOnlyModels: [],
      };

      if (selectedModel === undefined) {
        cachedSessionDiscoveredModels = {
          key,
          catalog,
          fetchedAt: Date.now(),
        };
      }

      return catalog;
    }

    const reasoningByModel = await discoverAcpNativeModelSupport({
      connection,
      sessionId: newSession.sessionId,
      modelOption,
      configOptions,
      selectedModel,
    });

    const models = buildModelCatalogFromConfigOptions(
      modelOption,
      reasoningByModel,
    );

    const catalog: SessionDiscoveredModelCatalog = {
      models,
      selectedOnlyModels: [],
    };

    if (selectedModel === undefined) {
      cachedSessionDiscoveredModels = {
        key,
        catalog,
        fetchedAt: Date.now(),
      };
    }

    return catalog;
  } catch (error) {
    process.stderr.write(
      `acp bridge: ACP-native model discovery for "${agent.command}" failed: ${
        error instanceof Error ? error.message : String(error)
      }\n`,
    );
    throw withAcpSignInGuidance(error, {
      command: agent.command,
      args: agent.args,
      capabilities: discoveredCapabilities,
    });
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }

    await connection.kill();
    settleDeclaredSessionOptions(
      declaredSessionOptionsKey(
        agent,
        parameterizedModelPicker,
        effectiveDialectId,
      ),
    );
  }
}

function acpNativeModelSupport(
  configOptions: readonly AcpConfigOption[] | undefined,
): AcpNativeModelSupport {
  return {
    ...buildAcpNativeReasoningSupport(
      findAcpThoughtLevelConfigOption(configOptions),
    ),
    supportedServiceTiers: findAcpFastConfigOption(
      configOptions,
    )?.options?.some((option) => option.value === "true")
      ? [{ id: "fast" }]
      : [],
  };
}

async function discoverAcpNativeModelSupport(args: {
  connection: AcpAgentConnection;
  sessionId: string;
  modelOption: AcpConfigOption | undefined;
  configOptions: readonly AcpConfigOption[] | undefined;
  selectedModel: string | undefined;
}): Promise<ReadonlyMap<string, AcpNativeModelSupport>> {
  const modelOption = args.modelOption;

  const modelValues = new Set(
    (modelOption?.options ?? []).map((model) => model.value),
  );

  const supportByModel = new Map<string, AcpNativeModelSupport>();

  if (modelOption === undefined || modelValues.size === 0) {
    return supportByModel;
  }

  const currentValue = modelOption.currentValue;

  if (currentValue !== undefined && modelValues.has(currentValue)) {
    supportByModel.set(currentValue, acpNativeModelSupport(args.configOptions));
  }

  const selectedModel = args.selectedModel;

  if (
    currentValue === undefined ||
    !modelValues.has(currentValue) ||
    selectedModel === undefined ||
    selectedModel === currentValue ||
    !modelValues.has(selectedModel)
  ) {
    return supportByModel;
  }

  const deadline = Date.now() + ACP_NATIVE_REASONING_DISCOVERY_TIMEOUT_MS;
  let probeError: unknown = null;

  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const configState: AcpConfigStateResult = await args.connection.request({
        method: "session/set_config_option",
        params: {
          sessionId: args.sessionId,
          configId: modelOption.id,
          value: selectedModel,
        },
        resultSchema: acpConfigStateResultSchema,
        timeoutMs: Math.max(1, deadline - Date.now()),
      });

      if (
        findAcpModelConfigOption(configState.configOptions)?.currentValue ===
        selectedModel
      ) {
        supportByModel.set(
          selectedModel,
          acpNativeModelSupport(configState.configOptions),
        );
        break;
      }
    }
  } catch (error) {
    probeError = error;
  }

  await restoreAcpDiscoverySessionConfig({
    connection: args.connection,
    sessionId: args.sessionId,
    modelOption,
    configOptions: args.configOptions,
  });

  if (probeError !== null) {
    throw new Error(
      `ACP-native reasoning discovery for model "${selectedModel}" failed: ${
        probeError instanceof Error ? probeError.message : String(probeError)
      }`,
      { cause: probeError },
    );
  }

  return supportByModel;
}

async function restoreAcpDiscoverySessionConfig(args: {
  connection: AcpAgentConnection;
  sessionId: string;
  modelOption: AcpConfigOption;
  configOptions: readonly AcpConfigOption[] | undefined;
}): Promise<void> {
  const deadline = Date.now() + ACP_DISCOVERY_SESSION_RESTORE_TIMEOUT_MS;

  const setOption = (configId: string, value: string) =>
    args.connection.request({
      method: "session/set_config_option",
      params: { sessionId: args.sessionId, configId, value },
      resultSchema: acpConfigStateResultSchema,
      timeoutMs: Math.max(1, deadline - Date.now()),
    });

  const startingModel = args.modelOption.currentValue;

  if (startingModel === undefined) {
    return;
  }

  const restored = await setOption(args.modelOption.id, startingModel);

  if (
    findAcpModelConfigOption(restored.configOptions)?.currentValue !==
    startingModel
  ) {
    throw new Error(
      "The ACP agent did not confirm restoring its model after discovery.",
    );
  }

  const failures: unknown[] = [];

  for (const option of args.configOptions ?? []) {
    const startingValue = option.currentValue;

    const restoredValue = restored.configOptions?.find(
      (candidate) => candidate.id === option.id,
    )?.currentValue;

    if (
      option.id !== args.modelOption.id &&
      startingValue !== undefined &&
      restoredValue !== startingValue
    ) {
      if (Date.now() >= deadline) {
        failures.push(
          new Error("The ACP discovery settings restore timed out."),
        );
        break;
      }

      try {
        const updated = await setOption(option.id, startingValue);

        if (
          updated.configOptions?.find((candidate) => candidate.id === option.id)
            ?.currentValue !== startingValue
        ) {
          throw new Error(
            `The ACP agent did not confirm restoring ${option.id} after discovery.`,
          );
        }
      } catch (error) {
        failures.push(error);
      }
    }
  }

  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      "The ACP agent could not restore its settings after discovery.",
    );
  }
}

export async function resolveAgentLaunchArgs(
  params: AcpSessionParams,
): Promise<{ args: string[]; warning: string | undefined }> {
  const selection = params.modelSelection;

  const agentArgs = applyPermissionCliArgs(
    params.agent.args,
    params.permissionCli,
    params.permissionMode,
    params.promptMode,
  );

  const prefixArgs: string[] = [];
  let warning: string | undefined;

  if (selection && "selectFlag" in selection) {
    let resolved: string | undefined;

    const variantReasoningLevel =
      params.reasoningCli === undefined ? selection.reasoningLevel : undefined;

    if (
      variantReasoningLevel !== undefined ||
      selection.serviceTier === "fast"
    ) {
      const key = JSON.stringify(selection.listCommand);

      const catalog =
        cachedModelCatalog?.key === key
          ? cachedModelCatalog.catalog
          : await loadAgentModelCatalog(selection.listCommand);

      resolved = catalog?.resolveVariant({
        model: selection.model,
        reasoningLevel: variantReasoningLevel,
        serviceTier: selection.serviceTier,
      });

      if (resolved === undefined && variantReasoningLevel !== undefined) {
        warning = `Model "${selection.model}" has no ${variantReasoningLevel} reasoning variant; launching it at its default effort.`;
      }
    }

    prefixArgs.push(selection.selectFlag, resolved ?? selection.model);
  }

  if (
    params.reasoningCli !== undefined &&
    params.launchReasoningLevel !== undefined
  ) {
    const reasoningValue = resolveHintReasoningValue({
      hint: params.reasoningCli,
      reasoningLevel: params.launchReasoningLevel,
    });

    if (reasoningValue !== undefined) {
      prefixArgs.push(params.reasoningCli.flag, reasoningValue);
    } else if (warning === undefined) {
      warning = `Reasoning level "${params.launchReasoningLevel}" is not supported by this ACP agent's launch flag; launching it at its default effort.`;
    }
  }

  return {
    args: [...prefixArgs, ...agentArgs],
    warning,
  };
}
