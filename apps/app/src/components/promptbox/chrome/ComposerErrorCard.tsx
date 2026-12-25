import { useId, useState } from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  CONTROL_HOVER_TRANSITION,
  DISCLOSURE_CHEVRON_TRANSITION,
} from "@omnyo/shared-ui/motion";
import { PromptStackCard } from "../banner/PromptStackCard";
import { useComposerErrors } from "./composer-chrome-registry";

export function ComposerErrorCard({
  resetKey,
}: {
  resetKey?: string | number;
}) {
  const errors = useComposerErrors();
  const [expanded, setExpanded] = useState(false);
  const [lastResetKey, setLastResetKey] = useState(resetKey);
  const moreId = useId();

  if (lastResetKey !== resetKey) {
    setLastResetKey(resetKey);

    if (expanded) {
      setExpanded(false);
    }
  }

  if (errors.length === 0) {
    return null;
  }

  const primary = errors[0]!;
  const secondary = errors.slice(1);
  const hasMore = secondary.length > 0;
  const showMore = hasMore && expanded;

  return (
    <PromptStackCard
      ariaLabel="Errors and recovery"
      tone={primary.tone}
      className="relative overflow-hidden py-1.5 pl-3.5 pr-1.5"
    >
      <div
        data-composer-error-card=""
        className="@container/thread-recovery flex min-w-0 flex-col gap-1.5"
      >
        <div className="flex min-w-0 items-start gap-2">
          <div className="min-w-0 flex-1">{primary.renderPrimary()}</div>
          {hasMore ? (
            <button
              type="button"
              data-composer-error-more=""
              aria-expanded={showMore}
              aria-controls={moreId}
              aria-label={
                showMore
                  ? `Hide ${secondary.length} more ${secondary.length === 1 ? "issue" : "issues"}`
                  : `Show ${secondary.length} more ${secondary.length === 1 ? "issue" : "issues"}`
              }
              onClick={() => setExpanded((current) => !current)}
              className={cn(
                "mt-0.5 inline-flex h-5.5 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border-hairline bg-surface-recessed px-2 text-2xs font-medium tabular-nums text-foreground hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                CONTROL_HOVER_TRANSITION,
              )}
            >
              <span>+{secondary.length} more</span>
              <Icon
                name="ChevronDown"
                className={cn(
                  "size-3 shrink-0 text-muted-foreground",
                  DISCLOSURE_CHEVRON_TRANSITION,
                  showMore && "rotate-180",
                )}
                aria-hidden="true"
              />
            </button>
          ) : null}
        </div>
        {showMore ? (
          <div
            id={moreId}
            data-composer-error-more-list=""
            className="-ml-3.5 -mr-1.5 flex flex-col divide-y divide-border-hairline border-t border-border-hairline pt-0.5"
          >
            {secondary.map((entry) => (
              <div
                key={entry.id}
                data-composer-error-row={entry.id}
                className="min-w-0 px-3.5 py-1.5 text-xs"
              >
                {entry.renderCompactRow()}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </PromptStackCard>
  );
}
