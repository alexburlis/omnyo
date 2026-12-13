import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

type Delivery =
  | { state: "draft" | "saved" }
  | {
      state: "blocked";
      reason:
        | "membership"
        | "thread"
        | "message"
        | "permission"
        | "unavailable"
        | "rate-limit";
    }
  | { state: "approved" | "sending" | "uncertain" }
  | { state: "known-failure"; retryAt: string | null }
  | { state: "delivered"; ts: string };

export type SlackReview = {
  replyId: string;
  revision: string;
  audienceRevision: string;
  project: string;
  workspace: string;
  teamId: string;
  sender: string;
  senderId: string;
  bot: string;
  botUserId: string;
  rootTs: string;
  channelId: string;
  audience:
    | { visibility: "dm" }
    | { visibility: "public" | "private"; name: string };
  text: string;
  delivery: Delivery;
};

export type SlackAction = {
  replyId: string;
  revision: string;
  audienceRevision: string;
  text: string;
  kind:
    | "edit"
    | "save"
    | "approve"
    | "check"
    | "hold"
    | "access"
    | "private-chat";
};

type Props = {
  review: SlackReview;
  onAction: (action: SlackAction) => void;
  busy: boolean;
  needsSave?: boolean;
  canOpenPrivateChat: boolean;
  selectedMessage?: Pick<SlackReview, "replyId" | "audienceRevision" | "text">;
};

const blocked = {
  membership: "Membership changed. Review access before sending.",
  thread:
    "The original Slack thread is unavailable. Check the thread before a new review.",
  message: "The request changed. Review the current Slack message.",
  permission: "Slack access changed. Reconnect and review access.",
  unavailable: "Slack is unavailable. Check the connection before sending.",
  "rate-limit": "Slack limited requests. Check access again later.",
};

const button =
  "h-auto min-h-7 min-w-0 max-w-full whitespace-normal py-1 [overflow-wrap:anywhere] pointer-coarse:h-auto pointer-coarse:min-h-11";

function status(delivery: Delivery, destination: string) {
  switch (delivery.state) {
    case "draft":
      return "Private draft";
    case "saved":
      return "Saved privately. Nothing was sent to Slack.";
    case "blocked":
      return blocked[delivery.reason];
    case "approved":
      return "Approved for " + destination + ". Awaiting delivery.";
    case "sending":
      return "Sending to " + destination + "…";
    case "known-failure":
      return delivery.retryAt
        ? "Slack rejected the reply. Review again after " +
            delivery.retryAt +
            "."
        : "Slack rejected the reply. Review access before retrying.";
    case "uncertain":
      return "Delivery unconfirmed. Keep this reply on hold until Slack confirms the outcome.";
    case "delivered":
      return "Delivered to " + destination + ". Slack receipt " + delivery.ts;
  }
}

export function SlackReplyReview(props: Props) {
  const { review: r } = props;

  return (
    <Reply
      key={JSON.stringify([
        r.replyId,
        r.audience,
        r.audienceRevision,
        r.teamId,
        r.senderId,
        r.botUserId,
        r.channelId,
        r.rootTs,
        r.delivery.state === "saved" ? "draft" : r.delivery.state,
      ])}
      {...props}
    />
  );
}

