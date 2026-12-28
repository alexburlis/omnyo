import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { RowActions, rowActionContentFade } from "@omnyo/shared-ui/row-actions";

export function RowActionsExample() {
  const [expanded, setExpanded] = useState(false);
  const [paused, setPaused] = useState(false);

  return (
    <div className="group/action-row relative flex min-w-0 items-center gap-2 rounded-row bg-state-hover px-3 py-2">
      <span
        className={`min-w-0 flex-1 truncate ${rowActionContentFade(expanded)}`}
      >
        {paused ? "Paused" : "Scheduled"} · Review the changes to the platform
        map
      </span>
      <RowActions
        overflow={{
          label: "More actions",
          expanded,
          onExpand: () => setExpanded(true),
          size: "sm",
        }}
      >
        <Button
          variant="soft"
          size="xs"
          onClick={() => {
            setPaused(!paused);
            setExpanded(false);
          }}
        >
          {paused ? "Resume" : "Pause"}
        </Button>
      </RowActions>
    </div>
  );
}
