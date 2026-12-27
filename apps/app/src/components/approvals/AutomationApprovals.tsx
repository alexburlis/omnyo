import { useState } from "react";
import { useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import type { Approval } from "omnyo-plugin-automations/script-approval-schema";
import { PromptStackCard } from "@/components/promptbox/banner/PromptStackCard";
import { Button } from "@omnyo/shared-ui/button";
import { createJsonLocalStorage } from "@/lib/browser-storage";
import {
  INBOX_SIDEBAR_SCOPE,
  sidebarSpaceRoute,
} from "@/components/sidebar/sidebarScope";
import { getThreadRoutePath } from "@/lib/route-paths";
import { RouteAnchor } from "@/components/ui/app-route-anchor";
import {
  useAutomationApprovals,
  useScriptDecision,
  useScriptDetail,
} from "./useAutomationApprovals";

const laterAtom = atomWithStorage<string[]>(
  "omnyo.approvals.later",
  [],
  createJsonLocalStorage(
    (value): value is string[] =>
      Array.isArray(value) && value.every((id) => typeof id === "string"),
  ),
  { getOnInit: true },
);

type Props = { surface: "chat"; threadId: string } | { surface: "inbox" };

export function usePendingApprovalCount() {
  const { requests } = useAutomationApprovals();

  return requests.filter((request) => request.state === "pending").length;
}

function resultText(request: Approval) {
  switch (request.state) {
    case "pending":
      return "Needs approval";
    case "declined":
      return "Declined";
    case "revoked":
      return "Access revoked";
    case "changed":
      return "Changed · New approval required";
    case "approved":
      switch (request.runStatus) {
        case "succeeded":
          return "First run succeeded";
        case "running":
          return "First run in progress";
        case "failed":
          return "First run failed";
        case "skipped":
          return "First run skipped";
        case "recovered":
          return "First run interrupted";
        default:
          return "Approved · First run unverified";
      }
  }
}

function ScriptDetails({ request }: { request: Approval }) {
  const [open, setOpen] = useState(false);
  const query = useScriptDetail(request, open);

  return (
    <details
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="my-1 min-w-0 text-xs"
    >
      <summary className="cursor-pointer py-1 text-muted-foreground">
        Review script and access
      </summary>
      {open &&
        (query.isError ? (
          <p role="alert">Couldn’t load the script. Reopen to retry.</p>
        ) : query.data ? (
          <div className="space-y-1 py-1">
            <p>
              {query.data.interpreter} · {query.data.workingDirectory} ·{" "}
              {query.data.timeoutMs / 1000}s limit
            </p>
            <p>
              {request.cron} · {request.timezone}
            </p>
            {query.data.envKeys.length > 0 && (
              <p>Variables · {query.data.envKeys.join(", ")}</p>
            )}
            <pre className="max-h-44 overflow-auto rounded-md bg-muted p-2 whitespace-pre-wrap">
              {query.data.script}
            </pre>
            <p>
              Failed scheduled runs may retry. Changes to the saved script,
              schedule, variables or machine require a new approval.
            </p>
          </div>
        ) : (
          <p role="status">Loading script…</p>
        ))}
    </details>
  );
}

function ApprovalCard({
  request,
  onLater,
  onDecide,
}: {
  request: Approval;
  onLater?: () => void;
  onDecide: () => void;
}) {
  const decision = useScriptDecision(request);
  const pending = request.state === "pending";
  const approved = request.state === "approved";
  const disabled = decision.isPending || !request.review;

  const link =
    "/plugins/automations/automations/" +
    encodeURIComponent(request.projectId) +
    "/" +
    encodeURIComponent(request.automationId);

  const decide = (action: "approve" | "decline" | "revoke") => {
    onDecide();
    decision.mutate(action);
  };

  return (
    <PromptStackCard
      tone={pending ? "warning" : "neutral"}
      className="min-w-0 p-3 text-sm [overflow-wrap:anywhere]"
    >
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
        <span
          role="status"
          className={pending ? "font-medium text-status-needs-you" : undefined}
        >
          {resultText(request)}
        </span>
        {request.confirmOnDesktop && request.review && (
          <span className="font-mono" aria-label="Confirmation code">
            {request.review.slice(0, 8)}
          </span>
        )}
      </div>
      <h3 className="my-1 font-semibold">
        <bdi>{request.name}</bdi> · <bdi>{request.hostName}</bdi>
      </h3>
      {pending && (
        <p>
          Run this script now, then on schedule. {request.scheduleLabel} (
          {request.timezone})
        </p>
      )}
      {approved && request.nextRunAt !== null && (
        <p>Next run · {new Date(request.nextRunAt).toLocaleString()}</p>
      )}
      {!onLater && (
        <RouteAnchor
          href={getThreadRoutePath({
            projectId: request.projectId,
            threadId: request.threadId,
          })}
          className="text-xs underline"
        >
          Open chat
        </RouteAnchor>
      )}
      {request.unavailable && <p role="status">{request.unavailable}</p>}
      {pending && <ScriptDetails request={request} />}
      {decision.isError && (
        <p role="alert">
          Couldn’t confirm the change. Check the latest status before trying
          again.
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {pending ? (
          <>
            <Button
              type="button"
              className="mr-auto"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => decide("decline")}
            >
              Decline
            </Button>
            {onLater && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={decision.isPending}
                onClick={onLater}
              >
                Later
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              disabled={disabled || !!request.unavailable}
              onClick={() => decide("approve")}
            >
              Allow &amp; start
            </Button>
          </>
        ) : (
          <>
            <RouteAnchor href={link} className="mr-auto text-xs underline">
              View automation
            </RouteAnchor>
            {approved && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => decide("revoke")}
              >
                Revoke access
              </Button>
            )}
            {onLater && (
              <Button type="button" variant="ghost" size="sm" onClick={onLater}>
                Dismiss
              </Button>
            )}
          </>
        )}
      </div>
    </PromptStackCard>
  );
}

export function AutomationApprovals(props: Props) {
  const { requests, failed, retry } = useAutomationApprovals();
  const [lastDecision, setLastDecision] = useState<string>();
  const [later, setLater] = useAtom(laterAtom);

  if (failed)
    return props.surface === "inbox" ? (
      <div role="alert" className="p-3 text-sm">
        Couldn’t load approvals. Check your owner sign-in.{" "}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void retry()}
        >
          Retry
        </Button>
      </div>
    ) : null;
  const chat = props.surface === "chat";

  const scoped = chat
    ? requests.filter((r) => r.threadId === props.threadId)
    : requests;

  if (!scoped.length) return null;
  const visible = chat ? scoped.filter((r) => !later.includes(r.id)) : scoped;
  const pending = visible.filter((r) => r.state === "pending");

  const recent = visible.find(
    (r) => r.id === lastDecision && r.state !== "pending",
  );

  const history = visible.filter((r) => r.state !== "pending" && r !== recent);

  const deferred =
    chat && scoped.some((r) => r.state === "pending" && later.includes(r.id));

  if (!visible.length && !deferred) return null;

  const card = (request: Approval) => (
    <ApprovalCard
      key={request.id + request.state}
      request={request}
      onDecide={() => setLastDecision(request.id)}
      {...(chat
        ? { onLater: () => setLater((ids) => [...ids.slice(-99), request.id]) }
        : {})}
    />
  );

  return (
    <section
      aria-label="Automation approvals"
      className="max-h-[45dvh] min-w-0 shrink-0 space-y-2 overflow-y-auto p-2"
    >
      {!chat && (
        <h2 className="px-1 text-sm font-medium">
          Approvals{pending.length > 0 && " · " + pending.length}
        </h2>
      )}
      {pending.map(card)}
      {recent && card(recent)}
      {deferred && (
        <RouteAnchor
          href={sidebarSpaceRoute("inbox", {}, INBOX_SIDEBAR_SCOPE)}
          className="text-sm underline"
        >
          Review later in Inbox
        </RouteAnchor>
      )}
      {chat
        ? !pending.length &&
          !recent &&
          !deferred &&
          history.slice(0, 1).map(card)
        : history.length > 0 && (
            <details className="space-y-2">
              <summary className="cursor-pointer px-1 text-sm text-muted-foreground">
                Recent decisions · {history.length}
              </summary>
              {history.map(card)}
            </details>
          )}
    </section>
  );
}
