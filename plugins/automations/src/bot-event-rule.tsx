import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  eventField,
  gateFamilies,
  maxGateLength,
  maxTestArgs,
  repositoryFile,
} from "./bot-event-fields.js";
import { experimental_useAppNavigate, useRpc } from "@omnyo/plugin-sdk/app";
import { usePendingRead } from "../use-pending-read.js";
import type {
  AccessRequest,
  botAccessContract,
} from "./bot-access-contract.js";
import { githubIntakeRequest } from "./bot-connector-request.js";
import { Button } from "@/components/ui/button";
import type {
  Options,
  WaitChoice,
  eventRpc,
  EventSource,
  sourceRpc,
  Level,
  RuleInput,
  RuleView,
  Target,
  Policy,
} from "./bot-event-contract.js";

function localDate(instant: number) {
  const d = new Date(instant);

  return new Date(instant - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, -1);
}

const labels = {
  notify: "Notify",
  investigate: "Investigate",
  fix: "Fix locally",
  draft: "Prepare a draft",
};

const effects = {
  notify: "Save a private finding. No model starts.",
  investigate: "Read the failed check and return one private report.",
  fix: "Make a local change in isolation and retain the patch and test results.",
  draft:
    "Drafts require a separate publication review. This rule cannot publish.",
};

const control =
  "min-h-7 min-w-0 max-w-full whitespace-normal rounded-md pointer-coarse:min-h-11 max-sm:min-h-11";

const date = (instant: number) => new Date(instant).toISOString();

function Details({ policy: p }: { policy: Policy }) {
  const f = p.filter;

  return (
    <div className="space-y-1">
      <p>
        {f.kind === "github" ? (
          <>
            GitHub · {f.repo} #{f.prNumber} · {f.head}
            <br />
            {f.name} failed or timed out on a ready pull request.
          </>
        ) : (
          <>
            Sentry · {f.organization} · Project {f.projectId} · Unresolved
            issues
          </>
        )}
      </p>
      <p>
        From the next verified event after enabling. Ignore events older than{" "}
        {p.maxAgeMs / 1000} seconds.
      </p>
      <p>
        Private return to {p.privateThreadId} · {p.audience}
      </p>
      <p>Rule ends {date(p.expiresAt)}</p>
      {p.wait && (
        <p>
          Wait until {date(p.wait.deadline)}. At the deadline the wait closes
          without starting work. Machine version {p.wait.versionId} · Run{" "}
          {p.wait.instanceId} · {p.wait.eventType}
        </p>
      )}
      {p.condition && (
        <p>
          Only when {p.condition.family} matches {p.condition.target}
        </p>
      )}
      {p.level !== "notify" && p.allowance && (
        <p>
          {p.allowance.model} on {p.allowance.hostId} · Daily limit of{" "}
          {p.allowance.projectDaily} starts here and{" "}
          {p.allowance.workspaceDaily} across the workspace.
        </p>
      )}
      {p.level === "fix" && p.edit && (
        <p>
          {p.edit.change} · Up to {p.edit.maxFiles} files in{" "}
          {p.edit.paths.join(", ")} · Tests{" "}
          {p.edit.tests.map((args) => JSON.stringify(args)).join(", ")}
        </p>
      )}
      <p>
        Connection {p.connection} · Account revision {p.accountRevision}
      </p>
      <p>No Work item, push or post.</p>
    </div>
  );
}

export function BotEventRules({
  target,
}: {
  target: Omit<Target, "triggerId">;
}) {
  const rpc = useRpc<typeof sourceRpc>();

  const [state, set] = useState<
    | { kind: "closed" | "loading" | "failed" }
    | {
        kind: "ready";
        sources: EventSource[];
        githubUnavailable: boolean;
        selected?: EventSource;
      }
  >({ kind: "closed" });

  async function load() {
    set({ kind: "loading" });

    try {
      set({
        kind: "ready",
        ...(await rpc.call("bot_event_sources", target)),
      });
    } catch {
      set({ kind: "failed" });
    }
  }

  return (
    <section aria-label="Private check rules" className="space-y-2">
      <Button
        variant="outline"
        className={control}
        disabled={state.kind === "loading"}
        onClick={() => void load()}
      >
        {state.kind === "closed"
          ? "Choose a source for a private rule"
          : "Refresh sources"}
      </Button>
      {state.kind === "failed" && (
        <p role="alert">
          Check the active assignment and source access. Existing rules have not
          changed.
        </p>
      )}
      {state.kind === "ready" && state.githubUnavailable && (
        <p role="alert">
          GitHub checks are unavailable. Check the GitHub plugin and refresh
          sources. You can still pause a saved rule.
        </p>
      )}
      {state.kind === "ready" &&
        (!state.sources.length ? (
          state.githubUnavailable ? null : (
            <p role="status">
              Watch an open pull request in GitHub or grant access to Sentry
              issue summaries. Allow background reads for this assignment.
            </p>
          )
        ) : (
          <>
            <label>
              Event source
              <select
                className={
                  control + " block w-full border border-input bg-background"
                }
                value={state.selected?.target.triggerId ?? ""}
                onChange={(e) => {
                  const source = state.sources.find(
                    (s) => s.target.triggerId === e.currentTarget.value,
                  );

                  set({
                    kind: "ready",
                    sources: state.sources,
                    githubUnavailable: state.githubUnavailable,
                    ...(source && { selected: source }),
                  });
                }}
              >
                <option value="">Select a source</option>
                {state.sources.map((s) => (
                  <option key={s.target.triggerId} value={s.target.triggerId}>
                    {s.repo}
                    {s.number !== null && " #" + s.number} · {s.name}
                  </option>
                ))}
              </select>
            </label>
            {state.selected && <BotEventRule target={state.selected.target} />}
          </>
        ))}
    </section>
  );
}

