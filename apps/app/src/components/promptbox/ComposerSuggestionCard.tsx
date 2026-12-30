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
import {
  ComposerStripButton,
  ComposerStripRow,
} from "./chrome/ComposerStripRow";

type Status = Exclude<ExperimentalComposerSuggestion, { status: "ready" }>;

export function ComposerSuggestionCard({
  suggestion,
  animate,
}: {
  suggestion: Status;
  animate: boolean;
}) {
  const loading = suggestion.status === "loading";
  const failed = suggestion.status === "failed";

  const heading = loading
    ? "Suggesting a reply…"
    : failed
      ? "Couldn’t suggest a reply"
      : "No suggested reply";

  const detail = loading
    ? null
    : failed
      ? suggestion.message
      : suggestion.reason;

  const actions = loading ? (
    <CardRowAction
      icon="Square"
      label="Stop suggesting a reply"
      onClick={() => suggestion.onDismiss()}
    >
      Stop
    </CardRowAction>
  ) : (
    <>
      {failed ? (
        <CardRowAction
          icon="RotateCcw"
          label="Retry"
          onClick={() => suggestion.onRetry()}
        >
          Retry
        </CardRowAction>
      ) : (
        <CardRowAction
          icon="Sparkles"
          label="Suggest a reply anyway"
          onClick={() => suggestion.onRequest()}
        >
          Suggest anyway
        </CardRowAction>
      )}
      <CardIconAction onDismiss={suggestion.onDismiss} />
    </>
  );

  const body = loading ? (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <Icon name="Sparkles" className="size-4 animate-shine-icon" />
      <span role="status" className="mr-auto animate-shine">
        {heading}
      </span>
      {actions}
    </div>
  ) : (
    <Notice
      variant="bare"
      className="items-center"
      tone={failed ? "error" : "neutral"}
      icon={failed ? "AlertCircle" : "Sparkles"}
      heading={heading}
      actions={actions}
    >
      <span
        className="text-muted-foreground"
        role={failed ? "alert" : undefined}
      >
        {detail}
      </span>
    </Notice>
  );

  const registered = useRegisterComposerStripItem({
    id: "composer-suggestion",
    category: "notice",
    priority: 52,
    drawerGroup: "notices",
    tone: failed ? "error" : "neutral",
    version: `${suggestion.status}:${detail ?? ""}`,
    renderStrip: ({ drawerOpen, toggleDrawer }) => (
      <ComposerStripRow
        data-composer-suggestion-card={suggestion.status}
        className="gap-1 pl-0 pr-1"
      >
        <ComposerStripButton
          aria-label={heading}
          drawerOpen={drawerOpen}
          onClick={() => toggleDrawer()}
          onMouseDown={preventFocusSteal}
          className="gap-1 px-2"
        >
          <Icon
            name={failed ? "AlertCircle" : "Sparkles"}
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground @max-[22rem]/composer-main:hidden",
              loading && "animate-shine-icon",
              failed && "text-destructive-text",
            )}
            aria-hidden="true"
          />
          <span
            role={loading ? "status" : undefined}
            className={cn(
              "min-w-0 truncate font-medium",
              loading && "flex-1 animate-shine text-muted-foreground",
              failed && "text-destructive-text",
            )}
          >
            <span
              className={
                failed
                  ? "@max-[20rem]/composer-main:hidden"
                  : "@max-[16rem]/composer-main:hidden"
              }
            >
              {heading}
            </span>
            <span
              className={
                failed
                  ? "hidden @max-[20rem]/composer-main:inline"
                  : "hidden @max-[16rem]/composer-main:inline"
              }
            >
              {loading ? "Suggesting…" : failed ? "Failed" : "No reply"}
            </span>
          </span>
          {!loading && (
            <span
              role={failed ? "alert" : undefined}
              title={detail ?? undefined}
              className="min-w-0 flex-1 truncate text-muted-foreground @max-[26rem]/composer-main:sr-only"
            >
              {detail}
            </span>
          )}
        </ComposerStripButton>
        {!drawerOpen && (
          <div className="flex shrink-0 items-center gap-1 @max-[10rem]/composer-main:hidden">
            {actions}
          </div>
        )}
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
}

function CardRowAction({
  icon,
  label,
  onClick,
  children,
}: {
  icon: IconName;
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
      <Icon name={icon} aria-hidden />
      <span
        data-suggestion-action-label=""
        className="@max-[22rem]/composer-main:hidden"
      >
        {children}
      </span>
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
