import { useState } from "react";
import type { ThreadMachineMove } from "@omnyo/server-contract";
import type { Host } from "@omnyo/domain";
import {
  MachinePlatformIcon,
  PLATFORM_LABELS,
} from "@omnyo/shared-ui/machine-platform-icon";
import {
  useThreadStartMachines,
  useMoveThreadStart,
  useIdleMachines,
  useMachineMoves,
  useIdleMove,
} from "@/hooks/queries/thread-start-machine-queries";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import { useInterfaceOption, useMinimalist } from "@/lib/interface-detail";
import { useHosts, usePrimaryHost } from "@/hooks/queries/host-queries";

export function useDefaultMachineId() {
  const { localHostId } = useHostDaemon();
  const primary = usePrimaryHost();

  return localHostId ?? primary?.id;
}

type BadgeHost = Pick<Host, "platform" | "name" | "status">;

export function machineTag(host: BadgeHost) {
  const name = host.name.trim();

  if (host.platform === "darwin") {
    const model = name.match(
      /\b(?:mac(?:book)?[ -]?)?(studio|mini|air|pro|iMac)\b/i,
    )?.[1];

    const chip = name.match(/\bM\d{1,2}\b/i)?.[0];

    if (model || chip) return [model, chip].filter(Boolean).join(" ");
  }

  return name.match(/\b\d{4}\b/)?.[0] ?? name;
}

export function MachineBadge({
  host,
  showName,
}: {
  host: BadgeHost;
  showName: boolean;
}) {
  const minimalist = useMinimalist();
  const platform = host.platform;
  const known = platform && platform !== "unknown";

  return (
    <>
      <span className="relative inline-flex shrink-0" aria-hidden>
        {known ? (
          <MachinePlatformIcon platform={platform} className="size-4" />
        ) : (
          <Icon name="Laptop" className="size-3.5" />
        )}
        {host.status === "disconnected" && (
          <span className="absolute -bottom-0.5 -right-0.5 size-1.5 rounded-full bg-destructive ring-1 ring-background" />
        )}
      </span>
      {showName ? (
        <span className="truncate">{host.name}</span>
      ) : known && !minimalist ? (
        <span className="max-w-16 truncate text-[11px] font-medium tabular-nums">
          {machineTag(host)}
        </span>
      ) : null}
    </>
  );
}

