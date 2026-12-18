import { useId, useState } from "react";
import { Input } from "@omnyo/shared-ui/input";
import { Label } from "@omnyo/shared-ui/label";

export function TextFieldExample() {
  const id = useId();
  const messageId = `${id}-message`;
  const [branch, setBranch] = useState("feat/design-system-library");
  const hasSpace = /\s/.test(branch);

  return (
    <div className="flex w-full max-w-sm flex-col gap-1.5">
      <Label htmlFor={id}>Branch name</Label>
      <Input
        id={id}
        value={branch}
        aria-invalid={hasSpace}
        aria-describedby={messageId}
        onChange={(event) => setBranch(event.target.value)}
      />
      {hasSpace ? (
        <p
          id={messageId}
          role="alert"
          className="text-xs text-destructive-text"
        >
          A branch name cannot contain spaces.
        </p>
      ) : (
        <p id={messageId} className="text-xs text-muted-foreground">
          Name the branch after the change it holds.
        </p>
      )}
    </div>
  );
}
