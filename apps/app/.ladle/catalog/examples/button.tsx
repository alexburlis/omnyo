import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";

export function ButtonExample() {
  const [isSaving, setIsSaving] = useState(false);

  return (
    <div className="flex items-center gap-2">
      <Button
        disabled={isSaving}
        aria-busy={isSaving}
        onClick={() => {
          setIsSaving(true);
          window.setTimeout(() => setIsSaving(false), 1500);
        }}
      >
        {isSaving ? (
          <Icon name="Spinner" aria-hidden="true" className="animate-spin" />
        ) : null}
        {isSaving ? "Saving" : "Save changes"}
      </Button>
      <Button variant="ghost" disabled={isSaving}>
        Cancel
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label="More actions"
        className="ml-auto"
      >
        <Icon name="MoreHorizontal" aria-hidden="true" />
      </Button>
    </div>
  );
}
