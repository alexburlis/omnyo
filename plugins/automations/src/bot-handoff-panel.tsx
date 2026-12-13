import { useCallback, useEffect, useRef, useState } from "react";
import {
  useRealtime,
  useRpc,
  type PluginPendingInteractionProps,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { handoffRpcContract } from "./rpc.js";
import type { HandoffCommand, HandoffView } from "./bot-handoff-contract.js";

type Recipient = HandoffView["recipients"][number];

function outcome(result: NonNullable<Recipient["result"]>) {
  switch (result.kind) {
    case "answer":
      return result.text;
    case "decision":
      return `Decision requested · ${result.text}`;
    case "declined":
      return "Declined. The requester keeps responsibility.";
    case "failed":
      return "Failed";
    case "stopped":
      return "Stop confirmed";
    case "timeout":
      return "No answer by the deadline";
    case "unavailable":
      return "Host unavailable";
  }
}

function status(row: Recipient) {
  if (row.state === "stopping")
    return "Stop requested. Waiting for confirmation.";

  if (row.state === "unknown")
    return "Worker status unknown. Check the original worker before reassigning.";

  if (row.state === "stopped") return "Stop confirmed";

  if (row.pendingOperations > 0) return "Waiting for commands to finish";

  if (row.result)
    return row.result.kind === "answer" ? "Answered" : outcome(row.result);

  switch (row.state) {
    case "pending":
      return "Not sent";
    case "reserved":
      return "Accepted";
    case "running":
      return "Waiting for a reply";
    case "completed":
      return "Finished";
    case "failed":
      return "Failed";
    case "unavailable":
      return "Host unavailable";
  }
}

function summary(view: HandoffView) {
  switch (view.phase) {
    case "review":
      return view.canDecide
        ? "Review before sending"
        : "Waiting for owner review";
    case "declined":
      return `${view.requester} kept the request. No worker started.`;
    case "active":
      return "Handoff accepted";
    case "returning":
      return "Checking delivery. Do not send again.";
    case "delivered":
      return `Returned to ${view.destination}`;
    case "cancelled":
      return "Handoff cancelled";
    case "expired":
      return "Deadline passed. No worker started.";
    case "revoked":
      return "Access changed. Return to the original request.";
  }
}

const actionClass =
  "h-auto min-h-7 max-w-full whitespace-normal py-1 text-sm pointer-coarse:min-h-11";

export function HandoffDetails({
  view,
  busy,
  act,
}: {
  view: HandoffView;
  busy: boolean;
  act: (action: HandoffCommand["action"]) => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const names = view.recipients.map((row) => row.name).join(", ");
  const broadcast = view.recipients.length > 1;

  useEffect(() => {
    title.current?.focus();
  }, [view.id]);

  if (view.phase === "revoked") return <p role="status">{summary(view)}</p>;

  return (
    <section
      className="@container min-w-0 space-y-3 text-sm text-foreground [overflow-wrap:anywhere]"
      aria-label="Bot handoff"
    >
      <h2 tabIndex={-1} ref={title} className="font-semibold">
        {view.requester} → {names}
      </h2>
      <p>
        {view.audience} · {view.projectId} · {view.purpose}
      </p>
      <p role="status" aria-atomic="true">
        {busy ? "Checking handoff…" : summary(view)}
      </p>
      {view.blocked === "loop" && (
        <p>
          Forwarding stopped to prevent a loop. The original request keeps its
          deadline.
        </p>
      )}
      <div className="grid min-w-0 gap-4 @2xl:grid-cols-[minmax(0,1fr)_minmax(12rem,35%)]">
        <div className="min-w-0 space-y-2">
          <h3 className="font-medium">Selected excerpt</h3>
          <blockquote className="whitespace-pre-wrap rounded-md bg-muted p-3">
            {view.excerpt}
          </blockquote>
          <p>Other messages, files and memory stay private.</p>
          <ul className="space-y-2">
            {view.recipients.map((row, index) => (
              <li key={index} className="space-y-1 border-t border-border pt-2">
                <p className="font-medium">
                  {row.name} · {row.hostId} · {row.model}
                </p>
                <p>{row.actions.join(", ") || "Excerpt only"}</p>
                <p>{status(row)}</p>
                {row.result?.kind === "answer" && (
                  <p className="whitespace-pre-wrap">{row.result.text}</p>
                )}
                {row.result?.kind === "timeout" &&
                  ["stopped", "stopping", "unknown"].includes(row.state) && (
                    <p>No answer by the deadline</p>
                  )}
                {row.late && (
                  <p className="whitespace-pre-wrap">
                    Late reply · {outcome(row.late)} · Kept in history
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
        <div className="min-w-0 space-y-2">
          <p>Return to {view.destination}</p>
          <p>
            Deadline ·{" "}
            <time dateTime={new Date(view.deadline).toISOString()}>
              {new Date(view.deadline).toLocaleString()}
            </time>
          </p>
          <p>
            {view.remaining} of {view.allowance} transfers left
          </p>
          {broadcast && (
            <p>Broadcast · One transfer per recipient. No forwarding.</p>
          )}
          <div className="flex flex-wrap gap-2">
            {view.canDecide && (
              <>
                <Button
                  className={actionClass}
                  disabled={busy}
                  onClick={() => act("send")}
                >
                  Send to {names}
                </Button>
                <Button
                  className={actionClass}
                  variant="outline"
                  disabled={busy}
                  onClick={() => act("decline")}
                >
                  Keep with {view.requester}
                </Button>
              </>
            )}
            {view.canStop && (
              <Button
                className={actionClass}
                variant="outline"
                disabled={busy}
                onClick={() => act("stop")}
              >
                Request stop for {names}
              </Button>
            )}
            {!view.canDecide && (
              <Button
                className={actionClass}
                variant="ghost"
                disabled={busy}
                onClick={() => act("read")}
              >
                Check status
              </Button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

type Display =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "ready" | "sending"; view: HandoffView };

export function BotHandoffPanel({
  id,
  close,
}: {
  id: string;
  close?: () => Promise<void>;
}) {
  const rpc = useRpc<typeof handoffRpcContract>();
  const [display, setDisplay] = useState<Display>({ kind: "loading" });
  const sequence = useRef(0);

  const act = useCallback(
    async (action: HandoffCommand["action"]) => {
      const call = ++sequence.current;
      setDisplay((current) =>
        current.kind === "ready"
          ? { kind: "sending", view: current.view }
          : current,
      );

      try {
        const view = await rpc.call("bot_handoff", { id, action });

        if (sequence.current !== call) return;

        if (close && view.phase !== "review") await close();

        if (sequence.current === call) setDisplay({ kind: "ready", view });
      } catch {
        if (sequence.current === call) setDisplay({ kind: "unavailable" });
      }
    },
    [id, rpc, close],
  );

  useEffect(() => {
    void act("read");

    const token = sequence;

    return () => {
      token.current++;
    };
  }, [act]);

  useRealtime("bot-handoffs", () => {
    setDisplay({ kind: "loading" });
    void act("read");
  });

  if (display.kind === "loading") return <p role="status">Checking access…</p>;

  if (display.kind === "unavailable" || display.view.id !== id) {
    return (
      <div>
        <p role="status">
          Handoff unavailable. Check access and the original request before
          trying again.
        </p>
        <Button
          variant="outline"
          className={actionClass}
          onClick={() => void act("read")}
        >
          Check status
        </Button>
      </div>
    );
  }

  return (
    <HandoffDetails
      view={display.view}
      busy={display.kind === "sending"}
      act={act}
    />
  );
}

export function BotHandoffInteraction({
  interaction,
  submit,
}: PluginPendingInteractionProps) {
  const data = interaction.payload;
  const close = useCallback(() => submit({ reviewed: true }), [submit]);

  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    typeof data["id"] !== "string"
  )
    return <p role="status">Handoff unavailable</p>;

  return <BotHandoffPanel key={data["id"]} id={data["id"]} close={close} />;
}
