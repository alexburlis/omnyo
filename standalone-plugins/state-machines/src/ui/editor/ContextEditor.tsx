import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { useState } from "react";
import { z } from "zod";

import {
  GITHUB_AUTO_SOLVE_CONFIG_META,
  GITHUB_WATCHER_CONFIG_META,
} from "../../../templates/github-auto-solve.js";
import { SENTRY_AUTO_SOLVE_CONFIG_META } from "../../../templates/sentry-auto-solve.js";
import type { ContextSchema, EditorDraft, JsonValue, ValueSchema } from "../data/contract.js";
import { type EditOperation, updateMachineOperation } from "../graph/edit-model.js";
import { IconButton, Section } from "../inspector/fields.js";
import { Button } from "../primitives.js";

type VarType = "string" | "number" | "boolean";

const CONFIG_META_MAP = new Map<
  string,
  { label: string; hint: string; options?: Record<string, string> }
>(
  Object.entries({
    ...GITHUB_WATCHER_CONFIG_META,
    ...GITHUB_AUTO_SOLVE_CONFIG_META,
    ...SENTRY_AUTO_SOLVE_CONFIG_META,
  }),
);

function typeOf(schema: ValueSchema): string {
  if (schema.type === "string" && schema.enum) return "choice";

  return schema.type;
}

function initialFor(type: VarType, text: string): JsonValue {
  if (type === "number")
    return Number.isFinite(Number(text)) && text.trim().length > 0 ? Number(text) : 0;

  if (type === "boolean") return text.trim() === "true";

  return text;
}

