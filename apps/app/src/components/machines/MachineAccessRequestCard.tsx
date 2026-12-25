import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { OmnyoHttpError } from "@omnyo/sdk/browser";
import type {
  MachineAccessEvent,
  MachineAccessGrant,
  MachineAccessRequest,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { PromptStackCard } from "@/components/promptbox/banner/PromptStackCard";
import {
  useMachineAccess,
  useMachineAccessAction,
} from "@/hooks/cache-owners/machine-access-cache-owner";
import { useSecondTick } from "@/hooks/useSecondTick";
import { useTeamMe } from "@/lib/team";
import { machineAccessQueryKeyPrefix } from "@/hooks/queries/query-keys";
import {
  canRequestConnectSignIn,
  nativeShellServerSummary,
  shellRequestConnectSignIn,
} from "@/lib/native-shell";

export const accessKinds = {
  command: {
    label: "Run commands",
    warning:
      "Commands can read, change or delete files with the target account’s privileges.",
  },
  read: {
    label: "Read files",
    warning: "File access can expose private files and directory listings.",
  },
  write: {
    label: "Change files",
    warning: "Write access includes moving and deleting files.",
  },
  inspect: {
    label: "Inspect tools and status",
    warning: "Inspection reveals installed tools and machine status.",
  },
  spawn: {
    label: "Start a child chat",
    warning:
      "The child chat can run commands and change files with the target account’s privileges. Approval covers this launch only.",
  },
} satisfies Record<
  MachineAccessRequest["capability"],
  { label: string; warning: string }
>;

export function MachineAccessSummary({
  entry,
}: {
  entry: Omit<MachineAccessEvent, "decision">;
}) {
  return (
    <div className="min-w-0 wrap-anywhere">
      <p className="text-sm font-medium">
        {accessKinds[entry.capability].label} ·{" "}
        <bdi>{entry.sourceName || entry.sourceHostId}</bdi> →{" "}
        <bdi>{entry.targetName || entry.targetHostId}</bdi>
      </p>
      <p className="text-xs text-subtle-foreground">
        <bdi>{entry.sourceHostId}</bdi> → <bdi>{entry.targetHostId}</bdi> ·{" "}
        <bdi>{entry.projectName || entry.projectId}</bdi>
        {entry.automationId !== null ? (
          <>
            {" "}
            · Automation <bdi>{entry.threadTitle}</bdi> (
            <bdi>{entry.automationId}</bdi>)
            {entry.threadId && (
              <>
                {" "}
                · Chat <bdi>{entry.threadId}</bdi>
              </>
            )}
          </>
        ) : (
          <>
            {" "}
            · Chat <bdi>{entry.threadTitle || entry.threadId}</bdi>
          </>
        )}
      </p>
    </div>
  );
}

export function MachineAccessRequestCard({
  entry,
}: {
  entry: MachineAccessRequest;
}) {
  const { pending, submit, failed } = useMachineAccessAction(entry.id);
  const [confirmProject, setConfirmProject] = useState(false);
  const remaining = Math.ceil((entry.expiresAt - useSecondTick()) / 1_000);
  const isSpawn = entry.capability === "spawn";
  const automated = !isSpawn && entry.automationId !== null;

  if (remaining <= 0)
    return <p className="text-xs text-subtle-foreground">Request expired.</p>;

  function decide(decision: "once" | "deny" | MachineAccessGrant["scope"]) {
    submit({ kind: "decide", json: { id: entry.id, decision } });
  }

  return (
    <div className="min-w-0 space-y-2 text-xs wrap-anywhere">
      <MachineAccessSummary entry={entry} />
      <pre
        dir="ltr"
        className="max-h-44 overflow-y-auto rounded-md bg-muted p-2 whitespace-pre-wrap wrap-anywhere"
      >
        {entry.detail.replace(
          /\p{Bidi_Control}/gu,
          (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
        )}
      </pre>
      <p className="text-subtle-foreground">
        {accessKinds[entry.capability].warning}{" "}
        {!isSpawn &&
          (entry.capability === "command"
            ? "Saved access allows any command on the target machine."
            : "Saved access covers the whole target machine.")}
      </p>
      {automated ? (
        <p>Approval applies only to future runs of this automation.</p>
      ) : confirmProject ? (
        <p>
          Allow this access for every interactive chat in{" "}
          <bdi>{entry.projectName || entry.projectId}</bdi> from this source
          machine?
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => decide("deny")}
        >
          Deny
        </Button>
        {!automated && !confirmProject && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => decide("once")}
          >
            Allow once
          </Button>
        )}
        {automated ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => decide("automation")}
          >
            Allow automation
          </Button>
        ) : confirmProject ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => setConfirmProject(false)}
            >
              Back
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => decide("project")}
            >
              Allow all project chats
            </Button>
          </>
        ) : !isSpawn ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => decide("chat")}
            >
              Allow this chat
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => setConfirmProject(true)}
            >
              Allow project…
            </Button>
          </>
        ) : null}
        <span className="text-subtle-foreground tabular-nums">
          {remaining > 120
            ? "Expires " + new Date(entry.expiresAt).toLocaleString()
            : "Expires in " + remaining + "s"}
        </span>
      </div>
      {failed ? (
        <p role="alert">
          Couldn’t confirm the decision. Check the request and try again.
        </p>
      ) : null}
    </div>
  );
}

