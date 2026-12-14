import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Button } from "@/components/ui/button";
import { FIELD_FOCUS_RING_CLASS } from "@/components/ui/focus-ring";
import type { Mandate } from "./policy.js";
import type { Preview } from "./preview.js";
import type { Change, discoveryControls, Rule } from "./store.js";

type Proposal = ReturnType<ReturnType<typeof discoveryControls>["review"]>;

export type DiscoveryPanelProps = {
  draft: Mandate;
  lunaBinding?: string | null;
  availableSources?: Mandate["sources"];
  current: Rule | null;
  example: Preview;
  weekly: Mandate["weekly"];
  activity: {
    lastAt: number | null;
    status: string;
    reads: number;
    starts: number;
    remaining: number | null;
    reset: number | null;
    coverage: string[];
    evidence: string[];
    owners: string[];
    held: boolean;
  } | null;
  review(change: Change, draft: Mandate): Promise<Proposal>;
  apply(proposal: Proposal, weeklyKey: string | null): Promise<void>;
  once(draft: Mandate): Promise<Preview>;
  checkAccess(): void;
  openRun(id: string): void;
};

type View =
  | { kind: "detail" }
  | { kind: "example" | "once"; result: Preview }
  | { kind: "review"; proposal: Proposal; confirmed: boolean }
  | { kind: "busy" }
  | { kind: "failed"; uncertain: boolean };

const action =
  "h-auto min-h-7 max-w-full whitespace-normal py-1 pointer-coarse:min-h-11";

const captions: Record<Change, string> = {
  save: "Save disabled rule",
  enable: "Enable discovery",
  replace: "Approve changes",
  pause: "Pause discovery",
  stop: "Stop discovery",
};

function date(at: number, timezone: string) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: timezone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(at);
}

function Summary({ m, dates }: { m: Mandate; dates: number[] }) {
  return (
    <div className="space-y-2">
      <strong>{m.goal}</strong>
      <p>
        {m.mode === "luna"
          ? "Include in Luna’s private brief"
          : "Private bot review only"}
      </p>
      <p>{m.success}</p>
      <p>
        {m.botId} · Private to {m.ownerId} · Skip empty digests
      </p>
      <p>{m.questions.join(" · ")}</p>
      <ul>
        {m.sources.map((s) => (
          <li key={s.id}>
            {s.projectId} · {s.operation} · {s.filter} · {s.fields.join(", ")}
          </li>
        ))}
      </ul>
      {m.exclusions.length > 0 && <p>Excluded · {m.exclusions.join(", ")}</p>}
      <p>
        {m.cron === "0 9 * * 1-5"
          ? "Weekdays at 09:00"
          : m.cron === "0 9,12 * * 1-5"
            ? "Weekdays at 09:00 and 12:00"
            : m.cron}{" "}
        · {m.timezone} · Skip missed runs
      </p>
      {dates.length > 0 && (
        <ol aria-label="Next three checks">
          {dates.map((at) => (
            <li key={at}>{date(at, m.timezone)}</li>
          ))}
        </ol>
      )}
      <p>
        Up to {m.caps.reads} reads in {m.caps.minutes} minutes ·{" "}
        {m.weekly ? "One weekly model start per project" : "No model starts"}
      </p>
      {m.weekly && (
        <p>
          {m.weekly.question} ·{" "}
          {
            [
              "Sunday",
              "Monday",
              "Tuesday",
              "Wednesday",
              "Thursday",
              "Friday",
              "Saturday",
            ][m.weekly.weekday]
          }{" "}
          · Included Codex · {m.weekly.model} · {m.weekly.account.accountId} ·{" "}
          {m.weekly.account.accountRevision} · {m.weekly.hostId} · Up to{" "}
          {m.caps.startsPerAssignment} daily starts per assignment and{" "}
          {m.caps.startsPerWorkspace} across the workspace
        </p>
      )}
      <p>
        {m.quiet
          ? `Quiet hours ${String(m.quiet.start).padStart(2, "0")}:00–${String(m.quiet.end).padStart(2, "0")}:00`
          : "No quiet hours"}
        {m.immediate.length > 0 &&
          ` · Immediate alerts for ${m.immediate.join(", ")}`}
      </p>
    </div>
  );
}

