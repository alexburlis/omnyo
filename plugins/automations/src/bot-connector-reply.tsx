import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { matchesConnectorFilter } from "./bot-connector-filter.js";
import { COMPACT_VIEWPORT_QUERY } from "@/components/ui/hooks/use-compact-viewport";
import { Textarea } from "@/components/ui/textarea";
import type { ConnectorSetup } from "./bot-connector-access.js";
import type {
  connectorContract,
  ReplyView,
  ReplyCommand,
} from "./bot-connector-contract.js";

const hit =
  "min-h-7 max-sm:min-h-11 h-auto whitespace-normal max-w-full py-1 pointer-coarse:min-h-11 pointer-coarse:h-auto [overflow-wrap:anywhere]";

const titles = {
  draft: "Private draft",
  approved: "Reply approved",
  sending: "Sending reply",
  uncertain: "Delivery unconfirmed",
  delivered: "Delivered once",
  "known-failure": "Delivery failed",
  cancelled: "Cancelled before delivery",
};

const holds = {
  private: "Replies stay private for this connector.",
  unavailable: "The connector is unavailable. Check its status.",
  "access-changed":
    "Access or the destination changed. Review access before sending.",
  expired: "The review expired. Check the current grant.",
  stopped: "Further sends are blocked.",
};

export function ConnectorSetupReview({
  setup,
  manage,
  openAccess,
}: {
  setup: ConnectorSetup;
  manage: (
    action: "enable" | "pause" | "disconnect",
    reviewId: string,
  ) => Promise<void>;
  openAccess: () => void;
}) {
  const [sample, setSample] = useState<{
    reviewId: string;
    actor: string;
    kind: string;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const { status, reviewId, next } = setup;
  const disconnectButton = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    if (confirm) title.current?.focus();
    else if (returnFocus.current) {
      disconnectButton.current?.focus();
      returnFocus.current = false;
    }
  }, [confirm]);

  async function act(action: "enable" | "pause" | "disconnect") {
    setBusy(true);
    setFailed(false);

    try {
      await manage(action, reviewId);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  return (
    <section className="space-y-2 text-sm [overflow-wrap:anywhere]">
      <h3>
        {setup.organization} · {setup.account} ·{" "}
        {status === "reauthorize" ? "Needs reauthorization" : status}
      </h3>
      <p>
        {setup.project} · {setup.action} · {setup.output}
      </p>
      <p>Scopes · {setup.scopes.join(", ")}</p>
      <p>
        Accept {setup.filters.join(", ")} from {setup.actors.join(", ")}
      </p>
      <p>
        {setup.expiresAt === null
          ? "No scheduled expiry"
          : "Expires " + new Date(setup.expiresAt).toLocaleString()}
      </p>
      {setup.gapSince !== null && (
        <p>
          No events imported since {new Date(setup.gapSince).toLocaleString()}.
          Reconnecting skips this gap.
        </p>
      )}
      <Button
        className={hit}
        variant="outline"
        onClick={() =>
          setSample({
            reviewId,
            actor: setup.actors[0] ?? "",
            kind: setup.filters[0] ?? "",
          })
        }
      >
        Try local example
      </Button>
      {sample?.reviewId === reviewId && (
        <fieldset className="space-y-2">
          <legend>Local sample</legend>
          <label>
            Sample actor
            <Input
              value={sample.actor}
              onChange={(event) =>
                setSample({ ...sample, actor: event.target.value })
              }
            />
          </label>
          <label>
            Sample event
            <Input
              value={sample.kind}
              onChange={(event) =>
                setSample({ ...sample, kind: event.target.value })
              }
            />
          </label>
          <p>
            {matchesConnectorFilter(
              setup.actors,
              setup.filters,
              sample.actor,
              sample.kind,
            )
              ? "Matches the filters"
              : "Outside the filters"}{" "}
            · No work started.
          </p>
        </fieldset>
      )}
      {next === "Unsupported" ? (
        <p>Unsupported connector</p>
      ) : next ? (
        <Button className={hit} onClick={openAccess}>
          {next}
        </Button>
      ) : status === "paused" ? (
        <Button
          disabled={busy}
          className={hit}
          onClick={() => void act("enable")}
        >
          Enable {setup.action}
        </Button>
      ) : status === "ready" ? (
        <Button
          variant="outline"
          className={hit}
          disabled={busy}
          onClick={() => void act("pause")}
        >
          Pause {setup.action}
        </Button>
      ) : null}
      {status !== "disconnected" &&
        (confirm === reviewId ? (
          <div
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setConfirm(null);
              }
            }}
          >
            <h4 tabIndex={-1} ref={title}>
              Disconnect {setup.account} in {setup.project}?
            </h4>
            <p>
              Disconnecting revokes the listed permissions and unsent approvals
              for this assignment. Delivery records are retained.
            </p>
            <Button
              className={hit}
              disabled={busy}
              variant="destructive"
              onClick={() => void act("disconnect")}
            >
              Disconnect {setup.account}
            </Button>
            <Button
              variant="ghost"
              className={hit}
              onClick={() => setConfirm(null)}
            >
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            className={hit}
            variant="ghost"
            ref={disconnectButton}
            onClick={() => {
              returnFocus.current = true;
              setConfirm(reviewId);
            }}
          >
            Review disconnection
          </Button>
        ))}
      {failed && (
        <p role="status">Connection change unconfirmed. Refresh access.</p>
      )}
    </section>
  );
}

