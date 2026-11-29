import type {
  ClaudeProfileSelection,
  PermissionMode,
  ReasoningLevel,
  ServiceTier,
  SessionOptionSelections,
} from "@omnyo/domain";
import type {
  CreateExecutionInputSources,
  ExecutionInputFieldSource,
  ExistingThreadExecutionInputSources,
  SystemProvidersQuery,
} from "@omnyo/server-contract";
import type {
  StoredPermissionMode,
  StoredReasoningLevel,
  StoredServiceTier,
} from "./persisted-selection-fields";

type ThreadCreationOptionsScope = "new-thread" | "component-local";

export interface ThreadPromptSelections {
  selectedProviderId: string;
  selectedModel: string;
  serviceTier: ServiceTier | undefined;
  reasoningLevel: ReasoningLevel;
  permissionMode: PermissionMode;
  environmentSelectionValue: string;
}

export type ThreadPromptField = keyof ThreadPromptSelections;

export type ScopedExecutionInputSources =
  | CreateExecutionInputSources
  | ExistingThreadExecutionInputSources;

export interface UsePromptModelReasoningOptions {
  claudeProfile?: ClaudeProfileSelection;
  automaticClaudeProfile?: boolean;
  claudeProjectId?: string;
  resolveClaudeProfileHostId?: (routing: SystemProvidersQuery) => string | null;
  enabled?: boolean;
  environmentId?: string;
  environmentHostId?: string;
  scope?: ThreadCreationOptionsScope;
  resetKey?: string | number | null;
  initialProviderId?: string;
  preferReadyProviderWhenUnset?: boolean;
  initialModel?: string;
  initialServiceTier?: ServiceTier;
  initialReasoningLevel?: ReasoningLevel;
  initialPermissionMode?: PermissionMode;
  initialEnvironmentSelectionValue?: string;
  sessionOptionSelections?: SessionOptionSelections;
  preferenceProjectId?: string | null;
  resolveProviderRouting?: (
    environmentSelectionValue: string,
  ) => SystemProvidersQuery;
}

export interface UseNewThreadCreationOptions extends UsePromptModelReasoningOptions {
  scope?: "new-thread";
}

export interface UseComponentLocalCreationOptions extends UsePromptModelReasoningOptions {
  scope: "component-local";
}

interface StoredCreateExecutionValues {
  selectedProviderId: string;
  selectedModel: string;
  serviceTier: StoredServiceTier;
  reasoningLevel: StoredReasoningLevel;
  permissionMode: StoredPermissionMode;
}

interface EffectiveCreateExecutionValues {
  selectedProviderId: string;
  selectedModel: string;
  serviceTier: ServiceTier | undefined;
  reasoningLevel: ReasoningLevel;
  permissionMode: PermissionMode;
}

interface BuildExecutionInputSourcesArgs {
  effectiveValues: EffectiveCreateExecutionValues;
  forceExplicitModel?: boolean;
  initialProviderSource?: ExecutionInputFieldSource;
  scope: ThreadCreationOptionsScope;
  storedValues: StoredCreateExecutionValues;
  touchedFields: ReadonlySet<ThreadPromptField>;
}

interface SyncThreadPromptSelectionsArgs {
  currentSelections: ThreadPromptSelections;
  nextSelections: ThreadPromptSelections;
  touchedFields: ReadonlySet<ThreadPromptField>;
}

interface UpdateThreadPromptSelectionsArgs {
  currentSelections: ThreadPromptSelections;
  field: ThreadPromptField;
  value: ThreadPromptSelections[ThreadPromptField];
}

interface ResolveCreateExecutionInputSourceArgs {
  hasStoredValue: boolean;
  hasValue: boolean;
  initialSource?: ExecutionInputFieldSource;
  touched: boolean;
}

interface ResolvePermissionModeSelectionArgs {
  rawPermissionMode: PermissionMode;
  permissionModes: readonly PermissionMode[];
}

function hasValue(value: string): boolean {
  return value.length > 0;
}

function resolveCreateExecutionInputSource({
  hasStoredValue,
  hasValue,
  initialSource,
  touched,
}: ResolveCreateExecutionInputSourceArgs):
  | ExecutionInputFieldSource
  | undefined {
  if (!hasValue) {
    return undefined;
  }

  if (touched) {
    return "explicit";
  }

  if (hasStoredValue) {
    return "client-preference";
  }

  return initialSource;
}

export function getInitialThreadPromptSelections(
  options?: UsePromptModelReasoningOptions,
): ThreadPromptSelections {
  return {
    selectedProviderId: options?.initialProviderId ?? "",
    selectedModel: options?.initialModel ?? "",
    serviceTier: options?.initialServiceTier,
    reasoningLevel: options?.initialReasoningLevel ?? "medium",
    permissionMode: options?.initialPermissionMode ?? "auto",
    environmentSelectionValue: options?.initialEnvironmentSelectionValue ?? "",
  };
}