function Results({ result, sample }: { result: Preview; sample: boolean }) {
  return (
    <>
      <p>
        {sample
          ? "Example only. No live checks, deliveries or saved progress."
          : "Private result. Your schedules are unchanged."}
      </p>
      <p>{result.reads} reads · No model calls, edits or outgoing posts</p>
      {sample && (
        <p>
          Routine limits · {result.maxReads} reads · {result.starts} model
          starts per project
        </p>
      )}
      {result.proposals.map((query, i) => (
        <p key={i}>
          {query.operation} · {query.filter} · Up to {query.limit} reads
        </p>
      ))}
      {result.omissions.length > 0 && (
        <p>
          Incomplete coverage · Could not check {result.omissions.join(", ")}
        </p>
      )}
      {result.reasons.map((item, i) => (
        <p key={i}>
          {item.fact} · {item.reason}
          {item.missingRead && ` · Review access to ${item.missingRead}`}
        </p>
      ))}
      {result.delivery === "empty" && !result.omissions.length && (
        <p>No changes found.</p>
      )}
      {sample && result.delivery !== "empty" && (
        <p>
          {result.delivery === "quiet"
            ? "The digest would wait until quiet hours end."
            : "Would send one private digest."}
        </p>
      )}
    </>
  );
}

export function DiscoveryPanel(props: DiscoveryPanelProps) {
  const { workspaceId, botId, ownerId, roleRevision, sources } = props.draft;

  const scope = JSON.stringify([
    workspaceId,
    botId,
    ownerId,
    roleRevision,
    sources,
    props.lunaBinding,
    props.availableSources,
    props.current?.id,
    props.current?.version,
  ]);

  return <DiscoveryReview key={scope} {...props} />;
}

