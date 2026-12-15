import { useEffect, useId, useRef, useState } from "react";
import { experimental_useAppNavigate, useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import type { FollowCommand, FollowDetail, followContract } from "../review-follow-up.js";

const control =
  "min-h-7 max-sm:min-h-11 pointer-coarse:min-h-11 h-auto max-w-full whitespace-normal text-left [overflow-wrap:anywhere] text-xs";

type Pull = { repo: string; number: number };

export function FollowCard({
  pull,
  navigate,
  row,
  send,
  busy,
}: {
  pull: Pull;
  navigate: Pick<
    ReturnType<typeof experimental_useAppNavigate>,
    "openUrl" | "toThread" | "toPluginPanel"
  >;
  row: FollowDetail;
  send: (command: FollowCommand) => void;
  busy: boolean;
}) {
  const [selected, setSelected] = useState("");
  const [closing, setClosing] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = useId();
  useEffect(() => {
    if (closing) title.current?.focus();
  }, [closing]);

  const workerId =
    row.workers.length === 1
      ? row.workers[0]!.id
      : row.workers.find((worker) => worker.id === selected)?.id;

  const reviewed = { watchId: row.watchId, version: row.version };
  const source = `https://github.com/${pull.repo}`;

  function cancel() {
    setClosing(false);
    trigger.current?.focus();
  }

  return (
    <section
      aria-label={`Private follow-up for ${row.project}`}
      className="space-y-2 border-t border-border-seam pt-2 text-xs leading-5 [overflow-wrap:anywhere]"
    >
      <h4 className="font-medium">
        {row.project} · Private · {row.head}
      </h4>
      <p>
        Work ·{" "}
        {row.work ? `${row.work.key} · ${row.work.stage} · ${row.work.at}` : "No linked task"}
      </p>
      <Button
        size="sm"
        variant="ghost"
        className={control}
        onClick={() => navigate.openUrl(`${source}/pull/${pull.number}`)}
      >
        Review · {row.review} · {new Date(row.observedAt).toLocaleString()}
      </Button>
      {row.merge ? (
        <Button
          size="sm"
          variant="ghost"
          className={control}
          onClick={() => navigate.openUrl(`${source}/commit/${row.merge!.sha}`)}
        >
          Merged · {row.merge.at} · {row.merge.sha}
        </Button>
      ) : (
        <p>Merge unverified</p>
      )}
      {row.deployment ? (
        <Button
          size="sm"
          variant="ghost"
          className={control}
          onClick={() => navigate.openUrl(`${source}/commit/${row.deployment!.deploySha}`)}
        >
          Deployed · {row.deployment.environment} · {row.deployment.ancestry} ·{" "}
          {row.deployment.deployedAt} · {row.deployment.deploySha}
        </Button>
      ) : (
        <p>Deployment unknown · No verified source match.</p>
      )}
      {row.deploymentSource && (
        <Button
          size="sm"
          variant="soft"
          className={control}
          disabled={busy}
          onClick={() => send({ ...reviewed, kind: "check-deployment" })}
        >
          Check {row.deploymentSource.environment} with {row.deploymentSource.project} · Work source
          v{row.deploymentSource.revision}
        </Button>
      )}
      {row.history.map((proof) => (
        <p key={proof.deploymentId}>
          Previous deployment · {proof.environment} · {proof.deployedAt} · {proof.deploySha}
        </p>
      ))}
      <p>
        {row.remaining.comment} comment batches and {row.remaining.cycles} CI or conflict cycles
        left for this commit.
      </p>
      {!row.held && row.delivery && (
        <p>
          {row.delivery === "admitted"
            ? "Last request accepted."
            : "The last request did not start. Review it before retrying."}
        </p>
      )}
      {row.answer && <p className="whitespace-pre-wrap break-words">{row.answer}</p>}
      {row.hold && <p>{row.hold}</p>}
      {row.canResume && (
        <Button
          size="sm"
          className={control}
          disabled={busy}
          onClick={() => send({ ...reviewed, kind: "resume" })}
        >
          Resume watching {row.head.slice(0, 8)}
        </Button>
      )}
      {row.held && (
        <Button
          size="sm"
          className={control}
          disabled={busy}
          onClick={() => send({ ...reviewed, kind: "reconcile", operationId: row.held! })}
        >
          Check delivery receipt
        </Button>
      )}
      {row.events.length > 0 && (
        <>
          <p>Private explanation only. No edits or posts.</p>
          {row.workers.length === 1 ? (
            <p>Worker · {row.workers[0]?.label}</p>
          ) : (
            row.workers.length > 1 && (
              <label className="block">
                Worker for {row.project}
                <select
                  className={control + " block w-full rounded-md border bg-background"}
                  value={workerId ?? ""}
                  onChange={(event) => setSelected(event.target.value)}
                >
                  <option value="">Select a worker</option>
                  {row.workers.map((worker) => (
                    <option key={worker.id} value={worker.id}>
                      {worker.label}
                    </option>
                  ))}
                </select>
              </label>
            )
          )}
          {(["comment", "ci", "conflict"] as const).map((batch) => {
            const events = row.events.filter((event) => event.kind === batch);

            if (!events.length) return null;

            return (
              <div key={batch}>
                <ul>
                  {events.map((event) => (
                    <li key={event.id}>
                      <Button
                        size="sm"
                        variant="ghost"
                        className={control}
                        onClick={() => navigate.openUrl(event.url)}
                      >
                        {event.summary} · {new Date(event.at).toLocaleString()}
                      </Button>
                    </li>
                  ))}
                </ul>
                <Button
                  size="sm"
                  variant="soft"
                  className={control}
                  disabled={busy || !workerId || !!row.hold}
                  onClick={() =>
                    workerId && send({ ...reviewed, kind: "continue", workerId, batch })
                  }
                >
                  Request one explanation for {batch === "ci" ? "CI" : batch} feedback
                </Button>
              </div>
            );
          })}
        </>
      )}
      {row.obligations.length > 0 && (
        <ul aria-label="Outstanding decisions">
          {row.obligations.map((item) => (
            <li key={item.kind + item.id}>
              {item.kind} · {item.label}{" "}
              {item.threadId ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className={control}
                  onClick={() => navigate.toThread(item.threadId!)}
                >
                  Open {item.label}
                </Button>
              ) : (
                "· Resolve with the original owner"
              )}
            </li>
          ))}
        </ul>
      )}
      {row.decision && <p>Close decision · {row.decision.replaceAll("-", " ")}</p>}
      <Button
        ref={trigger}
        aria-expanded={closing}
        size="sm"
        variant="ghost"
        className={control}
        onClick={() => {
          if (closing) cancel();
          else setClosing(true);
        }}
      >
        Review closure for {row.project}
      </Button>
      {closing && (
        <section
          aria-labelledby={label}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              cancel();
            }
          }}
        >
          <h5 ref={title} tabIndex={-1} id={label}>
            Close {row.work?.key ?? row.project}?
          </h5>
          <p>{row.obligations.length} outstanding. Nothing is dismissed automatically.</p>
          {row.work ? (
            <Button
              size="sm"
              variant="ghost"
              className={control}
              onClick={() =>
                navigate.toPluginPanel("tasks", {
                  subPath: "work/all?item=" + encodeURIComponent(row.work!.key),
                })
              }
            >
              Review assignment and closure in Work · {row.work.key}
            </Button>
          ) : (
            <p>Assignment and closure require a linked task.</p>
          )}
          <div className="flex flex-wrap gap-2">
            {(["keep", "take-over", "close-after-settlement"] as const).map((choice) => (
              <Button
                key={choice}
                size="sm"
                variant="soft"
                className={control}
                disabled={
                  busy ||
                  !!row.held ||
                  (choice === "take-over" && !row.canTakeOver) ||
                  (choice === "close-after-settlement" && !row.canClose)
                }
                onClick={() => send({ ...reviewed, kind: "disposition", choice })}
              >
                {choice === "keep"
                  ? "Keep open"
                  : choice === "take-over"
                    ? "Take over"
                    : "Close after settlement"}
              </Button>
            ))}
            <Button size="sm" variant="ghost" className={control} onClick={cancel}>
              Cancel
            </Button>
          </div>
        </section>
      )}
    </section>
  );
}

