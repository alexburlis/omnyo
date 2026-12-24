import type {
  AvailableModel,
  ClientTurnRequestId,
  DynamicTool,
  InstructionMode,
  JsonObject,
  PromptInput,
  PromptMode,
  ProviderCapabilities,
  ProviderFork,
  ReasoningLevel,
  RuntimePermissionPolicy,
  ServiceTier,
  SessionOptionSelections,
  ThreadEvent,
} from "@omnyo/domain";
import { PROVIDER_FORK_VALUES, YIELD_UNTIL_TOOL_NAME } from "@omnyo/domain";
import {
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_NOTIFICATION_METHODS,
  BRIDGE_REQUEST_METHODS,
  bridgeCapabilitiesSchema,
  errorNotificationSchema,
  initializeResultSchema,
  interactionRequestParamsSchema,
  modelListParamsSchema,
  negotiateGrammarVersion,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_NOTIFICATION_METHOD,
  providerRecoveryNotificationSchema,
  sessionReplacedNotificationSchema,
  threadDeltaNotificationParamsSchema,
  threadIdentityNotificationSchema,
  type BridgeCapabilities,
  type ProviderInstallationRunParams,
  type ProviderInstallationStatusParams,
} from "@omnyo/provider-bridge-protocol";
import {
  ASSEMBLER_GRAMMAR_VERSIONS,
  createDeltaAssembler,
} from "@omnyo/provider-bridge-protocol/assembler";
import {
  decodeNormalizedProviderToolCallRequest,
  isBlockedBridgeChildEnvKey,
  type BuildInteractiveResponseArgs,
  type DecodedInteractiveRequest,
  type DecodedToolCallRequest,
  type ProviderInboundRequest,
  type ProviderInteractiveResponse,
  type ProviderPostInitializeRequest,
  type ProviderRequestCommandPlan,
  type ProviderRuntimeEvent,
} from "@omnyo/provider-bridge-protocol/bridge-kit";
import type { z } from "zod";
import { parseAvailableModelList } from "./shared/available-models.js";
import { resolveBridgeWorkerProcessArgs } from "./shared/bridge-path.js";
import type {
  AgentRuntimeBridgeLaunch,
  AgentRuntimeProviderRecoveryHint,
  AgentRuntimeSkillRoot,
} from "./types.js";

export interface CreateBridgeAdapterOptions {
  additionalWorkspaceWriteRoots: readonly string[];
  getAdditionalWorkspaceWriteRoots?: () => readonly string[];
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  bridgeBundleDir?: string;
  bridgeNodeEnv?: Record<string, string>;
  bridgeNodeExecutablePath?: string;
}

export type ProviderExecutionContext = {
  additionalWorkspaceWriteRoots?: readonly string[];
  model?: string;
  serviceTier?: ServiceTier;
  reasoningLevel?: ReasoningLevel;
  promptMode?: PromptMode;
  sessionOptions?: SessionOptionSelections;
  providerOptions: JsonObject;
  instructions?: string;
  envVars?: Record<string, string>;
} & RuntimePermissionPolicy;

interface ThreadReferenceArgs {
  threadId: string;
  providerThreadId: string;
}

interface ThreadConstructionBaseArgs {
  threadId: string;
  cwd: string;
  options: ProviderExecutionContext;
  dynamicTools?: DynamicTool[];
  instructionMode: InstructionMode;
  catalogRevision?: string;
}