export function syncUntouchedThreadPromptSelections({
  currentSelections,
  nextSelections,
  touchedFields,
}: SyncThreadPromptSelectionsArgs): ThreadPromptSelections {
  let changed = false;
  const updatedSelections = { ...currentSelections };

  if (
    !touchedFields.has("selectedProviderId") &&
    currentSelections.selectedProviderId !== nextSelections.selectedProviderId
  ) {
    updatedSelections.selectedProviderId = nextSelections.selectedProviderId;
    changed = true;
  }

  if (
    !touchedFields.has("selectedModel") &&
    currentSelections.selectedModel !== nextSelections.selectedModel
  ) {
    updatedSelections.selectedModel = nextSelections.selectedModel;
    changed = true;
  }

  if (
    !touchedFields.has("serviceTier") &&
    currentSelections.serviceTier !== nextSelections.serviceTier
  ) {
    updatedSelections.serviceTier = nextSelections.serviceTier;
    changed = true;
  }

  if (
    !touchedFields.has("reasoningLevel") &&
    currentSelections.reasoningLevel !== nextSelections.reasoningLevel
  ) {
    updatedSelections.reasoningLevel = nextSelections.reasoningLevel;
    changed = true;
  }

  if (
    !touchedFields.has("permissionMode") &&
    currentSelections.permissionMode !== nextSelections.permissionMode
  ) {
    updatedSelections.permissionMode = nextSelections.permissionMode;
    changed = true;
  }

  if (
    !touchedFields.has("environmentSelectionValue") &&
    currentSelections.environmentSelectionValue !==
      nextSelections.environmentSelectionValue
  ) {
    updatedSelections.environmentSelectionValue =
      nextSelections.environmentSelectionValue;
    changed = true;
  }

  return changed ? updatedSelections : currentSelections;
}

export function updateThreadPromptSelections({
  currentSelections,
  field,
  value,
}: UpdateThreadPromptSelectionsArgs): ThreadPromptSelections {
  if (currentSelections[field] === value) {
    return currentSelections;
  }

  return {
    ...currentSelections,
    [field]: value,
  };
}

export function buildExecutionInputSources({
  effectiveValues,
  forceExplicitModel = false,
  initialProviderSource,
  scope,
  storedValues,
  touchedFields,
}: BuildExecutionInputSourcesArgs): ScopedExecutionInputSources {
  const usesStoredValues = scope === "new-thread";

  const hasTouchedExecutionField =
    touchedFields.has("selectedProviderId") ||
    touchedFields.has("selectedModel") ||
    touchedFields.has("serviceTier") ||
    touchedFields.has("reasoningLevel") ||
    touchedFields.has("permissionMode");

  const forcesExplicitExecutionFields =
    scope === "component-local" && hasTouchedExecutionField;

  if (!usesStoredValues && scope !== "component-local") {
    return {};
  }

  const providerSource = resolveCreateExecutionInputSource({
    hasStoredValue:
      usesStoredValues &&
      hasValue(storedValues.selectedProviderId) &&
      storedValues.selectedProviderId === effectiveValues.selectedProviderId,
    hasValue: hasValue(effectiveValues.selectedProviderId),
    initialSource: initialProviderSource,
    touched: touchedFields.has("selectedProviderId"),
  });

  const modelSource = resolveCreateExecutionInputSource({
    hasStoredValue:
      usesStoredValues &&
      hasValue(storedValues.selectedModel) &&
      storedValues.selectedModel === effectiveValues.selectedModel,
    hasValue: hasValue(effectiveValues.selectedModel),
    touched:
      forceExplicitModel ||
      forcesExplicitExecutionFields ||
      touchedFields.has("selectedModel"),
  });

  const serviceTierSource = resolveCreateExecutionInputSource({
    hasStoredValue:
      usesStoredValues &&
      storedValues.serviceTier !== "" &&
      storedValues.serviceTier === effectiveValues.serviceTier,
    hasValue: effectiveValues.serviceTier !== undefined,
    touched: forcesExplicitExecutionFields || touchedFields.has("serviceTier"),
  });

  const reasoningLevelSource = resolveCreateExecutionInputSource({
    hasStoredValue: usesStoredValues && storedValues.reasoningLevel !== "",
    hasValue: hasValue(effectiveValues.reasoningLevel),
    touched:
      forcesExplicitExecutionFields || touchedFields.has("reasoningLevel"),
  });

  const permissionModeSource = resolveCreateExecutionInputSource({
    hasStoredValue: usesStoredValues && storedValues.permissionMode !== "",
    hasValue: hasValue(effectiveValues.permissionMode),
    touched:
      forcesExplicitExecutionFields || touchedFields.has("permissionMode"),
  });

  if (scope === "component-local") {
    return {
      ...(modelSource ? { model: modelSource } : {}),
      ...(serviceTierSource ? { serviceTier: serviceTierSource } : {}),
      ...(reasoningLevelSource ? { reasoningLevel: reasoningLevelSource } : {}),
      ...(permissionModeSource ? { permissionMode: permissionModeSource } : {}),
    };
  }

  return {
    ...(providerSource ? { providerId: providerSource } : {}),
    ...(modelSource ? { model: modelSource } : {}),
    ...(serviceTierSource ? { serviceTier: serviceTierSource } : {}),
    ...(reasoningLevelSource ? { reasoningLevel: reasoningLevelSource } : {}),
    ...(permissionModeSource ? { permissionMode: permissionModeSource } : {}),
  };
}