export function BotEventRule({ target }: { target: Target }) {
  const rpc = useRpc<
    typeof eventRpc & typeof sourceRpc & typeof botAccessContract
  >();

  const nav = experimental_useAppNavigate();

  return (
    <RuleReview
      key={JSON.stringify(target)}
      target={target}
      reviewIntake={async (request) => {
        const key = await rpc.call("bot_access_save", request);
        nav.toPluginPanel("automations", {
          subPath: [
            "access",
            key.projectId,
            key.operationId,
            key.revision,
          ].join("/"),
        });
      }}
      waits={() => rpc.call("bot_event_waits", target)}
      call={(input) => rpc.call("bot_event_rule", input)}
    />
  );
}

type Screen =
  | { kind: "loading" }
  | { kind: "ready"; view: RuleView }
  | { kind: "saving"; view: RuleView }
  | { kind: "unknown" };

export function RuleReview({
  target,
  call,
  waits,
  reviewIntake,
}: {
  reviewIntake?: (request: AccessRequest) => Promise<void>;
  waits?: () => Promise<WaitChoice[]>;
  target: Target;
  call: (input: RuleInput) => Promise<RuleView>;
}) {
  const [state, setState] = useState<Screen>({ kind: "loading" });
  const [selection, select] = useState<Level>();
  const [settings, setSettings] = useState<Options>();
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLSelectElement>(null);
  const refresh = useRef<HTMLButtonElement>(null);

  async function send(command: RuleInput["command"], options = settings) {
    const token = ++sequence.current;

    if (state.kind === "ready") setState({ kind: "saving", view: state.view });
    else setState({ kind: "loading" });

    try {
      const view = await call({
        ...target,
        command,
        ...(options && { options }),
      });

      if (token === sequence.current) setState({ kind: "ready", view });
    } catch {
      if (token === sequence.current) setState({ kind: "unknown" });
    }
  }

  const load = useEffectEvent(() => send({ kind: "view" }));
  useEffect(() => {
    void load();
  }, []);
  useLayoutEffect(() => {
    if (state.kind === "unknown") refresh.current?.focus();
    else if (state.kind === "ready") {
      if (sequence.current > 1) field.current?.focus();
      else heading.current?.focus();
    }
  }, [state]);

  if (state.kind === "loading")
    return <p role="status">Checking rule access…</p>;

  if (state.kind === "unknown")
    return (
      <div>
        <p role="status">
          Rule status unknown. Refresh before making another change.
        </p>
        <Button
          type="button"
          ref={refresh}
          className={control}
          onClick={() => void send({ kind: "view" })}
        >
          Refresh rule
        </Button>
      </div>
    );
  const v = state.view;
  const selected = selection ?? v.effective?.level ?? "investigate";
  const choice = v.choices.find((c) => c.level === selected);
  const busy = state.kind === "saving";

  const initial =
    settings ?? v.choices.find((c) => c.policy?.options)?.policy?.options;

  const intake =
    v.enabledAt !== null &&
    v.effective &&
    githubIntakeRequest(v.effective, v.revision);

  const decision = v.decision;
  const last = v.lastReceipt;

  return (
    <section
      aria-label="Event rule"
      className="min-w-0 space-y-3 text-sm text-foreground [overflow-wrap:anywhere]"
    >
      <h3 ref={heading} tabIndex={-1} className="font-semibold">
        {target.projectId} · Event rule
      </h3>
      <div className="flex flex-wrap items-center gap-2">
        <strong>
          {v.enabledAt !== null
            ? `Active revision ${v.revision} · ${v.effective ? labels[v.effective.level] : "Access required"}`
            : "Rule off"}
        </strong>
        {v.enabledAt !== null && (
          <Button
            variant="outline"
            type="button"
            className={control}
            disabled={busy}
            onClick={() => void send({ kind: "pause", revision: v.revision })}
          >
            Pause rule
          </Button>
        )}
      </div>
      {intake && reviewIntake && (
        <Button
          type="button"
          className={control}
          variant="outline"
          disabled={busy}
          onClick={() => {
            setState({ kind: "saving", view: v });
            void reviewIntake(intake).then(
              () => setState({ kind: "ready", view: v }),
              () => {
                setError("Couldn’t open event access. Refresh this rule.");
                setState({ kind: "ready", view: v });
              },
            );
          }}
        >
          Review GitHub event access
        </Button>
      )}
      {v.effective && (
        <details
          onKeyDown={(event) => {
            if (event.key === "Escape" && event.currentTarget.open) {
              event.stopPropagation();
              event.currentTarget.open = false;
              event.currentTarget.querySelector("summary")?.focus();
            }
          }}
        >
          <summary className={control}>Current scope and limits</summary>
          <p>Enabled {date(v.enabledAt!)}</p>
          <Details policy={v.effective} />
        </details>
      )}
      {last && (
        <details onKeyDown={closeDetails}>
          <summary className={control}>
            Last verified revision {v.lastRevision}
          </summary>
          <p>
            {last.event.kind === "github" ? (
              <>
                {last.event.name} · Attempt {last.event.attempt} ·{" "}
                {last.event.conclusion} · {last.event.head}
              </>
            ) : (
              <>
                Sentry issue {last.event.issueId} · {last.event.level}
              </>
            )}
          </p>
          <p>
            {last.detail} · Receipt {last.id}
          </p>
        </details>
      )}
      {decision && decision.kind !== "pending" && (
        <p>
          Wait {decision.kind} at {date(decision.at)}{" "}
          {decision.kind === "accepted" && <>· Receipt {decision.receiptId}</>}
        </p>
      )}
      <label className="block">
        Response
        <select
          className={
            control +
            " block w-full border border-input bg-background px-2 focus-visible:outline-2 focus-visible:outline-foreground"
          }
          ref={field}
          disabled={busy}
          value={selected}
          onChange={(event) => select(event.target.value as Level)}
        >
          {v.choices.map((c) => (
            <option key={c.level} value={c.level}>
              {labels[c.level]}
            </option>
          ))}
        </select>
      </label>
      <p>{effects[selected]}</p>
      <Advanced
        key={JSON.stringify([target, initial])}
        initial={initial}
        busy={busy}
        waits={waits}
        error={error}
        setError={setError}
        dirty={() => setDirty(true)}
        update={(options) => {
          setSettings(options);
          setDirty(false);
          void send({ kind: "view" }, options);
        }}
        fix={selected === "fix"}
      />
      {dirty && <p>Review your changes before enabling this rule.</p>}
      {choice?.policy && <Details policy={choice.policy} />}
      {choice?.reason && <p>{v.status}</p>}
      <p role="status">
        {busy ? "Checking the rule…" : (choice?.reason ?? v.status)}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          className={control}
          type="button"
          disabled={busy || dirty || !choice?.digest || !!choice.reason}
          onClick={() => {
            if (choice?.digest)
              void send({
                kind: "enable",
                level: selected,
                digest: choice.digest,
                revision: v.revision,
              });
          }}
        >
          {v.enabledAt !== null ? "Replace with" : "Enable"} {labels[selected]}
        </Button>
        <Button
          type="button"
          className={control}
          variant="outline"
          disabled={busy}
          onClick={() => void send({ kind: "view" })}
        >
          Refresh rule
        </Button>
      </div>
    </section>
  );
}

