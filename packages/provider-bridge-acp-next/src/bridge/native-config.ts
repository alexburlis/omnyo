import type { PermissionMode, PromptMode, ReasoningLevel } from "@omnyo/domain";
import { z } from "zod";
import {
  antigravityExecutionModeForPolicy,
  resolveAntigravityNativeModelId,
} from "../antigravity-catalog.js";
import type {
  AcpBridgeNativeReasoning,
  AcpBridgeReasoningCli,
} from "../bridge-protocol.js";
import { ACP_WARNING_METHOD } from "../bridge-protocol.js";
import { ACP_RESOURCE_NOT_FOUND_CODE } from "../client/acp-client.js";
import type { AcpDialect } from "../dialect.js";
import type { AcpSessionParams } from "../session-params.js";
import type { AcpSessionModel } from "../session/session-model.js";
import type { AcpSessionEvent } from "../session/session-types.js";
import {
  acpConfigStateResultSchema,
  type AcpConfigOption,
  type AcpConfigStateResult,
  type AcpSessionModels,
} from "../wire.js";
import {
  AcpAgentResponseError,
  type AcpAgentConnection,
} from "./agent-connection.js";
import {
  acpNativeReasoningLevelToValue,
  findAcpFastConfigOption,
  findAcpModelConfigOption,
  findAcpThoughtLevelConfigOption,
} from "./model-catalog.js";

export const ACP_SESSION_CONFIG_TIMEOUT_MS = 60_000;

const ACP_LOST_SESSION_MESSAGE =
  /\bsession\b(?:\s+\S+)?\s+not found|\bsession lock unavailable\b/i;

export interface AcpNativeConfigState {
  configOptions: readonly AcpConfigOption[] | undefined;
  models: AcpSessionModels | undefined;
}

export type AcpSessionRebuildCause =
  | "cancel-error"
  | "lost-session"
  | "antigravity-not-found"
  | "individual-quota";

export interface AcpNativeConfigSession {
  appThreadId: string;
  connection: AcpAgentConnection;
  dialect: AcpDialect;
  model: AcpSessionModel;
  nativeConfig: AcpNativeConfigState;
  rebuildBeforeNextPrompt: AcpSessionRebuildCause | null;
}

export function isLostSessionError(error: unknown): boolean {
  return (
    error instanceof AcpAgentResponseError &&
    (error.code === ACP_RESOURCE_NOT_FOUND_CODE ||
      ACP_LOST_SESSION_MESSAGE.test(error.message))
  );
}

export function scheduleRebuildIfSessionLost(
  session: AcpNativeConfigSession,
  error: unknown,
): void {
  if (isLostSessionError(error)) {
    session.rebuildBeforeNextPrompt ??= "lost-session";
  }
}

export function resolveHintReasoningValue(args: {
  hint: Pick<AcpBridgeReasoningCli, "supportedLevels" | "levelValues">;
  reasoningLevel: ReasoningLevel;
}): string | undefined {
  const override = args.hint.levelValues?.[args.reasoningLevel];

  if (override !== undefined) {
    return override;
  }

  return args.hint.supportedLevels.includes(args.reasoningLevel)
    ? args.reasoningLevel
    : undefined;
}

function nativeReasoningToThoughtLevelOption(
  nativeReasoning: AcpBridgeNativeReasoning | undefined,
): AcpConfigOption | undefined {
  if (nativeReasoning === undefined) {
    return undefined;
  }

  const options = nativeReasoning.supportedLevels.flatMap((level) => {
    const value = resolveHintReasoningValue({
      hint: nativeReasoning,
      reasoningLevel: level,
    });

    return value === undefined ? [] : [{ value, name: value }];
  });

  const currentValue =
    nativeReasoning.defaultLevel === undefined
      ? undefined
      : resolveHintReasoningValue({
          hint: nativeReasoning,
          reasoningLevel: nativeReasoning.defaultLevel,
        });

  return {
    id: nativeReasoning.configId,
    category: "thought_level",
    type: "select",
    ...(currentValue !== undefined ? { currentValue } : {}),
    options,
  };
}

function withAcpConfigValue(
  configOptions: readonly AcpConfigOption[] | undefined,
  configId: string | undefined,
  value: string,
): readonly AcpConfigOption[] | undefined {
  return configOptions?.map((option) =>
    option.id === configId ? { ...option, currentValue: value } : option,
  );
}

function recordAcpConfigValue(
  session: AcpNativeConfigSession,
  configState: AcpConfigStateResult | null,
  configId: string,
  value: string,
): void {
  session.nativeConfig = {
    ...session.nativeConfig,
    configOptions:
      configState?.configOptions ??
      withAcpConfigValue(session.nativeConfig.configOptions, configId, value),
  };
}

