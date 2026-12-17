import { useEffect, useEffectEvent, useRef, useState } from "react";
import type {
  TerminalSession,
  TerminalContinuationRequest,
  TerminalContinuationResponse,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { sdk } from "@/lib/sdk";

const messages = {
  ready: "Chat has control. Choose where to continue.",
  waiting: "Chat is finishing the current turn. Refresh after it settles.",
  live: "The terminal is writing. Hiding or parking it keeps this session reserved.",
  uncertain: "Terminal disconnected. Exit is unconfirmed. Writing is paused.",
  synchronizing: "The process exited. Sync the transcript to return.",
  review: "Transcript synced. Review queued messages before returning.",
};

export function TerminalHandoff({
  threadId,
  onOpen,
  online = true,
  active = false,
}: {
  threadId: string;
  online?: boolean;
  active?: boolean;
  onOpen: (session: TerminalSession) => boolean;
}) {
  const [data, setData] = useState<TerminalContinuationResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [output, setOutput] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const panel = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);

  useEffect(() => () => controller.current?.abort(), [threadId]);

  async function run(action: TerminalContinuationRequest["action"]) {
    if (busy) return;

    const request: TerminalContinuationRequest =
      action === "preview"
        ? { action }
        : data && data.phase !== "unavailable"
          ? { action, revision: data.revision, reviewed }
          : { action: "preview" };

    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setError("");
    setBusy(true);
    setOutput(null);
    setReviewed(false);

    try {
      const response = await sdk.threads.terminalContinuation({
        threadId,
        request,
        signal: abort.signal,
      });

      if (abort.signal.aborted) return;
      setData(response);

      if (
        (action === "resume" || action === "fork") &&
        response.phase === "live" &&
        response.terminal &&
        !onOpen(response.terminal)
      )
        setError(
          "Terminal has control. Open its original checkout to reattach.",
        );
    } catch {
      if (!abort.signal.aborted) {
        setData(null);
        setError("Could not verify this handoff. Refresh before continuing.");
      }
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }

  async function viewOutput(terminal: TerminalSession) {
    const abort = new AbortController();
    controller.current?.abort();
    controller.current = abort;
    setError("");
    setBusy(true);

    try {
      const result = await sdk.terminals.output({
        terminalId: terminal.id,
        tailBytes: 32768,
        signal: abort.signal,
      });

      if (abort.signal.aborted) return;
      const text = result.chunks.map((c) => atob(c.dataBase64)).join("");
      setOutput(
        new TextDecoder().decode(Uint8Array.from(text, (c) => c.charCodeAt(0))),
      );
    } catch {
      if (!abort.signal.aborted) setError("Historical output is unavailable.");
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }

  const refreshWriter = useEffectEvent(() => void run("preview"));

  useEffect(() => {
    if (!online) {
      controller.current?.abort();
      setBusy(false);
      setData(null);
      setReviewed(false);

      return;
    }

    if (active || panel.current?.open) refreshWriter();
  }, [threadId, online, active]);
  const state = data && data.phase !== "unavailable" ? data : null;
  const terminal = state?.terminal;

  return (
    <details
      ref={panel}
      data-terminal-handoff=""
      className="min-w-0 px-3 py-1 text-xs"
      onToggle={(e) => {
        if (e.currentTarget.open && online) void run("preview");
      }}
    >
      <summary ref={summary} className="cursor-pointer">
        Continue in Terminal
        {!online ? " · Verify connection" : state ? " · " + state.writer : ""}
      </summary>
      <div className="space-y-2 py-2 break-words">
        <p role="status">
          {!online
            ? "Machine unavailable. Reconnect to verify the writer. Closing a tab does not release control."
            : busy
              ? "Checking handoff…"
              : error ||
                (data?.phase === "unavailable"
                  ? data.reason
                  : state
                    ? messages[state.phase]
                    : "")}
        </p>
        {state && (
          <>
            <p>
              {state.provider} {state.version} · {state.account} ·{" "}
              {state.bytes.toLocaleString()} transcript bytes
            </p>
            <p className="break-all font-mono">{state.cwd}</p>
            {state.phase === "ready" && (
              <>
                <p>
                  Resume continues this session. Fork starts an independent
                  copy. Unverified actions stay disabled.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    disabled={busy || !state.canResume}
                    onClick={() => void run("resume")}
                  >
                    Resume in Terminal
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy || !state.canFork}
                    onClick={() => void run("fork")}
                  >
                    Fork in Terminal
                  </Button>
                </div>
              </>
            )}
            {state.phase === "live" && terminal && (
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (!onOpen(terminal))
                    setError("Open the original checkout to reattach.");
                }}
              >
                Reattach to Terminal
              </Button>
            )}
            {terminal && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void viewOutput(terminal)}
              >
                View historical output
              </Button>
            )}
            {output !== null && (
              <div>
                Historical output · read only
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap">
                  {output || "No retained output."}
                </pre>
              </div>
            )}
            {state.phase === "synchronizing" && (
              <Button
                type="button"
                disabled={busy}
                onClick={() => void run("synchronize")}
              >
                Sync transcript
              </Button>
            )}
            {state.phase === "review" && (
              <div className="space-y-2">
                {state.queued > 0 && (
                  <label className="block">
                    <input
                      type="checkbox"
                      checked={reviewed}
                      onChange={(e) => setReviewed(e.target.checked)}
                    />{" "}
                    I reviewed {state.queued} queued messages against the
                    updated chat. Allow delivery.
                  </label>
                )}
                <Button
                  type="button"
                  disabled={busy || (state.queued > 0 && !reviewed)}
                  onClick={() => void run("return")}
                >
                  Return to chat
                </Button>
              </div>
            )}
          </>
        )}
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy || !online}
            onClick={() => void run("preview")}
          >
            Refresh
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              if (panel.current) panel.current.open = false;
              summary.current?.focus();
            }}
          >
            {state?.phase === "ready" ? "Cancel" : "Hide"}
          </Button>
        </div>
      </div>
    </details>
  );
}
