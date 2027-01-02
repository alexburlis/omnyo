#!/usr/bin/env node

import { traceCodexOutput, traceCodexNotification } from "./handoff-trace.js";
import { rejectAmbientConfinement } from "./protected-ask.js";
import {
  CodexYieldExchange,
  YIELD_UNTIL,
  YieldGoalPauseStore,
  isYieldingToolResponse,
  type YieldOrigin,
} from "./explicit-wait.js";
import { selectedSkillMentions } from "../selected-skill-mentions.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { resolveCodexHome } from "../codex-home.js";
import { isDeepStrictEqual, promisify } from "node:util";
import {
  isStandaloneBuiltinCompactCommand,
  type DynamicTool,
  type PromptInput,
  type ThreadDelta,
  type ProviderRateLimitState,
  experimental_STANDARD_BRIDGE_COMMAND_PARAMS,
  experimental_buildBridgeChildEnv,
  experimental_SESSION_CONTEXT_KEYS,
  experimental_canonicalEnvKey,
  experimental_createBridgeRuntime,
  experimental_createMcpUrlElicitationCoordinator as createMcpUrlElicitationCoordinator,
  experimental_createStandardBridgeCommandSchema,
  experimental_PROVIDER_TOOL_IMAGE_READY_METHOD,
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_JSON_RPC_ERRORS,
  BRIDGE_NOTIFICATION_METHODS,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_GRAMMAR_V3,
  THREAD_DELTA_NOTIFICATION_METHOD,
  type BridgeCommandDiscriminatedUnion,
  type BridgeExecutionOptions,
  type InitializeResult,
  type DecodedInteractiveRequest,
  type McpUrlElicitationCoordinator,
  type PreparedProviderCommandDispatch,
  type ProviderRuntimeEvent,
  type ProviderRecoveryHint,
} from "@omnyo/plugin-sdk/provider-bridge";
import { z } from "zod";
import { listPooledModelCatalog } from "./pool-model-list.js";
import { createPoolReviewTrace } from "./pool-review-trace.js";
import { readUnverifiedPoolRunClaims } from "./pool-token.js";
import {
  CODEX_GOAL_EXTENSION_KIND,
  codexGoalSchema,
  type CodexGoalState,
  CODEX_MACOS_PERMISSION_EXTENSION_KIND,
  summarizeCodexMacOsPermissions,
} from "../extension-kinds.js";
import {
  buildCodexInteractiveResult,
  decodeCodexInteractiveRequest,
  extractCodexMacOsPermissionRequest,
  type CodexMacOsPermissionRequest,
} from "../interactive-requests.js";
import {
  CODEX_DAYBREAK_OPTION_ID,
  cyberProgramForTurn,
  isDaybreakAliasModel,
  parseModelCatalog,
  type CodexCyberProgram,
  type CodexModelCatalog,
} from "../models.js";
import { resolveCodexMcpElicitationAppIcon } from "../mcp-elicitation-host.js";
import {
  parseCodexMcpElicitation,
  type CodexNativeMcpElicitationResponse,
} from "../mcp-elicitation.js";
import { CODEX_MCP_ELICITATION_KIND } from "../mcp-elicitation-permission.js";
import { macOsPermissionPresentation } from "../presentation.js";
import {
  codexTurnSchema,
  codexRateLimitReadResponseSchema,
} from "../schemas.js";
import {
  OMNYO_CODEX_TOOL_NAMESPACE,
  codexSupportsAgentsEnabled,
  codexSupportsDeferredNamespace,
  codexWorkspaceProfile,
  codexPermissionProfileListSchema,
  codexSandboxConfigSchema,
  codexSandboxRequirementsSchema,
  resolveCodexSandboxControl,
  type CodexSandboxControl,
  resolveCodexInstructionOverrides,
  toCodexDynamicTools,
  toCodexPermissionSettings,
  toCodexReasoningEffort,
  toCodexServiceTier,
  toCodexUserInput,
  type OmnyoThreadForkParams,
  type OmnyoThreadStartParams,
  type CodexSessionOptions,
} from "../session-params.js";
import type { ThreadResumeParams } from "../generated/codex-app-server/schema/v2/ThreadResumeParams.js";
import {
  digestInstructionSections,
  InstructionContextStore,
  instructionRefreshMessage,
  sameInstructionSections,
  type InstructionSectionDigests,
} from "./instruction-refresh.js";
import {
  createCodexEventTranslator,
  type CodexEventTranslator,
} from "../translator.js";
import {
  createCodexAppServerConnection,
  CodexAppServerExitedError,
  CodexAppServerRpcError,
  type CodexAppServerConnection,
  type CodexAppServerExitInfo,
  type CodexAppServerRequestResponder,
} from "./app-server-connection.js";
import {
  getCodexProviderHealth,
  getCodexProviderInstallationRun,
  getCodexProviderInstallationStatus,
  getCodexProviderUsage,
} from "./provider-maintenance.js";
import {
  SharedThreadLifecycleRegistry,
  THREAD_UNSUBSCRIBE_TIMEOUT_MS,
} from "./shared-thread-lifecycle.js";
import {
  SUBAGENT_UNLOAD_DELAY_SECS,
  SubAgentUnloader,
} from "./subagent-unload.js";

type OmnyoThreadResumeParams = ThreadResumeParams & {
  excludeTurns: boolean;
  permissions?: string | null;
};

const CODEX_BRIDGE_COMMAND_METHODS = [
  "initialize",
  "model/list",
  "provider/health",
  "provider/usage",
  "provider/installation/status",
  "provider/installation/run",
  "thread/start",
  "thread/resume",
  "thread/fork",
  "thread/speed/set",
  "turn/start",
  "turn/steer",
  "thread/stop",
  "thread/discard",
  "thread/name/set",
  "thread/archive",
  "thread/unarchive",
  "thread/goal/clear",
  "skills/configure",
] as const;

type CodexBridgeCommand = {
  [M in (typeof CODEX_BRIDGE_COMMAND_METHODS)[number]]: {
    method: M;
    params: z.infer<(typeof experimental_STANDARD_BRIDGE_COMMAND_PARAMS)[M]>;
  };
}[(typeof CODEX_BRIDGE_COMMAND_METHODS)[number]];

const codexBridgeCommandSchema = experimental_createStandardBridgeCommandSchema(
  CODEX_BRIDGE_COMMAND_METHODS,
) as BridgeCommandDiscriminatedUnion<CodexBridgeCommand>;

const bridgeRuntime = experimental_createBridgeRuntime({
  commandSchema: codexBridgeCommandSchema,
  handleRequest,
  onStart: ({ dataDir }) => {
    instructionContextStore = new InstructionContextStore(
      join(dataDir, "codex-instruction-context"),
    );
    yieldGoalPauseStore = new YieldGoalPauseStore(
      join(dataDir, "codex-yield-paused-goals"),
    );
  },
  onShutdown: () => {
    void killAllChildren().finally(() => {
      void bridgeRuntime.finishShutdown(0);
    });
  },
});

const { sendResult, sendError, sendNotification } = bridgeRuntime;

function sendRuntimeRequest(
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  return bridgeRuntime.runtimeRequestBroker.sendRequest(method, params);
}

const CODEX_APP_SERVER_COMMAND_ENV = "OMNYO_CODEX_BRIDGE_APP_SERVER_COMMAND";

const CODEX_APP_SERVER_ARGS_ENV = "OMNYO_CODEX_BRIDGE_APP_SERVER_ARGS";

const CODEX_POOL_BASE_URL_ENV = "CODEX_OPENAI_BASE_URL";

const CODEX_POOL_AUTH_TOKEN_ENV = "CODEX_POOL_AUTH_TOKEN";

const CODEX_HOME_ENV = "CODEX_HOME";

const traceHandoffs = process.env.OMNYO_CODEX_HANDOFF_TRACE === "1";

const CODEX_SHARED_APP_SERVER_ENV = "OMNYO_CODEX_SHARED_APP_SERVER";

const CODEX_IDLE_RECYCLE_BYTES_ENV = "OMNYO_CODEX_IDLE_RECYCLE_BYTES";

const DEFAULT_CODEX_IDLE_RECYCLE_BYTES = 256 * 1024 * 1024;

const CODEX_BUSY_DRAIN_BYTES_ENV = "OMNYO_CODEX_BUSY_DRAIN_BYTES";

const DEFAULT_CODEX_BUSY_DRAIN_BYTES = 384 * 1024 * 1024;

const CODEX_MAX_THREADS_PER_SHARED_APP_SERVER_ENV =
  "OMNYO_CODEX_MAX_THREADS_PER_SHARED_APP_SERVER";

const DEFAULT_MAX_THREADS_PER_SHARED_APP_SERVER = 2;

const CODEX_IDLE_RECYCLE_CHECK_INTERVAL_MS = 30_000;

const CODEX_PERIODIC_FOOTPRINT_CHECK_INTERVAL_MS = 60_000;

let periodicFootprintCheckTimer: NodeJS.Timeout | null = null;

function ensurePeriodicFootprintCheckTimer(): void {
  if (periodicFootprintCheckTimer !== null) {
    return;
  }

  periodicFootprintCheckTimer = setInterval(() => {
    if (activeSharedConnections.size === 0) {
      return;
    }

    for (const shared of activeSharedConnections) {
      if (
        shared.lifecycle.state === "draining" ||
        areAllAttachedSessionsIdle(shared)
      ) {
        void maybeRecycleIdleSharedConnection(shared);
      } else {
        void maybeDrainBloatedSharedConnection(shared);
      }
    }
  }, CODEX_PERIODIC_FOOTPRINT_CHECK_INTERVAL_MS);

  periodicFootprintCheckTimer.unref?.();
}

function clearPeriodicFootprintCheckTimer(): void {
  if (periodicFootprintCheckTimer === null) {
    return;
  }

  clearInterval(periodicFootprintCheckTimer);
  periodicFootprintCheckTimer = null;
}

const OMNYO_CONTEXT_ENV_NAMES = new Set<string>([
  ...experimental_SESSION_CONTEXT_KEYS,
  "OMNYO_THREAD_ID",
]);

const GLOBAL_CODEX_NOTIFICATIONS = new Set([
  "account/rateLimits/updated",
  "deprecationNotice",
  "configWarning",
]);

const execFileAsync = promisify(execFile);

const APP_SERVER_LAUNCH_ENV_NAMES = [
  CODEX_POOL_BASE_URL_ENV,
  CODEX_POOL_AUTH_TOKEN_ENV,
  CODEX_HOME_ENV,
] as const;

const CODEX_POOL_MODEL_PROVIDER = "omnyo-account-pool";

const LEGACY_POOL_MODEL_PROVIDER_V1 = "bb-account-pool";

const CODEX_DEFAULT_MODEL_PROVIDER = "openai";

interface LegacyPoolProviderAdmissionV1 {
  version: 1;
  nativeThreadId: string;
  provider: typeof LEGACY_POOL_MODEL_PROVIDER_V1;
}

function codexPoolProvider(
  env: NodeJS.ProcessEnv,
): typeof CODEX_POOL_MODEL_PROVIDER | null {
  return env[CODEX_POOL_BASE_URL_ENV] && env[CODEX_POOL_AUTH_TOKEN_ENV]
    ? CODEX_POOL_MODEL_PROVIDER
    : null;
}

function isCodexSharedAppServerEnabled(
  envVars: Readonly<Record<string, string>> | undefined,
): boolean {
  return (
    process.env[CODEX_SHARED_APP_SERVER_ENV] !== "0" &&
    envVars?.[CODEX_SHARED_APP_SERVER_ENV] !== "0"
  );
}

const POOL_TOKEN_REBUILD_MARGIN_MS = 2 * 60 * 60 * 1_000;

function parsePooledCodexTokenIdentity(token: string): {
  stableKey: string;
  expiresAt: number | null;
} | null {
  const parsed = readUnverifiedPoolRunClaims(token);

  if (
    !parsed ||
    (parsed.purpose !== "actor-codex-pool" && parsed.sessionId !== null)
  ) {
    return null;
  }

  return {
    stableKey: JSON.stringify({
      actorUserId: parsed.actorUserId ?? null,
      hostId: parsed.hostId ?? null,
      provider: parsed.provider ?? null,
      purpose: parsed.purpose ?? null,
      sessionId: parsed.sessionId ?? null,
    }),
    expiresAt:
      typeof parsed.expiresAt === "number" && Number.isFinite(parsed.expiresAt)
        ? parsed.expiresAt
        : null,
  };
}

function isPooledCodexTokenValue(token: string): boolean {
  return parsePooledCodexTokenIdentity(token) !== null;
}

function stableCodexPoolTokenKey(token: string): string {
  const identity = parsePooledCodexTokenIdentity(token);

  return identity !== null ? identity.stableKey : token;
}

function readPoolTokenExpiresAt(token: string | undefined): number | null {
  if (!token) {
    return null;
  }

  return parsePooledCodexTokenIdentity(token)?.expiresAt ?? null;
}

function normalizePoolTokenEnvEntries(
  entries: [string, string][],
): [string, string][] {
  return entries.map(([key, value]) =>
    key === CODEX_POOL_AUTH_TOKEN_ENV ||
    key === "OMNYO_ACCOUNT_POOL_PARENT_TOKEN"
      ? [key, stableCodexPoolTokenKey(value)]
      : [key, value],
  );
}

function nonContextEnvironmentHash(
  envVars: Readonly<Record<string, string>> | undefined,
): string {
  const entries = normalizePoolTokenEnvEntries(
    Object.entries(envVars ?? {})
      .filter(([key]) => !OMNYO_CONTEXT_ENV_NAMES.has(key))
      .sort(([left], [right]) => left.localeCompare(right)),
  );

  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

function codexAppServerPoolKey(
  envVars: Readonly<Record<string, string>> | undefined,
  legacyAdmission: LegacyPoolProviderAdmissionV1 | null,
): string | null {
  if (!isCodexSharedAppServerEnabled(envVars) || legacyAdmission !== null) {
    return null;
  }

  const launchEnv = appServerLaunchEnv(envVars);
  const poolAuthToken = launchEnv[CODEX_POOL_AUTH_TOKEN_ENV] ?? "";

  if (poolAuthToken && !isPooledCodexTokenValue(poolAuthToken)) {
    return null;
  }

  return createHash("sha256")
    .update(
      JSON.stringify({
        codexHome: resolveCodexHome(homedir(), launchEnv),
        openaiBaseUrl: launchEnv[CODEX_POOL_BASE_URL_ENV] ?? null,
        poolAuthToken: poolAuthToken
          ? stableCodexPoolTokenKey(poolAuthToken)
          : null,
        nonContextEnvHash: nonContextEnvironmentHash(envVars),
      }),
    )
    .digest("hex");
}

function readCodexByteThreshold(
  envName: string,
  defaultBytes: number,
): number | null {
  const raw = process.env[envName];

  if (raw === undefined || raw === "") {
    return defaultBytes;
  }

  if (raw === "0") {
    return null;
  }

  const parsed = Number(raw);

  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : defaultBytes;
}

function readCodexIdleRecycleBytes(): number | null {
  return readCodexByteThreshold(
    CODEX_IDLE_RECYCLE_BYTES_ENV,
    DEFAULT_CODEX_IDLE_RECYCLE_BYTES,
  );
}

function readCodexBusyDrainBytes(): number | null {
  return readCodexByteThreshold(
    CODEX_BUSY_DRAIN_BYTES_ENV,
    DEFAULT_CODEX_BUSY_DRAIN_BYTES,
  );
}

export function readCodexMaxThreadsPerSharedAppServer(): number {
  const raw = process.env[CODEX_MAX_THREADS_PER_SHARED_APP_SERVER_ENV];

  if (raw === undefined || raw === "") {
    return DEFAULT_MAX_THREADS_PER_SHARED_APP_SERVER;
  }

  const parsed = Number(raw);

  return Number.isSafeInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_MAX_THREADS_PER_SHARED_APP_SERVER;
}

const FOOTPRINT_UNIT_MULTIPLIERS = {
  b: 1,
  kb: 1024,
  kib: 1024,
  mb: 1024 ** 2,
  mib: 1024 ** 2,
  gb: 1024 ** 3,
  gib: 1024 ** 3,
  tb: 1024 ** 4,
  tib: 1024 ** 4,
} as const;

export function parseDarwinFootprintBytes(stdout: string): number | null {
  const match =
    /\bphys_footprint:\s*([0-9]+(?:\.[0-9]+)?)\s*(B|KB|KiB|MB|MiB|GB|GiB|TB|TiB)\b/i.exec(
      stdout,
    ) ??
    /\bFootprint:\s*([0-9]+(?:\.[0-9]+)?)\s*(B|KB|KiB|MB|MiB|GB|GiB|TB|TiB)\b/i.exec(
      stdout,
    );

  if (match === null) {
    return null;
  }

  const value = Number(match[1]);
  const unitText = match[2];

  if (unitText === undefined) {
    return null;
  }

  const unit =
    unitText.toLowerCase() as keyof typeof FOOTPRINT_UNIT_MULTIPLIERS;

  const multiplier = FOOTPRINT_UNIT_MULTIPLIERS[unit];

  if (!Number.isFinite(value) || value < 0 || multiplier === undefined) {
    return null;
  }

  const bytes = Math.round(value * multiplier);

  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
}

export function parseWindowsPrivateBytes(stdout: string): number | null {
  const trimmed = stdout.trim();

  if (!/^\d+$/.test(trimmed)) {
    return null;
  }

  const bytes = Number(trimmed);

  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
}

export function parsePsRssBytes(stdout: string): number | null {
  const trimmed = stdout.trim();

  if (trimmed === "") {
    return null;
  }

  const kib = Number(trimmed);

  if (!Number.isFinite(kib) || kib < 0) {
    return null;
  }

  const bytes = Math.round(kib * 1024);

  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
}

async function readProcessFootprintBytes(pid: number): Promise<number | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return null;
  }

  if (process.platform === "win32") {
    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `[Console]::Out.Write((Get-Process -Id ${pid} -ErrorAction Stop).PrivateMemorySize64)`,
        ],
        { timeout: 3_000, windowsHide: true },
      );

      return parseWindowsPrivateBytes(stdout);
    } catch {
      return null;
    }
  }

  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync(
        "/usr/bin/footprint",
        ["--noCategories", "-f", "bytes", "-p", String(pid)],
        { timeout: 3_000 },
      );

      const bytes = parseDarwinFootprintBytes(stdout);

      if (bytes !== null) {
        return bytes;
      }
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === 66
      ) {
        return null;
      }
    }
  }

  try {
    const psBin = process.platform === "darwin" ? "/bin/ps" : "ps";

    const { stdout } = await execFileAsync(
      psBin,
      ["-p", String(pid), "-o", "rss="],
      { timeout: 3_000 },
    );

    return parsePsRssBytes(stdout);
  } catch {
    return null;
  }
}

const CODEX_INITIALIZE_PARAMS = {
  clientInfo: { name: "omnyo", version: "1.0.0", title: null },
  capabilities: { experimentalApi: true },
};

const CHILD_REQUEST_TIMEOUT_MS = 60_000;

const RECONNECT_WATCHDOG_TIMEOUT_MS = 90_000;

const RATE_LIMIT_RECOVERY_TIMEOUT_MS = 5_000;

const INTERRUPT_SETTLEMENT_TIMEOUT_MS = 5_000;

const CODEX_ARCHIVED_SESSION_ERROR_PATTERN =
  /\b(?:session|thread)\s+\S+\s+is archived\b/i;

const CODEX_ACTIVE_WRITER_ERROR_PATTERN =
  /\bthread\s+\S+\s+already has an active writer\b/i;

const CODEX_ACTIVE_WRITER_RETRY_DELAYS_MS = [100, 400, 1_000] as const;

const CODEX_THREAD_CLOSING_ERROR_PATTERN = /\bthread\s+\S+\s+is closing\b/i;

const CODEX_THREAD_CLOSING_RETRY_DELAYS_MS = [
  100, 300, 600, 1_000, 2_000,
] as const;

const CODEX_THREAD_CLOSING_PROVIDER_CODE = "codex_thread_closing";

const CODEX_ALREADY_ARCHIVED_ERROR_PATTERN =
  /\bno rollout found for thread id\b/i;

const CODEX_NOT_ARCHIVED_ERROR_PATTERN =
  /\bno archived rollout found for thread id\b/i;

const CODEX_EMPTY_ROLLOUT_RENAME_ERROR_PATTERN = /\brollout at .+ is empty\b/i;

const CODEX_RENAME_RETRY_DELAYS_MS = [50, 200] as const;

const CODEX_AUTH_REQUIRED_TEXT_PATTERN =
  /\b(?:40[13]|auth(?:entication|orization)?|unauthori[sz]ed)\b/i;

const CODEX_RATE_LIMITED_TEXT_PATTERN =
  /\b(?:429|credits?|quota|rate[-\s]?limit(?:ed)?|usage limit)\b/i;

function classifyTerminalAccountError(
  delta: Extract<ThreadDelta, { kind: "provider.error" }>,
): "authRequired" | "rateLimited" | null {
  const category = delta.errorInfo?.category;

  if (category === "unauthorized") {
    return "authRequired";
  }

  if (category === "rate-limit") {
    return "rateLimited";
  }

  if (category !== undefined && category !== "unknown") {
    return null;
  }

  const text = [delta.message, delta.detail]
    .filter((part) => part !== undefined)
    .join("\n");

  if (CODEX_AUTH_REQUIRED_TEXT_PATTERN.test(text)) {
    return "authRequired";
  }

  if (CODEX_RATE_LIMITED_TEXT_PATTERN.test(text)) {
    return "rateLimited";
  }

  return null;
}

function archivedSessionHint(message: string): ProviderRecoveryHint | null {
  return CODEX_ARCHIVED_SESSION_ERROR_PATTERN.test(message)
    ? { kind: "sessionArchived", message, retryable: true }
    : null;
}

async function delay(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function delayWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };

    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    timer.unref?.();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