type Panel =
  | { phase: "closed" }
  | { phase: "loading" }
  | { phase: "ready"; rows: FollowDetail[] }
  | { phase: "sending"; rows: FollowDetail[] }
  | { phase: "error" };

export function PrivateFollowUp(pull: Pull) {
  const navigate = experimental_useAppNavigate();
  const rpc = useRpc<typeof followContract>();
  const [state, setState] = useState<Panel>({ phase: "closed" });
  const pending = state.phase === "loading" || state.phase === "sending";

  async function send(command: FollowCommand) {
    if (pending) return;
    setState(
      state.phase === "ready" ? { phase: "sending", rows: state.rows } : { phase: "loading" },
    );

    try {
      const { rows } = await rpc.call("reviewFollowUp", { ...pull, command });
      setState({ phase: "ready", rows });
    } catch {
      setState({ phase: "error" });
    }
  }

  return (
    <div className="space-y-2 text-xs">
      <Button
        size="sm"
        variant="ghost"
        className={control}
        disabled={pending}
        onClick={() => void send({ kind: "status" })}
      >
        {state.phase === "closed" ? "Private follow-up" : "Refresh private follow-up"}
      </Button>
      <p role="status">
        {pending
          ? "Checking…"
          : state.phase === "error"
            ? "Follow-up unavailable. Refresh in a verified owner session before retrying."
            : state.phase === "ready"
              ? state.rows.length
                ? "Private review updated."
                : "In Bots, allow review comments for the same account and pull request as your check watch."
              : ""}
      </p>
      {"rows" in state &&
        state.rows.map((row) => (
          <FollowCard
            key={row.watchId + row.head}
            pull={pull}
            navigate={navigate}
            row={row}
            busy={pending}
            send={send}
          />
        ))}
    </div>
  );
}
