import { useId, useState } from "react";
import { Label } from "@omnyo/shared-ui/label";
import { Textarea } from "@omnyo/shared-ui/textarea";

export function TextareaExample() {
  const id = useId();
  const messageId = `${id}-message`;
  const [message, setMessage] = useState("Fix the flaky auth test");
  const isEmpty = message.trim() === "";

  return (
    <div className="flex w-full max-w-md flex-col gap-1.5">
      <Label htmlFor={id}>Commit message</Label>
      <Textarea
        id={id}
        rows={4}
        value={message}
        aria-invalid={isEmpty}
        aria-describedby={messageId}
        onChange={(event) => setMessage(event.target.value)}
      />
      {isEmpty ? (
        <p
          id={messageId}
          role="alert"
          className="text-xs text-destructive-text"
        >
          Write a message before you commit.
        </p>
      ) : (
        <p id={messageId} className="text-xs text-muted-foreground">
          Say what changed and why.
        </p>
      )}
    </div>
  );
}
