import {
  compareReasoningLevels,
  formatAcpModelDisplayName,
  reasoningEffortsForLevels,
  type AvailableModel,
  type PermissionMode,
  type PromptMode,
  type ReasoningLevel,
} from "@omnyo/domain";
import type { AcpConfigOption, AcpSessionModels } from "./wire.js";

export const ANTIGRAVITY_MINIMUM_SUPPORTED_VERSION = "1.5.1";

export const ANTIGRAVITY_LEGACY_ORCHESTRATOR_MODEL_ID =
  "antigravity-orchestrator";

const ANTIGRAVITY_NATIVE_ORCHESTRATOR_PREFIX = "gemini-pro-orchestrator";

const EFFORT_SUFFIX_BY_LEVEL: ReadonlyArray<readonly [string, ReasoningLevel]> =
  [
    ["-xhigh", "xhigh"],
    ["-medium", "medium"],
    ["-high", "high"],
    ["-low", "low"],
    ["-max", "max"],
  ];

const PARSED_EFFORT_BY_LABEL: Readonly<Record<string, ReasoningLevel>> = {
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  "extra high": "xhigh",
  extra: "xhigh",
  max: "max",
};

export interface AntigravitySemver {
  major: number;
  minor: number;
  patch: number;
}

const MINIMUM_SUPPORTED_SEMVER: AntigravitySemver = {
  major: 1,
  minor: 5,
  patch: 1,
};

export function parseAntigravityVersion(
  version: string | null | undefined,
): AntigravitySemver | null {
  if (typeof version !== "string") {
    return null;
  }

  const trimmed = version.trim();

  if (trimmed === "") {
    return null;
  }

  const match = /(\d+)\.(\d+)\.(\d+)/u.exec(trimmed);

  if (!match) {
    return null;
  }

  const major = Number.parseInt(match[1]!, 10);
  const minor = Number.parseInt(match[2]!, 10);
  const patch = Number.parseInt(match[3]!, 10);

  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }

  return { major, minor, patch };
}

export function isAntigravityVersionSupported(
  version: string | null | undefined,
): boolean {
  const parsed = parseAntigravityVersion(version);

  if (parsed === null) {
    return false;
  }

  if (parsed.major !== MINIMUM_SUPPORTED_SEMVER.major) {
    return parsed.major > MINIMUM_SUPPORTED_SEMVER.major;
  }

  if (parsed.minor !== MINIMUM_SUPPORTED_SEMVER.minor) {
    return parsed.minor > MINIMUM_SUPPORTED_SEMVER.minor;
  }

  return parsed.patch >= MINIMUM_SUPPORTED_SEMVER.patch;
}

export function antigravityUnsupportedVersionMessage(
  version?: string | null,
): string {
  const trimmed = typeof version === "string" ? version.trim() : "";

  return trimmed !== ""
    ? `Antigravity ${trimmed} is unsupported. Omnyo requires Antigravity ${ANTIGRAVITY_MINIMUM_SUPPORTED_VERSION} or newer.`
    : `Omnyo requires Antigravity ${ANTIGRAVITY_MINIMUM_SUPPORTED_VERSION} or newer.`;
}

export function isAntigravityOrchestratorModelId(
  modelId: string | null | undefined,
): boolean {
  if (!modelId) {
    return false;
  }

  return (
    modelId === ANTIGRAVITY_LEGACY_ORCHESTRATOR_MODEL_ID ||
    modelId === ANTIGRAVITY_NATIVE_ORCHESTRATOR_PREFIX ||
    modelId.startsWith(`${ANTIGRAVITY_NATIVE_ORCHESTRATOR_PREFIX}-`)
  );
}

