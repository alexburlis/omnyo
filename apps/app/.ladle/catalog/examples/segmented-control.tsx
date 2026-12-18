import { useState } from "react";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";

type View = "preview" | "source" | "history";

export function SegmentedControlExample() {
  const [view, setView] = useState<View>("preview");

  return (
    <div className="flex flex-col gap-3">
      <SegmentedControl
        ariaLabel="File view"
        value={view}
        onValueChange={setView}
        options={[
          { value: "preview", label: "Preview" },
          { value: "source", label: "Source" },
          { value: "history", label: "History" },
        ]}
      />
      <p className="text-sm text-muted-foreground">
        Showing the {view} of README.md
      </p>
    </div>
  );
}
