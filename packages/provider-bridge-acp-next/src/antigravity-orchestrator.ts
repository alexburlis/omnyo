import {
  compareReasoningLevels,
  reasoningEffortsForLevels,
  type AvailableModel,
  type ReasoningLevel,
  type SessionOptionSelections,
  type ThreadSessionOption,
} from "@omnyo/domain";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatAcpModelDisplayName } from "./gemini-model-names.js";
import type { AcpConfigOption, AcpSessionModels } from "./wire.js";

export const ANTIGRAVITY_ORCHESTRATOR_MODEL_ID = "antigravity-orchestrator";

export const ANTIGRAVITY_ORCHESTRATOR_OPTION_CATEGORY = "orchestrator";

export const ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID =
  "antigravity_orchestrator_planner";

export const ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID =
  "antigravity_orchestrator_planner_effort";

export const ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID =
  "antigravity_orchestrator_executor";

export const ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID =
  "antigravity_orchestrator_executor_effort";

export const ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS: ReadonlySet<string> = new Set(
  [
    ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID,
    ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID,
    ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID,
    ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID,
  ],
);

const ANTIGRAVITY_LEGACY_ORCHESTRATOR_PREFIX = "gemini-pro-orchestrator";

const EFFORT_SUFFIX_BY_LEVEL: ReadonlyArray<readonly [string, ReasoningLevel]> =
  [
    ["-xhigh", "xhigh"],
    ["-medium", "medium"],
    ["-high", "high"],
    ["-low", "low"],
    ["-max", "max"],
  ];

const EFFORT_LABEL_BY_LEVEL: Readonly<Partial<Record<ReasoningLevel, string>>> =
  {
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "XHigh",
    max: "Max",
  };

const PARSED_EFFORT_BY_LABEL: Readonly<Record<string, ReasoningLevel>> = {
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  "extra high": "xhigh",
  extra: "xhigh",
  max: "max",
};

const EFFORT_OPTION_DISPLAY_LABELS: Readonly<
  Partial<Record<ReasoningLevel, string>>
> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "xHigh",
  max: "Max",
};

interface KnownAntigravityModelSpec {
  id: string;
  displayName: string;
  efforts: readonly ReasoningLevel[];
}

const KNOWN_ANTIGRAVITY_FALLBACK_MODELS: readonly KnownAntigravityModelSpec[] =
  [
    {
      id: "gemini-4-neon",
      displayName: "Gemini 4 Neon",
      efforts: ["low", "medium", "high", "xhigh"],
    },
    {
      id: "gemini-4-carbon",
      displayName: "Gemini 4 Carbon",
      efforts: ["low", "medium", "high"],
    },
    {
      id: "gemini-4-argon",
      displayName: "Gemini 4 Argon",
      efforts: ["low", "medium", "high"],
    },
    {
      id: "gemini-4-hydrogen",
      displayName: "Gemini 4 Hydrogen",
      efforts: ["low", "medium", "high", "xhigh"],
    },
    {
      id: "gemini-3.8-flash",
      displayName: "Gemini 3.8 Flash",
      efforts: ["low", "medium", "high"],
    },
    {
      id: "claude-opus-5-5",
      displayName: "Claude Opus 5.5",
      efforts: ["low", "medium", "high"],
    },
    {
      id: "claude-sonnet-5-5",
      displayName: "Claude Sonnet 5.5",
      efforts: ["low", "medium", "high"],
    },
    {
      id: "gpt-oss-120b-medium",
      displayName: "GPT-OSS 120B",
      efforts: ["medium"],
    },
  ];

const SHORT_MODEL_LABELS: Readonly<Record<string, string>> = {
  "gemini-4-neon": "Neon",
  "gemini-4-carbon": "Carbon",
  "gemini-4-argon": "Argon",
  "gemini-4-hydrogen": "Hydrogen",
  "gemini-3.8-flash": "3.8 Flash",
  "claude-opus-5-5": "Opus 5.5",
  "claude-sonnet-5-5": "Sonnet 5.5",
  "gpt-oss-120b-medium": "GPT-OSS 120B",
};

