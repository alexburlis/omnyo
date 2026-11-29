import { join } from "node:path";
import { providerNativeSkillRootsSchema } from "@omnyo/domain";
import { z } from "zod";
import { omnyoStateAdmissionSchema } from "./omnyo-state-admission.js";

const BUNDLED_PROVIDER_IDS = [
  "codex",
  "claude-code",
  "pi",
  "acp-cursor",
] as const;

const APP_CONFIG_FILE_NAME = "config.json";

const APP_ENV_FILE_NAME = "env.json";

export type AppManagedConfigKey =
  | "OMNYO_APP_URL"
  | "OMNYO_APP_ALIAS_URLS"
  | "OMNYO_LOG_LEVEL";

export const APP_MANAGED_CONFIG_KEYS: AppManagedConfigKey[] = [
  "OMNYO_APP_URL",
  "OMNYO_APP_ALIAS_URLS",
  "OMNYO_LOG_LEVEL",
];

export const REMOVED_AI_SERVICE_CONFIG_KEYS: readonly string[] = [
  "BB_INFERENCE",
  "BB_INFERENCE_FALLBACK",
  "BB_TRANSCRIPTION",
];

export const REMOVED_AI_SERVICE_CONFIG_MESSAGE =
  "BB_INFERENCE, BB_INFERENCE_FALLBACK, and BB_TRANSCRIPTION were removed. Choose a service with `omnyo settings ai-services set <task> <choice>`. Run `omnyo settings ai-services show` to list services.";

export const PORTABLE_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;

const REMOVED_CUSTOM_ACP_AGENTS_CONFIG_KEY = "customAcpAgents";

const REMOVED_CUSTOM_ACP_AGENTS_MESSAGE =
  "customAcpAgents in config.json is no longer read. Declare the agents with `omnyo plugin config omnyo--provider-acp-next set customAgents '<json>'`.";

interface AppManagedConfigWarningLogger {
  warn(fields: Record<string, unknown>, message: string): void;
}

interface ParseAppManagedConfigOptions {
  logger?: AppManagedConfigWarningLogger;
}

const appManagedConfigValuesSchema = z
  .object({
    OMNYO_APP_URL: z.string().optional(),
    OMNYO_APP_ALIAS_URLS: z.string().optional(),
    OMNYO_LOG_LEVEL: z.string().optional(),
  })
  .strict();

const ACP_PROVIDER_ID_PATTERN = /^acp-[a-z0-9][a-z0-9-]*$/u;

const customModelProviderIdSchema = z.union([
  z.enum(BUNDLED_PROVIDER_IDS),
  z.string().regex(ACP_PROVIDER_ID_PATTERN),
]);

export const customProviderModelSchema = z
  .object({
    providerId: customModelProviderIdSchema,
    model: z.string().min(1),
    displayName: z.string().min(1).optional(),
  })
  .strict();

const appManagedEnvNameSchema = z.string().regex(PORTABLE_ENV_NAME_PATTERN);

const appManagedEnvConfigSchema = z.record(appManagedEnvNameSchema, z.string());

const appManagedConfigBoundarySchema = z
  .object({
    config: appManagedConfigValuesSchema.optional(),
    customModels: z.array(z.unknown()).optional(),
    sharedSkillRoots: providerNativeSkillRootsSchema.optional(),
    serverHeaders: z.record(z.string(), z.string()).optional(),
    machineCredential: z.string().min(1).optional(),
    connectMachineId: z.string().min(1).optional(),
    serverUrl: z.string().min(1).optional(),
    stateMigration: omnyoStateAdmissionSchema.optional(),
  })
  .strict();

export const appManagedEnvFileSchema = z
  .object({
    env: appManagedEnvConfigSchema.optional(),
  })
  .strict();

export type AppManagedConfigValues = z.infer<
  typeof appManagedConfigValuesSchema
>;

export type CustomProviderModel = z.infer<typeof customProviderModelSchema>;

export type AppManagedConfig = Omit<
  z.infer<typeof appManagedConfigBoundarySchema>,
  "customModels"
> & {
  customModels?: CustomProviderModel[];
};

export type AppManagedEnvConfig = z.infer<typeof appManagedEnvConfigSchema>;

export type AppManagedEnvFile = z.infer<typeof appManagedEnvFileSchema>;

function parseCustomModels(
  entries: readonly unknown[] | undefined,
  options: ParseAppManagedConfigOptions,
): CustomProviderModel[] | undefined {
  if (entries === undefined) {
    return undefined;
  }

  const customModels: CustomProviderModel[] = [];

  for (const [index, entry] of entries.entries()) {
    const result = customProviderModelSchema.safeParse(entry);

    if (!result.success) {
      options.logger?.warn(
        { error: result.error.message, index },
        "Ignoring invalid custom model config entry",
      );
      continue;
    }

    customModels.push(result.data);
  }

  return customModels;
}

