import { useId, useState } from "react";
import { Label } from "@omnyo/shared-ui/label";
import { Switch } from "@omnyo/shared-ui/switch";

export function SwitchExample() {
  const id = useId();
  const descriptionId = `${id}-description`;
  const [dimsSplits, setDimsSplits] = useState(true);

  return (
    <div className="flex w-full max-w-sm items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={id}>Dim inactive splits</Label>
        <p id={descriptionId} className="text-xs text-muted-foreground">
          Fade out splits that do not have focus.
        </p>
      </div>
      <Switch
        id={id}
        checked={dimsSplits}
        onCheckedChange={setDimsSplits}
        aria-describedby={descriptionId}
      />
    </div>
  );
}
