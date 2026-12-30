import { useEffect, useId, useState, useRef, type FormEvent } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Input } from "@omnyo/shared-ui/input";
import { isInsideNativeShell } from "@/lib/native-shell";
import {
  localBrowser,
  chooseBrowser,
  checkBrowserSession,
  waitForApproval,
  type Choice,
} from "@/lib/browser-approval";
import {
  isLocalAuthRequired,
  subscribeLocalAuthRequired,
} from "@/lib/local-auth-prompt";

type Stage =
  | { kind: "checking" }
  | Choice
  | { kind: "starting" }
  | { kind: "waiting"; label: string }
  | { kind: "advanced"; choice: Choice }
  | { kind: "failed"; message: string };

const channelName = "omnyo-local-browser-v1";

const connectionError =
  "Can’t reach Omnyo. Check that the server is running and try again.";

async function verify(signal: AbortSignal) {
  const response = await fetch("/api/v1/system/config", {
    cache: "no-store",
    redirect: "error",
    signal,
  });

  if (
    !response.ok ||
    !response.headers.get("content-type")?.includes("application/json")
  )
    return false;
  signal.throwIfAborted();

  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(channelName);
    channel.postMessage("unlocked");
    channel.close();
  }

  location.reload();

  return true;
}

export function LocalAuthUnlockOverlay() {
  const [required, setRequired] = useState(isLocalAuthRequired);
  useEffect(() => {
    const unsubscribe = subscribeLocalAuthRequired(setRequired);
    setRequired(isLocalAuthRequired());

    return unsubscribe;
  }, []);

  return required ? <Unlock /> : null;
}

function Unlock() {
  const [stage, setStage] = useState<Stage>({ kind: "checking" });
  const [retry, setRetry] = useState(0);
  const current = useRef<AbortController | null>(null);

  const cancel = () => {
    current.current?.abort();
    setStage({ kind: "choice", approval: true });
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    current.current = controller;

    const channel =
      typeof BroadcastChannel === "undefined"
        ? null
        : new BroadcastChannel(channelName);

    if (channel)
      channel.onmessage = () => {
        if (localBrowser())
          void checkBrowserSession(signal)
            .then((session) => {
              if (!signal.aborted && session?.authorized) location.reload();
            })
            .catch(() => undefined);
      };

    void chooseBrowser(AbortSignal.any([signal, AbortSignal.timeout(8000)]))
      .then((choice) => {
        if (!signal.aborted && choice) setStage(choice);
      })
      .catch((error: unknown) => {
        if (!signal.aborted)
          setStage({
            kind: "failed",
            message:
              error instanceof Error && error.message === "storage"
                ? "Can’t check waiting messages. Allow browser storage and reload to keep your work safe."
                : connectionError,
          });
      });
    const abort = () => current.current?.abort();
    window.addEventListener("pagehide", abort);

    return () => {
      controller.abort();
      abort();
      channel?.close();
      window.removeEventListener("pagehide", abort);
    };
  }, [retry]);

  async function approve() {
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setStage({ kind: "starting" });

    try {
      const message = await waitForApproval(
        AbortSignal.any([signal, AbortSignal.timeout(130000)]),
        (label) => setStage({ kind: "waiting", label }),
      );

      if (signal.aborted) return;

      if (message) setStage({ kind: "choice", approval: true, message });
      else if (!(await verify(signal)))
        setStage({
          kind: "choice",
          approval: true,
          message: "Allow cookies for this address and try again.",
        });
    } catch {
      if (!signal.aborted)
        setStage({ kind: "choice", approval: true, message: connectionError });
    }
  }

  const pending = stage.kind === "starting" || stage.kind === "waiting";

  const direct =
    location.protocol === "https:" ||
    localBrowser() ||
    window.omnyoDesktop !== undefined ||
    isInsideNativeShell();

  if (stage.kind === "checking")
    return (
      <p role="status" className="sr-only">
        Checking browser access…
      </p>
    );

  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent
        hideCloseButton
        onEscapeKeyDown={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        className="max-w-md"
      >
        <DialogHeader data-local-unlock="">
          <DialogTitle className="text-lg">
            {pending
              ? "Approve this browser"
              : stage.kind === "choice" && stage.approval
                ? "Open Omnyo on this Mac"
                : "Open Omnyo"}
          </DialogTitle>
          <DialogDescription>
            {pending
              ? "In Terminal on this Mac, run the command below. Approve only if both codes match."
              : stage.kind === "advanced"
                ? "Use the access token from the computer running this server."
                : stage.kind === "failed"
                  ? stage.message
                  : stage.approval
                    ? "Approve this browser once to open your chats and run commands on this Mac."
                    : "Open a server linked to your Omnyo account."}
          </DialogDescription>
        </DialogHeader>
        {stage.kind === "failed" && (
          <Button
            onClick={() => {
              setStage({ kind: "checking" });
              setRetry((v) => v + 1);
            }}
          >
            Try again
          </Button>
        )}
        {stage.kind === "choice" && (
          <>
            {stage.message && (
              <p role="status" className="text-sm">
                {stage.message}
              </p>
            )}
            {stage.approval && (
              <Button onClick={() => void approve()}>
                Continue on this Mac
              </Button>
            )}
            <Button
              variant={stage.approval ? "outline" : "default"}
              onClick={() =>
                window.open(
                  "https://omnyo.link/dashboard",
                  "_blank",
                  "noopener,noreferrer",
                )
              }
            >
              Sign in with Omnyo Connect
            </Button>
            {direct && (
              <Button
                variant="ghost"
                onClick={() => setStage({ kind: "advanced", choice: stage })}
              >
                Advanced
              </Button>
            )}
          </>
        )}
        {pending && (
          <>
            <ApprovalCommand />
            <p role="status" className="text-center text-sm">
              {stage.kind === "waiting" ? (
                <>
                  Match{" "}
                  <strong
                    className="font-mono tracking-widest"
                    data-approval-label=""
                  >
                    {stage.label}
                  </strong>{" "}
                  within 2 minutes.
                </>
              ) : (
                "Starting request…"
              )}
            </p>
            <Button variant="outline" onClick={cancel}>
              Cancel
            </Button>
          </>
        )}
        {stage.kind === "advanced" && (
          <TokenForm back={() => setStage(stage.choice)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ApprovalCommand() {
  const [copy, setCopy] = useState<
    "Copy" | "Copied" | "Select the command to copy"
  >("Copy");

  const command = "omnyo auth approve";

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-muted px-3 py-2">
      <code className="select-all">{command}</code>
      {navigator.clipboard && (
        <Button
          size="sm"
          variant="outline"
          aria-live="polite"
          onClick={() => {
            void navigator.clipboard?.writeText(command).then(
              () => setCopy("Copied"),
              () => setCopy("Select the command to copy"),
            );
          }}
        >
          {copy}
        </Button>
      )}
    </div>
  );
}

function TokenForm({ back }: { back: () => void }) {
  const [token, setToken] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputId = useId();
  const errorId = useId();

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
        redirect: "error",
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

      setToken("");

      if (!(await verify(AbortSignal.timeout(8000))))
        setErrorMessage("Allow cookies for this address and try again.");
    } catch {
      setErrorMessage(connectionError);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <Button
        variant="ghost"
        type="button"
        onClick={back}
        disabled={submitting}
      >
        Back
      </Button>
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
  );
}
