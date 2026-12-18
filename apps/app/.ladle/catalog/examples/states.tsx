import { useId, useState } from "react";
import { Input } from "@omnyo/shared-ui/input";
import { Label } from "@omnyo/shared-ui/label";

export function InvalidFieldExample() {
  const id = useId();
  const messageId = `${id}-message`;
  const [branch, setBranch] = useState("fix login redirect");
  const isInvalid = /\s/.test(branch);

  return (
    <div className="flex max-w-72 flex-col gap-1.5">
      <Label htmlFor={id}>Branch name</Label>
      <Input
        id={id}
        value={branch}
        spellCheck={false}
        aria-invalid={isInvalid}
        aria-describedby={messageId}
        onChange={(event) => setBranch(event.target.value)}
      />
      <p
        id={messageId}
        className={
          isInvalid
            ? "text-xs text-destructive-text"
            : "text-xs text-muted-foreground"
        }
      >
        {isInvalid
          ? "Branch names cannot contain spaces. Use dashes."
          : "Letters, numbers, dashes and slashes."}
      </p>
    </div>
  );
}
