import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { SuccessCheck } from "@omnyo/shared-ui/success-check";

export function SuccessCheckExample() {
  const [saveCount, setSaveCount] = useState(1);
  const [isSaving, setIsSaving] = useState(false);

  return (
    <div className="flex items-center gap-3">
      <Button
        variant="outline"
        disabled={isSaving}
        onClick={() => {
          setIsSaving(true);
          window.setTimeout(() => {
            setIsSaving(false);
            setSaveCount((count) => count + 1);
          }, 1000);
        }}
      >
        Save changes
      </Button>
      <p
        role="status"
        className="flex items-center gap-1.5 text-xs text-muted-foreground"
      >
        {isSaving ? "Saving…" : null}
        {!isSaving && saveCount > 0 ? (
          <>
            <SuccessCheck key={saveCount} animate size="sm" />
            Saved
          </>
        ) : null}
      </p>
    </div>
  );
}