function closeDetails(e: React.KeyboardEvent<HTMLDetailsElement>) {
  if (e.key !== "Escape") return;
  e.stopPropagation();

  if (
    e.target instanceof HTMLInputElement ||
    e.target instanceof HTMLSelectElement ||
    e.target instanceof HTMLTextAreaElement
  )
    return;
  e.currentTarget.open = false;
  e.currentTarget.querySelector("summary")?.focus();
}

const input =
  control +
  " w-full block border border-input bg-background px-2 focus-visible:outline-2 focus-visible:outline-foreground";

function Advanced({
  busy,
  fix,
  waits,
  dirty,
  update,
  error,
  setError,
  initial,
}: {
  initial: Options | undefined;
  busy: boolean;
  fix: boolean;
  waits?: (() => Promise<WaitChoice[]>) | undefined;
  dirty: () => void;
  update: (options: Options) => void;
  error: string;
  setError: (value: string) => void;
}) {
  const [bindings, setBindings] = useState<WaitChoice[]>(
    initial?.wait ? [initial.wait] : [],
  );

  const [notice, setNotice] = useState("");
  const search = usePendingRead();
  const [gate, setGate] = useState<string>(initial?.gate?.family ?? "");
  const [link, setLink] = useState(initial?.wait?.subscriptionId ?? "");
  const [editing, setEditing] = useState(!!initial?.edit);
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (fix && panel.current) panel.current.open = true;
  }, [fix]);

  function review(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    e.stopPropagation();
    const data = new FormData(e.currentTarget);
    const value = (key: string) => String(data.get(key) ?? "").trim();

    const fail = (field: string, msg: string) => {
      setError(msg);
      e.currentTarget
        .querySelector<HTMLElement>('[name="' + field + '"]')
        ?.focus();
    };

    let edit;

    if (editing) {
      const file = value("file");

      if (!repositoryFile(file))
        return fail(
          "file",
          "Choose one relative file path inside the repository.",
        );
      const test = value("test").split("\n");

      if (test.length > maxTestArgs || !test.every(eventField))
        return fail(
          "test",
          "Use one nonempty argument per line, starting with the test program.",
        );
      edit = { file, test };
    }

    const family = gateFamilies.find((item) => item === gate);
    const target = value("target");

    if (gate && (!family || !target || target.length > maxGateLength))
      return fail(
        "target",
        "Enter the exact read target (up to 400 characters).",
      );
    const deadline = Date.parse(value("deadline"));
    const binding = bindings.find((b) => b.subscriptionId === link);

    if (
      link &&
      (!binding || !Number.isFinite(deadline) || deadline <= Date.now())
    )
      return fail("deadline", "Select a future deadline for this wait.");

    setError("");
    update({
      ...(edit && { edit }),
      ...(family && { gate: { family, target } }),
      ...(binding && { wait: { ...binding, deadline } }),
    });
  }

  return (
    <details ref={panel} onKeyDown={closeDetails}>
      <summary className={control}>
        Advanced · Conditions, deadline and edit permission
      </summary>
      <form
        className="space-y-2"
        onSubmit={review}
        onChange={() => {
          dirty();
          setError("");
        }}
      >
        <fieldset disabled={busy} className="min-w-0 space-y-2">
          <label>
            Only respond when
            <select
              className={input}
              value={gate}
              onChange={(e) => setGate(e.target.value)}
            >
              <option value="">No condition</option>
              <option value="host">Host is online</option>
              <option value="file">File exists</option>
              <option value="http">URL responds</option>
              <option value="command">Reviewed check passes</option>
            </select>
          </label>
          <label hidden={!gate}>
            {gate === "command"
              ? "Active reviewed automation ID"
              : gate === "host"
                ? "Assignment host ID"
                : gate === "file"
                  ? "Host ID and absolute path (host:/path)"
                  : "URL with optional #text"}
            <input
              name="target"
              defaultValue={initial?.gate?.target}
              className={input}
              maxLength={400}
            />
          </label>
          {waits && (
            <Button
              variant="outline"
              type="button"
              className={control}
              disabled={!!link || search.pending !== null}
              aria-busy={search.pending !== null}
              onClick={() => {
                setNotice("");
                void search.run(
                  "waits",
                  waits,
                  (choices) => {
                    setBindings(choices);
                    setNotice(
                      choices.length
                        ? ""
                        : "No eligible waits in this project.",
                    );
                  },
                  () =>
                    setNotice(
                      "State Machines unavailable. Check the linked project and retry.",
                    ),
                );
              }}
            >
              {search.pending !== null
                ? "Finding waits…"
                : "Find a machine wait"}
            </Button>
          )}
          {notice && <p>{notice}</p>}
          {bindings.length > 0 && (
            <label>
              Linked wait
              <select
                className={input}
                value={link}
                onChange={(e) => setLink(e.target.value)}
              >
                <option value="">Independent event</option>
                {bindings.map((b) => (
                  <option key={b.subscriptionId} value={b.subscriptionId}>
                    {b.eventType} · {b.instanceId}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label hidden={!link}>
            Deadline in local time
            <input
              type="datetime-local"
              name="deadline"
              step="any"
              defaultValue={
                initial?.wait ? localDate(initial.wait.deadline) : undefined
              }
              className={input}
            />
          </label>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={editing}
              onChange={(e) => setEditing(e.target.checked)}
            />
            Allow one local file change for Fix locally
          </label>
          <label hidden={!editing}>
            Repository file
            <input
              name="file"
              defaultValue={initial?.edit?.file}
              className={input}
              maxLength={256}
            />
          </label>
          <label hidden={!editing}>
            Test command, one argument per line
            <textarea
              name="test"
              defaultValue={initial?.edit?.test.join("\n")}
              className={input}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <Button variant="outline" type="submit" className={control}>
            Review changes
          </Button>
        </fieldset>
      </form>
    </details>
  );
}