function Reply({
  review,
  busy,
  needsSave,
  onAction,
  canOpenPrivateChat,
  selectedMessage,
}: Props) {
  const [decision, setDecision] = useState<Pick<
    SlackReview,
    "text" | "revision"
  > | null>(null);

  const [invalid, setInvalid] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const errorId = useId();
  const { delivery, audience } = review;

  const destination =
    audience.visibility === "dm" ? review.sender : audience.name;

  const label =
    audience.visibility === "dm"
      ? "Direct message to " + review.sender
      : (audience.visibility === "public"
          ? "Public channel "
          : "Private channel ") + destination;

  const editable =
    delivery.state === "draft" ||
    delivery.state === "saved" ||
    delivery.state === "blocked";

  const reviewing =
    editable &&
    delivery.state !== "blocked" &&
    decision?.revision === review.revision &&
    decision.text === review.text;

  const previous = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    if (previous.current === null || reviewing) title.current?.focus();
    else if (previous.current) trigger.current?.focus();
    previous.current = reviewing;
  }, [reviewing]);

  function act(kind: SlackAction["kind"], text = review.text) {
    if (busy) return;
    onAction({
      kind,
      replyId: review.replyId,
      revision: review.revision,
      audienceRevision: review.audienceRevision,
      text,
    });
  }

  function startReview() {
    if (
      !review.text.trim() ||
      review.text.length > 4000 ||
      review.text.includes("\u0000")
    ) {
      setInvalid(true);
      field.current?.focus();

      return;
    }

    setDecision({ revision: review.revision, text: review.text });
  }

  return (
    <section
      className="@container min-w-0 text-sm text-foreground [overflow-wrap:anywhere]"
      aria-label={"Slack reply · " + label}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          (!reviewing && event.target !== field.current)
        )
          return;
        event.stopPropagation();

        if (reviewing) setDecision(null);
      }}
    >
      <h3 ref={title} tabIndex={-1} className="font-semibold">
        {reviewing
          ? "Approve for " +
            destination +
            (audience.visibility === "dm" ? " only?" : "?")
          : label}
      </h3>
      <div className="grid min-w-0 gap-4 py-2 @2xl:grid-cols-[minmax(0,1fr)_minmax(12rem,18rem)]">
        <div className="min-w-0 space-y-2">
          <p>
            {review.project} · Slack · {review.workspace} ({review.teamId})
          </p>
          <p>
            From {review.sender} ({review.senderId}) · Reply as {review.bot} (
            {review.botUserId})
          </p>
          <p>
            {label} ({review.channelId}) · Original thread {review.rootTs}
          </p>
          {editable && !reviewing ? (
            <label className="block">
              Private draft for {destination}
              <Textarea
                ref={field}
                disabled={busy}
                value={review.text}
                maxLength={4000}
                aria-invalid={invalid}
                aria-describedby={invalid ? errorId : undefined}
                onChange={(event) => {
                  setInvalid(false);
                  act("edit", event.currentTarget.value);
                }}
              />
              {invalid && (
                <span id={errorId} role="alert">
                  Enter a reply of 1 to 4,000 characters.
                </span>
              )}
            </label>
          ) : (
            <p className="whitespace-pre-wrap">{review.text}</p>
          )}
          {editable &&
            !reviewing &&
            canOpenPrivateChat &&
            selectedMessage?.replyId === review.replyId &&
            selectedMessage.audienceRevision === review.audienceRevision && (
              <Button
                type="button"
                className={button}
                variant="outline"
                disabled={busy}
                onClick={() => act("edit", selectedMessage.text)}
              >
                Use selected message in draft for {destination}
              </Button>
            )}
          {canOpenPrivateChat && (
            <Button
              type="button"
              className={button}
              variant="link"
              disabled={busy}
              onClick={() => act("private-chat")}
            >
              Open private conversation
            </Button>
          )}
        </div>
        <div className="flex min-w-0 flex-col items-start gap-2">
          {needsSave && <p>Save your changes privately before reviewing.</p>}
          <p role="status">
            {reviewing
              ? label + " · You will choose when to send this exact text."
              : status(delivery, destination)}
          </p>
          {reviewing ? (
            <>
              <Button
                type="button"
                className={button}
                disabled={busy}
                onClick={() => act("approve")}
              >
                Approve for {destination}
              </Button>
              <Button
                type="button"
                className={button}
                variant="outline"
                disabled={busy}
                onClick={() => setDecision(null)}
              >
                Cancel
              </Button>
            </>
          ) : (
            (delivery.state === "draft" || delivery.state === "saved") && (
              <Button
                type="button"
                ref={trigger}
                className={button}
                disabled={busy || needsSave}
                onClick={startReview}
              >
                Review reply to {destination}
              </Button>
            )
          )}
          {editable && (
            <Button
              type="button"
              className={button}
              variant="outline"
              disabled={busy}
              onClick={() => {
                if (
                  !review.text.trim() ||
                  review.text.length > 4000 ||
                  review.text.includes("\0")
                ) {
                  setInvalid(true);
                  field.current?.focus();

                  return;
                }

                act("save");
              }}
            >
              Save privately
            </Button>
          )}
          {(delivery.state === "blocked" ||
            delivery.state === "known-failure") && (
            <Button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => act("access")}
            >
              Review access
            </Button>
          )}
          {delivery.state === "uncertain" && (
            <>
              <Button
                type="button"
                className={button}
                disabled={busy}
                onClick={() => act("check")}
              >
                Check receipt
              </Button>
              <Button
                type="button"
                className={button}
                variant="outline"
                disabled={busy}
                onClick={() => act("hold")}
              >
                Leave on hold
              </Button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
