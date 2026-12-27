import type {
  PermissionMode,
  ReasoningLevel,
  ServiceTier,
} from "@omnyo/domain";
import type {
  ExecutionControlsProps,
  ExecutionPermissionConfig,
} from "@/components/promptbox/ExecutionControls";
import type { ModelPickerOption } from "@/components/pickers/model-picker-option";
import type { InlineQueuedMessageEditState } from "./useInlineQueuedMessageEditing";

export interface InlineMessageExecutionValues {
  model: string;
  permissionMode: PermissionMode | undefined;
  reasoningLevel: ReasoningLevel;
  serviceTier: ServiceTier | undefined;
}

export type InlineMessageExecutionPatch = Partial<{
  model: string;
  permissionMode: PermissionMode;
  reasoningLevel: ReasoningLevel;
  serviceTier: ServiceTier;
}>;

interface InlineMessageExecutionControlsArgs {
  current: InlineMessageExecutionValues;
  execution: ExecutionControlsProps;
  permission: ExecutionPermissionConfig;
  permissionLocked: boolean;
  providerId: string;
  onPatch: (next: InlineMessageExecutionPatch) => void;
}

interface InlineQueuedExecutionControlsArgs {
  edit: InlineQueuedMessageEditState;
  execution: ExecutionControlsProps;
  permission: ExecutionPermissionConfig;
  permissionLocked: boolean;
  providerId: string;
  update: (
    updater: (
      current: InlineQueuedMessageEditState | null,
    ) => InlineQueuedMessageEditState | null,
  ) => void;
}

interface InlineQueuedExecutionControls {
  execution: ExecutionControlsProps;
  permission: ExecutionPermissionConfig;
}

function findModelOption(
  execution: ExecutionControlsProps,
  providerId: string,
  model: string,
): ModelPickerOption | undefined {
  return [
    ...execution.model.options,
    ...execution.model.moreOptions,
    ...execution.catalog.modelOptions,
  ].find(
    (option) =>
      option.value === model &&
      (option.routeProviderId === undefined ||
        option.routeProviderId === providerId),
  );
}

export function inlineMessageExecutionControls({
  current,
  execution,
  permission,
  permissionLocked,
  providerId,
  onPatch,
}: InlineMessageExecutionControlsArgs): InlineQueuedExecutionControls {
  const reasoningForModel = (model: string, currentReasoning: string) => {
    const option = findModelOption(execution, providerId, model);

    if (
      option === undefined ||
      option.reasoningOptions.some(({ value }) => value === currentReasoning)
    ) {
      return currentReasoning;
    }

    return option.defaultReasoningLevel;
  };

  const modelOption = findModelOption(execution, providerId, current.model);

  const {
    handoff: _handoff,
    favoriteChips: _favoriteChips,
    agentOptions: _agentOptions,
    provider: { onChange: _onProviderChange, ...provider },
    ...base
  } = execution;

  return {
    execution: {
      ...base,
      provider: { ...provider, selectedId: providerId },
      selection: {
        onChange: (selection) => {
          if (selection.providerId !== providerId) return;
          onPatch({
            model: selection.model,
            reasoningLevel: selection.reasoningLevel,
            ...(selection.serviceTier !== undefined
              ? { serviceTier: selection.serviceTier }
              : {}),
          });
        },
      },
      model: {
        ...execution.model,
        active: { model: current.model },
        selected: current.model,
        onChange: (model) =>
          onPatch({
            model,
            reasoningLevel: reasoningForModel(model, current.reasoningLevel),
          }),
      },
      reasoning: {
        ...execution.reasoning,
        isLoading:
          execution.reasoning.isLoading &&
          current.model === execution.model.selected,
        options: modelOption?.reasoningOptions ?? execution.reasoning.options,
        value: current.reasoningLevel,
        onChange: (reasoningLevel) => onPatch({ reasoningLevel }),
      },
      ...(execution.serviceTier
        ? {
            serviceTier: {
              ...execution.serviceTier,
              options:
                modelOption?.serviceTierOptions ??
                execution.serviceTier.options,
              value: current.serviceTier,
              onChange: (serviceTier) => {
                if (serviceTier !== undefined) onPatch({ serviceTier });
              },
            },
          }
        : {}),
    },
    permission: permissionLocked
      ? { ...permission, value: current.permissionMode }
      : {
          ...permission,
          value: current.permissionMode,
          onChange: (permissionMode) => onPatch({ permissionMode }),
        },
  };
}

export function inlineQueuedExecutionControls({
  edit,
  execution,
  permission,
  permissionLocked,
  providerId,
  update,
}: InlineQueuedExecutionControlsArgs): InlineQueuedExecutionControls {
  const { editSessionId } = edit;

  return inlineMessageExecutionControls({
    current: edit,
    execution,
    permission,
    permissionLocked,
    providerId,
    onPatch: (next) =>
      update((current) =>
        current?.editSessionId === editSessionId
          ? { ...current, ...next }
          : current,
      ),
  });
}