function withoutRemovedAiServiceConfig(
  rawConfig: unknown,
  options: ParseAppManagedConfigOptions,
): unknown {
  if (typeof rawConfig !== "object" || rawConfig === null) return rawConfig;
  const values: unknown = Reflect.get(rawConfig, "config");

  if (typeof values !== "object" || values === null) return rawConfig;

  const removed = REMOVED_AI_SERVICE_CONFIG_KEYS.filter((key) =>
    Object.hasOwn(values, key),
  );

  if (removed.length === 0) return rawConfig;
  options.logger?.warn({ keys: removed }, REMOVED_AI_SERVICE_CONFIG_MESSAGE);

  return {
    ...rawConfig,
    config: Object.fromEntries(
      Object.entries(values).filter(([key]) => !removed.includes(key)),
    ),
  };
}

function withoutRemovedCustomAcpAgents(
  rawConfig: unknown,
  options: ParseAppManagedConfigOptions,
): unknown {
  if (
    typeof rawConfig !== "object" ||
    rawConfig === null ||
    !Object.hasOwn(rawConfig, REMOVED_CUSTOM_ACP_AGENTS_CONFIG_KEY)
  ) {
    return rawConfig;
  }

  options.logger?.warn(
    { key: REMOVED_CUSTOM_ACP_AGENTS_CONFIG_KEY },
    REMOVED_CUSTOM_ACP_AGENTS_MESSAGE,
  );

  return Object.fromEntries(
    Object.entries(rawConfig).filter(
      ([key]) => key !== REMOVED_CUSTOM_ACP_AGENTS_CONFIG_KEY,
    ),
  );
}

export type AppManagedConfigForWrite = Omit<
  AppManagedConfig,
  "customModels"
> & {
  customModels?: unknown[];
};

const APP_MANAGED_CONFIG_COPY_KEYS = [
  "config",
  "sharedSkillRoots",
  "serverUrl",
  "serverHeaders",
  "machineCredential",
  "connectMachineId",
  "stateMigration",
] as const satisfies readonly (keyof AppManagedConfig)[];

export function parseAppManagedConfig(
  rawConfig: unknown,
  options: ParseAppManagedConfigOptions = {},
): AppManagedConfig {
  const parsed = appManagedConfigBoundarySchema.parse(
    withoutRemovedCustomAcpAgents(
      withoutRemovedAiServiceConfig(rawConfig, options),
      options,
    ),
  );

  const customModels = parseCustomModels(parsed.customModels, options);
  const config: AppManagedConfig = {};

  for (const key of APP_MANAGED_CONFIG_COPY_KEYS) {
    if (parsed[key] !== undefined) {
      Object.assign(config, { [key]: parsed[key] });
    }
  }

  if (customModels !== undefined) {
    config.customModels = customModels;
  }

  return config;
}

export function parseAppManagedConfigForWrite(
  rawConfig: unknown,
  options: ParseAppManagedConfigOptions = {},
): AppManagedConfigForWrite {
  const parsedConfig = parseAppManagedConfig(rawConfig, options);

  if (
    typeof rawConfig !== "object" ||
    rawConfig === null ||
    Array.isArray(rawConfig)
  ) {
    return parsedConfig;
  }

  const configForWrite: AppManagedConfigForWrite = { ...parsedConfig };
  const rawCustomModels: unknown = Reflect.get(rawConfig, "customModels");

  if (Array.isArray(rawCustomModels)) {
    configForWrite.customModels = rawCustomModels;
  }

  return configForWrite;
}

export function mergeAppManagedConfig(
  currentConfig: AppManagedConfigForWrite,
  patchConfig: AppManagedConfigForWrite,
): AppManagedConfigForWrite {
  const nextConfig: AppManagedConfigForWrite = { ...currentConfig };

  for (const key of [
    "serverUrl",
    "serverHeaders",
    "sharedSkillRoots",
    "machineCredential",
    "connectMachineId",
    "stateMigration",
    "customModels",
  ] as const) {
    if (patchConfig[key] !== undefined) {
      Object.assign(nextConfig, { [key]: patchConfig[key] });
    }
  }

  if (patchConfig.config !== undefined) {
    nextConfig.config = {
      ...currentConfig.config,
      ...patchConfig.config,
    };
  }

  return nextConfig;
}

export function pruneAppManagedConfig(
  config: AppManagedConfigForWrite,
): AppManagedConfigForWrite {
  const nextConfig: AppManagedConfigForWrite = { ...config };

  if (nextConfig.config && Object.keys(nextConfig.config).length === 0)
    delete nextConfig.config;

  if (nextConfig.customModels?.length === 0) delete nextConfig.customModels;

  return nextConfig;
}

export function mergeAppManagedEnvFile(
  currentConfig: AppManagedEnvFile,
  patchConfig: AppManagedEnvFile,
): AppManagedEnvFile {
  const nextConfig: AppManagedEnvFile = { ...currentConfig };

  if (patchConfig.env !== undefined) {
    nextConfig.env = {
      ...currentConfig.env,
      ...patchConfig.env,
    };
  }

  return nextConfig;
}

export function pruneAppManagedEnvFile(
  config: AppManagedEnvFile,
): AppManagedEnvFile {
  return config.env !== undefined && Object.keys(config.env).length > 0
    ? { env: config.env }
    : {};
}

export function formatAppConfigPath(dataDir: string): string {
  return join(dataDir, APP_CONFIG_FILE_NAME);
}

export function formatAppEnvPath(dataDir: string): string {
  return join(dataDir, APP_ENV_FILE_NAME);
}
