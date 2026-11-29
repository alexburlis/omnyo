import { useMemo } from "react";
import type {
  PermissionMode,
  ProviderComposerAction,
  ProviderInfo,
  ProviderOptionDescriptor,
  ReasoningLevel,
  ServiceTier,
  SessionOptionSelections,
} from "@omnyo/domain";
import type {
  SystemExecutionOptionsModelLoadError,
  SystemExecutionOptionsModelNotice,
  SystemProvidersQuery,
  ThreadTimelineSessionOption,
} from "@omnyo/server-contract";
import type { PickerOption } from "@/components/pickers/OptionPicker";
import type { ModelPickerSelects } from "@/components/pickers/ModelFavoritesBar";
import type { ModelReasoningPickerHandoff } from "@/components/pickers/ModelReasoningPicker";
import type { ModelPickerOption } from "@/components/pickers/model-picker-option";
import type { ModelPickerSelection } from "@/components/pickers/model-picker-selection";
import type { ProviderPickerOption } from "@/components/pickers/model-brand-prefix";
import {
  buildSessionOptionMenuSections,
  resolveScopedPickerSessionOptions,
  splitSessionOptionsByPlacement,
  type SessionOptionChoice,
  type SessionOptionChoices,
} from "@/components/pickers/SessionOptionsMenu";
import type { ExecutionControlsProps } from "./ExecutionControls";

interface UsePlacedSessionOptionsArgs {
  options: readonly ThreadTimelineSessionOption[];
  permissionModeOptions: readonly PickerOption<PermissionMode>[];
  selectedProviderComposerActions: readonly ProviderComposerAction[];
  activeModel: Parameters<
    typeof resolveScopedPickerSessionOptions
  >[0]["activeModel"];
  catalogModelOptions: readonly ModelPickerOption[];
  moreModelOptions: readonly ModelPickerOption[];
  choices: SessionOptionChoices;
}

export function usePlacedSessionOptions({
  options,
  permissionModeOptions,
  selectedProviderComposerActions,
  activeModel,
  catalogModelOptions,
  moreModelOptions,
  choices,
}: UsePlacedSessionOptionsArgs) {
  const builtInPolicyOwnsMode =
    permissionModeOptions.some((option) => option.value === "auto") &&
    selectedProviderComposerActions.some((action) => action.kind === "plan");

  const placedSessionOptions = useMemo(
    () =>
      splitSessionOptionsByPlacement(options, {
        excludeMode: builtInPolicyOwnsMode,
      }),
    [builtInPolicyOwnsMode, options],
  );

  const pickerSessionOptionSections = useMemo(() => {
    const scoped = resolveScopedPickerSessionOptions({
      options: placedSessionOptions.picker,
      activeModel,
      modelOptions: [...catalogModelOptions, ...moreModelOptions],
      choices,
    });

    return buildSessionOptionMenuSections(scoped.options, scoped.choices);
  }, [
    activeModel,
    catalogModelOptions,
    choices,
    moreModelOptions,
    placedSessionOptions.picker,
  ]);

  return { placedSessionOptions, pickerSessionOptionSections };
}

interface BuildExecutionControlsPropsArgs {
  disabled?: boolean;
  providerRouting: SystemProvidersQuery;
  providers: readonly ProviderInfo[];
  modelCatalogIsVerified: boolean;
  catalogModelOptions: readonly ModelPickerOption[];
  onApplySelection: (selection: ModelPickerSelection) => void;
  favoriteChips?: boolean;
  selects?: ModelPickerSelects;
  providerOptions: readonly ProviderPickerOption[];
  selectedProviderId: string;
  onProviderChange?: (value: string) => void;
  hasMultipleProviders: boolean;
  sessionOptionSelectionsForProvider?: (
    providerId: string,
  ) => SessionOptionSelections;
  activeModel: { model: string } | null | undefined;
  selectedModel: string;
  modelOptions: readonly ModelPickerOption[];
  moreModelOptions: readonly ModelPickerOption[];
  isLoadingModels: boolean;
  modelLoadFailed: boolean;
  modelLoadError: SystemExecutionOptionsModelLoadError | null;
  modelNotice: SystemExecutionOptionsModelNotice | null;
  onModelChange: (value: string) => void;
  serviceTier: ServiceTier | undefined;
  onServiceTierChange: (value: ServiceTier | undefined) => void;
  supportsServiceTier: boolean;
  serviceTierOptions: readonly ProviderOptionDescriptor[];
  reasoningLevel: ReasoningLevel;
  reasoningOptions: readonly PickerOption<ReasoningLevel>[];
  isLoadingReasoning: boolean;
  onReasoningChange: (value: ReasoningLevel) => void;
  handoff?: ModelReasoningPickerHandoff;
  agentOptions?: {
    sections: ReturnType<typeof buildSessionOptionMenuSections>;
    onChange: (optionId: string, value: SessionOptionChoice) => void;
  } | null;
}

export function buildExecutionControlsProps({
  disabled,
  providerRouting,
  providers,
  modelCatalogIsVerified,
  catalogModelOptions,
  onApplySelection,
  favoriteChips,
  selects,
  providerOptions,
  selectedProviderId,
  onProviderChange,
  hasMultipleProviders,
  sessionOptionSelectionsForProvider,
  activeModel,
  selectedModel,
  modelOptions,
  moreModelOptions,
  isLoadingModels,
  modelLoadFailed,
  modelLoadError,
  modelNotice,
  onModelChange,
  serviceTier,
  onServiceTierChange,
  supportsServiceTier,
  serviceTierOptions,
  reasoningLevel,
  reasoningOptions,
  isLoadingReasoning,
  onReasoningChange,
  handoff,
  agentOptions,
}: BuildExecutionControlsPropsArgs): ExecutionControlsProps {
  return {
    ...(disabled !== undefined ? { disabled } : {}),
    providerRouting,
    catalog: {
      providers,
      verified: modelCatalogIsVerified,
      modelOptions: catalogModelOptions,
    },
    selection: { onChange: onApplySelection },
    ...(favoriteChips !== undefined ? { favoriteChips } : {}),
    ...(selects !== undefined ? { selects } : {}),
    provider: {
      options: providerOptions,
      selectedId: selectedProviderId,
      ...(onProviderChange !== undefined ? { onChange: onProviderChange } : {}),
      hasMultiple: hasMultipleProviders,
      ...(sessionOptionSelectionsForProvider !== undefined
        ? { sessionOptionSelectionsForProvider }
        : {}),
    },
    model: {
      active: activeModel ?? null,
      selected: selectedModel,
      options: modelOptions,
      moreOptions: moreModelOptions,
      isLoading: isLoadingModels,
      loadFailed: modelLoadFailed,
      loadError: modelLoadError,
      notice: modelNotice,
      onChange: onModelChange,
    },
    serviceTier: {
      value: serviceTier,
      onChange: onServiceTierChange,
      supported: supportsServiceTier,
      options: serviceTierOptions,
    },
    reasoning: {
      value: reasoningLevel,
      options: reasoningOptions,
      isLoading: isLoadingReasoning,
      onChange: onReasoningChange,
    },
    ...(handoff !== undefined ? { handoff } : {}),
    ...(agentOptions ? { agentOptions } : {}),
  };
}
