import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useComposers,
  type ExperimentalCodeFenceRendererProps,
} from "@omnyo/plugin-sdk/app";
import {
  accepts,
  bindings,
  defaults,
  parseReply,
  type Control,
  type ReplySpec,
  type Values,
} from "./reply-spec";
import {
  hasSelection,
  remember,
  replyKey,
  restore,
  snapshot,
  writeSelection,
  type Selection,
} from "./reply-state";
import { ReplyView } from "./reply-views";

const fieldClass =
  "min-h-10 min-w-0 max-w-full rounded-lg border border-border bg-background px-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring";

const smallButton =
  "min-h-10 rounded-lg px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring";

function Field({
  control: c,
  value,
  onValue,
  invalid,
}: {
  control: Control;
  value: Values[string];
  onValue: (value: Values[string]) => void;
  invalid: (bad: boolean) => void;
}) {
  const id = useId();

  const label = (
    <label htmlFor={id} className="min-w-0 text-sm font-medium">
      {c.label}
    </label>
  );

  const [editing, edit] = useState<string | null>(null);

  switch (c.type) {
    case "range":
      return (
        <div>
          <div className="flex items-center justify-between gap-2">
            {label}
            <output htmlFor={id} className="text-sm tabular-nums">
              {value}
              {c.unit ? " " + c.unit : ""}
            </output>
          </div>
          <input
            id={id}
            className="block h-8 w-full cursor-pointer accent-primary"
            type="range"
            min={c.min}
            max={c.max}
            step={c.step}
            value={Number(value)}
            aria-valuetext={String(value) + (c.unit ? " " + c.unit : "")}
            onChange={(event) => onValue(event.currentTarget.valueAsNumber)}
          />
        </div>
      );
    case "number": {
      const bad =
        editing !== null && (editing === "" || !accepts(c, Number(editing)));

      return (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {label}
            <div className="flex items-center gap-2">
              <input
                id={id}
                className={fieldClass + " w-28 tabular-nums"}
                type="number"
                min={c.min}
                max={c.max}
                step={c.step}
                value={editing ?? Number(value)}
                aria-invalid={bad}
                aria-describedby={bad ? id + "-error" : undefined}
                onChange={(event) => {
                  const next = event.currentTarget.valueAsNumber;
                  const valid = accepts(c, next);
                  edit(event.currentTarget.value);
                  invalid(!valid);

                  if (valid) onValue(next);
                }}
                onBlur={() => {
                  if (!bad) edit(null);
                }}
              />
              {c.unit}
            </div>
          </div>
          {bad ? (
            <div
              id={id + "-error"}
              role="alert"
              className="text-xs text-destructive-text"
            >
              Use {c.min} to {c.max} in steps of {c.step}.
            </div>
          ) : null}
        </div>
      );
    }

    case "choice":
      return (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {label}
          <select
            id={id}
            className={fieldClass}
            value={String(value)}
            onChange={(event) => onValue(event.currentTarget.value)}
          >
            {c.options.map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </div>
      );
    case "color":
      return (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {label}
          <div className="flex items-center gap-3">
            <output htmlFor={id} className="font-mono text-xs">
              {value}
            </output>
            <input
              id={id}
              type="color"
              className="h-10 w-14 cursor-pointer rounded-md bg-transparent"
              value={String(value)}
              onChange={(event) => onValue(event.currentTarget.value)}
            />
          </div>
        </div>
      );
    case "toggle":
      return (
        <label className="flex min-h-10 cursor-pointer items-center justify-between gap-3 text-sm font-medium">
          {c.label}
          <input
            type="checkbox"
            className="size-5 accent-primary"
            checked={Boolean(value)}
            onChange={(event) => onValue(event.currentTarget.checked)}
          />
        </label>
      );
  }
}

function DraftAction({
  threadId,
  previous,
  line,
  invalid,
  added,
}: {
  threadId: string;
  previous: string | null;
  line: string;
  invalid: boolean;
  added: () => void;
}) {
  const composer = useComposers().find(
    (c) => c.scope.kind === "thread" && c.scope.threadId === threadId,
  );

  const [error, setError] = useState("");
  const text = composer?.text ?? "";
  const included = hasSelection(text, line);
  const updating = previous !== null && hasSelection(text, previous);

  function apply() {
    if (!composer || composer.isSubmitting || invalid || included) return;

    try {
      composer.replace((draft) => writeSelection(draft, line, previous));
      setError("");
      added();
      composer.focus();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not update the draft.",
      );
    }
  }

  return (
    <>
      <button
        type="button"
        className="ml-auto min-h-10 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        disabled={!composer || composer.isSubmitting || invalid || included}
        onClick={apply}
      >
        {included ? "In draft" : updating ? "Update draft" : "Add to draft"}
      </button>
      {!composer ? (
        <span className="w-full text-xs text-muted-foreground">
          Open this chat with its composer to add a selection.
        </span>
      ) : null}
      {error ? (
        <span role="alert" className="w-full text-xs text-destructive-text">
          {error}
        </span>
      ) : null}
    </>
  );
}