const MISSING_CODEX_CLI_GUIDANCE =
  "Omnyo could not find the Codex CLI on this machine. Install Codex (https://developers.openai.com/codex/cli) or put `codex` on PATH, then retry.";

export function resolveAppServerLaunch(env: NodeJS.ProcessEnv = process.env): {
  command: string;
  args: string[];
} {
  return resolveSessionAppServerLaunch(env, null);
}

function resolveSessionAppServerLaunch(
  env: NodeJS.ProcessEnv,
  legacyAdmission: LegacyPoolProviderAdmissionV1 | null,
): { command: string; args: string[] } {
  const command = env[CODEX_APP_SERVER_COMMAND_ENV];
  const rawArgs = env[CODEX_APP_SERVER_ARGS_ENV];

  const args = [
    ...(command
      ? rawArgs
        ? z.array(z.string()).parse(JSON.parse(rawArgs))
        : []
      : ["app-server"]),
    "-c",
    `thread_unload_delay_secs=${SUBAGENT_UNLOAD_DELAY_SECS}`,
    "-c",
    "features.step_model_switching=true",
  ];

  const poolBaseUrl = env[CODEX_POOL_BASE_URL_ENV];
  const currentPoolProvider = codexPoolProvider(env);

  if (currentPoolProvider === null || !poolBaseUrl) {
    if (legacyAdmission !== null) {
      throw new Error(
        "The saved session requires the configured Account Pool route.",
      );
    }

    return { command: command ?? "codex", args };
  }

  const poolProvider = legacyAdmission?.provider ?? currentPoolProvider;
  const poolCatalogUrl = new URL(poolBaseUrl);
  poolCatalogUrl.pathname = `${poolCatalogUrl.pathname.replace(/\/+$/u, "")}/models`;
  poolCatalogUrl.search = "";
  poolCatalogUrl.hash = "";

  return {
    command: command ?? "codex",
    args: [
      ...args,
      "-c",
      `openai_base_url=${JSON.stringify(poolBaseUrl)}`,
      "-c",
      `model_provider=${JSON.stringify(poolProvider)}`,
      "-c",
      `model_providers.${poolProvider}.name="OpenAI"`,
      "-c",
      `model_providers.${poolProvider}.base_url=${JSON.stringify(poolBaseUrl)}`,
      "-c",
      `model_providers.${poolProvider}.model_catalog_url=${JSON.stringify(poolCatalogUrl.href)}`,
      "-c",
      `model_providers.${poolProvider}.env_key="CODEX_POOL_AUTH_TOKEN"`,
      "-c",
      `model_providers.${poolProvider}.wire_api="responses"`,
      "-c",
      `model_providers.${poolProvider}.requires_openai_auth=false`,
      "-c",
      `model_providers.${poolProvider}.supports_websockets=false`,
      "-c",
      `model_providers.${poolProvider}.env_http_headers.x-omnyo-account-pool-token="CODEX_POOL_AUTH_TOKEN"`,
    ],
  };
}

function appServerLaunchEnv(
  envVars: Readonly<Record<string, string>> | undefined,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };

  for (const name of APP_SERVER_LAUNCH_ENV_NAMES) {
    const value = envVars?.[name];

    if (value !== undefined) env[name] = value;
  }

  return env;
}

function buildAppServerEnv(
  envVars: Readonly<Record<string, string>> | undefined,
): NodeJS.ProcessEnv {
  return experimental_buildBridgeChildEnv({
    baseEnv: appServerLaunchEnv(envVars),
    envVars,
    blockProcessControl: true,
    extraBlockedPrefixes: ["CODEX_", "OPENAI_"],
  });
}

function isCodexSpawnFailure(error: unknown): boolean {
  return error instanceof CodexAppServerExitedError && error.spawnFailed;
}

function describeCodexLaunchError(error: unknown): string {
  if (isCodexSpawnFailure(error)) {
    return MISSING_CODEX_CLI_GUIDANCE;
  }

  return error instanceof Error ? error.message : String(error);
}

interface CodexSessionConstruction {
  cwd: string;
  instructionMode: "append" | "replace";
  dynamicTools: DynamicTool[] | undefined;
}

interface ResponseOpenedTurn {
  nativeStarted: boolean;
  waiters: Array<(started: boolean) => void>;
}

const codexTurnNotificationPeekSchema = z
  .object({
    threadId: z.string(),
    turn: z.object({ id: z.string() }).passthrough(),
  })
  .passthrough();

interface UnopenedDispatch {
  clientRequestId: TurnStartParamsShape["clientRequestId"];
  prepared: PreparedProviderCommandDispatch;
}

interface PendingCompactionDispatch extends UnopenedDispatch {
  accepted: boolean;
  outcome: UnopenedDispatchOutcome | null;
}

type UnopenedDispatchOutcome =
  | { status: "completed" }
  | { status: "failed"; error: { message: string } };

const codexThreadStatusChangedParamsSchema = z
  .object({
    threadId: z.string(),
    status: z.object({ type: z.string() }).passthrough(),
  })
  .passthrough();

type SharedConnectionLifecycle =
  | { state: "active" }
  | { state: "draining"; reason: "footprint" | "token-expiry" }
  | { state: "closing"; killPromise: Promise<void> | null };

interface SharedCodexAppServer {
  key: string;
  connection: CodexAppServerConnection;
  initPromise: Promise<InitializedChild>;
  attachedSessions: Set<CodexBridgeSession>;
  sandboxReads: Map<string, ReturnType<typeof readCodexSandboxControl>>;
  sandboxCache: Map<
    string,
    {
      value: Awaited<ReturnType<typeof readCodexSandboxControl>>;
      expiresAt: number;
    }
  >;
  threadLifecycle: SharedThreadLifecycleRegistry<CodexBridgeSession>;
  subagentToRootCodexThreadId: Map<string, string>;
  activeStartingSession: CodexBridgeSession | null;
  startMutex: Promise<void>;
  lastFootprintCheckAtMs: number;
  lastFootprintBytes: number | null;
  footprintCheckInFlight: boolean;
  poolTokenExpiresAtMs: number | null;
  lifecycle: SharedConnectionLifecycle;
}

interface PendingSessionRebuild {
  reason: string;
  forceFreshProcess: boolean;
}

interface CodexBridgeSession {
  appThreadId: string;
  codexThreadId: string | null;
  serial: number;
  connection: CodexAppServerConnection | null;
  sharedConnection: SharedCodexAppServer | null;
  pooled: boolean;
  reviewTrace: ReturnType<typeof createPoolReviewTrace>;
  readingSavedProvider: boolean;
  notifications: Promise<void>;
  threadStartedAt: number | undefined;
  translator: CodexEventTranslator;
  construction: CodexSessionConstruction;
  catalogRevision: string | undefined;
  constructionSignature: string;
  hasExplicitReasoningEffort: boolean;
  configuredInstructions: InstructionSectionDigests;
  instructionsInContext: InstructionSectionDigests | null;
  environmentHash: string;
  poolTokenExpiresAtMs: number | null;
  legacyPoolProviderAdmissionV1: LegacyPoolProviderAdmissionV1 | null;
  turnPermissionSettings: ReturnType<typeof toCodexPermissionSettings>;
  sandboxControl: CodexSandboxControl;
  openCodexTurnIds: Set<string>;
  codexThreadIdsByTurnId: Map<string, string>;
  yieldExchange?: CodexYieldExchange;
  codexGoalStatus: NonNullable<CodexGoalState>["status"] | null | undefined;
  goalPausedForYieldTurnId: string | null;
  goalCommandEpoch: number;
  responseOpenedTurns: Map<string, ResponseOpenedTurn>;
  unopenedCompactionDispatches: PendingCompactionDispatch[];
  turnSettledWaiters: Map<string, Array<() => void>>;
  awaitingReplayedUsage: boolean;
  identityAnnounced: boolean;
  pendingPreIdentityDeltas: ThreadDelta[];
  turnRateLimits: ProviderRateLimitState | null;
  publishedRateLimits: ProviderRateLimitState | null;
  quotaRecoveryAttempted: boolean;
  quotaRecoveryAllowed: boolean;
  rebuildBeforeNextTurn: PendingSessionRebuild | null;
  daybreakEnabled: boolean | null;
  getModelCatalog: (() => Promise<CodexModelCatalog | null>) | null;
  publishedSessionOptions: string | null;
  closing: boolean;
  abortController: AbortController;
  constructionSettled: Promise<void> | null;
  previousChildExit: Promise<void> | null;
  releasePromise: Promise<void> | null;
  subAgentUnloader: SubAgentUnloader;
  reconnectWatchdog: {
    timer: ReturnType<typeof setTimeout>;
    detail: string | undefined;
    errorInfo:
      | Extract<ThreadDelta, { kind: "provider.error" }>["errorInfo"]
      | undefined;
  } | null;
  stalledTurnIds: Set<string>;
  urlElicitations: McpUrlElicitationCoordinator<CodexNativeMcpElicitationResponse>;
  urlElicitationTurnEpoch: number;
}

function urlElicitationScopeKey(
  session: CodexBridgeSession,
  turnId: string | null,
): string {
  return turnId !== null
    ? `turn:${turnId}`
    : `epoch:${session.urlElicitationTurnEpoch}`;
}

function createSubAgentUnloader(
  session: () => CodexBridgeSession,
): SubAgentUnloader {
  return new SubAgentUnloader({
    mainThreadId: () => session().codexThreadId,
    connection: () => session().connection,
    isSubAgentOpen: (threadId) => session().translator.isSubAgentOpen(threadId),
    isForeignSessionThread: (threadId) => {
      const current = session();
      const shared = current.sharedConnection;

      if (shared === null || threadId === current.codexThreadId) {
        return false;
      }

      const owner = shared.threadLifecycle.getOwner(threadId);

      return owner !== undefined && owner !== current;
    },
    warn: (message) => {
      process.stderr.write(`${message}\n`);
    },
  });
}

const sessionsByOmnyoThreadId = new Map<string, CodexBridgeSession>();

const sharedConnectionsByPoolKey = new Map<string, SharedCodexAppServer>();

const activeSharedConnections = new Set<SharedCodexAppServer>();

const maintenanceConnections = new Set<CodexAppServerConnection>();

interface ModelListClient {
  connection: CodexAppServerConnection;
  clientVersion: string | null;
}

let modelListClient: ModelListClient | null = null;

let modelListConnectionPromise: Promise<ModelListClient> | null = null;

let modelListEnvKey = "[]";

let sessionSerialCounter = 0;

let configuredSkillExtraRoots: string[] | null = null;

let instructionContextStore: InstructionContextStore | null = null;

let yieldGoalPauseStore = new YieldGoalPauseStore(null);

const YIELD_GOAL_RPC_TIMEOUT_MS = 5_000;

function yieldGoalRpcTimeoutMs(): number {
  return Math.min(CHILD_REQUEST_TIMEOUT_MS, YIELD_GOAL_RPC_TIMEOUT_MS);
}

const codexGoalUpdatedParamsSchema = z.object({
  threadId: z.string(),
  goal: codexGoalSchema,
});

const codexGoalClearedParamsSchema = z.object({
  threadId: z.string(),
});

function observeCodexGoalNotification(
  session: CodexBridgeSession,
  method: string,
  params: unknown,
): void {
  if (method === "thread/goal/updated") {
    const parsed = codexGoalUpdatedParamsSchema.safeParse(params);

    if (!parsed.success || parsed.data.threadId !== session.codexThreadId) {
      return;
    }

    session.codexGoalStatus = parsed.data.goal.status;

    if (parsed.data.goal.status !== "paused") {
      session.goalPausedForYieldTurnId = null;
      void yieldGoalPauseStore
        .clear(parsed.data.threadId)
        .catch(() => undefined);
    }

    return;
  }

  if (method === "thread/goal/cleared") {
    const parsed = codexGoalClearedParamsSchema.safeParse(params);

    if (!parsed.success || parsed.data.threadId !== session.codexThreadId) {
      return;
    }

    session.codexGoalStatus = null;
    session.goalPausedForYieldTurnId = null;
    void yieldGoalPauseStore.clear(parsed.data.threadId).catch(() => undefined);
  }
}

async function pauseActiveCodexGoalForYield(
  session: CodexBridgeSession,
  connection: CodexAppServerConnection,
  yieldOrigin: YieldOrigin,
): Promise<void> {
  const timeoutMs = yieldGoalRpcTimeoutMs();
  const threadId = yieldOrigin.providerThreadId;
  const epoch = session.goalCommandEpoch;

  try {
    if (session.codexGoalStatus === undefined) {
      const { goal } = await connection.request({
        method: "thread/goal/get",
        params: { threadId },
        resultSchema: z.object({ goal: codexGoalSchema.nullable() }),
        timeoutMs,
      });

      session.codexGoalStatus = goal?.status ?? null;
    }

    if (
      session.goalCommandEpoch !== epoch ||
      session.codexGoalStatus !== "active"
    ) {
      return;
    }

    await yieldGoalPauseStore.mark(threadId);

    const { goal } = await connection.request({
      method: "thread/goal/set",
      params: { threadId, status: "paused" },
      resultSchema: z.object({ goal: codexGoalSchema }),
      timeoutMs,
    });

    if (session.goalCommandEpoch !== epoch) {
      return;
    }

    session.codexGoalStatus = goal.status;

    if (goal.status === "paused") {
      if (!(session.yieldExchange?.isActive() ?? false)) {
        session.goalPausedForYieldTurnId = yieldOrigin.providerTurnId;
        maybeRestoreGoalAfterMidTurnYieldWithdraw(session);
      } else {
        await yieldGoalPauseStore.mark(threadId);
        session.goalPausedForYieldTurnId = yieldOrigin.providerTurnId;
      }
    } else {
      await yieldGoalPauseStore.clear(threadId);
    }
  } catch {
    await yieldGoalPauseStore.clear(threadId).catch(() => undefined);
  }
}

function maybeRestoreGoalAfterMidTurnYieldWithdraw(
  session: CodexBridgeSession,
): void {
  const turnId = session.goalPausedForYieldTurnId;
  const codexThreadId = session.codexThreadId;
  const connection = session.connection;

  if (
    !turnId ||
    !codexThreadId ||
    !connection ||
    connection.exited ||
    session.closing ||
    !session.openCodexTurnIds.has(turnId)
  ) {
    return;
  }

  session.goalPausedForYieldTurnId = null;
  void yieldGoalPauseStore.clear(codexThreadId).catch(() => undefined);

  if (session.codexGoalStatus !== "paused") {
    return;
  }

  void connection
    .request({
      method: "thread/goal/set",
      params: { threadId: codexThreadId, status: "active" },
      resultSchema: z.object({ goal: codexGoalSchema }),
      timeoutMs: yieldGoalRpcTimeoutMs(),
    })
    .then(({ goal }) => {
      session.codexGoalStatus = goal.status;
    })
    .catch(() => undefined);
}

function withdrawYieldExchange(session: CodexBridgeSession): void {
  session.yieldExchange?.withdraw();
  maybeRestoreGoalAfterMidTurnYieldWithdraw(session);
}

async function resumeYieldPausedCodexGoalAfterTurnStart(
  session: CodexBridgeSession,
  connection: CodexAppServerConnection,
  codexThreadId: string,
): Promise<void> {
  try {
    if (!(await yieldGoalPauseStore.has(codexThreadId))) {
      return;
    }

    await yieldGoalPauseStore.clear(codexThreadId);

    const timeoutMs = yieldGoalRpcTimeoutMs();

    const { goal } = await connection.request({
      method: "thread/goal/get",
      params: { threadId: codexThreadId },
      resultSchema: z.object({ goal: codexGoalSchema.nullable() }),
      timeoutMs,
    });

    if (goal?.status !== "paused") {
      session.codexGoalStatus = goal?.status ?? null;

      return;
    }

    const updated = await connection.request({
      method: "thread/goal/set",
      params: { threadId: codexThreadId, status: "active" },
      resultSchema: z.object({ goal: codexGoalSchema }),
      timeoutMs,
    });

    session.codexGoalStatus = updated.goal.status;
  } catch {
    return;
  }
}

const codexCompactionItemSchema = z
  .object({
    threadId: z.string(),
    item: z.object({ type: z.literal("contextCompaction") }).passthrough(),
  })
  .passthrough();

async function readInstructionContext(
  codexThreadId: string,
): Promise<InstructionSectionDigests | null> {
  if (instructionContextStore === null) {
    return null;
  }

  try {
    return await instructionContextStore.read(codexThreadId);
  } catch (error) {
    process.stderr.write(
      `Could not read which Omnyo instructions codex thread ${codexThreadId} holds; its next turn resends them in full: ${describeCodexLaunchError(error)}\n`,
    );

    return null;
  }
}

async function recordInstructionContext(
  session: CodexBridgeSession,
  sections: InstructionSectionDigests,
): Promise<void> {
  session.instructionsInContext = sections;
  const codexThreadId = session.codexThreadId;

  if (instructionContextStore === null || codexThreadId === null) {
    return;
  }

  try {
    await instructionContextStore.write(codexThreadId, sections);
  } catch (error) {
    process.stderr.write(
      `Could not save which Omnyo instructions codex thread ${codexThreadId} holds: ${describeCodexLaunchError(error)}\n`,
    );
  }
}

async function refreshInstructionsBeforeTurn(
  session: CodexBridgeSession,
  connection: CodexAppServerConnection,
  codexThreadId: string,
  instructions: string | undefined,
): Promise<void> {
  if (session.construction.instructionMode !== "append") {
    return;
  }

  const message = instructionRefreshMessage(
    session.instructionsInContext,
    instructions,
  );

  if (message === null) {
    return;
  }

  try {
    await connection.request({
      method: "thread/inject_items",
      params: {
        threadId: codexThreadId,
        items: [
          {
            type: "message",
            role: "developer",
            content: [{ type: "input_text", text: message }],
          },
        ],
      },
      resultSchema: ignoredChildResultSchema,
      timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
    });
  } catch (error) {
    process.stderr.write(
      `Could not send updated Omnyo instructions to codex thread ${codexThreadId}; this turn keeps the earlier ones and the next turn retries: ${describeCodexLaunchError(error)}\n`,
    );

    return;
  }

  await recordInstructionContext(
    session,
    digestInstructionSections(instructions),
  );
}

const LEGACY_BRIDGE_MINTED_ID_PATTERN = /^bt[0-9a-f]{8}-\d+-/;

function stripLegacyBridgeIdPrefix(id: string): string {
  const match = LEGACY_BRIDGE_MINTED_ID_PATTERN.exec(id);

  return match ? id.slice(match[0].length) : id;
}

function currentSession(
  appThreadId: string,
  serial: number,
): CodexBridgeSession | undefined {
  const session = sessionsByOmnyoThreadId.get(appThreadId);

  if (!session || session.serial !== serial || session.closing) {
    return undefined;
  }

  return session;
}

function resolveSharedSession(
  shared: SharedCodexAppServer,
  threadId: string,
): CodexBridgeSession | undefined {
  const direct = shared.threadLifecycle.getOwner(threadId);

  if (direct && !direct.closing) {
    return direct;
  }

  let current: string | undefined = threadId;
  const visited = new Set<string>();

  while (current !== undefined && !visited.has(current)) {
    visited.add(current);
    const parent = shared.subagentToRootCodexThreadId.get(current);

    if (parent === undefined) {
      break;
    }

    const owner = shared.threadLifecycle.getOwner(parent);

    if (owner && !owner.closing) {
      return owner;
    }

    current = parent;
  }

  return undefined;
}

function clearSubagentLinksForRoot(
  shared: SharedCodexAppServer,
  rootCodexThreadIds: ReadonlySet<string>,
): void {
  if (rootCodexThreadIds.size === 0) {
    return;
  }

  for (const [subagentId, parentId] of shared.subagentToRootCodexThreadId) {
    if (
      rootCodexThreadIds.has(subagentId) ||
      rootCodexThreadIds.has(parentId)
    ) {
      shared.subagentToRootCodexThreadId.delete(subagentId);
    }
  }
}

function recordSharedSubagentLinks(
  shared: SharedCodexAppServer,
  method: string,
  params: unknown,
): void {
  if (typeof params !== "object" || params === null) {
    return;
  }

  if (method === "thread/started") {
    const parsed = codexThreadStartedNotificationSchema.safeParse(params);

    if (parsed.success && parsed.data.thread.parentThreadId) {
      shared.subagentToRootCodexThreadId.set(
        parsed.data.thread.id,
        parsed.data.thread.parentThreadId,
      );
    }

    return;
  }

  if (method !== "item/started" && method !== "item/completed") {
    return;
  }

  const record = params as { threadId?: unknown; item?: unknown };

  if (
    typeof record.threadId !== "string" ||
    record.threadId.length === 0 ||
    typeof record.item !== "object" ||
    record.item === null
  ) {
    return;
  }

  const item = record.item as {
    agentThreadId?: unknown;
    receiverThreadIds?: unknown;
  };

  if (
    typeof item.agentThreadId === "string" &&
    item.agentThreadId.length > 0 &&
    item.agentThreadId !== record.threadId
  ) {
    shared.subagentToRootCodexThreadId.set(item.agentThreadId, record.threadId);
  }

  if (Array.isArray(item.receiverThreadIds)) {
    for (const receiverId of item.receiverThreadIds) {
      if (
        typeof receiverId === "string" &&
        receiverId.length > 0 &&
        receiverId !== record.threadId
      ) {
        shared.subagentToRootCodexThreadId.set(receiverId, record.threadId);
      }
    }
  }
}