export interface BridgeAdapterRequests {
  modelList(
    args?: Pick<
      z.infer<typeof modelListParamsSchema>,
      "cwd" | "envVars" | "selectedModel"
    >,
  ): ProviderRequestCommandPlan;
  providerHealth(args?: { cwd?: string }): ProviderRequestCommandPlan;
  providerUsage(args?: {
    cwd?: string;
    envVars?: Record<string, string>;
  }): ProviderRequestCommandPlan;
  providerInstallationStatus(
    args: Pick<
      ProviderInstallationStatusParams,
      "cwd" | "requirement" | "checkUpdates"
    >,
  ): ProviderRequestCommandPlan;
  providerInstallationRun(
    args: Pick<ProviderInstallationRunParams, "action" | "cwd">,
  ): ProviderRequestCommandPlan;
  skillsConfigure(args: {
    skillRoots: readonly AgentRuntimeSkillRoot[];
  }): ProviderRequestCommandPlan | null;
  skillsReconfigure(args: {
    skillRoots: readonly AgentRuntimeSkillRoot[];
  }): ProviderRequestCommandPlan | null;
  threadStart(args: ThreadConstructionBaseArgs): ProviderRequestCommandPlan;
  threadResume(
    args: ThreadConstructionBaseArgs & { providerThreadId: string },
  ): ProviderRequestCommandPlan;
  threadFork(
    args: ThreadConstructionBaseArgs & {
      sourceProviderThreadId: string;
      sourceProviderCheckpointId?: string;
    },
  ): ProviderRequestCommandPlan;
  turnStart(args: {
    threadId: string;
    providerThreadId: string;
    input: PromptInput[];
    clientRequestId: ClientTurnRequestId;
    options: ProviderExecutionContext;
    catalogRevision?: string;
  }): ProviderRequestCommandPlan;
  turnSteer(args: {
    threadId: string;
    providerThreadId: string;
    expectedTurnId: string;
    input: PromptInput[];
    clientRequestId: ClientTurnRequestId;
    options: ProviderExecutionContext;
    catalogRevision?: string;
  }): ProviderRequestCommandPlan;
  threadStop(args: {
    threadId: string;
    providerThreadId: string;
    activeTurnId: string | null;
  }): ProviderRequestCommandPlan;
  threadDiscard(args: ThreadReferenceArgs): ProviderRequestCommandPlan;
  threadNameSet(
    args: ThreadReferenceArgs & { title: string },
  ): ProviderRequestCommandPlan | null;
  threadArchive(args: ThreadReferenceArgs): ProviderRequestCommandPlan | null;
  threadUnarchive(args: ThreadReferenceArgs): ProviderRequestCommandPlan | null;
  threadSpeedSet(
    args: ThreadReferenceArgs & { serviceTier: ServiceTier },
  ): ProviderRequestCommandPlan;
  threadGoalClear(args: ThreadReferenceArgs): ProviderRequestCommandPlan | null;
}

export type ProviderRecoveryHint = Omit<
  AgentRuntimeProviderRecoveryHint,
  "providerId"
>;

export interface BridgeProtocolAdapter {
  id: string;
  capabilities: BridgeEnforcedCapabilities;
  readonly approvalEnforcedBy: "runtime" | "provider";
  process: { command: string; args: string[]; env?: Record<string, string> };
  requests: BridgeAdapterRequests;
  buildPostInitializeRequests(): readonly ProviderPostInitializeRequest[];
  parseModelListResult(result: unknown): {
    models: AvailableModel[];
    selectedOnlyModels: AvailableModel[];
  };
  translateEvent(event: ProviderRuntimeEvent): ThreadEvent[];
  decodeRecoveryHint(event: ProviderRuntimeEvent): ProviderRecoveryHint | null;
  decodeToolCallRequest(
    request: ProviderInboundRequest,
  ): DecodedToolCallRequest | null;
  decodeInteractiveRequest(
    request: ProviderInboundRequest,
  ): DecodedInteractiveRequest | null;
  buildInteractiveResponse(
    args: BuildInteractiveResponseArgs,
  ): ProviderInteractiveResponse;
}

export type BridgeEnforcedCapabilities = Pick<
  ProviderCapabilities,
  | "supportsServiceTier"
  | "permissionModes"
  | "supportsFork"
  | "supportsThreadArchive"
  | "supportsThreadRename"
>;

type BridgeAdapterCapabilities = Omit<
  BridgeEnforcedCapabilities,
  "supportsFork"
> & {
  fork: ProviderFork;
};

interface BridgeProtocolAdapterOptions {
  id: string;
  capabilities: BridgeAdapterCapabilities;
  process: { command: string; args: string[]; env?: Record<string, string> };
  staticProviderOptions?: Record<string, unknown>;
  getStaticProviderOptions?: () => Record<string, unknown> | undefined;
}