export function parseAntigravityVariant(
  modelId: string,
  name: string | undefined,
  knownBaseIds?: ReadonlySet<string>,
): { baseId: string; baseName: string; effort: ReasoningLevel | undefined } {
  const trimmedName = (name ?? modelId).trim();

  if (knownBaseIds?.has(modelId)) {
    const parenMatch = /^(.+?)\s*\(([^()]+)\)$/u.exec(trimmedName);

    const parsedEffort = parenMatch
      ? PARSED_EFFORT_BY_LABEL[parenMatch[2]!.trim().toLowerCase()]
      : undefined;

    return {
      baseId: modelId,
      baseName: trimmedName,
      effort: parsedEffort,
    };
  }

  for (const [suffix, effort] of EFFORT_SUFFIX_BY_LEVEL) {
    if (!modelId.endsWith(suffix)) {
      continue;
    }

    const candidateBase = modelId.slice(0, -suffix.length);

    if (
      knownBaseIds &&
      knownBaseIds.size > 0 &&
      !knownBaseIds.has(candidateBase)
    ) {
      continue;
    }

    const parenMatch = /^(.+?)\s*\(([^()]+)\)$/u.exec(trimmedName);

    const baseName =
      parenMatch &&
      PARSED_EFFORT_BY_LABEL[parenMatch[2]!.trim().toLowerCase()] === effort
        ? parenMatch[1]!.trim()
        : trimmedName;

    return {
      baseId: candidateBase,
      baseName,
      effort,
    };
  }

  return {
    baseId: modelId,
    baseName: trimmedName,
    effort: undefined,
  };
}

function defaultEffortForSupported(
  efforts: readonly ReasoningLevel[],
): ReasoningLevel {
  if (efforts.includes("high")) {
    return "high";
  }

  if (efforts.includes("medium")) {
    return "medium";
  }

  return efforts[0] ?? "high";
}

function stripRedundantEffortSuffix(
  displayName: string,
  efforts: readonly ReasoningLevel[],
): string {
  if (efforts.length === 0) {
    return displayName;
  }

  const parenMatch = /^(.+?)\s*\(([^()]+)\)$/u.exec(displayName);

  if (!parenMatch) {
    return displayName;
  }

  const parsedEffort =
    PARSED_EFFORT_BY_LABEL[parenMatch[2]!.trim().toLowerCase()];

  if (parsedEffort === undefined || !efforts.includes(parsedEffort)) {
    return displayName;
  }

  return parenMatch[1]!.trim();
}

export function resolveAntigravityNativeModelId(
  requestedModelId: string,
  availableModelIds: readonly string[],
): string {
  if (requestedModelId !== ANTIGRAVITY_LEGACY_ORCHESTRATOR_MODEL_ID) {
    return requestedModelId;
  }

  if (availableModelIds.includes(ANTIGRAVITY_NATIVE_ORCHESTRATOR_PREFIX)) {
    return ANTIGRAVITY_NATIVE_ORCHESTRATOR_PREFIX;
  }

  const highSlug = `${ANTIGRAVITY_NATIVE_ORCHESTRATOR_PREFIX}-high`;

  if (availableModelIds.includes(highSlug)) {
    return highSlug;
  }

  const firstPrefixed = availableModelIds.find((id) =>
    id.startsWith(`${ANTIGRAVITY_NATIVE_ORCHESTRATOR_PREFIX}-`),
  );

  return firstPrefixed ?? requestedModelId;
}

