import { z } from "zod";
import { completedTurnDisplaySchema } from "./completed-turn-display.js";
import {
  permissionModeSchema,
  promptMentionCommandTriggerSchema,
  reasoningLevelSchema,
  serviceTierSchema,
} from "./shared-types.js";
import { extensionKindSchema } from "./provider-extension-kind.js";
import { threadSessionOptionSchema } from "./thread-provider-state.js";
import { threadEventItemPresentationSchema } from "./item-presentation.js";

export const modelReasoningEffortSchema = z.object({
  reasoningEffort: reasoningLevelSchema,
  label: z.string().min(1).optional(),
  description: z.string(),
});

export type ModelReasoningEffort = z.infer<typeof modelReasoningEffortSchema>;

export const modelServiceTierSchema = z.object({
  id: serviceTierSchema,
  label: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
});

export type ModelServiceTier = z.infer<typeof modelServiceTierSchema>;

export const availableModelSchema = z.object({
  id: z.string(),
  model: z.string(),
  displayName: z.string(),
  routeProviderId: z.string().min(1).optional(),
  description: z.string(),
  reasoningDiscovery: z.enum(["unknown", "known"]).optional(),
  supportedReasoningEfforts: z.array(modelReasoningEffortSchema),
  defaultReasoningEffort: reasoningLevelSchema,
  supportedServiceTiers: z.array(modelServiceTierSchema).optional(),
  sessionOptions: z.array(threadSessionOptionSchema).max(64).optional(),
  isDefault: z.boolean(),
});

export type AvailableModel = z.infer<typeof availableModelSchema>;

export const providerModelCatalogScopeSchema = z.enum(["host", "workspace"]);

export type ProviderModelCatalogScope = z.infer<
  typeof providerModelCatalogScopeSchema
>;

const providerCapabilitiesSchema = z.object({
  supportsThreadArchive: z.boolean(),
  supportsThreadRename: z.boolean(),
  supportsServiceTier: z.boolean(),
  supportsNativeUserQuestion: z.boolean(),
  supportsFork: z.boolean(),
  supportsSessionRewind: z.boolean(),
  interactiveOnly: z.boolean().optional(),
  permissionModes: z.array(permissionModeSchema).min(1),
  modelCatalogScope: providerModelCatalogScopeSchema,
});

export type ProviderCapabilities = z.infer<typeof providerCapabilitiesSchema>;

export function isInteractiveOnlyProvider(
  provider:
    | { capabilities?: Pick<ProviderCapabilities, "interactiveOnly"> }
    | null
    | undefined,
): boolean {
  return provider?.capabilities?.interactiveOnly === true;
}

const providerComposerCommandSchema = z.object({
  trigger: promptMentionCommandTriggerSchema,
  name: z
    .string()
    .min(1)
    .regex(/^[^\s/$]+$/u),
  trailingText: z.string().regex(/^\s*$/u),
});

export type ProviderComposerCommand = z.infer<
  typeof providerComposerCommandSchema
>;

const providerComposerActionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("skills"),
    trigger: promptMentionCommandTriggerSchema,
  }),
  z.object({
    kind: z.literal("plan"),
    command: providerComposerCommandSchema,
  }),
  z.object({
    kind: z.literal("goal"),
    command: providerComposerCommandSchema,
  }),
]);

export type ProviderComposerAction = z.infer<
  typeof providerComposerActionSchema
>;

export const providerStringsSchema = z.object({
  signInHint: z.string().min(1),
  expiredHint: z.string().min(1),
  installUrl: z.string().min(1),
  brandPrefix: z.string().min(1).optional(),
  planModeCopy: z.string().min(1).optional(),
  iconTint: z
    .object({ light: z.string().min(1), dark: z.string().min(1) })
    .optional(),
});

export const providerOptionDescriptorSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().min(1).optional(),
});

export type ProviderOptionDescriptor = z.infer<
  typeof providerOptionDescriptorSchema
>;

export const providerExtensionKindInfoSchema = z.object({
  item: z.boolean(),
  state: z.boolean(),
});

export const providerExtensionKindsSchema = z.record(
  extensionKindSchema,
  providerExtensionKindInfoSchema,
);

export type ProviderExtensionKinds = z.infer<
  typeof providerExtensionKindsSchema
>;

export const providerInfoSchema = z.object({
  id: z.string(),
  pluginId: z.string().min(1),
  displayName: z.string(),
  family: z.string().min(1).optional(),
  icon: z.object({ glyph: z.string().min(1) }).optional(),
  logoUrl: z.string().min(1).nullable(),
  maintenance: z.object({
    health: z.boolean(),
    usage: z.boolean(),
    installation: z.boolean(),
  }),
  capabilities: providerCapabilitiesSchema,
  composerActions: z.array(providerComposerActionSchema),
  completedTurnDisplay: completedTurnDisplaySchema,
  available: z.boolean(),
  strings: providerStringsSchema.optional(),
  serviceTiers: z.array(providerOptionDescriptorSchema).optional(),
  reasoningLevels: z.array(providerOptionDescriptorSchema).optional(),
  extensionKinds: providerExtensionKindsSchema.optional(),
});

export type ProviderInfo = z.infer<typeof providerInfoSchema>;

export const providerRecoveryKindValues = [
  "sessionArchived",
  "authRequired",
  "restartRecommended",
  "staleTurn",
  "rateLimited",
] as const;

export const providerRecoveryKindSchema = z.enum(providerRecoveryKindValues);

export type ProviderRecoveryKind = z.infer<typeof providerRecoveryKindSchema>;

export const toolCallOutputItemSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("inputText"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("inputImage"),
    imageUrl: z.string(),
  }),
]);

export const YIELD_UNTIL_TOOL_NAME = "yieldUntil";

export const yieldOriginSchema = z
  .object({
    version: z.literal(1),
    providerId: z.literal("codex"),
    providerThreadId: z.string().min(1),
    providerTurnId: z.string().min(1),
    providerCallId: z.string().min(1),
  })
  .strict();

export type YieldOrigin = z.infer<typeof yieldOriginSchema>;

export const toolCallRequestSchema = z.object({
  yieldOrigin: yieldOriginSchema.optional(),
  catalogRevision: z.string().min(1).optional(),
  requestId: z.union([z.string().min(1), z.number()]),
  threadId: z.string().min(1),
  providerThreadId: z.string().min(1),
  turnId: z.string().min(1),
  callId: z.string().min(1),
  tool: z.string().min(1),
  arguments: z.unknown().optional(),
});

export type ToolCallRequest = z.infer<typeof toolCallRequestSchema>;

export const toolCallResponseSchema = z.object({
  contentItems: z.array(toolCallOutputItemSchema),
  success: z.boolean(),
});

export type ToolCallResponse = z.infer<typeof toolCallResponseSchema>;

export const dynamicToolExposureSchema = z.enum([
  "eager",
  "deferred-native",
  "deferred-lookup",
]);

export type DynamicToolExposure = z.infer<typeof dynamicToolExposureSchema>;

export const dynamicToolSchema = z.object({
  name: z.string(),
  description: z.string(),
  inputSchema: z.unknown(),
  presentation: threadEventItemPresentationSchema.optional(),
  exposure: dynamicToolExposureSchema.optional(),
  searchHint: z.string().min(1).max(512).optional(),
});

export type DynamicTool = z.infer<typeof dynamicToolSchema>;