function toBridgeWireOptions(
  options: ProviderExecutionContext,
  staticProviderOptions?: Record<string, unknown>,
): Record<string, unknown> {
  const {
    model,
    serviceTier,
    reasoningLevel,
    promptMode,
    sessionOptions,
    instructions,
    envVars,
    permissionMode,
    permissionScope,
    approvalReviewer,
    permissionEscalation,
  } = options;

  const providerOptions = {
    ...staticProviderOptions,
    ...options.providerOptions,
    ...(options.additionalWorkspaceWriteRoots !== undefined
      ? options.additionalWorkspaceWriteRoots.length > 0
        ? {
            additionalWorkspaceWriteRoots: [
              ...options.additionalWorkspaceWriteRoots,
            ],
          }
        : {}
      : {}),
  };

  return {
    ...(model !== undefined ? { model } : {}),
    ...(serviceTier !== undefined ? { serviceTier } : {}),
    ...(reasoningLevel !== undefined ? { reasoningLevel } : {}),
    ...(promptMode !== undefined ? { promptMode } : {}),
    ...(sessionOptions !== undefined ? { sessionOptions } : {}),
    ...(instructions !== undefined ? { instructions } : {}),
    ...(envVars !== undefined ? { envVars } : {}),
    permissionMode,
    permissionScope,
    approvalReviewer,
    permissionEscalation,
    ...(Object.keys(providerOptions).length > 0 ? { providerOptions } : {}),
  };
}

