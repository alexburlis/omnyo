import { useState } from "react";
import { Toggle } from "@omnyo/shared-ui/toggle";
import { Stack } from "@omnyo/shared-ui/layout";
import { ToggleGroup, ToggleGroupItem } from "@omnyo/shared-ui/toggle-group";

export function ToggleGroupExample() {
  const [shown, setShown] = useState<string[]>(["tools", "errors"]);

  return (
    <Stack gap="row" className="items-start">
      <Toggle variant="outline" size="sm">
        Wrap lines
      </Toggle>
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
    </Stack>
  );
}
