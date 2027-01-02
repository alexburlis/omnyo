import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED,
  antigravityLoginRequestSchema,
  isAntigravityLoginUrl,
  type AntigravityLoginRequest,
  type AntigravityLoginResult,
} from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import { Input } from "@omnyo/shared-ui/input";
import { invalidateSystemExecutionOptions } from "@/hooks/cache-owners/system-cache-effects";
import { sdk } from "@/lib/sdk";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";

interface AntigravitySignInProps {
  hostId: string;
  hostName?: string;
  autoStart?: boolean;
  inDialog?: boolean;
  onSuccess?: () => void;
  onStartUnavailable?: () => void;
  onCancel?: () => void;
}

const messages = {
  idle: "",
  starting: "Checking Antigravity…",
  submitting: "Verifying sign-in…",
  ready: "Signed in to Antigravity.",
  cancelled: "",
  unavailable: "Antigravity is temporarily unavailable.",
  interactive_session_required: ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED,
  busy: "Another sign-in is in progress.",
  expired: "Sign-in expired. Start again.",
  failed: "Couldn’t sign in. Try again.",
};

type State =
  | AntigravityLoginResult
  | { status: "idle" | "starting" | "submitting" };

function cancelAttempt(hostId: string, attemptId: string) {
  void sdk.hosts
    .antigravityLogin({ hostId, request: { action: "cancel", attemptId } })
    .catch(() => {});
}

export function AntigravitySignIn({
  hostId,
  hostName,
  autoStart = false,
  inDialog = false,
  onSuccess,
  onStartUnavailable,
  onCancel,
}: AntigravitySignInProps) {
  const queryClient = useQueryClient();
  const active = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<State>({ status: "idle" });
  const [invalid, setInvalid] = useState(false);

  const cancel = useCallback(() => {
    const attemptId = active.current;
    active.current = null;

    if (input.current) input.current.value = "";

    if (attemptId) cancelAttempt(hostId, attemptId);
  }, [hostId]);

  useEffect(() => cancel, [cancel]);

  const send = useCallback(
    async (request: AntigravityLoginRequest) => {
      const { attemptId } = request;
      let result: AntigravityLoginResult;

      try {
        result = await sdk.hosts.antigravityLogin({ hostId, request });
      } catch {
        if (active.current !== attemptId) return;
        cancel();
        setState({ status: "unavailable" });

        if (request.action === "start") onStartUnavailable?.();

        return;
      }

      if (active.current !== attemptId) {
        if (result.status === "challenge") cancelAttempt(hostId, attemptId);

        return;
      }

      if (result.status === "challenge") {
        if (!isAntigravityLoginUrl(result.url)) {
          cancel();
          setState({ status: "failed" });

          return;
        }
      } else {
        active.current = null;
      }

      setState(result);

      if (result.status === "ready") {
        void invalidateSystemExecutionOptions({ queryClient, hostId });
        onSuccess?.();
      } else if (
        request.action === "start" &&
        (result.status === "busy" || result.status === "unavailable")
      ) {
        onStartUnavailable?.();
      }
    },
    [cancel, hostId, onSuccess, onStartUnavailable, queryClient],
  );

  const start = useCallback(() => {
    if (active.current) return;

    if (!globalThis.crypto?.randomUUID) {
      setState({ status: "unavailable" });

      return;
    }

    const attemptId = crypto.randomUUID();
    active.current = attemptId;
    setInvalid(false);
    setState({ status: "starting" });
    void send({ action: "start", attemptId });
  }, [send]);

  useEffect(() => {
    if (!autoStart || state.status !== "idle") return;
    const timer = window.setTimeout(start, 0);

    return () => window.clearTimeout(timer);
  }, [autoStart, start, state.status]);

  function submit() {
    const field = input.current;
    const attemptId = active.current;

    if (!field || !attemptId || state.status !== "challenge") return;

    const parsed = antigravityLoginRequestSchema.safeParse({
      action: "submit",
      attemptId,
      code: field.value.trim(),
    });

    field.value = "";

    if (!parsed.success) {
      setInvalid(true);
      field.focus();

      return;
    }

    setInvalid(false);
    setState({ status: "submitting" });
    void send(parsed.data);
  }

  const target = hostName ? ` on ${hostName}` : "";

  const pending =
    state.status === "starting" ||
    state.status === "submitting" ||
    (autoStart && state.status === "idle");

  const challenge = state.status === "challenge";

  const showCancel = onCancel
    ? state.status !== "ready"
    : !autoStart && (pending || challenge);

  const title = `Sign in to Antigravity${target}`;
  const retry = state.status === "unavailable" || state.status === "busy";

  return (
    <div
      className={`ph-no-capture ph-mask flex min-w-0 flex-wrap items-center ${inDialog ? "gap-2 text-sm" : "gap-1.5 text-xs"}`}
    >
      {challenge ? (
        <>
          {!inDialog ? (
            <span className="w-full break-words font-medium">{title}</span>
          ) : null}
          <Button
            type="button"
            size={inDialog ? "sm" : "xs"}
            variant={inDialog ? "default" : "secondary"}
            className={inDialog ? "w-full" : ""}
            onClick={() => {
              input.current?.focus();
              openUrlInExternalBrowser(state.url);
            }}
          >
            Continue with Google
          </Button>
          <span className="w-full text-muted-foreground">
            Paste the code from Google to finish signing in.
          </span>
          <Input
            ref={input}
            aria-label="Antigravity sign-in code"
            aria-invalid={invalid}
            placeholder="Sign-in code"
            type="password"
            autoComplete="off"
            data-1p-ignore=""
            autoCapitalize="none"
            spellCheck={false}
            className="h-8 min-w-24 flex-1 text-xs"
            onPaste={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing)
                return;
              event.preventDefault();
              event.stopPropagation();
              submit();
            }}
          />
          <Button type="button" size={inDialog ? "sm" : "xs"} onClick={submit}>
            Sign in
          </Button>
          {invalid ? (
            <span role="alert">Paste a valid sign-in code.</span>
          ) : null}
        </>
      ) : (
        <>
          {messages[state.status] ? (
            <span role="status">{messages[state.status]}</span>
          ) : null}
          {!pending &&
          state.status !== "ready" &&
          state.status !== "interactive_session_required" ? (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              aria-label={retry ? `Retry Antigravity${target}` : title}
              className="min-w-0 max-md:pointer-coarse:h-9"
              onClick={start}
            >
              <span className="truncate">{retry ? "Retry" : title}</span>
            </Button>
          ) : null}
        </>
      )}
      {showCancel ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => {
            cancel();
            setState({ status: "cancelled" });
            onCancel?.();
          }}
        >
          Cancel
        </Button>
      ) : null}
    </div>
  );
}
