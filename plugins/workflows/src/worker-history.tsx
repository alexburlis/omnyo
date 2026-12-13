import { useState, useRef, useEffect } from "react";
import { Button } from "@/components/ui/button";
import type { WorkerView, WorkerAction } from "./ui-contract.js";

type Call = WorkerView["calls"][number];

const hit =
  "min-h-7 h-auto whitespace-normal break-words pointer-coarse:min-h-11";

const field =
  hit +
  " min-w-0 max-w-full rounded-md border border-border bg-background px-2 focus-visible:outline-2 focus-visible:outline-foreground";

export function WorkerHistoryPanel({
  run,
  open,
  act,
  runs = [run],
  select,
  openWork,
}: {
  run: WorkerView;
  open: (id: string) => void;
  act: (action: WorkerAction) => Promise<boolean>;
  runs?: WorkerView[];
  select?: (id: string) => void;
  openWork?: (key: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [status, setStatus] = useState("");

  const [review, setReview] = useState<{
    command: WorkerAction;
    label: string;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [listing, setListing] = useState(false);
  const [minimized, setMinimized] = useState(false);

  const shown = run.calls.filter(
    (c) =>
      (!source || c.source === source) &&
      (!status || c.status === status) &&
      [c.title, c.result].some((text) =>
        text?.toLowerCase().includes(query.trim().toLowerCase()),
      ),
  );

  const message =
    review?.command.revision !== run.revision
      ? "The run changed. Review it again."
      : "";

  useEffect(() => {
    if (review && !minimized) title.current?.focus();
  }, [review, minimized]);

  function close(minimize = false) {
    setMinimized(minimize);

    if (!minimize) setReview(null);
    (origin.current?.isConnected ? origin.current : heading.current)?.focus();
  }

  async function send(command: WorkerAction) {
    if (busy) return;
    setBusy(true);
    setNotice("");

    try {
      const confirmed = await act(command);
      setNotice(
        confirmed
          ? "Updated worker history."
          : "Waiting for confirmation. Check the original worker.",
      );
      close();
    } catch {
      setNotice(
        "Could not confirm the change. Check the latest worker history.",
      );
    } finally {
      setBusy(false);
    }
  }

  function action(label: string, kind: WorkerAction["action"], call?: Call) {
    const command: WorkerAction = {
      action: kind,
      id: run.id,
      revision: run.revision,
      ...(call ? { position: call.position } : {}),
    };

    return (
      <Button
        type="button"
        className={hit}
        size="sm"
        variant="ghost"
        disabled={busy}
        aria-label={call ? label + " for " + call.title : label}
        onClick={(e) => {
          if (kind === "repair" || kind === "takeover" || kind === "stop") {
            origin.current = e.currentTarget;
            setMinimized(false);
            setReview({ command, label });
          } else void send(command);
        }}
      >
        {label}
      </Button>
    );
  }

  const target = run.calls.find((c) => c.position === review?.command.position);

  const reused = run.calls
    .filter((c) => c.status === "complete")
    .map((c) => c.title);

  return (
    <section
      className="h-full min-w-0 overflow-auto bg-background p-3 text-xs leading-5 text-foreground [overflow-wrap:anywhere]"
      aria-label="Worker history"
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          (e.target instanceof HTMLInputElement ||
            e.target instanceof HTMLSelectElement)
        )
          e.stopPropagation();

        if (
          e.key === "Escape" &&
          review &&
          !minimized &&
          !(
            e.target instanceof HTMLInputElement ||
            e.target instanceof HTMLSelectElement
          )
        ) {
          e.preventDefault();
          e.stopPropagation();
          close(true);
        }
      }}
    >
      <h2 tabIndex={-1} ref={heading} className="font-semibold">
        {run.title} · {run.status}
      </h2>
      <p>
        {run.projectId} · {run.host} · {run.destination}
      </p>
      {run.taskKey && openWork && (
        <Button
          type="button"
          className={hit}
          variant="ghost"
          onClick={() => openWork(run.taskKey!)}
        >
          Review assignment in Work · {run.taskKey}
        </Button>
      )}
      {select && (
        <Button
          variant="ghost"
          className={hit}
          aria-expanded={listing}
          onClick={() => setListing(!listing)}
        >
          All runs for {run.machineId}
        </Button>
      )}
      {listing &&
        runs.map((r) => (
          <div key={r.id}>
            <Button
              className={hit}
              variant="ghost"
              onClick={() => {
                const children = [
                  ...new Set(
                    r.calls.flatMap((c) => (c.threadId ? [c.threadId] : [])),
                  ),
                ];

                if (children.length === 1) open(children[0]!);
                else {
                  select?.(r.id);
                  setListing(false);
                }
              }}
            >
              {r.title} · {new Date(r.createdAt).toLocaleString()} · {r.status}
            </Button>
          </div>
        ))}
      <p role="status">{notice}</p>
      {(run.status === "stop" || run.status === "takeover") && (
        <p>
          Waiting for confirmation. Check the original worker before continuing.
        </p>
      )}
      {review &&
        (minimized ? (
          <Button className={hit} onClick={() => setMinimized(false)}>
            Resume review · {review.label}
          </Button>
        ) : (
          <section className="my-2 rounded-md border border-border p-3">
            <h3 ref={title} tabIndex={-1} className="font-semibold">
              {review.label}?
            </h3>
            {target ? (
              <>
                <p>
                  Run {target.operation} again with {target.owner} ·{" "}
                  {target.model}.
                </p>
                <p>
                  Reuse {reused.join(", ") || "no earlier results"}. The
                  reviewed inputs are unchanged.
                </p>
                <p>Requires approval · {target.effect}</p>
              </>
            ) : (
              <p>
                {review.command.action === "takeover"
                  ? "Transfer responsibility to you."
                  : "Stop outstanding work."}{" "}
                Completed evidence stays available.
              </p>
            )}
            {message && <p>{message}</p>}
            <Button
              className={hit}
              disabled={busy || !!message}
              onClick={() => void send(review.command)}
            >
              {target ? "Retry " + target.title + " only" : review.label}
            </Button>
            <Button className={hit} variant="ghost" onClick={() => close()}>
              Cancel
            </Button>
          </section>
        ))}
      <div className="flex flex-wrap gap-2 py-2">
        <input
          className={field + " flex-1"}
          type="search"
          aria-label="Search workers and results"
          placeholder="Search workers and results"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          className={field}
          aria-label="Worker status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">All statuses</option>
          {["waiting", "running", "complete", "held", "invalid", "failed"].map(
            (x) => (
              <option key={x}>{x}</option>
            ),
          )}
        </select>
        <select
          className={field}
          aria-label="Result source"
          value={source}
          onChange={(e) => setSource(e.target.value)}
        >
          <option value="">All sources</option>
          {["cached", "live", "attached", "held", "superseded"].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </div>
      {!shown.length && <p>No matching workers.</p>}
      <ol>
        {shown.map((c) => (
          <li className="border-t border-border py-3" key={c.position}>
            <h3 className="font-semibold">
              {c.title} · {c.status} · {c.source}
            </h3>
            <p>
              {c.owner} · {c.provider} · {c.model} · Attempt {c.attempt}
            </p>
            {c.dependencies.length > 0 && (
              <p>Depends on {c.dependencies.join(", ")}</p>
            )}
            {c.reason && (
              <p>
                {c.snoozed
                  ? "Request snoozed. Results can still arrive."
                  : c.reason}
              </p>
            )}
            {c.threadId && !c.snoozed && (
              <Button
                className={hit}
                variant="ghost"
                onClick={() => open(c.threadId!)}
              >
                {c.wait === "question" ? "Open decision" : "Open chat"} ·{" "}
                {c.title}
              </Button>
            )}
            {c.canRepair && action("Review repair", "repair", c)}
            {c.wait &&
              run.canControl &&
              (c.snoozed
                ? action("Show request", "show", c)
                : action("Snooze", "snooze", c))}
            {c.canRemind && action("Remind me in three days", "remind", c)}
            {c.reminder !== null && (
              <p>Reminder · {new Date(c.reminder).toLocaleString()}</p>
            )}
            {(c.result || c.evidence.length > 0) && (
              <details>
                <summary className={hit + " cursor-pointer"}>
                  Evidence for {c.title}
                </summary>
                <p className="whitespace-pre-wrap">{c.result}</p>
                {c.evidence.map((item, i) => (
                  <p key={i}>{item}</p>
                ))}
              </details>
            )}
          </li>
        ))}
      </ol>
      {run.canControl && (
        <footer>
          {action("Take over", "takeover")}
          {action("Stop work", "stop")}
        </footer>
      )}
    </section>
  );
}
