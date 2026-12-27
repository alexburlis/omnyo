import { useEffect, useId, useState } from "react";

import type {
  ContextSchema,
  EditorGuard,
  JsonValue,
  PatchOperation,
  Path,
  ValueSchema,
} from "../data/contract.js";
import { Button } from "../primitives.js";
import { IconButton } from "./fields.js";

type Operator = "exists" | "eq" | "ne" | "lt" | "lte" | "gt" | "gte" | "in";

const OPERATORS: { value: Operator; label: string }[] = [
  { value: "exists", label: "exists" },
  { value: "eq", label: "=" },
  { value: "ne", label: "≠" },
  { value: "lt", label: "<" },
  { value: "lte", label: "≤" },
  { value: "gt", label: ">" },
  { value: "gte", label: "≥" },
  { value: "in", label: "in" },
];

const MAX_UI_DEPTH = 4;

export function contextPaths(schema: ContextSchema, writableOnly = false): string[] {
  const paths: string[] = [];

  const walk = (node: ValueSchema, prefix: string[], readOnly: boolean) => {
    if (node.type !== "object") return;

    for (const [key, child] of Object.entries(node.properties)) {
      const path = [...prefix, key];
      const childReadOnly = readOnly || child.readOnly === true;

      if (!writableOnly || !childReadOnly) paths.push(path.join("."));

      walk(child, path, childReadOnly);
    }
  };

  walk(schema, [], schema.readOnly === true);

  return paths;
}

export function formatPath(path: Path): string {
  return [path.root, ...path.segments].join(".");
}

export function parsePath(text: string): Path | null {
  const [root, ...segments] = text.trim().split(".");

  if (
    (root !== "context" && root !== "event" && root !== "result") ||
    segments.length === 0 ||
    segments.some((segment) => segment.length === 0)
  )
    return null;

  return { root, segments };
}

function parseLiteral(text: string): JsonValue {
  const trimmed = text.trim();

  if (trimmed === "true") return true;

  if (trimmed === "false") return false;

  if (trimmed === "null") return null;

  if (trimmed.length > 0 && Number.isFinite(Number(trimmed))) return Number(trimmed);

  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
    return trimmed.slice(1, -1);

  return trimmed;
}

function literalText(value: JsonValue | undefined): string {
  if (value === undefined) return "";

  if (value === null) return "null";

  if (Array.isArray(value)) return value.map((item) => literalText(item)).join(", ");

  if (value === true || value === false) return String(value);

  if (Number.isFinite(value)) return String(value);

  return JSON.stringify(value).replace(/^"|"$/g, "");
}

interface GuardLeafData {
  operator: Operator;
  path: Path;
  value?: JsonValue;
}

function projectLeaf(guard: EditorGuard): GuardLeafData {
  if ("exists" in guard) return { operator: "exists", path: guard.exists };

  if ("eq" in guard) return { operator: "eq", path: guard.eq[0], value: guard.eq[1] };

  if ("ne" in guard) return { operator: "ne", path: guard.ne[0], value: guard.ne[1] };

  if ("lt" in guard) return { operator: "lt", path: guard.lt[0], value: guard.lt[1] };

  if ("lte" in guard) return { operator: "lte", path: guard.lte[0], value: guard.lte[1] };

  if ("gt" in guard) return { operator: "gt", path: guard.gt[0], value: guard.gt[1] };

  if ("gte" in guard) return { operator: "gte", path: guard.gte[0], value: guard.gte[1] };

  if ("in" in guard) return { operator: "in", path: guard.in[0], value: guard.in[1] };

  return { operator: "eq", path: { root: "context", segments: ["value"] } };
}

function buildLeaf(operator: Operator, path: Path, valueText: string): EditorGuard {
  const value = valueText.trim().length === 0 ? undefined : parseLiteral(valueText);

  switch (operator) {
    case "exists":
      return { exists: path };
    case "in":
      return {
        in: [
          path,
          valueText.trim().length === 0
            ? undefined
            : valueText.split(",").map((part) => parseLiteral(part)),
        ],
      };
    case "eq":
      return { eq: [path, value] };
    case "ne":
      return { ne: [path, value] };
    case "lt":
      return { lt: [path, value] };
    case "lte":
      return { lte: [path, value] };
    case "gt":
      return { gt: [path, value] };
    case "gte":
      return { gte: [path, value] };
  }
}

const DEFAULT_LEAF: EditorGuard = { eq: [{ root: "result", segments: ["value"] }] };

