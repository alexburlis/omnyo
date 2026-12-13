import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  experimental_useAppNavigate,
  experimental_useScope,
  useRealtime,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { InvestigationEntry } from "./investigation-entry.js";
import { Button } from "@omnyo/shared-ui/button";
import type {
  watchContract,
  WatchCommand,
  WatchInput,
  WatchRow,
  WatchView,
} from "../bot-watch-contract.js";

type Pull = Pick<WatchInput, "repo" | "number"> & { taskId?: string | undefined };

const control =
  "min-h-7 max-sm:min-h-11 pointer-coarse:min-h-11 h-auto max-w-full whitespace-normal text-xs";

function format(at: number | null) {
  return at === null ? "None" : new Date(at).toLocaleString();
}

function Findings({
  taskId,
  row,
  busy,
  send,
}: {
  taskId?: string | undefined;
  row: WatchRow;
  busy: boolean;
  send: (command: WatchCommand) => void;
}) {
  const { watchId, epoch, evidence } = row;
  const active = row.state === "watching";
  const navigate = experimental_useAppNavigate();
  const [stop, setStop] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  const cancel = () => {
    setStop(false);
    trigger.current?.focus();
  };

  useEffect(() => {
    if (stop) title.current?.focus();
  }, [stop]);

  return (
    <section className="space-y-2 border-t border-border-seam pt-2">
      <h4 className="font-medium">
        {row.project} · {row.bot} · {row.state}
      </h4>
      <p>
        {row.account} · Last complete {format(row.completeAt)} · Last attempted{" "}
        {format(row.attemptedAt)}
      </p>
      {row.hold && (
        <p className="font-medium">
          {row.completeAt !== null ? "Stale evidence. " : ""}
          {row.hold} {row.retryAt !== null ? format(row.retryAt) : null}
        </p>
      )}
      {!active && (
        <p>
          Historical only. Review a new watch if the pull request reopens. Stopping observation does
          not stop work already running.
        </p>
      )}
      {evidence && (
        <>
          <p>
            {evidence.branch} · <code>{evidence.head}</code>
          </p>
          {active &&
            (evidence.draft ? (
              <p>Draft · Watch only until this pull request is ready.</p>
            ) : (
              <p>Open · Ready for review</p>
            ))}
          {active && row.reviewRequired && !row.hold && (
            <>
              <p>The head or pull request state changed. Earlier decisions no longer apply.</p>
              <Button
                size="sm"
                className={control}
                disabled={busy}
                onClick={() => send({ kind: "review", watchId, epoch, head: evidence.head })}
              >
                Acknowledge {evidence.head.slice(0, 8)}
              </Button>
            </>
          )}
          {!evidence.checks.length && <p>No checks reported for this head.</p>}
          <ul className="space-y-2" aria-label={`Checks for ${row.bot} on ${row.project}`}>
            {evidence.checks.map((check) => (
              <li key={check.revision} className="space-y-1">
                <p>
                  <strong>
                    {check.name} · {check.conclusion}
                  </strong>{" "}
                  {check.dismissed ? "· Dismissed" : ""}
                </p>
                <p>
                  {check.provider} · {check.provider === "actions" ? `Run ${check.runId} · ` : ""}
                  Attempt {check.attempt} · Observed {format(check.observedAt)}
                </p>
                <div className="flex flex-wrap gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    className={control}
                    aria-label={`Evidence for ${check.name} ${check.provider} ${check.id}`}
                    onClick={() => navigate.openUrl(check.url)}
                  >
                    Evidence
                  </Button>
                  {active && check.failure && !check.dismissed && (
                    <Button
                      size="sm"
                      variant="outline"
                      className={control}
                      aria-label={`Dismiss this attempt for ${check.name} ${check.provider} ${check.id}`}
                      disabled={busy || row.hold !== null}
                      onClick={() =>
                        send({
                          kind: "dismiss",
                          watchId,
                          epoch,
                          head: evidence.head,
                          revision: check.revision,
                        })
                      }
                    >
                      Dismiss this attempt
                    </Button>
                  )}
                </div>
                {active &&
                  !row.reviewRequired &&
                  !row.hold &&
                  !evidence.draft &&
                  check.failure &&
                  !check.dismissed && (
                    <InvestigationEntry
                      taskId={taskId}
                      watchId={watchId}
                      head={evidence.head}
                      epoch={epoch}
                      revision={check.revision}
                      history={false}
                      name={check.name + " · Attempt " + check.attempt}
                    />
                  )}
              </li>
            ))}
          </ul>
          {evidence.history.length > 0 && (
            <details>
              <summary
                aria-label={`Previous attempts for ${row.bot} on ${row.project}`}
                className="flex min-h-7 cursor-pointer items-center max-sm:min-h-11 pointer-coarse:min-h-11"
              >
                Previous attempts · Historical only
              </summary>
              <ul>
                {evidence.history.map((c) => (
                  <li key={c.revision}>
                    {c.name} · {c.provider} · Attempt {c.attempt} · {c.conclusion}{" "}
                    {c.dismissed ? "· Dismissed" : ""} · {format(c.observedAt)} ·{" "}
                    <code>{c.head}</code>
                    {c.failure && (
                      <InvestigationEntry
                        taskId={taskId}
                        watchId={watchId}
                        head={c.head}
                        epoch={epoch}
                        revision={c.revision}
                        history
                        name={c.name + " · Attempt " + c.attempt}
                      />
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {active && (
        <div className="flex flex-wrap gap-1">
          <Button
            size="sm"
            variant="outline"
            className={control}
            disabled={busy || row.retryAt !== null}
            aria-label={`Refresh now for ${row.bot} on ${row.project}`}
            onClick={() => send({ kind: "refresh", watchId })}
          >
            Refresh now
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={control}
            disabled={busy}
            ref={trigger}
            aria-expanded={stop}
            aria-label={`Stop watching for ${row.bot} on ${row.project}`}
            onClick={() => setStop(!stop)}
          >
            Stop watching
          </Button>
        </div>
      )}
      {active && stop && (
        <div
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              cancel();
            }
          }}
        >
          <h5 tabIndex={-1} ref={title}>
            Stop watching for {row.bot}?
          </h5>
          <p>Keep history and withdraw pending offers. Running work continues.</p>
          <div className="flex flex-wrap gap-1">
            <Button
              className={control}
              size="sm"
              disabled={busy}
              onClick={() => send({ kind: "stop", watchId })}
            >
              Confirm stop
            </Button>
            <Button
              className={control}
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={cancel}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

type State =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready" | "saving"; view: WatchView };

function WatchPanel({ repo, number, projectId, taskId }: Pull & { projectId: string | null }) {
  const rpc = useRpc<typeof watchContract>();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [selected, select] = useState("");
  const [announcement, announce] = useState("");
  const request = useRef(0);
  const busy = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  const send = useCallback(
    async (command: WatchCommand) => {
      if (busy.current) return;
      const version = ++request.current;
      const mutation = command.kind !== "status";

      if (mutation) {
        busy.current = true;
        setState((previous) =>
          previous.kind === "ready" ? { kind: "saving", view: previous.view } : previous,
        );
        announce("Updating private checks…");
      }

      try {
        const view = await rpc.call("privateChecks", { repo, number, projectId, command });

        if (request.current !== version) return;
        setState({ kind: "ready", view });

        if (!mutation) announce("");

        if (mutation) {
          const updated = view.watches.find((row) =>
            "watchId" in command
              ? row.watchId === command.watchId
              : row.projectId === command.projectId,
          );

          announce(
            updated?.hold ??
              (command.kind === "dismiss"
                ? "Attempt dismissed."
                : command.kind === "stop"
                  ? "Watch stopped."
                  : "Private checks updated."),
          );

          if (command.kind !== "refresh") heading.current?.focus();
        }
      } catch {
        if (request.current !== version) return;
        setState({ kind: "failed" });
        announce(
          "Private checks are unavailable. Verify your owner session and check the saved state.",
        );
      } finally {
        if (request.current === version) busy.current = false;
      }
    },
    [number, projectId, repo, rpc],
  );

  const reload = useCallback(() => {
    void send({ kind: "status" });
  }, [send]);

  useEffect(() => {
    reload();

    return () => {
      request.current++;
    };
  }, [reload]);
  useRealtime("private-checks-changed", reload);

  const view = "view" in state ? state.view : null;
  const choice = view?.choices.find((c) => c.grantId === selected);
  const saving = state.kind === "saving";

  return (
    <div className="space-y-2 pt-2">
      <h3 ref={heading} tabIndex={-1}>
        {repo} #{number} · Only you
      </h3>
      <p>Watch all checks privately. No model use, Work item or GitHub post.</p>
      <p role="status">{state.kind === "loading" ? "Loading private checks…" : announcement}</p>
      {state.kind === "failed" && (
        <Button variant="outline" className={control} onClick={reload}>
          Reload saved state
        </Button>
      )}
      {view?.notice && <p>{view.notice}</p>}
      {view && view.choices.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1">
            Project, bot and account
            <select
              className="block min-h-7 w-full rounded-md border border-border-seam bg-background px-2 max-sm:min-h-11 pointer-coarse:min-h-11"
              value={choice?.grantId ?? ""}
              disabled={saving}
              onChange={(event) => select(event.currentTarget.value)}
            >
              <option value="">Choose an assignment</option>
              {view.choices.map((c) => (
                <option key={c.grantId} value={c.grantId}>
                  {c.project} · {c.bot} · {c.account}
                </option>
              ))}
            </select>
          </label>
          <Button
            size="sm"
            variant="outline"
            className={control}
            disabled={saving || !choice}
            onClick={() =>
              choice &&
              send({
                kind: "watch",
                projectId: choice.projectId,
                grantId: choice.grantId,
                grantRevision: choice.grantRevision,
              })
            }
          >
            Watch all checks
          </Button>
          {choice && (
            <p className="basis-full">
              {choice.project} · {choice.bot} · {choice.account}
            </p>
          )}
        </div>
      )}
      {view?.watches.map((row) => (
        <Findings taskId={taskId} key={row.watchId} row={row} busy={saving} send={send} />
      ))}
    </div>
  );
}

export function PrivateChecks({ repo, number, taskId }: Pull) {
  const { projectId } = experimental_useScope();
  const [open, setOpen] = useState(!!taskId);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();

  return (
    <div
      data-private-checks=""
      className="min-w-0 text-xs [overflow-wrap:anywhere]"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();

        if (event.target instanceof HTMLSelectElement) return;

        if (event.target instanceof HTMLElement) {
          const details = event.target.closest("details[open]");

          if (details instanceof HTMLDetailsElement) {
            details.open = false;
            details.querySelector("summary")?.focus();

            return;
          }
        }

        setOpen(false);
        toggle.current?.focus();
      }}
    >
      <Button
        size="sm"
        variant="outline"
        className={control}
        ref={toggle}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        Watch checks privately
      </Button>
      <div id={id} hidden={!open}>
        {open && (
          <WatchPanel
            taskId={taskId}
            key={JSON.stringify([repo, number, projectId])}
            repo={repo}
            number={number}
            projectId={projectId}
          />
        )}
      </div>
    </div>
  );
}