const DEFAULT_ORCHESTRATOR_SLUGS = [
  "gemini-pro-orchestrator-neon",
  "gemini-pro-orchestrator",
  "gemini-pro-orchestrator-argon",
] as const;

export interface AntigravityCliOrchestratorDefaults {
  planner?: string | undefined;
  executor?: string | undefined;
}

export interface AntigravityCatalogModelMetadata {
  id: string;
  displayName: string;
  efforts: readonly ReasoningLevel[];
  variantLabels: ReadonlyMap<ReasoningLevel, string>;
}

export interface AntigravityCatalogSnapshot {
  modelsById: ReadonlyMap<string, AntigravityCatalogModelMetadata>;
  labelLookup: ReadonlyMap<
    string,
    { modelId: string; effort: ReasoningLevel | undefined }
  >;
  orchestratorSlugs: readonly string[];
}

export interface AntigravityBuiltCatalog {
  models: AvailableModel[];
  selectedOnlyModels: AvailableModel[];
  orchestratorOptions: ThreadSessionOption[];
  snapshot: AntigravityCatalogSnapshot;
}

export interface ResolvedAntigravityOrchestratorLaunchConfig {
  orchestratorModelSlug: string;
  plannerModelId: string;
  plannerEffort: ReasoningLevel;
  plannerLabel: string;
  executorModelId: string;
  executorEffort: ReasoningLevel;
  executorLabel: string;
  settingsJson: string;
  effectiveSessionOptions: {
    [ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID]: string;
    [ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID]: ReasoningLevel;
    [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID]: string;
    [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID]: ReasoningLevel;
  };
}

export function isAntigravityOrchestratorModelId(
  modelId: string | undefined,
): boolean {
  if (!modelId) {
    return false;
  }

  return (
    modelId === ANTIGRAVITY_ORCHESTRATOR_MODEL_ID ||
    modelId === ANTIGRAVITY_LEGACY_ORCHESTRATOR_PREFIX ||
    modelId.startsWith(`${ANTIGRAVITY_LEGACY_ORCHESTRATOR_PREFIX}-`)
  );
}

export function readAntigravityCliOrchestratorDefaults(
  env: NodeJS.ProcessEnv = process.env,
): AntigravityCliOrchestratorDefaults {
  const home = env.HOME?.trim() || os.homedir();

  const settingsPath = path.join(
    home,
    ".gemini",
    "antigravity-cli",
    "settings.json",
  );

  try {
    const raw = JSON.parse(readFileSync(settingsPath, "utf8")) as unknown;

    if (typeof raw !== "object" || raw === null || !("orchestrator" in raw)) {
      return {};
    }

    const orchestrator = (raw as { orchestrator?: unknown }).orchestrator;

    if (typeof orchestrator !== "object" || orchestrator === null) {
      return {};
    }

    const planner = (orchestrator as { planner?: unknown }).planner;
    const executor = (orchestrator as { executor?: unknown }).executor;

    return {
      ...(typeof planner === "string" && planner.trim() !== ""
        ? { planner: planner.trim() }
        : {}),
      ...(typeof executor === "string" && executor.trim() !== ""
        ? { executor: executor.trim() }
        : {}),
    };
  } catch {
    return {};
  }
}