export function GuardBuilder({
  guard,
  onChange,
  disabled,
  suggestions,
}: {
  guard: EditorGuard | null;
  onChange(guard: EditorGuard | null): void;
  disabled: boolean;
  suggestions: readonly string[];
}) {
  const listId = useId();

  return (
    <div className="stm-guard">
      <datalist id={listId}>
        {suggestions.map((path) => (
          <option key={path} value={path} />
        ))}
      </datalist>
      {guard === null ? (
        <div className="stm-guard-empty">
          <span className="stm-insp-text stm-insp-text--muted">
            No condition. This transition always matches its trigger.
          </span>
          <Button disabled={disabled} onClick={() => onChange({ all: [DEFAULT_LEAF] })}>
            Add condition
          </Button>
        </div>
      ) : (
        <GuardNode
          guard={guard}
          depth={1}
          listId={listId}
          disabled={disabled}
          onChange={onChange}
          onRemove={() => onChange(null)}
        />
      )}
    </div>
  );
}

function GuardNode({
  guard,
  depth,
  listId,
  disabled,
  onChange,
  onRemove,
}: {
  guard: EditorGuard;
  depth: number;
  listId: string;
  disabled: boolean;
  onChange(guard: EditorGuard): void;
  onRemove(): void;
}) {
  if ("all" in guard || "any" in guard) {
    const mode = "all" in guard ? "all" : "any";
    const children = "all" in guard ? guard.all : guard.any;

    const update = (next: EditorGuard[]) =>
      onChange(mode === "all" ? { all: next } : { any: next });

    return (
      <div
        className={`stm-guard-group stm-guard-group--depth-${depth}`}
        role="group"
        aria-label={mode === "all" ? "All of" : "Any of"}
      >
        <div className="stm-guard-head">
          <select
            className="stm-input stm-input--short"
            aria-label="Group type"
            value={mode}
            disabled={disabled}
            onChange={(event) =>
              onChange(event.target.value === "all" ? { all: children } : { any: children })
            }
          >
            <option value="all">All of</option>
            <option value="any">Any of</option>
          </select>
          <IconButton icon="X" label="Remove group" disabled={disabled} onClick={onRemove} />
        </div>
        {children.map((child, index) => (
          <GuardNode
            key={index}
            guard={child}
            depth={depth + 1}
            listId={listId}
            disabled={disabled}
            onChange={(next) =>
              update(children.map((item, itemIndex) => (itemIndex === index ? next : item)))
            }
            onRemove={() => update(children.filter((_, itemIndex) => itemIndex !== index))}
          />
        ))}
        <div className="stm-guard-actions">
          <Button
            variant="ghost"
            icon="Plus"
            disabled={disabled}
            onClick={() => update([...children, DEFAULT_LEAF])}
          >
            Condition
          </Button>
          {depth < MAX_UI_DEPTH ? (
            <>
              <Button
                variant="ghost"
                icon="Plus"
                disabled={disabled}
                onClick={() => update([...children, { any: [DEFAULT_LEAF] }])}
              >
                Group
              </Button>
              <Button
                variant="ghost"
                icon="Plus"
                disabled={disabled}
                onClick={() => update([...children, { not: DEFAULT_LEAF }])}
              >
                Not
              </Button>
            </>
          ) : null}
        </div>
      </div>
    );
  }

  if ("not" in guard)
    return (
      <div className="stm-guard-group" role="group" aria-label="Not">
        <div className="stm-guard-head">
          <span className="stm-guard-label">Not</span>
          <IconButton icon="X" label="Remove not" disabled={disabled} onClick={onRemove} />
        </div>
        <GuardNode
          guard={guard.not}
          depth={depth + 1}
          listId={listId}
          disabled={disabled}
          onChange={(next) => onChange({ not: next })}
          onRemove={onRemove}
        />
      </div>
    );

  return (
    <GuardLeaf
      guard={guard}
      listId={listId}
      disabled={disabled}
      onChange={onChange}
      onRemove={onRemove}
    />
  );
}

