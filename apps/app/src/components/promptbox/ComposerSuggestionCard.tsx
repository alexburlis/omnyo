import type { MouseEvent, ReactNode } from "react";
import type { ExperimentalComposerSuggestion } from "@omnyo/plugin-sdk";
import { Button } from "@omnyo/shared-ui/button";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { Notice } from "@omnyo/shared-ui/notice";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@omnyo/shared-ui/tooltip";
import { useRegisterComposerStripItem } from "./chrome/composer-chrome-registry";
import { ComposerStripRow } from "./chrome/ComposerStripRow";

type Status = Exclude<ExperimentalComposerSuggestion, { status: "ready" }>;

export function ComposerSuggestionCard({
  suggestion,
  animate,
}: {
  suggestion: Status;
  animate: boolean;
}) {
  const dismiss = <CardIconAction onDismiss={suggestion.onDismiss} />;

  const body = renderState();

  const version =
    suggestion.status === "loading"
      ? "loading"
      : suggestion.status === "failed"
        ? `failed:${suggestion.message}`
        : `none:${suggestion.reason}`;

  const registered = useRegisterComposerStripItem({
    id: "composer-suggestion",
    category: "notice",
    priority: 52,
    drawerGroup: "notices",
    tone: suggestion.status === "failed" ? "error" : "neutral",
    version,
    renderStrip: () => (
      <ComposerStripRow data-composer-suggestion-card={suggestion.status}>
        {renderStripState()}
      </ComposerStripRow>
    ),
    renderDrawerSection: () => body,
  });

  if (registered) return null;

  return (
    <section
      aria-label="Suggested reply"
      data-composer-suggestion-card={suggestion.status}
      className={cn(
        "border-b border-border-hairline px-4 py-1.5",
        animate &&
          suggestion.status !== "failed" &&
          "animate-in fade-in-0 duration-(--motion-duration-base)",
      )}
    >
      {body}
    </section>
  );

  function renderStripState(): ReactNode {
    switch (suggestion.status) {
      case "loading":
        return (
          <>
            <Icon
              name="Sparkles"
              className="size-3.5 shrink-0 animate-shine-icon"
              aria-hidden="true"
            />
            <span
              role="status"
              className="min-w-0 flex-1 truncate animate-shine text-muted-foreground"
            >
              Suggesting a reply…
            </span>
            <CardRowAction
              label="Stop suggesting a reply"
              onClick={() => suggestion.onDismiss()}
            >
              <Icon name="Square" /> Stop
            </CardRowAction>
          </>
        );
      case "failed":
        return (
          <>
            <Icon
              name="AlertCircle"
              className="size-3.5 shrink-0 text-destructive-text"
              aria-hidden="true"
            />
            <span className="shrink-0 font-medium text-destructive-text">
              Couldn’t suggest a reply
            </span>
            <span
              role="alert"
              title={suggestion.message}
              className="min-w-0 flex-1 truncate text-muted-foreground"
            >
              {suggestion.message}
            </span>
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <CardRowAction label="Retry" onClick={() => suggestion.onRetry()}>
                <Icon name="RotateCcw" />
                Retry
              </CardRowAction>
              {dismiss}
            </div>
          </>
        );
      case "none":
        return (
          <>
            <Icon
              name="Sparkles"
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <span className="shrink-0 font-medium text-foreground">
              No suggested reply
            </span>
            <span
              title={suggestion.reason}
              className="min-w-0 flex-1 truncate text-muted-foreground"
            >
              {suggestion.reason}
            </span>
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <CardRowAction
                label="Suggest a reply anyway"
                onClick={() => suggestion.onRequest()}
              >
                <Icon name="Sparkles" />
                Suggest anyway
              </CardRowAction>
              {dismiss}
            </div>
          </>
        );
    }
  }

  function renderState(): ReactNode {
    switch (suggestion.status) {
      case "loading":
        return (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Icon name="Sparkles" className="size-4 animate-shine-icon" />
            <span role="status" className="mr-auto animate-shine">
              Suggesting a reply…
            </span>
            <CardRowAction
              label="Stop suggesting a reply"
              onClick={() => suggestion.onDismiss()}
            >
              <Icon name="Square" /> Stop
            </CardRowAction>
          </div>
        );
      case "failed":
        return (
          <CardNotice
            tone="error"
            icon="AlertCircle"
            heading="Couldn’t suggest a reply"
            actions={
              <>
                <CardRowAction
                  label="Retry"
                  onClick={() => suggestion.onRetry()}
                >
                  <Icon name="RotateCcw" />
                  Retry
                </CardRowAction>
                {dismiss}
              </>
            }
          >
            <span role="alert">{suggestion.message}</span>
          </CardNotice>
        );

      case "none":
        return (
          <CardNotice
            icon="Sparkles"
            heading="No suggested reply"
            actions={
              <>
                <CardRowAction
                  label="Suggest a reply anyway"
                  onClick={() => suggestion.onRequest()}
                >
                  <Icon name="Sparkles" />
                  Suggest anyway
                </CardRowAction>
                {dismiss}
              </>
            }
          >
            {suggestion.reason}
          </CardNotice>
        );
    }
  }
}

function CardNotice({
  tone = "neutral",
  icon,
  heading,
  actions,
  children,
}: {
  tone?: "neutral" | "error";
  icon: IconName;
  heading: string;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <Notice
      variant="bare"
      tone={tone}
      icon={icon}
      heading={heading}
      actions={actions}
      className="items-center"
    >
      <span className="text-muted-foreground">{children}</span>
    </Notice>
  );
}

function CardRowAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="soft"
      size="xs"
      data-composer-suggestion-action=""
      aria-label={label}
      className="shrink-0"
      onMouseDown={preventFocusSteal}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function preventFocusSteal(event: MouseEvent<HTMLElement>) {
  event.preventDefault();
}

function CardIconAction({ onDismiss }: { onDismiss: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-composer-suggestion-action=""
          aria-label="Dismiss suggestion"
          className="shrink-0 text-subtle-foreground hover:text-foreground"
          onMouseDown={preventFocusSteal}
          onClick={onDismiss}
        >
          <Icon name="X" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>Dismiss suggestion</TooltipContent>
    </Tooltip>
  );
}
