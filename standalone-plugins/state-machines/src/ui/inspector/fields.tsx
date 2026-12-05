import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";

function FieldShell({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string | null;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className={`stm-field${error ? " stm-field--error" : ""}`}>
      <label className="stm-field-label" htmlFor={id}>
        {label}
      </label>
      {children}
      {error ? (
        <p className="stm-field-error">{error}</p>
      ) : hint === undefined ? null : (
        <p className="stm-field-hint">{hint}</p>
      )}
    </div>
  );
}

export function CommitInput({
  label,
  value,
  onCommit,
  disabled,
  hint,
  error,
  mono = false,
  maxLength,
  placeholder,
  inputRef,
}: {
  label: string;
  value: string;
  onCommit(value: string): void;
  disabled: boolean;
  hint?: string;
  error?: string | null;
  mono?: boolean;
  maxLength?: number;
  placeholder?: string;
  inputRef?: (element: HTMLInputElement | null) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);

  useEffect(() => setDraft(value), [value]);

  const commit = () => {
    if (draft !== value) onCommit(draft);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
    } else if (event.key === "Escape") {
      setDraft(value);
    }
  };

  return (
    <FieldShell id={id} label={label} error={error} hint={hint}>
      <input
        ref={inputRef}
        id={id}
        className={`stm-input${mono ? " font-mono" : ""}`}
        value={draft}
        disabled={disabled}
        maxLength={maxLength}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={onKeyDown}
      />
    </FieldShell>
  );
}

export function CommitTextarea({
  label,
  value,
  onCommit,
  disabled,
  hint,
  error,
  rows = 4,
  maxLength,
}: {
  label: string;
  value: string;
  onCommit(value: string): void;
  disabled: boolean;
  hint?: string;
  error?: string | null;
  rows?: number;
  maxLength?: number;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);

  useEffect(() => setDraft(value), [value]);

  return (
    <FieldShell id={id} label={label} error={error} hint={hint}>
      <textarea
        id={id}
        className="stm-input stm-textarea"
        rows={rows}
        value={draft}
        disabled={disabled}
        maxLength={maxLength}
        aria-invalid={error ? true : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => draft !== value && onCommit(draft)}
      />
    </FieldShell>
  );
}

export function SelectField<Value extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  hint,
  error,
  placeholder,
}: {
  label: string;
  value: Value | null;
  options: readonly { value: Value; label: string; disabled?: boolean }[];
  onChange(value: Value): void;
  disabled: boolean;
  hint?: string;
  error?: string | null;
  placeholder?: string;
}) {
  const id = useId();

  return (
    <FieldShell id={id} label={label} error={error} hint={hint}>
      <select
        id={id}
        className="stm-input"
        value={value ?? ""}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        onChange={(event) => {
          const next = options.find((option) => option.value === event.target.value);

          if (next !== undefined) onChange(next.value);
        }}
      >
        {value === null ? <option value="">{placeholder ?? "Choose…"}</option> : null}
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
    </FieldShell>
  );
}

/**
 * A single choice shown as a grouped vertical option list: one row per
 * option, the chosen row tinted. Native radios keep keyboard and screen
 * reader behaviour.
 */
export function RadioField<Value extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  hint,
}: {
  label: string;
  value: Value;
  options: readonly { value: Value; label: string; hint?: string }[];
  onChange(value: Value): void;
  disabled: boolean;
  hint?: string;
}) {
  const name = useId();

  return (
    <fieldset className="stm-field" disabled={disabled}>
      <legend className="stm-field-label">{label}</legend>
      <div className="stm-option-list">
        {options.map((option) => (
          <label
            key={option.value}
            className={`stm-option${value === option.value ? " stm-option--selected" : ""}`}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            <span className="stm-option-text">
              <span>{option.label}</span>
              {option.hint === undefined ? null : (
                <span className="stm-option-hint">{option.hint}</span>
              )}
            </span>
          </label>
        ))}
      </div>
      {hint === undefined ? null : <p className="stm-field-hint">{hint}</p>}
    </fieldset>
  );
}

export function DurationField({
  label,
  valueMs,
  onCommit,
  disabled,
  minMs,
  maxMs,
  hint,
}: {
  label: string;
  valueMs: number;
  onCommit(ms: number): void;
  disabled: boolean;
  minMs: number;
  maxMs: number;
  hint?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState(String(Math.round(valueMs / 60_000)));

  useEffect(() => setDraft(String(Math.round(valueMs / 60_000))), [valueMs]);

  const minutes = Number(draft);
  const valid = Number.isFinite(minutes) && minutes * 60_000 >= minMs && minutes * 60_000 <= maxMs;

  const error = valid
    ? null
    : `Use ${Math.round(minMs / 60_000)}–${Math.round(maxMs / 60_000)} minutes.`;

  return (
    <FieldShell id={id} label={`${label} (minutes)`} error={error} hint={hint}>
      <input
        id={id}
        className="stm-input stm-input--short"
        inputMode="numeric"
        value={draft}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() =>
          valid &&
          Math.round(minutes * 60_000) !== valueMs &&
          onCommit(Math.round(minutes * 60_000))
        }
      />
    </FieldShell>
  );
}

/**
 * One inspector section: a small heading and its content. Collapsible
 * sections use a button heading (named by the title) with `aria-expanded`;
 * the body unmounts while closed, so `aria-controls` is set only while open.
 */
export function Section({
  title,
  children,
  defaultOpen = true,
  collapsible = true,
  aside,
}: {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
  collapsible?: boolean;
  aside?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  const expanded = !collapsible || open;

  return (
    <section className="stm-insp-section">
      <div className="stm-insp-section-head">
        <h3 className="stm-insp-section-title">
          {collapsible ? (
            <button
              type="button"
              className="stm-section-toggle"
              aria-expanded={open}
              aria-controls={open ? id : undefined}
              onClick={() => setOpen((value) => !value)}
            >
              <Icon
                name="ChevronRight"
                fallback="Circle"
                aria-hidden
                className="stm-section-chevron"
              />
              {title}
            </button>
          ) : (
            title
          )}
        </h3>
        {aside === undefined ? null : <div className="stm-insp-section-aside">{aside}</div>}
      </div>
      {expanded ? (
        <div id={id} className="stm-insp-section-body">
          {children}
        </div>
      ) : null}
    </section>
  );
}

/** A compact two-column list of labelled values. */
export function KvGrid({ children }: { children: ReactNode }) {
  return <dl className="stm-kv-grid">{children}</dl>;
}

export function KvRow({
  label,
  children,
  mono = false,
}: {
  label: string;
  children: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="stm-kv-grid-row">
      <dt>{label}</dt>
      <dd className={mono ? "font-mono" : undefined}>{children}</dd>
    </div>
  );
}

/** A 28px square icon-only button; the label is its accessible name and tooltip. */
export function IconButton({
  icon,
  label,
  onClick,
  disabled = false,
  tone = "default",
}: {
  icon: string;
  label: string;
  onClick(): void;
  disabled?: boolean;
  tone?: "default" | "danger";
}) {
  return (
    <button
      type="button"
      className={`stm-icon-button${tone === "danger" ? " stm-icon-button--danger" : ""}`}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} fallback="Circle" aria-hidden />
    </button>
  );
}

export function problemFor(
  problems: readonly { path: string; message: string; severity: string }[],
  path: string,
): string | null {
  const match = problems.find((problem) => problem.path === path && problem.severity === "error");

  return match?.message ?? null;
}