function needsOwnerSession(error: unknown) {
  return (
    error instanceof OmnyoHttpError &&
    error.status === 403 &&
    error.code === "forbidden"
  );
}

export function MachineAccessRecovery({
  query,
}: {
  query: ReturnType<typeof useMachineAccess>;
}) {
  const client = useQueryClient();

  const signIn = useMutation({
    mutationFn: () => shellRequestConnectSignIn(),
    onSuccess: async ({ signedIn }) => {
      if (signedIn)
        await client.invalidateQueries({
          queryKey: machineAccessQueryKeyPrefix(),
        });
    },
    retry: false,
    meta: { showErrorToast: false },
  });

  const needsOwner = needsOwnerSession(query.error);

  const canSignIn =
    needsOwner &&
    nativeShellServerSummary()?.mode === "connect" &&
    canRequestConnectSignIn();

  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-xs">
      <span className="min-w-0 flex-auto">
        {signIn.isError
          ? "Couldn’t sign in. Try again."
          : needsOwner
            ? "Sign in as the server owner to review machine access."
            : "Couldn’t load machine access requests."}
      </span>
      {canSignIn ? (
        <Button
          size="sm"
          type="button"
          disabled={signIn.isPending}
          onClick={() => signIn.mutate()}
        >
          {signIn.isPending ? "Signing in…" : "Sign in with Omnyo account"}
        </Button>
      ) : (
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Retry
        </Button>
      )}
    </div>
  );
}

function RecentMachineAccess({
  threadId,
  ownerId,
}: {
  threadId: string;
  ownerId: string;
}) {
  const snapshot = useMachineAccess(ownerId, "recent");
  const [dismissed, setDismissed] = useState<string | null>(null);

  if (!snapshot.isSuccess) return null;

  const last = snapshot.data.audit.find(
    (entry) => entry.threadId === threadId && entry.automationId === null,
  );

  if (!last || last.decision !== "expired" || last.id === dismissed)
    return null;

  return (
    <div
      role="status"
      className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs"
    >
      <div className="min-w-0 wrap-anywhere">
        <p className="font-medium">Access request expired</p>
        <p className="text-subtle-foreground">
          {accessKinds[last.capability].label} ·{" "}
          <bdi>{last.sourceName || last.sourceHostId}</bdi> →{" "}
          <bdi>{last.targetName || last.targetHostId}</bdi>
        </p>
        <p>Ask for a new request in this chat.</p>
      </div>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        onClick={() => setDismissed(last.id)}
      >
        Dismiss
      </Button>
    </div>
  );
}

function PendingMachineAccess({
  threadId,
  ownerId,
}: {
  threadId: string;
  ownerId: string;
}) {
  const query = useMachineAccess(ownerId, "pending");

  const requests = query.data?.requests.filter(
    (entry) => entry.threadId === threadId,
  );

  if (query.isError) {
    return (
      <PromptStackCard ariaLabel="Machine access unavailable" className="p-3">
        <MachineAccessRecovery query={query} />
      </PromptStackCard>
    );
  }

  if (!requests?.length)
    return query.isSuccess ? (
      <RecentMachineAccess threadId={threadId} ownerId={ownerId} />
    ) : null;

  return (
    <PromptStackCard
      ariaLabel="Machine access requested"
      className="mb-2 min-w-0 max-h-[min(26rem,calc(var(--omnyo-shell-height,100dvh)*0.7))] space-y-3 overflow-y-auto overscroll-contain p-3 md:max-h-[45dvh]"
    >
      {requests.map((entry) => (
        <div key={entry.id} id={"machine-access-" + entry.id} tabIndex={-1}>
          <MachineAccessRequestCard entry={entry} />
        </div>
      ))}
    </PromptStackCard>
  );
}

export function ThreadMachineAccess({ threadId }: { threadId: string }) {
  const me = useTeamMe();

  return me.isSuccess && me.data.role === "owner" ? (
    <PendingMachineAccess ownerId={me.data.userId} threadId={threadId} />
  ) : null;
}
