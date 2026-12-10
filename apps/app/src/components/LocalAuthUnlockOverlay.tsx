import { useEffect, useState, type FormEvent } from "react";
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
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="local-auth-unlock-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md space-y-4 rounded-xl border border-neutral-800 bg-neutral-950 p-6 text-neutral-100 shadow-2xl"
      >
        <div className="space-y-1.5">
          <h2 id="local-auth-unlock-title" className="text-lg font-semibold">
            Sign in to local Omnyo
          </h2>
          <p className="text-sm text-neutral-400">
            Paste your local coordinator access token or run{" "}
            <code className="rounded bg-neutral-900 px-1.5 py-0.5 text-neutral-200">
              omnyo auth url
            </code>{" "}
            in a terminal on this machine.
          </p>
        </div>

        <input
          type="password"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          placeholder="omnyolt_..."
          autoFocus
          autoComplete="off"
          className="w-full rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-neutral-400 focus:outline-none"
        />

        {errorMessage !== null && (
          <p className="text-sm text-red-400">{errorMessage}</p>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="w-full rounded-lg bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-950 hover:bg-neutral-200 disabled:opacity-60"
        >
          {submitting ? "Signing in…" : "Continue"}
        </button>
      </form>
    </div>
  );
}
