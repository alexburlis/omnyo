import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type {
  ScheduleReview,
  ScheduleRecovery,
  ScheduleAccess,
  ScheduleDraft,
  ScheduleControl,
  ScheduleStatus,
  ScheduleTarget,
  ScheduleJob,
  scheduleContract,
} from "./bot-schedule-contract.js";
import type { AutomationDetailResponse } from "./rpc-types.js";

type PanelProps = {
  projectId: string;
  job?: AutomationDetailResponse;
  assignmentId?: string;
  attachments?: ScheduleAccess["dependencies"];
  question?: string;
  scheduleOnly?: () => void;
};

type View =
  | { kind: "closed" }
  | { kind: "loading" }
  | { kind: "settings" }
  | { kind: "preview"; review: ScheduleReview }
  | { kind: "status"; status: ScheduleStatus };

function Summary({ review: r }: { review: ScheduleReview }) {
  const { access: a, draft: d } = r;

  return (
    <section className="space-y-2">
      <p>Current · {r.current}</p>
      <p>
        Proposed · {a.name} · {a.project} · {a.ceiling} · role {a.roleRevision}
      </p>
      <p>{r.summary}</p>
      {r.activeRun && (
        <p>
          The current run stays with {r.name}. The change waits for it to
          finish. Only one schedule will run.
        </p>
      )}
      <p>
        Host {a.hostId} ·{" "}
        {a.model
          ? `${a.model.providerId} / ${a.model.model} · ${a.model.reasoningLevel} · ${a.model.accountId} · included usage only · ${a.model.cap} starts per day`
          : "No model calls"}
      </p>
      {r.check && (
        <p>
          Read {r.check.inputId} with {r.check.executable}{" "}
          {r.check.args.join(" ")} · script {r.check.scriptDigest} ·{" "}
          {r.check.timeoutMs} ms maximum
        </p>
      )}
      <p>
        {d.delivery === "home"
          ? "Private reply"
          : d.delivery === "silent"
            ? "Silent success · failures in history"
            : "Private history"}{" "}
        · {a.destination} · {a.audience}
      </p>
      {d.source.kind === "ask" &&
        d.source.attachments.map((item) => (
          <p key={item.id}>
            {item.id} · {item.revision} · Access will be checked again before
            delivery.
          </p>
        ))}
      <p>
        {r.trigger.triggerType === "schedule" ? r.trigger.cron : "Once"} ·{" "}
        {d.timezone} ·{" "}
        {d.missed === "ask"
          ? "Ask about missed checks"
          : d.missed === "skip"
            ? "Skip missed checks"
            : "Run only the latest missed check"}{" "}
        · expires after {d.maxAgeMs / 60000} minutes
      </p>
      <ol>
        {r.dates.map((o) => (
          <li key={o.at}>
            {o.local.replace("T", " ")} · UTC{o.offset} ·{" "}
            {new Date(o.at).toISOString().slice(0, 16).replace("T", " ")} UTC
          </li>
        ))}
      </ol>
    </section>
  );
}