function DiscoveryReview(props: DiscoveryPanelProps) {
  const { current, activity } = props;
  const [view, setView] = useState<View>({ kind: "detail" });
  const [cron, setCron] = useState(props.draft.cron);
  const [weekly, setWeekly] = useState(props.draft.weekly);
  const [error, setError] = useState(false);
  const schedule = useRef<HTMLSelectElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<string | null>(null);
  const actions = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  const title = useId();
  const eligible = props.availableSources ?? props.draft.sources;

  const [selected, select] = useState(() =>
    props.draft.sources.map((s) => s.id),
  );

  const [luna, setLuna] = useState(props.draft.mode === "luna");

  const draft: Mandate = {
    ...props.draft,
    cron,
    weekly,
    sources: eligible.filter((s) => selected.includes(s.id)),
    mode: luna ? "luna" : "specialist",
    lunaBinding: luna ? (props.lunaBinding ?? undefined) : undefined,
  };

  const incomplete = !draft.sources.length || (luna && !props.lunaBinding);

  const shown = current?.mandate ?? draft;
  const timezone = shown.timezone;
  const locked = current?.state === "stopping" || activity?.held;
  const detail = view.kind === "detail";

  const name =
    view.kind === "review"
      ? captions[view.proposal.change]
      : view.kind === "example"
        ? "Dry run"
        : view.kind === "once"
          ? "One-time check"
          : view.kind === "busy"
            ? "Checking…"
            : view.kind === "failed"
              ? "Check the routine"
              : current
                ? `Discovery · ${current.state}`
                : "Look for new work";

  useLayoutEffect(() => {
    if (detail) {
      if (opener.current) {
        const source = actions.current?.querySelector<HTMLButtonElement>(
          `[data-action="${opener.current}"]`,
        );

        (source ?? heading.current)?.focus();
        opener.current = null;
      }
    } else heading.current?.focus();
  }, [detail, view.kind]);

  useLayoutEffect(
    () => () => {
      request.current++;
    },
    [],
  );

  function cancel() {
    request.current++;
    setView({ kind: "detail" });
  }

  function escape(event: KeyboardEvent) {
    if (
      event.key !== "Escape" ||
      detail ||
      view.kind === "busy" ||
      (view.kind === "failed" && view.uncertain)
    )
      return;

    if (
      event.target instanceof HTMLSelectElement ||
      event.target instanceof HTMLInputElement
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }

  async function load(fn: () => Promise<View>, mutation = false) {
    const token = ++request.current;
    setView({ kind: "busy" });

    try {
      const result = await fn();

      if (token === request.current) setView(result);
    } catch {
      if (token === request.current)
        setView({ kind: "failed", uncertain: mutation });
    }
  }

  function review(change: Change) {
    if (!cron) {
      setError(true);
      schedule.current?.focus();

      return;
    }

    if (detail) opener.current = change;
    const input = change === "save" || change === "replace" ? draft : shown;
    void load(async () => ({
      kind: "review",
      proposal: await props.review(change, input),
      confirmed: false,
    }));
  }

  const stopping =
    view.kind === "review" &&
    (view.proposal.change === "pause" || view.proposal.change === "stop");

  const needsWeekly =
    view.kind === "review" && !stopping && !!view.proposal.weeklyKey;

  return (
    <section
      aria-labelledby={title}
      onKeyDown={escape}
      className="min-w-0 space-y-3 text-sm text-foreground [overflow-wrap:anywhere]"
    >
      <h3 ref={heading} id={title} tabIndex={-1} className="font-semibold">
        {name}
      </h3>
      <span role="status" className="sr-only">
        {view.kind === "busy" ? "Checking access" : current?.state}
      </span>
      {detail && (
        <>
          <Summary m={shown} dates={current ? [] : props.example.dates} />
          {current?.nextAt && (
            <p>Next check · {date(current.nextAt, timezone)}</p>
          )}
          {activity && (
            <>
              <p>
                Last check ·{" "}
                {activity.lastAt ? date(activity.lastAt, timezone) : "None"} ·{" "}
                {activity.status}
              </p>
              <p>
                {activity.reads} reads used · {activity.starts} starts used ·{" "}
                {activity.remaining ?? "Unknown"} remaining
                {activity.reset && ` · Reset ${date(activity.reset, timezone)}`}
              </p>
              {activity.evidence.map((line, i) => (
                <p key={i}>{line}</p>
              ))}
              {activity.owners.map((id) => (
                <Button
                  variant="link"
                  key={id}
                  className={action}
                  onClick={() => props.openRun(id)}
                >
                  View active run {id}
                </Button>
              ))}
              {activity.coverage.length > 0 && (
                <>
                  <p>Incomplete coverage · {activity.coverage.join(", ")}</p>
                  <Button
                    className={action}
                    variant="outline"
                    onClick={props.checkAccess}
                  >
                    Check access
                  </Button>
                </>
              )}
            </>
          )}
          {locked && (
            <p>
              Waiting for confirmation. Review the current receipt before trying
              again.
            </p>
          )}
        </>
      )}
      <details hidden={!detail}>
        <summary
          className={`cursor-pointer py-2 pointer-coarse:min-h-11 ${FIELD_FOCUS_RING_CLASS}`}
        >
          Timing and limits
        </summary>
        {eligible.map((s) => (
          <label key={s.id} className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={selected.includes(s.id)}
              disabled={locked}
              onChange={(e) =>
                select(
                  e.target.checked
                    ? [...selected, s.id]
                    : selected.filter((id) => id !== s.id),
                )
              }
            />
            {s.projectId} · {s.operation} · Up to {s.maxReads} reads · Fresh for{" "}
            {s.freshnessMinutes} minutes · Access ends{" "}
            {date(s.expiresAt, timezone)}
          </label>
        ))}
        {!draft.sources.length && (
          <p role="status">Select a current source or check access.</p>
        )}
        {(props.lunaBinding || luna) && (
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={luna}
              disabled={locked || (!luna && !props.lunaBinding)}
              onChange={(e) => setLuna(e.target.checked)}
            />
            Include in Luna’s private brief
          </label>
        )}
        {luna && !props.lunaBinding && (
          <p role="status">
            Restore Luna’s access to scheduled jobs or remove Luna from this
            routine.
          </p>
        )}
        <label className="block">
          Proposed schedule
          <select
            ref={schedule}
            value={cron}
            disabled={locked}
            aria-invalid={error}
            className={`block min-h-7 w-full rounded-md border border-input bg-surface-raised pointer-coarse:min-h-11 ${FIELD_FOCUS_RING_CLASS}`}
            onChange={(event) => {
              setCron(event.target.value);
              setError(false);
            }}
          >
            <option value="0 9 * * 1-5">Weekdays at 09:00</option>
            <option value="0 9,12 * * 1-5">Weekdays at 09:00 and 12:00</option>
            {!["0 9 * * 1-5", "0 9,12 * * 1-5"].includes(props.draft.cron) && (
              <option value={props.draft.cron}>{props.draft.cron}</option>
            )}
          </select>
        </label>
        {error && <p role="alert">Choose a schedule.</p>}
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={!!weekly}
            disabled={locked || (!weekly && !props.weekly)}
            onChange={(e) => setWeekly(e.target.checked ? props.weekly : null)}
          />
          Weekly exploratory review
        </label>
        {!props.weekly && <p>Verify included capacity to add weekly review.</p>}
      </details>
      {detail && locked && current?.state === "active" && (
        <Button
          className={action}
          variant="outline"
          onClick={() => review("stop")}
        >
          Stop discovery
        </Button>
      )}
      {detail && !locked && (
        <div ref={actions} className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            className={action}
            data-action="example"
            onClick={() => {
              opener.current = "example";
              setView({ kind: "example", result: props.example });
            }}
          >
            Preview with example
          </Button>
          <Button
            variant="outline"
            className={action}
            disabled={incomplete}
            data-action="once"
            onClick={() => {
              opener.current = "once";
              void load(
                async () => ({
                  kind: "once",
                  result: await props.once({ ...draft, weekly: null }),
                }),
                true,
              );
            }}
          >
            Use once
          </Button>
          <Button
            className={action}
            disabled={incomplete}
            data-action={current ? "replace" : "save"}
            onClick={() => review(current ? "replace" : "save")}
          >
            {current ? "Review changes" : "Review routine"}
          </Button>
          {current && current.state !== "active" && (
            <Button
              className={action}
              variant="outline"
              data-action="enable"
              onClick={() => review("enable")}
            >
              {current.state === "paused"
                ? "Review before resuming"
                : "Review before enabling"}
            </Button>
          )}
          {current?.state === "active" &&
            (["pause", "stop"] as const).map((c) => (
              <Button
                key={c}
                className={action}
                variant="outline"
                data-action={c}
                onClick={() => review(c)}
              >
                {captions[c]}
              </Button>
            ))}
        </div>
      )}
      {(view.kind === "example" || view.kind === "once") && (
        <>
          <Results result={view.result} sample={view.kind === "example"} />
          <div className="flex flex-wrap gap-2">
            {view.kind === "example" && (
              <Button
                className={action}
                onClick={() => review(current ? "replace" : "save")}
              >
                Review routine
              </Button>
            )}
            <Button className={action} variant="outline" onClick={cancel}>
              Back
            </Button>
          </div>
        </>
      )}
      {view.kind === "review" && (
        <>
          {view.proposal.change === "replace" && view.proposal.current && (
            <>
              <strong>
                Current · {date(view.proposal.current.changedAt, timezone)}
              </strong>
              <Summary
                m={view.proposal.current.mandate}
                dates={
                  view.proposal.current.nextAt
                    ? [view.proposal.current.nextAt]
                    : []
                }
              />
              <strong>
                Proposed · {date(view.proposal.reviewedAt, timezone)}
              </strong>
            </>
          )}
          <Summary
            m={view.proposal.mandate}
            dates={stopping ? [] : view.proposal.dates}
          />
          {stopping && (
            <p>
              Cancel pending checks and request a stop for this routine only.
              Other jobs keep running.
            </p>
          )}
          {view.proposal.change === "enable" && (
            <p>Start at the next check. Missed runs stay skipped.</p>
          )}
          {needsWeekly && (
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                checked={view.confirmed}
                onChange={(e) =>
                  setView({ ...view, confirmed: e.target.checked })
                }
              />
              Confirm this account, weekly schedule and cap
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              className={action}
              disabled={needsWeekly && !view.confirmed}
              onClick={() =>
                void load(async () => {
                  await props.apply(
                    view.proposal,
                    view.confirmed ? view.proposal.weeklyKey : null,
                  );

                  return { kind: "detail" };
                }, true)
              }
            >
              {captions[view.proposal.change]}
            </Button>
            <Button variant="outline" className={action} onClick={cancel}>
              Cancel
            </Button>
          </div>
        </>
      )}
      {view.kind === "failed" && (
        <>
          <p>
            {view.uncertain
              ? "Outcome unknown. Reopen this routine to check the receipt."
              : "Review unavailable. Check source access and the latest settings."}
          </p>
          {!view.uncertain && (
            <Button className={action} variant="outline" onClick={cancel}>
              Back
            </Button>
          )}
        </>
      )}
    </section>
  );
}