export function createBridgeProtocolAdapter(
  options: BridgeProtocolAdapterOptions,
): BridgeProtocolAdapter {
  let handshake: BridgeCapabilities = bridgeCapabilitiesSchema.parse({});
  const { fork: declaredFork, ...declaredCapabilities } = options.capabilities;

  const capabilities: BridgeEnforcedCapabilities = {
    ...declaredCapabilities,
    supportsFork: declaredFork !== "none",
  };

  function effectiveFork(): ProviderFork {
    return PROVIDER_FORK_VALUES.indexOf(handshake.fork) <
      PROVIDER_FORK_VALUES.indexOf(declaredFork)
      ? handshake.fork
      : declaredFork;
  }

  const deltaAssembler = createDeltaAssembler({ providerId: options.id });

  function gate(
    capability: keyof BridgeCapabilities & string,
    plan: ProviderRequestCommandPlan,
  ): ProviderRequestCommandPlan | null {
    return handshake[capability] === true ? plan : null;
  }

  function request(
    method: string,
    params: Record<string, unknown>,
  ): ProviderRequestCommandPlan {
    return { kind: "request", method, params };
  }

  const resolveStaticProviderOptions = ():
    | Record<string, unknown>
    | undefined =>
    options.getStaticProviderOptions?.() ?? options.staticProviderOptions;

  function cwdAndStaticProviderOptions(cwd: string | undefined) {
    const staticProviderOptions = resolveStaticProviderOptions();

    return {
      ...(cwd !== undefined ? { cwd } : {}),
      ...(staticProviderOptions !== undefined
        ? { providerOptions: staticProviderOptions }
        : {}),
    };
  }

  function sessionConstructionParams(args: ThreadConstructionBaseArgs) {
    return {
      options: toBridgeWireOptions(
        args.options,
        resolveStaticProviderOptions(),
      ),
      ...(args.dynamicTools !== undefined
        ? { dynamicTools: args.dynamicTools }
        : {}),
      ...(args.catalogRevision !== undefined
        ? { catalogRevision: args.catalogRevision }
        : {}),
      instructionMode: args.instructionMode,
    };
  }

  const adapter: BridgeProtocolAdapter = {
    id: options.id,
    capabilities,
    get approvalEnforcedBy() {
      return handshake.approvalEnforcedBy;
    },
    process: options.process,

    requests: {
      modelList(args = {}) {
        return request(BRIDGE_REQUEST_METHODS.modelList, {
          ...cwdAndStaticProviderOptions(args.cwd),
          ...(args.selectedModel === undefined
            ? {}
            : { selectedModel: args.selectedModel }),
          ...(args.envVars !== undefined ? { envVars: args.envVars } : {}),
        });
      },

      providerHealth(args = {}) {
        return request(BRIDGE_REQUEST_METHODS.providerHealth, {
          providerId: options.id,
          ...cwdAndStaticProviderOptions(args.cwd),
        });
      },

      providerUsage(args = {}) {
        return request(BRIDGE_REQUEST_METHODS.providerUsage, {
          providerId: options.id,
          ...cwdAndStaticProviderOptions(args.cwd),
          ...(args.envVars === undefined ? {} : { envVars: args.envVars }),
        });
      },

      providerInstallationStatus(args) {
        return request(BRIDGE_REQUEST_METHODS.providerInstallationStatus, {
          providerId: options.id,
          checkUpdates: args.checkUpdates,
          ...(args.requirement !== undefined
            ? { requirement: args.requirement }
            : {}),
          ...cwdAndStaticProviderOptions(args.cwd),
        });
      },

      providerInstallationRun(args) {
        return request(BRIDGE_REQUEST_METHODS.providerInstallationRun, {
          providerId: options.id,
          action: args.action,
          ...cwdAndStaticProviderOptions(args.cwd),
        });
      },

      skillsConfigure(args) {
        return handshake.skills.configure
          ? request(BRIDGE_REQUEST_METHODS.skillsConfigure, {
              roots: args.skillRoots,
            })
          : null;
      },

      skillsReconfigure(args) {
        return handshake.skills.configure &&
          handshake.skills.reconfigure === true
          ? request(BRIDGE_REQUEST_METHODS.skillsConfigure, {
              roots: args.skillRoots,
            })
          : null;
      },

      threadStart(args) {
        return request(BRIDGE_REQUEST_METHODS.threadStart, {
          threadId: args.threadId,
          cwd: args.cwd,
          ...sessionConstructionParams(args),
        });
      },

      threadResume(args) {
        return request(BRIDGE_REQUEST_METHODS.threadResume, {
          threadId: args.threadId,
          cwd: args.cwd,
          providerThreadId: args.providerThreadId,
          ...sessionConstructionParams(args),
        });
      },

      threadFork(args) {
        const fork = effectiveFork();

        if (fork === "none") {
          throw new Error(
            `Provider "${options.id}" does not support forking a thread`,
          );
        }

        if (fork === "tip" && args.sourceProviderCheckpointId !== undefined) {
          throw new Error(
            `Provider "${options.id}" can only fork at the end of a session, not from an earlier point in it`,
          );
        }

        return request(BRIDGE_REQUEST_METHODS.threadFork, {
          threadId: args.threadId,
          cwd: args.cwd,
          sourceProviderThreadId: args.sourceProviderThreadId,
          ...(args.sourceProviderCheckpointId !== undefined
            ? { sourceProviderCheckpointId: args.sourceProviderCheckpointId }
            : {}),
          ...sessionConstructionParams(args),
        });
      },

      turnStart(args) {
        return request(BRIDGE_REQUEST_METHODS.turnStart, {
          threadId: args.threadId,
          providerThreadId: args.providerThreadId,
          input: args.input,
          clientRequestId: args.clientRequestId,
          ...(args.catalogRevision !== undefined
            ? { catalogRevision: args.catalogRevision }
            : {}),
          options: toBridgeWireOptions(
            args.options,
            resolveStaticProviderOptions(),
          ),
        });
      },

      turnSteer(args) {
        return request(BRIDGE_REQUEST_METHODS.turnSteer, {
          threadId: args.threadId,
          providerThreadId: args.providerThreadId,
          expectedTurnId:
            deltaAssembler.getProviderTurnId(
              args.threadId,
              args.expectedTurnId,
            ) ?? args.expectedTurnId,
          input: args.input,
          clientRequestId: args.clientRequestId,
          ...(args.catalogRevision !== undefined
            ? { catalogRevision: args.catalogRevision }
            : {}),
          options: toBridgeWireOptions(
            args.options,
            resolveStaticProviderOptions(),
          ),
        });
      },

      threadStop(args) {
        return request(BRIDGE_REQUEST_METHODS.threadStop, {
          threadId: args.threadId,
          providerThreadId: args.providerThreadId,
          intent: args.activeTurnId !== null ? "interrupt" : "release",
          activeTurnId:
            args.activeTurnId === null
              ? null
              : (deltaAssembler.getProviderTurnId(
                  args.threadId,
                  args.activeTurnId,
                ) ?? args.activeTurnId),
        });
      },

      threadDiscard(args) {
        return request(BRIDGE_REQUEST_METHODS.threadDiscard, {
          threadId: args.threadId,
          providerThreadId: args.providerThreadId,
        });
      },

      threadNameSet(args) {
        return gate(
          "threadRename",
          request(BRIDGE_REQUEST_METHODS.threadNameSet, {
            threadId: args.threadId,
            providerThreadId: args.providerThreadId,
            title: args.title,
          }),
        );
      },

      threadArchive(args) {
        return gate(
          "threadArchive",
          request(BRIDGE_REQUEST_METHODS.threadArchive, {
            threadId: args.threadId,
            providerThreadId: args.providerThreadId,
          }),
        );
      },

      threadUnarchive(args) {
        return gate(
          "threadArchive",
          request(BRIDGE_REQUEST_METHODS.threadUnarchive, {
            threadId: args.threadId,
            providerThreadId: args.providerThreadId,
          }),
        );
      },

      threadSpeedSet(args) {
        return request(BRIDGE_REQUEST_METHODS.threadSpeedSet, {
          threadId: args.threadId,
          providerThreadId: args.providerThreadId,
          serviceTier: args.serviceTier,
        });
      },

      threadGoalClear(args) {
        return gate(
          "threadGoalClear",
          request(BRIDGE_REQUEST_METHODS.threadGoalClear, {
            threadId: args.threadId,
            providerThreadId: args.providerThreadId,
          }),
        );
      },
    },

    buildPostInitializeRequests(): readonly ProviderPostInitializeRequest[] {
      return [
        {
          required: true,
          plan: {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.initialize,
            params: {
              protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
              client: { name: "omnyo", version: "1.0.0" },
              grammarVersions: ASSEMBLER_GRAMMAR_VERSIONS,
            },
          },
          onResult(result) {
            const parsed = initializeResultSchema.safeParse(result);

            if (!parsed.success) {
              throw new Error(
                `Provider bridge "${options.id}" answered initialize with a malformed result (${parsed.error.issues
                  .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
                  .join(
                    "; ",
                  )}). The bridge and this runtime cannot negotiate a handshake; update or fix the "${options.id}" provider plugin.`,
              );
            }

            if (
              parsed.data.protocolVersion !== PROVIDER_BRIDGE_PROTOCOL_VERSION
            ) {
              throw new Error(
                `Provider bridge "${options.id}" speaks Provider Bridge Protocol version ${parsed.data.protocolVersion}, but this runtime requires version ${PROVIDER_BRIDGE_PROTOCOL_VERSION}. Update the "${options.id}" provider plugin to a build published for protocol version ${PROVIDER_BRIDGE_PROTOCOL_VERSION}.`,
              );
            }

            const grammarVersion = negotiateGrammarVersion(
              ASSEMBLER_GRAMMAR_VERSIONS,
              parsed.data.capabilities.grammarVersions,
            );

            if (grammarVersion === null) {
              const [bridgeMin, bridgeMax] =
                parsed.data.capabilities.grammarVersions;

              const [runtimeMin, runtimeMax] = ASSEMBLER_GRAMMAR_VERSIONS;
              throw new Error(
                `Provider bridge "${options.id}" speaks thread/delta grammar versions ${bridgeMin}-${bridgeMax}, but this runtime assembles versions ${runtimeMin}-${runtimeMax}. Update the "${options.id}" provider plugin or Omnyo so the two ranges overlap.`,
              );
            }

            handshake = parsed.data.capabilities;
          },
        },
      ];
    },

    parseModelListResult: parseAvailableModelList,

    translateEvent(event: ProviderRuntimeEvent): ThreadEvent[] {
      const method = event.method;

      if (method === THREAD_DELTA_NOTIFICATION_METHOD) {
        const parsed = threadDeltaNotificationParamsSchema.safeParse(
          event.params,
        );

        if (!parsed.success) {
          return [];
        }

        const { threadId, deltas, yieldOrigin } = parsed.data;
        const events = deltaAssembler.assemble({ threadId, deltas });

        if (!yieldOrigin || options.id !== yieldOrigin.providerId)
          return events;

        const turnId = deltaAssembler.getAppTurnId(
          threadId,
          yieldOrigin.providerTurnId,
        );

        const callId = deltaAssembler.getAppItemId(
          threadId,
          yieldOrigin.providerCallId,
        );

        if (!turnId || !callId) return events;

        return events.map((translated): ThreadEvent => {
          if (
            translated.scope.kind !== "turn" ||
            translated.scope.turnId !== turnId
          )
            return translated;

          if (
            translated.type === "turn/completed" &&
            translated.status === "completed" &&
            translated.providerCheckpointId === yieldOrigin.providerTurnId
          ) {
            return { ...translated, yieldOrigin };
          }

          if (
            (translated.type === "item/started" ||
              translated.type === "item/completed") &&
            translated.item.type === "toolCall" &&
            translated.item.id === callId &&
            translated.item.parentToolCallId === undefined &&
            translated.item.server === "omnyo" &&
            translated.item.tool === YIELD_UNTIL_TOOL_NAME
          ) {
            return { ...translated, item: { ...translated.item, yieldOrigin } };
          }

          return translated;
        });
      }

      if (method === BRIDGE_NOTIFICATION_METHODS.threadIdentity) {
        const parsed = threadIdentityNotificationSchema.safeParse(event.params);

        if (!parsed.success) {
          return [];
        }

        return [
          {
            type: "thread/identity",
            threadId: parsed.data.threadId,
            providerThreadId: parsed.data.providerThreadId,
            scope: { kind: "thread" },
          },
        ];
      }

      if (method === BRIDGE_NOTIFICATION_METHODS.sessionReplaced) {
        const parsed = sessionReplacedNotificationSchema.safeParse(
          event.params,
        );

        if (
          !parsed.success ||
          parsed.data.providerThreadId === null ||
          (!parsed.data.contextLost && !parsed.data.showRuntimeNote)
        ) {
          return [];
        }

        if (!parsed.data.contextLost) {
          return [
            {
              type: "provider/warning",
              threadId: parsed.data.threadId,
              providerThreadId: parsed.data.providerThreadId,
              category: "general",
              summary: parsed.data.reason,
              scope: { kind: "thread" },
            },
          ];
        }

        return [
          {
            type: "provider/warning",
            threadId: parsed.data.threadId,
            providerThreadId: parsed.data.providerThreadId,
            category: "general",
            summary:
              "Provider session was replaced; provider-side context was lost.",
            details: parsed.data.reason,
            scope: { kind: "thread" },
          },
        ];
      }

      if (method === BRIDGE_NOTIFICATION_METHODS.error) {
        const parsed = errorNotificationSchema.safeParse(event.params);

        if (
          !parsed.success ||
          parsed.data.threadId === undefined ||
          parsed.data.providerThreadId === undefined
        ) {
          return [];
        }

        return [
          {
            type: "provider/warning",
            threadId: parsed.data.threadId,
            providerThreadId: parsed.data.providerThreadId,
            category: "general",
            summary: parsed.data.message,
            scope: { kind: "thread" },
          },
        ];
      }

      return [];
    },

    decodeRecoveryHint(
      event: ProviderRuntimeEvent,
    ): ProviderRecoveryHint | null {
      if (event.method !== BRIDGE_NOTIFICATION_METHODS.providerRecovery) {
        return null;
      }

      const parsed = providerRecoveryNotificationSchema.safeParse(event.params);

      if (!parsed.success) {
        return null;
      }

      return {
        ...(parsed.data.threadId === undefined
          ? {}
          : { threadId: parsed.data.threadId }),
        kind: parsed.data.kind,
        message: parsed.data.message,
        retryable: parsed.data.retryable,
      };
    },

    decodeToolCallRequest(
      request: ProviderInboundRequest,
    ): DecodedToolCallRequest | null {
      if (typeof request.id !== "string" && typeof request.id !== "number") {
        return null;
      }

      const decoded = decodeNormalizedProviderToolCallRequest(
        request.id,
        request.method,
        request.params,
      );

      if (decoded === null) return null;
      const { threadId, turnId, callId, yieldOrigin } = decoded;

      const appTurnId =
        threadId && turnId
          ? deltaAssembler.getAppTurnId(threadId, turnId)
          : undefined;

      const appCallId =
        threadId && deltaAssembler.getAppItemId(threadId, callId);

      if (
        decoded.tool === YIELD_UNTIL_TOOL_NAME &&
        (!appTurnId ||
          !appCallId ||
          !yieldOrigin ||
          yieldOrigin.providerId !== options.id ||
          yieldOrigin.providerThreadId !== decoded.providerThreadId ||
          yieldOrigin.providerTurnId !== turnId ||
          yieldOrigin.providerCallId !== callId)
      )
        return null;

      return {
        ...decoded,
        turnId: appTurnId ?? turnId,
        callId: appCallId ?? callId,
      };
    },

    decodeInteractiveRequest(
      request: ProviderInboundRequest,
    ): DecodedInteractiveRequest | null {
      if (
        request.method !== BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest ||
        (typeof request.id !== "string" && typeof request.id !== "number")
      ) {
        return null;
      }

      const parsed = interactionRequestParamsSchema.safeParse(request.params);

      if (!parsed.success) {
        return null;
      }

      const { threadId, ...decoded } = parsed.data;
      let turnId = decoded.turnId;
      let payload = decoded.payload;

      if (threadId !== undefined) {
        turnId =
          turnId === null
            ? null
            : (deltaAssembler.getAppTurnId(threadId, turnId) ?? turnId);

        if (payload.kind === "approval") {
          payload = {
            ...payload,
            subject: {
              ...payload.subject,
              itemId:
                deltaAssembler.getAppItemId(threadId, payload.subject.itemId) ??
                payload.subject.itemId,
            },
          };
        }
      }

      return {
        requestId: request.id,
        method: request.method,
        providerThreadId: decoded.providerThreadId,
        turnId,
        payload,
        ...(threadId ? { threadId } : {}),
      };
    },

    buildInteractiveResponse(
      args: BuildInteractiveResponseArgs,
    ): ProviderInteractiveResponse {
      return args.resolution as ProviderInteractiveResponse;
    },
  };

  return adapter;
}