export function shortenAntigravityModelLabel(
  modelId: string,
  displayName: string,
): string {
  const known = SHORT_MODEL_LABELS[modelId];

  if (known !== undefined) {
    return known;
  }

  return (
    displayName.replace(/^Gemini\s+\d+(?:\.\d+)?\s+/u, "").trim() || displayName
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

function buildFallbackSnapshot(): AntigravityCatalogSnapshot {
  const modelsById = new Map<string, AntigravityCatalogModelMetadata>();

  const labelLookup = new Map<
    string,
    { modelId: string; effort: ReasoningLevel | undefined }
  >();

  for (const spec of KNOWN_ANTIGRAVITY_FALLBACK_MODELS) {
    const variantLabels = new Map<ReasoningLevel, string>();

    for (const effort of spec.efforts) {
      const label = spec.displayName.endsWith(
        `(${EFFORT_LABEL_BY_LEVEL[effort] ?? effort})`,
      )
        ? spec.displayName
        : `${spec.displayName} (${EFFORT_LABEL_BY_LEVEL[effort] ?? effort})`;

      variantLabels.set(effort, label);
      labelLookup.set(label.toLowerCase(), { modelId: spec.id, effort });
    }

    labelLookup.set(spec.id.toLowerCase(), {
      modelId: spec.id,
      effort: undefined,
    });
    labelLookup.set(spec.displayName.toLowerCase(), {
      modelId: spec.id,
      effort: undefined,
    });
    modelsById.set(spec.id, {
      id: spec.id,
      displayName: spec.displayName,
      efforts: spec.efforts,
      variantLabels,
    });
  }

  return {
    modelsById,
    labelLookup,
    orchestratorSlugs: [...DEFAULT_ORCHESTRATOR_SLUGS],
  };
}

function buildOrchestratorOptionsFromCatalog(args: {
  modelsById: ReadonlyMap<string, AntigravityCatalogModelMetadata>;
  labelLookup: ReadonlyMap<
    string,
    { modelId: string; effort: ReasoningLevel | undefined }
  >;
  cliDefaults: AntigravityCliOrchestratorDefaults;
  selections?: SessionOptionSelections | undefined;
}): {
  options: ThreadSessionOption[];
  effective: ResolvedAntigravityOrchestratorLaunchConfig["effectiveSessionOptions"];
} {
  const concreteModels = [...args.modelsById.values()];
  const allEffortsSet = new Set<ReasoningLevel>();

  for (const model of concreteModels) {
    for (const effort of model.efforts) {
      allEffortsSet.add(effort);
    }
  }

  if (allEffortsSet.size === 0) {
    allEffortsSet.add("low");
    allEffortsSet.add("medium");
    allEffortsSet.add("high");
    allEffortsSet.add("xhigh");
  }

  const allEfforts = [...allEffortsSet].sort(compareReasoningLevels);

  const parseSettingTarget = (
    raw: string | undefined,
  ): { modelId: string; effort: ReasoningLevel | undefined } | undefined => {
    if (!raw) {
      return undefined;
    }

    const direct = args.labelLookup.get(raw.trim().toLowerCase());

    if (direct && args.modelsById.has(direct.modelId)) {
      return direct;
    }

    const parenMatch = /^(.+?)\s*\(([^()]+)\)$/u.exec(raw.trim());

    if (parenMatch) {
      const base = args.labelLookup.get(parenMatch[1]!.trim().toLowerCase());

      const effort =
        PARSED_EFFORT_BY_LABEL[parenMatch[2]!.trim().toLowerCase()];

      if (base && args.modelsById.has(base.modelId)) {
        return { modelId: base.modelId, effort };
      }
    }

    return undefined;
  };

  const resolveRole = (argsRole: {
    selectedModelRaw: unknown;
    selectedEffortRaw: unknown;
    cliDefault: string | undefined;
    fallbackModelId: string;
  }): { modelId: string; effort: ReasoningLevel } => {
    const cliTarget = parseSettingTarget(argsRole.cliDefault);

    const candidateModelId =
      typeof argsRole.selectedModelRaw === "string" &&
      args.modelsById.has(argsRole.selectedModelRaw)
        ? argsRole.selectedModelRaw
        : (cliTarget?.modelId ??
          (args.modelsById.has(argsRole.fallbackModelId)
            ? argsRole.fallbackModelId
            : (concreteModels[0]?.id ?? argsRole.fallbackModelId)));

    const meta = args.modelsById.get(candidateModelId);
    const modelEfforts = meta?.efforts.length ? meta.efforts : allEfforts;

    const preferredEffort =
      typeof argsRole.selectedEffortRaw === "string" &&
      allEffortsSet.has(argsRole.selectedEffortRaw as ReasoningLevel)
        ? (argsRole.selectedEffortRaw as ReasoningLevel)
        : (cliTarget?.effort ?? defaultEffortForSupported(modelEfforts));

    const effectiveEffort = modelEfforts.includes(preferredEffort)
      ? preferredEffort
      : defaultEffortForSupported(modelEfforts);

    return { modelId: candidateModelId, effort: effectiveEffort };
  };

  const planner = resolveRole({
    selectedModelRaw:
      args.selections?.[ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID],
    selectedEffortRaw:
      args.selections?.[ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID],
    cliDefault: args.cliDefaults.planner,
    fallbackModelId: "gemini-4-neon",
  });

  const executor = resolveRole({
    selectedModelRaw:
      args.selections?.[ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID],
    selectedEffortRaw:
      args.selections?.[ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID],
    cliDefault: args.cliDefaults.executor,
    fallbackModelId: "gemini-4-hydrogen",
  });

  const modelChoices = concreteModels.map((model) => ({
    id: model.id,
    label: shortenAntigravityModelLabel(model.id, model.displayName),
    description: model.displayName,
  }));

  const effortChoices = allEfforts.map((effort) => ({
    id: effort,
    label: EFFORT_OPTION_DISPLAY_LABELS[effort] ?? effort,
  }));

  const options: ThreadSessionOption[] = [
    {
      id: ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID,
      label: "Planner",
      description: "Model that explores, plans, and reviews progress.",
      category: ANTIGRAVITY_ORCHESTRATOR_OPTION_CATEGORY,
      type: "select",
      value: planner.modelId,
      values: modelChoices,
    },
    {
      id: ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID,
      label: "Planner effort",
      description: "Thinking effort for the Orchestrator planner model.",
      category: ANTIGRAVITY_ORCHESTRATOR_OPTION_CATEGORY,
      type: "select",
      value: planner.effort,
      values: effortChoices,
    },
    {
      id: ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID,
      label: "Executor",
      description: "Model that carries out edits, searches, builds, and tests.",
      category: ANTIGRAVITY_ORCHESTRATOR_OPTION_CATEGORY,
      type: "select",
      value: executor.modelId,
      values: modelChoices,
    },
    {
      id: ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID,
      label: "Executor effort",
      description: "Thinking effort for the Orchestrator executor model.",
      category: ANTIGRAVITY_ORCHESTRATOR_OPTION_CATEGORY,
      type: "select",
      value: executor.effort,
      values: effortChoices,
    },
  ];

  return {
    options,
    effective: {
      [ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID]: planner.modelId,
      [ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID]: planner.effort,
      [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID]: executor.modelId,
      [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID]: executor.effort,
    },
  };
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

export function buildAntigravityModelCatalog(args: {
  configOptions?: readonly AcpConfigOption[] | undefined;
  sessionModels?: AcpSessionModels | undefined;
  cliDefaults?: AntigravityCliOrchestratorDefaults | undefined;
}): AntigravityBuiltCatalog | null {
  const modelOption = (args.configOptions ?? []).find(
    (option) => option.category === "model" || option.id === "model",
  );

  const configValues = modelOption?.options ?? [];
  const availableVariants = args.sessionModels?.availableModels ?? [];

  if (configValues.length === 0 && availableVariants.length === 0) {
    return null;
  }

  const knownBaseIds = new Set<string>(
    configValues
      .map((option) => option.value)
      .filter((value) => !isAntigravityOrchestratorModelId(value)),
  );

  const modelsById = new Map<string, AntigravityCatalogModelMetadata>();

  const labelLookup = new Map<
    string,
    { modelId: string; effort: ReasoningLevel | undefined }
  >();

  const variantEffortsByModel = new Map<string, Set<ReasoningLevel>>();
  const variantLabelsByModel = new Map<string, Map<ReasoningLevel, string>>();
  const displayNameByModel = new Map<string, string>();
  const orchestratorDisplayNameBySlug = new Map<string, string>();
  const orderedModelIds: string[] = [];
  const orchestratorSlugs: string[] = [];

  for (const option of configValues) {
    if (isAntigravityOrchestratorModelId(option.value)) {
      if (!orchestratorSlugs.includes(option.value)) {
        orchestratorSlugs.push(option.value);
      }

      if (
        option.name !== undefined &&
        option.name.trim() !== "" &&
        !orchestratorDisplayNameBySlug.has(option.value)
      ) {
        orchestratorDisplayNameBySlug.set(option.value, option.name.trim());
      }

      continue;
    }

    orderedModelIds.push(option.value);
    displayNameByModel.set(option.value, (option.name ?? option.value).trim());
    variantEffortsByModel.set(option.value, new Set());
    variantLabelsByModel.set(option.value, new Map());
  }

  const defaultVariant = parseAntigravityVariant(
    args.sessionModels?.currentModelId ?? "",
    undefined,
    knownBaseIds,
  );

  const currentBaseId = modelOption?.currentValue ?? defaultVariant.baseId;

  for (const variant of availableVariants) {
    if (isAntigravityOrchestratorModelId(variant.modelId)) {
      if (!orchestratorSlugs.includes(variant.modelId)) {
        orchestratorSlugs.push(variant.modelId);
      }

      if (
        variant.name !== undefined &&
        variant.name.trim() !== "" &&
        !orchestratorDisplayNameBySlug.has(variant.modelId)
      ) {
        orchestratorDisplayNameBySlug.set(variant.modelId, variant.name.trim());
      }

      continue;
    }

    const parsed = parseAntigravityVariant(
      variant.modelId,
      variant.name,
      knownBaseIds,
    );

    if (!variantEffortsByModel.has(parsed.baseId)) {
      orderedModelIds.push(parsed.baseId);
      variantEffortsByModel.set(parsed.baseId, new Set());
      variantLabelsByModel.set(parsed.baseId, new Map());
    }

    if (!displayNameByModel.has(parsed.baseId)) {
      displayNameByModel.set(parsed.baseId, parsed.baseName);
    }

    const fullLabel = (variant.name ?? variant.modelId).trim();

    if (parsed.effort !== undefined) {
      variantEffortsByModel.get(parsed.baseId)!.add(parsed.effort);
      variantLabelsByModel.get(parsed.baseId)!.set(parsed.effort, fullLabel);
      labelLookup.set(fullLabel.toLowerCase(), {
        modelId: parsed.baseId,
        effort: parsed.effort,
      });
    }

    labelLookup.set(variant.modelId.toLowerCase(), {
      modelId: parsed.baseId,
      effort: parsed.effort,
    });
  }

  const models: AvailableModel[] = [];
  let orchestratorInsertionIndex = -1;

  const setLabelLookupIfAbsent = (key: string, modelId: string): void => {
    const normalized = key.toLowerCase();

    if (!labelLookup.has(normalized)) {
      labelLookup.set(normalized, { modelId, effort: undefined });
    }
  };

  const appendRegularModel = (baseId: string): void => {
    const rawDisplayName = displayNameByModel.get(baseId) ?? baseId;
    const formatted = formatAcpModelDisplayName(baseId, rawDisplayName);

    const efforts = [...(variantEffortsByModel.get(baseId) ?? [])].sort(
      compareReasoningLevels,
    );

    const displayName = stripRedundantEffortSuffix(formatted, efforts);
    const variantLabels = variantLabelsByModel.get(baseId) ?? new Map();

    setLabelLookupIfAbsent(baseId, baseId);
    setLabelLookupIfAbsent(displayName, baseId);

    if (rawDisplayName !== displayName) {
      setLabelLookupIfAbsent(rawDisplayName, baseId);
    }

    modelsById.set(baseId, {
      id: baseId,
      displayName,
      efforts,
      variantLabels,
    });

    models.push({
      id: baseId,
      model: baseId,
      displayName,
      description: "",
      reasoningDiscovery: efforts.length > 0 ? "known" : "unknown",
      supportedReasoningEfforts: reasoningEffortsForLevels(efforts),
      supportedServiceTiers: [],
      defaultReasoningEffort: defaultEffortForSupported(efforts),
      isDefault: baseId === currentBaseId,
    });
  };

  for (const option of configValues) {
    if (isAntigravityOrchestratorModelId(option.value)) {
      if (orchestratorInsertionIndex === -1) {
        orchestratorInsertionIndex = models.length;
      }

      continue;
    }

    appendRegularModel(option.value);
  }

  for (const baseId of orderedModelIds) {
    if (modelsById.has(baseId)) {
      continue;
    }

    appendRegularModel(baseId);
  }

  let orchestratorOptions: ThreadSessionOption[] = [];
  const selectedOnlyModels: AvailableModel[] = [];

  if (orchestratorSlugs.length > 0) {
    const builtOptions = buildOrchestratorOptionsFromCatalog({
      modelsById,
      labelLookup,
      cliDefaults: args.cliDefaults ?? {},
    });

    orchestratorOptions = builtOptions.options;

    const orchestratorDescription =
      "Pairs independent Planner and Executor models with separate thinking efforts.";

    const orchestratorModel: AvailableModel = {
      id: ANTIGRAVITY_ORCHESTRATOR_MODEL_ID,
      model: ANTIGRAVITY_ORCHESTRATOR_MODEL_ID,
      displayName: "Orchestrator",
      description: orchestratorDescription,
      reasoningDiscovery: "known",
      supportedReasoningEfforts: [],
      supportedServiceTiers: [],
      defaultReasoningEffort: "high",
      isDefault: isAntigravityOrchestratorModelId(currentBaseId),
      sessionOptions: orchestratorOptions,
    };

    if (
      orchestratorInsertionIndex >= 0 &&
      orchestratorInsertionIndex <= models.length
    ) {
      models.splice(orchestratorInsertionIndex, 0, orchestratorModel);
    } else {
      models.push(orchestratorModel);
    }

    for (const slug of orchestratorSlugs) {
      if (slug === ANTIGRAVITY_ORCHESTRATOR_MODEL_ID) {
        continue;
      }

      selectedOnlyModels.push({
        id: slug,
        model: slug,
        displayName: formatAcpModelDisplayName(
          slug,
          orchestratorDisplayNameBySlug.get(slug),
        ),
        description: orchestratorDescription,
        reasoningDiscovery: "known",
        supportedReasoningEfforts: [],
        supportedServiceTiers: [],
        defaultReasoningEffort: "high",
        isDefault: false,
        sessionOptions: orchestratorOptions,
      });
    }
  }

  return {
    models,
    selectedOnlyModels,
    orchestratorOptions,
    snapshot: {
      modelsById,
      labelLookup,
      orchestratorSlugs,
    },
  };
}

function selectOrchestratorSlug(args: {
  explicitModelId: string | undefined;
  plannerModelId: string;
  availableSlugs: readonly string[];
}): string {
  const slugs =
    args.availableSlugs.length > 0
      ? args.availableSlugs
      : DEFAULT_ORCHESTRATOR_SLUGS;

  if (
    args.explicitModelId &&
    args.explicitModelId !== ANTIGRAVITY_ORCHESTRATOR_MODEL_ID &&
    slugs.includes(args.explicitModelId)
  ) {
    return args.explicitModelId;
  }

  if (args.plannerModelId.includes("argon")) {
    const argon = slugs.find((slug) => slug.includes("argon"));

    if (argon) return argon;
  }

  if (args.plannerModelId.includes("carbon")) {
    const carbon = slugs.find((slug) => slug === "gemini-pro-orchestrator");

    if (carbon) return carbon;
  }

  const neon = slugs.find((slug) => slug.includes("neon"));

  return neon ?? slugs[0] ?? "gemini-pro-orchestrator-neon";
}

export function resolveAntigravityOrchestratorLaunchConfig(args: {
  modelId?: string | undefined;
  sessionOptions?: SessionOptionSelections | undefined;
  snapshot?: AntigravityCatalogSnapshot | undefined;
  cliDefaults?: AntigravityCliOrchestratorDefaults | undefined;
}): ResolvedAntigravityOrchestratorLaunchConfig {
  const snapshot = args.snapshot ?? buildFallbackSnapshot();

  const { effective } = buildOrchestratorOptionsFromCatalog({
    modelsById: snapshot.modelsById,
    labelLookup: snapshot.labelLookup,
    cliDefaults: args.cliDefaults ?? {},
    selections: args.sessionOptions,
  });

  const formatLabel = (modelId: string, effort: ReasoningLevel): string => {
    const meta = snapshot.modelsById.get(modelId);
    const exact = meta?.variantLabels.get(effort);

    if (exact) {
      return exact;
    }

    const baseName = meta?.displayName ?? modelId;
    const effortWord = EFFORT_LABEL_BY_LEVEL[effort] ?? effort;

    return baseName.endsWith(`(${effortWord})`)
      ? baseName
      : `${baseName} (${effortWord})`;
  };

  const plannerModelId = effective[ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID];

  const plannerEffort =
    effective[ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID];

  const executorModelId =
    effective[ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID];

  const executorEffort =
    effective[ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID];

  const plannerLabel = formatLabel(plannerModelId, plannerEffort);
  const executorLabel = formatLabel(executorModelId, executorEffort);

  return {
    orchestratorModelSlug: selectOrchestratorSlug({
      explicitModelId: args.modelId,
      plannerModelId,
      availableSlugs: snapshot.orchestratorSlugs,
    }),
    plannerModelId,
    plannerEffort,
    plannerLabel,
    executorModelId,
    executorEffort,
    executorLabel,
    settingsJson: JSON.stringify({
      orchestrator: {
        planner: plannerLabel,
        executor: executorLabel,
      },
    }),
    effectiveSessionOptions: effective,
  };
}

export function buildAntigravityOrchestratorAcpConfigOptions(args: {
  sessionOptions?: SessionOptionSelections | undefined;
  snapshot?: AntigravityCatalogSnapshot | undefined;
  cliDefaults?: AntigravityCliOrchestratorDefaults | undefined;
  includeModeOption?: boolean | undefined;
  currentMode?: string | undefined;
}): AcpConfigOption[] {
  const snapshot = args.snapshot ?? buildFallbackSnapshot();

  const { options, effective } = buildOrchestratorOptionsFromCatalog({
    modelsById: snapshot.modelsById,
    labelLookup: snapshot.labelLookup,
    cliDefaults: args.cliDefaults ?? {},
    selections: args.sessionOptions,
  });

  const configOptions: AcpConfigOption[] = [];

  if (args.includeModeOption) {
    configOptions.push({
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue:
        args.currentMode &&
        ["default", "accept-edits", "auto", "plan"].includes(args.currentMode)
          ? args.currentMode
          : "default",
      options: [
        {
          value: "default",
          name: "Default",
          description:
            "Ask before edits and commands, per your permission settings.",
        },
        {
          value: "accept-edits",
          name: "Accept edits",
          description: "Approve file edits in the workspace without asking.",
        },
        {
          value: "auto",
          name: "Auto",
          description:
            "Approve edits and safe commands; ask before irreversible actions.",
        },
        {
          value: "plan",
          name: "Plan",
          description: "Plan carefully before executing a task.",
        },
      ],
    });
  }

  for (const option of options) {
    if (option.type !== "select") {
      continue;
    }

    const currentValue =
      effective[
        option.id as keyof ResolvedAntigravityOrchestratorLaunchConfig["effectiveSessionOptions"]
      ] ?? option.value;

    configOptions.push({
      id: option.id,
      name: option.label,
      ...(option.description ? { description: option.description } : {}),
      ...(option.category ? { category: option.category } : {}),
      type: "select",
      currentValue,
      options: option.values.map((choice) => ({
        value: choice.id,
        name: choice.label,
        ...(choice.description ? { description: choice.description } : {}),
      })),
    });
  }

  return configOptions;
}