function extractNotificationThreadId(
  params: unknown,
): string | null | undefined {
  if (
    typeof params !== "object" ||
    params === null ||
    !("threadId" in params)
  ) {
    return undefined;
  }

  const value = (params as { threadId?: unknown }).threadId;

  if (value === null) {
    return null;
  }

  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function notificationItemType(params: unknown): unknown {
  if (typeof params !== "object" || params === null || !("item" in params))
    return;
  const { item } = params;

  return typeof item === "object" && item !== null && "type" in item
    ? item.type
    : undefined;
}

function dispatchSessionNotification(
  session: CodexBridgeSession,
  method: string,
  params: unknown,
): void {
  if (session.readingSavedProvider || session.closing) {
    return;
  }

  if (method === "thread/started") {
    session.threadStartedAt ??= performance.now();
  }

  if (
    traceHandoffs &&
    (method === "rawResponseItem/completed" || method === "item/completed")
  ) {
    traceCodexNotification(method, params);
  }

  if (session.pooled && method === "rawResponseItem/completed") {
    const type = notificationItemType(params);

    if (
      (type === "function_call_output" || type === "custom_tool_call_output") &&
      typeof params === "object" &&
      params !== null &&
      "item" in params &&
      typeof params.item === "object" &&
      params.item !== null &&
      "output" in params.item &&
      Array.isArray(params.item.output) &&
      "threadId" in params &&
      params.threadId ===
        currentSession(session.appThreadId, session.serial)?.codexThreadId &&
      params.item.output.some(
        (part) =>
          typeof part === "object" &&
          part !== null &&
          "type" in part &&
          part.type === "input_image",
      )
    ) {
      sendNotification(experimental_PROVIDER_TOOL_IMAGE_READY_METHOD, {
        threadId: session.appThreadId,
        readyAtMs: Date.now(),
      });
    }
  }

  const appThreadId = session.appThreadId;
  const serial = session.serial;

  session.notifications = session.notifications
    .then(() => handleChildNotification(appThreadId, serial, method, params))
    .catch((error: unknown) => {
      sendNotification(BRIDGE_NOTIFICATION_METHODS.error, {
        threadId: appThreadId,
        message: describeCodexLaunchError(error),
      });
    });
}

function dispatchSessionRequest(
  session: CodexBridgeSession,
  method: string,
  params: unknown,
  responder: CodexAppServerRequestResponder,
): void {
  if (
    method === BRIDGE_INBOUND_REQUEST_METHODS.toolCall &&
    typeof params === "object" &&
    params !== null &&
    "tool" in params &&
    params.tool === YIELD_UNTIL
  ) {
    session.notifications = session.notifications
      .then(() => {
        handleChildRequest(
          session.appThreadId,
          session.serial,
          method,
          params,
          responder,
        );
      })
      .catch((error: unknown) => {
        withdrawYieldExchange(session);
        responder.error(
          BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
          describeCodexLaunchError(error),
        );
      });

    return;
  }

  handleChildRequest(
    session.appThreadId,
    session.serial,
    method,
    params,
    responder,
  );
}

function handleSharedNotification(
  shared: SharedCodexAppServer,
  method: string,
  params: unknown,
): void {
  if (method === "thread/closed") {
    const closedThreadId = extractNotificationThreadId(params);

    if (typeof closedThreadId === "string") {
      const observation = shared.threadLifecycle.onThreadClosed(closedThreadId);

      switch (observation.kind) {
        case "confirmed-close":
          clearSubagentLinksForRoot(shared, new Set([closedThreadId]));

          return;
        case "unsolicited-close":
          clearSubagentLinksForRoot(shared, new Set([closedThreadId]));

          if (!observation.owner.closing) {
            observation.owner.rebuildBeforeNextTurn ??= {
              reason:
                "codex closed the thread; the session was restored from its rollout.",
              forceFreshProcess: false,
            };
            dispatchSessionNotification(observation.owner, method, params);
          }

          return;
        case "untracked":
          break;
      }
    }
  }

  recordSharedSubagentLinks(shared, method, params);

  if (method === "thread/started") {
    const parsed = codexThreadStartedNotificationSchema.safeParse(params);

    if (!parsed.success) {
      return;
    }

    const threadId = parsed.data.thread.id;
    const parentThreadId = parsed.data.thread.parentThreadId;

    if (parentThreadId) {
      const target = resolveSharedSession(shared, parentThreadId);

      if (target) {
        dispatchSessionNotification(target, method, params);
      }

      return;
    }

    if (shared.threadLifecycle.isClosing(threadId)) {
      return;
    }

    const existing = shared.threadLifecycle.getOwner(threadId);

    if (existing) {
      if (!existing.closing) {
        dispatchSessionNotification(existing, method, params);
      }

      return;
    }

    const starting = shared.activeStartingSession;

    if (starting && !starting.closing) {
      shared.threadLifecycle.beginOpening(threadId, starting);
      dispatchSessionNotification(starting, method, params);
    }

    return;
  }

  const threadId = extractNotificationThreadId(params);

  if (
    GLOBAL_CODEX_NOTIFICATIONS.has(method) ||
    (method === "warning" && (threadId === null || threadId === undefined))
  ) {
    for (const session of shared.attachedSessions) {
      dispatchSessionNotification(session, method, params);
    }

    return;
  }

  if (typeof threadId !== "string") {
    return;
  }

  if (shared.threadLifecycle.isClosing(threadId)) {
    return;
  }

  const target = resolveSharedSession(shared, threadId);

  if (target) {
    dispatchSessionNotification(target, method, params);

    return;
  }

  const starting = shared.activeStartingSession;

  if (
    starting !== null &&
    !starting.closing &&
    !shared.threadLifecycle.has(threadId) &&
    !shared.subagentToRootCodexThreadId.has(threadId)
  ) {
    shared.threadLifecycle.beginOpening(threadId, starting);
    dispatchSessionNotification(starting, method, params);
  }
}

function markSharedDraining(
  shared: SharedCodexAppServer,
  reason: "footprint" | "token-expiry",
): void {
  if (shared.lifecycle.state !== "active") {
    return;
  }

  shared.lifecycle = { state: "draining", reason };

  if (sharedConnectionsByPoolKey.get(shared.key) === shared) {
    sharedConnectionsByPoolKey.delete(shared.key);
  }
}

function killSharedConnection(shared: SharedCodexAppServer): Promise<void> {
  if (
    shared.lifecycle.state === "closing" &&
    shared.lifecycle.killPromise !== null
  ) {
    return shared.lifecycle.killPromise;
  }

  const killPromise = Promise.resolve(shared.connection.kill()).catch(
    () => undefined,
  );

  shared.lifecycle = { state: "closing", killPromise };

  if (sharedConnectionsByPoolKey.get(shared.key) === shared) {
    sharedConnectionsByPoolKey.delete(shared.key);
  }

  return killPromise;
}

function isSessionIdle(session: CodexBridgeSession): boolean {
  return (
    !session.closing &&
    !session.readingSavedProvider &&
    session.openCodexTurnIds.size === 0 &&
    session.responseOpenedTurns.size === 0 &&
    session.unopenedCompactionDispatches.length === 0
  );
}

function hasOtherActiveSharedConnection(shared: SharedCodexAppServer): boolean {
  for (const other of activeSharedConnections) {
    if (
      other !== shared &&
      other.key === shared.key &&
      other.lifecycle.state === "active" &&
      !other.connection.exited
    ) {
      return true;
    }
  }

  return false;
}

function shouldKeepEmptySharedConnectionAlive(
  shared: SharedCodexAppServer,
  keepConnectionAlive: boolean,
): boolean {
  if (
    !keepConnectionAlive ||
    shared.lifecycle.state !== "active" ||
    shared.connection.exited ||
    !activeSharedConnections.has(shared)
  ) {
    return false;
  }

  if (sharedConnectionsByPoolKey.get(shared.key) === shared) {
    return true;
  }

  if (hasOtherActiveSharedConnection(shared)) {
    return false;
  }

  sharedConnectionsByPoolKey.set(shared.key, shared);

  return true;
}

function detachSessionFromShared(
  session: CodexBridgeSession,
  options: { keepConnectionAlive: boolean },
): Promise<void> {
  const shared = session.sharedConnection;

  if (shared === null) {
    return Promise.resolve();
  }

  const ownedIds = shared.threadLifecycle.ownedCodexThreadIds(session);
  session.sharedConnection = null;
  session.connection = null;
  shared.attachedSessions.delete(session);

  if (shared.activeStartingSession === session) {
    shared.activeStartingSession = null;
  }

  if (ownedIds.length > 0) {
    clearSubagentLinksForRoot(shared, new Set(ownedIds));
  }

  if (shared.lifecycle.state === "closing" || shared.connection.exited) {
    return shared.lifecycle.state === "closing"
      ? (shared.lifecycle.killPromise ?? Promise.resolve())
      : Promise.resolve();
  }

  if (
    shared.attachedSessions.size === 0 &&
    !shouldKeepEmptySharedConnectionAlive(shared, options.keepConnectionAlive)
  ) {
    return killSharedConnection(shared);
  }

  const closePromise =
    ownedIds.length > 0
      ? Promise.all(
          ownedIds.map((codexId) =>
            shared.threadLifecycle.beginClose(
              codexId,
              session,
              shared.connection,
            ),
          ),
        ).then(() => undefined)
      : Promise.resolve();

  if (shared.attachedSessions.size > 0) {
    return closePromise.then(() => {
      void maybeRecycleIdleSharedConnection(shared);
    });
  }

  return closePromise;
}

function areAllAttachedSessionsIdle(shared: SharedCodexAppServer): boolean {
  for (const session of shared.attachedSessions) {
    if (!isSessionIdle(session)) {
      return false;
    }
  }

  return true;
}

async function recycleSharedConnection(
  shared: SharedCodexAppServer,
): Promise<void> {
  if (shared.lifecycle.state !== "closing") {
    shared.lifecycle = { state: "closing", killPromise: null };
  }

  if (sharedConnectionsByPoolKey.get(shared.key) === shared) {
    sharedConnectionsByPoolKey.delete(shared.key);
  }

  const sessions = [...shared.attachedSessions];

  const recycleExitPromise = (async () => {
    await Promise.allSettled(
      sessions.flatMap((session) =>
        shared.threadLifecycle
          .ownedCodexThreadIds(session)
          .map((codexId) =>
            shared.threadLifecycle.beginClose(
              codexId,
              session,
              shared.connection,
            ),
          ),
      ),
    );

    await killSharedConnection(shared);
  })();

  for (const session of sessions) {
    if (session.sharedConnection === shared) {
      const existingExit = session.previousChildExit;
      session.previousChildExit =
        existingExit === null
          ? recycleExitPromise
          : Promise.all([existingExit, recycleExitPromise]).then(
              () => undefined,
            );
      session.sharedConnection = null;
      session.connection = null;
    }
  }

  shared.attachedSessions.clear();
  shared.subagentToRootCodexThreadId.clear();

  await recycleExitPromise;
}

async function maybeDrainBloatedSharedConnection(
  shared: SharedCodexAppServer,
): Promise<void> {
  const drainThreshold = readCodexBusyDrainBytes();

  if (
    drainThreshold === null ||
    shared.lifecycle.state !== "active" ||
    shared.connection.exited ||
    shared.attachedSessions.size === 0 ||
    shared.activeStartingSession !== null ||
    shared.footprintCheckInFlight ||
    !activeSharedConnections.has(shared)
  ) {
    return;
  }

  const now = Date.now();

  if (
    shared.lastFootprintCheckAtMs > 0 &&
    now - shared.lastFootprintCheckAtMs < CODEX_IDLE_RECYCLE_CHECK_INTERVAL_MS
  ) {
    return;
  }

  const pid = shared.connection.pid;

  if (pid === undefined) {
    return;
  }

  shared.lastFootprintCheckAtMs = now;
  shared.footprintCheckInFlight = true;
  let shouldRecycleNow = false;

  try {
    const footprintBytes = await readProcessFootprintBytes(pid);
    shared.lastFootprintBytes = footprintBytes;

    if (
      footprintBytes === null ||
      footprintBytes <= drainThreshold ||
      shared.lifecycle.state !== "active" ||
      shared.connection.exited ||
      !activeSharedConnections.has(shared)
    ) {
      return;
    }

    markSharedDraining(shared, "footprint");

    for (const sibling of [...shared.attachedSessions]) {
      if (sibling !== shared.activeStartingSession && isSessionIdle(sibling)) {
        void detachSessionFromShared(sibling, { keepConnectionAlive: true });
      }
    }

    const lifecycleAfterDrain = (shared as SharedCodexAppServer).lifecycle
      .state;

    shouldRecycleNow =
      lifecycleAfterDrain === "draining" &&
      !shared.connection.exited &&
      shared.activeStartingSession === null &&
      areAllAttachedSessionsIdle(shared);
  } finally {
    shared.footprintCheckInFlight = false;
  }

  if (shouldRecycleNow) {
    await maybeRecycleIdleSharedConnection(shared);
  }
}

async function maybeRecycleIdleSharedConnection(
  shared: SharedCodexAppServer,
): Promise<void> {
  if (
    shared.lifecycle.state === "closing" ||
    shared.connection.exited ||
    shared.activeStartingSession !== null ||
    shared.footprintCheckInFlight
  ) {
    return;
  }

  if (!areAllAttachedSessionsIdle(shared)) {
    void maybeDrainBloatedSharedConnection(shared);

    return;
  }

  if (shared.lifecycle.state === "draining") {
    shared.footprintCheckInFlight = true;

    try {
      if (
        shared.lifecycle.state !== "draining" ||
        shared.connection.exited ||
        shared.activeStartingSession !== null ||
        !areAllAttachedSessionsIdle(shared)
      ) {
        return;
      }

      await recycleSharedConnection(shared);
    } finally {
      shared.footprintCheckInFlight = false;
    }

    return;
  }

  const threshold = readCodexIdleRecycleBytes();

  if (threshold === null) {
    return;
  }

  const now = Date.now();

  if (
    shared.lastFootprintCheckAtMs > 0 &&
    now - shared.lastFootprintCheckAtMs < CODEX_IDLE_RECYCLE_CHECK_INTERVAL_MS
  ) {
    return;
  }

  const pid = shared.connection.pid;

  if (pid === undefined) {
    return;
  }

  shared.lastFootprintCheckAtMs = now;
  shared.footprintCheckInFlight = true;

  try {
    const footprintBytes = await readProcessFootprintBytes(pid);
    shared.lastFootprintBytes = footprintBytes;

    if (
      footprintBytes === null ||
      footprintBytes <= threshold ||
      shared.lifecycle.state !== "active" ||
      shared.connection.exited ||
      shared.activeStartingSession !== null ||
      !areAllAttachedSessionsIdle(shared)
    ) {
      return;
    }

    await recycleSharedConnection(shared);
  } finally {
    shared.footprintCheckInFlight = false;
  }
}

function acquireSharedConnection(
  poolKey: string,
  envVars: Readonly<Record<string, string>> | undefined,
): SharedCodexAppServer {
  const incomingTokenExpiresAtMs = readPoolTokenExpiresAt(
    appServerLaunchEnv(envVars)[CODEX_POOL_AUTH_TOKEN_ENV],
  );

  const maxThreads = readCodexMaxThreadsPerSharedAppServer();
  const now = Date.now();

  const isExpiringSoon = (candidate: SharedCodexAppServer): boolean =>
    candidate.poolTokenExpiresAtMs !== null &&
    incomingTokenExpiresAtMs !== null &&
    incomingTokenExpiresAtMs > candidate.poolTokenExpiresAtMs &&
    now >= candidate.poolTokenExpiresAtMs - POOL_TOKEN_REBUILD_MARGIN_MS;

  const preferred = sharedConnectionsByPoolKey.get(poolKey);
  const candidates: SharedCodexAppServer[] = [];

  if (preferred !== undefined) {
    candidates.push(preferred);
  }

  for (const candidate of activeSharedConnections) {
    if (candidate !== preferred && candidate.key === poolKey) {
      candidates.push(candidate);
    }
  }

  let best: SharedCodexAppServer | null = null;
  const idleRecycleBytes = readCodexIdleRecycleBytes();

  for (const candidate of candidates) {
    if (candidate.lifecycle.state !== "active" || candidate.connection.exited) {
      continue;
    }

    if (
      idleRecycleBytes !== null &&
      candidate.lastFootprintBytes !== null &&
      candidate.lastFootprintBytes > idleRecycleBytes
    ) {
      continue;
    }

    if (isExpiringSoon(candidate)) {
      markSharedDraining(candidate, "token-expiry");

      if (candidate.attachedSessions.size === 0) {
        void killSharedConnection(candidate);
      }

      continue;
    }

    if (candidate.attachedSessions.size >= maxThreads) {
      continue;
    }

    if (
      best === null ||
      candidate.attachedSessions.size < best.attachedSessions.size
    ) {
      best = candidate;
    }
  }

  if (best !== null) {
    sharedConnectionsByPoolKey.set(poolKey, best);

    return best;
  }

  let shared!: SharedCodexAppServer;

  const connection = spawnChildConnection({
    envVars,
    recordThreadId: null,
    onNotification: (method, params) => {
      handleSharedNotification(shared, method, params);
    },
    onRequest: (method, params, responder) => {
      const threadId = extractNotificationThreadId(params);

      const target =
        typeof threadId === "string"
          ? resolveSharedSession(shared, threadId)
          : undefined;

      if (!target || target.closing || target.readingSavedProvider) {
        responder.error(
          BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
          "codex session is no longer current",
        );

        return;
      }

      dispatchSessionRequest(target, method, params, responder);
    },
    onExit: (info) => {
      if (shared.lifecycle.state !== "closing") {
        shared.lifecycle = { state: "closing", killPromise: null };
      }

      activeSharedConnections.delete(shared);

      if (activeSharedConnections.size === 0) {
        clearPeriodicFootprintCheckTimer();
      }

      if (sharedConnectionsByPoolKey.get(shared.key) === shared) {
        sharedConnectionsByPoolKey.delete(shared.key);
      }

      const sessions = [...shared.attachedSessions];
      shared.attachedSessions.clear();
      shared.threadLifecycle.onConnectionExited();
      shared.subagentToRootCodexThreadId.clear();
      shared.activeStartingSession = null;

      for (const session of sessions) {
        if (session.sharedConnection === shared) {
          session.sharedConnection = null;
        }

        if (session.readingSavedProvider) {
          continue;
        }

        void session.notifications.then(() =>
          handleChildExit(session.appThreadId, session.serial, info),
        );
      }
    },
  });

  const initPromise = initializeChild(connection).catch((error: unknown) => {
    void killSharedConnection(shared);
    throw error;
  });

  shared = {
    key: poolKey,
    connection,
    initPromise,
    attachedSessions: new Set(),
    sandboxReads: new Map(),
    sandboxCache: new Map(),
    threadLifecycle: new SharedThreadLifecycleRegistry(),
    subagentToRootCodexThreadId: new Map(),
    activeStartingSession: null,
    startMutex: Promise.resolve(),
    lastFootprintCheckAtMs: 0,
    lastFootprintBytes: null,
    footprintCheckInFlight: false,
    poolTokenExpiresAtMs: incomingTokenExpiresAtMs,
    lifecycle: { state: "active" },
  };

  sharedConnectionsByPoolKey.set(poolKey, shared);
  activeSharedConnections.add(shared);
  ensurePeriodicFootprintCheckTimer();

  return shared;
}

function withSharedStartMutex<T>(
  shared: SharedCodexAppServer,
  fn: () => Promise<T>,
): Promise<T> {
  const result = shared.startMutex.then(fn, fn);
  shared.startMutex = result.then(
    () => undefined,
    () => undefined,
  );

  return result;
}

function releaseSession(
  session: CodexBridgeSession,
  options?: { keepSharedConnectionAlive?: boolean },
): Promise<void> {
  if (session.releasePromise !== null) {
    return session.releasePromise;
  }

  session.closing = true;
  session.abortController.abort();
  clearReconnectWatchdog(session);
  session.urlElicitations.clearAll();

  if (sessionsByOmnyoThreadId.get(session.appThreadId) === session) {
    sessionsByOmnyoThreadId.delete(session.appThreadId);
  }

  const previousChildExit = session.previousChildExit;
  session.previousChildExit = null;

  let currentChildExit: Promise<void>;

  if (session.constructionSettled !== null) {
    const constructionSettled = session.constructionSettled;

    if (session.sharedConnection !== null) {
      const shared = session.sharedConnection;
      shared.attachedSessions.delete(session);

      if (shared.activeStartingSession === session) {
        shared.activeStartingSession = null;
      }

      if (
        shared.attachedSessions.size === 0 &&
        !shouldKeepEmptySharedConnectionAlive(
          shared,
          options?.keepSharedConnectionAlive === true,
        )
      ) {
        currentChildExit = Promise.all([
          killSharedConnection(shared),
          constructionSettled,
        ]).then(() => undefined);
      } else {
        currentChildExit = Promise.race([
          constructionSettled,
          delay(THREAD_UNSUBSCRIBE_TIMEOUT_MS),
        ]).then(() => {
          if (
            shared.lifecycle.state === "draining" &&
            areAllAttachedSessionsIdle(shared)
          ) {
            void maybeRecycleIdleSharedConnection(shared);
          }
        });
      }
    } else {
      const killPromise = session.connection?.kill() ?? Promise.resolve();
      session.connection = null;
      currentChildExit = Promise.all([killPromise, constructionSettled]).then(
        () => undefined,
      );
    }
  } else {
    currentChildExit =
      session.sharedConnection !== null
        ? detachSessionFromShared(session, {
            keepConnectionAlive: options?.keepSharedConnectionAlive === true,
          })
        : (session.connection?.kill() ?? Promise.resolve());

    session.connection = null;
  }

  const releasePromise =
    previousChildExit === null
      ? currentChildExit
      : Promise.all([previousChildExit, currentChildExit]).then(
          () => undefined,
        );

  session.releasePromise = releasePromise;

  return releasePromise;
}

const codexProviderOptionsSchema = z
  .object({
    memoryEnabled: z.boolean().optional(),
    providerSubagentsEnabled: z.boolean().optional(),
    additionalWorkspaceWriteRoots: z.array(z.string()).optional(),
  })
  .passthrough();

interface DecodedCodexOptions {
  sessionOptions: CodexSessionOptions;
  additionalWorkspaceWriteRoots: string[];
  daybreak: boolean | null;
}

function decodeCodexOptions(
  options: BridgeExecutionOptions,
): DecodedCodexOptions {
  rejectAmbientConfinement(options.providerOptions);
  rejectAmbientConfinement(options);

  const decoded = codexProviderOptionsSchema.parse(
    options.providerOptions ?? {},
  );

  return {
    sessionOptions: {
      ...options,
      ...(decoded.memoryEnabled !== undefined
        ? { memoryEnabled: decoded.memoryEnabled }
        : {}),
      ...(decoded.providerSubagentsEnabled !== undefined
        ? { providerSubagentsEnabled: decoded.providerSubagentsEnabled }
        : {}),
    },
    additionalWorkspaceWriteRoots: decoded.additionalWorkspaceWriteRoots ?? [],
    daybreak: requestedDaybreak(options),
  };
}

function requestedDaybreak(options: BridgeExecutionOptions): boolean | null {
  const requested = options.sessionOptions?.[CODEX_DAYBREAK_OPTION_ID];

  return typeof requested === "boolean" ? requested : null;
}

function environmentHash(
  envVars: Readonly<Record<string, string>> | undefined,
): string {
  const entries = normalizePoolTokenEnvEntries(
    Object.entries(envVars ?? {}).sort(([left], [right]) =>
      left.localeCompare(right),
    ),
  );

  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

function constructionSignature(
  cwd: string,
  sessionOptions: CodexSessionOptions,
  envHash: string,
): string {
  return JSON.stringify({
    cwd,
    memoryEnabled: sessionOptions.memoryEnabled ?? null,
    providerSubagentsEnabled: sessionOptions.providerSubagentsEnabled ?? null,
    envHash,
  });
}

function clearReconnectWatchdog(session: CodexBridgeSession): void {
  if (session.reconnectWatchdog === null) {
    return;
  }

  clearTimeout(session.reconnectWatchdog.timer);
  session.reconnectWatchdog = null;
}

function armReconnectWatchdog(
  session: CodexBridgeSession,
  delta: Extract<ThreadDelta, { kind: "provider.error" }>,
): void {
  if (session.closing || session.openCodexTurnIds.size === 0) {
    return;
  }

  clearReconnectWatchdog(session);
  const appThreadId = session.appThreadId;
  const serial = session.serial;

  const timer = setTimeout(() => {
    failStalledReconnectTurn(appThreadId, serial);
  }, RECONNECT_WATCHDOG_TIMEOUT_MS);

  timer.unref?.();
  session.reconnectWatchdog = {
    timer,
    detail: delta.detail,
    errorInfo: delta.errorInfo,
  };
}

function failStalledReconnectTurn(appThreadId: string, serial: number): void {
  const session = currentSession(appThreadId, serial);

  if (!session) {
    return;
  }

  const watchdog = session.reconnectWatchdog;
  session.reconnectWatchdog = null;
  const openTurnIds = [...session.openCodexTurnIds];

  if (openTurnIds.length === 0) {
    return;
  }

  const timeoutSeconds = Math.round(RECONNECT_WATCHDOG_TIMEOUT_MS / 1_000);
  const timeoutNote = `Codex reconnect stalled with no response for ${timeoutSeconds}s.`;

  const detail = watchdog?.detail
    ? `${watchdog.detail}\n${timeoutNote}`
    : timeoutNote;

  for (const codexTurnId of openTurnIds) {
    session.stalledTurnIds.add(codexTurnId);

    const terminalErrorDelta: Extract<ThreadDelta, { kind: "provider.error" }> =
      {
        kind: "provider.error",
        message: "Provider error",
        detail,
        willRetry: false,
        ...(watchdog?.errorInfo !== undefined
          ? { errorInfo: watchdog.errorInfo }
          : {}),
        providerTurnId: codexTurnId,
      };

    sendThreadDeltas(session, [
      terminalErrorDelta,
      {
        kind: "turn.boundary",
        providerTurnId: codexTurnId,
        status: "failed",
        error: { message: detail },
        providerCheckpointId: codexTurnId,
      },
    ]);
    emitTerminalAccountErrorHint(session, terminalErrorDelta);

    if (session.codexThreadId !== null) {
      void requestCodexTurnInterrupt(
        session,
        session.codexThreadId,
        codexTurnId,
      );
    }
  }

  if (session.codexThreadId !== null) {
    sendThreadDeltas(
      session,
      session.translator.clearExitedChildThreadState({
        providerThreadId: session.codexThreadId,
      }),
    );
  }

  if (session.rebuildBeforeNextTurn === null) {
    session.rebuildBeforeNextTurn = {
      reason:
        "codex session restarted after a stalled reconnect so a fresh connection can take effect.",
      forceFreshProcess: true,
    };
  }
}

function sendThreadDeltas(
  session: CodexBridgeSession,
  deltas: readonly ThreadDelta[],
  yieldOrigin?: YieldOrigin,
): void {
  if (deltas.length === 0) {
    return;
  }

  const outDeltas: ThreadDelta[] = [];
  let publishedRateLimits = session.publishedRateLimits;

  for (const delta of deltas) {
    if (delta.kind === "input.accepted") {
      session.unopenedCompactionDispatches =
        session.unopenedCompactionDispatches.filter(
          (dispatch) => dispatch.clientRequestId !== delta.clientRequestId,
        );
    }

    if (delta.kind === "provider.rateLimits") {
      session.turnRateLimits = delta.rateLimits;

      if (isDeepStrictEqual(publishedRateLimits, delta.rateLimits)) continue;
      publishedRateLimits = delta.rateLimits;
    }

    if (delta.kind === "turn.open") {
      clearReconnectWatchdog(session);
      session.translator.resetRateLimits();
      session.turnRateLimits = null;
      session.quotaRecoveryAttempted = false;
      session.awaitingReplayedUsage = false;

      if (delta.providerTurnId !== undefined) {
        session.openCodexTurnIds.add(delta.providerTurnId);
      }
    }

    if (
      delta.kind === "item.open" ||
      delta.kind === "item.close" ||
      delta.kind === "item.outputDelta" ||
      delta.kind === "item.progress" ||
      delta.kind === "item.textDelta" ||
      delta.kind === "turn.diff" ||
      delta.kind === "context.compacted"
    ) {
      clearReconnectWatchdog(session);
    }

    if (delta.kind === "provider.error") {
      if (delta.willRetry === true) {
        armReconnectWatchdog(session, delta);
      } else {
        clearReconnectWatchdog(session);
      }
    }

    if (delta.kind === "turn.boundary") {
      clearReconnectWatchdog(session);

      if (delta.providerTurnId !== undefined) {
        session.openCodexTurnIds.delete(delta.providerTurnId);
        session.codexThreadIdsByTurnId.delete(delta.providerTurnId);
        session.urlElicitations.clearScope(`turn:${delta.providerTurnId}`);
        settleResponseOpenedTurn(session, delta.providerTurnId);
        const waiters = session.turnSettledWaiters.get(delta.providerTurnId);

        if (waiters !== undefined) {
          session.turnSettledWaiters.delete(delta.providerTurnId);

          for (const resolve of waiters) {
            resolve();
          }
        }
      }

      if (session.openCodexTurnIds.size === 0) {
        session.urlElicitations.clearScope(
          `epoch:${session.urlElicitationTurnEpoch}`,
        );
        session.urlElicitationTurnEpoch += 1;
      }
    }

    if (session.awaitingReplayedUsage) {
      if (delta.kind === "usage") {
        continue;
      }

      if (delta.kind === "contextWindow") {
        const { providerTurnId: _replayedTurnId, ...threadScoped } = delta;
        outDeltas.push(threadScoped);
        continue;
      }
    }

    outDeltas.push(delta);
  }

  if (outDeltas.length === 0) return;

  if (!session.identityAnnounced) {
    session.pendingPreIdentityDeltas.push(...outDeltas);

    return;
  }

  if (yieldOrigin) {
    sendNotification(THREAD_DELTA_NOTIFICATION_METHOD, {
      threadId: session.appThreadId,
      deltas: outDeltas,
      yieldOrigin,
    });
  } else {
    bridgeRuntime.sendThreadDeltas(session.appThreadId, outDeltas);
  }

  session.publishedRateLimits = publishedRateLimits;

  if (
    session.sharedConnection !== null &&
    session.openCodexTurnIds.size === 0 &&
    outDeltas.some((delta) => delta.kind === "turn.boundary")
  ) {
    if (
      session.sharedConnection.lifecycle.state === "draining" &&
      isSessionIdle(session)
    ) {
      const detachPromise = detachSessionFromShared(session, {
        keepConnectionAlive: false,
      });

      const existingExit = session.previousChildExit;
      session.previousChildExit =
        existingExit === null
          ? detachPromise
          : Promise.all([existingExit, detachPromise]).then(() => undefined);
    } else {
      void maybeRecycleIdleSharedConnection(session.sharedConnection);
    }
  }
}

function announceSessionIdentity(
  session: CodexBridgeSession,
  codexThreadId: string,
): void {
  if (session.codexThreadId === null) {
    session.codexThreadId = codexThreadId;
  }

  if (session.identityAnnounced) {
    return;
  }

  session.identityAnnounced = true;
  bridgeRuntime.sendThreadIdentity({
    threadId: session.appThreadId,
    providerThreadId: codexThreadId,
    sessionRestorable: true,
  });
  const buffered = session.pendingPreIdentityDeltas;
  session.pendingPreIdentityDeltas = [];
  sendThreadDeltas(session, buffered);
}

const codexThreadStartedNotificationSchema = z
  .object({
    thread: z
      .object({
        id: z.string().min(1),
        parentThreadId: z.string().nullish(),
      })
      .passthrough(),
  })
  .passthrough();

function toProviderRuntimeEvent(
  method: string,
  params: unknown,
): ProviderRuntimeEvent {
  return {
    jsonrpc: "2.0",
    method,
    ...(params !== undefined ? { params } : {}),
  } as ProviderRuntimeEvent;
}

function quotaExplainsFailure(quota: ProviderRateLimitState | null): boolean {
  const blockedWindows =
    quota?.windows.filter((window) => window.status === "blocked") ?? [];

  return (
    quota?.status === "blocked" &&
    (quota.kind !== "subscription-window" ||
      (blockedWindows.length > 0 &&
        blockedWindows.every(
          (window) =>
            window.resetsAtMs !== null && window.resetsAtMs > Date.now(),
        )))
  );
}

async function handleChildNotification(
  appThreadId: string,
  serial: number,
  method: string,
  params: unknown,
): Promise<void> {
  const session = currentSession(appThreadId, serial);

  if (!session) {
    return;
  }

  if (
    method === "item/autoApprovalReview/started" ||
    method === "item/autoApprovalReview/completed"
  ) {
    session.reviewTrace?.(method, params, session);

    return;
  }

  if (method === "thread/started") {
    const parsed = codexThreadStartedNotificationSchema.safeParse(params);

    if (parsed.success) {
      const thread = parsed.data.thread;

      if (
        thread.parentThreadId &&
        session.codexThreadId !== null &&
        thread.id !== session.codexThreadId
      ) {
        session.translator.observeChildThread(thread.id, thread.parentThreadId);

        return;
      }

      announceSessionIdentity(session, thread.id);
    }
  }

  if (method === "thread/closed" && session.sharedConnection === null) {
    const closedThreadId = extractNotificationThreadId(params);

    if (
      closedThreadId !== null &&
      closedThreadId !== undefined &&
      closedThreadId === session.codexThreadId &&
      session.rebuildBeforeNextTurn === null
    ) {
      session.rebuildBeforeNextTurn = {
        reason:
          "codex closed the thread; the session was restored from its rollout.",
        forceFreshProcess: false,
      };
    }
  }

  if (method === "thread/status/changed") {
    settleCompactionDispatchesWhenCodexIsNotRunning(session, params);
  }

  if (
    method === "item/completed" &&
    notificationItemType(params) === "contextCompaction"
  ) {
    const compaction = codexCompactionItemSchema.safeParse(params);

    if (
      compaction.success &&
      compaction.data.threadId === session.codexThreadId &&
      !sameInstructionSections(
        session.instructionsInContext ?? {},
        session.configuredInstructions,
      )
    ) {
      await recordInstructionContext(session, session.configuredInstructions);
    }
  }

  if (method !== "account/rateLimits/updated") {
    session.subAgentUnloader.observe(method, params);
  }

  const started =
    method === "turn/started"
      ? codexTurnNotificationPeekSchema.safeParse(params).data
      : undefined;

  const threadId =
    started?.threadId ??
    (method.startsWith("item/")
      ? extractNotificationThreadId(params)
      : undefined);

  if (threadId && session.codexThreadId && threadId !== session.codexThreadId) {
    const turnId =
      started?.turn.id ??
      (typeof params === "object" && params !== null && "turnId" in params
        ? params.turnId
        : undefined);

    if (typeof turnId === "string" && turnId.length > 0) {
      session.translator.observeChildThread(
        threadId,
        session.sharedConnection?.subagentToRootCodexThreadId.get(threadId) ??
          session.codexThreadId,
        turnId,
      );
    }
  }

  if (started) {
    session.codexThreadIdsByTurnId.set(started.turn.id, started.threadId);

    if (
      started.threadId === session.codexThreadId &&
      !session.stalledTurnIds.has(started.turn.id)
    ) {
      markResponseOpenedTurnNativelyStarted(session, started.turn.id);
    }
  }

  observeCodexGoalNotification(session, method, params);

  const yieldWasActive = session.yieldExchange?.isActive() ?? false;

  const yieldOrigin = session.yieldExchange?.observe(method, params);

  if (method === "turn/completed") {
    const completedTurn = codexTurnNotificationPeekSchema.safeParse(params);

    if (
      completedTurn.success &&
      completedTurn.data.threadId === session.codexThreadId &&
      completedTurn.data.turn.id === session.goalPausedForYieldTurnId
    ) {
      session.goalPausedForYieldTurnId = null;
    }
  } else if (yieldWasActive && !(session.yieldExchange?.isActive() ?? false)) {
    maybeRestoreGoalAfterMidTurnYieldWithdraw(session);
  }

  const translatedDeltas = session.translator.translateEvent(
    toProviderRuntimeEvent(method, params),
  );

  const deltas =
    session.stalledTurnIds.size === 0
      ? translatedDeltas
      : translatedDeltas.filter(
          (delta) =>
            !("providerTurnId" in delta) ||
            delta.providerTurnId === undefined ||
            !session.stalledTurnIds.has(delta.providerTurnId),
        );

  if (deltas.length === 0) {
    return;
  }

  const quotaFailure = deltas.some(
    (delta) =>
      delta.kind === "provider.error" &&
      delta.willRetry !== true &&
      delta.errorInfo?.category === "rate-limit",
  );

  if (
    quotaFailure &&
    !session.quotaRecoveryAttempted &&
    !quotaExplainsFailure(session.turnRateLimits)
  ) {
    session.quotaRecoveryAttempted = true;

    try {
      const snapshot =
        session.quotaRecoveryAllowed && session.connection !== null
          ? await session.connection.request({
              method: "account/rateLimits/read",
              params: { excludeResetCreditDetails: true },
              resultSchema: codexRateLimitReadResponseSchema,
              timeoutMs: RATE_LIMIT_RECOVERY_TIMEOUT_MS,
            })
          : null;

      if (currentSession(appThreadId, serial) !== session) return;
      sendThreadDeltas(session, session.translator.recoverRateLimits(snapshot));
    } catch {
      if (currentSession(appThreadId, serial) !== session) return;
      sendThreadDeltas(session, session.translator.recoverRateLimits(null));
    }

    if (currentSession(appThreadId, serial) !== session) return;
  }

  sendThreadDeltas(session, deltas, yieldOrigin);

  for (const delta of deltas) {
    if (delta.kind === "provider.error" && delta.willRetry !== true) {
      emitTerminalAccountErrorHint(session, delta);
    }
  }
}

function emitTerminalAccountErrorHint(
  session: CodexBridgeSession,
  delta: Extract<ThreadDelta, { kind: "provider.error" }>,
): void {
  const kind = classifyTerminalAccountError(delta);

  if (kind === null) {
    return;
  }

  const message = delta.detail ?? delta.message;
  session.rebuildBeforeNextTurn = {
    reason:
      kind === "authRequired"
        ? "codex session restarted after an authentication failure so a new login can take effect."
        : "codex session restarted after a rate limit so a refreshed account state can take effect.",
    forceFreshProcess: true,
  };
  sendNotification(BRIDGE_NOTIFICATION_METHODS.providerRecovery, {
    threadId: session.appThreadId,
    kind,
    message,
    retryable: false,
  });
}

const codexChildToolCallParamsSchema = z.object({
  threadId: z.string().min(1),
  turnId: z.union([z.string().min(1), z.null()]),
  callId: z.string().min(1),
  namespace: z.string().nullish(),
  tool: z.string().min(1),
  arguments: z.unknown(),
});

function normalizeCodexToolName(rawTool: string): string {
  const colonPrefix = `${OMNYO_CODEX_TOOL_NAMESPACE}::`;

  if (rawTool.startsWith(colonPrefix)) {
    return rawTool.slice(colonPrefix.length);
  }

  const dotPrefix = `${OMNYO_CODEX_TOOL_NAMESPACE}.`;

  if (rawTool.startsWith(dotPrefix)) {
    return rawTool.slice(dotPrefix.length);
  }

  return rawTool;
}

function handleChildRequest(
  appThreadId: string,
  serial: number,
  method: string,
  params: unknown,
  responder: CodexAppServerRequestResponder,
): void {
  const session = currentSession(appThreadId, serial);

  if (!session) {
    responder.error(
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      "codex session is no longer current",
    );

    return;
  }

  clearReconnectWatchdog(session);

  if (method === BRIDGE_INBOUND_REQUEST_METHODS.toolCall) {
    const parsed = codexChildToolCallParamsSchema.safeParse(params);

    if (!parsed.success) {
      withdrawYieldExchange(session);
      responder.error(
        BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
        `Invalid codex tool call params: ${parsed.error.message}`,
      );

      return;
    }

    let yieldOrigin: YieldOrigin | undefined;
    const normalizedTool = normalizeCodexToolName(parsed.data.tool);

    if (normalizedTool === YIELD_UNTIL) {
      const { turnId, threadId } = parsed.data;

      if (
        threadId === session.codexThreadId &&
        turnId !== null &&
        session.openCodexTurnIds.has(turnId) &&
        session.codexThreadIdsByTurnId.get(turnId) === threadId
      ) {
        yieldOrigin = session.yieldExchange?.take(parsed.data);
      }

      if (!yieldOrigin) {
        withdrawYieldExchange(session);
        responder.error(
          BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
          "yieldUntil requires a fresh native tool call on the current root turn",
        );

        return;
      }
    } else {
      withdrawYieldExchange(session);
    }

    void sendRuntimeRequest(BRIDGE_INBOUND_REQUEST_METHODS.toolCall, {
      ...(yieldOrigin ? { yieldOrigin } : {}),
      ...(session.catalogRevision !== undefined
        ? { catalogRevision: session.catalogRevision }
        : {}),
      providerThreadId: session.codexThreadId ?? parsed.data.threadId,
      threadId: session.appThreadId,
      turnId: parsed.data.turnId,
      callId: parsed.data.callId,
      tool: normalizedTool,
      arguments: parsed.data.arguments ?? {},
    })
      .then(async (result) => {
        if (yieldOrigin) session.yieldExchange?.replied(yieldOrigin, result);

        if (
          yieldOrigin &&
          isYieldingToolResponse(result) &&
          currentSession(appThreadId, serial) === session &&
          !session.closing &&
          session.connection !== null &&
          !session.connection.exited
        ) {
          await pauseActiveCodexGoalForYield(
            session,
            session.connection,
            yieldOrigin,
          );
        }

        if (traceHandoffs)
          traceCodexOutput("dynamic", parsed.data.threadId, parsed.data.callId);
        responder.result(result);
      })
      .catch((error: unknown) => {
        if (yieldOrigin) session.yieldExchange?.replied(yieldOrigin, null);
        responder.error(
          BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
          error instanceof Error ? error.message : String(error),
        );
      });

    return;
  }

  withdrawYieldExchange(session);

  const macOsPermission = extractCodexMacOsPermissionRequest({
    id: 0,
    method,
    params,
  });

  if (macOsPermission !== null) {
    sendThreadDeltas(session, [buildMacOsPermissionItemDelta(macOsPermission)]);
  }

  let decoded: DecodedInteractiveRequest | null;

  try {
    decoded = decodeCodexInteractiveRequest({ id: 0, method, params });
  } catch (error) {
    responder.error(
      BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
      error instanceof Error ? error.message : String(error),
    );

    return;
  }

  if (decoded === null) {
    responder.error(
      BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
      `Unhandled codex request "${method}"`,
    );

    return;
  }

  if (decoded.payload.kind === CODEX_MCP_ELICITATION_KIND) {
    const elicitation = parseCodexMcpElicitation(decoded.payload.data);

    if (elicitation.kind === "url") {
      const request = decoded;
      const scopeKey = urlElicitationScopeKey(session, request.turnId);

      void session.urlElicitations
        .dispatch({
          scopeKey,
          serverName: elicitation.serverName,
          url: elicitation.url,
          buildDecline: () => ({
            action: "decline",
            content: null,
            _meta: null,
          }),
          classifyResponse: (response) => response.action,
          requestPrompt: async () => {
            const enrichedRequest =
              await resolveCodexMcpElicitationAppIcon(request);

            if (currentSession(appThreadId, serial) !== session) {
              throw new Error("codex session is no longer current");
            }

            const [runtimeResult] = await Promise.allSettled([
              sendRuntimeRequest(
                BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
                {
                  providerThreadId:
                    session.codexThreadId ?? enrichedRequest.providerThreadId,
                  threadId: session.appThreadId,
                  turnId: enrichedRequest.turnId,
                  payload: enrichedRequest.payload,
                },
              ),
            ]);

            return buildCodexInteractiveResult(
              enrichedRequest.payload,
              runtimeResult,
            ) as CodexNativeMcpElicitationResponse;
          },
        })
        .then((result) => {
          responder.result(result);
        })
        .catch((error: unknown) => {
          responder.error(
            BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
            error instanceof Error ? error.message : String(error),
          );
        });

      return;
    }
  }

  void resolveCodexMcpElicitationAppIcon(decoded)
    .then(async (request) => {
      if (currentSession(appThreadId, serial) !== session) {
        throw new Error("codex session is no longer current");
      }

      const [runtimeResult] = await Promise.allSettled([
        sendRuntimeRequest(BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest, {
          providerThreadId: session.codexThreadId ?? request.providerThreadId,
          threadId: session.appThreadId,
          turnId: request.turnId,
          payload: request.payload,
        }),
      ]);

      responder.result(
        buildCodexInteractiveResult(request.payload, runtimeResult),
      );
    })
    .catch((error: unknown) => {
      responder.error(
        BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
        error instanceof Error ? error.message : String(error),
      );
    });
}

function buildMacOsPermissionItemDelta(
  request: CodexMacOsPermissionRequest,
): ThreadDelta {
  return {
    kind: "item.close",
    key: {
      providerItemId: `${request.item.approvalItemId}:macos-permission`,
    },
    status: "completed",
    item: {
      type: "extension",
      kind: CODEX_MACOS_PERMISSION_EXTENSION_KIND,
      payload: request.item,
    },
    presentation: macOsPermissionPresentation(
      summarizeCodexMacOsPermissions(request.item.permissions),
    ),
    providerTurnId: request.turnId,
  };
}

function handleChildExit(
  appThreadId: string,
  serial: number,
  info: CodexAppServerExitInfo,
): void {
  const session = currentSession(appThreadId, serial);

  if (!session) {
    return;
  }

  clearReconnectWatchdog(session);
  session.urlElicitations.clearAll();
  session.connection = null;

  const openTurnIds = [...session.openCodexTurnIds];
  const message = `codex app-server exited unexpectedly (code ${info.code ?? "null"}, signal ${info.signal ?? "null"})${info.stderrTail ? `: ${info.stderrTail}` : ""}`;
  sendThreadDeltas(
    session,
    openTurnIds.map((codexTurnId) => ({
      kind: "turn.boundary",
      providerTurnId: codexTurnId,
      status: "failed",
      error: { message },
    })),
  );
  session.openCodexTurnIds.clear();
  session.codexThreadIdsByTurnId.clear();

  for (const codexTurnId of [...session.responseOpenedTurns.keys()]) {
    settleResponseOpenedTurn(session, codexTurnId);
  }

  const unopenedCompactions = session.unopenedCompactionDispatches;
  session.unopenedCompactionDispatches = [];

  for (const dispatch of unopenedCompactions) {
    if (!dispatch.accepted) continue;
    settleUnopenedDispatch(session, dispatch, {
      status: "failed",
      error: { message },
    });
  }

  bridgeRuntime.emitSessionError({
    threadId: session.appThreadId,
    ...(session.codexThreadId !== null
      ? { providerThreadId: session.codexThreadId }
      : {}),
    message,
  });

  if (session.codexThreadId !== null) {
    sendThreadDeltas(
      session,
      session.translator.clearExitedChildThreadState({
        providerThreadId: session.codexThreadId,
      }),
    );
  }
}

function spawnChildConnection(callbacks: {
  legacyPoolProviderAdmissionV1?: LegacyPoolProviderAdmissionV1;
  envVars?: Readonly<Record<string, string>>;
  recordThreadId: string | null;
  onNotification: (method: string, params: unknown) => void;
  onRequest: (
    method: string,
    params: unknown,
    responder: CodexAppServerRequestResponder,
  ) => void;
  onExit: (info: CodexAppServerExitInfo) => void;
}): CodexAppServerConnection {
  const env = buildAppServerEnv(callbacks.envVars);
  const threadStorage = callbacks.envVars?.OMNYO_THREAD_STORAGE;

  if (callbacks.recordThreadId !== null && threadStorage !== undefined) {
    env.OMNYO_THREAD_ID = callbacks.recordThreadId;
    env.OMNYO_THREAD_STORAGE = threadStorage;
  }

  const launch = resolveSessionAppServerLaunch(
    appServerLaunchEnv(callbacks.envVars),
    callbacks.legacyPoolProviderAdmissionV1 ?? null,
  );

  const {
    envVars: _envVars,
    legacyPoolProviderAdmissionV1: _legacyAdmission,
    ...connectionCallbacks
  } = callbacks;

  return createCodexAppServerConnection({
    command: launch.command,
    args: launch.args,
    cwd: process.cwd(),
    env,
    ...connectionCallbacks,
  });
}

const ignoredChildResultSchema = z.unknown();

const childInitializeResultSchema = z
  .object({
    userAgent: z.string().optional(),
  })
  .catch({});

interface InitializedChild {
  initializedAt: number;
  configuredRootsAt: number | null;
  clientVersion: string | null;
  supportsAgentsEnabled: boolean;
  supportsDeferredNamespace: boolean;
}

async function initializeChild(
  connection: CodexAppServerConnection,
): Promise<InitializedChild> {
  const { userAgent } = await connection.request({
    method: "initialize",
    params: CODEX_INITIALIZE_PARAMS,
    resultSchema: childInitializeResultSchema,
    timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
  });

  const initializedAt = performance.now();
  const extraRoots = configuredSkillExtraRoots;

  if (extraRoots !== null) {
    await connection.request({
      method: "skills/extraRoots/set",
      params: { extraRoots },
      resultSchema: ignoredChildResultSchema,
      timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
    });
  }

  return {
    initializedAt,
    configuredRootsAt: extraRoots === null ? null : performance.now(),
    clientVersion:
      userAgent?.match(/^\S+\/(\d+\.\d+\.\d+)(?:[-+]\S+)?(?:\s|$)/u)?.[1] ??
      null,
    supportsAgentsEnabled: codexSupportsAgentsEnabled(userAgent),
    supportsDeferredNamespace: codexSupportsDeferredNamespace(userAgent),
  };
}

const UNREAD_SANDBOX_CONTROL: CodexSandboxControl = {
  kind: "sandbox",
  workspaceNetworkAccess: false,
};

const CODEX_SANDBOX_CACHE_TTL_MS = 30_000;

function inspectSandbox(
  connection: CodexAppServerConnection,
  shared: SharedCodexAppServer | null,
  cwd: string,
) {
  if (!shared) return readCodexSandboxControl(connection, cwd);

  const cached = shared.sandboxCache.get(cwd);

  if (cached !== undefined && cached.expiresAt > Date.now()) {
    return Promise.resolve(cached.value);
  }

  const pending = shared.sandboxReads.get(cwd);

  if (pending) return pending;

  const read = readCodexSandboxControl(connection, cwd)
    .then((value) => {
      shared.sandboxCache.set(cwd, {
        value,
        expiresAt: Date.now() + CODEX_SANDBOX_CACHE_TTL_MS,
      });

      return value;
    })
    .finally(() => {
      shared.sandboxReads.delete(cwd);
    });

  shared.sandboxReads.set(cwd, read);

  return read;
}

async function readCodexSandboxControl(
  connection: CodexAppServerConnection,
  cwd: string,
): Promise<{
  sandboxControl: CodexSandboxControl;
  toolSearchEnabled: boolean;
}> {
  const [config, requirements] = await Promise.all([
    connection.request({
      method: "config/read",
      params: { cwd },
      resultSchema: codexSandboxConfigSchema,
      timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
    }),
    connection.request({
      method: "configRequirements/read",
      resultSchema: codexSandboxRequirementsSchema,
      timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
    }),
  ]);

  let profiles: z.infer<typeof codexPermissionProfileListSchema> | null = null;

  if (codexWorkspaceProfile({ config, requirements }) !== null) {
    profiles = { data: [] };
    const cursors = new Set<string>();
    let cursor: string | undefined;

    for (;;) {
      const page = await connection.request({
        method: "permissionProfile/list",
        params: { cwd, ...(cursor === undefined ? {} : { cursor }) },
        resultSchema: codexPermissionProfileListSchema,
        timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
      });

      profiles.data.push(...page.data);

      if (page.nextCursor == null) break;

      if (cursors.has(page.nextCursor))
        throw new Error("Codex permission profile pagination did not advance.");
      cursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
  }

  return {
    sandboxControl: resolveCodexSandboxControl({
      config,
      requirements,
      profiles,
    }),
    toolSearchEnabled: config.config.features?.tool_search !== false,
  };
}

const codexThreadIdentityResultSchema = z
  .object({
    thread: z
      .object({
        id: z.string().min(1),
        daybreakEnabled: z.boolean().nullish().catch(null),
      })
      .passthrough(),
  })
  .passthrough();

const SESSION_OPTIONS_STATE_KIND = "core/session-options";

const SESSION_MODEL_CATALOG_TIMEOUT_MS = 10_000;

function loadModelCatalog(
  connection: CodexAppServerConnection,
  launchEnv: NodeJS.ProcessEnv,
  clientVersion: string | null,
  timeoutMs: number,
): Promise<CodexModelCatalog> {
  const baseUrl = launchEnv[CODEX_POOL_BASE_URL_ENV];
  const token = launchEnv[CODEX_POOL_AUTH_TOKEN_ENV];

  if (baseUrl && token) {
    return listPooledModelCatalog({ baseUrl, token, clientVersion });
  }

  return connection
    .request({
      method: "model/list",
      params: {},
      resultSchema: ignoredChildResultSchema,
      timeoutMs,
    })
    .then(parseModelCatalog);
}

function sessionModelCatalog(
  connection: CodexAppServerConnection,
  launchEnv: NodeJS.ProcessEnv,
  clientVersion: string | null,
): () => Promise<CodexModelCatalog | null> {
  const pool = {
    [CODEX_POOL_BASE_URL_ENV]: launchEnv[CODEX_POOL_BASE_URL_ENV],
    [CODEX_POOL_AUTH_TOKEN_ENV]: launchEnv[CODEX_POOL_AUTH_TOKEN_ENV],
  };

  let pending: Promise<CodexModelCatalog | null> | undefined;

  return () => {
    pending ??= loadModelCatalog(
      connection,
      pool,
      clientVersion,
      SESSION_MODEL_CATALOG_TIMEOUT_MS,
    ).catch(() => null);

    return pending;
  };
}

function clearLegacyDaybreakState(session: CodexBridgeSession): void {
  if (session.closing) {
    return;
  }

  const payload = {
    options: [],
  };

  const serialized = JSON.stringify(payload);

  if (session.publishedSessionOptions === serialized) {
    return;
  }

  session.publishedSessionOptions = serialized;
  sendThreadDeltas(session, [
    {
      kind: "extension.state",
      extensionKind: SESSION_OPTIONS_STATE_KIND,
      payload,
    },
  ]);
}

async function saveDaybreakChoice(
  session: CodexBridgeSession,
  connection: CodexAppServerConnection,
  codexThreadId: string,
  daybreakEnabled: boolean,
): Promise<void> {
  session.daybreakEnabled = daybreakEnabled;
  await connection
    .request({
      method: "thread/metadata/update",
      params: { threadId: codexThreadId, daybreakEnabled },
      resultSchema: ignoredChildResultSchema,
      timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `codex thread/metadata/update could not save the Daybreak choice: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    });
}

function usesSessionCatalog(
  model: string | undefined,
  daybreak: boolean | null,
): model is string {
  return (
    model !== undefined && (isDaybreakAliasModel(model) || daybreak !== null)
  );
}

async function resolveTurnCyberAccessProgram(
  session: CodexBridgeSession,
  connection: CodexAppServerConnection,
  codexThreadId: string,
  decoded: DecodedCodexOptions,
): Promise<CodexCyberProgram | null> {
  if (
    decoded.daybreak !== null &&
    decoded.daybreak !== session.daybreakEnabled
  ) {
    await saveDaybreakChoice(
      session,
      connection,
      codexThreadId,
      decoded.daybreak,
    );
  }

  const model = decoded.sessionOptions.model;

  if (!usesSessionCatalog(model, session.daybreakEnabled)) {
    return null;
  }

  const catalog = await session.getModelCatalog?.();
  clearLegacyDaybreakState(session);

  if (!catalog?.daybreakAvailable) {
    return null;
  }

  const programs = catalog.cyberProgramsByModel.get(model) ?? [];

  return cyberProgramForTurn(
    programs,
    isDaybreakAliasModel(model) || !programs.includes("standard"),
  );
}

async function requestThreadConstructionWithRetry(
  connection: CodexAppServerConnection,
  method: string,
  params:
    | OmnyoThreadStartParams
    | OmnyoThreadResumeParams
    | OmnyoThreadForkParams,
  context: {
    signal: AbortSignal;
    shared: SharedCodexAppServer | null;
    codexThreadId: string | null;
  },
): Promise<z.infer<typeof codexThreadIdentityResultSchema>> {
  const sendOnce = (): Promise<
    z.infer<typeof codexThreadIdentityResultSchema>
  > =>
    connection.request({
      method,
      params,
      resultSchema: codexThreadIdentityResultSchema,
      timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
    });

  let writerRetryIndex = 0;
  let closingRetryIndex = 0;

  for (;;) {
    if (context.signal.aborted) {
      throw new CodexSessionReleasedError(
        new Error("codex session was released during thread construction"),
      );
    }

    try {
      return await sendOnce();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      if (CODEX_ACTIVE_WRITER_ERROR_PATTERN.test(message)) {
        const retryDelayMs =
          CODEX_ACTIVE_WRITER_RETRY_DELAYS_MS[writerRetryIndex];

        if (retryDelayMs === undefined) {
          throw error;
        }

        writerRetryIndex += 1;
        process.stderr.write(
          `codex ${method} found an active rollout writer; retrying in ${retryDelayMs}ms (${writerRetryIndex}/${CODEX_ACTIVE_WRITER_RETRY_DELAYS_MS.length}).\n`,
        );
        await delayWithSignal(retryDelayMs, context.signal);
      } else if (CODEX_THREAD_CLOSING_ERROR_PATTERN.test(message)) {
        const retryDelayMs =
          CODEX_THREAD_CLOSING_RETRY_DELAYS_MS[closingRetryIndex];

        if (retryDelayMs === undefined) {
          throw error;
        }

        closingRetryIndex += 1;
        process.stderr.write(
          `codex ${method} found a closing thread; waiting up to ${retryDelayMs}ms before retrying (${closingRetryIndex}/${CODEX_THREAD_CLOSING_RETRY_DELAYS_MS.length}).\n`,
        );

        if (context.shared !== null && context.codexThreadId !== null) {
          await context.shared.threadLifecycle.waitForCloseSignal(
            context.codexThreadId,
            retryDelayMs,
            context.signal,
          );
        } else {
          await delayWithSignal(retryDelayMs, context.signal);
        }
      } else {
        throw error;
      }

      if (context.signal.aborted) {
        throw new CodexSessionReleasedError(
          new Error("codex session was released during thread construction"),
        );
      }
    }
  }
}

const savedPoolThreadSchema = z.object({
  thread: z
    .object({
      id: z.string().min(1),
      modelProvider: z.string().min(1),
    })
    .passthrough(),
});

const legacyPoolThreadMetadataSchemaV1 = z.object({
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  modelProvider: z.literal(LEGACY_POOL_MODEL_PROVIDER_V1),
  path: z.string().min(1),
  cwd: z.string().min(1),
  cliVersion: z.string().regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/),
  source: z.literal("vscode"),
  forkedFromId: z.string().uuid().nullable(),
  parentThreadId: z.string().uuid().nullable(),
});

const legacyPoolSessionMetaSchemaV1 = z.object({
  type: z.literal("session_meta"),
  payload: z.object({
    id: z.string().uuid(),
    session_id: z.string().uuid(),
    model_provider: z.literal(LEGACY_POOL_MODEL_PROVIDER_V1),
    originator: z.enum(["bb", "bb_composer_predictions"]),
    cli_version: z.string(),
    source: z.literal("vscode"),
    forked_from_id: z.string().uuid().nullish(),
    parent_thread_id: z.string().uuid().nullish(),
    cwd: z.string().min(1),
    runtime_workspace_roots: z.array(z.string().min(1)).optional(),
  }),
});

async function admitLegacyPoolProviderV1(
  metadata: unknown,
  nativeThreadId: string,
  env: NodeJS.ProcessEnv,
): Promise<LegacyPoolProviderAdmissionV1> {
  const parsed = legacyPoolThreadMetadataSchemaV1.safeParse(metadata);

  if (!parsed.success || parsed.data.id !== nativeThreadId) {
    throw new Error(
      "The saved session has unrecognized native provider metadata.",
    );
  }

  const saved = parsed.data;

  const [codexHome, nativePath] = await Promise.all([
    realpath(resolveCodexHome(homedir(), env)),
    realpath(saved.path),
  ]);

  const nativeRelativePath = relative(codexHome, nativePath);
  const segments = nativeRelativePath.split(sep);

  if (
    isAbsolute(nativeRelativePath) ||
    segments.includes("..") ||
    !["sessions", "archived_sessions"].includes(segments[0] ?? "") ||
    segments.length < 2
  ) {
    throw new Error("The saved session is outside its native history owner.");
  }

  const file = await open(nativePath, "r");
  let firstLine: unknown;

  try {
    if (!(await file.stat()).isFile()) {
      throw new Error(
        "The saved session metadata is not a regular native file.",
      );
    }

    const chunks: Buffer[] = [];
    let length = 0;

    while (length < 1024 * 1024) {
      const chunk = Buffer.alloc(Math.min(16 * 1024, 1024 * 1024 - length));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null);

      if (bytesRead === 0) break;

      const data = chunk.subarray(0, bytesRead);
      const newline = data.indexOf(10);

      if (newline >= 0) {
        chunks.push(data.subarray(0, newline));

        try {
          firstLine = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          throw new Error("The saved session has malformed native metadata.");
        }

        break;
      }

      chunks.push(data);
      length += bytesRead;
    }
  } finally {
    await file.close();
  }

  const imported = legacyPoolSessionMetaSchemaV1.safeParse(firstLine);

  if (
    !imported.success ||
    imported.data.payload.id !== saved.id ||
    imported.data.payload.session_id !== saved.sessionId ||
    imported.data.payload.cli_version !== saved.cliVersion ||
    (imported.data.payload.forked_from_id ?? null) !== saved.forkedFromId ||
    (imported.data.payload.parent_thread_id ?? null) !== saved.parentThreadId
  ) {
    throw new Error(
      "The saved session is not a recognized first-party V1 native history.",
    );
  }

  return {
    version: 1,
    nativeThreadId,
    provider: LEGACY_POOL_MODEL_PROVIDER_V1,
  };
}

type CodexSessionConstructionRequest =
  | { kind: "start" }
  | { kind: "resume"; providerThreadId: string }
  | {
      kind: "fork";
      sourceProviderThreadId: string;
      sourceProviderCheckpointId?: string;
    };

interface ConstructThreadSessionArgs {
  threadId: string;
  cwd: string;
  options: BridgeExecutionOptions;
  instructionMode: "append" | "replace";
  dynamicTools?: DynamicTool[];
  catalogRevision?: string;
  forceFreshProcess?: boolean;
  request: CodexSessionConstructionRequest;
}

interface ConstructedCodexSession {
  session: CodexBridgeSession;
  codexThreadId: string;
  providerStartupMs?: Record<string, number>;
}

async function constructThreadSession(
  args: ConstructThreadSessionArgs,
): Promise<ConstructedCodexSession> {
  const startedAt = performance.now();
  const existing = sessionsByOmnyoThreadId.get(args.threadId);
  const decoded = decodeCodexOptions(args.options);
  sessionSerialCounter += 1;
  const serial = sessionSerialCounter;

  const translator = createCodexEventTranslator({
    additionalWorkspaceWriteRoots: decoded.additionalWorkspaceWriteRoots,
  });

  translator.configureInjectedTools(
    (args.dynamicTools ?? []).map((tool) => ({
      name: tool.name,
      ...(tool.presentation === undefined
        ? {}
        : { presentation: tool.presentation }),
    })),
  );
  const launchEnv = appServerLaunchEnv(decoded.sessionOptions.envVars);

  const envHash = environmentHash(decoded.sessionOptions.envVars);
  const pooled = codexPoolProvider(launchEnv) !== null;
  const poolKey = codexAppServerPoolKey(decoded.sessionOptions.envVars, null);

  const session: CodexBridgeSession = {
    appThreadId: args.threadId,
    codexThreadId:
      args.request.kind === "resume" ? args.request.providerThreadId : null,
    serial,
    connection: null,
    sharedConnection: null,
    pooled,
    reviewTrace: createPoolReviewTrace(
      decoded.sessionOptions.envVars,
      args.threadId,
    ),
    readingSavedProvider: pooled && args.request.kind !== "start",
    notifications: Promise.resolve(),
    threadStartedAt: undefined,
    translator,
    construction: {
      cwd: args.cwd,
      instructionMode: args.instructionMode,
      dynamicTools: args.dynamicTools,
    },
    catalogRevision: args.catalogRevision,
    constructionSignature: constructionSignature(
      args.cwd,
      decoded.sessionOptions,
      envHash,
    ),
    hasExplicitReasoningEffort:
      decoded.sessionOptions.reasoningLevel !== undefined,
    configuredInstructions: digestInstructionSections(
      decoded.sessionOptions.instructions,
    ),
    instructionsInContext: null,
    environmentHash: envHash,
    poolTokenExpiresAtMs: readPoolTokenExpiresAt(
      launchEnv[CODEX_POOL_AUTH_TOKEN_ENV],
    ),
    legacyPoolProviderAdmissionV1: null,
    turnPermissionSettings: toCodexPermissionSettings({
      additionalWorkspaceWriteRoots: decoded.additionalWorkspaceWriteRoots,
      gitWritableRoots: [],
      options: decoded.sessionOptions,
      sandboxControl: UNREAD_SANDBOX_CONTROL,
    }),
    sandboxControl: UNREAD_SANDBOX_CONTROL,
    openCodexTurnIds: new Set(),
    codexThreadIdsByTurnId: new Map(),
    codexGoalStatus: undefined,
    goalPausedForYieldTurnId: null,
    goalCommandEpoch: 0,
    responseOpenedTurns: new Map(),
    unopenedCompactionDispatches: [],
    turnSettledWaiters: new Map(),
    awaitingReplayedUsage: args.request.kind !== "start",
    identityAnnounced: false,
    pendingPreIdentityDeltas: [],
    turnRateLimits: null,
    publishedRateLimits: null,
    quotaRecoveryAttempted: false,
    quotaRecoveryAllowed: !(
      launchEnv[CODEX_POOL_BASE_URL_ENV] && launchEnv[CODEX_POOL_AUTH_TOKEN_ENV]
    ),
    rebuildBeforeNextTurn: null,
    daybreakEnabled: null,
    getModelCatalog: null,
    publishedSessionOptions: existing?.publishedSessionOptions ?? null,
    closing: false,
    abortController: new AbortController(),
    constructionSettled: null,
    previousChildExit: null,
    releasePromise: null,
    subAgentUnloader: createSubAgentUnloader(() => session),
    reconnectWatchdog: null,
    stalledTurnIds: new Set(),
    urlElicitations: createMcpUrlElicitationCoordinator(),
    urlElicitationTurnEpoch: 0,
  };

  let resolveConstructionSettled!: () => void;

  session.constructionSettled = new Promise<void>((resolve) => {
    resolveConstructionSettled = resolve;
  });

  sessionsByOmnyoThreadId.set(args.threadId, session);

  try {
    const existingShared = existing?.sharedConnection ?? null;

    if (existing) {
      const keepSharedConnectionAlive =
        args.forceFreshProcess !== true &&
        poolKey !== null &&
        existingShared !== null &&
        existingShared.key === poolKey &&
        existingShared.lifecycle.state === "active" &&
        !existingShared.connection.exited &&
        activeSharedConnections.has(existingShared) &&
        (sharedConnectionsByPoolKey.get(poolKey) === existingShared ||
          !hasOtherActiveSharedConnection(existingShared));

      const previousChildExit = releaseSession(existing, {
        keepSharedConnectionAlive,
      });

      session.previousChildExit = previousChildExit;
      await previousChildExit;

      if (session.previousChildExit === previousChildExit) {
        session.previousChildExit = null;
      }

      if (session.closing) {
        if (
          existingShared !== null &&
          existingShared.attachedSessions.size === 0
        ) {
          await killSharedConnection(existingShared);
        }

        throw new CodexSessionReleasedError(
          new Error(
            "codex session was released while waiting for the previous app-server to exit",
          ),
        );
      }
    }

    if (args.request.kind === "resume") {
      announceSessionIdentity(session, args.request.providerThreadId);
    }

    sendThreadDeltas(session, [{ kind: "session.reset" }]);

    const createDedicatedConnection = (
      legacyAdmission: LegacyPoolProviderAdmissionV1 | null,
    ) =>
      spawnChildConnection({
        ...(legacyAdmission === null
          ? {}
          : { legacyPoolProviderAdmissionV1: legacyAdmission }),
        envVars: decoded.sessionOptions.envVars,
        recordThreadId: args.threadId,
        onNotification: (method, params) => {
          dispatchSessionNotification(session, method, params);
        },
        onRequest: (method, params, responder) => {
          if (session.readingSavedProvider) {
            responder.error(
              BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
              "Native metadata admission does not serve requests.",
            );

            return;
          }

          dispatchSessionRequest(session, method, params, responder);
        },
        onExit: (info) => {
          if (session.readingSavedProvider) return;

          void session.notifications.then(() =>
            handleChildExit(args.threadId, serial, info),
          );
        },
      });

    const spawnAt = performance.now();
    let shared: SharedCodexAppServer | null = null;
    let connection: CodexAppServerConnection;
    let preboundResumeKey: string | null = null;
    let previousResumeOwner: CodexBridgeSession | null = null;

    if (poolKey !== null) {
      shared = acquireSharedConnection(poolKey, decoded.sessionOptions.envVars);
      shared.attachedSessions.add(session);
      session.sharedConnection = shared;
      connection = shared.connection;
    } else {
      connection = createDedicatedConnection(null);
    }

    session.connection = connection;

    try {
      const spawnedAt = performance.now();

      const initialized =
        shared !== null
          ? await shared.initPromise
          : await initializeChild(connection);

      if (session.closing) {
        throw new CodexSessionReleasedError(
          new Error("codex session was released during initialization"),
        );
      }

      const readyAt = performance.now();

      let { clientVersion, supportsAgentsEnabled, supportsDeferredNamespace } =
        initialized;

      if (session.readingSavedProvider && args.request.kind !== "start") {
        const nativeThreadId =
          args.request.kind === "resume"
            ? args.request.providerThreadId
            : args.request.sourceProviderThreadId;

        const metadata = await connection.request({
          method: "thread/read",
          params: { threadId: nativeThreadId, includeTurns: false },
          resultSchema: savedPoolThreadSchema,
          timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
        });

        if (session.closing) {
          throw new CodexSessionReleasedError(
            new Error(
              "The saved session was released during native metadata admission.",
            ),
          );
        }

        if (metadata.thread.id !== nativeThreadId) {
          throw new Error(
            "The saved session returned a different native identity.",
          );
        }

        if (metadata.thread.modelProvider === LEGACY_POOL_MODEL_PROVIDER_V1) {
          if (args.request.kind === "fork") {
            throw new Error(
              "This saved session cannot be forked with the current provider. Resume it to continue.",
            );
          }

          if (shared !== null) {
            await detachSessionFromShared(session, {
              keepConnectionAlive: false,
            });
            shared = null;
          } else {
            await connection.kill();
            session.connection = null;
          }

          const admission = await admitLegacyPoolProviderV1(
            metadata.thread,
            nativeThreadId,
            buildAppServerEnv(decoded.sessionOptions.envVars),
          );

          if (session.closing) {
            throw new CodexSessionReleasedError(
              new Error(
                "The saved session was released during native metadata admission.",
              ),
            );
          }

          session.legacyPoolProviderAdmissionV1 = admission;
          connection = createDedicatedConnection(admission);
          session.connection = connection;
          ({ clientVersion, supportsAgentsEnabled, supportsDeferredNamespace } =
            await initializeChild(connection));
        } else if (
          metadata.thread.modelProvider !== CODEX_POOL_MODEL_PROVIDER &&
          !(
            args.request.kind === "fork" &&
            metadata.thread.modelProvider === CODEX_DEFAULT_MODEL_PROVIDER
          )
        ) {
          throw new Error(
            "The saved session provider does not match the configured Account Pool route.",
          );
        }

        session.readingSavedProvider = false;
      }

      if (session.closing) {
        throw new CodexSessionReleasedError(
          new Error(
            "The saved session was released during native metadata admission.",
          ),
        );
      }

      const sandboxInspection = await inspectSandbox(
        connection,
        shared,
        args.cwd,
      );

      if (session.closing) {
        throw new CodexSessionReleasedError(
          new Error("codex session was released during sandbox inspection"),
        );
      }

      session.sandboxControl = sandboxInspection.sandboxControl;
      const sandboxReadyAt = performance.now();

      const preparedGitRoots = translator.prepareWorkspaceWriteGitRoots({
        supportsAgentsEnabled,
        sandboxControl: session.sandboxControl,
        command: {
          threadId: args.threadId,
          cwd: args.cwd,
          options: decoded.sessionOptions,
        },
      });

      const dynamicTools = toCodexDynamicTools(args.dynamicTools, {
        supportsDeferredNamespace:
          supportsDeferredNamespace && sandboxInspection.toolSearchEnabled,
      });

      const instructionOverrides = resolveCodexInstructionOverrides({
        instructionMode: args.instructionMode,
        options: decoded.sessionOptions,
      });

      const poolProvider =
        session.legacyPoolProviderAdmissionV1?.provider ??
        codexPoolProvider(launchEnv);

      const sharedConstructionParams = {
        ...preparedGitRoots.permissionSettings,
        cwd: args.cwd,
        ...instructionOverrides,
        model: decoded.sessionOptions.model ?? undefined,
        serviceTier: toCodexServiceTier(decoded.sessionOptions.serviceTier),
        ...(poolProvider === null ? {} : { modelProvider: poolProvider }),
        config:
          poolProvider === null
            ? (preparedGitRoots.config ?? undefined)
            : {
                ...(preparedGitRoots.config ?? {}),
                model_provider: poolProvider,
              },
        ...(dynamicTools && dynamicTools.length > 0 ? { dynamicTools } : {}),
      };

      let method: string;

      let params:
        | OmnyoThreadStartParams
        | OmnyoThreadResumeParams
        | OmnyoThreadForkParams;

      switch (args.request.kind) {
        case "start": {
          method = "thread/start";

          const startParams: OmnyoThreadStartParams = {
            ...sharedConstructionParams,
            ephemeral: false,
            experimentalRawEvents: true,
            ...(decoded.daybreak === null
              ? {}
              : { daybreakEnabled: decoded.daybreak }),
          };

          params = startParams;
          break;
        }

        case "resume": {
          method = "thread/resume";

          const resumeParams: OmnyoThreadResumeParams = {
            threadId: args.request.providerThreadId,
            excludeTurns: true,
            ...sharedConstructionParams,
          };

          params = resumeParams;
          break;
        }

        case "fork": {
          method = "thread/fork";

          const forkParams: OmnyoThreadForkParams = {
            threadId: args.request.sourceProviderThreadId,
            ...(args.request.sourceProviderCheckpointId !== undefined
              ? {
                  lastTurnId: stripLegacyBridgeIdPrefix(
                    args.request.sourceProviderCheckpointId,
                  ),
                }
              : {}),
            ...sharedConstructionParams,
          };

          params = forkParams;
          break;
        }
      }

      const requestAt = performance.now();

      let result: z.infer<typeof codexThreadIdentityResultSchema>;

      if (shared !== null && args.request.kind !== "resume") {
        const targetShared = shared;

        result = await withSharedStartMutex(targetShared, async () => {
          if (session.closing) {
            throw new CodexSessionReleasedError(
              new Error(
                "codex session was released before thread construction",
              ),
            );
          }

          targetShared.activeStartingSession = session;

          try {
            const started = await requestThreadConstructionWithRetry(
              connection,
              method,
              params,
              {
                signal: session.abortController.signal,
                shared: targetShared,
                codexThreadId: null,
              },
            );

            if (session.closing) {
              if (
                targetShared.threadLifecycle.getOwner(started.thread.id) ===
                session
              ) {
                await targetShared.threadLifecycle.beginClose(
                  started.thread.id,
                  session,
                  connection,
                );
              } else {
                await targetShared.threadLifecycle.beginCloseLoadedUnregistered(
                  started.thread.id,
                  connection,
                );
              }

              throw new CodexSessionReleasedError(
                new Error(
                  "codex session was released during thread construction",
                ),
              );
            }

            targetShared.threadLifecycle.markReady(started.thread.id, session);
            session.codexThreadId = started.thread.id;

            return started;
          } finally {
            if (targetShared.activeStartingSession === session) {
              targetShared.activeStartingSession = null;
            }
          }
        });
      } else {
        if (shared !== null && args.request.kind === "resume") {
          await shared.threadLifecycle.waitUntilUnloaded(
            args.request.providerThreadId,
            session.abortController.signal,
          );

          if (session.closing) {
            throw new CodexSessionReleasedError(
              new Error(
                "codex session was released while waiting for the thread to close",
              ),
            );
          }

          preboundResumeKey = args.request.providerThreadId;
          ({ previousOwner: previousResumeOwner } =
            shared.threadLifecycle.beginOpening(preboundResumeKey, session));
        }

        result = await requestThreadConstructionWithRetry(
          connection,
          method,
          params,
          {
            signal: session.abortController.signal,
            shared,
            codexThreadId:
              args.request.kind === "resume"
                ? args.request.providerThreadId
                : null,
          },
        );

        if (session.closing) {
          if (shared !== null) {
            await shared.threadLifecycle.beginClose(
              result.thread.id,
              session,
              connection,
            );
          }

          throw new CodexSessionReleasedError(
            new Error("codex session was released during thread construction"),
          );
        }

        if (shared !== null) {
          shared.threadLifecycle.markReady(result.thread.id, session);
        }
      }

      if (session.closing) {
        if (shared !== null) {
          await shared.threadLifecycle.beginClose(
            result.thread.id,
            session,
            connection,
          );
        }

        throw new CodexSessionReleasedError(
          new Error("codex session was released during thread construction"),
        );
      }

      const repliedAt = performance.now();

      const codexThreadId = result.thread.id;
      session.codexThreadId = codexThreadId;

      if (args.dynamicTools?.some((tool) => tool.name === YIELD_UNTIL)) {
        session.yieldExchange = new CodexYieldExchange(codexThreadId);
      }

      if (args.request.kind === "start") {
        await recordInstructionContext(session, session.configuredInstructions);
      } else if (args.request.kind === "resume") {
        session.instructionsInContext =
          existing?.codexThreadId === codexThreadId &&
          existing.instructionsInContext !== null
            ? existing.instructionsInContext
            : await readInstructionContext(codexThreadId);
      }

      if (session.closing) {
        if (shared !== null) {
          await shared.threadLifecycle.beginClose(
            codexThreadId,
            session,
            connection,
          );
        }

        throw new CodexSessionReleasedError(
          new Error("codex session was released during thread construction"),
        );
      }

      translator.activateThreadGitWritableRoots({
        providerThreadId: codexThreadId,
        threadId: args.threadId,
      });
      session.turnPermissionSettings = toCodexPermissionSettings({
        additionalWorkspaceWriteRoots: decoded.additionalWorkspaceWriteRoots,
        gitWritableRoots: translator.getThreadGitWritableRoots(args.threadId),
        options: decoded.sessionOptions,
        sandboxControl: session.sandboxControl,
      });
      announceSessionIdentity(session, codexThreadId);
      session.daybreakEnabled = result.thread.daybreakEnabled ?? null;

      if (args.request.kind === "start" && decoded.daybreak !== null) {
        session.daybreakEnabled = decoded.daybreak;
      } else if (
        decoded.daybreak !== null &&
        decoded.daybreak !== session.daybreakEnabled
      ) {
        await saveDaybreakChoice(
          session,
          connection,
          codexThreadId,
          decoded.daybreak,
        );
      }

      if (session.closing) {
        if (shared !== null) {
          await shared.threadLifecycle.beginClose(
            codexThreadId,
            session,
            connection,
          );
        }

        throw new CodexSessionReleasedError(
          new Error("codex session was released during thread construction"),
        );
      }

      session.getModelCatalog = sessionModelCatalog(
        connection,
        launchEnv,
        clientVersion,
      );

      if (
        usesSessionCatalog(
          decoded.sessionOptions.model,
          session.daybreakEnabled,
        )
      ) {
        void session.getModelCatalog();
      }

      clearLegacyDaybreakState(session);

      if (args.request.kind !== "start") return { session, codexThreadId };

      const initializedAt = Math.max(spawnedAt, initialized.initializedAt);

      return {
        session,
        codexThreadId,
        providerStartupMs: {
          prepareSession: Math.round(spawnAt - startedAt),
          spawn: Math.round(spawnedAt - spawnAt),
          initialize: Math.round(initializedAt - spawnedAt),
          ...(initialized.configuredRootsAt !== null &&
            initialized.configuredRootsAt > spawnedAt && {
              skillRoots: Math.round(
                initialized.configuredRootsAt - initializedAt,
              ),
            }),
          sandbox: Math.round(sandboxReadyAt - readyAt),
          prepareThread: Math.round(requestAt - sandboxReadyAt),
          threadRequest: Math.round(repliedAt - requestAt),
          ...(session.threadStartedAt !== undefined &&
            session.threadStartedAt >= requestAt && {
              threadStartedAfterRequest: Math.round(
                session.threadStartedAt - requestAt,
              ),
            }),
          finalize: Math.round(performance.now() - repliedAt),
        },
      };
    } catch (error) {
      const released = session.closing;

      if (sessionsByOmnyoThreadId.get(args.threadId) === session) {
        sessionsByOmnyoThreadId.delete(args.threadId);
      }

      session.closing = true;

      if (shared !== null) {
        if (
          preboundResumeKey !== null &&
          ((previousResumeOwner !== null && !previousResumeOwner.closing) ||
            error instanceof CodexAppServerRpcError ||
            error instanceof CodexAppServerExitedError ||
            error instanceof CodexSessionReleasedError)
        ) {
          shared.threadLifecycle.rollbackOpening(
            preboundResumeKey,
            session,
            previousResumeOwner,
            (owner) => !owner.closing,
          );
        }

        await detachSessionFromShared(session, { keepConnectionAlive: false });
      } else {
        await connection.kill();
      }

      throw released ? new CodexSessionReleasedError(error) : error;
    }
  } finally {
    session.constructionSettled = null;
    resolveConstructionSettled();
  }
}

class CodexSessionReleasedError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "CodexSessionReleasedError";
  }
}

function registerResumableSession(session: CodexBridgeSession): void {
  if (
    session.codexThreadId === null ||
    sessionsByOmnyoThreadId.has(session.appThreadId)
  ) {
    return;
  }

  sessionSerialCounter += 1;

  const replacement: CodexBridgeSession = {
    appThreadId: session.appThreadId,
    codexThreadId: session.codexThreadId,
    serial: sessionSerialCounter,
    connection: null,
    sharedConnection: null,
    pooled: session.pooled,
    reviewTrace: null,
    readingSavedProvider: false,
    notifications: Promise.resolve(),
    threadStartedAt: undefined,
    translator: session.translator,
    construction: session.construction,
    catalogRevision: session.catalogRevision,
    constructionSignature: session.constructionSignature,
    hasExplicitReasoningEffort: session.hasExplicitReasoningEffort,
    configuredInstructions: session.configuredInstructions,
    instructionsInContext: session.instructionsInContext,
    environmentHash: session.environmentHash,
    poolTokenExpiresAtMs: session.poolTokenExpiresAtMs,
    legacyPoolProviderAdmissionV1: session.legacyPoolProviderAdmissionV1,
    turnPermissionSettings: session.turnPermissionSettings,
    sandboxControl: session.sandboxControl,
    openCodexTurnIds: new Set(),
    codexThreadIdsByTurnId: new Map(),
    codexGoalStatus: session.codexGoalStatus,
    goalPausedForYieldTurnId: null,
    goalCommandEpoch: session.goalCommandEpoch,
    responseOpenedTurns: new Map(),
    unopenedCompactionDispatches: [],
    turnSettledWaiters: new Map(),
    awaitingReplayedUsage: true,
    identityAnnounced: session.identityAnnounced,
    pendingPreIdentityDeltas: [],
    turnRateLimits: null,
    publishedRateLimits: null,
    quotaRecoveryAttempted: false,
    quotaRecoveryAllowed: session.quotaRecoveryAllowed,
    rebuildBeforeNextTurn: null,
    daybreakEnabled: session.daybreakEnabled,
    getModelCatalog: null,
    publishedSessionOptions: session.publishedSessionOptions,
    closing: false,
    abortController: new AbortController(),
    constructionSettled: null,
    previousChildExit: null,
    releasePromise: null,
    subAgentUnloader: createSubAgentUnloader(() => replacement),
    reconnectWatchdog: null,
    stalledTurnIds: new Set(),
    urlElicitations: createMcpUrlElicitationCoordinator(),
    urlElicitationTurnEpoch: 0,
  };

  sessionsByOmnyoThreadId.set(session.appThreadId, replacement);
}

async function rebuildThreadSession(
  session: CodexBridgeSession,
  options: BridgeExecutionOptions,
  reason: string,
  rebuildOptions?: { forceFreshProcess?: boolean },
): Promise<CodexBridgeSession> {
  const codexThreadId = session.codexThreadId;

  if (codexThreadId === null) {
    throw new Error(
      "codex session has no provider thread id to restore from its rollout",
    );
  }

  let replacement: ConstructedCodexSession;

  try {
    replacement = await constructThreadSession({
      threadId: session.appThreadId,
      cwd: session.construction.cwd,
      options,
      instructionMode: session.construction.instructionMode,
      ...(session.construction.dynamicTools !== undefined
        ? { dynamicTools: session.construction.dynamicTools }
        : {}),
      ...(session.catalogRevision !== undefined
        ? { catalogRevision: session.catalogRevision }
        : {}),
      ...(rebuildOptions?.forceFreshProcess === true
        ? { forceFreshProcess: true }
        : {}),
      request: { kind: "resume", providerThreadId: codexThreadId },
    });
  } catch (error) {
    if (!(error instanceof CodexSessionReleasedError)) {
      registerResumableSession(session);
    }

    throw error;
  }

  bridgeRuntime.sendSessionReplaced({
    threadId: replacement.session.appThreadId,
    providerThreadId: replacement.codexThreadId,
    reason,
    contextLost: false,
  });

  return replacement.session;
}

async function withMaintenanceChild<T>(
  fn: (connection: CodexAppServerConnection) => Promise<T>,
): Promise<T> {
  const connection = spawnChildConnection({
    recordThreadId: null,
    onNotification: () => {},
    onRequest: (_method, _params, responder) => {
      responder.error(
        BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
        "maintenance codex app-server does not serve requests",
      );
    },
    onExit: () => {},
  });

  maintenanceConnections.add(connection);

  try {
    await initializeChild(connection);

    return await fn(connection);
  } finally {
    maintenanceConnections.delete(connection);
    await connection.kill();
  }
}

function modelListEnvKeyOf(
  envVars: Readonly<Record<string, string>> | undefined,
): string {
  return experimental_canonicalEnvKey(envVars ?? {});
}

async function getModelListConnection(
  envVars: Readonly<Record<string, string>> | undefined,
): Promise<ModelListClient> {
  const envKey = modelListEnvKeyOf(envVars);

  if (envKey !== modelListEnvKey) {
    const previous = modelListClient;
    modelListEnvKey = envKey;
    modelListConnectionPromise = null;

    if (previous !== null) retireModelListConnection(previous.connection);
  }

  if (modelListClient !== null && !modelListClient.connection.exited) {
    return modelListClient;
  }

  if (modelListConnectionPromise !== null) {
    return modelListConnectionPromise;
  }

  const connectionPromise = (async () => {
    const connection = spawnChildConnection({
      ...(envVars === undefined ? {} : { envVars }),
      recordThreadId: null,
      onNotification: () => {},
      onRequest: (_method, _params, responder) => {
        responder.error(
          BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
          "model-list codex app-server does not serve requests",
        );
      },
      onExit: () => {
        maintenanceConnections.delete(connection);

        if (modelListClient?.connection === connection) {
          modelListClient = null;
        }
      },
    });

    maintenanceConnections.add(connection);

    try {
      const { clientVersion } = await initializeChild(connection);

      if (modelListEnvKey !== envKey) {
        throw new Error(
          "The Codex model list environment changed while starting; try again.",
        );
      }

      const client = { connection, clientVersion };
      modelListClient = client;

      return client;
    } catch (error) {
      maintenanceConnections.delete(connection);
      await connection.kill();
      throw error;
    }
  })();

  modelListConnectionPromise = connectionPromise;

  try {
    return await connectionPromise;
  } finally {
    if (modelListConnectionPromise === connectionPromise) {
      modelListConnectionPromise = null;
    }
  }
}

function retireModelListConnection(connection: CodexAppServerConnection): void {
  maintenanceConnections.delete(connection);

  if (modelListClient?.connection === connection) {
    modelListClient = null;
  }

  connection.kill();
}

async function withChildForThread<T>(
  appThreadId: string,
  fn: (connection: CodexAppServerConnection) => Promise<T>,
): Promise<T> {
  const session = sessionsByOmnyoThreadId.get(appThreadId);

  if (
    session &&
    !session.closing &&
    session.connection !== null &&
    !session.connection.exited
  ) {
    return fn(session.connection);
  }

  return withMaintenanceChild(fn);
}

type CodexCommandParams<TMethod extends CodexBridgeCommand["method"]> = Extract<
  CodexBridgeCommand,
  { method: TMethod }
>["params"];

type ThreadStartParamsShape = CodexCommandParams<"thread/start">;

type TurnStartParamsShape = CodexCommandParams<"turn/start">;

type TurnSteerParamsShape = CodexCommandParams<"turn/steer">;

type ThreadStopParamsShape = CodexCommandParams<"thread/stop">;

function handleInitialize(id: string | number): void {
  const result: InitializeResult = {
    protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
    capabilities: {
      sessionRestore: true,
      threadArchive: true,
      threadRename: true,
      threadGoalClear: true,
      fork: "checkpoint",
      approvalEnforcedBy: "runtime",
      grammarVersions: [THREAD_DELTA_GRAMMAR_V3, THREAD_DELTA_GRAMMAR_V3],
      steerMode: "inject",
      skills: { configure: true, reconfigure: true },
    },
  };

  sendResult(id, result);
}

async function handleModelList(
  id: string | number,
  envVars: Readonly<Record<string, string>> | undefined,
): Promise<void> {
  let connection: CodexAppServerConnection | null = null;

  try {
    const client = await getModelListConnection(envVars);
    connection = client.connection;

    const catalog = loadModelCatalog(
      connection,
      appServerLaunchEnv(envVars),
      client.clientVersion,
      CHILD_REQUEST_TIMEOUT_MS,
    );

    const defaultModel = connection
      .request({
        method: "config/read",
        params: {},
        resultSchema: z.object({
          config: z.object({ model: z.string().nullish() }),
        }),
        timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
      })
      .then((configResult) => configResult.config.model)
      .catch(() => null);

    const [{ models, selectedOnlyModels }, configuredModel] = await Promise.all(
      [catalog, defaultModel],
    );

    if (models.some((model) => model.model === configuredModel)) {
      for (const model of models) {
        model.isDefault = model.model === configuredModel;
      }
    }

    sendResult(id, {
      models,
      selectedOnlyModels,
    });
  } catch (error) {
    if (connection !== null) {
      retireModelListConnection(connection);
    }

    sendError(
      id,
      isCodexSpawnFailure(error)
        ? BRIDGE_JSON_RPC_ERRORS.MISSING_EXECUTABLE
        : BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      describeCodexLaunchError(error),
    );
  }
}

function codexErrorDetails(
  error: unknown,
  message: string,
): {
  errorInfo?: Extract<ThreadDelta, { kind: "provider.error" }>["errorInfo"];
  rateLimits?: ProviderRateLimitState;
} {
  const details: {
    errorInfo?: Extract<ThreadDelta, { kind: "provider.error" }>["errorInfo"];
    rateLimits?: ProviderRateLimitState;
  } =
    error instanceof CodexAppServerRpcError
      ? {
          ...(error.errorInfo === undefined
            ? {}
            : { errorInfo: error.errorInfo }),
          ...(error.rateLimits === undefined
            ? {}
            : { rateLimits: error.rateLimits }),
        }
      : {};

  if (
    details.errorInfo === undefined &&
    CODEX_THREAD_CLOSING_ERROR_PATTERN.test(message)
  ) {
    details.errorInfo = {
      category: "unknown",
      providerCode: CODEX_THREAD_CLOSING_PROVIDER_CODE,
      httpStatusCode: null,
    };
  }

  return details;
}

function sendConstructionError(
  id: string | number,
  error: unknown,
  resumable: boolean,
): void {
  const message = describeCodexLaunchError(error);
  const recovery = archivedSessionHint(message);
  const details = recovery === null ? codexErrorDetails(error, message) : {};
  sendError(
    id,
    resumable && recovery !== null
      ? BRIDGE_JSON_RPC_ERRORS.SESSION_NOT_RESTORABLE
      : BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
    message,
    recovery !== null
      ? { recovery }
      : Object.keys(details).length === 0
        ? undefined
        : details,
  );
}

async function handleThreadConstruction(
  id: string | number,
  params: ThreadStartParamsShape,
  request: CodexSessionConstructionRequest,
): Promise<void> {
  try {
    const constructed = await constructThreadSession({
      threadId: params.threadId,
      cwd: params.cwd,
      options: params.options,
      instructionMode: params.instructionMode,
      ...(params.dynamicTools !== undefined
        ? { dynamicTools: params.dynamicTools }
        : {}),
      ...(params.catalogRevision !== undefined
        ? { catalogRevision: params.catalogRevision }
        : {}),
      request,
    });

    sendResult(id, {
      providerThreadId: constructed.codexThreadId,
      sessionRestorable: true,
      providerStartupMs: constructed.providerStartupMs,
    });
  } catch (error) {
    sendConstructionError(id, error, request.kind === "resume");
  }
}

interface LiveSessionForTurn {
  session: CodexBridgeSession;
  connection: CodexAppServerConnection;
}

async function requireLiveSessionForTurn(
  params: TurnStartParamsShape,
): Promise<LiveSessionForTurn> {
  let session = sessionsByOmnyoThreadId.get(params.threadId);

  if (!session || session.closing) {
    throw new Error(`No active codex session for thread "${params.threadId}"`);
  }

  const decoded = decodeCodexOptions(params.options);

  const turnEnvVars = decoded.sessionOptions.envVars ?? {};

  const signature = constructionSignature(
    session.construction.cwd,
    decoded.sessionOptions,
    Object.keys(turnEnvVars).length === 0
      ? session.environmentHash
      : environmentHash(turnEnvVars),
  );

  if (session.connection === null || session.connection.exited) {
    session = await rebuildThreadSession(
      session,
      params.options,
      "codex app-server exited; the session was restored from its rollout.",
    );
  } else if (session.rebuildBeforeNextTurn !== null) {
    const { reason, forceFreshProcess } = session.rebuildBeforeNextTurn;
    session = await rebuildThreadSession(session, params.options, reason, {
      forceFreshProcess,
    });
  } else if (
    session.sharedConnection?.lifecycle.state === "draining" &&
    isSessionIdle(session)
  ) {
    session = await rebuildThreadSession(
      session,
      params.options,
      "codex app-server was draining; the session was moved to a fresh shared app-server.",
    );
  } else if (signature !== session.constructionSignature) {
    session = await rebuildThreadSession(
      session,
      params.options,
      "Execution settings changed; the codex session was rebuilt to apply them.",
    );
  } else if (
    session.hasExplicitReasoningEffort &&
    decoded.sessionOptions.reasoningLevel === undefined
  ) {
    session = await rebuildThreadSession(
      session,
      params.options,
      "Execution settings changed; the codex session was rebuilt to apply them.",
    );
  } else {
    const turnPoolTokenExpiresAtMs = readPoolTokenExpiresAt(
      turnEnvVars[CODEX_POOL_AUTH_TOKEN_ENV],
    );

    const activeTokenExpiresAtMs =
      session.sharedConnection?.poolTokenExpiresAtMs ??
      session.poolTokenExpiresAtMs;

    if (
      activeTokenExpiresAtMs !== null &&
      turnPoolTokenExpiresAtMs !== null &&
      turnPoolTokenExpiresAtMs > activeTokenExpiresAtMs &&
      Date.now() >= activeTokenExpiresAtMs - POOL_TOKEN_REBUILD_MARGIN_MS
    ) {
      session = await rebuildThreadSession(
        session,
        params.options,
        "Account pool token approached expiry; the codex session was rebuilt with a fresh token.",
      );
    }
  }

  if (session.connection === null) {
    throw new Error(`No active codex session for thread "${params.threadId}"`);
  }

  return { session, connection: session.connection };
}

const codexTurnStartResultSchema = z
  .object({ turn: codexTurnSchema })
  .passthrough();

function settleAcceptedDispatch(args: {
  clientRequestId: TurnStartParamsShape["clientRequestId"];
  compaction: boolean;
  prepared: PreparedProviderCommandDispatch | null;
  session: CodexBridgeSession;
  result: unknown;
}): void {
  const { clientRequestId, prepared, session, result } = args;

  if (args.compaction) {
    const dispatch = session.unopenedCompactionDispatches.find(
      (pending) => pending.clientRequestId === clientRequestId,
    );

    if (dispatch !== undefined) {
      dispatch.accepted = true;

      if (dispatch.outcome !== null) {
        settleUnopenedDispatch(session, dispatch, dispatch.outcome);
      }
    }

    return;
  }

  const parsed = codexTurnStartResultSchema.safeParse(result);

  if (!parsed.success) {
    scheduleZeroWorkTurnSettlement({ clientRequestId, prepared, session });

    return;
  }

  if (prepared === null) {
    return;
  }

  const live = currentSession(session.appThreadId, session.serial);

  if (!live || live.codexThreadId === null) {
    return;
  }

  const codexTurnId = parsed.data.turn.id;
  live.codexThreadIdsByTurnId.set(codexTurnId, live.codexThreadId);
  const turnAlreadyOpen = live.openCodexTurnIds.has(codexTurnId);
  sendThreadDeltas(
    live,
    live.translator.openTurnFromStartResponse({
      providerThreadId: live.codexThreadId,
      turn: parsed.data.turn,
      clientRequestId,
      turnAlreadyOpen,
    }),
  );

  if (
    !turnAlreadyOpen &&
    live.openCodexTurnIds.has(codexTurnId) &&
    !live.responseOpenedTurns.has(codexTurnId)
  ) {
    live.responseOpenedTurns.set(codexTurnId, {
      nativeStarted: false,
      waiters: [],
    });
  }
}

function markResponseOpenedTurnNativelyStarted(
  session: CodexBridgeSession,
  codexTurnId: string,
): void {
  const turn = session.responseOpenedTurns.get(codexTurnId);

  if (turn === undefined || turn.nativeStarted) {
    return;
  }

  turn.nativeStarted = true;
  const waiters = turn.waiters;
  turn.waiters = [];

  for (const resolve of waiters) {
    resolve(true);
  }
}

function settleResponseOpenedTurn(
  session: CodexBridgeSession,
  codexTurnId: string,
): void {
  const turn = session.responseOpenedTurns.get(codexTurnId);

  if (turn === undefined) {
    return;
  }

  session.responseOpenedTurns.delete(codexTurnId);

  for (const resolve of turn.waiters) {
    resolve(false);
  }
}

function waitForNativeTurnStart(
  session: CodexBridgeSession,
  codexTurnId: string,
  timeoutMs: number,
): Promise<boolean> {
  const turn = session.responseOpenedTurns.get(codexTurnId);

  if (turn === undefined) {
    return Promise.resolve(false);
  }

  if (turn.nativeStarted) {
    return Promise.resolve(true);
  }

  return new Promise<boolean>((resolve) => {
    const onStart = (started: boolean): void => {
      clearTimeout(timer);
      resolve(started);
    };

    const timer = setTimeout(() => {
      turn.waiters = turn.waiters.filter((waiter) => waiter !== onStart);
      resolve(false);
    }, timeoutMs);

    timer.unref?.();
    turn.waiters.push(onStart);
  });
}

const ZERO_WORK_SETTLEMENT_GRACE_MS = 250;

let syntheticZeroWorkTurnCounter = 0;

function settleUnopenedDispatch(
  session: CodexBridgeSession,
  dispatch: UnopenedDispatch,
  outcome: UnopenedDispatchOutcome,
): void {
  if (!dispatch.prepared.claim()) {
    return;
  }

  syntheticZeroWorkTurnCounter += 1;
  const providerTurnId = `zero-work-${syntheticZeroWorkTurnCounter}`;
  sendThreadDeltas(session, [
    { kind: "turn.open", providerTurnId },
    {
      kind: "input.accepted",
      clientRequestId: dispatch.clientRequestId,
      providerTurnId,
    },
    outcome.status === "completed"
      ? { kind: "turn.boundary", providerTurnId, status: "completed" }
      : {
          kind: "turn.boundary",
          providerTurnId,
          status: "failed",
          error: outcome.error,
        },
  ]);
}

function scheduleZeroWorkTurnSettlement(args: {
  clientRequestId: TurnStartParamsShape["clientRequestId"];
  prepared: PreparedProviderCommandDispatch | null;
  session: CodexBridgeSession;
}): void {
  const { clientRequestId, prepared, session } = args;

  if (prepared === null) {
    return;
  }

  const serial = session.serial;

  const timer = setTimeout(() => {
    const live = currentSession(session.appThreadId, serial);

    if (!live || live.openCodexTurnIds.size > 0) {
      return;
    }

    settleUnopenedDispatch(
      live,
      { clientRequestId, prepared },
      { status: "completed" },
    );
  }, ZERO_WORK_SETTLEMENT_GRACE_MS);

  timer.unref?.();
}

function awaitCompactionTurn(args: {
  clientRequestId: TurnStartParamsShape["clientRequestId"];
  prepared: PreparedProviderCommandDispatch | null;
  session: CodexBridgeSession;
}): void {
  const { clientRequestId, prepared, session } = args;

  if (prepared === null) {
    return;
  }

  const live = currentSession(session.appThreadId, session.serial);

  if (!live) {
    return;
  }

  live.unopenedCompactionDispatches.push({
    clientRequestId,
    prepared,
    accepted: false,
    outcome: null,
  });
}

function settleCompactionDispatchesWhenCodexIsNotRunning(
  session: CodexBridgeSession,
  params: unknown,
): void {
  if (session.unopenedCompactionDispatches.length === 0) {
    return;
  }

  const parsed = codexThreadStatusChangedParamsSchema.safeParse(params);

  if (
    !parsed.success ||
    parsed.data.threadId !== session.codexThreadId ||
    session.openCodexTurnIds.size > 0
  ) {
    return;
  }

  const status = parsed.data.status.type;

  if (status !== "idle" && status !== "systemError") {
    return;
  }

  const outcome: UnopenedDispatchOutcome =
    status === "idle"
      ? { status: "completed" }
      : {
          status: "failed",
          error: {
            message:
              "codex reported a system error before the compaction turn started",
          },
        };

  for (const dispatch of session.unopenedCompactionDispatches) {
    if (dispatch.accepted) {
      settleUnopenedDispatch(session, dispatch, outcome);
    } else {
      dispatch.outcome = outcome;
    }
  }
}

const skillListSchema = z.object({
  data: z.array(
    z.object({
      cwd: z.string(),
      skills: z.array(
        z.object({ name: z.string(), path: z.string(), enabled: z.boolean() }),
      ),
    }),
  ),
});

async function resolveCodexSkillInput(
  session: CodexBridgeSession,
  input: PromptInput[],
) {
  if (
    !input.some(
      (chunk) =>
        chunk.type === "text" && selectedSkillMentions(chunk).length > 0,
    )
  )
    return toCodexUserInput(input);

  if (session.connection === null)
    throw new Error("Codex session is disconnected");

  const result = await session.connection.request({
    method: "skills/list",
    params: { cwds: [session.construction.cwd], forceReload: true },
    resultSchema: skillListSchema,
    timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
  });

  return toCodexUserInput(
    input,
    result.data.flatMap((entry) =>
      entry.skills.filter((skill) => skill.enabled),
    ),
  );
}

function goalCommand(input: readonly PromptInput[]): string | null {
  const item = input[0];

  if (input.length !== 1 || item?.type !== "text" || item.mentions.length !== 0)
    return null;
  const text = item.text.trim();

  return /^\/goal(?:\s|$)/u.test(text) ? text.slice(5).trim() : null;
}

async function dispatchGoalCommand(
  session: CodexBridgeSession,
  connection: CodexAppServerConnection,
  threadId: string,
  command: string,
): Promise<void> {
  const options = { timeoutMs: CHILD_REQUEST_TIMEOUT_MS };

  if (command === "") {
    const { goal } = await connection.request({
      ...options,
      method: "thread/goal/get",
      params: { threadId },
      resultSchema: z.object({ goal: codexGoalSchema.nullable() }),
    });

    session.codexGoalStatus = goal?.status ?? null;

    sendThreadDeltas(session, [
      {
        kind: "extension.state",
        extensionKind: CODEX_GOAL_EXTENSION_KIND,
        payload: goal,
      },
    ]);

    return;
  }

  session.goalCommandEpoch += 1;
  session.goalPausedForYieldTurnId = null;
  await yieldGoalPauseStore.clear(threadId);

  if (command === "clear") {
    await connection.request({
      ...options,
      method: "thread/goal/clear",
      params: { threadId },
      resultSchema: z.object({ cleared: z.boolean() }),
    });

    session.codexGoalStatus = null;

    return;
  }

  const { goal } = await connection.request({
    ...options,
    method: "thread/goal/set",
    params: {
      threadId,
      status: command === "pause" ? "paused" : "active",
      ...(command === "pause" || command === "resume"
        ? {}
        : { objective: command }),
    },
    resultSchema: z.object({ goal: codexGoalSchema }),
  });

  session.codexGoalStatus = goal.status;
}

async function handleTurnStart(
  id: string | number,
  params: TurnStartParamsShape,
): Promise<void> {
  let live: LiveSessionForTurn;

  try {
    live = await requireLiveSessionForTurn(params);
  } catch (error) {
    rejectWithCodexError(id, error);

    return;
  }

  const { session, connection } = live;

  if (params.catalogRevision !== undefined) {
    session.catalogRevision = params.catalogRevision;
  }

  const codexThreadId = session.codexThreadId;

  if (codexThreadId === null) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      `No provider thread identity for thread "${params.threadId}"`,
    );

    return;
  }

  const input: PromptInput[] = params.input;
  const decoded = decodeCodexOptions(params.options);

  const prepared = session.translator.prepareTurnStart({
    clientRequestId: params.clientRequestId,
    providerThreadId: codexThreadId,
  });

  const compaction = isStandaloneBuiltinCompactCommand(input);

  try {
    let result: unknown;

    if (compaction) {
      awaitCompactionTurn({
        clientRequestId: params.clientRequestId,
        prepared,
        session,
      });
      result = await connection.request({
        method: "thread/compact/start",
        params: { threadId: codexThreadId },
        resultSchema: ignoredChildResultSchema,
      });
    } else {
      const releaseSubAgentUnloads = session.subAgentUnloader.hold();

      try {
        await session.subAgentUnloader.settled();
        await refreshInstructionsBeforeTurn(
          session,
          connection,
          codexThreadId,
          decoded.sessionOptions.instructions,
        );

        const permissionSettings = toCodexPermissionSettings({
          additionalWorkspaceWriteRoots: decoded.additionalWorkspaceWriteRoots,
          gitWritableRoots: session.translator.getThreadGitWritableRoots(
            params.threadId,
          ),
          options: decoded.sessionOptions,
          sandboxControl: session.sandboxControl,
        });

        const command = goalCommand(input);

        if (command !== null) {
          if (
            command !== "" &&
            command !== "pause" &&
            command !== "clear" &&
            !isDeepStrictEqual(
              session.turnPermissionSettings,
              permissionSettings,
            )
          ) {
            throw new Error(
              "Send a regular message to apply the new permissions before activating a Codex goal.",
            );
          }

          await dispatchGoalCommand(
            session,
            connection,
            codexThreadId,
            command,
          );
        } else {
          const cyberAccessProgram = await resolveTurnCyberAccessProgram(
            session,
            connection,
            codexThreadId,
            decoded,
          );

          const effort =
            decoded.sessionOptions.reasoningLevel === undefined
              ? undefined
              : toCodexReasoningEffort(decoded.sessionOptions.reasoningLevel);

          const previousPermissions = session.turnPermissionSettings;

          const previousHasExplicitReasoningEffort =
            session.hasExplicitReasoningEffort;

          session.turnPermissionSettings = permissionSettings;

          if (effort !== undefined) {
            session.hasExplicitReasoningEffort = true;
          }

          result = await connection
            .request({
              method: "turn/start",
              params: {
                threadId: codexThreadId,
                input: await resolveCodexSkillInput(session, input),
                ...permissionSettings,
                model: decoded.sessionOptions.model ?? undefined,
                serviceTier: toCodexServiceTier(
                  decoded.sessionOptions.serviceTier,
                ),
                ...(effort === undefined ? {} : { effort }),
                ...(cyberAccessProgram === null ? {} : { cyberAccessProgram }),
              },
              resultSchema: ignoredChildResultSchema,
            })
            .catch((error: unknown) => {
              if (session.turnPermissionSettings === permissionSettings) {
                session.turnPermissionSettings = previousPermissions;
              }

              if (effort !== undefined) {
                session.hasExplicitReasoningEffort =
                  previousHasExplicitReasoningEffort;
              }

              throw error;
            });

          await resumeYieldPausedCodexGoalAfterTurnStart(
            session,
            connection,
            codexThreadId,
          );
        }
      } finally {
        releaseSubAgentUnloads();
      }
    }

    sendResult(id, { threadId: params.threadId });
    settleAcceptedDispatch({
      clientRequestId: params.clientRequestId,
      compaction,
      prepared,
      session,
      result,
    });
  } catch (error) {
    session.unopenedCompactionDispatches =
      session.unopenedCompactionDispatches.filter(
        (dispatch) => dispatch.clientRequestId !== params.clientRequestId,
      );
    prepared?.rollback();
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      error instanceof Error ? error.message : String(error),
    );
  }
}

const CODEX_STALE_STEER_MESSAGE_PATTERN =
  /^(?:no active turn to steer|expected active turn id `[^`]+` but found `[^`]+`)$/;

async function handleTurnSteer(
  id: string | number,
  params: TurnSteerParamsShape,
): Promise<void> {
  const session = sessionsByOmnyoThreadId.get(params.threadId);

  if (
    !session ||
    session.closing ||
    session.connection === null ||
    session.connection.exited ||
    session.codexThreadId === null
  ) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      `No active codex session for thread "${params.threadId}"`,
    );

    return;
  }

  try {
    if (params.catalogRevision !== undefined) {
      session.catalogRevision = params.catalogRevision;
    }

    const decoded = decodeCodexOptions(params.options);

    const permissionSettings = toCodexPermissionSettings({
      additionalWorkspaceWriteRoots: decoded.additionalWorkspaceWriteRoots,
      gitWritableRoots: session.translator.getThreadGitWritableRoots(
        params.threadId,
      ),
      options: decoded.sessionOptions,
      sandboxControl: session.sandboxControl,
    });

    if (
      !isDeepStrictEqual(session.turnPermissionSettings, permissionSettings)
    ) {
      if (!session.openCodexTurnIds.has(params.expectedTurnId)) {
        rejectStaleSteer(id, "The turn to steer is no longer active");

        return;
      }

      const failure = await interruptCodexTurn(
        session,
        session.codexThreadId,
        params.expectedTurnId,
      );

      if (failure !== null) throw failure;

      const settled = await waitForCodexTurnSettlement(
        session,
        params.expectedTurnId,
        INTERRUPT_SETTLEMENT_TIMEOUT_MS,
      );

      if (!settled) {
        throw new Error(
          "Codex did not stop the active turn before applying new permissions",
        );
      }

      await handleTurnStart(id, params);

      return;
    }

    const command = goalCommand(params.input);

    if (command !== null) {
      if (!session.openCodexTurnIds.has(params.expectedTurnId)) {
        rejectStaleSteer(id, "The turn to steer is no longer active");

        return;
      }

      if (command && command !== "clear" && command !== "pause") {
        await refreshInstructionsBeforeTurn(
          session,
          session.connection,
          session.codexThreadId,
          decoded.sessionOptions.instructions,
        );

        if (!session.openCodexTurnIds.has(params.expectedTurnId)) {
          rejectStaleSteer(id, "The turn to steer is no longer active");

          return;
        }
      }

      await dispatchGoalCommand(
        session,
        session.connection,
        session.codexThreadId,
        command,
      );
    } else {
      await session.connection.request({
        method: "turn/steer",
        params: {
          threadId: session.codexThreadId,
          expectedTurnId: params.expectedTurnId,
          input: await resolveCodexSkillInput(session, params.input),
        },
        resultSchema: ignoredChildResultSchema,
      });
    }

    sendThreadDeltas(session, [
      {
        kind: "input.accepted",
        clientRequestId: params.clientRequestId,
        providerTurnId: params.expectedTurnId,
      },
    ]);
    sendResult(id, { threadId: params.threadId });
  } catch (error) {
    if (
      error instanceof CodexAppServerRpcError &&
      error.code === -32600 &&
      CODEX_STALE_STEER_MESSAGE_PATTERN.test(error.message)
    ) {
      rejectStaleSteer(id, error.message);

      return;
    }

    rejectWithCodexError(id, error);
  }
}

function rejectStaleSteer(id: string | number, message: string): void {
  sendError(id, BRIDGE_JSON_RPC_ERRORS.NO_ACTIVE_TURN, message, {
    recovery: { kind: "staleTurn", message, retryable: false },
  });
}

async function handleThreadStop(
  id: string | number,
  params: ThreadStopParamsShape,
): Promise<void> {
  const session = sessionsByOmnyoThreadId.get(params.threadId);

  if (params.intent === "release") {
    if (session) {
      await releaseSession(session);
    }

    sendResult(id, { ok: true });

    return;
  }

  if (
    !session ||
    session.closing ||
    session.connection === null ||
    session.connection.exited ||
    session.codexThreadId === null ||
    params.activeTurnId === null
  ) {
    sendResult(id, { ok: true });

    return;
  }

  const ownedRootTurns = new Set(
    [...session.openCodexTurnIds].filter(
      (turnId) =>
        session.codexThreadIdsByTurnId.get(turnId) === session.codexThreadId,
    ),
  );

  const owner = session.codexThreadIdsByTurnId.get(params.activeTurnId);

  const targetTurnId =
    owner !== undefined && owner !== session.codexThreadId
      ? (ownedRootTurns.values().next().value ?? params.activeTurnId)
      : params.activeTurnId;

  const interruptFailure = await stopCodexRootTurns(
    session,
    session.codexThreadId,
    targetTurnId,
    ownedRootTurns,
  );

  const nativeStartTimedOut =
    interruptFailure !== null &&
    isCodexNoActiveTurnRejection(interruptFailure) &&
    session.responseOpenedTurns.get(targetTurnId)?.nativeStarted === false;

  if (interruptFailure !== null && !nativeStartTimedOut) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      interruptFailure.message,
    );

    return;
  }

  if (nativeStartTimedOut) {
    closeTurnCodexNoLongerRuns(session, targetTurnId);
  }

  sendThreadDeltas(
    session,
    session.translator.clearExitedChildThreadState({
      providerThreadId: session.codexThreadId,
    }),
  );
  await releaseSession(session);
  sendResult(id, { ok: true });
}

async function stopCodexRootTurns(
  session: CodexBridgeSession,
  codexThreadId: string,
  requestedTurnId: string,
  ownedRootTurns: Set<string>,
): Promise<Error | null> {
  const requestedTurnOwned = ownedRootTurns.has(requestedTurnId);

  const pending = requestedTurnOwned
    ? ownedRootTurns
    : new Set([requestedTurnId]);

  const redirected = new Set<string>();
  let turnId = requestedTurnId;

  while (pending.size > 0) {
    if (session.openCodexTurnIds.has(turnId) || !requestedTurnOwned) {
      const failure = await interruptCodexTurn(session, codexThreadId, turnId);

      if (failure !== null) {
        const prefix = `expected active turn id ${turnId} but found `;

        const actualTurnId = failure.message.startsWith(prefix)
          ? failure.message.slice(prefix.length)
          : null;

        if (
          failure instanceof CodexAppServerRpcError &&
          actualTurnId !== null &&
          actualTurnId !== turnId &&
          pending.has(actualTurnId) &&
          session.openCodexTurnIds.has(actualTurnId) &&
          session.codexThreadIdsByTurnId.get(actualTurnId) === codexThreadId &&
          !redirected.has(actualTurnId)
        ) {
          redirected.add(actualTurnId);
          turnId = actualTurnId;
          continue;
        }

        return failure;
      }

      const settled = await waitForCodexTurnSettlement(
        session,
        turnId,
        INTERRUPT_SETTLEMENT_TIMEOUT_MS,
      );

      if (!settled) {
        sendThreadDeltas(session, [
          {
            kind: "turn.boundary",
            providerTurnId: turnId,
            status: "interrupted",
          },
        ]);
      }
    }

    pending.delete(turnId);

    const nextTurnId = pending.has(requestedTurnId)
      ? requestedTurnId
      : pending.values().next().value;

    if (nextTurnId === undefined) return null;
    turnId = nextTurnId;
  }

  return null;
}

async function requestCodexTurnInterrupt(
  session: CodexBridgeSession,
  codexThreadId: string,
  codexTurnId: string,
): Promise<Error | null> {
  const connection = session.connection;

  if (connection === null || connection.exited) {
    return null;
  }

  try {
    await connection.request({
      method: "turn/interrupt",
      params: { threadId: codexThreadId, turnId: codexTurnId },
      resultSchema: ignoredChildResultSchema,
      timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
    });

    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

async function interruptCodexTurn(
  session: CodexBridgeSession,
  codexThreadId: string,
  codexTurnId: string,
): Promise<Error | null> {
  const responseOpened = session.responseOpenedTurns.get(codexTurnId);

  const awaitingNativeStart =
    responseOpened !== undefined && !responseOpened.nativeStarted;

  const failure = await requestCodexTurnInterrupt(
    session,
    codexThreadId,
    codexTurnId,
  );

  if (failure === null || !isCodexNoActiveTurnRejection(failure)) {
    return failure;
  }

  if (!awaitingNativeStart) {
    closeTurnCodexNoLongerRuns(session, codexTurnId);

    return null;
  }

  if (!session.openCodexTurnIds.has(codexTurnId)) {
    return null;
  }

  const started = await waitForNativeTurnStart(
    session,
    codexTurnId,
    INTERRUPT_SETTLEMENT_TIMEOUT_MS,
  );

  if (!session.openCodexTurnIds.has(codexTurnId)) {
    return null;
  }

  if (!started) {
    return failure;
  }

  const retryFailure = await requestCodexTurnInterrupt(
    session,
    codexThreadId,
    codexTurnId,
  );

  if (retryFailure === null || !isCodexNoActiveTurnRejection(retryFailure)) {
    return retryFailure;
  }

  closeTurnCodexNoLongerRuns(session, codexTurnId);

  return null;
}

function isCodexNoActiveTurnRejection(failure: Error): boolean {
  return (
    failure instanceof CodexAppServerRpcError &&
    failure.code === -32600 &&
    failure.message === "no active turn to interrupt"
  );
}

function closeTurnCodexNoLongerRuns(
  session: CodexBridgeSession,
  codexTurnId: string,
): void {
  if (!session.openCodexTurnIds.has(codexTurnId)) {
    return;
  }

  sendThreadDeltas(session, [
    {
      kind: "turn.boundary",
      providerTurnId: codexTurnId,
      status: "interrupted",
    },
  ]);
}

function waitForCodexTurnSettlement(
  session: CodexBridgeSession,
  codexTurnId: string,
  timeoutMs: number,
): Promise<boolean> {
  if (!session.openCodexTurnIds.has(codexTurnId)) {
    return Promise.resolve(true);
  }

  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      const waiters = session.turnSettledWaiters.get(codexTurnId);

      if (waiters !== undefined) {
        session.turnSettledWaiters.set(
          codexTurnId,
          waiters.filter((waiter) => waiter !== onSettled),
        );
      }

      resolve(false);
    }, timeoutMs);

    timer.unref?.();

    const onSettled = (): void => {
      clearTimeout(timer);
      resolve(true);
    };

    const waiters = session.turnSettledWaiters.get(codexTurnId) ?? [];
    waiters.push(onSettled);
    session.turnSettledWaiters.set(codexTurnId, waiters);
  });
}

interface ThreadRefParamsShape {
  threadId: string;
  providerThreadId: string;
}

async function handleThreadGoalClear(
  id: string | number,
  params: ThreadRefParamsShape,
): Promise<void> {
  try {
    const existingSession = sessionsByOmnyoThreadId.get(params.threadId);

    if (existingSession) {
      existingSession.goalCommandEpoch += 1;
      existingSession.goalPausedForYieldTurnId = null;
    }

    await yieldGoalPauseStore.clear(params.providerThreadId);

    const result = await withChildForThread(params.threadId, (connection) =>
      connection.request({
        method: "thread/goal/clear",
        params: { threadId: params.providerThreadId },
        resultSchema: z.object({ cleared: z.boolean() }),
        timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
      }),
    );

    const session = sessionsByOmnyoThreadId.get(params.threadId);

    if (session) {
      session.goalPausedForYieldTurnId = null;
      session.codexGoalStatus = null;
    }

    sendResult(id, result);
  } catch (error) {
    rejectWithCodexError(id, error);
  }
}

async function handleThreadMaintenance(
  id: string | number,
  params: ThreadRefParamsShape,
  request: { method: string; params: Record<string, unknown> },
  options?: {
    releaseAfter?: boolean;
    alreadyInRequestedState?: RegExp;
  },
): Promise<void> {
  const settle = async (): Promise<void> => {
    if (options?.releaseAfter) {
      const session = sessionsByOmnyoThreadId.get(params.threadId);

      if (session) {
        await releaseSession(session);
      }
    }

    sendResult(id, { ok: true });
  };

  try {
    await withChildForThread(params.threadId, (connection) =>
      sendMaintenanceRequestWithRetries(connection, request),
    );
    await settle();
  } catch (error) {
    if (
      error instanceof Error &&
      options?.alreadyInRequestedState?.test(error.message) === true
    ) {
      await settle();

      return;
    }

    rejectWithCodexError(id, error);
  }
}

function rejectWithCodexError(id: string | number, error: unknown): void {
  const message = describeCodexLaunchError(error);
  const recovery = archivedSessionHint(message);

  if (recovery !== null) {
    sendError(id, BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR, message, { recovery });

    return;
  }

  const details = codexErrorDetails(error, message);

  sendError(
    id,
    BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
    message,
    Object.keys(details).length === 0 ? undefined : details,
  );
}

async function sendMaintenanceRequestWithRetries(
  connection: CodexAppServerConnection,
  request: { method: string; params: Record<string, unknown> },
): Promise<void> {
  const sendOnce = (): Promise<unknown> =>
    connection.request({
      method: request.method,
      params: request.params,
      resultSchema: ignoredChildResultSchema,
      timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
    });

  if (request.method !== "thread/name/set") {
    await sendOnce();

    return;
  }

  for (const retryDelayMs of CODEX_RENAME_RETRY_DELAYS_MS) {
    try {
      await sendOnce();

      return;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !CODEX_EMPTY_ROLLOUT_RENAME_ERROR_PATTERN.test(error.message)
      ) {
        throw error;
      }

      process.stderr.write(
        `codex rollout is not ready; retrying rename in ${retryDelayMs}ms.\n`,
      );
      await delay(retryDelayMs);
    }
  }

  await sendOnce();
}

async function handleSkillsConfigure(
  id: string | number,
  params: CodexCommandParams<"skills/configure">,
): Promise<void> {
  configuredSkillExtraRoots = params.roots.map((root) => root.path);

  try {
    const uniqueConnections = new Set<CodexAppServerConnection>();

    for (const session of sessionsByOmnyoThreadId.values()) {
      if (
        session.closing ||
        session.connection === null ||
        session.connection.exited
      ) {
        continue;
      }

      uniqueConnections.add(session.connection);
    }

    for (const connection of uniqueConnections) {
      await connection.request({
        method: "skills/extraRoots/set",
        params: { extraRoots: configuredSkillExtraRoots },
        resultSchema: ignoredChildResultSchema,
        timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
      });
    }

    sendResult(id, { ok: true });
  } catch (error) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      error instanceof Error ? error.message : String(error),
    );
  }
}

async function handleRequest(
  request: CodexBridgeCommand & { id: string | number },
): Promise<void> {
  if (
    request.method === "thread/start" ||
    request.method === "thread/resume" ||
    request.method === "thread/fork" ||
    request.method === "turn/start" ||
    request.method === "turn/steer"
  ) {
    const { options } = request.params;

    rejectAmbientConfinement(options);
    rejectAmbientConfinement(options.providerOptions);
  }

  switch (request.method) {
    case "initialize":
      handleInitialize(request.id);
      break;
    case "model/list":
      await handleModelList(request.id, request.params.envVars);
      break;
    case "provider/health":
      sendResult(request.id, await getCodexProviderHealth());
      break;
    case "provider/usage":
      sendResult(request.id, await getCodexProviderUsage());
      break;
    case "provider/installation/status":
      sendResult(
        request.id,
        await getCodexProviderInstallationStatus(
          request.params.requirement,
          request.params.checkUpdates,
        ),
      );
      break;
    case "provider/installation/run":
      sendResult(
        request.id,
        await getCodexProviderInstallationRun(request.params.action),
      );
      break;
    case "thread/start":
      await handleThreadConstruction(request.id, request.params, {
        kind: "start",
      });
      break;
    case "thread/resume":
      await handleThreadConstruction(request.id, request.params, {
        kind: "resume",
        providerThreadId: request.params.providerThreadId,
      });
      break;
    case "thread/fork":
      await handleThreadConstruction(request.id, request.params, {
        kind: "fork",
        sourceProviderThreadId: request.params.sourceProviderThreadId,
        ...(request.params.sourceProviderCheckpointId !== undefined
          ? {
              sourceProviderCheckpointId:
                request.params.sourceProviderCheckpointId,
            }
          : {}),
      });
      break;
    case "thread/speed/set": {
      const session = sessionsByOmnyoThreadId.get(request.params.threadId);

      if (
        !session ||
        session.closing ||
        !session.connection ||
        !session.codexThreadId
      )
        throw new Error("No live Codex session is available");
      const codexThreadId = session.codexThreadId;
      const serviceTier = toCodexServiceTier(request.params.serviceTier);
      await session.connection.request({
        method: "thread/settings/update",
        params: { threadId: codexThreadId, serviceTier },
        resultSchema: ignoredChildResultSchema,
      });

      for (const turnId of session.openCodexTurnIds) {
        if (session.codexThreadIdsByTurnId.get(turnId) !== codexThreadId)
          continue;

        const result = await session.connection.request({
          method: "turn/settings/update",
          params: { threadId: codexThreadId, turnId, serviceTier },
          resultSchema: z.object({
            status: z.enum(["applied", "targetUnavailable"]),
          }),
        });

        if (result.status !== "applied" && session.openCodexTurnIds.has(turnId))
          throw new Error("Codex could not apply the speed to the active turn");
      }

      sendResult(request.id, { ok: true });
      break;
    }

    case "turn/start":
      await handleTurnStart(request.id, request.params);
      break;
    case "turn/steer":
      await handleTurnSteer(request.id, request.params);
      break;
    case "thread/stop":
      await handleThreadStop(request.id, request.params);
      break;
    case "thread/discard":
      await handleThreadMaintenance(
        request.id,
        request.params,
        {
          method: "thread/archive",
          params: { threadId: request.params.providerThreadId },
        },
        { releaseAfter: true },
      );
      break;
    case "thread/name/set":
      await handleThreadMaintenance(request.id, request.params, {
        method: "thread/name/set",
        params: {
          threadId: request.params.providerThreadId,
          name: request.params.title,
        },
      });
      break;
    case "thread/archive":
      await handleThreadMaintenance(
        request.id,
        request.params,
        {
          method: "thread/archive",
          params: { threadId: request.params.providerThreadId },
        },
        {
          releaseAfter: true,
          alreadyInRequestedState: CODEX_ALREADY_ARCHIVED_ERROR_PATTERN,
        },
      );
      break;
    case "thread/unarchive":
      await handleThreadMaintenance(
        request.id,
        request.params,
        {
          method: "thread/unarchive",
          params: { threadId: request.params.providerThreadId },
        },
        { alreadyInRequestedState: CODEX_NOT_ARCHIVED_ERROR_PATTERN },
      );
      break;
    case "thread/goal/clear":
      await handleThreadGoalClear(request.id, request.params);
      break;
    case "skills/configure":
      await handleSkillsConfigure(request.id, request.params);
      break;
  }
}

export const handleLine = bridgeRuntime.handleLine;

function killAllChildren(): Promise<void> {
  const kills: Promise<unknown>[] = [];

  for (const session of sessionsByOmnyoThreadId.values()) {
    session.closing = true;
    clearReconnectWatchdog(session);
    const connection = session.connection;
    const isShared = session.sharedConnection !== null;
    session.connection = null;
    session.sharedConnection = null;

    if (connection !== null && !isShared) {
      kills.push(Promise.resolve(connection.kill()).catch(() => undefined));
    }
  }

  sessionsByOmnyoThreadId.clear();

  for (const shared of new Set([
    ...sharedConnectionsByPoolKey.values(),
    ...activeSharedConnections,
  ])) {
    kills.push(killSharedConnection(shared));
  }

  sharedConnectionsByPoolKey.clear();
  activeSharedConnections.clear();
  clearPeriodicFootprintCheckTimer();
  modelListClient = null;
  modelListConnectionPromise = null;
  modelListEnvKey = "[]";

  for (const connection of maintenanceConnections) {
    kills.push(Promise.resolve(connection.kill()).catch(() => undefined));
  }

  maintenanceConnections.clear();

  return Promise.all(kills).then(() => undefined);
}

/** @internal Test cleanup for bridge tests that create a persistent child. */
export const experimental_killAllChildrenForTests = killAllChildren;

export const experimental_providerBridge = bridgeRuntime.providerBridge;