export function BotSchedulePanel({
  projectId,
  job,
  assignmentId,
  attachments = [],
  question = "",
  scheduleOnly,
}: PanelProps) {
  const rpc = useRpc<typeof scheduleContract>();
  const [view, setView] = useState<View>({ kind: "closed" });

  const [targets, setTargets] = useState<(ScheduleTarget & { name: string })[]>(
    [],
  );

  const [jobs, setJobs] = useState<ScheduleJob[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [rows, setRows] = useState<ScheduleStatus[]>([]);
  const [recovery, setRecovery] = useState<ScheduleRecovery[]>([]);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [ask, setAsk] = useState(!job);
  const [editing, setEditing] = useState<ScheduleStatus | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const active = useRef(0);
  useEffect(() => {
    if (view.kind === "closed") {
      if (active.current > 0) opener.current?.focus();

      return;
    }

    title.current?.focus();
  }, [view]);
  useEffect(
    () => () => {
      active.current++;
    },
    [],
  );

  function close() {
    active.current++;
    setPending(false);
    setView({ kind: "closed" });
    setMessage("");
  }

  async function request(task: () => Promise<View>, mutation = false) {
    const version = ++active.current;
    setMessage("");
    setPending(true);

    try {
      const next = await task();

      if (version === active.current) {
        setUncertain(false);
        setView(next);
      }
    } catch (error) {
      if (version !== active.current) return;

      if (mutation) setUncertain(true);
      setMessage(
        mutation
          ? "Check the saved schedule before trying again."
          : error instanceof Error
            ? error.message
            : "Unable to check access.",
      );
      form.current
        ?.querySelector<HTMLElement>(":invalid, input:not([type=hidden])")
        ?.focus();
    } finally {
      if (version === active.current) setPending(false);
    }
  }

  async function fetchSchedules(): Promise<View> {
    const result = await rpc.call("bot_schedule_list", {
      projectId,
      ...(!ask && job ? { automationId: job.id } : {}),
      ...(assignmentId ? { assignmentId } : {}),
    });

    setTargets(result.targets);
    setJobs(result.jobs);
    setRows(result.schedules);
    setRecovery(result.recovery);
    setEditing(null);
    setSelectedId("");

    const match = result.schedules.find((row) => row.automationId === job?.id);

    if (match && !ask) return { kind: "status", status: match };

    return { kind: "settings" };
  }

  function load() {
    setView({ kind: "loading" });
    void request(fetchSchedules);
  }

  function recover(item: ScheduleRecovery) {
    const { action, automationId, revision } = item;

    if (action === "review") {
      setAsk(false);
      setEditing(null);
      setSelectedId(automationId);
      setMessage(
        "Review the current grant and schedule. Past results stay private.",
      );

      return;
    }

    void request(async () => {
      await rpc.call("bot_schedule_control", {
        projectId,
        automationId,
        revision,
        action,
        requestId: crypto.randomUUID(),
      });
      const next = await fetchSchedules();
      setMessage(
        action === "cancel"
          ? "Pending request cancelled."
          : action === "pause"
            ? "Schedule paused."
            : "Receipt confirmed. No new work started.",
      );

      return next;
    }, true);
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const get = (name: string) => String(data.get(name) ?? "").trim();
    const target = targets[Number(get("target"))];

    if (!target) return;

    const draft: ScheduleDraft = {
      target: {
        projectId,
        assignmentId: target.assignmentId,
        generation: target.generation,
      },
      source: ask
        ? {
            kind: "ask",
            local: get("local"),
            question: get("question"),
            attachments:
              editing?.review.draft.source.kind === "ask"
                ? editing.review.draft.source.attachments
                : attachments,
            ...(editing ? { replace: editing.automationId } : {}),
          }
        : {
            kind: "job",
            automationId: job?.id ?? get("job"),
            ...(get("cron") ? { cron: get("cron") } : {}),
            ...(get("check") ? { precheckId: get("check") } : {}),
          },
      timezone: get("zone"),
      missed:
        get("missed") === "ask"
          ? "ask"
          : get("missed") === "latest-once"
            ? "latest-once"
            : "skip",
      delivery:
        get("delivery") === "home"
          ? "home"
          : get("delivery") === "silent"
            ? "silent"
            : "history",
      maxAgeMs: Number(get("age")) * 60000,
      ...(get("input") ? { inputId: get("input") } : {}),
    };

    void request(async () => ({
      kind: "preview",
      review: await rpc.call("bot_schedule_preview", draft),
    }));
  }

  function control(status: ScheduleStatus, action: ScheduleControl["action"]) {
    void request(async () => {
      const result = await rpc.call("bot_schedule_control", {
        projectId,
        automationId: status.automationId,
        revision: status.review.revision,
        requestId: crypto.randomUUID(),
        action,
        ...(status.runs[0] ? { runId: status.runs[0].id } : {}),
      });

      if (!result) {
        setMessage(
          "Still standalone. The schedule and current run are unchanged.",
        );
        setRows([]);

        return { kind: "settings" };
      }

      return { kind: "status", status: result };
    }, true);
  }

  const status = view.kind === "status" ? view.status : null;
  const last = status?.runs[0];
  const prior = editing?.review;
  const old = prior?.draft.source;
  const selectedJob = jobs.find((j) => j.id === selectedId);
  const trigger = prior?.trigger ?? job?.trigger ?? selectedJob?.trigger;

  const script =
    (prior?.mode ?? job?.execution.mode ?? selectedJob?.mode) === "script";

  return (
    <section
      className="min-w-0 max-w-full space-y-3 text-sm [overflow-wrap:anywhere] [&_fieldset]:min-w-0 [&_button]:max-w-full [&_button]:h-auto [&_button]:whitespace-normal [&_input]:min-w-0 [&_input]:max-w-full [&_input]:min-h-11 md:[&_input]:min-h-7 [&_summary]:min-h-11 md:[&_summary]:min-h-7 [&_button]:min-h-11 md:[&_button]:min-h-7 [&_select]:min-h-11 md:[&_select]:min-h-7 [&_select]:max-w-full [&_select]:rounded-md [&_select]:bg-background"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || view.kind === "closed") return;
        e.stopPropagation();
        e.preventDefault();

        if (view.kind === "preview") setView({ kind: "settings" });
        else close();
      }}
    >
      <Button
        type="button"
        variant="outline"
        ref={opener}
        hidden={view.kind !== "closed"}
        onClick={load}
      >
        {job ? "Bot schedule" : "Schedules and Ask later"}
      </Button>
      <div hidden={view.kind === "closed"} className="space-y-3">
        <h3 ref={title} tabIndex={-1} className="font-medium">
          {view.kind === "preview"
            ? ask
              ? "Ask once?"
              : "Attach " + view.review.name + "?"
            : status
              ? status.phase === "handover"
                ? "The current run is finishing"
                : status.phase === "cancelled"
                  ? "Question cancelled"
                  : status.review.name + " · " + status.phase
              : "Review a schedule"}
        </h3>
        <p role="status">{pending ? "Checking…" : message}</p>
        {(uncertain || view.kind === "loading") && (
          <Button disabled={pending} onClick={load}>
            Check saved schedule
          </Button>
        )}
        {status && (
          <>
            <p>
              {status.review.access.name} · {status.review.access.project} ·{" "}
              {status.review.access.destination}
            </p>
            {status.next && (
              <p>
                Next · {status.next.local.replace("T", " ")}{" "}
                {status.next.timezone} UTC{status.next.offset}
              </p>
            )}
            {last && (
              <p>
                {last.phase} · {last.reason ?? last.receipt} ·{" "}
                {new Date(last.intended).toISOString()}
              </p>
            )}
            {last?.result && (
              <p className="whitespace-pre-wrap">
                {last.delivered && "Delivered to private home · "}
                {last.result}
              </p>
            )}
            {status.runs.length > 0 && (
              <details>
                <summary>Run history</summary>
                {status.runs.map((r) => (
                  <article key={r.id}>
                    <p>
                      {r.id} · {r.phase} · {r.reason}
                    </p>
                    <p>
                      Scheduled {new Date(r.intended).toISOString()} · Admitted{" "}
                      {r.admitted
                        ? new Date(r.admitted).toISOString()
                        : "Pending"}{" "}
                      · Started{" "}
                      {r.started
                        ? new Date(r.started).toISOString()
                        : "No start"}
                    </p>
                    {r.result && (
                      <p className="whitespace-pre-wrap">{r.result}</p>
                    )}
                  </article>
                ))}
              </details>
            )}
            <details>
              <summary>Reviewed settings</summary>
              <Summary review={status.review} />
            </details>
            <fieldset
              disabled={pending || uncertain}
              className="flex flex-wrap gap-2"
            >
              {status.phase === "handover" ? (
                <>
                  <p>
                    Only one schedule remains. {status.review.name} owns the
                    current run.
                  </p>
                  <Button onClick={load}>Check run status</Button>
                  <Button
                    variant="outline"
                    onClick={() => control(status, "cancel")}
                  >
                    Cancel change
                  </Button>
                </>
              ) : status.phase === "active" || status.phase === "paused" ? (
                <>
                  {status.review.draft.source.kind === "ask" && !last ? (
                    <Button
                      variant="outline"
                      onClick={() => control(status, "cancel")}
                    >
                      Cancel question
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      onClick={() =>
                        control(
                          status,
                          status.phase === "active" ? "pause" : "resume",
                        )
                      }
                    >
                      {status.phase === "active"
                        ? "Pause schedule"
                        : "Resume schedule"}
                    </Button>
                  )}
                  {(!last ||
                    [
                      "succeeded",
                      "failed",
                      "unmet",
                      "silent",
                      "skipped",
                    ].includes(last.phase)) && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        setEditing(status);
                        setAsk(status.review.draft.source.kind === "ask");
                        setView({ kind: "settings" });
                      }}
                    >
                      Review changes
                    </Button>
                  )}
                  {last?.phase === "approval" && (
                    <Button onClick={() => control(status, "approve")}>
                      Approve missed check
                    </Button>
                  )}
                  {last &&
                    [
                      "running",
                      "dispatching",
                      "ready",
                      "checked",
                      "delivering",
                    ].includes(last.phase) && (
                      <Button onClick={() => control(status, "reconcile")}>
                        Check original receipt
                      </Button>
                    )}
                  {status.phase === "active" &&
                    status.review.trigger.triggerType === "schedule" &&
                    last &&
                    [
                      "succeeded",
                      "failed",
                      "unmet",
                      "silent",
                      "skipped",
                    ].includes(last.phase) && (
                      <>
                        <Button
                          variant="outline"
                          onClick={() => control(status, "again")}
                        >
                          Run again
                        </Button>
                        {status.review.check &&
                          status.review.mode !== "script" && (
                            <Button
                              variant="outline"
                              onClick={() => control(status, "bypass")}
                            >
                              Run again without the check
                            </Button>
                          )}
                      </>
                    )}
                </>
              ) : null}
              <Button
                variant="outline"
                onClick={() => {
                  setEditing(null);
                  setAsk(true);
                  setView({ kind: "settings" });
                }}
              >
                Ask later
              </Button>
            </fieldset>
          </>
        )}
        <div hidden={view.kind !== "settings"}>
          {recovery.map((item) => (
            <div key={item.automationId} className="space-y-1">
              <p>
                Access changed for {item.automationId}. Private details are
                hidden.
              </p>
              <Button
                disabled={pending || uncertain}
                variant="outline"
                onClick={() => recover(item)}
              >
                {item.action === "cancel"
                  ? "Cancel pending request"
                  : item.action === "pause"
                    ? "Pause schedule"
                    : item.action === "reconcile"
                      ? "Check original receipt"
                      : "Review paused schedule"}
              </Button>
            </div>
          ))}
          {rows.map((row) => (
            <Button
              variant="ghost"
              key={row.automationId}
              onClick={() => setView({ kind: "status", status: row })}
            >
              {row.review.name} · {row.phase} ·{" "}
              {row.next?.local ?? row.automationId}
            </Button>
          ))}
          {targets.length === 0 ? (
            <p>
              Review access in the bot’s project before attaching a schedule.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    setAsk(false);
                    setEditing(null);
                  }}
                >
                  Attach existing job
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setAsk(true);
                    setEditing(null);
                  }}
                >
                  Ask later
                </Button>
                {(job || scheduleOnly) && !editing && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      close();
                      scheduleOnly?.();
                    }}
                  >
                    Schedule only
                  </Button>
                )}
              </div>
              <form
                key={
                  editing?.review.revision ??
                  (ask ? "new" : "schedule-" + selectedId)
                }
                className="space-y-2"
                ref={form}
                onSubmit={submit}
              >
                <fieldset
                  className="grid min-w-0 gap-2"
                  disabled={pending || uncertain}
                >
                  <label>
                    Recipient{" "}
                    <select
                      name="target"
                      defaultValue={Math.max(
                        0,
                        targets.findIndex(
                          (t) =>
                            t.assignmentId ===
                            prior?.access.target.assignmentId,
                        ),
                      )}
                    >
                      {targets.map((t, i) => (
                        <option key={t.assignmentId} value={i}>
                          {t.name} · {projectId}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Time zone
                    <Input
                      required
                      name="zone"
                      key={selectedId}
                      defaultValue={
                        prior?.draft.timezone ??
                        (trigger?.triggerType === "schedule"
                          ? trigger.timezone
                          : Intl.DateTimeFormat().resolvedOptions().timeZone)
                      }
                    />
                  </label>
                  {ask ? (
                    <>
                      <label>
                        Question
                        <Textarea
                          name="question"
                          required
                          maxLength={16384}
                          defaultValue={
                            old?.kind === "ask" ? old.question : question
                          }
                        />
                      </label>
                      <label>
                        Local date and time
                        <Input
                          name="local"
                          type="datetime-local"
                          required
                          defaultValue={
                            old?.kind === "ask" ? old.local : undefined
                          }
                        />
                      </label>
                    </>
                  ) : (
                    <>
                      {!job && !editing ? (
                        <label>
                          Existing job
                          <select
                            name="job"
                            required
                            value={selectedId}
                            onChange={(e) => setSelectedId(e.target.value)}
                          >
                            <option value="">Select a job</option>
                            {jobs.map((j) => (
                              <option key={j.id} value={j.id}>
                                {j.name} · {j.mode}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <>
                          <p>{job?.name ?? prior?.name}</p>
                          <input
                            type="hidden"
                            name="job"
                            value={editing?.automationId ?? job?.id ?? ""}
                          />
                        </>
                      )}
                      {trigger?.triggerType === "schedule" && (
                        <label>
                          Schedule
                          <Input
                            key={selectedId}
                            name="cron"
                            required
                            defaultValue={trigger.cron}
                          />
                        </label>
                      )}
                      {!script && (
                        <label>
                          Optional precheck
                          <select
                            name="check"
                            defaultValue={
                              old?.kind === "job" ? old.precheckId : ""
                            }
                          >
                            <option value="">No precheck</option>
                            {jobs
                              .filter((j) => j.mode === "script")
                              .map((j) => (
                                <option key={j.id} value={j.id}>
                                  {j.name}
                                </option>
                              ))}
                          </select>
                        </label>
                      )}
                      <label>
                        Read-only input ID
                        <Input
                          name="input"
                          defaultValue={prior?.draft.inputId}
                          required={script}
                          placeholder="thread#msg=2"
                        />
                      </label>
                    </>
                  )}
                  <label>
                    Delivery{" "}
                    <select
                      name="delivery"
                      defaultValue={prior?.draft.delivery ?? "history"}
                    >
                      <option value="history">Private history</option>
                      <option value="home">Private home</option>
                      <option value="silent">Silent success</option>
                    </select>
                  </label>
                  <details>
                    <summary>Advanced</summary>
                    <label>
                      Missed checks{" "}
                      <select
                        name="missed"
                        defaultValue={prior?.draft.missed ?? "skip"}
                      >
                        <option value="skip">Skip</option>
                        <option value="latest-once">Latest once</option>
                        <option value="ask">Ask</option>
                      </select>
                    </label>
                    <label>
                      Maximum age in minutes
                      <Input
                        name="age"
                        type="number"
                        min={1}
                        max={1440}
                        required
                        defaultValue={
                          (prior?.draft.maxAgeMs ?? 86400000) / 60000
                        }
                      />
                    </label>
                  </details>
                  <Button type="submit">Review schedule</Button>
                </fieldset>
              </form>
            </>
          )}
        </div>
        {view.kind === "preview" && (
          <>
            <Summary review={view.review} />
            <Button
              disabled={pending || uncertain}
              onClick={() =>
                void request(
                  async () => ({
                    kind: "status",
                    status: await rpc.call("bot_schedule_confirm", {
                      revision: view.review.revision,
                      draft: view.review.draft,
                    }),
                  }),
                  true,
                )
              }
            >
              {ask ? "Schedule once" : "Attach schedule"}
            </Button>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => setView({ kind: "settings" })}
            >
              {ask ||
              editing ||
              recovery.some((r) => r.automationId === (selectedId || job?.id))
                ? "Cancel"
                : "Keep standalone"}
            </Button>
          </>
        )}
        <Button variant="ghost" onClick={close}>
          Close schedule review
        </Button>
      </div>
    </section>
  );
}
