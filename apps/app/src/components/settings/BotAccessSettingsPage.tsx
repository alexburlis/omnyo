import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  BotAccessCommand,
  BotAccessEntry,
  BotAccessState,
} from "@omnyo/sdk/browser";
import { Button } from "@omnyo/shared-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import { Notice } from "@omnyo/shared-ui/notice";
import { StatusList, StatusRow } from "@omnyo/shared-ui/status-row";
import { DecisionMinimizedBar } from "@/components/thread/decision-view/DecisionMinimizedBar";
import { DecisionPanes } from "@/components/thread/decision-view/DecisionPanes";
import { SettingsSection } from "@/components/ui/settings-section";
import { useElementWidth } from "@/hooks/useElementWidth";
import { getNativeShell } from "@/lib/native-shell";
import {
  accessErrorMessage,
  deviceLabel,
  useBotAccess,
} from "./use-bot-access";

type Tier = BotAccessEntry["tier"];

interface AccessControls {
  state: BotAccessState;
  busy: boolean;
  send: (command: BotAccessCommand) => void;
}

const reviewScope =
  "Review only. Ask bots, pause or resume them, investigate results and approve individual reports for Work. This device can’t edit profiles, connections, permissions or devices.";

const adminScope =
  "Review bot work, manage profiles and connections, set permissions and confirm other devices.";

const statusCopy: Record<BotAccessState["status"], string> = {
  idle: "",
  pending: "Waiting for confirmation.",
  confirmed: "Device confirmed.",
  cancelled: "Request cancelled.",
  declined: "Request declined.",
  expired: "Confirmation expired. Request access again to continue.",
  revoked: "Bot access revoked.",
};

const actionCopy: Partial<Record<BotAccessCommand["action"], string>> = {
  confirm: "Device allowed.",
  decline: "Device declined.",
  revoke: "Device access revoked.",
  logout: "Bot access ended on this device.",
};

function expiry(at: number) {
  return new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  });
}

function Identity({ state }: { state: BotAccessState }) {
  return (
    <p className="text-sm text-subtle-foreground">
      <bdi>{state.account}</bdi> · <bdi>{state.installation}</bdi>
    </p>
  );
}

function RequestAccess({
  state,
  busy,
  send,
  required,
}: AccessControls & { required?: Tier }) {
  const button = useRef<HTMLButtonElement>(null);
  const pending = state.status === "pending" ? state.current : null;
  const adminRoute = getNativeShell() ? null : state.adminRoute;
  const tier = pending?.tier ?? required ?? (adminRoute ? "admin" : "review");
  const isAdmin = tier === "admin";
  const device = pending?.device ?? deviceLabel();

  useEffect(() => {
    if (busy) return;

    if (
      state.status === "expired" ||
      state.status === "revoked" ||
      state.status === "declined" ||
      state.status === "cancelled"
    )
      button.current?.focus();
  }, [busy, state.status]);

  return (
    <SettingsSection
      title={isAdmin ? "Administrator access" : "Review bot work"}
    >
      <div className="space-y-3">
        <p className="font-medium">
          <bdi>{device}</bdi>
        </p>
        <Identity state={state} />
        <p>{isAdmin ? adminScope : reviewScope}</p>
        {pending ? (
          <>
            <p>
              {isAdmin
                ? "Match this code in the Omnyo desktop dialog."
                : "On a trusted administrator device, open Settings → Bot access and match this code."}
            </p>
            <p>
              <code className="select-all font-semibold">
                {pending.id.slice(0, 8)}
              </code>{" "}
              · Request expires {expiry(pending.expiresAt)}
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => send({ action: "cancel" })}
            >
              Cancel request
            </Button>
          </>
        ) : isAdmin && !adminRoute ? (
          <Notice tone="warning">
            Open Omnyo on the owner’s desktop or sign in as the owner in a
            browser to manage bots.
          </Notice>
        ) : (
          <>
            <p className="text-subtle-foreground">
              {isAdmin && adminRoute === "relay"
                ? "Your owner sign-in can confirm this device now."
                : isAdmin
                  ? "Confirm in the desktop dialog within five minutes."
                  : "An administrator must confirm this request within five minutes."}{" "}
              Access lasts up to seven days. Each action needs a separate
              decision.
            </p>
            <Button
              type="button"
              ref={button}
              disabled={busy}
              onClick={() => send({ action: "request", tier, device })}
            >
              {state.status !== "idle"
                ? "Request again"
                : isAdmin && adminRoute === "relay"
                  ? "Confirm administrator access"
                  : "Request access"}
            </Button>
          </>
        )}
      </div>
    </SettingsSection>
  );
}

