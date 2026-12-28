import { useMemo } from "react";
import type {
  PromptTextMention,
  ThreadTimelineActivePromptMode,
} from "@omnyo/domain";
import {
  isPlanModePrompt,
  permissionDisplayForActivePromptMode,
  permissionDisplayForPromptMode,
  shouldDisablePermissionPickerForActivePromptMode,
} from "@omnyo/client-core";
import type { ExecutionControlsProps } from "@/components/promptbox/ExecutionControls";

interface UsePromptModePermissionDisplayArgs {
  execution: ExecutionControlsProps;
  value: string;
  mentionRanges: readonly PromptTextMention[];
  hasPlanCommandMention?: boolean;
  activePromptMode: ThreadTimelineActivePromptMode | null;
}

export function usePromptModePermissionDisplay({
  execution,
  value,
  mentionRanges,
  hasPlanCommandMention,
  activePromptMode,
}: UsePromptModePermissionDisplayArgs) {
  const selectedProviderPlanModeCopy = execution.provider.options?.find(
    (option) => option.value === execution.provider.selectedId,
  )?.planModeCopy;

  const promptModeInput = useMemo(
    () => ({
      planModeCopy: selectedProviderPlanModeCopy,
      value,
      mentionRanges,
    }),
    [mentionRanges, selectedProviderPlanModeCopy, value],
  );

  const isPlanMode =
    hasPlanCommandMention !== undefined
      ? selectedProviderPlanModeCopy !== undefined && hasPlanCommandMention
      : isPlanModePrompt(promptModeInput);

  const permissionDisplayOverride = useMemo(
    () =>
      permissionDisplayForActivePromptMode(
        activePromptMode,
        selectedProviderPlanModeCopy,
      ) ??
      (hasPlanCommandMention !== undefined
        ? selectedProviderPlanModeCopy !== undefined && hasPlanCommandMention
          ? {
              label: "Plan Mode",
              compactLabel: "Plan",
              description: selectedProviderPlanModeCopy,
            }
          : undefined
        : permissionDisplayForPromptMode(promptModeInput)),
    [
      activePromptMode,
      hasPlanCommandMention,
      promptModeInput,
      selectedProviderPlanModeCopy,
    ],
  );

  const permissionPickerDisabledByPlanMode =
    shouldDisablePermissionPickerForActivePromptMode(activePromptMode) ||
    isPlanMode;

  return { permissionDisplayOverride, permissionPickerDisabledByPlanMode };
}