function MachineMoveHistory({ threadId }: { threadId: string }) {
  const { data, isError, refetch } = useMachineMoves(threadId);
  const [expanded, setExpanded] = useState(false);
  const [latest, ...earlier] = data ?? [];

  if (!latest && !isError) return null;

  function entry(move: ThreadMachineMove) {
    const time = new Date(move.createdAt);

    return (
      <div key={move.sequence} className="mt-1 break-words">
        <p>{move.message}</p>
        <time
          dateTime={time.toISOString()}
          className="text-muted-foreground tabular-nums"
        >
          {time.toLocaleString(undefined, {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        </time>
      </div>
    );
  }

  return (
    <section
      aria-label="Move history"
      className="mt-2 border-t border-border px-1.5 pt-2 text-xs"
    >
      <p className="font-medium">Move history</p>
      {latest && entry(latest)}
      {earlier.length > 0 && (
        <>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className="mt-1 flex items-center gap-1 py-1 text-muted-foreground hover:text-foreground"
          >
            <Icon
              name={expanded ? "ChevronDown" : "ChevronRight"}
              className="size-3"
              aria-hidden
            />
            {earlier.length} earlier {earlier.length === 1 ? "move" : "moves"}
          </button>
          {expanded && earlier.map(entry)}
        </>
      )}
      {isError && (
        <button
          type="button"
          className="mt-1 underline"
          onClick={() => void refetch()}
        >
          Retry loading move history
        </button>
      )}
    </section>
  );
}

export function MachineDestinations({
  threadId,
  hostId,
}: {
  threadId: string;
  hostId: string;
}) {
  return (
    <>
      <MachineMoveHistory key={threadId} threadId={threadId} />
      <MoveControls threadId={threadId} hostId={hostId} />
    </>
  );
}

function MoveControls({
  threadId,
  hostId,
}: {
  threadId: string;
  hostId: string;
}) {
  const idle = useIdleMachines(threadId);
  const idleMove = useIdleMove(threadId);
  const cancel = useIdleMove(threadId);
  const [includeLocalEdits, setIncludeLocalEdits] = useState(false);

  const reason =
    idle.error && "status" in idle.error && idle.error.status === 409
      ? idle.error.message.replace(/^HTTP 409: /, "")
      : null;

  const listing = useThreadStartMachines(
    threadId,
    idle.data === null || (!reason && idle.isError),
  );

  const move = useMoveThreadStart();
  const hosts = useHosts().data;
  const current = idle.data ?? listing.data;

  const preparing = idleMove.isPending
    ? idleMove.variables?.moveId
    : idle.data?.activeMoveId;

  if (preparing)
    return (
      <div className="mt-2 border-t border-border pt-2">
        <p role="status" className="px-1.5">
          Preparing workspace and files…
        </p>
        <button
          type="button"
          className="p-1.5 underline"
          disabled={cancel.isPending}
          onClick={() => cancel.mutate({ kind: "cancel", moveId: preparing })}
        >
          Cancel move
        </button>
      </div>
    );

  const unavailable = reason
    ? reason
    : idle.isPending
      ? "Checking machines…"
      : !idle.data && listing.isError
        ? "Couldn’t check machines."
        : !current
          ? "Checking machines…"
          : !current.originHostId
            ? "Moves require an eligible idle chat or waiting message."
            : current.originHostId !== hostId
              ? "Machine assignment changed."
              : !current.machines.length
                ? "No other machines are set up."
                : null;

  return (
    <div className="mt-2 border-t border-border pt-2 text-xs">
      <p className="px-1.5 pb-1 font-medium">Move to</p>
      {idle.data && (
        <>
          <p className="px-1.5 pb-1 text-muted-foreground">
            {idle.data.notice}
          </p>
          {idle.data.supportsLocalEdits && (
            <label className="flex items-center gap-2 p-1.5">
              <input
                type="checkbox"
                checked={includeLocalEdits}
                onChange={(event) => setIncludeLocalEdits(event.target.checked)}
              />
              Include local edits
            </label>
          )}
          {idleMove.data?.kind === "failed" && (
            <p role="alert" className="px-1.5">
              {idleMove.data.message}
            </p>
          )}
        </>
      )}
      {move.isPending || move.data?.kind === "moved" ? (
        <p role="status" className="px-1.5 text-muted-foreground">
          {move.isPending ? "Moving to" : "Move requested for"}{" "}
          {hosts?.find((h) => h.id === move.variables?.hostId)?.name ??
            "another machine"}
          {move.isPending ? "…" : "."}
        </p>
      ) : unavailable ? (
        <div className="px-1.5 text-muted-foreground">
          {unavailable}
          {listing.isError && (
            <>
              {" "}
              <button
                type="button"
                className="underline"
                onClick={() => void listing.refetch()}
              >
                Retry
              </button>
            </>
          )}
        </div>
      ) : (
        current?.machines.map((machine) => {
          const target = hosts?.find((h) => h.id === machine.hostId);

          return (
            <button
              key={machine.hostId}
              type="button"
              aria-label={`Move to ${machine.name}`}
              disabled={
                !machine.eligible || idle.isFetching || listing.isFetching
              }
              className="flex w-full items-center gap-2 rounded-md p-1.5 text-left enabled:hover:bg-state-hover disabled:text-muted-foreground"
              onClick={() =>
                idle.data
                  ? idleMove.mutate({
                      kind: "move",
                      moveId: crypto.randomUUID(),
                      hostId: machine.hostId,
                      expectedHostId: hostId,
                      expectedEnvironmentId: idle.data.environmentId,
                      expectedSequence: idle.data.sequence,
                      includeLocalEdits,
                    })
                  : move.mutate({
                      threadId,
                      hostId: machine.hostId,
                      expectedHostId: hostId,
                    })
              }
            >
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex min-w-0 items-center gap-1.5">
                  {target ? (
                    <MachineBadge host={target} showName />
                  ) : (
                    machine.name
                  )}
                </span>
                {machine.reason && <span>{machine.reason}</span>}
                {machine.environmentProviderId === "temporary-copy" && (
                  <span className="text-muted-foreground">Temporary copy</span>
                )}
              </span>
              {machine.eligible && (
                <Icon name="ArrowRight" className="size-3.5" aria-hidden />
              )}
            </button>
          );
        })
      )}
    </div>
  );
}

export function WaitingExecutionMachine({ threadId }: { threadId: string }) {
  const { data, isError } = useThreadStartMachines(threadId, true);

  if (isError)
    return (
      <span role="status" className="text-xs text-muted-foreground">
        Machine unavailable
      </span>
    );

  return data?.originHostId ? (
    <ThreadExecutionMachine
      hostId={data.originHostId}
      threadId={threadId}
      waiting
    />
  ) : null;
}

export function ThreadExecutionMachine({
  hostId,
  threadId,
  waiting = false,
  nonDefaultOnly = false,
}: {
  hostId: string;
  threadId?: string;
  waiting?: boolean;
  nonDefaultOnly?: boolean;
}) {
  const defaultMachineId = useDefaultMachineId();
  const minimalist = useMinimalist();
  const alwaysName = useInterfaceOption("machineName");
  const hosts = useHosts();
  const host = hosts.data?.find((candidate) => candidate.id === hostId);
  const name = host?.name ?? "Unresolved machine";

  const otherMachine =
    defaultMachineId !== hostId || host?.status !== "connected";

  if (nonDefaultOnly && !otherMachine) return null;
  const platform = host?.platform && PLATFORM_LABELS[host.platform];

  const showName =
    alwaysName || ((!platform || minimalist) && otherMachine) || nonDefaultOnly;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 min-w-7 max-w-36 gap-1 px-1.5 text-xs font-normal text-muted-foreground hover:text-foreground"
          aria-label={`${waiting ? "Starting machine" : "Execution machine"}: ${name}`}
        >
          {host ? <MachineBadge host={host} showName={showName} /> : name}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        mobileTitle="Execution machine"
        className="max-h-[min(26rem,70dvh)] w-64 overflow-y-auto p-2 text-xs"
      >
        <p className="break-words px-1.5 font-medium">{name}</p>
        <p className="mt-1 px-1.5 text-muted-foreground">
          {host
            ? [
                platform,
                host.status === "connected" ? "Connected" : "Disconnected",
                waiting ? "Waiting to start" : "Current machine",
              ]
                .filter(Boolean)
                .join(" · ")
            : hosts.isPending
              ? "Loading machine…"
              : "This chat’s machine is unavailable."}
        </p>
        {threadId && host && (
          <MachineDestinations
            key={hostId}
            threadId={threadId}
            hostId={hostId}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}
