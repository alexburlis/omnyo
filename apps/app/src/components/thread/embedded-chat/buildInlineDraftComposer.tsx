import type { PromptDraftState } from "@omnyo/client-core";
import { LazyFollowUpPromptBox } from "@/components/promptbox/LazyFollowUpPromptBox";
import type {
  FollowUpComposerProps,
  FollowUpPromptBoxProps,
  FollowUpSubmitMode,
} from "@/components/promptbox/FollowUpPromptBox";
import type { PluginComposerHost } from "@/components/plugin/plugin-composer-host";

export const QUEUED_MESSAGE_SAVE = {
  submitLabel: "Save",
  submitTitle: "Save queued message (Enter)",
  submitIcon: "Check",
} as const;

export interface InlineDraftComposerOptions {
  attachments: FollowUpPromptBoxProps["attachments"];
  canModifierSubmit: boolean;
  compactPromptPlaceholder: string;
  composerId?: string;
  draft: PromptDraftState;
  editFocusNonce: number;
  execution: FollowUpPromptBoxProps["execution"];
  executionReadOnly?: boolean;
  focusSessionKey: string | number;
  historyResetKey?: string;
  isSubmitting: boolean;
  onChangeMessage: FollowUpComposerProps["onChangeMessage"];
  onEscape?: FollowUpComposerProps["onEscape"];
  onSelectHistoryEntry: (draft: PromptDraftState) => void;
  permission: FollowUpPromptBoxProps["permission"];
  permissionReadOnly?: boolean;
  pluginComposerHost: PluginComposerHost | null;
  promptActions: FollowUpPromptBoxProps["promptActions"];
  promptPlaceholder: string;
  submit: () => void;
  submitMode: FollowUpSubmitMode;
  submitLabel?: string;
  submitIcon?: FollowUpComposerProps["submitIcon"];
  submitTitle?: string;
  suppressPluginComposerCustomizations?: boolean;
  textEffects: FollowUpPromptBoxProps["textEffects"];
  threadRuntimeDisplayStatus: FollowUpComposerProps["threadRuntimeDisplayStatus"];
  typeahead: FollowUpPromptBoxProps["typeahead"];
  collapseResetKey: string;
}

export function buildInlineDraftComposer(options: InlineDraftComposerOptions) {
  return (
    <LazyFollowUpPromptBox
      id={options.composerId}
      attachments={options.attachments}
      attention={null}
      stack={null}
      queuedMessageCount={0}
      composer={{
        history: {
          currentDraft: options.draft,
          entries: [],
          onSelectEntry: options.onSelectHistoryEntry,
          ...(options.historyResetKey !== undefined
            ? { resetKey: options.historyResetKey }
            : {}),
        },
        isFollowUpSubmitting: options.isSubmitting,
        message: options.draft.text,
        mentionRanges: options.draft.mentions,
        onChangeMessage: options.onChangeMessage,
        onModifierSubmit: options.submit,
        onSubmit: options.submit,
        onEscape: options.onEscape,
        submitLabel: options.submitLabel,
        submitIcon: options.submitIcon,
        submitTitle: options.submitTitle,
        compactPromptPlaceholder: options.compactPromptPlaceholder,
        promptPlaceholder: options.promptPlaceholder,
        canModifierSubmit: options.canModifierSubmit,
        steerActiveThreadOnEnter: false,
        submitMode: options.submitMode,
        threadRuntimeDisplayStatus: options.threadRuntimeDisplayStatus,
      }}
      pluginComposerHost={options.pluginComposerHost}
      pluginComposerScope={options.pluginComposerHost?.scope ?? null}
      suppressPluginComposerCustomizations={
        options.suppressPluginComposerCustomizations
      }
      textEffects={options.textEffects}
      contextWindowUsage={null}
      execution={options.execution}
      executionReadOnly={options.executionReadOnly}
      permission={options.permission}
      permissionReadOnly={options.permissionReadOnly}
      typeahead={options.typeahead}
      promptActions={options.promptActions}
      collapseResetKey={options.collapseResetKey}
      focusEndKey={`${options.focusSessionKey}:${options.editFocusNonce}`}
      isPrimaryComposer={false}
      showScrollToBottomButton={false}
    />
  );
}
