import type { ThreadTimelineActivePromptMode } from "@omnyo/domain";
import { CollapsibleActiveStackCard } from "@/components/promptbox/banner/CollapsibleActiveStackCard";

interface ThreadPromptModeCardProps {
  activePromptMode: ThreadTimelineActivePromptMode | null;
  isExitPending?: boolean;
  isExpanded: boolean;
  onExitPlanMode?: () => void;
  onToggle: () => void;
}

const BODY_ID = "thread-prompt-mode-card-body";

const TOGGLE_ID = "thread-prompt-mode-card-toggle";

export function ThreadPromptModeCard({
  activePromptMode,
  isExitPending = false,
  isExpanded,
  onExitPlanMode,
  onToggle,
}: ThreadPromptModeCardProps) {
  if (activePromptMode?.mode !== "plan") {
    return null;
  }

  const promptText = activePromptMode.prompt.trim();
  const hasPrompt = promptText.length > 0;

  return (
    <CollapsibleActiveStackCard
      cardAriaLabel="Prompt mode"
      controlsAriaLabel="Plan mode controls"
      toggleId={TOGGLE_ID}
      bodyId={BODY_ID}
      toggleAriaLabel="Plan mode: the agent proposes a plan before changing files"
      iconName="ListTodo"
      title="Plan mode"
      description="Proposes a plan before changing files"
      isExpanded={isExpanded}
      onToggle={onToggle}
      dismiss={
        onExitPlanMode
          ? {
              ariaLabel: "Exit plan mode",
              label: "Exit plan mode",
              pendingLabel: "Exiting…",
              isPending: isExitPending,
              onDismiss: onExitPlanMode,
            }
          : null
      }
    >
      <p
        className="whitespace-pre-wrap px-3 py-1.5 text-xs leading-5 text-foreground"
        title={promptText}
      >
        <span className="mr-1.5 font-medium text-subtle-foreground">
          Planning for
        </span>
        {hasPrompt ? promptText : "No request text."}
      </p>
    </CollapsibleActiveStackCard>
  );
}
