import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Progress } from "@omnyo/shared-ui/progress";

const TOTAL = 5;

export function ProgressExample() {
  const [done, setDone] = useState(2);

  return (
    <div className="flex w-72 flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Progress aria-label="Import progress" value={(done / TOTAL) * 100} />
        <p className="text-xs text-muted-foreground tabular-nums">
          Imported {done} of {TOTAL} chats
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Progress aria-label="Scanning for chats" value={null} />
        <p className="text-xs text-muted-foreground">
          Looking in ~/.claude/projects
        </p>
      </div>
      <Button
        variant="outline"
        className="self-start"
        disabled={done === TOTAL}
        onClick={() => setDone(done + 1)}
      >
        Import next chat
      </Button>
    </div>
  );
}