export function buildAntigravityModelCatalog(args: {
  configOptions?: readonly AcpConfigOption[] | undefined;
  sessionModels?: AcpSessionModels | undefined;
}): {
  models: AvailableModel[];
  selectedOnlyModels: AvailableModel[];
} | null {
  const modelOption = (args.configOptions ?? []).find(
    (option) => option.category === "model" || option.id === "model",
  );

  const configValues = modelOption?.options ?? [];
  const availableVariants = args.sessionModels?.availableModels ?? [];

  if (configValues.length === 0 && availableVariants.length === 0) {
    return null;
  }

  const knownBaseIds = new Set<string>(
    configValues.map((option) => option.value),
  );

  const variantEffortsByModel = new Map<string, Set<ReasoningLevel>>();
  const seenInAvailableVariants = new Set<string>();
  const displayNameByModel = new Map<string, string>();
  const orderedModelIds: string[] = [];

  for (const option of configValues) {
    orderedModelIds.push(option.value);
    displayNameByModel.set(option.value, (option.name ?? option.value).trim());
    variantEffortsByModel.set(option.value, new Set());
  }

  const defaultVariant = parseAntigravityVariant(
    args.sessionModels?.currentModelId ?? "",
    undefined,
    knownBaseIds,
  );

  const currentBaseId = modelOption?.currentValue ?? defaultVariant.baseId;

  for (const variant of availableVariants) {
    const parsed = parseAntigravityVariant(
      variant.modelId,
      variant.name,
      knownBaseIds,
    );

    seenInAvailableVariants.add(parsed.baseId);

    if (!variantEffortsByModel.has(parsed.baseId)) {
      orderedModelIds.push(parsed.baseId);
      variantEffortsByModel.set(parsed.baseId, new Set());
    }

    if (!displayNameByModel.has(parsed.baseId)) {
      displayNameByModel.set(parsed.baseId, parsed.baseName);
    }

    if (parsed.effort !== undefined) {
      variantEffortsByModel.get(parsed.baseId)!.add(parsed.effort);
    }
  }

  const models: AvailableModel[] = [];
  const addedIds = new Set<string>();

  const appendModel = (baseId: string): void => {
    if (addedIds.has(baseId)) {
      return;
    }

    addedIds.add(baseId);
    const rawDisplayName = displayNameByModel.get(baseId) ?? baseId;
    const formatted = formatAcpModelDisplayName(baseId, rawDisplayName);

    const efforts = [...(variantEffortsByModel.get(baseId) ?? [])].sort(
      compareReasoningLevels,
    );

    const hasKnownReasoning =
      efforts.length > 0 ||
      seenInAvailableVariants.has(baseId) ||
      isAntigravityOrchestratorModelId(baseId);

    const displayName = stripRedundantEffortSuffix(formatted, efforts);

    models.push({
      id: baseId,
      model: baseId,
      displayName,
      description: "",
      reasoningDiscovery: hasKnownReasoning ? "known" : "unknown",
      supportedReasoningEfforts: reasoningEffortsForLevels(efforts),
      supportedServiceTiers: [],
      defaultReasoningEffort: defaultEffortForSupported(efforts),
      isDefault: baseId === currentBaseId,
    });
  };

  for (const option of configValues) {
    appendModel(option.value);
  }

  for (const baseId of orderedModelIds) {
    appendModel(baseId);
  }

  const selectedOnlyModels: AvailableModel[] = [];

  const nativeOrchestratorModels = models.filter(
    (model) =>
      isAntigravityOrchestratorModelId(model.id) &&
      model.id !== ANTIGRAVITY_LEGACY_ORCHESTRATOR_MODEL_ID,
  );

  const primaryOrchestrator =
    nativeOrchestratorModels.find(
      (model) => model.id === ANTIGRAVITY_NATIVE_ORCHESTRATOR_PREFIX,
    ) ?? nativeOrchestratorModels[0];

  if (
    primaryOrchestrator !== undefined &&
    !addedIds.has(ANTIGRAVITY_LEGACY_ORCHESTRATOR_MODEL_ID)
  ) {
    selectedOnlyModels.push({
      id: ANTIGRAVITY_LEGACY_ORCHESTRATOR_MODEL_ID,
      model: ANTIGRAVITY_LEGACY_ORCHESTRATOR_MODEL_ID,
      displayName: "Orchestrator",
      description: "",
      reasoningDiscovery: primaryOrchestrator.reasoningDiscovery,
      supportedReasoningEfforts: primaryOrchestrator.supportedReasoningEfforts,
      supportedServiceTiers: [],
      defaultReasoningEffort: primaryOrchestrator.defaultReasoningEffort,
      isDefault: false,
    });
  }

  return {
    models,
    selectedOnlyModels,
  };
}

export type AntigravityExecutionMode =
  | "default"
  | "accept-edits"
  | "auto"
  | "plan";

export function antigravityExecutionModeForPolicy(policy: {
  permissionMode: PermissionMode;
  promptMode?: PromptMode | undefined;
}): AntigravityExecutionMode {
  if (policy.promptMode === "plan") {
    return "plan";
  }

  switch (policy.permissionMode) {
    case "full":
      return "default";
    case "auto":
      return "auto";
    case "accept-edits":
      return "accept-edits";
  }
}