function Panel({
  storageId,
  source,
  threadId,
  spec,
  Original,
}: {
  storageId: string;
  source: string;
  threadId: string;
  spec: ReplySpec;
  Original: ExperimentalCodeFenceRendererProps["Original"];
}) {
  const heading = useId();

  const [{ selection, warning }, setState] = useState(() =>
    restore(storageId, spec),
  );

  const [errors, setErrors] = useState<ReadonlySet<string>>(new Set());
  const [resetKey, reset] = useState(0);
  const [showSource, setSource] = useState(false);
  const pending = useRef<Selection | null>(null);
  const original = defaults(spec);
  const { values, captured } = selection;
  const currentBindings = bindings(spec, values);
  const originalBindings = bindings(spec, original);
  const line = snapshot(spec, values, source);
  const previous = captured ? snapshot(spec, captured, source) : null;

  const flush = useCallback(() => {
    if (!pending.current) return;
    const next = remember(storageId, pending.current);
    pending.current = null;
    setState((current) =>
      current.warning === next ? current : { ...current, warning: next },
    );
  }, [storageId]);

  useEffect(() => {
    window.addEventListener("pagehide", flush);

    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  useEffect(() => {
    if (!pending.current) return;
    const timer = setTimeout(flush, 180);

    return () => clearTimeout(timer);
  }, [selection, flush]);

  function change(next: Selection) {
    pending.current = next;
    setState({ selection: next, warning });
  }

  return (
    <section
      aria-labelledby={heading}
      className="my-3 min-w-0 space-y-3 rounded-2xl border border-border p-3 text-sm leading-normal text-foreground [overflow-wrap:anywhere] @sm:p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <strong id={heading} className="font-semibold">
          {spec.title}
        </strong>
        <button
          type="button"
          className={smallButton}
          onClick={() => {
            setErrors(new Set());
            reset((n) => n + 1);
            change({ values: original, captured });
          }}
        >
          Reset
        </button>
      </div>
      {spec.views.map((view, i) => (
        <ReplyView
          key={i}
          view={view}
          values={currentBindings}
          original={originalBindings}
        />
      ))}
      <div key={resetKey} className="space-y-2">
        {spec.controls.map((c) => (
          <Field
            key={c.id}
            control={c}
            value={values[c.id]}
            invalid={(bad) =>
              setErrors((current) => {
                const next = new Set(current);

                if (bad) next.add(c.id);
                else next.delete(c.id);

                return next;
              })
            }
            onValue={(value) => {
              if (accepts(c, value))
                change({ values: { ...values, [c.id]: value }, captured });
            }}
          />
        ))}
      </div>
      {warning ? (
        <p role="status" className="text-xs text-muted-foreground">
          {warning}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <button
          className={smallButton}
          type="button"
          aria-expanded={showSource}
          onClick={() => setSource((v) => !v)}
        >
          {showSource ? "Hide source" : "View source"}
        </button>
        <DraftAction
          threadId={threadId}
          line={line}
          previous={previous}
          invalid={errors.size > 0}
          added={() => change({ values, captured: values })}
        />
      </div>
      {showSource ? (
        <>
          <pre className="whitespace-pre-wrap text-xs">{line}</pre>
          <Original />
        </>
      ) : null}
    </section>
  );
}

export function InteractiveReply({
  message,
  status,
  code,
  index,
  Original,
}: ExperimentalCodeFenceRendererProps) {
  const result = useMemo(
    () => (status === "closed" ? parseReply(code) : null),
    [status, code],
  );

  if (status === "streaming")
    return (
      <div role="status" className="my-2 text-xs text-muted-foreground">
        Preparing controls…
      </div>
    );

  if (!result) return <Original />;

  if (!result.ok)
    return (
      <>
        <p role="alert">Cannot display controls. {result.error}</p>
        <Original />
      </>
    );
  const storageId = replyKey(message, index, result.spec);

  return (
    <Panel
      key={storageId}
      storageId={storageId}
      threadId={message.threadId}
      source={message.id + "#" + index}
      spec={result.spec}
      Original={Original}
    />
  );
}