function GuardLeaf({
  guard,
  listId,
  disabled,
  onChange,
  onRemove,
}: {
  guard: EditorGuard;
  listId: string;
  disabled: boolean;
  onChange(guard: EditorGuard): void;
  onRemove(): void;
}) {
  const { operator, path, value } = projectLeaf(guard);
  const pathKey = formatPath(path);
  const [pathText, setPathText] = useState(pathKey);
  const [valueText, setValueText] = useState(literalText(value));
  const [pathError, setPathError] = useState<string | null>(null);

  useEffect(() => setPathText(pathKey), [pathKey]);

  const commit = (nextOperator: Operator, nextPathText: string, nextValueText: string) => {
    const parsed = parsePath(nextPathText);

    if (parsed === null) {
      setPathError("Start with context., event. or result.");

      return;
    }

    setPathError(null);
    onChange(buildLeaf(nextOperator, parsed, nextValueText));
  };

  return (
    <div className="stm-guard-leaf">
      <input
        className={`stm-input font-mono${pathError === null ? "" : " stm-input--invalid"}`}
        aria-label="Value path"
        list={listId}
        value={pathText}
        disabled={disabled}
        onChange={(event) => setPathText(event.target.value)}
        onBlur={() => commit(operator, pathText, valueText)}
      />
      <select
        className="stm-input stm-input--short"
        aria-label="Comparison"
        value={operator}
        disabled={disabled}
        onChange={(event) =>
          commit(
            OPERATORS.find((item) => item.value === event.target.value)?.value ?? "eq",
            pathText,
            valueText,
          )
        }
      >
        {OPERATORS.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
      {operator === "exists" ? null : (
        <input
          className="stm-input"
          aria-label={operator === "in" ? "Values, separated by commas" : "Value"}
          placeholder={operator === "in" ? "a, b, c" : "value"}
          value={valueText}
          disabled={disabled}
          onChange={(event) => setValueText(event.target.value)}
          onBlur={() => commit(operator, pathText, valueText)}
        />
      )}
      <IconButton icon="X" label="Remove condition" disabled={disabled} onClick={onRemove} />
      {pathError === null ? null : <p className="stm-field-error">{pathError}</p>}
    </div>
  );
}

export function PatchEditor({
  patches,
  onChange,
  disabled,
  writablePaths,
}: {
  patches: readonly PatchOperation[];
  onChange(patches: PatchOperation[]): void;
  disabled: boolean;
  writablePaths: readonly string[];
}) {
  const update = (index: number, next: PatchOperation) =>
    onChange(patches.map((patch, itemIndex) => (itemIndex === index ? next : patch)));

  return (
    <div className="stm-patches">
      {patches.length === 0 ? <p className="stm-empty-text">No context changes.</p> : null}
      {patches.map((patch, index) => (
        <div key={index} className="stm-guard-leaf">
          <select
            className="stm-input stm-input--short"
            aria-label="Change type"
            value={patch.op}
            disabled={disabled}
            onChange={(event) =>
              update(
                index,
                event.target.value === "remove"
                  ? { op: "remove", path: patch.path }
                  : { op: "set", path: patch.path, value: "" },
              )
            }
          >
            <option value="set">Set</option>
            <option value="remove">Remove</option>
          </select>
          <select
            className="stm-input font-mono"
            aria-label="Context path"
            value={patch.path.join(".")}
            disabled={disabled}
            onChange={(event) => {
              const path = event.target.value.split(".");

              update(
                index,
                patch.op === "remove"
                  ? { op: "remove", path }
                  : { op: "set", path, value: patch.value },
              );
            }}
          >
            {writablePaths.includes(patch.path.join(".")) ? null : (
              <option value={patch.path.join(".")}>{patch.path.join(".")} (not writable)</option>
            )}
            {writablePaths.map((path) => (
              <option key={path} value={path}>
                {path}
              </option>
            ))}
          </select>
          {patch.op === "set" ? (
            <PatchValue
              value={patch.value}
              disabled={disabled}
              onCommit={(value) => update(index, { op: "set", path: patch.path, value })}
            />
          ) : null}
          <IconButton
            icon="X"
            label="Remove change"
            disabled={disabled}
            onClick={() => onChange(patches.filter((_, itemIndex) => itemIndex !== index))}
          />
        </div>
      ))}
      <div>
        <Button
          variant="ghost"
          icon="Plus"
          disabled={disabled || writablePaths.length === 0}
          disabledReason="Declare a writable context value in machine settings first."
          onClick={() =>
            onChange([
              ...patches,
              { op: "set", path: (writablePaths[0] ?? "value").split("."), value: "" },
            ])
          }
        >
          Context change
        </Button>
      </div>
    </div>
  );
}

function isPath(value: JsonValue | Path): value is Path {
  return (
    value !== null &&
    !Array.isArray(value) &&
    value instanceof Object &&
    "root" in value &&
    "segments" in value
  );
}

function PatchValue({
  value,
  disabled,
  onCommit,
}: {
  value: JsonValue | Path;
  disabled: boolean;
  onCommit(value: JsonValue | Path): void;
}) {
  const initial = isPath(value) ? formatPath(value) : literalText(value);
  const [text, setText] = useState(initial);

  useEffect(() => setText(initial), [initial]);

  return (
    <input
      className="stm-input"
      aria-label="New value (literal, or event.… / result.… to copy)"
      value={text}
      disabled={disabled}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        const path = /^(event|result)\./.test(text.trim()) ? parsePath(text) : null;

        onCommit(path ?? parseLiteral(text));
      }}
    />
  );
}