export function acpNativeModelDrifted(
  nativeConfig: AcpNativeConfigState,
  modelSelection: AcpSessionParams["modelSelection"],
): boolean {
  if (!modelSelection || !("modelId" in modelSelection)) {
    return false;
  }

  const currentModelId =
    findAcpModelConfigOption(nativeConfig.configOptions)?.currentValue ??
    nativeConfig.models?.currentModelId;

  return (
    currentModelId !== undefined && currentModelId !== modelSelection.modelId
  );
}

function findAcpModeConfigOption(session: AcpNativeConfigSession):
  | {
      id: string;
      setMethod: "session/set_config_option" | "session/set_mode";
      currentValue: string;
      values: string[];
    }
  | undefined {
  const decoded = session.model
    .snapshot()
    .configOptions.find(
      (option) =>
        option.type === "select" &&
        (option.category === "mode" || option.id === "mode"),
    );

  if (decoded?.type === "select") {
    return {
      id: decoded.id,
      setMethod:
        decoded.setMethod === "session/set_mode"
          ? "session/set_mode"
          : "session/set_config_option",
      currentValue: decoded.currentValue,
      values: decoded.values.map((entry) => entry.value),
    };
  }

  const raw = session.nativeConfig.configOptions?.find(
    (option) =>
      option.type === "select" &&
      (option.category === "mode" || option.id === "mode"),
  );

  if (!raw || typeof raw.currentValue !== "string") {
    return undefined;
  }

  return {
    id: raw.id,
    setMethod: "session/set_config_option",
    currentValue: raw.currentValue,
    values: (raw.options ?? []).map((entry) => entry.value),
  };
}

export function antigravityNativeModeDrifted(
  session: AcpNativeConfigSession,
  policy: {
    permissionMode: PermissionMode;
    promptMode?: PromptMode | undefined;
  },
): boolean {
  if (session.dialect.id !== "antigravity") {
    return false;
  }

  const modeOption = findAcpModeConfigOption(session);

  if (!modeOption) {
    return false;
  }

  const target = antigravityExecutionModeForPolicy(policy);

  return (
    modeOption.currentValue !== target && modeOption.values.includes(target)
  );
}

export async function syncAntigravityNativeMode<
  TSession extends AcpNativeConfigSession,
>(args: {
  session: TSession;
  sessionId: string;
  permissionMode: PermissionMode;
  promptMode?: PromptMode | undefined;
  emitForSession: (
    session: TSession,
    method: string,
    params: Record<string, unknown>,
  ) => void;
  publishSessionStateEvents: (
    session: TSession,
    events: readonly AcpSessionEvent[],
  ) => void;
}): Promise<void> {
  const { session } = args;

  if (session.dialect.id !== "antigravity") {
    return;
  }

  const modeOption = findAcpModeConfigOption(session);

  if (!modeOption) {
    return;
  }

  const target = antigravityExecutionModeForPolicy({
    permissionMode: args.permissionMode,
    promptMode: args.promptMode,
  });

  if (
    modeOption.currentValue === target ||
    !modeOption.values.includes(target)
  ) {
    return;
  }

  let configState: AcpConfigStateResult | null = null;

  try {
    if (modeOption.setMethod === "session/set_mode") {
      await session.connection.request({
        method: "session/set_mode",
        params: { sessionId: args.sessionId, modeId: target },
        resultSchema: z.unknown(),
        timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
      });
    } else {
      configState = await session.connection.request({
        method: "session/set_config_option",
        params: {
          sessionId: args.sessionId,
          configId: modeOption.id,
          value: target,
        },
        resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
        timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
      });
    }
  } catch (error) {
    if (isLostSessionError(error)) {
      scheduleRebuildIfSessionLost(session, error);
      throw error;
    }

    args.emitForSession(session, ACP_WARNING_METHOD, {
      threadId: session.appThreadId,
      summary: "Antigravity did not apply permission mode",
      details: error instanceof Error ? error.message : String(error),
    });

    return;
  }

  recordAcpConfigValue(session, configState, modeOption.id, target);

  if (!configState?.configOptions) {
    args.publishSessionStateEvents(
      session,
      session.model.applyConfigOptionValue(modeOption.id, target),
    );
  }
}

