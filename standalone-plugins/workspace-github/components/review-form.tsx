import { useRef, useState } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { Textarea } from "@omnyo/shared-ui/textarea";
import { errorText, type PullDetail } from "../data.js";
import type { githubRpcContract } from "../server.js";
import type { Anchor, Decision } from "../pull-review.js";

export type Draft =
  | { kind: "review" }
  | { kind: "line"; anchor: Anchor }
  | { kind: "reply"; id: number }
  | { kind: "draft" }
  | { kind: "reviewer" };

type Submission = { kind: "editing" } | { kind: "sending" } | { kind: "failed"; message: string };

export const control =
  "min-h-8 max-w-full rounded-md border border-border bg-background px-2 text-xs";

export function ReviewForm({
  pull,
  draft,
  login,
  close,
  sent,
  disabled,
}: {
  pull: PullDetail;
  draft: Draft;
  login: string;
  close: () => void;
  sent: () => void;
  disabled: boolean;
}) {
  const rpc = useRpc<typeof githubRpcContract>();
  const [state, setState] = useState<Submission>({ kind: "editing" });
  const [body, setBody] = useState("");
  const [choice, setChoice] = useState("COMMENT");
  const [reviewer, setReviewer] = useState("");
  const busy = useRef(false);
  const sending = state.kind === "sending";
  const canDecide = pull.state === "OPEN" && pull.author.toLowerCase() !== login.toLowerCase();
  const remove = pull.reviewRequests.some((r) => r.toLowerCase() === reviewer.trim().toLowerCase());
  const message = body.trim();

  function action(): Decision {
    switch (draft.kind) {
      case "draft":
        return { kind: "draft", draft: pull.state !== "DRAFT" };
      case "reviewer":
        return { kind: "reviewer", login: reviewer.trim(), remove };
      case "reply":
        return { kind: "reply", body: message, commentId: draft.id };
      case "line":
        return { kind: "COMMENT", body: message, anchor: draft.anchor };
      case "review":
        if (choice === "APPROVE")
          return message ? { kind: choice, body: message } : { kind: choice };

        if (choice === "REQUEST_CHANGES") return { kind: choice, body: message };

        return { kind: "COMMENT", body: message };
    }
  }

  const pending = action();

  const invalid =
    pending.kind === "reviewer"
      ? !/^[a-z\d][a-z\d-]{0,38}$/i.test(pending.login)
      : pending.kind !== "draft" && pending.kind !== "APPROVE" && !message;

  async function submit() {
    if (busy.current || disabled || invalid || !pull.headRefOid || !pull.baseRefOid) return;
    busy.current = true;
    setState({ kind: "sending" });

    try {
      await rpc.call("submitReview", {
        repo: pull.repo,
        number: pull.number,
        head: pull.headRefOid,
        base: pull.baseRefOid,
        login,
        action: pending,
      });
      sent();
    } catch (error) {
      setState({ kind: "failed", message: errorText(error) });
    } finally {
      busy.current = false;
    }
  }

  const label = {
    APPROVE: "Approve",
    COMMENT: "Post comment",
    REQUEST_CHANGES: "Request changes",
    reply: "Post reply",
    draft: pull.state === "DRAFT" ? "Mark ready for review" : "Convert to draft",
    reviewer: remove ? "Remove reviewer" : "Request review",
  }[pending.kind];

  return (
    <form
      className="space-y-2 border-b border-border bg-surface-recessed p-3"
      aria-label="Submit GitHub review"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="break-all text-xs">
        GitHub · @{login} · {pull.repo}#{pull.number} · {pull.headRefOid?.slice(0, 8)}
        {draft.kind === "line" &&
          " · " + draft.anchor.path + " " + draft.anchor.side + " " + draft.anchor.line}
        {draft.kind === "reply" && " · Reply to #" + draft.id}
      </p>
      {draft.kind === "review" && (
        <select
          className={control}
          disabled={sending}
          value={choice}
          aria-label="Review decision"
          onChange={(event) => setChoice(event.target.value)}
        >
          <option value="COMMENT">Comment</option>
          {canDecide && (
            <>
              <option value="APPROVE">Approve</option>
              <option value="REQUEST_CHANGES">Request changes</option>
            </>
          )}
        </select>
      )}
      {draft.kind === "reviewer" ? (
        <div className="flex flex-wrap gap-2">
          <input
            aria-label="GitHub login"
            placeholder="GitHub login"
            value={reviewer}
            disabled={sending}
            onChange={(event) => setReviewer(event.target.value)}
            className={control}
          />
          {pull.reviewRequests.map((name) => (
            <Button
              type="button"
              size="sm"
              variant="outline"
              key={name}
              disabled={sending}
              onClick={() => setReviewer(name)}
            >
              {name}
            </Button>
          ))}
        </div>
      ) : (
        draft.kind !== "draft" && (
          <Textarea
            aria-label="Review message"
            disabled={sending}
            maxLength={16000}
            rows={3}
            value={body}
            placeholder={choice === "APPROVE" ? "Optional message" : "Write a comment"}
            onChange={(event) => setBody(event.target.value)}
          />
        )
      )}
      {state.kind === "failed" && (
        <p role="alert" className="text-xs text-destructive-text">
          {state.message} Check GitHub before retrying.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={sending || disabled || invalid}>
          {sending ? "Sending…" : label + " on GitHub"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={sending} onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