function resolvePluginStaticProviderOptions(
  options: CreateBridgeAdapterOptions,
): Record<string, unknown> | undefined {
  const additionalWorkspaceWriteRoots =
    options.getAdditionalWorkspaceWriteRoots?.() ??
    options.additionalWorkspaceWriteRoots;

  const staticProviderOptions = {
    ...options.bridgeLaunch.providerOptions,
    ...(additionalWorkspaceWriteRoots.length > 0
      ? { additionalWorkspaceWriteRoots: [...additionalWorkspaceWriteRoots] }
      : {}),
  };

  return Object.keys(staticProviderOptions).length > 0
    ? staticProviderOptions
    : undefined;
}

function buildPluginStaticProviderOptions(
  options: CreateBridgeAdapterOptions,
): {
  staticProviderOptions?: Record<string, unknown>;
  getStaticProviderOptions?: () => Record<string, unknown> | undefined;
} {
  if (options.getAdditionalWorkspaceWriteRoots !== undefined) {
    return {
      getStaticProviderOptions: () =>
        resolvePluginStaticProviderOptions(options),
    };
  }

  const staticProviderOptions = resolvePluginStaticProviderOptions(options);

  return staticProviderOptions !== undefined ? { staticProviderOptions } : {};
}

export function pickDeclaredBridgeEnv(
  env: NodeJS.ProcessEnv,
  names: readonly string[],
): Record<string, string> {
  const picked: Record<string, string> = {};

  for (const name of names) {
    if (isBlockedBridgeChildEnvKey(name)) {
      continue;
    }

    const value = env[name];

    if (value !== undefined && value !== "") picked[name] = value;
  }

  return picked;
}

export function createProviderForId(
  providerId: string,
  adapterOptions: CreateBridgeAdapterOptions,
): BridgeProtocolAdapter {
  const { bridgeLaunch } = adapterOptions;

  return createBridgeProtocolAdapter({
    id: providerId,
    capabilities: {
      ...bridgeLaunch.capabilities,
      permissionModes: [...bridgeLaunch.capabilities.permissionModes],
    },
    process: {
      command: adapterOptions.bridgeNodeExecutablePath ?? "node",
      args: [
        ...resolveBridgeWorkerProcessArgs({
          ...(adapterOptions.bridgeBundleDir === undefined
            ? {}
            : { bridgeBundleDir: adapterOptions.bridgeBundleDir }),
        }),
        bridgeLaunch.source.artifactPath,
        bridgeLaunch.pluginId,
        bridgeLaunch.dataDir,
      ],
      env: {
        ...pickDeclaredBridgeEnv(process.env, bridgeLaunch.envPassthrough),
        ...adapterOptions.bridgeNodeEnv,
      },
    },
    ...buildPluginStaticProviderOptions(adapterOptions),
  });
}
