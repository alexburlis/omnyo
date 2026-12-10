import { useEffect, useId, useState, type FormEvent } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Input } from "@omnyo/shared-ui/input";
import { formatErrorForDisplay } from "@/lib/http-error";
import {
  isLocalAuthRequired,
  subscribeLocalAuthRequired,
} from "@/lib/local-auth-prompt";

export function LocalAuthUnlockOverlay() {
  const [required, setRequired] = useState(isLocalAuthRequired);
  const [token, setToken] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputId = useId();
  const errorId = useId();

  useEffect(() => subscribeLocalAuthRequired(setRequired), []);

  if (!required) {
    return null;
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = token.trim();

    if (trimmed.length === 0) {
      setErrorMessage("Enter the local access token.");

      return;
    }

    setSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await fetch("/_omnyo/auth/local", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: trimmed }),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          message?: unknown;
        } | null;

        setErrorMessage(
          typeof body?.message === "string"
            ? body.message
            : `Unlock failed (HTTP ${response.status}).`,
        );

        return;
      }

      window.location.reload();
    } catch (cause) {
      setErrorMessage(
        `Couldn't reach the local Omnyo server: ${formatErrorForDisplay(cause, "the request failed")}.`,
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={required} onOpenChange={() => {}}>
      <DialogContent
        hideCloseButton
        onEscapeKeyDown={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        className="max-w-md"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle className="text-lg">
              Sign in to local Omnyo
            </DialogTitle>
            <DialogDescription>
              Paste your local coordinator access token or run{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-foreground">
                omnyo auth url
              </code>{" "}
              in a terminal on this machine.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <label htmlFor={inputId} className="sr-only">
              Local access token
            </label>
            <Input
              id={inputId}
              type="password"
              value={token}
              onChange={(event) => {
                setToken(event.target.value);

                if (errorMessage !== null) setErrorMessage(null);
              }}
              placeholder="omnyolt_..."
              autoFocus
              autoComplete="off"
              disabled={submitting}
              aria-invalid={errorMessage !== null || undefined}
              aria-describedby={errorMessage !== null ? errorId : undefined}
            />
            {errorMessage !== null && (
              <p
                id={errorId}
                role="alert"
                className="text-sm text-destructive-text"
              >
                {errorMessage}
              </p>
            )}
          </div>

          <Button type="submit" disabled={submitting} className="w-full">
            {submitting ? "Signing in…" : "Continue"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
