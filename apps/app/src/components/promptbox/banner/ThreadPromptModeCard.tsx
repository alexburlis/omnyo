import type { ThreadTimelineActivePromptMode } from "@omnyo/domain";
import { CollapsibleActiveStackCard } from "@/components/promptbox/banner/CollapsibleActiveStackCard";
import { useRegisterComposerStripItem } from "@/components/promptbox/chrome/composer-chrome-registry";
import { ComposerStripRow } from "@/components/promptbox/chrome/ComposerStripRow";
import { Button } from "@omnyo/shared-ui/button";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  CONTROL_HOVER_TRANSITION,
  DISCLOSURE_CHEVRON_TRANSITION,
} from "@omnyo/shared-ui/motion";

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
  const isPlan = activePromptMode?.mode === "plan";
  const promptText = isPlan ? activePromptMode.prompt.trim() : "";
  const hasPrompt = promptText.length > 0;

  const registered = useRegisterComposerStripItem(
    isPlan
      ? {
          id: "prompt-mode",
          category: "mode",
          priority: 15,
          drawerGroup: "notices",
          tone: "mode",
          version: `${promptText}:${isExitPending}`,
          renderStrip: ({ drawerOpen, toggleDrawer }) => (
            <ComposerStripRow>
              <button
                type="button"
                aria-expanded={drawerOpen}
                onClick={() => toggleDrawer("notices")}
                className={cn(
                  "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm text-left hover:bg-state-hover",
                  CONTROL_HOVER_TRANSITION,
                  INSET_FOCUS_RING_CLASS,
                )}
              >
                <Icon
                  name="ListTodo"
                  className="size-3.5 shrink-0 text-timeline-accent"
                  aria-hidden="true"
                />
                <span className="shrink-0 font-medium text-foreground">
                  Plan mode
                </span>
                <span className="min-w-0 truncate text-muted-foreground">
                  · Proposes a plan before changing files
                </span>
                <Icon
                  name="ChevronUp"
                  className={cn(
                    "ml-auto size-3.5 shrink-0 text-muted-foreground",
                    DISCLOSURE_CHEVRON_TRANSITION,
                    drawerOpen && "rotate-180",
                  )}
                  aria-hidden="true"
                />
              </button>
              {onExitPlanMode ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={isExitPending}
                  aria-label="Exit plan mode"
                  onClick={onExitPlanMode}
                >
                  {isExitPending ? "Exiting…" : "Exit"}
                </Button>
              ) : null}
            </ComposerStripRow>
          ),
          renderDrawerSection: () => (
            <p className="whitespace-pre-wrap text-xs leading-5 text-foreground">
              <span className="mr-1.5 font-medium text-subtle-foreground">
                Planning for
              </span>
              {hasPrompt ? promptText : "No request text."}
            </p>
          ),
        }
      : null,
  );

  if (!isPlan || registered) {
    return null;
  }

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