async function selectAcpNativeReasoning(args: {
  session: AcpNativeConfigSession;
  sessionId: string;
  modelSelection: Extract<
    AcpSessionParams["modelSelection"],
    { modelId: string }
  >;
  nativeReasoning: AcpBridgeNativeReasoning | undefined;
}): Promise<void> {
  const reasoningLevel = args.modelSelection.reasoningLevel;

  if (reasoningLevel === undefined) {
    return;
  }

  const hasAdvertisedConfigOptions =
    (args.session.nativeConfig.configOptions?.length ?? 0) > 0;

  const thoughtLevelOption =
    findAcpThoughtLevelConfigOption(args.session.nativeConfig.configOptions) ??
    (args.session.dialect.id === "antigravity" && hasAdvertisedConfigOptions
      ? undefined
      : nativeReasoningToThoughtLevelOption(args.nativeReasoning));

  if (!thoughtLevelOption) {
    return;
  }

  const value = acpNativeReasoningLevelToValue(
    reasoningLevel,
    thoughtLevelOption,
  );

  if (value === undefined || thoughtLevelOption.currentValue === value) {
    return;
  }

  let configState: AcpConfigStateResult | null;

  try {
    configState = await args.session.connection.request({
      method: "session/set_config_option",
      params: {
        sessionId: args.sessionId,
        configId: thoughtLevelOption.id,
        value,
      },
      resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
      timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
    });
  } catch (error) {
    if (isLostSessionError(error)) throw error;

    return;
  }

  recordAcpConfigValue(args.session, configState, thoughtLevelOption.id, value);
}

async function selectAcpNativeServiceTier(args: {
  session: AcpNativeConfigSession;
  sessionId: string;
  modelSelection: Extract<
    AcpSessionParams["modelSelection"],
    { modelId: string }
  >;
}): Promise<void> {
  const serviceTier = args.modelSelection.serviceTier;

  if (serviceTier === undefined) {
    return;
  }

  const fastOption = findAcpFastConfigOption(
    args.session.nativeConfig.configOptions,
  );

  const value = serviceTier === "fast" ? "true" : "false";

  if (
    !fastOption?.options?.some((option) => option.value === value) ||
    fastOption.currentValue === value
  ) {
    return;
  }

  const configState = await args.session.connection.request({
    method: "session/set_config_option",
    params: {
      sessionId: args.sessionId,
      configId: fastOption.id,
      value,
    },
    resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
    timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
  });

  recordAcpConfigValue(args.session, configState, fastOption.id, value);
}

export async function selectAcpNativeModel(args: {
  session: AcpNativeConfigSession;
  sessionId: string;
  modelSelection: AcpSessionParams["modelSelection"];
  nativeReasoning: AcpBridgeNativeReasoning | undefined;
}): Promise<void> {
  const selection = args.modelSelection;

  if (!selection || !("modelId" in selection)) {
    return;
  }

  const { session } = args;
  const { configOptions, models } = session.nativeConfig;
  const modelOption = findAcpModelConfigOption(configOptions);
  const availableSessionModels = models?.availableModels ?? [];

  const availableModelIds = [
    ...(modelOption?.options ?? []).map((entry) => entry.value),
    ...availableSessionModels.map((model) => model.modelId),
  ];

  const targetModelId =
    session.dialect.id === "antigravity"
      ? resolveAntigravityNativeModelId(selection.modelId, availableModelIds)
      : selection.modelId;

  const sessionModelsIncludeSelection = availableSessionModels.some(
    (model) => model.modelId === targetModelId,
  );

  const shouldSetModel =
    (modelOption && modelOption.currentValue !== targetModelId) ||
    (!modelOption &&
      sessionModelsIncludeSelection &&
      models?.currentModelId !== targetModelId);

  if (shouldSetModel) {
    let configState: AcpConfigStateResult | null = null;
    let setModel = true;

    if (modelOption) {
      try {
        configState = await session.connection.request({
          method: "session/set_config_option",
          params: {
            sessionId: args.sessionId,
            configId: modelOption.id,
            value: targetModelId,
          },
          resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
          timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
        });
        setModel = false;
      } catch (error) {
        if (isLostSessionError(error)) throw error;
        setModel = true;
      }
    }

    if (setModel) {
      configState = await session.connection.request({
        method: "session/set_model",
        params: { sessionId: args.sessionId, modelId: targetModelId },
        resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
        timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
      });
    }

    const current = session.nativeConfig;
    session.nativeConfig = {
      configOptions:
        configState?.configOptions ??
        withAcpConfigValue(
          current.configOptions,
          modelOption?.id,
          targetModelId,
        ),
      models:
        configState?.models ??
        (current.models && {
          ...current.models,
          currentModelId: targetModelId,
        }),
    };
  }

  await selectAcpNativeReasoning({
    session,
    sessionId: args.sessionId,
    modelSelection: selection,
    nativeReasoning: args.nativeReasoning,
  });
  await selectAcpNativeServiceTier({
    session,
    sessionId: args.sessionId,
    modelSelection: selection,
  });
}