function ReviewRequest({
  request,
  state,
  busy,
  send,
}: AccessControls & { request: BotAccessEntry }) {
  const { ref, width } = useElementWidth();

  const [minimized, setMinimized] = useState(
    state.requests[0]?.id !== request.id,
  );

  const region = useRef<HTMLDivElement>(null);
  const code = request.id.slice(0, 8);
  const layout = width >= 640 ? "columns" : "stacked";
  const label = "Device request " + code;

  function switchView(next: boolean) {
    setMinimized(next);
    region.current?.focus();
  }

  return (
    <div
      ref={region}
      tabIndex={-1}
      role="region"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !minimized) {
          event.preventDefault();
          switchView(true);
        }
      }}
    >
      {minimized ? (
        <DecisionMinimizedBar
          threadId={request.id}
          label={label}
          prompt={request.device}
          providerName="Device"
          askedAt={request.expiresAt - 5 * 60_000}
          actionLabel="Review"
          onAnswer={() => switchView(false)}
        />
      ) : (
        <div
          ref={ref}
          data-decision-view={request.id}
          data-decision-kind="bot-access"
          data-decision-layout={layout}
          className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-background"
        >
          <div className="flex h-10 items-center justify-between border-b border-border-hairline px-4">
            <h2 className="text-xs font-semibold">Device approval</h2>
            <Button
              type="button"
              variant="ghost"
              onClick={() => switchView(true)}
            >
              Minimize
            </Button>
          </div>
          <DecisionPanes
            layout={layout}
            contextPane={
              <div
                className={
                  layout === "columns" ? "space-y-3 p-4" : "mb-3 space-y-3"
                }
              >
                <h3 className="text-base font-semibold">
                  Allow <bdi>{request.device}</bdi> to review bot work?
                </h3>
                <Identity state={state} />
                <p>{reviewScope}</p>
                <p className="text-subtle-foreground">
                  Request expires {expiry(request.expiresAt)}. Access lasts up
                  to seven days.
                </p>
              </div>
            }
            controls={
              <p>
                Check that{" "}
                <code className="select-all font-semibold">{code}</code> matches
                the code on the requesting device.
              </p>
            }
            footer={
              <div className="flex flex-wrap justify-end gap-2 border-t border-border-hairline p-3">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => send({ action: "decline", id: request.id })}
                >
                  Decline
                </Button>
                <Button
                  type="button"
                  className="h-auto min-h-7 max-w-full whitespace-normal py-1 pointer-coarse:h-auto"
                  disabled={busy}
                  onClick={() => send({ action: "confirm", id: request.id })}
                >
                  Allow <bdi>{request.device}</bdi>
                </Button>
              </div>
            }
          />
        </div>
      )}
    </div>
  );
}