function ValueControl({
  fieldKey,
  schema,
  value,
  editable,
  onChange,
}: {
  fieldKey: string;
  schema: ValueSchema;
  value: JsonValue | undefined;
  editable: boolean;
  onChange(next: JsonValue): void;
}) {
  const meta = CONFIG_META_MAP.get(fieldKey);
  const label = meta?.label ?? fieldKey;

  if (schema.type === "boolean") {
    return (
      <label className="stm-check">
        <input
          type="checkbox"
          aria-label={label}
          checked={value === true}
          disabled={!editable}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>{value === true ? "Enabled" : "Disabled"}</span>
      </label>
    );
  }

  if (schema.type === "string" && schema.enum && schema.enum.length > 0) {
    const parsedString = z.string().safeParse(value);
    const current = parsedString.success ? parsedString.data : (schema.enum[0] ?? "");

    return (
      <select
        className="stm-input"
        aria-label={label}
        value={current}
        disabled={!editable}
        onChange={(event) => onChange(event.target.value)}
      >
        {schema.enum.map((option) => (
          <option key={option} value={option}>
            {meta?.options?.[option] ?? option}
          </option>
        ))}
      </select>
    );
  }

  if (schema.type === "number" || schema.type === "integer") {
    const parsedNum = z.number().safeParse(value);
    const numeric = parsedNum.success ? parsedNum.data : 0;

    return (
      <input
        type="number"
        className="stm-input"
        aria-label={label}
        min={schema.minimum}
        max={schema.maximum}
        step={schema.type === "integer" ? 1 : "any"}
        value={String(numeric)}
        disabled={!editable}
        onChange={(event) => {
          const parsed = Number(event.target.value);

          if (!Number.isFinite(parsed)) return;

          if (schema.type === "integer" && !Number.isInteger(parsed)) return;

          if (schema.minimum !== undefined && parsed < schema.minimum) return;

          if (schema.maximum !== undefined && parsed > schema.maximum) return;

          onChange(parsed);
        }}
      />
    );
  }

  if (schema.type === "string") {
    const parsedText = z.string().safeParse(value);

    return (
      <input
        type="text"
        className="stm-input"
        aria-label={label}
        value={parsedText.success ? parsedText.data : ""}
        maxLength={schema.maxLength}
        disabled={!editable}
        placeholder={meta ? "Optional" : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }

  return <code className="stm-inline-code">{JSON.stringify(value ?? null)}</code>;
}

export function ContextEditor({
  draft,
  editable,
  dispatch,
}: {
  draft: EditorDraft;
  editable: boolean;
  dispatch(operation: EditOperation): void;
}) {
  const [name, setName] = useState("");
  const [type, setType] = useState<VarType>("string");
  const [writable, setWritable] = useState(true);
  const [initial, setInitial] = useState("");
  const [adding, setAdding] = useState(false);
  const schema: ContextSchema = draft.contextSchema;
  const entries = Object.entries(schema.properties);
  const configEntries = entries.filter(([, value]) => value.readOnly === true);
  const runtimeEntries = entries.filter(([, value]) => value.readOnly !== true);

  const validName =
    /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name) && !Object.hasOwn(schema.properties, name);

  const setDefault = (key: string, value: JsonValue) =>
    dispatch(
      updateMachineOperation(`Update ${key} default`, (current) => ({
        ...current,
        initialContext: { ...current.initialContext, [key]: value },
      })),
    );

  const add = () => {
    const property: ValueSchema =
      type === "string"
        ? { type: "string", readOnly: !writable }
        : type === "number"
          ? { type: "number", readOnly: !writable }
          : { type: "boolean", readOnly: !writable };

    const value = initialFor(type, initial);

    dispatch(
      updateMachineOperation("Add context value", (current) => ({
        ...current,
        contextSchema: {
          ...current.contextSchema,
          properties: { ...current.contextSchema.properties, [name]: property },
          required: [...current.contextSchema.required, name],
        },
        initialContext: { ...current.initialContext, [name]: value },
      })),
    );
    setName("");
    setInitial("");
  };

  const remove = (key: string) =>
    dispatch(
      updateMachineOperation("Remove context value", (current) => {
        const properties = { ...current.contextSchema.properties };
        const initialContext = { ...current.initialContext };

        delete properties[key];
        delete initialContext[key];

        return {
          ...current,
          contextSchema: {
            ...current.contextSchema,
            properties,
            required: current.contextSchema.required.filter((item) => item !== key),
          },
          initialContext,
        };
      }),
    );

  return (
    <Section
      title="Context values"
      defaultOpen={entries.length > 0}
      aside={entries.length === 0 ? undefined : <span className="stm-count">{entries.length}</span>}
    >
      <p className="stm-field-hint">
        Configure defaults here before publishing, or override per run when starting an instance.
      </p>
      {entries.length === 0 ? <p className="stm-empty-text">None declared.</p> : null}
      {configEntries.length > 0 ? (
        <div className="stm-insp-group">
          <span className="stm-micro-label">Configuration defaults</span>
          {configEntries.map(([key, propSchema]) => {
            const meta = CONFIG_META_MAP.get(key);

            return (
              <div key={key} className="stm-field">
                <div className="stm-field-head">
                  <span className="stm-field-label stm-field-label--strong">
                    {meta?.label ?? key}
                  </span>
                  {editable ? (
                    <IconButton icon="X" label={`Remove ${key}`} onClick={() => remove(key)} />
                  ) : null}
                </div>
                <ValueControl
                  fieldKey={key}
                  schema={propSchema}
                  value={draft.initialContext[key]}
                  editable={editable}
                  onChange={(next) => setDefault(key, next)}
                />
                {meta?.hint ? <p className="stm-field-hint">{meta.hint}</p> : null}
              </div>
            );
          })}
        </div>
      ) : null}
      {runtimeEntries.length > 0 ? (
        <details className="stm-disclosure" open={configEntries.length === 0}>
          <summary>
            <Icon
              name="ChevronRight"
              fallback="Circle"
              aria-hidden
              className="stm-section-chevron"
            />
            Runtime state ({runtimeEntries.length})
          </summary>
          <ul className="stm-edit-list">
            {runtimeEntries.map(([key, value]) => (
              <li key={key} className="stm-edit-item">
                <span className="stm-edit-item-text">
                  <code className="font-mono">{key}</code>
                  <span className="stm-edit-item-meta">
                    {typeOf(value)} · writable · initial{" "}
                    {JSON.stringify(draft.initialContext[key] ?? null)}
                  </span>
                </span>
                {editable ? (
                  <IconButton icon="X" label={`Remove ${key}`} onClick={() => remove(key)} />
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {editable && !adding ? (
        <div>
          <Button variant="ghost" icon="Plus" onClick={() => setAdding(true)}>
            Add context value
          </Button>
        </div>
      ) : null}
      {editable && adding ? (
        <div className="stm-add-form">
          <div className="stm-add-form-row">
            <input
              className="stm-input font-mono"
              aria-label="Name"
              placeholder="Name, e.g. sourceSha"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <select
              className="stm-input stm-input--short"
              aria-label="Type"
              value={type}
              onChange={(event) =>
                setType(
                  event.target.value === "number"
                    ? "number"
                    : event.target.value === "boolean"
                      ? "boolean"
                      : "string",
                )
              }
            >
              <option value="string">Text</option>
              <option value="number">Number</option>
              <option value="boolean">Yes/no</option>
            </select>
          </div>
          <input
            className="stm-input"
            aria-label="Initial value"
            placeholder="Initial value"
            value={initial}
            onChange={(event) => setInitial(event.target.value)}
          />
          <div className="stm-add-form-footer">
            <label className="stm-check">
              <input
                type="checkbox"
                checked={writable}
                onChange={(event) => setWritable(event.target.checked)}
              />
              <span>Writable</span>
            </label>
            <Button disabled={!validName} onClick={add}>
              Add value
            </Button>
          </div>
        </div>
      ) : null}
    </Section>
  );
}
