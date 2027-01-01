import { Alert } from "@omnyo/shared-ui/alert";
import { Button } from "@omnyo/shared-ui/button";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import type { RequestStage } from "./decision-examples";
import type { DecisionProps } from "./workspace-decision";

const stages: Record<RequestStage, readonly [string, string, string?]> = {
  "request-loading": [
    "Loading request",
    "Waiting for the latest question.",
    "Load request",
  ],
  sending: [
    "Sending answer",
    "Your draft is safe while the receipt is pending.",
    "Check status",
  ],
  unsent: [
    "Answer not sent",
    "Connection lost before sending. Review your choice and try again.",
    "Review again",
  ],
  refused: [
    "Answer refused",
    "Permission could not be verified. Reload the request before deciding.",
    "Reload request",
  ],
  changed: [
    "Request changed",
    "The test selection changed. Review the new command before approving.",
    "Review changes",
  ],
  uncertain: [
    "Delivery unconfirmed",
    "Check whether the answer arrived before trying again.",
    "Check status",
  ],
  answered: ["Answered elsewhere", "Your local draft is still here.", "Got it"],
  interrupted: [
    "Request closed",
    "The run stopped. No action was taken.",
    "Got it",
  ],
  readonly: ["Read only", "Only the chat owner can answer this request."],
};

export function RequestStatus({
  chat,
  dispatch,
  sidebar,
  openTarget,
  focusReply,
}: DecisionProps) {
  const { request, stage, summary } = chat.flow!;
  const failure = request === "failure";
  const expired = stage === "interrupted" || stage === "answered";
  const pending = stage === "sending" || stage === "request-loading";
  const error = failure || stage === "unsent" || stage === "refused";

  const [title, detail, action] = stage
    ? stages[stage]
    : failure
      ? [
          "Retry unavailable",
          "BRANCH_REMOVED · " +
            (chat.queue?.length ?? 0) +
            " queued · 1 scheduled",
        ]
      : request === "blocked"
        ? ["Waiting on Image credits", "A related chat needs a decision."]
        : request === "unsupported"
          ? [
              "Plugin unavailable",
              "Open this request on a device with the translation plugin.",
            ]
          : request === "external"
            ? [
                "Sign-in required",
                "Calendar access is simulated. No account will open.",
              ]
            : request === "prose"
              ? ["Reply requested", summary]
              : ["Waiting on you", summary];

  const quiet = expired || request === "prose" || stage === "readonly";

  return (
    <Alert
      role="region"
      aria-label={title}
      data-flow-actions=""
      data-request-status={stage ?? request}
      variant={error ? "destructive" : quiet ? "default" : "warning"}
      className="op-request-status"
    >
      {sidebar}
      <div className="op-status-copy">
        <strong>
          <StatusDot
            tone={
              error
                ? "error"
                : pending
                  ? "active"
                  : quiet
                    ? "neutral"
                    : "warning"
            }
            spin={pending}
          />
          {title}
        </strong>
        <span>{detail}</span>
      </div>
      {action && (
        <Button size="sm" onClick={() => dispatch("refresh")}>
          {action}
        </Button>
      )}
      {!stage && (
        <>
          {request === "prose" && (
            <div className="op-status-buttons">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => dispatch("dismiss")}
              >
                Dismiss
              </Button>
              <Button size="sm" onClick={focusReply}>
                Reply
              </Button>
            </div>
          )}
          {request === "manual" && (
            <div className="op-status-buttons">
              <Button
                variant="outline"
                size="sm"
                onClick={() => dispatch("keep-waiting")}
              >
                Keep waiting
              </Button>
              <Button
                size="sm"
                onClick={() =>
                  dispatch({ send: "It happened.", quickReply: true })
                }
              >
                It happened
              </Button>
            </div>
          )}
          {request === "blocked" && (
            <Button size="sm" onClick={openTarget}>
              Open Image credits
            </Button>
          )}
          {request === "external" && (
            <Button
              size="sm"
              onClick={() =>
                dispatch({
                  send: "Simulated sign-in complete.",
                  quickReply: true,
                })
              }
            >
              Simulate sign-in
            </Button>
          )}
          {(request === "unsupported" || failure) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => dispatch("dismiss")}
            >
              Dismiss
            </Button>
          )}
        </>
      )}
    </Alert>
  );
}