function TrustedDevices({ state, busy, send }: AccessControls) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const sessions =
    state.current?.tier === "admin"
      ? state.sessions
      : state.current
        ? [state.current]
        : [];

  const selected = sessions.find((item) => item.id === selectedId);

  return (
    <SettingsSection title="Trusted devices" bodyClassName="p-0">
      <StatusList variant="plain">
        {sessions.map((item) => (
          <StatusRow
            key={item.id}
            tone="neutral"
            className="@max-[26rem]/settings:grid @max-[26rem]/settings:grid-cols-[auto_minmax(0,1fr)] @max-[26rem]/settings:[&>*:last-child]:col-start-2"
            title={<bdi>{item.device}</bdi>}
            status={item.id === state.current?.id ? "This device" : undefined}
            detail={
              <>
                {item.tier === "admin" ? "Administrator" : "Review only"} ·{" "}
                {item.id.slice(0, 8)} · Expires {expiry(item.expiresAt)}
              </>
            }
            actions={
              <Button
                type="button"
                variant="soft"
                disabled={busy}
                onClick={() => setSelectedId(item.id)}
                aria-label={
                  "Revoke access for " + item.device + " " + item.id.slice(0, 8)
                }
              >
                Revoke access
              </Button>
            }
          />
        ))}
      </StatusList>
      <ConfirmDeleteDialog
        open={selected !== undefined}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null);
        }}
      >
        {selected ? (
          <ConfirmDeleteDialogContent
            title={`Revoke bot access for ${selected.device}?`}
            description={`${selected.id.slice(0, 8)} · ${state.account} · ${state.installation}. This stops new decisions and cancels unused approvals. Work already started continues. Chat stays available.`}
            confirmLabel="Revoke access"
            pending={busy}
            onConfirm={() =>
              send(
                selected.id === state.current?.id
                  ? { action: "logout" }
                  : { action: "revoke", id: selected.id },
              )
            }
          />
        ) : null}
      </ConfirmDeleteDialog>
    </SettingsSection>
  );
}

export function BotAccessSettingsPage() {
  return <BotAccessGate />;
}

export function BotAccessGate({
  required,
  children,
}: {
  required?: Tier;
  children?: ReactNode;
}) {
  const { status, command } = useBotAccess();
  const [dismissedExpiry, setDismissedExpiry] = useState<string | null>(null);

  if (status.isError || command.isError)
    return (
      <Notice
        tone="error"
        role="alert"
        actions={
          <Button
            type="button"
            variant="soft"
            disabled={status.isFetching}
            onClick={() => {
              void status.refetch().then(() => command.reset());
            }}
          >
            Check again
          </Button>
        }
      >
        {accessErrorMessage(command.error ?? status.error)}
      </Notice>
    );

  if (!status.data) return <p role="status">Checking bot access…</p>;
  const state = status.data;
  const session = state.status === "confirmed" ? state.current : null;
  const admin = session?.tier === "admin";
  const controls = { state, busy: command.isPending, send: command.mutate };

  const outcome =
    command.isSuccess &&
    command.data.current?.id === state.current?.id &&
    command.data.status === state.status
      ? (actionCopy[command.variables.action] ?? statusCopy[state.status])
      : statusCopy[state.status];

  return (
    <div
      key={JSON.stringify([state.installation, state.account])}
      className="space-y-5 text-sm [overflow-wrap:anywhere]"
    >
      <div role="status" className="empty:hidden">
        {state.status === "expired" && state.current ? (
          dismissedExpiry === state.current.id ? null : (
            <Notice
              tone="warning"
              actions={
                <Button
                  type="button"
                  size="xs"
                  variant="soft"
                  onClick={() => setDismissedExpiry(state.current?.id ?? null)}
                >
                  Dismiss
                </Button>
              }
            >
              {outcome}
            </Notice>
          )
        ) : outcome ? (
          <Notice tone={session ? "success" : "neutral"}>{outcome}</Notice>
        ) : null}
      </div>
      {!session ? (
        <RequestAccess {...controls} required={required} />
      ) : required ? (
        required === "review" || admin ? (
          children
        ) : (
          <Notice tone="warning">
            Only an administrator can do this. Open Bot access on a verified
            owner computer.
          </Notice>
        )
      ) : (
        <>
          {admin
            ? state.requests
                .filter(
                  (item) => item.tier === "review" && item.id !== session.id,
                )
                .map((item) => (
                  <ReviewRequest key={item.id} request={item} {...controls} />
                ))
            : null}
          <SettingsSection title={<bdi>{session.device}</bdi>}>
            <div className="space-y-3">
              <Identity state={state} />
              <p>{admin ? adminScope : reviewScope}</p>
              <p>Access expires {expiry(session.expiresAt)}.</p>
            </div>
          </SettingsSection>
          <TrustedDevices {...controls} />
        </>
      )}
    </div>
  );
}