export function resolvePermissionModeSelection({
  rawPermissionMode,
  permissionModes,
}: ResolvePermissionModeSelectionArgs): PermissionMode {
  if (permissionModes.includes(rawPermissionMode)) {
    return rawPermissionMode;
  }

  if (permissionModes.includes("auto")) {
    return "auto";
  }

  if (permissionModes.includes("full")) {
    return "full";
  }

  return permissionModes[0] ?? "auto";
}

const GEMINI_ORCHESTRATOR_PREFIX = "gemini-pro-orchestrator-";

const AUTO_GEMINI_PREFIX = "auto-gemini-";

const GEMINI_MODEL_PREFIX = "gemini-";

const GEMINI_TRAILING_QUALIFIERS = new Set(["preview", "exp", "latest"]);

const GEMINI_DATED_QUALIFIERS = new Set(["preview", "exp"]);

function formatGeminiSlugToken(token: string): string {
  if (/^\d+(?:\.\d+)*$/u.test(token)) {
    return token;
  }

  if (/^[a-z]+$/iu.test(token)) {
    return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
  }

  return token;
}

function formatGeminiRestTokens(tokens: readonly string[]): string | null {
  if (tokens.length === 0 || tokens.some((token) => token.length === 0)) {
    return null;
  }

  const lastToken = tokens.at(-1)!;

  if (
    tokens.length >= 2 &&
    GEMINI_TRAILING_QUALIFIERS.has(lastToken.toLowerCase())
  ) {
    const base = tokens.slice(0, -1).map(formatGeminiSlugToken).join(" ");

    return `Gemini ${base} (${formatGeminiSlugToken(lastToken)})`;
  }

  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]!;

    if (!GEMINI_DATED_QUALIFIERS.has(token.toLowerCase())) {
      continue;
    }

    const tail = tokens.slice(index + 1);

    if (
      tail.length >= 1 &&
      tail.length <= 3 &&
      tail.every((part) => /^\d+$/u.test(part))
    ) {
      const base = tokens.slice(0, index).map(formatGeminiSlugToken).join(" ");

      return `Gemini ${base} (${formatGeminiSlugToken(token)} ${tail.join("-")})`;
    }
  }

  return `Gemini ${tokens.map(formatGeminiSlugToken).join(" ")}`;
}

function formatGeminiModelLabel(value: string): string | null {
  const trimmed = value.trim();

  if (trimmed === "" || /\s/u.test(trimmed) || trimmed.includes("/")) {
    return null;
  }

  const lower = trimmed.toLowerCase();

  if (
    lower === "antigravity-orchestrator" ||
    lower === "gemini-pro-orchestrator"
  ) {
    return "Orchestrator";
  }

  if (lower.startsWith(GEMINI_ORCHESTRATOR_PREFIX)) {
    const variantTokens = trimmed
      .slice(GEMINI_ORCHESTRATOR_PREFIX.length)
      .split("-");

    if (
      variantTokens.length === 0 ||
      variantTokens.some((token) => token.length === 0)
    ) {
      return null;
    }

    return `Orchestrator (${variantTokens.map(formatGeminiSlugToken).join(" ")})`;
  }

  if (lower.startsWith(AUTO_GEMINI_PREFIX)) {
    const restTokens = trimmed.slice(AUTO_GEMINI_PREFIX.length).split("-");

    if (
      restTokens.length === 0 ||
      restTokens.some((token) => token.length === 0)
    ) {
      return null;
    }

    return `Auto (Gemini ${restTokens.map(formatGeminiSlugToken).join(" ")})`;
  }

  if (lower.startsWith(GEMINI_MODEL_PREFIX)) {
    return formatGeminiRestTokens(
      trimmed.slice(GEMINI_MODEL_PREFIX.length).split("-"),
    );
  }

  return null;
}

export function formatModelLabel(value: string): string {
  const geminiLabel = formatGeminiModelLabel(value);

  if (geminiLabel !== null) {
    return geminiLabel;
  }

  return value
    .split("-")
    .map((part) => {
      if (part.toLowerCase() === "gpt") return "GPT";

      if (/^\d+(\.\d+)*$/.test(part)) return part;

      if (/^[a-z]+$/i.test(part)) {
        return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
      }

      return part;
    })
    .join("-");
}