export function ConnectorReply({ replyId }: { replyId: string }) {
  const rpc = useRpc<typeof connectorContract>();

  return (
    <ReplyDetail
      key={replyId}
      replyId={replyId}
      read={() => rpc.call("bot_reply_read", { replyId })}
      change={(command) => rpc.call("bot_reply_change", command)}
    />
  );
}

type ReviewKey = { digest: string; version: number };

let movingReview: { entry: unknown; review: ReviewKey } | undefined;

type ReplyProps = {
  replyId: string;
  read: () => Promise<ReplyView>;
  change: (command: ReplyCommand) => Promise<ReplyView>;
};

export function ReplyDetail({ replyId, read, change }: ReplyProps) {
  const [view, setView] = useState<ReplyView | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [panel, setPanel] = useState<"detail" | ReviewKey | "hold">("detail");
  const [failed, setFailed] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const errorId = useId();
  const currentReview = useRef<ReviewKey | null>(null);

  const reviewing =
    typeof panel === "object" &&
    view?.version === panel.version &&
    view.review?.digest === panel.digest &&
    view.delivery.phase === "draft";

  useLayoutEffect(() => {
    currentReview.current = reviewing && !failed && !pending ? panel : null;
  }, [reviewing, failed, pending, panel]);

  useLayoutEffect(() => {
    if (!window.matchMedia) return;
    const viewport = window.matchMedia(COMPACT_VIEWPORT_QUERY);
    const compact = viewport.matches;
    const entry = window.history.state;
    const moved = movingReview;
    movingReview = undefined;

    if (moved && moved.entry === entry) setPanel(moved.review);

    return () => {
      const review = currentReview.current;

      if (
        !review ||
        viewport.matches === compact ||
        window.history.state !== entry
      )
        return;

      const transfer = { entry, review };
      movingReview = transfer;
      queueMicrotask(() => {
        if (movingReview === transfer) movingReview = undefined;
      });
    };
  }, [replyId]);

  useEffect(() => {
    let active = true;
    read().then(
      (result) => {
        if (active) setView(result);
      },
      () => {
        if (active) setFailed(true);
      },
    );

    return () => {
      active = false;
    };
  }, [replyId, read]);
  useEffect(() => {
    if (reviewing) heading.current?.focus();
  }, [reviewing]);

  function cancel() {
    setPanel("detail");
    reviewButton.current?.focus();
  }

  async function run(command?: ReplyCommand) {
    setPending(true);

    try {
      const updated = await (command ? change(command) : read());

      if (updated.replyId !== replyId) throw new Error("Reply changed.");
      setView(updated);

      if (command?.action === "save") setEdit(null);
      setFailed(false);
      setPanel("detail");
    } catch {
      setFailed(true);
      setPanel("detail");
    } finally {
      setPending(false);
    }
  }

  if (failed)
    return (
      <div>
        <p role="status">
          Status unavailable. Check the original receipt before continuing.
        </p>
        <Button className={hit} disabled={pending} onClick={() => void run()}>
          Refresh receipt
        </Button>
      </div>
    );

  if (!view || view.replyId !== replyId)
    return <p role="status">Checking reply…</p>;
  const { delivery, review, source, route, version } = view;
  const { phase } = delivery;
  const at = { replyId, version };
  const attempt = "attempt" in delivery ? delivery.attempt : null;

  const approved =
    delivery.phase === "approved" ? delivery.intent : attempt?.intent;

  const target = approved?.destination ?? review?.destination;
  const uncertain = phase === "uncertain";
  const active = phase === "sending" || uncertain;
  const stopped = "stopRequested" in delivery && delivery.stopRequested;
  const terminal = phase === "delivered" || phase === "cancelled";
  const body = edit ?? view.body;
  const dirty = body !== view.body;

  const label = reviewing
    ? "Approve this exact reply?"
    : panel === "hold"
      ? "Delivery still on hold"
      : titles[phase];

  return (
    <section
      className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]"
      onKeyDown={(e) => {
        if (e.key === "Escape" && reviewing) {
          e.stopPropagation();
          cancel();
        }
      }}
    >
      <h2 tabIndex={-1} ref={heading} className="font-semibold">
        {label}
      </h2>
      <p>
        {route.projectId} · {source.connector} · {source.actorId} ·{" "}
        {source.conversation}
      </p>
      <div className="flex flex-wrap gap-4">
        <div className="min-w-0 flex-[2_1_18rem] space-y-2">
          {target && (
            <>
              <p>
                {target.organizationId} · {target.workspaceId} ·{" "}
                {target.accountId} · As {target.sender}
              </p>
              <p>
                {target.visibility === "direct" ? "Direct message" : "Channel"}{" "}
                · {target.recipient} · Thread {target.thread}
              </p>
              <p>
                Visible to {target.audience} · One text message · No attachments
              </p>
            </>
          )}
          {(approved || reviewing) && (
            <blockquote className="whitespace-pre-wrap rounded-md border p-3">
              {approved?.body ?? view.body}
            </blockquote>
          )}
          {approved && (
            <p>
              Approved by {approved.approvedBy} · Revision {approved.revision}
            </p>
          )}
          {attempt && (
            <p>
              Attempt {attempt.key.number} ·{" "}
              {new Date(attempt.startedAt).toLocaleString()}
            </p>
          )}
          {delivery.phase === "delivered" && (
            <p>Confirmed {new Date(delivery.confirmedAt).toLocaleString()}</p>
          )}
          {(terminal || stopped) &&
            (!approved || approved.body !== view.body) && (
              <p className="whitespace-pre-wrap">Private draft · {view.body}</p>
            )}
          {!terminal && !reviewing && !stopped && (
            <label className="block">
              Private draft
              <Textarea
                ref={editor}
                value={body}
                disabled={pending}
                maxLength={65536}
                aria-invalid={invalid}
                aria-describedby={invalid ? errorId : undefined}
                onChange={(event) => {
                  setEdit(event.target.value);
                  setInvalid(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") event.stopPropagation();
                }}
              />
            </label>
          )}
          {invalid && <p id={errorId}>Enter a message before saving.</p>}
        </div>
        <div className="min-w-0 flex-[1_1_14rem] space-y-2">
          <p role="status">
            {pending
              ? "Checking status…"
              : uncertain
                ? "The message may already be visible. Editing or reconnecting cannot release this hold."
                : titles[phase]}
          </p>
          {view.hold && <p>{holds[view.hold]}</p>}
          {delivery.phase === "uncertain" && delivery.reason === "conflict" && (
            <p>The receipts disagree. Check the original delivery.</p>
          )}
          {stopped && active && (
            <p>Stop requested. Delivery may still complete.</p>
          )}
          {dirty && !terminal && !stopped && (
            <Button
              className={hit}
              disabled={pending}
              onClick={() => {
                if (!body.trim()) {
                  setInvalid(true);
                  editor.current?.focus();

                  return;
                }

                void run({ ...at, action: "save", body });
              }}
            >
              Save privately
            </Button>
          )}
          {!dirty && phase === "draft" && review && (
            <>
              <Button
                className={hit}
                ref={reviewButton}
                disabled={pending}
                variant={reviewing ? "ghost" : "default"}
                onClick={() =>
                  reviewing
                    ? cancel()
                    : setPanel({ digest: review.digest, version })
                }
              >
                {reviewing ? "Keep draft" : "Review draft"}
              </Button>
              {reviewing && (
                <>
                  <p>Editing the text or destination requires a new review.</p>
                  <Button
                    className={hit}
                    disabled={pending}
                    onClick={() =>
                      void run({
                        ...at,
                        action: "approve",
                        digest: review.digest,
                      })
                    }
                  >
                    Approve for {review.destination.recipient}
                  </Button>
                </>
              )}
            </>
          )}
          {!dirty && view.maySend && review && (
            <Button
              className={hit}
              disabled={pending}
              onClick={() =>
                void run({ ...at, action: "send", digest: review.digest })
              }
            >
              {view.retry ? "Retry to " : "Send to "}
              {review.destination.recipient}
            </Button>
          )}
          {!dirty &&
            !stopped &&
            (phase === "approved" || phase === "known-failure") && (
              <Button
                className={hit}
                variant="outline"
                disabled={pending}
                onClick={() => void run({ ...at, action: "withdraw" })}
              >
                Withdraw approval
              </Button>
            )}
          {phase === "known-failure" &&
            delivery.retryAt &&
            view.retry &&
            !view.maySend && (
              <p>
                Retry after {new Date(delivery.retryAt).toLocaleString()}.
                Refresh the status first.
              </p>
            )}
          {uncertain && (
            <>
              <Button
                className={hit}
                variant={dirty ? "outline" : "default"}
                disabled={pending || view.hold === "unavailable"}
                onClick={() => void run({ ...at, action: "check" })}
              >
                Check receipt
              </Button>
              <Button
                className={hit}
                variant="outline"
                onClick={() => setPanel(panel === "hold" ? "detail" : "hold")}
              >
                {panel === "hold" ? "Review status" : "Leave on hold"}
              </Button>
            </>
          )}
          {!terminal && !stopped && !reviewing && !dirty && (
            <Button
              variant="ghost"
              className={hit}
              disabled={pending}
              onClick={() => void run({ ...at, action: "stop" })}
            >
              {active ? "Stop local work only" : "Cancel delivery"}
            </Button>
          )}
          {(phase === "sending" ||
            (view.retry && !view.maySend) ||
            view.hold === "unavailable" ||
            view.hold === "access-changed") && (
            <Button
              className={hit}
              variant="outline"
              disabled={pending}
              onClick={() => void run()}
            >
              Refresh status
            </Button>
          )}
          <details>
            <summary className="min-h-7 max-sm:min-h-11 pointer-coarse:min-h-11">
              Details for support
            </summary>
            <p>
              {phase} · {replyId} · {view.attempts} attempts
            </p>
            <a
              className="inline-flex min-h-7 max-sm:min-h-11 pointer-coarse:min-h-11 items-center underline"
              download="reply-diagnostics.json"
              href={
                "data:application/json;charset=utf-8," +
                encodeURIComponent(
                  JSON.stringify({
                    stage: phase,
                    correlationId: replyId,
                    attempts: view.attempts,
                  }),
                )
              }
            >
              Download redacted diagnostics
            </a>
          </details>
        </div>
      </div>
    </section>
  );
}
