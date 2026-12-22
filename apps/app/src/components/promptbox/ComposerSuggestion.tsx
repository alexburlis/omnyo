import type { ReactNode } from "react";
import type { ExperimentalComposerSuggestion } from "@omnyo/plugin-sdk";
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  CONTROL_HOVER_TRANSITION,
  CONTROL_PRESS_FEEDBACK,
  CONTROL_PRESS_TRANSITION,
} from "@omnyo/shared-ui/motion";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { AppCommandShortcutPill } from "@/components/commands/AppCommandShortcutHint";

export const COMPOSER_SUGGESTION_ACTION_SELECTOR =
  "[data-composer-suggestion-action]";

const READY_TEXT_CLASS =
  "text-[color-mix(in_oklch,var(--ink)_64%,var(--canvas))]";

const SHADOW_TEXT_CLASS =
  "text-[color-mix(in_oklch,var(--ink)_46%,var(--canvas))]";

export function ComposerSuggestion({
  suggestion,
  engaged,
  touch,
  onInsert,
}: {
  suggestion: ExperimentalComposerSuggestion;
  engaged: boolean;
  touch: boolean;
  onInsert: () => void;
}) {
  const dismiss = (
    <SuggestionAction
      icon="X"
      label="Dismiss suggestion"
      touch={touch}
      onClick={() => suggestion.onDismiss()}
    />
  );

  switch (suggestion.status) {
    case "ready": {
      const actions = (
        <>
          <SuggestionAction
            icon={touch ? "CornerDownLeft" : undefined}
            label="Insert suggestion"
            touch={touch}
            onClick={onInsert}
          >
            {touch ? null : (
              <AppCommandShortcutPill
                shortcut={{ label: "Tab" }}
                className="py-0.5"
              />
            )}
          </SuggestionAction>
          {suggestion.onRegenerate === undefined ? null : (
            <SuggestionAction
              icon="RotateCcw"
              label="Suggest another reply"
              touch={touch}
              onClick={() => suggestion.onRegenerate?.()}
            />
          )}
          {dismiss}
        </>
      );

      return (
        <div
          data-composer-suggestion={engaged ? "shadow" : "ready"}
          className="flex w-full min-w-0 select-none items-start gap-2"
        >
          <p
            className={cn(
              "min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere",
              CONTROL_HOVER_TRANSITION,
              engaged ? SHADOW_TEXT_CLASS : READY_TEXT_CLASS,
            )}
          >
            {suggestion.text}
          </p>
          <div className="sticky top-0 flex shrink-0 items-center gap-0.5">
            {actions}
          </div>
        </div>
      );
    }

    case "loading": {
      const label = (
        <span role="status" className="animate-shine">
          Suggesting a reply…
        </span>
      );

      const stop = (
        <SuggestionAction
          icon="Square"
          iconClassName="size-2.5 fill-current [&_*]:stroke-0"
          label="Stop suggesting a reply"
          touch={touch}
          onClick={() => suggestion.onDismiss()}
        >
          Stop
        </SuggestionAction>
      );

      return (
        <SuggestionBlock
          status="loading"
          title={
            <>
              <Icon
                name="Sparkles"
                className="size-4 shrink-0 animate-shine-icon"
              />
              {label}
            </>
          }
          actions={stop}
        />
      );
    }

    case "failed": {
      const actions = (
        <>
          <SuggestionAction
            icon="RotateCcw"
            label="Retry"
            touch={touch}
            onClick={() => suggestion.onRetry()}
          >
            Retry
          </SuggestionAction>
          {dismiss}
        </>
      );

      return (
        <SuggestionBlock
          status="failed"
          title={
            <>
              <Icon name="AlertCircle" className="size-4 shrink-0" />
              Couldn’t suggest a reply
            </>
          }
          caption={
            <span role="alert" className="text-xs text-subtle-foreground">
              {suggestion.message}
            </span>
          }
          actions={actions}
        />
      );
    }

    case "none": {
      const actions = (
        <>
          <SuggestionAction
            icon="Sparkles"
            label="Suggest a reply anyway"
            touch={touch}
            onClick={() => suggestion.onRequest()}
          >
            Suggest anyway
          </SuggestionAction>
          {dismiss}
        </>
      );

      return (
        <SuggestionBlock
          status="none"
          title={
            <>
              <Icon name="Sparkles" className="size-4 shrink-0" />
              No suggested reply
            </>
          }
          caption={
            <span className="text-xs text-subtle-foreground">
              {suggestion.reason}
            </span>
          }
          actions={actions}
        />
      );
    }
  }
}

function SuggestionBlock({
  status,
  title,
  caption,
  actions,
}: {
  status: "loading" | "failed" | "none";
  title: ReactNode;
  caption?: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div
      data-composer-suggestion={status}
      className="flex w-full min-w-0 select-none items-center gap-2"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden whitespace-nowrap text-muted-foreground [&>span]:truncate [&>svg]:shrink-0">
        {title}
        {caption}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
    </div>
  );
}

function SuggestionAction({
  icon,
  iconClassName = "size-3.5",
  label,
  touch,
  onClick,
  children,
}: {
  icon?: IconName;
  iconClassName?: string;
  label: string;
  touch: boolean;
  onClick: () => void;
  children?: ReactNode;
}) {
  const action = (
    <button
      type="button"
      data-composer-suggestion-action=""
      aria-label={label}
      className={cn(
        "pointer-events-auto relative z-10 inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-xs text-subtle-foreground hover:bg-state-hover hover:text-foreground",
        FOCUS_RING_CLASS,
        CONTROL_PRESS_TRANSITION,
        CONTROL_PRESS_FEEDBACK,
        touch ? "h-8 min-w-8 px-2" : "h-6 min-w-6 px-1.5",
      )}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {icon === undefined ? null : (
        <Icon name={icon} className={cn("shrink-0", iconClassName)} />
      )}
      {children}
    </button>
  );

  if (children !== undefined) return action;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{action}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
