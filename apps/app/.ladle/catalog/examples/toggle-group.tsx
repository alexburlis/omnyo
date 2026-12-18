import { useState } from "react";
import { ToggleGroup, ToggleGroupItem } from "@omnyo/shared-ui/toggle-group";

export function ToggleGroupExample() {
  const [shown, setShown] = useState<string[]>(["tools", "errors"]);

  return (
    <div className="flex flex-col gap-3">
      <ToggleGroup
        type="multiple"
        variant="outline"
        size="sm"
        aria-label="Show in the timeline"
        value={shown}
        onValueChange={setShown}
        className="justify-start"
      >
        <ToggleGroupItem value="tools">Tools</ToggleGroupItem>
        <ToggleGroupItem value="thinking">Thinking</ToggleGroupItem>
        <ToggleGroupItem value="errors">Errors</ToggleGroupItem>
      </ToggleGroup>
      <p className="text-sm text-muted-foreground">
        Showing: {shown.length === 0 ? "nothing" : shown.join(", ")}
      </p>
    </div>
  );
}
